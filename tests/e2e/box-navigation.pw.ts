import { expect, test, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { withBox } from './with-box.js';

test('Hosted sealed card keeps individual answers private until the owner reveals totals', async ({
  page,
  browser,
}) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const guest = await browser.newContext();
    await guest.addCookies([{ name: 'fixture-subject', value: 'Alex', url: origin }]);
    const voter = await guest.newPage();
    const url = `${origin}/?board=${board}`;
    const sent: unknown[] = [];
    page.on('websocket', (ws) => {
      if (ws.url().includes('/cursor-socket'))
        ws.on('framesent', ({ payload }) => {
          if (typeof payload === 'string' && payload.startsWith('{')) sent.push(JSON.parse(payload).cursor);
        });
    });
    await Promise.all([page.goto(url), voter.goto(url)]);
    const editor = await browser.newPage();
    await editor.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    await editor.goto(url);
    await expect(editor.locator('html[data-cursor-stream]')).toHaveCount(1);
    await page.mouse.move(850, 320);
    await expect(editor.locator('.human-cursor')).toBeVisible();
    const native = page.locator('[data-node-type="html"]');
    const choice = native.getByRole('button', { name: 'Wait', exact: true });
    await choice.hover();
    await expect(editor.locator('.human-cursor')).toHaveCount(0, { timeout: 2500 });
    const box = (await choice.boundingBox())!;
    await page.mouse.move(box.x - 80, box.y + box.height / 2);
    await expect(editor.locator('.human-cursor')).toBeVisible();
    sent.length = 0;
    // Chromium injects wheel deltas in physical pixels, but the button bounds are CSS pixels.
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    await page.mouse.wheel((80 + box.width / 2) * dpr, 0);
    await expect.poll(() => choice.evaluate((el) => el.matches(':hover'))).toBe(true);
    await expect(editor.locator('.human-cursor')).toHaveCount(0, { timeout: 2500 });
    expect(sent).toContain(null);
    expect(sent.filter((cursor) => cursor !== null)).toEqual([]);
    await editor.close();
    await voter.setViewportSize({ width: 1920, height: 900 });
    const linked = voter.locator('[data-node-id="launch-app"]');
    const preview = linked.frameLocator('iframe:not([inert])').getByText('Release candidate');
    await expect(preview).toBeVisible();
    await linked.getByRole('button', { name: 'Wait', exact: true }).click();
    await expect(voter.getByRole('button', { name: '✓ Wait', exact: true })).toHaveCount(2);
    await expect(voter.getByRole('button', { name: 'Reveal totals' })).toHaveCount(0);
    await expect(native.getByText(/Sealed .*1 response$/)).toBeVisible();
    await expect(choice).toHaveAttribute('aria-pressed', 'false');
    const reader = await browser.newPage({ viewport: { width: 1920, height: 900 } });
    await reader.context().addCookies([{ name: 'fixture-subject', value: 'Robin', url: origin }]);
    await reader.goto(url);
    await expect(reader.locator('.linked-poll').getByRole('button', { name: 'Wait', exact: true })).toBeDisabled();
    await reader.close();
    await native.getByRole('button', { name: 'Ready', exact: true }).click();
    await expect(voter.getByText(/Sealed .*2 responses$/)).toHaveCount(2);
    await voter.screenshot({ path: test.info().outputPath('sealed.png') });
    await native.getByRole('button', { name: 'Reveal totals' }).click();
    await expect(linked.getByRole('button', { name: '✓ Wait · 1' })).toBeDisabled();
    await voter.reload();
    await expect(linked.getByRole('button', { name: 'Ready · 1' })).toBeDisabled();
    await expect(voter.getByRole('button', { name: '✓ Wait · 1' })).toHaveCount(2);
    await expect(preview).toBeVisible();
    await expect(linked.getByText('Loading viewer…')).toBeHidden();
    await voter.screenshot({ path: test.info().outputPath('revealed.png') });
    await guest.close();
  }, 'card-app');
});

