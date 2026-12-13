import type { ComponentChildren } from 'preact';
import type { CanvasNodeState } from '../types';
export declare const deferViewerMounts: import("@preact/signals-core").Signal<boolean>;
export declare function ViewerHost({ node, children }: {
    node: CanvasNodeState;
    children: ComponentChildren;
}): import("preact").JSX.Element;
