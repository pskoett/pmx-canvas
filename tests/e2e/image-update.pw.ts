import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withBox } from './with-box.js';
import { expect, test } from './workspace-fixture.js';

test('image cards show the full illustration and caption, with dimensions on expand', async ({ page, request }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await request.post('/api/canvas/clear');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="100%" height="100%" fill="teal"/></svg>';
  const caption = 'The path passes north of the pine.';
  const { id } = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'image',
        title: 'Access',
        content: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
        data: { alt: 'Path across the slope', caption },
        x: 80,
        y: 80,
        width: 360,
        height: 300,
      },
    })
  ).json();
  await page.goto('/workbench');
  const card = page.locator(`[data-node-id="${id}"]`);
  const image = card.getByRole('img', { name: 'Path across the slope' });
  await expect(image).toHaveJSProperty('naturalWidth', 1200);
  await expect(card.getByText(caption)).toHaveCSS('font-size', '13px');
  await expect(card).not.toContainText('1200×600');
  const { width, height } = (await image.boundingBox())!;
  expect(width).toBeGreaterThan((await card.boundingBox())!.width * 0.98);
  expect(width / height).toBeCloseTo(2, 1);
  await image.hover();
  await page.mouse.wheel(0, -100);
  await card.getByRole('button', { name: 'Reset zoom' }).click();
  await expect(image).toHaveJSProperty('naturalWidth', 1200);
  expect((await image.boundingBox())!.width).toBeCloseTo(width);
  await card.getByRole('button', { name: 'Expand (focus mode)' }).click();
  const panel = page.getByRole('dialog', { name: 'Access' });
  const expanded = panel.getByRole('img', { name: 'Path across the slope' });
  await expect(expanded).toHaveCSS('opacity', '1');
  await expect(expanded).toBeInViewport({ ratio: 0.99 });
  await expect(panel).toContainText('1200×600');
  await expect(panel).toContainText(caption);
});

test('a tall expanded image can reach native size, pan and reset to fit', async ({ page, request }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await request.post('/api/canvas/clear');
  // A fractional fit height rounded up to 509px would stop just short of native size at 24×.
  const height = 12_216;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="${height}"><text x="20" y="6000">Detail</text></svg>`;
  const content = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  await request.post('/api/canvas/node', { data: { type: 'image', title: 'Screenshot', content, x: 80, y: 80 } });
  await page.goto('/workbench');
  await page.getByRole('button', { name: 'Expand (focus mode)' }).click();
  const panel = page.getByRole('dialog', { name: 'Screenshot' });
  const image = panel.getByRole('img');
  await expect(image).toHaveCSS('opacity', '1');
  await expect(image).toBeInViewport({ ratio: 0.99 });
  const fit = (await image.boundingBox())!;
  await image.hover();
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await image.boundingBox())!.height).toBeGreaterThanOrEqual(height - 1);
  const top = (await image.boundingBox())!.y;
  await page.mouse.down();
  await page.mouse.move(fit.x + fit.width / 2, fit.y + fit.height / 2 + 100, { steps: 5 });
  await page.mouse.up();
  expect((await image.boundingBox())!.y).toBeCloseTo(top + 100, 0);
  await panel.getByRole('button', { name: 'Reset zoom' }).click();
  await expect(image).toBeInViewport({ ratio: 0.99 });
  expect(await image.boundingBox()).toEqual(fit);
});

for (const transport of ['poll', 'sse']) {
  test(`${transport} reuses inline images on edits and delivers changed bytes`, async ({ page, request }) => {
    const picture = (width: number) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="60">${' '.repeat(9000)}</svg>`;
      return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    };
    const { id } = await (
      await request.post('/api/canvas/node', {
        data: { type: 'image', title: 'Initial', content: picture(80), x: 80, y: 100 },
      })
    ).json();
    const sizes: number[] = [];
    const session = await page.context().newCDPSession(page);
    await session.send('Network.enable');
    session.on('Network.eventSourceMessageReceived', ({ eventName, data }) => {
      if (eventName === 'canvas-node-update') sizes.push(data.length);
    });
    page.on('response', async (response) => {
      if (!response.url().includes('/api/workbench/poll')) return;
      const body = await response.json().catch(() => null);
      for (const entry of body?.events ?? [])
        if (entry.event === 'canvas-node-update') sizes.push(JSON.stringify(entry.payload).length);
    });
    await page.goto(`/workbench?transport=${transport}`);
    const card = page.locator(`[data-node-id="${id}"]`);
    const img = card.locator('.image-node img');
    await expect(img).toHaveJSProperty('naturalWidth', 80);
    await request.patch(`/api/canvas/node/${id}`, { data: { title: 'Renamed' } });
    await expect(card).toContainText('Renamed');
    await expect(img).toHaveJSProperty('naturalWidth', 80);
    await expect.poll(() => sizes[0]).toBeLessThan(4096);
    await request.patch(`/api/canvas/node/${id}`, { data: { content: picture(120) } });
    await expect(img).toHaveJSProperty('naturalWidth', 120);
    await page.reload();
    await expect(img).toHaveJSProperty('naturalWidth', 120);
  });
}

