import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractGlobalTargetFlags, runAgentCli } from '../../src/cli/agent.ts';
import { canvasState } from '../../src/server/canvas-state.ts';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.ts';
import { createTestWorkspace, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';

// Global --port / --server-url flags. Before these existed, `--port` on any
// agent command was SILENTLY ignored and the command targeted the default
// 4313 daemon — which once attached a test automation WebView to a live
// production board (LRN-20260708-003).
describe('agent CLI global target flags', () => {
  let workspaceRoot = '';
  let baseUrl = '';
  let serverPort = 0;
  let previousPort = '';
  let previousUrl = '';

  beforeAll(() => {
    workspaceRoot = createTestWorkspace('pmx-canvas-cli-target-');
    resetCanvasForTests(workspaceRoot);
    const base = startCanvasServer({ workspaceRoot, port: 4547, autoOpenBrowser: false });
    if (!base) throw new Error('Failed to start canvas server for CLI target-flag tests.');
    baseUrl = base;
    serverPort = Number(new URL(base).port);

    previousPort = process.env.PMX_CANVAS_PORT ?? '';
    previousUrl = process.env.PMX_CANVAS_URL ?? '';
    // Point the env at a dead target: only the flag override can make calls succeed.
    process.env.PMX_CANVAS_URL = 'http://127.0.0.1:9';
    delete process.env.PMX_CANVAS_PORT;
  });

  afterAll(() => {
    if (previousUrl) process.env.PMX_CANVAS_URL = previousUrl;
    else delete process.env.PMX_CANVAS_URL;
    if (previousPort) process.env.PMX_CANVAS_PORT = previousPort;
    else delete process.env.PMX_CANVAS_PORT;
    stopCanvasServer();
    removeTestWorkspace(workspaceRoot);
  });

  async function runCli(args: string[]): Promise<string> {
    const log = mock((..._args: unknown[]) => {});
    const originalLog = console.log;
    console.log = log;
    try {
      await runAgentCli(args);
    } finally {
      console.log = originalLog;
    }
    return (log.mock.calls[0]?.[0] as string) ?? '';
  }

  test('--port overrides PMX_CANVAS_URL for the invocation (space and = forms)', async () => {
    canvasState.withSuppressedRecording(() => canvasState.clear());
    const spaced = JSON.parse(await runCli(['node', 'list', '--port', String(serverPort)]));
    expect(spaced).toEqual({ boardContext: { status: 'no-board-open', message: 'No board open.', lastBoard: null } });
    const inline = JSON.parse(await runCli(['node', 'list', `--port=${serverPort}`]));
    expect(inline).toEqual(spaced);
  });

  test('--server-url overrides PMX_CANVAS_URL and wins over --port', async () => {
    canvasState.withSuppressedRecording(() => canvasState.clear());
    const viaUrl = JSON.parse(await runCli(['node', 'list', '--server-url', baseUrl]));
    expect(viaUrl).toEqual({ boardContext: { status: 'no-board-open', message: 'No board open.', lastBoard: null } });
    // --server-url (live) must win over --port (dead): the call still succeeds.
    const both = JSON.parse(await runCli(['node', 'list', '--server-url', baseUrl, '--port', '9']));
    expect(both).toEqual(viaUrl);
  });

  // These two drive the REAL CLI entry (src/cli/index.ts), which routes on the
  // first subcommand. A leading global flag must still reach the agent command
  // instead of the server-startup fallback. Calling runAgentCli directly would
  // bypass that router and mask a misroute, so we spawn the entry as a
  // subprocess. Bun.spawn (async) keeps this process's event loop alive so the
  // in-process test server on serverPort can answer the subprocess's request.
  // fileURLToPath, not .pathname: on Windows the latter yields "/D:/..." which
  // is not a spawnable filesystem path.
  const cliEntry = fileURLToPath(new URL('../../src/cli/index.ts', import.meta.url));

  async function runRealCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const proc = Bun.spawn([process.execPath, 'run', cliEntry, ...args], {
      timeout: 5000,
      env: { ...process.env, PMX_CANVAS_URL: 'http://127.0.0.1:9', PMX_CANVAS_PORT: '' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    return { code: proc.exitCode ?? -1, stdout, stderr };
  }

  test('an unknown command after a global flag fails instead of starting a server', async () => {
    const result = await runRealCli(['--port', String(serverPort), 'unknown-command']);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error).toBe('Unknown command: unknown-command');
  });

  test('--help lists watch once with its semantic stream options', async () => {
    const result = await runRealCli(['--help']);
    expect(result.code).toBe(0);
    const entries = result.stdout.match(/^\s+watch\b.*$/gm);
    expect(entries).toHaveLength(1);
    expect(entries![0]).toContain('[--json] [--events ...]');
  });

  test('a leading global flag routes to the agent command via the real CLI entry', async () => {
    canvasState.withSuppressedRecording(() => canvasState.clear());
    const result = await runRealCli(['--port', String(serverPort), 'node', 'list']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual({
      boardContext: { status: 'no-board-open', message: 'No board open.', lastBoard: null },
    });
  });

  test('board create refuses the removed category flag without creating an unfiled board', async () => {
    const before = (await (await fetch(`${baseUrl}/api/canvas/boards`)).json()).boards;
    for (const flags of [['--category', 'Old/Nested'], ['--category=Old/Nested'], ['--category=']]) {
      const result = await runRealCli(['board', 'create', 'Rejected folder', '--server-url', baseUrl, ...flags]);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stderr)).toMatchObject({
        error: 'The --category flag was removed.',
        hint: 'Use --folder <folder> instead.',
      });
    }
    expect((await (await fetch(`${baseUrl}/api/canvas/boards`)).json()).boards).toEqual(before);
    const result = await runRealCli([
      'board',
      'create',
      'Filed control',
      '--server-url',
      baseUrl,
      '--folder',
      'Old/Nested',
    ]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).board).toMatchObject({ name: 'Filed control', folder: 'Old/Nested' });
  });

  test('memory-graph rejects bare and empty depth while retaining zero and default two', async () => {
    for (const args of [['--depth'], ['--depth='], ['--depth', ' ']]) {
      const result = await runRealCli(['memory-graph', '--server-url', baseUrl, ...args]);
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain('depth');
    }
    for (const depth of ['0', '4']) {
      expect((await runRealCli(['memory-graph', '--server-url', baseUrl, '--depth', depth])).code).toBe(0);
    }
    const omitted = await runRealCli(['memory-graph', '--server-url', baseUrl]);
    const explicit = await runRealCli(['memory-graph', '--server-url', baseUrl, '--depth', '2']);
    expect(omitted.code).toBe(0);
    expect(JSON.parse(omitted.stdout)).toEqual(JSON.parse(explicit.stdout));
  });

  test('a leading invalid --port dies loudly via the real CLI entry (never boots a server)', async () => {
    const result = await runRealCli(['--port', 'banana', 'node', 'list']);
    expect(result.code).toBe(1);
    const parsed = JSON.parse((result.stdout || result.stderr).trim()) as { error?: string };
    expect(parsed.error).toContain('--port');
  });

  test('an invalid --port value dies loudly instead of silently hitting the default port', () => {
    const originalExit = process.exit;
    const originalError = console.error;
    const errors: string[] = [];
    console.error = ((message: string) => {
      errors.push(String(message));
    }) as typeof console.error;
    process.exit = ((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as typeof process.exit;
    try {
      expect(() => extractGlobalTargetFlags(['node', 'list', '--port', 'banana'])).toThrow('exit:1');
      expect(() => extractGlobalTargetFlags(['node', 'list', '--port'])).toThrow('exit:1');
      expect(() => extractGlobalTargetFlags(['node', 'list', '--server-url', 'not-a-url'])).toThrow('exit:1');
      const parsed = JSON.parse(errors[0] ?? '{}') as { error?: string; hint?: string };
      expect(parsed.error).toContain('--port');
      expect(parsed.hint).toContain('PMX_CANVAS_PORT');
    } finally {
      process.exit = originalExit;
      console.error = originalError;
    }
  });

  test('extraction strips the global flags and leaves command args untouched', () => {
    expect(extractGlobalTargetFlags(['webview', 'start', '--port', '4750', '--backend', 'webkit'])).toEqual([
      'webview',
      'start',
      '--backend',
      'webkit',
    ]);
    expect(extractGlobalTargetFlags(['node', 'list'])).toEqual(['node', 'list']);
  });

  test('CLI entry keeps heavy server, agent, and third-party modules out of its static import graph', () => {
    // --version, --help, serve status/stop, and the --mcp wrapper must stay fast
    // without loading the operation registry, server state, or third-party deps.
    const repoRoot = resolve(dirname(cliEntry), '..', '..');
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    const visited = new Set<string>();
    const packages = new Set<string>();
    const queue = [cliEntry];

    while (queue.length > 0) {
      const file = queue.pop();
      if (!file || visited.has(file)) continue;
      visited.add(file);
      const source = readFileSync(file, 'utf-8').replace(/^#![^\n]*\n/, '');
      for (const imp of transpiler.scanImports(source)) {
        if (imp.kind !== 'import-statement' && imp.kind !== 'require-call') continue;
        if (!imp.path.startsWith('.')) {
          if (!imp.path.startsWith('node:') && !imp.path.startsWith('bun:')) {
            packages.add(imp.path);
          }
          continue;
        }
        const base = resolve(dirname(file), imp.path.replace(/\.js$/, ''));
        const target = [`${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}/index.ts`].find((candidate) =>
          existsSync(candidate),
        );
        if (target) queue.push(target);
      }
    }

    const staticFiles = [...visited].map((file) => relative(repoRoot, file).replace(/\\/g, '/')).sort();
    expect(staticFiles).not.toContain('src/cli/agent.ts');
    expect(staticFiles.filter((file) => file.startsWith('src/server/'))).toEqual([]);
    expect([...packages].sort()).toEqual([]);
  });
});
