import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { agentPhaseLabel, type CursorPoint, type CursorTrail } from '../../shared/agent-presence.js';
import { activeBoardId } from '../state/boards-store';
import { boardCursors, watchBoardCursors } from '../state/box-agents';
import { isBoxWorkbench } from '../state/workbench-transport';
import { annotations, edges, nodes, viewport } from '../state/canvas-store';
import { agentPresences, presenceWorldPosition, writerColor } from '../state/presence-store';

const cursorActions = new Map([
  ['node.get', 'Reading'],
  ['node.add', 'Creating'],
  ['node.update', 'Editing'],
  ['node.remove', 'Deleting'],
  ['annotation.add', 'Drawing'],
  ['annotation.update', 'Drawing'],
  ['annotation.remove', 'Erasing'],
  ['edge.add', 'Connecting'],
  ['edge.remove', 'Disconnecting'],
  ['edge.update', 'Editing'],
]);

// Find the closest empty rectangle to the preferred spot just above the tip. Free
// horizontal spans change only at obstacle edges; there is no pixel-by-pixel search.
function labelSpot(bounds: DOMRect, tip: DOMRect, { width, height }: DOMRect, blocked: DOMRect[]) {
  const gap = 3;
  const preferredX = tip.left + (tip.width - width) / 2;
  const preferredY = tip.top - height - gap;
  const rows = new Set([Math.max(bounds.top + gap, Math.min(preferredY, bounds.bottom - height - gap))]);
  for (const b of blocked) {
    rows.add(b.top - height - gap);
    rows.add(b.bottom + gap);
  }
  let best: DOMRect | undefined;
  let distance = Infinity;
  blocked.sort((a, b) => a.left - b.left);
  for (const y of [...rows].sort((a, b) => Math.abs(a - preferredY) - Math.abs(b - preferredY))) {
    const dy = (y - preferredY) ** 2;
    if (dy >= distance) break;
    if (y < bounds.top + gap || y + height > bounds.bottom - gap) continue;
    let left = bounds.left + gap;
    const consider = (right: number) => {
      if (right - left < width) return;
      const x = Math.max(left, Math.min(preferredX, right - width));
      const score = (x - preferredX) ** 2 + dy;
      if (score < distance) {
        best = new DOMRect(x, y, width, height);
        distance = score;
      }
    };
    for (const b of blocked) {
      if (b.bottom + gap <= y || b.top - gap >= y + height) continue;
      consider(Math.min(bounds.right - gap, b.left - gap));
      left = Math.max(left, b.right + gap);
    }
    consider(bounds.right - gap);
  }
  return best;
}

/** Work in rendered pixels, including the current frame of the pointer's glide. */
function placeLabels(layer: HTMLElement, area: Element) {
  const bounds = area.getBoundingClientRect();
  const visible = (r: DOMRect) =>
    r.right > bounds.left && r.left < bounds.right && r.bottom > bounds.top && r.top < bounds.bottom;
  const blocked = Array.from(
    area.querySelectorAll(
      '.canvas-node, .annotation-layer text, .minimap, .command-bar, .context-pin-bar, .lifecycle-filters, .relation-legend, .group-breadcrumbs, .attention-history-tab, .attention-toast',
    ),
    (el) => el.getBoundingClientRect(),
  ).filter(visible);
  const labels = Array.from(layer.querySelectorAll<HTMLElement>('.agent-cursor-chip'), (chip) => ({
    chip,
    size: chip.getBoundingClientRect(),
    tip: chip.parentElement!.getBoundingClientRect(),
    idle: chip.closest('.phase-idle:not(.has-explicit-cursor)') !== null,
    docked: chip.closest('[data-corner]') !== null,
  }));
  for (const { tip, idle } of labels) if (!idle && visible(tip)) blocked.push(tip);
  for (const { chip, size, tip, idle, docked } of labels.sort((a, b) => Number(b.docked) - Number(a.docked))) {
    // A corner badge belongs to the viewport. If a card passes underneath, hide the
    // badge instead of sending it across the board in search of another empty spot.
    const spot =
      !idle &&
      visible(tip) &&
      (docked
        ? new DOMRect(tip.right + 3, tip.y + (tip.height - size.height) / 2, size.width, size.height)
        : labelSpot(bounds, tip, size, blocked));
    const clear =
      spot &&
      (!docked ||
        (spot.right <= bounds.right &&
          spot.bottom <= bounds.bottom &&
          !blocked.some(
            (b) => b.left < spot.right && b.right > spot.left && b.top < spot.bottom && b.bottom > spot.top,
          )));
    // On a completely packed canvas, leave the glyph rather than masking a card.
    chip.style.visibility = clear ? '' : 'hidden';
    if (spot) {
      if (clear) blocked.push(spot);
      // When the label has to switch sides, fade it in rather than gliding across card text.
      if (
        clear &&
        !docked &&
        chip.style.transform &&
        Math.hypot(spot.x - size.x, spot.y - size.y) > size.height * 2 &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        chip.animate({ opacity: [0, 1] }, { duration: 120, easing: 'ease-out' });
      }
      chip.style.transform = `translate(${spot.x - tip.x}px, ${spot.y - tip.y}px)`;
    }
  }
}

