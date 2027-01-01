/**
 * Static board export (plan 013): export.preview / export.run. HTTP, CLI and
 * SDK and MCP. Export writes a local artifact, not an access grant. The written
 * file is served by GET /api/canvas/exports/:name (server.ts).
 *
 * This module must never import server.ts or index.ts.
 */
import { basename } from 'node:path';
import { z } from 'zod';
import { buildBoardExport, previewBoardExport, writeBoardExport } from '../../board-export.js';
import { canvasState } from '../../canvas-state.js';
import { renderBoardImage } from '../../board-image.js';
import { displayFields, localSharedCards } from '../../../shared/canvas-node-kind.js';
import { defineOperation, OperationError, type Operation } from '../types.js';

const shape = {
  board: z.unknown().optional().describe('Board id (default: the open board)'),
  includeFiles: z.unknown().optional().describe('Include the contents of file cards (default: false)'),
  includeDerivedText: z
    .unknown()
    .optional()
    .describe('Include imported document text (default: false; originals remain excluded)'),
};
const schema = z.looseObject(shape);

function target(input: z.infer<typeof schema>): { boardId: string; includeFiles: boolean } {
  const boardId =
    typeof input.board === 'string' && input.board.trim() ? input.board.trim() : canvasState.activeBoardId;
  if (!boardId) throw new OperationError('No board is open. Open one, or pass board.', 409);
  return { boardId, includeFiles: input.includeFiles === true || input.includeFiles === 'true' };
}

const exportPreviewOperation = defineOperation<z.infer<typeof schema>, Record<string, unknown>>({
  name: 'export.preview',
  mutates: false,
  input: schema,
  inputShape: shape,
  http: { method: 'GET', path: '/api/canvas/export/preview' },
  mcp: { toolName: 'canvas_preview_export', description: 'Preview the contents of a local HTML board export.' },
  handler: async (input) => {
    const { boardId, includeFiles } = target(input);
    const manifest = await previewBoardExport(
      boardId,
      includeFiles,
      input.includeDerivedText === true || input.includeDerivedText === 'true',
    );
    if (!manifest) throw new OperationError(`Board "${boardId}" not found.`, 404);
    return { ok: true, manifest };
  },
});

const exportRunOperation = defineOperation<z.infer<typeof schema>, Record<string, unknown>>({
  name: 'export.run',
  mutates: false,
  input: schema,
  inputShape: shape,
  http: { method: 'POST', path: '/api/canvas/export' },
  mcp: {
    toolName: 'canvas_export_board',
    description: 'Save the board as a local HTML file. Omit file contents and imported text unless requested.',
  },
  handler: async (input) => {
    const { boardId, includeFiles } = target(input);
    const built = await buildBoardExport(
      boardId,
      includeFiles,
      input.includeDerivedText === true || input.includeDerivedText === 'true',
    );
    if (!built) throw new OperationError(`Board "${boardId}" not found.`, 404);
    const path = writeBoardExport(built.html, built.manifest.boardName);
    return {
      ok: true,
      path,
      url: `/api/canvas/exports/${encodeURIComponent(basename(path))}`,
      bytes: Buffer.byteLength(built.html),
      manifest: built.manifest,
    };
  },
});

// Pi's bridge can request a board by ID, never supply HTML, a URL or a less restrictive projection.
function sharedImageLayout(boardId: string) {
  const layout = canvasState.readBoard(boardId)?.layout;
  if (!layout) throw new OperationError('Board unavailable.', 404);
  const shared = localSharedCards(layout.nodes);
  const nodes = Array.from(shared.values(), (node) => {
    const fields = ['title', ...displayFields[node.type].filter((key) => key !== 'activeTool' && key !== 'spec')];
    if (node.type === 'image') fields.push('src');
    return { ...node, data: Object.fromEntries(fields.map((key) => [key, node.data[key]])) };
  });
  const edges = layout.edges.filter((e) => !e.toBoardId && shared.has(e.from) && shared.has(e.to));
  return { nodes, edges, annotations: layout.annotations, theme: layout.theme };
}

const imageShape = { boardId: z.string().min(1), nodeId: z.string().min(1).optional() };
const imageSchema = z.looseObject(imageShape);
const sharedImageOperation = defineOperation<z.infer<typeof imageSchema>, Record<string, unknown>>({
  name: 'board.image',
  mutates: false,
  input: imageSchema,
  inputShape: imageShape,
  http: { method: 'POST', path: '/api/canvas/board-image' },
  handler: async ({ boardId, nodeId }) => {
    const layout = sharedImageLayout(boardId);
    if (nodeId && !layout.nodes.some((n) => n.id === nodeId)) throw new OperationError('Card unavailable.', 404);
    const before = JSON.stringify(layout);
    const image = await renderBoardImage(boardId, layout, nodeId);
    if (before !== JSON.stringify(sharedImageLayout(boardId)))
      throw new OperationError('Board changed. Retry image.', 409);
    return image;
  },
});

export const exportOperations: Operation[] = [exportPreviewOperation, exportRunOperation, sharedImageOperation];
