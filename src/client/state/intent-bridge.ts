import { signal } from '@preact/signals';
import { canvasArea, canvasFitInsets } from '../canvas/canvas-area';
import { showToast } from './attention-bridge';
import {
  boxBoard,
  boxLayoutRevision,
  isBoxWorkbench,
  isHostedWorkbench,
  keepsOwnCamera,
  visitBoard,
  workbenchFetch,
} from './workbench-transport';
import { cameraSchema } from '../../shared/tour.js';
import type { CanvasEdge, CanvasNodeState } from '../types';
import { addEdge, canvasInteractionEpoch, nodes } from './canvas-store';
import { activeBoardId, boardsLoaded } from './boards-store';
import { humanClientId } from './human-store';
function logRequestError(action: string, error: unknown): void {
  console.error(`[intent-bridge] ${action} failed`, error);
}

/** Direct user actions only. Never call from layout reconciliation, steering playback or iframe messages. */
export function hasBoardChat(): boolean {
  const board = document.documentElement.dataset.pmxMac;
  return !!board && !tabAgentKey && board === activeBoardId.value && (!visitBoard || board === visitBoard);
}

// A card may be expanded, collapsed or remounted while its delivery is still pending.
const attempts = signal(new Map<string, { id: string; message: string; pending: boolean }>());
export function boardAction(surface: string, source: string) {
  const key = JSON.stringify([activeBoardId.value, surface, source]);
  return {
    get pending() {
      return attempts.value.get(key)?.pending ?? false;
    },
    async send(message: string, deliver: (id: string) => Promise<boolean>) {
      const previous = attempts.peek().get(key);
      if (previous?.pending) return false;
      const id = previous?.message === message ? previous.id : crypto.randomUUID();
      attempts.value = new Map(attempts.peek()).set(key, { id, message, pending: true });
      let sent = false;
      try {
        sent = await deliver(id);
        return sent;
      } finally {
        const next = new Map(attempts.peek());
        if (sent) next.delete(key);
        else next.set(key, { id, message, pending: false });
        attempts.value = next;
      }
    },
  };
}

export async function askBoardChat(
  message: string,
  board = activeBoardId.value,
  job?: string,
  requestId?: string,
): Promise<boolean> {
  if (!hasBoardChat() || !board || board !== activeBoardId.value) {
    showToast('remove', 'Pi not started', 'Reopen the original board from Boards & connections.');
    return false;
  }
  const id = job ? `pmx-import:${job}` : (requestId ?? crypto.randomUUID());
  const error = await new Promise<string>((resolve) => {
    const reply = `pmx-agent-reply-${id}`;
    const finish = (event?: Event) => {
      clearTimeout(timer);
      window.removeEventListener(reply, finish);
      resolve(event ? (event as CustomEvent<string>).detail : 'Check Chat before retrying.');
    };
    const timer = setTimeout(finish, 20000);
    window.addEventListener(reply, finish);
    window.dispatchEvent(new CustomEvent('pmx-agent-request', { detail: JSON.stringify({ id, board, message, job }) }));
  });
  if (error && activeBoardId.value === board) showToast('remove', 'Pi did not confirm', error);
  return !error;
}

/**
 * Per-tab identity: an AGENT driving the workbench UI from its own pane opens
 * `/workbench?agent=<key>` and every write from that tab is booked as that
 * agent — before this, UI-driven agent tests carried the human marker and the
 * human was told "you rejected a gate" they never saw (0.5.0 readiness).
 */
export const tabAgentKey: string | null = (() => {
  try {
    const value = new URLSearchParams(window.location.search).get('agent')?.trim();
    return value ? value.slice(0, 64) : null;
  } catch {
    return null;
  }
})();

/**
 * Every workbench-originated request carries this marker so the server never
 * synthesizes an auto-ghost for it — a human dragging or editing in the
 * browser is not agent activity (the ghost cursor shows AGENT moves). A tab
 * opened with `?agent=<key>` identifies as that agent instead.
 */
function withWorkbenchMarker(init?: RequestInit): RequestInit {
  if (isHostedWorkbench()) return init ?? {};
  const headers = { ...(init?.headers as Record<string, string> | undefined) };
  if (tabAgentKey) {
    headers['x-pmx-source'] = tabAgentKey;
  } else {
    headers['X-PMX-Workbench'] = '1';
    const token = (window as Window & { __PMX_WORKBENCH_TOKEN?: unknown }).__PMX_WORKBENCH_TOKEN;
    if (typeof token === 'string') headers['X-PMX-Workbench-Token'] = token;
  }
  return { ...init, headers };
}

