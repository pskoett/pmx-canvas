import { expect, test } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';
import { setWorkspaceFeatures } from './workspace-fixture.js';

for (const [binary, label] of [
  ['amp', 'Amp'],
  ['claude', 'Claude Code'],
  ['copilot', 'GitHub Copilot'],
] as const)
  test(`offline local ${label} launch passes selected cards and continues the same client on steer`, async ({
    browser,
    playwright,
  }) => {
    test.setTimeout(65000);
    const root = mkdtempSync(join(tmpdir(), 'pmx-local-launch-')),
      bin = join(root, 'bin');
    mkdirSync(bin);
    // PATH cannot find a real Amp login, even if started from an authenticated developer shell.
    writeFileSync(join(bin, binary), `#!/bin/sh\nexec bun "$PMX_TEST_AMP" "$@"\n`, { mode: 0o700 });
    const reservation = createServer();
    reservation.listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const address = reservation.address();
    if (!address || typeof address === 'string') throw Error('Expected TCP listener');
    const port = address.port;
    await new Promise<void>((r) => reservation.close(() => r()));
    const baseURL = `http://127.0.0.1:${port}`;
    const server = spawn('bun', ['run', resolve('src/cli/index.ts'), '--no-open', `--port=${port}`], {
      cwd: root,
      env: {
        HOME: root,
        PATH: `${bin}:${process.env.PATH}`,
        PMX_TEST_AMP: resolve('tests/fixtures/offline-amp.ts'),
        PMX_CANVAS_WORKSPACE_ROOT: root,
        PMX_CANVAS_DIST: resolve('dist/canvas'),
      },
      stdio: 'ignore',
    });
    const exit = once(server, 'exit');
    const request = await playwright.request.newContext({ baseURL });
    const ctx = await browser.newContext({ baseURL });
    let consumer = '';
    try {
      await expect
        .poll(() =>
          request
            .get('/health')
            .then((r) => r.ok())
            .catch(() => false),
        )
        .toBe(true);
      await ctx.route(/^https?:/, (r) => (new URL(r.request().url()).origin === baseURL ? r.continue() : r.abort()));
      await setWorkspaceFeatures(request, { agentSessions: true });
      const board = (await (await request.post('/api/canvas/boards', { data: { name: 'Offline audit' } })).json())
        .board;
      await request.post('/api/canvas/boards/open', { data: { id: board.id } });
      await request.post('/api/canvas/node', {
        data: { type: 'markdown', title: 'Local note', content: 'Local input', x: 130, y: 100 },
      });
      const page = await ctx.newPage();
      await page.goto('/workbench');
      const note = page.locator('.canvas-node').filter({ hasText: 'Local note' });
      await note.locator('.node-titlebar .node-type-icon').click();
      await page.getByRole('button', { name: 'Start agent', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Client').selectOption(binary);
      await dialog.getByRole('textbox').fill('Read the local note');
      await dialog.screenshot({ path: test.info().outputPath(`launch-local-${binary}.png`) });
      const launch = page.waitForResponse((r) => r.url().endsWith(`/api/canvas/agents/${binary}`));
      await dialog.getByRole('button', { name: 'Start agent', exact: true }).click();
      const result = await (await launch).json();
      expect(result).toMatchObject({
        mode: 'local',
        threadId: binary === 'amp' ? 'T-offline-audit' : '95d0164c-9d9e-41d2-8ded-b69fb41db4bb',
      });
      consumer = result.consumer;
      await expect(page.locator('.canvas-node').filter({ hasText: 'Initial result' })).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('context-chip')).toContainText('Nothing in context');
      await page.getByLabel('Steer which agent').click();
      await page
        .getByRole('menuitemradio')
        .filter({ hasText: `${label} ·` })
        .click();
      await page.getByLabel('Steer the agent', { exact: true }).fill('Record the follow-up');
      await page.getByTestId('command-bar').getByRole('button', { name: 'Send', exact: true }).click();
      const followUp = page.locator('.canvas-node').filter({ hasText: 'Steered result' });
      await expect(followUp).toBeAttached({ timeout: 15000 });
      // The third card can land beyond the camera, where its preview has not mounted yet.
      await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
      await expect(followUp.getByText('Record the follow-up', { exact: true })).toBeInViewport();
    } finally {
      if (consumer) {
        await request.post('/api/canvas/ax/presence', {
          data: { agentId: consumer, source: 'sdk', attached: false },
          headers: { 'x-pmx-source': 'sdk' },
        });
        await new Promise((r) => setTimeout(r, 5500));
      }
      await ctx.close();
      await request.dispose();
      server.kill();
      await exit;
      rmSync(root, { recursive: true, force: true });
    }
  });
