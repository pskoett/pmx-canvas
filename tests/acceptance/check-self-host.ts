// Run against an installed package: bun tests/acceptance/check-self-host.ts /path/to/node_modules/.bin/pmx-canvas
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const cli = resolve(process.argv[2] ?? 'src/cli/index.ts');
const root = mkdtempSync(join(tmpdir(), 'pmx-host-drill-'));
const pem = Bun.spawnSync([
  'openssl',
  'req',
  '-x509',
  '-newkey',
  'rsa:2048',
  '-nodes',
  '-days',
  '1',
  '-subj',
  '/CN=localhost',
  '-addext',
  'subjectAltName=IP:127.0.0.1',
  '-keyout',
  '-',
  '-out',
  '-',
]);
assert.equal(pem.exitCode, 0, 'OpenSSL with -addext required');
const cert = pem.stdout.toString().match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)![0];
const key = pem.stdout.toString().match(/-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/)![0];
writeFileSync(join(root, 'ca.pem'), cert);
const signing = await generateKeyPair('ES256');
let nonce = '',
  challenge = '';
const provider = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  tls: { cert, key },
  async fetch(req) {
    const { origin, pathname, searchParams } = new URL(req.url);
    if (pathname.endsWith('/openid-configuration'))
      return Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/login`,
        token_endpoint: `${origin}/exchange`,
        jwks_uri: `${origin}/keys`,
      });
    if (pathname === '/keys')
      return Response.json({ keys: [{ ...(await exportJWK(signing.publicKey)), kid: 'fixture' }] });
    if (pathname === '/login') {
      nonce = searchParams.get('nonce')!;
      challenge = searchParams.get('code_challenge')!;
      return Response.redirect(`${searchParams.get('redirect_uri')}?code=fixture&state=${searchParams.get('state')}`);
    }
    const form = await req.formData();
    assert.equal(form.get('code'), 'fixture');
    assert.equal(
      new Bun.CryptoHasher('sha256').update(String(form.get('code_verifier'))).digest('base64url'),
      challenge,
    );
    return Response.json({
      access_token: 'fixture',
      token_type: 'Bearer',
      id_token: await new SignJWT({ nonce })
        .setProtectedHeader({ alg: 'ES256', kid: 'fixture' })
        .setIssuedAt()
        .setExpirationTime('5m')
        .setAudience('canvas')
        .setIssuer(origin)
        .setSubject('owner')
        .sign(signing.privateKey),
    });
  },
});
const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
const port = probe.port;
probe.stop();
const base = `http://127.0.0.1:${port}`,
  origin = 'https://canvas.example';
const env = {
  PATH: process.env.PATH,
  HOME: root,
  NODE_EXTRA_CA_CERTS: join(root, 'ca.pem'),
  PMX_OIDC_ISSUER: provider.url.origin,
  PMX_OIDC_CLIENT_ID: 'canvas',
  PMX_OIDC_CLIENT_SECRET: randomBytes(32).toString('hex'),
  PMX_OWNER_ID: `oidc:${provider.url.origin}#owner`,
  APP_SESSION_SECRET: randomBytes(32).toString('hex'),
};
let server: ReturnType<typeof Bun.spawn> | undefined;
let headers: Record<string, string> = { origin };
const request = (path: string, init: RequestInit = {}) =>
  fetch(base + path, { ...init, redirect: 'manual', headers: { ...headers, ...init.headers } });
const post = (path: string, body: unknown) =>
  request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify(body),
  });
