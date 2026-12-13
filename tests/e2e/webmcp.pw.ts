import { expect, test, type Page, type Request } from '@playwright/test';
import { withBox } from './with-box.js';
import { renderedCamera } from './workspace-fixture.js';

type Descriptor = { name: string; execute(input: Record<string, string>): unknown };
declare global {
  interface Window {
    registrations: string[];
    boardTools: Map<string, Descriptor>;
  }
}

// Only the browser's experimental registration boundary is substituted.
function installRegistry() {
  window.registrations = [];
  window.boardTools = new Map();
  Object.defineProperty(document, 'modelContext', {
    value: {
      registerTool(tool: Descriptor, { signal }: { signal: AbortSignal }) {
        window.registrations.push(tool.name);
        window.boardTools.set(tool.name, tool);
        signal.addEventListener('abort', () => window.boardTools.delete(tool.name));
      },
    },
  });
}

function call(page: Page, name: string, input: Record<string, string> = {}) {
  return page.evaluate(([name, input]) => window.boardTools.get(name)!.execute(input), [name, input] as const);
}

test('Hosted board WebMCP follows projected connections only in the reader tab', async ({ page, browser }) => {
  await withBox(async ({ origin, boards: [boardId] }) => {
    // Unsupported peer still renders the same board, without a fallback registry.
    await page.addInitScript(() => Object.defineProperty(document, 'modelContext', { value: undefined }));
    await page.goto(`${origin}/?board=${boardId}`);
    await expect(page.getByText('Reading Research', { exact: true })).toBeVisible();
    const original = await renderedCamera(page);
    const context = await browser.newContext();
    try {
      await context.addCookies([{ name: 'fixture-subject', value: 'Robin', url: origin }]);
      await context.addInitScript(installRegistry);
      const tab = await context.newPage();
      await tab.goto(page.url());
      const note = tab.locator('.canvas-node').filter({ hasText: 'Reading Research' });
      const locked = tab.locator('.canvas-node').filter({ hasText: 'Locked board' });
      const camera = await renderedCamera(tab);
      for (const query of ['audit-marker', 'Reading Review']) {
        const result = await call(tab, 'find_cards', { query });
        if (query === 'audit-marker') expect(result).toMatchObject({ matches: [] });
        else expect(JSON.stringify(result)).not.toContain('Reading Review');
      }
      const search = (await call(tab, 'find_cards', { query: 'canaries' })) as {
        boardId: string;
        searchToken: string;
        matches: { id: string; passage: string }[];
      };
      expect(search.matches).toEqual([
        expect.objectContaining({
          id: 'canary-log',
          passage: 'We deferred rollout because three of twelve canaries lost their saved filters after reconnecting.',
        }),
      ]);
      expect(await renderedCamera(tab)).toEqual(camera);
      expect(await call(tab, 'inspect_selection')).toMatchObject({ selected: [] });
      await locked.locator('.node-title').click();
      await expect(
        call(tab, 'show_card', { boardId, searchToken: search.searchToken, targetCardId: 'canary-log' }),
      ).rejects.toThrow(/changed/);
      expect(await call(tab, 'inspect_selection')).toMatchObject({
        selected: [{ title: 'Locked board', excerpt: '' }],
      });
      await note.locator('.node-title').click();
      const cardId = (await note.getAttribute('data-node-id'))!;
      const initial = await renderedCamera(tab);
      const savedLayout = async () => {
        const { board } = await page.evaluate(
          async (id) => (await fetch(`/shared/snapshot?board=${id}`)).json(),
          boardId,
        );
        expect(board.nodes.length).toBeGreaterThan(1);
        return board;
      };
      const before = await savedLayout();
      const writes: string[] = [];
      tab.on('request', (r) => {
        if (!['GET', 'HEAD'].includes(r.method())) writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
      });
      expect(await call(tab, 'inspect_selection')).toMatchObject({
        board: { id: boardId, name: 'Research' },
        selected: [{ id: cardId, type: 'markdown', excerpt: 'Reading Research' }],
      });
      expect(await call(tab, 'show_connections', { boardId, cardId })).toMatchObject({
        connections: [{ cardId: 'reference-card', direction: 'outgoing', kind: 'cites' }],
      });
      await expect(locked).toHaveClass(/relation-dimmed/);
      const reference = tab.locator('[data-node-id="reference-card"].canvas-node');
      await expect(reference).not.toHaveClass(/relation-dimmed/);
      await expect(reference).not.toBeInViewport();
      await call(tab, 'show_card', { boardId, cardId, targetCardId: 'reference-card' });
      await expect(reference).toHaveClass(/active/);
      await expect(reference).toBeInViewport({ ratio: 1 });
      await expect.poll(() => renderedCamera(tab)).not.toEqual(initial);
      await expect(call(tab, 'show_connections', { boardId, cardId })).rejects.toThrow(/selection changed/);
      expect(await call(tab, 'show_connections', { boardId, cardId: 'reference-card' })).toMatchObject({
        connections: [{ cardId, direction: 'incoming', kind: 'cites' }],
      });
      const path = test.info().outputPath('focused-card.png');
      await tab.screenshot({ path });
      await test.info().attach('Reader focused the connected card', { path, contentType: 'image/png' });
      expect(await savedLayout()).toEqual(before);
      expect(await renderedCamera(page)).toEqual(original);
      expect(await tab.evaluate(() => window.registrations)).toEqual([
        'inspect_selection',
        'find_cards',
        'show_connections',
        'show_card',
      ]);
      expect(writes).toEqual([]);
      const peerNote = page.locator(`.canvas-node[data-node-id="${cardId}"]`);
      await peerNote.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
      const peerEditor = page.getByTestId('expanded-node');
      await peerEditor.getByRole('button', { name: /Source/ }).click();
      await peerEditor.locator('textarea').fill('Revised observation');
      await page.keyboard.press('Control+s');
      // The peer's edit renders fresh Markdown in the reader before the tool runs.
      await expect(tab.getByText('Revised observation', { exact: true })).toBeAttached();
      expect(writes).toEqual(['POST /api/render']);
      const afterPeerEdit = writes.length;
      expect(await call(tab, 'find_cards', { query: 'Revised' })).toMatchObject({
        matches: [{ id: cardId, passage: 'Revised observation' }],
      });
      expect(await call(tab, 'find_cards', { query: 'canaries' })).toMatchObject({ matches: [{ id: 'canary-log' }] });
      expect(writes.slice(afterPeerEdit)).toEqual([]);
      await tab.goto(`${origin}/?board=${boardId}&card=reference-card`);
      await expect(tab).toHaveTitle('Reference');
      expect(await tab.evaluate(() => window.registrations)).toEqual([]);
    } finally {
      await context.close();
    }
  }, 'webmcp');
});

