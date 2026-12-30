import { type APIRequestContext, expect, test, type Page } from '@playwright/test';
import { withBox } from './with-box.js';

type Point = [number, number];

/** Real multi-touch input: Playwright's touchscreen only taps with one finger. */
async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  return {
    send,
    async drag(from: Point[], to: Point[], hold = 0) {
      await send('touchStart', from);
      if (hold) await page.waitForTimeout(hold);
      for (let step = 1; step <= 8; step++) {
        await send(
          'touchMove',
          from.map(([x, y], i) => [x + ((to[i]![0] - x) * step) / 8, y + ((to[i]![1] - y) * step) / 8]),
        );
        await page.waitForTimeout(16);
      }
      await send('touchEnd', []);
    },
  };
}

const camera = (page: Page) =>
  page.locator('.canvas-world').evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return { x: m.e, y: m.f, scale: m.a };
  });
const card = (page: Page, id: string) => page.locator(`.canvas-node[data-node-id="${id}"]`);
const boxOf = async (page: Page, id: string) => (await card(page, id).boundingBox())!;

async function seed(request: APIRequestContext) {
  await request.post('/api/canvas/clear', { headers: { 'x-pmx-workbench': '1' } });
  const add = async (title: string, content: string, y: number) =>
    (
      await (
        await request.post('/api/canvas/node', {
          data: { type: 'markdown', title, content, x: 0, y, width: 320, height: 200, strictSize: true },
        })
      ).json()
    ).id as string;
  const long = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n\n');
  return { long: await add('Long note', long, 0), short: await add('Short note', 'One line', 260) };
}

