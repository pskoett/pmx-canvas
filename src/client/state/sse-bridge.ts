import { findOpenCanvasPosition } from '../utils/placement.js';
import { refreshKnowledge } from './knowledge-store';
import { applyWorkspaceSettings } from './workspace-settings';
import { cameraSchema, tourStopSchema } from '../../shared/tour.js';
import { restoreImages, WorkbenchImages } from '../../shared/workbench-images.js';
import { applyTourExit, applyTourStep, ownsCamera, playStop, presenting, recordingCamera } from './presentation';
import {
  bindPortalVisit,
  boxLayoutRevision,
  isBoxWorkbench,
  isHostedWorkbench,
  isTouchDevice,
  keepsOwnCamera,
  observeBoxLayout,
  visitBoard,
  workbenchFetch,
} from './workbench-transport';
import { normalizeExtAppToolResult } from '../utils/ext-app-tool-result.js';
import type { CanvasAnnotation, CanvasEdge, CanvasNodeGeometry, CanvasNodeState, NodeActor } from '../types';
import {
  activeNodeId,
  addEdge,
  addNode,
  applyServerCanvasLayout,
  applyServerNodeGeometry,
  axSurfaceState,
  bringToFront,
  cancelViewportAnimation,
  canvasTheme,
  connectionStatus,
  contextPinsRevision,
  contextPinsPendingWrites,
  refreshContextPins,
  replaceContextPinsFromServer,
  edges,
  focusNode,
  frameForTouch,
  hasInitialServerLayout,
  nodes,
  replaceViewport,
  removeEdge,
  removeNode,
  restoreLayout,
  sessionId,
  traceEnabled,
  updateNodeData,
  workbenchConnectionEpoch,
  reconnectAttempt,
  reconnectDelay,
  resetCanvasInteractionState,
} from './canvas-store';
import {
  activeBoardId,
  applyBoards,
  beginPortalVisit,
  boardGeneration,
  boardIncarnation,
  catalogEpoch,
  connectBoardCatalog,
  loadBoards,
  memoryGraphRevision,
  setBoardSwitchHandler,
} from './boards-store';
import { applyContextStatus, refreshContextStatus } from './context-status-store';
import { refreshContextChip } from './context-chip-store';
import {
  fetchAxSurfaceState,
  fetchCanvasState,
  boxViewport,
  reportClientViewportSize,
  requestJson,
  tabAgentKey,
  updateViewportFromClient,
} from './intent-bridge';
import { agentActivity, applyPresenceSnapshot, sessionActive } from './presence-store';
import {
  applyHumanSnapshot,
  BOX_CURSOR_INTERVAL_MS,
  humanClientId,
  socketActive,
  presenceId,
  startHumanPresence,
  stopHumanPresence,
} from './human-store';
import type { HumanPresenceSnapshot } from '../../shared/human-presence.js';
import {
  activityLens,
  applySessionReceipt,
  dismissSessionReceipt,
  handoffPlan,
  overviewDrafts,
  pausedHandoffs,
  peerMessagesRevision,
  refreshTimeline,
} from './session-store';
import { initSessionThemeOverride, themeOverrideActive } from './theme-override';
import { DEFAULT_POSITIONS, makeNodeState } from './node-factory';
import { invalidateTokenCache } from '../theme/tokens';
import { resetAttentionBridge, resetAttentionStream, syncAttentionFromSse } from './attention-bridge';
import { dissolveIntent, resetIntents, settleIntent, upsertIntent } from './intent-store';
import type { PmxAxIntent } from '../../shared/ax-intent.js';
import type { AgentPresenceSnapshot } from '../../shared/agent-presence.js';
import { isCanvasTheme } from '../../shared/themes.js';

let eventSource: EventSource | null = null;
let savedLayout: Map<string, Partial<CanvasNodeState>> | null = null;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

// ── Proxy-safe polling transport ──────────────────────────────
// Some proxies (e.g. the Amp orb portal) buffer streaming responses and only
// flush them on close, so the SSE stream delivers NOTHING — the connection
// "opens" (headers pass through) but no event ever arrives. Fallback: if the
// stream produces no event at all within the watchdog window, switch to
// polling GET /api/workbench/poll, which returns buffered events (or a full
// connect snapshot) as a completed response as soon as an event arrives. The same
// EVENT_HANDLERS map serves both transports. `?transport=poll` forces polling
// from the start; `?transport=sse` disables the fallback.
const SSE_FIRST_EVENT_WATCHDOG_MS = 3000;
const POLL_INTERVAL_MS = 2000;
const POLL_WAIT_MS = 1000;
const POLL_LIVE_INTERVAL_MS = 80;
const POLL_ERROR_INTERVAL_MS = 5000;
// Bound headers AND body, including host transports that ignore AbortSignal.
const POLL_REQUEST_TIMEOUT_MS = 10000;
let pollingMode = false;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollAbort: AbortController | null = null;
let pollSeq: number | string | null = null;
let pollGeneration = 0;
let sseFirstEventWatchdog: ReturnType<typeof setTimeout> | null = null;

export function forcedTransport(): 'poll' | 'sse' | null {
  if (isHostedWorkbench() || visitBoard) return 'poll';
  if (typeof location === 'undefined' || typeof window === 'undefined') return null;
  if (document.documentElement.hasAttribute('data-personal-box')) return 'poll';
  const value = new URLSearchParams(location.search).get('transport');
  if (value === 'poll' || value === 'sse') return value;
  // Amp orbs: the portal proxy buffers SSE, so auto mode burns the 3s
  // watchdog before falling back — and on slow proxy days that trips the
  // boot modal. The server stamps the orb flag into the page (canvasSpaHtml);
  // go straight to the transport that works there. `?transport=sse` above
  // still overrides for diagnosis.
  if ((window as Window & { __PMX_AMP_ORB?: unknown }).__PMX_AMP_ORB === true) return 'poll';
  return null;
}

// A thread prompt node names its streaming response in `_activeResponseId`, so
// deltas and completions route into its turns instead of a separate node. The
// route lives in node data, not a client map: a reconnect snapshot carries it
// for a stream still in flight, and a restarted server drops it from a dead one.
function threadForResponse(responseNodeId: string): CanvasNodeState | undefined {
  for (const node of nodes.value.values()) {
    if (node.data._activeResponseId === responseNodeId && Array.isArray(node.data.turns)) return node;
  }
  return undefined;
}

// ── Helpers ───────────────────────────────────────────────────