test('hosted Arrange records a distinct history entry and restores the board on Undo', async ({ page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    await page.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    await page.goto(`${origin}/?board=${board}`);
    await expect(page.locator('.canvas-node')).toHaveCount(3);
    const positions = () =>
      page.evaluate(async (id) => {
        const { board } = await (await fetch(`/shared/snapshot?board=${id}`)).json();
        return board.nodes.map((node: { id: string; position: { x: number; y: number } }) => [node.id, node.position]);
      }, board);
    const before = await positions();
    const arrange = page.getByRole('button', { name: /^Arrange \(/ });
    await arrange.click();
    const dialog = page.getByRole('dialog', { name: 'Arrange entire board?' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await positions()).toEqual(before);
    await arrange.click();
    await dialog.getByRole('button', { name: 'Arrange' }).click();
    await expect.poll(positions).not.toEqual(before);
    const history = await page.evaluate(
      async (id) => (await fetch('/api/canvas/history', { headers: { 'x-pmx-board': id } })).json(),
      board,
    );
    expect(history.entries.at(-1).operation).toBe('arrange');
    await page.keyboard.press('Control+z');
    await expect.poll(positions).toEqual(before);
  });
});

test('Escape closes the Arrange preview before the next frame', async ({ page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    await page.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    const now = new Date();
    await page.clock.install({ time: now });
    await page.goto(`${origin}/?board=${board}`);
    await expect(page.locator('.canvas-node')).toHaveCount(3);
    const arrange = page.getByRole('button', { name: /^Arrange \(/ });
    await expect(arrange).toBeEnabled();
    // A stopped clock holds back frames and timers, so only work done while the
    // dialog opens can handle this key.
    await page.clock.pauseAt(new Date(now.getTime() + 30_000));
    await arrange.click();
    const dialog = page.getByRole('dialog', { name: 'Arrange entire board?' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});

async function action(page: Page, name: 'Comments' | 'Export') {
  const button = page.getByRole('button', { name, exact: true });
  if (await button.isVisible()) return button.click();
  await page.getByRole('button', { name: /^More: export/ }).click();
  await page.getByRole('menuitem', { name: name === 'Export' ? 'Export board' : name, exact: true }).click();
}
test('connector tooltips resolve past writers without live viewers', async ({ page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const guest = await page.context().browser()!.newContext();
    await guest.addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    const editor = await guest.newPage();
    await editor.goto(`${origin}/?board=${board}`);
    await expect(editor.getByText('Reading Research', { exact: true })).toBeVisible();
    const humanId: string = await editor.evaluate(async (board) => {
      const snapshot = await (await fetch(`/shared/snapshot?board=${board}`)).json();
      const response = await fetch('/api/canvas/edge', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-pmx-board': board,
          'idempotency-key': crypto.randomUUID(),
          'x-pmx-board-revision': String(snapshot.board.revision),
        },
        body: JSON.stringify({
          from: 'reference-card',
          to: snapshot.board.nodes.find((node: { type: string }) => node.type === 'board').id,
          type: 'flow',
          label: 'summarizes findings',
        }),
      });
      if (!response.ok) throw Error(await response.text());
      return (await response.json()).id;
    }, board);
    await guest.close();
    const bundle = page.waitForResponse((res) => new URL(res.url()).pathname === '/canvas/index.js' && res.ok());
    await page.goto(`${origin}/?board=${board}`);
    expect((await (await bundle).body()).equals(readFileSync('dist/canvas/index.js'))).toBe(true);
    const hint = page.getByTestId('edge-hint');
    for (const [id, expected] of [
      ['known', /^Research note → Review\nflow "informs review"\nDrawn by Peter’s GitHub Copilot · .+$/],
      ['product', /^Reference → Summary\nflow "supports summary"\nDrawn by GitHub Copilot · .+$/],
      ['unknown', /^Research note → Reference\nflow "cites reference"\n\d{1,2}:\d{2}(?:\s?[AP]M)?$/],
      [humanId, /^Reference → Review\nflow "summarizes findings"\nDrawn by Morgan Lee · .+$/],
    ] as const) {
      await page.locator(`.edge-pill-hit[data-edge-id="${id}"]`).hover();
      await expect.poll(() => hint.textContent()).toMatch(expected);
      await expect(hint).toHaveCSS('opacity', '1');
      await page.screenshot({ path: test.info().outputPath(`${id === humanId ? 'human' : id}.png`) });
      await expect(hint).toBeVisible();
    }
  }, 'edge-authors');
});

test('Hosted version checks use the signed-in server and open a changed build separately', async ({ page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const path = `${origin}/workbench/version`;
    expect((await page.request.get(path)).status()).toBe(401);
    await page.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
    await page.goto(`${origin}/?board=${board}`);
    const opened = await page.evaluate(() => performance.timeOrigin);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Version & updates' }).click();
    const menu = page.getByRole('menu', { name: 'Version & updates' });
    await expect(menu).not.toContainText('npm');
    const check = menu.getByText('Check server build');
    const response = page.waitForResponse(path);
    await check.click();
    await expect(menu).toContainText('matches the server');
    const live = await (await response).json();
    await page.route(path, (route) => route.fulfill({ json: { ...live, bundleStamp: 'another-build' } }));
    await check.click();
    await expect(menu).toContainText('Save or copy drafts');
    const popup = page.waitForEvent('popup');
    await menu.getByText('Reload in a new tab').click();
    const fresh = await popup;
    await expect(fresh).toHaveURL(page.url());
    await expect(fresh.locator('.canvas-node').first()).toBeVisible();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened);
  }, 'writer');
});

test('Box owner sees MCP card edits live and keeps an unsaved draft', async ({ page }) => {
  await withBox(async ({ origin, boards: [board], writer }) => {
    await page.goto(`${origin}/?board=${board}`);
    const card = page.locator('.canvas-node').filter({ hasText: 'Research note' });
    await expect(card).toContainText('Reading Research');
    const opened = await page.evaluate(() => performance.timeOrigin);
    const id = await card.getAttribute('data-node-id');
    const client = new Client({ name: 'fixture', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      requestInit: { headers: { authorization: `Bearer ${writer}` } },
    });
    const update = async (content: string) => {
      const snapshot = await page.evaluate(
        async (board) => (await fetch(`/shared/snapshot?board=${board}`)).json(),
        board,
      );
      const note = snapshot.board.nodes.find((n: { id: string }) => n.id === id);
      const result = await client.callTool({
        name: 'canvas_update_node',
        arguments: {
          expectedBoardId: board,
          id,
          content,
          expectedContentRevision: note.contentRevision,
          requestId: crypto.randomUUID(),
        },
      });
      expect(result.isError).not.toBe(true);
    };
    try {
      await client.connect(transport);
      await update('New findings');
      await expect(card.locator('.md-card-content')).toHaveText('New findings');
      await card.screenshot({ path: test.info().outputPath('live-card.png') });
      await card.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
      await page.locator('.md-reader-editable').fill('My local draft');
      await update('Another revision');
      const conflict = page.getByTestId('expanded-node');
      await expect(conflict.getByRole('textbox', { name: 'Your draft', exact: true })).toHaveValue(/My local draft/);
      await expect(conflict.getByRole('textbox', { name: 'Committed text', exact: true })).toHaveValue(
        'Another revision',
      );
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened);
      await conflict.screenshot({ path: test.info().outputPath('preserved-draft.png') });
    } finally {
      await client.close();
      await transport.close();
    }
  }, 'writer');
});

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
    const opened = await page.evaluate(() => performance.timeOrigin);
    await page.locator('.board-node').getByRole('button', { name: 'Open board' }).click();
    await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened);
    await page.getByRole('button', { name: 'Back to Research' }).click();
    await expect(note).toBeInViewport();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened);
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
    // Reload on the penultimate animation frame, before the 150 ms zoom finishes.
    const now = new Date();
    await robin.clock.install({ time: now });
    await robin.clock.pauseAt(new Date(now.getTime() + 1000));
    await robin.keyboard.press('Control+=');
    await robin.clock.runFor(144);
    const animating = (await card.boundingBox())!.width;
    expect(animating).toBeGreaterThan(fitted!.width);
    expect(animating).toBeLessThan(fitted!.width * 1.25);
    await robin.reload();
    await robin.clock.resume();
    await expect(card).toBeVisible();
    expect((await card.boundingBox())!.width).toBeCloseTo(fitted!.width * 1.25, 1);
    await alex.context().close();
    await robin.context().close();
  });
});

