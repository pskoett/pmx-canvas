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
test('Box Share and Settings dismiss over the canvas and cards', async ({ page }) => {
  await withBox(async ({ origin, boards }) => {
    await page.goto(`${origin}/?board=${boards[1]}`);
    const card = page.getByText('Reading Review', { exact: true });
    await expect(card).toBeInViewport();
    for (const target of [card, page.locator('.canvas-viewport')]) {
      const bounds = (await target.boundingBox())!;
      const x = bounds.x + 5,
        y = bounds.y + 5;
      for (const surface of ['Share', 'General', 'Access']) {
        if (surface === 'Share') {
          await btn(page, 'Share').click();
          await page.getByText('Link options').click();
          await page.getByLabel('Expires in').click();
          await page.keyboard.press('End');
          await page.keyboard.press('Enter');
          await expect(page.getByLabel('Expires in')).toHaveValue('30');
        } else {
          await btn(page, 'Settings').click();
          await page.getByRole('menuitem', { name: surface, exact: true }).click();
        }
        const open = surface === 'General' ? page.getByRole('menu', { name: 'Settings' }) : page.getByRole('dialog');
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

test('Box owner manages grants and agent tokens: Share on boards and Home in every theme', async ({ page }) => {
  await page.goto('/workbench');
  await expect(btn(page, 'Share')).toHaveCount(0);
  await btn(page, 'Settings').click();
  await expect(page.getByRole('menuitem', { name: /^Access/ })).toHaveCount(0);
  await withBox(async ({ origin, boards }) => {
    await page.goto(origin + '/owner/access');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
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
      await btn(page, 'Settings · Access').click();
      await expect(page.getByLabel('Access scope')).toHaveValue('canvas');
      await page.getByLabel('Access scope').selectOption(`board:${boards[0]}`);
      await expect(page.getByLabel('Role for Alex')).toBeInViewport();
      if (i === 1) await page.screenshot({ path: test.info().outputPath('settings.png') });
      await btn(page, 'Close access').click();
    }
    await page.goto(origin + '/?theme=daylight');
    await btn(page, 'Share').click();
    await expect(page.getByRole('dialog', { name: 'Share workspace' })).toContainText('All boards');
    await page.screenshot({ path: test.info().outputPath('home.png') });
    await btn(page, 'Close access').click();
    await btn(page, 'Settings').click();
    await page.getByRole('menuitem', { name: /^Access/ }).click();
    await btn(page, 'Agents').click();
    await page.getByLabel('Acts as').selectOption('Alex');
    await page.getByLabel('Agent name').fill('review-agent');
    await btn(page, 'Create token').click();
    const secret = await page.getByLabel('Agent token', { exact: true }).inputValue();
    await page.mouse.click(8, 60);
    await expect(page.getByLabel('Agent token', { exact: true })).toBeVisible();
    expect(secret.length).toBe(43);
    const agent = new Client({ name: 'manual-agent', version: '1' });
    try {
      await agent.connect(
        new StreamableHTTPClientTransport(new URL('/mcp', origin), {
          requestInit: { headers: { authorization: `Bearer ${secret}` } },
        }),
      );
      const catalog = (await agent.callTool({ name: 'canvas_list_boards', arguments: {} })).content as {
        text: string;
      }[];
      expect(JSON.parse(catalog[0]!.text)).toEqual([expect.objectContaining({ id: boards[0], permission: 'comment' })]);
    } finally {
      await agent.close();
    }
    await btn(page, 'Done').click();
    const row = page.locator('.share-row').filter({ hasText: 'review-agent' });
    await expect(row).toContainText('Acts as Alex');
    const listed = await page.evaluate(async () => {
      const response = await fetch('/access?format=json');
      return { status: response.status, body: await response.text() };
    });
    expect(listed.status).toBe(200);
    expect(listed.body.includes(secret)).toBe(false);
    await row.getByRole('button', { name: 'Revoke' }).click();
    await btn(page, 'Confirm').click();
    await expect(row).toHaveCount(0);
    expect((await fetch(origin + '/mcp', { headers: { authorization: `Bearer ${secret}` } })).status).toBe(401);
  });
});
async function admin(p: Page, origin: string, section: string, board?: string) {
  await p.goto(`${origin}/owner/access`);
  await btn(p, section).click();
  if (board) await p.getByLabel('Access scope').selectOption(`board:${board}`);
}
test('Box owner manages grants and agent tokens: overlapping roles and stale forms', async ({ browser, page }) => {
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
      await btn(guest, 'Connect agent').click();
      await recipient.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await guest.getByRole('button', { name: 'Copy line' }).click();
      await expect(guest.getByRole('dialog').getByRole('status')).toContainText('Copied');
      expect(
        await guest.evaluate(
          async () =>
            (await navigator.clipboard.readText()) ===
            document.querySelector<HTMLInputElement>('[aria-label="Agent connection line"]')?.value,
        ),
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
  });
});
for (const all of [false, true])
  for (const scenario of all
    ? (['read', 'comment', 'edit'] as const)
    : (['read', 'comment', 'edit', 'request'] as const)) {
    const requestAccess = scenario === 'request';
    const role = requestAccess ? 'comment' : scenario;
    const label = { read: 'Can view', comment: 'Can comment', edit: 'Can edit' }[role];
    test(`Box owner manages grants and agent tokens: ${all ? 'canvas' : 'board'} ${scenario}`, async ({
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
          if (requestAccess) {
            await btn(guestPage, 'Connect agent').click();
            await expect(guestPage.getByLabel('Agent connection line')).toHaveCount(0);
            await btn(guestPage, 'Request access').click();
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
              await guestPage.goto(`${origin}/access?board=${boards[0]}`);
              await expect(
                guestPage.getByText(decision === 'Deny' ? 'denied' : 'approved', { exact: true }),
              ).toBeVisible();
            }
          }
          await btn(guestPage, 'Connect agent').click();
          const line = await guestPage.getByLabel('Agent connection line').inputValue();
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
          await btn(guestPage, 'Connect agent').click();
          await expect(guestPage.locator('.share-row').filter({ hasText: 'research-agent' })).toBeVisible();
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
          expect(tools.includes('canvas_comment')).toBe(role !== 'read');
          expect(tools.includes('canvas_edit_board')).toBe(role === 'edit');
          if (role !== 'read')
            expect(
              (
                await call('canvas_comment', {
                  expectedBoardId: boards[0],
                  body: 'Confirmed',
                  requestId: crypto.randomUUID(),
                })
              ).isError,
            ).not.toBe(true);
          if (role === 'edit')
            expect(
              (
                await call('canvas_edit_board', {
                  expectedBoardId: boards[0],
                  operation: 'node.add',
                  args: { type: 'markdown', content: 'Invited editor' },
                  requestId: crypto.randomUUID(),
                })
              ).isError,
            ).not.toBe(true);
          await admin(page, origin, 'Invites');
          await expect(page.locator('.share-row').filter({ hasText: 'Joined: Casey' })).toContainText('Used');
          await btn(page, 'Agents').click();
          const agent = page.locator('.share-row').filter({ hasText: 'research-agent' });
          await expect(agent).toContainText('Acts as Casey');
          const probe = () => fetch(mcp_url, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
          const revokeAgent = async () => {
            const screen = all ? page : guestPage;
            if (!all && role === 'edit') {
              // The editor reloads on its first denied poll. Follow the rendered 403 rather than racing that navigation.
              await screen.getByRole('button', { name: 'Your access' }).click();
              await expect(screen.getByText('No shared boards')).toBeVisible();
              expect((await screen.reload())?.status()).toBe(200);
            } else await screen.goto(`${origin}/${all ? 'owner/access' : 'access'}`);
            await btn(screen, all ? 'Agents' : 'Connect agent').click();
            const row = screen.locator('.share-row').filter({ hasText: 'research-agent' });
            await row.getByRole('button', { name: 'Revoke', exact: true }).click();
            await btn(screen, 'Confirm').click();
            await expect(row).toHaveCount(0);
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
            await person.getByRole('button', { name: 'Disable agents' }).click();
            await btn(page, 'Confirm').click();
            await expect(person).toContainText('Agent access: off');
            expect((await probe()).status).toBe(401);
            expect((await guestPage.goto(`${origin}/?board=${boards[0]}`))?.status()).toBe(200);
            await btn(guestPage, 'Share').click();
            await btn(guestPage, 'Connect agent').click();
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
          expect((await guestPage.goto(link))?.status()).toBe(403);
        } finally {
          await client.close();
          await guest.close();
        }
      });
    });
  }
