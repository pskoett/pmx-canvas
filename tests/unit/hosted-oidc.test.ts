import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptJWT, generateKeyPair, exportJWK, SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { boxAuth } from '../../hosted/auth.js';
import { boardGrants } from '../../hosted/grants.js';
import { ownerConfig } from '../../hosted/oidc.js';
import { boxGate } from '../../hosted/server.js';
import { writerStore } from '../../hosted/writers.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';

const origin = 'https://canvas.example';
const amp = {
  AMP_OAUTH_CLIENT_ID: 'amp',
  AMP_OAUTH_CLIENT_SECRET: 'fixture',
  PMX_OWNER_ID: 'owner',
  APP_SESSION_SECRET: 'fixture-'.repeat(6),
};

test('Amp configuration needs no new settings; incomplete OIDC never falls back to Amp', () => {
  expect(ownerConfig(origin, amp)?.owner).toBe('owner');
  const standard = {
    ...amp,
    PMX_OIDC_CLIENT_ID: 'canvas',
    PMX_OIDC_CLIENT_SECRET: 'fixture',
    PMX_OIDC_ISSUER: 'https://issuer.example/team',
    PMX_OWNER_ID: 'oidc:https://issuer.example/team#owner',
  };
  expect(ownerConfig(origin, standard)?.clientId).toBe('canvas');
  for (const bad of [
    { PMX_OIDC_CLIENT_SECRET: '' },
    { PMX_OIDC_ISSUER: '' },
    { PMX_OWNER_ID: 'owner' },
    { PMX_OIDC_ISSUER: 'http://issuer.example/team' },
    { PMX_OIDC_USERINFO: 'yes' },
  ])
    expect(ownerConfig(origin, { ...standard, ...bad })).toBeNull();
});

test('a browser session issued by the original Amp preset survives an upgrade, but not an issuer switch', async () => {
  const config = ownerConfig(origin, amp)!;
  const cookie = await new EncryptJWT({ sub: config.owner })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience('__Host-pmx-session')
    .setIssuer(origin)
    .setExpirationTime('1h')
    .encrypt(createHash('sha256').update(config.sessionSecret).digest());
  const req = new Request(`${origin}/api/canvas/boards`, { headers: { cookie: `__Host-pmx-session=${cookie}` } });
  expect(await boxAuth(config, () => false)(req)).toBe(config.owner);
  const switched = await boxAuth(
    { ...config, oidc: { issuer: 'https://issuer.example', userinfo: false } },
    () => false,
  )(req);
  expect(switched instanceof Response && switched.status).toBe(401);
});

