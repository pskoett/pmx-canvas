import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmodSync, unlinkSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Provider, { errors } from 'oidc-provider';
import { oauthPage } from './page.ts';
import { storage } from './storage.mjs';
import { clients, clientName, copilotId, copilotDesktopId, vscodeId, chatgptId } from './clients.ts';

process.umask(0o077);
const env = process.env;
const directory = env.AMP_DEPLOYMENT_DATA_DIRECTORY;
const origin = new URL(env.AMP_DEPLOYMENT_URL).origin;
const resource = `${origin}/mcp`;
const scope = 'canvas:session';
if (!origin.startsWith('https://') || !env.PMX_OWNER_ID || !(env.APP_SESSION_SECRET?.length >= 32))
  throw new Error('Incomplete Box configuration');
const policy = new DatabaseSync(join(directory, 'grants.sqlite'), { timeout: 1000 });
const primary = JSON.stringify([env.PMX_OIDC_ISSUER ?? 'Amp', env.PMX_OIDC_CLIENT_ID ?? env.AMP_OAUTH_CLIENT_ID]);
const github = JSON.stringify(['GitHub', env.PMX_GITHUB_CLIENT_ID]);
const namespaces = JSON.stringify(
  env.PMX_DUAL_LOGIN === 'true' ? [primary, github] : [env.PMX_GITHUB_CLIENT_ID ? github : primary],
);
const liveAccount = (id) =>
  policy
    .prepare(`SELECT a.id, a.subject, a.provider FROM oauth_accounts a LEFT JOIN agent_policy p ON p.subject=a.subject
  WHERE a.id=? AND a.provider IN (SELECT value FROM json_each(?)) AND a.generation=coalesce(p.version,'initial') AND coalesce(p.enabled,1)=1
  AND (a.subject=? OR EXISTS(SELECT 1 FROM grants g WHERE g.subject=a.subject))`)
    .get(id, namespaces, env.PMX_OWNER_ID);
const connectionId = (grant) =>
  grantConnections.find(grant)?.connection ?? createHash('sha256').update(grant).digest('hex');
