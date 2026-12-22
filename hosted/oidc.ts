import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';

const ampIssuer = 'https://auth.ampcode.com';
const ampResource = 'https://ampcode.com/api/v2';

export interface LoginProfile {
  label: string | null;
  picture: string | null;
}

function displayProfile(claims: Record<string, unknown>): LoginProfile {
  const name = (value: unknown) => (typeof value === 'string' && !/\S@\S/.test(value) ? value.trim() : '');
  const label =
    name(claims.name) ||
    name(claims.preferred_username) ||
    [name(claims.given_name), name(claims.family_name)].filter(Boolean).join(' ');
  const url = typeof claims.picture === 'string' && claims.picture.length <= 2048 ? URL.parse(claims.picture) : null;
  return {
    label: label.slice(0, 40) || null,
    picture: url?.protocol === 'https:' && !url.username && !url.password && !/@|%40/i.test(url.href) ? url.href : null,
  };
}

export interface OwnerConfig {
  origin: string;
  owner: string;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  github?: boolean;
  additionalGitHub?: { clientId: string; clientSecret: string };
  oidc?: { issuer: string; userinfo: boolean };
}

export function loginNamespaces(config: OwnerConfig) {
  const primary = JSON.stringify([loginIssuer(config) ?? 'Amp', config.clientId]);
  return config.additionalGitHub ? [primary, JSON.stringify(['GitHub', config.additionalGitHub.clientId])] : [primary];
}

export function subjectNamespace(namespaces: string[], subject: string) {
  return namespaces.length === 2 && subject.startsWith('github:') ? namespaces[1] : namespaces[0];
}

export function inviteNamespace(namespaces: string[]) {
  return namespaces.length === 1 ? namespaces[0] : JSON.stringify(namespaces);
}

export function loginIssuer(config: OwnerConfig) {
  return config.github ? 'GitHub' : config.oidc?.issuer;
}

// Existing operator records use bare Amp IDs. OIDC issuers cannot contain fragments.
export function acceptsPrincipal(issuer: string | undefined, id: string, dual = false) {
  if (dual && id.startsWith('github:')) issuer = 'GitHub';
  if (issuer === 'GitHub') return /^github:[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id.slice(7)));
  const prefix = issuer ? `oidc:${issuer}#` : '';
  return issuer ? id.startsWith(prefix) && id.length > prefix.length : !!id && !/^(oidc|github):/.test(id);
}

export function ownerConfig(origin: string, env: Record<string, string | undefined>): OwnerConfig | null {
  const { PMX_OWNER_ID: owner, APP_SESSION_SECRET: sessionSecret, PMX_OIDC_ISSUER: issuer } = env;
  const standard = Object.keys(env).some((name) => name.startsWith('PMX_OIDC_'));
  const github = Object.keys(env).some((name) => name.startsWith('PMX_GITHUB_'));
  if (!['true', 'false'].includes(env.PMX_DUAL_LOGIN ?? 'false')) return null;
  const dual = env.PMX_DUAL_LOGIN === 'true';
  if (dual && (standard || !env.PMX_GITHUB_CLIENT_ID || !env.PMX_GITHUB_CLIENT_SECRET)) return null;
  if (!dual && github && (standard || env.AMP_OAUTH_CLIENT_ID || env.AMP_OAUTH_CLIENT_SECRET)) return null;
  const prefix = github && !dual ? 'PMX_GITHUB' : standard ? 'PMX_OIDC' : 'AMP_OAUTH';
  const clientId = env[`${prefix}_CLIENT_ID`];
  const clientSecret = env[`${prefix}_CLIENT_SECRET`];
  if (!owner || !clientId || !clientSecret || !sessionSecret || sessionSecret.length < 32) return null;
  if (standard) {
    if (!issuer || !URL.canParse(issuer) || !['true', 'false'].includes(env.PMX_OIDC_USERINFO ?? 'false')) return null;
    const url = new URL(issuer);
    if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(issuer)) return null;
  }
  if (!acceptsPrincipal(github && !dual ? 'GitHub' : issuer, owner, dual)) return null;
  return {
    github: github && !dual,
    additionalGitHub: dual
      ? { clientId: env.PMX_GITHUB_CLIENT_ID!, clientSecret: env.PMX_GITHUB_CLIENT_SECRET! }
      : undefined,
    origin,
    owner,
    clientId,
    clientSecret,
    sessionSecret,
    oidc: issuer ? { issuer, userinfo: env.PMX_OIDC_USERINFO === 'true' } : undefined,
  };
}