const playing = new WeakMap<HTMLElement, { id?: string; destination: string; animation?: Animation }>();
// Hosted updates describe work that already happened. Never queue a long replay behind the latest touch.
const BOX_GLIDE_MS = 85;

function trailDuration(trail: CursorTrail) {
  // A complete stroke needs time to show its bends. Hosted extensions carry only the new tip.
  if (isBoxWorkbench() && (!trail.annotationId || trail.points.length === 1)) return BOX_GLIDE_MS;
  return Math.min(1200, Math.max(450, trail.points.length * 60));
}

type Stroke = {
  points: CursorTrail['points'];
  start: number;
  duration: number;
  from: number;
  shown: number;
  length: number;
};

// One distance along the rendered Bézier controls both the visible ink and every cursor on it.
function strokePlayback(
  path: SVGPathElement,
  points: CursorTrail['points'],
  trail: CursorTrail,
  prior?: Stroke,
): Stroke {
  const samePrefix =
    prior &&
    prior.points.length <= points.length &&
    prior.points.every((p, i) => p.x === points[i]!.x && p.y === points[i]!.y);
  if (samePrefix && prior.points.length === points.length) return prior;
  const length = path.getTotalLength();
  const from = samePrefix ? Math.min(length, prior.shown) : !prior && trail.points.length > 1 ? 0 : length;
  const start = performance.now();
  // Continue from the last painted frame when another packet extends an unfinished stroke.
  const duration =
    prior && !isBoxWorkbench() ? Math.max(100, Math.min(180, start - prior.start)) : trailDuration(trail);
  return { points, start, duration, from, shown: from, length };
}

function translate({ x, y }: CursorPoint) {
  return `translate(${x}px, ${y}px)`;
}

function moveCursor(el: HTMLElement | null, position: CursorPoint | undefined, trail?: CursorTrail) {
  if (!el) return;
  const prior = playing.get(el);
  if (trail?.edgeId) {
    // Presence and layout arrive independently. Follow the actual world-space curve once it exists.
    if (prior?.id === trail.id) return;
    const curve = el
      .closest('.canvas-region')
      ?.querySelector<SVGPathElement>(`path[data-edge-id="${CSS.escape(trail.edgeId)}"]`);
    if (!curve) return;
    const length = curve.getTotalLength();
    const points = Array.from({ length: 25 }, (_, i) => curve.getPointAtLength((length * i) / 24));
    position = points.at(-1);
    trail = { ...trail, points };
  }
  const camera = viewport.peek();
  const destination = position
    ? translate(position)
    : `translate(${(32 - camera.x) / camera.scale}px, ${(32 - camera.y) / camera.scale}px)`;
  if (prior?.destination === destination && prior.id === trail?.id) return;
  // Read the painted position before cancelling. The previous destination may still be a board away.
  const interrupted = prior?.animation && prior.animation.playState !== 'finished';
  const glide = position && !trail?.annotationId && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const from = glide && prior ? getComputedStyle(el).transform : null;
  prior?.animation?.cancel();
  el.style.transform = trail?.annotationId ? `var(--ink-tip, ${destination})` : destination;
  let animation: Animation | undefined;
  if (glide && trail && trail.points.length > 1) {
    const path = trail.points.map(translate);
    const approach = from && (interrupted || prior?.destination !== path[0]);
    const offset =
      trail.edgeId && approach ? [0, ...path.map((_, i) => 0.25 + (0.75 * i) / (path.length - 1))] : undefined;
    if (from && approach) path.unshift(from);
    animation = el.animate(
      { transform: path, offset },
      {
        duration: trail.edgeId ? 560 : trailDuration(trail),
        fill: 'backwards',
      },
    );
  } else if (from && (interrupted || prior?.destination !== destination)) {
    animation = el.animate(
      { transform: [from, destination] },
      { duration: isBoxWorkbench() ? BOX_GLIDE_MS : 220, easing: 'cubic-bezier(0.3, 0.4, 0.4, 1)', fill: 'backwards' },
    );
  }
  // Anchor a redirect to this frame rather than waiting a frame for each new animation to start.
  if (animation && isBoxWorkbench()) animation.startTime = document.timeline.currentTime;
  playing.set(el, { id: trail?.id, destination, animation });
}

