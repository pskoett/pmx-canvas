/**
 * Slice 3 operations (plan-005, migration item 4): pin.set / search /
 * history.get / canvas.undo / canvas.redo / spatial.get / summary.get.
 *
 * Event notes:
 * - pin.set: legacy POST /api/canvas/context-pins emitted ONLY
 *   context-pins-changed (no canvas-layout-update), so mutates: false with a
 *   manual ctx.emit. The injected emitter adds the sessionId/timestamp fields
 *   the legacy handler set explicitly. (The SDK's setContextPins emits the
 *   same context-pins-changed event — its old layout-update drift was erased
 *   in v0.3.0.)
 * - canvas.undo / canvas.redo: successful replay emits viewport, layout and raw
 *   pin membership, since layout updates do not replace browser pins. Empty
 *   history emits nothing, so mutates: false with conditional manual emits.
 *   The SDK also emits ax-state-changed.
 *
 * This module must never import server.ts or index.ts.
 */
import { z } from 'zod';
import { canvasState, type CanvasNodeState } from '../../canvas-state.js';
import { setCanvasContextPins, syncCanvasRuntimeBackends } from '../../canvas-operations.js';
import { buildCanvasSummary } from '../../canvas-serialization.js';
import { mutationHistory } from '../../mutation-history.js';
import { buildSpatialContext, searchNodes, searchRelevance, searchSnippet } from '../../spatial-analysis.js';
import { boardConnections, memoryGraph, readLibrary } from '../../memory-graph.js';
import { relationText } from '../../../shared/relations.js';
import { normalizeBoardFolder } from '../../../shared/boards.js';
import { lifecycleQualifications } from '../../lifecycle-status.js';
import {
  compileContextBrief,
  BRIEF_SUMMARY_LENGTH,
  type ContextBriefLibraryBoard,
  type ContextBriefPinnedBoard,
  type ContextBriefSourceEntry,
} from '../../context-brief.js';
import { summarizeNodeForAgentContext } from '../../../shared/agent-context.js';
import { memoryKey, type MemoryTarget } from '../../../shared/memory-graph.js';
import {
  defineBoardOperation,
  defineOperation,
  type Operation,
  OperationError,
  type OperationMcpToolHost,
} from '../types.js';
import { isRecord } from './nodes.js';
import { readTargetBoard } from './boards.js';

// ── pin.set ───────────────────────────────────────────────────

/** Legacy server.ts handleContextPinsUpdate capped the requested list at 20. */
const MAX_PINS = 20;

/**
 * The brief's page size in UTF-16 characters (canvas://context?budget=N). It is
 * not shown to the human: a brief longer than one page continues on the next read.
 */
export const DEFAULT_CONTEXT_BRIEF_BUDGET = 16_000;
export const MAX_CONTEXT_BRIEF_BUDGET = 100_000;

const pinShape = {
  nodeIds: z.unknown().optional().describe('Array of node IDs to pin'),
  mode: z
    .unknown()
    .optional()
    .describe('set: replace all pins, add: add to existing pins, remove: unpin these nodes (default: set)'),
  reason: z.unknown().optional().describe('Why these nodes matter; kept with newly pinned nodes and shown on hover.'),
};

const pinSchema = z.looseObject(pinShape);

const pinOperation = defineBoardOperation<z.infer<typeof pinSchema>, Record<string, unknown>>({
  name: 'pin.set',
  mutates: false,
  input: pinSchema,
  inputShape: pinShape,
  http: {
    method: 'POST',
    path: '/api/canvas/context-pins',
  },
  mcp: {
    toolName: 'canvas_pin_nodes',
    description:
      'Pin nodes to include them in the agent context. Pinned nodes appear in the canvas://pinned-context resource. The human can also pin nodes by clicking in the browser.',
    extraShape: {
      nodeIds: z.array(z.string()).describe('Array of node IDs to pin'),
      mode: z
        .enum(['set', 'add', 'remove'])
        .optional()
        .describe('set: replace all pins, add: add to existing pins, remove: unpin these nodes (default: set)'),
      reason: z
        .string()
        .optional()
        .describe('Why these nodes matter; kept with newly pinned nodes and shown to the human on hover.'),
    },
    // The wire body is { ok, count } (legacy HTTP shape); the tool reports the
    // resulting pin list, so re-read it from the host. (Legacy RemoteCanvasAccess
    // computed the list client-side; the server state is authoritative now.)
    formatResult: async (_result, _input, host) => ({
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({ ok: true, pinnedNodeIds: await host.getPinnedNodeIds() }),
        },
      ],
    }),
  },
  handler: (input, ctx) => {
    const body: Record<string, unknown> = input;
    const mode = body.mode === 'add' || body.mode === 'remove' ? body.mode : 'set';
    const nodeIds = Array.isArray(body.nodeIds)
      ? body.nodeIds.filter((id): id is string => typeof id === 'string')
      : [];
    // Legacy 'set' capped at MAX_PINS BEFORE setCanvasContextPins dedupes —
    // replicated as-is. add/remove (formerly client-side in the MCP access
    // layer) pass through; setCanvasContextPins normalizes them.
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 280) : undefined;
    const result = setCanvasContextPins(mode === 'set' ? nodeIds.slice(0, MAX_PINS) : nodeIds, mode, reason);
    ctx.emit('context-pins-changed', { count: result.count, nodeIds: result.nodeIds });
    return { ok: true, count: result.count };
  },
});

