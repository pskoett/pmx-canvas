import { effect } from '@preact/signals';
import { isReadOnlyBoard } from '../state/workbench-transport';
import { Component } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { askText } from './TextPrompt';
import { activeBoardId, boardIncarnation, boardsLoaded, browsingMemory } from '../state/boards-store';
import { IMAGE_MIME_MAP } from '../../shared/workbench-images';
import { findBlocker, type CanvasPlacementRect } from '../../shared/placement.js';
import { ContextNode } from '../nodes/ContextNode';
import { DiffNode } from '../nodes/DiffNode';
import { FileNode } from '../nodes/FileNode';
import { LedgerNode } from '../nodes/LedgerNode';
import { MarkdownNode } from '../nodes/MarkdownNode';
import { MermaidNode } from '../nodes/MermaidNode';
import { McpAppNode } from '../nodes/McpAppNode';
import { StatusNode } from '../nodes/StatusNode';
import { ImageNode } from '../nodes/ImageNode';
import { GroupNode } from '../nodes/GroupNode';
import { WebpageNode } from '../nodes/WebpageNode';
import { HtmlNode } from '../nodes/HtmlNode';
import { PromptNode } from '../nodes/PromptNode';
import { ResponseNode } from '../nodes/ResponseNode';
import { TraceNode } from '../nodes/TraceNode';
import { ViewerHost } from '../nodes/ViewerHost';
import {
  activeNodeId,
  bringToFront,
  cancelViewportAnimation,
  commitViewport,
  clearSelection,
  draggingEdge,
  edges,
  expandedNodeId,
  annotations,
  nodes,
  selectedNodeIds,
  selectNodes,
  setViewport,
  viewport,
  createAnnotationFromClient,
  removeAnnotationFromClient,
  isPanModeActive,
  dragDropTarget,
  hiddenByCollapsedGroup,
  canvasTool,
  groupContents,
  groupViewNodes,
  canvasInteractionEpoch,
} from '../state/canvas-store';
import { createEdgeFromClient, createNodeFromClient } from '../state/intent-bridge';
import type { AnnotationTool, CanvasAnnotation, CanvasNodeState } from '../types';
import { importFiles } from './import-files';
import { cardsArrived, offerSplit } from './SplitPaste';
import { IntentLayer } from './IntentLayer';
import { AgentPresenceLayer } from './AgentPresenceLayer';
import { HumanPresenceLayer } from './HumanPresenceLayer';
import { NearPinCard, NearPinLayer } from './NearPinLayer';
import { reportHumanCursor } from '../state/human-store';
import { ScopeFenceLayer } from './ScopeFenceLayer';
import { CanvasNode } from './CanvasNode';
import { BoardNode } from '../nodes/BoardNode';
import { EdgeLayer } from './EdgeLayer';
import { GroupOutsideLinks } from './GroupNavigation';
import { AnnotationLayer, annotationPaint } from './AnnotationLayer';
import { annotationPath } from '../../shared/annotation-stroke.js';
import { activeGuides } from './snap-guides';
import { usePanZoom } from './use-pan-zoom';
import { prepareViewportCapture } from './viewport-capture';

function renderNodeContent(node: CanvasNodeState) {
  switch (node.type) {
    case 'markdown':
      return <MarkdownNode node={node} />;
    case 'mcp-app':
      return <McpAppNode node={node} />;
    case 'webpage':
      return <WebpageNode node={node} />;
    case 'json-render':
      return <McpAppNode node={node} />;
    case 'graph':
      return <McpAppNode node={node} />;
    case 'board':
      return <BoardNode node={node} />;
    case 'prompt':
      return <PromptNode node={node} />;
    case 'response':
      return <ResponseNode node={node} />;
    case 'status':
      return <StatusNode node={node} />;
    case 'context':
      return <ContextNode node={node} />;
    case 'ledger':
      return <LedgerNode node={node} />;
    case 'trace':
      return <TraceNode node={node} />;
    case 'file':
      return <FileNode node={node} />;
    case 'diff':
      return <DiffNode node={node} />;
    case 'mermaid':
      return <MermaidNode node={node} />;
    case 'image':
      return <ImageNode node={node} />;
    case 'html':
      return <HtmlNode node={node} />;
    case 'group':
      return <GroupNode node={node} />;
    default:
      return <div>Unknown card type</div>;
  }
}

/**
 * One card in the world. A drag frame replaces only the moved node's object in
 * the nodes map, so every other card keeps its props and skips the re-render
 * (and its header re-measure); its own signals still update it.
 */
class WorldNode extends Component<{
  node: CanvasNodeState;
  hidden: boolean;
  onContextMenu?: (e: MouseEvent, nodeId: string) => void;
}> {
  shouldComponentUpdate(next: {
    node: CanvasNodeState;
    hidden: boolean;
    onContextMenu?: (e: MouseEvent, nodeId: string) => void;
  }) {
    return (
      next.node !== this.props.node ||
      next.hidden !== this.props.hidden ||
      next.onContextMenu !== this.props.onContextMenu
    );
  }

  render() {
    const { node, hidden, onContextMenu } = this.props;
    const viewer = [
      'html',
      'mcp-app',
      'json-render',
      'graph',
      'webpage',
      'mermaid',
      'markdown',
      'file',
      'image',
    ].includes(node.type);
    return (
      <div data-world-card="" style={{ display: hidden ? 'none' : 'contents' }}>
        <CanvasNode node={node} onContextMenu={onContextMenu}>
          {viewer ? <ViewerHost node={node}>{renderNodeContent(node)}</ViewerHost> : renderNodeContent(node)}
        </CanvasNode>
      </div>
    );
  }
}

