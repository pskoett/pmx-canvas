import {
  SemanticWatchReducer,
  type ContextPinWatchEvent,
  type ConnectWatchEvent,
  type GroupWatchEvent,
  type MoveEndWatchEvent,
  type RemoveWatchEvent,
  type SemanticWatchEvent,
  type SseMessage,
} from '../../shared/semantic-attention.js';
import {
  attentionHistory,
  attentionHistoryOpen,
  attentionHistoryUnread,
  attentionToast,
  pushAttentionHistory,
  resetAttentionState,
  setAttentionPulse,
  setAttentionToast,
  type AttentionEntry,
  type AttentionTone,
} from './attention-store';
import { nearPins } from './near-pin-store';
import { activeBoardId } from './boards-store';

let reducer = new SemanticWatchReducer();
let toastQueue: AttentionEntry[] = [];
let toastTimer: number | null = null;
let pulseTimer: number | null = null;
/** Bumped per pulse and on reset: a frame queued for an older pulse (or board) must not apply. */
let pulseGeneration = 0;
let lastSignature = '';
let lastSignatureAt = 0;
/** Feedback this client raised about its own requests (showToast), not derived from the event stream. */
const localEntries = new WeakSet<AttentionEntry>();

function scheduleTimer(callback: () => void, delayMs: number): number {
  return globalThis.setTimeout(callback, delayMs) as unknown as number;
}

function cancelTimer(timerId: number | null): void {
  if (timerId === null) return;
  globalThis.clearTimeout(timerId);
}

function runOnNextFrame(callback: () => void): void {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    globalThis.requestAnimationFrame(() => callback());
    return;
  }
  callback();
}

function quoteLabel(value: string | null | undefined, fallback: string): string {
  return value && value.trim().length > 0 ? value.trim() : fallback;
}

function summarizeNames(values: string[], limit = 3): string {
  if (values.length === 0) return '';
  if (values.length <= limit) return values.join(', ');
  return `${values.slice(0, limit).join(', ')} +${values.length - limit}`;
}

function uniqueNodeIds(nodeIds: Iterable<string>): string[] {
  return Array.from(new Set(Array.from(nodeIds).filter((nodeId) => nodeId.length > 0)));
}

function makeEntry(
  tone: AttentionTone,
  title: string,
  detail: string,
  nodeIds: string[],
  createdAt = Date.now(),
): AttentionEntry {
  return {
    id: `${tone}-${createdAt}-${Math.random().toString(36).slice(2, 8)}`,
    tone,
    title,
    detail,
    nodeIds: uniqueNodeIds(nodeIds),
    createdAt,
  };
}

function formatReason(reason: string): string {
  if (reason === 'joined cluster') return 'joined a nearby cluster';
  if (reason === 'left cluster') return 'moved away from its cluster';
  if (reason === 'cluster changed') return 'shifted into a different cluster';
  if (reason === 'pinned neighborhood changed') return 'changed the local focus field';
  return reason;
}

function pinTitlesFrom(reasons: string[], verb: 'entered' | 'left'): string[] {
  const pattern = new RegExp(`^${verb} pinned neighborhood of "(.+)"$`);
  return reasons.flatMap((reason) => pattern.exec(reason)?.[1] ?? []);
}

/**
 * NearPin.dc.html §3: one entry naming the node and the pin, saying what the
 * agent gets. "Out of the brief" only once the node is near no pin at all.
 */
function nearPinEntry(name: string, nodeId: string, reasons: string[]): { title: string; body: string } | null {
  const quoted = (titles: string[]) => titles.map((title) => `“${title}”`).join(' and ');
  const entered = pinTitlesFrom(reasons, 'entered');
  if (entered.length > 0) {
    return {
      title: 'Near a pin',
      body: `“${name}” is now near ${quoted(entered)} — the agent gets its title and summary.`,
    };
  }
  const left = pinTitlesFrom(reasons, 'left');
  if (left.length === 0) return null;
  const still = nearPins.value.get(nodeId) ?? [];
  return {
    title: 'Left a pin',
    body:
      still.length > 0
        ? `“${name}” left ${quoted(left)} — still near ${quoted(still.map((pin) => pin.pinTitle))}.`
        : `“${name}” left ${quoted(left)} — it is out of the agent’s brief.`,
  };
}

function entryFromContextPin(event: ContextPinWatchEvent): AttentionEntry | null {
  const addedNames = event.added.map((node) => quoteLabel(node.title, node.id));
  const removedNames = event.removed.map((node) => quoteLabel(node.title, node.id));
  if (addedNames.length === 0 && removedNames.length === 0) return null;

  let detail = '';
  if (addedNames.length > 0 && removedNames.length === 0) {
    detail = `Now in focus: ${summarizeNames(addedNames)}`;
  } else if (removedNames.length > 0 && addedNames.length === 0) {
    detail = `Removed from focus: ${summarizeNames(removedNames)}`;
  } else {
    const parts: string[] = [];
    if (addedNames.length > 0) parts.push(`${summarizeNames(addedNames)} added`);
    if (removedNames.length > 0) parts.push(`${summarizeNames(removedNames)} removed`);
    detail = parts.join(' · ');
  }

  return makeEntry(
    'context',
    'Context updated',
    detail,
    [...event.added.map((node) => node.id), ...event.removed.map((node) => node.id)],
    event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now(),
  );
}

