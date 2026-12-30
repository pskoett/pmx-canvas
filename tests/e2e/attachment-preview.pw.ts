import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { glb, splitHeights, splitPng, texturedGlb } from '../fixtures/glb.js';
import { withBox } from './with-box.js';

test.use({ deviceScaleFactor: 2 });

const card = (page: Page, title: string) =>
  page.locator('.canvas-node').filter({ has: page.getByText(title, { exact: true }) });

async function readyModelCanvas(container: Locator) {
  const canvas = container.locator('[data-ready="true"] canvas');
  // The first WebGL frame can take longer than 5s on a CPU-only runner, including after reload.
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  return canvas;
}

/** What the canvas shows: how much of it is painted, and a fingerprint of the frame. */
const frame = (canvas: Locator) =>
  canvas.evaluate((el: HTMLCanvasElement) => {
    const { data } = el.getContext('2d')!.getImageData(0, 0, el.width, el.height);
    let painted = 0;
    let print = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! > 0) painted++;
      print = (print * 31 + data[i]! + data[i + 3]!) | 0;
    }
    return { share: painted / (data.length / 4), print };
  });

type Upload = string | { name: string; mimeType: string; buffer: Buffer };

async function attach(page: Page, file: Upload) {
  const count = await page.locator('.canvas-node').count();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  await (await chooser).setFiles(file as string);
  // An earlier model's first WebGL frame can hold the page for more than 5s on a CPU-only runner.
  await expect(page.locator('.canvas-node')).toHaveCount(count + 1, { timeout: 15_000 });
}

async function openWith(page: Page, files: Upload[]) {
  const { board } = await (await page.request.post('/api/canvas/boards', { data: { name: 'Ideas' } })).json();
  await page.request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await page.goto('/workbench');
  for (const file of files) await attach(page, file);
  return board.id as string;
}

test('attachment preview: a 3D model fills its card, turns and survives a rename', async ({ page }, info) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(request.url()));
  await openWith(page, ['tests/fixtures/chair.glb']);
  const model = card(page, 'chair.glb');
  const canvas = await readyModelCanvas(model);
  // Check immediately, before a successful retry could hide a stalled poll.
  expect(await page.getByTestId('connection-banner').isVisible()).toBe(false);
  const first = await frame(canvas);
  // The fixture is large and off-centre: framed right it covers a good part of the card, not all of it.
  expect(first.share).toBeGreaterThan(0.1);
  expect(first.share).toBeLessThan(0.7);
  const place = (await model.boundingBox())!;
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 150, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 250, box.y + 120, { steps: 5 });
  await page.mouse.up();
  const dragged = await frame(canvas);
  expect(dragged.print).not.toBe(first.print);
  expect(await model.boundingBox()).toEqual(place);
  await canvas.focus();
  await page.keyboard.press('ArrowLeft');
  expect((await frame(canvas)).print).not.toBe(dragged.print);
  await model.screenshot({ path: info.outputPath('model.png') });

  await model.getByRole('button', { name: 'Expand (focus mode)' }).click();
  const expanded = page.getByTestId('expanded-node');
  const expandedCanvas = await readyModelCanvas(expanded);
  expect((await expandedCanvas.boundingBox())!.width).toBeGreaterThan(box.width * 1.5);
  // Expanding on a Retina display must not allocate a full double-density framebuffer.
  const pixels = await expandedCanvas.evaluate((el: HTMLCanvasElement) => el.width * el.height);
  expect(pixels).toBeLessThanOrEqual(1024 * 1024);
  expect((await frame(expandedCanvas)).share).toBeGreaterThan(0.1);
  await page.screenshot({ path: info.outputPath('model-expanded.png') });
  await page.keyboard.press('Escape');
  await expect(expanded).toHaveCount(0);

  const id = await model.getAttribute('data-node-id');
  await page.request.patch(`/api/canvas/node/${id}`, { data: { title: 'Oak chair' } });
  await page.reload();
  await readyModelCanvas(card(page, 'Oak chair'));
  expect((await card(page, 'Oak chair').boundingBox())!.height).toBeCloseTo(place.height, 0);
  expect(
    requested.filter(
      (url) => !url.startsWith('blob:') && !url.startsWith('data:') && new URL(url).hostname !== '127.0.0.1',
    ),
  ).toEqual([]);
});

