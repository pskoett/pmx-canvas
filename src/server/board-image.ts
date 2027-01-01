import { join } from 'node:path';
import type { CanvasLayout } from './canvas-types.js';
import { renderSharedBoardPage } from './board-export.js';

export const boardImageDescription =
  'See a fresh offline render of the board, or pass nodeId for one card. Shows saved layout and initial interactive content, not a live viewport, remote pages, or private UI.';

type ImageLayout = Pick<CanvasLayout, 'nodes' | 'edges' | 'annotations' | 'theme'>;
let rendering = false;

/** Callers authorize the projection before rendering and recheck their grant before delivery. */
export async function renderBoardImage(boardId: string, layout: ImageLayout, nodeId?: string) {
  const nodes = nodeId === undefined ? layout.nodes : layout.nodes.filter((n) => n.id === nodeId);
  if (nodeId !== undefined && nodes.length !== 1) throw new Error('Card unavailable.');
  const annotations = nodeId === undefined ? layout.annotations : [];
  if (!nodes.length && !annotations.length) throw new Error('No visible content to render.');
  if (rendering) throw new Error('Board renderer busy. Retry shortly.');
  rendering = true;
  try {
    // Never let the exporter's file and artifact readers resolve a card-supplied path.
    const cards = nodes.map((node) => {
      const data = { ...node.data };
      if (node.type === 'mcp-app') delete data.path;
      if (node.type === 'image' && !/^data:image\//i.test(String(data.src))) delete data.src;
      return { ...node, data };
    });
    const edges = nodeId === undefined ? layout.edges.filter((e) => !e.toBoardId) : [];
    const html = await renderSharedBoardPage(boardId, 'Board', cards, edges, layout.theme, annotations);
    const size = nodeId === undefined ? undefined : cards[0].size;
    const viewport = {
      width: Math.min(1600, Math.ceil(size?.width ?? 1536) + 64),
      height: Math.min(1200, Math.ceil(size?.height ?? 1136) + 64),
    };
    // Playwright patches global fetch under Bun. Keep it out of the MCP and HTTP processes.
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, 'board-image-browser.ts'),
        String(viewport.width),
        String(viewport.height),
      ],
      { stdin: new Blob([html]), stdout: 'pipe', stderr: 'ignore', timeout: 16000 },
    );
    const [exit, bytes] = await Promise.all([child.exited, Bun.readableStreamToArrayBuffer(child.stdout)]);
    if (exit || !bytes.byteLength)
      throw new Error('Board render failed. Check sandboxed Chromium (CHROME_BIN or Playwright Chromium).');
    return {
      data: Buffer.from(bytes).toString('base64'),
      mimeType: 'image/jpeg' as const,
      text:
        `Fresh offline render of ${nodeId === undefined ? 'board' : 'card'}; initial state only. Remote and file-backed content may be absent.` +
        (cards.some((card) => card.type === 'html' || card.type === 'mcp-app')
          ? ' 3D/WebGL rendering is unverified. A blank scene may mean the renderer lacks GPU support, not that the card is broken.'
          : ''),
    };
  } finally {
    rendering = false;
  }
}

export function boardImageReply({ text, ...image }: Awaited<ReturnType<typeof renderBoardImage>>) {
  return {
    content: [
      { type: 'text' as const, text },
      { type: 'image' as const, ...image },
    ],
  };
}
