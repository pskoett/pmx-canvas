import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

async function withBox(run: (box: { origin: string; boards: [string, string] }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'pmx-viewers-'));
  const server = spawn('bun', ['tests/e2e/box-navigation-fixture.ts', root], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PMX_CANVAS_DB_PATH: join(root, '.pmx-canvas', 'canvas.db') },
  });
  const exited = once(server, 'exit');
  try {
    const lines = createInterface({ input: server.stdout });
    const [line] = await once(lines, 'line');
    await run(JSON.parse(line));
  } finally {
    server.kill();
    await exited;
    rmSync(root, { force: true, recursive: true });
  }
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
    await page.getByRole('button', { name: /^Board: Research/ }).click();
    await page.getByRole('menuitem', { name: 'View board comments' }).click();
    await expect(page.getByRole('heading', { name: 'Research', exact: true })).toBeVisible();
    const guestView = async (subject: string) => {
      const guest = await context.browser()!.newContext({ viewport: { width: 1024, height: 720 } });
      await guest.addCookies([{ name: 'fixture-subject', value: subject, url: origin }]);
      const tab = await guest.newPage();
      await tab.goto(`${origin}/?board=${boards[0]}`);
      const canvas = tab.frameLocator('iframe[title="Board canvas"]');
      await expect(canvas.getByText('Reading Research')).toBeVisible();
      await expect(canvas.getByText('Reading list for the review')).toBeVisible();
      await expect(canvas.getByText('Research sources')).toBeVisible();
      await expect(canvas.getByRole('button', { name: 'Expand Locked board' })).toBeVisible();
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
    await expect(robin.frameLocator('#stage').getByText('Updated research findings')).toBeVisible();
    await expect(robin.getByRole('button', { name: 'Post comment' })).toBeHidden();
    await alex.getByRole('button', { name: 'Pin board', exact: true }).click();
    await expect(alex.getByRole('button', { name: 'Unpin board' })).toBeVisible();
    await expect(robin.getByRole('button', { name: 'Pin board', exact: true })).toBeVisible();
    await alex.getByRole('textbox', { name: 'Comment', exact: true }).fill('Can we share the results here?');
    await alex.getByRole('button', { name: 'Post comment' }).click();
    await expect(page.getByText('Can we share the results here?')).toBeVisible();
    await page.getByRole('button', { name: 'Reply', exact: true }).click();
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Yes, on this board.');
    await page.getByRole('button', { name: 'Post comment' }).click();
    await expect(robin.getByText('Yes, on this board.')).toBeVisible();
    await expect(alex.getByText('Yes, on this board.')).toBeVisible();
    for (const tab of [alex, robin]) {
      const frame = tab.frameLocator('#stage');
      await expect(frame.getByText('Yes, on this board.')).toBeVisible();
      await frame.getByRole('button', { name: 'Fit board', exact: true }).click();
    }
    await test.info().attach('Comment guest', { body: await alex.screenshot(), contentType: 'image/png' });
    await test.info().attach('Read guest', { body: await robin.screenshot(), contentType: 'image/png' });
    const frame = robin.frameLocator('#stage');
    const card = frame.getByRole('button', { name: 'Expand Research note' });
    const fitted = await card.boundingBox();
    await frame.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(async () => (await card.boundingBox())!.width).toBeGreaterThan(fitted!.width);
    const zoomed = await card.boundingBox();
    await robin.reload();
    await expect(card).toBeVisible();
    expect((await card.boundingBox())!.width).toBeCloseTo(zoomed!.width, 0);
    await alex.context().close();
    await robin.context().close();
  });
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
