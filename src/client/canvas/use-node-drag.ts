import type { Signal } from '@preact/signals';
import { useCallback, useRef } from 'preact/hooks';
import type { ViewportState } from '../types';

interface NodeDragOptions {
  nodeId: string;
  viewport: Signal<ViewportState>;
  onMove: (id: string, x: number, y: number) => void;
  /** `cancelled`: a second finger took over, so the drag must leave nothing behind. */
  onDragEnd: (cancelled: boolean) => void;
  onClick?: () => void;
}

/**
 * Hook for dragging canvas nodes by their title bar.
 * Converts screen-space pointer delta to canvas-space position delta
 * (accounting for current viewport scale).
 */
export function useNodeDrag({ nodeId, viewport, onMove, onDragEnd, onClick }: NodeDragOptions) {
  const isDragging = useRef(false);
  const startPointer = useRef({ x: 0, y: 0 });
  const startPosition = useRef({ x: 0, y: 0 });

  const handlePointerDown = useCallback(
    (e: PointerEvent, currentX: number, currentY: number) => {
      e.stopPropagation();
      e.preventDefault();
      isDragging.current = true;
      document.documentElement.classList.add('is-node-dragging');
      window.getSelection()?.removeAllRanges();
      startPointer.current = { x: e.clientX, y: e.clientY };
      startPosition.current = { x: currentX, y: currentY };
      let pendingPointer: { x: number; y: number } | null = null;
      let frameId: number | null = null;
      let moved = false;

      const flushMove = () => {
        frameId = null;
        if (!isDragging.current || !pendingPointer) return;
        const pointer = pendingPointer;
        pendingPointer = null;
        const scale = viewport.value.scale;
        const dx = (pointer.x - startPointer.current.x) / scale;
        const dy = (pointer.y - startPointer.current.y) / scale;
        onMove(nodeId, startPosition.current.x + dx, startPosition.current.y + dy);
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (!isDragging.current) return;
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
        if (!moved) document.documentElement.classList.add('is-node-moving');
        moved = true;
        pendingPointer = { x: ev.clientX, y: ev.clientY };
        if (frameId !== null) return;
        frameId = window.requestAnimationFrame(flushMove);
      };

      const finishDrag = (ev: PointerEvent) => {
        const cancelled = moved && e.pointerType === 'touch' && ev.type === 'pointercancel';
        if (frameId !== null) {
          window.cancelAnimationFrame(frameId);
          if (!cancelled) flushMove();
        }
        isDragging.current = false;
        document.documentElement.classList.remove('is-node-dragging', 'is-node-moving');
        document.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerup', finishDrag);
        document.removeEventListener('pointercancel', finishDrag);
        onDragEnd(cancelled);
        if (!moved && ev.type === 'pointerup') onClick?.();
      };

      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', finishDrag);
      document.addEventListener('pointercancel', finishDrag);
    },
    [nodeId, viewport, onMove, onDragEnd, onClick],
  );

  return handlePointerDown;
}
