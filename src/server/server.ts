import { isWorkbenchToken, workbenchToken } from './workbench-auth.js';
import { withCurrentActor } from './attribution.js';
import { existsSync, statSync, appendFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { type CanvasNodeState, boardCatalogEpoch, canvasState } from './canvas-state.js';
import { boardsPayload } from './operations/ops/boards.js';
import { findCanvasExtAppNodeId as findCanvasExtAppNodeIdShared } from './ext-app-lookup.js';
import { normalizeExtAppToolResult } from './ext-app-tool-result.js';
import { getMcpAppHostSnapshot } from './mcp-app-host.js';
import { closeMcpAppSession, closeAllMcpAppSessions } from './mcp-app-runtime.js';
import { findOpenCanvasPosition } from './placement.js';
import { overlapsAny } from '../shared/placement.js';
import { CANVAS_APP_WRITE_CONTRACT } from '../shared/canvas-app.js';
import { withoutExternalMcp } from './mcp-app-runtime.js';
import { mutationHistory } from './mutation-history.js';
import { buildAgentContextPreamble } from '../shared/agent-context.js';
import { normalizeCanvasTheme, type CanvasTheme } from './canvas-db.js';
import {
  addCanvasNode,
  cancelCodeGraphRecompute,
  setCanvasLayoutUpdateEmitter,
  setPromptProducerLive,
  settleAbandonedPromptNode,
  startBoardRuntime,
} from './canvas-operations.js';
import { createBoardLocal } from './board-local.js';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_NAME_LENGTH } from './document-import.js';
import { dispatchOperationRoute, setOperationEventEmitter } from './operations/index.js';
import { intentRegistry } from './intent-registry.js';
import { agentPresence } from './agent-presence.js';
import { cardText, changeExcerpts, describeEdit } from './edit-summary.js';
import { HUMAN_STARTED_SESSION_LABEL } from '../shared/agent-presence.js';
import { diffLayouts } from './mutation-history.js';
import { humanPresence } from './human-presence.js';
import { startGateTtlSweeper, stopGateTtlSweeper } from './ax-gate-ttl.js';
import { startBackupScheduler, stopBackupScheduler } from './backup.js';
import { setWebviewRunner } from './operations/webview-runner.js';
import { closeNodeAppSession, nodeAppSessionId } from './operations/ops/nodes.js';
import { traceManager } from './trace-manager.js';

let server: ReturnType<typeof Bun.serve> | null = null;
let activeWorkspaceRoot = resolve(process.cwd());
const boardReplay = createBoardLocal(() => ({
  path: null as string | null,
  contextCards: null as Record<string, unknown> | null,
}));
let primaryWorkbenchSessionId = `pmx-${Date.now().toString(36)}`;
let nextWorkbenchEventId = 1;
let nextWorkbenchSubscriberId = 1;
const workbenchSubscribers = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  buildPortCandidates,
  loopbackBaseUrl,
  handleOpenExternalSurface,
  ensureCanvasBrowserOpen,
  setBrowserSubscriberState,
} from './browser-launcher.js';
export {
  buildMacBrowserOpenScript,
  openUrlInExternalBrowser,
  isCanvasBrowserOpened,
  isCanvasBrowserOpening,
} from './browser-launcher.js';
import { logWorkbenchWarning, readJson, malformedJsonResponse, responseJson, responseText } from './http-responses.js';
export function syncCanvasBrowserOpenedFromSubscribers() {
  setBrowserSubscriberState(hasWorkbenchSubscribers());
}
const textEncoder = new TextEncoder();
let primaryWorkbenchAutoOpenEnabled = true;
export { isCanvasBundlePath } from './canvas-assets.js';
import {
  isMarkdownFile,
  resolveWorkspaceMarkdownPath,
  handleRead,
  handleSave,
  handleRender,
  handleArtifactView,
  handleCreateFrameDocument,
  handleFrameDocument,
  handleIframeProbe,
  serverPackageVersion,
  canvasBundleStamp,
  canvasSpaHtml,
  serveCanvasFavicon,
  serveCanvasStatic,
  readBoundedBody,
  attachmentDisposition,
  clearFrameDocuments,
} from './canvas-assets.js';
import {
  handleNodeSurface,
  handleCanvasImage,
  handleBoardExportFile,
  handleCanvasFileBytes,
  handleJsonRenderView,
} from './surface-routes.js';
const initialCanvasThemeSetting = normalizeCanvasTheme(process.env.PMX_CANVAS_THEME);

// Operation-registry SSE wiring (plan-005): the registry never imports this
// module — the workbench event emitter is injected here, mirroring the
// setCanvasLayoutUpdateEmitter pattern. Wired at module top level so local
// (in-process) MCP/SDK invocations emit even without startCanvasServer().
setOperationEventEmitter((event, payload) => {
  emitPrimaryWorkbenchEvent(event, payload);
});

// Ghost Cursor of Intent SSE wiring: the IntentRegistry never imports this
// module — its `ax-intent` / `ax-intent-clear` frames (including the autonomous
// TTL-expiry sweeper) are emitted through the injected workbench emitter, same
// pattern as setOperationEventEmitter. Wired at module top level so in-process
// MCP/SDK intent signals reach the browser without startCanvasServer().
intentRegistry.setEmitter((event, payload) => {
  emitPrimaryWorkbenchEvent(event, payload);
});

// Agent presence (rail-chrome-v2 phase 2) emits its `agent-presence` snapshot
// frames the same way — including TTL-expiry sweeps, so clients never run
// their own expiry ticker.
agentPresence.setEmitter((event, payload) => {
  emitPrimaryWorkbenchEvent(event, payload);
});
humanPresence.setEmitter((event, payload) => {
  emitPrimaryWorkbenchEvent(event, payload);
});

// Session receipt (rail-chrome-v2 phase 5, design item 2). The snapshot is
// taken when a session ATTACHES — the board before the agent touched it — so
// the receipt's View diff shows exactly what the session did and a restore
// undoes it. (A detach-time snapshot would equal the current board.)
agentPresence.setSessionStartListener((presence) => {
  if (canvasState.getLayout().nodes.length === 0) return null;
  const startedAt = new Date().toISOString();
  return canvasState.saveSnapshot(`Before session · ${presence.label} · ${startedAt.slice(11, 16)}`)?.id ?? null;
});
agentPresence.setSessionEndListener((presence, startSnapshotId, endedBy, startedAt) => {
  const ax = canvasState.getAxState();
  const endedAt = new Date().toISOString();
  const layout = canvasState.getLayout();
  let snapshot = startSnapshotId
    ? (canvasState.listSnapshots({ all: true }).find((entry) => entry.id === startSnapshotId) ?? null)
    : null;
  let unchanged = !startSnapshotId && layout.nodes.length === 0;
  // Nodes the session added and changed: the diff against the start snapshot,
  // or every node when the board was empty at attach (no snapshot was taken).
  let addedIds = startSnapshotId ? new Set<string>() : new Set(layout.nodes.map((node) => node.id));
  let modifiedIds = new Set<string>();
  let beforeNodes = new Map<string, CanvasNodeState>();
  // A session that changed NOTHING on the board leaves no snapshot behind —
  // session churn (idle timeouts, receipt tests, attach/detach cycles) was
  // flooding the History drawer with identical boards.
  if (snapshot) {
    const snapData = canvasState.getSnapshotData(snapshot.id);
    if (snapData) {
      const diff = diffLayouts(snapData.name, snapData, layout);
      addedIds = new Set(diff.addedNodes.map((node) => node.id));
      modifiedIds = new Set(diff.modifiedNodes.map((node) => node.id));
      beforeNodes = new Map(snapData.nodes.map((node) => [node.id, node]));
      if (
        diff.addedNodes.length === 0 &&
        diff.removedNodes.length === 0 &&
        diff.modifiedNodes.length === 0 &&
        diff.addedEdges.length === 0 &&
        diff.removedEdges.length === 0
      ) {
        canvasState.deleteSnapshot(snapshot.id);
        snapshot = null;
        unchanged = true;
      }
    }
  }
  // A human-started session was named after the agent that filled it; the
  // snapshot taken at attach still carries the placeholder — settle it now.
  if (snapshot?.name.includes(HUMAN_STARTED_SESSION_LABEL) && presence.label !== HUMAN_STARTED_SESSION_LABEL) {
    const name = snapshot.name.replace(HUMAN_STARTED_SESSION_LABEL, presence.label);
    if (canvasState.renameSnapshot(snapshot.id, name)) snapshot.name = name;
  }
  // Three DIFFERENT outcomes, never one "vetoed" pile: a cancelled item was
  // withdrawn (duplicate, scratch), a rejected gate is a human's explicit no,
  // and a held gate is a TTL expiry nobody answered. The receipt tells them apart.
  const counts = {
    items: ax.workItems.length,
    done: ax.workItems.filter((item) => item.status === 'done').length,
    cancelled: ax.workItems.filter((item) => item.status === 'cancelled').length,
    rejected: ax.approvalGates.filter((gate) => gate.status === 'rejected').length,
    held: ax.approvalGates.filter((gate) => gate.status === 'held').length,
  };
  const context = sessionContextActivity(layout.nodes, startedAt, addedIds, modifiedIds, beforeNodes);
  // Reading or pinning is something the human wants to see even when the
  // board itself did not change ("did the agent read what I pinned?").
  if (context.read.length > 0 || context.pinned.length > 0) unchanged = false;
  // No agent `sessionId` here: the SSE envelope reserves that key for the
  // workbench session and would overwrite it. The label is what the receipt shows.
  emitPrimaryWorkbenchEvent('agent-session-ended', {
    label: presence.label,
    // The writer key (the envelope reserves `sessionId`): the client's live lens matches on it.
    writer: presence.sessionId,
    parentAgentId: presence.parentAgentId ?? null,
    startedAt,
    endedAt,
    endedBy,
    counts,
    unchanged,
    snapshot: snapshot ? { id: snapshot.id, name: snapshot.name, boardId: canvasState.activeBoardId } : null,
    context,
  });
});

