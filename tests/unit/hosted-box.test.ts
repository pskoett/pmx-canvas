import { expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import fs, { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptJWT, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { boardSessions } from '../../hosted/board-sessions.js';
import { sharedBoard } from '../../hosted/shared-board.js';
import { sessionMcp } from '../../hosted/session-mcp.js';
import { boxGate } from '../../hosted/server.js';
import { boardGrants } from '../../hosted/grants.js';
import { boardNotes } from '../../hosted/board-notes.js';
import { writerStore } from '../../hosted/writers.js';
import { createBoardInDB, openCanvasDb } from '../../src/server/canvas-db.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { humanPresence } from '../../src/server/human-presence.js';
import { initializeLocalWorkbench, startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';

const noUploads = () => {
  throw new Error('No upload link expected.');
};

test('hosted health warns before exhaustion and requires a committed write after SQLITE_FULL', async () => {
  stopCanvasServer();
  const root = mkdtempSync(join(tmpdir(), 'pmx-storage-'));
  const writers = writerStore(root),
    grants = boardGrants(root);
  try {
    const base = startBoxCanvasServer(root, 0, boxGate(null, writers, grants), '127.0.0.1')!;
    const health = () => fetch(`${base}/health`);
    const db = canvasState['_db']!; // max_page_count is connection-local.
    const stats = fs.statfsSync(db.filename);
    const probe = spyOn(fs, 'statfsSync');
    try {
      probe.mockReturnValue({ ...stats, bsize: 4096, bavail: 262144 });
      expect(await (await health()).json()).toEqual({ ok: true, configured: false, warning: 'low-disk-space' });
      expect(probe).toHaveBeenCalledWith(db.filename);
      probe.mockReturnValue({ ...stats, bavail: 0 });
      expect((await health()).status).toBe(503);
      probe.mockImplementationOnce(() => {
        throw Error('private volume path');
      });
      const unavailable = await health();
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toEqual({ ok: false, configured: false, warning: 'storage-unavailable' });
      probe.mockReturnValue({ ...stats, bsize: 4096, bavail: 262145 });
      expect(await (await health()).json()).toEqual({ ok: true, configured: false });
    } finally {
      probe.mockRestore();
    }
    const board = canvasState.createBoard('Disposable')!.id;
    const write = (id: string, content: string) =>
      canvasState.withBoard(board, () =>
        canvasState.withBoardWriter('owner', null, () =>
          canvasState.commitEdit(id, 'node.add', content, () => {
            canvasState.addNode({
              id,
              type: 'markdown',
              data: { content },
              position: { x: 0, y: 0 },
              size: { width: 320, height: 180 },
              zIndex: 0,
              collapsed: false,
              pinned: false,
            });
            return { id };
          }),
        ),
      );
    write('saved', 'first');
    const content = 'x'.repeat(256_000);
    db.exec(`PRAGMA max_page_count=${db.query('PRAGMA page_count').values()[0][0]}`);
    expect(() => write('retry', content)).toThrow(/full/);
    expect(db.query("SELECT 1 FROM board_changes WHERE request_id='retry'").get()).toBeNull();
    expect(canvasState.withBoard(board, () => canvasState.getNode('retry'))).toBeUndefined();
    expect(canvasState.persistenceHealth.lastError?.message).toContain('full');
    const degraded = await health();
    expect(degraded.status).toBe(503);
    expect(await degraded.json()).toMatchObject({ ok: false, persistence: 'degraded' });
    db.exec('PRAGMA max_page_count=1000000');
    write('saved', 'first');
    expect((await health()).status).toBe(503);
    write('retry', content);
    write('retry', content);
    expect(db.query("SELECT count(*) FROM board_changes WHERE request_id='retry'").values()).toEqual([[1]]);
    expect((await health()).status).toBe(200);
    expect(() => write('retry', 'different')).toThrow(/different input/);
    expect((await health()).status).toBe(200);
    stopCanvasServer();
    startBoxCanvasServer(root, 0, boxGate(null, writers, grants), '127.0.0.1');
    expect(
      canvasState
        .readBoard(board)
        ?.layout.nodes.map((node) => node.id)
        .sort(),
    ).toEqual(['retry', 'saved']);
  } finally {
    stopCanvasServer();
    writers.close();
    grants.close();
    rmSync(root, { recursive: true, force: true });
  }
});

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
      expect(new URL(req.url).pathname).toBe('/oauth2/token');
      expect(form.get('resource')).toBe('https://ampcode.com/api/v2');
      expect(form.get('client_secret')).toBe(config.clientSecret);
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
    const issue = { action: 'issue', name: 'owner-console', sponsor: config.owner };
    expect((await request('/owner/access')).status).toBe(401);
    expect((await post('/owner/access', issue)).status).toBe(401);
    expect((await request('/owner/access', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await request('/api/workbench/events', { headers: { authorization: `Bearer ${token}` } })).status).toBe(
      401,
    );
    async function login(board?: string) {
      const signin = await request(board ? `/auth/signin?board=${encodeURIComponent(board)}` : '/auth/signin');
      const authorize = new URL(signin.headers.get('location')!);
      expect(authorize.pathname).toBe('/oauth2/authorize');
      const params = authorize.searchParams;
      expect(params.get('resource')).toBe('https://ampcode.com/api/v2');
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
    expect((await request('/owner/access', { headers: { authorization: `Bearer ${token}` } })).status).toBe(403);
    const shell = await request('/');
    expect(shell.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const workbench = await shell.text();
    for (const origin of [undefined, 'https://elsewhere.example', 'null']) {
      const refused = await fetch(`${base}/owner/access`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
        body: JSON.stringify(issue),
      });
      expect(refused.status).toBe(403);
    }
    expect((await post('/owner/access', issue)).status).toBe(400);
    const secret = writers.issue(issue.name, issue.sponsor);
    expect((await request('/owner/access')).headers.get('location')).toBe('/?settings=access');
    const access = await (await request('/owner/access?format=json')).text();
    expect(access).toContain('owner-console');
    expect(
      access.includes(secret) || access.includes(new Bun.CryptoHasher('sha256').update(secret).digest('hex')),
    ).toBe(false);
    const revoke = {
      action: 'revokeToken',
      name: issue.name,
      version: writers.list().find((w) => w.name === issue.name)!.version,
    };
    expect((await post('/owner/access', revoke)).status).toBe(200);
    const replacement = writers.issue(issue.name, issue.sponsor);
    expect((await post('/owner/access', revoke)).status).toBe(409);
    expect(writers.identify(`Bearer ${replacement}`)?.name).toBe(issue.name);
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
    const createBoard = (name: string, key = crypto.randomUUID()) =>
      request('/api/canvas/boards', {
        method: 'POST',
        headers: { 'idempotency-key': key },
        body: JSON.stringify({ name }),
      });
    const boardKey = crypto.randomUUID();
    const boardId = (await (await createBoard('Hosted fixture', boardKey)).json()).board.id;
    expect((await (await createBoard('Hosted fixture', boardKey)).json()).board.id).toBe(boardId);
    const second = (await (await createBoard('Second board')).json()).board.id;
    expect((await post(`/api/canvas/boards/${second}/pin`, {})).status).toBe(200);
    expect(canvasState.listBoards().find((b) => b.id === second)?.pin?.pinnedBy.actor).toBe('human');
    expect((await post(`/api/canvas/boards/${second}/unpin`, {})).status).toBe(200);
    const preset = { id: 'audit-preset', name: 'Audit', vocabulary: [] };
    expect((await post('/api/canvas/knowledge/relation-preset', { preset })).status).toBe(200);
    expect((await request(`/api/canvas/knowledge/relation-preset/${preset.id}`, { method: 'DELETE' })).status).toBe(
      200,
    );
    sub = 'verified-guest';
    grants.set(sub, `board:${boardId}`, 'comment', null, true);
    const agent = writers.issue('guest-agent', sub, grants.policy(sub).version);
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
    grants.set(sub, `board:${boardId}`, 'edit');
    const editorShell = await request(`/?board=${boardId}`);
    expect(editorShell.status).toBe(200);
    expect(await editorShell.text()).not.toContain('data-box-owner');
    expect((await post(`/api/canvas/boards/${second}/pin`, {})).status).toBe(403);
    // Settings hides these from editors because the workspace belongs to the owner.
    expect((await post('/api/canvas/theme', { theme: 'daylight' })).status).toBe(403);
    expect((await post('/api/canvas/settings', { agentSessions: true })).status).toBe(403);
    expect((await request(`/api/canvas/boards/${boardId}`, { method: 'DELETE' })).status).toBe(403);
    expect((await post('/api/canvas/boards/from', { sourceBoardId: boardId, name: 'Copy' })).status).toBe(403);
    expect((await post('/api/canvas/knowledge/relation-preset', { preset })).status).toBe(403);
    expect((await request(`/owner/access?board=${boardId}`)).status).toBe(403);
    expect((await post('/owner/access', issue)).status).toBe(403);
    grants.set(sub, `board:${boardId}`, 'comment');
    expect((await request('/')).headers.get('location')).toBe('/access');
    for (const path of ['/api/canvas/boards', '/api/canvas/state', '/api/workbench/poll']) {
      const res = await request(path);
      expect(res.status).toBe(200);
      const data = await res.text();
      expect(data).not.toContain('Second board');
      expect(data).not.toContain('workbenchToken');
    }
    for (const path of [
      '/api/workbench/state',
      '/api/workbench/events',
      '/api/canvas/imports',
      '/api/canvas/snapshots',
    ])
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
      'canvas_board_image',
      'canvas_comment',
      'canvas_edit_board',
      'canvas_get_layout',
      'canvas_help',
      'canvas_import_unavailable',
      'canvas_list_imports',
      'canvas_read_attachment',
      'canvas_steering',
      'canvas_submit_import',
      'canvas_upload_file',
    ]);
    expect((await request(`/?board=${boardId}`)).status).toBe(200);
    const checkpoint = (await (await request(shared('poll'))).json()).tag;
    expect(checkpoint.split(':')[0]).toBe('0');
    expect(await (await request(shared('history'))).json()).toEqual([]);
    const sharedComment = { body: 'Shared feedback', requestId: crypto.randomUUID() };
    expect((await post(shared('comment'), sharedComment)).status).toBe(200);
    expect((await post(shared('comment'), sharedComment)).status).toBe(200);
    expect(JSON.stringify(await (await request(shared('snapshot'))).json())).not.toContain('Second board');
    const replay = await (await request(`${shared('poll')}&since=${checkpoint}`)).json();
    const commentSeq = Number(checkpoint.split(':')[0]) + 1;
    expect(replay).toMatchObject({ changes: [commentSeq], snapshot: false });
    const reconnected = (
      await request(shared('events'), { headers: { 'Last-Event-ID': checkpoint } })
    ).body!.getReader();
    const frame = new TextDecoder().decode((await reconnected.read()).value);
    expect(frame).toContain(`event: change\ndata: ${commentSeq}\n\nid: ${replay.tag}\nevent: snapshot`);
    expect(frame).not.toContain('Second board');
    await reconnected.cancel();
    expect((await request(`/shared/export?board=${second}`)).status).toBe(403);
    grants.set(sub, `board:${boardId}`, 'read');
    expect(await (await request(`${shared('poll')}&since=${replay.tag}`)).json()).toMatchObject({
      snapshot: true,
      changes: [],
      data: { permission: 'read' },
    });
    expect((await post(shared('comment'), { ...sharedComment, requestId: crypto.randomUUID() })).status).toBe(403);
    expect(await (await request(shared('export'))).text()).toContain('Shared feedback');
    const stream = (await request(shared('events'))).body!.getReader();
    expect(new TextDecoder().decode((await stream.read()).value)).toContain('Shared feedback');
    grants.set(sub, 'canvas', 'read');
    grants.revoke(sub, `board:${boardId}`);
    expect(await (await request(shared('history'))).json()).toMatchObject([{ seq: 1, operation: 'comment.add' }]);
    expect((await stream.read()).done).toBe(false);
    const manage = (body: unknown) =>
      request('/owner/access', {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await manage({ action: 'revokeGrant', subject: sub, scope: 'canvas', previous: 'read' })).status).toBe(200);
    expect(
      (await manage({ action: 'grant', subject: sub, scope: 'canvas', previous: 'read', level: 'edit' })).status,
    ).toBe(409);
    expect(grants.permission(sub, boardId)).toBeNull();
    expect((await manage({ action: 'grant', subject: sub, scope: `board:${boardId}`, level: 'comment' })).status).toBe(
      200,
    );
    expect((await stream.read()).done).toBe(true);
    expect(await (await request(shared('history'))).json()).toEqual([]);
    expect((await post(shared('comment'), sharedComment)).status).toBe(409);
    expect(await (await request(`${shared('poll')}&since=${checkpoint}`)).json()).toMatchObject({
      snapshot: true,
      changes: [],
    });
    const waiting = request(`${shared('poll')}&since=stale`);
    grants.revoke(sub, `board:${boardId}`);
    expect((await waiting).status).toBe(403);
    expect((await request(`/mcp?board=${boardId}`, { headers: { authorization: `Bearer ${agent}` } })).status).toBe(
      401,
    );
    await guestClient.close();
    expect((await login(boardId)).status).toBe(403);
    expect((await request('/api/canvas/state')).status).toBe(403);
    cookie = ownerCookie;
    sub = config.owner;
    expect((await post('/api/canvas/boards/open', { id: boardId })).status).toBe(403);
    viewedBoard = boardId;
    const upload = () =>
      request(`/api/canvas/attachments?boardId=${boardId}&name=sample.txt`, {
        method: 'POST',
        headers: { 'Idempotency-Key': uploadId },
        body: 'original upload',
      });
    const uploadId = crypto.randomUUID();
    const beforeUpload = (await (await request('/api/workbench/poll')).json()).seq;
    const storage = new Database(canvasState.databasePath!);
    try {
      storage.exec(
        `CREATE TRIGGER fail_upload BEFORE INSERT ON board_changes WHEN NEW.operation='attachment.add' BEGIN SELECT RAISE(ABORT,'injected upload failure'); END`,
      );
      expect((await upload()).status).toBe(500);
      for (const table of ['attachment_bytes', 'attachments', 'document_imports', 'nodes'])
        expect(storage.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      expect(canvasState.withBoard(boardId, () => canvasState.getLayout().nodes)).toHaveLength(0);
      storage.exec('DROP TRIGGER fail_upload');
    } finally {
      storage.close(true);
    }
    const uploaded = await upload();
    expect(uploaded.status).toBe(201);
    const { nodeId, attachment, import: job } = await uploaded.json();
    expect(await (await upload()).json()).toMatchObject({ nodeId, attachment, import: job });
    const afterUpload = await (await request(`/api/workbench/poll?since=${beforeUpload}`)).json();
    expect(afterUpload.snapshot).toBe(false);
    expect(afterUpload.events.filter((e: { event: string }) => e.event === 'canvas-layout-update')).toMatchObject([
      { payload: { boardId, layout: { nodes: [{ id: nodeId }] } } },
    ]);
    const pin = {
      nodeIds: [nodeId],
      requestId: crypto.randomUUID(),
      expectedBoardRevision: (await (await request(shared('snapshot'))).json()).board.revision,
    };
    expect((await post('/api/canvas/context-pins', pin)).ok).toBe(true);
    expect((await post('/api/canvas/context-pins', pin)).ok).toBe(true);
    // The owner's context set lives in board storage, unlike a guest's personal pins.
    expect((await (await request(shared('snapshot'))).json()).board.revision).toBeGreaterThan(
      pin.expectedBoardRevision,
    );
    expect(
      (await post('/api/canvas/context-pins', { ...pin, nodeIds: [], requestId: crypto.randomUUID() })).status,
    ).toBe(409);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${boardId}`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('canvas_read_attachment');
    for (const { inputSchema } of tools) {
      expect(inputSchema.properties).not.toHaveProperty('sessionId'); // Named writers have no OAuth handoffs.
      if (inputSchema.properties?.requestId)
        expect(inputSchema.properties.requestId).toMatchObject({
          format: 'uuid',
          description: expect.stringContaining('UUID'),
        });
    }
    const pinned = (await client.readResource({ uri: 'canvas://pinned-context' })).contents[0]!;
    expect('text' in pinned && pinned.text).toContain(nodeId);
    expect(JSON.stringify((await client.readResource({ uri: 'canvas://history' })).contents)).toContain(
      'attachment.add',
    );
    expect((await client.callTool({ name: 'canvas_read_attachment', arguments: { id: nodeId } })).isError).toBe(true);
    const requestImport = {
      consent: true,
      requestedBy: 'other-editor',
      requestId: crypto.randomUUID(),
      expectedStatus: 'attached',
    };
    const importUrl = `/api/canvas/imports/${job.id}/request`;
    expect((await post(importUrl, { ...requestImport, expectedStatus: 'requested' })).status).toBe(409);
    const consentReceipt = await post(importUrl, requestImport);
    expect(consentReceipt.ok).toBe(true);
    expect(await (await post(importUrl, requestImport)).json()).toEqual(await consentReceipt.json());
    const read = await client.callTool({ name: 'canvas_read_attachment', arguments: { id: nodeId } });
    expect(read.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({ base64: Buffer.from('original upload').toString('base64'), size: 15, nextOffset: null }),
      },
    ]);
    const args = {
      expectedBoardId: boardId,
      title: 'Remote note',
      content: 'First revision',
      requestId: crypto.randomUUID(),
    };
    viewedBoard = second;
    expect(JSON.stringify((await client.callTool({ name: 'canvas_list_imports', arguments: {} })).content)).toContain(
      job.id,
    );
    // Same board, file and bearer token. Changing only the requesting human must close the byte path.
    const otherJob = canvasState.withBoard(boardId, () => {
      canvasState.updateDocumentImport(job.id, 'cancelled');
      const next = canvasState.createDocumentImport(attachment.id, { x: 0, y: 0 })!;
      return canvasState.withBoardWriter('other-editor', null, () => canvasState.requestDocumentImport(next.id))!;
    });
    expect((await client.callTool({ name: 'canvas_list_imports', arguments: {} })).content).toEqual([
      { type: 'text', text: '[]' },
    ]);
    expect((await client.callTool({ name: 'canvas_read_attachment', arguments: { id: nodeId } })).isError).toBe(true);
    expect(
      (
        await client.callTool({
          name: 'canvas_import_unavailable',
          arguments: { id: otherJob.id, reason: 'No access', requestId: crypto.randomUUID() },
        })
      ).isError,
    ).toBe(true);
    expect(canvasState.getDocumentImport(otherJob.id)?.status).toBe('requested');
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
    const inspector = new Database(canvasState.databasePath!);
    try {
      inspector.exec(`CREATE TRIGGER reject_receipt BEFORE INSERT ON board_changes
        BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`);
      expect((await client.callTool({ name: 'canvas_add_node', arguments: args })).isError).toBe(true);
      expect((await request('/health')).status).toBe(503);
      expect(
        canvasState.withBoard(boardId, () => canvasState.getLayout().nodes.some((n) => n.data.title === args.title)),
      ).toBe(false);
      expect(
        inspector
          .query("SELECT 1 FROM nodes WHERE board_id = ? AND json_extract(data, '$.title') = ?")
          .get(boardId, args.title),
      ).toBeNull();
      inspector.exec('DROP TRIGGER reject_receipt');
      const first = await client.callTool({ name: 'canvas_add_node', arguments: args });
      expect(first.isError).not.toBe(true);
      expect(JSON.parse(mcpText(first.content)).afterRevision).toBe(
        canvasState.readBoard(boardId)!.state.storageVersion,
      );
      expect((await request('/health')).status).toBe(200);
      const retry = await client.callTool({ name: 'canvas_add_node', arguments: args });
      expect(retry.content).toEqual(first.content);
      expect(
        (await client.callTool({ name: 'canvas_add_node', arguments: { ...args, content: 'Different input' } }))
          .isError,
      ).toBe(true);
      expect(
        inspector
          .query('SELECT subject, agent FROM board_changes WHERE board_id=? AND request_id=?')
          .all(boardId, args.requestId),
      ).toEqual([{ subject: config.owner, agent: 'research' }]);
    } finally {
      inspector.close(true);
    }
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
    grants.set('verified-guest', `board:${boardId}`, 'read', null, true);
    expect((await request('/mcp', { headers: { authorization: `Bearer ${agent}` } })).status).toBe(401);
    const asGuest = (path: string) => request(path, { headers: { cookie: guestCookie } });
    const beforeEdits = (await (await asGuest(shared('poll'))).json()).tag;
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
    canvasState.withBoard(boardId, () => {
      canvasState.addNode({
        ...note,
        type: 'status',
        id: 'step-probe',
        data: { workState: 'todo', axStep: { workItemId: 'step' } },
      });
      canvasState.addNode({
        ...note,
        type: 'status',
        id: 'task-probe',
        data: { workState: 'todo', workItemId: 'task', workItemBoardId: boardId },
      });
    });
    const projected = sharedBoard('verified-guest', config.owner, grants, boardId).snapshot().board.nodes;
    expect(projected.find((n) => n.id === 'step-probe')?.display).not.toHaveProperty('workState');
    expect(projected.find((n) => n.id === 'task-probe')?.display).toMatchObject({
      workItemId: 'task',
      workItemBoardId: boardId,
    });
    canvasState.withBoard(boardId, () => {
      canvasState.removeNode('step-probe');
      canvasState.removeNode('task-probe');
    });
    expect(await (await asGuest(shared('snapshot'))).text()).toContain('First revision');
    expect(await (await asGuest(`${shared('bytes')}&id=${attachment.id}`)).text()).toBe('original upload');
    expect(await (await asGuest(shared('brief'))).text()).not.toContain(nodeId);
    const pageAccount = async (session: string) => {
      const html = await (await request(`/?board=${boardId}`, { headers: { cookie: session } })).text();
      const stamp = html.match(/data-workbench-account="([^"]+)"/)?.[1];
      if (!stamp) throw Error('Missing account stamp');
      return stamp;
    };
    const guestAccount = await pageAccount(guestCookie);
    const guestPins = (mode: string, nodeIds: string[], account = guestAccount) =>
      request('/api/canvas/context-pins', {
        method: 'POST',
        headers: { cookie: guestCookie, 'content-type': 'application/json', 'x-pmx-account': account },
        body: JSON.stringify({ expectedBoardId: boardId, mode, nodeIds }),
      });
    // A queued write from the owner's page now carries the guest's cookie.
    expect((await guestPins('set', [note.id], await pageAccount(cookie))).status).toBe(409);
    const staleAccess = await request('/access', {
      method: 'POST',
      headers: { cookie: guestCookie, 'content-type': 'application/json', 'x-pmx-account': await pageAccount(cookie) },
      body: JSON.stringify({ action: 'request', board: boardId, level: '', agents: 'yes' }),
    });
    expect(staleAccess.status).toBe(409);
    expect(await staleAccess.json()).toEqual({ error: 'Account changed. Reload before saving.' });
    expect((await guestPins('set', [note.id])).ok).toBe(true);
    expect((await guestPins('remove', [note.id])).ok).toBe(true);
    expect((await guestPins('add', [nodeId])).ok).toBe(true);
    expect((await guestPins('add', [note.id])).ok).toBe(true);
    // Persist the fixture addition first: SQLite can return a different card order than the dirty board.
    canvasState.flushToDisk();
    const guestPoll = async (since?: string) =>
      (await asGuest(`/api/workbench/poll${since ? `?since=${since}` : ''}`)).json();
    const guestLayout = (reply: Awaited<ReturnType<typeof guestPoll>>) =>
      reply.events.find((e: { event: string }) => e.event === 'canvas-layout-update')?.payload.layout;
    const initial = await guestPoll();
    expect(initial.events).toContainEqual({
      event: 'context-pins-changed',
      payload: { boardId, boardPinned: false, nodeIds: [nodeId, note.id] },
    });
    expect((await guestPins('set', [])).ok).toBe(true);
    const cleared = await guestPoll(initial.seq);
    expect(cleared.events).toContainEqual({
      event: 'context-pins-changed',
      payload: { boardId, boardPinned: false, nodeIds: [] },
    });
    const pending = guestPoll(cleared.seq);
    expect(
      (
        await client.callTool({
          name: 'canvas_update_node',
          arguments: {
            expectedBoardId: boardId,
            id: note.id,
            content: 'Second revision',
            requestId: crypto.randomUUID(),
            expectedContentRevision: note.contentRevision,
          },
        })
      ).isError,
    ).not.toBe(true);
    const updated = await pending;
    expect(guestLayout(updated)).toBeUndefined();
    const delta = updated.events.find((e: { event: string }) => e.event === 'canvas-node-update').payload.node;
    expect(delta).toMatchObject({ id: note.id, data: { content: 'Second revision' } });
    expect(JSON.stringify(updated)).not.toContain('Private task detail');
    const prior = guestLayout(cleared);
    expect({ ...prior, nodes: prior.nodes.map((n: { id: string }) => (n.id === note.id ? delta : n)) }).toEqual(
      guestLayout(await guestPoll()),
    );
    expect(await (await asGuest(`${shared('search')}&q=second%20revision`)).text()).toContain(note.id);
    const stale = await post(shared('edit'), {
      action: 'text',
      id: note.id,
      content: 'Overwrite',
      expectedContentRevision: note.contentRevision,
      requestId: crypto.randomUUID(),
    });
    expect(stale.status).toBe(409);
    expect((await stale.json()).currentRevision).toBeGreaterThan(note.contentRevision);
    const move = {
      action: 'geometry',
      id: note.id,
      expectedGeometryRevision: publicBoard.board.nodes.find((n: { id: string }) => n.id === note.id).geometryRevision,
      position: { x: 31, y: 47 },
      requestId: crypto.randomUUID(),
    };
    expect((await post(shared('edit'), move)).status).toBe(200);
    expect((await post(shared('edit'), move)).status).toBe(200);
    expect(guestLayout(await guestPoll(updated.seq)).nodes).toContainEqual(
      expect.objectContaining({ id: note.id, position: move.position }),
    );
    expect(
      (await post(shared('edit'), { ...move, position: { x: 90, y: 60 }, requestId: crypto.randomUUID() })).status,
    ).toBe(409);
    expect(await (await asGuest(shared('export'))).text()).toContain('Second revision');
    const snapshotFile = join(directory, 'before-revocation.db');
    const notes = boardNotes(canvasState.databasePath!);
    try {
      const ownerLayout = await (await request('/api/canvas/state')).json();
      const comment = notes.append(boardId, 'guest', null, null, 'Please review', 'request-1');
      notes.append(boardId, config.owner, null, comment.id, 'Reviewed', 'request-2');
      const visibleAuthor = async () =>
        (await (await asGuest(shared('comments'))).json()).comments.find((c: { id: string }) => c.id === comment.id)
          .authorLabel;
      expect(await visibleAuthor()).toMatch(/^Member /);
      grants.saveProfile('guest', { label: 'Robin West', picture: null });
      expect(await visibleAuthor()).toBe('Robin West');
      expect(notes.append(boardId, 'guest', null, null, 'Please review', 'request-1')).toEqual(comment);
      expect(() => notes.append(second, 'guest', null, comment.id, 'Wrong board', 'request-3')).toThrow();
      notes.pin('guest', boardId, null, true);
      notes.pin('guest', boardId, note.id, true);
      expect(notes.pins('guest', boardId)).toEqual({ boardPinned: true, nodeIds: [note.id] });
      expect(notes.pins('other-guest', boardId)).toEqual({ boardPinned: false, nodeIds: [] });
      const staleCard = ownerLayout.nodes.find((n: { id: string }) => n.id === note.id);
      const batch = {
        requestId: crypto.randomUUID(),
        expectedBoardRevision: (await (await request(shared('snapshot'))).json()).board.revision,
        expectedBoardId: boardId,
        updates: [{ id: note.id, position: { x: staleCard.position.x + 20, y: 90 } }],
      };
      const saved = await post('/api/canvas/update', batch);
      expect(await saved.json()).toMatchObject({ ok: true, applied: 1, skipped: 0 });
      expect((await post('/api/canvas/update', batch)).status).toBe(200);
      expect((await post('/api/canvas/update', { ...batch, requestId: crypto.randomUUID() })).status).toBe(409);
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
    expect(await pageAccount(guestCookie)).toBe(guestAccount);
    expect(
      (await (await request('/api/canvas/history')).json()).entries.map((row: { operation: string }) => row.operation),
    ).toContain('attachment.add');
    const afterRestart = await (await asGuest(`${shared('poll')}&since=${beforeEdits}`)).json();
    const startSeq = Number(beforeEdits.split(':')[0]);
    expect(afterRestart).toMatchObject({ snapshot: false, changes: [1, 2, 3, 4, 5].map((n) => n + startSeq) });
    expect(JSON.stringify(afterRestart.data)).not.toContain('Private linked task');
    const resumed = await (await request(`/api/workbench/poll?session=${snapshot.sessionId}&since=0`)).json();
    expect(resumed.snapshot).toBe(true);
    expect(JSON.stringify(resumed.events)).toContain('Second revision');
    expect(await (await request(`/api/canvas/attachments/${attachment.id}/bytes`)).text()).toBe('original upload');
    expect((await request('/mcp', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await request('/mcp', { headers: { authorization: `Bearer ${other}` } })).status).toBe(405);
    const deleteUrl = `/api/canvas/node/${nodeId}`;
    expect((await request(deleteUrl, { method: 'DELETE' })).status).toBe(400);
    expect(
      (
        await request(deleteUrl, {
          method: 'DELETE',
          headers: {
            'idempotency-key': crypto.randomUUID(),
            'x-pmx-board-revision': String(afterRestart.data.board.revision),
          },
        })
      ).ok,
    ).toBe(true);
    expect((await asGuest(`${shared('bytes')}&id=${attachment.id}`)).status).toBe(404);
    canvasState.withBoard(second, () => {
      canvasState.addNode({ ...note, id: 'private-source', data: { title: 'Never in shared feed' } });
      canvasState.addEdge({
        id: 'private-edge',
        from: 'private-source',
        type: 'references',
        toBoardId: boardId,
        to: note.id,
      });
    });
    canvasState.flushToDisk();
    const checkpointBeforeDelete = await (await asGuest(shared('poll'))).json();
    const remove = {
      action: 'delete',
      id: note.id,
      expectedBoardRevision: checkpointBeforeDelete.data.board.revision,
      requestId: crypto.randomUUID(),
    };
    expect(
      (
        await request(shared('edit'), {
          method: 'POST',
          body: JSON.stringify(remove),
          headers: { cookie: guestCookie },
        })
      ).status,
    ).toBe(403);
    expect(await (await post(shared('edit'), remove)).json()).toEqual({ ok: true, id: note.id });
    expect(await (await post(shared('edit'), remove)).json()).toEqual({ ok: true, id: note.id });
    const deleted = await (await asGuest(`${shared('poll')}&since=${checkpointBeforeDelete.tag}`)).json();
    expect(deleted.changes).toHaveLength(1);
    for (const hidden of [second, 'Never in shared feed', 'private-source', 'private-edge'])
      expect(JSON.stringify(deleted)).not.toContain(hidden);
    const editorClient = new Client({ name: 'editor-agent', version: '1' });
    const connectEditor = () =>
      editorClient.connect(
        new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${boardId}`), {
          requestInit: {
            headers: {
              authorization: `Bearer ${writers.issue(crypto.randomUUID(), 'verified-guest', grants.policy('verified-guest').version)}`,
            },
          },
        }),
      );
    try {
      for (const scope of [`board:${boardId}` as const, 'canvas' as const]) {
        grants.set('verified-guest', scope, 'edit', undefined, true);
        await connectEditor();
        expect(await (await asGuest('/api/canvas/imports')).json()).toEqual({ ok: true, imports: [] });
        const write = async (command: Record<string, unknown>) => {
          const result = await editorClient.callTool({ name: 'canvas_edit_board', arguments: command });
          expect(result.isError).not.toBe(true);
          return JSON.parse(mcpText(result.content));
        };
        const edit = {
          operation: 'node.add',
          requestId: crypto.randomUUID(),
          args: { type: 'markdown', content: 'Agent proposal' },
        };
        const added = await write(edit);
        expect(await write(edit)).toEqual(added);
        const id = added.nodeId;
        const next = await write({
          ...edit,
          requestId: crypto.randomUUID(),
          args: { type: 'markdown', content: 'Next' },
        });
        const snapshot = await (await asGuest(shared('snapshot'))).json();
        expect(next).toMatchObject({ beforeRevision: added.afterRevision, afterRevision: snapshot.board.revision });
        const draw = {
          operation: 'annotation.add',
          args: {
            points: [
              { x: 20, y: 30 },
              { x: 35, y: 70 },
            ],
            label: 'Review',
          },
          expectedBoardRevision: next.afterRevision,
          requestId: crypto.randomUUID(),
        };
        const mark = await write(draw);
        expect(mark).toEqual({
          ok: true,
          id: expect.any(String),
          beforeRevision: next.afterRevision,
          afterRevision: expect.any(Number),
        });
        const updates = [id, next.nodeId].map((id, i) => ({ id, position: { x: 50 + i * 600, y: 70 } }));
        const moved = await write({
          operation: 'canvas.apply-updates',
          expectedBoardRevision: mark.afterRevision,
          args: { updates },
          requestId: crypto.randomUUID(),
        });
        expect(moved).toMatchObject({ applied: 2, beforeRevision: mark.afterRevision });
        const arranged = await (await asGuest(shared('snapshot'))).json();
        for (const update of updates) expect(arranged.board.nodes).toContainEqual(expect.objectContaining(update));
        const undone = await write({
          operation: 'canvas.undo',
          expectedBoardRevision: moved.afterRevision,
          args: {},
          requestId: crypto.randomUUID(),
        });
        const restored = await (await asGuest(shared('snapshot'))).json();
        expect(restored.board.annotations).toContainEqual(expect.objectContaining({ id: mark.id }));
        for (const { id } of updates) {
          const { position } = snapshot.board.nodes.find((n: { id: string }) => n.id === id);
          expect(restored.board.nodes).toContainEqual(expect.objectContaining({ id, position }));
        }
        const move = {
          updates: [{ id, position: { x: 14, y: 89 } }],
          expectedBoardRevision: undone.afterRevision,
          requestId: crypto.randomUUID(),
        };
        expect(
          (
            await request('/api/canvas/update', {
              method: 'POST',
              body: JSON.stringify(move),
              headers: { cookie: guestCookie, 'content-type': 'application/json' },
            })
          ).status,
        ).toBe(200);
        expect(await write(draw)).toEqual(mark);
        const stale = await editorClient.callTool({
          name: 'canvas_edit_board',
          arguments: {
            operation: 'canvas.apply-updates',
            ...move,
            args: { updates: [{ id, position: { x: 90, y: 40 } }] },
          },
        });
        expect(stale.isError).toBe(true);
        expect(JSON.stringify(stale.content)).toContain('Board changed');
        const result = await (await asGuest(shared('snapshot'))).json();
        expect(result.board.nodes.find((n: { id: string }) => n.id === id).position).toEqual({ x: 14, y: 89 });
        const target = canvasState.readBoard(second, false)!.state.storageVersion!;
        const link = (revision: number) =>
          editorClient.callTool({
            name: 'canvas_edit_board',
            arguments: {
              operation: 'edge.add',
              requestId: crypto.randomUUID(),
              expectedBoardRevision: result.board.revision,
              expectedTargetRevisions: { [second]: revision },
              args: { from: id, to: 'private-source', toBoardId: second, type: 'references' },
            },
          });
        if (scope === 'canvas') {
          expect(JSON.stringify((await link(target - 1)).content)).toContain('Target board changed');
          const linked = await link(target);
          expect(linked.isError).not.toBe(true);
          expect(JSON.parse(mcpText(linked.content))).toMatchObject({
            beforeRevision: result.board.revision,
            afterRevision: (await (await asGuest(shared('snapshot'))).json()).board.revision,
          });
        } else {
          expect(JSON.stringify((await link(target)).content)).toContain('Target board unavailable');
          // Appends can succeed despite the human move. The receipt must reveal that gap.
          const appended = await write({
            ...edit,
            requestId: crypto.randomUUID(),
            expectedBoardRevision: undone.afterRevision,
          });
          expect(appended.beforeRevision).toBe(result.board.revision);
          expect(appended.beforeRevision).not.toBe(undone.afterRevision);
        }
        grants.revoke('verified-guest', scope);
        await editorClient.close();
      }
      grants.set('verified-guest', `board:${boardId}`, 'edit', null, true);
      await connectEditor();
      const revision = async () => (await (await asGuest(shared('snapshot'))).json()).board.revision as number;
      const historyWrite = (direction: 'undo' | 'redo', rev: number, key = crypto.randomUUID()) =>
        request(`/api/canvas/${direction}`, {
          method: 'POST',
          headers: { cookie: guestCookie, 'idempotency-key': key, 'x-pmx-board-revision': String(rev) },
        });
      expect(await (await asGuest('/api/canvas/history')).json()).toMatchObject({ entries: [], canUndo: false });
      expect((await historyWrite('undo', await revision())).status).toBe(409);
      const linked = canvasState.withBoard(boardId, () => {
        const task = canvasState.addWorkItem({ title: 'Linked filters', status: 'todo' });
        canvasState.addNode({
          ...note,
          type: 'status',
          id: 'live-filter',
          data: { workItemId: task.id, workItemBoardId: boardId },
        });
        return task.id;
      });
      canvasState.flushToDisk();
      const staleRevision = await revision();
      const checkpoint = await editorClient.callTool({
        name: 'canvas_edit_board',
        arguments: {
          operation: 'snapshot.save',
          args: { name: 'Shared baseline' },
          requestId: crypto.randomUUID(),
          expectedBoardRevision: staleRevision,
        },
      });
      expect(checkpoint.isError).not.toBe(true);
      const [bookmark] = await (await asGuest('/api/canvas/snapshots')).json();
      expect(bookmark.name).toBe('Shared baseline');
      expect(
        (
          await editorClient.callTool({
            name: 'canvas_edit_board',
            arguments: {
              operation: 'node.add',
              args: { type: 'markdown', content: 'In-window history probe' },
              requestId: crypto.randomUUID(),
            },
          })
        ).isError,
      ).not.toBe(true);
      expect((await historyWrite('undo', staleRevision)).status).toBe(409);
      stopCanvasServer();
      base = start();
      const saved = await revision(),
        retry = crypto.randomUUID();
      // Both accounts can edit. A fresh cookie must not redirect an old page's undo,
      // consume its request ID or move the revision before the intended writer retries.
      const switched = await request('/api/canvas/undo', {
        method: 'POST',
        headers: {
          cookie: guestCookie,
          'x-pmx-account': await pageAccount(cookie),
          'idempotency-key': retry,
          'x-pmx-board-revision': String(saved),
        },
      });
      expect(switched.status).toBe(409);
      expect(await revision()).toBe(saved);
      expect((await historyWrite('undo', saved, retry)).status).toBe(200);
      expect((await historyWrite('undo', saved, retry)).status).toBe(200);
      expect(await (await asGuest(shared('snapshot'))).text()).not.toContain('In-window history probe');
      expect((await historyWrite('redo', await revision())).status).toBe(200);
      expect(await (await asGuest(shared('snapshot'))).text()).toContain('In-window history probe');
      const restore = async () =>
        request(`/api/canvas/snapshots/${bookmark.id}`, {
          method: 'POST',
          headers: {
            cookie: guestCookie,
            'idempotency-key': crypto.randomUUID(),
            'x-pmx-board-revision': String(await revision()),
          },
        });
      expect((await restore()).status).toBe(200);
      expect(await (await asGuest(shared('snapshot'))).text()).not.toContain('In-window history probe');
      const planEdit = async (path: string, body: object, method = 'POST') =>
        request(`/api/canvas/${path}`, {
          method,
          body: JSON.stringify(body),
          headers: {
            cookie: guestCookie,
            'idempotency-key': crypto.randomUUID(),
            'x-pmx-board-revision': String(await revision()),
          },
        });
      expect((await planEdit('workboard', { card: 'overview' })).status).toBe(200);
      expect((await restore()).status).toBe(200);
      expect((await planEdit('workboard', {})).status).toBe(200);
      expect((await planEdit(`ax/work/${linked}`, { status: 'blocked' }, 'PATCH')).status).toBe(200);
      canvasState.flushToDisk();
      expect((await historyWrite('undo', await revision())).status).toBe(200);
      expect(canvasState.withBoard(boardId, () => canvasState.getNode('live-filter')?.data.workState)).toBe('todo');
      expect((await historyWrite('redo', await revision())).status).toBe(200);
      expect(canvasState.withBoard(boardId, () => canvasState.getNode('live-filter')?.data.workState)).toBe('blocked');
      expect((await planEdit('ax/work', { title: 'Check the filters' })).status).toBe(200);
      expect(
        (await planEdit('ax/elicitation', { prompt: 'Which filter?', fields: ['Filter', ' Filter'] })).status,
      ).toBe(400);
      const question = await (
        await planEdit('ax/elicitation', { prompt: 'Which filter?', fields: ['Filter', 'Why'] })
      ).json();
      const answer = `ax/elicitation/${question.id}/respond`;
      expect((await planEdit(answer, { response: { Filter: 'Active', Why: '  ' } })).status).toBe(400);
      expect((await planEdit(answer, { response: { Filter: 'Active', Why: 'Relevant' } })).status).toBe(200);
      expect((await historyWrite('undo', await revision())).status).toBe(200);
      expect((await (await asGuest(shared('snapshot'))).json()).board.work.elicitations[0].status).toBe('pending');
      expect((await historyWrite('redo', await revision())).status).toBe(200);
      expect((await (await asGuest(shared('snapshot'))).json()).board.work.elicitations[0].response.Why).toBe(
        'Relevant',
      );
      expect((await restore()).status).toBe(200);
      expect((await (await asGuest(shared('snapshot'))).json()).board.work).toMatchObject({
        workItems: [{ id: linked, status: 'todo' }],
        elicitations: [],
      });
      canvasState.withBoard(boardId, () => {
        const task = { ...note, type: 'status' as const };
        canvasState.addNode({
          ...task,
          id: 'authored-task',
          data: { title: 'Pricing', workState: 'todo', detail: 'Ask [[Hidden plan]] owner', progress: 20 },
        });
        canvasState.addNode({ ...task, id: 'step-task', data: { workState: 'todo', axStep: { workItemId: 'step' } } });
      });
      canvasState.flushToDisk();
      const authored = () => canvasState.withBoard(boardId, () => canvasState.getNode('authored-task')!);
      const taskEdit = (data: object, id = 'authored-task') =>
        planEdit(
          `node/${id}`,
          { title: 'Pricing v2', data, expectedBoardId: boardId, expectedContentRevision: authored().contentRevision },
          'PATCH',
        );
      const fields = { workState: 'done', detail: 'Asked Locked board owner', progress: null };
      expect((await taskEdit({ ...fields, detail: 'Dropped the reference' })).status).toBe(409);
      expect((await taskEdit({ ...fields, workState: 'finished' })).status).toBe(400);
      expect((await taskEdit({ ...fields, workItemId: linked })).status).toBe(400);
      expect((await taskEdit(fields, 'step-task')).status).toBe(400);
      grants.set('verified-guest', `board:${boardId}`, 'comment');
      expect((await taskEdit(fields)).status).toBe(403);
      grants.set('verified-guest', `board:${boardId}`, 'edit');
      await editorClient.close();
      await connectEditor();
      const agentEdit = await editorClient.callTool({
        name: 'canvas_edit_board',
        arguments: {
          operation: 'node.update',
          args: { id: 'authored-task', title: 'Agent', data: fields },
          requestId: crypto.randomUUID(),
          expectedContentRevision: authored().contentRevision,
        },
      });
      expect(JSON.stringify(agentEdit.content)).toContain('Unrecognized keys');
      expect(authored().data).toMatchObject({ title: 'Pricing', workState: 'todo', progress: 20 });
      expect((await taskEdit(fields)).status).toBe(200);
      // The editor saw a locked placeholder. Saving it must not replace the private reference.
      expect(authored().data).toMatchObject({
        title: 'Pricing v2',
        workState: 'done',
        detail: 'Asked [[Hidden plan]] owner',
        progress: null,
      });
      expect((await historyWrite('undo', await revision())).status).toBe(200);
      expect(authored().data).toMatchObject({ title: 'Pricing', workState: 'todo', progress: 20 });
      // A move and Undo can cancel out on the server while the guest still shows its optimistic drag.
      const beforeDrag = await guestPoll();
      const proposal = guestLayout(beforeDrag).nodes.find((n: { type: string }) => n.type === 'markdown');
      const guestView = sharedBoard('verified-guest', config.owner, grants, boardId);
      const current = guestView.snapshot().board.nodes.find((n) => n.id === proposal.id)!;
      guestView.edit(
        {
          action: 'geometry',
          position: move.position,
          id: proposal.id,
          expectedGeometryRevision: current.geometryRevision,
          requestId: crypto.randomUUID(),
        },
        null,
      );
      expect((await historyWrite('undo', await revision())).status).toBe(200);
      guestView.edit(
        {
          action: 'text',
          id: proposal.id,
          expectedContentRevision: current.contentRevision,
          content: 'Revised proposal',
          requestId: crypto.randomUUID(),
        },
        null,
      );
      const catchUp = await guestPoll(beforeDrag.seq);
      expect(catchUp.snapshot).toBe(false);
      expect(guestLayout(catchUp).nodes).toContainEqual(
        expect.objectContaining({
          id: proposal.id,
          position: proposal.position,
          data: expect.objectContaining({ content: 'Revised proposal' }),
        }),
      );
      grants.revoke('verified-guest', `board:${boardId}`);
      grants.set('verified-guest', 'canvas', 'edit');
      expect(await (await asGuest('/api/canvas/snapshots')).json()).toEqual([]);
      expect((await restore()).status).toBe(404);
      expect((await historyWrite('undo', await revision())).status).toBe(409);
      const windowStart = (await (await asGuest(shared('poll'))).json()).tag;
      const comments = boardNotes(canvasState.databasePath!);
      try {
        for (let i = 0; i < 128; i++) comments.append(boardId, config.owner, null, null, 'Review', `bounded-${i}`);
        expect(await (await asGuest(`${shared('poll')}&since=${windowStart}`)).json()).toMatchObject({
          snapshot: false,
          changes: Array.from({ length: 128 }, (_, i) => i + 1),
        });
        comments.append(boardId, config.owner, null, null, 'Review', 'bounded-128');
        expect(await (await asGuest(`${shared('poll')}&since=${windowStart}`)).json()).toMatchObject({
          snapshot: true,
          changes: [],
        });
      } finally {
        comments.close();
      }
    } finally {
      await editorClient.close();
    }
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
        const recovered = await replacement.callTool({ name: 'canvas_add_node', arguments: args });
        expect(recovered.isError).not.toBe(true);
        expect(JSON.stringify(recovered.content)).toContain(note.id);
        const notesAfterRetry = canvasState.withBoard(boardId, () =>
          canvasState.getLayout().nodes.filter((n) => n.data.title === args.title),
        );
        expect(notesAfterRetry.map((n) => [n.id, n.data.content])).toEqual([[note.id, 'Second revision']]);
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
}, 30_000);