function findAnnotationAtPoint(
  annotationList: CanvasAnnotation[],
  point: { x: number; y: number },
  hitRadius: number,
): CanvasAnnotation | null {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = annotationList.length - 1; i >= 0; i--) {
    const annotation = annotationList[i];
    if (!annotation) continue;
    const pad = hitRadius + annotation.width;
    if (annotation.type === 'freehand') {
      ctx.lineWidth = hitRadius * 2 + annotation.width;
      if (ctx.isPointInStroke(new Path2D(annotationPath(annotation.points)), point.x, point.y)) return annotation;
      continue;
    }
    if (
      point.x < annotation.bounds.x - pad ||
      point.x > annotation.bounds.x + annotation.bounds.width + pad ||
      point.y < annotation.bounds.y - pad ||
      point.y > annotation.bounds.y + annotation.bounds.height + pad
    )
      continue;
    return annotation;
  }
  return null;
}

/** The card under a finger, also when it lands on the card's ports or group frame. */
function touchedCard(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return (
    target.closest<HTMLElement>('.canvas-node') ??
    target.closest('.canvas-node-owner')?.querySelector<HTMLElement>(':scope > .canvas-node') ??
    null
  );
}

/**
 * A selected card takes the finger where it can use it: its title bar, handles,
 * controls and anything that scrolls. Everywhere else the finger pans the board.
 */
function cardKeepsTouch(card: HTMLElement, target: Element): boolean {
  if (!card.matches('.selected')) return false;
  if (
    target.closest(
      '.node-titlebar, .node-resize-handle, .node-port, button, input, select, textarea, video, canvas, [contenteditable="true"]',
    )
  )
    return true;
  for (let el: Element | null = target; el && el !== card; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    if (/auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight + 1) return true;
    if (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth + 1) return true;
  }
  return false;
}

interface LassoRect {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

interface TextAnnotationDraft {
  x: number;
  y: number;
  value: string;
  color: string;
}

const ANNOTATION_WIDTH = 4;
const TEXT_ANNOTATION_WIDTH = 24;
const ERASER_HIT_RADIUS = 14;

interface CanvasViewportProps {
  onNodeContextMenu?: (e: MouseEvent, nodeId: string) => void;
  onEdgeContextMenu?: (e: MouseEvent, edgeId: string) => void;
  onCanvasContextMenu?: (e: MouseEvent, canvasX: number, canvasY: number) => void;
  onCloseMenu?: () => void;
  annotationMode?: boolean;
  annotationTool?: AnnotationTool;
  ink?: string;
}

const WEBPAGE_NODE_SIZE = { width: 520, height: 420 };

function normalizeUrlCandidate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function extractUrlsFromText(text: string, linksOnly = false): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const rawCandidates = !linksOnly && trimmed.includes('\n') ? trimmed.split(/\r?\n/) : trimmed.split(/\s+/);
  const urls = new Set<string>();

