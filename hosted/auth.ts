import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from 'jose';

const ampIssuer = 'https://auth.ampcode.com';
const resource = 'https://ampcode.com/api/v2';
const session = '__Host-pmx-session';
const transaction = '__Host-pmx-signin';
const random = () => randomBytes(32).toString('base64url');
const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}`;

export interface OwnerConfig {
  origin: string;
  owner: string;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
}

/** A short-lived PMX browser session. No Amp API access or refresh tokens are kept. */
export function boxAuth(
  config: OwnerConfig,
  canRead: (subject: string, boardId: string) => boolean,
  issuer = ampIssuer,
) {
  const keys = createRemoteJWKSet(new URL('/oauth2/jwks', issuer));
  const callback = `${config.origin}/auth/callback`;
  const key = createHash('sha256').update(config.sessionSecret).digest();
  const seal = (claims: Record<string, string>, purpose: string, seconds: number) =>
    new EncryptJWT(claims)
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience(purpose)
      .setIssuer(config.origin)
      .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
      .encrypt(key);
  async function read(req: Request, name: string) {
    const value = new Bun.CookieMap(req.headers.get('cookie') ?? '').get(name);
    if (!value) return null;
    try {
      return (
        await jwtDecrypt(value, key, {
          audience: name,
          issuer: config.origin,
          requiredClaims: ['exp'],
          keyManagementAlgorithms: ['dir'],
          contentEncryptionAlgorithms: ['A256GCM'],
        })
      ).payload;
    } catch {
      return null;
    }
  }
  return async (req: Request): Promise<Response | string> => {
    const url = new URL(req.url);
    if (url.pathname === '/auth/signin' && req.method === 'GET') {
      const state = random(),
        nonce = random(),
        verifier = random();
      const board = url.searchParams.get('board') ?? '';
      const authorize = new URL('/oauth2/authorize', issuer);
      authorize.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: callback,
        resource,
        response_type: 'code',
        scope: 'openid',
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }).toString();
      return new Response(null, {
        status: 303,
        headers: {
          Location: authorize.href,
          'Cache-Control': 'no-store',
          'Set-Cookie': cookie(transaction, await seal({ state, nonce, verifier, board }, transaction, 600), 600),
        },
      });
    }
    if (url.pathname === '/auth/callback' && req.method === 'GET') {
      const tx = await read(req, transaction);
      const headers = new Headers({
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Set-Cookie': cookie(transaction, '', 0),
      });
      const code = url.searchParams.get('code');
      if (!tx || !code || tx.state !== url.searchParams.get('state') || typeof tx.verifier !== 'string')
        return new Response('Invalid sign-in transaction', { status: 400, headers });
      try {
        const response = await fetch(new URL('/oauth2/token', issuer), {
          method: 'POST',
          redirect: 'error',
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code,
            code_verifier: tx.verifier,
            redirect_uri: callback,
            resource,
            grant_type: 'authorization_code',
          }),
        });
        if (!response.ok) throw new Error('Token exchange refused');
        const { id_token } = await response.json();
        const { payload } = await jwtVerify(id_token, keys, {
          algorithms: ['RS256'],
          issuer,
          audience: config.clientId,
          requiredClaims: ['exp', 'sub', 'nonce'],
        });
        if (
          payload.nonce !== tx.nonce ||
          typeof payload.sub !== 'string' ||
          (payload.sub !== config.owner &&
            !(typeof tx.board === 'string' && tx.board && canRead(payload.sub, tx.board))) ||
          (((Array.isArray(payload.aud) && payload.aud.length > 1) || payload.azp !== undefined) &&
            payload.azp !== config.clientId)
        )
          throw new Error('Sign-in refused');
        // The session proves identity, not authority. Never put grants in it.
        headers.append('Set-Cookie', cookie(session, await seal({ sub: payload.sub }, session, 28800), 28800));
        headers.set(
          'Location',
          typeof tx.board === 'string' && tx.board ? `/?board=${encodeURIComponent(tx.board)}` : '/',
        );
        return new Response(null, { status: 303, headers });
      } catch {
        return new Response('Sign-in refused', { status: 403, headers });
      }
    }
    const subject = (await read(req, session))?.sub;
    if (typeof subject === 'string' && subject) return subject;
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/workbench')) {
      const board = url.searchParams.get('board');
      return new Response(null, {
        status: 303,
        headers: {
          Location: board ? `/auth/signin?board=${encodeURIComponent(board)}` : '/auth/signin',
          'Cache-Control': 'no-store',
        },
      });
    }
    return new Response('Sign-in required', { status: 401 });
  };
}
