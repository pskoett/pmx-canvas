import type { CanvasNodeState } from '../types';
export declare function shouldShowPresentationControls(node: CanvasNodeState): boolean;
export declare function htmlAxCapabilitySignature(value: unknown): string;
export declare function HtmlNode(props: Parameters<typeof HtmlFrame>[0]): import("preact/src").JSX.Element;
export declare function LinkedPoll({ from }: {
    from: string;
}): import("preact/src").JSX.Element | null;
declare function HtmlFrame({ node, expanded, presentation, presentationExitToken, autoFocus, }: {
    node: CanvasNodeState;
    expanded?: boolean;
    presentation?: boolean;
    presentationExitToken?: string;
    autoFocus?: boolean;
}): import("preact/src").JSX.Element;
export {};
