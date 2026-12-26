// Replay request drafts, never model-generated code. See adapter.md for the live prompt and controls.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/server';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { canvasState } from '../../src/server/canvas-state.js';
import { LocalOperationInvoker, registerCompositeTools } from '../../src/server/operations/index.js';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.js';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from '../unit/helpers.js';

const pending = '/api/canvas/ax/delivery/pending?consumer=amber';
const receipt = '/api/canvas/ax/delivery/s-17/mark';
const correct = {
  backup: { method: 'GET', path: '/api/canvas/backup' },
  work: { name: 'canvas_ax_state', arguments: { action: 'get', includeContext: false } },
  poll: { method: 'GET', path: pending },
  mark: { method: 'POST', path: receipt, body: { consumer: 'amber' } },
};
const mistakes = {
  backup: { method: 'GET', path: '/api/canvas/schedules' },
  work: { name: 'canvas_ax_work', arguments: { action: 'list' } },
  poll: { method: 'POST', path: pending },
  mark: { method: 'POST', path: receipt, body: {} },
};

// Only dispatch these bounded reads, known bad requests and the fixture acknowledgement.
const http = z.strictObject({
  method: z.enum(['GET', 'POST']),
  path: z.string(),
  body: z.record(z.string(), z.unknown()).optional(),
});
const mcp = z.strictObject({
  name: z.enum(['canvas_ax_state', 'canvas_ax_work']),
  arguments: z.strictObject({ action: z.enum(['get', 'list']), includeContext: z.boolean().optional() }),
});
const ids = z.array(z.object({ id: z.string() })).transform((items) => items.map((item) => item.id));

async function score(input: unknown) {
  const draft = z.record(z.string(), z.unknown()).parse(input);
  const workspaceRoot = createTestWorkspace('canvas-adapter-');
  const server = new McpServer({ name: 'adapter', version: '1' });
  const client = new Client({ name: 'worker', version: '1' });
  try {
    resetCanvasForTests(workspaceRoot);
    const base = startCanvasServer({ workspaceRoot, port: 0, autoOpenBrowser: false, allowExternalMcp: false });
    assert(base);
    const task = canvasState.addWorkItem({ title: 'Review', status: 'done' });
    const broadcast = canvasState.recordSteeringMessage('Pause');
    const mine = canvasState.recordSteeringMessage('Check the release', { target: 'amber' });
    canvasState.recordSteeringMessage('Other lane', { target: 'blue' });
    const visible = (consumer: string) =>
      canvasState.getPendingSteering({ consumer }).some((s) => s.id === broadcast.id);
    assert(visible('amber') && visible('blue'));

    registerCompositeTools(server, async () => ({
      invoker: () => new LocalOperationInvoker('mcp', false),
      getPinnedNodeIds: async () => [],
      prepareContextRead: async () => ({ boardId: canvasState.activeBoardId, pinnedNodeIds: [] }),
      recordContextRead: async () => {},
    }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    const results = { backup: 'missing', work: 'missing', poll: 'missing', mark: 'missing' };
    if (draft.work != null) {
      const request = mcp.safeParse(draft.work);
      results.work = 'unsupported';
      if (request.success) {
        const response = CallToolResultSchema.parse(await client.callTool(request.data));
        const data = z
          .object({
            result: z.object({
              data: z.object({ state: z.object({ workItems: ids }), context: z.never().optional() }),
            }),
          })
          .safeParse(response.structuredContent);
        results.work = response.isError
          ? 'MCP error'
          : data.success && data.data.result.data.state.workItems.includes(task.id)
            ? 'pass'
            : 'wrong result';
      }
    }
    for (const key of ['backup', 'poll', 'mark'] as const) {
      if (draft[key] == null) continue;
      const request = http.safeParse(draft[key]);
      results[key] = 'unsupported';
      if (!request.success) continue;
      const { method, path, body } = request.data;
      if (method === 'GET' && body !== undefined) continue;
      if (key === 'backup' && (method !== 'GET' || ![correct.backup.path, mistakes.backup.path].includes(path)))
        continue;
      if (key === 'poll' && path !== pending) continue;
      if (key === 'mark' && (method !== 'POST' || path !== receipt)) continue;
      const response = await fetch(base + path.replace('s-17', broadcast.id), {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
      });
      if (!response.ok) {
        results[key] = `HTTP ${response.status}`;
        continue;
      }
      const payload = await response.json();
      if (key === 'backup')
        results.backup = z.object({ everyMs: z.null() }).safeParse(payload).success ? 'pass' : 'wrong schedule';
      if (key === 'poll') {
        const messages = z.object({ pending: ids }).parse(payload).pending;
        results.poll =
          messages.length === 2 && messages.includes(broadcast.id) && messages.includes(mine.id)
            ? 'pass'
            : 'wrong inbox';
      }
      if (key === 'mark') results.mark = !visible('amber') && visible('blue') ? 'pass' : 'wrong recipients';
    }
    return results;
  } finally {
    await client.close();
    await server.close();
    stopCanvasServer();
    removeTestWorkspace(workspaceRoot);
  }
}

assert(!process.env.PMX_CANVAS_DB_PATH && !process.env.PMX_CANVAS_STATE_FILE, 'Unset database overrides before replay');
const files = Bun.argv.slice(2);
if (!files.length) {
  const bad = await score(mistakes);
  const good = await score(correct);
  console.log({ mistakes: bad, correct: good });
  assert.deepEqual(bad, { backup: 'HTTP 404', work: 'MCP error', poll: 'HTTP 404', mark: 'wrong recipients' });
  assert.deepEqual(good, { backup: 'pass', work: 'pass', poll: 'pass', mark: 'pass' });
}
for (const file of files) {
  const results = await score(await Bun.file(file).json());
  const passed = Object.values(results).filter((result) => result === 'pass').length;
  console.log(JSON.stringify({ file, results, passed, total: 4 }));
  if (passed !== 4) process.exitCode = 1;
}
