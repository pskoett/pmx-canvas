/**
 * Static board export (plan 013, vision move 11): one self-contained HTML file
 * of one board — read-only, pan / zoom / expand, no server. The first step to
 * sharing, so the owner sees what leaves the machine (`previewBoardExport`)
 * before the file is written.
 *
 * Card bodies are rendered here as escaped HTML. Anything that runs code (html
 * cards, charts, diagrams, built apps) goes into a sandboxed iframe with no
 * same-origin, exactly as on the canvas. The chart and diagram viewer bundles
 * are stored once in the file and spliced into each iframe at open time.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Marked, Renderer, type RendererThis, type Tokens } from 'marked';
import { isWorkCardState, WORK_CARD_STATES } from '../shared/ax-kinds.js';
import { canvasThemeScheme, normalizeCanvasThemeName, type CanvasThemeName } from '../shared/themes.js';
import { delimiterForPath, parseDelimitedText } from '../shared/delimited-text.js';
import { buildJsonRenderViewerHtml, escapeInlineScriptSource, readJsonRenderBundle } from '../json-render/server.js';
import type { JsonRenderSpec } from '../json-render/server.js';
import { getCanvasNodeTitle } from './canvas-serialization.js';
import { canvasState, PMX_CANVAS_DIR, type CanvasEdge, type CanvasNodeState } from './canvas-state.js';
import type { CanvasAnnotation } from './canvas-types.js';
import { buildHtmlSurfaceDocument, buildMermaidSurfaceHtml } from './html-surface.js';
import { validateLocalImageFile } from './image-source.js';

const JR_JS = '__PMX_EXPORT_JSONRENDER_JS__';
const JR_CSS = '__PMX_EXPORT_JSONRENDER_CSS__';
const MERMAID_SRC = '__PMX_EXPORT_MERMAID_SRC__';
const MAX_FILE_BYTES = 1024 * 1024;

export interface ExportManifest {
  boardId: string;
  boardName: string;
  cards: number;
  connections: number;
  /** Cards shown in sandboxed frames: html, charts, diagrams, built apps. */
  frames: number;
  placeholders: Array<{ nodeId: string; title: string; reason: string }>;
  files: Array<{ nodeId: string; path: string; included: boolean }>;
  attachments: Array<{ nodeId: string; name: string }>;
  sourceDerivedCards: Array<{ nodeId: string; included: boolean }>;
  embeddedImages: number;
  /** Web images the file loads when opened. */
  remoteImages: string[];
  /** Navigable links present in markdown and webpage cards. */
  links: string[];
  /** Statically visible network destinations in sandboxed HTML frames. */
  frameNetworkDestinations: string[];
  /** Scripts in embedded frames can make requests that static inspection cannot enumerate. */
  embeddedCodeCanAccessNetwork: boolean;
  includeFiles: boolean;
}

interface ExportCard {
  id: string;
  kind: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  group?: true;
  heading?: true;
  html?: string;
  frame?: string;
}

