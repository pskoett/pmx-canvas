import { chromium, expect, devices, type Page } from '@playwright/test';
import { join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { EncryptJWT } from 'jose';

/** End the person's one session of an agent from its details, after the preview. */
async function endSession(page: Page) {
  const row = page.locator('.session-panel-body > article.task-row').filter({ hasText: 'Started by you' });
  const toggle = row.getByRole('button', { name: 'Details and End' });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await row.getByRole('button', { name: /^(End|Cancel): / }).click();
  await row.getByRole('button', { name: /^(End 1 session( and cancel \d+ messages?)?|Cancel 1 task)$/ }).click();
}

/** Disposable identities only. Both browser contexts talk to the real gate and served JS. */
export async function browserProof(o: {
  base: string;
  origin: string;
  secret: string;
  board: string;
  out: string;
  owner: string;
  card: string;
  call: (name: string, args: object) => Promise<{ status: number; data: unknown }>;
  connectViewer: () => Promise<{ call: (name: string, args: object) => Promise<{ status: number; data: unknown }> }>;
  allowViewer: () => Promise<void>;
  revoke: () => void;
}) {
  mkdirSync(o.out, { recursive: true });
  const browser = await chromium.launch({ headless: false, executablePath: process.env.CHROME_BIN });
  async function open(subject: string, phone = false) {
    const ctx = await browser.newContext(
      phone
        ? devices['iPhone 13']
        : {
            viewport: { width: 1360, height: 820 },
            deviceScaleFactor: 2,
            ...(subject === 'Alex'
              ? { recordVideo: { dir: '.amp/in/orb-backup/session-video', size: { width: 1360, height: 820 } } }
              : {}),
          },
    );
    const cookie = await new EncryptJWT({ sub: subject })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience('__Host-pmx-session')
      .setIssuer(o.origin)
      .setExpirationTime('1h')
      .encrypt(createHash('sha256').update(o.secret).digest());
    await ctx.route(o.origin + '/**', async (route) => {
      const req = route.request(),
        u = new URL(req.url());
      try {
        const res = await fetch(o.base + u.pathname + u.search, {
          method: req.method(),
          headers: { ...req.headers(), cookie: '__Host-pmx-session=' + cookie },
          body: req.postData(),
          redirect: 'manual',
        });
        const headers = Object.fromEntries(res.headers);
        delete headers['content-encoding'];
        delete headers['content-length'];
        const body = Buffer.from(await res.arrayBuffer());
        if (u.pathname === '/canvas/index.js' && !body.equals(readFileSync('dist/canvas/index.js')))
          throw Error('Unexpected served canvas bundle');
        await route.fulfill({ status: res.status, headers, body });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${o.origin}/?board=${o.board}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.task-chip')).toBeVisible();
    return page;
  }
  try {
    const editor = await open('Alex'),
      viewer = await open('Robin', true),
      owner = await open(o.owner);
    await viewer.getByRole('button', { name: 'Connect agent' }).tap();
    await viewer.getByRole('button', { name: 'Request agent access' }).tap();
    await expect(viewer.getByText('Access request pending.')).toBeVisible();
    await viewer.screenshot({ path: join(o.out, 'shared-link-request.png'), animations: 'disabled' });
    await o.allowViewer();
    await expect(viewer.getByRole('link', { name: 'Connect in Amp' })).toHaveAttribute(
      'href',
      /ampcode\.com\/new\?prompt=/,
    );
    await viewer.screenshot({ path: join(o.out, 'shared-link-mobile.png'), animations: 'disabled' });
    await expect(viewer.getByRole('button', { name: 'Copy MCP URL' })).toBeVisible();
    await expect(viewer.getByRole('link', { name: 'Open Amp integrations' })).toBeVisible();
    await viewer.getByLabel('Client', { exact: true }).selectOption('Pi');
    await expect(viewer.getByRole('button', { name: 'Copy setup prompt' })).toBeVisible();
    await viewer.getByText('Connect every Pi session').tap();
    await expect(viewer.getByRole('button', { name: 'Copy MCP URL' })).toBeVisible();
    await viewer.screenshot({ path: join(o.out, 'pi-setup.png'), animations: 'disabled' });
    await viewer.getByLabel('Client', { exact: true }).selectOption('Amp');
    const robin = await o.connectViewer();
    await expect(viewer.getByText('Amp connected', { exact: true })).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Copy board link' })).toBeVisible();
    await viewer.getByLabel('Close sessions').tap();
    const layout = (await robin.call('canvas_get_layout', { boardId: o.board, id: o.card })).data as {
      sessionId: string;
    };
    expect(layout).toMatchObject({ id: o.card });
    expect(
      (
        await robin.call('canvas_comment', {
          boardId: o.board,
          parent: null,
          requestId: crypto.randomUUID(),
          body: 'Viewer comment',
        })
      ).data,
    ).toBeFalsy();
    await expect(viewer.getByLabel('Steer the agent')).toBeVisible();
    await viewer.getByLabel('Steer the agent').fill('Read only.');
    await viewer.getByRole('button', { name: 'Send', exact: true }).tap();
    await expect(viewer.getByRole('status').filter({ hasText: 'Queued for Amp.' })).toBeVisible();
    expect((await robin.call('canvas_steering', { boardId: o.board, action: 'claim' })).data).toMatchObject([
      { message: 'Read only.' },
    ]);
    const listening = robin.call('canvas_steering', { sessionId: layout.sessionId, action: 'claim', timeoutMs: 15000 });
    await expect(viewer.getByLabel('Steer the agent')).toHaveAttribute('placeholder', 'Steer Amp · Listening');
    await viewer.screenshot({ path: join(o.out, 'listening-mobile.png') });
    await viewer.getByLabel('Steer the agent').fill('Check the sources.');
    await viewer.getByRole('button', { name: 'Send', exact: true }).tap();
    expect((await listening).data).toMatchObject([{ message: 'Check the sources.' }]);
    await expect(viewer.getByLabel('Steer the agent')).not.toHaveAttribute('placeholder', /Listening/);
    await viewer.locator('.task-chip').tap();
    await viewer.getByRole('button', { name: 'Sessions & setup' }).tap();
    await endSession(viewer);
    await expect(viewer.getByLabel('Steer the agent')).toHaveCount(0);
    await viewer.getByLabel('Close sessions').tap();
    await editor.bringToFront();
    await editor.mouse.move(560, 40, { steps: 15 });
    await editor.locator('.task-chip').click();
    await expect(editor.getByRole('button', { name: 'Start task in Amp' })).toBeDisabled();
    await editor.getByRole('button', { name: 'Sessions & setup' }).hover();
    await editor.getByRole('button', { name: /Whole board/ }).hover();
    await editor.getByLabel('Task', { exact: true }).fill('Review the field notes.');
    await expect(editor.getByRole('button', { name: 'Start task in Amp' })).toBeEnabled();
    await expect(editor.getByText(/Waiting can use agent turns/)).toBeVisible();
    await editor.screenshot({ path: join(o.out, 'session-compose.png') });
    const started = editor.waitForResponse(
      (r) => r.url().endsWith('/agent/sessions') && r.request().method() === 'POST',
    );
    await editor.context().route('https://ampcode.com/**', (route) => route.fulfill({ body: 'Amp composer boundary' }));
    const popup = editor.waitForEvent('popup');
    await editor.getByRole('button', { name: 'Start task in Amp' }).click();
    const ampTab = await popup;
    await ampTab.waitForURL('https://ampcode.com/new?**');
    const prompt = new URL(ampTab.url()).searchParams.get('prompt');
    expect(prompt).toContain('timeoutMs 900000');
    expect(prompt).toContain('timeoutMs 45000');
    expect(prompt).toContain('listen for follow-ups until End');
    await ampTab.close();
    const { sessionId } = await (await started).json();
    await expect(viewer.locator('.top-bar .agent-chip-who', { hasText: 'Alex' })).toHaveCount(0);
    expect((await o.call('canvas_session', { sessionId, action: 'join' })).status).toBe(200);
    const card = (await o.call('canvas_get_layout', { sessionId, id: o.card })).data as { contentRevision: number };
    await expect(owner.locator('[data-task-focus]')).toBeVisible();
    await expect(viewer.locator(`.canvas-node[data-node-id="${o.card}"]`)).toHaveAttribute(
      'data-task-focus',
      'Amp · Reading',
    );
    await owner.screenshot({ path: join(o.out, 'session-reading.png') });
    expect(
      (
        await o.call('canvas_edit_board', {
          sessionId,
          operation: 'node.update',
          expectedContentRevision: card.contentRevision,
          requestId: crypto.randomUUID(),
          args: {
            id: o.card,
            content: 'Field notes updated after review.',
          },
        })
      ).status,
    ).toBe(200);
    await viewer.locator('.task-chip').click();
    await viewer.getByRole('button', { name: 'Sessions & setup' }).click();
    await expect(viewer.getByLabel('Session', { exact: true })).toContainText('Editing');
    await expect(viewer.getByLabel('Session', { exact: true })).not.toContainText('Review the field notes.');
    await expect(viewer.getByLabel('Steer the agent')).toHaveCount(0);
    await viewer.screenshot({ path: join(o.out, 'session-viewer-mobile.png') });
    await editor.getByLabel('Steer the agent').fill('Check the final paragraph.');
    await editor.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(editor.getByRole('status').filter({ hasText: 'Queued for Amp.' })).toBeVisible();
    await editor.getByRole('button', { name: 'New task', exact: true }).click();
    await editor.getByRole('button', { name: 'Sessions & setup' }).click();
    const toggle = editor.getByRole('button', { name: 'Details and End' });
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    await expect(editor.getByRole('button', { name: 'Copy listening prompt' })).toHaveCount(0);
    const copy = editor.getByRole('button', { name: 'Copy prompt', exact: true });
    await expect(copy).toBeVisible();
    await editor.bringToFront();
    await toggle.hover();
    const button = (await copy.boundingBox())!;
    await editor.mouse.move(button.x + button.width / 2, button.y + button.height / 2, { steps: 24 });
    await editor.screenshot({ path: join(o.out, 'resume.png') });
    const queued = await o.call('canvas_steering', { sessionId, action: 'claim', timeoutMs: 15000 });
    expect(queued.data).toMatchObject([{ message: 'Check the final paragraph.' }]);
    const waiting = o.call('canvas_steering', { sessionId, action: 'claim', timeoutMs: 15000 });
    await expect(editor.locator('.task-state').filter({ hasText: 'Listening' })).toBeVisible();
    await expect(editor.locator('.agent-chip-label').filter({ hasText: 'Listening' })).toBeVisible();
    await expect(copy).toHaveCount(0);
    await editor.screenshot({ path: join(o.out, 'listening.png') });
    await endSession(editor);
    expect((await waiting).status).toBe(403);
    await viewer.getByText(/^Past sessions \(/).click();
    const receipt = viewer
      .locator('article')
      .filter({ hasText: 'Started by Member' })
      .getByText('Session receipt', { exact: false });
    await expect(receipt).toBeVisible();
    await receipt.click();
    await expect(viewer.getByLabel('Session', { exact: true })).toContainText('Edited · Field notes');
    await viewer.screenshot({ path: join(o.out, 'session-receipt.png') });
    o.revoke();
    await expect(viewer.getByText('Board unavailable.', { exact: true })).toBeVisible();
    await expect(viewer.getByText('Edited · Field notes')).toHaveCount(0);
    expect(await viewer.locator('[data-task-focus]').count()).toBe(0);
    const video = editor.video();
    await editor.context().close();
    await video?.saveAs(join(o.out, 'board-session.webm'));
  } finally {
    await browser.close();
  }
}
