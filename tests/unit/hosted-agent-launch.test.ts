import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { boxGate } from '../../hosted/server.js';
import { boardGrants } from '../../hosted/grants.js';
import { writerStore } from '../../hosted/writers.js';
import { agentPresence } from '../../src/server/agent-presence.js';
import { initializeLocalWorkbench, startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';

test('each person starts an Amp agent on their own account, scoped to their own board role', async () => {
  stopCanvasServer();
  const directory = mkdtempSync(join(tmpdir(), 'pmx-agent-launch-'));
  const config = {
    origin: 'https://pmx.example',
    clientId: 'canvas',
    clientSecret: 'fixture',
    owner: 'fixture-owner',
    sessionSecret: 'fixture-secret'.repeat(4),
  };
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  let sub = config.owner,
    nonce = '';
  const amp = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req): Promise<Response> {
      if (new URL(req.url).pathname === '/oauth2/jwks') return Response.json({ keys: [jwk] });
      return Response.json({
        id_token: await new SignJWT({ nonce, name: 'River Lin' })
          .setProtectedHeader({ alg: 'RS256', kid: 'k' })
          .setAudience(config.clientId)
          .setIssuer(amp.url.origin)
          .setSubject(sub)
          .setExpirationTime('5m')
          .sign(privateKey),
      });
    },
  });
  const writers = writerStore(directory);
  const grants = boardGrants(directory);
  initializeLocalWorkbench();
  const base = startBoxCanvasServer(directory, 0, boxGate(config, writers, grants, amp.url.origin))!;
  const send = (path: string, cookie: string, init: RequestInit = {}) =>
    fetch(base + path, { ...init, redirect: 'manual', headers: { cookie, origin: config.origin, ...init.headers } });
  async function login(board?: string) {
    const signin = await send(board ? `/auth/signin?board=${board}` : '/auth/signin', '');
    const params = new URL(signin.headers.get('location')!).searchParams;
    nonce = params.get('nonce')!;
    const callback = await send(
      `/auth/callback?code=fixture&state=${params.get('state')}`,
      signin.headers.getSetCookie()[0]!.split(';')[0]!,
    );
    return callback.headers
      .getSetCookie()
      .find((s) => s.startsWith('__Host-pmx-session='))!
      .split(';')[0]!;
  }
  const clients: Client[] = [];
  try {
    const owner = await login();
    const created = await send('/api/canvas/boards', owner, {
      method: 'POST',
      headers: { 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Launch board' }),
    });
    const boardId = (await created.json()).board.id as string;
    const start = (cookie: string, body: unknown, board = boardId) =>
      send('/agent/start', cookie, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pmx-board': board },
        body: JSON.stringify(body),
      });
    // The launch link carries the prompt with a single-use claim; the Box holds no Amp credential.
    async function launchAndConnect(cookie: string) {
      const response = await start(cookie, { instruction: 'Summarize the board', nodeIds: [] });
      expect(response.status).toBe(201);
      const launch = await response.json();
      const prompt = new URL(launch.launchUrl).searchParams.get('prompt')!;
      expect(new URL(launch.launchUrl).origin).toBe('https://ampcode.com');
      const code = /"code":"([\w-]+)"/.exec(prompt)![1]!;
      const claim = () =>
        fetch(`${base}/agent/claim`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code }),
        });
      const claimed = await claim();
      expect(claimed.status).toBe(201);
      const { access_token, writer } = await claimed.json();
      expect(writer).toBe(launch.writer);
      expect((await claim()).status).toBe(403);
      const client = new Client({ name: writer, version: '1' });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${boardId}`), {
          requestInit: { headers: { authorization: `Bearer ${access_token}` } },
        }),
      );
      return { launch, prompt, client, writer: writer as string };
    }

    const ownerAgent = await launchAndConnect(owner);
    expect(ownerAgent.launch.role).toBe('edit');
    expect(ownerAgent.prompt).toContain('by the owner');
    expect((await ownerAgent.client.listTools()).tools.map((t) => t.name)).toContain('canvas_edit_board');
    expect(writers.list().find((w) => w.name === ownerAgent.writer)?.sponsor).toBe(config.owner);

    sub = 'verified-viewer';
    grants.set(sub, `board:${boardId}`, 'read');
    const viewer = await login(boardId);
    expect((await start(viewer, { instruction: 'Read this board' })).status).toBe(403);
    expect(grants.toggleAgents(sub, true, grants.policy(sub).version)).toBe(true);
    expect((await start(viewer, { instruction: 'x', nodeIds: ['missing-card'] })).status).toBe(409);
    const viewerAgent = await launchAndConnect(viewer);
    expect(viewerAgent.launch.role).toBe('read');
    expect(viewerAgent.prompt).toContain('by River Lin');
    expect(viewerAgent.prompt).not.toContain(ownerAgent.writer);
    // The viewer's agent is the viewer's: sponsored by them and limited to reading.
    expect(writers.list().find((w) => w.name === viewerAgent.writer)?.sponsor).toBe('verified-viewer');
    const refused = await viewerAgent.client.callTool({
      name: 'canvas_edit_board',
      arguments: { operation: 'node.add', requestId: crypto.randomUUID(), args: {} },
    });
    expect(refused).toMatchObject({
      isError: true,
      content: [{ text: 'You can only view this board. Ask its owner for edit access.' }],
    });

    const listed = await (await send(`/agent/launches?board=${boardId}`, viewer)).json();
    expect(listed.launches).toMatchObject([
      { writer: viewerAgent.writer, startedBy: 'River Lin', status: 'connected', mine: true },
      { writer: ownerAgent.writer, startedBy: 'the owner', status: 'connected', mine: false },
    ]);
    expect(JSON.stringify(listed)).not.toContain('sponsor');

    // Steering is addressed and only the agent's own starter may send it.
    const steer = (cookie: string, body: unknown) =>
      send('/api/canvas/ax/steer', cookie, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pmx-board': boardId },
        body: JSON.stringify(body),
      });
    const claimSteering = async (client: Client, timeoutMs = 0) =>
      JSON.parse(
        (
          (await client.callTool({ name: 'canvas_steering', arguments: { action: 'claim', timeoutMs } })).content as [
            { text: string },
          ]
        )[0].text,
      ) as Array<{ id: string; message: string }>;
    expect((await steer(owner, { message: 'Owner says hi', target: viewerAgent.writer })).status).toBe(403);
    expect((await steer(viewer, { message: 'Everyone stop' })).status).toBe(403);
    expect((await steer(viewer, { message: 'Hi', target: ownerAgent.writer })).status).toBe(403);
    const waiting = claimSteering(viewerAgent.client, 5000);
    expect((await steer(viewer, { message: 'Look at the first card', target: viewerAgent.writer })).status).toBe(200);
    const [received] = await waiting;
    expect(received?.message).toBe('Look at the first card');
    expect(await claimSteering(ownerAgent.client)).toEqual([]);
    const mark = (client: Client) =>
      client.callTool({ name: 'canvas_steering', arguments: { action: 'mark', id: received!.id } });
    expect((await mark(ownerAgent.client)).isError).toBe(true);
    expect((await mark(viewerAgent.client)).isError).toBeFalsy();
    expect(await claimSteering(viewerAgent.client)).toEqual([]);
    // The human's steer is not booked as an anonymous agent writer.
    expect(agentPresence.snapshot().presences.map((p) => p.sessionId)).not.toContain('http');

    // The owner's per-person agent switch also governs launched agents.
    expect(grants.toggleAgents('verified-viewer', false, grants.policy('verified-viewer').version)).toBe(true);
    expect((await start(viewer, { instruction: 'x', nodeIds: [] })).status).toBe(403);
    expect((await steer(viewer, { message: 'Still there?', target: viewerAgent.writer })).status).toBe(403);
    // Nor may the composer keep offering it.
    const { launches } = await (await send(`/agent/launches?board=${boardId}`, viewer)).json();
    expect(launches.find((launch: { mine: boolean }) => launch.mine).status).toBe('expired');
    expect((await viewerAgent.client.listTools().catch(() => null)) === null).toBe(true);
    expect(grants.toggleAgents('verified-viewer', true, grants.policy('verified-viewer').version)).toBe(true);
    // A code issued before the grant is removed no longer yields a token.
    const pending = await (await start(viewer, { instruction: 'Later', nodeIds: [] })).json();
    const pendingCode = /"code":"([\w-]+)"/.exec(new URL(pending.launchUrl).searchParams.get('prompt')!)![1]!;
    // Without a grant there is no launch, and revoking the viewer's grant disables their agent.
    grants.revoke('verified-viewer', `board:${boardId}`);
    expect(
      (
        await fetch(`${base}/agent/claim`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: pendingCode }),
        })
      ).status,
    ).toBe(403);
    expect((await start(viewer, { instruction: 'x', nodeIds: [] })).status).toBe(403);
    expect((await viewerAgent.client.listTools().catch(() => null)) === null).toBe(true);
    expect(
      (
        await send('/agent/start', viewer, {
          method: 'POST',
          headers: { 'x-pmx-board': boardId, origin: 'https://elsewhere.example' },
        })
      ).status,
    ).toBe(403);
  } finally {
    for (const client of clients) await client.close().catch(() => {});
    stopCanvasServer();
    writers.close();
    grants.close();
    amp.stop(true);
  }
});