// ── search ────────────────────────────────────────────────────

const searchShape = {
  q: z.unknown().optional().describe('Search query — matches against node titles, content, and file paths'),
  scope: z.unknown().optional().describe('active (default) or library (all boards)'),
  boardId: z.string().optional().describe('Stable board ID to search; defaults scope to library when supplied'),
  folder: z.string().optional().describe('Folder and descendants; empty string selects unfiled boards'),
  limit: z.unknown().optional().describe('Max results to return (default: all over HTTP, 10 via the MCP tool).'),
};

const searchSchema = z.looseObject(searchShape);

const searchOperation = defineOperation<z.infer<typeof searchSchema>, Record<string, unknown>>({
  name: 'search',
  mutates: false,
  input: searchSchema,
  inputShape: searchShape,
  http: {
    method: 'GET',
    path: '/api/canvas/search',
  },
  mcp: {
    toolName: 'canvas_search',
    description:
      'Search for nodes by title or content keywords. Returns matching nodes ranked by relevance with snippets. Much faster than reading the full layout when you need to find specific nodes.',
    extraShape: {
      query: z.string().describe('Search query — matches against node titles, content, and file paths'),
      limit: z.number().optional().describe('Max results to return (default: 10)'),
      scope: z.enum(['active', 'library']).optional().describe('Search the active board or the full board library'),
      boardId: searchShape.boardId,
      folder: searchShape.folder,
    },
    // Map the MCP-facing `query` arg onto the wire's `q`. The handler caps by
    // `limit` on every transport; the MCP tool additionally defaults it to 10.
    buildInput: (input) => ({
      q: typeof input.query === 'string' ? input.query : '',
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
      ...(input.scope === 'library' || input.scope === 'active' ? { scope: input.scope } : {}),
      ...(typeof input.boardId === 'string' ? { boardId: input.boardId } : {}),
      ...(typeof input.folder === 'string' ? { folder: input.folder } : {}),
    }),
    formatResult: (result, input) => {
      const body = isRecord(result) ? result : {};
      const results = Array.isArray(body.results) ? body.results : [];
      const limit = typeof input.limit === 'number' ? input.limit : 10;
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                query: input.query,
                resultCount: results.length,
                results: results.slice(0, limit),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  },
  handler: (input) =>
    searchCanvasNodes(typeof input.q === 'string' ? input.q : '', {
      scope: input.scope === 'active' || input.scope === 'library' ? input.scope : undefined,
      boardId: input.boardId,
      folder: input.folder,
      limit: typeof input.limit === 'number' || typeof input.limit === 'string' ? input.limit : undefined,
    }),
});

/** Search without opening boards; HTTP, MCP and SDK share discovery and ranking. */
export function searchCanvasNodes(
  q: string,
  options: { scope?: 'active' | 'library'; boardId?: string; folder?: string; limit?: number | string } = {},
) {
  if (!q.trim()) {
    return { results: [], query: q };
  }
  const rawLimit = options.limit;
  const limit =
    typeof rawLimit === 'number'
      ? rawLimit
      : typeof rawLimit === 'string' && rawLimit.trim() !== ''
        ? Number(rawLimit)
        : Number.NaN;
  const hasFilter = options.boardId !== undefined || options.folder !== undefined;
  const library = options.scope === 'library' || (options.scope === undefined && hasFilter);
  const folder = options.folder === undefined ? undefined : normalizeBoardFolder(options.folder);
  const selectedBoards = canvasState
    .listBoards()
    .filter(
      (board) =>
        (options.boardId === undefined || board.id === options.boardId) &&
        (folder === undefined ||
          board.folder === folder ||
          (folder !== null && board.folder?.startsWith(`${folder}/`))),
    );
  const results = library
    ? selectedBoards.flatMap((board) => {
        const read = canvasState.readBoard(board.id, true);
        if (!read) return [];
        const cards = searchNodes(read.layout.nodes, q).map((result) => ({
          ...result,
          boardId: board.id,
          boardTitle: board.name,
          cardId: result.id,
        }));
        const readme = read.layout.nodes.find((node) => node.id === board.readmeNodeId);
        const readmeText = typeof readme?.data.content === 'string' ? readme.data.content : '';
        const score = searchRelevance(
          board.name,
          [
            [board.folder ?? '', 2],
            [readmeText, 1],
          ],
          q,
        );
        if (score > 0) {
          cards.unshift({
            id: board.id,
            type: 'board',
            title: board.name,
            snippet: searchSnippet(readmeText || board.folder || board.name, q),
            score,
            boardId: board.id,
            boardTitle: board.name,
            cardId: readme?.id ?? board.id,
          });
        }
        return cards;
      })
    : searchNodes(
        !hasFilter || selectedBoards.some((board) => board.id === canvasState.activeBoardId)
          ? canvasState.getLayout().nodes
          : [],
        q,
      ).map((result) => ({
        ...result,
        boardId: canvasState.activeBoardId,
        cardId: result.id,
      }));
  results.sort((a, b) => {
    const aKey = `${a.boardId ?? ''}/${a.id}`;
    const bKey = `${b.boardId ?? ''}/${b.id}`;
    return b.score - a.score || (aKey < bKey ? -1 : aKey > bKey ? 1 : 0);
  });
  const delivered = Number.isFinite(limit) && limit > 0 ? results.slice(0, Math.floor(limit)) : results;
  const qualifications = lifecycleQualifications(
    Date.now(),
    delivered.flatMap((result) => (result.boardId ? [{ boardId: result.boardId, cardId: result.cardId }] : [])),
  );
  return {
    results: delivered.map((result) => ({
      ...result,
      ...(result.boardId
        ? { qualification: qualifications[memoryKey({ boardId: result.boardId, cardId: result.cardId })] }
        : {}),
    })),
    query: q,
  };
}

// ── context.get ───────────────────────────────────────────────

const contextShape = {
  consumer: z.unknown().optional().describe('Stable consumer id used for the durable board-scoped cursor'),
  since: z.unknown().optional().describe('Explicit content revision; bypasses the durable consumer cursor'),
  budget: z.unknown().optional().describe('Maximum response size in UTF-16 code units'),
  contextDelivery: z
    .boolean()
    .optional()
    .describe('False prepares a brief without recording delivery or advancing a cursor.'),
  includeSteering: z.boolean().optional().describe('False omits steering for hosts that deliver it separately.'),
};
const contextSchema = z.looseObject(contextShape);

const contextOperation = defineOperation<z.infer<typeof contextSchema>, Record<string, unknown>>({
  name: 'context.get',
  mutates: false,
  input: contextSchema,
  inputShape: contextShape,
  http: {
    method: 'GET',
    path: '/api/canvas/context',
    readInput: (_req, params, url) => {
      const input: Record<string, unknown> = { ...Object.fromEntries(url.searchParams), ...params };
      for (const key of ['contextDelivery', 'includeSteering']) {
        if (input[key] === 'false') input[key] = false;
        else if (input[key] === 'true') input[key] = true;
      }
      return input;
    },
  },
  handler: (input) => {
    canvasState.refreshContextWorkCards();
    const active = canvasState.getActiveBoard();
    if (!active) return { boardContext: canvasState.getHomeBoardContext() };
    const consumer =
      typeof input.consumer === 'string' && input.consumer.trim() ? input.consumer.trim().slice(0, 200) : null;
    const explicitSince = input.since !== undefined;
    const sinceValue = explicitSince
      ? Number(input.since)
      : consumer
        ? canvasState.getContextBriefCursor(active.id, consumer)
        : null;
    const budgetValue = input.budget === undefined ? DEFAULT_CONTEXT_BRIEF_BUDGET : Number(input.budget);
    const budget = Number.isFinite(budgetValue)
      ? Math.min(MAX_CONTEXT_BRIEF_BUDGET, Math.max(0, Math.floor(budgetValue)))
      : DEFAULT_CONTEXT_BRIEF_BUDGET;

    // Capture the active target and revision synchronously. Library boards are
    // read from SQLite and are never opened or made writable by this operation.
    const compact = readLibrary();
    const library = compact.map(({ board }) => board);
    const revision = canvasState.getContentRevision();
    const pinnedNodeIds = [...canvasState.contextPinnedNodeIds];
    const linkedIds = new Map<string, string[]>();
    const graph = memoryGraph('full', compact);
    const graphNodes = new Map(graph.nodes.map((node) => [node.key, node]));
    const qualifiedTitle = (target: MemoryTarget): string | undefined => {
      const card = graphNodes.get(memoryKey(target));
      const board = graphNodes.get(memoryKey({ boardId: target.boardId }));
      return card && board ? (target.cardId ? `${board.title} / ${card.title}` : board.title) : undefined;
    };
    const connections = boardConnections(graph).filter((edge) => !edge.missing);
    const memoryRelations: Record<string, string[]> = {};
    for (const edge of graph.edges) {
      if (edge.kind === 'member') continue;
      // Local and outgoing card edges are compiled below with their revision marks.
      // Only incoming cross-board card edges need the library graph here.
      if (edge.kind === 'card' && (edge.source.boardId === edge.target.boardId || edge.target.boardId !== active.id))
        continue;
      for (const [source, target, direction] of [
        [edge.source, edge.target, '→'],
        [edge.target, edge.source, '←'],
      ] as const) {
        if (source.boardId !== active.id || !source.cardId) continue;
        const other = graphNodes.get(direction === '→' ? edge.to : edge.from);
        const kind = edge.kind === 'card' ? relationText({ ...edge, kind: edge.relationKind }) : edge.kind;
        memoryRelations[source.cardId] ??= [];
        memoryRelations[source.cardId].push(
          `${direction} ${kind}: ${qualifiedTitle(target) ?? other?.title ?? 'Missing target'} (${target.boardId}${target.cardId ? ` / ${target.cardId}` : ''})`,
        );
      }
    }
    for (const link of graph.unresolvedLinks) {
      if (link.source.boardId === active.id && link.source.cardId) {
        memoryRelations[link.source.cardId] ??= [];
        memoryRelations[link.source.cardId].push(`Unresolved wiki: [[${link.ref}]]`);
      }
    }
    for (const edge of connections) {
      const other =
        edge.source.boardId === active.id
          ? edge.target.boardId
          : edge.target.boardId === active.id
            ? edge.source.boardId
            : null;
      if (!other) continue;
      const ids = linkedIds.get(other) ?? [];
      if (edge.source.boardId === active.id && edge.source.cardId) ids.push(edge.source.cardId);
      linkedIds.set(other, ids);
    }
    // Determine which boards are in use before evaluating lifecycle clocks. The
    // same qualification pass filters retired cards and supplies source warnings.
    const fullReads = new Map<string, ReturnType<typeof canvasState.readBoard>>();
    for (const board of library) {
      if (board.id === active.id) continue;
      if (board.pin || linkedIds.has(board.id) || (active.folder && active.folder === board.folder))
        fullReads.set(board.id, canvasState.readBoard(board.id, true));
    }
    const qualifications = lifecycleQualifications(
      Date.now(),
      [...fullReads.keys()].map((boardId) => ({ boardId })),
      compact,
    );
    const included = (boardId: string, node: CanvasNodeState) =>
      !qualifications[memoryKey({ boardId, cardId: node.id })]?.retired;
    const layout = canvasState.getLayout();
    layout.nodes = layout.nodes.filter((node) => included(active.id, node));
    for (const [id, read] of fullReads) {
      if (read) read.layout.nodes = read.layout.nodes.filter((node) => included(id, node));
    }
    const libraryBoards: ContextBriefLibraryBoard[] = [];
    for (const board of library) {
      if (!linkedIds.has(board.id) && (!active.folder || active.folder !== board.folder)) continue;
      const read = fullReads.get(board.id);
      if (!read) continue;
      const readme = read.layout.nodes.find((node) => node.id === board.readmeNodeId);
      const pins = new Set(read.state.contextPins);
      libraryBoards.push({
        boardId: board.id,
        name: board.name,
        folder: board.folder,
        ...(readme
          ? {
              readme: {
                nodeId: readme.id,
                title: typeof readme.data.title === 'string' ? readme.data.title : readme.id,
                summary: summarizeNodeForAgentContext(readme, { defaultTextLength: 1_000, webpageTextLength: 1_000 }),
              },
            }
          : {}),
        pinnedTitles: read.layout.nodes
          .filter((node) => pins.has(node.id))
          .map((node) => ({
            nodeId: node.id,
            title: typeof node.data.title === 'string' ? node.data.title : node.id,
          })),
        linkIds: linkedIds.get(board.id) ?? [],
      });
    }
    // The brief is a map (vision move 0a and the maintainer's 2026-10-07 rule):
    // titles, short summaries and relations; the agent pulls what it wants in full.
    const title = (node: { id: string; data: Record<string, unknown> }) =>
      typeof node.data.title === 'string' && node.data.title ? node.data.title : node.id;
    const short = (node: CanvasNodeState) =>
      summarizeNodeForAgentContext(node, {
        defaultTextLength: BRIEF_SUMMARY_LENGTH,
        webpageTextLength: BRIEF_SUMMARY_LENGTH,
      });
    // Connections come from the shared graph; README summaries are read
    // only for the open board and pinned boards, so a large library stays cheap.
    const names = new Map(library.map((board) => [board.id, board.name]));
    const linksFrom = new Map<string, string[]>();
    for (const board of library) {
      linksFrom.set(
        board.id,
        connections.filter((edge) => edge.source.boardId === board.id).map((edge) => edge.target.boardId),
      );
    }
    const readmeSummary = (boardId: string): string | null => {
      const board = library.find((entry) => entry.id === boardId);
      if (!board?.readmeNodeId) return null;
      const nodes = boardId === active.id ? layout.nodes : (fullReads.get(boardId)?.layout.nodes ?? []);
      const readme = nodes.find((node) => node.id === board.readmeNodeId && node.type === 'markdown');
      return readme ? summarizeNodeForAgentContext(readme, { defaultTextLength: 1_000 }) : null;
    };
    const relationsOf = (boardId: string) => ({
      folder: library.find((board) => board.id === boardId)?.folder ?? null,
      readmeSummary: readmeSummary(boardId),
      readmeNodeId: library.find((board) => board.id === boardId)?.readmeNodeId ?? undefined,
      links: [...new Set((linksFrom.get(boardId) ?? []).flatMap((id) => names.get(id) ?? []))],
      backlinks: [
        ...new Set(
          [...linksFrom].filter(([, targets]) => targets.includes(boardId)).flatMap(([id]) => names.get(id) ?? []),
        ),
      ],
    });
    const overview = relationsOf(active.id);
    const pinReasons: Record<string, string> = {};
    for (const [nodeId, meta] of Object.entries(canvasState.getContextPinMeta())) {
      if (meta.reason) pinReasons[nodeId] = meta.reason;
    }
    const pinnedBoards: ContextBriefPinnedBoard[] = [];
    for (const board of library) {
      if (!board.pin || board.id === active.id) continue;
      const read = fullReads.get(board.id);
      if (!read) continue;
      const pins = new Set(read.state.contextPins);
      pinnedBoards.push({
        boardId: board.id,
        name: board.name,
        ...relationsOf(board.id),
        cards: read.layout.nodes
          .filter((node) => pins.has(node.id))
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((node) => ({ nodeId: node.id, title: title(node), summary: short(node) })),
      });
    }
    const entries: ContextBriefSourceEntry[] = layout.nodes
      .filter((node) => node.createdBy?.actor === 'human')
      .map((node) => ({
        sourceBoardId: active.id,
        nodeId: node.id,
        reason: 'human' as const,
        title: typeof node.data.title === 'string' ? node.data.title : node.id,
        text: short(node),
      }));
    entries.push(
      ...canvasState
        .getApprovalGates()
        .filter((item) => item.status === 'pending')
        .map((item) => ({
          sourceBoardId: active.id,
          nodeId: `approval:${item.id}`,
          reason: 'ask' as const,
          title: item.title,
          text: item.detail || item.action || 'Approval requested.',
        })),
      ...canvasState
        .getModeRequests()
        .filter((item) => item.status === 'pending')
        .map((item) => ({
          sourceBoardId: active.id,
          nodeId: `mode:${item.id}`,
          reason: 'ask' as const,
          title: `Mode request: ${item.mode}`,
          text: item.reason || 'Mode change requested.',
        })),
      ...canvasState
        .getElicitations()
        .filter((item) => item.status === 'pending')
        .map((item) => ({
          sourceBoardId: active.id,
          nodeId: `elicitation:${item.id}`,
          reason: 'ask' as const,
          title: 'Open question',
          text: item.prompt,
        })),
    );
    entries.push(
      ...(input.includeSteering === false
        ? []
        : canvasState.getPendingSteering({ consumer: consumer ?? undefined, limit: 50 })
      ).map((item) => ({
        sourceBoardId: active.id,
        nodeId: `steering:${item.id}`,
        reason: 'steer' as const,
        title: 'Human steering',
        text: item.message,
      })),
    );
    const result = compileContextBrief({
      qualifications,
      activeBoard: { boardId: active.id, name: active.name, folder: active.folder },
      nodes: layout.nodes,
      pinnedNodeIds,
      contentRevision: revision.revision,
      retentionFloor: revision.retentionFloor,
      tombstones: canvasState.readContentDelta(sinceValue ?? 0).deleted,
      since: explicitSince ? (Number.isSafeInteger(sinceValue) ? sinceValue : Number.NaN) : sinceValue,
      overview,
      memoryRelations,
      edges: layout.edges.map((edge) => ({
        from: edge.from,
        to: edge.to,
        toBoardId: edge.toBoardId,
        remoteTitle: edge.toBoardId
          ? (qualifiedTitle({ boardId: edge.toBoardId, cardId: edge.to }) ??
            `Missing target (${edge.toBoardId} / ${edge.to})`)
          : undefined,
        type: edge.type,
        kind: edge.kind,
        reason: edge.reason,
        label: edge.label ?? null,
        revision: edge.revision,
        changedBy: edge.changedBy,
        createdAt: edge.createdAt,
        changedAt: edge.changedAt,
      })),
      pinReasons,
      libraryBoards,
      pinnedBoards,
      entries,
      budget,
    });
    if (
      input.contextDelivery !== false &&
      consumer &&
      !explicitSince &&
      result.document &&
      result.nextCursor !== null &&
      !result.invalidCursor
    ) {
      canvasState.advanceContextBriefCursor(active.id, consumer, result.nextCursor);
    }
    return (result.document ?? {
      version: 1,
      budgetUnit: 'utf16-code-units',
      error: 'Budget is too small for the context envelope.',
    }) as unknown as Record<string, unknown>;
  },
});

// ── history.get (HTTP/CLI only — canvas://history stays a resource) ──

const historyGetShape = {};

const historyGetSchema = z.looseObject(historyGetShape);

const historyGetOperation = defineOperation<z.infer<typeof historyGetSchema>, Record<string, unknown>>({
  name: 'history.get',
  mutates: false,
  input: historyGetSchema,
  inputShape: historyGetShape,
  http: {
    method: 'GET',
    path: '/api/canvas/history',
  },
  handler: () => ({
    text: mutationHistory.toHumanReadable(),
    entries: mutationHistory.getSummaries(),
    top: mutationHistory.top(),
    canUndo: mutationHistory.canUndo(),
    canRedo: mutationHistory.canRedo(),
  }),
});

// ── canvas.undo / canvas.redo ─────────────────────────────────

async function formatUndoRedoResult(result: unknown, host: OperationMcpToolHost) {
  // Legacy MCP tools appended canUndo/canRedo from a follow-up history read.
  const history = await host.invoker().invoke('history.get', {});
  const historyBody = isRecord(history) ? history : {};
  const body = isRecord(result) ? result : {};
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ ...body, canUndo: historyBody.canUndo, canRedo: historyBody.canRedo }),
      },
    ],
  };
}