async function start(directory: string) {
  server = Bun.spawn(
    [
      process.execPath,
      cli,
      'serve',
      '--data-dir',
      join(root, directory),
      '--public-url',
      origin,
      '--port',
      String(port),
    ],
    { cwd: root, env, stderr: 'inherit' },
  );
  for (let n = 0; n < 200; n++) {
    if (
      await fetch(base + '/health')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    assert.equal(server.exitCode, null, 'listener exited during startup');
    await Bun.sleep(50);
  }
  assert.deepEqual(await (await request('/health')).json(), { ok: true, configured: true });
  headers = { origin };
  const signin = await request('/auth/signin');
  assert.equal(signin.status, 303);
  const consent = await fetch(signin.headers.get('location')!, { tls: { ca: cert }, redirect: 'manual' });
  const callback = new URL(consent.headers.get('location')!);
  assert.equal(callback.origin, origin);
  const auth = await request(callback.pathname + callback.search, {
    headers: { cookie: signin.headers.getSetCookie()[0].split(';')[0] },
  });
  assert.equal(auth.status, 303);
  headers.cookie = auth.headers
    .getSetCookie()
    .find((x) => x.startsWith('__Host-pmx-session='))!
    .split(';')[0];
  const poll = await (await request('/api/workbench/poll')).json();
  headers['x-pmx-workbench-token'] = poll.events[0].payload.workbenchToken;
  headers['x-pmx-workbench'] = '1';
  assert.equal((await request('/canvas/index.js')).status, 200);
}
const run = (...args: string[]) => {
  const result = Bun.spawnSync([process.execPath, cli, ...args], { env, cwd: root });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return JSON.parse(result.stdout.toString());
};
try {
  await start('live');
  const board = (await (await post('/api/canvas/boards', { name: 'Recovery drill' })).json()).board.id;
  headers['x-pmx-board'] = board;
  const bytes = new Uint8Array([0, 255, 64, 128, 32, 10]);
  const uploaded = await request(`/api/canvas/attachments?boardId=${board}&name=original.bin`, {
    method: 'POST',
    body: bytes,
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  assert.equal(uploaded.status, 201);
  const { attachment, nodeId, import: job } = await uploaded.json();
  assert.ok(
    (
      await post(`/api/canvas/imports/${job.id}/request`, {
        consent: true,
        requestId: crypto.randomUUID(),
        expectedStatus: 'attached',
      })
    ).ok,
  );
  const access = async () => (await request('/owner/access?format=json')).json();
  const guest = `oidc:${provider.url.origin}#guest`;
  assert.equal(
    (await post('/owner/access', { action: 'grant', subject: guest, scope: `board:${board}`, level: 'read' })).status,
    200,
  );
  assert.equal((await access()).grants.length, 1);
  const issue = async () =>
    (
      await (
        await post('/owner/access', {
          action: 'issueToken',
          name: 'drill',
          sponsor: env.PMX_OWNER_ID,
          version: (await access()).people[0].generation,
        })
      ).json()
    ).token as string;
  const token = await issue();
  assert.ok(token);
  assert.ok((await post('/api/canvas/ax/steer', { target: 'drill', message: 'previous deployment' })).ok);
  const mcp = (credential = token, tool?: string, args?: Record<string, unknown>) =>
    fetch(base + '/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: tool ? 'tools/call' : 'initialize',
        params: tool
          ? { name: tool, arguments: args }
          : { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'drill', version: '1' } },
      }),
    });
  assert.equal((await mcp()).status, 200);
  async function checkPending(credential: string, pending: boolean) {
    const queued = (await (await mcp(credential, 'canvas_steering', { action: 'claim' })).json()).result.content[0]
      .text;
    assert.equal(JSON.parse(queued).length, pending ? 1 : 0);
    const read = (await (await mcp(credential, 'canvas_read_attachment', { boardId: board, id: nodeId })).json())
      .result;
    assert.equal(!!read.isError, !pending);
  }
  await checkPending(token, true);
  const { bundle, sha256 } = run('backup', '--data-dir', join(root, 'live'), '--to', join(root, 'backups'));
  assert.deepEqual(readdirSync(bundle).sort(), ['canvas.db', 'manifest.json']);
  assert.equal(
    (await post('/owner/access', { action: 'revokeToken', name: 'drill', version: (await access()).tokens[0].version }))
      .status,
    200,
  );
  assert.equal((await mcp()).status, 401);
  server!.kill('SIGTERM');
  assert.equal(await server!.exited, 0);
  run('restore', bundle, '--data-dir', join(root, 'recovered'));
  const db = new Database(join(root, 'recovered', '.pmx-canvas', 'canvas.db'), { readonly: true });
  try {
    assert.deepEqual(db.query('PRAGMA integrity_check').values(), [['ok']]);
  } finally {
    db.close(true);
  }
  env.APP_SESSION_SECRET = randomBytes(32).toString('hex');
  await start('recovered');
  headers['x-pmx-board'] = board;
  assert.ok((await (await request('/api/canvas/state')).json()).nodes.some((n: { id: string }) => n.id === nodeId));
  assert.deepEqual(
    new Uint8Array(await (await request(`/api/canvas/attachments/${attachment.id}/bytes`)).arrayBuffer()),
    bytes,
  );
  assert.equal((await mcp()).status, 401);
  assert.deepEqual((await access()).tokens, []);
  assert.deepEqual((await access()).grants, []);
  await checkPending(await issue(), false);
  server!.kill('SIGINT');
  assert.equal(await server!.exited, 0);
  console.log(
    `PASS: healthy packed listener, HTTPS OIDC/PKCE sign-in, upload card and original bytes restored, integrity_check ok, MCP 200 → 401 → 401, SIGTERM/SIGINT exit 0. Snapshot SHA-256 ${sha256}`,
  );
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await server.exited;
  }
  provider.stop(true);
  rmSync(root, { recursive: true, force: true });
}
