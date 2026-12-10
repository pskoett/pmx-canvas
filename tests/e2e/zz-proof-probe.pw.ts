import { expect, test } from '@playwright/test';

test('A markdown card appears on a fresh board', { tag: '@proof' }, async ({ page, request }) => {
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Proof probe' } })).json();
  await request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await page.goto('/workbench');
  await test.info().attach('Empty board', { body: await page.screenshot(), contentType: 'image/png' });
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Release checklist',
      content: '## Ship it\n\n- [x] Tests\n- [ ] Review',
      x: 160,
      y: 140,
      width: 420,
      height: 300,
    },
  });
  await expect(page.getByText('Release checklist').first()).toBeVisible();
  await page.waitForTimeout(800);
  await test.info().attach('Card on the board', { body: await page.screenshot(), contentType: 'image/png' });
});
