/**
 * Agent presence registry (rail-chrome-v2 phase 2).
 *
 * Lives beside IntentRegistry and follows its discipline: in-memory, TTL-swept,
 * count-capped, and emitting through an injected workbench emitter so this
 * module never imports server.ts. One `agent-presence` SSE frame carries the
 * full snapshot on every change, so a reconnecting client is never stale and
 * never needs its own expiry ticker.
 *
 * Presence is derived, not declared: agent-originated mutations (anything
 * `executeOperation` runs without the workbench marker) and AX activity
 * ingests (`tool-start`, `session-start`, …) touch a writer; adapters with
 * richer hooks may `set` a phase, cursor, or focus explicitly.
 */
import { z } from 'zod';
import {
  AGENT_PHASES,
  type AgentActivityEntry,
  type AgentPhase,
  type AgentPresence,
  type AgentPresenceSnapshot,
  HUMAN_STARTED_SESSION_LABEL,
  isSessionActive,
  MAX_ACTIVITY_ENTRIES,
  MAX_PRESENCES,
  PRESENCE_ACTIVITY_TTL_MS,
  PRESENCE_ATTACHED_IDLE_TTL_MS,
  PRESENCE_THINKING_SETTLE_MS,
  PRESENCE_TOOLING_SETTLE_MS,
  type SessionTouches,
  TRANSPORT_SOURCES,
} from '../shared/agent-presence.js';
import type { PmxAxActivityKind } from './ax-state.js';
import { canvasState } from './canvas-state.js';
import { OperationError } from './operations/types.js';

type PresenceEmitter = (event: string, payload: Record<string, unknown>) => void;

/** A legal writer label: short, alphanumeric/dash, letter-first (header and env values). */
export const SOURCE_LABEL_RE = /^[a-z][a-z0-9-]{0,39}$/i;

export interface PresenceTouch {
  source: string;
  agentId?: string | null;
  label?: string;
  phase?: AgentPhase;
  detail?: string | null;
  focusNodeId?: string | null;
  parentAgentId?: string | null;
  /** Op-derived tooling: overlay the phase without clobbering the explicit one. */
  derivedTooling?: boolean;
  cursor?: { x: number; y: number } | null;
  trail?: AgentPresence['trail'];
  attached?: boolean;
  /** With `attached: false`: who ended it (receipt transparency). Default 'agent'. */
  endedBy?: 'human' | 'agent';
  /** The host's real token usage for this agent, if it knows it. */
  contextUsage?: { used: number; total: number } | null;
  /** Count this touch as an agent write. */
  op?: boolean;
  /** What the write did, for the activity feed (only meaningful with `op`). */
  activity?: Pick<AgentActivityEntry, 'op' | 'summary' | 'nodeId' | 'mutationId'>;
}

/** Title a write's summary can name, or a type-based fallback. */
function nodeTitle(nodeId: string | null | undefined, boardId?: string): string | null {
  const node = nodeId
    ? boardId && boardId !== canvasState.activeBoardId
      ? canvasState.readBoard(boardId, false)?.state.nodes.find((entry) => entry.id === nodeId)
      : canvasState.getNode(nodeId)
    : undefined;
  if (!node) return null;
  const title = typeof node.data.title === 'string' ? node.data.title.trim() : '';
  return title || `${node.type} node`;
}

function quote(title: string | null, fallback: string): string {
  return title ? `“${title}”` : fallback;
}

/**
 * One sentence for the activity feed, from the op name plus whatever the
 * input/result name. Titles are read AFTER the op ran, so creates and updates
 * resolve; removes describe what is gone by id.
 */
