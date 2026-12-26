/**
 * Canvas Mutation History — Time Travel for PMX Canvas
 *
 * Records every canvas mutation in an in-memory ring buffer with forward/inverse
 * closures for undo/redo. Provides a human-readable history timeline and
 * snapshot diff capabilities.
 *
 * Design decisions:
 * - In-memory only (not persisted) — history is session-scoped
 * - Ring buffer caps at 200 entries to bound memory
 * - forward/inverse closures capture cloned state at record time
 * - _replaying flag prevents undo/redo from recording new entries
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { CanvasNodeState, CanvasEdge } from './canvas-state.js';
import type { PersistedCanvasState } from './canvas-db.js';
export type MutationOp = 'addNode' | 'updateNode' | 'removeNode' | 'addEdge' | 'updateEdge' | 'removeEdge' | 'addAnnotation' | 'updateAnnotation' | 'removeAnnotation' | 'clear' | 'arrange' | 'restoreSnapshot' | 'setPins' | 'setAxFocus' | 'addWorkItem' | 'updateWorkItem' | 'requestApproval' | 'resolveApproval' | 'addReviewAnnotation' | 'updateReviewAnnotation' | 'requestElicitation' | 'respondElicitation' | 'requestMode' | 'resolveModeRequest' | 'setPolicy' | 'batch' | 'viewport' | 'groupNodes' | 'releaseGroupChildren';
/** Who made a mutation: the human in the workbench, or an agent through any transport. */
export type MutationActor = 'human' | 'agent';
export interface MutationEntry {
    id: string;
    timestamp: string;
    description: string;
    operationType: MutationOp;
    actor: MutationActor;
    /** Writer key (agentId, else transport source) for agent entries — lets a
     * client prove "the top edit is MINE" before undoing on a multi-agent board. */
    writer?: string;
    forward: () => void;
    inverse: () => void;
}
export interface MutationSummary {
    id: string;
    timestamp: string;
    description: string;
    actor: MutationActor;
    writer?: string;
    operationType: MutationOp;
    isCurrent: boolean;
    isUndone: boolean;
}
export interface SnapshotDiffResult {
    snapshotName: string;
    addedNodes: {
        id: string;
        type: string;
        title: string | null;
    }[];
    removedNodes: {
        id: string;
        type: string;
        title: string | null;
    }[];
    modifiedNodes: {
        id: string;
        type: string;
        title: string | null;
        changes: string[];
    }[];
    addedEdges: {
        id: string;
        from: string;
        to: string;
        toBoardId?: string;
        type: string;
    }[];
    removedEdges: {
        id: string;
        from: string;
        to: string;
        toBoardId?: string;
        type: string;
    }[];
    modifiedEdges: {
        id: string;
        changes: string[];
    }[];
}
export declare function snapshotContent(state: PersistedCanvasState): string;
export declare const operationMutations: AsyncLocalStorage<string[]>;
declare class MutationHistory {
    private readonly board;
    private get entries();
    private set entries(value);
    private get cursor();
    private set cursor(value);
    private get _replaying();
    private set _replaying(value);
    get isReplaying(): boolean;
    /**
     * Record a new mutation. Truncates any redo-able future, then appends.
     * If called while replaying (undo/redo), the call is silently ignored.
     */
    record(entry: Omit<MutationEntry, 'id' | 'timestamp' | 'actor'> & {
        actor?: MutationActor;
    }): void;
    /** Undo the last applied mutation. Returns the entry that was undone, or null. */
    undo(): MutationEntry | null;
    /** Redo the next undone mutation. Returns the entry that was redone, or null. */
    redo(): MutationEntry | null;
    canUndo(): boolean;
    canRedo(): boolean;
    /** Get all entries with current/undone status for display. */
    getSummaries(): MutationSummary[];
    /** The entry Ctrl+Z would undo next (top of the shared stack), or null. */
    top(): MutationSummary | null;
    /** Human-readable timeline for the canvas://history resource. */
    toHumanReadable(): string;
    /** Number of recorded entries. */
    get length(): number;
    /** Clear all recorded mutations. Useful for isolated test runs. */
    reset(): void;
}
/**
 * Compare two canvas layouts and produce a structured diff.
 */
export declare function diffLayouts(snapshotName: string, snapshotLayout: {
    nodes: CanvasNodeState[];
    edges: CanvasEdge[];
}, currentLayout: {
    nodes: CanvasNodeState[];
    edges: CanvasEdge[];
}): SnapshotDiffResult;
/**
 * Format a diff result as human-readable text for MCP.
 */
export declare function formatDiff(diff: SnapshotDiffResult): string;
export declare const mutationHistory: MutationHistory;
/** Direct callers share the same async-local attribution as node mutations. */
export declare function setMutationActor(actor: MutationActor | null, writer?: string | null): void;
export {};
