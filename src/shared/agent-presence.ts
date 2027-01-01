/**
 * Agent presence — the contract behind every agent surface in the rail chrome.
 * Shared by server and client so the two cannot drift. See
 * docs/ax-state-contract.md, "Agent presence (contract)".
 *
 * Presence is DERIVED from feeds that already exist (AX activity ingest,
 * agent-originated mutations) plus an explicit set for adapters with richer
 * hooks. Nothing here is a second source of truth for work items, gates, or
 * steering — those stay in the AX state.
 */

export type AgentPhase = 'idle' | 'thinking' | 'tooling' | 'waiting-approval';

export type CursorPoint = { x: number; y: number };
export type CursorTrail = {
  id: string;
  points: CursorPoint[];
  annotationId?: string;
  relationTargetId?: string;
  edgeId?: string;
};

/** Public spatial presence only. Never a session receipt or steering target. */
export interface BoardCursor {
  sessionId: string;
  starterKey?: string;
  trail?: CursorTrail;
  provider: string;
  ownerLabel: string;
  idle?: boolean;
  focusNodeId: string | null;
  action: 'Reading' | 'Editing' | 'Commenting' | 'Deleting' | 'Connected' | 'Drawing' | 'Connecting';
}

export const AGENT_PHASES: readonly AgentPhase[] = ['idle', 'thinking', 'tooling', 'waiting-approval'];

export interface AgentPresence {
  /** Writer key: `agentId` when the host supplies one, else the source label. */
  sessionId: string;
  /** Host label (copilot, codex, mcp, api, cli, …). */
  source: string;
  agentId: string | null;
  /** Display name. */
  label: string;
  phase: AgentPhase;
  /** Tool or operation name while `tooling`. */
  detail: string | null;
  focusNodeId: string | null;
  /** World coordinates. */
  cursor: { x: number; y: number } | null;
  trail?: CursorTrail;
  /** A session is attached: `session-start` (or explicit attach) seen and no `session-end`. */
  attached: boolean;
  /** Fleet membership: the orchestrating writer's key this worker belongs to (chrome rolls workers up under it). */
  parentAgentId?: string | null;
  /** True when steering addressed to this writer can actually reach it: it is
   * an attached session, or its consumer key has claimed deliveries before. */
  steerable?: boolean;
  /** This writer last worked on the board being viewed. Steering prefers it over the same agent elsewhere. */
  onBoard?: boolean;
  /** Steers sitting unclaimed in this writer's delivery queue (pump-health:
   * a growing count means the writer is not polling). Only set for steerable rows. */
  pendingSteers?: number;
  /** When this writer's consumer key last claimed its delivery queue — the
   * proof-of-polling behind `steerable`. Absent for writers that never claimed
   * (steerable only via an attached adapter loop). */
  lastClaimAt?: string;
  /** Agent writes observed for this writer — feeds the external-steering indicator. */
  opCount: number;
  /**
   * The agent's REAL context window, when its host reports it (tokens used /
   * window size). Null when no adapter reports — the context chip then shows
   * the brief's size against its budget instead.
   */
  contextUsage: { used: number; total: number } | null;
  lastSeenAt: string;
  /**
   * What this session has done since it attached (AgentContext.dc.html lens:
   * "Claude · this session"): ids of the cards read, created, edited and
   * pinned on the open board. Only on attached presences; counts every agent
   * on the board, like the receipt.
   */
  session?: SessionTouches;
}

export interface SessionTouches {
  startedAt: string;
  read: string[];
  created: string[];
  edited: string[];
  pinned: string[];
}

/**
 * One agent write, as the External Steering activity feed lists it. Derived
 * from the same presence touch every agent-originated operation already
 * makes — not a second log.
 */
export interface AgentActivityEntry {
  id: string;
  /** Present only when this write recorded exactly one undo entry. */
  mutationId?: string;
  at: string;
  /** Writer key after attribution (the session's when the write was folded into it). */
  sessionId: string;
  label: string;
  /** Registry operation name (node.add, edge.remove, ax.work.create, …). */
  op: string;
  /** Human sentence: "Created markdown “Release plan”". */
  summary: string;
  nodeId: string | null;
}

