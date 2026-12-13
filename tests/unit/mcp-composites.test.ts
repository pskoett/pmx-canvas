// Parity + behavior tests for the plan-006 composite (action-discriminated)
// MCP tools. Each composite action dispatches to the same registered operation
// as its legacy standalone tool, reusing that op's buildInput/formatResult — so
// a composite action and its standalone tool must return identical results. The
// head-to-head reads below prove that; the mutation cases prove the wiring.
import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import type { MemoryGraph } from '../../src/shared/memory-graph.ts';
import type { ContextRead } from '../../src/server/context-reads.ts';
import { canvasState } from '../../src/server/canvas-state.ts';
import { diffLayouts, formatDiff } from '../../src/server/mutation-history.ts';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { executeOperation } from '../../src/server/operations/registry.ts';
import {
  createTestWorkspace,
  getAvailablePort,
  makeNode,
  removeTestWorkspace,
  resetCanvasForTests,
} from './helpers.ts';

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
    'content-type': 'application/json',
    'x-pmx-workbench': '1',
    'x-pmx-workbench-token': JSON.parse(encoded) as string,
  };
}

const sessions: Array<{ transport: StdioClientTransport; workspaceRoot: string }> = [];

async function createMcpSession(
  seed?: (root: string) => void,
  app = false,
): Promise<{ client: Client; port: number; workspaceRoot: string }> {
  const workspaceRoot = createTestWorkspace('pmx-canvas-mcp-composites-');
  seed?.(workspaceRoot);
  const port = await getAvailablePort();
  const transport = new StdioClientTransport({
    command: 'bun',
    args: app
      ? ['run', fileURLToPath(new URL('../../src/cli/index.ts', import.meta.url)), '--mcp-app']
      : ['run', mcpServerPath],
    cwd: workspaceRoot,
    env: { ...process.env, PMX_CANVAS_DISABLE_BROWSER_OPEN: '1', PMX_CANVAS_PORT: String(port) },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'pmx-canvas-mcp-composites-test', version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);
  sessions.push({ transport, workspaceRoot });
  return { client, port, workspaceRoot };
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<ToolResultShape> {
  return (await client.callTool({ name, arguments: args })) as ToolResultShape;
}

/**
 * Resolve the HTTP base URL of the in-process canvas server the MCP session
 * started. It binds the requested port, but may fall back if taken — probe a
 * small window from `port` upward until /health answers.
 */
async function resolveBaseUrl(port: number): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt++) {
    for (let offset = 0; offset < 8; offset++) {
      const baseUrl = `http://127.0.0.1:${port + offset}`;
      try {
        const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(300) });
        if (response.ok) return baseUrl;
      } catch {
        // server not up yet on this candidate — keep probing.
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Canvas server did not become reachable.');
}

afterEach(async () => {
  while (sessions.length > 0) {
    const session = sessions.pop();
    if (!session) continue;
    await session.transport.close();
    removeTestWorkspace(session.workspaceRoot);
  }
});

describe('MCP composite tools (plan-006)', () => {
  test('knowledge lifecycle actions have MCP/HTTP/CLI parity without a Home board switch', async () => {
    const { client, port } = await createMcpSession();
    try {
      const lifecycle = { decayType: 'decision', rate: 'durable', triggers: [], revalidationMethod: 'check decision' };
      const result = await call(client, 'canvas_board', {
        action: 'category-set',
        category: { ...lifecycle, id: 'decisions', name: 'Decisions', glyph: 'D' },
      });
      expect(result.isError).not.toBe(true);
      const base = await resolveBaseUrl(port);
      expect(await (await fetch(`${base}/api/canvas/boards`)).json()).toMatchObject({ activeBoardId: null });
      const preset = {
        id: 'verification',
        name: 'Verification',
        vocabulary: [{ kind: 'qualifies', ink: 'informs', directed: true }],
      };
      expect(
        parseJsonText<{ ok: boolean; preset: typeof preset }>(
          await call(client, 'canvas_board', { action: 'relation-preset-set', preset }),
        ),
      ).toEqual({
        ok: true,
        preset,
      });
      const shared = (await (await fetch(`${base}/api/canvas/knowledge`)).json()) as { relationPresets: unknown[] };
      expect(shared.relationPresets).toContainEqual(preset);
      const presetCli = Bun.spawn(
        [
          'bun',
          'run',
          fileURLToPath(new URL('../../src/cli/index.ts', import.meta.url)),
          'board',
          'knowledge',
          'relation-preset-remove',
          JSON.stringify({ id: preset.id }),
          '--server-url',
          base,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const presetOutput = await new Response(presetCli.stdout).text();
      expect(await presetCli.exited).toBe(0);
      expect(JSON.parse(presetOutput)).toEqual({ ok: true, id: preset.id });
      expect(
        (
          await call(client, 'canvas_board', {
            action: 'folder-set',
            path: 'A/B',
            categoryId: 'decisions',
            lifecycleOverride: null,
          })
        ).isError,
      ).not.toBe(true);
      const list = parseJsonText(await call(client, 'canvas_board', { action: 'knowledge-list' }));
      expect(list).toEqual(await (await fetch(`${base}/api/canvas/knowledge`)).json());
      expect((await call(client, 'canvas_board', { action: 'category-remove', id: 'decisions' })).isError).toBe(true);
      const refused = await fetch(`${base}/api/canvas/knowledge/category/decisions`, { method: 'DELETE' });
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toContain('A/B');
      await call(client, 'canvas_board', {
        action: 'category-set',
        category: { ...lifecycle, id: 'unused', name: 'Unused', glyph: 'U' },
      });
      expect(
        parseJsonText<{ ok: boolean; id: string }>(
          await call(client, 'canvas_board', { action: 'category-remove', id: 'unused' }),
        ),
      ).toEqual({
        ok: true,
        id: 'unused',
      });
      await call(client, 'canvas_board', {
        action: 'category-set',
        category: { ...lifecycle, id: 'unused', name: 'Unused', glyph: 'U' },
      });
      const removed = await fetch(`${base}/api/canvas/knowledge/category/unused`, { method: 'DELETE' });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ ok: true, id: 'unused' });
      await call(client, 'canvas_board', {
        action: 'category-set',
        category: { ...lifecycle, id: 'unused', name: 'Unused', glyph: 'U' },
      });
      const removalCli = Bun.spawn(
        [
          'bun',
          'run',
          fileURLToPath(new URL('../../src/cli/index.ts', import.meta.url)),
          'board',
          'knowledge',
          'category-remove',
          '{"id":"unused"}',
          '--server-url',
          base,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const removalOutput = await new Response(removalCli.stdout).text();
      expect(await removalCli.exited).toBe(0);
      expect(JSON.parse(removalOutput)).toEqual({ ok: true, id: 'unused' });
      expect(await (await fetch(`${base}/api/canvas/boards`)).json()).toMatchObject({ activeBoardId: null });
      const board = parseJsonText<{ board: { id: string } }>(
        await call(client, 'canvas_board', { action: 'create', name: 'Lifecycle', folder: 'A/B' }),
      ).board;
      await call(client, 'canvas_board', { action: 'open', id: board.id });
      const node = parseJsonText<{ id: string }>(
        await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Decision' }),
      );
      expect(
        (
          await call(client, 'canvas_node', {
            action: 'lifecycle-set',
            id: node.id,
            lifecycleOverride: { ...lifecycle, rate: 'slow' },
            expectedBoardId: board.id,
          })
        ).isError,
      ).not.toBe(true);
      expect(
        (
          await call(client, 'canvas_node', {
            action: 'review',
            id: node.id,
            outcome: 'retire',
            evidence: 'superseded',
            applied: true,
          })
        ).isError,
      ).not.toBe(true);
      const get = () => call(client, 'canvas_node', { action: 'lifecycle-get', id: node.id });
      expect(parseJsonText(await get())).toMatchObject({
        retired: true,
        lastValidation: null,
        category: { id: 'decisions' },
        lifecycle: { rate: 'slow' },
      });
      expect(
        (await call(client, 'canvas_node', { action: 'lifecycle-restore', id: node.id, evidence: 'needed' })).isError,
      ).not.toBe(true);
      const effective = parseJsonText(await get());
      expect(effective).toEqual(await (await fetch(`${base}/api/canvas/node/${node.id}/lifecycle`)).json());
      const child = Bun.spawn(
        [
          'bun',
          'run',
          fileURLToPath(new URL('../../src/cli/index.ts', import.meta.url)),
          'board',
          'lifecycle',
          'get',
          JSON.stringify({ id: node.id }),
          '--server-url',
          base,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const stdout = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(JSON.parse(stdout)).toEqual(effective);
    } finally {
      await client.close();
    }
  });

  test.each([false, true])('duplicate-id edges remain qualified in MCP reads (app=%s)', async (app) => {
    let sourceBoard = '';
    let targetBoard = '';
    const { client, port } = await createMcpSession((root) => {
      resetCanvasForTests(root);
      canvasState.loadFromDisk({ clearExisting: true });
      targetBoard = canvasState.createBoard('B')!.id;
      canvasState.switchBoard(targetBoard);
      canvasState.addNode(makeNode({ id: 'x', type: 'markdown', data: { title: 'Remote x', content: 'B' } }));
      sourceBoard = canvasState.createBoard('A')!.id;
      canvasState.switchBoard(sourceBoard);
      for (const id of ['s', 'x'])
        canvasState.addNode(makeNode({ id, type: 'markdown', data: { title: id, content: 'A' } }));
      canvasState.addEdge({ id: 'remote', from: 's', to: 'x', toBoardId: targetBoard, type: 'references' });
      canvasState.addEdge({ id: 'qualified', from: 's', to: 'x', toBoardId: sourceBoard, type: 'references' });
      canvasState.addEdge({ id: 'local', from: 's', to: 'x', type: 'flow' });
      canvasState.setContextPins(['s', 'x']);
      canvasState.close();
    }, app);
    if (app) {
      const read = async (id: string) =>
        parseJsonText<{ edges: Array<{ id: string; toBoardId?: string }> }>(
          await call(client, 'pmx_read_node', { boardId: sourceBoard, id }),
        );
      const source = await read('s');
      expect(source.edges.find((edge) => edge.id === 'remote')?.toBoardId).toBe(targetBoard);
      const target = await read('x');
      expect(target.edges.map((edge) => edge.id).sort()).toEqual(['local', 'qualified']);
      expect(target.edges.find((edge) => edge.id === 'qualified')?.toBoardId).toBe(sourceBoard);
    } else {
      const resource = await client.readResource({ uri: 'canvas://pinned-context' });
      const item = resource.contents[0];
      if (!item || !('text' in item)) throw new Error('Expected pinned context text');
      const context = JSON.parse(item.text) as { edges: Array<{ id: string; toBoardId?: string }> };
      expect(context.edges.map((edge) => edge.id).sort()).toEqual(['local', 'qualified']);
      expect(context.edges.find((edge) => edge.id === 'qualified')?.toBoardId).toBe(sourceBoard);
      const base = await resolveBaseUrl(port);
      const reads = (await (await fetch(`${base}/api/canvas/ax/context-reads`)).json()) as { reads: ContextRead[] };
      const pinnedRead = reads.reads.find((read) => read.resource === 'canvas://pinned-context');
      expect(pinnedRead?.deliveredNodeIds.sort()).toEqual(['s', 'x']);
      expect(pinnedRead?.seenLinks).toEqual({});
      const ink = await fetch(`${base}/api/canvas/annotation`, {
        method: 'POST',
        headers: await trustedHumanHeaders(base),
        body: JSON.stringify({
          type: 'freehand',
          points: [
            { x: 110, y: 110 },
            { x: 120, y: 120 },
          ],
        }),
      });
      expect(ink.ok).toBe(true);
      await client.readResource({ uri: 'canvas://ax-context' });
      await client.getPrompt({ name: 'pmx-current-context' });
      const axReads = (await (await fetch(`${base}/api/canvas/ax/context-reads`)).json()) as { reads: ContextRead[] };
      for (const resource of ['canvas://ax-context', 'pmx-current-context']) {
        const read = axReads.reads.find((item) => item.resource === resource);
        expect(read?.deliveredNodeIds.sort()).toEqual(['s', 'x']);
        expect(read?.seenLinks).toEqual({});
      }
    }
    await client.close();
  });

  test.each([
    'diff',
    'ghost',
  ])('snapshot diff and automatic ghosts preserve cross-board identity (%s)', async (consumer) => {
    const root = createTestWorkspace('pmx-edge-consumers-');
    try {
      resetCanvasForTests(root);
      canvasState.loadFromDisk({ clearExisting: true });
      const target = canvasState.createBoard('B')!.id;
      canvasState.switchBoard(target);
      canvasState.addNode(makeNode({ id: 'x', type: 'markdown' }));
      const source = canvasState.createBoard('A')!.id;
      canvasState.switchBoard(source);
      for (const id of ['s', 'x']) canvasState.addNode(makeNode({ id, type: 'markdown' }));
      const edge = { id: 'remote', from: 's', to: 'x', toBoardId: target, type: 'references' as const };
      const empty = { nodes: [], edges: [] };
      if (consumer === 'diff') {
        expect(diffLayouts('empty', empty, { ...empty, edges: [edge] }).addedEdges).toEqual([edge]);
        expect(diffLayouts('remote', { ...empty, edges: [edge] }, empty).removedEdges).toEqual([edge]);
        expect(formatDiff(diffLayouts('empty', empty, { ...empty, edges: [edge] }))).toContain(`s → ${target}/x`);
        expect(formatDiff(diffLayouts('remote', { ...empty, edges: [edge] }, empty))).toContain(`s → ${target}/x`);
        return;
      }
      const base = startCanvasServer({ workspaceRoot: root, port: 0 });
      expect(base).not.toBeNull();
      for (const toBoardId of [target, source, undefined]) {
        const { seq } = (await (await fetch(`${base}/api/workbench/poll`)).json()) as { seq: number };
        const added = (await executeOperation('edge.add', { from: 's', to: 'x', toBoardId, type: 'references' })) as {
          id: string;
        };
        const { events } = (await (await fetch(`${base}/api/workbench/poll?since=${seq}`)).json()) as {
          events: Array<{ event: string }>;
        };
        expect(events.some((entry) => entry.event === 'ax-intent')).toBe(toBoardId !== target);
        canvasState.removeEdge(added.id);
      }
    } finally {
      stopCanvasServer();
      removeTestWorkspace(root);
    }
  });

  test('canvas_query graph records the same board-qualified summary reads as HTTP and graph resources', async () => {
    const { client, port } = await createMcpSession();
    await call(client, 'canvas_query', { action: 'layout' }); // starts the lazy daemon
    const base = await resolveBaseUrl(port);
    const headers = await trustedHumanHeaders(base);
    for (const name of ['First', 'Second']) {
      const board = parseJsonText<{ board: { id: string } }>(
        await call(client, 'canvas_board', { action: 'create', name }),
      );
      expect(
        (
          await fetch(`${base}/api/canvas/boards/open`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id: board.board.id }),
          })
        ).ok,
      ).toBe(true);
      const card = parseJsonText<{ id: string }>(
        await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: `${name} card` }),
      );
      const peer = parseJsonText<{ id: string }>(
        await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: `${name} peer` }),
      );
      expect(
        (await call(client, 'canvas_edge', { action: 'add', from: card.id, to: peer.id, type: 'references' })).isError,
      ).not.toBe(true);
    }
    const reads = async () =>
      ((await (await fetch(`${base}/api/canvas/ax/context-reads`, { headers })).json()) as { reads: ContextRead[] })
        .reads;
    const capture = async (invoke: () => Promise<unknown>) => {
      const before = (await reads())[0]?.seq ?? 0;
      await invoke();
      return (await reads())
        .filter((read) => read.seq > before)
        .map((read) => ({
          boardId: read.boardId,
          readNodes: read.readNodes,
          seenLinks: read.seenLinks,
          pinnedNodeIds: read.pinnedNodeIds,
          deliveredNodeIds: read.deliveredNodeIds,
        }))
        .sort((a, b) => String(a.boardId).localeCompare(String(b.boardId)));
    };
    const http = await capture(async () => {
      expect((await fetch(`${base}/api/canvas/memory-graph`)).ok).toBe(true);
    });
    const resource = await capture(() => client.readResource({ uri: 'canvas://graph' }));
    let graph!: MemoryGraph;
    const composite = await capture(async () => {
      const result = await call(client, 'canvas_query', { action: 'graph' });
      expect(result.isError).not.toBe(true);
      graph = parseJsonText<MemoryGraph>(result);
    });
    expect(http).toHaveLength(2);
    expect(
      http.every((read) => Object.keys(read.seenLinks).length === 2 && Object.keys(read.readNodes).length === 0),
    ).toBe(true);
    expect(resource).toEqual(http);
    expect(composite).toEqual(http);
    const focus = graph.nodes.find((node) => node.cardId)!.key;
    const shallow = await capture(async () => {
      const result = parseJsonText<MemoryGraph>(
        await call(client, 'canvas_query', { action: 'graph', focus, depth: 0 }),
      );
      expect(result.nodes).toHaveLength(1);
      expect(result.nodes[0]?.linksComplete).toBe(false);
    });
    expect(shallow).toHaveLength(1);
    expect(shallow[0]?.seenLinks).toEqual({});
    expect(shallow[0]?.readNodes).toEqual({});

    const destination = graph.nodes.find((node) => node.kind === 'board' && node.title === 'First')!;
    const source = graph.nodes.find((node) => node.kind === 'board' && node.title === 'Second')!;
    const portal = await call(client, 'canvas_node', {
      action: 'add',
      type: 'board',
      title: 'First board portal',
      data: { boardId: destination.boardId },
    });
    expect(portal.isError).not.toBe(true);
    const portalId = parseJsonText<{ id: string }>(portal).id;
    const linked = parseJsonText<MemoryGraph>(await call(client, 'canvas_query', { action: 'graph' }));
    expect(linked.edges).toContainEqual(
      expect.objectContaining({
        kind: 'portal',
        source: { boardId: source.boardId, cardId: portalId },
        target: { boardId: destination.boardId },
        missing: false,
      }),
    );
  }, 30000);

  test('canvas_node transports Mermaid fit data on add and update', async () => {
    const { client, port } = await createMcpSession();
    try {
      const invalid = await call(client, 'canvas_node', { action: 'add', type: 'mermaid', content: 42 });
      expect(invalid.isError).toBe(true);
      const added = parseJsonText<{ id: string }>(
        await call(client, 'canvas_node', {
          action: 'add',
          type: 'mermaid',
          content: 'flowchart TD; A-->B',
          data: { fit: 'none' },
        }),
      );
      const baseUrl = await resolveBaseUrl(port);
      const before = await (await fetch(`${baseUrl}/api/canvas/surface/${added.id}`)).text();
      expect(before).toContain('data-fit="none"');
      const update = await call(client, 'canvas_node', { action: 'update', id: added.id, data: { fit: 'contain' } });
      expect(update.isError).not.toBe(true);
      const after = await (await fetch(`${baseUrl}/api/canvas/surface/${added.id}`)).text();
      expect(after).toContain('data-fit="contain"');
      expect(after).toContain('flowchart TD; A--&gt;B');
    } finally {
      await client.close();
    }
  }, 30000);

  test('canvas_node folds add/get/update/remove', async () => {
    const { client } = await createMcpSession();

    const added = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Composite', content: '# Hi' }),
    );
    expect(added.id).toBeTruthy();

    // node.get formatResult returns the compact node payload at top level
    // (known expected output — canvas_get_node no longer exists standalone).
    const viaComposite = parseJsonText<{ id?: string; type?: string; title?: string }>(
      await call(client, 'canvas_node', { action: 'get', id: added.id }),
    );
    expect(viaComposite.id).toBe(added.id);
    expect(viaComposite.type).toBe('markdown');
    expect(viaComposite.title).toBe('Composite');

    await call(client, 'canvas_node', { action: 'update', id: added.id, title: 'Renamed' });
    // node.get formatResult returns the compact node payload at top level.
    const afterUpdate = parseJsonText<{ title?: string }>(
      await call(client, 'canvas_node', { action: 'get', id: added.id }),
    );
    expect(afterUpdate.title).toBe('Renamed');

    const removed = parseJsonText<{ ok?: boolean }>(
      await call(client, 'canvas_node', { action: 'remove', id: added.id }),
    );
    expect(removed.ok).toBe(true);
    const missing = await call(client, 'canvas_node', { action: 'get', id: added.id });
    expect(missing.isError).toBe(true);
  }, 30000);

  test('layout and node reads target inactive boards without opening them', async () => {
    const { client, port } = await createMcpSession();
    const added = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Target', content: 'Target body' }),
    );
    expect((await call(client, 'canvas_pin_nodes', { nodeIds: [added.id] })).isError).not.toBe(true);
    const base = await resolveBaseUrl(port);
    const original = (await (await fetch(`${base}/api/canvas/boards`)).json()) as { activeBoardId: string };
    const other = parseJsonText<{ board: { id: string } }>(
      await call(client, 'canvas_board', { action: 'create', name: 'Other' }),
    );
    await fetch(`${base}/api/canvas/boards/open`, {
      method: 'POST',
      headers: await trustedHumanHeaders(base),
      body: JSON.stringify({ id: other.board.id }),
    });
    const layout = parseJsonText<{ summary: { pinnedCount: number }; nodes: Array<{ id: string }> }>(
      await call(client, 'canvas_query', { action: 'layout', board: original.activeBoardId }),
    );
    expect(layout.nodes.map((node) => node.id)).toEqual([added.id]);
    expect(layout.summary.pinnedCount).toBe(1);
    const node = parseJsonText<{ id: string; data: { content: string } }>(
      await call(client, 'canvas_node', { action: 'get', id: added.id, board: original.activeBoardId, full: true }),
    );
    expect(node.data.content).toBe('Target body');
    const active = (await (await fetch(`${base}/api/canvas/boards`)).json()) as { activeBoardId: string };
    expect(active.activeBoardId).toBe(other.board.id);
    expect((await call(client, 'canvas_query', { action: 'layout', board: 'missing' })).isError).toBe(true);
  }, 30000);

  test('canvas_query search forwards intersecting board/folder filters and explicit active scope', async () => {
    const { client, port } = await createMcpSession();
    try {
      const boards: string[] = [];
      const ids: string[] = [];
      for (const [index, folder] of ['Search', 'Search/Child', 'Searchable', ''].entries()) {
        const { board } = parseJsonText<{ board: { id: string } }>(
          await call(client, 'canvas_board', { action: 'create', name: `Filter ${index}`, folder }),
        );
        boards.push(board.id);
        await call(client, 'canvas_board', { action: 'open', id: board.id });
        ids.push(
          parseJsonText<{ id: string }>(
            await call(client, 'canvas_node', {
              action: 'add',
              type: 'markdown',
              title: index === 3 ? 'Needle' : 'Overview',
              content: 'Needle',
            }),
          ).id,
        );
      }
      const base = await resolveBaseUrl(port);
      const search = async (options: Record<string, unknown> = {}) => {
        const response = await call(client, 'canvas_query', { action: 'search', query: 'Needle absent', ...options });
        expect(response.isError).not.toBe(true);
        const result = parseJsonText<{ results: Array<{ id: string }> }>(response);
        expect(await (await fetch(`${base}/api/canvas/boards`)).json()).toMatchObject({ activeBoardId: boards[3] });
        return result.results.map((hit) => hit.id);
      };
      expect(await search()).toEqual([ids[3]!]);
      expect((await search({ folder: ' Search ' })).sort()).toEqual(ids.slice(0, 2).sort());
      expect(await search({ boardId: boards[1], folder: 'Search', limit: 1 })).toEqual([ids[1]!]);
      expect(await search({ boardId: boards[1], folder: 'Search/Child', scope: 'library' })).toEqual([ids[1]!]);
      expect(await search({ boardId: boards[2], folder: 'Search' })).toEqual([]);
      expect(await search({ boardId: 'missing' })).toEqual([]);
      expect(await search({ folder: 'missing' })).toEqual([]);
      expect(await search({ folder: '' })).toEqual([ids[3]!]);
      expect(await search({ scope: 'active', folder: 'Search' })).toEqual([]);
      expect(await search({ scope: 'active', boardId: boards[1] })).toEqual([]);
      expect(await search({ scope: 'active', folder: '', boardId: boards[3] })).toEqual([ids[3]!]);
    } finally {
      await client.close();
    }
  }, 30000);

  test('canvas_query folds search/layout', async () => {
    const { client } = await createMcpSession();
    const added = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Findable', content: 'needle' }),
    );

    // search.formatResult's known shape (canvas_search no longer exists standalone).
    const searchComposite = parseJsonText<{ query?: string; resultCount?: number; results?: Array<{ id?: string }> }>(
      await call(client, 'canvas_query', { action: 'search', query: 'Findable' }),
    );
    expect(searchComposite.query).toBe('Findable');
    expect(searchComposite.resultCount).toBe(1);
    expect(searchComposite.results?.[0]?.id).toBe(added.id);

    // layout.get's compact projection includes the newly-added node
    // (canvas_get_layout no longer exists standalone).
    const layoutComposite = parseJsonText<{ nodes?: Array<{ id?: string }> }>(
      await call(client, 'canvas_query', { action: 'layout' }),
    );
    expect(layoutComposite.nodes?.some((node) => node.id === added.id)).toBe(true);
  }, 30000);

  test('canvas_query validate returns the board-summary validation shape', async () => {
    const { client } = await createMcpSession();
    await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Validatable', content: 'x' });

    // Known expected output of validate.get's CanvasValidationResult shape
    // (canvas_validate no longer exists standalone): ok + a board summary,
    // not a generic { ok } envelope.
    const validateComposite = parseJsonText<{ ok?: boolean; summary?: { nodes?: number } }>(
      await call(client, 'canvas_query', { action: 'validate' }),
    );
    expect(typeof validateComposite.ok).toBe('boolean');
    expect(validateComposite.summary?.nodes).toBeGreaterThanOrEqual(1);
  }, 30000);

  test('canvas_view remove-annotation removes a drawn annotation; a missing id is a loud error', async () => {
    const { client, port } = await createMcpSession();
    // A tool call triggers ensureCanvas(), which starts the in-process canvas
    // HTTP server (lazily — not at connect time).
    await call(client, 'canvas_query', { action: 'layout' });
    const baseUrl = await resolveBaseUrl(port);
    const annotationId = 'ann-composite-test';
    const created = await call(client, 'canvas_view', {
      action: 'add-annotation',
      id: annotationId,
      points: [
        { x: -15, y: 30 },
        { x: 60, y: 110 },
      ],
    });
    expect(created.isError ?? false).toBe(false);
    const layout = await (await fetch(`${baseUrl}/api/canvas/state`)).json();
    expect(layout.annotations).toMatchObject([{ id: annotationId, bounds: { x: -15, y: 30, width: 75, height: 80 } }]);

    const removed = parseJsonText<{ ok?: boolean; removed?: string }>(
      await call(client, 'canvas_view', { action: 'remove-annotation', id: annotationId }),
    );
    expect(removed.ok).toBe(true);
    expect(removed.removed).toBe(annotationId);

    // A non-existent id is a loud error (404 OperationError → isError tool result).
    const missing = await call(client, 'canvas_view', { action: 'remove-annotation', id: 'does-not-exist' });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain('not found');

    // An OMITTED id fails at composite dispatch with the tool, action, and field
    // named (M6 per-action required-field enforcement) — not a misleading 404 and
    // not a deep handler error.
    const noId = await call(client, 'canvas_view', { action: 'remove-annotation' });
    expect(noId.isError).toBe(true);
    expect(textOf(noId)).toContain('requires "id"');
  }, 30000);

  test('canvas_render describe-schema/validate/add-graph', async () => {
    const { client } = await createMcpSession();

    // Known expected output of schema.describe (canvas_describe_schema no
    // longer exists standalone): the deterministic describeCanvasSchema()
    // shape, including mcp.nodeTypeRouting per the tool description.
    const schemaComposite = parseJsonText<{
      ok?: boolean;
      source?: string;
      mcp?: { nodeTypeRouting?: Record<string, string> };
    }>(await call(client, 'canvas_render', { action: 'describe-schema' }));
    expect(schemaComposite.ok).toBe(true);
    expect(schemaComposite.source).toBe('running-server');
    expect(schemaComposite.mcp?.nodeTypeRouting).toBeTruthy();

    const formSpec = { type: 'Input', props: { label: 'Postcode', value: 'nw1 6xe' } };
    const formValidation = parseJsonText<{
      ok: boolean;
      warnings: string[];
      normalizedSpec: { state: Record<string, unknown>; elements: Record<string, { props: Record<string, unknown> }> };
    }>(await call(client, 'canvas_render', { action: 'validate', type: 'json-render', spec: formSpec }));
    expect(formValidation.ok).toBe(true);
    expect(formValidation.warnings).toEqual([]);
    expect(formValidation.normalizedSpec.state).toEqual({ form: { root: 'nw1 6xe' } });
    expect(formValidation.normalizedSpec.elements.root.props.value).toEqual({ $bindState: '/form/root' });
    const formCreated = parseJsonText<{ warnings: string[]; sizeAdjustment: { reason: string } }>(
      await call(client, 'canvas_render', { action: 'add-json-render', spec: formSpec }),
    );
    expect(formCreated.warnings).toEqual(formValidation.warnings);
    const readOnlyValidation = parseJsonText<{ warnings: string[] }>(
      await call(client, 'canvas_render', {
        action: 'validate',
        type: 'json-render',
        spec: { type: 'Input', props: { label: 'Postcode', value: { $state: '/postcode' } } },
      }),
    );
    expect(readOnlyValidation.warnings).toHaveLength(1);
    expect(readOnlyValidation.warnings[0]).toContain('elements.root.props.value');
    expect(readOnlyValidation.warnings[0]).toContain('$bindState');
    expect(formCreated.sizeAdjustment.reason).toBe('defaulted');

    const valid = parseJsonText<{ ok?: boolean }>(
      await call(client, 'canvas_render', {
        action: 'validate',
        type: 'graph',
        graphType: 'bar',
        data: [{ label: 'A', value: 1 }],
        xKey: 'label',
        yKey: 'value',
      }),
    );
    expect(valid.ok).toBe(true);

    const graph = parseJsonText<{
      id?: string;
      url?: string;
      sizeAdjustment?: {
        requested: { width: number | null; height: number | null };
        applied: { width: number; height: number };
        reason: string;
      };
    }>(
      await call(client, 'canvas_render', {
        action: 'add-graph',
        title: 'Bars',
        graphType: 'bar',
        data: [{ label: 'A', value: 1 }],
        xKey: 'label',
        yKey: 'value',
      }),
    );
    expect(graph.id).toBeTruthy();
    expect(graph.url).toContain('/api/canvas/json-render/view?nodeId=');
    expect(graph.sizeAdjustment).toEqual({
      requested: { width: null, height: null },
      applied: { width: 760, height: 520 },
      reason: 'defaulted',
    });
  }, 30000);

  test('canvas_node reports clamped creation and the actual unclamped update size', async () => {
    const { client } = await createMcpSession();
    const created = parseJsonText<{ id: string; sizeAdjustment?: unknown }>(
      await call(client, 'canvas_node', {
        action: 'add',
        type: 'markdown',
        content: 'Size receipt',
        width: 123,
        height: 97,
      }),
    );
    expect(created.sizeAdjustment).toEqual({
      requested: { width: 123, height: 97 },
      applied: { width: 360, height: 180 },
      reason: 'clamped-to-minimum',
    });
    for (const full of [false, true]) {
      const updated = parseJsonText<{ node: { size: { width: number; height: number } }; sizeAdjustment?: unknown }>(
        await call(client, 'canvas_node', { action: 'update', id: created.id, width: 201, height: 109, full }),
      );
      expect(updated.node.size).toEqual({ width: 201, height: 109 });
      expect(updated.sizeAdjustment).toBeUndefined();
    }
  }, 30000);

  test('canvas_edge folds add/remove', async () => {
    const { client } = await createMcpSession();
    const a = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'A' }),
    );
    const b = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'B' }),
    );

    const edge = parseJsonText<{ id?: string; from?: string; to?: string; type?: string }>(
      await call(client, 'canvas_edge', { action: 'add', from: a.id, to: b.id, type: 'flow' }),
    );
    expect(edge.id).toBeTruthy();
    expect(edge.from).toBe(a.id);
    expect(edge.to).toBe(b.id);
    expect(edge.type).toBe('flow');

    const removed = parseJsonText<{ ok?: boolean; removed?: string }>(
      await call(client, 'canvas_edge', { action: 'remove', id: edge.id }),
    );
    expect(removed.ok).toBe(true);

    // The advertised legacy alias `edge_id` must satisfy the required-field
    // check too (the handler reads edge_id ?? id) — it must dispatch, not be
    // rejected pre-dispatch as missing "id".
    const edge2 = parseJsonText<{ id?: string }>(
      await call(client, 'canvas_edge', { action: 'add', from: a.id, to: b.id, type: 'flow' }),
    );
    const removedViaAlias = parseJsonText<{ ok?: boolean }>(
      await call(client, 'canvas_edge', { action: 'remove', edge_id: edge2.id }),
    );
    expect(removedViaAlias.ok).toBe(true);
  }, 30000);

  test('canvas_snapshot diff action takes `snapshot` (the one remapped field)', async () => {
    const { client } = await createMcpSession();
    await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Diff base' });
    const saved = parseJsonText<{ ok?: boolean; id?: string }>(
      await call(client, 'canvas_snapshot', { action: 'save', name: 'diff-pin' }),
    );
    expect(saved.ok).toBe(true);
    await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Diff extra' });

    // The public field is `snapshot` (id or name), remapped onto the op's `id`.
    const diff = await call(client, 'canvas_snapshot', { action: 'diff', snapshot: saved.id });
    expect(diff.isError).toBeFalsy();
    expect(textOf(diff).length).toBeGreaterThan(0);

    // Passing `id` instead must be the clean pre-dispatch error naming `snapshot`.
    const wrongField = await call(client, 'canvas_snapshot', { action: 'diff', id: saved.id });
    expect(wrongField.isError).toBe(true);
    expect(textOf(wrongField)).toContain('"snapshot"');
  }, 30000);

  test('group size reports survive both create routes, HTTP, compact/full MCP, updates and batch', async () => {
    const { client, port } = await createMcpSession();
    await call(client, 'canvas_node', { action: 'add', type: 'markdown' });
    const baseUrl = await resolveBaseUrl(port);
    type Result = { id: string; size: { width: number; height: number }; sizeAdjustment?: unknown };
    for (const route of ['group', 'node']) {
      for (const mode of ['http', 'compact', 'full']) {
        const create = async (args: Record<string, unknown>): Promise<Result> => {
          const body = { ...(route === 'node' ? { type: 'group' } : {}), ...args };
          if (mode === 'http') {
            const response = await fetch(`${baseUrl}/api/canvas/${route}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            });
            expect(response.ok).toBe(true);
            return (await response.json()) as Result;
          }
          return parseJsonText<Result>(
            await call(client, `canvas_${route}`, {
              action: route === 'node' ? 'add' : 'create',
              full: mode === 'full',
              ...body,
            }),
          );
        };
        const empty = await create({ width: 123 });
        expect(empty.sizeAdjustment).toEqual({
          requested: { width: 123, height: null },
          applied: { width: 123, height: 400 },
          reason: 'defaulted',
        });
        const child = parseJsonText<Result>(
          await call(client, 'canvas_node', {
            action: 'add',
            type: 'markdown',
            x: 100,
            y: 200,
            width: 400,
            height: 210,
          }),
        );
        const derived = await create({ childIds: [child.id], width: 999, height: 777 });
        expect(derived.sizeAdjustment).toEqual({
          requested: { width: 999, height: 777 },
          applied: { width: 512, height: 354 },
          reason: 'fit-to-children',
        });
        const exact = await create({ x: 0, y: 0, width: 123, height: 97, childIds: [child.id], childLayout: 'grid' });
        expect(exact.sizeAdjustment).toBeUndefined();
        const fitted = await create({ childIds: [child.id] });
        expect(fitted.sizeAdjustment).toEqual({
          requested: { width: null, height: null },
          applied: { width: 512, height: 354 },
          reason: 'fit-to-children',
        });
        const second = parseJsonText<Result>(
          await call(client, 'canvas_node', {
            action: 'add',
            type: 'markdown',
            x: 900,
            y: 700,
            width: 250,
            height: 190,
            strictSize: true,
          }),
        );
        const added = parseJsonText<Result>(
          await call(client, 'canvas_group', { action: 'add', groupId: fitted.id, childIds: [second.id] }),
        );
        // The manual layout above moved the first child to (56,88).
        expect(added.sizeAdjustment).toEqual({
          requested: { width: 512, height: 354 },
          applied: { width: 1206, height: 946 },
          reason: 'fit-to-children',
        });
        const updated = parseJsonText<Result>(
          await call(client, 'canvas_node', {
            action: 'update',
            id: fitted.id,
            childIds: [second.id],
            full: mode === 'full',
          }),
        );
        expect(updated.sizeAdjustment).toEqual({
          requested: { width: null, height: null },
          applied: { width: 362, height: 334 },
          reason: 'fit-to-children',
        });
      }
    }
    const batch = parseJsonText<{ results: Array<{ sizeAdjustment?: unknown }> }>(
      await call(client, 'canvas_batch', {
        operations: [
          { op: 'group.create', args: {} },
          { op: 'node.add', args: { type: 'prompt' } },
          { op: 'node.add', args: { type: 'markdown', width: 10, height: 20 } },
        ],
      }),
    );
    expect(batch.results.map((entry) => entry.sizeAdjustment)).toEqual([
      { requested: { width: null, height: null }, applied: { width: 600, height: 400 }, reason: 'defaulted' },
      { requested: { width: null, height: null }, applied: { width: 360, height: 200 }, reason: 'defaulted' },
      { requested: { width: 10, height: 20 }, applied: { width: 360, height: 180 }, reason: 'clamped-to-minimum' },
    ]);
  }, 30000);

  test('canvas_group create/ungroup and canvas_view focus/fit/arrange', async () => {
    const { client } = await createMcpSession();
    const node = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Grouped' }),
    );

    const group = parseJsonText<{ id?: string; groupId?: string }>(
      await call(client, 'canvas_group', { action: 'create', title: 'G', childIds: [node.id] }),
    );
    const groupId = group.id ?? group.groupId;
    expect(groupId).toBeTruthy();

    // node.focus uses `id` (the composite schema is derived from the op's shape).
    expect((await call(client, 'canvas_view', { action: 'focus', id: node.id })).isError ?? false).toBe(false);
    expect((await call(client, 'canvas_view', { action: 'fit' })).isError ?? false).toBe(false);
    expect((await call(client, 'canvas_view', { action: 'arrange' })).isError ?? false).toBe(false);

    const ungrouped = parseJsonText<{ ok?: boolean }>(
      await call(client, 'canvas_group', { action: 'ungroup', groupId }),
    );
    expect(ungrouped.ok).toBe(true);
    // Dissolved — the same result the human's Ungroup produces: the frame is gone, the child stays.
    expect((await call(client, 'canvas_node', { action: 'get', id: groupId })).isError).toBe(true);
    const child = parseJsonText<{ data?: Record<string, unknown> }>(
      await call(client, 'canvas_node', { action: 'get', id: node.id }),
    );
    expect(child.data?.parentGroup).toBeUndefined();
  }, 30000);

  test('canvas_history undo/redo reverse the last mutation', async () => {
    const { client } = await createMcpSession();
    const node = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Undoable' }),
    );

    expect((await call(client, 'canvas_history', { action: 'undo' })).isError ?? false).toBe(false);
    // After undo, the node add is reversed → get errors.
    expect((await call(client, 'canvas_node', { action: 'get', id: node.id })).isError).toBe(true);

    expect((await call(client, 'canvas_history', { action: 'redo' })).isError ?? false).toBe(false);
    // After redo, the node is back.
    expect((await call(client, 'canvas_node', { action: 'get', id: node.id })).isError ?? false).toBe(false);
  }, 30000);

  // ── canvas_webview (plan-008 Wave 3) ──────────────────────────────────────
  // Each webview composite action dispatches to the same registry op (and the
  // same injected runner) as its legacy standalone tool, reusing the op's
  // buildInput/formatResult — so a composite action is byte-identical to the
  // standalone tool. `status` is the safe head-to-head read. start/stop/resize/
  // evaluate are environment-gated: with no browser available the runner throws
  // (or start fails); the composite must surface the SAME outcome as the
  // standalone tool. canvas_screenshot is NOT folded (binary payload).
  test('canvas_webview status returns the automation status shape (canvas_webview_status no longer exists standalone)', async () => {
    const { client } = await createMcpSession();

    const composite = parseJsonText<{ supported?: boolean; active?: boolean; headlessOnly?: boolean }>(
      await call(client, 'canvas_webview', { action: 'status' }),
    );
    // The status carries the automation shape (not a generic ok).
    expect(composite.headlessOnly).toBe(true);
    expect(composite.active).toBe(false);
  }, 30000);

  test('canvas_webview evaluate/resize error with the known webview.evaluate/webview.resize messages when no session is active', async () => {
    const { client } = await createMcpSession();

    // evaluate with no active session: dispatches to webview.evaluate → the
    // runner throws "not active" (canvas_evaluate no longer exists standalone).
    const evalComposite = await call(client, 'canvas_webview', {
      action: 'evaluate',
      script: 'const value = 2 + 2; return value;',
    });
    expect(evalComposite.isError).toBe(true);
    expect(textOf(evalComposite)).toContain('automation WebView');

    // The "exactly one of expression/script" validation is preserved on the
    // composite action (legacy canvas_evaluate message), thrown before dispatch.
    const evalBoth = await call(client, 'canvas_webview', {
      action: 'evaluate',
      expression: 'document.title',
      script: 'return 1;',
    });
    expect(evalBoth.isError).toBe(true);
    expect(textOf(evalBoth)).toContain('exactly one');

    // resize with no active session: dispatches to webview.resize → "not
    // active" (canvas_resize no longer exists standalone).
    const resizeComposite = await call(client, 'canvas_webview', { action: 'resize', width: 1024, height: 768 });
    expect(resizeComposite.isError).toBe(true);
    expect(textOf(resizeComposite)).toContain('automation WebView');
  }, 30000);

  test('canvas_webview start/stop dispatch to webview.start/webview.stop (canvas_webview_start/_stop no longer exist standalone)', async () => {
    const { client } = await createMcpSession();

    // start is environment-gated: it succeeds only when a webview backend
    // (Chrome/WebKit) is available. Assert the known shape in each branch.
    const startComposite = await call(client, 'canvas_webview', { action: 'start', width: 800, height: 600 });
    if (startComposite.isError) {
      // No browser available: structured JSON error result with ok:false.
      expect(parseJsonText<{ ok?: boolean }>(startComposite).ok).toBe(false);
    } else {
      // A browser is available: start reports the active webview status.
      expect(parseJsonText<{ active?: boolean }>(startComposite).active).toBe(true);
    }

    // stop dispatches to webview.stop and reports { ok, stopped, webview }; it is
    // stateful (the first stop consumes any active session), so assert the shape +
    // a stopped session.
    const stopComposite = parseJsonText<{ ok?: boolean; stopped?: boolean; webview?: { active?: boolean } }>(
      await call(client, 'canvas_webview', { action: 'stop' }),
    );
    expect(stopComposite.ok).toBe(true);
    expect(typeof stopComposite.stopped).toBe('boolean');
    expect(stopComposite.webview?.active).toBe(false);

    // A second stop (now nothing active) is a safe no-op: stopped flips to false.
    const stopComposite2 = parseJsonText<{ ok?: boolean; stopped?: boolean }>(
      await call(client, 'canvas_webview', { action: 'stop' }),
    );
    expect(stopComposite2.ok).toBe(true);
    expect(stopComposite2.stopped).toBe(false);
  }, 30000);

  // ── canvas_app (plan-008 Wave 4) ──────────────────────────────────────────
  // open-mcp-app / diagram / build-artifact dispatch to the same registry ops
  // (mcpapp.open / diagram.open / webartifact.build) as their legacy standalone
  // tools (canvas_open_mcp_app / canvas_add_diagram / canvas_build_web_artifact),
  // reusing each op's formatResult — so a composite action is byte-identical to
  // the standalone tool. open-mcp-app is exercised against the stdio mcp-app
  // fixture (the same fixture mcp-server.test.ts uses). build-artifact is a real
  // pnpm/bundle build (minutes, network) — too heavy for a unit test — so its
  // DISPATCH parity is asserted via the cheap validation-error path (both
  // surfaces reject a missing appTsx with the same op error), not a full build.
  test('canvas_app open-mcp-app dispatches to mcpapp.open (canvas_open_mcp_app no longer exists standalone)', async () => {
    const { client, workspaceRoot } = await createMcpSession();

    const transport = {
      type: 'stdio' as const,
      command: 'bun',
      args: ['run', fixtureMcpAppServerPath],
      cwd: workspaceRoot,
    };

    // Composite open-mcp-app opens a real ui:// MCP App node via the fixture —
    // known expected shape of mcpapp.open's formatResult.
    const viaComposite = parseJsonText<{
      ok: boolean;
      id?: string;
      nodeId: string | null;
      toolCallId: string;
      sessionId: string;
      resourceUri: string;
      sizeAdjustment?: unknown;
    }>(
      await call(client, 'canvas_app', {
        action: 'open-mcp-app',
        toolName: 'show_counter',
        toolArguments: { initial: 2 },
        transport,
      }),
    );
    expect(viaComposite.ok).toBe(true);
    expect(typeof viaComposite.nodeId).toBe('string');
    expect(viaComposite.id).toBe(viaComposite.nodeId!);
    expect(viaComposite.resourceUri).toBe('ui://fixture/counter.html');
    expect(viaComposite.sessionId).toContain('mcp-app-session');
    expect(viaComposite.sizeAdjustment).toEqual({
      requested: { width: null, height: null },
      applied: { width: 720, height: 500 },
      reason: 'defaulted',
    });
    const reused = parseJsonText<{ sizeAdjustment?: unknown }>(
      await call(client, 'canvas_app', {
        action: 'open-mcp-app',
        toolName: 'show_counter',
        transport,
        nodeId: viaComposite.nodeId,
      }),
    );
    expect(reused.sizeAdjustment).toBeUndefined();
  }, 30000);

  test('canvas_app diagram dispatches to diagram.open (preset-parse-error, no live Excalidraw; canvas_add_diagram no longer exists standalone)', async () => {
    const { client } = await createMcpSession();

    // diagram.open builds the Excalidraw input via buildExcalidrawOpenMcpAppInput,
    // which parses `elements` BEFORE any (network) call to the hosted Excalidraw
    // MCP app. A non-empty-string-but-invalid-JSON `elements` fails that parse
    // deterministically — a cheap way to prove dispatch without depending on a
    // reachable Excalidraw server (the live path is heavy + network).
    const args = { elements: '{not json' };
    const viaComposite = await call(client, 'canvas_app', { action: 'diagram', ...args });
    expect(viaComposite.isError).toBe(true);
    expect(textOf(viaComposite)).toContain('diagram.elements');
  }, 30000);

  test('canvas_app build-artifact dispatches to webartifact.build (workspace-escape error, no full build; canvas_build_web_artifact no longer exists standalone)', async () => {
    const { client } = await createMcpSession();

    // An out-of-workspace projectPath is rejected by the op handler's
    // resolveWorkspacePath BEFORE any pnpm/bundle work — a cheap way to assert
    // the known dispatch error without a multi-minute build. title + appTsx
    // are present so the composite passes schema validation and reaches the
    // op handler, which throws the known workspace-escape error.
    const args = { title: 'Escape', appTsx: 'export default () => null;', projectPath: '../escape' };
    const viaComposite = await call(client, 'canvas_app', { action: 'build-artifact', ...args });
    expect(viaComposite.isError).toBe(true);
    expect(textOf(viaComposite)).toContain('outside workspace');
  }, 30000);

  // ── canvas_node folds the 3 deferred html/webpage tools (plan-008 Wave 5) ──
  // node.add (type:"html", primitive:"<kind>") and node.update (refresh:true)
  // already absorb canvas_add_html_node / canvas_add_html_primitive /
  // canvas_refresh_webpage_node via plain params — no new action or per-action
  // input-injection mechanism is needed. These assert canvas_node produces the
  // KNOWN result each deleted standalone tool used to (canvas_add_html_node /
  // canvas_add_html_primitive / canvas_refresh_webpage_node no longer exist).
  test('canvas_node add type:"html" creates a node with every documented html field', async () => {
    const { client } = await createMcpSession();
    const htmlArgs = {
      html: '<h1>Deck</h1>',
      title: 'A Deck',
      presentation: true,
      slideTitles: ['One', 'Two'],
      embeddedNodeIds: ['n-embed-1', 'n-embed-2'],
      embeddedUrls: ['https://example.com/a'],
      axCapabilities: { enabled: true, allowed: ['ax.work.create'] },
    };

    // node.add's known compact create payload { node: { id, type, title }, id }.
    const viaComposite = parseJsonText<{ id?: string; node?: { type?: string; title?: string } }>(
      await call(client, 'canvas_node', { action: 'add', type: 'html', ...htmlArgs }),
    );
    expect(viaComposite.node?.type).toBe('html');
    expect(viaComposite.node?.title).toBe('A Deck');
    expect(viaComposite.id).toBeTruthy();

    // The rich html fields land on the created node's data — read the full node
    // back and confirm every documented param the deleted standalone tool
    // accepted (presentation, slideTitles, embeddedNodeIds/Urls, axCapabilities
    // — the last only reachable because Wave 5 advertised it in nodeAddShape).
    type HtmlData = {
      presentation?: boolean;
      slideTitles?: string[];
      html?: string;
      embeddedNodeIds?: string[];
      embeddedUrls?: string[];
      axCapabilities?: { enabled?: boolean; allowed?: string[] };
    };
    const compositeNode = parseJsonText<{ data?: HtmlData }>(
      await call(client, 'canvas_node', { action: 'get', id: viaComposite.id, full: true }),
    );
    expect(compositeNode.data?.presentation).toBe(true);
    expect(compositeNode.data?.slideTitles).toEqual(['One', 'Two']);
    expect(compositeNode.data?.html).toBe('<h1>Deck</h1>');
    expect(compositeNode.data?.embeddedNodeIds).toEqual(['n-embed-1', 'n-embed-2']);
    expect(compositeNode.data?.embeddedUrls).toEqual(['https://example.com/a']);
    // axCapabilities: the AX bridge config must survive the composite path
    // (would silently drop if the field were not advertised).
    expect(compositeNode.data?.axCapabilities?.enabled).toBe(true);
    expect(compositeNode.data?.axCapabilities?.allowed).toEqual(['ax.work.create']);
  }, 30000);

  test('canvas_node add type:"html" primitive:"<kind>" creates the primitive-marked html node', async () => {
    const { client } = await createMcpSession();
    // A real HtmlPrimitiveKind (see src/server/html-primitives.ts HTML_PRIMITIVE_KINDS).
    const kind = 'choice-grid';
    const data = {
      options: [
        { title: 'Option A', summary: 'first' },
        { title: 'Option B', summary: 'second' },
      ],
    };

    // The composite passes the kind via `primitive` (node.add routes
    // type:"html" + primitive → createHtmlPrimitiveNode). strictSize is the
    // one primitive-specific param beyond kind/title/data. Note: the deleted
    // standalone canvas_add_html_primitive tool appended a top-level
    // `primitive: { kind, title, htmlBytes }` field via its own hand-written
    // response wrapper — that field was never part of node.add's registry
    // formatResult, so it has no composite equivalent; the canonical proof is
    // the node's data.htmlPrimitive marker, asserted below.
    const viaComposite = parseJsonText<{ id?: string; node?: { type?: string } }>(
      await call(client, 'canvas_node', { action: 'add', type: 'html', primitive: kind, data, strictSize: true }),
    );
    expect(viaComposite.id).toBeTruthy();
    expect(viaComposite.node?.type).toBe('html');

    // Confirm the created node carries the htmlPrimitive marker (type:"html",
    // htmlPrimitive === kind) + strictSize — the canonical proof.
    const compositeNode = parseJsonText<{ type?: string; data?: { htmlPrimitive?: string; strictSize?: boolean } }>(
      await call(client, 'canvas_node', { action: 'get', id: viaComposite.id, full: true }),
    );
    expect(compositeNode.type).toBe('html');
    expect(compositeNode.data?.htmlPrimitive).toBe(kind);
    expect(compositeNode.data?.strictSize).toBe(true);
  }, 30000);

  test('canvas_node update refresh:true surfaces the known refresh-failure shape', async () => {
    const { client } = await createMcpSession();
    // A connection-refused address fails fast and deterministically (no DNS, no
    // network egress). createWebpageNode adds the node BEFORE the fetch, so the
    // node is created (id returned) even though the initial fetch fails — we can
    // then exercise the REFRESH failure path.
    const refusedUrl = 'http://127.0.0.1:1';
    const created = parseJsonText<{ id?: string; nodeId?: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'webpage', url: refusedUrl, title: 'refresh-fail' }),
    );
    const id = created.id ?? created.nodeId;
    expect(id).toBeTruthy();

    // Refresh re-fetches the refused URL → ok:false. The composite path must
    // surface isError (not a false ok:true) — this is the Wave 5 node.update
    // formatResult fix that let the deleted standalone tool be removed.
    const viaComposite = await call(client, 'canvas_node', { action: 'update', id, refresh: true });

    expect(viaComposite.isError).toBe(true);
    expect(parseJsonText<{ ok?: boolean }>(viaComposite).ok).toBe(false);
  }, 30000);
  test('an unknown action is a loud error, not a silent no-op', async () => {
    const { client } = await createMcpSession();
    const result = await call(client, 'canvas_node', { action: 'frobnicate', id: 'x' });
    // The derived `action` enum rejects unknown actions loudly at the schema
    // validation layer (before dispatch) — never a silent no-op.
    expect(result.isError).toBe(true);
    expect(textOf(result).toLowerCase()).toContain('action');
  }, 30000);
});

// ── AX composites (plan-007 Slice C) ──────────────────────────────────────────
// Each AX composite action dispatches to the same registry op as its legacy
// standalone tool (reusing buildInput/formatResult), so a composite action is
// byte-identical to the standalone tool. Head-to-head equality where it is a read;
// behavior assertions where it mutates.
describe('MCP AX composite tools (plan-007 Slice C)', () => {
  test('canvas_ax_state get/set-focus/set-policy/report-capability', async () => {
    const { client } = await createMcpSession();
    const node = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'AX state' }),
    );

    // ax.get's known handler shape (canvas_get_ax no longer exists standalone):
    // { ok: true, state, host } — includeContext:false drops the agent context
    // block entirely.
    const getComposite = parseJsonText<{ ok?: boolean; state?: unknown; host?: unknown; context?: unknown }>(
      await call(client, 'canvas_ax_state', { action: 'get', includeContext: false }),
    );
    expect(getComposite.ok).toBe(true);
    expect(getComposite.state).toBeTruthy();
    expect(getComposite.context).toBeUndefined();

    // set-focus → ax.focus.set; the focus field reflects the node.
    const focus = parseJsonText<{ ok?: boolean; focus?: { nodeIds?: string[] } }>(
      await call(client, 'canvas_ax_state', { action: 'set-focus', nodeIds: [node.id] }),
    );
    expect(focus.ok).toBe(true);
    expect(focus.focus?.nodeIds).toEqual([node.id]);

    // set-policy → ax.policy.set; patch merges into the policy.
    const policy = parseJsonText<{ ok?: boolean; policy?: { tools?: { allowed?: string[] } } }>(
      await call(client, 'canvas_ax_state', { action: 'set-policy', tools: { allowed: ['pmx.plan'] } }),
    );
    expect(policy.ok).toBe(true);
    expect(policy.policy?.tools?.allowed).toContain('pmx.plan');

    // report-capability → ax.host-capability.report.
    const cap = parseJsonText<{ ok?: boolean; host?: { host?: string } }>(
      await call(client, 'canvas_ax_state', { action: 'report-capability', host: 'codex', tools: true }),
    );
    expect(cap.ok).toBe(true);
    expect(cap.host?.host).toBe('codex');
  }, 30000);

  test('canvas_ax_work add/update/annotate match standalone tools', async () => {
    const { client } = await createMcpSession();
    const node = parseJsonText<{ id: string }>(
      await call(client, 'canvas_node', { action: 'add', type: 'markdown', title: 'Reviewable' }),
    );

    const added = parseJsonText<{ ok?: boolean; workItem?: { id: string; status?: string } }>(
      await call(client, 'canvas_ax_work', { action: 'add', title: 'Build it', status: 'todo' }),
    );
    expect(added.ok).toBe(true);
    expect(added.workItem?.id).toBeTruthy();

    const updated = parseJsonText<{ ok?: boolean; workItem?: { status?: string } }>(
      await call(client, 'canvas_ax_work', { action: 'update', id: added.workItem!.id, status: 'done' }),
    );
    expect(updated.ok).toBe(true);
    expect(updated.workItem?.status).toBe('done');

    const annotated = parseJsonText<{ ok?: boolean; reviewAnnotation?: { id: string } }>(
      await call(client, 'canvas_ax_work', {
        action: 'annotate',
        body: 'Looks good',
        kind: 'comment',
        anchorType: 'node',
        nodeId: node.id,
      }),
    );
    expect(annotated.ok).toBe(true);
    expect(annotated.reviewAnnotation?.id).toBeTruthy();
  }, 30000);

  test('canvas_ax_timeline read/record-event/add-evidence/send-steering', async () => {
    const { client } = await createMcpSession();

    const event = parseJsonText<{ ok?: boolean; event?: { id?: string; kind?: string } }>(
      await call(client, 'canvas_ax_timeline', { action: 'record-event', kind: 'tool-start', summary: 'started' }),
    );
    expect(event.ok).toBe(true);
    expect(event.event?.kind).toBe('tool-start');

    const evidence = parseJsonText<{ ok?: boolean; evidence?: { id?: string; kind?: string } }>(
      await call(client, 'canvas_ax_timeline', { action: 'add-evidence', kind: 'logs', title: 'run.log' }),
    );
    expect(evidence.ok).toBe(true);
    expect(evidence.evidence?.kind).toBe('logs');

    const steering = parseJsonText<{ ok?: boolean; steering?: { id?: string; message?: string } }>(
      await call(client, 'canvas_ax_timeline', { action: 'send-steering', message: 'focus on tests' }),
    );
    expect(steering.ok).toBe(true);
    expect(steering.steering?.message).toBe('focus on tests');

    // ax.timeline.get's known shape { ok, events, evidence, steering, summary }
    // (canvas_get_ax_timeline no longer exists standalone) — confirm the three
    // rows just recorded are present.
    const readComposite = parseJsonText<{
      ok?: boolean;
      events?: Array<{ id?: string }>;
      evidence?: Array<{ id?: string }>;
      steering?: Array<{ id?: string }>;
    }>(await call(client, 'canvas_ax_timeline', { action: 'read' }));
    expect(readComposite.ok).toBe(true);
    expect(readComposite.events?.some((row) => row.id === event.event?.id)).toBe(true);
    expect(readComposite.evidence?.some((row) => row.id === evidence.evidence?.id)).toBe(true);
    expect(readComposite.steering?.some((row) => row.id === steering.steering?.id)).toBe(true);
  }, 30000);

  test('canvas_ax_delivery claim/mark', async () => {
    const { client } = await createMcpSession();
    // Steering originated by `browser` so the `mcp` consumer can claim it (loop-safe).
    const steering = parseJsonText<{ steering?: { id: string } }>(
      await call(client, 'canvas_ax_timeline', { action: 'send-steering', message: 'do the thing', source: 'browser' }),
    );
    const steeringId = steering.steering!.id;

    // ax.delivery.pending's known shape { ok, pending, pendingActivity }
    // (canvas_claim_ax_delivery no longer exists standalone) — the just-sent
    // steering message must be claimable by the mcp consumer.
    const claimComposite = parseJsonText<{ ok?: boolean; pending?: Array<{ id?: string }> }>(
      await call(client, 'canvas_ax_delivery', { action: 'claim', consumer: 'mcp' }),
    );
    expect(claimComposite.ok).toBe(true);
    expect(claimComposite.pending?.some((row) => row.id === steeringId)).toBe(true);

    const marked = parseJsonText<{ ok?: boolean; delivered?: boolean }>(
      await call(client, 'canvas_ax_delivery', { action: 'mark', id: steeringId }),
    );
    expect(marked.ok).toBe(true);
    expect(marked.delivered).toBe(true);
  }, 30000);

  test('canvas_ax_gate folds approval request → resolve (kind × action)', async () => {
    const { client } = await createMcpSession();
    const requested = parseJsonText<{ ok?: boolean; approvalGate?: { id: string; status?: string; action?: string } }>(
      await call(client, 'canvas_ax_gate', {
        kind: 'approval',
        action: 'request',
        title: 'Deploy to prod',
        // approvalAction is the namespaced machine-readable identifier — it must
        // NOT collide with the `action` lifecycle discriminator.
        approvalAction: 'deploy',
      }),
    );
    expect(requested.ok).toBe(true);
    expect(requested.approvalGate?.status).toBe('pending');
    // The remapped approvalAction round-trips to the op's `action` field.
    expect(requested.approvalGate?.action).toBe('deploy');

    const resolved = parseJsonText<{ ok?: boolean; approvalGate?: { status?: string } }>(
      await call(client, 'canvas_ax_gate', {
        kind: 'approval',
        action: 'resolve',
        id: requested.approvalGate!.id,
        decision: 'approved',
      }),
    );
    expect(resolved.ok).toBe(true);
    expect(resolved.approvalGate?.status).toBe('approved');
  }, 30000);

  test('canvas_ax_gate folds elicitation request → resolve (resolve → respond op)', async () => {
    const { client } = await createMcpSession();
    const requested = parseJsonText<{ ok?: boolean; elicitation?: { id: string; status?: string } }>(
      await call(client, 'canvas_ax_gate', { kind: 'elicitation', action: 'request', prompt: 'Pick a branch' }),
    );
    expect(requested.ok).toBe(true);
    expect(requested.elicitation?.status).toBe('pending');

    // resolve for elicitation routes to ax.elicitation.respond (carries `response`).
    const resolved = parseJsonText<{ ok?: boolean; elicitation?: { status?: string } }>(
      await call(client, 'canvas_ax_gate', {
        kind: 'elicitation',
        action: 'resolve',
        id: requested.elicitation!.id,
        response: { branch: 'main' },
      }),
    );
    expect(resolved.ok).toBe(true);
    expect(resolved.elicitation?.status).not.toBe('pending');
  }, 30000);

  test('canvas_ax_gate folds mode request and an immediate await read', async () => {
    const { client } = await createMcpSession();
    const requested = parseJsonText<{ ok?: boolean; modeRequest?: { id: string; status?: string } }>(
      await call(client, 'canvas_ax_gate', { kind: 'mode', action: 'request', mode: 'plan' }),
    );
    expect(requested.ok).toBe(true);
    expect(requested.modeRequest?.status).toBe('pending');

    // await (action → ax.mode.get) with timeoutMs 0 is an immediate read; the
    // gate is still pending, so pending=true (canvas_await_mode no longer
    // exists standalone).
    const awaitComposite = parseJsonText<{ pending?: boolean }>(
      await call(client, 'canvas_ax_gate', {
        kind: 'mode',
        action: 'await',
        id: requested.modeRequest!.id,
        timeoutMs: 0,
      }),
    );
    expect(awaitComposite.pending).toBe(true);
  }, 30000);

  test('canvas_ax_gate rejects an invalid kind/action combo loudly', async () => {
    const { client } = await createMcpSession();
    // Invalid kind: the `kind` enum rejects it at the schema layer.
    const badKind = await call(client, 'canvas_ax_gate', { kind: 'nonsense', action: 'request' });
    expect(badKind.isError).toBe(true);

    // Invalid action: the `action` enum rejects it at the schema layer.
    const badAction = await call(client, 'canvas_ax_gate', { kind: 'approval', action: 'frobnicate' });
    expect(badAction.isError).toBe(true);
  }, 30000);

  test('canvas_intent folds signal/update/clear over the ephemeral intent registry', async () => {
    const { client } = await createMcpSession();

    const signalled = parseJsonText<{ ok?: boolean; intent?: { id: string; kind: string } }>(
      await call(client, 'canvas_intent', {
        action: 'signal',
        kind: 'create',
        position: { x: 120, y: 80 },
        nodeType: 'markdown',
        label: 'Add evidence',
        reason: 'capturing the failing test',
        confidence: 0.8,
      }),
    );
    expect(signalled.ok).toBe(true);
    expect(signalled.intent?.kind).toBe('create');
    const intentId = signalled.intent!.id;

    const updated = parseJsonText<{ ok?: boolean; intent?: { label?: string } }>(
      await call(client, 'canvas_intent', { action: 'update', id: intentId, label: 'Add evidence node' }),
    );
    expect(updated.ok).toBe(true);
    expect(updated.intent?.label).toBe('Add evidence node');

    const cleared = parseJsonText<{ ok?: boolean; cleared?: boolean }>(
      await call(client, 'canvas_intent', { action: 'clear', id: intentId, settledNodeId: 'md-1' }),
    );
    expect(cleared.ok).toBe(true);
    expect(cleared.cleared).toBe(true);

    // A create intent may omit its position: the canvas ghosts it where the
    // node will be auto-placed.
    const placed = parseJsonText<{ intent: { id: string; position?: { x: number; y: number } } }>(
      await call(client, 'canvas_intent', { action: 'signal', kind: 'create', nodeType: 'markdown' }),
    );
    expect(placed.intent.position).toEqual({ x: 40, y: 80 });
    await call(client, 'canvas_intent', { action: 'clear', id: placed.intent.id });

    // A move intent missing its destination is still a loud validation error.
    const bad = await call(client, 'canvas_intent', { action: 'signal', kind: 'move', nodeId: 'md-1' });
    expect(bad.isError).toBe(true);

    // Intents are presence-only: they never enter the canvas layout.
    const layout = parseJsonText<{ nodes?: unknown[] }>(await call(client, 'canvas_query', { action: 'layout' }));
    expect(layout.nodes ?? []).toHaveLength(0);
  }, 30000);
});
