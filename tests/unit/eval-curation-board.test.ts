import { describe, expect, onTestFinished, test } from 'bun:test';
import type { ContextBriefDocument } from '../../src/server/context-brief.ts';
import { canvasState, type CanvasNodeState } from '../../src/server/canvas-state.ts';
import { executeOperation } from '../../src/server/operations/index.ts';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';
import { CARD_SIZE, CARDS, KEY_CARDS, PINNED_KEYS, cardPosition } from '../../scripts/eval-curation/board.ts';

// The curation-effect eval (docs/evals/curation-effect.md) is only informative if,
// at the default budget, pins change which key cards reach the agent. These checks
// guard the fixed board against edits that would make both conditions identical.

const nodes: CanvasNodeState[] = CARDS.map((card, index) => ({
  id: card.key,
  type: 'markdown',
  position: cardPosition(index),
  size: CARD_SIZE,
  zIndex: index,
  collapsed: false,
  pinned: false,
  data: { title: card.title, content: card.content },
  contentRevision: index + 1,
}));

async function readMap(pins: string[]) {
  canvasState.setContextPins(pins, { reason: 'what this task rests on' });
  const cards = new Map<string, string>();
  let since: number | undefined;
  // Use the live operation: lifecycle and overview also consume the page budget.
  for (;;) {
    const page = (await executeOperation('context.get', { since })) as ContextBriefDocument;
    for (const entry of page.entries) {
      if (!entry.truncated && entry.summaryOnly) cards.set(entry.nodeId, entry.reason);
    }
    if (since === undefined) {
      for (const id of PINNED_KEYS) expect(cards.has(id)).toBe(pins.includes(id));
    }
    const { next, current } = page.cursor;
    if (next === current) return cards;
    if (next === null || next <= (since ?? 0)) throw new Error('Brief cursor stalled');
    since = next;
  }
}

describe('curation eval board', () => {
  test('cards are listed oldest first and every pinned key exists', () => {
    const keys = CARDS.map((card) => card.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of [...PINNED_KEYS, ...Object.values(KEY_CARDS)]) expect(keys).toContain(key);
    expect(keys.indexOf(KEY_CARDS.superseded)).toBeLessThan(keys.indexOf(KEY_CARDS.current));
  });

  test('both briefs carry the whole board as a map; curation marks and orders what matters', async () => {
    const root = createTestWorkspace('pmx-brief-pricing-');
    onTestFinished(() => {
      canvasState.close();
      removeTestWorkspace(root);
    });
    resetCanvasForTests(root);
    canvasState.switchBoard(canvasState.createBoard('Team tier pricing')!.id);
    for (const node of nodes) canvasState.addNode(node);
    const curated = await readMap(PINNED_KEYS);
    const uncurated = await readMap([]);
    // Every card arrives as a summary in both; the agent pulls what it wants in full.
    for (const card of CARDS) {
      expect(curated.has(card.key)).toBe(true);
      expect(uncurated.has(card.key)).toBe(true);
    }
    // Curated: the four pins lead, marked pinned. Uncurated: oldest first, so the
    // superseded decision comes before the current one and nothing is marked.
    expect([...curated.keys()].slice(0, PINNED_KEYS.length).sort()).toEqual([...PINNED_KEYS].sort());
    expect(PINNED_KEYS.every((key) => curated.get(key) === 'pinned')).toBe(true);
    expect([...uncurated.values()].includes('pinned')).toBe(false);
    const order = [...uncurated.keys()];
    expect(order.indexOf(KEY_CARDS.superseded)).toBeLessThan(order.indexOf(KEY_CARDS.current));
  });
});