const undoShape = { expectedAgentMutationId: z.string().min(1).optional() };
const undoSchema = z.looseObject(undoShape);

const undoOperation = defineOperation<z.infer<typeof undoSchema>, Record<string, unknown>>({
  name: 'canvas.undo',
  mutates: false,
  input: undoSchema,
  inputShape: undoShape,
  http: {
    method: 'POST',
    path: '/api/canvas/undo',
  },
  mcp: {
    toolName: 'canvas_undo',
    description:
      'Undo the last canvas mutation. Returns a description of what was undone. Use this to backtrack when an approach is wrong — explore without fear.',
    formatResult: (result, _input, host) => formatUndoRedoResult(result, host),
  },
  transactionHandler: ({ expectedAgentMutationId }, ctx) => {
    if (expectedAgentMutationId !== undefined) throw new OperationError('Agent edit Undo requires local history.', 409);
    const result = canvasState.replayJournalEdit('undo', canvasState.boardWriter?.historyFloor?.() ?? 0);
    ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
    return result;
  },
  handler: async ({ expectedAgentMutationId }, ctx) => {
    if (expectedAgentMutationId !== undefined) {
      const top = mutationHistory.top();
      if (top?.actor !== 'agent' || top.id !== expectedAgentMutationId)
        throw new OperationError('That agent edit is no longer on top. Nothing was undone.', 409);
    }
    const entry = mutationHistory.undo();
    if (!entry) return { ok: false, description: 'Nothing to undo' };
    await syncCanvasRuntimeBackends();
    ctx.emit('canvas-viewport-update', { viewport: canvasState.viewport });
    ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
    ctx.emit('context-pins-changed', {
      count: canvasState.contextPinnedNodeIds.size,
      nodeIds: Array.from(canvasState.contextPinnedNodeIds),
    });
    ctx.emit('ax-state-changed', {});
    return { ok: true, description: `Undid: ${entry.description}` };
  },
});

