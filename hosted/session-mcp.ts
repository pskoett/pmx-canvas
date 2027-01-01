import { McpServer } from '@modelcontextprotocol/server';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { OperationError } from '../src/server/operations/types.js';
import { canvasState } from '../src/server/canvas-state.js';
import {
  boardsPayload,
  deletionInstructions,
  libraryDescription,
  libraryInput,
} from '../src/server/operations/ops/boards.js';
import { searchCanvasNodes } from '../src/server/operations/ops/query.js';
import { categorySchema, folderPropertiesSchema } from '../src/server/knowledge-lifecycle.js';
import { relationPresetSchema } from '../src/shared/relations.js';
import { assertAgentWriteAllowed, getOperation } from '../src/server/operations/registry.js';
import { emitPrimaryWorkbenchEvent } from '../src/server/server.js';
import { withCurrentActor } from '../src/server/attribution.js';
import {
  boardMarkupInstructions,
  type BoardTarget,
  registerBoardOperations,
  requireRole,
  serveMcp,
  sessionTarget,
} from './mcp.js';
import { boardName, commentInput, createHostedBoard, requestId, type SharedSnapshot } from './shared-board.js';
import { type BoardSessions, steeringWaitMs } from './board-sessions.js';
import type { UploadUrl } from './uploads.js';
import { connectorInfo } from './connector-brand.js';
import { messageDescription, messageShape } from '../src/server/peer-messages.js';

// Keep only fingerprints of authorized replies. A changed frame (including card order,
// membership or links) needs a replacement, never a partial merge into stale geometry.
const baselines = new Map<string, { frame: string; cards: string[] }>();
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function layoutReply({ board, pins }: SharedSnapshot, sessionId: string, compact: boolean, since?: string) {
  const { nodes, readme, revision, ...rest } = board;
  const spatial = ({ content: _, display, ...node }: (typeof nodes)[number]) => ({
    ...node,
    children: display.children,
    parentGroup: display.parentGroup,
  });
  const cards = compact ? nodes.map(spatial) : nodes;
  const header = { ...rest, readme: compact && readme ? spatial(readme) : readme };
  const current = { sessionId, revision, pins };
  if (!since) return { ...header, ...current, nodes: cards };

  const frame = digest([sessionId, compact, header, cards.map((card) => card.id)]);
  const hashes = cards.map(digest);
  const cursor = digest([frame, current, hashes]);
  const previous = baselines.get(since);
  baselines.set(cursor, { frame, cards: hashes });
  if (baselines.size > 64) baselines.delete(baselines.keys().next().value!);
  if (previous?.frame !== frame) return { ...header, ...current, nodes: cards, cursor, reset: true };
  return { ...current, cursor, reset: false, nodes: cards.filter((_, i) => previous.cards[i] !== hashes[i]) };
}

