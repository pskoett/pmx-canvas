import { randomUUID } from 'node:crypto';
import { refuseStaleWorkbenchWrite, workbenchToken } from './workbench-auth.js';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as marked from 'marked';
import { renderWikiMarkdown, resolveWikiLinks, wikiReferences } from './wiki-links.js';
import { wikiLinksFromData } from '../shared/memory-graph.js';
import { IMAGE_MIME_MAP, canvasState } from './canvas-state.js';
import { buildAxBridge, buildAxStateBridge, buildContentHeightReporter } from './html-surface.js';
import { buildCanvasAxSurfaceSnapshot } from './ax-context.js';
import { resolveNodeAxCapabilities } from './ax-interaction.js';
import { isCanvasTheme } from '../shared/themes.js';
import { IFRAME_PROBE_MESSAGE_SOURCE } from '../shared/iframe-probe.js';
import { responseJson, responseText, readJson, malformedJsonResponse } from './http-responses.js';
function tryParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch (error) {
    console.debug('[workbench] invalid URL', { raw, error });
    return null;
  }
}

export function isMarkdownFile(pathLike: string): boolean {
  return extname(pathLike).toLowerCase() === '.md';
}

export function resolveWorkspaceMarkdownPath(activeWorkspaceRoot: string, pathLike: string): string | null {
  const resolved = resolveWorkspaceArtifactPath(activeWorkspaceRoot, pathLike);
  return resolved && isMarkdownFile(resolved) ? resolved : null;
}