// D1: Simple string hash for deterministic node IDs (e.g. `md-${hashPath(path)}`).
// Uses Java's String.hashCode algorithm. Collisions are acceptable here — they
// just cause two paths to share a node slot (last-write-wins), which is benign
// for the canvas use case and keeps IDs stable across reconnects.
/** @internal — exported for testing */
export function hashPath(path: string): string {
  let h = 0;
  for (let i = 0; i < path.length; i++) {
    h = ((h << 5) - h + path.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

function applyLayoutOverrides(node: CanvasNodeState): CanvasNodeState {
  if (!savedLayout) return node;
  const overrides = savedLayout.get(node.id);
  if (!overrides) return node;
  return {
    ...node,
    position: overrides.position ?? node.position,
    size: overrides.size ?? node.size,
    collapsed: overrides.collapsed ?? node.collapsed,
    pinned: overrides.pinned ?? node.pinned,
  };
}

// Default geometry lives in the shared node factory (node-factory.ts); this
// wrapper just layers the connection-local saved-layout overrides on top.
function makeNode(id: string, type: CanvasNodeState['type'], data: Record<string, unknown>): CanvasNodeState {
  return applyLayoutOverrides(makeNodeState(id, type, data));
}

function getMarkdownPlacement(): { x: number; y: number } {
  return findOpenCanvasPosition([...nodes.value.values()], DEFAULT_POSITIONS.markdown.w, DEFAULT_POSITIONS.markdown.h);
}

// ── Node ensure helpers ───────────────────────────────────────
function ensureStatusNode(): void {
  const id = 'status-main';
  if (!nodes.value.has(id)) {
    addNode(makeNode(id, 'status', { phase: 'idle', message: '', elapsed: 0 }));
  }
}

function ensureMarkdownNode(path: string, title: string): void {
  const id = `md-${hashPath(path)}`;
  const existing = nodes.value.get(id);
  if (existing) {
    updateNodeData(id, { path, title });
    activeNodeId.value = id;
  } else {
    const placement = getMarkdownPlacement();
    const node = makeNode(id, 'markdown', { path, title, content: '', rendered: '' });
    node.position = placement;
    addNode(node);
    focusNode(id, { persistStacking: false });
  }
}

function ensureContextNode(cards: unknown[]): void {
  const id = 'context-main';
  const existing = nodes.value.get(id);
  if (existing) {
    updateNodeData(id, { cards });
  } else if (cards.length > 0) {
    const node = makeNode(id, 'context', { cards });
    addNode(node);
  }
}

function ensureMcpAppNode(data: Record<string, unknown>): void {
  const url = data.url as string;
  const id = `mcp-${hashPath(url)}`;
  const existing = nodes.value.get(id);
  if (existing) {
    updateNodeData(id, data);
  } else {
    addNode(makeNode(id, 'mcp-app', data));
    focusNode(id, { persistStacking: false });
  }
}

function ensureExtAppNode(data: Record<string, unknown>): void {
  const toolCallId = data.toolCallId as string;
  const eventNodeId = typeof data.nodeId === 'string' && data.nodeId.length > 0 ? data.nodeId : null;
  const id = eventNodeId ?? (toolCallId.startsWith('ext-app-') ? toolCallId : `ext-app-${toolCallId}`);
  const existing = nodes.value.get(id);
  if (existing) {
    updateNodeData(id, data);
    return;
  }

  // Check if there's already an ext-app node for the same server+tool still in
  // "loading" state (no toolResult yet). Reuse it instead of creating a duplicate.
  const serverName = data.serverName as string;
  const toolName = data.toolName as string;
  if (serverName && toolName) {
    for (const [existingId, n] of nodes.value.entries()) {
      if (
        n.type === 'mcp-app' &&
        n.data.mode === 'ext-app' &&
        n.data.serverName === serverName &&
        n.data.toolName === toolName &&
        !n.data.toolResult
      ) {
        // Reuse this node — update its data with the new toolCallId and html
        updateNodeData(existingId, { ...data });
        return;
      }
    }
  }

  // Use custom position/size if provided (chart nodes), otherwise offset from defaults
  const customX = data._x as number | undefined;
  const customY = data._y as number | undefined;
  const customW = data._width as number | undefined;
  const customH = data._height as number | undefined;
  const pos = DEFAULT_POSITIONS['mcp-app'];
  const width = customW ?? pos.w;
  const height = customH ?? pos.h;
  const autoPos =
    customX === undefined || customY === undefined
      ? findOpenCanvasPosition([...nodes.value.values()], width, height)
      : null;
  const node = applyLayoutOverrides(
    makeNodeState(
      id,
      'mcp-app',
      { mode: 'ext-app', ...data },
      {
        position: {
          x: customX ?? autoPos?.x ?? pos.x,
          y: customY ?? autoPos?.y ?? pos.y,
        },
        size: { width, height },
      },
    ),
  );
  addNode(node);
  focusNode(id, { recordHistory: false, persistStacking: false });
}

function findExtAppNodeId(toolCallId: string): string | null {
  const directId = toolCallId.startsWith('ext-app-') ? toolCallId : `ext-app-${toolCallId}`;
  if (nodes.value.has(directId)) return directId;
  const legacyDirectId = `ext-app-${toolCallId}`;
  if (legacyDirectId !== directId && nodes.value.has(legacyDirectId)) return legacyDirectId;
  for (const [nodeId, node] of nodes.value.entries()) {
    if (node.type === 'mcp-app' && node.data.mode === 'ext-app' && node.data.toolCallId === toolCallId) {
      return nodeId;
    }
  }
  return null;
}

function findExtAppEventNodeId(data: Record<string, unknown>): string | null {
  const eventNodeId = typeof data.nodeId === 'string' && data.nodeId.length > 0 ? data.nodeId : null;
  if (eventNodeId && nodes.value.has(eventNodeId)) return eventNodeId;
  if (typeof data.toolCallId !== 'string' || !data.toolCallId) return null;
  return findExtAppNodeId(data.toolCallId);
}

function findOnlyPendingExtAppNodeId(serverName: unknown, toolName: unknown): string | null {
  if (typeof serverName !== 'string' || !serverName) return null;
  if (typeof toolName !== 'string' || !toolName) return null;
  let matchId: string | null = null;
  for (const [nodeId, node] of nodes.value.entries()) {
    if (
      node.type === 'mcp-app' &&
      node.data.mode === 'ext-app' &&
      node.data.serverName === serverName &&
      node.data.toolName === toolName &&
      !node.data.toolResult
    ) {
      if (matchId) return null;
      matchId = nodeId;
    }
  }
  return matchId;
}

function ensureLedgerNode(summary: Record<string, unknown>): void {
  const id = 'ledger-main';
  const existing = nodes.value.get(id);
  if (existing) {
    updateNodeData(id, summary);
  } else {
    const node = makeNode(id, 'ledger', summary);
    node.collapsed = true;
    addNode(node);
  }
}

function applyCanvasTheme(theme: string): void {
  // Registry-driven: this is the ONLY path a server-side theme reaches the
  // browser (connected snapshot + theme-changed events) — a hardcoded subset
  // here silently drops themes on reload and breaks cross-tab sync.
  if (!isCanvasTheme(theme)) return;
  document.documentElement.setAttribute('data-theme', theme);
  invalidateTokenCache();
  if (canvasTheme.value !== theme) canvasTheme.value = theme;
}

function isCanvasNodeType(value: unknown): value is CanvasNodeState['type'] {
  return (
    value === 'markdown' ||
    value === 'mcp-app' ||
    value === 'webpage' ||
    value === 'json-render' ||
    value === 'graph' ||
    value === 'board' ||
    value === 'prompt' ||
    value === 'response' ||
    value === 'status' ||
    value === 'context' ||
    value === 'ledger' ||
    value === 'trace' ||
    value === 'file' ||
    value === 'diff' ||
    value === 'mermaid' ||
    value === 'image' ||
    value === 'html' ||
    value === 'group'
  );
}

function isCanvasEdgeType(value: unknown): value is CanvasEdge['type'] {
  return value === 'relation' || value === 'depends-on' || value === 'flow' || value === 'references';
}

function parseCanvasPosition(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== 'object') return null;
  const position = value as { x?: unknown; y?: unknown };
  if (typeof position.x !== 'number' || typeof position.y !== 'number') return null;
  return { x: position.x, y: position.y };
}

function parseCanvasSize(value: unknown): { width: number; height: number } | null {
  if (!value || typeof value !== 'object') return null;
  const size = value as { width?: unknown; height?: unknown };
  if (typeof size.width !== 'number' || typeof size.height !== 'number') return null;
  return { width: size.width, height: size.height };
}

function parseCanvasRect(value: unknown): { x: number; y: number; width: number; height: number } | null {
  const position = parseCanvasPosition(value);
  const size = parseCanvasSize(value);
  return position && size ? { ...position, ...size } : null;
}

function parseCanvasNode(raw: Record<string, unknown>): CanvasNodeState | null {
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (!isCanvasNodeType(raw.type)) return null;

  const position = parseCanvasPosition(raw.position);
  const size = parseCanvasSize(raw.size);
  if (!position || !size) return null;

  const data = raw.data && typeof raw.data === 'object' ? Object.fromEntries(Object.entries(raw.data)) : {};

  return {
    id: raw.id,
    type: raw.type,
    position,
    size,
    zIndex: typeof raw.zIndex === 'number' ? raw.zIndex : 1,
    collapsed: raw.collapsed === true,
    pinned: raw.pinned === true,
    ...(typeof raw.geometryRevision === 'number' && { geometryRevision: raw.geometryRevision }),
    contentRevision: typeof raw.contentRevision === 'number' ? raw.contentRevision : 0,
    linksRevision: typeof raw.linksRevision === 'number' ? raw.linksRevision : 0,
    ...(isActor(raw.createdBy) ? { createdBy: raw.createdBy } : {}),
    ...(isActor(raw.lastEditedBy) ? { lastEditedBy: raw.lastEditedBy } : {}),
    data,
  };
}

function isActor(value: unknown): value is NodeActor {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.actor === 'string' && typeof record.source === 'string';
}

function parseCanvasEdge(raw: Record<string, unknown>): CanvasEdge | null {
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.from !== 'string' || !raw.from) return null;
  if (typeof raw.to !== 'string' || !raw.to) return null;
  if (!isCanvasEdgeType(raw.type)) return null;

  return {
    id: raw.id,
    from: raw.from,
    to: raw.to,
    ...(typeof raw.toBoardId === 'string' ? { toBoardId: raw.toBoardId } : {}),
    type: raw.type,
    ...(typeof raw.kind === 'string' ? { kind: raw.kind } : {}),
    ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
    ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
    ...(raw.style === 'solid' || raw.style === 'dashed' || raw.style === 'dotted' ? { style: raw.style } : {}),
    ...(raw.animated === true ? { animated: true } : {}),
    ...(typeof raw.revision === 'number' ? { revision: raw.revision } : {}),
    ...(isActor(raw.changedBy) ? { changedBy: raw.changedBy } : {}),
    ...(typeof raw.changedAt === 'string' ? { changedAt: raw.changedAt } : {}),
    ...(isActor(raw.createdBy) ? { createdBy: raw.createdBy } : {}),
    ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
  };
}

function parseCanvasAnnotation(raw: Record<string, unknown>): CanvasAnnotation | null {
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (raw.type !== 'freehand' && raw.type !== 'text') return null;
  if (!Array.isArray(raw.points)) return null;
  const points = raw.points
    .map((point) => parseCanvasPosition(point))
    .filter((point): point is { x: number; y: number } => point !== null);
  const bounds = parseCanvasRect(raw.bounds);
  if (points.length < (raw.type === 'text' ? 1 : 2) || !bounds) return null;

  return {
    id: raw.id,
    type: raw.type,
    points,
    bounds,
    color: typeof raw.color === 'string' ? raw.color : '#f97316',
    width: typeof raw.width === 'number' ? raw.width : 4,
    ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
    ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  };
}

// ── SSE event handlers ───────────────────────────────────────

/**
 * Stale-SPA guard (0.4.5 report Finding W): a long-lived host panel keeps its
 * in-memory bundle across a daemon upgrade — SSE reconnects silently and the
 * old client renders none of the new release's behavior. The boot HTML stamps
 * the server version at page-serve time; when a `connected` frame reports a
 * DIFFERENT version, the server was upgraded under this page — reload once to
 * pick up the new bundle. Guarded per version so a broken stamp can't loop.
 */
const VERSION_RELOAD_KEY = 'pmx-canvas-version-reload';
function reloadIfServerUpgraded(serverVersion: unknown, bundleStamp: unknown): void {
  if (typeof window === 'undefined') return;
  const boot = window as Window & { __PMX_BOOT_SERVER_VERSION?: unknown; __PMX_BOOT_BUNDLE_STAMP?: unknown };
  const changed = (live: unknown, booted: unknown): boolean =>
    typeof live === 'string' &&
    live !== '' &&
    live !== 'unknown' &&
    typeof booted === 'string' &&
    booted !== '' &&
    booted !== 'unknown' &&
    live !== booted;
  // Version catches a package upgrade; the bundle stamp catches a dev
  // rebuild+restart, which never bumps the version — without it a long-lived
  // tab keeps stale JS through every roll and "reproduces" fixed bugs.
  if (!changed(serverVersion, boot.__PMX_BOOT_SERVER_VERSION) && !changed(bundleStamp, boot.__PMX_BOOT_BUNDLE_STAMP)) {
    return;
  }
  const marker = `${String(serverVersion)}::${String(bundleStamp)}`;
  try {
    if (window.sessionStorage.getItem(VERSION_RELOAD_KEY) === marker) return;
    window.sessionStorage.setItem(VERSION_RELOAD_KEY, marker);
  } catch {
    return; // No sessionStorage loop guard available — never risk a reload loop.
  }
  window.location.reload();
}

function handleAgentPresence(data: Record<string, unknown>): void {
  const previousTopWrite = agentActivity.value[0]?.id;
  applyPresenceSnapshot(data as Partial<AgentPresenceSnapshot>);
  // A new agent write moved the shared undo stack: refresh the panel's view
  // of it (history top + timeline) — cursor-only frames cost nothing.
  if (sessionActive.value && agentActivity.value[0]?.id !== previousTopWrite) void refreshTimeline();
}

function handleAgentSessionEnded(data: Record<string, unknown>): void {
  applySessionReceipt(data);
}

let boardResyncGeneration = 0;
type RecoveryEdits = {
  cards: Map<string, CanvasNodeState>;
  frames: Map<string, CanvasNodeGeometry>;
  boardRevision?: number;
};
let recoveryEdits: RecoveryEdits | null = null;
let pendingBoardLayout: Record<string, unknown> | null = null;

function handleHumanPresence(data: Record<string, unknown>): void {
  applyHumanSnapshot(data as Partial<HumanPresenceSnapshot>);
}

/**
 * The open board changed (this tab, another tab, or a restart): the canvas is
 * a different board now, so take its layout like a fresh connection would —
 * camera included — and drop what belonged to the old board.
 */
function resyncForBoardSwitch(initial: boolean): void {
  const pending = pendingBoardLayout;
  pendingBoardLayout = null;
  if (initial) {
    // Untagged initial fetches may already have supplied the layout. Tagged
    // SSE waits here for the first catalog to identify its owner.
    if (pending?.boardId === activeBoardId.value) handleCanvasLayoutUpdate(pending);
    return;
  }
  const generation = ++boardResyncGeneration;
  recoveryEdits = null;
  savedLayout = null;
  overviewDrafts.clear();
  handoffPlan.value = null;
  pausedHandoffs.value = new Map();
  hasInitialServerLayout.value = false;
  resetIntents();
  resetCanvasInteractionState();
  resetAttentionBridge();
  applyServerCanvasLayout({ nodes: [], edges: [] });
  if (pending?.boardId === activeBoardId.value) handleCanvasLayoutUpdate(pending);
  // Keep the change available when visiting another board, so its Open board
  // action can bring the person back to Undo. Home still clears board chrome.
  if (activeBoardId.value === null) dismissSessionReceipt();
  if (activityLens.value?.kind === 'receipt') activityLens.value = null;
  applyContextStatus({});
  axSurfaceState.value = null;
  void refreshAxSurface();
  void recoverCanvasLayout();
  const pinsAtRequest = contextPinsRevision;
  void requestJson<{ nodeIds?: unknown }>('fetchPinnedContext', '/api/canvas/pinned-context', {}).then((data) => {
    if (generation === boardResyncGeneration && pinsAtRequest === contextPinsRevision)
      handleContextPinsChanged({ nodeIds: data.nodeIds });
  });
}
setBoardSwitchHandler(resyncForBoardSwitch);

function handleConnected(data: Record<string, unknown>): void {
  memoryGraphRevision.value++;
  // A current connection authorizes catalogs from this server run. Old HTTP
  // continuations and buffered layouts cannot cross the snapshot boundary.
  boardResyncGeneration++;
  recoveryEdits = null;
  pendingBoardLayout = null;
  // The following snapshot is a fresh baseline, including lower revisions after
  // a restart/restore. Keep same-board editors and their text selections mounted.
  hasInitialServerLayout.value = false;
  if (typeof data.catalogEpoch === 'string') connectBoardCatalog(data.catalogEpoch);
  // A same-bundle daemon restart keeps drafts alive but rotates its human capability.
  // Install it before connect-time requests or presence heartbeats can write.
  if (!isHostedWorkbench() && typeof data.workbenchToken === 'string') {
    (window as Window & { __PMX_WORKBENCH_TOKEN?: string }).__PMX_WORKBENCH_TOKEN = data.workbenchToken;
  }
  sessionId.value = (data.sessionId as string) || '';
  applyWorkspaceSettings(data.workspaceSettings);
  connectionStatus.value = 'connected';
  // Hosted writes capture the active board. Load its identity before reporting
  // the viewport, rather than sending a spurious Home precondition on boot.
  void loadBoards().then(reportClientViewportSize);
  // Reconnect marker for holders of server-minted URLs (Finding S).
  workbenchConnectionEpoch.value += 1;
  peerMessagesRevision.value++;
  reloadIfServerUpgraded(data.version, data.bundleStamp);
  // Both transports send an ordered `agent-presence` connect snapshot, then
  // live frames. A separate HTTP read can arrive late and overwrite newer state.
  void refreshContextStatus();
  refreshContextChip();
  // Human collaborators (phase 8): announce this tab and read who else is here.
  // An `?agent=<key>` tab is an AGENT's view — it must not heartbeat a human
  // guest cursor (its writes already book as the agent).
  stopHumanPresence();
  if (!tabAgentKey && !isHostedWorkbench())
    startHumanPresence(typeof data.workbenchToken === 'string' ? data.workbenchToken : undefined);
  void requestJson<Partial<HumanPresenceSnapshot> | null>(
    'fetchHumanPresence',
    '/api/canvas/human-presence',
    null,
  ).then(applyHumanSnapshot);
  // The AX surface snapshot (work items, gates) likewise — it used to arrive
  // only on the first ax-state-changed, so a fresh load showed an empty
  // session panel while persisted work items existed.
  void refreshAxSurface().then(() => {
    if (sessionActive.value) void refreshTimeline();
  });
  // A ?theme= session override (host-default theming) wins over the
  // server-global theme for THIS client only.
  if (typeof data.theme === 'string' && !themeOverrideActive()) {
    applyCanvasTheme(data.theme);
  }
  if (data.ledgerSummary) {
    ensureLedgerNode(data.ledgerSummary as Record<string, unknown>);
  }
}

function handleWorkbenchOpen(data: Record<string, unknown>): void {
  // H6: Guard — path must be a string for node ID stability
  if (typeof data.path !== 'string' || !data.path) return;
  const path = data.path;
  const title = (typeof data.title === 'string' ? data.title : '') || path.split('/').pop() || 'Untitled';

  ensureMarkdownNode(path, title);
  if (data.ledgerSummary) {
    ensureLedgerNode(data.ledgerSummary as Record<string, unknown>);
  }
}

function handleCanvasStatus(data: Record<string, unknown>): void {
  ensureStatusNode();
  updateNodeData('status-main', {
    message: typeof data.message === 'string' ? data.message : String(data.message ?? ''),
    level: data.level ?? 'ok',
    source: data.source,
  });
}

function handleExecutionPhase(data: Record<string, unknown>): void {
  ensureStatusNode();
  updateNodeData('status-main', {
    phase: data.phase,
    detail: data.detail,
  });
}

function handleContextCards(data: Record<string, unknown>): void {
  const cards = (data.cards as unknown[]) ?? [];
  ensureContextNode(cards);
}

function handleMcpAppCandidate(data: Record<string, unknown>): void {
  // H6: Guard — url must be a string for hashPath and iframe src
  if (typeof data.url === 'string' && data.url) {
    ensureMcpAppNode({
      url: data.url,
      sourceServer: data.sourceServer,
      sourceTool: data.sourceTool,
      inferredType: data.inferredType,
      trustedDomain: data.trustedDomain,
      hostMode: data.hostMode ?? 'hosted',
    });
  }
}

function handleMcpAppHostSnapshot(data: Record<string, unknown>): void {
  // Update all existing MCP nodes with session state changes
  const sessions = (data.sessions as Array<Record<string, unknown>>) ?? [];
  for (const session of sessions) {
    const url = session.url as string;
    if (!url) continue;
    const id = `mcp-${hashPath(url)}`;
    if (nodes.value.has(id)) {
      updateNodeData(id, { sessionState: session.state, lastSeenAt: session.lastSeenAt });
    }
  }
}

function handleMcpAppHostFallback(data: Record<string, unknown>): void {
  // H6: Guard — url must be a string
  if (typeof data.url === 'string' && data.url) {
    const id = `mcp-${hashPath(data.url as string)}`;
    if (nodes.value.has(id)) {
      updateNodeData(id, { hostMode: 'fallback', fallbackReason: data.reasonCode });
    }
  }
}

function handleAuxOpen(data: Record<string, unknown>): void {
  // Track auxiliary tabs in the context node
  const id = 'context-main';
  const existing = nodes.value.get(id);
  if (!existing) return;
  const auxTabs = ((existing.data.auxTabs as unknown[]) ?? []).concat(data);
  updateNodeData(id, { auxTabs });
}

function handleAuxClose(data: Record<string, unknown>): void {
  const id = 'context-main';
  if (nodes.value.has(id)) {
    const mode = data.mode as string;
    if (mode === 'all') {
      updateNodeData(id, { auxTabs: [] });
    } else {
      const existing = nodes.value.get(id);
      if (!existing) return;
      const auxTabs = ((existing.data.auxTabs as Array<Record<string, unknown>>) ?? []).filter((t) => t.id !== data.id);
      updateNodeData(id, { auxTabs });
    }
  }
}

function handleAssistantComplete(data: Record<string, unknown>): void {
  ensureStatusNode();
  updateNodeData('status-main', {
    phase: 'idle',
    lastCompletion: {
      tokenCount: data.tokenCount,
      artifactCount: data.artifactCount,
    },
  });
}

function handleToolStart(data: Record<string, unknown>): void {
  ensureStatusNode();
  const current = nodes.value.get('status-main')?.data ?? {};
  updateNodeData('status-main', {
    phase: 'tooling',
    detail: `${data.name}`,
    activeTool: data.name,
    // What the tool interrupted, restored when it completes (a nested start keeps the outer one).
    beforeTool:
      current.phase === 'tooling' ? current.beforeTool : { phase: current.phase ?? 'idle', detail: current.detail },
  });
}

function handleToolComplete(_data: Record<string, unknown>): void {
  ensureStatusNode();
  const current = nodes.value.get('status-main')?.data ?? {};
  const before = (current.beforeTool ?? { phase: 'idle', detail: null }) as { phase: unknown; detail: unknown };
  updateNodeData('status-main', {
    activeTool: null,
    // A finished tool must not keep the card on "tooling" until some later phase frame.
    ...(current.phase === 'tooling' ? { phase: before.phase, detail: before.detail, beforeTool: undefined } : {}),
  });
}

function handleReviewState(data: Record<string, unknown>): void {
  const state = data.state as string;
  if (state === 'active' && data.path) {
    const id = `md-${hashPath(data.path as string)}`;
    if (nodes.value.has(id)) {
      updateNodeData(id, { reviewActive: true });
    }
  }
}

function handleExtAppOpen(data: Record<string, unknown>): void {
  if (typeof data.toolCallId !== 'string' || !data.toolCallId) return;
  ensureExtAppNode({
    toolCallId: data.toolCallId,
    ...(typeof data.nodeId === 'string' && data.nodeId.length > 0 ? { nodeId: data.nodeId } : {}),
    title: data.title,
    html: data.html,
    toolInput: data.toolInput,
    serverName: data.serverName,
    toolName: data.toolName,
    appSessionId: data.appSessionId,
    resourceUri: data.resourceUri,
    toolDefinition: data.toolDefinition,
    resourceMeta: data.resourceMeta,
    ...(data.sessionStatus !== undefined ? { sessionStatus: data.sessionStatus } : {}),
    ...(data.sessionError !== undefined ? { sessionError: data.sessionError } : {}),
    hostMode: 'hosted',
    trustedDomain: true,
    ...(data.chartConfig ? { chartConfig: data.chartConfig } : {}),
    // Custom position/size for chart nodes (passed through from canvas_add_chart)
    ...(typeof data.x === 'number' && { _x: data.x }),
    ...(typeof data.y === 'number' && { _y: data.y }),
    ...(typeof data.width === 'number' && { _width: data.width }),
    ...(typeof data.height === 'number' && { _height: data.height }),
  });
}

function handleExtAppUpdate(data: Record<string, unknown>): void {
  if (typeof data.toolCallId !== 'string' || !data.toolCallId) return;
  const id = findExtAppEventNodeId(data) ?? findOnlyPendingExtAppNodeId(data.serverName, data.toolName);
  if (!id) return;
  if (nodes.value.has(id)) {
    updateNodeData(id, { html: data.html });
  }
}

function handleExtAppResult(data: Record<string, unknown>): void {
  if (typeof data.toolCallId !== 'string' || !data.toolCallId) return;
  const id = findExtAppEventNodeId(data) ?? findOnlyPendingExtAppNodeId(data.serverName, data.toolName);
  if (!id) return;
  if (nodes.value.has(id)) {
    if (data.success === false) {
      removeNode(id);
      return;
    }
    updateNodeData(id, {
      toolResult: normalizeExtAppToolResult({
        result: data.result,
        success: typeof data.success === 'boolean' ? data.success : undefined,
        error: typeof data.error === 'string' ? data.error : undefined,
        content: typeof data.content === 'string' ? data.content : undefined,
        detailedContent: typeof data.detailedContent === 'string' ? data.detailedContent : undefined,
      }),
    });
  }
}

function handleSubagentStatus(data: Record<string, unknown>): void {
  ensureStatusNode();
  updateNodeData('status-main', {
    subagent: {
      state: data.state,
      name: data.agentDisplayName ?? data.agentName,
    },
  });
}

// ── Canvas prompt/response events ─────────────────────────────

function handleCanvasPromptCreated(data: Record<string, unknown>): void {
  const nodeId = data.nodeId as string;
  if (!nodeId) return;
  const text = (data.text as string) || '';
  const position = data.position as { x: number; y: number } | undefined;
  const parentNodeId = data.parentNodeId as string | undefined;
  const contextNodeIds = data.contextNodeIds as string[] | undefined;

  // If this is a thread reply (appended turn to existing node), just update its data
  if (data.threadNodeId && nodes.value.has(data.threadNodeId as string)) {
    const threadId = data.threadNodeId as string;
    const existing = nodes.value.get(threadId);
    if (!existing) return;
    const currentTurns = Array.isArray(existing.data.turns)
      ? [...(existing.data.turns as Array<Record<string, unknown>>)]
      : [];
    // Only add user turn if not already present (server may have added it)
    const lastTurn = currentTurns[currentTurns.length - 1];
    if (!lastTurn || lastTurn.role !== 'user' || lastTurn.text !== text) {
      currentTurns.push({ role: 'user', text, status: 'pending' });
    }
    updateNodeData(threadId, { turns: currentTurns, threadStatus: 'pending' });
    return;
  }

  if (!nodes.value.has(nodeId)) {
    const pos = position ?? DEFAULT_POSITIONS.prompt;
    addNode(
      applyLayoutOverrides(
        makeNodeState(
          nodeId,
          'prompt',
          {
            text,
            turns: text ? [{ role: 'user', text, status: 'pending' }] : [],
            threadStatus: text ? 'pending' : 'draft',
            status: text ? 'pending' : 'draft',
            parentNodeId,
            contextNodeIds,
          },
          { position: { x: pos.x, y: pos.y } },
        ),
      ),
    );
    focusNode(nodeId, { persistStacking: false });
  }

  // Add flow edge from parent → prompt if parent exists
  if (parentNodeId && nodes.value.has(parentNodeId)) {
    addEdge({
      id: `edge-${parentNodeId}-${nodeId}`,
      from: parentNodeId,
      to: nodeId,
      type: 'flow',
      style: 'dashed',
    });
  }
}

function handleCanvasPromptStatus(data: Record<string, unknown>): void {
  const nodeId = data.nodeId as string;
  const status = data.status as string;
  if (nodeId && nodes.value.has(nodeId)) {
    updateNodeData(nodeId, { status });
  }
}

function handleCanvasResponseStart(data: Record<string, unknown>): void {
  const responseNodeId = data.responseNodeId as string;
  const promptNodeId = data.promptNodeId as string;
  if (!responseNodeId) return;

  // Route response into thread node if prompt node has turns
  const promptNode = promptNodeId ? nodes.value.get(promptNodeId) : undefined;
  if (promptNode && Array.isArray(promptNode.data.turns)) {
    // Same routing as the server: a new response supersedes the active one.
    const currentTurns = (promptNode.data.turns as Array<Record<string, unknown>>).map((turn) =>
      turn.role === 'assistant' && turn.status === 'streaming' ? { ...turn, status: 'complete' } : turn,
    );
    currentTurns.push({ role: 'assistant', text: '', status: 'streaming', responseId: responseNodeId });
    updateNodeData(promptNodeId, {
      turns: currentTurns,
      threadStatus: 'streaming',
      _activeResponseId: responseNodeId,
    });
    focusNode(promptNodeId, { persistStacking: false });
    return;
  }

  // Fallback: create separate response node (for legacy prompt nodes without turns)
  const pos = promptNode
    ? { x: promptNode.position.x, y: promptNode.position.y + promptNode.size.height + 24 }
    : { x: DEFAULT_POSITIONS.response.x, y: DEFAULT_POSITIONS.response.y };

  if (!nodes.value.has(responseNodeId)) {
    addNode(
      applyLayoutOverrides(
        makeNodeState(
          responseNodeId,
          'response',
          { content: '', status: 'streaming', promptNodeId },
          { position: pos },
        ),
      ),
    );
  }

  // Animated flow edge from prompt → response
  if (promptNodeId) {
    addEdge({
      id: `edge-${promptNodeId}-${responseNodeId}`,
      from: promptNodeId,
      to: responseNodeId,
      type: 'flow',
      animated: true,
    });
  }

  focusNode(responseNodeId, { persistStacking: false });
}

function handleCanvasResponseDelta(data: Record<string, unknown>): void {
  const responseNodeId = data.responseNodeId as string;
  if (!responseNodeId) return;

  const threadNode = threadForResponse(responseNodeId);
  if (threadNode) {
    // Write to this response's own turn: a reply sent mid-stream is now the last turn.
    const currentTurns = (threadNode.data.turns as Array<Record<string, unknown>>).map((turn) =>
      turn.responseId === responseNodeId ? { ...turn, text: data.content as string, status: 'streaming' } : turn,
    );
    const threadStatus = threadNode.data.threadStatus === 'pending' ? 'pending' : 'streaming';
    updateNodeData(threadNode.id, { turns: currentTurns, threadStatus });
    return;
  }

  // Fallback: update standalone response node
  if (!nodes.value.has(responseNodeId)) return;
  updateNodeData(responseNodeId, {
    content: data.content as string,
    status: 'streaming',
  });
}

function handleCanvasResponseComplete(data: Record<string, unknown>): void {
  const responseNodeId = data.responseNodeId as string;
  if (!responseNodeId) return;

  const threadNode = threadForResponse(responseNodeId);
  if (threadNode) {
    const currentTurns = (threadNode.data.turns as Array<Record<string, unknown>>).map((turn) =>
      turn.responseId === responseNodeId ? { ...turn, text: data.content as string, status: 'complete' } : turn,
    );
    updateNodeData(threadNode.id, {
      turns: currentTurns,
      // A reply sent while this response streamed keeps the thread pending.
      threadStatus: threadNode.data.threadStatus === 'pending' ? 'pending' : 'answered',
      _activeResponseId: undefined,
    });
    return;
  }

  // Fallback: update standalone response node
  if (!nodes.value.has(responseNodeId)) return;
  updateNodeData(responseNodeId, {
    content: data.content as string,
    status: 'complete',
  });

  // Stop edge animation
  const node = nodes.value.get(responseNodeId);
  const promptNodeId = node?.data.promptNodeId as string | undefined;
  if (promptNodeId) {
    const edgeId = `edge-${promptNodeId}-${responseNodeId}`;
    const existingEdge = edges.value.get(edgeId);
    if (existingEdge) {
      removeEdge(edgeId);
      addEdge({ ...existingEdge, animated: false });
    }
  }
}

// ── Agent canvas tool events ──────────────────────────────────

function handleCanvasLayoutUpdate(data: Record<string, unknown>): void {
  // Even an inactive board can affect library links. This invalidates a read;
  // the ownership guards below still control applying the canvas snapshot.
  memoryGraphRevision.value++;
  const layout = data.layout as
    | {
        nodes?: Array<Record<string, unknown>>;
        edges?: Array<Record<string, unknown>>;
        annotations?: Array<Record<string, unknown>>;
        viewport?: Record<string, unknown>;
      }
    | undefined;
  if (!layout?.nodes) return;
  const pending = pendingBoardLayout;
  if (
    pending &&
    pending.boardId === data.boardId &&
    pending.catalogEpoch === data.catalogEpoch &&
    pending.boardGeneration === data.boardGeneration &&
    typeof data.geometryRevision === 'number'
  ) {
    if (Number(pending.geometryRevision) > data.geometryRevision) return;
    const prior = (pending.layout as { nodes: Record<string, unknown>[] }).nodes;
    const byId = new Map(prior.map((entry) => [entry.id, entry]));
    for (const entry of layout.nodes) {
      const frame = parseNodeGeometry(byId.get(entry.id));
      if (frame && frame.geometryRevision > data.geometryRevision) Object.assign(entry, frame);
    }
    if (typeof pending.boardRevision === 'number')
      data.boardRevision = Math.max(pending.boardRevision, Number(data.boardRevision ?? 0));
  }
  // Board IDs repeat on A → B → A and after restores. Only the accepted
  // activation may establish its camera/content baseline.
  if (typeof data.boardGeneration === 'number') {
    if (data.catalogEpoch !== catalogEpoch || (boardGeneration !== null && data.boardGeneration < boardGeneration))
      return;
    if (boardGeneration === null || data.boardGeneration > boardGeneration) {
      pendingBoardLayout = data;
      return;
    }
  }
  // The server sends a switched board's layout before boards-changed. Do not
  // mount it under the previous owner, even when card IDs happen to match.
  if (data.boardId !== undefined && data.boardId !== activeBoardId.value) {
    pendingBoardLayout = data;
    return;
  }
  recoveryEdits = null;
  const shouldApplyViewport = !hasInitialServerLayout.value;
  hasInitialServerLayout.value = true;

  const serverNodes = layout.nodes.map(parseCanvasNode).filter((node): node is CanvasNodeState => node !== null);
  let retainedGeometry = false;
  for (const node of serverNodes) {
    if (typeof data.geometryRevision === 'number') node.geometryRevision ??= data.geometryRevision;
    const current = !shouldApplyViewport && nodes.value.get(node.id);
    if (current && node.geometryRevision !== undefined && (current.geometryRevision ?? -1) > node.geometryRevision) {
      const { position, size, zIndex, collapsed, geometryRevision } = current;
      Object.assign(node, { position, size, zIndex, collapsed, geometryRevision });
      retainedGeometry = true;
    }
  }
  if (isBoxWorkbench() && typeof data.boardId === 'string' && typeof data.boardRevision === 'number')
    observeBoxLayout(
      data.boardId,
      shouldApplyViewport ? data.boardRevision : Math.max(data.boardRevision, boxLayoutRevision() ?? 0),
      serverNodes,
    );
  const serverEdges = Array.isArray(layout.edges)
    ? layout.edges.map(parseCanvasEdge).filter((edge): edge is CanvasEdge => edge !== null)
    : Array.from(edges.value.values());
  const serverAnnotations = Array.isArray(layout.annotations)
    ? layout.annotations
        .map(parseCanvasAnnotation)
        .filter((annotation): annotation is CanvasAnnotation => annotation !== null)
    : undefined;
  const nextViewport = layout.viewport
    ? {
        x: typeof layout.viewport.x === 'number' ? layout.viewport.x : 0,
        y: typeof layout.viewport.y === 'number' ? layout.viewport.y : 0,
        scale: typeof layout.viewport.scale === 'number' ? layout.viewport.scale : 1,
      }
    : undefined;

  // Routine node/layout broadcasts do not replace the camera, so must not
  // interrupt a focus animation either (view.focus also emits a layout).
  if (shouldApplyViewport) cancelViewportAnimation();
  const ownCamera = shouldApplyViewport ? boxViewport() : undefined;
  applyServerCanvasLayout(
    {
      ...(nextViewport ? { viewport: ownCamera || nextViewport } : {}),
      nodes: serverNodes,
      edges: serverEdges,
      ...(serverAnnotations ? { annotations: serverAnnotations } : {}),
    },
    { applyViewport: shouldApplyViewport },
  );
  if (shouldApplyViewport && !ownCamera && isTouchDevice() && keepsOwnCamera()) frameForTouch();

  syncAttentionFromSse({
    event: 'canvas-layout-update',
    data: retainedGeometry ? { ...data, layout: { ...layout, nodes: serverNodes } } : data,
  });
  // Content changes move the brief's size and can clip it (debounced, so a burst fetches once).
  refreshContextChip(1_000);
}

function isOlderNode(node: CanvasNodeState, current: { contentRevision?: unknown; linksRevision?: unknown }): boolean {
  return (
    (node.contentRevision ?? 0) < Number(current.contentRevision ?? 0) ||
    (node.linksRevision ?? 0) < Number(current.linksRevision ?? 0)
  );
}

function targetsCurrentLayout(
  data: Record<string, unknown>,
  updatePending: (entry: Record<string, unknown>) => Record<string, unknown>,
): boolean {
  const forActivation =
    (typeof data.boardGeneration !== 'number' ||
      (data.catalogEpoch === catalogEpoch && data.boardGeneration === boardGeneration)) &&
    (data.boardId === undefined || data.boardId === activeBoardId.value);
  if (!forActivation) {
    // A switched board's layout may still wait for its catalog. Keep it current.
    const pending = pendingBoardLayout?.layout as { nodes?: Array<Record<string, unknown>> } | undefined;
    if (
      pending?.nodes &&
      pendingBoardLayout?.boardId === data.boardId &&
      pendingBoardLayout?.catalogEpoch === data.catalogEpoch &&
      pendingBoardLayout?.boardGeneration === data.boardGeneration
    ) {
      pending.nodes = pending.nodes.map((entry) => {
        const next = updatePending(entry);
        if (next !== entry && typeof data.boardRevision === 'number' && pendingBoardLayout)
          pendingBoardLayout.boardRevision = Math.max(
            Number(pendingBoardLayout.boardRevision ?? 0),
            data.boardRevision,
          );
        return next;
      });
    }
  }
  return forActivation;
}

function advanceRecoveryRevision(revision: unknown): void {
  if (recoveryEdits && typeof revision === 'number')
    recoveryEdits.boardRevision = Math.max(recoveryEdits.boardRevision ?? 0, revision);
}

function handleCanvasNodeUpdate(data: Record<string, unknown>): void {
  memoryGraphRevision.value++;
  const node =
    data.node && typeof data.node === 'object' ? parseCanvasNode(data.node as Record<string, unknown>) : null;
  if (!node) return;
  if (
    !targetsCurrentLayout(data, (entry) =>
      entry.id === node.id && !isOlderNode(node, entry)
        ? {
            ...entry,
            data: node.data,
            contentRevision: node.contentRevision,
            linksRevision: node.linksRevision,
            lastEditedBy: node.lastEditedBy,
          }
        : entry,
    )
  )
    return;
  const current = hasInitialServerLayout.value ? nodes.value.get(node.id) : undefined;
  const previous = recoveryEdits?.cards.get(node.id) ?? current;
  if (previous && isOlderNode(node, previous)) return;
  if (isBoxWorkbench() && typeof data.boardId === 'string' && typeof data.boardRevision === 'number')
    observeBoxLayout(data.boardId, data.boardRevision, node);
  const missing =
    !current ||
    current.type !== node.type ||
    current.data.parentGroup !== node.data.parentGroup ||
    (node.type === 'group' && JSON.stringify(current.data.children) !== JSON.stringify(node.data.children));
  if (missing) void recoverCanvasLayout();
  recoveryEdits?.cards.set(node.id, node);
  advanceRecoveryRevision(data.boardRevision);
  if (missing) return;
  // The server kept the frame. Preserve local geometry, including a held drag.
  nodes.value = new Map(nodes.value).set(node.id, {
    ...node,
    position: current.position,
    size: current.size,
    zIndex: current.zIndex,
    collapsed: current.collapsed,
    geometryRevision: current.geometryRevision,
  });
  syncAttentionFromSse({ event: 'canvas-node-update', data });
  refreshContextChip(1_000);
}

function parseNodeGeometry(value: unknown): CanvasNodeGeometry | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const { id, zIndex, collapsed, geometryRevision } = raw;
  const position = parseCanvasPosition(raw.position);
  const size = parseCanvasSize(raw.size);
  if (typeof id !== 'string' || !position || !size || typeof zIndex !== 'number' || typeof collapsed !== 'boolean')
    return null;
  if (typeof geometryRevision !== 'number') return null;
  return { id, position, size, zIndex, collapsed, geometryRevision };
}

