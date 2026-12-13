import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { HumanPresenceRegistry, humanPresence } from '../../src/server/human-presence.ts';
import { canvasState } from '../../src/server/canvas-state.ts';
import { createCanvas } from '../../src/server/index.ts';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { HUMAN_GRAB_TTL_MS, HUMAN_PRESENCE_TTL_MS } from '../../src/shared/human-presence.ts';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';

// rail-chrome-v2 phase 8: human collaborator presence and the user-wins edit lock.

const T0 = 1_700_000_000_000;

describe('HumanPresenceRegistry', () => {
  let registry: HumanPresenceRegistry;
  let frames: string[];
  beforeEach(() => {
    registry = new HumanPresenceRegistry();
    frames = [];
    registry.setEmitter((event) => frames.push(event));
  });

  test('tabs report themselves; they fade after the TTL; an explicit leave drops them now', () => {
    registry.set({ clientId: 'tab-a', name: 'mia', cursor: { x: 10, y: 20 } }, T0);
    registry.set({ clientId: 'tab-b' }, T0);
    expect(registry.snapshot(T0).humans.map((h) => `${h.clientId}:${h.name}`)).toEqual(['tab-a:mia', 'tab-b:Human']);
    expect(registry.snapshot(T0 + HUMAN_PRESENCE_TTL_MS + 1).humans).toHaveLength(0);
    registry.set({ clientId: 'tab-c' }, T0);
    registry.set({ clientId: 'tab-c', left: true }, T0 + 1);
    expect(registry.snapshot(T0 + 1).humans).toHaveLength(0);
    expect(() => registry.set({ clientId: '' }, T0)).toThrow(/Invalid human presence/);
  });

  test('a grab locks the node for agents until released or stale', () => {
    registry.set({ clientId: 'tab-a', name: 'mia', grabbingNodeId: 'n1' }, T0);
    expect([...registry.lockedNodes(T0)]).toEqual([['n1', 'mia']]);
    expect(registry.lockedNodes(T0 + HUMAN_GRAB_TTL_MS + 1).size).toBe(0);
    registry.set({ clientId: 'tab-a', grabbingNodeId: 'n1' }, T0 + 5000); // renewed by the heartbeat
    expect(registry.lockedNodes(T0 + 5000 + HUMAN_GRAB_TTL_MS - 1).size).toBe(1);
    registry.set({ clientId: 'tab-a', grabbingNodeId: null }, T0 + 6000);
    expect(registry.lockedNodes(T0 + 6000).size).toBe(0);
  });
});

