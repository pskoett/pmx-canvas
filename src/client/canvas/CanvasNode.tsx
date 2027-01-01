import { activeBoard, boardList } from '../state/boards-store';
import { boardFocus } from '../state/box-agents';
import { cardQualification, effectiveLifecycleFilter as lifecycleFilter } from '../state/knowledge-store';
import { knowledgeLifecycleEnabled } from '../state/workspace-settings';
import { relationHighlight } from '../state/relation-store';
import { LifecycleFooter } from './LifecycleChrome';
import { BarHint } from './BarHint';
import { IdeaActions } from './IdeaVoting';
import { isIdeaCard } from '../../shared/canvas-node-kind.js';
import { nodeIconKey } from '../nodes/attachments';
import { openBoardMove } from './BoardMoveDialog';
import { CrossBoardReferences } from './CrossBoardReferences';
import { BoardPinButton } from './BoardPinButton';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { mutatingNodeIds, sessionChromeActive } from '../state/presence-store';
import { attentionPulseNodeIds } from '../state/attention-store';
import { type ChipFold, headerChip, isAgentPin, NearPinMark, NodeContextMark, NodeTypeIcon } from './NodeContextMark';
import { activityLensNodeIds, sessionEditedIds } from '../state/session-store';
import {
  activeNodeId,
  activeNeighborNodeIds,
  addContextPins,
  bringToFront,
  contextPinnedNodeIds,
  dragDropTarget,
  draggingEdge,
  endDropTracking,
  expandNode,
  nodes,
  persistLayout,
  removeNode,
  resizeNode,
  searchHighlightIds,
  selectedNodeIds,
  selectionDragOrigins,
  suppressDropForDrag,
  toggleCollapsed,
  toggleContextPin,
  toggleSelected,
  trackDragMembership,
  translateSelection,
  undoDrag,
  updateNode,
  updateNodeData,
  viewport,
  canvasTool,
  groupContents,
  openGroup,
} from '../state/canvas-store';
import {
  addToGroupFromClient,
  removeNodeFromClient,
  setGroupChildrenFromClient,
  ungroupFromClient,
  updateNodeFromClient,
} from '../state/intent-bridge';
import { reportHumanGrab, takeOverNode, yieldedNodes } from '../state/human-store';
import { hoveredNodeId, noteNearAtGrab, settleNearAfterDrop } from '../state/near-pin-store';
import { AxStepControls } from '../nodes/AxStepControls';
import { getNodeIcon, IconChevronRight, IconClose, IconMore, IconExpand, IconPin } from '../icons';
import { EXPANDABLE_TYPES, TYPE_LABELS } from '../types';
import type { CanvasNodeState } from '../types';
import { computeAutoFitHeight, shouldAutoFitNode } from './auto-fit';
import { activeGuides, buildSnapCache, clearSnapCache, snapToGuides } from './snap-guides';
import { useNodeDrag } from './use-node-drag';
import { useNodeResize } from './use-node-resize';
import { boxLayoutRevision, isReadOnlyBoard } from '../state/workbench-transport';

const ARROW_DIRS: Record<string, { dx: number; dy: number }> = {
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
};

/** The closest node whose centre lies in `dir` from `from` (a 90° cone, weighted toward the axis). */
export function nearestNodeInDirection(
  from: CanvasNodeState,
  dir: { dx: number; dy: number },
  candidates: Iterable<CanvasNodeState>,
): CanvasNodeState | null {
  const fx = from.position.x + from.size.width / 2;
  const fy = from.position.y + from.size.height / 2;
  let best: CanvasNodeState | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const node of candidates) {
    if (node.id === from.id) continue;
    const dx = node.position.x + node.size.width / 2 - fx;
    const dy = node.position.y + node.size.height / 2 - fy;
    const along = dx * dir.dx + dy * dir.dy;
    if (along <= 0) continue;
    const across = Math.abs(dx * dir.dy) + Math.abs(dy * dir.dx);
    if (across > along) continue; // outside the 90° cone
    const score = along + across * 2;
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  }
  return best;
}

/** A header title keeps at least this much room, or all of it when shorter (HeaderMarks.dc.html). */
const TITLE_MIN_WIDTH = 140;

/**
 * Whether the header's one state chip shows its word, only its glyph, or folds
 * into the type icon's hint, so the title keeps TITLE_MIN_WIDTH (scaled with
 * the chrome). Measured after each render, one step at a time; a different
 * title, chip, width or zoom starts from the word again. Amber never folds.
 */
