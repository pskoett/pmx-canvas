import type { Signal } from '@preact/signals';
import { cameraEpoch, isPanModeActive } from '../state/canvas-store';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ViewportState } from '../types';

const MIN_SCALE = 0.1;
const MAX_SCALE = 4;
const PAN_SPEED = 1;
const RIGHT_DRAG_THRESHOLD = 5;
/** How far a finger may wander and still be a tap or a hold. */
const TOUCH_SLOP = 8;
const HOLD_MS = 500;

/** Where the first two fingers sit, and how far apart they are (0 for one finger). */
function touchFrame(points: Map<number, { x: number; y: number }>): { x: number; y: number; spread: number } {
  const [a, b] = [...points.values()];
  if (!a || !b) return { x: a?.x ?? 0, y: a?.y ?? 0, spread: 0 };
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(b.x - a.x, b.y - a.y) };
}

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

interface PanZoomOptions {
  viewport: Signal<ViewportState>;
  onViewportChange: (v: ViewportState) => void;
  onViewportCommit: (v: ViewportState) => void;
  onBackgroundContextMenu?: (e: MouseEvent, worldX: number, worldY: number) => void;
  onEdgeContextMenu?: (e: MouseEvent, edgeId: string) => void;
  /** One finger pans from here. False hands it to the content under it. */
  touchOwned?: (e: PointerEvent) => boolean;
  /** True when the tap is used up and must not also click. */
  touchTap?: (e: PointerEvent) => boolean | undefined;
  touchHold?: (e: PointerEvent) => void;
  /** A held finger started to drag. True takes the drag over as a lasso. */
  touchLasso?: (e: PointerEvent) => boolean;
  /** Mouse, trackpad and one finger leave the camera alone; two fingers still move it. */
  disabled?: boolean;
}

/**
 * Hook that wires up pan/zoom interactions on a container element.
 * - Wheel + Ctrl/Cmd: zoom centered on pointer
 * - Wheel without modifier: pan
 * - Right or middle pointer drag: pan from anywhere
 * - Right-click on background: creation menu on release, unless dragged
 * - Pointer drag on background in pan mode: pan
 * - Touch: one finger pans, two pan and zoom, a hold opens the menu
 */
