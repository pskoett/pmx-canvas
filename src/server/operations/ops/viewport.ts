/**
 * Slice 2 operations (plan-005): arrange / node.focus / view.fit /
 * canvas.clear.
 *
 * Event notes (matching the legacy handlers exactly):
 * - arrange: arrangeCanvasNodes records its own compound history entry; the
 *   registry emits the single canvas-layout-update (mutates: true).
 * - node.focus: emits ax-state-changed, canvas-viewport-update (when panning),
 *   then canvas-focus-node via ctx.emit; the registry appends the final
 *   canvas-layout-update.
 * - view.fit: mutates: false with a manual canvas-viewport-update emit.
 *
 * This module must never import server.ts or index.ts.
 */
import { z } from 'zod';
import { tourSchema, rectSchema, cameraSchema, tourStopSchema, tourPresenterSchema } from '../../../shared/tour.js';
import { canvasState, type CanvasNodeState } from '../../canvas-state.js';
import {
  arrangeCanvasNodes,
  clearCanvas,
  fitCanvasView,
  getClientViewportSize,
  saveCanvasSnapshotWithReuse,
  setClientViewportSize,
} from '../../canvas-operations.js';
import { validateCanvasLayout } from '../../canvas-validation.js';
import { currentTour, exitTour, goToTourStop, moveCamera } from '../../tour-control.js';
import {
  defineBoardOperation,
  defineOperation,
  OperationError,
  type Operation,
  type OperationContext,
} from '../types.js';
import { closeNodeAppSession, isRecord } from './nodes.js';
import { boardApproval } from './boards.js';

// ── arrange ───────────────────────────────────────────────────

const arrangeShape = {
  layout: z.unknown().optional().describe('Arrangement layout: grid (default), column, or flow'),
};

const arrangeSchema = z.looseObject(arrangeShape);

const arrangeOperation = defineBoardOperation<z.infer<typeof arrangeSchema>, Record<string, unknown>>({
  name: 'arrange',
  mutates: true,
  input: arrangeSchema,
  inputShape: arrangeShape,
  http: {
    method: 'POST',
    path: '/api/canvas/arrange',
  },
  mcp: {
    toolName: 'canvas_arrange',
    description:
      'Auto-arrange all nodes on the canvas. Layouts: grid (default), column (vertical stack), flow (horizontal row).',
    extraShape: {
      layout: z.enum(['grid', 'column', 'flow']).optional().describe('Arrangement layout (default: grid)'),
    },
    // Legacy tool reported { ok: true, layout } regardless of the arrange
    // result (it ignored the arranged count and validation outcome).
    formatResult: (result, input) => ({
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({ ok: true, layout: typeof input.layout === 'string' ? input.layout : 'grid' }),
        },
      ],
    }),
  },
  handler: (input) => {
    const layout = typeof input.layout === 'string' ? input.layout : 'grid';
    if (!['grid', 'column', 'flow'].includes(layout)) {
      throw new OperationError(`Invalid layout: "${layout}". Use: grid, column, flow`);
    }
    // arrangeCanvasNodes records its own single compound history entry —
    // nothing else here may record (no double-record).
    const result = arrangeCanvasNodes(layout as 'grid' | 'column' | 'flow');
    const validation = validateCanvasLayout(canvasState.getLayout());
    return {
      ok: validation.ok,
      arranged: result.arranged,
      layout: result.layout,
      ...(validation.ok ? {} : { validation, collisions: validation.summary.collisions }),
    };
  },
});

// ── node.focus ────────────────────────────────────────────────

const focusShape = {
  id: z.unknown().optional().describe('Node ID to focus on'),
  noPan: z.unknown().optional().describe('If true, raise/select the node without panning the viewport. Default false.'),
};

const focusSchema = z.looseObject(focusShape);

export function focusNodeCore(
  node: CanvasNodeState,
  noPan: boolean,
  source: 'api' | 'sdk',
  emit: OperationContext['emit'],
) {
  if (!noPan) {
    // screen = world * scale + viewport. Keep the margin fixed in screen pixels.
    const scale = canvasState.viewport.scale || 1;
    canvasState.setViewport({ x: 64 - node.position.x * scale, y: 96 - node.position.y * scale });
  }
  const focus = canvasState.setAxFocus([node.id], { source, recordHistory: false });
  emit('ax-state-changed', { focus });
  // Send the fallback first so the browser can refine it for the actual canvas region.
  if (!noPan) emit('canvas-viewport-update', { viewport: canvasState.viewport });
  emit('canvas-focus-node', { nodeId: node.id, noPan });
  return focus;
}

