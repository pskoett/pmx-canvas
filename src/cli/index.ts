#!/usr/bin/env bun
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { showServeStatus, startDaemonMode, stopServeDaemon } from './daemon.js';
import { runAgentCli } from './agent.js';
import { isCanvasTheme } from '../shared/themes.js';
import { createCanvas } from '../server/index.js';
import { seedDemoCanvas } from '../server/demo.js';

const args = process.argv.slice(2);

// ── --version / -v ─────────────────────────────────────────────
// Print the installed package version and exit. Resolved from the
// sibling package.json so it stays accurate through bunx, global npm
// installs, and repo-local runs (no hard-coded string, no build step
// required).
if (args.includes('--version') || args.includes('-v')) {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    console.log(pkg.version ?? 'unknown');
    process.exit(0);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`pmx-canvas: failed to read package.json (${message})`);
    process.exit(1);
  }
}

// ── Agent CLI subcommands ────────────────────────────────────
// If first arg is a known subcommand (not a --flag), route to the agent CLI.
const AGENT_COMMANDS = new Set([
  'tour',
  'camera',
  'record',
  'node',
  'edge',
  'json-render',
  'search',
  'context',
  'layout',
  'status',
  'arrange',
  'focus',
  'fit',
  'screenshot',
  'pin',
  'board',
  'backup',
  'restore',
  'export',
  'ax',
  'pump',
  'undo',
  'redo',
  'history',
  'snapshot',
  'diff',
  'group',
  'webview',
  'open',
  'clear',
  'code-graph',
  'memory-graph',
  'spatial',
  'watch',
  'web-artifact',
  'external-app',
  'diagram',
  'graph',
  'html',
  'batch',
  'validate',
  'serve',
  'copilot',
  'skills',
  'smoke',
]);

// Normalize the documented global target prefix before selecting either serve mode.
if (args[0] !== 'serve' && commandAfterGlobalTargetFlags(args) === 'serve') {
  args.push(...args.splice(0, args.indexOf('serve')));
}
const firstArg = args[0] ?? '';
const cliDir = dirname(fileURLToPath(import.meta.url));
const mcpServerEntry = resolve(cliDir, '..', 'mcp', 'server.ts');

function hasFlag(name: string): boolean {
  return args.includes(`--${name}`);
}

function readOption(name: string): string | undefined {
  const inlinePrefix = `--${name}=`;
  const inline = args.find((arg) => arg.startsWith(inlinePrefix));
  if (inline) return inline.slice(inlinePrefix.length);

  const index = args.indexOf(`--${name}`);
  if (index !== -1 && index + 1 < args.length && !args[index + 1].startsWith('-')) {
    return args[index + 1];
  }
  return undefined;
}

function readNumberOption(name: string): number | undefined {
  const raw = readOption(name);
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function readCsvOption(name: string): string[] | undefined {
  const raw = readOption(name);
  if (!raw) return undefined;
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return values.length > 0 ? values : undefined;
}

function stripOption(argv: string[], name: string): string[] {
  const stripped: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === `--${name}`) {
      if (index + 1 < argv.length && !argv[index + 1].startsWith('-')) {
        index++;
      }
      continue;
    }
    if (arg.startsWith(`--${name}=`)) continue;
    stripped.push(arg);
  }
  return stripped;
}

// Global target flags (--port / --server-url) may precede the subcommand, e.g.
// `pmx-canvas --port 4750 node list`. Skip them (and their values) when picking
// the subcommand to dispatch, so the agent CLI — which strips these flags via
// extractGlobalTargetFlags and validates them loudly — is reached instead of the
// server-startup fallback. Only these two flags are skipped; other leading flags
// (--mcp, --demo, …) still route exactly as before.
function commandAfterGlobalTargetFlags(argv: string[]): string {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--port' || arg === '--server-url') {
      if (index + 1 < argv.length && !argv[index + 1].startsWith('-')) index++;
      continue;
    }
    if (arg.startsWith('--port=') || arg.startsWith('--server-url=')) continue;
    return arg;
  }
  return '';
}

function runMcpServerProcess(app = false): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const entry = app ? resolve(cliDir, '..', 'mcp', 'app-server.ts') : mcpServerEntry;
    const child = spawn(process.execPath, ['run', entry], {
      stdio: 'inherit',
      env: process.env,
    });
    child.on('error', rejectPromise);
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      rejectPromise(
        new Error(
          signal ? `MCP server exited via signal ${signal}` : `MCP server exited with code ${code ?? 'unknown'}`,
        ),
      );
    });
  });
}

const serveSubcommand = firstArg === 'serve' ? (args[1] ?? '') : '';