function entryFromConnect(event: ConnectWatchEvent): AttentionEntry | null {
  if (event.edges.length === 0) return null;
  if (event.edges.length === 1) {
    const edge = event.edges[0];
    return makeEntry(
      'relationship',
      'Relationship added',
      `${quoteLabel(edge.fromTitle, edge.fromId)} linked to ${quoteLabel(edge.toTitle, edge.toId)}`,
      [edge.fromId, ...(!edge.toBoardId || edge.toBoardId === activeBoardId.value ? [edge.toId] : [])],
      event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now(),
    );
  }

  const destinations = [...new Set(event.edges.map((edge) => quoteLabel(edge.toTitle, edge.toId)))];
  return makeEntry(
    'relationship',
    'Relationships added',
    `${event.edges.length} connections to ${summarizeNames(destinations)}`,
    event.edges.flatMap((edge) => [
      edge.fromId,
      ...(!edge.toBoardId || edge.toBoardId === activeBoardId.value ? [edge.toId] : []),
    ]),
    event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now(),
  );
}

function entryFromRemove(event: RemoveWatchEvent): AttentionEntry | null {
  if (event.nodes.length === 0 && event.edges.length === 0) return null;
  // LinksChanged.dc.html: a removed link leaves no line to mark, so Updates names it.
  if (event.nodes.length === 0) {
    const links = event.edges.map(
      (edge) =>
        `“${quoteLabel(edge.fromTitle, edge.fromId)}” – “${quoteLabel(edge.toTitle, edge.toId)}” (${edge.edgeType})`,
    );
    return makeEntry(
      'remove',
      links.length === 1 ? 'Link removed' : 'Links removed',
      summarizeNames(links),
      event.edges.flatMap((edge) => [
        edge.fromId,
        ...(!edge.toBoardId || edge.toBoardId === activeBoardId.value ? [edge.toId] : []),
      ]),
      event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now(),
    );
  }
  const nodeNames = event.nodes.map((node) => quoteLabel(node.title, node.id));
  const parts: string[] = [];
  if (nodeNames.length > 0) parts.push(summarizeNames(nodeNames));
  if (event.edges.length > 0) {
    parts.push(`${event.edges.length} relationship${event.edges.length === 1 ? '' : 's'}`);
  }
  return makeEntry(
    'remove',
    'Items removed',
    parts.join(' · '),
    [
      ...event.nodes.map((node) => node.id),
      ...event.edges.flatMap((edge) => [
        edge.fromId,
        ...(!edge.toBoardId || edge.toBoardId === activeBoardId.value ? [edge.toId] : []),
      ]),
    ],
    event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now(),
  );
}

function entryFromGroup(event: GroupWatchEvent): AttentionEntry | null {
  if (event.created.length > 0) {
    const titles = event.created.map((group) => quoteLabel(group.title, group.id));
    return makeEntry(
      'group',
      event.created.length === 1 ? 'Group created' : 'Groups created',
      event.created.length === 1
        ? `${titles[0]} now frames ${event.created[0].childCount} items`
        : summarizeNames(titles),
      event.created.map((group) => group.id),
      event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now(),
    );
  }
  if (event.updated.length > 0) {
    const titles = event.updated.map((group) => quoteLabel(group.title, group.id));
    return makeEntry(
      'group',
      event.updated.length === 1 ? 'Group updated' : 'Groups updated',
      event.updated.length === 1
        ? `${titles[0]} now holds ${event.updated[0].childCount} items`
        : summarizeNames(titles),
      event.updated.map((group) => group.id),
      event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now(),
    );
  }
  return null;
}

function entryFromMoveEnd(event: MoveEndWatchEvent): AttentionEntry | null {
  if (event.nodes.length === 0) return null;
  const reasons = event.nodes.flatMap((node) => node.reasons);
  const names = event.nodes.map((node) => quoteLabel(node.title, node.id));
  const createdAt = event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now();

  if (reasons.some((reason) => reason.includes('pinned neighborhood'))) {
    const near = event.nodes.length === 1 ? nearPinEntry(names[0], event.nodes[0].id, event.nodes[0].reasons) : null;
    if (near) {
      return makeEntry('neighborhood', near.title, near.body, [event.nodes[0].id], createdAt);
    }
    return makeEntry(
      'neighborhood',
      'Neighborhood changed',
      summarizeNames(names),
      event.nodes.map((node) => node.id),
      createdAt,
    );
  }

  const clusterReasons = reasons.filter((reason) => reason.includes('cluster'));
  if (clusterReasons.length > 0) {
    const formedOnly = clusterReasons.every((reason) => reason === 'joined cluster');
    if (event.nodes.length === 1) {
      return makeEntry(
        'cluster',
        formedOnly ? 'Cluster formed' : 'Cluster changed',
        `${names[0]} ${formatReason(event.nodes[0].reasons[0])}`,
        event.nodes.map((node) => node.id),
        createdAt,
      );
    }
    return makeEntry(
      'cluster',
      formedOnly ? 'Cluster formed' : 'Cluster changed',
      summarizeNames(names),
      event.nodes.map((node) => node.id),
      createdAt,
    );
  }

  return null;
}

