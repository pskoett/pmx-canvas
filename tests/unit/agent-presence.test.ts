import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { AgentPresenceRegistry, describeWrite } from '../../src/server/agent-presence.ts';
import { withCurrentActor } from '../../src/server/attribution.ts';
import { canvasState } from '../../src/server/canvas-state.ts';
import { executeOperation } from '../../src/server/operations/registry.ts';
import { createTestWorkspace, makeNode, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';
import {
  HUMAN_STARTED_SESSION_LABEL,
  MAX_ACTIVITY_ENTRIES,
  MAX_PRESENCES,
  PRESENCE_ACTIVITY_TTL_MS,
  PRESENCE_ATTACHED_IDLE_TTL_MS,
  PRESENCE_TOOLING_SETTLE_MS,
  isSessionActive,
} from '../../src/shared/agent-presence.ts';

// Presence is DERIVED from feeds that already exist.
// These tests pin the contract in docs/ax-state-contract.md ("Agent presence").

let registry: AgentPresenceRegistry;
let frames: Array<{ event: string; payload: Record<string, unknown> }>;
const T0 = 1_700_000_000_000;

function flushEmits(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 80));
}

beforeEach(() => {
  canvasState.withSuppressedRecording(() => canvasState.clear());
  registry = new AgentPresenceRegistry();
  frames = [];
  registry.setEmitter((event, payload) => frames.push({ event, payload }));
});

afterEach(() => {
  registry.reset();
  jest.useRealTimers();
  canvasState.withSuppressedRecording(() => canvasState.clear());
});

describe('phase overlay + identity (joint-gaps presence fixes)', () => {
  test('a derived tooling touch overlays and then RESTORES the explicit phase — never decays thinking to idle', () => {
    registry.touch({ source: 'copilot', attached: true, phase: 'thinking' }, T0);
    // Op-derived tooling (a canvas write mid-turn):
    registry.touch({ source: 'copilot', phase: 'tooling', derivedTooling: true, op: true }, T0 + 100);
    expect(registry.snapshot(T0 + 200).presences[0]?.phase).toBe('tooling');
    // After the settle window the EXPLICIT phase stands again.
    expect(registry.snapshot(T0 + 100 + 4_500).presences[0]?.phase).toBe('thinking');
    // Explicit tooling still settles to idle as before.
    registry.touch({ source: 'copilot', phase: 'tooling' }, T0 + 10_000);
    expect(registry.snapshot(T0 + 10_000 + 4_500).presences[0]?.phase).toBe('idle');
  });

  test('a derived overlay expiring over an explicit phase EMITS a frame — clients must hear the fallback', () => {
    jest.useFakeTimers();
    // Copilot's chip showed "Running ax.delivery.mark" forever because the
    // sweep only emitted when the STORED phase was tooling — a derived
    // overlay over explicit thinking expired silently (0.5.0 reverify).
    const now = Date.now();
    registry.touch({ source: 'copilot', attached: true, phase: 'thinking' }, now);
    registry.touch({ source: 'copilot', phase: 'tooling', derivedTooling: true, op: true }, now);
    jest.advanceTimersByTime(PRESENCE_TOOLING_SETTLE_MS - 1);
    expect(frames.at(-1)?.payload).toMatchObject({ presences: [{ phase: 'tooling' }] });
    // Let the interval sweeper and its coalesced emit run, without reading a snapshot.
    jest.advanceTimersByTime(1100);
    expect(frames.at(-1)?.payload).toMatchObject({ presences: [{ phase: 'thinking' }] });
  });

  test('an explicit waiting-approval holds through approval plumbing and ends on the next real write', () => {
    registry.touch({ source: 'codex', attached: true, phase: 'waiting-approval' }, T0);
    const phase = (now: number) => registry.snapshot(now).presences[0]?.phase;
    // A host-side approval can take a long time: silence never settles it.
    expect(phase(T0 + 10 * 60_000)).toBe('waiting-approval');
    // Requesting a gate or delivery bookkeeping is part of waiting, not proof it ended.
    for (const detail of ['ax.approval.request', 'ax.delivery.claim'])
      registry.touch({ source: 'codex', phase: 'tooling', derivedTooling: true, detail, op: true }, T0 + 10 * 60_000);
    expect(phase(T0 + 10 * 60_000 + 5_000)).toBe('waiting-approval');
    // A canvas write shows the agent is working again, so the amber chip must not linger.
    registry.touch(
      { source: 'codex', phase: 'tooling', derivedTooling: true, detail: 'node.add', op: true },
      T0 + 11 * 60_000,
    );
    expect(phase(T0 + 11 * 60_000 + 5_000)).toBe('idle');
  });

  test('explicit thinking that nothing refreshes settles to idle (three silent Thinking chips)', () => {
    registry.touch({ source: 'codex', attached: true, phase: 'thinking' }, T0);
    expect(registry.snapshot(T0 + 60_000).presences[0]?.phase).toBe('thinking');
    // 3+ minutes of silence → the chip stops claiming work is happening.
    expect(registry.snapshot(T0 + 3 * 60_000 + 5_000).presences[0]?.phase).toBe('idle');
    // A fresh explicit phase report keeps a genuinely-working agent thinking.
    registry.touch({ source: 'copilot', attached: true, phase: 'thinking' }, T0);
    registry.touch({ source: 'copilot', phase: 'thinking' }, T0 + 2 * 60_000);
    expect(registry.snapshot(T0 + 3 * 60_000 + 5_000).presences.find((p) => p.sessionId === 'copilot')?.phase).toBe(
      'thinking',
    );
  });

  test('cursor-only heartbeats keep the writer live without keeping an explicit phase alive', () => {
    registry.touch({ source: 'codex', attached: true, phase: 'thinking', cursor: { x: 1, y: 1 } }, T0);
    registry.touch({ source: 'codex', cursor: { x: 2, y: 2 } }, T0 + 2 * 60_000);
    registry.touch({ source: 'codex', cursor: { x: 3, y: 3 } }, T0 + 3 * 60_000 + 1);
    expect(registry.snapshot(T0 + 3 * 60_000 + 2).presences[0]).toMatchObject({
      phase: 'idle',
      cursor: { x: 3, y: 3 },
      attached: true,
    });

    registry.touch({ source: 'copilot', attached: true, phase: 'tooling', cursor: { x: 4, y: 4 } }, T0);
    registry.touch({ source: 'copilot', cursor: { x: 5, y: 5 } }, T0 + PRESENCE_TOOLING_SETTLE_MS + 1);
    expect(
      registry.snapshot(T0 + PRESENCE_TOOLING_SETTLE_MS + 2).presences.find((p) => p.sessionId === 'copilot'),
    ).toMatchObject({ phase: 'idle', cursor: { x: 5, y: 5 }, attached: true });
  });

  test('an attached writer with no focus parks at the last node its activity touched', () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    registry.touch(
      { source: 'copilot', op: true, activity: { op: 'node.update', summary: 'edit', nodeId: 'n-42' } },
      T0 + 10,
    );
    expect(registry.snapshot(T0 + 20).presences[0]?.focusNodeId).toBe('n-42');
  });
});

