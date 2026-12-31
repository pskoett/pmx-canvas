/**
 * Many boards (plan 012): board.list / board.get / board.create /
 * board.update / board.open / board.delete, plus board.pin / board.unpin
 * (vision move 0a: the working set across boards).
 *
 * Agents can explicitly open boards as well as list, read and create them.
 * The workbench confirms deletion in-page; Library agents confirm the named board.
 * Every change broadcasts `boards-changed` with the full list.
 *
 * Route-order note: board.open (POST /api/canvas/boards/open) is registered
 * before any `/api/canvas/boards/:id` POST route so ':id' cannot swallow it.
 *
 * This module must never import server.ts or index.ts.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { snapshotContent } from '../../mutation-history.js';
import { normalizeBoardFolder } from '../../../shared/boards.js';
import { relationVocabularySchema } from '../../../shared/relations.js';
import { boardCatalogEpoch, canvasState, type CanvasLayout } from '../../canvas-state.js';
import { openCanvasBoard } from '../../canvas-operations.js';
import { rewatchAllFileNodes } from '../../file-watcher.js';
import { summarizeNodeForAgentContext } from '../../../shared/agent-context.js';
import { BRIEF_SUMMARY_LENGTH } from '../../context-brief.js';
import { memoryGraph, boardConnections } from '../../memory-graph.js';
import {
  defineBoardOperation,
  defineOperation,
  OperationError,
  type Operation,
  type OperationContext,
} from '../types.js';

/** The most cards a Home thumbnail draws (the largest first); the rest are noise at that size. */
const PREVIEW_CARDS = 24;
let catalogRevision = 0;
let reloadRevision = 0;

/**
 * A board's thumbnail on Home (docs/design/Home.dc.html): its cards as
 * rectangles in 0–1 of the board's extent, pinned ones flagged.
 */
function boardPreview(
  nodes: CanvasLayout['nodes'],
  pins: readonly string[],
): Array<{ x: number; y: number; w: number; h: number; pinned?: true }> {
  const cards = nodes.filter((node) => node.type !== 'group');
  if (cards.length === 0) return [];
  const left = Math.min(...cards.map((node) => node.position.x));
  const top = Math.min(...cards.map((node) => node.position.y));
  const width = Math.max(...cards.map((node) => node.position.x + node.size.width)) - left || 1;
  const height = Math.max(...cards.map((node) => node.position.y + node.size.height)) - top || 1;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return [...cards]
    .sort((a, b) => b.size.width * b.size.height - a.size.width * a.size.height)
    .slice(0, PREVIEW_CARDS)
    .map((node) => ({
      x: round((node.position.x - left) / width),
      y: round((node.position.y - top) / height),
      w: round(node.size.width / width),
      h: round(node.size.height / height),
      ...(pins.includes(node.id) ? { pinned: true as const } : {}),
    }));
}