export interface AgentPresenceSnapshot {
  presences: AgentPresence[];
  /** True when any presence is attached — the master gate for agent chrome. */
  sessionActive: boolean;
  /** Most recent agent writes, newest first (bounded by MAX_ACTIVITY_ENTRIES). */
  activity: AgentActivityEntry[];
}

/** Activity entries kept for the feed — oldest fall off. */
export const MAX_ACTIVITY_ENTRIES = 50;

/** Unattached writers fade this long after their last write. */
// 5 min: 90s swept fleets and demos mid-run — a writer the human is looking
// at kept vanishing (joint-gaps #1 / orchestration #8).
export const PRESENCE_ACTIVITY_TTL_MS = 5 * 60_000;
/** Attached sessions expire after this much quiet without a `session-end`. */
export const PRESENCE_ATTACHED_IDLE_TTL_MS = 30 * 60_000;
/** `tooling` decays to `idle` after this much quiet. */
export const PRESENCE_TOOLING_SETTLE_MS = 4_000;
/** Explicit `thinking` without any fresh touch settles to idle — hosts set it
 * at turn start and often never send the turn-end idle, leaving three
 * "Thinking" chips on a silent board. */
export const PRESENCE_THINKING_SETTLE_MS = 3 * 60_000;
export const MAX_PRESENCES = 16;

/**
 * Source labels that name a TRANSPORT, not an agent. A write arriving under
 * one of these while exactly one session is attached is the attached agent's
 * own work reaching the board through that transport (Copilot/Codex/Claude
 * Code all write via MCP or HTTP while their host holds the session).
 */
export const TRANSPORT_SOURCES: readonly string[] = ['api', 'mcp', 'sdk', 'cli'];

/**
 * The label a human-started session (*Start agent session* in the browser)
 * carries until an agent writes into it — the session is a placeholder for
 * whichever agent comes next, so the first identified writer names it.
 */
export const HUMAN_STARTED_SESSION_LABEL = 'Agent session';

const AGENT_HOSTS: Record<string, string> = {
  amp: 'Amp',
  claude: 'Claude Code',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  pi: 'Pi',
};

/** The agent behind a consumer key: `amp`, a board launch (`amp-3fa9c1`) or a bound thread (`amp:T-…`). */
export function agentHostName(key: string): string | undefined {
  return AGENT_HOSTS[key.replace(/-[\da-f]{6}$|:.*$/, '')];
}

/**
 * What a person calls this agent when steering it. Sessions of one host share its name; an agent
 * that goes by its own name (a reviewer, a fleet worker) keeps it.
 */
export function agentName(
  presence: Pick<AgentPresence, 'sessionId' | 'source' | 'agentId' | 'label' | 'parentAgentId'>,
): string {
  const { agentId, source, label, parentAgentId } = presence;
  if (!agentId) return agentHostName(presence.sessionId === 'browser' ? label : source) ?? label;
  const named = label !== agentId;
  if (parentAgentId && named) return label;
  // A chosen id such as impl-auth is a name. A generated one says nothing, so the host stands in.
  const generated = !named && /^[\da-f-]{8,}$/i.test(agentId);
  return agentHostName(agentId) ?? (generated ? (agentHostName(source) ?? source) : label);
}

/** The one selector every agent surface reads. */
export function isSessionActive(presences: readonly AgentPresence[]): boolean {
  return presences.some((presence) => presence.attached);
}

/** Writers that are live but not attached — the External Steering mode. */
export function externalWriters(presences: readonly AgentPresence[]): AgentPresence[] {
  return presences.filter((presence) => !presence.attached);
}

/** Chip label per phase — shared by the top-bar chip and the on-canvas cursor chip. */
export function agentPhaseLabel(presence: Pick<AgentPresence, 'phase' | 'detail'>): string {
  switch (presence.phase) {
    case 'thinking':
      return 'Thinking';
    case 'tooling':
      return presence.detail ? `Running ${presence.detail}` : 'Working';
    case 'waiting-approval':
      return 'Waiting on you';
    default:
      return 'Idle';
  }
}
