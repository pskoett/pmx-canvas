/**
 * Slice 2 operations (plan-005): edge.add / edge.remove.
 *
 * This module must never import server.ts or index.ts.
 */
import { z } from 'zod';
import { relationKindSchema, relationReasonSchema } from '../../../shared/relations.js';
import { canvasState, type CanvasEdge } from '../../canvas-state.js';
import { addCanvasEdge, removeCanvasEdge, updateCanvasEdge } from '../../canvas-operations.js';
import { readJsonValue } from '../http.js';
import { defineBoardOperation, OperationError, type Operation } from '../types.js';
import { isRecord } from './nodes.js';

const VALID_EDGE_TYPES = new Set(['relation', 'depends-on', 'flow', 'references']);
const VALID_EDGE_STYLES = new Set(['solid', 'dashed', 'dotted']);

// ── edge.add ──────────────────────────────────────────────────

const edgeAddShape = {
  destinationBoardId: z.string().min(1).optional().describe('Board owning the source and edge; does not activate it'),
  requestId: z.string().min(1).optional().describe('Logical creation identity for retry-safe edge creation'),
  intentId: z
    .string()
    .optional()
    .catch(undefined)
    .describe(
      'Ghost intent id returned by canvas_intent signal. A human veto blocks this mutation; quiet expiry lets it proceed unlinked.',
    ),
  from: z.string().optional().catch(undefined).describe('Source node ID'),
  to: z.string().optional().catch(undefined).describe('Target node ID'),
  toBoardId: z
    .string()
    .min(1)
    .optional()
    .describe('Target board ID for a cross-board edge; independent of the source destinationBoardId'),
  fromSearch: z
    .string()
    .optional()
    .catch(undefined)
    .describe('Resolve the source node by exact or fuzzy title/content search'),
  toSearch: z
    .string()
    .optional()
    .catch(undefined)
    .describe('Resolve the target node by exact or fuzzy title/content search'),
  type: z.unknown().optional().describe('Edge type: flow, depends-on, relation, or references'),
  kind: relationKindSchema
    .optional()
    .describe('Open semantic kind, e.g. supports, contradicts, derived-from, supersedes'),
  reason: relationReasonSchema.optional().describe('Why this relation exists'),
  label: z.unknown().optional().describe('Edge label text'),
  style: z.unknown().optional().describe('Optional edge stroke style: solid, dashed, or dotted'),
  animated: z.unknown().optional().describe('Animate the edge stroke'),
};

const edgeAddSchema = z.looseObject(edgeAddShape);

