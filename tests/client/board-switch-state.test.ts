import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { effect } from '@preact/signals';
import {
  activeBoardId,
  applyBoards,
  boardList,
  boardsLoaded,
  connectBoardCatalog,
  createAndOpenBoard,
  lifecycleTarget,
  openBoard,
  openMemoryTarget,
  updateBoard,
} from '../../src/client/state/boards-store.ts';
import {
  activeNodeId,
  addContextPins,
  axSurfaceState,
  clearContextPins,
  contextPinnedNodeIds,
  edges,
  expandedNodeId,
  hasInitialServerLayout,
  nodes,
  pendingConnection,
  selectedEdgeId,
  selectedNodeIds,
  undoClearContextPins,
  viewport,
} from '../../src/client/state/canvas-store.ts';
import { EVENT_HANDLERS } from '../../src/client/state/sse-bridge.ts';
import { grabbingNodeId, stopHumanPresence } from '../../src/client/state/human-store.ts';
import { resetAttentionBridge } from '../../src/client/state/attention-bridge.ts';
import { attentionHistory } from '../../src/client/state/attention-store.ts';
import { applySessionReceipt, dismissSessionReceipt, sessionReceipt } from '../../src/client/state/session-store.ts';
import { type CanvasNodeState, TYPE_LABELS } from '../../src/client/types.ts';
import { workspaceSettings } from '../../src/client/state/workspace-settings.ts';
import { effectiveLifecycleFilter, lifecycleFilter, openLifecycle } from '../../src/client/state/knowledge-store.ts';
import {
  hasBoardChat,
  renderMarkdown,
  reportClientViewportSize,
  updateViewportFromClient,
} from '../../src/client/state/intent-bridge.ts';
import { installWorkbenchTransport, workbenchFetch } from '../../src/client/state/workbench-transport.ts';

const originalFetch = globalThis.fetch;
let fixtureEpoch = 0;
let fixtureRevision = 0;

interface DeferredResponse {
  promise: Promise<Response>;
  resolve: (response: Response) => void;
}

