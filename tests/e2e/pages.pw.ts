import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';

// Serve only the static build under a GitHub project path, without a Canvas server or live agent.
const site = 'https://pages.test/pmx-canvas/';
const card = (page: Page, id: string) => page.locator(`.canvas-node[data-node-id="${id}"]`);
const chat = (page: Page) => page.getByRole('dialog', { name: /Agent via MCP/ });
const send = (page: Page) => chat(page).getByRole('button', { name: 'Send prompt' });

async function expectSetupNotice(container: Locator) {
  const notice = container.getByText(/install PMX Canvas.*Bun/i);
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(notice).toContainText('approval');
  await expect(notice).toContainText('without a plugin');
  const box = (await notice.boundingBox())!;
  const copy = container.getByRole('button', { name: 'Copy', exact: true });
  expect(box.y + box.height).toBeLessThanOrEqual((await copy.boundingBox())!.y);
}

async function expectRestingCursors(page: Page, board: 'meet' | 'cabin') {
  const cursors = page.locator('.agent-cursor, .human-cursor');
  const people = board === 'cabin' ? ['Your AI', 'Anna', 'Anna’s AI'] : ['Your AI'];
  await expect(cursors).toHaveCount(people.length);
  for (const name of people) {
    const label = cursors.getByText(name, { exact: true });
    await expect(label).toBeVisible();
    await expect(label).toBeInViewport({ ratio: 0.999 });
    // If a gap gets too tight the name can jump a whole card away from its pointer.
    await expect
      .poll(() =>
        label.evaluate((el) => {
          const arrow = el.closest('.agent-cursor, .human-cursor')!.querySelector('svg')!;
          return Math.abs(el.getBoundingClientRect().top - arrow.getBoundingClientRect().top);
        }),
      )
      .toBeLessThan(48);
    await expect(page.locator('.demo-bar').getByText(name, { exact: true })).toBeInViewport();
  }
  await expect(page.locator('.agent-cursor-label:visible')).toHaveCount(0);
}

test.beforeAll(() => {
  execFileSync('bash', ['scripts/build-pages.sh']);
});
test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (!url.startsWith(site)) return route.abort();
    const file = url.slice(site.length) + (url.endsWith('/') ? 'index.html' : '');
    return route.fulfill({ path: `dist/pages/${file}` });
  });
});

test('project page opens on the illustration near the controls, then moves in to the separate cards', async ({
  page,
}) => {
  await page.setViewportSize({ width: 980, height: 1850 });
  await page.goto(site, { waitUntil: 'domcontentloaded' });
  const illustration = card(page, 'story').locator('img');
  await illustration.evaluate((image) => image.decode());
  await expect(illustration).toBeInViewport({ ratio: 0.999 });
  const question = card(page, 'question');
  const initial = (await question.boundingBox())!;
  const bar = (await page.locator('.demo-bar').boundingBox())!;
  expect(initial.y - bar.y - bar.height).toBeLessThan(100);
  const assistant = page.locator('.agent-cursor.phase-tooling .agent-cursor-chip');
  await expect(assistant.getByText('Reading')).toBeVisible();
  await expect(assistant.getByText('Your AI')).toBeInViewport({ ratio: 0.999 });
  await expect(assistant).toHaveCSS('opacity', '1');
  await expect(illustration).toBeVisible();
  await expect(page.locator('.annotation-layer').getByText('Blue pins stay for the next chat')).toBeInViewport({
    timeout: 8000,
  });
  await expect(card(page, 'story')).toHaveCount(0);
  expect((await question.boundingBox())!.width).toBeGreaterThan(initial.width);
  for (const id of ['source', 'drawing']) await expect(card(page, id).locator('img')).toBeInViewport({ ratio: 0.999 });
  await expectRestingCursors(page, 'meet');
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(illustration).toBeVisible();
  await card(page, 'budget').getByRole('button', { name: 'Add to context' }).click();
  await expect(illustration).toBeHidden();
  await send(page).click();
  await expect(card(page, 'quick-cost').frameLocator('iframe').getByText('£48,000')).toBeInViewport();
});

