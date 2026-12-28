import { expect, test } from '@playwright/test';
import { withBox } from './with-box.js';

test('hosted editors plan and answer on Overview while Work Board stays independent', async ({ page, browser }) => {
  test.info().annotations.push({ type: 'proof', description: 'hosted-editor' });
  await page.setViewportSize({ width: 1536, height: 960 });
  await withBox(async ({ origin, boards: [board, other] }) => {
    const sent: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/ax/steer')) sent.push(r.url());
    });
    await page.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    await page.goto(`${origin}/?board=${board}&name=Amp%20preview%20check`);
    await expect(page.getByText('Reading Research')).toBeVisible();
    const write = (path: string, body: object, tab = page) =>
      tab.evaluate(
        async ({ path, board, body, key }) => {
          const headers = { 'x-pmx-board': board };
          const state = await (await fetch('/api/canvas/state', { headers })).json();
          const res = await fetch(`/api/canvas/${path}`, {
            method: 'POST',
            headers: {
              ...headers,
              'content-type': 'application/json',
              'idempotency-key': key,
              'x-pmx-board-revision': String(state.boardRevision),
            },
            body: JSON.stringify(body),
          });
          return { status: res.status, data: await res.json() };
        },
        { path, board, body, key: crypto.randomUUID() },
      );
    const overview = await write('workboard', { card: 'overview', x: 420, y: 20 });
    expect(overview.status).toBe(200);
    const queue = await write('workboard', { card: 'board', x: 420, y: 690 });
    expect(queue.status).toBe(200);
    expect(queue.data.id).not.toBe(overview.data.id);
    expect((await write('workboard', { card: 'overview' })).data.id).toBe(overview.data.id);
    // A task arrives while clicking New plan raises Overview. Only the stacking write is stale.
    const newPlan = page.getByRole('button', { name: 'New plan' });
    await expect(newPlan).toBeVisible();
    const conflict = page.waitForResponse((r) => r.url().endsWith('/api/canvas/update') && r.status() === 409);
    // Keep the route installed: removing it mid-flight can drop the Work Board's own refresh request.
    let raced = false;
    await page.route('**/api/canvas/update', async (route) => {
      if (raced) return route.continue();
      raced = true;
      expect(route.request().postDataJSON().updates).toEqual([{ id: overview.data.id, zIndex: expect.any(Number) }]);
      expect((await write('ax/work', { title: 'Verify the export', status: 'blocked' })).status).toBe(200);
      await route.continue();
    });
    await newPlan.click();
    await conflict;
    const panel = page.locator('.workboard-return');
    await expect(panel).toContainText('Verify the export');
    expect(await page.getByText('Change refused').isVisible()).toBe(false);
    await page.getByLabel('Plan title').fill('Audit filters');
    await page.getByRole('button', { name: 'Save plan' }).click();
    await expect(panel).toContainText('Audit filters');
    await expect(panel).toContainText('Verify the export');
    const columns = page.locator('.canvas-node').filter({ hasText: 'Work Board' }).frameLocator('iframe:not([inert])');
    await expect(columns.getByText('Verify the export')).toBeVisible();
    const question = await write('ax/elicitation', { prompt: 'Which format?', choices: ['CSV', 'PDF'] });
    expect(question.status).toBe(200);
    const answer = `ax/elicitation/${question.data.id}/respond`;
    expect((await write(answer, { response: { Answer: 'HTML' } })).status).toBe(400);
    expect((await write(answer, { expectedBoardId: other, response: { Answer: 'CSV' } })).status).toBe(409);
    const reader = await browser.newPage();
    await reader.context().addCookies([{ name: 'fixture-subject', value: 'Robin', url: origin }]);
    await reader.goto(`${origin}/?board=${board}`);
    await expect(reader.locator('.workboard-return')).toBeVisible();
    await expect(reader.getByRole('button', { name: 'New plan' })).toHaveCount(0);
    for (const path of ['workboard', 'ax/elicitation', answer])
      expect((await write(path, { response: { Answer: 'PDF' } }, reader)).status).toBe(403);
    await panel.getByText('Which format?').click();
    await panel.getByRole('radio', { name: 'CSV' }).check();
    await test.info().attach('Editor choice', { body: await page.screenshot(), contentType: 'image/png' });
    await panel.getByRole('button', { name: 'Record answer' }).click();
    await expect(panel).not.toContainText('Which format?');
    expect((await write(answer, { response: { Answer: 'PDF' } })).status).toBe(404);
    const work = (tab: typeof page) =>
      tab.evaluate(async (board) => (await (await fetch(`/shared/snapshot?board=${board}`)).json()).board.work, board);
    expect((await work(page)).elicitations[0].response).toEqual({ Answer: 'CSV' });
    expect((await work(reader)).elicitations[0]).not.toHaveProperty('response');
    await reader.close();
    await page.reload();
    await expect(panel).toContainText('Audit filters');
    await expect(panel).toContainText('Verify the export');
    await expect(panel).not.toContainText('Which format?');
    expect(sent).toEqual([]);
  });
});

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