export function boardsPayload(reloaded = false, scopedViewer = false): Record<string, unknown> {
  const revision = ++catalogRevision;
  if (reloaded) reloadRevision = revision;
  const boards = canvasState.listBoards();
  const names = new Map(boards.map((board) => [board.id, board.name]));
  const library = boards.map((board) => ({ board, read: canvasState.readBoard(board.id) }));
  const graph = memoryGraph('full', library);
  const titles = new Map(graph.nodes.map((node) => [node.key, node.title]));
  const connections = boardConnections(graph);
  return {
    catalogEpoch: boardCatalogEpoch,
    catalogRevision: revision,
    reloadRevision,
    boardGeneration: scopedViewer ? canvasState.boardGeneration : canvasState.visibleBoardGeneration,
    activeBoardId: scopedViewer ? canvasState.activeBoardId : canvasState.visibleBoardId,
    boards: library.map(({ board, read }) => {
      const readme = read?.layout.nodes.find((node) => node.id === board.readmeNodeId && node.type === 'markdown');
      const pins = read?.state.contextPins ?? [];
      const pinnedNodes = (read?.layout.nodes ?? []).filter((node) => pins.includes(node.id));
      const summary = readme ? summarizeNodeForAgentContext(readme, { defaultTextLength: 1000 }) : null;
      return {
        ...board,
        summary,
        pinnedTitles: pinnedNodes.map((node) => ({
          nodeId: node.id,
          title: typeof node.data.title === 'string' ? node.data.title : node.id,
        })),
        preview: boardPreview(read?.layout.nodes ?? [], pins),
        // What a pinned board's map roughly costs in the brief: its README and pinned cards as summaries.
        mapChars:
          (summary?.length ?? 0) +
          pinnedNodes.reduce(
            (sum, node) =>
              sum +
              summarizeNodeForAgentContext(node, {
                defaultTextLength: BRIEF_SUMMARY_LENGTH,
                webpageTextLength: BRIEF_SUMMARY_LENGTH,
              }).length,
            0,
          ),
        links: connections
          .filter((edge) => edge.source.boardId === board.id)
          .map((edge) => ({
            id: edge.id,
            nodeId: edge.source.cardId ?? '',
            boardId: edge.target.boardId,
            ...(edge.target.cardId ? { cardId: edge.target.cardId, cardTitle: titles.get(edge.to) ?? null } : {}),
            title: names.get(edge.target.boardId) ?? null,
            missing: edge.missing,
            kind: edge.kind,
          })),
        backlinks: connections
          .filter((edge) => edge.target.boardId === board.id)
          .map((edge) => ({
            id: edge.id,
            boardId: edge.source.boardId,
            title: names.get(edge.source.boardId) ?? '',
            nodeId: edge.source.cardId ?? '',
            kind: edge.kind,
            ...(edge.target.cardId ? { cardId: edge.target.cardId } : {}),
          })),
      };
    }),
  };
}

/** Read a board without opening it. Omitted board preserves the active-board contract. */
export function readTargetBoard(
  boardId?: unknown,
  includeBlobs: boolean | 'summary' = true,
): {
  boardId: string | null;
  layout: CanvasLayout;
  pinnedNodeIds: Set<string>;
} {
  const requested = typeof boardId === 'string' && boardId.trim() ? boardId.trim() : null;
  if (!requested) {
    return {
      boardId: canvasState.activeBoardId,
      layout: canvasState.getLayout(includeBlobs !== 'summary'),
      pinnedNodeIds: new Set(canvasState.contextPinnedNodeIds),
    };
  }
  const read = canvasState.readBoard(requested, includeBlobs);
  if (!read) throw new OperationError(`Board "${requested}" not found.`, 404);
  return {
    boardId: requested,
    layout: read.layout,
    pinnedNodeIds: new Set(read.state.contextPins),
  };
}

function emitBoardsChanged(ctx: OperationContext): Record<string, unknown> {
  const payload = boardsPayload();
  ctx.emit('boards-changed', payload);
  return payload;
}

const jsonResult = (result: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
});

/** '' or null clears the folder; undefined leaves it alone. */
function boardFolder(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  try {
    return normalizeBoardFolder(typeof value === 'string' ? value : null);
  } catch (error) {
    throw new OperationError(error instanceof Error ? error.message : String(error));
  }
}

function boardName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw new OperationError('A board needs a name.');
  if (name.length > 120) throw new OperationError('Board names are at most 120 characters.');
  return name;
}

// ── board.list ────────────────────────────────────────────────

const listShape = {};
const listSchema = z.looseObject(listShape);

const boardListOperation = defineOperation<z.infer<typeof listSchema>, Record<string, unknown>>({
  name: 'board.list',
  mutates: false,
  input: listSchema,
  inputShape: listShape,
  http: { method: 'GET', path: '/api/canvas/boards' },
  mcp: {
    toolName: 'canvas_list_boards',
    description:
      'List the boards in this workspace, most recently opened first, with node counts and which one is open (activeBoardId; null means the human is on Home).',
    formatResult: jsonResult,
  },
  handler: () => ({ ok: true, ...boardsPayload() }),
});

// ── board.get ─────────────────────────────────────────────────

const getShape = {
  id: z.unknown().optional().describe('Board id (default: the open board)'),
};
const getSchema = z.looseObject(getShape);

