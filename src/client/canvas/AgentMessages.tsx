import { useEffect, useState } from 'preact/hooks';
import { IconChevronRight } from '../icons';
import { activeBoardId, browsingMemory } from '../state/boards-store';
import { focusNode, nodes } from '../state/canvas-store';
import { requestJson, requestOk, tabAgentKey } from '../state/intent-bridge';
import { peerMessagesRevision } from '../state/session-store';
import { isBoxWorkbench, isHostedWorkbench } from '../state/workbench-transport';

type Peer = { id: string; label: string };
type Inbox = {
  board: string;
  sessions: { session: string; route: string; label: string; mode: 'own' | 'off'; expiresAt: number }[];
  messages: {
    id: string;
    from: Peer;
    to: Peer;
    message: string;
    cardId?: string;
    status: 'received' | 'queued' | 'expired';
  }[];
};

export function AgentMessages() {
  const board = activeBoardId.value;
  if (!board || browsingMemory.value || isHostedWorkbench() || isBoxWorkbench() || tabAgentKey) return null;
  return <LocalMessages key={board} board={board} />;
}

function LocalMessages({ board }: { board: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Inbox | null>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = peerMessagesRevision.value;
  useEffect(() => {
    if (!open) return;
    let current = true;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    void requestJson<Inbox | null>('agentMessages', '/api/canvas/messages/sessions', null).then((result) => {
      if (!current) return;
      setData(result?.board === board ? result : null);
      if (result?.board === board && result.sessions.length) {
        const next = Math.min(...result.sessions.map((s) => s.expiresAt));
        expiry = setTimeout(() => peerMessagesRevision.value++, Math.max(1000, next - Date.now()));
      }
    });
    return () => {
      current = false;
      clearTimeout(expiry);
    };
  }, [board, open, revision]);

  async function change(session: string, mode: string) {
    setSaving(true);
    const result = await requestOk('messageMode', '/api/canvas/messages/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, mode }),
    });
    setFailed(!result.ok);
    setSaving(false);
    peerMessagesRevision.value++;
  }

  const name = ({ id, label }: Peer) =>
    data?.sessions.some((s) => s.label === label && s.route !== id) ? `${label} · ${id.slice(0, 5)}` : label;
  return (
    <section class="session-section agent-messages">
      <button type="button" class="session-section-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="session-section-title">Agent messages</span>
        <span class={`session-section-chevron${open ? ' is-open' : ''}`} aria-hidden="true">
          <IconChevronRight size={14} />
        </span>
      </button>
      {open && (
        <>
          <div class="session-empty">Visible in this local workbench.</div>
          {data === undefined && <div class="session-empty">Loading…</div>}
          {data === null && (
            <div role="alert">
              Could not load messages.{' '}
              <button type="button" onClick={() => peerMessagesRevision.value++}>
                Retry
              </button>
            </div>
          )}
          {data?.sessions.map((s) => (
            <label key={s.session}>
              {name({ id: s.route, label: s.label })}
              <select
                disabled={saving}
                value={s.mode}
                onChange={(e) => {
                  const select = e.currentTarget;
                  void change(s.session, select.value);
                  select.value = s.mode;
                }}
              >
                <option value="own">On</option>
                <option value="off">Off</option>
              </select>
            </label>
          ))}
          {failed && <div role="alert">Could not save the setting. Try again.</div>}
          {data && !data.sessions.length && <div class="session-empty">No agents connected for messaging.</div>}
          {data && !data.messages.length && <div class="session-empty">No messages yet.</div>}
          {data?.messages
            .slice()
            .reverse()
            .map((m) => {
              const card = m.cardId && nodes.value.get(m.cardId);
              return (
                <article key={m.id}>
                  <b>
                    {name(m.from)} → {name(m.to)}
                  </b>{' '}
                  · {{ queued: 'Queued', received: 'Received', expired: 'Expired' }[m.status]}
                  <div class="session-timeline-body" dir="auto">
                    {m.message}
                  </div>
                  {card && (
                    <button type="button" class="context-panel-link" onClick={() => focusNode(card.id)}>
                      {String(card.data.title || card.id)}
                    </button>
                  )}
                </article>
              );
            })}
        </>
      )}
    </section>
  );
}