interface Collected {
  manifest: ExportManifest;
  cards: ExportCard[];
  edges: CanvasEdge[];
  theme: CanvasThemeName;
  needsJsonRender: boolean;
  needsMermaid: boolean;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const isSafeLink = (href: string): boolean => /^(https?:|mailto:|#)/i.test(href.trim());

function createMarkdown(remoteImages: Set<string>, links: Set<string>): Marked {
  return new Marked({
    renderer: {
      // Raw HTML in a card is shown as text: the export's own page must run no author script.
      html({ text: raw }: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(raw);
      },
      table(this: RendererThis, token: Tokens.Table) {
        return tableScroll(Renderer.prototype.table.call(this, token));
      },
      link(this: RendererThis, { href, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens);
        if (/^https?:/i.test(href)) links.add(href);
        return isSafeLink(href)
          ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`
          : inner;
      },
      image({ href, text: alt }: Tokens.Image) {
        if (/^https?:/i.test(href)) {
          remoteImages.add(href);
          return `<img src="${escapeHtml(href)}" alt="${escapeHtml(alt)}" referrerpolicy="no-referrer">`;
        }
        if (/^data:image\//i.test(href)) return `<img src="${escapeHtml(href)}" alt="${escapeHtml(alt)}">`;
        return escapeHtml(alt);
      },
    },
  });
}

function collectFrameNetworkDestinations(html: string, destinations: Set<string>): void {
  const patterns = [
    /\b(?:src|href|action|poster)\s*=\s*["'](https?:\/\/[^"']+)["']/gi,
    /\burl\(\s*["']?(https?:\/\/[^)'"\s]+)["']?\s*\)/gi,
  ];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) destinations.add(match[1]);
  }
}

function ownedArtifactHtml(path: string): string | null {
  try {
    const artifactRoot = realpathSync(resolve(canvasState.workspaceRoot, PMX_CANVAS_DIR, 'artifacts'));
    const candidate = realpathSync(resolve(path));
    const rel = relative(artifactRoot, candidate);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    const stat = statSync(candidate);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    return readFileSync(candidate, 'utf-8');
  } catch {
    return null;
  }
}

function pre(value: string, className = ''): string {
  return `<pre class="${className}">${escapeHtml(value)}</pre>`;
}

function tableScroll(html: string): string {
  return `<div class="table-scroll" role="region" aria-label="Table" tabindex="0">${html}</div>`;
}

function fileBody(value: string, name: string): string {
  const delimiter = delimiterForPath(name);
  if (delimiter) {
    const table = parseDelimitedText(value, delimiter);
    if (table.header.length > 1) {
      // Match the workbench's bounded table preview without losing the remainder.
      const preview = table.rows.slice(0, 500);
      const html = `<table><thead><tr>${table.header.map((cell) => `<th scope="col">${escapeHtml(cell)}</th>`).join('')}</tr></thead><tbody>${preview.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      return `${tableScroll(html)}${table.rows.length > preview.length ? `<details><summary>Showing 500 of ${table.rows.length} rows — full text</summary>${pre(value, 'code')}</details>` : ''}`;
    }
  }
  return pre(value, 'code');
}

function rows(entries: Array<[string, unknown]>): string {
  const cells = entries
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(
      ([key, value]) =>
        `<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(typeof value === 'string' ? value : JSON.stringify(value))}</td></tr>`,
    );
  return cells.length ? `<table class="kv">${cells.join('')}</table>` : '';
}

function canvasBundleDir(): string {
  const candidates = [join(import.meta.dir, '..', '..', 'dist', 'canvas'), join(process.cwd(), 'dist', 'canvas')];
  return candidates.find((dir) => existsSync(join(dir, 'surface-theme.css'))) ?? candidates[0];
}

function readAsset(name: string): string {
  const path = join(canvasBundleDir(), name);
  return existsSync(path) ? readFileSync(path, 'utf-8') : '';
}

function imageDataUri(path: string): string | null {
  try {
    const { mimeType } = validateLocalImageFile(path);
    return `data:${mimeType};base64,${readFileSync(path).toString('base64')}`;
  } catch {
    return null;
  }
}

function fileText(node: CanvasNodeState, path: string): string | null {
  if (node.data.binary === true) return null;
  if (typeof node.data.fileContent === 'string') return node.data.fileContent;
  try {
    if (!statSync(path).isFile() || statSync(path).size > MAX_FILE_BYTES) return null;
    return readFileSync(path, 'utf-8');
  } catch {
    return null;
  }
}

async function collect(
  boardId: string,
  includeFiles: boolean,
  withFrames: boolean,
  includeDerivedText = false,
  read: {
    board: { name: string };
    state: { nodes: CanvasNodeState[]; edges: CanvasEdge[]; theme?: CanvasThemeName };
  } | null = canvasState.readBoard(boardId),
): Promise<Collected | null> {
  if (!read) return null;
  const { board, state } = read;
  const theme = normalizeCanvasThemeName(state.theme ?? canvasState.theme);
  const remoteImages = new Set<string>();
  const links = new Set<string>();
  const frameNetworkDestinations = new Set<string>();
  const markdown = createMarkdown(remoteImages, links);
  const manifest: ExportManifest = {
    boardId,
    boardName: board.name,
    cards: 0,
    connections: state.edges.length,
    frames: 0,
    placeholders: [],
    files: [],
    attachments: [],
    sourceDerivedCards: [],
    embeddedImages: 0,
    remoteImages: [],
    links: [],
    frameNetworkDestinations: [],
    embeddedCodeCanAccessNetwork: false,
    includeFiles,
  };
  const cards: ExportCard[] = [];
  let needsJsonRender = false;
  let needsMermaid = false;
  const themeCss = withFrames ? readAsset('surface-theme.css') : '';

  for (const node of state.nodes) {
    const title = node.type === 'board' ? 'Linked board' : (getCanvasNodeTitle(node) ?? node.type);
    const card: ExportCard = {
      id: node.id,
      kind: node.type,
      title,
      x: node.position.x,
      y: node.position.y,
      w: node.size.width,
      h: node.size.height,
    };
    const data = node.data;
    const placeholder = (reason: string) => {
      manifest.placeholders.push({ nodeId: node.id, title: card.title, reason });
      card.html = `<div class="placeholder">${escapeHtml(reason)}</div>`;
    };

    if (data.source && typeof data.source === 'object' && 'attachmentId' in data.source) {
      manifest.sourceDerivedCards.push({ nodeId: node.id, included: includeDerivedText });
      if (!includeDerivedText) {
        card.title = 'Imported document content';
        placeholder('Imported document text excluded.');
        manifest.cards += 1;
        cards.push(card);
        continue;
      }
    }
    if (typeof data.attachmentId === 'string') {
      manifest.attachments.push({ nodeId: node.id, name: title });
      placeholder('Original attachment is not included in this export.');
      manifest.cards += 1;
      cards.push(card);
      continue;
    }
    switch (node.type) {
      case 'board':
        placeholder('Linked board is not included in this export.');
        break;
      case 'group':
        card.group = true;
        break;
      case 'markdown':
        if (data.display === 'heading') card.heading = true;
        card.html = `<div class="md">${await markdown.parse(text(data.content))}</div>`;
        break;
      case 'status':
        if (typeof data.workItemId === 'string' && data.liveWorkAvailable === false) {
          placeholder('Task unavailable. The linked task is no longer on this board.');
          break;
        }
        card.html = isWorkCardState(data.workState)
          ? rows([
              ['Task view', typeof data.workItemId === 'string' ? 'Read-only snapshot of linked task' : undefined],
              ['Task source', typeof data.workItemId === 'string' ? data.liveWorkSource : undefined],
              ['Work state', WORK_CARD_STATES[data.workState].label],
              ['Detail', data.detail],
              ['Progress', typeof data.progress === 'number' ? `${data.progress}%` : undefined],
            ])
          : rows([
              ['Phase', text(data.phase).trim() || text(data.content).trim() || text(data.status).trim() || 'idle'],
              ['Message', data.message],
              ['Detail', data.detail],
              ['Active tool', data.activeTool],
            ]);
        break;
      case 'context': {
        const items = Array.isArray(data.cards) ? (data.cards as Array<Record<string, unknown>>) : [];
        card.html = `${rows([
          ['Tokens', data.currentTokens],
          ['Token limit', data.tokenLimit],
          ['Messages', data.messagesLength],
        ])}${
          items.length
            ? `<ul class="list">${items.map((item) => `<li><strong>${escapeHtml(text(item.title) || text(item.label))}</strong><p>${escapeHtml(text(item.summary))}</p></li>`).join('')}</ul>`
            : `<p class="prose">${escapeHtml(text(data.content) || text(data.rendered).replace(/<[^>]+>/g, ' '))}</p>`
        }`;
        break;
      }
      case 'ledger':
        card.html = `${text(data.content) ? pre(text(data.content).replaceAll('\\n', '\n')) : ''}${rows(
          Object.entries(data).filter(
            ([key]) => !['title', 'content', '__type', 'strictSize', 'arrangeLocked'].includes(key),
          ),
        )}`;
        break;
      case 'trace':
        card.html = rows([
          ['Tool', text(data.toolName) || title],
          ['Status', text(data.status) || 'running'],
          ['Duration', data.duration],
          ['Result', text(data.resultSummary) || text(data.content)],
          ['Error', data.error],
        ]);
        break;
      case 'diff':
        card.html = `<pre class="diff">${text(data.content)
          .split('\n')
          .map((line) => {
            const cls = line.startsWith('+')
              ? 'add'
              : line.startsWith('-')
                ? 'del'
                : line.startsWith('@@')
                  ? 'hunk'
                  : '';
            return `<span class="${cls}">${escapeHtml(line)}</span>`;
          })
          .join('\n')}</pre>`;
        break;
      case 'prompt':
        card.html = `<div class="prose">${escapeHtml(text(data.text))}</div>`;
        break;
      case 'response':
        card.html = `<div class="md">${await markdown.parse(text(data.content))}</div>`;
        break;
      case 'webpage': {
        const url = text(data.url);
        if (/^https?:/i.test(url)) links.add(url);
        card.html = `${url && isSafeLink(url) ? `<p><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></p>` : ''}${
          text(data.description) ? `<p>${escapeHtml(text(data.description))}</p>` : ''
        }${text(data.excerpt) ? `<p class="dim">${escapeHtml(text(data.excerpt))}</p>` : ''}`;
        break;
      }
      case 'image': {
        const src = text(data.src);
        const alt = text(data.alt) || title;
        let img = '';
        if (/^data:image\//i.test(src)) img = src;
        else if (/^https?:/i.test(src)) {
          remoteImages.add(src);
          img = src;
        } else if (src) {
          img = imageDataUri(src) ?? '';
          if (img) manifest.embeddedImages += 1;
        }
        card.html = img
          ? `<figure class="image-figure"><img class="image" src="${escapeHtml(img)}" alt="${escapeHtml(alt)}" referrerpolicy="no-referrer">${
              text(data.caption) ? `<figcaption class="dim">${escapeHtml(text(data.caption))}</figcaption>` : ''
            }</figure>`
          : `<div class="placeholder">Image not available: ${escapeHtml(src)}</div>`;
        break;
      }
      case 'file': {
        const path = text(data.path);
        if (!path) {
          // Inline content the board itself holds, not a file on disk.
          card.html = fileBody(text(data.fileContent) || text(data.content), title);
          break;
        }
        const body = includeFiles ? fileText(node, path) : null;
        manifest.files.push({ nodeId: node.id, path, included: body !== null });
        card.html = `<p class="dim">${escapeHtml(path)}</p>${
          body !== null
            ? fileBody(body, path)
            : '<div class="placeholder">File contents not included in this export.</div>'
        }`;
        break;
      }
      case 'html': {
        const html = text(data.html) || text(data.content);
        collectFrameNetworkDestinations(html, frameNetworkDestinations);
        manifest.frames += 1;
        if (withFrames) card.frame = buildHtmlSurfaceDocument(html, { theme, title, inlineThemeCss: themeCss });
        break;
      }
      case 'mermaid':
        manifest.frames += 1;
        needsMermaid = true;
        if (withFrames) {
          card.frame = buildHtmlSurfaceDocument(
            buildMermaidSurfaceHtml(text(data.content), null, data.fit === 'none' ? 'none' : 'contain').replace(
              '<script src="/canvas/mermaid-entry.js"></script>',
              `<script src="${MERMAID_SRC}"></script>`,
            ),
            { theme, title, inlineThemeCss: themeCss },
          );
        }
        break;
      case 'json-render':
      case 'graph':
        if (!data.spec || typeof data.spec !== 'object') {
          placeholder('This chart has no spec to export.');
          break;
        }
        manifest.frames += 1;
        needsJsonRender = true;
        if (withFrames) {
          card.frame = await buildJsonRenderViewerHtml({
            title,
            spec: data.spec as JsonRenderSpec,
            theme,
            // The saved card owns the viewport, just as on the live canvas.
            // Omitting display selects embedded layout and its duplicate-title policy.
          });
        }
        break;
      case 'mcp-app': {
        const artifactPath = data.viewerType === 'web-artifact' ? text(data.path) : '';
        const artifactHtml = artifactPath ? ownedArtifactHtml(artifactPath) : null;
        if (artifactHtml !== null) {
          collectFrameNetworkDestinations(artifactHtml, frameNetworkDestinations);
          manifest.frames += 1;
          if (withFrames) card.frame = artifactHtml;
        } else {
          placeholder(
            artifactPath
              ? 'Built app is unavailable or is not an owned PMX Canvas artifact.'
              : 'Live app — open this board in PMX Canvas to use it.',
          );
        }
        break;
      }
    }
    manifest.cards += card.group ? 0 : 1;
    cards.push(card);
  }

  manifest.remoteImages = [...remoteImages];
  manifest.links = [...links];
  manifest.frameNetworkDestinations = [...frameNetworkDestinations];
  manifest.embeddedCodeCanAccessNetwork = manifest.frames > 0;
  return { manifest, cards, edges: state.edges, theme, needsJsonRender, needsMermaid };
}

/** What an export of `boardId` would put in the file, without building it. */
export async function previewBoardExport(
  boardId: string,
  includeFiles: boolean,
  includeDerivedText = false,
): Promise<ExportManifest | null> {
  return (await collect(boardId, includeFiles, false, includeDerivedText))?.manifest ?? null;
}

function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export async function buildBoardExport(
  boardId: string,
  includeFiles: boolean,
  includeDerivedText = false,
): Promise<{ html: string; manifest: ExportManifest } | null> {
  const collected = await collect(boardId, includeFiles, true, includeDerivedText);
  if (!collected) return null;
  return renderCollected(collected);
}

/** Hosted callers supply only already-authorized card data, never workspace paths or app configuration. */
export async function renderSharedBoardPage(
  id: string,
  name: string,
  nodes: CanvasNodeState[],
  edges: CanvasEdge[],
  theme: CanvasThemeName,
  annotations: CanvasAnnotation[],
  live: boolean,
) {
  const collected = await collect(id, false, true, true, { board: { name }, state: { nodes, edges, theme } });
  return (await renderCollected(collected!, annotations, live)).html;
}

async function renderCollected(collected: Collected, annotations?: CanvasAnnotation[], live = false) {
  const { manifest, cards, edges: snapshotEdges, theme, needsJsonRender, needsMermaid } = collected;

  // Store each viewer bundle once; frames reference it by placeholder.
  const assets: Record<string, string> = {};
  if (needsJsonRender) {
    const bundle = await readJsonRenderBundle();
    const js = escapeInlineScriptSource(bundle.js);
    for (const card of cards) {
      if (!card.frame || (card.kind !== 'json-render' && card.kind !== 'graph')) continue;
      card.frame = card.frame.replace(js, JR_JS).replace(bundle.css, JR_CSS);
    }
    assets[JR_JS] = js;
    assets[JR_CSS] = bundle.css;
  }
  if (needsMermaid) {
    const entry = readAsset('mermaid-entry.js');
    assets[MERMAID_SRC] = `data:text/javascript;charset=utf-8;base64,${Buffer.from(entry, 'utf-8').toString('base64')}`;
  }

  const edges = snapshotEdges.map((edge: CanvasEdge) => ({
    from: edge.from,
    to: edge.to,
    ...(edge.toBoardId !== undefined ? { toBoardId: edge.toBoardId } : {}),
    label: edge.label ?? '',
    style: edge.style ?? 'solid',
  }));
  const exportedAt = new Date().toISOString();
  const html = exportPage({
    title: manifest.boardName,
    theme,
    exportedAt,
    live,
    board: { cards, edges, annotations },
    assets,
  });
  return { html, manifest };
}

/** Writes the export beside the database (`exports/`) and returns its path. */
export function writeBoardExport(html: string, boardName: string): string {
  const dbPath = canvasState.databasePath;
  const folder = resolve(
    dbPath ? join(dirname(dbPath), 'exports') : join(canvasState.workspaceRoot, PMX_CANVAS_DIR, 'exports'),
  );
  mkdirSync(folder, { recursive: true });
  const slug =
    boardName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'board';
  const stem = `${slug}-${new Date().toISOString().replace(/[-:.]/g, '')}`;
  for (let attempt = 0; ; attempt++) {
    const path = join(folder, `${stem}${attempt === 0 ? '' : `-${attempt}`}.html`);
    try {
      writeFileSync(path, html, { flag: 'wx' });
      return path;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
  }
}

export function exportsFolder(): string | null {
  const dbPath = canvasState.databasePath;
  return dbPath ? resolve(dirname(dbPath), 'exports') : null;
}

function exportPage(input: {
  title: string;
  theme: CanvasThemeName;
  exportedAt: string;
  live: boolean;
  board: {
    cards: ExportCard[];
    annotations?: CanvasAnnotation[];
    edges: Array<{ from: string; to: string; toBoardId?: string; label: string; style: string }>;
  };
  assets: Record<string, string>;
}): string {
  const date = new Date(input.exportedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  // Use the workbench's shipped faces and shared palette without offline requests.
  const fonts = (readAsset('global.css').match(/@font-face\s*\{[^}]*\}/g) ?? [])
    .join('\n')
    .replace(
      /url\("fonts\/([\w.-]+\.woff2)"\)/g,
      (_, file: string) =>
        `url("data:font/woff2;base64,${readFileSync(join(canvasBundleDir(), 'fonts', file)).toString('base64')}")`,
    );
  return `<!doctype html>
<html lang="en" data-scheme="${canvasThemeScheme(input.theme)}" data-theme="${input.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="PMX Canvas">
<title>${escapeHtml(input.title)}</title>
<style>${fonts}\n${readAsset('surface-theme.css')}\n${EXPORT_CSS}</style>
</head>
<body>
<header class="bar">
  <div class="name"><strong>${escapeHtml(input.title)}</strong><span>${input.live ? 'Shared board · live' : `Exported ${escapeHtml(date)} from PMX Canvas`} · read-only</span></div>
  <div class="tools">
    <button type="button" data-zoom="out" aria-label="Zoom out">−</button>
    <button type="button" data-zoom="fit" aria-label="Fit board">Fit</button>
    <button type="button" data-zoom="in" aria-label="Zoom in">+</button>
  </div>
</header>
<main id="stage" aria-label="Board"${input.live ? ' data-live' : ''}><div id="world"><svg id="edges" aria-hidden="true"></svg></div></main>
<div id="overlay" hidden><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="overlay-title"><header><strong id="overlay-title"></strong><button type="button" id="overlay-close" aria-label="Close">×</button></header><div id="overlay-body"></div></div></div>
<script type="application/json" id="pmx-board">${scriptJson(input.board)}</script>
<script type="application/json" id="pmx-assets">${scriptJson(input.assets)}</script>
<script>${EXPORT_VIEWER_JS}</script>
</body>
</html>
`;
}

const EXPORT_CSS = `
:root{--bg:var(--c-bg);--panel:var(--c-panel);--line:var(--c-line);--text:var(--c-text);--soft:var(--c-muted);--accent:var(--c-accent);--add:var(--c-ok);--del:var(--c-danger)}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:13px/1.6 var(--font-ui)}
.bar{position:fixed;top:0;left:0;right:0;height:48px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 16px;background:var(--panel);border-bottom:1px solid var(--line);z-index:5}
.bar .name{display:flex;flex-direction:column;min-width:0}
.bar .name strong,.bar .name span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar .name span{font-size:11px;color:var(--soft)}
.tools{display:flex;gap:6px;flex-shrink:0}
button{font:inherit;color:var(--text);background:none;border:1px solid var(--line);border-radius:7px;padding:4px 10px;cursor:pointer}
button:hover{border-color:var(--accent)}
button:focus-visible,a:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}
#stage{position:fixed;top:48px;left:0;right:0;bottom:0;overflow:hidden;cursor:grab;touch-action:none}
#stage.panning{cursor:grabbing}
#world{position:absolute;left:0;top:0;transform-origin:0 0}
#edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
#edges line{stroke:var(--soft);stroke-width:1.5}
#edges text{fill:var(--soft);font-size:12px;text-anchor:middle}
.card{position:absolute;display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-node);overflow:hidden;box-shadow:var(--e-1)}
.card.group{background:color-mix(in srgb,var(--accent) 5%,transparent);border-style:dashed;box-shadow:none}
.card-title{position:relative;flex-shrink:0;width:100%;text-align:left;padding:7px 38px 7px 12px;font-weight:600;font-size:12px;line-height:22px;border:0;border-bottom:1px solid var(--line);border-radius:0;cursor:zoom-in;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:transparent}
button.card-title:after{content:'↗';position:absolute;right:16px;color:var(--soft);font-size:16px}
.card.group .card-title{border-bottom:none;cursor:default;color:var(--soft)}
.card-body{flex:1;min-height:0;min-width:0;overflow:auto;padding:10px 14px;font-size:var(--fs-ui);color:var(--c-text-soft);overflow-wrap:anywhere;overscroll-behavior:contain;cursor:auto}
.card.heading{background:transparent;border-color:transparent;box-shadow:none}
.card.heading .card-title{padding:8px 38px 0 16px;border:0;font-size:var(--fs-heading);line-height:28px;letter-spacing:-.01em}
.card.heading .card-body{padding:0 16px 8px;color:var(--soft)}
.card.heading:not(:hover):not(:focus-within) .card-title:after{visibility:hidden}
.card-body>:first-child,.md>:first-child{margin-top:0}.card-body>:last-child,.md>:last-child{margin-bottom:0}
.card iframe,#overlay-body iframe{flex:1;min-height:0;width:100%;height:100%;border:0;background:var(--bg)}
.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{margin:1.4em 0 .6em;line-height:1.3;font-weight:650;letter-spacing:-.02em}
.md h1{font-size:26px}.md h2{font-size:21px}.md h3{font-size:18px}.md h4,.md h5,.md h6{font-size:15px}
.md p{margin:0 0 1em}.md img{max-width:100%;height:auto;border-radius:6px}
.md ul,.md ol{padding-left:1.6em;margin:0 0 1em}.md li+li{margin-top:.35em}.md li>ul,.md li>ol{margin-top:.4em;margin-bottom:.4em}
.md input[type=checkbox]{accent-color:var(--accent);margin-right:.5em}
.md blockquote{margin:1em 0;padding:10px 16px;border-left:3px solid var(--accent);background:color-mix(in srgb,var(--accent) 7%,var(--panel));color:var(--soft)}
.md blockquote>:last-child{margin-bottom:0}.md hr{border:0;border-top:1px solid var(--line);margin:24px 0}
.md code,pre{font:13px/1.65 var(--font-code);tab-size:2}
.md :not(pre)>code{padding:2px 5px;border:1px solid var(--line);border-radius:4px;background:color-mix(in srgb,var(--soft) 8%,var(--panel))}
pre{margin:0 0 16px;padding:14px 16px;border:1px solid var(--line);border-radius:8px;background:color-mix(in srgb,var(--soft) 5%,var(--panel));white-space:pre;overflow:auto;overflow-wrap:normal;overscroll-behavior:contain}
.prose{white-space:pre-wrap}.table-scroll{width:100%;max-width:100%;overflow:auto;margin:16px 0;border:1px solid var(--line);border-radius:8px;overscroll-behavior:contain}
.table-scroll table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px;line-height:1.55;font-variant-numeric:tabular-nums}
.table-scroll th,.table-scroll td{padding:10px 14px;min-width:90px;max-width:36ch;border-bottom:1px solid var(--line);border-right:1px solid var(--line);vertical-align:top;overflow-wrap:normal;white-space:pre-wrap}
.table-scroll th{font-weight:650;background:color-mix(in srgb,var(--soft) 10%,var(--panel))}.table-scroll th:not([align]){text-align:left}
.table-scroll tr:nth-child(even) td{background:color-mix(in srgb,var(--soft) 4%,var(--panel))}
.table-scroll tr:last-child td{border-bottom:0}.table-scroll tr>:last-child{border-right:0}
pre.diff .add{color:var(--add);background:color-mix(in srgb,var(--add) 9%,transparent)}pre.diff .del{color:var(--del);background:color-mix(in srgb,var(--del) 9%,transparent)}pre.diff .hunk{color:var(--accent)}
a{color:var(--accent);text-underline-offset:3px}
.dim{color:var(--soft)}
.kv{border-collapse:collapse;width:100%;font-size:14px;table-layout:fixed}.kv th{text-align:left;color:var(--soft);width:30%;font-weight:500}.kv th,.kv td{padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top;white-space:pre-wrap}.kv tr:last-child>*{border-bottom:0}
.list{list-style:none;margin:0;padding:0}.list li{padding:12px 0;border-bottom:1px solid var(--line)}.list li:last-child{border-bottom:0}.list p{margin:6px 0 0;color:var(--soft)}
.image-figure{margin:0;height:100%;display:flex;flex-direction:column;gap:12px}.image{flex:1;min-height:0;max-width:100%;width:100%;object-fit:contain;display:block}.image-figure figcaption{flex-shrink:0;font-size:13px;text-align:center}
.placeholder{padding:16px;border:1px dashed var(--line);border-radius:8px;color:var(--soft);font-size:14px;line-height:1.6}
details{margin-top:16px}summary{cursor:pointer;color:var(--soft);margin-bottom:12px}
#overlay{position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:24px;z-index:10}
#overlay[hidden]{display:none}
#overlay .sheet{width:min(1100px,100%);height:min(90vh,100%);display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
#overlay .sheet>header{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid var(--line)}
#overlay-body{flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column}
#overlay-body .card-body{padding:28px 32px;font-size:15px}#overlay-body .md{max-width:960px;margin:0 auto}
@media(max-width:600px){#overlay{padding:8px}#overlay .sheet{height:100%}#overlay-body .card-body{padding:18px}.bar{padding:0 10px}.bar .name span{display:none}}
`;

const EXPORT_VIEWER_JS = `(() => {
const board = JSON.parse(document.getElementById('pmx-board').textContent);
const assets = JSON.parse(document.getElementById('pmx-assets').textContent);
const stage = document.getElementById('stage');
const world = document.getElementById('world');
const svg = document.getElementById('edges');
const overlay = document.getElementById('overlay');
const view = { x: 0, y: 0, scale: 1 };
const byId = new Map(board.cards.map((c) => [c.id, c]));
const withAssets = (doc) => Object.keys(assets).reduce((out, key) => out.split(key).join(assets[key]), doc);
const frame = (card) => {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-scripts');
  f.setAttribute('title', card.title);
  f.srcdoc = withAssets(card.frame);
  return f;
};
const body = (card) => {
  if (card.frame) return frame(card);
  const d = document.createElement('div');
  d.className = 'card-body';
  d.innerHTML = card.html || '';
  return d;
};
const ordered = [...board.cards].sort((a, b) => (b.group ? 1 : 0) - (a.group ? 1 : 0));
for (const card of ordered) {
  const el = document.createElement('section');
  el.className = 'card' + (card.group ? ' group' : '') + (card.heading ? ' heading' : '');
  el.dataset.nodeId = card.id;
  el.dataset.nodeType = card.kind;
  Object.assign(el.style, { left: card.x + 'px', top: card.y + 'px', width: card.w + 'px', height: card.h + 'px' });
  const title = document.createElement(card.group ? 'div' : 'button');
  title.className = 'card-title';
  title.textContent = card.title;
  el.appendChild(title);
  if (!card.group) {
    title.type = 'button';
    title.setAttribute('aria-label', 'Expand ' + card.title);
    el.appendChild(body(card));
    title.addEventListener('click', () => expand(card));
  }
  for (const edge of board.edges.filter((edge) => edge.from === card.id && edge.toBoardId !== undefined)) {
    const connection = document.createElement('div');
    connection.className = 'card-title';
    connection.textContent = 'External connection → ' + edge.toBoardId + '/' + edge.to + (edge.label ? ' · ' + edge.label : '');
    el.appendChild(connection);
  }
  world.appendChild(el);
}
const NS = 'http://www.w3.org/2000/svg';
for (const edge of board.edges) {
  if (edge.toBoardId !== undefined) continue;
  const a = byId.get(edge.from), b = byId.get(edge.to);
  if (!a || !b) continue;
  const x1 = a.x + a.w / 2, y1 = a.y + a.h / 2, x2 = b.x + b.w / 2, y2 = b.y + b.h / 2;
  const line = document.createElementNS(NS, 'line');
  line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
  if (edge.style === 'dashed') line.setAttribute('stroke-dasharray', '6 4');
  if (edge.style === 'dotted') line.setAttribute('stroke-dasharray', '2 4');
  svg.appendChild(line);
  if (edge.label) {
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', (x1 + x2) / 2); t.setAttribute('y', (y1 + y2) / 2 - 4);
    t.textContent = edge.label;
    svg.appendChild(t);
  }
}
for(const a of board.annotations || []) {
  if(!a.points.length)continue;
  const mark=document.createElementNS(NS,a.type==='text'?'text':'polyline');
  if(a.type==='text'){mark.textContent=a.text;mark.setAttribute('x',a.points[0].x);mark.setAttribute('y',a.points[0].y);mark.style.fill=a.color;mark.style.textAnchor='start';}
  else {mark.setAttribute('points',a.points.map(p=>p.x+','+p.y).join(' '));mark.setAttribute('stroke',a.color);mark.setAttribute('stroke-width',a.width);mark.setAttribute('fill','none');}
  svg.append(mark);
}
const live=stage.hasAttribute('data-live');
if(live)addEventListener('message',e=>{if(e.source!==parent||!Array.isArray(e.data?.taskFocus))return;for(const card of world.querySelectorAll('[data-node-id]')){const focus=e.data.taskFocus.find(f=>f.id===card.dataset.nodeId);card.style.outline=focus?'2px solid var(--c-agent,#b388ff)':'';let mark=card.querySelector('.session-focus');if(!focus){mark?.remove();continue;}if(!mark){mark=document.createElement('small');mark.className='session-focus';card.prepend(mark);}mark.textContent='✦ '+focus.label;}});
const apply = () => { world.style.transform = 'matrix(' + view.scale + ',0,0,' + view.scale + ',' + view.x + ',' + view.y + ')'; if(live)parent.postMessage({camera:view},'*'); };
const fit = () => {
  if (!board.cards.length) return apply();
  const minX = Math.min(...board.cards.map((c) => c.x)), minY = Math.min(...board.cards.map((c) => c.y));
  const maxX = Math.max(...board.cards.map((c) => c.x + c.w)), maxY = Math.max(...board.cards.map((c) => c.y + c.h));
  const pad = 32, w = stage.clientWidth, h = stage.clientHeight;
  view.scale = Math.min(1, (w - pad * 2) / (maxX - minX), (h - pad * 2) / (maxY - minY));
  view.x = (w - (maxX - minX) * view.scale) / 2 - minX * view.scale;
  view.y = pad - minY * view.scale;
  apply();
};
const zoomAt = (factor, cx, cy) => {
  const next = Math.min(4, Math.max(0.1, view.scale * factor));
  view.x = cx - (cx - view.x) * (next / view.scale);
  view.y = cy - (cy - view.y) * (next / view.scale);
  view.scale = next;
  apply();
};
stage.addEventListener('wheel', (e) => {
  if (e.target.closest('.card-body') && !e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const r = stage.getBoundingClientRect();
  zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });
let drag = null;
stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.card-body, .card-title')) return;
  drag = { x: e.clientX - view.x, y: e.clientY - view.y };
  stage.classList.add('panning');
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointermove', (e) => {
  if (!drag) return;
  view.x = e.clientX - drag.x; view.y = e.clientY - drag.y;
  apply();
});
stage.addEventListener('pointerup', () => { drag = null; stage.classList.remove('panning'); });
document.querySelector('[data-zoom=in]').addEventListener('click', () => zoomAt(1.25, stage.clientWidth / 2, stage.clientHeight / 2));
document.querySelector('[data-zoom=out]').addEventListener('click', () => zoomAt(0.8, stage.clientWidth / 2, stage.clientHeight / 2));
document.querySelector('[data-zoom=fit]').addEventListener('click', fit);
let invoker = null;
const close = () => {
  if (overlay.hidden) return;
  overlay.hidden = true;
  document.getElementById('overlay-body').replaceChildren();
  stage.inert = false;
  document.querySelector('.bar').inert = false;
  invoker?.focus({ preventScroll: true });
};
function expand(card) {
  invoker = document.activeElement;
  document.getElementById('overlay-title').textContent = card.title;
  document.getElementById('overlay-body').replaceChildren(body(card));
  overlay.hidden = false;
  stage.inert = true;
  document.querySelector('.bar').inert = true;
  document.getElementById('overlay-close').focus();
}
document.getElementById('overlay-close').addEventListener('click', close);
overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
const camera=live && new URLSearchParams(location.hash.slice(1)).get('camera')?.split(',').map(Number);
if(camera && camera.length===3 && camera.every(Number.isFinite) && camera[2]>0){[view.x,view.y,view.scale]=camera;apply();}else fit();
})();`;
