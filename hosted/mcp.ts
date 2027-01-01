import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  ResourceTemplate,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { join } from 'node:path';
import { z } from 'zod';
import { loadCanvasSkills } from '../src/mcp/skills.js';
import { attachBoardFile } from '../src/server/canvas-operations.js';
import { withCurrentActor } from '../src/server/attribution.js';
import { assertAgentWriteAllowed } from '../src/server/operations/registry.js';
import { OperationError } from '../src/server/operations/types.js';
import { fetchWebpageSnapshot, UnsafeWebpageUrl } from '../src/server/webpage-node.js';
import { agentPresence } from '../src/server/agent-presence.js';
import { waitForAxCondition } from '../src/server/ax-wait.js';
import { canvasState } from '../src/server/canvas-state.js';
import { executeOperation, getOperation } from '../src/server/operations/index.js';
import { registerEditHelp } from './edit-help.js';
import { batchOps, editorOps, editOperation, WebpageSnapshotRequired } from './editor.js';
import type { boardGrants } from './grants.js';
import { commentInput, requestId, sharedBoard, type SharedBoard } from './shared-board.js';
import { boardImageDescription, boardImageReply, renderBoardImage } from '../src/server/board-image.js';
import { type UploadUrl, uploadType, uploadTypes } from './uploads.js';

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
export type BoardActivity = {
  kind: 'read' | 'edit' | 'delete';
  node?: string;
  operation?: string;
  args?: Record<string, unknown>;
};
const fileLimit = 256 * 1024;
type BoardCall = <T>(
  target: BoardTarget,
  need: Permission,
  run: (view: SharedBoard, id: string, session?: string) => T,
  activity?: BoardActivity,
) => T | Promise<T>;
/** Every role sees the same tools, because clients keep the list they first read. The role is checked per call. */
export function requireRole(role: Permission, need: Permission) {
  if (role === 'edit' || role === need || need === 'read') return;
  const may = role === 'read' ? 'view' : 'view and comment on';
  throw new OperationError(`You can only ${may} this board. Ask its owner for ${need} access.`, 403);
}
const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

async function editReply(run: () => unknown) {
  try {
    return text(await run());
  } catch (error) {
    if (!(error instanceof OperationError && error.status === 409 && error.details?.currentRevision !== undefined))
      throw error;
    return { isError: true, ...text({ ok: false, error: error.message, ...error.details }) };
  }
}

export const boardMarkupInstructions =
  'Import documents, notes and wiki pages as editable Markdown cards containing the full text. A source URL or path may accompany the content, never replace it. Hosted Canvas cannot read workspace files. Convert internal page links to [[board-id#card-id|label]] and references edges; use board cards as portals to subboards. ' +
  'Use edge.add for structural links that tools and the relations overview can read. An annotation.add arrow between cards is visual emphasis only; it can stand alone or accompany an edge.';

