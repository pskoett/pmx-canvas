import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { OperationError } from '../src/server/operations/types.js';
import { commentInput, editInput } from './shared-board.js';
import type { BoardSessions } from './board-sessions.js';

export async function sessionMcp(req: Request, store: BoardSessions, connection: string) {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const server = new McpServer({ name: 'pmx-canvas', version: '1' }),
    sessionId = z.uuid();
  const target = { boardId: z.string().min(1).optional(), sessionId: sessionId.optional() };
  const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });
  const deliveryChecks: (() => unknown)[] = [() => store.connected(connection)];
  function task<T>(
    input: { boardId?: string; sessionId?: string },
    need: 'read' | 'comment' | 'edit',
    fn: (ctx: ReturnType<BoardSessions['access']>) => T,
    emptyPoll = false,
  ) {
    return store.admit(() => {
      if (!!input.sessionId === !!input.boardId)
        throw new OperationError('Specify a boardId or a handoff sessionId.', 400);
      const id = input.sessionId ?? store.direct(input.boardId!, connection, !emptyPoll);
      if (!id) return text([]);
      const check = () => {
        const ctx = store.access(id, connection);
        if ((need === 'edit' && ctx.effective !== 'edit') || (need === 'comment' && ctx.effective === 'read'))
          throw new OperationError(`${need} permission required.`, 403);
        return ctx;
      };
      deliveryChecks.push(check);
      const result = fn(check());
      store.contact(id);
      return text(result);
    });
  }
  server.registerTool(
    'canvas_list_boards',
    { description: 'List boards you can access directly with this connection.', inputSchema: z.strictObject({}) },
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
      description: 'Join the board task your account started, check it, or end it.',
      inputSchema: z.strictObject({ sessionId, action: z.enum(['join', 'status', 'end']) }),
    },
    ({ sessionId: id, action }) =>
      store.admit(() => {
        if (action === 'join') {
          deliveryChecks.push(() => store.access(id, connection));
          return text(store.join(id, connection));
        }
        const { s, effective } = store.access(id, connection);
        if (action === 'status') {
          store.contact(id);
          deliveryChecks.push(() => store.access(id, connection));
        }
        return text(
          action === 'end' ? store.end(id, s.subject) : { state: s.state, boardId: s.board, role: effective },
        );
      }),
  );
  server.registerTool(
    'canvas_get_layout',
    {
      description: 'Read a board by boardId; use id to focus one card. A private handoff can supply sessionId instead.',
      inputSchema: z.strictObject({ ...target, id: z.string().optional() }),
    },
    ({ id, ...scope }) =>
      task(scope, 'read', ({ s, view }) => {
        const board = view.snapshot().board;
        const result = id ? board.nodes.find((n) => n.id === id) : board;
        if (!result) throw new Error('Card unavailable.');
        store.activity(s, 'read', id);
        return result;
      }),
  );
  server.registerTool(
    'canvas_edit_board',
    {
      description: 'Change a card on the addressed board using its revision and a unique requestId.',
      inputSchema: z.strictObject({ ...target, edit: editInput }),
    },
    ({ edit, ...scope }) =>
      task(scope, 'edit', ({ s, view }) => {
        const result = view.edit(edit, s.id);
        store.activity(s, edit.action === 'delete' ? 'delete' : 'edit', edit.id);
        return result;
      }),
  );
  server.registerTool(
    'canvas_comment',
    {
      description: 'Comment on the addressed board. Visible to people with board access.',
      inputSchema: commentInput.extend(target),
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
      description: 'Claim your starter’s queued instructions between steps. Mark each received instruction by ID.',
      inputSchema: z.strictObject({ ...target, action: z.enum(['claim', 'mark']), id: z.uuid().optional() }),
    },
    (input) =>
      task(
        input,
        'read',
        ({ s }) => store.inbox(s.id, connection, input.action === 'mark' ? z.uuid().parse(input.id) : undefined),
        input.action === 'claim',
      ),
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req);
    for (const check of deliveryChecks) check();
    return response;
  } finally {
    await server.close();
  }
}