const boardGetOperation = defineOperation<z.infer<typeof getSchema>, Record<string, unknown>>({
  name: 'board.get',
  mutates: false,
  input: getSchema,
  inputShape: getShape,
  http: { method: 'GET', path: '/api/canvas/boards/:id' },
  mcp: {
    toolName: 'canvas_get_board',
    description: 'Read one board by id (name, created, last opened, node count). Omit id for the open board.',
    extraShape: { id: z.string().optional().describe('Board id (default: the open board)') },
    formatResult: jsonResult,
  },
  handler: (input) => {
    const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : canvasState.activeBoardId;
    const board = id ? canvasState.listBoards().find((entry) => entry.id === id) : undefined;
    if (!board) throw new OperationError(id ? `Board "${id}" not found.` : 'No board is open.', 404);
    const contentRevision = canvasState.readBoard(board.id, false)!.state.revisionState?.revision ?? 0;
    return { ok: true, board, contentRevision, open: board.id === canvasState.activeBoardId };
  },
});

// ── board.create ──────────────────────────────────────────────

const createShape = {
  name: z.unknown().optional().describe('Board name'),
  folder: z.unknown().optional().describe('Folder path on Home, e.g. Engineering/Canvas'),
};
const createSchema = z.looseObject(createShape);

const boardCreateOperation = defineOperation<z.infer<typeof createSchema>, Record<string, unknown>>({
  name: 'board.create',
  mutates: false,
  input: createSchema,
  inputShape: createShape,
  http: { method: 'POST', path: '/api/canvas/boards' },
  mcp: {
    toolName: 'canvas_create_board',
    description:
      'Create a new empty board without opening it. Use canvas_board action "open" with the returned board id before writing to it.',
    extraShape: {
      name: z.string().describe('Board name'),
      folder: z.string().optional().describe('Folder path on Home, e.g. Engineering/Canvas'),
    },
    formatResult: jsonResult,
  },
  handler: (input, ctx) => {
    const board = canvasState.createBoard(boardName(input.name), boardFolder(input.folder) ?? null);
    if (!board) throw new OperationError('Boards need a workspace database.', 409);
    emitBoardsChanged(ctx);
    return { ok: true, board };
  },
});

// ── board.open ────────────────────────────────────────────────

const openShape = {
  id: z.unknown().optional().describe('Board id to open; null or omitted opens Home'),
};
const openSchema = z.looseObject(openShape);

const boardOpenOperation = defineOperation<z.infer<typeof openSchema>, Record<string, unknown>>({
  name: 'board.open',
  mutates: false,
  input: openSchema,
  inputShape: openShape,
  http: { method: 'POST', path: '/api/canvas/boards/open' },
  mcp: {
    toolName: 'canvas_open_board',
    description:
      'Open a board in the shared workbench, or Home with null. Changes the visible board and the target of subsequent writes. Verify activeBoardId in the response before authoring.',
    extraShape: { id: z.string().nullable().optional().describe('Board id to open; null or omitted opens Home') },
    formatResult: jsonResult,
  },
  handler: (input, ctx) => {
    const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : null;
    if (!openCanvasBoard(id).ok) throw new OperationError(`Board "${id}" not found.`, 404);
    return { ok: true, ...emitBoardsChanged(ctx) };
  },
});

// ── board.update ──────────────────────────────────────────────

const updateShape = {
  id: z.unknown().optional().describe('Board id'),
  name: z.unknown().optional().describe('New name'),
  relationVocabulary: relationVocabularySchema
    .optional()
    .describe('Board relation vocabulary: open kinds with a meaning ink and direction'),
  folder: z.unknown().optional().describe('Folder path on Home; "" or null unfiles it'),
  readmeNodeId: z.unknown().optional().describe('Markdown node id to use as README; null clears it'),
  mapPosition: z
    .object({ x: z.number().finite(), y: z.number().finite() })
    .nullable()
    .optional()
    .describe('Persist a Home Map position; null returns to the generated folder layout'),
};
const updateSchema = z.looseObject(updateShape);