function entryFromEvent(event: SemanticWatchEvent): AttentionEntry | null {
  switch (event.type) {
    case 'context-pin':
      return entryFromContextPin(event);
    case 'connect':
      return entryFromConnect(event);
    case 'remove':
      return entryFromRemove(event);
    case 'group':
      return entryFromGroup(event);
    case 'move-end':
      return entryFromMoveEnd(event);
  }
}

function flushToastQueue(): void {
  if (attentionHistoryOpen.value) {
    toastQueue = [];
    return;
  }
  if (toastTimer !== null) return;
  const next = toastQueue.shift() ?? null;
  if (!next) {
    setAttentionToast(null);
    return;
  }

  setAttentionToast(next);
  const durationMs = Math.max(1800, Math.min(2800, 1600 + next.detail.length * 18));
  toastTimer = scheduleTimer(() => {
    toastTimer = null;
    setAttentionToast(null);
    flushToastQueue();
  }, durationMs);
}

function enqueueToast(entry: AttentionEntry): void {
  // Keep the latest connection live, but never extend it ahead of waiting feedback.
  if (entry.tone === 'relationship' && !localEntries.has(entry)) {
    toastQueue = toastQueue.filter((item) => item.tone !== 'relationship' || localEntries.has(item));
    const current = attentionToast.value;
    if (!toastQueue.length && current?.tone === 'relationship' && !localEntries.has(current)) {
      cancelTimer(toastTimer);
      toastTimer = null;
    }
  }
  toastQueue.push(entry);
  // A burst of writes must not replay as a minute of stale toasts — keep the
  // newest few; the history drawer still has every entry.
  if (toastQueue.length > 3) toastQueue.splice(0, toastQueue.length - 3);
  flushToastQueue();
}

/** Show a transient toast from arbitrary client code (e.g. AX action feedback). */
export function showToast(tone: AttentionTone, title: string, detail = '', nodeIds: string[] = []): void {
  const entry = makeEntry(tone, title, detail, nodeIds);
  localEntries.add(entry);
  pushAttentionHistory(entry);
  enqueueToast(entry);
}

function pulseNodes(nodeIds: string[]): void {
  cancelTimer(pulseTimer);
  pulseTimer = null;
  setAttentionPulse([]);
  const generation = ++pulseGeneration;
  if (nodeIds.length === 0) return;
  runOnNextFrame(() => {
    if (generation !== pulseGeneration) return;
    setAttentionPulse(nodeIds);
    pulseTimer = scheduleTimer(() => {
      pulseTimer = null;
      setAttentionPulse([]);
    }, 900);
  });
}

function shouldSuppressEntry(entry: AttentionEntry): boolean {
  const signature = `${entry.tone}:${entry.title}:${entry.detail}`;
  const now = entry.createdAt;
  if (signature === lastSignature && now - lastSignatureAt < 1200) {
    return true;
  }
  lastSignature = signature;
  lastSignatureAt = now;
  return false;
}

export function resetAttentionBridge(): void {
  cancelTimer(toastTimer);
  cancelTimer(pulseTimer);
  toastTimer = null;
  pulseTimer = null;
  pulseGeneration += 1;
  toastQueue = [];
  lastSignature = '';
  lastSignatureAt = 0;
  reducer = new SemanticWatchReducer();
  resetAttentionState();
}

/**
 * A new event connection replaces stream-derived attention, but keeps this client's own feedback:
 * a refusal raised just before a reconnect attempt ("Reconnect before saving") must stay readable.
 */
export function resetAttentionStream(): void {
  const toast = attentionToast.value;
  const keptToast = toast && localEntries.has(toast) ? toast : null;
  const keptTimer = keptToast ? toastTimer : null;
  if (keptToast) toastTimer = null;
  const queued = toastQueue.filter((entry) => localEntries.has(entry));
  const history = attentionHistory.value.filter((entry) => localEntries.has(entry));
  const unread = attentionHistory.value
    .slice(0, attentionHistoryUnread.value)
    .filter((entry) => localEntries.has(entry)).length;
  resetAttentionBridge();
  toastQueue = queued;
  attentionHistory.value = history;
  attentionHistoryUnread.value = unread;
  if (keptToast) {
    setAttentionToast(keptToast);
    toastTimer = keptTimer;
  } else flushToastQueue();
}

export function syncAttentionFromSse(message: SseMessage): void {
  const entries = reducer
    .handleMessage(message)
    .map((event) => entryFromEvent(event))
    .filter((entry): entry is AttentionEntry => entry !== null);

  for (const entry of entries) {
    if (shouldSuppressEntry(entry)) continue;
    pushAttentionHistory(entry);
    enqueueToast(entry);
    pulseNodes(entry.nodeIds);
  }
}
