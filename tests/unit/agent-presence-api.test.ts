import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentPresence } from '../../src/server/agent-presence.ts';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { workbenchToken } from '../../src/server/workbench-auth.ts';
import type { AgentPresenceSnapshot } from '../../src/shared/agent-presence.ts';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';

// rail-chrome-v2 phase 2: the presence contract over its real transports —
// HTTP mutations, the AX activity feed, the explicit endpoint, and SSE.

let workspaceRoot = '';
let baseUrl = '';

type PresenceResponse = AgentPresenceSnapshot & { ok: boolean };

async function getPresence(): Promise<PresenceResponse> {
  const response = await fetch(`${baseUrl}/api/canvas/ax/presence`);
  expect(response.ok).toBe(true);
  return (await response.json()) as PresenceResponse;
}

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

/** Resolve with the first `eventName` frame whose payload satisfies `accept`. */
async function readSseEvent(
  eventName: string,
  accept: (payload: Record<string, unknown>) => boolean,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}/api/workbench/events`, { signal: controller.signal });
    if (!response.ok || !response.body) throw new Error('Failed to connect to workbench SSE.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let frameEnd = buffer.indexOf('\n\n');
      while (frameEnd !== -1) {
        const frame = buffer.slice(0, frameEnd);
        buffer = buffer.slice(frameEnd + 2);
        const event = frame.match(/^event: (.+)$/m)?.[1];
        const data = frame.match(/^data: (.+)$/m)?.[1];
        if (event === eventName && data) {
          const payload = JSON.parse(data) as Record<string, unknown>;
          if (accept(payload)) return payload;
        }
        frameEnd = buffer.indexOf('\n\n');
      }
    }
    throw new Error(`SSE event "${eventName}" was not received.`);
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

beforeAll(() => {
  workspaceRoot = createTestWorkspace('pmx-canvas-presence-');
  resetCanvasForTests(workspaceRoot);
  const base = startCanvasServer({ workspaceRoot, port: 0 });
  if (!base) throw new Error('Failed to start canvas server for tests.');
  baseUrl = base;
});

afterAll(() => {
  stopCanvasServer();
  removeTestWorkspace(workspaceRoot);
});

beforeEach(async () => {
  // The clear itself is an agent mutation (no workbench marker) and registers
  // the test harness as a writer — reset presence AFTER it.
  await postJson('/api/canvas/clear', {});
  agentPresence.reset();
});

describe('agent presence over HTTP', () => {
  test('only targeted content reads move the agent without adding writes', async () => {
    const { id } = await (
      await postJson('/api/canvas/node', { type: 'markdown', title: 'Evidence', content: 'Saved' })
    ).json();
    agentPresence.reset();
    const url = `${baseUrl}/api/canvas/node/${id}?agentId=reviewer`;
    expect((await fetch(`${url}&contextDelivery=false`)).ok).toBe(true);
    expect((await fetch(`${baseUrl}/api/canvas/node/${id}`)).ok).toBe(true);
    expect((await getPresence()).presences).toEqual([]);
    expect((await fetch(url)).ok).toBe(true);
    const snapshot = await getPresence();
    expect(snapshot.presences).toMatchObject([
      { sessionId: 'reviewer', focusNodeId: id, detail: 'node.get', opCount: 0 },
    ]);
    expect(snapshot.activity).toEqual([]);
    agentPresence.touch({ source: 'api', agentId: 'reviewer', phase: 'waiting-approval' });
    await fetch(url);
    expect((await getPresence()).presences[0]?.phase).toBe('waiting-approval');
  });

  test('a background fetch cannot borrow the sole attached writer', async () => {
    const { id } = await (await postJson('/api/canvas/node', { type: 'markdown', content: 'Background' })).json();
    agentPresence.reset();
    agentPresence.touch({ source: 'reviewer', attached: true, phase: 'thinking' });
    expect((await fetch(`${baseUrl}/api/canvas/node/${id}`)).ok).toBe(true);
    expect((await getPresence()).presences).toMatchObject([{ phase: 'thinking', focusNodeId: null }]);
  });

  test('starts empty: no writers, no session', async () => {
    const snapshot = await getPresence();
    expect(snapshot.ok).toBe(true);
    expect(snapshot.presences).toEqual([]);
    expect(snapshot.sessionActive).toBe(false);
  });

  test('an agent mutation registers the caller as a tooling writer; a workbench mutation does not', async () => {
    const agentCreate = await postJson('/api/canvas/node', { type: 'markdown', title: 'From agent' });
    expect(agentCreate.ok).toBe(true);
    const afterAgent = await getPresence();
    expect(afterAgent.presences).toHaveLength(1);
    expect(afterAgent.presences[0]).toMatchObject({ sessionId: 'api', source: 'api', opCount: 1, attached: false });
    expect(afterAgent.presences[0]?.phase).toBe('tooling');
    expect(afterAgent.presences[0]?.detail).toBe('node.add');
    expect(afterAgent.sessionActive).toBe(false);

    const humanCreate = await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'From the browser' },
      { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': workbenchToken },
    );
    expect(humanCreate.ok).toBe(true);
    const afterHuman = await getPresence();
    // The human's own edit is not agent presence.
    expect(afterHuman.presences).toHaveLength(1);
    expect(afterHuman.presences[0]?.opCount).toBe(1);
  });

  test('a stale workbench capability refuses writes rather than booking them as agent edits', async () => {
    const stale = { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': 'previous-daemon-capability' };
    const refused = await postJson('/api/canvas/node', { type: 'markdown', title: 'Unsaved human edit' }, stale);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain('Reconnect');
    const state = await (await fetch(`${baseUrl}/api/canvas/state`, { headers: stale })).json();
    expect(state.nodes).toEqual([]);
    expect((await getPresence()).activity).toEqual([]);
    const path = join(workspaceRoot, 'reconnect.md');
    writeFileSync(path, 'Original file.');
    expect((await postJson('/api/file/save', { path, content: 'Refused file edit.' }, stale)).status).toBe(409);
    expect(readFileSync(path, 'utf8')).toBe('Original file.');
    const preview = await postJson('/api/render', { markdown: 'Draft preview.' }, stale);
    expect(preview.status).toBe(200);
    expect((await preview.json()).html).toContain('Draft preview.');

    const html = await (await fetch(`${baseUrl}/workbench`)).text();
    const token = JSON.parse(html.match(/window\.__PMX_WORKBENCH_TOKEN = ("[^"]+")/)?.[1] ?? '""') as string;
    const renewed = { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': token };
    expect((await postJson('/api/file/save', { path, content: 'Reconnected file edit.' }, renewed)).status).toBe(200);
    expect(readFileSync(path, 'utf8')).toBe('Reconnected file edit.');
    const saved = await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'Reconnected human edit' },
      { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': token },
    );
    expect(saved.ok).toBe(true);
    const { id } = await saved.json();
    const node = await (await fetch(`${baseUrl}/api/canvas/node/${id}`)).json();
    expect(node.lastEditedBy.actor).toBe('human');
  });

  test('agent writes feed the activity list with a summary and the writer', async () => {
    const created = await postJson('/api/canvas/node', { type: 'markdown', title: 'Plan', x: 10, y: 10 });
    const { id } = (await created.json()) as { id: string };
    await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'Human note', x: 400, y: 10 },
      { 'x-pmx-workbench': '1' },
    );
    const snapshot = await getPresence();
    expect(snapshot.activity).toHaveLength(1);
    expect(snapshot.activity[0]).toMatchObject({
      sessionId: 'api',
      label: 'api',
      op: 'node.add',
      summary: 'Created markdown “Plan”',
      nodeId: id,
    });
    expect(typeof snapshot.activity[0]?.at).toBe('string');
  });

  test('history entries carry who made them; the top of the shared stack is exposed', async () => {
    await postJson('/api/canvas/node', { type: 'markdown', title: 'Agent made', x: 10, y: 10 });
    let history = (await (await fetch(`${baseUrl}/api/canvas/history`)).json()) as {
      top: { actor: string; description: string } | null;
      entries: Array<{ actor: string }>;
    };
    expect(history.top).toMatchObject({ actor: 'agent', description: expect.stringContaining('Agent made') });
    await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'Human made', x: 400, y: 10 },
      { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': workbenchToken },
    );
    history = (await (await fetch(`${baseUrl}/api/canvas/history`)).json()) as typeof history;
    expect(history.top?.actor).toBe('human');
    expect(history.entries.slice(-2).map((entry) => entry.actor)).toEqual(['agent', 'human']);
  });

  test('reads and filing another board do not count as writer presence', async () => {
    const response = await fetch(`${baseUrl}/api/canvas/state`);
    expect(response.ok).toBe(true);
    const { board } = await (
      await postJson(
        '/api/canvas/boards',
        { name: 'Other' },
        { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': workbenchToken },
      )
    ).json();
    expect((await postJson('/api/canvas/library', { operation: 'list' })).ok).toBe(true);
    expect(
      (await postJson('/api/canvas/library', { operation: 'move-board', boardId: board.id, path: 'Archive' })).ok,
    ).toBe(true);
    expect((await getPresence()).presences).toEqual([]);
  });

  test('camera, fit, and focus-only requests do not create or refresh writer presence', async () => {
    const created = (await (
      await postJson('/api/canvas/node', { type: 'markdown', title: 'Camera target' }, { 'x-pmx-workbench': '1' })
    ).json()) as { id: string };
    await postJson('/api/canvas/ax/presence', { source: 'codex', phase: 'idle', cursor: { x: 10, y: 20 } });
    const before = await getPresence();
    const lastSeenAt = before.presences[0]?.lastSeenAt;
    expect(before.presences[0]?.opCount).toBe(0);

    expect((await postJson('/api/canvas/viewport', { x: 12, y: 34, scale: 0.8 })).ok).toBe(true);
    expect((await postJson('/api/canvas/fit', { nodeIds: [created.id] })).ok).toBe(true);
    expect((await postJson('/api/canvas/focus', { id: created.id, noPan: true })).ok).toBe(true);
    expect((await postJson('/api/canvas/ax/focus', { nodeIds: [created.id], source: 'api' })).ok).toBe(true);

    const after = await getPresence();
    expect(after.presences).toHaveLength(1);
    expect(after.presences[0]).toMatchObject({ sessionId: 'codex', opCount: 0, lastSeenAt });
  });

  test('a labelled camera move never books a writer (0.6.4 report: "claude-code N ops")', async () => {
    const created = (await (
      await postJson('/api/canvas/node', { type: 'markdown', title: 'Camera target' }, { 'x-pmx-workbench': '1' })
    ).json()) as { id: string };
    const labelled = { 'x-pmx-source': 'claude-code' };
    expect((await postJson('/api/canvas/viewport', { x: 12, y: 34, scale: 0.8 }, labelled)).ok).toBe(true);
    expect((await postJson('/api/canvas/viewport', { center: { x: 0, y: 0 } }, labelled)).ok).toBe(true);
    expect((await postJson('/api/canvas/fit', {}, labelled)).ok).toBe(true);
    expect((await postJson('/api/canvas/focus', { id: created.id }, labelled)).ok).toBe(true);
    expect((await getPresence()).presences).toEqual([]);

    // The explicit presence path still publishes a cursor and focus.
    await postJson('/api/canvas/ax/presence', {
      source: 'claude-code',
      cursor: { x: 5, y: 6 },
      focusNodeId: created.id,
    });
    const after = await getPresence();
    expect(after.presences).toHaveLength(1);
    expect(after.presences[0]).toMatchObject({ opCount: 0, cursor: { x: 5, y: 6 }, focusNodeId: created.id });
  });

  test('a custom writer label attaches under itself, so its own writes fold into the session (live-board finding)', async () => {
    // PMX_CANVAS_AGENT_SOURCE=claude-code: the MCP server labels its writes
    // `claude-code` AND attaches under it. Normalizing the attach through the
    // AX source enum dropped it to `api` and split one agent into two cursors.
    const attach = await postJson('/api/canvas/ax/presence', {
      source: 'claude-code',
      attached: true,
      label: 'Claude Code',
    });
    expect(attach.ok).toBe(true);
    const create = await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'From MCP' },
      { 'x-pmx-source': 'claude-code' },
    );
    const { id } = (await create.json()) as { id: string };
    const snapshot = await getPresence();
    expect(snapshot.presences).toHaveLength(1);
    expect(snapshot.presences[0]).toMatchObject({
      sessionId: 'claude-code',
      source: 'claude-code',
      attached: true,
      opCount: 1,
      focusNodeId: id,
    });
    await postJson('/api/canvas/ax/presence', { source: 'claude-code', attached: false });
  });

  test('an adapter identifies itself with x-pmx-source', async () => {
    const response = await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'From copilot' },
      { 'x-pmx-source': 'copilot' },
    );
    expect(response.ok).toBe(true);
    const snapshot = await getPresence();
    expect(snapshot.presences.map((p) => p.sessionId)).toEqual(['copilot']);
  });

  test('session-start / session-end on the activity feed attach and detach', async () => {
    const start = await postJson('/api/canvas/ax/activity', {
      kind: 'session-start',
      title: 'Copilot · release train',
      source: 'copilot',
    });
    expect(start.ok).toBe(true);
    const attached = await getPresence();
    expect(attached.sessionActive).toBe(true);
    expect(attached.presences[0]).toMatchObject({
      sessionId: 'copilot',
      attached: true,
      label: 'Copilot · release train',
    });

    const toolStart = await postJson('/api/canvas/ax/activity', {
      kind: 'tool-start',
      title: 'bun test',
      source: 'copilot',
    });
    expect(toolStart.ok).toBe(true);
    expect((await getPresence()).presences[0]).toMatchObject({ phase: 'tooling', detail: 'bun test' });

    const end = await postJson('/api/canvas/ax/activity', { kind: 'session-end', title: 'done', source: 'copilot' });
    expect(end.ok).toBe(true);
    const detached = await getPresence();
    expect(detached.sessionActive).toBe(false);
    expect(detached.presences).toEqual([]);
  });

  test('the explicit endpoint sets phase, cursor and focus, and validates its input', async () => {
    const node = (await (await postJson('/api/canvas/node', { type: 'markdown', title: 'Target' })).json()) as {
      id: string;
    };
    const set = await postJson('/api/canvas/ax/presence', {
      source: 'codex',
      agentId: 'planner',
      phase: 'thinking',
      focusNodeId: node.id,
      cursor: { x: 120, y: 80 },
      attached: true,
    });
    expect(set.ok).toBe(true);
    const body = (await set.json()) as { presence: Record<string, unknown>; sessionActive: boolean };
    expect(body.presence).toMatchObject({
      sessionId: 'planner',
      source: 'codex',
      phase: 'thinking',
      focusNodeId: node.id,
      cursor: { x: 120, y: 80 },
      attached: true,
    });
    expect(body.sessionActive).toBe(true);

    const badPhase = await postJson('/api/canvas/ax/presence', { phase: 'dancing' });
    expect(badPhase.status).toBe(400);
    const badFocus = await postJson('/api/canvas/ax/presence', { focusNodeId: 'missing-node' });
    expect(badFocus.status).toBe(404);
  });

  test('a pending approval gate turns an attached session into waiting-approval', async () => {
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: true });
    const node = (await (await postJson('/api/canvas/node', { type: 'markdown', title: 'Gate target' })).json()) as {
      id: string;
    };
    const gate = await postJson('/api/canvas/ax/approval', { title: 'Ship?', nodeIds: [node.id], source: 'copilot' });
    expect(gate.ok).toBe(true);
    expect((await getPresence()).presences.find((p) => p.sessionId === 'copilot')?.phase).toBe('waiting-approval');
  });
});

describe('write attribution over HTTP', () => {
  test('transport writes land on the attached session; identified writers stay separate', async () => {
    await postJson('/api/canvas/ax/activity', { kind: 'session-start', title: 'Codex', source: 'codex' });
    // An MCP/HTTP write with no identity → the session's own work.
    const viaApi = await postJson('/api/canvas/node', { type: 'markdown', title: 'By the session' });
    expect(viaApi.ok).toBe(true);
    const viaCli = await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'Also the session' },
      { 'x-pmx-source': 'cli' },
    );
    expect(viaCli.ok).toBe(true);
    const second = (await viaCli.json()) as { id: string };
    let snapshot = await getPresence();
    expect(snapshot.presences.map((p) => p.sessionId)).toEqual(['codex']);
    expect(snapshot.presences[0]).toMatchObject({ attached: true, opCount: 2, phase: 'tooling', detail: 'node.add' });
    // The cursor follows the latest write.
    expect(snapshot.presences[0]?.focusNodeId).toBe(second.id);

    // A sub-agent with its own agentId is a separate writer.
    const subagent = await postJson('/api/canvas/node', { type: 'markdown', title: 'Helper', agentId: 'helper-1' });
    expect(subagent.ok).toBe(true);
    snapshot = await getPresence();
    expect(snapshot.presences.map((p) => p.sessionId).sort()).toEqual(['codex', 'helper-1']);
  });

  test('a canvas batch parks the cursor on the last node it touched', async () => {
    // Ghost-approved multi-node creates arrive as one batch — without a focus
    // derived from the batch result the writer had no cursor through entire
    // rounds of work (invisible Copilot, 2026-08-24).
    await postJson('/api/canvas/ax/activity', { kind: 'session-start', title: 'Batcher', source: 'batcher' });
    const res = await postJson(
      '/api/canvas/batch',
      {
        operations: [
          { op: 'node.add', args: { type: 'markdown', title: 'Batch one' } },
          { op: 'node.add', args: { type: 'markdown', title: 'Batch two' } },
        ],
      },
      { 'x-pmx-source': 'batcher' },
    );
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { results: Array<{ id?: string }> };
    const last = body.results[body.results.length - 1]?.id;
    expect(typeof last).toBe('string');
    const snapshot = await getPresence();
    const batcher = snapshot.presences.find((p) => p.sessionId === 'batcher');
    expect(batcher?.focusNodeId).toBe(last);
  });
});

describe('start-session adoption feedback', () => {
  test('Start records a timeline note naming what was (or was not) adopted', async () => {
    // Loose writer on the board → Start adopts and says so.
    await postJson('/api/canvas/node', { type: 'markdown', title: 'By loose codex' }, { 'x-pmx-source': 'codex' });
    const start = await postJson('/api/canvas/ax/presence', {
      source: 'browser',
      label: 'Agent session',
      attached: true,
      phase: 'idle',
    });
    expect(start.ok).toBe(true);
    const timeline = (await (await fetch(`${baseUrl}/api/canvas/ax/timeline?limit=10`)).json()) as {
      events: Array<{ kind: string; summary: string }>;
    };
    const note = timeline.events.find((event) => event.summary.startsWith('Started agent session'));
    expect(note?.kind).toBe('note');
    expect(note?.summary).toContain('adopted writer "codex"');
  });
});

describe('agent presence over SSE', () => {
  test('attaching a session broadcasts an agent-presence snapshot with sessionActive', async () => {
    const frame = readSseEvent('agent-presence', (payload) => payload.sessionActive === true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const set = await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: true, phase: 'thinking' });
    expect(set.ok).toBe(true);
    const payload = (await frame) as unknown as AgentPresenceSnapshot;
    expect(payload.sessionActive).toBe(true);
    expect(payload.presences[0]).toMatchObject({ sessionId: 'copilot', phase: 'thinking', attached: true });
  });

  test('a session attaches over a non-empty board → pre-session snapshot; ending it → a receipt with counts + that snapshot', async () => {
    // rail-chrome-v2 phase 5, design item 2.
    const beforeCount = ((await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as unknown[]).length;
    await postJson('/api/canvas/node', { type: 'markdown', title: 'Pre-existing', x: 0, y: 0 });
    expect(
      (await postJson('/api/canvas/ax/presence', { source: 'copilot', label: 'Copilot', attached: true })).ok,
    ).toBe(true);
    const snapshots = (await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as Array<{
      id: string;
      name: string;
    }>;
    expect(snapshots).toHaveLength(beforeCount + 1);
    const before = snapshots.find((entry) => entry.name.startsWith('Before session · Copilot · '));
    expect(before).toBeDefined();

    // The session does some work: two items (one done), a gate the human rejects.
    const created = await postJson('/api/canvas/ax/work', { title: 'Done thing', status: 'done' });
    expect(created.ok).toBe(true);
    await postJson('/api/canvas/ax/work', { title: 'Open thing' });
    const gate = (await (await postJson('/api/canvas/ax/approval', { title: 'Risky' })).json()) as {
      approvalGate: { id: string };
    };
    await postJson(
      `/api/canvas/ax/approval/${gate.approvalGate.id}/resolve`,
      { decision: 'rejected' },
      { 'x-pmx-workbench': '1' },
    );
    await postJson('/api/canvas/node', { type: 'markdown', title: 'Added by the session', x: 400, y: 0 });

    const receipt = readSseEvent('agent-session-ended', () => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: false })).ok).toBe(true);
    const payload = await receipt;
    expect(payload).toMatchObject({
      label: 'Copilot',
      endedBy: 'agent',
      counts: { items: 2, done: 1, cancelled: 0, rejected: 1, held: 0 },
      snapshot: { id: before?.id, name: before?.name },
    });
    expect(typeof payload.endedAt).toBe('string');

    // The receipt's View diff: the snapshot predates the session's node.
    const diff = (await (await fetch(`${baseUrl}/api/canvas/snapshots/${before?.id}/diff`)).json()) as {
      diff: { addedNodes: unknown[]; removedNodes: unknown[] };
    };
    expect(diff.diff.addedNodes).toHaveLength(1);
    expect(diff.diff.removedNodes).toHaveLength(0);
  });

  test('a human-started session takes the name of the agent that fills it — receipt and snapshot included', async () => {
    await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'Pre-existing', x: 0, y: 0 },
      { 'x-pmx-workbench': '1' },
    );
    // *Start agent session* in the browser …
    expect(
      (await postJson('/api/canvas/ax/presence', { source: 'browser', label: 'Agent session', attached: true })).ok,
    ).toBe(true);
    // … then an agent identified by a host label writes through HTTP.
    expect(
      (
        await postJson(
          '/api/canvas/node',
          { type: 'markdown', title: 'By the agent', x: 400, y: 0 },
          { 'x-pmx-source': 'claude-code' },
        )
      ).ok,
    ).toBe(true);
    const presence = (await (await fetch(`${baseUrl}/api/canvas/ax/presence`)).json()) as AgentPresenceSnapshot;
    expect(presence.presences.map((p) => [p.sessionId, p.label, p.attached])).toEqual([
      ['browser', 'claude-code', true],
    ]);

    const receipt = readSseEvent('agent-session-ended', () => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await postJson('/api/canvas/ax/presence', { source: 'browser', attached: false });
    const payload = await receipt;
    expect(payload.label).toBe('claude-code');
    const snapshot = payload.snapshot as { id: string; name: string };
    expect(snapshot.name.startsWith('Before session · claude-code · ')).toBe(true);
    const listed = (await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as Array<{
      id: string;
      name: string;
    }>;
    expect(listed.find((entry) => entry.id === snapshot.id)?.name).toBe(snapshot.name);
  });

  test('the receipt says what the session did with context: read, pinned, created, changed since read', async () => {
    const html = await (await fetch(`${baseUrl}/workbench`)).text();
    const token = JSON.parse(html.match(/window\.__PMX_WORKBENCH_TOKEN = ("[^"]+")/)?.[1] ?? '""') as string;
    const human = { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': token };
    const agent = { 'x-pmx-source': 'copilot' };
    const brief = (await (
      await postJson('/api/canvas/node', { type: 'markdown', title: 'Brief', content: 'v1', x: 0, y: 0 }, human)
    ).json()) as { id: string };
    const chart = (await (
      await postJson('/api/canvas/node', { type: 'markdown', title: 'Chart', content: 'x', x: 400, y: 0 }, human)
    ).json()) as { id: string };
    const { activeBoardId: boardId } = (await (await fetch(`${baseUrl}/api/canvas/boards`)).json()) as {
      activeBoardId: string;
    };
    await postJson('/api/canvas/context-pins', { nodeIds: [brief.id] }, human);

    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fetch(`${baseUrl}/api/canvas/ax/context`, { headers: agent });
    await postJson(
      '/api/canvas/context-pins',
      { nodeIds: [chart.id], mode: 'add', reason: 'the finding rests on it' },
      agent,
    );
    await postJson('/api/canvas/node', { type: 'markdown', title: 'Agent finding', x: 800, y: 0 }, agent);
    // The person edits the pinned brief after the agent read it.
    await fetch(`${baseUrl}/api/canvas/node/${brief.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...human },
      body: JSON.stringify({ content: 'v2' }),
    });

    const receipt = readSseEvent('agent-session-ended', () => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: false });
    const payload = (await receipt) as {
      unchanged: boolean;
      snapshot: { boardId: string };
      context: Record<string, Array<{ id: string; boardId: string; title: string; reason?: string }>>;
    };
    expect(payload.unchanged).toBe(false);
    expect(payload.snapshot.boardId).toBe(boardId);
    expect(payload.context.read.map((node) => node.title)).toContain('Brief');
    expect(payload.context.pinned).toEqual([
      { id: chart.id, boardId, title: 'Chart', reason: 'the finding rests on it' },
    ]);
    expect(payload.context.created.map((node) => node.title)).toEqual(['Agent finding']);
    expect(payload.context.changedSinceRead.map((node) => node.title)).toEqual(['Brief']);
  });

  test('the receipt says what each edit did and keeps the text from before it; presence counts the session live', async () => {
    const html = await (await fetch(`${baseUrl}/workbench`)).text();
    const token = JSON.parse(html.match(/window\.__PMX_WORKBENCH_TOKEN = ("[^"]+")/)?.[1] ?? '""') as string;
    const human = { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': token };
    const agent = { 'x-pmx-source': 'copilot' };
    const card = (await (
      await postJson('/api/canvas/node', { type: 'markdown', title: 'SMB', content: 'One.\n\nTwo.', x: 0, y: 0 }, human)
    ).json()) as { id: string };
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: true });
    await fetch(`${baseUrl}/api/canvas/node/${card.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...agent },
      body: JSON.stringify({ content: 'One.\n\nTwo, revised.' }),
    });
    const live = (await (await fetch(`${baseUrl}/api/canvas/ax/presence`)).json()) as {
      presences: Array<{ attached: boolean; session?: { edited: string[] } }>;
    };
    expect(live.presences.find((presence) => presence.attached)?.session?.edited).toEqual([card.id]);

    const receipt = readSseEvent('agent-session-ended', () => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: false });
    const payload = (await receipt) as {
      startedAt: string | null;
      context: { edited: Array<{ id: string; change?: string; before?: string }> };
    };
    expect(typeof payload.startedAt).toBe('string');
    expect(payload.context.edited).toEqual([
      expect.objectContaining({ id: card.id, change: 'rewrote the second paragraph', before: 'One.\n\nTwo.' }),
    ]);
  });

  test("the browser's End button stamps the receipt endedBy human", async () => {
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: true });
    const receipt = readSseEvent('agent-session-ended', () => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await postJson(
      '/api/canvas/ax/presence',
      { source: 'copilot', attached: false, endedBy: 'human' },
      { 'x-pmx-workbench': '1' },
    );
    expect((await receipt).endedBy).toBe('human');
  });

  test('a pin-only session keeps its pre-session snapshot for restore', async () => {
    const card = await (await postJson('/api/canvas/node', { type: 'markdown', title: 'Decision' })).json();
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: true });
    const pin = await postJson('/api/canvas/context-pins', { nodeIds: [card.id], reason: 'Approved' });
    expect(pin.ok).toBe(true);
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: false });
    const snapshots = await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json();
    expect(snapshots.some((entry: { name: string }) => entry.name.startsWith('Before session · copilot'))).toBe(true);
  });

  test('a session that changed nothing leaves NO snapshot and the receipt says unchanged', async () => {
    await postJson(
      '/api/canvas/node',
      { type: 'markdown', title: 'Untouched', x: 0, y: 0 },
      { 'x-pmx-workbench': '1' },
    );
    const before = ((await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as unknown[]).length;
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: true });
    expect(((await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as unknown[]).length).toBe(
      before + 1,
    );
    const receipt = readSseEvent('agent-session-ended', () => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await postJson('/api/canvas/ax/presence', { source: 'copilot', attached: false });
    const payload = await receipt;
    expect(payload.snapshot).toBeNull();
    expect(payload.unchanged).toBe(true);
    // The identical pre-session snapshot is gone from history.
    expect(((await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as unknown[]).length).toBe(before);
  });

  test('a session attaching over an empty board takes no snapshot and the receipt says so', async () => {
    const beforeCount = ((await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as unknown[]).length;
    await postJson('/api/canvas/ax/presence', { source: 'codex', attached: true });
    expect(((await (await fetch(`${baseUrl}/api/canvas/snapshots?all=true`)).json()) as unknown[]).length).toBe(
      beforeCount,
    );
    const receipt = readSseEvent('agent-session-ended', () => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await postJson('/api/canvas/ax/presence', { source: 'codex', attached: false });
    const payload = await receipt;
    expect(payload.snapshot).toBeNull();
    expect(payload.unchanged).toBe(true);
    expect(payload.parentAgentId).toBeNull();
  });

  test('an agent mutation broadcasts the writer without a session', async () => {
    const frame = readSseEvent(
      'agent-presence',
      (payload) => Array.isArray(payload.presences) && (payload.presences as unknown[]).length > 0,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const create = await postJson('/api/canvas/node', { type: 'markdown', title: 'External write' });
    expect(create.ok).toBe(true);
    const payload = (await frame) as unknown as AgentPresenceSnapshot;
    expect(payload.sessionActive).toBe(false);
    expect(payload.presences[0]).toMatchObject({ sessionId: 'api', opCount: 1, phase: 'tooling' });
  });
});
