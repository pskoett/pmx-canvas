import type { CanvasNodeState } from '../types';
/**
 * Grow an iframe-surface node to fit the content height its surface reports over
 * the nonce-validated `content-height` postMessage bridge. Grow-only and gated
 * (see computeContentGrowHeight / shouldContentFitIframeNode), so it never clips,
 * never shrinks, never fights a manual resize / strictSize / docked node, and —
 * because growth is monotonic with a dead-band — cannot oscillate. This is the
 * fix for iframe nodes whose body scrollHeight the parent can't measure.
 *
 * Debounce before changing geometry, retaining the latest measurement during a
 * human grab. Read current geometry at application time; persist only this node.
 * Try each growth on the frame alone first: a page sized to its viewport (100vh,
 * a full-window canvas) grows with the frame and would never fit, so its card
 * keeps the authored height.
 * Relocations are undoable, height-only adjustments do not fill the undo stack.
 */
export declare function useIframeContentHeight(node: CanvasNodeState, iframeRef: {
    current: HTMLIFrameElement | null;
}, frameToken: string): () => void;