/** Moves, resizes and raises carry only the changed card frames. Apply them as a layout would. */
function handleCanvasGeometryUpdate(data: Record<string, unknown>): void {
  const parsed = (Array.isArray(data.nodes) ? data.nodes : [])
    .map(parseNodeGeometry)
    .filter((frame): frame is CanvasNodeGeometry => frame !== null);
  const byId = new Map(parsed.map((frame) => [frame.id, frame]));
  if (
    !targetsCurrentLayout(data, (entry) => {
      const frame = byId.get(String(entry.id));
      return frame &&
        frame.geometryRevision > Number(entry.geometryRevision ?? pendingBoardLayout?.geometryRevision ?? -1)
        ? { ...entry, ...frame }
        : entry;
    })
  )
    return;
  const frames = parsed.filter(
    (frame) =>
      frame.geometryRevision >
      Math.max(
        nodes.value.get(frame.id)?.geometryRevision ?? -1,
        recoveryEdits?.frames.get(frame.id)?.geometryRevision ?? -1,
      ),
  );
  if (!frames.length) return;
  const missing = !hasInitialServerLayout.value || frames.some((frame) => !nodes.value.has(frame.id));
  if (missing) void recoverCanvasLayout();
  // The read may predate these frames, so they apply over it, the unknown card's included.
  if (recoveryEdits) {
    for (const frame of frames) recoveryEdits.frames.set(frame.id, frame);
    advanceRecoveryRevision(data.boardRevision);
  }
  if (missing) return;
  if (isBoxWorkbench() && typeof data.boardId === 'string' && typeof data.boardRevision === 'number')
    for (const frame of frames)
      observeBoxLayout(data.boardId, data.boardRevision, { ...nodes.value.get(frame.id)!, ...frame });
  applyServerNodeGeometry(frames);
  syncAttentionFromSse({ event: 'canvas-geometry-update', data: { ...data, nodes: frames } });
}

