import { expect, test, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withBox } from './with-box.js';

// Never retain the single-use invitation, device code or bearer credential in traces.
test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.beforeAll(() => {
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
});
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const account = (p: Page) => p.getByRole('button', { name: /^Account: / });
test('Box Share and Settings dismiss over the canvas and cards', async ({ page }) => {
  await withBox(async ({ origin, boards }) => {
    await page.goto(`${origin}/?board=${boards[1]}`);
    const card = page.getByText('Reading Review', { exact: true });
    await expect(card).toBeInViewport();
    for (const target of [card, page.locator('.canvas-viewport')]) {
      const bounds = (await target.boundingBox())!;
      const x = bounds.x + 5,
        y = bounds.y + 5;
      for (const surface of ['Share', 'Settings', 'Access']) {
        if (surface === 'Share') {
          await btn(page, 'Share').click();
          await page.getByText('Link options').click();
          await page.getByLabel('Expires in').click();
          await page.keyboard.press('End');
          await page.keyboard.press('Enter');
          await expect(page.getByLabel('Expires in')).toHaveValue('30');
        } else if (surface === 'Settings') await btn(page, 'Settings').click();
        else {
          await account(page).click();
          await btn(page, 'People & access').click();
        }
        const open = surface === 'Settings' ? page.getByRole('menu', { name: 'Settings' }) : page.getByRole('dialog');
        await expect(open).toBeVisible();
        const box = (await open.boundingBox())!;
        expect(x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height).toBe(true);
        await page.mouse.click(x, y);
        await expect(open).toBeHidden();
      }
    }
    const trigger = (await btn(page, 'Share').boundingBox())!;
    await btn(page, 'Share').click();
    await expect(btn(page, '1 person')).toBeVisible();
    await page.mouse.click(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2);
    await expect(page.getByRole('dialog')).toBeHidden();
  });
});

