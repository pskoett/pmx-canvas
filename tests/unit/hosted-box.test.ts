import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { boxGate } from '../../hosted/server.js';
import { boardGrants } from '../../hosted/grants.js';
import { boardNotes } from '../../hosted/board-notes.js';
import { writerStore } from '../../hosted/writers.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { initializeLocalWorkbench, startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';

test('owner uploads and pins; a named MCP writer reads bytes and edits; restart retains both and revocation', async () => {
  // A prior SDK test can leave a local workbench initialized without a listening server.
  stopCanvasServer();
  const directory = mkdtempSync(join(tmpdir(), 'pmx-hosted-'));
  const config = {
    origin: 'https://pmx.example',
    clientId: 'canvas',
    clientSecret: 'fixture',
    owner: 'fixture-owner',
    sessionSecret: 'fixture-secret'.repeat(4),
  };
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  let sub = 'other-owner',
    nonce = '',
    challenge = '';
  const amp = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req): Promise<Response> {
      if (new URL(req.url).pathname === '/oauth2/jwks') return Response.json({ keys: [jwk] });
      const form = await req.formData();
      expect(new Bun.CryptoHasher('sha256').update(String(form.get('code_verifier'))).digest('base64url')).toBe(
        challenge,
      );
      return Response.json({
        id_token: await new SignJWT({ nonce })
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
  const token = writers.issue('research', config.owner),
    other = writers.issue('editing', config.owner);
  const start = () => startBoxCanvasServer(directory, 0, boxGate(config, writers, grants, amp.url.origin))!;
  initializeLocalWorkbench(); // A prior SDK user may have initialized the local event projection without listening.
  let base = start(),
    cookie = '',
    viewedBoard = '',
    marker = '';
  const request = (path: string, init: RequestInit = {}) =>
    fetch(base + path, {
      ...init,
      redirect: 'manual',
      headers: {
        cookie,
        origin: config.origin,
        'x-pmx-board': viewedBoard,
        'x-pmx-workbench': '1',
        'x-pmx-workbench-token': marker,
        ...init.headers,
      },
    });
  const post = (path: string, body: unknown) =>
    request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const client = new Client({ name: 'remote-test', version: '1' });
  try {
    expect((await request('/')).status).toBe(303);
    expect((await request('/api/workbench/events', { headers: { authorization: `Bearer ${token}` } })).status).toBe(
      401,
    );
    async function login(board?: string) {
      const signin = await request(board ? `/auth/signin?board=${encodeURIComponent(board)}` : '/auth/signin');
      const params = new URL(signin.headers.get('location')!).searchParams;
      nonce = params.get('nonce')!;
      challenge = params.get('code_challenge')!;
      return request(`/auth/callback?code=fixture&state=${params.get('state')}`, {
        headers: { cookie: signin.headers.getSetCookie()[0]!.split(';')[0]! },
      });
    }
    expect((await login()).status).toBe(403);
    sub = config.owner;
    const accepted = await login();
    expect(accepted.status).toBe(303);
    cookie = accepted.headers
      .getSetCookie()
      .find((s) => s.startsWith('__Host-pmx-session='))!
      .split(';')[0]!;
    const workbench = await (await request('/')).text();
    expect(workbench).toContain('PMX Canvas');
    expect(workbench).toMatch(/<html\b[^>]* data-personal-box\b/);
    expect((await request('/api/workbench/events')).status).toBe(403);
    expect((await request('/canvas/index.js')).status).toBe(200);
    expect((await request('/api/file?path=fixture')).status).toBe(403);
    expect((await post('/api/canvas/node', { type: 'file', content: 'fixture' })).status).toBe(403);
    expect(
      (await request('/api/canvas/boards', { method: 'POST', headers: { origin: 'https://other.example' } })).status,
    ).toBe(403);
    const snapshot = await (await request('/api/workbench/poll')).json();
    marker = snapshot.events[0].payload.workbenchToken;
    const boardId = (await (await post('/api/canvas/boards', { name: 'Hosted fixture' })).json()).board.id;
    const second = (await (await post('/api/canvas/boards', { name: 'Second board' })).json()).board.id;
    sub = 'verified-guest';
    grants.set(sub, `board:${boardId}`, 'comment');
    const agent = writers.issue('guest-agent', sub);
    expect((await request(`/mcp?board=${second}`, { headers: { authorization: `Bearer ${agent}` } })).status).toBe(403);
    expect((await login(second)).status).toBe(403);
    const guest = await login(boardId);
    expect(guest.status).toBe(303);
    const ownerCookie = cookie;
    cookie = guest.headers
      .getSetCookie()
      .find((s) => s.startsWith('__Host-pmx-session='))!
      .split(';')[0]!;
    viewedBoard = boardId;
    for (const path of ['/', '/api/canvas/boards', '/api/canvas/state', '/api/workbench/poll', '/api/workbench/events'])
      expect((await request(path)).status).toBe(403);
    expect((await post('/api/canvas/node', { type: 'markdown', content: 'Not allowed' })).status).toBe(403);
    const shared = (path: string) => `/shared/${path}?board=${boardId}`;
    const guestClient = new Client({ name: 'guest-test', version: '1' });
    await guestClient.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${boardId}`), {
        requestInit: { headers: { authorization: `Bearer ${agent}` } },
      }),
    );
    expect((await guestClient.listTools()).tools.map((t) => t.name).sort()).toEqual([
      'canvas_comment',
      'canvas_get_layout',
    ]);
    expect((await request(`/?board=${boardId}`)).status).toBe(200);
    const sharedComment = { body: 'Shared feedback', requestId: crypto.randomUUID() };
    expect((await post(shared('comment'), sharedComment)).status).toBe(200);
    expect((await post(shared('comment'), sharedComment)).status).toBe(200);
    expect(JSON.stringify(await (await request(shared('snapshot'))).json())).not.toContain('Second board');
    expect((await request(`/shared/export?board=${second}`)).status).toBe(403);
    grants.set(sub, `board:${boardId}`, 'read');
    expect((await post(shared('comment'), { ...sharedComment, requestId: crypto.randomUUID() })).status).toBe(403);
    expect(await (await request(shared('export'))).text()).toContain('Shared feedback');
    const stream = (await request(shared('events'))).body!.getReader();
    expect(new TextDecoder().decode((await stream.read()).value)).toContain('Shared feedback');
    const waiting = request(`${shared('poll')}&since=stale`);
    grants.revoke(sub, `board:${boardId}`);
    expect((await waiting).status).toBe(403);
    expect((await stream.read()).done).toBe(true);
    expect((await request(`/mcp?board=${boardId}`, { headers: { authorization: `Bearer ${agent}` } })).status).toBe(
      403,
    );
    await guestClient.close();
    expect((await login(boardId)).status).toBe(403);
    expect((await request('/api/canvas/state')).status).toBe(403);
    cookie = ownerCookie;
    sub = config.owner;
    expect((await post('/api/canvas/boards/open', { id: boardId })).status).toBe(403);
    viewedBoard = boardId;
    const uploaded = await request(`/api/canvas/attachments?boardId=${boardId}&name=sample.txt`, {
      method: 'POST',
      body: 'original upload',
    });
    expect(uploaded.status).toBe(201);
    const { nodeId, attachment, import: job } = await uploaded.json();
    expect((await post('/api/canvas/context-pins', { nodeIds: [nodeId] })).ok).toBe(true);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${boardId}`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('canvas_read_attachment');
    const pinned = (await client.readResource({ uri: 'canvas://pinned-context' })).contents[0]!;
    expect('text' in pinned && pinned.text).toContain(nodeId);
    expect((await client.callTool({ name: 'canvas_read_attachment', arguments: { id: nodeId } })).isError).toBe(true);
    expect((await post(`/api/canvas/imports/${job.id}/request`, { consent: true })).ok).toBe(true);
    const read = await client.callTool({ name: 'canvas_read_attachment', arguments: { id: nodeId } });
    expect(read.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({ base64: Buffer.from('original upload').toString('base64'), size: 15, nextOffset: null }),
      },
    ]);
    const args = { expectedBoardId: boardId, title: 'Remote note', content: 'First revision' };
    viewedBoard = second;
    expect(JSON.stringify((await client.callTool({ name: 'canvas_list_imports', arguments: {} })).content)).toContain(
      job.id,
    );
    expect((await (await request('/api/canvas/boards')).json()).activeBoardId).toBe(second);
    const secondSnapshot = await (await request('/api/workbench/poll')).json();
    expect(
      (await client.callTool({ name: 'canvas_add_node', arguments: { ...args, expectedBoardId: 'null' } })).isError,
    ).toBe(true);
    expect(canvasState.visibleBoardId).toBeNull();
    expect(
      (
        await client.callTool({
          name: 'canvas_update_node',
          arguments: { expectedBoardId: boardId, id: nodeId, content: 'refused' },
        })
      ).isError,
    ).toBe(true);
    expect((await client.callTool({ name: 'canvas_add_node', arguments: args })).isError).not.toBe(true);
    expect((await (await request('/api/canvas/state')).json()).nodes).toHaveLength(0);
    const deltas = await (await request(`/api/workbench/poll?since=${secondSnapshot.seq}`)).json();
    expect(deltas.events.filter((e: { event: string }) => e.event === 'canvas-layout-update')).toHaveLength(0);
    viewedBoard = boardId;
    const writerBoardDeltas = await (await request(`/api/workbench/poll?since=${secondSnapshot.seq}`)).json();
    expect(writerBoardDeltas.snapshot).toBe(false);
    expect(
      JSON.stringify(writerBoardDeltas.events.filter((e: { event: string }) => e.event === 'canvas-layout-update')),
    ).toContain(args.content);
    const layout = await (await request('/api/canvas/state')).json();
    const note = layout.nodes.find((n: { data: { title: string } }) => n.data.title === args.title);
    expect(note.createdBy).toMatchObject({ actor: 'agent', agentId: 'research' });
    const guestCookie = guest.headers
      .getSetCookie()
      .find((s) => s.startsWith('__Host-pmx-session='))!
      .split(';')[0]!;
    grants.set('verified-guest', `board:${boardId}`, 'read');
    const asGuest = (path: string) => request(path, { headers: { cookie: guestCookie } });
    canvasState.withBoard(boardId, () =>
      canvasState.addNode({
        ...note,
        type: 'status',
        id: 'foreign-task',
        data: {
          title: 'Private linked task',
          detail: 'Private task detail',
          workItemId: 'foreign-id',
          workItemBoardId: second,
        },
      }),
    );
    const publicBoard = await (await asGuest(shared('snapshot'))).json();
    expect(publicBoard.board.nodes.find((n: { id: string }) => n.id === 'foreign-task')).toMatchObject({
      title: 'Locked board',
      content: '',
    });
    expect(JSON.stringify(publicBoard)).not.toContain('Private task detail');
    expect(await (await asGuest(shared('snapshot'))).text()).toContain('First revision');
    expect(await (await asGuest(`${shared('bytes')}&id=${attachment.id}`)).text()).toBe('original upload');
    expect(await (await asGuest(shared('brief'))).text()).not.toContain(nodeId);
    expect(
      (
        await client.callTool({
          name: 'canvas_update_node',
          arguments: { expectedBoardId: boardId, id: note.id, content: 'Second revision' },
        })
      ).isError,
    ).not.toBe(true);
    expect(await (await asGuest(`${shared('search')}&q=second%20revision`)).text()).toContain(note.id);
    expect(await (await asGuest(shared('export'))).text()).toContain('Second revision');
    const snapshotFile = join(directory, 'before-revocation.db');
    const notes = boardNotes(canvasState.databasePath!);
    try {
      const ownerLayout = await (await request('/api/canvas/state')).json();
      const comment = notes.append(boardId, 'guest', null, null, 'Please review', 'request-1');
      notes.append(boardId, config.owner, null, comment.id, 'Reviewed', 'request-2');
      expect(notes.append(boardId, 'guest', null, null, 'Please review', 'request-1')).toEqual(comment);
      expect(() => notes.append(second, 'guest', null, comment.id, 'Wrong board', 'request-3')).toThrow();
      notes.pin('guest', boardId, null, true);
      notes.pin('guest', boardId, note.id, true);
      expect(notes.pins('guest', boardId)).toEqual({ boardPinned: true, nodeIds: [note.id] });
      expect(notes.pins('other-guest', boardId)).toEqual({ boardPinned: false, nodeIds: [] });
      const staleCard = ownerLayout.nodes.find((n: { id: string }) => n.id === note.id);
      const saved = await post('/api/canvas/update', {
        expectedBoardId: boardId,
        updates: [{ id: note.id, position: { x: staleCard.position.x + 20, y: 90 } }],
      });
      expect(await saved.json()).toMatchObject({ ok: true, applied: 1, skipped: 0 });
    } finally {
      notes.close();
    }
    canvasState.backupDatabaseTo(snapshotFile);
    const copiedNotes = boardNotes(snapshotFile);
    try {
      expect(copiedNotes.comments(boardId).map(({ body }) => body)).toEqual([
        'Shared feedback',
        'Please review',
        'Reviewed',
      ]);
      expect(copiedNotes.pins('guest', boardId).boardPinned).toBe(true);
    } finally {
      copiedNotes.close();
    }
    writers.revoke('research');
    await expect(client.listTools()).rejects.toThrow();
    stopCanvasServer();
    base = start();
    const resumed = await (await request(`/api/workbench/poll?session=${snapshot.sessionId}&since=0`)).json();
    expect(resumed.snapshot).toBe(true);
    expect(JSON.stringify(resumed.events)).toContain('Second revision');
    expect(await (await request(`/api/canvas/attachments/${attachment.id}/bytes`)).text()).toBe('original upload');
    expect((await request('/mcp', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await request('/mcp', { headers: { authorization: `Bearer ${other}` } })).status).toBe(400);
    expect((await request(`/api/canvas/node/${nodeId}`, { method: 'DELETE' })).ok).toBe(true);
    expect((await asGuest(`${shared('bytes')}&id=${attachment.id}`)).status).toBe(404);
    stopCanvasServer();
    const restored = join(directory, 'restored');
    mkdirSync(join(restored, '.pmx-canvas'), { recursive: true });
    copyFileSync(snapshotFile, join(restored, '.pmx-canvas', 'canvas.db'));
    const fresh = writerStore(restored);
    const freshGrants = boardGrants(restored);
    try {
      base = startBoxCanvasServer(restored, 0, boxGate(config, fresh, freshGrants, amp.url.origin))!;
      expect((await (await request('/api/canvas/boards')).json()).activeBoardId).toBe(boardId);
      expect(JSON.stringify(await (await request('/api/canvas/state')).json())).toContain('Second revision');
      expect(await (await request(`/api/canvas/attachments/${attachment.id}/bytes`)).text()).toBe('original upload');
      expect((await request('/mcp', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
      const replacement = new Client({ name: 'replacement', version: '1' });
      try {
        await replacement.connect(
          new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${boardId}`), {
            requestInit: { headers: { authorization: `Bearer ${fresh.issue('research', config.owner)}` } },
          }),
        );
        expect(JSON.stringify(await replacement.readResource({ uri: 'canvas://pinned-context' }))).toContain(nodeId);
      } finally {
        await replacement.close();
      }
    } finally {
      stopCanvasServer();
      fresh.close();
      freshGrants.close();
    }
  } finally {
    await client.close();
    stopCanvasServer();
    writers.close();
    grants.close();
    await amp.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('operator grants combine exact board and canvas scopes without widening a revoked or replaced grant', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-grants-'));
  const grants = boardGrants(directory);
  const cli = (...args: string[]) =>
    Bun.spawnSync(['bun', 'hosted/grants.ts', ...args], {
      env: { ...process.env, AMP_DEPLOYMENT_DATA_DIRECTORY: directory },
    });
  try {
    for (let i = 0; i < 2; i++) expect(cli('grant', 'alice', 'board:A', 'comment').exitCode).toBe(0);
    expect(grants.list()).toEqual([{ subject: 'alice', scope: 'board:A', level: 'comment' }]);
    expect(grants.permission('alice', 'B')).toBeNull();
    grants.set('alice', 'canvas', 'read');
    expect(grants.permission('alice', 'A')).toBe('comment');
    expect(grants.permission('alice', 'new-board')).toBe('read');
    grants.set('alice', 'board:A', 'read');
    grants.set('alice', 'canvas', 'comment');
    expect(grants.permission('alice', 'A')).toBe('comment');
    expect(grants.permission('bob', 'A')).toBeNull();
    expect(cli('grant', 'alice', 'canvas', 'edit').exitCode).not.toBe(0);
    expect(cli('revoke', 'alice', 'canvas').exitCode).toBe(0);
    expect(grants.permission('alice', 'A')).toBe('read');
    expect(grants.permission('alice', 'new-board')).toBeNull();
    expect(cli('check', 'alice', 'board:A').stdout.toString().trim()).toBe('read');
  } finally {
    grants.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
