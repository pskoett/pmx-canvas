import { randomUUID } from 'node:crypto';
import { workbenchToken } from './workbench-auth.js';
import { existsSync, statSync, appendFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { boardCatalogEpoch, canvasState } from './canvas-state.js';
import { boardsPayload } from './operations/ops/boards.js';
import { getMcpAppHostSnapshot } from './mcp-app-host.js';
import { setPromptProducerLive, settleAbandonedPromptNode } from './canvas-operations.js';
import { createBoardLocal } from './board-local.js';
import { intentRegistry } from './intent-registry.js';
import { agentPresence } from './agent-presence.js';
import { humanPresence } from './human-presence.js';
import { traceManager } from './trace-manager.js';
import { readJson, responseJson, responseText, malformedJsonResponse } from './http-responses.js';
import { setBrowserSubscriberState, ensureCanvasBrowserOpen } from './browser-launcher.js';
import { canvasBundleStamp, serverPackageVersion, resolveWorkspaceMarkdownPath } from './canvas-assets.js';
import { createWorkbenchSync } from './workbench-sync.js';
import { WorkbenchImages } from '../shared/workbench-images.js';
import { packImages, packPollImages } from './workbench-images.js';

export interface PrimaryWorkbenchEventPayload {
  [key: string]: unknown;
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

export type PrimaryWorkbenchCanvasPromptHandler = (request: PrimaryWorkbenchCanvasPromptRequest) => Promise<void>;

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

// ── Workbench event ring (proxy-safe polling transport) ─────────
// Buffering proxies (e.g. the Amp orb portal) hold a long-lived SSE response
// open and never flush it to the browser, so an EventSource client behind one
// receives nothing and the canvas never boots. Every broadcast event is also
// recorded here with a monotonic seq; GET /api/workbench/poll replays them as
// a normal, completed JSON response that any proxy delivers. Bounded:
// a client whose `since` fell off the ring gets a fresh connect snapshot,
// which fully rebuilds client state (same events an SSE connect sends).
const WORKBENCH_EVENT_RING_MAX = 500;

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

const textEncoder = new TextEncoder();

export function createWorkbenchRuntime(
  getWorkspaceRoot: () => string,
  getCanvasServerPort: () => number | null,
  independentViewers = false,
) {
  let disposed = false;
  const pingTimers = new Set<ReturnType<typeof setInterval>>();
  const boardReplay = createBoardLocal(() => ({
    path: null as string | null,
    contextCards: null as Record<string, unknown> | null,
  }));

  const primaryWorkbenchSessionId = `pmx-${randomUUID()}`;
  let nextWorkbenchEventId = 1;
  let nextWorkbenchSubscriberId = 1;
  const workbenchSubscribers = new Map<
    number,
    { controller: ReadableStreamDefaultController<Uint8Array>; images?: WorkbenchImages }
  >();
  let primaryWorkbenchAutoOpenEnabled = true;
  const pendingWorkbenchIntents: PrimaryWorkbenchIntent[] = [];
  let nextWorkbenchIntentId = 1;
  let workbenchEventSeq = 0;
  const workbenchEventRing: Array<{
    seq: number;
    event: string;
    payload: PrimaryWorkbenchEventPayload;
    background: boolean;
    generation: number;
  }> = [];
  const workbenchPollWaiters = new Set<(event?: string) => void>();
  let remoteEdgesSignature = '';
  const workbenchEventListeners = new Set<(event: string) => void>();
  const {
    syncEventToCanvasState,
    serverResponseToThreadMap,
    handleCanvasPrompt,
    setPrimaryWorkbenchCanvasPromptHandler,
  } = createWorkbenchSync(
    primaryWorkbenchSessionId,
    broadcastWorkbenchEvent,
    enqueuePrimaryWorkbenchIntent,
    () => disposed,
  );

  function toSseFrame(event: string, payload: PrimaryWorkbenchEventPayload): Uint8Array {
    const id = nextWorkbenchEventId++;
    const lines = [`id: ${id}`, `event: ${event}`, `data: ${JSON.stringify(payload)}`, ''];
    return textEncoder.encode(`${lines.join('\n')}\n`);
  }

  /** In-process invalidation observers share the same events as daemon SSE clients. */
  function onWorkbenchEvent(listener: (event: string) => void): () => void {
    workbenchEventListeners.add(listener);
    return () => {
      workbenchEventListeners.delete(listener);
    };
  }

  function bufferEvent(event: string, payload: PrimaryWorkbenchEventPayload, background: boolean) {
    workbenchEventRing.push({
      seq: ++workbenchEventSeq,
      event,
      payload,
      background,
      generation: canvasState.boardLifetimeGeneration,
    });
    if (workbenchEventRing.length > WORKBENCH_EVENT_RING_MAX) workbenchEventRing.shift();
    for (const wake of workbenchPollWaiters) wake(event);
  }

  function broadcastWorkbenchEvent(event: string, payload: PrimaryWorkbenchEventPayload): void {
    if (event === 'canvas-layout-update') payload = { ...payload, geometryRevision: canvasState.liveGeometryRevision };
    if (!independentViewers && canvasState.isBackgroundBoard) {
      bufferEvent(event, { ...payload, boardId: canvasState.activeBoardId }, true);
      if (
        event === 'canvas-layout-update' ||
        event === 'canvas-node-update' ||
        event === 'canvas-geometry-update' ||
        event === 'boards-changed'
      )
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
    payload = { ...payload, boardId: canvasState.activeBoardId };
    let remoteEdgesChanged = false;
    // A node update replaces one card of the board a layout describes, so viewers
    // check it against the same board, activation and revision.
    const boardFrame =
      event === 'canvas-layout-update' || event === 'canvas-node-update' || event === 'canvas-geometry-update';
    if (independentViewers && boardFrame) payload.boardRevision = canvasState.boardStorageRevision;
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
    if (
      boardFrame ||
      event === 'context-pins-changed' ||
      event === 'canvas-tour-step' ||
      event === 'canvas-tour-exit'
    ) {
      payload = {
        ...payload,
        catalogEpoch: boardCatalogEpoch,
        boardGeneration: independentViewers ? canvasState.boardGeneration : canvasState.visibleBoardGeneration,
        boardId: canvasState.activeBoardId,
      };
    }
    bufferEvent(event, payload, false);
    let frame: Uint8Array | undefined;
    for (const [subscriberId, { controller, images }] of workbenchSubscribers.entries()) {
      try {
        const packed = boardFrame && images ? packImages(event, payload, images) : payload;
        if (packed !== payload) controller.enqueue(toSseFrame(event, packed));
        else {
          frame ??= toSseFrame(event, payload);
          controller.enqueue(frame);
        }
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

  function setPrimaryWorkbenchAutoOpenEnabled(enabled: boolean): void {
    primaryWorkbenchAutoOpenEnabled = enabled;
  }

  function isPrimaryWorkbenchAutoOpenEnabled(): boolean {
    return primaryWorkbenchAutoOpenEnabled;
  }

  function hasWorkbenchSubscribers(): boolean {
    return workbenchSubscribers.size > 0;
  }

  function syncCanvasBrowserOpenedFromSubscribers() {
    if (!disposed) setBrowserSubscriberState(hasWorkbenchSubscribers());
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

    const safePath = resolveWorkspaceMarkdownPath(getWorkspaceRoot(), primaryWorkbenchPath);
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

  async function handleWorkbenchOpen(req: Request): Promise<Response> {
    const body = await readJson(req);
    if (body === null) return malformedJsonResponse();
    const pathLike = typeof body.path === 'string' ? body.path : '';
    const safePath = resolveWorkspaceMarkdownPath(getWorkspaceRoot(), pathLike);
    if (!safePath) return responseText('Invalid path', 400);
    if (!existsSync(safePath)) return responseText('File not found', 404);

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
    scoped = independentViewers,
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
        // Offer a fresh tab even when a rebuild keeps the same package version.
        version: serverPackageVersion(),
        bundleStamp: canvasBundleStamp(),
        timestamp: new Date().toISOString(),
      },
    });
    // Establish ownership in this ordered stream before layouts and live tour
    // commands. The separate catalog HTTP response may arrive after either.
    events.push({ event: 'boards-changed', payload: boardsPayload(false, scoped) });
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
        ...(independentViewers ? { boardRevision: canvasState.boardStorageRevision } : {}),
        boardGeneration: canvasState.boardGeneration,
        boardId: canvasState.activeBoardId,
        geometryRevision: canvasState.liveGeometryRevision,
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
  async function handleWorkbenchPoll(req: Request, url: URL, visiting = false): Promise<Response> {
    const scoped = independentViewers || visiting;
    const requestedSessionId = url.searchParams.get('session')?.trim() ?? '';
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw === null ? Number.NaN : Number(sinceRaw);
    const waitMs = Math.min(1000, Math.max(0, Number(url.searchParams.get('waitMs')) || 0));
    const sameSession = !requestedSessionId || requestedSessionId === primaryWorkbenchSessionId;
    const streaming = independentViewers && url.searchParams.get('cursorStream') === '1';
    const needed = (event?: string) => !streaming || event !== 'human-presence';
    const caughtUp =
      since === workbenchEventSeq ||
      (streaming &&
        since < workbenchEventSeq &&
        since >= (workbenchEventRing[0]?.seq ?? 1) - 1 &&
        !workbenchEventRing.some((entry) => entry.seq > since && needed(entry.event)));
    if (sameSession && waitMs > 0 && caughtUp && !req.signal.aborted) {
      await new Promise<void>((resolve) => {
        const wake = (event?: string) => {
          if (needed(event)) finish();
        };
        const finish = (): void => {
          if (!workbenchPollWaiters.delete(wake)) return;
          clearTimeout(timer);
          req.signal.removeEventListener('abort', finish);
          resolve();
        };
        const timer = setTimeout(finish, waitMs);
        workbenchPollWaiters.add(wake);
        req.signal.addEventListener('abort', finish, { once: true });
        if (req.signal.aborted) finish();
      });
    }
    if (req.signal.aborted || disposed) return new Response(null, { status: 204 });
    // Recheck retention after waiting: an event burst can evict this cursor.
    const ringHeadSeq =
      workbenchEventRing.length > 0 ? (workbenchEventRing[0] as { seq: number }).seq : workbenchEventSeq + 1;
    const usableSince =
      sameSession && Number.isInteger(since) && since >= 0 && since <= workbenchEventSeq && since + 1 >= ringHeadSeq;
    if (!usableSince) {
      return responseJson({
        ok: true,
        transport: 'poll',
        snapshot: true,
        seq: workbenchEventSeq,
        sessionId: primaryWorkbenchSessionId,
        events: packPollImages(req, buildWorkbenchConnectSnapshot(requestedSessionId, scoped)),
      });
    }
    const entries = workbenchEventRing.filter((entry) => entry.seq > since && needed(entry.event));
    const boardEntries = (
      scoped
        ? entries.filter(
            (entry) =>
              entry.event === 'theme-changed' ||
              (entry.event !== 'boards-changed' && entry.payload.boardId === canvasState.activeBoardId),
          )
        : entries.filter((entry) => !entry.background)
    ).map(({ seq, event, payload, generation }) => ({
      seq,
      event,
      payload:
        scoped && event === 'theme-changed'
          ? { theme: payload.theme }
          : visiting &&
              (event === 'canvas-layout-update' ||
                event === 'canvas-node-update' ||
                event === 'canvas-geometry-update' ||
                event === 'context-pins-changed' ||
                event === 'canvas-tour-step' ||
                event === 'canvas-tour-exit')
            ? { ...payload, catalogEpoch: boardCatalogEpoch, boardGeneration: generation }
            : payload,
    }));
    if (scoped && entries.some((entry) => entry.event === 'boards-changed')) {
      boardEntries.unshift({ seq: workbenchEventSeq, event: 'boards-changed', payload: boardsPayload(false, true) });
    }
    return responseJson({
      ok: true,
      transport: 'poll',
      snapshot: false,
      seq: workbenchEventSeq,
      sessionId: primaryWorkbenchSessionId,
      events: packPollImages(req, boardEntries),
    });
  }

  function handleWorkbenchEvents(req: Request): Response {
    const reqUrl = new URL(req.url);
    const requestedSessionId = reqUrl.searchParams.get('session')?.trim() ?? '';
    const subscriberId = nextWorkbenchSubscriberId++;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const images = reqUrl.searchParams.has('images') ? new WorkbenchImages() : undefined;
        workbenchSubscribers.set(subscriberId, { controller, images });
        syncCanvasBrowserOpenedFromSubscribers();
        for (const { event, payload } of buildWorkbenchConnectSnapshot(requestedSessionId)) {
          controller.enqueue(toSseFrame(event, images ? packImages(event, payload, images) : payload));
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
            if (pingTimer) {
              clearInterval(pingTimer);
              pingTimers.delete(pingTimer);
            }
            pingTimer = null;
            workbenchSubscribers.delete(subscriberId);
            syncCanvasBrowserOpenedFromSubscribers();
          }
        }, 8000);
        pingTimers.add(pingTimer);
      },
      cancel() {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimers.delete(pingTimer);
        }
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

  function emitPrimaryWorkbenchEvent(event: string, payload: PrimaryWorkbenchEventPayload = {}): void {
    if (disposed) return;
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

  function consumePrimaryWorkbenchIntents(limit = 24): PrimaryWorkbenchIntent[] {
    const requested = Number.isFinite(limit) ? Math.floor(limit) : 24;
    const count = Math.max(1, Math.min(100, requested));
    if (pendingWorkbenchIntents.length === 0) return [];
    return pendingWorkbenchIntents.splice(0, count);
  }
  // SDK/MCP producers can own cards before an HTTP listener starts.
  function moveRuntimeBlockers() {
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
  }

  function dispose() {
    disposed = true;
    for (const wake of workbenchPollWaiters) wake();
    for (const timer of pingTimers) clearInterval(timer);
    pingTimers.clear();
    for (const { controller } of workbenchSubscribers.values()) controller.close();
    workbenchSubscribers.clear();
    setBrowserSubscriberState(false);
    workbenchEventListeners.clear();
    workbenchEventRing.length = 0;
    pendingWorkbenchIntents.length = 0;
    serverResponseToThreadMap.clear();
    setPrimaryWorkbenchCanvasPromptHandler(null);
  }
  return {
    onWorkbenchEvent,
    setPrimaryWorkbenchAutoOpenEnabled,
    isPrimaryWorkbenchAutoOpenEnabled,
    hasWorkbenchSubscribers,
    syncCanvasBrowserOpenedFromSubscribers,
    setPrimaryWorkbenchCanvasPromptHandler,
    consumePrimaryWorkbenchIntents,
    emitPrimaryWorkbenchEvent,
    handleCanvasPrompt,
    handleWorkbenchState,
    handleWorkbenchOpen,
    handleWorkbenchIntent,
    handleWorkbenchEvents,
    handleWorkbenchPoll,
    setPrimaryWorkbenchPath,
    moveRuntimeBlockers,
    dispose,
  };
}

export type WorkbenchRuntime = ReturnType<typeof createWorkbenchRuntime>;