test('project page fits the opening board and waits for a prompt after either budget pin', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.goto(site);
  await expect(page.getByRole('navigation').getByText(/AI assistant you already use/)).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'What is PMX Canvas?' })).toBeInViewport();
  await expect(card(page, 'answer')).toContainText('new chat');
  await expect(page.getByText(/prepared replies/)).toBeInViewport();
  await expect(card(page, 'story')).toHaveCount(0, { timeout: 10_000 });
  for (const id of ['question', 'answer', 'source', 'drawing', 'budget', 'today']) {
    await expect(card(page, id)).toBeInViewport({ ratio: 0.999 });
  }
  const ink = page.locator('.annotation-layer');
  await expect(ink.getByText('Pin your budget here')).toBeInViewport();
  await expectRestingCursors(page, 'meet');
  const source = card(page, 'source');
  const budget = card(page, 'budget');
  await source.getByRole('button', { name: 'Remove from context' }).click();
  await budget.getByRole('button', { name: 'Add to context' }).click();
  await expect(ink.getByText('Pin your budget here')).toHaveCount(0);
  await expect(chat(page)).toContainText('ChatGPT, Claude, Amp, etc.');
  await expect(chat(page)).toContainText('Read my pins. What would this cabin cost?');
  await page.keyboard.press('Escape');
  await expect(chat(page)).toBeHidden();
  await expect(budget.getByRole('button', { name: 'Remove from context' })).toBeFocused();
  await expect(budget.getByRole('tooltip', { name: 'Remove from context' })).toHaveCSS('opacity', '0');
  await expect(budget.getByText('not read', { exact: true })).toBeInViewport();
  await expect(card(page, 'quick-cost')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open agent chat' }).click();
  await send(page).click();
  const estimate = card(page, 'quick-cost').frameLocator('iframe');
  await expect(estimate.getByText('£48,000')).toBeInViewport();
  await expect(budget.getByText('read', { exact: true })).toBeInViewport();
  await expect(ink.getByText('This shows I read it')).toBeInViewport();
  await expect(card(page, 'breakdown')).toContainText('£7,000');
  await expect(source.getByRole('button', { name: 'Add to context' })).toBeVisible();
  await source.getByRole('button', { name: 'Add to context' }).click();
  await expect(source.getByText('not read', { exact: true })).toBeInViewport();
  await budget.getByRole('button', { name: 'Remove from context' }).press('Space');
  await expect(estimate.getByText('£48,000')).toBeInViewport();
  await page.getByRole('button', { name: 'Reset' }).click();
  // Holding the pin shortcut must not also activate the newly focused Send button.
  await page.getByRole('button', { name: 'Pin budget' }).focus();
  await page.keyboard.down('Enter');
  await expect(send(page)).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(budget.getByText('not read', { exact: true })).toBeInViewport();
  await expect(send(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Your AI is reading/)).toBeVisible();
  await expect(page.locator('.agent-cursor-chip').getByText('Your AI')).toBeInViewport();
  await expect(page.locator('.agent-cursor-chip').getByText('Reading')).toBeVisible();
  await page.getByRole('button', { name: 'Show estimate' }).click();
  await expectRestingCursors(page, 'meet');
  await expect(page.getByRole('button', { name: 'Meet PMX Canvas' })).toHaveAttribute('aria-pressed', 'true');
  for (const input of [source, budget, card(page, 'drawing')]) {
    await expect(input.getByText('read', { exact: true })).toBeInViewport();
  }
  await expect(card(page, 'drawing').locator('img')).toBeInViewport();
  await expect(estimate.getByText('£48,000')).toBeInViewport();
  await expect(ink.locator('path')).toBeInViewport();
  await estimate.getByRole('button', { name: /Larch/ }).press('Enter');
  await expect(estimate.getByText(/£5,000 under budget/)).toBeVisible();
  await expect(ink).toHaveCount(0);
  await page.getByRole('button', { name: 'Open the full project' }).click();
  await page.getByRole('button', { name: 'Skip build' }).click();
  await expect(card(page, 'estimate').frameLocator('iframe').getByText('£45,000')).toBeInViewport();
  await page.getByRole('button', { name: 'Meet PMX Canvas' }).click();
  await expect(estimate.getByText('£45,000')).toBeInViewport();
  await expectRestingCursors(page, 'meet');
  await expect(source.getByText('read', { exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(card(page, 'quick-cost')).toHaveCount(0);
  await expect(source.getByText('not read', { exact: true })).toBeInViewport();
  await budget.getByRole('button', { name: /Expand/ }).click();
  const detail = page.getByRole('dialog', { name: 'Your budget' });
  await detail.getByRole('button', { name: 'Pin as agent context' }).click();
  await expect(detail).toBeHidden();
  await expect(send(page)).toBeFocused();
  await send(page).click();
  await expect(estimate.getByText('£48,000')).toBeInViewport();
});

test('project page assistants build the cabin from two pins, then guide the next decision', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.clock.install({ time: 0 });
  await page.goto(site);
  await page.clock.pauseAt(60_000);
  await page.getByRole('button', { name: 'Build a cabin' }).click();
  const cards = page.locator('.stage .canvas-node[data-node-id]');
  const skip = page.getByRole('button', { name: 'Skip build' });
  await expect(skip).toBeInViewport();
  await expect(cards).toHaveCount(2);
  for (const id of ['plot', 'brief']) {
    await expect(card(page, id).getByRole('button', { name: 'Remove from context' })).toBeInViewport();
  }
  await page.clock.runFor(1200);
  await expect(cards).toHaveCount(2);
  await page.clock.runFor(1000);
  await expect(card(page, 'first')).toBeInViewport();
  await expect(page.locator('[data-edge-id="plot-first"] + .edge-line')).toBeInViewport();
  await expect(page.locator('.annotation-layer').getByText('I used both pins for this sketch')).toBeInViewport();
  await page.clock.runFor(2700);
  await expect(card(page, 'estimate').frameLocator('iframe').getByText('£48,000')).toBeInViewport();
  await expect(card(page, 'plan')).toHaveCount(0);
  // On an ultrawide screen the height limits the zoom. Labels sit above the cards.
  await page.setViewportSize({ width: 3021, height: 1100 });
  await page.clock.runFor(3600);
  await expect(card(page, 'plan')).toBeInViewport({ ratio: 0.999 });
  await expect(card(page, 'materials')).toBeInViewport({ ratio: 0.999 });
  await expect(card(page, 'schedule')).toHaveCount(0);
  // A slow first 3D paint must not spend the remaining steps of the overview.
  await page.clock.fastForward(3800);
  await expect(card(page, 'note')).toHaveCount(0);
  await page.clock.runFor(3000);
  await expect(card(page, 'schedule')).toBeInViewport({ ratio: 0.999 });
  await page.clock.runFor(1800);
  await expect(page.locator('.annotation-layer text')).toHaveCount(6);
  const labels = page.locator('.annotation-layer text, .edge-label-bg:visible');
  for (const label of await labels.all()) await expect(label).toBeInViewport({ ratio: 0.999 });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.clock.runFor(7000);
  await expect(skip).toHaveCount(0);
  await expect(cards).toHaveCount(28);
  await expect(card(page, 'schedule')).not.toBeInViewport();
  await expect(page.locator('.annotation-layer').getByText('Pin Anna’s note here')).toBeInViewport();
  await expectRestingCursors(page, 'cabin');

  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(cards).toHaveCount(2);
  await page.getByRole('button', { name: 'Materials', exact: true }).click();
  await page.clock.runFor(21_000);
  await expect(cards).toHaveCount(28);
  await expect(card(page, 'materials')).toBeInViewport({ ratio: 0.999 });
  await expect(card(page, 'note')).not.toBeInViewport();

  // Switch boards before the wheel gesture settles. Its delayed save belongs to the cabin.
  await page.getByRole('button', { name: 'Meet PMX Canvas' }).focus();
  const width = (await card(page, 'materials').boundingBox())!.width;
  await page.mouse.move(18, 240);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await card(page, 'materials').boundingBox())!.width).toBeGreaterThan(width);
  await page.keyboard.press('Enter');
  await page.clock.runFor(500);
  await expect(card(page, 'question')).toBeInViewport({ ratio: 0.999 });
});