const edgeAddOperation = defineBoardOperation<z.infer<typeof edgeAddSchema>, CanvasEdge>({
  name: 'edge.add',
  mutates: true,
  input: edgeAddSchema,
  inputShape: edgeAddShape,
  http: {
    method: 'POST',
    path: '/api/canvas/edge',
  },
  mcp: {
    toolName: 'canvas_add_edge',
    description:
      'Connect cards with an edge to show a relationship: flow (sequential), depends-on (dependency), relation (general), references (cross-reference).',
    extraShape: {
      type: z.enum(['flow', 'depends-on', 'relation', 'references']).describe('Edge type'),
      label: z.string().optional().describe('Edge label text'),
      style: z.enum(['solid', 'dashed', 'dotted']).optional().describe('Optional edge stroke style'),
      animated: z.boolean().optional().describe('Animate the edge stroke'),
    },
    buildInput: (input) => {
      if (!input.from && !input.fromSearch) {
        throw new OperationError('Provide either "from" or "fromSearch".');
      }
      if (!input.to && !input.toSearch) {
        throw new OperationError('Provide either "to" or "toSearch".');
      }
      return input;
    },
    formatResult: (result) => {
      const body = isRecord(result) ? result : {};
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                id: body.id,
                from: body.from,
                to: body.to,
                ...(body.toBoardId ? { toBoardId: body.toBoardId } : {}),
                type: body.type,
                kind: body.kind,
                reason: body.reason,
                label: body.label,
                style: body.style,
                animated: body.animated,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  },
  handler: (input, ctx) => {
    const body: Record<string, unknown> = input;
    const rawType = body.type;
    const style = typeof body.style === 'string' ? body.style : undefined;
    if (!rawType || (!body.from && !body.fromSearch) || (!body.to && !body.toSearch)) {
      throw new OperationError('Missing required fields: type plus from/fromSearch and to/toSearch.');
    }
    if (typeof rawType !== 'string' || !VALID_EDGE_TYPES.has(rawType)) {
      throw new OperationError(`Invalid edge type: "${String(rawType)}".`);
    }
    if (style && !VALID_EDGE_STYLES.has(style)) {
      throw new OperationError(`Invalid edge style: "${style}". Use solid, dashed, or dotted.`);
    }
    try {
      const edge = addCanvasEdge({
        destinationBoardId: input.destinationBoardId,
        requestId: input.requestId,
        intentId: input.intentId,
        ...(typeof body.from === 'string' ? { from: body.from } : {}),
        ...(typeof body.to === 'string' ? { to: body.to } : {}),
        ...(typeof body.toBoardId === 'string' ? { toBoardId: body.toBoardId } : {}),
        ...(typeof body.fromSearch === 'string' ? { fromSearch: body.fromSearch } : {}),
        ...(typeof body.toSearch === 'string' ? { toSearch: body.toSearch } : {}),
        type: rawType as CanvasEdge['type'],
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
        ...(body.label ? { label: String(body.label) } : {}),
        ...(style ? { style: style as CanvasEdge['style'] } : {}),
        ...(body.animated !== undefined ? { animated: Boolean(body.animated) } : {}),
      });
      ctx.captureActivity?.(edge);
      return edge;
    } catch (error) {
      if (error instanceof OperationError) throw error;
      throw new OperationError(error instanceof Error ? error.message : 'Duplicate or self-edge.');
    }
  },
  serialize: (edge) => ({ ok: true, ...edge }),
});

// ── edge.update ───────────────────────────────────────────────

const edgeUpdateShape = {
  id: z.string().optional().catch(undefined).describe('Edge ID to update'),
  type: z.unknown().optional().describe('New edge type: flow, depends-on, relation, or references'),
  kind: relationKindSchema.nullable().optional().describe('Semantic kind; null clears it'),
  reason: relationReasonSchema.nullable().optional().describe('Why this relation exists; null clears it'),
  label: z.unknown().optional().describe('New label text; empty string or null clears the label'),
  style: z.unknown().optional().describe('New stroke style: solid, dashed, or dotted'),
  animated: z.unknown().optional().describe('Animate the edge stroke'),
};

const edgeUpdateSchema = z.looseObject(edgeUpdateShape);

const edgeUpdateOperation = defineBoardOperation<z.infer<typeof edgeUpdateSchema>, CanvasEdge>({
  name: 'edge.update',
  mutates: true,
  input: edgeUpdateSchema,
  inputShape: edgeUpdateShape,
  http: {
    method: 'PATCH',
    path: '/api/canvas/edge/:id',
  },
  mcp: {
    toolName: 'canvas_update_edge',
    description: 'Update an existing edge in place: change its label, type, stroke style, or animation.',
    extraShape: {
      id: z.string().describe('Edge ID to update'),
      type: z.enum(['flow', 'depends-on', 'relation', 'references']).optional().describe('New edge type'),
      label: z.string().nullable().optional().describe('New label text; empty string or null clears the label'),
      style: z.enum(['solid', 'dashed', 'dotted']).optional().describe('New stroke style'),
      animated: z.boolean().optional().describe('Animate the edge stroke'),
    },
    formatResult: (result) => {
      const body = isRecord(result) ? result : {};
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                id: body.id,
                type: body.type,
                kind: body.kind,
                reason: body.reason,
                label: body.label,
                style: body.style,
                animated: body.animated,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  },
  handler: (input) => {
    const body: Record<string, unknown> = input;
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) {
      throw new OperationError('Missing required field: id.');
    }
    const patch: Partial<Pick<CanvasEdge, 'type' | 'kind' | 'reason' | 'label' | 'style' | 'animated'>> = {};
    if ('kind' in input) patch.kind = input.kind ?? undefined;
    if ('reason' in input) patch.reason = input.reason || undefined;
    if ('type' in body && body.type !== undefined) {
      if (typeof body.type !== 'string' || !VALID_EDGE_TYPES.has(body.type)) {
        throw new OperationError(`Invalid edge type: "${String(body.type)}".`);
      }
      patch.type = body.type as CanvasEdge['type'];
    }
    if ('label' in body) {
      // Empty string / null clears the label; the state layer drops undefined.
      patch.label = typeof body.label === 'string' && body.label.length > 0 ? body.label : undefined;
    }
    if ('style' in body && body.style !== undefined) {
      if (typeof body.style !== 'string' || !VALID_EDGE_STYLES.has(body.style)) {
        throw new OperationError(`Invalid edge style: "${String(body.style)}". Use solid, dashed, or dotted.`);
      }
      patch.style = body.style as CanvasEdge['style'];
    }
    if ('animated' in body && body.animated !== undefined) {
      patch.animated = Boolean(body.animated);
    }
    if (Object.keys(patch).length === 0) {
      throw new OperationError('Nothing to update: provide type, label, style, or animated.');
    }
    try {
      return updateCanvasEdge(id, patch);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Edge update failed.';
      throw new OperationError(message, message.includes('not found') ? 404 : 400);
    }
  },
  serialize: (edge) => ({ ok: true, ...edge }),
});

// ── edge.remove ───────────────────────────────────────────────

const edgeRemoveShape = {
  id: z.string().optional().catch(undefined).describe('Edge ID to remove'),
  edge_id: z.string().optional().catch(undefined).describe('Alias for id (legacy HTTP body field)'),
};

const edgeRemoveSchema = z.looseObject(edgeRemoveShape);

const edgeRemoveOperation = defineBoardOperation<z.infer<typeof edgeRemoveSchema>, Record<string, unknown>>({
  name: 'edge.remove',
  mutates: true,
  input: edgeRemoveSchema,
  inputShape: edgeRemoveShape,
  http: {
    method: 'DELETE',
    path: '/api/canvas/edge',
    // Legacy clients send `{ edge_id }` in the DELETE body (RemoteCanvasAccess
    // did); the invoker sends it as a query param — accept both.
    readInput: async (req, params, url) => {
      const query: Record<string, string> = {};
      url.searchParams.forEach((value, key) => {
        query[key] = value;
      });
      const body = await readJsonValue(req);
      const record = isRecord(body) ? body : {};
      return { ...query, ...record, ...params };
    },
  },
  mcp: {
    toolName: 'canvas_remove_edge',
    description: 'Remove an edge from the canvas.',
    extraShape: {
      id: z.string().describe('Edge ID to remove'),
    },
    formatResult: (result) => ({
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    }),
  },
  handler: ({ edge_id, id }) => {
    const edgeId = edge_id ?? id ?? '';
    if (!edgeId) {
      throw new OperationError('Missing edge_id.');
    }
    const { removed } = removeCanvasEdge(edgeId);
    if (!removed) {
      throw new OperationError(`Edge "${edgeId}" not found.`, 404);
    }
    return { ok: true, removed: edgeId };
  },
});

const connectShape = { nodeIds: z.array(z.string()).min(2), expectedCount: z.number().int().nonnegative() };
const connectSelection = defineBoardOperation({
  name: 'edge.connect-selection',
  mutates: true,
  input: z.object(connectShape),
  inputShape: connectShape,
  http: { method: 'POST', path: '/api/canvas/connect-selection' },
  handler: ({ nodeIds, expectedCount }) => ({ ok: true, added: canvasState.connectSelection(nodeIds, expectedCount) }),
});

export const edgeOperations: Operation[] = [
  edgeAddOperation,
  edgeUpdateOperation,
  edgeRemoveOperation,
  connectSelection,
];
