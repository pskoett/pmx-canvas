import { expect, type Locator, type Page } from '@playwright/test';

export const cursorCards = ['Design', 'Build', 'Review', 'Verify', 'Deliver'].map((title, i) => ({
  type: 'markdown',
  title,
  content: `Work in progress: ${title}`,
  x: 100 + (i % 3) * 385,
  y: 120 + Math.floor(i / 3) * 280,
  width: 360,
  height: 180,
}));

export async function assertCursorLabelsClear(cursors: Locator) {
  const issues = await cursors.evaluateAll((es) => {
    const bounds = document.querySelector('.canvas-viewport')!.getBoundingClientRect();
    const obstacles = Array.from(document.querySelectorAll('.canvas-node, .minimap'), (e) => e.getBoundingClientRect());
    return es.flatMap((e) => {
      const chip = e.querySelector('.agent-cursor-chip')!;
      const r = chip.getBoundingClientRect();
      const outside = r.left < bounds.left || r.right > bounds.right || r.top < bounds.top || r.bottom > bounds.bottom;
      const overlaps = obstacles.some(
        (b) => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top,
      );
      obstacles.push(r);
      return outside || overlaps || getComputedStyle(chip).visibility !== 'visible' ? [chip.textContent] : [];
    });
  });
  expect(issues, 'Labels outside the canvas, hidden or covering another label/card').toEqual([]);
}

/** Fit five neighboring cards, then pan the rightmost pointer to the clipping boundary. */
export async function checkCursorLabels(page: Page, ids: string[], capture: (width: number) => Promise<void>) {
  const selector = ids.map((id) => `.agent-cursor[data-session-id="${id}"]`).join(', ');
  const cursors = page.locator(selector);
  await expect(cursors).toHaveCount(5);
  for (const width of [390, 1440, 2560]) {
    await page.setViewportSize({ width, height: 844 });
    await page.keyboard.press('f');
    await page.waitForTimeout(350); // Fit camera animation
    const edge = async () =>
      Math.max(...(await cursors.locator('svg').evaluateAll((es) => es.map((e) => e.getBoundingClientRect().x))));
    const area = (await page.locator('.canvas-viewport').boundingBox())!;
    const right = area.x + area.width - 12;
    await page.mouse.move(area.x + 24, area.y + area.height / 2);
    await page.mouse.wheel(Math.round((await edge()) - right), 0);
    await expect.poll(async () => Math.abs((await edge()) - right)).toBeLessThan(2);
    await capture(width);
    await assertCursorLabelsClear(cursors);
    const cursor = page.locator(`.agent-cursor[data-session-id="${ids[2]}"]`);
    const glyph = cursor.locator('svg');
    const scale = () =>
      page.locator('.canvas-world').evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
    const initialScale = await scale();
    await page.mouse.wheel(0, -250);
    await expect.poll(scale).toBeGreaterThan(initialScale);
    for (const [x, y] of [
      [area.x + 4, area.y + 4],
      [right, area.y + area.height - 6],
    ]) {
      const tip = (await glyph.boundingBox())!;
      await page.mouse.wheel(Math.round(tip.x - x!), Math.round(tip.y - y!));
      await expect
        .poll(async () => {
          const box = (await glyph.boundingBox())!;
          return Math.max(Math.abs(box.x - x!), Math.abs(box.y - y!));
        })
        .toBeLessThan(2);
      await assertCursorLabelsClear(cursor);
    }
    // The wheel commits its camera after 140 ms and cancels any active Fit animation.
    await page.waitForTimeout(200);
  }
}