test('project page cabin cards move, pan, zoom, fit and scroll to the explanation', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.goto(`${site}#cabin`);
  await page.getByRole('button', { name: 'Skip build' }).click();
  const photo = card(page, 'plot');
  await photo.locator('img').evaluate((image) => image.decode());
  for (const id of ['plot', 'brief', 'first', 'note', 'reply', 'estimate']) {
    await expect(card(page, id)).toBeInViewport({ ratio: 0.999 });
  }
  await expect(page.getByRole('button', { name: 'Decisions' })).toBeInViewport({ ratio: 1 });
  const explanation = page.getByRole('heading', { name: 'Pick up where the last chat left off' });
  await expect(explanation).not.toBeInViewport();
  const before = (await photo.boundingBox())!;
  const title = (await card(page, 'note').locator('.node-title').boundingBox())!;
  await page.mouse.move(title.x + 5, title.y + 5);
  await page.mouse.down();
  await page.mouse.move(title.x - 35, title.y - 65, { steps: 6 });
  await page.mouse.up();
  expect((await card(page, 'note').locator('.node-title').boundingBox())!.y - title.y).toBeCloseTo(-70, 0);
  const arrow = (await page.locator('.annotation-layer path').boundingBox())!;
  const pin = (await card(page, 'note').getByRole('button', { name: 'Add to context' }).boundingBox())!;
  expect(Math.abs(arrow.x + arrow.width - pin.x - pin.width / 2)).toBeLessThan(8);
  expect(Math.abs(arrow.y + arrow.height - pin.y)).toBeLessThan(8);
  await expect.poll(() => photo.boundingBox()).toEqual(before);
  await page.mouse.move(15, 215);
  await page.mouse.down();
  await page.mouse.move(100, 248, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await photo.boundingBox())!.x - before.x).toBeCloseTo(85, 0);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await photo.boundingBox())!.width).toBeGreaterThan(before.width);
  await page.getByRole('button', { name: 'Fit all' }).press('Enter');
  const cards = page.locator('.canvas-node[data-node-id]');
  await expect(cards).toHaveCount(28);
  for (const item of await cards.all()) await expect(item).toBeInViewport({ ratio: 0.999 });
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect.poll(() => photo.boundingBox()).toEqual(before);
  await photo.getByRole('button', { name: /Expand/ }).click();
  await expect(page.getByRole('dialog', { name: 'Our plot' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.mouse.move(40, 230);
  await page.mouse.wheel(0, 440);
  await expect(explanation).toBeInViewport();
});

test('project page cabin prompt changes the sketch and timber choice brings the cabin back under budget', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.clock.install({ time: 0 });
  await page.goto(site);
  await page.getByRole('button', { name: 'Build a cabin' }).click();
  await page.getByRole('button', { name: 'Skip build' }).press('Enter');
  const estimate = card(page, 'estimate').frameLocator('iframe');
  const reply = card(page, 'reply');
  await expect(reply).toContainText('cut down the pine');
  await expect(estimate.getByText('£48,000')).toBeVisible();
  const plot = card(page, 'plot');
  await plot.getByText('read', { exact: true }).hover();
  await expect(plot.getByText(/by Anna’s AI\./)).toBeVisible();
  await plot.getByRole('button', { name: 'Remove from context' }).click();
  await plot.getByRole('button', { name: 'Add to context' }).click();
  await expect(plot.getByText('not read', { exact: true })).toBeInViewport();
  const sketch = card(page, 'first');
  await sketch.getByRole('button', { name: 'Add to context' }).click();
  await expect(sketch.getByText('not read', { exact: true })).toBeInViewport();
  await page.clock.pauseAt(60_000);
  await expectRestingCursors(page, 'cabin');
  await card(page, 'note').getByRole('button', { name: 'Add to context' }).press('Space');
  await page.clock.runFor(8000);
  await expect(card(page, 'note').getByText('not read', { exact: true })).toBeInViewport();
  await expect(sketch.getByText('not read', { exact: true })).toBeInViewport();
  await expect(estimate.getByText('£48,000')).toBeVisible();
  await expect(reply).toContainText('cut down the pine');
  await expect(chat(page)).toContainText('keep the pine');
  await send(page).click();
  await page.clock.runFor(1500);
  await expect(page.locator('.human-cursor').getByText('Anna')).toBeInViewport();
  await expect(sketch.getByText('read', { exact: true })).toBeInViewport();
  await expect(reply).toContainText('cut down the pine');
  await expect(estimate.getByText('£48,000')).toBeVisible();
  await page.clock.runFor(1200);
  await expect(page.locator('.annotation-layer').getByText('The slope adds £4,000')).toBeInViewport();
  await page.clock.resume();
  for (const name of ['Anna’s AI', 'Your AI']) {
    const label = page.locator('.agent-cursor-chip').getByText(name);
    await expect(label).toBeVisible();
    await expect(label).toBeInViewport({ ratio: 0.999 });
  }
  await expect(sketch.locator('img')).toBeInViewport();
  await sketch.getByText('read', { exact: true }).hover();
  await expect(sketch.getByText(/by Your AI\./)).toBeVisible();
  await plot.getByText('read', { exact: true }).hover();
  await expect(plot.getByText(/by Your AI\./)).toBeVisible();
  await expect(reply.locator('img')).toBeInViewport();
  await reply.getByRole('button', { name: 'Add to context' }).click();
  await expect(estimate.getByText('£52,000')).toBeVisible();
  await estimate.getByRole('button', { name: /Larch/ }).press('Enter');
  await expect(estimate.getByText(/£1,000 under budget/)).toBeVisible();
  await card(page, 'note').getByRole('button', { name: 'Remove from context' }).click();
  await expect(reply.locator('img')).toBeInViewport();
  await page.getByRole('button', { name: 'Schedule' }).click();
  await expect(card(page, 'schedule').getByText('Deck', { exact: true })).toBeInViewport();
  await expect(page.locator('.demo-bar').getByText('Anna', { exact: true })).toBeInViewport();
  await expect(card(page, 'quotes').getByRole('cell', { name: '£49,000' })).toBeInViewport();
  await expect(card(page, 'design')).toContainText('Both designs');
  await expect(card(page, 'order')).toContainText('larch and steel');
  await expect(card(page, 'permit')).toContainText('roots');
  await page.getByRole('button', { name: 'Decisions' }).click();
  await expect(card(page, 'choice')).toBeInViewport({ ratio: 0.999 });
  await expect(card(page, 'choice')).toContainText('£49,000');
  await expect(card(page, 'flat')).toContainText('£45,000');
  await page.getByRole('button', { name: 'Try flat ground' }).click();
  await expect(card(page, 'choice')).toContainText('£45,000');
  await page.getByRole('button', { name: 'Schedule' }).click();
  await expect(card(page, 'design')).toContainText('Done');
  await expect(card(page, 'design')).toContainText('flat site');
  await page.getByRole('button', { name: 'Meet PMX Canvas' }).click();
  await page.getByRole('button', { name: 'Build a cabin' }).click();
  await expect(reply.getByRole('img', { name: /up the slope/ })).toBeInViewport();
  await expect(reply.getByRole('button', { name: 'Remove from context' })).toBeInViewport();
  await expect(page.locator('[data-edge-id="first-estimate"] + .edge-line')).toBeInViewport();
  await expect(estimate.getByText('£45,000')).toBeInViewport();
  await page.getByRole('button', { name: 'Try the slope' }).click();
  await expect(page.locator('[data-edge-id="reply-estimate"] + .edge-line')).toBeInViewport();
  await expect(estimate.getByText('£49,000')).toBeInViewport();
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('button', { name: 'Skip build' }).click();
  await expect(reply).toBeInViewport({ ratio: 0.999 });
  await expect(estimate.getByText('£48,000')).toBeVisible();
  await page.getByRole('button', { name: 'Schedule' }).click();
  await expect(card(page, 'design')).toContainText('Pin Anna’s note');
  await expect(card(page, 'quotes').getByRole('cell', { name: '£48,000' })).toBeInViewport();
  await page.getByRole('button', { name: 'Cabin', exact: true }).click();
  await expect(estimate.getByText('£48,000')).toBeInViewport();
  // An edit inside the calculator must finish the revision just like input on the main page.
  await page.clock.pauseAt(120_000);
  await page.getByRole('button', { name: 'Pin Anna’s note' }).click();
  await send(page).click();
  await page.clock.runFor(400);
  await expect(page.locator('.human-cursor').getByText('Anna')).toBeInViewport();
  await estimate.getByRole('button', { name: /Larch/ }).press('Enter');
  // Let the iframe receive the post-paint update, still before the next scheduled move.
  await page.clock.runFor(100);
  await expect(estimate.getByText('£49,000')).toBeInViewport();
  await page.clock.resume();
  await expectRestingCursors(page, 'cabin');
  // Pausing to read longer than a live guest's timeout shouldn't remove the example collaborators.
  await page.clock.fastForward(45_000);
  await expectRestingCursors(page, 'cabin');
});

