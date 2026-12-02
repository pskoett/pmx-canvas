import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { boxAuth } from '../auth.js';
import { ownerConfig } from '../oidc.js';
import { pilotPage } from './page.js';

const origin = new URL(process.env.AMP_DEPLOYMENT_URL!).origin;
const config = ownerConfig(origin, process.env);
if (!config || !origin.startsWith('https://')) throw new Error('Pilot requires Box sign-in');
const auth = boxAuth(config, () => false);
const directory = process.env.AMP_DEPLOYMENT_DATA_DIRECTORY!;
const owner = config.owner;
// The pilot has no board grants. Its operator can enable or disable the diagnostic tool only.
const db = new Database(join(directory, 'pilot-policy.sqlite'), { create: true });
db.exec('CREATE TABLE IF NOT EXISTS policy(subject TEXT PRIMARY KEY, version TEXT NOT NULL) STRICT');
if (process.argv.length > 2) {
  const action = process.argv[2];
  if (action === 'enable') db.query('INSERT OR IGNORE INTO policy VALUES(?,?)').run(owner, crypto.randomUUID());
  else if (action === 'disable') db.query('DELETE FROM policy WHERE subject=?').run(owner);
  else throw new Error('Expected enable or disable');
  db.close();
  process.exit(0);
}
const account = () => {
  const policy = db.query<{ version: string }, [string]>('SELECT version FROM policy WHERE subject=?').get(owner);
  return policy
    ? createHash('sha256')
        .update(JSON.stringify([config.oidc?.issuer, config.clientId, owner, policy.version]))
        .digest('hex')
    : null;
};
const scope = 'canvas:session';
const resource = `${origin}/mcp`;
const metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
const deny = () =>
  new Response('MCP authorization required.', {
    status: 401,
    headers: {
      'www-authenticate': `Bearer resource_metadata="${metadata}", scope="${scope}"`,
      'cache-control': 'no-store',
    },
  });
const socket = join(directory, 'oauth-pilot.sock');
const upstream = (path: string, init: RequestInit) =>
  fetch(`http://localhost${path}`, { ...init, unix: socket, redirect: 'manual', decompress: false });
function page(title: string, message: string, action = '', status = 200) {
  const { html, headers } = pilotPage(title, message, action);
  return new Response(html, { status, headers });
}
async function handle(req: Request) {
  const url = new URL(req.url),
    path = url.pathname;
  if (path === '/health') {
    const ready = await upstream('/.well-known/oauth-authorization-server', {}).then(
      (r) => r.ok,
      () => false,
    );
    return Response.json({ ok: ready, configured: true }, { status: ready ? 200 : 503 });
  }
  if (path.startsWith('/auth/')) {
    const res = await auth(req);
    return typeof res === 'string' ? new Response(null, { status: 404 }) : res;
  }
  if (path === '/') {
    const who = await auth(req);
    if (who instanceof Response) return who;
    return page(
      'Signed in to the OAuth pilot',
      'Return to your MCP client’s authorization tab and reload it to continue.',
    );
  }
  if (path === '/.well-known/oauth-protected-resource/mcp' && req.method === 'GET')
    return Response.json({
      resource,
      authorization_servers: [origin],
      scopes_supported: [scope],
      bearer_methods_supported: ['header'],
    });
  if (path === '/mcp') {
    if (req.headers.has('origin') && req.headers.get('origin') !== origin) return new Response(null, { status: 403 });
    const bearer = req.headers.get('authorization');
    if (!bearer) return deny();
    const result = await upstream('/internal/check', { headers: { authorization: bearer } });
    if (!result.ok || (await result.text()) !== account()) return deny();
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
    const server = new McpServer({ name: 'pmx-canvas-oauth-pilot', version: '1' });
    server.registerTool(
      'pilot_connection',
      { description: 'Verify your personal pilot OAuth connection. No board access.', inputSchema: {} },
      () => ({ content: [{ type: 'text', text: 'Connected to the PMX Canvas OAuth pilot.' }] }),
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      return await transport.handleRequest(req);
    } finally {
      await server.close();
    }
  }
  const interaction = /^\/oauth\/interaction\/[\w-]+$/.test(path);
  const authorize = path === '/oauth/authorize';
  const resume = /^\/oauth\/authorize\/[\w-]+$/.test(path);
  // The issuer posts here to retire the previous browser session after a policy change.
  const confirm = path === '/session/end/confirm' && req.method === 'POST';
  const token = path === '/oauth/token',
    revoke = path === '/oauth/revoke';
  const get = ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration', '/oauth/jwks'].includes(
    path,
  );
  if (
    !(
      (req.method === 'GET' && (get || interaction || authorize || resume)) ||
      (req.method === 'POST' && (interaction || token || revoke || confirm))
    )
  )
    return new Response(null, { status: 404 });
  const headers = new Headers({ 'x-forwarded-proto': 'https', 'x-forwarded-host': new URL(origin).host });
  if (interaction || authorize || resume || confirm) {
    const who = await auth(req);
    if (who instanceof Response)
      return page(
        'Sign in to this pilot',
        'Sign in in a new tab, then return here and reload to connect your account.',
        '<a class="primary" href="/auth/signin" target="_blank" rel="noreferrer">Sign in</a>',
      );
    const current = account();
    if (who !== owner || !current) return new Response('Pilot unavailable for this account.', { status: 403 });
    headers.set('x-pilot-account', current);
    if (!authorize)
      headers.set(
        'cookie',
        (req.headers.get('cookie') ?? '')
          .split(';')
          .filter((c) => !c.trim().startsWith('__Host-pmx-'))
          .join(';'),
      );
  }
  for (const key of ['origin', 'content-type']) {
    const value = req.headers.get(key);
    if (value) headers.set(key, value);
  }
  const body = req.method === 'POST' ? await req.text() : undefined;
  if (token) {
    const current = account();
    if (current) headers.set('x-pilot-account', current);
  }
  if (authorize || token) {
    const params = authorize ? url.searchParams : new URLSearchParams(body);
    if (params.getAll('resource').length !== 1 || params.get('resource') !== resource)
      return Response.json({ error: 'invalid_target' }, { status: 400 });
  }
  return upstream(path + url.search, { method: req.method, headers, body });
}
Bun.serve({
  port: Number(process.env.PORT),
  maxRequestBodySize: 65536,
  async fetch(req) {
    const result = await handle(req);
    if (result.status < 400 || req.headers.get('sec-fetch-dest') !== 'document') return result;
    const error = page(
      result.status === 403 ? 'Access unavailable' : 'Connection unavailable',
      result.status === 403
        ? 'This account cannot use the pilot. Check your account and agent access.'
        : 'Open a fresh connection link from your MCP client to try again.',
      '',
      result.status,
    );
    for (const cookie of result.headers.getSetCookie()) error.headers.append('set-cookie', cookie);
    return error;
  },
});
