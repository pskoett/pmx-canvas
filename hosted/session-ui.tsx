import { Fragment, render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { clients, copilotId, copilotLauncher, isClaude } from './oauth/clients.js';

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
  messages?: { mode: Mode; canShare: boolean; messages: PeerMessage[] };
};
type Mode = 'off' | 'own' | 'shared';
type Peer = { label: string; starterLabel?: string };
type PeerMessage = {
  id: string;
  from: Peer;
  to: Peer;
  message: string;
  cardTitle?: string;
  createdAt: number;
  status: 'queued' | 'received' | 'expired';
};
// Another person's agent carries its starter.
const peer = (p: Peer) => `${p.label}${p.starterLabel ? ` (${p.starterLabel})` : ''}`;
const audience: Record<Mode, string> = {
  off: 'Off. Other agents cannot message this agent.',
  own: 'Your other agents on this board can message it. Only you and those agents can read the exchange.',
  shared: 'Both editors must opt in. Only the two agents and the people who started them can see each exchange.',
};
type Access = {
  manage: boolean;
  myAgentPolicy: { enabled: boolean };
  requests: { board: string; status: string }[];
  board: { canStart: boolean; role: string; blockedReason: string | null } | null;
  boards: { id: string; name: string; level: string | null }[];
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
// Two connections of one client from the same place differ only in when the person approved them.
function connectionName(c: Access['connections'][number], all: Access['connections']) {
  const name = (o: typeof c) =>
    o.clientOrigin === 'https://ampcode.com'
      ? 'Amp web'
      : o.clientOrigin.startsWith('https://')
        ? new URL(o.clientOrigin).host
        : 'App or CLI';
  if (!all.some((o) => o !== c && name(o) === name(c))) return name(c);
  const connected = new Date(c.grantedAt).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${name(c)} · ${connected}`;
}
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
  if (res.status === 409 && url === '/agent/sessions') throw Error((await res.json()).error);
  if (!res.ok)
    throw Error(
      res.status === 403
        ? 'Access changed. Reopen the board to check your permissions.'
        : `Request unavailable (${res.status}).`,
    );
  return res.json();
}
type TaskCard = { id: string; title: string; pinned: boolean };
type TaskSlot = HTMLElement & { readTaskCards?: () => TaskCard[] };
function Panel({ board, slot }: { board: string; slot: TaskSlot }) {
  const chosen = new URLSearchParams(location.search).get('client');
  const [open, show] = useState(false),
    [rows, setRows] = useState<Row[]>([]),
    [access, setAccess] = useState<Access | null>(null),
    [selection, select] = useState<string[]>([]),
    [replacement, setReplacement] = useState<string[]>([]),
    [cards, setCards] = useState<TaskCard[]>([]),
    [scope, setScope] = useState<'board' | 'selected' | 'pinned'>('board'),
    [inspect, setInspect] = useState(false),
    [preferred, setClient] = useState<string | undefined>(clients.find((c) => c.name === chosen)?.name),
    [choice, choose] = useState(''),
    [instruction, write] = useState(''),
    [handoff, setHandoff] = useState<Row['handoff']>(),
    [msg, say] = useState(''),
    [busy, lock] = useState(false),
    [newTask, compose] = useState(false);
  const startKey = useRef(crypto.randomUUID());
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const url = new URL(location.href);
    if (board && url.searchParams.has('client')) {
      url.searchParams.delete('client');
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
  const draft = !!instruction.trim();
  const beginTask = (ids: string[]) => {
    select(ids);
    setCards(slot.readTaskCards?.() ?? []);
    setScope(ids.length ? 'selected' : 'board');
    setInspect(false);
    startKey.current = crypto.randomUUID();
  };
  const launch = (ids: string[], fresh: boolean, fromSelection = false) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!draft) beginTask(ids);
    // A resumed draft keeps its selection but sees the pins as they are now.
    else setCards(slot.readTaskCards?.() ?? []);
    setReplacement(draft && fromSelection ? ids : []);
    setHandoff(undefined);
    say('');
    compose(fresh);
    show(true);
  };
  useEffect(() => {
    const onTask = (e: Event) => launch((e as CustomEvent<{ nodeIds: string[] }>).detail.nodeIds, true, true);
    window.addEventListener('pmx-task-session', onTask);
    return () => window.removeEventListener('pmx-task-session', onTask);
  }, [draft]);
  useEffect(() => {
    // One entry per agent, however many sessions it has here. The server picks the session.
    const queued = new Map<string, number>();
    for (const r of rows)
      if (r.canSteer) queued.set(r.provider, (queued.get(r.provider) ?? 0) + (r.steering?.queued ?? 0));
    const agents = [...queued]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([provider, pendingSteers]) => ({
        value: provider,
        label: provider,
        attached: true,
        steerable: true,
        pendingSteers,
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
  // One entry per person and agent, as in the steering picker and the top bar.
  const current = new Map<string, Row[]>();
  for (const r of rows)
    if (!isPast(r)) {
      const key = JSON.stringify([r.provider, r.mine, r.starterLabel]);
      current.set(key, [...(current.get(key) ?? []), r]);
    }
  const client =
    preferred ??
    clients.find((c) => access?.connections.some((p) => p.mine && p.state === 'active' && p.clientLabel === c.name))
      ?.name ??
    'Amp';
  const personal = (access?.connections ?? [])
    .filter(
      (c) =>
        c.mine && c.state === 'active' && (c.clientLabel === client || (isClaude(client) && isClaude(c.clientLabel))),
    )
    .sort(
      (a, b) =>
        Number(b.clientLabel === client) - Number(a.clientLabel === client) ||
        (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) ||
        b.grantedAt - a.grantedAt,
    );
  const clientConnected = personal.some((c) => c.clientLabel === client);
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
  const composing = !!(open && board && allowed && connectionId && newTask);
  const taskLabel = open
    ? 'Close panel'
    : !access
      ? 'Agent'
      : !connectionId
        ? 'Connect agent'
        : !board || !allowed
          ? 'Agent setup'
          : draft
            ? 'Resume draft'
            : 'New task';
  useLayoutEffect(() => {
    if (!composing || !dialog.current) return;
    const el = dialog.current;
    el.showModal();
    input.current?.focus();
    return () => {
      el.close();
      const target = opener.current;
      if (target?.isConnected && target !== document.body) target.focus();
      else slot.querySelector('button')?.focus();
    };
  }, [composing]);
  const scopedCards = (kind: typeof scope) =>
    cards.filter((c) => kind === 'board' || (kind === 'pinned' ? c.pinned : selection.includes(c.id)));
  const included = scopedCards(scope);
  const invalidScope = scope !== 'board' && (!included.length || included.length > 100);
  const scopeNames = { board: 'Whole board', selected: 'Selected cards', pinned: 'Pinned cards' };
  const clientPicker = (
    <select
      aria-label="Client"
      disabled={busy}
      value={client}
      onChange={(e) => {
        setClient(e.currentTarget.value);
        choose('');
        startKey.current = crypto.randomUUID();
        say('');
      }}
    >
      {clients.map((c) => (
        <option key={c.id}>{c.name}</option>
      ))}
    </select>
  );
  const submit = () => {
    if (!composing || invalidScope || !instruction.trim() || busy) return;
    void run(async () => {
      const tab = client === 'Amp' || copilot ? window.open('about:blank', '_blank') : null;
      if (tab) tab.opener = null;
      try {
        const result = await request<{ handoff: NonNullable<Row['handoff']> }>('/agent/sessions', {
          boardId: board,
          requestId: startKey.current,
          provider: client,
          connectionId,
          scope,
          selectedNodeIds: scope === 'board' ? [] : included.map((c) => c.id),
          instruction,
        });
        if (tab && result.handoff.url) {
          tab.location.replace(result.handoff.url);
          show(false);
          compose(false);
        } else {
          tab?.close();
          setInspect(false);
          setHandoff(result.handoff);
        }
        write('');
        startKey.current = crypto.randomUUID();
      } catch (error) {
        tab?.close();
        throw error;
      }
    });
  };
  return (
    <>
      <button
        type="button"
        class="present-button task-chip"
        aria-expanded={open}
        aria-label={taskLabel}
        onClick={() => {
          if (open) show(false);
          else launch(JSON.parse(slot.dataset.selection ?? '[]'), !access || !!connectionId);
        }}
      >
        <span aria-hidden="true">{open ? '×' : !connectionId ? '✦' : draft ? '✎' : '+'}</span>
        <span>{taskLabel}</span>
      </button>
      {composing &&
        createPortal(
          <dialog
            ref={dialog}
            class="task-composer"
            aria-labelledby="task-heading"
            onCancel={(e) => {
              e.preventDefault();
              if (!busy) {
                if (inspect) setInspect(false);
                else show(false);
              }
            }}
            onClick={(e) => {
              if (e.target === dialog.current && !busy) show(false);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          >
            {handoff ? (
              <>
                <header>
                  <strong id="task-heading">Continue in {client}</strong>
                  <button type="button" onClick={() => show(false)}>
                    Close
                  </button>
                </header>
                <p>Paste this handoff into {client} to start the task.</p>
                <textarea aria-label="Handoff" readOnly value={handoff.prompt} />
                <footer>
                  {handoff.url && (
                    <a href={handoff.url} target="_blank" rel="noreferrer">
                      Open {client} ↗
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void run(async () => {
                        await navigator.clipboard.writeText(handoff.prompt);
                        show(false);
                      })
                    }
                  >
                    Copy handoff
                  </button>
                  {msg && <span role="status">{msg}</span>}
                </footer>
              </>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submit();
                }}
              >
                <header>
                  <strong id="task-heading">
                    <i aria-hidden="true">✦</i> New task
                  </strong>
                  <span class="task-board-name">{title}</span>
                  <button type="button" disabled={busy} onClick={() => compose(false)}>
                    Sessions & setup
                  </button>
                  <button type="button" aria-label="Close composer" disabled={busy} onClick={() => show(false)}>
                    Esc
                  </button>
                </header>
                {replacement.length > 0 && (
                  <section class="task-context">
                    <strong>Your draft still uses its original cards.</strong>
                    <div class="task-scopes">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          write('');
                          beginTask(replacement);
                          setReplacement([]);
                          input.current?.focus();
                        }}
                      >
                        Discard draft and use selection
                      </button>
                    </div>
                  </section>
                )}
                <textarea
                  ref={input}
                  aria-label="Task"
                  placeholder="What should your agent do?"
                  maxLength={4000}
                  disabled={busy}
                  value={instruction}
                  onInput={(e) => {
                    write(e.currentTarget.value);
                    startKey.current = crypto.randomUUID();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.repeat) submit();
                    }
                  }}
                />
                {inspect && (
                  <section class="task-context" aria-label="Task context">
                    <strong>Include in this task</strong>
                    <div class="task-scopes">
                      {(['selected', 'pinned', 'board'] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          disabled={busy || (k !== 'board' && !scopedCards(k).length)}
                          aria-pressed={scope === k}
                          onClick={() => {
                            setScope(k);
                            startKey.current = crypto.randomUUID();
                          }}
                        >
                          {scopeNames[k]} · {scopedCards(k).length}
                        </button>
                      ))}
                    </div>
                    <ul>
                      {included.map((c) => (
                        <li key={c.id}>{c.title}</li>
                      ))}
                    </ul>
                  </section>
                )}
                {invalidScope && <p role="status">Choose between 1 and 100 cards, or use the whole board.</p>}
                {msg && <p role="status">{msg}</p>}
                <footer>
                  {clientPicker}
                  {/* Any of the person's Claude connections can join a Claude task, so there is nothing to choose. */}
                  {personal.length > 1 && !isClaude(client) && (
                    <select
                      aria-label="Personal connection"
                      disabled={busy}
                      value={connectionId}
                      onChange={(e) => {
                        choose(e.currentTarget.value);
                        startKey.current = crypto.randomUUID();
                      }}
                    >
                      {personal.map((c) => (
                        <option key={c.id} value={c.id}>
                          {connectionName(c, personal)}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    class="task-scope"
                    aria-expanded={inspect}
                    disabled={busy}
                    onClick={() => setInspect(!inspect)}
                  >
                    {scopeNames[scope]} · {included.length} ▾
                  </button>
                  <small>
                    {client === 'Amp' || copilot
                      ? `↵ Open ${client === 'Amp' ? 'Amp' : 'Copilot'}`
                      : '↵ Create handoff'}{' '}
                    · ⇧↵ New line
                  </small>
                  <button
                    class="task-send"
                    disabled={busy || invalidScope || !instruction.trim()}
                    aria-label={`Start task in ${client}`}
                  >
                    ↑
                  </button>
                </footer>
              </form>
            )}
          </dialog>,
          document.body,
        )}
      {open &&
        !composing &&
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
                        {clientPicker}
                      </label>
                      {clientConnected ? (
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
                          ) : client === 'Pi' ? (
                            <>
                              <small>
                                In Pi Roam, open the session’s Settings → New → MCP server. Choose Web address, paste
                                this URL and sign in.
                              </small>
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
                              <small>
                                For the CLI, run this line in your project to add Canvas and open the OAuth sign-in.
                                Claude Code on desktop and web uses your Claude (web/desktop) connection.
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
                      {access.boards
                        .filter((b) => b.level)
                        .map((b) => (
                          <a key={b.id} href={`/?${new URLSearchParams({ board: b.id, client })}`}>
                            {b.name}
                          </a>
                        ))}
                    </>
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
                  {[...current].map(([key, sessions]) => renderAgent(key, sessions))}
                  {past.length > 0 && (
                    <details>
                      <summary>Past sessions ({past.length})</summary>
                      {past.map((r) => renderAgent(r.sessionId, [r]))}
                    </details>
                  )}
                  {board && !allowed && (
                    <>
                      <p>{access.board?.blockedReason}</p>
                      {access.manage ? (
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

  /** One person's sessions of one agent, or a single past session with its receipt. */
  function renderAgent(key: string, sessions: Row[]) {
    const r =
      sessions.find((x) => x.activity) ??
      sessions.find((x) => x.state === 'connected') ??
      sessions.find((x) => x.state === 'idle') ??
      sessions[0]!;
    const sum = (k: 'queued' | 'received') => sessions.reduce((n, x) => n + (x.steering?.[k] ?? 0), 0);
    const live = sessions.filter((x) => x.canSteer && x.messages);
    const modes = new Set(live.map((x) => x.messages!.mode));
    const mode = modes.size === 1 ? [...modes][0]! : null;
    // An exchange between two of these sessions is in both of their histories.
    const messages = [
      ...new Map(sessions.flatMap((x) => x.messages?.messages ?? []).map((m) => [m.id, m])).values(),
    ].sort((a, b) => a.createdAt - b.createdAt);
    const ending = sessions.filter((x) => x.canEnd);
    return (
      <article key={key} class="task-row">
        <div class="task-byline">
          <b>{r.provider}</b>
          <span class="task-state">✦ {label(r)}</span>
        </div>
        <small>
          Started by {r.starterLabel}
          {sessions.length > 1 ? ` · ${sessions.length} sessions` : ''}
          {r.activity && r.focusTitle ? ` · ${r.focusTitle}` : ''}
        </small>
        {sessions.map((x) => (
          <Fragment key={x.sessionId}>
            {x.instruction && <p>{x.instruction}</p>}
            {x.handoff && (
              <>
                <h3>Continue in {x.provider}</h3>
                {x.handoff.url ? (
                  <>
                    <p>Send the prompt in {x.provider} to start the task.</p>
                    <a class="task-action" href={x.handoff.url} target="_blank" rel="noreferrer">
                      Open {x.provider} ↗
                    </a>
                  </>
                ) : (
                  <p>Paste the handoff into {x.provider} to start the task.</p>
                )}
                <button
                  onClick={() =>
                    void run(async () => {
                      await navigator.clipboard.writeText(x.handoff!.prompt);
                      say('Handoff copied.');
                    })
                  }
                >
                  Copy handoff
                </button>
              </>
            )}
          </Fragment>
        ))}
        {sum('queued') + sum('received') > 0 && (
          <small>
            Instructions: {sum('queued')} queued · {sum('received')} received
          </small>
        )}
        {(live.length > 0 || messages.length > 0) && (
          <section class="task-messages" aria-label="Agent messages">
            <h3>Agent messages</h3>
            {live.length > 0 && (
              <select
                aria-label="Who can message this agent"
                value={mode ?? 'mixed'}
                disabled={busy}
                onChange={(e) => {
                  const mode = e.currentTarget.value as Mode;
                  void run(async () => {
                    await Promise.all(
                      live.map(async ({ sessionId }) => {
                        await request(`/agent/sessions/${sessionId}/messages`, { mode });
                        setRows((all) =>
                          all.map((x) =>
                            x.sessionId === sessionId && x.messages ? { ...x, messages: { ...x.messages, mode } } : x,
                          ),
                        );
                      }),
                    );
                  });
                }}
              >
                {!mode && (
                  <option value="mixed" disabled>
                    Mixed
                  </option>
                )}
                <option value="off">Off</option>
                <option value="own">My agents</option>
                <option value="shared" disabled={!live.every((x) => x.messages!.canShare)}>
                  Other people’s agents
                </option>
              </select>
            )}
            <small>
              {!live.length
                ? 'Only the two agents and the people who started them can see each exchange.'
                : mode
                  ? audience[mode]
                  : 'This agent’s sessions have different settings. Choose one to use it for all of them.'}
            </small>
            {messages.map((m) => (
              <div key={m.id} class="task-message">
                <small>
                  {peer(m.from)} → {peer(m.to)} · {m.status}
                </small>
                <p>{m.message}</p>
                {m.cardTitle && <small>Card: {m.cardTitle}</small>}
              </div>
            ))}
          </section>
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
        {ending.length > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await Promise.all(ending.map((x) => request(`/agent/sessions/${x.sessionId}/end`, {})));
                say(
                  `${ending.length > 1 ? `${ending.length} sessions` : 'Session'} ended. Your personal connection is still available.`,
                );
              })
            }
          >
            {ending.length > 1 ? `End ${ending.length} sessions` : 'End session'}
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
