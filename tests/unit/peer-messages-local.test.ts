import { afterAll, afterEach, beforeAll, describe, expect, mock, setSystemTime, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { runAgentCli } from '../../src/cli/agent.ts';
import { createCanvas } from '../../src/server/index.ts';
import { canvasState } from '../../src/server/canvas-state.ts';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { workbenchToken } from '../../src/server/workbench-auth.ts';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';

let workspaceRoot = '';
let baseUrl = '';
const HUMAN = { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': workbenchToken };

type Body = Record<string, unknown> & {
  ok?: boolean;
  error?: string;
  session?: string;
  peers?: Array<{ id: string; label: string }>;
  messages?: Array<Record<string, unknown> & { id: string; from: { id: string }; status: string; message: string }>;
  sessions?: Array<{ session: string; route: string; label: string; mode: string }>;
};

async function call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Body };
}

async function start(source: string, input: Record<string, unknown> = {}) {
  const result = await call('POST', '/api/canvas/messages/session', { 'x-pmx-source': source }, input);
  expect(result.status).toBe(200);
  return result.body.session!;
}

const run = (session: string | null, input: Record<string, unknown>) =>
  call('POST', '/api/canvas/messages', session ? { 'x-pmx-session': session } : {}, input);
const sessions = () => call('GET', '/api/canvas/messages/sessions', HUMAN);

async function openBoard(name: string) {
  const board = canvasState.createBoard(name)!;
  expect((await call('POST', '/api/canvas/boards/open', HUMAN, { id: board.id })).status).toBe(200);
  return board.id;
}

const previousUrl = process.env.PMX_CANVAS_URL;

beforeAll(() => {
  workspaceRoot = createTestWorkspace('pmx-peer-messages-');
  resetCanvasForTests(workspaceRoot);
  baseUrl = startCanvasServer({ workspaceRoot, port: 0 })!;
  process.env.PMX_CANVAS_URL = baseUrl;
});

async function cli(args: string[]): Promise<Body> {
  const log = mock((..._args: unknown[]) => {});
  const originalLog = console.log;
  console.log = log;
  try {
    await runAgentCli(['messages', ...args]);
  } finally {
    console.log = originalLog;
  }
  return JSON.parse(log.mock.calls[0]?.[0] as string) as Body;
}

afterEach(() => setSystemTime());

afterAll(() => {
  if (previousUrl === undefined) delete process.env.PMX_CANVAS_URL;
  else process.env.PMX_CANVAS_URL = previousUrl;
  stopCanvasServer();
  removeTestWorkspace(workspaceRoot);
});