/** A stream can outpace a board read. Share the read and fold in edits received while it ran. */
async function recoverCanvasLayout(): Promise<void> {
  if (recoveryEdits) return;
  const boardId = activeBoardId.value;
  const edits: RecoveryEdits = {
    cards: new Map<string, CanvasNodeState>(),
    frames: new Map<string, CanvasNodeGeometry>(),
  };
  recoveryEdits = edits;
  for (let attempt = 0; attempt < 2; attempt++) {
    const layout = await fetchCanvasState(boardId);
    if (recoveryEdits !== edits || boardId !== activeBoardId.value) return;
    if (!Array.isArray(layout.nodes)) continue;
    layout.nodes = layout.nodes.map((entry: Record<string, unknown>) => {
      const edit = edits.cards.get(String(entry.id));
      const buffered = edits.frames.get(String(entry.id));
      const frame =
        buffered && buffered.geometryRevision > Number(entry.geometryRevision ?? layout.geometryRevision ?? -1)
          ? buffered
          : undefined;
      if (!edit || isOlderNode(edit, entry)) return frame ? { ...entry, ...frame } : entry;
      // The snapshot owns geometry, which may have changed after the edit.
      return {
        ...entry,
        ...frame,
        data: edit.data,
        contentRevision: edit.contentRevision,
        linksRevision: edit.linksRevision,
        lastEditedBy: edit.lastEditedBy,
      };
    });
    handleCanvasLayoutUpdate({
      layout,
      boardId,
      boardRevision:
        edits.boardRevision === undefined
          ? layout.boardRevision
          : Math.max(Number(layout.boardRevision ?? 0), edits.boardRevision),
      geometryRevision: layout.geometryRevision,
    });
    return;
  }
  recoveryEdits = null;
}

