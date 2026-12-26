import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { buildBoardExport, writeBoardExport } from '../../src/server/board-export.ts';
import { canvasState } from '../../src/server/canvas-state.ts';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { CANVAS_THEMES } from '../../src/shared/themes.ts';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';

const HUMAN = { 'Content-Type': 'application/json', 'x-pmx-workbench': '1' };
let root = '';
let baseUrl = '';

beforeAll(() => {
  root = createTestWorkspace('pmx-canvas-export-');
  resetCanvasForTests(root);
  const base = startCanvasServer({ workspaceRoot: root, port: 0 });
  if (!base) throw new Error('Failed to start canvas server for tests.');
  baseUrl = base.replace(/\/$/, '');
});

afterAll(() => {
  stopCanvasServer();
  removeTestWorkspace(root);
});

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: HUMAN,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

interface Manifest {
  cards: number;
  frames: number;
  placeholders: Array<{ title: string }>;
  files: Array<{ nodeId: string; path: string; included: boolean }>;
  links: string[];
  frameNetworkDestinations: string[];
  embeddedCodeCanAccessNetwork: boolean;
}

describe('static board export', () => {
  test('does not overwrite exports whose timestamp names collide and serves their suffixed URLs', async () => {
    const clock = spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-09-27T00:00:00.000Z');
    let paths: string[];
    try {
      paths = Array.from({ length: 20 }, (_, index) => writeBoardExport(`export ${index}`, 'Collision'));
    } finally {
      clock.mockRestore();
    }
    expect(new Set(paths).size).toBe(paths.length);
    paths.forEach((path, index) => {
      expect(readFileSync(path, 'utf-8')).toBe(`export ${index}`);
    });
    const suffixed = paths.find((path) => /-\d+\.html$/.test(path));
    expect(suffixed).toBeDefined();
    const served = await fetch(`${baseUrl}/api/canvas/exports/${basename(suffixed ?? '')}`);
    expect(served.status).toBe(200);
    expect(await served.text()).toStartWith('export ');
  });

  test('does not serve an export symlink that escapes the exports folder', async () => {
    const secretPath = join(root, 'export-route-secret.txt');
    writeFileSync(secretPath, 'must not be served');
    const exported = writeBoardExport('safe export', 'Escape');
    const symlink = join(exported, '..', 'escape-20000101T000000000Z.html');
    symlinkSync(secretPath, symlink);

    const served = await fetch(`${baseUrl}/api/canvas/exports/${basename(symlink)}`);
    expect(served.status).toBe(404);
    expect(await served.text()).not.toContain('must not be served');
  });

  test('writes one self-contained, read-only file and lists what leaves the machine', async () => {
    const secretPath = join(root, 'notes.txt');
    writeFileSync(secretPath, 'private file body');
    const artifactDir = join(root, '.pmx-canvas', 'artifacts', 'reviewed-app');
    mkdirSync(artifactDir, { recursive: true });
    const artifactPath = join(artifactDir, 'bundle.html');
    writeFileSync(
      artifactPath,
      '<h1>Owned artifact body</h1><img src="https://cdn.example/artifact.png"><script>fetch(dynamicUrl)</script>',
    );
    const artifactSymlink = join(root, '.pmx-canvas', 'artifacts', 'escaped.html');
    symlinkSync(secretPath, artifactSymlink);
    await call('POST', '/api/canvas/node', {
      type: 'markdown',
      title: 'Plan',
      content: '# Plan\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [good](https://example.com)',
    });
    await call('POST', '/api/canvas/node', {
      type: 'webpage',
      title: 'Reference',
      url: 'http://127.0.0.1:1/reviewed-export',
    });
    await call('POST', '/api/canvas/node', {
      type: 'html',
      title: 'Widget',
      html: '<h1>Widget body</h1><script src="https://scripts.example/widget.js"></script>',
    });
    for (const title of ['Chart A', 'Chart B']) {
      await call('POST', '/api/canvas/graph', {
        title,
        graphType: 'bar',
        data: [{ label: 'x', value: 1 }],
        xKey: 'label',
        yKey: 'value',
      });
    }
    await call('POST', '/api/canvas/node', { type: 'file', content: secretPath });
    await call('POST', '/api/canvas/node', {
      type: 'mcp-app',
      title: 'Live app',
      data: { url: 'https://apps.example/app', title: 'Live app' },
    });
    for (const [title, path] of [
      ['Owned app', artifactPath],
      ['Forged app', secretPath],
      ['Symlink app', artifactSymlink],
    ] as const) {
      const created = await call('POST', '/api/canvas/node', {
        type: 'mcp-app',
        title,
        data: { viewerType: 'web-artifact', path, url: `/artifact?path=${encodeURIComponent(path)}` },
      });
      expect(created.status).toBe(200);
    }

    const preview = (await call('GET', '/api/canvas/export/preview')).body.manifest as Manifest;
    expect(preview.cards).toBe(10);
    expect(preview.frames).toBe(4);
    expect(preview.placeholders.map((entry) => entry.title)).toEqual(['Live app', 'Forged app', 'Symlink app']);
    expect(preview.files).toEqual([{ nodeId: expect.any(String), path: secretPath, included: false }]);
    expect(preview.links).toEqual(['https://example.com', 'http://127.0.0.1:1/reviewed-export']);
    expect(preview.frameNetworkDestinations).toEqual([
      'https://scripts.example/widget.js',
      'https://cdn.example/artifact.png',
    ]);
    expect(preview.embeddedCodeCanAccessNetwork).toBe(true);

    const exported = await call('POST', '/api/canvas/export', {});
    expect(exported.status).toBe(200);
    const html = readFileSync(exported.body.path as string, 'utf-8');

    // Author markup never runs in the export's own page.
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('javascript:alert');
    expect(html).toContain('href=\\"https://example.com\\"');
    // File contents stay out unless the owner opts in.
    expect(html).not.toContain('private file body');
    expect(html).toContain('notes.txt');
    expect(html.includes(root)).toBe(false);
    expect(html).toContain('Owned artifact body');
    // The chart viewer bundle is stored once, shared by both charts.
    const marker = '__PMX_EXPORT_JSONRENDER_JS__';
    expect(html.split(marker).length - 1).toBe(3); // two frames + one asset key
    expect(html).toContain('<h1>Widget body</h1>'.replace(/</g, '\\u003c'));

    const served = await fetch(`${baseUrl}${exported.body.url}`);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect((await fetch(`${baseUrl}/api/canvas/exports/..%2Fcanvas.db`)).status).toBe(404);
  });

  test('file contents are included only on request, and any board can be exported', async () => {
    const withFiles = await call('POST', '/api/canvas/export', { includeFiles: true });
    const html = readFileSync(withFiles.body.path as string, 'utf-8');
    expect(html).toContain('private file body');
    expect(html.includes(root)).toBe(false);
    // The content appears once as the opted-in file card, never again through either forged app path.
    expect(html.split('private file body')).toHaveLength(2);

    const other = (await call('POST', '/api/canvas/boards', { name: 'Quiet board' })).body.board as { id: string };
    const exported = await call('POST', '/api/canvas/export', { board: other.id });
    expect((exported.body.manifest as Manifest & { boardName: string }).boardName).toBe('Quiet board');
    expect((exported.body.manifest as Manifest).cards).toBe(0);
    expect((await call('POST', '/api/canvas/export', { board: 'board-missing' })).status).toBe(404);
  });

  test('uses one board snapshot when state changes while export collection awaits', async () => {
    const boardId = canvasState.activeBoardId;
    if (!boardId) throw new Error('Expected an active board.');
    canvasState.setTheme('harbor');
    const before = canvasState.getLayout();
    const [from, to] = before.nodes;
    if (!from || !to) throw new Error('Expected at least two nodes.');

    const pending = buildBoardExport(boardId, false);
    canvasState.setTheme('daylight');
    const edgeId = 'edge-added-while-export-awaits';
    expect(canvasState.addEdge({ id: edgeId, from: from.id, to: to.id, type: 'relation' })).toBe(true);

    const exported = await pending;
    expect(exported).not.toBeNull();
    expect(exported?.manifest.connections).toBe(before.edges.length);
    expect(exported?.html).toContain('<html lang="en" data-scheme="dark" data-theme="harbor">');
    const boardJson = exported?.html.match(/<script type="application\/json" id="pmx-board">(.*?)<\/script>/s)?.[1];
    expect(boardJson).toBeDefined();
    expect((JSON.parse(boardJson ?? '{}') as { edges: unknown[] }).edges).toHaveLength(before.edges.length);

    canvasState.removeEdge(edgeId);
    canvasState.setTheme('harbor');
  });

  test('renders readable tables and preserves the display content of plain node types', async () => {
    const { body } = await call('POST', '/api/canvas/boards', { name: 'Export formatting' });
    const board = body.board as { id: string };
    await call('POST', '/api/canvas/boards/open', { id: board.id });
    const fixtures = [
      { type: 'markdown', title: 'Table', content: '| Team | Cost |\n| :--- | ---: |\n| **News** | 37.80 |' },
      { type: 'file', title: 'teams.csv', content: 'Team,Note\n"News, sports","<script>bad()</script>"\n' },
      { type: 'status', title: 'Status', content: 'Review complete' },
      { type: 'status', title: 'Blocked work', data: { workState: 'blocked', progress: 37.5, detail: '<evidence>' } },
      { type: 'status', title: 'Done work', data: { workState: 'done', progress: null } },
      { type: 'context', title: 'Context', content: 'Context fallback body' },
      { type: 'trace', title: 'Trace', content: 'Trace fallback body', data: { error: 'Trace error detail' } },
    ];
    for (const fixture of fixtures) expect((await call('POST', '/api/canvas/node', fixture)).status).toBe(200);
    const exported = await buildBoardExport(board.id, false);
    const payload = exported!.html.match(/id="pmx-board">(.*?)<\/script>/s)![1];
    const cards = (JSON.parse(payload) as { cards: Array<{ title: string; html: string }> }).cards;
    const html = (title: string) => cards.find((card) => card.title === title)!.html;
    expect(html('Table')).toContain('class="table-scroll"');
    expect(html('Table')).toContain('<strong>News</strong>');
    expect(html('Table')).toContain('align="right"');
    expect(html('teams.csv')).toContain('<td>News, sports</td>');
    expect(html('teams.csv')).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(html('teams.csv')).not.toContain('<script>');
    expect(html('Status')).toContain('Review complete');
    expect(html('Blocked work')).toContain('Blocked');
    expect(html('Blocked work')).toContain('37.5%');
    expect(html('Blocked work')).toContain('&lt;evidence&gt;');
    expect(html('Blocked work')).not.toContain('Phase');
    expect(html('Done work')).toContain('Done');
    expect(html('Done work')).not.toContain('Progress');
    expect(html('Context')).toContain('Context fallback body');
    expect(html('Trace')).toContain('Trace fallback body');
    expect(html('Trace')).toContain('Trace error detail');
  });

  test('exports live task cards as snapshots and missing references as unavailable', async () => {
    const { body } = await call('POST', '/api/canvas/boards', { name: 'Live task export' });
    const board = body.board as { id: string };
    await call('POST', '/api/canvas/boards/open', { id: board.id });
    const { body: taskBody } = await call('POST', '/api/canvas/ax/work', {
      title: 'Review evidence',
      detail: '<pending>',
      agentId: 'reviewer',
    });
    const task = taskBody.workItem as { id: string };
    expect((await call('POST', '/api/canvas/node', { type: 'status', data: { workItemId: task.id } })).status).toBe(
      200,
    );
    await call('PATCH', `/api/canvas/ax/work/${task.id}`, { status: 'blocked' });
    const exported = await buildBoardExport(board.id, false);
    expect(exported!.html).toContain('Read-only snapshot of linked task');
    expect(exported!.html).toContain('Blocked');
    expect(exported!.html).toContain('&lt;pending&gt;');
    expect(exported!.html).toContain('reviewer');
    const liveId = canvasState.getLayout().nodes[0]!.id;
    const { body: copyBody } = await call('POST', '/api/canvas/boards/from', {
      sourceBoardId: board.id,
      name: 'Independent copy',
      nodeIds: [liveId],
    });
    const copy = copyBody.board as { id: string };
    await call('POST', '/api/canvas/boards/open', { id: copy.id });
    const copiedCard = canvasState.getLayout().nodes.find((node) => node.type === 'status')!;
    expect(copiedCard.id).not.toBe(liveId);
    expect(canvasState.getWorkItems()).toHaveLength(0);
    for (const key of ['workItemId', 'liveWorkAvailable', 'liveWorkSource'])
      expect(copiedCard.data[key]).toBeUndefined();
    expect(
      (
        await call('PATCH', `/api/canvas/node/${copiedCard.id}`, {
          title: 'Independent plan',
          data: { workState: 'done', detail: 'Authored after copying' },
        })
      ).status,
    ).toBe(200);
    // Export while inactive as well as active: no cache from the currently open board.
    await call('POST', '/api/canvas/boards/open', { id: board.id });
    const copiedExport = await buildBoardExport(copy.id, false);
    expect(copiedExport!.html).toContain('Authored after copying');
    expect(copiedExport!.html).not.toContain('Task source');
    expect(copiedExport!.html).not.toContain('Read-only snapshot of linked task');
    canvasState.applyPersistedAxState({ ...canvasState.getAxState(), workItems: [] });
    const unavailable = await buildBoardExport(board.id, false);
    expect(unavailable!.html).toContain('Task unavailable');
    expect(unavailable!.html).not.toContain('&lt;pending&gt;');
  });

  test('bounds delimited table previews without losing rows beyond the limit', async () => {
    const { body } = await call('POST', '/api/canvas/boards', { name: 'Table preview limits' });
    const board = body.board as { id: string };
    await call('POST', '/api/canvas/boards/open', { id: board.id });
    for (const count of [500, 501]) {
      const content = `Item\tValue\n${Array.from({ length: count }, (_, i) => `Row ${i + 1}\t${i + 17}`).join('\n')}`;
      expect((await call('POST', '/api/canvas/node', { type: 'file', title: `${count}.tsv`, content })).status).toBe(
        200,
      );
    }
    const exported = await buildBoardExport(board.id, false);
    const payload = exported!.html.match(/id="pmx-board">(.*?)<\/script>/s)![1];
    const cards = (JSON.parse(payload) as { cards: Array<{ title: string; html: string }> }).cards;
    for (const card of cards) {
      expect(card.html.match(/<tr>/g)).toHaveLength(501); // header plus 500 data rows
      expect(card.html).toContain('<td>Row 500</td><td>516</td>');
      if (card.title === '500.tsv') {
        expect(card.html).not.toContain('<details>');
      } else {
        expect(card.html).toContain('Showing 500 of 501 rows');
        expect(card.html).not.toContain('<td>Row 501</td>');
        expect(card.html).toContain('Row 501\t517'); // retained in full-text disclosure
      }
    }
  });

  test('keeps named palettes, heading display and embedded chart geometry without rewriting specs', async () => {
    const { body } = await call('POST', '/api/canvas/boards', { name: 'Export card parity' });
    const board = body.board as { id: string };
    await call('POST', '/api/canvas/boards/open', { id: board.id });
    await call('POST', '/api/canvas/node', {
      type: 'markdown',
      title: 'Charts',
      content: 'Compact plots',
      data: { display: 'heading' },
      x: -20,
      y: 42,
      width: 520,
      height: 144,
    });
    await call('POST', '/api/canvas/graph', {
      title: 'Build time',
      graphType: 'sparkline',
      data: [{ value: 2 }, { value: 4 }],
      valueKey: 'value',
      height: 36,
      nodeHeight: 120,
      width: 520,
      strictSize: true,
    });
    await call('POST', '/api/canvas/json-render', {
      title: 'Dashboard',
      spec: {
        root: 'card',
        elements: {
          card: { type: 'Card', props: { title: 'Distinct inner title' }, children: ['text'] },
          text: { type: 'Text', props: { text: 'Dashboard body' } },
        },
      },
    });
    await call('POST', '/api/canvas/node', { type: 'html', title: 'Widget', html: '<p>Widget</p>' });
    const before = canvasState.getLayout();
    for (const theme of CANVAS_THEMES) {
      canvasState.setTheme(theme);
      const exported = await buildBoardExport(board.id, false);
      expect(
        exported!.html.includes(
          `<html lang="en" data-scheme="${theme === 'daylight' || theme === 'sepia' ? 'light' : 'dark'}" data-theme="${theme}">`,
        ),
      ).toBe(true);
      const cards = JSON.parse(exported!.html.match(/id="pmx-board">(.*?)<\/script>/s)![1]).cards as Array<{
        id: string;
        x: number;
        y: number;
        w: number;
        h: number;
        heading?: boolean;
        frame?: string;
      }>;
      for (const node of before.nodes) {
        const card = cards.find((card) => card.id === node.id)!;
        expect([card.x, card.y, card.w, card.h]).toEqual([
          node.position.x,
          node.position.y,
          node.size.width,
          node.size.height,
        ]);
        if (node.type === 'markdown') expect(card.heading).toBe(true);
        if (node.type === 'graph' || node.type === 'json-render') {
          expect(card.frame).toContain(`__PMX_CANVAS_JSON_RENDER_THEME__ = "${theme}"`);
          expect(card.frame).not.toContain('__PMX_CANVAS_JSON_RENDER_DISPLAY__ =');
          const spec = card.frame!.match(/__PMX_CANVAS_JSON_RENDER_SPEC__ = (.*?);\n/)![1];
          expect(JSON.parse(spec)).toEqual(node.data.spec);
        }
        if (node.type === 'html') expect(card.frame).toContain(`data-theme="${theme}"`);
      }
    }
    canvasState.setTheme('harbor');
  });

  test('names a missing local image without its folder', async () => {
    const { body } = await call('POST', '/api/canvas/boards', { name: 'Missing image' });
    const board = body.board as { id: string };
    await call('POST', '/api/canvas/boards/open', { id: board.id });
    const image = join(root, 'diagram.svg');
    writeFileSync(image, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await call('POST', '/api/canvas/node', { type: 'image', content: image })).status).toBe(200);
    rmSync(image);
    const { html } = (await buildBoardExport(board.id, false))!;
    expect(html).toContain('Image not available: diagram.svg');
    expect(html.includes(root)).toBe(false);
  });
});
