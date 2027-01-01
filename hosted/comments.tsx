import { useEffect, useRef, useState } from 'preact/hooks';
import { workbenchFetch } from '../src/client/state/workbench-transport.js';
import type { SharedSnapshot } from './shared-board.js';

type CommentCard = SharedSnapshot['comments'][number];

export function Comments({ board, close }: { board: string; close: () => void }) {
  const query = new URLSearchParams({ board });
  const [feed, setFeed] = useState<{ permission: string; comments: CommentCard[] } | null>(null);
  const [body, write] = useState(''),
    [parent, reply] = useState<CommentCard | null>(null);
  const [busy, posting] = useState(false),
    [error, fail] = useState('');
  const draft = useRef(crypto.randomUUID());
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const res = await workbenchFetch(`/shared/comments?${query}`, { signal: abort.signal });
        if (!res.ok) throw Error();
        setFeed(await res.json());
      } catch {
        if (!abort.signal.aborted) {
          setFeed(null);
          fail('Comments unavailable. Check your board access.');
        }
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(refresh, 1500);
      }
    };
    void refresh();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      abort.abort();
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [board]);
  return (
    <aside class="session-panel box-session comments-panel" aria-label="Board comments">
      <div class="session-panel-header">
        <strong class="session-panel-title">Comments</strong>
        <span class="top-bar-spacer" />
        <button class="session-collapse" aria-label="Close comments" onClick={close}>
          ×
        </button>
      </div>
      <div class="session-panel-body">
        <small>Visible to everyone on this board.</small>
        <div class="comments-feed">
          {feed?.comments.length === 0 && <p>No comments yet.</p>}
          {feed?.comments.map((c) => (
            <article key={c.id}>
              <strong>
                {c.agent ? `${c.agent} for ` : ''}
                {c.authorLabel}
              </strong>
              {c.parent && <small>Reply to {feed.comments.find((p) => p.id === c.parent)?.authorLabel}</small>}
              <p>{c.body}</p>
              {feed.permission !== 'read' && (
                <button
                  onClick={() => {
                    reply(c);
                    draft.current = crypto.randomUUID();
                    input.current?.focus();
                  }}
                >
                  Reply
                </button>
              )}
            </article>
          ))}
        </div>
        {feed && feed.permission !== 'read' && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy || !body.trim()) return;
              posting(true);
              fail('');
              try {
                const res = await workbenchFetch(`/shared/comment?${query}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'X-PMX-Workbench': '1' },
                  body: JSON.stringify({ body, parent: parent?.id ?? null, requestId: draft.current }),
                });
                if (!res.ok) throw Error();
                write('');
                reply(null);
                draft.current = crypto.randomUUID();
              } catch {
                fail('Comment not saved. Check your access and try again.');
              } finally {
                posting(false);
              }
            }}
          >
            <label>
              {parent ? `Reply to ${parent.authorLabel}` : 'Comment'}
              <textarea
                aria-label="Comment"
                ref={input}
                value={body}
                disabled={busy}
                maxLength={8000}
                onInput={(e) => {
                  write(e.currentTarget.value);
                  draft.current = crypto.randomUUID();
                }}
              />
            </label>
            <button class="primary" disabled={busy || !body.trim()}>
              Post comment
            </button>
          </form>
        )}
        {error && <p role="status">{error}</p>}
      </div>
    </aside>
  );
}