describe('worker presence footguns (orchestration review)', () => {
  test('attached:false removes a never-attached worker instead of refreshing its external presence', () => {
    registry.touch({ source: 'mcp', agentId: 'luna-sync-a', op: true }, T0);
    registry.touch({ source: 'mcp', agentId: 'luna-sync-a', attached: false }, T0 + 5);
    const snap = registry.snapshot(T0 + 10);
    expect(snap.presences.some((p) => p.sessionId === 'luna-sync-a')).toBe(false);
  });
});

describe('explicit phases under cursor streams', () => {
  const phaseOf = (now: number) => registry.snapshot(now).presences.find((p) => p.sessionId === 'copilot');

  test('a moving cursor keeps an explicit tooling phase live; it settles once the cursor stops', () => {
    registry.touch({ source: 'copilot', attached: true, phase: 'tooling', detail: 'refactor' }, T0);
    let t = T0;
    for (let i = 1; i <= 100; i += 1) {
      t = T0 + i * 100;
      registry.touch({ source: 'copilot', cursor: { x: i, y: i } }, t);
    }
    expect(t - T0).toBeGreaterThan(PRESENCE_TOOLING_SETTLE_MS);
    expect(phaseOf(t + 1)).toMatchObject({ phase: 'tooling', detail: 'refactor', cursor: { x: 100, y: 100 } });
    // A stationary heartbeat is not activity.
    registry.touch({ source: 'copilot', cursor: { x: 100, y: 100 } }, t + PRESENCE_TOOLING_SETTLE_MS - 10);
    expect(phaseOf(t + PRESENCE_TOOLING_SETTLE_MS + 1)).toMatchObject({ phase: 'idle', cursor: { x: 100, y: 100 } });
  });

  test('a moving cursor cannot revive a tooling phase that already settled', () => {
    registry.touch({ source: 'copilot', attached: true, phase: 'tooling' }, T0);
    const late = T0 + PRESENCE_TOOLING_SETTLE_MS + 10;
    registry.touch({ source: 'copilot', cursor: { x: 1, y: 1 } }, late);
    expect(phaseOf(late + 1)?.phase).toBe('idle');
  });
});

describe('fleet membership', () => {
  test('parentAgentId round-trips through touch and the snapshot', () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    registry.touch({ source: 'mcp', agentId: 'run1:impl', parentAgentId: 'copilot', op: true }, T0 + 5);
    const snap = registry.snapshot(T0 + 10);
    const worker = snap.presences.find((p) => p.sessionId === 'run1:impl');
    expect(worker?.parentAgentId).toBe('copilot');
    expect(snap.presences.find((p) => p.sessionId === 'copilot')?.parentAgentId ?? null).toBe(null);
  });
});