test('Hosted cursor stays on a new link destination and redirects an unfinished trail from its visible tip', async ({
  page,
}) => {
  await withBox(async ({ origin, boards: [board] }) => {
    // Control the arrival of presence packets independently of the board poll.
    let next = Promise.withResolvers<object>();
    await page.route('**/agent/presence?*', async (route) => {
      const cursor = await next.promise;
      next = Promise.withResolvers<object>();
      await route.fulfill({ json: { version: crypto.randomUUID(), cursors: [cursor] } });
    });
    const send = (fields: object) =>
      next.resolve({ sessionId: 'motion', provider: 'Amp', ownerLabel: 'River', ...fields });
    await page.goto(`${origin}/?board=${board}`);
    await expect(page.locator('[data-node-id="reference-card"]').first()).toBeVisible();
    const tip = page.locator('.agent-cursor[data-session-id="motion"]');
    send({ focusNodeId: 'reference-card', action: 'Reading' });
    await expect(tip).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 457, 356)');
    const points = [
      { x: 740, y: 180 },
      { x: 292.5, y: 455 },
    ];
    send({ action: 'Editing', trail: { id: 'link', relationTargetId: 'reference-card', points } });
    await expect(tip).toContainText('Editing');
    expect(await tip.evaluate((el) => getComputedStyle(el).transform)).toBe('matrix(1, 0, 0, 1, 457, 356)');
    // Freeze each new move in the browser, before a slow test runner can miss its first frame.
    await tip.evaluate((el) => {
      new MutationObserver(() => {
        for (const move of el.getAnimations()) {
          move.pause();
          move.currentTime = 0;
        }
      }).observe(el, { attributeFilter: ['style'] });
    });
    // A two-card alignment must still visit both centers. Interrupt it halfway through its final leg.
    send({ action: 'Reading', trail: { id: 'align', points } });
    await expect(tip).toContainText('Reading');
    expect(await tip.evaluate((el) => Number(el.getAnimations()[0]!.effect!.getTiming().duration))).toBeLessThanOrEqual(
      100,
    );
    const paused = await tip.evaluate((el) => {
      const move = el.getAnimations()[0]!;
      move.currentTime = Number(move.effect!.getTiming().duration) * 0.75;
      return getComputedStyle(el).transform;
    });
    expect(paused).toBe('matrix(1, 0, 0, 1, 516.25, 317.5)');
    send({ focusNodeId: 'reference-card', action: 'Editing' });
    await expect(tip).toContainText('Editing');
    expect(await tip.evaluate((el) => getComputedStyle(el).transform)).toBe(paused);
    expect(await tip.evaluate((el) => Number(el.getAnimations()[0]!.effect!.getTiming().duration))).toBeLessThanOrEqual(
      100,
    );
    await tip.evaluate((el) => el.getAnimations()[0]!.play());
    await expect(tip).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 457, 356)');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    send({ action: 'Reading', trail: { id: 'reduced', points } });
    await expect(tip).toContainText('Reading');
    expect(await tip.evaluate((el) => getComputedStyle(el).transform)).toBe('matrix(1, 0, 0, 1, 292.5, 455)');
  }, 'sessions');
});

test('Hosted editors receive continuous cursor motion on an otherwise quiet board', async ({ browser, page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const editor = await browser.newPage({ viewport: page.viewportSize() });
    try {
      await editor.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
      for (const tab of [page, editor]) {
        await tab.goto(`${origin}/?board=${board}`);
        await expect(tab.locator('.canvas-node').first()).toBeVisible();
        await expect(tab.locator('html[data-cursor-stream]')).toHaveCount(1);
      }
      await page.mouse.move(250, 320);
      const cursor = editor.locator('.human-cursor');
      await expect(cursor).toBeVisible();
      const samples = cursor.evaluate(async (el) => {
        const positions = new Set<string>();
        const start = performance.now();
        while (performance.now() - start < 2000) {
          positions.add(el.style.transform);
          await new Promise(requestAnimationFrame);
        }
        return positions.size;
      });
      const start = Date.now();
      while (Date.now() - start < 2000) await page.mouse.move(250 + Math.floor((Date.now() - start) * 0.3), 320);
      await page.mouse.move(850, 320);
      // Count distinct server targets, not CSS frames interpolated between stale positions.
      expect(await samples).toBeGreaterThan(6);
      await expect.poll(async () => (await cursor.boundingBox())?.x).toBeCloseTo(850, 0);
      await editor.emulateMedia({ reducedMotion: 'reduce' });
      await expect(cursor).toHaveCSS('transition-duration', '0s');
    } finally {
      await editor.close();
    }
  }, 'sessions');
});