const focusOperation = defineOperation<z.infer<typeof focusSchema>, Record<string, unknown>>({
  name: 'node.focus',
  mutates: true,
  input: focusSchema,
  inputShape: focusShape,
  http: {
    method: 'POST',
    path: '/api/canvas/focus',
  },
  mcp: {
    toolName: 'canvas_focus_node',
    description:
      "Bring a node into focus. By default the viewport pans so the node is centered. Pass noPan=true to raise/select the node without moving the human's camera (useful when reacting to background events without disrupting the human's current view).",
    extraShape: {
      id: z.string().describe('Node ID to focus on'),
      noPan: z
        .boolean()
        .optional()
        .describe('If true, raise/select the node without panning the viewport. Default false.'),
    },
    formatResult: (result) => {
      const body = isRecord(result) ? result : {};
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ ok: true, focused: body.focused, panned: body.panned }),
          },
        ],
      };
    },
  },
  handler: (input, ctx) => {
    const body: Record<string, unknown> = input;
    const nodeId = typeof body.id === 'string' ? body.id : '';
    if (!nodeId) throw new OperationError('Missing id.');
    const node = canvasState.getNode(nodeId);
    if (!node) throw new OperationError(`Node "${nodeId}" not found.`, 404);
    const noPan = body.noPan === true;
    if (noPan) {
      const maxZ = canvasState.getLayout().nodes.reduce((max, layoutNode) => Math.max(max, layoutNode.zIndex), 0);
      canvasState.updateNode(nodeId, { zIndex: maxZ + 1 });
    }
    const focus = focusNodeCore(node, noPan, 'api', ctx.emit);
    return { ok: true, focused: nodeId, panned: !noPan, axFocus: focus };
  },
});

// ── view.fit ──────────────────────────────────────────────────

const fitShape = {
  width: z.number().optional().catch(undefined).describe('Viewport width used for fit math (default 1440)'),
  height: z.number().optional().catch(undefined).describe('Viewport height used for fit math (default 900)'),
  padding: z.number().optional().catch(undefined).describe('World-space padding around fitted nodes (default 60)'),
  maxScale: z.number().optional().catch(undefined).describe('Maximum zoom scale (default 1)'),
  nodeIds: z.unknown().optional().describe('Optional node IDs to fit instead of the whole canvas'),
};

const fitSchema = z.looseObject(fitShape);

const fitOperation = defineOperation<z.infer<typeof fitSchema>, Record<string, unknown>>({
  name: 'view.fit',
  mutates: false,
  input: fitSchema,
  inputShape: fitShape,
  http: {
    method: 'POST',
    path: '/api/canvas/fit',
  },
  mcp: {
    toolName: 'canvas_fit_view',
    description:
      'Fit the canvas viewport to all nodes or a selected subset. Useful before screenshots and whole-board review.',
    extraShape: {
      nodeIds: z.array(z.string()).optional().describe('Optional node IDs to fit instead of the whole canvas'),
    },
    formatResult: (result) => ({
      content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
    }),
  },
  handler: (input, ctx) => {
    const body: Record<string, unknown> = input;
    const nodeIds = Array.isArray(body.nodeIds)
      ? body.nodeIds.filter((id): id is string => typeof id === 'string')
      : undefined;
    const result = fitCanvasView({
      ...(typeof body.width === 'number' ? { width: body.width } : {}),
      ...(typeof body.height === 'number' ? { height: body.height } : {}),
      ...(typeof body.padding === 'number' ? { padding: body.padding } : {}),
      ...(typeof body.maxScale === 'number' ? { maxScale: body.maxScale } : {}),
      ...(nodeIds ? { nodeIds } : {}),
    });
    ctx.emit('canvas-viewport-update', { viewport: result.viewport });
    return result as unknown as Record<string, unknown>;
  },
});

// ── canvas.clear ──────────────────────────────────────────────

function clearBoard() {
  for (const node of canvasState.getLayout().nodes) closeNodeAppSession(node);
  clearCanvas();
  return { ok: true };
}

const confirmedClear = z.object({
  targetBoardId: z.string(),
  confirmName: z.string(),
  stamp: z.string(),
});
const clearWithSnapshot = defineOperation({
  name: 'canvas.clear-with-snapshot',
  mutates: true,
  input: confirmedClear,
  inputShape: confirmedClear.shape,
  http: { method: 'POST', path: '/api/canvas/clear-with-snapshot' },
  handler: ({ targetBoardId, confirmName, stamp }) => {
    const board = boardApproval(targetBoardId);
    if (board.name !== confirmName || canvasState.activeBoardId !== targetBoardId || board.stamp !== stamp)
      throw new OperationError('Board changed. Request approval again.', 409);
    const { snapshot } = saveCanvasSnapshotWithReuse(`Before clearing ${board.name}`);
    if (!snapshot) throw new OperationError('Failed to save snapshot');
    return { ...clearBoard(), snapshot: snapshot.id };
  },
});