/**
 * A write the server refused (fence, edit lock, validation) must not fail
 * silently: the human sees the server's reason. Reads stay quiet.
 */
function reportRefusedWrite(res: Response, init: RequestInit | undefined, body: unknown, incidental = false): void {
  if (res.ok || (init?.method ?? 'GET').toUpperCase() === 'GET') return;
  const error =
    body !== null && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : '';
  if (res.status === 409 && isBoxWorkbench()) {
    window.dispatchEvent(new Event('pmx-box-refresh'));
    if (incidental && error === 'Board changed. Refresh before retrying.') return;
  }
  showToast('remove', 'Change refused', error || `The server answered ${res.status}.`);
}

async function readJsonBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function attachDocumentFromClient(
  file: File,
  boardId: string,
  x: number,
  y: number,
  placement: 'auto' | 'click',
): Promise<void> {
  // Browsers have no type for GLB. Storing it keeps the 3D preview after a rename.
  const mime = file.type || (/\.glb$/i.test(file.name) ? 'model/gltf-binary' : '');
  const query = new URLSearchParams({ boardId, name: file.name, mime, x: String(x), y: String(y) });
  if (placement === 'click') query.set('placement', placement);
  let title = 'Attachment not confirmed';
  let detail = 'Check the board before retrying.';
  try {
    const res = await workbenchFetch(
      `/api/canvas/attachments?${query}`,
      withWorkbenchMarker({ method: 'POST', body: file }),
    );
    const body = await readJsonBody(res);
    if (res.ok && body && typeof body === 'object' && 'ok' in body && body.ok === true) {
      if (activeBoardId.value === boardId) showToast('context', 'Document attached', file.name);
      return;
    }
    if (!res.ok) {
      title = 'File not attached';
      detail =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : `The server answered ${res.status}.`;
      if (res.status === 409 && isBoxWorkbench()) window.dispatchEvent(new Event('pmx-box-refresh'));
    }
  } catch (error) {
    logRequestError('attachDocument', error);
    detail = 'Connection failed. Check the board before retrying.';
  }
  if (activeBoardId.value === boardId) showToast('remove', title, `${file.name}: ${detail}`);
}

export async function requestJson<T>(action: string, url: string, fallback: T, init?: RequestInit): Promise<T> {
  try {
    const res = await workbenchFetch(url, withWorkbenchMarker(init));
    const body = await readJsonBody(res);
    reportRefusedWrite(res, init, body);
    if (body === null) throw new Error(`${res.status} response had no JSON body`);
    return body as T;
  } catch (error) {
    logRequestError(action, error);
    return fallback;
  }
}

export async function requestOk(action: string, url: string, init?: RequestInit): Promise<{ ok: boolean }> {
  try {
    const res = await workbenchFetch(url, withWorkbenchMarker(init));
    if (!res.ok) reportRefusedWrite(res, init, await readJsonBody(res));
    return { ok: res.ok };
  } catch (error) {
    logRequestError(action, error);
    return { ok: false };
  }
}

export async function requestBestEffort(
  action: string,
  url: string,
  init?: RequestInit,
  incidental = false,
): Promise<void> {
  try {
    const res = await workbenchFetch(url, withWorkbenchMarker(init));
    if (!res.ok) reportRefusedWrite(res, init, await readJsonBody(res), incidental);
  } catch (error) {
    logRequestError(action, error);
  }
}

/** Dispatch user intents from the canvas to the server (for TUI consumption). */
export async function sendIntent(type: string, payload: Record<string, unknown> = {}): Promise<{ ok: boolean }> {
  return requestJson(
    'sendIntent',
    '/api/workbench/intent',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, payload }),
    },
  );
}

/**
 * Veto a forming ghost intent at the mutation gate, then queue steering for the
 * active agent session only when the server accepted the veto.
 */
