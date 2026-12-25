export interface CanvasNodeKindInput {
    type: string;
    data: Record<string, unknown>;
}
/** Cards people can like and shortlist on a shared board. */
export declare function isIdeaCard(type: string | undefined): boolean;
export declare function getCanvasNodeKind(node: CanvasNodeKindInput): string;
