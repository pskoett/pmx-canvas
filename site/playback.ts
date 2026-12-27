import { batch, signal } from '@preact/signals';
import { annotations, cancelViewportAnimation, contextPinnedNodeIds, nodes } from '../src/client/state/canvas-store.js';
import { applyContextStatus, nodeReadStatus } from '../src/client/state/context-status-store.js';
import { applyHumanSnapshot } from '../src/client/state/human-store.js';
import { applyPresenceSnapshot } from '../src/client/state/presence-store.js';
import type { CanvasAnnotation } from '../src/client/types.js';
import type { AgentPresence } from '../src/shared/agent-presence.js';

// The scrolling layout in site.css has no camera, including on wide phones turned sideways.
export const narrow = matchMedia('(max-width: 899px), (pointer: coarse) and (max-height: 500px)');
export const reduced = matchMedia('(prefers-reduced-motion: reduce)');

// The prepared turns use the same presence and read indicators as a live board.
// Interrupting a turn always leaves the completed cards, never a partial answer.
type Turn = 'answer' | 'budget' | 'note' | 'pine';
export const draft = signal<Turn | null>(null);
export const opening = signal(false);
export const building = signal<{ through: string; wide: boolean } | null>(null);
type Focus = [card: string, action?: string, edge?: string];
const work = signal<{ yours?: Focus; anna?: string; hers?: Focus; pen?: 'approach' | 'draw' } | null>(null);
let pendingReads: string[] = [];
const steps: { at: number; action: () => void }[] = [];
let timer = 0;
let frame = 0;

// Queue steps in time order. Give each one a frame before starting the next
// delay, so loading the 3D model can't collapse several arrivals into one.
function after(at: number, action: () => void) {
  steps.push({ at, action });
  if (steps.length === 1) timer = window.setTimeout(advance, at);
}

function advance() {
  const { at, action } = steps.shift()!;
  batch(action);
  if (steps.length) {
    frame = requestAnimationFrame(() => {
      timer = window.setTimeout(advance, steps[0].at - at);
    });
  }
}

function recordReads(count = pendingReads.length) {
  if (!count) return;
  const reads = new Map(nodeReadStatus.peek());
  for (const nodeId of pendingReads.splice(0, count)) {
    reads.set(nodeId, {
      nodeId,
      lastReadAt: new Date().toISOString(),
      lastReadBy: draft.peek() === 'note' && nodeId === 'plot' ? 'Anna’s AI' : 'Your AI',
      readRevision: 1,
      readCount: (reads.get(nodeId)?.readCount ?? 0) + 1,
    });
  }
  applyContextStatus({ nodes: [...reads.values()] });
}

export function finishTurn() {
  if (!timer && !opening.peek()) return;
  window.clearTimeout(timer);
  cancelAnimationFrame(frame);
  steps.length = 0;
  timer = 0;
  batch(() => {
    if (opening.peek() || building.peek()) cancelViewportAnimation();
    opening.value = false;
    building.value = null;
    recordReads();
    draft.value = null;
    work.value = null;
  });
}

function agent(label: string, [focusNodeId, action, edgeId]: Focus): AgentPresence {
  const card = nodes.value.get(focusNodeId);
  const controls = contextPinnedNodeIds.value.has(focusNodeId) ? 170 : 100;
  return {
    sessionId: label,
    source: 'demo',
    agentId: label,
    label,
    phase: action ? 'tooling' : 'idle',
    detail: action ?? null,
    focusNodeId,
    // Leave the pin and its read receipt visible.
    cursor: card && !edgeId ? { x: card.position.x + card.size.width - controls, y: card.position.y + 2 } : null,
    trail: edgeId ? { id: edgeId, edgeId, points: [] } : undefined,
    attached: true,
    opCount: 1,
    contextUsage: null,
    lastSeenAt: new Date().toISOString(),
  };
}

export function caption(text: string, x: number, y: number, width: number): CanvasAnnotation {
  return {
    id: text,
    type: 'text',
    text,
    points: [{ x, y }],
    width,
    bounds: { x, y: y - width, width: text.length * width * 0.55, height: width },
    color: 'var(--c-agent)',
    createdAt: '',
  };
}

