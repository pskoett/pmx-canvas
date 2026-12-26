import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { act, cleanup, render, waitFor } from '@testing-library/preact';
import { readCanvasCss } from '../../scripts/build-canvas-css.ts';
import { AgentPresenceLayer } from '../../src/client/canvas/AgentPresenceLayer.tsx';
import { TopBar } from '../../src/client/canvas/TopBar.tsx';
import { edges, nodes, viewport } from '../../src/client/state/canvas-store.ts';
import { applyPresenceSnapshot, resetPresence } from '../../src/client/state/presence-store.ts';
import type { CanvasNodeState } from '../../src/client/types.ts';
import type { AgentPresence } from '../../src/shared/agent-presence.ts';
import { workspaceSettings } from '../../src/client/state/workspace-settings.ts';

// rail-chrome-v2 phase 3 (amended 2026-08-24): panels mount on sessionActive;
// the presence layer paints EVERY live writer, external ones dashed.

function presence(overrides: Partial<AgentPresence>): AgentPresence {
  return {
    sessionId: 'copilot',
    source: 'copilot',
    agentId: null,
    label: 'Claude',
    phase: 'idle',
    detail: null,
    focusNodeId: null,
    cursor: null,
    attached: true,
    opCount: 0,
    contextUsage: null,
    lastSeenAt: '2026-08-23T00:00:00.000Z',
    ...overrides,
  };
}

function makeNode(id: string): CanvasNodeState {
  return {
    id,
    type: 'markdown',
    position: { x: 100, y: 50 },
    size: { width: 300, height: 200 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data: { title: id },
  };
}

// TopBar fetches /health on mount; keep happy-dom quiet about relative URLs.
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async () =>
    new Response('{"workspace":"/tmp/board"}', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  workspaceSettings.value = { agentSessions: true, knowledgeLifecycle: false };
  resetPresence();
  nodes.value = new Map([['n1', makeNode('n1')]]);
  viewport.value = { x: 0, y: 0, scale: 1 };
});
afterEach(() => {
  cleanup();
  workspaceSettings.value = null;
});

describe('top-bar agent chip', () => {
  test('is absent on the quiet board and when only unattached writers exist', () => {
    const { container, rerender } = render(<TopBar />);
    expect(container.querySelector('.agent-chip')).toBeNull();
    applyPresenceSnapshot({ presences: [presence({ sessionId: 'mcp', source: 'mcp', attached: false, opCount: 5 })] });
    rerender(<TopBar />);
    expect(container.querySelector('.agent-chip')).toBeNull();
  });

  test('shows the attached session phase and who it is', () => {
    applyPresenceSnapshot({
      presences: [presence({ phase: 'tooling', detail: 'bun test', label: 'Claude · sonnet' })],
    });
    const { container } = render(<TopBar />);
    const chip = container.querySelector('.agent-chip');
    expect(chip?.className).toContain('phase-tooling');
    expect(chip?.querySelector('.agent-chip-label')?.textContent).toBe('Running bun test');
    expect(chip?.querySelector('.agent-chip-who')?.textContent).toBe('Claude · sonnet');
  });

  test('a many-agent board caps per-agent chips and shows the census (user feedback, 0.5.1 cycle)', () => {
    // 16 unshrinkable chips shoved the zoom cluster out of the bar and over
    // the session panel, and the total was invisible. Contract: the most
    // active sessions wear their own chips (never an idle one over a
    // thinking one), the rest fold into one census chip naming the total.
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'a1', source: 'a1', phase: 'idle', label: 'agent-1' }),
        presence({ sessionId: 'a2', source: 'a2', phase: 'idle', label: 'agent-2' }),
        presence({ sessionId: 'a3', source: 'a3', phase: 'thinking', label: 'agent-3' }),
        presence({ sessionId: 'a4', source: 'a4', phase: 'idle', label: 'agent-4' }),
        presence({ sessionId: 'a5', source: 'a5', phase: 'tooling', label: 'agent-5' }),
        presence({ sessionId: 'a6', source: 'a6', phase: 'idle', label: 'agent-6' }),
      ],
    });
    const { container } = render(<TopBar />);
    const chips = [...container.querySelectorAll('.agent-chip')];
    expect(chips).toHaveLength(4); // 3 session chips + the census chip
    const census = container.querySelector('[data-testid="agent-chip-more"]');
    expect(census?.textContent).toBe('+3 · 6 agents');
    // The active sessions hold the visible slots.
    expect(container.querySelector('.agent-chip.phase-thinking')).not.toBeNull();
    expect(container.querySelector('.agent-chip.phase-tooling')).not.toBeNull();
  });

  test('at or under the cap every session keeps its own chip and no census renders', () => {
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'a1', source: 'a1', phase: 'idle', label: 'agent-1' }),
        presence({ sessionId: 'a2', source: 'a2', phase: 'tooling', label: 'agent-2' }),
        presence({ sessionId: 'a3', source: 'a3', phase: 'idle', label: 'agent-3' }),
      ],
    });
    const { container } = render(<TopBar />);
    expect(container.querySelectorAll('.agent-chip')).toHaveLength(3);
    expect(container.querySelector('[data-testid="agent-chip-more"]')).toBeNull();
  });
});

