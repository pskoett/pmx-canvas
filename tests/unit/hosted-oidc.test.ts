import { expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptJWT, generateKeyPair, exportJWK, SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { boxAuth } from '../../hosted/auth.js';
import { boardGrants } from '../../hosted/grants.js';
import { inviteNamespace, loginNamespaces, loginProvider, ownerConfig } from '../../hosted/oidc.js';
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

test('Amp UserInfo can fill a missing name without clearing a verified one', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'amp' };
  let named = false;
  let reply = () => Response.json({ sub: 'member' });
  const issuer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      if (url.pathname === '/oauth2/jwks') return Response.json({ keys: [jwk] });
      if (url.pathname === '/oauth2/userinfo') {
        if (req.method !== 'POST' || req.headers.get('authorization') !== 'Bearer fixture')
          return new Response(null, { status: 401 });
        return reply();
      }
      if (url.pathname !== '/oauth2/token' || (await req.formData()).get('resource') !== 'https://ampcode.com/api/v2')
        return new Response(null, { status: 400 });
      return Response.json({
        access_token: 'fixture',
        token_type: 'bearer',
        id_token: await new SignJWT({ nonce: 'nonce', ...(named && { name: 'Test User' }) })
          .setSubject('member')
          .setAudience(amp.AMP_OAUTH_CLIENT_ID)
          .setIssuer(url.origin)
          .setProtectedHeader({ alg: 'RS256', kid: 'amp' })
          .setExpirationTime('5m')
          .sign(privateKey),
      });
    },
  });
  try {
    const provider = loginProvider(ownerConfig(origin, amp)!, issuer.url.origin);
    const params = new URL(await provider.authorize('state', 'nonce', 'verifier')).searchParams;
    expect(params.get('scope')).toBe('openid profile');
    expect(params.get('resource')).toBe('https://ampcode.com/api/v2');
    const hasLabel = async () => !!(await provider.identify('code', 'nonce', 'verifier', null)).profile.label;
    expect(await hasLabel()).toBe(false);
    reply = () => Response.json({ sub: 'member', given_name: 'Test', family_name: 'User' });
    expect(await hasLabel()).toBe(true);
    reply = () => new Response(null, { status: 503 });
    expect(await hasLabel()).toBe(false);
    named = true;
    expect(await hasLabel()).toBe(true);
    reply = () => Response.json({ sub: 'different' });
    await expect(hasLabel()).rejects.toThrow('Userinfo subject mismatch');
    reply = () => Response.json({ sub: 'member', name: ' ' });
    expect(await hasLabel()).toBe(true);
  } finally {
    await issuer.stop(true);
  }
});