interface ReceiptNode {
  id: string;
  title: string;
  boardId: string | null;
  reason?: string;
  /** Edited cards: what the edit did ("rewrote the second paragraph"). */
  change?: string;
  /** Edited cards: the text before and after, cut around the first difference, for "See change". */
  before?: string;
  after?: string;
}

/**
 * What an agent session did with the board's context (docs/design/AgentContext.dc.html
 * lens and receipt): nodes read since it attached, pins it made, nodes it created and
 * edited, and pinned nodes whose content changed after the latest read.
 */
function sessionContextActivity(
  nodes: CanvasNodeState[],
  startedAt: string | null,
  addedIds: Set<string>,
  modifiedIds: Set<string>,
  beforeNodes: Map<string, CanvasNodeState>,
): {
  read: ReceiptNode[];
  pinned: ReceiptNode[];
  created: ReceiptNode[];
  edited: ReceiptNode[];
  changedSinceRead: ReceiptNode[];
} {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const boardId = canvasState.activeBoardId;
  const entry = (node: CanvasNodeState): ReceiptNode => ({
    id: node.id,
    boardId,
    title: typeof node.data.title === 'string' && node.data.title.trim() ? node.data.title : node.id,
  });
  const read = startedAt
    ? canvasState.getReadNodeIdsSince(boardId, startedAt).flatMap((id) => {
        const node = byId.get(id);
        return node ? [entry(node)] : [];
      })
    : [];
  const pinned = Object.entries(canvasState.getContextPinMeta()).flatMap(([id, meta]) => {
    const node = byId.get(id);
    if (!node || meta.pinnedBy.actor !== 'agent' || !startedAt || meta.pinnedAt < startedAt) return [];
    return [{ ...entry(node), ...(meta.reason ? { reason: meta.reason } : {}) }];
  });
  const created = nodes.filter((node) => addedIds.has(node.id) && node.createdBy?.actor === 'agent').map(entry);
  const edited = nodes
    .filter((node) => modifiedIds.has(node.id) && node.lastEditedBy?.actor === 'agent')
    .map((node) => {
      const before = beforeNodes.get(node.id);
      return before
        ? { ...entry(node), change: describeEdit(before, node), ...changeExcerpts(cardText(before), cardText(node)) }
        : entry(node);
    });
  const readStatus = new Map(canvasState.getNodeReadStatus(boardId).map((status) => [status.nodeId, status]));
  const changedSinceRead = [...canvasState.contextPinnedNodeIds].flatMap((id) => {
    const node = byId.get(id);
    const status = readStatus.get(id);
    // Only pins this session read: the receipt says "changed after <agent> read it".
    const readThisSession = status && startedAt !== null && status.lastReadAt >= startedAt;
    return node && status && readThisSession && (node.contentRevision ?? 0) > status.readRevision ? [entry(node)] : [];
  });
  return { read, pinned, created, edited, changedSinceRead };
}

// Webview-runner wiring (plan-008 Wave 3): the webview ops never import this
// module — the Bun.WebView automation runner is injected here, mirroring the
// setOperationEventEmitter pattern. The closures call the real automation
// functions (declared below, hoisted) so a webview op resolves to the same
// machinery the legacy hand-written tools/routes used. `screenshot` stays out —
// it returns binary and remains the standalone canvas_screenshot tool.
setWebviewRunner({
  status: () => getCanvasAutomationWebViewStatus(),
  start: async (options) => {
    const url = currentWorkbenchUrl();
    if (!url) {
      // Mirrors the legacy 503 "server not running" branch: no URL → not a
      // start failure but a precondition error. Surface it through the
      // error-shaped result so the op can map it to the same 503 wire body
      // (no webview field, matching the legacy handler).
      return {
        ok: false as const,
        serverNotRunning: true as const,
        error: 'Canvas server is not running.',
      };
    }
    try {
      const webview = await startCanvasAutomationWebView(url, options);
      return { ok: true as const, webview };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
        // 500-vs-501 is read off webview.supported (the status), so no separate field.
        webview: getCanvasAutomationWebViewStatus(),
      };
    }
  },
  stop: () => stopCanvasAutomationWebView(),
  resize: (width, height) => resizeCanvasAutomationWebView(width, height),
  evaluate: (expression) => evaluateCanvasAutomationWebView(expression),
});

export interface PrimaryWorkbenchEventPayload {
  [key: string]: unknown;
}

import {
  getCanvasAutomationWebViewStatus,
  stopCanvasAutomationWebView,
  startCanvasAutomationWebView,
  evaluateCanvasAutomationWebView,
  resizeCanvasAutomationWebView,
  screenshotCanvasAutomationWebView,
} from './webview-automation.js';
export {
  getCanvasAutomationWebViewStatus,
  stopCanvasAutomationWebView,
  startCanvasAutomationWebView,
  evaluateCanvasAutomationWebView,
  resizeCanvasAutomationWebView,
  screenshotCanvasAutomationWebView,
  wrapCanvasAutomationScript,
  type CanvasAutomationWebViewStatus,
  type CanvasAutomationWebViewOptions,
} from './webview-automation.js';
function sessionDiagLog(tag: string, payload: Record<string, unknown>): void {
  const logPath = String(process.env.PMX_SESSION_LOG || process.env.PMX_TEST_LOG || '').trim();
  if (!logPath) return;
  try {
    appendFileSync(
      logPath,
      `${JSON.stringify({
        ts: new Date().toISOString(),
        scope: 'workbench',
        tag,
        ...payload,
      })}\n`,
      'utf-8',
    );
  } catch (error) {
    console.debug('[workbench] diagnostics logging failed', error);
  }
}

export interface PrimaryWorkbenchIntent {
  id: number;
  type:
    | 'focus-primary'
    | 'refresh-artifact'
    | 'review-artifact'
    | 'focus-approval'
    | 'open-aux'
    | 'close-aux'
    | 'mcp-app-focus'
    | 'mcp-app-close'
    | 'trace-toggle'
    | 'trace-clear'
    | 'canvas-prompt';
  payload: PrimaryWorkbenchEventPayload;
  createdAt: string;
}

export interface PrimaryWorkbenchCanvasPromptRequest {
  nodeId: string;
  text: string;
  displayText: string;
  parentNodeId?: string;
  contextNodeIds: string[];
}

type PrimaryWorkbenchCanvasPromptHandler = (request: PrimaryWorkbenchCanvasPromptRequest) => Promise<void>;

let primaryWorkbenchCanvasPromptHandler: PrimaryWorkbenchCanvasPromptHandler | null = null;

const pendingWorkbenchIntents: PrimaryWorkbenchIntent[] = [];
let nextWorkbenchIntentId = 1;
const MAX_PENDING_WORKBENCH_INTENTS = 120;
const ALLOWED_WORKBENCH_INTENTS = new Set<PrimaryWorkbenchIntent['type']>([
  'focus-primary',
  'refresh-artifact',
  'review-artifact',
  'focus-approval',
  'open-aux',
  'close-aux',
  'mcp-app-focus',
  'mcp-app-close',
  'trace-toggle',
  'trace-clear',
  'canvas-prompt',
]);

function normalizeWorkspaceRoot(workspaceRoot: string): string {
  return resolve(workspaceRoot || process.cwd());
}

