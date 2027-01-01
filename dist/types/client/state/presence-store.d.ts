import type { PmxAxIntent } from '../../shared/ax-intent.js';
import { type AgentActivityEntry, type AgentPresence, type AgentPresenceSnapshot } from '../../shared/agent-presence.js';
/**
 * Agent presence (rail-chrome-v2 phase 2). Fed by the server's ordered
 * `agent-presence` frames: a connect snapshot and every change, including TTL
 * expiry, over SSE or polling. This store never runs its own expiry ticker.
 *
 * `sessionActive` is the ONE selector every agent surface reads — the session
 * panel, command bar, presence layer, and top-bar chip all mount on it.
 */
export declare const agentPresences: import("@preact/signals-core").Signal<AgentPresence[]>;
/** Recent agent writes, newest first — the External Steering activity feed. */
export declare const agentActivity: import("@preact/signals-core").Signal<AgentActivityEntry[]>;
/** External Steering chrome (phase 6): the feed popover and the writers sheet. */
export declare const activityFeedOpen: import("@preact/signals-core").Signal<boolean>;
export declare const writersSheetOpen: import("@preact/signals-core").Signal<boolean>;
/** Feed filter: a writer's sessionId, or null for all. */
export declare const activityFilter: import("@preact/signals-core").Signal<string | null>;
/**
 * A writer's colour says what it is, not who: agents take the agent violet,
 * subagents (fleet workers) the subagent fuchsia. Writers are told apart by
 * name and initial (docs/design.md, "Kinds carry no colour").
 */
export declare function writerColor(sessionId: string): string;
/** Avatar initial: first letter of the label, upper-cased. */
export declare function writerInitial(label: string): string;
/** Compact relative age for feed rows and the writers sheet: now · 12s · 4m · 2h. */
export declare function relativeAge(iso: string, now?: number): string;
/** Attachment state is independent of whether the human opted into its UI. */
export declare const sessionActive: import("@preact/signals-core").ReadonlySignal<boolean>;
export declare const sessionChromeActive: import("@preact/signals-core").ReadonlySignal<boolean>;
/** With session UI off, attached agents still appear as ordinary live writers. */
export declare const externalWriterPresences: import("@preact/signals-core").ReadonlySignal<AgentPresence[]>;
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
/**
 * The agent's name, plus who started it when that is another named person on this local canvas:
 * their Amp is not yours. Guests and agents connected outside the board carry no person to tell apart.
 */
export declare function rosterName(presence: AgentPresence): string;
/**
 * The connected-agent ROSTER: one row per agent and person, attached first. Each row routes to one session:
 * one that can receive, then one working on this board, then one whose loop claimed in the last
 * 5 minutes (attached alone does not mean anyone reads the inbox), then an attached one, then the
 * newest. An agent with no inbox (curl, the CLI under Codex) is listed but not selectable. The
 * un-adopted placeholder is excluded: no consumer will ever claim as "Agent session".
 */
export declare const steerableAgents: import("@preact/signals-core").ReadonlySignal<SteerableAgent[]>;
/** How many sessions a broadcast would reach: more than one keeps "All agents" on offer. */
export declare const steerableSessionCount: import("@preact/signals-core").ReadonlySignal<number>;
/** The name behind a steer's target, for the timeline. A session that has left keeps its host's name. */
export declare function steerTargetName(target: string): string;
/** The attached session's presence (first if several hosts attached). */
/** Every attached session, in presence order — the top bar shows one chip each. */
export declare const attachedSessions: import("@preact/signals-core").ReadonlySignal<AgentPresence[]>;
export declare const activeSession: import("@preact/signals-core").ReadonlySignal<AgentPresence | null>;
/**
 * Nodes an agent is mutating RIGHT NOW — drives the shimmer. Derived from the
 * intent store's in-flight ghosts (move / edit / remove target an existing
 * node) rather than a parallel source; gated on `sessionActive` at the use
 * site so the quiet board never shimmers.
 */
export declare function mutatingNodeIdsFrom(intentList: Iterable<Pick<PmxAxIntent, 'kind' | 'nodeId'>>): Set<string>;
export declare const mutatingNodeIds: import("@preact/signals-core").ReadonlySignal<Set<string>>;
/**
 * Where a presence's cursor sits in WORLD coordinates: an explicit cursor
 * wins; otherwise the node the agent last touched (anchored near its title
 * bar's right end, like a collaborator hovering the node); otherwise null.
 */
export declare function presenceWorldPosition(presence: Pick<AgentPresence, 'cursor' | 'focusNodeId'>, nodeById: (id: string) => {
    position: {
        x: number;
        y: number;
    };
    size: {
        width: number;
    };
} | undefined): {
    x: number;
    y: number;
} | null;
export declare function applyPresenceSnapshot(snapshot: Partial<AgentPresenceSnapshot> | null | undefined): void;
export declare function resetPresence(): void;
