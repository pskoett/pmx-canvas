import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';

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
  handoff?: { prompt: string; url?: string };
  steering?: { queued: number; received: number };
};
type Access = {
  owner: boolean;
  myAgentPolicy: { enabled: boolean };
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
  const agent = new URLSearchParams(location.search).get('agent');
  const [open, show] = useState(!!board && (agent === 'Amp' || agent === 'Claude Code')),
    [rows, setRows] = useState<Row[]>([]),
    [access, setAccess] = useState<Access | null>(null),
    [selection, select] = useState<string[]>([]),
    [client, setClient] = useState(agent === 'Claude Code' ? agent : 'Amp'),
    [choice, choose] = useState(''),
    [instruction, write] = useState(''),
    [msg, say] = useState(''),
    [busy, lock] = useState(false),
    [newTask, compose] = useState(false);
  const startKey = useRef(crypto.randomUUID());
  useEffect(() => {
    const url = new URL(location.href);
    if (board && url.searchParams.has('agent')) {
      url.searchParams.delete('agent');
      history.replaceState(history.state, '', url);
    }
  }, [board]);
  useEffect(() => {
    let closed = false,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = board
          ? await request<{ sessions: Row[] }>(`/agent/sessions?${new URLSearchParams({ board })}`)
          : { sessions: [] };
        if (!closed) setRows(result.sessions);
      } catch {
        if (!closed) {
          setRows([]);
          setAccess(null);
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
    return () => {
      for (const node of marks) delete node.dataset.taskFocus;
    };
  }, [rows]);
  const launch = (ids: string[], fresh: boolean) => {
    select(ids);
    compose(fresh);
    show(true);
  };
  useEffect(() => {
    const onTask = (e: Event) => launch((e as CustomEvent<{ nodeIds: string[] }>).detail.nodeIds, true);
    window.addEventListener('pmx-task-session', onTask);
    return () => window.removeEventListener('pmx-task-session', onTask);
  }, []);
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
    window.dispatchEvent(new CustomEvent('pmx-personal-agents', { detail: { board, agents } }));
  }, [board, rows]);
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
  const allowed = board ? access?.board?.canStart : access?.myAgentPolicy.enabled;
  const composeTask = newTask || !rows.some((r) => r.provider === client && (r.canSteer || r.handoff));
  const connections = access?.connections.filter((c) => c.mine && c.state === 'active') ?? [];
  const personal = connections.filter((c) => c.clientLabel === client);
  const connectionId = personal.length === 1 ? personal[0]?.id : personal.find((c) => c.id === choice)?.id;
  const chip = current
    ? `${current.provider} · ${label(current)}`
    : rows.length
      ? 'Sessions'
      : connections.length
        ? 'Use your agent'
        : 'Connect MCP';
  return (
    <>
      <button
        type="button"
        class={`present-button task-chip${chip === 'Connect MCP' ? ' task-connect' : ''}`}
        aria-expanded={open}
        aria-label={chip}
        onClick={() => (open ? show(false) : launch(JSON.parse(slot.dataset.selection ?? '[]'), false))}
      >
        <span aria-hidden="true">✦</span>
        <span>{chip}</span>
      </button>
      {open &&
        createPortal(
          <aside class="session-panel box-session" aria-label="Session">
            <div class="session-panel-header">
              <strong class="session-panel-title">Use your agent</strong>
              {board && <span>{title}</span>}
              <span class="top-bar-spacer" />
              <button class="session-collapse" aria-label="Close sessions" onClick={() => show(false)}>
                ×
              </button>
            </div>
            <div class="session-panel-body">
              {!access ? (
                <p>Checking your board access…</p>
              ) : (
                <>
                  {allowed && (
                    <>
                      <label class="task-client">
                        Client
                        <select
                          aria-label="Client"
                          disabled={busy}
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
                      {personal.length ? (
                        <>
                          <div class="task-byline">
                            <span>{client} connected</span>
                            <button
                              onClick={() => {
                                show(false);
                                window.dispatchEvent(
                                  new CustomEvent('pmx-access-settings', {
                                    detail: { boardId: board || null, section: 'connections' },
                                  }),
                                );
                              }}
                            >
                              Manage
                            </button>
                          </div>
                          {board && (
                            <div class="task-setup">
                              <button
                                onClick={() =>
                                  void run(async () => {
                                    await navigator.clipboard.writeText(
                                      `${location.origin}/?${new URLSearchParams({ board })}`,
                                    );
                                    say('Board link copied.');
                                  })
                                }
                              >
                                Copy board link
                              </button>
                              <small>Paste the link into any {client} thread to work on this board.</small>
                            </div>
                          )}
                        </>
                      ) : (
                        <div class="task-setup">
                          <h3>Connect MCP</h3>
                          {client === 'Amp' ? (
                            <>
                              <small>
                                Send the setup prompt in Amp and approve the connection. Connect once for all your
                                boards.
                              </small>
                              <a
                                class="task-action"
                                target="_blank"
                                rel="noreferrer"
                                href={`https://ampcode.com/new?${new URLSearchParams({ prompt: `Connect my personal Amp account to the remote OAuth MCP server ${access.mcp.url}. Reuse my connection if it exists. After consent, ${board ? `read board ${board} using canvas_get_layout` : 'list my boards using canvas_list_boards'}. Do not edit anything.` })}`}
                              >
                                Connect in Amp ↗
                              </a>
                              <div class="task-links">
                                <button
                                  onClick={() =>
                                    void run(async () => {
                                      await navigator.clipboard.writeText(access.mcp.url);
                                      say('MCP URL copied.');
                                    })
                                  }
                                >
                                  Copy MCP URL
                                </button>{' '}
                                <a href="https://ampcode.com/settings/integrations" target="_blank" rel="noreferrer">
                                  Open Amp integrations ↗
                                </a>
                              </div>
                            </>
                          ) : (
                            <>
                              <small>
                                Run this command, then open /mcp in Claude Code and authenticate with this Canvas
                                account.
                              </small>
                              <code>
                                claude mcp add --transport http --scope user --client-id claude-code pmx-box{' '}
                                {access.mcp.url}
                              </code>
                              <button
                                onClick={() =>
                                  void run(async () => {
                                    await navigator.clipboard.writeText(
                                      `claude mcp add --transport http --scope user --client-id claude-code pmx-box ${access.mcp.url}`,
                                    );
                                    say('Command copied.');
                                  })
                                }
                              >
                                Copy setup command
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  {!board && (
                    <>
                      {!allowed && <p>Agent access is off.</p>}
                      <h3>Choose a board</h3>
                      {access.boards.map((b) => (
                        <a key={b.id} href={`/?${new URLSearchParams({ board: b.id, agent: client })}`}>
                          {b.name}
                        </a>
                      ))}
                    </>
                  )}
                  {board && allowed && personal.length > 0 && composeTask && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(async () => {
                          // Open on the click, before the session request consumes browser user activation.
                          const tab = client === 'Amp' ? window.open('about:blank', '_blank') : null;
                          if (tab) tab.opener = null;
                          try {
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
                            write('');
                            startKey.current = crypto.randomUUID();
                            compose(false);
                            if (tab && result.handoff.url) tab.location.replace(result.handoff.url);
                          } catch (error) {
                            tab?.close();
                            throw error;
                          }
                        });
                      }}
                    >
                      <h3>Start a task</h3>
                      <small>
                        {selection.length
                          ? `${selection.length} selected ${selection.length === 1 ? 'card' : 'cards'}`
                          : 'Whole board'}{' '}
                        · Your {access.board?.role} access
                      </small>
                      {personal.length > 1 && (
                        <label>
                          Personal connection
                          <select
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
                      <button class="primary" disabled={busy || !connectionId || !instruction.trim()}>
                        {client === 'Amp' ? 'Start task in Amp' : 'Create Claude Code handoff'}
                      </button>
                    </form>
                  )}
                  {board && allowed && personal.length > 0 && !composeTask && (
                    <button
                      onClick={() => {
                        compose(true);
                      }}
                    >
                      New task
                    </button>
                  )}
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
                      {r.handoff && (
                        <>
                          <h3>Continue in {r.provider}</h3>
                          {r.handoff.url ? (
                            <>
                              <p>Send the prompt in Amp to start the task.</p>
                              <a class="task-action" href={r.handoff.url} target="_blank" rel="noreferrer">
                                Open Amp ↗
                              </a>
                            </>
                          ) : (
                            <p>Paste the handoff into Claude Code to start the task.</p>
                          )}
                          <button
                            onClick={() =>
                              void run(async () => {
                                await navigator.clipboard.writeText(r.handoff!.prompt);
                                say('Handoff copied.');
                              })
                            }
                          >
                            Copy handoff
                          </button>
                        </>
                      )}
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
                              say('Session ended. Your personal connection is still available.');
                            })
                          }
                        >
                          End session
                        </button>
                      )}
                    </article>
                  ))}
                  {board && !allowed && (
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