const liveGrant = (id) => {
  const row = policy
    .prepare('SELECT account FROM oauth_connections WHERE id=? AND revokedAt IS NULL')
    .get(connectionId(id));
  return row && liveAccount(row.account);
};
const adapter = storage(join(directory, 'oauth.sqlite'), env.APP_SESSION_SECRET, {
  liveGrant,
  revoke(id) {
    policy
      .prepare('UPDATE oauth_connections SET revokedAt=?,version=? WHERE id=? AND revokedAt IS NULL')
      .run(Date.now(), crypto.randomUUID(), connectionId(id));
  },
});
const keys = new adapter('ProviderKeys');
const grantConnections = new adapter('GrantConnection');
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
  clients: [
    ...clients,
    { id: vscodeId, callbacks: ['http://127.0.0.1:33418/', 'https://vscode.dev/redirect'] },
    {
      id: copilotDesktopId,
      callbacks: ['github-app://oauth/callback', 'http://127.0.0.1/', 'http://127.0.0.1/callback'],
    },
  ]
    .filter((c) => c.id !== chatgptId)
    .flatMap((c) =>
      c.id === 'claude-code' ? [c, { ...c, id: 'https://claude.ai/oauth/claude-code-client-metadata' }] : [c],
    )
    .map(({ id, callbacks }) => ({
      client_id: id,
      application_type: 'native',
      redirect_uris: callbacks,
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
        id === chatgptId || /^https:\/\/ampcode\.com\/oauth\/client-metadata(?:\/[A-Za-z0-9_-]+)?\.json$/.test(id),
      allowClient: (_ctx, c) =>
        c.clientAuthMethod === 'none' &&
        (c.clientId !== chatgptId ||
          c.redirectUris.every((uri) => uri === 'https://chatgpt.com/connector_platform_oauth_redirect')),
    },
  },
  interactions: { url: (_ctx, i) => `/oauth/interaction/${i.uid}` },
  findAccount: async (ctx, id) =>
    liveAccount(id) && (ctx.path === '/oauth/token' || ctx.get('x-canvas-account') === id)
      ? { accountId: id, claims: async () => ({ sub: id }) }
      : undefined,
});
provider.proxy = true;
const handle = provider.callback();
const socket = join(directory, 'oauth.sock');
if (existsSync(socket)) unlinkSync(socket);
const server = createServer(async (req, res) => {
  try {
    res.setHeader('cache-control', 'no-store');
    if (req.url === '/internal/ready') {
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
      const id = connectionId(token.grantId);
      policy.prepare('UPDATE oauth_connections SET lastUsedAt=? WHERE id=?').run(Date.now(), id);
      res.end(id);
      return;
    }
    if (req.url.startsWith('/oauth/interaction/')) {
      const account = req.headers['x-canvas-account'];
      const interaction = await provider.interactionDetails(req, res);
      const identity = account && liveAccount(account);
      const consent = interaction.prompt.name === 'consent';
      if (
        !identity ||
        req.url !== `/oauth/interaction/${interaction.uid}` ||
        (consent && interaction.session?.accountId !== account)
      ) {
        res.writeHead(403).end();
        return;
      }
      if (req.method === 'GET') {
        const client = String(interaction.params.client_id);
        // The gateway has already authenticated this browser. Keep the consent screen, not a second login click.
        if (interaction.prompt.name === 'login' && clientName(client) === 'ChatGPT') {
          await provider.interactionFinished(
            req,
            res,
            { login: { accountId: account } },
            { mergeWithLastSubmission: false },
          );
          return;
        }
        // Chromium applies form-action through the issuer's redirect to the validated client callback.
        const name = clientName(client);
        const requester = name ? `${name} (${client})` : client;
        const [issuer] = JSON.parse(identity.provider);
        const prefix = issuer === 'GitHub' ? 'github:' : issuer === 'Amp' ? '' : `oidc:${issuer}#`;
        const subject = identity.subject.slice(prefix.length);
        const label = policy.prepare('SELECT label FROM profiles WHERE subject=?').get(identity.subject)?.label;
        const person = label && label !== subject ? `${label} (${subject})` : subject;
        const page = oauthPage(
          consent ? `Allow ${requester} to access your boards?` : `Connect ${requester}?`,
          `Signed in as ${person} via ${issuer}`,
          `${consent ? '<p>This client can use every board you can access, limited to your role on each board.</p><p>Disconnect at any time from your account menu.</p>' : ''}
           <form method="post"><input type="hidden" name="account" value="${identity.id}">
             <button class="primary" name="decision" value="${consent ? 'allow' : 'review'}">${consent ? 'Allow access' : 'Review access'}</button>
             <button name="decision" value="decline">Decline</button>
           </form>`,
          interaction.params.redirect_uri === 'github-app://oauth/callback'
            ? 'github-app:'
            : new URL(interaction.params.redirect_uri).origin,
        );
        res.writeHead(200, page.headers).end(page.html);
        return;
      }
      if (req.method !== 'POST' || req.headers.origin !== origin) {
        res.writeHead(403).end();
        return;
      }
      const form = new URLSearchParams(await new Response(req).text());
      const decision = form.get('decision');
      if (
        form.getAll('account').length !== 1 ||
        form.get('account') !== account ||
        form.getAll('decision').length !== 1
      ) {
        res.writeHead(403).end();
        return;
      }
      if (decision === 'decline') {
        await provider.interactionFinished(req, res, { error: 'access_denied' }, { mergeWithLastSubmission: false });
        return;
      }
      if (interaction.prompt.name === 'login' && decision === 'review') {
        await provider.interactionFinished(
          req,
          res,
          { login: { accountId: account } },
          { mergeWithLastSubmission: false },
        );
        return;
      }
      if (!consent || decision !== 'allow') {
        res.writeHead(403).end();
        return;
      }
      const client = String(interaction.params.client_id);
      const existing = interaction.grantId;
      const grant =
        (existing && (await provider.Grant.find(existing))) ||
        new provider.Grant({ accountId: account, clientId: client });
      grant.addResourceScope(resource, scope);
      grant.addOIDCScope(interaction.prompt.details.missingOIDCScope?.join(' ') ?? '');
      const grantId = await grant.save();
      if (!liveAccount(account)) {
        res.writeHead(403).end();
        return;
      }
      const label = clientName(client);
      const product = label === 'GitHub Copilot' ? copilotId : client;
      // OAuth grants stay bound to the requesting client. Canvas tasks and revocation use the product connection.
      const shared =
        product === copilotId &&
        policy
          .prepare(
            'SELECT id FROM oauth_connections WHERE account=? AND client=? AND revokedAt IS NULL AND expiresAt>? LIMIT 1',
          )
          .get(account, product, Date.now());
      if (shared) grantConnections.upsert(grantId, { connection: shared.id }, grant.remainingTTL);
      policy
        .prepare('INSERT INTO oauth_clients VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label')
        .run(product, product.startsWith('https://') ? new URL(product).origin : 'Native client', label);
      policy
        .prepare(
          'INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?) ON CONFLICT(id) DO UPDATE SET expiresAt=excluded.expiresAt',
        )
        .run(connectionId(grantId), account, product, Date.now(), crypto.randomUUID(), grant.exp * 1000);
      await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
      return;
    }
    await handle(req, res);
  } catch {
    if (!res.headersSent && req.url.startsWith('/oauth/interaction/')) {
      const page = oauthPage(
        'Connection request unavailable',
        'Start again from the app you want to connect to PMX Canvas.',
      );
      res.writeHead(400, page.headers).end(page.html);
      return;
    }
    if (!res.headersSent) res.writeHead(400);
    res.end('OAuth request unavailable.');
  }
});
server.listen(socket, () => chmodSync(socket, 0o600));