test('Hosted board WebMCP preserves owner drafts and rejects stale board commands', async ({ page, request }) => {
  await page.addInitScript(installRegistry);
  await withBox(async ({ origin, boards: [boardId] }) => {
    await page.goto(`${origin}/?board=${boardId}`);
    const note = page.locator('.canvas-node').filter({ hasText: 'Reading Research' });
    const cardId = (await note.getAttribute('data-node-id'))!;
    await note.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
    const expanded = page.getByTestId('expanded-node');
    await expanded.getByRole('button', { name: /Source/ }).click();
    const editor = expanded.locator('textarea');
    await editor.fill('Unsubmitted draft');
    const writes: string[] = [];
    page.on('request', (r) => {
      if (!['GET', 'HEAD'].includes(r.method())) writes.push(r.url());
    });
    expect(await call(page, 'inspect_selection')).toMatchObject({
      expanded: { id: cardId, excerpt: 'Reading Research' },
    });
    expect(await call(page, 'find_cards', { query: 'Unsubmitted' })).toMatchObject({ matches: [], searchToken: null });
    expect(await call(page, 'find_cards', { query: 'canaries' })).toMatchObject({
      matches: [{ id: 'canary-log' }],
      searchToken: null,
    });
    await call(page, 'show_connections', { boardId, cardId });
    await expect(call(page, 'show_card', { boardId, cardId, targetCardId: 'reference-card' })).rejects.toThrow(
      /expanded/,
    );
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue('Unsubmitted draft');
    expect(writes).toEqual([]);
    await expanded.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: /^Board: Research/ }).click();
    await page.getByRole('menuitem', { name: /Review/ }).click();
    await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
    await expect(call(page, 'show_card', { boardId, cardId, targetCardId: 'reference-card' })).rejects.toThrow(
      /board or selection changed/,
    );
    expect(await call(page, 'inspect_selection')).toMatchObject({ board: { name: 'Review' } });
    expect(await page.evaluate(() => window.registrations)).toHaveLength(4);
    await page.getByRole('button', { name: /^Board: Review/ }).click();
    await page.getByRole('menuitem', { name: 'All boards (Home)' }).click();
    await expect.poll(() => page.evaluate(() => window.boardTools.size)).toBe(0);
  }, 'webmcp');
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Local WebMCP control' } })).json();
  await request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await page.goto('/workbench');
  await expect(page.getByRole('button', { name: /^Board: Local WebMCP control/ })).toBeVisible();
  expect(await page.evaluate(() => window.registrations)).toEqual([]);
});

test('Tool focus does not start a newly visible viewer in a writable tab', async ({ page }) => {
  await page.addInitScript(installRegistry);
  await withBox(async ({ origin, boards: [boardId] }) => {
    await page.goto(`${origin}/?board=${boardId}`);
    const surface = page.locator('.canvas-node[data-node-id="tall-surface"]');
    const source = page.locator('.canvas-node[data-node-id="canary-log"]');
    await expect(surface).toBeAttached();
    await expect(surface).not.toBeInViewport();
    await expect(page.getByText('Reading Research', { exact: true })).toBeVisible();
    await expect(page.getByText('Rollout was deferred.', { exact: false })).toBeVisible();
    const saved = () =>
      page.evaluate(async (id) => (await (await fetch(`/shared/snapshot?board=${id}`)).json()).board, boardId);
    const before = await saved();
    const requests: Request[] = [];
    page.on('request', (r) => {
      if (!['GET', 'HEAD'].includes(r.method()) && !r.url().endsWith('/human-presence')) requests.push(r);
    });
    const { searchToken } = (await call(page, 'find_cards', { query: 'canaries' })) as { searchToken: string };
    expect(requests).toHaveLength(0);
    await call(page, 'show_card', { boardId, searchToken, targetCardId: 'canary-log' });
    await expect(source).toBeInViewport({ ratio: 1 });
    await expect(source.getByRole('link', { name: /three of twelve canaries/ })).toBeInViewport();
    await expect(surface).toBeInViewport();
    await expect(surface.locator('.viewer-host')).toHaveAttribute('data-viewer-mounted', 'false');
    expect(await saved()).toEqual(before);
    // The newly visible note needs one read-only Markdown render, never a board write.
    expect(requests.map((r) => `${r.method()} ${r.url()}`)).toEqual([`POST ${origin}/api/render`]);
    expect(requests[0]!.postDataJSON()).toMatchObject({ nodeId: 'canary-log', expectedBoardId: boardId });
    await page.mouse.wheel(0, 1);
    await expect(surface.locator('.viewer-host')).toHaveAttribute('data-viewer-mounted', 'true');
  }, 'webmcp');
});