function useHeaderFold(
  titleRef: { current: HTMLSpanElement | null },
  chip: { amber: boolean; folded: string } | null,
  title: string,
  width: number,
  scale: number,
): ChipFold {
  const [fold, setFold] = useState<ChipFold>('word');
  const key = `${title}\0${chip ? (chip.amber ? 'amber' : chip.folded) : ''}\0${width}\0${scale.toFixed(3)}`;
  const keyRef = useRef(key);
  useLayoutEffect(() => {
    if (keyRef.current !== key) {
      keyRef.current = key;
      if (fold !== 'word') {
        setFold('word');
        return;
      }
    }
    const el = titleRef.current;
    if (!el || !chip || chip.amber || fold === 'hidden') return;
    const room = Math.min(el.scrollWidth, TITLE_MIN_WIDTH * scale);
    if (el.clientWidth + 0.5 < room) setFold(fold === 'word' ? 'glyph' : 'hidden');
    // Measures only when what fits can change: a moved card keeps its key, so a
    // drag frame does not force a layout read.
  }, [key, fold]);
  return chip ? fold : 'word';
}

interface CanvasNodeProps {
  node: CanvasNodeState;
  children: preact.ComponentChildren;
  onContextMenu?: (e: MouseEvent, nodeId: string) => void;
}

