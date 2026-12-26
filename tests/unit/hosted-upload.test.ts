import { Database } from 'bun:sqlite';
import { expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { boardSessions } from '../../hosted/board-sessions.js';
import { boardGrants } from '../../hosted/grants.js';
import { boxGate } from '../../hosted/server.js';
import { sessionMcp } from '../../hosted/session-mcp.js';
import { agentUploads, uploadType } from '../../hosted/uploads.js';
import { writerStore } from '../../hosted/writers.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';

const fixture = (name: string) => readFileSync(join(import.meta.dir, '../fixtures', name));

test('an agent uploads media through a link that keeps its writer, board and access', async () => {
  stopCanvasServer();
  const directory = mkdtempSync(join(tmpdir(), 'pmx-upload-'));
  const writers = writerStore(directory),
    grants = boardGrants(directory);
  const origin = 'https://pmx.example';
  const clients: Client[] = [];
  try {
    const base = startBoxCanvasServer(
      directory,
      0,
      boxGate(
        { owner: 'owner', origin, clientId: 'test', clientSecret: 'fixture', sessionSecret: 'x'.repeat(32) },
        writers,
        grants,
      ),
    )!;
    const boardId = canvasState.createJournaledBoard('owner', crypto.randomUUID(), 'Ideas', null, () => {}).id;
    const connect = async (token: string) => {
      const client = new Client({ name: 'fixture', version: '1' });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      return async (args: Record<string, unknown>) => {
        const reply = await client.callTool({
          name: 'canvas_upload_file',
          arguments: { expectedBoardId: boardId, requestId: crypto.randomUUID(), ...args },
        });
        const { text } = (reply.content as { text: string }[])[0]!;
        return reply.isError ? { error: text } : JSON.parse(text);
      };
    };
    const put = async (link: { uploadUrl: string }, body: BodyInit, method = 'PUT') => {
      const response = await fetch(link.uploadUrl.replace(origin, base), { method, body });
      return { status: response.status, ...(await response.json().catch(() => ({}))) };
    };
    const nodes = () => canvasState.withBoard(boardId, () => canvasState.getLayout().nodes);
    const owner = await connect(writers.issue('owner-agent', 'owner'));

    // Bigger than the 4 MiB an MCP request may be, so only the link can carry it.
    const clip = Buffer.concat([fixture('tour.webm'), Buffer.alloc(5 * 1024 * 1024, 7)]);
    const args = { name: 'tour.webm', requestId: crypto.randomUUID(), x: 900, y: 500 };
    expect((await owner({ ...args, base64: clip.subarray(0, 300 * 1024).toString('base64') })).error).toContain(
      'Omit base64',
    );
    const link = await owner(args);
    expect(link.uploadUrl).toStartWith(`${origin}/agent/upload/`);
    expect(link.command).toContain(link.uploadUrl);
    expect(nodes()).toHaveLength(0);
    const first = await put(link, clip);
    expect(first.status).toBe(201);
    const [video] = nodes();
    expect(video).toMatchObject({
      id: first.nodeId,
      type: 'file',
      position: { x: 900, y: 500 },
      data: { mime: 'video/webm' },
      lastEditedBy: { actor: 'agent', agentId: 'owner-agent' },
    });
    expect(Buffer.from(canvasState.readAttachmentBytes(first.attachment.id)!).equals(clip)).toBe(true);

    // A lost response may be retried, on the same link or a new one. Other bytes are not a retry.
    expect((await put(link, clip)).nodeId).toBe(first.nodeId);
    expect((await put(await owner(args), clip)).nodeId).toBe(first.nodeId);
    expect((await put(link, fixture('tour.webm'))).status).toBe(409);
    expect(nodes()).toHaveLength(1);

    expect((await put(await owner({ name: 'chair.glb' }), fixture('chair.glb'))).attachment.mime).toBe(
      'model/gltf-binary',
    );
    const pixel = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const pixelLink = await owner({ name: 'pixel.png' });
    const image = await put(pixelLink, pixel);
    expect(image.status).toBe(201);
    // Images without a position each get free space, and a retry adds no second card.
    const second = await put(await owner({ name: 'pixel.png' }), pixel);
    expect((await put(pixelLink, pixel)).nodeId).toBe(image.nodeId);
    const images = nodes().filter((node) => node.type === 'image');
    expect(images.map((node) => node.id).sort()).toEqual([image.nodeId, second.nodeId].sort());
    const [a, b] = images as [(typeof images)[0], (typeof images)[0]];
    expect(
      a.position.x + a.size.width <= b.position.x ||
        b.position.x + b.size.width <= a.position.x ||
        a.position.y + a.size.height <= b.position.y ||
        b.position.y + b.size.height <= a.position.y,
    ).toBe(true);
    const large = Buffer.concat([pixel, Buffer.alloc(3 * 1024 * 1024)]);
    expect(await put(await owner({ name: 'large.png' }), large)).toMatchObject({
      status: 400,
      error: expect.stringContaining('3 MiB'),
    });
    expect(nodes().find((node) => node.id === image.nodeId)).toMatchObject({
      type: 'image',
      data: { title: 'pixel.png' },
    });

    const count = nodes().length;
    for (const name of ['setup.exe', 'a.constructor'])
      expect((await owner({ name })).error).toContain('Unsupported file type');
    const model = await owner({ name: 'fake.glb' });
    expect(await put(model, fixture('jingle.wav'))).toMatchObject({
      status: 400,
      error: expect.stringMatching(/match/),
    });
    expect((await put(model, '')).status).toBe(400);
    expect((await put(model, Buffer.alloc(20 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await put(model, fixture('chair.glb'), 'POST')).status).toBe(405);
    expect((await put({ uploadUrl: `${origin}/agent/upload/guess` }, fixture('chair.glb'))).status).toBe(404);

    // Access is the writer's when the bytes arrive, not when the link was made.
    grants.set('guest', `board:${boardId}`, 'edit', null, true);
    const token = writers.issue('guest-agent', 'guest', grants.policy('guest').version);
    const guest = await connect(token);
    const held = await guest({ name: 'chair.glb' });
    grants.set('guest', `board:${boardId}`, 'comment');
    expect((await put(held, fixture('chair.glb'))).status).toBe(403);
    expect((await guest({ name: 'chair.glb' })).error).toContain('Ask its owner for edit access');
    grants.set('guest', `board:${boardId}`, 'edit');
    writers.revoke('guest-agent');
    expect((await put(held, fixture('chair.glb'))).status).toBe(403);

    setSystemTime(Date.now() + 11 * 60_000);
    expect((await put(model, fixture('chair.glb'))).status).toBe(404);
    expect(nodes()).toHaveLength(count);
  } finally {
    setSystemTime();
    await Promise.all(clients.map((client) => client.close()));
    stopCanvasServer();
    writers.close();
    grants.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

test('upload types refuse a file whose bytes are not what its name says', () => {
  const bytes: Record<string, Buffer> = {
    'a.wav': fixture('jingle.wav'),
    'a.webm': fixture('tour.webm'),
    'a.GLB': fixture('chair.glb'),
    'a.mp3': Buffer.from([0xff, 0xfb, 0x90, 0]),
    'a.mp4': Buffer.from('\0\0\0\x20ftypisom', 'latin1'),
    'a.svg': Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'),
    'a.webp': Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'),
  };
  for (const name of Object.keys(bytes))
    for (const [other, content] of Object.entries(bytes)) {
      const check = () => uploadType(name).check(content);
      if (name === other) expect(check, name).not.toThrow();
      else expect(check, `${other} as ${name}`).toThrow('matching contents');
    }
});

test('text and image types explain or accept what phones and editors save', () => {
  expect(() => uploadType('notes.txt').check(Buffer.from('caf\xe9', 'latin1'))).toThrow('UTF-8');
  // QuickTime may start with its movie data instead of a file type.
  const movie = Buffer.from('\0\0\0\x08wide\0\0\0\0mdat', 'latin1');
  expect(() => uploadType('a.mov').check(movie)).not.toThrow();
  expect(() => uploadType('a.mov').check(fixture('tour.webm'))).toThrow('matching contents');
  // Some encoders name AVIF only among the compatible brands.
  const avif = Buffer.from('\0\0\0\x1cftypmif1\0\0\0\0mif1avifmiaf', 'latin1');
  expect(() => uploadType('a.avif').check(avif)).not.toThrow();
  expect(() => uploadType('a.avif').check(Buffer.from('\0\0\0\x18ftypisom\0\0\0\0isommp42', 'latin1'))).toThrow();
});

test('an upload link asked for by board ends with the session it opened', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pmx-upload-session-'));
  const origin = 'https://pmx.example';
  const grants = boardGrants(directory);
  const sessions = boardSessions(directory, grants, 'owner', 'fixture', origin);
  const db = new Database(join(directory, 'grants.sqlite'));
  const connection = crypto.randomUUID();
  try {
    canvasState.setWorkspaceRoot(directory);
    canvasState.loadFromDisk({ clearExisting: true });
    const boardId = canvasState.createBoard('Ideas')!.id;
    db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run('amp-cli', 'https://ampcode.com', 'Amp');
    db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?)').run(
      connection,
      grants.oauthAccount('fixture', 'owner', 'owner'),
      'amp-cli',
      Date.now(),
      'v1',
      Date.now() + 60_000,
    );
    const uploads = agentUploads(origin);
    const issue = async () => {
      const request = new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'canvas_upload_file',
            arguments: { boardId, name: 'note.txt', requestId: crypto.randomUUID() },
          },
        }),
      });
      const reply = await (await sessionMcp(request, sessions, connection, uploads.issue)).json();
      return JSON.parse(reply.result.content[0].text).uploadUrl as string;
    };
    const put = async (url: string) =>
      (await uploads.receive(new Request(url, { method: 'PUT', body: 'Hello' })))!.status;
    const [used, late] = [await issue(), await issue()];
    expect(await put(used)).toBe(201);
    for (const { sessionId } of sessions.list('owner', boardId)) sessions.end(sessionId, 'owner');
    expect(await put(late)).toBe(403);
    expect(canvasState.withBoard(boardId, () => canvasState.getLayout().nodes)).toHaveLength(1);
  } finally {
    db.close();
    sessions.close();
    grants.close();
    canvasState.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