test('Box OAuth access: Share on boards and Home in every theme', async ({ page }) => {
  await page.goto('/workbench');
  await expect(btn(page, 'Share')).toHaveCount(0);
  await btn(page, 'Settings').click();
  await expect(page.getByRole('menuitem', { name: 'Theme' })).toBeVisible();
  await expect(page.getByRole('button', { name: /access$/i })).toHaveCount(0);
  await withBox(async ({ origin, boards }) => {
    await page.goto(origin + '/owner/access');
    await expect(page.getByRole('dialog', { name: 'People & access' })).toBeVisible();
    for (const [i, theme] of [
      'harbor',
      'daylight',
      'high-contrast',
      'midnight',
      'sepia',
      'arctic',
      'ember',
      'forest',
      'volt',
    ].entries()) {
      await page.setViewportSize({ width: [1024, 600, 1920][i % 3]!, height: 760 });
      await page.goto(`${origin}/?board=${boards[0]}&theme=${theme}`);
      await expect(page.getByRole('button', { name: /^Board: Research/ })).toBeVisible();
      await btn(page, 'Share').click();
      const dialog = page.getByRole('dialog', { name: 'Share board' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(dialog).toContainText('Research');
      await expect(btn(page, '4 people')).toBeVisible();
      await expect(btn(page, 'Can view')).toHaveAttribute('aria-pressed', 'true');
      await expect(dialog).toContainText('7 days · No agents');
      await expect(btn(page, 'Copy invite link')).toBeInViewport();
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await dialog.screenshot({ path: test.info().outputPath(`theme-${theme}.png`) });
      if (i < 2) await page.screenshot({ path: test.info().outputPath(`board-${theme}.png`) });
      await btn(page, 'Manage connections').click();
      await expect(page.getByRole('heading', { name: 'Connected clients' })).toBeInViewport();
      await expect(page.getByLabel('MCP server URL')).toHaveValue(origin + '/mcp');
      await page.getByRole('dialog').screenshot({ path: test.info().outputPath(`connections-${theme}.png`) });
      await btn(page, 'People').click();
      await expect(page.getByLabel('Access scope')).toHaveValue(`board:${boards[0]}`);
      await expect(page.getByLabel('Role for Alex')).toBeInViewport();
      if (i === 1) await page.screenshot({ path: test.info().outputPath('settings.png') });
      await btn(page, 'Close access').click();
    }
    await page.goto(origin + '/?theme=daylight');
    await btn(page, 'Share').click();
    await expect(page.getByRole('dialog', { name: 'Share workspace' })).toContainText('All boards');
    await page.screenshot({ path: test.info().outputPath('home.png') });
    await btn(page, 'Close access').click();
    await account(page).click();
    await btn(page, 'People & access').click();
    await expect(page.getByRole('button', { name: 'Allow agents' })).toBeVisible();
  }, 'oauth');
});
test('Box account menu opens Access at the top right, and Settings keeps what each role can use', async ({
  page,
  browser,
}) => {
  await withBox(async ({ origin, boards }) => {
    const settings = (p: Page) =>
      p.getByRole('menu', { name: 'Settings' }).locator('[role^=menuitem] .settings-item-label');
    const shot = (p: Page, name: string) => p.screenshot({ path: test.info().outputPath(`${name}.png`) });
    await page.goto(`${origin}/?board=${boards[0]}`);
    for (const width of [1440, 600, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await account(page).click();
      await expect(btn(page, 'Sign out')).toBeInViewport({ ratio: 1 });
      await shot(page, `owner-menu-${width}`);
      await btn(page, 'People & access').click();
      const dialog = page.getByRole('dialog', { name: 'People & access' });
      await expect(dialog.getByLabel('Role for Alex')).toBeVisible();
      await expect(btn(page, 'Sign out')).toBeHidden();
      const at = (await dialog.boundingBox())!;
      const bar = (await page.locator('.top-bar').boundingBox())!;
      expect(at.y).toBeGreaterThanOrEqual(bar.y + bar.height);
      expect(at.x + at.width).toBe(width - 8);
      if (width <= 600) expect(at.x).toBe(8);
      expect(at.y + at.height).toBeLessThanOrEqual(800);
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await shot(page, `owner-access-${width}`);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(account(page)).toBeFocused();
    }
    await page.setViewportSize({ width: 1440, height: 800 });
    // Share hands over to the same dialog, and closing it returns to Share.
    await btn(page, 'Share').click();
    await btn(page, 'Requests').click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.getByRole('dialog', { name: 'People & access' }).getByText('No pending requests.')).toBeVisible();
    await btn(page, 'Close access').click();
    await expect(btn(page, 'Share')).toBeFocused();
    await btn(page, 'Settings').click();
    await expect(settings(page).filter({ hasText: 'Theme' })).toBeVisible();
    await expect(settings(page).filter({ hasText: 'Agent sessions' })).toBeVisible();
    await shot(page, 'owner-settings');

    const context = await browser.newContext({ viewport: { width: 1440, height: 800 } });
    try {
      await context.addCookies([{ url: origin, name: 'fixture-subject', value: 'Alex' }]);
      const alex = await context.newPage();
      const role = async (level: string) => {
        await admin(page, origin, 'People', boards[0]);
        await page.getByLabel('Role for Alex').selectOption(level);
        await expect(page.getByRole('dialog').getByRole('status')).toContainText('Role saved');
        // An open board reloads itself with its new role.
        await expect(alex.locator('html')).toHaveAttribute('data-board-role', level);
      };
      await alex.goto(`${origin}/?board=${boards[0]}`);
      await expect(alex.getByRole('button', { name: /^Board: Research/ })).toBeVisible();
      await role('edit');
      await btn(alex, 'Settings').click();
      await expect(settings(alex).filter({ hasText: 'Snapshots' })).toBeVisible();
      await expect(settings(alex).filter({ hasText: /Theme|Agent sessions|Knowledge/ })).toHaveCount(0);
      await alex.keyboard.press('Escape');
      await alex.getByRole('button', { name: /^Search & commands/ }).click();
      await alex.getByLabel('Search cards, run actions, jump to').fill('theme');
      await expect(alex.getByText(/^Theme: /)).toHaveCount(0);
      await role('read');
      await btn(alex, 'Settings').click();
      await expect(settings(alex)).toHaveText(['Version & updates', 'Minimap', 'Keyboard shortcuts', 'Send feedback']);
      await shot(alex, 'reader-settings');
      await alex.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
      const shortcuts = alex.locator('.shortcut-overlay');
      await expect(shortcuts).toContainText('Fit all cards on screen');
      await expect(shortcuts).not.toContainText('New markdown note');
      await shot(alex, 'reader-shortcuts');
      await alex.keyboard.press('?');
      await expect(shortcuts).toBeHidden();
      await account(alex).click();
      await expect(btn(alex, 'People & access')).toHaveCount(0);
      await shot(alex, 'reader-menu');
      await btn(alex, 'Your access').click();
      const mine = alex.getByRole('dialog', { name: 'Your access' });
      await expect(btn(alex, 'Connections')).toBeVisible();
      await expect(btn(alex, 'People')).toHaveCount(0);
      await expect(mine.getByLabel('Board role')).toBeVisible();
      await shot(alex, 'reader-access');
      await alex.keyboard.press('Escape');

      // An admin gets the managing label without being the owner.
      await page.locator('.share-row').filter({ hasText: 'Alex' }).getByRole('button', { name: 'Make admin' }).click();
      await btn(page, 'Confirm').click();
      await expect(btn(page, 'Remove admin')).toBeVisible();
      await alex.reload();
      await account(alex).click();
      await btn(alex, 'People & access').click();
      await expect(alex.getByRole('dialog', { name: 'People & access' })).toBeVisible();
      await btn(page, 'Remove admin').click();
      await btn(page, 'Confirm').click();
      await expect(mine.getByRole('status')).toContainText('no longer an admin');
      await btn(alex, 'Close access').click();
      await account(alex).click();
      await expect(btn(alex, 'Your access')).toBeVisible();
    } finally {
      await context.close();
    }
  }, 'oauth');
});
async function admin(p: Page, origin: string, section: string, board?: string) {
  await p.goto(`${origin}/owner/access`);
  await btn(p, section).click();
  if (board) await p.getByLabel('Access scope').selectOption(`board:${board}`);
}
test('Box OAuth access: manual grants opt in once per person', async ({ page }) => {
  await withBox(async ({ origin, boards }) => {
    await admin(page, origin, 'People');
    await page.getByText('Add person manually').click();
    const agents = page.getByRole('checkbox', { name: 'Allow agents' });
    const add = async (subject: string, allow: boolean) => {
      await page.getByLabel('Person ID').fill(subject);
      await expect(agents).not.toBeChecked();
      if (allow) await agents.check();
      await btn(page, 'Add person').click();
      await expect(page.getByLabel('Person ID')).toHaveValue('');
    };
    const row = (subject: string) => page.locator('.share-row').filter({ hasText: `(${subject})` });
    await page.getByLabel('Person ID').fill('Taylor');
    await agents.check();
    await add('Sam', true);
    await expect(row('Sam')).toContainText('Agent access: on');
    await add('Lee', false);
    await expect(row('Lee')).toContainText('Agent access: off');
    await page.getByLabel('Access scope').selectOption(`board:${boards[1]}`);
    await add('Sam', false);
    await add('Lee', true);
    await add('Kai', false);
    await add('Jo', true);
    await expect(agents).not.toBeChecked();
    await expect(row('Sam')).toContainText('Agent access: on');
    await expect(row('Lee')).toContainText('Agent access: off');
    await expect(row('Kai')).toContainText('Agent access: off');
    await expect(row('Jo')).toContainText('Agent access: on');
  }, 'oauth');
});
test('Box OAuth access: owner policy and independent client consents', async ({ page, browser }) => {
  await withBox(async ({ origin, boards }) => {
    await admin(page, origin, 'People', boards[0]);
    const stale = await page.context().newPage();
    await admin(stale, origin, 'People');
    const ownerSwitch = (p: Page) =>
      p.locator('.share-row').filter({ hasText: 'You (Owner)' }).getByRole('button', { name: 'Allow agents' });
    await ownerSwitch(page).click();
    await btn(page, 'Confirm').click();
    await expect(ownerSwitch(page)).toHaveAttribute('aria-pressed', 'false');
    await ownerSwitch(stale).click();
    await btn(stale, 'Confirm').click();
    await expect(stale.getByRole('status')).toContainText('Access changed');
    await ownerSwitch(page).click();
    await expect(ownerSwitch(page)).toHaveAttribute('aria-pressed', 'true');
    await stale.close();

    const guest = await browser.newContext();
    try {
      await guest.addCookies([{ url: origin, name: 'fixture-subject', value: 'Alex' }]);
      const board = await guest.newPage();
      await board.goto(`${origin}/?board=${boards[0]}`);
      await btn(board, 'Share').click();
      await btn(board, 'Manage connections').click();
      const row = (p: Page, client: string) =>
        p.locator('.share-row').filter({ has: p.getByText(client, { exact: true }) });
      await expect(row(board, 'Other client')).toHaveCount(0);
      await expect(row(board, 'Claude Code')).toContainText('Last used: Never');
      const grant = page.locator('.share-row').filter({ has: page.getByLabel('Role for Alex') });
      await grant.getByRole('button', { name: 'Remove' }).click();
      await btn(page, 'Confirm').click();
      await expect(grant).toHaveCount(0);
      await btn(page, 'Connections').click();
      await expect(row(page, 'Other client')).toContainText('Robin');
      // Each grant removal can reload the guest's current workbench while /access is loading.
      const mine = await guest.newPage();
      await mine.goto(origin + '/access');
      await btn(mine, 'Connections').click();
      await row(mine, 'Amp').getByRole('button', { name: 'Disconnect' }).click();
      await mine.mouse.click(900, 20);
      await expect(btn(mine, 'Confirm')).toBeVisible();
      await btn(mine, 'Cancel').click();
      await expect(row(mine, 'Amp')).toContainText('Alex · active');
      await row(mine, 'Amp').getByRole('button', { name: 'Disconnect' }).click();
      await btn(mine, 'Confirm').click();
      await expect(row(mine, 'Amp')).toContainText('Alex · revoked');
      await row(page, 'Amp').getByRole('button', { name: 'Disconnect' }).click();
      await btn(page, 'Confirm').click();
      await expect(page.getByRole('dialog').getByRole('status')).toContainText('Access changed');
      const other = (await page.evaluate(async () => (await fetch('/access?format=json')).json())).connections.find(
        (c: { subjectLabel: string }) => c.subjectLabel === 'Robin',
      );
      const data = { action: 'disconnectClient', id: other.id, version: other.version };
      const cookie = (await page.context().cookies())
        .filter((c) => c.name === '__Host-pmx-session')
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');
      const refused = await fetch(`${origin}/owner/access`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: 'Same-origin browser required.' });
      expect(
        await mine.evaluate(
          async (body) =>
            (
              await fetch('/access', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              })
            ).status,
          data,
        ),
      ).toBe(403);
      await page.route('**/owner/access', (route) => route.fulfill({ status: 403, body: 'Browser access required' }), {
        times: 1,
      });
      await row(page, 'Other client').getByRole('button', { name: 'Disconnect' }).click();
      await btn(page, 'Confirm').click();
      await expect(page.getByRole('dialog').getByRole('status')).toContainText('Permission denied');
      await expect(row(page, 'Other client')).toContainText('Robin · active');
      await row(page, 'Other client').getByRole('button', { name: 'Disconnect' }).click();
      await btn(page, 'Confirm').click();
      await expect(row(page, 'Other client')).toContainText('Robin · revoked');
      await expect(row(page, 'Claude Code')).toContainText('Alex · active');
      await admin(page, origin, 'People', boards[1]);
      await grant.getByRole('button', { name: 'Remove' }).click();
      await btn(page, 'Confirm').click();
      await expect(grant).toHaveCount(0);
      const revoked = await guest.newPage();
      await revoked.goto(`${origin}/access`);
      await expect(row(revoked, 'Claude Code')).toContainText('Alex · revoked');
      await expect(btn(revoked, 'Disconnect')).toHaveCount(0);
    } finally {
      await guest.close();
    }
  }, 'oauth');
});
test('Box OAuth access: the owner adds an admin and removes them while their tab is open', async ({
  page,
  browser,
}) => {
  await withBox(async ({ origin, boards }) => {
    const person = (p: Page, name: string) => p.locator('.share-row').filter({ has: p.getByText(name) });
    await admin(page, origin, 'People', boards[0]);
    await person(page, 'Alex').getByRole('button', { name: 'Make admin' }).click();
    await expect(page.getByRole('dialog')).toContainText('Only you can add or remove admins.');
    await btn(page, 'Confirm').click();
    await expect(person(page, 'Alex')).toContainText('Admin');
    // An admin whose roles are per board still shows in the workspace list.
    await page.getByLabel('Access scope').selectOption('canvas');
    await expect(person(page, 'Alex')).toContainText('Admin');
    await page.getByRole('dialog').screenshot({ path: test.info().outputPath('owner-view.png') });

    const context = await browser.newContext();
    try {
      await context.addCookies([{ url: origin, name: 'fixture-subject', value: 'Alex' }]);
      const alex = await context.newPage();
      await alex.goto(`${origin}/?board=${boards[0]}`);
      await btn(alex, 'Share').click();
      await expect(alex.getByRole('dialog', { name: 'Share board' })).toBeVisible();
      await btn(alex, 'Copy invite link').click();
      await expect(alex.getByLabel('Invite link', { exact: true })).toHaveValue(/invite=/);
      await alex.getByRole('button', { name: /people$/ }).click();
      await expect(person(alex, 'River Lin').getByRole('button')).toHaveCount(0);
      await expect(person(alex, 'Alex')).toContainText('(You)');
      await expect(alex.getByRole('button', { name: /(Make|Remove) admin/ })).toHaveCount(0);
      await alex.getByLabel('Role for Robin').selectOption('comment');
      await expect(alex.getByRole('dialog').getByRole('status')).toContainText('Role saved');
      await alex.getByRole('dialog').screenshot({ path: test.info().outputPath('admin-view.png') });
      await alex.getByLabel('Access scope').selectOption('canvas');

      // One failed check, such as a proxy error, neither ends the role nor stops later checks.
      await alex.route('**/access?format=json', (route) => route.fulfill({ status: 502 }), { times: 1 });
      await alex.waitForResponse((r) => r.status() === 502);
      await alex.waitForResponse((r) => r.url().endsWith('/access?format=json') && r.ok());
      await expect(btn(alex, 'People')).toBeVisible();

      await btn(page, 'Remove admin').click();
      await btn(page, 'Confirm').click();
      await expect(btn(page, 'Remove admin')).toHaveCount(0);
      // No click in the removed admin's tab.
      await expect(alex.getByRole('dialog').getByRole('status')).toContainText('no longer an admin');
      await expect(btn(alex, 'People')).toHaveCount(0);
      await expect(alex.getByLabel('Access scope')).toHaveValue(`board:${boards[0]}`);
      await expect(alex.getByRole('dialog')).not.toContainText('Robin');
      await alex.getByRole('dialog').screenshot({ path: test.info().outputPath('removed-view.png') });
    } finally {
      await context.close();
    }
  }, 'oauth');
});
test('Box OAuth access: overlapping roles and stale forms', async ({ browser, page }) => {
  await withBox(async ({ origin, boards }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.goto(origin + '/');
    await btn(page, 'Share').click();
    await expect(page.getByRole('heading', { name: 'Share workspace' })).toBeVisible();
    await btn(page, 'Copy invite link').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toContainText('Copied');
    expect(
      await page.evaluate(
        async () =>
          (await navigator.clipboard.readText()) ===
          document.querySelector<HTMLInputElement>('[aria-label="Invite link"]')?.value,
      ),
    ).toBe(true);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    const recipient = await browser.newContext();
    try {
      await recipient.addCookies([{ url: origin, name: 'fixture-subject', value: 'Alex' }]);
      const guest = await recipient.newPage();
      await guest.goto(await page.getByLabel('Invite link', { exact: true }).inputValue());
      await btn(guest, 'Connections').click();
      await recipient.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await guest.getByRole('button', { name: 'Copy server URL' }).click();
      await expect(guest.getByRole('dialog').getByRole('status')).toContainText('Copied');
      expect(
        await guest.evaluate(async () => (await navigator.clipboard.readText()) === location.origin + '/mcp'),
      ).toBe(true);
      await guest.evaluate(() => navigator.clipboard.writeText(''));
      await admin(page, origin, 'People', boards[0]);
      const stale = await page.context().newPage();
      await admin(stale, origin, 'People', boards[0]);
      const row = page.locator('.share-row').filter({ hasText: 'Alex' });
      await row.getByLabel('Role for Alex').selectOption('edit');
      await expect(dialog.getByRole('status')).toContainText('Role saved');
      await row.getByRole('button', { name: 'Remove' }).click();
      await expect(page.getByRole('dialog')).toContainText('They keep their All boards role');
      await page.mouse.click(8, 60);
      await expect(btn(page, 'Confirm')).toBeVisible();
      await btn(page, 'Confirm').click();
      await expect(row.getByLabel('Role for Alex')).toHaveCount(0);
      await expect(row).toContainText('Via All boards: Can view');
      await stale.getByLabel('Role for Alex').selectOption('read');
      await expect(stale.getByRole('dialog').getByRole('status')).toContainText('Access changed');
      await stale.close();
      await guest.goto(`${origin}/access?board=${boards[0]}`);
      await guest.getByLabel('Board role').selectOption('comment');
      await guest.mouse.click(8, 60);
      await expect(guest.getByRole('dialog')).toBeHidden();
      await btn(guest, 'Share').click();
      await guest.getByLabel('Board role').selectOption('comment');
      await btn(guest, 'Send request').click();
      await expect(guest.getByText('pending', { exact: true })).toBeVisible();
      await admin(page, origin, 'People', boards[0]);
      await btn(page, 'Requests · 1').click();
      await expect(page.getByLabel('Approve as')).toHaveValue('comment');
      await btn(page, 'Approve').click();
      await expect(page.getByText('No pending requests.')).toBeVisible();
      await btn(page, 'People').click();
      await expect(page.getByLabel('Role for Alex')).toHaveValue('comment');
    } finally {
      await recipient.close();
    }
  }, 'oauth');
});
for (const all of [false, true])
  for (const scenario of all
    ? (['read', 'comment', 'edit'] as const)
    : (['read', 'comment', 'edit', 'request'] as const)) {
    const requestAccess = scenario === 'request';
    const role = requestAccess ? 'comment' : scenario;
    const label = { read: 'Can view', comment: 'Can comment', edit: 'Can edit' }[role];
    test(`Single-process host manages grants and writer tokens: ${all ? 'canvas' : 'board'} ${scenario}`, async ({
      browser,
      page,
    }) => {
      await page.goto('/workbench');
      await page.getByRole('button', { name: /^Board:/ }).click();
      await expect(page.getByRole('menuitem', { name: /Manage access|Your access/ })).toHaveCount(0);
      await withBox(async ({ origin, boards }) => {
        await page.goto(`${origin}/?board=${boards[0]}`);
        const invite = async () => {
          await page.goto(`${origin}/?board=${boards[0]}`);
          await expect(page.getByRole('button', { name: /^Board: Research/ })).toBeVisible();
          await btn(page, 'Share').click();
          await expect(page.getByRole('dialog')).toContainText('Only this board');
          if (all) await btn(page, 'All boards').click();
          if (!requestAccess) {
            await btn(page, label).click();
            await page.getByText('Link options').click();
            await page.getByLabel('Allow agents', { exact: true }).check();
          }
          await btn(page, 'Copy invite link').click();
          const link = await page.getByLabel('Invite link', { exact: true }).inputValue();
          await btn(page, 'Close access').click();
          return link;
        };
        const guest = await browser.newContext();
        const guestPage = await guest.newPage();
        await guest.addCookies([{ url: origin, name: 'fixture-subject', value: 'Casey' }]);
        const client = new Client({ name: 'pairing-agent', version: '1' });
        try {
          const revoked = await invite();
          await admin(page, origin, 'Invites');
          await page.getByRole('button', { name: 'Revoke invite' }).click();
          await btn(page, 'Confirm').click();
          await expect(page.locator('.share-row').filter({ hasText: 'Revoked' })).toBeVisible();
          expect((await guestPage.goto(revoked))?.status()).toBe(403);
          const link = await invite();
          const publicVisit = await fetch(link, { redirect: 'manual' });
          expect(publicVisit.status).toBe(303);
          expect((await publicVisit.text()) + publicVisit.headers.get('location')).not.toMatch(/Research|Review|Casey/);
          expect((await fetch(`${origin}/shared/snapshot?board=${boards[0]}`)).status).toBe(401);
          await guestPage.goto(link);
          const select = guestPage.getByLabel('Access scope');
          await expect(select.locator('option').filter({ hasText: 'Research' })).toHaveCount(1);
          await expect(select.locator('option').filter({ hasText: 'Review' })).toHaveCount(all ? 1 : 0);
          await expect(guestPage.locator('body')).not.toContainText('Past reviewer');
          await expect(btn(guestPage, 'Copy invite link')).toHaveCount(0);
          const again = await guest.newPage();
          await again.goto(link);
          await expect(again.getByRole('button', { name: all ? /^Board: / : /^Board: Research/ })).toBeVisible();
          // Home for a guest opens their latest board with access open; one board opens without it.
          await expect(again.getByLabel('Access scope')).toHaveCount(all ? 1 : 0);
          await again.close();
          if (requestAccess) {
            await expect(guestPage.getByLabel('Agent connection line')).toHaveCount(0);
            for (const decision of ['Deny', 'Approve']) {
              await guestPage.getByLabel('Board role').selectOption('edit');
              await guestPage.getByLabel('Request agent access').check();
              await guestPage.getByRole('button', { name: 'Send request' }).click();
              await expect(guestPage.getByText('pending', { exact: true })).toBeVisible();
              await page.goto(origin + '/owner/access');
              await page.getByRole('button', { name: /Requests · 1/ }).click();
              if (decision === 'Approve') await page.getByLabel('Approve as').selectOption('comment');
              await btn(page, decision).click();
              await expect(page.getByText('No pending requests.')).toBeVisible();
              if (decision === 'Deny') {
                await guestPage.goto(`${origin}/access?board=${boards[0]}`);
              } else {
                // Approval reloads the guest board with its new role and closes the access dialog.
                await expect(guestPage.locator('html')).toHaveAttribute('data-board-role', 'comment');
                await btn(guestPage, 'Share').click();
              }
              await expect(
                guestPage.getByText(decision === 'Deny' ? 'denied' : 'approved', { exact: true }),
              ).toBeVisible();
            }
          }
          // The plain self-hosted server still supports its device flow over HTTP, not in Share.
          const line: string = await guestPage.evaluate(
            async () => (await (await fetch('/access?format=json')).json()).line,
          );
          const start = line.split(' ').at(-1)!;
          expect(await (await fetch(start)).text()).toContain('device_code');
          const post = (url: string, body: unknown) =>
            fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
          const hand = await (await post(start, { name: 'research-agent' })).json();
          const poll = () => post(`${origin}/agent/token`, { device_code: hand.device_code });
          expect((await poll()).status).toBe(202);
          const wrongUser = await page.context().newPage();
          expect((await wrongUser.goto(hand.verification_uri))?.status()).toBe(403);
          await wrongUser.close();
          await guestPage.goto(hand.verification_uri);
          await expect(guestPage.getByRole('heading', { name: 'Connect research-agent?' })).toBeVisible();
          await expect(guestPage.getByRole('list')).toContainText(`Research: ${label}`);
          await expect(guestPage.locator('strong')).toHaveText(hand.code);
          if (!all) await expect(guestPage.getByRole('list')).not.toContainText('Review');
          const version = await guestPage.locator('[name=version]').inputValue();
          const guestCookie = (await guest.cookies())
            .filter((c) => c.name === '__Host-pmx-session')
            .map((c) => `${c.name}=${c.value}`)
            .join('; ');
          expect(guestCookie.startsWith('__Host-pmx-session=')).toBe(true);
          expect(
            (
              await fetch(hand.verification_uri, {
                method: 'POST',
                headers: { cookie: guestCookie },
                body: new URLSearchParams({ version, decision: 'approve' }),
              })
            ).status,
          ).toBe(403);
          if (requestAccess)
            await test.info().attach('Approval', {
              body: await guestPage.screenshot({
                path: test.info().outputPath('approval.png'),
                style: 'strong{font-size:0}strong::after{content:"ABC123";font-size:1rem}',
              }),
              contentType: 'image/png',
            });
          await guestPage.getByRole('button', { name: 'Approve connection' }).click();
          const { access_token: token, mcp_url } = await (await poll()).json();
          await guestPage.goto(origin + '/access');
          expect((await poll()).status).toBe(403);
          await client.connect(
            new StreamableHTTPClientTransport(new URL(mcp_url), {
              requestInit: { headers: { authorization: `Bearer ${token}` } },
            }),
          );
          const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
          const catalog = (await call('canvas_list_boards')).content as { text: string }[];
          const listed = JSON.parse(catalog[0]!.text) as { id: string; permission: string }[];
          for (const id of all ? boards : [boards[0]])
            expect(listed).toContainEqual(expect.objectContaining({ id, permission: role }));
          if (!all) expect(listed).toHaveLength(1);
          expect((await call('canvas_get_layout', { boardId: boards[1] })).isError === true).toBe(!all);
          const tools = (await client.listTools()).tools.map((t) => t.name);
          // Every role lists the same tools; Canvas refuses by role on each call.
          expect(tools).toEqual(expect.arrayContaining(['canvas_comment', 'canvas_edit_board']));
          const commented = await call('canvas_comment', {
            expectedBoardId: boards[0],
            body: 'Confirmed',
            requestId: crypto.randomUUID(),
          });
          if (role === 'read')
            expect(commented).toMatchObject({
              isError: true,
              content: [{ text: 'You can only view this board. Ask its owner for comment access.' }],
            });
          else expect(commented.isError).not.toBe(true);
          const edited = await call('canvas_edit_board', {
            expectedBoardId: boards[0],
            operation: 'node.add',
            args: { type: 'markdown', content: 'Invited editor' },
            requestId: crypto.randomUUID(),
          });
          if (role === 'edit') expect(edited.isError).not.toBe(true);
          else
            expect(edited).toMatchObject({
              isError: true,
              content: [
                {
                  text: `You can only ${role === 'read' ? 'view' : 'view and comment on'} this board. Ask its owner for edit access.`,
                },
              ],
            });
          await admin(page, origin, 'Invites');
          await expect(page.locator('.share-row').filter({ hasText: 'Joined: Casey' })).toContainText('Used');
          const probe = () => fetch(mcp_url, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
          const revokeAgent = async () => {
            const screen = await (all ? page.context() : guest).newPage();
            await screen.goto(`${origin}/access`);
            const model = await screen.evaluate(async () => (await fetch('/access?format=json')).json());
            const agent = model.tokens.find((t: { name: string }) => t.name.startsWith('research-agent-'));
            expect(agent.sponsor).toBe('Casey');
            expect(
              await screen.evaluate(
                async (body) =>
                  (
                    await fetch('/access', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(body),
                    })
                  ).status,
                { action: 'revokeToken', name: agent.name, version: agent.version },
              ),
            ).toBe(200);
            await screen.close();
            expect((await probe()).status).toBe(401);
          };
          if (role === 'read') await revokeAgent();
          await admin(page, origin, 'People', all ? undefined : boards[0]);
          if (requestAccess) {
            const style = 'input[readonly]{visibility:hidden}';
            await test.info().attach('Owner', {
              body: await page.screenshot({
                path: test.info().outputPath('owner.png'),
                fullPage: true,
                style,
              }),
              contentType: 'image/png',
            });
            await test.info().attach('Collaborator', {
              body: await guestPage.screenshot({
                path: test.info().outputPath('collaborator.png'),
                fullPage: true,
                style,
              }),
              contentType: 'image/png',
            });
            const person = page.locator('.share-row').filter({ has: page.getByLabel('Role for Casey') });
            await person.getByRole('button', { name: 'Allow agents' }).click();
            await btn(page, 'Confirm').click();
            await expect(person).toContainText('Agent access: off');
            expect((await probe()).status).toBe(401);
            expect((await guestPage.goto(`${origin}/?board=${boards[0]}`))?.status()).toBe(200);
            await btn(guestPage, 'Share').click();
            await expect(guestPage.getByLabel('Agent connection line')).toHaveCount(0);
            await person.getByRole('button', { name: 'Allow agents' }).click();
            await expect(person).toContainText('Agent access: on');
            expect((await probe()).status).toBe(401);
          }
          const stream = (
            await fetch(`${origin}/shared/events?board=${boards[0]}`, { headers: { cookie: guestCookie } })
          ).body!.getReader();
          expect(new TextDecoder().decode((await stream.read()).value)).toContain('snapshot');
          const remove = page.locator('.share-row').filter({ has: page.getByLabel('Role for Casey') });
          await remove.getByRole('button', { name: 'Remove' }).click();
          await btn(page, 'Confirm').click();
          await expect(remove).toHaveCount(0);
          let frame = await stream.read();
          while (!frame.done) {
            expect(new TextDecoder().decode(frame.value)).not.toContain('snapshot');
            frame = await stream.read();
          }
          expect((await probe()).status).toBe(401);
          if (role !== 'read') await revokeAgent();
          // Following a used invitation is independent of the revoked board tab reloading.
          const revisit = await guest.newPage();
          expect((await revisit.goto(link))?.status()).toBe(403);
        } finally {
          await client.close();
          await guest.close();
        }
      });
    });
  }