test('discovered OIDC login binds the owner, guest and sponsored writer to the verified issuer and subject', async () => {
  const rsa = await generateKeyPair('RS256'),
    ec = await generateKeyPair('ES256'),
    other = await generateKeyPair('ES256');
  const keys = [
    { ...(await exportJWK(rsa.publicKey)), kid: 'RS256' },
    { ...(await exportJWK(ec.publicKey)), kid: 'ES256' },
  ];
  const codes = new Map<string, URLSearchParams>();
  let fault = '',
    sub = 'owner',
    alg = 'RS256',
    userinfos = 0,
    exchanges = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url),
        realm = url.pathname.split('/')[1],
        iss = `${url.origin}/${realm}`;
      const route = url.pathname.slice(realm.length + 1);
      if (route === '/.well-known/openid-configuration')
        return Response.json({
          issuer: fault === 'discovery' ? url.origin : iss,
          authorization_response_iss_parameter_supported: realm === 'team',
          authorization_endpoint: `${iss}/login`,
          token_endpoint: `${iss}/exchange`,
          jwks_uri: `${iss}/keys`,
          userinfo_endpoint: `${iss}/profile`,
        });
      if (route === '/keys') return Response.json({ keys });
      if (route === '/profile') {
        userinfos++;
        if (req.headers.get('authorization') !== 'Bearer fixture-token') return new Response(null, { status: 401 });
        return Response.json({ sub: fault === 'userinfo' ? 'different' : sub, email: 'owner', email_verified: false });
      }
      if (route === '/login') {
        const params = url.searchParams;
        if (
          params.get('response_type') !== 'code' ||
          params.get('code_challenge_method') !== 'S256' ||
          params.get('scope') !== 'openid' ||
          params.has('resource') ||
          params.get('redirect_uri') !== `${origin}/auth/callback`
        )
          return new Response(null, { status: 400 });
        const code = crypto.randomUUID();
        codes.set(code, params);
        const next = new URL(`${origin}/auth/callback?code=${code}&state=${params.get('state')}`);
        if (realm === 'team' && fault !== 'missing issuer') next.searchParams.set('iss', iss);
        return Response.redirect(next.href);
      }
      if (route === '/exchange') {
        exchanges++;
        const form = await req.formData(),
          code = String(form.get('code')),
          params = codes.get(code);
        codes.delete(code);
        if (
          !params ||
          form.has('resource') ||
          form.get('redirect_uri') !== params.get('redirect_uri') ||
          form.get('grant_type') !== 'authorization_code' ||
          req.headers.get('authorization') !== `Basic ${btoa('canvas:fixture')}` ||
          params.get('code_challenge') !==
            new Bun.CryptoHasher('sha256').update(String(form.get('code_verifier'))).digest('base64url')
        )
          return new Response(null, { status: 400 });
        const token = new SignJWT({
          nonce: fault === 'nonce' ? 'different' : params.get('nonce'),
          azp: fault === 'additional audience' ? 'canvas' : fault === 'azp' ? 'other' : undefined,
          email: 'owner',
          email_verified: false,
        })
          .setSubject(sub)
          .setIssuer(fault === 'issuer' ? url.origin : iss)
          .setAudience(
            fault === 'audience' ? 'wrong' : fault === 'additional audience' ? ['canvas', 'other'] : 'canvas',
          )
          .setIssuedAt()
          .setExpirationTime(fault === 'expired' ? 1 : '5m')
          .setProtectedHeader({ alg, kid: alg });
        return Response.json({
          id_token: await token.sign(
            alg === 'RS256' ? rsa.privateKey : fault === 'signature' ? other.privateKey : ec.privateKey,
          ),
          access_token: fault === 'missing access token' ? undefined : 'fixture-token',
          token_type: 'Bearer',
        });
      }
      return new Response(null, { status: 404 });
    },
  });
  const directory = mkdtempSync(join(tmpdir(), 'pmx-oidc-')),
    grants = boardGrants(directory),
    writers = writerStore(directory);
  const issuer = `${provider.url.origin}/team`,
    prefix = `oidc:${issuer}#`;
  const config = {
    ...ownerConfig(origin, amp)!,
    clientId: 'canvas',
    owner: `${prefix}owner`,
    oidc: { issuer, userinfo: true },
  };
  let gate = boxGate(config, writers, grants);
  stopCanvasServer();
  const base = startBoxCanvasServer(directory, 0, (req, serve) => gate(req, serve))!;
  const request = (path: string, cookie = '') => fetch(base + path, { redirect: 'manual', headers: { cookie } });
  const client = new Client({ name: 'test', version: '1' });
  try {
    const board = canvasState.createBoard('Shared')!.id;
    async function login() {
      const signin = await request(`/auth/signin?board=${board}`);
      expect(signin.status).toBe(303);
      const redirect = await fetch(signin.headers.get('location')!, { redirect: 'manual' });
      const callback = new URL(redirect.headers.get('location')!);
      if (fault === 'state') callback.searchParams.set('state', 'different');
      if (fault === 'response issuer') callback.searchParams.set('iss', 'https://different.example');
      return request(callback.pathname + callback.search, signin.headers.getSetCookie()[0].split(';')[0]);
    }
    const session = (res: Response) =>
      res.headers
        .getSetCookie()
        .find((v) => v.startsWith('__Host-pmx-session='))
        ?.split(';')[0];
    fault = 'discovery';
    expect((await request('/auth/signin')).status).toBe(503);
    fault = '';
    const owner = session(await login());
    expect(owner).toBeDefined();
    expect(await (await request('/owner/access', owner)).text()).toContain(`${prefix}&lt;sub&gt;`);
    const manage = (body: unknown) =>
      fetch(`${base}/owner/access`, {
        method: 'POST',
        headers: { cookie: owner!, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    for (const id of ['guest', 'oidc:https://elsewhere.example#guest']) {
      expect((await manage({ action: 'grant', subject: id, scope: `board:${board}`, level: 'read' })).status).toBe(400);
      expect((await manage({ action: 'issue', name: 'foreign', sponsor: id })).status).toBe(400);
    }
    expect((await request('/api/canvas/boards', owner)).status).toBe(200);
    expect(userinfos).toBe(1);
    alg = 'ES256';
    const count = exchanges;
    fault = 'state';
    expect((await login()).status).toBe(400);
    for (fault of ['response issuer', 'missing issuer']) expect((await login()).status, fault).toBe(403);
    expect(exchanges).toBe(count);
    for (fault of ['issuer', 'audience', 'additional audience', 'azp', 'nonce', 'expired', 'signature', 'userinfo']) {
      const refused = await login();
      expect(refused.status, fault).toBe(403);
      expect(session(refused)).toBeUndefined();
    }
    fault = '';
    sub = 'guest';
    grants.set('guest', `board:${board}`, 'read');
    expect((await login()).status).toBe(403);
    expect(
      (await manage({ action: 'grant', subject: prefix + sub, scope: `board:${board}`, level: 'read' })).status,
    ).toBe(200);
    const guest = session(await login());
    expect(guest).toBeDefined();
    expect((await request(`/?board=${board}`, guest)).status).toBe(200);
    expect((await request('/api/canvas/boards', guest)).status).toBe(403);
    const token = writers.issue('research', prefix + sub);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${board}`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('canvas_get_layout');
    const secondIssuer = `${provider.url.origin}/another`;
    gate = boxGate(
      { ...config, owner: `oidc:${secondIssuer}#owner`, oidc: { issuer: secondIssuer, userinfo: false } },
      writers,
      grants,
    );
    expect((await request('/api/canvas/boards', owner)).status).toBe(401);
    expect((await login()).status).toBe(403);
    expect((await fetch(`${base}/mcp?board=${board}`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(
      401,
    );
    const lookups = userinfos;
    sub = 'owner';
    expect((await login()).status).toBe(303);
    fault = 'missing access token';
    expect((await login()).status).toBe(403);
    expect(userinfos).toBe(lookups);
    const logout = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { origin }, redirect: 'manual' });
    expect(logout.status).toBe(303);
    expect(logout.headers.getSetCookie().filter((v) => v.includes('Max-Age=0'))).toHaveLength(2);
  } finally {
    await client.close();
    stopCanvasServer();
    writers.close();
    grants.close();
    await provider.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
});
