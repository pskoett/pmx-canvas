import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

test('Box tabs keep their boards and cameras through navigation and reload', async ({ context, page }) => {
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
  } finally {
    server.kill();
    await exited;
    rmSync(root, { force: true, recursive: true });
  }
});
