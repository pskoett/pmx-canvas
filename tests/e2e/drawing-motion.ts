import { expect, type Page } from '@playwright/test';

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
  return agent;
}
