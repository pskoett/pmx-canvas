import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { type boardGrants, isScope } from './grants.js';
import { acceptsPrincipal, type OwnerConfig } from './oidc.js';
import type { writerStore } from './writers.js';
import { roles, type agentConnect } from './agent-connect.js';
import script from './owner-access.js.txt' with { type: 'text' };

const headers = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
const text = z.string().min(1);
const level = z.enum(['read', 'comment', 'edit']);
const agentOption = z.literal('yes').optional();
const upgrade = z.enum(['', 'comment', 'edit']);
const mutation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('grant'), subject: text, scope: text, level, previous: level.optional() }),
  z.strictObject({ action: z.literal('revokeGrant'), subject: text, scope: text, previous: level }),
  z.strictObject({
    action: z.literal('invite'),
    scope: text,
    level,
    days: z.enum(['1', '7', '30']),
    agents: agentOption,
  }),
  z.strictObject({ action: z.literal('toggleAgents'), subject: text, version: text, agents: agentOption }),
  z.strictObject({ action: z.literal('request'), board: text, level: upgrade, agents: agentOption }),
  z.strictObject({ action: z.literal('approveRequest'), id: z.uuid(), level: upgrade, agents: agentOption }),
  z.strictObject({ action: z.literal('denyRequest'), id: z.uuid() }),
  z.strictObject({ action: z.literal('revokeInvite'), id: z.uuid() }),
  z.strictObject({ action: z.literal('revokeToken'), name: text, version: text }),
]);
const h = Bun.escapeHTML;
const input = (name: string, value: string) => `<input type="hidden" name="${name}" value="${h(value)}">`;
const levelSelect = (current: string | null, label: string) =>
  `<select name="level" aria-label="${h(label)}">${level.options.map((l) => `<option value="${l}"${l === current ? ' selected' : ''}>${roles[l]}</option>`).join('')}</select>`;
const css = `html,body{height:auto;min-height:100%;overflow:auto}main{max-width:800px;margin:auto;padding:24px;overflow-wrap:anywhere}
nav{display:flex;gap:24px;border-bottom:1px solid var(--c-line)}nav a{padding:8px 0;text-decoration:none}nav [aria-current]{border-bottom:2px solid var(--c-accent);color:var(--c-text);font-weight:bold}
summary{cursor:pointer}details>a{display:block;padding:6px 0}.row small{display:block;font-weight:normal;color:var(--c-muted)}[hidden]{display:none!important}
section,dialog{background:var(--c-panel);color:inherit;border:1px solid var(--c-line);border-radius:var(--radius);padding:20px;margin:16px 0}
dialog{margin:auto;width:min(500px,90vw)}dialog::backdrop{background:var(--c-shadow-heavy)}
h1{font-size:24px;margin:16px 0}h2{font-size:18px}p{margin:8px 0;color:var(--c-muted)}
form,.row{display:flex;align-items:end;gap:8px;flex-wrap:wrap;margin:12px 0}label{display:grid;gap:4px;max-width:100%}
input,select,button{font:inherit;color:inherit;background:var(--c-panel-soft);padding:6px 10px;border:1px solid var(--c-line);border-radius:var(--radius-sm);max-width:100%;min-width:0}
button{cursor:pointer}button:hover{border-color:var(--c-muted)}a{color:var(--c-accent)}
.row{align-items:center;border-top:1px solid var(--c-line);padding-top:8px}.row strong{flex:1 1 120px}.row form{margin:0;align-items:center}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:12px 0}dialog input{width:100%;font-family:var(--font-code);margin-bottom:8px}
.check{display:flex;align-items:center;align-self:center}
@media(max-width:640px){main{padding:12px}section{padding:14px}}`;