// Draw in the same world coordinates as the card. Moving a card moves its hint,
// and the workbench replays the stroke and the pen tip along the very same path.
function hint(id: string, kind: 'pin' | 'read' | 'timber'): CanvasAnnotation[] {
  const card = nodes.value.get(id)!;
  const right = card.position.x + card.size.width;
  const circle = kind === 'timber';
  const x = right - (circle ? 94 : kind === 'read' ? 102 : 26);
  const y = card.position.y + (circle ? card.size.height - 34 : 0);
  const points = circle
    ? Array.from({ length: 14 }, (_, i) => {
        const angle = ((i - 3) * Math.PI) / 6;
        return { x: x + 80 * Math.cos(angle), y: y + 24 * Math.sin(angle) };
      })
    : [
        [-76, -22],
        [-54, -26],
        [-30, -25],
        [-10, -16],
        [0, 3],
        [-11, -3],
        [0, 3],
        [3, -10],
      ].map(([dx, dy]) => ({ x: x + dx, y: y + dy }));
  const stroke: CanvasAnnotation = {
    id,
    type: 'freehand',
    points,
    width: 3,
    color: 'var(--c-agent)',
    createdAt: '',
    bounds: circle ? { x: x - 80, y: y - 24, width: 160, height: 48 } : { x: x - 76, y: y - 26, width: 79, height: 29 },
  };
  if (circle) return [stroke];
  if (kind === 'read') return [stroke, caption('This shows I read it', x - 254, y - 16, 17)];
  const text = id === 'note' ? 'Pin Anna’s note here' : 'Pin your budget here';
  return [stroke, caption(text, x - 264, y - 16, 17)];
}

// A turn changes what people are doing, not who's on the board. Between turns
// follow the finished cards, including when a visitor moves them or returns.
export function showCollaborators(cabin: boolean, revised: boolean, showHint: boolean) {
  const { yours, anna, hers, pen } = work.value ?? {};
  const result = cabin ? 'estimate' : revised ? 'quick-cost' : 'answer';
  const presences = [agent('Your AI', yours ?? [result])];
  if (cabin) presences.push(agent('Anna’s AI', hers ?? [revised ? 'reply' : 'first']));
  if (!building.value) {
    const target = revised ? result : cabin ? 'note' : 'budget';
    // Explain the change before drawing attention to the next control.
    let marks: CanvasAnnotation[] = [];
    if (!draft.value && work.value && !pen) {
      if (opening.value) {
        const { position, size } = nodes.value.get('source')!;
        marks = [caption('Blue pins stay for the next chat', position.x + 14, position.y + size.height + 30, 17)];
      } else if (revised && cabin) {
        const { x, y } = nodes.value.get('note')!.position;
        marks = [caption('The slope adds £4,000', x + 14, y - 16, 17)];
      } else if (revised) {
        marks = hint('budget', 'read');
      }
    } else if (!draft.value && showHint) {
      marks = hint(target, revised ? 'timber' : 'pin');
    }
    annotations.value = new Map(pen === 'approach' ? [] : marks.map((mark) => [mark.id, mark]));
    if (pen && marks.length) {
      const writer = presences[cabin && !revised ? 1 : 0];
      const { id, points } = marks[0];
      writer.phase = 'tooling';
      writer.detail = 'annotation.add';
      writer.focusNodeId = target;
      writer.cursor = pen === 'approach' ? points[0] : null;
      if (pen === 'draw') writer.trail = { id, annotationId: id, points };
    }
  }
  applyPresenceSnapshot({ presences });
  if (!cabin) return applyHumanSnapshot({ humans: [] });
  const { position, size } = nodes.value.get(anna ?? 'note')!;
  // In the overview Anna points just below the caption, clear of the price.
  const overview = building.value?.wide;
  applyHumanSnapshot({
    humans: [
      {
        clientId: 'anna',
        name: 'Anna',
        grabbingNodeId: anna === 'note' && draft.value === 'note' ? 'note' : null,
        lastSeenAt: '', // A prepared participant has no live heartbeat to expire.
        cursor: {
          x: position.x + (overview ? size.width / 4 : size.width - 74),
          y: position.y + size.height - (overview ? 0 : 44),
        },
      },
    ],
  });
}

// Wait for the picture and the cursor's arrival. A slow first paint must not
// spend the whole entrance with the assistant still off screen.
export function onStoryImage(event: Event) {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.closest('[data-node-id=story]')) return;
  if (event.type === 'error') return finishTurn();
  work.value = { yours: ['story', 'node.get'] };
}

