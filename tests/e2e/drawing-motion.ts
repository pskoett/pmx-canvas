import { expect, type Page } from '@playwright/test';

/** Pen already active. Keep writes in flight while drawing 16 separate marks, including dots. */
export async function checkHandwriting(page: Page) {
  const persisted = page.locator('.annotation-layer path');
  const before = await persisted.count();
  const gate = Promise.withResolvers<void>();
  const route = '**/api/canvas/annotation';
  const statuses: number[] = [];
  page.on('response', (r) => {
    if (r.url().endsWith('/api/canvas/annotation')) statuses.push(r.status());
  });
  await page.route(route, async (r) => {
    await gate.promise;
    await r.continue();
  });
  try {
    // Write USERS. The R's diagonal is its own stroke; the final dot is a tap.
    // biome-ignore format: each line is one handwritten letter
    const strokes: [number, number][][] = [
      [[0, 0], [0, 25]], [[0, 25], [4, 32], [14, 32], [18, 25]], [[18, 25], [18, 0]],
      [[50, 2], [44, 0], [34, 0], [30, 5], [30, 11]], [[30, 11], [34, 15], [45, 18], [50, 22]], [[50, 22], [50, 28], [46, 32], [30, 32]],
      [[64, 0], [64, 32]], [[64, 0], [83, 0]], [[64, 15], [79, 15]], [[64, 32], [83, 32]],
      [[98, 32], [98, 0]], [[98, 0], [110, 0], [116, 5], [116, 11], [111, 16], [98, 16]], [[100, 16], [117, 32]],
      [[149, 2], [143, 0], [134, 0], [129, 5], [129, 12], [135, 16]], [[135, 16], [145, 18], [149, 22], [149, 28], [143, 32], [129, 32]], [[160, 32]],
    ];
    for (const [start, ...rest] of strokes) {
      await page.mouse.move(320 + start![0], 320 + start![1]);
      await page.mouse.down();
      for (const [x, y] of rest) await page.mouse.move(320 + x, 320 + y);
      await page.mouse.up();
    }
    await expect(page.locator('.pen-preview path[d]')).toHaveCount(16);
  } finally {
    gate.resolve();
  }
  await expect.poll(() => statuses.length).toBe(16);
  expect(statuses).toEqual(Array(16).fill(200));
  await page.unroute(route);
  await expect(persisted).toHaveCount(before + 16);
  const paths = () =>
    persisted.evaluateAll((els) =>
      els.map((el) => [el.getAttribute('data-annotation-id'), el.getAttribute('d')]).sort(),
    );
  const ink = await paths();
  const notes = page.locator('.annotation-layer text', { hasText: 'a users grid' });
  const noteCount = await notes.count();
  await page.getByRole('button', { name: 'Text note', exact: true }).click();
  const input = page.locator('.annotation-text-input');
  await page.mouse.click(320, 388);
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await page.mouse.click(320, 388);
  await page.mouse.click(700, 480);
  await expect(input).toHaveCount(0);
  await page.mouse.click(320, 388);
  await page.keyboard.type('a users grid');
  await expect(input).toHaveValue('a users grid');
  await page.keyboard.press('Enter');
  await expect(notes).toHaveCount(noteCount + 1);
  expect(statuses.length).toBe(17);
  await page.reload();
  await expect(persisted).toHaveCount(before + 16);
  expect(await paths()).toEqual(ink);
  await expect(notes).toHaveCount(noteCount + 1);
}