export async function vetoGhostIntent(intent: {
  id: string;
  kind: string;
  label?: string;
  reason?: string;
}): Promise<boolean> {
  const what = intent.label?.trim() || `${intent.kind} intent`;
  const message = `Veto: do not ${what}${intent.reason ? ` — ${intent.reason}` : ''}.`;
  const cleared = await requestJson<{ ok?: boolean; cleared?: boolean }>(
    'vetoGhostIntent',
    `/api/canvas/ax/intent/${encodeURIComponent(intent.id)}`,
    { ok: false, cleared: false },
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vetoed: true }),
    },
  );
  if (cleared.cleared !== true) return false;
  await requestBestEffort('vetoGhostSteering', '/api/canvas/ax/steer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, source: 'browser' }),
  });
  return true;
}

/** A refused obsolete read is distinct from a failed preview the human can retry. */
export async function renderMarkdown(
  markdown: string,
  nodeId?: string,
  expectedBoardId: string | null = activeBoardId.value,
): Promise<{ html: string | null; obsolete: boolean }> {
  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown, ...(nodeId ? { nodeId, expectedBoardId } : {}) }),
  };
  try {
    const res = await workbenchFetch('/api/render', withWorkbenchMarker(init));
    const body = (await readJsonBody(res)) as { html?: string } | null;
    // The browser may not have received the board-switch event yet. Carry the
    // server's refusal to the caller instead of relying on its local board ID.
    if (res.status === 409) return { html: null, obsolete: true };
    reportRefusedWrite(res, init, body);
    return { html: res.ok ? (body?.html ?? null) : null, obsolete: false };
  } catch (error) {
    logRequestError('renderMarkdown', error);
    return { html: null, obsolete: false };
  }
}

/** Fetch file content from the server. `content` is undefined when the read failed — never `''`. */
export async function fetchFile(path: string): Promise<{
  content?: string;
  provenance?: unknown;
}> {
  return requestJson('fetchFile', `/api/file?path=${encodeURIComponent(path)}`, {});
}

/** Fetch current workbench state. */
export async function fetchWorkbenchState(): Promise<Record<string, unknown>> {
  return requestJson('fetchWorkbenchState', '/api/workbench/state', {});
}

/** Open a markdown file in the workbench/canvas. */
export async function openWorkbenchFile(path: string): Promise<{ ok: boolean }> {
  return requestOk('openWorkbenchFile', '/api/workbench/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

/** Fetch canvas state from server. */
export async function fetchCanvasState(expectedBoardId: string | null): Promise<Record<string, unknown>> {
  return requestJson(
    'fetchCanvasState',
    `/api/canvas/state?includeBlobs=true&expectedBoardId=${encodeURIComponent(expectedBoardId ?? 'null')}`,
    {},
  );
}

export async function saveCanvasTheme(theme: string): Promise<{ ok: boolean; theme?: string }> {
  return requestJson(
    'saveCanvasTheme',
    '/api/canvas/theme',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    },
  );
}

/** Fetch available slash commands for prompt completion. */
export async function fetchSlashCommands(): Promise<Array<{ name: string; description: string }>> {
  return [];
}

/** Submit a new canvas prompt. */
export async function submitCanvasPrompt(
  text: string,
  position?: { x: number; y: number },
  parentNodeId?: string,
  contextNodeIds?: string[],
  threadNodeId?: string,
): Promise<{ ok: boolean; nodeId?: string; error?: string }> {
  if (!text.trim()) return { ok: false, error: 'Prompt text is required' };
  return requestJson(
    'submitCanvasPrompt',
    '/api/canvas/prompt',
    { ok: false, error: 'Network error' },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        ...(position ? { position } : {}),
        ...(parentNodeId ? { parentNodeId } : {}),
        ...(contextNodeIds && contextNodeIds.length > 0 ? { contextNodeIds } : {}),
        ...(threadNodeId ? { threadNodeId } : {}),
      }),
    },
  );
}

/** Submit a reply into an existing prompt thread. */
export async function submitThreadReply(
  threadNodeId: string,
  text: string,
): Promise<{ ok: boolean; nodeId?: string; error?: string }> {
  return submitCanvasPrompt(text, undefined, undefined, undefined, threadNodeId);
}

