import { expect, test, type Locator } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { withBox } from './with-box.js';

test.use({ deviceScaleFactor: 2 });

for (const hosted of [true, false]) {
  test(`image picker and drop retain decoded images on ${hosted ? 'Box' : 'standalone'}`, async ({ page }) => {
    // Generated 16x16 teal square, independent of any uploaded diagram.
    const avif = Buffer.from(
      'AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZgAAAOptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAEOAAEAAAAAAAAAIAAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGF2MDEAAAAAamlwcnAAAABLaXBjbwAAABNjb2xybmNseAACAAIABoAAAAAMYXYxQ4EADAAAAAAUaXNwZQAAAAAAAAAQAAAAEAAAABBwaXhpAAAAAAMICAgAAAAXaXBtYQAAAAAAAAABAAEEgYIDhAAAAChtZGF0EgAKCRgM/9ogQEDQgDIRF/AAAEgAAACpjmX2aMw+J3A=',
      'base64',
    );
    const check = async (url: string) => {
      await page.goto(url);
      const pick = async (name: string, buffer: Buffer) => {
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Attach files', exact: true }).click();
        await (await chooser).setFiles({ name, mimeType: 'image/avif', buffer });
      };
      const images = page.locator('.canvas-node[data-node-type="image"]');
      await pick('invalid.avif', Buffer.from('not an image'));
      await expect(page.getByText(/Cannot read invalid.avif/)).toBeVisible();
      await pick('square.AVIF', avif);
      await expect(images.locator('img')).toHaveJSProperty('naturalWidth', 16);
      const point = { x: 310, y: 260 };
      await page.locator('.canvas-viewport').evaluate(
        (el, { point, bytes }) => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(new File([new Uint8Array(bytes)], 'drop.avif'));
          el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer, clientX: point.x, clientY: point.y }));
        },
        { point, bytes: [...avif] },
      );
      const dropped = images.filter({ hasText: 'drop.avif' });
      await expect(dropped.locator('img')).toHaveJSProperty('naturalWidth', 16);
      const bounds = (await dropped.boundingBox())!;
      expect(bounds.x + bounds.width / 2).toBeCloseTo(point.x, 0);
      expect(bounds.y + bounds.height / 2).toBeCloseTo(point.y, 0);
      await page.reload();
      await expect(images).toHaveCount(2);
      for (const image of await images.locator('img').all()) {
        await expect(image).toHaveJSProperty('naturalWidth', 16);
        await expect(image).toHaveAttribute('src', `data:image/avif;base64,${avif.toString('base64')}`);
      }
      await expect(page.getByText('Original attached', { exact: true })).toHaveCount(0);
    };
    if (hosted) await withBox(({ origin, boards }) => check(`${origin}/?board=${boards[0]}`), 'oauth');
    else {
      const { board } = await (await page.request.post('/api/canvas/boards', { data: { name: 'Images' } })).json();
      await page.request.post('/api/canvas/boards/open', { data: { id: board.id } });
      await check('/workbench');
    }
  });

  test(`first spreadsheet appears on an empty ${hosted ? 'Box' : 'standalone'} board`, async ({ page }, info) => {
    const attach = async (origin: string) => {
      const { board } = await page.evaluate(async () =>
        (
          await fetch('/api/canvas/boards', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
            body: JSON.stringify({ name: 'Sales workbook' }),
          })
        ).json(),
      );
      if (!hosted) await page.request.post('/api/canvas/boards/open', { data: { id: board.id } });
      await page.goto(hosted ? `${origin}/?board=${board.id}` : '/workbench');
      await expect(page.getByTestId('empty-state')).toBeVisible();
      const minimap = page.getByTestId('minimap');
      await expect(minimap).toBeHidden();
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: /Drop files here/ }).click();
      const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/canvas/attachments');
      const path = 'tests/fixtures/Skøtt sales.xlsx';
      await (await chooser).setFiles(path);
      expect((await response).status()).toBe(201);
      const card = page.locator('.canvas-node').filter({ hasText: 'Skøtt sales.xlsx' });
      await expect(card).toBeInViewport();
      await expect(card.getByText('Original attached')).toBeVisible();
      await expect(page.getByTestId('empty-state')).toHaveCount(0);
      await expect(minimap.locator('.minimap-node')).toHaveCount(1);
      await expect(minimap).toBeVisible();
      const download = page.waitForEvent('download');
      await card.getByRole('link', { name: /Download original/ }).click();
      const original = await download;
      expect(original.suggestedFilename()).toBe('Skøtt sales.xlsx');
      expect(readFileSync((await original.path())!)).toEqual(readFileSync(path));
      await page.screenshot({ path: info.outputPath('attached.png') });
      await page.reload();
      await expect(card).toBeInViewport();
      if (hosted) {
        await page.route('**/api/canvas/attachments?*', (route) => route.abort('connectionfailed'));
        const retry = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Attach files', exact: true }).click();
        await (await retry).setFiles(path);
        await page.getByRole('button', { name: /^Attachment not confirmed/ }).click();
        await expect(page.getByText(/Skøtt sales.xlsx: Connection failed/)).toBeVisible();
        await expect(page.getByText('Attaching document', { exact: true })).toHaveCount(0);
        await page.screenshot({ path: info.outputPath('unconfirmed.png') });
      }
    };
    if (hosted)
      await withBox(async ({ origin, boards }) => {
        await page.goto(`${origin}/?board=${boards[0]}`);
        await expect(page.getByText('Reading Research', { exact: true })).toBeVisible();
        await attach(origin);
      }, 'oauth');
    else {
      await page.goto('/workbench');
      await attach(new URL(info.project.use.baseURL!).origin);
    }
  });
}