const clearShape = {};

const clearSchema = z.looseObject(clearShape);

const clearOperation = defineOperation<z.infer<typeof clearSchema>, Record<string, unknown>>({
  name: 'canvas.clear',
  mutates: true,
  input: clearSchema,
  inputShape: clearShape,
  http: {
    method: 'POST',
    path: '/api/canvas/clear',
  },
  mcp: {
    toolName: 'canvas_clear',
    description: 'Remove all nodes and edges from the canvas. Use with caution.',
    formatResult: () => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, cleared: true }) }],
    }),
  },
  handler: clearBoard,
});

// ── viewport.set (plan-009 C1 slice 3) ────────────────────────

const viewportSetShape = {
  x: z.unknown().optional().describe('Viewport x offset'),
  y: z.unknown().optional().describe('Viewport y offset'),
  scale: z.unknown().optional().describe('Viewport zoom scale'),
  center: z
    .unknown()
    .optional()
    .describe('World point {x, y} to centre in the canvas area (instead of x/y); uses scale or the current zoom'),
  recordHistory: z.unknown().optional().describe('Pass false to skip the undo-history entry'),
  clientId: z.string().min(1).max(128).optional().describe('Originating workbench tab; echoed with camera updates'),
  clientWidth: z.unknown().optional().describe("The reporting client's window width in CSS pixels"),
  clientHeight: z.unknown().optional().describe("The reporting client's window height in CSS pixels"),
  clientInsets: z
    .object({ top: z.number().finite().nonnegative(), bottom: z.number().finite().nonnegative() })
    .optional()
    .describe('Measured floating chrome above and below the canvas, in CSS pixels'),
};

const viewportSetSchema = z.looseObject(viewportSetShape);

const viewportSetOperation = defineOperation<z.infer<typeof viewportSetSchema>, Record<string, unknown>>({
  name: 'viewport.set',
  mutates: false,
  input: viewportSetSchema,
  inputShape: viewportSetShape,
  http: {
    method: 'POST',
    path: '/api/canvas/viewport',
  },
  // Legacy wire: emits canvas-viewport-update (never a layout update).
  handler: (input, ctx) => {
    const body: Record<string, unknown> = input;
    // The browser piggybacks its real window size here so a later agent `fit`
    // sizes to the human's actual window instead of a hardcoded 1440x900
    // (0.4.6 orb feedback #2).
    setClientViewportSize(body.clientWidth, body.clientHeight, input.clientInsets);
    // A size-only report is not a camera command. Echoing the stored camera
    // here would cancel an in-flight browser focus with its stale fallback.
    const center = body.center;
    if (center === undefined && ![body.x, body.y, body.scale].some((value) => typeof value === 'number'))
      return { ok: true };
    const scale = typeof body.scale === 'number' ? body.scale : canvasState.viewport.scale;
    let next = {
      x: typeof body.x === 'number' ? body.x : canvasState.viewport.x,
      y: typeof body.y === 'number' ? body.y : canvasState.viewport.y,
      scale,
    };
    if (center !== undefined) {
      if (!isRecord(center) || typeof center.x !== 'number' || typeof center.y !== 'number') {
        throw new OperationError('center must be a world point {x, y}.');
      }
      if (body.x !== undefined || body.y !== undefined) throw new OperationError('Pass center or x/y, not both.');
      // Screen-space translate (architecture rule 9): put the world point at
      // the middle of the canvas area the browser last reported (fit's default
      // size when no tab has reported one).
      const area = getClientViewportSize() ?? { width: 1440, height: 900 };
      next = { x: area.width / 2 - center.x * scale, y: area.height / 2 - center.y * scale, scale };
    }
    const current = canvasState.viewport;
    // Re-sending the current camera (every touch tap does) is not an edit: recording it
    // would add a no-op undo step and discard the redo history.
    const unchanged = next.x === current.x && next.y === current.y && next.scale === current.scale;
    if (body.recordHistory === false || unchanged) {
      canvasState.withSuppressedRecording(() => {
        canvasState.setViewport(next);
      });
    } else {
      canvasState.setViewport(next);
    }
    ctx.emit('canvas-viewport-update', {
      viewport: canvasState.viewport,
      ...(input.clientId ? { clientId: input.clientId } : {}),
    });
    return { ok: true, viewport: canvasState.viewport };
  },
});

