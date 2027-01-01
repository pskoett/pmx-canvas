import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { canvasState } from './canvas-state.js';
import { normalizeSurfaceTheme } from './html-surface.js';
import { canOpenNodeAsSurface } from '../shared/surface.js';
import { logWorkbenchWarning, readJson, malformedJsonResponse, responseJson } from './http-responses.js';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 4313;

// Why a node has no standalone surface, in one wording shared by the route's own
// 404 and by open-external's refusal — the two must never disagree about a node.
export function surfaceRefusalMessage(type: string): string {
  return type === 'mcp-app'
    ? 'This MCP app renders in the canvas and cannot be opened as a standalone site.'
    : 'Node type cannot be opened as a site';
}

// Open a node's surface in the user's real system browser (for hosts whose
// embedded browser makes window.open('_blank') feel in-place, e.g. Codex).
// Accepts ONLY { nodeId, url? } and opens this server's own surface URL — never
// an arbitrary URL — so it can't be used to launch external sites (no SSRF).
// The optional URL is limited to the same node surface route so callers can keep
// safe presentation query params like the current theme.
export async function handleOpenExternalSurface(req: Request, port: number | null): Promise<Response> {
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  const nodeId = typeof body.nodeId === 'string' ? body.nodeId : '';
  if (!nodeId) return responseJson({ ok: false, error: 'nodeId is required.' }, 400);
  const node = canvasState.getNode(nodeId);
  if (!node) return responseJson({ ok: false, error: `Node "${nodeId}" not found.` }, 404);
  // Same rule the surface route and the "Open as site" control apply: refuse here
  // rather than launching a browser at a URL that is guaranteed to 404 (report #61).
  if (!canOpenNodeAsSurface(node.type, node.data)) {
    return responseJson({ ok: false, opened: false, error: surfaceRefusalMessage(node.type) }, 400);
  }
  if (!port) return responseJson({ ok: false, opened: false, error: 'Server port unavailable.' }, 503);
  const defaultSurfacePath = `/api/canvas/surface/${encodeURIComponent(nodeId)}`;
  const rawUrl = typeof body.url === 'string' ? body.url : defaultSurfacePath;
  const parsedUrl = new URL(rawUrl, `http://localhost:${port}`);
  if (parsedUrl.origin !== `http://localhost:${port}` || parsedUrl.pathname !== defaultSurfacePath) {
    return responseJson({ ok: false, error: 'url must target the requested node surface.' }, 400);
  }
  const theme = normalizeSurfaceTheme(parsedUrl.searchParams.get('theme'));
  const params = new URLSearchParams({ theme });
  // A system browser cannot send the workbench's visit header. Use the board
  // that resolved the node, never a board supplied in the requested URL.
  if (req.headers.has('x-pmx-visit') && canvasState.activeBoardId) params.set('visit', canvasState.activeBoardId);
  const surfacePath = `${defaultSurfacePath}?${params}`;
  const opened = openUrlInExternalBrowser(`http://localhost:${port}${surfacePath}`);
  return responseJson({ ok: true, opened, url: surfacePath });
}

// ── Port resolution ───────────────────────────────────────────

export function buildPortCandidates(preferredPort: number): number[] {
  const candidates: number[] = [];
  const push = (value: number) => {
    const normalized = Number.isFinite(value) ? Math.floor(value) : 0;
    if (normalized < 0) return;
    if (candidates.includes(normalized)) return;
    candidates.push(normalized);
  };

  push(preferredPort > 0 ? preferredPort : DEFAULT_PORT);
  push(DEFAULT_PORT);
  for (let offset = 1; offset <= 8; offset++) {
    push(DEFAULT_PORT + offset);
  }
  push(0);
  return candidates;
}

export function loopbackBaseUrl(port: number): string {
  return `http://${DEFAULT_HOST}:${port}`;
}

// ── Browser opening ───────────────────────────────────────────

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function resolveMacBrowserForCanvas(): { appName: string; appPath: string } | null {
  const candidates = [
    { appName: 'Google Chrome', appPath: '/Applications/Google Chrome.app' },
    { appName: 'Chromium', appPath: '/Applications/Chromium.app' },
    { appName: 'Microsoft Edge', appPath: '/Applications/Microsoft Edge.app' },
    { appName: 'Safari', appPath: '/Applications/Safari.app' },
  ];
  return candidates.find((candidate) => existsSync(candidate.appPath)) ?? null;
}