test('standalone boards keep the original of any file that is not UTF-8 text', async ({ page, request }, info) => {
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Concepts' } })).json();
  await request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await page.goto('/workbench');
  const originals = {
    // A zero byte marks the first as binary; the second only fails to decode, near its end.
    'chair.glb': Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 0xff, 0xfe, 0x80]),
    'latin1.txt': Buffer.concat([Buffer.alloc(9000, 'a'), Buffer.from([0xe6, 0xf8, 0xe5])]),
  };
  const source = `// ${'a'.repeat(4092)}æøå\nexport const name = 'Skøtt';\n`;
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Drop files here/ }).click();
  await (await chooser).setFiles([
    ...Object.entries(originals).map(([name, buffer]) => ({ name, mimeType: 'application/octet-stream', buffer })),
    { name: 'names.ts', mimeType: 'text/plain', buffer: Buffer.from(source) },
  ]);
  await expect(page.locator('.canvas-node')).toHaveCount(3);
  for (const [name, bytes] of Object.entries(originals)) {
    const card = page.locator('.canvas-node').filter({ hasText: name });
    const link = card.getByRole('link', { name: /Download original/ });
    const saved = await request.get((await link.getAttribute('href'))!);
    expect((await saved.body()).equals(bytes)).toBe(true);
  }
  const { nodes } = await (await request.get('/api/canvas/state?includeBlobs=true')).json();
  const text = nodes.find((node: { data: { title: string } }) => node.data.title === 'names.ts');
  expect(text.data.fileContent ?? text.data.content).toBe(source);
  await page.screenshot({ path: info.outputPath('originals.png') });
});

