import { computed, signal } from '@preact/signals';
import type { PmxAxIntent } from '../../shared/ax-intent.js';
import { accountName, humanName } from './human-store';
import { intents } from './intent-store';
import { agentSessionsEnabled } from './workspace-settings';
import {
  HUMAN_STARTED_SESSION_LABEL,
  type AgentActivityEntry,
  type AgentPresence,
  type AgentPresenceSnapshot,
  agentHostName,
  agentName,
  externalWriters,
  isSessionActive,
} from '../../shared/agent-presence.js';

/**
 * Agent presence (rail-chrome-v2 phase 2). Fed by the server's ordered
 * `agent-presence` frames: a connect snapshot and every change, including TTL
 * expiry, over SSE or polling. This store never runs its own expiry ticker.
 *
 * `sessionActive` is the ONE selector every agent surface reads — the session
 * panel, command bar, presence layer, and top-bar chip all mount on it.
 */
export const agentPresences = signal<AgentPresence[]>([]);
/** Recent agent writes, newest first — the External Steering activity feed. */
export const agentActivity = signal<AgentActivityEntry[]>([]);

/** External Steering chrome (phase 6): the feed popover and the writers sheet. */
export const activityFeedOpen = signal(false);
export const writersSheetOpen = signal(false);
/** Feed filter: a writer's sessionId, or null for all. */
export const activityFilter = signal<string | null>(null);

/**
 * A writer's colour says what it is, not who: agents take the agent violet,
 * subagents (fleet workers) the subagent fuchsia. Writers are told apart by
 * name and initial (docs/design.md, "Kinds carry no colour").
 */
export function writerColor(sessionId: string): string {
  const presence = agentPresences.value.find((entry) => entry.sessionId === sessionId);
  return presence?.parentAgentId ? 'var(--c-subagent)' : 'var(--c-agent)';
}

/** Avatar initial: first letter of the label, upper-cased. */
export function writerInitial(label: string): string {
  const first = label
    .trim()
    .replace(/^[^a-z0-9]+/i, '')
    .charAt(0);
  return (first || label.trim().charAt(0) || '?').toUpperCase();
}

