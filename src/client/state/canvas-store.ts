import { batch, computed, effect, signal } from '@preact/signals';
import {
  isExcalidrawNode,
  type CanvasAnnotation,
  type CanvasEdge,
  type CanvasLayout,
  type CanvasNodeGeometry,
  type CanvasNodeState,
  type ConnectionStatus,
  type ViewportState,
} from '../types';
import { computeAutoArrange } from '../../shared/auto-arrange';
import { askText } from '../canvas/TextPrompt';
import { canvasArea, canvasAreaCenter, canvasFitInsets } from '../canvas/canvas-area';
import { activeBoardId, boardsLoaded } from './boards-store';
import { pushCanvasUpdate, requestJson, requestOk, updateViewportFromClient } from './intent-bridge';
import {
  boxLayoutRevision,
  isBoxWorkbench,
  isHostedWorkbench,
  isReadOnlyBoard,
  keepsOwnCamera,
  visitBoard,
} from './workbench-transport';
import { showToast, syncAttentionFromSse } from './attention-bridge';
import { grabbingNodeId } from './human-store';

function logCanvasStoreError(action: string, error: unknown): void {
  console.error(`[canvas-store] ${action} failed`, error);
}

// ── Core signals ──────────────────────────────────────────────
export const viewport = signal<ViewportState>({ x: 0, y: 0, scale: 1 });
export const nodes = signal<Map<string, CanvasNodeState>>(new Map());
export const edges = signal<Map<string, CanvasEdge>>(new Map());
export const annotations = signal<Map<string, CanvasAnnotation>>(new Map());
export const activeNodeId = signal<string | null>(null);
/** Click-selected edge — Delete removes it, Escape/background click clears it. */
export const selectedEdgeId = signal<string | null>(null);
export const connectionStatus = signal<ConnectionStatus>('connecting');
// Bumped on every processed `connected` frame (SSE reconnects and poll snapshot
// resets alike). Consumers holding server-minted URLs revalidate on change —
// a server restart invalidates in-memory resources like frame documents
// (Finding S) while the browser keeps the stale URLs alive.
export const workbenchConnectionEpoch = signal<number>(0);
/**
 * Degraded-connection detail (rail-chrome-v2 phase 7, design item 14):
 * the reconnect attempt and the delay before the next try while the stream is
 * down. Both reset to 0 when a transport is back.
 */
export const reconnectAttempt = signal<number>(0);
export const reconnectDelay = signal<number>(0);
export const sessionId = signal<string>('');
export const traceEnabled = signal<boolean>(false);
export const canvasTheme = signal<string>('harbor');
export const hasInitialServerLayout = signal<boolean>(false);
// Compact AX state snapshot (work items, focus, …) mirrored from the server and
// pushed into AX-enabled surfaces so authored boards can render the live queue.
// Refreshed by the SSE bridge on ax-state-changed / ax-event-created.
export const axSurfaceState = signal<unknown>(null);

// ── Expanded (focus) node ─────────────────────────────────────
// Only one node at a time can be in expanded/focus mode. When expanded, the
// node renders as a full-viewport overlay for deep editing/reading.
export const expandedNodeId = signal<string | null>(null);
export const pendingEditorFocusId = signal<string | null>(null);
export const pendingExpandedNodeCloseId = signal<string | null>(null);
let expandedCloseTimer: ReturnType<typeof setTimeout> | null = null;
let pendingCloseInitialCheckpointAt: unknown;
const EXCALIDRAW_CLOSE_POLL_MS = 100;
const EXCALIDRAW_CLOSE_MAX_WAIT_MS = 2500;

// ── Pending edge connection (for context menu "Connect from") ─
export const pendingConnection = signal<{ from: string } | null>(null);
/** Invalidates in-flight interaction replies when board navigation resets the canvas. */
export const canvasInteractionEpoch = signal(0);

// ── Drag-to-connect (live edge preview) ─────────────────────
export const draggingEdge = signal<{
  fromId: string;
  fromX: number;
  fromY: number;
  cursorX: number;
  cursorY: number;
  /** Node under the cursor that would receive the edge on release (item 15). */
  targetId?: string | null;
  /** L was pressed during the drag: ask for a label on release. */
  withLabel?: boolean;
} | null>(null);

// ── Spatial search highlight (command palette live results) ──
export const searchHighlightIds = signal<Set<string> | null>(null);

// ── Multi-node selection ──────────────────────────────────────
export const selectedNodeIds = signal<Set<string>>(new Set());

// ── Context pins (persistent context for agent queries) ──────
export const contextPinnedNodeIds = signal<Set<string>>(new Set());

// ── Chrome tool state (rail) ─────────────────────────────────
// 'select': background drag lassos, clicks select. 'pan': dragging anywhere
// pans — the world layer goes pointer-inert so nodes cannot swallow the drag.
/** `connect` (rail-chrome-v2 item 15): drag from anywhere on a node to draw an edge. */
export type CanvasTool = 'select' | 'pan' | 'connect';
export const canvasTool = signal<CanvasTool>('select');
/** Held-Space temporary pan — same semantics as the pan tool while held. */
export const spacePanHeld = signal<boolean>(false);
export function isPanModeActive(): boolean {
  return canvasTool.value === 'pan' || spacePanHeld.value;
}

export function getNeighborNodeIds(nodeId: string | null, edgeMap: Map<string, CanvasEdge>): Set<string> {
  if (!nodeId) return new Set();

  const neighborIds = new Set<string>();
  for (const edge of edgeMap.values()) {
    if (edge.toBoardId !== undefined) continue;
    if (edge.from === nodeId) neighborIds.add(edge.to);
    if (edge.to === nodeId) neighborIds.add(edge.from);
  }
  return neighborIds;
}

export const activeNeighborNodeIds = computed(() => getNeighborNodeIds(activeNodeId.value, edges.value));

function filterNodeIdSet(ids: Set<string>, nodeMap: Map<string, CanvasNodeState>): Set<string> {
  const next = new Set<string>();
  for (const id of ids) {
    if (nodeMap.has(id)) next.add(id);
  }
  return next;
}