test('a real file drag lands on an empty board and is refused on Home', async ({ page, request }, info) => {
  const files = ['one.glb', 'two.md', 'three.svg'].map((name) => info.outputPath(name));
  writeFileSync(files[0]!, Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 0xff]));
  writeFileSync(files[1]!, '# Two');
  writeFileSync(
    files[2]!,
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>',
  );
  // A synthetic drop event would reach a handler that the browser's own drag never hits.
  const cdp = await page.context().newCDPSession(page);
  const drag = async (target: Locator, types: Array<'dragEnter' | 'dragOver' | 'drop'>) => {
    const box = (await target.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const data = { items: [], files, dragOperationsMask: 1 };
    for (const type of types) await cdp.send('Input.dispatchDragEvent', { type, ...point, data });
  };

  await request.post('/api/canvas/boards/open', { data: { id: null } });
  await page.goto('/workbench');
  await drag(page.locator('.home-main'), ['dragEnter', 'dragOver', 'drop']);
  await expect(page.getByText('Open or create a board, then drop them there.')).toBeVisible();
  await page.screenshot({ path: info.outputPath('home-refused.png') });

  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Drops' } })).json();
  await request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await page.goto('/workbench');
  const panel = page.getByRole('button', { name: /Drop files here/ });
  await drag(panel, ['dragEnter', 'dragOver']);
  await expect(page.getByText('Drop files or URLs to add to canvas')).toBeVisible();
  await page.screenshot({ path: info.outputPath('empty-board-drag.png') });
  await drag(panel, ['drop']);
  await expect(page.locator('.canvas-node')).toHaveCount(3);
  await expect(page.getByText('Drop files or URLs to add to canvas')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('empty-board-dropped.png') });
  expect(page.context().pages()).toHaveLength(1);
});

for (const width of [1440, 390]) {
  test(`Attach files accepts images and Markdown with a readable format tooltip at ${width}px`, async ({
    page,
    request,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Attach files' } })).json();
    await request.post('/api/canvas/boards/open', { data: { id: board.id } });
    await page.goto(`/workbench?theme=${width === 390 ? 'light' : 'dark'}`);
    const rail = page.locator('.tool-rail');
    for (const name of ['File (Shift+F)', 'Image (I)', 'HTML surface (H)']) {
      await expect(rail.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    for (const name of ['Markdown note (M)', 'Webpage (W)', 'Group (G)']) {
      await expect(rail.getByRole('button', { name, exact: true })).toBeVisible();
    }
    const attach = rail.getByRole('button', { name: 'Attach files', exact: true });
    await attach.focus();
    const tip = page.getByRole('tooltip', { name: /^Attach files/ });
    await expect(tip).toContainText('Images (PNG, JPEG, SVG…), Markdown and text/code files.');
    await expect(tip).toContainText('PDF, Word, Excel, PowerPoint and OpenDocument use agent import with review.');
    await expect(tip).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`attach-tooltip-${width}.png`) });

    const chooser = page.waitForEvent('filechooser');
    await attach.click();
    await (await chooser).setFiles([
      {
        name: 'diagram.svg',
        mimeType: 'image/svg+xml',
        buffer: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="teal"/></svg>',
        ),
      },
      { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Attached note\n\nATTACH-MARKDOWN-END') },
    ]);
    await expect(page.locator('.canvas-node[data-node-type="image"] img')).toBeVisible();
    await expect(page.locator('.canvas-node[data-node-type="markdown"]')).toContainText('ATTACH-MARKDOWN-END');
    await expect
      .poll(async () => {
        const state = await (await request.get('/api/canvas/state')).json();
        return state.nodes.map((node: { type: string }) => node.type).sort();
      })
      .toEqual(['image', 'markdown']);
    await page.reload();
    await expect(page.locator('.canvas-node[data-node-type="image"] img')).toBeVisible();
    await expect(page.locator('.canvas-node[data-node-type="markdown"]')).toContainText('ATTACH-MARKDOWN-END');
  });
}

