import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import { offerSplit, SplitPasteOffer } from '../../src/client/canvas/SplitPaste';
import { resetAttentionBridge } from '../../src/client/state/attention-bridge';
import { attentionToast } from '../../src/client/state/attention-store';
import { activeBoardId } from '../../src/client/state/boards-store';
import { nodes } from '../../src/client/state/canvas-store';

const realFetch = globalThis.fetch;
const realBoard = activeBoardId.value;
let writes: { method: string; content?: string; expectedContentRevision?: number }[];
let onCard: (count: number) => void;

function put(id: string, content: string, contentRevision = 0): void {
  nodes.value = new Map(nodes.value).set(id, {
    id,
    type: 'markdown',
    position: { x: 0, y: 0 },
    size: { width: 520, height: 360 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    contentRevision,
    data: { content },
  });
}

function paste(text: string) {
  put('note', text, 4);
  offerSplit('board', 'note', text);
  const view = render(<SplitPasteOffer />);
  fireEvent.click(view.getByRole('button', { name: /^Split into/ }));
  return view;
}

const cards = () => writes.filter((write) => write.method === 'POST').map((write) => write.content);
const noteWrites = () => writes.filter((write) => write.method !== 'POST');

beforeEach(() => {
  writes = [];
  onCard = () => {};
  nodes.value = new Map();
  activeBoardId.value = 'board';
  resetAttentionBridge();
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    // Delayed requests from earlier tests, such as the context chip's read, are not part of a split.
    if (!url.startsWith('/api/canvas/node')) return Response.json({ ok: true });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    writes.push({ ...body, method: init.method });
    if (init.method !== 'POST') return Response.json({ ok: true });
    const id = `card-${cards().length}`;
    put(id, body.content);
    onCard(cards().length);
    return Response.json({ ok: true, id });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  resetAttentionBridge();
  globalThis.fetch = realFetch;
  nodes.value = new Map();
  activeBoardId.value = realBoard;
});

test('an untouched note gives way to its cards, or keeps only its intro', async () => {
  paste('- [x] One\n- Two');
  await waitFor(() => expect(noteWrites()).toHaveLength(1));
  expect(cards()).toEqual(['- [x] One', 'Two']);
  expect(noteWrites()[0]!.method).toBe('DELETE');

  cleanup();
  writes = [];
  paste('Ideas:\n- One\n- Two');
  await waitFor(() => expect(noteWrites()).toHaveLength(1));
  expect(noteWrites()[0]).toMatchObject({ method: 'PATCH', content: 'Ideas:', expectedContentRevision: 4 });
});

test.each(['text', 'title'])('a %s edit made during the split keeps the note', async (field) => {
  for (const text of ['- One\n- Two', 'Ideas:\n- One\n- Two']) {
    writes = [];
    resetAttentionBridge();
    onCard = (count) => {
      if (count === 1) put('note', field === 'text' ? `${text}\n- Three from a teammate` : text, 5);
    };
    paste(text);
    await waitFor(() => expect(attentionToast.value?.title).toBe('Pasted note kept'));
    expect(cards()).toEqual(['One', 'Two']);
    expect(noteWrites()).toEqual([]);
    cleanup();
  }
});

test('reopening the board during a split cannot start it again', async () => {
  const view = paste('- One\n- Two');
  view.unmount();
  expect(render(<SplitPasteOffer />).queryByRole('button', { name: /^Split into/ })).toBeNull();
  await waitFor(() => expect(noteWrites()).toHaveLength(1));
  expect(cards()).toEqual(['One', 'Two']);
});