export function CanvasNode({ node, children, onContextMenu }: CanvasNodeProps) {
  const isActive = activeNodeId.value === node.id;
  const isSelected = selectedNodeIds.value.has(node.id);
  const isContextPinned = contextPinnedNodeIds.value.has(node.id);
  const titleRef = useRef<HTMLSpanElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const portalTarget =
    node.type === 'board' && typeof node.data.boardId === 'string'
      ? (boardList.value.find((board) => board.id === node.data.boardId) ?? null)
      : null;
  const isAttentionPulse = attentionPulseNodeIds.value.has(node.id);
  const isNeighbor = !isActive && activeNeighborNodeIds.value.has(node.id);
  const searchSet = searchHighlightIds.value;
  const isSearchMatch = searchSet !== null && searchSet.has(node.id);
  const isSearchDimmed = searchSet !== null && !searchSet.has(node.id);
  const [renaming, setRenaming] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);

  // ── Drag (with snap alignment + group membership feedback) ──
  const selectionOrigins = useRef<ReturnType<typeof selectionDragOrigins>>();
  const handleMove = useCallback(
    (id: string, x: number, y: number) => {
      const origins = selectionOrigins.current;
      const anchor = origins?.get(id);
      if (origins && anchor) {
        translateSelection(origins, x - anchor.x, y - anchor.y);
        return;
      }
      const snap = snapToGuides(x, y, node.size.width, node.size.height);
      const current = nodes.value.get(id);
      if (current?.position.x === snap.x && current.position.y === snap.y) {
        activeGuides.value = snap.guides.length > 0 ? snap.guides : null;
        return;
      }
      updateNode(id, { position: { x: snap.x, y: snap.y } });
      activeGuides.value = snap.guides.length > 0 ? snap.guides : null;
      // Groups v2: the release pill + live auto-grow of a fit-mode parent.
      trackDragMembership(id);
    },
    [node.size.width, node.size.height],
  );

  // Esc while dragging keeps the node out of (or in) the group it hovers.
  const escListener = useRef<((e: KeyboardEvent) => void) | null>(null);
  const gestureRevision = useRef<number>();
  const nodesAtGrab = useRef(nodes.value);

  const handleDragEnd = useCallback(
    (cancelled: boolean) => {
      if (cancelled) {
        undoDrag(node.id, nodesAtGrab.current, selectionOrigins.current?.keys());
        endDropTracking();
      }
      clearSnapCache();
      activeGuides.value = null;
      reportHumanGrab(null);
      settleNearAfterDrop(node.id);
      if (escListener.current) {
        document.removeEventListener('keydown', escListener.current);
        escListener.current = null;
      }
      persistLayout({
        raisedNodeId: node.id,
        movedIds: selectionOrigins.current?.keys(),
        expectedBoardRevision: gestureRevision.current,
      });
      selectionOrigins.current = undefined;
      // Membership changes ONLY here, and only while the pill was showing.
      const target = dragDropTarget.value;
      endDropTracking();
      if (!target || target.nodeId !== node.id) return;
      if (target.mode === 'add') {
        void addToGroupFromClient(target.groupId, [node.id]);
      } else {
        const group = nodes.value.get(target.groupId);
        const remaining = Array.isArray(group?.data.children)
          ? group.data.children.filter((id): id is string => typeof id === 'string' && id !== node.id)
          : [];
        void setGroupChildrenFromClient(target.groupId, remaining);
      }
    },
    [node.id],
  );

  const startDrag = useNodeDrag({
    nodeId: node.id,
    viewport,
    onMove: handleMove,
    onDragEnd: handleDragEnd,
    onClick: () => {
      selectedNodeIds.value = new Set([node.id]);
    },
  });

  // ── Resize ────────────────────────────────────────────
  const handleResize = useCallback((id: string, width: number, height: number) => {
    const current = nodes.value.get(id);
    if (current?.size.width === width && current.size.height === height) return;
    updateNode(id, { size: { width, height } });
  }, []);

  const handleResizeEnd = useCallback(() => {
    // A manual resize is explicit user intent — stop auto/content-fit from
    // overriding it (see isAutoSizeExempt in auto-fit.ts). Persist the flag to the
    // server (mirrors the rename path below) so it survives layout reconciles,
    // undo/redo, and snapshots — a client-only flag is wiped by the next
    // canvas-layout-update broadcast. persistLayout() persists the new size.
    updateNodeData(node.id, { userResized: true });
    void updateNodeFromClient(node.id, { data: { userResized: true } });
    persistLayout({ resizedNodeId: node.id, expectedBoardRevision: gestureRevision.current });
  }, [node.id]);

  const startResize = useNodeResize({
    nodeId: node.id,
    viewport,
    onResize: handleResize,
    onResizeEnd: handleResizeEnd,
  });

  // ── Title bar interactions ────────────────────────────
  // Connect tool (item 15): a drag from anywhere on the node draws an edge.
  const startEdgeDrag = useCallback(
    (e: PointerEvent) => {
      e.stopPropagation();
      e.preventDefault();
      draggingEdge.value = {
        fromId: node.id,
        fromX: node.position.x + node.size.width / 2,
        fromY: node.position.y + node.size.height / 2,
        cursorX: node.position.x + node.size.width / 2,
        cursorY: node.position.y + node.size.height / 2,
        targetId: null,
      };
    },
    [node.id, node.position.x, node.position.y, node.size.width, node.size.height],
  );

  const handleTitlePointerDown = useCallback(
    (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (renaming || isReadOnlyBoard()) return;
      // Title controls act on the node without selecting or dragging it.
      if (e.target instanceof Element && e.target.closest('button, input')) {
        e.stopPropagation();
        return;
      }
      if (canvasTool.value === 'connect') {
        startEdgeDrag(e);
        return;
      }
      // Shift+click on the title bar / group edge row toggles the
      // multi-selection exactly like the body does — for a group frame the
      // edge row is the only clickable part, so this is how a frame gets
      // into a selection (fence, group, delete) at all.
      if (e.shiftKey) {
        e.stopPropagation();
        toggleSelected(node.id);
        return;
      }
      bringToFront(node.id, false);
      // User wins (phase 8): hold the node for the drag; an agent mid-edit yields.
      reportHumanGrab(node.id);
      noteNearAtGrab(node.id);
      takeOverNode(node.id, typeof node.data.title === 'string' && node.data.title ? node.data.title : node.type);
      selectionOrigins.current = selectionDragOrigins(node.id);
      if (!selectionOrigins.current) {
        buildSnapCache(
          node.id,
          [...nodes.value.values()].filter(
            (candidate) => !groupContents.value || groupContents.value.has(candidate.id),
          ),
        );
      }
      if (!selectionOrigins.current && node.type !== 'group') {
        const onKey = (ev: KeyboardEvent) => {
          if (ev.key === 'Escape') suppressDropForDrag();
        };
        escListener.current = onKey;
        document.addEventListener('keydown', onKey);
      }
      gestureRevision.current = boxLayoutRevision();
      nodesAtGrab.current = nodes.value;
      startDrag(e, node.position.x, node.position.y);
    },
    [node.id, node.type, node.data.title, node.position.x, node.position.y, startDrag, renaming, startEdgeDrag],
  );

  const handlePointerDown = useCallback(
    (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (isReadOnlyBoard()) {
        if (e.shiftKey) toggleSelected(node.id);
        else selectedNodeIds.value = new Set([node.id]);
        return;
      }
      if (canvasTool.value === 'connect') {
        startEdgeDrag(e);
        return;
      }
      if (e.shiftKey) {
        toggleSelected(node.id);
        return;
      }
      bringToFront(node.id);
    },
    [node.id, startEdgeDrag],
  );

  const handleDblClick = useCallback(
    (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('button, input, textarea, select, a, video, canvas, [contenteditable="true"]')) return;
      if (onContextMenu) onContextMenu(e, node.id);
    },
    [onContextMenu, node.id],
  );

  // ── Keyboard (item 18): roving focus across nodes ─────
  // Arrow keys move focus to the nearest node in that direction (world
  // space); Enter opens the focused node in focus mode.
  const handleNodeKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target !== e.currentTarget && target.closest('input, textarea, [contenteditable="true"]')) return;
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        const more = shellRef.current?.querySelector<HTMLButtonElement>('.node-hover-control[aria-haspopup="menu"]');
        if (more) {
          e.preventDefault();
          e.stopPropagation();
          more.click();
        }
        return;
      }
      const dir = ARROW_DIRS[e.key];
      if (dir) {
        e.preventDefault();
        const next = nearestNodeInDirection(
          node,
          dir,
          [...nodes.value.values()].filter(
            (candidate) => !groupContents.value || groupContents.value.has(candidate.id),
          ),
        );
        if (!next) return;
        bringToFront(next.id);
        requestAnimationFrame(() => {
          document.querySelector<HTMLElement>(`.canvas-node[data-node-id="${CSS.escape(next.id)}"]`)?.focus();
        });
      } else if (e.key === 'Enter' && e.target === e.currentTarget && node.type === 'group') {
        e.preventDefault();
        openGroup(node.id);
      } else if (e.key === 'Enter' && e.target === e.currentTarget && EXPANDABLE_TYPES.has(node.type)) {
        e.preventDefault();
        expandNode(node.id);
      }
    },
    [node],
  );

  const title =
    (node.data.title as string) ||
    // Untitled file nodes (created before titles were synthesized server-side)
    // still show their filename instead of a bare type label.
    (node.type === 'file'
      ? // Separator-agnostic: node paths are OS-native (backslashes on Windows).
        (((node.data.path as string) || (node.data.content as string) || '').split(/[\\/]/).pop() ?? '')
      : '') ||
    TYPE_LABELS[node.type];

  const commitRename = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      if (trimmed && trimmed !== title) {
        updateNodeData(node.id, { title: trimmed });
        void updateNodeFromClient(node.id, { title: trimmed });
      }
      setRenaming(false);
    },
    [node.id, title],
  );

  // ── Auto-fit: measure content and resize once ───────
  const bodyRef = useRef<HTMLDivElement>(null);
  const hasAutoFit = useRef(false);
  const autoFitPersistTimer = useRef<number | null>(null);

  useEffect(() => {
    if (isReadOnlyBoard() || hasAutoFit.current || !shouldAutoFitNode(node)) return;
    const body = bodyRef.current;
    if (!body) return;

    const observer = new ResizeObserver(() => {
      // Focus-mode return can remount an open work draft. Never save its temporary form height.
      if (body.querySelector('.work-card-editor')) hasAutoFit.current = true;
      if (hasAutoFit.current) {
        observer.disconnect();
        return;
      }
      const contentHeight = body.scrollHeight;
      const fitHeight = computeAutoFitHeight(node, contentHeight);
      if (fitHeight === null) return;

      // Only resize if the fit height differs meaningfully from current
      if (Math.abs(fitHeight - node.size.height) > 8) {
        resizeNode(node.id, { width: node.size.width, height: fitHeight });
        if (autoFitPersistTimer.current !== null) {
          window.clearTimeout(autoFitPersistTimer.current);
        }
        autoFitPersistTimer.current = window.setTimeout(() => {
          persistLayout({ resizedNodeId: node.id, recordHistory: false });
          autoFitPersistTimer.current = null;
        }, 0);
      }
      hasAutoFit.current = true;
      observer.disconnect();
    });
    observer.observe(body);
    return () => {
      observer.disconnect();
      if (autoFitPersistTimer.current !== null) {
        window.clearTimeout(autoFitPersistTimer.current);
        autoFitPersistTimer.current = null;
      }
    };
  }, [node.id, node.type, node.data.mode, node.data.strictSize, node.collapsed, node.size.width, node.size.height]);

  const isPinned = node.pinned;
  const isTrace = node.type === 'trace';
  const isTraceRunning = isTrace && node.data.status === 'running';
  const isGroup = node.type === 'group';
  const isHeading = node.type === 'markdown' && node.data.display === 'heading';
  const graphType = (node.data.graphConfig as { graphType?: string } | undefined)?.graphType;
  const isStrictSize = node.data.strictSize === true;
  const viewportScale = Math.max(viewport.value.scale, 0.01);
  // Text alone may grow within the fixed header line. Enlarging the whole bar
  // resizes embedded viewports and reflows their content while zooming.
  const titleScale = Math.min(1.2, Math.max(1, 1 / viewportScale));
  const chipFold = useHeaderFold(titleRef, headerChip(node, isContextPinned), title, node.size.width, titleScale);

  // Keep zoom-dependent properties off the card subtree. Inheriting the port
  // scale through every viewer makes WebKit restyle the board on every tick.
  const portStyle = { '--node-port-scale': (1 / viewportScale).toFixed(3) };
  const titleStyle = { '--node-title-scale': titleScale.toFixed(3) };
  const groupColor = isGroup && node.data.color ? (node.data.color as string) : undefined;
  const nodeStyle: Record<string, string | number> = {
    left: `${node.position.x}px`,
    top: `${node.position.y}px`,
    width: `${node.size.width}px`,
    height: node.collapsed ? 'auto' : `${node.size.height}px`,
    zIndex: node.zIndex,
    ...(groupColor ? { '--group-color': groupColor } : {}),
  };
  // Shimmer while an attached agent is mutating this node (rail-chrome-v2
  // phase 3). Gated on sessionActive: the quiet board never shimmers.
  const isAgentMutating = sessionChromeActive.value && mutatingNodeIds.value.has(node.id);
  const nodeClass = [
    'canvas-node',
    isActive ? 'active' : '',
    isNeighbor ? 'neighbor' : '',
    isSearchMatch ? 'search-match' : '',
    isSearchDimmed ? 'search-dimmed' : '',
    isSelected ? 'selected' : '',
    isContextPinned ? 'context-pinned' : '',
    isAttentionPulse ? 'attention-pulse' : '',
    isPinned ? 'pinned' : '',
    isTrace ? 'trace-node' : '',
    isTraceRunning ? 'trace-running' : '',
    isGroup ? 'group-node' : '',
    isHeading ? 'heading-node' : '',
    isStrictSize ? 'strict-size' : '',
    isAgentMutating ? 'agent-mutating' : '',
    sessionChromeActive.value && sessionEditedIds.value.has(node.id) ? 'session-edited' : '',
    activityLensNodeIds.value && !activityLensNodeIds.value.has(node.id) ? 'lens-dimmed' : '',
    relationHighlight.value && !relationHighlight.value.cards.has(node.id) ? 'relation-dimmed' : '',
    knowledgeLifecycleEnabled.value && cardQualification(node.id)?.retired ? 'lifecycle-retired' : '',
    lifecycleFilter.value === 'To review' &&
    !cardQualification(node.id)?.due &&
    !cardQualification(node.id)?.sources.length
      ? 'lifecycle-filter-dimmed'
      : '',
    lifecycleFilter.value === 'Retired' && !cardQualification(node.id)?.retired ? 'lifecycle-filter-dimmed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // ── Groups v2 (rail-chrome-v2 phase 7, item 20) ──────────
  const groupChildren = isGroup
    ? (Array.isArray(node.data.children) ? node.data.children : []).filter(
        (id): id is string => typeof id === 'string' && nodes.value.has(id),
      )
    : [];
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const groupActions = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!groupMenuOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !groupActions.current?.contains(event.target)) setGroupMenuOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [groupMenuOpen]);
  const dropTarget = dragDropTarget.value;
  const isDropTarget = isGroup && dropTarget?.groupId === node.id && dropTarget.mode === 'add';
  const isDropSource = isGroup && dropTarget?.groupId === node.id && dropTarget.mode === 'remove';
  const isEdgeTarget = draggingEdge.value?.targetId === node.id;
  const groupKindDots = isGroup
    ? [
        ...new Set(
          groupChildren.map((id) => nodes.value.get(id)?.type).filter((t): t is CanvasNodeState['type'] => !!t),
        ),
      ].slice(0, 4)
    : [];

  if (isGroup && node.collapsed) {
    // Collapsed group: a compact chip. Children keep their positions for restore.
    return (
      <div
        ref={shellRef}
        class={`${nodeClass} group-chip`}
        data-node-type={node.type}
        data-node-id={node.id}
        data-task-focus={boardFocus.value.get(node.id)}
        tabIndex={isActive ? 0 : -1}
        onKeyDown={handleNodeKeyDown}
        style={{ ...nodeStyle, width: 'auto', height: 'auto' }}
        onPointerDown={handlePointerDown}
        onDblClick={handleDblClick}
        data-testid="group-chip"
      >
        <div class="node-titlebar group-chip-inner" onPointerDown={handleTitlePointerDown}>
          <button
            type="button"
            class="group-chip-expand"
            aria-label={`Expand group ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              if (isReadOnlyBoard()) openGroup(node.id);
              else toggleCollapsed(node.id);
            }}
          >
            <IconChevronRight size={14} />
          </button>
          <div class="group-chip-text">
            <div class="group-chip-name">{title}</div>
            <div class="group-chip-meta">
              {groupKindDots.map((kind) => (
                <span key={kind} class="group-kind-dot" aria-hidden="true" />
              ))}
              <span class="group-chip-count">
                {groupChildren.length} card{groupChildren.length === 1 ? '' : 's'}
              </span>
            </div>
          </div>
        </div>
        <LifecycleFooter nodeId={node.id} />
      </div>
    );
  }

  return (
    // Position/size without a stacking context: sibling ports participate in
    // the world's lower hit plane, while the card keeps its own z-order.
    <div
      class="canvas-node-owner"
      style={{ ...nodeStyle, zIndex: 'auto' }}
      onPointerEnter={() => {
        hoveredNodeId.value = node.id;
      }}
      onPointerLeave={() => {
        if (hoveredNodeId.value === node.id) hoveredNodeId.value = null;
      }}
    >
      {isGroup && (
        <div
          class="group-frame-hit"
          aria-hidden="true"
          style={{ zIndex: `calc(${node.zIndex} - var(--node-hit-offset, 3))` }}
          onPointerDown={(e) => {
            handlePointerDown(e);
            if (e.button === 0 && !e.shiftKey) shellRef.current?.focus({ preventScroll: true });
          }}
          onMouseDown={(e) => {
            // Keep the shell's roving focus instead of the hit target's ancestor.
            if (e.button === 0 || e.shiftKey) e.preventDefault();
          }}
          onDblClick={handleDblClick}
        />
      )}
      <div
        ref={shellRef}
        class={`${nodeClass}${isDropTarget ? ' is-drop-target' : ''}${isDropSource ? ' is-drop-source' : ''}${isEdgeTarget ? ' is-edge-target' : ''}${isGroup && groupMenuOpen ? ' group-menu-open' : ''}`}
        data-node-type={node.type}
        data-node-id={node.id}
        data-task-focus={boardFocus.value.get(node.id)}
        style={{
          position: 'relative',
          left: 0,
          top: 0,
          width: '100%',
          height: node.collapsed ? 'auto' : '100%',
          zIndex: node.zIndex,
        }}
        tabIndex={isActive ? 0 : -1}
        onKeyDown={handleNodeKeyDown}
        onPointerDown={handlePointerDown}
        // Shift+click toggles multi-selection; the browser would otherwise extend
        // a text selection from the previous card across this one.
        onMouseDown={(e) => {
          if (e.shiftKey) e.preventDefault();
        }}
        onDblClick={handleDblClick}
      >
        <div class="node-content">
          {isGroup && (
            <div class="node-titlebar group-edge-row" onPointerDown={handleTitlePointerDown}>
              <span class="group-name-pill">
                {renaming ? (
                  <input
                    ref={renameRef}
                    class="node-title-input group-title-input"
                    style={titleStyle}
                    value={title}
                    onBlur={(e) => commitRename((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename((e.target as HTMLInputElement).value);
                      if (e.key === 'Escape') setRenaming(false);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span class="group-name">{title}</span>
                )}
                <span class="group-count">
                  {groupChildren.length} {groupChildren.length === 1 ? 'card' : 'cards'}
                </span>
              </span>
              <span class="group-edge-spacer" />
              <span class="group-actions" ref={groupActions} role="toolbar" aria-label={`${title} actions`}>
                <BarHint label="Auto-arrange children" align="end">
                  <button
                    type="button"
                    class="group-action"
                    aria-label="Auto-arrange children"
                    disabled={groupChildren.length === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      void addToGroupFromClient(node.id, groupChildren, 'grid');
                    }}
                  >
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.5"
                      aria-hidden="true"
                    >
                      <rect x="1.5" y="1.5" width="5" height="5" rx="1" />
                      <rect x="9.5" y="1.5" width="5" height="5" rx="1" />
                      <rect x="1.5" y="9.5" width="5" height="5" rx="1" />
                      <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
                    </svg>
                  </button>
                </BarHint>
                <BarHint label="Collapse group" align="end">
                  <button
                    type="button"
                    class="group-action"
                    aria-label="Collapse group"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleCollapsed(node.id);
                    }}
                  >
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M3 10 L8 5 L13 10" />
                    </svg>
                  </button>
                </BarHint>
                <button
                  type="button"
                  class="group-action"
                  aria-label="Group menu"
                  aria-expanded={groupMenuOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setGroupMenuOpen((open) => !open);
                  }}
                >
                  <IconMore size={14} />
                </button>
                {groupMenuOpen && (
                  <div class="group-menu" role="menu" onPointerDown={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={(e) => {
                        e.stopPropagation();
                        setGroupMenuOpen(false);
                        openGroup(node.id);
                      }}
                    >
                      Open group
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={(e) => {
                        e.stopPropagation();
                        setGroupMenuOpen(false);
                        openBoardMove([node.id]);
                      }}
                    >
                      Move to new board
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={(e) => {
                        e.stopPropagation();
                        setGroupMenuOpen(false);
                        setRenaming(true);
                        requestAnimationFrame(() => renameRef.current?.focus());
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={(e) => {
                        e.stopPropagation();
                        setGroupMenuOpen(false);
                        // Dissolve — the same op an agent's ungroup runs.
                        removeNode(node.id);
                        void ungroupFromClient(node.id);
                      }}
                    >
                      Ungroup
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={groupChildren.length === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setGroupMenuOpen(false);
                        addContextPins(groupChildren);
                      }}
                    >
                      Pin all to context
                    </button>
                  </div>
                )}
              </span>
            </div>
          )}
          {!isGroup && (
            <div class="node-titlebar" onPointerDown={handleTitlePointerDown}>
              <NodeTypeIcon node={node} pinned={isContextPinned} title={title} fold={chipFold}>
                {(() => {
                  const NodeIcon = getNodeIcon(nodeIconKey(node));
                  return <NodeIcon size={14} />;
                })()}
              </NodeTypeIcon>
              {/* The kind-colored icon says what type this is (rail-chrome-v2 card
            shell: icon · title · controls, no type badge). Only the AX status
            chip joins it, and only when there is a status to show. */}
              {typeof node.data.axWorkStatus === 'string' && (
                <span class={`node-ax-status node-ax-status-${node.data.axWorkStatus}`}>{node.data.axWorkStatus}</span>
              )}
              {renaming ? (
                <input
                  ref={renameRef}
                  class="node-title-input"
                  style={titleStyle}
                  value={title}
                  onBlur={(e) => commitRename((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitRename((e.target as HTMLInputElement).value);
                    if (e.key === 'Escape') setRenaming(false);
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span ref={titleRef} class="node-title" style={titleStyle}>
                  {title}
                </span>
              )}
              {activeBoard()?.readmeNodeId === node.id && <span class="node-readme-mark">README</span>}
              {node.type === 'graph' && graphType && <span class="node-header-meta">{graphType}</span>}
              {node.type === 'file' && <div class="node-file-toolbar" data-file-toolbar={node.id} />}
              {node.type === 'status' && typeof node.data.updatedAt === 'string' && (
                <time class="node-header-meta" dateTime={node.data.updatedAt}>
                  {new Date(node.data.updatedAt).toLocaleTimeString()}
                </time>
              )}
              <NearPinMark node={node} pinned={isContextPinned} fold={chipFold} />
              <NodeContextMark node={node} pinned={isContextPinned} fold={chipFold} />
              <div class="node-controls">
                {isIdeaCard(node.type) && <IdeaActions id={node.id} />}
                {isPinned && (
                  <BarHint label="Pinned in place" align="end" fitWithin=".node-content" tapToOpen>
                    <span class="pin-indicator">⊙</span>
                  </BarHint>
                )}
                {/* Expand and the context pin always show; the rest sit behind ⋯ and ×
              on hover (docs/design/Chrome.dc.html). */}
                {EXPANDABLE_TYPES.has(node.type) && (
                  <BarHint label="Expand (focus mode)" align="end" fitWithin=".node-content">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        expandNode(node.id);
                      }}
                      aria-label="Expand (focus mode)"
                    >
                      <IconExpand size={14} />
                    </button>
                  </BarHint>
                )}
                {node.type === 'board' ? (
                  // A portal's one pin is its board's pin: the linked board joins the
                  // agent's working set (BoardPins.dc.html), not this card.
                  portalTarget && <BoardPinButton board={portalTarget} inNodeHeader />
                ) : (
                  <BarHint
                    label={isContextPinned ? 'Remove from context' : 'Add to context'}
                    align="end"
                    fitWithin=".node-content"
                  >
                    <button
                      type="button"
                      class={`ctx-pin-btn${isContextPinned ? ' ctx-pin-active' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleContextPin(node.id);
                      }}
                      aria-label={isContextPinned ? 'Remove from context' : 'Add to context'}
                      aria-pressed={isContextPinned}
                    >
                      <span class="ctx-pin-mark">
                        <IconPin />
                        {isContextPinned && isAgentPin(node.id) && (
                          <span class="ctx-pin-agent-dot" aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  </BarHint>
                )}
                {!isReadOnlyBoard() && (
                  <>
                    <button
                      type="button"
                      class="node-hover-control"
                      onClick={(e) => {
                        e.stopPropagation();
                        onContextMenu?.(e, node.id);
                      }}
                      aria-label="More actions"
                      aria-haspopup="menu"
                    >
                      <IconMore size={14} />
                    </button>
                    {/* Report #64: status nodes get the same remove control as every other
              node type (backend removal + undo/history handle status uniformly). */}
                    <button
                      type="button"
                      class="node-hover-control"
                      onClick={(e) => {
                        e.stopPropagation();
                        void removeNodeFromClient(node.id);
                      }}
                      aria-label="Remove card"
                    >
                      <IconClose size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
          {!node.collapsed && (
            <div ref={bodyRef} class="node-body">
              {children}
              {/* AX flow step controls — rendered here rather than in a node renderer
              because a materialized step can be ANY node type, and because the
              body is what auto-fit measures (a footer outside it would be clipped
              on a content-fitted node). Renders nothing unless the node carries a
              `data.axStep` stamp. */}
              <AxStepControls node={node} />
              {!isGroup && <LifecycleFooter nodeId={node.id} />}
              <CrossBoardReferences node={node} />
            </div>
          )}
          {/* Group children live in the world layer, not this body. Keep their
            warning in the frame's bottom chrome, out of the content flex rule. */}
          {(node.collapsed || isGroup) && <LifecycleFooter nodeId={node.id} />}
        </div>
        {!isReadOnlyBoard() && !node.collapsed && (
          <div
            class="node-resize-handle"
            onPointerDown={(e) => {
              gestureRevision.current = boxLayoutRevision();
              startResize(e, node.size.width, node.size.height);
            }}
          />
        )}
        {isSelected &&
          (['tl', 'tr', 'bl', 'br'] as const).map((corner) => (
            <span key={corner} class={`node-selection-handle is-${corner}`} aria-hidden="true" />
          ))}
        {yieldedNodes.value.has(node.id) && (
          <span class="node-yield-pill" data-testid="yield-pill">
            <span class="node-yield-dot" aria-hidden="true" />
            {yieldedNodes.value.get(node.id)} took over — agent yielded
          </span>
        )}
        {!isGroup &&
          (['top', 'right', 'bottom', 'left'] as const).map((side) => (
            <span key={side} class={`node-port-dot node-port-dot-${side}`} style={portStyle} aria-hidden="true" />
          ))}
      </div>
      {/* Connection port handles — visible on hover, drag to connect. Groups
          are frames, not endpoints: no ports (and the edge row sits on the top
          edge where the port would be). */}
      {!isReadOnlyBoard() &&
        !isGroup &&
        (['top', 'right', 'bottom', 'left'] as const).map((side) => (
          <div
            key={side}
            class={`node-port node-port-${side}`}
            style={portStyle}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              const cx = node.position.x + node.size.width / 2;
              const cy = node.position.y + node.size.height / 2;
              const hw = node.size.width / 2;
              const hh = node.size.height / 2;
              let px: number, py: number;
              switch (side) {
                case 'top':
                  px = cx;
                  py = cy - hh;
                  break;
                case 'bottom':
                  px = cx;
                  py = cy + hh;
                  break;
                case 'left':
                  px = cx - hw;
                  py = cy;
                  break;
                case 'right':
                  px = cx + hw;
                  py = cy;
                  break;
              }
              draggingEdge.value = {
                fromId: node.id,
                fromX: px,
                fromY: py,
                cursorX: px,
                cursorY: py,
              };
            }}
          />
        ))}
    </div>
  );
}