function deferredResponse(): DeferredResponse {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function json(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
}

function boardPayload(active: string) {
  return {
    catalogEpoch: `test-${fixtureEpoch}`,
    catalogRevision: ++fixtureRevision,
    reloadRevision: 0,
    activeBoardId: active,
    boards: [{ id: active, name: active, folder: null, createdAt: '', lastOpenedAt: null, nodeCount: 1 }],
  };
}

function layout(id: string): {
  nodes: CanvasNodeState[];
  edges: [];
  viewport: { x: number; y: number; scale: number };
} {
  return {
    nodes: [
      {
        id,
        type: 'markdown',
        position: { x: 0, y: 0 },
        size: { width: 320, height: 180 },
        zIndex: 1,
        collapsed: false,
        pinned: false,
        data: {},
      },
    ],
    edges: [],
    viewport: { x: 0, y: 0, scale: 1 },
  };
}

beforeEach(() => {
  workspaceSettings.value = null;
  boardsLoaded.value = false;
  fixtureEpoch++;
  fixtureRevision = 0;
  connectBoardCatalog(`test-${fixtureEpoch}`);
  boardList.value = [];
  activeBoardId.value = null;
  hasInitialServerLayout.value = false;
  nodes.value = new Map();
  edges.value = new Map();
  activeNodeId.value = null;
  expandedNodeId.value = null;
  selectedNodeIds.value = new Set();
  selectedEdgeId.value = null;
  pendingConnection.value = null;
  contextPinnedNodeIds.value = new Set();
  applyBoards(boardPayload('A'));
});

afterEach(() => {
  stopHumanPresence();
  globalThis.fetch = originalFetch;
  dismissSessionReceipt();
});

describe('board switch client state', () => {
  test.each([
    false,
    true,
  ])('obsolete size reports and Markdown renders are quiet, but camera and permission refusals remain visible (hosted=%s)', async (hosted) => {
    resetAttentionBridge();
    let status = 409;
    const transport = async () =>
      new Response(JSON.stringify({ ok: false, error: status === 409 ? 'The active board changed.' : 'Forbidden' }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    globalThis.fetch = Object.assign(transport, { preconnect: originalFetch.preconnect });
    if (hosted) installWorkbenchTransport(transport);
    try {
      await reportClientViewportSize();
      expect(attentionHistory.value).toHaveLength(0);
      expect(await renderMarkdown('# Note', 'node-1', 'A')).toEqual({ html: null, obsolete: true });
      expect(attentionHistory.value).toHaveLength(0);
      await updateViewportFromClient({ x: 140, y: -50, scale: 0.7 });
      expect(attentionHistory.value.at(-1)?.detail).toBe('The active board changed.');
      resetAttentionBridge();
      status = 403;
      await reportClientViewportSize();
      expect(attentionHistory.value.at(-1)?.detail).toBe('Forbidden');
    } finally {
      installWorkbenchTransport(undefined);
      resetAttentionBridge();
    }
  });

  test.each(['B', null])('replacement state reads carry their captured board owner (%s)', (boardId) => {
    const urls: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    applyBoards({ ...boardPayload('B'), activeBoardId: boardId });
    const stateUrl = urls.find((url) => url.includes('/api/canvas/state'));
    expect(new URL(stateUrl!, 'http://localhost').searchParams.get('expectedBoardId')).toBe(boardId ?? 'null');
  });

  test.each([true, false])('initial layout before the board catalog survives (tagged=%s)', (tagged) => {
    boardsLoaded.value = false;
    activeBoardId.value = null;
    EVENT_HANDLERS['canvas-layout-update']({ ...(tagged ? { boardId: 'A' } : {}), layout: layout('initial') });
    applyBoards(boardPayload('A'));
    expect([...nodes.value.keys()]).toEqual(['initial']);
    expect(hasInitialServerLayout.value).toBe(true);
  });

  test.each(Object.keys(TYPE_LABELS))('a %s node frame matches the full layout and never rolls back', (type) => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const base = layout('note');
    const card = { ...base.nodes[0]!, type, contentRevision: 3, data: { title: 'Note', content: 'old' } };
    const neighbour = { ...card, id: 'neighbour', position: { x: 500, y: 0 }, data: { title: 'Other' } };
    const edited = {
      ...card,
      contentRevision: 4,
      lastEditedBy: { actor: 'agent' as const, source: 'api' },
      data: { title: 'Note', content: 'new', rendered: '<p>new</p>' },
    };
    const start = () => {
      hasInitialServerLayout.value = false;
      EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: { ...base, nodes: [card, neighbour] } });
      expect(nodes.value.get('note')?.data.content).toBe('old');
    };

    start();
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: { ...base, nodes: [edited, neighbour] } });
    const viaLayout = new Map(nodes.value);
    start();
    const untouched = nodes.value.get('neighbour');
    EVENT_HANDLERS['canvas-node-update']({ boardId: 'A', node: edited });
    expect(nodes.value).toEqual(viaLayout);
    expect(nodes.value.get('neighbour')).toBe(untouched);

    // A frame that arrives after a newer save cannot reinstate older text.
    EVENT_HANDLERS['canvas-node-update']({ boardId: 'A', node: { ...card, data: { content: 'stale' } } });
    expect(nodes.value.get('note')?.data.content).toBe('new');
  });

  test('a node frame this tab cannot place reads the whole board instead', async () => {
    const fresh = layout('missed');
    fresh.nodes[0]!.data = { content: 'from server' };
    const known = layout('known');
    fresh.nodes.push(known.nodes[0]!);
    const urls: string[] = [];
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        urls.push(String(input));
        return Promise.resolve(json(fresh));
      },
      { preconnect: originalFetch.preconnect },
    );
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: known });
    EVENT_HANDLERS['canvas-node-update']({ boardId: 'A', node: fresh.nodes[0] });
    // A newer edit of a different card must not cancel the missing card's recovery.
    EVENT_HANDLERS['canvas-node-update']({
      boardId: 'A',
      node: { ...known.nodes[0], contentRevision: 8, data: { content: 'newer' } },
    });
    await Bun.sleep(0);
    expect(urls.some((url) => url.includes('/api/canvas/state'))).toBe(true);
    expect(nodes.value.get('missed')?.data.content).toBe('from server');
    expect(nodes.value.get('known')?.data.content).toBe('newer');
  });

  test('node frames share one recovery and preserve stream progress, link clocks and same-revision refreshes', async () => {
    const response = deferredResponse();
    let requests = 0;
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        if (!String(input).includes('/api/canvas/state')) return Promise.resolve(json({}));
        requests++;
        return response.promise;
      },
      { preconnect: originalFetch.preconnect },
    );
    const base = layout('page');
    const page = { ...base.nodes[0]!, type: 'webpage' as const, contentRevision: 2, data: { fetchedAt: 'old' } };
    const panel = { ...page, id: 'panel', type: 'json-render' as const, data: { specVersion: 1 } };
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: { ...base, nodes: [page] } });
    const update = (node: CanvasNodeState) => EVENT_HANDLERS['canvas-node-update']({ boardId: 'A', node });
    update(panel);
    update({ ...panel, contentRevision: 5, linksRevision: 6, data: { specVersion: 3 } });
    update({ ...panel, contentRevision: 4, data: { specVersion: 2 } });
    update({ ...page, data: { fetchedAt: 'fresh' } });
    response.resolve(json({ ...base, nodes: [page, panel] }));
    await Bun.sleep(0);
    expect(requests).toBe(1);
    expect(nodes.value.get('panel')).toMatchObject({ linksRevision: 6, data: { specVersion: 3 } });
    expect(nodes.value.get('page')?.data.fetchedAt).toBe('fresh');
  });

  test('a node frame for a board still waiting on its catalog updates that pending layout', () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: layout('A-card') });
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('B-card') });
    const edited = { ...layout('B-card').nodes[0]!, contentRevision: 1, data: { content: 'typed on B' } };
    EVENT_HANDLERS['canvas-node-update']({ boardId: 'B', node: edited });
    EVENT_HANDLERS['canvas-geometry-update']({
      boardId: 'B',
      nodes: [
        {
          id: edited.id,
          position: { x: 83, y: -17 },
          size: edited.size,
          zIndex: 3,
          collapsed: false,
          geometryRevision: 1,
        },
      ],
    });
    expect(nodes.value.has('B-card')).toBe(false);
    applyBoards(boardPayload('B'));
    expect(nodes.value.get('B-card')?.data.content).toBe('typed on B');
    expect(nodes.value.get('B-card')?.position).toEqual({ x: 83, y: -17 });
  });

  test('pending geometry rejects an older move and a content echo with old coordinates', () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const base = layout('pending');
    const card = base.nodes[0]!;
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: base, geometryRevision: 7 });
    const move = (x: number, geometryRevision: number) =>
      EVENT_HANDLERS['canvas-geometry-update']({
        boardId: 'B',
        nodes: [{ ...card, position: { x, y: 2 }, geometryRevision }],
      });
    move(80, 8);
    EVENT_HANDLERS['canvas-node-update']({
      boardId: 'B',
      node: { ...card, contentRevision: 2, data: { title: 'Edited' } },
    });
    move(40, 4);
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('pending'), geometryRevision: 6 });
    applyBoards(boardPayload('B'));
    expect(nodes.value.get('pending')).toMatchObject({ position: { x: 80, y: 2 }, data: { title: 'Edited' } });
  });

  test('recovery keeps newer snapshot geometry and the newest buffered move per card', async () => {
    const response = deferredResponse();
    globalThis.fetch = Object.assign(() => response.promise, { preconnect: originalFetch.preconnect });
    const base = layout('a');
    const card = base.nodes[0]!;
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: base, geometryRevision: 1 });
    const move = (id: string, geometryRevision: number) =>
      EVENT_HANDLERS['canvas-geometry-update']({
        boardId: 'A',
        nodes: [{ ...card, id, position: { x: geometryRevision, y: 2 }, geometryRevision }],
      });
    move('b', 2);
    move('a', 7);
    move('a', 3);
    response.resolve(
      json({ ...base, geometryRevision: 5, nodes: [card, { ...card, id: 'b', position: { x: 5, y: 2 } }] }),
    );
    await Bun.sleep(0);
    expect([nodes.value.get('a')?.position.x, nodes.value.get('b')?.position.x]).toEqual([7, 5]);
    move('b', 4);
    expect(nodes.value.get('b')?.position.x).toBe(5);
  });

  test('a delayed full layout cannot undo a newer move, but a fresh connection resets the clock', () => {
    const base = layout('a');
    const send = () => EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: base, geometryRevision: 7 });
    send();
    EVENT_HANDLERS['canvas-geometry-update']({
      boardId: 'A',
      nodes: [{ ...base.nodes[0], position: { x: 80, y: 20 }, geometryRevision: 8 }],
    });
    send();
    expect(nodes.value.get('a')?.position.x).toBe(80);
    hasInitialServerLayout.value = false;
    send();
    expect(nodes.value.get('a')?.position.x).toBe(0);
  });

  test('a queued Box edit retains its account, board and revision and cannot use the local chat', async () => {
    const { dataset } = document.documentElement;
    const prior = activeBoardId.value;
    activeBoardId.value = dataset.pmxChatBoard = 'same';
    dataset.personalBox = '';
    dataset.workbenchAccount = 'original';
    const sent: Headers[] = [];
    try {
      expect(hasBoardChat()).toBe(false);
      globalThis.fetch = Object.assign(
        (_input: RequestInfo | URL, init?: RequestInit) => {
          sent.push(new Headers(init?.headers));
          return Promise.resolve(json({ beforeRevision: 42, afterRevision: 43 }));
        },
        { preconnect: originalFetch.preconnect },
      );
      const write = () =>
        workbenchFetch('/api/canvas/update', {
          method: 'POST',
          headers: { 'x-pmx-board': 'same', 'x-pmx-board-revision': '42' },
        });
      const queued = write();
      dataset.workbenchAccount = 'replacement';
      await Promise.all([queued, write()]);
      expect(sent.map((h) => [h.get('x-pmx-account'), h.get('x-pmx-board'), h.get('x-pmx-board-revision')])).toEqual([
        ['original', 'same', '42'],
        ['replacement', 'same', '42'],
      ]);
      await workbenchFetch('/agent/sessions/active/steer', { method: 'POST' });
      await workbenchFetch('/agent/steer', { method: 'POST' });
      await workbenchFetch('/agent/sessions?board=same');
      await workbenchFetch('/access?format=json');
      await workbenchFetch('/access', { method: 'POST' });
      await workbenchFetch('/owner/access', { method: 'POST' });
      await workbenchFetch('/shared/comment?board=same', { method: 'POST' });
      expect(sent.slice(2).map((h) => h.get('x-pmx-account'))).toEqual(Array(7).fill('replacement'));
    } finally {
      delete dataset.workbenchAccount;
      delete dataset.personalBox;
      delete dataset.pmxChatBoard;
      activeBoardId.value = prior;
    }
  });

  test.each([
    'pending',
    'recovering',
    'recovering with content',
  ])('Box writes use the revision of a move merged while %s', async (mode) => {
    const response = deferredResponse();
    const boardId = mode === 'pending' ? 'B' : 'A';
    const base = layout('a');
    const url = location.href;
    const { happyDOM } = window as typeof window & { happyDOM: { setURL(url: string): void } };
    const sent: Array<string | null> = [];
    document.documentElement.setAttribute('data-personal-box', '');
    try {
      happyDOM.setURL(`http://localhost/?board=${boardId}`);
      globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).includes('/api/canvas/state')) return response.promise;
          if (String(input) === '/api/canvas/update') sent.push(new Headers(init?.headers).get('x-pmx-board-revision'));
          return Promise.resolve(json({}));
        },
        { preconnect: originalFetch.preconnect },
      );
      if (mode === 'pending')
        EVENT_HANDLERS['canvas-layout-update']({ boardId, layout: base, geometryRevision: 4, boardRevision: 10 });
      EVENT_HANDLERS['canvas-geometry-update']({
        boardId,
        boardRevision: 11,
        nodes: [{ ...base.nodes[0], position: { x: 50, y: 5 }, geometryRevision: 5 }],
      });
      if (mode === 'recovering with content')
        EVENT_HANDLERS['canvas-node-update']({
          boardId,
          boardRevision: 12,
          node: { ...base.nodes[0], contentRevision: 1, data: { title: 'Edited' } },
        });
      if (mode === 'pending') applyBoards(boardPayload(boardId));
      else response.resolve(json({ ...base, geometryRevision: 4, boardRevision: 10 }));
      await Bun.sleep(0);
      expect(nodes.value.get('a')?.position.x).toBe(50);
      if (mode === 'recovering with content') expect(nodes.value.get('a')?.data.title).toBe('Edited');
      await workbenchFetch('/api/canvas/update', { method: 'POST', body: '{}' });
      expect(sent).toEqual([mode === 'recovering with content' ? '12' : '11']);
    } finally {
      EVENT_HANDLERS['canvas-layout-update']({ boardId, layout: base });
      document.documentElement.removeAttribute('data-personal-box');
      happyDOM.setURL(url);
    }
  });

  test('a geometry frame moves cards like their layout, except a held drag, and outlasts a stale recovery read', async () => {
    const response = deferredResponse();
    let reads = 0;
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        if (!String(input).includes('/api/canvas/state')) return Promise.resolve(json({}));
        reads++;
        return response.promise;
      },
      { preconnect: originalFetch.preconnect },
    );
    const base = layout('a');
    const a = base.nodes[0]!;
    const b = { ...a, id: 'b', position: { x: 500, y: 0 }, data: { title: 'B' } };
    const frame = (id: string, x: number, geometryRevision = x) => ({
      id,
      geometryRevision,
      position: { x, y: 9 },
      size: { width: 300, height: 200 },
      zIndex: 7,
      collapsed: true,
    });
    const start = () => {
      hasInitialServerLayout.value = false;
      EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: { ...base, nodes: [a, b] } });
    };
    start();
    EVENT_HANDLERS['canvas-layout-update']({
      boardId: 'A',
      layout: {
        ...base,
        nodes: [
          { ...a, ...frame('a', 100) },
          { ...b, ...frame('b', 900) },
        ],
      },
    });
    const viaLayout = new Map(nodes.value);
    start();
    EVENT_HANDLERS['canvas-geometry-update']({ boardId: 'A', nodes: [frame('a', 100), frame('b', 900)] });
    expect(nodes.value).toEqual(viaLayout);

    // The pointer owns a held card's frame; the other card still moves.
    grabbingNodeId.value = 'b';
    try {
      EVENT_HANDLERS['canvas-geometry-update']({ boardId: 'A', nodes: [frame('a', 150), frame('b', 1, 901)] });
    } finally {
      grabbingNodeId.value = null;
    }
    expect(nodes.value.get('a')?.position.x).toBe(150);
    expect(nodes.value.get('b')?.position.x).toBe(900);
    // Frames for another board, or a card this tab lacks, never move a local card.
    EVENT_HANDLERS['canvas-geometry-update']({ boardId: 'B', nodes: [frame('a', 777)] });
    expect(nodes.value.get('a')?.position.x).toBe(150);

    // An unknown card reads the board; a move received during that read survives a staler snapshot.
    EVENT_HANDLERS['canvas-geometry-update']({ boardId: 'A', nodes: [frame('c', 5)] });
    EVENT_HANDLERS['canvas-geometry-update']({ boardId: 'A', nodes: [frame('a', 4242)] });
    response.resolve(
      json({
        ...base,
        nodes: [
          { ...a, ...frame('a', 150) },
          { ...b, ...frame('b', 900) },
          { ...a, id: 'c' },
        ],
      }),
    );
    await Bun.sleep(0);
    expect(reads).toBe(1);
    expect(nodes.value.get('a')?.position.x).toBe(4242);
    expect(nodes.value.get('c')?.position.x).toBe(5);
  });

  test('a tagged replacement layout never renders under the previous board identity', () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: layout('A-card') });
    const seen: string[] = [];
    const stop = effect(() => {
      seen.push(`${activeBoardId.value}:${[...nodes.value.keys()].join(',')}`);
    });
    try {
      EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('B-card') });
      expect([...nodes.value.keys()]).toEqual(['A-card']);
      applyBoards(boardPayload('B'));
      expect([...nodes.value.keys()]).toEqual(['B-card']);
      expect(seen).toEqual(['A:A-card', 'B:B-card']);
    } finally {
      stop();
    }
  });

  test('navigation resets attention but preserves changes to reopen; Home dismisses the receipt', async () => {
    globalThis.fetch = Object.assign(() => Promise.resolve(json({})), { preconnect: originalFetch.preconnect });
    resetAttentionBridge();
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: layout('A-node') });
    applySessionReceipt({
      label: 'A session',
      endedAt: new Date().toISOString(),
      snapshot: { id: 'A-snapshot', name: 'A' },
    });
    expect(sessionReceipt.value).not.toBeNull();
    // The server broadcasts layout before boards-changed on navigation.
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('B-node') });
    expect(attentionHistory.value.some((entry) => entry.title === 'Items removed')).toBe(false);
    EVENT_HANDLERS['boards-changed'](boardPayload('B'));
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('B-node') });
    await Bun.sleep(0);
    expect(sessionReceipt.value?.snapshot?.id).toBe('A-snapshot');
    expect(attentionHistory.value.some((entry) => entry.title === 'Items removed')).toBe(false);
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: { ...layout('B-node'), nodes: [] } });
    expect(attentionHistory.value.some((entry) => entry.title === 'Items removed')).toBe(true);
    EVENT_HANDLERS['boards-changed']({ ...boardPayload('B'), activeBoardId: null });
    expect(sessionReceipt.value).toBeNull();
    resetAttentionBridge();
  });

  test('A -> B -> C ignores late B layout, pins, and approvals', async () => {
    const requests: DeferredResponse[] = [];
    globalThis.fetch = (() => {
      const request = deferredResponse();
      requests.push(request);
      return request.promise;
    }) as unknown as typeof fetch;

    EVENT_HANDLERS['boards-changed'](boardPayload('B'));
    EVENT_HANDLERS['boards-changed'](boardPayload('C'));
    expect(requests).toHaveLength(6);

    requests[3]!.resolve(json({ approvalGates: [{ id: 'C-gate' }] }));
    requests[4]!.resolve(json(layout('C-node')));
    requests[5]!.resolve(json({ nodeIds: ['C-node'] }));
    await Promise.all(requests.slice(3).map((request) => request.promise));
    await Bun.sleep(0);
    expect([...nodes.value.keys()]).toEqual(['C-node']);
    expect([...contextPinnedNodeIds.value]).toEqual(['C-node']);

    requests[0]!.resolve(json({ approvalGates: [{ id: 'B-gate' }] }));
    requests[1]!.resolve(json(layout('B-node')));
    requests[2]!.resolve(json({ nodeIds: ['B-node'] }));
    await Promise.all(requests.slice(0, 3).map((request) => request.promise));
    await Bun.sleep(0);
    expect([...nodes.value.keys()]).toEqual(['C-node']);
    expect([...contextPinnedNodeIds.value]).toEqual(['C-node']);
    expect(axSurfaceState.value).toEqual({ approvalGates: [{ id: 'C-gate' }] });
  });

  test.each(['layout', 'pins', 'both'])('newer %s SSE survives an older same-board HTTP response', async (surface) => {
    const requests: DeferredResponse[] = [];
    globalThis.fetch = (() => {
      const request = deferredResponse();
      requests.push(request);
      return request.promise;
    }) as unknown as typeof fetch;
    EVENT_HANDLERS['boards-changed'](boardPayload('B'));
    if (surface !== 'pins') EVENT_HANDLERS['canvas-layout-update']({ layout: layout('new-B') });
    if (surface !== 'layout')
      EVENT_HANDLERS['context-pins-changed']({ nodeIds: [surface === 'pins' ? 'old-B' : 'new-B'] });
    requests[0]!.resolve(json({ approvalGates: [] }));
    requests[1]!.resolve(json(layout('old-B')));
    requests[2]!.resolve(json({ nodeIds: surface === 'pins' ? [] : ['old-B'] }));
    await Bun.sleep(0);
    expect([...nodes.value.keys()]).toEqual([surface === 'pins' ? 'old-B' : 'new-B']);
    expect([...contextPinnedNodeIds.value]).toEqual([surface === 'both' ? 'new-B' : 'old-B']);
  });

  test('pending pins from the previous board do not block canonical pins or later clears', async () => {
    const writes: DeferredResponse[] = [];
    let canonical: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/canvas/context-pins' && init?.method === 'POST') {
        const write = deferredResponse();
        writes.push(write);
        return write.promise;
      }
      if (String(input) === '/api/workbench/poll')
        return json({ events: [{ event: 'context-pins-changed', payload: { nodeIds: canonical, boardId: 'B' } }] });
      return json(String(input) === '/api/canvas/pinned-context' ? { nodeIds: canonical } : {});
    }) as unknown as typeof fetch;
    addContextPins(['A-card']);
    applyBoards(boardPayload('B'));
    await Bun.sleep(0);
    const requested = Array.from({ length: 21 }, (_, index) => `B-${index}`);
    addContextPins(requested);
    canonical = requested.slice(0, 20);
    writes[1]!.resolve(json({ ok: true, count: 20 }));
    await Bun.sleep(0);
    expect([...contextPinnedNodeIds.value]).toEqual(canonical);
    clearContextPins();
    // The old board's acknowledgement must not release the new board's pending write.
    writes[0]!.resolve(json({ ok: true, count: 1 }));
    await Bun.sleep(0);
    EVENT_HANDLERS['context-pins-changed']({ nodeIds: ['B-stale'] });
    expect([...contextPinnedNodeIds.value]).toEqual([]);
    canonical = [];
    writes[2]!.resolve(json({ ok: true, count: 0 }));
    await Bun.sleep(0);
    EVENT_HANDLERS['context-pins-changed']({ nodeIds: ['B-agent'] });
    expect([...contextPinnedNodeIds.value]).toEqual(['B-agent']);
    applyBoards(boardPayload('C'));
    await undoClearContextPins();
    expect(writes).toHaveLength(3);
  });

  test('shared ids do not preserve interaction state across boards', () => {
    const shared = layout('shared').nodes[0]!;
    nodes.value = new Map([['shared', shared]]);
    activeNodeId.value = 'shared';
    expandedNodeId.value = 'shared';
    selectedNodeIds.value = new Set(['shared']);
    selectedEdgeId.value = 'shared-edge';
    pendingConnection.value = { from: 'shared' };
    contextPinnedNodeIds.value = new Set(['shared']);
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;

    EVENT_HANDLERS['boards-changed'](boardPayload('B'));

    expect([...nodes.value.keys()]).toEqual([]);
    expect([...edges.value.keys()]).toEqual([]);
    expect(activeNodeId.value).toBeNull();
    expect(expandedNodeId.value).toBeNull();
    expect([...selectedNodeIds.value]).toEqual([]);
    expect(selectedEdgeId.value).toBeNull();
    expect(pendingConnection.value).toBeNull();
    expect([...contextPinnedNodeIds.value]).toEqual([]);
  });

  test.each([
    'open',
    'rename',
  ] as const)('a late %s response cannot overwrite a newer boards SSE frame', async (action) => {
    const openResponse = deferredResponse();
    const older = boardPayload('B');
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/canvas/boards/')) return openResponse.promise;
      return Promise.resolve(json(url.includes('pinned-context') ? { nodeIds: [] } : layout('C-node')));
    }) as typeof fetch;

    const opening = action === 'open' ? openBoard('B') : updateBoard('A', { name: 'Renamed' });
    EVENT_HANDLERS['boards-changed'](boardPayload('C'));
    openResponse.resolve(json(older));
    await opening;

    expect(activeBoardId.value).toBe('C');
  });

  test('a delayed create does not open after an explicit open intent', async () => {
    const createResponse = deferredResponse();
    const opened: Array<string | null> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url === '/api/canvas/boards') return createResponse.promise;
      if (url === '/api/canvas/boards/open') {
        const id = JSON.parse(String(init?.body)).id as string | null;
        opened.push(id);
        return json(boardPayload(id ?? 'A'));
      }
      return json(url.includes('pinned-context') ? { nodeIds: [] } : layout('B-node'));
    }) as typeof fetch;

    const creating = createAndOpenBoard('Created');
    await openBoard('B');
    createResponse.resolve(json({ board: boardPayload('C').boards[0] }));
    await creating;

    expect(opened).toEqual(['B']);
    expect(activeBoardId.value).toBe('B');
  });

  test('review navigation cannot target a reused card ID after a later board choice', async () => {
    workspaceSettings.value = { agentSessions: false, knowledgeLifecycle: true };
    globalThis.fetch = ((input, init) => {
      if (String(input) === '/api/canvas/boards/open') {
        return Promise.resolve(json(boardPayload(JSON.parse(String(init?.body)).id)));
      }
      return new Promise<Response>(() => {});
    }) as typeof fetch;
    const staleReview = openMemoryTarget({ boardId: 'B', cardId: 'shared' }, { review: true });
    await Bun.sleep(0);
    await openBoard('A');
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: layout('shared') });
    expect(await staleReview).toBe(false);
    expect(activeBoardId.value).toBe('A');
    expect(lifecycleTarget.value).toBeNull();

    const currentReview = openMemoryTarget({ boardId: 'B', cardId: 'shared' }, { review: true });
    await Bun.sleep(0);
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('shared') });
    expect(await currentReview).toBe(true);
    expect(lifecycleTarget.value).toMatchObject({ boardId: 'B', nodeId: 'shared' });
    await openBoard('A');
    expect(lifecycleTarget.value).toBeNull();
  });

  test('lifecycle off neutralizes retained filters and blocks review actions without blocking plain card jumps', async () => {
    let opens = 0;
    globalThis.fetch = ((input, init) => {
      if (String(input) === '/api/canvas/boards/open') {
        opens++;
        return Promise.resolve(json(boardPayload(JSON.parse(String(init?.body)).id)));
      }
      return new Promise<Response>(() => {});
    }) as typeof fetch;
    lifecycleFilter.value = 'Retired';
    expect(effectiveLifecycleFilter.value).toBe('All');
    openLifecycle('shared');
    expect(lifecycleTarget.value).toBeNull();
    expect(await openMemoryTarget({ boardId: 'B', cardId: 'shared' }, { review: true })).toBe(false);
    expect(opens).toBe(0);
    const plainJump = openMemoryTarget({ boardId: 'B', cardId: 'shared' });
    await Bun.sleep(0);
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('shared') });
    expect(await plainJump).toBe(true);
    expect(lifecycleTarget.value).toBeNull();
  });

  test.each([
    false,
    true,
  ])('a pending review cannot reopen after lifecycle suspension (reenable=%s)', async (reenable) => {
    workspaceSettings.value = { agentSessions: false, knowledgeLifecycle: true };
    const response = deferredResponse();
    globalThis.fetch = ((input) =>
      String(input) === '/api/canvas/boards/open' ? response.promise : new Promise<Response>(() => {})) as typeof fetch;
    const opening = openMemoryTarget({ boardId: 'B', cardId: 'shared' }, { review: true });
    await Bun.sleep(0);
    workspaceSettings.value = { agentSessions: false, knowledgeLifecycle: false };
    if (reenable) workspaceSettings.value = { agentSessions: false, knowledgeLifecycle: true };
    response.resolve(json(boardPayload('B')));
    await Bun.sleep(0);
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('shared') });
    expect(await opening).toBe(false);
    expect(lifecycleTarget.value).toBeNull();
  });

  test('two delayed opens reach the server and settle in click order', async () => {
    const firstResponse = deferredResponse();
    const secondResponse = deferredResponse();
    const started: string[] = [];
    globalThis.fetch = ((input, init) => {
      if (String(input) !== '/api/canvas/boards/open') return Promise.resolve(json({}));
      const id = JSON.parse(String(init?.body)).id as string;
      started.push(id);
      return id === 'B' ? firstResponse.promise : secondResponse.promise;
    }) as typeof fetch;

    const first = openBoard('B');
    const second = openBoard('C');
    await Bun.sleep(0);
    expect(started).toEqual(['B']);

    firstResponse.resolve(json(boardPayload('B')));
    await Bun.sleep(0);
    expect(started).toEqual(['B', 'C']);
    secondResponse.resolve(json(boardPayload('C')));
    await Promise.all([first, second]);

    expect(activeBoardId.value).toBe('C');
  });

  test('a create opens its board after the normal boards SSE update', async () => {
    const createResponse = deferredResponse();
    const opened: Array<string | null> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url === '/api/canvas/boards') return createResponse.promise;
      if (url === '/api/canvas/boards/open') {
        const id = JSON.parse(String(init?.body)).id as string | null;
        opened.push(id);
        return json(boardPayload(id ?? 'A'));
      }
      return json(url.includes('pinned-context') ? { nodeIds: [] } : layout('C-node'));
    }) as typeof fetch;

    const creating = createAndOpenBoard('Created');
    const created = boardPayload('C').boards[0]!;
    EVENT_HANDLERS['boards-changed']({
      ...boardPayload('A'),
      boards: [...boardPayload('A').boards, created],
    });
    createResponse.resolve(json({ board: created }));
    await creating;

    expect(opened).toEqual(['C']);
    expect(activeBoardId.value).toBe('C');
  });

  test('older streamed catalogs cannot undo a newer HTTP selection; genuine newer switches still apply', () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const older = boardPayload('A');
    const selected = boardPayload('B');
    applyBoards(selected);
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: layout('B-card') });
    EVENT_HANDLERS['boards-changed'](older);
    EVENT_HANDLERS['boards-changed'](selected);
    expect(activeBoardId.value).toBe('B');
    expect([...nodes.value.keys()]).toEqual(['B-card']);
    EVENT_HANDLERS['boards-changed'](boardPayload('C'));
    expect(activeBoardId.value).toBe('C');
    expect([...nodes.value.keys()]).toEqual([]);
  });

  test('an obsolete activation cannot become a later visit to the same board camera baseline', () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    applyBoards({ ...boardPayload('B'), boardGeneration: 4 });
    const old = { ...layout('A-card'), viewport: { x: 300, y: 200, scale: 0.5 } };
    EVENT_HANDLERS['canvas-layout-update']({
      catalogEpoch: `test-${fixtureEpoch}`,
      boardGeneration: 3,
      boardId: 'A',
      layout: old,
    });
    applyBoards({ ...boardPayload('A'), boardGeneration: 5 });
    const fresh = { ...layout('A-card'), viewport: { x: 90, y: 60, scale: 0.8 } };
    EVENT_HANDLERS['canvas-layout-update']({
      catalogEpoch: `test-${fixtureEpoch}`,
      boardGeneration: 5,
      boardId: 'A',
      layout: fresh,
    });
    expect(viewport.value).toEqual(fresh.viewport);
  });

  test('a reload survives an overtaking GET, without replaying the reset for its older event', () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: layout('before-restore') });
    const restored = boardPayload('A');
    restored.reloadRevision = restored.catalogRevision;
    applyBoards({ ...boardPayload('A'), reloadRevision: restored.reloadRevision });
    expect([...nodes.value.keys()]).toEqual([]);
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'A', layout: layout('restored') });
    EVENT_HANDLERS['boards-changed'](restored);
    expect([...nodes.value.keys()]).toEqual(['restored']);
  });

  test('a focus camera arriving before the catalog survives the buffered initial layout', () => {
    globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), { preconnect: originalFetch.preconnect });
    boardsLoaded.value = false;
    const fresh = { ...boardPayload('B'), catalogEpoch: 'focus-before-catalog', boardGeneration: 1 };
    EVENT_HANDLERS.connected({ catalogEpoch: fresh.catalogEpoch });
    const snapshot = { ...layout('heading'), viewport: { x: 266, y: -47, scale: 1 } };
    const frame = { catalogEpoch: fresh.catalogEpoch, boardGeneration: 1, boardId: 'B', layout: snapshot };
    EVENT_HANDLERS['canvas-layout-update'](frame);
    const focused = { x: 64, y: 96, scale: 1 };
    EVENT_HANDLERS['canvas-viewport-update']({ viewport: focused });
    EVENT_HANDLERS['canvas-focus-node']({ nodeId: 'heading' });
    applyBoards(fresh);
    expect(nodes.value.has('heading')).toBe(true);
    expect(viewport.value).toEqual(focused);
    EVENT_HANDLERS['canvas-layout-update'](frame);
    expect(viewport.value).toEqual(focused);
    const next = { x: 70, y: 110, scale: 0.8 };
    EVENT_HANDLERS['canvas-viewport-update']({ viewport: next });
    expect(viewport.value).toEqual(next);
  });

  test.each([
    true,
    false,
  ])('same-board restart drains tagged snapshots without closing the editor (layout first=%s)', (layoutFirst) => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const older = boardPayload('A');
    const current = boardPayload('B');
    applyBoards(current);
    connectBoardCatalog(current.catalogEpoch);
    applyBoards(older);
    expect(activeBoardId.value).toBe('B');
    const oldLayout = layout('shared');
    oldLayout.nodes[0]!.contentRevision = 99;
    oldLayout.nodes[0]!.data.content = 'Old run';
    EVENT_HANDLERS['canvas-layout-update']({ boardId: 'B', layout: oldLayout });
    expandedNodeId.value = 'shared';
    selectedNodeIds.value = new Set(['shared']);
    const fresh = { ...current, catalogEpoch: 'replacement-server', catalogRevision: 1, boardGeneration: 1 };
    applyBoards(fresh);
    expect(nodes.value.get('shared')?.data.content).toBe('Old run');
    EVENT_HANDLERS.connected({ catalogEpoch: fresh.catalogEpoch });
    const freshLayout = layout('shared');
    freshLayout.nodes[0]!.contentRevision = 7;
    freshLayout.nodes[0]!.data.content = 'Fresh run';
    freshLayout.viewport = { x: 130, y: 75, scale: 0.6 };
    const frame = { catalogEpoch: fresh.catalogEpoch, boardGeneration: 1, boardId: 'B', layout: freshLayout };
    if (layoutFirst) EVENT_HANDLERS['canvas-layout-update'](frame);
    applyBoards(fresh);
    if (!layoutFirst) EVENT_HANDLERS['canvas-layout-update'](frame);
    expect(nodes.value.get('shared')?.data.content).toBe('Fresh run');
    expect(nodes.value.get('shared')?.contentRevision).toBe(7);
    expect(viewport.value).toEqual(freshLayout.viewport);
    expect(hasInitialServerLayout.value).toBe(true);
    expect(expandedNodeId.value).toBe('shared');
    expect([...selectedNodeIds.value]).toEqual(['shared']);
    applyBoards({ ...current, catalogRevision: 1000 });
    expect(nodes.value.get('shared')?.data.content).toBe('Fresh run');
    expect(activeBoardId.value).toBe('B');
  });
});

