import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmodSync, unlinkSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Provider, { errors } from 'oidc-provider';
import { pilotPage } from './page.ts';
import { storage } from './storage.mjs';

process.umask(0o077);
const env = process.env;
const directory = env.AMP_DEPLOYMENT_DATA_DIRECTORY;
const origin = new URL(env.AMP_DEPLOYMENT_URL).origin;
const resource = `${origin}/mcp`;
const scope = 'canvas:session';
if (!origin.startsWith('https://') || !env.PMX_OWNER_ID || !(env.APP_SESSION_SECRET?.length >= 32))
  throw new Error('Incomplete pilot configuration');
const boards = env.PMX_OAUTH_RUNTIME === 'boards';
const policy = boards ? new DatabaseSync(join(directory, 'grants.sqlite')) : null;
const namespace = JSON.stringify([env.PMX_OIDC_ISSUER ?? 'Amp', env.PMX_OIDC_CLIENT_ID ?? env.AMP_OAUTH_CLIENT_ID]);
const liveAccount = (id) =>
  policy
    .prepare(`SELECT 1 FROM oauth_accounts a LEFT JOIN agent_policy p ON p.subject=a.subject
  WHERE a.id=? AND a.provider=? AND a.generation=coalesce(p.version,'initial') AND coalesce(p.enabled,1)=1
  AND (a.subject=? OR EXISTS(SELECT 1 FROM grants g WHERE g.subject=a.subject))`)
    .get(id, namespace, env.PMX_OWNER_ID);
