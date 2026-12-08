import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { clients, copilotId, copilotLauncher } from './oauth/clients.js';

type Row = {
  sessionId: string;
  provider: string;
  starterLabel: string;
  mine: boolean;
  state: string;
  activity: 'edit' | 'read' | 'comment' | 'delete' | null;
  focusTitle: string | null;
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
    lastUsedAt: number | null;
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
  const [open, show] = useState(false),
    [rows, setRows] = useState<Row[]>([]),
    [access, setAccess] = useState<Access | null>(null),
    [selection, select] = useState<string[]>([]),
    [client, setClient] = useState<string>(clients.find((c) => c.name === agent)?.name ?? 'Amp'),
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
  const isPast = (r: Row) => ['ended', 'expired', 'revoked'].includes(r.state);
  const past = rows.filter(isPast);
  const personal = (access?.connections ?? [])
    .filter((c) => c.mine && c.state === 'active' && c.clientLabel === client)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || b.grantedAt - a.grantedAt);
  const copilot = client === 'GitHub Copilot';
  const url = access?.mcp.url ?? '';
  const command = copilot
    ? `copilot mcp add --transport http pmx-canvas ${url}`
    : `claude mcp add --transport http pmx-canvas ${url} && claude mcp login pmx-canvas`;
  // Start opens the Amp web composer. Prefer its consent over a separate CLI login.
  const connectionId = (
    personal.find((c) => c.id === choice) ??
    personal.find((c) => c.clientOrigin === 'https://ampcode.com') ??
    personal[0]
  )?.id;
  useLayoutEffect(() => {
    // Keep the draft bound to its displayed connection while access refreshes.
    if (newTask && connectionId) choose(connectionId);
  }, [newTask, connectionId]);
  return (
    <>
      <button
        type="button"
        class="present-button task-chip"
        aria-expanded={open}
        aria-label="Use your agent"
        onClick={() => (open ? show(false) : launch(JSON.parse(slot.dataset.selection ?? '[]'), false))}
      >
        <span aria-hidden="true">✦</span>
        <span>Use your agent</span>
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
                          {clients.map((c) => (
                            <option key={c.id}>{c.name}</option>
                          ))}
                        </select>
                      </label>
                      {connectionId ? (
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
                          ) : client === 'Claude (web/desktop)' || client === 'ChatGPT' || copilot ? (
                            <>
                              <small>
                                {client === 'ChatGPT'
                                  ? 'In Plugins, reconnect the installed plugin for this URL from its Settings. Only if none exists, add PMX Canvas as a custom MCP server with OAuth (CIMD), then Create as a plugin → Install. Approve access with the account you use for this board. Your ChatGPT login can be different. Select the installed name in chat. Writes require Business or Enterprise/Edu and workspace permission.'
                                  : copilot
                                    ? 'Copy the URL. In the app open Customize → MCP, add a custom HTTP server named pmx-canvas, paste the URL and sign in to Canvas. Already configured Copilot CLI? The app uses the same server.'
                                    : 'Review the prefilled connector, keep Claude’s published identity and sign in with this Canvas account. Your Claude desktop app uses the same connection.'}
                              </small>
                              <a
                                class="task-action"
                                href={
                                  client === 'ChatGPT'
                                    ? 'https://chatgpt.com/plugins'
                                    : copilot
                                      ? copilotLauncher('ghapp://')
                                      : `https://claude.ai/customize/connectors?${new URLSearchParams({ modal: 'add-custom-connector', connectorName: 'PMX Canvas', connectorUrl: url })}`
                                }
                                target="_blank"
                                rel="noreferrer"
                              >
                                {client === 'ChatGPT'
                                  ? 'Open ChatGPT Plugins'
                                  : copilot
                                    ? 'Open GitHub Copilot app'
                                    : 'Connect in Claude'}{' '}
                                ↗
                              </a>
                              <button
                                onClick={() =>
                                  void run(async () => {
                                    await navigator.clipboard.writeText(url);
                                    say('MCP URL copied.');
                                  })
                                }
                              >
                                Copy MCP URL
                              </button>
                            </>
                          ) : (
                            <>
                              <small>Run this line in your project to add Canvas and open the OAuth sign-in.</small>
                              <code>{command}</code>
                              <button
                                onClick={() =>
                                  void run(async () => {
                                    await navigator.clipboard.writeText(command);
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
                      {copilot && (
                        <details>
                          <summary>Use VS Code or Copilot CLI</summary>
                          <div class="task-setup">
                            <a
                              href={`vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'pmx-canvas', type: 'http', url, oauth: { clientId: copilotId } }))}`}
                            >
                              Connect in VS Code ↗
                            </a>
                            <small>
                              Or run this in your terminal, then use /mcp auth pmx-canvas in Copilot CLI. Sign in if
                              prompted.
                            </small>
                            <code>{command}</code>
                            <button
                              onClick={() =>
                                void run(async () => {
                                  await navigator.clipboard.writeText(command);
                                  say('Command copied.');
                                })
                              }
                            >
                              Copy setup command
                            </button>
                          </div>
                        </details>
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
                  {board && allowed && connectionId && newTask && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(async () => {
                          // Open on the click, before the session request consumes browser user activation.
                          const tab = client === 'Amp' || copilot ? window.open('about:blank', '_blank') : null;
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
                            value={connectionId}
                            onChange={(e) => {
                              choose(e.currentTarget.value);
                              startKey.current = crypto.randomUUID();
                            }}
                          >
                            {personal.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.clientOrigin === 'https://ampcode.com' ? 'Amp web' : c.clientOrigin} ·{' '}
                                {c.id.slice(0, 6)} · {new Date(c.grantedAt).toLocaleDateString()}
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
                      <button class="primary" disabled={busy || !instruction.trim()}>
                        {`Start task in ${client}`}
                      </button>
                    </form>
                  )}
                  {board && allowed && connectionId && !newTask && (
                    <button
                      onClick={() => {
                        compose(true);
                      }}
                    >
                      New task
                    </button>
                  )}
                  {rows.filter((r) => !isPast(r)).map(renderRow)}
                  {past.length > 0 && (
                    <details>
                      <summary>Past sessions ({past.length})</summary>
                      {past.map(renderRow)}
                    </details>
                  )}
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

  function renderRow(r: Row) {
    return (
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
                <p>Send the prompt in {r.provider} to start the task.</p>
                <a class="task-action" href={r.handoff.url} target="_blank" rel="noreferrer">
                  Open {r.provider} ↗
                </a>
              </>
            ) : (
              <p>Paste the handoff into {r.provider} to start the task.</p>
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
        {isPast(r) && (
          <details>
            <summary>
              Session receipt · {r.visibleTouches.length} {r.visibleTouches.length === 1 ? 'touch' : 'touches'}
            </summary>
            {r.visibleTouches.map((t) => (
              <p key={`${t.kind}:${t.node}`}>
                {{ read: 'Read', edit: 'Edited', comment: 'Commented', delete: 'Deleted' }[t.kind]} · {t.title}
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
    );
  }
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
