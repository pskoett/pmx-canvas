import { join } from 'node:path';
import { providerSignIn } from './auth.js';
import type { boardGrants } from './grants.js';
import { type OwnerConfig, subjectNamespace } from './oidc.js';
import { oauthPage } from './oauth/page.js';
import { chatgptId } from './oauth/clients.js';

export function oauthGateway(
  directory: string,
  config: OwnerConfig,
  grants: ReturnType<typeof boardGrants>,
  provider: string[],
) {
  const { origin } = config,
    resource = `${origin}/mcp`,
    metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
  const forward = (path: string, init: RequestInit) =>
    fetch(`http://localhost${path}`, {
      ...init,
      unix: join(directory, 'oauth.sock'),
      redirect: 'manual',
      decompress: false,
    }).catch(
      () => new Response('OAuth service unavailable.', { status: 503, headers: { 'cache-control': 'no-store' } }),
    );
  const denied = () =>
    new Response('MCP authorization required.', {
      status: 401,
      headers: {
        'cache-control': 'no-store',
        'www-authenticate': `Bearer resource_metadata="${metadata}", scope="canvas:session"`,
      },
    });
  return {
    async ready() {
      const res = await forward('/internal/ready', { signal: AbortSignal.timeout(1000) });
      return res.status === 204;
    },
    async identify(req: Request) {
      const authorization = req.headers.get('authorization');
      if (!authorization) return denied();
      const res = await forward('/internal/check', { headers: { authorization } });
      if (res.status === 503) return res;
      if (!res.ok) return denied();
      const id = await res.text();
      return grants.connection(id, provider, config.owner) ? id : denied();
    },
    async route(req: Request, auth: (req: Request) => Promise<string | Response>) {
      const url = new URL(req.url),
        path = url.pathname;
      if (
        req.method === 'GET' &&
        (path === '/.well-known/oauth-protected-resource/mcp' || path === '/.well-known/oauth-protected-resource')
      )
        return Response.json({
          resource,
          resource_name: 'PMX Canvas',
          resource_documentation: 'https://github.com/pskoett/pmx-canvas/blob/main/docs/personal-box.md',
          authorization_servers: [origin],
          scopes_supported: ['canvas:session'],
          bearer_methods_supported: ['header'],
        });
      const authorize = path === '/oauth/authorize',
        token = path === '/oauth/token',
        interaction = /^\/oauth\/interaction\/[\w-]+$/.test(path),
        resume = /^\/oauth\/authorize\/[\w-]+$/.test(path),
        confirm = path === '/session/end/confirm';
      if (
        !(
          req.method === 'GET' &&
          (authorize ||
            interaction ||
            resume ||
            ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration', '/oauth/jwks'].includes(
              path,
            ))
        ) &&
        !(req.method === 'POST' && (token || interaction || confirm || path === '/oauth/revoke'))
      )
        return null;
      const headers = new Headers({ 'x-forwarded-proto': 'https', 'x-forwarded-host': new URL(origin).host });
      if (authorize || interaction || resume || confirm) {
        const who = await auth(req);
        if (who instanceof Response) {
          if (authorize && url.searchParams.get('client_id') === chatgptId) {
            return new Response(null, {
              status: 303,
              headers: {
                location: `/auth/signin?${new URLSearchParams({ oauth: url.searchParams.toString() })}`,
                'cache-control': 'no-store',
                'referrer-policy': 'no-referrer',
              },
            });
          }
          const message = 'Sign-in opens in a new tab. Return here and reload to review the MCP connection request.';
          if (!config.oidc) return providerSignIn(config, message, { newTab: true });
          const page = oauthPage(
            null,
            message,
            '<a class="primary" href="/auth/signin" target="_blank" rel="noreferrer">Sign in</a>',
          );
          return new Response(page.html, { headers: page.headers });
        }
        const account = grants.oauthAccount(subjectNamespace(provider, who), who, config.owner);
        if (!account) {
          const page = oauthPage('Agent access is off', 'Ask the Box owner to allow agents for your account.');
          return new Response(page.html, { status: 403, headers: page.headers });
        }
        headers.set('x-canvas-account', account);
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
      if (authorize || token) {
        const params = authorize ? url.searchParams : new URLSearchParams(body);
        if (params.getAll('resource').length !== 1 || params.get('resource') !== resource)
          return Response.json({ error: 'invalid_target' }, { status: 400 });
      }
      return forward(path + url.search, { method: req.method, headers, body });
    },
  };
}