describe('steerable', () => {
  test('attached sessions are steerable; external writers only after their consumer claims', async () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    registry.touch({ source: 'codex-cli', op: true }, T0 + 5);
    let snap = registry.snapshot(T0 + 10);
    expect(snap.presences.find((p) => p.sessionId === 'copilot')?.steerable).toBe(true);
    expect(snap.presences.find((p) => p.sessionId === 'codex-cli')?.steerable).toBe(false);
    registry.noteSteeringConsumer('codex-cli');
    snap = registry.snapshot(T0 + 20);
    expect(snap.presences.find((p) => p.sessionId === 'codex-cli')?.steerable).toBe(true);
    // The claim broadcast a fresh presence frame so pickers update live.
    await flushEmits();
    expect(frames.some((frame) => frame.event === 'agent-presence')).toBe(true);
  });
});

describe('sessionActive', () => {
  test('an unattached writer is NOT a session — the quiet board stays quiet', () => {
    registry.touch({ source: 'mcp', op: true }, T0);
    const snapshot = registry.snapshot(T0);
    expect(snapshot.presences).toHaveLength(1);
    expect(snapshot.sessionActive).toBe(false);
    expect(isSessionActive(snapshot.presences)).toBe(false);
  });

  test('session-start attaches; session-end detaches', () => {
    registry.observeActivity('session-start', { source: 'copilot', title: 'Copilot session' }, T0);
    expect(registry.snapshot(T0).sessionActive).toBe(true);
    expect(registry.snapshot(T0).presences[0]?.label).toBe('Copilot session');
    registry.observeActivity('session-end', { source: 'copilot', title: 'bye' }, T0 + 10);
    expect(registry.snapshot(T0 + 10).sessionActive).toBe(false);
    expect(registry.snapshot(T0 + 10).presences).toHaveLength(0);
  });

  test('an attached session carries what it created and edited since it found each board (the live lens)', async () => {
    const root = createTestWorkspace('pmx-canvas-presence-touches-');
    resetCanvasForTests(root);
    try {
      canvasState.loadFromDisk({ clearExisting: true });
      const open = async (name: string) => {
        const { board } = (await executeOperation('board.create', { name })) as { board: { id: string } };
        await executeOperation('board.open', { id: board.id }, { fromWorkbench: true, humanAuthor: true });
      };
      const card = (id: string) => makeNode({ id, type: 'markdown', data: { title: id, content: 'before' } });
      await open('First');
      canvasState.addNode(card('kept'));
      canvasState.addNode(card('edited'));
      // Real time: a board's creation is compared with when the session started.
      const now = Date.now();
      registry.observeActivity('session-start', { source: 'copilot', title: 'Copilot' }, now);
      canvasState.addNode(card('created'));
      canvasState.updateNode('edited', { data: { title: 'edited', content: 'after' } });
      const session = () => registry.snapshot(now).presences[0]?.session;
      expect([session()?.created, session()?.edited]).toEqual([['created'], ['edited']]);
      // A person's later edit takes the card back out of the agent's session.
      withCurrentActor({ actor: 'human', source: 'browser' }, () =>
        canvasState.updateNode('edited', { data: { title: 'edited', content: 'mine' } }),
      );
      expect(session()?.edited).toEqual([]);

      // A board created mid-session began empty: every card on it is the session's.
      await open('Second');
      registry.boardOpened();
      canvasState.addNode(card('on-second'));
      expect(session()?.created).toEqual(['on-second']);
    } finally {
      canvasState.close();
      removeTestWorkspace(root);
    }
  });

  test('agentId is the writer key; the host label is kept as source', () => {
    registry.touch({ source: 'copilot', agentId: 'planner', op: true }, T0);
    registry.touch({ source: 'copilot', agentId: 'planner', op: true }, T0 + 1);
    registry.touch({ source: 'copilot', op: true }, T0 + 2);
    const { presences } = registry.snapshot(T0 + 2);
    expect(presences.map((p) => p.sessionId).sort()).toEqual(['copilot', 'planner']);
    expect(presences.find((p) => p.sessionId === 'planner')?.opCount).toBe(2);
    expect(presences.find((p) => p.sessionId === 'planner')?.source).toBe('copilot');
  });
});

