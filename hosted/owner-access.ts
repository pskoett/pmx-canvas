import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { type boardGrants, isScope } from './grants.js';
import { acceptsPrincipal, inviteNamespace, loginIssuer, type OwnerConfig } from './oidc.js';
import { WriterExists } from './writers.js';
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
  z.strictObject({
    action: z.literal('grant'),
    subject: text,
    scope: text,
    level,
    previous: level.optional(),
    agents: agentOption,
  }),
  z.strictObject({ action: z.literal('revokeGrant'), subject: text, scope: text, previous: level }),
  z.strictObject({
    action: z.literal('invite'),
    scope: text,
    level,
    days: z.enum(['1', '7', '30']),
    agents: agentOption,
  }),
  z.strictObject({ action: z.literal('setAdmin'), subject: text, admin: z.literal('yes').optional() }),
  z.strictObject({ action: z.literal('toggleAgents'), subject: text, version: text, agents: agentOption }),
  z.strictObject({ action: z.literal('request'), board: text, level: upgrade, agents: agentOption }),
  z.strictObject({ action: z.literal('approveRequest'), id: z.uuid(), level: upgrade, agents: agentOption }),
  z.strictObject({ action: z.literal('denyRequest'), id: z.uuid() }),
  z.strictObject({ action: z.literal('revokeInvite'), id: z.uuid() }),
  z.strictObject({ action: z.literal('revokeToken'), name: text, version: text }),
  z.strictObject({ action: z.literal('disconnectClient'), id: text, version: text }),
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
  principal: string,
  provider: string[],
  pairing: ReturnType<typeof agentConnect> | null,
) {
  const url = new URL(req.url);
  const json = (body: unknown, status = 200) => Response.json(body, { headers, status });
  const accepts = (id: string) => acceptsPrincipal(loginIssuer(config), id, !!config.additionalGitHub);
  const owner = principal === config.owner;
  // Read live, after any await, so a removed admin's request in flight is refused.
  const manages = () => owner || grants.isAdmin(principal);
  const covers = (subject: string | null) =>
    owner || subject === principal || (subject !== config.owner && grants.isAdmin(principal));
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
    if (!manages() && m.action !== 'revokeToken' && m.action !== 'request' && m.action !== 'disconnectClient')
      return json({ error: 'Owner or admin session required.' }, 403);
    // A token acts as its sponsor, so issuing one for someone else stays with the owner.
    if (!owner && (m.action === 'setAdmin' || m.action === 'issueToken'))
      return json({ error: 'Owner session required.' }, 403);
    if ('subject' in m && !covers(m.subject)) return json({ error: 'Only the owner can change their access.' }, 403);
    const conflict = () => json({ error: 'Access changed. Refresh and check the current row.' }, 409);
    if (m.action === 'disconnectClient') {
      if (!grants.connections(provider, principal, config.owner).some((c) => c.id === m.id))
        return json({ error: 'Connection unavailable.' }, 403);
      if (!grants.disconnect(provider, principal, config.owner, m.id, m.version)) return conflict();
    } else if (m.action === 'request') {
      if (owner || !canvasState.listBoards().some((b) => b.id === m.board) || !grants.permission(principal, m.board))
        return json({ error: 'Board unavailable.' }, 403);
      if (!grants.request(principal, m.board, m.level || null, !!m.agents))
        return json({ error: 'Choose additional access, or check your pending request.' }, 409);
    } else if (m.action === 'setAdmin') {
      if (!grants.setAdmin(m.subject, !!m.admin)) return conflict();
    } else if (m.action === 'toggleAgents') {
      if (!grants.toggleAgents(m.subject, !!m.agents, m.version, config.owner)) return conflict();
    } else if (m.action === 'approveRequest' || m.action === 'denyRequest') {
      const approve = m.action === 'approveRequest';
      if (
        !grants.decide(
          m.id,
          approve,
          approve ? m.level || null : null,
          approve && !!m.agents,
          (subject, id) => accepts(subject) && covers(subject) && boards.some((b) => b.id === id),
        )
      )
        return conflict();
    } else if (m.action === 'issueToken') {
      if (!pairing) return json({ error: 'Connect your personal MCP client with OAuth.' }, 400);
      if (!accepts(m.sponsor) || pairing.generation(m.sponsor) !== m.version) return conflict();
      try {
        return json({ token: pairing.writers.issue(m.name, m.sponsor, m.version) }, 201);
      } catch (error) {
        if (error instanceof WriterExists) return json({ error: error.message }, 409);
        throw error;
      }
    } else if (m.action === 'revokeToken') {
      if (!pairing) return json({ error: 'Connect your personal MCP client with OAuth.' }, 400);
      const { writers } = pairing;
      if (!owner && !writers.list().some((w) => w.name === m.name && covers(w.sponsor)))
        return json({ error: 'Agent unavailable.' }, 403);
      if (!writers.revoke(m.name, m.version)) return conflict();
    } else if (m.action === 'revokeInvite') {
      if (!grants.revokeInvite(m.id)) return conflict();
    } else if (!isScope(m.scope)) return json({ error: 'Unknown scope.' }, 400);
    else if (m.action === 'invite') {
      if (m.scope !== 'canvas' && !boards.some((b) => `board:${b.id}` === m.scope))
        return json({ error: 'Board unavailable.' }, 400);
      const { id, code } = grants.invite(
        inviteNamespace(provider),
        m.scope,
        m.level,
        Number(m.days),
        !!m.agents,
        principal,
      );
      return json({ url: `${config.origin}/auth/signin?invite=${code}`, reference: id.slice(0, 8) }, 201);
    } else if (m.action === 'revokeGrant') {
      if (!grants.revoke(m.subject, m.scope, m.previous)) return conflict();
    } else {
      if (m.subject === config.owner) return json({ error: 'You already own all boards.' }, 400);
      if (
        !accepts(m.subject) ||
        !m.subject.trim() ||
        (m.scope !== 'canvas' && !boards.some((b) => `board:${b.id}` === m.scope))
      )
        return json({ error: 'Choose a current board and a subject from the configured provider.' }, 400);
      if (!grants.set(m.subject, m.scope, m.level, m.previous ?? null, !!m.agents)) return conflict();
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
  const manage = manages();
  const entries = manage ? grants.list().filter((g) => covers(g.subject)) : [];
  const canStart = !!grants.agentGeneration(principal, config.owner);
  return json({
    owner,
    manage,
    principal,
    ...(!pairing
      ? {
          mcp: { url: `${config.origin}/mcp`, auth: 'oauth' },
          myAgentPolicy: { ...grants.policy(principal), enabled: !!grants.policy(principal).enabled },
          connections: grants.connections(provider, principal, config.owner),
          board: selected
            ? {
                id: selected.id,
                role: owner ? 'edit' : grants.permission(principal, selected.id),
                canStart,
                blockedReason: canStart ? null : 'Agent access is off.',
              }
            : null,
        }
      : { line: pairing.line(principal) }),
    boards: (manage ? boards : available).map(({ id, name }) => ({
      id,
      name,
      level: owner ? 'edit' : grants.permission(principal, id),
    })),
    grants: entries,
    people: manage
      ? [...new Set([config.owner, ...entries.map((g) => g.subject)])].map((subject) => ({
          subject,
          label: grants.adminLabel(subject),
          owner: subject === config.owner,
          // An admin who has since become the owner is just the owner.
          admin: subject !== config.owner && grants.isAdmin(subject),
          ...(covers(subject) && {
            ...grants.policy(subject),
            generation: accepts(subject) ? grants.agentGeneration(subject, config.owner) : null,
          }),
        }))
      : [],
    invites: manage ? grants.invites() : [],
    requests: grants
      .requests(manage ? null : principal)
      .filter((r) =>
        manage
          ? r.status === 'pending' && accepts(r.subject) && covers(r.subject)
          : available.some((b) => b.id === r.board),
      )
      .map((r) => ({
        ...r,
        label: manage ? grants.adminLabel(r.subject) : 'you',
        current: grants.permission(r.subject, r.board),
      })),
    ...(!pairing
      ? {}
      : {
          tokens: pairing.writers
            .list()
            .filter((w) => covers(w.sponsor))
            .map(({ name, sponsor, version, generation }) => ({
              name,
              sponsor,
              version,
              active: !!sponsor && accepts(sponsor) && pairing.generation(sponsor) === generation,
            })),
        }),
  });
}