for (const [name, viewport] of Object.entries({
  'phone portrait': { width: 390, height: 844 },
  'phone landscape': { width: 844, height: 390 },
  'tablet portrait': { width: 820, height: 1180 },
  'tablet landscape': { width: 1180, height: 820 },
})) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test('fingers pan, pinch, select, scroll and move cards without moving the desktop view', async ({
      page,
      browser,
      request,
      baseURL,
    }) => {
      const ids = await seed(request);
      const desktopContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
      const desktop = await desktopContext.newPage();
      await desktop.goto('/workbench');
      await expect(card(desktop, ids.long)).toBeVisible();
      const desktopCamera = await camera(desktop);

      await page.goto('/workbench');
      await expect(card(page, ids.long)).toBeInViewport();
      const touch = await fingers(page);

      // One finger that starts on an unselected card pans the board, not the card.
      let before = await camera(page);
      let box = await boxOf(page, ids.long);
      const on: Point = [box.x + 60, box.y + 60];
      await touch.drag([on], [[on[0] + 80, on[1] + 60]]);
      let after = await camera(page);
      expect(after.x - before.x).toBeGreaterThan(55);
      expect(after.y - before.y).toBeGreaterThan(40);
      expect(after.scale).toBe(before.scale);
      await expect(page.locator('.selection-bar')).toHaveCount(0);

      // Two fingers zoom around the point between them, and that point follows them.
      before = await camera(page);
      box = await boxOf(page, ids.long);
      const [cx, cy] = [box.x + 100, box.y + 60];
      await touch.drag(
        [
          [cx - 30, cy],
          [cx + 30, cy],
        ],
        [
          [cx - 40, cy + 20],
          [cx + 50, cy + 20],
        ],
      );
      after = await camera(page);
      expect(after.scale / before.scale).toBeCloseTo(1.5, 1);
      const region = (await page.locator('.canvas-viewport').boundingBox())!;
      const world = (c: typeof before, x: number, y: number) => [
        (x - region.x - c.x) / c.scale,
        (y - region.y - c.y) / c.scale,
      ];
      const start = world(before, cx, cy);
      const end = world(after, cx + 5, cy + 20);
      expect(Math.abs(start[0]! - end[0]!)).toBeLessThan(3);
      expect(Math.abs(start[1]! - end[1]!)).toBeLessThan(3);

      // A tap selects the card and offers its actions at finger size.
      box = await boxOf(page, ids.long);
      await page.touchscreen.tap(box.x + 60, box.y + 80);
      await expect(card(page, ids.long)).toHaveClass(/selected/);
      const bar = page.locator('.selection-bar');
      await expect(bar).toBeInViewport({ ratio: 1 });
      for (const button of await bar.getByRole('button').all())
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      // The selected card scrolls its own text and the board stays put.
      before = await camera(page);
      await touch.drag([[box.x + 60, box.y + 110]], [[box.x + 60, box.y + 50]]);
      await expect
        .poll(() =>
          card(page, ids.long)
            .locator('.md-card-content')
            .evaluate((el) => el.scrollTop),
        )
        .toBeGreaterThan(10);
      expect(await camera(page)).toEqual(before);

      // Its title bar moves it, and the move is saved.
      const position = async () =>
        (
          (await (await request.get('/api/canvas/state')).json()).nodes as {
            id: string;
            position: { x: number; y: number };
          }[]
        ).find((node) => node.id === ids.long)!.position;
      const title = (await card(page, ids.long).locator('.node-title').boundingBox())!;
      const grab: Point = [title.x + 20, title.y + title.height / 2];
      await touch.drag([grab], [[grab[0] + 60, grab[1] + 10]]);
      await expect.poll(async () => (await position()).x).toBeGreaterThan(20);

      // Chromium can deliver touchend without a click if the tap immediately follows a drag.
      await page.waitForTimeout(500);
      await bar.getByRole('button', { name: 'Clear selection' }).tap();
      await expect(bar).toHaveCount(0);

      // Once cleared, the same swipe pans the board and leaves the card where it is.
      const placed = await position();
      const moved = (await card(page, ids.long).locator('.node-title').boundingBox())!;
      before = await camera(page);
      await touch.drag([[moved.x + 20, moved.y + 8]], [[moved.x - 40, moved.y + 38]]);
      expect((await camera(page)).x - before.x).toBeLessThan(-35);
      expect(await position()).toEqual(placed);

      // None of that moved the board on the desktop.
      expect(await camera(desktop)).toEqual(desktopCamera);
      await desktopContext.close();

      // The view survives a reload on this device.
      before = await camera(page);
      await page.reload();
      await expect(card(page, ids.long)).toBeAttached();
      await expect.poll(() => camera(page)).toEqual(before);
    });

    test('a hold opens the menu, a held drag selects cards, and a card can be edited', async ({ page, request }) => {
      const ids = await seed(request);
      await page.goto('/workbench');
      await expect(card(page, ids.short)).toBeAttached();
      // The empty card shell can still pass the hold through to the board.
      await expect(card(page, ids.long).getByText('Line 1', { exact: true })).toBeInViewport();
      const touch = await fingers(page);

      const menu = page.locator('.context-menu');
      const box = await boxOf(page, ids.long);
      const onCard: Point = [box.x + 60, box.y + 60];
      await touch.drag([onCard], [onCard], 650);
      await expect(menu).toHaveAccessibleName('Card actions');
      const bounds = (await menu.boundingBox())!;
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);

      // Hold empty board, then drag back across the card.
      await touch.drag([[box.x + box.width + 12, box.y + 90]], [[box.x + box.width - 60, box.y + 40]], 650);
      await expect(menu).toHaveCount(0);
      await expect(card(page, ids.long)).toHaveClass(/selected/);

      // Chrome drops a tap that follows a held drag at machine speed; a person is slower.
      await page.waitForTimeout(500);
      await page.locator('.selection-bar').getByRole('button', { name: 'Edit' }).tap();
      const panel = page.getByTestId('expanded-node');
      const editor = panel.locator('[contenteditable="true"]');
      await expect(editor).toBeFocused();
      const width = (await panel.boundingBox())!.width;
      if (viewport.width < 600 || viewport.height < 500)
        expect(width).toBeGreaterThanOrEqual((await page.locator('.canvas-region').boundingBox())!.width - 1);
      await page.keyboard.type('Typed on a phone ');
      // An update that arrives now must not land on Close.
      await request.post('/api/canvas/context-pins', { data: { nodeIds: [ids.short] } });
      await expect(panel.locator('.attention-toast')).toBeVisible();
      await panel.getByRole('button', { name: 'Close', exact: true }).tap();
      await expect(panel).toHaveCount(0);
      await expect(card(page, ids.long)).toContainText('Typed on a phone');
    });

    test('drawing takes one finger and two fingers still move the board', async ({ page, request }) => {
      await seed(request);
      await page.goto('/workbench');
      await expect(page.locator('.canvas-node').first()).toBeAttached();
      const touch = await fingers(page);
      await page.getByRole('button', { name: 'Draw (A)' }).tap();
      const region = (await page.locator('.canvas-viewport').boundingBox())!;
      const [x, y] = [region.x + region.width / 2, region.y + region.height / 2];
      const before = await camera(page);
      await touch.drag([[x, y]], [[x + 60, y + 40]]);
      const strokes = async () => (await (await request.get('/api/canvas/state')).json()).annotations.length;
      await expect.poll(strokes).toBe(1);
      expect(await camera(page)).toEqual(before);
      await touch.drag(
        [
          [x - 30, y],
          [x + 30, y],
        ],
        [
          [x - 30, y - 60],
          [x + 30, y - 60],
        ],
      );
      expect((await camera(page)).y - before.y).toBeLessThan(-40);
      expect(await strokes()).toBe(1);
    });
  });
}

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('Connect works from a card body, and a tap that selects presses nothing else', async ({ page, request }) => {
    const ids = await seed(request);
    await page.goto('/workbench');
    await expect(card(page, ids.short)).toBeInViewport();
    const touch = await fingers(page);
    const middle = async (id: string): Promise<Point> => {
      const box = await boxOf(page, id);
      return [box.x + box.width / 2, box.y + box.height * 0.6];
    };
    const state = async () => (await request.get('/api/canvas/state')).json();

    await page.getByRole('button', { name: /^Connect/ }).tap();
    await touch.drag([await middle(ids.long)], [await middle(ids.short)]);
    await expect.poll(async () => (await state()).edges.length).toBe(1);
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: /^Select/ }).tap();

    // Put a card where the action bar opens, then tap it there.
    const region = (await page.locator('.canvas-viewport').boundingBox())!;
    const spot: Point = [region.x + region.width / 2, region.y + region.height - 42];
    await touch.drag([await middle(ids.short)], [spot]);
    await page.waitForTimeout(500);
    await page.touchscreen.tap(...spot);
    const bar = page.locator('.selection-bar');
    await expect(bar.getByRole('button', { name: 'Pin as context' })).toBeVisible();
    const box = (await bar.boundingBox())!;
    expect(spot[1]).toBeGreaterThan(box.y);
    expect(spot[1]).toBeLessThan(box.y + box.height);
    await page.waitForTimeout(300);
    await expect(bar.getByRole('button', { name: 'Pin as context' })).toBeVisible();
    await expect(page.locator('.context-menu')).toHaveCount(0);
  });

  test('a second finger puts a dragged or resized card back, in its group', async ({ page, request }) => {
    const ids = await seed(request);
    await request.post('/api/canvas/group', { data: { title: 'Frame', childIds: [ids.long] } });
    await page.goto('/workbench');
    await expect(card(page, ids.long)).toBeInViewport();
    const touch = await fingers(page);
    const geometry = async () =>
      ((await (await request.get('/api/canvas/state')).json()).nodes as Record<string, unknown>[]).map((node) => [
        node.id,
        node.position,
        node.size,
        (node.data as Record<string, unknown>).parentGroup,
      ]);
    // Board coordinates of every card on this phone, whatever the camera does meanwhile.
    const shown = () =>
      page
        .locator('.canvas-node')
        .evaluateAll((all) =>
          all.map((el) => [
            el.getAttribute('data-node-id'),
            (el as HTMLElement).offsetWidth,
            (el as HTMLElement).offsetHeight,
          ]),
        );
    const offset = async () => {
      const [a, b, { scale }] = [await boxOf(page, ids.long), await boxOf(page, ids.short), await camera(page)];
      return [Math.round((a.x - b.x) / scale), Math.round((a.y - b.y) / scale)];
    };
    const box = await boxOf(page, ids.long);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.6);
    await expect(card(page, ids.long)).toHaveClass(/selected/);
    const [saved, sizes, place] = [await geometry(), await shown(), await offset()];

    const interrupt = async ([x, y]: Point, [dx, dy]: Point, changed: () => Promise<unknown>, was: unknown) => {
      const scale = (await camera(page)).scale;
      await touch.send('touchStart', [[x, y]]);
      for (let step = 1; step <= 6; step++) {
        await touch.send('touchMove', [[x + (dx * step) / 6, y + (dy * step) / 6]]);
        await page.waitForTimeout(16);
      }
      await expect.poll(changed).not.toEqual(was);
      const [ex, ey] = [x + dx, y + dy];
      await touch.send('touchStart', [
        [ex, ey],
        [ex - 60, ey],
      ]);
      await touch.send('touchMove', [
        [ex, ey],
        [ex - 80, ey],
      ]);
      await touch.send('touchEnd', []);
      await expect.poll(shown).toEqual(sizes);
      await expect.poll(offset).toEqual(place);
      expect((await camera(page)).scale).toBeGreaterThan(scale);
      await page.waitForTimeout(800);
      expect(await geometry()).toEqual(saved);
    };
    // Far enough down to leave the frame, which offers to take the card out of it.
    const title = (await card(page, ids.long).locator('.node-title').boundingBox())!;
    await interrupt([title.x + 20, title.y + title.height / 2], [20, 330], offset, place);
    const handle = (await card(page, ids.long).locator('.node-resize-handle').last().boundingBox())!;
    await interrupt([handle.x + handle.width / 2, handle.y + handle.height / 2], [-40, 60], shown, sizes);
  });

  test('turning the phone keeps the same spot in the middle, also after a reload', async ({ page, request }) => {
    const ids = await seed(request);
    await page.goto('/workbench');
    await expect(card(page, ids.short)).toBeInViewport();
    const touch = await fingers(page);
    await touch.drag([[200, 400]], [[230, 360]]);
    const centre = async () => {
      const region = (await page.locator('.canvas-viewport').boundingBox())!;
      const { x, y, scale } = await camera(page);
      return [Math.round((region.width / 2 - x) / scale), Math.round((region.height / 2 - y) / scale)];
    };
    const before = await centre();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(centre).toEqual(before);
    await page.reload();
    await expect(card(page, ids.short)).toBeAttached();
    await expect.poll(centre).toEqual(before);
  });

  test('someone who can only read a hosted board can open its cards by touch', async ({ page }) => {
    await withBox(async ({ origin, boards: [board] }) => {
      await page.context().addCookies([{ name: 'fixture-subject', value: 'Robin', url: origin }]);
      await page.goto(`${origin}/?board=${board}`);
      const note = page.locator('.canvas-node', { hasText: 'Research note' });
      await expect(note).toBeInViewport();
      const box = (await note.boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.6);
      const bar = page.locator('.selection-bar');
      await expect(bar.getByRole('button')).toHaveText(['Open', '']);
      await bar.getByRole('button', { name: 'Open' }).tap();
      await expect(page.getByTestId('expanded-node')).toContainText('Reading Research');
      await expect(page.getByTestId('expanded-node').locator('[contenteditable="true"]')).toHaveCount(0);
    });
  });
});

