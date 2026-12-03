import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CANVAS_THEMES, CANVAS_THEME_META } from '../../src/shared/themes.js';
import { withBox } from './with-box.js';

for (const edition of ['local', 'hosted']) {
  test(`${edition} workbench tab icon follows every theme`, async ({ page }) => {
    const check = async (url: string) => {
      await page.goto(url);
      const icon = page.locator('head link[rel~="icon"]');
      await expect(icon).toHaveCount(1);
      await expect(icon).toHaveAttribute('href', /^data:image\/svg\+xml,/);
      for (const theme of CANVAS_THEMES) {
        const { label, swatchBg, swatchAccent } = CANVAS_THEME_META[theme];
        if (theme !== 'harbor') {
          await page.getByRole('button', { name: 'Settings', exact: true }).click();
          await page.getByRole('menuitem', { name: /Theme/ }).click();
          await page.getByRole('menuitemradio', { name: label, exact: true }).click();
        }
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const pixels = await icon.evaluate(async (link: HTMLLinkElement) => {
          const image = new Image();
          image.src = link.href;
          await image.decode();
          const ctx = document.createElement('canvas').getContext('2d')!;
          ctx.drawImage(image, 0, 0, 64, 64);
          return [10, 32].map((x) => {
            const [r, g, b] = ctx.getImageData(x, 32, 1, 1).data;
            return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
          });
        });
        expect(pixels).toEqual([swatchBg.toLowerCase(), swatchAccent.toLowerCase()]);
      }
    };
    if (edition === 'local') await check('/workbench?theme=harbor');
    else await withBox(({ origin, boards }) => check(`${origin}/?board=${boards[0]}&theme=harbor`));
  });
}

