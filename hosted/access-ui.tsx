import { render, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

const roles = { read: 'Can view', comment: 'Can comment', edit: 'Can edit' } as const;
type Role = keyof typeof roles;
const levels = Object.keys(roles) as Role[];
type Fields = Record<string, string>;
type Model = {
  owner: boolean;
  principal: string;
  mcp?: { url: string; auth: 'oauth' };
  line: string | null;
  boards: { id: string; name: string; level: Role }[];
  grants: { subject: string; scope: string; level: Role }[];
  people: { subject: string; enabled: number; version: string; generation: string | null }[];
  invites: {
    id: string;
    scope: string;
    level: Role;
    expires: number;
    agents: number;
    joined: string | null;
    revoked: number;
  }[];
  requests: {
    id: string;
    board: string;
    subject: string;
    current: Role | null;
    level: Role | null;
    agents: number;
    status: string;
  }[];
  tokens: { name: string; sponsor: string | null; active: boolean; version: string }[];
};
const all = 'canvas';
const roleOptions = (options = levels, selected?: Role | null) =>
  options.map((l) => (
    <option key={l} value={l} selected={selected === undefined ? undefined : l === selected}>
      {roles[l]}
    </option>
  ));
const higher = (current: Role, max: Role) => levels.slice(levels.indexOf(current) + 1, levels.indexOf(max) + 1);
function Form({ onSave, children }: { onSave: (fields: Fields) => void; children: ComponentChildren }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(Object.fromEntries(new FormData(e.currentTarget)) as Fields);
      }}
    >
      {children}
    </form>
  );
}
const button = (label: string, act: () => void, primary = false) => (
  <button type="button" class={primary ? 'primary' : ''} onClick={act}>
    {label}
  </button>
);
type Mode = 'share' | 'settings';
function Access({ mode: initialMode, board, onClose }: { mode: Mode; board: string | null; onClose: () => void }) {
  const [mode, setMode] = useState(initialMode),
    [scope, setScope] = useState(
      initialMode === 'settings' && document.documentElement.hasAttribute('data-box-owner')
        ? all
        : board
          ? `board:${board}`
          : all,
    );
  const [data, setData] = useState<Model | null>(null),
    [tab, setTab] = useState(initialMode === 'settings' ? 'People' : 'Share');
  const [role, setRole] = useState<Role>('read'),
    [days, setDays] = useState('7'),
    [agents, setAgents] = useState(false);
  const [issued, setIssued] = useState(''),
    [reference, setReference] = useState(''),
    [token, setToken] = useState(''),
    [msg, message] = useState('');
  const [question, confirm] = useState<{ title: string; body: Fields } | null>(null),
    [busy, setBusy] = useState(false);
  const lock = useRef(false),
    dialog = useRef<HTMLDialogElement>(null);
  async function refresh() {
    const res = await fetch('/access?format=json', { cache: 'no-store' });
    if (!res.ok) throw Error('Access unavailable. Sign in again.');
    setData(await res.json());
  }
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useEffect(() => {
    refresh().catch((e) => message(e.message));
  }, []);
  function reset(s: string) {
    setScope(s);
    setRole('read');
    setDays('7');
    setAgents(false);
    setIssued('');
    message('');
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      message('Copied to clipboard.');
    } catch {
      message('Select the text and copy it manually.');
    }
  }
  async function save(fields: Fields) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    message('');
    confirm(null);
    try {
      const res = await fetch(data?.owner ? '/owner/access' : '/access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PMX-Workbench': '1' },
        body: JSON.stringify(fields),
      });
      const result = await res.json();
      if (!res.ok) {
        await refresh();
        throw Error(result.error || 'Access could not be changed.');
      }
      if (result.url) {
        setIssued(result.url);
        setReference(result.reference);
        await copy(result.url);
      } else if (result.token) {
        setToken(result.token);
      } else message(fields.action === 'grant' ? 'Role saved.' : 'Access updated.');
      await refresh();
    } catch (e) {
      message(e instanceof Error ? e.message : 'Connection lost. Refresh to check access.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const selected = data?.boards.find((b) => `board:${b.id}` === scope);
  const label = (s: string) =>
    s === all ? 'All boards' : (data?.boards.find((b) => `board:${b.id}` === s)?.name ?? 'Unavailable board');
  const settings = mode === 'settings';
  const goSettings = () => {
    reset(all);
    setMode('settings');
    setTab('People');
  };
  const tabs = data?.owner
    ? settings
      ? ['People', 'Invites', 'Requests', 'Agents']
      : ['Share', 'People', 'Requests', 'Agents']
    : ['Request access', 'Connect agent'];
  const active = tabs.includes(tab) ? tab : tabs[0];
  const agentTab = active === 'Agents' || active === 'Connect agent';
  const requests = data?.requests.filter((r) => scope === all || `board:${r.board}` === scope) ?? [];
  const peopleCount =
    data &&
    new Set([data.principal, ...data.grants.filter((g) => g.scope === all || g.scope === scope).map((g) => g.subject)])
      .size;
  const title = settings
    ? 'Settings'
    : data && !data.owner
      ? 'Your access'
      : scope === all
        ? 'Share workspace'
        : 'Share board';
  const invite = (
    <div class="share-stack">
      <div>
        <small>Invite role</small>
        <div class="share-roles">
          {levels.map((l) => (
            <button
              type="button"
              key={l}
              aria-pressed={role === l}
              onClick={() => {
                setRole(l);
                setIssued('');
                message('');
              }}
            >
              {roles[l]}
            </button>
          ))}
        </div>
      </div>
      {button(
        issued ? 'Copy link again' : 'Copy invite link',
        () =>
          issued
            ? void copy(issued)
            : void save({ action: 'invite', scope, level: role, days, ...(agents ? { agents: 'yes' } : {}) }),
        true,
      )}
      {issued && <input aria-label="Invite link" readOnly value={issued} onFocus={(e) => e.currentTarget.select()} />}
      {issued && <small>Invite #{reference} · Single use</small>}
      {issued &&
        button('Create another invite', () => {
          setIssued('');
          message('');
        })}
      <details>
        <summary>
          Link options{' '}
          <small>
            {days} {days === '1' ? 'day' : 'days'} · {agents ? 'With agents' : 'No agents'}
          </small>
        </summary>
        <div class="share-stack">
          <label>
            Expires in{' '}
            <select
              value={days}
              onChange={(e) => {
                setDays(e.currentTarget.value);
                setIssued('');
              }}
            >
              {['1', '7', '30'].map((d) => (
                <option key={d} value={d}>
                  {d} {d === '1' ? 'day' : 'days'}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={agents}
              onChange={(e) => {
                setAgents(e.currentTarget.checked);
                setIssued('');
              }}
            />{' '}
            Allow agents
          </label>
          <small>One person can use this link after sign-in. Expiry stops new joins, not existing access.</small>
        </div>
      </details>
    </div>
  );
  const remove = (title: string, body: Fields) => confirm({ title, body });
  const people = data && (
    <>
      <h3>People &amp; roles</h3>
      <small>Role changes save immediately. Agent access applies across a person’s boards.</small>
      <div class="share-row">
        <b>You</b>
        <span>Owner</span>
      </div>
      {data.people
        .filter((p) => data.grants.some((g) => g.subject === p.subject && (g.scope === all || g.scope === scope)))
        .map((p) => {
          const direct = data.grants.find((g) => g.subject === p.subject && g.scope === scope),
            via = scope !== all && data.grants.find((g) => g.subject === p.subject && g.scope === all);
          return (
            <div class="share-row" key={p.subject}>
              <div class="identity">
                <b>{p.subject}</b>
                {via && <small>Via All boards: {roles[via.level]}</small>}
                <small>Agent access: {p.enabled ? 'on' : 'off'}</small>
              </div>
              {direct && (
                <select
                  aria-label={`Role for ${p.subject}`}
                  value={direct.level}
                  onChange={(e) =>
                    void save({
                      action: 'grant',
                      scope,
                      subject: p.subject,
                      previous: direct.level,
                      level: e.currentTarget.value,
                    })
                  }
                >
                  {roleOptions()}
                </select>
              )}
              {button(p.enabled ? 'Disable agents' : 'Allow agents', () => {
                const body = { action: 'toggleAgents', subject: p.subject, version: p.version };
                if (p.enabled) remove('Disable agents on all their boards?', body);
                else void save({ ...body, agents: 'yes' });
              })}
              {direct &&
                button('Remove', () =>
                  remove(
                    `Remove ${p.subject} from ${label(scope)}? ${via ? 'They keep their All boards role.' : 'Other grants are kept.'}`,
                    { action: 'revokeGrant', scope, subject: p.subject, previous: direct.level },
                  ),
                )}
            </div>
          );
        })}
      <details>
        <summary>Add person manually</summary>
        <Form onSave={(f) => void save({ ...f, action: 'grant', scope })}>
          <label>
            Person ID
            <input name="subject" required placeholder="Provider subject ID" />
          </label>
          <label>
            Role<select name="level">{roleOptions()}</select>
          </label>
          <button>Add person</button>
        </Form>
      </details>
    </>
  );
  const requestList = data && (
    <>
      <h3>{data.owner ? 'Pending requests' : 'Request access'}</h3>
      {!data.owner &&
        selected &&
        !requests.some((r) => r.board === selected.id && r.status === 'pending') &&
        (selected.level !== 'edit' || !data.line) && (
          <Form key={scope} onSave={(f) => void save({ ...f, action: 'request', board: selected.id })}>
            <label>
              Board role
              <select name="level">
                <option value="">Keep current role</option>
                {roleOptions(higher(selected.level, 'edit'))}
              </select>
            </label>
            {!data.line && (
              <label>
                <input type="checkbox" name="agents" value="yes" /> Request agent access
              </label>
            )}
            <small>Agent access applies across all your boards.</small>
            <button>Send request</button>
          </Form>
        )}
      {requests.map((r) => (
        <div class="share-request" key={r.id}>
          <b>
            {data.owner ? `${r.subject} · ` : ''}
            {label(`board:${r.board}`)}
          </b>
          <small>
            {[r.level && roles[r.level], r.agents ? 'Agent access' : ''].filter(Boolean).join(' + ')} ·{' '}
            <span>{r.status}</span>
          </small>
          {data.owner && (
            <Form onSave={(f) => void save({ ...f, action: 'approveRequest', id: r.id })}>
              <label>
                Approve as
                <select name="level">
                  <option value="">Keep current role</option>
                  {roleOptions(higher(r.current ?? 'edit', r.level ?? 'read'), r.level)}
                </select>
              </label>
              {!!r.agents && (
                <label>
                  <input type="checkbox" name="agents" value="yes" defaultChecked /> Allow agents on all boards this
                  person can access
                </label>
              )}
              <div>
                <button class="primary">Approve</button>{' '}
                {button('Deny', () => void save({ action: 'denyRequest', id: r.id }))}
              </div>
            </Form>
          )}
        </div>
      ))}
      {!requests.length && <small>No pending requests.</small>}
    </>
  );
  const connections = data?.mcp ? (
    <>
      <h3>Personal MCP connection</h3>
      <small>Connect your client with OAuth. It uses your current role on each board you can access.</small>
      <input aria-label="MCP server URL" readOnly value={data.mcp.url} />
    </>
  ) : (
    data && (
      <>
        {data.line && (
          <>
            <h3>Connect your agent</h3>
            <small>
              Paste this line to your agent, then approve its request in your browser. It acts as you on every board you
              can access.
            </small>
            <input
              readOnly
              aria-label="Agent connection line"
              value={data.line}
              onFocus={(e) => e.currentTarget.select()}
            />
            {button('Copy line', () => void copy(data.line!))}
          </>
        )}
        {(settings || !data.owner) && (
          <>
            <h3>{data.owner ? 'Agent tokens' : 'Your agents'}</h3>
            {data.tokens.map((t) => (
              <div key={t.name} class="share-row">
                <div class="identity">
                  <b>{t.name}</b>
                  <small>
                    Acts as {t.sponsor === data.principal ? 'you' : (t.sponsor ?? 'no one')} ·{' '}
                    {t.active ? 'Active' : 'Inactive'}
                  </small>
                </div>
                {button('Revoke', () =>
                  remove(`Revoke ${t.name} on every board?`, {
                    action: 'revokeToken',
                    name: t.name,
                    version: t.version,
                  }),
                )}
              </div>
            ))}
            {!data.tokens.length && <small>No connected agents.</small>}
            {data.owner && (
              <Form
                onSave={(f) =>
                  void save({
                    ...f,
                    action: 'issueToken',
                    version: data.people.find((p) => p.subject === f.sponsor)!.generation!,
                  })
                }
              >
                <label>
                  Agent name
                  <input name="name" required pattern="[a-z0-9][a-z0-9\-]{0,62}" placeholder="review-agent" />
                </label>
                <label>
                  Acts as
                  <select name="sponsor">
                    {data.people
                      .filter((p) => p.generation)
                      .map((p) => (
                        <option key={p.subject} value={p.subject} selected={p.subject === data.principal}>
                          {p.subject === data.principal ? 'You (Owner)' : p.subject}
                        </option>
                      ))}
                  </select>
                </label>
                <small>This token acts as the selected person on every board they can access.</small>
                <button>Create token</button>
              </Form>
            )}
          </>
        )}
      </>
    )
  );
  return (
    <dialog
      ref={dialog}
      class="share-dialog"
      closedby={busy || question || token ? 'closerequest' : 'any'}
      aria-label={token ? 'Copy agent token' : title}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) {
          if (token) setToken('');
          else if (question) confirm(null);
          else onClose();
        }
      }}
    >
      <fieldset disabled={busy}>
        <div class="share-head">
          <div>
            <small>{settings ? 'Workbench' : 'Access & sharing'}</small>
            <h2>{token ? 'Copy agent token' : title}</h2>
          </div>
          <button aria-label="Close access" onClick={onClose}>
            ×
          </button>
        </div>
        {token ? (
          <div class="share-body">
            <p>Copy this token now. It won’t be shown again.</p>
            <input readOnly aria-label="Agent token" value={token} onFocus={(e) => e.currentTarget.select()} />
            {button('Copy token', () => void copy(token), true)}
            {button('Done', () => {
              setToken('');
              message('');
            })}
          </div>
        ) : question ? (
          <div class="share-body">
            <h3>{question.title}</h3>
            <div>
              {button('Cancel', () => confirm(null))} {button('Confirm', () => void save(question.body), true)}
            </div>
          </div>
        ) : data ? (
          <>
            {settings && (
              <div class="share-nav">
                {document.querySelector('button[aria-label="Settings"]') &&
                  button('General', () => {
                    onClose();
                    document.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click();
                  })}
                <button aria-current="page">Access</button>
              </div>
            )}
            {(settings || active !== 'Share') && (
              <nav class="share-nav">
                {tabs.map((t) => (
                  <button
                    key={t}
                    aria-pressed={active === t}
                    onClick={() => {
                      setTab(t);
                      message('');
                    }}
                  >
                    {t}
                    {t === 'Requests' && requests.length ? ` · ${requests.length}` : ''}
                  </button>
                ))}
              </nav>
            )}
            <div class="share-body">
              {!agentTab && (
                <div class="share-scope">
                  <span class="share-scope-icon" aria-hidden="true">
                    {scope === all ? '▦' : '▣'}
                  </span>
                  <div class="identity">
                    <b>{scope === all && !data.owner ? 'Your boards' : label(scope)}</b>
                    <small>
                      {scope !== all
                        ? 'Only this board'
                        : data.owner
                          ? 'Every current and future board'
                          : data.boards.length
                            ? 'Boards shared with you'
                            : 'No shared boards'}
                    </small>
                  </div>
                  {!settings && scope !== all && data.owner && button('All boards', () => reset(all))}
                </div>
              )}
              {!agentTab && (settings || !data.owner) && (data.owner || data.boards.length > 0) && (
                <label>
                  {data.owner ? 'Specific board access' : 'Your boards'}{' '}
                  <select aria-label="Access scope" value={scope} onChange={(e) => reset(e.currentTarget.value)}>
                    {data.owner && <option value="canvas">All boards</option>}
                    {data.boards.map((b) => (
                      <option key={b.id} value={`board:${b.id}`}>
                        {b.name}
                      </option>
                    ))}
                    {data.owner &&
                      [...new Set(data.grants.map((g) => g.scope))]
                        .filter((s) => s !== all && !data.boards.some((b) => `board:${b.id}` === s))
                        .map((s) => (
                          <option key={s} value={s}>
                            Unavailable board: {s.slice(6)}
                          </option>
                        ))}
                  </select>
                  {!data.owner &&
                    selected &&
                    selected.id !== board &&
                    button('Open board', () => location.assign(`/?board=${encodeURIComponent(selected.id)}`))}
                </label>
              )}
              {active === 'Share' ? (
                invite
              ) : active === 'People' ? (
                people
              ) : agentTab ? (
                connections
              ) : active === 'Invites' ? (
                <>
                  {invite}
                  <h3>Invite links</h3>
                  <small>Links can only be copied when created. Create another invite if needed.</small>
                  {data.invites
                    .filter((i) => scope === all || scope === i.scope)
                    .map((i) => {
                      const state = i.revoked
                        ? 'Revoked'
                        : i.joined
                          ? 'Used'
                          : i.expires <= Date.now()
                            ? 'Expired'
                            : 'Active';
                      return (
                        <div class="share-row" key={i.id}>
                          <div class="identity">
                            <b>
                              {label(i.scope)} · {roles[i.level]}
                            </b>
                            <small>
                              #{i.id.slice(0, 8)} · {state} · {i.agents ? 'With agents' : 'No agents'} · Expires{' '}
                              {new Date(i.expires).toLocaleDateString()}
                              {i.joined ? ` · Joined: ${i.joined}` : ''}
                            </small>
                          </div>
                          {state === 'Active' &&
                            button('Revoke invite', () => {
                              setIssued('');
                              remove(`Revoke unused invite #${i.id.slice(0, 8)}?`, {
                                action: 'revokeInvite',
                                id: i.id,
                              });
                            })}
                        </div>
                      );
                    })}
                </>
              ) : (
                requestList
              )}
            </div>
            {!settings && data.owner && (
              <div class="share-footer">
                {active === 'Share' ? (
                  <div>
                    {['People', 'Requests', 'Agents'].map((t) =>
                      button(
                        t === 'People'
                          ? `${peopleCount} ${peopleCount === 1 ? 'person' : 'people'}`
                          : t === 'Requests' && requests.length
                            ? `Requests · ${requests.length}`
                            : t,
                        () => setTab(t),
                      ),
                    )}
                  </div>
                ) : (
                  button('Invite someone', () => setTab('Share'))
                )}
                {button('Settings · Access', goSettings)}
              </div>
            )}
          </>
        ) : (
          <p class="share-body">Loading access…</p>
        )}
        {msg && (
          <p class="share-message" role="status">
            {msg}
          </p>
        )}
      </fieldset>
    </dialog>
  );
}

const root = document.createElement('div');
document.body.append(root);
function close() {
  render(null, root);
}
function open(mode: Mode, board: string | null) {
  close();
  render(<Access mode={mode} board={board} onClose={close} />, root);
}
document.addEventListener('click', (e) => {
  const trigger = e.target instanceof Element && e.target.closest<HTMLElement>('[data-pmx-access]');
  if (trigger) open('share', trigger.dataset.board || null);
});
window.addEventListener('pmx-access-settings', () =>
  open('settings', new URLSearchParams(location.search).get('board')),
);
const url = new URL(location.href);
if (url.searchParams.get('settings') === 'access') {
  open('settings', url.searchParams.get('board'));
  if (url.searchParams.has('board') || document.documentElement.hasAttribute('data-box-owner')) {
    url.searchParams.delete('settings');
    history.replaceState(null, '', url);
  }
}
window.addEventListener('pagehide', close);