test('project page finishes agree in the 3D model, itemised CSV and spending forecast', async ({ page }) => {
  // Fit at 100% so Playwright clicks the buttons inside the Materials iframe without a scale offset.
  await page.setViewportSize({ width: 1440, height: 752 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(site);
  await expect(card(page, 'drawing').locator('img')).toBeInViewport();
  await expect(card(page, 'story')).toHaveCount(0);
  await expectRestingCursors(page, 'meet');
  // An offscreen chart can start loading before a change and finish painting after it.
  await page.evaluate(() => {
    const hold = (event: MessageEvent) => {
      if (event.data?.nodeId !== 'forecast' || event.data?.type !== 'ready') return;
      event.stopImmediatePropagation();
      window.removeEventListener('message', hold);
      const chart = document.querySelector('[data-node-id=forecast]')!;
      chart.setAttribute('data-paint-held', 'true');
      const ready = new MessageEvent('message', { data: event.data, source: event.source });
      chart.addEventListener('resume-paint', () => window.dispatchEvent(ready), { once: true });
    };
    window.addEventListener('message', hold);
  });
  await page.getByRole('button', { name: 'Build a cabin' }).click();
  await expect(page.getByRole('button', { name: 'Skip build' })).toHaveCount(0);
  await expect(page.locator('.stage .canvas-node[data-node-id]')).toHaveCount(28);
  await expectRestingCursors(page, 'cabin');
  await page.getByRole('button', { name: 'Pin Anna’s note' }).click();
  await expect(card(page, 'note').getByText('not read', { exact: true })).toBeInViewport();
  await send(page).click();
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  const forecast = card(page, 'forecast');
  await expect(forecast).toHaveAttribute('data-paint-held', 'true');
  await page.getByRole('button', { name: 'Materials', exact: true }).click();
  const choices = card(page, 'choices').frameLocator('iframe');
  // The inner controls exist before the viewer removes its loading overlay.
  await expect(choices.getByText('£52,000')).toBeInViewport();
  await expect(card(page, 'choices').locator('.viewer-fallback')).toHaveCount(0);
  await choices.getByRole('button', { name: /Larch/ }).click();
  await expect(choices.getByText('£49,000')).toBeInViewport();
  await choices.getByRole('button', { name: /Zinc/ }).click();
  await expect(card(page, 'materials')).toContainText('Zinc roof');
  await expect(card(page, 'materials')).toContainText('Larch cladding');
  await page.getByRole('button', { name: 'See it in 3D' }).click();
  await expect(card(page, 'plan').locator('img')).toBeInViewport();
  const model = card(page, 'model')
    .locator('[data-ready=true]')
    .getByRole('img', { name: /3D model larch-zinc/ });
  await expect(model).toBeInViewport({ timeout: 15_000 });
  const frame = () => model.evaluate((el: HTMLCanvasElement) => el.toDataURL());
  const initial = await frame();
  await model.press('ArrowLeft');
  expect(await frame()).not.toBe(initial);
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  const csv = card(page, 'csv');
  await expect(csv.getByRole('cell', { name: '51500' })).toBeInViewport();
  await forecast.dispatchEvent('resume-paint');
  const chart = forecast.frameLocator('iframe');
  await expect(chart.locator('.recharts-line-dot')).toHaveCount(6);
  await expect(forecast.locator('.viewer-fallback')).toHaveCount(0);
  // Read the plotted points with the keyboard. Chromium 145 can drop mousemove across frames.
  const plot = chart.getByRole('application');
  await plot.focus();
  for (const month of ['May', 'Jun', 'Jul', 'Aug', 'Sep']) {
    await plot.press('ArrowRight');
    await expect(chart.locator('.recharts-tooltip-label')).toHaveText(month);
  }
  await expect(chart.locator('.recharts-tooltip-item-value')).toHaveText('51500');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: /Download CSV/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('cabin-budget.csv');
  const rows = readFileSync(await file.path(), 'utf8')
    .trim()
    .split(/\r?\n/);
  expect(rows).toContain('Apr,Slope foundations,1 site,6000');
  expect(rows).toContain('Jun,Zinc roof,75 m²,8500');
  expect(rows).toContain('Jul,Larch cladding,100 m²,4000');
  expect(rows.at(-1)).toBe(',Total,,51500');
});

test('project page examples keep plans, forecasts, poster designs, trips and room layouts', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(site);
  await page.getByRole('link', { name: 'Examples' }).click();
  const examples = page.getByRole('group', { name: 'Try an example' });
  const work = examples.getByRole('group', { name: 'Work' });
  const personal = examples.getByRole('group', { name: 'Personal' });
  const pdf = page.getByRole('checkbox', { name: /PDF export/ });
  await expect(page.getByText('This helps 28 teams.')).toBeInViewport();
  await page.setViewportSize({ width: 900, height: 650 });
  await pdf.uncheck();
  await expect(page.getByText('Five days to fill.')).toBeInViewport();
  // Even an empty plan must keep Work and Personal on the same row.
  const agents = work.getByRole('button', { name: 'Agent work' });
  const trip = personal.getByRole('button', { name: 'Day trip' });
  expect((await agents.boundingBox())!.y).toBeCloseTo((await trip.boundingBox())!.y, 0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: /Try autosave and invites/ }).click();
  await expect(page.getByText('This helps 34 teams.')).toBeInViewport();
  await expect(work.getByRole('button', { name: 'Product planning' })).toContainText('34 teams in 5 days');
  await pdf.check();
  await expect(page.getByText(/9 of 5 days.*Over capacity/)).toBeInViewport();

  await examples.getByText('Finance').click();
  const start = page.getByRole('slider', { name: 'Start month' });
  await expect(page.getByText('£4,000 below reserve.')).toBeInViewport();
  await start.press('ArrowRight');
  await expect(page.getByText('July fits exactly.')).toBeInViewport();
  await expect(page.getByRole('img', { name: /Hiring in July leaves £24,000/ })).toBeInViewport();
  await start.press('ArrowRight');
  await expect(page.getByText('£4,000 above reserve.')).toBeInViewport();

  const design = work.getByRole('button', { name: 'Design' });
  await design.click();
  const sunset = page.getByRole('button', { name: 'Sunset' }).locator('img');
  const night = page.getByRole('button', { name: 'Night sky' }).locator('img');
  const platform = page.getByRole('img', { name: /on the station wall/ });
  for (const poster of [sunset, night, platform]) {
    await expect(poster).toBeInViewport({ ratio: 1 });
    await poster.evaluate((img: HTMLImageElement) => img.decode());
  }
  const first = await sunset.getAttribute('src');
  const second = await night.getAttribute('src');
  expect(second).not.toBe(first);
  await expect(platform).toHaveAttribute('src', first!);
  await night.click();
  await expect(platform).toHaveAttribute('src', second!);
  await expect(design).toContainText('Night sky');

  await expect(agents).toContainText('1 decision');
  await agents.click();
  const tasks = page.frameLocator('iframe[title="Harbour Jazz agent tasks"]');
  await expect(tasks.getByText('In Progress (1)')).toBeInViewport();
  await expect(tasks.getByText('Scout')).toBeInViewport();
  await expect(tasks.getByText('Done (1)')).toBeInViewport();
  await expect(tasks.getByText('Buyer')).toBeInViewport();
  await expect(page.getByText('Overview', { exact: true })).toBeInViewport();
  await expect(page.getByRole('img', { name: 'Night sky poster for print' })).toHaveAttribute('src', second!);
  await expect(page.getByText('Plan saved. Not sent.')).toBeInViewport();
  await expect(page.getByText('£90 · Saturday')).toBeInViewport();
  await expect(page.getByText('£120 · Thursday')).toBeInViewport();
  const record = page.getByRole('button', { name: 'Record answer' });
  await expect(record).toBeDisabled();
  await page.getByRole('radio', { name: 'Quay Press' }).check();
  await expect(agents).toContainText('1 decision');
  await record.dblclick();
  await expect(agents).toContainText('Quay Press');
  await expect(page.getByText(/Quay Press.*Saturday.*No order/)).toBeInViewport();

  await trip.click();
  await expect(page.getByText('Box Hill · £28 each')).toBeInViewport();
  const hike = page.getByRole('group', { name: 'Up for a hike?' }).getByRole('button', { name: 'No', exact: true });
  await hike.click();
  await expect(page.getByText('Oxford · £52 each')).toBeInViewport();
  await page.getByRole('group', { name: 'Fancy the sea?' }).getByText('Yes').click();
  await expect(page.getByText('Brighton · £50 each')).toBeInViewport();
  await expect(hike).toBeDisabled();
  await expect(trip).toContainText('Brighton');

  const room = personal.getByRole('button', { name: 'Living room' });
  await room.click();
  const sofa = page.getByRole('slider', { name: 'Sofa width' });
  const plan = page.getByRole('img', { name: /path to the balcony/ });
  const drawing = plan.locator('.sofa');
  await expect(page.getByText('20 cm too wide.')).toBeInViewport();
  await expect(drawing).toBeInViewport({ ratio: 1 });
  const original = (await drawing.boundingBox())!.width;
  await page.getByRole('button', { name: /Try 220 cm/ }).click();
  await expect(plan.getByText('80 cm', { exact: true })).toBeInViewport();
  await expect(page.getByText('An exact fit.')).toBeInViewport();
  expect((await drawing.boundingBox())!.width / original).toBeCloseTo(220 / 240);
  await sofa.press('ArrowLeft');
  await expect(plan.getByText('90 cm', { exact: true })).toBeInViewport();
  await expect(page.getByText('10 cm to spare.')).toBeInViewport();
  await expect(room).toContainText('210 cm');
  await design.click();
  await expect(platform).toHaveAttribute('src', second!);
  await expect(page.getByText('Read: Client brief')).toBeInViewport();
  await agents.click();
  await expect(page.getByText(/Quay Press.*Saturday.*No order/)).toBeInViewport();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(record).toBeDisabled();
  await page.getByRole('radio', { name: 'Metro Print' }).check();
  await record.focus();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.getByText(/Metro Print.*Thursday.*No order/)).toBeInViewport();
  await room.click();
  await expect(sofa).toHaveValue('210');
  await expect(page.getByText('Read: Room notes')).toBeInViewport();

  const finance = work.getByRole('button', { name: 'Finance' });
  await expect(finance).toContainText('August · £28,000 left');
  await finance.click();
  await expect(start).toHaveAttribute('aria-valuetext', 'August');
  await expect(page.getByText('£4,000 above reserve.')).toBeInViewport();
  await expect(page.getByText('Read: Cash budget')).toBeInViewport();
  await page.getByRole('link', { name: /Make your first board/ }).click();
  await expect(page.getByRole('link', { name: 'Install Canvas on this computer' })).toBeInViewport();
  await page.getByRole('link', { name: 'Map your recent work' }).click();
  await expect(page.getByRole('heading', { name: 'Map your recent work' })).toBeInViewport();
  await expect(page.locator('main blockquote').first()).toContainText(
    /private board.*past chats.*current status and next step.*latest reply/is,
  );
  await page.goBack();
  await page.getByRole('link', { name: /Try the cabin exercise/ }).click();
  await expect(page.getByRole('heading', { name: 'Plan a cabin' })).toBeInViewport();
  await expect(page.getByRole('link', { name: 'https://pmxcanvas.com/cabin.webp' })).toBeInViewport();
});