/**
 * Agent presence layer (rail-chrome-v2 phase 3): one cursor + phase chip per
 * live writer — attached sessions and external (unattached) writers alike. Lives inside the
 * world layer (like IntentLayer) so it pans and zooms with the board; the
 * glyph itself is counter-scaled so it stays a constant screen size. Moves
 * glide; pans and zooms do not, because those move the world layer.
 *
 * Sibling of IntentLayer by design: ghosts show WHAT is about to change and
 * carry the veto; this layer shows WHERE the agent is and WHAT PHASE it is in.
 */
export function AgentPresenceLayer() {
  // Remember the last resolved position per writer so a cursor parked on a
  // node that was just removed stays where it was instead of vanishing.
  const lastPositions = useRef(new Map<string, CursorPoint & { focusNodeId: string | null }>());
  const layerRef = useRef<HTMLDivElement>(null);
  const strokes = useRef(new Map<SVGPathElement, Stroke>());

  const scale = viewport.value.scale;
  const nodeMap = nodes.value;
  const ink = annotations.value;
  // Fit can go below the wheel's minimum on a widely spaced board. The
  // placement offsets are CSS pixels, so the two transforms must cancel exactly.
  const counterScale = 1 / scale;
  const box = isBoxWorkbench();
  const board = box ? activeBoardId.value : null;
  useEffect(() => (board ? watchBoardCursors(board) : undefined), [board]);

  // Every live writer paints a cursor, attached session or not — an external
  // writer editing a quiet board is exactly when the human needs to see WHERE
  // it is working (user call, 2026-08-24). Unattached writers get the
  // `is-external` style; a board with no writers renders nothing. Attached
  // twins never double-paint (twin-merge folds an agent's channels into one
  // session), and an external writer's channels appear exactly as the
  // External-activity panel counts them.
  const sharedProvider =
    box &&
    boardCursors.value.length > 1 &&
    boardCursors.value.every((c) => c.provider === boardCursors.value[0]?.provider);
  const writers = box
    ? boardCursors.value.map((c) => ({
        ...c,
        label: sharedProvider ? c.ownerLabel : `${c.provider} · ${c.ownerLabel}`,
        phase: c.idle ? 'idle' : 'tooling',
        cursor: null,
        attached: true,
        parentAgentId: null,
      }))
    : agentPresences.value.map((p) => ({
        ...p,
        action:
          p.phase === 'tooling' && p.detail ? (cursorActions.get(p.detail) ?? agentPhaseLabel(p)) : agentPhaseLabel(p),
      }));
  let parked = 0;
  const cursors = writers.flatMap((presence) => {
    const last = lastPositions.current.get(presence.sessionId);
    // Creating a card then linking to it is one visit. Don't fly back to the source and repeat it.
    const alreadyThere = presence.trail?.relationTargetId && presence.trail.relationTargetId === last?.focusNodeId;
    const trail = alreadyThere || presence.cursor ? undefined : presence.trail;
    // Presence can arrive before the geometry. Wait at the first sample, not the far end of the unseen curve.
    const tip = trail?.annotationId ? (ink.get(trail.annotationId)?.points.at(-1) ?? trail.points[0]) : undefined;
    const resolved = tip ?? trail?.points.at(-1) ?? presenceWorldPosition(presence, (id) => nodeMap.get(id));
    if (resolved && !alreadyThere)
      lastPositions.current.set(presence.sessionId, { ...resolved, focusNodeId: trail ? null : presence.focusNodeId });
    const position = resolved ?? last;
    if ((!position && !box) || (trail?.edgeId && !edges.value.has(trail.edgeId) && !last)) return [];
    // Only docked badges have arbitrary positions. On the board separate labels, never tips.
    const slot = position ? 0 : parked++;
    return [{ presence, position, slot, trail }];
  });
  for (const id of lastPositions.current.keys())
    if (!writers.some((w) => w.sessionId === id)) lastPositions.current.delete(id);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const area = layer?.closest('.canvas-region');
    if (!layer || !area) {
      strokes.current.clear();
      return;
    }
    const drawings = new Map<SVGPathElement, HTMLElement[]>();
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const [i, { trail }] of cursors.entries()) {
        if (!trail?.annotationId) continue;
        const points = ink.get(trail.annotationId)?.points;
        const path = area.querySelector<SVGPathElement>(`path[data-annotation-id="${CSS.escape(trail.annotationId)}"]`);
        if (!path || !points) continue;
        strokes.current.set(path, strokePlayback(path, points, trail, strokes.current.get(path)));
        const targets = drawings.get(path) ?? [];
        targets.push(layer.children[i] as HTMLElement);
        drawings.set(path, targets);
      }
    }
    for (const path of strokes.current.keys()) if (!drawings.has(path)) strokes.current.delete(path);
    let frame = 0;
    const place = () => placeLabels(layer, area);
    const finish = (path: SVGPathElement, targets: HTMLElement[]) => {
      path.style.strokeDasharray = path.style.strokeDashoffset = '';
      for (const el of targets) el.style.removeProperty('--ink-tip');
    };
    const glide = () => {
      let drawing = false;
      for (const [path, targets] of drawings) {
        const s = strokes.current.get(path)!;
        s.shown = s.from + (s.length - s.from) * Math.min(1, (performance.now() - s.start) / s.duration);
        if (s.shown >= s.length) {
          finish(path, targets);
          continue;
        }
        drawing = true;
        const tip = path.getPointAtLength(s.shown);
        path.style.strokeDasharray = `${s.length}`;
        path.style.strokeDashoffset = `${s.length - s.shown}`;
        for (const el of targets) el.style.setProperty('--ink-tip', `translate(${tip.x}px, ${tip.y}px)`);
      }
      place();
      if (
        drawing ||
        Array.from(layer.children).some((el) => el.getAnimations().some((a) => a.playState === 'running'))
      ) {
        frame = requestAnimationFrame(glide);
      }
    };
    glide();
    // A new link reaches this layer and the edge layer together, and either can render first.
    // Cursors still waiting for their line look again once both have rendered.
    const waiting = cursors.flatMap(({ presence, position, trail }, i) => {
      const el = layer.children[i] as HTMLElement;
      return trail?.edgeId && presence.phase !== 'idle' && playing.get(el)?.id !== trail.id
        ? [{ el, position, trail }]
        : [];
    });
    const followLines = waiting.length
      ? requestAnimationFrame(() => {
          for (const { el, position, trail } of waiting) moveCursor(el, position, trail);
          cancelAnimationFrame(frame);
          glide();
        })
      : 0;
    const resize = new ResizeObserver(place);
    resize.observe(area);
    for (const chip of layer.querySelectorAll('.agent-cursor-chip')) resize.observe(chip);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(followLines);
      resize.disconnect();
      for (const [path, targets] of drawings) finish(path, targets);
    };
  });

  if (cursors.length === 0) return null;

  return (
    <div ref={layerRef} class="agent-presence-layer" aria-hidden="true">
      {cursors.map(({ presence, position, slot, trail }) => (
        <div
          key={presence.sessionId}
          ref={(el) => {
            // A dock is screen-fixed even during fade. Only freeze idle world targets.
            if (el && (!position || presence.phase !== 'idle' || presence.cursor || !playing.has(el)))
              moveCursor(el, position, trail);
          }}
          class={`agent-cursor phase-${presence.phase}${presence.cursor ? ' has-explicit-cursor' : ''}${presence.attached ? '' : ' is-external'}${presence.parentAgentId ? ' is-worker' : ''}`}
          data-session-id={presence.sessionId}
          data-corner={position ? undefined : ''}
          style={{
            transition: presence.phase !== 'idle' && (!position || trail?.annotationId) ? 'none' : undefined,
            '--identity-color': writerColor(presence.sessionId),
          }}
        >
          <div
            class="agent-cursor-inner"
            style={{ transform: `scale(${counterScale})${slot ? ` translateY(${slot * 28}px)` : ''}` }}
          >
            <svg class="agent-cursor-glyph" width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
              <path
                d="M1.5 1.5L14.5 9.2 8.3 10.6 5.2 16.5z"
                fill="currentColor"
                stroke="var(--c-bg)"
                stroke-width="1.2"
              />
            </svg>
            <span class="agent-cursor-chip">
              <span class="agent-cursor-dot" />
              <span class="agent-cursor-label">{presence.action}</span>
              <span class="agent-cursor-who">{presence.label}</span>
              {box && writers.some((w) => w !== presence && w.label === presence.label) && (
                <span class="agent-cursor-id">{presence.sessionId.slice(0, 6)}</span>
              )}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
