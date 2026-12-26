import { effect, signal } from '@preact/signals';
import { findOpenCanvasPosition, overlapsAny } from '../../shared/placement.js';
import { showToast } from '../state/attention-bridge';
import { activeBoardId } from '../state/boards-store';
import { animateViewport, expandedNodeId, nodes, viewport } from '../state/canvas-store';
import { createNodeFromClient, removeNodeFromClient, updateNodeFromClient } from '../state/intent-bridge';
import { canvasArea } from './canvas-area';
import { itemTitle, type SplitList, splitList } from './split-list';

interface PastedList extends SplitList {
  boardId: string;
  nodeId: string;
  text: string;
}

const pastedList = signal<PastedList | null>(null);

/** After a paste became one note: offer cards instead when the text is a list of ideas. */
export function offerSplit(boardId: string, nodeId: string | undefined, text: string): void {
  const list = nodeId ? splitList(text) : null;
  pastedList.value = list && nodeId ? { ...list, boardId, nodeId, text } : null;
}

const CARD = { width: 360, height: 180 };
const GAP = 24;

/** A Box refuses a change made against a board older than this tab's own new cards. */
function cardsArrived(ids: string[]): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      queueMicrotask(() => stop());
      resolve();
    };
    const timer = setTimeout(done, 10_000);
    const stop = effect(() => {
      if (ids.every((id) => nodes.value.has(id))) done();
    });
  });
}

async function splitPastedList({ boardId, nodeId, items, intro, text }: PastedList): Promise<void> {
  const note = nodes.value.get(nodeId);
  if (!note) return;
  const guard = { expectedBoardId: boardId, expectedContentRevision: note.contentRevision ?? 0 };
  const columns = Math.ceil(Math.sqrt(items.length));
  const width = columns * (CARD.width + GAP) - GAP;
  const height = Math.ceil(items.length / columns) * (CARD.height + GAP) - GAP;
  // The note goes away unless it keeps an intro, so its own place is free for the cards.
  const others = [...nodes.value.values()].filter((node) => intro || node.id !== nodeId);
  const wanted = {
    x: Math.round(note.position.x + (note.size.width - width) / 2),
    y: intro ? note.position.y + note.size.height + GAP : note.position.y,
  };
  const moved = overlapsAny(wanted, width, height, others, GAP);
  const origin = moved ? findOpenCanvasPosition(others, width, height, GAP) : wanted;
  const created: string[] = [];
  for (const [index, content] of items.entries()) {
    const card =
      activeBoardId.value === boardId
        ? await createNodeFromClient({
            type: 'markdown',
            title: itemTitle(content),
            content,
            x: origin.x + (index % columns) * (CARD.width + GAP),
            y: origin.y + Math.floor(index / columns) * (CARD.height + GAP),
            ...CARD,
            expectedBoardId: boardId,
          })
        : { ok: false };
    if (!card.ok || !card.id) {
      // The note still holds every idea, so nothing is lost.
      showToast('remove', 'List not fully split', `${index} of ${items.length} cards added. The pasted note is kept.`);
      return;
    }
    created.push(card.id);
  }
  await cardsArrived(created);
  if (activeBoardId.value !== boardId) return;
  const current = nodes.value.get(nodeId);
  if (current) {
    // Someone may have edited the note meanwhile. Their text is on no card, so the note stays.
    const cleared =
      current.data.content === text &&
      (current.contentRevision ?? 0) === guard.expectedContentRevision &&
      (intro
        ? await updateNodeFromClient(nodeId, { content: intro, ...guard })
        : await removeNodeFromClient(nodeId, guard)
      ).ok;
    if (!cleared)
      showToast('remove', 'Pasted note kept', 'It changed during the split. Delete it if you no longer need it.');
  }
  if (moved) {
    const { scale } = viewport.value;
    const area = canvasArea();
    animateViewport({
      x: area.width / 2 - (origin.x + width / 2) * scale,
      y: area.height / 2 - (origin.y + height / 2) * scale,
      scale,
    });
  }
}

export function SplitPasteOffer() {
  const list = pastedList.value;
  if (!list || list.boardId !== activeBoardId.value || expandedNodeId.value) return null;
  // Once someone edits or removes the note, the offer no longer describes it.
  if (nodes.value.get(list.nodeId)?.data.content !== list.text) return null;
  return (
    <div class="action-toast" role="status">
      <span>Pasted as one note.</span>
      <button
        type="button"
        onClick={() => {
          // Withdraw the offer first, so nothing can start the same split twice.
          pastedList.value = null;
          void splitPastedList(list);
        }}
      >
        Split into {list.items.length} cards
      </button>
      <button
        type="button"
        aria-label="Keep one note"
        onClick={() => {
          pastedList.value = null;
        }}
      >
        ×
      </button>
    </div>
  );
}