test('Here now counts viewers once across tabs and follows board departures', async ({ browser, page }) => {
  test.setTimeout(90_000);
  await withBox(async ({ origin, boards: [board, other] }) => {
    const url = `${origin}/?board=${board}&theme=daylight`;
    const account = page.getByRole('button', { name: 'Account: Peter' });
    const stack = page.getByRole('button', { name: /^Here now:/ });
    const join = async (tab: Page, name: string, target = url) => {
      await tab.context().addCookies([{ name: 'fixture-subject', value: name, url: origin }]);
      await tab.goto(target);
      await expect(tab.locator('.canvas-node').first()).toBeVisible();
    };
    await join(page, 'Peter');
    await expect(account).toBeVisible();
    const right = (await account.boundingBox())!.x;
    await expect(stack).toBeHidden();
    await page.locator('.top-bar').screenshot({ path: test.info().outputPath('alone.png') });
    const reader = await browser.newContext();
    const robin = await reader.newPage();
    const duplicate = await reader.newPage();
    const alex = await browser.newPage();
    const owner = await browser.newPage();
    try {
      await join(owner, 'owner', `${origin}/?board=${other}`);
      await join(robin, 'Robin');
      await duplicate.goto(url);
      await expect(duplicate.getByRole('button', { name: 'Here now: 2 people, including you' })).toBeVisible();
      await join(alex, 'Alex');
      await owner.goto(`${url}&agent=review`);
      await expect(owner.locator('.canvas-node').first()).toBeVisible();
      await expect(owner.getByRole('button', { name: /^Account:/ })).toBeHidden();
      await expect(stack).toHaveAccessibleName('Here now: 3 people, including you');
      await owner.goto(url);
      await expect(stack).toHaveAccessibleName('Here now: 4 people, including you');
      await expect(stack.locator('.viewer-face:visible')).toHaveText(['R', 'A', '+1']);
      await robin.close();
      expect((await account.boundingBox())!.x).toBeCloseTo(right, 0);
      await page.bringToFront();
      await page.locator('.top-bar').screenshot({ path: test.info().outputPath('stack.png') });
      const xy = (await stack.boundingBox())!;
      await page.mouse.move(xy.x - 90, xy.y + 15);
      await page.mouse.move(xy.x + 10, xy.y + 15, { steps: 20 });
      await stack.click();
      const roster = page.getByRole('region', { name: 'Here now' });
      await expect(roster.getByRole('listitem')).toHaveText(['PPeterYou', 'RRobin', 'AAlex', 'RRiver Lin']);
      await page.screenshot({ path: test.info().outputPath('roster.png') });
      await account.click();
      await expect(roster).toBeHidden();
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
      await page.keyboard.press('Escape');
      for (const width of [1920, 1024, 600, 481, 480, 360]) {
        await page.setViewportSize({ width, height: 700 });
        await expect(account).toBeInViewport({ ratio: 1 });
        await expect(stack.locator('.viewer-face:visible')).toHaveText(width > 480 ? ['R', 'A', '+1'] : ['R', '+2']);
      }
      await stack.click();
      await expect(roster).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath('narrow.png') });
      await owner.goto(`${origin}/?board=${other}`);
      await expect(roster.getByRole('listitem')).toHaveCount(3);
      await duplicate.close();
      await expect(roster.getByRole('listitem')).toHaveCount(2);
      for (const theme of ['harbor', 'high-contrast', 'midnight', 'sepia', 'arctic', 'ember', 'forest', 'volt']) {
        await page.goto(`${origin}/?board=${board}&theme=${theme}`);
        await stack.click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(roster.getByRole('listitem')).toHaveText(['PPeterYou', 'AAlex']);
        await expect(roster).toBeInViewport({ ratio: 1 });
      }
      await alex.close();
      await expect(stack).toBeHidden();
      await expect(roster).toBeHidden();
    } finally {
      await reader.close();
      await owner.close();
      await alex.close();
    }
  }, 'viewers');
});

test('Hosted cursor reconnects after polling alongside a blocked peer', async ({ browser, page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const editor = await browser.newPage({ viewport: page.viewportSize() });
    try {
      await editor.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
      await editor.routeWebSocket('**/cursor-socket*', (route) => route.close());
      const connected = page.waitForEvent('websocket', { predicate: (ws) => ws.url().includes('/cursor-socket') });
      await page.addInitScript(() => {
        window.WebSocket = class extends WebSocket {
          constructor(url: string | URL) {
            super(url);
            if (String(url).includes('/cursor-socket'))
              window.addEventListener('drop-stream', () => this.close(), { once: true });
          }
        };
      });
      for (const tab of [page, editor]) {
        await tab.goto(`${origin}/?board=${board}`);
        await expect(tab.locator('.canvas-node').first()).toBeVisible();
      }
      await connected;
      const live = page.locator('html[data-cursor-stream]');
      await expect(live).toHaveCount(1);
      await editor.mouse.move(420, 320);
      const x = async (tab: Page) => (await tab.locator('.human-cursor').boundingBox({ timeout: 2000 }))?.x;
      await expect.poll(() => x(page)).toBeCloseTo(420, 0);
      await page.mouse.move(610, 320);
      await expect.poll(() => x(editor)).toBeCloseTo(610, 0);
      await page.evaluate(() => window.dispatchEvent(new Event('drop-stream')));
      await expect(live).toHaveCount(0);
      const posted = page.waitForRequest(
        (req) => req.url().endsWith('/human-presence') && req.postDataJSON()?.cursor?.x != null,
      );
      await page.mouse.move(740, 320);
      await posted;
      await expect.poll(() => x(editor)).toBeCloseTo(740, 0);
      await expect(live).toHaveCount(1);
      await editor.mouse.move(530, 320);
      await expect.poll(() => x(page)).toBeCloseTo(530, 0);
      await expect(editor.locator('html[data-cursor-stream]')).toHaveCount(0);
    } finally {
      await editor.close();
    }
  }, 'sessions');
});

