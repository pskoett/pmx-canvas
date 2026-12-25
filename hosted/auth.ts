import { createHash, randomBytes } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { acceptsPrincipal, loginIssuer, loginProvider, type LoginProfile, type OwnerConfig } from './oidc.js';
import { interstitial } from './interstitial.js';
import { oauthPage } from './oauth/page.js';
// Inline the Amp favicon wordmark and Primer's mark-github-16 so login makes no third-party requests.
import ampLogo from './amp.svg' with { type: 'text' };
import githubLogo from './github.svg' with { type: 'text' };

const session = '__Host-pmx-session';
const transaction = '__Host-pmx-signin';
const random = () => randomBytes(32).toString('base64url');
const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}`;

export function providerSignIn(
  config: OwnerConfig,
  message: string,
  options: { fields: URLSearchParams } | { newTab: true },
) {
  const dual = !!config.additionalGitHub;
  const providers = dual ? ['amp', 'github'] : [config.github ? 'github' : 'amp'];
  // Chromium applies form-action to every redirect. Provider selection is navigation, not consent.
  const links = providers.map((provider) => {
    const amp = provider === 'amp';
    const params = new URLSearchParams('fields' in options ? options.fields : undefined);
    if (dual) params.set('provider', provider);
    const href = params.size ? `/auth/signin?${params}` : '/auth/signin';
    const target = 'newTab' in options ? ' target="_blank" rel="noreferrer"' : '';
    return `<a href="${Bun.escapeHTML(href)}"${target} class="${provider}"><span aria-hidden="true">${amp ? ampLogo : githubLogo}</span>Sign in with ${amp ? 'Amp' : 'GitHub'}</a>`;
  });
  const page = oauthPage(null, message, `<div class="providers">${links.join('')}</div>`);
  return new Response(page.html, { headers: { ...page.headers, 'referrer-policy': 'no-referrer' } });
}

/** A short-lived PMX browser session. No provider access or refresh tokens are kept. */
export function boxAuth(
  config: OwnerConfig,
  canRead: (subject: string, boardId: string) => boolean,
  presetIssuer?: string,
  sharing?: {
    redeem: (subject: string, code: string) => string | null;
    reopen: (subject: string, code: string) => string | null;
    hasAccess: (subject: string) => boolean;
  },
  saveProfile?: (subject: string, profile: LoginProfile) => void,
) {
  const preset = (settings: OwnerConfig) => {
    const issuer = loginIssuer(settings);
    return {
      issuer,
      provider: loginProvider(settings, presetIssuer),
      // Keep existing session audiences, but bind each dual-login exchange to its client and callback.
      audience: (name: string) => {
        if (name === transaction && settings.additionalGitHub)
          return JSON.stringify([name, 'dual', issuer ?? 'Amp', settings.clientId]);
        return issuer ? JSON.stringify([name, issuer, settings.clientId]) : name;
      },
    };
  };
  const primary = preset(config);
  const github = config.additionalGitHub && preset({ ...config, ...config.additionalGitHub, github: true });
  const choices = github ? [primary, github] : [primary];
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
          audience: choices.map((choice) => choice.audience(name)),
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
    const source = choices.find((choice) => choice.audience(session) === payload?.aud);
    if (!source || typeof payload?.sub !== 'string' || !acceptsPrincipal(source.issuer, payload.sub)) return null;
    if (payload.exp) expires?.(payload.exp);
    return payload.sub;
  }
  function reopen(subject: string, invite: string) {
    const scope = sharing?.reopen(subject, invite);
    return scope && (scope === 'canvas' ? '/access' : `/?board=${encodeURIComponent(scope.slice(6))}`);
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
      const current = invite && (await sessionSubject(req));
      const joined = current && reopen(current, invite);
      if (joined)
        return new Response(null, {
          status: 303,
          headers: { Location: joined, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
        });
      const selected = url.searchParams.get('provider');
      if (github && selected === null) {
        const fields = new URLSearchParams();
        for (const [name, value] of Object.entries({ board, card, invite, approval, oauth, settings: access })) {
          if (value) fields.set(name, value);
        }
        const message = invite
          ? 'You’re invited to a board. Choose which account gets access.'
          : approval || oauth
            ? 'Sign in to review the connection request. You’ll choose whether to approve it next.'
            : 'Use the account that has access to your boards.';
        return providerSignIn(config, message, { fields });
      }
      if (
        selected !== null &&
        (!github || !['amp', 'github'].includes(selected) || url.searchParams.getAll('provider').length !== 1)
      )
        return new Response('Invalid provider', { status: 400 });
      const choice = github && selected === 'github' ? github : primary;
      let location: string;
      try {
        location = await choice.provider.authorize(state, nonce, verifier);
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
            await seal(
              { state, nonce, verifier, board, card, invite, approval, access, oauth },
              choice.audience(transaction),
              600,
            ),
            600,
          ),
        },
      });
    }
    const callback = url.pathname === '/auth/callback' ? primary : url.pathname === '/auth/callback/github' && github;
    if (callback && req.method === 'GET') {
      const tx = await read(req, transaction);
      const headers = new Headers({
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      // A restored tab must not cancel a newer sign-in in another tab.
      const matches = tx && tx.aud === callback.audience(transaction) && tx.state === url.searchParams.get('state');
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
        const { subject, profile } = await callback.provider.identify(
          code,
          tx.nonce,
          tx.verifier,
          url.searchParams.get('iss'),
        );
        let target = typeof tx.board === 'string' && tx.board ? `/?board=${encodeURIComponent(tx.board)}` : '/';
        if (typeof tx.invite === 'string' && tx.invite) {
          const scope = subject !== config.owner && sharing?.redeem(subject, tx.invite);
          const joined = scope
            ? scope === 'canvas'
              ? '/access'
              : `/access?board=${encodeURIComponent(scope.slice(6))}`
            : reopen(subject, tx.invite);
          // One page for every refusal: it must not reveal whether the link exists or who used it.
          if (!joined)
            return interstitial(
              'Invite unavailable for this account.',
              github
                ? `<p>If you already joined with this link, choose the account you used then. Amp and GitHub sign-ins are separate accounts.</p><p>Older invitations only work with the original sign-in provider. Otherwise, ask the owner for a new link.</p><form action="/auth/signin"><input type="hidden" name="invite" value="${Bun.escapeHTML(tx.invite)}"><button class="primary">Choose another account</button></form>`
                : '<p>If you already joined with this link, sign in with the account you used then. Otherwise, ask the owner for a new link.</p><form action="/"><button class="primary">Open workbench</button></form>',
              403,
              headers,
            );
          target = joined;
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
        headers.append(
          'Set-Cookie',
          cookie(session, await seal({ sub: subject }, callback.audience(session), 28800), 28800),
        );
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
