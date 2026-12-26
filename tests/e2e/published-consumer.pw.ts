import { expect, test } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CanvasNodeState } from '../../src/server/canvas-state.js';

const baseUrl = process.env.PMX_CANVAS_URL ?? 'http://127.0.0.1:4513';
const repoRoot = join(import.meta.dirname, '..', '..');
const consumerPort = Number(new URL(baseUrl).port || '4513');

let consumerWorkdir: string | null = null;
let consumerServerPid: number | null = null;
let consumerServerService: string | null = null;

function resolveBunBin(): string {
  if (process.env.BUN_BIN && existsSync(process.env.BUN_BIN)) return process.env.BUN_BIN;
  return execFileSync('bash', ['-lc', 'command -v bun'], { encoding: 'utf-8' }).trim();
}

function parseServerPid(output: string): number {
  const match = output.match(/PMX_SERVER_PID=(\d+)/);
  if (!match) throw new Error(`Published-consumer setup did not report PMX_SERVER_PID. Output:\n${output}`);
  return Number(match[1]);
}

function stopConsumerServer(): void {
  if (consumerServerService) {
    execFileSync('amp', ['orb', 'service', 'stop', consumerServerService]);
    consumerServerService = null;
    return;
  }
  if (!consumerServerPid) return;
  try {
    process.kill(-consumerServerPid, 'SIGTERM');
  } catch {
    try {
      process.kill(consumerServerPid, 'SIGTERM');
    } catch {
      // Server may already be gone.
    }
  }
  consumerServerPid = null;
}

test.beforeAll(() => {
  if (process.env.PMX_CANVAS_URL) return;
  consumerWorkdir = mkdtempSync(join(tmpdir(), 'pmx-canvas-published-consumer-pw-'));
  const script = join(repoRoot, 'skills', 'published-consumer-e2e', 'scripts', 'run-published-consumer-e2e.sh');
  const result = spawnSync(
    'bash',
    [script, `--port=${consumerPort}`, `--workdir=${consumerWorkdir}`, '--skip-playwright', '--keep-running'],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        BUN_BIN: resolveBunBin(),
      },
      encoding: 'utf-8',
      timeout: 180_000,
    },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0) {
    throw new Error(`Published-consumer setup failed (${result.status}).\n${output}`);
  }
  consumerServerService = output.match(/PMX_SERVER_SERVICE=([\w-]+)/)?.[1] ?? null;
  if (!consumerServerService) consumerServerPid = parseServerPid(output);
  const installed = join(consumerWorkdir, 'consumer', 'node_modules', 'pmx-canvas');
  for (const path of [
    'docs/http-api.md',
    'dist/types/server/index.d.ts',
    'plugins/pmx-canvas/plugin.json',
    '.github/extensions/pmx-canvas/extension.mjs',
    'skills/pmx-canvas/SKILL.md',
    'skills/frontend-design/LICENSE.txt',
    'CHANGELOG.md',
  ]) {
    expect(existsSync(join(installed, path)), `Packed consumer includes ${path}`).toBe(true);
  }
});

test.afterAll(() => {
  stopConsumerServer();
  if (consumerWorkdir) {
    rmSync(consumerWorkdir, { recursive: true, force: true });
    consumerWorkdir = null;
  }
});