describe('phase derivation', () => {
  test('a mutation reads as tooling with the op name, then settles to idle after the quiet window', () => {
    registry.touch({ source: 'mcp', phase: 'tooling', detail: 'node.add', op: true }, T0);
    expect(registry.snapshot(T0 + 100).presences[0]).toMatchObject({ phase: 'tooling', detail: 'node.add' });
    const settled = registry.snapshot(T0 + PRESENCE_TOOLING_SETTLE_MS + 1).presences[0];
    expect(settled).toMatchObject({ phase: 'idle', detail: null });
  });

  test('tool-start / tool-result drive the phase', () => {
    registry.observeActivity('tool-start', { source: 'codex', title: 'bun test' }, T0);
    expect(registry.snapshot(T0).presences[0]).toMatchObject({ phase: 'tooling', detail: 'bun test' });
    registry.observeActivity('tool-result', { source: 'codex', title: 'bun test' }, T0 + 50);
    expect(registry.snapshot(T0 + 50).presences[0]).toMatchObject({ phase: 'idle', detail: null });
  });

  test('an explicit thinking phase holds until the next touch (no decay)', () => {
    registry.set({ phase: 'thinking', attached: true }, 'codex');
    const later = registry.snapshot(Date.now() + PRESENCE_TOOLING_SETTLE_MS * 3);
    expect(later.presences[0]?.phase).toBe('thinking');
  });

  test('an attached session with a pending approval gate reads as waiting-approval', () => {
    canvasState.addNode({
      id: 'gate-node',
      type: 'markdown',
      position: { x: 0, y: 0 },
      size: { width: 300, height: 200 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: { title: 'Gate target' },
    });
    canvasState.requestApproval({ title: 'Ship it?', nodeIds: ['gate-node'] }, { source: 'mcp' });
    registry.touch({ source: 'mcp', attached: true }, T0);
    // An IDENTIFIED writer keeps its own key (never attributed to the session).
    registry.touch({ source: 'api', agentId: 'helper', op: true }, T0);
    const { presences } = registry.snapshot(T0);
    // Only the attached session is blocked on the human; an unattached writer is not.
    expect(presences.find((p) => p.sessionId === 'mcp')?.phase).toBe('waiting-approval');
    expect(presences.find((p) => p.sessionId === 'helper')?.phase).toBe('idle');
  });
});

describe("write attribution (the cursor follows the session's own work)", () => {
  test('a transport-labelled write lands on the single attached session', () => {
    registry.observeActivity('session-start', { source: 'copilot', title: 'Copilot' }, T0);
    registry.touch({ source: 'mcp', phase: 'tooling', detail: 'node.add', focusNodeId: 'n1', op: true }, T0 + 10);
    const { presences } = registry.snapshot(T0 + 10);
    expect(presences).toHaveLength(1);
    expect(presences[0]).toMatchObject({
      sessionId: 'copilot',
      attached: true,
      phase: 'tooling',
      detail: 'node.add',
      focusNodeId: 'n1',
      opCount: 1,
    });
  });

  test('pre-attach transport writes fold into the session once it attaches', () => {
    registry.touch({ source: 'api', op: true }, T0);
    registry.touch({ source: 'api', op: true }, T0 + 1);
    registry.touch({ source: 'codex', attached: true }, T0 + 2);
    registry.touch({ source: 'api', op: true, focusNodeId: 'n2' }, T0 + 3);
    const { presences } = registry.snapshot(T0 + 3);
    expect(presences.map((p) => p.sessionId)).toEqual(['codex']);
    expect(presences[0]?.opCount).toBe(3);
    expect(presences[0]?.focusNodeId).toBe('n2');
  });

  test('with two sessions attached a transport write is ambiguous and stays its own writer', () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    registry.touch({ source: 'codex', attached: true }, T0);
    registry.touch({ source: 'mcp', op: true }, T0 + 1);
    const ids = registry
      .snapshot(T0 + 1)
      .presences.map((p) => p.sessionId)
      .sort();
    expect(ids).toEqual(['codex', 'copilot', 'mcp']);
  });

  test('an identified writer (agentId) or a host label is never re-attributed', () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    registry.touch({ source: 'mcp', agentId: 'subagent-2', op: true }, T0 + 1);
    registry.touch({ source: 'codex', op: true }, T0 + 2);
    const ids = registry
      .snapshot(T0 + 2)
      .presences.map((p) => p.sessionId)
      .sort();
    expect(ids).toEqual(['codex', 'copilot', 'subagent-2']);
  });

  test('a human-started session absorbs any agent-less writer and takes its name', () => {
    // *Start agent session* in the browser, then an agent identified by a host
    // label (PMX_CANVAS_AGENT_SOURCE=claude-code) writes through HTTP.
    registry.touch({ source: 'browser', label: HUMAN_STARTED_SESSION_LABEL, attached: true }, T0);
    registry.touch(
      { source: 'claude-code', op: true, activity: { op: 'node.add', summary: 'Added "Plan"', nodeId: 'n1' } },
      T0 + 1,
    );
    registry.touch({ source: 'mcp', op: true }, T0 + 2);
    const { presences, activity } = registry.snapshot(T0 + 2);
    expect(presences.map((p) => [p.sessionId, p.label, p.opCount])).toEqual([['browser', 'claude-code', 2]]);
    expect(activity.map((entry) => [entry.sessionId, entry.label])).toEqual([['browser', 'claude-code']]);
    // A sub-agent (agentId) is still its own writer.
    registry.touch({ source: 'claude-code', agentId: 'reviewer', op: true }, T0 + 3);
    expect(
      registry
        .snapshot(T0 + 3)
        .presences.map((p) => p.sessionId)
        .sort(),
    ).toEqual(['browser', 'reviewer']);
  });

  test('*Start agent session* with one loose writer on the board adopts it at attach time', () => {
    registry.touch(
      { source: 'claude-code', op: true, activity: { op: 'node.add', summary: 'Added "Plan"', nodeId: 'n1' } },
      T0,
    );
    registry.touch({ source: 'browser', label: HUMAN_STARTED_SESSION_LABEL, attached: true }, T0 + 1);
    const { presences, activity } = registry.snapshot(T0 + 1);
    expect(presences.map((p) => [p.sessionId, p.label, p.attached, p.opCount])).toEqual([
      ['browser', 'claude-code', true, 1],
    ]);
    expect(activity.map((entry) => entry.sessionId)).toEqual(['browser']);
  });

  test('*Start agent session* with several loose writers adopts none (ambiguous) — sub-agents never', () => {
    registry.touch({ source: 'claude-code', op: true }, T0);
    registry.touch({ source: 'codex', op: true }, T0);
    registry.touch({ source: 'browser', label: HUMAN_STARTED_SESSION_LABEL, attached: true }, T0 + 1);
    expect(
      registry
        .snapshot(T0 + 1)
        .presences.map((p) => p.sessionId)
        .sort(),
    ).toEqual(['browser', 'claude-code', 'codex']);
    registry.reset();
    registry.touch({ source: 'mcp', agentId: 'reviewer', op: true }, T0);
    registry.touch({ source: 'browser', label: HUMAN_STARTED_SESSION_LABEL, attached: true }, T0 + 1);
    expect(
      registry
        .snapshot(T0 + 1)
        .presences.map((p) => [p.sessionId, p.label])
        .sort(),
    ).toEqual([
      ['browser', HUMAN_STARTED_SESSION_LABEL],
      ['reviewer', 'reviewer'],
    ]);
  });

  test('one agent on two channels: an attach with a matching label merges instead of a second session', () => {
    // The Copilot extension attaches its own presence…
    registry.touch({ source: 'copilot', label: 'GitHub Copilot', attached: true, phase: 'thinking' }, T0);
    // …while a second agent is also on the board (ambiguity is real)…
    registry.touch({ source: 'claude-code', attached: true }, T0);
    // …and Copilot's MCP server attaches as its own channel with the same title.
    registry.touch({ source: 'mcp', label: 'GitHub Copilot', attached: true }, T0 + 1);
    let presences = registry.snapshot(T0 + 1).presences;
    expect(presences.map((p) => [p.sessionId, p.label]).sort()).toEqual([
      ['claude-code', 'claude-code'],
      ['copilot', 'GitHub Copilot'],
    ]);

    // The aliased channel's writes land on the merged session even with two
    // sessions attached (normally ambiguous), and refresh its phase.
    registry.touch(
      {
        source: 'mcp',
        op: true,
        phase: 'tooling',
        detail: 'node.add',
        activity: { op: 'node.add', summary: 'Added "Note"', nodeId: 'n1' },
      },
      T0 + 2,
    );
    presences = registry.snapshot(T0 + 2).presences;
    const copilot = presences.find((p) => p.sessionId === 'copilot');
    expect(copilot?.opCount).toBe(1);
    expect(copilot?.phase).toBe('tooling');
    expect(registry.snapshot(T0 + 2).activity[0]).toMatchObject({ sessionId: 'copilot', label: 'GitHub Copilot' });

    // Detach through the aliased channel ends the ONE merged session.
    registry.touch({ source: 'mcp', attached: false }, T0 + 3);
    expect(registry.snapshot(T0 + 3).presences.map((p) => p.sessionId)).toEqual(['claude-code']);
  });

  test('a task-named transport attach reuses the sole host session and its polling identity', () => {
    let starts = 0;
    registry.setSessionStartListener(() => {
      starts += 1;
      return 'baseline';
    });
    registry.touch({ source: 'copilot', label: 'GitHub Copilot', attached: true }, T0);
    registry.noteSteeringConsumer('copilot');
    registry.touch({ source: 'mcp', label: 'Copilot – team overview', attached: true }, T0 + 1);
    expect(registry.snapshot(T0 + 1).presences).toMatchObject([
      { sessionId: 'copilot', source: 'copilot', attached: true, steerable: true, lastClaimAt: expect.any(String) },
    ]);
    expect(registry.snapshot(T0 + 1).presences).toHaveLength(1);
    expect(starts).toBe(1);

    // A later second host must not split the already-associated MCP channel.
    registry.touch({ source: 'codex', attached: true }, T0 + 2);
    registry.touch({ source: 'mcp', label: 'Copilot – next task', attached: true }, T0 + 3);
    registry.touch({ source: 'mcp', op: true, focusNodeId: 'team-card' }, T0 + 3);
    const snapshot = registry.snapshot(T0 + 3);
    expect(snapshot.presences).toHaveLength(2);
    expect(snapshot.presences.find((presence) => presence.sessionId === 'copilot')).toMatchObject({
      opCount: 1,
      focusNodeId: 'team-card',
    });
  });

  test('a task-named transport attach is not guessed when multiple hosts are attached', () => {
    registry.touch({ source: 'copilot', label: 'GitHub Copilot', attached: true }, T0);
    registry.touch({ source: 'codex', attached: true }, T0);
    registry.touch({ source: 'mcp', label: 'Team overview', attached: true }, T0 + 1);
    expect(
      registry
        .snapshot(T0 + 1)
        .presences.map((presence) => presence.sessionId)
        .sort(),
    ).toEqual(['codex', 'copilot', 'mcp']);
  });

  test('distinct hosts and identified sub-agents never twin-merge', () => {
    registry.touch({ source: 'copilot', label: 'GitHub Copilot', attached: true }, T0);
    registry.touch({ source: 'codex', label: 'Codex', attached: true }, T0 + 1);
    registry.touch({ source: 'mcp', agentId: 'reviewer', label: 'GitHub Copilot', attached: true }, T0 + 2);
    expect(
      registry
        .snapshot(T0 + 2)
        .presences.map((p) => p.sessionId)
        .sort(),
    ).toEqual(['codex', 'copilot', 'reviewer']);
  });

  test('the idle sweep ends a session with endedBy idle-timeout; an explicit detach defaults to agent', () => {
    const ends: Array<[string, string]> = [];
    registry.setSessionEndListener((presence, _snap, endedBy) => ends.push([presence.label, endedBy]));
    registry.touch({ source: 'copilot', attached: true }, T0);
    // snapshot() runs the sweep at the given time.
    registry.snapshot(T0 + PRESENCE_ATTACHED_IDLE_TTL_MS + 1);
    registry.touch({ source: 'codex', attached: true }, T0 + PRESENCE_ATTACHED_IDLE_TTL_MS + 2);
    registry.touch({ source: 'codex', attached: false }, T0 + PRESENCE_ATTACHED_IDLE_TTL_MS + 3);
    registry.setSessionEndListener(null);
    expect(ends).toEqual([
      ['copilot', 'idle-timeout'],
      ['codex', 'agent'],
    ]);
  });

  test('a human-started session keeps the name of the first agent that filled it', () => {
    registry.touch({ source: 'browser', label: HUMAN_STARTED_SESSION_LABEL, attached: true }, T0);
    registry.touch({ source: 'claude-code', op: true }, T0 + 1);
    registry.touch({ source: 'codex', op: true }, T0 + 2);
    expect(registry.snapshot(T0 + 2).presences.map((p) => [p.sessionId, p.label])).toEqual([
      ['browser', 'claude-code'],
    ]);
  });

  test('an MCP agent that attached itself as mcp keeps accumulating on its own key', () => {
    registry.touch({ source: 'mcp', attached: true }, T0);
    registry.touch({ source: 'mcp', op: true, focusNodeId: 'n9' }, T0 + 1);
    const { presences } = registry.snapshot(T0 + 1);
    expect(presences).toHaveLength(1);
    expect(presences[0]).toMatchObject({ sessionId: 'mcp', attached: true, focusNodeId: 'n9', opCount: 1 });
  });
});