async function action(page: Page, name: 'Comments' | 'Export') {
  const button = page.getByRole('button', { name, exact: true });
  if (await button.isVisible()) return button.click();
  await page.getByRole('button', { name: /^More: export/ }).click();
  await page.getByRole('menuitem', { name: name === 'Export' ? 'Export board' : name, exact: true }).click();
}
test('Box tabs keep their boards and cameras through navigation and reload', async ({ context, page }) => {
  test.setTimeout(60_000);
  await withBox(async ({ origin, boards }) => {
    const script = page.waitForResponse((res) => new URL(res.url()).pathname === '/canvas/index.js' && res.ok());
    await page.goto(`${origin}/?board=${boards[0]}`);
    const note = page.locator('.canvas-node').filter({ hasText: 'Reading Research' });
    await expect(note).toBeInViewport();
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    expect(hash(await (await script).body())).toBe(hash(readFileSync('dist/canvas/index.js')));
    const peer = await context.newPage();
    await peer.goto(page.url());
    const peerNote = peer.locator('.canvas-node').filter({ hasText: 'Reading Research' });
    await expect(peerNote).toBeInViewport();
    const original = await peerNote.boundingBox();
    await page.bringToFront();
    await page.mouse.move(900, 500);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(1040, 560, { steps: 18 });
    await page.mouse.up({ button: 'middle' });
    await expect.poll(async () => (await note.boundingBox())!.x).toBeGreaterThan(original!.x + 100);
    const moved = await note.boundingBox();
    await page.getByRole('button', { name: /^Board: Research/ }).click();
    await page.getByRole('menuitem', { name: /Review/ }).click();
    await expect(page.locator('.canvas-node').filter({ hasText: 'Reading Review' })).toBeInViewport();
    await peer.reload();
    await expect(peerNote).toBeInViewport();
    expect((await peerNote.boundingBox())!.x).toBeCloseTo(original!.x, 0);
    await page.getByRole('button', { name: /^Board: Review/ }).click();
    await page.getByRole('menuitem', { name: /Research/ }).click();
    await expect(note).toBeInViewport();
    await page.reload();
    await expect(note).toBeInViewport();
    expect((await note.boundingBox())!.x).toBeCloseTo(moved!.x, 0);
    await action(page, 'Comments');
    const guestView = async (subject: string) => {
      const guest = await context.browser()!.newContext({ viewport: { width: 1024, height: 720 } });
      await guest.addCookies([{ name: 'fixture-subject', value: subject, url: origin }]);
      const tab = await guest.newPage();
      await tab.goto(`${origin}/?board=${boards[0]}`);
      await expect(tab.getByText('Reading Research', { exact: true })).toBeVisible();
      await expect(tab.locator('.node-title').getByText('Locked board')).toBeVisible();
      await expect(tab.locator('body')).not.toContainText('Reading Review');
      return tab;
    };
    const alex = await guestView('Alex'),
      robin = await guestView('Robin');
    await peer.bringToFront();
    await peerNote.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
    const editor = peer.locator('.md-reader-editable');
    await editor.fill('Updated research findings');
    await peer.keyboard.press('Control+s');
    await peer.getByTestId('expanded-node').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(robin.getByText('Updated research findings', { exact: true })).toBeVisible();
    for (const tab of [alex, robin]) await action(tab, 'Comments');
    await expect(robin.getByRole('button', { name: 'Post comment' })).toBeHidden();
    await alex.getByRole('button', { name: /^Pin board to/ }).click();
    await expect(alex.getByRole('button', { name: /^Unpin board from/ })).toBeVisible();
    await expect(robin.getByRole('button', { name: /^Pin board to/ })).toBeVisible();
    await alex.getByRole('textbox', { name: 'Comment', exact: true }).fill('Can we share the results here?');
    await alex.getByRole('button', { name: 'Post comment' }).click();
    await expect(page.getByText('Can we share the results here?')).toBeVisible();
    await page.getByRole('button', { name: 'Reply', exact: true }).click();
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Yes, on this board.');
    await page.getByRole('button', { name: 'Post comment' }).click();
    await expect(robin.getByText('Yes, on this board.')).toBeVisible();
    await expect(alex.getByText('Yes, on this board.')).toBeVisible();
    for (const tab of [alex, robin]) {
      await tab.getByRole('button', { name: 'Close comments' }).click();
      await expect(tab.getByRole('complementary', { name: 'Board comments' })).toHaveCount(0);
    }
    await test.info().attach('Comment guest', { body: await alex.screenshot(), contentType: 'image/png' });
    await test.info().attach('Read guest', { body: await robin.screenshot(), contentType: 'image/png' });
    const card = robin.locator('.canvas-node').filter({ hasText: 'Updated research findings' });
    const fitted = await card.boundingBox();
    await robin.keyboard.press('Control+=');
    await expect.poll(async () => (await card.boundingBox())!.width).toBeCloseTo(fitted!.width * 1.25, 1);
    const zoomed = await card.boundingBox();
    await robin.reload();
    await expect(card).toBeVisible();
    expect((await card.boundingBox())!.width).toBeCloseTo(zoomed!.width, 0);
    await alex.context().close();
    await robin.context().close();
  });
});

