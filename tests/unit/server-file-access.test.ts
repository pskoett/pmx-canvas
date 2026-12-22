import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';

describe('workspace Markdown file access', () => {
  let root = '';
  let workspace = '';
  let configuredRoot = '';
  let outside = '';
  let base = '';

  beforeAll(() => {
    root = createTestWorkspace('pmx-markdown-access-');
    workspace = join(root, 'actual');
    configuredRoot = join(root, 'alias');
    outside = join(root, 'outside');
    mkdirSync(workspace);
    mkdirSync(outside);
    symlinkSync(workspace, configuredRoot, 'dir');
    symlinkSync(outside, join(workspace, 'escape'), 'dir');
    resetCanvasForTests(workspace);
    base = startCanvasServer({ workspaceRoot: configuredRoot, port: 0 })!;
  });

  afterAll(() => {
    stopCanvasServer();
    removeTestWorkspace(root);
  });

  function save(path: string, content = 'new body'): Promise<Response> {
    return fetch(`${base}/api/file/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-pmx-workbench': '1' },
      body: JSON.stringify({ path, content }),
    });
  }

  function read(path: string): Promise<Response> {
    return fetch(`${base}/api/file?path=${encodeURIComponent(path)}`);
  }

  test('refuses reads and writes through an escaping symlink, including missing leaves', async () => {
    const secret = join(outside, 'secret.md');
    writeFileSync(secret, 'private body');
    const escaped = join(configuredRoot, 'escape', 'secret.md');
    const statuses = [
      (await read(escaped)).status,
      (await save(escaped)).status,
      (await save(join(configuredRoot, 'escape', 'new.md'))).status,
    ];
    expect(statuses).toEqual([400, 400, 400]);
    expect(readFileSync(secret, 'utf-8')).toBe('private body');
    expect(existsSync(join(outside, 'new.md'))).toBe(false);
    expect((await read(secret)).status).toBe(400);
    symlinkSync(join(outside, 'missing.md'), join(workspace, 'dangling.md'));
    expect((await save(join(configuredRoot, 'dangling.md'))).status).toBe(400);
    expect(existsSync(join(outside, 'missing.md'))).toBe(false);
    symlinkSync(join(outside, 'missing-directory'), join(workspace, 'dangling-directory'), 'dir');
    expect((await save('dangling-directory/new.md')).status).toBe(400);
    expect((await save('escape/missing-directory/new.md')).status).toBe(400);
    expect(existsSync(join(outside, 'missing-directory'))).toBe(false);
  });

  test('artifact names, paths and code render as text', async () => {
    writeFileSync(join(workspace, 'A&B.txt'), '<span>Example</span>');
    const html = await (await fetch(`${base}/artifact?path=A%26B.txt`)).text();
    expect(html).toContain('<title>A&amp;B.txt · PMX Artifact</title>');
    expect(html).toContain('<div class="path">A&amp;B.txt</div>');
    expect(html).toContain('<code>&lt;span&gt;Example&lt;/span&gt;</code>');
  });

  test('Markdown artifacts preserve formatting and links without active HTML', async () => {
    writeFileSync(
      join(workspace, 'review.md'),
      '# Review\n\n[Docs](https://example.org/)\n\n<img src="local.png" onerror="bad()"><script>bad()</script>\n\n[Bad](javascript:bad)',
    );
    const response = await fetch(`${base}/artifact?path=review.md`);
    expect(response.headers.get('content-security-policy')).toContain("script-src 'none'");
    const html = await response.text();
    expect(html).toContain('<h1>Review</h1>');
    expect(html).toContain('href="https://example.org/"');
    expect(html).toContain('src="local.png"');
    expect(html).not.toMatch(/<script|onerror|javascript:/i);
  });

  test('artifact paths use the configured workspace and reject escaping and dangling symlinks', async () => {
    writeFileSync(join(workspace, 'local.html'), '<p>Workspace artifact</p>');
    const response = await fetch(`${base}/artifact?path=local.html`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Workspace artifact');
    writeFileSync(join(outside, 'secret.html'), '<p>Outside artifact</p>');
    symlinkSync(join(outside, 'missing.html'), join(workspace, 'dangling.html'));
    for (const path of ['escape/secret.html', 'escape/new.html', 'dangling.html']) {
      expect((await fetch(`${base}/artifact?path=${encodeURIComponent(path)}`)).status).toBe(400);
    }
  });

  test('relative paths use the configured workspace even when its root is a symlink', async () => {
    expect((await save('local.md', 'first\r\nsecond')).status).toBe(200);
    expect(readFileSync(join(workspace, 'local.md'), 'utf-8')).toBe('first\nsecond');
    const response = await read('local.md');
    expect(response.status).toBe(200);
    // The server reports the canonical path; macOS temp dirs sit behind the /var -> /private/var symlink.
    expect(await response.json()).toMatchObject({
      content: 'first\nsecond',
      path: realpathSync(join(workspace, 'local.md')),
    });
    expect((await read(join(workspace, 'local.md'))).status).toBe(200);
    expect((await save('../outside/new.md')).status).toBe(400);
  });

  test('refuses non-files before opening them', async () => {
    const directory = join(configuredRoot, 'directory.md');
    mkdirSync(directory);
    expect((await save(directory)).status).toBe(400);
    expect((await read(directory)).status).toBe(400);
    if (process.platform !== 'win32') {
      const pipe = join(configuredRoot, 'pipe.md');
      expect(spawnSync('mkfifo', [pipe]).status).toBe(0);
      expect((await read(pipe)).status).toBe(400);
      expect((await save(pipe)).status).toBe(400);
    }
  });

  test('bounds Markdown reads and saves by UTF-8 bytes', async () => {
    const path = join(configuredRoot, 'large.md');
    const limit = 5 * 1024 * 1024;
    writeFileSync(path, 'x'.repeat(limit + 1));
    expect((await read(path)).status).toBe(413);
    expect((await save(path, 'é'.repeat(limit / 2 + 1))).status).toBe(413);
    expect(readFileSync(path).byteLength).toBe(limit + 1);
    expect((await save(path, 'x'.repeat(limit))).status).toBe(200);
    expect((await read(path)).status).toBe(200);
  });
});
