import { expect, test } from '@playwright/test';

test.use({ deviceScaleFactor: 2 });

let ownedBoardId: string | null = null;
test.beforeEach(async ({ request }) => {
  // Viewer drafts belong to this test, not leftover export/restore fixtures.
  const created = await request.post('/api/canvas/boards', { data: { name: 'JSON form test' } });
  expect(created.ok()).toBe(true);
  ownedBoardId = (await created.json()).board.id;
  expect((await request.post('/api/canvas/boards/open', { data: { id: ownedBoardId } })).ok()).toBe(true);
});
test.afterEach(async ({ request }) => {
  if (ownedBoardId) await request.delete(`/api/canvas/boards/${ownedBoardId}`);
  ownedBoardId = null;
});

test('linked polls share one ballot across sandboxed viewers and reload', async ({ page, request }) => {
  const poll = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'html',
        title: 'Vote',
        x: 50,
        y: 680,
        html: '<script type="application/pmx+json">{"version":1,"key":"site","scope":"poll","prompt":"Site?","options":["Hill","Lake"]}</script>',
      },
    })
  ).json();
  const viewers = [
    ['json-render', { spec: { root: 'name', elements: { name: { type: 'Input', props: { label: 'Draft' } } } } }],
    ['node', { type: 'mcp-app', data: { mode: 'ext-app', html: '<p>Site preview</p>', sessionStatus: 'ready' } }],
    ['node', { type: 'html', html: '<p>Site details</p>' }],
    [
      'graph',
      {
        graphType: 'bar',
        data: [
          { site: 'Hill', cost: 3 },
          { site: 'Lake', cost: 5 },
        ],
        xKey: 'site',
        yKey: 'cost',
        height: 160,
      },
    ],
  ] as const;
  let panelLink = '';
  for (const [index, [route, data]] of viewers.entries()) {
    const result = await request.post(`/api/canvas/${route}`, {
      data: {
        ...data,
        x: 50 + index * 420,
        y: 60,
        width: 390,
        nodeHeight: 560,
        strictSize: true,
        ...(route === 'node' ? { height: 560 } : {}),
      },
    });
    expect(result.ok(), await result.text()).toBe(true);
    const { id } = await result.json();
    const link = await request.post('/api/canvas/edge', {
      data: { from: id, to: poll.id, type: 'references', label: 'embed-poll' },
    });
    expect(link.ok(), await link.text()).toBe(true);
    if (route === 'json-render') panelLink = (await link.json()).id;
  }
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 0.72 } });
  await page.goto('/workbench');
  const apps = page.locator('[data-card-app]');
  const draft = page.frameLocator('[data-node-type="json-render"] iframe:not([inert])').getByLabel('Draft');
  await draft.fill('Keep me');
  await expect(apps.getByRole('button', { name: 'Lake · 0' })).toHaveCount(5);
  // Switch cards before the next background read. Each write must use the last acknowledgement.
  await page.route('**/api/canvas/card-app', (route) => {
    if (route.request().postDataJSON().command.change) return route.continue();
    return new Promise<void>((resolve) => setTimeout(resolve, 4000)).then(() => route.continue());
  });
  for (const [index, type] of ['json-render', 'mcp-app', 'html', 'graph'].entries()) {
    const host = page.locator(`[data-node-type="${type}"]`).filter({ has: page.locator('.linked-poll') });
    const frame = host.locator('iframe:not([inert])');
    await expect(frame).toBeVisible();
    expect(await frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    const choice = index % 2 ? 'Hill' : 'Lake';
    await host.getByRole('button', { name: new RegExp(choice) }).click();
    await expect(host.getByRole('button', { name: `✓ ${choice} · 1` })).toBeVisible({ timeout: 2500 });
  }
  await expect(apps.getByRole('button', { name: '✓ Hill · 1' })).toHaveCount(5);
  await page.unroute('**/api/canvas/card-app');
  await expect(draft).toHaveValue('Keep me');
  const panel = page.locator('[data-node-type="json-render"] [data-card-app]');
  for (const label of ['related', 'embed-poll']) {
    const update = await request.patch(`/api/canvas/edge/${panelLink}`, { data: { label } });
    expect(update.ok(), await update.text()).toBe(true);
    await expect(panel).toHaveCount(label === 'related' ? 0 : 1);
    await expect(draft).toHaveValue('Keep me');
  }
  await page.reload();
  await expect(apps.getByRole('button', { name: '✓ Hill · 1' })).toHaveCount(5);
  await expect(apps.getByRole('button', { name: 'Lake · 0' })).toHaveCount(5);
});

