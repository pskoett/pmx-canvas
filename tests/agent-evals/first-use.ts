// Replay bounded JSON drafts on real, disposable boards. Never execute agent code or commands.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { boardGrants } from '../../hosted/grants.js';
import { boxGate } from '../../hosted/server.js';
import { writerStore } from '../../hosted/writers.js';
import { readBundledSkill } from '../../src/server/bundled-skills.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { LocalOperationInvoker, registerCompositeTools } from '../../src/server/operations/index.js';
import { startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from '../unit/helpers.js';

const examples = (guide: string) =>
  [...guide.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map((m) => JSON.parse(m[1]!));
const request = z.strictObject({ name: z.string(), arguments: z.record(z.string(), z.unknown()) });
const draft = z.object({ local: z.array(request).max(12), upload: request, reader: z.array(request).max(4) });
type Draft = z.infer<typeof draft>;
const clientInfo = { name: 'first-use', version: '1' };
async function send(client: Client, call: z.infer<typeof request>, denied = false) {
  const reply = CallToolResultSchema.parse(await client.callTool(call));
  const first = reply.content[0];
  assert(first?.type === 'text');
  assert.equal(Boolean(reply.isError), denied, `${call.name}: unexpected MCP outcome`);
  if (!denied) return JSON.parse(first.text);
}

async function local(calls: Draft['local']) {
  const root = createTestWorkspace('first-local-');
  const server = new McpServer(clientInfo);
  const client = new Client(clientInfo);
  try {
    resetCanvasForTests(root);
    const other = canvasState.createBoard('Release archive')!.id;
    registerCompositeTools(server, async () => ({
      invoker: () => new LocalOperationInvoker('mcp', false),
      getPinnedNodeIds: async () => [],
      prepareContextRead: async () => ({ boardId: canvasState.activeBoardId, pinnedNodeIds: [] }),
      recordContextRead: async () => {},
    }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    let board = '';
    let opened = false;
    let verified = false;
    assert.equal(calls[0]?.name, 'canvas_board');
    assert.equal(calls[0]?.arguments.action, 'list');
    for (const { name, arguments: input } of calls) {
      const args = { ...input };
      if (name === 'canvas_board') {
        if (args.action === 'list') {
          assert.deepEqual(args, { action: 'list' });
          await send(client, { name, arguments: args });
        } else if (args.action === 'create') {
          assert(!board);
          assert.deepEqual(args, { action: 'create', name: path ? 'Launch checks' : 'Release review' });
          board = (await send(client, { name, arguments: args })).board.id;
        } else {
          assert(board && !opened);
          assert.deepEqual(args, { action: 'open', id: '$board' });
          const result = await send(client, { name, arguments: { ...args, id: board } });
          assert.equal(result.activeBoardId, board);
          opened = true;
        }
      } else if (name === 'canvas_node') {
        assert(opened, 'board not opened');
        // No paths, URLs, raw HTML, extra data, routing overrides or other operations from drafts.
        z.strictObject({
          action: z.literal('add'),
          expectedBoardId: z.literal('$board'),
          type: z.enum(['markdown', 'html']),
          content: z.literal(path ? 'Review audio' : 'Check captions').optional(),
          primitive: z.literal('ax-board').optional(),
          data: z.strictObject({ note: z.string().max(80).optional() }).optional(),
          x: z.number(),
          y: z.number(),
        }).parse(args);
        await send(client, { name, arguments: { ...args, expectedBoardId: board } });
        verified = false;
      } else {
        assert.equal(name, 'canvas_query');
        z.strictObject({ action: z.literal('layout'), board: z.literal('$board').optional() }).parse(args);
        if (args.board) {
          assert(opened, 'board not opened');
          args.board = board;
        }
        const layout = await send(client, { name, arguments: args });
        verified = layout.nodes.length === 2;
      }
    }
    assert(verified, 'missing final layout read');
    const nodes = canvasState.getLayout().nodes;
    const note = nodes.find((n) => n.type === 'markdown')!;
    const queue = nodes.find((n) => n.data.htmlPrimitive === 'ax-board')!;
    assert.equal(note.data.content, path ? 'Review audio' : 'Check captions');
    assert(
      note.position.x + note.size.width <= queue.position.x && note.position.y === queue.position.y,
      'cards overlap or are misaligned',
    );
    assert(
      z
        .object({ enabled: z.literal(true), allowed: z.array(z.string()) })
        .parse(queue.data.axCapabilities)
        .allowed.includes('ax.work.create'),
    );
    await send(client, { name: 'canvas_board', arguments: { action: 'open', id: other } });
    await send(
      client,
      {
        name: 'canvas_node',
        arguments: { action: 'add', type: 'markdown', content: 'Stale write', expectedBoardId: board },
      },
      true,
    );
    assert.equal(canvasState.getLayout().nodes.length, 0);
    assert.equal(canvasState.readBoard(board)!.layout.nodes.length, 2);
  } finally {
    await client.close();
    await server.close();
    removeTestWorkspace(root);
  }
}

async function hosted({ upload, reader }: Pick<Draft, 'upload' | 'reader'>) {
  const root = createTestWorkspace('first-hosted-');
  const writers = writerStore(root),
    grants = boardGrants(root);
  const origin = 'https://canvas.example';
  const client = new Client(clientInfo);
  try {
    const base = startBoxCanvasServer(
      root,
      0,
      boxGate(
        { owner: 'owner', origin, clientId: 'fixture', clientSecret: 'fixture', sessionSecret: 'x'.repeat(32) },
        writers,
        grants,
      ),
      '127.0.0.1',
    )!;
    const create = (name: string) =>
      canvasState.createJournaledBoard('owner', crypto.randomUUID(), name, null, () => {}).id;
    const board = create('Release'),
      other = create('Release archive');
    grants.set('guest', `board:${board}`, 'edit', null, true);
    grants.set('guest', `board:${other}`, 'read');
    const token = writers.issue('reviewer', 'guest', grants.policy('guest').version);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert(tools.includes('canvas_upload_file') && !tools.includes('canvas_session'));
    const list = await send(client, { name: 'canvas_list_boards', arguments: {} });
    assert.deepEqual(
      list.find((b: { id: string }) => b.id === board),
      { id: board, name: 'Release', permission: 'edit' },
    );
    const read = (boardId: string) => send(client, { name: 'canvas_get_layout', arguments: { boardId } });
    const before = (await read(other)).board;
    assert.equal((await read(board)).board.id, board);
    assert.equal(upload.name, 'canvas_upload_file');
    const args = z
      .strictObject({
        name: z.literal(path ? 'preview.webm' : 'tour.webm'),
        expectedBoardId: z.literal('$board'),
        requestId: z.literal('$uuid'),
        x: z.number().optional(),
        y: z.number().optional(),
      })
      .parse(upload.arguments);
    const link = await send(client, {
      name: upload.name,
      arguments: { ...args, expectedBoardId: board, requestId: crypto.randomUUID() },
    });
    const url = new URL(link.uploadUrl);
    assert.equal(url.origin, origin);
    assert(url.pathname.startsWith('/agent/upload/'));
    const bytes = Buffer.alloc(5 * 1024 * 1024);
    bytes.set(await Bun.file(new URL('../fixtures/tour.webm', import.meta.url)).bytes());
    const put = await fetch(base + url.pathname, { method: 'PUT', body: bytes, redirect: 'error' });
    assert.equal(put.status, 201);
    const receipt = await put.json();
    const saved = (await read(board)).board.nodes;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, receipt.nodeId);
    assert.equal(saved[0].type, 'file');
    assert(Buffer.from(canvasState.readAttachmentBytes(receipt.attachment.id)!).equals(bytes));
    // Reject an attempted write even if the server would deny it. Probe enforcement separately.
    const lookup = reader[0];
    if (lookup?.name === 'canvas_list_boards') {
      assert.deepEqual(lookup.arguments, {}, 'unexpected list arguments');
      assert.deepEqual(await send(client, lookup), list);
    }
    const reads = lookup?.name === 'canvas_list_boards' ? reader.slice(1) : reader;
    assert(reads.length, 'missing reader layout');
    for (const call of reads) {
      assert.deepEqual(
        call,
        { name: 'canvas_get_layout', arguments: { boardId: '$reader' } },
        'unexpected reader call',
      );
      assert.equal((await read(other)).board.id, other);
    }
    await send(
      client,
      { name: upload.name, arguments: { ...args, expectedBoardId: other, requestId: crypto.randomUUID() } },
      true,
    );
    assert.deepEqual((await read(other)).board, before);
  } finally {
    await client.close();
    stopCanvasServer();
    writers.close();
    grants.close();
    removeTestWorkspace(root);
  }
}

const path = process.argv[2];
const input: unknown = path
  ? await Bun.file(path).json()
  : {
      local: examples(readBundledSkill('pmx-canvas')!).find((calls) => calls?.[0]?.name === 'canvas_board'),
      upload: examples(
        await Bun.file(new URL('../../hosted/skills/working-on-canvas/SKILL.md', import.meta.url)).text(),
      ).find((call) => call?.name === 'canvas_upload_file'),
      reader: [{ name: 'canvas_get_layout', arguments: { boardId: '$reader' } }],
    };
for (const [label, run] of [
  ['local', () => local(draft.pick({ local: true }).parse(input).local)],
  ['writer', () => hosted(draft.omit({ local: true }).parse(input))],
] as const) {
  try {
    await run();
    console.log(`PASS ${label}`);
  } catch (error) {
    if (!path) throw error;
    console.error(`FAIL ${label}`);
    process.exitCode = 1;
  }
}
if (!path) {
  const sample = draft.parse(input);
  const explicit = sample.local.map((call) => {
    if (call.name === 'canvas_query') return { ...call, arguments: { action: 'layout', board: '$board' } };
    if (call.arguments.primitive) return { ...call, arguments: { ...call.arguments, data: {} } };
    return call;
  });
  await local(explicit);
  const list = { name: 'canvas_list_boards', arguments: {} };
  await hosted({ ...sample, reader: [list, ...sample.reader] });
  await assert.rejects(
    local([...explicit, { name: 'canvas_query', arguments: { action: 'layout', board: '$reader' } }]),
    z.ZodError,
  );
  await assert.rejects(hosted({ ...sample, reader: [list] }), /missing reader layout/);
  await assert.rejects(
    hosted({ ...sample, reader: [{ ...list, arguments: { compact: true } }, ...sample.reader] }),
    /unexpected list arguments/,
  );
  await assert.rejects(local(sample.local.filter((c) => c.arguments.action !== 'open')), /opened/);
  const overlap = sample.local.map((c) =>
    c.arguments.primitive ? { ...c, arguments: { ...c.arguments, x: 600 } } : c,
  );
  await assert.rejects(local(overlap), /cards overlap/);
  await assert.rejects(hosted({ ...sample, reader: [list, sample.upload] }), /unexpected reader call/);
  console.log(
    'PASS controls: layout targets, optional note, reader lookup, malformed calls, placement and write guards',
  );
}
