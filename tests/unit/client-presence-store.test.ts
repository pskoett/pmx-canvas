import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  activeSession,
  agentPresences,
  applyPresenceSnapshot,
  externalWriterPresences,
  resetPresence,
  sessionActive,
  steerableAgents,
} from '../../src/client/state/presence-store.ts';
import type { AgentPresence } from '../../src/shared/agent-presence.ts';
import { humanName } from '../../src/client/state/human-store.ts';
import { workspaceSettings } from '../../src/client/state/workspace-settings.ts';

function presence(overrides: Partial<AgentPresence>): AgentPresence {
  return {
    sessionId: 'api',
    source: 'api',
    agentId: null,
    label: 'api',
    phase: 'idle',
    detail: null,
    focusNodeId: null,
    cursor: null,
    attached: false,
    opCount: 0,
    contextUsage: null,
    lastSeenAt: '2026-08-23T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  resetPresence();
  workspaceSettings.value = null;
});
afterEach(() => (workspaceSettings.value = null));

describe('presence store', () => {
  test('the steering roster merges sessions of one host and keeps agents that have their own name', () => {
    const agent = (sessionId: string, overrides: Partial<AgentPresence> = {}) =>
      presence({ sessionId, agentId: sessionId, label: sessionId, source: 'mcp', attached: true, ...overrides });
    applyPresenceSnapshot({
      presences: [
        agent('claude-code', { agentId: null, source: 'claude-code' }),
        agent('claude-3fa9c1', { source: 'sdk', label: 'Claude Code · guest-x1y2' }),
        agent('9b2f6c1e-77aa-4c0e-9d1b-0f3e5a6b7c8d', { source: 'claude-code' }),
        agent('amp:T-019d01b5', { source: 'mcp' }),
        agent('impl-auth', { source: 'claude-code' }),
        agent('amp-0000a1', { label: 'Builder', parentAgentId: 'claude-code' }),
        agent('browser', { agentId: null, source: 'browser', label: 'codex' }),
      ],
    });
    expect(steerableAgents.value.map((a) => a.label)).toEqual(['Claude Code', 'Amp', 'impl-auth', 'Builder', 'Codex']);
    // An adopted session's consumer key is the writer's own label, never "browser" or the shown name.
    expect(steerableAgents.value.at(-1)?.target).toBe('codex');
  });

  test('agents that different people started on one canvas stay separate', () => {
    const before = humanName.value;
    const launch = (sessionId: string, starter: string) =>
      presence({ sessionId, agentId: sessionId, source: 'sdk', label: `Amp · ${starter}`, attached: true });
    applyPresenceSnapshot({
      presences: [
        launch('amp-0000a1', 'River'),
        launch('amp-0000b2', 'Morgan'),
        launch('amp-0000c3', 'guest-x1y2'),
        launch('amp-0000d4', 'River'),
      ],
    });
    const roster = () => steerableAgents.value.map((a) => [a.label, a.target]);
    try {
      humanName.value = 'River';
      expect(roster()).toEqual([
        ['Amp', 'amp-0000d4'],
        ['Amp · Morgan', 'amp-0000b2'],
      ]);
      humanName.value = 'Morgan';
      expect(roster()).toEqual([
        ['Amp · River', 'amp-0000d4'],
        ['Amp', 'amp-0000c3'],
      ]);
    } finally {
      humanName.value = before;
    }
  });

  test('a steer prefers an inbox that is read over a newer session that never claims', () => {
    const session = (sessionId: string, overrides: Partial<AgentPresence>) =>
      presence({ sessionId, agentId: sessionId, source: 'sdk', onBoard: true, ...overrides });
    applyPresenceSnapshot({
      presences: [
        session('amp-0000a1', { attached: true, lastClaimAt: new Date().toISOString() }),
        session('amp-0000b2', { attached: true }),
        session('amp-0000c3', { attached: false, steerable: false }),
      ],
    });
    expect(steerableAgents.value).toMatchObject([{ value: 'Amp', target: 'amp-0000a1', steerable: true }]);
  });

  test('attachments remain writers with beta off and use session chrome only after opt-in', () => {
    applyPresenceSnapshot({ presences: [presence({ sessionId: 'mcp', source: 'mcp', opCount: 3 })] });
    expect(sessionActive.value).toBe(false);
    expect(externalWriterPresences.value.map((p) => p.sessionId)).toEqual(['mcp']);
    expect(activeSession.value).toBeNull();

    applyPresenceSnapshot({
      presences: [
        presence({ sessionId: 'mcp', source: 'mcp' }),
        presence({ sessionId: 'copilot', source: 'copilot', attached: true, phase: 'thinking' }),
      ],
    });
    expect(sessionActive.value).toBe(true);
    expect(activeSession.value?.sessionId).toBe('copilot');
    expect(externalWriterPresences.value.map((p) => p.sessionId)).toEqual(['mcp', 'copilot']);
    workspaceSettings.value = { agentSessions: true, knowledgeLifecycle: false };
    // Only the opted-in session UI takes the attached writer out of the ordinary roster.
    expect(externalWriterPresences.value.map((p) => p.sessionId)).toEqual(['mcp']);
  });

  test('a snapshot with no presences clears everything (the server broadcasts expiry)', () => {
    applyPresenceSnapshot({ presences: [presence({ attached: true })] });
    expect(sessionActive.value).toBe(true);
    applyPresenceSnapshot({ presences: [] });
    expect(sessionActive.value).toBe(false);
    expect(agentPresences.value).toEqual([]);
  });

  test('a partial or malformed frame never corrupts the store', () => {
    applyPresenceSnapshot({ presences: [presence({ attached: true })] });
    applyPresenceSnapshot({ presences: 'x' as unknown as [] });
    applyPresenceSnapshot(null);
    applyPresenceSnapshot(undefined);
    expect(sessionActive.value).toBe(true);
  });
});
