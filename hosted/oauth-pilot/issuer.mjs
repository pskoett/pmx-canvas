import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmodSync, unlinkSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import Provider, { errors } from 'oidc-provider';
import { storage } from './storage.mjs';

process.umask(0o077);
const env = process.env;
const directory = env.AMP_DEPLOYMENT_DATA_DIRECTORY;
const origin = new URL(env.AMP_DEPLOYMENT_URL).origin;
const resource = `${origin}/mcp`;
const scope = 'canvas:session';
if (!origin.startsWith('https://') || !env.PMX_OWNER_ID || !(env.APP_SESSION_SECRET?.length >= 32))
  throw new Error('Incomplete pilot configuration');
const adapter = storage(join(directory, 'oauth-pilot.sqlite'), env.APP_SESSION_SECRET);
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
    ctx.get('x-pilot-account') === id ? { accountId: id, claims: async () => ({ sub: id }) } : undefined,
});
provider.proxy = true;
const handle = provider.callback();
const socket = join(directory, 'oauth-pilot.sock');
if (existsSync(socket)) unlinkSync(socket);
const server = createServer(async (req, res) => {
  try {
    res.setHeader('cache-control', 'no-store');
    if (req.url === '/internal/check') {
      const raw = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const token = raw && (await provider.AccessToken.find(raw));
      if (!token || token.aud !== resource || !token.scopes.has(scope) || !(await provider.Grant.find(token.grantId))) {
        res.writeHead(401).end();
        return;
      }
      res.end(token.accountId);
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
        const client = String(interaction.params.client_id).replace(/[&<>"']/g, '');
        // Chromium applies form-action through the issuer's redirect to the validated client callback.
        const callbackOrigin = new URL(interaction.params.redirect_uri).origin;
        res.writeHead(200, {
          'content-type': 'text/html;charset=utf-8',
          'content-security-policy': `default-src 'none'; form-action 'self' ${callbackOrigin}; frame-ancestors 'none'`,
          'referrer-policy': 'strict-origin',
        });
        res.end(
          `<!doctype html><title>Canvas OAuth pilot</title><h1>Authorize the Canvas pilot?</h1><p>${client} will be able to check its connection as your Box account until you disconnect. It cannot read or change boards.</p><form method="post"><button>Continue</button></form>`,
        );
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
      await provider.interactionFinished(
        req,
        res,
        { consent: { grantId: await grant.save() } },
        { mergeWithLastSubmission: true },
      );
      return;
    }
    await handle(req, res);
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end('Pilot request unavailable.');
  }
});
server.listen(socket, () => chmodSync(socket, 0o600));
