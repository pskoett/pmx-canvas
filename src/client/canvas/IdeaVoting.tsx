import { computed, signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { nodes, selectedNodeIds } from '../state/canvas-store';
import { requestOk } from '../state/intent-bridge';
import { activeBoardId } from '../state/boards-store';
import { isIdeaCard } from '../../shared/canvas-node-kind.js';
import { BarHint } from './BarHint';

type Count = { card: string; total: number; mine: number };
type Feed = {
  permission: 'read' | 'comment' | 'edit';
  likes: Count[];
  votes: Count[];
  round: { id: string; cards: string[]; closed: boolean } | null;
};
type Action =
  | { action: 'like'; card: string; liked: boolean }
  | { action: 'start'; cards: string[] }
  | { action: 'vote'; round: string; card: string | null }
  | { action: 'close'; round: string };
const feed = signal<(Feed & { board: string }) | null>(null),
  busy = signal(false),
  message = signal('');
export const votingOpen = signal(false);
export const votingAvailable = computed(() => !!feed.value && feed.value.board === activeBoardId.value);
const endpoint = (board: string) => `/shared/voting?${new URLSearchParams({ board })}`;
let generation = 0;
async function refresh(board: string) {
  const version = ++generation;
  try {
    const res = await fetch(endpoint(board));
    if (!res.ok) throw Error();
    const data: Feed | null = await res.json();
    if (version === generation && activeBoardId.peek() === board) {
      feed.value = data && { ...data, board };
      if (!data) votingOpen.value = false;
    }
  } catch {
    if (version === generation) feed.value = null;
  }
}
async function write(input: Action) {
  const board = activeBoardId.peek();
  if (!board || feed.peek()?.board !== board || busy.peek()) return false;
  busy.value = true;
  message.value = '';
  try {
    const result = await requestOk('Idea voting', endpoint(board), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, requestId: crypto.randomUUID() }),
    });
    if (activeBoardId.peek() === board) {
      if (!result.ok) message.value = 'Change not saved. Check the round and your access.';
      await refresh(board);
    }
    return result.ok;
  } finally {
    busy.value = false;
  }
}
export function IdeaActions({ id }: { id: string }) {
  const f = feed.value;
  if (!f || f.board !== activeBoardId.value) return null;
  const like = f.likes.find((l) => l.card === id),
    vote = f.votes.find((v) => v.card === id),
    round = f.round;
  const disabled = f.permission === 'read' || busy.value;
  return (
    <div
      class="idea-actions"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDblClick={(e) => e.stopPropagation()}
    >
      <BarHint label={like?.mine ? 'Remove like' : 'Like idea'} align="end" fitWithin=".node-content">
        <button
          disabled={disabled}
          aria-pressed={!!like?.mine}
          onClick={() => void write({ action: 'like', card: id, liked: !like?.mine })}
        >
          {like?.mine ? '♥' : '♡'}
          <span class="sr-only">{like?.mine ? ' Liked · ' : ' Like · '}</span> {like?.total ?? 0}
        </button>
      </BarHint>
      {round?.cards.includes(id) && (
        <button
          disabled={disabled || round.closed}
          aria-pressed={!!vote?.mine}
          onClick={() => void write({ action: 'vote', round: round.id, card: vote?.mine ? null : id })}
        >
          {round.closed ? 'Votes' : vote?.mine ? '✓ Voted' : 'Vote'} · {vote?.total ?? 0}
        </button>
      )}
    </div>
  );
}
export function IdeaVoting({ board }: { board: string }) {
  useEffect(() => {
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh(board);
      if (alive) timer = setTimeout(poll, 1500);
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      generation++;
      feed.value = null;
      votingOpen.value = false;
      message.value = '';
    };
  }, [board]);
  return (
    <>
      {votingOpen.value && <RoundDialog />}
      {message.value && !votingOpen.value && (
        <div class="idea-message" role="status">
          {message.value} <button onClick={() => (message.value = '')}>Dismiss</button>
        </div>
      )}
    </>
  );
}
function RoundDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(false),
    [cards, select] = useState(new Set(selectedNodeIds.peek()));
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const f = feed.value,
    round = f?.round;
  const ideas = [...nodes.value.values()].filter((n) => isIdeaCard(n.type));
  const ids = ideas.map((n) => n.id).filter((id) => cards.has(id));
  const setup = !round || (round.closed && draft);
  const score = (id: string) => f?.votes.find((v) => v.card === id)?.total ?? 0;
  return (
    <dialog ref={ref} class="idea-dialog" aria-label="Idea voting" onClose={() => (votingOpen.value = false)}>
      <header>
        <small>IDEA VOTING</small>
        <button aria-label="Close idea voting" onClick={() => ref.current?.close()}>
          ×
        </button>
      </header>
      <h2>{setup ? 'Choose the shortlist' : round.closed ? 'Voting results' : 'Voting is open'}</h2>
      {!f ? (
        <p>Voting unavailable. Check your connection and board access.</p>
      ) : setup ? (
        f.permission === 'edit' ? (
          <>
            <p>Select at least two ideas. Each person gets one vote and can move it until the round closes.</p>
            {ideas.map((n) => (
              <label key={n.id}>
                <input
                  type="checkbox"
                  checked={cards.has(n.id)}
                  onChange={(e) => {
                    const next = new Set(cards);
                    if (e.currentTarget.checked) next.add(n.id);
                    else next.delete(n.id);
                    select(next);
                  }}
                />
                {String(n.data.title || 'Untitled idea')}
              </label>
            ))}
            <footer>
              <small>{ids.length} selected</small>
              <button
                disabled={busy.value || ids.length < 2 || ids.length > 100}
                onClick={async () => {
                  if (await write({ action: 'start', cards: ids })) ref.current?.close();
                }}
              >
                Start round
              </button>
            </footer>
          </>
        ) : (
          <p>No open round. An editor can start one.</p>
        )
      ) : (
        <>
          <p>
            {f.votes.reduce((sum, v) => sum + v.total, 0)} votes ·{' '}
            {round.closed ? 'Round closed' : 'Choose Vote on a shortlisted card.'}
          </p>
          {[...round.cards]
            .sort((a, b) => score(b) - score(a))
            .map((id) => (
              <div class="idea-result" key={id}>
                <span>{String(nodes.value.get(id)?.data.title ?? 'Removed idea')}</span>
                <b>{score(id)}</b>
              </div>
            ))}
          {f.permission === 'edit' && (
            <footer>
              {round.closed ? (
                <button onClick={() => setDraft(true)}>New round</button>
              ) : (
                <button disabled={busy.value} onClick={() => void write({ action: 'close', round: round.id })}>
                  Close round
                </button>
              )}
            </footer>
          )}
        </>
      )}
      {message.value && <p role="status">{message.value}</p>}
    </dialog>
  );
}
