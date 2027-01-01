export interface CanvasNodeKindInput {
    type: string;
    data: Record<string, unknown>;
}
export declare const localCardTypes: Set<string>;
export declare const embeddedRaster: RegExp;
/** Local sharing excludes workspace sources, references and hydrated task mirrors. */
export declare function isLocalSharedCard({ type, data }: CanvasNodeKindInput): boolean;
/** Hide imported groups (their titles can be filenames) and all siblings in those groups. */
export declare function localSharedCards<T extends CanvasNodeKindInput & {
    id: string;
}>(nodes: T[]): Map<string, T>;
/** Authored fields only. Each host must still authorize the card, references and attachment bytes. */
export declare const displayFields: {
    markdown: string[];
    group: never[];
    board: never[];
    file: string[];
    html: string[];
    mermaid: string[];
    graph: string[];
    'json-render': string[];
    'mcp-app': string[];
    webpage: string[];
    image: string[];
    prompt: string[];
    response: string[];
    diff: string[];
    ledger: string[];
    trace: string[];
    status: string[];
    context: string[];
};
/** Cards people can like and shortlist on a shared board. */
export declare function isIdeaCard(type: string | undefined): boolean;
export declare function getCanvasNodeKind(node: CanvasNodeKindInput): string;
