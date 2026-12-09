import { type MemoryGraph, type MemoryGraphNode, type MemoryTarget } from '../../shared/memory-graph.js';
import type { BoardSummary } from '../state/boards-store';
/** Project the same facts into Map tiles, without rewriting either endpoint of the evidence. */
export declare function mapScene(graph: MemoryGraph | null, scope: MemoryGraphNode | undefined, boards: BoardSummary[]): {
    nodes: {
        folder: string | null;
        position: {
            x: number;
            y: number;
        } | undefined;
        title: string;
        nodeCount?: number;
        inContext: boolean;
        key: string;
        kind: "board" | "card";
        summary: string;
        summaryOnly: true;
        linksComplete?: boolean;
        linksRevision?: number;
        type?: string;
        boardId: string;
        cardId?: string;
    }[];
    edges: import("../../shared/memory-graph.js").MemoryGraphEdge[];
    keyFor: (t: MemoryTarget) => string;
};