describe('lifetime discipline', () => {
  test('unattached writers fade after the activity TTL; attached sessions outlive it', () => {
    registry.touch({ source: 'api', op: true }, T0);
    registry.touch({ source: 'copilot', attached: true }, T0);
    const after = registry.snapshot(T0 + PRESENCE_ACTIVITY_TTL_MS + 1);
    expect(after.presences.map((p) => p.sessionId)).toEqual(['copilot']);
    expect(after.sessionActive).toBe(true);
  });

  test('an attached session expires without a session-end after the idle TTL', () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    expect(registry.snapshot(T0 + PRESENCE_ATTACHED_IDLE_TTL_MS + 1).sessionActive).toBe(false);
  });

  test('an attached session that keeps waiting for messages does not expire while idle', () => {
    const now = Date.now();
    registry.touch({ source: 'sdk', agentId: 'amp-1', attached: true }, now - PRESENCE_ATTACHED_IDLE_TTL_MS + 1_000);
    registry.touch({ source: 'sdk', agentId: 'amp-2', attached: true }, now - PRESENCE_ATTACHED_IDLE_TTL_MS + 1_000);
    registry.noteSteeringConsumer('amp-1');
    expect(registry.snapshot(now + 60_000).presences.map((p) => p.sessionId)).toEqual(['amp-1']);
  });

  test('the oldest writer is evicted past the cap', () => {
    for (let i = 0; i < MAX_PRESENCES + 3; i += 1) {
      registry.touch({ source: `writer-${i}`, op: true }, T0 + i);
    }
    const { presences } = registry.snapshot(T0 + 100);
    expect(presences).toHaveLength(MAX_PRESENCES);
    expect(presences.some((p) => p.sessionId === 'writer-0')).toBe(false);
    expect(presences.some((p) => p.sessionId === `writer-${MAX_PRESENCES + 2}`)).toBe(true);
  });
});

