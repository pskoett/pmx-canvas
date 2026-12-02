import { test, expect } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptJWT } from 'jose';
import { boxGate } from '../server.js';
import { writerStore } from '../writers.js';
import { boardGrants } from '../grants.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { initializeLocalWorkbench, startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';
import { browserProof } from './browser-proof.js';

test(
  'personal clients use granted boards directly and receive only their own private handoffs',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pmx-oauth-board-')),
      origin = 'https://canvas.example',
      config = {
        origin,
        owner: 'Rae',
        clientId: 'fixture',
        clientSecret: 'test',
        sessionSecret: randomBytes(32).toString('hex'),
      };
    const grants = boardGrants(directory),
      writers = writerStore(directory);
    initializeLocalWorkbench();
    const base = startBoxCanvasServer(directory, 0, boxGate(config, writers, grants, undefined, directory))!;
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, 'issuer.mjs')],
      target: 'node',
      outdir: directory,
      naming: 'issuer.mjs',
    });
    expect(built.success).toBe(true);
    const issuer = Bun.spawn([Bun.which('node')!, join(directory, 'issuer.mjs')], {
      env: {
        AMP_DEPLOYMENT_URL: origin,
        AMP_DEPLOYMENT_DATA_DIRECTORY: directory,
        PMX_OAUTH_RUNTIME: 'boards',
        APP_SESSION_SECRET: config.sessionSecret,
        PMX_OWNER_ID: config.owner,
        AMP_OAUTH_CLIENT_ID: config.clientId,
      },
      stderr: 'inherit',
    });
    const send = (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: 'manual', ...init });
    async function browser(sub: string) {
      const cookie =
        '__Host-pmx-session=' +
        (await new EncryptJWT({ sub })
          .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
          .setAudience('__Host-pmx-session')
          .setIssuer(origin)
          .setExpirationTime('1h')
          .encrypt(createHash('sha256').update(config.sessionSecret).digest()));
      return (path: string, body?: object) =>
        send(path, {
          method: body ? 'POST' : 'GET',
          headers: { cookie, origin, 'content-type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
    }
    async function connect(sub: string, client: string) {
      const who = await browser(sub),
        probe = await who('/access?format=json');
      expect(probe.ok).toBe(true);
      const verifier = randomBytes(32).toString('base64url'),
        redirect =
          client === 'claude-code' ? 'http://localhost:19876/callback' : 'http://localhost:8976/oauth/callback',
        resource = origin + '/mcp';
      const cookie = await new EncryptJWT({ sub })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience('__Host-pmx-session')
        .setIssuer(origin)
        .setExpirationTime('1h')
        .encrypt(createHash('sha256').update(config.sessionSecret).digest());
      const jar = new Map([['__Host-pmx-session', cookie]]);
      let code = '',
        path =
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
        const r = await send(path, {
          method: path.startsWith('/oauth/interaction/') ? 'POST' : 'GET',
          headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), origin },
        });
        for (const c of r.headers.getSetCookie()) {
          const [k, v] = c.split(';')[0]!.split('=');
          jar.set(k!, v!);
        }
        const loc = r.headers.get('location');
        if (!loc) throw new Error(`Expected OAuth redirect, got ${r.status} at ${path.split('/')[1]}`);
        const next = new URL(loc, origin);
        if (next.origin !== origin) {
          code = next.searchParams.get('code') ?? '';
          break;
        }
        path = next.pathname + next.search;
      }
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
      return {
        call: async (name: string, args: object) => {
          const res = await send('/mcp', {
            method: 'POST',
            headers: {
              authorization: `Bearer ${tokens.access_token}`,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
          });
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
      for (let i = 0; i < 100 && !(await Bun.file(join(directory, 'oauth-pilot.sock')).exists()); i++)
        await Bun.sleep(20);
      const a = canvasState.createBoard('Research')!.id,
        b = canvasState.createBoard('Private')!.id;
      grants.set('Alex', `board:${a}`, 'edit');
      grants.set('Alex', `board:${b}`, 'edit');
      const owner = await browser(config.owner),
        alex = await browser('Alex'),
        amp = await connect(config.owner, 'amp-cli'),
        claude = await connect('Alex', 'claude-code'),
        connectionId = (await (await alex('/access?format=json')).json()).connections[0].id,
        otherClaude = await connect('Alex', 'claude-code');
      if (process.env.PMX_SESSION_BROWSER_PROOF) {
        grants.set('Robin', `board:${a}`, 'read');
        grants.toggleAgents('Robin', false, grants.policy('Robin').version, config.owner);
        canvasState.withBoard(a, () =>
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
          board: a,
          secret: config.sessionSecret,
          owner: config.owner,
          connectionId,
          card: 'field-notes',
          out: process.env.PMX_SESSION_BROWSER_PROOF,
          call: claude.call,
          connectViewer: () => connect('Robin', 'claude-code'),
          allowViewer: async () => {
            const request = grants.requests('Robin').find((r) => r.status === 'pending' && r.board === a)!;
            expect(
              (await owner('/owner/access', { action: 'approveRequest', id: request.id, level: '', agents: 'yes' }))
                .status,
            ).toBe(200);
          },
          revoke: () => grants.revoke('Robin', `board:${a}`),
        });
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
      expect(direct).toMatchObject({ mine: true, activity: 'read' });
      expect((await claude.call('canvas_get_layout', { boardId: b })).data.id).toBe(b);
      expect((await (await alex('/agent/sessions?board=' + b)).json()).sessions).toHaveLength(1);
      grants.revoke('Alex', `board:${b}`);
      expect((await claude.call('canvas_get_layout', { boardId: b })).data).toBeFalsy();
      expect((await claude.call('canvas_list_boards', {})).data.map((v: { id: string }) => v.id)).toEqual([a]);
      // Keep a second grant so revoking A below tests its epoch, not last-grant token invalidation.
      grants.set('Alex', `board:${b}`, 'read');
      const body = {
        boardId: a,
        instruction: 'Private task text',
        selectedNodeIds: [],
        requestId: crypto.randomUUID(),
        provider: 'Claude Code',
        connectionId,
      };
      const started = await alex('/agent/sessions', body);
      expect(started.status).toBe(201);
      const { sessionId, handoff } = await started.json();
      expect(handoff.prompt).not.toContain(body.instruction);
      expect((await (await alex('/agent/sessions', body)).json()).sessionId).toBe(sessionId);
      expect((await amp.call('canvas_session', { sessionId, action: 'join' })).status).toBe(403);
      expect((await otherClaude.call('canvas_session', { sessionId, action: 'join' })).status).toBe(403);
      expect((await claude.call('canvas_session', { sessionId, action: 'join' })).data.instruction).toBe(
        body.instruction,
      );
      const layout = await claude.call('canvas_get_layout', { sessionId });
      expect(layout.data.id).toBe(a);
      expect(layout.text).not.toContain(b);
      expect(
        (await owner(`/agent/sessions/${sessionId}/steer`, { message: 'no', requestId: crypto.randomUUID() })).status,
      ).toBe(403);
      const peek = await (await owner('/agent/sessions?board=' + a)).json();
      expect(peek.sessions[0].activity).toBe('read');
      expect(JSON.stringify(peek)).not.toContain(body.instruction);
      const steer = await (
        await alex(`/agent/sessions/${sessionId}/steer`, { message: 'Read the brief', requestId: crypto.randomUUID() })
      ).json();
      expect((await claude.call('canvas_steering', { sessionId, action: 'claim' })).data[0].id).toBe(steer.messageId);
      expect(
        (await claude.call('canvas_steering', { sessionId, action: 'mark', id: steer.messageId })).data.acknowledged,
      ).toBe(true);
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
      expect(afterComment.steering).toEqual({ queued: 0, received: 1 });
      grants.set('Alex', `board:${a}`, 'read');
      expect((await claude.call('canvas_comment', comment)).status).toBe(403);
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
      const model = await (await alex('/access?format=json&board=' + a)).json();
      expect(model.mcp.auth).toBe('oauth');
      expect(model.connections.length).toBe(2);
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
      expect((await claude.refresh()).status).toBe(400);
      expect((await otherClaude.refresh()).status).toBe(200);
      const p = grants.policy(config.owner);
      expect(
        (await owner('/owner/access', { action: 'toggleAgents', subject: config.owner, version: p.version })).status,
      ).toBe(200);
      expect((await amp.call('canvas_session', { sessionId, action: 'join' })).status).toBe(401);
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
