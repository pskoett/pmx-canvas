import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { type boardGrants, isScope } from './grants.js';
import { acceptsPrincipal, type OwnerConfig } from './oidc.js';
import { WriterExists, type writerStore } from './writers.js';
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
const mutation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('grant'), subject: text, scope: text, level, previous: level.optional() }),
  z.strictObject({ action: z.literal('revokeGrant'), subject: text, scope: text, previous: level }),
  z.strictObject({ action: z.literal('issue'), name: text.regex(/^[a-z0-9][a-z0-9-]{0,62}$/), sponsor: text }),
  z.strictObject({ action: z.literal('revokeToken'), name: text, version: text }),
]);
const h = Bun.escapeHTML;
const input = (name: string, value: string) => `<input type="hidden" name="${name}" value="${h(value)}">`;
const roles = { read: 'Can view', comment: 'Can comment', edit: 'Can edit' };
const levelSelect = (current: string | null, label: string) =>
  `<select name="level" aria-label="${h(label)}">${level.options.map((l) => `<option value="${l}"${l === current ? ' selected' : ''}>${roles[l]}</option>`).join('')}</select>`;
const css = `body{overflow:auto}main{max-width:800px;margin:auto;padding:24px;overflow-wrap:anywhere}
nav{display:flex;gap:24px;border-bottom:1px solid var(--c-line)}nav a{padding:8px 0;text-decoration:none}nav [aria-current]{border-bottom:2px solid var(--c-accent);color:var(--c-text);font-weight:bold}
summary{cursor:pointer}details>a{display:block;padding:6px 0}.row small{display:block;font-weight:normal;color:var(--c-muted)}[hidden]{display:none!important}
section,dialog{background:var(--c-panel);color:inherit;border:1px solid var(--c-line);border-radius:var(--radius);padding:20px;margin:16px 0}
dialog{margin:auto;width:min(500px,90vw)}dialog::backdrop{background:var(--c-shadow-heavy)}
h1{font-size:24px;margin:16px 0}h2{font-size:18px}p{margin:8px 0;color:var(--c-muted)}
form,.row{display:flex;align-items:end;gap:8px;flex-wrap:wrap;margin:12px 0}label{display:grid;gap:4px;max-width:100%}
input,select,button{font:inherit;color:inherit;background:var(--c-panel-soft);padding:6px 10px;border:1px solid var(--c-line);border-radius:var(--radius-sm);max-width:100%;min-width:0}
button{cursor:pointer}button:hover{border-color:var(--c-muted)}a{color:var(--c-accent)}
.row{align-items:center;border-top:1px solid var(--c-line);padding-top:8px}.row strong{flex:1 1 120px}.row form{margin:0;align-items:center}
#create form{display:grid;grid-template-columns:auto 1fr;align-items:center}#create label,#create #fixed{grid-column:1/-1}#create #fixed:empty{display:none}#create form button{justify-self:start}#create label input{margin:0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:12px 0}dialog input{width:100%;font-family:var(--font-code);margin-bottom:8px}
@media(max-width:640px){main{padding:12px}section{padding:14px}}`;