export function resolveWorkspaceArtifactPath(activeWorkspaceRoot: string, pathLike: string): string | null {
  if (!pathLike || typeof pathLike !== 'string') return null;
  try {
    const candidate = resolve(activeWorkspaceRoot, pathLike);
    // Canonicalize the nearest existing ancestor for new files. lstat sees
    // dangling links too, so realpath rejects them rather than following a
    // lexical fallback. Canonicalize the root as well (macOS /tmp is a link).
    let ancestor = candidate;
    while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
      const parent = dirname(ancestor);
      if (parent === ancestor) return null;
      ancestor = parent;
    }
    const resolved = resolve(realpathSync(ancestor), relative(ancestor, candidate));
    const workspaceRel = relative(realpathSync(activeWorkspaceRoot), resolved);
    if (workspaceRel === '..' || workspaceRel.startsWith(`..${sep}`) || isAbsolute(workspaceRel)) return null;
    return resolved;
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toPreferredExcalidrawUrl(raw: string): string {
  const parsed = tryParseUrl(raw);
  if (!parsed) return raw;
  const host = parsed.hostname.toLowerCase();
  if (!host.includes('excalidraw-mcp-app')) return parsed.toString();
  const lowerHash = parsed.hash.toLowerCase();
  const hasPortableState =
    lowerHash.includes('json=') ||
    lowerHash.includes('room=') ||
    parsed.searchParams.has('json') ||
    parsed.searchParams.has('room');
  if (hasPortableState) {
    parsed.protocol = 'https:';
    parsed.hostname = 'excalidraw.com';
  }
  parsed.hash = parsed.hash.replace(/\s+/g, '');
  return parsed.toString();
}

function isExcalidrawUrl(url: string): boolean {
  const parsed = tryParseUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  return host.includes('excalidraw.com') || host.includes('excalidraw-mcp-app');
}

function normalizeMarkdownExternalUrls(markdown: string): string {
  const normalizedLinks = markdown.replace(/https?:\/\/[^\s<>"'`)\]]+/gi, (url) => toPreferredExcalidrawUrl(url));
  return normalizedLinks.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/gi, (full, altRaw: string, urlRaw: string) => {
    const url = toPreferredExcalidrawUrl(urlRaw);
    if (!isExcalidrawUrl(url)) return full;
    const label = (altRaw || 'Open Excalidraw diagram').trim() || 'Open Excalidraw diagram';
    return `> Excalidraw diagram: [${label}](${url})`;
  });
}

// ── Canvas SPA HTML ────────────────────────────────────────────

const CANVAS_ASSET_VERSION = Date.now().toString(36);
const MAX_FRAME_DOCUMENTS = 128;
const MAX_FRAME_DOCUMENT_BYTES = 5 * 1024 * 1024;

export async function readBoundedBody(req: Request, limit: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function attachmentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
const DEFAULT_FRAME_DOCUMENT_SANDBOX = 'allow-scripts';
const SAFE_FRAME_DOCUMENT_SANDBOX_TOKENS = new Set([
  'allow-downloads',
  'allow-forms',
  'allow-modals',
  'allow-orientation-lock',
  'allow-pointer-lock',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-presentation',
  'allow-scripts',
  'allow-storage-access-by-user-activation',
]);
const frameDocuments = new Map<string, { html: string; sandbox: string }>();

export function canvasSpaHtml(url: URL, personalBox = false): string {
  const requestedTheme = url.searchParams.get('theme');
  const theme = isCanvasTheme(requestedTheme) ? requestedTheme : canvasState.theme;
  return `<!doctype html>
<html lang="en" data-theme="${theme}"${personalBox ? ' data-personal-box' : ''}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PMX Canvas</title>
  ${requestedTheme === 'auto' ? `<script>document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: light)').matches ? 'daylight' : 'harbor';</script>` : ''}
  <link rel="icon" type="image/svg+xml" href="/favicon.svg?v=focus-field" />
  <link rel="alternate icon" href="/favicon.ico?v=focus-field" sizes="any" />
  <style>
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      background: var(--c-bg);
      color: var(--c-text);
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    body { overflow: hidden; }
    #app { width: 100%; height: 100%; }
    #canvasBootstrap {
      position: fixed;
      inset: 0;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--c-bg);
      z-index: 9999;
    }
    #canvasBootstrap.ready { display: none; }
    .canvas-bootstrap-card {
      width: min(480px, 100%);
      padding: 22px 24px;
      border-radius: 18px;
      border: 1px solid var(--c-line);
      background: var(--c-panel);
      box-shadow: var(--e-2);
    }
    .canvas-bootstrap-card strong {
      display: block;
      font-size: 18px;
      line-height: 1.2;
      margin-bottom: 8px;
    }
    .canvas-bootstrap-card p {
      margin: 0;
      color: var(--c-text-soft);
      line-height: 1.5;
      font-size: 14px;
    }
    .canvas-bootstrap-actions {
      display: flex;
      gap: 12px;
      margin-top: 18px;
    }
    .canvas-bootstrap-actions button {
      border: 0;
      border-radius: 999px;
      padding: 10px 16px;
      font: inherit;
      cursor: pointer;
      background: var(--c-panel-soft);
      color: var(--c-text);
    }
  </style>
  <link rel="stylesheet" href="/canvas/global.css?v=${CANVAS_ASSET_VERSION}" />
</head>
<body>
  <div id="canvasBootstrap">
    <div class="canvas-bootstrap-card">
      <strong>Opening PMX Canvas</strong>
      <p id="canvasBootstrapCopy">Loading the shared PMX workbench...</p>
      <div class="canvas-bootstrap-actions" id="canvasBootstrapActions" hidden>
        <button type="button" onclick="window.location.reload()">Reload canvas</button>
      </div>
    </div>
  </div>
  <div id="app"></div>
  <script>
    (function () {
      var bootstrap = document.getElementById('canvasBootstrap');
      var copy = document.getElementById('canvasBootstrapCopy');
      var actions = document.getElementById('canvasBootstrapActions');
      window.__pmxCanvasBootstrapReady = function () {
        if (!bootstrap) return;
        bootstrap.classList.add('ready');
      };
      window.addEventListener('error', function (event) {
        if (!bootstrap || !copy || !actions) return;
        copy.textContent = event && event.message
          ? 'PMX Canvas hit a browser error while loading: ' + event.message
          : 'PMX Canvas hit a browser error while loading.';
        actions.hidden = false;
      });
      var showNotBooted = function () {
        if (!bootstrap || !copy || !actions) return;
        if (bootstrap.classList.contains('ready')) return;
        copy.textContent = 'PMX Canvas did not finish booting. Reload the canvas or restart the server.';
        actions.hidden = false;
      };
      var bootDeadline = setTimeout(showNotBooted, 4000);
      // The client dispatches this when the SSE watchdog falls back to the
      // polling transport mid-boot (buffering proxies): restart the deadline
      // instead of alarming while the fallback is already recovering.
      window.addEventListener('pmx-canvas-boot-extend', function () {
        if (!bootstrap || bootstrap.classList.contains('ready')) return;
        clearTimeout(bootDeadline);
        if (copy) copy.textContent = 'Live stream blocked by a proxy — switching to polling...';
        if (actions) actions.hidden = true;
        bootDeadline = setTimeout(showNotBooted, 8000);
      });
    })();
  </script>
  ${
    // Amp orb services run with AMP_ORB=1. The portal's nested-iframe embed
    // blocks src-URL child iframes, and the runtime probe is unreliable there
    // (a tiny probe iframe can load even though node-sized ones will not), so
    // the client needs to KNOW it is in an orb and force srcdoc mode directly
    // (see src/client/state/iframe-mode.ts).
    process.env.AMP_ORB ? '<script>window.__PMX_AMP_ORB = true;</script>' : ''
  }
  <script>window.__PMX_BOOT_SERVER_VERSION = ${JSON.stringify(serverPackageVersion())};</script>
  <script>window.__PMX_BOOT_BUNDLE_STAMP = ${JSON.stringify(canvasBundleStamp())};</script>
  <script>window.__PMX_WORKBENCH_TOKEN = ${JSON.stringify(workbenchToken)};</script>
  <script type="module" src="/canvas/index.js?v=${CANVAS_ASSET_VERSION}"></script>
</body>
</html>`;
}

/**
 * Identity of the SERVED client bundle, read once per process: a tab whose
 * boot stamp differs from the live server's reloads itself on (re)connect.
 */
let _bundleStamp: string | null = null;
export function canvasBundleStamp(): string {
  if (_bundleStamp !== null) return _bundleStamp;
  try {
    const stat = statSync(join(resolveCanvasBundleDir(), 'index.js'));
    _bundleStamp = `${Math.round(stat.mtimeMs)}-${stat.size}`;
  } catch {
    _bundleStamp = 'unknown';
  }
  return _bundleStamp;
}

const CANVAS_STATIC_MIME: Record<string, string> = {
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

const CANVAS_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#081524"/>
  <rect x="8"  y="8"  width="48" height="48" rx="7" fill="none" stroke="#4BBCFF" stroke-width="2.2" opacity="0.35"/>
  <rect x="16" y="16" width="32" height="32" rx="5" fill="none" stroke="#4BBCFF" stroke-width="2.2" opacity="0.6"/>
  <rect x="24" y="24" width="16" height="16" rx="3" fill="none" stroke="#4BBCFF" stroke-width="2.2"/>
  <rect x="29" y="29" width="6"  height="6"  rx="1" fill="#4BBCFF"/>
</svg>`;

// Resolve canvas bundle directory — uses PMX_CANVAS_DIST env or fallback chain.
let _canvasBundleDir: string | null = null;

function resolveCanvasBundleDir(): string {
  if (_canvasBundleDir) return _canvasBundleDir;

  const candidates: string[] = [];
  const explicitBundleDir = process.env.PMX_CANVAS_DIST?.trim();

  if (explicitBundleDir) {
    candidates.push(resolve(explicitBundleDir));
  }

  // Adjacent to built module: dist/canvas/ when running dist/index.js
  candidates.push(resolve(import.meta.dir, 'canvas'));

  // Installed package layout: node_modules/pmx-canvas/dist/canvas/
  candidates.push(resolve(import.meta.dir, '..', '..', 'dist', 'canvas'));

  // cwd-based: works when cwd is the repo root
  candidates.push(resolve(process.cwd(), 'dist', 'canvas'));

  for (const dir of candidates) {
    if (existsSync(resolve(dir, 'index.js'))) {
      _canvasBundleDir = dir;
      return dir;
    }
  }

  // Fallback: last candidate
  const fallback = candidates[candidates.length - 1];
  _canvasBundleDir = fallback;
  return fallback;
}

// Memoized surface-theme.css content for inlining into HTML surface documents
// (srcdoc-rendered surfaces in nested-iframe hosts may fail to load the <link>
// subresource, leaving them unstyled — dark-on-dark reads as blank). Read from
// the same bundle root that serves /canvas/surface-theme.css; null keeps the
// <link> fallback when the asset is missing (e.g. an unbuilt dev tree).
let _surfaceThemeCss: string | null | undefined;
let _mermaidEntryJs: string | null | undefined;
export function mermaidEntryJsInline(): string | null {
  if (_mermaidEntryJs !== undefined) return _mermaidEntryJs;
  try {
    _mermaidEntryJs = readFileSync(resolve(resolveCanvasBundleDir(), 'mermaid-entry.js'), 'utf-8');
  } catch {
    _mermaidEntryJs = null;
  }
  return _mermaidEntryJs;
}

export function surfaceThemeCssInline(): string | null {
  if (_surfaceThemeCss !== undefined) return _surfaceThemeCss;
  try {
    _surfaceThemeCss = readFileSync(resolve(resolveCanvasBundleDir(), 'surface-theme.css'), 'utf-8');
  } catch {
    _surfaceThemeCss = null;
  }
  return _surfaceThemeCss;
}

/**
 * Containment check for bundle-asset serving. Separator-agnostic: on Windows,
 * `resolve()` returns backslash paths, so comparing against a `${dir}/` template
 * rejected every asset — /canvas/index.js 404'd and the SPA never booted (the
 * 0.3.1 Windows report). Normalizing both sides keeps the check exact on POSIX
 * and correct on win32, and testable with win32-shaped fixtures on any host.
 */
export function isCanvasBundlePath(distPath: string, bundleDir: string): boolean {
  const normalize = (value: string) => value.replaceAll('\\', '/');
  const dir = normalize(bundleDir).replace(/\/+$/, '');
  return normalize(distPath).startsWith(`${dir}/`);
}

export function serveCanvasStatic(pathname: string): Response | null {
  const fileName = pathname.slice('/canvas/'.length);
  if (!fileName || fileName.includes('..') || fileName.startsWith('/')) return null;

  const bundleDir = resolveCanvasBundleDir();
  const distPath = resolve(bundleDir, fileName);
  if (!isCanvasBundlePath(distPath, bundleDir)) return null;
  if (existsSync(distPath)) {
    const ext = extname(fileName);
    return new Response(readFileSync(distPath), {
      headers: {
        'Content-Type': CANVAS_STATIC_MIME[ext] ?? 'application/octet-stream',
        'Cache-Control': 'public, max-age=300',
      },
    });
  }
  return null;
}

export function serveCanvasFavicon(): Response {
  return new Response(CANVAS_FAVICON_SVG, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

// ── Canvas REST handlers ──────────────────────────────────────

function normalizeFrameDocumentSandbox(value: unknown): string | null {
  if (value === undefined || value === null) return DEFAULT_FRAME_DOCUMENT_SANDBOX;
  if (typeof value !== 'string') return null;
  const tokens = value.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return DEFAULT_FRAME_DOCUMENT_SANDBOX;
  const uniqueTokens: string[] = [];
  for (const token of tokens) {
    if (!SAFE_FRAME_DOCUMENT_SANDBOX_TOKENS.has(token)) return null;
    if (!uniqueTokens.includes(token)) uniqueTokens.push(token);
  }
  return uniqueTokens.join(' ');
}

function addFrameDocument(html: string, sandbox: string): string {
  const id = randomUUID();
  frameDocuments.set(id, { html, sandbox });
  while (frameDocuments.size > MAX_FRAME_DOCUMENTS) {
    const firstKey = frameDocuments.keys().next().value;
    if (typeof firstKey !== 'string') break;
    frameDocuments.delete(firstKey);
  }
  return `/api/canvas/frame-documents/${id}`;
}

export async function handleCreateFrameDocument(req: Request): Promise<Response> {
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  const html = body.html;
  if (typeof html !== 'string' || !html) {
    return responseJson({ ok: false, error: 'Frame document requires non-empty html.' }, 400);
  }
  if (new TextEncoder().encode(html).byteLength > MAX_FRAME_DOCUMENT_BYTES) {
    return responseJson({ ok: false, error: 'Frame document is too large.' }, 413);
  }
  const sandbox = normalizeFrameDocumentSandbox(body.sandbox);
  if (!sandbox) {
    return responseJson({ ok: false, error: 'Frame document sandbox contains unsupported tokens.' }, 400);
  }
  return responseJson({ ok: true, url: addFrameDocument(html, sandbox) });
}

export function handleFrameDocument(pathname: string): Response {
  const id = decodeURIComponent(pathname.slice('/api/canvas/frame-documents/'.length));
  const document = frameDocuments.get(id);
  if (!document) return responseText('Frame document not found.', 404);
  return new Response(document.html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `sandbox ${document.sandbox}`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// Tiny always-200 document the client loads in a hidden iframe at boot to learn
// whether this embedding context loads iframes from src URLs at all — nested
// iframe hosts like the Amp orb portal block them, and the client then falls
// back to fetch() + srcdoc surfaces (see src/client/state/iframe-mode.ts).
export function handleIframeProbe(): Response {
  // The postMessage handshake IS the probe signal: hosts that block sub-frame
  // requests (the Claude Code desktop browser) still fire `load` on the error
  // page they commit, so only this document actually executing proves that
  // src-URL iframes work (see src/client/state/iframe-mode.ts).
  return new Response(
    `<!doctype html><title>pmx-canvas iframe probe</title><script>parent.postMessage({ source: ${JSON.stringify(
      IFRAME_PROBE_MESSAGE_SOURCE,
    )} }, "*")</script>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': 'sandbox allow-scripts',
      },
    },
  );
}

// Resolved from the sibling package.json so it stays accurate through bunx,
// global npm installs, and repo-local runs — same mechanism as --version in
// src/cli/index.ts and the MCP server. Memoized: /health is polled.
let cachedPackageVersion: string | null = null;
export function serverPackageVersion(): string {
  if (cachedPackageVersion !== null) return cachedPackageVersion;
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')) as {
      version?: string;
    };
    cachedPackageVersion = pkg.version ?? 'unknown';
  } catch {
    cachedPackageVersion = 'unknown';
  }
  return cachedPackageVersion;
}

export function handleArtifactView(activeWorkspaceRoot: string, url: URL): Response {
  const pathLike = url.searchParams.get('path') ?? '';
  const safePath = resolveWorkspaceArtifactPath(activeWorkspaceRoot, pathLike);
  if (!safePath) return responseText('Invalid artifact path', 400);
  if (!existsSync(safePath)) return responseText('Artifact not found', 404);

  const stat = statSync(safePath);
  if (!stat.isFile()) return responseText('Not a file', 400);

  const ext = extname(safePath).toLowerCase();
  const imageExt = ext.replace(/^\./, '');
  if (IMAGE_MIME_MAP[imageExt]) {
    const data = readFileSync(safePath);
    return new Response(data, {
      headers: {
        'Content-Type': IMAGE_MIME_MAP[imageExt],
        'Cache-Control': 'no-store',
      },
    });
  }

  if (ext === '.html' || ext === '.htm') {
    let content = readFileSync(safePath, 'utf-8');
    // AX bridge for web-artifacts (same opaque-origin postMessage bridge as html
    // surfaces — a sandboxed artifact can't fetch the API directly). The viewer
    // appends axToken + axNodeId only for AX-enabled artifacts; the server still
    // re-validates every interaction.
    const axToken = url.searchParams.get('axToken');
    const axNodeId = url.searchParams.get('axNodeId');
    if (axToken && axNodeId) {
      const node = canvasState.getNode(axNodeId);
      if (node && resolveNodeAxCapabilities(node).enabled) {
        const safeToken = axToken.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
        // Use the canonical node.id (server-generated [a-z0-9-]) rather than the raw
        // query param so nothing untrusted reaches the inline bridge script.
        const safeNodeId = node.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
        const stateJson = JSON.stringify(buildCanvasAxSurfaceSnapshot()).replace(/</g, '\\u003c');
        const bridge = `${buildAxBridge(safeToken, safeNodeId)}${buildAxStateBridge(safeToken, stateJson)}`;
        content = content.includes('</head>') ? content.replace('</head>', `${bridge}</head>`) : `${bridge}${content}`;
      }
    }
    // Content-height reporter so a web-artifact node grows to fit its app (#48).
    const frameToken = url.searchParams.get('frameToken');
    if (frameToken) {
      const reporter = buildContentHeightReporter(frameToken.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80));
      content = content.includes('</head>')
        ? content.replace('</head>', `${reporter}</head>`)
        : `${reporter}${content}`;
    }
    return new Response(content, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const content = readFileSync(safePath, 'utf-8');
  const title = basename(safePath);
  const relPath = relative(activeWorkspaceRoot, safePath) || title;
  const body =
    ext === '.md'
      ? `<article class="markdown-body">${marked.parse(content) as string}</article>`
      : `<pre class="artifact-code"><code>${escapeHtml(content)}</code></pre>`;

  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · PMX Artifact</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #081524;
      --panel: #111a2d;
      --line: rgba(110, 140, 190, 0.22);
      --text: #d9e2f2;
      --muted: #9da8bd;
      --accent: #46b6ff;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background:
        radial-gradient(circle at top left, rgba(62, 134, 255, 0.12), transparent 26%),
        radial-gradient(circle at bottom right, rgba(0, 214, 201, 0.08), transparent 24%),
        var(--bg);
      color: var(--text);
      font: 15px/1.6 ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .shell {
      max-width: 1120px;
      margin: 0 auto;
      padding: 32px 20px 48px;
    }
    .header {
      margin-bottom: 20px;
      padding: 16px 18px;
      border: 1px solid var(--line);
      border-radius: 16px;
      background: rgba(17, 26, 45, 0.92);
      backdrop-filter: blur(8px);
    }
    .title {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
    }
    .path {
      margin-top: 4px;
      color: var(--muted);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
    }
    .panel {
      border: 1px solid var(--line);
      border-radius: 18px;
      background: rgba(17, 26, 45, 0.94);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28);
      overflow: hidden;
    }
    .artifact-code, .markdown-body {
      margin: 0;
      padding: 24px;
    }
    .artifact-code {
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
      font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .markdown-body :first-child { margin-top: 0; }
    .markdown-body :last-child { margin-bottom: 0; }
    .markdown-body pre {
      overflow: auto;
      padding: 14px;
      border-radius: 12px;
      background: rgba(4, 10, 20, 0.88);
      border: 1px solid var(--line);
    }
    .markdown-body code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.95em;
    }
    .markdown-body a { color: var(--accent); }
    .markdown-body blockquote {
      margin: 0;
      padding-left: 16px;
      border-left: 3px solid rgba(70, 182, 255, 0.45);
      color: var(--muted);
    }
  </style>
</head>
<body>
  <main class="shell">
    <header class="header">
      <h1 class="title">${escapeHtml(title)}</h1>
      <div class="path">${escapeHtml(relPath)}</div>
    </header>
    <section class="panel">${body}</section>
  </main>
</body>
</html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}

export function handleRead(activeWorkspaceRoot: string, pathLike: string): Response {
  const safePath = resolveWorkspaceMarkdownPath(activeWorkspaceRoot, pathLike);
  if (!safePath) return responseText('Invalid path', 400);
  if (!existsSync(safePath)) return responseText('File not found', 404);
  const stat = statSync(safePath);
  if (!stat.isFile()) return responseText('Not a file', 400);
  if (stat.size > MAX_FRAME_DOCUMENT_BYTES) return responseText('Markdown file is too large', 413);
  const content = readFileSync(safePath, 'utf-8');
  return responseJson({
    path: safePath,
    title: basename(safePath),
    content,
    updatedAt: new Date(stat.mtimeMs).toISOString(),
  });
}

export async function handleSave(activeWorkspaceRoot: string, req: Request): Promise<Response> {
  const staleWrite = refuseStaleWorkbenchWrite(req);
  if (staleWrite) return staleWrite;
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  const pathLike = typeof body.path === 'string' ? body.path : '';
  const safePath = resolveWorkspaceMarkdownPath(activeWorkspaceRoot, pathLike);
  if (!safePath) return responseText('Invalid path', 400);

  const content = typeof body.content === 'string' ? body.content : '';
  if (existsSync(safePath) && !statSync(safePath).isFile()) return responseText('Not a file', 400);
  if (Buffer.byteLength(content) > MAX_FRAME_DOCUMENT_BYTES) return responseText('Markdown file is too large', 413);
  const normalized = content.replace(/\r\n?/g, '\n');
  writeFileSync(safePath, normalized, 'utf-8');
  return responseJson({
    ok: true,
    path: safePath,
    updatedAt: new Date().toISOString(),
  });
}

export async function handleRender(req: Request): Promise<Response> {
  const body = await readJson(req);
  if (body === null) return malformedJsonResponse();
  if (body.expectedBoardId !== undefined && body.expectedBoardId !== canvasState.activeBoardId) {
    return responseJson({ ok: false, error: 'The active board changed. Refresh before retrying this action.' }, 409);
  }
  const markdown = typeof body.markdown === 'string' ? body.markdown : '';
  const node = typeof body.nodeId === 'string' ? canvasState.getNode(body.nodeId) : undefined;
  const previous = node?.type === 'markdown' ? wikiLinksFromData(node.data) : [];
  // The editor sends its draft through this same endpoint. Only changed/unsaved
  // text may resolve titles; persisted text must replay even unresolved bindings.
  const persisted = node?.type === 'markdown' && node.data.content === markdown;
  let links = previous;
  if (!persisted) {
    const initializedRefs =
      node?.type === 'markdown' && node.data.wikiLinks !== undefined && typeof node.data.content === 'string'
        ? wikiReferences(node.data.content)
        : [];
    const refs = wikiReferences(markdown).filter(
      (ref) => !initializedRefs.includes(ref) || previous.some((link) => link.ref === ref),
    );
    const needsResolution = refs.some((ref) => !previous.some((link) => link.ref === ref && link.target));
    const catalog = needsResolution ? canvasState.wikiCatalog() : [];
    links = refs.map((ref) => resolveWikiLinks(`[[${ref}]]`, previous, catalog)[0]);
  }
  const targets = new Map<string, ReturnType<typeof canvasState.readBoard>>();
  const html = renderWikiMarkdown(normalizeMarkdownExternalUrls(markdown), links, (target) => {
    if (!targets.has(target.boardId)) targets.set(target.boardId, canvasState.readBoard(target.boardId, false));
    const board = targets.get(target.boardId);
    return !!board && (!target.cardId || board.layout.nodes.some((card) => card.id === target.cardId));
  });
  return responseJson({ html });
}

export function clearFrameDocuments() {
  frameDocuments.clear();
}
