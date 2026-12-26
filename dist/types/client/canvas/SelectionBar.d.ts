/**
 * Floating bottom-center bar for a multi-selection (rail-chrome-v2 phase 7,
 * design item 13): count, align left/top, distribute, auto-arrange, Group (G),
 * Connect, Pin to agent context, delete. Restyle over the existing handlers —
 * the geometry actions live in the store and persist like a drag does.
 */
export declare function SelectionBar({ onMore }: {
    onMore?: (e: MouseEvent, nodeId: string) => void;
}): import("preact/jsx-runtime").JSX.Element | null;
