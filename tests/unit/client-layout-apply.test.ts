import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  activeNodeId,
  annotations,
  applyServerCanvasLayout,
  contextPinnedNodeIds,
  collapseExpandedNode,
  edges,
  expandNode,
  expandedNodeId,
  nodes,
  pendingExpandedNodeCloseId,
  selectedNodeIds,
  selectionDragOrigins,
  translateSelection,
  updateNode,
  viewport,
} from '../../src/client/state/canvas-store.ts';
import { grabbingNodeId } from '../../src/client/state/human-store.ts';
import type { CanvasAnnotation, CanvasEdge, CanvasNodeState } from '../../src/client/types.ts';

function makeNode(id: string, overrides: Partial<CanvasNodeState> = {}): CanvasNodeState {
  return {
    id,
    type: overrides.type ?? 'markdown',
    position: overrides.position ?? { x: 0, y: 0 },
    size: overrides.size ?? { width: 320, height: 180 },
    zIndex: overrides.zIndex ?? 1,
    collapsed: overrides.collapsed ?? false,
    pinned: overrides.pinned ?? false,
    data: overrides.data ?? {},
  };
}

function makeEdge(id: string, from: string, to: string): CanvasEdge {
  return { id, from, to, type: 'relation' };
}

function makeAnnotation(id: string): CanvasAnnotation {
  return {
    id,
    type: 'freehand',
    points: [
      { x: 0, y: 0 },
      { x: 20, y: 20 },
    ],
    bounds: { x: 0, y: 0, width: 20, height: 20 },
    color: '#f97316',
    width: 4,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function resetClientState(): void {
  viewport.value = { x: 0, y: 0, scale: 1 };
  nodes.value = new Map();
  edges.value = new Map();
  annotations.value = new Map();
  activeNodeId.value = null;
  expandedNodeId.value = null;
  pendingExpandedNodeCloseId.value = null;
  selectedNodeIds.value = new Set();
  contextPinnedNodeIds.value = new Set();
  grabbingNodeId.value = null;
}

describe('applyServerCanvasLayout', () => {
  beforeEach(() => {
    resetClientState();
  });

  afterEach(() => {
    resetClientState();
  });

  test('replaces the full client snapshot without applying viewport by default', () => {
    const first = makeNode('node-1', { zIndex: 2 });
    const second = makeNode('node-2', { zIndex: 5 });
    const firstEdge = makeEdge('edge-1', first.id, second.id);
    nodes.value = new Map([
      [first.id, first],
      [second.id, second],
    ]);
    edges.value = new Map([[firstEdge.id, firstEdge]]);
    annotations.value = new Map([['old-ann', makeAnnotation('old-ann')]]);
    activeNodeId.value = second.id;
    expandedNodeId.value = second.id;
    selectedNodeIds.value = new Set([first.id, second.id, 'missing-node']);
    contextPinnedNodeIds.value = new Set([second.id, 'missing-node']);

    const updatedSecond = makeNode('node-2', {
      position: { x: 480, y: 240 },
      size: { width: 420, height: 260 },
      zIndex: 8,
      data: { title: 'Updated' },
    });
    const third = makeNode('node-3', { position: { x: 920, y: 240 }, zIndex: 3 });

    applyServerCanvasLayout({
      viewport: { x: 140, y: 220, scale: 0.75 },
      nodes: [updatedSecond, third],
      edges: [makeEdge('edge-2', updatedSecond.id, third.id), makeEdge('edge-stale', updatedSecond.id, 'missing-node')],
      annotations: [makeAnnotation('ann-1')],
    });

    expect(viewport.value).toEqual({ x: 0, y: 0, scale: 1 });
    expect(Array.from(nodes.value.keys())).toEqual(['node-2', 'node-3']);
    expect(nodes.value.get('node-2')).toEqual(updatedSecond);
    expect(Array.from(edges.value.keys())).toEqual(['edge-2']);
    expect(Array.from(annotations.value.keys())).toEqual(['ann-1']);
    expect(activeNodeId.value).toBe('node-2');
    expect(expandedNodeId.value).toBe('node-2');
    expect(Array.from(selectedNodeIds.value)).toEqual(['node-2']);
    expect(Array.from(contextPinnedNodeIds.value)).toEqual(['node-2']);
  });

  test('keeps every card of a held multi-selection drag where the pointer put it', () => {
    const grabbed = makeNode('a', { position: { x: 0, y: 0 } });
    const follower = makeNode('b', { position: { x: 400, y: 0 } });
    const other = makeNode('c', { position: { x: 0, y: 400 }, data: { title: 'Old' } });
    nodes.value = new Map([grabbed, follower, other].map((node) => [node.id, node]));
    selectedNodeIds.value = new Set(['a', 'b']);
    grabbingNodeId.value = 'a';
    const origins = selectionDragOrigins('a')!;
    translateSelection(origins, 100, 0);

    // The pointer pauses; a peer PATCH of the third card broadcasts pre-drag geometry.
    applyServerCanvasLayout({
      nodes: [grabbed, follower, { ...other, data: { title: 'New' } }],
      edges: [],
    });

    expect(nodes.value.get('a')?.position).toEqual({ x: 100, y: 0 });
    expect(nodes.value.get('b')?.position).toEqual({ x: 500, y: 0 });
    expect(nodes.value.get('c')?.data.title).toBe('New');

    // After release, server geometry applies again.
    grabbingNodeId.value = null;
    applyServerCanvasLayout({ nodes: [grabbed, follower, other], edges: [] });
    expect(nodes.value.get('b')?.position).toEqual({ x: 400, y: 0 });
  });

  test('applies server viewport when explicitly requested for initial sync', () => {
    applyServerCanvasLayout(
      {
        viewport: { x: 140, y: 220, scale: 0.75 },
        nodes: [makeNode('node-1')],
        edges: [],
      },
      { applyViewport: true },
    );

    expect(viewport.value).toEqual({ x: 140, y: 220, scale: 0.75 });
  });

  test('clears focus state when the focused node is no longer present', () => {
    const first = makeNode('node-1');
    nodes.value = new Map([[first.id, first]]);
    activeNodeId.value = first.id;
    expandedNodeId.value = first.id;

    applyServerCanvasLayout({
      nodes: [makeNode('node-2')],
      edges: [],
    });

    expect(activeNodeId.value).toBeNull();
    expect(expandedNodeId.value).toBeNull();
  });

  test('delays Excalidraw collapse so debounced checkpoint saves can flush', async () => {
    const node = makeNode('diagram', {
      type: 'mcp-app',
      data: {
        mode: 'ext-app',
        serverName: 'Excalidraw',
        toolName: 'create_view',
      },
    });
    nodes.value = new Map([[node.id, node]]);

    expandNode(node.id);
    collapseExpandedNode();

    expect(expandedNodeId.value).toBe(node.id);
    expect(pendingExpandedNodeCloseId.value).toBe(node.id);

    const deadline = Date.now() + 3500;
    while (expandedNodeId.value !== null && Date.now() < deadline) {
      await Bun.sleep(25);
    }

    expect(expandedNodeId.value).toBeNull();
    expect(pendingExpandedNodeCloseId.value).toBeNull();
  });

  test('closes Excalidraw focus as soon as a checkpoint update arrives', async () => {
    const node = makeNode('diagram', {
      type: 'mcp-app',
      data: {
        mode: 'ext-app',
        serverName: 'Excalidraw',
        toolName: 'create_view',
      },
    });
    nodes.value = new Map([[node.id, node]]);

    expandNode(node.id);
    collapseExpandedNode();
    updateNode(node.id, {
      data: {
        ...node.data,
        appCheckpoint: { updatedAt: 'saved' },
      },
    });

    expect(expandedNodeId.value).toBeNull();
    expect(pendingExpandedNodeCloseId.value).toBeNull();
  });
});
