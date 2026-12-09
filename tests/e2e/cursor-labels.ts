import { expect, type Locator, type Page } from '@playwright/test';

/** Sample rendered frames, not just the settled camera: a displaced cursor can glide back before a poll. */
export async function checkCursorZoom(page: Page, cardId: string, onCard: string[], parked: string[] = []) {
  await page.setViewportSize({ width: 1440, height: 844 });
  await page.bringToFront();
  await page.keyboard.press('f');
  for (const id of [...onCard, ...parked])
    await expect(page.locator(`.agent-cursor[data-session-id="${id}"] svg`)).toBeInViewport();
  await page.waitForTimeout(400); // Let Fit and any initial card handoff settle.
  const area = (await page.locator('.canvas-viewport').boundingBox())!;
  for (const [i, id] of parked.entries()) {
    const glyph = (await page.locator(`.agent-cursor[data-session-id="${id}"] svg`).boundingBox())!;
    expect(glyph.x - area.x).toBeCloseTo(32, 0);
    expect(glyph.y - area.y).toBeCloseTo(32 + 28 * i, 0);
  }
  const probe = await page.evaluateHandle(
    ({ cardId, onCard, parked }) => {
      const card = document.querySelector(`.canvas-node[data-node-id="${cardId}"]`)!;
      const world = document.querySelector('.canvas-world')!;
      const positions = () => {
        const rect = card.getBoundingClientRect();
        const scale = new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
        return [...onCard, ...parked].flatMap((id, i) => {
          const cursor = document.querySelector(`.agent-cursor[data-session-id="${id}"]`)!;
          const tip = cursor.querySelector('svg')!.getBoundingClientRect();
          if (i < onCard.length) return [tip.x - (rect.right - 28 * scale), tip.y - (rect.top + 16 * scale)];
          const chip = cursor.querySelector('.agent-cursor-chip')!.getBoundingClientRect();
          return [tip.x, tip.y, chip.x, chip.y];
        });
      };
      const initial = positions();
      const peak = initial.map(() => 0);
      let error = 0,
        frame = 0;
      const sample = () => {
        positions().forEach((n, i) => {
          error = Math.max(error, Math.abs(n - initial[i]!));
          peak[i] = Math.max(peak[i]!, Math.abs(n - initial[i]!));
        });
        frame = requestAnimationFrame(sample);
      };
      sample();
      return {
        stop() {
          cancelAnimationFrame(frame);
          return { error, peak, initial };
        },
      };
    },
    { cardId, onCard, parked },
  );
  const camera = () => page.locator('.canvas-world').evaluate((el) => getComputedStyle(el).transform);
  const change = async (input: () => Promise<void>) => {
    const before = await camera();
    await input();
    await expect.poll(camera).not.toBe(before);
    await page.waitForTimeout(250); // Include the old 220ms rebound.
  };
  await page.mouse.move(800, 420, { steps: 12 });
  for (const delta of [-100, 100]) await change(() => page.mouse.wheel(0, delta));
  // Chromium delivers trackpad pinch as a Ctrl-modified wheel with smooth deltas.
  await page.keyboard.down('Control');
  for (const delta of [-14, 14]) await change(() => page.mouse.wheel(0, delta));
  await page.keyboard.up('Control');
  await change(() => page.mouse.wheel(45, 12));
  for (const name of ['Zoom in', 'Zoom out']) {
    const button = page.getByRole('button', { name, exact: true });
    if (await button.isVisible()) await change(() => button.click());
    else {
      await page.getByRole('button', { name: /^More: export/ }).click();
      await change(() => page.getByRole('menuitem', { name, exact: true }).click());
    }
  }
  const report = await probe.evaluate((p) => p.stop());
  console.log('Zoom anchor samples:', JSON.stringify(report));
  return report.error;
}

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
  // Chromium's synthetic wheel takes device pixels; DOM bounds use CSS pixels.
  const dpr = await page.evaluate(() => devicePixelRatio);
  const pan = (x: number, y: number) => page.mouse.wheel(Math.round(x * dpr), Math.round(y * dpr));
  for (const width of [390, 1440, 2560]) {
    await page.setViewportSize({ width, height: 844 });
    await page.keyboard.press('f');
    await page.waitForTimeout(350); // Fit camera animation
    const edge = async () =>
      Math.max(...(await cursors.locator('svg').evaluateAll((es) => es.map((e) => e.getBoundingClientRect().x))));
    const area = (await page.locator('.canvas-viewport').boundingBox())!;
    const right = area.x + area.width - 12;
    await page.mouse.move(area.x + 24, area.y + area.height / 2);
    await pan((await edge()) - right, 0);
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
      await pan(tip.x - x!, tip.y - y!);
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
