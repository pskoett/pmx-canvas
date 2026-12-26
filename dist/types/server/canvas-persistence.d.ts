import type { Tour } from '../shared/tour.js';
import { type ContextPinMeta, type PersistedCanvasState, type CanvasTheme } from './canvas-db.js';
import type { AxStateManager } from './ax-state-manager.js';
import { type CanvasNodeState, type CanvasAnnotation, type CanvasEdge, type PersistedBlobRef, type ViewportState, type NodeDeletionTombstone } from './canvas-types.js';
export declare class BoardSave {
    private timer;
    reconciled: boolean;
    isolatedNodeId?: string;
    error: {
        message: string;
        at: string;
    } | null;
    get pending(): boolean;
    get dirty(): boolean;
    cancel(): void;
    schedule(save: (isolatedNodeId?: string) => void, editedNodeId?: string): void;
}
/** The mutable, board-owned partition. Workspace services remain on the manager. */
export interface LiveBoardState {
    id: string | null;
    disposed: boolean;
    cleanup: Array<() => void>;
    nodes: Map<string, CanvasNodeState>;
    edges: Map<string, CanvasEdge>;
    annotations: Map<string, CanvasAnnotation>;
    viewport: ViewportState;
    tour: Tour | undefined;
    contextPinnedNodeIds: Set<string>;
    contextPinMeta: Map<string, ContextPinMeta>;
    storageVersion: number;
    moveBoundary: string | null;
    contentRevision: number;
    revisionFloor: number;
    deletionTombstones: NodeDeletionTombstone[];
    generation: number;
    save: BoardSave;
    ax: AxStateManager;
}
export declare function applyPersistedState(board: LiveBoardState, state: PersistedCanvasState, nodes: CanvasNodeState[], restartExpiredGates: boolean): void;
export declare class CanvasPersistence {
    workspaceRoot: string;
    db: import('bun:sqlite').Database | null;
    private dbPath;
    /** Set when the workspace database could not be opened: the canvas then runs memory-only. */
    private dbOpenError;
    open(workspaceRoot: string): void;
    private get blobsDir();
    private relativeBlobPath;
    private resolveBlobPath;
    private writeBlobValue;
    private readBlobValue;
    externalizeNodeDataBlobs(node: CanvasNodeState): CanvasNodeState;
    resolveNodeDataBlobs(node: CanvasNodeState): CanvasNodeState;
    isBlobReference(value: unknown): value is PersistedBlobRef;
    resolveBlobReference(value: unknown): unknown;
    externalizePersistedStateBlobs<T extends PersistedCanvasState>(state: T): T;
    /** A consistent copy of the whole library, safe while the server runs. */
    backupDatabaseTo(path: string, flush: () => void): void;
    /**
     * Replace the library with `file`: the current file is kept beside it as
     * `<db>.before-restore`, then the restored file opens (migrating an older
     * layout) on the board it had open last.
     */
    replaceDatabase(file: string, workspace: {
        flushToDisk(): void;
        close(): void;
        setWorkspaceRoot(root: string): void;
        loadFromDisk(options: {
            clearExisting: boolean;
        }): boolean;
    }): void;
    persistedState(board: LiveBoardState, theme: CanvasTheme, pinMeta: Record<string, ContextPinMeta>, revisionState: PersistedCanvasState['revisionState'], externalize: boolean): PersistedCanvasState;
    /** Write current state to SQLite immediately. */
    save(board: LiveBoardState, theme: CanvasTheme, boardForSave: () => string | null, snapshot: () => PersistedCanvasState, edit?: {
        node: CanvasNodeState;
        revision: NonNullable<PersistedCanvasState['revisionState']>;
    }): boolean;
    /** Health view of state persistence: not ok while the database is unopened or the last save failed. */
    health(boards: LiveBoardState[]): {
        ok: boolean;
        lastError: {
            message: string;
            at: string;
        } | null;
    };
    /** The SQLite file holding every board, or null without a workspace database. */
    get databasePath(): string | null;
    loadFromDisk(loadBoard: (id: string) => boolean, setTheme: (theme: CanvasTheme | undefined) => void, clear?: () => void): boolean;
    flushToDisk(current: LiveBoardState, boards: Set<LiveBoardState>, save: (board: LiveBoardState) => boolean): void;
    close(): void;
}
