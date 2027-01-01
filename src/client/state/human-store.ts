import { computed, signal } from '@preact/signals';
import { desktop } from '../../shared/desktop.js';
import {
  HUMAN_CURSOR_THROTTLE_MS,
  HUMAN_NAME_MAX_LENGTH,
  type HumanPresence,
  type HumanPresenceSnapshot,
} from '../../shared/human-presence.js';
import { requestBestEffort, requestJson, tabAgentKey, vetoGhostIntent } from './intent-bridge';
import { intents, removeIntent } from './intent-store';
import { boxBoard, isBoxWorkbench, isHostedWorkbench, isReadOnlyBoard } from './workbench-transport';

/**
 * Human collaborator presence (rail-chrome-v2 phase 8). This tab reports its
 * cursor (throttled) and the node it is holding; the server fans every tab
 * out over `human-presence` SSE frames. `otherHumans` is what the presence
 * layer draws — never this tab's own cursor.
 */

function sessionScoped(key: string, make: () => string): string {
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing) return existing;
    const value = make();
    window.sessionStorage.setItem(key, value);
    return value;
  } catch {
    return make();
  }
}

export const humanClientId = sessionScoped(
  'pmx-canvas-human-client',
  () => `tab-${Math.random().toString(36).slice(2, 8)}`,
);

function resolveName(): string {
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('name')?.trim().slice(0, HUMAN_NAME_MAX_LENGTH);
    if (fromQuery) {
      window.localStorage.setItem('pmx-canvas-human-name', fromQuery);
      return fromQuery;
    }
    const stored = window.localStorage.getItem('pmx-canvas-human-name')?.trim().slice(0, HUMAN_NAME_MAX_LENGTH);
    if (stored) return stored;
  } catch {
    // storage unavailable: fall through to a generated name
  }
  return `guest-${humanClientId.slice(-4)}`;
}

export const accountName = globalThis.document?.documentElement?.dataset?.accountName;
const macName =
  accountName == null &&
  globalThis.window?.top === globalThis.window &&
  globalThis.location?.hostname === '127.0.0.1' &&
  location.protocol === 'http:' &&
  location.pathname === '/'
    ? desktop().localName
    : undefined;
export const isMacBoard = !!macName;
export const humanName = signal<string>(accountName ?? (macName ? 'You' : resolveName()));
export const humans = signal<HumanPresence[]>([]);
export const presenceId = signal(humanClientId);
export const otherHumans = computed(() => humans.value.filter((human) => human.clientId !== presenceId.value));

/** Change the display label, never the per-tab identity or anyone's access. */
export function setHumanName(name: string): void {
  const value = name.trim().slice(0, HUMAN_NAME_MAX_LENGTH);
  if (!value) return;
  if (macName) {
    void macName.postMessage(value);
    return;
  }
  humanName.value = value;
  try {
    window.localStorage.setItem('pmx-canvas-human-name', value);
  } catch {
    // Storage can be blocked in embedded panes; the current tab still has its name.
  }
  // A link's initial name must not undo an explicit rename on reload.
  const url = new URL(window.location.href);
  if (url.searchParams.has('name')) {
    url.searchParams.delete('name');
    window.history.replaceState(window.history.state, '', url);
  }
  post({ cursor: lastCursor, grabbingNodeId: grabbingNodeId.value });
}

/** Nodes a human took over mid-edit → that human's name, shown as the yield pill for a moment. */
export const yieldedNodes = signal<Map<string, string>>(new Map());

export function applyHumanSnapshot(snapshot: Partial<HumanPresenceSnapshot> | null | undefined): void {
  if (socketActive() || !snapshot || !Array.isArray(snapshot.humans)) return;
  humans.value = snapshot.humans;
}

export const grabbingNodeId = signal<string | null>(null);
export const BOX_CURSOR_INTERVAL_MS = 50;
let lastCursor: { x: number; y: number } | null = null;
let lastSentAt = 0;
let pending: ReturnType<typeof setTimeout> | null = null;
let socket: WebSocket | null = null;
let disconnect: (() => void) | undefined;

if (macName) {
  const refresh = async () => {
    const name = (await macName.postMessage(null)).slice(0, HUMAN_NAME_MAX_LENGTH);
    if (humanName.value === name) return;
    humanName.value = name;
    if (heartbeat) post({ cursor: lastCursor, grabbingNodeId: grabbingNodeId.value });
  };
  window.addEventListener('pmx-name-changed', refresh);
  void refresh();
}

export function socketActive() {
  return socket?.readyState === 1;
}

