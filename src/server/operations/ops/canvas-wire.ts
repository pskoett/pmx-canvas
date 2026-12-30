/**
 * Canvas wire ops (plan-009 C1 slice 3): theme.get / theme.set /
 * canvas.apply-updates — the remaining simple browser-client routes
 * (GET+POST /api/canvas/theme, POST /api/canvas/update), wire-identical to
 * the legacy server.ts handlers they replace. HTTP-only: no MCP tools.
 *
 * This module must never import server.ts or index.ts.
 */
import { z } from 'zod';
import { workspaceSettingsPatchSchema } from '../../../shared/workspace-settings.js';
import { normalizeCanvasTheme } from '../../canvas-db.js';
import { applyCanvasNodeUpdates } from '../../canvas-operations.js';
import { canvasState } from '../../canvas-state.js';
import { CANVAS_THEMES, isCanvasTheme } from '../../../shared/themes.js';
import { defineBoardOperation, defineOperation, OperationError, type Operation } from '../types.js';

const emptyShape = {};
const emptySchema = z.looseObject(emptyShape);

const themeGetOperation = defineOperation<z.infer<typeof emptySchema>, Record<string, unknown>>({
  name: 'theme.get',
  mutates: false,
  input: emptySchema,
  inputShape: emptyShape,
  http: {
    method: 'GET',
    path: '/api/canvas/theme',
  },
  handler: () => ({ ok: true, theme: canvasState.theme }),
});

const themeSetShape = {
  theme: z
    .unknown()
    .optional()
    .describe(
      'Theme name from the canvas theme registry (e.g. dark, light, high-contrast, midnight, sepia, arctic, ember, forest, volt)',
    ),
};
const themeSetSchema = z.looseObject(themeSetShape);

const themeSetOperation = defineOperation<z.infer<typeof themeSetSchema>, Record<string, unknown>>({
  name: 'theme.set',
  mutates: false,
  input: themeSetSchema,
  inputShape: themeSetShape,
  http: {
    method: 'POST',
    path: '/api/canvas/theme',
  },
  handler: (input, ctx) => {
    // Reject unknown names instead of silently keeping the prior theme
    // (0.4.2 report: the soft-accept made typos look like successes).
    if (input.theme !== undefined && !isCanvasTheme(input.theme)) {
      throw new OperationError(
        `Unknown theme ${JSON.stringify(input.theme)}. Valid themes: ${CANVAS_THEMES.join(', ')}.`,
      );
    }
    const theme = normalizeCanvasTheme(input.theme, canvasState.theme);
    const next = canvasState.setTheme(theme);
    ctx.emit('theme-changed', { theme: next });
    return { ok: true, theme: next };
  },
});

const applyUpdatesShape = {
  arrange: z.literal(true).optional(),
  updates: z.unknown().optional().describe('Array of node updates: { id, position?, size?, … }'),
  recordHistory: z.unknown().optional().describe('Pass false to skip the undo-history entries'),
};
const applyUpdatesSchema = z.looseObject(applyUpdatesShape);

const applyUpdatesOperation = defineBoardOperation({
  name: 'canvas.apply-updates',
  mutates: true,
  input: applyUpdatesSchema,
  inputShape: applyUpdatesShape,
  http: {
    method: 'POST',
    path: '/api/canvas/update',
  },
  // The registry emits the layout update, as for other mutating operations.
  handler: (input) => {
    const body: Record<string, unknown> = input;
    const updates = Array.isArray(body.updates) ? body.updates : [];
    if (body.localOnly === true) canvasState.checkLocalCards(updates.map((update) => update?.id));
    if (canvasState.boardWriter && updates.some((update) => !update || !canvasState.getNode(update.id)))
      throw new OperationError('One or more cards changed.', 409);
    const result =
      body.recordHistory === false
        ? (() => {
            let suppressedResult: ReturnType<typeof applyCanvasNodeUpdates> = {
              applied: 0,
              skipped: updates.length,
            };
            canvasState.withSuppressedRecording(() => {
              suppressedResult = applyCanvasNodeUpdates(updates);
            });
            return suppressedResult;
          })()
        : applyCanvasNodeUpdates(updates, input.arrange);
    return { ok: true, ...result };
  },
});

const settingsGetOperation = defineOperation({
  name: 'settings.get',
  mutates: false,
  input: emptySchema,
  inputShape: emptyShape,
  http: { method: 'GET', path: '/api/canvas/settings' },
  handler: () => ({ ok: true, workspaceSettings: canvasState.getWorkspaceSettings() }),
});

const settingsSetOperation = defineOperation({
  name: 'settings.set',
  mutates: false,
  // Strip transport attribution/precondition fields before storing the patch.
  input: z.object(workspaceSettingsPatchSchema.shape),
  inputShape: workspaceSettingsPatchSchema.shape,
  http: { method: 'POST', path: '/api/canvas/settings' },
  handler: (input, ctx) => {
    const workspaceSettings = canvasState.updateWorkspaceSettings(input);
    ctx.emit('settings-changed', { workspaceSettings });
    return { ok: true, workspaceSettings };
  },
});

export const canvasWireOperations: Operation[] = [
  themeGetOperation,
  themeSetOperation,
  settingsGetOperation,
  settingsSetOperation,
  applyUpdatesOperation,
];