const redoSchema = z.looseObject({});
const redoOperation = defineOperation<z.infer<typeof redoSchema>, Record<string, unknown>>({
  name: 'canvas.redo',
  mutates: false,
  input: redoSchema,
  inputShape: redoSchema.shape,
  http: {
    method: 'POST',
    path: '/api/canvas/redo',
  },
  mcp: {
    toolName: 'canvas_redo',
    description: 'Redo the last undone canvas mutation. Use after undo to re-apply a change.',
    formatResult: (result, _input, host) => formatUndoRedoResult(result, host),
  },
  transactionHandler: (_input, ctx) => {
    const result = canvasState.replayJournalEdit('redo', canvasState.boardWriter?.historyFloor?.() ?? 0);
    ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
    return result;
  },
  handler: async (_input, ctx) => {
    const entry = mutationHistory.redo();
    if (!entry) return { ok: false, description: 'Nothing to redo' };
    await syncCanvasRuntimeBackends();
    ctx.emit('canvas-viewport-update', { viewport: canvasState.viewport });
    ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
    ctx.emit('context-pins-changed', {
      count: canvasState.contextPinnedNodeIds.size,
      nodeIds: Array.from(canvasState.contextPinnedNodeIds),
    });
    ctx.emit('ax-state-changed', {});
    return { ok: true, description: `Redid: ${entry.description}` };
  },
});