// Keep polling until the first authenticated snapshot, including on reconnect.
function connectCursor(board: string, token: string, delay = 1000): void {
  const url = new URL('/api/canvas/cursor-socket', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = new URLSearchParams({ board, tab: humanClientId }).toString();
  const account = document.documentElement.dataset.workbenchAccount;
  if (account) url.searchParams.set('account', account);
  let ws: WebSocket;
  try {
    ws = new WebSocket(url);
  } catch {
    return;
  }
  let timer = setTimeout(fallback, 8000);
  disconnect = () => {
    clearTimeout(timer);
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    socket = null;
    document.documentElement.removeAttribute('data-cursor-stream');
  };
  function fallback() {
    const wasLive = socket === ws;
    disconnect?.();
    if (wasLive) {
      post({ cursor: lastCursor });
      // The outstanding poll deliberately skipped motion. Recover a peer's final stop too.
      void requestJson<HumanPresenceSnapshot | null>('fetchHumanPresence', '/api/canvas/human-presence', null).then(
        (snapshot) => {
          if (boxBoard() === board) applyHumanSnapshot(snapshot);
        },
      );
    }
    timer = setTimeout(() => connectCursor(board, token, Math.min(delay * 2, 30000)), delay);
    disconnect = () => clearTimeout(timer);
  }
  ws.onclose = fallback;
  ws.onopen = () => ws.send(token);
  ws.onmessage = (event) => {
    const snapshot = JSON.parse(event.data);
    clearTimeout(timer);
    timer = setTimeout(fallback, 8000);
    if (!socket) {
      delay = 1000;
      socket = ws;
      document.documentElement.setAttribute('data-cursor-stream', '');
      presenceId.value = snapshot.clientId;
      ws.send(JSON.stringify({ cursor: lastCursor }));
    }
    humans.value = snapshot.humans;
  };
}

function post(body: Record<string, unknown>): void {
  // An `?agent=<key>` tab is the agent's view: its pointer is not a human cursor
  // and its drags are not a human edit lock.
  if (isHostedWorkbench() || isReadOnlyBoard() || tabAgentKey) return;
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: humanClientId, name: accountName ? undefined : humanName.value, ...body }),
  };
  if (accountName) {
    void requestJson<{ clientId?: string }>('humanPresence', '/api/canvas/human-presence', {}, init).then((result) => {
      if (result.clientId) presenceId.value = result.clientId;
    });
  } else void requestBestEffort('humanPresence', '/api/canvas/human-presence', init);
}

function flushCursor(): void {
  pending = null;
  lastSentAt = Date.now();
  if (socket?.readyState === 1) socket.send(JSON.stringify({ cursor: lastCursor }));
  else post({ cursor: lastCursor, grabbingNodeId: grabbingNodeId.value });
}

/** Report the pointer in world coordinates (throttled); null when it leaves the canvas. */
export function reportHumanCursor(cursor: { x: number; y: number } | null): void {
  lastCursor = cursor;
  const elapsed = Date.now() - lastSentAt;
  const interval = socketActive() ? 16 : isBoxWorkbench() ? BOX_CURSOR_INTERVAL_MS : HUMAN_CURSOR_THROTTLE_MS;
  if (elapsed >= interval) {
    if (pending) clearTimeout(pending);
    flushCursor();
  } else if (!pending) {
    pending = setTimeout(flushCursor, interval - elapsed);
  }
}

/** Hold / release a node (drag, rename): the edit lock agents must respect. */
export function reportHumanGrab(nodeId: string | null): void {
  grabbingNodeId.value = nodeId;
  post({ cursor: socketActive() ? undefined : lastCursor, grabbingNodeId: nodeId });
}

export function markYielded(nodeId: string, name: string): void {
  const next = new Map(yieldedNodes.value);
  next.set(nodeId, name);
  yieldedNodes.value = next;
  setTimeout(() => {
    const later = new Map(yieldedNodes.value);
    if (later.get(nodeId) === name) {
      later.delete(nodeId);
      yieldedNodes.value = later;
    }
  }, 6000);
}

/**
 * User wins (item 6): the human grabbed a node the agent is mid-edit on. Every
 * explicit intent targeting it is vetoed through the normal veto path (the
 * agent hears it as steering), a Yield entry lands in the timeline, and the
 * node wears a "took over — agent yielded" pill for a moment.
 */
export function takeOverNode(nodeId: string, title: string): void {
  if (tabAgentKey) return;
  const pendingOnNode = [...intents.value.values()].filter(
    (intent) => intent.nodeId === nodeId && !intent.auto && intent.phase === 'forming',
  );
  if (pendingOnNode.length === 0) return;
  const name = humanName.value;
  markYielded(nodeId, name);
  for (const intent of pendingOnNode) {
    void vetoGhostIntent({
      id: intent.id,
      kind: intent.kind,
      label: intent.label,
      reason: `${name} took over “${title}” mid-edit — yield and requeue the change once it is released`,
    }).then((ok) => {
      if (ok) removeIntent(intent.id);
    });
  }
  void requestBestEffort('yieldEvent', '/api/canvas/ax/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'yield',
      summary: `${name} grabbed “${title}” mid-edit — agent yielded, change requeued`,
      nodeIds: [nodeId],
      source: 'browser',
    }),
  });
}

let heartbeat: ReturnType<typeof setInterval> | null = null;
let leave: (() => void) | null = null;

export function stopHumanPresence(): void {
  disconnect?.();
  disconnect = undefined;
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  if (pending) clearTimeout(pending);
  pending = null;
  if (leave) window.removeEventListener('pagehide', leave);
  leave = null;
}

/** Announce this tab and keep it alive; renews a held grab. Call once per connection. */
export function startHumanPresence(token?: string): void {
  stopHumanPresence();
  const board = isBoxWorkbench() && !isReadOnlyBoard() && !tabAgentKey && boxBoard();
  if (board && token) connectCursor(board, token);
  post({ cursor: board && token ? undefined : lastCursor, grabbingNodeId: grabbingNodeId.value });
  heartbeat = setInterval(() => post({ grabbingNodeId: grabbingNodeId.value }), 3000);
  leave = () => {
    try {
      navigator.sendBeacon?.(
        '/api/canvas/human-presence',
        new Blob([JSON.stringify({ clientId: humanClientId, left: true })], { type: 'application/json' }),
      );
    } catch {
      // best effort
    }
  };
  window.addEventListener('pagehide', leave);
}

export function resetHumanPresence(): void {
  humans.value = [];
  yieldedNodes.value = new Map();
  grabbingNodeId.value = null;
  lastCursor = null;
}