const boardUpdateOperation = defineBoardOperation<z.infer<typeof updateSchema>, Record<string, unknown>>({
  name: 'board.update',
  mutates: false,
  input: updateSchema,
  inputShape: updateShape,
  http: { method: 'PATCH', path: '/api/canvas/boards/:id' },
  mcp: {
    toolName: 'canvas_update_board',
    description:
      'Rename a board, move it into a nested folder on Home (e.g. Engineering/Canvas; folder "" unfiles it), or designate its markdown introduction with readmeNodeId. During board authoring, set a useful README when none exists; preserve an existing designation unless the human requests a change. Moving preserves the board ID and content.',
    extraShape: {
      id: z.string().describe('Board id'),
      name: z.string().optional().describe('New name'),
      folder: z.string().optional().describe('Folder path, up to 8 levels of 1–60 characters; "" unfiles it'),
      readmeNodeId: z.string().nullable().optional().describe('Markdown node id used as the board README'),
    },
    formatResult: jsonResult,
  },
  handler: (input, ctx) => {
    const id = typeof input.id === 'string' ? input.id : '';
    const patch = {
      ...(input.name !== undefined ? { name: boardName(input.name) } : {}),
      ...(input.relationVocabulary !== undefined ? { relationVocabulary: input.relationVocabulary } : {}),
      ...(input.folder !== undefined ? { folder: boardFolder(input.folder) ?? null } : {}),
      ...(input.mapPosition !== undefined ? { mapPosition: input.mapPosition } : {}),
    };
    if (input.readmeNodeId !== undefined) {
      const board = canvasState.readBoard(id, false);
      if (!board) throw new OperationError(`Board "${id}" not found.`, 404);
      if (
        input.readmeNodeId &&
        !board.layout.nodes.some((node) => node.id === input.readmeNodeId && node.type === 'markdown')
      ) {
        throw new OperationError('README must identify a markdown node on this board.');
      }
    }
    if (!canvasState.updateBoard(id, patch)) {
      throw new OperationError(`Board "${id}" not found.`, 404);
    }
    if (input.readmeNodeId !== undefined) {
      const nodeId = typeof input.readmeNodeId === 'string' && input.readmeNodeId ? input.readmeNodeId : null;
      if (!canvasState.setBoardReadme(id, nodeId)) {
        throw new OperationError('README must identify a markdown node on this board.');
      }
    }
    if (canvasState.boardWriter) return { ok: true };
    return { ok: true, ...emitBoardsChanged(ctx) };
  },
});

const fromShape = {
  sourceBoardId: z.string().describe('Source board id'),
  name: z.string().describe('New board name'),
  folder: z.string().optional(),
  nodeIds: z.array(z.string()).optional(),
  includeReadme: z.boolean().optional(),
  includeStructure: z.boolean().optional(),
  preview: z.boolean().optional().describe('Return reusable cards and structure without creating'),
};
const fromSchema = z.looseObject(fromShape);
const boardCreateFromOperation = defineOperation<z.infer<typeof fromSchema>, Record<string, unknown>>({
  name: 'board.create-from',
  // Like board.create, this writes only a new inactive board. `mutates` means
  // active-layout mutation: setting it would auto-open a board from Home.
  mutates: false,
  input: fromSchema,
  inputShape: fromShape,
  http: { method: 'POST', path: '/api/canvas/boards/from' },
  mcp: {
    toolName: 'canvas_create_board_from',
    description: 'Preview or create an inactive board from selected reusable cards and structure on another board.',
    extraShape: fromShape,
    formatResult: jsonResult,
  },
  handler: (input, ctx) => {
    const source = canvasState.readBoard(input.sourceBoardId, false);
    if (!source) throw new OperationError(`Board "${input.sourceBoardId}" not found.`, 404);
    if (input.preview) {
      return {
        ok: true,
        sourceBoardId: input.sourceBoardId,
        readmeNodeId: source.board.readmeNodeId,
        cards: source.layout.nodes.map((node) => ({
          id: node.id,
          type: node.type,
          title: typeof node.data.title === 'string' ? node.data.title : null,
          reusable: !['prompt', 'response', 'trace', 'mcp-app'].includes(node.type),
        })),
        edges: source.layout.edges.map((edge) => ({
          id: edge.id,
          from: edge.from,
          to: edge.to,
          ...(edge.toBoardId !== undefined ? { toBoardId: edge.toBoardId } : {}),
          type: edge.type,
        })),
      };
    }
    const board = canvasState.createBoardFromBoard({
      ...input,
      name: boardName(input.name),
      folder: boardFolder(input.folder),
    });
    if (!board) throw new OperationError('Could not create board from source.', 409);
    emitBoardsChanged(ctx);
    return { ok: true, board };
  },
});

