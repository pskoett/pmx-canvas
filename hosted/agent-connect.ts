import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import type { boardGrants } from './grants.js';
import type { OwnerConfig } from './oidc.js';
import type { writerStore } from './writers.js';

export const roles = { read: 'Can view', comment: 'Can comment', edit: 'Can edit' };
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const random = () => randomBytes(24).toString('base64url');
type Start = { sponsor: string; expires: number; generation: string };
type Pair = Start & { name: string; device: string; approved: boolean };

/** Pending handshakes deliberately expire on restart. Only an approved writer survives. */
export function agentConnect(
  config: OwnerConfig,
  grants: ReturnType<typeof boardGrants>,
  writers: ReturnType<typeof writerStore>,
) {
  const starts = new Map<string, Start>();
  const pairs = new Map<string, Pair>();
  function prune() {
    for (const map of [starts, pairs]) for (const [key, row] of map) if (row.expires <= Date.now()) map.delete(key);
  }
  const generation = (sponsor: string) => {
    const policy = grants.policy(sponsor);
    return sponsor === config.owner || (policy.enabled && grants.discoveryLevel(sponsor)) ? policy.version : null;
  };
  const json = (value: unknown, status = 200) => Response.json(value, { headers, status });
  const denied = () => json({ error: 'Connection unavailable. Start again from Access.' }, 403);
  const h = Bun.escapeHTML;
  return {
    generation,
    line(sponsor: string) {
      prune();
      const version = generation(sponsor);
      if (!version) return null;
      let key = [...starts].find(([, s]) => s.sponsor === sponsor && s.generation === version)?.[0];
      if (!key) {
        key = random();
        starts.set(key, { sponsor, expires: Date.now() + 600000, generation: version });
      }
      return `Connect to my PMX Canvas: ${config.origin}/agent/connect/${key}`;
    },
    async device(req: Request) {
      const path = new URL(req.url).pathname;
      if (path === '/agent/token' && req.method === 'POST') {
        const body = z
          .strictObject({ device_code: z.string().length(32) })
          .safeParse(await req.json().catch(() => null));
        prune();
        const entry = body.success && [...pairs].find(([, p]) => p.device === body.data.device_code);
        if (!entry) return denied();
        const [code, p] = entry;
        if (generation(p.sponsor) !== p.generation) return denied();
        if (!p.approved) return json({ error: 'authorization_pending' }, 202);
        pairs.delete(code);
        const token = writers.issue(`${p.name}-${randomBytes(6).toString('hex')}`, p.sponsor, p.generation);
        return json({ access_token: token, token_type: 'Bearer', mcp_url: `${config.origin}/mcp` });
      }
      const body =
        req.method === 'POST' &&
        z
          .strictObject({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/) })
          .safeParse(await req.json().catch(() => null));
      prune();
      const key = /^\/agent\/connect\/([\w-]{32})$/.exec(path)?.[1];
      const start = key && starts.get(key);
      if (!start || generation(start.sponsor) !== start.generation) return denied();
      if (req.method === 'GET')
        return new Response(
          `POST JSON {"name":"your-agent-name"} to this URL (lowercase letters, digits or hyphens, max 40). Show the human the verification_uri and matching code. Keep device_code private. POST JSON {"device_code":"..."} to ${config.origin}/agent/token every five seconds until HTTP 200 (202 means waiting). Configure Streamable HTTP MCP at mcp_url using Authorization: Bearer <access_token> in your local secret store. Never print the token or device_code in chat.`,
          { headers },
        );
      if (!body || !body.success) return json({ error: 'Expected an agent name.' }, 400);
      if ([...pairs.values()].filter((p) => p.sponsor === start.sponsor).length >= 8)
        return json({ error: 'Too many pending requests.' }, 429);
      const code = random(),
        device = random();
      pairs.set(code, { ...start, expires: Date.now() + 600000, name: body.data.name, device, approved: false });
      starts.delete(key!);
      return json(
        {
          verification_uri: `${config.origin}/agent/approve?code=${code}`,
          code: code.slice(-6),
          device_code: device,
          expires_in: 600,
          interval: 5,
        },
        201,
      );
    },
    async approve(req: Request, sponsor: string) {
      if (req.headers.has('authorization') || (req.method === 'POST' && req.headers.get('origin') !== config.origin))
        return denied();
      const form = req.method === 'POST' ? await req.formData().catch(() => null) : null;
      prune();
      const code = new URL(req.url).searchParams.get('code') ?? '';
      const p = pairs.get(code);
      if (!p || p.approved || p.sponsor !== sponsor || generation(sponsor) !== p.generation) return denied();
      const all =
        sponsor === config.owner
          ? 'edit'
          : grants.list().find((g) => g.subject === sponsor && g.scope === 'canvas')?.level;
      const boards = canvasState.listBoards().flatMap((b) => {
        const level = sponsor === config.owner ? 'edit' : grants.permission(sponsor, b.id);
        return level ? [{ id: b.id, name: b.name, level }] : [];
      });
      const version = createHash('sha256')
        .update(JSON.stringify([all, boards]))
        .digest('hex');
      if (req.method === 'POST') {
        if (form?.get('decision') === 'deny') pairs.delete(code);
        else if (form?.get('version') !== version)
          return new Response(`<a href="/agent/approve?code=${code}">Access changed. Review current permissions.</a>`, {
            status: 409,
            headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
          });
        else if (form.get('decision') === 'approve') p.approved = true;
        else return denied();
        return new Response(null, { status: 303, headers: { ...headers, Location: '/access' } });
      }
      if (req.method !== 'GET') return denied();
      return new Response(
        `<!doctype html><html lang="en" data-theme="${h(canvasState.theme)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect agent</title><link rel="stylesheet" href="/canvas/global.css"><style>body{overflow:auto}main{max-width:640px;margin:32px auto;padding:20px}p,ul,form{margin:16px 0}button{padding:8px}</style><main><h1>Connect ${h(p.name)}?</h1><p>Approve only if your agent shows this code: <strong>${h(code.slice(-6))}</strong></p><p>This agent acts as ${h(sponsor)}. Its access changes with yours. It cannot manage sharing.</p><h2>Board permissions</h2><ul>${all ? `<li>All current and future boards: ${roles[all]}</li>` : ''}${boards.map((b) => `<li>${h(b.name)}: ${roles[b.level]}</li>`).join('')}</ul><form method="post"><input type="hidden" name="version" value="${version}"><button name="decision" value="approve">Approve connection</button> <button name="decision" value="deny">Decline</button></form></main></html>`,
        {
          headers: {
            ...headers,
            // A native form POST needs its Origin; never send the approval code as a Referer.
            'Referrer-Policy': 'strict-origin',
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy':
              "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
          },
        },
      );
    },
  };
}