async function changeEditorAccess(page: Page, change: Record<string, string>) {
  const status = await page.evaluate(async (change) => {
    const response = await fetch('/owner/access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject: 'Editor', ...change }),
    });
    return response.status;
  }, change);
  expect(status).toBe(200);
}

test('Hosted cursor stream isolates boards and closes on live revocation', async ({ browser, page, context }) => {
  await withBox(async ({ origin, boards: [board, other] }) => {
    const editor = await browser.newPage({ viewport: page.viewportSize() });
    const second = await context.newPage();
    try {
      await editor.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
      const stream = editor.waitForEvent('websocket', { predicate: (ws) => ws.url().includes('/cursor-socket') });
      for (const tab of [page, editor, second]) {
        await tab.goto(`${origin}/?board=${tab === second ? other : board}`);
        await expect(tab.locator('html[data-cursor-stream]')).toHaveCount(1);
      }
      const socket = await stream;
      const closed = socket.waitForEvent('close');
      const viewers = page.getByRole('button', { name: /^Here now:/ });
      await expect(viewers).toHaveAccessibleName('Here now: 2 people, including you');
      await second.mouse.move(800, 320);
      await page.mouse.move(500, 320);
      await expect(editor.locator('.human-cursor')).toBeVisible();
      await expect(second.locator('.human-cursor')).toHaveCount(0);
      await expect(editor.locator('.human-cursor')).toHaveCount(1);
      await editor.mouse.move(720, 520);
      const guest = page.locator('.human-cursor-tag', { hasText: 'Morgan Lee' });
      await expect(guest).toBeVisible();
      const frames: string[] = [];
      socket.on('framereceived', (frame) => frames.push(String(frame.payload)));
      await changeEditorAccess(page, { action: 'revokeGrant', scope: `board:${board}`, previous: 'edit' });
      const count = frames.length;
      await page.mouse.move(700, 320);
      await expect(guest).toHaveCount(0);
      await closed;
      expect(frames).toHaveLength(count);
      await expect(viewers).toBeHidden();
    } finally {
      await editor.close();
      await second.close();
    }
  }, 'sessions');
});

test('Hosted polling drops an editing cursor only after the last edit grant ends', async ({ browser, page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const editor = await browser.newPage({ viewport: page.viewportSize() });
    try {
      await editor.context().addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
      for (const tab of [page, editor]) {
        await tab.goto(`${origin}/?board=${board}`);
        await expect(tab.locator('.canvas-node').first()).toBeVisible();
      }
      await changeEditorAccess(page, { action: 'grant', scope: 'canvas', level: 'edit' });
      await editor.mouse.move(720, 520);
      const guest = page.locator('.human-cursor-tag', { hasText: 'Morgan Lee' });
      await expect(guest).toBeVisible();
      await changeEditorAccess(page, { action: 'revokeGrant', scope: `board:${board}`, previous: 'edit' });
      await editor.mouse.move(840, 520);
      await expect.poll(async () => (await page.locator('.human-cursor').boundingBox())?.x).toBeCloseTo(840, 0);
      await changeEditorAccess(page, { action: 'grant', scope: 'canvas', previous: 'edit', level: 'read' });
      await expect(guest).toHaveCount(0);
    } finally {
      await editor.close();
    }
  }, 'writer');
});

test('Hosted editing cursors refresh the same account on an open stream after sign-in', async ({ browser, page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const other = await browser.newContext();
    try {
      await other.addCookies([
        { name: 'fixture-subject', value: 'Editor', url: origin },
        { name: 'fixture-missing-profile', value: '1', url: origin },
      ]);
      const editor = await other.newPage();
      const url = `${origin}/?board=${board}`;
      await page.goto(url);
      await editor.goto(url);
      // Filtered clearCookies briefly drops the session too, making a live poll reload on 401.
      await other.addCookies([{ name: 'fixture-missing-profile', value: '', url: origin, expires: 1 }]);
      await editor.reload();
      await expect(editor.locator('html')).toHaveAttribute('data-cursor-stream', '');
      await editor.mouse.move(720, 520);
      const tag = page.locator('.human-cursor-tag');
      await expect(tag).toHaveText(/^Member [a-f0-9]{6}$/);
      const face = page.locator('.viewer-stack .viewer-face:visible');
      await expect(face).toHaveText('M');
      await page.locator('.viewer-stack').click();
      const peer = page.locator('#here-now li').last();
      await expect(peer).toContainText(await tag.innerText());
      // Isolate the socket: a subsequent HTTP heartbeat would mask a stale name.
      await editor.route('**/api/canvas/human-presence*', (route) => route.abort());
      await page.screenshot({ path: test.info().outputPath('fallback.png') });
      const fresh = await other.newPage();
      await fresh.goto(`${origin}/auth/signin?board=${board}`);
      await expect(fresh.locator('html')).toHaveAttribute('data-account-name', 'Morgan Lee');
      await fresh.close();
      await editor.mouse.move(750, 550);
      await expect(tag).toHaveText('Morgan Lee');
      await expect(peer).toContainText('Morgan Lee');
      await page.screenshot({ path: test.info().outputPath('refreshed.png') });
    } finally {
      await other.close();
    }
  }, 'sessions');
});