const moveShape = {
  sourceBoardId: z.string().min(1),
  nodeIds: z.array(z.string().min(1)).min(1),
  name: z.string().trim().min(1).max(120),
  expectedRevision: z.number().int().nonnegative(),
  requestId: z.string().trim().min(1).max(200),
  preview: z.boolean().optional(),
};
const moveSchema = z.object(moveShape);
const boardMoveOperation = defineOperation<z.infer<typeof moveSchema>, Record<string, unknown>>({
  name: 'board.move-selection',
  // Own validation precedes activation, and preview must never emit mutation/intent events.
  mutates: false,
  input: moveSchema,
  inputShape: moveShape,
  http: { method: 'POST', path: '/api/canvas/boards/move-selection' },
  mcp: {
    toolName: 'canvas_move_selection_to_board',
    description:
      'Preview or atomically move selected cards/group descendants to a new board, preserving identities and leaving a portal. Requires explicit sourceBoardId, expectedRevision and a durable requestId. Retry with identical input; never opens the destination. Preview lists unsafe bindings and the Undo/snapshot boundary.',
    formatResult: jsonResult,
  },
  handler: (input, ctx) => {
    const outcome = canvasState.moveSelectionToNewBoard(input);
    if ('preview' in outcome) return { ok: true, ...outcome };
    if (!outcome.replayed) {
      rewatchAllFileNodes();
      emitBoardsChanged(ctx);
      ctx.emit('context-pins-changed', {
        count: canvasState.contextPinnedNodeIds.size,
        nodeIds: [...canvasState.contextPinnedNodeIds],
      });
      ctx.emit('ax-state-changed', {});
    }
    return { ok: true, ...outcome.result, replayed: outcome.replayed };
  },
});

// ── board.pin / board.unpin ───────────────────────────────────
// A pinned board joins the agent's working set: its README and pinned cards
// travel in the brief whichever board is open. Pinning is context, never a
// write target; writes still go to the open board.

const pinShape = {
  id: z.unknown().optional().describe('Board id'),
  reason: z.unknown().optional().describe('Why this board matters; shown to the human on hover'),
};
const pinSchema = z.looseObject(pinShape);

const boardPinOperation = defineOperation<z.infer<typeof pinSchema>, Record<string, unknown>>({
  name: 'board.pin',
  mutates: false,
  input: pinSchema,
  inputShape: pinShape,
  http: { method: 'POST', path: '/api/canvas/boards/:id/pin' },
  mcp: {
    toolName: 'canvas_pin_board',
    description:
      "Pin a board into the agent's working set: its README and pinned cards reach the brief whichever board is open. Read-only context; writes still go to the open board.",
    extraShape: {
      id: z.string().describe('Board id'),
      reason: z.string().optional().describe('Why this board matters; shown to the human on hover'),
    },
    formatResult: jsonResult,
  },
  handler: (input, ctx) => {
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    const reason =
      typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 280) : undefined;
    if (!canvasState.pinBoard(id, reason)) throw new OperationError(`Board "${id}" not found.`, 404);
    return { ok: true, ...emitBoardsChanged(ctx) };
  },
});

const unpinShape = { id: z.unknown().optional().describe('Board id') };
const unpinSchema = z.looseObject(unpinShape);