/** Compact relative age for feed rows and the writers sheet: now · 12s · 4m · 2h. */
export function relativeAge(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 5_000) return 'now';
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`;
  return `${Math.floor(ms / 3_600_000)}h`;
}

/** Attachment state is independent of whether the human opted into its UI. */
export const sessionActive = computed(() => isSessionActive(agentPresences.value));
export const sessionChromeActive = computed(() => agentSessionsEnabled.value && sessionActive.value);

/** With session UI off, attached agents still appear as ordinary live writers. */
export const externalWriterPresences = computed(() =>
  agentSessionsEnabled.value ? externalWriters(agentPresences.value) : agentPresences.value,
);

/** An agent the human can ADDRESS from the composer, however many sessions it has open. */
export interface SteerableAgent {
  /** The agent's name: what the picker shows and remembers. */
  value: string;
  label: string;
  /** The session a steer goes to now, as the CONSUMER key it claims deliveries with. */
  target: string;
  attached: boolean;
  steerable: boolean;
  /** Unclaimed steers in that session's queue; a broadcast waits in every session's. */
  pendingSteers: number;
  polling: boolean;
}

/** An adopted human-started session's id is "browser"; the writer's label IS its consumer key. */
const consumerKey = (presence: AgentPresence) =>
  presence.sessionId === 'browser' ? presence.label : presence.sessionId;

/**
 * The agent's name, plus who started it when that is another named person on this local canvas:
 * their Amp is not yours. Guests and agents connected outside the board carry no person to tell apart.
 */
export function rosterName(presence: AgentPresence): string {
  const name = agentName(presence);
  const starter = presence.label.startsWith(`${name} · `) ? presence.label.slice(name.length + 3) : '';
  const other = !accountName && starter && starter !== humanName.value && !/^guest-|^the local user$/.test(starter);
  return other ? presence.label : name;
}

/**
 * The connected-agent ROSTER: one row per agent and person, attached first. Each row routes to one session:
 * one that can receive, then one working on this board, then one whose loop claimed in the last
 * 5 minutes (attached alone does not mean anyone reads the inbox), then an attached one, then the
 * newest. An agent with no inbox (curl, the CLI under Codex) is listed but not selectable. The
 * un-adopted placeholder is excluded: no consumer will ever claim as "Agent session".
 */
export const steerableAgents = computed<SteerableAgent[]>(() => {
  const groups = new Map<string, Array<Omit<SteerableAgent, 'value' | 'label'> & { onBoard: boolean }>>();
  for (const presence of agentPresences.value) {
    if (presence.label === HUMAN_STARTED_SESSION_LABEL) continue;
    const name = rosterName(presence);
    // The server lists the oldest first, so unshift lets the stable sort below break ties by newest.
    const sessions = groups.get(name) ?? [];
    sessions.unshift({
      target: consumerKey(presence),
      attached: presence.attached,
      steerable: presence.attached || presence.steerable === true,
      pendingSteers: presence.pendingSteers ?? 0,
      polling: presence.lastClaimAt !== undefined && Date.now() - Date.parse(presence.lastClaimAt) < 5 * 60_000,
      onBoard: presence.onBoard === true,
    });
    groups.set(name, sessions);
  }
  return [...groups]
    .map(([name, sessions]) => {
      const [{ onBoard: _, ...route }] = sessions.sort(
        (a, b) =>
          Number(b.steerable) - Number(a.steerable) ||
          Number(b.onBoard) - Number(a.onBoard) ||
          Number(b.polling) - Number(a.polling) ||
          Number(b.attached) - Number(a.attached),
      ) as [(typeof sessions)[number]];
      return { ...route, value: name, label: name };
    })
    .sort((a, b) => Number(b.attached) - Number(a.attached));
});

/** How many sessions a broadcast would reach: more than one keeps "All agents" on offer. */
export const steerableSessionCount = computed(
  () =>
    agentPresences.value.filter(
      (presence) => presence.label !== HUMAN_STARTED_SESSION_LABEL && (presence.attached || presence.steerable),
    ).length,
);

/** The name behind a steer's target, for the timeline. A session that has left keeps its host's name. */
export function steerTargetName(target: string): string {
  const presence = agentPresences.value.find((entry) => consumerKey(entry) === target);
  return presence ? rosterName(presence) : (agentHostName(target) ?? target);
}

/** The attached session's presence (first if several hosts attached). */
/** Every attached session, in presence order — the top bar shows one chip each. */
export const attachedSessions = computed<AgentPresence[]>(() =>
  agentPresences.value.filter((presence) => presence.attached),
);

export const activeSession = computed<AgentPresence | null>(
  () => agentPresences.value.find((presence) => presence.attached) ?? null,
);

/**
 * Nodes an agent is mutating RIGHT NOW — drives the shimmer. Derived from the
 * intent store's in-flight ghosts (move / edit / remove target an existing
 * node) rather than a parallel source; gated on `sessionActive` at the use
 * site so the quiet board never shimmers.
 */
export function mutatingNodeIdsFrom(intentList: Iterable<Pick<PmxAxIntent, 'kind' | 'nodeId'>>): Set<string> {
  const ids = new Set<string>();
  for (const intent of intentList) {
    if (intent.nodeId && intent.kind !== 'create') ids.add(intent.nodeId);
  }
  return ids;
}

export const mutatingNodeIds = computed(() => mutatingNodeIdsFrom(intents.value.values()));

/**
 * Where a presence's cursor sits in WORLD coordinates: an explicit cursor
 * wins; otherwise the node the agent last touched (anchored near its title
 * bar's right end, like a collaborator hovering the node); otherwise null.
 */
export function presenceWorldPosition(
  presence: Pick<AgentPresence, 'cursor' | 'focusNodeId'>,
  nodeById: (id: string) => { position: { x: number; y: number }; size: { width: number } } | undefined,
): { x: number; y: number } | null {
  if (presence.cursor) return { x: presence.cursor.x, y: presence.cursor.y };
  if (!presence.focusNodeId) return null;
  const node = nodeById(presence.focusNodeId);
  if (!node) return null;
  return { x: node.position.x + Math.max(24, node.size.width - 28), y: node.position.y + 16 };
}

export function applyPresenceSnapshot(snapshot: Partial<AgentPresenceSnapshot> | null | undefined): void {
  if (!snapshot) return;
  if (Array.isArray(snapshot.presences)) agentPresences.value = snapshot.presences;
  if (Array.isArray(snapshot.activity)) agentActivity.value = snapshot.activity;
}

export function resetPresence(): void {
  agentPresences.value = [];
  agentActivity.value = [];
  activityFeedOpen.value = false;
  writersSheetOpen.value = false;
  activityFilter.value = null;
}
