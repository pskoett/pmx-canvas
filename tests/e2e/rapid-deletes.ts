import { expect, type Page } from '@playwright/test';

/** Deliver both clicks before the first DELETE can reach the server. */
export async function checkRapidDeletes(page: Page, titles: [string, string]) {
  const nodes = titles.map((title) =>
    page.locator('.canvas-node').filter({ has: page.getByText(title, { exact: true }) }),
  );
  const statuses: number[] = [];
  page.on('response', (r) => {
    if (r.request().method() === 'DELETE' && r.url().includes('/api/canvas/node/')) statuses.push(r.status());
  });
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/canvas/node/*', async (route) => {
    if (route.request().method() === 'DELETE') {
      held.resolve();
      await release.promise;
    }
    await route.continue();
  });
  try {
    for (const [i, node] of nodes.entries()) {
      await node.locator('.node-titlebar').hover();
      await node.getByRole('button', { name: 'Remove card' }).click();
      if (i === 0) await held.promise;
    }
  } finally {
    release.resolve();
  }
  await expect.poll(() => statuses.length).toBe(2);
  expect(statuses).toEqual([200, 200]);
  for (const node of nodes) await expect(node).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.canvas-viewport')).toBeVisible();
  for (const node of nodes) await expect(node).toHaveCount(0);
}