export function usePanZoom({
  viewport,
  onViewportChange: change,
  onViewportCommit: commit,
  onBackgroundContextMenu: backgroundMenu,
  onEdgeContextMenu: edgeMenu,
  touchOwned,
  touchTap,
  touchHold,
  touchLasso,
  disabled = false,
}: PanZoomOptions) {
  // Consumer renders must not tear down an in-flight gesture or its save timer.
  const callbacks = useRef({ change, commit, backgroundMenu, edgeMenu, touchOwned, touchTap, touchHold, touchLasso });
  callbacks.current = { change, commit, backgroundMenu, edgeMenu, touchOwned, touchTap, touchHold, touchLasso };
  const onViewportChange = useCallback((next: ViewportState) => callbacks.current.change(next), []);
  const onViewportCommit = useCallback((next: ViewportState) => callbacks.current.commit(next), []);
  const onBackgroundContextMenu = useCallback(
    (event: MouseEvent, x: number, y: number) => callbacks.current.backgroundMenu?.(event, x, y),
    [],
  );
  const onEdgeContextMenu = useCallback((event: MouseEvent, id: string) => callbacks.current.edgeMenu?.(event, id), []);
  const containerRef = useRef<HTMLDivElement>(null);
  const isPanning = useRef(false);
  const lastPointer = useRef({ x: 0, y: 0 });
  const rightPress = useRef<{
    x: number;
    y: number;
    background: boolean;
    edgeId: string | null;
    dragged: boolean;
  } | null>(null);
  const wheelCommitTimer = useRef<number | null>(null);

  const scheduleViewportCommit = useCallback(
    (next: ViewportState) => {
      if (wheelCommitTimer.current !== null) {
        window.clearTimeout(wheelCommitTimer.current);
      }
      const epoch = cameraEpoch;
      wheelCommitTimer.current = window.setTimeout(() => {
        wheelCommitTimer.current = null;
        // A newer camera move, such as Fit all, saves its own destination.
        if (epoch === cameraEpoch) onViewportCommit(next);
      }, 140);
    },
    [onViewportCommit],
  );

  /**
   * A mouse wheel should zoom the canvas; a trackpad two-finger scroll should still
   * pan. The events are the same type, so distinguish them by shape: wheels emit
   * coarse, whole-number vertical deltas with no horizontal component, while
   * trackpads emit small and/or fractional deltas and usually some deltaX. Pinch
   * arrives as ctrl+wheel and is handled alongside this.
   */
  function isMouseWheel(e: WheelEvent): boolean {
    // Line/page deltaMode is only ever produced by a real wheel (Firefox emits
    // DOM_DELTA_LINE with deltaY ~3 per notch, which the pixel heuristic below
    // would never match — wheel zoom simply never fired there).
    if (e.deltaMode !== 0) return e.deltaX === 0;
    return e.deltaX === 0 && Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50;
  }

  const handleWheel = useCallback(
    (e: WheelEvent) => {
      if (disabled) return;
      e.preventDefault();
      const v = viewport.value;

      if (e.ctrlKey || e.metaKey || isMouseWheel(e)) {
        // Zoom centered on pointer
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;

        const delta = -e.deltaY * 0.002;
        const newScale = clampScale(v.scale * (1 + delta));
        const ratio = newScale / v.scale;

        const next = {
          x: px - ratio * (px - v.x),
          y: py - ratio * (py - v.y),
          scale: newScale,
        };
        onViewportChange(next);
        scheduleViewportCommit(next);
      } else {
        // Pan
        const next = {
          x: v.x - e.deltaX * PAN_SPEED,
          y: v.y - e.deltaY * PAN_SPEED,
          scale: v.scale,
        };
        onViewportChange(next);
        scheduleViewportCommit(next);
      }
    },
    [disabled, viewport, onViewportChange, scheduleViewportCommit],
  );

  const handlePointerDown = useCallback(
    (e: PointerEvent) => {
      if (disabled) return;
      const container = containerRef.current;
      if (!container) return;
      // Right- and middle-drag pan from anywhere, any tool. Node handlers
      // deliberately leave non-left buttons alone so this bubbles here.
      if (e.button === 1 || e.button === 2) {
        e.preventDefault();
      } else if (isPanModeActive()) {
        // Pan tool / held Space: the world layer is pointer-inert (CSS), so
        // the event target is the container even over nodes.
        if (e.target !== container) return;
        // A pan gesture must not double as the browser's drag-select: without
        // preventDefault the sweep still extends a text selection through the
        // pointer-inert world, and a later pointerdown inside that selection
        // starts a native text drag the canvas mis-reads as a URL drop —
        // panning from a node minted webpage nodes from card text (0.5.1 Amp
        // finding D).
        e.preventDefault();
      } else {
        // Select tool: background drag belongs to the lasso (CanvasViewport).
        return;
      }
      rightPress.current =
        e.button === 2
          ? {
              x: e.clientX,
              y: e.clientY,
              background: e.target === container,
              edgeId: e.target instanceof Element ? e.target.getAttribute('data-edge-id') : null,
              dragged: false,
            }
          : null;
      isPanning.current = true;
      document.documentElement.classList.add('is-canvas-panning');
      lastPointer.current = { x: e.clientX, y: e.clientY };
      container.setPointerCapture(e.pointerId);
    },
    [disabled],
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent) => {
      if (!isPanning.current) return;
      if (disabled) return;
      const press = rightPress.current;
      if (press && !press.dragged) {
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= RIGHT_DRAG_THRESHOLD) return;
        press.dragged = true;
      }
      // A pending wheel save holds the pre-pan camera; the pan's release saves the newer one.
      if (wheelCommitTimer.current !== null) {
        window.clearTimeout(wheelCommitTimer.current);
        wheelCommitTimer.current = null;
      }
      const dx = e.clientX - lastPointer.current.x;
      const dy = e.clientY - lastPointer.current.y;
      lastPointer.current = { x: e.clientX, y: e.clientY };

      const v = viewport.value;
      onViewportChange({ x: v.x + dx, y: v.y + dy, scale: v.scale });
    },
    [disabled, viewport, onViewportChange],
  );

  const handlePointerUp = useCallback(
    (e: PointerEvent) => {
      if (!isPanning.current) return;
      // Completing a middle pan must not paste the Linux primary selection.
      e.preventDefault();
      const press = rightPress.current;
      rightPress.current = null;
      isPanning.current = false;
      document.documentElement.classList.remove('is-canvas-panning');
      if (press && !press.dragged) {
        // Native contextmenu may fire on press or release depending on the OS.
        // Decide here instead, and never open on cancellation or lost capture.
        if (!disabled && e.type === 'pointerup') {
          if (press.edgeId) onEdgeContextMenu?.(e, press.edgeId);
          else if (press.background) {
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect) return;
            const v = viewport.value;
            onBackgroundContextMenu?.(
              e,
              (e.clientX - rect.left - v.x) / v.scale,
              (e.clientY - rect.top - v.y) / v.scale,
            );
          }
        }
        return;
      }
      onViewportCommit(viewport.value);
    },
    [disabled, onBackgroundContextMenu, onEdgeContextMenu, onViewportCommit, viewport],
  );

  // Handlers are stable, so bind to the element itself: a surface that mounts
  // later (Presentation's navigation layer) must still get its listeners.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (containerRef.current !== el) setEl(containerRef.current);
  });

  // ── Fingers ──
  // One finger pans and two pan and zoom together, from anywhere on the board, cards
  // included. A finger the caller keeps (`touchOwned` false: a selected card, the pen)
  // reaches the same handlers a mouse does, until a second finger takes over.
  // Mouse, trackpad and stylus events never enter these handlers.
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const touchMode = useRef<'idle' | 'content' | 'press' | 'held' | 'navigate'>('idle');
  const press = useRef<PointerEvent | null>(null);
  const holdTimer = useRef<number>();
  const swallowClick = useRef(false);

  const handleTouchDown = useCallback(
    (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !el) return;
      if (e.isPrimary) touches.current.clear();
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size > 1) {
        e.stopImmediatePropagation();
        window.clearTimeout(holdTimer.current);
        // Whatever the first finger had started (a stroke, lasso, card or edge drag) ends here.
        if (touchMode.current === 'content') el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
        touchMode.current = 'navigate';
        for (const id of touches.current.keys()) el.setPointerCapture(id);
        return;
      }
      swallowClick.current = false;
      const owned = callbacks.current.touchOwned;
      if (disabled || (owned && !owned(e))) {
        touchMode.current = 'content';
        return;
      }
      e.stopImmediatePropagation();
      touchMode.current = 'press';
      press.current = e;
      if (callbacks.current.touchHold)
        holdTimer.current = window.setTimeout(() => {
          touchMode.current = 'held';
          callbacks.current.touchHold?.(e);
        }, HOLD_MS);
    },
    [el, disabled],
  );

  const handleTouchMove = useCallback(
    (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !el || !touches.current.has(e.pointerId)) return;
      const before = touchFrame(touches.current);
      const start = press.current;
      const moved = start ? Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > TOUCH_SLOP : false;
      if (touchMode.current === 'held' && moved) {
        // A held finger that drags on starts a lasso, when the caller takes it.
        if (callbacks.current.touchLasso?.(start!)) touchMode.current = 'content';
      }
      if (touchMode.current === 'press' && moved) {
        window.clearTimeout(holdTimer.current);
        touchMode.current = 'navigate';
        el.setPointerCapture(e.pointerId);
        e.stopImmediatePropagation();
        touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        return;
      }
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchMode.current === 'content') return;
      e.stopImmediatePropagation();
      if (touchMode.current !== 'navigate') return;
      const after = touchFrame(touches.current);
      const rect = el.getBoundingClientRect();
      const v = viewport.value;
      const scale = clampScale(before.spread > 0 ? (v.scale * after.spread) / before.spread : v.scale);
      const ratio = scale / v.scale;
      onViewportChange({
        x: after.x - rect.left - ratio * (before.x - rect.left - v.x),
        y: after.y - rect.top - ratio * (before.y - rect.top - v.y),
        scale,
      });
    },
    [el, viewport, onViewportChange],
  );

  const handleTouchUp = useCallback(
    (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !touches.current.delete(e.pointerId)) return;
      window.clearTimeout(holdTimer.current);
      const mode = touchMode.current;
      if (touches.current.size === 0) touchMode.current = 'idle';
      if (mode === 'content') return;
      e.stopImmediatePropagation();
      if (touches.current.size > 0) return;
      if (mode === 'navigate') onViewportCommit(viewport.value);
      if (e.type !== 'pointerup') return;
      swallowClick.current = mode !== 'press' || callbacks.current.touchTap?.(press.current!) === true;
    },
    [onViewportCommit, viewport],
  );

  // Keep the browser from scrolling or zooming the page under a board gesture.
  const holdPage = useCallback((e: TouchEvent) => {
    if (touchMode.current !== 'idle' && touchMode.current !== 'content' && e.cancelable) e.preventDefault();
  }, []);

  // A pan, pinch or hold is not a tap: without this its release clicks what is underneath.
  const handleTouchEnd = useCallback((e: TouchEvent) => {
    if (swallowClick.current && e.cancelable) e.preventDefault();
    swallowClick.current = false;
  }, []);

  useEffect(() => {
    if (!el) return;

    el.addEventListener('pointerdown', handleTouchDown, true);
    el.addEventListener('pointermove', handleTouchMove, true);
    el.addEventListener('pointerup', handleTouchUp, true);
    el.addEventListener('pointercancel', handleTouchUp, true);
    el.addEventListener('touchmove', holdPage, { passive: false });
    el.addEventListener('touchend', handleTouchEnd, { passive: false });
    return () => {
      window.clearTimeout(holdTimer.current);
      el.removeEventListener('pointerdown', handleTouchDown, true);
      el.removeEventListener('pointermove', handleTouchMove, true);
      el.removeEventListener('pointerup', handleTouchUp, true);
      el.removeEventListener('pointercancel', handleTouchUp, true);
      el.removeEventListener('touchmove', holdPage);
      el.removeEventListener('touchend', handleTouchEnd);
    };
  }, [el, handleTouchDown, handleTouchMove, handleTouchUp, holdPage, handleTouchEnd]);

  useEffect(() => {
    if (!el) return;

    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('pointerdown', handlePointerDown);
    el.addEventListener('pointermove', handlePointerMove);
    el.addEventListener('pointerup', handlePointerUp);
    el.addEventListener('pointercancel', handlePointerUp);
    el.addEventListener('lostpointercapture', handlePointerUp);

    return () => {
      if (wheelCommitTimer.current !== null) {
        window.clearTimeout(wheelCommitTimer.current);
      }
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('pointerdown', handlePointerDown);
      el.removeEventListener('pointermove', handlePointerMove);
      el.removeEventListener('pointerup', handlePointerUp);
      el.removeEventListener('pointercancel', handlePointerUp);
      el.removeEventListener('lostpointercapture', handlePointerUp);
    };
  }, [el, handleWheel, handlePointerDown, handlePointerMove, handlePointerUp]);

  useEffect(
    () => () => {
      document.documentElement.classList.remove('is-canvas-panning');
    },
    [],
  );

  return containerRef;
}
