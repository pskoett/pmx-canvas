import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

test('Box tabs keep their boards and cameras through navigation and reload', async ({ context, page }) => {
  test.setTimeout(60_000); // Four browser tabs, three sign-ins, and multiple board reloads.
  const root = mkdtempSync(join(tmpdir(), 'pmx-viewers-'));
  const server = spawn('bun', ['tests/e2e/box-navigation-fixture.ts', root], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PMX_CANVAS_DB_PATH: join(root, 'canvas.db') },
  });
  const exited = once(server, 'exit');
  try {
    const lines = createInterface({ input: server.stdout });
    const [line] = await once(lines, 'line');
    const { origin, boards } = JSON.parse(line) as { origin: string; boards: [string, string] };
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
  } finally {
    server.kill();
    await exited;
    rmSync(root, { force: true, recursive: true });
  }
});