test('Hosted editing cursors use the signed-in names in both directions', async ({ browser, page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const other = await browser.newContext();
    try {
      await other.addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
      const editor = await other.newPage();
      await Promise.all(
        [page, editor].map(async (tab) => {
          await tab.addInitScript(() => localStorage.setItem('pmx-canvas-human-name', 'Old nickname'));
          await tab.goto(`${origin}/?board=${board}&name=Local`);
          await expect(tab.locator('.canvas-node').first()).toBeVisible();
        }),
      );
      await page.mouse.move(620, 420);
      await editor.mouse.move(720, 520);
      await expect(editor.locator('.human-cursor-tag', { hasText: 'River Lin' })).toBeVisible();
      await expect(page.locator('.human-cursor-tag', { hasText: 'Morgan Lee' })).toBeVisible();
      await expect(editor.locator('.human-cursor-tag', { hasText: 'Morgan Lee' })).toHaveCount(0);
      await expect(page.locator('.human-cursor-tag', { hasText: 'River Lin' })).toHaveCount(0);
      await expect(editor.locator('.agent-cursor:visible')).toContainText('Amp · River Lin');
      const who = editor.locator('.agent-cursor-who');
      expect(await who.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath('editor-name.png') });
      await test.info().attach('Editor sees owner cursor', {
        body: await editor.screenshot({ path: test.info().outputPath('cursor.png') }),
        contentType: 'image/png',
      });
    } finally {
      await other.close();
    }
  }, 'sessions');
});

