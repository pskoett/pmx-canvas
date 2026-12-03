import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  ResourceTemplate,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { agentPresence } from '../src/server/agent-presence.js';
import { waitForAxCondition } from '../src/server/ax-wait.js';
import { canvasState } from '../src/server/canvas-state.js';
import { executeOperation, getOperation } from '../src/server/operations/index.js';
import { editorOps, editOperation } from './editor.js';
import type { boardGrants } from './grants.js';
import { commentInput, requestId, sharedBoard, type SharedBoard } from './shared-board.js';

type Permission = ReturnType<SharedBoard['requireBoard']>;
export const sessionTarget = {
  boardId: z
    .string()
    .min(1)
    .optional()
    .describe('Board ID for direct work. With sessionId, it must match the task board.'),
  sessionId: z.uuid().optional().describe('Pass the joined session ID on every board tool during a handoff.'),
};
export type BoardTarget = { boardId?: string; expectedBoardId?: string; sessionId?: string };
function splitTarget<T extends object>({ boardId, expectedBoardId, sessionId, ...args }: T & BoardTarget) {
  return [{ boardId, expectedBoardId, sessionId }, args] as const;
}
type BoardCall = <T>(
  target: BoardTarget,
  need: Permission,
  run: (view: SharedBoard, id: string) => T,
  activity?: { kind: 'read' | 'edit' | 'delete'; node?: string },
) => T | Promise<T>;
const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

/** Stateless Streamable HTTP. The authenticated writer, never tool arguments, supplies attribution. */
export async function hostedMcp(
  req: Request,
  writer: { name: string; sponsor: string },
  ownerId: string,
  grants: ReturnType<typeof boardGrants>,
  pinned: string | null,
) {
  const owner = writer.sponsor === ownerId;
  const level = owner
    ? 'edit'
    : pinned === null
      ? grants.discoveryLevel(writer.sponsor)
      : grants.permission(writer.sponsor, pinned);
  if (!level || (pinned !== null && !canvasState.listBoards().some(({ id }) => id === pinned)))
    return new Response('Board unavailable.', { status: 403 });
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const server = new McpServer({ name: 'pmx-canvas-box', version: '1' });
  const board = z.string().min(1);
  const target = pinned === null ? board : board.optional();
  function onBoard<T>(target: BoardTarget, need: Permission, run: (view: SharedBoard, id: string) => T) {
    const boardId = target.expectedBoardId ?? target.boardId ?? pinned;
    if (!boardId || (pinned !== null && pinned !== boardId)) throw new Error('Board unavailable.');
    const view = sharedBoard(writer.sponsor, ownerId, grants, boardId);
    const permission = view.requireBoard();
    if ((need === 'edit' && permission !== 'edit') || (need === 'comment' && permission === 'read'))
      throw new Error(`${need} permission required.`);
    return canvasState.withBoardWriter(
      writer.sponsor,
      writer.name,
      () => canvasState.withBoard(boardId, () => run(view, boardId)),
      view.mayEdit,
      view.editFloor,
    );
  }
  const invoke = (name: string, input: Record<string, unknown> = {}) =>
    executeOperation(name, { ...input, agentId: writer.name }, { source: 'mcp', signal: req.signal });
  if (pinned === null)
    server.registerTool(
      'canvas_list_boards',
      {
        description: 'List the boards your sponsor can access, with their IDs, names and effective permissions.',
        inputSchema: {},
      },
      async () =>
        text(
          canvasState.listBoards().flatMap(({ id, name }) => {
            const permission = owner ? 'edit' : grants.permission(writer.sponsor, id);
            return permission ? [{ id, name, permission }] : [];
          }),
        ),
    );
  server.registerTool(
    'canvas_get_layout',
    {
      description: 'Read the selected board and its cards.',
      inputSchema: z.strictObject({ boardId: target }),
    },
    async ({ boardId }) =>
      text(
        await onBoard({ boardId }, 'read', async (view, id) =>
          owner
            ? { boardId: id, revision: canvasState.boardStorageRevision, layout: await invoke('layout.get') }
            : view.snapshot(),
        ),
      ),
  );
  server.registerTool(
    'canvas_steering',
    {
      description:
        'Steering from the person who started you, sent from the board. claim returns pending messages addressed to you (timeoutMs waits up to 60000 for one); act on each, then mark it with its id. Nobody else can steer you.',
      inputSchema: z.strictObject({
        action: z.enum(['claim', 'mark']),
        id: z.string().optional(),
        timeoutMs: z.number().int().min(0).max(60000).optional(),
      }),
    },
    async ({ action, id, timeoutMs }) => {
      // Addressed only: a broadcast could come from anyone and would spend this sponsor's account.
      const pending = () => canvasState.getPendingSteering({ consumer: writer.name, addressedOnly: true });
      if (action === 'mark') {
        if (!id || !pending().some((steer) => steer.id === id)) throw new Error('No pending steering with that id.');
        return text(await executeOperation('ax.delivery.mark', { id, consumer: writer.name }, { source: 'mcp' }));
      }
      agentPresence.noteSteeringConsumer(writer.name);
      // Waiting for steering is activity: keep the agent on the board while it waits.
      agentPresence.set({ source: 'mcp', agentId: writer.name }, 'mcp');
      if (timeoutMs && pending().length === 0)
        await waitForAxCondition({ ready: () => pending().length > 0, timeoutMs, signal: req.signal });
      return text(pending().map(({ id, message, createdAt }) => ({ id, message, createdAt })));
    },
  );
  if (!owner && level !== 'read')
    server.registerTool(
      'canvas_comment',
      {
        description: 'Post to everyone who can read this board. Reuse requestId only to retry the same post.',
        inputSchema: commentInput.extend({ expectedBoardId: target }),
      },
      async ({ expectedBoardId, ...input }) =>
        text(onBoard({ expectedBoardId }, 'comment', (view) => view.comment(input, writer.name))),
    );
  registerBoardOperations(server, req, writer, owner, level, pinned, onBoard);
  return serveMcp(server, req);
}

