import { type MemoryGraph, type MemoryGraphEdge } from '../shared/memory-graph.js';
/** One request's compact board reads can serve both the graph and lifecycle checks. */
export declare function readLibrary(): {
    board: import("./canvas-db.js").CanvasBoard;
    read: {
        board: import("./canvas-db.js").CanvasBoard;
        state: import("./canvas-db.js").PersistedCanvasState;
        layout: import("./canvas-types.js").CanvasLayout;
    } | null;
}[];
/** One library projection for Home, backlinks, brief discovery and agent exploration. No writes. */
export declare function memoryGraph(projection?: 'full' | 'boards', reads?: {
    board: import("./canvas-db.js").CanvasBoard;
    read: {
        board: import("./canvas-db.js").CanvasBoard;
        state: import("./canvas-db.js").PersistedCanvasState;
        layout: import("./canvas-types.js").CanvasLayout;
    } | null;
}[]): MemoryGraph;
/** Keep original qualified endpoints and missing evidence, without card summaries or membership. */
export declare function boardMemoryGraph(graph: MemoryGraph): MemoryGraph;
/** Board-level connections are a collapse of the SAME edges, not another link scanner. */
export declare function boardConnections(graph: MemoryGraph): MemoryGraphEdge[];
/** Undirected exploration. Membership is a hop too; focus accepts a board ID, qualified key, or pins. */
export declare function localMemoryGraph(graph: MemoryGraph, focus: string | null, depth: number): MemoryGraph;