/** Same workload for a packaged baseline and candidate: eight 48-unit extensions at 100 ms intervals. */
export async function measureDrawing(
  page: Page,
  session: string,
  edit: (op: string, args: object) => Promise<{ data: { id: string }; error?: string }>,
) {
  const points = [
    { x: 200, y: 410 },
    { x: 248, y: 410 },
  ];
  await page.bringToFront();
  const result = await edit('annotation.add', { points, color: '#92dcff' });
  expect(result.error).toBeUndefined();
  const selector = '.annotation-layer path[stroke="#92dcff"]';
  await expect(page.locator(selector)).toHaveCount(1);
  await page.waitForTimeout(1300);
  const recording = await page.evaluateHandle(
    ({ selector, session }) => {
      const path = document.querySelector<SVGPathElement>(selector)!;
      const cursor = document.querySelector(`.agent-cursor[data-session-id="${session}"] svg`)!;
      const frames: { time: number; ink: number; gap: number }[] = [];
      let frame = 0;
      const read = () => {
        const matrix = path.getScreenCTM()!;
        const length = path.getTotalLength() - (parseFloat(getComputedStyle(path).strokeDashoffset) || 0);
        const tip = path.getPointAtLength(length);
        const glyph = cursor.getBoundingClientRect();
        frames.push({
          time: Date.now(),
          ink: tip.x,
          gap: Math.hypot(tip.x - (glyph.x - matrix.e) / matrix.a, tip.y - (glyph.y - matrix.f) / matrix.d),
        });
        frame = requestAnimationFrame(read);
      };
      read();
      return {
        stop() {
          cancelAnimationFrame(frame);
          return frames;
        },
      };
    },
    { selector, session },
  );
  const start = Date.now();
  for (let i = 1; i <= 8; i++) {
    points.push({ x: 248 + 48 * i, y: 410 - 68 * Math.sin((i * Math.PI) / 4) });
    const update = await edit('annotation.update', { id: result.data.id, points });
    expect(update.error).toBeUndefined();
    await page.waitForTimeout(Math.max(0, start + i * 100 - Date.now()));
  }
  await page.waitForTimeout(400);
  const frames = await recording.evaluate((r) => r.stop());
  const first = frames.findIndex((f) => f.ink > 248.5);
  const last = frames.findIndex((f) => f.ink >= 631.9);
  expect(first).toBeGreaterThan(0);
  expect(last).toBeGreaterThan(first);
  const active = frames.slice(first, last + 1);
  const steps = active.map((f, i) => f.ink - frames[first + i - 1]!.ink);
  const agent = {
    frames: active.length,
    firstFrameMs: active[0]!.time - start,
    stalls: steps.filter((s) => s < 0.1).length,
    jumps: steps.filter((s) => s > 32).length,
    maxStep: Math.max(...steps),
    movingFrames: steps.filter((s) => s >= 0.1 && s < 32).length,
    elapsedMs: active.at(-1)!.time - frames[first - 1]!.time,
    maxTipGap: Math.max(...active.map((f) => f.gap)),
  };
  await edit('annotation.remove', { id: result.data.id });
  await page.getByRole('button', { name: 'Draw (A)', exact: true }).click();
  const humanProbe = await page.evaluateHandle(() => {
    const samples: number[] = [];
    let eventTime = 0;
    const move = (e: PointerEvent) => {
      if (e.buttons === 1) eventTime = performance.now();
    };
    window.addEventListener('pointermove', move, true);
    const observer = new MutationObserver((records) => {
      if (eventTime && records.some((r) => r.target instanceof SVGPathElement && r.attributeName === 'd')) {
        samples.push(performance.now() - eventTime);
        eventTime = 0;
      }
    });
    observer.observe(document.querySelector('.canvas-world')!, {
      attributes: true,
      attributeFilter: ['d'],
      subtree: true,
    });
    return {
      stop() {
        observer.disconnect();
        window.removeEventListener('pointermove', move, true);
        return samples.sort((a, b) => a - b);
      },
    };
  });
  await page.mouse.move(340, 480);
  await page.mouse.down();
  for (const [x, y] of [
    [480, 420],
    [620, 490],
    [760, 420],
  ])
    await page.mouse.move(x!, y!, { steps: 16 });
  await page.mouse.up();
  const samples = await humanProbe.evaluate((p) => p.stop());
  expect(samples.length).toBeGreaterThan(20);
  console.log(
    'Ink motion',
    JSON.stringify({
      agent,
      human: {
        samples: samples.length,
        pointerToPathP50Ms: samples[Math.floor(samples.length * 0.5)],
        pointerToPathP95Ms: samples[Math.floor(samples.length * 0.95)],
      },
    }),
  );
  await expect(page.locator('.pen-preview path[d]')).toHaveCount(0);
  await checkHandwriting(page);
  return agent;
}
