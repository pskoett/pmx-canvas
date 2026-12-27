import type { ComponentChildren } from 'preact';
import type { CanvasNodeState } from '../types';
/** The iframe still owns the status columns. The return view reads the same board signals as the native cards. */
export declare function Workboard({ node, children }: {
    node: CanvasNodeState;
    children: ComponentChildren;
}): import("preact").JSX.Element;
