import { type BoardMoveInput, type BoardMovePreview, type BoardMoveResult } from './board-move.js';
import type { CanvasPersistence, LiveBoardState } from './canvas-persistence.js';
import type { CanvasEdge, CanvasLayout, CanvasNodeState } from './canvas-types.js';
import { type CanvasTheme, updateBoardInDB, type CanvasBoard, type PersistedCanvasState } from './canvas-db.js';
import { type Attachment, type DocumentImport, type DocumentImportStatus, type ImportSection } from './document-import.js';
/** The relation itself, without its authorship and revision fields. */
export declare function edgeWithoutStamp(edge: CanvasEdge): CanvasEdge;
interface CatalogHost {
    activeBoardId(): string | null;
    liveBoard(id: string): LiveBoardState | undefined;
    pinsChanged(): void;
    flushToDisk(): void;
    readBoard(id: string, blobs?: boolean): {
        board: CanvasBoard;
        layout: CanvasLayout;
        state: PersistedCanvasState;
    } | null;
    normalizeNode(node: CanvasNodeState): CanvasNodeState;
    invalidateRelationTarget(boardId: string, nodeId: string): void;
    createStoredCreation<T extends CanvasNodeState | CanvasEdge>(boardId: string, requestId: string | undefined, fingerprint: string, build: (state: PersistedCanvasState, invalidate: (boardId: string, nodeId: string) => void) => T): T;
}
export declare class BoardCatalog {
    private readonly persistence;
    private readonly host;
    constructor(persistence: CanvasPersistence, host: CatalogHost);
    getHomeBoardContext(): CanvasLayout['boardContext'];
    /** Synchronous, owner-controlled static creation. No board activation or runtime hydration. */
    createStoredNode(boardId: string, requestId: string | undefined, fingerprint: string, build: (nodes: CanvasNodeState[]) => CanvasNodeState): CanvasNodeState;
    private stampStoredNode;
    createStoredGroup(boardId: string, requestId: string | undefined, fingerprint: string, build: (nodes: CanvasNodeState[]) => CanvasNodeState, childLayout?: 'grid' | 'column' | 'flow'): CanvasNodeState;
    createStoredEdge(boardId: string, requestId: string | undefined, fingerprint: string, build: (nodes: CanvasNodeState[]) => CanvasEdge): CanvasEdge;
    /** Every board in the workspace, most recently opened first. */
    listBoards(): CanvasBoard[];
    storeAttachment(input: {
        boardId: string;
        name: string;
        mime: string;
        bytes: Uint8Array;
        boardLimit?: {
            bytes: number;
            files: number;
        };
    }): Attachment | null;
    getAttachment(id: string): Attachment | null;
    readAttachmentBytes(id: string): Uint8Array | null;
    createDocumentImport(attachmentId: string, position: {
        x: number;
        y: number;
    }): DocumentImport | null;
    getDocumentImport(id: string): DocumentImport | null;
    listDocumentImports(boardId?: string): DocumentImport[];
    updateDocumentImport(id: string, status: DocumentImportStatus, fields?: {
        sections?: ImportSection[];
        warnings?: string[];
        agentDescription?: string;
        reason?: string;
        committedNodeIds?: string[];
    }): DocumentImport | null;
    getContextBriefCursor(boardId: string, consumer: string): number | null;
    advanceContextBriefCursor(boardId: string, consumer: string, revision: number): void;
    /** Creates a board without opening it. */
    createBoard(name: string, folder?: string | null): CanvasBoard | null;
    updateBoard(id: string, patch: Pick<Parameters<typeof updateBoardInDB>[2], 'name' | 'folder' | 'mapPosition' | 'relationVocabulary'>): boolean;
    setBoardReadme(id: string, nodeId: string | null): boolean;
    /**
     * Pin a board into the agent's working set (vision move 0a). Workspace-level:
     * survives board switches and restarts. A repeat pin keeps its first
     * attribution, like card pins. False when the board does not exist.
     */
    pinBoard(id: string, reason?: string): boolean;
    unpinBoard(id: string): boolean;
    /** Bounded inactive-board creation; never replaces the state the human has open. */
    createBoardFromBoard(input: {
        sourceBoardId: string;
        name: string;
        folder?: string | null;
        nodeIds?: string[];
        includeReadme?: boolean;
        includeStructure?: boolean;
        requestId?: string;
    }): CanvasBoard | null;
    moveSelectionToNewBoard(input: BoardMoveInput, active: {
        id: string | null;
        storageVersion: number;
        theme: CanvasTheme;
    }, liveState: (id: string) => PersistedCanvasState | undefined, runtimeBlockers: () => ReadonlyMap<string, string>, apply: (state: PersistedCanvasState, affected: string[]) => void): {
        preview: BoardMovePreview;
    } | {
        result: BoardMoveResult;
        replayed: boolean;
    };
}
export {};