/** The verified browser principal, never a form field, selects the management surface. */
export async function ownerAccess(
  req: Request,
  config: OwnerConfig,
  grants: ReturnType<typeof boardGrants>,
  writers: ReturnType<typeof writerStore>,
  principal: string,
  connect: ReturnType<typeof agentConnect>,
  provider: string,
) {
  const url = new URL(req.url);
  const json = (body: unknown, status = 200) => Response.json(body, { headers, status });
  const issuer = config.oidc?.issuer;
  const owner = principal === config.owner;
  if (url.pathname === '/access.js' && req.method === 'GET')
    return new Response(script, { headers: { ...headers, 'Content-Type': 'text/javascript' } });
  if (url.pathname !== '/owner/access' && url.pathname !== '/access')
    return json({ error: 'Method unavailable.' }, 405);
  const boards = canvasState.listBoards();
  if (req.method === 'POST') {
    if (req.headers.get('origin') !== config.origin) return json({ error: 'Same-origin browser required.' }, 403);
    if (req.headers.get('content-type')?.split(';')[0] !== 'application/json')
      return json({ error: 'Expected JSON.' }, 415);
    const result = mutation.safeParse(await req.json().catch(() => null));
    if (!result.success) return json({ error: 'Check the fields and try again.' }, 400);
    const m = result.data;
    if (!owner && m.action !== 'revokeToken' && m.action !== 'request')
      return json({ error: 'Owner session required.' }, 403);
    const conflict = () => json({ error: 'Access changed. Refresh and check the current row.' }, 409);
    if (m.action === 'request') {
      if (owner || !canvasState.listBoards().some((b) => b.id === m.board) || !grants.permission(principal, m.board))
        return json({ error: 'Board unavailable.' }, 403);
      if (!grants.request(principal, m.board, m.level || null, !!m.agents))
        return json({ error: 'Choose additional access, or check your pending request.' }, 409);
    } else if (m.action === 'toggleAgents') {
      if (m.subject === config.owner || !grants.toggleAgents(m.subject, !!m.agents, m.version)) return conflict();
    } else if (m.action === 'approveRequest' || m.action === 'denyRequest') {
      const approve = m.action === 'approveRequest';
      if (
        !grants.decide(
          m.id,
          approve,
          approve ? m.level || null : null,
          approve && !!m.agents,
          (subject, id) => acceptsPrincipal(issuer, subject) && boards.some((b) => b.id === id),
        )
      )
        return conflict();
    } else if (m.action === 'revokeToken') {
      if (!owner && !writers.list().some((w) => w.name === m.name && w.sponsor === principal))
        return json({ error: 'Agent unavailable.' }, 403);
      if (!writers.revoke(m.name, m.version)) return conflict();
    } else if (m.action === 'revokeInvite') {
      if (!grants.revokeInvite(m.id)) return conflict();
    } else if (!isScope(m.scope)) return json({ error: 'Unknown scope.' }, 400);
    else if (m.action === 'invite') {
      if (m.scope !== 'canvas' && !boards.some((b) => `board:${b.id}` === m.scope))
        return json({ error: 'Board unavailable.' }, 400);
      const { id, code } = grants.invite(provider, m.scope, m.level, Number(m.days), !!m.agents);
      return json({ url: `${config.origin}/auth/signin?invite=${code}`, reference: id.slice(0, 8) }, 201);
    } else if (m.action === 'revokeGrant') {
      if (!grants.revoke(m.subject, m.scope, m.previous)) return conflict();
    } else {
      if (m.subject === config.owner) return json({ error: 'You already own all boards.' }, 400);
      if (
        !acceptsPrincipal(issuer, m.subject) ||
        !m.subject.trim() ||
        (m.scope !== 'canvas' && !boards.some((b) => `board:${b.id}` === m.scope))
      )
        return json({ error: 'Choose a current board and a subject from the configured provider.' }, 400);
      if (!grants.set(m.subject, m.scope, m.level, m.previous ?? null)) return conflict();
    }
    return json({ ok: true });
  }
  if (req.method !== 'GET') return json({ error: 'Method unavailable.' }, 405);
  const available = boards.filter((b) => owner || grants.permission(principal, b.id));
  const selected = available.find((b) => b.id === url.searchParams.get('board'));
  if (!selected && url.searchParams.has('board')) return new Response('Board not found.', { status: 404, headers });
  const all = !selected || url.searchParams.get('scope') === 'all';
  const scope = all ? 'canvas' : `board:${selected.id}`;
  const boardUrl = (id: string) => `/owner/access?board=${encodeURIComponent(id)}`;
  const entries = owner ? grants.list() : [];
  const grantKey = (g: (typeof entries)[number]) =>
    input('subject', g.subject) + input('scope', g.scope) + input('previous', g.level ?? '');
  const removeGrant = (g: (typeof entries)[number], question: string) =>
    `<form method="post" data-confirm="${h(question)}">${input('action', 'revokeGrant')}${grantKey(g)}<button>Remove</button></form>`;
  // Policy is stored outside board backups. A board can disappear while its grant survives.
  const unavailable = all
    ? entries
        .filter((g) => g.scope !== 'canvas' && !boards.some((b) => g.scope === `board:${b.id}`))
        .map(
          (g) =>
            `<div class="row"><strong>${h(g.subject)}<small>Unavailable board: ${h(g.scope.slice(6))} · ${g.level ? roles[g.level] : 'Unknown role'}</small></strong>${removeGrant(g, `Remove ${g.subject}’s role on unavailable board ${g.scope.slice(6)}?`)}</div>`,
        )
        .join('')
    : '';
  const visible = entries.filter((g) => g.scope === scope || g.scope === 'canvas');
  const people = new Set([config.owner, ...visible.map((g) => g.subject)]);
  const personName = (id: string) => (id === config.owner ? 'You (Owner)' : id);
  const grantRows = [...people]
    .map((id) => {
      if (id === config.owner) return `<div class="row"><strong>You (Owner)</strong></div>`;
      const direct = visible.find((g) => g.subject === id && g.scope === scope);
      const inherited = !all && visible.find((g) => g.subject === id && g.scope === 'canvas')?.level;
      const via = inherited ? `<small>Via All boards: ${roles[inherited]}</small>` : '';
      const form =
        direct && direct.level
          ? `<form method="post" data-role>${input('action', 'grant')}${grantKey(direct)}${levelSelect(direct.level, `Role for ${id}`)}</form>`
          : '';
      const remove =
        direct && direct.level
          ? removeGrant(
              direct,
              `Remove ${id} from ${all ? 'All boards' : selected.name}? ${inherited ? `They keep their All boards role: ${roles[inherited]}.` : all ? 'Specific board roles are kept.' : 'They lose access to this board.'}`,
            )
          : '';
      const policy = grants.policy(id);
      const toggle = `<form method="post" ${policy.enabled ? 'data-confirm="Turn off agent access on all their boards? Existing tokens will stop working."' : ''}>${input('action', 'toggleAgents')}${input('subject', id)}${input('version', policy.version)}${policy.enabled ? '' : input('agents', 'yes')}<button>${policy.enabled ? 'Disable' : 'Allow'} agents</button></form>`;
      return `<div class="row"><strong>${h(id)}${via}<small>Agent access: ${policy.enabled ? 'on' : 'off'}</small></strong>${form}${toggle}${remove}</div>`;
    })
    .join('');
  const writerRows = writers
    .list()
    .filter((w) => (owner ? all || (w.sponsor && people.has(w.sponsor)) : w.sponsor === principal))
    .map(
      (w) =>
        `<div class="row"><strong>${h(w.name)}<small>${w.sponsor ? `Acts as ${h(personName(w.sponsor))}` : 'No sponsor'}</small></strong><span>${w.sponsor && acceptsPrincipal(issuer, w.sponsor) && connect.generation(w.sponsor) === w.generation ? 'Active' : 'Inactive'}</span><form method="post" data-confirm="Revoke ${h(w.name)}? It will stop working on every board.">${input('action', 'revokeToken')}${input('name', w.name)}${input('version', w.version)}<button>Revoke</button></form></div>`,
    )
    .join('');
  const scopeName = (s: string) =>
    s === 'canvas' ? 'All boards' : (boards.find((b) => `board:${b.id}` === s)?.name ?? 'Unavailable board');
  const inviteRows =
    owner &&
    grants
      .invites()
      .filter((i) => all || i.scope === scope)
      .map((i) => {
        const status = i.revoked ? 'Revoked' : i.joined ? 'Used' : i.expires <= Date.now() ? 'Expired' : 'Active';
        const ref = h(i.id.slice(0, 8));
        return `<div class="row"><strong>${h(scopeName(i.scope))} · ${roles[i.level]}<small>#${ref} · ${i.agents ? 'With agents' : 'No agents'} · Expires ${new Date(i.expires).toISOString().slice(0, 16).replace('T', ' ')} UTC${i.joined ? ` · Joined: ${h(i.joined)}` : ''}</small></strong>${status}${status === 'Active' ? `<form method="post" data-confirm="Revoke invite #${ref}?">${input('action', 'revokeInvite')}${input('id', i.id)}<button>Revoke invite</button></form>` : ''}</div>`;
      })
      .join('');
  const line = connect.line(principal);
  const self = line
    ? `<section><h2>Connect your agent</h2><p>Paste this line to your agent, then approve its request in your browser.</p><pre id="line">${h(line)}</pre><button data-copy="line">Copy line</button></section>`
    : '';
  const requests = grants
    .requests(owner ? null : principal)
    .filter((r) =>
      owner
        ? acceptsPrincipal(issuer, r.subject) && (all || r.board === selected?.id)
        : available.some((b) => b.id === r.board),
    );
  const agentCheck = (label: string, checked = false) =>
    `<label class="check"><input type="checkbox" name="agents" value="yes" ${checked ? 'checked' : ''}>${label}</label>`;
  const upgrades = (current: string, max: string, preselect: boolean) =>
    `<label>Board role<select name="level" aria-label="Board role"><option value="">Keep current role</option>${level.options
      .filter(
        (l) =>
          level.options.indexOf(l) > level.options.indexOf(current as typeof l) &&
          level.options.indexOf(l) <= level.options.indexOf(max as typeof l),
      )
      .map((l) => `<option value="${l}" ${preselect && l === max ? 'selected' : ''}>${roles[l]}</option>`)
      .join('')}</select></label>`;
  const requestRows = requests
    .filter((r) => !owner || r.status === 'pending')
    .map((r) => {
      const name = boards.find((b) => b.id === r.board)?.name ?? 'Unavailable board';
      const current = grants.permission(r.subject, r.board) ?? 'edit';
      return `<div class="row"><strong>${owner ? h(r.subject) + ' · ' : ''}${h(name)}<small>${[r.level && roles[r.level], r.agents ? 'Agent access' : ''].filter(Boolean).join(' + ')}</small></strong><span>${h(r.status)}</span>${owner ? `<form method="post">${input('action', 'approveRequest')}${input('id', r.id)}${upgrades(current, r.level ?? current, true)}${r.agents ? agentCheck('Allow agents on all boards this person can access', true) : ''}<button>Approve</button></form><form method="post">${input('action', 'denyRequest')}${input('id', r.id)}<button>Deny</button></form>` : ''}</div>`;
    })
    .join('');
  const current = selected && grants.permission(principal, selected.id);
  const requestForm =
    !owner &&
    selected &&
    current &&
    (current !== 'edit' || !line) &&
    !requests.some((r) => r.board === selected.id && r.status === 'pending')
      ? `<form method="post">${input('action', 'request')}${input('board', selected.id)}${upgrades(current, 'edit', false)}${line ? '' : agentCheck('Request agent access')}<button>Send request</button></form>`
      : '';
  const requestSection =
    requestRows || requestForm
      ? `<section><h2>${owner ? 'Pending requests' : 'Access requests'}</h2>${requestForm ? `<p>Request more access on ${h(selected!.name)}. Agent access lets your agents use your roles on all your boards.</p>` : ''}${requestForm}${requestRows}</section>`
      : '';
  return new Response(
    `<!doctype html><html lang="en" data-theme="${h(canvasState.theme)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Manage access · PMX Canvas</title><link rel="stylesheet" href="/canvas/global.css"><style>${css}</style>
    <main>${owner ? `<a href="/${selected ? `?board=${encodeURIComponent(selected.id)}` : ''}">← ${selected ? `Back to ${h(selected.name)}` : 'Workbench'}</a>` : ''}<h1>Access</h1><p role="alert" id="message"></p>${
      owner
        ? `
    <nav aria-label="Access scope">${selected ? `<a href="${boardUrl(selected.id)}" ${all ? '' : 'aria-current="page"'}>This board: ${h(selected.name)}</a>` : ''}<a href="${selected ? `${boardUrl(selected.id)}&amp;scope=all` : '/owner/access'}" ${all ? 'aria-current="page"' : ''}>All boards</a></nav>
    <section><h2>Invite someone</h2><p>One person can use each link. They must sign in. Expiry stops new joins, not existing access.</p><form method="post">${input('action', 'invite')}
    ${all ? `<label for="invite-scope">Share</label><select id="invite-scope" name="scope" required><option value="">Choose scope</option>${boards.map((b) => `<option value="board:${h(b.id)}">${h(b.name)}</option>`).join('')}<option value="canvas">All current and future boards</option></select>` : input('scope', scope)}
    <label>Role${levelSelect('read', 'Invite role')}</label><label>Expires in<select name="days"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select></label>${agentCheck('Allow agents for new person')}<button>Create invite link</button></form>${inviteRows || '<p>No invites.</p>'}</section>
    <section><h2>People</h2><p>${all ? 'These roles apply to every current and future board.' : 'Roles apply to this board. If someone has two roles, the higher one wins.'} Role changes save immediately. Agent access applies across each person’s boards.</p>${grantRows}</section>
    ${all ? `<section><details><summary>Specific board access</summary>${boards.map((b) => `<a href="${boardUrl(b.id)}">${h(b.name)}</a>`).join('')}${unavailable}</details></section>` : ''}
    `
        : `<section><h2>Your boards</h2>${available.map((b) => `<p><a href="/?board=${encodeURIComponent(b.id)}">${h(b.name)}</a> · ${roles[grants.permission(principal, b.id)!]} · <a href="/access?board=${encodeURIComponent(b.id)}">View access</a></p>`).join('') || '<p>No boards shared.</p>'}</section>`
    }${requestSection}${self}
    <section><h2>${owner ? 'Connected agents' : 'Your agents'}</h2>${writerRows || '<p>No connected agents.</p>'}</section>
    <dialog id="confirm" aria-labelledby="question"><h2 id="question"></h2><button data-cancel autofocus>Cancel</button> <button id="proceed"></button></dialog>
    ${owner ? `<dialog id="issued" aria-labelledby="saved"><h2 id="saved">Share this invite</h2><p id="reference"></p><label>Invite link <input id="secret" readonly autocomplete="off"></label><button data-copy="secret">Copy link</button> <button data-cancel>Done</button></dialog>` : ''}
    </main><script defer src="/access.js"></script></html>`,
    { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } },
  );
}