function reconnectDelayMs(attempt: number): number {
  if (attempt <= 1) return 500;
  if (attempt === 2) return 1000;
  return Math.min(2500, 1500 + (attempt - 3) * 500);
}

function handleCanvasFocusNode(data: Record<string, unknown>): void {
  if (ownsCamera()) return;
  const nodeId = data.nodeId as string;
  if (nodeId && nodes.value.has(nodeId)) {
    if (data.noPan === true) {
      bringToFront(nodeId, false);
      return;
    }
    focusNode(nodeId, { persistStacking: false });
  }
}

function handleCanvasViewportUpdate(data: Record<string, unknown>): void {
  if (keepsOwnCamera()) return;
  // A delayed echo of this tab's earlier commit must not cancel its newer gesture.
  if (ownsCamera() || data.clientId === humanClientId) return;
  const viewport = data.viewport as Record<string, unknown> | undefined;
  if (!viewport) return;
  const x = typeof viewport.x === 'number' ? viewport.x : 0;
  const y = typeof viewport.y === 'number' ? viewport.y : 0;
  const scale = typeof viewport.scale === 'number' ? viewport.scale : 1;
  // The catalog may still be holding the initial layout. Its older camera
  // must not overwrite this later event when the board identity arrives.
  const pendingLayout = pendingBoardLayout?.layout as Record<string, unknown> | undefined;
  if (pendingLayout) {
    pendingBoardLayout = { ...pendingBoardLayout, layout: { ...pendingLayout, viewport: { x, y, scale } } };
  }
  cancelViewportAnimation();
  replaceViewport({ x, y, scale });
}