describe('human presence over HTTP', () => {
  let workspaceRoot = '';
  let baseUrl = '';
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  beforeAll(() => {
    workspaceRoot = createTestWorkspace('pmx-human-');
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
    humanPresence.reset();
    await post('/api/canvas/clear', {}, { 'x-pmx-workbench': '1' });
  });

  test('a deleted portal destination cannot strand the next presence broadcast', async () => {
    const destination = canvasState.createBoard('Temporary visit')!;
    const registry = new HumanPresenceRegistry();
    const frames: string[] = [];
    registry.setEmitter((event) => frames.push(event));
    try {
      canvasState.withBoard(destination.id, () => registry.set({ clientId: 'visitor' }));
      expect(canvasState.deleteBoard(destination.id)).toBe(true);
      registry.set({ clientId: 'other' });
      await Bun.sleep(50);
      expect(frames).toContain('human-presence');
    } finally {
      registry.reset();
    }
  });

  test('lifecycle HTTP and SDK contracts preserve edit locks, scope and attribution', async () => {
    const node = (await (await post('/api/canvas/node', { type: 'markdown', title: 'Evidence' })).json()) as {
      id: string;
    };
    const id = node.id;
    const sdk = createCanvas();
    const lifecycleOverride = {
      decayType: 'reality' as const,
      rate: 'fast' as const,
      triggers: [],
      revalidationMethod: 'check source',
    };
    await fetch(`${baseUrl}/api/canvas/node/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Unresolved [[Later]]' }),
    });
    canvasState.createBoard('Later');
    const beforeMetadata = canvasState.getNode(id);
    const generic = await fetch(`${baseUrl}/api/canvas/node/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { lifecycleOverride } }),
    });
    expect(generic.status).toBe(400);
    expect((await generic.json()).error).toContain('lifecycle');
    expect(() => sdk.updateNode(id, { data: { lifecycleOverride } })).toThrow('lifecycle');
    expect(canvasState.getNode(id)).toEqual(beforeMetadata);
    const read = () => fetch(`${baseUrl}/api/canvas/node/${id}/lifecycle`).then((r) => r.json());
    await sdk.lifecycle({ action: 'set', id, lifecycleOverride });
    expect(await read()).toMatchObject({ lifecycle: lifecycleOverride, lifecycleSource: 'card', lastValidation: null });
    await post('/api/canvas/human-presence', { clientId: 'lifecycle-lock', grabbingNodeId: id });
    for (const [path, body] of [
      [`node/${id}/lifecycle`, { lifecycleOverride: null }],
      [`node/${id}/review`, { outcome: 'retain', evidence: 'source', applied: true }],
      [`node/${id}/lifecycle/restore`, { evidence: '' }],
    ] as const)
      expect((await post(`/api/canvas/${path}`, body)).status).toBe(409);
    await expect(sdk.lifecycle({ action: 'set', id, lifecycleOverride: null })).rejects.toThrow('being edited');
    await post('/api/canvas/human-presence', { clientId: 'lifecycle-lock', left: true });
    const other = (await (await post('/api/canvas/node', { type: 'markdown', title: 'Fence anchor' })).json()) as {
      id: string;
    };
    const boardId = canvasState.activeBoardId!;
    await sdk.knowledge({ action: 'category-set', category: { ...lifecycleOverride, id: 'a', name: 'A', glyph: 'A' } });
    await sdk.knowledge({
      action: 'category-set',
      category: { ...lifecycleOverride, id: 'unused', name: 'Unused', glyph: 'U' },
    });
    expect(await sdk.knowledge({ action: 'category-remove', id: 'unused' })).toEqual({ ok: true, id: 'unused' });
    await sdk.knowledge({ action: 'folder-set', path: 'A', categoryId: 'a', lifecycleOverride: null });
    await expect(sdk.knowledge({ action: 'category-remove', id: 'a' })).rejects.toThrow('assigned to folders: A');
    await sdk.updateBoard(boardId, { folder: 'A' });
    expect(await read()).toMatchObject({ category: { id: 'a' }, categorySourceFolder: 'A' });
    canvasState.setPolicy({ scope: { nodeIds: [other.id] } });
    expect(
      (await post(`/api/canvas/node/${id}/review`, { outcome: 'retain', evidence: 'source', applied: true })).status,
    ).toBe(403);
    await expect(
      sdk.knowledge({ action: 'category-set', category: { ...lifecycleOverride, id: 'a', name: 'A', glyph: 'A' } }),
    ).rejects.toThrow('Outside the agent scope');
    await expect(sdk.knowledge({ action: 'category-remove', id: 'a' })).rejects.toThrow('Outside the agent scope');
    await expect(
      sdk.knowledge({ action: 'relation-preset-set', preset: { id: 'fenced', name: 'Fenced', vocabulary: [] } }),
    ).rejects.toThrow('Outside the agent scope');
    await expect(sdk.knowledge({ action: 'relation-preset-remove', id: 'Research' })).rejects.toThrow(
      'Outside the agent scope',
    );
    expect(
      (await post('/api/canvas/knowledge/folder', { path: 'A', categoryId: null, lifecycleOverride: null })).status,
    ).toBe(403);
    await expect(sdk.updateBoard(boardId, { folder: 'B' })).rejects.toThrow('Outside the agent scope');
    const patchFolder = (headers: Record<string, string>) =>
      fetch(`${baseUrl}/api/canvas/boards/${boardId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ folder: '' }),
      });
    expect((await patchFolder({})).status).toBe(403);
    expect(canvasState.getActiveBoard()?.folder).toBe('A');
    expect(await read()).toMatchObject({ category: { id: 'a' } });
    expect((await patchFolder({ 'x-pmx-workbench': '1' })).status).toBe(200);
    expect(await read()).toMatchObject({ category: null });
    canvasState.setPolicy({ scope: null });
    const response = await post(
      `/api/canvas/node/${id}/review`,
      {
        outcome: 'retain',
        evidence: 'source',
        applied: true,
        expectedContentRevision: canvasState.getNode(id)!.contentRevision,
      },
      { 'x-pmx-source': 'transport-test' },
    );
    expect(response.status).toBe(200);
    expect(await read()).toMatchObject({ lastValidation: { who: { actor: 'agent', source: 'transport-test' } } });
    expect(await sdk.lifecycle({ action: 'get', id })).toEqual(await read());
  });

  test.each([
    false,
    true,
  ])('cross-board edge ownership ignores a coincident local target (grabbed=%s)', async (grabbed) => {
    const remoteBoard = (await (await post('/api/canvas/boards', { name: 'Remote' })).json()) as {
      board: { id: string };
    };
    await post('/api/canvas/boards/open', { id: remoteBoard.board.id }, { 'x-pmx-workbench': '1' });
    const remote = (await (await post('/api/canvas/node', { type: 'markdown', title: 'Remote evidence' })).json()) as {
      id: string;
    };
    const template = canvasState.getNode(remote.id)!;
    const localBoard = (await (await post('/api/canvas/boards', { name: 'Local' })).json()) as {
      board: { id: string };
    };
    await post('/api/canvas/boards/open', { id: localBoard.board.id }, { 'x-pmx-workbench': '1' });
    // Persisted board copies can legitimately share card IDs.
    canvasState.addNode({ ...template, data: { title: 'Coincident local card' } });
    const source = (await (await post('/api/canvas/node', { type: 'markdown', title: 'Local source' })).json()) as {
      id: string;
    };
    if (grabbed) await post('/api/canvas/human-presence', { clientId: 'tab-a', grabbingNodeId: remote.id });
    const edge = { from: source.id, to: remote.id, toBoardId: remoteBoard.board.id, type: 'references' };
    const response = await post('/api/canvas/edge', edge);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(edge);
    const presence = (await (await fetch(`${baseUrl}/api/canvas/ax/presence`)).json()) as {
      activity: Array<{ op: string; summary: string; nodeId: string | null }>;
    };
    expect(presence.activity.find((entry) => entry.op === 'edge.add')).toMatchObject({
      summary: 'Connected “Local source” → “Remote evidence”',
      nodeId: source.id,
    });
    if (grabbed) {
      expect((await post('/api/canvas/edge', { ...edge, toBoardId: localBoard.board.id })).status).toBe(409);
      await post('/api/canvas/human-presence', { clientId: 'tab-a', grabbingNodeId: source.id });
      expect((await post('/api/canvas/edge', edge)).status).toBe(409);
    }
    expect(canvasState.activeBoardId).toBe(localBoard.board.id);
  });

  test('dissolving or re-grouping around a held node is refused too — the member changes hands', async () => {
    const mk = async (title: string, x: number) =>
      (
        (await (
          await post(
            '/api/canvas/node',
            { type: 'markdown', title, x, y: 10, width: 200, height: 100 },
            { 'x-pmx-workbench': '1' },
          )
        ).json()) as { id: string }
      ).id;
    const held = await mk('Held', 10);
    const other = await mk('Other', 400);
    const group = (
      (await (
        await post('/api/canvas/group', { title: 'G', childIds: [held] }, { 'x-pmx-workbench': '1' })
      ).json()) as {
        id: string;
      }
    ).id;
    await post(
      '/api/canvas/human-presence',
      { clientId: 'tab-a', name: 'mia', grabbingNodeId: held },
      { 'x-pmx-workbench': '1' },
    );

    // Agent ungroup / remove of the group the held node belongs to → 409, frame intact.
    for (const path of ['/api/canvas/group/ungroup', `/api/canvas/node/${group}`]) {
      const response = await fetch(`${baseUrl}${path}`, {
        method: path.endsWith('ungroup') ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: path.endsWith('ungroup') ? JSON.stringify({ groupId: group }) : undefined,
      });
      expect(response.status).toBe(409);
    }
    expect((await fetch(`${baseUrl}/api/canvas/node/${group}`)).status).toBe(200);
    // Pulling the held node into another group → 409; an unrelated membership change is fine.
    const other2 = (
      (await (await post('/api/canvas/group', { title: 'G2', childIds: [] }, { 'x-pmx-workbench': '1' })).json()) as {
        id: string;
      }
    ).id;
    expect((await post('/api/canvas/group/add', { groupId: other2, childIds: [held] })).status).toBe(409);
    expect((await post('/api/canvas/group/add', { groupId: other2, childIds: [other] })).ok).toBe(true);
    // Reparenting the held node via node.update (PATCH the group's children) is
    // the same member write and must be refused too — the fence already counts
    // it, and the edit-lock used to miss this path.
    const reparent = await fetch(`${baseUrl}/api/canvas/node/${other2}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ children: [held] }),
    });
    expect(reparent.status).toBe(409);
    // The human's own ungroup is never blocked.
    expect((await post('/api/canvas/group/ungroup', { groupId: group }, { 'x-pmx-workbench': '1' })).ok).toBe(true);
  });

  test('an agent write to a node a human is holding is refused with 409; the human and other nodes are fine', async () => {
    const held = (await (
      await post('/api/canvas/node', { type: 'markdown', title: 'Held', x: 10, y: 10 }, { 'x-pmx-workbench': '1' })
    ).json()) as { id: string };
    const free = (await (
      await post('/api/canvas/node', { type: 'markdown', title: 'Free', x: 500, y: 10 }, { 'x-pmx-workbench': '1' })
    ).json()) as { id: string };
    expect(
      (
        await post(
          '/api/canvas/human-presence',
          { clientId: 'tab-a', name: 'mia', grabbingNodeId: held.id },
          { 'x-pmx-workbench': '1' },
        )
      ).ok,
    ).toBe(true);

    const blocked = await fetch(`${baseUrl}/api/canvas/node/${held.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Agent edit' }),
    });
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: string }).error).toMatch(/being edited by mia/);

    const other = await fetch(`${baseUrl}/api/canvas/node/${free.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Agent edit' }),
    });
    expect(other.ok).toBe(true);
    const human = await fetch(`${baseUrl}/api/canvas/node/${held.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-pmx-workbench': '1' },
      body: JSON.stringify({ title: 'Human edit' }),
    });
    expect(human.ok).toBe(true);

    // Release → the agent may write again. Heartbeats never count as agent activity.
    await post('/api/canvas/human-presence', { clientId: 'tab-a', grabbingNodeId: null }, { 'x-pmx-workbench': '1' });
    const freed = await fetch(`${baseUrl}/api/canvas/node/${held.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Agent edit later' }),
    });
    expect(freed.ok).toBe(true);
    const snapshot = (await (await fetch(`${baseUrl}/api/canvas/human-presence`)).json()) as {
      humans: Array<{ clientId: string; name: string }>;
    };
    expect(snapshot.humans).toEqual([expect.objectContaining({ clientId: 'tab-a', name: 'mia' })]);
    const presence = (await (await fetch(`${baseUrl}/api/canvas/ax/presence`)).json()) as {
      presences: Array<{ sessionId: string }>;
    };
    expect(presence.presences.map((p) => p.sessionId)).not.toContain('browser');
  });

  test('group drag respects a held child; the human drag keeps explicit child geometry', async () => {
    const child = (await (
      await post('/api/canvas/node', { type: 'markdown', title: 'Child', x: 100, y: 100 }, { 'x-pmx-workbench': '1' })
    ).json()) as { id: string };
    const group = (await (
      await post('/api/canvas/group', { title: 'G', childIds: [child.id] }, { 'x-pmx-workbench': '1' })
    ).json()) as { id: string };
    const groupBefore = (await (await fetch(`${baseUrl}/api/canvas/node/${group.id}`)).json()) as {
      position: { x: number; y: number };
    };
    await post(
      '/api/canvas/human-presence',
      { clientId: 'tab-a', name: 'mia', grabbingNodeId: child.id },
      { 'x-pmx-workbench': '1' },
    );
    const groupPosition = { x: groupBefore.position.x + 50, y: groupBefore.position.y + 30 };
    const childPosition = { x: 180, y: 170 };
    const body = {
      updates: [
        { id: group.id, position: groupPosition },
        { id: child.id, position: childPosition },
      ],
    };

    expect((await post('/api/canvas/update', { updates: [{ id: group.id, position: groupPosition }] })).status).toBe(
      409,
    );
    expect((await post('/api/canvas/update', body, { 'x-pmx-workbench': '1' })).ok).toBe(true);
    const childAfter = (await (await fetch(`${baseUrl}/api/canvas/node/${child.id}`)).json()) as {
      position: { x: number; y: number };
    };
    expect(childAfter.position).toEqual(childPosition);
  });
});