function sameSetValues(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

export function toggleSelected(id: string): void {
  const next = new Set(selectedNodeIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  selectedNodeIds.value = next;
}

export function selectNodes(ids: string[]): void {
  selectedNodeIds.value = new Set(ids);
}

export function clearSelection(): void {
  // Edge selection rides along: a background click (or any other selection
  // reset) deselects the edge exactly like it deselects nodes.
  selectedEdgeId.value = null;
  if (selectedNodeIds.value.size === 0) return;
  selectedNodeIds.value = new Set();
}

/** Clear transient UI state that must never follow a node id onto another board. */
export function resetCanvasInteractionState(): void {
  cancelViewportAnimation();
  if (expandedCloseTimer !== null) {
    clearTimeout(expandedCloseTimer);
    expandedCloseTimer = null;
  }
  batch(() => {
    canvasInteractionEpoch.value += 1;
    grabbingNodeId.value = null;
    groupPath.value = [];
    contextPinsRevision++;
    contextPinsPendingWrites = 0;
    activeNodeId.value = null;
    expandedNodeId.value = null;
    pendingEditorFocusId.value = null;
    pendingExpandedNodeCloseId.value = null;
    pendingCloseInitialCheckpointAt = undefined;
    selectedNodeIds.value = new Set();
    selectedEdgeId.value = null;
    pendingConnection.value = null;
    draggingEdge.value = null;
    searchHighlightIds.value = null;
    dragDropTarget.value = null;
    contextPinnedNodeIds.value = new Set();
    clearedContextPins.value = null;
    pinClearPending.value = false;
  });
  dropSuppressedForDrag = false;
}

// ── Groups v2 (rail-chrome-v2 phase 7, item 20) ──────────────────────

/**
 * Membership feedback while a node is being dragged: the group it would join
 * on release (`add`), or the parent it would leave (`remove`). Membership
 * changes ONLY on release while this is set — never silently by geometry.
 * Esc during the drag clears it and keeps it cleared for that drag.
 */
export const dragDropTarget = signal<{ nodeId: string; groupId: string; mode: 'add' | 'remove' } | null>(null);
let dropSuppressedForDrag = false;

export function suppressDropForDrag(): void {
  dropSuppressedForDrag = true;
  dragDropTarget.value = null;
}

export function endDropTracking(): void {
  dropSuppressedForDrag = false;
  dragDropTarget.value = null;
}

function rectOf(node: CanvasNodeState): { x: number; y: number; w: number; h: number } {
  return { x: node.position.x, y: node.position.y, w: node.size.width, h: node.size.height };
}

function contains(outer: CanvasNodeState, x: number, y: number): boolean {
  const r = rectOf(outer);
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

function fullyOutside(inner: CanvasNodeState, outer: CanvasNodeState): boolean {
  const a = rectOf(inner);
  const b = rectOf(outer);
  return a.x + a.w < b.x || a.x > b.x + b.w || a.y + a.h < b.y || a.y > b.y + b.h;
}

/**
 * Called on every drag move of `nodeId`: updates the drop target and grows a
 * fit-mode parent frame live so a child dragged against it never clips
 * (the server re-fits on persist; shrinking happens there).
 */
export function trackDragMembership(nodeId: string): void {
  const node = nodes.value.get(nodeId);
  if (!node || node.type === 'group') return;
  const parentId = typeof node.data.parentGroup === 'string' ? node.data.parentGroup : null;
  const parent = parentId ? nodes.value.get(parentId) : undefined;
  const cx = node.position.x + node.size.width / 2;
  const cy = node.position.y + node.size.height / 2;
  let candidate: CanvasNodeState | null = null;
  for (const other of nodes.value.values()) {
    if (groupContents.value && !groupContents.value.has(other.id)) continue;
    if (other.type !== 'group' || other.id === parentId || other.collapsed) continue;
    if (contains(other, cx, cy)) candidate = other;
  }
  if (!dropSuppressedForDrag) {
    const next = candidate
      ? { nodeId, groupId: candidate.id, mode: 'add' as const }
      : parent && parent.id !== groupPath.value.at(-1)?.id && fullyOutside(node, parent)
        ? { nodeId, groupId: parent.id, mode: 'remove' as const }
        : null;
    const current = dragDropTarget.value;
    if ((current?.groupId ?? null) !== (next?.groupId ?? null) || current?.mode !== next?.mode) {
      dragDropTarget.value = next;
    }
  }
  if (parent && parent.data.frameMode !== 'manual' && !fullyOutside(node, parent)) {
    const pad = 22;
    const left = Math.min(parent.position.x, node.position.x - pad);
    const top = Math.min(parent.position.y, node.position.y - pad - 32);
    const right = Math.max(parent.position.x + parent.size.width, node.position.x + node.size.width + pad);
    const bottom = Math.max(parent.position.y + parent.size.height, node.position.y + node.size.height + pad);
    if (
      left !== parent.position.x ||
      top !== parent.position.y ||
      right !== parent.position.x + parent.size.width ||
      bottom !== parent.position.y + parent.size.height
    ) {
      updateNodeWithOptions(
        parent.id,
        { position: { x: left, y: top }, size: { width: right - left, height: bottom - top } },
        { skipGroupChildTranslation: true },
      );
    }
  }
}

/** Children of collapsed groups are hidden; edges to them point at the chip. */
export const hiddenByCollapsedGroup = computed(() => {
  const hidden = new Map<string, string>();
  for (const node of nodes.value.values()) {
    if (node.type !== 'group' || !node.collapsed) continue;
    if (groupContents.value && !groupContents.value.has(node.id)) continue;
    const pending = new Set(Array.isArray(node.data.children) ? node.data.children : []);
    for (const childId of pending) {
      if (typeof childId !== 'string' || childId === node.id) continue;
      hidden.set(childId, node.id);
      const child = nodes.value.get(childId);
      if (child?.type === 'group' && Array.isArray(child.data.children))
        for (const descendant of child.data.children) pending.add(descendant);
    }
  }
  return hidden;
});

/** The node that stands in for `id` on the canvas: itself, or its collapsed group's chip. */
export function visibleNodeFor(id: string): CanvasNodeState | undefined {
  const visited = new Set<string>();
  while (hiddenByCollapsedGroup.value.has(id) && !visited.has(id)) {
    visited.add(id);
    id = hiddenByCollapsedGroup.value.get(id)!;
  }
  return nodes.value.get(id);
}

interface GroupVisit {
  id: string;
  parent: unknown;
  viewport: ViewportState;
  selection: Set<string>;
  active: string | null;
}

/** Human navigation only. The canonical node/edge maps and agent reads remain whole-board. */
export const groupPath = signal<GroupVisit[]>([]);
let previousGroupContents: Set<string> | null = null;
export const groupContents = computed(() => {
  const id = groupPath.value.at(-1)?.id;
  if (!id) {
    previousGroupContents = null;
    return null;
  }
  const ids = new Set<string>();
  const pending = [id];
  const visited = new Set<string>();
  for (const parent of pending) {
    if (visited.has(parent)) continue;
    visited.add(parent);
    const node = nodes.value.get(parent);
    if (node?.type !== 'group' || !Array.isArray(node.data.children)) continue;
    for (const child of node.data.children) {
      if (typeof child !== 'string' || child === id || !nodes.value.has(child)) continue;
      ids.add(child);
      pending.push(child);
    }
  }
  if (previousGroupContents && sameSetValues(previousGroupContents, ids)) return previousGroupContents;
  previousGroupContents = ids;
  return ids;
});

/** The drawing's outside endpoints are view-only stubs, never inserted into nodes. */
export const groupViewNodes = computed(() => {
  const inside = groupContents.value;
  if (!inside) return nodes.value;
  const view = new Map([...nodes.value].filter(([id]) => inside.has(id)));
  const outside = new Set<string>();
  for (const edge of edges.value.values()) {
    if (edge.toBoardId || inside.has(edge.from) === inside.has(edge.to)) continue;
    outside.add(inside.has(edge.from) ? edge.to : edge.from);
  }
  const root = nodes.value.get(groupPath.value.at(-1)!.id);
  const bounds = [...view.values()];
  const left = bounds.length ? Math.min(...bounds.map((node) => node.position.x)) : (root?.position.x ?? 0);
  const bottom = bounds.length
    ? Math.max(...bounds.map((node) => node.position.y + node.size.height))
    : (root?.position.y ?? 0) + 80;
  [...outside].sort().forEach((id, index) => {
    const node = nodes.value.get(id);
    if (node)
      view.set(id, {
        ...node,
        position: { x: left + (index % 3) * 194, y: bottom + 88 + Math.floor(index / 3) * 84 },
        size: { width: 170, height: 60 },
        collapsed: false,
      });
  });
  return view;
});

export function leaveGroup(depth = groupPath.value.length - 1): void {
  const visit = groupPath.value[depth];
  if (!visit) return;
  cancelViewportAnimation();
  batch(() => {
    groupPath.value = groupPath.value.slice(0, depth);
    viewport.value = visit.viewport;
    selectedNodeIds.value = filterNodeIdSet(visit.selection, nodes.value);
    activeNodeId.value = visit.active && nodes.value.has(visit.active) ? visit.active : null;
    selectedEdgeId.value = null;
  });
  void updateViewportFromClient(visit.viewport, { recordHistory: false });
}

export function openGroup(id: string, fit = true): void {
  const node = nodes.value.get(id);
  if (node?.type !== 'group' || groupPath.value.some((visit) => visit.id === id)) return;
  if (groupContents.value && !groupContents.value.has(id)) leaveGroup(0);
  cancelViewportAnimation();
  batch(() => {
    groupPath.value = [
      ...groupPath.value,
      {
        id,
        parent: node.data.parentGroup,
        viewport: { ...viewport.value },
        selection: new Set(selectedNodeIds.value),
        active: activeNodeId.value,
      },
    ];
    clearSelection();
    activeNodeId.value = null;
  });
  // Wait for the breadcrumb/legend to paint before measuring their screen insets.
  if (!fit) return;
  afterGroupView(() => {
    const area = canvasArea();
    fitAll(area.width, area.height);
  });
}

effect(() => {
  const path = groupPath.value;
  const map = nodes.value;
  const invalid = path.findIndex((visit) => {
    const node = map.get(visit.id);
    return node?.type !== 'group' || node.data.parentGroup !== visit.parent;
  });
  if (invalid >= 0) leaveGroup(invalid);
  const inside = groupContents.value;
  const hidden = hiddenByCollapsedGroup.value;
  if (inside || hidden.size) {
    // A peer can fold a group after the user has already selected its children.
    const visible = (id: string) => (!inside || inside.has(id)) && !hidden.has(id);
    const selected = selectedNodeIds.value;
    const kept = [...selected].filter(visible);
    if (kept.length !== selected.size) selectedNodeIds.value = new Set(kept);
    if (activeNodeId.value && !visible(activeNodeId.value)) activeNodeId.value = null;
  }
});

/** Collapsed groups render as a chip; children keep their positions for restore. */
export function groupsOfSelection(): string[] {
  const ids = new Set<string>();
  for (const id of selectedNodeIds.value) {
    const node = nodes.value.get(id);
    if (!node) continue;
    if (node.type === 'group') ids.add(node.id);
    else if (typeof node.data.parentGroup === 'string') ids.add(node.data.parentGroup);
  }
  return [...ids];
}

// ── Selection bar geometry actions (rail-chrome-v2 phase 7, item 13) ──
// Each works on the current selection in world space and persists through the
// same path a drag does (store update + persistLayout → /api/canvas/update).

function persistMovedNodes(before: Map<string, CanvasNodeState>): void {
  // Moving a selected frame also translates its unselected children.
  const movedIds = [...before]
    .filter(([id, node]) => nodes.value.get(id)?.position !== node.position)
    .map(([id]) => id);
  if (movedIds.length) persistLayout({ movedIds });
}

export function alignSelection(edge: 'left' | 'top'): void {
  const selected = getSelectedNodes();
  if (selected.length < 2) return;
  const target = Math.min(...selected.map((n) => (edge === 'left' ? n.position.x : n.position.y)));
  // Sharing an edge collapses nodes that used to sit side by side ONTO each
  // other. Aligning must never destroy the layout: when the shared edge makes
  // any pair overlap, flow the selection along the other axis in its current
  // order instead — align-left of a row reads as "stack into a left-aligned
  // column", which is what the gesture means.
  const GAP = 24;
  const positions = new Map<string, { x: number; y: number }>();
  for (const node of selected) {
    positions.set(node.id, edge === 'left' ? { x: target, y: node.position.y } : { x: node.position.x, y: target });
  }
  const overlaps = (
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number },
  ) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const framed = selected.map((node) => {
    const at = positions.get(node.id)!;
    return { node, x: at.x, y: at.y, w: node.size.width, h: node.size.height };
  });
  const collides = framed.some((a, i) => framed.some((b, j) => j > i && overlaps(a, b)));
  if (collides) {
    const ordered = [...selected].sort((a, b) =>
      edge === 'left' ? a.position.y - b.position.y : a.position.x - b.position.x,
    );
    let cursor =
      edge === 'left' ? Math.min(...selected.map((n) => n.position.y)) : Math.min(...selected.map((n) => n.position.x));
    for (const node of ordered) {
      positions.set(node.id, edge === 'left' ? { x: target, y: cursor } : { x: cursor, y: target });
      cursor += (edge === 'left' ? node.size.height : node.size.width) + GAP;
    }
  }
  const before = nodes.value;
  batch(() => {
    for (const node of selected) {
      updateNode(node.id, { position: positions.get(node.id)! });
    }
  });
  persistMovedNodes(before);
}

/** Even horizontal gaps between the selected nodes, first and last staying put. */
export function distributeSelection(): void {
  const selected = getSelectedNodes().sort((a, b) => a.position.x - b.position.x);
  if (selected.length < 3) return;
  const first = selected[0]!;
  const last = selected[selected.length - 1]!;
  const span = last.position.x - (first.position.x + first.size.width);
  const inner = selected.slice(1, -1);
  const innerWidth = inner.reduce((sum, n) => sum + n.size.width, 0);
  const gap = (span - innerWidth) / (inner.length + 1);
  const before = nodes.value;
  batch(() => {
    if (gap < 8) {
      // The selection doesn't fit between first and last (a column, or an
      // already-tight row): keeping the ends pinned would SQUEEZE the middle
      // into overlap. Flow everything after the first into a row instead.
      let cursor = first.position.x + first.size.width + 24;
      for (const node of selected.slice(1)) {
        updateNode(node.id, { position: { x: cursor, y: node.position.y } });
        cursor += node.size.width + 24;
      }
      return;
    }
    let cursor = first.position.x + first.size.width + gap;
    for (const node of inner) {
      updateNode(node.id, { position: { x: cursor, y: node.position.y } });
      cursor += node.size.width + gap;
    }
  });
  persistMovedNodes(before);
}

/** Grid the selection in reading order from its own top-left corner. */
export function arrangeSelection(gap = 24): void {
  const selected = getSelectedNodes().sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  if (selected.length < 2) return;
  const originX = Math.min(...selected.map((n) => n.position.x));
  const originY = Math.min(...selected.map((n) => n.position.y));
  const cols = Math.ceil(Math.sqrt(selected.length));
  const colWidth = Math.max(...selected.map((n) => n.size.width));
  const rowHeight = Math.max(...selected.map((n) => n.size.height));
  const before = nodes.value;
  batch(() => {
    selected.forEach((node, index) => {
      updateNode(node.id, {
        position: {
          x: originX + (index % cols) * (colWidth + gap),
          y: originY + Math.floor(index / cols) * (rowHeight + gap),
        },
      });
    });
  });
  persistMovedNodes(before);
}

export function getSelectedNodes(): CanvasNodeState[] {
  const sel = selectedNodeIds.value;
  if (sel.size === 0) return [];
  return Array.from(sel)
    .map((id) => nodes.value.get(id))
    .filter((n): n is CanvasNodeState => n !== undefined);
}

// ── Context pin actions ──────────────────────────────────────
// Fence reads against both local writes and newer authoritative pin frames.
export let contextPinsRevision = 0;
export let contextPinsPendingWrites = 0;
export const clearedContextPins = signal<Set<string> | null>(null);
export const pinClearPending = signal(false);

export function toggleContextPin(id: string): void {
  const next = new Set(contextPinnedNodeIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  contextPinnedNodeIds.value = next;
  syncContextPinsToServer(new Set([id]), next.has(id) ? 'add' : 'remove');
}

export function addContextPins(ids: string[]): void {
  const next = new Set(contextPinnedNodeIds.value);
  for (const id of ids) next.add(id);
  contextPinnedNodeIds.value = next;
  syncContextPinsToServer(new Set(ids), 'add');
}

export function removeContextPins(ids: string[]): void {
  const next = new Set(contextPinnedNodeIds.value);
  for (const id of ids) next.delete(id);
  contextPinnedNodeIds.value = next;
  syncContextPinsToServer(new Set(ids), 'remove');
}

export async function clearContextPins(): Promise<void> {
  const ids = contextPinnedNodeIds.value;
  if (!ids.size || pinClearPending.value) return;
  pinClearPending.value = true;
  const previousClear = clearedContextPins.value;
  clearedContextPins.value = ids;
  contextPinnedNodeIds.value = new Set();
  const epoch = canvasInteractionEpoch.value;
  const ok = await syncContextPinsToServer(ids, 'remove');
  if (epoch !== canvasInteractionEpoch.value) return;
  if (!ok) {
    clearedContextPins.value = previousClear;
    contextPinnedNodeIds.value = new Set([...contextPinnedNodeIds.value, ...ids]);
  }
  pinClearPending.value = false;
}

export async function undoClearContextPins(): Promise<void> {
  const cleared = clearedContextPins.value;
  if (!cleared || pinClearPending.value) return;
  pinClearPending.value = true;
  const epoch = canvasInteractionEpoch.value;
  const ids = new Set([...cleared].filter((id) => nodes.value.has(id)));
  const ok = await syncContextPinsToServer(ids, 'add');
  if (epoch !== canvasInteractionEpoch.value) return;
  if (ok) clearedContextPins.value = null;
  pinClearPending.value = false;
}

export function replaceContextPinsFromServer(ids: string[]): void {
  contextPinsRevision++;
  contextPinnedNodeIds.value = new Set(ids);
}

/** Reconcile dropped frames and refused/normalized writes without replaying old pins. */
export async function refreshContextPins(): Promise<void> {
  if (contextPinsPendingWrites > 0) return;
  const revision = contextPinsRevision;
  const epoch = canvasInteractionEpoch.value;
  // The agent brief filters retired cards. Only the raw event snapshot is authoritative
  // for membership; consume its pin frame without replaying the rest of the snapshot.
  const data = await requestJson<{
    events?: Array<{ event: string; payload: { nodeIds?: string[]; boardId?: string | null } }>;
  }>('refreshContextPins', '/api/workbench/poll', {});
  const pins = data.events?.find((entry) => entry.event === 'context-pins-changed')?.payload;
  if (
    revision === contextPinsRevision &&
    epoch === canvasInteractionEpoch.value &&
    pins?.boardId === activeBoardId.value &&
    Array.isArray(pins.nodeIds)
  ) {
    replaceContextPinsFromServer(pins.nodeIds);
    syncAttentionFromSse({ event: 'context-pins-changed', data: pins });
  }
}

async function syncContextPinsToServer(ids: Set<string>, mode: 'remove' | 'add'): Promise<boolean> {
  contextPinsRevision++;
  contextPinsPendingWrites++;
  const epoch = canvasInteractionEpoch.value;
  // Through the bridge so the write carries the workbench marker — a bare
  // fetch makes the human's pin look like an anonymous `api` agent.
  const { ok } = await requestOk('syncContextPinsToServer', '/api/canvas/context-pins', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nodeIds: Array.from(ids),
      mode,
      ...(boardsLoaded.value ? { expectedBoardId: activeBoardId.value } : {}),
    }),
  });
  if (epoch !== canvasInteractionEpoch.value) return false;
  contextPinsPendingWrites--;
  contextPinsRevision++;
  void refreshContextPins();
  return ok;
}

