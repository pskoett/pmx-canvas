import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { CommandBar } from '../src/client/canvas/CommandBar';
import { myBoxAgents } from '../src/client/state/box-agents';

type Row = {
  sessionId: string;
  provider: string;
  starterLabel: string;
  mine: boolean;
  state: string;
  activity: 'edit' | 'read' | 'comment' | 'delete' | null;
  focusTitle: string | null;
  focusNodeId: string | null;
  canEnd: boolean;
  canSteer: boolean;
  visibleTouches: { node: string; kind: string; title: string }[];
  instruction?: string;
  steering?: { queued: number; received: number };
};
type Access = {
  owner: boolean;
  requests: { board: string; status: string }[];
  board: { canStart: boolean; role: string; blockedReason: string | null } | null;
  boards: { id: string; name: string }[];
  connections: {
    id: string;
    grantedAt: number;
    clientOrigin: string;
    mine: boolean;
    clientLabel: string;
    state: string;
  }[];
  mcp: { url: string };
};
const label = (r: Row) =>
  r.state === 'connected'
    ? r.activity
      ? { read: 'Reading', edit: 'Editing', comment: 'Commenting', delete: 'Deleting' }[r.activity]
      : 'Connected'
    : ({ waiting: 'Waiting for client', idle: 'Idle', ended: 'Ended', expired: 'Expired', revoked: 'Access revoked' }[
        r.state
      ] ?? r.state);