/** Push canvas node updates to server. */
export async function pushCanvasUpdate(
  updates: Array<{
    id: string;
    position?: { x: number; y: number };
    size?: { width: number; height: number };
    collapsed?: boolean;
    zIndex?: number;
  }>,
  options: { recordHistory?: boolean; expectedBoardRevision?: number; fullLayout?: boolean; arrange?: boolean } = {},
): Promise<void> {
  // A click raises the card and content can auto-fit it. Neither is the person's edit.
  const incidental = options.recordHistory === false && updates.every((u) => !u.position && u.collapsed === undefined);
  await requestBestEffort(
    'pushCanvasUpdate',
    '/api/canvas/update',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.expectedBoardRevision !== undefined
          ? { 'x-pmx-board-revision': String(options.expectedBoardRevision) }
          : {}),
      },
      body: JSON.stringify({
        updates,
        ...(options.arrange && { arrange: true }),
        // A full snapshot can contain stale geometry even from this tab's own earlier gesture.
        ...(options.fullLayout ? { expectedBoardRevision: options.expectedBoardRevision ?? boxLayoutRevision() } : {}),
        ...(boardsLoaded.value ? { expectedBoardId: activeBoardId.value } : {}),
        ...(options.recordHistory === false ? { recordHistory: false } : {}),
      }),
    },
    incidental,
  );
}

/** Render the server-confirmed edge immediately, without waiting for SSE/polling. */
export async function createEdgeFromClient(
  from: string,
  to: string,
  type: string,
  label?: string,
  options: {
    toBoardId?: string;
    expectedBoardId?: string | null;
    expectedTargetRevisions?: Record<string, number>;
  } = {},
): Promise<{ ok: boolean; id?: string }> {
  const epoch = canvasInteractionEpoch.value;
  const result = await requestJson<({ ok: true } & CanvasEdge) | { ok: false; error?: string }>(
    'createEdgeFromClient',
    '/api/canvas/edge',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, type, label, ...options }),
    },
  );
  if (epoch === canvasInteractionEpoch.value && nodes.value.has(from) && (options.toBoardId || nodes.value.has(to))) {
    if (result.ok) {
      const { ok, ...edge } = result;
      addEdge(edge);
    } else if (!result.error) {
      showToast('remove', 'Connection not added', 'Could not reach the server. Try again.');
    }
  }
  return result;
}

/** Create a canvas node via the server. Returns the new node ID. */
export async function createNodeFromClient(opts: {
  type?: string;
  title?: string;
  content?: string;
  data?: Record<string, unknown>;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  boardId?: string;
  expectedBoardId?: string;
}): Promise<{ ok: boolean; id?: string; node?: CanvasNodeState }> {
  return requestJson(
    'createNodeFromClient',
    '/api/canvas/node',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
  );
}

/** Update a canvas node via the server. */
export async function updateNodeFromClient(
  id: string,
  patch: {
    position?: { x: number; y: number };
    size?: { width: number; height: number };
    collapsed?: boolean;
    pinned?: boolean;
    title?: string;
    content?: string;
    data?: Record<string, unknown>;
    /** Groups: replace the membership list (positions preserved). */
    children?: string[];
    refresh?: boolean;
    expectedContentRevision?: number;
    expectedBoardId?: string | null;
    expectedFileContent?: string;
    persistFile?: boolean;
  },
): Promise<{
  ok: boolean;
  id?: string;
  node?: CanvasNodeState;
  contentRevision?: number;
  lastEditedBy?: CanvasNodeState['lastEditedBy'];
}> {
  return requestJson(
    'updateNodeFromClient',
    `/api/canvas/node/${encodeURIComponent(id)}`,
    { ok: false },
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
}

/** Refresh a webpage node from its persisted URL on the server. */
export async function refreshWebpageNodeFromClient(
  id: string,
  url?: string,
): Promise<{ ok: boolean; id?: string; error?: string }> {
  return requestJson(
    'refreshWebpageNodeFromClient',
    `/api/canvas/node/${encodeURIComponent(id)}/refresh`,
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(url ? { url } : {}),
    },
  );
}

function displayedGuard(id: string) {
  const board = activeBoardId.value;
  const node = nodes.value.get(id);
  if (board && node && isHostedWorkbench() && !isBoxWorkbench())
    return { expectedBoardId: board, expectedContentRevision: node.contentRevision ?? 0 };
}

/** Remove a canvas node via the server. */
export async function removeNodeFromClient(
  id: string,
  guard = displayedGuard(id),
): Promise<{ ok: boolean; removed?: string }> {
  const query = guard
    ? `?${new URLSearchParams({ ...guard, expectedContentRevision: String(guard.expectedContentRevision) })}`
    : '';
  return requestJson(
    'removeNodeFromClient',
    `/api/canvas/node/${encodeURIComponent(id)}${query}`,
    { ok: false },
    {
      method: 'DELETE',
    },
  );
}