if (firstArg === 'serve' && (serveSubcommand === 'status' || serveSubcommand === 'stop')) {
  const port = parseInt(
    readOption('port') ??
      process.env.PMX_WEB_CANVAS_PORT ??
      process.env.PMX_CANVAS_PORT ??
      // Amp orbs assign the portal port via $PORT; honored only under AMP_ORB
      // so a stray PORT in normal shells never shifts the default.
      (process.env.AMP_ORB ? process.env.PORT || undefined : undefined) ??
      '4313',
    10,
  );
  const daemonLogFile = resolve(readOption('log-file') ?? `.pmx-canvas/daemon-${port}.log`);
  const daemonPidFile = resolve(readOption('pid-file') ?? `.pmx-canvas/daemon-${port}.pid`);
  const daemonWaitMs = readNumberOption('wait-ms') ?? 10_000;

  if (hasFlag('help') || args.includes('-h')) {
    console.log(`
pmx-canvas serve ${serveSubcommand}

Usage:
  pmx-canvas serve ${serveSubcommand} [--port=PORT] [--pid-file=PATH] [--log-file=PATH]${serveSubcommand === 'stop' ? ' [--wait-ms=MS]' : ''}
`);
    process.exit(0);
  }

  if (serveSubcommand === 'status') {
    await showServeStatus({
      port,
      logFile: daemonLogFile,
      pidFile: daemonPidFile,
      entry: fileURLToPath(import.meta.url),
    });
  } else {
    await stopServeDaemon({
      port,
      logFile: daemonLogFile,
      pidFile: daemonPidFile,
      waitMs: daemonWaitMs,
      entry: fileURLToPath(import.meta.url),
    });
  }
}

if (firstArg === 'serve') {
  args.shift();
}

const routedCommand = commandAfterGlobalTargetFlags(args);
const hostedServe =
  firstArg === 'serve' &&
  (args.some((arg) => /^--(data-dir|host|public-url)(=|$)/.test(arg)) ||
    ['PMX_CANVAS_DATA_DIR', 'PMX_CANVAS_HOST', 'PMX_CANVAS_PUBLIC_URL'].some((key) => key in process.env));