test('one hosted MCP connection discovers and targets only boards its sponsor can use', async () => {
  stopCanvasServer();
  const directory = mkdtempSync(join(tmpdir(), 'pmx-mcp-boards-'));
  const writers = writerStore(directory),
    grants = boardGrants(directory);
  const config = {
    owner: 'owner',
    origin: 'https://pmx.example',
    clientId: 'test',
    clientSecret: 'fixture',
    sessionSecret: 'x'.repeat(32),
  };
  const clients: Client[] = [];
  try {
    const base = startBoxCanvasServer(directory, 0, boxGate(config, writers, grants))!;
    const create = (name: string) =>
      canvasState.createJournaledBoard(config.owner, crypto.randomUUID(), name, null, () => {}).id;
    const a = create('Alpha'),
      b = create('Beta');
    const connect = async (token: string, path = '/mcp') => {
      const client = new Client({ name: 'fixture', version: '1' });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(base + path), {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      return client;
    };
    const ownerToken = writers.issue('owner-agent', config.owner);
    const owner = await connect(ownerToken);
    const call = (client: Client, name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    const list = async (client: Client) => {
      const result = await call(client, 'canvas_list_boards');
      expect(result.isError).not.toBe(true);
      return JSON.parse(mcpText(result.content));
    };
    const visible = canvasState.visibleBoardId;
    const requestId = crypto.randomUUID();
    await Promise.all(
      [
        [a, 'Alpha only'],
        [b, 'Beta only'],
      ].map(async ([id, title]) => {
        expect(
          (await call(owner, 'canvas_add_node', { expectedBoardId: id, title, content: title, requestId })).isError,
        ).not.toBe(true);
      }),
    );
    const layouts = await Promise.all(
      [a, b].map(async (boardId) => mcpText((await call(owner, 'canvas_get_layout', { boardId })).content)),
    );
    expect(layouts[0]).toContain('Alpha only');
    expect(layouts[0]).not.toContain('Beta only');
    expect(layouts[1]).toContain('Beta only');
    expect(layouts[1]).not.toContain('Alpha only');
    expect(canvasState.visibleBoardId).toBe(visible);
    expect((await call(owner, 'canvas_get_layout')).isError).toBe(true);
    await expect(owner.readResource({ uri: 'canvas://history' })).rejects.toThrow();
    expect((await owner.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate)).toContain(
      'canvas://boards/{boardId}/history',
    );
    const pinned = await connect(ownerToken, `/mcp?board=${a}`);
    expect((await call(pinned, 'canvas_board_image', { boardId: b })).isError).toBe(true);
    expect((await call(pinned, 'canvas_get_layout', { boardId: b })).isError).toBe(true);
    expect(JSON.parse(mcpText((await call(pinned, 'canvas_get_layout')).content))).toEqual(JSON.parse(layouts[0]!));
    const tools = (await pinned.listTools()).tools;
    const editTool = tools.find((t) => t.name === 'canvas_edit_board')!;
    expect(editTool.description).toContain('canvas_help');
    const help = async (op?: string) => {
      const reply = await call(pinned, 'canvas_help', { op });
      expect(reply.isError).not.toBe(true);
      return JSON.parse(mcpText(reply.content));
    };
    const { operations } = await help();
    expect(editTool.inputSchema.properties?.operation).toMatchObject({ enum: operations });
    expect((await call(pinned, 'canvas_help', { op: 'board.delete' })).isError).toBe(true);
    for (const op of operations) {
      const info = await help(op);
      expect(info.operation).toBe(op);
      expect(info.argsSchema.properties).not.toHaveProperty('requestId');
      expect(info.revisions).toContain('expectedBoardRevision');
      if (op === 'batch') {
        const steps = info.argsSchema.properties.operations;
        expect(steps).toMatchObject({ minItems: 1, maxItems: 100 });
        expect(steps.items.properties.operation.enum).toEqual(expect.arrayContaining(['graph.add', 'jsonrender.add']));
        expect(steps.items.properties.operation.enum).not.toContain('batch');
      }
    }
    const node = await help('node.add');
    expect(node.argsSchema.required).toContain('type');
    expect(node.argsSchema.properties).not.toHaveProperty('path');
    expect((await help('node.update')).revisions).toContain('expectedContentRevision');
    expect((await help('annotation.update')).argsSchema.required).toContain('points');
    const note = await help('annotation.add');
    expect(note.argsSchema.properties.width.description).toContain('font size');
    const chart = await help('graph.add');
    expect(chart.argsSchema.properties.height.description).toContain('chart content');
    expect(chart.argsSchema.properties.nodeHeight.description).toContain('frame');
    const guide = await Bun.file(new URL('../../hosted/skills/working-on-canvas/SKILL.md', import.meta.url)).text();
    const uri = 'skill://working-on-canvas/SKILL.md';
    for (const writer of [owner, pinned]) {
      const listing = await writer.request(
        { method: 'skills/list' },
        z.object({ skills: z.array(z.object({ uri: z.string() })) }),
      );
      expect(listing.skills).toEqual([{ uri }]);
      expect((await writer.readResource({ uri })).contents[0]).toMatchObject({ text: guide });
      expect(writer.getInstructions()).toContain(uri);
      await expect(writer.readResource({ uri: 'skill://pmx-canvas/SKILL.md' })).rejects.toThrow();
    }
    for (const operation of operations) expect(guide).toContain(`\`${operation}\``);
    for (const type of node.argsSchema.properties.type.enum) expect(guide).toContain(`\`${type}\``);
    const examples = [...guide.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map((match) => JSON.parse(match[1]!));
    const example = examples.find((entry) => entry.operation === chart.operation);
    expect(example?.args).toEqual(chart.exampleArgs);
    expect(node.argsSchema.properties.type.enum).not.toContain('web-artifact');
    expect(guide).toContain('web-artifact');
    const html = examples.find((entry) => entry.operation === 'node.add' && entry.args.type === 'html');
    expect(html?.args.html).toMatch(/<\w+/);
    for (const key of ['primitive', 'axCapabilities']) expect(node.argsSchema.properties).not.toHaveProperty(key);
    for (const key of ['workState', 'workItemId'])
      expect(node.argsSchema.properties.data.properties).not.toHaveProperty(key);
    let revision = JSON.parse(layouts[0]!).revision;
    const atomic = await help('batch');
    atomic.exampleArgs.operations.push({ operation: chart.operation, args: chart.exampleArgs });
    for (const info of [node, note, chart, atomic, { operation: html.operation, exampleArgs: html.args }]) {
      const result = await call(pinned, 'canvas_edit_board', {
        operation: info.operation,
        args: info.exampleArgs,
        requestId: crypto.randomUUID(),
        ...(info === node ? {} : { expectedBoardRevision: revision }),
      });
      expect(result.isError, mcpText(result.content)).not.toBe(true);
      if (info === atomic) expect(JSON.parse(mcpText(result.content)).results).toHaveLength(2);
      revision = JSON.parse(mcpText(result.content)).afterRevision;
    }
    const edited = JSON.parse(mcpText((await call(pinned, 'canvas_get_layout')).content));
    expect(edited.revision).toBe(revision);
    expect(edited.layout.nodes).toContainEqual(
      expect.objectContaining({ type: 'html', data: expect.objectContaining({ html: html.args.html }) }),
    );
    expect(edited.layout.annotations).toContainEqual(expect.objectContaining({ type: 'text', width: 32 }));
    expect(edited.layout.nodes).toContainEqual(
      expect.objectContaining({ type: 'graph', size: { width: 480, height: 340 } }),
    );
    for (const type of ['prompt', 'response']) {
      const added = await call(pinned, 'canvas_edit_board', {
        operation: 'node.add',
        args: { type, content: 'Check captions' },
        requestId: crypto.randomUUID(),
      });
      const { nodeId } = JSON.parse(mcpText(added.content));
      const result = JSON.parse(mcpText((await call(pinned, 'canvas_get_layout')).content));
      expect(result.layout.nodes).toContainEqual(expect.objectContaining({ id: nodeId, type }));
    }
    grants.set('guest', 'canvas', 'comment', null, true);
    grants.set('guest', `board:${a}`, 'edit');
    grants.set('guest', `board:${b}`, 'read');
    const guest = await connect(writers.issue('guest-agent', 'guest', grants.policy('guest').version));
    const c = create('Private Gamma');
    expect(await list(owner)).toContainEqual({ id: c, name: 'Private Gamma', permission: 'edit' });
    expect(await list(guest)).toEqual(
      expect.arrayContaining([
        { id: a, name: 'Alpha', permission: 'edit' },
        { id: b, name: 'Beta', permission: 'comment' },
        { id: c, name: 'Private Gamma', permission: 'comment' },
      ]),
    );
    const comment = { expectedBoardId: b, body: 'Beta feedback', requestId: crypto.randomUUID() };
    expect((await call(guest, 'canvas_comment', comment)).isError).not.toBe(true);
    grants.revoke('guest', 'canvas');
    const remaining = await list(guest);
    expect(remaining).toHaveLength(2);
    expect(remaining).toContainEqual({ id: b, name: 'Beta', permission: 'read' });
    expect(remaining).toContainEqual({ id: a, name: 'Alpha', permission: 'edit' });
    expect((await call(guest, 'canvas_comment', comment)).isError).toBe(true);
    const edit = {
      operation: 'node.add',
      requestId: crypto.randomUUID(),
      args: { type: 'markdown', content: 'Guest contribution' },
    };
    expect((await call(guest, 'canvas_edit_board', { ...edit, expectedBoardId: b })).isError).toBe(true);
    expect((await call(guest, 'canvas_edit_board', { ...edit, expectedBoardId: a })).isError).not.toBe(true);
    const history = (id: string) => guest.readResource({ uri: `canvas://boards/${id}/history` });
    expect(JSON.stringify(await history(b))).toContain('comment.add');
    expect(JSON.stringify(await history(a))).not.toContain('comment.add');
    await expect(history(c)).rejects.toThrow('Board unavailable');
    await expect(guest.readResource({ uri: `canvas://boards/${b}/snapshots` })).rejects.toThrow();
    const layout = await call(guest, 'canvas_get_layout', { boardId: a });
    expect(mcpText(layout.content)).toContain('Guest contribution');
    for (const secret of [c, 'Private Gamma']) expect(mcpText(layout.content)).not.toContain(secret);
    const denied = await call(guest, 'canvas_get_layout', { boardId: c });
    const deniedImage = await call(guest, 'canvas_board_image', { boardId: c });
    expect(deniedImage.isError).toBe(true);
    expect(deniedImage.content).toEqual(denied.content);
    expect(denied.isError).toBe(true);
    expect(denied.content).toEqual((await call(guest, 'canvas_get_layout', { boardId: 'nonexistent' })).content);
    const view = sharedBoard('guest', config.owner, grants, a);
    const snapshot = () => view.snapshot().board;
    const ask = {
      operation: 'ax.elicitation.request',
      requestId: crypto.randomUUID(),
      expectedBoardId: a,
      expectedBoardRevision: snapshot().revision,
      args: { prompt: 'Pick a format', choices: ['CSV', 'PDF'] },
    };
    const asked = await call(guest, 'canvas_edit_board', ask);
    expect(asked.isError, mcpText(asked.content)).not.toBe(true);
    expect((await call(guest, 'canvas_edit_board', ask)).content).toEqual(asked.content);
    const question = JSON.parse(mcpText(asked.content));
    expect(snapshot().work?.elicitations).toMatchObject([{ id: question.id, status: 'pending' }]);
    expect(mcpText((await call(owner, 'canvas_get_layout', { boardId: b })).content)).not.toContain('Pick a format');
    expect(
      (
        await call(guest, 'canvas_edit_board', {
          ...ask,
          operation: 'ax.elicitation.respond',
          requestId: crypto.randomUUID(),
          expectedBoardRevision: snapshot().revision,
          args: { id: question.id, response: { Answer: 'CSV' } },
        })
      ).isError,
    ).toBe(true);
    const before = snapshot();
    const [first, second] = before.nodes.filter((n) => n.type === 'markdown');
    const edge = { operation: 'edge.add', args: { from: first!.id, to: second!.id, type: 'flow' } };
    const add = { operation: 'node.add', args: { type: 'markdown', content: 'Batch card' } };
    const batch = {
      expectedBoardId: a,
      requestId: crypto.randomUUID(),
      expectedBoardRevision: before.revision,
      operation: 'batch',
      args: { operations: [add, edge] },
    };
    const send = (args: object) => call(guest, 'canvas_edit_board', { ...batch, ...args });
    const refuse = async (args: object) => {
      const result = await send(args);
      expect(result.isError).toBe(true);
      return mcpText(result.content);
    };
    expect(await refuse({ expectedBoardId: b })).not.toContain('currentRevision');
    expect(await refuse({ expectedBoardRevision: undefined })).toContain('expectedBoardRevision');
    const journal = await history(a);
    const clientId = crypto.randomUUID();
    canvasState.withBoard(a, () => humanPresence.set({ clientId, grabbingNodeId: first!.id }));
    try {
      expect(await refuse({})).toContain('being edited');
      const reparent = { operation: 'node.add', args: { type: 'group', children: [first!.id] } };
      expect(await refuse({ args: { operations: [add, reparent] } })).toContain('being edited');
      expect(await refuse({ args: { operations: [add, { operation: 'arrange', args: {} }] } })).toContain(
        'being edited',
      );
      expect(snapshot()).toEqual(before);
    } finally {
      humanPresence.set({ clientId, left: true });
    }
    for (const last of [
      { operation: 'node.remove', args: { id: 'missing' } },
      { operation: 'node.add', args: { type: 'board', data: { boardId: b } } },
      { operation: 'batch', args: batch.args },
      { ...edge, args: { ...edge.args, requestId: crypto.randomUUID() } },
    ]) {
      expect(await refuse({ args: { operations: [add, edge, last] } })).not.toContain('currentRevision');
      expect(snapshot()).toEqual(before);
      expect(await history(a)).toEqual(journal);
    }
    view.replacePins([first!.id]);
    view.replacePins([]);
    expect(snapshot().revision).toBe(before.revision);
    const receipt = JSON.parse(mcpText((await send({})).content));
    const after = snapshot();
    expect(receipt).toMatchObject({
      ok: true,
      beforeRevision: before.revision,
      afterRevision: after.revision,
      results: [{ nodeId: expect.any(String) }, { id: after.edges[0]!.id }],
    });
    expect(after.nodes).toHaveLength(before.nodes.length + 1);
    expect(after.revision - before.revision).toBeGreaterThan(1);
    const undo = {
      operation: 'canvas.undo',
      args: {},
      expectedBoardRevision: after.revision,
      requestId: crypto.randomUUID(),
    };
    expect((await send(undo)).isError).not.toBe(true);
    expect(snapshot().edges).toHaveLength(0);
    expect(snapshot().nodes).toHaveLength(before.nodes.length);
    const baseline = snapshot().revision;
    // The human saves while the agent's request is in flight.
    const pending = refuse({ requestId: crypto.randomUUID(), expectedBoardRevision: baseline });
    view.edit(
      {
        action: 'text',
        id: first!.id,
        content: 'Human draft',
        expectedContentRevision: first!.contentRevision,
        requestId: crypto.randomUUID(),
      },
      null,
    );
    const human = snapshot();
    expect(human.revision).toBeGreaterThan(baseline);
    expect(JSON.parse(await pending)).toMatchObject({ currentRevision: human.revision });
    const stale = await refuse({
      operation: 'node.remove',
      args: { id: first!.id },
      requestId: crypto.randomUUID(),
      expectedBoardRevision: baseline,
    });
    expect(JSON.parse(stale)).toMatchObject({ currentRevision: human.revision });
    const conflict = await refuse({
      operation: 'node.update',
      args: { id: first!.id, content: 'Agent draft' },
      requestId: crypto.randomUUID(),
      expectedContentRevision: first!.contentRevision,
    });
    expect(JSON.parse(conflict)).toMatchObject({
      currentRevision: human.nodes.find((n) => n.id === first!.id)!.contentRevision,
    });
    expect(JSON.parse(mcpText((await send({})).content))).toEqual(receipt);
    expect(snapshot()).toEqual(human);
    const group = JSON.parse(
      mcpText(
        (
          await send({
            operation: 'group.create',
            args: { title: 'Scope' },
            expectedBoardRevision: human.revision,
            requestId: crypto.randomUUID(),
          })
        ).content,
      ),
    );
    const grouped = snapshot();
    const membership = { operation: 'group.add', args: { groupId: group.nodeId, childIds: [first!.id, 'missing'] } };
    expect(
      await refuse({
        args: { operations: [add, membership] },
        requestId: crypto.randomUUID(),
        expectedBoardRevision: grouped.revision,
      }),
    ).toContain('operations[1]');
    expect(snapshot()).toEqual(grouped);
    const source = sharedBoard(config.owner, config.owner, grants, b).snapshot().board;
    const incoming = await call(owner, 'canvas_edit_board', {
      operation: 'edge.add',
      expectedBoardId: b,
      expectedBoardRevision: source.revision,
      expectedTargetRevisions: { [a]: grouped.revision },
      requestId: crypto.randomUUID(),
      args: { from: source.nodes[0]!.id, to: first!.id, toBoardId: a, type: 'references' },
    });
    expect(incoming.isError, mcpText(incoming.content)).not.toBe(true);
    const remove = { operation: 'node.remove', args: { id: first!.id } };
    const deletion = { expectedBoardRevision: snapshot().revision, requestId: crypto.randomUUID() };
    const forbidden = {
      operation: 'edge.add',
      args: { from: second!.id, to: source.nodes[0]!.id, toBoardId: b, type: 'references' },
    };
    expect(await refuse({ ...deletion, args: { operations: [remove, forbidden] } })).toContain(
      'Target board unavailable',
    );
    const removed = await send({ ...deletion, args: { operations: [remove, add] } });
    expect(removed.isError, mcpText(removed.content)).not.toBe(true);
    expect(snapshot().nodes.some((n) => n.id === first!.id)).toBe(false);
    grants.revoke('guest', `board:${a}`);
    await expect(history(a)).rejects.toThrow('Board unavailable');
    grants.revoke('guest', `board:${b}`);
    await expect(guest.listTools()).rejects.toThrow('Writer token required');
    writers.revoke('owner-agent');
    await expect(owner.listTools()).rejects.toThrow('Writer token required');
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    stopCanvasServer();
    writers.close();
    grants.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function mcpText(content: unknown): string {
  if (!Array.isArray(content) || typeof content[0]?.text !== 'string') throw new Error('Expected MCP text');
  return content[0].text;
}

test('two handoffs on one OAuth connection attribute import reads to the addressed task', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-session-imports-'));
  const grants = boardGrants(directory),
    sessions = boardSessions(directory, grants, 'owner', 'fixture', 'https://canvas.example');
  const db = new Database(join(directory, 'grants.sqlite'));
  const connectionId = crypto.randomUUID();
  try {
    canvasState.setWorkspaceRoot(directory);
    canvasState.loadFromDisk({ clearExisting: true });
    const boardId = canvasState.createBoard('Concurrent tasks')!.id;
    db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run('amp-cli', 'https://ampcode.com', 'Amp');
    db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?)').run(
      connectionId,
      grants.oauthAccount('fixture', 'owner', 'owner'),
      'amp-cli',
      Date.now(),
      'v1',
      Date.now() + 60_000,
    );
    const start = (instruction: string) =>
      sessions.start('owner', {
        boardId,
        connectionId,
        instruction,
        provider: 'Amp',
        scope: 'board',
        selectedNodeIds: [],
        requestId: crypto.randomUUID(),
      }).sessionId;
    const first = start('Import'),
      second = start('Edit');
    sessions.join(first, connectionId);
    sessions.join(second, connectionId);
    const imports = async (target: { boardId?: string; sessionId?: string }) => {
      const req = new Request('https://canvas.example/mcp', {
        method: 'POST',
        headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'canvas_list_imports', arguments: target },
        }),
      });
      const response = await sessionMcp(req, sessions, connectionId, noUploads);
      expect(mcpText((await response.json()).result.content)).toBe('[]');
    };
    await imports({ sessionId: first });
    const rows = sessions.list('owner', boardId);
    expect(rows).toHaveLength(2);
    expect(rows.find((s) => s.sessionId === first)?.activity).toBe('read');
    expect(rows.find((s) => s.sessionId === second)?.visibleTouches).toEqual([]);
    await imports({ boardId });
    expect(sessions.list('owner', boardId)).toHaveLength(3);
  } finally {
    db.close();
    sessions.close();
    grants.close();
    canvasState.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('interactive cards isolate answers by board and person and recheck participation on every change', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-card-app-'));
  const grants = boardGrants(directory);
  try {
    canvasState.setWorkspaceRoot(directory);
    canvasState.loadFromDisk({ clearExisting: true });
    const board = canvasState.createBoard('Workshop')!.id;
    canvasState.switchBoard(board);
    function add(id: string, scope: string, version = 1) {
      const html = `<script type="application/pmx+json">${JSON.stringify({ version, key: 'rating', scope, prompt: `Confidence ${version}`, max: 100 })}</script>`;
      if (canvasState.getNode(id)) canvasState.updateNode(id, { data: { html } });
      else
        canvasState.addNode({
          id,
          type: 'html',
          position: { x: 0, y: 0 },
          size: { width: 380, height: 360 },
          zIndex: 0,
          collapsed: false,
          pinned: false,
          data: { html },
        });
      return { card: id, revision: canvasState.getNode(id)!.contentRevision ?? 0 };
    }
    const sealed = add('check', 'sealed'),
      personal = add('personal', 'personal'),
      slider = add('slider', 'shared'),
      poll = add('poll', 'poll');
    const scope = `board:${board}` as const;
    grants.set('alex', scope, 'comment');
    const owner = sharedBoard('owner', 'owner', grants, board);
    const guest = sharedBoard('alex', 'owner', grants, board);
    const change = { value: 73, expected: 0 };
    for (const app of [personal, sealed, poll, slider]) expect(guest.cardApp({ ...app, change }).value).toBe(73);
    expect(owner.cardApp(personal)).toMatchObject({ value: null, count: 0, totals: null, history: [] });
    expect(owner.cardApp(sealed)).toMatchObject({ value: null, count: 1, totals: null, history: [] });
    expect(owner.cardApp(poll).totals?.[73]).toBe(1);
    expect(owner.cardApp(slider).value).toBe(73);
    expect(guest.cardApp({ ...slider, change }).revision).toBe(1);
    expect(() => owner.cardApp({ ...slider, change: { value: 12, expected: 0 } })).toThrow('changed');
    expect(owner.cardApp({ ...slider, change: { value: 12, expected: 1 } }).history).toEqual([73]);
    const next = add('slider', 'shared', 2);
    expect(guest.cardApp(next).value).toBe(12);
    expect(() => guest.cardApp(slider)).toThrow('App changed');
    const reveal = { ...sealed, change: { expected: 0, value: 'reveal' as const } };
    const local = { subject: 'local', role: 'edit', facilitator: true } as const;
    expect(canvasState.cardApp(board, local, reveal).count).toBe(0);
    expect(owner.cardApp(sealed).revealed).toBe(false);
    expect(() => guest.cardApp(reveal)).toThrow('Facilitator');
    expect(owner.cardApp(reveal).totals?.[73]).toBe(1);
    expect(guest.cardApp({ ...sealed, change })).toMatchObject({ revealed: true, count: 1, value: 73, revision: 1 });
    expect(() => guest.cardApp({ ...sealed, change: { value: 72, expected: 1 } })).toThrow('closed');
    expect(() => guest.cardApp({ ...sealed, change: { value: 73, expected: 1 } })).toThrow('closed');
    expect(owner.cardApp(add('personal', 'shared', 2)).value).toBeNull();
    expect(JSON.parse(guest.cardApp(next).report)).toEqual({ shared: { rating: 12 } });
    expect(JSON.parse(guest.cardApp(sealed).report)).toEqual({ shared: {} });
    grants.set('alex', scope, 'read');
    const reader = sharedBoard('alex', 'owner', grants, board);
    expect(() => reader.cardApp({ ...next, change })).toThrow('Participation');
    grants.revoke('alex', scope);
    expect(() => reader.cardApp(next)).toThrow();
    canvasState.close();
    canvasState.setWorkspaceRoot(directory);
    canvasState.loadFromDisk({ clearExisting: true });
    expect(owner.cardApp(next)).toMatchObject({ value: 12, history: [73], versions: [2, 1] });
    const second = canvasState.createBoard('Another workshop')!.id;
    canvasState.withBoard(second, () => {
      expect(sharedBoard('owner', 'owner', grants, second).cardApp(add('slider', 'shared', 2)).value).toBeNull();
    });
  } finally {
    grants.close();
    canvasState.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('hosted handoffs and direct reads deliver the person’s own pinned and selected choice', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-session-scope-'));
  const grants = boardGrants(directory),
    sessions = boardSessions(directory, grants, 'owner', 'fixture', 'https://canvas.example');
  const db = new Database(join(directory, 'grants.sqlite'));
  const connectionId = crypto.randomUUID();
  try {
    canvasState.setWorkspaceRoot(directory);
    canvasState.loadFromDisk({ clearExisting: true });
    const boardId = canvasState.createBoard('Pricing')!.id;
    const card = (id: string, title: string) =>
      canvasState.addNode({
        id,
        type: 'markdown',
        position: { x: 0, y: 0 },
        size: { width: 200, height: 100 },
        zIndex: 0,
        collapsed: false,
        pinned: false,
        data: { title, content: title },
      });
    canvasState.withBoard(boardId, () => {
      card('ceiling', 'Finance ceiling');
      card('offer', 'Offer');
      card('notes', 'Notes');
      // The owner's pins must not stand in for the guest's.
      canvasState.setContextPins(['notes']);
    });
    const owner = sharedBoard('owner', 'owner', grants, boardId);
    expect(owner.voting()).toBeNull();
    expect(owner.readCard('offer')?.card).not.toHaveProperty('likes');
    expect(() => owner.vote({ action: 'like', card: 'offer', liked: true, requestId: crypto.randomUUID() })).toThrow(
      'shared board',
    );
    grants.set('Editor', `board:${boardId}`, 'edit');
    grants.toggleAgents('Editor', true, grants.policy('Editor').version, 'owner');
    const editor = sharedBoard('Editor', 'owner', grants, boardId);
    editor.replacePins(['offer', 'ceiling']);
    db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run('amp-cli', 'https://ampcode.com', 'Amp');
    db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?)').run(
      connectionId,
      grants.oauthAccount('fixture', 'Editor', 'owner'),
      'amp-cli',
      Date.now(),
      'v1',
      Date.now() + 60_000,
    );
    const task = (scope: string, selectedNodeIds: string[]) => ({
      boardId,
      connectionId,
      instruction: 'Recommend a price',
      provider: 'Amp',
      scope,
      selectedNodeIds,
      requestId: crypto.randomUUID(),
    });
    const refused = (scope: string, ids: string[]) => {
      try {
        sessions.start('Editor', task(scope, ids));
      } catch (error) {
        return (error as { status?: number }).status;
      }
      return 201;
    };
    // A pinned scope must be exactly the person's current pins on this board.
    expect(refused('pinned', ['ceiling'])).toBe(409);
    expect(refused('pinned', ['notes'])).toBe(409);
    expect(refused('board', ['ceiling'])).toBe(400);
    expect(refused('selected', [])).toBe(400);
    const request = task('pinned', ['ceiling', 'offer']);
    const pinned = sessions.start('Editor', request).sessionId;
    const joined = sessions.join(pinned, connectionId);
    expect(joined.scope).toBe('pinned');
    expect(sessions.list('owner', boardId).find((c) => c.sessionId === pinned)).toMatchObject({
      focusNodeId: null,
      visibleTouches: [],
    });
    expect(sessions.cursors(boardId).cursors.find((c) => c.sessionId === pinned)).toMatchObject({
      focusNodeId: null,
      action: 'Connected',
    });
    expect(joined.selected.map((n) => ('title' in n ? n.title : n.id))).toEqual(['Finance ceiling', 'Offer']);
    const picked = sessions.start('Editor', task('selected', ['notes'])).sessionId;
    const whole = sessions.start('Editor', task('board', [])).sessionId;
    const call = async (name: string, args: object) => {
      const req = new Request('https://canvas.example/mcp', {
        method: 'POST',
        headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      return JSON.parse(
        mcpText((await (await sessionMcp(req, sessions, connectionId, noUploads)).json()).result.content),
      );
    };
    const layout = (args: object) => call('canvas_get_layout', args);
    canvasState.flushToDisk();
    const baseline = await layout({ sessionId: pinned, since: 'start', compact: true });
    const round = crypto.randomUUID();
    editor.vote({ action: 'start', cards: ['offer', 'ceiling'], requestId: round });
    editor.vote({ action: 'like', card: 'ceiling', liked: true, requestId: crypto.randomUUID() });
    owner.vote({ action: 'like', card: 'ceiling', liked: true, requestId: crypto.randomUUID() });
    owner.vote({ action: 'vote', card: 'offer', round, requestId: crypto.randomUUID() });
    const tallied = await layout({ sessionId: pinned, since: baseline.cursor, compact: true });
    expect(tallied.reset).toBe(false);
    expect(tallied.nodes).toHaveLength(2);
    expect(tallied.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'offer', likes: 0, votes: 1 }),
        expect.objectContaining({ id: 'ceiling', likes: 2, votes: 0 }),
      ]),
    );
    expect(await layout({ sessionId: pinned, id: 'notes' })).toMatchObject({ likes: 0, votes: null });
    const direct = await layout({ boardId, threadKey: crypto.randomUUID() });
    expect(direct.pins).toEqual({ boardPinned: false, nodeIds: ['offer', 'ceiling'] });
    expect(direct.nodes.map((n: { id: string }) => n.id).sort()).toEqual(['ceiling', 'notes', 'offer']);
    expect(await layout({ sessionId: pinned })).toMatchObject({ pins: { nodeIds: ['offer', 'ceiling'] } });
    const refresh = (since: string, compact = false) => layout({ sessionId: pinned, since, compact });
    const start = await refresh('start');
    expect(start).toEqual({ ...direct, sessionId: pinned, cursor: expect.any(String), reset: true });
    const compact = await refresh(start.cursor, true);
    expect(compact.reset).toBe(true);
    expect(compact.nodes).toHaveLength(3);
    for (const card of compact.nodes) {
      expect(card).not.toHaveProperty('content');
      expect(card).not.toHaveProperty('display');
      expect(direct.nodes.find((n: { id: string }) => n.id === card.id)).toMatchObject(card);
    }
    expect(await layout({ sessionId: direct.sessionId, since: start.cursor })).toMatchObject({
      reset: true,
      nodes: direct.nodes,
    });
    expect(await refresh(start.cursor)).toMatchObject({ reset: false, nodes: [], cursor: start.cursor });
    const cursor = editor.delivery(null).tag;
    const reads = spyOn(canvasState, 'readBoard');
    let note: { id: string; contentRevision: number };
    try {
      expect(editor.delivery(cursor).data).toBeNull();
      expect(reads).not.toHaveBeenCalled();
      expect(sessions.join(whole, connectionId)).toMatchObject({ scope: 'board', selected: [] });
      const selection = await call('canvas_session', { action: 'join', sessionId: picked });
      expect(selection.scope).toBe('selected');
      expect(selection.selected).toEqual([direct.nodes.find((n: { id: string }) => n.id === 'notes')]);
      [note] = selection.selected;
      expect(await layout({ sessionId: pinned, id: 'offer' })).toEqual({
        ...direct.nodes.find((n: { id: string }) => n.id === 'offer'),
        sessionId: pinned,
      });
      expect(await layout({ boardId, threadKey: crypto.randomUUID(), id: 'offer' })).toMatchObject({
        id: 'offer',
        title: 'Offer',
      });
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
    expect(db.query("SELECT title FROM session_touches WHERE session=? AND node='offer'").get(pinned)).toEqual({
      title: 'Offer',
    });
    editor.replacePins(['notes']);
    expect(editor.delivery(cursor).data?.pins.nodeIds).toEqual(['notes']);
    const repinned = await refresh(start.cursor);
    expect(repinned).toMatchObject({ reset: false, nodes: [], revision: start.revision, pins: { nodeIds: ['notes'] } });
    expect(repinned.cursor).not.toBe(start.cursor);
    const edit = {
      sessionId: picked,
      operation: 'node.update',
      args: { id: note.id, title: 'Revised notes' },
      expectedContentRevision: note.contentRevision,
      requestId: crypto.randomUUID(),
    };
    const editReads = spyOn(canvasState, 'readBoard');
    try {
      expect(await call('canvas_edit_board', edit)).toMatchObject({ ok: true });
      expect(db.query("SELECT title FROM session_touches WHERE session=? AND kind='edit'").get(picked)).toEqual({
        title: 'Revised notes',
      });
      expect(editReads).not.toHaveBeenCalled();
    } finally {
      editReads.mockRestore();
    }
    expect(await layout({ sessionId: picked, id: note.id })).toMatchObject({ title: 'Revised notes' });
    const delta = await refresh(repinned.cursor);
    const { sessionId: _, ...saved } = await layout({ sessionId: pinned, id: note.id, compact: true });
    expect(delta).toMatchObject({ reset: false, nodes: [saved] });
    expect(await refresh(repinned.cursor)).toEqual(delta);
    expect((await call('canvas_session', { action: 'join', sessionId: picked })).selected).toEqual([saved]);
    await call('canvas_edit_board', {
      sessionId: picked,
      operation: 'edge.add',
      args: { from: 'offer', to: note.id, type: 'flow' },
      expectedBoardRevision: (await layout({ sessionId: picked })).revision,
      requestId: crypto.randomUUID(),
    });
    const link = sessions.cursors(boardId).cursors.find((c) => c.sessionId === picked);
    expect(link?.action).toBe('Connecting');
    expect(link?.trail?.edgeId).toBeTruthy();
    expect(link?.trail?.relationTargetId).toBe(note.id);
    expect(link?.trail?.points).toHaveLength(2);
    expect(await refresh(delta.cursor)).toMatchObject({ reset: true, edges: [{ from: 'offer', to: note.id }] });
    const privateId = canvasState.createBoard('Other library')!.id;
    grants.set('Editor', `board:${privateId}`, 'read');
    canvasState.withBoard(boardId, () =>
      canvasState.addNode({
        ...canvasState.getNode('notes')!,
        id: 'portal',
        type: 'board',
        data: { boardId: privateId, title: 'Other library' },
      }),
    );
    const portal = await layout({ boardId, threadKey: crypto.randomUUID(), id: 'portal' });
    expect(portal.title).toBe('Other library');
    const { s } = sessions.access(portal.sessionId, connectionId);
    expect(sessions.receiptTargets(s, { kind: 'delete', operation: 'node.remove', node: 'portal' })).toEqual([
      { key: 'portal', title: 'Locked board' },
    ]);
    expect(
      db.query("SELECT title FROM session_touches WHERE session=? AND node='portal'").get(portal.sessionId),
    ).toEqual({ title: 'Locked board' });
    expect(sessions.start('Editor', request).sessionId).toBe(pinned);
    expect(refused('pinned', request.selectedNodeIds)).toBe(409);
    expect(() => sessions.start('Editor', { ...request, scope: 'selected' })).toThrow('Request already used');
    canvasState.flushToDisk();
    const withPortal = await refresh('start');
    expect(withPortal.nodes).toHaveLength(4);
    const external = new Database(canvasState.databasePath!);
    try {
      external.run("DELETE FROM nodes WHERE board_id=? AND id='portal'", [boardId]);
    } finally {
      external.close();
    }
    const changed = editor.delivery(null);
    canvasState.withBoard(boardId, () => expect(canvasState.getLayout().nodes).toHaveLength(3));
    const refreshed = editor.delivery(changed.tag);
    expect((refreshed.data ?? changed.data)!.board.nodeCount).toBe(3);
    expect(await refresh(withPortal.cursor)).toMatchObject({ reset: true, nodeCount: 3 });
    const revision = (await layout({ sessionId: picked })).revision;
    const receipt = await call('canvas_edit_board', {
      sessionId: picked,
      operation: 'batch',
      requestId: crypto.randomUUID(),
      expectedBoardRevision: revision,
      args: {
        operations: [
          { operation: 'graph.add', args: { graphType: 'bar', data: [{ x: 'a', y: 3 }], xKey: 'x', yKey: 'y' } },
          {
            operation: 'annotation.add',
            args: {
              points: [
                { x: 1, y: 2 },
                { x: 30, y: 40 },
              ],
              label: 'Check',
            },
          },
        ],
      },
    });
    expect(receipt).toMatchObject({
      ok: true,
      beforeRevision: revision,
      afterRevision: (await layout({ sessionId: picked })).revision,
      results: [{ ok: true }, { id: expect.any(String) }],
    });
  } finally {
    db.close();
    sessions.close();
    grants.close();
    canvasState.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('hosted agent messages reach only the proven session and stay private to the two starters', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-peer-messages-'));
  const grants = boardGrants(directory),
    sessions = boardSessions(directory, grants, 'owner', 'fixture', 'https://canvas.example');
  const db = new Database(join(directory, 'grants.sqlite'));
  try {
    canvasState.setWorkspaceRoot(directory);
    canvasState.loadFromDisk({ clearExisting: true });
    const boardId = canvasState.createBoard('Release')!.id;
    canvasState.withBoard(boardId, () =>
      canvasState.addNode({
        id: 'repro',
        type: 'markdown',
        position: { x: 0, y: 0 },
        size: { width: 200, height: 100 },
        zIndex: 0,
        collapsed: false,
        pinned: false,
        data: { title: 'Repro', content: 'Reload failure' },
      }),
    );
    db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run('amp-cli', 'https://ampcode.com', 'Amp');
    const connect = (subject: string, level: 'read' | 'edit') => {
      grants.set(subject, `board:${boardId}`, level);
      grants.toggleAgents(subject, true, grants.policy(subject).version, 'owner');
      const id = crypto.randomUUID();
      db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?)').run(
        id,
        grants.oauthAccount('fixture', subject, 'owner'),
        'amp-cli',
        Date.now(),
        'v1',
        Date.now() + 60_000,
      );
      return id;
    };
    const alex = connect('Alex', 'edit'),
      blake = connect('Blake', 'edit'),
      casey = connect('Casey', 'read');
    const handoff = (subject: string, connectionId: string) =>
      sessions.start(subject, {
        boardId,
        connectionId,
        instruction: 'Check the release',
        provider: 'Amp',
        scope: 'board',
        selectedNodeIds: [],
        requestId: crypto.randomUUID(),
      }).sessionId;
    const call = async (connection: string, name: string, args: object) => {
      const req = new Request('https://canvas.example/mcp', {
        method: 'POST',
        headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      const response = await sessionMcp(req, sessions, connection, noUploads).catch((error: Error) => error);
      // A failed delivery check refuses the whole response.
      if (response instanceof Error) return { error: response.message };
      const { result } = await response.json();
      const body = mcpText(result.content);
      return result.isError ? { error: body } : JSON.parse(body);
    };
    // Two identically labelled agents share Alex's OAuth connection.
    const api = handoff('Alex', alex),
      browser = handoff('Alex', alex);
    // Each agent generates its own key and binds it with its first join.
    const join = (connection: string, sessionId: string, messageKey?: string) =>
      call(connection, 'canvas_session', { action: 'join', sessionId, ...(messageKey && { messageKey }) });
    const [apiKey, browserKey] = [crypto.randomUUID(), crypto.randomUUID()];
    expect(await join(alex, api, apiKey)).not.toHaveProperty('messageKey');
    await join(alex, browser, browserKey);
    // A lost join response is retried with the same key; someone who learns the ID cannot rebind it.
    expect((await join(alex, api, apiKey)).sessionId).toBe(api);
    expect((await join(alex, api, crypto.randomUUID())).error).toContain('Message key');
    expect((await join(alex, api)).sessionId).toBe(api);
    const as = (sessionId: string, messageKey: string) => (input: object) =>
      call(alex, 'canvas_messages', { sessionId, messageKey, ...input });
    const fromApi = as(api, apiKey),
      fromBrowser = as(browser, browserKey);
    expect((await call(alex, 'canvas_messages', { sessionId: api, action: 'claim' })).error).toContain('messageKey');
    expect((await as(api, browserKey)({ action: 'claim' })).error).toContain('messageKey');
    // Without a key at the first join the session has no mailbox, and a later join cannot add one.
    const keyless = handoff('Alex', alex);
    await join(alex, keyless);
    expect((await join(alex, keyless, crypto.randomUUID())).error).toContain('Message key');
    // An empty claim is a poll and leaves the idle session idle.
    const seen = () =>
      db.query<{ seen: number }, [string]>('SELECT seen FROM board_sessions WHERE id=?').get(api)!.seen;
    const quiet = Date.now() - 120_000;
    db.query('UPDATE board_sessions SET seen=? WHERE id=?').run(quiet, api);
    expect((await fromApi({ action: 'claim' })).messages).toEqual([]);
    expect(seen()).toBe(quiet);
    // An idle session still receives queued messages.
    expect((await fromBrowser({ action: 'peers' })).peers).toHaveLength(1);
    db.query('UPDATE board_sessions SET seen=? WHERE id=?').run(Date.now(), api);
    // The default direct session is shared by every agent on the connection and has no mailbox.
    const shared = await call(alex, 'canvas_get_layout', { boardId, compact: true });
    expect((await call(alex, 'canvas_messages', { sessionId: shared.sessionId, action: 'peers' })).error).toBeTruthy();

    const { peers } = await fromApi({ action: 'peers' });
    expect(peers).toEqual([{ id: expect.any(String), label: 'Amp', starterLabel: expect.any(String) }]);
    expect(JSON.stringify(peers)).not.toContain(browser);
    const send = {
      action: 'send',
      target: peers[0].id,
      message: 'Does the failure survive a hard reload?',
      cardId: 'repro',
      requestId: crypto.randomUUID(),
    };
    const sent = await fromApi(send);
    expect(sent).toEqual({ id: expect.any(String), status: 'queued' });
    expect(await fromApi(send)).toEqual(sent);
    expect((await fromApi({ ...send, message: 'Deploy now' })).error).toContain('already used');
    expect((await fromApi({ action: 'claim' })).messages).toEqual([]);
    const [question] = (await fromBrowser({ action: 'claim' })).messages;
    expect(question).toMatchObject({ id: sent.id, message: send.message, cardId: 'repro', status: 'queued' });
    expect((await fromApi({ action: 'mark', id: sent.id })).error).toBeTruthy();
    expect(await fromBrowser({ action: 'mark', id: sent.id })).toEqual({ id: sent.id, status: 'received' });
    expect(await fromBrowser({ action: 'mark', id: sent.id })).toEqual({ id: sent.id, status: 'received' });
    // A linked private board stays a locked card in the exchange.
    const privateBoard = canvasState.createBoard('Secret plan')!.id;
    canvasState.withBoard(boardId, () =>
      canvasState.addNode({
        id: 'link',
        type: 'board',
        position: { x: 300, y: 0 },
        size: { width: 200, height: 100 },
        zIndex: 0,
        collapsed: false,
        pinned: false,
        data: { title: 'Secret plan', boardId: privateBoard },
      }),
    );
    const linked = { action: 'send', target: peers[0].id, message: 'See link', cardId: 'link' };
    expect(await fromApi({ ...linked, requestId: crypto.randomUUID() })).toMatchObject({ status: 'queued' });
    expect((await fromApi({ ...linked, cardId: 'missing', requestId: crypto.randomUUID() })).error).toContain(
      'unavailable',
    );
    // A peer message never becomes steering.
    expect(db.query('SELECT count(*) AS n FROM session_inbox').get()).toEqual({ n: 0 });

    // A direct session proves itself with its private threadKey.
    const threadKey = crypto.randomUUID();
    const direct = await call(alex, 'canvas_messages', { boardId, threadKey, action: 'peers' });
    expect(direct.peers.map((p: { label: string }) => p.label)).toEqual(['Amp', 'Amp']);

    // Different starters need both to opt in, and only editors can.
    const blakes = handoff('Blake', blake);
    const blakeKey = crypto.randomUUID();
    await join(blake, blakes, blakeKey);
    const fromBlake = (input: object) =>
      call(blake, 'canvas_messages', { sessionId: blakes, messageKey: blakeKey, ...input });
    expect((await fromBlake({ action: 'peers' })).peers).toEqual([]);
    sessions.messageMode(api, 'Alex', { mode: 'shared' });
    expect((await fromBlake({ action: 'peers' })).peers).toEqual([]);
    expect(() => sessions.messageMode(api, 'Blake', { mode: 'shared' })).toThrow('Session unavailable');
    sessions.messageMode(blakes, 'Blake', { mode: 'shared' });
    const opted = (await fromBlake({ action: 'peers' })).peers;
    expect(opted).toHaveLength(1);
    const [apiRoute] = opted;
    // Consent withdrawn between claim and response refuses the claimed text and closes it.
    const raced = await fromBlake({
      action: 'send',
      target: apiRoute.id,
      message: 'Raced',
      requestId: crypto.randomUUID(),
    });
    const claim = sessions.messages;
    const race = spyOn(sessions, 'messages').mockImplementation((...args) => {
      const result = claim(...args);
      sessions.messageMode(blakes, 'Blake', { mode: 'own' });
      return result;
    });
    try {
      expect((await fromApi({ action: 'claim' })).error).toBe('Message unavailable.');
    } finally {
      race.mockRestore();
    }
    sessions.messageMode(blakes, 'Blake', { mode: 'shared' });
    expect((await fromApi({ action: 'claim' })).messages).toEqual([]);
    const caseys = handoff('Casey', casey);
    await join(casey, caseys, crypto.randomUUID());
    expect(() => sessions.messageMode(caseys, 'Casey', { mode: 'shared' })).toThrow('Session unavailable');

    const cross = await fromBlake({
      action: 'send',
      target: apiRoute.id,
      message: 'Private finding',
      requestId: crypto.randomUUID(),
    });
    // Only the two starters read the exchange, never the board owner or another member.
    const transcript = (subject: string, id: string) =>
      sessions.list(subject, boardId).find((r) => r.sessionId === id) as { messages?: { messages: unknown[] } };
    expect(JSON.stringify(transcript('Alex', api)?.messages)).toContain('Private finding');
    expect(JSON.stringify(transcript('Blake', blakes)?.messages)).toContain('Private finding');
    expect(JSON.stringify(transcript('Alex', api)?.messages)).toContain('"cardTitle":"Repro"');
    const statuses = () =>
      Object.fromEntries(
        (transcript('Alex', api)?.messages?.messages as { id: string; status: string; cardTitle?: string }[]).map(
          (m) => [m.id, m],
        ),
      );
    expect(statuses()[raced.id]?.status).toBe('expired');
    expect(JSON.stringify(transcript('Alex', api)?.messages)).toContain('"cardTitle":"Locked board"');
    expect(JSON.stringify(transcript('Alex', api)?.messages)).not.toContain('Secret plan');
    for (const viewer of ['owner', 'Casey', 'Blake'])
      expect(JSON.stringify(sessions.list(viewer, boardId).filter((r) => !r.mine))).not.toMatch(
        /Private finding|hard reload/,
      );
    const exported = await call(alex, 'canvas_export_board', { boardId, threadKey });
    expect(JSON.stringify(exported)).not.toMatch(/Private finding|hard reload/);
    expect(JSON.stringify(sessions.cursors(boardId))).not.toMatch(/Private finding|hard reload/);

    // Revocation between send and claim closes delivery instead of redirecting it.
    grants.revoke('Blake', `board:${boardId}`);
    expect((await fromApi({ action: 'claim' })).messages).toEqual([]);
    expect(
      (transcript('Alex', api)?.messages?.messages as { id: string; status: string }[]).find((m) => m.id === cross.id)
        ?.status,
    ).toBe('expired');
    // Ending the recipient expires its pending messages; a replacement under the same label gets none.
    const pending = await fromApi({
      action: 'send',
      target: peers[0].id,
      message: 'Still there?',
      requestId: crypto.randomUUID(),
    });
    sessions.end(browser, 'Alex');
    const replacement = handoff('Alex', alex);
    const replacementKey = crypto.randomUUID();
    await join(alex, replacement, replacementKey);
    expect(
      (await call(alex, 'canvas_messages', { sessionId: replacement, messageKey: replacementKey, action: 'claim' }))
        .messages,
    ).toEqual([]);
    expect(
      (transcript('Alex', api)?.messages?.messages as { id: string; status: string }[]).find((m) => m.id === pending.id)
        ?.status,
    ).toBe('expired');
  } finally {
    db.close();
    sessions.close();
    grants.close();
    canvasState.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Stage C comments keep their retry result while a sponsor and agent can use the same request ID', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-note-retries-'));
  const path = join(directory, 'canvas.db');
  try {
    const db = openCanvasDb(path);
    let board: string;
    try {
      board = createBoardInDB(db, 'Comments').id;
      db.exec(`CREATE TABLE board_comments (id TEXT PRIMARY KEY, boardId TEXT NOT NULL, subject TEXT NOT NULL,
        agent TEXT, parent TEXT, body TEXT NOT NULL, createdAt TEXT NOT NULL, requestId TEXT NOT NULL,
        UNIQUE(boardId, subject, requestId)) STRICT`);
      db.run("INSERT INTO board_comments VALUES ('original', ?, 'alice', NULL, NULL, 'hello', '2026-11-30', 'same')", [
        board,
      ]);
    } finally {
      db.close(true);
    }
    for (let i = 0; i < 2; i++) {
      const notes = boardNotes(path);
      try {
        expect(notes.append(board, 'alice', null, null, 'hello', 'same').id).toBe('original');
        expect(() => notes.append(board, 'alice', null, null, 'hello', 'same', () => 0)).toThrow('predates');
        expect(() => notes.append(board, 'alice', null, null, 'overwritten', 'same')).toThrow('different input');
        expect(notes.append(board, 'alice', 'research', 'original', 'reply', 'same').id).not.toBe('original');
        expect(notes.changes(board, 0).map((row) => row.seq)).toEqual([1]);
        expect(notes.comments(board).map((c) => [c.agent, c.body])).toEqual([
          [null, 'hello'],
          ['research', 'reply'],
        ]);
      } finally {
        notes.close();
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an admin manages access without owner powers, and loses it the moment the owner or a last role is removed', async () => {
  stopCanvasServer();
  const directory = mkdtempSync(join(tmpdir(), 'pmx-admins-'));
  const origin = 'https://pmx.example';
  const config = {
    origin,
    clientId: 'amp',
    clientSecret: 'fixture',
    owner: 'river',
    additionalGitHub: { clientId: 'gh', clientSecret: 'fixture' },
    sessionSecret: 'fixture-secret'.repeat(4),
  };
  const grants = boardGrants(directory),
    writers = writerStore(directory);
  const client = new Client({ name: 'admin-agent', version: '1' });
  const admin = 'github:42',
    guest = 'casey';
  try {
    const base = startBoxCanvasServer(directory, 0, boxGate(config, writers, grants), '127.0.0.1')!;
    const [research, secret] = ['Research', 'Plans'].map((name) => canvasState.createBoard(name)!.id);
    const as = async (sub: string) => {
      const cookie = `__Host-pmx-session=${await new EncryptJWT({ sub })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience(
          sub.startsWith('github:') ? JSON.stringify(['__Host-pmx-session', 'GitHub', 'gh']) : '__Host-pmx-session',
        )
        .setIssuer(origin)
        .setExpirationTime('1h')
        .encrypt(createHash('sha256').update(config.sessionSecret).digest())}`;
      const send = (path: string, init: RequestInit = {}) =>
        fetch(base + path, {
          redirect: 'manual',
          ...init,
          headers: { cookie, origin, 'content-type': 'application/json', ...init.headers },
        });
      return {
        send,
        post: async (body: object) => (await send('/access', { method: 'POST', body: JSON.stringify(body) })).status,
        model: async () => (await send('/access?format=json')).json(),
      };
    };
    const owner = await as(config.owner),
      lee = await as(admin);
    const scope = `board:${research}` as const;
    const makeAdmin = { action: 'setAdmin', subject: admin, admin: 'yes' };
    const grant = { action: 'grant', subject: guest, scope, level: 'read', agents: 'yes' };

    expect(await owner.post(makeAdmin)).toBe(409); // Nobody without a board role can be an admin.
    grants.set(admin, scope, 'read', null, true);
    expect(await lee.post(makeAdmin)).toBe(403);
    expect(await lee.post(grant)).toBe(403);
    const token = writers.issue('lee-agent', admin, grants.policy(admin).version);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const reach = async () => [
      (await client.listTools()).tools.map((t) => t.name),
      (await client.callTool({ name: 'canvas_list_boards', arguments: {} })).content,
    ];
    const before = await reach();
    expect(await owner.post(makeAdmin)).toBe(200);
    expect(await owner.post(makeAdmin)).toBe(200);

    // People, invitations and agents, across every board.
    expect(await lee.model()).toMatchObject({ owner: false, manage: true });
    expect((await lee.model()).boards).toContainEqual({ id: secret, name: 'Plans', level: null });
    expect(await lee.post(grant)).toBe(200);
    expect(await lee.post({ action: 'invite', scope: 'canvas', level: 'read', days: '7' })).toBe(201);
    expect(await lee.post({ action: 'revokeInvite', id: grants.invites()[0]!.id })).toBe(200);
    writers.issue('casey-agent', guest, grants.policy(guest).version);
    const version = (name: string) => writers.list().find((w) => w.name === name)!.version;
    expect(await lee.post({ action: 'revokeToken', name: 'casey-agent', version: version('casey-agent') })).toBe(200);
    expect(await lee.post({ action: 'toggleAgents', subject: guest, version: grants.policy(guest).version })).toBe(200);
    grants.request(guest, research!, 'edit', true);
    expect(
      await lee.post({ action: 'approveRequest', id: grants.requests(guest)[0]!.id, level: 'edit', agents: 'yes' }),
    ).toBe(200);
    expect(grants.permission(guest, research!)).toBe('edit');

    // Nothing that belongs to the owner. Earlier grants to today's owner stay out of reach too.
    writers.issue('river-agent', config.owner);
    grants.set(config.owner, scope, 'read');
    const policy = grants.policy(config.owner);
    for (const body of [
      { action: 'setAdmin', subject: guest, admin: 'yes' },
      { action: 'setAdmin', subject: admin },
      { action: 'issueToken', name: 'taken', sponsor: guest, version: grants.policy(guest).version },
      { action: 'issueToken', name: 'taken', sponsor: config.owner, version: policy.version },
      { action: 'toggleAgents', subject: config.owner, version: policy.version },
      { action: 'revokeGrant', subject: config.owner, scope, previous: 'read' },
      { action: 'revokeToken', name: 'river-agent', version: version('river-agent') },
    ])
      expect([body.action, await lee.post(body)]).toEqual([body.action, 403]);
    expect(grants.policy(config.owner)).toEqual(policy);
    expect((await lee.model()).tokens.map((t: { name: string }) => t.name)).toEqual(['lee-agent']);
    expect((await lee.send('/owner/access')).status).toBe(403);
    expect((await lee.send(`/?board=${secret}`)).status).toBe(403);
    expect((await lee.send('/api/canvas/boards', { method: 'POST', body: '{"name":"Mine"}' })).status).toBe(403);
    expect(await (await lee.send(`/?board=${research}`)).text()).not.toContain('data-box-owner');

    // The admin's agent keeps exactly its person's board role.
    expect(await reach()).toEqual(before);
    for (const path of ['/access', '/owner/access'])
      expect(
        (await fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${token}`, origin } })).status,
      ).toBe(401);
    expect((await lee.send('/access', { headers: { authorization: `Bearer ${token}` } })).status).toBe(403);

    // Links the admin kept stop working with the admin role. The owner's links stay.
    const link = { action: 'invite', scope: 'canvas', level: 'edit', days: '30' };
    expect(await lee.post(link)).toBe(201);
    expect(await owner.post(link)).toBe(201);
    const [ownerLink, adminLink] = grants.invites();
    const used = grants.invite('p', 'canvas', 'read', 7, false, admin).code;
    expect(grants.redeem('p', used, 'drew', () => true)).toBe('canvas');
    expect((await lee.model()).people[0]).toEqual({
      subject: config.owner,
      label: expect.any(String),
      owner: true,
      admin: false,
    });

    // Removal also stops a request whose body is still arriving.
    const late = { action: 'invite', scope: 'canvas', level: 'edit', days: '7' };
    const invited = grants.invites().length;
    let finish = () => {};
    const slow = lee.send('/access', {
      method: 'POST',
      body: new ReadableStream({
        start(controller) {
          const bytes = new TextEncoder().encode(JSON.stringify(late));
          controller.enqueue(bytes.slice(0, 10));
          finish = () => {
            controller.enqueue(bytes.slice(10));
            controller.close();
          };
        },
      }),
    });
    await Bun.sleep(100);
    expect(await owner.post({ action: 'setAdmin', subject: admin })).toBe(200);
    finish();
    expect((await slow).status).toBe(403);
    expect(grants.invites()).toHaveLength(invited);
    expect(grants.invites().find((i) => i.id === adminLink!.id)!.revoked).toBe(1);
    expect(grants.invites().find((i) => i.id === ownerLink!.id)!.revoked).toBe(0);
    // Whoever already accepted one of their links still gets back in with it.
    expect(grants.reopen(used, 'drew', () => true)).toBe('canvas');
    expect(grants.reopen(used, admin, () => true)).toBeNull();
    expect(await lee.model()).toMatchObject({ manage: false, people: [], grants: [], invites: [] });
    expect((await lee.model()).boards).toHaveLength(1);
    expect(await reach()).toEqual(before);

    // Losing the last role ends it, and a later invitation does not bring it back.
    expect(await owner.post(makeAdmin)).toBe(200);
    expect(await owner.post({ action: 'revokeGrant', subject: admin, scope, previous: 'read' })).toBe(200);
    expect(await lee.post(grant)).toBe(403);
    grants.set(admin, 'canvas', 'edit');
    expect(await lee.post(grant)).toBe(403);
  } finally {
    await client.close();
    stopCanvasServer();
    writers.close();
    grants.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('admins see and disconnect every OAuth client except the owner’s', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-grants-'));
  const grants = boardGrants(directory);
  const db = new Database(join(directory, 'grants.sqlite'));
  try {
    for (const subject of ['lee', 'casey']) grants.set(subject, 'canvas', 'read', null, true);
    db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run('amp', 'https://amp.example', 'Amp');
    for (const subject of ['river', 'lee', 'casey'])
      db.query('INSERT INTO oauth_connections VALUES(?,?,?,0,NULL,NULL,?,?)').run(
        subject,
        grants.oauthAccount('p', subject, 'river'),
        'amp',
        'v',
        Date.now() + 60000,
      );
    const seen = (me: string) =>
      grants
        .connections('p', me, 'river')
        .map((c) => c.id)
        .sort();
    expect(seen('lee')).toEqual(['lee']);
    expect(grants.disconnect('p', 'lee', 'river', 'casey', 'v')).toBe(false);
    grants.setAdmin('lee', true);
    expect(seen('lee')).toEqual(['casey', 'lee']);
    expect(grants.disconnect('p', 'lee', 'river', 'river', 'v')).toBe(false);
    expect(grants.disconnect('p', 'lee', 'river', 'casey', 'v')).toBe(true);
    expect(seen('river')).toEqual(['casey', 'lee', 'river']);
    expect(grants.connection('river', 'p', 'river')).not.toBeNull();
  } finally {
    db.close(true); // Windows cannot delete the directory while the file is open.
    grants.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('manual grants initialize agent access only on the first active scope', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-grants-'));
  const grants = boardGrants(directory);
  try {
    for (const scope of ['canvas', 'board:A'] as const) {
      for (const enabled of [false, true]) {
        const subject = `${scope}-${enabled}`;
        const other = scope === 'canvas' ? 'board:A' : 'canvas';
        if (enabled) grants.set(subject, scope, 'read', null, true);
        else grants.set(subject, scope, 'read');
        const policy = grants.policy(subject);
        expect(policy.enabled).toBe(Number(enabled));
        expect(grants.agentGeneration(subject, 'owner')).toBe(enabled ? policy.version : null);
        expect(grants.set(subject, scope, 'edit', 'read')).toBe(true);
        expect(grants.policy(subject)).toEqual(policy);
        expect(grants.set(subject, other, 'comment', null, !enabled)).toBe(true);
        grants.revoke(subject, scope);
        expect(grants.policy(subject)).toEqual(policy);
        grants.revoke(subject, other);
        grants.set(subject, scope, 'read');
        expect(grants.agentGeneration(subject, 'owner')).toBeNull();
      }
    }
  } finally {
    grants.close();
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
    expect(cli('grant', 'alice', 'board:B', 'edit').exitCode).toBe(0);
    expect(grants.permission('alice', 'B')).toBe('edit');
    expect(grants.permission('alice', 'A')).toBe('comment');
    expect(cli('grant', 'alice', 'canvas', 'edit').exitCode).toBe(0);
    expect(grants.permission('alice', 'new-board')).toBe('edit');
    expect(cli('revoke', 'alice', 'canvas').exitCode).toBe(0);
    expect(grants.permission('alice', 'A')).toBe('read');
    expect(grants.permission('alice', 'new-board')).toBeNull();
    expect(cli('check', 'alice', 'board:A').stdout.toString().trim()).toBe('read');
  } finally {
    grants.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
