import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { resetAttentionBridge, syncAttentionFromSse } from '../../src/client/state/attention-bridge.ts';
import {
  attentionPulseNodeIds,
  attentionHistory,
  attentionHistoryOpen,
  attentionHistoryUnread,
  attentionToast,
} from '../../src/client/state/attention-store.ts';
import { makeNode } from './helpers.ts';

function makeLayout(
  nodes: Parameters<typeof makeNode>[0][],
  edges: Array<{
    id: string;
    from: string;
    to: string;
    type: 'relation' | 'depends-on' | 'flow' | 'references';
  }> = [],
) {
  return {
    viewport: { x: 0, y: 0, scale: 1 },
    nodes: nodes.map((node) => makeNode(node)),
    edges: edges.map((edge) => ({ ...edge })),
  };
}

describe('attention bridge', () => {
  beforeEach(() => {
    resetAttentionBridge();
  });

  afterEach(() => {
    resetAttentionBridge();
    jest.useRealTimers();
  });

  test('emits context feedback and focus state from server pin changes', () => {
    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: {
        layout: makeLayout([
          { id: 'a', type: 'markdown', data: { title: 'Bug report' } },
          { id: 'b', type: 'file', data: { title: 'auth.ts' }, position: { x: 860, y: 80 } },
        ]),
        timestamp: '2026-04-18T10:00:00.000Z',
      },
    });

    syncAttentionFromSse({
      event: 'context-pins-changed',
      data: {
        nodeIds: ['a'],
        count: 1,
        timestamp: '2026-04-18T10:00:01.000Z',
      },
    });

    expect(attentionToast.value?.title).toBe('Context updated');
    expect(attentionToast.value?.detail).toContain('Bug report');
    expect(attentionHistory.value[0]?.title).toBe('Context updated');
    expect(attentionHistoryOpen.value).toBe(false);
    expect(attentionHistoryUnread.value).toBe(1);
  });

  test('a pulse frame still queued at a board switch does not light the old cards', () => {
    const frames: Array<() => void> = [];
    const originalRaf = globalThis.requestAnimationFrame;
    // Other suites redefine this global as non-writable, so define rather than assign.
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      configurable: true,
      value: ((callback: FrameRequestCallback) => {
        frames.push(() => callback(0));
        return frames.length;
      }) as typeof requestAnimationFrame,
    });
    try {
      syncAttentionFromSse({
        event: 'canvas-layout-update',
        data: { layout: makeLayout([{ id: 'a', type: 'markdown', data: { title: 'Bug report' } }]) },
      });
      syncAttentionFromSse({ event: 'context-pins-changed', data: { nodeIds: ['a'], count: 1 } });
      expect(frames.length).toBeGreaterThan(0);
      resetAttentionBridge();
      for (const frame of frames.splice(0)) frame();
      expect([...attentionPulseNodeIds.value]).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: originalRaf });
    }
  });

  test('reports a neighborhood change when a node moves next to a pin', () => {
    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: {
        layout: makeLayout([
          { id: 'a', type: 'markdown', data: { title: 'Bug report' }, position: { x: 0, y: 0 } },
          { id: 'b', type: 'file', data: { title: 'auth.ts' }, position: { x: 1100, y: 0 } },
        ]),
        timestamp: '2026-04-18T10:01:00.000Z',
      },
    });

    syncAttentionFromSse({
      event: 'context-pins-changed',
      data: {
        nodeIds: ['a'],
        count: 1,
        timestamp: '2026-04-18T10:01:01.000Z',
      },
    });

    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: {
        layout: makeLayout([
          { id: 'a', type: 'markdown', data: { title: 'Bug report' }, position: { x: 0, y: 0 } },
          { id: 'b', type: 'file', data: { title: 'auth.ts' }, position: { x: 220, y: 10 } },
        ]),
        timestamp: '2026-04-18T10:01:02.000Z',
      },
    });

    // NearPin.dc.html §3: names the node and the pin and says what the agent gets.
    expect(attentionHistory.value[0]?.title).toBe('Near a pin');
    expect(attentionHistory.value[0]?.detail).toBe(
      '“auth.ts” is now near “Bug report” — the agent gets its title and summary.',
    );

    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: {
        layout: makeLayout([
          { id: 'a', type: 'markdown', data: { title: 'Bug report' }, position: { x: 0, y: 0 } },
          { id: 'b', type: 'file', data: { title: 'auth.ts' }, position: { x: 1100, y: 10 } },
        ]),
        timestamp: '2026-04-18T10:01:03.000Z',
      },
    });
    expect(attentionHistory.value[0]?.title).toBe('Left a pin');
    expect(attentionHistory.value[0]?.detail).toBe('“auth.ts” left “Bug report” — it is out of the agent’s brief.');
  });

  test('a removed link names both cards in Updates (LinksChanged.dc.html)', () => {
    const cards = [
      { id: 'a', type: 'markdown', data: { title: 'Raise Pro to $24?' }, position: { x: 0, y: 0 } },
      { id: 'b', type: 'markdown', data: { title: 'SMB is price-sensitive' }, position: { x: 0, y: 400 } },
    ] as const;
    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: {
        layout: makeLayout([...cards], [{ id: 'e1', from: 'b', to: 'a', type: 'relation' }]),
        timestamp: '2026-04-18T10:02:00.000Z',
      },
    });
    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: { layout: makeLayout([...cards]), timestamp: '2026-04-18T10:02:01.000Z' },
    });
    expect(attentionHistory.value[0]?.title).toBe('Link removed');
    expect(attentionHistory.value[0]?.detail).toBe('“SMB is price-sensitive” – “Raise Pro to $24?” (relation)');
  });

  test('a burst of changes shows the newest toasts, not a minute-long replay of stale ones', () => {
    jest.useFakeTimers();
    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: {
        layout: makeLayout([{ id: 'a', type: 'markdown', data: { title: 'Bug report' } }]),
        timestamp: '2026-04-18T10:00:00.000Z',
      },
    });
    // Nine pin toggles in a burst: the first shows immediately, the queue keeps only the last three.
    for (let i = 0; i < 9; i++) {
      syncAttentionFromSse({
        event: 'context-pins-changed',
        data: {
          nodeIds: i % 2 === 0 ? ['a'] : [],
          count: i % 2 === 0 ? 1 : 0,
          timestamp: `2026-04-18T10:00:0${i}.000Z`,
        },
      });
    }
    const first = attentionToast.value?.id;
    expect(first).toBeTruthy();
    // History is newest-first: [8, 7, 6, 5, 4, 3] — the 7th change is history[2].
    const seventh = attentionHistory.value[2]?.id;
    expect(seventh).toBeTruthy();
    jest.advanceTimersByTime(3000);
    expect(attentionToast.value?.id).not.toBe(first);
    expect(attentionToast.value?.id).toBe(seventh);
  });
});