for (const width of [1440, 390])
  test(`One hosted workbench for all four roles at ${width}px`, async ({ browser }) => {
    test.setTimeout(90_000);
    await withBox(async ({ origin, boards: [board] }) => {
      for (const [subject, role] of [
        ['owner', 'owner'],
        ['Editor', 'editor'],
        ['Alex', 'commenter'],
        ['Robin', 'viewer'],
      ] as const) {
        const context = await browser.newContext({
          viewport: { width, height: 844 },
          hasTouch: width < 600,
          isMobile: width < 600,
          ...(role === 'commenter' && width === 1440
            ? { recordVideo: { dir: test.info().outputPath('comments'), size: { width, height: 844 } } }
            : {}),
        });
        await context.addCookies([{ name: 'fixture-subject', value: subject, url: origin }]);
        const page = await context.newPage();
        await page.goto(`${origin}/shared?board=${board}`);
        await expect(page).toHaveURL(`${origin}/?board=${board}`);
        await expect(page.locator('.top-bar')).toBeVisible();
        await expect(page.locator('#stage')).toHaveCount(0);
        await expect(page.locator('.canvas-node[data-task-focus]')).toHaveAttribute('data-node-id', 'reference-card');
        if (width < 600) {
          await page.keyboard.press('Control+-');
          await page.mouse.move(300, 420);
          await page.mouse.down({ button: 'middle' });
          await page.mouse.move(205, 340, { steps: 12 });
          await page.mouse.up({ button: 'middle' });
        }
        const editable = role === 'owner' || role === 'editor';
        await expect(page.getByRole('button', { name: 'Attach files' })).toHaveCount(editable ? 1 : 0);
        const download = page.waitForEvent('download');
        await action(page, 'Export');
        const html = readFileSync((await (await download).path())!, 'utf8');
        expect(html).toContain('Reading Research');
        expect(html).not.toContain('Private fixture instruction');
        await action(page, 'Comments');
        const panel = page.getByRole('complementary', { name: 'Board comments' });
        await expect(panel).toBeVisible();
        if (role !== 'viewer') {
          await panel.getByRole('textbox', { name: 'Comment' }).fill(`Review from ${role}`);
          await panel.getByRole('button', { name: 'Post comment' }).click();
          await expect(panel.getByText(`Review from ${role}`, { exact: true })).toBeVisible();
        } else {
          await expect(panel.getByText('Review from commenter')).toBeVisible();
          await expect(panel.getByRole('textbox')).toHaveCount(0);
        }
        const capture = test.info().outputPath(`${role}-${width}.png`);
        expect(
          await panel.locator('.session-panel-title').evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(rect.left + 2, rect.top + rect.height / 2));
          }),
        ).toBe(true);
        if (role !== 'viewer') await panel.getByRole('button', { name: 'Post comment' }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: capture, animations: 'disabled' });
        await test.info().attach(`${role}-${width}`, { path: capture, contentType: 'image/png' });
        await panel.getByRole('button', { name: 'Close comments' }).click();
        await expect(panel).toHaveCount(0);
        await expect(page).toHaveURL(`${origin}/?board=${board}`);
        await page.locator('.task-chip').click();
        const sessions = page.getByRole('complementary', { name: 'Session', exact: true });
        await sessions.getByText('Session receipt · 1 touch', { exact: true }).click();
        await expect(sessions.getByText('Read · Reference', { exact: true })).toBeVisible();
        if (role === 'owner') {
          await expect(sessions.getByText('Private fixture instruction')).toBeVisible();
          await sessions.getByRole('button', { name: 'Close sessions' }).click();
          const steer = page.getByRole('textbox', { name: 'Steer the agent' });
          await steer.fill('Review this reference');
          await steer.press('Enter');
          await expect(page.getByText('Queued for next turn.')).toBeVisible();
        } else {
          await expect(sessions).not.toContainText('Private fixture instruction');
          await expect(page.locator('.command-bar')).toHaveCount(0);
        }
        if (role === 'editor') {
          await sessions.getByPlaceholder('What should your agent do?').fill('Check the sources');
          await sessions.getByRole('button', { name: 'Create session' }).click();
          await expect(sessions.getByText('Continue in Amp')).toBeVisible();
        }
        if (role === 'commenter') await expect(sessions.getByRole('link', { name: 'Connect in Amp' })).toBeVisible();
        if (role === 'viewer') {
          await sessions.getByRole('button', { name: 'Request agent access' }).click();
          await expect(sessions.getByText('Access request pending.')).toBeVisible();
        }
        if (!editable) {
          const status = await page.evaluate(
            async (id) =>
              (
                await fetch('/api/canvas/node', {
                  method: 'POST',
                  headers: { 'x-pmx-board': id, 'Content-Type': 'application/json' },
                  body: JSON.stringify({ type: 'markdown', content: 'Not allowed' }),
                })
              ).status,
            board,
          );
          expect(status).toBe(403);
        }
        await context.close();
      }
    }, 'sessions');
  });

