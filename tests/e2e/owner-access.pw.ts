import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withBox } from './with-box.js';
// Issuance returns a live credential: do not collect response traces, video or failure screenshots.
test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.beforeAll(() => {
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
}); // No plaintext error-context.md textbox snapshot.
test('Box owner manages grants and agent tokens', async ({ page, context }) => {
  await page.goto('/workbench');
  await page.getByRole('button', { name: /^Board:/ }).click();
  await expect(page.getByRole('menuitem', { name: 'All boards (Home)' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Manage access' })).toHaveCount(0);
  await withBox(async ({ origin, boards }) => {
    await page.goto(`${origin}/?board=${boards[0]}`);
    await page.getByRole('button', { name: /^Board: Research/ }).click();
    await page.getByRole('menuitem', { name: 'Manage access' }).click();
    await expect(page.locator('nav [aria-current]')).toHaveText('This board: Research');
    await page.getByRole('textbox', { name: 'Person ID', exact: true }).fill('user_research');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const row = page.locator('.row').filter({ has: page.getByText('user_research', { exact: true }) });
    await expect(row.getByRole('combobox')).toHaveValue('read');
    const stale = await context.newPage();
    await stale.goto(page.url());
    await page.bringToFront();
    await row.getByRole('combobox').selectOption('edit');
    await expect(page.getByRole('alert')).toContainText('Role saved');
    await page.reload();
    await expect(row.getByRole('combobox')).toHaveValue('edit');
    await row.getByRole('button', { name: '+ Agent token' }).click();
    await expect(page.getByRole('dialog')).toContainText('Acts as user_research');
    await page.getByLabel('Token name').fill('research-agent');
    await page.getByRole('button', { name: 'Create token' }).click();
    const secret = page.getByLabel('Agent token', { exact: true });
    await expect(secret).toBeVisible();
    const token = await secret.inputValue();
    expect(/^[A-Za-z0-9_-]{43}$/.test(token)).toBe(true);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.getByRole('button', { name: 'Copy token' }).click();
    expect((await page.evaluate(() => navigator.clipboard.readText())) === token).toBe(true);
    await page.getByRole('button', { name: 'Copy URL' }).click();
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await navigator.clipboard.readText()) === document.querySelector('#endpoint')?.textContent,
        ),
      )
      .toBe(true);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    // A screenshot mask paints below a top-layer dialog. Replace the fixture value before capture.
    await secret.evaluate((el: HTMLInputElement) => {
      el.value = '[token omitted]';
    });
    await test
      .info()
      .attach('Issue dialog (token omitted)', { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    const writer = page.locator('.row').filter({ hasText: 'research-agent' });
    await expect(writer).toContainText('Active');
    expect((await page.content()).includes(token)).toBe(false);
    expect((await page.locator('#secret').inputValue()) === '').toBe(true);
    const client = new Client({ name: 'access-test', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    });
    try {
      await client.connect(transport);
      const catalog = await client.callTool({ name: 'canvas_list_boards', arguments: {} });
      expect(catalog.content).toEqual([
        { type: 'text', text: JSON.stringify([{ id: boards[0], name: 'Research', permission: 'edit' }]) },
      ]);
      await test.info().attach('Owner access', { body: await page.screenshot(), contentType: 'image/png' });
      await writer.getByRole('button', { name: 'Revoke' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
      await expect(writer).toHaveCount(0);
      expect(
        (await fetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status,
      ).toBe(401);
    } finally {
      await client.close();
    }
    await page.getByRole('link', { name: 'All boards', exact: true }).click();
    await page.getByRole('textbox', { name: 'Person ID' }).fill('user_research');
    await page.getByRole('button', { name: 'Add to all boards' }).click();
    await expect(row.getByRole('combobox')).toHaveValue('read');
    await page.getByRole('link', { name: 'This board: Research' }).click();
    const overlap = page.locator('.row').filter({ hasText: 'user_research' });
    await expect(overlap).toContainText('Via All boards: Can view');
    await overlap.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByRole('dialog')).toContainText('They keep their All boards role');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await overlap.getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(overlap.getByRole('combobox')).toHaveCount(0);
    await expect(overlap).toContainText('Via All boards: Can view');
    await stale.bringToFront();
    await stale.locator('.row').filter({ hasText: 'user_research' }).getByRole('combobox').selectOption('comment');
    await expect(stale.getByRole('alert')).toContainText('Access changed');
    await stale.reload();
    await expect(stale.getByRole('combobox', { name: 'Role for user_research' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Back to Research', exact: false }).click();
    await page.getByRole('button', { name: /^Board: Research/ }).click();
    await page.getByRole('menuitem', { name: 'All boards (Home)' }).click();
    await page.getByRole('button', { name: /^Board: Home/ }).click();
    await page.getByRole('menuitem', { name: 'Manage access' }).click();
    await expect(page.locator('nav [aria-current]')).toHaveText('All boards');
    await page.getByText('Specific board access', { exact: true }).click();
    const retired = page.locator('.row').filter({ hasText: 'Unavailable board: retired' });
    await retired.getByRole('button', { name: 'Remove' }).click();
    await Promise.all([
      page.waitForNavigation(),
      page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click(),
    ]);
    await page.getByText('Specific board access', { exact: true }).click();
    await expect(retired).toHaveCount(0);
    await page.getByRole('link', { name: 'Review', exact: true }).click();
    await expect(page.locator('nav [aria-current]')).toHaveText('This board: Review');
    await page.getByRole('link', { name: 'All boards', exact: true }).click();
    await page.getByText('All agent tokens', { exact: true }).click();
    await page.getByRole('button', { name: 'New agent token' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Acts as').selectOption({ label: 'Other person ID…' });
    await dialog.getByRole('textbox', { name: 'Person ID', exact: true }).fill('user_guest');
    await dialog.getByLabel('Token name').fill('review-agent');
    await dialog.getByRole('button', { name: 'Create token' }).click();
    await expect(dialog).toContainText('review-agent acts as user_guest');
    await Promise.all([page.waitForNavigation(), dialog.getByRole('button', { name: 'Done' }).click()]);
    await page.getByText('All agent tokens', { exact: true }).click();
    await expect(page.locator('.row').filter({ hasText: 'review-agent' })).toContainText('Acts as user_guest');
  });
});