// ── PMX-AX node interactions ──────────────────────────────────

export interface AxInteractionRequest {
  type: string;
  sourceNodeId: string;
  payload?: Record<string, unknown>;
  sourceSurface?: 'native-node' | 'json-render' | 'html-node' | 'mcp-app' | 'adapter';
}

export interface AxInteractionResponse {
  ok: boolean;
  type?: string;
  sourceNodeId?: string;
  primitive?: unknown;
  status?: number;
  code?: string;
  error?: string;
}

/** Fetch the compact AX state snapshot pushed into AX-enabled surfaces. */
export async function fetchAxSurfaceState(): Promise<unknown> {
  return requestJson<unknown>('fetchAxSurfaceState', '/api/canvas/ax/surface-snapshot', null);
}

/** Ask the server to open a node's surface in the system browser. */
export async function openNodeInSystemBrowserRequest(
  nodeId: string,
  url?: string,
): Promise<{ ok: boolean; opened: boolean }> {
  return requestJson<{ ok: boolean; opened: boolean }>(
    'openNodeInSystemBrowserRequest',
    '/api/canvas/open-external',
    { ok: false, opened: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, url }),
    },
  );
}

/** Submit a capability-gated AX interaction from a native node control. */
export async function submitAxInteractionFromClient(input: AxInteractionRequest): Promise<AxInteractionResponse> {
  return requestJson<AxInteractionResponse>(
    'submitAxInteractionFromClient',
    '/api/canvas/ax/interaction',
    { ok: false, code: 'request-failed', error: 'Request failed' },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceSurface: 'native-node', ...input, source: 'browser' }),
    },
  );
}

const cameraKey = () => `pmx-camera:${visitBoard ?? boxBoard() ?? activeBoardId.value}`;

/** Commit the current viewport to the authoritative server state. */
export async function updateViewportFromClient(
  viewport: { x: number; y: number; scale: number },
  options: { recordHistory?: boolean } = {},
): Promise<{ ok: boolean }> {
  if (keepsOwnCamera()) {
    sessionStorage.setItem(cameraKey(), JSON.stringify(viewport));
    return { ok: true };
  }
  return requestJson(
    'updateViewportFromClient',
    '/api/canvas/viewport',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...viewport,
        ...clientWindowSize(),
        clientId: humanClientId,
        ...(boardsLoaded.value ? { expectedBoardId: activeBoardId.value } : {}),
        ...(options.recordHistory === false ? { recordHistory: false } : {}),
      }),
    },
  );
}

/**
 * This window's size, sent alongside every viewport write so a later agent
 * `fit` computes against the human's REAL window instead of a hardcoded
 * 1440x900 (0.4.6 orb feedback #2: fit clipped nodes on both sides).
 */
function clientWindowSize():
  | {
      clientWidth: number;
      clientHeight: number;
      clientInsets: { top: number; bottom: number };
    }
  | Record<string, never> {
  if (typeof window === 'undefined') return {};
  // The CANVAS REGION, not the window — with the rail + top-bar shell a
  // window-sized fit would hide nodes under the chrome.
  const area = canvasArea();
  const clientWidth = Math.round(area.width);
  const clientHeight = Math.round(area.height);
  if (!clientWidth || !clientHeight) return {};
  const { top, bottom } = canvasFitInsets();
  return { clientWidth, clientHeight, clientInsets: { top, bottom } };
}

/**
 * Report this window's size WITHOUT touching the stored viewport. The
 * viewport op defaults every omitted coordinate to the server's CURRENT
 * viewport, so a body carrying only the size records the size and leaves the
 * viewport exactly as it was — never echoing a stale client viewport back over
 * the server's. Called on connect and on resize so an agent `fit` has the real
 * window size before the human ever pans or zooms.
 */
export async function reportClientViewportSize(): Promise<void> {
  if (keepsOwnCamera()) return;
  if (isHostedWorkbench() && !boardsLoaded.value) return;
  const size = clientWindowSize();
  if (!('clientWidth' in size)) return;
  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...size,
      ...(boardsLoaded.value ? { expectedBoardId: activeBoardId.value } : {}),
      recordHistory: false,
    }),
  };
  try {
    const res = await workbenchFetch('/api/canvas/viewport', withWorkbenchMarker(init));
    // Resize observations can cross a board switch. Discard that stale report,
    // without telling the human an edit failed; actual camera writes still report refusals.
    if (!res.ok && res.status !== 409) reportRefusedWrite(res, init, await readJsonBody(res));
  } catch (error) {
    logRequestError('reportClientViewportSize', error);
  }
}

