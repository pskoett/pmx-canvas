import { existsSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { canvasState, type CanvasNodeState } from './canvas-state.js';
import {
  buildHtmlSurfaceDocument,
  buildMermaidSurfaceHtml,
  HTML_SURFACE_SANDBOX,
  normalizeSurfaceTheme,
} from './html-surface.js';
import { isPdfFilePath } from './file-content.js';
import { buildCanvasAxSurfaceSnapshot } from './ax-context.js';
import { resolveNodeAxCapabilities } from './ax-interaction.js';
import { isCanvasTheme } from '../shared/themes.js';
import { validateLocalImageFile } from './image-source.js';
import { exportsFolder } from './board-export.js';
import { buildJsonRenderViewerHtml } from '../json-render/server.js';
import type { JsonRenderSpec } from '../json-render/server.js';
import { responseText } from './http-responses.js';
import { mermaidEntryJsInline, surfaceThemeCssInline, resolveWorkspaceArtifactPath } from './canvas-assets.js';
import { surfaceRefusalMessage } from './browser-launcher.js';
function normalizeGraphViewerSpec(
  node: { type: string; data: Record<string, unknown> },
  spec: JsonRenderSpec,
  display: string | null,
): JsonRenderSpec {
  if (node.type !== 'graph') return spec;
  const graphConfig = node.data.graphConfig;
  if (
    display !== 'expanded' &&
    display !== 'site' &&
    graphConfig &&
    typeof graphConfig === 'object' &&
    typeof (graphConfig as Record<string, unknown>).height === 'number'
  ) {
    return spec;
  }
  const chart = spec.elements.chart;
  if (!chart || typeof chart !== 'object') return spec;
  const chartRecord = chart as Record<string, unknown>;
  const props = chartRecord.props;
  if (!props || typeof props !== 'object' || typeof (props as Record<string, unknown>).height !== 'number') return spec;
  const nextProps = { ...(props as Record<string, unknown>) };
  delete nextProps.height;
  return {
    ...spec,
    elements: {
      ...spec.elements,
      chart: {
        ...chartRecord,
        props: nextProps,
      },
    },
  };
}

// ── Node surfaces ("Open as site") ─────────────────────────────
//
// One stable, node-addressable URL — /api/canvas/surface/:nodeId — that serves
// (or redirects to) the exact same rendered surface a node shows in the canvas.
// The in-canvas html iframe points at this URL too, so there is one render path.
//
// Served document types (html / ext-app) carry the same opaque-origin posture as
// frame documents: `Content-Security-Policy: sandbox <tokens>` (no
// allow-same-origin) means author scripts cannot reach the PMX origin even when
// the page is opened top-level in a browser tab. Other types redirect to the
// route that already renders them standalone.

function surfaceHtmlResponse(html: string, sandbox: string): Response {
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `sandbox ${sandbox}`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function surfaceRedirect(target: string): Response {
  return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store' } });
}

// Permit only absolute http(s) URLs and root-relative same-origin paths. Blocks
// `javascript:`/`data:` and protocol-relative `//host` open-redirects.
function isSafeSurfaceRedirect(target: string): boolean {
  if (/^https?:\/\//i.test(target)) return true;
  if (/^\/(?!\/)/.test(target)) return true;
  return false;
}

export function handleNodeSurface(pathname: string, url: URL, projected?: CanvasNodeState): Response {
  const nodeId = decodeURIComponent(pathname.slice('/api/canvas/surface/'.length));
  if (!nodeId) return responseText('Missing node id', 400);
  const node = projected ?? canvasState.getNode(nodeId);
  if (!node) return responseText('Node not found', 404);

  const theme = normalizeSurfaceTheme(url.searchParams.get('theme'));

  if (node.type === 'mermaid') {
    const source = typeof node.data.content === 'string' ? node.data.content : '';
    if (!source.trim()) return responseText('Mermaid node has no content', 404);
    const surfaceTitle = typeof node.data.title === 'string' && node.data.title.trim() ? node.data.title : node.id;
    // Display-only surface: same theme/height plumbing as html nodes, but no AX
    // bridge and no presentation mode — the document is our own wrapper around
    // escaped diagram source, rendered by /canvas/mermaid-entry.js.
    const inlineAssets = url.searchParams.get('inline-assets') === '1';
    const doc = buildHtmlSurfaceDocument(
      buildMermaidSurfaceHtml(
        source,
        inlineAssets ? mermaidEntryJsInline() : null,
        node.data.fit === 'none' ? 'none' : 'contain',
        url.searchParams.get('frameToken') ?? '',
      ),
      {
        theme,
        title: surfaceTitle,
        themeToken: url.searchParams.get('themeToken') ?? undefined,
        // Mermaid reports its natural height itself, before contain scaling.
        // Inline the theme tokens so srcdoc-rendered surfaces (Amp orb portals)
        // are styled without depending on the <link> subresource.
        ...(surfaceThemeCssInline() ? { inlineThemeCss: surfaceThemeCssInline() as string } : {}),
      },
    );
    return surfaceHtmlResponse(doc, HTML_SURFACE_SANDBOX);
  }

  if (node.type === 'html') {
    const html =
      typeof node.data.html === 'string'
        ? node.data.html
        : typeof node.data.content === 'string'
          ? node.data.content
          : '';
    if (!html) return responseText('HTML node has no content', 404);
    const present = url.searchParams.get('present') === '1';
    const axCaps = resolveNodeAxCapabilities(node);
    const axEnabled = axCaps.enabled && axCaps.allowed.length > 0;
    const surfaceTitle = typeof node.data.title === 'string' && node.data.title.trim() ? node.data.title : node.id;
    const doc = buildHtmlSurfaceDocument(html, {
      theme,
      title: surfaceTitle,
      themeToken: url.searchParams.get('themeToken') ?? undefined,
      presentation: present,
      presentationExitToken: url.searchParams.get('presentToken') ?? undefined,
      axBridge: axEnabled,
      axToken: url.searchParams.get('axToken') ?? undefined,
      nodeId: node.id,
      // Seed the read-side bridge with the current AX state (only for AX surfaces).
      ...(axEnabled ? { axState: buildCanvasAxSurfaceSnapshot() } : {}),
      // Content-height reporter nonce (lets an html node grow to fit its content).
      ...(url.searchParams.get('frameToken')
        ? { contentHeightToken: url.searchParams.get('frameToken') as string }
        : {}),
      // Inline the theme tokens so srcdoc-rendered surfaces (Amp orb portals)
      // are styled without depending on the <link> subresource.
      ...(surfaceThemeCssInline() ? { inlineThemeCss: surfaceThemeCssInline() as string } : {}),
    });
    return surfaceHtmlResponse(doc, HTML_SURFACE_SANDBOX);
  }

  if (node.type === 'json-render' || node.type === 'graph') {
    const params = new URLSearchParams({ nodeId, theme });
    if (!projected && url.searchParams.has('visit') && canvasState.activeBoardId) {
      params.set('visit', canvasState.activeBoardId);
    }
    // "Open as site" is a standalone browser tab, so the viewer should fill the
    // viewport (report #65) — distinct from the in-canvas expand overlay, which hits
    // the viewer route directly with display=expanded.
    const display = url.searchParams.get('display');
    params.set('display', display === 'expanded' ? 'expanded' : 'site');
    return surfaceRedirect(`/api/canvas/json-render/view?${params.toString()}`);
  }

  if (node.type === 'mcp-app') {
    // Bundled web artifact — same standalone page the canvas iframe already loads.
    if (node.data.viewerType === 'web-artifact' && typeof node.data.path === 'string' && node.data.path) {
      return surfaceRedirect(`/artifact?path=${encodeURIComponent(node.data.path)}`);
    }
    // URL-backed viewer — hand off to its own origin.
    if (typeof node.data.url === 'string' && isSafeSurfaceRedirect(node.data.url)) {
      return surfaceRedirect(node.data.url);
    }
    // Hosted ext-app (e.g. Excalidraw) is a LIVE MCP-app shell that only renders with
    // the in-canvas AppBridge host; served to a standalone tab it errored with
    // `-32601` (report #61). It is intentionally NOT openable as a site — open such
    // apps externally through their own app, or view them in the canvas. (Kept in sync
    // with canOpenNodeAsSurface in src/shared/surface.ts, which hides the UI control.)
    return responseText(surfaceRefusalMessage(node.type), 404);
  }

  if (node.type === 'webpage') {
    if (typeof node.data.url === 'string' && isSafeSurfaceRedirect(node.data.url)) {
      return surfaceRedirect(node.data.url);
    }
    return responseText('Webpage node has no url', 404);
  }

  return responseText(surfaceRefusalMessage(node.type), 404);
}

// ── Serve image file for image nodes ─────────────────────────
export async function handleCanvasImage(activeWorkspaceRoot: string, pathname: string): Promise<Response> {
  const nodeId = pathname.replace('/api/canvas/image/', '');
  const node = canvasState.getNode(nodeId);
  if (node?.type !== 'image') {
    return responseText('Image node not found', 404);
  }
  const src = (node.data.path as string) || (node.data.src as string) || '';
  if (!src || src.startsWith('data:') || src.startsWith('http')) {
    return responseText('Not a file-based image', 400);
  }
  // Contain the file read to the active workspace. `src` comes from node data,
  // which any unauthenticated local caller can set — without this guard the
  // image route serves arbitrary host files (e.g. ../../etc/passwd).
  const safePath = resolveWorkspaceArtifactPath(activeWorkspaceRoot, src);
  if (!safePath) {
    return responseText('Image path is outside the workspace', 403);
  }
  if (!existsSync(safePath)) {
    return responseText('Image file not found', 404);
  }
  let contentType: string;
  try {
    contentType = validateLocalImageFile(safePath).mimeType;
  } catch (error) {
    return responseText(error instanceof Error ? error.message : 'Invalid image file', 400);
  }
  const data = await readFile(safePath);
  return new Response(data, {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    },
  });
}

// ── Serve a written board export (plan 013) ─────────────────
// Only names the exporter writes, only from the exports folder. The page runs
// its own viewer script, so it is served with an opaque-origin sandbox: it can
// never reach this server's API as the workbench.
const EXPORT_FILE_NAME = /^[a-z0-9-]+-\d{8}T\d{9}Z(?:-\d+)?\.html$/;

export function handleBoardExportFile(url: URL): Response {
  const name = decodeURIComponent(url.pathname.slice('/api/canvas/exports/'.length));
  const folder = exportsFolder();
  if (!folder || !EXPORT_FILE_NAME.test(name)) return responseText('Export not found', 404);
  let path: string;
  try {
    const realFolder = realpathSync(folder);
    path = realpathSync(join(folder, name));
    const rel = relative(realFolder, path);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !statSync(path).isFile()) {
      return responseText('Export not found', 404);
    }
  } catch {
    return responseText('Export not found', 404);
  }
  const download = url.searchParams.get('download') === '1';
  return new Response(Bun.file(path), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

// ── Serve raw bytes for file nodes (PDF viewer, downloads) ───
/**
 * Ceiling for the raw byte route. The route streams via Bun.file, so this is a
 * sanity bound (an embedded PDF viewer is the only consumer), not a memory
 * guard — but it stops a stray multi-GB path from tying up a connection.
 */
const FILE_BYTES_MAX = 100 * 1024 * 1024;

export async function handleCanvasFileBytes(activeWorkspaceRoot: string, url: URL): Promise<Response> {
  const nodeId = url.searchParams.get('nodeId') ?? '';
  if (!nodeId) return responseText('Missing nodeId', 400);
  const node = canvasState.getNode(nodeId);
  if (node?.type !== 'file') {
    return responseText('File node not found', 404);
  }
  const filePath = typeof node.data.path === 'string' ? node.data.path : '';
  if (!filePath) {
    return responseText('File node is not backed by a path', 404);
  }
  // Same containment guard as the image route: `path` comes from node data,
  // which any unauthenticated local caller can set, so an unguarded read here
  // would serve arbitrary host files.
  const safePath = resolveWorkspaceArtifactPath(activeWorkspaceRoot, filePath);
  if (!safePath) {
    return responseText('File path is outside the workspace; the byte route only serves workspace files', 403);
  }
  if (!existsSync(safePath)) {
    return responseText('File not found', 404);
  }
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(safePath);
  } catch {
    return responseText('File not found', 404);
  }
  // Regular files only: a directory would throw EISDIR into a 500, and a FIFO
  // would block the read forever (the server has no request timeout).
  if (!stats.isFile()) {
    return responseText('File path is not a regular file', 400);
  }
  if (stats.size > FILE_BYTES_MAX) {
    return responseText(`File is larger than the ${Math.floor(FILE_BYTES_MAX / 1_000_000)} MB byte-route limit`, 413);
  }
  // Content-Type is derived from the BYTES, never from node.data.mimeType:
  // node data is freely writable by any local caller, and this response is
  // framed same-origin — echoing a caller-chosen `text/html` here would run
  // attacker markup on the canvas origin. PDFs are the only inline-rendered
  // type; everything else is an opaque download. nosniff stops the browser
  // from second-guessing us.
  const contentType = isPdfFilePath(safePath) ? 'application/pdf' : 'application/octet-stream';
  return new Response(Bun.file(safePath), {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': contentType === 'application/pdf' ? 'inline' : 'attachment',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

export async function handleJsonRenderView(url: URL, projected?: CanvasNodeState): Promise<Response> {
  const nodeId = url.searchParams.get('nodeId') ?? '';
  if (!nodeId) return responseText('Missing nodeId', 400);
  const node = projected ?? canvasState.getNode(nodeId);
  if (!node || (node.type !== 'json-render' && node.type !== 'graph')) {
    return responseText('json-render node not found', 404);
  }

  const rawSpec = node.data.spec;
  if (!rawSpec || typeof rawSpec !== 'object') {
    return responseText('json-render spec missing', 404);
  }
  const spec = normalizeGraphViewerSpec(
    { type: node.type, data: node.data },
    rawSpec as { root: string; elements: Record<string, unknown>; state?: Record<string, unknown> },
    url.searchParams.get('display'),
  );

  const themeValue = url.searchParams.get('theme');
  const theme = themeValue === 'dark' || themeValue === 'light' || isCanvasTheme(themeValue) ? themeValue : 'harbor';
  const title = (node.data.title as string) || node.id;
  // Devtools panel is double-gated: the operator must opt in via the env flag
  // AND the request must carry ?devtools=1. Off by default in all normal runs.
  const devtoolsEnabled =
    process.env.PMX_CANVAS_JSON_RENDER_DEVTOOLS === '1' && url.searchParams.get('devtools') === '1';
  const axToken = url.searchParams.get('axToken');
  const axEnabled = resolveNodeAxCapabilities(node).enabled;
  const frameToken = url.searchParams.get('frameToken');
  const displayParam = url.searchParams.get('display');
  const display =
    displayParam === 'expanded' ? ('expanded' as const) : displayParam === 'site' ? ('site' as const) : undefined;
  // A standalone "site" tab fills the viewport; content-fit (grow-to-content for the
  // in-canvas iframe) would fight that, so it's ignored in site mode (#65).
  const fitContent = url.searchParams.get('fit') === 'content' && display !== 'site';
  const html = await buildJsonRenderViewerHtml({
    title,
    spec,
    nodeId,
    stateToken: url.searchParams.get('stateToken') ?? undefined,
    ...(theme ? { theme } : {}),
    ...(display ? { display } : {}),
    ...(devtoolsEnabled ? { devtools: true } : {}),
    ...(axToken ? { axToken } : {}),
    // Seed the read-side AX state (only for AX-enabled nodes) so specs can bind /ax.
    ...(axToken && axEnabled ? { axState: buildCanvasAxSurfaceSnapshot() } : {}),
    // Content-fit: report natural height (charts render intrinsic) so the node grows.
    ...(frameToken ? { frameToken } : {}),
    ...(fitContent ? { fitContent: true } : {}),
  });
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