// Tour steps and camera moves animate locally; a deterministic capture owns
// its camera outright and ignores both.
function handleCanvasTourStep(data: Record<string, unknown>): void {
  applyTourStep(data);
}

function handleCanvasTourExit(data: Record<string, unknown>): void {
  applyTourExit(data);
}

function handleCanvasCameraMove(data: Record<string, unknown>): void {
  if (recordingCamera.value) return;
  const stop = tourStopSchema.safeParse(data.stop);
  if (!stop.success) return;
  try {
    // The presentation camera is local; otherwise the end camera becomes the
    // board viewport — unrecorded, so a camera move is never an undo step.
    playStop(
      stop.data,
      presenting.value
        ? undefined
        : (end) => {
            void updateViewportFromClient(end, { recordHistory: false });
          },
    );
  } catch {
    // Target not in this tab's layout yet: take the server's resolved camera.
    const fallback = cameraSchema.safeParse(data.viewport);
    if (!fallback.success) return;
    cancelViewportAnimation();
    replaceViewport(fallback.data);
  }
}

function handleContextUsage(data: Record<string, unknown>): void {
  const id = 'context-main';
  const existing = nodes.value.get(id);
  if (existing) {
    updateNodeData(id, {
      currentTokens: data.currentTokens,
      tokenLimit: data.tokenLimit,
      messagesLength: data.messagesLength,
      utilization: data.utilization,
      nearLimit: data.nearLimit,
    });
  }
}