let maxZ = 1;

// ── Node CRUD ─────────────────────────────────────────────────
export function addNode(node: CanvasNodeState): void {
  batch(() => {
    const next = new Map(nodes.value);
    if (node.zIndex >= maxZ) maxZ = node.zIndex + 1;
    next.set(node.id, node);
    nodes.value = next;
    activeNodeId.value = node.id;
  });
}

export function updateNode(id: string, patch: Partial<CanvasNodeState>): void {
  updateNodeWithOptions(id, patch);
}

/** Freeze the moving set at grab time, including each selected frame's contents once. */
export function selectionDragOrigins(grabbed: string): Map<string, CanvasNodeState['position']> | undefined {
  const selection = selectedNodeIds.value;
  if (selection.size < 2 || !selection.has(grabbed)) return;
  const ids = new Set(selection);
  const origins = new Map<string, CanvasNodeState['position']>();
  for (const id of ids) {
    const node = nodes.value.get(id);
    if (!node) continue;
    origins.set(id, node.position);
    if (node.type === 'group' && Array.isArray(node.data.children)) {
      for (const child of node.data.children) if (typeof child === 'string') ids.add(child);
    }
  }
  return origins;
}

export function translateSelection(origins: Map<string, CanvasNodeState['position']>, dx: number, dy: number): void {
  const next = new Map(nodes.value);
  for (const [id, origin] of origins) {
    const node = next.get(id);
    if (node) next.set(id, { ...node, position: { x: origin.x + dx, y: origin.y + dy } });
  }
  nodes.value = next;
}