test('Box editors reconcile competing geometry and text', async ({ context, page: peer }) => {
  test.setTimeout(60_000);
  await withBox(async ({ origin, boards }) => {
    await peer.goto(`${origin}/?board=${boards[0]}`);
    const editor = peer.locator('.md-reader-editable');
    const collaborator = await context.browser()!.newContext({
      viewport: { width: 1024, height: 720 },
      recordVideo: { dir: test.info().outputPath('editor'), size: { width: 1024, height: 720 } },
    });
    await collaborator.addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    const writing = await collaborator.newPage();
    await writing.goto(`${origin}/?board=${boards[0]}`);
    const sharedCard = writing.locator('.canvas-node').filter({ hasText: 'Reading Research' });
    await expect(sharedCard).toBeVisible();
    const id = await sharedCard.getAttribute('data-node-id');
    for (const selector of ['.node-title', '.node-resize-handle']) {
      const started = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      await writing.route(
        '**/api/canvas/update',
        async (route) => {
          started.resolve();
          await release.promise;
          await route.continue();
        },
        { times: 1 },
      );
      const handle = sharedCard.locator(selector);
      await handle.scrollIntoViewIfNeeded();
      const box = (await handle.boundingBox())!;
      await writing.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
      await writing.mouse.down();
      await writing.mouse.move(box.x + box.width / 2 + 62, box.y + box.height / 2 + 31, { steps: 12 });
      await writing.mouse.up();
      await started.promise;
      const snapshot = await peer.evaluate(
        async (board) => (await fetch(`/shared/snapshot?board=${board}`)).json(),
        boards[0],
      );
      const current = snapshot.board.nodes.find((node: { id: string }) => node.id === id);
      const geometry =
        selector === '.node-title' ? { position: { x: 134, y: 121 } } : { size: { width: 337, height: 182 } };
      const accepted = await peer.evaluate(
        async ({ board, data }) =>
          (
            await fetch(`/shared/edit?board=${board}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(data),
            })
          ).status,
        {
          board: boards[0],
          data: {
            action: 'geometry',
            id,
            expectedGeometryRevision: current.geometryRevision,
            ...geometry,
            requestId: crypto.randomUUID(),
          },
        },
      );
      expect(accepted).toBe(200);
      const refused = writing.waitForResponse((r) => r.url().endsWith('/api/canvas/update') && r.status() === 409);
      release.resolve();
      await refused;
      if (geometry.position)
        await expect(writing.locator('.canvas-node-owner').filter({ has: sharedCard })).toHaveCSS('left', '134px');
      else await expect(sharedCard).toHaveCSS('width', '337px');
    }
    await sharedCard.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
    await peer
      .locator('.canvas-node')
      .filter({ hasText: 'Reading Research' })
      .getByRole('button', { name: 'Expand (focus mode)', exact: true })
      .click();
    const delayed = Promise.withResolvers<void>();
    await writing.route('**/api/canvas/node/*', async (route) => {
      if (route.request().method() === 'PATCH') await delayed.promise;
      await route.continue();
    });
    await writing.getByRole('button', { name: /Source/ }).click();
    await writing.locator('.md-editor-split textarea').fill('My competing draft');
    await editor.fill('New committed findings');
    const saved = peer.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && response.url().includes('/api/canvas/node/') && response.ok(),
    );
    await peer.keyboard.press('Control+s');
    await saved;
    delayed.resolve();
    const conflict = writing.getByRole('region', { name: 'Conflicting edit' });
    await expect(conflict.getByLabel('Your draft')).toHaveValue('My competing draft');
    await expect(conflict.getByLabel('Committed text')).toHaveValue('New committed findings');
    const comparison = test.info().outputPath('competing-draft.png');
    await writing.screenshot({ path: comparison });
    await test.info().attach('Conflicting board edit', { path: comparison, contentType: 'image/png' });
    await conflict.getByRole('button', { name: 'Save my draft instead' }).click();
    await expect(editor).toHaveText('My competing draft');
    await collaborator.close();
    await test.info().attach('Editor resolving concurrent changes', {
      path: await writing.video()!.path(),
      contentType: 'video/webm',
    });
  });
});