test('attachment preview: a model shows the images inside it and never fetches the ones it links to', async ({
  page,
}, info) => {
  const foreign: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('example.com')) foreign.push(request.url());
  });
  // Larger than a preview needs, so it is also scaled down on the way in.
  await openWith(page, [{ name: 'panels.glb', mimeType: '', buffer: texturedGlb(splitPng(2200)) }]);
  const canvas = await readyModelCanvas(card(page, 'panels.glb'));
  await card(page, 'panels.glb').screenshot({ path: info.outputPath('textured.png') });
  const { blue, yellow } = await canvas.evaluate(splitHeights);
  expect(blue).toBeLessThan(yellow - 0.1);
  expect(foreign).toEqual([]);
});

test('attachment preview: long audio is not decoded, unsafe types are dropped and a late draft waits', async ({
  page,
  request,
}, info) => {
  await page.addInitScript(() => {
    const decode = OfflineAudioContext.prototype.decodeAudioData;
    document.addEventListener('DOMContentLoaded', () => (document.documentElement.dataset.decoded = '0'));
    OfflineAudioContext.prototype.decodeAudioData = function (...args) {
      document.documentElement.dataset.decoded = String(Number(document.documentElement.dataset.decoded) + 1);
      return decode.apply(this, args);
    };
  });
  // Eleven minutes of 8 kHz mono: small on disk, and the shape of a far longer compressed recording.
  const samples = 11 * 60 * 8000;
  const long = Buffer.alloc(44 + samples);
  long.write('RIFF');
  long.writeUInt32LE(36 + samples, 4);
  long.write('WAVEfmt ', 8);
  long.writeUInt32LE(16, 16);
  long.writeUInt16LE(1, 20);
  long.writeUInt16LE(1, 22);
  long.writeUInt32LE(8000, 24);
  long.writeUInt32LE(8000, 28);
  long.writeUInt16LE(1, 32);
  long.writeUInt16LE(8, 34);
  long.write('data', 36);
  long.writeUInt32LE(samples, 40);
  const video = readFileSync('tests/fixtures/tour.webm');
  const boardId = await openWith(page, [
    { name: 'meeting.wav', mimeType: 'audio/wav', buffer: long },
    { name: 'tour.webm', mimeType: 'application/xhtml+xml;x=1', buffer: video },
  ]);
  await expect(card(page, 'meeting.wav').getByText('0:00 / 11:00')).toBeVisible();
  const decoded = () => page.evaluate(() => document.documentElement.dataset.decoded);
  await page.waitForTimeout(500);
  expect(await decoded()).toBe('0');
  await attach(page, 'tests/fixtures/jingle.wav');
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
  await expect.poll(decoded).toBe('1');

  const tour = card(page, 'tour.webm');
  await expect(tour.locator('[data-ready="true"] video')).toBeVisible();
  const type = await tour
    .locator('video')
    .evaluate(async (el: HTMLVideoElement) => (await (await fetch(el.src)).blob()).type);
  expect(type).toBe('application/octet-stream');
  await tour.locator('video').dblclick();
  await expect(page.getByRole('menu')).toHaveCount(0);

  await tour.hover();
  await tour.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Ask agent to import' }).click();
  await expect(tour.getByText('Waiting for agent', { exact: true })).toBeVisible();
  await tour.getByRole('button', { name: 'Expand (focus mode)' }).click();
  const expanded = page.getByTestId('expanded-node');
  await expanded.getByRole('button', { name: 'Play tour.webm' }).click();
  await expect(expanded.getByText('Waiting for agent', { exact: true })).toBeVisible();
  const { imports } = await (await request.get(`/api/canvas/imports?boardId=${boardId}`)).json();
  const job = imports.find((entry: { status: string }) => entry.status === 'requested');
  const submitted = await request.post(`/api/canvas/imports/${job.id}/submit`, {
    data: { agentDescription: 'fixture', sections: [{ title: 'Tour', markdown: 'A tour.', reference: '0:00' }] },
  });
  expect(submitted.ok()).toBe(true);
  await expect(expanded.getByRole('button', { name: /Review Markdown/ })).toBeVisible();
  await expect(expanded.locator('video')).toBeVisible();
  await page.screenshot({ path: info.outputPath('late-draft.png') });
});