const boardUnpinOperation = defineOperation<z.infer<typeof unpinSchema>, Record<string, unknown>>({
  name: 'board.unpin',
  mutates: false,
  input: unpinSchema,
  inputShape: unpinShape,
  http: { method: 'POST', path: '/api/canvas/boards/:id/unpin' },
  mcp: {
    toolName: 'canvas_unpin_board',
    description: "Remove a board from the agent's working set.",
    extraShape: { id: z.string().describe('Board id') },
    formatResult: jsonResult,
  },
  handler: (input, ctx) => {
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (!canvasState.unpinBoard(id)) throw new OperationError(`Board "${id}" not found.`, 404);
    return { ok: true, ...emitBoardsChanged(ctx) };
  },
});

function deleteLibraryBoard(id: string) {
  if (id === canvasState.activeBoardId) openCanvasBoard(null);
  if (!canvasState.deleteBoard(id)) throw new OperationError(`Board "${id}" not found.`, 404);
}

// ── board.delete (workbench) ──────────────────────────────────

const deleteShape = {
  id: z.unknown().optional().describe('Board id'),
};
const deleteSchema = z.looseObject(deleteShape);

const boardDeleteOperation = defineOperation<z.infer<typeof deleteSchema>, Record<string, unknown>>({
  name: 'board.delete',
  mutates: false,
  input: deleteSchema,
  inputShape: deleteShape,
  http: { method: 'DELETE', path: '/api/canvas/boards/:id' },
  handler: (input, ctx) => {
    const id = typeof input.id === 'string' ? input.id : '';
    deleteLibraryBoard(id);
    return { ok: true, ...emitBoardsChanged(ctx) };
  },
});

export function boardApproval(id: string) {
  const current = canvasState.readBoard(id, false);
  if (!current) throw new OperationError('Board unavailable', 404);
  const stamp = createHash('sha256').update(snapshotContent(current.state)).digest('hex');
  return { id, name: current.board.name, stamp };
}

const approvalInput = z.object({ id: z.string() });
const approvalOperation = defineOperation({
  name: 'board.approval',
  mutates: false,
  input: approvalInput,
  inputShape: approvalInput.shape,
  http: { method: 'GET', path: '/api/canvas/boards/:id/approval' },
  handler: ({ id }) => boardApproval(id),
});
const confirmedDelete = approvalInput.extend({ confirmName: z.string(), stamp: z.string() });
const confirmedDeleteOperation = defineOperation({
  name: 'board.delete-confirmed',
  mutates: false,
  input: confirmedDelete,
  inputShape: confirmedDelete.shape,
  http: { method: 'POST', path: '/api/canvas/boards/:id/delete-confirmed' },
  handler: ({ id, confirmName, stamp }, ctx) => {
    const current = boardApproval(id);
    if (current.name !== confirmName || current.stamp !== stamp)
      throw new OperationError('Board changed. Request approval again.', 409);
    deleteLibraryBoard(id);
    return { ok: true, ...emitBoardsChanged(ctx) };
  },
});

export const libraryInput = z.object({
  operation: z.enum([
    'list',
    'create-folder',
    'rename-folder',
    'delete-folder',
    'rename-board',
    'copy-board',
    'place-board',
    'delete-board',
    'move-board',
    'pin-board',
    'unpin-board',
  ]),
  path: z.string().optional().describe('Library folder path. For move-board use an empty string to unfile.'),
  destination: z.string().optional().describe('New full folder path for rename-folder.'),
  boardId: z.string().min(1).optional().describe('Target board ID; for a copy, the source board.'),
  name: z.string().trim().min(1).max(120).optional().describe('New name for rename-board or copy-board.'),
  requestId: z.uuid().optional().describe('Fresh UUID for copy-board. Retry with identical arguments and UUID.'),
  nodeIds: fromShape.nodeIds.describe('Copy only these cards; omitted copies all reusable cards.'),
  includeStructure: fromShape.includeStructure,
  includeReadme: fromShape.includeReadme,
  mapPosition: updateShape.mapPosition,
  confirmName: z
    .string()
    .optional()
    .describe('Only after explicit human approval, repeat the exact current board name.'),
});
export const deletionInstructions =
  'Before deleting a board, show its current name and ID, ask the human to confirm permanent deletion, and wait for their reply. Only then call delete-board with boardId and confirmName matching its current name.';