describe('idle cursors leave the board', () => {
  // User feedback (0.5.1 cycle): on a 16-agent board the parked "Idle" pills
  // covered real node content. The contract: an idle presence keeps its
  // MOUNTED cursor element (counts, twin-merge, and follow logic untouched)
  // wearing phase-idle, and the stylesheet is what removes its paint — so a
  // phase change fades it back in without a remount.
  test('an idle presence still mounts its cursor with the phase-idle CSS hook', () => {
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'copilot', phase: 'idle', cursor: { x: 5, y: 5 } }),
        presence({ sessionId: 'claude-code', phase: 'tooling', cursor: { x: 50, y: 50 } }),
      ],
    });
    const { container } = render(<AgentPresenceLayer />);
    const cursors = [...container.querySelectorAll('.agent-cursor')];
    expect(cursors).toHaveLength(2);
    expect(cursors.filter((el) => el.className.includes('phase-idle'))).toHaveLength(1);
  });

  test('the stylesheet hides only parked phase-idle cursors, not explicit moving cursors', () => {
    const css = readCanvasCss();
    const rule = css.match(/\.agent-cursor\.phase-idle:not\(\.has-explicit-cursor\)\s*\{[^}]*\}/);
    expect(rule?.[0]).toContain('opacity: 0');
    expect(rule?.[0]).toContain('visibility: hidden');
    applyPresenceSnapshot({ presences: [presence({ phase: 'idle', cursor: { x: 8, y: 9 } })] });
    const { container } = render(<AgentPresenceLayer />);
    expect(container.querySelector('.agent-cursor.phase-idle.has-explicit-cursor')).not.toBeNull();
  });
});

describe('writer colors', () => {
  // docs/design.md, "Kinds carry no colour": a writer's colour says WHAT it is
  // (agent violet, subagent fuchsia); its name and initial say WHO.
  test('agents share the agent violet and are told apart by name; subagents wear the subagent colour', () => {
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'copilot', label: 'copilot', phase: 'thinking', cursor: { x: 5, y: 5 } }),
        presence({ sessionId: 'claude-code', label: 'claude-code', phase: 'thinking', cursor: { x: 50, y: 50 } }),
        presence({ sessionId: 'run1:impl', parentAgentId: 'copilot', cursor: { x: 90, y: 90 } }),
      ],
    });
    const { container } = render(<AgentPresenceLayer />);
    const cursors = [...container.querySelectorAll('.agent-cursor')] as HTMLElement[];
    const colorOf = (id: string) =>
      cursors.find((el) => el.dataset.sessionId === id)?.style.getPropertyValue('--identity-color');
    expect(colorOf('copilot')).toBe('var(--c-agent)');
    expect(colorOf('claude-code')).toBe('var(--c-agent)');
    expect(colorOf('run1:impl')).toBe('var(--c-subagent)');
    expect(container.textContent).toContain('copilot');
    expect(container.textContent).toContain('claude-code');
  });
});

describe('fleet roll-up', () => {
  test('workers count into their orchestrator chip and wear the is-worker cursor', () => {
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'copilot', phase: 'thinking', focusNodeId: 'n1' }),
        presence({
          sessionId: 'run1:impl',
          source: 'mcp',
          attached: false,
          parentAgentId: 'copilot',
          cursor: { x: 5, y: 5 },
        }),
        presence({
          sessionId: 'run1:test',
          source: 'mcp',
          attached: false,
          parentAgentId: 'copilot',
          cursor: { x: 9, y: 9 },
        }),
      ],
    });
    const chips = render(<TopBar />);
    expect(chips.container.querySelector('.agent-chip-workers')?.textContent).toBe('+2 workers');
    cleanup();
    const { container } = render(<AgentPresenceLayer />);
    expect(container.querySelectorAll('.agent-cursor.is-worker')).toHaveLength(2);
    expect(
      [...container.querySelectorAll('.agent-cursor')].filter((el) => el.className.includes('is-worker')).length,
    ).toBe(2);
  });

  test('an attached worker rolls up only under its orchestrator and gets no duplicate chip', () => {
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'copilot', source: 'copilot', phase: 'thinking' }),
        presence({ sessionId: 'worker', source: 'worker', parentAgentId: 'copilot', phase: 'tooling' }),
      ],
    });
    const { container } = render(<TopBar />);
    expect(container.querySelectorAll('.agent-chip:not(.agent-chip-more)')).toHaveLength(1);
    expect(container.querySelector('.agent-chip-workers')?.textContent).toBe('+1 worker');
  });

  // 0.6.4 report: workers sharing their orchestrator's source (claude-code under
  // claude-code) also showed a worker chip carrying the roll-up.
  const sameSourceWorkers = () =>
    [1, 2, 3].map((n) =>
      presence({
        sessionId: `cc-worker-${n}`,
        source: 'claude-code',
        agentId: `cc-worker-${n}`,
        label: `worker · ${n}`,
        parentAgentId: 'claude-code',
        phase: 'tooling',
      }),
    );

  test('same-source workers roll up only under the orchestrator chip', () => {
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'claude-code', source: 'claude-code', label: 'Claude Code', phase: 'thinking' }),
        ...sameSourceWorkers(),
      ],
    });
    const { container } = render(<TopBar />);
    const chips = container.querySelectorAll('.agent-chip:not(.agent-chip-more)');
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toContain('Claude Code');
    expect(container.querySelectorAll('.agent-chip-workers')).toHaveLength(1);
    expect(container.querySelector('.agent-chip-workers')?.textContent).toBe('+3 workers');
  });

  test('same-source workers whose orchestrator detached stay visible, with no roll-up of each other', () => {
    applyPresenceSnapshot({ presences: sameSourceWorkers() });
    const { container } = render(<TopBar />);
    expect(container.querySelectorAll('.agent-chip:not(.agent-chip-more)')).toHaveLength(3);
    expect(container.querySelectorAll('.agent-chip-workers')).toHaveLength(0);
  });
});