function handleTraceState(data: Record<string, unknown>): void {
  traceEnabled.value = data.enabled === true;
}

function handleThemeChanged(data: Record<string, unknown>): void {
  if (typeof data.theme === 'string' && !themeOverrideActive()) {
    applyCanvasTheme(data.theme);
  }
}

function handleContextPinsChanged(data: Record<string, unknown>): void {
  memoryGraphRevision.value++;
  const nodeIds = Array.isArray(data.nodeIds) ? data.nodeIds.filter((id): id is string => typeof id === 'string') : [];
  if (contextPinsPendingWrites === 0) replaceContextPinsFromServer(nodeIds);
  syncAttentionFromSse({ event: 'context-pins-changed', data });
  void refreshContextStatus();
  refreshContextChip();
}

function handleContextStatusChanged(): void {
  void refreshContextStatus();
  refreshContextChip();
}

// AX state changes arrive as per-primitive deltas; rather than reduce them, treat
// the event as a "something changed" signal and re-fetch the full compact snapshot
// (debounced). The snapshot feeds AX-enabled surfaces (HtmlNode/McpAppNode push it
// into their iframes), so authored boards reflect the live work queue / focus.
let axRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let axRefreshSequence = 0;
async function refreshAxSurface(): Promise<void> {
  const sequence = ++axRefreshSequence;
  const generation = boardResyncGeneration;
  const state = await fetchAxSurfaceState();
  if (sequence === axRefreshSequence && generation === boardResyncGeneration) axSurfaceState.value = state;
}

function handleAxStateChanged(): void {
  if (axRefreshTimer) clearTimeout(axRefreshTimer);
  // Invalidate any in-flight read before the debounced replacement starts.
  axRefreshSequence += 1;
  axRefreshTimer = setTimeout(() => {
    axRefreshTimer = null;
    void refreshAxSurface();
    // The session panel's timeline — only worth fetching while it is mounted.
    if (sessionActive.value) void refreshTimeline();
  }, 150);
}

// ── Ghost Cursor of Intent ────────────────────────────────────
function handleAxIntent(data: Record<string, unknown>): void {
  const intent = data.intent as PmxAxIntent | undefined;
  // Require a numeric `expiresAt`: the client-side TTL prune backstop
  // (intent-store) compares `expiresAt <= now`, so a frame missing it would never
  // be pruned if its `clear` frame were dropped. The server always sets it, so this
  // only rejects a malformed frame — keeping the backstop's guarantee real.
  if (
    !intent ||
    typeof intent.id !== 'string' ||
    typeof intent.kind !== 'string' ||
    typeof intent.expiresAt !== 'number'
  )
    return;
  upsertIntent(intent);
}

function handleAxIntentClear(data: Record<string, unknown>): void {
  const id = typeof data.id === 'string' ? data.id : '';
  if (!id) return;
  if (data.settled === true) {
    settleIntent(id, typeof data.nodeId === 'string' ? data.nodeId : undefined);
  } else {
    dissolveIntent(id);
  }
}

// ── SSE connection ────────────────────────────────────────────
/** @internal — exported for testing */
export const EVENT_HANDLERS: Record<string, (data: Record<string, unknown>) => void> = {
  connected: handleConnected,
  'workbench-open': handleWorkbenchOpen,
  'canvas-status': handleCanvasStatus,
  'execution-phase': handleExecutionPhase,
  'context-cards': handleContextCards,
  'mcp-app-candidate': handleMcpAppCandidate,
  'mcp-app-host-snapshot': handleMcpAppHostSnapshot,
  'mcp-app-host-fallback': handleMcpAppHostFallback,
  'aux-open': handleAuxOpen,
  'aux-close': handleAuxClose,
  'assistant-complete': handleAssistantComplete,
  'tool-start': handleToolStart,
  'tool-complete': handleToolComplete,
  'review-state': handleReviewState,
  'subagent-status': handleSubagentStatus,
  'ext-app-open': handleExtAppOpen,
  'ext-app-update': handleExtAppUpdate,
  'ext-app-result': handleExtAppResult,
  'context-pins-changed': handleContextPinsChanged,
  'context-status-changed': handleContextStatusChanged,
  'knowledge-changed': () => void refreshKnowledge(),
  'lifecycle-changed': () => void refreshKnowledge(),
  'boards-changed': (data) => {
    applyBoards(data);
    refreshContextChip();
  },
  'canvas-layout-update': handleCanvasLayoutUpdate,
  'canvas-node-update': handleCanvasNodeUpdate,
  'canvas-geometry-update': handleCanvasGeometryUpdate,
  'canvas-focus-node': handleCanvasFocusNode,
  'canvas-viewport-update': handleCanvasViewportUpdate,
  'canvas-tour-step': handleCanvasTourStep,
  'canvas-tour-exit': handleCanvasTourExit,
  'canvas-camera-move': handleCanvasCameraMove,
  'context-usage': handleContextUsage,
  'trace-state': handleTraceState,
  'theme-changed': handleThemeChanged,
  'settings-changed': (data) => applyWorkspaceSettings(data.workspaceSettings),
  'canvas-prompt-created': handleCanvasPromptCreated,
  'canvas-prompt-status': handleCanvasPromptStatus,
  'canvas-response-start': handleCanvasResponseStart,
  'canvas-response-delta': handleCanvasResponseDelta,
  'canvas-response-complete': handleCanvasResponseComplete,
  'ax-state-changed': handleAxStateChanged,
  'ax-event-created': handleAxStateChanged,
  'peer-messages-changed': () => {
    peerMessagesRevision.value++;
  },
  'ax-intent': handleAxIntent,
  'ax-intent-clear': handleAxIntentClear,
  'agent-presence': handleAgentPresence,
  'human-presence': handleHumanPresence,
  'agent-session-ended': handleAgentSessionEnded,
};

/** Dispatch one event (from either transport) through the shared handler map. */
function dispatchWorkbenchEvent(event: string, payload: unknown): void {
  const handler = EVENT_HANDLERS[event as keyof typeof EVENT_HANDLERS];
  if (!handler) return;
  // The map's handlers each declare their own payload type; over the wire the
  // payload is untyped JSON either way (SSE previously passed JSON.parse output
  // straight in). The double cast states that honestly without `any`.
  const invoke = handler as unknown as (value: unknown) => void;
  try {
    invoke(payload);
  } catch (err) {
    console.warn(`[sse-bridge] Handler for "${event}" failed:`, err);
  }
}

/**
 * Polling transport loop. Each response is short-lived, so it flushes through
 * any buffering proxy. Snapshot responses (fresh client / server restart /
 * ring eviction) carry the same event list an SSE connect sends, so replaying
 * them through the handlers matches existing reconnect semantics.
 */
