/**
 * Server-side canvas state manager.
 *
 * Maintains the authoritative node layout so that:
 * - Agent tools (Phase 3) can read/mutate canvas state
 * - Client syncs bidirectionally (SSE for server→client, POST for client→server)
 *
 * Persistence: canvas state auto-saves to `.pmx-canvas/canvas.db` (SQLite WAL mode)
 * in the workspace root. Local content operations commit before acknowledgement;
 * camera and drag updates coalesce. Auto-loads on `loadFromDisk()`.
 * Legacy pre-0.2 formats (`.pmx-canvas/state.json`, `.pmx-canvas.json`,
 * `.pmx-canvas-snapshots/`, loose blob files) are no longer imported as of 0.4.0 —
 * the one-shot boot migration into SQLite was retired.
 */
import { BoardCatalog } from './board-catalog.js';
import type { BoardMoveInput } from './board-move.js';
import { type WorkspaceSettings } from '../shared/workspace-settings.js';
import { KnowledgeLifecycle, type Lifecycle } from './knowledge-lifecycle.js';
import { type Tour } from '../shared/tour.js';
import { type WikiBoard } from './wiki-links.js';
import { type WikiLink } from '../shared/memory-graph.js';
import { type AppActor } from './card-app.js';
import type { AppCommand } from '../shared/card-app.js';
import { type CanvasBoard, type ContextPinMeta, type PersistedCanvasState, type CanvasTheme, type AxTimelineQuery } from './canvas-db.js';
import { type DocumentImport } from './document-import.js';
import { type PmxAxActivityKind, type PmxAxElicitation, type PmxAxElicitationInput, type PmxAxModeRequest, type PmxAxMode, type PmxAxCommandDescriptor, type PmxAxPolicy, type PmxAxFocusState, type PmxAxSource, type PmxAxState, type PmxAxWorkItem, type PmxAxWorkItemStatus, type PmxAxApprovalGate, type PmxAxReviewAnnotation, type PmxAxReviewKind, type PmxAxReviewSeverity, type PmxAxReviewStatus, type PmxAxReviewAnchorType, type PmxAxReviewRegion, type PmxAxEvent, type PmxAxEventKind, type PmxAxEvidence, type PmxAxEvidenceKind, type PmxAxSteeringMessage, type PmxAxHostCapability, type PmxAxTimelineSummary } from './ax-state.js';
import { type ContextRead, type ContextReadConsumerSummary, type ContextReadInput, type NodeReadStatus } from './context-reads.js';
import { type PersistedBlobRef, type CanvasSnapshot, type CanvasSnapshotListOptions, type CanvasSnapshotGcOptions, type CanvasSnapshotGcResult, type CanvasNodeState, type CanvasNodeGeometry, type BoardContentRevision, type BoardContentDelta, type ViewportState, type CanvasEdge, type CanvasAnnotation, type CanvasLayout, type CanvasNodeUpdate, type CanvasChangeType, type MutationRecordInfo } from './canvas-types.js';
export * from './canvas-types.js';
export type { PersistedCanvasState } from './canvas-db.js';
interface LoadFromDiskOptions {
    clearExisting?: boolean;
}
interface GroupNodesOptions {
    preservePositions?: boolean;
    layout?: 'grid' | 'column' | 'flow';
    keepGroupFrame?: boolean;
    replace?: boolean;
}
interface ApplyUpdatesOptions {
    skipGroupChildTranslation?: boolean;
    arrange?: boolean;
}
declare class CanvasStateManager {
    private readonly boardExecution;
    private readonly writer;
    private pendingCommit;
    withBoardWriter<T>(subject: string, agent: string | null, run: () => T, mayEdit?: (board: string) => boolean, historyFloor?: () => number): T;
    get boardWriter(): {
        subject: string;
        agent: string | null;
        mayEdit?: (board: string) => boolean;
        historyFloor?: () => number;
    } | undefined;
    private readonly liveBoards;
    private readonly localSaves;
    private nextGeneration;
    private navigationGeneration;
    private readonly hostState;
    private visibleBoard;
    private get boardState();
    /** Identity for board-owned runtime caches. Never shared by a replacement board. */
    get boardIdentity(): object;
    onBoardDispose(cleanup: () => void): () => void;
    private disposeBoardRuntime;
    /** The human's navigation target, independent of the calling operation's board. */
    get visibleBoardId(): string | null;
    get visibleBoardGeneration(): number;
    get isBackgroundBoard(): boolean;
    /** Execute on a live board without activating it, retaining ownership across awaits. */
    withBoard<T>(id: string, fn: () => T): T;
    /** Bind callbacks to their board, rather than the context of whoever invokes them. */
    bindBoard<T extends unknown[], R>(fn: (...args: T) => R): (...args: T) => R;
    /** Viewer/global projections must not inherit the producer's board scope. */
    withVisibleBoard<T>(fn: () => T): T;
    /** Sweep resident runtime owners without loading the entire stored library. */
    forEachLiveBoard(fn: () => void): void;
    private loadBoardState;
    private createBoardState;
    private get nodes();
    private get edges();
    private get annotations();
    private get _viewport();
    private set _viewport(value);
    private get _tour();
    private set _tour(value);
    private get _contextPinnedNodeIds();
    private set _contextPinnedNodeIds(value);
    private get _contextPinMeta();
    private set _contextPinMeta(value);
    private get _storageVersion();
    get boardStorageRevision(): number;
    geometryRevision(boardId: string, id: string): number;
    geometryRevisions(boardId: string): Map<string, number>;
    private set _storageVersion(value);
    private get _contentRevision();
    private set _contentRevision(value);
    private get _revisionFloor();
    private set _revisionFloor(value);
    private get _deletionTombstones();
    private set _deletionTombstones(value);
    private get _boardGeneration();
    private set _boardGeneration(value);
    private get ax();
    private _theme;
    private readonly persistence;
    private readonly catalog;
    private moveRuntimeBlockers;
    private _changeListeners;
    /**
     * Register a listener for state changes. Used by MCP server to emit resource
     * notifications and by the blocking-wait endpoints to await an AX transition.
     * Returns a disposer that unregisters the listener (callers that don't need it
     * — e.g. the long-lived MCP subscription — may ignore the return value).
     */
    onChange(cb: (type: CanvasChangeType) => void): () => void;
    private readonly contextReadListeners;
    onContextRead(listener: (boardId: string | null, read: ContextRead) => void): () => void;
    private readonly workItemListeners;
    onWorkItemsChanged(listener: () => void): () => void;
    private notifyWorkItemsChanged;
    private nodeClock;
    get liveGeometryRevision(): number;
    private notifyChange;
    private readonly mutationListeners;
    onMutation(listener: (info: MutationRecordInfo) => void): () => void;
    private _suppressRecordingDepth;
    /** Run a function with mutation recording suppressed (for undo/redo replay and computed edges). */
    withSuppressedRecording(fn: () => void): void;
    /** Create a closure that runs with recording suppressed. */
    private suppressed;
    recordMutation(info: MutationRecordInfo): void;
    private currentNodeIdSet;
    private applyResolvedGroupBounds;
    private getGroupSnapshot;
    private normalizeNode;
    private refreshLiveWorkCards;
    private refreshCurrentLiveWorkCards;
    /** Reconcile a stored display cache and its cursor clock in the same SQLite transaction. */
    private readProjectedBoard;
    /** Call before capturing a context snapshot, never from per-node getters used during writes. */
    refreshContextWorkCards(): void;
    private nextContentRevision;
    private revisionState;
    /**
     * Stable delta cursor contract: revisions strictly increase per active board;
     * geometry-only writes do not advance them. `reset` means `since` predates
     * retained tombstones, so callers must replace their view with `nodes`.
     */
    readContentDelta(since?: number): BoardContentDelta;
    getContentRevision(): BoardContentRevision;
    private nodeForRead;
    private geometryReplay;
    private translateGroupChildren;
    /** True if any frame in the ancestor chain changed and must be saved too. */
    private recomputeParentGroupBounds;
    private compactGroupChildren;
    private get _db();
    readonly knowledge: KnowledgeLifecycle;
    /** Workspace root backing persistence and workspace-relative path resolution. */
    get workspaceRoot(): string;
    /** Set the workspace root to enable auto-persistence. */
    setWorkspaceRoot(workspaceRoot: string): void;
    isBlobReference(value: unknown): value is PersistedBlobRef;
    resolveBlobReference(value: unknown): unknown;
    getWorkspaceRoot(): string;
    private emptyPersistedState;
    /**
     * Load the board that was open last. Call once on server startup. With no
     * such board the workspace starts on Home (no board open).
     */
    loadFromDisk(options?: LoadFromDiskOptions): boolean;
    get databasePath(): string | null;
    /** Detect both local writes and commits through other SQLite connections. */
    projectionStamp(): string | null;
    readWorkspaceMeta(key: string): string | null;
    writeWorkspaceMeta(key: string, value: string | null): void;
    backupDatabaseTo(path: string): void;
    replaceDatabase(file: string): void;
    private get _activeBoardId();
    private set _activeBoardId(value);
    /** Invalidates asynchronous work whenever the loaded board state is replaced. */
    get boardGeneration(): number;
    get boardLifetimeGeneration(): number;
    /** The execution board, or the open board outside a scoped operation. */
    get activeBoardId(): string | null;
    getActiveBoard(): CanvasBoard | null;
    getHomeBoardContext(): {
        status: "no-board-open";
        message: "No board open.";
        lastBoard: {
            id: string;
            name: string;
        } | null;
    } | undefined;
    createStoredNode(...args: Parameters<BoardCatalog['createStoredNode']>): CanvasNodeState;
    createStoredGroup(...args: Parameters<BoardCatalog['createStoredGroup']>): CanvasNodeState;
    createStoredEdge(...args: Parameters<BoardCatalog['createStoredEdge']>): CanvasEdge;
    /** Stored creations share one durable receipt/commit boundary, never a temporary board switch. */
    private createStoredCreation;
    /** Called inside a transaction: publish no storage clocks until it commits. */
    private stageLiveBoards;
    /** A stored multi-board write retains each live owner's runtime and camera. */
    private reconcileStoredBoards;
    /** Read a board without activating it. This projection is not a write payload. */
    readBoard(id: string, includeBlobs?: boolean | 'summary'): {
        board: CanvasBoard;
        state: PersistedCanvasState;
        layout: CanvasLayout;
    } | null;
    listBoards(): CanvasBoard[];
    storeAttachment(...args: Parameters<BoardCatalog['storeAttachment']>): import("./document-import.js").Attachment | null;
    getAttachment(id: string): import("./document-import.js").Attachment | null;
    readAttachmentBytes(id: string): Uint8Array<ArrayBufferLike> | null;
    createDocumentImport(attachmentId: string, position: {
        x: number;
        y: number;
    }): DocumentImport | null;
    getDocumentImport(id: string): DocumentImport | null;
    listDocumentImports(boardId?: string): DocumentImport[];
    updateDocumentImport(...args: Parameters<BoardCatalog['updateDocumentImport']>): DocumentImport | null;
    requestDocumentImport(id: string): DocumentImport | null;
    hasAttachmentCard(id: string): boolean;
    sponsoredImportRequests(): {
        id: string;
        boardId: string;
        attachmentId: string;
    }[];
    commitDocumentImport(id: string, nodeIds: string[]): DocumentImport | null;
    getContextBriefCursor(boardId: string, consumer: string): number | null;
    advanceContextBriefCursor(boardId: string, consumer: string, revision: number): void;
    createBoard(name: string, folder?: string | null): CanvasBoard | null;
    createJournaledBoard(subject: string, requestId: string, name: string, folder: string | null, onCreated: () => void, agent?: string | null): CanvasBoard;
    /** The host supplies runtime ownership, not another copy of board state. */
    setMoveRuntimeBlockers(read: () => ReadonlyMap<string, string>): void;
    moveSelectionToNewBoard(input: BoardMoveInput): {
        preview: import("./board-move.js").BoardMovePreview;
    } | {
        result: import("./board-move.js").BoardMoveResult;
        replayed: boolean;
    };
    private applyBoardMove;
    updateBoard(...args: Parameters<BoardCatalog['updateBoard']>): boolean;
    setBoardReadme(id: string, nodeId: string | null): boolean;
    pinBoard(id: string, reason?: string): boolean;
    unpinBoard(id: string): boolean;
    createBoardFromBoard(...args: Parameters<BoardCatalog['createBoardFromBoard']>): CanvasBoard | null;
    /** Deletes a board and its snapshots; deleting the open board returns to Home first. */
    deleteBoard(id: string): boolean;
    /**
     * Save pending boards, then select the visible owner. Existing partitions
     * remain live; canvas-operations starts the selected board's runtime/SSE.
     */
    switchBoard(id: string | null): boolean;
    /**
     * Content written while no board is open (Home) lands on a new board, which
     * opens: nothing the human was looking at is displaced.
     */
    private ensureActiveBoard;
    private hasBoardContent;
    /** Debounced save — coalesces rapid mutations into a single write. */
    private scheduleSave;
    private saveToDisk;
    /** A batch and its nested calls share one save set, independent of concurrent requests. */
    withLocalSaves<T>(edit: () => Promise<T>): Promise<T>;
    withLocalSaves<T>(edit: () => T): T;
    private commitLocalSaves;
    flushToDisk(): void;
    private persistedState;
    get persistenceHealth(): {
        ok: boolean;
        lastError: {
            message: string;
            at: string;
        } | null;
    };
    /** Close the SQLite database cleanly. Call on server shutdown. */
    close(): void;
    private get snapshotsDir();
    private applyPersistedState;
    private readResolvedSnapshot;
    getSnapshotDataForPersistence(idOrName: string): {
        snapshot: CanvasSnapshot;
        state: PersistedCanvasState;
    } | null;
    matchesSnapshot(id: string): boolean;
    /** Save current canvas state as a named snapshot. */
    saveSnapshot(name: string): CanvasSnapshot | null;
    /** List saved snapshots, newest first. */
    listSnapshots(options?: CanvasSnapshotListOptions): CanvasSnapshot[];
    gcSnapshots(options?: CanvasSnapshotGcOptions): CanvasSnapshotGcResult;
    /** Restore canvas state from a snapshot. */
    restoreSnapshot(idOrName: string): boolean;
    /** Old snapshots stay readable, but neither whole-board nor one-card restore crosses a move. */
    assertSnapshotRestorable(idOrName: string): void;
    /** Read a snapshot's data without restoring it (for diff). Resolves by ID or name. */
    getSnapshotData(idOrName: string): {
        name: string;
        nodes: CanvasNodeState[];
        edges: CanvasEdge[];
        annotations: CanvasAnnotation[];
        tour?: Tour;
    } | null;
    /** Delete a snapshot. */
    renameSnapshot(id: string, name: string): boolean;
    deleteSnapshot(id: string): boolean;
    /** Remove all snapshots from the DB. Used by test teardown. */
    clearAllSnapshots(): void;
    private restampRestoredContent;
    private semanticData;
    /** A small name/ID catalog, read only when Markdown is saved, never on a drag frame. */
    wikiCatalog(): WikiBoard[];
    /** Backfill only uninitialized live rows, not snapshots or authoritative empty/unresolved bindings. */
    private initializePersistedWikiLinks;
    private bindWikiLinks;
    private nodeContentChanged;
    private setSemanticNode;
    private recordDeletion;
    get viewport(): ViewportState;
    addNode(node: CanvasNodeState, savedWikiLinks?: WikiLink[]): void;
    private recordNodeCreation;
    addJsonRenderNode(node: CanvasNodeState): void;
    addGraphNode(node: CanvasNodeState): void;
    /** Metadata stays on the stored node: no blob hydration, wiki resolution or group reflow. */
    setNodeLifecycle(id: string, value: Lifecycle | null): void;
    updateNode(id: string, patch: Partial<CanvasNodeState>, savedWikiLinks?: WikiLink[] | null): void;
    journalHistoryHead(floor: number): {
        undo: number | undefined;
        redo: number | undefined;
    };
    replayJournalEdit(direction: 'undo' | 'redo', floor: number): {
        ok: boolean;
    };
    journalBookmarks(floor: number): {
        seq: number;
        snapshot: CanvasSnapshot;
    }[];
    restoreJournalBookmark(seq: number): {
        ok: boolean;
    };
    private applyJournalInverse;
    /** Shared writers mutate a detached board. Commit its SQL side effects before updating live state. */
    commitEdit<T extends object>(requestId: string, operation: string, fingerprint: string, edit: () => T & {
        then?: never;
    }, expectedTargets?: Readonly<Record<string, number>>): T;
    /** Check and remove in one synchronous turn. Incoming links can still be waiting for the save debounce. */
    removeLocalNode(id: string): void;
    checkLocalCards(ids: string[], removing?: boolean): void;
    removeNode(id: string): void;
    getNode(id: string): CanvasNodeState | undefined;
    cardApp(boardId: string, actor: AppActor, command: AppCommand): import("../shared/card-app.js").AppView;
    /** A focused read must not advance a viewer's activation on an external write.
     * A live task may also depend on a different board's storage clock. */
    readBoardNode(boardId: string, id: string, full?: boolean, incident?: boolean): {
        node: CanvasNodeState | undefined;
        edges: CanvasEdge[];
    };
    /** Camera targets need geometry, not hydrated documents, frames or image blobs. */
    nodeGeometry(): Array<Pick<CanvasNodeState, 'id' | 'type' | 'position' | 'size'>>;
    /** Who made and last edited each card, and its content revision — no content, no copies. */
    nodeStamps(): Array<Pick<CanvasNodeState, 'id' | 'createdBy' | 'lastEditedBy' | 'contentRevision'>>;
    getNodeForPersistence(id: string): CanvasNodeState | undefined;
    /**
     * Links are tracked apart from text (connection changes, option C of
     * docs/design/LinksOptions.dc.html): a link change advances both endpoints'
     * links revision, never their content revision, so cards keep their read
     * marks while the next incremental brief resends them with their new
     * relations. Generated auto-edges (code graph, board map) do not count.
     * Returns the stamp for the changed link.
     */
    private touchRelations;
    private invalidateRelationTarget;
    /** Saved wiki relationships have the same source/target clocks as native links. */
    private touchWikiRelations;
    private invalidateIncomingRelations;
    addEdge(edge: CanvasEdge): boolean;
    connectSelection(nodeIds: string[], expectedCount: number): number;
    private insertEdge;
    private relationSourceRevision;
    updateEdge(id: string, patch: Partial<Pick<CanvasEdge, 'type' | 'kind' | 'reason' | 'label' | 'style' | 'animated'>>): CanvasEdge | null;
    /**
     * An edge as undo/redo puts it back. A relation change restores the link as it
     * was, author included, under a new revision so the next brief carries it; a
     * style-only change keeps the current stamp, so it never hides a later relabel.
     */
    private replayEdge;
    removeEdge(id: string): boolean;
    getEdges(): CanvasEdge[];
    getEdgesForNode(nodeId: string): CanvasEdge[];
    addAnnotation(annotation: CanvasAnnotation): void;
    removeAnnotation(id: string): boolean;
    getAnnotations(): CanvasAnnotation[];
    private removeEdgesForNode;
    private layoutSnapshot;
    getLayout(includeBlobs?: boolean): CanvasLayout;
    /** Return the edited card only if replacing it reproduces the entire next layout. */
    captureNodeEdit(id: string): () => CanvasNodeState | undefined;
    /** Return the cards whose geometry changed only if nothing else in the next layout did. */
    captureGeometryEdit(): () => CanvasNodeGeometry[] | undefined;
    getLayoutForPersistence(): CanvasLayout;
    getTour(): Tour | undefined;
    setTour(tour: Tour | null): void;
    applyUpdates(updates: CanvasNodeUpdate[], options?: ApplyUpdatesOptions): {
        applied: number;
        skipped: number;
    };
    setViewport(v: Partial<ViewportState>): void;
    get theme(): CanvasTheme;
    getWorkspaceSettings(): WorkspaceSettings;
    updateWorkspaceSettings(patch: Partial<WorkspaceSettings>): WorkspaceSettings;
    setTheme(theme: CanvasTheme): CanvasTheme;
    get contextPinnedNodeIds(): Set<string>;
    getAxState(): PmxAxState;
    /**
     * Replace the canvas-bound AX partition from a persisted blob, normalized against
     * the current node set — the same operation snapshot restore performs internally
     * (`applyPersistedState`), exposed for the demo seed. Both restore nodes whose
     * `data.axStep.workItemId` only resolves if the work items come back with their
     * original ids, so this preserves them verbatim rather than re-creating them.
     */
    applyPersistedAxState(ax: unknown): void;
    getAxFocus(): PmxAxFocusState;
    setAxFocus(nodeIds: string[], options?: {
        source?: PmxAxSource;
        recordHistory?: boolean;
    }): PmxAxFocusState;
    clearAxFocus(): PmxAxFocusState;
    getWorkItems(): PmxAxWorkItem[];
    getWorkItemsOnBoard(boardId: string): PmxAxWorkItem[];
    addWorkItem(input: {
        title: string;
        status?: PmxAxWorkItemStatus;
        detail?: string | null;
        nodeIds?: string[];
        agentId?: string | null;
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxWorkItem;
    updateWorkItem(id: string, patch: {
        title?: string;
        status?: PmxAxWorkItemStatus;
        detail?: string | null;
        nodeIds?: string[];
        agentId?: string | null;
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxWorkItem | null;
    /**
     * A linked node's `data.axWorkStatus` chip is a projection of the work items.
     * Re-derive every chip after any work-item change (write, ingest, undo, redo),
     * unrecorded, so one undo of a work item reverts its chips with it.
     */
    private syncWorkItemProjections;
    getApprovalGates(): PmxAxApprovalGate[];
    requestApproval(input: {
        title: string;
        detail?: string | null;
        action?: string | null;
        nodeIds?: string[];
        ttlMs?: number;
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxApprovalGate;
    resolveApproval(id: string, decision: 'approved' | 'rejected' | 'held', options?: {
        resolution?: string;
        source?: PmxAxSource;
    }): PmxAxApprovalGate | null;
    /** Reopen an auto-held gate with a fresh TTL. */
    reopenApproval(id: string, options?: {
        ttlMs?: number;
        source?: PmxAxSource;
    }): PmxAxApprovalGate | null;
    getReviewAnnotations(): PmxAxReviewAnnotation[];
    addReviewAnnotation(input: {
        body: string;
        kind?: PmxAxReviewKind;
        severity?: PmxAxReviewSeverity;
        anchorType?: PmxAxReviewAnchorType;
        nodeId?: string | null;
        file?: string | null;
        region?: PmxAxReviewRegion | null;
        author?: string | null;
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxReviewAnnotation | null;
    updateReviewAnnotation(id: string, patch: {
        body?: string;
        status?: PmxAxReviewStatus;
        severity?: PmxAxReviewSeverity;
        kind?: PmxAxReviewKind;
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxReviewAnnotation | null;
    getHostCapability(): PmxAxHostCapability | null;
    getElicitations(): PmxAxElicitation[];
    requestElicitation(input: PmxAxElicitationInput, options?: {
        source?: PmxAxSource;
    }): PmxAxElicitation;
    respondElicitation(id: string, response: Record<string, unknown>, options?: {
        source?: PmxAxSource;
    }): PmxAxElicitation | null;
    getModeRequests(): PmxAxModeRequest[];
    requestMode(input: {
        mode: PmxAxMode;
        reason?: string | null;
        nodeIds?: string[];
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxModeRequest;
    resolveModeRequest(id: string, decision: 'approved' | 'rejected', options?: {
        resolution?: string;
        source?: PmxAxSource;
    }): PmxAxModeRequest | null;
    getApproval(id: string): PmxAxApprovalGate | null;
    getElicitation(id: string): PmxAxElicitation | null;
    getModeRequest(id: string): PmxAxModeRequest | null;
    getCommandRegistry(): PmxAxCommandDescriptor[];
    /** Invoke a registry-gated PMX command intent — records a timeline event (no execution). */
    invokeCommand(name: string, args?: Record<string, unknown> | null, options?: {
        source?: PmxAxSource;
    }): PmxAxEvent | null;
    getPolicy(): PmxAxPolicy;
    /** Merge a declarative tool/prompt policy patch (canvas-bound, snapshotted). */
    setPolicy(patch: {
        tools?: Partial<PmxAxPolicy['tools']>;
        prompt?: Partial<PmxAxPolicy['prompt']>;
        scope?: {
            nodeIds: string[];
            padding?: number;
        } | null;
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxPolicy;
    setHostCapability(input: unknown, options?: {
        source?: PmxAxSource;
    }): PmxAxHostCapability;
    recordAxEvent(input: {
        kind: PmxAxEventKind;
        summary: string;
        detail?: string | null;
        nodeIds?: string[];
        data?: Record<string, unknown> | null;
    }, options?: {
        source?: PmxAxSource;
        agentId?: string | null;
    }): PmxAxEvent;
    addEvidence(input: {
        kind: PmxAxEvidenceKind;
        title: string;
        body?: string | null;
        ref?: string | null;
        nodeIds?: string[];
        data?: Record<string, unknown> | null;
    }, options?: {
        source?: PmxAxSource;
    }): PmxAxEvidence;
    recordSteeringMessage(message: string, options?: {
        source?: PmxAxSource;
        agentId?: string | null;
        target?: string | null;
    }): PmxAxSteeringMessage;
    markSteeringDelivered(id: string, consumer?: string | null): boolean;
    ingestActivity(input: {
        kind: PmxAxActivityKind;
        title: string;
        summary?: string | null;
        outcome?: 'success' | 'failure';
        ref?: string | null;
        nodeIds?: string[];
        data?: Record<string, unknown> | null;
        reactions?: {
            workItem?: false | {
                status?: PmxAxWorkItemStatus;
                detail?: string | null;
            };
            evidence?: false | {
                kind?: PmxAxEvidenceKind;
                body?: string | null;
            };
            review?: false | {
                severity?: PmxAxReviewSeverity;
                kind?: PmxAxReviewKind;
                anchorType?: PmxAxReviewAnchorType;
                nodeId?: string | null;
            };
        };
    }, options?: {
        source?: PmxAxSource;
    }): {
        event: PmxAxEvent;
        workItem: PmxAxWorkItem | null;
        evidence: PmxAxEvidence | null;
        review: PmxAxReviewAnnotation | null;
    };
    getAxEvents(q?: AxTimelineQuery): PmxAxEvent[];
    getAxEvidence(q?: AxTimelineQuery): PmxAxEvidence[];
    getAxSteering(q?: AxTimelineQuery & {
        onlyPending?: boolean;
    }): PmxAxSteeringMessage[];
    getPendingSteering(options?: {
        consumer?: string;
        limit?: number;
        addressedOnly?: boolean;
        offset?: number;
    }): PmxAxSteeringMessage[];
    getPendingSteeringForContext(options?: {
        consumer?: string;
        limit?: number;
        addressedOnly?: boolean;
        offset?: number;
    }): PmxAxSteeringMessage[];
    getPendingSteeringCount(consumer?: string): number;
    getAxTimelineSummary(): PmxAxTimelineSummary;
    /** Records one agent context read (diagnostics; never notifies, so a read cannot trigger reads). */
    recordContextRead(input: ContextReadInput, boardId?: string | null): ContextRead | null;
    /**
     * The delivered ids that are nodes on the read board: those read in full with
     * their content revision now, and every one that arrived (summaries included)
     * with its links revision now.
     */
    private readRevisions;
    /** Per node on a board, the newest links revision an agent read carried. */
    getSeenLinks(boardId?: string | null): Record<string, number>;
    /** Per node on a board, the latest agent read that delivered its content. */
    getNodeReadStatus(boardId?: string | null): NodeReadStatus[];
    /** The latest agent read on a board, of any kind, or null. */
    getBoardLastRead(boardId?: string | null): {
        lastReadAt: string;
        lastReadBy: string;
    } | null;
    /** Nodes on a board whose content an agent read at or after `since` (ISO). */
    getReadNodeIdsSince(boardId: string | null, since: string): string[];
    getContextReads(limit?: number): {
        reads: ContextRead[];
        summary: ContextReadConsumerSummary[];
    };
    getAxTimeline(q?: AxTimelineQuery): {
        events: PmxAxEvent[];
        evidence: PmxAxEvidence[];
        steering: PmxAxSteeringMessage[];
        summary: PmxAxTimelineSummary;
    };
    /**
     * Replace the pin set. Newly pinned nodes are attributed to the current
     * actor (with `reason` when given); pins that stay keep their attribution.
     * `restore` re-applies saved attribution, so undo does not re-attribute.
     */
    setContextPins(nodeIds: string[], options?: {
        reason?: string;
        restore?: Map<string, ContextPinMeta>;
    }): void;
    /** Who pinned each current pin, when and why (pins with an unknown pinner are absent). */
    getContextPinMeta(): Record<string, ContextPinMeta>;
    private pinMetaRecord;
    clearContextPins(): void;
    groupMemberIds(groupId: string): string[];
    /** Move child nodes into a group. Sets data.parentGroup on children and data.children on the group. */
    groupNodes(groupId: string, childIds: string[], options?: GroupNodesOptions): boolean;
    /**
     * Ungroup = dissolve: the children become independent nodes (members of the
     * enclosing group when nested) and the frame is removed, in one undo step.
     * Delegates to `removeNode` so the human's Ungroup and the agent's
     * `group.remove` are the same operation. False when `groupId` is not a group.
     */
    ungroupNodes(groupId: string): boolean;
    /**
     * Internal membership step: release every child but keep the frame (the
     * first half of "set this group's children to …"). Not an ungroup — a
     * human or agent ungroup dissolves the frame (`ungroupNodes`).
     */
    releaseGroupChildren(groupId: string): boolean;
    clear(): void;
}
export declare const boardCatalogEpoch: `${string}-${string}-${string}-${string}-${string}`;
export declare const canvasState: CanvasStateManager;