/** Put back what dragging `id` moved: the selection, or the card with its group's contents and stretched parent. */
export function undoDrag(id: string, before: Map<string, CanvasNodeState>, selection?: Iterable<string>): void {
  const { children, parentGroup } = before.get(id)?.data ?? {};
  const next = new Map(nodes.value);
  for (const moved of selection ?? [id, parentGroup, ...(Array.isArray(children) ? children : [])]) {
    const node = next.get(moved);
    const start = before.get(moved);
    if (node && start) next.set(moved, { ...node, position: start.position, size: start.size });
  }
  nodes.value = next;
}

function updateNodeWithOptions(
  id: string,
  patch: Partial<CanvasNodeState>,
  options: { skipGroupChildTranslation?: boolean } = {},
): void {
  const existing = nodes.value.get(id);
  if (!existing) return;
  const next = new Map(nodes.value);
  if (existing.type === 'group' && patch.position && options.skipGroupChildTranslation !== true) {
    const deltaX = patch.position.x - existing.position.x;
    const deltaY = patch.position.y - existing.position.y;
    if (deltaX !== 0 || deltaY !== 0) {
      const childIds = Array.isArray(existing.data.children)
        ? existing.data.children.filter((childId): childId is string => typeof childId === 'string')
        : [];
      for (const childId of childIds) {
        const child = next.get(childId);
        if (!child || child.type === 'group') continue;
        next.set(childId, {
          ...child,
          position: {
            x: child.position.x + deltaX,
            y: child.position.y + deltaY,
          },
        });
      }
    }
  }
  next.set(id, { ...existing, ...patch });
  nodes.value = next;
  const updatedAt = (next.get(id)?.data.appCheckpoint as { updatedAt?: unknown } | undefined)?.updatedAt;
  if (
    pendingExpandedNodeCloseId.value === id &&
    updatedAt !== undefined &&
    updatedAt !== pendingCloseInitialCheckpointAt
  ) {
    finishExpandedNodeClose(id);
  }
}

