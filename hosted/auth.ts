import { createHash, randomBytes } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { acceptsPrincipal, loginIssuer, loginProvider, type LoginProfile, type OwnerConfig } from './oidc.js';
import { interstitial } from './interstitial.js';
import { oauthPage } from './oauth/page.js';

const session = '__Host-pmx-session';
const transaction = '__Host-pmx-signin';
const random = () => randomBytes(32).toString('base64url');
const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}`;

/** A short-lived PMX browser session. No provider access or refresh tokens are kept. */
export function boxAuth(
  config: OwnerConfig,
  canRead: (subject: string, boardId: string) => boolean,
  presetIssuer?: string,
  sharing?: { redeem: (subject: string, code: string) => string | null; hasAccess: (subject: string) => boolean },
  saveProfile?: (subject: string, profile: LoginProfile) => void,
) {
  const provider = loginProvider(config, presetIssuer);
  const issuer = loginIssuer(config);
  const audience = (name: string) => (issuer ? JSON.stringify([name, issuer, config.clientId]) : name);
  const key = createHash('sha256').update(config.sessionSecret).digest();
  const seal = (claims: Record<string, string>, purpose: string, seconds: number) =>
    new EncryptJWT(claims)
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience(audience(purpose))
      .setIssuer(config.origin)
      .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
      .encrypt(key);
  async function read(req: Request, name: string) {
    const value = new Bun.CookieMap(req.headers.get('cookie') ?? '').get(name);
    if (!value) return null;
    try {
      return (
        await jwtDecrypt(value, key, {
          audience: audience(name),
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
  async function sessionSubject(req: Request, expires?: (seconds: number) => void) {
    const payload = await read(req, session);
    if (payload?.exp) expires?.(payload.exp);
    const sub = payload?.sub;
    return typeof sub === 'string' && acceptsPrincipal(issuer, sub) ? sub : null;
  }
  function retryPage(title: string, message: string, status = 200, headers = new Headers()) {
    const page = oauthPage(title, message, '<a class="primary" href="/auth/signin">Sign in again</a>');
    for (const [key, value] of Object.entries(page.headers)) headers.set(key, value);
    headers.set('Referrer-Policy', 'no-referrer');
    return new Response(page.html, { status, headers });
  }
  return async (req: Request, expires?: (seconds: number) => void): Promise<Response | string> => {
    const url = new URL(req.url);
    if (url.pathname === '/auth/retry' && req.method === 'GET')
      return retryPage(
        'Sign in again',
        'This sign-in link is no longer active. Start a new sign-in to open your workbench.',
      );
    if (url.pathname === '/auth/logout' && req.method === 'POST') {
      if (req.headers.get('origin') !== config.origin) return new Response('Origin refused', { status: 403 });
      const headers = new Headers({ Location: '/auth/signed-out', 'Cache-Control': 'no-store' });
      for (const name of [session, transaction]) headers.append('Set-Cookie', cookie(name, '', 0));
      return new Response(null, { status: 303, headers });
    }
    if (url.pathname === '/auth/signed-out' && req.method === 'GET') {
      const page = oauthPage(
        'You’re signed out',
        'Sign in to open your workbench again.',
        '<a class="primary" href="/auth/signin">Sign in</a>',
      );
      return new Response(page.html, { headers: page.headers });
    }
    if (url.pathname === '/auth/signin' && req.method === 'GET') {
      const state = random(),
        nonce = random(),
        verifier = random();
      const board = url.searchParams.get('board') ?? '';
      const card = url.searchParams.get('card') ?? '';
      const invite = url.searchParams.get('invite') ?? '';
      const approval = url.searchParams.get('approval') ?? '';
      const oauth = url.searchParams.get('oauth') ?? '';
      const access = url.searchParams.get('settings') === 'access' ? 'access' : '';
      if ((invite && !/^[\w-]{43}$/.test(invite)) || (approval && !/^[\w-]{32}$/.test(approval)))
        return new Response('Invalid link', { status: 400 });
      let location: string;
      try {
        location = await provider.authorize(state, nonce, verifier);
      } catch {
        return new Response('Sign-in provider unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
      }
      return new Response(null, {
        status: 303,
        headers: {
          Location: location,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Set-Cookie': cookie(
            transaction,
            await seal({ state, nonce, verifier, board, card, invite, approval, access, oauth }, transaction, 600),
            600,
          ),
        },
      });
    }
    if (url.pathname === '/auth/callback' && req.method === 'GET') {
      const tx = await read(req, transaction);
      const headers = new Headers({
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      // A restored tab must not cancel a newer sign-in in another tab.
      const matches = tx && tx.state === url.searchParams.get('state');
      if (matches) headers.set('Set-Cookie', cookie(transaction, '', 0));
      const code = url.searchParams.get('code');
      if (
        !matches ||
        !code ||
        url.searchParams.has('error') ||
        typeof tx.verifier !== 'string' ||
        typeof tx.nonce !== 'string'
      ) {
        const subject = await sessionSubject(req);
        headers.set('Location', !subject ? '/auth/retry' : subject === config.owner ? '/' : '/access');
        return new Response(null, { status: 303, headers });
      }
      try {
        const { subject, profile } = await provider.identify(code, tx.nonce, tx.verifier, url.searchParams.get('iss'));
        let target = typeof tx.board === 'string' && tx.board ? `/?board=${encodeURIComponent(tx.board)}` : '/';
        if (typeof tx.invite === 'string' && tx.invite) {
          const scope = subject !== config.owner && sharing?.redeem(subject, tx.invite);
          if (!scope)
            return interstitial(
              'harbor',
              'Invite unavailable for this account.',
              '<p>Ask the owner for a new invite link.</p><form action="/"><button>Open workbench</button></form>',
              403,
              headers,
            );
          target = scope === 'canvas' ? '/access' : `/access?board=${encodeURIComponent(scope.slice(6))}`;
        } else if (
          subject !== config.owner &&
          !(typeof tx.board === 'string' && tx.board && canRead(subject, tx.board)) &&
          !(target === '/' && sharing?.hasAccess(subject))
        )
          throw new Error('Sign-in refused');
        else if (typeof tx.oauth === 'string' && tx.oauth) target = `/oauth/authorize?${new URLSearchParams(tx.oauth)}`;
        else if (typeof tx.approval === 'string' && tx.approval) target = `/agent/approve?code=${tx.approval}`;
        else if (tx.access === 'access' && subject === config.owner) target = '/owner/access';
        else if (subject !== config.owner && target === '/') target = '/access';
        else if (tx.board && typeof tx.card === 'string' && tx.card) target += `&card=${encodeURIComponent(tx.card)}`;
        // The session proves identity, not authority. Never put grants in it.
        saveProfile?.(subject, profile);
        headers.append('Set-Cookie', cookie(session, await seal({ sub: subject }, session, 28800), 28800));
        headers.set('Location', target);
        return new Response(null, { status: 303, headers });
      } catch {
        return retryPage('Sign-in refused', 'Sign in with an account that has access to this workbench.', 403, headers);
      }
    }
    const subject = await sessionSubject(req, expires);
    if (subject) return subject;
    if (
      req.method === 'GET' &&
      url.pathname === '/owner/access' &&
      req.headers.get('accept')?.includes('text/html') &&
      !req.headers.has('authorization')
    )
      return new Response(null, {
        status: 303,
        headers: { Location: '/auth/signin?settings=access', 'Cache-Control': 'no-store' },
      });
    if (req.method === 'GET' && ['/', '/workbench', '/access', '/agent/approve'].includes(url.pathname)) {
      const board = url.searchParams.get('board');
      const card = url.searchParams.get('card');
      const approval = url.pathname === '/agent/approve' && url.searchParams.get('code');
      return new Response(null, {
        status: 303,
        headers: {
          Location: approval
            ? `/auth/signin?approval=${encodeURIComponent(approval)}`
            : board
              ? `/auth/signin?${new URLSearchParams({ board, ...(card ? { card } : {}) })}`
              : '/auth/signin',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        },
      });
    }
    return new Response('Sign-in required', { status: 401 });
  };
}