/** Called only after boxGate verifies the owner browser session. */
export async function ownerAccess(
  req: Request,
  config: OwnerConfig,
  grants: ReturnType<typeof boardGrants>,
  writers: ReturnType<typeof writerStore>,
) {
  const url = new URL(req.url);
  const json = (body: unknown, status = 200) => Response.json(body, { headers, status });
  const issuer = config.oidc?.issuer;
  if (url.pathname === '/owner/access.js' && req.method === 'GET')
    return new Response(script, { headers: { ...headers, 'Content-Type': 'text/javascript' } });
  if (url.pathname !== '/owner/access') return json({ error: 'Method unavailable.' }, 405);
  const boards = canvasState.listBoards();
  if (req.method === 'POST') {
    if (req.headers.get('origin') !== config.origin) return json({ error: 'Same-origin browser required.' }, 403);
    if (req.headers.get('content-type')?.split(';')[0] !== 'application/json')
      return json({ error: 'Expected JSON.' }, 415);
    const result = mutation.safeParse(await req.json().catch(() => null));
    if (!result.success) return json({ error: 'Check the fields and try again.' }, 400);
    const m = result.data;
    const conflict = () => json({ error: 'Access changed. Refresh and check the current row.' }, 409);
    if (m.action === 'revokeToken') {
      if (!writers.revoke(m.name, m.version)) return conflict();
    } else if (m.action === 'issue') {
      if (!acceptsPrincipal(issuer, m.sponsor) || !m.sponsor.trim())
        return json({ error: 'Use a sponsor ID from the configured provider.' }, 400);
      try {
        return json({ token: writers.issue(m.name, m.sponsor) }, 201);
      } catch (err) {
        if (err instanceof WriterExists) return json({ error: err.message }, 409);
        throw err;
      }
    } else if (!isScope(m.scope)) return json({ error: 'Unknown scope.' }, 400);
    else if (m.action === 'revokeGrant') {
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
  const selected = boards.find((b) => b.id === url.searchParams.get('board'));
  if (!selected && url.searchParams.has('board')) return new Response('Board not found.', { status: 404, headers });
  const all = !selected || url.searchParams.get('scope') === 'all';
  const scope = all ? 'canvas' : `board:${selected.id}`;
  const boardUrl = (id: string) => `/owner/access?board=${encodeURIComponent(id)}`;
  const hint = issuer ? `oidc:${issuer}#<sub>` : 'user_…';
  const entries = grants.list();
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
      const fixed = `<button type="button" data-token="${h(id)}">+ Agent token</button>`;
      if (id === config.owner) return `<div class="row"><strong>You (Owner)</strong>${fixed}</div>`;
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
      return `<div class="row"><strong>${h(id)}${via}</strong>${form}${fixed}${remove}</div>`;
    })
    .join('');
  const writerRows = writers
    .list()
    .filter((w) => all || (w.sponsor && people.has(w.sponsor)))
    .map(
      (w) =>
        `<div class="row"><strong>${h(w.name)}<small>${w.sponsor ? `Acts as ${h(personName(w.sponsor))}` : 'No sponsor'}</small></strong><span>${w.sponsor && acceptsPrincipal(issuer, w.sponsor) ? 'Active' : 'Inactive'}</span><form method="post" data-confirm="Revoke ${h(w.name)}? It will stop working on every board.">${input('action', 'revokeToken')}${input('name', w.name)}${input('version', w.version)}<button>Revoke</button></form></div>`,
    )
    .join('');
  const options = [...new Set([config.owner, ...entries.map((g) => g.subject)])]
    .filter((id) => acceptsPrincipal(issuer, id))
    .map((id) => `<option value="${h(id)}">${h(personName(id))}</option>`)
    .join('');
  return new Response(
    `<!doctype html><html lang="en" data-theme="${h(canvasState.theme)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Manage access · PMX Canvas</title><link rel="stylesheet" href="/canvas/global.css"><style>${css}</style>
    <main><a href="/${selected ? `?board=${encodeURIComponent(selected.id)}` : ''}">← ${selected ? `Back to ${h(selected.name)}` : 'Workbench'}</a><h1>Access</h1>
    <nav aria-label="Access scope">${selected ? `<a href="${boardUrl(selected.id)}" ${all ? '' : 'aria-current="page"'}>This board: ${h(selected.name)}</a>` : ''}<a href="${selected ? `${boardUrl(selected.id)}&amp;scope=all` : '/owner/access'}" ${all ? 'aria-current="page"' : ''}>All boards</a></nav>
    <p role="alert" id="message"></p><section><h2>People</h2><p>${all ? 'These roles apply to every current and future board.' : 'Roles apply to this board. If someone has two roles, the higher one wins.'} Role changes save immediately.</p>
    <form method="post">${input('action', 'grant')}${input('scope', scope)}<label>Person ID <input name="subject" placeholder="${h(hint)}" required></label>${levelSelect('read', 'New role')}<button>${all ? 'Add to all boards' : 'Add'}</button></form>${grantRows}</section>
    ${all ? `<section><details><summary>Specific board access</summary>${boards.map((b) => `<a href="${boardUrl(b.id)}">${h(b.name)}</a>`).join('')}${unavailable}</details></section>` : ''}
    <section>${all ? '<details><summary>All agent tokens</summary>' : '<h2>Agent tokens</h2>'}<p>A token acts as one person, with that person’s current board access.</p><button data-token="">New agent token</button>${writerRows || '<p>No agent tokens.</p>'}${all ? '</details>' : ''}</section>
    <dialog id="create" aria-labelledby="new"><h2 id="new">New agent token</h2><form method="post">${input('action', 'issue')}<label id="picker">Acts as <select id="person" required><option value="" selected disabled>Choose a person</option>${options}<option data-other>Other person ID…</option></select></label><p id="fixed"></p><label id="other">Person ID <input name="sponsor" placeholder="${h(hint)}" required></label>
    <label>Token name <input name="name" placeholder="research-agent" pattern="[a-z0-9][a-z0-9\\-]{0,62}" required></label><button>Create token</button><button type="button" data-cancel>Cancel</button></form><p role="alert"></p></dialog>
    <dialog id="confirm" aria-labelledby="question"><h2 id="question"></h2><button data-cancel autofocus>Cancel</button> <button id="proceed"></button></dialog>
    <dialog id="issued" aria-labelledby="saved"><h2 id="saved">Save this token now</h2><p id="acts"></p><p>You cannot retrieve it after closing this window.</p>
    <label>Agent token <input id="secret" readonly autocomplete="off"></label><button data-copy="secret">Copy token</button><pre>POST <span id="endpoint">${h(config.origin)}/mcp</span>\nAuthorization: Bearer &lt;token&gt;</pre><button data-copy="endpoint">Copy URL</button> <button id="done">Done</button><p role="status" id="copied"></p></dialog>
    </main><script defer src="/owner/access.js"></script></html>`,
    { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } },
  );
}
