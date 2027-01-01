import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  setWorkspaceFeatures,
  renderedCamera,
} from './workspace-fixture.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';
import { RELATION_PRESETS } from '../../src/shared/relations.js';
import { assertCursorLabelsClear, checkCursorLabels, checkCursorZoom, cursorCards } from './cursor-labels';
import { checkRapidDeletes } from './rapid-deletes';
import { checkHandwriting } from './drawing-motion';
import { withBox } from './with-box';

const playwrightPort = Number(process.env.PMX_PLAYWRIGHT_PORT ?? '4517');

function toolbarTooltip(button: Locator): Locator {
  return button.locator('xpath=following-sibling::*[contains(@class,"toolbar-tooltip")]');
}

async function tooltipOpacity(button: Locator): Promise<number> {
  const tooltip = toolbarTooltip(button);
  return await tooltip.evaluate((element) => Number.parseFloat(getComputedStyle(element).opacity));
}

async function clearSnapshots(request: APIRequestContext): Promise<void> {
  const response = await request.get('/api/canvas/snapshots?all=true');
  const snapshots = (await response.json()) as Array<{ id: string }>;
  for (const snapshot of snapshots) {
    await request.delete(`/api/canvas/snapshots/${snapshot.id}`);
  }
}

/** Pick a theme through the real toolbar control (the 0.4.x theme picker menu). */
/** Theme, snapshots, minimap and shortcuts live in the rail's Settings menu (Chrome.dc.html §7). */
async function openSettingsItem(page: Page, name: string | RegExp): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menu', { name: 'Settings' }).locator('[role^=menuitem]').filter({ hasText: name }).click();
}

async function selectTheme(page: Page, themeLabel: string): Promise<void> {
  await openSettingsItem(page, 'Theme');
  await page.locator('.toolbar-menu').getByRole('menuitemradio', { name: themeLabel }).click();
}

async function resizeToolbar(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  // Let ResizeObserver fold or unfold the toolbar before a click can bind to the old control.
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/** Navigate the real camera, never rely on native scrolling under its transform. */
async function fitCanvas(page: Page): Promise<void> {
  const fit = page.getByRole('button', { name: 'Fit canvas', exact: true });
  const more = page.getByRole('button', { name: 'More: export, present, zoom, fit', exact: true });
  // ResizeObserver can swap the two controls between a visibility check and a click.
  await fit.or(more).click();
  if (await more.isVisible()) await page.getByRole('menuitem', { name: 'Fit all', exact: true }).click();
}

/** Pick an annotation tool directly through the rail. */
async function pickAnnotateTool(page: Page, itemLabel: string | RegExp): Promise<void> {
  await page.locator('.tool-rail').getByRole('button', { name: itemLabel, exact: true }).click();
}

async function clearCanvas(request: APIRequestContext): Promise<void> {
  // Reset as the workbench: a scope fence left by a prior test refuses agent
  // board-wide writes, and an attached session left behind (presence is
  // in-memory, TTL-swept) would make the next test's board not quiet.
  const presence = (await (await request.get('/api/canvas/ax/presence')).json()) as {
    presences: Array<{ source: string; agentId: string | null; attached: boolean }>;
  };
  for (const entry of presence.presences.filter((p) => p.attached)) {
    await request.post('/api/canvas/ax/presence', {
      data: { source: entry.source, agentId: entry.agentId, attached: false },
      headers: { 'x-pmx-workbench': '1' },
    });
  }
  // Every workbench tab is a server-side human presence with a 30 s TTL, and the
  // client's goodbye is a `pagehide` beacon that `context.close()` never fires —
  // so a closed tab keeps painting its `.human-cursor` on the next test's board.
  // Nothing but `stopCanvasServer` resets the registry; drop them explicitly.
  const humans = (await (await request.get('/api/canvas/human-presence')).json()) as {
    humans: Array<{ clientId: string }>;
  };
  for (const human of humans.humans) {
    await request.post('/api/canvas/human-presence', {
      data: { clientId: human.clientId, left: true },
      headers: { 'x-pmx-workbench': '1' },
    });
  }
  await request.post('/api/canvas/ax/policy', { data: { scope: null }, headers: { 'x-pmx-workbench': '1' } });
  await request.post('/api/canvas/clear', { headers: { 'x-pmx-workbench': '1' } });
  await request.post('/api/canvas/context-pins', { data: { nodeIds: [] }, headers: { 'x-pmx-workbench': '1' } });
  await request.post('/api/canvas/theme', { data: { theme: 'harbor' }, headers: { 'x-pmx-workbench': '1' } });
}

async function currentCanvasState(request: APIRequestContext): Promise<{
  nodes: Array<{
    id: string;
    type: string;
    data: Record<string, unknown>;
    position: { x: number; y: number };
    size: { width: number; height: number };
  }>;
  edges: Array<{ id: string; from: string; to: string; type: string }>;
}> {
  const response = await request.get('/api/canvas/state');
  return (await response.json()) as {
    nodes: Array<{
      id: string;
      type: string;
      data: Record<string, unknown>;
      position: { x: number; y: number };
      size: { width: number; height: number };
    }>;
    edges: Array<{ id: string; from: string; to: string; type: string }>;
  };
}

async function dragNodeTitlebar(page: Page, node: Locator, deltaX: number, deltaY: number): Promise<void> {
  const titlebar = node.locator('.node-titlebar');
  const box = await titlebar.boundingBox();
  if (!box) throw new Error('Node titlebar is not visible for dragging.');
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 8 });
  await page.mouse.up();
}

/**
 * Hand-made contexts (the two-tab tests) are NOT in Playwright's own cleanup
 * map: an explicit `close()` at the end of the test is unreachable once an
 * assertion above it fails, and the orphan keeps heartbeating its presence and
 * SSE into every later test. Track them and close them in afterEach instead.
 */
const strayContexts: BrowserContext[] = [];
async function trackedContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  strayContexts.push(context);
  return context;
}

test.beforeEach(async ({ request }) => {
  await clearCanvas(request);
  await clearSnapshots(request);
});

test.afterEach(async () => {
  for (const context of strayContexts.splice(0)) await context.close();
});

test('renders every canvas node type in the browser', async ({ page, request }) => {
  const mcpFrameResponse = await request.post('/api/canvas/frame-documents', {
    data: {
      html: '<!doctype html><main><h1>MCP App Renderer</h1><p>Iframe-backed app node.</p></main>',
      sandbox: 'allow-scripts',
    },
  });
  const mcpFrame = (await mcpFrameResponse.json()) as { url: string };

  const webpageFrameResponse = await request.post('/api/canvas/frame-documents', {
    data: {
      html: [
        '<!doctype html>',
        '<html><head><title>Webpage Renderer Fixture</title>',
        '<meta name="description" content="Local webpage renderer description.">',
        '</head><body><main>Webpage renderer body.</main></body></html>',
      ].join(''),
      sandbox: 'allow-scripts',
    },
  });
  const webpageFrame = (await webpageFrameResponse.json()) as { url: string };
  const webpageUrl = `http://127.0.0.1:${playwrightPort}${webpageFrame.url}`;
  const imageSvg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90">',
    '<rect width="160" height="90" fill="#1d4ed8"/>',
    '<text x="16" y="50" fill="white" font-size="16">IMG node</text>',
    '</svg>',
  ].join('');

  await request.post('/api/canvas/batch', {
    data: {
      operations: [
        {
          op: 'node.add',
          args: {
            type: 'markdown',
            title: 'All Types Markdown',
            content: 'Markdown renderer body',
            x: 0,
            y: 0,
            width: 360,
            height: 220,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'status',
            title: 'All Types Status',
            data: {
              phase: 'testing',
              detail: 'status renderer detail',
              message: 'status renderer message',
            },
            x: 430,
            y: 0,
            width: 360,
            height: 220,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'context',
            title: 'All Types Context',
            data: {
              currentTokens: 420,
              tokenLimit: 1000,
              utilization: 0.42,
              messagesLength: 7,
              cards: [
                {
                  title: 'Context renderer card',
                  summary: 'Context renderer summary',
                  pathDisplay: 'tests/context.md',
                  sourceKind: 'workspace',
                },
              ],
            },
            x: 860,
            y: 0,
            width: 360,
            height: 260,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'ledger',
            title: 'All Types Ledger',
            data: { passedChecks: 15, failedChecks: 0 },
            x: 1290,
            y: 0,
            width: 360,
            height: 220,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'trace',
            title: 'All Types Trace',
            data: {
              toolName: 'canvas_render_all_types',
              category: 'mcp',
              status: 'success',
              duration: '12ms',
              resultSummary: 'trace renderer result\nA second event beyond the first thirty characters',
            },
            x: 0,
            y: 330,
            width: 360,
            height: 140,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'file',
            title: 'all-types-fixture.ts',
            content: 'export const fileRenderer = "file renderer body";',
            x: 430,
            y: 330,
            width: 420,
            height: 260,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'image',
            title: 'All Types Image',
            content: `data:image/svg+xml,${encodeURIComponent(imageSvg)}`,
            data: {
              alt: 'All node types image',
              caption: 'Image renderer caption',
            },
            x: 860,
            y: 330,
            width: 360,
            height: 260,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'html',
            title: 'All Types HTML',
            html: '<main><h1>HTML Renderer</h1><p>HTML renderer body.</p></main>',
            x: 1290,
            y: 330,
            width: 420,
            height: 300,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'prompt',
            title: 'All Types Prompt',
            data: {
              text: 'Prompt renderer question',
              turns: [{ role: 'user', text: 'Prompt renderer question', status: 'pending' }],
              threadStatus: 'pending',
              status: 'pending',
            },
            x: 0,
            y: 680,
            width: 420,
            height: 260,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'response',
            title: 'All Types Response',
            data: {
              content: 'Response renderer answer',
            },
            x: 430,
            y: 680,
            width: 420,
            height: 260,
          },
        },
        {
          op: 'node.add',
          args: {
            type: 'mcp-app',
            title: 'All Types MCP App',
            data: {
              url: mcpFrame.url,
              title: 'All Types MCP App',
              sourceServer: 'all-types-fixture',
              trustedDomain: true,
            },
            x: 860,
            y: 680,
            width: 420,
            height: 300,
          },
        },
      ],
    },
  });

  await request.post('/api/canvas/node', {
    data: {
      type: 'webpage',
      title: 'All Types Webpage',
      url: webpageUrl,
      x: 1290,
      y: 680,
      width: 420,
      height: 300,
    },
  });

  await request.post('/api/canvas/json-render', {
    data: {
      title: 'All Types JSON Render',
      spec: {
        root: 'card',
        elements: {
          card: {
            type: 'Card',
            props: { title: 'JSON Renderer Card', description: 'JSON renderer description' },
            children: ['body'],
          },
          body: {
            type: 'Text',
            props: { text: 'JSON renderer body' },
            children: [],
          },
        },
      },
      x: 0,
      y: 1030,
      width: 420,
      height: 300,
    },
  });

  await request.post('/api/canvas/graph', {
    data: {
      title: 'All Types Graph',
      graphType: 'bar',
      data: [
        { label: 'One', value: 12 },
        { label: 'Two', value: 18 },
      ],
      xKey: 'label',
      yKey: 'value',
      x: 430,
      y: 1030,
      width: 420,
      nodeHeight: 300,
      height: 220,
    },
  });

  await request.post('/api/canvas/group', {
    data: {
      title: 'All Types Group',
      x: 860,
      y: 1030,
      width: 420,
      height: 260,
    },
  });

  await request.post('/api/canvas/viewport', {
    data: { x: 80, y: 100, scale: 0.5, recordHistory: false },
  });

  await page.goto('/workbench');

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.map((node) => node.type).sort();
    })
    .toEqual([
      'context',
      'file',
      'graph',
      'group',
      'html',
      'image',
      'json-render',
      'ledger',
      'markdown',
      'mcp-app',
      'prompt',
      'response',
      'status',
      'trace',
      'webpage',
    ]);

  const node = (title: string) => page.locator('.canvas-node').filter({ hasText: title });

  await expect(node('All Types Markdown')).toContainText('Markdown renderer body');
  await expect(node('All Types Status')).toContainText('Testing');
  await expect(node('All Types Status')).toContainText('status renderer message');
  // Docking is explicit (0.4.6 orb feedback #1): a created context node renders
  // ON THE CANVAS, not as an invisible HUD pill. This is the regression guard —
  // the old auto-dock made agent-created context nodes exist in the API, pass
  // validation, and never appear, with edges to them trailing into empty space.
  await expect(node('All Types Context')).toBeVisible();
  await expect(node('All Types Context')).toContainText('Context renderer card');
  await expect(node('All Types Ledger')).toContainText('Passed Checks');
  await expect(node('All Types Trace')).toContainText('canvas_render_all_types');
  await expect(node('All Types Trace')).toContainText('A second event beyond the first thirty characters');
  await expect(node('all-types-fixture.ts')).toContainText('file renderer body');
  await expect(node('All Types Image').locator('.image-node img')).toBeVisible();
  await expect(node('All Types Image')).toContainText('Image renderer caption');
  await expect(node('All Types Webpage')).toContainText('Webpage Renderer Fixture');
  await expect(node('All Types Webpage')).toContainText('Local webpage renderer description.');
  const webpageId = await node('All Types Webpage').getAttribute('data-node-id');
  const revisedUrl = `${webpageUrl}?revised=1`;
  expect((await request.patch(`/api/canvas/node/${webpageId}`, { data: { url: revisedUrl } })).ok()).toBe(true);
  await expect(node('All Types Webpage').locator(`a[href="${revisedUrl}"]`).first()).toBeVisible();
  await expect(node('All Types Webpage')).not.toContainText('Local webpage renderer description.');
  await expect(node('All Types Prompt')).toContainText('Prompt renderer question');
  await expect(node('All Types Response')).toContainText('Response renderer answer');
  await expect(node('All Types Response').getByText('Complete', { exact: true })).toBeVisible();
  await expect(node('All Types Group')).toContainText('Drop cards here');

  await expect(
    node('All Types HTML').frameLocator('iframe').getByRole('heading', { name: 'HTML Renderer' }),
  ).toBeVisible();
  await expect(
    node('All Types MCP App').frameLocator('iframe').getByRole('heading', { name: 'MCP App Renderer' }),
  ).toBeVisible();
  await expect(
    node('All Types JSON Render').frameLocator('iframe').getByText('JSON Renderer Card', { exact: true }),
  ).toBeVisible();
  await expect(node('All Types Graph').frameLocator('iframe').locator('.recharts-responsive-container')).toBeVisible();
});

test('double-clicking the canvas background opens creation actions without creating a node', async ({
  page,
  request,
}) => {
  await page.goto('/workbench');

  await expect(page.locator('.empty-state')).toBeVisible();

  await page.mouse.dblclick(1180, 360);

  await expect(page.locator('.context-menu-item').filter({ hasText: 'New note' })).toBeVisible();
  await expect(page.locator('.empty-state')).toBeVisible();

  const state = await currentCanvasState(request);
  expect(state.nodes).toHaveLength(0);
});

test('wheel zoom survives rerenders and persists the rendered camera across reload', async ({
  page,
  request,
}, info) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Wheel checkpoint',
      content: 'Keep this view',
      x: 200,
      y: 120,
      width: 420,
      height: 180,
    },
  });
  await request.post('/api/canvas/viewport', { data: { x: 13, y: 29, scale: 0.9, recordHistory: false } });
  await page.goto('/workbench');
  const card = page.locator('.canvas-node').filter({ hasText: 'Wheel checkpoint' });
  await expect(card).toBeVisible();
  await expect.poll(async () => (await renderedCamera(page)).scale).toBeCloseTo(0.9);
  await page.screenshot({ path: info.outputPath('wheel-before.png') });
  await page.mouse.move(800, 500);
  // Chromium treats injected wheel deltas as physical pixels and divides them by the
  // device pixel ratio, so scale them to deliver the same CSS-pixel deltaY at any DPR.
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  for (const [delta, scale] of [
    [100, 0.72],
    [-50, 0.792],
    [100, 0.6336],
  ]) {
    await page.mouse.wheel(0, delta * dpr);
    await expect.poll(async () => (await renderedCamera(page)).scale).toBeCloseTo(scale);
    await expect
      .poll(async () => {
        const state = await (await request.get('/api/canvas/state')).json();
        return state.viewport.scale as number;
      })
      .toBeCloseTo(scale);
  }
  const beforeReload = await card.boundingBox();
  await page.screenshot({ path: info.outputPath('wheel-saved.png') });
  await page.reload();
  await expect(card).toBeVisible();
  await expect.poll(async () => (await renderedCamera(page)).scale).toBeCloseTo(0.6336);
  const afterReload = await card.boundingBox();
  expect(afterReload!.x).toBeCloseTo(beforeReload!.x, 1);
  expect(afterReload!.y).toBeCloseTo(beforeReload!.y, 1);
  expect(afterReload!.width).toBeCloseTo(420 * 0.6336, 1);
  await page.screenshot({ path: info.outputPath('wheel-reloaded.png') });
});

for (const [action, key] of [
  ['Fit all', 'f'],
  ['next card', 'Tab'],
]) {
  test(`navigation right after a wheel zoom is kept and saved (${action})`, async ({ page, request }) => {
    for (const [title, x, y] of [
      ['Off to the left', 200, 120],
      ['Far right', 3000, 1500],
    ]) {
      const created = await request.post('/api/canvas/node', {
        data: { type: 'markdown', title, content: title, x, y, width: 420, height: 180 },
      });
      expect(created.ok()).toBe(true);
    }
    await request.post('/api/canvas/viewport', { data: { x: -900, y: 29, scale: 0.9, recordHistory: false } });
    await page.goto('/workbench');
    await expect.poll(async () => (await renderedCamera(page)).scale).toBeCloseTo(0.9);
    const card = page.locator('.canvas-node').filter({ hasText: 'Off to the left' });
    await expect(card).not.toBeInViewport();

    // Navigate before the wheel's delayed save lands.
    await page.mouse.move(800, 500);
    await page.mouse.wheel(0, 100 * (await page.evaluate(() => window.devicePixelRatio)));
    await page.keyboard.press(key);

    await expect(card).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const { viewport } = await (await request.get('/api/canvas/state')).json();
        const camera = await renderedCamera(page);
        return Math.hypot(viewport.x - camera.x, viewport.y - camera.y) < 1;
      })
      .toBe(true);
    await page.reload();
    await expect(card).toBeInViewport({ ratio: 1 });
  });
}

test('right-drag pans over blank canvas and node content without moving or creating nodes', async ({
  page,
  request,
}) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Pan target',
      content: 'drag across this content',
      x: 300,
      y: 180,
      width: 320,
      height: 180,
    },
  });
  await page.goto('/workbench');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Pan target' })).toBeVisible();

  const dragRight = async (x: number, y: number, dx: number, dy: number) => {
    const card = page.locator('.canvas-node').filter({ hasText: 'Pan target' });
    const start = await card.boundingBox();
    if (!start) throw new Error('Pan target is not visible');
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'right' });
    // The hand appears on hold, before the first movement, even over text.
    await expect(page.locator('.canvas-viewport')).toHaveCSS('cursor', 'grabbing');
    await expect(page.locator('.canvas-node .node-body')).toHaveCSS('cursor', 'grabbing');
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await expect(page.locator('.context-menu')).toHaveCount(0);
    await page.mouse.up({ button: 'right' });
    await expect(page.locator('html')).not.toHaveClass(/is-canvas-panning/);
    await expect(page.locator('.canvas-viewport')).not.toHaveCSS('cursor', 'grabbing');
    await expect.poll(async () => Math.round((await card.boundingBox())!.x - start.x)).toBe(dx);
    await expect.poll(async () => Math.round((await card.boundingBox())!.y - start.y)).toBe(dy);
  };
  const before = await currentCanvasState(request);
  const beforeViewport = (await (await request.get('/api/canvas/state')).json()) as {
    viewport: { x: number; y: number };
  };

  await dragRight(1000, 600, 70, 40);
  const nodeBox = await page.locator('.canvas-node').filter({ hasText: 'Pan target' }).boundingBox();
  if (!nodeBox) throw new Error('Pan target is not visible');
  await dragRight(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2, 60, 30);

  await expect
    .poll(async () => {
      const state = (await (await request.get('/api/canvas/state')).json()) as { viewport: { x: number; y: number } };
      return state.viewport.x - beforeViewport.viewport.x;
    })
    .toBeGreaterThan(100);
  const after = await currentCanvasState(request);
  expect(after.nodes).toHaveLength(1);
  expect(after.nodes[0].position).toEqual(before.nodes[0].position);
  await expect(page.locator('.context-menu')).toHaveCount(0);
  // A completed drag must not suppress the next stationary right-click.
  await page.mouse.click(1000, 600, { button: 'right' });
  await expect(page.locator('.context-menu-item').filter({ hasText: 'New note' })).toBeVisible();
  await page.keyboard.press('Escape');
  const title = page.locator('.canvas-node .node-title');
  await title.click();
  await expect(page.locator('.canvas-node')).toHaveClass(/active/);
  await expect(page.locator('.context-menu')).toHaveCount(0);
  await title.dblclick();
  await page.getByRole('menuitem', { name: 'Rename…', exact: true }).click();
  await page.getByPlaceholder('Card title').fill('Renamed from menu');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(title).toHaveText('Renamed from menu');
  await expect.poll(async () => (await currentCanvasState(request)).nodes[0].data.title).toBe('Renamed from menu');
});

test('cancelled right-clicks and return-to-start drags do not open creation menus', async ({ page, request }) => {
  await page.goto('/workbench');
  await expect(page.locator('.empty-state')).toBeVisible();
  const canvas = page.locator('.canvas-viewport');
  const menu = page.locator('.context-menu');
  // Keep clear of the empty-board onboarding buttons, which own their input.
  expect(await page.evaluate(() => document.elementFromPoint(100, 220)?.classList.contains('canvas-viewport'))).toBe(
    true,
  );
  for (const cancel of ['pointercancel', 'lostpointercapture']) {
    await page.mouse.move(100, 220);
    await page.mouse.down({ button: 'right' });
    await expect(page.locator('html')).toHaveClass(/is-canvas-panning/);
    await canvas.dispatchEvent(cancel);
    await page.mouse.up({ button: 'right' });
    await expect(menu).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveClass(/is-canvas-panning/);
  }
  await page.mouse.move(100, 220);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(180, 255, { steps: 5 });
  await page.mouse.move(100, 220, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect(menu).toHaveCount(0);

  // The next right-click still works; middle-button drag remains menu-free.
  await canvas.click({ button: 'right', position: { x: 72, y: 120 } });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  const before = await page.locator('.canvas-world').evaluate((el) => el.getBoundingClientRect().x);
  await page.mouse.move(100, 220);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(160, 250, { steps: 5 });
  await page.mouse.up({ button: 'middle' });
  await expect(menu).toHaveCount(0);
  await expect
    .poll(() => page.locator('.canvas-world').evaluate((el) => el.getBoundingClientRect().x))
    .not.toBe(before);
  expect((await currentCanvasState(request)).nodes).toHaveLength(0);
});

test('rail and keyboard creates land in the current viewport, not at the board origin', async ({ page, request }) => {
  // A busy board whose free space is far from where the human is looking: the
  // server's auto-placement would put the new node off-screen.
  for (let i = 0; i < 6; i++) {
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: `Filler ${i}`,
        content: 'f',
        x: (i % 3) * 420,
        y: Math.floor(i / 3) * 300,
        width: 380,
        height: 260,
      },
    });
  }
  // Pan the human far away from the filler.
  await request.post('/api/canvas/viewport', { data: { x: -4000, y: -3000, scale: 0.8 } });
  await page.goto('/workbench');
  await expect(page.locator('.canvas-node')).toHaveCount(6);

  const inRegion = async (title: string) => {
    const card = page.locator('.canvas-node').filter({ hasText: title }).first();
    await expect(card).toHaveCount(1);
    const box = (await card.boundingBox())!;
    const region = (await page.locator('.canvas-region').boundingBox())!;
    return (
      box.x >= region.x &&
      box.y >= region.y &&
      box.x + box.width <= region.x + region.width &&
      box.y + box.height <= region.y + region.height
    );
  };

  await page.getByRole('button', { name: 'Group (G)' }).click();
  expect(await inRegion('Group')).toBe(true);
  await page.keyboard.press('m');
  const editor = page.locator('.md-reader-editable');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute('aria-placeholder', 'Start writing…');
  await page.keyboard.press('m');
  await expect(editor).toHaveText('m');
  await expect(editor).not.toHaveAttribute('aria-placeholder');
  await page.keyboard.press('Escape');
  expect(await inRegion('New note')).toBe(true);
  await expect(page.locator('.canvas-node').filter({ hasText: 'New note' })).toHaveCount(1);
});

test('Shift+F / W / I open the in-canvas prompt (window.prompt is a no-op in embedded panes) and create the node', async ({
  page,
  request,
}) => {
  await page.goto('/workbench');
  await page.locator('[data-testid="empty-state"]').waitFor();
  // Shift+F → file node by workspace path.
  await page.keyboard.press('Shift+F');
  const prompt = page.locator('[data-testid="text-prompt"]');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText('Workspace file path');
  // Drive the input directly — autofocus is for humans, not a test dependency.
  await prompt.locator('input').fill('src/shared/themes.ts');
  await prompt.locator('input').press('Enter');
  await expect(prompt).toBeHidden();
  await expect(page.locator('.canvas-node[data-node-type="file"]')).toHaveCount(1);
  await expect
    .poll(async () => {
      const state = (await (await request.get('/api/canvas/state')).json()) as {
        nodes: Array<{ type: string; data: Record<string, unknown> }>;
      };
      return (
        state.nodes.find((node) => node.type === 'file')?.data.path ??
        state.nodes.find((node) => node.type === 'file')?.data.content
      );
    })
    .toContain('src/shared/themes.ts');

  // W opens it too; Esc cancels without creating.
  await page.keyboard.press('w');
  await expect(prompt).toContainText('Page URL');
  // Escape on the input, like the Enter above: the dialog's window-level Esc
  // listener is registered in an effect, so a key sent the instant the dialog
  // paints can land before it exists (and autofocus can lose that race too).
  // A human cannot press Esc inside that frame; a test can.
  await prompt.locator('input').press('Escape');
  await expect(prompt).toBeHidden();
  // I opens the image prompt; backdrop click cancels.
  await page.keyboard.press('i');
  await expect(prompt).toContainText('Image URL');
  await page.locator('.text-prompt-backdrop').click({ position: { x: 10, y: 10 } });
  await expect(prompt).toBeHidden();
  // HTML remains available as an advanced shortcut without a dedicated rail button.
  await page.keyboard.press('h');
  await expect(page.locator('.canvas-node[data-node-type="html"]')).toHaveCount(1);
});

test('hidden connection handles do not intercept a neighboring relation label', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
  const created = [];
  for (const [title, x] of [
    ['Source', 100],
    ['Target', 1000],
  ] as const) {
    created.push(
      (await (
        await request.post('/api/canvas/node', {
          data: { type: 'markdown', title, content: title, x, y: 200, width: 280, height: 140, strictSize: true },
        })
      ).json()) as { id: string },
    );
  }
  expect(
    (
      await request.post('/api/canvas/edge', {
        data: {
          from: created[0].id,
          to: created[1].id,
          type: 'relation',
          kind: 'supports',
          reason: 'The label stays reachable.',
        },
      })
    ).ok(),
  ).toBe(true);
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 0.41 } });
  await page.goto('/workbench');
  const pill = page.locator('.edge-pill');
  await expect(pill).toBeVisible();
  const point = await pill.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const svg = element.closest('svg')!;
    const world = new DOMPoint(rect.x + rect.width / 2, rect.y + rect.height / 2).matrixTransform(
      svg.getScreenCTM()!.inverse(),
    );
    return { x: world.x, y: world.y };
  });
  // The invisible top handle's 32-screen-pixel grab area covers the label,
  // but the unrelated card itself is below it.
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Nearby note',
      content: 'Not connected',
      x: point.x - 160,
      y: point.y + 8 / 0.41,
      width: 320,
      height: 140,
      strictSize: true,
    },
  });
  await expect(page.locator('.canvas-node')).toHaveCount(3);
  const box = (await pill.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.edge-hint[role="tooltip"]')).toContainText('The label stays reachable.');
});

test('rich relation kind and reason survive live edits and reload; a human can delete it', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
  const mk = async (title: string, x: number) =>
    (await (
      await request.post('/api/canvas/node', {
        data: { type: 'markdown', title, content: 'x', x, y: 200, width: 280, height: 140 },
        headers: { 'x-pmx-workbench': '1' },
      })
    ).json()) as { id: string };
  const a = await mk('Edge A', 100);
  const b = await mk('Edge B', 700);
  const unrelated = await mk('Unrelated', 1100);
  const { activeBoardId } = await (await request.get('/api/canvas/boards')).json();
  await request.patch(`/api/canvas/boards/${activeBoardId}`, {
    headers: { 'x-pmx-workbench': '1' },
    data: {
      relationVocabulary: [
        { kind: 'supports', ink: 'supports', directed: true },
        { kind: 'contradicts', ink: 'contradicts', directed: true },
        { kind: 'cites', ink: 'cites', directed: true },
        { kind: 'derived-from', ink: 'derived', directed: true },
        { kind: 'related', ink: 'related', directed: false },
      ],
    },
  });
  const edge = (await (
    await request.post('/api/canvas/edge', {
      data: {
        from: a.id,
        to: b.id,
        type: 'relation',
        kind: 'supports',
        reason: 'Measured throughput supports this choice.',
      },
      headers: { 'x-pmx-workbench': '1' },
    })
  ).json()) as { id: string };

  await page.clock.install();
  await page.goto('/workbench');
  const path = page.locator(`path#edge-path-${edge.id}`);
  await expect(path).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'supports 1', exact: true })).toBeVisible();
  const filters = await page.getByRole('group', { name: 'Lifecycle filter' }).boundingBox();
  const legend = await page.getByLabel('Relation legend').boundingBox();
  expect(legend!.y).toBeGreaterThanOrEqual(filters!.y + filters!.height);
  for (const width of [600, 1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const agentSessions of [false, true]) {
      await setWorkspaceFeatures(request, { agentSessions, knowledgeLifecycle: false });
      await expect(page.getByRole('group', { name: 'Lifecycle filter' })).toBeHidden();
      const area = (await page.locator('.canvas-region').boundingBox())!;
      await expect.poll(async () => (await page.getByLabel('Relation legend').boundingBox())!.y - area.y).toBe(8);
      await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
      await expect(page.getByRole('group', { name: 'Lifecycle filter' })).toBeVisible();
      const lifecycle = (await page.getByRole('group', { name: 'Lifecycle filter' }).boundingBox())!;
      await expect
        .poll(async () => (await page.getByLabel('Relation legend').boundingBox())!.y)
        .toBeGreaterThanOrEqual(lifecycle.y + lifecycle.height);
    }
  }
  await setWorkspaceFeatures(request, { agentSessions: false });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.locator(`[data-node-id="${unrelated.id}"]`).getByRole('button', { name: 'Expand (focus mode)' }).focus();
  const focusedLegend = await page.getByLabel('Relation legend').boundingBox();
  const canvasArea = await page.locator('.canvas-region').boundingBox();
  expect(focusedLegend!.x).toBeGreaterThanOrEqual(canvasArea!.x);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.getByLabel('Filter board relations').locator('option')).toHaveText([
    'All relations',
    'supports · 1',
  ]);
  await page.getByRole('button', { name: 'supports 1', exact: true }).click();
  await expect(page.locator(`[data-node-id="${unrelated.id}"]`)).toHaveClass(/relation-dimmed/);
  await expect(page.locator(`[data-node-id="${a.id}"]`)).not.toHaveClass(/relation-dimmed/);
  await page.getByRole('button', { name: 'supports 1', exact: true }).click();
  await page.locator(`[data-node-id="${b.id}"] .node-body`).hover();
  await expect(page.locator('.relation-dimmed')).toHaveCount(0);
  await page.locator(`[data-node-id="${b.id}"] .node-body`).click();
  await expect(page.locator(`[data-node-id="${unrelated.id}"]`)).toHaveClass(/relation-dimmed/);
  const dimmedCard = page.locator(`[data-node-id="${unrelated.id}"]`);
  await expect
    .poll(() => dimmedCard.evaluate((element) => Number(getComputedStyle(element).opacity)))
    .toBeCloseTo(0.35, 2);
  await dimmedCard.locator('.node-body').hover();
  await expect(dimmedCard).toHaveClass(/relation-dimmed/);
  await expect(page.locator(`[data-node-id="${b.id}"]`)).not.toHaveClass(/relation-dimmed/);
  await page.mouse.click(60, 760);
  await expect(page.locator('.relation-dimmed')).toHaveCount(0);
  await page.locator(`[data-node-id="${b.id}"] .node-body`).hover();
  const pill = page.locator('.edge-pill').filter({ hasText: 'supports' });
  const pillBox = (await pill.boundingBox())!;
  await page.mouse.move(pillBox.x + pillBox.width / 2, pillBox.y + pillBox.height / 2);
  await expect(page.locator('.edge-hint[role="tooltip"]')).toContainText('Measured throughput supports this choice.');
  const linePoint = await path.evaluate((element) => {
    const line = element as SVGPathElement;
    const point = line.getPointAtLength(line.getTotalLength() / 4);
    return new DOMPoint(point.x, point.y).matrixTransform(line.getScreenCTM()!).toJSON();
  });
  for (const point of [linePoint, { x: pillBox.x + pillBox.width / 2, y: pillBox.y + pillBox.height / 2 }]) {
    await page.mouse.dblclick(point.x, point.y);
    await expect(page.getByRole('form', { name: 'Edit relation' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('Relation kind', { exact: true })).toHaveCount(0);
    await page.mouse.down({ button: 'right' });
    await expect(page.getByLabel('Relation kind', { exact: true })).toHaveCount(0);
    await page.mouse.up({ button: 'right' });
    await expect(page.getByLabel('Relation kind', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    const world = page.locator('.canvas-world');
    const before = await world.evaluate((element) => element.getBoundingClientRect().x);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(point.x + 60, point.y + 30, { steps: 6 });
    await expect.poll(() => world.evaluate((element) => element.getBoundingClientRect().x)).not.toBe(before);
    await page.mouse.move(point.x, point.y, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await expect(page.getByLabel('Relation kind', { exact: true })).toHaveCount(0);
    await expect(page.locator('.context-menu')).toHaveCount(0);
  }
  await page.mouse.click(pillBox.x + pillBox.width / 2, pillBox.y + pillBox.height / 2, { button: 'right' });
  await page.getByLabel('Relation kind', { exact: true }).selectOption('contradicts');
  await page.getByText('Edit why…', { exact: true }).click();
  await page.getByRole('textbox').fill('A second measurement contradicts the assumption.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'contradicts 1', exact: true })).toBeVisible();
  await page.reload();
  const revised = page.locator('.edge-pill').filter({ hasText: 'contradicts' });
  const revisedBox = (await revised.boundingBox())!;
  await page.mouse.move(revisedBox.x + revisedBox.width / 2, revisedBox.y + revisedBox.height / 2);
  await expect(page.locator('.edge-hint[role="tooltip"]')).toContainText(
    'A second measurement contradicts the assumption.',
  );
  await page.locator(`[data-node-id="${b.id}"]`).getByRole('button', { name: 'Expand (focus mode)' }).click();
  await page.getByRole('button', { name: 'Relations', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Relations' })).toContainText(
    'A second measurement contradicts the assumption.',
  );
  await expect(page.getByRole('heading', { name: 'Evidence against', exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Relations' })).toContainText(
    'Manage shared relation presets in Home.',
  );
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.mouse.click(revisedBox.x + revisedBox.width / 2, revisedBox.y + revisedBox.height / 2, {
    button: 'right',
  });
  await page.getByText('Delete edge').click();
  await expect(path).toHaveCount(0);
  const state = (await (await request.get('/api/canvas/state')).json()) as { edges: Array<{ id: string }> };
  expect(state.edges.some((entry) => entry.id === edge.id)).toBe(false);
  for (const id of [a.id, b.id, unrelated.id])
    await request.delete(`/api/canvas/node/${id}`, { headers: { 'x-pmx-workbench': '1' } });
});

test('Settings toggles Trace inline without losing focus and keeps Clear trace available', async ({
  page,
  request,
}) => {
  await request.post('/api/workbench/intent', { data: { type: 'trace-toggle', payload: { enabled: false } } });
  await page.goto('/workbench');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Settings', exact: true });
  const trace = menu.getByRole('menuitemcheckbox', { name: 'Trace', exact: true });
  await expect(trace).toHaveAttribute('aria-checked', 'false');
  await expect(trace.locator('.settings-switch')).toBeVisible();
  await trace.click();
  await expect(trace).toHaveAttribute('aria-checked', 'true');
  await expect(trace).toBeFocused();
  await expect(menu).toBeVisible();
  await request.post('/api/canvas/node', {
    headers: { 'x-pmx-workbench': '1' },
    data: { type: 'trace', title: 'Sample trace', content: 'Tool activity' },
  });
  await expect(page.locator('.canvas-node[data-node-type="trace"]')).toHaveCount(1);
  await trace.press('Space');
  await expect(trace).toHaveAttribute('aria-checked', 'false');
  await expect(trace).toBeFocused();
  await expect(page.locator('.canvas-node[data-node-type="trace"]')).toHaveCount(1);
  await menu.getByRole('menuitem', { name: 'Clear trace', exact: true }).click();
  await expect(page.locator('.canvas-node[data-node-type="trace"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await trace.press('Enter');
  await expect(trace).toHaveAttribute('aria-checked', 'true');
  await trace.press('Space');
  await expect(trace).toHaveAttribute('aria-checked', 'false');
  await expect(trace).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: 'Clear trace', exact: true })).toBeHidden();
});

test('group drill-in keeps original cards, outside links and nested camera returns', async ({ page, request }) => {
  const headers = { 'x-pmx-workbench': '1' };
  await setWorkspaceFeatures(request, { agentSessions: false, knowledgeLifecycle: false });
  const before = await (await request.get('/api/canvas/boards')).json();
  const create = async (title: string, x: number) =>
    (await (
      await request.post('/api/canvas/node', {
        headers,
        data: { type: 'markdown', title, content: title, x, y: 250, width: 280, height: 170 },
      })
    ).json()) as { id: string };
  const child = await create('Schema draft', 160);
  const sibling = await create('Implementation', 620);
  const outside = await create('Release checklist', 1200);
  const group = async (title: string, childIds: string[]) =>
    (await (await request.post('/api/canvas/group', { headers, data: { title, childIds } })).json()) as { id: string };
  const inner = await group('Design', [child.id]);
  const outer = await group('Development', [inner.id, sibling.id]);
  await request.post('/api/canvas/edge', {
    headers,
    data: { from: child.id, to: outside.id, type: 'relation', kind: 'depends-on' },
  });
  await page.goto('/workbench');
  await fitCanvas(page);
  const node = (id: string) => page.locator(`[data-node-id="${id}"]`);
  await node(outer.id)
    .locator('.node-titlebar')
    .click({ position: { x: 90, y: 10 } });
  const parentCamera = await renderedCamera(page);
  // Keyboard and pointer use the same navigation, without replacing the board.
  await node(outer.id).focus();
  await page.keyboard.press('Enter');
  const nav = page.getByRole('navigation', { name: 'Group navigation' });
  await expect(nav).toContainText('Development');
  await expect(node(outside.id)).toBeHidden();
  await expect(page.getByRole('button', { name: /Release checklist.*Show on canvas/ })).toBeVisible();
  await expect(node(child.id)).toBeVisible();
  await page.waitForTimeout(400);
  const innerCamera = await renderedCamera(page);
  await node(inner.id).focus();
  await page.keyboard.press('Enter');
  await expect(nav).toContainText('Design');
  await expect(node(sibling.id)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(nav.getByRole('button', { name: 'Design', exact: true })).toHaveCount(0);
  expect(await renderedCamera(page)).toEqual(innerCamera);
  for (const width of [600, 1024, 1920]) {
    await resizeToolbar(page, width);
    await fitCanvas(page);
    await page.waitForTimeout(400);
    const bounds = (await node(child.id).boundingBox())!;
    const crumb = (await nav.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y).toBeGreaterThan(crumb.y + crumb.height);
  }
  await nav
    .getByRole('button', {
      name: before.boards.find((board: { id: string }) => board.id === before.activeBoardId).name,
      exact: true,
    })
    .click();
  await expect(nav).toHaveCount(0);
  expect(await renderedCamera(page)).toEqual(parentCamera);
  await expect(node(outer.id)).toHaveClass(/selected/);
  await node(outer.id).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: /Release checklist.*Show on canvas/ }).click();
  await expect(nav).toHaveCount(0);
  await expect(node(outside.id)).toHaveClass(/active/);
  await page.waitForTimeout(400);
  const target = (await node(outside.id).boundingBox())!;
  expect(target.x).toBeGreaterThanOrEqual(0);
  expect(target.x + target.width).toBeLessThanOrEqual(1920);
  const after = await (await request.get('/api/canvas/boards')).json();
  expect(after.boards.length).toBe(before.boards.length);
  expect(after.activeBoardId).toBe(before.activeBoardId);
  await node(outer.id).focus();
  await page.keyboard.press('Enter');
  await request.delete(`/api/canvas/node/${outer.id}`, { headers });
  await expect(nav).toHaveCount(0);
  await page.reload();
  await expect(node(child.id)).toBeVisible();
});

test('collapsed group drill-in preserves live iframe drafts and reveals outside targets', async ({ page, request }) => {
  const headers = { 'x-pmx-workbench': '1' };
  const created = await request.post('/api/canvas/node', {
    headers,
    data: {
      type: 'html',
      title: 'Local draft',
      html: '<label>Draft<input aria-label="Draft"></label>',
      x: 200,
      y: 250,
      width: 320,
      height: 200,
    },
  });
  const child = await created.json();
  const other = await (
    await request.post('/api/canvas/node', {
      headers,
      data: {
        type: 'markdown',
        title: 'Outside source',
        content: 'A real card',
        x: 850,
        y: 250,
        height: 1100,
      },
    })
  ).json();
  const group = async (title: string, childIds: string[]) =>
    (await (await request.post('/api/canvas/group', { headers, data: { title, childIds } })).json()) as { id: string };
  const folded = await group('Draft group', [child.id]);
  const outside = await group('Source group', [other.id]);
  await request.patch(`/api/canvas/node/${folded.id}`, { headers, data: { collapsed: true } });
  await request.patch(`/api/canvas/node/${outside.id}`, { headers, data: { collapsed: true } });
  await request.post('/api/canvas/edge', {
    headers,
    data: { from: child.id, to: other.id, type: 'relation', kind: 'cites' },
  });
  await page.goto('/workbench');
  await fitCanvas(page);
  const node = (id: string) => page.locator(`[data-node-id="${id}"]`);
  await expect(node(child.id)).toHaveCount(0);
  await node(folded.id).focus();
  await page.keyboard.press('Enter');
  const field = node(child.id).frameLocator('iframe').getByLabel('Draft');
  await field.fill('Keep this unsaved text');
  await page.getByRole('button', { name: 'Leave group' }).click();
  await expect(node(child.id)).toBeHidden();
  await node(folded.id).focus();
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('Keep this unsaved text');
  await page.getByRole('button', { name: /Outside source.*Show on canvas/ }).click();
  await expect(page.getByRole('navigation', { name: 'Group navigation' })).toContainText('Source group');
  await expect(node(other.id)).toBeVisible();
  await page.waitForTimeout(400);
  const box = (await node(other.id).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  const chromeBottom = await page
    .locator('.group-breadcrumbs, .relation-legend')
    .evaluateAll((elements) => Math.max(...elements.map((element) => element.getBoundingClientRect().bottom)));
  expect(box.y).toBeGreaterThanOrEqual(chromeBottom);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  const layout = await (await request.get('/api/canvas/state')).json();
  expect(layout.nodes.find((item: { id: string }) => item.id === outside.id).collapsed).toBe(true);
  expect(layout.nodes.find((item: { id: string }) => item.id === folded.id).collapsed).toBe(true);
});

test('inline relations edit reasons, distinguish dependency cycles and keep flow loops inert', async ({
  page,
  request,
}) => {
  const headers = { 'x-pmx-workbench': '1' };
  await setWorkspaceFeatures(request, { agentSessions: false, knowledgeLifecycle: true });
  const create = async (title: string, x: number, y: number) =>
    (await (
      await request.post('/api/canvas/node', {
        headers,
        data: { type: 'markdown', title, content: title, x, y, width: 260, height: 160 },
      })
    ).json()) as { id: string };
  const a = await create('Schema', 120, 200);
  const b = await create('Service', 660, 200);
  const c = await create('Review', 660, 650);
  const connect = async (from: string, to: string, kind: string) =>
    (await (
      await request.post('/api/canvas/edge', { headers, data: { from, to, kind, type: 'relation' } })
    ).json()) as { id: string };
  const dependency = await connect(b.id, a.id, 'depends-on');
  await connect(a.id, b.id, 'depends-on');
  const loop = await connect(b.id, c.id, 'if-fails');
  await connect(c.id, b.id, 'loop');
  await page.goto('/workbench');
  await fitCanvas(page);
  await expect(page.getByText('⚠ 1 dependency cycles', { exact: true })).toBeVisible();
  const pill = page.locator(`.edge-pill-hit[data-edge-id="${dependency.id}"]`);
  await pill.click();
  const editor = page.getByRole('form', { name: 'Edit relation' });
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Why', exact: true }).click();
  await editor.getByLabel('Why this relation?').fill('Service waits for a reviewed schema.');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor.locator('input')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await request.patch(`/api/canvas/node/${a.id}`, { headers, data: { data: { content: 'Schema changed' } } });
  const dependencyLabel = page.locator(`.edge-pill[data-edge-id="${dependency.id}"]`);
  await expect(dependencyLabel).toContainText('Source needs review');
  await expect(page.locator(`.edge-pill[data-edge-id="${loop.id}"]`)).not.toContainText('Cycle');
  await expect(page.locator(`.edge-pill[data-edge-id="${loop.id}"]`)).not.toContainText('Source needs review');
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const lifecycle = page.getByRole('menuitemcheckbox', { name: 'Knowledge lifecycle (Beta)', exact: true });
  await settings.click();
  await lifecycle.click();
  await expect(lifecycle).not.toBeChecked();
  await expect(dependencyLabel).toContainText('Cycle');
  await expect(dependencyLabel).not.toContainText('Source needs review');
  await page.reload();
  await fitCanvas(page);
  await settings.click();
  await expect(lifecycle).not.toBeChecked();
  await expect(dependencyLabel).toContainText('Cycle');
  await expect(dependencyLabel).not.toContainText('Source needs review');
  await lifecycle.click();
  await expect(lifecycle).toBeChecked();
  await expect(dependencyLabel).toContainText('Source needs review');
  await page.keyboard.press('Escape');
  await pill.click();
  await editor.getByRole('button', { name: 'Why', exact: true }).click();
  await expect(editor.getByLabel('Why this relation?')).toHaveValue('Service waits for a reviewed schema.');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await editor.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(pill).toHaveCount(0);
  await expect(page.getByText('0 dependency cycles', { exact: true })).toBeVisible();
});

test('selecting a group keeps its nested cards and their relations readable without hover focus', async ({
  page,
  request,
}) => {
  const { activeBoardId } = await (await request.get('/api/canvas/boards')).json();
  const board = await request.patch(`/api/canvas/boards/${activeBoardId}`, {
    headers: { 'x-pmx-workbench': '1' },
    data: { relationVocabulary: RELATION_PRESETS.Research },
  });
  expect(board.ok()).toBe(true);
  const create = async (title: string, x: number) => {
    const response = await request.post('/api/canvas/node', {
      headers: { 'x-pmx-workbench': '1' },
      data: { type: 'markdown', title, content: title, x, y: 240, width: 280, height: 160 },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()) as { id: string };
  };
  const child = await create('Nested card', 160);
  const sibling = await create('Direct member', 560);
  const outside = await create('Unrelated card', 1120);
  const group = async (title: string, childIds: string[]) => {
    const response = await request.post('/api/canvas/group', { data: { title, childIds } });
    expect(response.ok()).toBe(true);
    return (await response.json()) as { id: string };
  };
  const inner = await group('Inner group', [child.id]);
  const outer = await group('Outer group', [inner.id, sibling.id]);
  const edge = await (
    await request.post('/api/canvas/edge', { data: { from: child.id, to: sibling.id, type: 'relation' } })
  ).json();
  await page.goto('/workbench');
  await page.keyboard.press('f');
  const frame = page.locator(`[data-node-id="${outer.id}"]`);
  await frame.locator('.node-titlebar').hover();
  await expect(page.locator('.relation-dimmed')).toHaveCount(0);
  await frame.locator('.node-titlebar').click({ position: { x: 80, y: 10 } });
  await expect(frame).toHaveClass(/selected/);
  for (const id of [outer.id, inner.id, child.id, sibling.id]) {
    const card = page.locator(`[data-node-id="${id}"]`);
    await expect(card).not.toHaveClass(/relation-dimmed/);
    await expect(card).toHaveCSS('opacity', '1');
  }
  await expect(page.locator(`path#edge-path-${edge.id}`)).toHaveCSS('opacity', '0.85');
  const other = page.locator(`[data-node-id="${outside.id}"]`);
  await expect(other).toHaveClass(/relation-dimmed/);
  await other.locator('.node-body').hover();
  await expect(other).toHaveClass(/relation-dimmed/);
  await other.locator('.node-body').click({ modifiers: ['Shift'] });
  await expect(other).not.toHaveClass(/relation-dimmed/);
  await expect(page.locator(`[data-node-id="${child.id}"]`)).not.toHaveClass(/relation-dimmed/);
  await page.mouse.click(60, 760);
  await expect(page.locator('.relation-dimmed')).toHaveCount(0);
});

test('double-click Delete: a node deletes; a frame deletes with its children staying', async ({ page, request }) => {
  const a = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Doomed', content: 'x', x: 200, y: 160, width: 260, height: 140 },
    })
  ).json()) as { id: string };
  const b = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Member', content: 'y', x: 640, y: 160, width: 260, height: 140 },
    })
  ).json()) as { id: string };
  const frame = (await (
    await request.post('/api/canvas/group', { data: { title: 'Doomed frame', childIds: [b.id] } })
  ).json()) as { id: string };
  await page.goto('/workbench');
  await page.keyboard.press('f');

  const node = page.locator('.canvas-node').filter({ hasText: 'Doomed' }).filter({ hasNotText: 'frame' }).first();
  await node.dblclick({ button: 'left', position: { x: 80, y: 60 } });
  const menu = page.locator('.context-menu');
  await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.canvas-node').filter({ hasText: 'Doomed' }).filter({ hasNotText: 'frame' })).toHaveCount(
    0,
  );

  // A member leaves its frame from the context menu (the drag-out gesture's discoverable twin).
  const member = page.locator('.canvas-node').filter({ hasText: 'Member' }).first();
  await member.dblclick({ button: 'left', position: { x: 80, y: 60 } });
  await menu.getByRole('menuitem', { name: 'Remove from “Doomed frame”' }).click();
  await expect
    .poll(async () => {
      const state = (await (await request.get(`/api/canvas/node/${b.id}`)).json()) as { data: Record<string, unknown> };
      return state.data.parentGroup ?? null;
    })
    .toBeNull();
  await expect(page.locator('.canvas-node').filter({ hasText: 'Member' })).toHaveCount(1);

  // The group frame: double-click its edge row → an honest "Delete frame (children stay)".
  await page
    .locator('.canvas-node.group-node')
    .filter({ hasText: 'Doomed frame' })
    .locator('.group-edge-row')
    .dblclick({ button: 'left', position: { x: 200, y: 6 } });
  await menu.getByRole('menuitem', { name: 'Delete frame (children stay)' }).click();
  await expect(page.locator('.canvas-node.group-node')).toHaveCount(0);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Member' })).toHaveCount(1);
  expect(
    ((await (await request.get(`/api/canvas/node/${b.id}`)).json()) as { data: Record<string, unknown> }).data
      .parentGroup,
  ).toBeUndefined();
});

test('#J: the empty state yields to a live ghost intent so the cursor is visible on an empty board', async ({
  page,
  request,
}) => {
  await page.goto('/workbench');
  // Empty board → the empty state is shown.
  await expect(page.locator('.empty-state')).toBeVisible();

  // A ghost intent on the empty board must be visible, not occluded by the card
  // (Finding J): the card is suppressed while a ghost is animating.
  await request.post('/api/canvas/ax/intent', {
    data: {
      id: 'e2e-j-ghost',
      kind: 'create',
      position: { x: 400, y: 300 },
      label: 'Add status dashboard',
      reason: 'about to scaffold',
      confidence: 0.8,
      ttlMs: 60000,
    },
  });
  await expect(page.locator('[data-intent-id="e2e-j-ghost"]')).toBeVisible();
  await expect(page.locator('.empty-state')).toBeHidden();

  // Clearing the intent on a still-empty board restores the empty state.
  await request.delete('/api/canvas/ax/intent/e2e-j-ghost', { data: {} });
  await expect(page.locator('[data-intent-id="e2e-j-ghost"]')).toHaveCount(0);
  await expect(page.locator('.empty-state')).toBeVisible();
});

test('live work cards explicitly present tasks read-only and survive session end', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  const ordinary = await request.post('/api/canvas/node', {
    data: { type: 'status', title: 'Authored plan', data: { workState: 'todo' } },
  });
  const ordinaryId = (await ordinary.json()).id;
  await request.post('/api/canvas/ax/presence', { data: { source: 'live-card-test', attached: true } });
  const { workItem } = await (
    await request.post('/api/canvas/ax/work', {
      data: { title: 'Verify live work', detail: 'First evidence', agentId: 'reviewer' },
    })
  ).json();
  await page.goto('/workbench');
  await expect(page.locator('.canvas-node')).toHaveCount(1);
  await page.getByLabel('Expand session panel').click();
  await page.getByTestId('work-items-toggle').click();
  const row = page.locator(`[data-work-item-id="${workItem.id}"]`);
  // Each focus commits both geometry and camera. Settle the first gesture too,
  // so its response cannot satisfy the second gesture's wait before task Undo.
  const showCard = async (name: string) => {
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/canvas/viewport') &&
          response.request().method() === 'POST' &&
          typeof response.request().postDataJSON()?.x === 'number',
      ),
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/canvas/update') &&
          response.request().method() === 'POST' &&
          response.request().postDataJSON()?.recordHistory !== false,
      ),
      row.getByRole('button', { name, exact: true }).click(),
    ]);
  };
  await showCard('Show on board');
  const card = page.locator('.canvas-node').filter({ hasText: 'Live task' });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Read-only');
  await expect(card.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(card.getByRole('progressbar')).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Show card' })).toBeVisible();
  await expect(page.locator('.canvas-node')).toHaveCount(2);
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  // Finish the focus gesture before testing task Undo, or Undo legitimately targets the later camera commit.
  await showCard('Show card');
  await expect(page.locator('.canvas-node')).toHaveCount(2);
  await request.patch(`/api/canvas/ax/work/${workItem.id}`, {
    data: { title: 'Updated task', detail: 'Title-only refresh' },
  });
  await expect(card).toContainText('Title-only refresh');
  await expect(row).toContainText('Updated task');
  await request.patch(`/api/canvas/ax/work/${workItem.id}`, { data: { status: 'blocked' } });
  await expect(card.locator('.work-card-state')).toContainText('Blocked');
  await expect(row).toContainText('awaiting');
  await request.post('/api/canvas/undo');
  await expect(card.locator('.work-card-state')).toContainText('To do');
  await expect(row.locator('.session-item-status')).toHaveText('queued');
  await request.post('/api/canvas/redo');
  await expect(card.locator('.work-card-state')).toContainText('Blocked');
  await expect(row.locator('.session-item-status')).toHaveText('awaiting');
  await card.getByRole('button', { name: 'Expand (focus mode)' }).click();
  await expect(page.locator('.expanded-overlay-panel')).toContainText('Read-only');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await request.post('/api/canvas/ax/presence', { data: { source: 'live-card-test', attached: false } });
  await page.reload();
  await expect(card).toContainText('Updated task');
  await expect(card).toContainText('Blocked');
  expect((await currentCanvasState(request)).nodes.find((node) => node.id === ordinaryId)!.data.workState).toBe('todo');
  const live = (await currentCanvasState(request)).nodes.find((node) => node.data.workItemId === workItem.id)!;
  await request.delete(`/api/canvas/node/${live.id}`);
  await expect(card).toHaveCount(0);
  const tasks = await (await request.get('/api/canvas/ax/work')).json();
  expect(JSON.stringify(tasks)).toContain(workItem.id);
  await request.post('/api/canvas/undo');
  await expect(card).toContainText('Blocked');
  await page.screenshot({ path: 'test-results/live-work-card.png' });
});

test('work cards author an inert plan in place, retain refused drafts, and undo saved changes', async ({
  page,
  request,
}) => {
  const beforeWork = await (await request.get('/api/canvas/ax/work')).json();
  const beforeApprovals = await (await request.get('/api/canvas/ax/approval')).json();
  await page.goto('/workbench');
  await expect(page.locator('.empty-state')).toBeVisible();
  await page.mouse.click(300, 180, { button: 'right' });
  await page.locator('.context-menu-item').filter({ hasText: 'New work card' }).click();
  const card = page.locator('.canvas-node').filter({ hasText: 'New work card' });
  await expect(card.locator('.work-card-state')).toContainText('To do');
  const id = (await currentCanvasState(request)).nodes[0]!.id;
  const savedNode = async () => (await currentCanvasState(request)).nodes.find((node) => node.id === id)!;
  // Wait for the normal one-shot auto-fit before checking temporary editor geometry.
  await expect.poll(async () => (await card.boundingBox())!.height).toBeLessThan(250);
  const storedSize = (await savedNode()).size;
  const normalHeight = (await card.boundingBox())!.height;
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(card.getByLabel('Title', { exact: true })).toBeVisible();
  expect((await card.boundingBox())!.height).toBeGreaterThan(normalHeight + 100);
  await card.getByLabel('Title', { exact: true }).fill('Verify the plan');
  await card.getByLabel('Work state').selectOption('blocked');
  await card.getByLabel('Detail', { exact: true }).fill('Need one more browser check.');
  await card.getByLabel('Progress (%) · optional').fill('37.5');
  await card.getByRole('button', { name: 'Expand (focus mode)' }).click();
  await expect(page.getByLabel('Detail', { exact: true })).toHaveValue('Need one more browser check.');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card.getByLabel('Progress (%) · optional')).toHaveValue('37.5');
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  const workCard = page.locator(`.canvas-node[data-node-id="${id}"]`);
  await expect(workCard.locator('.work-card-state')).toContainText('Blocked');
  await expect(workCard.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '37.5');
  expect((await savedNode()).size).toEqual(storedSize);
  await page.reload();
  await expect(workCard.getByText('Need one more browser check.')).toBeVisible();
  await workCard.getByRole('button', { name: 'Edit', exact: true }).click();
  await workCard.getByLabel('Detail', { exact: true }).fill('Unsaved human draft');
  const changed = await request.patch(`/api/canvas/node/${id}`, {
    data: { data: { detail: 'Agent supplied evidence' } },
  });
  expect(changed.ok()).toBe(true);
  await workCard.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(workCard.getByRole('alert')).toContainText('Your draft is still here');
  await expect(workCard.getByLabel('Detail', { exact: true })).toHaveValue('Unsaved human draft');
  expect((await savedNode()).data.detail).toBe('Agent supplied evidence');
  await workCard.getByRole('button', { name: 'Expand (focus mode)' }).click();
  await expect(page.getByRole('alert')).toContainText('Your draft is still here');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(workCard.getByLabel('Detail', { exact: true })).toHaveValue('Unsaved human draft');
  expect((await savedNode()).size.height).toBeLessThan(300);
  await workCard.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(workCard.getByText('Agent supplied evidence')).toBeVisible();
  await workCard.getByRole('button', { name: 'Edit', exact: true }).click();
  await workCard.getByLabel('Work state').selectOption('done');
  await workCard.getByLabel('Progress (%) · optional').fill('');
  let releaseSave = () => {};
  const pendingSave = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route(`**/api/canvas/node/${id}`, async (route) => {
    if (route.request().method() === 'PATCH') await pendingSave;
    await route.continue();
  });
  await workCard.getByRole('button', { name: 'Save', exact: true }).click();
  try {
    await expect(workCard.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await workCard.getByRole('button', { name: 'Expand (focus mode)' }).click();
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(workCard.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  } finally {
    releaseSave();
  }
  await expect(workCard.locator('.work-card-state')).toContainText('Done');
  await expect(workCard.getByRole('progressbar')).toHaveCount(0);
  await request.post('/api/canvas/undo');
  await expect(workCard.locator('.work-card-state')).toContainText('Blocked');
  await expect(workCard.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '37.5');
  expect(await (await request.get('/api/canvas/ax/work')).json()).toEqual(beforeWork);
  expect(await (await request.get('/api/canvas/ax/approval')).json()).toEqual(beforeApprovals);
});

test('work card editors fit reference widths and all nine themes', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  await request.post('/api/canvas/node', {
    data: {
      type: 'status',
      title: '3. Verify',
      x: 40,
      y: 40,
      width: 360,
      height: 200,
      data: { workState: 'in-progress', detail: 'Run the browser checks.', progress: 60 },
    },
  });
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');
  const card = page.locator('.canvas-node').filter({ hasText: '3. Verify' });
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  for (const width of [600, 1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of [
      'harbor',
      'daylight',
      'high-contrast',
      'midnight',
      'sepia',
      'arctic',
      'ember',
      'forest',
      'volt',
    ]) {
      await request.post('/api/canvas/theme', { data: { theme } });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const save = card.getByRole('button', { name: 'Save', exact: true });
      await expect(save).toBeInViewport();
      expect(await card.locator('.node-body').evaluate((body) => body.scrollWidth <= body.clientWidth)).toBe(true);
      await expect(card.getByLabel('Detail', { exact: true })).toHaveValue('Run the browser checks.');
      await page.screenshot({ path: testInfo.outputPath(`work-card-${width}-${theme}.png`) });
    }
  }
  await card.getByLabel('Title', { exact: true }).press('Escape');
  await expect(card.locator('.work-card-state')).toContainText('In progress');
});

test('canvas background context menu exposes user-creatable nodes', async ({ page, request }) => {
  await page.goto('/workbench');

  const viewport = page.locator('.canvas-viewport');
  await expect(page.locator('.empty-state')).toBeVisible();
  const box = await viewport.boundingBox();
  if (!box) throw new Error('Canvas viewport is not visible');
  await page.mouse.move(box.x + 72, box.y + 120);
  await page.mouse.down({ button: 'right' });
  await expect(page.locator('.context-menu')).toHaveCount(0);
  // Small hand jitter is still a click, not a pan.
  await page.mouse.move(box.x + 74, box.y + 121);
  await page.mouse.up({ button: 'right' });

  const menu = page.locator('.context-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.context-menu-item').filter({ hasText: 'New note' })).toBeVisible();
  await expect(menu.locator('.context-menu-item').filter({ hasText: 'Open webpage...' })).toBeVisible();
  await expect(menu.locator('.context-menu-item').filter({ hasText: 'Open file...' })).toBeVisible();
  await expect(menu.locator('.context-menu-item').filter({ hasText: 'Open image...' })).toBeVisible();
  await expect(menu.locator('.context-menu-item').filter({ hasText: 'New group' })).toBeVisible();
  await expect(menu).not.toContainText('status');
  await expect(menu).not.toContainText('trace');
  await expect(menu).not.toContainText('ledger');
  await expect(menu).not.toContainText('context');
  await expect(menu).not.toContainText('response');

  await menu.locator('.context-menu-item').filter({ hasText: 'New note' }).click();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused();
  await page.keyboard.press('Escape');

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.filter((node) => node.type === 'markdown' && node.data.title === 'New note').length;
    })
    .toBe(1);

  // Linking a workspace path remains separate from uploading a copy.
  await viewport.dblclick({ button: 'left', position: { x: 900, y: 520 } });
  await page.getByText('Link workspace file...', { exact: true }).click();
  const openPrompt = page.locator('[data-testid="text-prompt"]');
  await expect(openPrompt).toBeVisible();
  await expect(openPrompt).toContainText('Workspace path');
  await openPrompt.locator('input').fill('package.json');
  await openPrompt.locator('input').press('Enter');
  await expect(openPrompt).toBeHidden();
  const fileNode = page.locator('.canvas-node').filter({ hasText: 'package.json' });
  await expect(fileNode).toBeVisible();
  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.filter((node) => node.type === 'file').length;
    })
    .toBe(1);
});

for (const host of ['Box', 'local']) {
  test(`context menu imports files and images at the click on ${host}`, async ({ page }, info) => {
    const check = async (url: string) => {
      await page.goto(url);
      await expect(
        host === 'Box' ? page.getByText('Reading Review', { exact: true }) : page.getByTestId('empty-state'),
      ).toBeVisible();
      const cards = page.locator('.canvas-node');
      const count = await cards.count();
      const choose = async (kind: string, x: number) => {
        await page.mouse.click(x, 635, { button: 'right' });
        const menu = page.getByRole('menu', { name: 'Canvas actions' });
        await expect(menu).toBeVisible();
        if (host === 'Box') await expect(menu).not.toContainText('Link workspace');
        const [picker] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 3000 }),
          menu.getByText(`Open ${kind}...`, { exact: true }).click(),
        ]);
        await expect(page.getByTestId('text-prompt')).toBeHidden();
        return picker;
      };
      await (await choose('file', 1040)).setFiles([]);
      await expect(cards).toHaveCount(count);
      const image = await choose('image', 1100);
      expect(await image.element().getAttribute('accept')).toBe('image/*');
      await image.setFiles('hosted/connector-icon.png');
      const picture = page.locator('.canvas-node[data-node-type="image"]').filter({ hasText: 'connector-icon.png' });
      const preview = picture.locator('img');
      await expect(preview).toBeVisible();
      await (await choose('file', 300)).setFiles({
        name: 'brief.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('Picker content'),
      });
      const note = cards.filter({ hasText: 'brief.md' });
      await expect(note).toBeVisible();
      if (host === 'Box') {
        // Outside the first card, but close enough for the second footprint to overlap it.
        await (await choose('file', 650)).setFiles({
          name: 'second.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('Second attachment'),
        });
        const second = cards.filter({ hasText: 'second.md' });
        await expect(second).toBeVisible();
        await page.reload();
        await expect(second).toBeInViewport();
        const bounds = (await second.boundingBox())!;
        expect(bounds.x + bounds.width / 2).toBeCloseTo(650, 0);
        expect(bounds.y + bounds.height / 2).toBeCloseTo(635, 0);
      }
      for (const [card, x] of [
        [picture, 1100],
        [note, 300],
      ] as const) {
        const box = (await card.boundingBox())!;
        expect(x).toBeGreaterThan(box.x);
        expect(x).toBeLessThan(box.x + box.width);
        expect(635).toBeGreaterThan(box.y);
        expect(635).toBeLessThan(box.y + box.height);
      }
      await page.reload();
      await expect(cards).toHaveCount(count + (host === 'Box' ? 3 : 2));
      await expect(picture).toBeInViewport();
      await expect(note).toBeInViewport();
      await expect(preview).toBeVisible();
      await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(96);
      if (host === 'local') await expect(note).toContainText('Picker content');
      await page.screenshot({ path: info.outputPath('imports.png') });
    };
    if (host === 'Box') await withBox(({ origin, boards }) => check(`${origin}/?board=${boards[1]}`));
    else await check('/workbench');
  });
}

test('dragging a group ignores its own children as snap targets', async ({ page, request }) => {
  const childResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Snap child',
      content: 'Grouped child',
      x: 320,
      y: 220,
      width: 320,
      height: 180,
    },
  });
  const child = (await childResponse.json()) as { id: string };

  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Reference',
      content: 'Outside group',
      x: 1400,
      y: 220,
      width: 320,
      height: 180,
    },
  });

  const groupResponse = await request.post('/api/canvas/group', {
    data: {
      title: 'Snap Group',
      childIds: [child.id],
      x: 280,
      y: 148,
      width: 840,
      height: 312,
    },
  });
  const group = (await groupResponse.json()) as { id: string };

  await page.goto('/workbench');

  const groupNode = page.locator('.canvas-node.group-node').filter({ hasText: 'Snap Group' });
  const childNode = page.locator('.canvas-node:not(.group-node)').filter({ hasText: 'Snap child' });

  await dragNodeTitlebar(page, groupNode, 36, 0);

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      const nextGroup = state.nodes.find((node) => node.id === group.id);
      const nextChild = state.nodes.find((node) => node.id === child.id);
      return JSON.stringify({
        groupX: nextGroup?.position.x,
        childX: nextChild?.position.x,
      });
    })
    .toBe(
      JSON.stringify({
        groupX: 316,
        childX: 356,
      }),
    );
});

test('dragging a grouped child ignores its own parent frame as a snap target', async ({ page, request }) => {
  const childResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Snap child',
      content: 'Grouped child',
      x: 320,
      y: 220,
      width: 320,
      height: 180,
    },
  });
  const child = (await childResponse.json()) as { id: string };

  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Reference',
      content: 'Outside group',
      x: 1400,
      y: 220,
      width: 320,
      height: 180,
    },
  });

  await request.post('/api/canvas/group', {
    data: {
      title: 'Snap Group',
      childIds: [child.id],
      x: 280,
      y: 148,
      width: 840,
      height: 312,
    },
  });

  await page.goto('/workbench');
  const childNode = page.locator('.canvas-node:not(.group-node)').filter({ hasText: 'Snap child' });

  await dragNodeTitlebar(page, childNode, -36, 0);

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      const nextChild = state.nodes.find((node) => node.id === child.id);
      return nextChild?.position.x;
    })
    .toBe(284);
});

test('dragging a node does not select text', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Blue overlay drag guard',
      content: 'Drag me without selecting text.',
      x: 420,
      y: 260,
      width: 420,
      height: 220,
    },
  });

  await page.goto('/workbench');

  const node = page.locator('.canvas-node').filter({ hasText: 'Blue overlay drag guard' });
  await expect(node).toHaveCount(1);

  const titlebar = node.locator('.node-titlebar');
  const box = await titlebar.boundingBox();
  if (!box) throw new Error('Node titlebar is not visible for dragging.');
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await expect
    .poll(async () => page.locator('html').evaluate((html) => html.classList.contains('is-node-dragging')))
    .toBe(true);
  await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');

  await page.mouse.move(startX + 80, startY + 50, { steps: 6 });
  await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');
  await page.mouse.up();
  await expect
    .poll(async () => page.locator('html').evaluate((html) => html.classList.contains('is-node-dragging')))
    .toBe(false);
});

test('keeps the browser, pinned context, and agent-driven canvas mutations in sync', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Roundtrip seed',
      content: 'Human-curated context',
      x: 640,
      y: 260,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await page.goto('/workbench');

  const seededNode = page.locator('.canvas-node').filter({ hasText: 'Roundtrip seed' });
  await expect(seededNode).toHaveCount(1);

  await seededNode.locator('.ctx-pin-btn').click();
  await expect(page.getByTestId('context-chip')).toContainText('1 card');

  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/pinned-context');
      const pinned = (await response.json()) as { count: number; nodeIds: string[] };
      return `${pinned.count}:${pinned.nodeIds.join(',')}`;
    })
    .toBe(`1:${created.id}`);

  const agentCreateResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Agent reply node',
      content: `Derived from ${created.id}`,
      x: 980,
      y: 260,
    },
  });
  const agentCreated = (await agentCreateResponse.json()) as { id: string };

  const agentNode = page.locator('.canvas-node').filter({ hasText: 'Agent reply node' });
  await expect(agentNode).toHaveCount(1);

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.some((node) => node.id === agentCreated.id && node.data.title === 'Agent reply node');
    })
    .toBe(true);

  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/pinned-context');
      const pinned = (await response.json()) as { count: number; nodeIds: string[] };
      return `${pinned.count}:${pinned.nodeIds.join(',')}`;
    })
    .toBe(`1:${created.id}`);
});

test('core canvas API workflows stay synchronized with the browser', async ({ page, request }) => {
  const batchResponse = await request.post('/api/canvas/batch', {
    data: {
      operations: [
        {
          op: 'node.add',
          assign: 'alpha',
          args: {
            type: 'markdown',
            title: 'Workflow Alpha',
            content: 'Alpha searchable body',
            x: 120,
            y: 160,
            width: 360,
            height: 220,
          },
        },
        {
          op: 'node.add',
          assign: 'beta',
          args: {
            type: 'markdown',
            title: 'Workflow Beta',
            content: 'Beta linked body',
            x: 660,
            y: 160,
            width: 360,
            height: 220,
          },
        },
        {
          op: 'edge.add',
          args: {
            from: '$alpha.id',
            to: '$beta.id',
            type: 'flow',
            label: 'workflow edge',
            animated: true,
          },
        },
        {
          op: 'pin.set',
          args: { nodeIds: ['$alpha.id'] },
        },
        {
          op: 'snapshot.save',
          assign: 'baseline',
          args: { name: 'workflow-baseline' },
        },
      ],
    },
  });
  expect(batchResponse.ok()).toBe(true);
  const batch = (await batchResponse.json()) as {
    ok: boolean;
    refs: {
      alpha: { id: string };
      beta: { id: string };
      baseline: { snapshot: { id: string } };
    };
  };
  expect(batch.ok).toBe(true);

  await page.goto('/workbench');
  const alphaNode = page.locator('.canvas-node').filter({ hasText: 'Workflow Alpha' });
  const betaNode = page.locator('.canvas-node').filter({ hasText: 'Workflow Beta' });
  await expect(alphaNode).toHaveCount(1);
  await expect(betaNode).toHaveCount(1);
  await expect(page.getByText('workflow edge')).toBeVisible();
  await expect(page.getByTestId('context-chip')).toContainText('1 card');

  const search = await request.get('/api/canvas/search?q=searchable');
  const searchBody = (await search.json()) as { results: Array<{ id: string; title?: string }> };
  expect(searchBody.results.map((result) => result.id)).toContain(batch.refs.alpha.id);

  const pinned = await request.get('/api/canvas/pinned-context');
  const pinnedBody = (await pinned.json()) as { count: number; nodeIds: string[] };
  expect(pinnedBody.count).toBe(1);
  expect(pinnedBody.nodeIds).toEqual([batch.refs.alpha.id]);

  const spatial = await request.get('/api/canvas/spatial-context');
  const spatialBody = (await spatial.json()) as {
    pinnedNeighborhoods?: Array<{ pinnedNodeId: string; nearbyNodes?: Array<{ id: string }> }>;
  };
  expect(spatialBody.pinnedNeighborhoods?.some((entry) => entry.pinnedNodeId === batch.refs.alpha.id)).toBe(true);

  const axFocus = await request.post('/api/canvas/ax/focus', {
    data: { nodeIds: [batch.refs.beta.id], source: 'codex' },
  });
  expect(axFocus.ok()).toBe(true);
  await expect
    .poll(async () => {
      const ax = await request.get('/api/canvas/ax');
      const body = (await ax.json()) as { state?: { focus?: { nodeIds?: string[]; source?: string } } };
      return {
        nodeIds: body.state?.focus?.nodeIds,
        source: body.state?.focus?.source,
      };
    })
    .toEqual({ nodeIds: [batch.refs.beta.id], source: 'codex' });

  // Focus marks the node active before its animation commits the viewport.
  // Finish that history entry before creating the later undo target.
  const focusCommitted = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/canvas/viewport') &&
      response.request().method() === 'POST' &&
      typeof response.request().postDataJSON().x === 'number',
  );
  await request.post('/api/canvas/focus', {
    data: { id: batch.refs.beta.id },
  });
  await expect(betaNode).toHaveClass(/active/);
  expect((await focusCommitted).ok()).toBe(true);

  const beforeArrange = await currentCanvasState(request);
  const beforeAlpha = beforeArrange.nodes.find((node) => node.id === batch.refs.alpha.id)?.position;
  await request.post('/api/canvas/arrange', { data: { layout: 'column' } });
  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      const alpha = state.nodes.find((node) => node.id === batch.refs.alpha.id);
      return alpha?.position;
    })
    .not.toEqual(beforeAlpha);

  const fitResponse = await request.post('/api/canvas/fit', {
    data: { nodeIds: [batch.refs.alpha.id, batch.refs.beta.id], width: 1440, height: 900, padding: 80 },
  });
  expect(fitResponse.ok()).toBe(true);
  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.length;
    })
    .toBe(2);

  const gammaResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Workflow Gamma',
      content: 'Undo target',
      x: 1200,
      y: 160,
    },
  });
  expect(gammaResponse.ok()).toBe(true);
  const gamma = (await gammaResponse.json()) as { id: string };
  await expect(page.locator('.canvas-node').filter({ hasText: 'Workflow Gamma' })).toHaveCount(1);

  const diffResponse = await request.get(`/api/canvas/snapshots/${batch.refs.baseline.snapshot.id}/diff`);
  const diff = (await diffResponse.json()) as { text: string };
  expect(diff.text).toContain('Workflow Gamma');

  const undoResponse = await request.post('/api/canvas/undo');
  expect(undoResponse.ok()).toBe(true);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Workflow Gamma' })).toHaveCount(0);
  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.some((node) => node.id === gamma.id);
    })
    .toBe(false);

  const redoResponse = await request.post('/api/canvas/redo');
  expect(redoResponse.ok()).toBe(true);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Workflow Gamma' })).toHaveCount(1);

  const historyResponse = await request.get('/api/canvas/history');
  const history = (await historyResponse.json()) as { canUndo: boolean; entries: unknown[]; text: string };
  expect(history.canUndo).toBe(true);
  expect(history.entries.length).toBeGreaterThan(0);
  expect(history.text).toContain('Added markdown node');

  const validateResponse = await request.get('/api/canvas/validate');
  const validation = (await validateResponse.json()) as { ok: boolean };
  expect(validation.ok).toBe(true);
});

test('large cards enter and leave nearby context by their edges, in both the UI and agent brief', async ({
  page,
  request,
}) => {
  const pinResponse = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Large anchor', content: 'Pinned context', x: 0, y: 0, width: 760, height: 600 },
  });
  const pin = (await pinResponse.json()) as { id: string };
  const nearResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Large neighbour',
      content: 'Nearby context',
      x: 940,
      y: 0,
      width: 1000,
      height: 600,
    },
  });
  const near = (await nearResponse.json()) as { id: string };
  await request.post('/api/canvas/context-pins', { data: { nodeIds: [pin.id] } });
  await request.post('/api/canvas/viewport', { data: { x: 280, y: 300, scale: 0.4 } });
  await page.goto('/workbench');
  const anchor = page.locator(`[data-node-id="${pin.id}"]`);
  const neighbour = page.locator(`[data-node-id="${near.id}"]`);
  await expect(neighbour.locator('.node-near-mark')).toContainText('near');
  await neighbour.locator('.node-near-mark').hover();
  await expect(page.locator('.near-hint')).toContainText('Large anchor180 px');
  await page.locator('.near-hint-show').click();
  const boundary = page.locator(`[data-pin-id="${pin.id}"] rect.near-pin-radius`);
  await expect(boundary).toBeAttached();
  await expect(boundary).toHaveAttribute('width', '784');
  await expect(boundary).toHaveAttribute('rx', '240');

  const initialBrief = (await (await request.get('/api/canvas/context')).json()) as {
    cursor: { current: number };
  };
  const nearbyIds = async () => {
    const response = await request.get(`/api/canvas/context?since=${initialBrief.cursor.current}`);
    const brief = (await response.json()) as { entries: Array<{ nodeId?: string; reason: string }> };
    return brief.entries.filter((entry) => entry.reason === 'near').map((entry) => entry.nodeId);
  };
  expect(await nearbyIds()).toEqual([near.id]);

  // Move beyond a 600 px edge gap with a real title drag, then back inside.
  await page.mouse.move(1250, 750);
  const title = await neighbour.locator('.node-title').boundingBox();
  expect(title).not.toBeNull();
  if (!title) throw new Error('Neighbour title is not visible');
  const x = title.x + title.width / 2;
  const y = title.y + title.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 200, y, { steps: 16 });
  await page.mouse.up();
  await expect(neighbour.locator('.node-near-mark')).toHaveCount(0);
  await expect.poll(nearbyIds).toEqual([]);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 16 });
  await page.mouse.up();
  await expect(neighbour.locator('.node-near-mark')).toContainText('near');
  await expect.poll(nearbyIds).toEqual([near.id]);
  await expect(anchor).toHaveClass(/context-pinned/);
});

test('semantic attention layer shows focus and interpretation history', async ({ page, request }) => {
  const bugResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Bug report',
      content: 'Anchor node',
      x: 100,
      y: 220,
      width: 360,
      height: 200,
    },
  });
  const bugNode = (await bugResponse.json()) as { id: string };
  const authResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'file',
      title: 'auth.ts',
      content: 'export const auth = true;',
      x: 1240,
      y: 220,
    },
  });
  const authNode = (await authResponse.json()) as { id: string };

  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let captured!: () => void;
  const pinEcho = new Promise<void>((resolve) => (captured = resolve));
  let held = false;
  await page.route('**/api/workbench/poll?**', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      events: Array<{ event: string; payload: { nodeIds?: string[] } }>;
    };
    if (
      !held &&
      body.events.some((entry) => entry.event === 'context-pins-changed' && entry.payload.nodeIds?.includes(bugNode.id))
    ) {
      held = true;
      captured();
      await gate;
    }
    await route.fulfill({ response });
  });
  try {
    await page.goto('/workbench?transport=poll');

    const bugReport = page.locator('.canvas-node').filter({ hasText: 'Bug report' });
    const authTs = page.locator('.canvas-node').filter({ hasText: 'auth.ts' });
    await expect(bugReport).toHaveCount(1);
    await expect(authTs).toHaveCount(1);

    await bugReport.locator('.ctx-pin-btn').click();
    await pinEcho;

    // Canonical reconciliation must update attention even while the echo is held.
    await expect(page.locator('.attention-toast')).toContainText('Context updated');
    release();
    await page.getByRole('button', { name: /recent updates/i }).click();
    await expect(page.locator('.attention-history')).toContainText('Context updated');
    await expect(bugReport).toHaveClass(/context-pinned/);

    await request.patch(`/api/canvas/node/${authNode.id}`, {
      data: {
        position: { x: 700, y: 240 },
      },
    });

    await expect(page.locator('.attention-history')).toContainText('“auth.ts” is now near “Bug report”');
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('renders webpage node preview content from cached server fetch data', async ({ page, request }) => {
  const missing = await request.post('/api/canvas/node', { data: { type: 'mcp-app', title: 'Missing viewer' } });
  expect(missing.status()).toBe(400);
  await request.post('/api/canvas/node', {
    data: {
      type: 'webpage',
      title: 'Previewed page',
      data: {
        url: 'https://example.com/preview',
        description: 'Visible webpage preview',
        pageTitle: 'Previewed page',
        excerpt: 'This cached webpage preview text is visible on the canvas.',
        content: 'This cached webpage preview text is visible on the canvas.',
        status: 'ready',
      },
      x: 640,
      y: 260,
      width: 520,
      height: 420,
    },
  });

  await page.goto('/workbench');

  const webpageNode = page.locator('.canvas-node').filter({ hasText: 'Previewed page' });
  await expect(webpageNode).toHaveCount(1);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Missing viewer' })).toHaveCount(0);
  await expect(webpageNode).toContainText('Visible webpage preview');
  await expect(webpageNode).toContainText('This cached webpage preview text is visible on the canvas.');
  await expect(webpageNode.getByRole('button', { name: 'Refresh' })).toBeVisible();
});

test('interactive card sliders keep focus and save the final drag position', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'Team vote',
      content:
        '<script type="application/pmx+json">{"version":1,"key":"rating","scope":"poll","prompt":"Confidence","max":100}</script>',
      x: 120,
      y: 100,
    },
  });
  await page.goto('/workbench');
  const slider = page.getByRole('slider', { name: 'Confidence' });
  await slider.focus();
  for (const [action, value] of Object.entries({ keys: 5, drag: 50, click: 100 })) {
    // Hold the first write until the gesture finishes, regardless of server speed.
    const pending = Promise.withResolvers<void>();
    await page.route('**/api/canvas/card-app', async (route) => {
      if (route.request().postDataJSON().command.change) await pending.promise;
      await route.continue();
    });
    if (action === 'keys') {
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    } else {
      const { x, y, width, height } = (await slider.boundingBox())!;
      const middle = y + height / 2;
      if (action === 'drag') {
        await slider.press('Home');
        await expect(slider).toHaveValue('0');
        await page.mouse.move(x + 8, middle);
        await page.mouse.down();
        await page.mouse.move(x + width / 2, middle, { steps: 20 });
        await page.mouse.up();
      } else await page.mouse.click(x + width - 2, middle);
    }
    await expect(slider).toBeFocused();
    await expect(slider).toHaveValue(String(value));
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/canvas/card-app') &&
        response.request().postDataJSON().command.change?.value === value &&
        response.ok(),
    );
    pending.resolve();
    await saved;
    await page.unroute('**/api/canvas/card-app');
    await page.reload();
    await expect(slider).toHaveValue(String(value));
    await expect(page.locator('[data-card-app]').getByText(`${value}: 1`, { exact: true })).toBeVisible();
  }
});

test('standalone PMX scripts accept equivalent HTML quoting and explain invalid definitions', async ({
  page,
  request,
}) => {
  const poll = `<script type = 'application/pmx+json'>{"version":1,"key":"wood","scope":"poll","prompt":"Cladding?","options":["Cedar","Larch"]}</script>`;
  for (const [i, content] of [poll, poll.replace('"poll"', '"vote"'), `<p>Ordinary HTML</p>${poll}`].entries()) {
    const response = await request.post('/api/canvas/node', {
      data: { type: 'html', title: `Example ${i}`, content, x: 80 + i * 440, y: 100, width: 420, height: 340 },
    });
    expect(response.ok()).toBe(true);
  }
  await page.goto('/workbench');
  const app = page.locator('[data-card-app]');
  await app.getByRole('button', { name: 'Larch · 0' }).click();
  const selected = app.getByRole('button', { name: '✓ Larch · 1', pressed: true });
  await expect(selected).toBeVisible();
  await page.reload();
  await expect(selected).toBeVisible();
  await expect(page.getByText('Invalid interactive card. Check the PMX JSON definition.')).toBeVisible();
  await expect(page.frameLocator('.canvas-node iframe').getByText('Ordinary HTML')).toBeVisible();
});

test('overflowing interactive cards scroll without moving the board and allow modified zoom', async ({
  page,
  request,
}) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'Team confidence',
      content:
        '<script type="application/pmx+json">{"version":1,"key":"vote","scope":"sealed","prompt":"Ready?","options":["Yes","No"]}</script>',
      x: 120,
      y: 100,
      width: 420,
      height: 160,
      strictSize: true,
    },
  });
  await page.goto('/workbench');
  const app = page.locator('[data-card-app]');
  await expect(app).toContainText('Ready?');
  await app.hover();
  const before = await renderedCamera(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => app.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await renderedCamera(page)).toEqual(before);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 120);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await renderedCamera(page)).scale).toBeLessThan(before.scale);
});

test('renders html nodes from server state in the workbench', async ({ page, request }, info) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'HTML render target',
      html: '<main><h1>HTML render sentinel</h1><p>Sandboxed iframe content</p></main>',
      x: 640,
      y: 260,
      width: 520,
      height: 360,
    },
  });

  await page.goto('/workbench');

  const htmlNode = page.locator('.canvas-node').filter({ hasText: 'HTML render target' });
  await expect(htmlNode).toHaveCount(1);
  await expect(htmlNode).toHaveAttribute('data-node-type', 'html');
  await expect(htmlNode.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(htmlNode.locator('iframe')).not.toHaveAttribute('sandbox', /allow-same-origin/);
  await expect(htmlNode.frameLocator('iframe').getByText('HTML render sentinel')).toBeVisible();

  await htmlNode.getByLabel('Expand (focus mode)').click();
  const overlay = page.locator('.expanded-overlay-panel');
  await expect(overlay).toBeVisible();
  await expect(overlay.getByRole('button', { name: 'Present' })).toHaveCount(0);
  await expect(overlay.getByRole('button', { name: 'Open in tab', exact: true })).toHaveCount(1);
  await expect(overlay.getByRole('button', { name: 'Open in system browser' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('expanded-control-icons.png') });
  await page.locator('.expanded-close').click();
});

test('opens an html node as a standalone site with the current theme', async ({ page, context, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'Open As Site Target',
      html: '<main><h1>Standalone surface render</h1></main>',
      x: 640,
      y: 260,
      width: 520,
      height: 360,
    },
  });

  await request.post('/api/canvas/theme', {
    data: { theme: 'daylight' },
  });

  await page.goto('/workbench');
  const htmlNode = page.locator('.canvas-node').filter({ hasText: 'Open As Site Target' });
  await expect(htmlNode).toHaveCount(1);

  // Aim at the header rather than the asynchronously loading iframe.
  await htmlNode.locator('.node-titlebar').hover();
  await htmlNode.getByRole('button', { name: 'More actions' }).click();
  const openButton = page.locator('.context-menu-item').filter({ hasText: 'Open in new tab' });
  await expect(openButton).toHaveCount(1);
  await expect(htmlNode.getByLabel('Open in system browser')).toHaveCount(0);

  // Contract (0.4.2 semantics): "Open as site" FIRST asks the server to open
  // the user's system browser via /api/canvas/open-external. This suite runs
  // with PMX_CANVAS_DISABLE_BROWSER_OPEN=1, so the server reports opened:false
  // and the documented window.open fallback produces the popup we assert on.
  // (In a normal run the system browser opens and no Playwright page appears.)
  const openExternalRequest = page.waitForResponse('**/api/canvas/open-external');
  const popupPromise = context.waitForEvent('page');
  await openButton.click();
  const openExternal = await openExternalRequest;
  const openExternalBody = (await openExternal.json()) as { opened?: boolean };
  expect(openExternalBody.opened).toBe(false);
  const popup = await popupPromise;

  // Same stable surface URL the in-canvas iframe loads — one render path.
  await expect(popup).toHaveURL(/\/api\/canvas\/surface\/.*theme=daylight/);
  await expect(popup.locator('html')).toHaveAttribute('data-theme', 'daylight');
  await expect(popup.getByText('Standalone surface render')).toBeVisible();
  await popup.close();
});

test('html bridge: an opted-in html node emits an AX interaction via window.PMX_AX', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'AX bridge html',
      html: "<main><h1>Bridge</h1><button onclick=\"window.PMX_AX.emit('ax.work.create', { title: 'from-html-bridge' })\">emit</button></main>",
      data: { axCapabilities: { enabled: true, allowed: ['ax.work.create'] } },
      x: 640,
      y: 260,
      width: 520,
      height: 360,
    },
  });
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX bridge html' });
  await expect(node).toHaveCount(1);
  // As in the ack test below, use keyboard activation: an early Chromium
  // pointer click can hit the parent IFRAME rather than this surface's BUTTON.
  await node.frameLocator('iframe').getByRole('button', { name: 'emit' }).press('Enter');

  await expect
    .poll(async () => {
      const ax = await request.get('/api/canvas/ax');
      const body = (await ax.json()) as { state?: { workItems?: Array<{ title: string }> } };
      return (body.state?.workItems ?? []).some((w) => w.title === 'from-html-bridge');
    })
    .toBe(true);
});

for (const iframeMode of ['src', 'srcdoc'] as const) {
  test(`html bridge: mounted capability changes rebootstrap the ${iframeMode} surface`, async ({ page, request }) => {
    const created = await request.post('/api/canvas/node', {
      data: {
        type: 'html',
        title: `AX capability lifecycle ${iframeMode}`,
        html: '<input aria-label="draft"><button onclick="go()">Create work</button><output id="ack">idle</output><script>window.__boot=Math.random();async function go(){const r=window.PMX_AX?await window.PMX_AX.emit("ax.work.create",{title:document.querySelector("input").value}):null;document.getElementById("ack").textContent=r?(r.ok?"accepted":"denied"):"unavailable"}</script>',
        data: { axCapabilities: { enabled: false } },
        x: 640,
        y: 260,
        width: 520,
        height: 360,
      },
    });
    const nodeId = ((await created.json()) as { id: string }).id;
    await page.goto(`/workbench?iframe-mode=${iframeMode}`);
    const node = page.locator('.canvas-node').filter({ hasText: `AX capability lifecycle ${iframeMode}` });
    // During reload the inert replacement sits behind the active document.
    const frame = node.frameLocator('iframe:not([inert])');
    const draft = frame.getByRole('textbox', { name: 'draft' });
    await expect(draft).toBeVisible();
    const hasAxBridge = () => frame.locator('body').evaluate(() => 'PMX_AX' in window);
    await expect.poll(hasAxBridge).toBe(false);
    const workTitles = async () => {
      const ax = await (await request.get('/api/canvas/ax')).json();
      return ax.state.workItems.map((item: { title: string }) => item.title).sort();
    };
    const createWork = async (title: string, ack: string, expectedTitles: string[]) => {
      // Distinct titles avoid the server's 2.5-second duplicate-submit window.
      await draft.fill(title);
      await frame.getByRole('button', { name: 'Create work' }).press('Enter');
      await expect(frame.locator('#ack')).toHaveText(ack);
      expect(await workTitles()).toEqual(expectedTitles);
    };

    let boot = await frame.locator('body').evaluate(() => (window as Window & { __boot?: number }).__boot);
    const updateCapabilities = async (axCapabilities: { enabled: boolean; allowed?: string[] }) => {
      await draft.fill('unsaved draft');
      const response = await request.patch(`/api/canvas/node/${nodeId}`, { data: { axCapabilities } });
      expect(response.ok()).toBe(true);
      await expect(draft).toHaveValue('');
      await expect
        .poll(() => frame.locator('body').evaluate(() => (window as Window & { __boot?: number }).__boot))
        .not.toBe(boot);
      boot = await frame.locator('body').evaluate(() => (window as Window & { __boot?: number }).__boot);
    };

    await updateCapabilities({ enabled: true, allowed: ['ax.work.create'] });
    await expect.poll(hasAxBridge).toBe(true);
    await createWork('first enabled work', 'accepted', ['first enabled work']);
    await updateCapabilities({ enabled: false });
    await expect.poll(hasAxBridge).toBe(false);
    await createWork('disabled work', 'unavailable', ['first enabled work']);
    await updateCapabilities({ enabled: true, allowed: ['ax.event.record'] });
    await expect.poll(hasAxBridge).toBe(true);
    await createWork('disallowed work', 'denied', ['first enabled work']);
    await updateCapabilities({ enabled: true, allowed: ['ax.work.create'] });
    await expect.poll(hasAxBridge).toBe(true);
    await createWork('re-enabled work', 'accepted', ['first enabled work', 're-enabled work']);
  });
}

test('html bridge: window.PMX_AX.emit resolves with the result so the surface can self-confirm (#55)', async ({
  page,
  request,
}) => {
  // The surface awaits emit() and flips a status label on the ack — the built-in
  // confirmation that fixes "clicks look like nothing happened".
  const html =
    '<main><button onclick="go()">emit</button><span id="st">idle</span>' +
    '<script>async function go(){var r=await window.PMX_AX.emit("ax.work.create",{title:"ack-confirmed"});' +
    'document.getElementById("st").textContent=r&&r.ok?"queued OK":"failed";}</script></main>';
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'AX ack html',
      html,
      data: { axCapabilities: { enabled: true, allowed: ['ax.work.create'] } },
      x: 640,
      y: 260,
      width: 520,
      height: 360,
    },
  });
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX ack html' });
  await expect(node).toHaveCount(1);
  const frame = node.frameLocator('iframe');
  // Exercise the button's click handler via keyboard activation. Chromium can
  // route an early pointer click to the outer iframe before its compositor
  // hit-test data is ready, even though Playwright reports the button stable.
  await frame.getByRole('button', { name: 'emit' }).press('Enter');
  // The promise resolved with { ok: true } via the parent's ack postMessage.
  await expect(frame.locator('#st')).toHaveText('queued OK');
});

test('html bridge: a panel cannot steer, even on the human’s own key press', async ({ page, request }) => {
  const tag = `html-steer-${Date.now()}`;
  // Panel script chooses the text, so a human click inside it is no proof of what they meant to send.
  const html =
    '<main><button onclick="send()">Send</button><span id="st">idle</span>' +
    '<script>async function send(){var r=await window.PMX_AX.emit("ax.steer",{message:' +
    `"${tag}"` +
    '});document.getElementById("st").textContent=r&&r.ok?"sent":"refused:"+(r&&r.code);}</script></main>';
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'AX steer html',
      html,
      // Opt-in cannot widen the html ceiling, which has no steering; the other grant keeps the bridge installed.
      data: { axCapabilities: { enabled: true, allowed: ['ax.steer', 'ax.event.record'] } },
      x: 640,
      y: 260,
      width: 520,
      height: 360,
    },
  });
  await page.goto('/workbench');
  const frame = page.locator('.canvas-node').filter({ hasText: 'AX steer html' }).frameLocator('iframe');
  await expect.poll(() => frame.locator('body').evaluate(() => 'PMX_AX' in window)).toBe(true);
  await frame.getByRole('button', { name: 'Send' }).press('Enter');
  await expect(frame.locator('#st')).toHaveText('refused:not-allowed');
  const timeline = (await (await request.get('/api/canvas/ax/timeline?limit=200')).json()) as {
    steering: Array<{ message: string }>;
  };
  expect(timeline.steering.some((row) => row.message === tag)).toBe(false);
});

test('ext-app bridge: window.PMX_AX.emit resolves with the result so the app can self-confirm (#55)', async ({
  page,
  request,
}) => {
  const html =
    '<main><button onclick="go()">emit</button><span id="st">idle</span>' +
    '<script>async function go(){var r=await window.PMX_AX.emit("ax.work.create",{title:"ack-confirmed-ext-app"});' +
    'document.getElementById("st").textContent=r&&r.ok?"queued OK":"failed";}</script></main>';
  await request.post('/api/canvas/node', {
    data: {
      type: 'mcp-app',
      title: 'AX ack ext app',
      data: {
        mode: 'ext-app',
        html,
        axCapabilities: { enabled: true, allowed: ['ax.work.create'] },
        sessionStatus: 'ready',
      },
      x: 640,
      y: 260,
      width: 520,
      height: 360,
    },
  });
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX ack ext app' });
  await expect(node).toHaveCount(1);
  await expect(node.locator('.viewer-fallback')).toHaveCount(0);
  await node.getByLabel('Open full view to edit').click();
  const expandedNode = page.locator('.expanded-overlay-panel').filter({ hasText: 'AX ack ext app' });
  await expect(expandedNode).toHaveCount(1);
  const frame = expandedNode.frameLocator('iframe');
  // Same early iframe pointer-routing race as the HTML bridge tests above.
  await frame.getByRole('button', { name: 'emit' }).press('Enter');
  await expect(frame.locator('#st')).toHaveText('queued OK');
});

test('ext-app previews share card stacking, pan input and presentation visibility', async ({ page, request }) => {
  const app = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'mcp-app',
        title: 'Stacked app',
        x: 100,
        y: 100,
        width: 440,
        height: 320,
        data: {
          mode: 'ext-app',
          html: '<p>Preview body</p><input value="Draft survives">',
          sessionStatus: 'ready',
          userResized: true,
        },
      },
    })
  ).json();
  const note = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Stacked note',
        content: 'Native card above app',
        x: 350,
        y: 190,
        width: 360,
        height: 230,
      },
    })
  ).json();
  await request.post('/api/canvas/update', {
    data: {
      updates: [
        { id: app.id, zIndex: 100 },
        { id: note.id, zIndex: 101 },
      ],
    },
  });
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench?transport=sse');
  const appCard = page.locator(`[data-node-id="${app.id}"]`);
  const noteCard = page.locator(`[data-node-id="${note.id}"]`);
  await expect(page.frameLocator('iframe.ext-app-frame').getByText('Preview body')).toBeVisible();
  const topCard = () =>
    noteCard.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return document
        .elementFromPoint(rect.x + 30, rect.y + 80)
        ?.closest('[data-node-id]')
        ?.getAttribute('data-node-id');
    });
  await expect.poll(topCard).toBe(note.id);
  await appCard.locator('.node-title').click();
  await expect.poll(topCard).toBe(app.id);
  const noteBox = (await noteCard.boundingBox())!;
  await page.mouse.click(noteBox.x + 240, noteBox.y + 14);
  await expect.poll(topCard).toBe(note.id);
  const box = (await appCard.boundingBox())!;
  await page.mouse.move(box.x + 80, box.y + 120);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await appCard.boundingBox())!.width).toBeGreaterThan(box.width);
  const before = (await appCard.boundingBox())!;
  await page.keyboard.down(' ');
  await page.mouse.move(before.x + 80, before.y + 120);
  await page.mouse.down();
  await page.mouse.move(before.x + 140, before.y + 150, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up(' ');
  await expect.poll(async () => Math.round((await appCard.boundingBox())!.x - before.x)).toBe(60);
  await expect(page.locator('.expanded-overlay-panel')).toHaveCount(0);
  await page.getByRole('button', { name: 'Present', exact: true }).click();
  await expect(page.locator('.app-shell')).toHaveClass(/is-presenting/);
  await expect(page.frameLocator('iframe.ext-app-frame').getByText('Preview body')).toBeVisible();
});

test('ext-app bootstrap delivers input without initialized and camera changes keep its document', async ({
  page,
  request,
}) => {
  const html = `<input value="initial"><p id="result">Waiting</p><script>
    window.addEventListener('message', (event) => {
      if(event.source !== parent) return;
      if(event.data.method === 'ui/notifications/tool-input') document.querySelector('#result').textContent = event.data.params.arguments.message;
    });
    </script>`;
  const { id } = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'mcp-app',
        title: 'Bootstrap app',
        x: -80,
        y: 60,
        width: 440,
        height: 320,
        data: {
          mode: 'ext-app',
          html,
          toolInput: { message: 'Input delivered' },
          sessionStatus: 'ready',
          userResized: true,
        },
      },
    })
  ).json();
  await request.post('/api/canvas/viewport', { data: { x: 160, y: 40, scale: 1 } });
  await page.goto('/workbench?transport=sse');
  const card = page.locator(`[data-node-id="${id}"]`);
  const frame = page.frameLocator('iframe.ext-app-frame');
  await expect(frame.locator('#result')).toHaveText('Input delivered');
  await expect(card.locator('.viewer-fallback')).toHaveCount(0);
  await frame.locator('input').evaluate((input) => {
    input.value = 'Draft retained';
  });
  const original = await page.locator('iframe.ext-app-frame').elementHandle();
  for (const scale of [0.41, 1.5, 2, 1]) {
    await request.post('/api/canvas/viewport', { data: { x: 220, y: 80, scale } });
    await expect.poll(async () => (await card.boundingBox())!.width).toBeCloseTo(480 * scale, 1);
    await expect(frame.locator('input')).toHaveValue('Draft retained');
    expect(
      await page.locator('iframe.ext-app-frame').evaluate((current, previous) => current === previous, original),
    ).toBe(true);
    const area = (await page.locator('.canvas-viewport').boundingBox())!;
    expect((await card.boundingBox())!.x).toBeCloseTo(area.x + 220 - 80 * scale, 1);
  }
  const saved = await (await request.get(`/api/canvas/node/${id}`)).json();
  expect(saved.position).toEqual({ x: -80, y: 60 });
  expect(saved.size).toEqual({ width: 480, height: 320 });
});

test('#61: hosted ext-app nodes are not openable as a standalone site', async ({ page, request }) => {
  const created = await request.post('/api/canvas/node', {
    data: {
      type: 'mcp-app',
      title: 'Ext app no open-as-site',
      data: { mode: 'ext-app', html: '<main><h1>Hosted App</h1></main>', sessionStatus: 'ready' },
      x: 360,
      y: 200,
      width: 480,
      height: 320,
    },
  });
  const id = ((await created.json()) as { id: string }).id;
  expect(id).toBeTruthy();

  // Server: the standalone surface route refuses cleanly (404), instead of serving
  // the live MCP-app shell that errored with `-32601` (report #61).
  const surface = await request.get(`/api/canvas/surface/${id}`, { maxRedirects: 0 });
  expect(surface.status()).toBe(404);

  // Client: the node's ⋯ menu offers NO "Open in new tab".
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'Ext app no open-as-site' });
  await expect(node).toHaveCount(1);
  await node.locator('.node-titlebar').hover();
  await node.getByRole('button', { name: 'More actions' }).click();
  await expect(page.locator('.context-menu-item').filter({ hasText: 'Collapse' })).toBeVisible();
  await expect(page.locator('.context-menu-item').filter({ hasText: 'Open in new tab' })).toHaveCount(0);
});

test('#63: node context menu pins to the human-curated context set (primary "Pin as context")', async ({
  page,
  request,
}) => {
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Ctx pin target', content: '# pin me', x: 360, y: 220 },
  });
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'Ctx pin target' });
  await expect(node).toHaveCount(1);

  await node.locator('.node-titlebar').dblclick({ button: 'left' });
  const menu = page.locator('.context-menu');
  await expect(menu.locator('.context-menu-item').filter({ hasText: 'Pin as context' })).toBeVisible();
  // The arrange-lock item is renamed off the word "Pin" so it no longer collides.
  await expect(menu.locator('.context-menu-item').filter({ hasText: 'Lock position' })).toBeVisible();

  await menu.locator('.context-menu-item').filter({ hasText: 'Pin as context' }).click();
  // The node's context-pin indicator becomes active (same signal that drives the count).
  await expect(node.locator('.ctx-pin-btn.ctx-pin-active')).toBeVisible();
});

test('#64: status nodes expose the standard remove (×) control', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'status',
      title: 'Removable status',
      data: { title: 'Removable status', status: 'success', message: 'done' },
      x: 360,
      y: 220,
    },
  });
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'Removable status' });
  await expect(node).toHaveCount(1);

  await node.hover();
  const remove = node.locator('.node-titlebar').getByRole('button', { name: 'Remove card', exact: true });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(node).toHaveCount(0);
});

test('json-render compatibility: bound forms, nested repeats, watchers and chained AX parameters', async ({
  page,
  request,
}) => {
  const response = await request.post('/api/canvas/json-render', {
    data: {
      title: 'json-render compatibility',
      x: 160,
      y: 100,
      width: 700,
      height: 650,
      spec: {
        root: 'root',
        state: {
          title: 'Initial task',
          changed: 'untouched',
          teams: [
            { id: 'a', tasks: [{ title: 'Alpha' }, { title: 'Beta' }] },
            { id: 'b', tasks: [{ title: 'Gamma' }] },
          ],
        },
        elements: {
          root: {
            type: 'Stack',
            props: { direction: 'vertical', gap: 'md' },
            children: ['input', 'echo', 'changed', 'teams', 'button'],
            watch: { '/title': { action: 'setState', params: { statePath: '/changed', value: 'edited' } } },
          },
          input: { type: 'Input', props: { label: 'Task title', name: 'task-title', value: { $bindState: '/title' } } },
          echo: { type: 'Text', props: { text: { $state: '/title' } } },
          changed: { type: 'Text', props: { text: { $state: '/changed' } } },
          teams: { type: 'Stack', props: {}, repeat: { statePath: '/teams', key: 'id' }, children: ['tasks'] },
          tasks: {
            type: 'Stack',
            props: {},
            repeat: { statePath: { $item: 'tasks' }, key: 'title' },
            children: ['task'],
          },
          task: { type: 'Text', props: { text: { $item: 'title' } } },
          button: {
            type: 'Button',
            props: { label: 'Create chained task', variant: 'primary' },
            on: {
              press: {
                action: 'ax.work.create',
                params: { title: 'First browser task' },
                onSuccess: { action: 'ax.work.create', params: { title: { $state: '/title' } } },
              },
            },
          },
        },
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  await page.goto('/workbench');
  const frame = page.locator('.canvas-node').filter({ hasText: 'json-render compatibility' }).frameLocator('iframe');
  await expect(frame.getByLabel('Task title')).toHaveValue('Initial task');
  await expect(frame.getByText('untouched', { exact: true })).toBeVisible();
  for (const label of ['Alpha', 'Beta', 'Gamma']) await expect(frame.getByText(label, { exact: true })).toHaveCount(1);
  await frame.getByLabel('Task title').fill('Chained browser task');
  await expect(frame.getByText('Chained browser task', { exact: true })).toBeVisible();
  await expect(frame.getByText('edited', { exact: true })).toBeVisible();
  await frame.getByRole('button', { name: 'Create chained task' }).click();
  await expect
    .poll(async () => {
      const body = await (await request.get('/api/canvas/ax')).json();
      return body.state.workItems.some((item: { title: string }) => item.title === 'Chained browser task');
    })
    .toBe(true);
});

test('HTML cards sized to their viewport keep their height while taller content still fits', async ({
  page,
  request,
}, testInfo) => {
  const cards = {
    'Full height page': '<main style="height:100vh;background:teal">Scene</main>',
    'Scripted canvas': `<canvas></canvas><script>
      const canvas = document.querySelector('canvas');
      const fit = () => { canvas.width = innerWidth; canvas.height = innerHeight; canvas.getContext('2d').fillRect(0, 0, innerWidth, innerHeight); };
      addEventListener('resize', fit); fit();
    </script>`,
    'Long page': '<main style="height:700px;background:purple">Report</main>',
  };
  const ids: Record<string, string> = {};
  for (const [index, [title, html]] of Object.entries(cards).entries()) {
    const response = await request.post('/api/canvas/node', {
      data: { type: 'html', title, html, x: 40 + index * 440, y: 60, width: 420, height: 320 },
    });
    expect(response.ok()).toBe(true);
    ids[title] = (await response.json()).id;
  }
  const height = async (title: string) =>
    (await (await request.get(`/api/canvas/node/${ids[title]}`)).json()).size.height;
  const created = await height('Full height page');
  let fitted: number | undefined;
  for (const visit of ['first', 'reload']) {
    if (visit === 'first') await page.goto('/workbench');
    else await page.reload();
    await expect.poll(() => height('Long page')).toBeGreaterThan(700);
    // Each repeat of the old loop took under a second.
    await page.waitForTimeout(3000);
    for (const title of ['Full height page', 'Scripted canvas']) {
      expect(await height(title)).toBe(created);
      const card = page.locator('.canvas-node').filter({ hasText: title });
      expect((await card.boundingBox())?.height).toBeCloseTo(created, 0);
      // The frame alone tries the taller size; it must return to the card's.
      const frame = (await card.locator('iframe').boundingBox())!;
      const body = (await card.locator('.mcp-app-frame-stack').boundingBox())!;
      expect(frame.height).toBeCloseTo(body.height, 0);
    }
    fitted ??= await height('Long page');
    expect(fitted).toBeLessThan(800);
    expect(await height('Long page')).toBe(fitted);
  }
  await page.screenshot({ path: testInfo.outputPath('viewport-cards.png') });
});

test('json-render Card slots grow with repeated content and clear neighboring cards', async ({
  page,
  request,
}, testInfo) => {
  const response = await request.post('/api/canvas/json-render', {
    data: {
      title: 'Slotted task card',
      x: 100,
      y: 70,
      width: 560,
      height: 340,
      spec: {
        root: 'card',
        state: { tasks: [{ title: 'First task' }] },
        elements: {
          card: {
            type: 'Card',
            props: { title: 'Replaced heading' },
            children: ['list'],
            slots: { header: ['heading'], footer: ['more'] },
          },
          heading: { type: 'Heading', props: { text: 'Release checklist' } },
          list: { type: 'Stack', props: { gap: 'md' }, repeat: { statePath: '/tasks' }, children: ['row'] },
          row: { type: 'Text', props: { text: { $item: 'title' } } },
          more: {
            type: 'Button',
            props: { label: 'Load checklist', variant: 'primary' },
            on: {
              press: {
                action: 'setState',
                params: {
                  statePath: '/tasks',
                  value: Array.from({ length: 16 }, (_, i) => ({ title: `Checklist item ${i + 1}` })),
                },
              },
            },
          },
        },
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = await response.json();
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'Slotted task card' });
  const frame = node.frameLocator('iframe:not([inert])');
  await expect(frame.locator('[data-pmx-card-slot="header"]')).toHaveText('Release checklist');
  await expect(frame.getByText('Replaced heading')).toHaveCount(0);
  await expect(frame.locator('[data-pmx-card-slot="footer"] button')).toHaveText('Load checklist');
  const readNode = async () => await (await request.get(`/api/canvas/node/${id}`)).json();
  // Wait for the initial measurement to settle before placing a neighbor below it.
  await page.waitForTimeout(1200);
  const before = await readNode();
  // A full-width viewer has no outer body padding. Counting the old padding
  // makes each viewport-height report grow the card again, even without edits.
  await page.waitForTimeout(1000);
  expect((await readNode()).size).toEqual(before.size);
  const neighborY = before.position.y + before.size.height + 32;
  const neighborResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Keep my position',
      content: 'Neighbor',
      x: 100,
      y: neighborY,
      width: 560,
      height: 180,
      strictSize: true,
    },
  });
  expect(neighborResponse.ok()).toBe(true);
  const neighbor = await neighborResponse.json();
  await expect(page.locator('.canvas-node').filter({ hasText: 'Keep my position' })).toHaveCount(1);
  await request.post('/api/canvas/human-presence', {
    data: { clientId: 'fit-lock-test', name: 'Holding card', cursor: { x: 100, y: 70 }, grabbingNodeId: id },
  });
  await expect(page.locator('.human-cursor.is-grabbing')).toHaveCount(1);
  await frame.getByRole('button', { name: 'Load checklist' }).click();
  await page.waitForTimeout(650);
  expect((await readNode()).size).toEqual(before.size);
  expect((await readNode()).position).toEqual(before.position);
  await request.post('/api/canvas/human-presence', { data: { clientId: 'fit-lock-test', left: true } });
  await expect.poll(async () => (await readNode()).size.height).toBeGreaterThan(before.size.height);
  await expect.poll(async () => (await readNode()).position.y).toBeGreaterThanOrEqual(neighborY + 180 + 24);
  const after = await readNode();
  expect(after.size.width).toBe(560);
  const untouched = await (await request.get(`/api/canvas/node/${neighbor.id}`)).json();
  expect(untouched.position).toEqual({ x: 100, y: neighborY });
  // A single undo reverses the automatic relocation and its size adjustment.
  await request.post('/api/canvas/undo');
  await expect.poll(async () => (await readNode()).position).toEqual(before.position);
  await expect.poll(async () => (await readNode()).size).toEqual(before.size);
  await expect.poll(async () => (await node.boundingBox())?.height).toBeCloseTo(before.size.height, 0);
  // Observe beyond the resize reporter and fit debounce: a transient restored
  // size must not pass while a repeated measurement is about to regrow the card.
  await page.waitForTimeout(1200);
  expect((await readNode()).size).toEqual(before.size);
  expect((await node.boundingBox())?.height).toBeCloseTo(before.size.height, 0);
  await request.post('/api/canvas/redo');
  await expect.poll(async () => (await readNode()).position).toEqual(after.position);
  await expect.poll(async () => (await readNode()).size).toEqual(after.size);
  await expect.poll(async () => (await node.boundingBox())?.height).toBeCloseTo(after.size.height, 0);
  // A replacement document with the same natural height must not inherit the
  // old document's suppression after another Undo.
  await request.post('/api/canvas/undo');
  await expect.poll(async () => (await node.boundingBox())?.height).toBeCloseTo(before.size.height, 0);
  await page.waitForTimeout(1200);
  const replacementSpec = {
    ...before.data.spec,
    state: { tasks: Array.from({ length: 16 }, (_, i) => ({ title: `Replacement item ${i + 1}` })) },
  };
  expect((await request.patch(`/api/canvas/node/${id}`, { data: { spec: replacementSpec } })).ok()).toBe(true);
  await expect(frame.getByText('Replacement item 16', { exact: true })).toHaveCount(1);
  await expect.poll(async () => (await readNode()).size).toEqual(after.size);
  await expect.poll(async () => (await node.boundingBox())?.height).toBeCloseTo(after.size.height, 0);
  // Center the moved card for rendered inspection without altering node geometry.
  await request.post('/api/canvas/viewport', {
    data: { x: 20 - after.position.x, y: 40 - after.position.y, scale: 1 },
  });
  await expect(frame.getByText('Replacement item 16', { exact: true })).toBeVisible();
  // The sandboxed document receives its new viewport after the outer card's
  // height transition. Wait for that resize, not merely the card's bounding box.
  const frameHeight = await node.locator('iframe:not([inert])').evaluate((iframe) => iframe.clientHeight);
  await expect.poll(() => frame.locator('body').evaluate(() => window.innerHeight)).toBe(frameHeight);
  const measured = await frame
    .locator('body')
    .evaluate((body) => ({ content: body.scrollHeight, viewport: window.innerHeight }));
  expect(measured.content).toBeLessThanOrEqual(measured.viewport + 2);
  await request.post('/api/canvas/viewport', { data: { x: 20, y: 40 - after.position.y * 0.5, scale: 0.5 } });
  await page.waitForTimeout(1000);
  const zoomed = await readNode();
  await page.waitForTimeout(1000);
  expect((await readNode()).size).toEqual(zoomed.size);
  const zoomedBody = await frame
    .locator('body')
    .evaluate((body) => ({ content: body.scrollHeight, viewport: window.innerHeight }));
  expect(zoomedBody.content).toBeLessThanOrEqual(zoomedBody.viewport + 2);
  await node.screenshot({ path: testInfo.outputPath('slotted-card.png') });
  await page.reload();
  await expect.poll(async () => (await readNode()).position).toEqual(after.position);
});

test('json-render streaming renders partial content then reloads the completed spec', async ({
  page,
  request,
}, testInfo) => {
  const created = await request.post('/api/canvas/json-render/stream', {
    data: {
      title: 'Streaming compatibility',
      x: 180,
      y: 120,
      width: 600,
      height: 400,
      patches: [
        { op: 'replace', path: '/root', value: 'root' },
        { op: 'add', path: '/elements/root', value: { type: 'Stack', props: {}, children: ['heading', 'late'] } },
        { op: 'add', path: '/elements/heading', value: { type: 'Heading', props: { text: 'Receiving content' } } },
      ],
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = await created.json();
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'Streaming compatibility' });
  const painted = node.locator('iframe:not([inert])');
  const frame = painted.contentFrame();
  await expect(frame.getByText('Receiving content', { exact: true })).toBeVisible();
  const oldSrc = await painted.getAttribute('src');
  const updated = await request.post('/api/canvas/json-render/stream', {
    data: {
      nodeId: id,
      done: true,
      patches: [
        { op: 'add', path: '/state', value: { message: 'Stream complete with preserved state' } },
        { op: 'replace', path: '/elements/heading/props/text', value: 'Completed panel' },
        { op: 'add', path: '/elements/late', value: { type: 'Text', props: { text: { $state: '/message' } } } },
      ],
    },
  });
  expect(updated.ok(), await updated.text()).toBe(true);
  await expect(painted).not.toHaveAttribute('src', oldSrc!);
  await expect(frame.getByText('Completed panel', { exact: true })).toBeVisible();
  await expect(frame.getByText('Stream complete with preserved state', { exact: true })).toBeVisible();
  await node.screenshot({ path: testInfo.outputPath('json-render-stream.png') });
});

test('json-render bridge: a spec action named ax.* emits an AX interaction via the viewer', async ({
  page,
  request,
}) => {
  // json-render is AX-enabled by default with ax.work.create in its ceiling. The
  // viewer bundle wires spec actions named after AX types to a postMessage bridge;
  // McpAppViewer validates (iframe source + nonce + node id) and submits server-side.
  await request.post('/api/canvas/json-render', {
    data: {
      title: 'AX bridge json-render',
      spec: {
        root: 'btn',
        elements: {
          btn: {
            type: 'Button',
            props: { label: 'emit', variant: 'primary' },
            on: { press: { action: 'ax.work.create', params: { title: 'from-jsonrender-bridge' } } },
          },
        },
      },
      x: 640,
      y: 260,
      width: 480,
      height: 320,
    },
  });
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX bridge json-render' });
  await expect(node).toHaveCount(1);
  await node.frameLocator('iframe').getByRole('button', { name: 'emit' }).click();

  await expect
    .poll(async () => {
      const ax = await request.get('/api/canvas/ax');
      const body = (await ax.json()) as { state?: { workItems?: Array<{ title: string }> } };
      return (body.state?.workItems ?? []).some((w) => w.title === 'from-jsonrender-bridge');
    })
    .toBe(true);
});

test('AX read path: an AX-enabled html board reflects live AX state (window.PMX_AX.state + pmx-ax-update)', async ({
  page,
  request,
}) => {
  // A board that renders the live work-item count from the read-side bridge.
  const html =
    '<div id="c">init</div><script>' +
    'function r(s){document.getElementById("c").textContent="work:"+((s&&s.workItems)?s.workItems.length:0);}' +
    'r(window.PMX_AX&&window.PMX_AX.state);' +
    'window.addEventListener("pmx-ax-update",function(e){r(e.detail);});' +
    '</script>';
  const created = await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'AX read board',
      html,
      data: { axCapabilities: { enabled: true, allowed: ['ax.work.create'] } },
      x: 640,
      y: 260,
      width: 480,
      height: 320,
    },
  });
  const nodeId = ((await created.json()) as { id: string }).id;

  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX read board' });
  await expect(node).toHaveCount(1);
  const frame = node.frameLocator('iframe');
  // Seeded from the server-injected snapshot at load.
  await expect(frame.locator('#c')).toHaveText('work:0');

  // An external work-item create propagates live via SSE → client → iframe push.
  await request.post('/api/canvas/ax/interaction', {
    data: { type: 'ax.work.create', sourceNodeId: nodeId, payload: { title: 'Ship it' } },
  });
  await expect(frame.locator('#c')).toHaveText('work:1');
});

test('ax-board primitive: clicking Add task creates real AX work and the board reflects it', async ({
  page,
  request,
}) => {
  // No axCapabilities in the payload: the ax-board DESCRIPTOR declares them, so the
  // created node is AX-enabled by construction (an html primitive is otherwise inert).
  const created = await request.post('/api/canvas/node', {
    data: {
      type: 'html-primitive',
      kind: 'ax-board',
      title: 'AX board e2e',
      strictSize: true,
      x: 120,
      y: 120,
      width: 900,
      height: 640,
    },
  });
  const nodeId = ((await created.json()) as { id: string }).id;
  const boardNode = (await currentCanvasState(request)).nodes.find((node) => node.id === nodeId);
  expect((boardNode?.data.axCapabilities as { enabled?: boolean } | undefined)?.enabled).toBe(true);

  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX board e2e' });
  await expect(node).toHaveCount(1);
  const frame = node.frameLocator('iframe');
  await expect(frame.locator('#ax-work-list')).toContainText('No work items yet');

  // Drive the REAL controls — type into the real input, click the real button.
  await frame.locator('#ax-task-title').fill('e2e board task');
  // As in the Materialize test, confirm the transformed iframe received the
  // pointer before checking the AX operation. Never retry the result assertion.
  const addTask = frame.getByRole('button', { name: 'Add task' });
  await expect(async () => {
    await addTask.click();
    expect(await addTask.evaluate((button) => document.activeElement === button)).toBe(true);
  }).toPass({ timeout: 5_000 });

  // The click produced real AX state on the server (documented read route).
  await expect
    .poll(async () => {
      const work = await request.get('/api/canvas/ax/work');
      const body = (await work.json()) as { workItems?: Array<{ title: string; status: string }> };
      return (body.workItems ?? []).find((item) => item.title === 'e2e board task')?.status;
    })
    .toBe('todo');

  // ...and the panel renders it from the live AX push, not from local optimism.
  const row = frame.locator('.ax-work-row').filter({ hasText: 'e2e board task' });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.badge')).toHaveText('todo');
  await expect(frame.locator('#ax-work-list')).not.toContainText('No work items yet');

  // Per-row status control advances the same work item through ax.work.update.
  await row.locator('select').selectOption('in-progress');
  await expect
    .poll(async () => {
      const work = await request.get('/api/canvas/ax/work');
      const body = (await work.json()) as { workItems?: Array<{ title: string; status: string }> };
      return (body.workItems ?? []).find((item) => item.title === 'e2e board task')?.status;
    })
    .toBe('in-progress');
  await expect(row.locator('.badge')).toHaveText('in-progress');

  await request.delete(`/api/canvas/node/${nodeId}`);
  await expect(node).toHaveCount(0);
});

test('workboard return keeps plans and decisions inert and never resends a handoff on reload', async ({
  page,
  request,
}) => {
  const post = async (path: string, data: object) => {
    const response = await request.post(`/api/canvas/${path}`, { data });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const { board } = await post('boards', { name: 'Return to guide planning' });
  // Steering history belongs to the workspace and can include earlier runs.
  const timeline = async (): Promise<{ id: string; message: string; target: string | null }[]> =>
    (await (await request.get('/api/canvas/ax/timeline')).json()).steering;
  const previous = new Set((await timeline()).map((s) => s.id));
  const deliveries = async () => (await timeline()).filter((s) => !previous.has(s.id));
  await setWorkspaceFeatures(request, { agentSessions: true });
  await post('boards/open', { id: board.id });
  const overview = await post('workboard', { card: 'overview', x: 20, y: 35 });
  const queue = await post('workboard', { x: 1080, y: 35 });
  expect(queue.id).not.toBe(overview.id);
  expect(await post('workboard', { card: 'overview' })).toMatchObject({ id: overview.id, created: false });
  const { id: result } = await post('node', {
    type: 'status',
    title: 'Install checked',
    data: { workState: 'done' },
    x: 1500,
  });
  const parts = { change: 'What changed', decisions: 'Decisions', video: 'Video proof', screenshots: 'Screenshots' };
  const childIds: string[] = [];
  for (const [part, title] of Object.entries(parts)) {
    const { id } = await post('node', {
      type: 'html',
      primitive: 'verification',
      title,
      x: 2000 + 550 * childIds.length,
      data: {
        part,
        revision: 'fixture revision',
        ...(part === 'decisions' && {
          decisions: [{ title: 'Test the published package', rationale: 'Source builds skip packaging.' }],
        }),
      },
    });
    childIds.push(id);
    await post('edge', { from: id, to: result, kind: 'supports', type: 'relation' });
  }
  await post('group', { title: 'Install evidence', childIds });
  await post('ax/work', { title: 'Returned transcript', status: 'done', agentId: 'Scribe', nodeIds: [result] });
  await post('ax/work', { title: 'Windows check failed', status: 'blocked', agentId: 'Tester' });
  await post('ax/elicitation', {
    prompt: 'Which install path?',
    fields: ['Path'],
    choices: ['Package install', 'Source checkout'],
  });
  await post('ax/elicitation', { prompt: 'Who owns this?', fields: ['Owner'] });
  await post('ax/presence', { source: 'guide', agentId: 'guide', label: 'Guide tester', attached: true });
  await post('ax/presence', { source: 'other', agentId: 'other', label: 'Other tester', attached: true });
  await post('viewport', { x: 0, y: 0, scale: 1 });
  await page.goto('/workbench');
  const view = page.locator('.workboard-return');
  const columns = page.locator(`.canvas-node[data-node-id="${queue.id}"]`).frameLocator('iframe:not([inert])');
  await expect(columns.getByText('Returned transcript')).toBeVisible();
  await expect(view.getByText(/Which install path/)).toBeVisible();
  await expect(view.getByRole('button', { name: '+ New plan' })).toBeVisible();
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await expect(page.getByRole('region', { name: 'How to use Overview' })).toContainText('only saves the card');
  await page.getByRole('button', { name: 'Close help' }).click();
  await expect(view.getByText('Windows check failed')).toBeVisible();
  await view.getByRole('button', { name: 'Plan a fix' }).click();
  await expect(view.getByLabel('Plan title')).toHaveValue('Resolve: Windows check failed');
  await view.getByLabel('Plan title').fill('Check quoted paths');
  const expand = page.locator(`[data-node-id="${overview.id}"]`).getByLabel('Expand (focus mode)');
  const close = page.getByRole('dialog', { name: 'Overview' }).getByRole('button', { name: 'Close', exact: true });
  await expand.click();
  await expect(page.getByRole('dialog', { name: 'Overview' }).getByLabel('Plan title')).toHaveValue(
    'Check quoted paths',
  );
  await close.click();
  await post('workboard', {});
  await expect(view.getByLabel('Plan title')).toHaveValue('Check quoted paths');
  await view.getByRole('button', { name: 'Cancel', exact: true }).click();
  for (const name of Object.values(parts)) {
    await view.getByRole('button', { name: `↗ ${name}`, exact: true }).click();
    const report = page.getByRole('dialog', { name, exact: true });
    await expect(report.frameLocator('iframe').getByRole('heading', { name, exact: true })).toBeVisible();
    if (name === 'Decisions')
      await expect(report.frameLocator('iframe').getByText('Source builds skip packaging.')).toBeVisible();
    await report.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await view.getByText(/Which install path/).click();
  const record = view.getByRole('button', { name: 'Record answer' });
  await expect(record).toBeDisabled();
  await expect(view.locator('input:checked')).toHaveCount(0);
  await view.getByRole('radio', { name: 'Package install' }).check();
  await view.getByRole('radio', { name: 'Source checkout' }).check();
  await expand.click();
  await expect(
    page.getByRole('dialog', { name: 'Overview' }).getByRole('radio', { name: 'Source checkout' }),
  ).toBeChecked();
  await close.click();
  await expect(view.getByRole('radio', { name: 'Package install' })).not.toBeChecked();
  await record.click();
  await expect(view.getByText(/Which install path/)).toHaveCount(0);
  expect((await (await request.get('/api/canvas/ax/elicitation')).json()).elicitations).toContainEqual(
    expect.objectContaining({ response: { Path: 'Source checkout' } }),
  );
  await post('undo', {});
  await view.getByText(/Which install path/).click();
  await expect(record).toBeDisabled();
  await post('redo', {});
  await expect(view.getByText(/Which install path/)).toHaveCount(0);
  await view.getByText(/Who owns this/).click();
  await view.getByLabel('Owner', { exact: true }).fill('Scribe');
  // Keep interception active across recovery so removing the route cannot stall the next workbench poll.
  let unavailable = true;
  await page.route('**/api/canvas/ax/surface-snapshot*', (route) => (unavailable ? route.abort() : route.continue()));
  await post('ax/focus', { nodeIds: [result] });
  await expect(view.getByText(/Task records unavailable/)).toBeVisible();
  unavailable = false;
  await post('ax/focus', { nodeIds: [] });
  await expect(view.getByLabel('Owner', { exact: true })).toHaveValue('Scribe');
  await view.getByRole('button', { name: 'Record answer' }).click();
  await expect(view.getByText('No pending questions.')).toBeVisible();
  await view.getByText('+ New plan').click();
  await view.getByLabel('Plan title').fill('Verify offline install');
  await view.getByLabel('Requested result').fill('One command transcript');
  await view.getByRole('button', { name: 'Save plan' }).click();
  const picker = page.getByRole('button', { name: 'Steer which agent' });
  await picker.click();
  await page.getByRole('menuitemradio', { name: /Other tester/ }).click();
  await page.getByRole('textbox', { name: 'Steer the agent' }).fill('Private draft');
  await view.getByRole('button', { name: 'Review handoff' }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  const message = page.getByRole('textbox', { name: 'Steer the agent' });
  await expect(message).toHaveValue('Verify offline install: One command transcript');
  const draft = 'Verify offline install: Include the exit code.';
  await message.fill(draft);
  await page.getByRole('button', { name: 'Keep draft in tab' }).click();
  await expect(message).toHaveValue('Private draft');
  await expect(picker).toContainText('Other tester');
  await view.getByRole('button', { name: 'Resume draft' }).click();
  await expect(message).toHaveValue(draft);
  expect(await deliveries()).toHaveLength(0);
  expect((await (await request.get('/api/canvas/ax/work')).json()).workItems).toHaveLength(2);
  await page.getByRole('button', { name: 'Steer which agent' }).click();
  await page.getByRole('menuitemradio', { name: /Guide tester/ }).click();
  await page.getByRole('button', { name: 'Send to Guide tester', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Host pickup unconfirmed' })).toBeVisible();
  await page.reload();
  await expect(view.getByText('Verify offline install', { exact: true })).toBeVisible();
  expect(await deliveries()).toEqual([expect.objectContaining({ message: draft, target: 'guide' })]);
  await expect(columns.getByText('Returned transcript')).toBeVisible();
});

for (const counts of [
  [1, 3, 6],
  [2, 4, 5],
] as const) {
  for (const width of [600, 1000]) {
    for (const theme of ['dark', 'light']) {
      test(`live workboard fills ${width}px with equal columns in ${theme} (${counts.join('/')})`, async ({
        page,
        request,
      }, testInfo) => {
        for (const [status, count] of [
          ['todo', counts[0]],
          ['in-progress', counts[1]],
          ['done', counts[2]],
        ] as const) {
          for (let index = 0; index < count; index++) {
            const response = await request.post('/api/canvas/ax/work', {
              data: {
                title: index === 0 ? 'Roll back validator for 10% of mobile' : `Task ${index + 1}: verify release`,
                status,
                agentId: 'reviewer',
              },
            });
            expect(response.ok()).toBe(true);
          }
        }
        const created = await request.post('/api/canvas/workboard', { data: { x: 100, y: 80 } });
        expect(created.ok()).toBe(true);
        const { id } = (await created.json()) as { id: string };
        await request.patch(`/api/canvas/node/${id}`, { data: { size: { width, height: 1200 } } });
        await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
        await page.setViewportSize({ width: 1280, height: 1500 });
        await page.goto(`/workbench?theme=${theme}`);
        const node = page.locator('.canvas-node').filter({ hasText: 'Work Board' });
        const frame = node.frameLocator('iframe');
        await expect(frame.getByText(`Done (${counts[2]})`, { exact: true })).toBeVisible();
        const grid = frame.locator('.grid').filter({ has: frame.getByText(`To Do (${counts[0]})`, { exact: true }) });
        await expect(grid).toHaveCount(1);
        const geometry = await grid.evaluate((element) => ({
          width: element.getBoundingClientRect().width,
          columns: Array.from(element.children, (column) => ({
            width: column.getBoundingClientRect().width,
            cards: Array.from(
              column.querySelectorAll('[data-slot="card"]'),
              (card) => card.getBoundingClientRect().width,
            ),
          })),
        }));
        expect(geometry.width).toBeGreaterThan(width - 80);
        expect(geometry.columns).toHaveLength(3);
        expect(geometry.columns.map((column) => column.cards.length)).toEqual(counts);
        for (const column of geometry.columns) {
          expect(Math.abs(column.width - (geometry.width - 24) / 3)).toBeLessThan(1);
          for (const cardWidth of column.cards) expect(Math.abs(cardWidth - column.width)).toBeLessThan(1);
        }
        await node.screenshot({ path: testInfo.outputPath(`workboard-${width}-${theme}.png`) });
      });
    }
  }
}

test.describe('viewer refresh continuity', () => {
  for (const type of ['html', 'json-render'] as const) {
    for (const theme of ['dark', 'light']) {
      test(`${type} retains painted content through repeated updates in ${theme}`, async ({
        browser,
        request,
      }, testInfo) => {
        const context = await browser.newContext({
          baseURL: `http://127.0.0.1:${playwrightPort}`,
          viewport: { width: 1280, height: 720 },
          recordVideo: { dir: testInfo.outputPath('recording'), size: { width: 1280, height: 720 } },
        });
        strayContexts.push(context);
        const page = await context.newPage();
        const content = (version: number) =>
          type === 'html'
            ? {
                html: `<html><body style="margin:0;background:${theme === 'dark' ? '#172033' : '#e0e8f0'};color:${theme === 'dark' ? 'white' : '#172033'};height:100vh;padding:32px;box-sizing:border-box"><h1>Revision ${version}</h1><p>Persistent viewer content</p></body></html>`,
              }
            : {
                spec: {
                  root: 'card',
                  elements: {
                    card: { type: 'Card', props: { title: `Revision ${version}` }, children: ['text'] },
                    text: { type: 'Text', props: { text: 'Persistent viewer content' }, children: [] },
                  },
                },
              };
        const created = await request.post(type === 'html' ? '/api/canvas/node' : '/api/canvas/json-render', {
          data: {
            type,
            title: 'Refresh continuity',
            x: 80,
            y: 80,
            width: 640,
            height: 400,
            nodeHeight: 400,
            strictSize: true,
            ...content(1),
          },
        });
        expect(created.ok()).toBe(true);
        const { id } = (await created.json()) as { id: string };
        await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
        await page.goto(`/workbench?theme=${theme}`);
        const node = page.locator(`.canvas-node[data-node-id="${id}"]`);
        const visible = () => node.locator('iframe:not([inert])').contentFrame();
        await expect(visible().getByText('Revision 1', { exact: true })).toBeVisible();
        // Hold each replacement response so a screenshot and DOM assertion
        // exercise the navigation window, not just the final loaded frame.
        // Keep interception installed: toggling Chromium Fetch interception
        // between revisions can strand an unrelated in-flight poll request.
        const pattern = type === 'html' ? `**/api/canvas/surface/${id}?**` : '**/api/canvas/json-render/view?**';
        let holdReplacement: { received: () => void; gate: Promise<void> } | null = null;
        await page.route(pattern, async (route) => {
          const hold = holdReplacement;
          if (hold) {
            hold.received();
            await hold.gate;
          }
          await route.continue();
        });
        for (let version = 2; version <= 6; version++) {
          let release!: () => void;
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let intercepted!: () => void;
          const requested = new Promise<void>((resolve) => {
            intercepted = resolve;
          });
          holdReplacement = { received: intercepted, gate };
          try {
            expect((await request.patch(`/api/canvas/node/${id}`, { data: content(version) })).ok()).toBe(true);
            await requested;
            await expect(node.locator('iframe')).toHaveCount(2);
            await expect(visible().getByText(`Revision ${version - 1}`, { exact: true })).toBeVisible();
            await node.screenshot({ path: testInfo.outputPath(`revision-${version}-loading.png`) });
          } finally {
            holdReplacement = null;
            release();
          }
          await expect(visible().getByText(`Revision ${version}`, { exact: true })).toBeVisible();
          await expect(node.locator('iframe')).toHaveCount(1);
          await node.screenshot({ path: testInfo.outputPath(`revision-${version}-painted.png`) });
        }
      });
    }
  }
});

test('ax-board primitive: a bounded loop advances on done, stops on Stop, and never double-advances', async ({
  page,
  request,
}) => {
  const created = await request.post('/api/canvas/node', {
    data: {
      type: 'html-primitive',
      kind: 'ax-board',
      title: 'AX loop e2e',
      strictSize: true,
      x: 120,
      y: 120,
      width: 900,
      height: 640,
    },
  });
  const nodeId = ((await created.json()) as { id: string }).id;

  const workItems = async (): Promise<Array<{ id: string; title: string }>> => {
    const response = await request.get('/api/canvas/ax/work');
    return ((await response.json()) as { workItems?: Array<{ id: string; title: string }> }).workItems ?? [];
  };
  const runsNamed = async (fragment: string): Promise<number> =>
    (await workItems()).filter((item) => item.title.includes(fragment)).length;
  const markDone = async (fragment: string): Promise<void> => {
    const item = (await workItems()).find((entry) => entry.title.includes(fragment));
    await request.patch(`/api/canvas/ax/work/${item?.id}`, { data: { status: 'done' } });
  };

  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX loop e2e' });
  await expect(node).toHaveCount(1);
  const frame = node.frameLocator('iframe');
  // A loop NEVER auto-starts: the panel is hidden until the human starts one.
  await expect(frame.locator('#ax-loop-panel')).toBeHidden();

  await frame.locator('#ax-task-title').fill('loop task');
  await frame.locator('#ax-loop-runs').fill('2');
  const startLoop = frame.getByRole('button', { name: 'Start loop' });
  await expect(async () => {
    await startLoop.click();
    expect(await startLoop.evaluate((button) => document.activeElement === button)).toBe(true);
  }).toPass({ timeout: 5_000 });
  await expect(frame.locator('#ax-loop-run')).toHaveText('run 1 of 2');
  await expect.poll(async () => await runsNamed('loop task — run 1/2')).toBe(1);

  // The agent finishing run 1 (observed from live AX state) opens run 2 — exactly once.
  await markDone('loop task — run 1/2');
  await expect(frame.locator('#ax-loop-run')).toHaveText('run 2 of 2');
  await expect.poll(async () => await runsNamed('loop task — run 2/2')).toBe(1);
  await page.waitForTimeout(500);
  expect(await runsNamed('loop task — run 2/2')).toBe(1);

  // Stop wins over the cap: finishing run 2 afterwards must not open a run 3.
  await frame.getByRole('button', { name: 'Stop loop' }).click();
  await expect(frame.locator('#ax-loop-panel')).toBeHidden();
  await markDone('loop task — run 2/2');
  await page.waitForTimeout(600);
  expect(await runsNamed('loop task — run 3/2')).toBe(0);

  await request.delete(`/api/canvas/node/${nodeId}`);
});

test('ax-flow primitive: clicking Materialize lays the flow out as real nodes and edges', async ({ page, request }) => {
  // No axCapabilities in the payload: the ax-flow DESCRIPTOR declares them (including
  // ax.flow.materialize), so the created node can emit by construction.
  const created = await request.post('/api/canvas/node', {
    data: {
      type: 'html-primitive',
      kind: 'ax-flow',
      title: 'AX flow e2e',
      strictSize: true,
      data: {
        steps: [{ title: 'Reproduce' }, { title: 'Fix' }, { title: 'Verify' }],
        loop: { enabled: true, maxRuns: 2 },
      },
      x: 120,
      y: 120,
      width: 900,
      height: 700,
    },
  });
  const nodeId = ((await created.json()) as { id: string }).id;

  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'AX flow e2e' });
  await expect(node).toHaveCount(1);
  const frame = node.frameLocator('iframe');
  // The diagram draws every step, with the loop-back rail visible.
  await expect(frame.locator('.ax-flow-step')).toHaveCount(3);
  await expect(frame.locator('.ax-flow-step').first()).toContainText('not queued');
  await expect(frame.locator('#ax-flow-wrap')).toHaveClass(/looping/);

  // Chromium can route the first click after scrolling a transformed iframe to
  // its parent element. Verify delivery to the real button, not just Playwright's
  // click completion; the operation/result assertions below are never retried.
  const materialize = frame.getByRole('button', { name: 'Materialize to board' });
  await expect(async () => {
    await materialize.click();
    expect(await materialize.evaluate((button) => document.activeElement === button)).toBe(true);
  }).toPass({ timeout: 5_000 });
  await expect(frame.locator('#ax-flow-materialize-status')).toContainText('3 step nodes on the board');

  // The click produced real canvas state on the server.
  const flowId = `axflow-${nodeId}`;
  await expect
    .poll(async () => (await currentCanvasState(request)).nodes.filter((n) => n.data.axFlowId === flowId).length)
    .toBe(3);
  const state = await currentCanvasState(request);
  const stepNodes = state.nodes
    .filter((n) => n.data.axFlowId === flowId)
    .sort((a, b) => Number(a.data.axFlowStep) - Number(b.data.axFlowStep));
  expect(stepNodes.map((n) => n.type)).toEqual(['markdown', 'markdown', 'markdown']);
  expect(stepNodes.map((n) => n.data.title)).toEqual(['1. Reproduce', '2. Fix', '3. Verify']);
  // Each step node carries its work-item status chip (the existing mirror).
  expect(stepNodes.map((n) => n.data.axWorkStatus)).toEqual(['todo', 'todo', 'todo']);

  const stepIds = stepNodes.map((n) => n.id);
  const flowEdges = state.edges.filter((edge) => edge.type === 'flow');
  expect(flowEdges.map((edge) => [edge.from, edge.to])).toEqual([
    [stepIds[0], stepIds[1]],
    [stepIds[1], stepIds[2]],
  ]);
  const loopEdge = state.edges.find((edge) => edge.type === 'references');
  expect([loopEdge?.from, loopEdge?.to]).toEqual([stepIds[2], stepIds[0]]);

  // The step nodes are on the board, and the panel now shows live status per step.
  await expect(page.locator('.canvas-node').filter({ hasText: '1. Reproduce' })).toHaveCount(1);
  await expect(frame.locator('.ax-flow-step').first()).toContainText('todo');

  // Re-materializing REPLACES rather than duplicating.
  await frame.getByRole('button', { name: 'Materialize to board' }).click();
  await expect(frame.locator('#ax-flow-materialize-status')).toContainText('replaced 3');
  await expect
    .poll(async () => (await currentCanvasState(request)).nodes.filter((n) => n.data.axFlowId === flowId).length)
    .toBe(3);

  for (const id of [nodeId, ...stepIds]) await request.delete(`/api/canvas/node/${id}`);
  await expect(node).toHaveCount(0);
});

test('native step controls on a materialized flow node drive the work item and the loop', async ({ page, request }) => {
  // Materialize a looping flow (the panel's own Materialize button is covered by
  // the ax-flow primitive test above — this one is about the NODES it produces).
  const created = await request.post('/api/canvas/node', {
    data: { type: 'html-primitive', kind: 'ax-flow', title: 'AX native flow e2e', x: 120, y: 120 },
  });
  const panelId = ((await created.json()) as { id: string }).id;
  const materialized = await request.post('/api/canvas/ax/interaction', {
    data: {
      type: 'ax.flow.materialize',
      sourceNodeId: panelId,
      sourceSurface: 'html-node',
      payload: {
        title: 'Native flow',
        steps: [{ title: 'Reproduce' }, { title: 'Fix' }, { title: 'Verify' }],
        loop: { enabled: true, maxRuns: 2 },
      },
    },
  });
  const flow = (await materialized.json()) as {
    primitive: { steps: Array<{ nodeId: string; workItemId: string }> };
  };
  const stepIds = flow.primitive.steps.map((step) => step.nodeId);
  const workIds = flow.primitive.steps.map((step) => step.workItemId);

  const workStatus = async (id: string): Promise<string | undefined> => {
    const response = await request.get('/api/canvas/ax/work');
    const body = (await response.json()) as { workItems?: Array<{ id: string; status: string }> };
    return (body.workItems ?? []).find((item) => item.id === id)?.status;
  };
  const loopRunning = async (): Promise<unknown> => {
    const state = await currentCanvasState(request);
    const anchor = state.nodes.find((n) => n.id === stepIds[0]);
    return (anchor?.data.axFlow as { loop?: { running?: boolean } } | undefined)?.loop?.running;
  };

  await page.goto('/workbench');
  const stepNode = (title: string) => page.locator('.canvas-node').filter({ hasText: title });
  const step1 = stepNode('1. Reproduce');
  await expect(step1).toHaveCount(1);
  await expect(step1.locator('.ax-step-controls')).toHaveCount(1);
  await expect(step1).toContainText('Step 1/3');

  await fitCanvas(page);
  await step1.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
  const expanded = page.getByTestId('expanded-node');
  const blocked = expanded.getByRole('button', { name: 'Blocked', exact: true });
  let sourceIntersections = 0;
  for (const width of [600, 1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const input of ['pointer', 'keyboard']) {
      if (input === 'pointer') await blocked.hover();
      else {
        await page.mouse.move(0, 0);
        await expanded.getByRole('button', { name: 'Start', exact: true }).focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await expect(blocked).toBeFocused();
      }
      const hint = toolbarTooltip(blocked);
      await expect(hint).toHaveCSS('opacity', '1');
      const panel = (await expanded.boundingBox())!;
      const tip = (await hint.boundingBox())!;
      expect(tip.x).toBeGreaterThanOrEqual(panel.x);
      expect(tip.x + tip.width).toBeLessThanOrEqual(panel.x + panel.width);
      const source = (await expanded.locator('.md-edit-fab').boundingBox())!;
      const left = Math.max(tip.x, source.x),
        right = Math.min(tip.x + tip.width, source.x + source.width);
      const top = Math.max(tip.y, source.y),
        bottom = Math.min(tip.y + tip.height, source.y + source.height);
      if (right > left && bottom > top) {
        sourceIntersections++;
      }
    }
  }
  expect(sourceIntersections).toBe(0);
  await page.setViewportSize({ width: 600, height: 900 });
  await page.mouse.move(0, 0);
  await expanded.getByRole('button', { name: 'Start', exact: true }).focus();
  await page.keyboard.press('Tab');
  const done = expanded.getByRole('button', { name: 'Done', exact: true });
  await expect(done).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => workStatus(workIds[0])).toBe('done');
  await blocked.hover();
  await expect(toolbarTooltip(blocked)).toHaveCSS('opacity', '1');
  // Hovering another action must not leave the keyboard-focused hint painted
  // over it. Moving away restores that hint without stealing keyboard focus.
  await expect(toolbarTooltip(done)).toHaveCSS('opacity', '0');
  await expect(done).toBeFocused();
  await page.mouse.move(0, 0);
  await expect(toolbarTooltip(done)).toHaveCSS('opacity', '1');
  await page.keyboard.press('Tab');
  await expect(blocked).toBeFocused();
  await expect(toolbarTooltip(blocked)).toHaveCSS('opacity', '1');
  await expect(toolbarTooltip(done)).toHaveCSS('opacity', '0');
  await blocked.click();
  await expect.poll(async () => workStatus(workIds[0])).toBe('blocked');
  await expanded.getByRole('button', { name: 'Close', exact: true }).click();

  // Materialization deliberately lays the flow below its source, without focusing it.
  await fitCanvas(page);
  // Drive the REAL native control on the step NODE (not in the panel).
  await step1.getByRole('button', { name: 'Start' }).click();
  await expect.poll(async () => workStatus(workIds[0])).toBe('in-progress');
  // ...and the node's own status chip followed the work item.
  await expect(step1.locator('.node-ax-status')).toHaveText('in-progress');

  await step1.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(async () => workStatus(workIds[0])).toBe('done');
  await expect(step1.locator('.node-ax-status')).toHaveText('done');
  // The loop is idle, so nothing opened step 2 on its own.
  expect(await workStatus(workIds[1])).toBe('todo');

  // Run the loop from the anchor node: it persists on the node and opens the
  // next unfinished step.
  await step1.getByRole('button', { name: 'Run loop' }).click();
  await expect.poll(loopRunning).toBe(true);
  await expect.poll(async () => workStatus(workIds[1])).toBe('in-progress');

  // Completing a step now advances the flow server-side, no panel involved.
  await stepNode('2. Fix').getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(async () => workStatus(workIds[2])).toBe('in-progress');

  // Completing the LAST step closes run 1 and reopens the flow at step 1.
  await stepNode('3. Verify').getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(async () => workStatus(workIds[0])).toBe('in-progress');
  expect(await workStatus(workIds[2])).toBe('todo');

  // Stop is immediate and durable, and the loop no longer advances.
  await step1.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(loopRunning).toBe(false);
  await step1.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(async () => workStatus(workIds[0])).toBe('done');
  expect(await workStatus(workIds[1])).toBe('todo');

  for (const id of [panelId, ...stepIds]) await request.delete(`/api/canvas/node/${id}`);
});

test('step cards keep one compact footer and a complete status at common widths and zooms', async ({
  page,
  request,
}) => {
  const created = await request.post('/api/canvas/node', {
    data: { type: 'html-primitive', kind: 'ax-flow', title: 'Step layout e2e', x: 0, y: 0 },
  });
  const panelId = ((await created.json()) as { id: string }).id;
  const materialized = await request.post('/api/canvas/ax/interaction', {
    data: {
      type: 'ax.flow.materialize',
      sourceNodeId: panelId,
      sourceSurface: 'html-node',
      payload: { title: 'Layout flow', steps: [{ title: 'Reproduce' }, { title: 'Fix' }], loop: { enabled: true } },
    },
  });
  const flow = (await materialized.json()) as { primitive: { steps: Array<{ nodeId: string }> } };
  const [anchor, step] = flow.primitive.steps.map((s) => s.nodeId);
  await page.goto('/workbench');
  const card = page.locator(`.canvas-node[data-node-id="${step}"]`);
  const { position } = await (await request.get(`/api/canvas/node/${anchor}`)).json();
  // Keep both cards on screen: a card first draws its content when it comes near the viewport.
  const showCards = async (scale: number) => {
    const camera = { x: 40 - position.x * scale, y: 120 - position.y * scale, scale };
    await request.post('/api/canvas/focus', { data: { id: step } });
    await request.post('/api/canvas/viewport', { data: camera });
    await expect
      .poll(async () => {
        const rendered = await renderedCamera(page);
        return Math.hypot(rendered.x - camera.x, rendered.y - camera.y) < 1 && Math.abs(rendered.scale - scale) < 0.001;
      })
      .toBe(true);
    for (const id of [anchor, step]) {
      await expect(page.locator(`.canvas-node[data-node-id="${id}"] .md-card-edit`)).toBeInViewport({ ratio: 1 });
    }
  };
  for (const width of [360, 440]) {
    for (const id of [anchor, step]) {
      await request.patch(`/api/canvas/node/${id}`, { data: { size: { width, height: 240 }, strictSize: true } });
    }
    await showCards(1);
    await card.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(card.locator('.node-ax-status')).toHaveText('in-progress');
    for (const scale of [1, 0.73]) {
      await showCards(scale);
      for (const id of [anchor, step]) {
        const layout = await page.locator(`.canvas-node[data-node-id="${id}"]`).evaluate((node) => {
          const body = node.querySelector('.node-body')!;
          const chip = node.querySelector('.node-ax-status')!;
          const dock = node.querySelector('.ax-step-dock')!.getBoundingClientRect();
          const edit = node.querySelector('.md-card-edit')!.getBoundingClientRect();
          return {
            bodyOverflow: [body.scrollWidth - body.clientWidth, body.scrollHeight - body.clientHeight],
            chipClipped: chip.scrollWidth > chip.clientWidth,
            footerRow: Math.abs(dock.top - edit.top) < 12,
            footerInside: dock.bottom <= body.getBoundingClientRect().bottom + 1,
          };
        });
        // No sideways or vertical scrollbar on the card, and Edit shares the step footer row.
        expect(layout).toEqual({ bodyOverflow: [0, 0], chipClipped: false, footerRow: true, footerInside: true });
      }
    }
  }
  for (const id of [panelId, anchor, step]) await request.delete(`/api/canvas/node/${id}`);
});

test('file cards load uncached CSV and reload changed rows from disk', async ({ page, request, workspaceFiles }) => {
  // Create before the file exists so neither the creation cache nor fs.watch can supply the rows.
  const path = join(workspaceFiles, 'assignments.csv');
  const created = await request.post('/api/canvas/node', {
    data: { type: 'file', content: path, x: 80, y: 160 },
  });
  const { id, node } = await created.json();
  expect(node.data.fileContent).toBeUndefined();
  writeFileSync(path, 'Task,Owner\nReview,Mira');
  await page.goto('/workbench');
  const table = page.locator('.file-table');
  await expect(table.getByRole('cell', { name: 'Mira' })).toBeVisible();
  writeFileSync(path, 'Task,Owner\nReview,Sam\nPublish,Lee');
  await page.getByRole('button', { name: 'Reload file' }).click();
  await expect(table.locator('tbody td')).toHaveText(['Review', 'Sam', 'Publish', 'Lee']);
  expect((await (await request.get(`/api/canvas/node/${id}`)).json()).data.lineCount).toBe(3);
});

test('file node evidence control records AX evidence', async ({ page, request }) => {
  const created = await request.post('/api/canvas/node', {
    data: { type: 'file', content: 'console.log(1)', data: { path: '/tmp/evidence-file.ts' }, x: 80, y: 160 },
  });
  const { id } = (await created.json()) as { id: string };
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.setViewportSize({ width: 600, height: 720 });
  await page.goto('/workbench');
  const node = page.locator('.canvas-node').filter({ hasText: 'evidence-file.ts' });
  await expect(node).toHaveCount(1);
  for (const width of [320, 440]) {
    await request.patch(`/api/canvas/node/${id}`, { data: { size: { width, height: 240 } } });
    await expect(node).toHaveCSS('width', `${width}px`);
    for (const name of ['Mark this file as AX evidence', 'Reload file']) {
      const action = node.getByRole('button', { name, exact: true });
      const hint = toolbarTooltip(action);
      for (const input of ['pointer', 'keyboard']) {
        if (input === 'pointer') await action.hover();
        else {
          await page.mouse.move(40, 100);
          // Global Tab cycles board cards. Check this control's keyboard-focus
          // appearance without assuming native Tab traversal inside the card.
          await page.keyboard.press('Shift');
          await action.focus();
          await expect(action).toBeFocused();
        }
        await expect(hint).toHaveCSS('opacity', '1');
        // Opacity and DOM bounds alone pass even when an ancestor clips the hint.
        // Enable hit testing briefly to check its painted extent on all four sides.
        expect(
          await hint.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const previous = element.style.pointerEvents;
            element.style.pointerEvents = 'auto';
            const points = [
              [box.left + 3, box.top + box.height / 2],
              [box.right - 3, box.top + box.height / 2],
              [box.left + box.width / 2, box.top + 3],
              [box.left + box.width / 2, box.bottom - 3],
            ];
            const painted = points.every(([x, y]) => element.contains(document.elementFromPoint(x!, y!)));
            element.style.pointerEvents = previous;
            return painted;
          }),
        ).toBe(true);
        await page.mouse.move(40, 100);
        await page.getByRole('button', { name: 'Select (V)', exact: true }).focus();
        await expect(hint).toHaveCSS('opacity', '0');
      }
    }
  }
  await node.getByLabel('Mark this file as AX evidence').click();

  await expect
    .poll(async () => {
      const tl = await request.get('/api/canvas/ax/timeline');
      return JSON.stringify(await tl.json()).includes('evidence-file.ts');
    })
    .toBe(true);
});

test('ledger nodes render content as split log lines without a label or literal newlines', async ({
  page,
  request,
}) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'ledger',
      title: 'Ledger render target',
      // Literal backslash-n, exactly as the shell passes through
      // `--content "a\nb"` (it does not expand the escape inside quotes).
      content: 'Entry 1: foo\\nEntry 2: bar\\nEntry 3: baz',
      x: 680,
      y: 280,
    },
  });

  await page.goto('/workbench');

  const ledgerNode = page.locator('.canvas-node').filter({ hasText: 'Ledger render target' });
  await expect(ledgerNode).toHaveCount(1);
  // Each entry renders...
  await expect(ledgerNode).toContainText('Entry 1: foo');
  await expect(ledgerNode).toContainText('Entry 2: bar');
  await expect(ledgerNode).toContainText('Entry 3: baz');
  // ...with the literal "\n" turned into line breaks (not shown verbatim) and
  // no stray "Content" field label running into the first entry.
  await expect(ledgerNode).not.toContainText('\\n');
  await expect(ledgerNode).not.toContainText('Content');
});

test('html presentation nodes live-update theme inside sandboxed iframes', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'Theme-aware presentation',
      html: '<main><h1>Theme sentinel</h1><p id="theme-bg">Theme</p><script>document.getElementById("theme-bg").textContent = getComputedStyle(document.documentElement).getPropertyValue("--color-bg").trim(); window.addEventListener("message", () => setTimeout(() => { document.getElementById("theme-bg").textContent = getComputedStyle(document.documentElement).getPropertyValue("--color-bg").trim(); }, 0));</script></main>',
      presentation: true,
      x: 640,
      y: 260,
      width: 520,
      height: 360,
    },
  });

  await page.goto('/workbench');
  const htmlNode = page.locator('.canvas-node').filter({ hasText: 'Theme-aware presentation' });
  await expect(htmlNode).toHaveCount(1);
  await expect(htmlNode.frameLocator('iframe').getByText('Theme sentinel')).toBeVisible();

  const before = await htmlNode.frameLocator('iframe').locator('#theme-bg').textContent();
  await selectTheme(page, 'Daylight');

  await expect.poll(async () => htmlNode.frameLocator('iframe').locator('#theme-bg').textContent()).not.toBe(before);
});

test('presentation mode focuses iframe keyboard navigation and hides review hints', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      primitive: 'presentation',
      title: 'Keyboard Deck',
      data: {
        slides: [
          { title: 'First slide', body: 'Start here.' },
          { title: 'Second slide', body: 'Keyboard navigation lands here.' },
        ],
      },
      x: 640,
      y: 260,
    },
  });

  await page.goto('/workbench');
  const deckNode = page.locator('.canvas-node').filter({ hasText: 'Keyboard Deck' });
  await expect(deckNode).toHaveCount(1);
  await fitCanvas(page);
  await deckNode.getByLabel('Expand (focus mode)').click();

  const overlay = page.locator('.expanded-overlay-panel');
  await expect(overlay.frameLocator('iframe').getByText('Arrow keys, Space, Page Up/Down')).toBeVisible();
  await expect(overlay.frameLocator('iframe').getByRole('button', { name: 'Copy JSON' })).toHaveCount(0);
  await expect(overlay.frameLocator('iframe').getByRole('button', { name: 'Copy prompt' })).toHaveCount(0);

  await overlay.getByRole('button', { name: 'Present' }).click();
  const dialog = page.getByRole('dialog', { name: 'Present Keyboard Deck' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.html-presentation-toolbar')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Exit presentation' })).toHaveCSS('opacity', '0');
  const fillsViewport = await dialog.locator('.html-presentation-stage').evaluate((stage) => {
    const rect = stage.getBoundingClientRect();
    return rect.left === 0 && rect.top === 0 && rect.width === window.innerWidth && rect.height === window.innerHeight;
  });
  expect(fillsViewport).toBe(true);
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Exit presentation' })).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Exit presentation' })).toHaveCSS('opacity', '1');
  await expect(dialog.frameLocator('iframe').getByText('Arrow keys, Space, Page Up/Down')).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.frameLocator('iframe').getByRole('heading', { name: 'Second slide' })).toBeVisible();
});

async function checkBoardPaste(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await expect(page.locator('.canvas-viewport')).toBeVisible();
  const cards = page.locator('.canvas-node');
  const initial = await cards.count();
  const paste = () => page.keyboard.press('ControlOrMeta+v');
  // Point at the board itself, outside the empty state's action buttons.
  await page.mouse.move(350, 420);
  await page.evaluate(() =>
    navigator.clipboard.writeText('# Field notes\n\nSee https://example.org/ for **details**.'),
  );
  await paste();
  const note = cards.filter({ hasText: 'Field notes' });
  await expect(note.locator('strong')).toHaveText('details');
  await expect(cards).toHaveCount(initial + 1);
  const box = (await note.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - 350)).toBeLessThan(5);
  const png = await note.screenshot();
  await page.mouse.move(1080, 470);
  await page.evaluate(async (base64) => {
    const image = await (await fetch(`data:image/png;base64,${base64}`)).blob();
    await navigator.clipboard.write([
      new ClipboardItem({
        'image/png': image,
        'text/plain': new Blob(['https://example.org/image'], { type: 'text/plain' }),
      }),
    ]);
  }, png.toString('base64'));
  const imageCard = page.locator('.canvas-node[data-node-type="image"]');
  const image = imageCard.locator('img');
  await paste();
  await expect(image).toBeInViewport();
  await expect(cards).toHaveCount(initial + 2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(image).toHaveCount(0);
  await expect(cards).toHaveCount(initial + 1);
  await paste();
  await expect(image).toBeVisible();
  await page.reload();
  // The PNG's IHDR counts device pixels. Clipboard encoders can change the
  // compressed bytes, so compare the decoded pixels at their original size.
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  expect(width).toBe(Math.round(box.width * dpr));
  expect(height).toBe(Math.round(box.height * dpr));
  await expect(image).toHaveJSProperty('naturalWidth', width);
  await expect(image).toHaveJSProperty('naturalHeight', height);
  const preserved = await image.evaluate(async (img: HTMLImageElement, base64) => {
    const original = new Image();
    original.src = `data:image/png;base64,${base64}`;
    await original.decode();
    const canvas = document.createElement('canvas');
    canvas.width = original.naturalWidth;
    canvas.height = original.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.globalCompositeOperation = 'copy';
    const pixels = (source: HTMLImageElement) => {
      ctx.drawImage(source, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const expected = pixels(original);
    return pixels(img).every((channel, i) => channel === expected[i]);
  }, png.toString('base64'));
  expect(preserved).toBe(true);
  await expect(imageCard).toHaveCSS('width', '400px');
  await expect(imageCard).toHaveCSS('height', '300px');
  await expect(image).toBeInViewport();
  const frame = (await imageCard.locator('.image-node-viewport').boundingBox())!;
  const displayed = (await image.boundingBox())!;
  const fit = Math.min(frame.width / width, frame.height / height);
  expect(Math.abs(displayed.width - width * fit)).toBeLessThan(1);
  expect(Math.abs(displayed.height - height * fit)).toBeLessThan(1);
  await expect(note).toBeVisible();
  await expect(cards).toHaveCount(initial + 2);
  await page.evaluate(() => navigator.clipboard.writeText('Plain text with several words'));
  await paste();
  const plain = cards.filter({ hasText: 'Plain text with several words' });
  await expect(plain).toBeInViewport();
  await expect(cards).toHaveCount(initial + 3);
  await page.evaluate(() => navigator.clipboard.writeText('https://example.com/source'));
  await plain.getByRole('button', { name: 'Edit' }).click();
  const editor = page.getByRole('textbox', { name: 'Note body' });
  await editor.click();
  await paste();
  await expect(editor).toContainText('https://example.com/source');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(cards).toHaveCount(initial + 3);
  await paste();
  await expect(page.locator('.canvas-node[data-node-type="webpage"]')).toBeInViewport();
  await expect(cards).toHaveCount(initial + 4);
}

async function openPasteBoard(page: Page) {
  const { board } = await (await page.request.post('/api/canvas/boards', { data: { name: 'Clipboard' } })).json();
  await page.request.post('/api/canvas/boards/open', { data: { id: board.id } });
  await page.goto('/workbench');
  await expect(page.getByRole('button', { name: /^Board: Clipboard/ })).toBeVisible();
}

test('native board paste keeps markdown and one screenshot through undo and reload', async ({ page }) => {
  await openPasteBoard(page);
  await checkBoardPaste(page);
});

test('native board paste on Box respects board permissions', async ({ page, browser }) => {
  await withBox(async ({ origin, boards }) => {
    await page.goto(`${origin}/?board=${boards[1]}`);
    await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
    await checkBoardPaste(page);
    for (const subject of ['Robin', 'Alex']) {
      const guest = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
      try {
        await guest.addCookies([{ name: 'fixture-subject', value: subject, url: origin }]);
        const guestPage = await guest.newPage();
        await guestPage.goto(`${origin}/?board=${boards[0]}`);
        await expect(guestPage.locator('html')).toHaveAttribute(
          'data-board-role',
          subject === 'Robin' ? 'read' : 'comment',
        );
        await expect(guestPage.locator('.canvas-viewport')).toBeVisible();
        await guestPage.evaluate(() => navigator.clipboard.writeText('Restricted paste'));
        await guestPage.evaluate(() =>
          document.addEventListener(
            'paste',
            (e) => {
              document.body.dataset.handled = String(e.defaultPrevented);
            },
            { once: true },
          ),
        );
        await guestPage.keyboard.press('ControlOrMeta+v');
        await expect(guestPage.locator('body')).toHaveAttribute('data-handled', 'false');
      } finally {
        await guest.close();
      }
    }
  });
});

test('native board paste at a stationary pointer keeps both notes reachable after reload', async ({ page }) => {
  await withBox(async ({ origin, boards }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`${origin}/?board=${boards[1]}`);
    await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
    await page.mouse.move(850, 450);
    const thoughts = ['First unique thought', 'Second unique thought'];
    for (const text of thoughts) {
      await page.evaluate((value) => navigator.clipboard.writeText(value), text);
      await page.keyboard.press('ControlOrMeta+v');
    }
    const cards = page.locator('.canvas-node');
    await expect(cards).toHaveCount(3);
    await page.reload();
    await expect(cards).toHaveCount(3);
    expectNoCardOverlap(await cards.evaluateAll((all) => all.map((card) => card.getBoundingClientRect().toJSON())));
    for (const text of thoughts) {
      await cards.filter({ hasText: text }).locator('.node-title').click({ trial: true });
    }
  });
});

test('board paste prefers explicit Markdown and deduplicates URI lists', async ({ page }) => {
  await openPasteBoard(page);
  const paste = (formats: Record<string, string>) =>
    page.evaluate((entries) => {
      const clipboardData = new DataTransfer();
      for (const [type, body] of Object.entries(entries)) clipboardData.setData(type, body);
      return document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }));
    }, formats);
  await paste({ 'text/plain': 'Fallback', 'text/markdown': '**Original**' });
  await expect(page.locator('.canvas-node strong')).toHaveText('Original');
  await paste({ 'text/uri-list': '# Source\r\nhttps://example.com\r\nhttps://example.com/', 'text/plain': 'Label' });
  await expect(page.locator('.canvas-node[data-node-type="webpage"]')).toBeInViewport();
  await expect(page.locator('.canvas-node')).toHaveCount(2);
  await paste({ 'text/markdown': '  ', 'text/plain': 'Usable fallback' });
  await expect(page.getByText('Usable fallback', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  expect(await paste({ 'text/plain': 'Do not add behind the dialog' })).toBe(true);
});

async function checkSplitPaste(page: Page, info: TestInfo, edition: string) {
  const cards = page.locator('.canvas-node');
  const before = await cards.count();
  const paste = (text: string) =>
    page.evaluate((body) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', body);
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }));
    }, text);
  const split = page.getByRole('button', { name: /^Split into/ });
  const titles = () => page.locator('.canvas-node .node-title').allTextContents();

  await paste('Just one thought');
  await expect(cards).toHaveCount(before + 1);
  await expect(split).toHaveCount(0);

  await paste('Dark mode\nOffline boards\nVoice notes\nShared cursors\nWeekly digest');
  await expect(split).toHaveText('Split into 5 cards');
  await expect(cards).toHaveCount(before + 2);
  await page.screenshot({ path: info.outputPath(`split-offer-${edition}.png`) });
  await page.setViewportSize({ width: 600, height: 900 });
  const offer = (await page.locator('.action-toast').boundingBox())!;
  const map = (await page.getByTestId('minimap').boundingBox())!;
  expect(offer.height).toBeLessThan(60);
  expect(map.y + map.height).toBeLessThanOrEqual(offer.y);
  await page.screenshot({ path: info.outputPath(`split-offer-600-${edition}.png`) });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Keep one note' }).click();
  await expect(split).toHaveCount(0);
  await expect(cards).toHaveCount(before + 2);

  await paste(
    'Three for the workshop:\n\n1. **Quiet hours**\n   - No pings after six\n2. [x] Paper prototype\n3. Guest week',
  );
  await split.click();
  await expect(split).toHaveCount(0);
  await expect(cards).toHaveCount(before + 6);
  await paste('Red\nGreen\nBlue\nGold');
  await split.click();
  // The count also hits ten with the pasted note still present and Gold not yet rendered.
  await expect
    .poll(titles)
    .toEqual(expect.arrayContaining(['Quiet hours', 'Paper prototype', 'Guest week', 'Red', 'Green', 'Blue', 'Gold']));
  await expect(cards).toHaveCount(before + 10);
  await expect(cards.filter({ hasText: 'No pings after six' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'Three for the workshop:' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'Red' }).last()).toBeInViewport();

  await page.reload();
  await expect(cards).toHaveCount(before + 10);
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
  await page.waitForTimeout(500);
  const boxes = await cards.evaluateAll((all) =>
    all
      .filter((card) =>
        /^(Quiet hours|Paper prototype|Guest week|Red|Green|Blue|Gold)$/.test(
          card.querySelector('.node-title')?.textContent ?? '',
        ),
      )
      .map((card) => card.getBoundingClientRect().toJSON() as DOMRect),
  );
  expect(boxes).toHaveLength(7);
  expectNoCardOverlap(boxes);
  await page.screenshot({ path: info.outputPath(`split-cards-${edition}.png`) });
}

function expectNoCardOverlap(boxes: DOMRect[]) {
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1))
      expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
}

test('a pasted list can be split into one card per idea', async ({ page }, info) => {
  await openPasteBoard(page);
  await checkSplitPaste(page, info, 'local');
});

test('a split keeps a peer edit committed while the note deletion is in flight', async ({ page }) => {
  await openPasteBoard(page);
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'Red\nGreen\nBlue\nGold');
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }));
  });
  await page.route('**/api/canvas/node/*', async (route) => {
    if (route.request().method() !== 'DELETE') return route.continue();
    const path = new URL(route.request().url()).pathname;
    const edit = await page.request.patch(path, { data: { content: 'New peer decision' } });
    expect(edit.ok()).toBe(true);
    await route.continue();
  });
  const deletion = page.waitForResponse(
    (r) => r.request().method() === 'DELETE' && r.url().includes('/api/canvas/node/'),
  );
  await page.getByRole('button', { name: 'Split into 4 cards' }).click();
  expect((await deletion).status()).toBe(409);
  await page.reload();
  const cards = page.locator('.canvas-node');
  await expect(cards).toHaveCount(5);
  await expect(cards.filter({ hasText: 'New peer decision' })).toHaveCount(1);
  expectNoCardOverlap(
    await cards.evaluateAll((all) => all.map((card) => card.getBoundingClientRect().toJSON() as DOMRect)),
  );
});

test('a pasted list can be split into cards on a Box', async ({ page }, info) => {
  await withBox(async ({ origin, boards }) => {
    await page.goto(`${origin}/?board=${boards[1]}`);
    await expect(page.getByText('Reading Review', { exact: true })).toBeVisible();
    await checkSplitPaste(page, info, 'box');
  });
});

test('pasting a URL onto the canvas creates a webpage node', async ({ page, request }) => {
  await openPasteBoard(page);
  await page.evaluate(() => {
    const viewport = document.querySelector('.canvas-viewport');
    if (!(viewport instanceof HTMLElement)) throw new Error('Canvas viewport not found');
    viewport.focus();
    const event = new ClipboardEvent('paste', {
      clipboardData: new DataTransfer(),
      bubbles: true,
      cancelable: true,
    });
    event.clipboardData?.setData('text/plain', 'https://example.com/pasted-url');
    document.dispatchEvent(event);
  });

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.some((node) => node.type === 'webpage' && node.data.url === 'https://example.com/pasted-url');
    })
    .toBe(true);
});

test('dropping a URL onto the canvas creates a webpage node', async ({ page, request }) => {
  await page.goto('/workbench');

  await page.evaluate(() => {
    const viewport = document.querySelector('.canvas-viewport');
    if (!(viewport instanceof HTMLElement)) throw new Error('Canvas viewport not found');
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', 'https://example.com/dropped-url');
    const rect = viewport.getBoundingClientRect();
    viewport.dispatchEvent(
      new DragEvent('dragenter', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        dataTransfer,
      }),
    );
    viewport.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        dataTransfer,
      }),
    );
  });

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      return state.nodes.some((node) => node.type === 'webpage' && node.data.url === 'https://example.com/dropped-url');
    })
    .toBe(true);
});

test('hosts a standard MCP App node and proxies app-only tool calls', async ({ page, request }) => {
  const fixturePath = fileURLToPath(new URL('../fixtures/mcp-app-fixture.ts', import.meta.url));
  const appMessages: unknown[] = [];
  await page.exposeFunction('captureAppMessage', (message: unknown) => appMessages.push(message));
  await page.addInitScript(() => {
    if (window === window.parent) return;
    window.addEventListener('message', (event) => {
      if (event.source === window.parent) {
        void (window as Window & { captureAppMessage: (message: unknown) => Promise<void> }).captureAppMessage(
          event.data,
        );
      }
    });
  });
  const protocolErrors: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Invalid JSON-RPC message')) protocolErrors.push(message.text());
  });

  await page.goto('/workbench');

  const openResponse = await request.post('/api/canvas/mcp-app/open', {
    data: {
      toolName: 'show_counter',
      toolArguments: { initial: 2 },
      transport: {
        type: 'stdio',
        command: 'bun',
        args: ['run', fixturePath],
        cwd: process.cwd(),
      },
    },
  });
  expect(openResponse.ok()).toBe(true);

  const appNode = page.locator('.canvas-node').filter({ hasText: 'Counter App' });
  await expect(appNode).toHaveCount(1);

  // Ext-app nodes are "expand to interact": in inline mode the iframe is
  // covered by an `ext-app-preview-catcher` overlay so a stray click on the
  // canvas doesn't trigger tool calls. The test opens the fullscreen view
  // before proxying calls, matching the intended human interaction path.
  await appNode.getByRole('button', { name: 'Open full view to edit' }).click();

  // Once expanded, the iframe is re-parented into the ExpandedNodeOverlay
  // (`.expanded-overlay-panel`), so the test follows it there for the
  // interactive assertions.
  const expandedPanel = page.locator('.expanded-overlay-panel');
  const frame = expandedPanel.frameLocator('iframe');
  await expect(frame.getByText('Fixture Counter')).toBeVisible();
  await expect(frame.locator('#count')).toHaveText('2');
  await expect
    .poll(async () => frame.locator('body').evaluate((body) => body.scrollHeight - body.clientHeight))
    .toBe(0);

  // Content can exist before the host's loading overlay clears. An ordinary
  // click must wait until the button actually receives pointer input.
  await frame.getByRole('button', { name: 'Increment' }).click();
  await expect(frame.locator('#count')).toHaveText('3');

  await expect
    .poll(
      async () => {
        const state = await currentCanvasState(request);
        const hosted = state.nodes.find((node) => node.type === 'mcp-app' && node.data.title === 'Counter App');
        const appModelContext = hosted?.data.appModelContext as { structuredContent?: { count?: number } } | undefined;
        return appModelContext?.structuredContent?.count ?? null;
      },
      {
        timeout: 15000,
      },
    )
    .toBe(3);

  // Collapse back to inline before the reload so the post-reload assertion
  // exercises the inline iframe (count persisted via appModelContext).
  await expandedPanel.locator('.expanded-close').click();
  await expect(expandedPanel).toHaveCount(0);
  await expect(appNode.frameLocator('iframe:not([inert])').locator('#count')).toHaveText('3');
  const inlineFill = await appNode.evaluate((node) => {
    const iframe = node.querySelector('iframe');
    const host = iframe?.parentElement;
    if (!iframe || !host) return null;
    const iframeRect = iframe.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    return {
      iframeHeight: iframeRect.height,
      hostHeight: hostRect.height,
    };
  });
  expect(inlineFill).not.toBeNull();
  expect(inlineFill!.iframeHeight).toBeGreaterThanOrEqual(inlineFill!.hostHeight - 1);

  await page.reload();
  const reloadedNode = page.locator('.canvas-node').filter({ hasText: 'Counter App' });
  await expect(reloadedNode).toHaveCount(1);
  const reloadedFrame = reloadedNode.frameLocator('iframe');
  await expect(reloadedFrame.locator('#count')).toHaveText('3');
  await selectTheme(page, 'Daylight');
  await expect(reloadedFrame.locator('html')).toHaveCSS('--c-panel', '#FFFFFF');
  expect(appMessages.length).toBeGreaterThan(0);
  expect(appMessages.filter((message) => !JSONRPCMessageSchema.safeParse(message).success)).toEqual([]);
  expect(protocolErrors).toEqual([]);
});

test('MCP App node resize corner stays above iframe preview overlays', async ({ page, request }) => {
  const fixturePath = fileURLToPath(new URL('../fixtures/mcp-app-fixture.ts', import.meta.url));

  await page.goto('/workbench');

  const openResponse = await request.post('/api/canvas/mcp-app/open', {
    data: {
      toolName: 'show_counter',
      toolArguments: { initial: 1 },
      title: 'Resize Handle App',
      transport: {
        type: 'stdio',
        command: 'bun',
        args: ['run', fixturePath],
        cwd: process.cwd(),
      },
    },
  });
  expect(openResponse.ok()).toBe(true);

  const appNode = page.locator('.canvas-node').filter({ hasText: 'Resize Handle App' });
  await expect(appNode).toHaveCount(1);
  // The minimap floats at the region's bottom-right, where the app-open fit
  // can land this node's corner — hide it so elementFromPoint probes the
  // node's own stacking (what this test is about), not an unrelated overlay.
  await openSettingsItem(page, 'Minimap');
  const handle = appNode.locator('.node-resize-handle');

  const hitTarget = await handle.evaluate((element) => {
    const handleRect = element.getBoundingClientRect();
    const node = element.closest('.canvas-node');
    const nodeRect = node?.getBoundingClientRect();
    if (!nodeRect) throw new Error('Resize handle is not inside a canvas node.');
    const hit = document.elementFromPoint(nodeRect.right - 4, nodeRect.bottom - 4);
    return {
      width: handleRect.width,
      height: handleRect.height,
      cursor: getComputedStyle(element).cursor,
      hitIsHandle: hit === element || element.contains(hit),
    };
  });
  expect(hitTarget).toEqual({
    width: 32,
    height: 32,
    cursor: 'nwse-resize',
    hitIsHandle: true,
  });

  const initialState = await currentCanvasState(request);
  const initialNode = initialState.nodes.find(
    (node) => node.type === 'mcp-app' && node.data.title === 'Resize Handle App',
  );
  if (!initialNode) throw new Error('Resize Handle App node missing from canvas state.');

  // The app-open flow pans/fits the viewport; under full-suite load that
  // animation can still be in flight here, leaving these coordinates stale by
  // mouse-down time (the pointer then misses the resize handle entirely).
  // Interact only once the node's box has held still across two reads.
  let settledBox = await appNode.boundingBox();
  await expect
    .poll(async () => {
      const next = await appNode.boundingBox();
      const stable =
        !!settledBox &&
        !!next &&
        Math.abs(next.x - settledBox.x) < 0.5 &&
        Math.abs(next.y - settledBox.y) < 0.5 &&
        Math.abs(next.width - settledBox.width) < 0.5 &&
        Math.abs(next.height - settledBox.height) < 0.5;
      settledBox = next;
      return stable;
    })
    .toBe(true);
  const box = settledBox;
  if (!box) throw new Error('Resize Handle App node is not visible.');
  await page.mouse.move(box.x + box.width - 8, box.y + box.height - 8);
  await page.mouse.down();
  await expect
    .poll(async () => page.locator('html').evaluate((html) => html.classList.contains('is-node-resizing')))
    .toBe(true);
  const activeResizeStyles = await appNode.evaluate((node) => {
    const iframe = node.querySelector('iframe');
    const previewCatcher = node.querySelector('.ext-app-preview-catcher');
    return {
      nodeTransitionProperty: getComputedStyle(node).transitionProperty,
      iframePointerEvents: iframe ? getComputedStyle(iframe).pointerEvents : null,
      previewCatcherPointerEvents: previewCatcher ? getComputedStyle(previewCatcher).pointerEvents : null,
    };
  });
  expect(activeResizeStyles).toEqual({
    nodeTransitionProperty: 'box-shadow',
    iframePointerEvents: 'none',
    previewCatcherPointerEvents: 'none',
  });
  await page.mouse.move(box.x + box.width + 72, box.y + box.height + 44, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => page.locator('html').evaluate((html) => html.classList.contains('is-node-resizing')))
    .toBe(false);

  await expect
    .poll(async () => {
      const state = await currentCanvasState(request);
      const resized = state.nodes.find((node) => node.type === 'mcp-app' && node.data.title === 'Resize Handle App');
      if (!resized) return false;
      return resized.size.width > initialNode.size.width && resized.size.height > initialNode.size.height;
    })
    .toBe(true);

  const manualSize = (await currentCanvasState(request)).nodes.find((node) => node.id === initialNode.id)?.size;
  if (!manualSize) throw new Error('Manually resized app missing from canvas state.');
  // An app can report its natural height after the user has sized its card.
  // Use the real protocol, then a ping barrier and paint ticks so the host has
  // processed the notification and any deferred geometry write before checking.
  await appNode
    .locator('iframe')
    .contentFrame()
    .locator('body')
    .evaluate(async () => {
      await new Promise<void>((resolve) => {
        const id = 'manual-resize-barrier';
        const onMessage = (event: MessageEvent) => {
          if (event.source !== window.parent || event.data?.id !== id) return;
          window.removeEventListener('message', onMessage);
          resolve();
        };
        window.addEventListener('message', onMessage);
        window.parent.postMessage(
          { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 900 } },
          '*',
        );
        window.parent.postMessage({ jsonrpc: '2.0', method: 'ping', id }, '*');
      });
    });
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await expect(appNode).toHaveCSS('width', `${manualSize.width}px`);
  await expect(appNode).toHaveCSS('height', `${manualSize.height}px`);
  expect((await currentCanvasState(request)).nodes.find((node) => node.id === initialNode.id)?.size).toEqual(
    manualSize,
  );
});

test('MCP App fullscreen dimensions settle after layout and edits persist (#62)', async ({ page, request }) => {
  const fixturePath = fileURLToPath(new URL('../fixtures/mcp-app-fixture.ts', import.meta.url));

  await page.goto('/workbench');

  const openResponse = await request.post('/api/canvas/mcp-app/open', {
    data: {
      toolName: 'show_counter',
      toolArguments: { initial: 2, editor: true },
      title: 'Persistent Editor App',
      transport: {
        type: 'stdio',
        command: 'bun',
        args: ['run', fixturePath],
        cwd: process.cwd(),
      },
    },
  });
  expect(openResponse.ok()).toBe(true);

  const appNode = page.locator('.canvas-node').filter({ hasText: 'Persistent Editor App' });
  await expect(appNode).toHaveCount(1);

  const panel = page.locator('.expanded-overlay-panel');
  // The shared host must initialize on the first mount, without close/reopen
  // recovery or bootstrap notifications sent before the SDK is ready.
  const openFullscreenEditor = async () => {
    await appNode.getByRole('button', { name: 'Open full view to edit' }).click();
    await expect(panel.frameLocator('iframe').getByText('Fixture Editor')).toBeVisible();
  };

  await openFullscreenEditor();
  const frame = panel.frameLocator('iframe');
  await expect(frame.getByText('No saved edit')).toBeVisible();
  // #62: expansion must deliver the post-layout fullscreen dimensions, not the
  // stale inline frame size that caused hosted apps to clip reflowed text.
  await expect
    .poll(async () => {
      const iframeBox = await panel.locator('iframe').boundingBox();
      const reported = await frame.locator('#host-dimensions').evaluate((element) => ({
        width: Number(element.getAttribute('data-width')),
        height: Number(element.getAttribute('data-height')),
      }));
      if (!iframeBox) return Number.POSITIVE_INFINITY;
      return Math.max(Math.abs(reported.width - iframeBox.width), Math.abs(reported.height - iframeBox.height));
    })
    .toBeLessThan(4);
  const reportedFullscreenHeight = Number(await frame.locator('#host-dimensions').getAttribute('data-height'));
  expect(reportedFullscreenHeight).toBeGreaterThan(600);
  await frame.getByRole('button', { name: 'Add Manual Edit' }).click();
  await expect(frame.getByText('Saved manual edit')).toBeVisible();

  // Either the widget's plain text or a later checkpoint tool result may be
  // the latest model context. Both must carry the saved edit; reopening below
  // independently checks the persisted document, not its context formatting.
  await expect
    .poll(
      async () => {
        const state = await currentCanvasState(request);
        const hosted = state.nodes.find(
          (node) => node.type === 'mcp-app' && node.data.title === 'Persistent Editor App',
        );
        const appModelContext = hosted?.data.appModelContext as { content?: Array<{ text?: string }> } | undefined;
        const text = appModelContext?.content?.[0]?.text;
        return text?.startsWith('{') ? (JSON.parse(text) as { note?: string }).note : (text ?? null);
      },
      {
        timeout: 15000,
      },
    )
    .toBe('Saved manual edit');

  await panel.locator('.expanded-close').click();
  await openFullscreenEditor();
  const reopenedFrame = panel.frameLocator('iframe');
  await expect(reopenedFrame.getByText('Saved manual edit')).toBeVisible();
});

test('a Source-saved task persists when the card is immediately expanded and closed during its save', async ({
  page,
  request,
}) => {
  const original =
    '# Scratch note\n\nOriginal human-test baseline.\n\n- [ ] First checkbox\n- [ ] Second checkbox\n\nUse this card for Source/Document, saves, receipts and conflict tests. You may edit it freely.\n';
  const appended = `${original}\nBeta saved line.\n- [ ] Persistence checkbox\n`;
  const expected = appended.replace('- [ ] Persistence checkbox', '- [x] Persistence checkbox');
  const { id } = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Scratch note', content: original, x: 300, y: 180, width: 650, height: 180 },
    })
  ).json()) as { id: string };
  await page.goto('/workbench');
  const card = page.locator(`.canvas-node[data-node-id="${id}"]`);
  await card.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
  const overlay = page.locator('.expanded-overlay-panel');
  await overlay.getByRole('button', { name: '</> Source', exact: true }).click();
  await overlay.locator('textarea').fill(appended);
  const waitForSave = () =>
    page.waitForResponse(
      (response) => response.request().method() === 'PATCH' && response.url().endsWith(`/api/canvas/node/${id}`),
    );
  const saved = waitForSave();
  await overlay.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await overlay.getByRole('button', { name: 'Back to document', exact: true }).click();
  await page.keyboard.press('Escape');

  let releaseRender!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseRender = resolve;
  });
  let renderStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    renderStarted = resolve;
  });
  await page.route('**/api/render', async (route) => {
    if (route.request().postDataJSON().markdown === expected) {
      renderStarted();
      await held;
    }
    await route.continue();
  });
  const checked = waitForSave();
  await card.getByRole('checkbox').last().click({ delay: 120 });
  await started;
  await card.getByRole('button', { name: 'Expand (focus mode)', exact: true }).click();
  await page.keyboard.press('Escape');
  releaseRender();
  expect((await checked).status()).toBe(200);
  await expect.poll(async () => (await (await request.get(`/api/canvas/node/${id}`)).json()).content).toBe(expected);
  await page.reload();
  await expect(card.getByRole('checkbox').last()).toBeChecked();
});

test('expanded task ticking preserves a peer update accepted while the editor is open', async ({ page, request }) => {
  const { id } = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Peer checklist', content: '- [ ] Original task', x: 300, y: 180 },
    })
  ).json()) as { id: string };
  await page.goto('/workbench');
  await page
    .locator(`.canvas-node[data-node-id="${id}"]`)
    .getByRole('button', { name: 'Expand (focus mode)', exact: true })
    .click();
  const editor = page.locator('.expanded-overlay-panel .md-reader-content');
  await expect(editor.getByRole('checkbox')).toHaveCount(1);
  expect(
    (await request.patch(`/api/canvas/node/${id}`, { data: { content: '- [ ] Original task\n- [ ] Peer task' } })).ok(),
  ).toBe(true);
  await expect(editor.getByRole('checkbox')).toHaveCount(2);
  await editor.getByRole('checkbox').first().click();
  await expect
    .poll(async () => (await (await request.get(`/api/canvas/node/${id}`)).json()).content)
    .toMatch(/-\s+\[x\]\s+Original task/);
  // Accepted updates must still refresh after a local edit has been saved.
  expect(
    (
      await request.patch(`/api/canvas/node/${id}`, {
        data: { content: '- [x] Original task\n- [ ] Peer task\n- [ ] Later peer task' },
      })
    ).ok(),
  ).toBe(true);
  await expect(editor.getByRole('checkbox')).toHaveCount(3);
  await editor.getByRole('checkbox').last().click();
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await (await request.get(`/api/canvas/node/${id}`)).json()).content)
    .toMatch(/-\s+\[x\]\s+Later peer task/);
  const canonical = (await (await request.get(`/api/canvas/node/${id}`)).json()).content as string;
  expect(canonical).toMatch(/-\s+\[x\]\s+Original task/);
  expect(canonical).toMatch(/-\s+\[ \]\s+Peer task/);
  await page.reload();
  const card = page.locator(`.canvas-node[data-node-id="${id}"]`);
  await expect(card.getByRole('checkbox')).toHaveCount(3);
  await expect(card.getByRole('checkbox').first()).toBeChecked();
  await expect(card.getByRole('checkbox').nth(1)).not.toBeChecked();
  await expect(card.getByRole('checkbox').last()).toBeChecked();
});

test('task checkboxes tick on the CARD and persist to the node content', async ({ page, request }) => {
  const note = (await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Checklist',
        content:
          '- [ ] hover tooltips on a deliberately long task line that wraps within this card\n- [x] ungroup parity\n- [ ] steer loop',
        x: 400,
        y: 200,
        width: 360,
        height: 240,
      },
    })
  ).json()) as { id: string };
  await page.goto('/workbench');
  const card = page.locator('.canvas-node').filter({ hasText: 'Checklist' });
  const boxes = card.locator('input[type="checkbox"]');
  await expect(boxes).toHaveCount(3);
  await expect(boxes.nth(0)).toBeEnabled();

  await boxes.nth(0).click();
  await expect
    .poll(async () => {
      const state = (await (await request.get(`/api/canvas/node/${note.id}`)).json()) as { content?: string };
      return state.content;
    })
    .toBe(
      '- [x] hover tooltips on a deliberately long task line that wraps within this card\n- [x] ungroup parity\n- [ ] steer loop',
    );
  // The re-render keeps it ticked; unticking the second one works too.
  await expect(boxes.nth(0)).toBeChecked();
  // The whole gutter is a target — a click on the row LEFT of the text (not on
  // the 15px input itself) toggles too, for imprecise surfaces.
  const row3 = card.locator('.node-body li').nth(2);
  await row3.click({ position: { x: 2, y: 10 } });
  await expect
    .poll(async () => {
      const state = (await (await request.get(`/api/canvas/node/${note.id}`)).json()) as { content?: string };
      return state.content?.split('\n')[2];
    })
    .toBe('- [x] steer loop');
  await boxes.nth(1).click();
  await expect
    .poll(async () => {
      const state = (await (await request.get(`/api/canvas/node/${note.id}`)).json()) as { content?: string };
      return state.content;
    })
    .toBe(
      '- [x] hover tooltips on a deliberately long task line that wraps within this card\n- [ ] ungroup parity\n- [x] steer loop',
    );

  // A HUMAN-speed press: pointer down, ~120ms hold, up. The press itself
  // re-renders the node (bring-to-front) — if a re-render rebuilds the
  // markdown DOM, the pressed box is swapped mid-press and no click fires
  // (fast synthetic clicks win that race, which is how it shipped broken).
  const slowTarget = boxes.nth(1);
  // Wait for the preceding save's DOM replacement before starting the press.
  await slowTarget.hover();
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await expect
    .poll(async () => {
      const state = (await (await request.get(`/api/canvas/node/${note.id}`)).json()) as { content?: string };
      return state.content?.split('\n')[1];
    })
    .toBe('- [x] ungroup parity');

  // EXPANDED view: ticking works there too (the property must reach the
  // serialized attribute), and Esc-closing the focused editor must NOT wipe
  // the document via a detached-blur save.
  await card.getByLabel('Expand (focus mode)').click();
  const overlay = page.locator('.expanded-overlay-panel');
  await expect(overlay).toBeVisible();
  const expandedBox = overlay.locator('.md-reader-content input[type="checkbox"]').nth(1);
  await expect(expandedBox).toBeEnabled();
  await expandedBox.click();
  await page.waitForTimeout(1000); // debounced editor save
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
  await page.waitForTimeout(600); // any (wrong) unmount save would land here
  const finalContent = ((await (await request.get(`/api/canvas/node/${note.id}`)).json()) as { content?: string })
    .content;
  expect(finalContent).toContain('[ ]  ungroup parity');
  expect(finalContent?.length ?? 0).toBeGreaterThan(60);
});

test('ordinary card checkbox changes only the rendered task, not examples or raw HTML', async ({ page, request }) => {
  const markdown = [
    '# Source mapping',
    '',
    '<template>',
    '',
    '> - [ ] hidden template task',
    '',
    '</template>',
    '',
    '```md',
    '- [ ] fenced example',
    '```',
    '',
    '<span><input data-pmx-task type="checkbox" disabled></span>',
    '',
    '> - [ ] quoted task',
    '',
    '    - [ ] indented example',
    '',
    '- [X] ordinary task',
    '- [ ] loose task',
    '',
    '  another paragraph',
  ].join('\n');
  const created = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Exact task source', content: markdown, x: 200, y: 160, width: 460, height: 560 },
  });
  const note = (await created.json()) as { id: string };
  await page.goto('/workbench');
  const card = page.locator(`.canvas-node[data-node-id="${note.id}"]`);
  const quoted = card.locator('blockquote input[type="checkbox"]');
  await expect(quoted).toBeEnabled();
  await quoted.hover();
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  const canonical = async () =>
    ((await (await request.get(`/api/canvas/node/${note.id}`)).json()) as { content: string }).content;
  await expect.poll(canonical).toBe(markdown.replace('> - [ ] quoted task', '> - [x] quoted task'));
  await page.reload();
  await expect(quoted).toBeChecked();
  await expect(card.locator('.node-body span input')).toBeDisabled();
  await quoted.click();
  await expect.poll(canonical).toBe(markdown);
});

test('short notes stand out only when they fit and documents keep their reading size', async ({ page, request }) => {
  const content = 'Can we **keep the pine**? See the [survey](https://example.org/survey).';
  const { id } = await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Site choice', content, x: 80, y: 80, width: 360, height: 180 },
    })
  ).json();
  await page.goto('/workbench');
  const card = page.locator(`[data-node-id="${id}"]`);
  const first = card.locator('.md-card-content p').first();
  await expect(first).toHaveCSS('font-size', '20px');
  await expect(first.getByRole('link')).toHaveAttribute('href', 'https://example.org/survey');
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toHaveCSS('font-size', '15px');
  await page.getByRole('button', { name: 'Source' }).click();
  await expect(page.locator('.md-editor-split textarea')).toHaveValue(content);
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  const paragraph = 'Check the slope and measure the roots. '.repeat(4).slice(0, 140);
  const url = `/api/canvas/node/${id}`;
  await request.patch(url, { data: { content: paragraph } });
  await expect(first).toHaveText(paragraph);
  await expect(first).toHaveCSS('font-size', '12px');
  await request.patch(url, { data: { size: { width: 360, height: 360 } } });
  await expect(first).toHaveCSS('font-size', '20px');
  for (const body of [
    `${paragraph}.`,
    'First paragraph.\n\nSecond paragraph.',
    'See `survey.md`.',
    '## Survey\n\nNotes',
  ]) {
    await request.patch(url, { data: { content: body } });
    await expect(card).toContainText(body.split('\n').pop()!.replaceAll('`', ''));
    await expect(first).toHaveCSS('font-size', '12px');
  }
  await page.reload();
  await expect(card.getByRole('heading')).toHaveText('Survey');
  await expect(first).toHaveCSS('font-size', '12px');
  await expect(card).toHaveCSS('height', '360px');
});

test('short notes refit when the body font loads after the card', async ({ page, request }) => {
  const font = Promise.withResolvers<void>();
  await page.route('**/ibm-plex-sans-latin-400-normal.woff2', async (route) => {
    await font.promise;
    await route.continue();
  });
  const content =
    'Build on the slope to keep Grandpa’s pine. With larch, the cabin costs £49,000 including £6,000 for foundations. Our limit is £50,000.';
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', content, x: 80, y: 80, width: 360, height: 216 },
  });
  await page.goto('/workbench', { waitUntil: 'domcontentloaded' });
  const paragraph = page.getByText(content, { exact: true });
  try {
    await expect(paragraph).toBeVisible();
    await page.evaluate(() => document.fonts.load('500 12px "IBM Plex Sans"'));
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  } finally {
    font.resolve();
  }
  await page.evaluate(() => document.fonts.ready);
  await expect(paragraph).toHaveCSS('font-size', '20px');
});

test('markdown edit opens inline WYSIWYG mode, not raw source mode', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Editable note',
      content: '# Title\n\nParagraph text',
      x: 640,
      y: 260,
    },
  });

  await page.goto('/workbench');

  const note = page.locator('.canvas-node').filter({ hasText: 'Editable note' });
  await expect(note).toHaveCount(1);

  await note.getByRole('button', { name: 'Edit' }).click();

  const overlay = page.locator('.expanded-overlay-panel');
  await expect(overlay).toBeVisible();

  const editor = overlay.locator('.md-reader-content');
  await expect(editor).toBeVisible();
  await expect(editor).toHaveJSProperty('isContentEditable', true);
  await expect(page.locator('.md-editor-split')).toHaveCount(0);
  await expect(overlay.locator('.md-edit-fab')).toContainText('Source');
});

test('Markdown heading controls work without selecting text', async ({ page, request }) => {
  await page.setViewportSize({ width: 600, height: 900 });
  const body = Array.from({ length: 40 }, (_, index) => `Trail observation ${index + 1}.`).join('\n\n');
  const response = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Field notes',
      content: body,
      x: 30,
      y: 40,
      width: 360,
      height: 180,
    },
  });
  const { id } = await response.json();
  const neighbor = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Other card', content: '## Untouched', x: 30, y: 320, width: 360, height: 180 },
  });
  const neighborId = (await neighbor.json()).id;
  await page.goto('/workbench');
  const card = page.locator(`[data-node-id="${id}"]`);
  await expect(card.locator('.md-card-actions button')).toHaveText(['Edit']);
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Note body' });
  const bar = page.getByRole('group', { name: 'Text formatting' });
  await expect(bar.getByRole('button', { name: 'Inline code' })).toBeDisabled();
  await expect(bar.getByRole('button', { name: 'Inline code' })).toBeInViewport();
  await editor.press('Control+End');
  await expect.poll(() => page.locator('.md-reader').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(bar.getByRole('button', { name: /^Bold/ })).toBeInViewport();
  await expect(bar.getByRole('button', { name: /^Link/ })).toBeInViewport();
  await editor.press('Enter');
  await page.getByRole('button', { name: 'Heading 2', exact: true }).click();
  await page.keyboard.type('North ridge');
  await expect(editor.getByRole('heading', { level: 2 })).toHaveText('North ridge');
  await editor.press('Control+s');
  const saved = async () => (await (await request.get(`/api/canvas/node/${id}`)).json()).content;
  await expect.poll(saved).toBe(`${body}\n\n## North ridge`);
  await page.reload();
  await expect(page.locator(`[data-node-id="${neighborId}"] h2`)).toHaveText('Untouched');
  await expect(card.getByRole('heading', { level: 2 })).toHaveText('North ridge');
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  await editor.getByRole('heading', { level: 2 }).click();
  await page.getByRole('button', { name: 'Paragraph', exact: true }).click();
  await expect.poll(saved).toBe(`${body}\n\nNorth ridge`);
  await editor.press('Home');
  await editor.press('Shift+End');
  await bar.getByRole('button', { name: 'Inline code' }).click();
  await expect.poll(saved).toBe(`${body}\n\n\`North ridge\``);
});

test('inline markdown save updates authoritative canvas node content', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Inline editable note',
      content: 'Original paragraph',
      x: 640,
      y: 260,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await page.goto('/workbench');

  const note = page.locator('.canvas-node').filter({ hasText: 'Inline editable note' });
  await expect(note).toHaveCount(1);
  await note.getByRole('button', { name: 'Edit' }).click();

  const overlay = page.locator('.expanded-overlay-panel');
  await expect(overlay).toBeVisible();

  const editor = overlay.locator('.md-reader-content');
  await expect(editor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Updated paragraph');
  await expect(editor).toContainText('Updated paragraph');
  await page.keyboard.press('Tab');

  await expect
    .poll(
      async () => {
        const response = await request.get(`/api/canvas/node/${created.id}`);
        const node = (await response.json()) as { data: Record<string, unknown> };
        return node.data.content;
      },
      {
        timeout: 15000,
      },
    )
    .toBe('Updated paragraph');
  await page.keyboard.press('Escape');
  await note.getByRole('button', { name: 'Expand (focus mode)' }).click();
  await expect(editor).toHaveText('Updated paragraph');
  await expect(editor).not.toBeFocused();
});

test('saves snapshots from the toolbar', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Snapshot target',
      content: 'Ready for snapshot',
      x: 560,
      y: 240,
    },
  });

  await page.goto('/workbench');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Snapshot target' })).toHaveCount(1);

  await openSettingsItem(page, 'Snapshots');
  await expect(page.locator('.snapshot-panel')).toBeVisible();
  await page.locator('.snapshot-name-input').fill('Toolbar snapshot');
  await page.locator('.snapshot-save-btn').click();

  await expect(page.locator('.snapshot-item-name')).toContainText('Toolbar snapshot');
  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/snapshots');
      const snapshots = (await response.json()) as Array<{ name: string }>;
      return snapshots.map((snapshot) => snapshot.name).join(',');
    })
    .toContain('Toolbar snapshot');
});

test('snapshot failures stay visible and retry through the History drawer', async ({ page, request }, testInfo) => {
  const original = await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Original', content: 'Original body', x: 100, y: 100 },
    })
  ).json();
  const removed = await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Removed', x: 550, y: 100 },
    })
  ).json();
  const saved = await (
    await request.post('/api/canvas/snapshots', {
      data: { name: 'Before session · Audit agent · 12:00' },
    })
  ).json();
  const snapshotId = saved.snapshot.id as string;
  await request.patch(`/api/canvas/node/${original.id}`, { data: { title: 'Changed' } });
  await request.delete(`/api/canvas/node/${removed.id}`);
  for (const [index, title] of ['Added one', 'Added two'].entries()) {
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title, x: 100 + index * 450, y: 400 },
    });
  }
  // Keep the session below the fold: a mutation failure must not scroll out of sight.
  for (let index = 0; index < 8; index++) {
    await request.patch(`/api/canvas/node/${original.id}`, { data: { title: `Changed ${index}` } });
    await request.post('/api/canvas/snapshots', { data: { name: `Earlier checkpoint ${index}` } });
  }
  await request.patch(`/api/canvas/node/${original.id}`, { data: { title: 'Changed for retry' } });
  let failure: 'diff' | 'save' | 'restore' | 'delete' | null = 'diff';
  await page.route('**/api/canvas/snapshots**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const fail =
      (failure === 'diff' && url.pathname.endsWith('/diff')) ||
      (failure === 'save' && url.pathname.endsWith('/snapshots') && req.method() === 'POST') ||
      (failure === 'restore' && url.pathname.endsWith(snapshotId) && req.method() === 'POST') ||
      (failure === 'delete' && req.method() === 'DELETE');
    if (fail) {
      expect(req.headers()['x-pmx-workbench']).toBe('1');
      await route.fulfill({ status: 503, json: { ok: false, error: 'Unavailable' } });
    } else await route.continue();
  });
  await page.goto('/workbench');
  await openSettingsItem(page, 'Snapshots');
  const drawer = page.getByRole('dialog', { name: 'History', exact: true });
  const session = drawer.getByTestId('history-session');
  await expect(session).toBeVisible();
  await session.scrollIntoViewIfNeeded();
  await drawer.screenshot({ path: testInfo.outputPath('history-default.png') });
  await session.getByRole('button', { name: 'View diff' }).click();
  await expect(drawer.getByRole('alert')).toContainText('Could not compare');
  await expect(drawer).not.toContainText('0 added');
  await drawer.screenshot({ path: testInfo.outputPath('history-diff-error.png') });
  failure = null;
  await session.getByRole('button', { name: 'Retry diff' }).click();
  await expect(session).toContainText('2 added · 1 removed · 1 modified');
  await expect(drawer.getByRole('alert')).toHaveCount(0);
  await drawer.screenshot({ path: testInfo.outputPath('history-recovered.png') });

  failure = 'save';
  await drawer.getByRole('textbox', { name: 'Snapshot name' }).fill('Retry checkpoint');
  await drawer.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(drawer.getByRole('alert')).toContainText('Could not save');
  await expect(drawer.getByRole('alert')).toBeInViewport();
  await expect(drawer.getByRole('textbox')).toHaveValue('Retry checkpoint');
  await drawer.screenshot({ path: testInfo.outputPath('history-save-error.png') });
  failure = null;
  await drawer.getByRole('button', { name: 'Save', exact: true }).click();
  const manual = drawer.getByTestId('history-snapshot').filter({ hasText: 'Retry checkpoint' });
  await expect(manual).toBeVisible();

  failure = 'delete';
  await manual.getByRole('button', { name: 'Delete snapshot' }).click();
  await manual.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(drawer.getByRole('alert')).toContainText('Could not delete');
  await expect(drawer.getByRole('alert')).toBeInViewport();
  await expect(manual).toBeVisible();
  await drawer.screenshot({ path: testInfo.outputPath('history-delete-error.png') });
  failure = null;
  await manual.getByRole('button', { name: 'Delete snapshot' }).click();
  await manual.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(manual).toHaveCount(0);

  failure = 'restore';
  await session.getByRole('button', { name: 'Restore pre-state' }).click();
  await session.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(drawer.getByRole('alert')).toContainText('Could not confirm the restore');
  await expect(drawer.getByRole('alert')).toBeInViewport();
  await expect(drawer).toBeVisible();
  await drawer.screenshot({ path: testInfo.outputPath('history-restore-error.png') });
  failure = null;
  await session.getByRole('button', { name: 'Restore pre-state' }).click();
  await session.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator(`[data-node-id="${original.id}"] .node-title`)).toHaveText('Original');
  await expect(page.locator(`[data-node-id="${removed.id}"]`)).toBeVisible();
});

test('restores snapshots from the toolbar only after confirmation', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Restore target',
      content: 'Original snapshot body',
      x: 560,
      y: 240,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  const saveResponse = await request.post('/api/canvas/snapshots', {
    data: { name: 'Toolbar restore snapshot' },
  });
  expect(saveResponse.ok()).toBe(true);

  await request.patch(`/api/canvas/node/${created.id}`, {
    data: { title: 'Mutated title' },
  });

  await page.goto('/workbench');

  await openSettingsItem(page, 'Snapshots');
  await expect(page.locator('.snapshot-panel')).toBeVisible();
  await expect(page.locator('.snapshot-restore-note')).toContainText('Restoring replaces the current canvas');

  const snapshotItem = page.locator('.snapshot-item').filter({ hasText: 'Toolbar restore snapshot' });
  await snapshotItem.getByRole('button', { name: 'Restore' }).click();
  await expect(snapshotItem.getByRole('button', { name: 'Confirm' })).toBeVisible();

  const preConfirm = await request.get(`/api/canvas/node/${created.id}`);
  const preConfirmNode = (await preConfirm.json()) as { data: Record<string, unknown> };
  expect(preConfirmNode.data.title).toBe('Mutated title');

  await snapshotItem.getByRole('button', { name: 'Confirm' }).click();

  await expect
    .poll(async () => {
      const response = await request.get(`/api/canvas/node/${created.id}`);
      const node = (await response.json()) as { data: Record<string, unknown> };
      return node.data.title;
    })
    .toBe('Restore target');
});

test('zooming promotes the world layer, settling demotes it so text re-rasters crisp', async ({ page, request }) => {
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');
  const willChange = () =>
    page.evaluate(() => (document.querySelector('.canvas-world') as HTMLElement | null)?.style.willChange ?? '');
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(willChange, { timeout: 1000 }).toBe('transform');
  await expect.poll(willChange, { timeout: 3000 }).toBe('auto');
});

test('zoomed-out cards keep hints readable without per-hint backdrop filters', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Overview', content: 'Note', x: 400, y: 400, width: 640, height: 500 },
  });
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 0.25 } });
  await page.goto('/workbench');
  const expand = page.getByRole('button', { name: 'Expand (focus mode)', exact: true });
  const hint = toolbarTooltip(expand);
  await expect(hint).toHaveCSS('opacity', '0');
  await expect(hint).toHaveCSS('backdrop-filter', 'none');
  await expand.hover();
  await expect(hint).toHaveCSS('opacity', '1');
  await expect(hint).toBeInViewport();
  await page.mouse.move(700, 500);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(650, 450);
  const camera = await renderedCamera(page);
  const layer = await page.locator('.canvas-world').evaluate((world) => getComputedStyle(world).willChange);
  await page.mouse.up({ button: 'middle' });
  expect(camera).toEqual({ x: -50, y: -50, scale: 0.25 });
  expect(layer).toBe('auto');
});

test('toolbar tooltips dismiss after pointer-triggered actions', async ({ page }) => {
  await page.goto('/workbench');

  const buttons = [page.getByRole('button', { name: 'Zoom in' }), page.getByRole('button', { name: 'Fit canvas' })];

  for (const button of buttons) {
    await button.hover();
    await expect.poll(async () => tooltipOpacity(button)).toBeGreaterThan(0.9);
    // Opacity is an intermediate — assert the tooltip actually SHOWS.
    // toBeInViewport is IntersectionObserver-backed, which accounts for
    // ancestor clipping: the bar's overflow:hidden shipped fully-clipped
    // tooltips while the opacity assertion stayed green.
    await expect(
      button.locator('xpath=ancestor::*[contains(@class,"toolbar-tooltip-anchor")]').locator('.toolbar-tooltip'),
    ).toBeInViewport({
      ratio: 0.9,
    });

    await button.click();
    await page.mouse.move(80, 860);

    await expect.poll(async () => tooltipOpacity(button)).toBeLessThan(0.1);
  }
});

test('dark bar-chart viewer keeps tooltip without the bright hover cursor overlay', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/graph', {
    data: {
      title: 'Hover cursor check',
      graphType: 'bar',
      data: [
        { label: 'Documentation', value: 50 },
        { label: 'Testing', value: 33 },
        { label: 'Release', value: 25 },
      ],
      xKey: 'label',
      yKey: 'value',
      color: '#3ec668',
    },
  });
  const created = (await createResponse.json()) as { url: string };

  await page.goto(`${created.url}&theme=harbor`);

  const firstBar = page.locator('.recharts-bar-rectangle').first();
  await expect(firstBar).toBeVisible();
  await firstBar.hover();

  await expect(page.locator('.recharts-tooltip-wrapper')).toContainText('Documentation');
  await expect(page.locator('.recharts-tooltip-cursor')).toHaveCount(0);
});

test('iframe-backed graph and json-render nodes avoid the sandbox escape warning', async ({ page, request }) => {
  const warnings: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'warning' || msg.type() === 'error') warnings.push(msg.text());
  });
  page.on('pageerror', (error) => warnings.push(error.message));

  await request.post('/api/canvas/graph', {
    data: {
      title: 'Latency trend',
      graphType: 'line',
      data: [
        { week: 'W15', latency: 220 },
        { week: 'W16', latency: 205 },
        { week: 'W17', latency: 198 },
      ],
      xKey: 'week',
      yKey: 'latency',
      color: '#e9c46a',
      x: 420,
      y: 220,
      width: 420,
      height: 320,
    },
  });

  await request.post('/api/canvas/json-render', {
    data: {
      title: 'Structured summary',
      spec: {
        root: 'card',
        elements: {
          card: {
            type: 'Card',
            props: { title: 'Release Summary', description: 'Structured canvas surface' },
            children: ['body'],
          },
          body: {
            type: 'Text',
            props: { text: 'All checks green except the integration suite threshold.' },
            children: [],
          },
        },
      },
      x: 900,
      y: 220,
      width: 420,
      height: 320,
    },
  });

  await page.goto('/workbench');

  const graphNode = page.locator('.canvas-node').filter({ hasText: 'Latency trend' });
  const jsonNode = page.locator('.canvas-node').filter({ hasText: 'Structured summary' });
  await expect(graphNode).toHaveCount(1);
  await expect(jsonNode).toHaveCount(1);

  await expect(graphNode.locator('iframe')).toHaveAttribute('sandbox', /allow-scripts/);
  await expect(graphNode.locator('iframe')).not.toHaveAttribute('sandbox', /allow-same-origin/);
  await expect(jsonNode.locator('iframe')).toHaveAttribute('sandbox', /allow-scripts/);
  await expect(jsonNode.locator('iframe')).not.toHaveAttribute('sandbox', /allow-same-origin/);

  await expect(graphNode.frameLocator('iframe').locator('.recharts-responsive-container')).toBeVisible();
  await expect(jsonNode.frameLocator('iframe').getByText('Release Summary')).toBeVisible();

  await page.waitForTimeout(1000);
  expect(warnings.filter((warning) => warning.includes('allow-scripts and allow-same-origin'))).toEqual([]);
});

test('graph nodes content-fit to a stable size across expand and close', async ({ page, request }) => {
  // The chart alone exceeds the 380px card floor. A 240px chart now fits without
  // growth because the duplicate title and extra panel padding are gone.
  const createResponse = await request.post('/api/canvas/graph', {
    data: {
      title: 'Stable graph frame',
      graphType: 'bar',
      data: [
        { label: 'A', value: 10 },
        { label: 'B', value: 18 },
      ],
      xKey: 'label',
      yKey: 'value',
      x: 420,
      y: 220,
      width: 480,
      nodeHeight: 380,
      height: 500,
    },
  });
  const created = (await createResponse.json()) as { id: string };
  const fetchSize = async () => {
    const response = await request.get(`/api/canvas/node/${created.id}`);
    return ((await response.json()) as { size: { width: number; height: number } }).size;
  };

  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');

  const graphNode = page.locator('.canvas-node').filter({ hasText: 'Stable graph frame' });
  await expect(graphNode).toHaveCount(1);
  await expect(graphNode.frameLocator('iframe').locator('.recharts-responsive-container')).toBeVisible();

  // Content-fit grows the height past the requested floor; width stays explicit.
  await expect.poll(fetchSize).toMatchObject({ width: 480 });
  await expect.poll(async () => (await fetchSize()).height).toBeGreaterThan(380);
  // The iframe reporter and card chrome can settle after the first server write.
  // Wait for the rendered fit before retaining the size used by expand/close.
  await expect
    .poll(() =>
      graphNode
        .frameLocator('iframe')
        .locator('body')
        .evaluate((body) => body.scrollHeight - window.innerHeight),
    )
    .toBeLessThanOrEqual(2);
  const fit = await fetchSize();
  // Persistence need not wait for the CSS resize transition to finish.
  await expect.poll(async () => (await graphNode.boundingBox())?.width).toBeCloseTo(480, 0);
  await expect.poll(async () => (await graphNode.boundingBox())?.height).toBeCloseTo(fit.height, 0);

  await graphNode.getByLabel('Expand (focus mode)').click();
  await expect(page.locator('.expanded-overlay-panel')).toBeVisible();
  await page.locator('.expanded-close').click();
  await expect(page.locator('.expanded-overlay-panel')).toHaveCount(0);

  // Returns to the same content-fit size — stable, no drift on re-fit (grow-only +
  // a stable intrinsic chart height converge to the same value).
  await expect
    .poll(async () => {
      const size = await fetchSize();
      return `${size.width}x${size.height}`;
    })
    .toBe(`480x${fit.height}`);
  await expect
    .poll(async () => {
      const box = await graphNode.boundingBox();
      return box ? `${Math.round(box.width)}x${Math.round(box.height)}` : '';
    })
    .toBe(`480x${Math.round(fit.height)}`);
  await page.waitForTimeout(1000);
  expect(await fetchSize()).toEqual(fit);
});

test('expanded graph nodes stretch chart content to the overlay frame', async ({ page, request }) => {
  await request.post('/api/canvas/graph', {
    data: {
      title: 'Expanded graph fill guard',
      graphType: 'bar',
      data: [
        { label: 'Inline', value: 42 },
        { label: 'Expanded', value: 88 },
        { label: 'Fit', value: 72 },
      ],
      xKey: 'label',
      yKey: 'value',
      x: 420,
      y: 220,
      width: 480,
      nodeHeight: 380,
      height: 240,
    },
  });

  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');

  const graphNode = page.locator('.canvas-node').filter({ hasText: 'Expanded graph fill guard' });
  await expect(graphNode).toHaveCount(1);
  await graphNode.getByLabel('Expand (focus mode)').click();
  const overlay = page.locator('.expanded-overlay-panel');
  await expect(overlay).toBeVisible();

  const expandedFrame = overlay.frameLocator('iframe');
  await expect(expandedFrame.locator('.recharts-responsive-container')).toBeVisible();

  const metrics = await overlay.locator('iframe').evaluate((iframe) => {
    const iframeRect = iframe.getBoundingClientRect();
    return {
      iframeHeight: iframeRect.height,
      iframeWidth: iframeRect.width,
    };
  });

  const chartMetrics = await expandedFrame.locator('.recharts-surface').evaluate((surface) => {
    const rect = surface.getBoundingClientRect();
    return {
      surfaceHeight: rect.height,
      viewportHeight: window.innerHeight,
    };
  });

  // The overlay insets 36/48px inside the canvas region (rail-chrome-v2 item
  // 16), so at the 900px test viewport the frame is ~680px tall; the point is
  // that the chart fills it, not the absolute size.
  expect(metrics.iframeWidth).toBeGreaterThan(900);
  expect(metrics.iframeHeight).toBeGreaterThan(600);
  expect(chartMetrics.surfaceHeight).toBeGreaterThan(metrics.iframeHeight * 0.7);
  expect(chartMetrics.surfaceHeight).toBeLessThanOrEqual(chartMetrics.viewportHeight);
});

test('#65: standalone graph surfaces fill and resize with the browser viewport', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/graph', {
    data: {
      title: 'Standalone graph fill guard',
      graphType: 'bar',
      data: [
        { label: 'Small', value: 24 },
        { label: 'Large', value: 91 },
      ],
      xKey: 'label',
      yKey: 'value',
      width: 480,
      nodeHeight: 380,
      height: 240,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto(`/api/canvas/surface/${created.id}`);
  const chart = page.locator('.recharts-surface');
  await expect(chart).toBeVisible();

  const readMetrics = () =>
    chart.evaluate((surface) => {
      const rect = surface.getBoundingClientRect();
      return {
        surfaceHeight: rect.height,
        viewportHeight: window.innerHeight,
        scrollHeight: document.documentElement.scrollHeight,
      };
    });

  await expect.poll(async () => (await readMetrics()).surfaceHeight).toBeGreaterThan(520);
  const large = await readMetrics();
  expect(large.surfaceHeight).toBeGreaterThan(large.viewportHeight * 0.7);
  expect(large.scrollHeight).toBeLessThanOrEqual(large.viewportHeight + 1);

  await page.setViewportSize({ width: 900, height: 600 });
  await expect.poll(async () => (await readMetrics()).surfaceHeight).toBeLessThan(large.surfaceHeight - 100);
  const small = await readMetrics();
  expect(small.surfaceHeight).toBeGreaterThan(small.viewportHeight * 0.7);
  expect(small.scrollHeight).toBeLessThanOrEqual(small.viewportHeight + 1);
});

test('#67: standalone graph surface reflows chart width on live resize without reload', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/graph', {
    data: {
      title: 'Standalone graph resize guard',
      graphType: 'bar',
      data: [
        { label: 'Alpha', value: 24 },
        { label: 'Beta', value: 91 },
        { label: 'Gamma', value: 57 },
      ],
      xKey: 'label',
      yKey: 'value',
      width: 480,
      nodeHeight: 380,
      height: 240,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  // Surface route redirects a graph node to the standalone display=site viewer.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/api/canvas/surface/${created.id}`);
  const chart = page.locator('.recharts-surface');
  await expect(chart).toBeVisible();

  const readMetrics = () =>
    chart.evaluate((surface) => {
      const rect = surface.getBoundingClientRect();
      return {
        svgWidth: rect.width,
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });

  // Initial 1280-wide load: chart fills the viewport, no horizontal overflow.
  await expect.poll(async () => (await readMetrics()).svgWidth).toBeGreaterThan(900);
  const wide = await readMetrics();
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.viewportWidth + 1);

  // Shrink the LIVE tab (no reload): the chart must recompute narrower, and the
  // document must not gain horizontal overflow from a stale wide SVG (#67).
  await page.setViewportSize({ width: 900, height: 600 });
  await expect.poll(async () => (await readMetrics()).svgWidth, { timeout: 5000 }).toBeLessThan(wide.svgWidth - 100);
  const narrow = await readMetrics();
  expect(narrow.svgWidth).toBeLessThanOrEqual(narrow.viewportWidth);
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.viewportWidth + 1);

  // Grow the LIVE tab back: the chart must recompute wider again (the failure
  // reproduced in both directions, so guard both).
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect
    .poll(async () => (await readMetrics()).svgWidth, { timeout: 5000 })
    .toBeGreaterThan(narrow.svgWidth + 100);
  const regrown = await readMetrics();
  expect(regrown.scrollWidth).toBeLessThanOrEqual(regrown.viewportWidth + 1);
});

test('compact graph charts keep plotted content inside the iframe viewport', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/graph', {
    data: {
      title: 'Compact clipping guard',
      graphType: 'stacked-bar',
      data: [
        { label: 'A', north: 10, south: 4 },
        { label: 'B', north: 18, south: 7 },
      ],
      xKey: 'label',
      series: ['north', 'south'],
      showLegend: false,
      x: 420,
      y: 220,
      width: 480,
      nodeHeight: 380,
      height: 240,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');

  const graphNode = page.locator('.canvas-node').filter({ hasText: 'Compact clipping guard' });
  await expect(graphNode).toHaveCount(1);
  const frame = graphNode.frameLocator('iframe');
  await expect(frame.locator('.recharts-responsive-container')).toBeVisible();

  const chartBounds = await frame.locator('.recharts-surface').evaluate((surface) => {
    const root = document.documentElement.getBoundingClientRect();
    const elements = Array.from(surface.querySelectorAll('text, path, rect, circle, polygon'));
    return elements.flatMap((element) => {
      const box = element.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) return [];
      return [
        {
          left: box.left - root.left,
          top: box.top - root.top,
          right: box.right - root.left,
          bottom: box.bottom - root.top,
          width: box.width,
          height: box.height,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          surfaceWidth: surface.getBoundingClientRect().width,
          surfaceHeight: surface.getBoundingClientRect().height,
        },
      ];
    });
  });

  expect(chartBounds.length).toBeGreaterThan(0);
  for (const box of chartBounds) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(box.viewportWidth);
    expect(box.bottom).toBeLessThanOrEqual(box.viewportHeight);
    expect(box.surfaceWidth).toBeGreaterThan(300);
    expect(box.surfaceHeight).toBeGreaterThan(200);
  }

  const response = await request.get(`/api/canvas/node/${created.id}`);
  const node = (await response.json()) as {
    data: { spec?: { elements?: Record<string, { props?: Record<string, unknown> }> } };
  };
  expect(node.data.spec?.elements?.chart?.props?.showLegend).toBe(false);
});

test('whole-board Arrange previews changes, cancels without writing and undoes in one step', async ({
  page,
  request,
}) => {
  for (const [title, x, y] of [
    ['Left', 100, 200],
    ['Right', 530, 100],
  ] as const) {
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title, content: title, x, y, width: 360, height: 180 },
    });
  }
  const positions = async () =>
    (await (await request.get('/api/canvas/state')).json()).nodes.map(
      (n: { position: { x: number; y: number } }) => n.position,
    );
  await page.goto('/workbench');
  await expect(page.locator('.canvas-node')).toHaveCount(2);
  const before = await positions();
  const arrange = page.getByRole('button', { name: 'Arrange (grid)' });
  const dialog = page.getByRole('dialog', { name: 'Arrange entire board?' });
  await arrange.click();
  await expect(dialog).toContainText('2 cards and 0 groups');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await positions()).toEqual(before);
  await arrange.click();
  await dialog.getByRole('button', { name: 'Arrange' }).click();
  await expect.poll(positions).not.toEqual(before);
  const history = await (await request.get('/api/canvas/history')).json();
  expect(history.entries.filter((entry: { operationType: string }) => entry.operationType === 'arrange')).toHaveLength(
    1,
  );
  await page.keyboard.press('Control+z');
  await expect.poll(positions).toEqual(before);
});

test('ordinary node pin updates the authoritative canvas state', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Pin me',
      content: 'Pinned for arrange exclusion',
      x: 640,
      y: 260,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await page.goto('/workbench');

  const note = page.locator('.canvas-node').filter({ hasText: 'Pin me' });
  await expect(note).toHaveCount(1);

  await note.dblclick({ button: 'left' });
  // The arrange-lock item was renamed off the word "Pin" (report #63) to disambiguate
  // it from context pinning; it still toggles node.pinned (now also persisted).
  await page.locator('.context-menu-item').filter({ hasText: 'Lock position' }).click();

  await expect(note).toHaveClass(/pinned/);
  await expect
    .poll(async () => {
      const response = await request.get(`/api/canvas/node/${created.id}`);
      const node = (await response.json()) as { pinned: boolean };
      return node.pinned;
    })
    .toBe(true);

  const { id: importedId } = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Imported evidence',
        content: 'Keep this evidence readable',
        x: 660,
        y: 280,
        width: 500,
        height: 400,
        data: { contentOrigin: 'imported' },
      },
    })
  ).json();
  const imported = page.locator(`[data-node-id="${importedId}"]`);
  await expect(imported).toContainText('Keep this evidence readable');
  for (let repeat = 0; repeat < 2; repeat++) {
    await page.getByRole('button', { name: 'Arrange (grid)', exact: true }).click();
    if (repeat === 0) {
      const dialog = page.getByRole('dialog', { name: 'Arrange entire board?' });
      await expect(dialog).toContainText('1 card and 0 groups');
      await dialog.getByRole('button', { name: 'Arrange' }).click();
    }
    await expect
      .poll(async () => (await (await request.get(`/api/canvas/node/${importedId}`)).json()).position.y)
      .toBeGreaterThan(280);
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/canvas/viewport') &&
          response.request().method() === 'POST' &&
          typeof response.request().postDataJSON()?.x === 'number',
      ),
      fitCanvas(page),
    ]);
    // Sample both cards in one frame, after Fit commits, not across animation ticks.
    const { fixed, moved } = await page.evaluate(
      ({ fixedId, movedId }) => ({
        fixed: document.querySelector(`[data-node-id="${fixedId}"]`)!.getBoundingClientRect().toJSON(),
        moved: document.querySelector(`[data-node-id="${movedId}"]`)!.getBoundingClientRect().toJSON(),
      }),
      { fixedId: created.id, movedId: importedId },
    );
    expect(moved.y).toBeGreaterThanOrEqual(fixed.y + fixed.height);
    expect((await (await request.get(`/api/canvas/node/${created.id}`)).json()).position).toEqual({ x: 640, y: 260 });
  }
  await page.screenshot({ path: test.info().outputPath('arrange-reserves-pinned-card.png') });
});

test('header controls stay under the pointer when hover actions appear', async ({ page, request }, info) => {
  for (const [type, x] of [
    ['status', 80],
    ['markdown', 540],
  ] as const) {
    const { id } = await (
      await request.post('/api/canvas/node', {
        data: { type, title: `${type} pin target`, content: 'Keep this card', x, y: 120, width: 360, height: 240 },
      })
    ).json();
    await page.goto('/workbench');
    await page.mouse.move(10, 10);
    const card = page.locator(`[data-node-id="${id}"]`);
    const pin = card.getByRole('button', { name: 'Add to context', exact: true });
    const more = card.getByRole('button', { name: 'More actions', exact: true });
    const remove = card.getByRole('button', { name: 'Remove card', exact: true });
    await expect(pin).toBeVisible();
    await expect(more).toBeHidden();
    await expect(remove).toBeHidden();
    const resting = (await pin.boundingBox())!;
    await page.screenshot({ path: info.outputPath(`${type}-resting.png`) });
    // Measure focus separately from pin/unpin changes to the card's state.
    await pin.focus();
    await expect(more).toBeVisible();
    expect((await pin.boundingBox())!.x).toBeCloseTo(resting.x, 1);
    await page.getByRole('button', { name: 'Settings', exact: true }).focus();
    await expect(more).toBeHidden();
    // Aim at the resting pin, not a locator that could retry at its new position.
    const target = { x: resting.x + resting.width / 2, y: resting.y + resting.height / 2 };
    await page.mouse.move(target.x, target.y);
    await expect(more).toBeVisible();
    await expect(remove).toBeVisible();
    expect((await pin.boundingBox())!.x).toBeCloseTo(resting.x, 1);
    await page.mouse.down();
    await page.mouse.up();
    const pinned = card.getByRole('button', { name: 'Remove from context', exact: true });
    await expect(pinned).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: info.outputPath(`${type}-pinned.png`) });
    await pinned.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    expect((await request.get(`/api/canvas/node/${id}`)).ok()).toBe(true);
  }
});

test('zoomed-out headers keep body space stable and controls clickable', async ({ page, request }, info) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Zoom chrome note',
      content: 'Zoomed-out controls should stay hittable',
      x: 180,
      y: 180,
      strictSize: true,
    },
  });

  await request.post('/api/canvas/viewport', {
    data: { x: 0, y: 0, scale: 1 },
  });

  await page.goto('/workbench');

  const note = page.locator('.canvas-node').filter({ hasText: 'Zoom chrome note' });
  await expect(note).toHaveCount(1);
  const bodyHeight = await note.locator('.node-body').evaluate((body) => body.clientHeight);
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 0.56 } });
  await expect.poll(async () => (await renderedCamera(page)).scale).toBe(0.56);
  expect(await note.locator('.node-body').evaluate((body) => body.clientHeight)).toBe(bodyHeight);
  await note.hover();
  await note.getByLabel('Add to context', { exact: true }).click();
  await expect(note.getByLabel('Remove from context', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('node-control-icons.png') });
  await note.getByLabel('Expand (focus mode)', { exact: true }).click();
  await expect(page.locator('.expanded-overlay-panel')).toContainText('Zoomed-out controls should stay hittable');
});

test('group context menu updates the group accent color', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/group', {
    data: {
      title: 'Color group',
      x: 520,
      y: 240,
      width: 520,
      height: 280,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await page.goto('/workbench');

  const group = page.locator('.canvas-node.group-node').filter({ hasText: 'Color group' });
  await expect(group).toHaveCount(1);

  const bounds = (await group.boundingBox())!;
  await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.getByRole('button', { name: 'Set group color to Green' }).click();

  await expect
    .poll(async () => {
      const response = await request.get(`/api/canvas/node/${created.id}`);
      const node = (await response.json()) as { data: Record<string, unknown> };
      return node.data.color;
    })
    .toBe('#22c55e');

  // Groups v2 tints the frame from --group-color (a color-mix), so assert the
  // accent reached the border rather than a solid channel value.
  await expect(group).toHaveCSS('border-top-color', /34, 197, 94|0\.13333\d* 0\.77254\d* 0\.36862\d*/);
});

test('restored grouped nodes can be dragged without snapping back', async ({ page, request }) => {
  const firstResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Grouped first',
      content: 'First child',
      x: 560,
      y: 240,
    },
  });
  const first = (await firstResponse.json()) as { id: string };

  const secondResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Grouped second',
      content: 'Second child',
      x: 940,
      y: 240,
    },
  });
  const second = (await secondResponse.json()) as { id: string };

  const groupResponse = await request.post('/api/canvas/group', {
    data: {
      title: 'Restore drag group',
      childIds: [first.id, second.id],
    },
  });
  const group = (await groupResponse.json()) as { id: string };

  const saveResponse = await request.post('/api/canvas/snapshots', {
    data: { name: 'Grouped drag restore snapshot' },
  });
  const saved = (await saveResponse.json()) as { snapshot: { id: string } };

  await request.patch(`/api/canvas/node/${first.id}`, {
    data: { position: { x: 1160, y: 740 } },
  });

  await page.goto('/workbench');
  await request.post(`/api/canvas/snapshots/${saved.snapshot.id}`);

  const groupedFirst = page.locator('.canvas-node').filter({ hasText: 'Grouped first' });
  const groupedGroup = page.locator('.canvas-node.group-node').filter({ hasText: 'Restore drag group' });
  await expect(groupedFirst).toHaveCount(1);
  await expect(groupedGroup).toHaveCount(1);

  const beforeGroupResponse = await request.get(`/api/canvas/node/${group.id}`);
  const beforeChildResponse = await request.get(`/api/canvas/node/${first.id}`);
  const beforeGroup = (await beforeGroupResponse.json()) as { position: { x: number; y: number } };
  const beforeChild = (await beforeChildResponse.json()) as { position: { x: number; y: number } };

  // Existing nodes are already mounted before the restore reaches the browser.
  // Wait for the restored geometry, not just their unchanged titles.
  const restoredView = (await currentCanvasState(request)).viewport;
  const canvas = (await page.locator('.canvas-viewport').boundingBox())!;
  for (const [card, expected] of [
    [groupedGroup, beforeGroup],
    [groupedFirst, beforeChild],
  ] as const) {
    await expect
      .poll(async () => {
        const box = (await card.boundingBox())!;
        return {
          x: Math.round((box.x - canvas.x - restoredView.x) / restoredView.scale),
          y: Math.round((box.y - canvas.y - restoredView.y) / restoredView.scale),
        };
      })
      .toEqual(expected.position);
  }
  await dragNodeTitlebar(page, groupedGroup, 180, 120);

  await expect
    .poll(async () => {
      const groupResponseAfter = await request.get(`/api/canvas/node/${group.id}`);
      const childResponseAfter = await request.get(`/api/canvas/node/${first.id}`);
      const groupNode = (await groupResponseAfter.json()) as { position: { x: number; y: number } };
      const childNode = (await childResponseAfter.json()) as { position: { x: number; y: number } };
      const groupDeltaX = groupNode.position.x - beforeGroup.position.x;
      const groupDeltaY = groupNode.position.y - beforeGroup.position.y;
      const childDeltaX = childNode.position.x - beforeChild.position.x;
      const childDeltaY = childNode.position.y - beforeChild.position.y;
      return (
        (Math.abs(groupDeltaX) > 10 || Math.abs(groupDeltaY) > 10) &&
        Math.abs(groupDeltaX - childDeltaX) <= 1 &&
        Math.abs(groupDeltaY - childDeltaY) <= 1
      );
    })
    .toBe(true);
});

test('a pinned node shows whether the agent read it and whether its copy is current', async ({ page, request }) => {
  const created = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Read state note', content: 'first', x: 420, y: 260 },
    })
  ).json()) as { id: string };
  await page.goto('/workbench');
  const note = page.locator(`.canvas-node[data-node-id="${created.id}"]`);
  await expect(note).toHaveCount(1);
  await note.locator('.ctx-pin-btn').click();
  const mark = note.locator('.node-context-mark');
  await expect(mark).toHaveAttribute('data-mark', 'not read');

  // An agent reads the brief: the pin is read.
  await request.get('/api/canvas/ax/context', { headers: { 'x-pmx-source': 'read-state-agent' } });
  await expect(mark).toHaveAttribute('data-mark', 'read');

  // A person edits it: the agent's copy is out of date, in amber.
  const token = await page.evaluate(
    () => (window as Window & { __PMX_WORKBENCH_TOKEN?: string }).__PMX_WORKBENCH_TOKEN,
  );
  await request.patch(`/api/canvas/node/${created.id}`, {
    headers: { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': token ?? '' },
    data: { content: 'second' },
  });
  await expect(mark).toHaveAttribute('data-mark', 'changed');
  await expect(mark).toHaveCSS(
    'color',
    await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--c-warn)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }),
  );

  // A direct full-node read also catches up, without reading the rest of the board.
  await request.get(`/api/canvas/node/${created.id}`, { headers: { 'x-pmx-source': 'read-state-agent' } });
  await expect(mark).toHaveAttribute('data-mark', 'read');
});

test('light theme marks context-pinned nodes in its own pin blue', async ({ page, request }) => {
  const createResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Light theme pin',
      content: 'Pinned in light theme',
      x: 640,
      y: 260,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await page.goto('/workbench');
  // Switch to light theme through the real toolbar control so the choice is
  // persisted server-side. A raw setAttribute('data-theme','daylight') is not
  // persisted, so a later SSE round-trip (e.g. the pin below now also flips
  // the node's effective pinned flag) would re-apply the server's stored
  // theme and clobber it — flaking this assertion.
  await selectTheme(page, 'Daylight');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');

  const note = page.locator('.canvas-node').filter({ hasText: 'Light theme pin' });
  await expect(note).toHaveCount(1);

  await note.locator('.ctx-pin-btn').click();

  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/pinned-context');
      const pinned = (await response.json()) as { nodeIds: string[] };
      return pinned.nodeIds;
    })
    .toContain(created.id);

  // --c-pin in the light theme (docs/design/Themes.dc.html), on the border
  // and the filled header badge.
  await expect(note).toHaveCSS('border-top-color', 'rgb(26, 122, 191)');
  await expect(note.locator('.ctx-pin-mark')).toHaveCSS('background-color', 'rgb(26, 122, 191)');
});

test('agent and human annotations share replies, erasing and reload without Sessions', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { agentSessions: false });
  const node = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Option B',
      content: 'Keep one shared annotation layer.',
      x: 100,
      y: 100,
      width: 360,
      height: 220,
    },
  });
  expect(node.ok()).toBe(true);
  await page.goto('/workbench');
  const batch = await request.post('/api/canvas/batch', {
    data: {
      operations: [
        {
          op: 'annotation.add',
          args: {
            id: 'agent-ink',
            points: [
              { x: 100, y: 360 },
              { x: 300, y: 360 },
            ],
          },
        },
        {
          op: 'annotation.add',
          args: { id: 'agent-question', type: 'text', points: [{ x: 100, y: 460 }], text: 'Use this option?' },
        },
      ],
    },
  });
  expect((await batch.json()).ok).toBe(true);
  await expect(page.locator('.annotation-layer path')).toHaveCount(1);
  await expect(page.locator('.annotation-layer text')).toHaveText('Use this option?');
  await page.reload();
  await expect(page.locator('.annotation-layer text')).toHaveText('Use this option?');

  await pickAnnotateTool(page, 'Text note');
  await page.mouse.click(200, 600);
  await page.locator('.annotation-text-input').fill('Yes, option B');
  await page.keyboard.press('Enter');
  await expect(page.locator('.annotation-layer text')).toHaveCount(2);
  const state = await (await request.get('/api/canvas/state')).json();
  const reply = state.annotations.find((mark: { text?: string }) => mark.text === 'Yes, option B');
  expect(reply?.id).toBeTruthy();
  const erased = await request.post('/api/canvas/batch', {
    data: { operations: [{ op: 'annotation.remove', args: { id: reply.id } }] },
  });
  expect((await erased.json()).ok).toBe(true);
  await expect(page.locator('.annotation-layer text')).toHaveText(['Use this option?']);

  await pickAnnotateTool(page, 'Eraser');
  // Target the rendered stroke, clear of the text note's larger eraser hit area.
  const ink = page.locator('.annotation-layer path');
  const box = await ink.boundingBox();
  if (!box) throw new Error('Annotation is not rendered');
  await page.mouse.click(box.x + box.width / 2, box.y);
  await expect(ink).toHaveCount(0);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Option B' })).toHaveCount(1);
  await page.reload();
  await expect(ink).toHaveCount(0);
  await expect(page.locator('.annotation-layer text')).toHaveText('Use this option?');
});

test('annotations use theme contrast colors and can be erased', async ({ page, request }) => {
  await request.post('/api/canvas/annotation', {
    data: {
      points: [
        { x: 100, y: 120 },
        { x: 220, y: 120 },
      ],
      color: 'currentColor',
      width: 4,
    },
  });

  await page.goto('/workbench');
  const annotation = page.locator('.annotation-layer path');
  await expect(annotation).toHaveCount(1);
  await expect(annotation).toHaveCSS('stroke', 'rgb(244, 239, 230)');

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'daylight');
  });
  await expect(annotation).toHaveCSS('stroke', 'rgb(11, 23, 38)');

  await pickAnnotateTool(page, 'Eraser');
  // World (160,120) renders at region origin (rail 52px, bar 44px) + world.
  await page.mouse.click(212, 164);

  await expect(annotation).toHaveCount(0);
  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/state');
      const state = (await response.json()) as { annotations?: unknown[] };
      return state.annotations?.length ?? 0;
    })
    .toBe(0);
});

test(
  'annotation ink follows the tool and keeps pending and saved colours',
  { tag: '@proof' },
  async ({ page }, info) => {
    await page.goto('/workbench');
    const inks = page.getByRole('radiogroup', { name: 'Annotation ink' });
    const auto = inks.getByRole('radio', { name: 'Auto' });
    const rose = inks.getByRole('radio', { name: 'Rose' });
    const orange = inks.getByRole('radio', { name: 'Orange' });
    await pickAnnotateTool(page, 'Draw (A)');
    await expect(auto).toBeChecked();
    await rose.check();
    const gate = Promise.withResolvers<void>();
    await page.route('**/api/canvas/annotation', async (route) => {
      await gate.promise;
      await route.continue();
    });
    try {
      await page.mouse.move(240, 220);
      await page.mouse.down();
      await page.mouse.move(340, 235, { steps: 5 });
      const preview = page.locator('.pen-preview path[d]');
      await expect(preview).toHaveCSS('stroke', 'rgb(228, 81, 102)');
      await page.mouse.up();
      await rose.press('ArrowDown');
      await expect(orange).toBeChecked();
      await expect(preview).toHaveCSS('stroke', 'rgb(228, 81, 102)');
    } finally {
      gate.resolve();
    }
    const stroke = page.locator('.annotation-layer path');
    await expect(stroke).toHaveCSS('stroke', 'rgb(228, 81, 102)');
    await info.attach('Rose stroke with Orange selected', { body: await page.screenshot(), contentType: 'image/png' });
    await page.mouse.click(360, 240);
    await expect(stroke).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(stroke).toHaveCount(1);
    await page.keyboard.press('a');
    await expect(inks).toHaveCount(0);
    await pickAnnotateTool(page, 'Text note');
    await expect(orange).toBeChecked();
    await page.mouse.click(240, 270);
    const draft = page.locator('.annotation-text-input');
    await draft.fill('Try this');
    await expect(draft).toHaveCSS('color', 'rgb(207, 112, 42)');
    await info.attach('Orange text draft', { body: await page.screenshot(), contentType: 'image/png' });
    await auto.check();
    const note = page.locator('.annotation-layer text');
    await expect(note).toHaveCSS('fill', 'rgb(207, 112, 42)');
    await pickAnnotateTool(page, 'Eraser');
    await expect(inks).toHaveCount(0);
    await page.reload();
    await selectTheme(page, 'Daylight');
    await expect(stroke).toHaveCSS('stroke', 'rgb(228, 81, 102)');
    await expect(note).toHaveCSS('fill', 'rgb(207, 112, 42)');
  },
);

test('can start pen and text annotations over nodes', { tag: '@proof' }, async ({ page, request }, info) => {
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Annotate target',
      content: 'Draw and type over this node.',
      x: 120,
      y: 100,
      width: 360,
      height: 220,
    },
  });

  await page.goto('/workbench');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Annotate target' })).toHaveCount(1);

  await pickAnnotateTool(page, 'Draw (A)');
  await page.mouse.move(220, 190);
  await page.mouse.down();
  await page.mouse.move(300, 230, { steps: 6 });
  await page.mouse.move(346, 182, { steps: 5 });
  const preview = await page.locator('.pen-preview path').getAttribute('d');
  expect(preview).toContain(' C ');
  await page.mouse.up();
  await expect(page.locator('.annotation-layer path')).toHaveAttribute('d', preview!);
  await expect(page.locator('.pen-preview path')).not.toHaveAttribute('d', /.+/);
  await info.attach('Pen stroke over a card', { body: await page.screenshot(), contentType: 'image/png' });

  await pickAnnotateTool(page, 'Text note');
  await page.mouse.click(240, 260);
  await page.locator('.annotation-text-input').fill('Intent note');
  await page.keyboard.press('Enter');
  await expect(page.locator('.annotation-layer text')).toContainText('Intent note');
  await expect(page.locator('.annotation-layer text')).toHaveCSS('fill', 'rgb(244, 239, 230)');

  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/state');
      const state = (await response.json()) as { annotations?: Array<{ type?: string; text?: string }> };
      return state.annotations?.map((annotation) => `${annotation.type}:${annotation.text ?? ''}`).sort() ?? [];
    })
    .toEqual(['freehand:', 'text:Intent note']);
});

test('rapid handwriting and first-click text survive reload', async ({ page }) => {
  await page.goto('/workbench');
  await pickAnnotateTool(page, 'Draw (A)');
  await checkHandwriting(page);
});

test('annotation toolbar actions preserve the current light theme', async ({ page }) => {
  await page.goto('/workbench');
  await selectTheme(page, 'Daylight');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');

  await pickAnnotateTool(page, 'Draw (A)');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');
  await expect(page.getByRole('button', { name: 'Draw (A)' })).toHaveAttribute('aria-pressed', 'true');
  await pickAnnotateTool(page, 'Draw (A)');
  await expect(page.getByRole('button', { name: 'Draw (A)' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');

  await pickAnnotateTool(page, 'Eraser');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');
});

test('theme selection persists for fresh browser sessions', async ({ page, request, context }) => {
  await page.goto('/workbench');
  await selectTheme(page, 'Daylight');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');

  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/theme');
      const body = (await response.json()) as { theme?: string };
      return body.theme;
    })
    .toBe('daylight');

  const secondPage = await context.newPage();
  await secondPage.goto('/workbench');
  await expect(secondPage.locator('html')).toHaveAttribute('data-theme', 'daylight');
  await secondPage.close();

  await selectTheme(page, 'Harbor');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'harbor');

  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/theme');
      const body = (await response.json()) as { theme?: string };
      return body.theme;
    })
    .toBe('harbor');

  const thirdPage = await context.newPage();
  await thirdPage.goto('/workbench');
  await expect(thirdPage.locator('html')).toHaveAttribute('data-theme', 'harbor');
  await thirdPage.close();

  // A NEW named theme must survive the same round-trip: the client whitelist
  // once hardcoded the original three, silently resetting new themes to dark
  // on reload while the server kept reporting the saved name.
  await selectTheme(page, 'Ember');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ember');
  const fourthPage = await context.newPage();
  await fourthPage.goto('/workbench');
  await expect(fourthPage.locator('html')).toHaveAttribute('data-theme', 'ember');
  await fourthPage.close();
});

test('server focus raises locally in both tabs without human stacking writes', async ({ page, browser, request }) => {
  const ids: string[] = [];
  for (const [i, title] of ['Focus first', 'Focus second'].entries()) {
    const { id } = await (
      await request.post('/api/canvas/node', {
        data: { type: 'markdown', title, content: title, x: 120 + i * 420, y: 120, width: 360, height: 180 },
      })
    ).json();
    ids.push(id);
  }
  const peer = await (await trackedContext(browser)).newPage();
  const stackingWriters: string[] = [];
  for (const [tab, name] of [
    [page, 'local'],
    [peer, 'peer'],
  ] as const) {
    tab.on('request', (req) => {
      if (!req.url().endsWith('/api/canvas/update') || req.method() !== 'POST') return;
      const body = req.postDataJSON() as { updates?: Array<{ zIndex?: number }> };
      if (body.updates?.some((update) => update.zIndex !== undefined)) stackingWriters.push(name);
    });
    await tab.goto(`http://127.0.0.1:${playwrightPort}/workbench?transport=sse`);
    await expect(tab.locator('.canvas-node')).toHaveCount(2);
  }
  for (const [id, noPan] of [
    [ids[0], true],
    [ids[1], false],
  ] as const) {
    expect((await request.post('/api/canvas/focus', { data: { id, noPan } })).ok()).toBe(true);
    for (const tab of [page, peer]) await expect(tab.locator(`[data-node-id="${id}"]`)).toHaveClass(/\bactive\b/);
    // Include the completed camera animation and its layout echo, not only
    // the first active-class frame before asynchronous writes can arrive.
    await page.waitForTimeout(500);
    expect(stackingWriters).toEqual([]);
  }
  // The same title-bar gesture is a human action in just the originating tab.
  await page.locator(`[data-node-id="${ids[1]}"] .node-title`).click();
  await expect.poll(() => stackingWriters).toEqual(['local']);
  await page.waitForTimeout(300);
  expect(stackingWriters).toEqual(['local']);
});

test('server-side focus updates the browser viewport', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  const createResponse = await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Focus me',
      content: 'Focus target',
      x: 900,
      y: 700,
      width: 720,
      height: 555,
      strictSize: true,
    },
  });
  const created = (await createResponse.json()) as { id: string };

  await page.goto('/workbench');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Focus me' })).toHaveCount(1);
  await request.post('/api/canvas/ax/presence', { data: { source: 'focus-test', attached: true } });
  await expect(page.locator('.session-panel')).toBeVisible();
  await page.getByLabel('Expand session panel').click();
  await expect(page.locator('.minimap')).toBeVisible();
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });

  await request.post('/api/canvas/focus', {
    data: { id: created.id },
  });

  // A resize/connect size report during focus must not echo the server's
  // fallback camera and interrupt the browser's chrome-aware animation.
  await request.post('/api/canvas/viewport', {
    data: { clientWidth: 900, clientHeight: 756, recordHistory: false },
  });

  // Assert real rectangles, not a server translate or a presumed bottom band.
  // The 0.6.1 fixed 64/96 margin left this node behind the minimap by 60×25px.
  const isClear = () =>
    page.evaluate(() => {
      const box = document.querySelector('.canvas-node')!.getBoundingClientRect();
      const area = document.querySelector('.canvas-region')!.getBoundingClientRect();
      return (
        box.left >= area.left &&
        box.top >= area.top &&
        box.right <= area.right &&
        box.bottom <= area.bottom &&
        ['.command-bar', '.minimap'].every((selector) => {
          const overlay = document.querySelector(selector)!.getBoundingClientRect();
          return (
            box.right <= overlay.left ||
            box.left >= overlay.right ||
            box.bottom <= overlay.top ||
            box.top >= overlay.bottom
          );
        })
      );
    });
  await expect.poll(isClear).toBe(true);
  // Do not pass on an intermediate animation frame that is overwritten later.
  await page.waitForTimeout(400);
  expect(await isClear()).toBe(true);
});

test('authoritative viewport updates from the server override browser startup state', async ({ page, request }) => {
  await request.post('/api/canvas/viewport', {
    data: { x: 120, y: -80, scale: 1.5 },
  });

  await page.goto('/workbench');

  await expect.poll(() => renderedCamera(page)).toEqual({ x: 120, y: -80, scale: 1.5 });
});

test('a delayed own camera echo cannot cancel a newer zoom; peers and agent cameras still apply', async ({
  browser,
  page,
  request,
}) => {
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Camera echo', width: 200, height: 180, strictSize: true },
  });
  const peer = await (await trackedContext(browser)).newPage();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let captured!: () => void;
  const firstEcho = new Promise<void>((resolve) => (captured = resolve));
  let held = false;
  await page.route('**/api/workbench/poll*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { events: Array<{ event: string }> };
    if (!held && body.events.some((event) => event.event === 'canvas-viewport-update')) {
      held = true;
      captured();
      await gate;
    }
    await route.fulfill({ response });
  });
  try {
    await page.goto('/workbench?transport=poll');
    await peer.goto('/workbench?transport=poll');
    const card = page.locator('.canvas-node');
    const peerCard = peer.locator('.canvas-node');
    await expect.poll(async () => (await card.boundingBox())?.width).toBe(200);
    await expect.poll(async () => (await peerCard.boundingBox())?.width).toBe(200);
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await firstEcho;
    await expect.poll(async () => (await peerCard.boundingBox())?.width).toBe(250);
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    release();
    await expect.poll(async () => (await card.boundingBox())?.width).toBe(312.5);
    await expect.poll(async () => (await peerCard.boundingBox())?.width).toBe(312.5);
    // An agent command must still override both tabs, including the original writer.
    expect((await request.post('/api/canvas/viewport', { data: { x: 70, y: 110, scale: 0.8 } })).ok()).toBe(true);
    await expect.poll(async () => (await card.boundingBox())?.width).toBe(160);
    await expect.poll(async () => (await peerCard.boundingBox())?.width).toBe(160);
  } finally {
    release();
    // Drain the bounded long poll before the fixture closes its page.
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('ghost intents are interactive, reconnect-safe, vetoable, and settle into linked mutations', async ({
  page,
  request,
}) => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const vetoId = `e2e-veto-${suffix}`;
  const settleId = `e2e-settle-${suffix}`;
  await page.goto('/workbench');

  await request.post('/api/canvas/ax/intent', {
    data: {
      id: vetoId,
      kind: 'create',
      position: { x: 160, y: 140 },
      nodeType: 'markdown',
      label: 'Blocked note',
      reason: 'prove veto enforcement',
      ttlMs: 60_000,
    },
  });

  const vetoGhost = page.locator(`[data-intent-id="${vetoId}"]`);
  const vetoButton = vetoGhost.getByRole('button', { name: 'Veto this move' });
  await expect(vetoButton).toBeVisible();
  expect(
    await vetoButton.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return hit === button || button.contains(hit);
    }),
  ).toBe(true);

  await vetoButton.click();
  await expect(vetoGhost).toHaveCount(0);
  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/ax/timeline?limit=20');
      const timeline = (await response.json()) as {
        summary?: { pendingSteering?: Array<{ message?: string }> };
      };
      return timeline.summary?.pendingSteering?.some((item) => item.message?.includes('Blocked note')) ?? false;
    })
    .toBe(true);

  const blockedMutation = await request.post('/api/canvas/node', {
    data: {
      intentId: vetoId,
      type: 'markdown',
      title: 'Must not exist',
    },
  });
  expect(blockedMutation.status()).toBe(409);
  expect(await blockedMutation.json()).toMatchObject({
    ok: false,
    error: `Intent "${vetoId}" was vetoed.`,
  });

  await request.post('/api/canvas/ax/intent', {
    data: {
      id: settleId,
      kind: 'create',
      position: { x: 100, y: 100 },
      nodeType: 'markdown',
      label: 'Reconnect and settle',
      ttlMs: 60_000,
    },
  });
  const settleGhost = page.locator(`[data-intent-id="${settleId}"]`);
  await expect(settleGhost).toBeVisible();

  await page.reload();
  await expect(settleGhost).toBeVisible();

  const settleObservation = page.evaluate(
    (settleId) =>
      new Promise<{
        positionDelta: number;
        sizeDelta: number;
      }>((resolve) => {
        let bestPositionDelta = Number.POSITIVE_INFINITY;
        let bestSizeDelta = Number.POSITIVE_INFINITY;
        const startedAt = Date.now();
        let frame = 0;
        const sample = () => {
          cancelAnimationFrame(frame);
          const ghost = document.querySelector(`[data-intent-id="${settleId}"].is-settling`);
          const node = Array.from(document.querySelectorAll('.canvas-node')).find(
            (candidate) => candidate.querySelector('.node-title')?.textContent === 'Settled through intent',
          );
          if (ghost && node) {
            const ghostRect = ghost.getBoundingClientRect();
            const nodeRect = node.getBoundingClientRect();
            bestPositionDelta = Math.min(
              bestPositionDelta,
              Math.abs(ghostRect.x - nodeRect.x) + Math.abs(ghostRect.y - nodeRect.y),
            );
            bestSizeDelta = Math.min(
              bestSizeDelta,
              Math.abs(ghostRect.width - nodeRect.width) + Math.abs(ghostRect.height - nodeRect.height),
            );
          }
          // Deadline covers the minimum-dwell floor (~650ms) + the settle morph.
          if ((!ghost && Number.isFinite(bestPositionDelta)) || Date.now() - startedAt > 2500) {
            document.removeEventListener('animationend', sample, true);
            resolve({ positionDelta: bestPositionDelta, sizeDelta: bestSizeDelta });
            return;
          }
          frame = requestAnimationFrame(sample);
        };
        // Capture the endpoint before the layer's bubbling handler removes it.
        // A loaded browser can skip the last near-target rAF sample entirely.
        document.addEventListener('animationend', sample, true);
        frame = requestAnimationFrame(sample);
      }),
    settleId,
  );

  const committed = await request.post('/api/canvas/node', {
    data: {
      intentId: settleId,
      type: 'markdown',
      title: 'Settled through intent',
      content: 'The ghost should morph here.',
      x: 640,
      y: 380,
      width: 420,
      height: 260,
    },
  });
  expect(committed.ok()).toBe(true);

  const observed = await settleObservation;
  expect(observed.positionDelta).toBeLessThan(16);
  expect(observed.sizeDelta).toBeLessThan(24);
  await expect(settleGhost).toHaveCount(0);
});

test('an unsignalled agent mutation shows an auto-ghost for at least the minimum dwell', async ({ page, request }) => {
  // Finding W regression: the server signals and settles an auto-ghost within
  // milliseconds; the CLIENT must hold it visible for MIN_FORMING_MS (650ms).
  // Consumes the real SSE sequence (ax-intent auto:true → canvas-layout-update
  // → ax-intent-clear settled) and samples the DOM through the whole window.
  await page.goto('/workbench');
  await expect(page.locator('.canvas-viewport')).toBeVisible();

  // In-page sampler: records every observation of an auto-ghost with a timestamp.
  await page.evaluate(() => {
    const samples: Array<{ t: number; auto: boolean }> = [];
    (window as Window & { __ghostSamples?: typeof samples }).__ghostSamples = samples;
    const started = Date.now();
    const timer = setInterval(() => {
      const auto = document.querySelectorAll('.intent-ghost.is-auto').length > 0;
      samples.push({ t: Date.now() - started, auto });
      if (!auto && samples.some((sample) => sample.auto)) clearInterval(timer);
    }, 40);
  });

  // Unsignalled mutation: no canvas_intent, no X-PMX-Workbench header.
  const created = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Auto-ghost dwell probe', content: 'unsignalled', x: 420, y: 620 },
  });
  expect(created.ok()).toBe(true);

  // Transport startup can delay delivery. Observe the whole ghost lifetime,
  // rather than truncating it a fixed interval after the HTTP write.
  await expect(page.locator('.intent-ghost.is-auto')).toBeAttached();
  await expect(page.locator('.intent-ghost.is-auto')).toHaveCount(0);
  const samples = await page.evaluate(
    () => (window as Window & { __ghostSamples?: Array<{ t: number; auto: boolean }> }).__ghostSamples ?? [],
  );
  const seen = samples.filter((sample) => sample.auto);
  expect(seen.length).toBeGreaterThan(0);
  // >= 600ms observed window (650ms floor minus sampling slop under load).
  expect(seen[seen.length - 1].t - seen[0].t).toBeGreaterThanOrEqual(600);
});

test('polling transport boots the board and receives live updates (proxy-safe fallback)', async ({ page, request }) => {
  // Buffering proxies (e.g. the Amp orb portal) never flush the SSE stream, so
  // the client falls back to GET /api/workbench/poll. ?transport=poll forces
  // that path deterministically: the board must bootstrap from the poll
  // snapshot and reflect a server-side mutation within a couple of poll cycles
  // — with the SSE stream never involved.
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Poll Boot Node', content: 'via snapshot', x: 80, y: 80 },
  });

  await page.goto('/workbench?transport=poll');

  // Bootstrap: the snapshot's canvas-layout-update renders the existing node.
  await expect(page.locator('.canvas-node').filter({ hasText: 'Poll Boot Node' })).toBeVisible();

  // Hold the next poll before reading it so create, focus and the final layout
  // share one batch. Coalescing must not discard the layout needed by focus.
  let captured = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/workbench/poll?*', async (route) => {
    captured = true;
    await held;
    await route.fulfill({ response: await route.fetch() });
  });
  try {
    await expect.poll(() => captured).toBe(true);
    const { id } = await (
      await request.post('/api/canvas/node', {
        data: { type: 'markdown', title: 'Poll Live Node', content: 'via incremental poll', x: 80, y: 320 },
      })
    ).json();
    expect((await request.post('/api/canvas/focus', { data: { id, noPan: true } })).ok()).toBe(true);
    release();
    const card = page.locator(`.canvas-node[data-node-id="${id}"]`);
    await expect(card).toBeVisible();
    await expect(card).toHaveClass(/\bactive\b/);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

for (const stalled of ['headers', 'body'] as const) {
  test(`polling recovers from a failed then stalled ${stalled} request without reloading a draft`, async ({
    page,
    request,
  }) => {
    await page.clock.install();
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Recovery draft', content: 'Original source.', x: 80, y: 80 },
    });
    await page.addInitScript((stalled) => {
      const original = window.fetch.bind(window);
      let attempt = 0;
      const state = { armed: false, pageIdentity: crypto.randomUUID() };
      Object.assign(window, { pollRecoveryProbe: state });
      window.fetch = async (input, init) => {
        if (state.armed && String(input).includes('/api/workbench/poll')) {
          attempt++;
          if (attempt === 1) return new Response('', { status: 502 });
          if (attempt === 2) {
            if (stalled === 'headers') return new Promise<Response>(() => {});
            return new Response(new ReadableStream({ start() {} }), {
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
        return original(input, init);
      };
    }, stalled);
    await page.goto('/workbench?transport=poll');
    const card = page.locator('.canvas-node').filter({ hasText: 'Recovery draft' });
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    const expanded = page.getByTestId('expanded-node');
    await expanded.getByRole('button', { name: '</> Source', exact: true }).click();
    await expanded.locator('textarea').fill('Unsaved human draft.');
    const identity = await page.evaluate(() => {
      const probe = (window as Window & { pollRecoveryProbe: { armed: boolean; pageIdentity: string } })
        .pollRecoveryProbe;
      probe.armed = true;
      return probe.pageIdentity;
    });
    await expect(page.getByText('Reconnecting…', { exact: false })).toBeVisible();
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Arrived after recovery', content: 'Real peer update.', x: 500, y: 80 },
    });
    // Run both retry delays and the stalled request's deadline, in order.
    await page.clock.runFor(20_000);
    await expect(page.locator('.canvas-node').filter({ hasText: 'Arrived after recovery' })).toBeAttached();
    await expect(page.getByText('Reconnecting…', { exact: false })).toHaveCount(0);
    await expect(expanded.locator('textarea')).toHaveValue('Unsaved human draft.');
    expect(
      await page.evaluate(
        () => (window as Window & { pollRecoveryProbe: { pageIdentity: string } }).pollRecoveryProbe.pageIdentity,
      ),
    ).toBe(identity);
    const state = await currentCanvasState(request);
    expect(state.nodes.find((node) => node.data.title === 'Recovery draft')?.data.content).toBe('Original source.');
  });
}

test('srcdoc iframe mode renders same-origin surfaces inline (nested-embed fallback)', async ({ page, request }) => {
  // Nested-iframe hosts (the Amp orb portal embeds the canvas page inside an
  // ampcode.com iframe) block child iframes from loading ANY src URL — even
  // same-origin ones — so iframe-backed nodes show a gray placeholder there.
  // ?iframe-mode=srcdoc forces the fallback the boot probe selects in that
  // context: surfaces are fetch()ed and rendered inline via srcdoc. This test
  // proves the whole inline transport — html surface AND the json-render
  // viewer bundle — renders real content without any src attribute.
  await request.post('/api/canvas/node', {
    data: {
      type: 'html',
      title: 'Srcdoc HTML target',
      html: '<main><h1>Srcdoc surface sentinel</h1></main>',
      x: 80,
      y: 80,
      width: 520,
      height: 360,
    },
  });
  await request.post('/api/canvas/json-render', {
    data: {
      title: 'Srcdoc JSON target',
      spec: {
        root: 'card',
        elements: {
          card: {
            type: 'Card',
            props: { title: 'Srcdoc card', description: 'inline transport' },
            children: [],
          },
        },
      },
      x: 700,
      y: 80,
      width: 420,
      height: 300,
    },
  });

  await page.goto('/workbench?iframe-mode=srcdoc');

  const htmlNode = page.locator('.canvas-node').filter({ hasText: 'Srcdoc HTML target' });
  await expect(htmlNode.locator('iframe')).toHaveAttribute('srcdoc', /Srcdoc surface sentinel/);
  await expect(htmlNode.locator('iframe')).not.toHaveAttribute('src', /.+/);
  await expect(htmlNode.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(htmlNode.frameLocator('iframe').getByText('Srcdoc surface sentinel')).toBeVisible();

  const jsonNode = page.locator('.canvas-node').filter({ hasText: 'Srcdoc JSON target' });
  await expect(jsonNode.locator('iframe')).toHaveAttribute('srcdoc', /./);
  await expect(jsonNode.frameLocator('iframe').getByText('Srcdoc card')).toBeVisible();
});

test('command palette opens ready to type without motion', async ({ page }) => {
  await page.goto('/workbench');
  await expect(page.locator('.tool-rail')).toBeVisible();
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('theme');
    await expect(page.locator('.command-palette-input')).toHaveValue('theme');
    await expect(page.locator('.command-palette')).toHaveCSS('animation-name', 'none');
    await page.keyboard.press('Escape');
    await expect(page.locator('.command-palette')).toHaveCount(0);
  }
});

test('rail tooltips: hover shows the label and shortcut beside the rail, hidden while the button’s menu is open', async ({
  page,
}) => {
  await page.goto('/workbench');
  const tip = page.locator('[data-testid="rail-tooltip"]');
  await expect(tip).toHaveCount(0);

  const webpage = page.getByRole('button', { name: 'Webpage (W)' });
  const note = page.getByRole('button', { name: 'Markdown note (M)' });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await note.hover({ force: true });
  await page.clock.runFor(300);
  await webpage.hover({ force: true });
  await page.clock.runFor(449);
  expect(await tip.count()).toBe(0);
  await page.clock.runFor(1);
  await expect(tip).toBeVisible();
  await expect(tip.locator('.toolbar-tooltip-label')).toHaveText('Webpage');
  await expect(tip.locator('kbd')).toHaveText('W');
  await expect(tip).toHaveCSS('animation-name', 'none');
  const [tipBox, btnBox, rail] = await Promise.all([
    tip.boundingBox(),
    webpage.boundingBox(),
    page.locator('.tool-rail').boundingBox(),
  ]);
  if (!tipBox || !btnBox || !rail) throw new Error('missing boxes');
  expect(tipBox.x).toBeGreaterThan(rail.x + rail.width);
  expect(Math.abs(tipBox.y + tipBox.height / 2 - (btnBox.y + btnBox.height / 2))).toBeLessThan(4);

  await note.hover({ force: true });
  await expect(tip.locator('.toolbar-tooltip-label')).toHaveText('Markdown note');
  await page.mouse.move(700, 500);
  await expect(tip).toHaveCount(0);

  // The Settings button's tooltip yields to its own menu.
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await settings.hover({ force: true });
  await page.clock.runFor(449);
  expect(await tip.count()).toBe(0);
  await page.clock.runFor(1);
  await expect(tip.locator('.toolbar-tooltip-label')).toHaveText('Settings');
  await page.clock.resume();
  await settings.click();
  await expect(page.getByRole('menu', { name: 'Settings' })).toBeVisible();
  await expect(tip).toHaveCount(0);
});

test('narrow screens keep the rail chrome fully usable with meta collapsed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/workbench');

  // The rail keeps every control reachable; the top bar sheds only meta text.
  await expect(page.locator('.tool-rail')).toBeVisible();
  await expect(page.locator('.top-bar')).toBeVisible();
  await expect(page.locator('.top-bar .hud-collapsible-text').first()).toBeHidden();
  await expect(page.getByRole('button', { name: 'Select (V)' })).toBeVisible();

  // The top bar never wraps: its content stays within the 44px row.
  const bar = await page.locator('.top-bar').boundingBox();
  if (!bar) throw new Error('missing top bar box');
  expect(bar.height).toBeLessThanOrEqual(44);

  // The theme picker applies a named theme from the rail's Settings menu.
  await openSettingsItem(page, 'Theme');
  await page.locator('.toolbar-menu').getByRole('menuitemradio', { name: 'Ember' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ember');
  await expect(page.locator('.toolbar-menu')).toHaveCount(0);
});

test.describe('touch chrome', () => {
  test.use({ hasTouch: true });

  test('board pin and rail tools accept edge taps without activating neighbors', async ({ page, request }) => {
    await request.post('/api/canvas/node', { data: { type: 'markdown', title: 'Touch target probe' } });
    await page.goto('/workbench');
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    const pin = page.locator('.top-bar > .board-pin-btn');
    const select = page.getByRole('button', { name: 'Select (V)' });
    const pan = page.getByRole('button', { name: 'Pan (Space)' });
    // One CSS pixel inside each edge of the required 44 px square.
    const edges = [
      [-21, 0],
      [0, -21],
      [21, 0],
      [0, 21],
    ] as const;
    for (const width of [390, 600]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(pin).toBeVisible();
      const controls = page.locator('.top-bar > .board-pin-btn, .tool-rail .rail-btn');
      for (const button of await controls.all()) {
        await button.scrollIntoViewIfNeeded();
        expect(
          await button.evaluate((el, offsets) => {
            const r = el.getBoundingClientRect();
            const cx = r.x + r.width / 2,
              cy = r.y + r.height / 2;
            return (
              r.width >= 44 &&
              r.height >= 44 &&
              offsets.every(([dx, dy]) => el.contains(document.elementFromPoint(cx + dx, cy + dy)))
            );
          }, edges),
          (await button.getAttribute('aria-label')) ?? 'Touch control',
        ).toBe(true);
      }
      const initialPin = await pin.getAttribute('aria-pressed');
      for (const [dx, dy] of edges) {
        for (const button of [pan, select, pin]) {
          await button.scrollIntoViewIfNeeded();
          const r = (await button.boundingBox())!;
          const wasPressed = await button.getAttribute('aria-pressed');
          await page.touchscreen.tap(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy);
          await expect(button).toHaveAttribute(
            'aria-pressed',
            button === pin && wasPressed === 'true' ? 'false' : 'true',
          );
        }
      }
      await expect(pin).toHaveAttribute('aria-pressed', initialPin!);
    }
  });
});

test('populated multi-agent bars keep view controls reachable after resizing', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  const pinnedBoard = await (
    await request.post('/api/canvas/boards', { data: { name: 'Toolbar pinned reference' } })
  ).json();
  expect(
    (
      await request.post(`/api/canvas/boards/${pinnedBoard.board.id}/pin`, { headers: { 'x-pmx-workbench': '1' } })
    ).ok(),
  ).toBe(true);
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    ids.push(
      (
        await (
          await request.post('/api/canvas/node', {
            data: {
              type: 'markdown',
              title: `Toolbar probe ${i}`,
              content: 'Counted session touch',
              x: 120 + i * 380,
              y: 100,
            },
          })
        ).json()
      ).id,
    );
  }
  for (const agentId of ['Toolbar Alpha', 'Toolbar Beta']) {
    await request.post('/api/canvas/ax/presence', { data: { source: 'api', agentId, attached: true } });
    for (const id of ids) {
      await request.get(`/api/canvas/node/${id}`, { headers: { 'x-pmx-agent-id': agentId } });
      await request.patch(`/api/canvas/node/${id}`, {
        headers: { 'x-pmx-agent-id': agentId },
        data: { content: `Edited by ${agentId}` },
      });
    }
  }
  await page.goto('/workbench');
  await expect(page.getByLabel('Canvas status: connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'End Toolbar Alpha session', includeHidden: true })).toBeAttached();
  await expect(page.getByRole('button', { name: 'End Toolbar Beta session', includeHidden: true })).toBeAttached();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [1280, 1024, 600, 390, 1920]) {
    await resizeToolbar(page, width);
    const more = page.getByRole('button', {
      name: 'More: export, present, zoom, fit',
      exact: true,
      includeHidden: true,
    });
    const fit = page.getByRole('button', { name: 'Fit canvas', exact: true });
    await expect
      .poll(() =>
        more.or(fit).evaluateAll((controls) =>
          controls.some((control) => {
            // Resize can replace More with Fit; sample the current DOM in one frame.
            const bounds = control.getBoundingClientRect();
            const bar = control.closest('.top-bar')!.getBoundingClientRect();
            return bounds.width > 0 && bounds.x >= bar.x && bounds.right <= bar.right;
          }),
        ),
      )
      .toBe(true);
    await more.or(fit).filter({ visible: true }).click();
    const menuExport = page.getByRole('menuitem', { name: /Export/ });
    const exported = page.getByRole('button', { name: 'Export', exact: true });
    await expect(menuExport.or(exported).filter({ visible: true })).toBeVisible();
    if (await menuExport.isVisible()) {
      await expect(menuExport).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(more).toHaveAttribute('aria-expanded', 'false');
    } else {
      const bounds = (await exported.boundingBox())!;
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 600, height: 900 });
  await request.post('/api/canvas/ax/presence', {
    data: { source: 'api', agentId: 'Toolbar Alpha', attached: false },
  });
  await expect(page.getByTestId('session-receipt')).toBeVisible();
  await page.getByLabel('Expand session panel').click();
  const more = page.getByRole('button', { name: 'More: export, present, zoom, fit', exact: true });
  await more.click();
  await page.getByRole('menuitem', { name: 'Zoom in', exact: true }).click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await page.getByLabel('Collapse session panel').click();
  await expect(page.getByLabel('Expand session panel')).toBeVisible();
  await expect(page.getByTestId('session-receipt')).toBeVisible();
  await more.click();
  await page.getByRole('menuitem', { name: 'Zoom in', exact: true }).click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  // An open menu must not disappear when a resize makes the full toolbar fit.
  await more.click();
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect(page.getByRole('menuitem', { name: 'Fit all', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Fit canvas', exact: true })).toBeVisible();
  await request.delete(`/api/canvas/boards/${pinnedBoard.board.id}`);
});

test('startup screen uses the saved or session theme before the app loads', async ({ page, request }) => {
  // Leave the app unmounted so a late SSE theme cannot hide a first-paint regression.
  await page.route('**/canvas/index.js*', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  const check = async (path: string, theme: string, background: string) => {
    await page.goto(path);
    await expect(page.locator('#app')).toBeEmpty();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('#canvasBootstrap')).toBeVisible();
    await expect(page.locator('#canvasBootstrap')).toHaveCSS('background-color', background);
    await expect(page.locator('#canvasBootstrap')).toHaveCSS('background-image', 'none');
  };
  for (const [theme, background] of [
    ['harbor', 'rgb(8, 21, 36)'],
    ['daylight', 'rgb(246, 247, 249)'],
    ['high-contrast', 'rgb(0, 0, 0)'],
    ['midnight', 'rgb(10, 13, 28)'],
    ['sepia', 'rgb(242, 231, 213)'],
    ['arctic', 'rgb(32, 36, 46)'],
    ['forest', 'rgb(12, 23, 18)'],
    ['volt', 'rgb(11, 13, 11)'],
    ['ember', 'rgb(11, 11, 12)'],
  ] as const) {
    expect((await request.post('/api/canvas/theme', { data: { theme } })).ok()).toBe(true);
    await check('/workbench', theme, background);
  }
  await check('/workbench?theme=sepia', 'sepia', 'rgb(242, 231, 213)');
  await expect(page.locator('.canvas-bootstrap-card')).toHaveCSS('background-color', 'rgb(235, 220, 194)');
  await check('/workbench?theme=invalid', 'ember', 'rgb(11, 11, 12)');
  await page.emulateMedia({ colorScheme: 'light' });
  await check('/workbench?theme=auto', 'daylight', 'rgb(246, 247, 249)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await check('/workbench?theme=auto', 'harbor', 'rgb(8, 21, 36)');
  expect((await request.get('/api/canvas/theme').then((response) => response.json())).theme).toBe('ember');
  await page.unroute('**/canvas/index.js*');
  await page.goto('/workbench');
  await expect(page.locator('#canvasBootstrap')).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ember');
});

test('desktop theme picker lists every registered theme and applies one', async ({ page }) => {
  await page.goto('/workbench');
  await openSettingsItem(page, 'Theme');
  const menu = page.locator('.toolbar-menu');
  await expect(menu.getByRole('menuitemradio')).toHaveCount(9);
  await menu.getByRole('menuitemradio', { name: 'Midnight' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight');
});

test('?theme= session override themes one panel without touching the server-global theme', async ({
  page,
  request,
}) => {
  await page.goto('/workbench?theme=daylight');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');
  // The server-global theme is untouched — every other client still gets dark.
  const shared = (await request.get('/api/canvas/theme').then((r) => r.json())) as { theme?: string };
  expect(shared.theme).toBe('harbor');

  // An explicit pick from the picker ends the override and saves globally.
  await selectTheme(page, 'Ember');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ember');
  await expect
    .poll(async () => ((await request.get('/api/canvas/theme').then((r) => r.json())) as { theme?: string }).theme)
    .toBe('ember');
});

test('?theme=auto follows the host color scheme live', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/workbench?theme=auto');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'harbor');
});

test('Local version checks contact npm only on request and recover offline', async ({ page }) => {
  let checks = 0;
  await page.route('https://registry.npmjs.org/pmx-canvas/latest', async (route) => {
    expect(route.request().headers().referer).toBeUndefined();
    if (++checks === 1) return route.abort();
    return route.fulfill({ json: { version: '100.0.1' } });
  });
  await page.goto('/workbench');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Version & updates' }).click();
  const menu = page.getByRole('menu', { name: 'Version & updates' });
  await expect(menu).toContainText('Local');
  expect(checks).toBe(0);
  const check = menu.getByText('Check npm for updates');
  await check.click();
  await expect(menu).toContainText('Keep working offline');
  await check.click();
  await expect(menu).toContainText('bun add -g pmx-canvas@100.0.1');
  expect(checks).toBe(2);
});

test('the Settings menu opens anchored to its button, not the toolbar edge (Finding T)', async ({ page }) => {
  await page.goto('/workbench');
  const button = page.getByRole('button', { name: 'Settings', exact: true });
  await button.click();
  const menu = page.locator('.toolbar-menu');
  await expect(menu).toBeVisible();
  const buttonBox = await button.boundingBox();
  const menuBox = await menu.boundingBox();
  if (!buttonBox || !menuBox) throw new Error('missing bounding boxes');
  // The 0.4.2 regression anchored the menu to a distant ancestor edge instead
  // of its trigger. In the rail chrome the menu opens immediately to the RIGHT
  // of the trigger, bottom-aligned with it (bottom utility cluster).
  expect(Math.abs(menuBox.x - (buttonBox.x + buttonBox.width + 8))).toBeLessThan(24);
  expect(Math.abs(menuBox.y + menuBox.height - (buttonBox.y + buttonBox.height))).toBeLessThan(24);
});

test('rapid deletes persist in the hosted and standalone workbench', async ({ page, request }) => {
  await withBox(async ({ origin, boards }) => {
    await page.goto(`${origin}/?board=${boards[0]}`);
    await checkRapidDeletes(page, ['Research note', 'Review']);
    await expect(page.locator('[data-node-id="reference-card"]')).toBeVisible();
  });
  for (const [i, title] of ['Local A', 'Local B', 'Local control'].entries()) {
    expect(
      (
        await request.post('/api/canvas/node', {
          data: {
            type: 'markdown',
            title,
            content: 'Keep or remove',
            x: 80 + 355 * i,
            y: 100,
            width: 300,
            height: 160,
          },
        })
      ).ok(),
    ).toBe(true);
  }
  await page.goto('/workbench');
  await checkRapidDeletes(page, ['Local A', 'Local B']);
  await expect(page.locator('.canvas-node .node-title')).toHaveText('Local control');
});

test('bulk Connect previews missing pairs and undoes only its new links', async ({ page, request }) => {
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) {
    const response = await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: `Review ${i}`,
        x: 80 + (i % 3) * 400,
        y: 70 + Math.floor(i / 3) * 220,
        width: 300,
        height: 150,
      },
    });
    ids.push((await response.json()).id);
  }
  for (const [a, b] of [
    [1, 0],
    [0, 1],
    [5, 6],
  ]) {
    expect((await request.post('/api/canvas/edge', { data: { from: ids[a], to: ids[b], type: 'flow' } })).ok()).toBe(
      true,
    );
  }
  const readEdges = async () => {
    const state = await (await request.get('/api/canvas/state')).json();
    return state.edges as Array<{ id: string; from: string; to: string }>;
  };
  const original = await readEdges();
  await page.goto('/workbench');
  const bar = page.getByRole('toolbar', { name: 'Selection' });
  const selectSix = async () => {
    for (let i = 0; i < 6; i++) {
      await page
        .locator('.canvas-node')
        .filter({ hasText: `Review ${i}` })
        .locator('.node-type-icon')
        .first()
        .click({ modifiers: i ? ['Shift'] : [] });
    }
  };
  await selectSix();
  await bar.getByRole('button', { name: 'Connect · 14 links' }).click();
  await expect.poll(async () => (await readEdges()).length).toBe(17);
  const connected = await readEdges();
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      expect(
        connected.some(({ from, to }) => (from === ids[i] && to === ids[j]) || (from === ids[j] && to === ids[i])),
      ).toBe(true);
    }
  }
  await page.keyboard.press('Control+z');
  await expect.poll(readEdges).toEqual(original);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await readEdges()).map((edge) => edge.id)).toEqual(connected.map((edge) => edge.id));
  await selectSix();
  await expect(bar.getByRole('button', { name: 'Connect · 0 links' })).toBeDisabled();
});

test('plain title-bar click selects only that node; shift-click adds; drag moves without selecting', async ({
  page,
  request,
}) => {
  const ids: string[] = [];
  for (const [i, title] of ['Sel A', 'Sel B', 'Sel C'].entries()) {
    const created = (await (
      await request.post('/api/canvas/node', {
        data: { type: 'markdown', title, content: title, x: 120 + i * 400, y: 80, width: 360, height: 180 },
      })
    ).json()) as { id: string };
    ids.push(created.id);
  }
  await request.post('/api/canvas/group', {
    data: { title: 'Sel frame', x: 120, y: 360, width: 420, height: 220 },
  });

  await page.goto('/workbench');
  const bar = page.locator('.selection-bar');
  const nodeByTitle = (title: string) => page.locator('.canvas-node').filter({ hasText: title });
  const titleIcon = (title: string) => nodeByTitle(title).locator('.node-titlebar .node-type-icon');

  // A plain click on the title bar selects the node and offers "Pin as context".
  await titleIcon('Sel A').click();
  await expect(bar).toContainText('1 card selected');
  await expect(bar.getByRole('button', { name: 'Pin as context' })).toBeVisible();

  // Shift-click on two more title bars grows the selection to three (the 0.6.4 script).
  await titleIcon('Sel B').click({ modifiers: ['Shift'] });
  await titleIcon('Sel C').click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('3 cards selected');
  await bar.getByRole('button', { name: 'Pin as context' }).click();
  await expect
    .poll(async () => {
      const pinned = (await (await request.get('/api/canvas/pinned-context')).json()) as { nodeIds: string[] };
      return [...pinned.nodeIds].sort().join(',');
    })
    .toBe([...ids].sort().join(','));

  // A plain click replaces a multi-selection rather than adding to it.
  await titleIcon('Sel A').click({ modifiers: ['Shift'] });
  await titleIcon('Sel B').click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('2 cards selected');
  await titleIcon('Sel C').click();
  await expect(bar).toContainText('1 card selected');
  await expect(nodeByTitle('Sel C')).toHaveClass(/\bselected\b/);

  // A group frame's edge row behaves the same way.
  await page.locator('.canvas-node[data-node-type="group"] .group-name').click();
  await expect(bar).toContainText('1 card selected');
  await expect(page.locator('.canvas-node[data-node-type="group"]')).toHaveClass(/\bselected\b/);
  await titleIcon('Sel A').click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('2 cards selected');

  // A drag moves the node and leaves the selection alone.
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  const before = await nodeByTitle('Sel B').boundingBox();
  await dragNodeTitlebar(page, nodeByTitle('Sel B'), 80, 40);
  const after = await nodeByTitle('Sel B').boundingBox();
  if (!before || !after) throw new Error('missing bounding boxes');
  expect(after.x - before.x).toBeGreaterThan(60);
  expect(after.y - before.y).toBeGreaterThan(25);
  await expect(bar).toHaveCount(0);
});

test('dragging a selected title moves the selection together and undoes in one step', async ({ page }) => {
  await withBox(async ({ origin, boards }) => {
    await page.goto(`${origin}/?board=${boards[0]}`);
    const cards = ['Research note', 'Review', 'Reference'].map((title) =>
      page.locator('.canvas-node').filter({ has: page.locator('.node-title', { hasText: new RegExp(`^${title}$`) }) }),
    );
    const positions = () =>
      Promise.all(
        cards.map((card) =>
          card.evaluate((el) => {
            const { x, y } = el.getBoundingClientRect();
            return { x, y };
          }),
        ),
      );
    await cards[0]!.locator('.node-title').click();
    await cards[1]!.locator('.node-title').click({ modifiers: ['Shift'] });
    const before = await positions();
    const moved = before.map(({ x, y }, i) => (i === 2 ? { x, y } : { x: x - 64, y: y + 37 }));
    await cards[1]!.locator('.node-title').hover();
    const box = (await cards[1]!.locator('.node-title').boundingBox())!;
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 64, y + 37, { steps: 6 });
    await expect.poll(positions).toEqual(moved);
    const saved = page.waitForResponse((r) => r.url().includes('/api/canvas/update') && r.ok());
    await page.mouse.up();
    await saved;
    await expect(page.locator('.selection-bar')).toContainText('2 cards selected');
    await page.reload();
    await expect.poll(positions).toEqual(moved);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(positions).toEqual(before);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(positions).toEqual(moved);
  });
});

test('a paused title drag survives delayed stacking echoes and persists its final position', async ({
  page,
  request,
}) => {
  const { id } = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Keep this move',
        content: 'Held drag',
        x: 120,
        y: 120,
        width: 400,
        height: 240,
      },
    })
  ).json();
  await request.post('/api/canvas/node', { data: { type: 'markdown', content: 'Unrelated', x: 900, y: 80 } });
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/canvas/update', async (route) => {
    const body = route.request().postDataJSON() as {
      updates?: Array<{ zIndex?: number; position?: { x: number; y: number } }>;
    };
    if (body.updates?.every((update) => update.zIndex !== undefined && !update.position)) await held;
    await route.continue();
  });
  await page.goto('/workbench?transport=sse');
  const card = page.locator(`[data-node-id="${id}"]`);
  await expect(card.getByText('Held drag')).toBeVisible();
  const before = (await card.boundingBox())!;
  await page.mouse.move(before.x + 140, before.y + 14);
  await page.mouse.down();
  try {
    await page.mouse.move(before.x + 230, before.y + 74, { steps: 5 });
    await expect.poll(async () => Math.round((await card.boundingBox())!.x - before.x)).toBe(90);
  } finally {
    release();
  }
  // Let any drag-start stacking response arrive while the pointer is held
  // still. Releasing it must not commit the stale server position.
  await page.waitForTimeout(400);
  const saved = page.waitForRequest((r) => r.url().endsWith('/api/canvas/update'));
  await page.mouse.up();
  expect((await saved).postDataJSON().updates).toEqual([expect.objectContaining({ id, position: { x: 210, y: 180 } })]);
  await expect
    .poll(async () => (await (await request.get(`/api/canvas/node/${id}`)).json()).position)
    .toEqual({ x: 210, y: 180 });
  await expect.poll(async () => Math.round((await card.boundingBox())!.x - before.x)).toBe(90);
  await expect.poll(async () => Math.round((await card.boundingBox())!.y - before.y)).toBe(60);
});

for (const transport of ['sse', 'poll'] as const) {
  test(`a ${transport} layout during a paused selection drag keeps and saves the whole selection`, async ({
    page,
    request,
  }) => {
    const add = async (title: string, x: number, y: number) =>
      (
        await (
          await request.post('/api/canvas/node', {
            data: { type: 'markdown', title, content: `${title} body`, x, y, width: 320, height: 200 },
          })
        ).json()
      ).id as string;
    const ids = [await add('Move A', 120, 120), await add('Move B', 520, 120)];
    const bystander = await add('Bystander', 120, 460);
    await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
    await page.goto(`/workbench?transport=${transport}`);
    const card = (id: string) => page.locator(`.canvas-node[data-node-id="${id}"]`);
    await expect(card(bystander).getByText('Bystander body')).toBeVisible();
    const start = await Promise.all([...ids, bystander].map(async (id) => (await card(id).boundingBox())!));
    const offsets = () =>
      Promise.all(
        [...ids, bystander].map(async (id, i) => {
          const box = (await card(id).boundingBox())!;
          return Math.round(box.x - start[i]!.x);
        }),
      );
    await card(ids[0]!).locator('.node-title').click();
    await card(ids[1]!)
      .locator('.node-title')
      .click({ modifiers: ['Shift'] });
    const title = (await card(ids[0]!).locator('.node-title').boundingBox())!;
    await page.mouse.move(title.x + 30, title.y + 8);
    await page.mouse.down();
    try {
      await page.mouse.move(title.x + 130, title.y + 8, { steps: 6 });
      await expect.poll(offsets).toEqual([100, 100, 0]);
      // The pointer pauses while a peer moves the third card: a full layout arrives.
      await request.patch(`/api/canvas/node/${bystander}`, { data: { x: 140 } });
      await expect.poll(offsets).toEqual([100, 100, 20]);
      await page.waitForTimeout(300);
      expect(await offsets()).toEqual([100, 100, 20]);
    } finally {
      await page.mouse.up();
    }
    const saved = async () =>
      Promise.all(ids.map(async (id) => (await (await request.get(`/api/canvas/node/${id}`)).json()).position));
    await expect.poll(saved).toEqual([
      { x: 220, y: 120 },
      { x: 620, y: 120 },
    ]);
    await page.reload();
    await expect(card(bystander).getByText('Bystander body')).toBeVisible();
    await expect.poll(offsets).toEqual([100, 100, 20]);
  });

  test(`each note and chart edit reaches an open ${transport} workbench as one card`, async ({ page, request }) => {
    const add = async (title: string, content: string, x: number) =>
      (
        await (
          await request.post('/api/canvas/node', {
            data: { type: 'markdown', title, content, x, y: 120, width: 320, height: 200 },
          })
        ).json()
      ).id as string;
    const id = await add('Live note', 'Before the agent', 120);
    const steady = await add('Steady note', 'Left alone', 520);
    const chart = await request.post('/api/canvas/graph', {
      data: {
        title: 'First reading',
        graphType: 'bar',
        data: [{ day: 'Mon', total: 7 }],
        xKey: 'day',
        yKey: 'total',
        x: 120,
        y: 380,
        width: 500,
        height: 360,
        strictSize: true,
      },
    });
    const chartId = (await chart.json()).id;
    const frames: string[] = [];
    page.on('response', async (response) => {
      if (!response.url().includes('/api/workbench/poll')) return;
      const body = (await response.json().catch(() => null)) as { events?: Array<{ event: string }> } | null;
      for (const entry of body?.events ?? []) frames.push(entry.event);
    });
    await page.goto(`/workbench?transport=${transport}`);
    const card = (nodeId: string) => page.locator(`.canvas-node[data-node-id="${nodeId}"]`);
    await expect(card(id).getByText('Before the agent')).toBeVisible();
    const viewer = card(chartId).locator('iframe:not([inert])');
    await expect(viewer.contentFrame().getByText('Mon', { exact: true })).toBeVisible();
    const original = await viewer.getAttribute('src');
    frames.length = 0;
    await request.patch(`/api/canvas/node/${id}`, { data: { content: 'After the agent' } });
    await expect(card(id).getByText('After the agent')).toBeVisible();
    await expect(viewer).toHaveAttribute('src', original!);
    await request.patch(`/api/canvas/node/${chartId}`, {
      data: { title: 'Second reading', data: [{ day: 'Tue', total: 31 }] },
    });
    await expect(viewer).not.toHaveAttribute('src', original!);
    await expect(viewer.contentFrame().getByText('Tue', { exact: true })).toBeVisible();
    await expect(card(steady).getByText('Left alone')).toBeVisible();
    if (transport === 'poll') {
      expect(frames.filter((event) => event === 'canvas-node-update' || event === 'canvas-layout-update')).toEqual([
        'canvas-node-update',
        'canvas-node-update',
      ]);
    }
    await page.reload();
    await expect(card(id).getByText('After the agent')).toBeVisible();
    await expect(viewer.contentFrame().getByText('Tue', { exact: true })).toBeVisible();
  });
}

test('lasso hits only the visible chip of a collapsed group and never its hidden cards', async ({ page, request }) => {
  const { id } = await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Hidden note',
        content: 'Keep me',
        x: 420,
        y: 330,
        width: 250,
        height: 160,
        strictSize: true,
      },
    })
  ).json();
  const { id: groupId } = await (
    await request.post('/api/canvas/group', {
      data: { title: 'Folded', childIds: [id], x: 120, y: 100, width: 670, height: 500 },
    })
  ).json();
  await request.post('/api/canvas/viewport', { data: { x: 40, y: 20, scale: 0.8 } });
  await page.goto('/workbench');
  const child = page.locator(`.canvas-node[data-node-id="${id}"]`).filter({ hasText: 'Hidden note' });
  const box = (await child.boundingBox())!;
  await page.getByRole('button', { name: 'Collapse group' }).click();
  await expect(child).toBeHidden();
  const chip = page.getByTestId('group-chip');
  const bounds = (await chip.boundingBox())!;
  const drag = async (x: number, y: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 40, { steps: 6 });
    await page.mouse.up();
  };
  await drag(bounds.x - 15, bounds.y - 15);
  await expect(chip).toHaveClass(/selected/);
  await drag(box.x + 20, box.y + 20);
  await expect(page.locator('.canvas-node.selected')).toHaveCount(0);
  await page.keyboard.press('Delete');
  // Card content can carry the same classes and data attributes as the outer shell.
  await request.post('/api/canvas/node', {
    data: {
      type: 'markdown',
      title: 'Visible note',
      x: 850,
      y: 160,
      content: `<div class="canvas-node" data-node-id="${id}" style="position:static;width:80px;height:40px">Example</div>`,
    },
  });
  const example = page.getByText('Example', { exact: true });
  const nested = (await example.boundingBox())!;
  const visible = (await page.locator('.canvas-node-owner').filter({ hasText: 'Visible note' }).boundingBox())!;
  await page.mouse.move(visible.x - 20, visible.y - 20);
  await page.mouse.down();
  await page.mouse.move(nested.x + 10, nested.y + 10, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.selection-bar')).toContainText('1 card selected');
  await chip.getByRole('button', { name: 'Expand group Folded' }).click();
  await expect(child).toContainText('Keep me');
  await page.reload();
  await expect(child).toBeVisible();

  // A peer can fold the frame after the lasso has already selected both cards.
  const frame = (await page.locator(`.canvas-node[data-node-id="${groupId}"]`).boundingBox())!;
  const note = (await child.boundingBox())!;
  await page.mouse.move(frame.x - 15, frame.y - 15);
  await page.mouse.down();
  await page.mouse.move(note.x + 30, note.y + 30, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.selection-bar')).toContainText('2 cards selected');
  await request.post('/api/canvas/update', { data: { updates: [{ id: groupId, collapsed: true }] } });
  await expect(child).toBeHidden();
  await expect(chip).toHaveClass(/selected/);
  await expect(page.locator('.selection-bar')).toContainText('1 card selected');
  await page.keyboard.press('Delete');
  await expect(chip).toHaveCount(0);
  await expect(child).toBeVisible();
  await page.reload();
  await expect(child).toContainText('Keep me');
});

test('select tool lassos on background drag; pan tool and Space pan instead', async ({ page, request }) => {
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Lasso A', content: 'a', x: 120, y: 80, width: 200, height: 120 },
  });
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Lasso B', content: 'b', x: 380, y: 160, width: 200, height: 120 },
  });

  await page.goto('/workbench');
  await expect(page.locator('.canvas-node')).toHaveCount(2);

  // Select tool (default): plain background drag draws a lasso and selects.
  // Region origin is (52,44); start above-left of both nodes, sweep past them.
  await page.mouse.move(60, 52);
  await page.mouse.down();
  await page.mouse.move(700, 460, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.selection-bar')).toBeVisible();
  const zoomBefore = await page.locator('.top-bar-zoom-label').textContent();

  await page.keyboard.press('Escape');
  await expect(page.locator('.selection-bar')).toHaveCount(0);

  // Held Space: the same drag pans the viewport instead of selecting.
  const worldBefore = await page.evaluate(() => document.querySelector('.canvas-world')!.getBoundingClientRect().x);
  await page.keyboard.down(' ');
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(560, 380, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up(' ');
  const worldAfterSpace = await page.evaluate(() => document.querySelector('.canvas-world')!.getBoundingClientRect().x);
  expect(worldAfterSpace).not.toBe(worldBefore);
  await expect(page.locator('.selection-bar')).toHaveCount(0);
  // Panning must not zoom.
  await expect(page.locator('.top-bar-zoom-label')).toHaveText(zoomBefore ?? '100%');

  // Pan tool: dragging ANYWHERE pans — including starting on a node, which
  // must neither drag the node nor select it.
  const nodeState = await request.get('/api/canvas/state');
  const before = (await nodeState.json()) as { nodes: Array<{ id: string; position: { x: number; y: number } }> };
  await page.getByRole('button', { name: 'Pan (Space)' }).click();
  const nodeBox = await page.locator('.canvas-node').first().boundingBox();
  if (!nodeBox) throw new Error('missing node box');
  await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(nodeBox.x + 120, nodeBox.y + 90, { steps: 5 });
  await page.mouse.up();
  const worldAfterPanTool = await page.evaluate(
    () => document.querySelector('.canvas-world')!.getBoundingClientRect().x,
  );
  expect(worldAfterPanTool).not.toBe(worldAfterSpace);
  const after = (await (await request.get('/api/canvas/state')).json()) as {
    nodes: Array<{ id: string; position: { x: number; y: number } }>;
  };
  for (const node of after.nodes) {
    const prev = before.nodes.find((entry) => entry.id === node.id);
    expect(node.position).toEqual(prev?.position);
  }

  // Back to select for later tests.
  await page.getByRole('button', { name: 'Select (V)' }).click();
});

test('agent presence reaches the browser: sessionActive flips on attach and back on detach', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  await page.goto('/workbench');
  const shell = page.locator('.app-shell');
  await expect(shell).toHaveAttribute('data-session-active', 'false');

  // An external writer (agent mutation, no session) must NOT activate a session.
  await request.post('/api/canvas/node', { data: { type: 'markdown', title: 'External write' } });
  await expect(page.locator('.canvas-node').filter({ hasText: 'External write' })).toHaveCount(1);
  await expect(shell).toHaveAttribute('data-session-active', 'false');

  // session-start on the activity feed attaches → the single gate flips.
  const start = await request.post('/api/canvas/ax/activity', {
    data: { kind: 'session-start', title: 'Copilot session', source: 'copilot' },
  });
  expect(start.ok()).toBe(true);
  await expect(shell).toHaveAttribute('data-session-active', 'true');

  // session-end detaches → back to the quiet board.
  const end = await request.post('/api/canvas/ax/activity', {
    data: { kind: 'session-end', title: 'done', source: 'copilot' },
  });
  expect(end.ok()).toBe(true);
  await expect(shell).toHaveAttribute('data-session-active', 'false');
});

test('agent presence surfaces: cursor + chip on attach, shimmer on mutation, byte-clean on detach', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  const created = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Presence target', content: 'watch me', x: 200, y: 160, width: 360, height: 200 },
  });
  const node = (await created.json()) as { id: string };

  await page.goto('/workbench');
  const target = page.locator('.canvas-node').filter({ hasText: 'Presence target' });
  await expect(target).toHaveCount(1);

  // Quiet board with a live external writer (the create above): panels and
  // chips stay absent, but the writer's dashed cursor IS painted (amended
  // 2026-08-24) so the human sees where it worked.
  await expect(page.locator('.agent-chip')).toHaveCount(0);
  await expect(page.locator('.agent-cursor.is-external')).toHaveCount(1);

  // Attach a thinking session focused on the node.
  const attach = await request.post('/api/canvas/ax/presence', {
    data: { source: 'copilot', label: 'Claude · sonnet', attached: true, phase: 'thinking', focusNodeId: node.id },
  });
  expect(attach.ok()).toBe(true);
  await expect(page.locator('.agent-chip .agent-chip-label')).toHaveText('Thinking');
  await expect(page.locator('.agent-chip')).toHaveClass(/phase-thinking/);

  // The session's cursor is ON the focused node (user-visible placement, not
  // a tuple). The pre-attach external writer still paints its own until a
  // write proves they are the same agent.
  const cursor = page.locator('.agent-cursor:not(.is-external)');
  await expect(cursor).toHaveCount(1);
  const [cursorBox, nodeBox] = await Promise.all([cursor.boundingBox(), target.boundingBox()]);
  if (!cursorBox || !nodeBox) throw new Error('missing boxes');
  expect(cursorBox.x).toBeGreaterThanOrEqual(nodeBox.x);
  expect(cursorBox.x).toBeLessThanOrEqual(nodeBox.x + nodeBox.width);
  expect(cursorBox.y).toBeGreaterThanOrEqual(nodeBox.y);
  expect(cursorBox.y).toBeLessThanOrEqual(nodeBox.y + nodeBox.height);

  // An agent mutation through a plain transport (no session label) is
  // ATTRIBUTED to the attached session: the node shimmers for at least the
  // ghost's minimum dwell and the session's chip follows the tooling phase.
  const patch = await request.patch(`/api/canvas/node/${node.id}`, { data: { title: 'Presence target (edited)' } });
  expect(patch.ok()).toBe(true);
  await expect(target).toHaveClass(/agent-mutating/);
  await expect(page.locator('.agent-chip .agent-chip-label')).toHaveText(/Running node\.update/);
  await expect(target).not.toHaveClass(/agent-mutating/, { timeout: 5000 });
  // The attributed write folded the pre-attach api shadow into the session:
  // exactly one cursor total now, and no external ones.
  await expect(page.locator('.agent-cursor')).toHaveCount(1);
  await expect(page.locator('.agent-cursor.is-external')).toHaveCount(0);

  // The cursor FOLLOWS the session's work: a new node written over the same
  // transport pulls the cursor onto it.
  const second = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Second target', content: 'next', x: 700, y: 420, width: 300, height: 160 },
  });
  expect(second.ok()).toBe(true);
  const secondNode = page.locator('.canvas-node').filter({ hasText: 'Second target' });
  await expect(secondNode).toHaveCount(1);
  await expect
    .poll(async () => {
      const [c, n] = await Promise.all([cursor.boundingBox(), secondNode.boundingBox()]);
      if (!c || !n) return false;
      return c.x >= n.x && c.x <= n.x + n.width && c.y >= n.y && c.y <= n.y + n.height;
    })
    .toBe(true);

  // An IDLE agent's cursor leaves the board (user feedback, 0.5.1 cycle: a
  // wall of parked "Idle" pills covered real node content on a 16-agent
  // board). The element stays mounted — only its paint goes — and any
  // non-idle phase brings it back.
  const goIdle = await request.post('/api/canvas/ax/presence', { data: { source: 'copilot', phase: 'idle' } });
  expect(goIdle.ok()).toBe(true);
  await expect(cursor).toBeHidden();
  await expect(cursor).toHaveCount(1);
  await request.post('/api/canvas/ax/presence', {
    data: { source: 'copilot', cursor: { x: 500, y: 320 } },
  });
  await expect(cursor).toHaveClass(/phase-idle.*has-explicit-cursor/);
  await expect(cursor).toBeVisible();
  await request.post('/api/canvas/ax/presence', {
    data: {
      source: 'api',
      agentId: 'worker',
      label: 'Review worker',
      parentAgentId: 'copilot',
      attached: true,
      phase: 'idle',
      cursor: { x: 600, y: 340 },
    },
  });
  await expect(page.locator('.agent-chip')).toHaveCount(1);
  await expect(page.locator('.agent-chip-workers')).toHaveText('+1 worker');
  await expect(page.locator('.agent-cursor.is-worker')).toBeVisible();
  await page.screenshot({ path: 'test-results/presence-worker-rollup.png' });
  await request.post('/api/canvas/ax/presence', { data: { source: 'api', agentId: 'worker', attached: false } });
  await expect(page.locator('.agent-cursor.is-worker')).toHaveCount(0);
  const wake = await request.post('/api/canvas/ax/presence', { data: { source: 'copilot', phase: 'thinking' } });
  expect(wake.ok()).toBe(true);
  await expect(cursor).toBeVisible();

  // Detach → the board is byte-clean of agent chrome again.
  const detach = await request.post('/api/canvas/ax/presence', { data: { source: 'copilot', attached: false } });
  expect(detach.ok()).toBe(true);
  await expect(page.locator('.agent-chip')).toHaveCount(0);
  await expect(page.locator('.agent-cursor')).toHaveCount(0);
  await expect(page.locator('.agent-mutating')).toHaveCount(0);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-session-active', 'false');
});

test('session panel: work items, gate approval from the panel, drawer below 1180px, gone on detach', async ({
  page,
  request,
}, info) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  const created = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Gate target', content: 'ship it', x: 160, y: 140, width: 360, height: 200 },
  });
  const node = (await created.json()) as { id: string };
  await request.post('/api/canvas/ax/activity', {
    data: { kind: 'session-start', title: 'Claude · sonnet', source: 'copilot' },
  });
  await request.post('/api/canvas/ax/work', {
    data: { title: 'Summarize telemetry', status: 'done', nodeIds: [node.id], source: 'copilot' },
  });
  await request.post('/api/canvas/ax/work', {
    data: {
      title: 'Update widgets',
      status: 'in-progress',
      detail: 'rewriting the tile',
      nodeIds: [node.id],
      source: 'copilot',
    },
  });
  const gateResponse = await request.post('/api/canvas/ax/approval', {
    data: { title: 'Ship REL-421', detail: 'tags the build', nodeIds: [node.id], source: 'copilot' },
  });
  const gate = (await gateResponse.json()) as { approvalGate: { id: string } };

  await page.goto('/workbench');
  const panel = page.locator('.session-panel');
  await expect(panel).toBeVisible();

  // Persisted state shows on a FRESH load (the snapshot is read on connect).
  await expect(panel.locator('.session-item').filter({ hasText: 'Summarize telemetry' })).toHaveClass(/status-done/);
  await expect(panel.locator('.session-item').filter({ hasText: 'Update widgets' })).toHaveClass(/status-running/);
  await expect(panel.locator('.session-gate').filter({ hasText: 'Ship REL-421' })).toHaveCount(1);
  await expect(page.locator('.gate-badge')).toHaveText(/^1 gate · \d+:\d\d$/);
  await expect(page.locator('.agent-chip .agent-chip-label')).toHaveText('Waiting on you');

  // The panel took 320px from the canvas region (poll: the 180ms mount slide
  // means a single sample can land mid-animation).
  await expect
    .poll(async () => {
      const region = await page.locator('.canvas-region').boundingBox();
      const panelBox = await panel.boundingBox();
      if (!region || !panelBox) return null;
      return {
        edge: Math.round(region.x + region.width) === Math.round(panelBox.x),
        width: Math.round(panelBox.width),
      };
    })
    .toEqual({ edge: true, width: 320 });

  // Approve from the panel: resolves the same AX gate the agent awaits.
  await panel.locator('.session-gate').getByRole('button', { name: 'Approve' }).click();
  await expect
    .poll(async () => {
      const response = await request.get(`/api/canvas/ax/approval/${gate.approvalGate.id}`);
      const body = (await response.json()) as { approvalGate?: { status: string } };
      return body.approvalGate?.status;
    })
    .toBe('approved');
  await expect(panel.locator('.session-gate')).toHaveCount(0);
  await expect(page.locator('.gate-badge')).toHaveCount(0);
  // …and the derived phase leaves waiting-approval.
  await expect(page.locator('.agent-chip .agent-chip-label')).not.toHaveText('Waiting on you');
  await expect(panel).toHaveClass(/is-collapsed/);

  // A rejection posts steering feedback to the agent.
  const second = await request.post('/api/canvas/ax/approval', {
    data: { title: 'Delete the prod DB', nodeIds: [node.id], source: 'copilot' },
  });
  expect(second.ok()).toBe(true);
  await panel.locator('.session-gate').getByRole('button', { name: 'Reject' }).click();
  await expect
    .poll(async () => {
      const response = await request.get('/api/canvas/ax/timeline?limit=20');
      const body = (await response.json()) as { steering: Array<{ message: string }> };
      return body.steering.some((steer) => steer.message.includes('Rejected gate "Delete the prod DB"'));
    })
    .toBe(true);

  await expect(panel).toHaveClass(/is-collapsed/);
  await page.getByLabel('Expand session panel').click();
  // Below 1180px the panel becomes a fixed drawer and the canvas reclaims its width.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(async () => panel.evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
  const wideRegion = await page.locator('.canvas-region').boundingBox();
  if (!wideRegion) throw new Error('missing region');
  expect(Math.round(wideRegion.x + wideRegion.width)).toBe(1000);
  await page.screenshot({ path: info.outputPath('session-control-icons.png') });

  // Detach → the panel unmounts and the board is quiet again.
  await request.post('/api/canvas/ax/activity', { data: { kind: 'session-end', title: 'done', source: 'copilot' } });
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-session-active', 'false');
});

test('unattended approval: countdown, auto-hold with a policy entry, reopen from the panel', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  const created = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'TTL target', content: 'x', x: 160, y: 140, width: 320, height: 180 },
  });
  const node = (await created.json()) as { id: string };
  await request.post('/api/canvas/ax/activity', { data: { kind: 'session-start', title: 'Codex', source: 'codex' } });
  const gateResponse = await request.post('/api/canvas/ax/approval', {
    data: { title: 'Delete old branches', nodeIds: [node.id], ttlMs: 3000, source: 'codex' },
  });
  const gate = (await gateResponse.json()) as { approvalGate: { id: string; expiresAt: string | null } };
  expect(gate.approvalGate.expiresAt).toBeTruthy();

  await page.goto('/workbench');
  const panel = page.locator('.session-panel');
  // The gate card counts down and the top-bar badge carries the same clock.
  await expect(panel.locator('[data-testid="gate-countdown"]')).toHaveText(/auto-holds in 0:0[0-3] if unanswered/);
  await expect(page.locator('.gate-badge')).toHaveText(/1 gate · 0:0[0-3]/);

  // Nobody answers → the policy holds it: the card flips to held, the badge
  // and waiting-approval phase clear, and a Policy entry lands in the timeline.
  // A held gate no longer forces the list open (it pinned the panel
  // un-collapsible) — open it to reach the held row and its Reopen.
  await expect(page.locator('.gate-badge')).toHaveCount(0, { timeout: 8000 });
  await page.getByLabel('Expand session panel').click();
  await page.locator('[data-testid="work-items-toggle"]').click();
  await expect(panel.locator('.session-gate-held').filter({ hasText: 'Delete old branches' })).toHaveCount(1, {
    timeout: 8000,
  });
  await expect(panel.locator('.session-gate')).toHaveCount(0);
  await expect(page.locator('.gate-badge')).toHaveCount(0);
  await expect(panel.locator('.session-timeline-label').filter({ hasText: 'Policy' }).first()).toBeVisible();
  const heldState = await (await request.get(`/api/canvas/ax/approval/${gate.approvalGate.id}`)).json();
  expect((heldState as { approvalGate: { status: string } }).approvalGate.status).toBe('held');

  // Reopen from the panel → pending again with a fresh clock.
  await panel.locator('.session-gate-held').getByRole('button', { name: 'Reopen' }).click();
  await expect(panel.locator('.session-gate').filter({ hasText: 'Delete old branches' })).toHaveCount(1);
  await expect(panel.locator('[data-testid="gate-countdown"]')).toHaveText(/auto-holds in 4:5[0-9]|auto-holds in 5:00/);
  await expect(page.locator('.gate-badge')).toHaveText(/1 gate/);
});

test('scope fence: granted from the selection, drawn around the fenced nodes, enforced on agent writes', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  const a = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Fence A', content: 'a', x: 120, y: 120, width: 260, height: 140 },
    })
  ).json()) as { id: string };
  const b = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Fence B', content: 'b', x: 480, y: 160, width: 260, height: 140 },
    })
  ).json()) as { id: string };
  const far = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Far away', content: 'c', x: 1400, y: 900, width: 200, height: 120 },
    })
  ).json()) as { id: string };
  await request.post('/api/canvas/ax/activity', { data: { kind: 'session-start', title: 'Codex', source: 'codex' } });

  await page.goto('/workbench');
  const panel = page.locator('.session-panel');
  await page.getByLabel('Expand session panel').click();
  await expect(panel.locator('[data-testid="session-scope"]')).toContainText('Unscoped');
  await expect(page.locator('.scope-fence')).toHaveCount(0);

  // Select A and B (shift+click toggles a node into the selection) and fence the agent to them.
  await page
    .locator('.canvas-node')
    .filter({ hasText: 'Fence A' })
    .locator('.node-body')
    .click({ modifiers: ['Shift'] });
  await page
    .locator('.canvas-node')
    .filter({ hasText: 'Fence B' })
    .locator('.node-body')
    .click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-bar')).toBeVisible();
  await panel.getByRole('button', { name: /Fence to selection \(2\)/ }).click();
  await expect(panel.locator('[data-testid="session-scope"]')).toContainText('Scoped to 2 cards');

  // The fence is drawn around exactly those nodes.
  const fence = page.locator('.scope-fence');
  await expect(fence).toHaveAttribute('data-fenced-count', '2');
  const [fenceBox, aBox, bBox, farBox] = await Promise.all([
    fence.boundingBox(),
    page.locator('.canvas-node').filter({ hasText: 'Fence A' }).boundingBox(),
    page.locator('.canvas-node').filter({ hasText: 'Fence B' }).boundingBox(),
    page.locator('.canvas-node').filter({ hasText: 'Far away' }).boundingBox(),
  ]);
  if (!fenceBox || !aBox || !bBox || !farBox) throw new Error('missing boxes');
  const encloses = (box: { x: number; y: number; width: number; height: number }) =>
    box.x >= fenceBox.x &&
    box.y >= fenceBox.y &&
    box.x + box.width <= fenceBox.x + fenceBox.width &&
    box.y + box.height <= fenceBox.y + fenceBox.height;
  expect(encloses(aBox)).toBe(true);
  expect(encloses(bBox)).toBe(true);
  expect(encloses(farBox)).toBe(false);
  await expect(fence.locator('.scope-fence-pill-top')).toHaveText('Agent scope · 2 cards');

  // The agent is held to it: an outside write is refused, an inside one lands.
  const blocked = await request.patch(`/api/canvas/node/${far.id}`, { data: { title: 'Agent touched far' } });
  expect(blocked.status()).toBe(403);
  const allowed = await request.patch(`/api/canvas/node/${a.id}`, { data: { title: 'Fence A (agent)' } });
  expect(allowed.ok()).toBe(true);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Fence A (agent)' })).toHaveCount(1);
  expect(b.id).toBeTruthy();

  // Clear it from the panel.
  await panel.getByRole('button', { name: 'Clear' }).click();
  await expect(panel.locator('[data-testid="session-scope"]')).toContainText('Unscoped');
  await expect(page.locator('.scope-fence')).toHaveCount(0);
  const freed = await request.patch(`/api/canvas/node/${far.id}`, { data: { title: 'Agent touched far' } });
  expect(freed.ok()).toBe(true);

  // Fencing a group FRAME grants its members: select the frame alone, fence, and
  // the agent may edit the members (and dissolve the frame) but not the node outside.
  const group = (await (
    await request.post('/api/canvas/group', { data: { title: 'Fence frame', childIds: [a.id, b.id] } })
  ).json()) as { id: string };
  await page.keyboard.press('Escape');
  await page
    .locator('.canvas-node.group-node')
    .filter({ hasText: 'Fence frame' })
    .locator('.group-edge-row')
    .click({ position: { x: 240, y: 6 }, modifiers: ['Shift'] });
  await panel.getByRole('button', { name: /Fence to selection \(1\)/ }).click();
  await expect(panel.locator('[data-testid="session-scope"]')).toContainText('Scoped to 3 cards');
  await expect(page.locator('.scope-fence')).toHaveAttribute('data-fenced-count', '3');
  expect((await request.patch(`/api/canvas/node/${b.id}`, { data: { title: 'Fence B (agent)' } })).ok()).toBe(true);
  expect((await request.patch(`/api/canvas/node/${far.id}`, { data: { title: 'nope' } })).status()).toBe(403);
  expect((await request.post('/api/canvas/group/ungroup', { data: { groupId: group.id } })).ok()).toBe(true);
  await expect(page.locator('.canvas-node.group-node')).toHaveCount(0);
});

test('Copilot adapter and task-named MCP attach share one polling steering recipient', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  await request.post('/api/canvas/node', { data: { type: 'markdown', title: 'Presence fixture', content: 'Ready' } });
  for (const data of [
    { source: 'copilot', label: 'GitHub Copilot', attached: true },
    { source: 'mcp', label: 'Copilot – team overview', attached: true },
    { source: 'mcp', agentId: 'reviewer', label: 'Independent reviewer', attached: true },
  ]) {
    expect((await request.post('/api/canvas/ax/presence', { data })).ok()).toBe(true);
  }
  await request.get('/api/canvas/ax/delivery/pending?consumer=copilot');
  await page.goto('/workbench');
  const icon = page.locator('.canvas-node').filter({ hasText: 'Presence fixture' }).locator('.node-type-icon');
  await icon.click();
  await page.locator('.selection-bar').getByRole('button', { name: 'Pin as context' }).click();
  await expect(page.locator('.command-bar-chip')).toContainText('Presence fixture');
  await icon.click();
  await expect(page.locator('.selection-bar')).toBeVisible();
  const trigger = page.getByRole('button', { name: 'Steer which agent' });
  await trigger.click();
  const picker = page.getByRole('menu', { name: 'Steer which agent' });
  // Delivery queues outlive a board clear; prior tests may leave queued messages.
  await expect(picker.locator('[data-value="GitHub Copilot"]')).toHaveText(
    /^GitHub Copilot · polling(?: · \d+ queued)?$/,
  );
  await expect(picker.locator('[data-value="mcp"]')).toHaveCount(0);
  await expect(picker.locator('[data-value="Independent reviewer"]')).toHaveText(
    /^Independent reviewer(?: · \d+ queued)?$/,
  );
  await picker.locator('[data-value="Independent reviewer"]').click();
  await expect(trigger).toContainText('Independent reviewer');
  await trigger.click();
  await picker.locator('[data-value="GitHub Copilot"]').click();
  await expect(page.locator('.selection-bar')).toBeVisible();
  await page.getByLabel('Steer the agent').fill('Continue the team overview');
  await page.getByLabel('Steer the agent').press('Enter');
  const claims = async (consumer: string) => {
    const result = await (await request.get(`/api/canvas/ax/delivery/pending?consumer=${consumer}`)).json();
    return result.pending.map((entry: { message: string }) => entry.message);
  };
  await expect.poll(() => claims('copilot')).toContain('Continue the team overview');
  expect(await claims('reviewer')).not.toContain('Continue the team overview');
  expect(await claims('mcp')).not.toContain('Continue the team overview');
});

test('steering Send delivers by pointer beside an expanded or collapsed Session panel', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  for (const source of ['reviewer', 'editor']) {
    await request.post('/api/canvas/ax/presence', { data: { source, attached: true } });
  }
  const queue = '/api/canvas/ax/delivery/pending?consumer=reviewer&addressedOnly=true&order=newest';
  await request.get(queue);
  await page.setViewportSize({ width: 908, height: 712 });
  await page.goto('/workbench');
  await page.getByLabel('Expand session panel').click();
  await page.getByRole('button', { name: 'Steer which agent' }).click();
  await page.getByRole('menuitemradio', { name: /^reviewer/ }).click();

  for (const [width, collapsed] of [
    [908, false],
    [600, false],
    [1181, false],
    [908, true],
  ] as const) {
    await page.setViewportSize({ width, height: 712 });
    if (collapsed) await page.getByLabel('Collapse session panel').click();
    const message = `Review at ${width}px, collapsed=${collapsed}: ${crypto.randomUUID()}`;
    await page.getByLabel('Steer the agent', { exact: true }).fill(message);
    await page.getByTestId('command-bar').getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(async () => (await (await request.get(queue)).json()).pending)
      .toContainEqual(expect.objectContaining({ message, target: 'reviewer' }));
  }
});

test('addressed steering: the composer lists connected agents, the picked one alone claims the message', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  // Three connected agents: two sessions and one live writer.
  for (const [label, attached] of [
    ['claude-code', true],
    ['copilot', true],
  ] as const) {
    await request.post('/api/canvas/ax/presence', {
      data: { source: label, attached, phase: 'idle' },
      headers: { 'x-pmx-source': label },
    });
  }
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'By codex', content: 'notes', x: 200, y: 200, width: 240, height: 120 },
    headers: { 'x-pmx-source': 'codex' },
  });
  // A writer with no steering inbox is never offered as a target — codex
  // claiming deliveries once proves it polls, and only then does the picker
  // list it (claim-based steerable, 2026-08-24).
  await request.get('/api/canvas/ax/delivery/pending?consumer=codex');

  await page.goto('/workbench');
  await page.getByLabel('Expand session panel').click();
  await page.getByRole('button', { name: 'Steer which agent' }).click();
  const picker = page.getByRole('menu', { name: 'Steer which agent' });
  await expect(picker).toBeVisible();
  // Writers from earlier tests may still be live (in-memory, 90 s TTL) — assert
  // OUR agents and the ordering rule (sessions before writers), not exact totals.
  await expect
    .poll(async () => {
      const options = await picker.getByRole('menuitemradio').allInnerTexts();
      // Pump-health suffixes (· polling, · N queued) ride on the labels — match
      // on prefixes, and assert the ordering rule (sessions before writers).
      const at = (prefix: string) => options.findIndex((option) => option.startsWith(prefix));
      return (
        at('All agents') >= 0 &&
        at('Claude Code') >= 0 &&
        at('GitHub Copilot') >= 0 &&
        at('Codex · writer') >= 0 &&
        at('Claude Code') < at('Codex · writer') &&
        at('GitHub Copilot') < at('Codex · writer')
      );
    })
    .toBe(true);

  await picker.locator('[data-value="GitHub Copilot"]').click();
  const input = page.getByLabel('Steer the agent');
  await expect(input).toHaveAttribute('placeholder', /Steer GitHub Copilot/);
  await input.fill('own the CI flake, ignore the rest');
  await page.keyboard.press('Enter');

  // Only the addressed consumer can claim it; the panel row names the address.
  const claim = async (consumer: string) =>
    (
      (await (await request.get(`/api/canvas/ax/delivery/pending?consumer=${consumer}&limit=50`)).json()) as {
        pending: Array<{ message: string }>;
      }
    ).pending.some((entry) => entry.message === 'own the CI flake, ignore the rest');
  await expect.poll(() => claim('copilot')).toBe(true);
  expect(await claim('codex')).toBe(false);
  expect(await claim('claude-code')).toBe(false);
  await expect(page.locator('.session-timeline')).toContainText('→ GitHub Copilot · own the CI flake, ignore the rest');

  // The context chip opens its details on click (docs/design/ContextChip.dc.html).
  await page.getByTestId('context-chip').click();
  await expect(page.getByRole('dialog', { name: "In the agent's context" })).toBeVisible();
  await page.keyboard.press('Escape');

  // Work items: collapsed by default with a live summary; a pending gate forces it open.
  const workToggle = page.locator('[data-testid="work-items-toggle"]');
  await expect(workToggle).toContainText('none yet');
  await expect(page.getByRole('list', { name: 'Work items and gates' })).toBeHidden();
  await request.post('/api/canvas/ax/work', {
    data: { title: 'Own the CI flake', status: 'in-progress' },
    headers: { 'x-pmx-source': 'copilot' },
  });
  await expect(workToggle).toContainText('1 running');
  await expect(workToggle.locator('.session-work-dot')).toBeVisible();
  const workList = page.getByRole('list', { name: 'Work items and gates' });
  await expect(workList).toBeHidden();
  await workToggle.click();
  await expect(workList).toBeVisible();
  await expect(workList).toContainText('Own the CI flake');

  // A cancelled item is NOT outstanding work and was not "vetoed" by anyone:
  // the summary counts done against the non-cancelled set and names the rest,
  // and the row chip says "cancelled".
  const cancelledItem = (await (
    await request.post('/api/canvas/ax/work', {
      data: { title: 'Duplicate artifact', status: 'todo' },
      headers: { 'x-pmx-source': 'copilot' },
    })
  ).json()) as { workItem: { id: string } };
  const doneItem = (await (await request.get('/api/canvas/ax/work')).json()) as {
    workItems: Array<{ id: string; title: string }>;
  };
  const flakeId = doneItem.workItems.find((item) => item.title === 'Own the CI flake')!.id;
  await request.patch(`/api/canvas/ax/work/${flakeId}`, { data: { status: 'done' } });
  await request.patch(`/api/canvas/ax/work/${cancelledItem.workItem.id}`, { data: { status: 'cancelled' } });
  await expect(workToggle).toContainText('1/1 done · 1 cancelled');
  await expect(workList.locator(`[data-work-item-id="${cancelledItem.workItem.id}"] .session-item-status`)).toHaveText(
    'cancelled',
  );

  await workToggle.click();
  await expect(workList).toBeHidden();
  const gateResponse = (await (
    await request.post('/api/canvas/ax/approval', {
      data: { title: 'Force-open check', ttlMs: 120000 },
      headers: { 'x-pmx-source': 'copilot' },
    })
  ).json()) as { approvalGate: { id: string } };
  await expect(page.locator('.session-gate').filter({ hasText: 'Force-open check' })).toBeVisible();
  await page.locator('.session-gate').getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('.session-gate')).toHaveCount(0);
  expect(gateResponse.approvalGate.id).toBeTruthy();

  // The fixed undo row: an agent edit on top of the stack surfaces "↩ Undo" in a
  // constant position (the timeline chip alone proved unfindable in live use) —
  // clicking it reverts the edit and the row disappears.
  const undoTarget = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Undo row target', content: 'u', x: 900, y: 640, width: 240, height: 120 },
      headers: { 'x-pmx-source': 'copilot' },
    })
  ).json()) as { id: string };
  const undoRow = page.locator('[data-testid="session-undo-row"]');
  await expect(undoRow).toBeVisible();
  await expect(undoRow).toContainText('Created markdown “Undo row target”');
  await undoRow.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await request.get(`/api/canvas/node/${undoTarget.id}`)).status()).toBe(404);
  await expect(undoRow).toBeHidden();

  // Timeline kind filters: "Steer" keeps steering-shaped rows only; "All" restores the mix.
  const filters = page.locator('.session-timeline-filters');
  // All six chips sit on ONE row (they wrapped to two when Assistant landed)
  // and FIT — the row's overflow escape hatch must not be hiding the last one.
  const rowTops = await filters
    .locator('.activity-filter')
    .evaluateAll((chips) => chips.map((chip) => (chip as HTMLElement).offsetTop));
  expect(new Set(rowTops).size).toBe(1);
  const fit = await filters.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
  // Each chip explains its row kind — native `title` never renders in embedded
  // panes, so the caption under the row carries the hovered (else active)
  // chip's meaning where every surface can see it.
  const filterHint = page.locator('[data-testid="timeline-filter-hint"]');
  await expect(filterHint).toHaveText(/Everything below in one feed/);
  await filters.getByRole('button', { name: 'Evidence' }).hover();
  await expect(filterHint).toHaveText(/Proof agents recorded/);
  await filters.getByRole('button', { name: 'Updates' }).hover();
  await expect(filterHint).toHaveText(/Board edits agents made/);
  await filters.getByRole('button', { name: 'Steer' }).click();
  await expect(page.locator('.session-timeline .session-timeline-label').first()).toHaveText('Steer');
  await expect(page.locator('.session-timeline')).not.toContainText('Update');
  // The composer steer's row names its writer — the human reads as "you".
  await expect(page.locator('.session-timeline .session-timeline-who').first()).toHaveText('you');
  await filters.getByRole('button', { name: 'Updates' }).click();
  await expect(page.locator('.session-timeline .session-timeline-label').first()).toHaveText('Update');
  // Update rows are attributed too: with several assistants writing, every row
  // must answer "who wrote this" (multi-assistant attribution).
  await expect(page.locator('.session-timeline .session-timeline-who').first()).not.toBeEmpty();
  await filters.getByRole('button', { name: 'All' }).click();

  // The picked agent disconnecting falls back to broadcast.
  await request.post('/api/canvas/ax/presence', {
    data: { source: 'copilot', attached: false },
    headers: { 'x-pmx-source': 'copilot' },
  });
  await expect(input).toHaveAttribute('placeholder', /Steer the agent/);
  await expect(page.getByRole('button', { name: 'Steer which agent' })).toHaveText('All agents');
});

test('one agent with sessions on two boards is one choice per person, and the session on the open board receives', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  const boards: string[] = [];
  // The person switches boards. An agent-less open would be booked as the attached session's own move.
  const show = (id: string) =>
    request.post('/api/canvas/boards/open', { data: { id }, headers: { 'x-pmx-workbench': '1' } });
  const attach = (agentId: string, person: string) =>
    request.post('/api/canvas/ax/presence', {
      data: { source: 'sdk', agentId, label: `Amp · ${person}`, attached: true },
    });
  for (const [name, agentId] of [
    ['Steer here', 'amp-0000a1'],
    ['Steer there', 'amp-0000b2'],
  ] as const) {
    const { board } = await (
      await request.post('/api/canvas/boards', { data: { name }, headers: { 'x-pmx-workbench': '1' } })
    ).json();
    boards.push(board.id);
    await show(board.id);
    await attach(agentId, 'Robin');
  }
  // Newest and on the open board, so only the person boundary keeps Robin's message away from it.
  await attach('amp-0000c3', 'Morgan');
  try {
    const claims = async (consumer: string) =>
      (
        await (await request.get(`/api/canvas/ax/delivery/pending?consumer=${consumer}&addressedOnly=true`)).json()
      ).pending.map((entry: { message: string }) => entry.message);
    await page.goto('/workbench?name=Robin');
    const picker = page.getByRole('button', { name: 'Steer which agent' });
    const input = page.getByLabel('Steer the agent', { exact: true });
    const amp = page.locator('[role="menuitemradio"][data-value="Amp"]');
    const others = page.locator('[role="menuitemradio"][data-value^="Amp · "]');
    await picker.click();
    await expect(amp).toHaveCount(1);
    await expect(others).toHaveText([/^Amp · Morgan/]);
    await amp.click();
    const send = async (message: string) => {
      await input.fill(message);
      await input.press('Enter');
      await expect(input).toHaveValue('');
    };
    await send('for the second board');
    expect(await claims('amp-0000b2')).toEqual(['for the second board']);
    expect(await claims('amp-0000a1')).toEqual([]);

    await show(boards[0]!);
    await expect(page.locator('.top-bar')).toContainText('Steer here');
    await expect(input).toHaveAttribute('placeholder', /Steer (?:Amp|the agent),/);
    await picker.click();
    await amp.click();
    await send('for the first board');
    expect(await claims('amp-0000a1')).toEqual(['for the first board']);
    expect(await claims('amp-0000b2')).toEqual(['for the second board']);
    await expect(page.getByTestId('command-bar')).not.toContainText('0000');
    expect(await claims('amp-0000c3')).toEqual([]);

    await page.goto('/workbench?name=Morgan');
    await picker.click();
    await expect(others).toHaveText([/^Amp · Robin/]);
    await amp.click();
    await send('from Morgan');
    expect(await claims('amp-0000c3')).toEqual(['from Morgan']);
    expect(await claims('amp-0000a1')).toEqual(['for the first board']);
    expect(await claims('amp-0000b2')).toEqual(['for the second board']);
  } finally {
    for (const agentId of ['amp-0000a1', 'amp-0000b2', 'amp-0000c3'])
      await request.post('/api/canvas/ax/presence', { data: { source: 'sdk', agentId, attached: false } });
  }
});

test('five standalone stdio MCP cursor labels clear cards and viewport edges', async ({ page, request }) => {
  test.setTimeout(60_000);
  await setWorkspaceFeatures(request, { agentSessions: true });
  await page.goto('/workbench');
  const clients = cursorCards.map(({ title }) => new Client({ name: title, version: '1' }));
  const ids = cursorCards.map(({ title }) => `writer-${title}`);
  try {
    const nodes: string[] = [];
    for (const card of cursorCards)
      nodes.push(
        (await (await request.post('/api/canvas/node', { data: card, headers: { 'x-pmx-workbench': '1' } })).json()).id,
      );
    await Promise.all(
      clients.map(async (client, i) => {
        const transport = new StdioClientTransport({
          command: 'bun',
          args: ['src/cli/index.ts', '--mcp'],
          env: { PMX_CANVAS_PORT: String(playwrightPort) },
        });
        await test.step(`Connect ${ids[i]} over stdio`, () => client.connect(transport));
        const result = await test.step(`Set presence for ${ids[i]}`, () =>
          client.callTool({
            name: 'canvas_ax_state',
            arguments: {
              action: 'set-presence',
              phase: 'thinking',
              agentId: ids[i],
              attached: true,
              label: cursorCards[i]!.title,
              focusNodeId: nodes[i === 1 ? 0 : i],
            },
          }));
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
      }),
    );
    expect(await checkCursorZoom(page, nodes[0]!, ids.slice(0, 2))).toBeLessThan(1);
    await clients[1]!.callTool({
      name: 'canvas_ax_state',
      arguments: { action: 'set-presence', agentId: ids[1], focusNodeId: nodes[1] },
    });
    await checkCursorLabels(page, ids, async (width) => {
      await page.screenshot({ path: test.info().outputPath(`five-local-${width}.png`) });
    });
    const farCard = await request.post('/api/canvas/node', {
      data: { ...cursorCards[0], title: 'Distant card', x: 100000 },
      headers: { 'x-pmx-workbench': '1' },
    });
    expect(farCard.ok()).toBe(true);
    await expect(page.locator('.canvas-node').filter({ hasText: 'Distant card' })).toHaveCount(1);
    await page.keyboard.press('f');
    await expect.poll(() => renderedCamera(page).then((camera) => camera.scale)).toBeLessThan(0.03);
    const clustered = page.locator('.agent-cursor[data-session-id^="writer-"]');
    expect((await clustered.first().locator('svg').boundingBox())!.width).toBeCloseTo(16, 1);
    await assertCursorLabelsClear(clustered);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
  }
});

test('standalone prompt revisions and self-linked board counts follow the live layout', async ({ page, request }) => {
  const add = async (args: object) => {
    const res = await request.post('/api/canvas/batch', { data: { operations: [{ op: 'node.add', args }] } });
    const batch = await res.json();
    expect(batch.ok, batch.error).toBe(true);
    return batch.results[0].id as string;
  };
  const prompt = await add({ type: 'prompt', data: { content: 'Original draft' } });
  const { activeBoardId } = await (await request.get('/api/canvas/boards')).json();
  const link = await add({ type: 'board', data: { boardId: activeBoardId } });
  await page.goto('/workbench');
  const count = page.locator(`[data-node-id="${link}"] .board-node-meta`).first();
  await expect(count).toHaveText('Board · 2 cards');
  const draft = page.locator(`[data-node-id="${prompt}"] textarea`);
  await expect(draft).toHaveValue('Original draft');
  await request.patch(`/api/canvas/node/${prompt}`, { data: { content: 'Revised question' } });
  await expect(draft).toHaveValue('Revised question');
  await draft.fill('Human draft');
  await request.patch(`/api/canvas/node/${prompt}`, { data: { content: 'Later revision' } });
  await add({ type: 'context', content: 'Only authored context' });
  await expect(count).toHaveText('Board · 3 cards');
  await expect(draft).toHaveValue('Human draft');
});

test('standalone stdio MCP cursor moves between created cards', async ({ page }) => {
  await page.goto('/workbench');
  const client = new Client({ name: 'cursor-audit', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: 'bun',
        args: ['src/cli/index.ts', '--mcp'],
        env: { PMX_CANVAS_PORT: String(playwrightPort) },
      }),
    );
    for (const x of [120, 640]) {
      const title = `Cursor check ${x}`;
      const result = await client.callTool({
        name: 'canvas_node',
        arguments: {
          action: 'add',
          type: 'markdown',
          title,
          content: title,
          x,
          y: 140,
          width: 270,
          height: 160,
          agentId: 'cursor-audit',
        },
      });
      expect(result.isError).not.toBe(true);
      const tip = page.locator('.agent-cursor[data-session-id="cursor-audit"] .agent-cursor-glyph');
      await expect(tip).toBeInViewport();
      await expect
        .poll(async () => {
          const p = await tip.boundingBox(),
            c = await page.locator('.canvas-node').filter({ hasText: title }).boundingBox();
          return !!(p && c && p.x >= c.x && p.x < c.x + c.width && p.y >= c.y && p.y < c.y + c.height);
        })
        .toBe(true);
    }
    const first = await page
      .locator('.canvas-node')
      .filter({ hasText: 'Cursor check 120' })
      .getAttribute('data-node-id');
    const second = await page
      .locator('.canvas-node')
      .filter({ hasText: 'Cursor check 640' })
      .getAttribute('data-node-id');
    const cursor = page.locator('.agent-cursor[data-session-id="cursor-audit"]');
    const run = async (name: string, args: object) => {
      const result = await client.callTool({ name, arguments: { agentId: 'cursor-audit', ...args } });
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    };
    await run('canvas_node', { action: 'get', id: first, full: true });
    await expect(cursor).toContainText('Reading');
    await run('canvas_node', { action: 'update', id: first, content: 'Updated evidence' });
    await expect(cursor).toContainText('Editing');
    await run('canvas_edge', { action: 'add', from: first, to: second, type: 'references' });
    await expect(cursor).toContainText('Connecting');
    await expect
      .poll(() =>
        cursor.evaluate((el) => {
          const path = document.querySelector<SVGPathElement>('path[data-edge-id]')!;
          const end = path.getPointAtLength(path.getTotalLength());
          const tip = new DOMMatrix(getComputedStyle(el).transform);
          return Math.hypot(tip.e - end.x, tip.f - end.y);
        }),
      )
      .toBeLessThan(1);
    const ink = await client.callTool({
      name: 'canvas_view',
      arguments: {
        action: 'add-annotation',
        id: 'cursor-ink',
        points: [
          { x: 95, y: 270 },
          { x: 180, y: 215 },
          { x: 255, y: 270 },
        ],
        agentId: 'cursor-audit',
      },
    });
    expect(ink.isError).not.toBe(true);
    await expect(page.locator('.agent-cursor[data-session-id="cursor-audit"]')).toHaveCSS(
      'transform',
      'matrix(1, 0, 0, 1, 255, 270)',
    );
    await expect(cursor).toContainText('Drawing');
    const points = [
      { x: 95, y: 270 },
      { x: 180, y: 215 },
      { x: 255, y: 270 },
    ];
    for (const x of [320, 390]) {
      points.push({ x, y: 235 });
      const result = await client.callTool({
        name: 'canvas_view',
        arguments: { action: 'update-annotation', id: 'cursor-ink', points, agentId: 'cursor-audit' },
      });
      expect(result.isError).not.toBe(true);
      await expect(cursor).toHaveCSS('transition-duration', '0s');
      await expect(cursor).toHaveCSS('transform', `matrix(1, 0, 0, 1, ${x}, 235)`);
    }
  } finally {
    await client.close();
  }
});

test('human-started session: start from the quiet board, steer from the command bar, end to a receipt', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  // rail-chrome-v2 phase 5: the whole loop without an adapter — the human
  // attaches a session, the board flips to a Focus Session, agent writes are
  // attributed to it, steering goes out from the command bar, and ending it
  // leaves a receipt whose View diff is the session's own changes.
  const spec = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Spec', content: 'the plan', x: 120, y: 120, width: 300, height: 160 },
    })
  ).json()) as { id: string };
  await request.post('/api/canvas/context-pins', { data: { nodeIds: [spec.id] } });

  await page.goto('/workbench');
  const shell = page.locator('.app-shell');
  await expect(shell).toHaveAttribute('data-session-active', 'false');
  await expect(page.getByTestId('context-chip')).toContainText('1 card');
  await expect(page.locator('.command-bar')).toHaveCount(0);
  const start = page.getByRole('button', { name: 'Start agent session' });
  await expect(start).toBeVisible();

  await start.click();
  await expect(shell).toHaveAttribute('data-session-active', 'true');
  await expect(start).toHaveCount(0);
  await expect(page.locator('.session-panel')).toBeVisible();
  await expect(page.locator('.session-panel')).toHaveClass(/is-collapsed/);
  await page.getByLabel('Expand session panel').click();
  await expect(page.locator('.agent-chip .agent-chip-who')).toHaveText('Agent session');
  // The command bar carries the pins as chips; the context chip stays in the top bar.
  await expect(page.getByTestId('context-chip')).toContainText('1 card');
  const bar = page.locator('.command-bar');
  await expect(bar).toBeVisible();
  await expect(bar.locator('.command-bar-chip-label')).toHaveText(['Spec']);

  // Attaching over a non-empty board took the pre-session snapshot.
  const snapshots = (await (await request.get('/api/canvas/snapshots?all=true')).json()) as Array<{ name: string }>;
  expect(snapshots.some((entry) => entry.name.startsWith('Before session · Agent session · '))).toBe(true);

  // Use the actual standalone adapter, just as the packaged Box audit uses OAuth MCP.
  const client = new Client({ name: 'session-audit', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: 'bun',
        args: ['src/cli/index.ts', '--mcp'],
        env: { PMX_CANVAS_PORT: String(playwrightPort) },
      }),
    );
    const result = await client.callTool({
      name: 'canvas_node',
      arguments: {
        action: 'add',
        type: 'markdown',
        title: 'Agent note',
        content: 'draft',
        x: 520,
        y: 120,
        width: 260,
        height: 140,
      },
    });
    expect(result.isError).not.toBe(true);
  } finally {
    await client.close();
  }
  const added = page.locator('.canvas-node').filter({ hasText: 'Agent note' });
  await expect(added).toBeInViewport();
  const cursor = page.locator('.agent-cursor:not(.is-external) .agent-cursor-glyph');
  await expect(cursor).toBeVisible();
  await expect
    .poll(async () => {
      const card = await added.boundingBox(),
        tip = await cursor.boundingBox();
      return (
        card && tip && tip.x >= card.x && tip.x < card.x + card.width && tip.y >= card.y && tip.y < card.y + card.height
      );
    })
    .toBe(true);

  // Steer from the command bar.
  const steer = bar.getByLabel('Steer the agent');
  await steer.fill('Keep the spec node as the source of truth');
  await steer.press('Enter');
  await expect(steer).toHaveValue('');
  await expect
    .poll(async () => {
      const body = (await (await request.get('/api/canvas/ax/timeline?limit=20')).json()) as {
        steering: Array<{ message: string }>;
      };
      return body.steering.some((entry) => entry.message === 'Keep the spec node as the source of truth');
    })
    .toBe(true);
  await expect(
    page.locator('.session-panel .session-timeline-row').filter({ hasText: 'Keep the spec node' }),
  ).toHaveCount(1);

  // End it from the panel → quiet board + receipt.
  await page.locator('.session-panel').getByRole('button', { name: 'End' }).click();
  await expect(page.locator('.text-prompt-description')).toContainText('Unread instructions stay queued');
  await page.locator('.text-prompt-confirm').click();
  await expect(shell).toHaveAttribute('data-session-active', 'false');
  await expect(page.locator('.session-panel')).toHaveCount(0);
  await expect(page.locator('.command-bar')).toHaveCount(0);
  await expect(page.getByTestId('context-chip')).toContainText('card');
  await expect(page.getByRole('button', { name: 'Start agent session' })).toBeVisible();
  const receipt = page.locator('[data-testid="session-receipt"]');
  await expect(receipt).toBeVisible();
  await expect(receipt.locator('[data-row="created"]').getByText('Agent note', { exact: true })).toBeVisible();
  // Items + Done always show; the cancelled/rejected/held outcome tiles render
  // only when non-zero (and never as one "Vetoed" pile).
  await expect(receipt.locator('.session-receipt-tile-value')).toHaveText(['0', '0']);

  // View diff = what the session did: one node added, nothing removed.
  await receipt.getByRole('button', { name: 'View diff' }).click();
  await expect(receipt.locator('[data-testid="session-receipt-diff"]')).toHaveText(
    'This session: 1 added · 0 removed · 0 modified',
  );

  // History opens the History drawer (item 8): the session is an entry with
  // the same diff and a pre-state restore.
  await receipt.getByRole('button', { name: 'History' }).click();
  const drawer = page.locator('[data-testid="history-drawer"]');
  await expect(drawer).toBeVisible();
  const entry = drawer.locator('[data-testid="history-session"]').first();
  await expect(entry.locator('.snapshot-item-name')).toHaveText('Agent session — Agent session');
  await entry.getByRole('button', { name: 'View diff' }).click();
  await expect(entry.locator('.snapshot-item-diff')).toContainText('1 added · 0 removed · 0 modified');
  await entry.getByRole('button', { name: 'Restore pre-state' }).click();
  await entry.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator('.canvas-node').filter({ hasText: 'Agent note' })).toHaveCount(0);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Spec' })).toHaveCount(1);
  await expect(drawer).toHaveCount(0);

  await receipt.getByRole('button', { name: 'Dismiss receipt' }).click();
  await expect(receipt).toHaveCount(0);
});

test('panel Undo refuses intervening agent and human edits without sending steering', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  await request.post('/api/canvas/ax/activity', {
    data: { kind: 'session-start', title: 'Workshop', source: 'copilot' },
  });
  await page.goto('/workbench');
  await page.getByLabel('Expand session panel').click();
  await request.post('/api/canvas/node', { data: { type: 'markdown', title: 'Earlier draft', content: 'draft' } });
  const row = page.getByTestId('session-undo-row');
  await expect(row).toContainText('Earlier draft');
  const steering = async () => (await (await request.get('/api/canvas/ax/timeline?limit=20')).json()).steering;
  const before = await steering();
  for (const actor of ['agent', 'human']) {
    const title = `New ${actor} note`;
    // Leave the route on: when a `times: 1` route expires, Playwright can drop the panel's follow-up refresh.
    await page.route('**/api/canvas/undo', async (route) => {
      const token = route.request().headers()['x-pmx-workbench-token'];
      await request.post('/api/canvas/node', {
        headers: actor === 'human' ? { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': token } : {},
        data: { type: 'markdown', title, content: 'Keep me' },
      });
      await route.continue();
    });
    const response = page.waitForResponse('**/api/canvas/undo');
    await row.getByRole('button').click();
    expect((await response).status()).toBe(409);
    const { top } = await (await request.get('/api/canvas/history')).json();
    expect(top.actor).toBe(actor);
    expect(top.description).toContain(title);
    if (actor === 'agent') await expect(row).toContainText(title);
  }
  await expect(row).toHaveCount(0);
  for (const title of ['Earlier draft', 'New agent note', 'New human note']) {
    await expect(page.locator('.canvas-node').filter({ hasText: title })).toHaveCount(1);
  }
  expect(await steering()).toEqual(before);
});

test('shared undo: the panel undoes the agent’s latest edit and tells it; Ctrl+Z works the same stack', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  // rail-chrome-v2 phase 7, item 10.
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Human note', content: 'mine', x: 120, y: 120, width: 300, height: 160 },
    headers: { 'x-pmx-workbench': '1' },
  });
  await request.post('/api/canvas/ax/activity', {
    data: { kind: 'session-start', title: 'Claude', source: 'copilot' },
  });
  await page.goto('/workbench');
  await expect(page.locator('.session-panel')).toBeVisible();

  // The agent writes: the timeline shows it as an Update with the undo affordance.
  await page.getByLabel('Expand session panel').click();
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Agent draft', content: 'draft', x: 520, y: 120, width: 300, height: 160 },
  });
  await expect(page.locator('.canvas-node').filter({ hasText: 'Agent draft' })).toHaveCount(1);
  const row = page.locator('.session-timeline-row').filter({ hasText: 'Created markdown “Agent draft”' });
  await expect(row).toHaveCount(1);
  await row.getByTestId('timeline-undo').click();
  await expect(page.locator('.canvas-node').filter({ hasText: 'Agent draft' })).toHaveCount(0);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Human note' })).toHaveCount(1);
  await expect(row.locator('.session-timeline-undone')).toHaveText('undone · steering sent');
  await expect
    .poll(async () => {
      const body = (await (await request.get('/api/canvas/ax/timeline?limit=20')).json()) as {
        steering: Array<{ message: string }>;
      };
      return body.steering.some((entry) => entry.message.startsWith('Undid your edit: Created markdown “Agent draft”'));
    })
    .toBe(true);

  // A human edit on top: no undo affordance on the agent row; Ctrl+Z undoes the human's.
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Human second', content: 'x', x: 120, y: 420, width: 300, height: 160 },
    headers: { 'x-pmx-workbench': '1' },
  });
  await expect(page.locator('.canvas-node').filter({ hasText: 'Human second' })).toHaveCount(1);
  await expect(page.locator('[data-testid="timeline-undo"]')).toHaveCount(0);
  await page.locator('.canvas-viewport').click({ position: { x: 16, y: 16 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Human second' })).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Human second' })).toHaveCount(1);
  // Ctrl+Y — the Windows redo convention — drives the same redo.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Human second' })).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Human second' })).toHaveCount(1);

  // Undo and steering are separate writes. A refused steer must not look sent.
  await request.post('/api/canvas/node', { data: { type: 'markdown', title: 'Unsent feedback' } });
  const unsent = page.locator('.session-timeline-row').filter({ hasText: 'Created markdown “Unsent feedback”' });
  await page.route('**/api/canvas/ax/steer', (route) => route.fulfill({ status: 409, json: { ok: false } }), {
    times: 1,
  });
  await unsent.getByTestId('timeline-undo').click();
  await expect(unsent.locator('.session-timeline-undone')).toHaveText('undone');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Unsent feedback' })).toHaveCount(0);

  await request.post('/api/canvas/ax/activity', { data: { kind: 'session-end', title: 'done', source: 'copilot' } });
});

test('keyboard: arrow keys traverse nodes spatially, Enter opens, overlays trap and restore focus', async ({
  page,
  request,
}) => {
  // rail-chrome-v2 item 18.
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Key A', content: 'a', x: 100, y: 100, width: 240, height: 120 },
  });
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Key B', content: 'b', x: 500, y: 110, width: 240, height: 120 },
  });
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Key C', content: 'c', x: 120, y: 400, width: 240, height: 120 },
  });
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');

  const a = page.locator('.canvas-node').filter({ hasText: 'Key A' });
  await a.click({ position: { x: 120, y: 90 } });
  await a.focus();
  await expect(a).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Key B' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(a).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const c = page.locator('.canvas-node').filter({ hasText: 'Key C' });
  await expect(c).toBeFocused();

  // Enter opens the focused node; the overlay traps focus and Esc restores it.
  await page.keyboard.press('Enter');
  const overlay = page.locator('.expanded-overlay-panel');
  await expect(overlay).toBeVisible();
  await expect(overlay.locator(':focus')).toHaveCount(1);
  for (let i = 0; i < 12; i += 1) await page.keyboard.press('Tab');
  await expect(overlay.locator(':focus')).toHaveCount(1);
  const pin = overlay.locator('.expanded-pin');
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Control+y');
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
  await expect(c).toBeFocused();
});

test('polling collaborators follow cursor motion promptly in both directions with an embedded peer', async ({
  browser,
  page,
  request,
}) => {
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Cursor cadence', content: 'Shared canvas', x: 80, y: 80 },
  });
  const peerContext = await trackedContext(browser);
  const host = await peerContext.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  await host.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/workbench?transport=poll&name=motion-sender');
  // An inert same-origin document hosts the iframe, without mounting another app.
  await host.goto('/health');
  await host.setContent(
    `<iframe src="${new URL('/workbench?transport=poll&name=motion-peer', page.url())}" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>`,
  );
  const peer = host.frameLocator('iframe');
  await page.locator('.canvas-node').waitFor();
  await peer.locator('.canvas-node').waitFor();
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
  await peer.getByRole('button', { name: 'Reset view', exact: true }).click();
  await page.mouse.move(600, 450);
  await host.mouse.move(750, 500);
  const senderCursor = peer.locator('.human-cursor').filter({ hasText: 'motion-sender' });
  const peerCursor = page.locator('.human-cursor').filter({ hasText: 'motion-peer' });
  await expect(senderCursor).toBeVisible();
  await expect(peerCursor).toBeVisible();
  for (const [sender, cursor] of [
    [page, senderCursor],
    [host, peerCursor],
  ] as const) {
    for (const point of [
      { x: 580, y: 490 },
      { x: 820, y: 420 },
      { x: 660, y: 550 },
    ]) {
      await sender.mouse.move(point.x, point.y);
      await expect
        .poll(
          async () => {
            const box = await cursor.boundingBox();
            return !!box && Math.abs(box.x - point.x) < 2 && Math.abs(box.y - point.y) < 2;
          },
          { timeout: 650, intervals: [16, 32, 50] },
        )
        .toBe(true);
    }
  }
  await expect(page.locator('.human-cursor').filter({ hasText: 'motion-sender' })).toHaveCount(0);
  await expect(peer.locator('.human-cursor').filter({ hasText: 'motion-peer' })).toHaveCount(0);
  await page.mouse.move(20, 400);
  await expect(senderCursor).toHaveCount(0, { timeout: 650 });
});

test('Mac Share follows the verified local board and disappears when its grant is removed', async ({
  page,
  request,
}) => {
  const { board } = await (await request.post('/api/canvas/boards', { data: { name: 'Harbor' } })).json();
  await page.addInitScript(() => {
    Object.defineProperty(window, 'webkit', {
      value: { messageHandlers: { pmxLocalName: { postMessage: async () => 'You' } } },
    });
  });
  await page.goto(`/?visit=${board.id}`);
  await expect(page.locator('.board-switcher-button')).toHaveAttribute('data-current-board', board.id);
  const share = page.getByRole('button', { name: 'Share', exact: true });
  await expect(share).toHaveCount(0);
  await page.evaluate((id) => {
    document.documentElement.dataset.macShare = id;
  }, board.id);
  await expect(share).toBeVisible();
  await expect(share).toHaveAttribute('data-board', board.id);
  await expect(share).not.toHaveAttribute('data-pmx-access');
  await page.evaluate(() => {
    document.documentElement.dataset.macShare = 'another-board';
  });
  await expect(share).toHaveCount(0);
  await page.evaluate((id) => {
    document.documentElement.dataset.macShare = id;
  }, board.id);
  await expect(share).toBeVisible();
  await page.evaluate(() => {
    delete document.documentElement.dataset.macShare;
  });
  await expect(share).toHaveCount(0);
});

test('Mac board avatar and live cursor follow the app name instead of browser storage', async ({ page, request }) => {
  await page.addInitScript(() => {
    localStorage.setItem('pmx-canvas-human-name', 'Browser label');
    Object.defineProperty(window, 'webkit', {
      value: {
        messageHandlers: { pmxLocalName: { postMessage: async () => sessionStorage.getItem('profile') ?? 'You' } },
      },
    });
  });
  await page.goto('/?name=Link');
  await expect(page.getByRole('button', { name: 'Your name: You' })).toHaveText('Y');
  await page.evaluate(() => {
    sessionStorage.setItem('profile', 'Sky');
    window.dispatchEvent(new Event('pmx-name-changed'));
  });
  const avatar = page.getByRole('button', { name: 'Your name: Sky' });
  await expect(avatar).toHaveText('S');
  await avatar.hover();
  await expect(page.getByText('Shown on your cursor: Sky')).toBeVisible();
  await expect
    .poll(async () => (await (await request.get('/api/canvas/human-presence')).json()).humans)
    .toContainEqual(expect.objectContaining({ name: 'Sky' }));
  await expect(page.evaluate(() => localStorage.getItem('pmx-canvas-human-name'))).resolves.toBe('Browser label');
});

test('guest names survive reload and reconnect without merging visitors or changing access markers', async ({
  browser,
  request,
}) => {
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Field notes', content: 'Fictional collaboration fixture.', x: 120, y: 90 },
  });
  const first = await trackedContext(browser);
  const second = await trackedContext(browser);
  const alex = await first.newPage();
  const sam = await second.newPage();
  // Offline emulation does not close Chromium's existing SSE connection.
  // Interrupt polling (the Amp Portal default), with an SSE peer as the observer.
  await alex.goto('/workbench?transport=poll&name=initial-name');
  await sam.goto('/workbench?transport=sse');
  const names = async () =>
    (
      (await (await request.get('/api/canvas/human-presence')).json()) as {
        humans: Array<{ clientId: string; name: string }>;
      }
    ).humans;
  await expect.poll(async () => (await names()).length).toBe(2);
  const original = await names();
  const alexId = original.find((human) => human.name === 'initial-name')!.clientId;
  const samId = original.find((human) => human.clientId !== alexId)!.clientId;
  const nameButton = alex.getByRole('button', { name: /^Your name:/ });
  const dialog = alex.getByRole('dialog', { name: 'Your name on this canvas' });
  const field = dialog.getByRole('textbox');
  await nameButton.click();
  await expect(alex.locator('form[action="/auth/logout"]')).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(dialog).toContainText('Self-reported, not a verified identity or an access grant.');
  await field.fill('  Alex  ');
  const saved = alex.waitForRequest(
    (req) =>
      req.url().endsWith('/api/canvas/human-presence') && req.method() === 'POST' && req.postDataJSON().name === 'Alex',
  );
  await dialog.getByRole('button', { name: 'Save name' }).click();
  expect((await saved).headers()['x-pmx-workbench']).toBe('1');
  await expect(nameButton).toBeFocused();
  await expect(nameButton).toHaveAttribute('aria-label', 'Your name: Alex');
  expect(new URL(alex.url()).searchParams.has('name')).toBe(false);
  expect(new URL(alex.url()).searchParams.get('transport')).toBe('poll');
  await alex.mouse.move(620, 420);
  await expect(sam.locator(`.human-cursor[data-client-id="${alexId}"]`)).toHaveText('Alex');

  // Cancel, Escape and an empty submission leave the announced name untouched.
  await nameButton.click();
  await field.fill('Do not save');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await nameButton.click();
  await field.fill('Do not save either');
  await field.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Save name' })).toBeFocused();
  await alex.keyboard.press('Tab');
  await expect(field).toBeFocused();
  await alex.keyboard.press('Escape');
  await expect(nameButton).toBeFocused();
  await nameButton.click();
  await field.fill('   ');
  await field.press('Enter');
  await expect(nameButton).toHaveAttribute('aria-label', 'Your name: Alex');

  // A second visitor can use the same name: IDs and remote cursor tags stay separate.
  await sam.getByRole('button', { name: /^Your name:/ }).click();
  await sam.getByRole('textbox', { name: 'Your name on this canvas' }).fill('Alex');
  await sam.getByRole('button', { name: 'Save name' }).click();
  await expect.poll(async () => (await names()).filter((human) => human.name === 'Alex').length).toBe(2);
  expect((await names()).map((human) => human.clientId).sort()).toEqual([alexId, samId].sort());
  await sam.mouse.move(730, 470);
  await expect(alex.locator(`.human-cursor[data-client-id="${samId}"]`)).toHaveText('Alex');
  await expect(alex.locator(`.human-cursor[data-client-id="${alexId}"]`)).toHaveCount(0);

  await alex.reload();
  await expect(nameButton).toHaveAttribute('aria-label', 'Your name: Alex');
  await alex.mouse.move(640, 440);
  await expect(sam.locator(`.human-cursor[data-client-id="${alexId}"]`)).toHaveText('Alex');
  await first.setOffline(true);
  await expect(alex.locator('.connection-dot')).toHaveAttribute('aria-label', 'Canvas status: reconnecting', {
    timeout: 15_000,
  });
  await first.setOffline(false);
  await expect(alex.locator('.connection-dot')).toHaveAttribute('aria-label', 'Canvas status: connected', {
    timeout: 15_000,
  });
  await alex.mouse.move(650, 450);
  await expect(sam.locator(`.human-cursor[data-client-id="${alexId}"]`)).toHaveText('Alex');

  // The 40-character server limit is enforced by the input, not a failed heartbeat.
  await nameButton.click();
  await field.fill('A'.repeat(39));
  await field.press('End');
  await field.pressSequentially('BC');
  await expect(field).toHaveValue(`${'A'.repeat(39)}B`);
  await field.press('Enter');
  await expect
    .poll(async () => (await names()).find((human) => human.clientId === alexId)?.name)
    .toBe(`${'A'.repeat(39)}B`);
  await alex.mouse.move(660, 460);
  await expect(sam.locator(`.human-cursor[data-client-id="${alexId}"]`)).toHaveText(`${'A'.repeat(39)}B`);
  await expect(sam.locator('.canvas-node').filter({ hasText: 'Fictional collaboration fixture.' })).toHaveCount(1);
});

test('an ?agent= tab is not a human: its pointer and drags announce no presence and take no lock', async ({
  browser,
  request,
}) => {
  const node = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Agent view note', content: 'x', x: 200, y: 160, width: 300, height: 160 },
    })
  ).json()) as { id: string };
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  const page = await (await trackedContext(browser)).newPage();
  const presencePosts: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/canvas/human-presence')) presencePosts.push(req.url());
  });
  await page.goto('/workbench?transport=sse&agent=ui-agent');
  const card = page.locator(`[data-node-id="${node.id}"]`);
  await expect(card).toHaveCount(1);
  const region = await page.locator('.canvas-region').boundingBox();
  await page.mouse.move(region!.x + 600, region!.y + 500);
  await page.mouse.move(region!.x + 640, region!.y + 520);
  await dragNodeTitlebar(page, card, 80, 40);
  await expect
    .poll(async () => (await (await request.get(`/api/canvas/node/${node.id}`)).json()).position.x)
    .toBeGreaterThan(200);
  expect(presencePosts).toEqual([]);
  const humans = (await (await request.get('/api/canvas/human-presence')).json()) as { humans: unknown[] };
  expect(humans.humans).toEqual([]);
});

test('human presence: two tabs see each other’s cursors, a grab locks the node for agents and yields an agent intent', async ({
  browser,
  request,
}) => {
  // rail-chrome-v2 phase 8, items 5 and 6.
  const node = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Shared note', content: 'x', x: 200, y: 160, width: 300, height: 160 },
    })
  ).json()) as { id: string };
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });

  const mia = await trackedContext(browser);
  const sam = await trackedContext(browser);
  const miaPage = await mia.newPage();
  const samPage = await sam.newPage();
  await miaPage.goto('/workbench?transport=sse&name=mia');
  await samPage.goto('/workbench?transport=sse&name=sam');
  await expect(miaPage.locator('.canvas-node').filter({ hasText: 'Shared note' })).toHaveCount(1);
  await expect(samPage.locator('.canvas-node').filter({ hasText: 'Shared note' })).toHaveCount(1);

  // mia moves her pointer: sam sees a green cursor tagged "mia" (never his own).
  const region = await miaPage.locator('.canvas-region').boundingBox();
  await miaPage.mouse.move(region!.x + 600, region!.y + 500);
  await miaPage.mouse.move(region!.x + 620, region!.y + 520);
  const miaCursor = samPage.locator('.human-cursor').filter({ hasText: 'mia' });
  await expect(miaCursor).toHaveCount(1);
  await expect(samPage.locator('.human-cursor').filter({ hasText: 'sam' })).toHaveCount(0);
  await expect(miaPage.locator('.human-cursor').filter({ hasText: 'mia' })).toHaveCount(0);

  // mia pans by trackpad wheel WITHOUT moving her pointer: the world moves
  // under it, so the cursor sam watches must track to the new world point —
  // before the viewport-change re-report it froze at the stale one.
  const frozen = await miaCursor.evaluate((el) => (el as HTMLElement).style.transform);
  // Trackpad-shaped delta (fractional) so this PANS. An integer delta ≥ 50 with
  // no deltaX is mouse-wheel-shaped and zooms instead — and a pointer-anchored
  // zoom leaves the world point under her stationary pointer invariant, so there
  // is nothing to re-report and this assertion only passed on rounding noise.
  // Kept modest (PAN_SPEED is 1) so the note's titlebar stays on screen for the
  // grab below; a 240px pan scrolls it off the top.
  // Nudge inside the poll: a single dispatched wheel reaches the pan handler
  // only some of the time, so one shot plus a wait is a coin flip. Small
  // deltas keep the total pan under ~100px so the note's titlebar stays on
  // screen for the grab below.
  // Report the unchanged value while the cursor is momentarily absent (it is
  // re-created as presence frames arrive) instead of letting `evaluate` throw —
  // expect.poll propagates exceptions rather than retrying them, so a single
  // tick that caught the gap failed the whole test.
  await expect
    .poll(
      async () => {
        await miaPage.mouse.wheel(0, 12.5);
        if ((await miaCursor.count()) !== 1) return frozen;
        return miaCursor.evaluate((el) => (el as HTMLElement).style.transform);
      },
      { intervals: [150, 150, 150, 150, 150, 150, 150], timeout: 5_000 },
    )
    .not.toBe(frozen);

  // An agent signals an edit on the note; mia grabs it mid-edit → the agent
  // yields (intent vetoed, Yield in the timeline) and the node wears the pill.
  await request.post('/api/canvas/ax/activity', {
    data: { kind: 'session-start', title: 'Claude', source: 'copilot' },
  });
  // Unique per run: a vetoed intent id stays tombstoned while the server runs,
  // so reusing the literal id makes a retry's signal 409 and the ghost never appear.
  const intentId = `e2e-yield-${Date.now()}`;
  await request.post('/api/canvas/ax/intent', {
    data: { id: intentId, kind: 'edit', nodeId: node.id, label: 'Rewrite the note', ttlMs: 30000 },
  });
  await expect(miaPage.locator(`.intent-ghost, .ghost-intent, [data-intent-id="${intentId}"]`).first()).toBeVisible();
  const bar = await miaPage
    .locator('.canvas-node')
    .filter({ hasText: 'Shared note' })
    .locator('.node-titlebar')
    .boundingBox();
  await miaPage.mouse.move(bar!.x + bar!.width / 2, bar!.y + bar!.height / 2);
  await miaPage.mouse.down();
  await expect(miaCursor).toBeVisible();
  await expect(miaCursor).toHaveClass(/is-grabbing/);
  await miaPage.mouse.move(bar!.x + bar!.width / 2 + 30, bar!.y + bar!.height / 2 + 10, { steps: 4 });
  await expect(miaPage.locator('[data-testid="yield-pill"]')).toHaveText('mia took over — agent yielded');
  await expect.poll(async () => (await miaCursor.boundingBox())?.x ?? -1).toBeCloseTo(bar!.x + bar!.width / 2 + 30, 0);

  // While she holds it, an agent write to that node is refused (409); others pass.
  const blocked = await request.patch(`/api/canvas/node/${node.id}`, { data: { title: 'Agent retitle' } });
  expect(blocked.status()).toBe(409);
  await miaPage.mouse.up();
  await expect
    .poll(async () =>
      (await request.patch(`/api/canvas/node/${node.id}`, { data: { title: 'Agent retitle' } })).status(),
    )
    .toBe(200);
  await expect
    .poll(async () => {
      const body = (await (await request.get('/api/canvas/ax/timeline?limit=20')).json()) as {
        events: Array<{ kind: string; summary: string }>;
        steering: Array<{ message: string }>;
      };
      return (
        body.events.some((event) => event.kind === 'yield' && event.summary.includes('mia grabbed')) &&
        body.steering.some((steer) => steer.message.includes('took over'))
      );
    })
    .toBe(true);
  // The vetoed intent is gone from every tab (the server cleared it).
  await expect(samPage.locator(`[data-intent-id="${intentId}"]`)).toHaveCount(0);

  await request.post('/api/canvas/ax/activity', { data: { kind: 'session-end', title: 'done', source: 'copilot' } });
});

test('an external (sessionless) writer paints a dashed cursor parked on the node it wrote', async ({
  page,
  request,
}) => {
  // No attached session anywhere — a plain HTTP/MCP write books an unattached
  // presence with the touched node as focus, and the presence layer now paints
  // it (amended contract 2026-08-24) so the human sees WHERE the agent works.
  const node = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'External work', content: 'x', x: 420, y: 260, width: 300, height: 160 },
      headers: { 'x-pmx-source': 'e2e-external' },
    })
  ).json()) as { id: string };
  await page.goto('/workbench');
  await expect(page.locator('.canvas-node').filter({ hasText: 'External work' })).toHaveCount(1);
  const cursor = page.locator('.agent-cursor.is-external').filter({ hasText: 'e2e-external' });
  await expect(cursor).toHaveCount(1);
  // Parked at the node's top-right anchor: (420 + 300 - 28, 260 + 16).
  await expect(cursor).toHaveCSS('transform', /matrix/);
  await request.delete(`/api/canvas/node/${node.id}`, { headers: { 'x-pmx-workbench': '1' } });
});

test('edge creation: Connect tool drags an edge from a node body, the target lights up, L labels it, Esc cancels', async ({
  page,
  request,
}) => {
  // rail-chrome-v2 item 15.
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Edge A', content: 'a', x: 120, y: 120, width: 260, height: 140 },
  });
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Edge B', content: 'b', x: 620, y: 140, width: 260, height: 140 },
  });
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');
  await page.getByRole('button', { name: 'Connect (C)' }).click();
  const a = page.locator('.canvas-node').filter({ hasText: 'Edge A' });
  const b = page.locator('.canvas-node').filter({ hasText: 'Edge B' });
  const aBox = await a.boundingBox();
  const bBox = await b.boundingBox();
  await page.mouse.move(aBox!.x + 120, aBox!.y + 90);
  await page.mouse.down();
  await page.mouse.move(aBox!.x + 300, aBox!.y + 100, { steps: 6 });
  await expect(page.locator('[data-testid="edge-hint"]')).toContainText('drag onto a card');
  await page.mouse.move(bBox!.x + 120, bBox!.y + 90, { steps: 6 });
  await expect(page.locator('[data-testid="edge-hint"]')).toContainText('release to connect');
  await expect(b).toHaveClass(/is-edge-target/);
  // Esc cancels — nothing is created.
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(((await (await request.get('/api/canvas/state')).json()) as { edges: unknown[] }).edges).toHaveLength(0);

  // Again, with L: the label ask fills the edge label — through the in-canvas
  // prompt (native window.prompt is a silent no-op in embedded panes).
  await page.mouse.move(aBox!.x + 120, aBox!.y + 90);
  await page.mouse.down();
  await page.mouse.move(bBox!.x + 120, bBox!.y + 90, { steps: 6 });
  await page.keyboard.press('l');
  await expect(page.locator('[data-testid="edge-hint"]')).toContainText('label on');
  await page.mouse.up();
  const labelPrompt = page.locator('[data-testid="text-prompt"]');
  await expect(labelPrompt).toBeVisible();
  await labelPrompt.locator('input').fill('depends');
  await labelPrompt.locator('input').press('Enter');
  await expect
    .poll(async () => {
      const state = (await (await request.get('/api/canvas/state')).json()) as { edges: Array<{ label?: string }> };
      return state.edges.map((edge) => edge.label ?? '').join(',');
    })
    .toBe('depends');

  // A label prompt left open across a board switch must not write an edge to the new board.
  await page.mouse.move(aBox!.x + 120, aBox!.y + 90);
  await page.mouse.down();
  await page.mouse.move(bBox!.x + 120, bBox!.y + 90, { steps: 6 });
  await page.keyboard.press('l');
  await page.mouse.up();
  await expect(labelPrompt).toBeVisible();
  const edgeWrites: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/canvas/edge') edgeWrites.push(req.url());
  });
  const other = (await (
    await request.post('/api/canvas/boards', { data: { name: 'Label prompt elsewhere' } })
  ).json()) as { board: { id: string } };
  await request.post('/api/canvas/boards/open', { data: { id: other.board.id } });
  await expect(page.locator('.canvas-node').filter({ hasText: 'Edge A' })).toHaveCount(0);
  await labelPrompt.locator('input').fill('stale');
  await labelPrompt.locator('input').press('Enter');
  await page.waitForTimeout(500);
  expect(edgeWrites).toEqual([]);
  await page.keyboard.press('v');
});

for (const scale of [1, 0.5, 0.25]) {
  test(`connection handles stay usable at ${scale} zoom and render the HTTP result before polling`, async ({
    page,
    request,
  }, testInfo) => {
    if (scale === 0.25) {
      await request.post('/api/canvas/group', {
        data: { title: 'Free space around grouped ports', x: 60, y: 60, width: 1100, height: 520 },
      });
    }
    for (const [title, x, y] of [
      ['Handle A', 120, 120],
      ['Handle B', 680, 220],
    ] as const) {
      const created = await request.post('/api/canvas/node', {
        data: { type: 'markdown', title, content: 'Connect these notes', x, y, width: 360, height: 220 },
      });
      if (scale === 0.25 && title === 'Handle A') {
        const { id } = (await created.json()) as { id: string };
        expect((await request.patch(`/api/canvas/node/${id}`, { data: { collapsed: true } })).ok()).toBe(true);
      }
    }
    await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale } });
    await page.addInitScript(() => {
      (window as unknown as { __PMX_AMP_ORB: boolean }).__PMX_AMP_ORB = true;
    });
    await page.goto('/workbench');
    const a = page.locator('.canvas-node').filter({ hasText: 'Handle A' });
    const b = page.locator('.canvas-node').filter({ hasText: 'Handle B' });
    await expect(b).toBeVisible();
    if (scale === 0.25) {
      await a.locator('.node-title').click();
      await expect(a).toHaveClass(/selected/);
      const before = (await a.boundingBox())!;
      expect(before.height).toBeLessThan(20);
      const port = (await a.locator('..').locator('.node-port-right').boundingBox())!;
      // Holding Space wins even over a selected port; releasing it restores
      // the same native target for the connection gesture below.
      await page.keyboard.down('Space');
      await page.mouse.move(port.x + port.width - 4, port.y + port.height / 2);
      await page.mouse.down();
      await page.mouse.move(port.x + port.width + 36, port.y + port.height / 2 + 20, { steps: 8 });
      await page.mouse.up();
      await page.keyboard.up('Space');
      expect((await a.boundingBox())!.x - before.x).toBeGreaterThan(30);
      expect((await currentCanvasState(request)).edges).toHaveLength(0);
    }
    // Hold the next poll before dragging. No event can make this assertion pass.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let blocked = false;
    await page.route('**/api/workbench/poll*', async (route) => {
      blocked = true;
      await held;
      await route.continue();
    });
    try {
      await expect.poll(() => blocked).toBe(true);
      await a.hover();
      const port = a.locator('..').locator('.node-port-right');
      await expect(port).toHaveCSS('opacity', '1');
      const portBox = (await port.boundingBox())!;
      expect(portBox.width).toBeCloseTo(32, 0);
      expect(portBox.height).toBeCloseTo(32, 0);
      const source = (await a.boundingBox())!;
      expect(portBox.x).toBeGreaterThanOrEqual(source.x + source.width - 1.1);
      const target = (await b.boundingBox())!;
      // Start outside both the card and visible circle: no clipping of the grab area.
      await page.mouse.move(portBox.x + portBox.width - 4, portBox.y + portBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 });
      await expect(b).toHaveClass(/is-edge-target/);
      await page.dispatchEvent('.canvas-viewport', 'pointercancel');
      await page.mouse.up();
      await expect(page.locator('[data-testid="edge-hint"]')).toHaveCount(0);
      expect((await (await request.get('/api/canvas/state')).json()).edges).toHaveLength(0);

      // Reveal the handles again before grabbing their enlarged hit area.
      await a.hover();
      await page.mouse.move(portBox.x + portBox.width - 4, portBox.y + portBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 });
      const response = page.waitForResponse(
        (res) => res.url().endsWith('/api/canvas/edge') && res.request().method() === 'POST',
      );
      await page.mouse.up();
      const saved = await (await response).json();
      expect(saved.ok).toBe(true);
      await expect(page.locator(`[id="edge-path-${saved.id}"]`)).toBeVisible({ timeout: 750 });
      await a.hover();
      await page.screenshot({ path: testInfo.outputPath('connection-handles.png') });
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await page.reload();
    await expect(page.locator('[id^="edge-path-"]')).toHaveCount(1);
    if (scale === 1) {
      expect(
        (
          await request.patch(`/api/canvas/node/${await b.getAttribute('data-node-id')}`, { data: { x: 540, y: 120 } })
        ).ok(),
      ).toBe(true);
      await expect.poll(async () => (await b.boundingBox())!.y - (await a.boundingBox())!.y).toBe(0);
      const existing = (await currentCanvasState(request)).edges[0];
      expect((await request.patch(`/api/canvas/edge/${existing.id}`, { data: { label: 'supports' } })).ok()).toBe(true);
      const pill = page.locator('.edge-pill');
      await expect(pill).toContainText('supports');
      const created = await request.post('/api/canvas/node', {
        data: { type: 'markdown', title: 'Handle C', content: 'Another destination', x: 680, y: 520 },
      });
      const { id } = (await created.json()) as { id: string };
      const c = page.locator(`.canvas-node[data-node-id="${id}"]`);
      await expect(c).toBeVisible();
      await a.hover();
      const port = (await a.locator('..').locator('.node-port-right').boundingBox())!;
      const point = { x: port.x + 3, y: port.y + port.height / 2 };
      // The line crosses the port, while collision placement keeps its label
      // clear. Neither may take the next native drag.
      const label = (await pill.boundingBox())!;
      expect(
        label.x + label.width <= port.x ||
          label.x >= port.x + port.width ||
          label.y + label.height <= port.y ||
          label.y >= port.y + port.height,
      ).toBe(true);
      await page.mouse.move(point.x, point.y, { steps: 8 });
      expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.node-port'), point)).toBe(
        true,
      );
      const destination = (await c.boundingBox())!;
      await page.mouse.down();
      await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, {
        steps: 10,
      });
      await page.mouse.up();
      await expect(page.locator('[id^="edge-path-"]')).toHaveCount(2);
      await page.locator(`.edge-pill-hit[data-edge-id="${existing.id}"]`).click();
      await expect(page.locator(`[id="edge-path-${existing.id}"]`)).toHaveClass(/edge-selected/);
    }
  });
}

for (const scale of [0.41, 0.25]) {
  test(`visible low-zoom ports do not own header clicks at ${scale}`, async ({ page, request }) => {
    const created = await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Header pointer target',
        content: 'Pin and drag this card.',
        x: 240,
        y: 240,
        width: 340,
        height: 120,
      },
    });
    const { id } = (await created.json()) as { id: string };
    await request.post('/api/canvas/viewport', { data: { x: 200, y: 160, scale } });
    await page.goto('/workbench');
    const card = page.locator(`.canvas-node[data-node-id="${id}"]`);
    const title = card.locator('.node-title');
    await title.hover();
    await expect(card.locator('..').locator('.node-port-top')).toHaveCSS('opacity', '1');
    await expect(card.locator('..').locator('.node-port-top')).toHaveCSS('transition-duration', '0s');
    for (const target of [title, card.locator('.ctx-pin-btn')]) {
      const box = (await target.boundingBox())!;
      const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      expect(
        await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.node-port'), { x, y }),
      ).toBe(false);
    }
    const pin = card.locator('.ctx-pin-btn');
    const box = (await pin.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
    await page.mouse.down();
    await page.waitForTimeout(100);
    await page.mouse.up();
    await expect(pin).toHaveClass(/ctx-pin-active/);
    const before = (await title.boundingBox())!;
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 35, before.y + before.height / 2 + 25, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await title.boundingBox())!.x - before.x).toBeGreaterThan(30);
    expect((await currentCanvasState(request)).edges).toHaveLength(0);
    await page.reload();
    await expect(card.locator('.ctx-pin-btn')).toHaveClass(/ctx-pin-active/);
  });
}

test('a hovered neighboring port cannot intercept Close at the detail threshold', async ({ page, request }) => {
  const create = async (title: string, x: number, y: number, width: number, height: number) => {
    const response = await request.post('/api/canvas/node', {
      data: { type: 'markdown', title, content: '', x, y, width, height, data: { strictSize: true } },
    });
    return ((await response.json()) as { id: string }).id;
  };
  const targetId = await create('Neighbor Close target', 480, 484, 360, 120);
  const sourceId = await create('Short section label', 200, 300, 1240, 144);
  await request.post('/api/canvas/viewport', { data: { x: 200, y: 160, scale: 0.25 } });
  await page.goto('/workbench');
  const source = page.locator(`.canvas-node[data-node-id="${sourceId}"]`);
  const target = page.locator(`.canvas-node[data-node-id="${targetId}"]`);
  // Focus, select and raise the source above its neighbor before approaching
  // through its bottom port. Neither z-order nor hover may steal Close.
  await source.focus();
  await source.locator('.node-title').click();
  await expect(source).toHaveClass(/selected/);
  const close = target.locator('button[aria-label="Remove card"]');
  const box = (await close.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const sourceBox = (await source.boundingBox())!;
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.move(point.x, point.y, { steps: 15 });
  const ownsClose = () =>
    page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'), point);
  expect(await ownsClose()).toBe('Remove card');
  await page.waitForTimeout(700);
  expect(await ownsClose()).toBe('Remove card');
  await page.mouse.down();
  await page.mouse.up();
  await expect(target).toHaveCount(0);
  expect((await currentCanvasState(request)).edges).toHaveLength(0);
});

test('groups v2: membership only on release with the pill, esc keeps it out, collapse to a chip, header actions, G / Shift+G', async ({
  page,
  request,
}) => {
  // rail-chrome-v2 phase 7, item 20.
  const group = (await (
    await request.post('/api/canvas/group', {
      data: { title: 'State layer', x: 100, y: 100, width: 600, height: 360 },
    })
  ).json()) as { id: string };
  const loose = (await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Loose note',
        content: '- a deliberately long bullet line that wraps inside this narrow card\n- second',
        x: 900,
        y: 120,
        width: 240,
        height: 120,
      },
    })
  ).json()) as { id: string };
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');

  const frame = page.locator('.canvas-node.group-node').filter({ hasText: 'State layer' });
  await expect(frame.locator('.group-name')).toHaveText('State layer');
  await expect(frame.locator('.group-count')).toHaveText('0 cards');
  const looseNode = page.locator('.canvas-node').filter({ hasText: 'Loose note' });

  // Drag the loose node over the frame and press Esc: the pill disappears and
  // membership is NOT changed on release.
  const grab = async () => {
    const bar = await looseNode.locator('.node-titlebar').boundingBox();
    await page.mouse.move(bar!.x + bar!.width / 2, bar!.y + bar!.height / 2);
    await page.mouse.down();
  };
  await grab();
  await page.mouse.move(400, 320, { steps: 10 });
  await expect(page.locator('[data-testid="drop-pill"]')).toHaveText(/release to add to State layer/);
  await expect(frame).toHaveClass(/is-drop-target/);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="drop-pill"]')).toHaveCount(0);
  await page.mouse.move(420, 330, { steps: 3 });
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        ((await (await request.get(`/api/canvas/node/${group.id}`)).json()) as { data: { children: string[] } }).data
          .children,
    )
    .toEqual([]);

  // Drag again without Esc: release while the pill shows → it joins.
  await grab();
  await page.mouse.move(380, 300, { steps: 10 });
  await expect(page.locator('[data-testid="drop-pill"]')).toBeVisible();
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        ((await (await request.get(`/api/canvas/node/${group.id}`)).json()) as { data: { children: string[] } }).data
          .children,
    )
    .toEqual([loose.id]);
  await expect(frame.locator('.group-count')).toHaveText('1 card');

  // Drag it fully out: the inverse pill, and it leaves on release.
  await grab();
  await page.mouse.move(1100, 700, { steps: 12 });
  await expect(page.locator('[data-testid="drop-pill"]')).toHaveText(/release to remove from State layer/);
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        ((await (await request.get(`/api/canvas/node/${group.id}`)).json()) as { data: { children: string[] } }).data
          .children,
    )
    .toEqual([]);

  // G groups a selection; the frame header collapses to a chip that hides the children.
  const second = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'status', title: 'Second note', content: 's', x: 1300, y: 700, width: 260, height: 140 },
    })
  ).json()) as { id: string };
  await looseNode.click({ position: { x: 80, y: 80 }, modifiers: ['Shift'] });
  await page
    .locator('.canvas-node')
    .filter({ hasText: 'Second note' })
    .click({ position: { x: 80, y: 80 }, modifiers: ['Shift'] });
  await page.keyboard.press('g');
  const made = page
    .locator('.canvas-node.group-node')
    .filter({ has: page.locator('.group-name', { hasText: /^Group$/ }) })
    .first();
  await expect(made.locator('.group-count')).toHaveText('2 cards');
  expect(second.id).toBeTruthy();

  await fitCanvas(page);
  await made.getByRole('button', { name: 'Collapse group' }).click();
  const chip = page.locator('[data-testid="group-chip"]');
  await expect(chip).toBeVisible();
  await expect(chip.locator('.group-chip-count')).toHaveText('2 cards');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Loose note' })).toBeHidden();
  await expect(page.locator('.canvas-node').filter({ hasText: 'Second note' })).toBeHidden();
  await chip.getByRole('button', { name: /Expand group/ }).click();
  await expect(page.locator('.canvas-node').filter({ hasText: 'Loose note' })).toHaveCount(1);

  // The frame's ⋯ menu must paint ABOVE its member cards (the frame itself
  // stacks below them by design) — and node-body lists hang-indent their wraps.
  await made.getByRole('button', { name: 'Group menu' }).click();
  const onTop = await page.evaluate(() => {
    const menu = document.querySelector('.group-menu');
    if (!menu) return 'no menu';
    const rect = menu.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + 30, rect.top + rect.height / 2);
    return hit?.closest('.group-menu') ? 'menu' : (hit?.className ?? 'nothing');
  });
  expect(onTop).toBe('menu');
  await made.getByRole('button', { name: 'Group menu' }).click();
  expect(
    await page.evaluate(() => {
      const list = document.querySelector('.canvas-node .node-body ul');
      return list ? getComputedStyle(list).listStylePosition : 'no list';
    }),
  ).toBe('outside');

  // The ⋯ menu pins all children; Shift+G dissolves the selection's group —
  // the frame goes, the children stay, and one Ctrl+Z brings the frame back.
  await made.getByRole('button', { name: 'Group menu' }).click();
  await made.getByRole('menuitem', { name: 'Pin all to context' }).click();
  await expect(page.getByTestId('context-chip')).toContainText('2 cards');
  await page
    .locator('.canvas-node')
    .filter({ hasText: 'Loose note' })
    .click({ position: { x: 80, y: 80 }, modifiers: ['Shift'] });
  await page.keyboard.press('Shift+G');
  await expect(made).toHaveCount(0);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Loose note' })).toHaveCount(1);
  await expect(page.locator('.canvas-node').filter({ hasText: 'Second note' })).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(made.locator('.group-count')).toHaveText('2 cards');

  // Delete removes the selection from the keyboard; Backspace does the same for the focused node.
  await page
    .locator('.canvas-node')
    .filter({ hasText: 'Second note' })
    .click({ position: { x: 80, y: 80 }, modifiers: ['Shift'] });
  await page.keyboard.press('Delete');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Second note' })).toHaveCount(0);
  await page
    .locator('.canvas-node')
    .filter({ hasText: 'Loose note' })
    .click({ position: { x: 80, y: 80 } });
  await page.keyboard.press('Backspace');
  await expect(page.locator('.canvas-node').filter({ hasText: 'Loose note' })).toHaveCount(0);
});

test('ungroup is the same action for the human and the agent: dissolve, children released, one undo step each', async ({
  page,
  request,
}) => {
  // Two identical collapsed groups; the human dissolves one from the ⋯ menu,
  // the agent dissolves the other over HTTP as claude-code.
  const build = async (tag: string, x: number) => {
    const note = async (title: string, nx: number, ny: number) =>
      (
        await (
          await request.post('/api/canvas/node', {
            data: { type: 'markdown', title, content: title, x: nx, y: ny, width: 240, height: 120 },
          })
        ).json()
      ).id as string;
    const a = await note(`${tag} A`, x, 100);
    const b = await note(`${tag} B`, x + 300, 100);
    const group = (
      await (await request.post('/api/canvas/group', { data: { title: `${tag} group`, childIds: [a, b] } })).json()
    ).id as string;
    await request.patch(`/api/canvas/node/${group}`, { data: { collapsed: true } });
    return { a, b, group };
  };
  const human = await build('H', 100);
  const agent = await build('G', 1000);
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 0.8 } });
  await page.goto('/workbench');
  const chips = page.locator('[data-testid="group-chip"]');
  await expect(chips).toHaveCount(2);
  await expect(page.locator('.canvas-node').filter({ hasText: 'H A' })).toHaveCount(0);

  await fitCanvas(page);
  // Human: expand the chip, ⋯ → Ungroup.
  await chips
    .filter({ hasText: 'H group' })
    .getByRole('button', { name: /Expand group/ })
    .click();
  const frame = page.locator('.canvas-node.group-node').filter({ hasText: 'H group' });
  await frame.getByRole('button', { name: 'Group menu' }).click();
  await frame.getByRole('menuitem', { name: 'Ungroup' }).click();
  // Agent: the same op, no browser involved.
  const response = await request.post('/api/canvas/group/ungroup', {
    data: { groupId: agent.group },
    headers: { 'x-pmx-source': 'claude-code' },
  });
  expect((await response.json()).title).toBe('G group');

  // Both frames gone, all four children visible and free.
  await expect(page.locator('.canvas-node.group-node')).toHaveCount(0);
  await expect(chips).toHaveCount(0);
  for (const title of ['H A', 'H B', 'G A', 'G B']) {
    await expect(page.locator('.canvas-node').filter({ hasText: title })).toBeVisible();
  }
  const state = (await (await request.get('/api/canvas/state')).json()) as {
    nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>;
  };
  expect(state.nodes.filter((node) => node.type === 'group')).toHaveLength(0);
  expect(state.nodes.map((node) => node.data.parentGroup ?? null)).toEqual([null, null, null, null]);
  const history = (await (await request.get('/api/canvas/history')).json()) as {
    entries: Array<{ description: string; actor?: string }>;
  };
  // The history ring buffer outlives the board clear between tests — look at OUR two frames only.
  const dissolves = history.entries.filter((entry) => /^Dissolved group "[HG] group"/.test(entry.description));
  expect(dissolves.map((entry) => [entry.description, entry.actor]).sort()).toEqual([
    ['Dissolved group "G group" — 2 nodes released', 'agent'],
    ['Dissolved group "H group" — 2 nodes released', 'human'],
  ]);

  // One shared stack: undo the agent's dissolve, the human's dissolve, then the
  // human's chip expand. Both collapsed chips hide their children again — which
  // only happens if the undo re-parented the children to the restored frames.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(chips).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(
    page.locator('.canvas-node.group-node').filter({ hasText: 'H group' }).locator('.group-count'),
  ).toHaveText('2 cards');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(chips).toHaveCount(2);
  await expect(page.locator('.canvas-node').filter({ hasText: 'G A' })).toBeHidden();
  await expect(page.locator('.canvas-node').filter({ hasText: 'H A' })).toBeHidden();
  const restored = (await (await request.get('/api/canvas/state')).json()) as {
    nodes: Array<{ id: string; data: Record<string, unknown> }>;
  };
  expect(restored.nodes.find((node) => node.id === human.a)?.data.parentGroup).toBe(human.group);
  expect(restored.nodes.find((node) => node.id === agent.b)?.data.parentGroup).toBe(agent.group);
});

test('minimap v2: appears with the first card and disappears with the last', async ({ page, request }) => {
  await page.goto('/workbench');
  await expect(page.locator('.empty-state')).toBeVisible();
  const minimap = page.getByTestId('minimap');
  await expect(minimap).toBeHidden();

  await page.getByRole('button', { name: /^Start a note/ }).click();
  await expect(page.getByRole('textbox', { name: 'Note body' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(minimap.locator('.minimap-node')).toHaveCount(1);
  await page.locator('.canvas-node .node-titlebar').click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.empty-state')).toBeVisible();
  await expect(minimap).toBeHidden();

  // An agent can point somewhere before creating a card, even far outside the camera.
  const source = 'minimap-check';
  await request.post('/api/canvas/ax/presence', { data: { source, cursor: { x: -5000, y: 120 } } });
  const dot = minimap.locator('.minimap-presence');
  await expect(dot).toBeVisible();
  const mapBox = (await minimap.boundingBox())!;
  for (const mark of [dot, minimap.locator('.minimap-frame')]) {
    const box = (await mark.boundingBox())!;
    expect(box.x).toBeGreaterThan(mapBox.x);
    expect(box.y).toBeGreaterThan(mapBox.y);
    expect(box.x + box.width).toBeLessThan(mapBox.x + mapBox.width);
    expect(box.y + box.height).toBeLessThan(mapBox.y + mapBox.height);
  }
  await request.post('/api/canvas/ax/presence', { data: { source, cursor: null } });
  await expect(minimap).toBeHidden();
});

test('minimap v2: true-scale rects from the store, selection mirrored, click jumps, hover magnifies', async ({
  page,
  request,
}) => {
  // rail-chrome-v2 phase 7, item 19.
  const a = (await (
    await request.post('/api/canvas/node', {
      data: { type: 'markdown', title: 'Map A', content: 'a', x: 100, y: 100, width: 300, height: 200 },
    })
  ).json()) as { id: string };
  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Map B', content: 'b', x: 2400, y: 1600, width: 300, height: 200 },
  });
  await request.post('/api/canvas/node', {
    data: { type: 'group', title: 'Map group', x: 900, y: 900, width: 600, height: 400, children: [] },
  });
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 } });
  await page.goto('/workbench');

  const minimap = page.locator('[data-testid="minimap"]');
  await expect(minimap).toBeVisible();
  await expect(minimap.locator('.minimap-node')).toHaveCount(3);
  await expect(minimap.locator('.minimap-node.is-group')).toHaveCount(1);
  await expect(minimap.locator('.minimap-zoom')).toHaveText('100%');
  const rest = await minimap.boundingBox();
  expect(Math.round(rest!.width)).toBe(168);
  expect(Math.round(rest!.height)).toBe(112);

  // The map is true-scale: A (300×200 at 100,100) and B (same size) render the same size.
  const rects = await minimap
    .locator('.minimap-node:not(.is-group)')
    .evaluateAll((els) =>
      els.map((el) => ({ w: (el as HTMLElement).offsetWidth, h: (el as HTMLElement).offsetHeight })),
    );
  expect(Math.abs(rects[0]!.w - rects[1]!.w)).toBeLessThanOrEqual(1);
  expect(Math.abs(rects[0]!.h - rects[1]!.h)).toBeLessThanOrEqual(1);

  // Selection outlines mirror onto the map.
  await page
    .locator('.canvas-node')
    .filter({ hasText: 'Map A' })
    .click({ position: { x: 150, y: 120 }, modifiers: ['Shift'] });
  await expect(minimap.locator('.minimap-node.is-selected')).toHaveCount(1);
  expect(a.id).toBeTruthy();

  // Clicking the far corner jumps the viewport toward B.
  const before = await page.locator('.canvas-node').filter({ hasText: 'Map B' }).boundingBox();
  await minimap.hover();
  await expect.poll(async () => Math.round((await minimap.boundingBox())!.width)).toBeGreaterThan(260);
  const box = await minimap.boundingBox();
  await page.mouse.click(box!.x + box!.width - 8, box!.y + box!.height - 8);
  await expect
    .poll(async () => {
      const after = await page.locator('.canvas-node').filter({ hasText: 'Map B' }).boundingBox();
      return after && before ? after.x < before.x : false;
    })
    .toBe(true);
});

test('external steering: indicator + activity feed + writers sheet for session-less writers, gone once a session attaches', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { agentSessions: true });
  // rail-chrome-v2 phase 6. Two external writers (an identified MCP agent and
  // a plain HTTP caller) write with no session attached. Unattached writers
  // from earlier tests may still be live (in-memory, 90 s TTL), so the
  // assertions below are about OUR writers, not exact totals.
  await page.goto('/workbench');

  await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'sse-bridge', content: 'notes', x: 120, y: 120, width: 280, height: 140 },
    headers: { 'x-pmx-source': 'claude-code' },
  });
  await request.post('/api/canvas/node', {
    data: { type: 'status', title: 'Store health', content: 'ok', x: 480, y: 120, width: 260, height: 140 },
  });

  const indicator = page.locator('[data-testid="external-indicator"]');
  await expect(indicator).toBeVisible();
  await expect(indicator.locator('.external-indicator-label')).toHaveText(/^\d+ writers$/);
  await expect(indicator.locator('.external-indicator-ops')).toHaveText(/^\d+ ops$/);
  // Still the quiet board: no session chrome.
  await expect(page.locator('.app-shell')).toHaveAttribute('data-session-active', 'false');
  await expect(page.locator('.session-panel')).toHaveCount(0);

  await indicator.click();
  const feed = page.locator('[data-testid="activity-feed"]');
  await expect(feed).toBeVisible();
  await expect(feed.locator('.activity-feed-title')).toHaveText(/^External activity — \d+ writers$/);
  const rows = feed.locator('[data-testid="activity-row"] .activity-text');
  await expect(rows.nth(0)).toHaveText('Created status “Store health”');
  await expect(rows.nth(1)).toHaveText('Created markdown “sse-bridge”');
  await expect(feed.locator('[data-testid="activity-row"] .activity-writer').nth(0)).toHaveText('api');
  await expect(feed.locator('[data-testid="activity-row"] .activity-writer').nth(1)).toHaveText('claude-code');

  // Per-writer filter: only claude-code rows remain (earlier tests' claude-code
  // writes may still be in the feed), ours on top.
  await feed.locator('.activity-filter', { hasText: 'claude-code' }).click();
  await expect(rows.first()).toHaveText('Created markdown “sse-bridge”');
  await expect
    .poll(async () => new Set(await feed.locator('[data-testid="activity-row"] .activity-writer').allInnerTexts()))
    .toEqual(new Set(['claude-code']));

  // The feed is live: a new write lands at the top without a reload.
  await feed.locator('.activity-filter', { hasText: 'All' }).click();
  await request.patch(`/api/canvas/node/${(await (await request.get('/api/canvas/state')).json()).nodes[0].id}`, {
    data: { title: 'sse-bridge (v2)' },
    headers: { 'x-pmx-source': 'claude-code' },
  });
  await expect(rows.first()).toHaveText('Updated “sse-bridge (v2)”');

  // Writers sheet: visibility only.
  await feed.getByRole('button', { name: 'Writers' }).click();
  const sheet = page.locator('[data-testid="writers-sheet"]');
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('.writers-row', { hasText: 'claude-code' }).locator('.writers-meta')).toHaveText(
    /^wrote (now|\d+s) ago$/,
  );
  await expect(sheet.locator('.writers-name').filter({ hasText: /^api$/ })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(feed).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(feed).toHaveCount(0);

  // Upgrading to a session retires the indicator: the chip takes over.
  await indicator.click();
  await feed.getByRole('button', { name: 'Start session', exact: true }).click();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-session-active', 'true');
  await expect(page.locator('[data-testid="external-indicator"]')).toHaveCount(0);
  await expect(feed).toHaveCount(0);
  await expect(page.locator('.agent-chip')).toBeVisible();
});

test('rail popovers anchor beside their trigger on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/workbench');
  const button = page.getByRole('button', { name: 'Settings', exact: true });
  await button.click();
  const menu = page.locator('.toolbar-menu');
  await expect(menu).toBeVisible();
  const buttonBox = await button.boundingBox();
  const menuBox = await menu.boundingBox();
  if (!buttonBox || !menuBox) throw new Error('missing bounding boxes');
  expect(Math.abs(menuBox.x - (buttonBox.x + buttonBox.width + 8))).toBeLessThan(24);
});

test('an Amp orb page boots straight on the polling transport (no SSE attempt)', async ({ page }) => {
  // The server stamps window.__PMX_AMP_ORB into orb-served pages; simulate it
  // before any bundle code runs. The portal proxy buffers SSE, so orb pages
  // must never wait out the SSE watchdog before polling.
  await page.addInitScript(() => {
    (window as unknown as { __PMX_AMP_ORB?: boolean }).__PMX_AMP_ORB = true;
  });
  let sseRequested = false;
  page.on('request', (req) => {
    if (req.url().includes('/api/workbench/events')) sseRequested = true;
  });
  const firstPoll = page.waitForRequest('**/api/workbench/poll*');
  await page.goto('/workbench');
  await firstPoll;
  await expect(page.locator('#canvasBootstrap')).toHaveClass(/ready/);
  expect(sseRequested).toBe(false);
});

test('trace cards keep their authored height and separation across reloads', async ({ page, request }) => {
  const ids: string[] = [];
  for (const [index, name] of ['pack', 'seed', 'verify'].entries()) {
    const response = await request.post('/api/canvas/node', {
      headers: { 'x-pmx-workbench': '1' },
      data: {
        type: 'trace',
        title: `Trace: ${name}`,
        x: 80,
        y: 80 + index * 140,
        width: 340,
        height: 110,
        data: { toolName: name, resultSummary: 'A completed operation', status: index === 2 ? 'running' : 'success' },
      },
    });
    expect(response.ok()).toBe(true);
    ids.push((await response.json()).id);
  }
  await request.post('/api/canvas/viewport', { data: { x: 0, y: 0, scale: 1 }, headers: { 'x-pmx-workbench': '1' } });
  for (let visit = 0; visit < 3; visit++) {
    await page.goto('/workbench');
    await expect(page.locator('.trace-node')).toHaveCount(3);
    // Observe after the one-shot ResizeObserver, its layout write and server reconciliation.
    // Polling for the initial height would pass before the erroneous growth.
    await page.waitForTimeout(1000);
    let previousBottom = 0;
    for (const id of ids) {
      const card = page.locator(`[data-node-id="${id}"]`);
      const box = (await card.boundingBox())!;
      expect(box.height).toBe(110);
      expect(box.y).toBeGreaterThan(previousBottom);
      previousBottom = box.y + box.height;
      const saved = await (await request.get(`/api/canvas/node/${id}`)).json();
      expect(saved.size.height).toBe(110);
    }
  }
});

test('the size floor survives the browser: a clamped node is not shrunk by auto-fit', async ({ page, request }) => {
  // Finding AA (0.4.6 report): the server clamped a 200x100 markdown create up
  // to 360x180, then the connected workbench's DOM auto-fit persisted 360x132.
  //
  // Scope note: the discriminating guard for that defect is the unit test in
  // client-auto-fit.test.ts (it fails without the floor, reproducing 132
  // exactly). The shrink needs a first-paint race — `.node-body` normally
  // stretches to the node height, so `scrollHeight` cannot fall below it unless
  // the ResizeObserver fires before the height style lands — which does not
  // reproduce deterministically here. THIS test covers the end-to-end half the
  // report asked for: the size the server still holds after a real browser has
  // rendered the node and auto-fit has settled.
  await page.goto('/workbench');
  await expect(page.locator('.canvas-viewport')).toBeVisible();

  const created = await request.post('/api/canvas/node', {
    data: { type: 'markdown', title: 'Floor probe', content: 'tiny', x: 220, y: 2600, width: 200, height: 100 },
  });
  const { id } = (await created.json()) as { id: string };

  // The creation clamp itself.
  const afterCreate = (await (await request.get(`/api/canvas/node/${id}`)).json()) as {
    size: { width: number; height: number };
  };
  expect(afterCreate.size).toEqual({ width: 360, height: 180 });

  await expect(page.locator('.canvas-node').filter({ hasText: 'Floor probe' })).toBeVisible();

  // Auto-fit runs on a ResizeObserver and persists through a debounced write.
  // Deliberately WAIT for that to settle and then assert once: polling until
  // the height is >= 180 would pass on the first sample (the node starts at
  // 180) and never observe the shrink this test exists to catch.
  await page.waitForTimeout(2500);
  const settled = (await (await request.get(`/api/canvas/node/${id}`)).json()) as {
    size: { width: number; height: number };
  };
  expect(settled.size.height).toBeGreaterThanOrEqual(180);

  // And validate must not report it as undersized.
  const validation = (await (await request.get('/api/canvas/validate')).json()) as {
    sizeWarnings: Array<{ id: string }>;
  };
  expect(validation.sizeWarnings.some((w) => w.id === id)).toBe(false);

  await request.delete(`/api/canvas/node/${id}`);
});

test('human lifecycle review preserves evidence clocks, refuses stale drafts, retires and restores', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
  const { id } = (await (
    await request.post('/api/canvas/node', {
      data: {
        type: 'markdown',
        title: 'Lifecycle review probe',
        content: 'Capacity is 99%.',
        x: 220,
        y: 160,
        width: 420,
        height: 220,
      },
    })
  ).json()) as { id: string };
  await page.goto('/workbench');
  const card = page.locator(`[data-node-id="${id}"]`);
  await card.hover();
  await card.getByRole('button', { name: 'More actions' }).click();
  await page.locator('.context-menu').getByRole('menuitem', { name: 'Review', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Review card', exact: true });
  await dialog.getByText('Settings and history', { exact: true }).click();
  await expect(dialog.getByText('No evidence-backed validation')).toBeVisible();
  await dialog.getByLabel('Set a card lifecycle override').check();
  await dialog.getByLabel('Cadence in days').fill('');
  await dialog.getByLabel('How to check').fill('Compare with the source dashboard.');
  await dialog.getByRole('button', { name: 'Save lifecycle', exact: true }).click();
  expect((await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()).lifecycle).toBeNull();
  await dialog.getByLabel('Cadence in days').fill('7');
  const saveLifecycle = dialog.getByRole('button', { name: 'Save lifecycle', exact: true });
  await saveLifecycle.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()).lifecycle?.cadenceDays)
    .toBe(7);
  await expect(saveLifecycle).toBeFocused();
  await expect(dialog.locator('.lifecycle-advanced')).toHaveJSProperty('open', true);
  expect((await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()).qualification.due).toBe(false);
  await expect(card.locator('.node-lifecycle-warning')).toHaveCount(0);
  await page.keyboard.press('Backspace');
  await expect(card).toBeVisible();
  expect((await request.get(`/api/canvas/node/${id}`)).ok()).toBe(true);
  await dialog.getByRole('button', { name: 'Review frequency', exact: true }).click();
  await dialog.getByRole('menuitemradio', { name: 'Fast · at use', exact: true }).click();
  await dialog.getByLabel('How to check').fill('Compare with the source dashboard.');
  await dialog.getByRole('button', { name: 'Save lifecycle', exact: true }).click();
  const fresh = await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json();
  expect(fresh.qualification.due).toBe(false);
  expect(fresh.lastValidation).toBeNull();
  expect(fresh.records).toHaveLength(0);
  await expect(card.locator('.node-lifecycle-warning')).toHaveCount(0);
  // A later reader session, not creation or a missing review record, makes Fast due.
  expect(
    (
      await request.post('/api/canvas/ax/presence', {
        data: { source: 'lifecycle-later-reader', attached: true },
      })
    ).ok(),
  ).toBe(true);
  await dialog.getByRole('button', { name: 'Reload lifecycle and source revisions' }).click();
  await expect(dialog.locator('.lifecycle-advanced .lifecycle-warning').first()).toContainText('Fast: check at use');
  await dialog.getByRole('button', { name: 'Close review' }).click();
  const dueFooter = card.getByRole('button', { name: /review due/ });
  await expect(dueFooter).toBeInViewport({ ratio: 1 });
  await dueFooter.click();
  await dialog.getByText('Settings and history', { exact: true }).click();
  await dialog.getByLabel('What did you check?').fill('Observed 99% in the dashboard.');
  await dialog.getByLabel('I applied this outcome').check();
  // A human keeps typing while another writer changes the content. The old draft must not validate it.
  await request.patch(`/api/canvas/node/${id}`, { data: { content: 'Capacity is 95%.' } });
  await expect(dialog.getByRole('alert')).toContainText('Content changed while');
  await expect(dialog.getByRole('button', { name: 'Record review', exact: true })).toBeDisabled();
  expect((await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()).records).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Reload lifecycle and source revisions' }).click();
  await expect(dialog.getByLabel('What did you check?')).toHaveValue('');
  await expect(dialog.getByLabel('I applied this outcome')).not.toBeChecked();
  await dialog.getByLabel('What did you check?').fill('Checked the new value: 95%.');
  await dialog.getByLabel('I applied this outcome').check();
  await dialog.getByRole('button', { name: 'Record review', exact: true }).click();
  await expect(dialog.locator('.lifecycle-history')).toContainText('Checked the new value: 95%.');
  const validated = (await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()) as {
    lastValidation: { when: string };
    qualification: { due: boolean };
  };
  expect(validated.qualification.due).toBe(false);
  await dialog.getByRole('combobox', { name: 'Outcome', exact: true }).selectOption('retire');
  await dialog.getByLabel('What did you check?').fill('No longer active.');
  await dialog.getByLabel('I applied this outcome').check();
  await dialog.getByRole('button', { name: 'Record review', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Undo retirement' })).toBeVisible();
  await expect(card).toHaveClass(/lifecycle-retired/);
  await dialog.getByRole('button', { name: 'Close review' }).click();
  await page.locator('.action-toast').getByRole('button', { name: 'Undo retirement' }).click();
  await expect(card).not.toHaveClass(/lifecycle-retired/);
  const restored = (await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()) as typeof validated;
  expect(restored.lastValidation.when).toBe(validated.lastValidation.when);
  await page.reload();
  await expect(card.locator('.node-lifecycle-warning')).toHaveCount(0);
  await card.getByRole('button', { name: 'Expand (focus mode)' }).click();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await dialog.getByText('Settings and history', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Reload lifecycle and source revisions' }).click();
  await dialog.getByRole('button', { name: 'Close review' }).click();
  await expect(dialog).toHaveCount(0);
  await request.post('/api/canvas/ax/presence', { data: { source: 'lifecycle-later-reader', attached: false } });
});

test('human adopts and edits category defaults without a preset overwriting their changes', async ({
  page,
  request,
}) => {
  await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
  await page.goto('/workbench');
  await page.getByRole('button', { name: 'PMX Canvas — Home' }).click();
  await page.getByRole('button', { name: 'Categories', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Categories', exact: true });
  await expect(dialog.getByRole('button', { name: /^Solo research/ })).not.toBeVisible();
  await dialog.getByText('Add from template', { exact: true }).click();
  await dialog.getByRole('button', { name: /^Solo research/ }).click();
  await expect(dialog.getByRole('status')).toContainText('Starter data added');
  await dialog.locator('.category-choice').filter({ hasText: 'Finding' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Reviewed finding');
  await dialog.getByRole('tab', { name: 'Review policy' }).click();
  await dialog.getByLabel('How to check').fill('Compare both supporting and conflicting source evidence.');
  await dialog.getByRole('button', { name: 'Save category', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Category saved');
  await dialog.getByRole('button', { name: /^Solo research/ }).click();
  await expect(dialog.getByRole('status')).toContainText('Starter data added');
  await expect(dialog.locator('.category-choice').filter({ hasText: 'Reviewed finding' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Categories', exact: true }).first().click();
  await expect(dialog.locator('.category-choice').filter({ hasText: 'Reviewed finding' })).toBeVisible();
  const catalog = await (await request.get('/api/canvas/knowledge')).json();
  expect(catalog.categories.find((item: { id: string }) => item.id === 'finding').revalidationMethod).toBe(
    'Compare both supporting and conflicting source evidence.',
  );
  expect(catalog.resolvedFolders['Projects/Findings'].category.name).toBe('Reviewed finding');
  await dialog.locator('.category-choice').filter({ hasText: 'Reviewed finding' }).click();
  await dialog.getByRole('tab', { name: 'Usage' }).click();
  await expect(dialog.getByText(/Cannot delete: assigned to Projects\/Findings/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Delete category' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add category', exact: true }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Disposable category');
  await dialog.getByRole('tab', { name: 'Usage' }).click();
  await dialog.getByRole('button', { name: 'Save category', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: 'Review policy' })).toHaveAttribute('aria-selected', 'true');
  await dialog.getByLabel('How to check').fill('Check the source.');
  await dialog.getByRole('button', { name: 'Save category', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Category saved');
  await dialog.getByRole('tab', { name: 'Usage' }).click();
  await dialog.getByRole('button', { name: 'Delete category' }).click();
  await dialog.getByRole('button', { name: 'Cancel deletion' }).click();
  await expect(dialog.locator('.category-choice').filter({ hasText: 'Disposable category' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete category' }).click();
  await dialog.getByRole('button', { name: 'Confirm deletion' }).click();
  await expect(dialog.getByRole('status')).toContainText('Category deleted');
  await expect(dialog.locator('.category-choice').filter({ hasText: 'Disposable category' })).toHaveCount(0);
  expect(
    (await (await request.get('/api/canvas/knowledge')).json()).categories.some(
      (item: { name: string }) => item.name === 'Disposable category',
    ),
  ).toBe(false);
});

test('a delayed review does not dismiss a reopened review or discard its new note', async ({ page, request }) => {
  await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
  const { id } = await (
    await request.post('/api/canvas/node', {
      headers: { 'x-pmx-workbench': '1' },
      data: { type: 'markdown', title: 'Review race', content: 'A source-backed value.', x: 200, y: 160 },
    })
  ).json();
  await page.goto('/workbench');
  const card = page.locator(`[data-node-id="${id}"]`);
  const open = async () => {
    await card.hover();
    await card.getByRole('button', { name: 'More actions' }).click();
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Review', exact: true }).click();
  };
  await open();
  const dialog = page.getByRole('dialog', { name: 'Review card' });
  await dialog.getByLabel('What did you check?').fill('First source observation.');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let captured = false;
  await page.route(`**/api/canvas/node/${id}/review`, async (route) => {
    const response = await route.fetch();
    captured = true;
    await gate;
    await route.fulfill({ response });
  });
  try {
    await dialog.getByRole('button', { name: 'Checked, still correct' }).click();
    await expect.poll(() => captured).toBe(true);
    await dialog.getByRole('button', { name: 'Close review' }).click();
    await open();
    await dialog.getByLabel('What did you check?').fill('Keep this second observation.');
    const completed = page.waitForResponse((response) => response.url().endsWith(`/node/${id}/review`));
    release();
    expect((await completed).ok()).toBe(true);
    // Observe the post-response window, not just the first sample before the old continuation runs.
    const frames = await page.evaluate(async () => {
      const notes: Array<string | null> = [];
      for (let frame = 0; frame < 20; frame++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        notes.push(document.querySelector<HTMLTextAreaElement>('.lifecycle-quick-review textarea')?.value ?? null);
      }
      return notes;
    });
    expect(frames).toEqual(Array(20).fill('Keep this second observation.'));
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('What did you check?')).toHaveValue('Keep this second observation.');
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test.describe('workspace beta settings', () => {
  const tools = (page: Page) => page.getByRole('checkbox', { name: /Show session tools/ });
  const lifecycle = 'Knowledge lifecycle (Beta)';
  const toggle = (page: Page, name: string) => page.getByRole('menuitemcheckbox', { name, exact: true });
  const open = async (page: Page) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(toggle(page, lifecycle)).toBeEnabled();
    await expect(toggle(page, 'Agent sessions (Beta)')).toHaveCount(0);
  };
  const controls = async (page: Page) => {
    await page.getByRole('menuitem', { name: 'Agent controls', exact: true }).click();
    await expect(tools(page)).toBeEnabled();
  };

  test('Agent controls follows up once and ends only the selected person’s attachments with tools off', async ({
    page,
    request,
  }) => {
    await request.post('/api/canvas/node', {
      headers: { 'x-pmx-workbench': '1' },
      data: { type: 'markdown', title: 'Plan' },
    });
    for (const [agentId, person] of [
      ['amp-0100a1', 'Robin'],
      ['amp-0100b2', 'Robin'],
      ['amp-0100c3', 'Morgan'],
    ]) {
      await request.post('/api/canvas/ax/presence', {
        data: { source: 'sdk', agentId, label: `Amp · ${person}`, attached: true },
      });
    }
    await page.goto('/workbench?name=Robin');
    await open(page);
    await controls(page);
    await expect(tools(page)).not.toBeChecked();
    const row = page.getByRole('group', { name: 'Amp', exact: true });
    await expect(row).toContainText('2 sessions');
    await row.getByText('Follow up').click();
    await page.locator('.text-prompt-input').fill('Check the plan');
    await page.locator('.text-prompt-confirm').click();
    const pending = async (consumer: string) =>
      (await (await request.get(`/api/canvas/ax/delivery/pending?consumer=${consumer}&addressedOnly=true`)).json())
        .pending;
    await expect.poll(() => pending('amp-0100b2')).toMatchObject([{ message: 'Check the plan' }]);
    expect(await pending('amp-0100a1')).toEqual([]);
    expect(await pending('amp-0100c3')).toEqual([]);
    await row.getByText('End').click();
    await expect(page.locator('.text-prompt-description')).toContainText('Unread instructions stay queued');
    await page.locator('.text-prompt-cancel').click();
    await expect(row).toContainText('2 sessions');
    await row.getByText('End').click();
    await page.locator('.text-prompt-confirm').click();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Amp · Morgan' })).toBeVisible();
    expect(await pending('amp-0100b2')).toMatchObject([{ message: 'Check the plan' }]);
    await request.post('/api/canvas/ax/presence', { data: { source: 'sdk', agentId: 'amp-0100c3', attached: false } });
  });

  test('sessions off restores the bottom context pill without the composer', async ({ page, request }) => {
    await page.goto('/workbench');
    const pill = page.getByRole('region', { name: 'Pinned context', exact: true });
    await expect(pill).toBeHidden();
    const ids: string[] = [];
    for (const title of ['Pinned source', 'Pinned conclusion']) {
      const { id } = await (
        await request.post('/api/canvas/node', {
          headers: { 'x-pmx-workbench': '1' },
          data: {
            type: 'markdown',
            title,
            content: 'Context remains useful without a session.',
            x: ids.length * 600,
            y: 100,
          },
        })
      ).json();
      ids.push(id);
    }
    await request.post('/api/canvas/context-pins', { data: { nodeIds: ids } });
    await expect(pill).toContainText('2 cards in context');
    await expect(page.getByLabel('Steer the agent', { exact: true })).toBeHidden();
    await request.post('/api/canvas/ax/presence', {
      data: { source: 'context-pill-test', agentId: 'context-pill-agent', attached: true },
    });
    for (const knowledgeLifecycle of [true, false]) {
      await setWorkspaceFeatures(request, { knowledgeLifecycle });
      await expect(pill).toBeVisible();
      await setWorkspaceFeatures(request, { agentSessions: true });
      await expect(pill).toBeHidden();
      await expect(page.getByLabel('Steer the agent', { exact: true })).toBeVisible();
      await setWorkspaceFeatures(request, { agentSessions: false });
      await expect(pill).toContainText('2 cards in context');
      await expect(page.getByLabel('Steer the agent', { exact: true })).toBeHidden();
    }
    await fitCanvas(page);
    for (const id of ids) await page.locator(`[data-node-id="${id}"] .md-card-content`).click({ modifiers: ['Shift'] });
    await expect(page.locator('.selection-bar')).toContainText('2 cards selected');
    for (const width of [1920, 1280, 1024, 900, 761, 600, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      const bounds = await pill.boundingBox();
      const canvas = await page.locator('.canvas-region').boundingBox();
      const selection = await page.locator('.selection-bar').boundingBox();
      const minimap = await page.locator('.minimap').boundingBox();
      if (!bounds || !canvas || !selection || !minimap) throw new Error('Canvas footer controls not rendered');
      expect(bounds.x).toBeGreaterThanOrEqual(canvas.x);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(canvas.y + canvas.height);
      expect(selection.x).toBeGreaterThanOrEqual(canvas.x);
      expect(selection.x + selection.width).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(selection.y + selection.height).toBeLessThan(bounds.y);
      if (canvas.width <= 1200) expect(minimap.y + minimap.height).toBeLessThan(selection.y);
    }
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await page.setViewportSize({ width: 1024, height: 900 });
    // Let responsive folding settle; Fit can live in More even at this width.
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    await fitCanvas(page);
    const card = page.locator(`[data-node-id="${ids[0]}"]`);
    await card.locator('.md-card-content').click({ modifiers: ['Shift'] });
    await expect(page.locator('.selection-bar')).toBeVisible();
    const selection = await page.locator('.selection-bar').boundingBox();
    const footer = await pill.boundingBox();
    if (!selection || !footer) throw new Error('Selection or context footer not rendered');
    expect(selection.y + selection.height).toBeLessThan(footer.y);
    await pill.getByRole('button', { name: 'Clear pins', exact: true }).click();
    await expect(pill).toContainText('Pins cleared');
    expect((await (await request.get('/api/canvas/pinned-context')).json()).nodeIds).toEqual([]);
    const later = await (
      await request.post('/api/canvas/node', { data: { type: 'markdown', title: 'Pinned later' } })
    ).json();
    await request.post('/api/canvas/context-pins', { data: { nodeIds: [later.id], mode: 'add' } });
    await expect(pill).toContainText('1 card in context');
    await pill.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(pill).toContainText('3 cards in context');
    expect(new Set((await (await request.get('/api/canvas/pinned-context')).json()).nodeIds)).toEqual(
      new Set([...ids, later.id]),
    );
    await expect(pill.getByRole('button', { name: 'Undo', exact: true })).toBeHidden();
    await page.getByRole('button', { name: /PMX Canvas.*Home/ }).click();
    await expect(page.getByTestId('home-view')).toBeVisible();
    await expect(pill).toBeHidden();
  });

  test('off by default; independent toggles persist on reload and synchronize a peer tab', async ({
    page,
    context,
    request,
  }) => {
    const { id } = await (
      await request.post('/api/canvas/node', {
        headers: { 'x-pmx-workbench': '1' },
        data: { type: 'markdown', title: 'Default-off card', content: 'Ordinary canvas content' },
      })
    ).json();
    const { activeBoardId } = await (await request.get('/api/canvas/boards')).json();
    await page.goto('/workbench');
    await expect(page.getByRole('button', { name: 'Start agent session', exact: true })).toBeHidden();
    await expect(page.getByLabel('Steer the agent', { exact: true })).toBeHidden();
    await expect(page.getByTestId('session-receipt')).toBeHidden();
    const card = page.locator(`[data-node-id="${id}"]`);
    await card.hover();
    await card.getByRole('button', { name: 'More actions' }).click();
    await expect(page.locator('.context-menu').getByRole('menuitem', { name: 'Review', exact: true })).toBeHidden();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'PMX Canvas — Home' }).click();
    await expect(page.getByRole('button', { name: 'Categories', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeHidden();
    await request.post('/api/canvas/boards/open', { data: { id: activeBoardId } });
    await open(page);
    await expect(toggle(page, lifecycle)).toHaveAttribute('aria-checked', 'false');
    await controls(page);
    await expect(tools(page)).not.toBeChecked();
    const peer = await context.newPage();
    await peer.goto('/workbench');
    await open(peer);
    const checkPeerFeatures = async (sessionsOn: boolean, lifecycleOn: boolean) => {
      await peer.bringToFront();
      await peer.keyboard.press('Escape');
      const start = peer.getByRole('button', { name: 'Start agent session', exact: true });
      if (sessionsOn) await expect(start).toBeVisible();
      else await expect(start).toBeHidden();
      const peerCard = peer.locator(`[data-node-id="${id}"]`);
      await peerCard.hover();
      await peerCard.getByRole('button', { name: 'More actions' }).click();
      const review = peer.locator('.context-menu').getByRole('menuitem', { name: 'Review', exact: true });
      if (lifecycleOn) await expect(review).toBeVisible();
      else await expect(review).toBeHidden();
      await peer.keyboard.press('Escape');
      await open(peer);
    };
    await checkPeerFeatures(false, false);

    await tools(page).click();
    await expect(tools(page)).toBeChecked();
    await open(page);
    await expect(toggle(peer, lifecycle)).toHaveAttribute('aria-checked', 'false');
    await checkPeerFeatures(true, false);
    await toggle(peer, lifecycle).click();
    await expect(toggle(page, lifecycle)).toHaveAttribute('aria-checked', 'true');
    await checkPeerFeatures(true, true);
    await page.reload();
    await open(page);
    await expect(toggle(page, lifecycle)).toHaveAttribute('aria-checked', 'true');
    await controls(page);
    await expect(tools(page)).toBeChecked();
    await tools(page).click();
    await expect(tools(page)).toBeHidden();
    await open(page);
    await expect(toggle(peer, lifecycle)).toHaveAttribute('aria-checked', 'true');
    await checkPeerFeatures(false, true);
    await toggle(peer, lifecycle).click();
    await expect(toggle(page, lifecycle)).toHaveAttribute('aria-checked', 'false');
    await checkPeerFeatures(false, false);
    expect((await (await request.get('/api/canvas/settings')).json()).workspaceSettings).toEqual({
      agentSessions: false,
      knowledgeLifecycle: false,
    });
  });

  test('every main Settings item describes itself on pointer hover and keyboard focus outside the menu', async ({
    page,
    request,
  }) => {
    // Include the conditional safety controls, without enabling session chrome.
    await request.post('/api/canvas/node', {
      headers: { 'x-pmx-workbench': '1' },
      data: { type: 'markdown', title: 'Settings descriptions' },
    });
    await request.post('/api/canvas/ax/presence', { data: { source: 'settings-tips', attached: true } });
    await page.goto('/workbench');
    await open(page);
    const menu = page.getByRole('menu', { name: 'Settings', exact: true });
    const items = menu.locator('[role^="menuitem"]');
    await expect(menu.getByRole('menuitem', { name: 'Agent controls', exact: true })).toBeVisible();
    for (const item of await items.all()) {
      await page.getByRole('button', { name: 'Settings', exact: true }).focus();
      await item.hover();
      await expect(item).toHaveAttribute('aria-describedby', /.+/);
      const id = await item.getAttribute('aria-describedby');
      expect(id).toBeTruthy();
      const tip = page.locator('.settings-tooltip[role="tooltip"]');
      await expect(tip).toBeVisible();
      await expect(tip).toHaveAttribute('id', id!);
      await expect(item).toHaveAccessibleDescription(/\S.{20,}/);
      expect(await tip.evaluate((el) => el.closest('[role="menu"]') === null)).toBe(true);
      await page.mouse.move(1000, 50);
      await expect(item).not.toHaveAttribute('aria-describedby');
      await item.focus();
      await expect(item).toBeFocused();
      await expect(tip).toBeVisible();
      await expect(item).toHaveAccessibleDescription(/\S.{20,}/);
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(item).toBeFocused();
      await expect(tip).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 600 });
    await open(page);
    const last = menu.getByRole('menuitem', { name: 'Send feedback', exact: true });
    await last.focus();
    await expect(last).toBeFocused();
    const bounds = (await menu.boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(600);
    const lastBounds = (await last.boundingBox())!;
    expect(lastBounds.y + lastBounds.height).toBeLessThanOrEqual(600);
    await menu.getByRole('menuitem', { name: 'Agent controls', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Agent controls', exact: true })).toBeVisible();
    await expect(page.getByTestId('session-scope')).toBeVisible();
    await request.post('/api/canvas/ax/approval', {
      data: { title: 'Approval without session beta', source: 'settings-tips' },
    });
    await expect(page.getByRole('list', { name: 'Approvals', exact: true })).toContainText(
      'Approval without session beta',
    );
    await expect(page.getByLabel('Steer the agent', { exact: true })).toBeHidden();
  });

  test('disabling hides but preserves a steering draft, review draft and attached agent', async ({ page, request }) => {
    await setWorkspaceFeatures(request, { agentSessions: true, knowledgeLifecycle: true });
    const { id } = await (
      await request.post('/api/canvas/node', {
        headers: { 'x-pmx-workbench': '1' },
        data: { type: 'markdown', title: 'Retained review', content: 'Source evidence', x: 200, y: 160 },
      })
    ).json();
    await request.post('/api/canvas/ax/presence', {
      data: { source: 'settings-draft', agentId: 'retained-agent', attached: true },
    });
    await page.goto('/workbench');
    const composer = page.getByLabel('Steer the agent', { exact: true });
    await composer.fill('Keep this unsent instruction');
    const card = page.locator(`[data-node-id="${id}"]`);
    await card.hover();
    await card.getByRole('button', { name: 'More actions' }).click();
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Review', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Review card', exact: true });
    await review.getByLabel('What did you check?').fill('Keep this unsaved observation');
    // Review narrows the canvas independently of the window breakpoint.
    await page.setViewportSize({ width: 1280, height: 900 });
    await request.post('/api/canvas/context-pins', { data: { nodeIds: [id] } });
    await expect(page.locator('.command-bar-chips')).toBeVisible();
    await page.locator('.minimap').hover();
    await page.waitForTimeout(200); // complete the minimap's hover magnification
    const commandBounds = await page.locator('.command-bar').boundingBox();
    const mapBounds = await page.locator('.minimap').boundingBox();
    if (!commandBounds || !mapBounds) throw new Error('Composer or minimap not rendered');
    expect(mapBounds.y + mapBounds.height).toBeLessThan(commandBounds.y);
    await composer.focus();
    // A peer's partial settings saves must not reset this tab's mounted drafts.
    await setWorkspaceFeatures(request, { agentSessions: false });
    await expect(composer).toBeHidden();
    await expect(review).toBeVisible();
    await setWorkspaceFeatures(request, { knowledgeLifecycle: false });
    await expect(review).toBeHidden();
    await expect(page.locator('.agent-chip')).toBeHidden();
    await expect(page.getByTestId('session-receipt')).toBeHidden();
    const presence = await (await request.get('/api/canvas/ax/presence')).json();
    expect(presence.presences).toEqual(
      expect.arrayContaining([expect.objectContaining({ agentId: 'retained-agent', attached: true })]),
    );
    await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
    await expect(review.getByLabel('What did you check?')).toHaveValue('Keep this unsaved observation');
    // A same-tab save disables its focused toggle, temporarily moving focus to body.
    await open(page);
    await toggle(page, lifecycle).click();
    await expect(review).toBeHidden();
    await expect(toggle(page, lifecycle)).toBeEnabled();
    await toggle(page, lifecycle).click();
    await expect(review).toBeVisible();
    await expect(toggle(page, lifecycle)).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: 'Settings', exact: true })).toBeHidden();
    await expect(review).toBeVisible();
    await expect(review.getByLabel('What did you check?')).toHaveValue('Keep this unsaved observation');
    await review.getByRole('button', { name: 'Close review' }).click();
    await setWorkspaceFeatures(request, { agentSessions: true });
    await expect(composer).toBeVisible();
    await expect(composer).toHaveValue('Keep this unsent instruction');
    expect((await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()).records).toHaveLength(0);
  });

  for (const outcome of ['retain', 'retire'] as const) {
    test(`an accepted ${outcome} review is acknowledged across beta suspension`, async ({ page, request }) => {
      await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
      const { id } = await (
        await request.post('/api/canvas/node', {
          data: { type: 'markdown', title: 'Suspended save', content: 'Checked source', x: 100, y: 100 },
        })
      ).json();
      await page.goto('/workbench');
      const card = page.locator(`[data-node-id="${id}"]`);
      await card.hover();
      await card.getByRole('button', { name: 'More actions' }).click();
      await page.locator('.context-menu').getByRole('menuitem', { name: 'Review', exact: true }).click();
      const review = page.getByRole('dialog', { name: 'Review card', exact: true });
      await review.getByLabel('What did you check?').fill('One deliberate human check');
      await review.getByText('Settings and history', { exact: true }).click();
      await review.getByRole('combobox', { name: 'Outcome', exact: true }).selectOption(outcome);
      await review.getByLabel('I applied this outcome and checked the content and sources').check();
      let signalSaved!: () => void;
      const saved = new Promise<void>((resolve) => {
        signalSaved = resolve;
      });
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(`**/api/canvas/node/${id}/review`, async (route) => {
        const response = await route.fetch();
        signalSaved();
        await released;
        await route.fulfill({ response });
      });
      let releaseRefresh!: () => void;
      const refreshGate = new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });
      let refreshHeld = false;
      const refreshes: Promise<void>[] = [];
      if (outcome === 'retire') {
        await page.route('**/api/canvas/knowledge', (route) => {
          const refresh = (async () => {
            const response = await route.fetch();
            refreshHeld = true;
            await refreshGate;
            await route.fulfill({ response });
          })();
          refreshes.push(refresh);
          return refresh;
        });
      }
      try {
        await review.getByRole('button', { name: 'Record review', exact: true }).click();
        await saved;
        await setWorkspaceFeatures(request, { knowledgeLifecycle: false });
        await expect(review).toBeHidden();
        if (outcome === 'retain') await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
        const acknowledged = page.waitForResponse(
          (response) => response.url().endsWith(`/api/canvas/node/${id}/review`) && response.ok(),
        );
        release();
        await acknowledged;
        if (outcome === 'retire') await setWorkspaceFeatures(request, { knowledgeLifecycle: true });
        if (outcome === 'retain') {
          await expect(review.getByLabel('What did you check?')).toHaveValue('');
          await expect(review.getByRole('button', { name: 'Checked, still correct', exact: true })).toBeDisabled();
          await expect(review).not.toContainText('Last checked: Unknown');
        } else {
          await expect.poll(() => refreshHeld).toBe(true);
          // Closing the dock while post-save reads are in flight must not lose the accepted write's Undo.
          await review.getByRole('button', { name: 'Close review', exact: true }).click();
          releaseRefresh();
          // Drain first: removing routes can auto-continue requests that a handler still owns.
          while (refreshes.length) await Promise.all(refreshes.splice(0));
          await page.unrouteAll({ behavior: 'wait' });
          await expect(page.getByRole('button', { name: 'Undo retirement', exact: true })).toBeVisible();
        }
        const detail = await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json();
        expect(detail.records).toEqual([
          expect.objectContaining({ outcome, applied: true, evidence: 'One deliberate human check' }),
        ]);
        if (outcome === 'retire') {
          await page.getByRole('button', { name: 'Undo retirement', exact: true }).click();
          await expect
            .poll(async () => (await (await request.get(`/api/canvas/node/${id}/lifecycle`)).json()).retired)
            .toBe(false);
        }
      } finally {
        release();
        releaseRefresh();
        while (refreshes.length) await Promise.all(refreshes.splice(0));
        await page.unrouteAll({ behavior: 'wait' });
      }
    });
  }

  test('a failed settings save reports failure without falsely toggling either feature', async ({ page, request }) => {
    await page.goto('/workbench');
    await open(page);
    await page.route('**/api/canvas/settings', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({ status: 500, json: { error: 'Settings storage unavailable' } });
    });
    await controls(page);
    await tools(page).click();
    await expect(page.getByRole('alert')).toContainText('Could not save settings');
    await expect(tools(page)).not.toBeChecked();
    await expect(tools(page)).toBeFocused();
    await page.getByLabel('Collapse agent controls').click();
    await open(page);
    await toggle(page, lifecycle).click();
    await expect(page.getByRole('alert')).toContainText('Could not save settings');
    await expect(toggle(page, lifecycle)).toHaveAttribute('aria-checked', 'false');
    await expect(toggle(page, lifecycle)).toBeFocused();
    expect((await (await request.get('/api/canvas/settings')).json()).workspaceSettings).toEqual({
      agentSessions: false,
      knowledgeLifecycle: false,
    });
    await page.unroute('**/api/canvas/settings');
    await toggle(page, lifecycle).click();
    await expect(toggle(page, lifecycle)).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('alert')).toBeHidden();
    await expect(toggle(page, lifecycle)).toBeFocused();
    await page.keyboard.press('Tab');
    expect(
      await page
        .getByRole('menu', { name: 'Settings', exact: true })
        .evaluate((menu) => menu.contains(document.activeElement)),
    ).toBe(true);
  });
});