export function describeWrite(
  op: string,
  rawInput: unknown,
  result: unknown,
): { summary: string; nodeId: string | null } {
  const input = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
  const res = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  const resNode = res.node && typeof res.node === 'object' ? (res.node as Record<string, unknown>) : {};
  const str = (value: unknown): string => (typeof value === 'string' ? value : '');
  const nodeId = str(resNode.id) || str(input.id) || str(input.nodeId) || str(res.id) || null;
  // A concurrent edit can rename the live card before this write publishes its activity.
  const title = resNode.type ? str(resNode.title).trim() || `${resNode.type} node` : nodeTitle(nodeId);
  switch (op) {
    case 'node.add':
      return { summary: `Created ${str(input.type) || 'a'} ${quote(title, 'node')}`, nodeId };
    case 'jsonrender.add':
    case 'graph.add':
      return { summary: `Created ${quote(title, 'a rendered node')}`, nodeId };
    case 'jsonrender.stream':
      return { summary: `Streamed into ${quote(title, 'a rendered node')}`, nodeId };
    case 'node.update':
      return { summary: `Updated ${quote(title, 'a node')}`, nodeId };
    case 'node.remove':
      return { summary: 'Removed a node', nodeId };
    case 'edge.add': {
      const from = str(res.from) || str(input.from);
      const to = str(res.to) || str(input.to);
      const toBoardId = str(res.toBoardId) || str(input.toBoardId);
      const foreignTarget = toBoardId && toBoardId !== canvasState.activeBoardId;
      return {
        summary: `Connected ${quote(nodeTitle(from), 'a node')} → ${quote(nodeTitle(to, toBoardId), foreignTarget ? `a node on board ${toBoardId}` : 'a node')}`,
        nodeId: foreignTarget ? (canvasState.getNode(from) ? from : null) : to || null,
      };
    }
    case 'edge.remove':
      return { summary: 'Removed an edge', nodeId: null };
    case 'group.create':
      return { summary: `Grouped nodes into ${quote(title, 'a group')}`, nodeId };
    case 'group.add':
      return {
        summary: `Changed membership of ${quote(nodeTitle(str(input.groupId)), 'a group')}`,
        nodeId: str(input.groupId) || null,
      };
    case 'group.remove':
      // The frame is gone by now — the op returns the title it had.
      return { summary: `Dissolved group ${quote(str(res.title) || null, 'a group')}`, nodeId: null };
    case 'arrange':
      return { summary: `Arranged the board${str(input.layout) ? ` (${str(input.layout)})` : ''}`, nodeId: null };
    case 'canvas.clear':
      return { summary: 'Cleared the board', nodeId: null };
    case 'snapshot.restore':
      return { summary: 'Restored a snapshot', nodeId: null };
    case 'annotation.add':
      return { summary: 'Drew an annotation', nodeId: null };
    case 'ax.work.create':
      return { summary: `Opened work item ${quote(str(input.title) || null, '')}`.trimEnd(), nodeId };
    case 'ax.work.update':
      return { summary: `Updated a work item${str(input.status) ? ` → ${str(input.status)}` : ''}`, nodeId };
    case 'ax.approval.request':
      return { summary: `Requested approval: ${quote(str(input.title) || null, 'a gate')}`, nodeId };
    case 'ax.approval.resolve':
      return { summary: `Resolved a gate${str(input.decision) ? ` → ${str(input.decision)}` : ''}`, nodeId };
    case 'ax.evidence.add':
    case 'ax.event.record':
    case 'ax.steer':
      // Already first-class timeline rows (Evidence / the event kind / Steer):
      // an empty summary keeps them out of the activity feed.
      return { summary: '', nodeId };
    case 'intent.signal':
      return {
        summary: `Proposed ${quote(str(input.label) || null, 'a change')}${str(input.kind) ? ` (${str(input.kind)})` : ''}`,
        nodeId,
      };
    case 'intent.update':
      return { summary: 'Updated a proposal', nodeId };
    case 'intent.clear':
      return { summary: 'Withdrew a proposal', nodeId };
    case 'ax.focus.set':
      return { summary: 'Set the AX focus', nodeId: null };
    case 'ax.policy.set':
      return { summary: 'Updated the tool policy', nodeId: null };
    default:
      return { summary: op.replace(/\./g, ' '), nodeId };
  }
}

/**
 * The one validation schema for an explicit presence update. The HTTP/MCP op
 * spreads these fields into its tool shape so the two cannot drift.
 *
 * Identity note: presence is a UX signal, not an authenticated identity — any
 * local process can assert any `source`/`agentId` (the single-workspace trust
 * model). It shows the human WHO claims to be working; it grants no write
 * capability that the caller did not already have.
 */
export const PRESENCE_SET_SHAPE = {
  source: z.string().min(1).max(40).optional(),
  agentId: z.string().min(1).max(80).nullable().optional(),
  label: z.string().min(1).max(120).optional(),
  phase: z.enum(AGENT_PHASES as [AgentPhase, ...AgentPhase[]]).optional(),
  detail: z.string().max(200).nullable().optional(),
  focusNodeId: z.string().max(200).nullable().optional(),
  cursor: z.object({ x: z.number().finite(), y: z.number().finite() }).nullable().optional(),
  attached: z.boolean().optional(),
  parentAgentId: z.string().min(1).max(80).nullable().optional(),
  // Who is ending the session when attached:false — the browser's End button
  // declares 'human'; anything else defaults to 'agent'. Self-reported, like
  // the workbench marker (the local trust model).
  endedBy: z.enum(['human', 'agent']).optional(),
  contextUsage: z
    .object({ used: z.number().finite().min(0), total: z.number().finite().positive() })
    .nullable()
    .optional(),
};
const presenceSetSchema = z.object(PRESENCE_SET_SHAPE);

interface StoredPresence extends AgentPresence {
  spatialBoardId: string | null;
  sessionBoardId: string | null;
  lastSeenMs: number;
  /** Last explicit phase report; cursor/focus heartbeats must not keep a stale phase alive. */
  phaseSetMs: number;
  /** Explicit phases (`thinking`) hold until the next touch; derived `tooling` decays. */
  toolingUntilMs: number | null;
  lastActivityNodeId: string | null;
  /** Snapshot of the board taken when this session attached (the receipt diffs against it). */
  startSnapshotId: string | null;
  /** When this session attached (ISO); the receipt counts reads and pins from here. */
  startedAt: string | null;
  /**
   * Each board as the session found it — its cards and content revision —
   * captured at attach and when a board opens mid-session (a session started
   * on Home gets one when its first write opens a board). The live lens
   * counts from here.
   */
  startBoards: Map<string, { nodeIds: Set<string>; revision: number }>;
  /** The last computed touches and what they were computed from. */
  touchesCache: { key: string; value: SessionTouches | undefined } | null;
}

