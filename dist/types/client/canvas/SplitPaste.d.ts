/** After a paste became one note: offer cards instead when the text is a list of ideas. */
export declare function offerSplit(boardId: string, nodeId: string | undefined, text: string): void;
/** A Box refuses a change made against a board older than this tab's own new cards. */
export declare function cardsArrived(ids: string[]): Promise<void>;
export declare function SplitPasteOffer(): import("preact/jsx-runtime").JSX.Element | null;
