import { isWorkbenchToken } from './workbench-auth.js';
import { OperationError } from './operations/types.js';
import { withCurrentActor } from './attribution.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { canvasState } from './canvas-state.js';
import { closeAllMcpAppSessions } from './mcp-app-runtime.js';
import { CANVAS_APP_WRITE_CONTRACT } from '../shared/canvas-app.js';
import { withoutExternalMcp } from './mcp-app-runtime.js';
import { mutationHistory } from './mutation-history.js';
import { normalizeCanvasTheme, type CanvasTheme } from './canvas-db.js';
import {
  attachBoardFile,
  emitCanvasLayoutUpdate,
  cancelCodeGraphRecompute,
  setCanvasLayoutUpdateEmitter,
  startBoardRuntime,
} from './canvas-operations.js';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_NAME_LENGTH } from './document-import.js';
import { dispatchOperationRoute, setOperationEventEmitter } from './operations/index.js';
import { boardsPayload } from './operations/ops/boards.js';
import { intentRegistry } from './intent-registry.js';
import { agentPresence } from './agent-presence.js';
import { activeBoardTask, launchLocalAgent } from './agent-launch.js';
import { humanPresence } from './human-presence.js';
import { startGateTtlSweeper, stopGateTtlSweeper } from './ax-gate-ttl.js';
import { startBackupScheduler, stopBackupScheduler } from './backup.js';
import { setWebviewRunner } from './operations/webview-runner.js';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  buildPortCandidates,
  loopbackBaseUrl,
  handleOpenExternalSurface,
} from './browser-launcher.js';
import { logWorkbenchWarning, readJson, malformedJsonResponse, responseJson, responseText } from './http-responses.js';
import {
  isMarkdownFile,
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
import {
  getCanvasAutomationWebViewStatus,
  stopCanvasAutomationWebView,
  startCanvasAutomationWebView,
  evaluateCanvasAutomationWebView,
  resizeCanvasAutomationWebView,
  screenshotCanvasAutomationWebView,
} from './webview-automation.js';

// ── Server startup ────────────────────────────────────────────

import { createWorkbenchRuntime, type WorkbenchRuntime } from './workbench-events.js';
import { wireSessionReceipts } from './workbench-sync.js';

let server: ReturnType<typeof Bun.serve> | null = null;

let activeWorkspaceRoot = resolve(process.cwd());

const initialCanvasThemeSetting = normalizeCanvasTheme(process.env.PMX_CANVAS_THEME);

function normalizeWorkspaceRoot(workspaceRoot: string): string {
  return resolve(workspaceRoot || process.cwd());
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

export function openPrimaryWorkbenchPath(pathLike: string, workspaceRoot = process.cwd()): string | null {
  const safePath = resolve(pathLike);
  if (!isMarkdownFile(safePath)) return null;
  if (!existsSync(safePath)) return null;

  const base = startCanvasServer({ workspaceRoot });
  if (!base) return null;
  getWorkbench().setPrimaryWorkbenchPath(safePath, 'open-primary');
  return `${base}/workbench`;
}

const subscriptions: Array<() => void> = [];
let runtime: WorkbenchRuntime | null = null;

function getWorkbench(independentViewers = false) {
  if (runtime) return runtime;
  const workbench = createWorkbenchRuntime(() => activeWorkspaceRoot, getCanvasServerPort, independentViewers);
  runtime = workbench;
  const { emitPrimaryWorkbenchEvent } = workbench;
  setOperationEventEmitter(emitPrimaryWorkbenchEvent);
  intentRegistry.setEmitter(emitPrimaryWorkbenchEvent);
  agentPresence.setEmitter(emitPrimaryWorkbenchEvent);
  humanPresence.setEmitter(emitPrimaryWorkbenchEvent);
  wireSessionReceipts(emitPrimaryWorkbenchEvent);
  subscriptions.push(
    canvasState.onWorkItemsChanged(() => {
      if (
        canvasState.getLayout().nodes.some((node) => node.type === 'status' && typeof node.data.workItemId === 'string')
      )
        emitCanvasLayoutUpdate();
    }),
  );
  canvasState.setMoveRuntimeBlockers(workbench.moveRuntimeBlockers);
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

  return workbench;
}

export function initializeLocalWorkbench() {
  getWorkbench();
}

function disposeWorkbench() {
  setCanvasLayoutUpdateEmitter(null);
  if (!runtime) return;
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
  runtime.dispose();
  runtime = null;
  setOperationEventEmitter(null);
  intentRegistry.setEmitter(null);
  agentPresence.setEmitter(null);
  humanPresence.setEmitter(null);
  agentPresence.setSessionStartListener(null);
  agentPresence.setSessionEndListener(null);
  setWebviewRunner(null);
  canvasState.setMoveRuntimeBlockers(() => new Map());
}

export const onWorkbenchEvent: WorkbenchRuntime['onWorkbenchEvent'] = (...args) =>
  getWorkbench().onWorkbenchEvent(...args);

export const setPrimaryWorkbenchAutoOpenEnabled: WorkbenchRuntime['setPrimaryWorkbenchAutoOpenEnabled'] = (...args) =>
  getWorkbench().setPrimaryWorkbenchAutoOpenEnabled(...args);

export const isPrimaryWorkbenchAutoOpenEnabled: WorkbenchRuntime['isPrimaryWorkbenchAutoOpenEnabled'] = (...args) =>
  getWorkbench().isPrimaryWorkbenchAutoOpenEnabled(...args);

export const hasWorkbenchSubscribers: WorkbenchRuntime['hasWorkbenchSubscribers'] = (...args) =>
  getWorkbench().hasWorkbenchSubscribers(...args);

export const syncCanvasBrowserOpenedFromSubscribers: WorkbenchRuntime['syncCanvasBrowserOpenedFromSubscribers'] = (
  ...args
) => getWorkbench().syncCanvasBrowserOpenedFromSubscribers(...args);

export const setPrimaryWorkbenchCanvasPromptHandler: WorkbenchRuntime['setPrimaryWorkbenchCanvasPromptHandler'] = (
  ...args
) => getWorkbench().setPrimaryWorkbenchCanvasPromptHandler(...args);

export const consumePrimaryWorkbenchIntents: WorkbenchRuntime['consumePrimaryWorkbenchIntents'] = (...args) =>
  getWorkbench().consumePrimaryWorkbenchIntents(...args);

export const emitPrimaryWorkbenchEvent: WorkbenchRuntime['emitPrimaryWorkbenchEvent'] = (...args) =>
  getWorkbench().emitPrimaryWorkbenchEvent(...args);

export interface CanvasServerOptions {
  port?: number;
  workspaceRoot?: string;
  autoOpenBrowser?: boolean;
  allowPortFallback?: boolean;
  allowExternalMcp?: boolean;
}

export function startCanvasServer(options: CanvasServerOptions = {}): string | null {
  return listen(options);
}

/** Only the hosted entrypoint binds publicly. Its gate runs before every route, including assets and SSE. */
export function startBoxCanvasServer(workspaceRoot: string, port: number, gate: BoxGate, host = '0.0.0.0') {
  return listen(
    { workspaceRoot, port, allowPortFallback: false, autoOpenBrowser: false, allowExternalMcp: false },
    gate,
    host,
  );
}

export interface BoxSocket {
  message(socket: Bun.ServerWebSocket<BoxSocket>, text: string): void;
  close(): void;
}
type BoxGate = (
  request: Request,
  serve: () => Promise<Response>,
  upgrade: (data: BoxSocket) => boolean,
) => Promise<Response | undefined>;
function gated(gate: BoxGate | undefined, serve: (req: Request) => Promise<Response>) {
  if (gate)
    return (req: Request, listener: Bun.Server<BoxSocket>) =>
      gate(
        req,
        () => serve(req),
        (data) => listener.upgrade(req, { data }),
      );
  return async (req: Request) => {
    let board = req.headers.get('x-pmx-visit');
    if (!board && (req.method === 'GET' || req.method === 'HEAD') && req.url.includes('visit=')) {
      const url = new URL(req.url);
      if (url.pathname.startsWith('/api/canvas/surface/') || url.pathname === '/api/canvas/json-render/view') {
        board = url.searchParams.get('visit');
      }
    }
    if (!board) return serve(req);
    try {
      return await canvasState.withBoard(board, () =>
        req.method === 'GET' && new URL(req.url).pathname === '/api/canvas/boards'
          ? responseJson({ ok: true, ...boardsPayload(false, true) })
          : serve(req),
      );
    } catch (error) {
      if (error instanceof OperationError) return responseJson({ ok: false, error: error.message }, error.status);
      throw error;
    }
  };
}

function listen(options: CanvasServerOptions, gate?: BoxGate, host = DEFAULT_HOST): string | null {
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
  // A headless SDK runtime projects only the local visible board. A new Box listener owns its own projection.
  if (gate && runtime) disposeWorkbench();
  const workbench = getWorkbench(!!gate);
  if (options.autoOpenBrowser !== undefined) {
    workbench.setPrimaryWorkbenchAutoOpenEnabled(options.autoOpenBrowser);
  }

  // A recorded agent read changes what the workbench marks as read; tell the
  // browser only (an MCP notification would make a read cause more reads).
  subscriptions.push(
    canvasState.onContextRead((boardId, read) => {
      workbench.emitPrimaryWorkbenchEvent('context-status-changed', { boardId });
      // Only a delivered, addressed card has a public target. Never tour a context or pin list.
      if (
        !gate &&
        boardId &&
        boardId === canvasState.visibleBoardId &&
        read.channel === 'operation' &&
        read.resource === 'node.get'
      ) {
        const ids = Object.keys(read.readNodes);
        if (ids.length === 1) agentPresence.focusRead(read.source, read.agentId, ids[0]!);
      }
      // The live session lens counts reads (AgentContext.dc.html).
      agentPresence.noteRead();
    }),
  );

  // Ensure direct HTTP server usage records undo/redo history, not just PmxCanvas.start().
  subscriptions.push(
    canvasState.onMutation((info) => {
      mutationHistory.record({
        description: info.description,
        operationType: info.operationType,
        forward: info.forward,
        inverse: info.inverse,
      });
    }),
  );

  // ── Canvas persistence: set workspace root and load saved state ──
  canvasState.setWorkspaceRoot(activeWorkspaceRoot);
  canvasState.setTheme(initialCanvasThemeSetting as CanvasTheme);
  const loaded = canvasState.loadFromDisk({ clearExisting: true });
  if (gate && canvasState.visibleBoardId) canvasState.switchBoard(null);
  // Unattended-approval policy: hold pending gates whose TTL elapsed.
  startGateTtlSweeper(workbench.emitPrimaryWorkbenchEvent);
  startBackupScheduler();
  setCanvasLayoutUpdateEmitter(() => {
    workbench.emitPrimaryWorkbenchEvent('canvas-layout-update', { layout: canvasState.getLayout() });
  });
  if (loaded) {
    console.log('  Canvas state restored from .pmx-canvas/canvas.db');
    const rehydrate = () => startBoardRuntime({ forceRehydrateExtApps: true });
    if (options.allowExternalMcp === false) withoutExternalMcp(rehydrate);
    else rehydrate();
  }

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
      server = Bun.serve<BoxSocket>({
        hostname: host,
        port: portCandidate,
        idleTimeout: 0,
        websocket: {
          maxPayloadLength: 1024,
          backpressureLimit: 32768,
          closeOnBackpressureLimit: true,
          idleTimeout: 15,
          message(ws, message) {
            if (typeof message !== 'string') return ws.close(1003);
            ws.data.message(ws, message);
          },
          close(ws) {
            ws.data.close();
          },
        },
        // Last-resort boundary: any throw that escapes the fetch handler must NOT
        // render Bun's default dev error overlay (HTTP 500 text/html disclosing the
        // absolute server source path + stack). Return a clean JSON 500 and log the
        // real error server-side only. Operation dispatch has its own catch
        // (operations/http.ts); this covers the hand-written routes too.
        error(error) {
          logWorkbenchWarning('serverFetch', error);
          return responseJson({ ok: false, error: 'Internal server error.' }, 500);
        },
        fetch: gated(gate, async (req) => {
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
            return new Response(canvasSpaHtml(url, !!gate), {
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
            return workbench.handleWorkbenchState();
          }

          if (url.pathname === '/api/workbench/open' && req.method === 'POST') {
            return workbench.handleWorkbenchOpen(req);
          }

          if (url.pathname === '/api/workbench/events' && req.method === 'GET') {
            return workbench.handleWorkbenchEvents(req);
          }

          if (url.pathname === '/api/workbench/poll' && req.method === 'GET') {
            return workbench.handleWorkbenchPoll(req, url, !gate && req.headers.has('x-pmx-visit'));
          }

          if (url.pathname === '/api/workbench/intent' && req.method === 'POST') {
            return workbench.handleWorkbenchIntent(req);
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
            const requestId = req.headers.get('idempotency-key');
            if (gate && (!requestId || !/^[0-9a-f-]{36}$/i.test(requestId)))
              return responseJson({ ok: false, error: 'An upload request ID is required.' }, 400);
            try {
              const receipt = withCurrentActor({ actor: 'human', source: 'browser' }, () =>
                attachBoardFile(
                  { boardId, name, mime, bytes, x, y, atClick: url.searchParams.get('placement') === 'click' },
                  gate ? requestId! : undefined,
                ),
              );
              return responseJson(receipt, 201);
            } catch (error) {
              if (error instanceof OperationError)
                return responseJson({ ok: false, error: error.message }, error.status);
              throw error;
            }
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

          const client = url.pathname.slice('/api/canvas/agents/'.length);
          if (
            url.pathname.startsWith('/api/canvas/agents/') &&
            (client === 'amp' || client === 'claude' || client === 'copilot') &&
            req.method === 'POST'
          ) {
            // Runs the person's own `amp` CLI with a prompt: only the workbench they opened may ask.
            if (!isWorkbenchToken(req.headers.get('x-pmx-workbench-token')))
              return responseJson({ ok: false, error: 'Start agents from the workbench.' }, 403);
            const port = getCanvasServerPort();
            try {
              const body = (await req.json().catch(() => null)) as { startedBy?: unknown } | null;
              const name = typeof body?.startedBy === 'string' ? body.startedBy.trim().slice(0, 60) : '';
              const task = activeBoardTask(body, name || 'the local user');
              if (port === null) throw new OperationError('Canvas server is not listening.', 409);
              const launch = await launchLocalAgent({ task, workspaceRoot: activeWorkspaceRoot, port, client });
              return responseJson({ ok: true, mode: 'local', startedBy: task.startedBy, ...launch });
            } catch (error) {
              if (error instanceof OperationError)
                return responseJson({ ok: false, error: error.message }, error.status);
              throw error;
            }
          }

          // Every other /api/canvas/ax* route, pinned-context, and code-graph is
          // registry-served (plan-007 slices; plan-009 C1 slice 2 folded the GET
          // reads + activity/interaction/PATCH): src/server/operations/ops/ax-*.ts.

          if (url.pathname === '/api/canvas/prompt' && req.method === 'POST') {
            return workbench.handleCanvasPrompt(req);
          }

          // Static files for canvas SPA bundle
          if (url.pathname.startsWith('/canvas/')) {
            const staticResponse = serveCanvasStatic(url.pathname);
            if (staticResponse) return staticResponse;
          }

          return responseText('Not found', 404);
        }),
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
  disposeWorkbench();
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
  // Queued behind any start still in flight, so the view that start creates is closed too.
  void stopCanvasAutomationWebView().catch((error) => {
    logWorkbenchWarning('stopCanvasServer stopCanvasAutomationWebView', error);
  });
  if (server) {
    server.stop(true);
    server = null;
  }
  disposeWorkbench();
}

export function getCanvasServerPort(): number | null {
  return server && typeof server.port === 'number' ? server.port : null;
}

export {
  buildMacBrowserOpenScript,
  openUrlInExternalBrowser,
  isCanvasBrowserOpened,
  isCanvasBrowserOpening,
} from './browser-launcher.js';

export { isCanvasBundlePath } from './canvas-assets.js';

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

export type {
  PrimaryWorkbenchEventPayload,
  PrimaryWorkbenchIntent,
  PrimaryWorkbenchCanvasPromptRequest,
} from './workbench-events.js';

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