type Baselines = StoredPresence['startBoards'];

/**
 * Record the open board as this session finds it, unless it already has. A
 * board created after the session started began empty: a write on Home opens
 * a new board while saving, after its first cards exist, so those count as
 * the session's.
 */
function captureBaseline(baselines: Baselines, since: string | null): void {
  const boardId = canvasState.activeBoardId;
  if (!boardId || baselines.has(boardId)) return;
  const createdAt = canvasState.listBoards().find((board) => board.id === boardId)?.createdAt;
  const bornInSession = since !== null && createdAt !== undefined && createdAt >= since;
  baselines.set(
    boardId,
    bornInSession
      ? { nodeIds: new Set(), revision: 0 }
      : {
          nodeIds: new Set(canvasState.nodeStamps().map((node) => node.id)),
          revision: canvasState.getContentRevision().revision,
        },
  );
}

/** The cards an attached session read, created, edited and pinned on the open board since it found it. */
function sessionTouches(stored: StoredPresence, readVersion: number): SessionTouches | undefined {
  const boardId = canvasState.activeBoardId;
  if (!stored.attached || !stored.startedAt || !boardId) return undefined;
  // A board can open without a change event (a write on Home): record it now.
  captureBaseline(stored.startBoards, stored.startedAt);
  const start = stored.startBoards.get(boardId);
  if (!start) return undefined;
  const since = stored.startedAt;
  const pins = Object.entries(canvasState.getContextPinMeta());
  const key = `${boardId}|${canvasState.getContentRevision().revision}|${readVersion}|${pins.map(([id, meta]) => `${id}@${meta.pinnedAt}`).join(',')}`;
  if (stored.touchesCache?.key === key) return stored.touchesCache.value;
  const stamps = canvasState.nodeStamps();
  const value: SessionTouches = {
    startedAt: since,
    read: canvasState.getReadNodeIdsSince(boardId, since),
    created: stamps.filter((node) => !start.nodeIds.has(node.id) && node.createdBy?.actor === 'agent').map((n) => n.id),
    edited: stamps
      .filter(
        (node) =>
          start.nodeIds.has(node.id) &&
          node.lastEditedBy?.actor === 'agent' &&
          (node.contentRevision ?? 0) > start.revision,
      )
      .map((node) => node.id),
    pinned: pins.filter(([, meta]) => meta.pinnedBy.actor === 'agent' && meta.pinnedAt >= since).map(([id]) => id),
  };
  stored.touchesCache = { key, value };
  return value;
}

function presenceKey(source: string, agentId: string | null | undefined): string {
  return agentId && agentId.trim() ? agentId.trim() : source;
}

/** Returns the id of the pre-session snapshot the server took, if any. */
type SessionStartListener = (presence: AgentPresence) => string | null;
export type SessionEndReason = 'human' | 'agent' | 'idle-timeout';
type SessionEndListener = (
  presence: AgentPresence,
  startSnapshotId: string | null,
  endedBy: SessionEndReason,
  startedAt: string | null,
) => void;

export class AgentPresenceRegistry {
  private readonly presences = new Map<string, StoredPresence>();
  /** Newest first; bounded. Survives a writer fading — the feed is history, the writer list is presence. */
  private activity: Array<AgentActivityEntry & { boardId: string | null }> = [];
  private activitySeq = 0;
  private emit: PresenceEmitter = () => {};
  /** Single slots (like the emitter): server.ts owns the pre-session snapshot + receipt. */
  private onSessionStart: SessionStartListener = () => null;
  private onSessionEnd: SessionEndListener = () => {};
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  /** Inject the workbench SSE emitter (server.ts wires this at module load). */
  setEmitter(emitter: PresenceEmitter | null): void {
    this.emit = emitter ?? (() => {});
  }

  /**
   * Fires when a session attaches (false → true). The listener may snapshot the
   * board and return the snapshot id; the receipt at session end diffs against it.
   */
  setSessionStartListener(listener: SessionStartListener | null): void {
    this.onSessionStart = listener ?? (() => null);
  }

  /**
   * Fires once when an ATTACHED session ends — by `session-end`, by an explicit
   * `attached: false`, or by the idle-TTL sweep — with the presence as it was
   * and the pre-session snapshot id. Unattached writers fading away never fire it.
   */
  setSessionEndListener(listener: SessionEndListener | null): void {
    this.onSessionEnd = listener ?? (() => {});
  }

  /**
   * Attribute an agent-less write to the one attached session, so the
   * session's cursor and phase follow its own work no matter which transport
   * carried it. An agent-started session absorbs transport labels only
   * (api/mcp/sdk/cli); a human-started one (`browser`, *Start agent session*)
   * is a placeholder for whichever agent comes next and absorbs any label.
   * Ambiguous (several sessions) or identified (agentId) writes, and a writer
   * that is itself attached, keep their own key.
   */
  private attributedKey(input: PresenceTouch): string {
    const own = presenceKey(input.source, input.agentId);
    // Identified writers keep their key; attaches run the twin-merge in touch().
    if (input.agentId?.trim() || this.presences.get(own)?.attached) return own;
    // A channel that attach-merged into a session stays that session's — its
    // writes, repeat attaches AND its detach belong to the merged session,
    // however many other sessions are attached.
    const alias = this.aliases.get(own);
    if (alias && this.presences.get(alias)?.attached) return alias;
    if (input.attached !== undefined) return own;
    const attached = [...this.presences.values()].filter((presence) => presence.attached);
    if (attached.length !== 1) return own;
    const session = attached[0]!;
    return session.source === 'browser' || TRANSPORT_SOURCES.includes(input.source) ? session.sessionId : own;
  }

