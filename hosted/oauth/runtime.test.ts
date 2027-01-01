import { Database } from 'bun:sqlite';
import { test, expect } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { EncryptJWT } from 'jose';
import { serveMcp } from '../mcp.js';
import { boxGate } from '../server.js';
import { writerStore } from '../writers.js';
import { boardGrants } from '../grants.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { initializeLocalWorkbench, startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';
import { browserProof } from './browser-proof.js';

test('Box withholds a July resource response if its connection is revoked during the read', async () => {
  const server = new McpServer({ name: 'fixture', version: '1' });
  const uri = 'canvas://fixture';
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  server.registerResource('fixture', uri, {}, async () => {
    started.resolve();
    await resume.promise;
    return { contents: [{ uri, text: 'board content' }] };
  });
  const method = 'resources/read';
  const version = '2026-07-28';
  let connected = true;
  const request = new Request('https://canvas.example/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'mcp-protocol-version': version,
      'mcp-method': method,
      'mcp-name': uri,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        uri,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientInfo': { name: 'fixture', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  const delivery = serveMcp(server, request, () => {
    if (!connected) throw new Error('Connection revoked');
  });
  await started.promise;
  connected = false;
  resume.resolve();
  await expect(delivery).rejects.toThrow('Connection revoked');
});

