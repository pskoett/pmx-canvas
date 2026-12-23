/**
 * Agent messages between live local sessions on one board. Agents start a
 * session, then send its bearer as `x-pmx-session` (OperationExecutionOptions
 * `session`); the sender is always that session, never an input field. The
 * human reads the exchange and sets consent with the workbench token.
 *
 * This module must never import server.ts or index.ts.
 */
import { z } from 'zod';
import { SOURCE_LABEL_RE } from '../../agent-presence.js';
import { messageDescription, messageShape } from '../../peer-messages.js';
import { localPeerSessions } from '../../peer-sessions.js';
import { defineOperation, type Operation, type OperationContext } from '../types.js';

/** A signal only: the transcript never travels in the shared event stream. */
function changed(ctx: OperationContext, board: string | null): void {
  ctx.emit('peer-messages-changed', { board });
}

const startShape = {
  label: z.string().trim().min(1).max(120).optional().describe('Agent label peers see; defaults to the source label'),
  starterLabel: z.string().trim().min(1).max(120).optional().describe('Who started this agent, if known'),
  agentId: z.string().trim().min(1).max(80).optional().describe('Presence identity this session belongs to'),
  ttlSeconds: z
    .number()
    .int()
    .min(15)
    .max(86_400)
    .optional()
    .describe('Lease renewed by every call; the session ends when it lapses (default 60)'),
};
const startSchema = z.looseObject(startShape);

const sessionStartOperation = defineOperation<z.infer<typeof startSchema>, Record<string, unknown>>({
  name: 'messages.session.start',
  mutates: false,
  input: startSchema,
  inputShape: startShape,
  http: { method: 'POST', path: '/api/canvas/messages/session' },
  handler: (input, ctx) => {
    const source = ctx.source && SOURCE_LABEL_RE.test(ctx.source) ? ctx.source : 'api';
    const started = localPeerSessions.start({
      label: input.label ?? source,
      source,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.starterLabel ? { starterLabel: input.starterLabel } : {}),
      ...(input.ttlSeconds ? { ttlSeconds: input.ttlSeconds } : {}),
    });
    changed(ctx, started.board);
    return { ok: true, ...started };
  },
});

const emptyShape = {};
const emptySchema = z.looseObject(emptyShape);

const sessionRenewOperation = defineOperation<z.infer<typeof emptySchema>, Record<string, unknown>>({
  name: 'messages.session.renew',
  mutates: false,
  input: emptySchema,
  inputShape: emptyShape,
  http: { method: 'POST', path: '/api/canvas/messages/session/renew' },
  handler: (_input, ctx) => ({ ok: true, ...localPeerSessions.renew(ctx.session) }),
});

const sessionEndOperation = defineOperation<z.infer<typeof emptySchema>, Record<string, unknown>>({
  name: 'messages.session.end',
  mutates: false,
  input: emptySchema,
  inputShape: emptyShape,
  http: { method: 'DELETE', path: '/api/canvas/messages/session' },
  handler: (_input, ctx) => {
    changed(ctx, localPeerSessions.end(ctx.session));
    return { ok: true };
  },
});

const runSchema = z.looseObject(messageShape);

const runOperation = defineOperation<z.infer<typeof runSchema>, Record<string, unknown>>({
  name: 'messages.run',
  mutates: false,
  input: runSchema,
  inputShape: messageShape,
  http: { method: 'POST', path: '/api/canvas/messages' },
  mcp: {
    toolName: 'canvas_messages',
    description: `${messageDescription} Pass the same private threadKey on every call.`,
    session: true,
    extraShape: {
      threadKey: z
        .uuid()
        .describe(
          'A UUID you generate once for this conversation and reuse on every call. It is your session: never share it or use another one.',
        ),
    },
    // The MCP server resolves the key to its session; it never reaches the mailbox.
    buildInput: ({ threadKey: _key, ...input }) => input,
  },
  handler: (input, ctx) => {
    // Routing selects the board; the mailbox rejects any other unknown field.
    const { targetBoardId: _board, agentId: _agent, ...request } = input;
    const { board, result } = localPeerSessions.run(ctx.session, request);
    if (input.action !== 'peers') changed(ctx, board);
    return { ok: true, ...result };
  },
});

const sessionsGetOperation = defineOperation<z.infer<typeof emptySchema>, Record<string, unknown>>({
  name: 'messages.sessions.get',
  mutates: false,
  input: emptySchema,
  inputShape: emptyShape,
  http: { method: 'GET', path: '/api/canvas/messages/sessions' },
  handler: () => ({ ok: true, ...localPeerSessions.list() }),
});

const modeShape = { session: z.uuid(), mode: z.enum(['off', 'own']) };
const modeSchema = z.looseObject(modeShape);

const modeSetOperation = defineOperation<z.infer<typeof modeSchema>, Record<string, unknown>>({
  name: 'messages.mode.set',
  mutates: false,
  input: modeSchema,
  inputShape: modeShape,
  http: { method: 'POST', path: '/api/canvas/messages/mode' },
  handler: (input, ctx) => {
    const view = localPeerSessions.setMode(input.session, input.mode);
    changed(ctx, view.board);
    return { ok: true, ...view };
  },
});

export const messageOperations: Operation[] = [
  sessionStartOperation,
  sessionRenewOperation,
  sessionEndOperation,
  runOperation,
  sessionsGetOperation,
  modeSetOperation,
];
