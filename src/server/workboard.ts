/**
 * Live AX work-item board, materialized as a json-render node.
 *
 * `buildWorkboardSpec` is the pure spec builder (status columns of work-item
 * cards); `renderWorkboard` is the operation core (create-or-rebuild the
 * single `data.workboard === true` json-render node); `refreshWorkboardNodes`
 * is the state-owned live refresh so every
 * addWorkItem/updateWorkItem rebuilds the board from the fresh work-item list
 * through the SAME spec/update path the operation uses.
 *
 * The refresh runs inside `withSuppressedRecording` so live board rebuilds do
 * not spam undo/redo history (persistence and SSE emits are unaffected).
 */
import type { JsonRenderSpec } from '../json-render/server.js';
import type { PmxAxWorkItem, PmxAxWorkItemStatus } from './ax-state.js';
import type { createCanvasJsonRenderNode } from './canvas-operations.js';
import { emitCanvasLayoutUpdate } from './canvas-layout-events.js';
import { buildJsonRenderNodeUpdate } from './json-render-update.js';
import type { canvasState, CanvasNodeState } from './canvas-state.js';

type WorkboardState = Pick<typeof canvasState, 'getLayout' | 'getWorkItems' | 'updateNode' | 'withSuppressedRecording'>;

export const WORKBOARD_NODE_TITLE = 'Work Board';
export const WORKBOARD_NODE_SIZE = { width: 960, height: 560 };

const WORKBOARD_STATUS_ORDER: PmxAxWorkItemStatus[] = ['todo', 'in-progress', 'blocked', 'done', 'cancelled'];

const WORKBOARD_STATUS_LABELS: Record<PmxAxWorkItemStatus, string> = {
  todo: 'To Do',
  'in-progress': 'In Progress',
  blocked: 'Blocked',
  done: 'Done',
  cancelled: 'Cancelled',
};

/**
 * Build the workboard json-render spec from a work-item list: one column per
 * status (todo → in-progress → blocked → done → cancelled; empty statuses are
 * omitted), each item a Card with an agentId Badge and detail Text when
 * present. An empty list renders a single muted "No work items" text block.
 */
export function buildWorkboardSpec(workItems: PmxAxWorkItem[]): JsonRenderSpec {
  if (workItems.length === 0) {
    return {
      root: 'empty',
      elements: {
        empty: { type: 'Text', props: { text: 'No work items', variant: 'muted' }, children: [] },
      },
    };
  }

  const elements: Record<string, unknown> = {};
  const columnIds: string[] = [];
  for (const status of WORKBOARD_STATUS_ORDER) {
    const items = workItems.filter((item) => item.status === status);
    if (items.length === 0) continue;
    const columnId = `col-${status}`;
    const headerId = `${columnId}-header`;
    elements[headerId] = {
      type: 'Heading',
      props: { level: 'h4', text: `${WORKBOARD_STATUS_LABELS[status]} (${items.length})` },
      children: [],
    };
    const columnChildren = [headerId];
    for (const item of items) {
      const cardId = `item-${item.id}`;
      const cardChildren: string[] = [];
      if (item.agentId) {
        elements[`${cardId}-agent`] = {
          type: 'Badge',
          props: { text: item.agentId, variant: 'secondary' },
          children: [],
        };
        cardChildren.push(`${cardId}-agent`);
      }
      if (item.detail) {
        elements[`${cardId}-detail`] = {
          type: 'Text',
          props: { text: item.detail, variant: 'muted' },
          children: [],
        };
        cardChildren.push(`${cardId}-detail`);
      }
      // wrap-anywhere: an unbreakable token in a title must wrap, not spill into the next column.
      elements[cardId] = {
        type: 'Card',
        props: { title: item.title, className: 'wrap-anywhere' },
        children: cardChildren,
      };
      columnChildren.push(cardId);
    }
    elements[columnId] = {
      type: 'Stack',
      props: { direction: 'vertical', gap: 'sm', align: 'stretch' },
      children: columnChildren,
    };
    columnIds.push(columnId);
  }
  elements.board = {
    type: 'Grid',
    props: { columns: columnIds.length, gap: 'md' },
    children: columnIds,
  };
  return { root: 'board', elements };
}

function findWorkboardNodes(canvasState: WorkboardState): CanvasNodeState[] {
  return canvasState.getLayout().nodes.filter((node) => node.type === 'json-render' && node.data.workboard === true);
}

/** Rebuild one workboard node's spec in place (shared by the op and the live refresh). */
function applyWorkboardSpec(canvasState: WorkboardState, node: CanvasNodeState, spec: JsonRenderSpec): void {
  const title = typeof node.data.title === 'string' && node.data.title ? node.data.title : WORKBOARD_NODE_TITLE;
  const update = buildJsonRenderNodeUpdate(node, { title, spec });
  canvasState.updateNode(node.id, { data: update.data });
}

/**
 * Each card has its own position and identity. Only the status board needs
 * spec updates; Overview reads the workbench signals directly.
 */
export function renderWorkboard(
  canvasState: WorkboardState,
  createNode: typeof createCanvasJsonRenderNode,
  input: { card?: 'board' | 'overview'; x?: number; y?: number },
): {
  ok: true;
  id: string;
  created: boolean;
  itemCount: number;
} {
  const workItems = canvasState.getWorkItems();
  const overview = input.card === 'overview';
  const existing = overview
    ? canvasState.getLayout().nodes.find((node) => node.type === 'json-render' && node.data.workOverview === true)
    : findWorkboardNodes(canvasState)[0];
  if (existing) {
    if (!overview) applyWorkboardSpec(canvasState, existing, buildWorkboardSpec(workItems));
    return { ok: true, id: existing.id, created: false, itemCount: workItems.length };
  }
  const created = createNode({
    title: overview ? 'Overview' : WORKBOARD_NODE_TITLE,
    spec: overview
      ? {
          root: 'info',
          elements: {
            info: {
              type: 'Text',
              props: { text: 'Open Overview in the local Canvas workbench to see plans and agent activity.' },
            },
          },
        }
      : buildWorkboardSpec(workItems),
    ...(overview ? { width: 1020, height: 634 } : WORKBOARD_NODE_SIZE),
    workCard: overview ? 'overview' : 'board',
    ...(input.x !== undefined ? { x: input.x } : {}),
    ...(input.y !== undefined ? { y: input.y } : {}),
  });
  return { ok: true, id: created.id, created: true, itemCount: workItems.length };
}

/**
 * Live refresh: rebuild every workboard node's spec from the current work-item
 * list. Node updates never touch work items, so this cannot recurse.
 */
export function refreshWorkboardNodes(canvasState: WorkboardState): void {
  const nodes = findWorkboardNodes(canvasState);
  if (nodes.length === 0) return;
  const spec = buildWorkboardSpec(canvasState.getWorkItems());
  canvasState.withSuppressedRecording(() => {
    for (const node of nodes) {
      applyWorkboardSpec(canvasState, node, spec);
    }
  });
  emitCanvasLayoutUpdate();
}