test('a polled older layout before a node frame never removes a card the newer layout keeps', async () => {
  const { connectSSE } = await import('../../src/client/state/sse-bridge.ts');
  (window as unknown as { happyDOM: { setURL(next: string): void } }).happyDOM.setURL(
    'http://localhost:3000/workbench?transport=poll',
  );
  const epoch = `poll-${fixtureEpoch}`;
  const frame = (event: string, payload: Record<string, unknown>) => ({
    event,
    payload: { boardId: 'A', catalogEpoch: epoch, boardGeneration: 1, ...payload },
  });
  const a = { ...layout('A-card').nodes[0]!, contentRevision: 1, data: { content: 'one' } };
  const b = { ...layout('B-card').nodes[0]!, position: { x: 400, y: 0 } };
  const polls = [
    {
      snapshot: true,
      events: [
        { event: 'connected', payload: { sessionId: 's', catalogEpoch: epoch } },
        { event: 'boards-changed', payload: { ...boardPayload('A'), catalogEpoch: epoch, boardGeneration: 1 } },
        frame('canvas-layout-update', { layout: { ...layout('A-card'), nodes: [a, b] } }),
      ],
    },
    {
      snapshot: false,
      events: [
        frame('canvas-layout-update', { layout: { ...layout('A-card'), nodes: [a] } }),
        frame('canvas-node-update', { node: { ...a, contentRevision: 2, data: { content: 'two' } } }),
        frame('canvas-layout-update', {
          layout: { ...layout('A-card'), nodes: [{ ...a, contentRevision: 2, data: { content: 'two' } }, b] },
        }),
      ],
    },
  ];
  let served = 0;
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL) => {
      if (!String(input).startsWith('/api/workbench/poll')) return Promise.resolve(json({}));
      const body = polls[served++];
      return body
        ? Promise.resolve(json({ ok: true, seq: served, sessionId: 's', ...body }))
        : new Promise<Response>(() => {});
    },
    { preconnect: originalFetch.preconnect },
  );
  const seen: string[] = [];
  const stop = effect(() => {
    seen.push([...nodes.value.keys()].sort().join(','));
  });
  const disconnect = connectSSE();
  try {
    for (let i = 0; i < 50 && served < 3; i++) await Bun.sleep(20);
    expect(nodes.value.get('A-card')?.data.content).toBe('two');
    expect(seen.filter((keys) => keys.includes('A-card'))).not.toContain('A-card');
  } finally {
    disconnect();
    stop();
  }
});