const connectionId = (grant) => createHash('sha256').update(grant).digest('hex');
const liveGrant = (id) => {
  const row = policy
    .prepare('SELECT account FROM oauth_connections WHERE id=? AND revokedAt IS NULL')
    .get(connectionId(id));
  return row && liveAccount(row.account);
};
const adapter = storage(
  join(directory, boards ? 'oauth.sqlite' : 'oauth-pilot.sqlite'),
  env.APP_SESSION_SECRET,
  boards
    ? {
        liveGrant,
        revoke(id) {
          policy
            .prepare('UPDATE oauth_connections SET revokedAt=?,version=? WHERE id=? AND revokedAt IS NULL')
            .run(Date.now(), crypto.randomUUID(), connectionId(id));
        },
      }
    : null,
);
const keys = new adapter('ProviderKeys');
let jwks = keys.find('issuer');
if (!jwks) {
  jwks = { keys: [generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' })] };
  keys.upsert('issuer', jwks);
}
const provider = new Provider(origin, {
  adapter,
  jwks,
  scopes: [scope, 'offline_access'],
  responseTypes: ['code'],
  clientAuthMethods: ['none'],
  cookies: { keys: [createHash('sha256').update(`issuer cookies:${env.APP_SESSION_SECRET}`).digest('hex')] },
  clients: ['amp-cli', 'claude-code'].map((id) => ({
    client_id: id,
    application_type: 'native',
    redirect_uris:
      id === 'amp-cli'
        ? ['http://localhost:8976/oauth/callback', 'http://127.0.0.1:8976/oauth/callback']
        : ['http://localhost/callback', 'http://127.0.0.1/callback'],
    response_types: ['code'],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none',
  })),
  pkce: { required: () => true },
  ttl: { AuthorizationCode: 60, AccessToken: 600, RefreshToken: 2592000, Grant: 2592000 },
  issueRefreshToken: (_ctx, client) => client.grantTypeAllowed('refresh_token'),
  rotateRefreshToken: true,
  revokeGrantPolicy: () => true,
  routes: {
    authorization: '/oauth/authorize',
    token: '/oauth/token',
    revocation: '/oauth/revoke',
    jwks: '/oauth/jwks',
  },
  features: {
    devInteractions: { enabled: false },
    dPoP: { enabled: false },
    pushedAuthorizationRequests: { enabled: false },
    rpInitiatedLogout: { enabled: false },
    revocation: { enabled: true },
    userinfo: { enabled: false },
    resourceIndicators: {
      enabled: true,
      getResourceServerInfo(_ctx, uri) {
        if (uri !== resource) throw new errors.InvalidTarget();
        return { scope, audience: resource, accessTokenFormat: 'opaque', accessTokenTTL: 600 };
      },
    },
    clientIdMetadataDocument: {
      enabled: true,
      ack: 'draft-03',
      allowFetch: (_ctx, id) =>
        /^https:\/\/ampcode\.com\/oauth\/client-metadata(?:\/[A-Za-z0-9_-]+)?\.json$/.test(id) ||
        id === 'https://claude.ai/oauth/claude-code-client-metadata',
      allowClient: (_ctx, c) => c.clientAuthMethod === 'none',
    },
  },
  interactions: { url: (_ctx, i) => `/oauth/interaction/${i.uid}` },
  findAccount: async (ctx, id) =>
    (
      boards
        ? liveAccount(id) && (ctx.path === '/oauth/token' || ctx.get('x-pilot-account') === id)
        : ctx.get('x-pilot-account') === id
    )
      ? { accountId: id, claims: async () => ({ sub: id }) }
      : undefined,
});
provider.proxy = true;
const handle = provider.callback();
const socket = join(directory, 'oauth-pilot.sock');
if (existsSync(socket)) unlinkSync(socket);
const server = createServer(async (req, res) => {
  try {
    res.setHeader('cache-control', 'no-store');
    if (boards && req.url === '/internal/ready') {
      policy.prepare('SELECT id FROM oauth_accounts LIMIT 1').get();
      res.writeHead(204).end();
      return;
    }
    if (req.url === '/internal/check') {
      const raw = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const token = raw && (await provider.AccessToken.find(raw));
      if (!token || token.aud !== resource || !token.scopes.has(scope) || !(await provider.Grant.find(token.grantId))) {
        res.writeHead(401).end();
        return;
      }
      if (boards) {
        const id = connectionId(token.grantId);
        policy.prepare('UPDATE oauth_connections SET lastUsedAt=? WHERE id=?').run(Date.now(), id);
        res.end(id);
      } else res.end(token.accountId);
      return;
    }
    if (req.url.startsWith('/oauth/interaction/')) {
      const account = req.headers['x-pilot-account'];
      const interaction = await provider.interactionDetails(req, res);
      if (!account || req.url !== `/oauth/interaction/${interaction.uid}`) {
        res.writeHead(403).end();
        return;
      }
      if (req.method === 'GET') {
        const client = String(interaction.params.client_id);
        const consent = interaction.prompt.name === 'consent';
        // Chromium applies form-action through the issuer's redirect to the validated client callback.
        const page = pilotPage(
          consent ? (boards ? 'Connect this MCP client?' : 'Allow connection check?') : 'Connect your account',
          boards
            ? `${client} can use every board you can access, with your current role on each. Disconnect this client at any time in Settings → Access.`
            : consent
              ? `${client} can check its connection using your account. It cannot read or change boards.`
              : 'Continue with the account you used to sign in to this Canvas pilot.',
          `<form method="post"><button class="primary">${consent ? (boards ? 'Connect client' : 'Allow connection check') : 'Continue'}</button></form>`,
          new URL(interaction.params.redirect_uri).origin,
        );
        res.writeHead(200, page.headers).end(page.html);
        return;
      }
      if (req.method !== 'POST' || req.headers.origin !== origin) {
        res.writeHead(403).end();
        return;
      }
      if (interaction.prompt.name === 'login') {
        await provider.interactionFinished(
          req,
          res,
          { login: { accountId: account } },
          { mergeWithLastSubmission: false },
        );
        return;
      }
      if (interaction.prompt.name !== 'consent' || interaction.session?.accountId !== account) {
        res.writeHead(403).end();
        return;
      }
      const grant = interaction.grantId
        ? await provider.Grant.find(interaction.grantId)
        : new provider.Grant({ accountId: account, clientId: interaction.params.client_id });
      grant.addResourceScope(resource, scope);
      grant.addOIDCScope(interaction.prompt.details.missingOIDCScope?.join(' ') ?? '');
      const grantId = await grant.save();
      if (boards) {
        if (!liveAccount(account)) {
          res.writeHead(403).end();
          return;
        }
        const client = String(interaction.params.client_id);
        const label = client === 'claude-code' || client.startsWith('https://claude.ai/') ? 'Claude Code' : 'Amp';
        policy
          .prepare('INSERT OR IGNORE INTO oauth_clients VALUES(?,?,?)')
          .run(client, client.startsWith('https://') ? new URL(client).origin : 'Native client', label);
        policy
          .prepare(
            'INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?) ON CONFLICT(id) DO UPDATE SET expiresAt=excluded.expiresAt',
          )
          .run(connectionId(grantId), account, client, Date.now(), crypto.randomUUID(), grant.exp * 1000);
      }
      await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
      return;
    }
    await handle(req, res);
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end('Pilot request unavailable.');
  }
});
server.listen(socket, () => chmodSync(socket, 0o600));