test('attachment preview: video and audio play, seek and mute in the card', async ({ page }, info) => {
  await openWith(page, ['tests/fixtures/tour.webm', 'tests/fixtures/jingle.wav']);
  for (const [name, length] of [
    ['tour.webm', '0:04'],
    ['jingle.wav', '0:06'],
  ] as const) {
    const player = card(page, name);
    await expect(player.locator('[data-ready="true"]')).toBeVisible();
    await expect(player.getByText(`0:00 / ${length}`)).toBeVisible();
    const position = player.getByRole('slider', { name: `Position in ${name}` });
    // Space must reach the button instead of panning the board.
    await player.getByRole('button', { name: `Play ${name}` }).focus();
    await page.keyboard.press('Space');
    await expect(player.getByRole('button', { name: `Pause ${name}` })).toBeVisible();
    await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(0.2);
    await player.getByRole('button', { name: `Pause ${name}` }).click();
    await position.fill('3');
    await expect(player.getByText(`0:03 / ${length}`)).toBeVisible();
    await player.getByRole('button', { name: `Mute ${name}` }).click();
    await expect(player.getByRole('button', { name: `Unmute ${name}` })).toBeVisible();
    await player.screenshot({ path: info.outputPath(`${name}.png`) });
  }
  // The waveform follows the file: this one gets louder, and half of it has played.
  const heights = await card(page, 'jingle.wav')
    .locator('.attachment-waveform rect')
    .evaluateAll((bars) => bars.map((bar) => Number(bar.getAttribute('height'))));
  expect(Math.max(...heights.slice(-20))).toBeGreaterThan(Math.max(...heights.slice(0, 20)) * 2);
  await expect(card(page, 'jingle.wav').locator('.is-played')).toHaveCount(40);

  // One recording never plays twice: the expanded view takes over.
  const video = card(page, 'tour.webm');
  await video.getByRole('button', { name: 'Play tour.webm' }).click();
  await video.getByRole('button', { name: 'Expand (focus mode)' }).click();
  await expect(page.getByTestId('expanded-node').locator('[data-ready="true"] video')).toBeVisible();
  await expect(page.locator('video')).toHaveCount(1);
});

test('attachment preview: unreadable files explain themselves and the menu asks the agent', async ({ page }, info) => {
  const bytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 0xff, 0xfe]);
  await openWith(page, [
    { name: 'broken.glb', mimeType: '', buffer: bytes },
    { name: 'chair.blend', mimeType: '', buffer: Buffer.concat([bytes, Buffer.from('blend')]) },
    {
      name: 'packed.glb',
      mimeType: '',
      buffer: glb(
        {
          asset: { version: '2.0' },
          extensionsUsed: ['KHR_draco_mesh_compression'],
          extensionsRequired: ['KHR_draco_mesh_compression'],
          // Not UTF-8 text once binary data follows, like any real model.
          buffers: [{ byteLength: 4 }],
        },
        Buffer.from([0xff, 0xfe, 0, 1]),
      ),
    },
  ]);
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
  await expect(card(page, 'packed.glb').getByText(/uses mesh or texture compression/)).toBeVisible();
  const broken = card(page, 'broken.glb');
  await expect(broken.getByText('This model could not be opened')).toBeVisible();
  await expect(broken.getByText('The file may be damaged. The original is still attached.')).toBeVisible();
  await page.route('**/attachments/*/bytes', (route) => route.abort('connectionfailed'));
  await broken.getByRole('button', { name: 'Try again' }).click();
  await expect(broken.getByText(/Check your connection/)).toBeVisible();
  await page.unroute('**/attachments/*/bytes');

  const other = card(page, 'chair.blend');
  await expect(other.getByText('No preview for BLEND files')).toBeVisible();
  await other.hover();
  await other.getByRole('button', { name: 'More actions' }).click();
  await expect(
    page.getByText('Allows the agent to process this file with its tools and model provider.'),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath('menu.png') });
  await page.getByRole('menuitem', { name: 'Ask agent to import' }).click();
  await expect(other.getByText('Waiting for agent', { exact: true })).toBeVisible();
  await expect(other.getByText('No preview for BLEND files')).toBeVisible();
  await other.screenshot({ path: info.outputPath('requested.png') });
  await other.getByRole('button', { name: 'Cancel import' }).click();
  await expect(other.getByText('Waiting for agent', { exact: true })).toHaveCount(0);

  const download = page.waitForEvent('download');
  await other.getByRole('button', { name: 'Download original' }).click();
  expect((await download).suggestedFilename()).toBe('chair.blend');
});