test('renders the published-consumer SDLC workspace', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.goto(`${baseUrl}/workbench`);

  const nodeTitle = (title: string) => page.locator('.canvas-node .node-title').filter({ hasText: title });
  await expect(nodeTitle('Synthetic SDLC Report')).toHaveCount(1);
  await expect(nodeTitle('Pipeline Atlas')).toHaveCount(1);
  await expect(nodeTitle('Delivery Control Room source')).toHaveCount(1);
  await expect(nodeTitle('Control Tower Widgets')).toHaveCount(1);
  await expect(nodeTitle('Release Gate Intake')).toHaveCount(1);
  await expect(nodeTitle('Service Readiness Matrix')).toHaveCount(1);
  await expect(nodeTitle('Lead Time Trend')).toHaveCount(1);
  await expect(nodeTitle('Defects by Stage')).toHaveCount(1);
  await expect(nodeTitle('Operational Load')).toHaveCount(1);

  await expect(page.getByTestId('context-chip')).toContainText('3 cards');
  await expect(page.getByText('npm pack', { exact: true })).toBeVisible();
  await expect(page.getByText('openWebArtifactInCanvas', { exact: true })).toBeVisible();
  await expect(page.getByText('playwright', { exact: true })).toBeVisible();

  // Fit-all is a reading overview, not permission to mount every document.
  const focus = async (title: string) => {
    const node = page.locator('.canvas-node').filter({ has: page.locator('.node-title', { hasText: title }) });
    const id = await node.getAttribute('data-node-id');
    expect((await request.post(`${baseUrl}/api/canvas/focus`, { data: { id } })).ok()).toBe(true);
    await expect(node).toBeInViewport();
    return node;
  };

  await focus('SDLC Control Room Artifact');
  const artifactFrame = page.frameLocator(
    '.canvas-node:has(.node-title:text-is("SDLC Control Room Artifact")) iframe.mcp-app-frame',
  );
  await expect(artifactFrame.getByText('SDLC Control Room')).toBeVisible();
  await page.reload();
  await expect(artifactFrame.getByText('Pipeline Stages')).toBeVisible();

  const dashboardNode = await focus('Control Tower Widgets');
  const dashboardIframe = dashboardNode.locator('iframe.mcp-app-frame');
  await expect(dashboardIframe).toHaveCount(1);
  const dashboardElement = await dashboardIframe.elementHandle();
  const viewer = await dashboardElement!.contentFrame();
  expect(viewer).not.toBeNull();
  const viewerUrl = new URL((await dashboardIframe.getAttribute('src'))!, baseUrl);
  expect(viewerUrl.origin).toBe(new URL(baseUrl).origin);
  expect(viewerUrl.pathname).toBe('/api/canvas/json-render/view');
  expect(viewerUrl.searchParams.get('nodeId')).toBe(await dashboardNode.getAttribute('data-node-id'));
  // This functional smoke has no startup SLA. Lazy document load supplies the
  // restore prerequisite; keep the usual five seconds for visible rendering.
  // Match the authored URL so an initial about:blank cannot satisfy readiness.
  await viewer!.waitForURL((url) => url.href === viewerUrl.href, { waitUntil: 'load' });
  const dashboardFrame = dashboardIframe.contentFrame();
  await expect(dashboardFrame.getByText('Release train green')).toBeVisible();
  await expect(dashboardFrame.getByText('Control Tower Widgets', { exact: true })).not.toBeVisible();

  await focus('Release Gate Intake');
  const intakeFrame = page.frameLocator(
    '.canvas-node:has(.node-title:text-is("Release Gate Intake")) iframe.mcp-app-frame',
  );
  await expect(
    intakeFrame.getByText('Interactive control inputs for the published-consumer test surface.'),
  ).toBeVisible();

  const graphNode = await focus('Lead Time Trend');
  const graphIframe = graphNode.locator('iframe.mcp-app-frame');
  const graphElement = await graphIframe.elementHandle();
  const graphViewer = await graphElement!.contentFrame();
  const graphUrl = new URL((await graphIframe.getAttribute('src'))!, baseUrl);
  // Like the dashboard, a lazy graph document must load before its rendering deadline starts.
  await graphViewer!.waitForURL((url) => url.href === graphUrl.href, { waitUntil: 'load' });
  const graphFrame = graphIframe.contentFrame();
  await expect(graphFrame.locator('.recharts-line-curve')).toBeVisible();
  await expect(graphFrame.getByText('Lead Time Trend', { exact: true })).not.toBeVisible();

  await expect
    .poll(async () => {
      const response = await request.get(`${baseUrl}/api/canvas/state`);
      const state = (await response.json()) as { nodes: Array<{ type: string }> };
      const typeSet = new Set(state.nodes.map((node) => node.type));
      return [
        state.nodes.length >= 18,
        [
          'markdown',
          'image',
          'file',
          'status',
          'context',
          'ledger',
          'trace',
          'mcp-app',
          'json-render',
          'graph',
          'group',
        ].every((type) => typeSet.has(type)),
      ].every(Boolean);
    })
    .toBe(true);

  const snapshotResponse = await request.get(`${baseUrl}/api/canvas/snapshots`);
  const snapshots = (await snapshotResponse.json()) as Array<{ name: string }>;
  expect(snapshots.some((snapshot) => snapshot.name === 'published-consumer-baseline')).toBe(true);
});

