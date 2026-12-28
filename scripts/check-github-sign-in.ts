import { env } from 'node:process';

// Check the private listener without following redirects or printing OAuth state.
const port = Number(env.PMX_CANVAS_PORT ?? 4313);

async function check(path: string, status: number) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  if (response.status !== status) {
    throw Error(`${path} returned ${response.status}, expected ${status}. Keep the proxy disabled.`);
  }
  return response.headers.get('location');
}

if ((await check('/', 303)) !== '/auth/signin') throw Error('Expected a redirect to /auth/signin.');
await check('/api/canvas/boards', 401);
const login = URL.parse((await check('/auth/signin', 303)) ?? '');
if (
  !login ||
  login.origin + login.pathname !== 'https://github.com/login/oauth/authorize' ||
  login.searchParams.get('client_id') !== env.PMX_GITHUB_CLIENT_ID ||
  login.searchParams.get('redirect_uri') !== URL.parse('/auth/callback', env.PMX_CANVAS_PUBLIC_URL)?.href
) {
  throw Error('Check the GitHub client ID and callback. Keep the proxy disabled.');
}
console.log('Canvas redirects to GitHub and rejects signed-out board requests.');
