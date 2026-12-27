import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './workspace-fixture.js';

test('a heading edit preserves loose and compact Markdown tasks', async ({ page, request, workspaceFiles }) => {
  const path = join(workspaceFiles, 'plan.md');
  const content =
    '## Plan\n\n- [x] Agree on scope\n\n- [ ] Review results\n\n  Include browser checks.\n\n### Handoff\n\n- [ ] Publish\n- [x] Notify';
  writeFileSync(path, content);
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Checklist conversion' } })).json();
  await request.post('/api/canvas/boards/open', { data: { id: board.id } });
  const { id } = await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Release plan', content, data: { path }, x: 80, y: 55, width: 475, height: 425 },
    })
  ).json();
  await page.goto('/workbench');
  const card = page.locator(`[data-node-id="${id}"]`);
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Note body' });
  await editor.getByRole('heading', { name: 'Plan' }).click();
  await editor.press('End');
  await page.keyboard.type(' review');
  await editor.press('ControlOrMeta+s');
  await expect.poll(() => readFileSync(path, 'utf8')).toContain('## Plan review');
  const saved = readFileSync(path, 'utf8');
  // Turndown normalizes indentation and marker spacing; check the Markdown structure.
  expect(saved.match(/^- +\[[ x]\] +[^\n]+/gm)?.map((line) => line.replace(/ +/g, ' '))).toEqual([
    '- [x] Agree on scope',
    '- [ ] Review results',
    '- [ ] Publish',
    '- [x] Notify',
  ]);
  expect((await (await request.get(`/api/canvas/node/${id}`)).json()).content).toBe(saved);
  await page.reload();
  await expect(card.getByRole('heading', { name: 'Plan review' })).toBeVisible();
  const items = card.getByRole('listitem');
  await expect(items).toHaveText([/Agree on scope/, /Review results/, /Publish/, /Notify/]);
  for (const [index, checked] of [true, false, false, true].entries()) {
    await expect(items.nth(index).getByRole('checkbox')).toBeChecked({ checked });
  }
  await expect(items.nth(1).locator('p').last()).toHaveText('Include browser checks.');
});
