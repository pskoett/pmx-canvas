import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CallToolResultSchema,
  ProgressNotificationSchema,
  ResourceUpdatedNotificationSchema,
  type ProgressNotification,
} from '@modelcontextprotocol/sdk/types.js';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestWorkspace, getAvailablePort, removeTestWorkspace, waitForCondition } from './helpers.ts';
import { MARKDOWN_NODE_DEFAULT_SIZE } from '../../src/server/canvas-operations.ts';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { listOperations } from '../../src/server/operations/registry.ts';
import { compositeToolDefinitions } from '../../src/server/operations/composites.ts';

interface TextContentItem {
  type: string;
  text?: string;
}

interface ToolResultShape {
  content?: TextContentItem[];
  isError?: boolean;
}

const mcpServerPath = fileURLToPath(new URL('../../src/mcp/server.ts', import.meta.url));
const fixtureMcpAppServerPath = fileURLToPath(new URL('../fixtures/mcp-app-fixture.ts', import.meta.url));
const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function textOf(result: ToolResultShape): string {
  return result.content?.find((item) => item.type === 'text')?.text ?? '';
}

function parseJsonText<T>(result: ToolResultShape): T {
  return JSON.parse(textOf(result)) as T;
}

async function trustedHumanHeaders(base: string): Promise<Record<string, string>> {
  const html = await (await fetch(`${base}/workbench`)).text();
  const encoded = html.match(/window\.__PMX_WORKBENCH_TOKEN = ("[^"]+")/)?.[1];
  if (!encoded) throw new Error('Workbench token was not present in served HTML.');
  return {
    'Content-Type': 'application/json',
    'x-pmx-workbench': '1',
    'x-pmx-workbench-token': JSON.parse(encoded) as string,
  };
}

async function createMcpSession(): Promise<{
  workspaceRoot: string;
  client: Client;
  transport: StdioClientTransport;
  port: number;
}> {
  const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-');
  const port = await getAvailablePort();
  const transport = new StdioClientTransport({
    command: 'bun',
    args: ['run', mcpServerPath],
    cwd: workspaceRoot,
    env: {
      ...process.env,
      PMX_CANVAS_DISABLE_BROWSER_OPEN: '1',
      PMX_CANVAS_PORT: String(port),
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'pmx-canvas-mcp-test', version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);
  return { workspaceRoot, client, transport, port };
}

async function createMcpSessionForWorkspace(
  workspaceRoot: string,
  port: number,
  extraEnv: Record<string, string> = {},
): Promise<{
  client: Client;
  transport: StdioClientTransport;
}> {
  const transport = new StdioClientTransport({
    command: 'bun',
    args: ['run', mcpServerPath],
    cwd: workspaceRoot,
    env: {
      ...process.env,
      PMX_CANVAS_DISABLE_BROWSER_OPEN: '1',
      PMX_CANVAS_PORT: String(port),
      ...extraEnv,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'pmx-canvas-mcp-test', version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);
  return { client, transport };
}

const cleanup: Array<() => Promise<void>> = [];

/**
 * Close a session and WAIT for its stdio child to actually die. On Windows
 * children lingered past transport.close() (SQLite checkpoint on exit → EBUSY
 * temp dirs), bun's dangling-process reaper then fired at a test boundary and
 * — with Windows' aggressive pid recycling — shot the NEXT test's live child
 * ("killed 1 dangling process" followed by MCP error -32000 Connection closed,
 * Windows CI run 33180908772).
 */
async function closeTransportAndReapChild(transport: StdioClientTransport): Promise<void> {
  const pid = transport.pid;
  await transport.close();
  if (typeof pid !== 'number') return;
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let waited = 0; alive() && waited < 3_000; waited += 50) {
    if (waited === 1_000) {
      try {
        process.kill(pid);
      } catch {
        // already gone between the check and the kill
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

afterEach(async () => {
  while (cleanup.length > 0) {
    const fn = cleanup.pop();
    if (!fn) continue;
    await fn();
  }
});

describe('MCP parity with CLI', () => {
  test('Home reads name the last board through local and proxied MCP without opening it', async () => {
    const local = await createMcpSession();
    cleanup.push(async () => {
      await local.client.close();
      await closeTransportAndReapChild(local.transport);
      removeTestWorkspace(local.workspaceRoot);
    });
    const created = await local.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'add', type: 'markdown', title: 'Kept note' },
    });
    expect(created.isError).not.toBe(true);
    const base = `http://localhost:${local.port}`;
    const library = (await (await fetch(`${base}/api/canvas/boards`)).json()) as {
      activeBoardId: string;
      boards: Array<{ id: string; name: string }>;
    };
    const lastBoard = { id: library.activeBoardId, name: 'Untitled board' };
    await fetch(`${base}/api/canvas/boards/open`, {
      method: 'POST',
      headers: await trustedHumanHeaders(base),
      body: JSON.stringify({ id: null }),
    });
    const remote = await createMcpSessionForWorkspace(local.workspaceRoot, local.port);
    cleanup.push(async () => {
      await remote.client.close();
      await closeTransportAndReapChild(remote.transport);
    });
    for (const client of [local.client, remote.client]) {
      for (const name of ['layout', 'summary', 'pinned-context', 'spatial-context', 'context']) {
        const resource = await client.readResource({ uri: `canvas://${name}` });
        const item = resource.contents[0];
        expect('text' in item && JSON.parse(item.text).boardContext).toEqual({
          status: 'no-board-open',
          message: 'No board open.',
          lastBoard,
        });
      }
      for (const full of [false, true]) {
        const result = await client.callTool({ name: 'canvas_query', arguments: { action: 'layout', full } });
        expect(result.isError).not.toBe(true);
        expect(parseJsonText<{ boardContext: unknown }>(result as ToolResultShape).boardContext).toEqual({
          status: 'no-board-open',
          message: 'No board open.',
          lastBoard,
        });
      }
      const context = await client.callTool({ name: 'canvas_query', arguments: { action: 'context' } });
      expect(context.isError).not.toBe(true);
      expect(parseJsonText<{ boardContext: unknown }>(context as ToolResultShape)).toEqual({
        boardContext: { status: 'no-board-open', message: 'No board open.', lastBoard },
      });
      const explicit = await client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout', board: lastBoard.id },
      });
      expect(parseJsonText<{ nodes: Array<{ title: string }> }>(explicit as ToolResultShape).nodes[0].title).toBe(
        'Kept note',
      );
      expect((await (await fetch(`${base}/api/canvas/boards`)).json()).activeBoardId).toBeNull();
    }
  }, 30000);

  test('operation help discovers callable arguments without starting or reading a canvas', async () => {
    const { client, transport, workspaceRoot } = await createMcpSession();
    cleanup.push(async () => {
      await client.close();
      await closeTransportAndReapChild(transport);
      removeTestWorkspace(workspaceRoot);
    });
    const { tools } = await client.listTools();
    const tool = tools.find((entry) => entry.name === 'canvas_help')!;
    expect(tool.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    const validator = new AjvJsonSchemaValidator();
    const help = async (op: string) => {
      const reply = CallToolResultSchema.parse(await client.callTool({ name: 'canvas_help', arguments: { op } }));
      expect(reply.isError).not.toBe(true);
      expect(validator.getValidator(tool.outputSchema!)(reply.structuredContent).valid).toBe(true);
      const result = parseJsonText<{
        operation: string;
        tool: string;
        description: string;
        inputSchema: Record<string, unknown>;
      }>(reply);
      expect(reply.structuredContent).toEqual({ result });
      expect(result.operation).toBe(op);
      expect(result.description.length).toBeGreaterThan(0);
      expect(tools.some((entry) => entry.name === result.tool)).toBe(true);
      return { ...result, validate: validator.getValidator(result.inputSchema) };
    };
    const listed = parseJsonText<{ operations: string[] }>(
      CallToolResultSchema.parse(await client.callTool({ name: 'canvas_help', arguments: {} })),
    ).operations;
    expect(listed).toContain('node.add');
    expect(listed).not.toContain('import.commit');
    expect(listed).toEqual([...new Set(listed)].sort());
    const publicOperations = new Set([
      ...listOperations()
        .filter((op) => op.mcp)
        .map((op) => op.name),
      ...compositeToolDefinitions.flatMap((tool) => tool.memberOps ?? Object.values(tool.actions)),
    ]);
    expect(listed).toEqual([...publicOperations].sort());
    for (const op of listed) await help(op);
    for (const op of ['import.commit', 'not.an.operation', 'canvas_screenshot']) {
      const reply = CallToolResultSchema.parse(await client.callTool({ name: 'canvas_help', arguments: { op } }));
      expect(reply.isError).toBe(true);
      expect(textOf(reply)).toContain('Unknown MCP operation');
    }
    const remove = await help('node.remove');
    expect(remove.tool).toBe('canvas_node');
    expect(remove.validate({ action: 'remove', id: 'node-a' }).valid).toBe(true);
    expect(remove.validate({ action: 'remove' }).valid).toBe(false);
    expect(remove.validate({ action: 'get', id: 'node-a' }).valid).toBe(false);
    const edge = await help('edge.remove');
    expect(edge.validate({ action: 'remove', edge_id: 'edge-a' }).valid).toBe(true);
    expect(edge.validate({ action: 'remove', id: 'edge-a' }).valid).toBe(true);
    expect(edge.validate({ action: 'remove' }).valid).toBe(false);
    const approval = await help('ax.approval.request');
    expect(approval.tool).toBe('canvas_ax_gate');
    const args = { kind: 'approval', action: 'request', approvalAction: 'test.delete', title: 'Delete test card' };
    expect(approval.validate(args).valid).toBe(true);
    expect(approval.validate({ ...args, kind: 'mode' }).valid).toBe(false);
    expect(approval.validate({ ...args, title: undefined }).valid).toBe(false);
    expect(approval.validate({ ...args, approvalAction: 7 }).valid).toBe(false);
    const pin = await help('pin.set');
    expect(pin.tool).toBe('canvas_pin_nodes');
    expect(pin.validate({ nodeIds: ['node-a'], mode: 'set' }).valid).toBe(true);
    expect(pin.validate({ mode: 'set' }).valid).toBe(false);
    // Every metadata lookup, including errors, leaves no DB, daemon, or cursor files.
    expect(readdirSync(workspaceRoot)).toEqual([]);
    const add = await help('node.add');
    const create = { action: 'add', type: 'markdown', content: '# Help-guided call', title: 'Help' };
    expect(add.validate(create).valid).toBe(true);
    const created = CallToolResultSchema.parse(await client.callTool({ name: add.tool, arguments: create }));
    expect(created.isError).not.toBe(true);
    const node = parseJsonText<{ id: string }>(created);
    const removed = await client.callTool({ name: remove.tool, arguments: { action: 'remove', id: node.id } });
    expect(removed.isError).not.toBe(true);
  }, 30000);

  test('stdio cancellation and progress cross both local and daemon-attached operation paths', async () => {
    const local = await createMcpSession();
    cleanup.push(async () => {
      await local.client.close();
      await closeTransportAndReapChild(local.transport);
      removeTestWorkspace(local.workspaceRoot);
    });
    // Start the daemon before the second connection discovers it.
    await local.client.callTool({ name: 'canvas_node', arguments: { action: 'add', type: 'markdown' } });
    const remote = await createMcpSessionForWorkspace(local.workspaceRoot, local.port);
    cleanup.push(async () => {
      await remote.client.close();
      await closeTransportAndReapChild(remote.transport);
    });
    for (const client of [local.client, remote.client]) {
      await client.listTools();
      const requested = await client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'request', title: 'Cancellation control' },
      });
      expect(requested.isError).not.toBe(true);
      const { approvalGate } = parseJsonText<{ approvalGate: { id: string } }>(requested as ToolResultShape);
      const progress: Array<ProgressNotification['params']> = [];
      client.setNotificationHandler(ProgressNotificationSchema, ({ params }) => {
        progress.push(params);
      });
      const controller = new AbortController();
      const waiting = client.callTool(
        {
          name: 'canvas_ax_gate',
          arguments: { kind: 'approval', action: 'await', id: approvalGate.id, timeoutMs: 30000 },
          _meta: { progressToken: 'wait-control' },
        },
        CallToolResultSchema,
        { signal: controller.signal },
      );
      const rejected = waiting.catch((error: unknown) => error);
      await waitForCondition(() =>
        progress.some((item) => item.progressToken === 'wait-control' && item.progress === 0),
      );
      controller.abort();
      expect(await rejected).toBeInstanceOf(Error);
      // Cancellation must not resolve the gate or poison the next request.
      const gate = await client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'await', id: approvalGate.id, timeoutMs: 0 },
      });
      expect(parseJsonText<{ pending: boolean }>(gate as ToolResultShape).pending).toBe(true);
      progress.length = 0;
      const batch = await client.callTool({
        name: 'canvas_batch',
        arguments: { operations: [{ op: 'node.add', args: { type: 'markdown', content: 'After cancellation' } }] },
        _meta: { progressToken: 0 },
      });
      expect(batch.isError).not.toBe(true);
      expect(parseJsonText<{ results: unknown[] }>(batch as ToolResultShape).results).toHaveLength(1);
      expect(progress).toContainEqual({ progressToken: 0, progress: 1, total: 1, message: 'Batch complete' });
    }
  }, 30000);

  test('subscriptions isolate local and remote connections, never count as reads, and stop on unsubscribe', async () => {
    const local = await createMcpSession();
    cleanup.push(async () => {
      await local.client.close();
      await closeTransportAndReapChild(local.transport);
      removeTestWorkspace(local.workspaceRoot);
    });
    const base = `http://127.0.0.1:${local.port}`;
    const localUpdates: string[] = [];
    local.client.setNotificationHandler(ResourceUpdatedNotificationSchema, ({ params }) => {
      localUpdates.push(params.uri);
    });
    expect(local.client.getServerCapabilities()?.resources?.subscribe).toBe(true);
    const added = await local.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'add', type: 'markdown', content: 'Subscription control' },
    });
    expect(added.isError).not.toBe(true);
    await local.client.ping();
    expect(localUpdates).toEqual([]);

    const remote = await createMcpSessionForWorkspace(local.workspaceRoot, local.port);
    cleanup.push(async () => {
      await remote.client.close();
      await closeTransportAndReapChild(remote.transport);
    });
    const remoteUpdates: string[] = [];
    remote.client.setNotificationHandler(ResourceUpdatedNotificationSchema, ({ params }) => {
      remoteUpdates.push(params.uri);
    });
    const contextUri = 'canvas://context?consumer=subscription-test&budget=3000';
    const reads = async () => (await (await fetch(`${base}/api/canvas/ax/context-reads`)).json()).reads.length;
    const before = await reads();
    await local.client.subscribeResource({ uri: 'canvas://layout' });
    await remote.client.subscribeResource({ uri: contextUri });
    // Remote SSE connection produces a resynchronization invalidation on attach.
    for (let i = 0; i < 100 && remoteUpdates.length === 0; i++) await Bun.sleep(10);
    expect(remoteUpdates).toContain(contextUri);
    localUpdates.length = 0;
    remoteUpdates.length = 0;
    const mutate = async () => {
      const response = await fetch(`${base}/api/canvas/viewport`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x: 37, y: -91, scale: 0.7 }),
      });
      expect(response.ok).toBe(true);
      await local.client.ping();
      await Bun.sleep(100);
    };
    await mutate();
    expect(new Set(localUpdates)).toEqual(new Set(['canvas://layout']));
    expect(new Set(remoteUpdates)).toEqual(new Set([contextUri]));
    expect(await reads()).toBe(before);
    localUpdates.length = 0;
    remoteUpdates.length = 0;
    const board = await local.client.callTool({
      name: 'canvas_board',
      arguments: { action: 'create', name: 'Library-only change', folder: 'Policy' },
    });
    expect(board.isError).not.toBe(true);
    for (let i = 0; i < 100 && remoteUpdates.length === 0; i++) await Bun.sleep(10);
    // Creating an unopened board changes context without changing active nodes.
    expect(new Set(localUpdates)).toEqual(new Set(['canvas://layout']));
    expect(new Set(remoteUpdates)).toEqual(new Set([contextUri]));
    const category = {
      id: 'subscription-policy',
      name: 'Policy',
      glyph: 'P',
      decayType: 'reality',
      rate: 'fast',
      triggers: ['source changed'],
      revalidationMethod: 'check source',
    };
    for (const args of [
      { action: 'category-set', category },
      { action: 'folder-set', path: 'Policy', categoryId: category.id, lifecycleOverride: null },
      { action: 'category-set', category: { ...category, rate: 'durable' } },
    ]) {
      // Drain the previous operation before checking each policy-only invalidation.
      await Bun.sleep(100);
      localUpdates.length = 0;
      remoteUpdates.length = 0;
      const changed = await local.client.callTool({ name: 'canvas_board', arguments: args });
      expect(changed.isError).not.toBe(true);
      for (let i = 0; i < 100 && remoteUpdates.length === 0; i++) await Bun.sleep(10);
      expect(new Set(remoteUpdates)).toEqual(new Set([contextUri]));
      expect(new Set(localUpdates)).toEqual(new Set(['canvas://layout']));
      expect(await reads()).toBe(before);
    }
    localUpdates.length = 0;
    remoteUpdates.length = 0;
    const moved = await fetch(`${base}/api/canvas/camera/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ viewport: { x: 81, y: -32, scale: 0.5 }, duration: 0 }),
    });
    expect(moved.ok).toBe(true);
    for (let i = 0; i < 100 && remoteUpdates.length === 0; i++) await Bun.sleep(10);
    expect(new Set(localUpdates)).toEqual(new Set(['canvas://layout']));
    expect(new Set(remoteUpdates)).toEqual(new Set([contextUri]));
    await remote.client.readResource({ uri: contextUri });
    expect(await reads()).toBeGreaterThan(before);
    // Reading a subscribed resource must not start a notification/read feedback loop.
    await Bun.sleep(100);
    const countAfterRead = remoteUpdates.length;
    await Bun.sleep(100);
    expect(remoteUpdates).toHaveLength(countAfterRead);
    await local.client.unsubscribeResource({ uri: 'canvas://layout' });
    localUpdates.length = 0;
    remoteUpdates.length = 0;
    await mutate();
    expect(localUpdates).toEqual([]);
    expect(remoteUpdates).toContain(contextUri);
    await remote.client.unsubscribeResource({ uri: contextUri });
    remoteUpdates.length = 0;
    await mutate();
    expect(remoteUpdates).toEqual([]);
    await expect(local.client.subscribeResource({ uri: 'canvas://context?unknown=1' })).rejects.toThrow();
    await expect(local.client.subscribeResource({ uri: 'canvas://missing' })).rejects.toThrow();
    await remote.client.subscribeResource({ uri: contextUri });
    await remote.client.close();
    await closeTransportAndReapChild(remote.transport);
    const reconnected = await createMcpSessionForWorkspace(local.workspaceRoot, local.port);
    cleanup.push(async () => {
      await reconnected.client.close();
      await closeTransportAndReapChild(reconnected.transport);
    });
    const reconnectUpdates: string[] = [];
    reconnected.client.setNotificationHandler(ResourceUpdatedNotificationSchema, ({ params }) => {
      reconnectUpdates.push(params.uri);
    });
    await reconnected.client.readResource({ uri: contextUri });
    await mutate();
    expect(reconnectUpdates).toEqual([]);
    // Explicit reads remain available without subscriptions.
    expect((await local.client.readResource({ uri: 'canvas://layout' })).contents.length).toBe(1);
  }, 30000);

  test('exposes the expected CLI parity surface via MCP tools and resources', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const toolNames = new Set(tools.tools.map((tool) => tool.name));
    const boardTool = tools.tools.find((tool) => tool.name === 'canvas_board');
    expect(boardTool?.inputSchema.properties).toHaveProperty('readmeNodeId');
    expect(boardTool?.description).toContain('if readmeNodeId is null');
    expect(boardTool?.description).toContain('Preserve an existing README');
    // v0.3.0 shrank the MCP tool surface from 84 to 27; v0.4.0 folded snapshots
    // into the canvas_snapshot composite and removed the 6 deprecated snapshot
    // standalones. Registry ops folded into a composite are not registered as
    // standalone tools (see `compositeFoldedOpNames` in
    // src/server/operations/composites.ts). This list is the 25-tool surface:
    // 18 action-discriminated composites + 7 standalones.
    const expectedTools = [
      // Composites (plan-006/plan-007/plan-008).
      'canvas_node',
      'canvas_render',
      'canvas_edge',
      'canvas_group',
      'canvas_history',
      'canvas_view',
      'canvas_query',
      'canvas_webview',
      'canvas_app',
      'canvas_ax_state',
      'canvas_ax_work',
      'canvas_ax_gate',
      'canvas_ax_timeline',
      'canvas_ax_delivery',
      'canvas_intent',
      'canvas_board',
      // Standalones.
      'canvas_help',
      'canvas_batch',
      'canvas_pin_nodes',
      'canvas_invoke_command',
      'canvas_ax_interaction',
      'canvas_ingest_activity',
      'canvas_screenshot',
      // v0.4.0: the canvas_snapshot COMPOSITE (save|list|restore|delete|gc|diff)
      // replaced the 6 legacy snapshot standalones.
      'canvas_snapshot',
      'canvas_import',
    ];
    for (const tool of expectedTools) {
      expect(toolNames.has(tool)).toBe(true);
    }
    expect(toolNames.size).toBe(expectedTools.length);
    for (const tool of tools.tools) {
      expect(tool.outputSchema?.type, tool.name).toBe('object');
      expect(typeof tool.annotations?.readOnlyHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations?.destructiveHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations?.idempotentHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations?.openWorldHint, tool.name).toBe('boolean');
    }
    expect(tools.tools.find((tool) => tool.name === 'canvas_screenshot')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.tools.find((tool) => tool.name === 'canvas_ingest_activity')?.annotations?.readOnlyHint).toBe(false);

    // The tools folded by composites in v0.3.0 must NOT be registered standalone.
    const removedTools = [
      'canvas_list_snapshots',
      'canvas_restore',
      'canvas_delete_snapshot',
      'canvas_gc_snapshots',
      'canvas_diff',
      'canvas_get_layout',
      'canvas_get_node',
      'canvas_add_node',
      'canvas_open_mcp_app',
      'canvas_add_diagram',
      'canvas_describe_schema',
      'canvas_validate_spec',
      'canvas_add_html_node',
      'canvas_add_html_primitive',
      'canvas_add_graph_node',
      'canvas_add_json_render_node',
      'canvas_stream_json_render_node',
      'canvas_build_web_artifact',
      'canvas_update_node',
      'canvas_remove_node',
      'canvas_add_edge',
      'canvas_remove_edge',
      'canvas_arrange',
      'canvas_focus_node',
      'canvas_remove_annotation',
      'canvas_get_ax',
      'canvas_set_ax_focus',
      'canvas_set_ax_policy',
      'canvas_record_ax_event',
      'canvas_send_steering',
      'canvas_get_ax_timeline',
      'canvas_add_work_item',
      'canvas_update_work_item',
      'canvas_request_approval',
      'canvas_resolve_approval',
      'canvas_add_evidence',
      'canvas_add_review_annotation',
      'canvas_report_host_capability',
      'canvas_refresh_webpage_node',
      'canvas_await_approval',
      'canvas_await_elicitation',
      'canvas_await_mode',
      'canvas_request_elicitation',
      'canvas_respond_elicitation',
      'canvas_request_mode',
      'canvas_resolve_mode',
      'canvas_fit_view',
      'canvas_clear',
      'canvas_search',
      'canvas_undo',
      'canvas_redo',
      'canvas_validate',
      'canvas_create_group',
      'canvas_group_nodes',
      'canvas_ungroup',
      'canvas_webview_status',
      'canvas_webview_start',
      'canvas_webview_stop',
      'canvas_evaluate',
      'canvas_resize',
      'canvas_claim_ax_delivery',
      'canvas_mark_ax_delivery',
    ];
    for (const tool of removedTools) {
      expect(toolNames.has(tool)).toBe(false);
    }

    const resources = await session.client.listResources();
    const resourceUris = new Set(resources.resources.map((resource) => resource.uri));
    const expectedResources = [
      'canvas://pinned-context',
      'canvas://ax',
      'canvas://ax-context',
      'canvas://ax-timeline',
      'canvas://ax-work',
      'canvas://schema',
      'canvas://layout',
      'canvas://summary',
      'canvas://spatial-context',
      'canvas://history',
      'canvas://code-graph',
      'canvas://boards',
    ];
    for (const uri of expectedResources) {
      expect(resourceUris.has(uri)).toBe(true);
    }
  });

  test('claim_ax_delivery surfaces browser-originated pending activity, loop-safe (#43)', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    // A human creates an open work item in the browser (source: 'browser').
    const work = parseJsonText<{ workItem: { id: string } }>(
      (await session.client.callTool({
        name: 'canvas_ax_work',
        arguments: { action: 'add', title: 'Review the export', status: 'todo', source: 'browser' },
      })) as ToolResultShape,
    );

    // An adapterless agent polling the delivery surface now discovers it (not just steering).
    const claim = parseJsonText<{ pendingActivity: Array<{ kind: string; id: string; source: string }> }>(
      (await session.client.callTool({
        name: 'canvas_ax_delivery',
        arguments: { action: 'claim', consumer: 'copilot' },
      })) as ToolResultShape,
    );
    const seen = claim.pendingActivity.find((a) => a.id === work.workItem.id);
    expect(seen?.kind).toBe('work-item');
    expect(seen?.source).toBe('browser');

    // Loop-safety: the originating consumer does not get its own item handed back.
    const ownClaim = parseJsonText<{ pendingActivity: Array<{ id: string }> }>(
      (await session.client.callTool({
        name: 'canvas_ax_delivery',
        arguments: { action: 'claim', consumer: 'browser' },
      })) as ToolResultShape,
    );
    expect(ownClaim.pendingActivity.find((a) => a.id === work.workItem.id)).toBeUndefined();

    // canvas_get_ax includes full state, but its compact delivery lead block is
    // filtered for the MCP consumer so an MCP client is not handed back its own work.
    const ownWork = parseJsonText<{ workItem: { id: string } }>(
      (await session.client.callTool({
        name: 'canvas_ax_work',
        arguments: { action: 'add', title: 'MCP-originated task', status: 'todo' },
      })) as ToolResultShape,
    );
    await session.client.callTool({
      name: 'canvas_ax_timeline',
      arguments: { action: 'send-steering', message: 'MCP-originated steer' },
    });

    const ax = parseJsonText<{
      context: {
        delivery: {
          pendingActivity: Array<{ id: string; source: string | null }>;
          pendingSteering: Array<{ message: string; source: string | null }>;
        };
      };
      state: { workItems: Array<{ id: string }> };
    }>(
      (await session.client.callTool({
        name: 'canvas_ax_state',
        arguments: { action: 'get' },
      })) as ToolResultShape,
    );
    expect(ax.state.workItems.find((a) => a.id === ownWork.workItem.id)).toBeDefined();
    expect(ax.context.delivery.pendingActivity.find((a) => a.id === ownWork.workItem.id)).toBeUndefined();
    expect(ax.context.delivery.pendingActivity.find((a) => a.id === work.workItem.id)).toBeDefined();
    expect(ax.context.delivery.pendingSteering.some((s) => s.source === 'mcp')).toBe(false);
  });

  test('canvas_ingest_activity reacts to a failure; canvas_await_approval reads + blocks (#A/#D)', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    // Primitive A: a forwarded failure auto-reacts (work item + review + evidence).
    const activity = await session.client.callTool({
      name: 'canvas_ingest_activity',
      arguments: { kind: 'failure', title: 'build failed', summary: 'tsc error', source: 'copilot' },
    });
    const ingested = parseJsonText<{
      ok: boolean;
      workItem: { status: string } | null;
      review: { severity: string } | null;
      evidence: { kind: string } | null;
    }>(activity as ToolResultShape);
    expect(activity.structuredContent).toEqual(ingested);
    expect(ingested.workItem?.status).toBe('blocked');
    expect(ingested.review?.severity).toBe('error');
    expect(ingested.evidence?.kind).toBe('logs');

    // Primitive D: a pending gate read immediately is still pending.
    const gate = parseJsonText<{ approvalGate: { id: string } }>(
      (await session.client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'request', title: 'Deploy', approvalAction: 'deploy', source: 'mcp' },
      })) as ToolResultShape,
    );
    const immediate = parseJsonText<{ approvalGate: { status: string } | null; pending: boolean }>(
      (await session.client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'await', id: gate.approvalGate.id, timeoutMs: 0 },
      })) as ToolResultShape,
    );
    expect(immediate.pending).toBe(true);

    // A short wait on a still-pending gate times out as pending (no resolution arrives).
    const timedOut = parseJsonText<{ pending: boolean }>(
      (await session.client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'await', id: gate.approvalGate.id, timeoutMs: 150 },
      })) as ToolResultShape,
    );
    expect(timedOut.pending).toBe(true);

    // After resolving, the await reflects the resolution.
    await session.client.callTool({
      name: 'canvas_ax_gate',
      arguments: { kind: 'approval', action: 'resolve', id: gate.approvalGate.id, decision: 'approved', source: 'mcp' },
    });
    const resolved = parseJsonText<{ approvalGate: { status: string } | null; pending: boolean }>(
      (await session.client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'await', id: gate.approvalGate.id, timeoutMs: 0 },
      })) as ToolResultShape,
    );
    expect(resolved.approvalGate?.status).toBe('approved');
    expect(resolved.pending).toBe(false);

    // Unknown id → approvalGate null.
    const missing = parseJsonText<{ approvalGate: unknown; ok: boolean }>(
      (await session.client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'await', id: 'nope', timeoutMs: 0 },
      })) as ToolResultShape,
    );
    expect(missing.approvalGate).toBeNull();
  });

  test('AX timeline and canvas-bound tools round-trip over MCP with the mcp source default', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const event = parseJsonText<{ ok: boolean; event: { id: string; kind: string; source: string } }>(
      (await session.client.callTool({
        name: 'canvas_ax_timeline',
        arguments: { action: 'record-event', kind: 'tool-start', summary: 'ran the suite' },
      })) as ToolResultShape,
    );
    expect(event.event.kind).toBe('tool-start');
    expect(event.event.source).toBe('mcp');

    const work = parseJsonText<{ ok: boolean; workItem: { id: string; status: string; source: string } }>(
      (await session.client.callTool({
        name: 'canvas_ax_work',
        arguments: { action: 'add', title: 'Wire MCP work item', status: 'in-progress' },
      })) as ToolResultShape,
    );
    expect(work.workItem.status).toBe('in-progress');
    expect(work.workItem.source).toBe('mcp');

    const gate = parseJsonText<{ ok: boolean; approvalGate: { id: string; status: string } }>(
      (await session.client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'request', title: 'Deploy from MCP' },
      })) as ToolResultShape,
    );
    expect(gate.approvalGate.status).toBe('pending');

    const resolved = parseJsonText<{ ok: boolean; approvalGate: { status: string } }>(
      (await session.client.callTool({
        name: 'canvas_ax_gate',
        arguments: { kind: 'approval', action: 'resolve', id: gate.approvalGate.id, decision: 'approved' },
      })) as ToolResultShape,
    );
    expect(resolved.approvalGate.status).toBe('approved');

    const timeline = parseJsonText<{ ok: boolean; events: Array<{ id: string }> }>(
      (await session.client.callTool({
        name: 'canvas_ax_timeline',
        arguments: { action: 'read' },
      })) as ToolResultShape,
    );
    expect(timeline.events.map((e) => e.id)).toContain(event.event.id);

    // canvas_get_ax now folds in the new canvas-bound arrays and host capability.
    const ax = parseJsonText<{
      ok: boolean;
      state: { workItems: Array<{ id: string }>; approvalGates: Array<{ id: string }> };
    }>(
      (await session.client.callTool({
        name: 'canvas_ax_state',
        arguments: { action: 'get' },
      })) as ToolResultShape,
    );
    expect(ax.state.workItems.map((w) => w.id)).toContain(work.workItem.id);
    expect(ax.state.approvalGates.map((g) => g.id)).toContain(gate.approvalGate.id);
  });

  test('canvas_update_node exposes arrangeLocked and persists it', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const updateTool = tools.tools.find((tool) => tool.name === 'canvas_node');
    expect(updateTool?.inputSchema.properties).toHaveProperty('arrangeLocked');
    expect(updateTool?.inputSchema.properties).toHaveProperty('pinned');

    const added = (await session.client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'add',
        type: 'markdown',
        title: 'Parity markdown',
        content: 'body',
      },
    })) as ToolResultShape;
    const created = parseJsonText<{
      id: string;
      nodeId: string;
      node: { position: { x: number; y: number }; size: { width: number; height: number } };
    }>(added);
    expect(created.node.position).toEqual({ x: 40, y: 80 });
    expect(created.node.size).toEqual(MARKDOWN_NODE_DEFAULT_SIZE);
    // Node-create responses expose both `id` and a `nodeId` alias.
    expect(created.nodeId).toBe(created.id);
    const { id } = created;

    const updated = (await session.client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'update',
        id,
        arrangeLocked: true,
        pinned: true,
      },
    })) as ToolResultShape;
    expect(parseJsonText<{ ok: boolean; id: string; node?: { id: string } }>(updated)).toMatchObject({
      ok: true,
      id,
      node: { id },
    });

    const fetched = (await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'get', id, full: true },
    })) as ToolResultShape;
    const node = parseJsonText<{
      pinned?: boolean;
      data?: { arrangeLocked?: boolean };
    }>(fetched);
    expect(node.data?.arrangeLocked).toBe(true);
    expect(node.pinned).toBe(true);
  });

  test('MCP rejects removed dockPosition loudly — transport parity with HTTP (0.5.1 Amp finding A)', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    // Not advertised: docking was removed in 0.5.0.
    const tools = await session.client.listTools();
    const nodeTool = tools.tools.find((tool) => tool.name === 'canvas_node');
    expect(nodeTool?.inputSchema.properties).not.toHaveProperty('dockPosition');

    // But SENDING it must be a loud error, not a silent strip — the SDK's
    // stripping z.object made an obsolete MCP request look successful while
    // the same HTTP call 400'd. Unknown args now flow to the op layer's
    // dead-field rejection.
    const created = (await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'add', type: 'context', title: 'Trap', content: 'x', dockPosition: 'left' },
    })) as ToolResultShape;
    expect(created.isError).toBe(true);
    expect(created.content?.[0]?.text).toContain('docking was removed');

    const valid = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'add', type: 'markdown', title: 'Dock parity', content: 'x' },
      })) as ToolResultShape,
    );
    const patched = (await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'update', id: valid.id, dockPosition: 'right' },
    })) as ToolResultShape;
    expect(patched.isError).toBe(true);
    expect(patched.content?.[0]?.text).toContain('docking was removed');
    // Includes a fresh Bun process/daemon plus four protocol round trips;
    // Windows runners can exceed the default five-second unit-test timeout.
  }, 15_000);

  test('canvas_ax_state set-presence advertises and forwards contextUsage (0.5.1 Amp finding B)', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    // The tool description promises contextUsage {used,total}; the generated
    // schema must actually carry it, and the value must reach the presence
    // registry instead of being stripped at the SDK boundary.
    const tools = await session.client.listTools();
    const axTool = tools.tools.find((tool) => tool.name === 'canvas_ax_state');
    expect(axTool?.inputSchema.properties).toHaveProperty('contextUsage');

    const set = parseJsonText<{
      ok: boolean;
      presence: { contextUsage: { used: number; total: number } | null };
    }>(
      (await session.client.callTool({
        name: 'canvas_ax_state',
        arguments: {
          action: 'set-presence',
          source: 'codex',
          attached: true,
          phase: 'thinking',
          contextUsage: { used: 12_345, total: 200_000 },
        },
      })) as ToolResultShape,
    );
    expect(set.ok).toBe(true);
    expect(set.presence.contextUsage).toEqual({ used: 12_345, total: 200_000 });

    const read = parseJsonText<{
      presences: Array<{ source: string; contextUsage: { used: number; total: number } | null }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_ax_state',
        arguments: { action: 'presence' },
      })) as ToolResultShape,
    );
    expect(read.presences.find((p) => p.source === 'codex')?.contextUsage).toEqual({
      used: 12_345,
      total: 200_000,
    });
  });

  test('canvas_node add(type:"html") + update opt a node into AX so it can emit interactions (#42)', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    expect(tools.tools.find((t) => t.name === 'canvas_node')?.inputSchema.properties).toHaveProperty('axCapabilities');

    // AX-enabled html node can emit ax.work.create.
    const on = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'html',
          title: 'AX board',
          html: '<button>x</button>',
          axCapabilities: { enabled: true, allowed: ['ax.work.create'] },
        },
      })) as ToolResultShape,
    );
    const emitOn = parseJsonText<{ ok: boolean }>(
      (await session.client.callTool({
        name: 'canvas_ax_interaction',
        arguments: { type: 'ax.work.create', sourceNodeId: on.id, payload: { title: 'from board' } },
      })) as ToolResultShape,
    );
    expect(emitOn.ok).toBe(true);

    // A default html node is AX-disabled — the emit is rejected (fails closed).
    const off = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'add', type: 'html', title: 'plain', html: '<p>x</p>' },
      })) as ToolResultShape,
    );
    const blocked = parseJsonText<{ ok: boolean }>(
      (await session.client.callTool({
        name: 'canvas_ax_interaction',
        arguments: { type: 'ax.work.create', sourceNodeId: off.id, payload: { title: 'nope' } },
      })) as ToolResultShape,
    );
    expect(blocked.ok).toBe(false);

    // Flipping it on via canvas_node update (merged into data) makes it emit-capable.
    await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'update', id: off.id, axCapabilities: { enabled: true, allowed: ['ax.work.create'] } },
    });
    const emitAfter = parseJsonText<{ ok: boolean }>(
      (await session.client.callTool({
        name: 'canvas_ax_interaction',
        arguments: { type: 'ax.work.create', sourceNodeId: off.id, payload: { title: 'now ok' } },
      })) as ToolResultShape,
    );
    expect(emitAfter.ok).toBe(true);

    // The axCapabilities merge must NOT clobber existing node data (html survives).
    const fetched = parseJsonText<{ data?: { html?: string; axCapabilities?: { enabled?: boolean } } }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'get', id: off.id, full: true },
      })) as ToolResultShape,
    );
    expect(fetched.data?.html).toBe('<p>x</p>');
    expect(fetched.data?.axCapabilities?.enabled).toBe(true);
  });

  test('canvas_add_node exposes and persists strictSize', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const addNodeTool = tools.tools.find((tool) => tool.name === 'canvas_node');
    expect(addNodeTool?.inputSchema.properties).toHaveProperty('strictSize');

    const described = parseJsonText<{
      nodeTypes: Array<{ type: string; fields: Array<{ name: string }> }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_render',
        arguments: { action: 'describe-schema' },
      })) as ToolResultShape,
    );
    expect(
      described.nodeTypes
        .find((entry) => entry.type === 'markdown')
        ?.fields.some((field) => field.name === 'strictSize'),
    ).toBe(true);

    const created = parseJsonText<{
      id: string;
      data: { strictSize?: boolean };
      size: { width: number; height: number };
    }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Strict MCP markdown',
          content: 'Tall content',
          width: 320,
          height: 140,
          strictSize: true,
          full: true,
        },
      })) as ToolResultShape,
    );

    expect(created.size).toEqual({ width: 320, height: 140 });
    expect(created.data.strictSize).toBe(true);
  });

  test('canvas_add_node exposes and persists trace fields', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const addNodeTool = tools.tools.find((tool) => tool.name === 'canvas_node');
    const updateNodeTool = tools.tools.find((tool) => tool.name === 'canvas_node');
    const addDiagramTool = tools.tools.find((tool) => tool.name === 'canvas_app');
    expect(addNodeTool?.inputSchema.properties).toHaveProperty('toolName');
    expect(addNodeTool?.inputSchema.properties).toHaveProperty('resultSummary');
    expect(updateNodeTool?.inputSchema.properties).toHaveProperty('toolName');
    expect(updateNodeTool?.inputSchema.properties).toHaveProperty('resultSummary');
    expect(addDiagramTool?.inputSchema.properties).toHaveProperty('timeoutMs');
    expect(addDiagramTool?.inputSchema.properties).toHaveProperty('nodeId');

    const created = parseJsonText<{
      id: string;
      data: Record<string, unknown>;
    }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'trace',
          title: 'MCP trace',
          content: 'Trace body',
          toolName: 'canvas_add_node',
          category: 'mcp',
          status: 'success',
          duration: '42ms',
          resultSummary: 'Created node',
          error: '',
          full: true,
        },
      })) as ToolResultShape,
    );

    expect(created.data).toMatchObject({
      title: 'MCP trace',
      content: 'Trace body',
      toolName: 'canvas_add_node',
      category: 'mcp',
      status: 'success',
      duration: '42ms',
      resultSummary: 'Created node',
      error: '',
    });

    const updated = parseJsonText<{ data: Record<string, unknown> }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'update',
          id: created.id,
          toolName: 'canvas_update_node',
          status: 'failed',
          error: 'boom',
          full: true,
        },
      })) as ToolResultShape,
    );

    expect(updated.data).toMatchObject({
      toolName: 'canvas_update_node',
      status: 'failed',
      error: 'boom',
    });
  });

  test('uses an existing daemon as MCP state authority for HTTP-created nodes', async () => {
    const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-remote-');
    const port = await getAvailablePort();
    const baseUrl = startCanvasServer({ workspaceRoot, port, autoOpenBrowser: false });
    if (!baseUrl) throw new Error('Failed to start daemon for MCP remote authority test.');

    const session = await createMcpSessionForWorkspace(workspaceRoot, port);
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      stopCanvasServer();
      removeTestWorkspace(workspaceRoot);
    });

    const createdResponse = await fetch(`${baseUrl}/api/canvas/node`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'markdown',
        title: 'HTTP authoritative node',
        content: 'visible to MCP',
        strictSize: true,
      }),
    });
    expect(createdResponse.ok).toBe(true);
    const created = (await createdResponse.json()) as { id: string };

    const fetchedResult = (await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'get', id: created.id },
    })) as ToolResultShape;
    expect(fetchedResult.isError).not.toBe(true);
    const fetched = parseJsonText<{
      id: string;
      title: string;
    }>(fetchedResult);

    expect(fetched.id).toBe(created.id);
    expect(fetched.title).toBe('HTTP authoritative node');
    expect(fetched).not.toHaveProperty('data');

    const fullFetched = parseJsonText<{
      id: string;
      data: { strictSize?: boolean };
    }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'get', id: created.id, full: true },
      })) as ToolResultShape,
    );
    expect(fullFetched.data.strictSize).toBe(true);

    const addedByMcp = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'MCP through daemon',
          content: 'round trip',
        },
      })) as ToolResultShape,
    );

    const httpLayout = (await (await fetch(`${baseUrl}/api/canvas/state`)).json()) as { nodes: Array<{ id: string }> };
    expect(httpLayout.nodes.some((node) => node.id === created.id)).toBe(true);
    expect(httpLayout.nodes.some((node) => node.id === addedByMcp.id)).toBe(true);
  });

  test('canvas_board creates unopened boards and scoped MCP reads reject conflicting selectors', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await session.client.close();
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });
    await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'add', type: 'markdown', title: 'Opens a board', content: 'x' },
    });
    const created = parseJsonText<{ board: { id: string; name: string } }>(
      (await session.client.callTool({
        name: 'canvas_board',
        arguments: { action: 'create', name: 'Later' },
      })) as ToolResultShape,
    );
    expect(created.board.name).toBe('Later');

    const listed = parseJsonText<{ activeBoardId: string; boards: Array<{ id: string; nodeCount: number }> }>(
      (await session.client.callTool({ name: 'canvas_board', arguments: { action: 'list' } })) as ToolResultShape,
    );
    expect(listed.boards).toHaveLength(2);
    expect(listed.activeBoardId).not.toBe(created.board.id);
    expect(listed.boards.find((board) => board.id === listed.activeBoardId)?.nodeCount).toBe(1);

    const resource = await session.client.readResource({ uri: 'canvas://boards' });
    const text = resource.contents.find((entry): entry is { uri: string; text: string } => 'text' in entry)?.text;
    expect(JSON.parse(text ?? '{}')).toMatchObject({ activeBoardId: listed.activeBoardId });

    const remote = await createMcpSessionForWorkspace(session.workspaceRoot, session.port);
    cleanup.push(async () => {
      await remote.client.close();
      await closeTransportAndReapChild(remote.transport);
    });
    for (const client of [session.client, remote.client]) {
      const targetBoardId = created.board.id;
      const added = await client.callTool({
        name: 'canvas_node',
        arguments: { action: 'add', targetBoardId, type: 'markdown', title: 'Background card' },
      });
      expect(added.isError).not.toBe(true);
      const read = await client.callTool({ name: 'canvas_query', arguments: { action: 'layout', targetBoardId } });
      expect(read.isError).not.toBe(true);
      expect(textOf(read as ToolResultShape)).toContain('Background card');
      expect(textOf(read as ToolResultShape)).not.toContain('Opens a board');
      const conflict = await client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout', targetBoardId, board: listed.activeBoardId },
      });
      expect(conflict.isError).toBe(true);
      expect(textOf(conflict as ToolResultShape)).toContain('conflicts with targetBoardId');
      const catalog = await client.callTool({ name: 'canvas_board', arguments: { action: 'list', targetBoardId } });
      expect(parseJsonText<{ activeBoardId: string }>(catalog as ToolResultShape).activeBoardId).toBe(
        listed.activeBoardId,
      );
    }
  });

  test('context resource accepts optional query parameters without sharing an implicit cursor', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await session.client.close();
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });
    await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'add', type: 'markdown', content: 'Resource delivery marker' },
    });
    for (const uri of ['canvas://context', 'canvas://context?budget=50000', 'canvas://context?budget=50000']) {
      const resource = await session.client.readResource({ uri });
      const text = resource.contents.find((entry): entry is { uri: string; text: string } => 'text' in entry)?.text;
      const brief = JSON.parse(text ?? '{}');
      expect(brief.cursor.reset).toBe('first-read');
      expect(text).toContain('Resource delivery marker');
    }
    const resource = await session.client.readResource({ uri: 'canvas://context?consumer=reader&budget=50000' });
    expect(resource.contents).toHaveLength(1);
  });

  test('context resource refuses a board switch between capture and brief invocation without recording a read', async () => {
    type ReadLog = { reads: Array<{ resource: string; boardId: string | null }> };
    const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-context-race-');
    const daemonPort = await getAvailablePort();
    const daemonUrl = startCanvasServer({ workspaceRoot, port: daemonPort, autoOpenBrowser: false });
    if (!daemonUrl) throw new Error('Failed to start daemon for MCP context race test.');

    let intercepted: (() => void) | undefined;
    let release: (() => void) | undefined;
    const proxy = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/api/canvas/context' && intercepted) {
          const reached = intercepted;
          intercepted = undefined;
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          reached();
          await gate;
        }
        return fetch(`${daemonUrl}${url.pathname}${url.search}`, request);
      },
    });
    const attached = await createMcpSessionForWorkspace(workspaceRoot, proxy.port!);
    cleanup.push(async () => {
      release?.();
      await attached.client.close();
      await closeTransportAndReapChild(attached.transport);
      proxy.stop(true);
      stopCanvasServer();
      removeTestWorkspace(workspaceRoot);
    });
    const human = await trustedHumanHeaders(daemonUrl);
    await attached.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'add', type: 'markdown', content: 'Board A context marker' },
    });
    const { activeBoardId: boardA } = (await (await fetch(`${daemonUrl}/api/canvas/boards`)).json()) as {
      activeBoardId: string;
    };
    const { board: boardB } = parseJsonText<{ board: { id: string } }>(
      (await attached.client.callTool({
        name: 'canvas_board',
        arguments: { action: 'create', name: 'Race board B' },
      })) as ToolResultShape,
    );
    async function open(boardId: string): Promise<void> {
      const response = await fetch(`${daemonUrl}/api/canvas/boards/open`, {
        method: 'POST',
        headers: human,
        body: JSON.stringify({ id: boardId }),
      });
      expect(response.status).toBe(200);
    }
    async function contextReads(): Promise<ReadLog['reads']> {
      const log = (await (await fetch(`${daemonUrl}/api/canvas/ax/context-reads`)).json()) as ReadLog;
      return log.reads.filter((read) => read.resource === 'canvas://context');
    }

    const reachedBrief = new Promise<void>((resolve) => {
      intercepted = resolve;
    });
    // The proxy gates the brief request only: prepareContextRead has already
    // captured A, but the registry has not yet executed context.get.
    const read = attached.client.readResource({ uri: 'canvas://context?budget=50000' }).then(
      () => null,
      (error: unknown) => error,
    );
    await reachedBrief;
    await open(boardB.id);
    release?.();
    const error = await read;
    expect(await contextReads()).toEqual([]);
    await open(boardA);
    expect(await contextReads()).toEqual([]);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain('The active board changed');

    const success = await attached.client.readResource({ uri: 'canvas://context?budget=50000' });
    const text = success.contents.find((entry): entry is { uri: string; text: string } => 'text' in entry)?.text;
    expect(text).toContain('Board A context marker');
    expect(await contextReads()).toEqual([expect.objectContaining({ boardId: boardA })]);
    await open(boardB.id);
    expect((await contextReads()).filter((read) => read.boardId === boardB.id)).toEqual([]);
  });

  test('records each MCP context read once, with the client name and pinned delivery (local and daemon-attached)', async () => {
    type ReadLog = {
      reads: Array<{
        channel: string;
        resource: string;
        consumer: string | null;
        pinnedNodeIds: string[];
        deliveredNodeIds: string[];
        bytes: number;
        boardId: string | null;
      }>;
    };

    // Local: the MCP server owns the canvas state.
    const local = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(local.transport);
      removeTestWorkspace(local.workspaceRoot);
    });
    const localNode = parseJsonText<{ id: string }>(
      (await local.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'add', type: 'markdown', title: 'Local pinned', content: 'x' },
      })) as ToolResultShape,
    );
    await local.client.callTool({ name: 'canvas_pin_nodes', arguments: { nodeIds: [localNode.id], mode: 'set' } });
    await local.client.readResource({ uri: 'canvas://pinned-context' });
    await local.client.readResource({ uri: 'canvas://summary' });
    await local.client.readResource({ uri: 'canvas://context' });
    const localLayoutResult = (await local.client.callTool({
      name: 'canvas_query',
      arguments: { action: 'layout' },
    })) as ToolResultShape;
    const localLayoutText = textOf(localLayoutResult);
    const preparedLocal = (await local.client.callTool({
      name: 'canvas_query',
      arguments: { action: 'context', contextDelivery: false },
    })) as ToolResultShape;
    expect(preparedLocal.isError).not.toBe(true);
    const localLog = parseJsonText<ReadLog>(
      (await local.client.callTool({
        name: 'canvas_ax_timeline',
        arguments: { action: 'reads' },
      })) as ToolResultShape,
    );
    const localResourceReads = localLog.reads.filter((read) => read.channel === 'mcp-resource');
    expect(localLog.reads.filter((read) => read.resource === 'context.get')).toEqual([]);
    expect(localResourceReads.map((read) => read.resource).sort()).toEqual([
      'canvas://context',
      'canvas://pinned-context',
      'canvas://summary',
    ]);
    expect(localResourceReads.find((read) => read.resource === 'canvas://context')).toMatchObject({
      pinnedNodeIds: [localNode.id],
      deliveredNodeIds: [localNode.id],
    });
    expect(localResourceReads.find((read) => read.resource === 'canvas://pinned-context')).toMatchObject({
      consumer: 'pmx-canvas-mcp-test',
      pinnedNodeIds: [localNode.id],
      deliveredNodeIds: [localNode.id],
    });
    expect(localLog.reads.filter((read) => read.resource === 'layout.get')).toEqual([
      expect.objectContaining({
        consumer: 'pmx-canvas-mcp-test',
        pinnedNodeIds: [localNode.id],
        deliveredNodeIds: [localNode.id],
        bytes: Buffer.byteLength(localLayoutText),
      }),
    ]);

    // Attached: the daemon owns the state; the MCP server's internal fetches are
    // proxied reads, and it posts exactly one record per agent read.
    const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-reads-');
    const port = await getAvailablePort();
    const baseUrl = startCanvasServer({ workspaceRoot, port, autoOpenBrowser: false });
    if (!baseUrl) throw new Error('Failed to start daemon for MCP context read test.');
    const attached = await createMcpSessionForWorkspace(workspaceRoot, port, {
      PMX_CANVAS_AGENT_SOURCE: 'review-host',
    });
    cleanup.push(async () => {
      await closeTransportAndReapChild(attached.transport);
      stopCanvasServer();
      removeTestWorkspace(workspaceRoot);
    });
    const human = await trustedHumanHeaders(baseUrl);
    const created = (await (
      await fetch(`${baseUrl}/api/canvas/node`, {
        method: 'POST',
        headers: human,
        body: JSON.stringify({ type: 'markdown', title: 'Daemon pinned', content: 'x' }),
      })
    ).json()) as { id: string };
    await fetch(`${baseUrl}/api/canvas/context-pins`, {
      method: 'POST',
      headers: human,
      body: JSON.stringify({ nodeIds: [created.id] }),
    });
    await attached.client.readResource({ uri: 'canvas://ax-context' });
    const daemonLayoutResult = (await attached.client.callTool({
      name: 'canvas_query',
      arguments: { action: 'layout' },
    })) as ToolResultShape;
    const daemonLayoutText = textOf(daemonLayoutResult);

    const preparedAttached = (await attached.client.callTool({
      name: 'canvas_query',
      arguments: { action: 'context', contextDelivery: false },
    })) as ToolResultShape;
    expect(preparedAttached.isError).not.toBe(true);
    const daemonLog = (await (await fetch(`${baseUrl}/api/canvas/ax/context-reads`)).json()) as ReadLog;
    expect(daemonLog.reads).toHaveLength(2);
    expect(daemonLog.reads.find((read) => read.resource === 'canvas://ax-context')).toMatchObject({
      channel: 'mcp-resource',
      resource: 'canvas://ax-context',
      consumer: 'pmx-canvas-mcp-test',
      pinnedNodeIds: [created.id],
      deliveredNodeIds: [created.id],
    });
    expect(daemonLog.reads.filter((read) => read.resource === 'layout.get')).toEqual([
      expect.objectContaining({
        channel: 'operation',
        consumer: 'pmx-canvas-mcp-test',
        pinnedNodeIds: [created.id],
        deliveredNodeIds: [created.id],
        bytes: Buffer.byteLength(daemonLayoutText),
      }),
    ]);
  });

  test('records canvas_node get text or full data, but not metadata-only reads', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });
    const node = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Read target',
          content: 'full body',
        },
      })) as ToolResultShape,
    );
    const metadataOnly = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'add', type: 'markdown', title: 'Title only' },
      })) as ToolResultShape,
    );
    const metadata = parseJsonText<{ content: string | null; data?: unknown }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'get', id: metadataOnly.id },
      })) as ToolResultShape,
    );
    expect(metadata.content).toBeNull();
    expect(metadata.data).toBeUndefined();
    const compact = parseJsonText<{ content: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'get', id: node.id },
      })) as ToolResultShape,
    );
    expect(compact.content).toBe('full body');
    await session.client.callTool({ name: 'canvas_node', arguments: { action: 'get', id: node.id, full: true } });
    const log = parseJsonText<{ reads: Array<{ resource: string; readNodes: Record<string, number> }> }>(
      (await session.client.callTool({
        name: 'canvas_ax_timeline',
        arguments: { action: 'reads' },
      })) as ToolResultShape,
    );
    const reads = log.reads.filter((read) => read.resource === 'node.get');
    expect(reads).toHaveLength(2);
    for (const read of reads) expect(Object.keys(read.readNodes)).toEqual([node.id]);

    const base = `http://localhost:${session.port}`;
    const edited = await fetch(`${base}/api/canvas/node/${node.id}`, {
      method: 'PATCH',
      headers: await trustedHumanHeaders(base),
      body: JSON.stringify({ content: 'new human revision' }),
    });
    expect(edited.ok).toBe(true);
    const current = (await edited.json()) as { node: { contentRevision: number } };
    expect(current.node.contentRevision).toBeGreaterThan(reads[0]!.readNodes[node.id]!);
    await session.client.callTool({ name: 'canvas_node', arguments: { action: 'get', id: node.id, verbose: true } });
    const refreshed = parseJsonText<{ nodes: Array<{ nodeId: string; readRevision: number; readCount: number }> }>(
      (await session.client.callTool({
        name: 'canvas_ax_timeline',
        arguments: { action: 'read-status' },
      })) as ToolResultShape,
    );
    expect(refreshed.nodes.find((entry) => entry.nodeId === node.id)).toMatchObject({
      readRevision: current.node.contentRevision,
      readCount: 3,
    });
  });

  test('attributes delayed AX context resource and prompt reads to the board in their returned payload', async () => {
    type ContextPayload = { boardId: string; pinned: { nodeIds: string[] } };
    type ReadLog = {
      reads: Array<{ resource: string; boardId: string | null; pinnedNodeIds: string[]; deliveredNodeIds: string[] }>;
    };
    const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-read-snapshot-');
    const daemonPort = await getAvailablePort();
    const daemonUrl = startCanvasServer({ workspaceRoot, port: daemonPort, autoOpenBrowser: false });
    if (!daemonUrl) throw new Error('Failed to start daemon for MCP context snapshot test.');

    let intercepted: (() => void) | undefined;
    let release: (() => void) | undefined;
    const proxyPort = await getAvailablePort();
    const proxy = Bun.serve({
      port: proxyPort,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method === 'GET' && url.pathname === '/api/canvas/ax/context') {
          intercepted?.();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return fetch(`${daemonUrl}${url.pathname}${url.search}`, request);
      },
    });
    const attached = await createMcpSessionForWorkspace(workspaceRoot, proxyPort);
    cleanup.push(async () => {
      await closeTransportAndReapChild(attached.transport);
      proxy.stop(true);
      stopCanvasServer();
      removeTestWorkspace(workspaceRoot);
    });

    const human = await trustedHumanHeaders(daemonUrl);
    const nodeA = (await (
      await fetch(`${daemonUrl}/api/canvas/node`, {
        method: 'POST',
        headers: human,
        body: JSON.stringify({ type: 'markdown', title: 'A pin', content: 'payload from A' }),
      })
    ).json()) as { id: string };
    await fetch(`${daemonUrl}/api/canvas/context-pins`, {
      method: 'POST',
      headers: human,
      body: JSON.stringify({ nodeIds: [nodeA.id] }),
    });
    const boardsA = (await (await fetch(`${daemonUrl}/api/canvas/boards`)).json()) as { activeBoardId: string };
    const boardA = boardsA.activeBoardId;
    const createdB = (await (
      await fetch(`${daemonUrl}/api/canvas/boards`, {
        method: 'POST',
        headers: human,
        body: JSON.stringify({ name: 'Board B' }),
      })
    ).json()) as { board: { id: string } };
    const boardB = createdB.board.id;

    async function open(boardId: string): Promise<void> {
      const response = await fetch(`${daemonUrl}/api/canvas/boards/open`, {
        method: 'POST',
        headers: human,
        body: JSON.stringify({ id: boardId }),
      });
      expect(response.status).toBe(200);
    }

    await open(boardB);
    const nodeB = (await (
      await fetch(`${daemonUrl}/api/canvas/node`, {
        method: 'POST',
        headers: human,
        body: JSON.stringify({ type: 'markdown', title: 'B pin', content: 'payload from B' }),
      })
    ).json()) as { id: string };
    await fetch(`${daemonUrl}/api/canvas/context-pins`, {
      method: 'POST',
      headers: human,
      body: JSON.stringify({ nodeIds: [nodeB.id] }),
    });

    for (const surface of ['canvas://ax-context', 'pmx-current-context'] as const) {
      await open(boardA);
      const reachedContext = new Promise<void>((resolve) => {
        intercepted = resolve;
      });
      const read =
        surface === 'canvas://ax-context'
          ? attached.client.readResource({ uri: surface })
          : attached.client.getPrompt({ name: surface });
      await reachedContext;
      await open(boardB);
      release?.();
      const result = await read;
      const text =
        surface === 'canvas://ax-context'
          ? (result as { contents: Array<{ uri: string; text?: string }> }).contents.find(
              (entry) => typeof entry.text === 'string',
            )?.text
          : (result as { messages: Array<{ content: { type: string; text?: string } }> }).messages[0]?.content.type ===
              'text'
            ? (result as { messages: Array<{ content: { text: string } }> }).messages[0]?.content.text.replace(
                /^Current PMX Canvas context:\n\n/,
                '',
              )
            : undefined;
      const payload = JSON.parse(text ?? '{}') as ContextPayload;
      expect(payload).toMatchObject({ boardId: boardB, pinned: { nodeIds: [nodeB.id] } });
      intercepted = undefined;
      release = undefined;
    }

    const log = (await (await fetch(`${daemonUrl}/api/canvas/ax/context-reads`)).json()) as ReadLog;
    for (const resource of ['canvas://ax-context', 'pmx-current-context']) {
      expect(log.reads.find((read) => read.resource === resource)).toMatchObject({
        boardId: boardB,
        pinnedNodeIds: [nodeB.id],
        deliveredNodeIds: [nodeB.id],
      });
    }
  });

  test('preserves structured webview start failures through a daemon-backed MCP session', async () => {
    const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-webview-failure-');
    const timeoutMessage =
      'Timed out after 5000ms while starting the workbench automation WebView. Bun.WebView may be unavailable in this environment.';
    const webview = {
      supported: true,
      active: false,
      headlessOnly: true,
      url: null,
      backend: null,
      width: null,
      height: null,
      dataStoreDir: null,
      startedAt: null,
      lastError: timeoutMessage,
    };
    const daemon = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/health') {
          return Response.json({ ok: true, workspace: workspaceRoot });
        }
        if (url.pathname === '/api/workbench/webview/start' && request.method === 'POST') {
          return Response.json({ ok: false, error: timeoutMessage, webview }, { status: 500 });
        }
        if (url.pathname === '/api/workbench/events') {
          return new Response(null, { status: 204 });
        }
        return Response.json({ ok: false, error: 'Not found.' }, { status: 404 });
      },
    });
    const session = await createMcpSessionForWorkspace(workspaceRoot, daemon.port!, {
      PMX_CANVAS_URL: `http://127.0.0.1:${daemon.port}`,
    });
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      await daemon.stop(true);
      removeTestWorkspace(workspaceRoot);
    });

    // v0.3.0: the standalone canvas_webview_start tool was removed — canvas_webview
    // (action:"start") is now the only entry point, so there is nothing left to
    // compare it against for byte-identical parity.
    const composite = (await session.client.callTool({
      name: 'canvas_webview',
      arguments: { action: 'start' },
    })) as ToolResultShape;

    expect(composite.isError).toBe(true);
    expect(
      parseJsonText<{
        ok: boolean;
        error: string;
        webview?: { supported?: boolean };
      }>(composite),
    ).toMatchObject({
      ok: false,
      error: timeoutMessage,
      webview: { supported: true },
    });
  }, 30000);

  test('promotes local MCP access when a configured daemon becomes healthy later', async () => {
    const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-promote-');
    const localPort = await getAvailablePort();
    const remotePort = await getAvailablePort();
    const remoteBaseUrl = `http://127.0.0.1:${remotePort}`;

    const session = await createMcpSessionForWorkspace(workspaceRoot, localPort, {
      PMX_CANVAS_URL: remoteBaseUrl,
    });
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      stopCanvasServer();
      removeTestWorkspace(workspaceRoot);
    });

    const localOnly = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Before delayed daemon',
          content: 'created in local MCP mode',
        },
      })) as ToolResultShape,
    );
    expect(localOnly.id).toBeTruthy();

    const baseUrl = startCanvasServer({ workspaceRoot, port: remotePort, autoOpenBrowser: false });
    expect(baseUrl).toBe(remoteBaseUrl);
    const createdResponse = await fetch(`${baseUrl}/api/canvas/node`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'markdown',
        title: 'Delayed daemon node',
        content: 'visible after promotion',
      }),
    });
    expect(createdResponse.ok).toBe(true);
    const created = (await createdResponse.json()) as { id: string };

    const fetchedResult = (await session.client.callTool({
      name: 'canvas_node',
      arguments: { action: 'get', id: created.id },
    })) as ToolResultShape;
    expect(fetchedResult.isError).not.toBe(true);
    expect(parseJsonText<{ id: string; title: string }>(fetchedResult)).toMatchObject({
      id: created.id,
      title: 'Delayed daemon node',
    });

    const addedByMcp = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'MCP after promotion',
        },
      })) as ToolResultShape,
    );

    const remoteLayout = (await (await fetch(`${baseUrl}/api/canvas/state`)).json()) as {
      nodes: Array<{ id: string }>;
    };
    expect(remoteLayout.nodes.some((node) => node.id === addedByMcp.id)).toBe(true);
  });

  test('canvas_update_node combines graph updates with arrangeLocked', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const added = (await session.client.callTool({
      name: 'canvas_render',
      arguments: {
        action: 'add-graph',
        title: 'MCP graph',
        graphType: 'line',
        data: [{ label: 'A', value: 1 }],
        xKey: 'label',
        yKey: 'value',
      },
    })) as ToolResultShape;
    const created = parseJsonText<{ id: string }>(added);

    const updated = (await session.client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'update',
        id: created.id,
        data: [{ label: 'B', value: 8 }],
        arrangeLocked: true,
        full: true,
      },
    })) as ToolResultShape;

    const payload = parseJsonText<{
      ok: boolean;
      node?: { data?: { arrangeLocked?: boolean; graphConfig?: { data?: Array<Record<string, unknown>> } } };
    }>(updated);
    expect(payload.ok).toBe(true);
    expect(payload.node?.data?.arrangeLocked).toBe(true);
    expect(payload.node?.data?.graphConfig?.data).toEqual([{ label: 'B', value: 8 }]);
  });

  test('canvas_fit_view updates the viewport for screenshot workflows', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    await session.client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'add',
        type: 'markdown',
        title: 'Fit A',
        x: 100,
        y: 100,
        width: 200,
        height: 100,
        // strictSize: fit-math test on exact geometry (creation floor clamp).
        strictSize: true,
      },
    });
    await session.client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'add',
        type: 'markdown',
        title: 'Fit B',
        x: 700,
        y: 500,
        width: 300,
        height: 200,
        strictSize: true,
      },
    });

    const fitted = parseJsonText<{
      ok: boolean;
      viewport: { x: number; y: number; scale: number };
      nodeCount: number;
    }>(
      (await session.client.callTool({
        name: 'canvas_view',
        arguments: { action: 'fit', width: 1200, height: 800, padding: 100 },
      })) as ToolResultShape,
    );
    expect(fitted).toMatchObject({ ok: true, nodeCount: 2 });
    // Screen-space fit contract (0.5.0 Amp finding A): both nodes land inside
    // the padded region and clear of the 96px quiet-board bottom reserve —
    // asserted as node screen-rects, not a viewport tuple (testing rule 4).
    {
      const v = fitted.viewport;
      expect(v.scale).toBeCloseTo(1, 5);
      for (const r of [
        { x: 100, y: 100, w: 200, h: 100 },
        { x: 700, y: 500, w: 300, h: 200 },
      ]) {
        expect(r.x * v.scale + v.x).toBeGreaterThanOrEqual(100 - 1e-6);
        expect(r.y * v.scale + v.y).toBeGreaterThanOrEqual(100 - 1e-6);
        expect((r.x + r.w) * v.scale + v.x).toBeLessThanOrEqual(1200 - 100 + 1e-6);
        // The reserve replaces bottom padding: the usable band ends 96px above the container edge.
        expect((r.y + r.h) * v.scale + v.y).toBeLessThanOrEqual(800 - 96 + 1e-6);
      }
    }

    const layout = parseJsonText<{ viewport: { x: number; y: number; scale: number } }>(
      (await session.client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout', full: true },
      })) as ToolResultShape,
    );
    expect(layout.viewport).toEqual(fitted.viewport);
  });

  test('canvas_add_node webpage returns explicit fetch status', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const result = (await session.client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'add',
        type: 'webpage',
        data: { url: 'https://example.invalid' },
      },
    })) as ToolResultShape;

    const payload = parseJsonText<{
      ok: boolean;
      id: string;
      error?: string;
      fetch: { ok: boolean; error?: string };
    }>(result);

    expect(payload.ok).toBe(true);
    expect(payload.id).toBeTruthy();
    expect(payload.fetch.ok).toBe(false);
    expect(payload.fetch.error).toBeTruthy();
    expect(payload.error).toBeTruthy();
  }, 15000);

  test('canvas://pinned-context returns structured webpage context for MCP consumers', async () => {
    const webpageServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        const sections = Array.from(
          { length: 24 },
          (_, index) =>
            `<p>Long-form webpage section ${index + 1}. This is persistent context for agent grounding and should survive truncation better than the old excerpt-only path.</p>`,
        ).join('\n');
        return new Response(
          `<!doctype html>
<html>
  <head>
    <title>Long Canvas Webpage</title>
    <meta name="description" content="Long webpage node fixture" />
  </head>
  <body>
    <main>
      <h1>Long Canvas Webpage</h1>
      ${sections}
    </main>
  </body>
</html>`,
          {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          },
        );
      },
    });

    const session = await createMcpSession();
    cleanup.push(async () => {
      webpageServer.stop(true);
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const created = parseJsonText<{
      id: string;
      fetch: { ok: boolean };
    }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'webpage',
          content: `http://127.0.0.1:${webpageServer.port}/article-long`,
          x: 220,
          y: 180,
        },
      })) as ToolResultShape,
    );
    expect(created.fetch.ok).toBe(true);

    const pins = parseJsonText<{ ok: boolean; pinnedNodeIds: string[] }>(
      (await session.client.callTool({
        name: 'canvas_pin_nodes',
        arguments: {
          nodeIds: [created.id],
          mode: 'set',
        },
      })) as ToolResultShape,
    );
    expect(pins.pinnedNodeIds).toEqual([created.id]);

    const resource = await session.client.readResource({ uri: 'canvas://pinned-context' });
    const textResource = resource.contents.find(
      (entry): entry is { uri: string; text: string } => 'text' in entry && typeof entry.text === 'string',
    );
    expect(textResource).toBeDefined();
    const parsed = JSON.parse(textResource?.text ?? '{}') as {
      pinnedCount: number;
      nodes: Array<{
        id: string;
        type: string;
        title: string | null;
        content: string | null;
        metadata?: Record<string, unknown>;
        position?: { x: number; y: number };
      }>;
    };

    expect(parsed.pinnedCount).toBe(1);
    expect(parsed.nodes).toEqual([
      expect.objectContaining({
        id: created.id,
        type: 'webpage',
        title: 'Long Canvas Webpage',
        content: expect.stringContaining('Long-form webpage section 10'),
        metadata: expect.objectContaining({
          url: `http://127.0.0.1:${webpageServer.port}/article-long`,
          pageTitle: 'Long Canvas Webpage',
          description: 'Long webpage node fixture',
        }),
        position: { x: 220, y: 180 },
      }),
    ]);
    expect(parsed.nodes[0]).not.toHaveProperty('data');
  });

  test('canvas://pinned-context returns kind for native, graph, and external app nodes', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const markdown = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'MCP Pinned Note',
          content: 'MCP native context',
        },
      })) as ToolResultShape,
    );
    const graph = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_render',
        arguments: {
          action: 'add-graph',
          title: 'MCP Pinned Graph',
          graphType: 'bar',
          data: [{ label: 'A', value: 1 }],
          xKey: 'label',
          yKey: 'value',
        },
      })) as ToolResultShape,
    );
    const externalApp = parseJsonText<{ nodeId: string | null }>(
      (await session.client.callTool({
        name: 'canvas_app',
        arguments: {
          action: 'open-mcp-app',
          title: 'MCP Pinned Counter',
          serverName: 'Fixture Counter',
          toolName: 'show_counter',
          toolArguments: { initial: 2 },
          transport: {
            type: 'stdio',
            command: 'bun',
            args: ['run', fixtureMcpAppServerPath],
            cwd: session.workspaceRoot,
          },
        },
      })) as ToolResultShape,
    );
    expect(externalApp.nodeId).toBeTruthy();

    parseJsonText<{ ok: boolean; pinnedNodeIds: string[] }>(
      (await session.client.callTool({
        name: 'canvas_pin_nodes',
        arguments: {
          nodeIds: [markdown.id, graph.id, externalApp.nodeId],
          mode: 'set',
        },
      })) as ToolResultShape,
    );

    const resource = await session.client.readResource({ uri: 'canvas://pinned-context' });
    const textResource = resource.contents.find(
      (entry): entry is { uri: string; text: string } => 'text' in entry && typeof entry.text === 'string',
    );
    const parsed = JSON.parse(textResource?.text ?? '{}') as {
      nodes: Array<{ id: string; type: string; kind: string }>;
    };
    const kinds = Object.fromEntries(parsed.nodes.map((node) => [node.id, { type: node.type, kind: node.kind }]));

    expect(kinds[markdown.id]).toEqual({ type: 'markdown', kind: 'markdown' });
    expect(kinds[graph.id]).toEqual({ type: 'graph', kind: 'graph' });
    expect(kinds[externalApp.nodeId!]).toEqual({ type: 'mcp-app', kind: 'external-app' });
  }, 30000);

  test('canvas AX tools and resources expose pinned context and focus', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const pinned = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'MCP AX pinned',
          content: 'Pinned through MCP AX',
        },
      })) as ToolResultShape,
    );
    const focused = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'MCP AX focused',
          content: 'Focused through MCP AX',
        },
      })) as ToolResultShape,
    );

    parseJsonText<{ ok: boolean; pinnedNodeIds: string[] }>(
      (await session.client.callTool({
        name: 'canvas_pin_nodes',
        arguments: {
          nodeIds: [pinned.id],
          mode: 'set',
        },
      })) as ToolResultShape,
    );
    const focus = parseJsonText<{ ok: boolean; focus: { nodeIds: string[]; source: string | null } }>(
      (await session.client.callTool({
        name: 'canvas_ax_state',
        arguments: { action: 'set-focus', nodeIds: [focused.id, 'missing-node'], source: 'codex' },
      })) as ToolResultShape,
    );
    expect(focus.focus).toMatchObject({ nodeIds: [focused.id], source: 'codex' });

    const toolResult = parseJsonText<{
      state: { focus: { nodeIds: string[] } };
      context: { pinned: { nodeIds: string[] }; focus: { nodeIds: string[] } };
    }>(
      (await session.client.callTool({
        name: 'canvas_ax_state',
        arguments: { action: 'get' },
      })) as ToolResultShape,
    );
    expect(toolResult.state.focus.nodeIds).toEqual([focused.id]);
    expect(toolResult.context.pinned.nodeIds).toEqual([pinned.id]);
    expect(toolResult.context.focus.nodeIds).toEqual([focused.id]);

    const nodePayload = parseJsonText<{ pinned: boolean }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'get', id: pinned.id },
      })) as ToolResultShape,
    );
    expect(nodePayload.pinned).toBe(true);

    const layoutPayload = parseJsonText<{ nodes: Array<{ id: string; pinned: boolean }> }>(
      (await session.client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout' },
      })) as ToolResultShape,
    );
    expect(layoutPayload.nodes.find((node) => node.id === pinned.id)?.pinned).toBe(true);

    const resource = await session.client.readResource({ uri: 'canvas://ax-context' });
    const textResource = resource.contents.find(
      (entry): entry is { uri: string; text: string } => 'text' in entry && typeof entry.text === 'string',
    );
    const context = JSON.parse(textResource?.text ?? '{}') as {
      pinned: { nodeIds: string[] };
      focus: { nodeIds: string[] };
    };
    expect(context.pinned.nodeIds).toEqual([pinned.id]);
    expect(context.focus.nodeIds).toEqual([focused.id]);
  });

  test('canvas_open_mcp_app opens a standard ui:// MCP App node', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const opened = parseJsonText<{
      ok: boolean;
      id?: string;
      nodeId: string | null;
      toolCallId: string;
      sessionId: string;
      resourceUri: string;
    }>(
      (await session.client.callTool({
        name: 'canvas_app',
        arguments: {
          action: 'open-mcp-app',
          toolName: 'show_counter',
          toolArguments: { initial: 2 },
          transport: {
            type: 'stdio',
            command: 'bun',
            args: ['run', fixtureMcpAppServerPath],
            cwd: session.workspaceRoot,
          },
        },
      })) as ToolResultShape,
    );

    expect(opened.ok).toBe(true);
    expect(typeof opened.nodeId).toBe('string');
    expect(opened.id).toBe(opened.nodeId!);
    expect(opened.nodeId?.startsWith('ext-app-ext-app-')).toBe(false);
    expect(opened.sessionId).toContain('mcp-app-session');
    expect(opened.resourceUri).toBe('ui://fixture/counter.html');

    const layout = parseJsonText<{
      nodes: Array<{
        id: string;
        type: string;
        data: Record<string, unknown>;
      }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout', full: true },
      })) as ToolResultShape,
    );

    const appNode = layout.nodes.find(
      (node) => node.type === 'mcp-app' && node.data.mode === 'ext-app' && node.data.appSessionId === opened.sessionId,
    );
    expect(appNode).toBeTruthy();
    expect(appNode?.id).toBe(opened.nodeId!);
    expect(appNode?.data.resourceUri).toBe('ui://fixture/counter.html');
    expect(appNode?.data.toolName).toBe('show_counter');
  }, 20000);

  test('canvas_get_node and canvas_get_layout full elide hosted MCP app shell HTML', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const first = parseJsonText<{
      ok: boolean;
      nodeId: string | null;
      resourceUri: string;
    }>(
      (await session.client.callTool({
        name: 'canvas_app',
        arguments: {
          action: 'open-mcp-app',
          toolName: 'show_counter',
          toolArguments: { initial: 1 },
          transport: {
            type: 'stdio',
            command: 'bun',
            args: ['run', fixtureMcpAppServerPath],
            cwd: session.workspaceRoot,
          },
        },
      })) as ToolResultShape,
    );
    const second = parseJsonText<{ ok: boolean; nodeId: string | null }>(
      (await session.client.callTool({
        name: 'canvas_app',
        arguments: {
          action: 'open-mcp-app',
          toolName: 'show_counter',
          toolArguments: { initial: 2 },
          transport: {
            type: 'stdio',
            command: 'bun',
            args: ['run', fixtureMcpAppServerPath],
            cwd: session.workspaceRoot,
          },
        },
      })) as ToolResultShape,
    );

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(typeof first.nodeId).toBe('string');
    expect(typeof second.nodeId).toBe('string');

    const nodeText = textOf(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'get', id: first.nodeId, full: true },
      })) as ToolResultShape,
    );
    const fetchedNode = JSON.parse(nodeText) as { data: { html?: unknown; resourceUri?: unknown } };
    expect(nodeText).not.toContain('Fixture Counter');
    expect(fetchedNode.data.resourceUri).toBe('ui://fixture/counter.html');
    expect(fetchedNode.data.html).toMatchObject({
      omitted: 'external-mcp-app-html',
      resourceUri: 'ui://fixture/counter.html',
      bytes: expect.any(Number),
      sha256: expect.any(String),
    });

    const layoutText = textOf(
      (await session.client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout', full: true },
      })) as ToolResultShape,
    );
    const layout = JSON.parse(layoutText) as {
      nodes: Array<{ id: string; type: string; data: { html?: unknown; resourceUri?: unknown } }>;
    };
    const appNodes = layout.nodes.filter((node) => node.type === 'mcp-app');
    expect(appNodes).toHaveLength(2);
    expect(layoutText).not.toContain('Fixture Counter');
    for (const appNode of appNodes) {
      expect(appNode.data.resourceUri).toBe('ui://fixture/counter.html');
      expect(appNode.data.html).toMatchObject({
        omitted: 'external-mcp-app-html',
        resourceUri: 'ui://fixture/counter.html',
        bytes: expect.any(Number),
        sha256: expect.any(String),
      });
    }
  }, 30000);

  test('canvas_describe_schema, canvas_validate_spec, and canvas://schema expose the running-server schema surface', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const described = parseJsonText<{
      ok: boolean;
      nodeTypes: Array<{
        type: string;
        kind: string;
        mcpTool?: string;
        fields: Array<{ name: string; aliases?: string[]; required?: boolean }>;
      }>;
      jsonRender: { components: Array<{ type: string }> };
      mcp: { nodeTypeRouting: Record<string, string> };
    }>(
      (await session.client.callTool({
        name: 'canvas_render',
        arguments: { action: 'describe-schema' },
      })) as ToolResultShape,
    );

    expect(described.ok).toBe(true);
    expect(
      described.nodeTypes.find((entry) => entry.type === 'webpage')?.fields.find((field) => field.name === 'url')
        ?.aliases,
    ).toContain('content');
    expect(
      described.nodeTypes.find((entry) => entry.type === 'image')?.fields.find((field) => field.name === 'content')
        ?.aliases,
    ).toContain('path');
    expect(
      described.nodeTypes.find((entry) => entry.type === 'json-render')?.fields.find((field) => field.name === 'title'),
    ).toMatchObject({ required: false });
    expect(
      described.nodeTypes.find((entry) => entry.type === 'graph')?.fields.some((field) => field.name === 'series'),
    ).toBe(true);
    expect(
      described.nodeTypes.find((entry) => entry.type === 'trace')?.fields.some((field) => field.name === 'toolName'),
    ).toBe(true);
    expect(
      described.nodeTypes
        .find((entry) => entry.type === 'trace')
        ?.fields.some((field) => field.name === 'resultSummary'),
    ).toBe(true);
    expect(described.nodeTypes.find((entry) => entry.type === 'external-app')?.kind).toBe('virtual-node');
    // v0.3.0: nodeTypeRouting now points at composite (action:"...") invocations —
    // the legacy single-purpose tools it used to name were removed. Values below
    // mirror the current mcpTool strings in src/server/canvas-schema.ts.
    expect(described.mcp.nodeTypeRouting).toMatchObject({
      markdown: 'canvas_node (action:"add")',
      'json-render': 'canvas_render (action:"add-json-render")',
      graph: 'canvas_render (action:"add-graph")',
      'web-artifact': 'canvas_app (action:"build-artifact")',
      // plan-008 Wave 5: html/html-primitive routing now points at the canvas_node
      // composite (the standalone canvas_add_html_* tools are deprecated).
      html: 'canvas_node (action:"add", type:"html")',
      'html-primitive': 'canvas_node (action:"add", type:"html", primitive:"<kind>")',
      'external-app': 'canvas_app (action:"open-mcp-app")',
      group: 'canvas_group (action:"create")',
    });
    expect(described.jsonRender.components.some((component) => component.type === 'Table')).toBe(true);

    const validated = parseJsonText<{
      ok: boolean;
      type: string;
      normalizedSpec: {
        elements: Record<string, { props?: { rows?: string[][] } }>;
      };
    }>(
      (await session.client.callTool({
        name: 'canvas_render',
        arguments: {
          action: 'validate',
          type: 'json-render',
          spec: {
            root: 'table',
            elements: {
              table: {
                type: 'Table',
                props: {
                  columns: ['Metric', 'Value'],
                  rows: [
                    ['Builds', 12],
                    ['Deploys', 4],
                  ],
                },
                children: [],
              },
            },
          },
        },
      })) as ToolResultShape,
    );

    expect(validated.ok).toBe(true);
    expect(validated.type).toBe('json-render');
    expect(validated.normalizedSpec.elements.table?.props?.rows).toEqual([
      ['Builds', '12'],
      ['Deploys', '4'],
    ]);

    const resource = await session.client.readResource({ uri: 'canvas://schema' });
    const schemaText =
      (resource.contents?.find((item) => item.uri === 'canvas://schema') as { text?: string } | undefined)?.text ?? '';
    expect(schemaText).toContain('"source": "running-server"');
    expect(schemaText).toContain('"nodeTypeRouting"');
    expect(schemaText).toContain('"web-artifact": "canvas_app (action:\\"build-artifact\\")"');
    expect(schemaText).toContain('"canvas_render"');
  });

  test('canvas_add_node supports image path alias and json-render accepts legacy shapes', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });
    const imagePath = join(session.workspaceRoot, 'mcp-image-path.png');
    writeFileSync(imagePath, tinyPng);

    const tools = await session.client.listTools();
    const addNodeTool = tools.tools.find((tool) => tool.name === 'canvas_node');
    expect(addNodeTool?.inputSchema.properties).toHaveProperty('path');
    const jsonRenderTool = tools.tools.find((tool) => tool.name === 'canvas_render');
    expect(jsonRenderTool?.inputSchema.required).not.toContain('title');

    const image = parseJsonText<{
      ok: boolean;
      id: string;
      data: { src: string; mimeType: string };
    }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'image',
          path: imagePath,
          full: true,
        },
      })) as ToolResultShape,
    );
    expect(image.ok).toBe(true);
    expect(image.data.src).toBe(imagePath);
    expect(image.data.mimeType).toBe('image/png');

    const jsonRender = parseJsonText<{
      ok: boolean;
      id: string;
      spec: {
        root: string;
        elements: Record<string, { type?: string; props?: { text?: string; variant?: string; label?: string } }>;
      };
    }>(
      (await session.client.callTool({
        name: 'canvas_render',
        arguments: {
          action: 'add-json-render',
          spec: {
            type: 'Badge',
            props: { label: 'MCP Legacy', variant: 'success' },
          },
        },
      })) as ToolResultShape,
    );
    expect(jsonRender.ok).toBe(true);
    expect(jsonRender.spec.root).toBe('root');
    expect(jsonRender.spec.elements.root?.type).toBe('Badge');
    expect(jsonRender.spec.elements.root?.props?.text).toBe('MCP Legacy');
    expect(jsonRender.spec.elements.root?.props?.variant).toBe('success');
    expect(jsonRender.spec.elements.root?.props).not.toHaveProperty('label');
  });

  test('canvas_validate_spec covers the full graph payload surface', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const validateTool = tools.tools.find((tool) => tool.name === 'canvas_render');
    expect(validateTool?.inputSchema.properties).toHaveProperty('zKey');
    expect(validateTool?.inputSchema.properties).toHaveProperty('axisKey');
    expect(validateTool?.inputSchema.properties).toHaveProperty('metrics');
    expect(validateTool?.inputSchema.properties).toHaveProperty('series');
    expect(validateTool?.inputSchema.properties).toHaveProperty('barKey');
    expect(validateTool?.inputSchema.properties).toHaveProperty('lineKey');
    expect(validateTool?.inputSchema.properties).toHaveProperty('barColor');
    expect(validateTool?.inputSchema.properties).toHaveProperty('lineColor');

    const composed = parseJsonText<{
      ok: boolean;
      normalizedSpec: { elements: { chart?: { type?: string; props?: Record<string, unknown> } } };
    }>(
      (await session.client.callTool({
        name: 'canvas_render',
        arguments: {
          action: 'validate',
          type: 'graph',
          title: 'MCP Composed',
          graphType: 'composed',
          data: [
            { month: 'Jan', visits: 120, conversion: 0.2 },
            { month: 'Feb', visits: 160, conversion: 0.3 },
          ],
          xKey: 'month',
          barKey: 'visits',
          lineKey: 'conversion',
          barColor: '#60b5ff',
          lineColor: '#d7a83f',
        },
      })) as ToolResultShape,
    );

    expect(composed.ok).toBe(true);
    expect(composed.normalizedSpec.elements.chart?.type).toBe('ComposedChart');
    expect(composed.normalizedSpec.elements.chart?.props).toEqual(
      expect.objectContaining({
        xKey: 'month',
        barKey: 'visits',
        lineKey: 'conversion',
        barColor: '#60b5ff',
        lineColor: '#d7a83f',
      }),
    );
  });

  test('canvas_build_web_artifact matches CLI log behavior and keeps raw logs opt-in', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const artifactTool = tools.tools.find((tool) => tool.name === 'canvas_app');
    expect(artifactTool?.inputSchema.properties).toHaveProperty('includeLogs');
    // v0.3.0: canvas_app's own composite-level description is a fresh summary
    // (not the folded webartifact.build op's description), so it paraphrases the
    // timeout warning rather than repeating the op's exact "60s MCP client
    // timeouts" wording — see the canvas_app entry in
    // src/server/operations/composites.ts.
    expect(artifactTool?.description).toContain('long-running (minutes) on cold workspaces');

    const initScriptPath = join(session.workspaceRoot, 'emit-init.sh');
    const bundleScriptPath = join(session.workspaceRoot, 'emit-bundle.sh');
    writeFileSync(
      initScriptPath,
      `#!/bin/bash
set -e
PROJECT_NAME="$1"
mkdir -p "$PROJECT_NAME/src"
echo "init stdout"
echo "init stderr" 1>&2
cat > "$PROJECT_NAME/package.json" <<'EOF'
{"name":"mcp-web-artifact"}
EOF
cat > "$PROJECT_NAME/index.html" <<'EOF'
<!DOCTYPE html><html><body><div id="root"></div></body></html>
EOF
cat > "$PROJECT_NAME/src/main.tsx" <<'EOF'
console.log("main");
EOF
cat > "$PROJECT_NAME/src/App.tsx" <<'EOF'
export default function App() { return null; }
EOF
`,
      'utf-8',
    );
    writeFileSync(
      bundleScriptPath,
      `#!/bin/bash
set -e
echo "bundle stdout"
echo "bundle stderr" 1>&2
echo '<!DOCTYPE html><html><body>artifact</body></html>' > bundle.html
`,
      'utf-8',
    );
    await Bun.$`chmod +x ${initScriptPath} ${bundleScriptPath}`;

    const quiet = parseJsonText<{
      id?: string;
      nodeId?: string;
      path: string;
      metadata?: Record<string, unknown>;
      logs?: { stdout?: { excerpt: string[] }; stderr?: { excerpt: string[] } };
      stdout?: string;
      stderr?: string;
      completedAt?: string;
    }>(
      (await session.client.callTool({
        name: 'canvas_app',
        arguments: {
          action: 'build-artifact',
          title: 'Quiet MCP Artifact',
          appTsx: 'export default function App() { return <main>Quiet MCP Artifact</main>; }',
          initScriptPath,
          bundleScriptPath,
        },
      })) as ToolResultShape,
    );
    expect(quiet.path).toContain('quiet-mcp-artifact.html');
    expect(quiet.id).toBe(quiet.nodeId);
    expect(quiet.stdout).toBeUndefined();
    expect(quiet.stderr).toBeUndefined();
    expect(quiet.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(quiet.logs?.stderr?.excerpt).toContain('bundle stderr');
    expect(quiet.metadata?.sourcePreview).toContain('Quiet MCP Artifact');
    expect(JSON.stringify(quiet.metadata)).not.toContain('<!DOCTYPE html>');

    const compactLayout = parseJsonText<{
      nodes: Array<{ id: string; kind: string; content: string | null }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout' },
      })) as ToolResultShape,
    );
    const compactArtifact = compactLayout.nodes.find((node) => node.id === quiet.nodeId);
    expect(compactArtifact?.kind).toBe('web-artifact');
    expect(compactArtifact?.content).toContain('Web artifact: Quiet MCP Artifact');
    expect(compactArtifact?.content).toContain('App source preview:');
    expect(compactArtifact?.content).not.toContain('<!DOCTYPE html>');

    const verbose = parseJsonText<{
      stdout?: string;
      stderr?: string;
    }>(
      (await session.client.callTool({
        name: 'canvas_app',
        arguments: {
          action: 'build-artifact',
          title: 'Verbose MCP Artifact',
          appTsx: 'export default function App() { return <main>Verbose MCP Artifact</main>; }',
          initScriptPath,
          bundleScriptPath,
          includeLogs: true,
        },
      })) as ToolResultShape,
    );
    expect(verbose.stdout).toContain('bundle stdout');
    expect(verbose.stderr).toContain('bundle stderr');
  });

  test('canvas_evaluate exposes script and accepts it as input', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const evaluateTool = tools.tools.find((tool) => tool.name === 'canvas_webview');
    expect(evaluateTool?.inputSchema.properties).toHaveProperty('script');
    expect(evaluateTool?.inputSchema.properties).toHaveProperty('expression');
    const evaluateProperties = evaluateTool?.inputSchema.properties as
      | Record<string, { description?: string }>
      | undefined;
    expect(evaluateProperties?.script?.description).toContain('async IIFE');

    const result = (await session.client.callTool({
      name: 'canvas_webview',
      arguments: {
        action: 'evaluate',
        script: 'const value = 2 + 2; return value;',
      },
    })) as ToolResultShape;

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('automation WebView');
  });

  test('canvas_get_node exposes normalized title/content and canvas_add_edge supports style/animated', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const edgeTool = tools.tools.find((tool) => tool.name === 'canvas_edge');
    expect(edgeTool?.inputSchema.properties).toHaveProperty('style');
    expect(edgeTool?.inputSchema.properties).toHaveProperty('animated');
    expect(edgeTool?.inputSchema.properties).toHaveProperty('fromSearch');
    expect(edgeTool?.inputSchema.properties).toHaveProperty('toSearch');

    const first = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Edge start',
          content: 'alpha',
        },
      })) as ToolResultShape,
    );
    const second = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Edge end',
          content: 'beta',
        },
      })) as ToolResultShape,
    );

    const edge = parseJsonText<{ id: string; from: string; to: string }>(
      (await session.client.callTool({
        name: 'canvas_edge',
        arguments: {
          action: 'add',
          fromSearch: 'Edge start',
          toSearch: 'Edge end',
          type: 'references',
          style: 'dashed',
          animated: true,
        },
      })) as ToolResultShape,
    );
    expect(edge.id).toBeTruthy();

    const node = parseJsonText<{
      title: string | null;
      content: string | null;
    }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'get', id: first.id },
      })) as ToolResultShape,
    );
    expect(node.title).toBe('Edge start');
    expect(node.content).toBe('alpha');

    const layout = parseJsonText<{
      edges: Array<{ id: string; style?: string; animated?: boolean }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_query',
        arguments: { action: 'layout' },
      })) as ToolResultShape,
    );
    expect(layout.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: edge.id,
          from: first.id,
          to: second.id,
          style: 'dashed',
          animated: true,
        }),
      ]),
    );
  });

  test('canvas_create_group exposes manual frame + childLayout, and canvas_batch/canvas_validate provide parity', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const groupTool = tools.tools.find((tool) => tool.name === 'canvas_group');
    expect(groupTool?.inputSchema.properties).toHaveProperty('childLayout');

    const child = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Grouped child',
          x: 760,
          y: 240,
          width: 220,
          height: 140,
        },
      })) as ToolResultShape,
    );

    const group = parseJsonText<{
      id: string;
      position: { x: number; y: number };
      size: { width: number; height: number };
    }>(
      (await session.client.callTool({
        name: 'canvas_group',
        arguments: {
          action: 'create',
          title: 'Manual group',
          x: 40,
          y: 60,
          width: 960,
          height: 720,
          childIds: [child.id],
          childLayout: 'column',
          full: true,
        },
      })) as ToolResultShape,
    );
    expect(group.position).toEqual({ x: 40, y: 60 });
    expect(group.size).toEqual({ width: 960, height: 720 });

    const aliasChild = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Generic group child',
          x: 1120,
          y: 240,
          width: 220,
          height: 140,
        },
      })) as ToolResultShape,
    );

    const genericGroup = parseJsonText<{ data: { children?: string[] } }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'group',
          title: 'Generic group with children alias',
          children: [aliasChild.id],
          full: true,
        },
      })) as ToolResultShape,
    );
    expect(genericGroup.data.children).toEqual([aliasChild.id]);

    const childIdsChild = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title: 'Generic group childIds child',
          x: 1400,
          y: 240,
          width: 220,
          height: 140,
        },
      })) as ToolResultShape,
    );

    const childIdsGroup = parseJsonText<{ data: { children?: string[] } }>(
      (await session.client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'group',
          title: 'Generic group with childIds',
          childIds: [childIdsChild.id],
          full: true,
        },
      })) as ToolResultShape,
    );
    expect(childIdsGroup.data.children).toEqual([childIdsChild.id]);

    await session.client.callTool({
      name: 'canvas_view',
      arguments: { action: 'clear' },
    });

    const batch = parseJsonText<{
      ok: boolean;
      refs: Record<string, { id: string }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_batch',
        arguments: {
          full: true,
          operations: [
            {
              op: 'node.add',
              assign: 'child',
              args: { type: 'markdown', title: 'Batch child', x: 240, y: 200, width: 240, height: 160 },
            },
            {
              op: 'group.create',
              assign: 'frame',
              args: { title: 'Batch frame', childIds: ['$child.id'] },
            },
          ],
        },
      })) as ToolResultShape,
    );
    expect(batch.ok).toBe(true);

    const validation = parseJsonText<{
      ok: boolean;
      collisions: unknown[];
      containments: Array<{ groupId: string; childId: string }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_query',
        arguments: { action: 'validate' },
      })) as ToolResultShape,
    );
    expect(validation.ok).toBe(true);
    expect(validation.collisions).toEqual([]);
    expect(validation.containments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          groupId: batch.refs.frame.id,
          childId: batch.refs.child.id,
        }),
      ]),
    );
  });

  test('canvas_batch documents bare refs and surfaces partial failure envelopes', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const tools = await session.client.listTools();
    const batchTool = tools.tools.find((tool) => tool.name === 'canvas_batch');
    expect(batchTool?.description).toContain('"$name"');
    expect(batchTool?.description).toContain('non-atomic');

    const success = parseJsonText<{
      ok: boolean;
      refs: Record<string, { id: string }>;
      results: Array<{ ok: boolean; id: string; from?: string; to?: string }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_batch',
        arguments: {
          operations: [
            { op: 'node.add', assign: 'src', args: { type: 'markdown', title: 'Bare source' } },
            { op: 'node.add', assign: 'dst', args: { type: 'markdown', title: 'Bare target' } },
            { op: 'edge.add', assign: 'edge', args: { from: '$src', to: '$dst', type: 'references' } },
          ],
        },
      })) as ToolResultShape,
    );
    expect(success.ok).toBe(true);
    expect(success.results[2]).toMatchObject({
      from: success.refs.src.id,
      to: success.refs.dst.id,
    });

    const failed = (await session.client.callTool({
      name: 'canvas_batch',
      arguments: {
        operations: [
          { op: 'node.add', assign: 'kept', args: { type: 'markdown', title: 'Partial success' } },
          { op: 'edge.add', args: { from: '$kept', to: '$missing', type: 'references' } },
        ],
      },
    })) as ToolResultShape;
    expect(failed.isError).toBe(true);
    expect(
      parseJsonText<{
        ok: boolean;
        failedIndex: number;
        error: string;
        refs: Record<string, { id: string }>;
        results: Array<{ id: string }>;
      }>(failed),
    ).toMatchObject({
      ok: false,
      failedIndex: 1,
      refs: { kept: { id: expect.any(String) } },
      results: [expect.objectContaining({ id: expect.any(String) })],
    });
  });

  test('canvas_batch supports webpage nodes and surfaces fetch status', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const result = parseJsonText<{
      ok: boolean;
      refs: Record<string, { id: string }>;
      results: Array<{
        ok: boolean;
        id: string;
        type: string;
        fetch: { ok: boolean; error?: string };
        error?: string;
      }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_batch',
        arguments: {
          operations: [
            {
              op: 'node.add',
              assign: 'page',
              args: {
                type: 'webpage',
                url: 'https://example.invalid',
              },
            },
          ],
        },
      })) as ToolResultShape,
    );

    expect(result.ok).toBe(true);
    expect(typeof result.refs.page?.id).toBe('string');
    expect(result.results[0]?.type).toBe('webpage');
    expect(result.results[0]?.fetch.ok).toBe(false);
    expect(result.results[0]?.fetch.error).toBeTruthy();
    expect(result.results[0]?.error).toBe(result.results[0]?.fetch.error);
  }, 15000);

  test('canvas_batch supports graph.add operations', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const result = parseJsonText<{
      ok: boolean;
      refs: Record<string, { id: string }>;
      results: Array<{
        ok: boolean;
        id: string;
        type: string;
        size: { width: number; height: number };
        data: Record<string, unknown>;
      }>;
    }>(
      (await session.client.callTool({
        name: 'canvas_batch',
        arguments: {
          full: true,
          operations: [
            {
              op: 'graph.add',
              assign: 'graph',
              args: {
                title: 'Batch graph',
                graphType: 'radar',
                data: [
                  { axis: 'Speed', north: 5, south: 3 },
                  { axis: 'Quality', north: 4, south: 6 },
                ],
                axisKey: 'axis',
                metrics: ['north', 'south'],
                width: 880,
                nodeHeight: 640,
              },
            },
          ],
        },
      })) as ToolResultShape,
    );

    expect(result.ok).toBe(true);
    expect(typeof result.refs.graph?.id).toBe('string');
    expect(result.results[0]?.type).toBe('graph');
    expect(result.results[0]?.size).toEqual({ width: 880, height: 640 });
    expect(result.results[0]?.data.graphConfig).toEqual(
      expect.objectContaining({
        graphType: 'radar',
        axisKey: 'axis',
        metrics: ['north', 'south'],
      }),
    );
  });

  test('canvas_snapshot list/gc/delete actions match CLI snapshot management', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    const savedSnapshots: Array<{ id: string; name: string; createdAt: string }> = [];
    for (const name of ['mcp-alpha', 'mcp-beta', 'mcp-parity-snapshot']) {
      // An unchanged board would REUSE the newest snapshot — change it first.
      await session.client.callTool({
        name: 'canvas_node',
        arguments: { action: 'add', type: 'markdown', title: `delta-${name}` },
      });
      const saved = parseJsonText<{
        ok: boolean;
        id: string;
        snapshot: { id: string; name: string; createdAt: string };
      }>(
        (await session.client.callTool({
          name: 'canvas_snapshot',
          arguments: { action: 'save', name },
        })) as ToolResultShape,
      );
      expect(saved.ok).toBe(true);
      savedSnapshots.push(saved.snapshot);
      // Deliberate 2ms gap: snapshots sort/filter by millisecond createdAt, so each needs a distinct timestamp.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const saved = { ok: true, id: savedSnapshots[2]!.id, snapshot: savedSnapshots[2]! };
    expect(saved.ok).toBe(true);
    expect(saved.id).toBe(saved.snapshot.id);

    const listed = parseJsonText<{ snapshots: Array<{ id: string; name: string }> }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: { action: 'list', limit: 2 },
      })) as ToolResultShape,
    );
    expect(listed.snapshots.map((snapshot) => snapshot.name)).toEqual(['mcp-parity-snapshot', 'mcp-beta']);

    const filtered = parseJsonText<{ snapshots: Array<{ id: string; name: string }> }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: { action: 'list', query: 'alpha', all: true },
      })) as ToolResultShape,
    );
    expect(filtered.snapshots.map((snapshot) => snapshot.name)).toEqual(['mcp-alpha']);

    const dateFiltered = parseJsonText<{ snapshots: Array<{ id: string; name: string; createdAt: string }> }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: {
          action: 'list',
          all: true,
          after: savedSnapshots[1]!.createdAt,
          before: savedSnapshots[1]!.createdAt,
        },
      })) as ToolResultShape,
    );
    expect(dateFiltered.snapshots.map((snapshot) => snapshot.name)).toEqual(['mcp-beta']);

    const preview = parseJsonText<{ ok: boolean; kept: number; dryRun: boolean; deleted: Array<{ name: string }> }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: { action: 'gc', keep: 2, dryRun: true },
      })) as ToolResultShape,
    );
    expect(preview.ok).toBe(true);
    expect(preview.kept).toBe(2);
    expect(preview.dryRun).toBe(true);
    expect(preview.deleted.map((snapshot) => snapshot.name)).toEqual(['mcp-alpha']);

    const deleted = parseJsonText<{ ok: boolean; deleted: string }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: {
          action: 'delete',
          id: saved.snapshot.id,
        },
      })) as ToolResultShape,
    );
    expect(deleted).toEqual({ ok: true, deleted: saved.snapshot.id });

    const afterDelete = parseJsonText<{ snapshots: Array<{ id: string; name: string }> }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: { action: 'list', all: true },
      })) as ToolResultShape,
    );
    expect(afterDelete.snapshots.some((snapshot) => snapshot.id === saved.snapshot.id)).toBe(false);
  });

  test('canvas_snapshot restore returns a compact summary instead of the full layout', async () => {
    const session = await createMcpSession();
    cleanup.push(async () => {
      await closeTransportAndReapChild(session.transport);
      removeTestWorkspace(session.workspaceRoot);
    });

    await session.client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'add',
        type: 'markdown',
        title: 'Snapshot node',
        content: 'snapshot content',
      },
    });
    const saved = parseJsonText<{ id: string }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: { action: 'save', name: 'compact restore' },
      })) as ToolResultShape,
    );
    await session.client.callTool({ name: 'canvas_view', arguments: { action: 'clear' } });

    const restored = parseJsonText<{
      ok: boolean;
      restored: string;
      summary: { nodeCount: number; edgeCount: number; nodesByType: Record<string, number> };
      layout?: unknown;
    }>(
      (await session.client.callTool({
        name: 'canvas_snapshot',
        arguments: { action: 'restore', id: saved.id },
      })) as ToolResultShape,
    );

    expect(restored.ok).toBe(true);
    expect(restored.restored).toBe(saved.id);
    expect(restored.summary).toMatchObject({
      nodeCount: 1,
      edgeCount: 0,
      nodesByType: { markdown: 1 },
    });
    expect(restored.layout).toBeUndefined();
  });
});
