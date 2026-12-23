import { expect, test } from './workspace-fixture.js';

test('local agent messages show receipts and expire when the person disables delivery', async ({ page, request }) => {
  const path = '/api/canvas/messages';
  const { id: cardId } = await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Repro steps', content: 'Reload the board.' },
    })
  ).json();
  const register = async (label: string) => {
    const response = await request.post(`${path}/session`, { data: { label } });
    expect(response.ok()).toBe(true);
    return { 'x-pmx-session': (await response.json()).session };
  };
  const api = await register('API');
  const browser = await register('Browser');
  try {
    const call = async (headers: Record<string, string>, data: Record<string, unknown>) => {
      const res = await request.post(path, { headers, data });
      expect(res.ok()).toBe(true);
      return res.json();
    };
    const { peers } = await call(api, { action: 'peers' });
    const target = peers.find((p: { label: string }) => p.label === 'Browser').id;
    const send = (message: string) =>
      call(api, { action: 'send', target, message, cardId, requestId: crypto.randomUUID() });
    await page.goto('/workbench');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Agent controls', exact: true }).click();
    await page.getByRole('button', { name: 'Agent messages' }).click();
    const panel = page.locator('.agent-messages');
    await expect(panel.getByLabel('Browser')).toHaveValue('own');
    const { id } = await send('Does the failure survive a hard reload?');
    const first = panel.locator('article').filter({ hasText: 'hard reload' });
    await expect(first).toContainText('API → Browser · Queued');
    await expect(first.getByRole('button', { name: 'Repro steps' })).toBeVisible();
    expect((await call(browser, { action: 'claim' })).messages[0].id).toBe(id);
    await call(browser, { action: 'mark', id });
    await expect(first).toContainText('Received');
    await send('Check <b>markup</b>');
    const second = panel.locator('article').filter({ hasText: 'Check <b>markup</b>' });
    await expect(second).toContainText('Queued');
    await panel.getByLabel('Browser').selectOption('off');
    await expect(second).toContainText('Expired');
    expect((await call(api, { action: 'peers' })).peers).not.toContainEqual(expect.objectContaining({ id: target }));
    await panel.getByLabel('Browser').selectOption('own');
    await expect(panel.getByLabel('Browser')).toHaveValue('own');
    expect((await call(browser, { action: 'claim' })).messages).toEqual([]);
  } finally {
    for (const headers of [api, browser]) await request.delete(`${path}/session`, { headers });
    await request.delete(`/api/canvas/node/${cardId}`);
  }
});