export const libraryDescription =
  'List boards and folders. Create or delete an empty folder by path; rename a folder subtree with path and destination. Move a board with boardId and path (empty for Unfiled), pin/unpin by boardId, rename-board with name, place-board with mapPosition ({x,y} or null to reset), or copy-board with boardId, name and a fresh requestId UUID (defaults to all reusable cards, README and structure, in the source folder). ' +
  deletionInstructions;

const libraryOperation = defineBoardOperation({
  name: 'board.library',
  mutates: false,
  input: libraryInput,
  inputShape: libraryInput.shape,
  http: { method: 'POST', path: '/api/canvas/library' },
  mcp: { toolName: 'canvas_manage_library', description: libraryDescription, formatResult: jsonResult },
  handler: (input, ctx) => {
    const { operation, path, destination, boardId } = input;
    let copiedBoardId: string | undefined;
    if (
      operation === 'rename-board' ||
      operation === 'copy-board' ||
      operation === 'place-board' ||
      operation === 'delete-board'
    ) {
      const board = canvasState.listBoards().find((b) => b.id === boardId);
      if (!board) throw new OperationError('Supply an existing boardId.', 404);
      if (operation === 'delete-board') {
        if (input.confirmName !== board.name) throw new OperationError(deletionInstructions);
        deleteLibraryBoard(board.id);
      } else if (operation === 'copy-board') {
        if (!input.requestId) throw new OperationError('Supply a fresh requestId UUID.');
        copiedBoardId = canvasState.createBoardFromBoard({
          sourceBoardId: board.id,
          name: boardName(input.name),
          folder: boardFolder(path) ?? (path === undefined ? board.folder : null),
          nodeIds: input.nodeIds,
          includeReadme: input.includeReadme ?? true,
          includeStructure: input.includeStructure ?? true,
          requestId: input.requestId,
        })?.id;
        if (!copiedBoardId) throw new OperationError('Board copy failed.', 409);
      } else if (operation === 'place-board') {
        if (input.mapPosition === undefined) throw new OperationError('Supply mapPosition, or null to reset.');
        canvasState.updateBoard(board.id, { mapPosition: input.mapPosition });
      } else canvasState.updateBoard(board.id, { name: boardName(input.name) });
    } else if (operation === 'move-board' || operation === 'pin-board' || operation === 'unpin-board') {
      if (!boardId) throw new OperationError('Supply boardId.');
      if (operation === 'move-board' && path === undefined)
        throw new OperationError('Supply path; use an empty string for Unfiled.');
      const changed =
        operation === 'move-board'
          ? canvasState.updateBoard(boardId, { folder: boardFolder(path) ?? null })
          : operation === 'pin-board'
            ? canvasState.pinBoard(boardId)
            : canvasState.unpinBoard(boardId);
      if (!changed) throw new OperationError('Board not found.', 404);
    } else if (operation !== 'list') {
      const source = boardFolder(path);
      if (!source) throw new OperationError('Supply a non-empty folder path.');
      canvasState.knowledge.changeFolder(operation, source, boardFolder(destination) ?? undefined);
      ctx.emit('knowledge-changed');
    }
    if (operation !== 'list') emitBoardsChanged(ctx);
    return {
      ok: true,
      ...(copiedBoardId ? { copiedBoardId } : {}),
      folders: canvasState.knowledge.folderPaths(),
      boards: canvasState.listBoards().map(({ id, name, folder, pin, mapPosition }) => ({
        id,
        name,
        folder,
        pinned: !!pin,
        ...(mapPosition ? { mapPosition } : {}),
      })),
    };
  },
});

export const boardOperations: Operation[] = [
  libraryOperation,
  boardListOperation,
  boardOpenOperation,
  boardGetOperation,
  boardCreateOperation,
  boardCreateFromOperation,
  boardMoveOperation,
  boardUpdateOperation,
  boardPinOperation,
  boardUnpinOperation,
  boardDeleteOperation,
  approvalOperation,
  confirmedDeleteOperation,
];