async function request<T>(url: string, body?: object): Promise<T> {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json', 'X-PMX-Workbench': '1' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok)
    throw Error(
      res.status === 403
        ? 'Access changed. Reopen the board to check your permissions.'
        : `Request unavailable (${res.status}).`,
    );
  return res.json();
}
function Panel({ board, slot }: { board: string; slot: HTMLElement }) {
  const [open, show] = useState(false),
    [rows, setRows] = useState<Row[]>([]),
    [access, setAccess] = useState<Access | null>(null),
    [selection, select] = useState<string[]>([]),
    [client, setClient] = useState('Amp'),
    [connectAnother, setConnectAnother] = useState(false),
    [choice, choose] = useState(''),
    [instruction, write] = useState(''),
    [handoff, hand] = useState<{ sessionId: string; prompt: string; url?: string } | null>(null),
    [msg, say] = useState(''),
    [busy, lock] = useState(false),
    [newTask, compose] = useState(false);
  const startKey = useRef(crypto.randomUUID());
  useEffect(() => {
    let closed = false,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = board
          ? await request<{ sessions: Row[] }>(`/agent/sessions?${new URLSearchParams({ board })}`)
          : { sessions: [] };
        if (!closed) {
          setRows(result.sessions);
          hand((previous) =>
            previous && result.sessions.some((r) => r.sessionId === previous.sessionId && r.state !== 'waiting')
              ? null
              : previous,
          );
        }
      } catch {
        if (!closed) {
          setRows([]);
          setAccess(null);
          hand(null);
          say('Board access unavailable.');
        }
      } finally {
        if (!closed) timer = setTimeout(poll, 1600);
      }
    };
    void poll();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [board]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      request<Access>(`/access?${new URLSearchParams({ format: 'json', ...(board ? { board } : {}) })}`).then(
        (a) => {
          if (alive) setAccess(a);
        },
        () => {
          if (alive) setAccess(null);
        },
      );
    void load();
    const timer = open ? setInterval(load, 3000) : undefined;
    window.addEventListener('focus', load);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [board, open]);
  useEffect(() => {
    const marks: HTMLElement[] = [];
    const byCard = new Map<string, string[]>();
    for (const r of rows) {
      if (!r.activity || !r.focusNodeId) continue;
      const labels = byCard.get(r.focusNodeId) ?? [];
      labels.push(`${r.provider} · ${label(r)}`);
      byCard.set(r.focusNodeId, labels);
    }
    const taskFocus = [...byCard].map(([id, labels]) => ({
      id,
      label: labels.length > 1 ? `${labels[0]} +${labels.length - 1}` : labels[0]!,
    }));
    for (const focus of taskFocus) {
      const node = document.querySelector<HTMLElement>(`.canvas-node[data-node-id="${CSS.escape(focus.id)}"]`);
      if (node) {
        node.dataset.taskFocus = focus.label;
        marks.push(node);
      }
    }
    const frame = document.querySelector<HTMLIFrameElement>('iframe#stage');
    frame?.contentWindow?.postMessage({ taskFocus }, '*');
    return () => {
      for (const node of marks) delete node.dataset.taskFocus;
    };
  }, [rows]);
  const launch = (ids: string[], fresh: boolean) => {
    select(ids);
    setConnectAnother(false);
    compose(fresh);
    show(true);
  };
  useEffect(() => {
    const onTask = (e: Event) => launch((e as CustomEvent<{ nodeIds: string[] }>).detail.nodeIds, true);
    window.addEventListener('pmx-task-session', onTask);
    return () => window.removeEventListener('pmx-task-session', onTask);
  }, []);
  const viewer = !!document.getElementById('stage');
  useEffect(() => {
    const agents = rows
      .filter((r) => r.canSteer)
      .map((r) => ({
        value: r.sessionId,
        label: `${r.provider} · ${r.sessionId.slice(0, 6)}`,
        attached: true,
        steerable: true,
        pendingSteers: r.steering?.queued ?? 0,
        polling: false,
      }));
    if (viewer) myBoxAgents.value = agents;
    else window.dispatchEvent(new CustomEvent('pmx-personal-agents', { detail: { board, agents } }));
  }, [board, rows, viewer]);
  const current =
    rows.find((r) => r.activity) ??
    rows.find((r) => r.state === 'connected') ??
    rows.find((r) => r.state === 'waiting');
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    lock(true);
    say('');
    try {
      await fn();
    } catch (e) {
      say(e instanceof Error ? e.message : 'Connection lost. Try again.');
    } finally {
      lock(false);
    }
  };
  const title = access?.boards.find((b) => b.id === board)?.name ?? 'This board';
  const composeTask = !!access?.board?.canStart && !handoff && (newTask || !rows.some((r) => r.canSteer));
  const connections = access?.connections.filter((c) => c.mine && c.state === 'active') ?? [];
  const personal = connectAnother ? [] : connections.filter((c) => c.clientLabel === client);
  const connectionId = personal.length === 1 ? personal[0]?.id : personal.find((c) => c.id === choice)?.id;
  return (
    <>
      <button
        type="button"
        class="present-button task-chip"
        aria-expanded={open}
        aria-label={current ? `${current.provider}: ${label(current)}. Open sessions` : 'Connect or use your agent'}
        onClick={() => (open ? show(false) : launch(JSON.parse(slot.dataset.selection ?? '[]'), false))}
      >
        <span aria-hidden="true">✦</span>
        <span>
          {current
            ? `${current.provider} · ${label(current)}`
            : rows.length
              ? 'Sessions'
              : access?.connections.some((c) => c.mine && c.state === 'active')
                ? 'Use your agent'
                : 'Connect your agent'}
        </span>
      </button>
      {viewer && rows.some((r) => r.canSteer) && createPortal(<CommandBar />, document.body)}
      {open &&
        createPortal(
          <aside class="session-panel box-session" aria-label="Session">
            <div class="session-panel-header">
              <strong class="session-panel-title">Session</strong>
              <span>{board ? title : 'Home'}</span>
              <span class="top-bar-spacer" />
              <button class="session-collapse" aria-label="Close sessions" onClick={() => show(false)}>
                ×
              </button>
            </div>
            <div class="session-panel-body">
              {!access ? (
                <p>Checking your board access…</p>
              ) : !board ? (
                <>
                  <h3>Choose a board</h3>
                  {access.boards.map((b) => (
                    <a key={b.id} href={`/?${new URLSearchParams({ board: b.id })}`}>
                      {b.name}
                    </a>
                  ))}
                </>
              ) : (
                <>
                  {rows.map((r) => (
                    <article key={r.sessionId} class="task-row">
                      <div class="task-byline">
                        <b>
                          {r.provider}
                          {r.mine ? ` · ${r.sessionId.slice(0, 6)}` : ''}
                        </b>
                        <span class="task-state">✦ {label(r)}</span>
                      </div>
                      <small>
                        Started by {r.starterLabel}
                        {r.activity && r.focusTitle ? ` · ${r.focusTitle}` : ''}
                      </small>
                      {r.instruction && <p>{r.instruction}</p>}
                      {r.steering && !!(r.steering.queued || r.steering.received) && (
                        <small>
                          Instructions: {r.steering.queued} queued · {r.steering.received} received
                        </small>
                      )}
                      {['ended', 'expired', 'revoked'].includes(r.state) && (
                        <details>
                          <summary>
                            Session receipt · {r.visibleTouches.length}{' '}
                            {r.visibleTouches.length === 1 ? 'touch' : 'touches'}
                          </summary>
                          {r.visibleTouches.map((t) => (
                            <p key={`${t.kind}:${t.node}`}>
                              {{ read: 'Read', edit: 'Edited', comment: 'Commented', delete: 'Deleted' }[t.kind]} ·{' '}
                              {t.title}
                            </p>
                          ))}
                        </details>
                      )}
                      {r.canEnd && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await request(`/agent/sessions/${r.sessionId}/end`, {});
                              hand(null);
                              say('Session ended. Your personal connection is still available.');
                            })
                          }
                        >
                          End session
                        </button>
                      )}
                    </article>
                  ))}
                  {handoff && (
                    <div class="task-row">
                      <h3>Continue in {client}</h3>
                      <p>The session appears as connected when your client joins.</p>
                      {handoff.url ? (
                        <a class="task-action" href={handoff.url} target="_blank" rel="noreferrer">
                          Open Amp ↗
                        </a>
                      ) : (
                        <p aria-label="Claude Code handoff">{handoff.prompt}</p>
                      )}
                      <button
                        onClick={() =>
                          void run(async () => {
                            await navigator.clipboard.writeText(handoff.prompt);
                            say('Handoff copied.');
                          })
                        }
                      >
                        Copy handoff
                      </button>
                    </div>
                  )}
                  {composeTask ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(async () => {
                          const result = await request<{
                            sessionId: string;
                            handoff: { prompt: string; url?: string };
                          }>('/agent/sessions', {
                            boardId: board,
                            requestId: startKey.current,
                            provider: client,
                            connectionId,
                            selectedNodeIds: selection,
                            instruction,
                          });
                          hand({ ...result.handoff, sessionId: result.sessionId });
                          write('');
                          startKey.current = crypto.randomUUID();
                          compose(false);
                        });
                      }}
                    >
                      <h3>{personal.length ? 'Use your agent' : 'Connect your agent'}</h3>
                      <small>
                        {selection.length ? `${selection.length} selected cards` : 'Whole board'} · Your{' '}
                        {access.board?.role} access
                      </small>
                      <label>
                        Client
                        <select
                          aria-label="Client"
                          value={client}
                          onChange={(e) => {
                            setClient(e.currentTarget.value);
                            choose('');
                            startKey.current = crypto.randomUUID();
                          }}
                        >
                          <option>Amp</option>
                          <option>Claude Code</option>
                        </select>
                      </label>
                      {personal.length > 1 && (
                        <label>
                          Personal connection
                          <select
                            aria-label="Personal connection"
                            value={connectionId ?? ''}
                            onChange={(e) => {
                              choose(e.currentTarget.value);
                              startKey.current = crypto.randomUUID();
                            }}
                          >
                            <option value="">Choose a connection</option>
                            {personal.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.clientOrigin} · {new Date(c.grantedAt).toLocaleString()} · {c.id.slice(0, 6)}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      {!!personal.length && (
                        <label>
                          Task
                          <textarea
                            required
                            maxLength={4000}
                            placeholder="What should your agent do?"
                            value={instruction}
                            onInput={(e) => {
                              write(e.currentTarget.value);
                              startKey.current = crypto.randomUUID();
                            }}
                          />
                        </label>
                      )}
                      {!personal.length && (
                        <div class="task-setup">
                          <small>
                            {client === 'Amp'
                              ? 'Open the setup prompt in your Amp account. Send it, then approve the personal connection with this Canvas account.'
                              : 'Run the command below, then open /mcp in Claude Code and authenticate with this Canvas account.'}{' '}
                            Return to this board after consent.
                          </small>
                          {client === 'Amp' && (
                            <a
                              class="task-action"
                              target="_blank"
                              rel="noreferrer"
                              href={`https://ampcode.com/new?${new URLSearchParams({ prompt: `Connect my personal Amp account to the remote OAuth MCP server ${access.mcp.url}. Reuse my connection if it exists. After consent, read board ${board} using canvas_get_layout. Do not edit it.` })}`}
                            >
                              Connect in Amp ↗
                            </a>
                          )}
                          <details key={client} open={client !== 'Amp'}>
                            <summary>{client === 'Amp' ? 'Set up manually' : 'Claude Code command'}</summary>
                            <div class="task-setup-manual">
                              <p>
                                <code aria-label="Personal MCP server" style={{ overflowWrap: 'anywhere' }}>
                                  {access.mcp.url}
                                </code>
                              </p>
                              <button
                                type="button"
                                onClick={() =>
                                  void run(async () => {
                                    await navigator.clipboard.writeText(
                                      client === 'Amp'
                                        ? access.mcp.url
                                        : `claude mcp add --transport http --scope user --client-id claude-code pmx-box ${access.mcp.url}`,
                                    );
                                    say(client === 'Amp' ? 'Server URL copied.' : 'Command copied.');
                                  })
                                }
                              >
                                {client === 'Amp' ? 'Copy server URL' : 'Copy setup command'}
                              </button>{' '}
                              {client === 'Amp' ? (
                                <a href="https://ampcode.com/settings/integrations" target="_blank" rel="noreferrer">
                                  Open Amp integrations ↗
                                </a>
                              ) : (
                                <code>
                                  claude mcp add --transport http --scope user --client-id claude-code pmx-box{' '}
                                  {access.mcp.url}
                                </code>
                              )}
                            </div>
                          </details>
                        </div>
                      )}
                      {!!personal.length && (
                        <>
                          <small>
                            Your connected client can open this board from its link. A task sends it a private
                            instruction.
                          </small>
                          <button class="primary" disabled={busy || !connectionId || !instruction.trim()}>
                            Create session
                          </button>
                        </>
                      )}
                    </form>
                  ) : access.board?.canStart ? (
                    <button
                      onClick={() => {
                        hand(null);
                        compose(true);
                      }}
                    >
                      New task
                    </button>
                  ) : (
                    <>
                      <p>{access.board?.blockedReason}</p>
                      {access.owner ? (
                        <button onClick={() => window.dispatchEvent(new Event('pmx-access-settings'))}>
                          Manage agent access
                        </button>
                      ) : access.requests.some((r) => r.board === board && r.status === 'pending') ? (
                        <p>Access request pending.</p>
                      ) : (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await request('/access', { action: 'request', board, level: '', agents: 'yes' });
                            })
                          }
                        >
                          Request agent access
                        </button>
                      )}
                    </>
                  )}
                  {access.board?.canStart && connections.length > 0 && (
                    <button
                      onClick={() => {
                        hand(null);
                        compose(true);
                        setConnectAnother(!connectAnother);
                      }}
                    >
                      {connectAnother ? 'Use existing connection' : 'Connect another client'}
                    </button>
                  )}
                </>
              )}
              {msg && <p role="status">{msg}</p>}
            </div>
          </aside>,
          document.querySelector('.app-shell') ?? document.body,
        )}
    </>
  );
}
let mounted: HTMLElement | null = null,
  board = '';
function mount() {
  const slot = document.querySelector<HTMLElement>('[data-task-panel]'),
    id = slot?.dataset.board ?? '';
  if (slot === mounted && id === board) return;
  if (mounted) render(null, mounted);
  mounted = slot;
  board = id;
  if (slot) render(<Panel key={id} board={id} slot={slot} />, slot);
}
new MutationObserver(mount).observe(document.body, {
  subtree: true,
  childList: true,
  attributes: true,
  attributeFilter: ['data-board'],
});
mount();
