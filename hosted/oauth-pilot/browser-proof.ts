import { chromium, expect, devices } from '@playwright/test';
import { join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { EncryptJWT } from 'jose';

/** Disposable identities only. Both browser contexts talk to the real gate and served JS. */
export async function browserProof(o: {
  base: string;
  origin: string;
  secret: string;
  board: string;
  connectionId: string;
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
    await viewer.getByRole('button', { name: 'Connect or use your agent' }).tap();
    await viewer.getByRole('button', { name: 'Request agent access' }).tap();
    await expect(viewer.getByText('Access request pending.')).toBeVisible();
    await viewer.screenshot({ path: join(o.out, 'shared-link-request.png'), animations: 'disabled' });
    await o.allowViewer();
    await expect(viewer.getByRole('link', { name: 'Connect in Amp' })).toHaveAttribute(
      'href',
      /ampcode\.com\/new\?prompt=/,
    );
    await viewer.screenshot({ path: join(o.out, 'shared-link-mobile.png'), animations: 'disabled' });
    await viewer.getByText('Set up manually').tap();
    await expect(viewer.getByLabel('Personal MCP server')).toHaveText(`${o.origin}/mcp`);
    await viewer.getByLabel('Client', { exact: true }).selectOption('Claude Code');
    await expect(viewer.getByRole('button', { name: 'Copy setup command' })).toBeVisible();
    await viewer.screenshot({ path: join(o.out, 'claude-setup-mobile.png'), animations: 'disabled' });
    const robin = await o.connectViewer();
    await expect(viewer.getByText('Your connected client can open this board', { exact: false })).toBeVisible();
    await viewer.getByRole('button', { name: 'Connect another client' }).tap();
    await expect(viewer.getByRole('button', { name: 'Copy setup command' })).toBeVisible();
    await viewer.getByRole('button', { name: 'Use existing connection' }).tap();
    await viewer.getByLabel('Close sessions').tap();
    expect((await robin.call('canvas_get_layout', { boardId: o.board, id: o.card })).data).toMatchObject({
      id: o.card,
    });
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
    await expect(viewer.getByRole('status').filter({ hasText: 'Queued for next turn.' })).toBeVisible();
    expect((await robin.call('canvas_steering', { boardId: o.board, action: 'claim' })).data).toMatchObject([
      { message: 'Read only.' },
    ]);
    await viewer.locator('.task-chip').tap();
    await viewer.getByRole('button', { name: 'End session' }).tap();
    await expect(viewer.getByLabel('Steer the agent')).toHaveCount(0);
    await viewer.getByLabel('Close sessions').tap();
    await editor.mouse.move(560, 40, { steps: 15 });
    await editor.locator('.task-chip').click();
    await expect(editor.getByRole('link', { name: 'Connect in Amp' })).toBeVisible();
    await editor.screenshot({ path: join(o.out, 'session-first-use.png'), animations: 'disabled' });
    await editor.getByLabel('Client', { exact: true }).selectOption('Claude Code');
    await editor.getByLabel('Task', { exact: true }).fill('Review the field notes.');
    await expect(editor.getByRole('button', { name: 'Create session' })).toBeDisabled();
    await editor.getByLabel('Personal connection', { exact: true }).selectOption(o.connectionId);
    await editor.screenshot({ path: join(o.out, 'session-compose.png') });
    const started = editor.waitForResponse(
      (r) => r.url().endsWith('/agent/sessions') && r.request().method() === 'POST',
    );
    await editor.getByRole('button', { name: 'Create session' }).click();
    const { sessionId } = await (await started).json();
    await expect(viewer.locator('.task-chip')).toContainText('Waiting for client');
    expect((await o.call('canvas_session', { sessionId, action: 'join' })).status).toBe(200);
    const card = (await o.call('canvas_get_layout', { sessionId, id: o.card })).data as { contentRevision: number };
    await expect(owner.locator('[data-task-focus]')).toBeVisible();
    await expect(
      viewer.frameLocator('#stage').locator('[data-node-id]').filter({ hasText: 'Claude Code · Reading' }),
    ).toBeVisible();
    await owner.screenshot({ path: join(o.out, 'session-reading.png') });
    expect(
      (
        await o.call('canvas_edit_board', {
          sessionId,
          edit: {
            action: 'text',
            id: o.card,
            expectedContentRevision: card.contentRevision,
            requestId: crypto.randomUUID(),
            content: 'Field notes updated after review.',
          },
        })
      ).status,
    ).toBe(200);
    await viewer.locator('.task-chip').click();
    await expect(viewer.getByLabel('Session', { exact: true })).toContainText('Editing');
    await expect(viewer.getByLabel('Session', { exact: true })).not.toContainText('Review the field notes.');
    await expect(viewer.getByLabel('Steer the agent')).toHaveCount(0);
    await viewer.screenshot({ path: join(o.out, 'session-viewer-mobile.png') });
    await editor.getByLabel('Steer the agent').fill('Check the final paragraph.');
    await editor.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(editor.getByRole('status').filter({ hasText: 'Queued for next turn.' })).toBeVisible();
    await editor.getByRole('button', { name: 'End session' }).click();
    const receipt = viewer
      .locator('article')
      .filter({ hasText: 'Started by Member' })
      .getByText('Session receipt', { exact: false });
    await expect(receipt).toBeVisible();
    await receipt.click();
    await expect(viewer.getByLabel('Session', { exact: true })).toContainText('Edited · Field notes');
    await viewer.screenshot({ path: join(o.out, 'session-receipt.png') });
    o.revoke();
    await expect(viewer.getByText('Board unavailable. Reload to reconnect.')).toBeVisible();
    await expect(viewer.getByText('Edited · Field notes')).toHaveCount(0);
    expect(await viewer.locator('[data-task-focus]').count()).toBe(0);
    const video = editor.video();
    await editor.context().close();
    await video?.saveAs(join(o.out, 'board-session.webm'));
  } finally {
    await browser.close();
  }
}