  /**
   * Fold an unattached writer into a session: its ops and feed entries were
   * the session's work all along. A human-started session still carrying its
   * placeholder label takes the writer's name.
   */
  private fold(shadowKey: string, session: StoredPresence): void {
    const shadow = this.presences.get(shadowKey);
    if (!shadow || shadow.attached) return;
    this.presences.delete(shadowKey);
    if (session.label === HUMAN_STARTED_SESSION_LABEL && !TRANSPORT_SOURCES.includes(shadow.source)) {
      session.label = shadow.label;
    }
    session.opCount += shadow.opCount;
    for (const entry of this.activity) {
      if (entry.sessionId === shadowKey) {
        entry.sessionId = session.sessionId;
        entry.label = session.label;
      }
    }
  }

  /** Aliased channels: a key that attach-merged into another session (extension + its MCP server). */
  private aliases = new Map<string, string>();

  /** Consumer keys that have claimed steering deliveries this server-run → last claim time. */
  private steeringConsumers = new Map<string, number>();

  /** A delivery claim proves this consumer polls steering — its presence turns
   * steerable, and the claim time is the roster's proof-of-polling freshness. */
  noteSteeringConsumer(consumer: string): void {
    if (!consumer) return;
    const isNew = !this.steeringConsumers.has(consumer);
    this.steeringConsumers.set(consumer, Date.now());
    // An agent still waiting for messages is reachable: do not time its session out while idle.
    const session = this.presences.get(this.aliases.get(consumer) ?? consumer);
    if (session?.attached) {
      session.lastSeenMs = Date.now();
      session.lastSeenAt = new Date(session.lastSeenMs).toISOString();
    }
    if (isNew) this.scheduleEmit();
  }

  /** Drop aliases that point at a session that no longer exists. */
  private dropAliasesTo(sessionId: string): void {
    for (const [channel, target] of this.aliases) {
      if (target === sessionId) this.aliases.delete(channel);
    }
  }