for (const theme of ['harbor', 'daylight']) {
  for (const mode of ['src', 'srcdoc']) {
    test(`embedded JSON controls load bundled Plex (${theme}, ${mode})`, async ({ page, request }, info) => {
      const response = await request.post('/api/canvas/json-render', {
        data: {
          title: `Plex form ${theme}`,
          x: 80,
          y: 80,
          width: 520,
          height: 380,
          spec: {
            root: 'root',
            elements: {
              root: { type: 'Stack', props: {}, children: ['name', 'notes', 'button'] },
              name: { type: 'Input', props: { label: 'Name', value: 'Plex form sentinel' } },
              notes: { type: 'Textarea', props: { label: 'Notes', value: 'Readable embedded controls' } },
              button: { type: 'Button', props: { label: 'Continue', variant: 'primary' } },
            },
          },
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      const { id } = await response.json();
      try {
        await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
        await page.goto(`/workbench?theme=${theme}&iframe-mode=${mode}`);
        const node = page.locator(`.canvas-node[data-node-id="${id}"]`);
        const frame = node.frameLocator('iframe');
        await expect(frame.getByLabel('Name', { exact: true })).toHaveValue('Plex form sentinel');
        const report = await frame.locator('body').evaluate(async () => {
          await document.fonts.ready;
          return {
            families: [...document.querySelectorAll('input, textarea, label, button')].map(
              (element) => getComputedStyle(element).fontFamily,
            ),
            loaded: [...document.fonts]
              .filter((face) => face.status === 'loaded' && face.family.includes('IBM Plex Sans'))
              .map((face) => face.weight),
          };
        });
        expect(report.families).toHaveLength(5);
        for (const family of report.families) expect(family).toMatch(/^"?IBM Plex Sans"?,/);
        expect(report.loaded).toEqual(expect.arrayContaining(['400', '500']));
        await node.screenshot({ path: info.outputPath(`${theme}-${mode}-plex.png`) });
      } finally {
        await request.delete(`/api/canvas/node/${id}`);
      }
    });
  }
}

test('pinned JSON context follows visible saved rows while the viewer edits a draft', async ({
  page,
  request,
}, info) => {
  const created = await request.post('/api/canvas/json-render', {
    data: {
      title: 'Release owners',
      x: 80,
      y: 80,
      width: 480,
      height: 350,
      spec: {
        root: 'list',
        state: {
          rows: [
            { team: 'Design', owner: 'Ada', active: true },
            { team: 'Hidden team', owner: 'Hidden owner', active: false },
            { team: 'Platform', owner: 'Lin', active: true },
          ],
          privateNote: 'Hidden note',
          showNotes: false,
        },
        elements: {
          list: {
            type: 'Stack',
            props: {},
            repeat: { statePath: '/rows', key: 'team' },
            visible: { $item: 'active' },
            children: ['owner', 'note'],
          },
          owner: {
            type: 'Input',
            props: { label: { $concat: [{ $item: 'team' }, ' owner'] }, value: { $bindItem: 'owner' } },
          },
          note: { type: 'Text', props: { text: { $state: '/privateNote' } }, visible: { $state: '/showNotes' } },
        },
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = await created.json();
  const pinned = await request.post('/api/canvas/context-pins', { data: { nodeIds: [id] } });
  expect(pinned.ok()).toBe(true);
  await page.goto('/workbench');
  const card = page.locator(`.canvas-node[data-node-id="${id}"]`);
  const frame = card.frameLocator('iframe');
  const inputs = frame.getByRole('textbox');
  await expect(inputs).toHaveCount(2);
  await expect(frame.locator('label')).toHaveText(['Design owner', 'Platform owner']);
  await expect(frame.locator('body')).not.toContainText('Hidden');
  await expect(inputs.first()).toHaveValue('Ada');
  await expect(inputs.last()).toHaveValue('Lin');
  const saved = await frame
    .locator('label, input')
    .evaluateAll((fields) =>
      fields.map((field) => (field instanceof HTMLInputElement ? field.value : field.textContent)),
    );
  const summary = async () => (await (await request.get('/api/canvas/pinned-context')).json()).nodes[0].content;
  const expected = ['Saved surface content:', ...saved].join('\n');
  expect(await summary()).toBe(expected);
  await card.screenshot({ path: info.outputPath('saved.png') });
  await inputs.last().fill('Unsaved draft');
  await expect(inputs.last()).toHaveValue('Unsaved draft');
  await expect(inputs.first()).toHaveValue('Ada');
  expect(await summary()).toBe(expected);
  await card.screenshot({ path: info.outputPath('draft.png') });
});

test('literal form values render bound; unbindable values warn', async ({ page, request }) => {
  const spec = {
    root: 'root',
    state: { postcode: 'nw1 6xe', notes: 'Delivery note', city: 'London' },
    elements: {
      root: { type: 'Stack', props: {}, children: ['literal', 'readOnly', 'input', 'textarea', 'select', 'echo'] },
      literal: { type: 'Input', props: { label: 'Literal postcode', value: 'nw1 6xe' } },
      readOnly: { type: 'Input', props: { label: 'Read-only postcode', value: { $state: '/postcode' } } },
      input: { type: 'Input', props: { label: 'Postcode', value: { $bindState: '/postcode' } } },
      textarea: { type: 'Textarea', props: { label: 'Notes', value: { $bindState: '/notes' } } },
      select: {
        type: 'Select',
        props: { label: 'City', options: ['Paris', 'London'], value: { $bindState: '/city' } },
      },
      echo: { type: 'Text', props: { text: { $state: '/postcode' } } },
    },
  };
  const validated = await request.post('/api/canvas/schema/validate', { data: { type: 'json-render', spec } });
  expect(validated.ok()).toBe(true);
  const validation = await validated.json();
  expect(validation.warnings).toHaveLength(1);
  expect(validation.warnings[0]).toContain('elements.readOnly.props.value');
  const created = await request.post('/api/canvas/json-render', {
    data: { title: 'Form binding regression', spec },
  });
  expect(created.ok()).toBe(true);
  const body = await created.json();
  expect(body.warnings).toEqual(validation.warnings);
  try {
    await page.goto(body.url);
    await expect(page.getByLabel('Literal postcode', { exact: true })).toHaveValue('nw1 6xe');
    await page.getByLabel('Literal postcode', { exact: true }).fill('E1 6AN');
    await expect(page.getByLabel('Literal postcode', { exact: true })).toHaveValue('E1 6AN');
    await expect(page.getByLabel('Read-only postcode', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Postcode', { exact: true })).toHaveValue('nw1 6xe');
    await expect(page.getByLabel('Notes')).toHaveValue('Delivery note');
    await expect(page.getByRole('combobox')).toHaveText('London');
    await page.getByLabel('Postcode', { exact: true }).fill('SW1A 1AA');
    await expect(page.getByText('SW1A 1AA', { exact: true })).toBeVisible();
    await page.getByLabel('Notes').fill('Updated note');
    await expect(page.getByLabel('Notes')).toHaveValue('Updated note');
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Paris' }).click();
    await expect(page.getByRole('combobox')).toHaveText('Paris');
  } finally {
    await request.delete(`/api/canvas/node/${body.id}`);
  }
});

for (const mode of ['src', 'srcdoc']) {
  test(`generic query-themed viewers follow scheme changes (${mode})`, async ({ page, request }, info) => {
    await page.route('**/query-viewer?*', async (route) => {
      const theme = new URL(route.request().url()).searchParams.get('theme');
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body style="background:${theme === 'light' ? '#fff' : '#111'};color:${theme === 'light' ? '#111' : '#fff'}"><h1>Viewer scheme: ${theme}</h1></body></html>`,
      });
    });
    const response = await request.post('/api/canvas/node', {
      data: {
        type: 'mcp-app',
        title: 'Query-themed viewer',
        data: { url: '/query-viewer', ...(mode === 'srcdoc' ? { viewerType: 'web-artifact' } : {}) },
        x: 100,
        y: 100,
        width: 600,
        height: 300,
        strictSize: true,
      },
    });
    expect(response.ok()).toBe(true);
    const { id } = await response.json();
    expect((await request.post('/api/canvas/theme', { data: { theme: 'harbor' } })).ok()).toBe(true);
    await page.goto(`/workbench?iframe-mode=${mode}`);
    const node = page.locator(`.canvas-node[data-node-id="${id}"]`);
    const viewer = node.frameLocator('iframe:not([inert])');
    await expect(viewer.getByRole('heading')).toHaveText('Viewer scheme: dark');
    expect((await request.post('/api/canvas/theme', { data: { theme: 'sepia' } })).ok()).toBe(true);
    await expect(viewer.getByRole('heading')).toHaveText('Viewer scheme: light');
    await page.screenshot({ path: info.outputPath(`generic-${mode}-light.png`) });
    expect((await request.post('/api/canvas/theme', { data: { theme: 'ember' } })).ok()).toBe(true);
    await expect(viewer.getByRole('heading')).toHaveText('Viewer scheme: dark');
    await page.screenshot({ path: info.outputPath(`generic-${mode}-dark.png`) });
  });

  test(`focus mode preserves JSON drafts and lists in both directions (${mode})`, async ({ page, request }, info) => {
    const spec = {
      root: 'root',
      state: { draft: 'Initial', tasks: [{ title: 'Initial item' }] },
      elements: {
        root: {
          type: 'Card',
          props: { title: 'Focus-state regression' },
          children: ['input', 'echo', 'more', 'fewer', 'list'],
        },
        input: { type: 'Input', props: { label: 'Draft', value: { $bindState: '/draft' } } },
        echo: { type: 'Text', props: { text: { $state: '/draft' } } },
        more: {
          type: 'Button',
          props: { label: 'Load list', variant: 'primary' },
          on: {
            press: {
              action: 'setState',
              params: {
                statePath: '/tasks',
                value: Array.from({ length: 16 }, (_, i) => ({ title: `Loaded item ${i + 1}` })),
              },
            },
          },
        },
        fewer: {
          type: 'Button',
          props: { label: 'Replace list', variant: 'secondary' },
          on: {
            press: {
              action: 'setState',
              params: {
                statePath: '/tasks',
                value: [{ title: 'Expanded item A' }, { title: 'Expanded item B' }, { title: 'Expanded item C' }],
              },
            },
          },
        },
        list: { type: 'Stack', props: {}, repeat: { statePath: '/tasks' }, children: ['row'] },
        row: { type: 'Text', props: { text: { $item: 'title' } } },
      },
    };
    const response = await request.post('/api/canvas/json-render', {
      data: { title: 'Focus-state regression', x: 100, y: 80, width: 560, height: 340, spec },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const { id } = await response.json();
    const readNode = async () => (await request.get(`/api/canvas/node/${id}`)).json();
    try {
      // Runtime-state continuity must not depend on AX capability being enabled.
      if (mode === 'srcdoc') {
        expect(
          (
            await request.patch(`/api/canvas/node/${id}`, { data: { data: { axCapabilities: { enabled: false } } } })
          ).ok(),
        ).toBe(true);
        expect((await readNode()).data.axCapabilities.enabled).toBe(false);
      }
      await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
      await page.goto(`/workbench?iframe-mode=${mode}`);
      const node = page.locator(`.canvas-node[data-node-id="${id}"]`);
      const inline = node.frameLocator('iframe:not([inert])');
      await expect(inline.getByLabel('Draft', { exact: true })).toHaveValue('Initial');
      // Test runtime continuity independently of Chromium's early iframe
      // pointer hit-test race (the HTML bridge regressions use the same path).
      await inline.getByRole('button', { name: 'Load list', exact: true }).press('Enter');
      await expect(inline.getByText(/^Loaded item \d+$/)).toHaveCount(16);
      await expect.poll(async () => (await readNode()).size.height).toBeGreaterThan(340);
      await inline.getByLabel('Draft', { exact: true }).fill('DRAFT-MUST-SURVIVE');
      await request.post('/api/canvas/theme', { data: { theme: 'sepia' } });
      await expect(inline.locator('html')).toHaveAttribute('data-theme', 'sepia');
      const rootTitle = inline.getByText('Focus-state regression', { exact: true });
      await expect(rootTitle).toBeHidden();
      await request.patch(`/api/canvas/node/${id}`, { data: { title: 'Renamed canvas card' } });
      await expect(rootTitle).toBeVisible();
      await request.patch(`/api/canvas/node/${id}`, { data: { title: 'Focus-state regression' } });
      await expect(rootTitle).toBeHidden();
      await expect(inline.getByLabel('Draft', { exact: true })).toHaveValue('DRAFT-MUST-SURVIVE');
      await expect(inline.getByText(/^Loaded item \d+$/)).toHaveCount(16);
      await node.getByLabel('Expand (focus mode)').click();
      const overlay = page.locator('.expanded-overlay-panel');
      const expanded = overlay.frameLocator('iframe');
      await expect(expanded.getByLabel('Draft', { exact: true })).toHaveValue('DRAFT-MUST-SURVIVE');
      await expect(expanded.getByText('DRAFT-MUST-SURVIVE', { exact: true })).toBeVisible();
      await expect(expanded.getByText(/^Loaded item \d+$/)).toHaveCount(16);
      await page.screenshot({ path: info.outputPath('focus-runtime-expanded.png') });
      await expanded.getByRole('button', { name: 'Replace list' }).press('Enter');
      await expect(expanded.getByText(/^Expanded item [ABC]$/)).toHaveCount(3);
      await expanded.getByLabel('Draft', { exact: true }).fill('EXPANDED-MUST-SURVIVE');
      await overlay.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(inline.getByLabel('Draft', { exact: true })).toHaveValue('EXPANDED-MUST-SURVIVE');
      await expect(inline.getByText('EXPANDED-MUST-SURVIVE', { exact: true })).toBeVisible();
      await expect(inline.getByText(/^Expanded item [ABC]$/)).toHaveCount(3);
      await expect(inline.getByText(/^Loaded item \d+$/)).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('focus-runtime-inline.png') });
      // Focus state is ephemeral, not a silent server write. Authored spec updates
      // still replace it; a stale runtime snapshot must not mask a new revision.
      expect((await readNode()).data.spec.state).toEqual(spec.state);
      const updatedSpec = { ...spec, state: { draft: 'Authored replacement', tasks: [{ title: 'Replacement item' }] } };
      expect((await request.patch(`/api/canvas/node/${id}`, { data: { spec: updatedSpec } })).ok()).toBe(true);
      await expect(inline.getByLabel('Draft', { exact: true })).toHaveValue('Authored replacement');
      await expect(inline.getByText('Replacement item', { exact: true })).toBeVisible();
      await node.getByLabel('Expand (focus mode)').click();
      await expect(expanded.getByLabel('Draft', { exact: true })).toHaveValue('Authored replacement');
    } finally {
      await request.delete(`/api/canvas/node/${id}`);
    }
  });
}