const tourSetShape = { tour: tourSchema.nullable().describe('Ordered camera stops, or null to derive from groups') };
const tourSetOperation = defineOperation({
  name: 'tour.set',
  mutates: true,
  input: z.object(tourSetShape),
  inputShape: tourSetShape,
  http: { method: 'POST', path: '/api/canvas/tour' },
  mcp: { toolName: 'canvas_set_tour', description: 'Persist an ordered board presentation tour.' },
  handler: (input) => {
    canvasState.setTour(input.tour);
    return { ok: true };
  },
});
const tourGetOperation = defineOperation({
  name: 'tour.get',
  mutates: false,
  input: z.object({}),
  inputShape: {},
  http: { method: 'GET', path: '/api/canvas/tour' },
  mcp: {
    toolName: 'canvas_get_tour',
    description: 'Read the board tour, deriving groups in reading order when absent.',
  },
  handler: () => currentTour(),
});

// ── tour.go / tour.exit / camera.move ────────────────────────
// Navigation only (mutates: false, PRESENCE_EXEMPT_OPS): no undo entry, no
// writer activity, no scope-fence check. The browser animates.

const tourGoShape = {
  stop: z.number().int().nonnegative().optional().describe('Zero-based stop index to go to'),
  step: z.enum(['next', 'previous']).optional().describe('Step relative to the current stop (clamped at the ends)'),
  presenter: tourPresenterSchema.optional().describe('Document intent order and expected board activation'),
  present: z
    .boolean()
    .optional()
    .describe(
      'Start presenting in viewers that are not presenting yet (default true; false only moves presenting viewers)',
    ),
};
const tourGoOperation = defineOperation({
  name: 'tour.go',
  mutates: false,
  input: z.object(tourGoShape),
  inputShape: tourGoShape,
  http: { method: 'POST', path: '/api/canvas/tour/go' },
  mcp: {
    toolName: 'canvas_tour_go',
    description: 'Go to a tour stop (index, next or previous) in presenting viewers.',
  },
  handler: (input, ctx) => {
    if ((input.stop === undefined) === (input.step === undefined)) {
      throw new OperationError('Give exactly one of stop (index) or step ("next" | "previous").');
    }
    const result = goToTourStop(input.stop ?? (input.step as 'next' | 'previous'), input.presenter);
    if (!('superseded' in result)) ctx.emit('canvas-tour-step', { ...result, present: input.present !== false });
    return { ok: true, ...result };
  },
});

const tourExitShape = { presenter: tourGoShape.presenter };
const tourExitOperation = defineOperation({
  name: 'tour.exit',
  mutates: false,
  input: z.object(tourExitShape),
  inputShape: tourExitShape,
  http: { method: 'POST', path: '/api/canvas/tour/exit' },
  mcp: { toolName: 'canvas_tour_exit', description: 'Leave presentation in every viewer.' },
  handler: (input, ctx) => {
    const result = exitTour(input.presenter);
    if (!('superseded' in result)) ctx.emit('canvas-tour-exit', { ...result });
    return { ok: true, ...result };
  },
});

const cameraMoveShape = {
  nodeId: z.string().optional().describe('Node or group id to frame'),
  rect: rectSchema.optional().describe('World-space box { x, y, width, height } to frame'),
  viewport: cameraSchema.optional().describe('Exact screen-space camera { x, y, scale }'),
  duration: tourStopSchema.shape.duration.describe('Move time in seconds (default 1; 0 jumps)'),
  easing: tourStopSchema.shape.easing.describe('linear | ease-in-out (default) | ease-out'),
  padding: tourStopSchema.shape.padding.describe('Screen pixels around a node/rect target (default 40)'),
  pullback: tourStopSchema.shape.pullback.describe('Mid-move log-zoom pull-back, 0–4 (default 0)'),
};
const cameraMoveOperation = defineOperation({
  name: 'camera.move',
  mutates: false,
  input: z.object(cameraMoveShape),
  inputShape: cameraMoveShape,
  http: { method: 'POST', path: '/api/canvas/camera/move' },
  mcp: {
    toolName: 'canvas_camera_move',
    description: 'Ease the camera to a node, a world rect or an exact viewport over a duration.',
  },
  handler: (input, ctx) => {
    const { nodeId, rect, viewport, ...options } = input;
    const targets = [
      ...(nodeId !== undefined ? [{ nodeId }] : []),
      ...(rect !== undefined ? [{ rect }] : []),
      ...(viewport !== undefined ? [{ viewport }] : []),
    ];
    if (targets.length !== 1) throw new OperationError('Give exactly one of nodeId, rect or viewport.');
    const result = moveCamera({ target: targets[0], ...options });
    ctx.emit('canvas-camera-move', result);
    return { ok: true, ...result };
  },
});

export const viewportOperations: Operation[] = [
  tourSetOperation,
  tourGetOperation,
  tourGoOperation,
  tourExitOperation,
  cameraMoveOperation,
  arrangeOperation,
  focusOperation,
  fitOperation,
  clearOperation,
  clearWithSnapshot,
  viewportSetOperation,
];