export async function sessionMcp(req: Request, store: BoardSessions, connection: string, uploadUrl: UploadUrl) {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const client = store.client(connection);
  const server = new McpServer(connectorInfo(store.origin), {
      instructions:
        'Read skill://working-on-canvas/SKILL.md via resources/read if supported. Join private handoffs with canvas_session, not a direct board read. Tool visibility does not grant permission. ' +
        (client.owner
          ? `To make a new board or subboard, start with canvas_create_board. Use canvas_manage_library for board and folder management. ${deletionInstructions} `
          : 'Only the Box owner can create boards. ') +
        boardMarkupInstructions,
    }),
    sessionId = z.uuid();
  const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });
  const deliveryChecks: (() => unknown)[] = [() => store.connected(connection)];
  // Agents forget to poll. Say so on any reply when the person's instructions are waiting.
  let current: string | null = null;
  const register = server.registerTool.bind(server) as (name: string, config: object, run: ToolRun) => unknown;
  type ToolRun = (...args: unknown[]) => unknown;
  server.registerTool = ((name: string, config: object, run: ToolRun) =>
    register(name, config, async (...args) => {
      const reply = (await run(...args)) as { content: object[] };
      const id = current;
      const waiting = id && name !== 'canvas_steering' ? store.admit(() => store.waiting(id, connection)) : 0;
      return waiting
        ? {
            ...reply,
            content: [
              ...reply.content,
              {
                type: 'text',
                text: `Your person sent ${waiting} new instruction${waiting === 1 ? '' : 's'} from the board. Before your next step, call canvas_steering with action claim and sessionId ${id}, carry out each one, then mark it by id.`,
              },
            ],
          }
        : reply;
    })) as typeof server.registerTool;
  function admit<T>(
    input: BoardTarget & { threadKey?: string },
    need: 'read' | 'comment' | 'edit',
    fn: (ctx: ReturnType<BoardSessions['access']>) => T,
    steeringClaim = false,
  ) {
    return store.admit(() => {
      const board = input.boardId ?? input.expectedBoardId;
      if (!input.sessionId && !board) throw new OperationError('Specify a boardId or a handoff sessionId.', 400);
      if (input.expectedBoardId && input.expectedBoardId !== board)
        throw new OperationError('Board IDs do not match.', 400);
      const id =
        input.sessionId ??
        store.direct(board!, connection, !steeringClaim || store.leftBehind(board!, connection), input.threadKey);
      if (!id) return null;
      const access = () => {
        const ctx = store.access(id, connection);
        if (board && ctx.s.board !== board) throw new OperationError('Board does not match the session.', 400);
        return ctx;
      };
      deliveryChecks.push(access);
      const ctx = access();
      // Refuse a role with no session check pending: the throw rolls back a session opened by this call, and the
      // agent should read a tool error, not an HTTP 403. Losing the role mid-call still withholds the reply.
      deliveryChecks.pop();
      requireRole(ctx.effective, need);
      deliveryChecks.push(() => requireRole(access().effective, need));
      // A direct session can see links to other granted boards, even when addressed by sessionId.
      // Steering returns only this session's inbox. Other boards changing must not discard a leased message.
      if (!steeringClaim && !ctx.s.body && !client.owner) {
        const stamp = store.grantStamp(client.subject);
        deliveryChecks.push(() => {
          if (stamp !== store.grantStamp(client.subject)) throw new OperationError('Board access changed. Retry.', 409);
        });
      }
      const result = fn(ctx);
      store.contact(id);
      current = id;
      return { result, id };
    });
  }
  function task<T>(
    input: BoardTarget,
    need: 'read' | 'edit' | 'comment',
    fn: (ctx: ReturnType<BoardSessions['access']>) => T,
  ) {
    return text(admit(input, need, fn)?.result ?? []);
  }
  registerBoardOperations(
    server,
    req,
    { name: connection, sponsor: client.subject },
    client.owner,
    null,
    async (scope, need, run, activity) => {
      const removing = activity?.operation?.endsWith('.remove');
      let targets: ReturnType<BoardSessions['receiptTargets']> = [];
      const admitted = admit(scope, need, ({ s, view }) => {
        if (removing && activity) targets = store.receiptTargets(s, activity);
        return canvasState.withBoardWriter(
          s.subject,
          connection,
          () => canvasState.withBoard(s.board, () => run(view, s.board, s.id)),
          view.mayEdit,
          view.editFloor,
        );
      });
      if (!admitted) throw new OperationError('Board unavailable.', 403);
      const result = await admitted.result;
      if (activity) {
        const { s } = store.access(admitted.id, connection);
        if (!removing) targets = store.receiptTargets(s, activity, result);
        if (!targets.length && !removing) store.activity(s, activity.kind, activity.operation, activity.operation);
        const points = targets.flatMap((t) => t.points ?? []);
        for (const target of targets)
          store.activity(
            s,
            activity.kind,
            target.key,
            target.title,
            target === targets.at(-1) && points.length
              ? {
                  id: crypto.randomUUID(),
                  points,
                  annotationId: target.annotationId,
                  edgeId:
                    activity.operation === 'edge.add' && target.relationTargetId
                      ? target.key.slice('edge:'.length)
                      : undefined,
                  relationTargetId: target.relationTargetId,
                }
              : undefined,
          );
      }
      return result;
    },
    uploadUrl,
    true,
  );
  if (client.owner) {
    const owner = () => {
      const caller = store.client(connection);
      if (!caller.owner) throw new OperationError('Box owner permission required.', 403);
      return caller.subject;
    };
    server.registerTool(
      'canvas_manage_library',
      {
        description:
          libraryDescription +
          ' Use overview for the Home Map, search with query for matching cards, and knowledge-list for the review queue, categories, folder properties and shared relation presets. Edit these with category-set/remove, folder-set or relation-preset-set/remove.',
        inputSchema: libraryInput
          .extend({
            operation: z.enum([
              ...libraryInput.shape.operation.options,
              'overview',
              'search',
              'knowledge-list',
              'category-set',
              'category-remove',
              'folder-set',
              'relation-preset-set',
              'relation-preset-remove',
            ]),
            category: categorySchema.optional(),
            query: z.string().trim().min(1).optional(),
            preset: relationPresetSchema.optional(),
            id: z.string().optional(),
            categoryId: folderPropertiesSchema.shape.categoryId.optional(),
            lifecycleOverride: folderPropertiesSchema.shape.lifecycleOverride.optional(),
          })
          .strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      },
      (input) =>
        store.admit(() => {
          owner();
          if (input.operation === 'overview') return text(boardsPayload());
          if (input.operation === 'search') {
            if (!input.query) throw new OperationError('Supply query.');
            return text(
              searchCanvasNodes(input.query, { scope: 'library', folder: input.path, boardId: input.boardId }),
            );
          }
          const op = libraryInput.shape.operation.safeParse(input.operation).success
            ? 'board.library'
            : `knowledge.${input.operation === 'knowledge-list' ? 'list' : input.operation}`;
          assertAgentWriteAllowed(op, input, connection);
          return text(
            withCurrentActor({ actor: 'agent', source: 'mcp', agentId: connection }, () =>
              getOperation(op).executeInTransaction!(input, { emit: emitPrimaryWorkbenchEvent }),
            ),
          );
        }),
    );
    server.registerTool(
      'canvas_create_board',
      {
        description:
          'Create a new empty board without switching anyone’s open board. Supply name and a fresh UUID as requestId (in a shell: node -p "crypto.randomUUID()"). Retry with the same ID. Read it with canvas_get_layout, boardId and a fresh threadKey UUID. For a subboard, link the child on the parent using canvas_edit_board operation node.add, args {type:"board", title, data:{boardId:childId}}, expectedTargetRevisions:{[childId]:childRevision}, and the parent sessionId. A board card is a link, not an access grant.',
        inputSchema: z.strictObject({ name: boardName, requestId }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      ({ name, requestId }) =>
        store.admit(() => {
          const board = createHostedBoard(owner(), requestId, name, null, connection);
          return text({ boardId: board.id, name: board.name });
        }),
    );
  }
  if (!client.owner)
    server.registerTool(
      'canvas_set_personal_pin',
      {
        description: 'Pin or unpin this shared board for your own account. Does not change the owner’s Library.',
        inputSchema: z.strictObject({ ...sessionTarget, pinned: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      ({ pinned, ...scope }) =>
        task(scope, 'read', ({ view }) => {
          view.pinBoard(pinned);
          return { pinned };
        }),
    );
  server.registerTool(
    'canvas_export_board',
    {
      description:
        'Save the signed-in user’s offline HTML board export from the returned text/html resource. Export does not grant board access.',
      inputSchema: z.strictObject(sessionTarget),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (scope) => {
      const admitted = admit(scope, 'read', ({ view, s }) => {
        const before = view.snapshot();
        deliveryChecks.push(() => {
          const after = view.snapshot();
          if (JSON.stringify([before.board, before.comments]) !== JSON.stringify([after.board, after.comments]))
            throw new OperationError('Board changed. Retry export.', 409);
        });
        return { boardId: s.board, html: view.render(before) };
      });
      if (!admitted) throw new OperationError('Board unavailable.', 403);
      return {
        content: [
          {
            type: 'resource',
            resource: {
              uri: `canvas://boards/${admitted.result.boardId}/export.html`,
              mimeType: 'text/html',
              text: await admitted.result.html,
            },
          },
        ],
      };
    },
  );
  server.registerTool(
    'canvas_list_boards',
    {
      description: 'List boards you can access directly with this connection.',
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    () => {
      const boards = store.boards(connection);
      deliveryChecks.push(() => {
        if (JSON.stringify(store.boards(connection)) !== JSON.stringify(boards))
          throw new OperationError('Board access changed. Retry.', 409);
      });
      return text(boards);
    },
  );
  server.registerTool(
    'canvas_session',
    {
      description:
        'Join, check or end your task. After the task, follow the join response’s followUp instructions to listen for steering. End it only when your person asks. Join returns current text and contentRevision for the original selection. On your first join pass a private messageKey UUID you generate and keep for canvas_messages; repeat it on a retry. Without it this session has no agent messages. Rejoin once to verify several selected edits together. For board scope use canvas_get_layout.',
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      inputSchema: z.strictObject({
        sessionId,
        action: z.enum(['join', 'status', 'end']),
        messageKey: z.uuid().optional(),
      }),
    },
    ({ sessionId: id, action, messageKey }) =>
      store.admit(() => {
        if (action === 'join') {
          deliveryChecks.push(() => store.access(id, connection));
          const joined = store.join(id, connection, messageKey);
          current = id;
          return text(joined);
        }
        const { s, effective } = store.access(id, connection);
        if (action === 'status') {
          store.contact(id);
          current = id;
          deliveryChecks.push(() => store.access(id, connection));
        }
        return text(
          action === 'end' ? store.finish(id, connection) : { state: s.state, boardId: s.board, role: effective },
        );
      }),
  );
  server.registerTool(
    'canvas_get_layout',
    {
      description:
        'Start with boardId and a fresh threadKey UUID. Reuse sessionId on every call for independent cursors and steering. Use compact:true for placement, id for one full card. Board reads include personal pins. For repeated reads pass since:"start", then since:cursor. Replace on reset:true, otherwise replace returned nodes by ID. Always refresh pins and revision.',
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({
        ...sessionTarget,
        id: z.string().optional(),
        threadKey: z.uuid().optional(),
        compact: z.boolean().optional(),
        since: z.string().min(1).optional(),
      }),
    },
    ({ id, compact = false, since, ...scope }) =>
      task(scope, 'read', ({ s, view }) => {
        if (id) {
          const focused = view.readCard(id);
          if (!focused) throw new Error('Card unavailable.');
          store.activity(s, 'read', id, focused.title);
          return { ...focused.card, sessionId: s.id };
        }
        const reply = layoutReply(view.snapshot(), s.id, compact, since);
        store.activity(s, 'read');
        return reply;
      }),
  );
  server.registerTool(
    'canvas_comment',
    {
      description: 'Comment on the addressed board. Visible to people with board access.',
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: commentInput.extend(sessionTarget),
    },
    ({ sessionId, boardId, ...input }) =>
      task({ sessionId, boardId }, 'comment', ({ s, view }) => {
        const result = view.comment(input, s.id);
        store.activity(s, 'comment');
        return result;
      }),
  );
  server.registerTool(
    'canvas_steering',
    {
      description:
        'Claim your starter’s instructions between steps. Mark each handled ID. After a Canvas handoff, or when asked to listen, claim with sessionId and timeoutMs 900000. Only if that call hits a client or gateway timeout, switch to timeoutMs 45000 for this session. Repeat after empty results or handled instructions. Stop on End, a stop request, cancellation, a short-call timeout or any other error.',
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: z.strictObject({
        ...sessionTarget,
        action: z.enum(['claim', 'mark']),
        id: z.uuid().optional(),
        timeoutMs: z.number().int().min(0).max(steeringWaitMs).optional(),
      }),
    },
    async (input, ctx) => {
      const { action, sessionId, timeoutMs } = input;
      if (timeoutMs && (action !== 'claim' || !sessionId))
        throw new OperationError('Waiting requires a claim with sessionId.', 400);
      if (action === 'mark')
        return task(input, 'read', ({ s }) => store.inbox(s.id, connection, { mark: z.uuid().parse(input.id) }));
      const signal = AbortSignal.any([req.signal, ctx.mcpReq.signal]);
      const claim = () => {
        signal.throwIfAborted();
        return admit(input, 'read', ({ s }) => store.inbox(s.id, connection, { timeoutMs }), true)?.result ?? [];
      };
      const messages = claim();
      if (!timeoutMs || !sessionId || !Array.isArray(messages) || messages.length) return text(messages);
      if (!(await store.waitForSteering(sessionId, connection, timeoutMs, signal))) return text([]);
      return text(claim());
    },
  );
  server.registerTool(
    'canvas_messages',
    {
      description: `${messageDescription} For a handoff pass sessionId and the private messageKey UUID you generated and passed to your first join. For direct work pass boardId and your threadKey. Another agent on your connection cannot use your mailbox without that proof.`,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: z.strictObject({
        ...sessionTarget,
        threadKey: z.uuid().optional(),
        messageKey: z.uuid().optional(),
        ...messageShape,
      }),
    },
    ({ boardId, sessionId, threadKey, messageKey, ...input }) =>
      store.admit(() => {
        const claim = input.action === 'claim';
        const id = store.messageSession({ boardId, sessionId, threadKey, messageKey }, connection, !claim);
        if (!id) return text({ messages: [] });
        if (boardId && store.access(id, connection).s.board !== boardId)
          throw new OperationError('Board does not match the session.', 400);
        const result = store.messages(id, connection, input);
        const claimed = claim ? (result.messages ?? []).map((m) => m.id) : [];
        deliveryChecks.push(() => store.assertDelivery(id, connection, claimed));
        // An empty claim is a poll: it must not keep an idle session looking active.
        if (!claim || claimed.length) store.contact(id);
        return text(result);
      }),
  );
  return serveMcp(server, req, () => {
    for (const check of deliveryChecks) check();
  });
}
