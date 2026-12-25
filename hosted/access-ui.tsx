import { render, type ComponentChildren } from 'preact';
import { Comments } from './comments.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

const roles = { read: 'Can view', comment: 'Can comment', edit: 'Can edit' } as const;
type Role = keyof typeof roles;
const levels = Object.keys(roles) as Role[];
type Fields = Record<string, string>;
type Model = {
  owner: boolean;
  manage: boolean; // The owner or an admin.
  principal: string;
  line?: string | null; // Plain self-hosted servers signal policy here; never display the pairing line.
  mcp?: { url: string; auth: 'oauth' };
  myAgentPolicy?: { enabled: boolean; version: string };
  board: { id: string; role: Role } | null;
  connections: {
    id: string;
    version: string;
    clientLabel: string;
    clientOrigin: string;
    subjectLabel: string;
    grantedAt: number;
    lastUsedAt: number | null;
    state: string;
    canDisconnect: boolean;
  }[];
  boards: { id: string; name: string; level: Role | null }[];
  grants: { subject: string; scope: string; level: Role }[];
  people: {
    subject: string;
    label: string;
    owner: boolean;
    admin: boolean;
    enabled: number;
    version: string;
  }[];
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
    label: string;
    current: Role | null;
    level: Role | null;
    agents: number;
    status: string;
  }[];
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
const sections = { people: 'People', connections: 'Connections', requests: 'Requests' } as const;
type Section = keyof typeof sections;
function Access({
  mode,
  board,
  section,
  onClose,
}: {
  mode: Mode;
  board: string | null;
  section?: Section;
  onClose: () => void;
}) {
  const [scope, setScope] = useState(board ? `board:${board}` : all);
  const [manualSubject, setManualSubject] = useState('');
  const [data, setData] = useState<Model | null>(null),
    [tab, setTab] = useState(section ? sections[section] : mode === 'settings' ? 'People' : 'Share');
  const [role, setRole] = useState<Role>('read'),
    [days, setDays] = useState('7'),
    [agents, setAgents] = useState(false);
  const [issued, setIssued] = useState(''),
    [reference, setReference] = useState(''),
    [msg, message] = useState('');
  const [question, confirm] = useState<{ title: string; body: Fields } | null>(null),
    [busy, setBusy] = useState(false);
  const lock = useRef(false),
    dialog = useRef<HTMLDialogElement>(null);
  async function refresh() {
    const query = new URLSearchParams({ format: 'json' });
    if (board) query.set('board', board);
    let res = await fetch(`/access?${query}`, { cache: 'no-store' });
    if (board && res.status === 404) {
      res = await fetch('/access?format=json', { cache: 'no-store' });
      setScope(all);
      setTab('Connections');
    }
    if (!res.ok) {
      setData(null);
      throw Error('Access unavailable. Sign in again.');
    }
    const model: Model = await res.json();
    if (!model.manage && !model.board && !model.boards.length) setTab('Connections');
    // A removed admin may have been looking at a scope they can no longer choose.
    if (!model.manage) {
      const allowed = (s: string) => model.boards.some((b) => `board:${b.id}` === s);
      setScope((s) => [s, `board:${board}`].find(allowed) ?? all);
    }
    setData(model);
  }
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useEffect(() => {
    refresh().catch((e) => message(e.message));
  }, []);
  // An admin can be removed while this dialog is open. Drop the management view then, without waiting for a click.
  useEffect(() => {
    if (!data?.manage || data.owner) return;
    const timer = setInterval(async () => {
      const res = await fetch('/access?format=json', { cache: 'no-store' }).catch(() => null);
      if (!res || res.status >= 500 || (res.ok && (await res.json()).manage)) return;
      clearInterval(timer);
      confirm(null);
      setIssued('');
      await refresh().then(
        () => message('You’re no longer an admin.'),
        (e) => message(e.message),
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [data?.manage, data?.owner]);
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
      if (!res.ok) {
        await refresh();
        if (res.status === 403) throw Error('Permission denied. Check your current access.');
        if (res.status === 409) throw Error('Access changed. Check the updated row before trying again.');
        throw Error((await res.json()).error || 'Access could not be changed.');
      }
      const result = await res.json();
      if (result.url) {
        setIssued(result.url);
        setReference(result.reference);
        await copy(result.url);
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
  const goSettings = (section: Section) =>
    window.dispatchEvent(
      new CustomEvent('pmx-access-settings', { detail: { boardId: selected?.id ?? null, section } }),
    );
  const tabs = settings
    ? data?.manage
      ? ['People', 'Invites', 'Requests']
      : ['Requests']
    : [data?.manage ? 'Share' : 'Request access'];
  if (settings && data?.mcp) tabs.push('Connections');
  const active = tabs.includes(tab) ? tab : tabs[0];
  const connectionsTab = active === 'Connections';
  const agentsEnabled = data?.myAgentPolicy?.enabled ?? Boolean(data?.line);
  const requests = data?.requests.filter((r) => scope === all || `board:${r.board}` === scope) ?? [];
  // Admin applies to the whole workspace, so All boards lists admins whose only role is on one board.
  const listed =
    data?.people.filter(
      (p) =>
        (p.admin && scope === all) ||
        data.grants.some((g) => g.subject === p.subject && (g.scope === all || g.scope === scope)),
    ) ?? [];
  const peopleCount = listed.filter((p) => !p.owner).length + 1;
  const title = settings
    ? 'Settings'
    : data && !data.manage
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
          <small>
            Allow agents applies across a new invitee’s boards. It doesn’t connect a client. Expiry stops new joins, not
            existing access.
          </small>
        </div>
      </details>
    </div>
  );
  const remove = (title: string, body: Fields) => confirm({ title, body });
  const policyControl = (subject: string, policy: { enabled: number | boolean; version: string }, person = 'you') => (
    <button
      type="button"
      aria-pressed={!!policy.enabled}
      onClick={() => {
        const body = { action: 'toggleAgents', subject, version: policy.version };
        if (policy.enabled)
          remove(`Disable agents for ${person} across all boards? Existing connections will stop working.`, body);
        else void save({ ...body, agents: 'yes' });
      }}
    >
      Allow agents
    </button>
  );
  const people = data && (
    <>
      <h3>People &amp; roles</h3>
      <small>Role changes save immediately. Agent access applies across a person’s boards.</small>
      <div class="share-row">
        <div class="identity">
          <b>{data.owner ? 'You (Owner)' : data.people.find((p) => p.owner)?.label}</b>
          {!data.owner && <small>Owner</small>}
          {data.owner && data.myAgentPolicy && <small>Agent access: {data.myAgentPolicy.enabled ? 'on' : 'off'}</small>}
        </div>
        {data.owner && data.myAgentPolicy && policyControl(data.principal, data.myAgentPolicy)}
      </div>
      {listed.map((p) => {
        const direct = data.grants.find((g) => g.subject === p.subject && g.scope === scope),
          via = scope !== all && data.grants.find((g) => g.subject === p.subject && g.scope === all);
        return (
          <div class="share-row" key={p.subject}>
            <div class="identity">
              <b>
                {p.label}
                {p.subject === data.principal && !p.owner ? ' (You)' : ''}
              </b>
              {via && <small>Via All boards: {roles[via.level]}</small>}
              <small>
                {p.admin && 'Admin · '}Agent access: {p.enabled ? 'on' : 'off'}
              </small>
            </div>
            {direct && (
              <select
                aria-label={`Role for ${p.label}`}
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
            {policyControl(p.subject, p, p.label)}
            {data.owner &&
              !p.owner &&
              (p.admin
                ? button('Remove admin', () =>
                    remove(
                      `Remove ${p.label} as admin? They stop managing access immediately and keep their board roles. Unused invites they created are revoked.`,
                      { action: 'setAdmin', subject: p.subject },
                    ),
                  )
                : button('Make admin', () =>
                    confirm({
                      title: `Make ${p.label} an admin? They can invite and remove people, change any board role including their own, and manage everyone’s agents except yours. Only you can add or remove admins.`,
                      body: { action: 'setAdmin', subject: p.subject, admin: 'yes' },
                    }),
                  ))}
            {direct &&
              button('Remove', () =>
                remove(
                  `Remove ${p.label} from ${label(scope)}? ${via ? 'They keep their All boards role.' : 'Other grants are kept.'}${p.admin && data.grants.filter((g) => g.subject === p.subject).length === 1 ? ' This is their last role, so they also stop being an admin.' : ''}`,
                  { action: 'revokeGrant', scope, subject: p.subject, previous: direct.level },
                ),
              )}
          </div>
        );
      })}
      <details>
        <summary>Add person manually</summary>
        <Form key={`${scope}:${data.grants.length}`} onSave={(f) => void save({ ...f, action: 'grant', scope })}>
          <label>
            Person ID
            <input
              name="subject"
              required
              placeholder="Provider subject ID"
              onInput={(e) => setManualSubject(e.currentTarget.value)}
            />
          </label>
          <label>
            Role<select name="level">{roleOptions()}</select>
          </label>
          <label>
            <input key={manualSubject} type="checkbox" name="agents" value="yes" /> Allow agents
          </label>
          <small>Applies across all boards for new people. Existing teammates keep their agent setting.</small>
          <button>Add person</button>
        </Form>
      </details>
    </>
  );
  const requestList = data && (
    <>
      <h3>{data.manage ? 'Pending requests' : 'Request access'}</h3>
      {!data.manage &&
        selected?.level &&
        !requests.some((r) => r.board === selected.id && r.status === 'pending') &&
        (selected.level !== 'edit' || !agentsEnabled) && (
          <Form key={scope} onSave={(f) => void save({ ...f, action: 'request', board: selected.id })}>
            <label>
              Board role
              <select name="level">
                <option value="">Keep current role</option>
                {roleOptions(higher(selected.level, 'edit'))}
              </select>
            </label>
            {!agentsEnabled && (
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
            {data.manage ? `${r.label} · ` : ''}
            {label(`board:${r.board}`)}
          </b>
          <small>
            {[r.level && roles[r.level], r.agents ? 'Agent access' : ''].filter(Boolean).join(' + ')} ·{' '}
            <span>{r.status}</span>
          </small>
          {data.manage && (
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
  const connections = data?.mcp && (
    <>
      <h3>Connected clients</h3>
      <small>
        Each connection is one person’s OAuth consent for one client. Disconnecting it leaves other clients and board
        roles unchanged.
      </small>
      <label htmlFor="access-mcp-url">MCP server URL</label>
      <input id="access-mcp-url" readOnly value={data.mcp.url} onFocus={(e) => e.currentTarget.select()} />
      {button('Copy server URL', () => void copy(data.mcp!.url))}
      <small>Your Allow agents policy is {agentsEnabled ? 'on' : 'off'} across your boards.</small>
      {data.connections.map((c) => (
        <div class="share-row" key={c.id}>
          <div class="identity">
            <b>{c.clientLabel}</b>
            <small>{c.clientOrigin}</small>
            <small>
              {c.subjectLabel} · {c.state}
            </small>
            <small>Granted: {new Date(c.grantedAt).toLocaleString()}</small>
            <small>Last used: {c.lastUsedAt === null ? 'Never' : new Date(c.lastUsedAt).toLocaleString()}</small>
          </div>
          {c.canDisconnect &&
            button('Disconnect', () =>
              remove(`Disconnect ${c.clientLabel} (${c.clientOrigin}) for ${c.subjectLabel}?`, {
                action: 'disconnectClient',
                id: c.id,
                version: c.version,
              }),
            )}
        </div>
      ))}
      {!data.connections.length && <small>No connected clients.</small>}
    </>
  );
  return (
    <dialog
      ref={dialog}
      class="share-dialog"
      closedby={busy || question ? 'closerequest' : 'any'}
      aria-label={title}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) {
          if (question) confirm(null);
          else onClose();
        }
      }}
    >
      <fieldset disabled={busy}>
        <div class="share-head">
          <div>
            <small>{settings ? 'Workbench' : 'Access & sharing'}</small>
            <h2>{title}</h2>
          </div>
          <button aria-label="Close access" onClick={onClose}>
            ×
          </button>
        </div>
        {question ? (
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
            {settings && (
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
              {!connectionsTab && (
                <div class="share-scope">
                  <span class="share-scope-icon" aria-hidden="true">
                    {scope === all ? '▦' : '▣'}
                  </span>
                  <div class="identity">
                    <b>{scope === all && !data.manage ? 'Your boards' : label(scope)}</b>
                    <small>
                      {scope !== all
                        ? 'Only this board'
                        : data.manage
                          ? 'Every current and future board'
                          : data.boards.length
                            ? 'Boards shared with you'
                            : 'No shared boards'}
                    </small>
                  </div>
                  {!settings && scope !== all && data.manage && button('All boards', () => reset(all))}
                </div>
              )}
              {!connectionsTab && (settings || !data.manage) && (data.manage || data.boards.length > 0) && (
                <label>
                  {data.manage ? 'Specific board access' : 'Your boards'}{' '}
                  <select aria-label="Access scope" value={scope} onChange={(e) => reset(e.currentTarget.value)}>
                    {data.manage && <option value="canvas">All boards</option>}
                    {data.boards.map((b) => (
                      <option key={b.id} value={`board:${b.id}`}>
                        {b.name}
                      </option>
                    ))}
                    {data.manage &&
                      [...new Set(data.grants.map((g) => g.scope))]
                        .filter((s) => s !== all && !data.boards.some((b) => `board:${b.id}` === s))
                        .map((s) => (
                          <option key={s} value={s}>
                            Unavailable board: {s.slice(6)}
                          </option>
                        ))}
                  </select>
                  {!data.manage &&
                    selected &&
                    selected.id !== board &&
                    button('Open board', () => location.assign(`/?board=${encodeURIComponent(selected.id)}`))}
                </label>
              )}
              {active === 'Share' ? (
                invite
              ) : active === 'People' ? (
                people
              ) : connectionsTab ? (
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
            {!settings && (
              <div class="share-footer">
                {data.manage &&
                  button(`${peopleCount} ${peopleCount === 1 ? 'person' : 'people'}`, () => goSettings('people'))}
                {data.manage &&
                  button(requests.length ? `Requests · ${requests.length}` : 'Requests', () => goSettings('requests'))}
                {data.mcp && (
                  <>
                    <small>Each person connects their own MCP client with OAuth.</small>
                    {button('Manage connections', () => goSettings('connections'))}
                  </>
                )}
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
function open(mode: Mode, board: string | null, section?: Section) {
  close();
  render(<Access mode={mode} board={board} section={section} onClose={close} />, root);
}
document.addEventListener('click', (e) => {
  const trigger = e.target instanceof Element && e.target.closest<HTMLElement>('[data-pmx-access]');
  if (trigger) open('share', trigger.dataset.board || null);
});
window.addEventListener('pmx-access-settings', (e) => {
  const detail = (e as CustomEvent<{ boardId: string | null; section: Section }>).detail;
  open('settings', detail ? detail.boardId : new URLSearchParams(location.search).get('board'), detail?.section);
});
window.addEventListener('pmx-comments', () => {
  const board = new URLSearchParams(location.search).get('board');
  if (root.querySelector('.comments-panel')) close();
  else if (board) render(<Comments board={board} close={close} />, root);
});
const url = new URL(location.href);
if (url.searchParams.get('settings') === 'access') {
  open('settings', url.searchParams.get('board'));
  if (url.searchParams.has('board') || document.documentElement.hasAttribute('data-box-owner')) {
    url.searchParams.delete('settings');
    history.replaceState(null, '', url);
  }
}
window.addEventListener('pagehide', close);
window.addEventListener('pmx-board-navigation', close);