export function boxViewport() {
  if (!keepsOwnCamera()) return undefined;
  try {
    const returning = cameraSchema.safeParse(window.history?.state?.portalCamera);
    if (returning.success) return returning.data;
    return cameraSchema.safeParse(JSON.parse(sessionStorage.getItem(cameraKey()) ?? 'null')).data;
  } catch {
    return undefined;
  }
}

// ── Group API ─────────────────────────────────────────────────

/** Create a group containing the given child node IDs. */
export async function createGroupFromClient(opts: {
  title?: string;
  childIds?: string[];
  color?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}): Promise<{ ok: boolean; id?: string }> {
  return requestJson(
    'createGroupFromClient',
    '/api/canvas/group',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
  );
}

/** Add nodes to an existing group; `childLayout` packs the children (the header's auto-arrange). */
export async function addToGroupFromClient(
  groupId: string,
  childIds: string[],
  childLayout?: 'grid' | 'column' | 'flow',
): Promise<{ ok: boolean }> {
  return requestJson(
    'addToGroupFromClient',
    '/api/canvas/group/add',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId, childIds, ...(childLayout ? { childLayout } : {}) }),
    },
  );
}

/** Replace a group's membership (positions preserved) — how a single child leaves. */
export async function setGroupChildrenFromClient(groupId: string, children: string[]): Promise<{ ok: boolean }> {
  return updateNodeFromClient(groupId, { children, ...displayedGuard(groupId) });
}

/**
 * Ungroup = dissolve (children released, frame removed). The SAME server op
 * an agent's `canvas_group { action: "ungroup" }` runs, so both sides get the
 * identical board and one undo step.
 */
export async function ungroupFromClient(groupId: string): Promise<{ ok: boolean }> {
  return requestJson(
    'ungroupFromClient',
    '/api/canvas/group/ungroup',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId, ...displayedGuard(groupId) }),
    },
  );
}

// ── Snapshot API ──────────────────────────────────────────────

export interface CanvasSnapshotInfo {
  id: string;
  name: string;
  createdAt: string;
  nodeCount: number;
  edgeCount: number;
}

export async function listSnapshots(): Promise<CanvasSnapshotInfo[]> {
  return requestJson<CanvasSnapshotInfo[]>('listSnapshots', '/api/canvas/snapshots?all=true', []);
}

export async function saveSnapshot(name: string): Promise<{ ok: boolean; snapshot?: CanvasSnapshotInfo }> {
  return requestJson(
    'saveSnapshot',
    '/api/canvas/snapshots',
    { ok: false },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    },
  );
}

export async function restoreSnapshot(id: string): Promise<{ ok: boolean }> {
  return requestJson('restoreSnapshot', `/api/canvas/snapshots/${id}`, { ok: false }, { method: 'POST' });
}

export async function deleteSnapshot(id: string): Promise<{ ok: boolean }> {
  return requestJson('deleteSnapshot', `/api/canvas/snapshots/${id}`, { ok: false }, { method: 'DELETE' });
}

/** Patch an edge in place (label/type/style/animated) via the server. */
export async function updateEdgeFromClient(
  edgeId: string,
  patch: {
    kind?: string | null;
    reason?: string | null;
    label?: string;
    type?: string;
    style?: string;
    animated?: boolean;
  },
  expectedBoardId = activeBoardId.value,
): Promise<{ ok: boolean }> {
  return requestJson(
    'updateEdgeFromClient',
    `/api/canvas/edge/${encodeURIComponent(edgeId)}`,
    { ok: false },
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, expectedBoardId }),
    },
  );
}

/** Remove a canvas edge via the server. */
export async function removeEdgeFromClient(
  edgeId: string,
  expectedBoardId = activeBoardId.value,
): Promise<{ ok: boolean }> {
  return requestJson(
    'removeEdgeFromClient',
    '/api/canvas/edge',
    { ok: false },
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edge_id: edgeId, expectedBoardId }),
    },
  );
}