export function updateNodeData(id: string, dataPatch: Record<string, unknown>): void {
  const existing = nodes.value.get(id);
  if (!existing) return;
  updateNode(id, { data: { ...existing.data, ...dataPatch } });
}

export function removeNode(id: string): void {
  removeEdgesForNode(id);
  const next = new Map(nodes.value);
  next.delete(id);
  nodes.value = next;
  if (activeNodeId.value === id) activeNodeId.value = null;
  if (expandedNodeId.value === id) expandedNodeId.value = null;
  if (selectedNodeIds.value.has(id)) {
    const sel = new Set(selectedNodeIds.value);
    sel.delete(id);
    selectedNodeIds.value = sel;
  }
  if (contextPinnedNodeIds.value.has(id)) {
    const pins = new Set(contextPinnedNodeIds.value);
    pins.delete(id);
    contextPinnedNodeIds.value = pins;
    syncContextPinsToServer(new Set([id]), 'remove');
  }
}

// ── Edge CRUD ────────────────────────────────────────────────
export function addEdge(edge: CanvasEdge): void {
  const next = new Map(edges.value);
  next.set(edge.id, edge);
  edges.value = next;
}

export function removeEdge(id: string): void {
  const next = new Map(edges.value);
  next.delete(id);
  edges.value = next;
}

export function removeEdgesForNode(nodeId: string): void {
  let changed = false;
  const next = new Map(edges.value);
  for (const [id, edge] of next) {
    if (edge.from === nodeId || (edge.toBoardId === undefined && edge.to === nodeId)) {
      next.delete(id);
      changed = true;
    }
  }
  if (changed) edges.value = next;
}

export function addAnnotation(annotation: CanvasAnnotation): void {
  const next = new Map(annotations.value);
  next.set(annotation.id, annotation);
  annotations.value = next;
}

export function removeAnnotation(id: string): void {
  const next = new Map(annotations.value);
  if (!next.delete(id)) return;
  annotations.value = next;
}