test(
  'personal clients use granted boards directly and receive only their own private handoffs',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pmx-oauth-board-')),
      origin = 'https://canvas.example',
      config = {
        origin,
        owner: 'Rae',
        clientId: 'fixture',
        additionalGitHub: { clientId: 'github-fixture', clientSecret: 'test' },
        clientSecret: 'test',
        sessionSecret: randomBytes(32).toString('hex'),
      };
    const grants = boardGrants(directory),
      writers = writerStore(directory);
    initializeLocalWorkbench();
    let gate = boxGate({ ...config, additionalGitHub: undefined }, { oauthDirectory: directory }, grants);
    let base = startBoxCanvasServer(directory, 0, (req, serve, upgrade) => gate(req, serve, upgrade))!;
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, 'issuer.mjs')],
      target: 'node',
      outdir: directory,
      naming: 'issuer.mjs',
    });
    expect(built.success).toBe(true);
    const startIssuer = (data: string) =>
      Bun.spawn([Bun.which('node')!, join(directory, 'issuer.mjs')], {
        env: {
          AMP_DEPLOYMENT_URL: origin,
          AMP_DEPLOYMENT_DATA_DIRECTORY: data,
          APP_SESSION_SECRET: config.sessionSecret,
          PMX_OWNER_ID: config.owner,
          AMP_OAUTH_CLIENT_ID: config.clientId,
          PMX_GITHUB_CLIENT_ID: config.additionalGitHub.clientId,
          PMX_DUAL_LOGIN: 'true',
        },
        stderr: 'inherit',
      });
    let issuer = startIssuer(directory);
    const send = (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: 'manual', ...init });
    async function ready() {
      for (let i = 0; i < 100; i++) {
        if ((await send('/health')).ok) return;
        await Bun.sleep(20);
      }
      throw Error('OAuth host did not become ready.');
    }
    const audience = (sub: string) =>
      sub.startsWith('github:')
        ? JSON.stringify(['__Host-pmx-session', 'GitHub', config.additionalGitHub.clientId])
        : '__Host-pmx-session';
    async function browser(sub: string) {
      const cookie =
        '__Host-pmx-session=' +
        (await new EncryptJWT({ sub })
          .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
          .setAudience(audience(sub))
          .setIssuer(origin)
          .setExpirationTime('1h')
          .encrypt(createHash('sha256').update(config.sessionSecret).digest()));
      return (path: string, body?: object, account?: string) =>
        send(path, {
          method: body ? 'POST' : 'GET',
          headers: { cookie, origin, 'content-type': 'application/json', ...(account && { 'x-pmx-account': account }) },
          body: body ? JSON.stringify(body) : undefined,
        });
    }
    const vscode = 'https://vscode.dev/oauth/client-metadata.json';
    const pi = 'https://pi.dev/oauth/client.json';
    const claudeWeb = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    async function authorize(sub: string, client: string, decline = false) {
      const who = await browser(sub),
        probe = await who('/access?format=json');
      expect(probe.ok).toBe(true);
      const verifier = randomBytes(32).toString('base64url'),
        redirect =
          client === pi
            ? 'http://127.0.0.1:51342/callback'
            : client === vscode
              ? 'http://127.0.0.1:33418/'
              : client === 'claude-code'
                ? 'http://localhost:19876/callback'
                : client === claudeWeb
                  ? 'https://claude.ai/api/mcp/auth_callback'
                  : 'http://localhost:8976/oauth/callback',
        resource = origin + '/mcp';
      const cookie = await new EncryptJWT({ sub })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience(audience(sub))
        .setIssuer(origin)
        .setExpirationTime('1h')
        .encrypt(createHash('sha256').update(config.sessionSecret).digest());
      const jar = new Map([['__Host-pmx-session', cookie]]);
      let path =
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: client,
          scope: 'canvas:session',
          response_type: 'code',
          resource,
          redirect_uri: redirect,
          state: 'fixture',
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        });
      for (let i = 0; i < 12; i++) {
        const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), origin };
        let r = await send(path, { headers });
        if (path.startsWith('/oauth/interaction/') && r.status === 200) {
          const html = await r.text();
          expect(html).toContain(
            client === pi
              ? `Pi (${pi})`
              : client === vscode
                ? `GitHub Copilot (${vscode})`
                : client === 'amp-cli'
                  ? 'Amp (amp-cli)'
                  : client === claudeWeb
                    ? `Claude (web/desktop) (${claudeWeb})`
                    : 'Claude Code (claude-code)',
          );
          expect(html).toContain(sub.startsWith('github:') ? 'via GitHub' : 'via Amp');
          if (sub === 'Alex') expect(html).toContain('Alex West');
          const account = /name="account" value="([\w-]+)"/.exec(html)![1];
          const review = html.includes('Review access');
          if (!review) {
            expect(html).toContain('Allow access');
            expect(html).toContain('Decline');
            expect(html).toContain('every board');
          }
          const decision = review ? 'review' : decline ? 'decline' : 'allow';
          const submit = (body: URLSearchParams) => send(path, { method: 'POST', headers, body });
          if (decline && !review) {
            expect((await submit(new URLSearchParams({ account }))).status).toBe(403);
            expect((await submit(new URLSearchParams({ account: 'different', decision: 'allow' }))).status).toBe(403);
          }
          r = await submit(new URLSearchParams({ account, decision }));
        }
        for (const c of r.headers.getSetCookie()) {
          const [k, v] = c.split(';')[0]!.split('=');
          jar.set(k!, v!);
        }
        const loc = r.headers.get('location');
        if (!loc) throw new Error(`Expected OAuth redirect, got ${r.status} at ${path.split('/')[1]}`);
        const next = new URL(loc, origin);
        if (next.origin !== origin) return { next, verifier, redirect, resource };
        path = next.pathname + next.search;
      }
      throw Error('OAuth callback missing');
    }
    async function connect(sub: string, client: string) {
      const { next, verifier, redirect, resource } = await authorize(sub, client);
      const code = next.searchParams.get('code') ?? '';
      expect(!!code).toBe(true);
      const token = await send('/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          resource,
          client_id: client,
          redirect_uri: redirect,
          code_verifier: verifier,
        }),
      });
      expect(token.status).toBe(200);
      const tokens = await token.json();
      expect(typeof tokens.access_token).toBe('string');
      const rpc = (method: string, params: object, headers: Record<string, string> = {}, signal?: AbortSignal) =>
        send('/mcp', {
          method: 'POST',
          signal,
          headers: {
            authorization: `Bearer ${tokens.access_token}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...headers,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
      return {
        rpc,
        modern: (method: string, params: { uri?: string; name?: string; arguments?: object } = {}) =>
          rpc(
            method,
            {
              ...params,
              _meta: {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientInfo': { name: client, version: '1' },
                'io.modelcontextprotocol/clientCapabilities': {},
              },
            },
            {
              'MCP-Protocol-Version': '2026-07-28',
              'Mcp-Method': method,
              ...(params.name || params.uri ? { 'Mcp-Name': params.name ?? params.uri! } : {}),
            },
          ),
        call: async (name: string, args: object) => {
          const res = await rpc('tools/call', { name, arguments: args });
          const json = await res.json().catch(() => ({}));
          return {
            status: res.status,
            text: json.result?.content?.[0]?.text,
            data: json.result?.isError ? null : json.result?.content?.[0] && JSON.parse(json.result.content[0].text),
          };
        },
        refresh: () =>
          send('/oauth/token', {
            method: 'POST',
            body: new URLSearchParams({
              grant_type: 'refresh_token',
              resource,
              refresh_token: tokens.refresh_token,
              client_id: client,
            }),
          }),
      };
    }
    try {
      await ready();
      const ampOnly = await (await send('/oauth/authorize?client_id=amp-cli')).text();
      expect(ampOnly).toContain('Sign in with Amp');
      expect(ampOnly).not.toContain('Sign in with GitHub');
      expect(ampOnly).toContain('<a href="/auth/signin"');
      const a = canvasState.createBoard('Research')!.id,
        b = canvasState.createBoard('Private')!.id;
      grants.saveProfile('Alex', { label: 'Alex West', picture: null });
      grants.set('Alex', `board:${a}`, 'edit', null, true);
      grants.set('Alex', `board:${b}`, 'edit');
      const alex = await browser('Alex');
      expect((await authorize('Alex', vscode, true)).next.searchParams.get('error')).toBe('access_denied');
      const denied = await authorize('Alex', 'amp-cli', true);
      expect(denied.next.searchParams.get('error')).toBe('access_denied');
      expect(denied.next.searchParams.get('state')).toBe('fixture');
      expect(denied.next.searchParams.has('code')).toBe(false);
      expect((await (await alex('/access?format=json')).json()).connections).toHaveLength(0);
      const missingCookie = await alex('/oauth/interaction/fixture');
      expect(missingCookie.status).toBe(400);
      expect(missingCookie.headers.get('content-type')).toContain('text/html');
      expect(missingCookie.headers.get('cache-control')).toContain('no-store');
      expect(await missingCookie.text()).toContain('Start again');
      const owner = await browser(config.owner),
        amp = await connect(config.owner, 'amp-cli'),
        claude = await connect('Alex', 'claude-code'),
        connectionId = (await (await alex('/access?format=json')).json()).connections[0].id,
        otherClaude = await connect('Alex', 'claude-code');
      const editorAmp = await connect('Alex', 'amp-cli');
      {
        const piBoard = canvasState.createBoard('Pi workspace')!.id;
        grants.set('Pi user', `board:${piBoard}`, 'edit', null, true);
        const roam = await connect('Pi user', pi);
        const layout = (await roam.call('canvas_get_layout', { boardId: piBoard })).data;
        expect(layout.id).toBe(piBoard);
        expect((await roam.call('canvas_get_layout', { boardId: a })).data).toBeFalsy();
        const added = await roam.call('canvas_edit_board', {
          sessionId: layout.sessionId,
          expectedBoardId: piBoard,
          operation: 'node.add',
          args: { type: 'markdown', title: 'From Pi', content: 'Shared' },
          requestId: crypto.randomUUID(),
        });
        expect(added.data?.nodeId ?? added.data?.id).toBeString();
        expect((await roam.call('canvas_get_layout', { boardId: piBoard })).text).toContain('Shared');
      }
      {
        // A person steers an agent by name; the server picks one of its sessions on this board.
        const [first, second] = ['Hack day', 'Follow-up'].map((name) => canvasState.createBoard(name)!.id) as [
          string,
          string,
        ];
        for (const who of ['Kim', 'Noor'])
          for (const board of [first, second]) grants.set(who, `board:${board}`, 'edit', null, true);
        const kim = await browser('Kim'),
          noor = await browser('Noor');
        const kimPi = await connect('Kim', pi),
          kimAmp = await connect('Kim', 'amp-cli'),
          noorPi = await connect('Noor', pi);
        type Agent = typeof kimPi;
        const open = async (agent: Agent, boardId: string): Promise<string> =>
          (await agent.call('canvas_get_layout', { boardId, threadKey: crypto.randomUUID() })).data.sessionId;
        const claim = async (agent: Agent, sessionId: string) =>
          (await agent.call('canvas_steering', { sessionId, action: 'claim' })).data.map(
            (m: { message: string }) => m.message,
          );
        const say = async (who: typeof kim, message: string, extra: object = {}) => {
          const body = { boardId: first, provider: 'Pi', message, requestId: crypto.randomUUID(), ...extra };
          return { body, status: (await who('/agent/steer', body)).status };
        };
        // Quiet for longer than the 60 second activity window, without waiting for it.
        const quiet = (sessionId: string, seconds: number) => {
          using db = new Database(join(directory, 'grants.sqlite'));
          db.run('UPDATE board_sessions SET seen=? WHERE id=?', [Date.now() - seconds * 1000, sessionId]);
        };

        const older = await open(kimPi, first);
        const newer = await open(kimPi, first);
        const elsewhere = await open(kimPi, second);
        const kimsAmp = await open(kimAmp, first);
        const noors = await open(noorPi, first);
        const direct = (await kimAmp.call('canvas_session', { sessionId: kimsAmp, action: 'join' })).data;
        expect(direct.boardId).toBe(first);
        expect(direct.followUp).toBeUndefined();
        const mode = async (sessionId: string) => {
          const rows = (await (await kim(`/agent/sessions?board=${first}`)).json()).sessions;
          return rows.find((r: { sessionId: string }) => r.sessionId === sessionId)?.deliveryMode;
        };
        const expectMode = async (sessionId: string, expected: string) => {
          for (let i = 0; i < 50 && (await mode(sessionId)) !== expected; i++) await Bun.sleep(20);
          expect(await mode(sessionId)).toBe(expected);
        };
        {
          const wait = (timeoutMs: number) =>
            kimPi.call('canvas_steering', { sessionId: older, action: 'claim', timeoutMs });
          const start = Date.now();
          expect((await wait(100)).data).toEqual([]);
          expect(Date.now() - start).toBeGreaterThanOrEqual(95);
          expect(await mode(older)).toBe('cooperative');
          const stop = new AbortController();
          const disconnected = kimPi
            .rpc(
              'tools/call',
              { name: 'canvas_steering', arguments: { action: 'claim', sessionId: older, timeoutMs: 10000 } },
              {},
              stop.signal,
            )
            .catch((e) => e.name);
          await expectMode(older, 'listening');
          stop.abort();
          expect(await disconnected).toBe('AbortError');
          await expectMode(older, 'cooperative');
          const pending = wait(900000);
          await expectMode(older, 'listening');
          quiet(older, 700);
          const roster = (await (await kim(`/agent/sessions?board=${first}`)).json()).sessions;
          expect(roster).toContainEqual(expect.objectContaining({ sessionId: older, state: 'connected' }));
          await claim(kimPi, newer);
          await say(noor, 'other person');
          await say(kim, 'other board', { boardId: second });
          expect(await claim(noorPi, noors)).toEqual(['other person']);
          expect(await claim(kimPi, elsewhere)).toEqual(['other board']);
          expect(await mode(older)).toBe('listening');
          // A different board's role changing during the wait cannot invalidate a private steer.
          expect(grants.set('Kim', `board:${second}`, 'read', 'edit')).toBe(true);
          await say(kim, 'waiting session');
          const received = await pending;
          expect(received.status).toBe(200);
          expect(received.data).toMatchObject([{ message: 'waiting session' }]);
          expect(grants.set('Kim', `board:${second}`, 'edit', 'read')).toBe(true);
          expect(await mode(older)).toBe('cooperative');
          expect(await claim(kimPi, newer)).toEqual([]);
          await kimPi.call('canvas_steering', { sessionId: older, action: 'mark', id: received.data[0].id });
          // A gateway can abandon the response without closing its upstream request.
          const abandoned = wait(900000);
          await expectMode(older, 'listening');
          const fallback = wait(45000);
          expect((await Promise.race([abandoned, fallback])).data).toEqual([]);
          await expectMode(older, 'listening');
          await say(kim, 'after timeout');
          const retry = await fallback;
          expect(retry.data).toMatchObject([{ message: 'after timeout' }]);
          await kimPi.call('canvas_steering', { sessionId: older, action: 'mark', id: retry.data[0].id });
          expect(await mode(older)).toBe('cooperative');
        }
        {
          // They have all been open for an hour, so none of them looks like another's restart.
          using db = new Database(join(directory, 'grants.sqlite'));
          db.run("UPDATE board_sessions SET created=created-3600000 WHERE subject IN ('Kim','Noor')");
        }
        const others = async () => [
          await claim(kimPi, elsewhere),
          await claim(kimAmp, kimsAmp),
          await claim(noorPi, noors),
        ];

        // Both of Kim's Pi sessions are active: only the one heard from last receives, once.
        await claim(kimPi, newer);
        const stale = { boardId: first, provider: 'Pi', message: 'stale', requestId: crypto.randomUUID() };
        expect((await kim('/agent/steer', stale, 'different-account')).status).toBe(409);
        for (const path of ['cursor-socket', 'board-viewers']) {
          const socket = `/api/canvas/${path}?board=${first}&tab=${crypto.randomUUID()}`;
          expect((await kim(socket)).status).toBe(426);
          expect((await kim(`${socket}&account=different-account`)).status).toBe(409);
        }
        const sent = await say(kim, 'one');
        expect(sent.status).toBe(200);
        expect(await claim(kimPi, older)).toEqual([]);
        expect(await others()).toEqual([[], [], []]);
        // A retry after the choice would have changed still reports the first delivery.
        quiet(newer, 120);
        expect((await (await kim('/agent/steer', sent.body)).json()).state).toBe('queued');
        expect(await claim(kimPi, older)).toEqual([]);
        expect(await claim(kimPi, newer)).toEqual(['one']);
        expect((await kim('/agent/steer', { ...sent.body, boardId: second })).status).toBe(409);

        // A session busy for two minutes keeps its queue. New messages go to the one still calling.
        await say(kim, 'for the newer session');
        quiet(newer, 120);
        await claim(kimPi, older);
        expect((await say(kim, 'two')).status).toBe(200);
        expect(await claim(kimPi, older)).toEqual(['two']);
        expect(await claim(kimPi, newer)).toEqual(['for the newer session']);

        // The picked session dies without a word: after five minutes the other one picks the message up.
        await say(kim, 'to a dead session');
        quiet(newer, 240);
        expect(await claim(kimPi, older)).toEqual([]);
        quiet(newer, 360);
        expect(await claim(noorPi, noors)).toEqual([]);
        expect(await claim(kimPi, older)).toEqual(['to a dead session']);
        expect(await claim(kimPi, newer)).toEqual([]);

        // Restart: both sessions go quiet, a message waits, and a session opened later takes it at once.
        quiet(older, 150);
        quiet(newer, 120);
        await say(kim, 'three');
        expect(await claim(noorPi, noors)).toEqual([]);
        expect(await claim(kimPi, older)).toEqual([]);
        const restarted = await open(kimPi, first);
        expect(await claim(kimPi, restarted)).toEqual(['three']);
        expect(await claim(kimPi, newer)).toEqual([]);

        const preview = async (...ids: string[]) => {
          const rows = (await (await kim(`/agent/sessions?board=${first}`)).json()).sessions;
          return ids.map((sessionId) => {
            const row = rows.find((s: { sessionId: string }) => s.sessionId === sessionId);
            const unread = row.steering.latest
              .filter((m: { state: string }) => m.state === 'waiting')
              .map((m: { id: string }) => m.id);
            return { sessionId, state: row.state, unread };
          });
        };
        const end = (sessions: Awaited<ReturnType<typeof preview>>) =>
          kim('/agent/sessions/end', { boardId: first, provider: 'Pi', sessions });
        await claim(kimPi, restarted);
        const batch = Array.from({ length: 21 }, (_, i) => `request ${i}`);
        for (const message of batch) await say(kim, message);
        const companion = await open(kimPi, first);
        const beforeClaim = await preview(companion, restarted);
        expect(beforeClaim[1]!.unread).toHaveLength(21);
        expect(await claim(kimPi, restarted)).toEqual(batch);
        expect((await end(beforeClaim)).status).toBe(409);
        expect(await claim(kimPi, companion)).toEqual([]);
        await say(kim, 'taken over');
        const beforeMove = await preview(companion);
        expect(beforeMove[0]!.unread).toHaveLength(1);
        quiet(companion, 360);
        expect(await claim(kimPi, restarted)).toEqual(['taken over']);
        expect((await end(beforeMove)).status).toBe(409);
        expect(await (await end(await preview(companion))).json()).toEqual({
          sessionCount: 1,
          taskCount: 0,
          messageCount: 0,
        });

        await claim(kimPi, restarted);
        const pickedUp = await say(kim, 'read before the end');
        expect(await claim(kimPi, restarted)).toEqual(['read before the end']);
        const beforeArrival = await preview(restarted);
        const stopped = await say(kim, 'unread at the end');
        expect((await end(beforeArrival)).status).toBe(409);
        // An agent that finishes just as a message arrives keeps its session and is told about it, on every reply.
        const finishing = await kimPi.call('canvas_session', { sessionId: restarted, action: 'end' });
        expect(finishing.data).toMatchObject({ ok: false, waiting: 1 });
        const notices = async (agent: Agent, args: object) =>
          JSON.stringify(
            (await (await agent.rpc('tools/call', { name: 'canvas_get_layout', arguments: args })).json()).result,
          );
        expect(await notices(kimPi, { sessionId: restarted })).toContain('1 new instruction from the board');
        expect(await notices(kimPi, { sessionId: elsewhere })).not.toContain('from the board');
        expect(await notices(noorPi, { sessionId: noors })).not.toContain('from the board');
        // Its person can still end it at once, which cancels what it had not read, and only that.
        await say(kim, 'kept on the second board', { boardId: second });
        await say(kim, 'kept for Amp', { provider: 'Amp' });
        await say(noor, 'kept for Noor');
        const confirmation = await preview(restarted);
        for (const sessionId of [noors, elsewhere, kimsAmp, restarted])
          expect((await end([...confirmation, { sessionId, state: 'connected', unread: [] }])).status).toBe(403);
        expect(await (await end(confirmation)).json()).toEqual({ sessionCount: 1, taskCount: 0, messageCount: 1 });
        expect((await end(confirmation)).status).toBe(409);
        expect((await (await kim('/agent/steer', pickedUp.body)).json()).state).toBe('claimed');
        await claim(kimPi, older);
        await say(kim, 'kept for the other session');
        quiet(restarted, 3600);
        const reconnected = await open(kimPi, first);
        expect(await claim(kimPi, reconnected)).toEqual([]);
        expect((await kimPi.call('canvas_steering', { boardId: first, action: 'claim' })).data).toEqual([]);
        expect(await claim(kimPi, older)).toEqual(['kept for the other session']);
        expect(await others()).toEqual([['kept on the second board'], ['kept for Amp'], ['kept for Noor']]);
        // Retrying the send after a lost reply must not queue it again for the session that is left.
        expect((await (await kim('/agent/steer', stopped.body)).json()).state).toBe('cancelled');
        expect(await claim(kimPi, older)).toEqual([]);
        expect(await claim(kimPi, reconnected)).toEqual([]);
        for (const sessionId of [newer, older, reconnected])
          expect((await kimPi.call('canvas_session', { sessionId, action: 'end' })).data.ok).toBe(true);

        // A new conversation that only knows the board claims what the last session never read.
        const last = await open(kimPi, first);
        await say(kim, 'for the next conversation');
        quiet(last, 120);
        expect((await noorPi.call('canvas_steering', { boardId: first, action: 'claim' })).data).toEqual([]);
        expect(
          (await kimPi.call('canvas_steering', { boardId: first, action: 'claim' })).data.map(
            (m: { message: string }) => m.message,
          ),
        ).toEqual(['for the next conversation']);

        // Boards and people: each name reaches only that person's agent on the board it was sent from.
        await say(kim, 'on the second board', { boardId: second });
        await say(noor, 'from Noor');
        await say(kim, 'for Amp', { provider: 'Amp' });
        expect(await claim(kimPi, last)).toEqual([]);
        expect(await others()).toEqual([['on the second board'], ['for Amp'], ['from Noor']]);
        expect((await say(noor, 'not mine', { provider: 'Amp' })).status).toBe(403);
        expect((await say(owner, 'not mine either')).status).toBe(403);
        expect((await say(kim, 'nobody', { provider: undefined })).status).toBe(400);

        // Access lost and granted again is a new start: what was queued before stays closed.
        await say(kim, 'before removal');
        const active = await open(kimAmp, first);
        const held = kimAmp.modern('tools/call', {
          name: 'canvas_steering',
          arguments: { action: 'claim', sessionId: active, timeoutMs: 10000 },
        });
        await expectMode(active, 'listening');
        grants.revoke('Kim', `board:${first}`);
        expect((await say(kim, 'without access')).status).toBe(403);
        grants.set('Kim', `board:${first}`, 'edit', null, true);
        expect((await held).status).toBe(403);
        expect((await say(kim, 'no session yet')).status).toBe(403);
        expect(await claim(kimPi, await open(kimPi, first))).toEqual([]);
      }
      // All pre-existing Amp connections must keep working after adding GitHub.
      gate = boxGate(config, { oauthDirectory: directory }, grants);
      const signIn = await (await send('/oauth/authorize?client_id=amp-cli')).text();
      expect(signIn).toContain('Sign in with Amp');
      expect(signIn).toContain('Sign in with GitHub');
      for (const provider of ['amp', 'github']) {
        expect(signIn).toContain(`<a href="/auth/signin?provider=${provider}" target="_blank" rel="noreferrer"`);
      }
      const mapEdit = (board: string, revision: number) => ({
        operation: 'board.update',
        requestId: crypto.randomUUID(),
        expectedBoardRevision: revision,
        args: { id: board, mapPosition: { x: 182, y: 37 } },
      });
      const create = { name: 'Disposable OAuth board', requestId: crypto.randomUUID() };
      const createTool = 'canvas_create_board';
      const ownerTools = (await (await amp.rpc('tools/list', {})).json()).result.tools;
      expect(ownerTools).toContainEqual(expect.objectContaining({ name: createTool }));
      {
        // Exercise a GitHub identity using an Amp MCP client alongside the Amp owner.
        const subject = 'github:73';
        const a = canvasState.createBoard('Promotion')!.id;
        const b = canvasState.createBoard('Viewer only')!.id;
        grants.set(subject, `board:${a}`, 'comment', null, true);
        grants.set(subject, `board:${b}`, 'read');
        const guest = await connect(subject, 'amp-cli');
        const mine = (await (await (await browser(subject))('/access?format=json')).json()).connections;
        expect(mine).toHaveLength(1);
        expect(
          grants.connection(mine[0].id, JSON.stringify(['GitHub', config.additionalGitHub.clientId]), config.owner)
            ?.subject,
        ).toBe(subject);
        expect(grants.connection(mine[0].id, JSON.stringify(['Amp', config.clientId]), config.owner)).toBeNull();
        const tools = async () =>
          (await (await guest.rpc('tools/list', {})).json()).result.tools.map((t: { name: string }) => t.name);
        const initial = await tools();
        // Clients keep the list they first read, so a promotion must need no tool the list lacked.
        expect(initial).toEqual(expect.arrayContaining(['canvas_comment', 'canvas_edit_board']));
        const sessionId = (await guest.call('canvas_get_layout', { boardId: a })).data.sessionId;
        const add = () => ({
          sessionId,
          operation: 'node.add',
          args: { type: 'markdown', content: 'Promotion check' },
          requestId: crypto.randomUUID(),
        });
        const refusal = (may: string, need: string) => ({
          status: 200,
          data: null,
          text: `You can only ${may} this board. Ask its owner for ${need} access.`,
        });
        expect(await guest.call('canvas_edit_board', add())).toMatchObject(refusal('view and comment on', 'edit'));
        const change = (previous: string, level: string) =>
          owner('/owner/access', { action: 'grant', subject, scope: `board:${a}`, previous, level });
        expect((await change('comment', 'edit')).ok).toBe(true);
        expect((await guest.call('canvas_list_boards', {})).data).toContainEqual(
          expect.objectContaining({ id: a, permission: 'edit' }),
        );
        expect(await tools()).toEqual(initial);
        expect((await guest.call('canvas_edit_board', add())).data.ok).toBe(true);
        // The first call on a board opens a session that the refusal rolls back.
        expect(await guest.call('canvas_edit_board', { ...add(), sessionId: undefined, boardId: b })).toMatchObject(
          refusal('view', 'edit'),
        );
        const other = (await guest.call('canvas_get_layout', { boardId: b })).data.sessionId;
        expect(await guest.call('canvas_edit_board', { ...add(), sessionId: other })).toMatchObject(
          refusal('view', 'edit'),
        );
        expect((await change('edit', 'read')).ok).toBe(true);
        const revision = () => canvasState.readBoard(a)!.state.storageVersion;
        const before = revision();
        expect(await guest.call('canvas_edit_board', add())).toMatchObject(refusal('view', 'edit'));
        expect(await tools()).toEqual(initial);
        const post = { sessionId, body: 'Denied', requestId: crypto.randomUUID() };
        expect(await guest.call('canvas_comment', post)).toMatchObject(refusal('view', 'comment'));
        expect(revision()).toBe(before);
        for (const enabled of [false, true]) {
          grants.toggleAgents(subject, enabled, grants.policy(subject).version, config.owner);
          expect((await guest.rpc('tools/list', {})).status).toBe(401);
          expect(grants.permission(subject, a)).toBe('read');
        }
      }
      const editorTools = (await (await editorAmp.rpc('tools/list', {})).json()).result.tools;
      expect(editorTools).not.toContainEqual(expect.objectContaining({ name: createTool }));
      expect(editorTools).not.toContainEqual(expect.objectContaining({ name: 'canvas_manage_library' }));
      expect(
        (await editorAmp.call('canvas_manage_library', { operation: 'create-folder', path: 'Private' })).data,
      ).toBeFalsy();
      const boardCount = canvasState.listBoards().length;
      expect((await editorAmp.call(createTool, create)).data).toBeFalsy();
      expect(canvasState.listBoards()).toHaveLength(boardCount);
      const made = (await amp.call(createTool, create)).data;
      expect(made.name).toBe(create.name);
      expect(made.boardId).toBeString();
      expect((await amp.call(createTool, create)).data).toEqual(made);
      expect((await amp.call(createTool, { ...create, name: 'Different' })).data).toBeFalsy();
      expect(canvasState.listBoards()).toHaveLength(boardCount + 1);
      const library = async (operation: string, args: object = {}) =>
        (await amp.call('canvas_manage_library', { operation, ...args })).data;
      const copy = { boardId: a, name: 'Disposable copy', requestId: crypto.randomUUID() };
      const copiedBoardId = (await library('copy-board', copy)).copiedBoardId;
      expect(copiedBoardId).toBeString();
      expect((await library('copy-board', copy)).copiedBoardId).toBe(copiedBoardId);
      expect(await library('copy-board', { ...copy, name: 'different' })).toBeFalsy();
      const target = { boardId: copiedBoardId };
      expect((await library('rename-board', { ...target, name: 'Final name' })).ok).toBe(true);
      expect((await library('place-board', { ...target, mapPosition: { x: -21, y: 94 } })).boards).toContainEqual(
        expect.objectContaining({ id: copiedBoardId, mapPosition: { x: -21, y: 94 } }),
      );
      for (const args of [
        target,
        { ...target, confirmName: copy.name },
        { ...target, confirmName: 'Final name', sessionId: crypto.randomUUID() },
      ])
        expect(await library('delete-board', args)).toBeFalsy();
      expect(canvasState.readBoard(copiedBoardId)?.board.name).toBe('Final name');
      for (const level of ['edit', 'comment', 'read'] as const) {
        grants.set('Alex', `board:${copiedBoardId}`, level);
        expect(
          (
            await editorAmp.call('canvas_manage_library', {
              operation: 'delete-board',
              ...target,
              confirmName: 'Final name',
            })
          ).data,
        ).toBeFalsy();
        expect((await editorAmp.call('canvas_set_personal_pin', { ...target, pinned: true })).data).toEqual({
          pinned: true,
        });
        expect(canvasState.listBoards().find((b) => b.id === copiedBoardId)?.pin).toBeFalsy();
      }
      const exported = await editorAmp.rpc('tools/call', { name: 'canvas_export_board', arguments: target });
      expect((await exported.json()).result.content[0].resource).toMatchObject({
        mimeType: 'text/html',
        text: expect.stringContaining('Final name'),
      });
      expect((await library('delete-board', { ...target, confirmName: 'Final name' })).ok).toBe(true);
      expect(canvasState.readBoard(copiedBoardId)).toBeNull();
      expect(canvasState.readBoard(a)).toBeTruthy();
      expect(await library('copy-board', copy)).toBeFalsy();
      const transient = { name: 'Transient original', requestId: crypto.randomUUID() };
      const original = (await amp.call(createTool, transient)).data;
      expect((await library('delete-board', { boardId: original.boardId, confirmName: transient.name })).ok).toBe(true);
      expect((await amp.call(createTool, transient)).data).toBeFalsy();
      expect(canvasState.readBoard(original.boardId)).toBeNull();
      expect((await library('overview')).boards).toContainEqual(expect.objectContaining({ id: a }));
      expect((await library('knowledge-list')).categories).toBeArray();
      for (const [operation, pinned] of [
        ['pin-board', true],
        ['unpin-board', false],
      ] as const) {
        expect((await library(operation, { boardId: made.boardId })).boards).toContainEqual({
          id: made.boardId,
          name: create.name,
          folder: null,
          pinned,
        });
      }
      expect((await library('create-folder', { path: 'Samples/Inner' })).folders).toContain('Samples/Inner');
      expect((await library('move-board', { boardId: made.boardId, path: 'Samples/Inner' })).ok).toBe(true);
      expect(await library('delete-folder', { path: 'Samples' })).toBeFalsy();
      const moved = await library('rename-folder', { path: 'Samples', destination: 'Surveys' });
      expect(moved.folders).not.toContain('Samples');
      expect(moved.boards).toContainEqual({
        id: made.boardId,
        name: create.name,
        folder: 'Surveys/Inner',
        pinned: false,
      });
      expect((await library('move-board', { boardId: made.boardId, path: '' })).ok).toBe(true);
      expect((await library('delete-folder', { path: 'Surveys/Inner' })).folders).not.toContain('Surveys/Inner');
      const child = (await amp.call('canvas_get_layout', { boardId: made.boardId })).data;
      expect(
        (
          await amp.call('canvas_edit_board', {
            expectedBoardId: a,
            operation: 'node.add',
            requestId: crypto.randomUUID(),
            expectedTargetRevisions: { [made.boardId]: child.revision },
            args: { type: 'board', title: create.name, data: { boardId: made.boardId } },
          })
        ).data,
      ).toBeTruthy();
      const linkedParent = (await amp.call('canvas_get_layout', { boardId: a })).data;
      expect(linkedParent.nodes).toContainEqual(
        expect.objectContaining({ type: 'board', display: expect.objectContaining({ boardId: made.boardId }) }),
      );
      expect((await editorAmp.call('canvas_get_layout', { boardId: made.boardId })).text).toContain(
        'Session unavailable',
      );
      const skillUri = 'skill://working-on-canvas/SKILL.md';
      expect((await send('/mcp', { method: 'POST' })).status).toBe(401);
      const handshake = await (
        await claude.rpc('initialize', {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'fixture', version: '1' },
          capabilities: {},
        })
      ).json();
      expect(handshake.result.protocolVersion).toBe('2025-11-25');
      const discovery = await (await claude.modern('server/discover')).json();
      expect(discovery.result.supportedVersions).toContain('2026-07-28');
      expect(discovery.result).toMatchObject({
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
          extensions: { 'io.modelcontextprotocol/skills': { directoryRead: true } },
        },
      });
      const listing = await (await claude.modern('skills/list')).json();
      expect(listing.result).toMatchObject({
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        skills: [{ uri: skillUri }],
      });
      const fetched = await (await claude.modern('skills/get', { uri: skillUri })).json();
      expect(fetched.result).toMatchObject({
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        skill: listing.result.skills[0],
      });
      const file = (await (await claude.modern('resources/read', { uri: skillUri })).json()).result.contents[0];
      expect(file.text).toContain('canvas_steering');
      expect(file.text).toContain('leave the OAuth session open for follow-ups');
      expect(file.text).toContain('`action: end` only when the person asks');
      expect(file.text).toContain('24 hours of inactivity');
      expect(file.text).toContain('access is revoked, stop using that session');
      expect(fetched.result.skill.resources).toEqual([
        {
          uri: skillUri,
          digest: 'sha256:' + createHash('sha256').update(file.text).digest('hex'),
          size: Buffer.byteLength(file.text),
        },
      ]);
      const edit = {
        expectedBoardId: a,
        operation: 'node.add',
        args: { type: 'markdown', content: 'Amp fixture' },
        requestId: crypto.randomUUID(),
      };
      const added = await editorAmp.call('canvas_edit_board', edit);
      expect(added.data?.nodeId ?? added.data?.id).toBeString();
      expect((await editorAmp.call('canvas_edit_board', edit)).data).toEqual(added.data);
      const cardId = String(added.data.nodeId ?? added.data.id);
      const creation = (await (await alex(`/agent/sessions?board=${a}`)).json()).sessions[0];
      expect(creation.focusNodeId).toBe(cardId);
      expect(creation.visibleTouches).toMatchObject([{ kind: 'edit', node: cardId }]);
      canvasState.withBoard(a, () =>
        canvasState.updateNode(cardId, {
          data: { content: 'See [[Private]]', wikiLinks: [{ ref: 'Private', target: { boardId: b } }] },
        }),
      );
      const layoutResult = await (
        await editorAmp.modern('tools/call', { name: 'canvas_get_layout', arguments: { boardId: a, id: cardId } })
      ).json();
      const linked = JSON.parse(layoutResult.result.content[0].text);
      expect(linked.display.content).toBe('See [[Private]]');
      expect(
        (
          await editorAmp.call('canvas_edit_board', {
            expectedBoardId: a,
            operation: 'node.update',
            expectedContentRevision: linked.contentRevision,
            args: { id: cardId, content: `${linked.display.content}. Updated.` },
            requestId: crypto.randomUUID(),
          })
        ).data?.ok,
      ).toBe(true);
      expect(canvasState.readBoard(a)?.layout.nodes.find((n) => n.id === cardId)?.data.content).toBe(
        'See [[Private]]. Updated.',
      );
      expect((await editorAmp.call('canvas_list_imports', { boardId: a })).data).toEqual([]);
      const job = canvasState.withBoard(a, () => {
        const file = canvasState.storeAttachment({
          boardId: a,
          name: 'field.txt',
          mime: 'text/plain',
          bytes: Buffer.from('Field sample'),
        })!;
        canvasState.updateNode(cardId, { data: { attachmentId: file.id } });
        const pending = canvasState.createDocumentImport(file.id, { x: 0, y: 0 })!;
        return canvasState.withBoardWriter('Alex', null, () => canvasState.requestDocumentImport(pending.id))!;
      });
      expect((await amp.call('canvas_list_imports', { boardId: a })).data).toEqual([]);
      expect((await editorAmp.call('canvas_read_attachment', { boardId: a, id: cardId })).data).toMatchObject({
        base64: Buffer.from('Field sample').toString('base64'),
        nextOffset: null,
      });
      expect(
        (
          await editorAmp.call('canvas_submit_import', {
            expectedBoardId: a,
            id: job.id,
            requestId: crypto.randomUUID(),
            sections: [{ title: 'Observation', markdown: 'Field sample' }],
            agentDescription: 'Fixture',
          })
        ).data?.import.status,
      ).toBe('drafted');
      const legacy = writers.issue('old-writer', config.owner);
      expect((await send('/mcp', { method: 'POST', headers: { authorization: `Bearer ${legacy}` } })).status).toBe(401);
      const history = () => editorAmp.modern('resources/read', { uri: `canvas://boards/${a}/history` });
      expect(JSON.parse((await (await history()).json()).result.contents[0].text)).toEqual(
        expect.arrayContaining([expect.objectContaining({ operation: 'node.add', authorLabel: 'Alex West' })]),
      );
      const deniedBoard = canvasState.createBoard('Not shared')!.id;
      expect((await editorAmp.call('canvas_edit_board', { ...edit, expectedBoardId: deniedBoard })).text).toContain(
        'Session unavailable',
      );
      for (const path of ['/agent/connect/old', '/agent/token', '/agent/claim'])
        expect((await send(path, { method: 'POST' })).status).toBe(404);
      if (process.env.PMX_SESSION_BROWSER_PROOF) {
        const board = canvasState.createBoard('Field research')!.id;
        grants.set('Alex', `board:${board}`, 'edit');
        grants.set('Robin', `board:${board}`, 'read');
        grants.toggleAgents('Robin', false, grants.policy('Robin').version, config.owner);
        canvasState.withBoard(board, () =>
          canvasState.addNode({
            id: 'field-notes',
            type: 'markdown',
            position: { x: 120, y: 100 },
            size: { width: 360, height: 180 },
            zIndex: 0,
            collapsed: false,
            pinned: false,
            data: { title: 'Field notes', content: 'Compare our first two observations.' },
          }),
        );
        await browserProof({
          base,
          origin,
          board,
          secret: config.sessionSecret,
          owner: config.owner,
          card: 'field-notes',
          out: process.env.PMX_SESSION_BROWSER_PROOF,
          call: editorAmp.call,
          connectViewer: () => connect('Robin', 'amp-cli'),
          allowViewer: async () => {
            const request = grants.requests('Robin').find((r) => r.status === 'pending' && r.board === board)!;
            expect(
              (await owner('/owner/access', { action: 'approveRequest', id: request.id, level: '', agents: 'yes' }))
                .status,
            ).toBe(200);
          },
          revoke: () => grants.revoke('Robin', `board:${board}`),
        });
        grants.revoke('Alex', `board:${board}`);
      }
      const hint = await (await send('/?board=' + b)).json();
      expect(hint).toMatchObject({ mcp: origin + '/mcp', auth: 'oauth', boardId: b });
      expect(JSON.stringify(hint)).not.toContain('Private');
      expect((await send('/?board=' + b, { headers: { accept: 'text/html' } })).headers.get('location')).toBe(
        '/auth/signin?board=' + b,
      );
      expect((await claude.call('canvas_list_boards', {})).data.map((v: { id: string }) => v.id).sort()).toEqual(
        [a, b].sort(),
      );
      expect((await claude.call('canvas_steering', { boardId: b, action: 'claim' })).data).toEqual([]);
      expect((await (await alex('/agent/sessions?board=' + b)).json()).sessions).toEqual([]);
      expect((await claude.call('canvas_get_layout', { boardId: b })).data.id).toBe(b);
      const direct = (await (await alex('/agent/sessions?board=' + b)).json()).sessions[0];
      expect(direct).toMatchObject({ mine: true, activity: 'read', starterLabel: 'you' });
      const otherView = (await (await owner(`/agent/sessions?board=${b}`)).json()).sessions[0];
      expect(otherView.starterLabel).toBe('Alex West');
      expect((await claude.call('canvas_get_layout', { boardId: b })).data.id).toBe(b);
      expect((await (await alex('/agent/sessions?board=' + b)).json()).sessions).toHaveLength(1);
      const threadKey = crypto.randomUUID();
      const args = { boardId: b, threadKey };
      const parallel = (await claude.call('canvas_get_layout', args)).data.sessionId;
      expect(parallel).not.toBe(direct.sessionId);
      expect((await claude.call('canvas_get_layout', args)).data.sessionId).toBe(parallel);
      const live = (await (await owner('/agent/presence?board=' + b)).json()).cursors;
      expect(live[0].ownerLabel).toBe(otherView.starterLabel);
      expect(live.map((c: { sessionId: string }) => c.sessionId).sort()).toEqual([direct.sessionId, parallel].sort());
      for (const cursor of live) {
        expect(cursor.starterKey).toBe(otherView.starterKey);
        expect(Object.keys(cursor).sort()).toEqual([
          'action',
          'focusNodeId',
          'ownerLabel',
          'provider',
          'sessionId',
          'starterKey',
        ]);
      }
      {
        using db = new Database(join(directory, 'grants.sqlite'));
        db.run("DELETE FROM profiles WHERE subject='Alex'");
      }
      const anonymous = (await (await owner(`/agent/presence?board=${b}`)).json()).cursors;
      expect(anonymous[0].ownerLabel).toMatch(/^Member [a-f0-9]{6}$/);
      expect(anonymous[1].ownerLabel).toBe(anonymous[0].ownerLabel);
      grants.saveProfile('Alex', { label: 'Alex West', picture: null });
      expect((await claude.call('canvas_session', { action: 'end', sessionId: parallel })).data.ok).toBe(true);
      grants.revoke('Alex', `board:${b}`);
      expect((await claude.call('canvas_get_layout', { boardId: b })).data).toBeFalsy();
      expect((await claude.call('canvas_list_boards', {})).data.map((v: { id: string }) => v.id)).toEqual([a]);
      // Keep a second grant so revoking A below tests its epoch, not last-grant token invalidation.
      grants.set('Alex', `board:${b}`, 'read');
      const body = {
        boardId: a,
        instruction: 'Private task text',
        scope: 'board',
        selectedNodeIds: [],
        requestId: crypto.randomUUID(),
        provider: 'Claude Code',
        connectionId,
      };
      expect((await alex('/agent/sessions', body, 'different-account')).status).toBe(409);
      for (const path of [`/agent/sessions?board=${a}`, '/access?format=json']) {
        expect((await alex(path, undefined, 'different-account')).status).toBe(409);
      }
      const started = await alex('/agent/sessions', body);
      expect(started.status).toBe(201);
      const { sessionId, handoff } = await started.json();
      expect(handoff.prompt).not.toContain(body.instruction);
      expect(handoff.prompt).toContain(skillUri);
      expect(handshake.result.instructions).toContain(skillUri);
      expect(handoff.prompt).toContain('leave the session open');
      expect(handoff.prompt).toContain('timeoutMs 900000');
      expect(handoff.prompt).toContain('timeoutMs 45000');
      expect(handoff.prompt).toContain('Repeat after an empty result');
      expect((await (await alex('/agent/sessions', body)).json()).sessionId).toBe(sessionId);
      expect((await amp.call('canvas_session', { sessionId, action: 'join' })).status).toBe(403);
      const web = await connect('Alex', claudeWeb),
        ownerClaude = await connect(config.owner, 'claude-code');
      expect((await ownerClaude.call('canvas_session', { sessionId, action: 'join' })).status).toBe(403);
      // Reading a waiting task must not claim it.
      expect(await web.call('canvas_session', { sessionId, action: 'status' })).toMatchObject({
        text: 'Session unavailable.',
        data: null,
      });
      const joinTask = { sessionId, action: 'join', messageKey: crypto.randomUUID() };
      const joinedTask = (await claude.call('canvas_session', joinTask)).data;
      expect(joinedTask.instruction).toBe(body.instruction);
      expect(joinedTask.followUp).toContain('timeoutMs 900000');
      expect(handoff.prompt).toContain(joinedTask.followUp);
      expect((await claude.call('canvas_session', joinTask)).data.boardId).toBe(a);
      expect(
        (await claude.call('canvas_messages', { sessionId, messageKey: joinTask.messageKey, action: 'claim' })).data,
      ).toBeTruthy();
      for (const late of [otherClaude, web])
        expect((await late.call('canvas_session', { sessionId, action: 'join' })).status).toBe(403);
      {
        // Claude Code on desktop and web arrives through the claude.ai connector. Either Claude
        // connection can take a handoff made for the other, and the first to join keeps it.
        const webId = (await (await alex('/access?format=json')).json()).connections.find(
          (c: { clientLabel: string }) => c.clientLabel === 'Claude (web/desktop)',
        ).id;
        for (const [selected, taker, late, provider] of [
          [connectionId, web, claude, 'Claude (web/desktop)'],
          [webId, claude, web, 'Claude Code'],
        ] as const) {
          const task = await alex('/agent/sessions', {
            ...body,
            boardId: b,
            connectionId: selected,
            requestId: crypto.randomUUID(),
          });
          expect(task.status).toBe(201);
          const target = { sessionId: (await task.json()).sessionId };
          expect((await taker.call('canvas_session', { ...target, action: 'join' })).data.instruction).toBe(
            body.instruction,
          );
          expect((await late.call('canvas_session', { ...target, action: 'join' })).status).toBe(403);
          expect((await late.call('canvas_get_layout', target)).status).toBe(403);
          expect((await taker.call('canvas_get_layout', target)).data.id).toBe(b);
          const listed = (await (await alex(`/agent/sessions?board=${b}`)).json()).sessions;
          expect(listed.find((s: { sessionId: string }) => s.sessionId === target.sessionId).provider).toBe(provider);
          expect((await taker.call('canvas_session', { ...target, action: 'end' })).data.ok).toBe(true);
        }
      }
      const layout = await claude.call('canvas_get_layout', { sessionId });
      expect(layout.data.id).toBe(a);
      expect(layout.text).not.toContain(b);
      expect(
        (
          await owner('/agent/steer', {
            boardId: a,
            provider: 'Claude Code',
            message: 'no',
            requestId: crypto.randomUUID(),
          })
        ).status,
      ).toBe(403);
      const peek = await (await owner('/agent/sessions?board=' + a)).json();
      expect(peek.sessions[0].activity).toBe('read');
      expect(JSON.stringify(peek)).not.toContain(body.instruction);
      const taskEdit = {
        sessionId,
        operation: 'node.add',
        args: { type: 'markdown', content: 'Private task result' },
        requestId: crypto.randomUUID(),
      };
      expect((await claude.call('canvas_edit_board', taskEdit)).data?.ok).toBe(true);
      const before = [a, b].map((board) => canvasState.readBoard(board)!.state.storageVersion);
      expect((await claude.call('canvas_edit_board', { ...taskEdit, expectedBoardId: b })).status).toBe(400);
      expect([a, b].map((board) => canvasState.readBoard(board)!.state.storageVersion)).toEqual(before);
      const instruction = {
        boardId: a,
        provider: 'Claude Code',
        message: 'Read the brief',
        requestId: crypto.randomUUID(),
      };
      const sendInstruction = async () => (await alex('/agent/steer', instruction)).json();
      const steer = await sendInstruction();
      expect(steer).toMatchObject({ state: 'queued' });
      expect((await claude.call('canvas_steering', { sessionId, action: 'claim' })).data[0].id).toBe(steer.messageId);
      expect(await sendInstruction()).toMatchObject({ state: 'claimed', messageId: steer.messageId });
      expect(
        (await claude.call('canvas_steering', { sessionId, action: 'mark', id: steer.messageId })).data.acknowledged,
      ).toBe(true);
      expect(await sendInstruction()).toMatchObject({ state: 'received', messageId: steer.messageId });
      grants.set('Alex', `board:${a}`, 'comment');
      const comment = { sessionId, parent: null, requestId: crypto.randomUUID(), body: 'My comment' };
      expect((await claude.call('canvas_comment', comment)).data).toBeTruthy();
      const afterComment = (await (await alex('/agent/sessions?board=' + a)).json()).sessions[0];
      expect(afterComment.visibleTouches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'read', title: 'Board' }),
          expect.objectContaining({ kind: 'comment', title: 'Board' }),
        ]),
      );
      expect(afterComment.steering).toEqual({
        queued: 0,
        claimed: 0,
        received: 1,
        latest: [{ id: steer.messageId, message: 'Read the brief', state: 'received' }],
      });
      grants.set('Alex', `board:${a}`, 'read');
      expect((await claude.call('canvas_comment', comment)).text).toContain('You can only view this board');
      const second = await (await alex('/agent/sessions', { ...body, requestId: crypto.randomUUID() })).json();
      expect((await claude.call('canvas_session', { sessionId: second.sessionId, action: 'join' })).data.role).toBe(
        'read',
      );
      grants.set('Alex', `board:${a}`, 'edit');
      expect(
        (
          await claude.call('canvas_comment', {
            ...comment,
            requestId: crypto.randomUUID(),
            sessionId: second.sessionId,
          })
        ).data,
      ).toBeTruthy();
      grants.revoke('Alex', `board:${a}`);
      grants.set('Alex', `board:${a}`, 'edit');
      expect((await claude.call('canvas_get_layout', { sessionId })).status).toBe(403);
      expect(JSON.parse((await (await history()).json()).result.contents[0].text)).toEqual([]);
      const model = await (await alex('/access?format=json&board=' + a)).json();
      expect(model.mcp.auth).toBe('oauth');
      expect(model.connections.length).toBe(4);
      const chosen = model.connections.find((c: { id: string }) => c.id === body.connectionId);
      expect(model.board.canStart).toBe(true);
      expect(
        (
          await alex('/access', {
            action: 'disconnectClient',
            id: chosen.id,
            version: chosen.version,
          })
        ).status,
      ).toBe(200);
      expect((await claude.call('canvas_get_layout', { sessionId })).status).toBe(401);
      expect((await claude.modern('resources/read', { uri: skillUri })).status).toBe(401);
      expect((await claude.refresh()).status).toBe(400);
      expect((await otherClaude.refresh()).status).toBe(200);
      // A fresh board: any accidental direct session will appear as an extra row, even after ending.
      const boardId = canvasState.createBoard('Import handoff')!.id;
      const ownerClient = (await (await owner('/access?format=json')).json()).connections.find(
        (c: { mine: boolean; clientLabel: string }) => c.mine && c.clientLabel === 'Amp',
      );
      const startImport = async (browser: typeof owner, connectionId: string) => {
        const response = await browser('/agent/sessions', {
          ...body,
          boardId,
          provider: 'Amp',
          connectionId,
          requestId: crypto.randomUUID(),
        });
        expect(response.status).toBe(201);
        return (await response.json()).sessionId as string;
      };
      const handoffId = await startImport(owner, ownerClient.id);
      const rows = async () => (await (await owner(`/agent/sessions?board=${boardId}`)).json()).sessions;
      const call = async (name: string, args: object, state = 'connected') => {
        const reply = await amp.call(name, { sessionId: handoffId, ...args });
        expect(reply.data, `${name}: ${reply.text ?? reply.status}`).toBeTruthy();
        const sessions = await rows();
        expect(sessions).toEqual([expect.objectContaining({ sessionId: handoffId, state })]);
        return { data: reply.data, row: sessions[0] };
      };
      const fixtureImport = (id: string) =>
        canvasState.withBoard(boardId, () => {
          const file = canvasState.storeAttachment({ boardId, name: id, mime: 'text/plain', bytes: Buffer.from(id) })!;
          canvasState.addNode({
            id,
            type: 'markdown',
            data: { attachmentId: file.id },
            position: { x: 0, y: 0 },
            size: { width: 320, height: 180 },
            zIndex: 0,
            collapsed: false,
            pinned: false,
          });
          return canvasState.withBoardWriter(config.owner, null, () =>
            canvasState.requestDocumentImport(canvasState.createDocumentImport(file.id, { x: 0, y: 0 })!.id),
          )!;
        });
      const sample = fixtureImport('sample.txt'),
        unsupported = fixtureImport('unsupported');
      const cases = {
        canvas_upload_file: { name: 'handoff.txt', base64: 'dGVzdA==', requestId: crypto.randomUUID() },
        canvas_get_layout: {},
        canvas_steering: { action: 'claim' },
        canvas_list_imports: {},
        canvas_read_attachment: { id: 'sample.txt' },
        canvas_submit_import: {
          id: sample.id,
          requestId: crypto.randomUUID(),
          sections: [{ title: 'Sample', markdown: 'sample.txt' }],
          agentDescription: 'Fixture',
        },
        canvas_import_unavailable: { id: unsupported.id, requestId: crypto.randomUUID(), reason: 'Unsupported format' },
        canvas_add_node: { title: 'Note', content: 'First', requestId: crypto.randomUUID() },
        canvas_update_node: {
          id: 'sample.txt',
          content: 'Updated',
          expectedContentRevision: 0,
          requestId: crypto.randomUUID(),
        },
        canvas_edit_board: {
          operation: 'node.add',
          args: { type: 'markdown', content: 'Second' },
          requestId: crypto.randomUUID(),
        },
        canvas_comment: { body: 'Read the sample', requestId: crypto.randomUUID() },
      };
      await call('canvas_session', { action: 'join' });
      const tools = (await (await amp.rpc('tools/list', {})).json()).result.tools;
      for (const [name, args] of Object.entries(cases)) {
        const schema = tools.find((t: { name: string }) => t.name === name).inputSchema;
        expect(schema.properties.sessionId, name).toMatchObject({ format: 'uuid' });
        if ('requestId' in args) {
          expect(schema.properties.requestId, name).toMatchObject({
            format: 'uuid',
            description: expect.stringContaining('UUID'),
          });
          const invalid = await (
            await amp.rpc('tools/call', { name, arguments: { ...args, sessionId: handoffId, requestId: 'import-1' } })
          ).json();
          expect(JSON.stringify(invalid), name).toContain('UUID');
          expect(invalid.error?.code === -32602 || invalid.result?.isError === true).toBe(true);
        }
        expect((await amp.call(name, { ...args, sessionId: handoffId, boardId: b })).status).toBe(400);
      }
      const snapshot = await call('canvas_get_layout', { boardId });
      expect(snapshot.data.id).toBe(boardId);
      expect(
        (await amp.call('canvas_edit_board', { sessionId: handoffId, ...mapEdit(boardId, snapshot.data.revision) }))
          .text,
      ).toContain('owner');
      expect(canvasState.listBoards().find((board) => board.id === boardId)?.mapPosition).toBeNull();
      const upload = (await call('canvas_upload_file', cases.canvas_upload_file)).data;
      expect(upload.import.status).toBe('attached');
      const link = (await call('canvas_upload_file', { name: 'chair.glb', requestId: crypto.randomUUID() })).data;
      const chair = readFileSync(join(import.meta.dir, '../../tests/fixtures/chair.glb'));
      const putModel = (uploadUrl: string) => send(new URL(uploadUrl).pathname, { method: 'PUT', body: chair });
      const placed = await putModel(link.uploadUrl);
      expect(placed.status).toBe(201);
      expect((await rows())[0]).toMatchObject({ activity: 'edit', focusNodeId: (await placed.json()).nodeId });
      const lateLink = (await call('canvas_upload_file', { name: 'late.glb', requestId: crypto.randomUUID() })).data;
      const listed = await call('canvas_list_imports', {});
      expect(listed.data).toHaveLength(2);
      const bytes = await call('canvas_read_attachment', cases.canvas_read_attachment);
      expect(bytes.data.base64).toBe(Buffer.from('sample.txt').toString('base64'));
      expect(bytes.row).toMatchObject({ activity: 'read', focusNodeId: 'sample.txt' });
      expect((await call('canvas_submit_import', cases.canvas_submit_import)).data.import.status).toBe('drafted');
      expect((await call('canvas_import_unavailable', cases.canvas_import_unavailable)).data.import.status).toBe(
        'unavailable',
      );
      const note = (await call('canvas_add_node', cases.canvas_add_node)).data.nodeId;
      const node = (await call('canvas_get_layout', { id: note })).data;
      const updated = await call('canvas_update_node', {
        ...cases.canvas_update_node,
        id: note,
        expectedContentRevision: node.contentRevision,
      });
      expect(updated.row).toMatchObject({ activity: 'edit', focusNodeId: note });
      await call('canvas_edit_board', { ...cases.canvas_edit_board, boardId, expectedBoardId: boardId });
      await call('canvas_steering', cases.canvas_steering);
      await call('canvas_comment', cases.canvas_comment);
      await call('canvas_session', { action: 'end' }, 'ended');
      expect((await putModel(lateLink.uploadUrl)).status).toBe(403);
      for (const [name, args] of Object.entries(cases))
        expect((await amp.call(name, { ...args, sessionId: handoffId })).status).toBe(403);

      const next = await startImport(owner, ownerClient.id);
      expect((await amp.call('canvas_session', { sessionId: next, action: 'join' })).data.role).toBe('edit');
      expect((await amp.call('canvas_list_imports', { boardId })).data).toEqual([]);
      expect(await rows()).toHaveLength(3); // Ended task, open task, separate direct work.
      // Discovery still includes editor tools through Alex's grant on A; admission must use this board's live role.
      grants.set('Alex', `board:${boardId}`, 'edit');
      const editable = (await editorAmp.call('canvas_get_layout', { boardId })).data;
      expect(
        (await editorAmp.call('canvas_edit_board', { boardId, ...mapEdit(boardId, editable.revision) })).text,
      ).toContain('owner');
      expect(canvasState.listBoards().find((board) => board.id === boardId)?.mapPosition).toBeNull();
      const memberConnection = (await (await alex('/access?format=json')).json()).connections.find(
        (c: { clientLabel: string }) => c.clientLabel === 'Amp',
      );
      const memberSession = await startImport(alex, memberConnection.id);
      expect((await editorAmp.call('canvas_session', { action: 'join', sessionId: memberSession })).data.role).toBe(
        'edit',
      );
      grants.set('Alex', `board:${boardId}`, 'read');
      const memberTools = (await (await editorAmp.rpc('tools/list', {})).json()).result.tools.map(
        (t: { name: string }) => t.name,
      );
      for (const [name, args] of Object.entries(cases)) {
        if (name === 'canvas_add_node' || name === 'canvas_update_node') expect(memberTools).not.toContain(name);
        else if (name === 'canvas_get_layout' || name === 'canvas_steering')
          expect((await editorAmp.call(name, { ...args, sessionId: memberSession })).data).toBeTruthy();
        else
          expect((await editorAmp.call(name, { ...args, sessionId: memberSession })).text).toContain(
            'You can only view this board',
          );
      }
      grants.revoke('Alex', `board:${boardId}`);
      grants.set('Alex', `board:${boardId}`, 'edit');
      for (const [name, args] of Object.entries(cases)) {
        if (memberTools.includes(name))
          expect((await editorAmp.call(name, { ...args, sessionId: memberSession })).status).toBe(403);
      }
      // Run the same isolated entrypoint shipped in box-runtime, before revoking access.
      const tool = join(directory, 'recovery.ts');
      copyFileSync(join(import.meta.dir, '../../src/cli/content-backup.ts'), tool);
      const recover = (...args: string[]) => {
        const result = Bun.spawnSync([process.execPath, tool, ...args], { cwd: directory });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        return JSON.parse(result.stdout.toString());
      };
      const { bundle, sha256 } = recover('backup', directory, join(directory, 'copies'));
      expect(readdirSync(bundle).sort()).toEqual(['canvas.db', 'manifest.json']);
      const p = grants.policy(config.owner);
      expect(
        (await owner('/owner/access', { action: 'toggleAgents', subject: config.owner, version: p.version })).status,
      ).toBe(200);
      expect((await amp.call('canvas_session', { sessionId, action: 'join' })).status).toBe(401);
      for (const [name, args] of Object.entries(cases))
        expect((await amp.call(name, { ...args, sessionId: next })).status).toBe(401);
      expect((await amp.modern('skills/list')).status).toBe(401);
      issuer.kill();
      await issuer.exited;
      expect((await send('/health')).status).toBe(503);
      expect((await editorAmp.call('canvas_get_layout', { boardId: a })).status).toBe(503);

      stopCanvasServer();
      const restored = join(directory, 'recovered');
      expect(recover('restore', bundle, restored).sha256).toBe(sha256);
      expect(readdirSync(restored)).toEqual(['.pmx-canvas']);
      const fresh = boardGrants(restored);
      try {
        config.sessionSecret = randomBytes(32).toString('hex');
        base = startBoxCanvasServer(restored, 0, boxGate(config, { oauthDirectory: restored }, fresh))!;
        issuer = startIssuer(restored);
        await ready();
        expect(fresh.permission('Alex', boardId)).toBeNull();
        expect((await amp.call('canvas_get_layout', { boardId, id: note })).status).toBe(401);
        expect((await amp.refresh()).status).toBe(400);
        const replacement = await connect(config.owner, 'amp-cli');
        expect((await replacement.call('canvas_get_layout', { boardId, id: note })).data.display.content).toBe(
          'Updated',
        );
        const pins = await replacement.modern('resources/read', { uri: `canvas://boards/${boardId}/pinned-context` });
        expect((await pins.json()).result.contents).toHaveLength(1);
        const download = await (await browser(config.owner))(
          `/shared/bytes?board=${boardId}&id=${upload.attachment.id}`,
        );
        expect(download.status).toBe(200);
        expect(Buffer.from(await download.arrayBuffer()).toString('base64')).toBe(cases.canvas_upload_file.base64);
      } finally {
        stopCanvasServer();
        fresh.close();
      }
    } finally {
      issuer.kill();
      await issuer.exited;
      stopCanvasServer();
      grants.close();
      writers.close();
      rmSync(directory, { force: true, recursive: true });
    }
  },
  process.env.PMX_SESSION_BROWSER_PROOF ? 150000 : 20000,
);