test('seeded SDLC cards do not overlap or obscure neighboring charts', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto(`${baseUrl}/workbench`);
  const response = await request.get(`${baseUrl}/api/canvas/state`);
  expect(response.ok()).toBe(true);
  let state = (await response.json()) as {
    nodes: CanvasNodeState[];
    edges: Array<{ id: string; from: string; to: string }>;
  };
  const viewport = page.viewportSize()!;
  const fit = async (nodeIds: string[]) => {
    expect(
      (
        await request.post(`${baseUrl}/api/canvas/fit`, {
          data: { nodeIds, width: viewport.width - 80, height: viewport.height - 150 },
        })
      ).ok(),
    ).toBe(true);
  };
  // Bring every card into view together so ordinary auto-fit and lazy viewers resize in place.
  const seededCards = state.nodes.filter((node) => node.type !== 'group');
  await fit(seededCards.map((node) => node.id));
  await Promise.all(
    seededCards.map(async (node) => {
      const card = page.locator(`[data-node-id="${node.id}"]`);
      await expect(card).toBeInViewport();
      if (!['mcp-app', 'json-render', 'graph'].includes(node.type)) return;
      const iframe = card.locator('iframe.mcp-app-frame');
      await expect(iframe).toHaveCount(1);
      const viewer = await (await iframe.elementHandle())!.contentFrame();
      const url = new URL((await iframe.getAttribute('src'))!, baseUrl);
      await viewer!.waitForURL((loaded) => loaded.href === url.href, { waitUntil: 'load' });
      await expect(iframe.contentFrame().locator('body')).toContainText(/\S/);
    }),
  );
  // The content-height bridge tries its last measurement on the frame, then applies it, after 300ms debounces.
  await page.waitForTimeout(1200);
  state = await (await request.get(`${baseUrl}/api/canvas/state`)).json();
  expect(state.nodes).toHaveLength(25);
  const imports = state.edges.filter((edge) => edge.id.startsWith('codegraph-'));
  expect(state.edges.length - imports.length).toBe(15);
  expect(imports).toMatchObject([
    {
      from: state.nodes.find((node) => node.data.title === 'Delivery Control Room source')!.id,
      to: state.nodes.find((node) => node.data.title === 'Synthetic Data Model')!.id,
      type: 'depends-on',
      label: 'imports',
    },
  ]);
  const byId = new Map(state.nodes.map((node) => [node.id, node]));
  for (const edge of state.edges) {
    expect(byId.has(edge.from)).toBe(true);
    expect(byId.has(edge.to)).toBe(true);
  }

  // Group containment is intentional; intersections between cards are not.
  const cards = state.nodes.filter((node) => node.type !== 'group');
  const overlaps: string[] = [];
  for (let i = 0; i < cards.length; i++) {
    const a = cards[i];
    for (const b of cards.slice(i + 1)) {
      if (
        a.position.x < b.position.x + b.size.width &&
        b.position.x < a.position.x + a.size.width &&
        a.position.y < b.position.y + b.size.height &&
        b.position.y < a.position.y + a.size.height
      ) {
        overlaps.push(`${a.data.title} / ${b.data.title}`);
      }
    }
  }
  expect(overlaps).toEqual([]);
  const groups = state.nodes.filter((node) => node.type === 'group');
  expect(groups).toHaveLength(3);
  for (const group of groups) {
    for (const id of group.data.children as string[]) {
      const child = byId.get(id)!;
      expect(child.position.x).toBeGreaterThan(group.position.x);
      expect(child.position.y).toBeGreaterThan(group.position.y + 32);
      expect(child.position.x + child.size.width).toBeLessThan(group.position.x + group.size.width);
      expect(child.position.y + child.size.height).toBeLessThan(group.position.y + group.size.height);
    }
  }

  const titles = ['Release Gate Intake', 'Defects by Stage', 'Operational Load'];
  const nodeIds = cards.filter((node) => titles.includes(String(node.data.title))).map((node) => node.id);
  expect(nodeIds).toHaveLength(3);
  await fit(nodeIds);
  for (const title of titles) {
    const node = page.locator('.canvas-node').filter({ has: page.getByText(title, { exact: true }) });
    await expect(node).toBeInViewport({ ratio: 1 });
    // Trial input checks actual hit testing, not just CSS visibility beneath another card.
    await node.locator('.node-title').click({ trial: true });
    const frame = node.locator('iframe.mcp-app-frame').contentFrame();
    if (title === 'Release Gate Intake') {
      await expect(frame.getByText('Change ticket', { exact: true })).toBeVisible();
    } else {
      const marks = frame.locator(title === 'Defects by Stage' ? '.recharts-rectangle' : '.recharts-sector');
      await expect(marks).toHaveCount(5);
      await expect(marks.first()).toBeVisible();
    }
  }
});