  /** Touch a writer: upsert, bump lastSeen, apply the patch. Derived `tooling` decays on its own. */
  touch(input: PresenceTouch, now = Date.now()): AgentPresence {
    let key = this.attributedKey(input);
    const own = presenceKey(input.source, input.agentId);
    if (input.attached === true && !input.agentId?.trim() && key === own) {
      // One agent, two channels: a transport attach belongs to the sole
      // attached host even when the agent gives its task a different label.
      // With several hosts, only the existing matching-label rule applies.
      // Keep explicit agentIds separate, and preserve the host's consumer key
      // so steering still reaches its poller. Browser placeholders are handled
      // below, where their baseline and adopted-work rules are preserved.
      const label = input.label ?? input.source;
      const attached = [...this.presences.values()].filter((presence) => presence.attached);
      const twin = attached.find(
        (presence) =>
          presence.sessionId !== own &&
          !presence.agentId &&
          (presence.label === label ||
            (TRANSPORT_SOURCES.includes(input.source) && attached.length === 1 && presence.source !== 'browser')),
      );
      if (twin) {
        this.aliases.set(own, twin.sessionId);
        this.fold(own, twin);
        key = twin.sessionId;
      }
    }
    if (key !== own) {
      const session = this.presences.get(key);
      if (session) {
        // A human-started session takes the name of the agent that fills it.
        if (session.label === HUMAN_STARTED_SESSION_LABEL && !TRANSPORT_SOURCES.includes(input.source)) {
          session.label = input.label ?? input.source;
        }
        // The write was attributed to the session: fold any unattached shadow
        // writer the same label left behind (pre-attach writes) into it.
        this.fold(own, session);
      }
    }
    const existing = this.presences.get(key);
    const stored: StoredPresence = existing ?? {
      spatialBoardId: canvasState.activeBoardId,
      sessionBoardId: canvasState.activeBoardId,
      sessionId: key,
      source: input.source,
      agentId: input.agentId?.trim() || null,
      label: input.label ?? input.agentId?.trim() ?? input.source,
      phase: 'idle',
      detail: null,
      focusNodeId: null,
      cursor: null,
      attached: false,
      parentAgentId: null,
      lastActivityNodeId: null,
      opCount: 0,
      contextUsage: null,
      lastSeenAt: new Date(now).toISOString(),
      lastSeenMs: now,
      phaseSetMs: now,
      toolingUntilMs: null,
      startSnapshotId: null,
      startedAt: null,
      startBoards: new Map(),
      touchesCache: null,
    };
    const wasAttached = stored.attached;
    if (input.op || input.cursor !== undefined || input.focusNodeId !== undefined) {
      stored.spatialBoardId = canvasState.activeBoardId;
      stored.trail = input.trail;
    }
    if (stored.attached && stored.sessionBoardId === null) stored.sessionBoardId = canvasState.activeBoardId;
    stored.lastSeenMs = now;
    stored.lastSeenAt = new Date(now).toISOString();
    if (input.label) stored.label = input.label;
    if (input.op) {
      stored.opCount += 1;
      if (input.activity?.summary) {
        this.activitySeq += 1;
        this.activity.unshift({
          boardId: canvasState.activeBoardId,
          id: `act-${this.activitySeq}`,
          at: stored.lastSeenAt,
          sessionId: key,
          label: stored.label,
          op: input.activity.op,
          mutationId: input.activity.mutationId,
          summary: input.activity.summary,
          nodeId: input.activity.nodeId,
        });
        if (input.activity.nodeId) stored.lastActivityNodeId = input.activity.nodeId;
        if (this.activity.length > MAX_ACTIVITY_ENTRIES) this.activity.length = MAX_ACTIVITY_ENTRIES;
      }
    }
    if (input.attached !== undefined) stored.attached = input.attached;
    if (!wasAttached && input.attached === true) {
      stored.sessionBoardId = canvasState.activeBoardId;
      // *Start agent session* with one agent-less writer already on the board
      // adopts that writer — the human is claiming the agent they can see.
      if (stored.source === 'browser') {
        const loose = [...this.presences.values()].filter((presence) => !presence.attached && !presence.agentId);
        const adopted = loose.length === 1 ? loose[0]! : null;
        if (adopted) this.fold(adopted.sessionId, stored);
        // Start must SAY what it adopted — "Idle · Agent session" with no
        // explanation left the human guessing whether anything was picked up.
        try {
          canvasState.recordAxEvent(
            {
              kind: 'note',
              summary: adopted
                ? `Started agent session — adopted writer "${adopted.label}" (${adopted.opCount} op${adopted.opCount === 1 ? '' : 's'} folded in).`
                : loose.length === 0
                  ? 'Started agent session — no loose writer to adopt; agents that attach appear as their own chips.'
                  : `Started agent session — ${loose.length} loose writers on the board, none adopted (adoption needs exactly one).`,
              nodeIds: [],
              data: { session: 'start-adoption', adopted: adopted?.sessionId ?? null, looseCount: loose.length },
            },
            { source: 'browser' },
          );
        } catch {
          // presence bookkeeping must never fail an attach
        }
      }
      // The human's still-unused placeholder TURNS INTO the first real agent
      // session that attaches (user call 2026-08-24): a third "Agent session ·
      // Idle" chip next to the agent's own is noise, and the human's Start
      // moment stays the receipt baseline via the inherited snapshot. A
      // placeholder that already adopted work is a real session and stays.
      let inheritedSnapshotId: string | null = null;
      let inheritedStartedAt: string | null = null;
      let inheritedStartBoards: Baselines | null = null;
      if (stored.source !== 'browser') {
        const placeholder = [...this.presences.values()].find(
          (presence) =>
            presence.attached &&
            presence.sessionId !== key &&
            presence.source === 'browser' &&
            presence.label === HUMAN_STARTED_SESSION_LABEL &&
            presence.opCount === 0,
        );
        if (placeholder) {
          this.presences.delete(placeholder.sessionId);
          for (const [channel, target] of this.aliases) {
            if (target === placeholder.sessionId) this.aliases.set(channel, key);
          }
          inheritedSnapshotId = placeholder.startSnapshotId;
          inheritedStartedAt = placeholder.startedAt;
          inheritedStartBoards = placeholder.startBoards;
        }
      }
      stored.startSnapshotId = inheritedSnapshotId ?? this.onSessionStart(this.publicView(stored, now));
      stored.startedAt = inheritedStartedAt ?? new Date(now).toISOString();
      stored.startBoards = inheritedStartBoards ?? new Map();
      captureBaseline(stored.startBoards, stored.startedAt);
    }
    if (input.attached === false) {
      if (wasAttached) this.endSession(stored, input.endedBy ?? 'agent', now);
      // An explicit detach always removes the presence. In particular, a
      // worker that reports attached:false must not be refreshed into another
      // full activity TTL as an external writer.
      this.presences.delete(key);
      this.dropAliasesTo(key);
      this.maybeStopSweeper();
      this.scheduleEmit();
      return this.publicView({ ...stored, startSnapshotId: null }, now);
    }
    if (input.focusNodeId !== undefined) stored.focusNodeId = input.focusNodeId;
    if (input.parentAgentId !== undefined) stored.parentAgentId = input.parentAgentId;
    if (input.cursor !== undefined) {
      // A MOVING cursor is the agent visibly working: it keeps a live explicit
      // `tooling` from settling (a host streaming cursor moves after one
      // `tooling` report read as Idle within seconds). A stationary heartbeat
      // is not activity, and `thinking` keeps its own longer clock (below).
      const moved =
        input.cursor !== null && (stored.cursor?.x !== input.cursor.x || stored.cursor?.y !== input.cursor.y);
      if (
        moved &&
        input.phase === undefined &&
        stored.phase === 'tooling' &&
        stored.toolingUntilMs !== null &&
        stored.toolingUntilMs > now
      ) {
        stored.toolingUntilMs = now + PRESENCE_TOOLING_SETTLE_MS;
      }
      stored.cursor = input.cursor;
    }
    if (input.contextUsage !== undefined) stored.contextUsage = input.contextUsage;
    if (input.phase === 'tooling' && input.derivedTooling) {
      // Copilot's finding: an op-derived tooling touch used to CLOBBER the
      // explicit phase, and the sweep then decayed to idle — an agent whose
      // host said "thinking" read as Idle while hard at work. Derived tooling
      // is an OVERLAY: bump the window + detail, keep the explicit phase.
      stored.toolingUntilMs = now + PRESENCE_TOOLING_SETTLE_MS;
      if (input.detail !== undefined) stored.detail = input.detail;
      // An agent that writes to the canvas is no longer blocked on an approval, so a stale
      // explicit `waiting-approval` must not keep its amber chip. The approval and delivery
      // ops are part of waiting. Pending canvas gates still read as waiting in publicView.
      const detail = input.detail ?? '';
      if (
        stored.phase === 'waiting-approval' &&
        !detail.startsWith('ax.approval.') &&
        !detail.startsWith('ax.delivery.')
      ) {
        stored.phase = 'idle';
        stored.phaseSetMs = now;
      }
    } else if (input.phase !== undefined) {
      stored.phase = input.phase;
      stored.phaseSetMs = now;
      stored.detail = input.detail !== undefined ? input.detail : input.phase === 'tooling' ? stored.detail : null;
      stored.toolingUntilMs = input.phase === 'tooling' ? now + PRESENCE_TOOLING_SETTLE_MS : null;
    } else if (input.detail !== undefined) {
      stored.detail = input.detail;
    }
    this.presences.set(key, stored);
    this.evictOverflow();
    this.ensureSweeper();
    this.scheduleEmit();
    return this.publicView(stored, now);
  }