function startPollingTransport(): () => void {
  let images = new WorkbenchImages();
  pollingMode = true;
  pollGeneration += 1;
  const generation = pollGeneration;
  pollAbort?.abort();
  const controller = new AbortController();
  pollAbort = controller;
  // MCP-app polls are host tool calls, not direct HTTP requests. Keep their
  // existing cadence; HTTP clients can park one request until an event arrives.
  const longPolling = !isHostedWorkbench();
  connectionStatus.value = 'connecting';
  // Server-run identity from the last poll response. The event seq counter
  // restarts at 0 on every server boot, so a cursor from a previous run can
  // look "usable" to a new run and silently skip its earlier events.
  let lastPollSessionId: string | null = null;
  let presenceVersion: string | undefined;
  let dispatchedOnce = false;
  let refreshGeneration = 0;
  if (isBoxWorkbench())
    window.addEventListener(
      'pmx-box-refresh',
      () => {
        refreshGeneration++;
        pollSeq = null;
      },
      { signal: controller.signal },
    );

  const pollOnce = async (): Promise<void> => {
    if (generation !== pollGeneration) return;
    const requestController = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const params = new URLSearchParams();
      if (socketActive()) params.set('cursorStream', '1');
      if (pollSeq !== null) {
        params.set('since', String(pollSeq));
        if (presenceVersion) params.set('presence', presenceVersion);
        if (longPolling) params.set('waitMs', String(POLL_WAIT_MS));
      }
      const sid = sessionId.value;
      if (sid) params.set('session', sid);
      const query = params.toString();
      const refreshAtRequest = refreshGeneration;
      const viewAtRequest = boardIncarnation;
      const pinsAtRequest = contextPinsRevision;
      const started = performance.now();
      const body = await Promise.race([
        (async () => {
          const response = await workbenchFetch(`/api/workbench/poll${query ? `?${query}` : ''}`, {
            headers: {
              'X-PMX-Images': [...images.entries.keys()].join(','),
              ...(presenceVersion &&
                presenceId.peek() !== humanClientId && { 'X-PMX-Presence-Client': presenceId.peek() }),
            },
            signal: AbortSignal.any([controller.signal, requestController.signal]),
          });
          const role = response.headers.get('X-PMX-Board-Role');
          if (
            isBoxWorkbench() &&
            (response.status === 401 ||
              response.status === 403 ||
              (role && role !== document.documentElement.dataset.boardRole))
          ) {
            controller.abort();
            location.reload();
          }
          if (!response.ok) throw new Error(`poll failed with HTTP ${response.status}`);
          return (await response.json()) as {
            ok: boolean;
            seq: number | string;
            presence?: string;
            snapshot: boolean;
            sessionId?: string;
            events: Array<{ event: string; payload: unknown }>;
          };
        })(),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => {
            requestController.abort();
            reject(new Error('poll request timed out'));
          }, POLL_REQUEST_TIMEOUT_MS);
        }),
      ]);
      if (generation !== pollGeneration) return;
      if (isBoxWorkbench() && (viewAtRequest !== boardIncarnation || refreshGeneration !== refreshAtRequest)) {
        pollSeq = null;
        pollTimer = setTimeout(() => void pollOnce(), 0);
        return;
      }
      if (!body.ok) throw new Error('poll returned ok: false');
      const priorSession = lastPollSessionId;
      lastPollSessionId = body.sessionId ?? null;
      if (priorSession !== null && body.sessionId && priorSession !== body.sessionId && !body.snapshot) {
        // The server identity changed under our cursor (restart): a non-snapshot
        // batch may have silently skipped the new run's earlier events. Discard
        // it, drop the cursor, and re-poll immediately for a full snapshot.
        pollSeq = null;
        pollTimer = setTimeout(() => void pollOnce(), 0);
        return;
      }
      if (body.snapshot && dispatchedOnce) {
        // A mid-polling snapshot (ring eviction or server restart) replaces
        // client state wholesale — run the same per-connection resets an SSE
        // reconnect performs so in-flight stream routes and transient state
        // from the previous window can't leak (H5 orphan class).
        savedLayout = restoreLayout();
        hasInitialServerLayout.value = false;
        resetAttentionStream();
        resetIntents();
      }
      // A poll may have captured pins before a newer human click or write acknowledgement.
      // Skip only those pin frames, then read the canonical set so peer changes and server
      // normalization still arrive even though the event cursor advances past the old batch.
      const acceptPins = pinsAtRequest === contextPinsRevision && contextPinsPendingWrites === 0;
      let skippedPins = false;
      // Full layouts in a buffered poll can predate an HTTP refresh. Replaying
      // an obsolete empty layout would detach a live editor before its card
      // reappears. Keep the last snapshot across bookkeeping frames only:
      // commands (focus, tours, deltas, etc.) still need their preceding layout.
      // A later layout also contains every node frame before it.
      const supersededLayouts = new Set<(typeof body.events)[number]>();
      if (!body.snapshot && hasInitialServerLayout.value) {
        let superseded: Array<(typeof body.events)[number]> = [];
        for (const entry of body.events) {
          const data = entry.payload as Record<string, unknown>;
          const sameActivation =
            data.catalogEpoch === catalogEpoch &&
            data.boardGeneration === boardGeneration &&
            (entry.event === 'boards-changed' ? data.activeBoardId : data.boardId) === activeBoardId.value;
          if (entry.event === 'canvas-layout-update' && sameActivation) {
            for (const earlier of superseded) supersededLayouts.add(earlier);
            superseded = [entry];
          } else if (
            (entry.event === 'canvas-node-update' || entry.event === 'canvas-geometry-update') &&
            sameActivation
          ) {
            superseded.push(entry);
          } else if (
            !(entry.event === 'boards-changed' && sameActivation) &&
            !['agent-presence', 'human-presence', 'ax-intent', 'ax-intent-clear'].includes(entry.event)
          ) {
            superseded = [];
          }
        }
      }
      for (const entry of body.events) {
        if (supersededLayouts.has(entry)) continue;
        if (entry.event === 'context-pins-changed' && !acceptPins) {
          skippedPins = true;
          continue;
        }
        if (entry.event === 'canvas-layout-update' || entry.event === 'canvas-node-update')
          restoreImages(entry.payload as Record<string, unknown>, images);
        dispatchWorkbenchEvent(entry.event, entry.payload);
      }
      if (skippedPins) {
        void refreshContextPins();
        void refreshContextStatus();
        refreshContextChip();
      }
      dispatchedOnce = true;
      pollSeq = body.seq;
      // Count network time toward the send interval during Box cursor movement.
      // Editors get a snapshot every poll; owners get events only on changes.
      const presenceChanged = body.presence
        ? body.presence !== presenceVersion
        : isBoxWorkbench() && body.events.some((entry) => entry.event === 'human-presence');
      presenceVersion = body.presence;
      reconnectAttempt.value = 0;
      reconnectDelay.value = 0;
      connectionStatus.value = 'connected';
      const delay = presenceChanged
        ? Math.max(0, BOX_CURSOR_INTERVAL_MS - (performance.now() - started))
        : longPolling
          ? POLL_LIVE_INTERVAL_MS
          : POLL_INTERVAL_MS;
      pollTimer = setTimeout(() => void pollOnce(), delay);
    } catch (err) {
      if (generation !== pollGeneration) return;
      console.warn('[sse-bridge] poll transport error:', err);
      images = new WorkbenchImages();
      connectionStatus.value = 'disconnected';
      reconnectAttempt.value += 1;
      reconnectDelay.value = POLL_ERROR_INTERVAL_MS;
      pollTimer = setTimeout(() => void pollOnce(), POLL_ERROR_INTERVAL_MS);
    } finally {
      clearTimeout(deadline);
    }
  };
  void pollOnce();

  return disconnectTransport;
}

/**
 * Tear down whichever transport is live NOW: the current EventSource (which a
 * reconnect or the watchdog may have replaced since connectSSE returned), a
 * pending reconnect, the watchdog, and polling.
 */
function disconnectTransport(): void {
  stopHumanPresence();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sseFirstEventWatchdog) {
    clearTimeout(sseFirstEventWatchdog);
    sseFirstEventWatchdog = null;
  }
  pollGeneration += 1;
  pollingMode = false;
  pollSeq = null;
  pollAbort?.abort();
  pollAbort = null;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  eventSource?.close();
  eventSource = null;
}

export function reconnectPortal(): void {
  disconnectTransport();
  resetCanvasInteractionState();
  resetAttentionBridge();
  applyServerCanvasLayout({ nodes: [], edges: [] });
  beginPortalVisit();
  bindPortalVisit();
  connectSSE();
}

export function connectSSE(): () => void {
  boardResyncGeneration++;
  recoveryEdits = null;
  pendingBoardLayout = null;
  // Host-default theming: a ?theme= param applies before the first server
  // frame so an embedding host panel never flashes the server-global theme.
  initSessionThemeOverride(applyCanvasTheme);
  savedLayout = restoreLayout();
  hasInitialServerLayout.value = false;
  resetAttentionStream();
  resetIntents();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  const transport = forcedTransport();
  if (transport === 'poll' || pollingMode) {
    return startPollingTransport();
  }

  const sid = sessionId.value;
  const images = new WorkbenchImages();
  const url = `/api/workbench/events?images=1${sid ? `&session=${sid}` : ''}`;
  connectionStatus.value = 'connecting';

  const source = new EventSource(url);
  eventSource = source;

  // Proxy detection: a buffered stream "opens" (headers pass through) but never
  // delivers a single event — not even the immediate `connected` frame. Key the
  // watchdog on the FIRST EVENT, not onopen.
  let gotFirstEvent = false;
  if (sseFirstEventWatchdog) clearTimeout(sseFirstEventWatchdog);
  sseFirstEventWatchdog = null;
  if (transport !== 'sse') {
    sseFirstEventWatchdog = setTimeout(() => {
      sseFirstEventWatchdog = null;
      if (gotFirstEvent || eventSource !== source) return;
      console.warn('[sse-bridge] No SSE event within watchdog window — switching to polling transport.');
      // Give the bootstrap card a fresh deadline for the fallback transport so
      // the "did not finish booting" modal doesn't fire while polling is
      // already recovering the boot (the inline bootstrap script listens).
      window.dispatchEvent(new Event('pmx-canvas-boot-extend'));
      source.close();
      eventSource = null;
      startPollingTransport();
    }, SSE_FIRST_EVENT_WATCHDOG_MS);
  }

  for (const [event] of Object.entries(EVENT_HANDLERS)) {
    source.addEventListener(event, (e) => {
      if (eventSource !== source) return;
      gotFirstEvent = true;
      try {
        const payload = JSON.parse((e as MessageEvent).data);
        if (event === 'canvas-layout-update' || event === 'canvas-node-update') restoreImages(payload, images);
        dispatchWorkbenchEvent(event, payload);
      } catch (err) {
        // H5: Surface malformed SSE data during debugging instead of silently swallowing
        console.warn(`[sse-bridge] Failed to parse "${event}" event:`, err);
        if (eventSource === source) {
          source.close();
          eventSource = null;
          startPollingTransport();
        }
      }
    });
  }

  source.onopen = () => {
    if (eventSource !== source) return;
    reconnectAttempts = 0;
    reconnectAttempt.value = 0;
    reconnectDelay.value = 0;
    connectionStatus.value = 'connected';
  };

  source.onerror = () => {
    if (eventSource !== source) return;
    connectionStatus.value = 'disconnected';
    // The `connected` frame of the next connection restarts presence.
    stopHumanPresence();
    source.close();
    eventSource = null;
    reconnectAttempts += 1;
    const delay = reconnectDelayMs(reconnectAttempts);
    reconnectAttempt.value = reconnectAttempts;
    reconnectDelay.value = delay;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectSSE();
    }, delay);
  };

  return disconnectTransport;
}