test('dropping originals onto an occupied card keeps every card separate', async ({ page, request }, testInfo) => {
  const human = { 'x-pmx-workbench': '1' };
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Attachment placement' } })).json();
  await request.post('/api/canvas/boards/open', { headers: human, data: { id: board.id } });
  const intro = await (
    await request.post('/api/canvas/node', {
      headers: human,
      data: {
        type: 'markdown',
        title: 'Existing introduction',
        content: '# Existing introduction\n\nDrop documents here without covering this note.',
        x: 0,
        y: 0,
        width: 620,
        height: 420,
      },
    })
  ).json();
  await page.goto('/workbench');
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
  const note = page.locator('.canvas-node').filter({ hasText: 'Existing introduction' });
  const bounds = await note.boundingBox();
  await page.locator('.canvas-viewport').evaluate(
    (el, point) => {
      const dataTransfer = new DataTransfer();
      for (const name of ['quarterly.pdf', 'appendix.docx']) {
        dataTransfer.items.add(new File(['attachment byte-retention fixture'], name));
      }
      el.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX: point.x, clientY: point.y }),
      );
    },
    { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 },
  );
  // Offscreen file previews mount only after their cards come into view.
  await expect(page.locator('.canvas-node[data-node-type="file"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
  await expect(page.getByText('Original attached', { exact: true })).toHaveCount(2);
  await expect(note).toBeInViewport();
  const nodes = page.locator('.canvas-node');
  await expect(nodes).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    const a = await nodes.nth(i).boundingBox();
    await expect(nodes.nth(i)).toBeInViewport();
    for (let j = 0; j < i; j++) {
      const b = await nodes.nth(j).boundingBox();
      expect(
        a!.x >= b!.x + b!.width || b!.x >= a!.x + a!.width || a!.y >= b!.y + b!.height || b!.y >= a!.y + a!.height,
      ).toBe(true);
    }
  }
  const state = await (await request.get('/api/canvas/state')).json();
  expect(state.nodes.find((node: { id: string }) => node.id === intro.id).position).toEqual({ x: 0, y: 0 });
  await page.screenshot({ path: testInfo.outputPath('attachment-placement.png') });
});

test('Box attachment names the hosted import tool and shows the exact small file size', async ({
  page,
  request,
}, info) => {
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Box import' } })).json();
  await request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await page.goto('/workbench');
  // The Box serves this same SPA with its edition marked on the document root.
  await page.locator('html').evaluate((root) => root.setAttribute('data-personal-box', ''));
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  await (await chooser).setFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.alloc(34, 'a') });
  await page.getByRole('button', { name: 'Ask agent to import' }).click();
  await expect(page.getByText(/use canvas_list_imports/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download original · 34 B', exact: true })).toBeVisible();
  await page.locator('.attachment-node').screenshot({ path: info.outputPath('box-requested.png') });
});