  for (const candidate of rawCandidates) {
    const value = candidate.trim();
    // A paste can be prose. Never turn words into hosts or discard a note
    // because one line happens to be a link. Drops can include URI comments.
    if (linksOnly && !/^(?:https?:\/\/|(?:[\p{L}\d-]+\.)+[\p{L}]{2,}(?:[/?#]|$))/iu.test(value)) return [];
    if (!value || value.startsWith('#')) continue;
    const normalized = normalizeUrlCandidate(value);
    if (!normalized && linksOnly) return [];
    if (normalized) urls.add(normalized);
  }
  return [...urls];
}

function clipboardImages(data: DataTransfer): File[] {
  const files = data.files.length ? Array.from(data.files) : Array.from(data.items, (item) => item.getAsFile());
  return files.flatMap((file) => {
    if (!file) return [];
    const ext = Object.keys(IMAGE_MIME_MAP).find((key) => IMAGE_MIME_MAP[key] === file.type);
    if (!ext) return [];
    // Some clipboard providers supply a MIME type but no usable file name.
    if (IMAGE_MIME_MAP[file.name.split('.').pop()!.toLowerCase()] === file.type) return [file];
    return [new File([file], `image.${ext}`, { type: file.type })];
  });
}

function getTransferUrls(dataTransfer: DataTransfer): string[] {
  const uriList = extractUrlsFromText(dataTransfer.getData('text/uri-list'));
  if (uriList.length > 0) return uriList;
  return extractUrlsFromText(dataTransfer.getData('text/plain'));
}

function hasUrlPayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return dataTransfer.types.includes('text/uri-list') || dataTransfer.types.includes('text/plain');
}

function isEditableElement(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  return element.isContentEditable || Boolean(element.closest('input, textarea, select, [role="textbox"]'));
}

export function getRenderableWorldNodes(
  allNodes: Iterable<CanvasNodeState>,
  focusedNodeId: string | null,
  hiddenIds: ReadonlySet<string> = new Set(),
): CanvasNodeState[] {
  const worldNodes: CanvasNodeState[] = [];
  let insertIdx = 0; // groups fill from the front
  for (const n of allNodes) {
    // Children of a collapsed group are hidden behind its chip.
    if (hiddenIds.has(n.id)) continue;
    // Focus mode renders the node inside the overlay. Skip the original world
    // instance so embedded apps do not mount twice.
    if (focusedNodeId && n.id === focusedNodeId) continue;
    if (n.type === 'group') {
      worldNodes.splice(insertIdx++, 0, n);
    } else {
      worldNodes.push(n);
    }
  }
  return worldNodes;
}

export function CanvasViewport({
  onNodeContextMenu,
  onEdgeContextMenu,
  onCanvasContextMenu,
  onCloseMenu,
  annotationMode = false,
  annotationTool = null,
  ink = 'currentColor',
}: CanvasViewportProps) {
  const v = viewport.value;
  // The layer subscribes to its own signals. Rendering a card must not also
  // reconcile every path, pill and hit target through the viewport parent.
  const edgeLayer = useMemo(() => <EdgeLayer nodes={groupViewNodes} edges={edges} />, []);
  const isLassoing = useRef(false);
  const lastPointerScreen = useRef<{ x: number; y: number } | null>(null);
  const isAnnotating = useRef(false);
  const annotationPoints = useRef<Array<{ x: number; y: number }>>([]);
  const [lasso, setLasso] = useState<LassoRect | null>(null);
  const penPath = useRef<SVGPathElement>(null);
  const penPrefix = useRef('');
  const penInk = useRef(ink);
  const [pendingInk, setPendingInk] = useState<Array<{ id: string; path: string; board: number; color: string }>>([]);
  const waitingForLayout = (stroke: (typeof pendingInk)[number]) =>
    stroke.board === boardIncarnation && !annotations.peek().has(stroke.id);
  useLayoutEffect(() => {
    if (pendingInk.some((stroke) => !waitingForLayout(stroke))) setPendingInk((ink) => ink.filter(waitingForLayout));
  });
  const [textDraft, setTextDraftState] = useState<TextAnnotationDraft | null>(null);
  const textDraftRef = useRef<TextAnnotationDraft | null>(null);
  const focusTextInput = useCallback((input: HTMLInputElement | null) => input?.focus({ preventScroll: true }), []);
  const [dropActive, setDropActive] = useState(false);
  const dropCounter = useRef(0);
  // Ref mirrors lasso state so pointer handlers always read the latest value
  // without stale-closure issues from useCallback dependency capture.
  const lassoRef = useRef<LassoRect | null>(null);

  // At overview scales, forcing a full-size world layer can leave tiles blank
  // during pans. At native size and above, promote only while moving so text
  // re-rasterizes at the final scale.
  const worldRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastScale = viewport.peek().scale;
    const desktop = navigator.userAgent.includes('PMXDesktop/');
    if (desktop) worldRef.current?.classList.add('mac-desktop');
    const dispose = effect(() => {
      const { scale } = viewport.value;
      const world = worldRef.current;
      if (!world) return;
      if (settleTimer) clearTimeout(settleTimer);
      // WKWebView can reuse individual card layers even below native scale.
      // Release them after the gesture so viewers rasterize at the final zoom.
      if (desktop && scale !== lastScale) world.classList.add('is-zooming');
      lastScale = scale;
      world.style.willChange = scale < 1 ? 'auto' : 'transform';
      if (scale < 1 && !world.classList.contains('is-zooming')) return;
      settleTimer = setTimeout(() => {
        world.style.willChange = 'auto';
        world.classList.remove('is-zooming');
      }, 180);
    });
    return () => {
      if (settleTimer) clearTimeout(settleTimer);
      dispose();
    };
  }, []);

  const containerRef = usePanZoom({
    viewport,
    disabled: annotationMode,
    onBackgroundContextMenu: onCanvasContextMenu,
    onEdgeContextMenu,
    touchOwned: (e) => {
      const card = touchedCard(e.target);
      return !card || (canvasTool.value !== 'connect' && !cardKeepsTouch(card, e.target as Element));
    },
    touchTap: (e) => {
      const target = e.target as Element;
      if (target.closest('button, a, input, select, textarea, label, summary, video, [data-edge-id]')) return;
      const id = touchedCard(target)?.dataset.nodeId;
      if (!id) {
        activeNodeId.value = null;
        clearSelection();
        return;
      }
      const wasSelected = selectedNodeIds.value.has(id);
      if (!isReadOnlyBoard()) bringToFront(id);
      selectedNodeIds.value = new Set([id]);
      if (wasSelected) return;
      // This tap only selects: its click must not reach the bar or embedded page that appears under it.
      onCloseMenu?.();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return true;
    },
    touchHold: onCanvasContextMenu
      ? (e) => {
          const target = e.target as Element;
          const card = touchedCard(target)?.dataset.nodeId;
          const edge = target.getAttribute('data-edge-id');
          if (card) return onNodeContextMenu?.(e, card);
          if (edge) return onEdgeContextMenu?.(e, edge);
          const rect = containerRef.current!.getBoundingClientRect();
          const v = viewport.value;
          onCanvasContextMenu(e, (e.clientX - rect.left - v.x) / v.scale, (e.clientY - rect.top - v.y) / v.scale);
        }
      : undefined,
    touchLasso: (e) => {
      if (e.target !== containerRef.current) return false;
      onCloseMenu?.();
      startLasso(e);
      return true;
    },
    onViewportChange: (next) => {
      // Don't pan while lassoing — usePanZoom's pointerdown still fires
      // (native listener) before our Preact handler can stopPropagation.
      if (isLassoing.current) return;
      cancelViewportAnimation();
      setViewport(next);
    },
    onViewportCommit: (next) => {
      if (isLassoing.current) return;
      cancelViewportAnimation();
      commitViewport(next);
    },
  });

  useLayoutEffect(() => {
    const area = containerRef.current;
    if (!area) return;
    Object.assign(area, {
      prepareCapture: (board: string, expected: string, node: string) =>
        prepareViewportCapture(area, board, expected, node),
    });
  }, [containerRef]);

  const startLasso = useCallback(
    (e: PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;
      isLassoing.current = true;
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const initial = { startX: x, startY: y, currentX: x, currentY: y };
      lassoRef.current = initial;
      setLasso(initial);
      container.setPointerCapture(e.pointerId);
    },
    [containerRef],
  );

  const setTextDraft = useCallback((next: TextAnnotationDraft | null) => {
    textDraftRef.current = next;
    setTextDraftState(next);
  }, []);

  const commitTextDraft = useCallback(() => {
    const draft = textDraftRef.current;
    if (!draft) return;
    const text = draft.value.trim();
    setTextDraft(null);
    if (!text) return;
    void createAnnotationFromClient({
      type: 'text',
      points: [{ x: draft.x, y: draft.y }],
      color: draft.color,
      width: TEXT_ANNOTATION_WIDTH,
      text,
    });
  }, [setTextDraft]);

  const createWebpageNodes = useCallback(async (urls: string[], centerX: number, centerY: number) => {
    if (urls.length === 0) return;
    const board = boardIncarnation;

    const nodeW = WEBPAGE_NODE_SIZE.width;
    const nodeH = WEBPAGE_NODE_SIZE.height;
    const spacing = 24;
    const cols = Math.ceil(Math.sqrt(urls.length));
    const rows = Math.ceil(urls.length / cols);
    const totalW = cols * nodeW + Math.max(0, cols - 1) * spacing;
    const totalH = rows * nodeH + Math.max(0, rows - 1) * spacing;

    for (let index = 0; index < urls.length; index++) {
      if (board !== boardIncarnation || isReadOnlyBoard()) return;
      const col = index % cols;
      const row = Math.floor(index / cols);
      const x = centerX - totalW / 2 + col * (nodeW + spacing);
      const y = centerY - totalH / 2 + row * (nodeH + spacing);
      await createNodeFromClient({
        type: 'webpage',
        content: urls[index],
        expectedBoardId: activeBoardId.value ?? undefined,
        x,
        y,
        width: nodeW,
        height: nodeH,
      });
    }
  }, []);

  // Lasso: Shift+pointerdown on background starts lasso selection
  const handlePointerDown = useCallback(
    (e: PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;

      if (annotationTool === 'eraser') {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('.tool-rail, .top-bar, .snapshot-panel, .context-menu, .command-palette')) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = container.getBoundingClientRect();
        const vp = viewport.value;
        const point = {
          x: (e.clientX - rect.left - vp.x) / vp.scale,
          y: (e.clientY - rect.top - vp.y) / vp.scale,
        };
        const hit = findAnnotationAtPoint(Array.from(annotations.value.values()), point, ERASER_HIT_RADIUS / vp.scale);
        if (hit) void removeAnnotationFromClient(hit.id);
        return;
      }

      if (annotationTool === 'text') {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('.tool-rail, .top-bar, .snapshot-panel, .context-menu, .command-palette')) return;
        e.preventDefault();
        e.stopPropagation();
        if (textDraftRef.current) {
          commitTextDraft();
          return;
        }
        activeNodeId.value = null;
        clearSelection();
        const rect = container.getBoundingClientRect();
        const vp = viewport.value;
        setTextDraft({
          x: (e.clientX - rect.left - vp.x) / vp.scale,
          y: (e.clientY - rect.top - vp.y) / vp.scale,
          value: '',
          color: ink,
        });
        return;
      }

      if (annotationTool === 'pen') {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('.tool-rail, .top-bar, .snapshot-panel, .context-menu, .command-palette')) return;
        e.preventDefault();
        e.stopPropagation();
        // Pointer capture skips native focus transfer. Give shortcuts back to the board.
        container.focus({ preventScroll: true });
        activeNodeId.value = null;
        clearSelection();
        isAnnotating.current = true;
        penInk.current = ink;
        const rect = container.getBoundingClientRect();
        const vp = viewport.value;
        const point = {
          x: (e.clientX - rect.left - vp.x) / vp.scale,
          y: (e.clientY - rect.top - vp.y) / vp.scale,
        };
        annotationPoints.current = [point];
        penPrefix.current = annotationPath([point]);
        penPath.current?.setAttribute('d', `${penPrefix.current} l 0 0`);
        container.setPointerCapture(e.pointerId);
        return;
      }

