import { expect, test, type Page } from '@playwright/test';
import { withBox } from './with-box.js';

test('Idea voting keeps two people’s likes separate from their round choices', async ({ page, browser }) => {
  await withBox(async ({ origin, boards }) => {
    const guest = await browser.newContext(),
      reader = await browser.newContext();
    try {
      await guest.addCookies([{ url: origin, name: 'fixture-subject', value: 'Alex' }]);
      await reader.addCookies([{ url: origin, name: 'fixture-subject', value: 'Robin' }]);
      const alex = await guest.newPage(),
        robin = await reader.newPage();
      await Promise.all([page, alex, robin].map((p) => p.goto(`${origin}/?board=${boards[0]}`)));
      const card = (p: Page, title: string) =>
        p.locator('.canvas-node').filter({ has: p.getByText(title, { exact: true }) });
      const first = (p: Page) => card(p, 'Research note'),
        second = (p: Page) => card(p, 'Second idea');
      const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
      const openVoting = async () => {
        if (await btn(page, 'Voting').isVisible()) return btn(page, 'Voting').click();
        await page.getByRole('button', { name: /^More:/ }).click();
        await page.getByRole('menuitem', { name: 'Voting', exact: true }).click();
      };
      await first(page).getByText('♡ Like · 0').click();
      await first(alex).getByText('♡ Like · 1').click();
      await first(page).getByText('♥ Liked · 2').click();
      await expect(first(robin).getByText('♡ Like · 1')).toBeDisabled();
      await openVoting();
      await page.getByLabel('Research note', { exact: true }).check();
      await page.getByLabel('Second idea', { exact: true }).check();
      await btn(page, 'Start round').click();
      await first(page).getByText('Vote · 0', { exact: true }).click();
      await first(alex).getByText('Vote · 1', { exact: true }).click();
      await second(page).getByText('Vote · 0', { exact: true }).click();
      await second(alex).getByText('Vote · 1', { exact: true }).click();
      await Promise.all([page.reload(), alex.reload()]);
      await expect(first(page).getByText('♡ Like · 1')).toBeVisible();
      await expect(first(alex).getByText('♥ Liked · 1')).toBeVisible();
      for (const p of [page, alex]) {
        await expect(first(p).getByText('Vote · 0', { exact: true })).toBeVisible();
        await expect(second(p).getByText('✓ Voted · 2')).toBeVisible();
      }
      await openVoting();
      await btn(page, 'Close round').click();
      await expect(page.getByRole('heading', { name: 'Voting results' })).toBeVisible();
      await expect(second(alex).getByText('Votes · 2')).toBeDisabled();
      await first(alex).getByText('♥ Liked · 1').click();
      await expect(first(alex).getByText('♡ Like · 0')).toBeVisible();
      const privateFeed = page.waitForResponse(
        (r) => r.url() === `${origin}/shared/voting?board=${boards[1]}` && r.ok(),
      );
      await page.goto(`${origin}/?board=${boards[1]}`);
      await expect(card(page, 'Review note')).toBeVisible();
      expect(await (await privateFeed).json()).toBeNull();
      await expect(page.locator('.idea-actions')).toHaveCount(0);
      await expect(btn(page, 'Voting')).toHaveCount(0);
    } finally {
      await guest.close();
      await reader.close();
    }
  }, 'voting');
});