for (const width of [1440, 600]) {
  test(`document attachment, agent draft and human review at ${width}px`, async ({ page, request }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const html = await (await request.get('/workbench')).text();
    const encoded = html.match(/window\.__PMX_WORKBENCH_TOKEN = ("[^"]+")/)?.[1];
    if (!encoded) throw new Error('Workbench token was not present in served HTML.');
    const human = {
      'x-pmx-workbench': '1',
      'x-pmx-workbench-token': JSON.parse(encoded) as string,
    };
    const { board } = await (
      await request.post('/api/canvas/boards', { data: { name: `Import review ${width}` } })
    ).json();
    await request.post('/api/canvas/boards/open', { headers: human, data: { id: board.id } });
    await page.goto(`/workbench?theme=${width === 600 ? 'light' : 'dark'}`);
    const source = Buffer.from('%PDF-1.4\n% byte-retention fixture, extraction is agent-supplied\n');
    const attach = page.getByRole('button', { name: 'Attach files', exact: true });
    expect((await attach.boundingBox())!.width).toBe(36);
    expect((await attach.locator('svg').boundingBox())!.width).toBe(15);
    const switcher = page.getByRole('button', { name: /^Board:/ });
    expect((await switcher.locator('.board-switcher-caret svg').boundingBox())!.width).toBe(16);
    await page.screenshot({ path: info.outputPath('toolbar-icons.png') });
    await switcher.click();
    await expect(page.getByRole('menu', { name: 'Boards', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('toolbar-board-menu.png') });
    await page.keyboard.press('Escape');
    const chooser = page.waitForEvent('filechooser');
    await attach.click();
    await (await chooser).setFiles({ name: 'quarterly.pdf', mimeType: 'application/pdf', buffer: source });
    await expect(page.getByText('Original attached', { exact: true })).toBeVisible();
    const { imports } = await (await request.get(`/api/canvas/imports?boardId=${board.id}`)).json();
    const job = imports[0];
    const download = await request.get(`/api/canvas/attachments/${job.attachmentId}/bytes`);
    expect(await download.body()).toEqual(source);
    expect(download.headers()['content-disposition']).toContain('attachment');
    expect(download.headers()['x-content-type-options']).toBe('nosniff');
    const rejected = await request.post(`/api/canvas/imports/${job.id}/request`, { data: { consent: true } });
    expect(rejected.status()).toBe(403);
    await expect(page.getByText(/allows it to process this file with its tools and model provider/)).toBeVisible();
    await page.getByRole('button', { name: 'Ask agent to import' }).click();
    await expect(page.getByText('Waiting for agent', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: `Download original · ${source.length} B`, exact: true })).toBeVisible();
    await expect(page.getByText(/pending steering or use canvas_import list/)).toBeVisible();
    await page.locator('.attachment-node').screenshot({ path: info.outputPath('local-requested.png') });
    const submitted = await request.post(`/api/canvas/imports/${job.id}/submit`, {
      data: {
        agentDescription: 'E2E agent protocol fixture (not a PDF converter)',
        sections: [
          {
            title: 'Quarterly finding',
            markdown: '# Quarterly finding\n\nQ2 revenue was **47**, compared with Q1 at **12**.',
            reference: 'page 1',
          },
          {
            title: 'Supporting detail',
            markdown: Array.from({ length: 30 }, (_, i) => `- Detail ${i + 1}`).join('\n'),
            reference: 'page 2',
          },
        ],
        warnings: ['Chart artwork was not extracted.'],
      },
    });
    expect(submitted.ok()).toBe(true);
    await page.getByRole('button', { name: /Review Markdown/ }).click();
    const review = page.getByRole('dialog', { name: 'Review imported Markdown' });
    await expect(review).toContainText('Chart artwork was not extracted.');
    await expect(review).toContainText('47');
    await expect(review.getByRole('button', { name: 'Add to board' })).toBeInViewport();
    const scroller = page.locator('.expanded-body .attachment-node');
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(review.getByRole('button', { name: 'Add to board' })).toBeInViewport();
    const content = await review.locator('pre').last().boundingBox();
    const actions = await review.locator('.attachment-review-actions').boundingBox();
    expect(actions!.y - (content!.y + content!.height)).toBeGreaterThanOrEqual(20);
    await review.getByRole('button', { name: 'Add to board' }).click();
    await expect(page.getByText('Markdown added', { exact: true })).toBeVisible();
    const state = await (await request.get('/api/canvas/state')).json();
    const derived = state.nodes.find((node: { type: string }) => node.type === 'markdown');
    expect(derived.data.source.attachmentId).toBe(job.attachmentId);
    expect(derived.data.content).toContain('47');
    const group = state.nodes.find((node: { type: string }) => node.type === 'group');
    expect(group.data.title).toBe('quarterly.pdf');
    expect(group.data.children).toHaveLength(2);
    await page.reload();
    await expect(page.locator('.group-name').filter({ hasText: 'quarterly.pdf' })).toHaveCount(1);
    await expect(page.getByText('Markdown added', { exact: true })).toBeVisible();
    const search = await (await request.get('/api/canvas/search?q=Quarterly&scope=library')).json();
    expect(JSON.stringify(search)).toContain(derived.id);
    // At 980 px and below the top bar folds Export into its ⋯ More menu.
    if (width > 980) await page.getByRole('button', { name: 'Export', exact: true }).click();
    else {
      await page.getByRole('button', { name: 'More: export, present, zoom, fit' }).click();
      await page.getByRole('menuitem', { name: 'Export board' }).click();
    }
    const dialog = page.getByRole('dialog', { name: 'Export board', exact: true });
    await expect(dialog).toContainText('Original attachments are excluded');
    await expect(dialog.getByRole('checkbox', { name: /Include imported document text/ })).not.toBeChecked();
    await dialog.getByRole('checkbox', { name: /Include imported document text/ }).check();
    await expect(dialog.getByRole('checkbox', { name: /Include imported document text/ })).toBeChecked();
  });
}