// ── spatial.get (HTTP only — canvas://spatial-context stays a resource) ──

const spatialGetShape = { board: z.unknown().optional().describe('Board id to read without opening it.') };

const spatialGetSchema = z.looseObject(spatialGetShape);

const spatialGetOperation = defineOperation<z.infer<typeof spatialGetSchema>, Record<string, unknown>>({
  name: 'spatial.get',
  mutates: false,
  input: spatialGetSchema,
  inputShape: spatialGetShape,
  http: {
    method: 'GET',
    path: '/api/canvas/spatial-context',
  },
  handler: ({ board }) => {
    const target = readTargetBoard(board);
    const layout = target.layout;
    return {
      ...(layout.boardContext ? { boardContext: layout.boardContext } : {}),
      ...buildSpatialContext(layout.nodes, layout.edges, target.pinnedNodeIds, layout.annotations),
    };
  },
});

// ── summary.get (HTTP only — canvas://summary stays a resource) ──

const summaryGetShape = { board: z.unknown().optional().describe('Board id to read without opening it.') };

const summaryGetSchema = z.looseObject(summaryGetShape);

const summaryGetOperation = defineOperation<z.infer<typeof summaryGetSchema>, Record<string, unknown>>({
  name: 'summary.get',
  mutates: false,
  input: summaryGetSchema,
  inputShape: summaryGetShape,
  http: {
    method: 'GET',
    path: '/api/canvas/summary',
  },
  handler: ({ board }) => {
    const target = readTargetBoard(board, 'summary');
    return buildCanvasSummary(target.layout, target.pinnedNodeIds);
  },
});

export const queryOperations: Operation[] = [
  pinOperation,
  searchOperation,
  contextOperation,
  historyGetOperation,
  undoOperation,
  redoOperation,
  spatialGetOperation,
  summaryGetOperation,
];