  /**
   * A host reported the agent's real context window without naming the
   * writer (the legacy `context-usage` workbench event): it belongs to the
   * single attached session, if there is exactly one. Returns false otherwise.
   */
  reportContextUsage(usage: { used: number; total: number }): boolean {
    const attached = [...this.presences.values()].filter((presence) => presence.attached);
    if (attached.length !== 1) return false;
    const session = attached[0]!;
    this.touch({ source: session.source, agentId: session.agentId, contextUsage: usage });
    return true;
  }

  /** Explicit update from an adapter / MCP client (validated). */
  set(raw: unknown, fallbackSource: string): AgentPresence {
    const parsed = presenceSetSchema.safeParse(raw);
    if (!parsed.success) {
      throw new OperationError(`Invalid presence: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
    }
    const input = parsed.data;
    const source = input.source ?? fallbackSource;
    if (input.focusNodeId && !canvasState.getNode(input.focusNodeId)) {
      throw new OperationError(`focusNodeId "${input.focusNodeId}" does not exist.`, 404);
    }
    return this.touch({
      source,
      agentId: input.agentId ?? null,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.phase !== undefined ? { phase: input.phase } : {}),
      ...(input.detail !== undefined ? { detail: input.detail } : {}),
      ...(input.focusNodeId !== undefined ? { focusNodeId: input.focusNodeId } : {}),
      ...(input.parentAgentId !== undefined ? { parentAgentId: input.parentAgentId } : {}),
      ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
      ...(input.attached !== undefined ? { attached: input.attached } : {}),
      ...(input.endedBy !== undefined ? { endedBy: input.endedBy } : {}),
      ...(input.contextUsage !== undefined ? { contextUsage: input.contextUsage } : {}),
    });
  }

  /** Map an AX activity ingest onto presence — the feed that already exists. */
  observeActivity(
    kind: PmxAxActivityKind,
    input: { source: string; agentId?: string | null; title: string },
    now = Date.now(),
  ): void {
    const base = { source: input.source, agentId: input.agentId ?? null };
    switch (kind) {
      case 'session-start':
        this.touch({ ...base, attached: true, phase: 'idle', detail: null, label: input.title }, now);
        return;
      case 'session-end':
        this.detach(presenceKey(base.source, base.agentId));
        return;
      case 'tool-start':
        this.touch({ ...base, phase: 'tooling', detail: input.title }, now);
        return;
      case 'tool-result':
      case 'failure':
      case 'error':
        this.touch({ ...base, phase: 'idle', detail: null }, now);
        return;
      default:
        this.touch(base, now);
    }
  }

  /**
   * Re-emit the snapshot after something the phase is DERIVED from changed
   * (a gate opened or resolved) without any writer being touched.
   */
  refresh(): void {
    if (this.presences.size > 0) this.scheduleEmit();
  }

  /** Bumped when an agent read is recorded: the live lens's read list changed. */
  private readVersion = 0;

  focusRead(source: string, agentId: string | null, focusNodeId: string): void {
    const writer = { source, agentId };
    const key = this.attributedKey(writer);
    const current = this.presences.get(key);
    // Reads need a known channel, never the sole-writer guess used for mutations.
    if (!agentId?.trim() && (!current || source === 'api' || (key !== source && this.aliases.get(source) !== key)))
      return;
    if (current?.phase === 'waiting-approval' || current?.cursor) return;
    this.touch({ ...writer, focusNodeId, phase: 'tooling', derivedTooling: true, detail: 'node.get' });
  }

  /** A read landed (server.ts's read listener): re-count and re-emit. */
  noteRead(): void {
    this.readVersion += 1;
    this.refresh();
  }

  /** A board opened: attached sessions record it as they find it, before any write lands. */
  boardOpened(): void {
    for (const stored of this.presences.values()) {
      if (stored.attached) captureBaseline(stored.startBoards, stored.startedAt);
    }
    this.refresh();
  }

  /** Remove a writer (session-end). */
  private endSession(stored: StoredPresence, endedBy: 'human' | 'agent' | 'idle-timeout', now: number): void {
    const binding = `pump:${stored.sessionId}`;
    if (canvasState.readWorkspaceMeta(binding)) canvasState.writeWorkspaceMeta(binding, null);
    const id = stored.sessionBoardId;
    if (id && !canvasState.listBoards().some((board) => board.id === id)) return;
    const finish = () =>
      this.onSessionEnd(this.publicView(stored, now), stored.startSnapshotId, endedBy, stored.startedAt);
    if (id) canvasState.withBoard(id, finish);
    else canvasState.withVisibleBoard(finish);
  }

  detach(sessionId: string): boolean {
    const stored = this.presences.get(sessionId);
    const removed = this.presences.delete(sessionId);
    if (removed) {
      this.dropAliasesTo(sessionId);
      if (stored?.attached) this.endSession(stored, 'agent', Date.now());
      this.scheduleEmit();
    }
    this.maybeStopSweeper();
    return removed;
  }

  snapshot(now = Date.now()): AgentPresenceSnapshot {
    this.sweep(now, { emit: false });
    const presences = [...this.presences.values()].map((stored) => this.publicView(stored, now, true));
    return {
      presences,
      sessionActive: isSessionActive(presences),
      activity: this.activity.map(({ boardId, ...entry }) => ({
        ...entry,
        nodeId: boardId === canvasState.activeBoardId ? entry.nodeId : null,
      })),
    };
  }

  /** Latest attached session: a newly attached reviewer must check fast context again. */
  reviewSessionStartedAt(): number | null {
    const starts = [...this.presences.values()]
      .filter((presence) => presence.attached && presence.startedAt)
      .map((presence) => Date.parse(presence.startedAt!));
    return starts.length ? Math.max(...starts) : null;
  }

  /** Test / shutdown hook. */
  reset(): void {
    this.steeringConsumers.clear();
    this.presences.clear();
    this.aliases.clear();
    this.activity = [];
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.maybeStopSweeper();
  }

  /** `withTouches`: only emitted snapshots carry the session's touches (they read the DB). */
  private publicView(stored: StoredPresence, now: number, withTouches = false): AgentPresence {
    const {
      lastSeenMs: _lastSeenMs,
      phaseSetMs: _phaseSetMs,
      toolingUntilMs,
      startSnapshotId: _startSnapshotId,
      startBoards: _startBoards,
      touchesCache: _touchesCache,
      lastActivityNodeId,
      spatialBoardId,
      sessionBoardId: _sessionBoardId,
      ...presence
    } = stored;
    if (withTouches) {
      const session = sessionTouches(stored, this.readVersion);
      if (session) presence.session = session;
    }
    let phase = presence.phase;
    let detail = presence.detail;
    if (toolingUntilMs !== null && toolingUntilMs > now) {
      // Live tooling overlay (derived or explicit).
      phase = 'tooling';
    } else if (phase === 'tooling' && toolingUntilMs !== null && toolingUntilMs <= now) {
      // Explicit tooling settles to idle; a derived overlay just falls away
      // and the explicit phase (thinking, waiting…) stands.
      phase = 'idle';
      detail = null;
    }
    // Park-at fallback (joint-gaps #3): an attached-but-focusless writer is
    // invisible everywhere — fall back to the last node its activity touched.
    if (!presence.focusNodeId && lastActivityNodeId) presence.focusNodeId = lastActivityNodeId;
    if (spatialBoardId !== canvasState.activeBoardId) {
      presence.focusNodeId = null;
      presence.cursor = null;
      delete presence.trail;
    }
    // An attached session blocked on a human decision reads as waiting — the
    // gate itself lives in the AX state, this is only the presence view of it.
    // It overrides tooling too: the gate REQUEST is itself a write, and the
    // human's decision is the state that matters while it is pending.
    if (presence.attached && spatialBoardId === canvasState.activeBoardId && this.hasPendingGate()) {
      phase = 'waiting-approval';
      detail = null;
    }
    // Steerable = a steer addressed to this writer can actually reach it: an
    // attached session (its adapter loop reads steering), or a consumer key
    // that has claimed deliveries this server-run. A one-shot writer (curl,
    // the CLI) is presence without an inbox — offering it as a steer target
    // reads as steerable while the steer would sit unclaimed forever.
    // Only its OWN key counts: a claim by another session of the same host does not read this queue.
    const steerable = presence.attached || this.steeringConsumers.has(presence.sessionId);
    // Pump health: how many steers sit unclaimed in this writer's queue (a
    // growing count on a steerable row means its loop is not actually polling)
    // plus when its consumer key last claimed — attached ≠ polling (a desktop
    // session can present as steerable while nothing reads its inbox).
    const pendingSteers = steerable ? canvasState.getPendingSteeringCount(presence.sessionId) : undefined;
    const lastClaimMs = this.steeringConsumers.get(presence.sessionId);
    return {
      ...presence,
      phase,
      detail,
      onBoard: spatialBoardId === canvasState.activeBoardId,
      steerable,
      ...(pendingSteers !== undefined ? { pendingSteers } : {}),
      ...(lastClaimMs !== undefined ? { lastClaimAt: new Date(lastClaimMs).toISOString() } : {}),
    };
  }

  private hasPendingGate(): boolean {
    return canvasState.getAxState().approvalGates.some((gate) => gate.status === 'pending');
  }

  private evictOverflow(): void {
    while (this.presences.size > MAX_PRESENCES) {
      let oldestKey: string | null = null;
      let oldestMs = Number.POSITIVE_INFINITY;
      for (const [key, presence] of this.presences) {
        if (presence.lastSeenMs < oldestMs) {
          oldestMs = presence.lastSeenMs;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      const evicted = this.presences.get(oldestKey);
      this.presences.delete(oldestKey);
      this.dropAliasesTo(oldestKey);
      // Eviction ends the least recently seen session, so it gets the idle end hook.
      if (evicted?.attached) this.endSession(evicted, 'idle-timeout', Date.now());
    }
  }

  private sweep(now = Date.now(), options: { emit?: boolean } = {}): void {
    let changed = false;
    for (const [key, presence] of this.presences) {
      const ttl = presence.attached ? PRESENCE_ATTACHED_IDLE_TTL_MS : PRESENCE_ACTIVITY_TTL_MS;
      if (presence.lastSeenMs + ttl <= now) {
        this.presences.delete(key);
        this.dropAliasesTo(key);
        if (presence.attached) this.endSession(presence, 'idle-timeout', now);
        changed = true;
        continue;
      }
      // Cursor/focus heartbeats keep the writer live, but cannot keep a stale
      // explicit phase alive. Only another explicit phase report resets this
      // clock; operation-derived tooling remains its own short overlay.
      if (presence.phase === 'thinking' && now - presence.phaseSetMs > PRESENCE_THINKING_SETTLE_MS) {
        presence.phase = 'idle';
        presence.detail = null;
        changed = true;
      }
      // A decayed `tooling` is a visible change too — emit so the chip settles.
      if (presence.phase === 'tooling' && presence.toolingUntilMs !== null && presence.toolingUntilMs <= now) {
        presence.phase = 'idle';
        presence.detail = null;
        presence.toolingUntilMs = null;
        changed = true;
      } else if (presence.toolingUntilMs !== null && presence.toolingUntilMs <= now) {
        // A DERIVED overlay over an explicit phase (thinking, waiting…):
        // publicView already falls back to the stored phase after expiry, but
        // without an emit no client ever hears — the chip showed "Running
        // ax.delivery.mark" forever (0.5.0 reverify, Copilot root-cause).
        presence.toolingUntilMs = null;
        changed = true;
      }
    }
    if (changed && options.emit !== false) this.scheduleEmit();
    this.maybeStopSweeper();
  }

  /** Coalesce bursts (batch churn) into one frame per tick. */
  private scheduleEmit(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      canvasState.withVisibleBoard(() =>
        this.emit('agent-presence', this.snapshot() as unknown as Record<string, unknown>),
      );
    }, 50);
    (this.emitTimer as { unref?: () => void }).unref?.();
  }

  private ensureSweeper(): void {
    if (this.sweepTimer || this.presences.size === 0) return;
    this.sweepTimer = setInterval(() => canvasState.withVisibleBoard(() => this.sweep()), 1000);
    (this.sweepTimer as { unref?: () => void }).unref?.();
  }

  private maybeStopSweeper(): void {
    if (this.sweepTimer && this.presences.size === 0) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}

/** Process-wide singleton, shared across HTTP handlers, MCP ops, and the SDK. */
export const agentPresence = new AgentPresenceRegistry();

// The attached session's phase and budget DERIVE from AX state (pending gates)
// and context pins. Re-emit on every AX / pin change — whatever transport made
// it — so no caller has to remember to refresh, and the SDK paths that bypass
// the operation registry are covered too.
// The live lens also follows card content (a person's edit takes a card out of
// the agent's session) and the open board — but not moves, so a drag stays quiet.
let lastBoardId = canvasState.visibleBoardId;
let lastRevision = canvasState.getContentRevision().revision;
canvasState.onChange((type) => {
  if (canvasState.isBackgroundBoard) {
    agentPresence.refresh();
    return;
  }
  const boardId = canvasState.visibleBoardId;
  const revision = canvasState.getContentRevision().revision;
  if (boardId !== lastBoardId) agentPresence.boardOpened();
  else if (type === 'ax' || type === 'pins' || revision !== lastRevision) agentPresence.refresh();
  lastBoardId = boardId;
  lastRevision = revision;
});
