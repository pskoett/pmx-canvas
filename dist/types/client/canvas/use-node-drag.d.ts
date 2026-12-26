import type { Signal } from '@preact/signals';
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
export declare function useNodeDrag({ nodeId, viewport, onMove, onDragEnd, onClick }: NodeDragOptions): (e: PointerEvent, currentX: number, currentY: number) => void;
export {};
