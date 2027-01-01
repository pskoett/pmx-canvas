// Run via scripts/audit-box.sh. Only the upstream human identity provider is a fixture.
import { chromium, devices, expect, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EncryptJWT, exportJWK, generateKeyPair, jwtDecrypt, SignJWT } from 'jose';
import { Database } from 'bun:sqlite';
import { checkCursorLabels, checkCursorZoom, cursorCards } from './cursor-labels';
import { measureDrawing } from './drawing-motion';
import { appDocument, checkCardTabs, checkViewerBoard, seedViewerBoard } from './packaged-card-viewers';

const [work, output] = process.argv.slice(2) as [string, string];
const out = resolve(output);
mkdirSync(out, { recursive: true });
const tls = { cert: Bun.file(`${work}/cert`), key: Bun.file(`${work}/key`) };
const { publicKey, privateKey } = await generateKeyPair('RS256');
const key = { ...(await exportJWK(publicKey)), kid: 'fixture', alg: 'RS256' };
const codes = new Map<string, { nonce: string; sub: string }>();
let exchanges = 0;
const idp = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  tls,
  async fetch(req) {
    const u = new URL(req.url),
      origin = u.origin;
    if (u.pathname === '/field-guide')
      return new Response('<h1>Field guide</h1><p>Record the buoy reading at noon.</p>', {
        headers: { 'Content-Type': 'text/html' },
      });
    if (u.pathname === '/.well-known/openid-configuration')
      return Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        jwks_uri: `${origin}/keys`,
      });
    if (u.pathname === '/keys') return Response.json({ keys: [key] });
    if (u.pathname === '/authorize') {
      const code = crypto.randomUUID(),
        sub = new Bun.CookieMap(req.headers.get('cookie') ?? '').get('fixture-subject');
      if (!sub) return new Response('Choose a fixture identity', { status: 403 });
      codes.set(code, { sub, nonce: u.searchParams.get('nonce')! });
      const callback = new URL('/auth/callback', front.url);
      callback.search = new URLSearchParams({ code, state: u.searchParams.get('state')! }).toString();
      return Response.redirect(callback);
    }
    if (u.pathname === '/token') {
      exchanges++;
      const code = String((await req.formData()).get('code')),
        tx = codes.get(code);
      codes.delete(code);
      if (!tx) return new Response(null, { status: 403 });
      return Response.json({
        access_token: 'identity-fixture',
        token_type: 'Bearer',
        id_token: await new SignJWT({ nonce: tx.nonce, name: `Audit ${tx.sub}` })
          .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
          .setIssuer(origin)
          .setSubject(tx.sub)
          .setAudience('audit')
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey),
      });
    }
    return new Response(null, { status: 404 });
  },
});
const reservation = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
const base = `http://127.0.0.1:${reservation.port}`;
const front = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  tls,
  idleTimeout: 0,
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/fixture-client-callback') return new Response('Client connected.');
    const response = await fetch(base + u.pathname + u.search, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      redirect: 'manual',
      decompress: false,
      signal: req.signal,
    });
    // Check the exact hosted callback without sending a fixture code to a vendor.
    const location = response.headers.get('location');
    if (
      location &&
      [
        'github-app://oauth/callback?',
        'https://ampcode.com/auth/mcp/callback?',
        'https://vscode.dev/redirect?',
        'https://claude.ai/api/mcp/auth_callback?',
        'https://chatgpt.com/connector_platform_oauth_redirect?',
      ].some((s) => location.startsWith(s))
    )
      return Response.redirect(new URL('/fixture-client-callback' + new URL(location).search, u.origin));
    return response;
  },
});
const origin = front.url.origin,
  subject = `oidc:${idp.url.origin}#`;
const env = {
  PATH: process.env.PATH,
  PORT: String(reservation.port),
  HOME: work,
  NODE_EXTRA_CA_CERTS: `${work}/cert`,
  SSL_CERT_FILE: `${work}/cert`,
  AMP_DEPLOYMENT_DATA_DIRECTORY: `${work}/data`,
  AMP_DEPLOYMENT_URL: origin,
  PMX_OIDC_ISSUER: idp.url.origin,
  PMX_OIDC_CLIENT_ID: 'audit',
  PMX_OIDC_CLIENT_SECRET: 'fixture',
  PMX_OWNER_ID: `${subject}Owner`,
  APP_SESSION_SECRET: randomBytes(32).toString('hex'),
};
reservation.stop();
const spawn = (bin: string, entry: string) =>
  Bun.spawn([`${work}/pkg/box-runtime/${bin}`, `box-runtime/server/${entry}`], {
    cwd: `${work}/pkg`,
    env,
    stdout: 'ignore',
    stderr: 'inherit',
  });
const viewerBoard = seedViewerBoard(`${work}/data`, new URL('/field-guide', idp.url).href);
const web = spawn('bun', 'index.js'),
  issuer = spawn('node', 'issuer.mjs');