describe('agent presence layer', () => {
  test('an external (unattached) writer paints a dashed is-external cursor on the quiet board', () => {
    // No attached session at all — an agent editing through plain MCP/HTTP is
    // exactly when the human needs to see where it works (user call 2026-08-24).
    applyPresenceSnapshot({
      presences: [presence({ sessionId: 'api', source: 'api', attached: false, cursor: { x: 10, y: 10 } })],
    });
    const { container } = render(<AgentPresenceLayer />);
    const cursor = container.querySelector('.agent-cursor') as HTMLElement;
    expect(cursor).not.toBeNull();
    expect(cursor.className).toContain('is-external');
    expect(cursor.style.transform).toBe('translate(10px, 10px)');
  });

  test('renders every live writer — attached sessions plain, external writers marked', () => {
    viewport.value = { x: 0, y: 0, scale: 0.5 };
    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'copilot', phase: 'thinking', focusNodeId: 'n1' }),
        presence({ sessionId: 'api', source: 'api', attached: false, cursor: { x: 10, y: 10 } }),
      ],
    });
    const { container } = render(<AgentPresenceLayer />);
    const cursors = container.querySelectorAll('.agent-cursor');
    expect(cursors).toHaveLength(2);
    const cursor = [...cursors].find((el) => (el as HTMLElement).dataset.sessionId === 'copilot') as HTMLElement;
    expect(cursor.className).toContain('phase-thinking');
    expect(cursor.className).not.toContain('is-external');
    // Focus node n1 at (100,50) × 300 wide → anchor (372, 66) in world space.
    expect(cursor.style.transform).toBe('translate(372px, 66px)');
    const inner = cursor.querySelector('.agent-cursor-inner') as HTMLElement;
    expect(inner.style.transform).toBe('scale(2)');
    expect(cursor.querySelector('.agent-cursor-label')?.textContent).toBe('Thinking');
    const external = [...cursors].find((el) => (el as HTMLElement).dataset.sessionId === 'api') as HTMLElement;
    expect(external.className).toContain('is-external');
  });

  test('follows a new link whose line is drawn after the cursor renders', async () => {
    // Animations need a real browser; the settled position does not.
    const animations = { getAnimations: () => [], animate: () => ({ cancel() {}, playState: 'finished' }) };
    const { getAnimations, animate } = HTMLElement.prototype;
    Object.assign(HTMLElement.prototype, animations);
    try {
      const { container } = render(
        <div class="canvas-region">
          <svg />
          <AgentPresenceLayer />
        </div>,
      );
      const agent = presence({ phase: 'tooling', detail: 'edge.add', focusNodeId: 'n1' });
      act(() => applyPresenceSnapshot({ presences: [agent] }));
      const cursor = container.querySelector<HTMLElement>('.agent-cursor')!;
      expect(cursor.style.transform).toBe('translate(372px, 66px)');
      act(() => {
        edges.value = new Map([['link', { id: 'link', from: 'n1', to: 'n2', type: 'references' }]]);
        applyPresenceSnapshot({
          presences: [{ ...agent, trail: { id: 'visit', edgeId: 'link', relationTargetId: 'n2', points: [] } }],
        });
      });
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      line.setAttribute('data-edge-id', 'link');
      Object.assign(line, { getTotalLength: () => 240, getPointAtLength: (x: number) => ({ x: 400 + x, y: 150 }) });
      container.querySelector('svg')!.append(line);
      await waitFor(() => expect(cursor.style.transform).toBe('translate(640px, 150px)'));
    } finally {
      cleanup();
      edges.value = new Map();
      Object.assign(HTMLElement.prototype, { getAnimations, animate });
    }
  });

  test('keeps the last position when the focus node disappears', () => {
    applyPresenceSnapshot({ presences: [presence({ focusNodeId: 'n1' })] });
    const { container, rerender } = render(<AgentPresenceLayer />);
    const before = (container.querySelector('.agent-cursor') as HTMLElement).style.transform;
    nodes.value = new Map();
    applyPresenceSnapshot({ presences: [presence({ focusNodeId: 'n1' })] });
    rerender(<AgentPresenceLayer />);
    expect((container.querySelector('.agent-cursor') as HTMLElement).style.transform).toBe(before);
  });
});
