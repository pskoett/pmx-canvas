export interface SplitList {
    items: string[];
    /** Text before the list, which stays in the pasted note. */
    intro: string;
}
/**
 * The separate ideas in pasted text: the top-level items of a bulleted or numbered list, or at
 * least three short plain lines. Null when splitting could pull prose, code or a table apart.
 */
export declare function splitList(text: string): SplitList | null;
/** A card title from an item's first line, without its Markdown marks. */
export declare function itemTitle(item: string): string;