test('attachment preview: a board opened through a portal card shows, saves and accepts files', async ({
  page,
  request,
}, info) => {
  const destination = await openWith(page, [
    { name: 'panels.glb', mimeType: '', buffer: texturedGlb(splitPng(64)) },
    'tests/fixtures/tour.webm',
    { name: 'chair.blend', mimeType: '', buffer: Buffer.from([0x42, 0x4c, 0x45, 0x4e, 0xff, 0xfe, 0]) },
    { name: 'brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 brief') },
  ]);
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Source' } })).json();
  await request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await request.post('/api/canvas/node', {
    data: { type: 'board', data: { boardId: destination }, x: 130, y: 100, width: 320, height: 250 },
  });
  await page.goto('/workbench');
  await page.getByRole('button', { name: 'Open board' }).click();
  await expect(page.locator('.canvas-node')).toHaveCount(4);
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();

  const model = await readyModelCanvas(card(page, 'panels.glb'));
  const { blue, yellow } = await model.evaluate(splitHeights);
  expect(blue).toBeLessThan(yellow - 0.1);
  const before = await frame(model);
  await model.focus();
  await page.keyboard.press('ArrowLeft');
  expect((await frame(model)).print).not.toBe(before.print);

  const tour = card(page, 'tour.webm');
  await tour.getByRole('button', { name: 'Play tour.webm' }).click();
  await expect
    .poll(async () => Number(await tour.getByRole('slider', { name: 'Position in tour.webm' }).inputValue()))
    .toBeGreaterThan(0.2);
  const saved = page.waitForEvent('download');
  await tour.getByRole('button', { name: 'Download original' }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe('tour.webm');
  expect(readFileSync((await file.path())!)).toEqual(readFileSync('tests/fixtures/tour.webm'));
  const pdf = page.waitForEvent('download');
  await card(page, 'brief.pdf')
    .getByRole('link', { name: /Download original/ })
    .click();
  expect(readFileSync((await (await pdf).path())!).toString()).toBe('%PDF-1.4 brief');

  const other = card(page, 'chair.blend');
  await other.hover();
  await other.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Ask agent to import' }).click();
  await expect(other.getByText('Waiting for agent', { exact: true })).toBeVisible();

  // A file added during the visit belongs to the visited board, not the one behind it.
  await attach(page, 'tests/fixtures/jingle.wav');
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
  await expect(card(page, 'jingle.wav').locator('[data-ready="true"]')).toBeVisible();
  await page.screenshot({ path: info.outputPath('portal.png') });
  await page.reload();
  await readyModelCanvas(card(page, 'panels.glb'));
  await page.goBack();
  await expect(page.locator('.board-switcher-name')).toHaveText('Source');
  await expect(page.locator('.canvas-node')).toHaveCount(1);
  await expect(page.locator('video')).toHaveCount(0);
});

test('attachment preview: a hosted portal shows files to the owner and to a guest who can only read', async ({
  page,
  browser,
}, info) => {
  await withBox(async ({ origin, boards }) => {
    const guest = await browser.newContext({ deviceScaleFactor: 2 });
    try {
      await page.goto(`${origin}/?board=${boards[0]}`);
      await page.locator('.board-node').getByRole('button', { name: 'Open board' }).click();
      await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
      // Attached during the visit, so these must land on the visited board.
      await attach(page, { name: 'panels.glb', mimeType: '', buffer: texturedGlb(splitPng(64)) });
      await attach(page, 'tests/fixtures/tour.webm');
      await guest.addCookies([{ name: 'fixture-subject', value: 'Peter', url: origin }]);
      const peter = await guest.newPage();
      await peter.goto(`${origin}/?board=${boards[0]}`);
      await peter.locator('.board-node').getByRole('button', { name: 'Open board' }).click();
      for (const [who, visitor] of [
        ['owner', page],
        ['reader', peter],
      ] as const) {
        await expect(visitor.locator('.canvas-node')).toHaveCount(3);
        // The top bar folds Fit into a menu at some widths; the shortcut works at all of them.
        await visitor.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await visitor.keyboard.press('f');
        const model = await readyModelCanvas(card(visitor, 'panels.glb'));
        const { blue, yellow } = await model.evaluate(splitHeights);
        expect(blue).toBeLessThan(yellow - 0.1);
        const tour = card(visitor, 'tour.webm');
        await tour.getByRole('button', { name: 'Play tour.webm' }).click();
        await expect
          .poll(async () => Number(await tour.getByRole('slider', { name: 'Position in tour.webm' }).inputValue()))
          .toBeGreaterThan(0.2);
        const saved = visitor.waitForEvent('download');
        await tour.getByRole('button', { name: 'Download original' }).click();
        expect(readFileSync((await (await saved).path())!)).toEqual(readFileSync('tests/fixtures/tour.webm'));
        await visitor.screenshot({ path: info.outputPath(`hosted-portal-${who}.png`) });
        await visitor.getByRole('button', { name: 'Back to Research' }).click();
        await expect(visitor.getByText('Reading Research', { exact: true })).toBeVisible();
        await expect(card(visitor, 'tour.webm')).toHaveCount(0);
      }
    } finally {
      await guest.close();
    }
  }, 'viewers');
});
