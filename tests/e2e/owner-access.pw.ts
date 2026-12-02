import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withBox } from './with-box.js';

// Never retain the single-use invitation, device code or bearer credential in traces.
test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.beforeAll(() => {
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
});
test('Box owner manages grants and agent tokens: overlapping roles and stale forms', async ({ browser, page }) => {
  await withBox(async ({ origin, boards }) => {
    await page.goto(origin + '/');
    const boardPage = `${origin}/owner/access?board=${boards[0]}`;
    await page.goto(`${boardPage}&scope=all`);
    await page.getByLabel('Share', { exact: true }).selectOption('canvas');
    await page.getByRole('button', { name: 'Create invite link' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const recipient = await browser.newContext();
    try {
      await recipient.addCookies([{ url: origin, name: 'fixture-subject', value: 'Alex' }]);
      const guest = await recipient.newPage();
      await guest.goto(await page.getByLabel('Invite link', { exact: true }).inputValue());
      await expect(guest.getByRole('heading', { name: 'Your boards' })).toBeVisible();
      await recipient.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await guest.getByRole('button', { name: 'Copy line' }).click();
      await expect(guest.getByRole('button', { name: 'Copied' })).toBeVisible();
      expect(
        await guest.evaluate(
          async () => (await navigator.clipboard.readText()) === document.querySelector('#line')?.textContent,
        ),
      ).toBe(true);
      await guest.evaluate(() => navigator.clipboard.writeText(''));
      await page.goto(boardPage);
      const stale = await page.context().newPage();
      await stale.goto(boardPage);
      const row = page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: 'People', exact: true }) })
        .locator('.row')
        .filter({ hasText: 'Alex' });
      await row.getByLabel('Role for Alex').selectOption('edit');
      await expect(page.getByRole('alert')).toContainText('Role saved');
      await row.getByRole('button', { name: 'Remove' }).click();
      await expect(page.getByRole('dialog')).toContainText('They keep their All boards role');
      await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
      await expect(row.getByLabel('Role for Alex')).toHaveCount(0);
      await expect(row).toContainText('Via All boards: Can view');
      await stale.getByLabel('Role for Alex').selectOption('read');
      await expect(stale.getByRole('alert')).toContainText('Access changed');
      await stale.close();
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
        await page.getByRole('button', { name: /^Board: Research/ }).click();
        await page.getByRole('menuitem', { name: 'Manage access' }).click();
        await expect(page.locator('nav [aria-current]')).toHaveText('This board: Research');
        if (all) await page.getByRole('link', { name: 'All boards', exact: true }).click();
        const invite = async () => {
          if (all) await page.getByLabel('Share', { exact: true }).selectOption('canvas');
          await page.getByLabel('Invite role').selectOption(requestAccess ? 'read' : role);
          if (!requestAccess) await page.getByLabel('Allow agents for new person').check();
          await page.getByRole('button', { name: 'Create invite link' }).click();
          await expect(page.getByRole('dialog', { name: 'Share this invite' })).toBeVisible();
          const link = await page.getByLabel('Invite link', { exact: true }).inputValue();
          await Promise.all([
            page.waitForNavigation(),
            page.getByRole('button', { name: 'Done', exact: true }).click(),
          ]);
          return link;
        };
        const guest = await browser.newContext();
        const guestPage = await guest.newPage();
        await guest.addCookies([{ url: origin, name: 'fixture-subject', value: 'Casey' }]);
        const client = new Client({ name: 'pairing-agent', version: '1' });
        try {
          const revoked = await invite();
          await page.getByRole('button', { name: 'Revoke invite' }).click();
          await page.getByRole('dialog').getByRole('button', { name: 'Revoke invite' }).click();
          await expect(page.locator('.row').filter({ hasText: 'Revoked' })).toBeVisible();
          expect((await guestPage.goto(revoked))?.status()).toBe(403);
          const link = await invite();
          const publicVisit = await fetch(link, { redirect: 'manual' });
          expect(publicVisit.status).toBe(303);
          expect((await publicVisit.text()) + publicVisit.headers.get('location')).not.toMatch(/Research|Review|Casey/);
          expect((await fetch(`${origin}/shared/snapshot?board=${boards[0]}`)).status).toBe(401);
          await guestPage.goto(link);
          await expect(guestPage.getByRole('heading', { name: 'Your boards' })).toBeVisible();
          await expect(guestPage.getByRole('link', { name: 'Research' })).toBeVisible();
          await expect(guestPage.getByRole('link', { name: 'Review' })).toHaveCount(all ? 1 : 0);
          await expect(guestPage.locator('body')).not.toContainText('Past reviewer');
          await expect(guestPage.getByRole('button', { name: 'Create invite link' })).toHaveCount(0);
          if (requestAccess) {
            await expect(guestPage.locator('#line')).toHaveCount(0);
            for (const decision of ['Deny', 'Approve']) {
              await guestPage.getByLabel('Board role').selectOption('edit');
              await guestPage.getByLabel('Request agent access').check();
              await guestPage.getByRole('button', { name: 'Send request' }).click();
              await expect(guestPage.getByText('pending', { exact: true })).toBeVisible();
              await page.reload();
              if (decision === 'Approve') await page.getByLabel('Board role', { exact: true }).selectOption('comment');
              await Promise.all([
                page.waitForNavigation(),
                page.getByRole('button', { name: decision, exact: true }).click(),
              ]);
              await guestPage.reload();
              await expect(
                guestPage.getByText(decision === 'Deny' ? 'denied' : 'approved', { exact: true }),
              ).toBeVisible();
            }
          }
          const line = await guestPage.locator('#line').innerText();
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
          await guestPage.reload();
          await expect(guestPage.locator('.row').filter({ hasText: 'research-agent' })).toBeVisible();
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
          await page.reload();
          await expect(page.locator('.row').filter({ hasText: 'Joined: Casey' })).toContainText('Used');
          const agent = page.locator('.row').filter({ hasText: 'research-agent' });
          await expect(agent).toContainText('Acts as Casey');
          const probe = () => fetch(mcp_url, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
          const revokeAgent = async () => {
            const screen = all ? page : guestPage;
            await screen.goto(`${origin}/${all ? 'owner/access' : 'access'}`);
            const row = screen.locator('.row').filter({ hasText: 'research-agent' });
            await row.getByRole('button', { name: 'Revoke', exact: true }).click();
            await screen.getByRole('dialog').getByRole('button', { name: 'Revoke', exact: true }).click();
            await expect(row).toHaveCount(0);
            expect((await probe()).status).toBe(401);
          };
          if (role === 'read') await revokeAgent();
          if (requestAccess) {
            const style =
              '#line{font-size:0}#line::after{content:"Connect to my PMX Canvas: https://canvas.example/agent/connect/…";font-size:14px}';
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
            const person = page.locator('.row').filter({ has: page.getByLabel('Role for Casey') });
            await person.getByRole('button', { name: 'Disable agents' }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Disable agents' }).click();
            await expect(person).toContainText('Agent access: off');
            expect((await probe()).status).toBe(401);
            expect((await guestPage.goto(`${origin}/?board=${boards[0]}`))?.status()).toBe(200);
            await guestPage.getByRole('link', { name: 'Your access' }).click();
            await expect(guestPage.locator('#line')).toHaveCount(0);
            await person.getByRole('button', { name: 'Allow agents' }).click();
            await expect(person).toContainText('Agent access: on');
            expect((await probe()).status).toBe(401);
          }
          const stream = (
            await fetch(`${origin}/shared/events?board=${boards[0]}`, { headers: { cookie: guestCookie } })
          ).body!.getReader();
          expect(new TextDecoder().decode((await stream.read()).value)).toContain('snapshot');
          const remove = page.locator('.row').filter({ has: page.getByLabel('Role for Casey') });
          await remove.getByRole('button', { name: 'Remove' }).click();
          await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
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