/** Stateless Streamable HTTP. The authenticated writer, never tool arguments, supplies attribution. */
export async function hostedMcp(
  req: Request,
  writer: { name: string; sponsor: string },
  ownerId: string,
  grants: ReturnType<typeof boardGrants>,
  pinned: string | null,
  uploadUrl: UploadUrl,
  stillConnected: () => boolean,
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
  const server = new McpServer(
    { name: 'pmx-canvas-box', version: '1' },
    {
      instructions:
        'Read skill://working-on-canvas/SKILL.md via resources/read if supported. ' +
        'Writer connection: list boards if available, then canvas_get_layout with boardId or {} for a fixed board. Check the target and role before acting. Visible tools do not grant permission. Use canvas_help before canvas_edit_board and expectedBoardId on writes. Use canvas_upload_file for media. No OAuth session keys. ' +
        boardMarkupInstructions,
    },
  );
  const board = z.string().min(1);
  const target = pinned === null ? board : board.optional();
  function onBoard<T>(target: BoardTarget, need: Permission, run: (view: SharedBoard, id: string) => T) {
    const boardId = target.expectedBoardId ?? target.boardId ?? pinned;
    if (!boardId || (pinned !== null && pinned !== boardId)) throw new Error('Board unavailable.');
    const view = sharedBoard(writer.sponsor, ownerId, grants, boardId);
    requireRole(view.requireBoard(), need);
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
            ? {
                boardId: id,
                revision: canvasState.boardStorageRevision,
                work: view.snapshot().board.work,
                layout: await invoke('layout.get'),
              }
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
  if (!owner)
    server.registerTool(
      'canvas_comment',
      {
        description: 'Post to everyone who can read this board. Reuse requestId only to retry the same post.',
        inputSchema: commentInput.extend({ expectedBoardId: target }),
      },
      async ({ expectedBoardId, ...input }) =>
        text(onBoard({ expectedBoardId }, 'comment', (view) => view.comment(input, writer.name))),
    );
  registerBoardOperations(server, req, writer, owner, pinned, onBoard, uploadUrl);
  return serveMcp(server, req, () => {
    if (!stillConnected()) throw new OperationError('Agent access was revoked.', 403);
  });
}

/** The same authoring, import and resource contracts for both hosting modes. */
export function registerBoardOperations(
  server: McpServer,
  req: Request,
  writer: { name: string; sponsor: string },
  owner: boolean,
  pinned: string | null,
  onBoard: BoardCall,
  uploadUrl: UploadUrl,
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
  server.registerTool(
    'canvas_board_image',
    {
      description: boardImageDescription,
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.strictObject({ ...readTarget, nodeId: z.string().min(1).optional() }),
    },
    async ({ nodeId, ...scope }) => {
      return onBoard(
        scope,
        'read',
        async (view, id) => {
          const layout = view.imageLayout(view.snapshot());
          const image = await renderBoardImage(id, layout, nodeId);
          // Re-project through the original grant epoch. Linked boards may have become private during capture.
          if (JSON.stringify(layout) !== JSON.stringify(view.imageLayout(view.snapshot())))
            throw new OperationError('Board changed. Retry image.', 409);
          return boardImageReply(image);
        },
        { kind: 'read', node: nodeId },
      );
    },
  );
  if (owner) {
    server.registerTool(
      'canvas_add_node',
      {
        description:
          'Add an editable Markdown card. Put the document text in content; a source link is optional. Reuse requestId only to retry the same creation.',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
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
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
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
        return editReply(() =>
          onBoard(scope, 'edit', (view) => view.edit({ ...card, action: 'text' }, writer.name), {
            kind: 'edit',
            node: card.id,
          }),
        );
      },
    );
  }
  registerEditHelp(server, editorOps, batchOps);
  resource('Board snapshots', 'snapshots', 'edit', (view) =>
    canvasState.journalBookmarks(view.historyWindow().floor).map((item) => item.snapshot),
  );
  server.registerTool(
    'canvas_edit_board',
    {
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      description: `Edit the selected board. Call canvas_help({op: operation}) for args and revision requirements before editing. Keep requestId and revisions outside args. Use canvas_get_layout revision as expectedBoardRevision except for non-group node.add and content-only node.update (use expectedContentRevision). Advance to afterRevision only when beforeRevision matches on this board. Refresh on gaps or conflicts. For node.add use {type:"markdown",content,position:{x,y},size:{width,height}} or {type:"webpage",url}. Keep each nodeId and verify the final layout together. Move cards with canvas.apply-updates {updates:[{id,position:{x,y}}]} in visual order (one Undo). Text annotation font size is width. For graph.add, height sizes the chart and nodeHeight sizes the frame. ${boardMarkupInstructions}`,
      inputSchema: z.object({
        ...writeTarget(target),
        operation: z.enum([...editorOps, 'batch']),
        requestId,
        expectedBoardRevision: z.number().int().optional(),
        expectedContentRevision: z.number().int().optional(),
        expectedTargetRevisions: z.record(z.string(), z.number().int().nonnegative()).optional(),
        args: z.record(z.string(), z.unknown()).describe('Use argsSchema from canvas_help({op: operation}).'),
      }),
    },
    async (input) => {
      const [scope, { operation, args, ...preconditions }] = splitTarget(input);
      if (operation === 'batch' && Object.keys(args).some((key) => key !== 'operations'))
        throw new OperationError(
          'Batch args accept only operations. Pass expectedBoardRevision and requestId at the top level.',
        );
      const edit = (webpage?: Record<string, unknown>) =>
        onBoard(
          scope,
          'edit',
          (view, id) =>
            editOperation(view, id, writer.sponsor, writer.name, operation, { ...args, ...preconditions }, webpage),
          {
            kind: ['node.remove', 'annotation.remove', 'edge.remove', 'group.remove'].includes(operation)
              ? 'delete'
              : 'edit',
            operation,
            args,
            node: operation.startsWith('node.') && typeof args.id === 'string' ? args.id : undefined,
          },
        );
      try {
        return await editReply(edit);
      } catch (pending) {
        if (!(pending instanceof WebpageSnapshotRequired)) throw pending;
        const url = pending.message;
        let webpage: Record<string, unknown>;
        try {
          webpage = {
            ...(await fetchWebpageSnapshot(url, { publicOnly: true, signal: req.signal })),
            status: 'ready',
          };
        } catch (error) {
          req.signal.throwIfAborted();
          if (error instanceof UnsafeWebpageUrl) throw error;
          webpage = { url, status: 'error', error: 'Could not load the public page snapshot.' };
        }
        return editReply(() => edit(webpage));
      }
    },
  );
  server.registerTool(
    'canvas_upload_file',
    {
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description:
        'Put one file from your machine on the board: an image card, a playable video, audio or 3D model card, or a document card. Omit base64 to get a one-time uploadUrl for files up to 20 MiB (images up to 3 MiB), then run the returned command with your file path. The card appears when the upload finishes. Without a shell, send base64 for files up to 256 KiB. The human requests document import and reviews the draft separately.',
      inputSchema: z.strictObject({
        ...writeTarget(target),
        name: z
          .string()
          .trim()
          .min(1)
          .max(255)
          // A Unicode property escape in the advertised JSON Schema breaks some clients' tool discovery.
          .refine((name) => !/[/\\\p{Cc}]/u.test(name), 'Use a filename without path separators or control characters.')
          .describe(`Filename without path separators or control characters. Types: ${uploadTypes}.`),
        base64: z
          .string()
          .min(4)
          .max(4 * Math.ceil(fileLimit / 3), 'File exceeds 256 KiB. Omit base64 to get an uploadUrl.')
          .optional()
          .describe('Standard padded base64, only for files up to 256 KiB. Omit it to get an uploadUrl.'),
        x: z.number().optional().describe('Omit x and y to use free space.'),
        y: z.number().optional(),
        requestId,
      }),
    },
    async (input) => {
      const [scope, { name, base64, x, y, requestId }] = splitTarget(input);
      const { mime, check } = uploadType(name);
      const save = (bytes: Buffer, target: BoardTarget = scope) => {
        check(bytes);
        return onBoard(
          target,
          'edit',
          (view, boardId) =>
            mime.startsWith('image/')
              ? editOperation(view, boardId, writer.sponsor, writer.name, 'node.add', {
                  type: 'image',
                  title: name,
                  content: `data:${mime};base64,${bytes.toString('base64')}`,
                  ...((x !== undefined || y !== undefined) && { position: { x: x ?? 40, y: y ?? 40 } }),
                  requestId,
                })
              : withCurrentActor({ actor: 'agent', source: 'mcp', agentId: writer.name }, () =>
                  attachBoardFile(
                    {
                      boardId,
                      name,
                      mime,
                      bytes,
                      x: x ?? 40,
                      y: y ?? 40,
                      boardLimit: { bytes: 64 * 1024 * 1024, files: 512 },
                    },
                    requestId,
                    (p) => assertAgentWriteAllowed('node.add', p, writer.name),
                  ),
                ),
          { kind: 'edit' },
        );
      };
      if (base64 === undefined) {
        // Refuse a role that cannot upload now, and end the link with the session that asked for it.
        const sessionId = await onBoard(scope, 'edit', (_view, _board, session) => session);
        const link = uploadUrl((bytes) => save(bytes, { ...scope, sessionId }));
        return text({ ...link, command: `curl --fail-with-body -T <file path> '${link.uploadUrl}'` });
      }
      const bytes = Buffer.from(base64, 'base64');
      if (bytes.length > fileLimit) throw new Error('File exceeds 256 KiB. Omit base64 to get an uploadUrl.');
      if (!bytes.length || bytes.toString('base64') !== base64)
        throw new Error('Send non-empty standard padded base64 without whitespace.');
      return text(await save(bytes));
    },
  );
  server.registerTool(
    'canvas_list_imports',
    {
      description: 'List your sponsor’s requested imports on the selected board.',
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject(readTarget),
    },
    async (scope) =>
      text(
        await onBoard(scope, 'edit', () => canvasState.sponsoredImportRequests(), {
          kind: 'read',
          operation: 'import.list',
        }),
      ),
  );
  for (const action of ['submit', 'unavailable']) {
    const op = getOperation(`import.${action}`);
    server.registerTool(
      op.mcp!.toolName,
      {
        description: op.mcp!.description,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        inputSchema: z.strictObject({ ...op.inputShape, ...writeTarget(target), requestId }),
      },
      async (input) => {
        const [scope, job] = splitTarget(input);
        return text(
          await onBoard(scope, 'edit', () => invoke(op.name, { ...job, expectedStatus: 'requested' }), {
            kind: 'edit',
            operation: op.name,
            args: job,
          }),
        );
      },
    );
  }
  server.registerTool(
    'canvas_read_attachment',
    {
      annotations: { readOnlyHint: true },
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

let skills: ReturnType<typeof loadCanvasSkills> | undefined;

export async function serveMcp(server: McpServer, req: Request, check?: () => void) {
  skills ??= loadCanvasSkills(join(import.meta.dir, 'skills'));
  (await skills).attach(server);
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
