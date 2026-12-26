import type { Signal } from '@preact/signals';
import type { ViewportState } from '../types';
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
export declare function usePanZoom({ viewport, onViewportChange: change, onViewportCommit: commit, onBackgroundContextMenu: backgroundMenu, onEdgeContextMenu: edgeMenu, touchOwned, touchTap, touchHold, touchLasso, disabled, }: PanZoomOptions): import("preact/src").RefObject<HTMLDivElement>;
export {};