describe('session lifecycle (pre-session snapshot + receipt)', () => {
  // rail-chrome-v2 phase 5: server.ts snapshots the board when a session
  // ATTACHES and emits the receipt when it ends. The registry's contract is
  // exactly one start per attach and one end per attached session, whichever
  // way it ends.
  let starts: string[];
  let ends: Array<{ sessionId: string; startSnapshotId: string | null }>;

  beforeEach(() => {
    starts = [];
    ends = [];
    registry.setSessionStartListener((presence) => {
      starts.push(presence.sessionId);
      return `snap-${starts.length}`;
    });
    registry.setSessionEndListener((presence, startSnapshotId) =>
      ends.push({ sessionId: presence.sessionId, startSnapshotId }),
    );
  });

  test('an attached session evicted past the presence cap still ends exactly once', () => {
    registry.touch({ source: 'oldest-agent', attached: true }, T0);
    for (let i = 0; i < MAX_PRESENCES; i += 1) {
      registry.touch({ source: `writer-${i}`, op: true }, T0 + 1 + i);
    }
    expect(registry.snapshot(T0 + MAX_PRESENCES + 1).presences.some((p) => p.sessionId === 'oldest-agent')).toBe(false);
    expect(ends).toEqual([{ sessionId: 'oldest-agent', startSnapshotId: 'snap-1' }]);
  });

  test('a real agent attach retires the unused human-started placeholder and inherits its baseline', () => {
    // Start agent session → placeholder chip. A real agent attaching makes the
    // placeholder pure noise: it TURNS INTO the agent's session — no third
    // "Agent session · Idle" chip, no phantom receipt, and the human's Start
    // moment stays the diff baseline via the inherited snapshot.
    registry.touch({ source: 'browser', label: 'Agent session', attached: true }, T0);
    expect(starts).toEqual(['browser']);
    registry.touch({ source: 'copilot', label: 'GitHub Copilot', attached: true }, T0 + 10);
    const attached = registry.snapshot(T0 + 20).presences.filter((presence) => presence.attached);
    expect(attached.map((presence) => presence.sessionId)).toEqual(['copilot']);
    expect(starts).toEqual(['browser']); // no second pre-session snapshot
    expect(ends).toEqual([]); // retirement is silent — nothing "ended"
    registry.touch({ source: 'copilot', attached: false }, T0 + 30);
    expect(ends).toEqual([{ sessionId: 'copilot', startSnapshotId: 'snap-1' }]);
  });

  test('a placeholder that already adopted work is a real session and survives an agent attach', () => {
    registry.touch({ source: 'browser', label: 'Agent session', attached: true }, T0);
    // A transport write while the placeholder is the only session books onto it.
    registry.touch({ source: 'mcp', op: true }, T0 + 5);
    registry.touch({ source: 'copilot', label: 'GitHub Copilot', attached: true }, T0 + 10);
    const attached = registry.snapshot(T0 + 20).presences.filter((presence) => presence.attached);
    expect(attached.map((presence) => presence.sessionId).sort()).toEqual(['browser', 'copilot']);
  });

  test('start fires once per attach and its snapshot id comes back at the explicit end', () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    registry.touch({ source: 'copilot', attached: true, op: true }, T0 + 10); // still attached: no second start
    registry.touch({ source: 'copilot', op: true }, T0 + 20);
    expect(starts).toEqual(['copilot']);
    registry.touch({ source: 'copilot', attached: false }, T0 + 30);
    expect(ends).toEqual([{ sessionId: 'copilot', startSnapshotId: 'snap-1' }]);
    // An explicit detach removes the writer outright — it is not demoted to an external writer.
    expect(registry.snapshot(T0 + 30).presences).toHaveLength(0);
    registry.touch({ source: 'copilot', attached: true }, T0 + 40); // a new session gets a new snapshot
    expect(starts).toEqual(['copilot', 'copilot']);
  });

  test('detach and the idle-TTL sweep end an attached session too; unattached writers never do', () => {
    registry.touch({ source: 'codex', attached: true }, T0);
    registry.detach('codex');
    expect(ends).toEqual([{ sessionId: 'codex', startSnapshotId: 'snap-1' }]);

    registry.touch({ source: 'copilot', attached: true }, T0);
    registry.touch({ source: 'api', op: true }, T0);
    registry.snapshot(T0 + PRESENCE_ATTACHED_IDLE_TTL_MS + 1);
    expect(ends.map((end) => end.sessionId)).toEqual(['codex', 'copilot']);
  });
});