test('adding Amp to GitHub preserves sessions, invitations and MCP without linking matching accounts', async () => {
  const env = {
    PMX_GITHUB_CLIENT_ID: 'canvas',
    PMX_GITHUB_CLIENT_SECRET: 'fixture',
    PMX_OWNER_ID: 'github:42',
    APP_SESSION_SECRET: amp.APP_SESSION_SECRET,
  };
  for (const bad of ['42', 'github:owner', 'github:042', 'github:0', 'github:9007199254740993'])
    expect(ownerConfig(origin, { ...env, PMX_OWNER_ID: bad })).toBeNull();
  expect(ownerConfig(origin, { ...env, PMX_GITHUB_CLIENT_SECRET: '' })).toBeNull();
  expect(ownerConfig(origin, { ...amp, ...env })).toBeNull();
  expect(ownerConfig(origin, { ...env, PMX_OIDC_ISSUER: 'https://issuer.example' })).toBeNull();
  expect(ownerConfig(origin, { ...amp, PMX_OWNER_ID: env.PMX_OWNER_ID })).toBeNull();
  const config = ownerConfig(origin, env)!;
  const both = { ...amp, ...env, PMX_DUAL_LOGIN: 'true' };
  const dual = ownerConfig(origin, both)!;
  expect(dual.owner).toBe('github:42');
  expect(ownerConfig(origin, { ...both, PMX_OWNER_ID: 'owner' })?.owner).toBe('owner');
  for (const bad of [
    { AMP_OAUTH_CLIENT_ID: '' },
    { PMX_GITHUB_CLIENT_SECRET: '' },
    { PMX_OIDC_ISSUER: 'https://issuer.example' },
    { PMX_DUAL_LOGIN: 'yes' },
  ])
    expect(ownerConfig(origin, { ...both, ...bad })).toBeNull();
  const directory = mkdtempSync(join(tmpdir(), 'pmx-github-'));
  const grants = boardGrants(directory),
    writers = writerStore(directory);
  let gate = boxGate(config, writers, grants);
  stopCanvasServer();
  const base = startBoxCanvasServer(directory, 0, (req, serve) => gate(req, serve))!;
  const http = globalThis.fetch;
  const request = (path: string, cookie = '') => http(base + path, { redirect: 'manual', headers: { cookie } });
  let id: number | string = 42,
    scope = '',
    challenge = '',
    exchanges = 0;
  let callback = '/auth/callback';
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'amp' };
  let nonce = '',
    ampSub = '73';
  const issuer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req): Promise<Response> {
      if (new URL(req.url).pathname === '/oauth2/jwks') return Response.json({ keys: [jwk] });
      const form = await req.formData();
      if (form.get('client_id') !== amp.AMP_OAUTH_CLIENT_ID || form.get('redirect_uri') !== `${origin}/auth/callback`)
        return new Response(null, { status: 400 });
      return Response.json({
        id_token: await new SignJWT({ nonce, email: 'owner@example.org' })
          .setSubject(ampSub)
          .setAudience(amp.AMP_OAUTH_CLIENT_ID)
          .setIssuer(new URL(req.url).origin)
          .setProtectedHeader({ alg: 'RS256', kid: 'amp' })
          .setExpirationTime('5m')
          .sign(privateKey),
      });
    },
  });
  const simulate = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(base) || String(input).startsWith(issuer.url.origin)) return http(input, init);
    const req = new Request(input, init);
    if (req.url === 'https://github.com/login/oauth/access_token') {
      exchanges++;
      const form = await req.formData();
      if (
        req.method !== 'POST' ||
        req.headers.get('accept') !== 'application/json' ||
        form.get('client_id') !== config.clientId ||
        form.get('client_secret') !== config.clientSecret ||
        form.get('redirect_uri') !== origin + callback ||
        form.get('code') !== 'fixture-code' ||
        createHash('sha256')
          .update(String(form.get('code_verifier')))
          .digest('base64url') !== challenge
      )
        return new Response(null, { status: 400 });
      return Response.json({ access_token: 'fixture-token', scope });
    }
    if (req.url === 'https://api.github.com/user' && req.headers.get('authorization') === 'Bearer fixture-token')
      return Response.json({
        id,
        login: id === 42 ? 'owner' : 'river-lin',
        name: id === 73 ? 'River Lin' : 'owner@example.org',
        email: 'owner@example.org',
      });
    throw Error('Unexpected provider request');
  };
  const provider = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(simulate, { preconnect: http.preconnect }),
  );
  const client = new Client({ name: 'test', version: '1' });
  try {
    const board = canvasState.createBoard('Shared')!.id;
    async function login(path = `/auth/signin?board=${board}`, stale = false) {
      const signin = await request(path);
      const url = new URL(signin.headers.get('location')!);
      expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
      const params = url.searchParams;
      expect(params.has('scope')).toBe(false);
      expect(params.has('client_secret')).toBe(false);
      expect(params.get('redirect_uri')).toBe(origin + callback);
      expect(params.get('client_id')).toBe('canvas');
      expect(params.get('code_challenge_method')).toBe('S256');
      challenge = params.get('code_challenge')!;
      return request(
        `${callback}?code=fixture-code&state=${stale ? 'wrong' : params.get('state')}`,
        signin.headers.getSetCookie()[0].split(';')[0],
      );
    }
    const session = (r: Response) =>
      r.headers
        .getSetCookie()
        .find((v) => v.startsWith('__Host-pmx-session='))!
        .split(';')[0];
    expect((await login(undefined, true)).headers.get('location')).toBe('/auth/retry');
    expect(exchanges).toBe(0);
    scope = 'repo';
    expect((await login()).status).toBe(403);
    scope = '';
    id = '42';
    expect((await login()).status).toBe(403);
    id = 42;
    const owner = session(await login());
    expect(grants.profile('github:42').label).toBe('@owner');
    expect((await request('/owner/access?format=json', owner)).status).toBe(200);
    expect((await request('/mcp', owner)).status).toBe(401);
    const manage = (body: unknown) =>
      http(`${base}/owner/access`, {
        method: 'POST',
        headers: { cookie: owner, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    id = 73;
    expect((await login()).status).toBe(403);
    expect((await manage({ action: 'grant', subject: '73', scope: `board:${board}`, level: 'read' })).status).toBe(400);
    const invite = new URL(
      (
        await (
          await manage({ action: 'invite', scope: `board:${board}`, level: 'read', days: '7', agents: 'yes' })
        ).json()
      ).url,
    );
    const guest = session(await login(invite.pathname + invite.search));
    expect((await login(invite.pathname + invite.search)).headers.get('location')).toBe(`/?board=${board}`);
    expect((await request(`/?board=${board}`, guest)).status).toBe(200);
    expect((await request('/api/canvas/boards', guest)).status).toBe(403);
    expect(grants.permission('github:73', board)).toBe('read');
    const token = writers.issue('reader', 'github:73', grants.policy('github:73').version);
    const headers = { authorization: `Bearer ${token}` };
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${board}`), { requestInit: { headers } }),
    );
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain('canvas_get_layout');
    expect(tools).toContain('canvas_edit_board');
    const refused = await client.callTool({
      name: 'canvas_edit_board',
      arguments: { operation: 'node.add', requestId: crypto.randomUUID(), args: { type: 'markdown', content: 'No' } },
    });
    expect(refused).toMatchObject({
      isError: true,
      content: [{ text: 'You can only view this board. Ask its owner for edit access.' }],
    });
    const legacy = grants.invite(JSON.stringify(['GitHub', config.clientId]), `board:${board}`, 'comment', 7);
    gate = boxGate(dual, writers, grants, issuer.url.origin);
    callback = '/auth/callback/github';
    expect((await request('/owner/access?format=json', owner)).status).toBe(200);
    expect((await request(`/?board=${board}`, guest)).status).toBe(200);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('canvas_get_layout');
    const deep = `/auth/signin?board=${board}&card=one%26two`;
    const chooser = await request(deep);
    const html = await chooser.text();
    expect(html).toContain('Sign in with Amp');
    expect(html).toContain('Sign in with GitHub');
    expect(chooser.headers.get('content-security-policy')).toMatch(/form-action 'self'$/);
    expect(chooser.headers.get('referrer-policy')).toBe('no-referrer');
    const resume = new URLSearchParams({
      invite: legacy.code,
      approval: 'a'.repeat(32),
      settings: 'access',
      oauth: 'state=one%26two&client_id=<test>"',
    });
    const review = await (await request(`/auth/signin?${resume}&other=ignored`)).text();
    for (const provider of ['amp', 'github']) {
      expect(html).toContain(`<a href="/auth/signin?board=${board}&amp;card=one%26two&amp;provider=${provider}"`);
      const link = review.match(new RegExp(`<a href="([^"]+provider=${provider})"`))![1];
      const params = new URL(link.replaceAll('&amp;', '&'), origin).searchParams;
      expect(Object.fromEntries(params)).toEqual({ ...Object.fromEntries(resume), provider });
    }
    expect((await request(`${deep}&provider=other`)).status).toBe(400);
    const ampLogin = async (path: string) => {
      const start = await request(path + '&provider=amp');
      const params = new URL(start.headers.get('location')!).searchParams;
      nonce = params.get('nonce')!;
      const cookie = start.headers.getSetCookie()[0].split(';')[0];
      const query = `?code=fixture&state=${params.get('state')}`;
      const before = exchanges;
      expect((await request(callback + query, cookie)).headers.get('location')).toBe('/auth/retry');
      expect(exchanges).toBe(before);
      return request('/auth/callback' + query, cookie);
    };
    expect((await ampLogin(deep)).status).toBe(403);
    const wrongProvider = await ampLogin(`/auth/signin?invite=${legacy.code}`);
    expect(wrongProvider.status).toBe(403);
    expect(await wrongProvider.text()).toContain(`name="invite" value="${legacy.code}"`);
    expect((await login(`/auth/signin?invite=${legacy.code}&provider=github`)).status).toBe(303);
    const makeInvite = async () =>
      new URL(
        (await (await manage({ action: 'invite', scope: `board:${board}`, level: 'read', days: '7' })).json()).url,
      ).search;
    const shared = '/auth/signin' + (await makeInvite());
    expect((await ampLogin(shared)).headers.get('location')).toBe(`/access?board=${board}`);
    expect((await login(shared + '&provider=github')).status).toBe(403);
    expect(grants.permission('73', board)).toBe('read');
    expect(grants.permission('github:73', board)).toBe('comment');
    expect(grants.profile('73').label).toMatch(/^Member [a-f0-9]{6}$/);
    expect(grants.profile('github:73').label).toBe('@river-lin · River Lin');
    for (const result of [await ampLogin(deep), await login(deep + '&provider=github')]) {
      expect(result.headers.get('location')).toBe(`/?board=${board}&card=one%26two`);
      expect((await request(`/?board=${board}`, session(result))).status).toBe(200);
    }
    // A used link takes only its own guest back, and only while they still have access.
    ampSub = '81';
    const joined = canvasState.createBoard('Plans')!.id;
    const issue = async (scope: string) =>
      '/auth/signin' +
      new URL((await (await manage({ action: 'invite', scope, level: 'read', days: '7' })).json()).url).search;
    const link = await issue(`board:${joined}`);
    const member = session(await ampLogin(link));
    const refusal = async (response: Response, path: string) => {
      expect(response.status).toBe(403);
      expect(response.headers.getSetCookie().some((v) => v.startsWith('__Host-pmx-session='))).toBe(false);
      return (await response.text()).replaceAll(new URLSearchParams(path.split('?')[1]).get('invite')!, 'CODE');
    };
    const unknown = `/auth/signin?invite=${'x'.repeat(43)}`;
    const generic = await refusal(await ampLogin(unknown), unknown);
    expect(generic).toContain('If you already joined with this link, choose the account you used then.');
    const returns = async (location: string, path = link) => {
      expect((await request(path, member)).headers.get('location')).toBe(location);
      expect((await ampLogin(path)).headers.get('location')).toBe(location);
    };
    const refuses = async (path = link) => {
      expect(await (await request(path, member)).text()).toContain('Sign in with Amp');
      expect(await refusal(await ampLogin(path), path)).toBe(generic);
    };
    await returns(`/?board=${joined}`);
    expect((await request(`/?board=${joined}`, member)).status).toBe(200);
    const later = spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 86400000);
    try {
      expect(grants.reopen(link.split('=')[1]!, '81', () => true)).toBe(`board:${joined}`);
    } finally {
      later.mockRestore();
    }
    // The same number on GitHub is another account, and so is any other Amp user.
    id = 81;
    expect(await refusal(await login(link + '&provider=github'), link)).toBe(generic);
    expect(grants.permission('github:81', joined)).toBeNull();
    ampSub = '82';
    expect(await refusal(await ampLogin(link), link)).toBe(generic);
    expect(grants.permission('82', joined)).toBeNull();
    ampSub = '81';
    const everywhere = await issue('canvas');
    expect((await ampLogin(everywhere)).headers.get('location')).toBe('/access');
    await returns('/access', everywhere);
    // Covering access still opens the board, but a board role does not stand in for all boards.
    grants.revoke('81', `board:${joined}`);
    await returns(`/?board=${joined}`);
    grants.set('81', `board:${joined}`, 'read');
    grants.revoke('81', 'canvas');
    await refuses(everywhere);
    await returns(`/?board=${joined}`);
    grants.revoke('81', `board:${joined}`);
    await refuses();
    expect(grants.permission('81', joined)).toBeNull();
    for (const days of [-1, 7]) {
      const unused = grants.invite(inviteNamespace(loginNamespaces(dual)), `board:${joined}`, 'read', days);
      if (days > 0) expect(grants.revokeInvite(unused.id)).toBe(1);
      await refuses(`/auth/signin?invite=${unused.code}`);
    }
    expect(grants.permission('81', joined)).toBeNull();
    ampSub = 'github:42';
    expect((await ampLogin(deep)).status).toBe(403);
    id = 99;
    expect((await login('/auth/signin' + (await makeInvite()) + '&provider=github')).headers.get('location')).toBe(
      `/access?board=${board}`,
    );
    expect(grants.permission('github:99', board)).toBe('read');
    gate = boxGate(ownerConfig(origin, amp)!, writers, grants);
    expect((await request('/api/canvas/boards', owner)).status).toBe(401);
    expect((await http(`${base}/mcp?board=${board}`, { headers })).status).toBe(401);
  } finally {
    provider.mockRestore();
    await issuer.stop(true);
    await client.close();
    stopCanvasServer();
    writers.close();
    grants.close();
    rmSync(directory, { recursive: true, force: true });
  }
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
        return Response.json({
          sub: fault === 'userinfo' ? 'different' : sub,
          name: 'private@example.org',
          preferred_username: fault === 'no name' ? undefined : fault === 'renamed' ? 'River Lin' : 'River',
          picture: 'javascript:invalid',
          email: 'owner',
          email_verified: false,
        });
      }
      if (route === '/login') {
        const params = url.searchParams;
        if (
          params.get('response_type') !== 'code' ||
          params.get('code_challenge_method') !== 'S256' ||
          params.get('scope') !== 'openid profile' ||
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
    async function login(path = `/auth/signin?board=${board}`) {
      const signin = await request(path);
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
    expect(grants.profile(config.owner)).toEqual({ label: 'River', picture: null });
    const ownerPage = await (await request('/owner/access?format=json', owner)).text();
    expect(JSON.parse(ownerPage).owner).toBe(true);
    const start = ownerPage.match(/\/agent\/connect\/[\w-]{32}/)![0];
    const jsonPost = (path: string, payload: unknown) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const hand = await (await jsonPost(start, { name: 'expiry-check' })).json();
    const approval = new URL(hand.verification_uri);
    const confirm = await (await request(approval.pathname + approval.search, owner)).text();
    const version = confirm.match(/name="version" value="(\w+)"/)![1]!;
    expect(
      (
        await fetch(base + approval.pathname + approval.search, {
          method: 'POST',
          headers: { cookie: owner!, origin },
          body: new URLSearchParams({ version, decision: 'approve' }),
          redirect: 'manual',
        })
      ).status,
    ).toBe(303);
    expect(writers.list()).toHaveLength(0);
    const future = Date.now() + 601000,
      clock = spyOn(Date, 'now').mockReturnValue(future);
    try {
      expect((await jsonPost('/agent/token', { device_code: hand.device_code })).status).toBe(403);
    } finally {
      clock.mockRestore();
    }
    expect(writers.list()).toHaveLength(0);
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
    // A later sign-in without a name keeps the verified one; a new name still replaces it.
    for (const [next, label] of [
      ['no name', 'River'],
      ['renamed', 'River Lin'],
    ] as const) {
      fault = next;
      expect(session(await login())).toBeDefined();
      expect(grants.profile(config.owner).label).toBe(label);
    }
    fault = '';
    alg = 'ES256';
    const count = exchanges;
    fault = 'state';
    const stale = await login();
    expect(stale.status).toBe(303);
    expect(stale.headers.get('location')).toBe('/auth/retry');
    expect(stale.headers.getSetCookie()).toEqual([]);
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
    const invite = new URL(
      (await (await manage({ action: 'invite', scope: `board:${board}`, level: 'read', days: '7' })).json()).url,
    );
    const expired = grants.invite(JSON.stringify([issuer, config.clientId]), `board:${board}`, 'edit', -1);
    expect((await login(`/auth/signin?invite=${expired.code}`)).status).toBe(403);
    const guest = session(await login(invite.pathname + invite.search));
    expect((await login(invite.pathname + invite.search)).headers.get('location')).toBe(`/?board=${board}`);
    expect(guest).toBeDefined();
    expect((await request(`/?board=${board}`, guest)).status).toBe(200);
    expect((await request('/api/canvas/boards', guest)).status).toBe(403);
    const asGuest = (body: unknown) =>
      fetch(`${base}/access`, {
        method: 'POST',
        headers: { cookie: guest!, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const person = prefix + sub;
    const ask = { action: 'request', board, level: 'edit', agents: 'yes' };
    writers.issue('owner-only', config.owner);
    const otherAgent = writers.list().find((w) => w.name === 'owner-only')!;
    expect(await (await request('/access?format=json', guest)).text()).not.toContain(otherAgent.name);
    expect((await asGuest({ action: 'revokeToken', name: otherAgent.name, version: otherAgent.version })).status).toBe(
      403,
    );
    expect((await (await request('/access?format=json', guest)).json()).line).toBeNull();
    const issue = { action: 'issueToken', name: 'manual', sponsor: person, version: grants.policy(person).version };
    expect((await asGuest(issue)).status).toBe(403);
    expect((await manage(issue)).status).toBe(409);
    expect((await asGuest({ ...ask, board: canvasState.createBoard('Private')!.id })).status).toBe(403);
    expect((await asGuest(ask)).status).toBe(200);
    expect((await asGuest(ask)).status).toBe(409);
    const requested = () => grants.requests(person)[0]!;
    expect(requested().status).toBe('pending');
    expect((await asGuest({ action: 'approveRequest', id: requested().id, level: 'edit', agents: 'yes' })).status).toBe(
      403,
    );
    expect((await manage({ action: 'denyRequest', id: requested().id })).status).toBe(200);
    expect(requested().status).toBe('denied');
    expect((await asGuest(ask)).status).toBe(200);
    expect(
      (await manage({ action: 'approveRequest', id: requested().id, level: 'comment', agents: 'yes' })).status,
    ).toBe(200);
    expect(requested()).toMatchObject({ status: 'approved', level: 'comment' });
    expect(grants.permission(person, board)).toBe('comment');
    expect((await manage(issue)).status).toBe(409);
    expect((await manage({ ...issue, version: grants.policy(person).version })).status).toBe(201);
    expect((await (await request('/access?format=json', guest)).json()).line).toContain('/agent/connect/');
    const token = writers.issue('research', person, grants.policy(person).version);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp?board=${board}`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('canvas_get_layout');
    expect((await asGuest({ action: 'request', board, level: 'edit' })).status).toBe(200);
    const v = grants.policy(person).version;
    expect((await manage({ action: 'toggleAgents', subject: person, version: v })).status).toBe(200);
    expect((await manage({ action: 'toggleAgents', subject: person, version: v, agents: 'yes' })).status).toBe(409);
    expect((await manage({ action: 'approveRequest', id: requested().id, level: 'edit' })).status).toBe(409);
    expect(requested().status).toBe('superseded');
    expect((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect(
      (await manage({ action: 'toggleAgents', subject: person, version: grants.policy(person).version, agents: 'yes' }))
        .status,
    ).toBe(200);
    expect((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    const secondIssuer = `${provider.url.origin}/another`;
    gate = boxGate({ ...config, owner: person }, writers, grants);
    expect((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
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