for (const width of [360, 390])
  test(`a hosted board fits a ${width}px phone and works by touch`, async ({ browser }, info) => {
    await withBox(async ({ origin, boards: [board] }) => {
      const phone = await browser.newContext({
        viewport: { width, height: 740 },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      });
      try {
        await phone.addCookies([{ name: 'fixture-subject', value: 'Peter', url: origin }]);
        const page = await phone.newPage();
        await page.goto(`${origin}/?board=${board}`);
        await expect(page.locator('.canvas-node').first()).toBeInViewport();
        await page.screenshot({ path: info.outputPath(`hosted-${width}.png`) });

        const before = await camera(page);
        const touch = await fingers(page);
        await touch.drag([[180, 420]], [[240, 480]]);
        expect((await camera(page)).x - before.x).toBeGreaterThan(35);

        // Through a portal card: the board name stays whole and Back is a full finger wide.
        await page.getByRole('button', { name: /^More: export/ }).tap();
        await page.getByRole('menuitem', { name: 'Fit all' }).tap();
        const portal = page.locator('.board-node').getByRole('button', { name: 'Open board' });
        await expect(portal).toBeInViewport({ ratio: 1 });
        await portal.tap();
        await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
        const back = page.getByRole('button', { name: 'Back to Research', exact: true });
        const name = page.locator('.top-bar .board-switcher-name').last();
        await expect(name).toHaveText('Review');
        await expect.poll(() => name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
        const box = (await back.boundingBox())!;
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        for (const button of await page.locator('.top-bar button:visible').all())
          await expect(button).toBeInViewport({ ratio: 0.95 });
        await page.screenshot({ path: info.outputPath(`hosted-portal-${width}.png`) });
        await back.tap();
        await expect(page.getByText('Reading Research', { exact: true })).toBeVisible();
      } finally {
        await phone.close();
      }
    }, 'viewers');
  });
