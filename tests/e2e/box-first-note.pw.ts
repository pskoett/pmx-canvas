import { expect, test } from '@playwright/test';
import { withBox } from './with-box.js';

test('the first hosted note saves before the layout poll catches up', async ({ page }) => {
  await withBox(async ({ origin }) => {
    await page.goto(origin);
    await page.getByRole('button', { name: 'New board', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New board' });
    await dialog.getByRole('textbox').fill('Pilot');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByTestId('empty-state')).toBeVisible();

    // Deliver the create response before any subsequent layout, even on a fast server.
    const resume = Promise.withResolvers<void>();
    await page.route('**/api/workbench/poll*', async (route) => {
      await resume.promise;
      await route.continue();
    });
    const layoutWrites: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/canvas/update')) layoutWrites.push(request.postData() ?? '');
    });
    try {
      await page.mouse.click(240, 210, { button: 'right' });
      await page.locator('.context-menu-item').filter({ hasText: 'New note' }).click();
      const editor = page.getByRole('textbox', { name: 'Note body' });
      await expect(editor).toBeFocused();
      await editor.pressSequentially('Pilot beacon');
      const saved = page.waitForResponse((r) => r.url().includes('/api/canvas/node/') && r.ok());
      await editor.press('Control+s');
      await saved;
      await page.keyboard.press('Escape');
      expect(layoutWrites).toEqual([]);
      await expect(page.getByText('Change refused')).toHaveCount(0);
    } finally {
      resume.resolve();
    }
    await page.reload();
    const cards = page.locator('.canvas-node');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('Pilot beacon');
  });
});

test('a concurrent move still refuses a stale hosted drag and warns the writer', async ({ page, browser }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    await page.goto(`${origin}/?board=${board}`);
    const card = page.locator('.canvas-node').filter({ hasText: 'Reading Research' });
    await expect(card).toBeVisible();
    const id = await card.getAttribute('data-node-id');
    const peer = await browser.newPage();
    await peer.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    await peer.goto(`${origin}/?board=${board}`);
    await page.route(
      '**/api/canvas/update',
      async (route) => {
        const moved = await peer.evaluate(
          async ({ board, id }) => {
            const snapshot = await (await fetch(`/shared/snapshot?board=${board}`)).json();
            const current = snapshot.board.nodes.find((node: { id: string }) => node.id === id);
            const move = await fetch(`/shared/edit?board=${board}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'geometry',
                id,
                expectedGeometryRevision: current.geometryRevision,
                position: { x: 134, y: 121 },
                requestId: crypto.randomUUID(),
              }),
            });
            return move.ok;
          },
          { board, id },
        );
        expect(moved).toBe(true);
        await route.continue();
      },
      { times: 1 },
    );
    const refused = page.waitForResponse((r) => r.url().endsWith('/api/canvas/update'));
    const title = card.locator('.node-title');
    await title.hover();
    const box = (await title.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 62, box.y + box.height / 2 + 31, { steps: 8 });
    await page.mouse.up();
    expect((await refused).status()).toBe(409);
    await expect(page.getByText('Change refused')).toBeVisible();
    await expect(page.locator('.canvas-node-owner').filter({ has: card })).toHaveCSS('left', '134px');
    await peer.close();
  });
});