const metadata = z.object({
  issuer: z.string(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  jwks_uri: z.url(),
  userinfo_endpoint: z.url().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

const fetchJson = async (url: string, init?: RequestInit) => {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Provider refused request');
  return response.json();
};

/** Verified provider identity only. Board grants and browser sessions belong to the caller. */
export function loginProvider(config: OwnerConfig, presetIssuer = ampIssuer) {
  const issuer = config.oidc?.issuer ?? presetIssuer;
  const callback = `${config.origin}/auth/callback${config.github && config.additionalGitHub ? '/github' : ''}`;
  if (config.github) {
    const client = { client_id: config.clientId, redirect_uri: callback };
    return {
      async authorize(state: string, _nonce: string, verifier: string) {
        const params = new URLSearchParams({
          ...client,
          state,
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        });
        return `https://github.com/login/oauth/authorize?${params}`;
      },
      async identify(code: string, _nonce: string, verifier: string) {
        const token = await fetchJson('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: new URLSearchParams({ ...client, client_secret: config.clientSecret, code, code_verifier: verifier }),
        });
        const { access_token } = z.object({ access_token: z.string().min(1), scope: z.literal('') }).parse(token);
        const user = await fetchJson('https://api.github.com/user', {
          headers: { Authorization: `Bearer ${access_token}`, 'User-Agent': 'PMX-Canvas' },
        });
        const { id, login, name, avatar_url } = z
          .object({
            id: z.int().positive(),
            login: z.string(),
            name: z.string().nullish(),
            avatar_url: z.string().optional(),
          })
          .parse(user);
        const profile = displayProfile({ name, picture: avatar_url });
        if (/^[a-z0-9_-]{1,39}$/i.test(login)) {
          const handle = `@${login}`;
          const label =
            profile.label && ![login, handle].includes(profile.label) ? `${handle} · ${profile.label}` : handle;
          profile.label = label.length <= 40 ? label : handle;
        }
        return { subject: `github:${id}`, profile };
      },
    };
  }
  async function discover() {
    const doc = config.oidc
      ? metadata.parse(await fetchJson(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`))
      : {
          issuer,
          authorization_response_iss_parameter_supported: false,
          authorization_endpoint: `${issuer}/oauth2/authorize`,
          token_endpoint: `${issuer}/oauth2/token`,
          jwks_uri: `${issuer}/oauth2/jwks`,
          token_endpoint_auth_methods_supported: ['client_secret_post'],
          userinfo_endpoint: `${issuer}/oauth2/userinfo`,
        };
    if (doc.issuer !== issuer) throw new Error('Unexpected discovery issuer');
    for (const value of [doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri, doc.userinfo_endpoint]) {
      if (!value) continue;
      const url = new URL(value);
      // Production issuers must be HTTPS. Direct loopback fixtures can use same-origin HTTP.
      if (
        url.username ||
        url.password ||
        url.hash ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.origin === new URL(issuer).origin))
      )
        throw new Error('Invalid OIDC endpoint');
    }
    const methods = doc.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
    const basic = methods.includes('client_secret_basic');
    if (!basic && !methods.includes('client_secret_post')) throw new Error('Unsupported client authentication');
    if (config.oidc?.userinfo && !doc.userinfo_endpoint) throw new Error('Missing userinfo endpoint');
    return { ...doc, basic, keys: createRemoteJWKSet(new URL(doc.jwks_uri)) };
  }
  let cached: ReturnType<typeof discover> | undefined;
  const endpoints = () =>
    (cached ??= discover().catch((error) => {
      cached = undefined;
      throw error;
    }));
  return {
    async authorize(state: string, nonce: string, verifier: string) {
      const url = new URL((await endpoints()).authorization_endpoint);
      const params = {
        client_id: config.clientId,
        redirect_uri: callback,
        response_type: 'code',
        scope: 'openid profile',
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      };
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      if (!config.oidc) url.searchParams.set('resource', ampResource);
      return url.href;
    },
    async identify(code: string, nonce: string, verifier: string, responseIssuer: string | null) {
      const doc = await endpoints();
      if (
        config.oidc &&
        (responseIssuer !== null || doc.authorization_response_iss_parameter_supported) &&
        responseIssuer !== issuer
      )
        throw new Error('Unexpected authorization response issuer');
      const body = new URLSearchParams({
        code,
        code_verifier: verifier,
        redirect_uri: callback,
        grant_type: 'authorization_code',
      });
      const headers = new Headers();
      if (doc.basic) {
        const encode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);
        headers.set(
          'Authorization',
          `Basic ${Buffer.from(`${encode(config.clientId)}:${encode(config.clientSecret)}`).toString('base64')}`,
        );
      } else {
        body.set('client_id', config.clientId);
        body.set('client_secret', config.clientSecret);
      }
      if (!config.oidc) body.set('resource', ampResource);
      const tokens = await fetchJson(doc.token_endpoint, { method: 'POST', headers, body });
      if (
        config.oidc &&
        (typeof tokens.access_token !== 'string' ||
          !tokens.access_token ||
          typeof tokens.token_type !== 'string' ||
          !tokens.token_type)
      )
        throw new Error('Incomplete token response');
      const { payload } = await jwtVerify(tokens.id_token, doc.keys, {
        algorithms: config.oidc ? ['RS256', 'ES256'] : ['RS256'],
        issuer,
        audience: config.clientId,
        requiredClaims: config.oidc ? ['exp', 'iat', 'sub', 'nonce'] : ['exp', 'sub', 'nonce'],
      });
      if (
        payload.nonce !== nonce ||
        typeof payload.sub !== 'string' ||
        !payload.sub ||
        (config.oidc && !/^[ -~]{1,255}$/.test(payload.sub)) ||
        (config.oidc && Array.isArray(payload.aud) && payload.aud.some((aud) => aud !== config.clientId)) ||
        (((Array.isArray(payload.aud) && payload.aud.length > 1) || payload.azp !== undefined) &&
          payload.azp !== config.clientId)
      )
        throw new Error('Invalid ID token');
      let profile = displayProfile(payload);
      const bearer = typeof tokens.access_token === 'string' && tokens.token_type?.toLowerCase() === 'bearer';
      if (
        doc.userinfo_endpoint &&
        (config.oidc?.userinfo || (!config.oidc && bearer && (!profile.label || !profile.picture)))
      ) {
        if (!bearer) throw new Error('Expected bearer token');
        const lookup = fetchJson(doc.userinfo_endpoint, {
          // WorkOS Connect documents POST for the Amp preset.
          method: config.oidc ? 'GET' : 'POST',
          headers: { Authorization: `Bearer ${tokens.access_token}` },
        });
        // Optional Amp profile enrichment must not turn a profile outage into a sign-in outage.
        const info = config.oidc ? await lookup : await lookup.catch(() => null);
        if (info || config.oidc) {
          if (info?.sub !== payload.sub) throw new Error('Userinfo subject mismatch');
          const enriched = displayProfile({ ...payload, ...info });
          // A picture-only Amp lookup can return a blank or non-shareable name.
          if (!config.oidc) enriched.label ??= profile.label;
          profile = enriched;
        }
      }
      const id = config.oidc ? `oidc:${issuer}#${payload.sub}` : payload.sub;
      if (!acceptsPrincipal(config.oidc?.issuer, id)) throw new Error('Invalid subject');
      return { subject: id, profile };
    },
  };
}