test('image patches replace served bytes and refresh the open card', async ({ page, request, workspaceFiles }) => {
  expect((await request.post('/api/canvas/clear')).ok()).toBe(true);
  const image = (width: number) => {
    const path = join(workspaceFiles, `${width}.svg`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="80"><rect width="100%" height="100%" fill="teal"/></svg>`;
    writeFileSync(path, svg);
    return { path, svg, width };
  };
  const first = image(100);
  const second = image(200);
  const created = await request.post('/api/canvas/node', {
    data: { type: 'image', content: first.path, x: 60, y: 60 },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  await page.goto('/workbench');
  const img = page.locator(`[data-node-id="${id}"] .image-node img`);
  const check = async (expected: typeof first) => {
    const response = await request.get(`/api/canvas/image/${id}`);
    expect(await response.text()).toBe(expected.svg);
    await expect(img).toBeVisible();
    await expect(img).toHaveJSProperty('naturalWidth', expected.width);
  };
  await check(first);
  for (const [data, expected] of [
    [{ data: { src: second.path, path: second.path } }, second],
    [{ data: { src: first.path } }, first],
    [{ content: second.path }, second],
  ] as const) {
    expect((await request.patch(`/api/canvas/node/${id}`, { data })).ok()).toBe(true);
    await check(expected);
  }
  await page.reload();
  await check(second);
});

test('Box image edits accept inline replacements and keep workspace paths local', async ({ page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    await page.goto(`${origin}/?board=${board}`);
    await expect(page.getByText('Reading Research', { exact: true })).toBeVisible();
    const inline = (width: number) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="80"/>`)}`;
    const write = (data: object, id = '') =>
      page.evaluate(
        async ({ board, data, id }) => {
          const response = await fetch(`/api/canvas/node${id ? `/${id}` : ''}`, {
            method: id ? 'PATCH' : 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-pmx-board': board,
              'x-pmx-workbench': '1',
              'idempotency-key': crypto.randomUUID(),
            },
            body: JSON.stringify(data),
          });
          return { status: response.status, body: await response.json() };
        },
        { board, data, id },
      );
    const { body: created } = await write({ type: 'image', content: inline(100), x: 540, y: 340 });
    const img = page.locator(`[data-node-id="${created.id}"] .image-node img`);
    await expect(img).toHaveJSProperty('naturalWidth', 100);
    const expectedContentRevision = created.contentRevision;
    const rejected = await write({ content: 'local.png', expectedContentRevision }, created.id);
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toContain('Use an uploaded image or URL');
    expect((await write({ content: inline(200), expectedContentRevision }, created.id)).status).toBe(200);
    await expect(img).toHaveJSProperty('naturalWidth', 200);
  });
});
