import type { CanvasNodeState } from '../types';
/** Originals stay useful even when the connected host cannot extract them. */
export declare function AttachmentNode({ node, expanded, sizeLabel, }: {
    node: CanvasNodeState;
    expanded?: boolean;
    sizeLabel: string;
}): import("preact/src").JSX.Element;