describe('activity feed (External Steering, phase 6)', () => {
  test('every counted write lands as a feed entry, newest first, bounded', () => {
    registry.touch(
      { source: 'mcp', op: true, activity: { op: 'node.add', summary: 'Created markdown “A”', nodeId: 'a' } },
      T0,
    );
    registry.touch(
      { source: 'mcp', op: true, activity: { op: 'node.update', summary: 'Updated “A”', nodeId: 'a' } },
      T0 + 1,
    );
    registry.touch({ source: 'mcp', op: true }, T0 + 2); // counted, but nothing to describe
    const { activity } = registry.snapshot(T0 + 2);
    expect(activity.map((entry) => entry.summary)).toEqual(['Updated “A”', 'Created markdown “A”']);
    expect(activity[0]).toMatchObject({ sessionId: 'mcp', label: 'mcp', op: 'node.update', nodeId: 'a' });
    for (let i = 0; i < MAX_ACTIVITY_ENTRIES + 5; i += 1) {
      registry.touch(
        { source: 'mcp', op: true, activity: { op: 'node.update', summary: `w${i}`, nodeId: null } },
        T0 + 10 + i,
      );
    }
    expect(registry.snapshot(T0 + 100).activity).toHaveLength(MAX_ACTIVITY_ENTRIES);
  });

  test('entries of a shadow writer are re-attributed when it folds into the session', () => {
    registry.touch(
      { source: 'api', op: true, activity: { op: 'node.add', summary: 'Created “pre”', nodeId: 'p' } },
      T0,
    );
    registry.touch({ source: 'copilot', label: 'Copilot', attached: true }, T0 + 1);
    registry.touch(
      { source: 'api', op: true, activity: { op: 'node.update', summary: 'Updated “pre”', nodeId: 'p' } },
      T0 + 2,
    );
    const { activity } = registry.snapshot(T0 + 2);
    expect(activity.map((entry) => [entry.sessionId, entry.label])).toEqual([
      ['copilot', 'Copilot'],
      ['copilot', 'Copilot'],
    ]);
  });

  test('the feed is history: it outlives a writer that fades, and reset clears it', () => {
    registry.touch({ source: 'mcp', op: true, activity: { op: 'node.add', summary: 'Created “A”', nodeId: 'a' } }, T0);
    const later = registry.snapshot(T0 + PRESENCE_ACTIVITY_TTL_MS + 1);
    expect(later.presences).toHaveLength(0);
    expect(later.activity).toHaveLength(1);
    registry.reset();
    expect(registry.snapshot(T0).activity).toHaveLength(0);
  });
});