function drawHintAfter(delay: number) {
  after(delay, () => {
    opening.value = false;
    work.value = { pen: 'approach' };
  });
  after(delay + 250, () => {
    work.value = { pen: 'draw' };
  });
  after(delay + 1200, finishTurn);
}

export function onAssistantArrival(event: AnimationEvent) {
  if (event.animationName !== 'join-board' || !opening.peek()) return;
  after(800, () => {
    work.value = { yours: ['question', 'node.get'] };
  });
  after(2050, () => {
    work.value = { yours: ['answer', 'node.update'] };
  });
  after(3400, () => {
    draft.value = null;
    work.value = { yours: ['source'] };
  });
  drawHintAfter(6100);
}

export function playTurn(turn: Turn) {
  finishTurn();
  // Snapshot the selection at Send. Visit Anna’s note and the sketch first if pinned.
  const pins = contextPinnedNodeIds.peek();
  const order = turn === 'pine' ? new Set(['note', 'first', ...pins]) : pins;
  pendingReads = turn === 'answer' ? [] : [...order].filter((id) => pins.has(id));
  draft.value = turn;
  if (narrow.matches || reduced.matches) {
    recordReads();
    draft.value = null;
    return;
  }
  if (turn === 'answer') {
    opening.value = true;
    work.value = { yours: ['story'] };
  } else if (turn === 'budget') {
    const perCard = 1050;
    const done = pendingReads.length * perCard;
    for (const [i, id] of pendingReads.entries()) {
      after(i * perCard, () => {
        work.value = { yours: [id, 'node.get'] };
        recordReads(1);
      });
    }
    after(done, () => {
      draft.value = null;
      work.value = { yours: ['breakdown', 'node.add'] };
    });
    after(done + 1100, () => {
      work.value = { yours: ['quick-cost', 'edge.add'] };
    });
    drawHintAfter(done + 2600);
  } else if (turn === 'note') {
    recordReads();
    building.value = { through: 'brief', wide: false };
    work.value = { anna: 'plot', yours: ['brief', 'node.get'], hers: ['plot', 'node.get'] };
    after(1300, () => {
      building.value = { through: 'first', wide: false };
      work.value = { anna: 'plot', yours: ['first', 'node.add'], hers: ['first', 'edge.add', 'plot-first'] };
    });
    after(2650, () => {
      building.value = { through: 'reply', wide: false };
      work.value = { anna: 'first', yours: ['reply', 'node.add'], hers: ['first'] };
    });
    after(4050, () => {
      building.value = { through: 'estimate', wide: false };
      work.value = { anna: 'first', yours: ['estimate', 'node.add'], hers: ['reply', 'node.get'] };
    });
    after(5750, () => {
      building.value = { through: 'estimate', wide: true };
    });
    const sections = [
      [6700, 'finish', 'model', 'plan', 'plan-model'],
      [7950, 'materials', 'choices', 'wood', 'wood-choices'],
      [9000, 'cost', 'forecast', 'csv', 'csv-forecast'],
      [10250, 'choice', 'tree', 'slope', 'tree-slope'],
      [11400, 'permit', 'schedule', 'design', 'schedule-design'],
    ] as const;
    for (const [at, through, added, linked, edge] of sections) {
      after(at, () => {
        building.value = { through, wide: true };
        work.value = { anna: 'first', yours: [added, 'node.add'], hers: [linked, 'edge.add', edge] };
      });
    }
    after(15100, () => {
      building.value = { through: 'permit', wide: false };
      work.value = { anna: 'first', yours: ['estimate'], hers: ['first'] };
    });
    after(16100, () => {
      building.value = null;
      work.value = { anna: 'note', hers: ['first', 'node.get'] };
    });
    after(17200, () => {
      draft.value = null;
    });
    drawHintAfter(18300);
  } else {
    recordReads(1);
    work.value = { anna: 'first', yours: ['note', 'node.get'] };
    after(1100, () => {
      const next = pendingReads[0];
      recordReads();
      work.value = { yours: next ? [next, 'node.get'] : ['note'], hers: [next === 'first' ? 'plot' : 'first'] };
    });
    after(2200, () => {
      draft.value = null;
      work.value = { yours: ['reply', 'node.add'], hers: ['first'] };
    });
    after(3200, () => {
      work.value = { anna: 'reply', yours: ['estimate', 'node.update'], hers: ['first'] };
    });
    drawHintAfter(4450);
  }
}