for (const width of [1440, 2560, 390])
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
        await context.route('https://profiles.example/river.svg', (route) =>
          route.fulfill({
            contentType: 'image/svg+xml',
            body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#095753"/><circle cx="16" cy="11" r="6" fill="#f1ce9c"/><circle cx="16" cy="32" r="13" fill="#9ed6be"/></svg>',
          }),
        );
        const page = await context.newPage();
        await page.goto(`${origin}/shared?board=${board}`);
        await expect(page).toHaveURL(`${origin}/?board=${board}`);
        await expect(page.locator('.top-bar')).toBeVisible();
        await expect(page.locator('.top-bar .agent-chip-who')).toHaveText('Amp · River Lin');
        const displayName = role === 'owner' ? 'River Lin' : role === 'editor' ? 'Morgan Lee' : subject;
        const avatar = page.getByRole('button', { name: `Account: ${displayName}` });
        await expect(avatar).toBeInViewport({ ratio: 1 });
        if (width < 600) await avatar.tap();
        else {
          const bounds = (await avatar.boundingBox())!;
          await page.mouse.move(width - 160, 32);
          await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 15 });
          await avatar.click();
        }
        const signOut = page.getByRole('button', { name: 'Sign out' });
        await expect(signOut).toBeInViewport();
        await expect(page.locator('#hosted-account')).toContainText(displayName);
        await page.keyboard.press('Escape');
        await expect(signOut).toBeHidden();
        await avatar.click();
        await page.mouse.click(width / 2, 400);
        await expect(signOut).toBeHidden();
        if (role === 'owner')
          await expect
            .poll(() => avatar.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
            .toBeGreaterThan(0);
        else await expect(avatar).toHaveText(displayName[0]!);
        await expect(page.getByRole('button', { name: /^Your name:/ })).toHaveCount(0);
        await expect(page.locator('#stage')).toHaveCount(0);
        await expect(page.locator('.canvas-node[data-task-focus]')).toHaveAttribute('data-node-id', 'reference-card');
        await expect(page.locator('.box-session')).toHaveCount(0);
        await page.reload();
        await expect(page.locator('.task-chip')).toHaveAccessibleName(
          role === 'owner' || role === 'editor' ? 'New task' : 'Connect agent',
        );
        await expect(page.locator('.top-bar .agent-chip')).toContainText('ReadingAmp · River Lin');
        await expect(page.locator('.box-session')).toHaveCount(0);
        await expect(page.locator('.agent-cursor:visible')).toContainText('Amp · River Lin');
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
          await expect(
            panel
              .locator('article')
              .filter({ hasText: `Review from ${role}` })
              .locator('strong'),
          ).toHaveText(displayName);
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
        const composer = page.getByRole('dialog', { name: 'New task' });
        if (editable) {
          await expect(composer.getByLabel('Task', { exact: true })).toBeFocused();
          await expect(composer.getByRole('button', { name: /Whole board · 3/ })).toBeVisible();
          await composer.getByRole('button', { name: 'Sessions & setup' }).click();
        }
        const sessions = page.getByRole('complementary', { name: 'Session', exact: true });
        const past = sessions.getByText('Past sessions (1)', { exact: true });
        await expect(past).toBeVisible();
        await expect(sessions.getByText('Session receipt · 1 touch', { exact: true })).toBeHidden();
        await page.screenshot({
          path: test.info().outputPath(`sessions-${role}-${width}.png`),
          animations: 'disabled',
        });
        await past.click();
        await sessions.getByText('Session receipt · 1 touch', { exact: true }).click();
        await expect(sessions.getByText('Read · Reference', { exact: true })).toBeVisible();
        if (role === 'owner') {
          await sessions.getByRole('button', { name: 'Details and End' }).click();
          await expect(sessions.getByText('Private fixture instruction')).toBeVisible();
          await sessions.getByRole('button', { name: 'Close sessions' }).click();
          const steer = page.getByRole('textbox', { name: 'Steer the agent' });
          await steer.fill('Review this reference');
          await steer.press('Enter');
          await expect(page.getByText('Queued for Amp.')).toBeVisible();
        } else {
          await expect(sessions).not.toContainText('Private fixture instruction');
          await expect(page.locator('.command-bar')).toHaveCount(0);
        }
        if (role === 'editor') {
          await sessions.getByRole('button', { name: 'New task' }).click();
          await composer.getByRole('button', { name: /Whole board · 3/ }).click();
          await composer.getByRole('button', { name: 'Pinned cards · 1' }).click();
          await expect(composer.getByRole('listitem')).toHaveText(['Reference']);
          await composer.getByPlaceholder('What should your agent do?').fill('Check the sources');
          await page.keyboard.press('Escape');
          await expect(composer.getByRole('listitem')).toHaveCount(0);
          await page.keyboard.press('Escape');
          if (width === 1440) {
            await page.getByRole('button', { name: 'Clear pins', exact: true }).click();
            await expect(page.getByText('Pins cleared', { exact: true })).toBeVisible();
            await page
              .locator('.canvas-node')
              .filter({ has: page.locator('.node-title', { hasText: /^Research note$/ }) })
              .locator('.node-titlebar .node-type-icon')
              .click();
            await page.getByRole('button', { name: 'Start agent', exact: true }).click();
            await expect(composer.getByRole('button', { name: 'Discard draft and use selection' })).toBeVisible();
            await expect(composer.getByLabel('Task', { exact: true })).toHaveValue('Check the sources');
            await page.screenshot({ path: test.info().outputPath('keep-draft.png') });
            await page.keyboard.press('Escape');
          }
          await page.getByRole('button', { name: 'Resume draft', exact: true }).click();
          await expect(composer.getByLabel('Task', { exact: true })).toHaveValue('Check the sources');
          await context.route('https://ampcode.com/**', (route) => route.fulfill({ body: 'Amp composer boundary' }));
          const started = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/agent/sessions'));
          if (width === 1440) {
            // The cleared pins reach the resumed draft instead of sending a stale pinned set.
            await expect(composer.getByRole('button', { name: /Pinned cards · 0/ })).toBeVisible();
            await expect(composer.getByRole('status')).toHaveText(
              'Choose between 1 and 100 cards, or use the whole board.',
            );
            await page.screenshot({ path: test.info().outputPath('resumed-pins-cleared.png') });
            await composer.getByRole('button', { name: /Pinned cards · 0/ }).click();
            await composer.getByRole('button', { name: /Whole board · 3/ }).click();
          }
          await composer.getByLabel('Task', { exact: true }).press('Control+Enter');
          expect((await started).postDataJSON()).toMatchObject(
            width === 1440
              ? { scope: 'board', selectedNodeIds: [] }
              : { scope: 'pinned', selectedNodeIds: ['reference-card'] },
          );
          await expect(composer).toHaveCount(0);
          await expect(sessions).toHaveCount(0);
          await page.getByRole('button', { name: 'New task', exact: true }).click();
          await composer.getByRole('button', { name: 'Sessions & setup' }).click();
          await expect(sessions.getByText('A task has not started yet.')).toBeVisible();
          await sessions.getByRole('button', { name: 'Details and End' }).click();
          await expect(sessions.getByText(/^Send the prepared prompt in Amp to start this task\./)).toBeVisible();
          await expect(sessions.getByRole('link', { name: 'Open Amp ↗' })).toBeVisible();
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

test('Hosted agent messages show only in the starter’s session details', async ({ browser, page }) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const other = await browser.newContext({ viewport: page.viewportSize() });
    try {
      const open = async (tab: Page) => {
        await tab.goto(`${origin}/?board=${board}`);
        await tab.locator('.task-chip').click();
        await tab.getByRole('dialog', { name: 'New task' }).getByRole('button', { name: 'Sessions & setup' }).click();
        return tab.getByRole('complementary', { name: 'Session', exact: true });
      };
      const sessions = await open(page);
      // One person's two sessions of an agent are one entry in the top bar, apart from another person's.
      await expect(page.locator('.top-bar .agent-chip')).toHaveCount(2);
      // So are they here. The row stays quiet about sessions until its details open from the top bar.
      const agent = sessions.locator('.session-panel-body > article').filter({ hasText: 'Started by you' });
      await expect(agent).toHaveCount(1);
      await expect(agent.locator('.task-byline b')).toHaveText('Amp');
      await expect(agent).not.toContainText('2 sessions');
      // The initials that open Details appear only in the compact top bar.
      const desktop = page.viewportSize()!;
      await page.setViewportSize({ ...desktop, width: 760 });
      await page.getByRole('button', { name: 'Amp · River Lin session details' }).click();
      await expect(agent).toContainText('2 sessions on this board');
      // A second press keeps them open.
      await page.getByRole('button', { name: 'Amp · River Lin session details' }).click();
      await page.setViewportSize(desktop);
      await expect(agent).toContainText('Browser check');
      await expect(agent).toContainText('Private fixture instruction');
      const messages = agent.getByRole('region', { name: 'Agent messages' });
      await expect(messages.getByRole('heading', { name: 'Agent messages' })).toBeVisible();
      await expect(messages.locator('.task-message small:first-child')).toHaveText([
        'Amp → Amp · received',
        'Amp → Amp · queued',
        // Another person's agent is named with its starter.
        'Amp (Morgan Lee) → Amp · queued',
      ]);
      await expect(messages).toContainText('Does the failure survive a hard reload?');
      await expect(messages.getByText('Card: Reference').first()).toBeVisible();
      // One session allows other people's agents and one does not, so neither setting is claimed for both.
      const mode = messages.getByRole('combobox', { name: 'Who can message this agent' });
      await expect(mode).toHaveValue('mixed');
      await expect(messages.getByText(/sessions have different settings/)).toBeVisible();
      await messages.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('agent-messages-owner.png'), animations: 'disabled' });
      await mode.selectOption('off');
      await expect(messages.getByText('Off. Other agents cannot message this agent.')).toBeVisible();
      // Opting out covers both sessions and closes their pending messages instead of holding them.
      await expect(messages.locator('.task-message small:first-child')).toHaveText([
        'Amp → Amp · received',
        'Amp → Amp · expired',
        'Amp (Morgan Lee) → Amp · expired',
      ]);
      await messages.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('agent-messages-off.png'), animations: 'disabled' });

      await other.addCookies([{ name: 'fixture-subject', value: 'Editor', url: origin }]);
      const editor = await other.newPage();
      const theirs = await open(editor);
      // The editor reads only their own agent's exchange, never the owner's agents talking to each other.
      await theirs.getByRole('button', { name: 'Details', exact: true }).click();
      await expect(
        theirs
          .getByText('Only the owner can see its tasks or end it.')
          .or(theirs.getByText('Only River Lin can see its tasks or end it.')),
      ).toBeVisible();
      await theirs.getByRole('button', { name: 'Details and End' }).click();
      const own = theirs.getByRole('region', { name: 'Agent messages' });
      await expect(own).toHaveCount(1);
      await expect(own.getByText('Amp → Amp (River Lin) · expired', { exact: true })).toBeVisible();
      await expect(theirs).not.toContainText('hard reload');
      const leaked = await editor.evaluate(async (id) => (await fetch(`/agent/sessions?board=${id}`)).text(), board);
      expect(leaked).not.toContain('hard reload');
      await own.scrollIntoViewIfNeeded();
      await editor.screenshot({ path: test.info().outputPath('agent-messages-editor.png'), animations: 'disabled' });

      // The preview names what ends and what does not. Ending one leaves the other, then all ends the rest.
      await page.bringToFront();
      await agent.getByRole('button', { name: 'End: Browser check' }).click();
      const preview = agent.getByRole('group', { name: 'End this Amp session?' });
      await expect(preview.locator('.agent-keep')).toContainText('Private fixture instruction');
      await expect(preview.locator('.agent-keep')).toContainText('Morgan Lee’s Amp');
      await expect(preview.locator('#end-preview')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(agent.getByRole('button', { name: 'End: Browser check' })).toBeFocused();
      await agent.getByRole('button', { name: 'End all…' }).click();
      const all = agent.getByRole('group', { name: 'End all your Amp sessions on Research?' });
      await expect(all.locator('ul').first().getByRole('listitem')).toHaveCount(2);
      await page.screenshot({ path: test.info().outputPath('end-all-preview.png'), animations: 'disabled' });
      await all.getByRole('button', { name: 'Keep them' }).click();
      await agent.getByRole('button', { name: 'End: Browser check' }).click();
      await preview.getByRole('button', { name: 'End 1 session' }).click();
      await expect(sessions.getByText('1 session ended. Your Amp connection still works.')).toBeVisible();
      await expect(agent).toContainText('1 session on this board');
      await agent.getByRole('button', { name: 'End: Private fixture instruction' }).click();
      const unread = await page.evaluate(
        async (boardId) =>
          (
            await fetch('/agent/steer', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-PMX-Workbench': '1' },
              body: JSON.stringify({
                boardId,
                provider: 'Amp',
                message: 'Rename the cards',
                requestId: crypto.randomUUID(),
              }),
            })
          ).status,
        board,
      );
      expect(unread).toBe(200);
      // Polling must not silently add another message to an open confirmation.
      await page.waitForResponse((response) => response.url().includes('/agent/sessions?board='));
      await preview.getByRole('button', { name: 'End 1 session', exact: true }).click();
      await expect(sessions.getByText(/Sessions or messages changed. Nothing was ended/)).toBeVisible();
      await expect(sessions.locator('.task-note')).toBeInViewport();
      await expect(agent.getByText('Queued: “Rename the cards”')).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('end-conflict.png'), animations: 'disabled' });
      await agent.getByRole('button', { name: 'End: Private fixture instruction' }).click();
      // An unread message is cancelled with its session, and the preview says so first.
      await expect(preview.getByText('Cancels your unread message: “Rename the cards”')).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('end-cancels-message.png'), animations: 'disabled' });
      await preview.getByRole('button', { name: 'End 1 session and cancel 1 message' }).click();
      await expect(
        sessions.getByText('1 session ended, 1 message cancelled. Your Amp connection still works.'),
      ).toBeVisible();
      await expect(agent).toHaveCount(0);
      await expect(sessions.getByText('Past sessions (3)', { exact: true })).toBeVisible();
      await expect(sessions.locator('article.task-row').filter({ hasText: 'Started by Morgan Lee' })).toBeVisible();
      await expect(theirs.getByRole('button', { name: /^End: / })).toBeVisible();
    } finally {
      await other.close();
    }
  }, 'messages');
});