describe('describeWrite', () => {
  test('names what the op did, reading titles after the op ran', () => {
    canvasState.addNode({
      id: 'n1',
      type: 'markdown',
      position: { x: 0, y: 0 },
      size: { width: 200, height: 100 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: { title: 'Release plan' },
    });
    canvasState.addNode({
      id: 'n2',
      type: 'status',
      position: { x: 300, y: 0 },
      size: { width: 200, height: 100 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: {},
    });
    expect(describeWrite('node.add', { type: 'markdown' }, { id: 'n1' })).toEqual({
      summary: 'Created markdown “Release plan”',
      nodeId: 'n1',
    });
    expect(describeWrite('node.update', { id: 'n2' }, {})).toEqual({ summary: 'Updated “status node”', nodeId: 'n2' });
    expect(describeWrite('edge.add', { from: 'n1', to: 'n2' }, {}).summary).toBe(
      'Connected “Release plan” → “status node”',
    );
    expect(describeWrite('node.remove', { id: 'gone' }, {})).toEqual({ summary: 'Removed a node', nodeId: 'gone' });
    expect(describeWrite('arrange', { layout: 'grid' }, {}).summary).toBe('Arranged the board (grid)');
    expect(describeWrite('ax.approval.request', { title: 'Ship it' }, {}).summary).toBe(
      'Requested approval: “Ship it”',
    );
    expect(describeWrite('something.new', {}, {}).summary).toBe('something new');
  });
});

describe('real context window (host-reported)', () => {
  test('an unattributed report lands on the single attached session only', () => {
    expect(registry.reportContextUsage({ used: 10, total: 100 })).toBe(false); // nobody attached
    registry.touch({ source: 'copilot', attached: true }, T0);
    expect(registry.reportContextUsage({ used: 10, total: 100 })).toBe(true);
    expect(registry.snapshot(T0).presences[0]?.contextUsage).toEqual({ used: 10, total: 100 });
    registry.touch({ source: 'codex', attached: true }, T0);
    expect(registry.reportContextUsage({ used: 20, total: 100 })).toBe(false); // ambiguous
  });

  test('contextUsage is null until a host reports it, then rides the presence', () => {
    registry.touch({ source: 'copilot', attached: true }, T0);
    expect(registry.snapshot(T0).presences[0]?.contextUsage).toBeNull();
    registry.set({ source: 'copilot', contextUsage: { used: 42_800, total: 128_000 } }, 'api');
    expect(registry.snapshot(T0).presences[0]?.contextUsage).toEqual({ used: 42_800, total: 128_000 });
    expect(() => registry.set({ source: 'copilot', contextUsage: { used: -1, total: 0 } }, 'api')).toThrow(
      /Invalid presence/,
    );
  });
});

describe('transport', () => {
  test('every change emits one coalesced agent-presence snapshot frame', async () => {
    registry.touch({ source: 'mcp', op: true });
    registry.touch({ source: 'mcp', op: true });
    registry.touch({ source: 'mcp', op: true });
    await flushEmits();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.event).toBe('agent-presence');
    const payload = frames[0]?.payload as { presences: Array<{ opCount: number }>; sessionActive: boolean };
    expect(payload.presences[0]?.opCount).toBe(3);
    expect(payload.sessionActive).toBe(false);
  });

  test('set() validates: an unknown phase is rejected, a missing focus node is 404', () => {
    expect(() => registry.set({ phase: 'dancing' }, 'api')).toThrow(/Invalid presence/);
    expect(() => registry.set({ focusNodeId: 'nope' }, 'api')).toThrow(/does not exist/);
  });
});