      if (e.target !== container) return;

      // Pan tool / held Space: usePanZoom owns this drag.
      if (isPanModeActive() || e.button === 1 || e.button === 2) {
        if (!e.shiftKey && !lassoRef.current) {
          activeNodeId.value = null;
          clearSelection();
        }
        return;
      }

      // Select tool: plain background drag draws the lasso. A sub-threshold
      // drag (a click) falls through in handlePointerUp and clears selection.
      e.preventDefault();
      e.stopPropagation();
      startLasso(e);
    },
    [annotationTool, ink, containerRef, commitTextDraft, setTextDraft, startLasso],
  );

  // A pointer over a ballot or slider can disclose a private answer.
  const hideCursor = useCallback(() => {
    lastPointerScreen.current = null;
    reportHumanCursor(null);
  }, []);

  // Trackpad pans and zooms move the world under a motionless pointer — no
  // pointermove fires — so other tabs would watch this cursor drift to a stale
  // world point while this tab navigates. Re-derive the world position from
  // the last screen point on every viewport change (throttled by the store).
  // Hit-test only after the world transform has reached the DOM.
  useLayoutEffect(() => {
    const screen = lastPointerScreen.current;
    const container = containerRef.current;
    if (!screen || !container) return;
    if (document.elementFromPoint(screen.x, screen.y)?.closest('[data-card-app]')) return hideCursor();
    const rect = container.getBoundingClientRect();
    reportHumanCursor({
      x: (screen.x - rect.left - v.x) / v.scale,
      y: (screen.y - rect.top - v.y) / v.scale,
    });
  }, [v, hideCursor]);

  const handlePointerMove = useCallback(
    (e: PointerEvent) => {
      // Human presence (phase 8): other tabs see this pointer in world space.
      {
        const container = containerRef.current;
        if (e.target instanceof Element && e.target.closest('[data-card-app]')) hideCursor();
        else if (container) {
          lastPointerScreen.current = { x: e.clientX, y: e.clientY };
          const rect = container.getBoundingClientRect();
          const vp = viewport.value;
          reportHumanCursor({
            x: (e.clientX - rect.left - vp.x) / vp.scale,
            y: (e.clientY - rect.top - vp.y) / vp.scale,
          });
        }
      }
      if (isAnnotating.current) {
        const container = containerRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const vp = viewport.value;
        const points = annotationPoints.current;
        const before = points.length;
        const samples = e.getCoalescedEvents?.();
        for (const sample of samples?.length ? samples : [e]) {
          const point = {
            x: (sample.clientX - rect.left - vp.x) / vp.scale,
            y: (sample.clientY - rect.top - vp.y) / vp.scale,
          };
          const previous = points.at(-1)!;
          if (Math.hypot(point.x - previous.x, point.y - previous.y) * vp.scale >= 1) points.push(point);
        }
        if (points.length !== before) {
          // Only the last curve can change tangent when the next pen sample arrives.
          const last = points.length - 1;
          penPrefix.current += annotationPath(points, Math.max(1, before - 1), last);
          penPath.current?.setAttribute('d', penPrefix.current + annotationPath(points, last));
        }
        return;
      }

      if (!isLassoing.current || !lassoRef.current) return;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const updated = {
        ...lassoRef.current,
        currentX: e.clientX - rect.left,
        currentY: e.clientY - rect.top,
      };
      lassoRef.current = updated;
      setLasso(updated);
    },
    [containerRef],
  );

  const handlePointerUp = useCallback((e: PointerEvent) => {
    if (isAnnotating.current) {
      isAnnotating.current = false;
      const points = annotationPoints.current;
      annotationPoints.current = [];
      const container = containerRef.current;
      if (container && points.length) {
        const rect = container.getBoundingClientRect();
        const vp = viewport.value;
        const end = { x: (e.clientX - rect.left - vp.x) / vp.scale, y: (e.clientY - rect.top - vp.y) / vp.scale };
        const last = points.at(-1)!;
        // Round caps render a zero-length segment as a handwriting dot.
        if (points.length === 1 || last.x !== end.x || last.y !== end.y) points.push(end);
        const id = crypto.randomUUID();
        const stroke = { id, path: annotationPath(points), board: boardIncarnation, color: penInk.current };
        setPendingInk((ink) => [...ink, stroke]);
        void createAnnotationFromClient({ id, points, color: stroke.color, width: ANNOTATION_WIDTH }).then(({ ok }) => {
          if (!ok) setPendingInk((ink) => ink.filter((s) => s.id !== id));
        });
      }
      penPath.current?.removeAttribute('d');
      if (container?.hasPointerCapture(e.pointerId)) {
        container.releasePointerCapture(e.pointerId);
      }
      return;
    }

    const current = lassoRef.current;
    if (!isLassoing.current || !current) return;
    isLassoing.current = false;
    lassoRef.current = null;

    // Compute lasso rectangle in screen space
    const minX = Math.min(current.startX, current.currentX);
    const maxX = Math.max(current.startX, current.currentX);
    const minY = Math.min(current.startY, current.currentY);
    const maxY = Math.max(current.startY, current.currentY);

    // Both a background click and an empty drag must leave Delete with no target.
    activeNodeId.value = null;
    clearSelection();
    const area = containerRef.current?.getBoundingClientRect();
    if (area && worldRef.current && (maxX - minX > 5 || maxY - minY > 5)) {
      // Use the painted size: a folded frame is only a chip, and its mounted
      // children have no layout box. Stored geometry is for expanding again.
      const hits: string[] = [];
      // Only WorldNode shells own IDs. Rendered Markdown can contain matching descendants.
      const shells = ':scope > div > .group-chip, :scope > div > .canvas-node-owner > .canvas-node';
      for (const card of worldRef.current.querySelectorAll<HTMLElement>(shells)) {
        const box = card.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        if (
          box.right > area.left + minX &&
          box.left < area.left + maxX &&
          box.bottom > area.top + minY &&
          box.top < area.top + maxY
        ) {
          hits.push(card.dataset.nodeId!);
        }
      }
      if (hits.length > 0) {
        selectNodes(hits);
      }
    }

    setLasso(null);
  }, []);

  // A cancelled pointer (OS gesture, lost capture) abandons the stroke or lasso
  // without committing it; otherwise the flags stay set and block pan and wheel.
  const handlePointerCancel = useCallback(() => {
    if (!isAnnotating.current && !isLassoing.current) return;
    isAnnotating.current = false;
    annotationPoints.current = [];
    penPath.current?.removeAttribute('d');
    isLassoing.current = false;
    lassoRef.current = null;
    setLasso(null);
  }, []);

  useEffect(() => {
    if (annotationMode) return;
    if (!isAnnotating.current && !textDraft) return;
    isAnnotating.current = false;
    annotationPoints.current = [];
    penPath.current?.removeAttribute('d');
    setTextDraft(null);
  }, [annotationMode, setTextDraft, textDraft]);

  useEffect(() => {
    if (annotationTool !== 'text' && textDraft) setTextDraft(null);
  }, [annotationTool, setTextDraft, textDraft]);

  // ── Drag-to-connect (item 15): the target lights up under the cursor,
  // Esc cancels, L asks for a label on release. ──
  useEffect(() => {
    const nodeAt = (wx: number, wy: number, exceptId: string): string | null => {
      let hit: string | null = null;
      for (const node of nodes.value.values()) {
        if (node.id === exceptId || node.type === 'group') continue;
        if (groupContents.value && !groupContents.value.has(node.id)) continue;
        if (
          wx >= node.position.x &&
          wx <= node.position.x + node.size.width &&
          wy >= node.position.y &&
          wy <= node.position.y + node.size.height
        ) {
          hit = node.id;
        }
      }
      return hit;
    };

    function handleMove(e: PointerEvent) {
      if (!draggingEdge.value) return;
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const v = viewport.value;
      const cursorX = (e.clientX - rect.left - v.x) / v.scale;
      const cursorY = (e.clientY - rect.top - v.y) / v.scale;
      draggingEdge.value = {
        ...draggingEdge.value,
        cursorX,
        cursorY,
        targetId: nodeAt(cursorX, cursorY, draggingEdge.value.fromId),
      };
    }

    function handleUp() {
      const drag = draggingEdge.value;
      if (!drag) return;
      draggingEdge.value = null;
      const targetId = drag.targetId;
      if (!targetId) return;
      if (drag.withLabel) {
        // In-canvas prompt — `window.prompt` is a silent no-op in embedded
        // panes (the L-labelled connect just dropped the label there).
        // Cancelling still creates the edge, unlabelled, like prompt-cancel did.
        // Not after a board switch: cards created with explicit IDs can repeat on another board.
        const incarnation = boardIncarnation;
        void askText('Edge label', 'label text').then((label) => {
          if (incarnation !== boardIncarnation) return;
          createEdgeFromClient(drag.fromId, targetId, 'relation', label ?? undefined);
        });
        return;
      }
      createEdgeFromClient(drag.fromId, targetId, 'relation', undefined);
    }

    function handleKey(e: KeyboardEvent) {
      const drag = draggingEdge.value;
      if (!drag) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        draggingEdge.value = null;
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        draggingEdge.value = { ...drag, withLabel: !drag.withLabel };
      }
    }

    function handleCancel() {
      draggingEdge.value = null;
    }

    document.addEventListener('pointermove', handleMove);
    document.addEventListener('pointerup', handleUp);
    document.addEventListener('pointercancel', handleCancel);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointermove', handleMove);
      document.removeEventListener('pointerup', handleUp);
      document.removeEventListener('pointercancel', handleCancel);
      document.removeEventListener('keydown', handleKey);
    };
  }, [containerRef]);

  // ── Double-click on background → open node creation menu ──
  const handleDblClick = useCallback(
    (e: MouseEvent) => {
      if (annotationMode) return;
      const container = containerRef.current;
      if (!container || e.target !== container || !onCanvasContextMenu) return;
      const rect = container.getBoundingClientRect();
      const v = viewport.value;
      const wx = (e.clientX - rect.left - v.x) / v.scale;
      const wy = (e.clientY - rect.top - v.y) / v.scale;
      onCanvasContextMenu(e, wx, wy);
    },
    [annotationMode, containerRef, onCanvasContextMenu],
  );

  const handleContextMenu = useCallback((e: MouseEvent) => {
    // usePanZoom distinguishes a background right-click from a right-drag
    // on release. Suppress the native menu on both press and release.
    e.preventDefault();
  }, []);

  // Internal native drags (selected node text, links inside rendered
  // markdown) re-enter this same container as drops and mint webpage nodes
  // from card text (0.5.1 Amp finding D). Kill them at the source — external
  // drags never fire a local dragstart, so file/URL import is untouched.
  // Editable elements keep their native drag (text drag inside an editor).
  const handleDragStart = useCallback((e: DragEvent) => {
    if (isEditableElement(e.target instanceof Element ? e.target : null)) return;
    e.preventDefault();
  }, []);

  // ── Drag-and-drop files from filesystem ──
  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault();
    if (isReadOnlyBoard()) return;
    dropCounter.current++;
    if (e.dataTransfer?.types.includes('Files') || hasUrlPayload(e.dataTransfer)) {
      setDropActive(true);
    }
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    dropCounter.current--;
    if (dropCounter.current <= 0) {
      dropCounter.current = 0;
      setDropActive(false);
    }
  }, []);

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      e.preventDefault();
      if (isReadOnlyBoard()) return;
      setDropActive(false);
      dropCounter.current = 0;

      const container = containerRef.current;
      if (!container || !e.dataTransfer) return;

      const rect = container.getBoundingClientRect();
      const vp = viewport.value;
      const baseWx = (e.clientX - rect.left - vp.x) / vp.scale;
      const baseWy = (e.clientY - rect.top - vp.y) / vp.scale;

      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0) {
        const urls = getTransferUrls(e.dataTransfer);
        await createWebpageNodes(urls, baseWx, baseWy);
        return;
      }
      await importFiles(files, baseWx, baseWy);
    },
    [containerRef, createWebpageNodes],
  );

  useEffect(() => {
    // A second paste can arrive before the first card reaches this tab's layout.
    const pending = new Set<CanvasPlacementRect & { boardId: string }>();
    const handlePaste = async (e: ClipboardEvent) => {
      const data = e.clipboardData;
      if (!data || e.defaultPrevented || isReadOnlyBoard() || expandedNodeId.value) return;
      if (!boardsLoaded.value || !activeBoardId.value || browsingMemory.value) return;
      if (isEditableElement(e.target instanceof Element ? e.target : null)) return;
      if (isEditableElement(document.activeElement)) return;
      if (document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"], .shortcut-overlay-backdrop'))
        return;
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const vp = viewport.value;
      const point = lastPointerScreen.current;
      const inside =
        point && point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom;
      const x = ((inside ? point.x - rect.left : rect.width / 2) - vp.x) / vp.scale;
      const y = ((inside ? point.y - rect.top : rect.height / 2) - vp.y) / vp.scale;

      const images = clipboardImages(data);
      if (images.length) {
        e.preventDefault();
        return importFiles(images, x, y);
      }
      const source = data.getData('text/markdown');
      const markdown = source.trim() ? source : '';
      const text = markdown || data.getData('text/plain');
      const uriList = data.getData('text/uri-list').replace(/^#.*$/gm, '').trim();
      const urls = markdown ? [] : extractUrlsFromText(uriList || text, true);
      if (!urls.length && !text.trim()) return;
      e.preventDefault();
      if (urls.length) return createWebpageNodes(urls, x, y);
      const boardId = activeBoardId.value;
      const size = { width: 520, height: 360 };
      const position = { x: x - size.width / 2, y: y - size.height / 2 };
      const obstacles = [...nodes.value.values(), ...[...pending].filter((p) => p.boardId === boardId)];
      let blocker = findBlocker(position, size.width, size.height, obstacles, 24);
      while (blocker) {
        position.y = blocker.position.y + blocker.size.height + 24;
        blocker = findBlocker(position, size.width, size.height, obstacles, 24);
      }
      const reservation = { boardId, position, size };
      pending.add(reservation);
      try {
        const note = await createNodeFromClient({
          type: 'markdown',
          title: 'Pasted note',
          content: text,
          ...position,
          ...size,
          expectedBoardId: boardId,
        });
        if (!note.id || activeBoardId.value !== boardId) return;
        offerSplit(boardId, note.id, text);
        // Keep the title visible even when zoom makes the note taller than the canvas.
        const visibleHeight = Math.min(size.height * vp.scale, rect.height - 48);
        const overflow = vp.y + position.y * vp.scale + visibleHeight - rect.height;
        if (position.y > y - size.height / 2 && overflow > 0 && viewport.value === vp) {
          commitViewport({ ...vp, y: vp.y - overflow - 24 }, { recordHistory: false });
        }
        await cardsArrived([note.id]);
      } finally {
        pending.delete(reservation);
      }
    };

    document.addEventListener('paste', handlePaste);
    return () => {
      document.removeEventListener('paste', handlePaste);
    };
  }, [containerRef, createWebpageNodes]);

  // Do NOT sort by zIndex here — CSS z-index handles visual stacking. Sorting would
  // reorder DOM children when bringToFront() changes zIndex, causing browsers to
  // detach/reattach iframe elements (which forces them to reload/reconnect).
  // Group nodes render first (behind) so they serve as visual containers.
  const mounted = useRef({ epoch: canvasInteractionEpoch.value, ids: new Set<string>() });
  if (mounted.current.epoch !== canvasInteractionEpoch.value)
    mounted.current = { epoch: canvasInteractionEpoch.value, ids: new Set() };
  for (const id of mounted.current.ids) if (!nodes.value.has(id)) mounted.current.ids.delete(id);
  const collapsed = hiddenByCollapsedGroup.value;
  const worldNodes = getRenderableWorldNodes(
    nodes.value.values(),
    expandedNodeId.value,
    new Set([...collapsed.keys()].filter((id) => !mounted.current.ids.has(id))),
  );
  for (const node of worldNodes) mounted.current.ids.add(node.id);
  const lowestZ = worldNodes.reduce((lowest, node) => Math.min(lowest, Math.floor(node.zIndex)), 0);
  const highestZ = worldNodes.reduce((highest, node) => Math.max(highest, Math.ceil(node.zIndex)), 0);
  // Keep group-body hit order without changing the frames' visual stacking.
  const hitOffset = highestZ - lowestZ + 3;
  const dropTarget = dragDropTarget.value;
  const dropTargetGroup = dropTarget ? nodes.value.get(dropTarget.groupId) : undefined;
  const draggedNode = dropTarget ? nodes.value.get(dropTarget.nodeId) : undefined;

  // Compute lasso overlay rect in screen space
  let lassoStyle: Record<string, string> | null = null;
  if (lasso) {
    const l = Math.min(lasso.startX, lasso.currentX);
    const t = Math.min(lasso.startY, lasso.currentY);
    const w = Math.abs(lasso.currentX - lasso.startX);
    const h = Math.abs(lasso.currentY - lasso.startY);
    lassoStyle = {
      position: 'absolute',
      left: `${l}px`,
      top: `${t}px`,
      width: `${w}px`,
      height: `${h}px`,
      pointerEvents: 'none',
    };
  }

  return (
    <div
      class={`canvas-viewport${isPanModeActive() ? ' pan-mode' : ''}${canvasTool.value === 'connect' ? ' connect-mode' : ''}`}
      ref={containerRef}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerOver={(e) => {
        if (e.target instanceof Element && e.target.closest('[data-card-app]')) hideCursor();
      }}
      onPointerLeave={hideCursor}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
      onContextMenu={handleContextMenu}
      onDblClick={handleDblClick}
      onDragStart={handleDragStart}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        // The camera owns scrolling. Hidden permits native focus/resize scroll,
        // adding an untracked offset underneath our viewport transform.
        overflow: 'clip',
        cursor:
          annotationTool === 'eraser'
            ? 'cell'
            : annotationTool === 'text'
              ? 'text'
              : annotationMode || draggingEdge.value || isLassoing.current || canvasTool.value === 'connect'
                ? 'crosshair'
                : isPanModeActive()
                  ? 'grab'
                  : 'default',
      }}
    >
      {/* Scale the complete spatial world proportionally, including iframe
          contents. CSS zoom changes embedded viewport semantics in WebKit. */}
      <div
        ref={worldRef}
        class="canvas-world"
        style={{
          transform: `matrix(${v.scale}, 0, 0, ${v.scale}, ${v.x}, ${v.y})`,
          transformOrigin: '0 0',
          '--node-port-z': lowestZ - 1,
          '--node-hit-offset': hitOffset,
          '--edge-line-z': lowestZ - hitOffset - 1,
          position: 'absolute',
          top: 0,
          left: 0,
        }}
      >
        <ScopeFenceLayer />
        <IntentLayer />
        <AgentPresenceLayer />
        <HumanPresenceLayer />
        {edgeLayer}
        <GroupOutsideLinks />
        {draggingEdge.value && (
          <div
            class="edge-hint-pill"
            data-testid="edge-hint"
            style={{ left: `${draggingEdge.value.cursorX + 14}px`, top: `${draggingEdge.value.cursorY + 14}px` }}
          >
            <span class="edge-hint-main">
              {draggingEdge.value.targetId ? 'release to connect' : 'drag onto a card'}
            </span>
            <span class="edge-hint-keys">
              esc cancels · L labels{draggingEdge.value.withLabel ? ' · label on' : ''}
            </span>
          </div>
        )}
        {dropTarget && dropTargetGroup && draggedNode && (
          <div
            class="drop-pill"
            data-testid="drop-pill"
            style={{
              left: `${draggedNode.position.x}px`,
              top: `${draggedNode.position.y + draggedNode.size.height + 10}px`,
            }}
          >
            <span class="drop-pill-text">
              {dropTarget.mode === 'add'
                ? `release to add to ${String(dropTargetGroup.data.title ?? 'group')}`
                : `release to remove from ${String(dropTargetGroup.data.title ?? 'group')}`}
            </span>
            <span class="drop-pill-hint">{dropTarget.mode === 'add' ? 'esc keeps it out' : 'esc keeps it in'}</span>
          </div>
        )}
        <AnnotationLayer annotations={Array.from(annotations.value.values())} />
        {(annotationTool === 'pen' || pendingInk.length > 0) && (
          <svg
            class="pen-preview"
            aria-hidden="true"
            fill="none"
            stroke={annotationPaint(isAnnotating.current ? penInk.current : ink)}
            stroke-width={ANNOTATION_WIDTH}
            stroke-linecap="round"
            stroke-linejoin="round"
            opacity="0.9"
          >
            <path ref={penPath} />
            {pendingInk.filter(waitingForLayout).map((s) => (
              <path key={s.id} d={s.path} stroke={annotationPaint(s.color)} />
            ))}
          </svg>
        )}
        {worldNodes.map((node) => (
          <WorldNode
            key={node.id}
            node={node}
            hidden={collapsed.has(node.id) || (groupContents.value !== null && !groupContents.value.has(node.id))}
            onContextMenu={onNodeContextMenu}
          />
        ))}
        {/* Snap alignment guide lines */}
        {activeGuides.value && (
          <svg
            class="snap-guides-svg"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              overflow: 'visible',
            }}
          >
            {activeGuides.value.map((g, i) =>
              g.axis === 'x' ? (
                <line key={i} x1={g.pos} y1={g.from - 20} x2={g.pos} y2={g.to + 20} class="snap-guide-line" />
              ) : (
                <line key={i} x1={g.from - 20} y1={g.pos} x2={g.to + 20} y2={g.pos} class="snap-guide-line" />
              ),
            )}
          </svg>
        )}
      </div>
      {annotationMode && (
        <div
          class={`annotation-capture-layer${annotationTool === 'eraser' ? ' erasing' : ''}${annotationTool === 'text' ? ' text' : ''}`}
          aria-hidden="true"
        />
      )}
      {textDraft && (
        <input
          class="annotation-text-input"
          value={textDraft.value}
          ref={focusTextInput}
          style={{
            left: `${textDraft.x * v.scale + v.x}px`,
            top: `${textDraft.y * v.scale + v.y}px`,
            fontSize: `${TEXT_ANNOTATION_WIDTH * v.scale}px`,
            color: annotationPaint(textDraft.color),
          }}
          onInput={(e) => setTextDraft({ ...textDraft, value: (e.target as HTMLInputElement).value })}
          onBlur={commitTextDraft}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              commitTextDraft();
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setTextDraft(null);
            }
          }}
        />
      )}
      <NearPinLayer />
      <NearPinCard />
      {lassoStyle && <div class="lasso-rect" style={lassoStyle} />}
      {dropActive && (
        <div class="drop-zone-overlay">
          <div class="drop-zone-indicator">
            <div class="drop-zone-icon">+</div>
            <div class="drop-zone-label">Drop files or URLs to add to canvas</div>
          </div>
        </div>
      )}
    </div>
  );
}