describe('local agent messages', () => {
  test('identically named sessions exchange only through their own bearer', async () => {
    await openBoard('Release check');
    const api = await start('codex');
    const browser = await start('codex');

    const peers = (await run(api, { action: 'peers' })).body.peers!;
    expect(peers).toHaveLength(1);
    expect(peers[0]!.label).toBe('codex');
    const browserRoute = peers[0]!.id;
    const apiRoute = (await run(browser, { action: 'peers' })).body.peers![0]!.id;
    expect(apiRoute).not.toBe(browserRoute);

    const requestId = randomUUID();
    const question = { action: 'send', target: browserRoute, requestId, message: 'Does it survive a hard reload?' };
    const sent = await run(api, question);
    expect(sent.body).toMatchObject({ ok: true, status: 'queued' });
    // A retry returns the original message; a changed payload under the same ID is refused.
    expect((await run(api, question)).body.id).toBe(sent.body.id);
    expect((await run(api, { ...question, message: 'Something else' })).status).toBe(409);

    // The sender cannot read or acknowledge its own message; a forged bearer reads nothing.
    expect((await run(api, { action: 'claim' })).body.messages).toEqual([]);
    expect((await run(api, { action: 'mark', id: sent.body.id })).status).toBe(403);
    expect((await run('not-a-session', { action: 'claim' })).status).toBe(403);
    expect((await run(null, { action: 'claim' })).status).toBe(403);

    const claimed = (await run(browser, { action: 'claim' })).body.messages!;
    expect(claimed.map((row) => [row.id, row.from.id, row.message])).toEqual([
      [sent.body.id as string, apiRoute, 'Does it survive a hard reload?'],
    ]);
    expect((await run(browser, { action: 'mark', id: sent.body.id })).body).toMatchObject({ status: 'received' });
    expect((await run(browser, { action: 'mark', id: sent.body.id })).body).toMatchObject({ status: 'received' });

    // The sender's identity comes from the bearer, never from input.
    const reply = await run(browser, {
      action: 'send',
      target: apiRoute,
      requestId: randomUUID(),
      replyTo: sent.body.id,
      message: 'Yes. See the repro card.',
      from: { id: browserRoute },
    });
    expect(reply.status).toBe(400);
  });

  test('only the person at the workbench lists the exchange and turns a session off', async () => {
    const board = await openBoard('Consent');
    const a = await start('claude-code', { label: 'API agent' });
    const b = await start('claude-code', { label: 'Browser agent' });
    const target = (await run(a, { action: 'peers' })).body.peers![0]!.id;
    const sent = await run(a, { action: 'send', target, requestId: randomUUID(), message: 'ping' });

    expect((await call('GET', '/api/canvas/messages/sessions')).status).toBe(403);
    expect((await call('GET', '/api/canvas/messages/sessions', { 'x-pmx-workbench': '1' })).status).toBe(403);
    const listed = (await sessions()).body;
    expect(listed.board).toBe(board);
    expect(listed.sessions!.map((row) => [row.label, row.mode]).sort()).toEqual([
      ['API agent', 'own'],
      ['Browser agent', 'own'],
    ]);
    const browserRow = listed.sessions!.find((row) => row.label === 'Browser agent')!;
    expect(browserRow.route).toBe(target);
    expect(listed.messages!.map((row) => [row.id, row.status])).toEqual([[sent.body.id as string, 'queued']]);

    const modeBody = { session: browserRow.session, mode: 'off' };
    expect((await call('POST', '/api/canvas/messages/mode', { 'x-pmx-session': a }, modeBody)).status).toBe(403);
    expect((await call('POST', '/api/canvas/messages/mode', HUMAN, { ...modeBody, mode: 'shared' })).status).toBe(400);
    const off = await call('POST', '/api/canvas/messages/mode', HUMAN, modeBody);
    expect(off.body.messages!.map((row) => row.status)).toEqual(['expired']);
    expect((await run(a, { action: 'peers' })).body.peers).toEqual([]);
    expect((await run(b, { action: 'claim' })).body.messages).toEqual([]);
  });

  test('a session stays on its board: switching boards ends it instead of retargeting', async () => {
    const first = await openBoard('First');
    const stays = await start('codex');
    const moves = await start('codex');
    const target = (await run(stays, { action: 'peers' })).body.peers![0]!.id;
    const sent = await run(stays, { action: 'send', target, requestId: randomUUID(), message: 'pending' });

    await openBoard('Second');
    const refused = await run(moves, { action: 'claim' });
    expect(refused.status).toBe(409);
    expect(refused.body.sessionEnded).toBe(true);
    expect((await run(moves, { action: 'peers' })).status).toBe(403);
    expect((await sessions()).body.sessions).toEqual([]);

    expect((await call('POST', '/api/canvas/boards/open', HUMAN, { id: first })).status).toBe(200);
    const back = (await sessions()).body;
    expect(back.sessions!.map((row) => row.route)).not.toContain(target);
    expect(back.messages!.find((row) => row.id === sent.body.id)?.status).toBe('expired');
  });

  test('ending a session or letting its lease lapse expires pending messages', async () => {
    await openBoard('Lifetimes');
    const a = await start('codex');
    const b = await start('codex', { ttlSeconds: 15 });
    const target = (await run(a, { action: 'peers' })).body.peers![0]!.id;
    const toB = await run(a, { action: 'send', target, requestId: randomUUID(), message: 'before lapse' });

    setSystemTime(new Date(Date.now() + 16_000));
    expect((await call('POST', '/api/canvas/messages/session/renew', { 'x-pmx-session': b })).status).toBe(403);
    // `a` renewed itself by calling; it outlives `b`.
    const listed = (await sessions()).body;
    expect(listed.sessions).toHaveLength(1);
    expect(listed.messages!.find((row) => row.id === toB.body.id)?.status).toBe('expired');

    expect((await call('DELETE', '/api/canvas/messages/session', { 'x-pmx-session': a })).body.ok).toBe(true);
    expect((await run(a, { action: 'peers' })).status).toBe(403);
    expect((await sessions()).body.sessions).toEqual([]);
  });

  test('sessions routed to a background board exchange there without falling back to the open board', async () => {
    const visible = await openBoard('Human view');
    const background = canvasState.createBoard('Bound threads')!.id;
    const routed = { targetBoardId: background };
    const first = await start('amp', { ...routed, agentId: 'amp:T-1' });
    const second = await start('amp', { ...routed, agentId: 'amp:T-2' });
    const onVisible = await start('amp');

    const routedRun = (session: string, input: Record<string, unknown>) => run(session, { ...input, ...routed });
    const peers = (await routedRun(first, { action: 'peers' })).body.peers!;
    expect(peers).toHaveLength(1);
    expect((await run(onVisible, { action: 'peers' })).body.peers).toEqual([]);

    const sent = await routedRun(first, {
      action: 'send',
      target: peers[0]!.id,
      requestId: randomUUID(),
      message: 'bound',
    });
    expect(sent.body.status).toBe('queued');
    expect((await routedRun(second, { action: 'claim' })).body.messages!.map((row) => row.message)).toEqual(['bound']);
    expect(canvasState.activeBoardId).toBe(visible);
    expect((await sessions()).body.sessions).toHaveLength(1);

    // A bound session used without its route is refused, never served on the open board.
    const unrouted = await run(second, { action: 'claim' });
    expect(unrouted.status).toBe(409);
    expect((await routedRun(second, { action: 'claim' })).status).toBe(403);
  });

  test('a CLI session and an SDK session exchange a message and the CLI retry is idempotent', async () => {
    await openBoard('Tools');
    const sdk = createCanvas();
    const fromSdk = await sdk.startMessageSession({ label: 'sdk-agent' });
    const started = await cli(['start', '--label', 'cli-agent']);
    const session = started.session!;
    // The CLI lease outlives the gaps between separate CLI processes.
    expect(Number(started.expiresAt) - Date.now()).toBeGreaterThan(3_000_000);

    const peers = (await sdk.messages(fromSdk.session, { action: 'peers' })) as {
      peers: Array<{ id: string; label: string }>;
    };
    expect(peers.peers.map((peer) => peer.label)).toEqual(['cli-agent']);
    const cliPeers = (await cli(['peers', '--session', session])).peers!;
    expect(cliPeers.map((peer) => peer.label)).toEqual(['sdk-agent']);

    const send = ['send', '--session', session, '--target', cliPeers[0]!.id, '--message', 'From the CLI'];
    const exit = mock((code?: number) => {
      throw new Error(`exit:${code}`);
    });
    const originalExit = process.exit;
    const originalError = console.error;
    process.exit = exit as unknown as typeof process.exit;
    console.error = () => {};
    try {
      // Without a caller-chosen request ID a lost response could not be retried safely.
      await expect(cli(send)).rejects.toThrow('exit:1');
    } finally {
      process.exit = originalExit;
      console.error = originalError;
    }
    const requestId = randomUUID();
    const sent = await cli([...send, '--request-id', requestId]);
    expect((await cli([...send, '--request-id', requestId])).id).toBe(sent.id);

    const inbox = (await sdk.messages(fromSdk.session, { action: 'claim' })) as {
      messages: Array<{ id: string; message: string; from: { label: string } }>;
    };
    expect(inbox.messages.map((row) => [row.id, row.message, row.from.label])).toEqual([
      [sent.id as string, 'From the CLI', 'cli-agent'],
    ]);
    expect(await sdk.messages(fromSdk.session, { action: 'mark', id: sent.id as string })).toEqual({
      id: sent.id as string,
      status: 'received',
    });

    expect((await cli(['end', '--session', session])).ok).toBe(true);
    await sdk.endMessageSession(fromSdk.session);
    await expect(sdk.renewMessageSession(fromSdk.session)).rejects.toThrow('Session unavailable');
  });
});
