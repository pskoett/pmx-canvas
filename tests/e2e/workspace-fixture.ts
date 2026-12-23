import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export * from '@playwright/test';

/** Rendered camera, independent of the application state and CSS transform format. */
export function renderedCamera(page: Page) {
  return page.locator('.canvas-world').evaluate((world) => {
    const rect = world.getBoundingClientRect();
    const area = world.parentElement!.getBoundingClientRect();
    return {
      x: rect.x - area.x,
      y: rect.y - area.y,
      scale: new DOMMatrixReadOnly(getComputedStyle(world).transform).a,
    };
  });
}

/** Test setup uses the same authenticated human settings path as the UI. */
export async function setWorkspaceFeatures(
  request: APIRequestContext,
  features: { agentSessions?: boolean; knowledgeLifecycle?: boolean },
): Promise<void> {
  const html = await (await request.get('/workbench')).text();
  const encoded = html.match(/window\.__PMX_WORKBENCH_TOKEN = ("[^"]+")/)?.[1];
  if (!encoded) throw new Error('Missing workbench token');
  const response = await request.post('/api/canvas/settings', {
    headers: { 'x-pmx-workbench': '1', 'x-pmx-workbench-token': JSON.parse(encoded) as string },
    data: features,
  });
  expect(response.ok()).toBe(true);
}

// The report directory can be outside the server's workspace. Resolve inputs
// against the same working directory and environment as Playwright's server.
export const test = base.extend<{
  workspaceFeaturesReset: undefined;
  serverCwd: string;
  canvasDb: string;
  workspaceFiles: string;
}>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructuring even for a fixture with no dependencies.
  serverCwd: async ({}, use, { config }) => {
    await use(resolve(dirname(config.configFile!), config.webServer?.cwd ?? '.'));
  },
  canvasDb: async ({ serverCwd }, use, { config }) => {
    const db = config.webServer?.env?.PMX_CANVAS_DB_PATH;
    if (!db) throw new Error('SQLite fixtures require webServer.env.PMX_CANVAS_DB_PATH');
    await use(resolve(serverCwd, db));
  },
  workspaceFiles: async ({ serverCwd }, use, { config }) => {
    const root = resolve(
      serverCwd,
      config.webServer?.env?.PMX_CANVAS_WORKSPACE_ROOT || process.env.PMX_CANVAS_WORKSPACE_ROOT || '.',
    );
    const directory = mkdtempSync(join(root, '.playwright-files-'));
    try {
      await use(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  workspaceFeaturesReset: [
    async ({ request }, use) => {
      const defaults = { agentSessions: false, knowledgeLifecycle: false };
      await setWorkspaceFeatures(request, defaults);
      try {
        await use(undefined);
      } finally {
        await setWorkspaceFeatures(request, defaults);
      }
    },
    { auto: true },
  ],
});