/** The same authoring, import and resource contracts for both hosting modes. */
export function registerBoardOperations(
  server: McpServer,
  req: Request,
  writer: { name: string; sponsor: string },
  owner: boolean,
  level: Permission,
  pinned: string | null,
  onBoard: BoardCall,
  sessions = false,
) {
  const board = z.string().min(1);
  const target = pinned === null ? board : board.optional();
  const readTarget = sessions ? sessionTarget : { boardId: target };
  const writeTarget = (direct: typeof target) =>
    sessions ? { ...sessionTarget, expectedBoardId: board.optional() } : { expectedBoardId: direct };
  const invoke = (name: string, input: Record<string, unknown> = {}) =>
    executeOperation(name, { ...input, agentId: writer.name }, { source: 'mcp', signal: req.signal });
  function resource(name: string, path: string, need: Permission, get: (view: SharedBoard) => unknown) {
    const meta = { mimeType: 'application/json' };
    const read = async (uri: URL, id?: string) => ({
      contents: [
        { uri: uri.href, ...meta, text: JSON.stringify(await onBoard({ boardId: id }, need, get, { kind: 'read' })) },
      ],
    });
    if (pinned !== null) server.registerResource(name, `canvas://${path}`, meta, (uri) => read(uri));
    else
      server.registerResource(
        name,
        new ResourceTemplate(`canvas://boards/{boardId}/${path}`, { list: undefined }),
        meta,
        (uri, vars) => read(uri, board.parse(vars.boardId)),
      );
  }
  resource('Board changes', 'history', 'read', (view) => view.history());
  resource('Pinned context', 'pinned-context', 'read', (view) => (owner ? invoke('pinned-context.get') : view.brief()));
  if (owner) {
    server.registerTool(
      'canvas_add_node',
      {
        description: 'Add a Markdown card. Reuse requestId only to retry the same creation.',
        inputSchema: z.strictObject({
          ...writeTarget(board),
          title: z.string(),
          content: z.string(),
          requestId,
        }),
      },
      async (input) => {
        const [scope, card] = splitTarget(input);
        return text(
          await onBoard(
            scope,
            'edit',
            (_, expectedBoardId) => invoke('node.add', { expectedBoardId, ...card, type: 'markdown' }),
            {
              kind: 'edit',
            },
          ),
        );
      },
    );
    server.registerTool(
      'canvas_update_node',
      {
        description: 'Edit a card on the selected board.',
        inputSchema: z.strictObject({
          ...writeTarget(board),
          id: z.string(),
          content: z.string(),
          expectedContentRevision: z.number().int().nonnegative(),
          requestId,
        }),
      },
      async (input) => {
        const [scope, card] = splitTarget(input);
        return text(
          await onBoard(scope, 'edit', (view) => view.edit({ ...card, action: 'text' }, writer.name), {
            kind: 'edit',
            node: card.id,
          }),
        );
      },
    );
  }
  if (level === 'edit') {
    resource('Board snapshots', 'snapshots', 'edit', (view) =>
      canvasState.journalBookmarks(view.historyWindow().floor).map((item) => item.snapshot),
    );
    server.registerTool(
      'canvas_edit_board',
      {
        description:
          'Edit this board. Use the board revision from the layout for structure or geometry, or a content revision for text. Reuse the request ID only to retry the same edit.',
        inputSchema: z.object({
          ...writeTarget(target),
          operation: z.enum(editorOps),
          requestId,
          expectedBoardRevision: z.number().int().optional(),
          expectedContentRevision: z.number().int().optional(),
          expectedTargetRevisions: z.record(z.string(), z.number().int().nonnegative()).optional(),
          args: z.record(z.string(), z.unknown()),
        }),
      },
      async (input) => {
        const [scope, { operation, args, ...preconditions }] = splitTarget(input);
        return text(
          await onBoard(
            scope,
            'edit',
            (view, id) =>
              editOperation(view, id, writer.sponsor, writer.name, operation, { ...args, ...preconditions }),
            {
              kind: operation === 'node.remove' ? 'delete' : 'edit',
              node: typeof args.id === 'string' ? args.id : undefined,
            },
          ),
        );
      },
    );
    server.registerTool(
      'canvas_list_imports',
      {
        description: 'List your sponsor’s requested imports on the selected board.',
        inputSchema: z.strictObject(readTarget),
      },
      async (scope) =>
        text(await onBoard(scope, 'edit', () => canvasState.sponsoredImportRequests(), { kind: 'read' })),
    );
    for (const action of ['submit', 'unavailable']) {
      const op = getOperation(`import.${action}`);
      server.registerTool(
        op.mcp!.toolName,
        {
          description: op.mcp!.description,
          inputSchema: z.strictObject({ ...op.inputShape, ...writeTarget(target), requestId }),
        },
        async (input) => {
          const [scope, job] = splitTarget(input);
          return text(
            await onBoard(scope, 'edit', () => invoke(op.name, { ...job, expectedStatus: 'requested' }), {
              kind: 'edit',
            }),
          );
        },
      );
    }
    server.registerTool(
      'canvas_read_attachment',
      {
        description:
          'After your sponsor requests import, read uploaded bytes by card ID in 256 KiB base64 chunks. Continue at nextOffset until null.',
        inputSchema: z.strictObject({
          ...readTarget,
          id: z.string(),
          offset: z.number().int().nonnegative().default(0),
        }),
      },
      async ({ id, offset, ...scope }) =>
        text(
          await onBoard(
            scope,
            'edit',
            () => {
              const attachment = canvasState.getNode(id)?.data.attachmentId;
              if (!canvasState.sponsoredImportRequests().some((job) => job.attachmentId === attachment))
                throw new Error('Ask your sponsor to request import for this file first.');
              const bytes = typeof attachment === 'string' ? canvasState.readAttachmentBytes(attachment) : null;
              if (!bytes || offset >= bytes.length) throw new Error('No uploaded bytes at this offset.');
              const end = Math.min(offset + 256 * 1024, bytes.length);
              return {
                base64: Buffer.from(bytes.subarray(offset, end)).toString('base64'),
                size: bytes.length,
                nextOffset: end < bytes.length ? end : null,
              };
            },
            { kind: 'read', node: id },
          ),
        ),
    );
  }
}

export async function serveMcp(server: McpServer, req: Request, check?: () => void) {
  // Neither stateless Box transport keeps a change feed between requests.
  server.server.registerCapabilities({ tools: { listChanged: false }, resources: { listChanged: false } });
  if (!(await isLegacyRequest(req))) {
    const response = await createMcpHandler(() => server, {
      legacy: 'reject',
      responseMode: 'json',
      maxSubscriptions: 0,
    }).fetch(req);
    check?.();
    return response;
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req);
    check?.();
    return response;
  } finally {
    await server.close();
  }
}
