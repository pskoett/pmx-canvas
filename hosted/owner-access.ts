import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { type boardGrants, isScope } from './grants.js';
import { acceptsPrincipal, type OwnerConfig } from './oidc.js';
import { WriterExists, type writerStore } from './writers.js';
import type { agentConnect } from './agent-connect.js';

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
  z.strictObject({
    action: z.literal('issueToken'),
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    sponsor: text,
    version: text,
  }),
]);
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
    } else if (m.action === 'issueToken') {
      if (!acceptsPrincipal(issuer, m.sponsor) || connect.generation(m.sponsor) !== m.version) return conflict();
      try {
        return json({ token: writers.issue(m.name, m.sponsor, m.version) }, 201);
      } catch (error) {
        if (error instanceof WriterExists) return json({ error: error.message }, 409);
        throw error;
      }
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
  if (url.searchParams.get('format') !== 'json') {
    const board = selected ?? (!owner ? available[0] : null);
    const query = new URLSearchParams({ settings: 'access' });
    if (board) query.set('board', board.id);
    return new Response(null, { status: 303, headers: { ...headers, Location: `/?${query}` } });
  }
  const entries = owner ? grants.list() : [];
  return json({
    owner,
    principal,
    line: connect.line(principal),
    boards: available.map(({ id, name }) => ({ id, name, level: owner ? 'edit' : grants.permission(principal, id) })),
    grants: entries,
    people: owner
      ? [...new Set([principal, ...entries.map((g) => g.subject)])].map((subject) => ({
          subject,
          ...grants.policy(subject),
          generation: acceptsPrincipal(issuer, subject) ? connect.generation(subject) : null,
        }))
      : [],
    invites: owner ? grants.invites() : [],
    requests: grants
      .requests(owner ? null : principal)
      .filter((r) =>
        owner ? r.status === 'pending' && acceptsPrincipal(issuer, r.subject) : available.some((b) => b.id === r.board),
      )
      .map((r) => ({ ...r, current: grants.permission(r.subject, r.board) })),
    tokens: writers
      .list()
      .filter((w) => owner || w.sponsor === principal)
      .map(({ name, sponsor, version, generation }) => ({
        name,
        sponsor,
        version,
        active: !!sponsor && acceptsPrincipal(issuer, sponsor) && connect.generation(sponsor) === generation,
      })),
  });
}