if (hostedServe && !hasFlag('help') && !args.includes('-h')) {
  try {
    // Load the packaged hosted runtime only for authenticated serving. Offline commands need no OIDC code.
    const entry = resolve(cliDir, '../../dist/hosted/serve.js');
    const hosted: { serve(args: string[]): void } = await import(entry);
    hosted.serve(args);
  } catch (error) {
    console.error(`pmx-canvas serve: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
} else if (AGENT_COMMANDS.has(routedCommand) && routedCommand !== 'serve') {
  await runAgentCli(args);
} else if (args.includes('--mcp-app')) {
  // Private MCP Apps profile: focused tools and a self-contained UI resource.
  await runMcpServerProcess(true);
} else if (args.includes('--mcp')) {
  // MCP server mode: stdio transport, auto-starts canvas on first tool call
  await runMcpServerProcess();
} else {
  // "serve" is also accessible via flags (backward compat)
  const port = parseInt(
    readOption('port') ??
      process.env.PMX_WEB_CANVAS_PORT ??
      process.env.PMX_CANVAS_PORT ??
      // Amp orbs assign the portal port via $PORT; honored only under AMP_ORB
      // so a stray PORT in normal shells never shifts the default.
      (process.env.AMP_ORB ? process.env.PORT || undefined : undefined) ??
      '4313',
    10,
  );
  const demo = hasFlag('demo');
  const noOpen = hasFlag('no-open');
  const daemon = hasFlag('daemon');
  const themeArg = readOption('theme');
  const webviewAutomation = hasFlag('webview-automation');
  const webviewBackend = readOption('webview-backend');
  const webviewChromePath = readOption('webview-chrome-path');
  const webviewChromeArgv = readCsvOption('webview-chrome-argv');
  const webviewDataDir = readOption('webview-data-dir');
  const webviewWidth = readNumberOption('webview-width');
  const webviewHeight = readNumberOption('webview-height');
  const daemonLogFile = resolve(readOption('log-file') ?? `.pmx-canvas/daemon-${port}.log`);
  const daemonPidFile = resolve(readOption('pid-file') ?? `.pmx-canvas/daemon-${port}.pid`);
  const daemonWaitMs = readNumberOption('wait-ms') ?? 10_000;
  const webviewBackendOption: 'chrome' | 'webkit' | undefined =
    webviewBackend === 'chrome' || webviewBackend === 'webkit' ? webviewBackend : undefined;
  if (themeArg && isCanvasTheme(themeArg)) {
    process.env.PMX_CANVAS_THEME = themeArg;
  }
  const help = hasFlag('help') || args.includes('-h');

  if (help) {
    console.log(`
pmx-canvas — Spatial canvas workbench for coding agents

Usage:
  pmx-canvas [server-options]         Start the canvas server
  pmx-canvas serve --data-dir DIR --public-url https://canvas.example [--host ADDRESS] [--port PORT]
                                      Serve a hosted workspace behind HTTPS (see docs/self-hosting.md)
  pmx-canvas <command> [options]      Run agent CLI commands

Server options:
  --port=PORT    Server port (default: 4313)
  --demo         Start with sample nodes
  --no-open      Don't open browser automatically
  --daemon       Start in detached background mode and wait for health
  --log-file=PATH  Daemon log file (default: ./.pmx-canvas/daemon-${port}.log)
  --pid-file=PATH  Optional daemon PID file (default: ./.pmx-canvas/daemon-${port}.pid)
  --wait-ms=MS   Health-check wait budget for daemon mode (default: 10000)
  --theme=THEME  Theme: harbor (default), daylight, high-contrast, midnight, sepia, arctic, ember, forest, volt
  --webview-automation        Start a headless Bun.WebView automation session for /workbench
  --webview-backend=BACKEND   Bun.WebView backend: chrome or webkit
  --webview-width=PX          Automation WebView width (default: 1280)
  --webview-height=PX         Automation WebView height (default: 800)
  --webview-chrome-path=PATH  Chrome/Chromium executable for Bun.WebView
  --webview-chrome-argv=CSV   Extra Chrome args for Bun.WebView, comma-separated
  --webview-data-dir=PATH     Persist automation browser storage in PATH
  --mcp          Run as MCP server (stdio transport)
  --mcp-app      Run the private MCP App profile (stdio; shared active board)
  --help, -h     Show this help

Agent CLI (works against running server):
  node add|list|get|update|remove     Manage nodes
  json-render                          Show json-render schema/examples
  graph add                           Add graph nodes (alias for node add --type graph)
  edge add|list|remove                Manage edges
  screenshot                           Save a WebView automation screenshot
  webview status|start|evaluate|resize|screenshot|stop
                                      Manage Bun.WebView automation session
  search <query>                      Search nodes
  open                                Open the current workbench in a browser
  layout                              Full canvas state
  status                              Quick summary
  serve status                        Show daemon status for a given port/pid file
  serve stop                          Stop a daemon started with serve --daemon
  arrange [--layout grid|column|flow] Auto-arrange nodes
  batch --file ./ops.json             Run a JSON batch of operations
  validate                            Check layout collisions and containment
  validate spec                       Validate json-render/graph payloads without creating nodes
  watch [--json] [--events ...]       Watch low-token semantic canvas changes
  focus <node-id>                     Pan to node
  fit [node-id ...]                   Fit the viewport to all nodes or a subset
  ax status|context|focus             Inspect AX state and focus
  external-app add                    Add hosted external apps like Excalidraw
  diagram add                         Add an Excalidraw diagram node
  html primitive add|schema           Add or inspect HTML communication primitives
  pin <ids...> | --list | --clear     Manage context pins
  board list|create|open|rename|folder|pin|unpin
                                      Manage boards and open the target before writing
  board knowledge <action> [JSON]     List/set workspace categories and folder properties
  board lifecycle <action> <JSON>     Get/set card lifecycle, review, or explicitly restore
  backup [status|schedule]            Back up every board, now or on a schedule
  restore <backup-file>               Replace every board with a backup
  export [--board id] [--out file]    Export a board as one HTML file anyone can open
  undo / redo / history               Time travel
  snapshot save|list|restore|diff|delete
                                      Manage snapshots
  diff <snapshot-id>                  Compare the canvas against a snapshot
  group create|add|remove             Manage groups
  web-artifact build                  Build bundled web artifacts
  clear --yes                         Clear canvas
  code-graph                          File dependencies
  memory-graph                       Explore connected boards and cards (summary-only)
  spatial                             Spatial analysis
  pump                                Reactive steering loop for CLI agents (Amp, Codex CLI)
  smoke                               Check that a running canvas works here
  skills sync                         Sync installed copies of the bundled skills
  copilot install-extension           Install the GitHub Copilot app extension

Run any command with --help for details and examples:
  pmx-canvas node add --help
  pmx-canvas edge --help

MCP Integration:
  For hosts using JSON mcpServers configuration:
  {
    "mcpServers": {
      "canvas": {
        "command": "bunx",
        "args": ["pmx-canvas", "--mcp"]
      }
    }
  }

  Codex uses [mcp_servers.canvas] in ~/.codex/config.toml or a trusted
  project's .codex/config.toml, not JSON. See the bundled
  skills/pmx-canvas/references/codex-app-adapter.md for pinned examples.

Examples:
  pmx-canvas                                                  Start server + browser
  pmx-canvas --no-open --demo                                 Start server headless with sample data
  pmx-canvas serve --daemon --no-open                         Start a reliable background daemon
  pmx-canvas serve status                                     Show daemon health and pid status
  pmx-canvas serve stop                                       Stop the default daemon for this port
  pmx-canvas --no-open --webview-automation                   Start server + headless Bun.WebView automation
  pmx-canvas --webview-automation --webview-backend=chrome    Start browser + Chrome-backed automation
  pmx-canvas node add --type markdown --title "Hello World"   Add a node
  pmx-canvas node add --type webpage --url "https://example.com"  Add a webpage node
  pmx-canvas node add --type json-render --title "Dashboard" --spec-file ./dashboard.json
  pmx-canvas json-render --schema --summary                   Show json-render schema info
  pmx-canvas node add --type web-artifact --title "Dashboard" --app-file ./App.tsx
  pmx-canvas graph add --graph-type bar --data-file ./metrics.json --x-key label --y-key value
  pmx-canvas node list                                        List all nodes
  pmx-canvas node schema --type json-render                   Show running-server schema info
  pmx-canvas web-artifact build --title "Dashboard" --app-file ./App.tsx
  pmx-canvas external-app add --kind excalidraw --title "Diagram"
  pmx-canvas diagram add --title "Diagram"
  pmx-canvas validate spec --type graph --graph-type bar --data-file ./metrics.json --x-key label --y-key value
  pmx-canvas open                                             Open the workbench in a browser
  pmx-canvas webview status                                   Show WebView automation status
  pmx-canvas screenshot --output ./canvas.png                 Save a WebView screenshot
  pmx-canvas search "auth"                                    Find nodes
  pmx-canvas arrange --layout column                          Auto-arrange
  pmx-canvas batch --file ./canvas-ops.json                   Run batch canvas ops
  pmx-canvas validate                                         Check layout collisions
  pmx-canvas watch --events context-pin,move-end              Watch semantic deltas
  pmx-canvas clear --dry-run                                  Preview destructive op
  pmx-canvas copilot install-extension --dry-run             Preview Copilot adapter install
  pmx-canvas skills sync --yes                               Refresh installed pmx-canvas skill copies in this workspace (--check to detect drift)
`);
    process.exit(0);
  }

  if (daemon) {
    const baseArgs = stripOption(
      stripOption(stripOption(stripOption(args, 'daemon'), 'log-file'), 'pid-file'),
      'wait-ms',
    );
    await startDaemonMode({
      port,
      baseArgs,
      logFile: daemonLogFile,
      pidFile: daemonPidFile,
      waitMs: daemonWaitMs,
      entry: fileURLToPath(import.meta.url),
    });
  }

  const canvas = createCanvas({ port });
  const automationWebView = webviewAutomation
    ? {
        ...(webviewBackendOption ? { backend: webviewBackendOption } : {}),
        ...(webviewChromePath ? { chromePath: webviewChromePath } : {}),
        ...(webviewChromeArgv ? { chromeArgv: webviewChromeArgv } : {}),
        ...(webviewDataDir ? { dataStoreDir: webviewDataDir } : {}),
        ...(webviewWidth !== undefined ? { width: webviewWidth } : {}),
        ...(webviewHeight !== undefined ? { height: webviewHeight } : {}),
      }
    : false;
  try {
    await canvas.start({ open: !noOpen, automationWebView });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to start PMX Canvas: ${message}`);
    process.exit(1);
  }

  if (demo && canvas.getLayout().nodes.length === 0) {
    seedDemoCanvas();
  }

  console.log(`\n  PMX Canvas running at http://localhost:${canvas.port}`);
  console.log(`  Health: http://localhost:${canvas.port}/health\n`);
  if (webviewAutomation) {
    const webviewStatus = canvas.getAutomationWebViewStatus();
    console.log(`  Bun.WebView automation: ${webviewStatus.active ? 'active' : 'inactive'}`);
    if (webviewStatus.lastError) {
      console.log(`    Last WebView error: ${webviewStatus.lastError}`);
    }
  }
  console.log('  Agent CLI:');
  console.log('    pmx-canvas node add --type markdown --title "Hello"');
  console.log('    pmx-canvas node list');
  console.log('    pmx-canvas search "query"');
  console.log('    pmx-canvas --help          (all commands)');
  console.log('\n  Press Ctrl+C to stop\n');

  const shutdown = () => {
    console.log('\nShutting down...');
    try {
      canvas.stop();
      process.exit(0);
    } catch (error) {
      console.error('Shutdown refused: canvas changes could not be saved. Fix persistence and retry shutdown.', error);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
