/**
 * Command bar (rail-chrome-v2 phase 5): the human's steering surface while a
 * session is attached — the design's floating composer, centered at the
 * bottom of the canvas region. Above it, the pinned context as blue chips
 * (× unpins — the same pin the node's own control toggles); the composer row
 * posts an AX steering message to the session. What is in the agent's
 * context is summarised in the top bar's context chip (`ContextChip`).
 */
export declare function CommandBar({ active }: {
    active?: boolean;
}): import("preact/jsx-runtime").JSX.Element | null;