function hashPath(path: string): string {
  let h = 0;
  for (let i = 0; i < path.length; i++) {
    h = ((h << 5) - h + path.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

function getMarkdownPlacement(): { x: number; y: number } {
  return findOpenCanvasPosition(canvasState.getLayout().nodes, 720, 600);
}

function findCanvasExtAppNodeId(toolCallId: string): string | null {
  return findCanvasExtAppNodeIdShared(toolCallId, {
    getNode: (id) => canvasState.getNode(id),
    listNodes: () => canvasState.getLayout().nodes,
  });
}

/** A pending placeholder for this tool. A node another call already owns (has a toolCallId) is never taken over. */
function findReusableCanvasExtAppNodeId(serverName: string, toolName: string): string | null {
  for (const node of canvasState.getLayout().nodes) {
    if (
      node.type === 'mcp-app' &&
      node.data.mode === 'ext-app' &&
      node.data.serverName === serverName &&
      node.data.toolName === toolName &&
      !node.data.toolResult &&
      !node.data.toolCallId
    ) {
      return node.id;
    }
  }
  return null;
}

function findOnlyPendingCanvasExtAppNodeId(serverName: string, toolName: string): string | null {
  let matchId: string | null = null;
  for (const node of canvasState.getLayout().nodes) {
    if (
      node.type === 'mcp-app' &&
      node.data.mode === 'ext-app' &&
      node.data.serverName === serverName &&
      node.data.toolName === toolName &&
      !node.data.toolResult
    ) {
      if (matchId) return null;
      matchId = node.id;
    }
  }
  return matchId;
}

function extAppEventGeometryPatch(
  node: CanvasNodeState,
  payload: PrimaryWorkbenchEventPayload,
): Partial<Pick<CanvasNodeState, 'position' | 'size'>> {
  const x = typeof payload.x === 'number' ? payload.x : undefined;
  const y = typeof payload.y === 'number' ? payload.y : undefined;
  const width = typeof payload.width === 'number' ? payload.width : undefined;
  const height = typeof payload.height === 'number' ? payload.height : undefined;
  return {
    ...(x !== undefined || y !== undefined ? { position: { x: x ?? node.position.x, y: y ?? node.position.y } } : {}),
    ...(width !== undefined || height !== undefined
      ? { size: { width: width ?? node.size.width, height: height ?? node.size.height } }
      : {}),
  };
}

function toSseFrame(event: string, payload: PrimaryWorkbenchEventPayload): Uint8Array {
  const id = nextWorkbenchEventId++;
  const lines = [`id: ${id}`, `event: ${event}`, `data: ${JSON.stringify(payload)}`, ''];
  return textEncoder.encode(`${lines.join('\n')}\n`);
}

// ── Workbench event ring (proxy-safe polling transport) ─────────
// Buffering proxies (e.g. the Amp orb portal) hold a long-lived SSE response
// open and never flush it to the browser, so an EventSource client behind one
// receives nothing and the canvas never boots. Every broadcast event is also
// recorded here with a monotonic seq; GET /api/workbench/poll replays them as
// a normal, completed JSON response that any proxy delivers. Bounded:
// a client whose `since` fell off the ring gets a fresh connect snapshot,
// which fully rebuilds client state (same events an SSE connect sends).
const WORKBENCH_EVENT_RING_MAX = 500;
let workbenchEventSeq = 0;
const workbenchEventRing: Array<{ seq: number; event: string; payload: PrimaryWorkbenchEventPayload }> = [];
const workbenchPollWaiters = new Set<() => void>();
let remoteEdgesSignature = '';
const workbenchEventListeners = new Set<(event: string) => void>();

/** In-process invalidation observers share the same events as daemon SSE clients. */
export function onWorkbenchEvent(listener: (event: string) => void): () => void {
  workbenchEventListeners.add(listener);
  return () => {
    workbenchEventListeners.delete(listener);
  };
}

function broadcastWorkbenchEvent(event: string, payload: PrimaryWorkbenchEventPayload): void {
  if (canvasState.isBackgroundBoard) {
    if (event === 'canvas-layout-update' || event === 'boards-changed')
      canvasState.withVisibleBoard(() => broadcastWorkbenchEvent('boards-changed', boardsPayload()));
    else if (event === 'ax-state-changed') {
      const ownerBoardId = canvasState.activeBoardId;
      canvasState.withVisibleBoard(() => {
        const layout = canvasState.getLayout();
        if (layout.nodes.some((node) => node.type === 'status' && node.data.workItemBoardId === ownerBoardId))
          broadcastWorkbenchEvent('canvas-layout-update', { layout });
      });
    } else if (event === 'agent-presence')
      canvasState.withVisibleBoard(() => broadcastWorkbenchEvent(event, { ...payload, ...agentPresence.snapshot() }));
    return;
  }
  payload = { ...payload, boardId: canvasState.visibleBoardId };
  let remoteEdgesChanged = false;
  if (event === 'canvas-layout-update') {
    // Remote footer titles come from the catalog. Refresh it on endpoint changes
    // (including SDK writes and Undo), never on ordinary geometry broadcasts.
    const signature = JSON.stringify([
      canvasState.activeBoardId,
      canvasState.boardGeneration,
      canvasState
        .getEdges()
        .filter((edge) => edge.toBoardId)
        .map((edge) => [edge.id, edge.from, edge.toBoardId, edge.to]),
    ]);
    remoteEdgesChanged = signature !== remoteEdgesSignature;
    remoteEdgesSignature = signature;
  }
  if (event === 'canvas-layout-update' || event === 'context-pins-changed') {
    payload = {
      ...payload,
      catalogEpoch: boardCatalogEpoch,
      boardGeneration: canvasState.visibleBoardGeneration,
      boardId: canvasState.activeBoardId,
    };
  }
  workbenchEventSeq += 1;
  workbenchEventRing.push({ seq: workbenchEventSeq, event, payload });
  if (workbenchEventRing.length > WORKBENCH_EVENT_RING_MAX) {
    workbenchEventRing.splice(0, workbenchEventRing.length - WORKBENCH_EVENT_RING_MAX);
  }
  for (const wake of workbenchPollWaiters) wake();
  const frame = toSseFrame(event, payload);
  for (const [subscriberId, controller] of workbenchSubscribers.entries()) {
    try {
      controller.enqueue(frame);
    } catch (error) {
      sessionDiagLog('drop-subscriber-after-enqueue-failure', {
        subscriberId,
        event,
        error: error instanceof Error ? error.message : String(error),
      });
      workbenchSubscribers.delete(subscriberId);
      syncCanvasBrowserOpenedFromSubscribers();
    }
  }
  for (const listener of workbenchEventListeners) listener(event);
  if (remoteEdgesChanged) emitPrimaryWorkbenchEvent('boards-changed', boardsPayload());
}

function setPrimaryWorkbenchPath(safePath: string, source: string): void {
  const resolved = resolve(safePath);
  if (boardReplay.current.path === resolved) return;
  boardReplay.current.path = resolved;
  broadcastWorkbenchEvent('workbench-open', {
    path: resolved,
    title: basename(resolved),
    source,
    sessionId: primaryWorkbenchSessionId,
    updatedAt: new Date().toISOString(),
  });
}

export function setPrimaryWorkbenchAutoOpenEnabled(enabled: boolean): void {
  primaryWorkbenchAutoOpenEnabled = enabled;
}

export function isPrimaryWorkbenchAutoOpenEnabled(): boolean {
  return primaryWorkbenchAutoOpenEnabled;
}

export function hasWorkbenchSubscribers(): boolean {
  return workbenchSubscribers.size > 0;
}

export function setPrimaryWorkbenchCanvasPromptHandler(handler: PrimaryWorkbenchCanvasPromptHandler | null): void {
  primaryWorkbenchCanvasPromptHandler = handler;
}

function enqueuePrimaryWorkbenchIntent(
  type: PrimaryWorkbenchIntent['type'],
  payload: PrimaryWorkbenchEventPayload = {},
): PrimaryWorkbenchIntent {
  const intent: PrimaryWorkbenchIntent = {
    id: nextWorkbenchIntentId++,
    type,
    payload,
    createdAt: new Date().toISOString(),
  };
  pendingWorkbenchIntents.push(intent);
  if (pendingWorkbenchIntents.length > MAX_PENDING_WORKBENCH_INTENTS) {
    const dropped = pendingWorkbenchIntents.splice(0, pendingWorkbenchIntents.length - MAX_PENDING_WORKBENCH_INTENTS);
    // No agent will ever answer a dropped prompt, so its card must not stay pending.
    for (const stale of dropped) {
      if (stale.type !== 'canvas-prompt' || typeof stale.payload.nodeId !== 'string') continue;
      const nodeId = stale.payload.nodeId;
      setPromptProducerLive(nodeId, false);
      canvasState.withSuppressedRecording(() => settleAbandonedPromptNode(nodeId));
    }
  }
  broadcastWorkbenchEvent('workbench-intent', { ...intent });
  return intent;
}

function rotatePrimaryWorkbenchSessionIfNeeded(): void {
  if (primaryWorkbenchSessionId) return;
  primaryWorkbenchSessionId = `pmx-${Date.now().toString(36)}`;
}

function handleWorkbenchState(): Response {
  const mcpAppHost = getMcpAppHostSnapshot();
  const primaryWorkbenchPath = boardReplay.current.path;
  if (!primaryWorkbenchPath) {
    return responseJson({
      sessionId: primaryWorkbenchSessionId,
      path: null,
      title: null,
      mcpAppHost,
      updatedAt: new Date().toISOString(),
    });
  }

  const safePath = resolveWorkspaceMarkdownPath(activeWorkspaceRoot, primaryWorkbenchPath);
  if (!safePath || !existsSync(safePath)) {
    boardReplay.current.path = null;
    return responseJson({
      sessionId: primaryWorkbenchSessionId,
      path: null,
      title: null,
      mcpAppHost,
      updatedAt: new Date().toISOString(),
    });
  }

  const stat = statSync(safePath);
  return responseJson({
    sessionId: primaryWorkbenchSessionId,
    path: safePath,
    title: basename(safePath),
    mcpAppHost,
    updatedAt: new Date(stat.mtimeMs).toISOString(),
  });
}

// Webview status / start / stop / evaluate / resize HTTP routes migrated to the
// operation registry (plan-008 Wave 3): src/server/operations/ops/webview.ts,
// dispatched in the fetch handler. The screenshot route + handler below stay
// hand-written (binary response). `currentWorkbenchUrl` is still used by the
// injected webview runner's start closure (see setWebviewRunner above).
function currentWorkbenchUrl(): string | null {
  return server && typeof server.port === 'number' ? `${loopbackBaseUrl(server.port)}/workbench` : null;
}

async function handleWorkbenchWebViewScreenshot(req: Request): Promise<Response> {
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  const format = body.format === 'jpeg' || body.format === 'webp' || body.format === 'png' ? body.format : 'png';
  const quality = typeof body.quality === 'number' ? body.quality : undefined;

  try {
    const bytes = await screenshotCanvasAutomationWebView({
      format,
      ...(quality !== undefined ? { quality } : {}),
    });
    const responseBytes = Uint8Array.from(bytes);
    const mimeType = format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
    return new Response(responseBytes.buffer, {
      headers: {
        'Content-Type': mimeType,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return responseJson({ ok: false, error: message, webview: getCanvasAutomationWebViewStatus() }, 400);
  }
}

async function handleWorkbenchOpen(req: Request): Promise<Response> {
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  const pathLike = typeof body.path === 'string' ? body.path : '';
  const safePath = resolveWorkspaceMarkdownPath(activeWorkspaceRoot, pathLike);
  if (!safePath) return responseText('Invalid path', 400);
  if (!existsSync(safePath)) return responseText('File not found', 404);
  rotatePrimaryWorkbenchSessionIfNeeded();
  setPrimaryWorkbenchPath(safePath, 'api');
  return handleWorkbenchState();
}

async function handleWorkbenchIntent(req: Request): Promise<Response> {
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  const rawType = typeof body.type === 'string' ? body.type.trim() : '';
  if (!rawType) return responseText('Missing intent type', 400);
  if (!ALLOWED_WORKBENCH_INTENTS.has(rawType as PrimaryWorkbenchIntent['type'])) {
    return responseText('Unsupported intent type', 400);
  }

  const rawPayload = body.payload;
  const payload = rawPayload && typeof rawPayload === 'object' ? (rawPayload as PrimaryWorkbenchEventPayload) : {};

  // Handle trace intents directly on the server
  if (rawType === 'trace-toggle') {
    const enabled = payload.enabled === true;
    traceManager.setEnabled(enabled);
    emitPrimaryWorkbenchEvent('trace-state', { enabled });
    return responseJson({ ok: true, traceEnabled: enabled });
  }
  if (rawType === 'trace-clear') {
    const count = traceManager.getTraceNodeCount();
    const note =
      count === 0 && traceManager.enabled
        ? 'Trace is enabled, but no tool or subagent activity has been recorded yet.'
        : count === 0
          ? 'Trace is already empty.'
          : undefined;
    traceManager.clearTrace();
    emitPrimaryWorkbenchEvent('trace-state', { enabled: traceManager.enabled });
    return responseJson({
      ok: true,
      removed: count,
      traceEnabled: traceManager.enabled,
      ...(note ? { note } : {}),
    });
  }

  const intent = enqueuePrimaryWorkbenchIntent(rawType as PrimaryWorkbenchIntent['type'], payload);
  return responseJson({ ok: true, intent });
}

/**
 * The connect snapshot: the ordered event list that fully rebuilds a client's
 * state. Single source for BOTH transports — the SSE stream enqueues these
 * frames on connect, and /api/workbench/poll returns them as JSON when a
 * poller has no usable `since` (fresh client, server restart, or ring
 * eviction). Adding a new connect-time event here reaches both paths.
 */
function buildWorkbenchConnectSnapshot(
  requestedSessionId: string,
): Array<{ event: string; payload: Record<string, unknown> }> {
  const { path: primaryWorkbenchPath, contextCards: lastWorkbenchContextCardsEnvelope } = boardReplay.current;
  const continuity =
    requestedSessionId.length === 0
      ? 'fresh'
      : requestedSessionId === primaryWorkbenchSessionId
        ? 'resumed'
        : 'rotated';
  const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
  events.push({
    event: 'connected',
    payload: {
      sessionId: primaryWorkbenchSessionId,
      requestedSessionId: requestedSessionId || null,
      continuity,
      path: primaryWorkbenchPath,
      theme: canvasState.theme,
      workspaceSettings: canvasState.getWorkspaceSettings(),
      workbenchToken,
      catalogEpoch: boardCatalogEpoch,
      // Lets a long-lived client detect that the server was upgraded under it
      // (stale in-memory SPA — 0.4.5 report Finding W) and reload once. The
      // bundle stamp catches DEV rolls too: a rebuild+restart never bumps the
      // package version, so tabs silently kept month-old JS (rule 3's trap).
      version: serverPackageVersion(),
      bundleStamp: canvasBundleStamp(),
      timestamp: new Date().toISOString(),
    },
  });
  // Establish ownership in this ordered stream before layouts and live tour
  // commands. The separate catalog HTTP response may arrive after either.
  events.push({ event: 'boards-changed', payload: boardsPayload() });
  if (primaryWorkbenchPath) {
    events.push({
      event: 'workbench-open',
      payload: {
        sessionId: primaryWorkbenchSessionId,
        path: primaryWorkbenchPath,
        title: basename(primaryWorkbenchPath),
        source: 'snapshot',
        updatedAt: new Date().toISOString(),
      },
    });
  }
  if (lastWorkbenchContextCardsEnvelope) {
    events.push({
      event: 'context-cards',
      payload: {
        ...lastWorkbenchContextCardsEnvelope,
        sessionId: primaryWorkbenchSessionId,
        timestamp: new Date().toISOString(),
      },
    });
  }
  events.push({
    event: 'mcp-app-host-snapshot',
    payload: {
      reason: 'connect-snapshot',
      ...getMcpAppHostSnapshot(),
      timestamp: new Date().toISOString(),
    },
  });
  events.push({
    event: 'canvas-layout-update',
    payload: {
      catalogEpoch: boardCatalogEpoch,
      boardGeneration: canvasState.boardGeneration,
      boardId: canvasState.activeBoardId,
      layout: canvasState.getLayout(),
      sessionId: primaryWorkbenchSessionId,
      timestamp: new Date().toISOString(),
    },
  });
  events.push({
    event: 'context-pins-changed',
    payload: {
      boardId: canvasState.activeBoardId,
      count: canvasState.contextPinnedNodeIds.size,
      nodeIds: Array.from(canvasState.contextPinnedNodeIds),
      sessionId: primaryWorkbenchSessionId,
      timestamp: new Date().toISOString(),
    },
  });
  for (const intent of intentRegistry.list()) {
    events.push({
      event: 'ax-intent',
      payload: {
        intent,
        reason: 'connect-snapshot',
        sessionId: primaryWorkbenchSessionId,
        timestamp: new Date().toISOString(),
      },
    });
  }
  // A fresh tab must not start blind to who is on the board: both presence
  // registries broadcast only on CHANGE, so without these frames a reload
  // shows no agent cursors/chips and no human cursors until the next move.
  events.push({
    event: 'agent-presence',
    payload: {
      ...(agentPresence.snapshot() as unknown as Record<string, unknown>),
      reason: 'connect-snapshot',
      timestamp: new Date().toISOString(),
    },
  });
  events.push({
    event: 'human-presence',
    payload: {
      ...(humanPresence.snapshot() as unknown as Record<string, unknown>),
      reason: 'connect-snapshot',
      timestamp: new Date().toISOString(),
    },
  });
  return events;
}

/**
 * Proxy-safe transport (Amp orb portals and any proxy that buffers streaming
 * responses): returns the buffered events after `since` — or the full connect
 * snapshot when `since` is absent, from a previous server run, or already
 * evicted from the ring — as a normal JSON response. A caught-up client may
 * wait up to one second for an event instead of leaving a gap between reads.
 * Each response closes so buffering proxies flush it. `seq` is the next cursor.
 */
async function handleWorkbenchPoll(req: Request, url: URL): Promise<Response> {
  rotatePrimaryWorkbenchSessionIfNeeded();
  const requestedSessionId = url.searchParams.get('session')?.trim() ?? '';
  const sinceRaw = url.searchParams.get('since');
  const since = sinceRaw === null ? Number.NaN : Number(sinceRaw);
  const waitMs = Math.min(1000, Math.max(0, Number(url.searchParams.get('waitMs')) || 0));
  if (waitMs > 0 && since === workbenchEventSeq && !req.signal.aborted) {
    await new Promise<void>((resolve) => {
      const finish = (): void => {
        if (!workbenchPollWaiters.delete(finish)) return;
        clearTimeout(timer);
        req.signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, waitMs);
      workbenchPollWaiters.add(finish);
      req.signal.addEventListener('abort', finish, { once: true });
      if (req.signal.aborted) finish();
    });
  }
  if (req.signal.aborted || !server) return new Response(null, { status: 204 });
  // Recheck retention after waiting: an event burst can evict this cursor.
  const ringHeadSeq =
    workbenchEventRing.length > 0 ? (workbenchEventRing[0] as { seq: number }).seq : workbenchEventSeq + 1;
  const usableSince = Number.isInteger(since) && since >= 0 && since <= workbenchEventSeq && since + 1 >= ringHeadSeq;
  if (!usableSince) {
    return responseJson({
      ok: true,
      transport: 'poll',
      snapshot: true,
      seq: workbenchEventSeq,
      sessionId: primaryWorkbenchSessionId,
      events: buildWorkbenchConnectSnapshot(requestedSessionId),
    });
  }
  return responseJson({
    ok: true,
    transport: 'poll',
    snapshot: false,
    seq: workbenchEventSeq,
    sessionId: primaryWorkbenchSessionId,
    events: workbenchEventRing.filter((entry) => entry.seq > since),
  });
}

function handleWorkbenchEvents(req: Request): Response {
  const reqUrl = new URL(req.url);
  const requestedSessionId = reqUrl.searchParams.get('session')?.trim() ?? '';
  const subscriberId = nextWorkbenchSubscriberId++;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      workbenchSubscribers.set(subscriberId, controller);
      syncCanvasBrowserOpenedFromSubscribers();
      for (const { event, payload } of buildWorkbenchConnectSnapshot(requestedSessionId)) {
        controller.enqueue(toSseFrame(event, payload));
      }
      pingTimer = setInterval(() => {
        try {
          controller.enqueue(
            toSseFrame('ping', {
              ts: Date.now(),
              sessionId: primaryWorkbenchSessionId,
            }),
          );
        } catch (error) {
          sessionDiagLog('drop-subscriber-after-ping-failure', {
            subscriberId,
            error: error instanceof Error ? error.message : String(error),
          });
          if (pingTimer) clearInterval(pingTimer);
          pingTimer = null;
          workbenchSubscribers.delete(subscriberId);
          syncCanvasBrowserOpenedFromSubscribers();
        }
      }, 8000);
    },
    cancel() {
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = null;
      workbenchSubscribers.delete(subscriberId);
      syncCanvasBrowserOpenedFromSubscribers();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

function buildSelectionContextPreamble(contextNodeIds: string[]): string {
  const nodes = contextNodeIds
    .map((id) => canvasState.getNode(id))
    .filter((node): node is CanvasNodeState => node !== undefined);
  return buildAgentContextPreamble(nodes, {
    defaultTextLength: 700,
    webpageTextLength: 1600,
  });
}

async function handleCanvasPrompt(req: Request): Promise<Response> {
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return responseText('Missing prompt text', 400);

  const threadNodeId = typeof body.threadNodeId === 'string' ? body.threadNodeId : undefined;
  const position = body.position as { x: number; y: number } | undefined;
  const parentNodeId = typeof body.parentNodeId === 'string' ? body.parentNodeId : undefined;
  const MAX_CONTEXT_NODES = 20;
  let contextNodeIds = Array.isArray(body.contextNodeIds)
    ? (body.contextNodeIds.filter((id: unknown) => typeof id === 'string') as string[]).slice(0, MAX_CONTEXT_NODES)
    : [];

  if (contextNodeIds.length === 0 && canvasState.contextPinnedNodeIds.size > 0) {
    contextNodeIds = Array.from(canvasState.contextPinnedNodeIds).slice(0, MAX_CONTEXT_NODES);
  }

  // ── Thread reply: append user turn to existing thread node ──
  if (threadNodeId) {
    let threadNode = canvasState.getNode(threadNodeId);
    if (!threadNode) {
      const promptCount = canvasState
        .getLayout()
        .nodes.filter((n) => n.type === 'prompt' || n.type === 'response').length;
      const pos = position ?? { x: 380 + promptCount * 30, y: 1260 + promptCount * 30 };
      canvasState.addNode({
        id: threadNodeId,
        type: 'prompt',
        position: pos,
        size: { width: 520, height: 400 },
        zIndex: 1,
        collapsed: false,
        pinned: false,
        data: {
          text,
          turns: [],
          threadStatus: 'draft',
          contextNodeIds: contextNodeIds.length > 0 ? contextNodeIds : undefined,
        },
      });
      if (parentNodeId && canvasState.getNode(parentNodeId)) {
        canvasState.addEdge({
          id: `edge-${parentNodeId}-${threadNodeId}`,
          from: parentNodeId,
          to: threadNodeId,
          type: 'flow',
          style: 'dashed',
        });
      }
      for (const ctxId of contextNodeIds) {
        if (canvasState.getNode(ctxId)) {
          canvasState.addEdge({
            id: `edge-ctx-${ctxId}-${threadNodeId}`,
            from: ctxId,
            to: threadNodeId,
            type: 'references',
            style: 'dashed',
          });
        }
      }
      const createdThreadNode = canvasState.getNode(threadNodeId);
      if (!createdThreadNode) {
        return responseJson({ ok: false, error: 'Failed to initialize canvas thread.' }, 500);
      }
      threadNode = createdThreadNode;
    }

    const MAX_THREAD_TURNS = 100;
    const existingTurnCount = Array.isArray(threadNode.data.turns) ? (threadNode.data.turns as unknown[]).length : 0;
    if (existingTurnCount >= MAX_THREAD_TURNS) {
      return responseText('Thread has reached the maximum number of turns', 400);
    }

    const currentTurns = Array.isArray(threadNode.data.turns)
      ? [...(threadNode.data.turns as Array<Record<string, unknown>>)]
      : [];
    currentTurns.push({ role: 'user', text, status: 'pending' });

    if (contextNodeIds.length === 0 && Array.isArray(threadNode.data.contextNodeIds)) {
      contextNodeIds = threadNode.data.contextNodeIds as string[];
    }

    // Turns are only appended or updated in place, so this index stays the reply's.
    const replyIndex = currentTurns.length - 1;
    canvasState.updateNode(threadNodeId, {
      data: { ...threadNode.data, turns: currentTurns, threadStatus: 'pending' },
    });
    setPromptProducerLive(threadNodeId, true);

    let enrichedText = text;
    if (contextNodeIds.length > 0) {
      const preamble = buildSelectionContextPreamble(contextNodeIds);
      if (preamble) {
        enrichedText = `${preamble}User question: ${text}`;
      }
    }

    broadcastWorkbenchEvent('canvas-prompt-created', {
      nodeId: threadNodeId,
      threadNodeId,
      text,
      sessionId: primaryWorkbenchSessionId,
      timestamp: new Date().toISOString(),
    });

    broadcastWorkbenchEvent('canvas-prompt-status', {
      nodeId: threadNodeId,
      status: 'pending',
    });

    const promptRequest: PrimaryWorkbenchCanvasPromptRequest = {
      nodeId: threadNodeId,
      text: enrichedText,
      displayText: text,
      parentNodeId: threadNodeId,
      contextNodeIds,
    };

    if (primaryWorkbenchCanvasPromptHandler) {
      try {
        await primaryWorkbenchCanvasPromptHandler(promptRequest);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Withdraw only this reply, as the client does; a thread left `pending` blocks board moves
        // forever. Responses that streamed while the handler ran stay.
        const current = canvasState.getNode(threadNodeId);
        const latestTurns = (Array.isArray(current?.data.turns) ? current?.data.turns : []) as Array<
          Record<string, unknown>
        >;
        const reply = latestTurns[replyIndex];
        if (current && reply?.role === 'user' && reply.text === text) {
          const turns = latestTurns.filter((_turn, index) => index !== replyIndex);
          const streaming = turns.some((turn) => turn.role === 'assistant' && turn.status === 'streaming');
          const threadStatus = streaming ? 'streaming' : turns.length > 0 ? 'answered' : 'draft';
          canvasState.updateNode(threadNodeId, { data: { ...current.data, turns, threadStatus } });
          if (!streaming) setPromptProducerLive(threadNodeId, false);
        }
        broadcastWorkbenchEvent('canvas-prompt-status', {
          nodeId: threadNodeId,
          status: 'error',
          error: message,
        });
        return responseJson({ ok: false, error: message }, 409);
      }
    } else {
      enqueuePrimaryWorkbenchIntent('canvas-prompt', {
        nodeId: threadNodeId,
        text: enrichedText,
        parentNodeId: threadNodeId,
        contextNodeIds,
      });
    }

    return responseJson({ ok: true, nodeId: threadNodeId });
  }

  // ── New prompt: create fresh prompt node ──
  const suffix = Math.random().toString(36).slice(2, 8);
  const nodeId = `prompt-${Date.now()}-${suffix}`;

  const promptCount = canvasState.getLayout().nodes.filter((n) => n.type === 'prompt' || n.type === 'response').length;
  const pos = position ?? { x: 380 + promptCount * 30, y: 1260 + promptCount * 30 };

  let enrichedText = text;
  if (contextNodeIds.length > 0) {
    const preamble = buildSelectionContextPreamble(contextNodeIds);
    if (preamble) {
      enrichedText = `${preamble}User question: ${text}`;
    }
  }

  canvasState.addNode({
    id: nodeId,
    type: 'prompt',
    position: pos,
    size: { width: 520, height: 400 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data: {
      text,
      turns: [{ role: 'user', text, status: 'pending' }],
      threadStatus: 'pending',
      status: 'pending',
      parentNodeId,
      contextNodeIds: contextNodeIds.length > 0 ? contextNodeIds : undefined,
    },
  });
  setPromptProducerLive(nodeId, true);

  if (parentNodeId && canvasState.getNode(parentNodeId)) {
    canvasState.addEdge({
      id: `edge-${parentNodeId}-${nodeId}`,
      from: parentNodeId,
      to: nodeId,
      type: 'flow',
      style: 'dashed',
    });
  }

  for (const ctxId of contextNodeIds) {
    if (canvasState.getNode(ctxId)) {
      canvasState.addEdge({
        id: `edge-ctx-${ctxId}-${nodeId}`,
        from: ctxId,
        to: nodeId,
        type: 'references',
        style: 'dashed',
      });
    }
  }

  broadcastWorkbenchEvent('canvas-prompt-created', {
    nodeId,
    text,
    position: pos,
    parentNodeId,
    contextNodeIds,
    sessionId: primaryWorkbenchSessionId,
    timestamp: new Date().toISOString(),
  });

  const promptRequest: PrimaryWorkbenchCanvasPromptRequest = {
    nodeId,
    text: enrichedText,
    displayText: text,
    ...(parentNodeId ? { parentNodeId } : {}),
    contextNodeIds,
  };

  if (primaryWorkbenchCanvasPromptHandler) {
    try {
      await primaryWorkbenchCanvasPromptHandler(promptRequest);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The caller gets the error; a prompt card left `pending` would block board moves forever.
      if (canvasState.getNode(nodeId)?.data.threadStatus === 'pending') {
        canvasState.removeNode(nodeId);
        setPromptProducerLive(nodeId, false);
      }
      broadcastWorkbenchEvent('canvas-prompt-status', {
        nodeId,
        status: 'error',
        error: message,
      });
      return responseJson({ ok: false, error: message }, 409);
    }
  } else {
    enqueuePrimaryWorkbenchIntent('canvas-prompt', {
      nodeId,
      text: enrichedText,
      parentNodeId,
      contextNodeIds,
    });
  }

  return responseJson({ ok: true, nodeId });
}

// ── Sync SSE events to canvas state ───────────────────────────

function syncContextNodeToCanvasState(
  dataPatch: Record<string, unknown>,
  options: { forceCreate?: boolean } = {},
): void {
  const id = 'context-main';
  const existing = canvasState.getNode(id);
  const mergedData = { ...(existing?.data ?? {}), ...dataPatch };
  const cards = Array.isArray(mergedData.cards) ? mergedData.cards : [];
  const auxTabs = Array.isArray(mergedData.auxTabs) ? mergedData.auxTabs : [];
  const hasUsage =
    mergedData.currentTokens !== undefined ||
    mergedData.tokenLimit !== undefined ||
    mergedData.messagesLength !== undefined ||
    mergedData.utilization !== undefined ||
    mergedData.nearLimit !== undefined;
  const shouldCreate = options.forceCreate === true || cards.length > 0 || auxTabs.length > 0 || hasUsage;

  if (!existing) {
    if (!shouldCreate) return;
    canvasState.addNode({
      id,
      type: 'context',
      position: { x: 1130, y: 80 },
      size: { width: 320, height: 400 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: mergedData,
    });
    return;
  }

  canvasState.updateNode(id, { data: mergedData });
}

// Maps responseNodeId -> thread prompt node ID for O(1) routing of response events
const serverResponseToThreadMap = new Map<string, string>();

function syncEventToCanvasState(event: string, payload: PrimaryWorkbenchEventPayload): void {
  if (event === 'workbench-open') {
    const path = payload.path as string;
    if (!path) return;
    const title = (payload.title as string) || basename(path);
    const id = `md-${hashPath(path)}`;

    if (!canvasState.getNode(id)) {
      const placement = getMarkdownPlacement();
      canvasState.addNode({
        id,
        type: 'markdown',
        position: placement,
        size: { width: 720, height: 600 },
        zIndex: 1,
        collapsed: false,
        pinned: false,
        data: { path, title, content: '', rendered: '' },
      });
    } else {
      const existing = canvasState.getNode(id);
      if (!existing) return;
      canvasState.updateNode(id, { data: { ...existing.data, path, title } });
    }

    broadcastWorkbenchEvent('canvas-layout-update', {
      layout: canvasState.getLayout(),
      sessionId: primaryWorkbenchSessionId,
      timestamp: new Date().toISOString(),
    });
  } else if (event === 'ext-app-open') {
    const toolCallId = payload.toolCallId as string;
    if (!toolCallId) return;
    const id =
      typeof payload.nodeId === 'string' && payload.nodeId.length > 0
        ? payload.nodeId
        : toolCallId.startsWith('ext-app-')
          ? toolCallId
          : `ext-app-${toolCallId}`;
    const dataPatch = {
      mode: 'ext-app',
      toolCallId,
      nodeId: id,
      ...(typeof payload.title === 'string' && payload.title.trim().length > 0 ? { title: payload.title.trim() } : {}),
      html: payload.html,
      toolInput: payload.toolInput,
      serverName: payload.serverName,
      toolName: payload.toolName,
      appSessionId: payload.appSessionId,
      transportConfig: payload.transportConfig,
      resourceUri: payload.resourceUri,
      toolDefinition: payload.toolDefinition,
      resourceMeta: payload.resourceMeta,
      sessionStatus: payload.sessionStatus,
      sessionError: payload.sessionError,
      hostMode: 'hosted',
      trustedDomain: true,
      ...(payload.chartConfig ? { chartConfig: payload.chartConfig } : {}),
    };
    const existing = canvasState.getNode(id);
    if (existing) {
      const previousSessionId = nodeAppSessionId(existing);
      const nextSessionId = typeof payload.appSessionId === 'string' ? payload.appSessionId : null;
      if (previousSessionId && nextSessionId && previousSessionId !== nextSessionId) {
        closeMcpAppSession(previousSessionId);
      }
      canvasState.updateNode(id, {
        data: { ...existing.data, ...dataPatch },
        ...extAppEventGeometryPatch(existing, payload),
      });
    } else {
      const reusableNodeId =
        typeof payload.serverName === 'string' &&
        typeof payload.toolName === 'string' &&
        payload.serverName &&
        payload.toolName
          ? findReusableCanvasExtAppNodeId(payload.serverName, payload.toolName)
          : null;
      if (reusableNodeId) {
        const reusableNode = canvasState.getNode(reusableNodeId);
        if (!reusableNode) return;
        const previousSessionId = nodeAppSessionId(reusableNode);
        const nextSessionId = typeof payload.appSessionId === 'string' ? payload.appSessionId : null;
        if (previousSessionId && nextSessionId && previousSessionId !== nextSessionId) {
          closeMcpAppSession(previousSessionId);
        }
        canvasState.updateNode(reusableNodeId, {
          data: { ...reusableNode.data, ...dataPatch },
          ...extAppEventGeometryPatch(reusableNode, payload),
        });
        return;
      }
      const pw = typeof payload.width === 'number' ? payload.width : 720;
      const ph = typeof payload.height === 'number' ? payload.height : 500;
      const autoPos = findOpenCanvasPosition(canvasState.getLayout().nodes, pw, ph);
      const px = typeof payload.x === 'number' ? payload.x : autoPos.x;
      const py = typeof payload.y === 'number' ? payload.y : autoPos.y;
      canvasState.addNode({
        id,
        type: 'mcp-app',
        position: { x: px, y: py },
        size: { width: pw, height: ph },
        zIndex: 1,
        collapsed: false,
        pinned: false,
        data: dataPatch,
      });
    }
  } else if (event === 'ext-app-update') {
    canvasState.withSuppressedRecording(() => {
      const toolCallId = payload.toolCallId as string;
      if (!toolCallId) return;
      const payloadNodeId = typeof payload.nodeId === 'string' ? payload.nodeId : '';
      const id =
        (payloadNodeId && canvasState.getNode(payloadNodeId) ? payloadNodeId : null) ||
        findCanvasExtAppNodeId(toolCallId) ||
        (typeof payload.serverName === 'string' && typeof payload.toolName === 'string'
          ? findOnlyPendingCanvasExtAppNodeId(payload.serverName, payload.toolName)
          : null);
      if (!id) return;
      const existing = canvasState.getNode(id);
      if (existing) {
        canvasState.updateNode(id, { data: { ...existing.data, html: payload.html } });
      }
    });
  } else if (event === 'ext-app-result') {
    canvasState.withSuppressedRecording(() => {
      const toolCallId = payload.toolCallId as string;
      if (!toolCallId) return;
      const payloadNodeId = typeof payload.nodeId === 'string' ? payload.nodeId : '';
      const id =
        (payloadNodeId && canvasState.getNode(payloadNodeId) ? payloadNodeId : null) ||
        findCanvasExtAppNodeId(toolCallId) ||
        (typeof payload.serverName === 'string' && typeof payload.toolName === 'string'
          ? findOnlyPendingCanvasExtAppNodeId(payload.serverName, payload.toolName)
          : null);
      if (!id) return;
      if (payload.success === false) {
        closeNodeAppSession(canvasState.getNode(id));
        canvasState.removeNode(id);
        return;
      }
      const existing = canvasState.getNode(id);
      if (existing) {
        canvasState.updateNode(id, {
          data: {
            ...existing.data,
            toolResult: normalizeExtAppToolResult({
              result: payload.result,
              success: typeof payload.success === 'boolean' ? payload.success : undefined,
              error: typeof payload.error === 'string' ? payload.error : undefined,
              content: typeof payload.content === 'string' ? payload.content : undefined,
              detailedContent: typeof payload.detailedContent === 'string' ? payload.detailedContent : undefined,
            }),
          },
        });
      }
    });
  } else if (event === 'context-cards') {
    syncContextNodeToCanvasState({ cards: Array.isArray(payload.cards) ? payload.cards : [] }, { forceCreate: true });
  } else if (event === 'context-usage') {
    syncContextNodeToCanvasState({
      currentTokens: payload.currentTokens,
      tokenLimit: payload.tokenLimit,
      messagesLength: payload.messagesLength,
      utilization: payload.utilization,
      nearLimit: payload.nearLimit,
    });
    // The same numbers feed the top-bar context meter of the attached session.
    const used = Number(payload.currentTokens);
    const total = Number(payload.tokenLimit);
    if (Number.isFinite(used) && Number.isFinite(total) && total > 0) {
      agentPresence.reportContextUsage({ used: Math.max(0, used), total });
    }
  } else if (event === 'aux-open') {
    const existing = canvasState.getNode('context-main');
    const auxTabs = Array.isArray(existing?.data.auxTabs)
      ? [...(existing.data.auxTabs as Array<Record<string, unknown>>), payload]
      : [payload];
    syncContextNodeToCanvasState({ auxTabs }, { forceCreate: true });
  } else if (event === 'aux-close') {
    const existing = canvasState.getNode('context-main');
    if (!existing) return;
    if (payload.mode === 'all') {
      syncContextNodeToCanvasState({ auxTabs: [] });
      return;
    }
    const auxTabs = Array.isArray(existing.data.auxTabs)
      ? (existing.data.auxTabs as Array<Record<string, unknown>>).filter((tab) => tab.id !== payload.id)
      : [];
    syncContextNodeToCanvasState({ auxTabs });
  } else if (event === 'canvas-status' || event === 'execution-phase') {
    const id = 'status-main';
    if (!canvasState.getNode(id)) {
      canvasState.addNode({
        id,
        type: 'status',
        position: { x: 40, y: 80 },
        size: { width: 300, height: 120 },
        zIndex: 0,
        collapsed: false,
        pinned: false,
        data: { phase: 'idle', message: '', elapsed: 0 },
      });
    }
  } else if (event === 'canvas-response-start') {
    const responseNodeId = payload.responseNodeId as string;
    const promptNodeId = payload.promptNodeId as string;
    if (!responseNodeId) return;

    const promptNode = promptNodeId ? canvasState.getNode(promptNodeId) : null;
    if (promptNode && Array.isArray(promptNode.data.turns)) {
      // A new response supersedes the thread's active one: its stream ends here,
      // and its late deltas no longer route to this thread.
      const superseded = promptNode.data._activeResponseId;
      if (typeof superseded === 'string') serverResponseToThreadMap.delete(superseded);
      serverResponseToThreadMap.set(responseNodeId, promptNodeId);
      setPromptProducerLive(promptNodeId, true);
      const currentTurns = (promptNode.data.turns as Array<Record<string, unknown>>).map((turn) =>
        turn.role === 'assistant' && turn.status === 'streaming' ? { ...turn, status: 'complete' } : turn,
      );
      currentTurns.push({ role: 'assistant', text: '', status: 'streaming', responseId: responseNodeId });
      canvasState.updateNode(promptNodeId, {
        data: {
          ...promptNode.data,
          turns: currentTurns,
          threadStatus: 'streaming',
          _activeResponseId: responseNodeId,
        },
      });
      return;
    }

    const pos = promptNode
      ? { x: promptNode.position.x, y: promptNode.position.y + promptNode.size.height + 24 }
      : { x: 380, y: 1480 };

    canvasState.addNode({
      id: responseNodeId,
      type: 'response',
      position: pos,
      size: { width: 720, height: 400 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: { content: '', status: 'streaming', promptNodeId },
    });
    setPromptProducerLive(responseNodeId, true);

    if (promptNodeId) {
      canvasState.addEdge({
        id: `edge-${promptNodeId}-${responseNodeId}`,
        from: promptNodeId,
        to: responseNodeId,
        type: 'flow',
        animated: true,
      });
    }
  } else if (event === 'canvas-response-delta') {
    const responseNodeId = payload.responseNodeId as string;
    if (!responseNodeId) return;

    const threadId = serverResponseToThreadMap.get(responseNodeId);
    if (threadId) {
      const node = canvasState.getNode(threadId);
      if (node && Array.isArray(node.data.turns)) {
        // Write to this response's own turn: a reply sent mid-stream is now the last turn.
        const currentTurns = (node.data.turns as Array<Record<string, unknown>>).map((turn) =>
          turn.responseId === responseNodeId ? { ...turn, text: payload.content as string, status: 'streaming' } : turn,
        );
        const threadStatus = node.data.threadStatus === 'pending' ? 'pending' : 'streaming';
        canvasState.updateNode(threadId, { data: { ...node.data, turns: currentTurns, threadStatus } });
        return;
      }
    }

    const existing = canvasState.getNode(responseNodeId);
    if (existing) {
      canvasState.updateNode(responseNodeId, {
        data: { ...existing.data, content: payload.content, status: 'streaming' },
      });
    }
  } else if (event === 'canvas-response-complete') {
    const responseNodeId = payload.responseNodeId as string;
    if (!responseNodeId) return;

    const threadId = serverResponseToThreadMap.get(responseNodeId);
    if (threadId) {
      const node = canvasState.getNode(threadId);
      if (node && Array.isArray(node.data.turns)) {
        const currentTurns = (node.data.turns as Array<Record<string, unknown>>).map((turn) =>
          turn.responseId === responseNodeId ? { ...turn, text: payload.content as string, status: 'complete' } : turn,
        );
        // A reply sent while this response streamed keeps the thread pending for its own answer.
        const awaitingReply = node.data.threadStatus === 'pending';
        canvasState.updateNode(threadId, {
          data: {
            ...node.data,
            turns: currentTurns,
            threadStatus: awaitingReply ? 'pending' : 'answered',
            _activeResponseId: undefined,
          },
        });
        if (!awaitingReply) setPromptProducerLive(threadId, false);
      }
      serverResponseToThreadMap.delete(responseNodeId);
      return;
    }

    const existing = canvasState.getNode(responseNodeId);
    if (existing) {
      canvasState.updateNode(responseNodeId, {
        data: { ...existing.data, content: payload.content, status: 'complete' },
      });
    }
    setPromptProducerLive(responseNodeId, false);
    const promptNodeId = existing?.data.promptNodeId as string | undefined;
    if (promptNodeId) {
      const edgeId = `edge-${promptNodeId}-${responseNodeId}`;
      const edge = canvasState.getEdges().find((e) => e.id === edgeId);
      if (edge) {
        canvasState.removeEdge(edgeId);
        canvasState.addEdge({ ...edge, animated: false });
      }
    }

    if (promptNodeId) {
      const promptNode = canvasState.getNode(promptNodeId);
      if (promptNode) {
        canvasState.updateNode(promptNodeId, {
          data: { ...promptNode.data, status: 'answered', responseNodeId },
        });
      }
    }
  }
}

export function emitPrimaryWorkbenchEvent(event: string, payload: PrimaryWorkbenchEventPayload = {}): void {
  rotatePrimaryWorkbenchSessionIfNeeded();
  const envelope = {
    ...payload,
    sessionId: primaryWorkbenchSessionId,
    timestamp: new Date().toISOString(),
  };
  if (event === 'context-cards') {
    boardReplay.current.contextCards = { ...envelope };
  }
  syncEventToCanvasState(event, envelope);
  // Events can create server state. Apply them to their producer's board before
  // deciding whether they belong in the human's currently visible projection.
  if (
    !canvasState.isBackgroundBoard &&
    primaryWorkbenchAutoOpenEnabled &&
    (event === 'workbench-open' || event === 'ext-app-open')
  ) {
    ensureCanvasBrowserOpen(primaryWorkbenchAutoOpenEnabled, hasWorkbenchSubscribers(), getCanvasServerPort());
  }
  broadcastWorkbenchEvent(event, envelope);
}

export function consumePrimaryWorkbenchIntents(limit = 24): PrimaryWorkbenchIntent[] {
  const requested = Number.isFinite(limit) ? Math.floor(limit) : 24;
  const count = Math.max(1, Math.min(100, requested));
  if (pendingWorkbenchIntents.length === 0) return [];
  return pendingWorkbenchIntents.splice(0, count);
}

export function openPrimaryWorkbenchPath(pathLike: string, workspaceRoot = process.cwd()): string | null {
  const safePath = resolve(pathLike);
  if (!isMarkdownFile(safePath)) return null;
  if (!existsSync(safePath)) return null;

  const base = startCanvasServer({ workspaceRoot });
  if (!base) return null;
  setPrimaryWorkbenchPath(safePath, 'open-primary');
  return `${base}/workbench`;
}

// ── Server startup ────────────────────────────────────────────

export interface CanvasServerOptions {
  port?: number;
  workspaceRoot?: string;
  autoOpenBrowser?: boolean;
  allowPortFallback?: boolean;
  allowExternalMcp?: boolean;
}

// SDK/MCP producers can own cards before an HTTP listener starts.
canvasState.setMoveRuntimeBlockers(() => {
  const blockers = new Map<string, string>();
  for (const id of traceManager.ownedNodeIds) blockers.set(id, 'the trace manager still owns this card');
  for (const [response, prompt] of serverResponseToThreadMap) {
    blockers.set(response, 'an active response is routed to this card');
    blockers.set(prompt, 'an active response is routed to this prompt');
  }
  for (const intent of pendingWorkbenchIntents) {
    if (intent.type !== 'canvas-prompt') continue;
    for (const id of [
      intent.payload.nodeId,
      intent.payload.parentNodeId,
      ...(Array.isArray(intent.payload.contextNodeIds) ? intent.payload.contextNodeIds : []),
    ]) {
      if (typeof id === 'string') blockers.set(id, 'a queued prompt still refers to this card');
    }
  }
  return blockers;
});

export function startCanvasServer(options: CanvasServerOptions = {}): string | null {
  if (server) {
    return typeof server.port === 'number' ? loopbackBaseUrl(server.port) : null;
  }

  // An explicit `options.workspaceRoot` wins. Otherwise honor PMX_CANVAS_WORKSPACE_ROOT
  // (Finding I escape hatch) before falling back to the launch cwd, so a host that
  // spawns from an incidental dir (e.g. ~/.copilot) can still pin the real project root
  // for the daemon it binds — not just for the MCP same-workspace lookup.
  const envWorkspaceRoot = process.env.PMX_CANVAS_WORKSPACE_ROOT?.trim();
  const workspaceRoot = options.workspaceRoot ?? (envWorkspaceRoot ? resolve(envWorkspaceRoot) : process.cwd());
  activeWorkspaceRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (options.autoOpenBrowser !== undefined) {
    primaryWorkbenchAutoOpenEnabled = options.autoOpenBrowser;
  }

  // A recorded agent read changes what the workbench marks as read; tell the
  // browser only (an MCP notification would make a read cause more reads).
  canvasState.setContextReadListener((boardId) => {
    emitPrimaryWorkbenchEvent('context-status-changed', { boardId });
    // The live session lens counts reads (AgentContext.dc.html).
    agentPresence.noteRead();
  });

  // Ensure direct HTTP server usage records undo/redo history, not just PmxCanvas.start().
  canvasState.onMutation((info) => {
    mutationHistory.record({
      description: info.description,
      operationType: info.operationType,
      forward: info.forward,
      inverse: info.inverse,
    });
  });

  // ── Canvas persistence: set workspace root and load saved state ──
  canvasState.setWorkspaceRoot(activeWorkspaceRoot);
  canvasState.setTheme(initialCanvasThemeSetting as CanvasTheme);
  const loaded = canvasState.loadFromDisk({ clearExisting: true });
  // Unattended-approval policy: hold pending gates whose TTL elapsed.
  startGateTtlSweeper((event, payload) => emitPrimaryWorkbenchEvent(event, payload));
  startBackupScheduler();
  setCanvasLayoutUpdateEmitter(() => {
    emitPrimaryWorkbenchEvent('canvas-layout-update', { layout: canvasState.getLayout() });
  });
  if (loaded) {
    console.log('  Canvas state restored from .pmx-canvas/canvas.db');
    const rehydrate = () => startBoardRuntime({ forceRehydrateExtApps: true });
    if (options.allowExternalMcp === false) withoutExternalMcp(rehydrate);
    else rehydrate();
  }

  rotatePrimaryWorkbenchSessionIfNeeded();

  // M11: PMX_WEB_CANVAS_PORT (server-specific) wins, then PMX_CANVAS_PORT — so
  // setting only the client var no longer splits the client and server ports.
  const preferredPort =
    options.port ??
    Number(
      process.env.PMX_WEB_CANVAS_PORT ??
        process.env.PMX_CANVAS_PORT ??
        // Amp orbs assign the portal port via $PORT (gated on AMP_ORB so a
        // stray PORT in normal shells never shifts the default).
        (process.env.AMP_ORB ? process.env.PORT || undefined : undefined) ??
        DEFAULT_PORT,
    );
  const portCandidates =
    options.port === 0
      ? [0]
      : options.allowPortFallback === false
        ? [preferredPort > 0 ? Math.floor(preferredPort) : DEFAULT_PORT]
        : buildPortCandidates(preferredPort);

  for (const portCandidate of portCandidates) {
    try {
      server = Bun.serve({
        hostname: DEFAULT_HOST,
        port: portCandidate,
        idleTimeout: 0,
        // Last-resort boundary: any throw that escapes the fetch handler must NOT
        // render Bun's default dev error overlay (HTTP 500 text/html disclosing the
        // absolute server source path + stack). Return a clean JSON 500 and log the
        // real error server-side only. Operation dispatch has its own catch
        // (operations/http.ts); this covers the hand-written routes too.
        error(error) {
          logWorkbenchWarning('serverFetch', error);
          return responseJson({ ok: false, error: 'Internal server error.' }, 500);
        },
        async fetch(req) {
          const url = new URL(req.url);

          if (url.pathname === '/health') {
            // `pid` lets `serve status` report the ACTUAL serving process even
            // when the pid file is stale (e.g. an adapter respawned the server
            // outside `serve --daemon` — 0.3.2 report Finding P). `persistence`
            // surfaces silent save failures (M4): the canvas keeps serving from
            // memory, but ok:false means durability is degraded. `version` lets
            // `pmx-canvas smoke` verify the RUNNING server, not just the CLI —
            // version skew between the two is a known failure mode.
            return responseJson({
              ok: true,
              workspace: activeWorkspaceRoot,
              pid: process.pid,
              version: serverPackageVersion(),
              // The stamp open tabs reload on, read once per process: after a rebuild it lags
              // dist/ on disk, and already-open tabs keep old JS until the server restarts.
              bundleStamp: canvasBundleStamp(),
              contracts: [CANVAS_APP_WRITE_CONTRACT],
              persistence: canvasState.persistenceHealth,
            });
          }

          if (url.pathname === '/favicon.ico' || url.pathname === '/favicon.svg') {
            return serveCanvasFavicon();
          }

          if (url.pathname === '/artifact' && url.searchParams.has('path')) {
            return handleArtifactView(activeWorkspaceRoot, url);
          }

          // Standalone surfaces answer HEAD like GET (status + headers, no body):
          // tooling probes these advertised URLs, and a HEAD 404 against a
          // working GET reads as a broken surface (0.3.2 report Finding O).
          // Bun.serve strips the body and keeps the true Content-Length on HEAD,
          // so the GET handler's response is returned as-is.
          if (url.pathname === '/api/canvas/json-render/view' && (req.method === 'GET' || req.method === 'HEAD')) {
            return handleJsonRenderView(url);
          }

          if (url.pathname === '/api/canvas/frame-documents' && req.method === 'POST') {
            return handleCreateFrameDocument(req);
          }

          // HEAD lets clients revalidate a minted frame URL after reconnect
          // (Finding S) without downloading the whole document.
          if (
            url.pathname.startsWith('/api/canvas/frame-documents/') &&
            (req.method === 'GET' || req.method === 'HEAD')
          ) {
            return handleFrameDocument(url.pathname);
          }

          if (url.pathname === '/api/canvas/iframe-probe' && (req.method === 'GET' || req.method === 'HEAD')) {
            return handleIframeProbe();
          }

          if (url.pathname.startsWith('/api/canvas/surface/') && (req.method === 'GET' || req.method === 'HEAD')) {
            return handleNodeSurface(url.pathname, url);
          }

          if (url.pathname === '/' || url.pathname === '/workbench' || url.pathname === '/artifact') {
            return new Response(canvasSpaHtml(url), {
              headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
              },
            });
          }

          if (url.pathname === '/api/file' && req.method === 'GET') {
            return handleRead(activeWorkspaceRoot, url.searchParams.get('path') ?? '');
          }

          if (url.pathname === '/api/workbench/state' && req.method === 'GET') {
            return handleWorkbenchState();
          }

          if (url.pathname === '/api/workbench/open' && req.method === 'POST') {
            return handleWorkbenchOpen(req);
          }

          if (url.pathname === '/api/workbench/events' && req.method === 'GET') {
            return handleWorkbenchEvents(req);
          }

          if (url.pathname === '/api/workbench/poll' && req.method === 'GET') {
            return handleWorkbenchPoll(req, url);
          }

          if (url.pathname === '/api/workbench/intent' && req.method === 'POST') {
            return handleWorkbenchIntent(req);
          }

          // Operation registry routes (plan-005): every registered operation is
          // dispatched here — webview automation, /api/canvas/*, /api/ext-app/*,
          // theme/update/viewport/annotation/refresh (plan-009 C1 slices 1-3). A
          // null return falls through to the remaining hand-written routes
          // (SSE, binary, HTML/static serving, and the server-coupled handlers).
          if (url.pathname === '/api/canvas/attachments' && req.method === 'POST') {
            const boardId = url.searchParams.get('boardId')?.trim() ?? '';
            const name = url.searchParams.get('name')?.trim() ?? '';
            const mime = url.searchParams.get('mime')?.trim() || 'application/octet-stream';
            const x = Number(url.searchParams.get('x') ?? 40);
            const y = Number(url.searchParams.get('y') ?? 40);
            if (!boardId || !name || !Number.isFinite(x) || !Number.isFinite(y))
              return responseJson({ ok: false, error: 'boardId, name, and finite x/y are required.' }, 400);
            if (name.length > MAX_ATTACHMENT_NAME_LENGTH)
              return responseJson(
                { ok: false, error: `Attachment name exceeds ${MAX_ATTACHMENT_NAME_LENGTH} characters.` },
                400,
              );
            if (Number(req.headers.get('content-length') ?? 0) > MAX_ATTACHMENT_BYTES)
              return responseJson({ ok: false, error: 'Attachment exceeds the 20 MiB limit.' }, 413);
            const bytes = await readBoundedBody(req, MAX_ATTACHMENT_BYTES);
            if (!bytes) return responseJson({ ok: false, error: 'Attachment exceeds the 20 MiB limit.' }, 413);
            if (bytes.byteLength === 0) return responseJson({ ok: false, error: 'Attachment is empty.' }, 400);
            if (canvasState.activeBoardId !== boardId)
              return responseJson({ ok: false, error: 'The captured target board is no longer active.' }, 409);
            if (!isWorkbenchToken(req.headers.get('x-pmx-workbench-token')))
              return responseJson({ ok: false, error: 'A trusted human upload is required.' }, 403);
            const attachment = withCurrentActor({ actor: 'human', source: 'browser' }, () =>
              canvasState.storeAttachment({ boardId, name, mime, bytes }),
            );
            if (!attachment) return responseJson({ ok: false, error: 'Board not found.' }, 404);
            const obstacles = canvasState.getLayout().nodes;
            const position = overlapsAny({ x, y }, 440, 360, obstacles, 48)
              ? findOpenCanvasPosition(obstacles, 440, 360, 48)
              : { x, y };
            const { node } = withCurrentActor({ actor: 'human', source: 'browser' }, () =>
              addCanvasNode({
                type: 'file',
                title: name,
                data: { attachmentId: attachment.id, mime, size: attachment.size },
                ...position,
                defaultWidth: 440,
                defaultHeight: 360,
                fileMode: 'auto',
              }),
            );
            const created = canvasState.createDocumentImport(attachment.id, {
              x: node.position.x,
              y: node.position.y + 400,
            });
            const documentImport = created;
            emitPrimaryWorkbenchEvent('canvas-layout-update', { layout: canvasState.getLayout() });
            return responseJson({ ok: true, attachment, nodeId: node.id, import: documentImport }, 201);
          }

          const attachmentBytesMatch = url.pathname.match(/^\/api\/canvas\/attachments\/([^/]+)\/bytes$/);
          if (attachmentBytesMatch && (req.method === 'GET' || req.method === 'HEAD')) {
            const id = decodeURIComponent(attachmentBytesMatch[1]!);
            const attachment = canvasState.getAttachment(id);
            if (!attachment || !canvasState.listBoards().some((board) => board.id === attachment.boardId))
              return responseJson({ ok: false, error: 'Attachment not found.' }, 404);
            const bytes = canvasState.readAttachmentBytes(id);
            if (!bytes) return responseJson({ ok: false, error: 'Attachment bytes are missing.' }, 404);
            return new Response(req.method === 'HEAD' ? null : new Blob([Uint8Array.from(bytes)]), {
              headers: {
                'Content-Type': 'application/octet-stream',
                'Content-Length': String(bytes.byteLength),
                'Content-Disposition': attachmentDisposition(attachment.name),
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'no-store',
              },
            });
          }

          if (url.pathname.startsWith('/api/')) {
            const operationResponse = await dispatchOperationRoute(req, url);
            if (operationResponse) return operationResponse;
          }

          if (url.pathname === '/api/workbench/webview/screenshot' && req.method === 'POST') {
            return handleWorkbenchWebViewScreenshot(req);
          }

          if (url.pathname === '/api/file/save' && req.method === 'POST') {
            return handleSave(activeWorkspaceRoot, req);
          }

          if (url.pathname === '/api/render' && req.method === 'POST') {
            return handleRender(req);
          }

          if (url.pathname.startsWith('/api/canvas/image/') && req.method === 'GET') {
            return await handleCanvasImage(activeWorkspaceRoot, url.pathname);
          }

          // HEAD answers like GET (see the standalone-surface note above): a PDF
          // viewer probes this URL for type/length before fetching the bytes.
          if (url.pathname.startsWith('/api/canvas/exports/') && (req.method === 'GET' || req.method === 'HEAD')) {
            return handleBoardExportFile(url);
          }

          if (url.pathname === '/api/canvas/file-bytes' && (req.method === 'GET' || req.method === 'HEAD')) {
            return await handleCanvasFileBytes(activeWorkspaceRoot, url);
          }

          if (url.pathname === '/api/canvas/open-external' && req.method === 'POST') {
            return handleOpenExternalSurface(req, getCanvasServerPort());
          }

          // Every other /api/canvas/ax* route, pinned-context, and code-graph is
          // registry-served (plan-007 slices; plan-009 C1 slice 2 folded the GET
          // reads + activity/interaction/PATCH): src/server/operations/ops/ax-*.ts.

          if (url.pathname === '/api/canvas/prompt' && req.method === 'POST') {
            return handleCanvasPrompt(req);
          }

          // Static files for canvas SPA bundle
          if (url.pathname.startsWith('/canvas/')) {
            const staticResponse = serveCanvasStatic(url.pathname);
            if (staticResponse) return staticResponse;
          }

          return responseText('Not found', 404);
        },
      });
      return typeof server.port === 'number' ? loopbackBaseUrl(server.port) : null;
    } catch (error) {
      logWorkbenchWarning('startCanvasServer candidate failed', error, { portCandidate });
      server = null;
    }
  }
  // No port bound: stop the timers started above, so a failed start leaves nothing running.
  stopGateTtlSweeper();
  stopBackupScheduler();
  return null;
}

export function stopCanvasServer(): void {
  // A failed flush must leave the live server and its runtime state available for recovery.
  canvasState.close();
  stopGateTtlSweeper();
  stopBackupScheduler();
  clearFrameDocuments();
  agentPresence.reset();
  humanPresence.reset();
  intentRegistry.reset();
  closeAllMcpAppSessions();
  cancelCodeGraphRecompute();
  setCanvasLayoutUpdateEmitter(null);
  // Queued behind any start still in flight, so the view that start creates is closed too.
  void stopCanvasAutomationWebView().catch((error) => {
    logWorkbenchWarning('stopCanvasServer stopCanvasAutomationWebView', error);
  });
  if (server) {
    server.stop(true);
    server = null;
  }
  for (const wake of workbenchPollWaiters) wake();
}

export function getCanvasServerPort(): number | null {
  return server && typeof server.port === 'number' ? server.port : null;
}

// Re-exports
export {
  closeMcpAppHostSession,
  focusMcpAppHostSession,
  getMcpAppHostSnapshot,
  isTrustedMcpAppDomain,
  listMcpAppHostSessions,
  markMcpAppHostSessionOpenedExternally,
  preRegisterKnownMcpAppHostCapabilities,
  registerMcpAppHostCapability,
  routeMcpAppCandidateToHost,
} from './mcp-app-host.js';
export type {
  McpAppCandidateInput,
  McpAppHostCapability,
  McpAppHostCapabilityState,
  McpAppHostRoutingResult,
  McpAppHostSession,
  McpAppHostSnapshot,
} from './mcp-app-host.js';