test('a guest portal visit folds the top bar before it shortens the board names', async ({ browser }, info) => {
  await withBox(async ({ origin, boards: [board] }) => {
    const guest = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    try {
      await guest.addCookies([{ name: 'fixture-subject', value: 'Peter', url: origin }]);
      const page = await guest.newPage();
      await page.goto(`${origin}/?board=${board}`);
      await page.locator('.board-node').getByRole('button', { name: 'Open board' }).click();
      await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
      const more = page.getByRole('button', { name: /^More: export/ });
      const names = page.locator('.top-bar .board-switcher-name');
      await expect(names).toHaveText(['Back to Research', 'Review']);
      for (const [width, folded] of [
        [1920, false],
        [1440, true],
        [1024, true],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await expect(more).toBeVisible({ visible: folded });
        await expect
          .poll(() => names.evaluateAll((all) => all.map((name) => name.scrollWidth - name.clientWidth)))
          .toEqual([0, 0]);
        await page.locator('.top-bar').screenshot({ path: info.outputPath(`guest-bar-${width}.png`) });
      }
      // Below that the Back button is an arrow, which still names its board to screen readers and on hover.
      const back = page.getByRole('button', { name: 'Back to Research', exact: true });
      for (const width of [700, 600, 540, 400]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(names.first()).toBeHidden();
        await expect.poll(() => names.last().evaluate((name) => name.scrollWidth - name.clientWidth)).toBe(0);
        await expect(back).toBeInViewport({ ratio: 1 });
        await expect(more).toBeInViewport({ ratio: 1 });
        await page.locator('.top-bar').screenshot({ path: info.outputPath(`guest-bar-${width}.png`) });
      }
      await back.hover();
      await expect(page.getByRole('tooltip', { name: 'Back to Research' })).toBeVisible();
      await back.click();
      await expect(page.getByText('Reading Research', { exact: true })).toBeVisible();
    } finally {
      await guest.close();
    }
  }, 'viewers');
});
