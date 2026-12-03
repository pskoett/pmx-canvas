import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { agentPhaseLabel, type CursorTrail } from '../../shared/agent-presence.js';
import { activeBoardId } from '../state/boards-store';
import { boardCursors, watchBoardCursors } from '../state/box-agents';
import { isBoxWorkbench } from '../state/workbench-transport';
import { annotations, nodes, viewport } from '../state/canvas-store';
import { agentPresences, presenceWorldPosition, writerColor } from '../state/presence-store';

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
      '.canvas-node, .annotation-layer text, .minimap, .command-bar, .context-pin-bar, .lifecycle-filters, .relation-legend, .group-breadcrumbs',
    ),
    (el) => el.getBoundingClientRect(),
  ).filter(visible);
  const labels = Array.from(layer.querySelectorAll<HTMLElement>('.agent-cursor-chip'), (chip) => ({
    chip,
    size: chip.getBoundingClientRect(),
    tip: chip.parentElement!.getBoundingClientRect(),
    parked: chip.closest('.phase-idle:not(.has-explicit-cursor)') !== null,
  }));
  for (const { tip, parked } of labels) if (!parked && visible(tip)) blocked.push(tip);
  for (const { chip, size, tip, parked } of labels) {
    const spot = !parked && visible(tip) && labelSpot(bounds, tip, size, blocked);
    // On a completely packed canvas, leave the glyph rather than masking a card.
    chip.style.visibility = spot ? '' : 'hidden';
    if (spot) {
      blocked.push(spot);
      chip.style.transform = `translate(${spot.x - tip.x}px, ${spot.y - tip.y}px)`;
    }
  }
}

const playing = new WeakMap<HTMLElement, { id: string; animation: Animation }>();
function followTrail(el: HTMLElement | null, trail?: CursorTrail) {
  if (!el) return;
  const prior = playing.get(el);
  if (prior?.id === trail?.id) return;
  prior?.animation.cancel();
  playing.delete(el);
  if (!trail || trail.points.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const frames = trail.points.map(({ x, y }) => ({ transform: `translate(${x}px, ${y}px)` }));
  playing.set(el, {
    id: trail.id,
    animation: el.animate(frames, { duration: Math.min(1200, Math.max(450, frames.length * 60)) }),
  });
}

/**
 * Agent presence layer (rail-chrome-v2 phase 3): one cursor + phase chip per
 * live writer — attached sessions and external (unattached) writers alike. Lives inside the
 * world layer (like IntentLayer) so it pans and zooms with the board; the
 * glyph itself is counter-scaled so it stays a constant screen size. Moves
 * glide (220ms) — pans and zooms do not, because those move the world layer.
 *
 * Sibling of IntentLayer by design: ghosts show WHAT is about to change and
 * carry the veto; this layer shows WHERE the agent is and WHAT PHASE it is in.
 */
export function AgentPresenceLayer() {
  // Remember the last resolved position per writer so a cursor parked on a
  // node that was just removed stays where it was instead of vanishing.
  const lastPositions = useRef(new Map<string, { x: number; y: number }>());
  const layerRef = useRef<HTMLDivElement>(null);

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
        phase: 'tooling',
        cursor: null,
        attached: true,
        parentAgentId: null,
      }))
    : agentPresences.value.map((p) => ({ ...p, action: agentPhaseLabel(p) }));
  const occupied = new Map<string, number>();
  const cursors = writers.flatMap((presence) => {
    const tip = presence.trail?.annotationId ? ink.get(presence.trail.annotationId)?.points.at(-1) : undefined;
    const resolved = tip ?? presence.trail?.points.at(-1) ?? presenceWorldPosition(presence, (id) => nodeMap.get(id));
    if (resolved) lastPositions.current.set(presence.sessionId, resolved);
    const position =
      resolved ??
      lastPositions.current.get(presence.sessionId) ??
      (box ? { x: (32 - viewport.value.x) * counterScale, y: (32 - viewport.value.y) * counterScale } : null);
    if (!position) return [];
    const anchor = `${position.x}:${position.y}`;
    const slot = occupied.get(anchor) ?? 0;
    occupied.set(anchor, slot + 1);
    return [{ presence, position: { x: position.x, y: position.y + slot * 28 * counterScale } }];
  });
  for (const id of lastPositions.current.keys())
    if (!writers.some((w) => w.sessionId === id)) lastPositions.current.delete(id);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const area = layer?.closest('.canvas-region');
    if (!layer || !area) return;
    let frame = 0;
    const place = () => placeLabels(layer, area);
    const glide = () => {
      place();
      if (Array.from(layer.children).some((el) => el.getAnimations().some((a) => a.playState === 'running'))) {
        frame = requestAnimationFrame(glide);
      }
    };
    glide();
    const resize = new ResizeObserver(place);
    resize.observe(area);
    for (const chip of layer.querySelectorAll('.agent-cursor-chip')) resize.observe(chip);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  });

  if (cursors.length === 0) return null;

  return (
    <div ref={layerRef} class="agent-presence-layer" aria-hidden="true">
      {cursors.map(({ presence, position }) => (
        <div
          key={presence.sessionId}
          ref={(el) => followTrail(el, presence.trail)}
          class={`agent-cursor phase-${presence.phase}${presence.cursor ? ' has-explicit-cursor' : ''}${presence.attached ? '' : ' is-external'}${presence.parentAgentId ? ' is-worker' : ''}`}
          data-session-id={presence.sessionId}
          style={{
            transform: `translate(${position.x}px, ${position.y}px)`,
            transition: presence.trail?.annotationId ? 'none' : undefined,
            '--identity-color': writerColor(presence.sessionId),
          }}
        >
          <div class="agent-cursor-inner" style={{ transform: `scale(${counterScale})` }}>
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
              {box && <span class="agent-cursor-id">{presence.sessionId.slice(0, 6)}</span>}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