export async function createAnnotationFromClient(input: {
  id?: string;
  type?: CanvasAnnotation['type'];
  points: CanvasAnnotation['points'];
  color: string;
  width: number;
  text?: string;
  label?: string;
}): Promise<{ ok: boolean }> {
  return requestOk('createAnnotationFromClient', '/api/canvas/annotation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export async function removeAnnotationFromClient(id: string): Promise<{ ok: boolean }> {
  const result = await requestOk('removeAnnotationFromClient', `/api/canvas/annotation/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (result.ok) removeAnnotation(id);
  return result;
}

export function resizeNode(id: string, size: { width: number; height: number }): void {
  const existing = nodes.value.get(id);
  if (!existing) return;
  updateNode(id, { size });
}

export function bringToFront(id: string, persist = true): void {
  const existing = nodes.value.get(id);
  if (!existing) return;
  const updates = [{ id, zIndex: maxZ++ }];
  // A group is a frame: it must never stack above its own children.
  if (existing.type === 'group' && Array.isArray(existing.data.children)) {
    for (const childId of existing.data.children) {
      if (typeof childId === 'string' && nodes.value.has(childId)) updates.push({ id: childId, zIndex: maxZ++ });
    }
  }
  batch(() => {
    for (const update of updates) updateNode(update.id, { zIndex: update.zIndex });
  });
  // Title-bar gestures commit stacking with geometry at pointer-up. A separate
  // drag-start write would broadcast an old layout over the in-progress move.
  if (persist) void pushCanvasUpdate(updates, { recordHistory: false });
  activeNodeId.value = id;
}

export function toggleCollapsed(id: string): void {
  const existing = nodes.value.get(id);
  if (!existing) return;
  updateNode(id, { collapsed: !existing.collapsed });
  // Collapse is board state (a collapsed group hides its children for every
  // viewer and survives reload), not a per-tab preference.
  if (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-single-board')) {
    void pushCanvasUpdate([{ id, collapsed: !existing.collapsed }]);
    return;
  }
  persistLayout();
}

// ── Viewport ──────────────────────────────────────────────────
export function setViewport(v: Partial<ViewportState>): void {
  viewport.value = { ...viewport.value, ...v };
}

export function replaceViewport(next: ViewportState): void {
  viewport.value = next;
}

export function commitViewport(next: ViewportState, options: { recordHistory?: boolean } = {}): void {
  viewport.value = next;
  if (!keepsOwnCamera()) persistLayout(options);
  void updateViewportFromClient(next, options);
}

/** Cards whose geometry the pointer owns while a drag is held. */
function heldNodeIds(): Set<string> {
  const grabbed = grabbingNodeId.value ? nodes.value.get(grabbingNodeId.value) : undefined;
  // A multi-selection drag moves every selected card (and selected frames' contents)
  // with the pointer. Hold that whole set, or a layout landing mid-drag splits it.
  const heldIds = new Set(grabbed ? (selectionDragOrigins(grabbed.id)?.keys() ?? [grabbed.id]) : []);
  if (grabbed?.type === 'group' && Array.isArray(grabbed.data.children)) {
    for (const id of grabbed.data.children) heldIds.add(id);
  }
  const parent = typeof grabbed?.data.parentGroup === 'string' ? nodes.value.get(grabbed.data.parentGroup) : undefined;
  if (parent && parent.data.frameMode !== 'manual') heldIds.add(parent.id);
  return heldIds;
}

/** Apply server card frames, keeping the ones a held drag owns, as a full layout does. */
export function applyServerNodeGeometry(frames: CanvasNodeGeometry[]): void {
  const heldIds = heldNodeIds();
  const nextNodes = new Map(nodes.value);
  for (const frame of frames) {
    const current = nextNodes.get(frame.id);
    if (!current) continue;
    if (heldIds.has(frame.id)) {
      nextNodes.set(frame.id, { ...current, collapsed: frame.collapsed, geometryRevision: frame.geometryRevision });
    } else {
      nextNodes.set(frame.id, { ...current, ...frame });
      maxZ = Math.max(maxZ, frame.zIndex + 1);
    }
  }
  nodes.value = nextNodes;
}

export function applyServerCanvasLayout(
  layout: Pick<CanvasLayout, 'nodes' | 'edges'> & { viewport?: ViewportState; annotations?: CanvasAnnotation[] },
  options: { applyViewport?: boolean } = {},
): void {
  const nextNodes = new Map<string, CanvasNodeState>();
  const heldIds = heldNodeIds();
  let nextMaxZ = 1;
  for (const node of layout.nodes) {
    const current = nodes.value.get(node.id);
    // A poll captured before an acknowledged edit may arrive afterwards.
    // Accept its geometry, but not older content or attribution. The initial
    // layout belongs to a newly opened board, where IDs/revisions may repeat.
    nextNodes.set(
      node.id,
      options.applyViewport !== true && current && (current.contentRevision ?? 0) > (node.contentRevision ?? 0)
        ? { ...node, data: current.data, contentRevision: current.contentRevision, lastEditedBy: current.lastEditedBy }
        : node,
    );
    // Polls and SSE can carry the pre-drag geometry while the pointer is held.
    // Keep the grabbed card, translated children and growing fit frame in place,
    // but still accept content, other cards and removals from the server.
    if (options.applyViewport !== true && current && heldIds.has(node.id)) {
      nextNodes.set(node.id, {
        ...nextNodes.get(node.id)!,
        position: current.position,
        size: current.size,
        zIndex: current.zIndex,
      });
    }
    nextMaxZ = Math.max(nextMaxZ, nextNodes.get(node.id)!.zIndex + 1);
  }

  const edgeSource = layout.edges.filter(
    (edge) => nextNodes.has(edge.from) && (edge.toBoardId !== undefined || nextNodes.has(edge.to)),
  );
  const nextEdges = new Map<string, CanvasEdge>();
  for (const edge of edgeSource) {
    nextEdges.set(edge.id, edge);
  }
  const nextAnnotations = new Map<string, CanvasAnnotation>();
  for (const annotation of layout.annotations ?? []) {
    nextAnnotations.set(annotation.id, annotation);
  }

  const nextActiveNodeId = activeNodeId.value !== null && nextNodes.has(activeNodeId.value) ? activeNodeId.value : null;
  const nextExpandedNodeId =
    expandedNodeId.value !== null && nextNodes.has(expandedNodeId.value) ? expandedNodeId.value : null;
  const nextSelectedNodeIds = filterNodeIdSet(selectedNodeIds.value, nextNodes);
  const nextContextPinnedNodeIds = filterNodeIdSet(contextPinnedNodeIds.value, nextNodes);

  batch(() => {
    if (options.applyViewport === true && layout.viewport) {
      viewport.value = layout.viewport;
    }
    maxZ = nextMaxZ;
    nodes.value = nextNodes;
    edges.value = nextEdges;
    annotations.value = nextAnnotations;
    activeNodeId.value = nextActiveNodeId;
    expandedNodeId.value = nextExpandedNodeId;
    if (!sameSetValues(selectedNodeIds.value, nextSelectedNodeIds)) {
      selectedNodeIds.value = nextSelectedNodeIds;
    }
    if (!sameSetValues(contextPinnedNodeIds.value, nextContextPinnedNodeIds)) {
      contextPinnedNodeIds.value = nextContextPinnedNodeIds;
    }
  });
}

// ── Animated viewport transitions ────────────────────────────
let animationId: number | null = null;
/** Counts camera moves, so a delayed save can tell that a newer move replaced its camera. */
export let cameraEpoch = 0;

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/**
 * Smoothly animate the viewport to a target state.
 * Cancels any in-flight animation. Direct manipulation (pan/zoom gestures)
 * should use setViewport() instead for instant response.
 */
/**
 * Zoom by a factor about the CENTRE of the viewport.
 *
 * The toolbar's +/- used to change `scale` alone and keep `x`/`y`, which anchors
 * the zoom at the world origin — so zooming in visibly slid the board up-left and
 * zooming out pushed it down-right, instead of magnifying what you were looking
 * at. Same correction the pointer-anchored wheel zoom applies, with the viewport
 * centre as the anchor.
 */
export function zoomByFactor(factor: number, duration = 150): void {
  const v = viewport.value;
  const scale = Math.min(4, Math.max(0.1, v.scale * factor));
  if (scale === v.scale) return;
  const ratio = scale / v.scale;
  const { x: cx, y: cy } = canvasAreaCenter();
  animateViewport({ x: cx - ratio * (cx - v.x), y: cy - ratio * (cy - v.y), scale }, duration);
}

export function animateViewport(
  target: ViewportState,
  duration = 300,
  options: { recordHistory?: boolean } = {},
): void {
  const from = { ...viewport.value };
  // The Box camera belongs to this tab. Remember the chosen destination even
  // if navigation interrupts the animation; shared cameras commit on completion.
  const localCamera = keepsOwnCamera();
  if (localCamera) void updateViewportFromClient(target, options);
  animateCameraPath(
    (t) => {
      const e = easeOutCubic(t);
      return {
        x: from.x + (target.x - from.x) * e,
        y: from.y + (target.y - from.y) * e,
        scale: from.scale + (target.scale - from.scale) * e,
      };
    },
    duration,
    () => (localCamera ? replaceViewport(target) : commitViewport(target, options)),
  );
}

/**
 * Drive the camera along `frameAt(t)`, t in [0, 1], over `duration` ms — the
 * tour/camera-move path. Shares animateViewport's slot, so a pan gesture or a
 * capture frame (cancelViewportAnimation) interrupts it. Duration 0 jumps.
 */
export function animateCameraPath(
  frameAt: (t: number) => ViewportState,
  duration: number,
  onDone?: (end: ViewportState) => void,
): void {
  cancelViewportAnimation();
  const start = performance.now();
  const tick = (now: number) => {
    const t = duration <= 0 ? 1 : Math.min(1, (now - start) / duration);
    viewport.value = frameAt(t);
    if (t < 1) {
      animationId = requestAnimationFrame(tick);
    } else {
      animationId = null;
      onDone?.(viewport.value);
    }
  };
  if (duration <= 0) tick(start);
  else animationId = requestAnimationFrame(tick);
}

/** Every camera move starts here: cancel any in-flight animation and outdate a pending wheel save. */
export function cancelViewportAnimation(): void {
  cameraEpoch += 1;
  if (animationId !== null) {
    cancelAnimationFrame(animationId);
    animationId = null;
  }
}

/** Share the camera slot so newer navigation and direct gestures cancel queued fits. */
function afterGroupView(action: () => void): void {
  cancelViewportAnimation();
  const epoch = canvasInteractionEpoch.value;
  const path = groupPath.value;
  animationId = requestAnimationFrame(() => {
    animationId = null;
    if (epoch === canvasInteractionEpoch.value && path === groupPath.value) action();
  });
}

// ── Persistence ───────────────────────────────────────────────
const STORAGE_KEY = 'pmx-canvas-layout';

export function persistLayout(
  options: {
    recordHistory?: boolean;
    raisedNodeId?: string;
    movedIds?: Iterable<string>;
    resizedNodeId?: string;
    expectedBoardRevision?: number;
  } = {},
): void {
  try {
    const allNodes = Array.from(nodes.value.values());
    const roam = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-single-board');
    const sharedGeometry = isBoxWorkbench() || roam;
    const raised = options.raisedNodeId ? nodes.value.get(options.raisedNodeId) : undefined;
    // Neither a camera move nor releasing a deleted card may replay the whole board.
    if (roam && !raised && !options.resizedNodeId && !options.movedIds) return;
    const raisedChildren = raised?.type === 'group' && Array.isArray(raised.data.children) ? raised.data.children : [];
    // A queued drag must not send the old geometry of other cards, including a
    // card this tab just deleted. A group translates its children; a fit parent can grow.
    const movedIds =
      options.movedIds ?? (raised && raised.type !== 'group' && !raised.data.parentGroup ? [raised.id] : undefined);
    const affected = movedIds
      ? Array.from(movedIds, (id) => nodes.value.get(id)).filter((n) => n !== undefined)
      : raised && sharedGeometry
        ? allNodes.filter((n) => n === raised || raisedChildren.includes(n.id) || n.id === raised.data.parentGroup)
        : allNodes;
    const nodeUpdates = affected.map((n) => ({
      id: n.id,
      position: n.position,
      ...(!options.movedIds && { size: n.size, collapsed: n.collapsed }),
      ...(n.id === raised?.id || raisedChildren.includes(n.id) ? { zIndex: n.zIndex } : {}),
    }));
    const layout = {
      viewport: viewport.value,
      nodes: allNodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        size: n.size,
        collapsed: n.collapsed,
        pinned: n.pinned,
      })),
      edges: Array.from(edges.value.values()).map((e) => ({
        id: e.id,
        from: e.from,
        to: e.to,
        ...(e.toBoardId !== undefined ? { toBoardId: e.toBoardId } : {}),
        type: e.type,
        label: e.label,
        style: e.style,
        animated: e.animated,
      })),
      contextPinnedNodeIds: Array.from(contextPinnedNodeIds.value),
    };
    // Opaque MCP App frames have no localStorage; the daemon persists layout.
    if (!visitBoard && !isBoxWorkbench() && !isHostedWorkbench())
      localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    if (sharedGeometry && options.resizedNodeId) {
      const node = nodes.value.get(options.resizedNodeId);
      if (node) void pushCanvasUpdate([{ id: node.id, size: node.size }], options);
      return;
    }
    void pushCanvasUpdate(nodeUpdates, { ...options, fullLayout: isBoxWorkbench() && !raised });
  } catch (error) {
    logCanvasStoreError('persistLayout', error);
  }
}

export function restoreLayout(): Map<string, Partial<CanvasNodeState>> | null {
  if (isBoxWorkbench() || visitBoard) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const layout = JSON.parse(raw) as {
      viewport?: ViewportState;
      nodes?: Array<{
        id?: string;
        position?: CanvasNodeState['position'];
        size?: CanvasNodeState['size'];
        collapsed?: boolean;
        pinned?: boolean;
      }>;
    };
    const savedNodes = Array.isArray(layout.nodes) ? layout.nodes : [];
    if (savedNodes.length === 0) return null;

    const overrides = new Map<string, Partial<CanvasNodeState>>();
    for (const node of savedNodes) {
      if (typeof node.id !== 'string' || node.id.length === 0) continue;
      overrides.set(node.id, {
        ...(node.position ? { position: node.position } : {}),
        ...(node.size ? { size: node.size } : {}),
        ...(node.collapsed !== undefined ? { collapsed: node.collapsed } : {}),
        ...(node.pinned !== undefined ? { pinned: node.pinned } : {}),
      });
    }

    return overrides.size > 0 ? overrides : null;
  } catch (error) {
    logCanvasStoreError('restoreLayout', error);
    return null;
  }
}

// ── Fit all ───────────────────────────────────────────────────
function fitCamera(containerW: number, containerH: number): ViewportState | null {
  const all = Array.from(groupViewNodes.value.values());
  const group = nodes.value.get(groupPath.value.at(-1)?.id ?? '');
  if (!all.length && group) all.push(group);
  if (all.length === 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of all) {
    minX = Math.min(minX, n.position.x);
    minY = Math.min(minY, n.position.y);
    maxX = Math.max(maxX, n.position.x + n.size.width);
    maxY = Math.max(maxY, n.position.y + n.size.height);
  }
  if (groupPath.value.length) {
    minX -= 24;
    minY -= 40;
    maxX += 24;
    maxY += 24;
  }

  // Screen-space fit (architecture rule 9): the margins that must clear the
  // floating chrome are SCREEN constants. The old world-space PAD shrank with
  // the fit zoom, parking fitted nodes under the command bar and minimap
  // (0.5.0 Amp report, finding A).
  const insets = canvasFitInsets();
  const usableW = Math.max(80, containerW - insets.left - insets.right);
  const usableH = Math.max(80, containerH - insets.top - insets.bottom);
  const worldW = Math.max(1, maxX - minX);
  const worldH = Math.max(1, maxY - minY);
  const scale = Math.min(1, Math.min(usableW / worldW, usableH / worldH));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    x: insets.left + usableW / 2 - cx * scale,
    y: insets.top + usableH / 2 - cy * scale,
    scale,
  };
}

export function fitAll(containerW: number, containerH: number): void {
  const camera = fitCamera(containerW, containerH);
  if (camera) animateViewport(camera, 300, { recordHistory: groupPath.value.length === 0 });
}

/** Below this, a fitted board is too small to read on a phone. */
const READABLE_FIT = 0.35;

/**
 * A phone or tablet opens a board framed for its own screen, not for the desktop
 * that saved it: the whole board while that stays readable, else its first card.
 */
export function frameForTouch(): void {
  const area = canvasArea();
  const fitted = fitCamera(area.width, area.height);
  if (!fitted) return;
  const [first] = [...groupViewNodes.value.values()].sort(
    (a, b) => a.position.y - b.position.y || a.position.x - b.position.x,
  );
  if (fitted.scale >= READABLE_FIT || !first) {
    replaceViewport(fitted);
    return;
  }
  const insets = canvasFitInsets();
  const scale = Math.min(1, Math.max(0.5, (area.width - insets.left - insets.right) / first.size.width));
  replaceViewport({
    x: insets.left - first.position.x * scale,
    y: insets.top - first.position.y * scale,
    scale,
  });
}

// ── Focus node ────────────────────────────────────────────────
export function focusNode(id: string, options: { recordHistory?: boolean; persistStacking?: boolean } = {}): void {
  const node = nodes.value.get(id);
  if (!node) return;
  cancelViewportAnimation();
  const previousPath = groupPath.value;
  if (groupContents.value && !groupContents.value.has(id)) leaveGroup(0);
  // Reveal collapsed targets through view state, without changing authored collapse flags.
  const ancestors: string[] = [];
  let parent = node.data.parentGroup;
  while (typeof parent === 'string' && !ancestors.includes(parent)) {
    ancestors.push(parent);
    parent = nodes.value.get(parent)?.data.parentGroup;
  }
  for (const ancestor of ancestors.reverse()) {
    if (nodes.value.get(ancestor)?.collapsed && !groupPath.value.some((visit) => visit.id === ancestor))
      openGroup(ancestor, false);
  }
  bringToFront(id, options.persistStacking !== false);
  if (groupPath.value.length || previousPath !== groupPath.value) afterGroupView(() => focusNodeCamera(node, options));
  else focusNodeCamera(node, options);
}

function focusNodeCamera(node: CanvasNodeState, options: { recordHistory?: boolean }): void {
  const v = viewport.value;
  // Same screen-space frame as fitAll: viewport x/y are CONTAINER-relative
  // (screen = world*scale + viewport inside the canvas region), so the centre
  // is built from the region's dimensions + chrome insets — the old
  // window-coordinate canvasAreaCenter() over-shifted focus by the region
  // origin, and centring without insets parked tall nodes (the 960×600
  // mcp-app open) under the command bar (0.5.1 Amp finding C).
  const area = canvasArea();
  const insets = canvasFitInsets();
  const usableW = Math.max(80, area.width - insets.left - insets.right);
  const usableH = Math.max(80, area.height - insets.top - insets.bottom);
  // Shrink (never grow) so the whole node — resize corner included — fits the
  // usable rect clear of the floating chrome.
  const scale = Math.min(v.scale, usableW / node.size.width, usableH / node.size.height);
  const cx = node.position.x + node.size.width / 2;
  const cy = node.position.y + node.size.height / 2;
  animateViewport(
    {
      x: insets.left + usableW / 2 - cx * scale,
      y: insets.top + usableH / 2 - cy * scale,
      scale,
    },
    300,
    options,
  );
}

// ── Cycle focus ───────────────────────────────────────────────
export function cycleActiveNode(direction: 1 | -1 = 1): void {
  const all = Array.from(nodes.value.keys()).filter((id) => !groupContents.value || groupContents.value.has(id));
  if (all.length === 0) return;
  const currentIdx = activeNodeId.value ? all.indexOf(activeNodeId.value) : -1;
  const nextIdx = (currentIdx + direction + all.length) % all.length;
  const nextId = all[nextIdx];
  focusNode(nextId);
}

// ── Graph walking (arrow keys) ───────────────────────────────
export function walkGraph(direction: 'up' | 'down' | 'left' | 'right'): void {
  const current = activeNodeId.value;
  if (!current) return;
  const currentNode = nodes.value.get(current);
  if (!currentNode) return;

  // Find all connected node IDs
  const neighborIds = getNeighborNodeIds(current, edges.value);
  if (neighborIds.size === 0) return;

  // Center of current node
  const cx = currentNode.position.x + currentNode.size.width / 2;
  const cy = currentNode.position.y + currentNode.size.height / 2;

  // Score each neighbor by directional alignment
  let bestId: string | null = null;
  let bestScore = -Infinity;

  for (const nid of neighborIds) {
    const n = nodes.value.get(nid);
    if (!n) continue;
    const nx = n.position.x + n.size.width / 2;
    const ny = n.position.y + n.size.height / 2;
    const dx = nx - cx;
    const dy = ny - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 1) continue;

    // Dot product with direction vector, normalized by distance
    let dot: number;
    switch (direction) {
      case 'up':
        dot = -dy;
        break;
      case 'down':
        dot = dy;
        break;
      case 'left':
        dot = -dx;
        break;
      case 'right':
        dot = dx;
        break;
    }

    // Only consider nodes that are at least somewhat in the right direction
    if (dot <= 0) continue;

    // Score: favor alignment (dot/dist) with distance penalty
    const score = dot / dist - dist * 0.001;
    if (score > bestScore) {
      bestScore = score;
      bestId = nid;
    }
  }

  if (bestId) focusNode(bestId);
}

// ── Expand / Collapse (focus mode) ────────────────────────────
// Uses a fixed overlay (not world-space resize) so the original node
// position/size is preserved when the user collapses back.
export function expandNode(id: string, intent: 'read' | 'edit' = 'read'): void {
  const node = nodes.value.get(id);
  if (!node) return;
  if (expandedCloseTimer !== null) {
    clearTimeout(expandedCloseTimer);
    expandedCloseTimer = null;
  }
  pendingExpandedNodeCloseId.value = null;
  pendingCloseInitialCheckpointAt = undefined;
  // The only card is already in front. Its create response can beat the layout revision.
  if (nodes.value.size === 1) activeNodeId.value = id;
  else bringToFront(id);
  pendingEditorFocusId.value = intent === 'edit' ? id : null;
  expandedNodeId.value = id;
}

function finishExpandedNodeClose(nodeId: string): void {
  if (expandedCloseTimer !== null) {
    clearTimeout(expandedCloseTimer);
    expandedCloseTimer = null;
  }
  if (expandedNodeId.value === nodeId) expandedNodeId.value = null;
  if (pendingExpandedNodeCloseId.value === nodeId) pendingExpandedNodeCloseId.value = null;
  pendingCloseInitialCheckpointAt = undefined;
}

export function collapseExpandedNode(): void {
  const nodeId = expandedNodeId.value;
  const node = nodeId ? nodes.value.get(nodeId) : undefined;
  if (nodeId && node && isExcalidrawNode(node)) {
    const closingNodeId = nodeId;
    const startedAt = Date.now();
    pendingExpandedNodeCloseId.value = closingNodeId;
    pendingCloseInitialCheckpointAt = (node.data.appCheckpoint as { updatedAt?: unknown } | undefined)?.updatedAt;
    if (expandedCloseTimer !== null) clearTimeout(expandedCloseTimer);
    const pollForSave = () => {
      const latestNode = nodes.value.get(closingNodeId);
      const latestCheckpointAt = (latestNode?.data.appCheckpoint as { updatedAt?: unknown } | undefined)?.updatedAt;
      if (latestCheckpointAt !== undefined && latestCheckpointAt !== pendingCloseInitialCheckpointAt) {
        finishExpandedNodeClose(closingNodeId);
        return;
      }
      if (Date.now() - startedAt >= EXCALIDRAW_CLOSE_MAX_WAIT_MS) {
        finishExpandedNodeClose(closingNodeId);
        return;
      }
      expandedCloseTimer = setTimeout(pollForSave, EXCALIDRAW_CLOSE_POLL_MS);
    };
    expandedCloseTimer = setTimeout(pollForSave, EXCALIDRAW_CLOSE_POLL_MS);
    return;
  }
  if (expandedCloseTimer !== null) {
    clearTimeout(expandedCloseTimer);
    expandedCloseTimer = null;
  }
  pendingExpandedNodeCloseId.value = null;
  pendingCloseInitialCheckpointAt = undefined;
  expandedNodeId.value = null;
}

// ── Auto-arrange ──────────────────────────────────────────────
export async function autoArrange(mode: 'grid' | 'graph'): Promise<void> {
  if (isReadOnlyBoard() || !nodes.value.size) return;
  const epoch = canvasInteractionEpoch.value;
  const revision = boxLayoutRevision();
  const plan = () => {
    const all = Array.from(nodes.value.values());
    const { nodePositions, groupBounds } = computeAutoArrange(all, Array.from(edges.value.values()), mode);
    return all.flatMap((node) => {
      const bounds = groupBounds.get(node.id);
      const position = bounds ?? nodePositions.get(node.id);
      if (!position) return [];
      const { x, y } = position;
      const resized = bounds && (bounds.width !== node.size.width || bounds.height !== node.size.height);
      if (!resized && x === node.position.x && y === node.position.y) return [];
      return [
        { id: node.id, position: { x, y }, ...(resized && { size: { width: bounds.width, height: bounds.height } }) },
      ];
    });
  };
  const updates = plan();
  if (!updates.length) {
    showToast('context', 'Already arranged', 'No layout changes needed.');
    return;
  }
  const groups = updates.filter(({ id }) => nodes.value.get(id)?.type === 'group').length;
  const cards = updates.length - groups;
  const answer = await askText('Arrange entire board?', null, {
    description: `This will change the layout of ${cards} card${cards === 1 ? '' : 's'} and ${groups} group${groups === 1 ? '' : 's'} for everyone. You can undo it in one step.`,
    confirm: 'Arrange',
  });
  if (answer === null || epoch !== canvasInteractionEpoch.value || isReadOnlyBoard()) return;
  if (revision !== boxLayoutRevision() || JSON.stringify(plan()) !== JSON.stringify(updates)) {
    showToast('context', 'Board changed', 'Choose Arrange again to review the new layout.');
    return;
  }
  await pushCanvasUpdate(updates, { arrange: true, expectedBoardRevision: revision, fullLayout: true });
}
