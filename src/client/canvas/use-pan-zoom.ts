import type { Signal } from '@preact/signals';
import { isPanModeActive } from '../state/canvas-store';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ViewportState } from '../types';

const MIN_SCALE = 0.1;
const MAX_SCALE = 4;
const PAN_SPEED = 1;
const RIGHT_DRAG_THRESHOLD = 5;

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

interface PanZoomOptions {
  viewport: Signal<ViewportState>;
  onViewportChange: (v: ViewportState) => void;
  onViewportCommit: (v: ViewportState) => void;
  onBackgroundContextMenu?: (e: MouseEvent, worldX: number, worldY: number) => void;
  onEdgeContextMenu?: (e: MouseEvent, edgeId: string) => void;
  disabled?: boolean;
}

/**
 * Hook that wires up pan/zoom interactions on a container element.
 * - Wheel + Ctrl/Cmd: zoom centered on pointer
 * - Wheel without modifier: pan
 * - Right or middle pointer drag: pan from anywhere
 * - Right-click on background: creation menu on release, unless dragged
 * - Pointer drag on background in pan mode: pan
 * - Pinch (touch): zoom
 */
export function usePanZoom({
  viewport,
  onViewportChange: change,
  onViewportCommit: commit,
  onBackgroundContextMenu: backgroundMenu,
  onEdgeContextMenu: edgeMenu,
  disabled = false,
}: PanZoomOptions) {
  // Consumer renders must not tear down an in-flight gesture or its save timer.
  const callbacks = useRef({ change, commit, backgroundMenu, edgeMenu });
  callbacks.current = { change, commit, backgroundMenu, edgeMenu };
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
  const lastPinchDist = useRef(0);
  const wheelCommitTimer = useRef<number | null>(null);

  const scheduleViewportCommit = useCallback(
    (next: ViewportState) => {
      if (wheelCommitTimer.current !== null) {
        window.clearTimeout(wheelCommitTimer.current);
      }
      wheelCommitTimer.current = window.setTimeout(() => {
        wheelCommitTimer.current = null;
        onViewportCommit(next);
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

  // Touch pinch
  const handleTouchMove = useCallback(
    (e: TouchEvent) => {
      if (disabled) return;
      if (e.touches.length !== 2) {
        lastPinchDist.current = 0;
        return;
      }
      e.preventDefault();

      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const cx = (t1.clientX + t2.clientX) / 2;
      const cy = (t1.clientY + t2.clientY) / 2;

      if (lastPinchDist.current > 0) {
        const v = viewport.value;
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const px = cx - rect.left;
        const py = cy - rect.top;

        const ratio = dist / lastPinchDist.current;
        const newScale = clampScale(v.scale * ratio);
        const scaleRatio = newScale / v.scale;

        const next = {
          x: px - scaleRatio * (px - v.x),
          y: py - scaleRatio * (py - v.y),
          scale: newScale,
        };
        onViewportChange(next);
        scheduleViewportCommit(next);
      }
      lastPinchDist.current = dist;
    },
    [disabled, viewport, onViewportChange, scheduleViewportCommit],
  );

  const handleTouchEnd = useCallback(() => {
    if (wheelCommitTimer.current !== null) {
      window.clearTimeout(wheelCommitTimer.current);
      wheelCommitTimer.current = null;
    }
    onViewportCommit(viewport.value);
    lastPinchDist.current = 0;
  }, [onViewportCommit, viewport]);

  // Handlers are stable, so bind to the element itself: a surface that mounts
  // later (Presentation's navigation layer) must still get its listeners.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (containerRef.current !== el) setEl(containerRef.current);
  });

  useEffect(() => {
    if (!el) return;

    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('pointerdown', handlePointerDown);
    el.addEventListener('pointermove', handlePointerMove);
    el.addEventListener('pointerup', handlePointerUp);
    el.addEventListener('pointercancel', handlePointerUp);
    el.addEventListener('lostpointercapture', handlePointerUp);
    el.addEventListener('touchmove', handleTouchMove, { passive: false });
    el.addEventListener('touchend', handleTouchEnd);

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
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEnd);
    };
  }, [el, handleWheel, handlePointerDown, handlePointerMove, handlePointerUp, handleTouchMove, handleTouchEnd]);

  useEffect(
    () => () => {
      document.documentElement.classList.remove('is-canvas-panning');
    },
    [],
  );

  return containerRef;
}