const browser = await chromium.launch({ headless: false, executablePath: process.env.CHROME_BIN });
const callback = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('Client connected.') });
const redirect = new URL('/oauth/callback', callback.url).href;
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
/** End the person's one session of an agent from its details, after the preview. */
async function endSession(page: Page) {
  const row = page.locator('.session-panel-body > article.task-row').filter({ hasText: 'Started by you' });
  const toggle = row.getByRole('button', { name: 'Details and End' });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await row.getByRole('button', { name: /^(End|Cancel): / }).click();
  await row.getByRole('button', { name: /^(End 1 session( and cancel \d+ messages?)?|Cancel 1 task)$/ }).click();
}
// Copy buttons write asynchronously, so a read straight after the click can return the previous text.
const clipboard = (p: Page) => expect.poll(() => p.evaluate(() => navigator.clipboard.readText()));
async function open(who: string, phone = false) {
  const ctx = await browser.newContext({
    ...(phone ? devices['iPhone 13'] : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    ignoreHTTPSErrors: true,
  });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await ctx.addCookies([{ url: idp.url.origin, name: 'fixture-subject', value: who }]);
  await ctx.route(/^https?:/, (route) =>
    [origin, idp.url.origin, new URL(redirect).origin].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  const p = await ctx.newPage();
  p.setDefaultTimeout(7000);
  return p;
}
async function connect(p: Page, clientId = 'amp-cli', callbackOverride?: string) {
  const verifier = randomBytes(32).toString('base64url'),
    callbackUrl =
      callbackOverride ??
      (clientId === 'https://claude.ai/oauth/mcp-oauth-client-metadata'
        ? 'https://claude.ai/api/mcp/auth_callback'
        : clientId === 'https://chatgpt.com/oauth/client.json'
          ? 'https://chatgpt.com/connector_platform_oauth_redirect'
          : clientId === 'claude-code' || clientId === 'https://claude.ai/oauth/claude-code-client-metadata'
            ? new URL('/callback', redirect).href
            : clientId.startsWith('https:')
              ? new URL('/', redirect).href
              : redirect),
    resource = `${origin}/mcp`;
  const tab = await p.context().newPage();
  const destination = callbackUrl.startsWith('http:') ? callbackUrl : `${origin}/fixture-client-callback`;
  await tab.goto(
    origin +
      '/oauth/authorize?' +
      new URLSearchParams({
        client_id: clientId,
        redirect_uri: callbackUrl,
        resource,
        scope: 'canvas:session',
        response_type: 'code',
        state: 'audit',
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }),
  );
  if (clientId === 'https://chatgpt.com/oauth/client.json') await expect(button(tab, 'Allow access')).toBeVisible();
  for (let i = 0; i < 3 && !tab.url().startsWith(`${destination}?`); i++) {
    const btn = tab.getByRole('button', { name: /^Review access$|^Allow access$/ });
    const previous = tab.url();
    await Promise.all([tab.waitForURL((u) => u.href !== previous, { waitUntil: 'domcontentloaded' }), btn.click()]);
  }
  const code = new URL(tab.url()).searchParams.get('code') ?? '';
  if (clientId === 'https://chatgpt.com/oauth/client.json') {
    const challenge = await p.request.post(resource);
    expect(challenge.status()).toBe(401);
    const discovery = /resource_metadata="([^"]+)"/.exec(challenge.headers()['www-authenticate']!)![1]!;
    expect(await (await p.request.get(discovery)).json()).toMatchObject({
      resource,
      authorization_servers: [origin],
      scopes_supported: ['canvas:session'],
    });
    expect(new URL(tab.url()).searchParams.get('iss')).toBe(origin);
    const metadata = await (await p.request.get(`${origin}/.well-known/oauth-authorization-server`)).json();
    expect(metadata).toMatchObject({
      issuer: origin,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      token_endpoint_auth_methods_supported: expect.arrayContaining(['none']),
      code_challenge_methods_supported: ['S256'],
      scopes_supported: expect.arrayContaining(['canvas:session']),
    });
  }
  expect(code.length).toBeGreaterThan(0);
  await tab.close();
  const res = await p.request.post(`${origin}/oauth/token`, {
    form: {
      client_id: clientId,
      redirect_uri: callbackUrl,
      resource,
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
    },
  });
  expect(res.status()).toBe(200);
  const token = (await res.json()).access_token;
  if (clientId === 'https://chatgpt.com/oauth/client.json') {
    const clientInfo = { name: 'connector-audit', version: '1' };
    for (const version of ['2025-11-25', '2026-07-28']) {
      const modern = version === '2026-07-28';
      const envelope = {
        'io.modelcontextprotocol/protocolVersion': version,
        'io.modelcontextprotocol/clientInfo': clientInfo,
        'io.modelcontextprotocol/clientCapabilities': {},
      };
      const rpc = async (method: string, params: object) => {
        const response = await p.request.post(resource, {
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': version,
            ...(modern && { 'mcp-method': method }),
          },
          data: { jsonrpc: '2.0', id: 1, method, params: modern ? { ...params, _meta: envelope } : params },
        });
        const body = await response.json();
        expect(body.error).toBeUndefined();
        expect(response.status()).toBe(200);
        return body.result;
      };
      const discovered = await rpc(
        modern ? 'server/discover' : 'initialize',
        modern ? {} : { protocolVersion: version, clientInfo, capabilities: {} },
      );
      const info = modern ? discovered._meta['io.modelcontextprotocol/serverInfo'] : discovered.serverInfo;
      expect(info).toMatchObject({ title: 'PMX Canvas', websiteUrl: origin });
      const image = await p.request.get(info.icons[1].src, { headers: { cookie: '' } });
      expect(image.headers()['content-type']).toBe('image/png');
      expect(info.icons[0].src).toBe(`data:image/png;base64,${(await image.body()).toString('base64')}`);
      const { tools } = await rpc('tools/list', {});
      expect(tools).toContainEqual(expect.objectContaining({ name: 'canvas_list_boards' }));
      // Check the actual advertised schemas in a non-JavaScript regex engine, as remote clients do.
      const patterns = Bun.spawnSync(
        [
          'python3',
          '-c',
          'import json,re,sys; json.load(sys.stdin, object_hook=lambda d: re.compile(d["pattern"]) if isinstance(d.get("pattern"), str) else d)',
        ],
        { stdin: Buffer.from(JSON.stringify(tools)) },
      );
      expect(patterns.stderr.toString()).toBe('');
      expect(patterns.exitCode).toBe(0);
      console.log(`ChatGPT CIMD grant: ${version} discovery and ${tools.length} tools`);
    }
  }
  return async (name: string, args: object = {}) => {
    const res = await p.request.post(`${origin}/mcp`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
    const msg = await res.json().catch(() => null);
    return {
      status: res.status(),
      error: msg?.error?.message ?? (msg?.result?.isError ? msg.result.content[0]?.text : undefined),
      data: msg?.result?.content?.[0] && !msg.result.isError ? JSON.parse(msg.result.content[0].text) : null,
    };
  };
}
async function access(p: Page) {
  await p.getByRole('button', { name: /^Account: / }).click();
  await button(p, 'People & access').click();
  await expect(p.getByText('People & roles')).toBeVisible();
}
async function action(p: Page, name: 'Export' | 'Comments') {
  if (await button(p, name).isVisible()) return button(p, name).click();
  await p.getByRole('button', { name: /^More: export/ }).click();
  await p.getByRole('menuitem', { name: name === 'Export' ? 'Export board' : name, exact: true }).click();
}
async function capture(p: Page, name: string) {
  await p.bringToFront();
  await p.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 80, scale: 'css', animations: 'disabled' });
}
async function checkCallbackRecovery() {
  const p = await open('Owner');
  await p.goto(`${origin}/auth/signed-out`);
  const callbackRequest = p.waitForRequest((req) => new URL(req.url()).pathname === '/auth/callback');
  await p.getByRole('link', { name: 'Sign in' }).click();
  const used = (await callbackRequest).url();
  await expect(p).toHaveURL(`${origin}/`);
  await p.goBack();
  await expect(p).toHaveURL(`${origin}/auth/signed-out`);
  const count = exchanges;
  // Restore the address of an old tab, then issue an actual browser reload.
  async function reloadCallback(url: string) {
    await p.evaluate((url) => history.replaceState(null, '', url), url);
    await p.reload();
  }
  for (const signedIn of [true, false]) {
    // A live Home tab reloads itself when its session cookie disappears. Prepare
    // the restored address on a static page, so only our reload navigates it.
    await p.goto(`${origin}/auth/signed-out`);
    if (!signedIn) await p.context().clearCookies({ name: '__Host-pmx-session' });
    await reloadCallback(used);
    const destination = signedIn ? `${origin}/` : `${origin}/auth/retry`;
    await expect(p).toHaveURL(destination);

    // Backdate only the encrypted transaction's expiry; keep the cookie in the browser.
    const start = await p.request.get(`${origin}/auth/signin`, { maxRedirects: 0 });
    const issued = await p.request.get(start.headers().location!, { maxRedirects: 0 });
    const tx = (await p.context().cookies()).find((c) => c.name === '__Host-pmx-signin')!;
    const key = createHash('sha256').update(env.APP_SESSION_SECRET).digest();
    const { payload, protectedHeader } = await jwtDecrypt(tx.value, key);
    tx.value = await new EncryptJWT(payload).setProtectedHeader(protectedHeader).setExpirationTime(1).encrypt(key);
    await p.context().addCookies([tx]);
    await reloadCallback(issued.headers().location!);
    await expect(p).toHaveURL(destination);
    expect(exchanges).toBe(count);
  }
  const again = p.getByRole('link', { name: 'Sign in again' });
  await expect(again).toBeVisible();
  await capture(p, 'stale-signin');
  await again.click();
  await expect(p).toHaveURL(`${origin}/`);
  expect(exchanges).toBe(count + 1);
  await p.context().close();
  const denied = await open('No grant');
  expect((await denied.goto(`${origin}/auth/signin`))?.status()).toBe(403);
  await expect(denied.getByRole('heading', { name: 'Sign-in refused' })).toBeVisible();
  await capture(denied, 'refused-signin');
  await denied.context().close();
  console.log('Callback recovery passed: Back, used and expired links with and without a session, fresh sign-in.');
}
try {
  await expect
    .poll(async () =>
      fetch(`${base}/health`)
        .then((r) => r.status)
        .catch(() => 0),
    )
    .toBe(200);
  await checkCallbackRecovery();
  const owner = await open('Owner'),
    guest = await open('Guest', true);
  const signin = await owner.goto(`${origin}/auth/signin`);
  if (!signin?.ok()) throw Error(`Fixture sign-in: ${signin?.status()} ${await owner.locator('body').innerText()}`);
  const post = async (p: Page, path: string, data: object, extra = {}) => {
    const res = await p.request.post(origin + path, {
      headers: { origin, 'x-pmx-workbench': '1', 'idempotency-key': crypto.randomUUID(), ...extra },
      data,
    });
    if (!res.ok()) throw Error(`${path}: ${res.status()} ${await res.text()}`);
    return res;
  };
  const created = await post(owner, '/api/canvas/boards', { name: 'Field study' });
  expect(created.ok(), await created.text()).toBe(true);
  const board = (await created.json()).board.id,
    url = `${origin}/?board=${board}`;
  for (const [i, title] of ['Field notes', 'Untouched control'].entries())
    expect(
      (
        await post(
          owner,
          '/api/canvas/node',
          {
            type: 'markdown',
            title,
            content: `Observation ${i + 1}`,
            x: 100 + i * 550,
            y: 90,
            width: 280,
            height: 170,
          },
          { 'x-pmx-board': board },
        )
      ).ok(),
    ).toBe(true);
  await owner.goto(url);
  await expect(button(owner, 'Account: Audit Owner')).toBeVisible();
  const node = owner.locator('.canvas-node').filter({ hasText: 'Field notes' });
  await expect(node).toBeVisible();
  const id = await node.getAttribute('data-node-id');
  const script = await owner.request.get(`${origin}/canvas/index.js`);
  expect(
    Buffer.compare(await script.body(), Buffer.from(await Bun.file(`${work}/pkg/dist/canvas/index.js`).arrayBuffer())),
  ).toBe(0);
  console.log(`Packaged web/issuer healthy; verified served bundle; Chromium ${browser.version()}`);
  const library = await browser.newContext({
    storageState: await owner.context().storageState(),
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: work, size: { width: 1440, height: 900 } },
  });
  try {
    const tab = await library.newPage();
    await tab.goto(origin);
    const card = tab.locator(`[data-board-id="${board}"][data-testid="home-board"]`);
    await card.getByRole('button', { name: 'Field study', exact: true }).click();
    const pin = card.getByTestId('board-pin');
    const bounds = (await pin.boundingBox())!;
    await tab.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 18 });
    await pin.click();
    await expect(tab.getByRole('switch', { name: "In the agent's context" })).toBeChecked();
    await capture(tab, 'library-pinned');
    await tab.reload();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await card.getByRole('button', { name: 'Field study', exact: true }).click();
    await tab.getByRole('switch', { name: "In the agent's context" }).click();
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    const more = async (item: string) => {
      await tab.getByRole('button', { name: /^More: move, rename/ }).click();
      await tab.getByRole('menuitem', { name: item }).click();
    };
    await more('Create from…');
    await button(tab, 'Create board').click();
    await button(tab, 'Field study copy').click();
    await more('Rename…');
    await tab.getByRole('textbox', { name: 'Rename board' }).fill('Filed copy');
    await button(tab, 'Rename').click();
    await expect(button(tab, 'Filed copy')).toBeVisible();
    await more('Move…');
    await tab.getByLabel('New folder name').fill('Library audit');
    await button(tab, 'Move board').click();
    await tab.locator('[data-testid="home-section"][data-folder="Library audit"]').click();
    await button(tab, 'Filed copy').click();
    await more('Delete…');
    await button(tab, 'Delete board').click();
    await expect(button(tab, 'Filed copy')).toHaveCount(0);
    await tab.reload();
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await expect(tab.locator('[data-folder="Library audit"]')).toHaveCount(0);
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    // Open from Home before the next board poll. Geometry needs the revision of
    // the layout that rendered; pin deltas must also survive an intervening edit.
    await tab.route('**/api/workbench/poll*', (route) => route.abort());
    await card.getByRole('button', { name: 'Field study', exact: true }).click();
    await button(tab, 'Open board').click();
    const note = tab.locator('.canvas-node').filter({ hasText: 'Field notes' });
    const peer = owner.locator('.canvas-node').filter({ hasText: 'Untouched control' });
    const toggle = async (page: Page, cardTitle: string) => {
      const saved = page.waitForResponse(
        (r) => r.url().endsWith('/api/canvas/context-pins') && r.request().method() === 'POST',
      );
      await page.locator('.canvas-node').filter({ hasText: cardTitle }).locator('.ctx-pin-btn').click();
      expect((await saved).status()).toBe(200);
    };
    await toggle(tab, 'Field notes');
    const raised = tab.waitForResponse((r) => r.url().endsWith('/api/canvas/update'));
    await note.locator('.node-body').click();
    expect((await raised).status()).toBe(200);
    await toggle(owner, 'Untouched control');
    await toggle(tab, 'Field notes');
    await toggle(tab, 'Field notes');
    await tab.unroute('**/api/workbench/poll*');
    await tab.reload();
    await expect(tab.getByTestId('context-chip')).toContainText('2 cards');
    await expect(peer.locator('.ctx-pin-btn')).toHaveAttribute('aria-pressed', 'true');
    await toggle(tab, 'Field notes');
    await toggle(owner, 'Untouched control');
    await tab.locator('.top-bar').getByTestId('board-pin').click();
    await expect(tab.locator('.top-bar').getByTestId('board-pin')).toHaveAttribute('aria-pressed', 'false');
    const video = tab.video()!;
    await tab.close();
    await video.saveAs(`${out}/library-actions.webm`);
    console.log(
      'Owner Library: card pin and details unpin survived reload; copied, renamed, filed and deleted a board.',
    );
  } finally {
    await library.close();
  }
  await owner.getByRole('button', { name: /Switch board/ }).click();
  await owner.getByRole('menuitem', { name: 'All boards (Home)' }).click();
  await owner.locator('.task-chip').click();
  const panel = owner.locator('.box-session');
  for (const where of ['Home', 'board']) {
    const link = panel.getByRole('link', { name: 'Connect in Amp' });
    await expect(link).toBeInViewport();
    const setup = new URL((await link.getAttribute('href'))!);
    expect(setup.origin + setup.pathname).toBe('https://ampcode.com/new');
    expect(setup.searchParams.get('prompt')).toContain(where === 'Home' ? 'canvas_list_boards' : board);
    await expect(panel.getByRole('link', { name: 'Open Amp integrations' })).toHaveAttribute(
      'href',
      'https://ampcode.com/settings/integrations',
    );
    for (const width of [390, 1440, 2560]) {
      await owner.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await button(owner, 'Copy MCP URL').click();
      await clipboard(owner).toBe(`${origin}/mcp`);
      await capture(owner, `connect-${where}-${width}`);
    }
    if (where === 'Home') {
      await panel.getByLabel('Client').selectOption('Claude Code');
      await panel.getByRole('link', { name: 'Field study' }).click();
      await expect(button(owner, 'Account: Audit Owner')).toBeVisible();
      await expect(owner.locator('.task-chip')).toHaveAttribute('aria-expanded', 'false');
      await owner.locator('.task-chip').click();
      await expect(panel.getByLabel('Client')).toHaveValue('Claude Code');
      await expect(button(owner, 'Copy setup command')).toBeVisible();
      await panel.getByLabel('Client').selectOption('Amp');
    }
  }
  await button(owner, 'Close sessions').click();
  for (const width of [1440, 2560, 390]) {
    await owner.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const surface of ['Share', 'Access'])
      for (const close of ['backdrop', 'Escape']) {
        if (surface === 'Share') await button(owner, 'Share').click();
        else await access(owner);
        const dlg = owner.getByRole('dialog');
        await expect(dlg).toBeVisible();
        if (surface === 'Share') await expect(button(owner, 'Copy invite link')).toBeVisible();
        if (width === 390 && close === 'Escape') await capture(owner, `phone-${surface}`);
        expect(await dlg.evaluate((e) => e.clientWidth >= e.scrollWidth)).toBe(true);
        if (close === 'Escape') await owner.keyboard.press('Escape');
        else await owner.mouse.click(2, 60);
        await expect(dlg).toBeHidden();
      }
  }
  await owner.setViewportSize({ width: 1440, height: 900 });
  await capture(owner, 'owner-toolbar');
  const checkExport = async (p: Page) => {
    const pending = p.waitForEvent('download');
    await action(p, 'Export');
    const dl = await pending;
    expect(dl.suggestedFilename()).toMatch(/\.html$/);
    const file = `${work}/export.html`;
    await dl.saveAs(file);
    const offline = await browser.newContext({ offline: true });
    try {
      const tab = await offline.newPage();
      await tab.goto(pathToFileURL(file).href);
      for (const title of ['Field notes', 'Untouched control', 'Observation 1', 'Observation 2'])
        await expect(tab.getByText(title, { exact: true }).first()).toBeVisible();
      if (p === owner) await capture(tab, 'export');
    } finally {
      await offline.close();
    }
  };
  await checkExport(owner);
  await button(owner, 'Share').click();
  await expect(button(owner, 'Can view')).toHaveAttribute('aria-pressed', 'true');
  await expect(owner.getByRole('dialog')).toContainText('No agents');
  await button(owner, 'Copy invite link').click();
  await guest.goto(await owner.getByLabel('Invite link', { exact: true }).inputValue());
  await button(owner, 'Close access').click();
  await button(guest, 'Close access').click();
  expect(new URL(guest.url()).pathname).toBe('/');
  expect(new URL(guest.url()).searchParams.get('board')).toBe(board);
  await expect(guest.locator('html')).toHaveAttribute('data-board-role', 'read');
  await expect(button(guest, 'Attach files')).toHaveCount(0);
  const personalPin = guest.locator('.top-bar').getByTestId('board-pin');
  await personalPin.click();
  await guest.reload();
  await expect(personalPin).toHaveAttribute('aria-pressed', 'true');
  await expect(owner.locator('.top-bar').getByTestId('board-pin')).toHaveAttribute('aria-pressed', 'false');
  await personalPin.click();
  await expect(personalPin).toHaveAttribute('aria-pressed', 'false');
  await checkExport(guest);
  await action(guest, 'Comments');
  await expect(guest.getByLabel('Board comments').getByRole('textbox')).toHaveCount(0);
  await button(guest, 'Close comments').click();
  await guest.locator('.task-chip').tap();
  await button(guest, 'Request agent access').tap();
  await expect(guest.getByText('Access request pending.')).toBeVisible();
  await access(owner);
  await owner.getByRole('button', { name: /Requests · 1/ }).click();
  await expect(owner.getByLabel('Approve as')).toHaveValue('');
  await button(owner, 'Approve').click();
  await expect(owner.getByText('No pending requests.')).toBeVisible();
  await button(owner, 'Close access').click();
  await expect(guest.getByRole('link', { name: 'Connect in Amp' })).toBeVisible();
  await expect(guest.locator('html')).toHaveAttribute('data-board-role', 'read');
  const viewer = await connect(guest),
    amp = await connect(
      owner,
      'https://ampcode.com/oauth/client-metadata.json',
      'https://ampcode.com/auth/mcp/callback',
    ),
    otherAmp = await connect(owner);
  const cardsPage = await owner.context().newPage();
  for (const [i, [operation, args]] of (
    [
      [
        'graph.add',
        {
          title: 'Weekly samples',
          graphType: 'bar',
          data: [
            { day: 'Mon', count: 2 },
            { day: 'Tue', count: 5 },
          ],
          xKey: 'day',
          yKey: 'count',
        },
      ],
      [
        'jsonrender.add',
        {
          title: 'Sample result',
          spec: {
            root: 'text',
            elements: { text: { type: 'Text', props: { text: 'Field sample confirmed' }, children: [] } },
          },
        },
      ],
      ['node.add', { type: 'mcp-app', title: 'Instrument', content: appDocument }],
    ] as const
  ).entries()) {
    const snapshot = await amp('canvas_get_layout', { boardId: viewerBoard });
    const write = await amp('canvas_edit_board', {
      sessionId: snapshot.data.sessionId,
      operation,
      expectedBoardRevision: snapshot.data.revision,
      requestId: crypto.randomUUID(),
      args: { ...args, x: 30 + i * 430, y: 60, width: 400 },
    });
    expect(write.error).toBeUndefined();
  }
  await cardsPage.goto(`${origin}/?board=${viewerBoard}&theme=daylight`);
  await checkViewerBoard(cardsPage, out);
  const graphTab = await checkCardTabs(cardsPage, out);
  expect((await guest.request.get(graphTab, { headers: { accept: 'text/html' } })).status()).toBe(403);
  // A reader receives the board projection, not the owner's raw node. The app must still receive its host input.
  await button(cardsPage, 'Share').click();
  await button(cardsPage, 'Copy invite link').click();
  const appReader = await open('Reader');
  await appReader.goto(await cardsPage.getByLabel('Invite link', { exact: true }).inputValue());
  await button(appReader, 'Close access').click();
  await expect(appReader.locator('html')).toHaveAttribute('data-board-role', 'read');
  await expect(
    appReader.locator('[data-node-type="mcp-app"]').frameLocator('iframe').getByText('Reading received'),
  ).toBeVisible();
  await appReader.locator('[data-node-type="graph"]').getByRole('button', { name: 'Expand (focus mode)' }).click();
  const [readerTab] = await Promise.all([
    appReader.context().waitForEvent('page'),
    button(appReader, 'Open in tab').click(),
  ]);
  await expect(readerTab.frameLocator('main iframe').locator('.recharts-bar-rectangle path')).toHaveCount(2);
  await readerTab.close();
  // A live board reloads itself when its session ends, which can abort our own navigation. Leave it first.
  await appReader.goto(`${origin}/auth/signed-out`);
  await appReader.context().clearCookies({ name: '__Host-pmx-session' });
  await appReader.goto(graphTab);
  await expect(appReader.frameLocator('main iframe').locator('.recharts-bar-rectangle path')).toHaveCount(2);
  const wrongBoard = new URL(graphTab);
  wrongBoard.searchParams.set('board', board);
  expect((await appReader.goto(wrongBoard.href))?.status()).toBe(403);
  await appReader.goto(`${origin}/auth/callback`);
  await expect(button(appReader, 'Close access')).toBeVisible();
  console.log('Six board-scoped card tabs rendered; shared reader saw two bars, ungranted boards returned 403');
  await appReader.context().close();
  // Exercise a broken installation too: diagnostics belong in the server log, not the document.
  const chart = await cardsPage.locator('.canvas-node[data-node-type="graph"]').getAttribute('data-node-id');
  const stylesheet = `${work}/pkg/dist/json-render/index.css`;
  renameSync(stylesheet, `${stylesheet}.disabled`);
  try {
    const document = await (
      await cardsPage.request.get(`${origin}/api/canvas/json-render/view?nodeId=${chart}`, {
        headers: { 'x-pmx-board': viewerBoard },
      })
    ).text();
    expect(document).toContain('Failed to load the json-render viewer bundle.');
    expect(document).not.toMatch(/ENOENT|box-runtime|index\.css/);
    expect(document).not.toContain(work);
  } finally {
    renameSync(`${stylesheet}.disabled`, stylesheet);
  }
  await cardsPage.close();
  await owner.getByRole('button', { name: /Switch board/ }).click();
  await owner.getByRole('menuitem', { name: 'All boards (Home)' }).click();
  await owner.locator('.task-chip').click();
  await expect(panel.getByText('Amp connected')).toBeVisible();
  await expect(button(owner, 'Copy board link')).toHaveCount(0);
  await capture(owner, 'connected-home');
  await expect(panel.getByLabel('Client').locator('option').filter({ hasText: 'Copilot' })).toHaveCount(1);
  for (const client of ['GitHub Copilot', 'Claude Code', 'Pi', 'Claude (web/desktop)', 'ChatGPT']) {
    await panel.getByLabel('Client').selectOption(client);
    await expect(panel.getByText('Connect MCP')).toBeVisible();
    if (client === 'GitHub Copilot') {
      await expect(panel.getByRole('link', { name: 'Open GitHub Copilot app' })).toHaveAttribute(
        'href',
        'https://github.com/copilot/app/launch?open=ghapp%3A%2F%2F',
      );
      await capture(owner, 'copilot-app-home');
    } else if (client === 'Pi') {
      await button(owner, 'Copy setup prompt').click();
      await clipboard(owner).toContain('canvas_list_boards');
    }
  }
  await panel.getByLabel('Client').selectOption('Amp');
  await panel.getByRole('link', { name: 'Field study' }).click();
  await expect(owner.locator('.task-chip')).toHaveAttribute('aria-expanded', 'false');
  await owner.locator('.task-chip').click();
  await button(owner, 'Sessions & setup').click();
  await expect(button(owner, 'Copy board link')).toBeVisible();
  await panel.getByLabel('Client').selectOption('Pi');
  await button(owner, 'Copy setup prompt').click();
  const openBoard = new URL(owner.url()).searchParams.get('board')!;
  await clipboard(owner).toContain(`read board ${openBoard} using canvas_get_layout`);
  // Pi rejects other spellings of these names, and its agents cannot add a server themselves.
  for (const text of [
    'pi__things__workspace__request with a short why, kind "pi__mcp__server"',
    `input: { transport: { kind: "http", url: "${origin}/mcp" } }`,
    'pi__mcp__server__ask_sign_in',
  ])
    await clipboard(owner).toContain(text);
  await panel.getByLabel('Client').selectOption('Amp');
  await button(owner, 'Close sessions').click();
  await expect(guest.getByText('Amp connected', { exact: true })).toBeVisible();
  await button(guest, 'Copy board link').tap();
  await clipboard(guest).toBe(url);
  await capture(guest, 'connected-phone');
  await button(guest, 'Manage').tap();
  await expect(guest.getByRole('heading', { name: 'Connected clients' })).toBeVisible();
  await button(guest, 'Close access').tap();
  await guest.locator('.task-chip').tap();
  await button(guest, 'Sessions & setup').tap();
  // A brief write by the other Box process must not become a browser 500 or invalidate a client.
  {
    using writer = new Database(`${work}/data/grants.sqlite`);
    writer.exec('BEGIN EXCLUSIVE');
    const [accessResponse, list] = await Promise.all([
      owner.request.get(`${origin}/access?format=json`),
      viewer('canvas_list_boards'),
      Bun.sleep(200).then(() => writer.exec('COMMIT')),
    ]);
    expect(accessResponse.status()).toBe(200);
    expect(list.data).toContainEqual(expect.objectContaining({ id: board }));
  }
  expect((await amp('canvas_list_boards')).data).toContainEqual(expect.objectContaining({ id: board }));
  await button(guest, 'Close sessions').click();
  expect((await viewer('canvas_list_boards')).data.map((b: { id: string }) => b.id)).toEqual([board]);
  expect((await viewer('canvas_get_layout', { boardId: board, id })).data.id).toBe(id);
  for (const [page, account, client] of [
    [owner, 'Owner', amp],
    [guest, 'Guest', viewer],
  ] as const) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(url);
      if (account === 'Owner' && width === 390) {
        await page.getByRole('button', { name: /^Board: Field study/ }).click();
        await page.getByRole('menuitem', { name: 'All boards (Home)' }).click();
        await expect(page.getByRole('button', { name: /^Board: Home/ })).toBeVisible();
      }
      const avatar = button(page, `Account: Audit ${account}`);
      await avatar.click();
      const logout = button(page, 'Sign out');
      await expect(logout).toBeInViewport();
      await capture(page, `account-${account}-${width}`);
      // Leave a real pending sign-in as well as the active session in this context.
      await page.request.get(`${origin}/auth/signin`, { maxRedirects: 0 });
      const cookies = async () =>
        (await page.context().cookies(origin))
          .map((c) => c.name)
          .filter((n) => n.startsWith('__Host-pmx-'))
          .sort();
      expect(await cookies()).toEqual(['__Host-pmx-session', '__Host-pmx-signin']);
      const response = page.waitForResponse(
        (r) => r.url() === `${origin}/auth/logout` && r.request().method() === 'POST',
      );
      await logout.click();
      expect((await response).status()).toBe(303);
      await page.waitForURL(`${origin}/auth/signed-out`);
      await expect(page.getByRole('heading', { name: 'You’re signed out' })).toBeVisible();
      if (account === 'Guest' && width === 390) await capture(page, 'signed-out-phone');
      expect(await cookies()).toEqual([]);
      expect((await page.request.get(`${origin}/access?format=json`, { maxRedirects: 0 })).status()).toBe(303);
      expect((await client('canvas_list_boards')).data).toContainEqual(expect.objectContaining({ id: board }));
      await page.getByRole('link', { name: 'Sign in' }).click();
      await page.goto(url);
      await expect(avatar).toBeVisible();
    }
  }
  await owner.setViewportSize({ width: 1440, height: 900 });
  console.log('Owner and viewer signed out at 1440 and 390px: both cookies cleared, personal MCP still connected');
  const uploadArgs = {
    boardId: board,
    name: 'observations.txt',
    base64: Buffer.from('One observation\r\n').toString('base64'),
    requestId: crypto.randomUUID(),
  };
  expect((await viewer('canvas_upload_file', uploadArgs)).error).toContain('You can only view this board');
  const comments = async () => {
    const response = await owner.request.get(`${origin}/shared/comments?board=${board}`);
    expect(response.ok()).toBe(true);
    const { comments } = await response.json();
    expect(Array.isArray(comments)).toBe(true);
    return comments;
  };
  const originalComments = await comments();
  const deniedComment = () =>
    viewer('canvas_comment', { boardId: board, body: 'Denied', requestId: crypto.randomUUID() });
  expect((await deniedComment()).error).toContain('You can only view this board');
  expect(await comments()).toEqual(originalComments);
  const elsewhere = { subject: `${subject}Guest`, scope: `board:${viewerBoard}` };
  await post(owner, '/owner/access', { action: 'grant', ...elsewhere, level: 'comment' });
  expect((await viewer('canvas_list_boards')).data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: board, permission: 'read' }),
      expect.objectContaining({ id: viewerBoard, permission: 'comment' }),
    ]),
  );
  expect((await deniedComment()).error).toContain('You can only view this board');
  expect(await comments()).toEqual(originalComments);
  await post(owner, '/owner/access', { action: 'revokeGrant', ...elsewhere, previous: 'comment' });
  console.log('A viewer’s comment was refused by role, also with comment access elsewhere. Neither call posted.');
  expect(
    (
      await viewer('canvas_edit_board', {
        expectedBoardId: board,
        operation: 'node.add',
        args: { type: 'webpage', url: 'https://example.com/' },
        requestId: crypto.randomUUID(),
      })
    ).error,
  ).toContain('You can only view this board');
  // The sign-out and permission checks can outlast the previous read's focus window.
  expect((await viewer('canvas_get_layout', { boardId: board, id })).data.id).toBe(id);
  await expect(node).toHaveAttribute('data-task-focus', 'Amp · Reading');
  await owner.locator('.task-chip').click();
  await button(owner, 'Sessions & setup').click();
  await expect(owner.getByText(/Started by Audit Guest/)).toBeVisible();
  await expect(owner.getByLabel('Steer the agent')).toHaveCount(0);
  await guest.getByLabel('Steer the agent').fill('Private guest instruction');
  await guest.getByLabel('Steer the agent').press('Enter');
  await expect(guest.getByText('Queued for Amp.', { exact: true })).toBeVisible();
  const projected = await (await owner.request.get(`${origin}/agent/sessions?board=${board}`)).json();
  expect(projected.sessions[0]).toMatchObject({ mine: false, canSteer: false });
  expect(projected.sessions[0]).not.toHaveProperty('instruction');
  expect(projected.sessions[0]).not.toHaveProperty('steering');
  expect(
    (
      await owner.request.post(`${origin}/agent/steer`, {
        headers: { origin },
        data: { boardId: board, provider: 'Amp', requestId: crypto.randomUUID(), message: 'Not my agent' },
      })
    ).status(),
  ).toBe(403);
  await button(owner, 'Close sessions').click();
  await guest.locator('.task-chip').tap();
  await button(guest, 'Sessions & setup').tap();
  await expect(guest.getByText(/Started by you/)).toBeVisible();
  // Wait for the panel's own refresh before confirming what End will cancel.
  await button(guest, 'Details and End').click();
  await expect(guest.getByText('Queued: “Private guest instruction”', { exact: true })).toBeVisible();
  await endSession(guest);
  await guest.getByText('Past sessions (1)', { exact: true }).tap();
  await guest.getByText('Session receipt · 1 touch', { exact: true }).click();
  await expect(guest.locator('article details p')).toHaveText(['Read · Field notes']);
  await button(guest, 'Close sessions').tap();
  console.log('Viewer invite, request, OAuth, private session and exact receipt passed');
  expect((await otherAmp('canvas_list_boards')).status).toBe(200);
  await node.locator('.node-titlebar .node-type-icon').click();
  await button(owner, 'Start agent').click();
  const picker = owner.getByRole('dialog').getByLabel('Personal connection');
  await owner.getByLabel('Task', { exact: true }).fill('Review this note privately');
  await capture(owner, 'connected-task');
  await expect(button(owner, 'Start task in Amp')).toBeEnabled();
  await expect(picker.locator('option:checked')).toHaveText('Amp web');
  await expect(picker.locator('option')).toHaveCount(2);
  expect(await picker.evaluate((e) => e.getBoundingClientRect().right <= innerWidth)).toBe(true);
  const sessions = async () =>
    (await (await owner.request.get(`${origin}/agent/sessions?board=${board}`)).json()).sessions;
  const before = (await sessions()).length;
  // Capture the real outbound navigation without sending a private task reference to Amp.
  await owner
    .context()
    .route('https://ampcode.com/new?**', (route) =>
      route.fulfill({ contentType: 'text/plain', body: 'Amp composer boundary' }),
    );
  const opened = owner.waitForEvent('popup');
  await button(owner, 'Start task in Amp').click();
  const tab = await opened;
  await tab.waitForURL('https://ampcode.com/new?**');
  const prompt = new URL(tab.url()).searchParams.get('prompt')!;
  expect(prompt).not.toContain('Review this note privately');
  const sessionId = /action join and sessionId ([\w-]+)/.exec(prompt)![1];
  expect(await sessions()).toHaveLength(before + 1);
  expect(await sessions()).toContainEqual(expect.objectContaining({ sessionId, state: 'waiting' }));
  await tab.close();
  expect((await otherAmp('canvas_session', { sessionId, action: 'join' })).status).toBe(403);
  expect((await amp('canvas_session', { sessionId, action: 'join' })).data).toMatchObject({
    instruction: 'Review this note privately',
    selected: [{ id }],
  });
  console.log(
    'One click opened the matching Amp handoff, created one waiting task and joined with the selected card over OAuth MCP',
  );
  const card = (await amp('canvas_get_layout', { sessionId, id })).data;
  await expect(owner.locator('.top-bar .agent-chip')).toContainText('Reading');
  await expect(panel).toHaveCount(0);
  await expect(owner.locator(`.agent-cursor[data-session-id="${sessionId}"]`)).toContainText('Audit Owner');
  const pins = owner.getByTestId('context-chip');
  await expect(pins).toContainText('Nothing in context');
  const pinned = owner.waitForResponse(
    (r) => r.url().endsWith('/api/canvas/context-pins') && r.request().method() === 'POST',
  );
  await node.locator('.ctx-pin-btn').click();
  expect((await pinned).status()).toBe(200);
  await expect(pins).toContainText('1 card');
  await expect(guest.locator('.top-bar .agent-chip')).toContainText('Reading');
  await expect(guest.locator('.box-session')).toHaveCount(0);
  const steer = owner.getByLabel('Steer the agent');
  let messageId = '';
  await Promise.all([
    expect
      .poll(async () => {
        const claimed = (await amp('canvas_steering', { sessionId, action: 'claim' })).data;
        messageId = claimed[0]?.id;
        return claimed[0]?.message;
      })
      .toBe('Add the second observation'),
    (async () => {
      await steer.fill('Add the second observation');
      await button(owner, 'Send').click();
      await expect(owner.getByText('Picked up by Amp, not confirmed.', { exact: true })).toBeVisible();
      await expect(owner.locator('.context-pin-bar')).toBeHidden();
      await capture(owner, 'steer-active');
    })(),
  ]);
  expect(
    (
      await amp('canvas_edit_board', {
        sessionId,
        operation: 'node.update',
        expectedContentRevision: card.contentRevision,
        args: { id, content: 'Second observation added' },
        requestId: crypto.randomUUID(),
      })
    ).data.ok,
  ).toBe(true);
  await expect(node).toContainText('Second observation added');
  await expect(node).toHaveAttribute('data-task-focus', 'Amp · Editing');
  await expect(panel).toHaveCount(0);
  await owner.reload();
  await expect(owner.locator('.top-bar .agent-chip')).toContainText('Editing');
  await expect(panel).toHaveCount(0);
  await capture(owner, 'editing-panel-closed');
  expect((await amp('canvas_steering', { sessionId, action: 'mark', id: messageId })).data.acknowledged).toBe(true);
  await owner.setViewportSize({ width: 2560, height: 1000 });
  await owner.locator('.task-chip').click();
  await button(owner, 'Sessions & setup').click();
  await button(owner, 'Details and End').click();
  await expect(panel.getByText('Received: “Add the second observation”', { exact: true })).toBeVisible();
  await expect(panel.getByText('Past sessions (1)', { exact: true })).toBeVisible();
  await expect(panel.getByText('Session receipt', { exact: false })).toBeHidden();
  await capture(owner, 'editing-panel-open');
  await owner.bringToFront();
  await expect(owner.locator('.task-state').filter({ hasText: 'Idle' })).toBeVisible({ timeout: 70000 });
  await steer.fill('Review this on your next turn');
  await button(owner, 'Send').click();
  await expect(owner.getByText(/^Queued for Amp\. Amp is idle\. Resume the agent/)).toBeVisible();
  await expect(panel.getByText('Queued: “Review this on your next turn”', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Copy prompt' })).toBeVisible();
  // An idle agent stays in the top bar, so its person can find and end it.
  await expect(owner.locator('.top-bar .agent-chip')).toContainText('Idle');
  await capture(owner, 'steer-idle');
  await capture(owner, 'ultrawide-sessions');
  const followUps = (await amp('canvas_steering', { sessionId, action: 'claim' })).data;
  expect(followUps).toMatchObject([{ message: 'Review this on your next turn' }]);
  expect((await amp('canvas_steering', { sessionId, action: 'claim' })).data).toEqual([]);
  await expect(owner.getByText('Picked up by Amp, not confirmed.', { exact: true })).toBeVisible();
  expect((await amp('canvas_steering', { sessionId, action: 'mark', id: followUps[0].id })).data.acknowledged).toBe(
    true,
  );
  await expect(owner.getByText('Received by Amp.', { exact: true })).toBeVisible();
  await capture(owner, 'steer-received');
  for (const pill of await owner.locator('.task-state:visible').all())
    expect(
      await pill.evaluate((e) => {
        const b = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(b.right - 1, b.top + b.height / 2));
      }),
    ).toBe(true);
  await endSession(owner);
  await panel.getByText('Past sessions (2)', { exact: true }).click();
  const row = owner.locator('article').filter({ hasText: 'Started by you' });
  await expect(panel.locator('details article').first()).toContainText('Review this note privately');
  await row.locator('summary').click();
  await expect(row.locator('details p')).toHaveText(['Edited · Field notes', 'Read · Field notes']);
  await capture(owner, 'receipt');
  // A blocked popup and a lost POST response must not force a second task.
  const priorCount = (await sessions()).length;
  await owner.evaluate(() => {
    window.open = () => null;
  });
  await owner.route(
    `${origin}/agent/sessions`,
    async (route) => {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  await button(owner, 'New task').click();
  await picker.selectOption({ label: 'App or CLI' });
  await owner.getByLabel('Task', { exact: true }).fill('Recover this handoff');
  await expect(picker.locator('option:checked')).toHaveText('App or CLI');
  await button(owner, 'Start task in Amp').click();
  await button(owner, 'Sessions & setup').click();
  // The Amp row is still open from the session ended above.
  const recover = owner.getByRole('link', { name: 'Open Amp' });
  await expect(recover).toBeVisible();
  const original = await recover.getAttribute('href');
  await owner.reload();
  await owner.locator('.task-chip').click();
  await button(owner, 'Sessions & setup').click();
  await button(owner, 'Details and End').click();
  await owner.getByLabel('Client', { exact: true }).selectOption('Claude Code');
  await expect(recover).toHaveAttribute('href', original!);
  await owner.getByLabel('Client', { exact: true }).selectOption('Amp');
  const resumed = owner.waitForEvent('popup');
  await recover.click();
  const continuation = await resumed;
  await continuation.waitForURL(original!);
  await continuation.close();
  const recoveredId = /action join and sessionId ([\w-]+)/.exec(new URL(original!).searchParams.get('prompt')!)![1];
  const joined = await otherAmp('canvas_session', { sessionId: recoveredId, action: 'join' });
  expect(joined.data, joined.error).toMatchObject({ instruction: 'Recover this handoff' });
  expect(await sessions()).toHaveLength(priorCount + 1);
  await endSession(owner);
  console.log('Recovered the original task after blocked popup, lost response, reload and client switch');
  await button(owner, 'Close sessions').click();
  console.log('Selected-card task, active steer, resulting edit, acknowledgement and receipt passed');
  await access(owner);
  const role = owner.getByLabel(`Role for Audit Guest (${subject}Guest)`);
  for (const level of ['comment', 'edit']) {
    await role.selectOption(level);
    await expect(guest.locator('html')).toHaveAttribute('data-board-role', level);
    const upload = await viewer('canvas_upload_file', uploadArgs);
    if (level === 'edit') {
      expect(upload.data?.import.status, upload.error).toBe('attached');
      const added = await viewer('canvas_edit_board', {
        boardId: board,
        operation: 'node.add',
        args: { type: 'webpage', url: 'https://example.com/', x: 3800, y: 2800 },
        expectedBoardRevision: (await viewer('canvas_get_layout', { boardId: board })).data.revision,
        requestId: crypto.randomUUID(),
      });
      expect(added.data?.nodeId, added.error).toBeTruthy();
    } else {
      expect(upload.error).toContain('You can only view and comment on this board');
      expect(
        (
          await viewer('canvas_edit_board', {
            boardId: board,
            operation: 'node.add',
            args: { type: 'webpage', url: 'https://example.com' },
            requestId: crypto.randomUUID(),
          })
        ).error,
      ).toContain('You can only view and comment on this board');
    }
    // A role change reloads the page; the board-bound panel replaces the initial Home panel.
    const taskChip = guest.locator(`[data-task-panel][data-board="${board}"] .task-chip`);
    await guest.bringToFront();
    if ((await taskChip.getAttribute('aria-expanded')) === 'false') await taskChip.tap();
    await button(guest, 'Sessions & setup').tap();
    await expect(button(guest, 'Copy board link')).toBeVisible();
    await button(guest, 'New task').tap();
    await expect(button(guest, 'Start task in Amp')).toBeVisible();
    await button(guest, 'Close composer').tap();
    await action(guest, 'Comments');
    const panel = guest.getByLabel('Board comments');
    await panel.getByRole('textbox').fill(`${level} role`);
    await button(guest, 'Post comment').tap();
    await expect(panel.getByText(`${level} role`, { exact: true })).toBeVisible();
    await expect(panel.getByText('Audit Guest', { exact: true }).first()).toBeVisible();
    await button(guest, 'Close comments').tap();
    await expect(button(guest, 'Attach files')).toHaveCount(level === 'edit' ? 1 : 0);
  }
  const guestNote = guest.locator('.canvas-node').filter({ hasText: 'Field notes' });
  await guest.getByRole('button', { name: /^More: export/ }).tap();
  await guest.getByRole('menuitem', { name: /Fit all/ }).tap();
  await guestNote.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = guest.locator('.expanded-overlay-panel .md-reader-content');
  await editor.fill('Updated by the editor');
  await editor.press('Tab');
  await expect(node).toContainText('Updated by the editor');
  await guest.keyboard.press('Escape');
  const policy = async (label: string, client: typeof viewer, p: Page) => {
    const toggle = owner.locator('.share-row').filter({ hasText: label }).getByRole('button', { name: 'Allow agents' });
    await toggle.click();
    await button(owner, 'Confirm').click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect((await client('canvas_list_boards')).status).toBe(401);
    const control = await p.context().newPage();
    await control.goto(url);
    await expect(control.locator('.canvas-node').filter({ hasText: 'Updated by the editor' })).toBeVisible();
    await control.close();
    const [enabled] = await Promise.all([
      owner.waitForResponse((r) => r.url().endsWith('/owner/access') && r.request().method() === 'POST'),
      toggle.click(),
    ]);
    expect(enabled.status(), await enabled.text()).toBe(200);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect((await client('canvas_list_boards')).status).toBe(401);
  };
  await policy(`${subject}Guest`, viewer, guest);
  await policy('You (Owner)', amp, owner);
  const renewed = await connect(guest),
    independent = await connect(owner);
  await button(owner, 'Close access').click();
  // Match the production capture: start after the MCP response, sample the
  // rendered highlight every 200 ms. A different, unmarked card on every read.
  await owner.bringToFront();
  const control = await owner
    .locator('.canvas-node')
    .filter({ hasText: 'Untouched control' })
    .getAttribute('data-node-id');
  const highlights: number[] = [];
  for (const target of [id, control, id, control]) {
    const card = owner.locator(`.canvas-node[data-node-id="${target}"]`);
    await expect(card).not.toHaveAttribute('data-task-focus', /Reading/);
    expect((await renewed('canvas_get_layout', { boardId: board, id: target })).data.id).toBe(target);
    const returned = Date.now();
    await owner.waitForFunction(
      (id) => {
        const card = document.querySelector(`.canvas-node[data-node-id="${id}"]`);
        return (
          card?.getAttribute('data-task-focus')?.includes('Reading') && getComputedStyle(card).outlineStyle !== 'none'
        );
      },
      target,
      { polling: 200, timeout: 6000 },
    );
    highlights.push(Date.now() - returned);
    await owner.waitForTimeout(280);
  }
  console.log('MCP response to visible highlight (ms), 200 ms polling:', highlights.join(', '));
  expect((await renewed('canvas_get_layout', { boardId: board, id })).data.id).toBe(id);
  expect((await independent('canvas_get_layout', { boardId: board, id })).data.id).toBe(id);
  const recording = await browser.newContext({
    storageState: await owner.context().storageState(),
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: work, size: { width: 1440, height: 900 } },
  });
  try {
    const page = await recording.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('context-chip')).toContainText('1 card');
    const tip = page.locator('.agent-cursor').filter({ hasText: 'Audit Guest' }).locator('.agent-cursor-glyph');
    const peer = page.locator('.agent-cursor').filter({ hasText: 'Audit Owner' }).locator('.agent-cursor-glyph');
    await expect(tip).toBeInViewport();
    await expect(peer).toBeInViewport();
    await page.bringToFront();
    // Resolve the element before timing: Playwright locator resolution isn't cursor latency.
    const glyph = await tip.elementHandle();
    const guestChip = page.locator('.agent-cursor-chip').filter({ hasText: 'Audit Guest' });
    const ownerChip = page.locator('.agent-cursor-chip').filter({ hasText: 'Audit Owner' });
    const g = (await guestChip.boundingBox())!,
      o = (await ownerChip.boundingBox())!;
    expect(g.y + g.height <= o.y || o.y + o.height <= g.y).toBe(true);
    const other = await page
      .locator('.canvas-node')
      .filter({ hasText: 'Untouched control' })
      .getAttribute('data-node-id');
    const lag: number[] = [];
    for (let i = 0; i < 8; i++) {
      const target = i % 2 ? id : other;
      const startX = (await tip.boundingBox())!.x;
      const fixed = (await peer.boundingBox())!;
      const start = Date.now();
      const movement = glyph!.evaluate(
        (el, x) =>
          new Promise<number>((resolve, reject) => {
            const deadline = performance.now() + 5000;
            const frame = () => {
              if (Math.abs(el.getBoundingClientRect().x - x) > 1) resolve(Date.now());
              else if (performance.now() > deadline) reject(Error('Cursor never moved'));
              else requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          }),
        startX,
      );
      const [reply, firstFrame] = await Promise.all([
        renewed('canvas_get_layout', { boardId: board, id: target }),
        movement,
      ]);
      expect(reply.data.id).toBe(target);
      lag.push(firstFrame - start);
      const card = page.locator(`.canvas-node[data-node-id="${target}"]`);
      await expect
        .poll(async () => {
          const p = await tip.boundingBox(),
            c = await card.boundingBox();
          return !!(p && c && p.x >= c.x && p.x < c.x + c.width && p.y >= c.y && p.y < c.y + c.height);
        })
        .toBe(true);
      expect((await peer.boundingBox())!.x).toBe(fixed.x);
      await page.waitForTimeout(300);
      if (i === 0) await capture(page, 'two-agent-cursors');
    }
    console.log('OAuth MCP to first moving browser frame (ms), two agents, eight alternating reads:', lag.join(', '));
    expect((await independent('canvas_get_layout', { boardId: board, id: other })).data.id).toBe(other);
    await expect.poll(async () => (await peer.boundingBox())!.x - (await tip.boundingBox())!.x).toBeGreaterThan(400);
    await page.waitForTimeout(600);
    const video = page.video()!;
    await page.close();
    await video.saveAs(`${out}/two-agent-cursors.webm`);
  } finally {
    await recording.close();
  }
  expect(
    (
      await independent('canvas_edit_board', {
        expectedBoardId: board,
        operation: 'node.add',
        args: { type: 'markdown', title: 'Direct client result', content: 'Confirmed from OAuth' },
        requestId: crypto.randomUUID(),
      })
    ).data.ok,
  ).toBe(true);
  const directCard = owner.locator('.canvas-node').filter({ hasText: 'Direct client result' });
  await expect(directCard).toBeAttached();
  await button(owner, 'Fit canvas').click();
  const directBody = directCard.locator('.node-body').getByText('Confirmed from OAuth', { exact: true });
  await expect(directBody).toBeVisible();
  await expect(directBody).toBeInViewport();
  await expect(directCard).toHaveAttribute('data-task-focus', 'Amp · Editing');
  await owner.locator('.task-chip').click();
  await button(owner, 'Sessions & setup').click();
  await endSession(owner);
  const direct = owner.locator('article').filter({ hasText: 'Direct client result' });
  await owner.getByText(/^Past sessions \(/).click();
  await expect(owner.locator('.agent-cursor').filter({ hasText: 'Audit Owner' })).toHaveCount(0);
  await expect(owner.locator('.agent-cursor').filter({ hasText: 'Audit Guest' })).toBeVisible();
  await direct.locator('summary').click();
  await expect(direct.locator('details p')).toHaveText([
    'Edited · Direct client result',
    'Read · Untouched control',
    'Read · Field notes',
  ]);
  await capture(owner, 'direct-receipt');
  await button(owner, 'Close sessions').click();
  const made = await independent('canvas_create_board', { name: 'Agent authoring', requestId: crypto.randomUUID() });
  expect(made.data, made.error).toMatchObject({ name: 'Agent authoring', boardId: expect.any(String) });
  const authoringBoard = made.data.boardId;
  const libraryCall = async (operation: string, args: object) =>
    independent('canvas_manage_library', { operation, ...args });
  const copy = await libraryCall('copy-board', {
    boardId: authoringBoard,
    name: 'Disposable copy',
    requestId: crypto.randomUUID(),
  });
  const copyId = copy.data?.copiedBoardId;
  expect(copyId, copy.error).toBeTruthy();
  for (const [operation, args] of [
    ['rename-board', { name: 'Field log' }],
    ['move-board', { path: 'Specimens' }],
    ['pin-board', {}],
  ] as const)
    expect((await libraryCall(operation, { boardId: copyId, ...args })).data?.ok).toBe(true);
  expect((await libraryCall('delete-board', { boardId: copyId })).error).toContain('confirm');
  expect((await libraryCall('list', {})).data.boards).toContainEqual(
    expect.objectContaining({ id: copyId, name: 'Field log', folder: 'Specimens', pinned: true }),
  );
  expect(
    (await libraryCall('delete-board', { boardId: copyId, confirmName: 'Field log' })).data.boards,
  ).not.toContainEqual(expect.objectContaining({ id: copyId }));
  await owner.goto(`${origin}/?board=${authoringBoard}`);
  const taskId = (await independent('canvas_get_layout', { boardId: authoringBoard, threadKey: crypto.randomUUID() }))
    .data.sessionId;
  const agent = (name: string, args: object = {}) => independent(name, { sessionId: taskId, ...args });
  const edit = async (operation: string, args: object) =>
    agent('canvas_edit_board', {
      operation,
      args,
      expectedBoardRevision: (await agent('canvas_get_layout')).data.revision,
      requestId: crypto.randomUUID(),
    });
  const page = await edit('node.add', {
    type: 'webpage',
    title: 'Public reference',
    url: 'https://example.com/',
    position: { x: 80, y: 100 },
    size: { width: 530, height: 430 },
  });
  expect(page.data?.nodeId, page.error).toBeTruthy();
  await expect(
    owner.locator(`[data-node-id="${page.data.nodeId}"] a[href="https://example.com/"]`).first(),
  ).toBeAttached();
  const retarget = await agent('canvas_edit_board', {
    operation: 'node.update',
    args: { id: page.data.nodeId, url: 'https://example.org/' },
    expectedContentRevision: (await agent('canvas_get_layout', { id: page.data.nodeId })).data.contentRevision,
    requestId: crypto.randomUUID(),
  });
  expect(retarget.data, retarget.error).toBeTruthy();
  await expect(
    owner.locator(`[data-node-id="${page.data.nodeId}"] a[href="https://example.org/"]`).first(),
  ).toBeVisible();
  await owner
    .locator(`.canvas-node[data-node-id="${page.data.nodeId}"]`)
    .screenshot({ path: `${out}/retargeted-webpage.png` });
  expect((await edit('node.add', { type: 'webpage', url: 'file:///document.txt' })).error).toContain('http(s)');
  expect((await edit('node.add', { type: 'webpage', url: 'http://localhost/' })).error).toContain('public HTTP(S)');
  expect((await edit('node.add', { type: 'checklist', position: { x: 45, y: 99 } })).error).toContain('markdown');
  const list = (
    await edit('node.add', {
      type: 'markdown',
      title: 'Review checklist',
      content: '- [ ] Review',
      position: { x: 1684, y: 1850 },
      size: { width: 580, height: 350 },
    })
  ).data.nodeId;
  expect((await agent('canvas_get_layout', { id: list })).data).toMatchObject({
    position: { x: 1684, y: 1850 },
    size: { width: 580, height: 350 },
  });
  for (const fields of [{ position: { x: 56, y: 99 } }, { x: 56, y: 99 }])
    expect((await edit('node.update', { id: list, ...fields })).error).toContain('canvas.apply-updates');
  expect(
    (
      await edit('canvas.apply-updates', {
        updates: [
          { id: list, position: { x: 90, y: 2800 } },
          { id: page.data.nodeId, position: { x: 3000, y: 560 } },
        ],
      })
    ).data.applied,
  ).toBe(2);
  const latestTrail = async () =>
    (await (await owner.request.get(`${origin}/agent/presence?board=${authoringBoard}`)).json()).cursors.find(
      (c: { sessionId: string }) => c.sessionId === taskId,
    ).trail.points;
  expect(await latestTrail()).toEqual([
    { x: 380, y: 2975 },
    { x: 3265, y: 775 },
  ]);
  const authoringTouches = async () =>
    (await (await owner.request.get(`${origin}/agent/sessions?board=${authoringBoard}`)).json()).sessions.find(
      (r: { sessionId: string }) => r.sessionId === taskId,
    ).visibleTouches;
  // The move must refresh both named touches ahead of the board read that obtained its revision.
  expect((await authoringTouches()).slice(0, 2)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'edit', title: 'Review checklist' }),
      expect.objectContaining({ kind: 'edit', title: 'Public reference' }),
    ]),
  );
  expect((await agent('canvas_get_layout', { id: list })).data.position).toEqual({ x: 90, y: 2800 });
  const points = [
    { x: 180, y: 320 },
    { x: 480, y: 110 },
    { x: 820, y: 320 },
  ];
  expect((await edit('annotation.add', { points, title: 'Test arrow' })).error).toContain('Use label');
  const drawingContext = await browser.newContext({
    storageState: await owner.context().storageState(),
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: work, size: { width: 1440, height: 900 } },
  });
  try {
    const tab = await drawingContext.newPage();
    await tab.goto(owner.url());
    const cursor = tab.locator(`.agent-cursor[data-session-id="${taskId}"]`);
    await expect(cursor).toBeAttached();
    await tab.bringToFront();
    const initialScale = await tab
      .locator('.canvas-world')
      .evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
    // Both ends have y=320. A straight glide to the last point misses the bend entirely.
    const following = cursor.evaluate(
      (el, scale) =>
        new Promise<{ bent: boolean; zoomed: boolean; finished: boolean; maxGap: number }>((resolve) => {
          const deadline = performance.now() + 7000;
          const motion = { bent: false, zoomed: false, finished: false, maxGap: 0 };
          function frame() {
            const path = document.querySelector<SVGPathElement>('.annotation-layer path');
            if (path) {
              const visible = path.getTotalLength() - (parseFloat(getComputedStyle(path).strokeDashoffset) || 0);
              const point = path.getPointAtLength(visible);
              if (path.style.strokeDasharray) {
                const matrix = path.getScreenCTM()!;
                const screen = point.matrixTransform(matrix);
                const tip = el.querySelector('svg')!.getBoundingClientRect();
                motion.maxGap = Math.max(motion.maxGap, Math.hypot(tip.x - screen.x, tip.y - screen.y));
                if (matrix.a > scale) motion.zoomed = true;
                if (Math.abs(point.x - 480) < 70 && point.y < 160) motion.bent = true;
              } else if (motion.bent && Math.abs(point.x - 820) < 2 && Math.abs(point.y - 320) < 2) {
                motion.finished = true;
                return resolve(motion);
              }
            }
            if (performance.now() > deadline) return resolve(motion);
            requestAnimationFrame(frame);
          }
          frame();
        }),
      initialScale,
    );
    const drawing = await edit('annotation.add', { points, label: 'Test arrow' });
    expect(drawing.data?.id, drawing.error).toBeTruthy();
    await tab.mouse.move(480, 210);
    await tab.mouse.wheel(0, -60);
    const motion = await following;
    console.log('Drawing during zoom:', motion);
    expect(motion).toMatchObject({ bent: true, zoomed: true, finished: true });
    expect(motion.maxGap).toBeLessThanOrEqual(1);
    await expect(tab.locator('.annotation-layer path')).toBeInViewport();
    const shaft = [
      { x: 690, y: 130 },
      { x: 635, y: 171 },
      { x: 570, y: 218 },
      { x: 470, y: 245 },
      { x: 340, y: 250 },
    ];
    for (const n of [2, 3, 4, 5]) {
      const result = await edit('annotation.update', {
        id: drawing.data.id,
        points: shaft.slice(0, n),
        color: '#92dcff',
        width: 6,
      });
      expect(result.data?.id, result.error).toBe(drawing.data.id);
      const end = shaft[n - 1]!;
      await expect(tab.locator('.annotation-layer path').first()).toHaveAttribute(
        'd',
        new RegExp(` ${end.x} ${end.y}$`),
      );
      await expect
        .poll(() =>
          cursor.evaluate((el) => {
            const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
            return [m.e, m.f, getComputedStyle(el).transitionDuration];
          }),
        )
        .toEqual([end.x, end.y, '0s']);
    }
    expect(
      (
        await edit('annotation.add', {
          points: [
            { x: 376, y: 230 },
            { x: 340, y: 250 },
            { x: 377, y: 266 },
          ],
          color: '#92dcff',
          width: 6,
          label: 'Arrowhead',
        })
      ).data.id,
    ).toBeTruthy();
    expect(
      (
        await edit('annotation.add', {
          type: 'text',
          text: 'Review here',
          points: [{ x: 365, y: 315 }],
          color: '#92dcff',
          width: 22,
        })
      ).data.id,
    ).toBeTruthy();
    const ink = tab.locator('.annotation-layer path');
    await expect(ink.first()).toHaveAttribute('d', / C /);
    await expect(ink.nth(1)).toHaveAttribute('d', /^M [^C]+$/);
    await expect(tab.locator('.annotation-layer text')).toHaveText('Review here');
    const chip = cursor.locator('.agent-cursor-chip');
    await expect(chip).toBeVisible();
    await expect
      .poll(() =>
        chip.evaluate((el) => {
          const a = el.getBoundingClientRect(),
            b = document.querySelector('.annotation-layer text')!.getBoundingClientRect();
          return a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left;
        }),
      )
      .toBe(true);
    await tab.screenshot({ path: `${out}/annotation-label.png` });
    await tab.reload();
    await expect(tab.locator('.annotation-layer text')).toHaveText('Review here');
    const d = await ink.first().getAttribute('d');
    // Park the agent on its reference card so its presence label doesn't cover the finished note.
    await agent('canvas_get_layout', { id: list });
    await expect(cursor).not.toBeInViewport();
    const box = (await ink.first().boundingBox())!;
    await tab.screenshot({
      path: `${out}/smooth-arrow.png`,
      clip: { x: box.x - 18, y: box.y - 20, width: box.width + 50, height: box.height + 112 },
    });
    const download = tab.waitForEvent('download');
    await action(tab, 'Export');
    const html = `${work}/ink-export.html`;
    await (await download).saveAs(html);
    await tab.goto(pathToFileURL(html).href);
    await expect(tab.locator('#edges path').first()).toHaveAttribute('d', d!);
    await expect(tab.locator('#edges text')).toContainText('Review here');
    const video = tab.video()!;
    await tab.close();
    await video.saveAs(`${out}/oauth-drawing-cursor.webm`);
  } finally {
    await drawingContext.close();
  }
  expect(
    (await edit('edge.add', { type: 'references', from: list, to: page.data.nodeId, label: 'Review source' })).data.id,
  ).toBeTruthy();
  expect(await latestTrail()).toEqual([
    { x: 380, y: 2975 },
    { x: 3265, y: 775 },
  ]);
  expect((await edit('node.remove', { id: list })).data.ok).toBe(true);
  const payload = { ...uploadArgs, boardId: authoringBoard, name: 'field-report.txt', requestId: crypto.randomUUID() };
  const file = (await agent('canvas_upload_file', payload)).data;
  expect(file.import.status).toBe('attached');
  expect((await agent('canvas_upload_file', payload)).data.nodeId).toBe(file.nodeId);
  for (const [fields, reason] of [
    [{ base64: '%%%%' }, 'base64'],
    [{ name: 'folder/file.txt' }, 'path separators'],
    [{ name: 'control\u0085name.txt' }, 'control characters'],
    [{ name: 'x.pdf' }, 'matching contents'],
    [{ base64: Buffer.alloc(256 * 1024 + 1).toString('base64') }, '256 KiB'],
  ] as const)
    expect(
      (await agent('canvas_upload_file', { ...payload, ...fields, requestId: crypto.randomUUID() })).error,
    ).toContain(reason);
  expect((await agent('canvas_read_attachment', { id: file.nodeId })).error).toContain('request import');
  const fileCard = owner.locator(`.canvas-node[data-node-id="${file.nodeId}"]`);
  await expect(fileCard).toContainText('field-report.txt');
  await fileCard.getByRole('button', { name: 'Ask agent to import' }).click();
  await expect(fileCard).toContainText('Waiting for agent');
  expect((await agent('canvas_list_imports')).data).toContainEqual(expect.objectContaining({ id: file.import.id }));
  expect((await agent('canvas_read_attachment', { id: file.nodeId })).data.base64).toBe(payload.base64);
  expect(
    (
      await agent('canvas_submit_import', {
        id: file.import.id,
        sections: [{ title: 'Extracted report', markdown: 'One observation' }],
        agentDescription: 'UTF-8',
        requestId: crypto.randomUUID(),
      })
    ).data.import.status,
  ).toBe('drafted');
  await fileCard.getByRole('button', { name: /Review Markdown/ }).click();
  await owner
    .getByRole('dialog', { name: 'Review imported Markdown' })
    .getByRole('button', { name: 'Add to board' })
    .click();
  await expect(owner.locator('.canvas-node').filter({ hasText: 'Extracted report' }).first()).toBeAttached();
  await owner.reload();
  await expect(fileCard).toContainText('Markdown added');
  expect((await agent('canvas_get_layout', { id: file.nodeId })).data.attachmentId).toBe(file.attachment.id);
  await expect(fileCard.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
  const promptId = (
    await edit('node.add', {
      type: 'prompt',
      title: 'InkQA prompt',
      content: 'First prompt',
      position: { x: 65, y: 470 },
    })
  ).data.nodeId;
  expect((await agent('canvas_get_layout', { id: promptId })).data.content).toContain('First prompt');
  await expect(owner.locator(`[data-node-id="${promptId}"] textarea`).first()).toHaveValue('First prompt');
  const composer = owner.locator(`[data-node-id="${promptId}"] textarea`).first();
  await edit('node.update', { id: promptId, content: 'Revised question' });
  await expect(composer).toHaveValue('Revised question');
  await owner.locator(`.canvas-node[data-node-id="${promptId}"]`).screenshot({ path: `${out}/revised-prompt.png` });
  await composer.fill('Unsent local question');
  await edit('node.update', { id: promptId, content: 'Second revision' });
  await expect
    .poll(async () => (await agent('canvas_get_layout', { id: promptId })).data.content)
    .toBe('Second revision');
  await expect(composer).toHaveValue('Unsent local question');
  const link = (await edit('node.add', { type: 'board', title: 'InkQA board', data: { boardId: authoringBoard } })).data
    .nodeId;
  expect((await agent('canvas_get_layout', { id: link })).data).toMatchObject({
    title: 'InkQA board',
    links: [{ id: authoringBoard, name: 'Agent authoring' }],
  });
  const beforeGroup = (await agent('canvas_get_layout')).data;
  const count = beforeGroup.nodes.length;
  const countLabel = owner.locator(`[data-node-id="${link}"] .board-node-meta`).first();
  await expect(countLabel).toHaveText(`Board · ${count} cards`);
  await expect(countLabel).toBeInViewport({ ratio: 1 });
  await owner.locator(`.canvas-node[data-node-id="${link}"]`).screenshot({ path: `${out}/live-board-count.png` });
  const context = (await edit('node.add', { type: 'context', content: 'Only the crew brief' })).data.nodeId;
  const group = await edit('group.create', { title: 'Crew', childIds: [context] });
  expect(group.data, group.error).toBeTruthy();
  const grouped = (await agent('canvas_get_layout', { id: context })).data;
  expect(grouped.display.parentGroup).toBeTruthy();
  expect(grouped.content).toBe('Only the crew brief');
  // Layout writes (including browser auto-fit) invalidate structural edit preconditions.
  const stale = await agent('canvas_edit_board', {
    operation: 'node.remove',
    args: { id: promptId },
    expectedBoardRevision: beforeGroup.revision,
    requestId: crypto.randomUUID(),
  });
  expect(stale.error).toContain('Board changed. Refresh before retrying.');
  for (const id of [promptId, link]) {
    let removed = id === promptId ? stale : await edit('node.remove', { id });
    for (let i = 0; i < 3 && removed.error?.includes('Board changed. Refresh before retrying.'); i++)
      removed = await edit('node.remove', { id });
    expect(removed.data?.ok, `node.remove ${id} (${removed.status}): ${removed.error}`).toBe(true);
  }
  const touches = await authoringTouches();
  for (const title of ['InkQA prompt', 'InkQA board'])
    for (const kind of ['edit', 'read', 'delete'])
      expect(touches).toContainEqual(expect.objectContaining({ kind, title }));
  for (const [kind, title] of [
    ['edit', 'Public reference'],
    ['edit', 'Review checklist'],
    ['delete', 'Review checklist'],
    ['edit', 'Drawing: Test arrow'],
    ['edit', 'Relation: Review source'],
    ['read', 'Requested import: field-report.txt'],
    ['edit', 'Import draft: field-report.txt'],
  ])
    expect(touches).toContainEqual(expect.objectContaining({ kind, title }));
  expect((await agent('canvas_session', { action: 'end' })).data.ok).toBe(true);
  await owner.locator('.task-chip').click();
  await button(owner, 'Sessions & setup').click();
  await owner.getByText(/^Past sessions \(/).click();
  await owner.locator('article summary').click();
  await expect(owner.locator('article details')).toContainText('Deleted · Review checklist');
  await capture(owner, 'oauth-authoring-receipt');
  await owner.goto(url);
  console.log(
    'OAuth native webpage, five edit shapes, named receipts and original file to human-requested draft passed',
  );
  await access(owner);
  await button(owner, 'Connections').click();
  const mine = owner.locator('.share-row').filter({ hasText: 'Owner' }).filter({ hasText: 'active' });
  await mine.getByRole('button', { name: 'Disconnect' }).click();
  await button(owner, 'Confirm').click();
  await expect(mine).toHaveCount(0);
  expect((await independent('canvas_list_boards')).status).toBe(401);
  expect((await renewed('canvas_list_boards')).data).toContainEqual(expect.objectContaining({ id: board }));
  await button(owner, 'People').click();
  await owner.locator('.share-row').filter({ has: role }).getByRole('button', { name: 'Remove' }).click();
  await button(owner, 'Confirm').click();
  await expect(guest.getByText('Board unavailable.', { exact: true })).toBeVisible();
  const revoked = await renewed('canvas_get_layout', { boardId: board, id });
  expect(revoked.data).toBeNull();
  if (revoked.status === 200) expect(revoked.error).toContain('Session unavailable');
  else expect([401, 403]).toContain(revoked.status);
  console.log('Live role transitions, client disconnect, both agent switches and grant removal passed');

  for (const [provider, clientId] of [
    ['GitHub Copilot', 'https://github.com/copilot/cli/client-metadata.json'],
    ['Claude Code', 'https://claude.ai/oauth/claude-code-client-metadata'],
    ['Claude (web/desktop)', 'https://claude.ai/oauth/mcp-oauth-client-metadata'],
    ['ChatGPT', 'https://chatgpt.com/oauth/client.json'],
  ] as const) {
    const auditBoard = (await (await post(owner, '/api/canvas/boards', { name: `${provider} task` })).json()).board.id;
    await owner.setViewportSize({ width: 1440, height: 900 });
    await owner.goto(`${origin}/?board=${auditBoard}`);
    // The owner disconnected Amp above and disconnects Copilot at the end of its case.
    // Without an active connection the top-bar button opens setup directly.
    if (provider === 'GitHub Copilot' || provider === 'Claude Code') await button(owner, 'Connect agent').click();
    else {
      await button(owner, 'New task').click();
      await button(owner, 'Sessions & setup').click();
    }
    await panel.getByLabel('Client').selectOption(provider);
    await expect(panel.getByText('Connect MCP')).toBeVisible();
    await capture(owner, `setup-${provider === 'Claude Code' ? 'claude-code' : clientId.split('/')[2]}`);
    if (provider === 'GitHub Copilot') {
      await panel.getByText('Use VS Code or Copilot CLI').click();
      const href = await panel.getByRole('link', { name: /Connect in VS Code/ }).getAttribute('href');
      expect(JSON.parse(decodeURIComponent(href!.split('?')[1]!))).toMatchObject({
        name: 'pmx-canvas',
        type: 'http',
        url: `${origin}/mcp`,
        oauth: { clientId },
      });
      await button(owner, 'Copy setup command').click();
      await clipboard(owner).toBe(`copilot mcp add --transport http pmx-canvas ${origin}/mcp`);
      await capture(owner, 'copilot-other-setups');
    } else if (provider === 'Claude (web/desktop)') {
      const href = new URL((await panel.getByRole('link', { name: /Connect in Claude/ }).getAttribute('href'))!);
      expect(href.searchParams.get('connectorUrl')).toBe(`${origin}/mcp`);
    } else if (provider !== 'ChatGPT') {
      await button(owner, 'Copy setup command').click();
      await expect(panel.getByText('Command copied.')).toBeVisible();
      await clipboard(owner).toBe(
        `claude mcp add --transport http pmx-canvas ${origin}/mcp && claude mcp login pmx-canvas`,
      );
    }
    const cli = provider === 'GitHub Copilot' ? await connect(owner, clientId) : null;
    const call = cli
      ? await connect(owner, 'https://github.com/copilot/desktop/client-metadata.json', 'github-app://oauth/callback')
      : await connect(provider === 'ChatGPT' ? await open('Owner') : owner, clientId);
    const vsCode =
      provider === 'GitHub Copilot'
        ? await connect(owner, 'https://vscode.dev/oauth/client-metadata.json', 'https://vscode.dev/redirect')
        : null;
    await button(owner, 'Close sessions').click();
    const { id } = await (
      await post(
        owner,
        '/api/canvas/node',
        { type: 'markdown', title: provider, content: 'Input', x: 140, y: 100 },
        { 'x-pmx-board': auditBoard },
      )
    ).json();
    await owner.locator(`[data-node-id="${id}"] .node-type-icon`).first().click();
    await button(owner, 'Start agent').click();
    const composer = owner.getByRole('dialog', { name: 'New task' });
    await composer.getByLabel('Client').selectOption(provider);
    await expect(composer.getByRole('button', { name: /Selected cards · 1/ })).toBeVisible();
    await composer.getByLabel('Task', { exact: true }).fill('Review the selected card');
    if (provider === 'GitHub Copilot')
      await owner
        .context()
        .route('https://github.com/copilot/app/launch?*', (route) =>
          route.fulfill({ body: 'Native launcher fixture' }),
        );
    // The previous client's handoff has the same shape. Clear it so the wait below cannot accept it.
    await owner.evaluate(() => navigator.clipboard.writeText(''));
    await button(owner, `Start task in ${provider}`).click();
    if (provider === 'GitHub Copilot') {
      await owner.bringToFront();
      await button(owner, 'New task').click();
      await button(owner, 'Sessions & setup').click();
      await button(owner, 'Details and End').click();
    }
    await button(owner, 'Copy handoff').click();
    if (provider !== 'GitHub Copilot') {
      await button(owner, 'New task').click();
      await button(owner, 'Sessions & setup').click();
    }
    await clipboard(owner).toMatch(/action join and sessionId [\w-]+/);
    const sessionId = /action join and sessionId ([\w-]+)/.exec(
      await owner.evaluate(() => navigator.clipboard.readText()),
    )![1];
    if (provider === 'GitHub Copilot') {
      const href = (await panel.getByRole('link', { name: 'Open GitHub Copilot' }).getAttribute('href'))!;
      const appLink = new URL(new URL(href).searchParams.get('open')!);
      expect(`${appLink.protocol}//${appLink.host}${appLink.pathname}`).toBe('ghapp://session/new');
      expect(appLink.searchParams.get('prompt')).toContain(`action join and sessionId ${sessionId}`);
      expect(href).not.toContain('Review');
      await expect
        .poll(() =>
          owner
            .context()
            .pages()
            .some((p) => p.url() === href),
        )
        .toBe(true);
      await capture(owner, 'copilot-app-handoff');
    }
    const joined = await call('canvas_session', { action: 'join', sessionId });
    if (cli) expect((await cli('canvas_session', { action: 'join', sessionId })).data.selected).toMatchObject([{ id }]);
    if (vsCode)
      expect((await vsCode('canvas_session', { action: 'join', sessionId })).data.selected).toMatchObject([{ id }]);
    expect(joined.error, provider).toBeUndefined();
    expect(joined.data).toMatchObject({ instruction: 'Review the selected card', selected: [{ id }] });
    const card = (await call('canvas_get_layout', { sessionId, id })).data;
    expect(card.id).toBe(id);
    await post(owner, '/agent/steer', {
      boardId: auditBoard,
      provider,
      requestId: crypto.randomUUID(),
      message: 'Update this card',
    });
    const [message] = (await call('canvas_steering', { action: 'claim', sessionId })).data;
    expect(message.message).toBe('Update this card');
    expect(
      (
        await call('canvas_edit_board', {
          sessionId,
          operation: 'node.update',
          expectedContentRevision: card.contentRevision,
          requestId: crypto.randomUUID(),
          args: { id, content: 'Reviewed' },
        })
      ).data.ok,
    ).toBe(true);
    expect((await call('canvas_steering', { sessionId, action: 'mark', id: message.id })).data.acknowledged).toBe(true);
    await expect(owner.locator('.top-bar .agent-chip')).toContainText(provider);
    expect((await call('canvas_session', { action: 'end', sessionId })).data.ok).toBe(true);
    const receipt = (
      await (await owner.request.get(`${origin}/agent/sessions?board=${auditBoard}`)).json()
    ).sessions.find((s: { sessionId: string }) => s.sessionId === sessionId);
    expect(receipt.visibleTouches).toContainEqual(expect.objectContaining({ kind: 'edit', node: id }));
    if (vsCode) {
      await button(owner, 'Manage').click();
      const connection = owner.locator('.share-row').filter({ hasText: 'GitHub Copilot' });
      await expect(connection).toHaveCount(1);
      await connection.getByRole('button', { name: 'Disconnect' }).click();
      await button(owner, 'Confirm').click();
      expect((await call('canvas_list_boards')).status).toBe(401);
      expect((await cli!('canvas_list_boards')).status).toBe(401);
      expect((await vsCode('canvas_list_boards')).status).toBe(401);
      await button(owner, 'Close access').click();
    } else await button(owner, 'Close sessions').click();
  }
  const fiveBoard = (await (await post(owner, '/api/canvas/boards', { name: 'Five concurrent tasks' })).json()).board
    .id;
  const tasks = [];
  for (const [i, card] of cursorCards.entries()) {
    const name = ['Owner', 'Morgan', 'Casey', 'Robin', 'Jamie'][i]!;
    const role = ['owner', 'edit', 'comment', 'read', 'read'][i]!;
    const member = i === 0 ? owner : await open(name);
    if (i) {
      const invite = await post(owner, '/owner/access', {
        action: 'invite',
        scope: `board:${fiveBoard}`,
        level: role,
        days: '1',
        agents: 'yes',
      });
      await member.goto((await invite.json()).url);
      await button(member, 'Close access').click();
      await expect(member.locator('html')).toHaveAttribute('data-board-role', role);
    }
    const provider = ['Amp', 'GitHub Copilot', 'Claude Code', 'ChatGPT', 'Claude (web/desktop)'][i]!;
    const client = await connect(
      member,
      [
        'amp-cli',
        'https://github.com/copilot/cli/client-metadata.json',
        'claude-code',
        'https://chatgpt.com/oauth/client.json',
        'https://claude.ai/oauth/mcp-oauth-client-metadata',
      ][i],
    );
    const connection = (await (await member.request.get(`${origin}/access?format=json`)).json()).connections.find(
      (c: { mine: boolean; clientLabel: string; state: string }) =>
        c.mine && c.clientLabel === provider && c.state === 'active',
    );
    const { id } = await (await post(owner, '/api/canvas/node', card, { 'x-pmx-board': fiveBoard })).json();
    const { sessionId } = await (
      await post(member, '/agent/sessions', {
        boardId: fiveBoard,
        provider,
        connectionId: connection.id,
        instruction: `Private handoff: ${card.title}`,
        scope: i < 3 ? 'selected' : 'board',
        selectedNodeIds: i < 3 ? [id] : [],
        requestId: crypto.randomUUID(),
      })
    ).json();
    tasks.push({ id, sessionId, client, member, role, label: `${provider} · Audit ${name}` });
  }
  const five = await browser.newContext({
    storageState: await owner.context().storageState(),
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 844 },
    recordVideo: { dir: work, size: { width: 1440, height: 844 } },
  });
  try {
    const zoom = await five.newPage();
    await zoom.goto(`${origin}/?board=${fiveBoard}`);
    await expect(zoom.locator('.task-chip')).toBeVisible();
    await expect(zoom.locator('.agent-chip')).toHaveCount(0);
    for (const { sessionId, client } of tasks)
      expect((await client('canvas_session', { sessionId, action: 'join' })).error).toBeUndefined();
    const onCard = tasks.slice(0, 3).map((t) => t.sessionId);
    for (const { sessionId, client } of tasks.slice(0, 3))
      expect((await client('canvas_get_layout', { sessionId, id: tasks[0]!.id })).error).toBeUndefined();
    const error = await checkCursorZoom(
      zoom,
      tasks[0]!.id,
      onCard,
      tasks.slice(3).map((t) => t.sessionId),
    );
    // Even a fast run must pan after the dock has settled, before the next read wakes it.
    const parked = zoom.locator('.agent-cursor[data-corner].phase-idle');
    await expect(parked).toHaveCount(2, { timeout: 7000 });
    const before = await parked.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x));
    const world = zoom.locator('.canvas-world');
    const camera = await world.evaluate((el) => getComputedStyle(el).transform);
    await zoom.mouse.move(800, 420);
    await zoom.mouse.wheel(60, 0);
    await expect.poll(() => world.evaluate((el) => getComputedStyle(el).transform)).not.toBe(camera);
    for (const [i, x] of before.entries()) {
      await expect(parked.nth(i)).toBeHidden();
      expect(Math.abs((await parked.nth(i).evaluate((el) => el.getBoundingClientRect().x)) - x)).toBeLessThan(1);
    }
    const zoomVideo = zoom.video()!;
    await zoom.close();
    await zoomVideo.saveAs(`${out}/cursor-zoom.webm`);
    console.log('Maximum cursor anchor drift during zoom and pan (CSS px):', error);
    expect(error).toBeLessThan(1);
    const page = await five.newPage();
    await page.goto(`${origin}/?board=${fiveBoard}`);
    // Session status keeps the connection alive, but only actual reads should show Reading.
    const readCards = () =>
      Promise.all(
        tasks.map(async ({ id, sessionId, client }) => {
          expect((await client('canvas_get_layout', { sessionId, id })).data.id).toBe(id);
        }),
      );
    for (const t of tasks.slice(0, 4)) {
      expect((await t.client('canvas_session', { sessionId: t.sessionId, action: 'status' })).data.state).toBe(
        'connected',
      );
      const observer = t.role === 'owner' ? page : t.member;
      for (const width of [390, 1440, 2560]) {
        await readCards();
        await observer.setViewportSize({ width, height: 844 });
        const count = observer.getByRole('button', { name: 'Show all 5 agents on this board' });
        await expect(count).toBeInViewport({ ratio: 1 });
        await expect(observer.getByRole('button', { name: /^Account:/ })).toBeInViewport({ ratio: 1 });
        if (width > 390) await expect(observer.locator('.agent-chip-who:visible')).toHaveCount(3);
        const rect = (await count.boundingBox())!;
        await observer.mouse.move(rect.x + rect.width + 48, rect.y + rect.height / 2);
        await observer.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 12 });
        await count.click();
        const list = observer.getByRole('dialog', { name: 'Agents on this board' });
        await expect(list).not.toContainText('Private handoff');
        for (const { label } of tasks)
          await expect(list.getByText(`${label} · Reading`, { exact: true })).toBeInViewport({ ratio: 1 });
        await capture(observer, `roster-${t.role}-${width}`);
        await observer.keyboard.press('Escape');
        await expect(list).toBeHidden();
      }
    }
    await readCards();
    await checkCursorLabels(
      page,
      tasks.map((t) => t.sessionId),
      async (width) => {
        await readCards();
        await capture(page, `five-hosted-${width}`);
      },
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press('f');
    await page.waitForTimeout(700);
    // Keep the handoffs live while the five agents trade cards in the recording.
    for (const step of [1, 2, 0]) {
      await Promise.all(
        tasks.map(async ({ sessionId, client }, i) => {
          const target = tasks[(i + step) % tasks.length]!.id;
          expect((await client('canvas_get_layout', { sessionId, id: target })).data.id).toBe(target);
        }),
      );
      await page.waitForTimeout(750);
    }
    await page.getByRole('button', { name: 'Show all 5 agents on this board' }).click();
    for (const [i, { client, sessionId, label }] of tasks.entries()) {
      expect((await client('canvas_session', { sessionId, action: 'end' })).data.ok).toBe(true);
      await expect(page.locator('.agent-session-popover-head, .agent-chip-who').filter({ hasText: label })).toHaveCount(
        0,
      );
      if (i < 3)
        await expect(page.getByRole('button', { name: `Show all ${4 - i} agents on this board` })).toBeVisible();
    }
    await expect(page.locator('.top-bar .agent-chip')).toHaveCount(0);
    await expect(page.locator('.task-chip')).toBeVisible();
    const video = page.video()!;
    await page.close();
    await video.saveAs(`${out}/five-hosted.webm`);
  } finally {
    await five.close();
  }
  console.log(
    'Five OAuth clients joined and left live. Four roles saw the roster at 390, 1440 and 2560px; cursor labels cleared the cards and board edges.',
  );
  // Measure one foreground renderer without other role tabs or a video encoder competing for frames.
  for (const ctx of browser.contexts()) if (ctx !== owner.context()) await ctx.close();
  await owner.goto('about:blank');
  const { client } = tasks[0]!;
  const inkBoard = (await (await post(owner, '/api/canvas/boards', { name: 'Live drawing' })).json()).board.id;
  await post(
    owner,
    '/api/canvas/node',
    { type: 'markdown', title: 'Ink study', content: 'Agent and pen strokes', x: 85, y: 70, width: 240, height: 130 },
    { 'x-pmx-board': inkBoard },
  );
  const writer = (await client('canvas_get_layout', { boardId: inkBoard, threadKey: crypto.randomUUID() })).data
    .sessionId;
  const reader = (await client('canvas_get_layout', { boardId: inkBoard, threadKey: crypto.randomUUID() })).data
    .sessionId;
  for (const record of [true, false]) {
    const viewport = { width: 1024, height: 700 };
    const ctx = await browser.newContext({
      viewport,
      storageState: await owner.context().storageState(),
      ignoreHTTPSErrors: true,
      ...(record ? { recordVideo: { dir: work, size: viewport } } : {}),
    });
    const pen = await ctx.newPage();
    await pen.goto(`${origin}/?board=${inkBoard}`);
    const motion = await measureDrawing(pen, writer, async (operation, args) =>
      client('canvas_edit_board', {
        sessionId: writer,
        expectedBoardId: inkBoard,
        expectedBoardRevision: (await client('canvas_get_layout', { sessionId: reader })).data.revision,
        operation,
        args,
        requestId: crypto.randomUUID(),
      }),
    );
    const video = pen.video();
    await ctx.close();
    if (video) await video.saveAs(`${out}/drawing-motion.webm`);
    else {
      expect(motion.maxTipGap).toBeLessThan(1);
      expect(motion.movingFrames).toBeGreaterThan(8);
      expect(motion.stalls).toBeLessThan(motion.frames / 3);
    }
  }
} finally {
  await browser.close();
  web.kill();
  issuer.kill();
  await Promise.all([web.exited, issuer.exited]);
  await front.stop(true);
  await idp.stop(true);
  await callback.stop(true);
}