test('project page guided setup takes the chosen estimate to the visitor’s own assistant', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site });
  await page.setViewportSize({ width: 1280, height: 633 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(site);
  const start = page.getByRole('button', { name: 'Try with your AI' });
  await page.getByRole('button', { name: 'Pin budget' }).click();
  await expect(start).toHaveCount(0);
  await send(page).click();
  const estimate = card(page, 'quick-cost').frameLocator('iframe');
  await estimate.getByRole('button', { name: /Larch/ }).press('Enter');
  await expect(estimate.getByText('£45,000')).toBeVisible();
  await expect(start).toBeInViewport();
  await start.click();
  const guide = page.getByRole('dialog', { name: 'Try with your AI' });
  await expect(guide).toContainText('£45,000');
  await guide.getByRole('button', { name: /In a project/ }).click();
  await expectSetupNotice(guide);
  await expect(guide.getByRole('link', { name: /Setup help/ })).toHaveAttribute('href', './docs/#pick-an-assistant');
  const copy = guide.getByRole('button', { name: 'Copy', exact: true });
  async function copyPrompt() {
    await copy.click();
    await expect(guide.getByText('Copied', { exact: true })).toBeVisible();
    return page.evaluate(() => navigator.clipboard.readText());
  }
  const next = guide.getByRole('button', { name: /I see both cards/ });
  await expect(next).toBeInViewport({ ratio: 1 });
  const first = await copyPrompt();
  expect(first).toContain('Skip plugin setup.');
  expect(first).toContain('Ask before installing anything.');
  expect(first).toContain('private preview link');
  expect.soft(first).toMatch(/verify.*workspace.*new private board.*unique name.*\bID\b.*binding.*stop and ask me/i);
  expect.soft(first).toMatch(/exact name and link/i);
  await expect(guide).toContainText(/board name in the top bar.*Home/s);
  expect(first).toContain('£50,000');
  expect(first).toMatch(/£45,000.*flat ground.*larch.*steel/i);
  await next.click();
  await expect(guide).toContainText('Add to context');
  const followUp = await copyPrompt();
  expect(followUp).toContain('Read my pins');
  expect.soft(followUp).toMatch(/same board.*\bID\b.*Budget and Estimate are both pinned.*stop and ask me/i);
  expect(followUp).toContain('£3,000');
  expect(followUp).not.toMatch(/£(45|50),000/);
  await page.keyboard.press('Escape');
  await expect(start).toBeFocused();
  await expect(estimate.getByText('£45,000')).toBeInViewport();

  await page.getByRole('button', { name: 'Open the full project' }).click();
  await page.getByRole('button', { name: 'Pin Anna’s note' }).click();
  await send(page).click();
  await page.getByRole('button', { name: 'Materials' }).click();
  await card(page, 'choices').frameLocator('iframe').getByRole('button', { name: /Zinc/ }).press('Enter');
  await expect(card(page, 'materials')).toContainText('Zinc roof');
  await page.getByRole('button', { name: 'Cabin', exact: true }).click();
  await start.click();
  await guide.getByRole('button', { name: /In a chat app/ }).click();
  await expect(guide.getByRole('link')).toHaveAttribute('href', './docs/#on-a-shared-board');
  await expect.soft(guide).toContainText(/personal Amp Box.*Connect agent.*New task.*Sessions & setup/s);
  await expect(copy).toHaveCount(0);
  await guide.getByRole('button', { name: /I’m connected/ }).click();
  const connected = await copyPrompt();
  expect(connected).not.toMatch(/install|https:/i);
  expect.soft(connected).toMatch(/verify.*folder.*hosted.*exactly one board.*empty.*binding.*stop and ask me/i);
  expect.soft(connected).toMatch(/write only to that ID.*exact name/i);
  await expect(guide).toContainText(/board name in the top bar.*Home/s);
  expect(connected).toMatch(/£51,500.*slope.*larch.*zinc/i);
  await guide.getByRole('button', { name: 'Back' }).click();
  await expect(guide.getByRole('button', { name: /I’m connected/ })).toBeVisible();
  await guide.getByRole('button', { name: 'Back' }).click();
  await guide.getByRole('button', { name: /Already connected/ }).click();
  await expect(guide).toContainText(connected);
  await next.click();
  await context.clearPermissions();
  await context.grantPermissions([], { origin: site });
  await copy.click();
  await expect(guide.getByText('Copy manually')).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(followUp);
  await guide.getByRole('button', { name: 'Return to demo' }).click();
  await expect(start).toBeFocused();
  await expect(card(page, 'estimate').frameLocator('iframe').getByText('£51,500')).toBeInViewport();
  await page.getByRole('button', { name: 'Try flat ground' }).click();
  await expect(card(page, 'estimate').frameLocator('iframe').getByText('£47,500')).toBeInViewport();

  await page.setViewportSize({ width: 320, height: 568 });
  await start.click();
  await guide.getByRole('button', { name: /In a project/ }).click();
  await expect(copy).toBeInViewport({ ratio: 1 });
  await expect(guide).toContainText('£47,500 on flat ground');

  await page.setViewportSize({ width: 667, height: 375 });
  await guide.getByRole('link', { name: /Setup help/ }).focus();
  await next.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await page.keyboard.press('Shift+Tab');
  await expect(copy).toBeFocused();
  const bar = (await guide.locator('.chat-bar').boundingBox())!;
  expect((await copy.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);
});

test('project page copies the setup message and keeps the answer visible at narrow widths', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site });
  await page.goto(site);
  await page.getByRole('link', { name: 'Get started' }).click();
  await expect(page.getByText('any AI assistant that supports MCP')).toBeInViewport();
  await expectSetupNotice(page.locator('#start'));
  const copy = page.getByRole('button', { name: 'Copy', exact: true });
  await expect(copy).toBeInViewport({ ratio: 1 });
  await copy.click();
  await expect(page.getByText('Copied')).toBeVisible();
  const message = await page.evaluate(() => navigator.clipboard.readText());
  expect(message).toContain('https://github.com/pskoett/pmx-canvas/tree/main/skills/pmx-canvas');
  expect(message).toContain('Ask before installing anything.');
  expect(message).toMatch(/unique name.*exact name and link/i);
  await expect(page.getByText(/board name in the top bar.*Home/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(site);
  await page.getByRole('button', { name: 'Pin budget' }).click();
  await expect(send(page)).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Build a cabin' }).click();
  await expect(chat(page)).toBeHidden();
  await page.getByRole('button', { name: 'Meet PMX Canvas' }).click();
  await expect(chat(page)).toBeHidden();
  await expect(card(page, 'quick-cost')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open agent chat' }).click();
  await send(page).click();
  await expect(card(page, 'quick-cost')).toBeInViewport({ ratio: 0.999 });
  await page.getByRole('button', { name: 'Build a cabin' }).click();
  await page.getByRole('button', { name: 'Pin Anna’s note' }).click();
  await page.getByRole('button', { name: 'Close chat' }).click();
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  await expect(page.getByRole('link', { name: /Download CSV/ })).toBeInViewport();
  await page.getByRole('button', { name: 'Cabin', exact: true }).click();
  await page.getByRole('button', { name: 'Open agent chat' }).click();
  await send(page).click();
  await expect(card(page, 'reply').locator('img')).toBeInViewport({ ratio: 0.999 });
  await expect(card(page, 'estimate')).toBeInViewport({ ratio: 0.999 });
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  const csv = card(page, 'csv');
  await csv.scrollIntoViewIfNeeded();
  await expect(csv.getByRole('cell', { name: '52000' })).toBeInViewport({ ratio: 0.999 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.setViewportSize({ width: 640, height: 360 });
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  const costs = csv.getByRole('columnheader', { name: 'Cost (GBP)' });
  const september = card(page, 'forecast').frameLocator('iframe').getByText('Sep', { exact: true });
  await expect(costs).toBeInViewport({ ratio: 0.99 });
  await expect(september).toBeInViewport({ ratio: 0.99 });
  const label = (await september.boundingBox())!;
  const bar = (await page.locator('.guide-action').boundingBox())!;
  expect(label.y + label.height).toBeLessThanOrEqual(bar.y);
});

test.describe('phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 725 } });

  test('project page touch controls stay with the result and a first swipe turns the cabin', async ({ page }) => {
    await page.goto(site);
    await expect(card(page, 'answer').getByText(/connect your own AI assistant/i)).toBeInViewport();
    await expect(card(page, 'answer')).toContainText('Pin what');
    for (const id of ['source', 'drawing']) await expect(card(page, id).locator('img')).toBeInViewport({ ratio: 0.99 });
    const pin = card(page, 'budget').getByRole('button', { name: 'Add to context' });
    const box = (await pin.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await pin.tap();
    await expect(card(page, 'quick-cost')).toHaveCount(0);
    await send(page).tap();
    const project = page.getByRole('button', { name: /Open the full project/ });
    await expect(project).toBeInViewport({ ratio: 1 });
    await expect(card(page, 'quick-cost').frameLocator('iframe').getByText('£48,000')).toBeInViewport();

    await page.setViewportSize({ width: 915, height: 412 });
    await project.tap();
    await page.getByRole('button', { name: 'Pin Anna’s note' }).tap();
    await send(page).tap();
    const estimate = card(page, 'estimate').frameLocator('iframe');
    const larch = estimate.getByRole('button', { name: /Larch/ });
    await expect(estimate.getByText('£52,000')).toBeInViewport();
    await expect(card(page, 'estimate').locator('.viewer-fallback')).toHaveCount(0);
    await expect(larch).toBeInViewport({ ratio: 1 });
    const plan = page.getByRole('button', { name: 'Plan & 3D' });
    await expect(plan).toBeInViewport({ ratio: 1 });
    // Chromium 145 misroutes emulated taps across the sandboxed frame boundary.
    await larch.click();
    await expect(estimate.getByText('£49,000')).toBeInViewport();
    await plan.tap();
    await expect(card(page, 'plan').locator('img')).toBeInViewport();
    const model = card(page, 'model').locator('[data-ready=true] canvas');
    await expect(model).toBeInViewport({ ratio: 0.999, timeout: 15_000 });
    const { x, y, width, height } = (await model.boundingBox())!;
    const frame = () => model.evaluate((el: HTMLCanvasElement) => el.toDataURL());
    const initial = await frame();
    const cdp = await page.context().newCDPSession(page);
    for (const dx of [0, 30, 60, 90]) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: dx ? 'touchMove' : 'touchStart',
        touchPoints: [{ x: x + width / 2 + dx, y: y + height / 2 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await frame()).not.toBe(initial);
  });
});

test.describe('static fallback', () => {
  test.use({ javaScriptEnabled: false });
  test('project page docs put everyday board operations within reach without JavaScript', async ({ page }) => {
    await page.goto(`${site}docs/cli.html`);
    const article = page.getByRole('main');
    await expect(article.getByText(/pmx-canvas board list/).first()).toBeInViewport();
    await article.getByRole('link', { name: 'read the pins' }).click();
    await expect(article.getByText(/pmx-canvas pin --list/).first()).toBeInViewport();
    await article.getByRole('link', { name: 'check a quote' }).click();
    await expect(article.getByText(/pmx-canvas board knowledge list/).first()).toBeInViewport();
    await expect(article.getByText('reviewCards', { exact: true })).toBeInViewport();
    const review = article.locator('pre').filter({ hasText: 'pmx-canvas board lifecycle review' });
    await expect(review).toContainText('expectedBoardId');
    await expect(review).toContainText('expectedContentRevision');
    await article.getByRole('link', { name: 'card types' }).first().click();
    await article.getByRole('table').first().getByRole('link', { name: 'markdown' }).click();
    await expect(page.getByRole('heading', { name: 'Markdown tasks' })).toBeInViewport();

    const guides = page.getByRole('navigation', { name: 'Documentation' });
    await guides.getByRole('link', { name: 'MCP', exact: true }).click();
    await expect(article.getByText(/"mcpServers"/)).toBeInViewport();
    await guides.getByRole('link', { name: 'HTTP API', exact: true }).click();
    await expect(article.getByText(/curl .*\/boards/).first()).toBeInViewport();
    const folder = article.getByRole('row', { name: 'POST /api/canvas/knowledge/folder' });
    await expect(folder).toContainText('lifecycleOverride');
    await guides.getByRole('link', { name: 'Bun SDK' }).click();
    await expect(article.getByText(/import \{ createCanvas \}/)).toBeInViewport();
  });

  test('project page docs distinguish a Pi Roam invitation from hosting a board', async ({ page }) => {
    await page.goto(site);
    const article = page.getByRole('main');
    await article.getByRole('link', { name: /Pi Roam/ }).click();
    await expect(article.getByRole('heading', { level: 1 })).toContainText('Pi Roam');
    await expect(article.getByText('Share → Create link', { exact: true })).toBeVisible();
    await expect(article.getByText('Share → Copy board link', { exact: true })).toBeVisible();
    await page.goBack();
    await article.getByRole('link', { name: /hosted board/ }).click();
    await expect(article.getByRole('link', { name: 'Docker Compose' })).toBeInViewport();
    await article.getByRole('link', { name: /Pi Roam plugin/ }).click();
    await expect(page.getByRole('link', { name: 'Share with Pi Roam', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.setViewportSize({ width: 360, height: 800 });
    await article.getByRole('link', { name: 'Install the plugin' }).click();
    await expect(article.getByText(/bun install --frozen-lockfile/)).toBeInViewport();
    await expect(article.getByText(/pi-roam plugin install/)).toBeVisible();
    const commands = article.locator('pre');
    expect(await commands.evaluateAll((blocks) => blocks.every((b) => b.scrollWidth <= b.clientWidth))).toBe(true);
  });

  test('project page docs lead to a first board, local setup and linked guides without JavaScript', async ({
    page,
  }) => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
    await page.goto(site);
    await expect(page.getByRole('img', { name: /A sketch of a lakeside cabin/ })).toBeVisible();
    await page.getByRole('link', { name: /Use a saved board in a new chat/ }).click();
    await expect(page.getByRole('heading', { name: /Find your boards/ })).toBeInViewport();
    await expect(page.getByText(/Read my pins on the cabin board/)).toBeInViewport();
    await page.goBack();
    await page.getByRole('link', { name: 'Install Canvas on this computer' }).click();
    await expect(page.getByRole('heading', { name: 'Use Canvas on your own' })).toBeInViewport();
    await expect(page.getByText('bun add -g pmx-canvas', { exact: true })).toBeInViewport();
    await page.goBack();
    await page.getByRole('link', { name: 'Docs', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your first board' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Map your recent work' })).toBeInViewport();
    await page.getByRole('main').getByRole('link', { name: 'try the cabin exercise' }).click();
    await expect(page.getByRole('heading', { name: 'Plan a cabin' })).toBeInViewport();
    for (const image of ['plot', 'cabin', 'pine', 'plan', 'timber']) {
      const url = `https://pmxcanvas.com/${image}.webp`;
      await expect(page.locator('blockquote').getByRole('link', { name: url, exact: true })).toHaveAttribute(
        'href',
        url,
      );
    }
    await page.goBack();
    await page.getByRole('link', { name: 'with an assistant' }).click();
    await expect(page.getByRole('heading', { name: 'Pick an assistant' })).toBeInViewport();
    await expect(page.getByText('any AI assistant that supports MCP')).toBeInViewport();
    const options = page.getByRole('table').first();
    for (const name of ['Amp', 'Claude Code', 'ChatGPT desktop app']) {
      await expect(options.getByRole('link', { name, exact: true })).toHaveAttribute('href', /^https:\/\//);
    }
    const amp = options.getByRole('row', { name: /^Amp / });
    await expect(amp).toContainText('setup message');
    await expect(amp).toContainText('browser thread');
    await expect(amp).toContainText('orb');
    await expect(amp).toContainText(/optional Amp plugin/i);
    await page.getByRole('link', { name: 'copy the setup message' }).click();
    await expect(page.getByText(/install PMX Canvas.*Bun/i)).toBeInViewport();
    await expect(page.getByText(/Ask before installing anything/)).toBeInViewport();
    await page.goBack();
    await amp.getByRole('link', { name: /Amp plugin/ }).click();
    await expect(page.getByRole('heading', { name: 'Start in an orb' })).toBeInViewport();
    await expect(page.getByText(/The Amp plugin is optional/)).toBeInViewport();
    const steps = page.getByRole('main').getByRole('list').first();
    await expect(steps).toContainText('.amp/plugins/pmx-canvas');
    await expect(steps).toContainText('PMX Canvas: Open');
    await expect(steps).toContainText('PMX Canvas: Bind');
    await page.goBack();
    await options.getByRole('link', { name: 'Codex', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Use PMX Canvas with Codex' })).toBeInViewport();
    await expect(page.getByText('STDIO', { exact: true })).toBeVisible();
    await expect(page.getByRole('table')).toContainText('PMX_CANVAS_AGENT_SOURCE');
    await expect(page.getByText(/\[mcp_servers\.canvas\]/)).toContainText('PMX_CANVAS_WORKSPACE_ROOT');
    await page.goBack();
    await page.getByRole('link', { name: 'Add the board’s MCP server' }).click();
    await expect(page.getByRole('heading', { name: 'ChatGPT on the web', exact: true })).toBeInViewport();
    await expect(page.getByRole('link', { name: 'ChatGPT Plugins' })).toHaveAttribute(
      'href',
      'https://chatgpt.com/plugins',
    );
    await page.getByRole('link', { name: 'private preview' }).click();
    await expect(page.getByRole('heading', { name: 'Private MCP App preview' })).toBeInViewport();
    await page.goBack();
    await page.goBack();
    await page.getByRole('main').getByRole('link', { name: 'PMX Canvas plugin', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'PMX Canvas plugin' })).toBeInViewport();
    await expect(page.getByRole('link', { name: 'Agent Plugins 1.0' })).toBeInViewport();
    await expect(page.getByRole('link', { name: 'plugins/pmx-canvas' })).toHaveAttribute(
      'href',
      'https://github.com/pskoett/pmx-canvas/tree/main/plugins/pmx-canvas',
    );
    await page.goBack();
    const marketplace = 'https://awesome-copilot.github.com/plugin/pmx-canvas/';
    await expect(options.getByRole('link', { name: 'Awesome Copilot' })).toHaveAttribute('href', marketplace);
    await options.getByRole('link', { name: 'GitHub Copilot' }).click();
    await expect(page.getByRole('heading', { name: 'GitHub Copilot', exact: true })).toBeInViewport();
    await expect(page.getByRole('link', { name: /Awesome Copilot marketplace/ })).toHaveAttribute('href', marketplace);
    await expect(page.getByText('copilot plugin install pmx-canvas@awesome-copilot')).toBeInViewport();
    await expect(page.getByText('copilot plugin install pskoett/pmx-canvas:plugins/pmx-canvas')).toBeInViewport();
    await page.goBack();
    await page.getByRole('link', { name: 'install the Canvas skill' }).click();
    await expect(page.getByRole('heading', { name: 'Quick start: local Canvas' })).toBeInViewport();
    await expect(
      page.getByRole('link', { name: 'install from Awesome Copilot or directly from GitHub' }),
    ).toHaveAttribute('href', 'agent-plugin.html#github-copilot');
    await expect(page.getByRole('link', { name: 'Docker Compose or Bun' })).toHaveAttribute(
      'href',
      'self-hosting.html',
    );
    await page.getByRole('link', { name: 'backup commands' }).click();
    await expect(page.getByRole('heading', { name: 'Backup and restore' })).toBeInViewport();
    await page.getByRole('link', { name: 'Server lifecycle' }).click();
    await expect(page.getByText(/local workbench has no sign-in/i)).toBeInViewport();
    await expect(page.getByRole('link', { name: 'host from source' })).toBeInViewport();
    await page.getByRole('link', { name: 'Verify sign-in before sharing' }).click();
    await expect(page.getByRole('heading', { name: '3. Start privately and verify sign-in' })).toBeInViewport();
    await expect(page.getByText(/docker compose up --build/).first()).toBeInViewport();
    await expect(page.getByText(/docker compose exec .*check-github-sign-in/s)).toBeInViewport();
    await page.getByRole('link', { name: 'Back to top' }).click();
    const bun = page.getByRole('link', { name: 'Use Bun instead', exact: true });
    await expect(bun).toBeInViewport();
    await bun.click();
    await expect(page.getByText(/bun --env-file=canvas.env src\/cli\/index.ts serve/)).toBeInViewport();
    await expect(page.getByText(/bun --env-file=canvas.env scripts\/check-github-sign-in/)).toBeInViewport();
    await page.getByRole('link', { name: 'Enable HTTPS and invite one teammate', exact: true }).click();
    await expect(page.getByText(/reverse_proxy 127\.0\.0\.1:4313/)).toBeInViewport();
    await page.getByRole('link', { name: 'add a second admin' }).click();
    await expect(page.getByRole('heading', { name: 'Add admins and replace the owner' })).toBeInViewport();
    await page.getByRole('link', { name: 'PMX Canvas', exact: true }).click();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByRole('link', { name: 'Documentation', exact: true }).click();
    await page.getByRole('link', { name: 'All guides' }).click();
    await page.getByRole('link', { name: 'Host on your server' }).click();
    const checkout = page.getByText(/git clone https:\/\/github.com\/pskoett/);
    await expect(checkout).toBeInViewport();
    await expect(checkout).toContainText(`v${version}`);
    const commands = page.getByRole('main').locator('pre');
    expect(await commands.evaluateAll((blocks) => blocks.every((b) => b.scrollWidth <= b.clientWidth))).toBe(true);
    await page.getByRole('link', { name: 'All guides' }).click();
    await page.getByRole('link', { name: 'HTTP API', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'HTTP API reference', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: `PMX Canvas ${version} release notes` })).toHaveAttribute(
      'href',
      `https://github.com/pskoett/pmx-canvas/releases/tag/v${version}`,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  });
});