export function buildMacBrowserOpenScript(appName: string, url: string): string {
  const escapedUrl = escapeAppleScriptString(url);

  if (appName === 'Safari') {
    return [
      `tell application "${appName}"`,
      'launch',
      `set targetUrl to "${escapedUrl}"`,
      'set reusedDocument to false',
      'set startupDocumentIndex to 0',
      'set documentIndex to 0',
      'repeat with d in documents',
      '  set documentIndex to documentIndex + 1',
      '  try',
      '    set currentUrl to URL of d',
      '  on error',
      '    set currentUrl to ""',
      '  end try',
      '  if currentUrl contains "/workbench" then',
      '    set URL of d to targetUrl',
      '    set current tab of front window to current tab of d',
      '    set reusedDocument to true',
      '    exit repeat',
      '  end if',
      '  if startupDocumentIndex = 0 and (currentUrl is "" or currentUrl is "about:blank" or currentUrl starts with "favorites://") then',
      '    set startupDocumentIndex to documentIndex',
      '  end if',
      'end repeat',
      'if not reusedDocument then',
      '  if startupDocumentIndex > 0 then',
      '    set URL of document startupDocumentIndex to targetUrl',
      '  else',
      '    make new document with properties {URL:targetUrl}',
      '  end if',
      'end if',
      'activate',
      'end tell',
    ].join('\n');
  }

  return [
    `tell application "${appName}"`,
    'launch',
    `set targetUrl to "${escapedUrl}"`,
    'set reusedTab to false',
    'set startupWindowIndex to 0',
    'set startupTabIndex to 0',
    'set windowIndex to 0',
    'repeat with w in windows',
    '  set windowIndex to windowIndex + 1',
    '  set tabIndex to 0',
    '  repeat with t in tabs of w',
    '    set tabIndex to tabIndex + 1',
    '    try',
    '      set currentUrl to URL of t',
    '    on error',
    '      set currentUrl to ""',
    '    end try',
    '    if currentUrl contains "/workbench" then',
    '      set active tab index of w to tabIndex',
    '      set URL of active tab of w to targetUrl',
    '      set index of w to 1',
    '      set reusedTab to true',
    '      exit repeat',
    '    end if',
    '    if startupWindowIndex = 0 and (currentUrl is "" or currentUrl is "about:blank" or currentUrl starts with "chrome://newtab" or currentUrl starts with "chrome-search://") then',
    '      set startupWindowIndex to windowIndex',
    '      set startupTabIndex to tabIndex',
    '    end if',
    '  end repeat',
    '  if reusedTab then exit repeat',
    'end repeat',
    'if not reusedTab then',
    '  if startupWindowIndex > 0 then',
    '    set targetWindow to window startupWindowIndex',
    '    set active tab index of targetWindow to startupTabIndex',
    '    set URL of active tab of targetWindow to targetUrl',
    '    set index of targetWindow to 1',
    '  else if (count of windows) = 0 then',
    '    make new window',
    '    set URL of active tab of front window to targetUrl',
    '  else',
    '    tell front window',
    '      make new tab with properties {URL:targetUrl}',
    '      set active tab index to (count of tabs)',
    '    end tell',
    '  end if',
    'end if',
    'activate',
    'end tell',
  ].join('\n');
}

function resolveWindowsBrowserForCanvas(): { name: string; exe: string } | null {
  const envDirs = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(
    (d): d is string => Boolean(d),
  );

  const browsers = [
    { name: 'Edge', subpath: join('Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { name: 'Chrome', subpath: join('Google', 'Chrome', 'Application', 'chrome.exe') },
  ];

  for (const { name, subpath } of browsers) {
    for (const dir of envDirs) {
      const exe = join(dir, subpath);
      if (existsSync(exe)) return { name, exe };
    }
  }
  return null;
}

export function openUrlInExternalBrowser(url: string): boolean {
  try {
    if (process.env.PMX_CANVAS_DISABLE_BROWSER_OPEN === '1') {
      return false;
    }
    const target = URL.parse(url);
    if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:')) return false;
    url = target.href;
    if (process.platform === 'darwin') {
      const browser = resolveMacBrowserForCanvas();
      const script = browser
        ? buildMacBrowserOpenScript(browser.appName, url)
        : `open location "${escapeAppleScriptString(url)}"`;
      const result = spawnSync('osascript', ['-e', script], { stdio: 'ignore' });
      return !result.error && result.status === 0;
    }
    if (process.platform === 'win32') {
      const browser = resolveWindowsBrowserForCanvas();
      const result = browser
        ? spawnSync(browser.exe, [url], { stdio: 'ignore' })
        : spawnSync('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore' });
      return !result.error && result.status === 0;
    }
    const result = spawnSync('xdg-open', [url], { stdio: 'ignore' });
    return !result.error && result.status === 0;
  } catch (error) {
    logWorkbenchWarning('openUrlInExternalBrowser', error, { url });
    return false;
  }
}

// ── Shared "canvas browser opened" flag ─────────────────────────
let canvasBrowserOpened = false;
let canvasBrowserOpening = false;

export function setBrowserSubscriberState(subscribed: boolean): void {
  canvasBrowserOpened = subscribed;
  canvasBrowserOpening = false;
}

export function isCanvasBrowserOpened(): boolean {
  return canvasBrowserOpened;
}

export function isCanvasBrowserOpening(): boolean {
  return canvasBrowserOpening;
}

export function ensureCanvasBrowserOpen(enabled: boolean, subscribed: boolean, port: number | null): void {
  if (!enabled) return;
  if (canvasBrowserOpened) return;
  if (canvasBrowserOpening) return;
  if (subscribed) {
    canvasBrowserOpened = true;
    canvasBrowserOpening = false;
    return;
  }
  // Only a running server can be opened. Starting one here would rebind the
  // canvas to process.cwd() and reload it, dropping in-process work.
  if (port === null) return;
  const publicUrl = `${loopbackBaseUrl(port)}/workbench`;

  canvasBrowserOpening = true;
  if (openUrlInExternalBrowser(publicUrl)) {
    canvasBrowserOpened = true;
    canvasBrowserOpening = false;
    return;
  }
  canvasBrowserOpening = false;
}
