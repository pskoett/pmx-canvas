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

import { BoardCatalog, edgeWithoutStamp } from './board-catalog.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BoardMoveInput } from './board-move.js';
import { boardMoveBoundary } from './card-relocation.js';
import { mutationHistory, snapshotContent } from './mutation-history.js';
import {
  DEFAULT_WORKSPACE_SETTINGS,
  workspaceSettingsPatchSchema,
  workspaceSettingsSchema,
  type WorkspaceSettings,
} from '../shared/workspace-settings.js';
import { KnowledgeLifecycle, lifecycleSchema, type Lifecycle } from './knowledge-lifecycle.js';
import { relationSourceEnd, selectionLinks } from '../shared/relations.js';
import { OperationError } from './operations/types.js';
import { tourSchema, type Tour } from '../shared/tour.js';
import { existsSync, readFileSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeCanvasNodeData } from './canvas-provenance.js';
import { resolveWikiLinks, wikiReferences, type WikiBoard } from './wiki-links.js';
import { wikiLinksFromData, type WikiLink } from '../shared/memory-graph.js';
import { isLocalSharedCard } from '../shared/canvas-node-kind.js';
import { interact, type AppActor } from './card-app.js';
import type { AppCommand } from '../shared/card-app.js';
import {
  saveNodeEditToDB,
  saveStateToDB,
  saveThemeToDB,
  commitBoardChange,
  loadStateFromDB,
  boardStorageVersion,
  assertBoardStorageVersion,
  saveSnapshotToDB,
  loadSnapshotFromDB,
  listSnapshotsFromDB,
  deleteSnapshotFromDB,
  renameSnapshotInDB,
  createBoardInDB,
  invalidateLinksInDB,
  invalidateIncomingLinksInDB,
  deleteBoardFromDB,
  getBoardFromDB,
  listBoardsFromDB,
  readMetaFromDB,
  writeMetaToDB,
  setActiveBoardIdInDB,
  type CanvasBoard,
  type ContextPinMeta,
  type PersistedCanvasState,
  type CanvasTheme,
  type AxTimelineQuery,
} from './canvas-db.js';
import { updateImport, type DocumentImport } from './document-import.js';
import { normalizeCanvasTheme } from './canvas-db.js';
import {
  type CanvasPlacementRect,
  computeGroupBounds,
  computeManualGroupLayout,
  computePackedGroupLayout,
  resolveGroupCollision,
} from './placement.js';
import {
  createEmptyAxState,
  type PmxAxActivityKind,
  type PmxAxElicitation,
  type PmxAxElicitationInput,
  type PmxAxModeRequest,
  type PmxAxMode,
  type PmxAxCommandDescriptor,
  type PmxAxPolicy,
  type PmxAxFocusState,
  type PmxAxSource,
  type PmxAxState,
  type PmxAxWorkItem,
  type PmxAxWorkItemStatus,
  type PmxAxApprovalGate,
  type PmxAxReviewAnnotation,
  type PmxAxReviewKind,
  type PmxAxReviewSeverity,
  type PmxAxReviewStatus,
  type PmxAxReviewAnchorType,
  type PmxAxReviewRegion,
  type PmxAxEvent,
  type PmxAxEventKind,
  type PmxAxEvidence,
  type PmxAxEvidenceKind,
  type PmxAxSteeringMessage,
  type PmxAxHostCapability,
  type PmxAxTimelineSummary,
} from './ax-state.js';
import { AxStateManager } from './ax-state-manager.js';
import { currentActor, namedEdgeActor, unknownActor } from './attribution.js';
import {
  appendContextReadToDB,
  loadContextReadsFromDB,
  loadNodeReadStatusFromDB,
  loadSeenLinksFromDB,
  loadBoardLastReadFromDB,
  loadReadNodeIdsSince,
  type ContextRead,
  type ContextReadConsumerSummary,
  type ContextReadInput,
  type NodeReadStatus,
} from './context-reads.js';

import {
  PMX_CANVAS_DIR,
  type PersistedBlobRef,
  type CanvasSnapshot,
  type CanvasSnapshotListOptions,
  type CanvasSnapshotGcOptions,
  type CanvasSnapshotGcResult,
  type CanvasNodeState,
  type CanvasNodeGeometry,
  type NodeDeletionTombstone,
  type BoardContentRevision,
  type BoardContentDelta,
  type ViewportState,
  type CanvasEdge,
  type CanvasAnnotation,
  type CanvasLayout,
  type CanvasNodeUpdate,
  type CanvasChangeType,
  defaultBoardName,
  type MutationRecordInfo,
} from './canvas-types.js';
import { advanceAxFlowLoops } from './ax-flow-loop.js';
import { refreshWorkboardNodes } from './workboard.js';
export * from './canvas-types.js';
import { CanvasPersistence, BoardSave, applyPersistedState, type LiveBoardState } from './canvas-persistence.js';
function logCanvasStateWarning(action: string, error: unknown, details?: Record<string, unknown>): void {
  console.warn(`[canvas-state] ${action}`, { error, ...(details ?? {}) });
}

function normalizePositiveInteger(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

function normalizeSnapshotTimestamp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

const SNAPSHOTS_SUBDIR = 'snapshots';
const WORK_PROJECTION = 'system.work-projection';

// Capture before the draft takes ownership. Only decode rows Undo actually needs.
function captureInverse<T extends { id: string }>(before: T[]) {
  const earlier = new Map(before.map((row) => [row.id, JSON.stringify(row)]));
  return (after: T[]): Array<[string, T | null]> => {
    const inverse: Array<[string, T | null]> = [];
    for (const row of after) {
      const old = earlier.get(row.id);
      if (old !== JSON.stringify(row)) inverse.push([row.id, old === undefined ? null : JSON.parse(old)]);
      earlier.delete(row.id);
    }
    for (const [id, old] of earlier) inverse.push([id, JSON.parse(old)]);
    return inverse;
  };
}
interface BoardInverse {
  nodes: Array<[string, CanvasNodeState | null]>;
  edges: Array<[string, CanvasEdge | null]>;
  annotations: Array<[string, CanvasAnnotation | null]>;
  workItems?: Array<[string, PmxAxWorkItem | null]>;
  elicitations?: Array<[string, PmxAxElicitation | null]>;
}

// Re-export for backward compat — canonical definition is now in canvas-db.ts
export type { PersistedCanvasState } from './canvas-db.js';

interface LoadFromDiskOptions {
  clearExisting?: boolean;
}

type EdgeStamp = Pick<CanvasEdge, 'revision' | 'changedBy' | 'changedAt' | 'createdBy' | 'createdAt'>;

/** A link's authorship and revision fields, without the relation itself. */
function edgeStamp(edge: CanvasEdge): EdgeStamp {
  const { revision, changedBy, changedAt, createdBy, createdAt } = edge;
  return Object.fromEntries(
    Object.entries({ revision, changedBy, changedAt, createdBy, createdAt }).filter(([, value]) => value !== undefined),
  ) as EdgeStamp;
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

function formatBatchUpdateDescription(updates: CanvasNodeUpdate[]): string {
  let moved = 0;
  let resized = 0;
  let collapsed = 0;

  for (const update of updates) {
    if (update.position) moved++;
    if (update.size) resized++;
    if (update.collapsed !== undefined) collapsed++;
  }

  const parts: string[] = [];
  if (moved > 0) parts.push(`${moved} moved`);
  if (resized > 0) parts.push(`${resized} resized`);
  if (collapsed > 0) parts.push(`${collapsed} collapsed`);

  const prefix = `Updated ${updates.length} node${updates.length === 1 ? '' : 's'}`;
  return parts.length > 0 ? `${prefix} (${parts.join(', ')})` : prefix;
}

class CanvasStateManager {
  private readonly boardExecution = new AsyncLocalStorage<LiveBoardState>();
  private readonly writer = new AsyncLocalStorage<{
    subject: string;
    agent: string | null;
    mayEdit?: (board: string) => boolean;
    historyFloor?: () => number;
  }>();
  private pendingCommit: {
    changes: Set<CanvasChangeType>;
    mutations: MutationRecordInfo[];
    backlinks: Map<string, Set<string>>;
    checkedTargets: Set<string>;
  } | null = null;

  withBoardWriter<T>(
    subject: string,
    agent: string | null,
    run: () => T,
    mayEdit?: (board: string) => boolean,
    historyFloor?: () => number,
  ): T {
    return this.writer.run({ subject, agent, mayEdit, historyFloor }, run);
  }

  get boardWriter() {
    return this.writer.getStore();
  }

  private readonly liveBoards = new Map<string, LiveBoardState>();
  private readonly localSaves = new AsyncLocalStorage<{ touched?: Set<LiveBoardState> }>();
  private nextGeneration = 0;
  private navigationGeneration = 0;
  private readonly hostState: { capability: PmxAxHostCapability | null } = { capability: null };
  private visibleBoard = this.createBoardState();

  private get boardState(): LiveBoardState {
    const board = this.boardExecution.getStore() ?? this.visibleBoard;
    if (board.disposed) throw new OperationError('The target board was deleted or the workspace was replaced.', 409);
    return board;
  }

  /** Identity for board-owned runtime caches. Never shared by a replacement board. */
  get boardIdentity(): object {
    return this.boardState;
  }

  onBoardDispose(cleanup: () => void): () => void {
    const board = this.boardState;
    board.cleanup.push(cleanup);
    return () => {
      const index = board.cleanup.indexOf(cleanup);
      if (index >= 0) board.cleanup.splice(index, 1);
    };
  }

  private disposeBoardRuntime(board: LiveBoardState): void {
    for (const cleanup of board.cleanup.splice(0)) cleanup();
  }

  /** The human's navigation target, independent of the calling operation's board. */
  get visibleBoardId(): string | null {
    return this.visibleBoard.id;
  }

  get visibleBoardGeneration(): number {
    return this.navigationGeneration;
  }

  get isBackgroundBoard(): boolean {
    return this.boardState !== this.visibleBoard;
  }

  /** Execute on a live board without activating it, retaining ownership across awaits. */
  withBoard<T>(id: string, fn: () => T): T {
    const board = this.loadBoardState(id);
    return this.boardExecution.run(board, fn);
  }

  /** Bind callbacks to their board, rather than the context of whoever invokes them. */
  bindBoard<T extends unknown[], R>(fn: (...args: T) => R): (...args: T) => R {
    const board = this.boardState;
    return (...args) => this.boardExecution.run(board, () => fn(...args));
  }

  /** Viewer/global projections must not inherit the producer's board scope. */
  withVisibleBoard<T>(fn: () => T): T {
    return this.boardExecution.exit(fn);
  }

  /** Sweep resident runtime owners without loading the entire stored library. */
  forEachLiveBoard(fn: () => void): void {
    for (const board of new Set([this.visibleBoard, ...this.liveBoards.values()])) {
      this.boardExecution.run(board, fn);
    }
  }

  private loadBoardState(id: string): LiveBoardState {
    const cached = this.liveBoards.get(id);
    if (cached && this._db && cached.storageVersion === boardStorageVersion(this._db, id)) return cached;
    if (cached?.save.dirty)
      throw new OperationError(
        `Board "${id}" changed in another writer. Reconcile unsaved edits before continuing.`,
        409,
      );
    const state = this._db ? this.readProjectedBoard(id) : null;
    if (!state) throw new OperationError(`Board "${id}" not found.`, 404);
    const board = cached ?? this.createBoardState();
    board.id = id;
    this.boardExecution.run(board, () => {
      this.initializePersistedWikiLinks(state, id);
      this.applyPersistedState({ ...state, theme: this._theme });
    });
    this.liveBoards.set(id, board);
    return board;
  }

  private createBoardState(): LiveBoardState {
    return {
      id: null,
      disposed: false,
      cleanup: [],
      nodes: new Map(),
      edges: new Map(),
      annotations: new Map(),
      viewport: { x: 0, y: 0, scale: 1 },
      tour: undefined,
      contextPinnedNodeIds: new Set(),
      contextPinMeta: new Map(),
      storageVersion: 0,
      moveBoundary: null,
      contentRevision: 0,
      revisionFloor: 0,
      deletionTombstones: [],
      generation: ++this.nextGeneration,
      save: new BoardSave(),
      ax: new AxStateManager(
        {
          getNodeIds: () => this.currentNodeIdSet(),
          getDb: () => this._db,
          scheduleSave: () => this.scheduleSave(),
          notifyChange: (type) => this.notifyChange(type),
          recordMutation: (info) => this.recordMutation(info),
          suppressed: (fn) => this.suppressed(fn),
          workItemsChanged: () => this.syncWorkItemProjections(),
        },
        this.hostState,
      ),
    };
  }

  private get nodes() {
    return this.boardState.nodes;
  }
  private get edges() {
    return this.boardState.edges;
  }
  private get annotations() {
    return this.boardState.annotations;
  }
  private get _viewport() {
    return this.boardState.viewport;
  }
  private set _viewport(value: ViewportState) {
    this.boardState.viewport = value;
  }
  private get _tour() {
    return this.boardState.tour;
  }
  private set _tour(value: Tour | undefined) {
    this.boardState.tour = value;
  }
  private get _contextPinnedNodeIds() {
    return this.boardState.contextPinnedNodeIds;
  }
  private set _contextPinnedNodeIds(value: Set<string>) {
    this.boardState.contextPinnedNodeIds = value;
  }
  private get _contextPinMeta() {
    return this.boardState.contextPinMeta;
  }
  private set _contextPinMeta(value: Map<string, ContextPinMeta>) {
    this.boardState.contextPinMeta = value;
  }
  private get _storageVersion() {
    return this.boardState.storageVersion;
  }
  get boardStorageRevision() {
    return this.boardState.storageVersion;
  }
  geometryRevision(boardId: string, id: string) {
    return (
      this._db
        ?.query<{ geometry_revision: number }, [string, string]>(
          'SELECT geometry_revision FROM nodes WHERE board_id=? AND id=?',
        )
        .get(boardId, id)?.geometry_revision ?? 0
    );
  }
  geometryRevisions(boardId: string) {
    return new Map(
      this._db
        ?.query<{ id: string; geometry_revision: number }, [string]>(
          'SELECT id, geometry_revision FROM nodes WHERE board_id=?',
        )
        .all(boardId)
        .map((row) => [row.id, row.geometry_revision] as const),
    );
  }
  private set _storageVersion(value: number) {
    this.boardState.storageVersion = value;
  }
  private get _contentRevision() {
    return this.boardState.contentRevision;
  }
  private set _contentRevision(value: number) {
    this.boardState.contentRevision = value;
  }
  private get _revisionFloor() {
    return this.boardState.revisionFloor;
  }
  private set _revisionFloor(value: number) {
    this.boardState.revisionFloor = value;
  }
  private get _deletionTombstones() {
    return this.boardState.deletionTombstones;
  }
  private set _deletionTombstones(value: NodeDeletionTombstone[]) {
    this.boardState.deletionTombstones = value;
  }
  private get _boardGeneration() {
    return this.boardState.generation;
  }
  private set _boardGeneration(value: number) {
    this.boardState.generation = value;
  }
  private get ax() {
    return this.boardState.ax;
  }

  private _theme: CanvasTheme = 'harbor';
  private readonly persistence = new CanvasPersistence();
  private readonly catalog = new BoardCatalog(this.persistence, {
    activeBoardId: () => this.activeBoardId,
    liveBoard: (id) => this.liveBoards.get(id),
    pinsChanged: () => this.notifyChange('pins'),
    flushToDisk: () => this.flushToDisk(),
    readBoard: (id, blobs) => this.readBoard(id, blobs),
    normalizeNode: (node) => this.normalizeNode(node),
    invalidateRelationTarget: (boardId, nodeId) => this.invalidateRelationTarget(boardId, nodeId),
    createStoredCreation: (...args) => this.createStoredCreation(...args),
  });
  private moveRuntimeBlockers: () => ReadonlyMap<string, string> = () => new Map();

  // ── Change listeners (for MCP resource notifications) ──────
  private _changeListeners: ((type: CanvasChangeType) => void)[] = [];

  /**
   * Register a listener for state changes. Used by MCP server to emit resource
   * notifications and by the blocking-wait endpoints to await an AX transition.
   * Returns a disposer that unregisters the listener (callers that don't need it
   * — e.g. the long-lived MCP subscription — may ignore the return value).
   */
  onChange(cb: (type: CanvasChangeType) => void): () => void {
    const owner = this.boardExecution.getStore();
    const listener = owner
      ? (type: CanvasChangeType) => {
          if (owner === this.boardState) this.boardExecution.run(owner, () => cb(type));
        }
      : cb;
    this._changeListeners.push(listener);
    return () => {
      const i = this._changeListeners.indexOf(listener);
      if (i >= 0) this._changeListeners.splice(i, 1);
    };
  }

  private readonly contextReadListeners = new Set<(boardId: string | null, read: ContextRead) => void>();
  onContextRead(listener: (boardId: string | null, read: ContextRead) => void): () => void {
    this.contextReadListeners.add(listener);
    return () => {
      this.contextReadListeners.delete(listener);
    };
  }
  // State projections also run for offline callers that never construct a workbench.
  private readonly workItemListeners = new Set<() => void>([
    () => refreshWorkboardNodes(this),
    () => advanceAxFlowLoops(this),
  ]);
  onWorkItemsChanged(listener: () => void): () => void {
    this.workItemListeners.add(listener);
    return () => {
      this.workItemListeners.delete(listener);
    };
  }
  private notifyWorkItemsChanged() {
    for (const listener of [...this.workItemListeners]) {
      try {
        listener();
      } catch (error) {
        logCanvasStateWarning('work-items-changed listener failed', error);
      }
    }
  }

  // SQLite revisions advance only on save. Live frames and reads must also order moves within a debounce.
  private nodeClock = 0;
  get liveGeometryRevision() {
    return this.nodeClock;
  }

  private notifyChange(type: CanvasChangeType): void {
    if (type === 'nodes') this.nodeClock++;
    if (this.pendingCommit) {
      this.pendingCommit.changes.add(type);
      return;
    }
    if (type === 'ax') this.refreshLiveWorkCards();
    // Iterate a snapshot: a listener (e.g. a blocking-wait via onChange) may dispose
    // itself synchronously here, and splicing the live array mid-iteration would skip
    // the next listener for this notification.
    for (const cb of [...this._changeListeners]) {
      try {
        cb(type);
      } catch (error) {
        logCanvasStateWarning('change-listener failed', error, { type });
      }
    }
  }

  private readonly mutationListeners = new Set<(info: MutationRecordInfo) => void>();
  onMutation(listener: (info: MutationRecordInfo) => void): () => void {
    this.mutationListeners.add(listener);
    return () => {
      this.mutationListeners.delete(listener);
    };
  }
  // The ONE recording-suppression counter (depth-counted so nested suppressed
  // scopes compose). Two related mechanisms are deliberately NOT merged into
  // it: `mutationHistory._replaying` guards direct `record()` calls during
  // undo/redo replay, and the operation registry's `suppressEmitDepth`
  // suppresses SSE emits during meta-ops (canvas.batch) — whose sub-ops must
  // still record history, just as undo/redo still emits SSE while recording is
  // suppressed here. The three counters are active at different times.
  private _suppressRecordingDepth = 0;

  /** Run a function with mutation recording suppressed (for undo/redo replay and computed edges). */
  withSuppressedRecording(fn: () => void): void {
    this._suppressRecordingDepth++;
    try {
      fn();
    } finally {
      this._suppressRecordingDepth--;
    }
  }

  /** Create a closure that runs with recording suppressed. */
  private suppressed(fn: () => void): () => void {
    return () => this.withSuppressedRecording(fn);
  }

  recordMutation(info: MutationRecordInfo): void {
    if (this._suppressRecordingDepth > 0) return;
    if (this.pendingCommit) {
      this.pendingCommit.mutations.push(info);
      return;
    }
    for (const listener of [...this.mutationListeners]) {
      try {
        listener(info);
      } catch (error) {
        logCanvasStateWarning('mutation-recorder failed', error, { description: info.description });
      }
    }
  }

  private currentNodeIdSet(): Set<string> {
    return new Set(this.nodes.keys());
  }

  private applyResolvedGroupBounds(
    group: CanvasNodeState,
    groupId: string,
    childIds: string[],
    bounds: { x: number; y: number; width: number; height: number },
    existingGroups?: CanvasPlacementRect[],
  ): void {
    const otherGroups =
      existingGroups ?? Array.from(this.nodes.values()).filter((node) => node.id !== groupId && node.type === 'group');
    const resolved = resolveGroupCollision(bounds, otherGroups);
    const deltaX = resolved.x - bounds.x;
    const deltaY = resolved.y - bounds.y;

    if (deltaX !== 0 || deltaY !== 0) {
      for (const childId of childIds) {
        const child = this.nodes.get(childId);
        if (!child || child.type === 'group') continue;
        this.nodes.set(childId, {
          ...child,
          position: {
            x: child.position.x + deltaX,
            y: child.position.y + deltaY,
          },
        });
      }
    }

    this.nodes.set(groupId, {
      ...group,
      position: { x: resolved.x, y: resolved.y },
      size: { width: bounds.width, height: bounds.height },
    });
  }

  private getGroupSnapshot(
    groupId: string,
    includeFrames = false,
  ): {
    group: CanvasNodeState;
    childIds: string[];
    children: CanvasNodeState[];
  } | null {
    const group = this.nodes.get(groupId);
    if (!group || group.type !== 'group') return null;

    const childIds = (group.data.children as string[]) ?? [];
    const children = childIds
      .map((id) => this.nodes.get(id))
      .filter((node): node is CanvasNodeState => node !== undefined && (includeFrames || node.type !== 'group'));

    return { group, childIds, children };
  }

  private normalizeNode(
    node: CanvasNodeState,
    workItems?: PmxAxWorkItem[],
    options: { boardId?: string; projectWork?: boolean } = {},
  ): CanvasNodeState {
    const data = { ...node.data };
    // These persisted fields are a derived display cache, never a second task record.
    if (options.projectWork !== false && node.type === 'status' && typeof data.workItemId === 'string') {
      const tasks =
        typeof data.workItemBoardId === 'string' && data.workItemBoardId !== options.boardId
          ? this.getWorkItemsOnBoard(data.workItemBoardId)
          : (workItems ?? this.getWorkItems());
      const task = tasks.find((item) => item.id === data.workItemId);
      data.title = task?.title ?? 'Task unavailable';
      data.detail = task?.detail ?? '';
      data.liveWorkAvailable = !!task;
      data.liveWorkSource = task?.agentId ?? task?.source ?? '';
      delete data.progress;
      delete data.content;
      delete data.axWorkStatus;
      if (task) data.workState = task.status;
      else delete data.workState;
    }
    // Lifecycle is optional metadata, never a card taxonomy or validation clock.
    delete data.categoryId;
    if (data.contentOrigin !== undefined && data.contentOrigin !== 'authored' && data.contentOrigin !== 'imported') {
      throw new OperationError('Content origin must be authored or imported.');
    }
    if (data.lifecycleOverride !== undefined && data.lifecycleOverride !== null) {
      const lifecycle = lifecycleSchema.safeParse(data.lifecycleOverride);
      if (!lifecycle.success) throw new OperationError('Invalid lifecycle override.');
      data.lifecycleOverride = lifecycle.data;
    }
    delete data.createdBy;
    delete data.lastEditedBy;
    delete data.contentRevision;
    return {
      ...node,
      data: normalizeCanvasNodeData(node.type, data),
      createdBy: node.createdBy ?? unknownActor(),
      lastEditedBy: node.lastEditedBy ?? unknownActor(),
      contentRevision: Number.isSafeInteger(node.contentRevision) ? node.contentRevision : 0,
      linksRevision: Number.isSafeInteger(node.linksRevision) ? node.linksRevision : 0,
    };
  }

  private refreshLiveWorkCards(): void {
    const owner = this.boardState;
    this.forEachLiveBoard(() => {
      // Derived cache refreshes must not turn a clean stale board into an unsaved conflict.
      if (
        this.boardState !== owner &&
        this._db &&
        this._activeBoardId &&
        !this.boardState.save.dirty &&
        this._storageVersion !== boardStorageVersion(this._db, this._activeBoardId)
      )
        return;
      this.refreshCurrentLiveWorkCards();
    });
  }

  private refreshCurrentLiveWorkCards(preserveAttribution = false): void {
    this.withSuppressedRecording(() => {
      const tasks = this.getWorkItems();
      for (const node of this.nodes.values()) {
        if (node.type !== 'status' || typeof node.data.workItemId !== 'string') continue;
        const next = this.normalizeNode(node, tasks);
        if (!this.nodeContentChanged(node, next)) continue;
        // A clean destination can use the same journaled projection as a reopened board.
        if (
          this._db &&
          !this._db.inTransaction &&
          this._activeBoardId &&
          !this.boardState.save.dirty &&
          node.data.workItemBoardId &&
          node.data.workItemBoardId !== this._activeBoardId
        ) {
          this.readProjectedBoard(this._activeBoardId);
          this.notifyChange('nodes');
          return;
        }
        if (preserveAttribution) {
          delete next.data.agentSummary;
          delete next.data.summary;
          this.nodes.set(node.id, {
            ...next,
            contentRevision: this.nextContentRevision(),
            contentChangedAt: new Date().toISOString(),
          });
          this.scheduleSave();
        } else this.updateNode(node.id, { data: next.data });
      }
    });
  }

  /** Reconcile a stored display cache and its cursor clock in the same SQLite transaction. */
  private readProjectedBoard(boardId: string): PersistedCanvasState | null {
    const db = this._db!;
    // Validation inside another write must not change its captured versions or
    // publish resident clocks before that outer transaction commits.
    if (db.inTransaction) return loadStateFromDB(db, boardId);
    const projected: CanvasNodeState[] = [];
    let previousVersion = 0;
    const state = db
      .transaction(() => {
        const state = loadStateFromDB(db, boardId);
        if (!state) return null;
        previousVersion = state.storageVersion ?? 0;
        state.revisionState ??= { revision: 0, floor: 0, tombstones: [] };
        const revision = state.revisionState;
        state.nodes = state.nodes.map((node) => {
          if (node.type !== 'status' || typeof node.data.workItemId !== 'string') return node;
          const next = this.normalizeNode(node, state.ax?.workItems ?? [], { boardId });
          if (!this.nodeContentChanged(node, next)) return node;
          delete next.data.agentSummary;
          delete next.data.summary;
          next.contentRevision = ++revision.revision;
          next.contentChangedAt = new Date().toISOString();
          projected.push(next);
          return next;
        });
        if (projected.length) {
          const save = () => {
            state.storageVersion = saveStateToDB(db, boardId, state);
            return { ok: true };
          };
          if (db.query('SELECT 1 FROM board_changes WHERE board_id=? LIMIT 1').get(boardId))
            commitBoardChange(db, boardId, '', null, randomUUID(), WORK_PROJECTION, '', save);
          else save();
        }
        return state;
      })
      .immediate();
    const live = this.liveBoards.get(boardId);
    if (state && projected.length && live && !live.save.dirty && live.storageVersion === previousVersion) {
      // Only the derived cache changed. Do not reinstall AX or renew approval TTLs.
      this.boardExecution.run(live, () => {
        for (const node of projected) this.nodes.set(node.id, structuredClone(node));
        this._contentRevision = state.revisionState!.revision;
        this._storageVersion = state.storageVersion!;
      });
    }
    return state;
  }

  /** Call before capturing a context snapshot, never from per-node getters used during writes. */
  refreshContextWorkCards(): void {
    if (!this._db || !this._activeBoardId) return;
    if (this.boardState.save.dirty) {
      this.refreshCurrentLiveWorkCards(true);
      return;
    }
    const state = this.readProjectedBoard(this._activeBoardId);
    if (state && state.storageVersion !== this._storageVersion) this.applyPersistedState(state, false);
  }

  private nextContentRevision(): number {
    this._contentRevision += 1;
    return this._contentRevision;
  }

  private revisionState() {
    return {
      revision: this._contentRevision,
      floor: this._revisionFloor,
      tombstones: structuredClone(this._deletionTombstones),
    };
  }

  /**
   * Stable delta cursor contract: revisions strictly increase per active board;
   * geometry-only writes do not advance them. `reset` means `since` predates
   * retained tombstones, so callers must replace their view with `nodes`.
   */
  readContentDelta(since = this._contentRevision): BoardContentDelta {
    const cursor = Math.max(0, Math.floor(since));
    const reset = cursor < this._revisionFloor;
    return {
      since: cursor,
      revision: this._contentRevision,
      retentionFloor: this._revisionFloor,
      reset,
      nodes: Array.from(this.nodes.values())
        .filter((node) => reset || Math.max(node.contentRevision ?? 0, node.linksRevision ?? 0) > cursor)
        .map((node) => structuredClone(this.nodeForRead(node))),
      deleted: reset
        ? []
        : this._deletionTombstones.filter((item) => item.revision > cursor).map((item) => structuredClone(item)),
    };
  }

  getContentRevision(): BoardContentRevision {
    return { revision: this._contentRevision, retentionFloor: this._revisionFloor };
  }

  private nodeForRead(node: CanvasNodeState, includeBlobs = true): CanvasNodeState {
    const live = node.type === 'status' && typeof node.data.workItemId === 'string' ? this.normalizeNode(node) : node;
    const resolved = includeBlobs ? this.persistence.resolveNodeDataBlobs(live) : live;
    return {
      ...resolved,
      pinned: resolved.pinned || this._contextPinnedNodeIds.has(resolved.id),
    };
  }

  // Capture each card once, including implicit translations. Replaying a frame
  // must not translate its current children a second time or restore stale content.
  private geometryReplay(originals: Map<string, CanvasNodeState>) {
    const geometry = ({ position, size, zIndex, collapsed }: CanvasNodeState) => ({
      position: { ...position },
      width: size.width,
      height: size.height,
      zIndex,
      collapsed,
    });
    // Auto-fit writes height independently of a user's width change.
    const keys = ['position', 'width', 'height', 'zIndex', 'collapsed'] as const;
    const changes = Array.from(originals, ([id, original]) => {
      const before = geometry(original);
      const after = geometry(this.nodes.get(id)!);
      const fields = new Set(keys.filter((key) => !isDeepStrictEqual(before[key], after[key])));
      const parent = original.data.parentGroup;
      const frame = typeof parent === 'string' && originals.has(parent) ? parent : undefined;
      return { id, before, after, fields, frame };
    });
    return (undo: boolean) => {
      // Check before moving any children. A later drag may have resized the
      // frame explicitly, rather than fitting it to the children's new bounds.
      const resized = new Set<string>();
      for (const { id, before, after } of changes) {
        const node = this.nodes.get(id);
        if (node?.type !== 'group') continue;
        const expected = undo ? after : before;
        if (node.size.width === expected.width && node.size.height === expected.height) continue;
        const bounds = computeGroupBounds(this.getGroupSnapshot(id, true)!.children);
        if (node.size.width !== bounds?.width || node.size.height !== bounds.height) resized.add(id);
      }
      const refit = new Set<string>();
      for (const { id, before, after, fields, frame } of changes) {
        let node = this.nodes.get(id);
        if (!node) continue;
        const expected = undo ? after : before;
        const target = undo ? before : after;
        const live = geometry(node);
        for (const key of keys) {
          if (!isDeepStrictEqual(live[key], expected[key])) {
            // A drag can skip history. Permanently yield just the edited field.
            fields.delete(key);
            if (frame && (key === 'position' || key === 'width' || key === 'height')) refit.add(frame);
          } else if (fields.has(key)) {
            node =
              key === 'width' || key === 'height'
                ? { ...node, size: { ...node.size, [key]: target[key] } }
                : { ...node, [key]: target[key] };
          }
        }
        this.nodes.set(id, node);
      }
      for (const groupId of refit) this.recomputeParentGroupBounds(groupId, undefined, new Set(resized));
      this.scheduleSave();
      this.notifyChange('nodes');
    };
  }

  private translateGroupChildren(
    groupId: string,
    deltaX: number,
    deltaY: number,
    originals: Map<string, CanvasNodeState>,
    skipIds: ReadonlySet<string> = new Set(),
  ): void {
    if (deltaX === 0 && deltaY === 0) return;
    const snapshot = this.getGroupSnapshot(groupId, true);
    if (!snapshot) return;

    for (const child of snapshot.children) {
      // Even stationary children affect the bounds if dragged before undo.
      if (!originals.has(child.id)) originals.set(child.id, child);
      if (child.type === 'group' || skipIds.has(child.id)) continue;
      const after = { x: child.position.x + deltaX, y: child.position.y + deltaY };
      this.nodes.set(child.id, { ...child, position: after });
    }
  }

  /** True if any frame in the ancestor chain changed and must be saved too. */
  private recomputeParentGroupBounds(
    groupId: string | undefined,
    originals?: Map<string, CanvasNodeState>,
    visited = new Set<string>(),
  ): boolean {
    if (!groupId || visited.has(groupId)) return false;
    visited.add(groupId);
    const snapshot = this.getGroupSnapshot(groupId, true);
    if (!snapshot || snapshot.group.data.frameMode === 'manual') return false;

    const bounds = computeGroupBounds(snapshot.children);
    if (!bounds) return false;

    if (originals) {
      if (!originals.has(groupId)) originals.set(groupId, snapshot.group);
      for (const child of snapshot.children) if (!originals.has(child.id)) originals.set(child.id, child);
    }
    const { position, size } = snapshot.group;
    const changed =
      position.x !== bounds.x ||
      position.y !== bounds.y ||
      size.width !== bounds.width ||
      size.height !== bounds.height;
    if (changed) {
      this.nodes.set(groupId, {
        ...snapshot.group,
        position: { x: bounds.x, y: bounds.y },
        size: { width: bounds.width, height: bounds.height },
      });
    }
    // Only the affected ancestor chain may re-fit. Never repair unrelated
    // automatic frames as a side effect of an otherwise scoped child update.
    const parentId = snapshot.group.data.parentGroup;
    const ancestorChanged =
      typeof parentId === 'string' && this.recomputeParentGroupBounds(parentId, originals, visited);
    return changed || ancestorChanged;
  }

  private compactGroupChildren(groupId: string, layout: 'grid' | 'column' | 'flow' = 'grid') {
    const { group, children, childIds } = this.getGroupSnapshot(groupId)!;
    const { positions, bounds } =
      group.data.frameMode === 'manual'
        ? { positions: computeManualGroupLayout(children, group, layout), bounds: null }
        : computePackedGroupLayout(children);
    for (const child of children) this.nodes.set(child.id, { ...child, position: positions.get(child.id)! });
    if (bounds) this.applyResolvedGroupBounds(group, groupId, childIds, bounds);

    const moves = [];
    for (const { id, position: before } of children) {
      const after = this.nodes.get(id)!.position;
      if (before.x !== after.x || before.y !== after.y) moves.push({ id, before, after });
    }
    return moves;
  }

  private get _db() {
    return this.persistence.db;
  }
  readonly knowledge = new KnowledgeLifecycle(
    () => this._db,
    () => this.notifyChange('nodes'),
    (boardId, nodeId) => {
      const node = this.nodes.get(nodeId);
      if (boardId !== this._activeBoardId || !node) throw new OperationError('Card not found.', 404);
      return node.contentRevision ?? 0;
    },
    () => this.flushToDisk(),
  );

  /** Workspace root backing persistence and workspace-relative path resolution. */
  get workspaceRoot(): string {
    return this.persistence.workspaceRoot;
  }

  /** Set the workspace root to enable auto-persistence. */
  setWorkspaceRoot(workspaceRoot: string): void {
    this.close();
    // Detached content cannot belong to the next database, even if loading it fails.
    this.applyPersistedState(this.emptyPersistedState());
    this.persistence.open(workspaceRoot);
  }

  isBlobReference(value: unknown): value is PersistedBlobRef {
    return this.persistence.isBlobReference(value);
  }
  resolveBlobReference(value: unknown): unknown {
    return this.persistence.resolveBlobReference(value);
  }
  getWorkspaceRoot(): string {
    return this.persistence.workspaceRoot;
  }

  private emptyPersistedState(): PersistedCanvasState {
    return {
      version: 1,
      theme: this._theme,
      viewport: { x: 0, y: 0, scale: 1 },
      nodes: [],
      edges: [],
      annotations: [],
      contextPins: [],
      ax: createEmptyAxState(),
      revisionState: { revision: 0, floor: 0, tombstones: [] },
    };
  }

  /**
   * Load the board that was open last. Call once on server startup. With no
   * such board the workspace starts on Home (no board open).
   */
  loadFromDisk(options: LoadFromDiskOptions = {}): boolean {
    // Host capability lives in its own table (not snapshotted / not in PmxAxState).
    this.ax.loadHostCapabilityFromDb();
    return this.persistence.loadFromDisk(
      (boardId) => {
        const state = this.readProjectedBoard(boardId);
        if (!state) return false;
        this.initializePersistedWikiLinks(state, boardId);
        this.applyPersistedState(state);
        this._activeBoardId = boardId;
        return true;
      },
      (theme) => {
        this._theme = normalizeCanvasTheme(theme, this._theme);
      },
      options.clearExisting ? () => this.applyPersistedState(this.emptyPersistedState()) : undefined,
    );
  }

  // ── Library file (backup / restore) ─────────────────────────

  get databasePath() {
    return this.persistence.databasePath;
  }

  /** Detect both local writes and commits through other SQLite connections. */
  projectionStamp(): string | null {
    const db = this._db;
    if (!db || db.inTransaction || this.visibleBoard.save.dirty) return null;
    for (const board of this.liveBoards.values()) if (board.save.dirty) return null;
    const row = db.query('SELECT total_changes(), data_version FROM pragma_data_version').values()[0];
    // Reloading a background board can refresh its catalog count without another SQL write.
    return JSON.stringify([this.nextGeneration, row]);
  }

  readWorkspaceMeta(key: string): string | null {
    return this._db ? readMetaFromDB(this._db, key) : null;
  }

  writeWorkspaceMeta(key: string, value: string | null): void {
    if (this._db) writeMetaToDB(this._db, key, value);
  }

  backupDatabaseTo(path: string) {
    this.persistence.backupDatabaseTo(path, () => this.flushToDisk());
  }

  replaceDatabase(file: string) {
    this.persistence.replaceDatabase(file, this);
    this.notifyChange('nodes');
    this.notifyChange('pins');
    this.notifyChange('ax');
  }

  // ── Boards ──────────────────────────────────────────────────

  private get _activeBoardId(): string | null {
    return this.boardState.id;
  }
  private set _activeBoardId(id: string | null) {
    this.boardState.id = id;
    if (id) this.liveBoards.set(id, this.boardState);
  }

  /** Invalidates asynchronous work whenever the loaded board state is replaced. */
  get boardGeneration(): number {
    return this.boardExecution.getStore() ? this._boardGeneration : this.navigationGeneration;
  }

  get boardLifetimeGeneration(): number {
    return this._boardGeneration;
  }

  /** The execution board, or the open board outside a scoped operation. */
  get activeBoardId(): string | null {
    return this._activeBoardId;
  }

  getActiveBoard(): CanvasBoard | null {
    if (!this._db || !this._activeBoardId) return null;
    const board = getBoardFromDB(this._db, this._activeBoardId);
    return board ? { ...board, nodeCount: this.nodes.size } : null;
  }
  getHomeBoardContext() {
    return this.catalog.getHomeBoardContext();
  }
  createStoredNode(...args: Parameters<BoardCatalog['createStoredNode']>) {
    return this.catalog.createStoredNode(...args);
  }
  createStoredGroup(...args: Parameters<BoardCatalog['createStoredGroup']>) {
    return this.catalog.createStoredGroup(...args);
  }
  createStoredEdge(...args: Parameters<BoardCatalog['createStoredEdge']>) {
    return this.catalog.createStoredEdge(...args);
  }

  /** Stored creations share one durable receipt/commit boundary, never a temporary board switch. */
  private createStoredCreation<T extends CanvasNodeState | CanvasEdge>(
    boardId: string,
    requestId: string | undefined,
    fingerprint: string,
    build: (state: PersistedCanvasState, invalidate: (boardId: string, nodeId: string) => void) => T,
  ): T {
    const db = this._db;
    if (!db) throw new OperationError('Destination/retry creation requires persistent workspace storage.');
    const active = boardId === this._activeBoardId;
    let committed: PersistedCanvasState | undefined;
    let before: PersistedCanvasState | undefined;
    const activeLinkRevisions = new Map<string, number>();
    let activeRevision = this._contentRevision;
    let activeStorageVersion = this._storageVersion;
    const writer = this.writer.getStore();
    const create = () => {
      const previous =
        !writer && requestId
          ? db
              .query<{ board_id: string; fingerprint: string; node: string }, [string]>(
                'SELECT board_id, fingerprint, node FROM node_creation_requests WHERE request_id = ?',
              )
              .get(requestId)
          : null;
      if (previous) {
        if (previous.board_id !== boardId || previous.fingerprint !== fingerprint)
          throw new OperationError('requestId was already used with different creation input or destination.', 409);
        // Return the original receipt even if the node has since been edited or removed.
        return JSON.parse(previous.node) as T;
      }
      // Include pending edits in catalog resolution and durable relation clocks,
      // without publishing or changing the active board before commit.
      this.stageLiveBoards(db);
      const state = loadStateFromDB(db, boardId);
      if (!state) throw new OperationError(`Board "${boardId}" not found.`, 404);
      const policies = [this.getPolicy(), state.ax?.policy];
      if (policies.some((policy) => policy && (policy.scope || Object.keys(policy.agentScopes ?? {}).length)))
        throw new OperationError('Destination/retry creation is refused while either board has a scope fence.', 403);
      state.revisionState = {
        ...state.revisionState,
        revision: state.revisionState?.revision ?? 0,
        floor: state.revisionState?.floor ?? 0,
        tombstones: state.revisionState?.tombstones ?? [],
      };
      before = structuredClone(state);
      const invalidations: Array<[string, string]> = [];
      let next = build(state, (targetBoardId, nodeId) => invalidations.push([targetBoardId, nodeId]));
      // Theme is workspace-global; never let an inactive projection overwrite it.
      state.theme = this._theme;
      saveStateToDB(db, boardId, state);
      const invalidate = (targetBoardId: string, targetNodeId: string) => {
        const revision = invalidateLinksInDB(db, targetBoardId, targetNodeId);
        if (targetBoardId === this._activeBoardId && revision !== undefined) {
          activeLinkRevisions.set(targetNodeId, revision);
          activeRevision = Math.max(activeRevision, revision);
        }
      };
      for (const [targetBoardId, nodeId] of invalidations) invalidate(targetBoardId, nodeId);
      if ('data' in next) invalidateIncomingLinksInDB(db, boardId, next.id, invalidate);
      committed = loadStateFromDB(db, boardId)!;
      next = ([...committed.nodes, ...committed.edges].find((candidate) => candidate.id === next.id) ?? next) as T;
      if (active) activeRevision = committed.revisionState!.revision;
      if (this._activeBoardId) activeStorageVersion = boardStorageVersion(db, this._activeBoardId);
      if (!writer && requestId)
        db.run('INSERT INTO node_creation_requests VALUES (?, ?, ?, ?)', [
          requestId,
          boardId,
          fingerprint,
          JSON.stringify(next),
        ]);
      return next;
    };
    const result = writer
      ? commitBoardChange(
          db,
          boardId,
          writer.subject,
          writer.agent,
          requestId ?? randomUUID(),
          'board.create-item',
          fingerprint,
          create,
          writer.historyFloor,
        )
      : db.transaction(create).immediate();
    if (committed) {
      this._storageVersion = activeStorageVersion;
      if (active) {
        const changed = committed.nodes.filter(
          (node) => JSON.stringify(before!.nodes.find((old) => old.id === node.id)) !== JSON.stringify(node),
        );
        for (const node of changed) this.nodes.set(node.id, structuredClone(node));
        if ('data' in result && result.type !== 'group') this.recordNodeCreation(result);
        else {
          for (const edge of committed.edges) this.edges.set(edge.id, structuredClone(edge));
          const edge = 'data' in result ? undefined : (result as CanvasEdge);
          const restore = (nodes: CanvasNodeState[]) =>
            this.suppressed(() => {
              this.removeNode(result.id);
              for (const node of nodes) {
                const existing = this.nodes.get(node.id);
                if (existing) this.setSemanticNode({ ...structuredClone(node), linksRevision: existing.linksRevision });
                else
                  this.nodes.set(node.id, {
                    ...structuredClone(node),
                    contentRevision: this.nextContentRevision(),
                    lastEditedBy: currentActor(),
                    contentChangedAt: new Date().toISOString(),
                  });
              }
              this.scheduleSave();
              this.notifyChange('nodes');
            });
          this.recordMutation({
            operationType: 'data' in result ? 'groupNodes' : 'addEdge',
            description: `Created ${result.type} on stored board`,
            forward: edge ? this.suppressed(() => this.addEdge(structuredClone(edge))) : restore(changed),
            inverse:
              'data' in result
                ? restore(before!.nodes.filter((node) => changed.some((item) => item.id === node.id)))
                : this.suppressed(() => this.removeEdge(result.id)),
          });
        }
      }
      for (const [id, revision] of activeLinkRevisions) {
        const existing = this.nodes.get(id);
        if (existing) this.nodes.set(id, { ...existing, linksRevision: revision });
      }
      this._contentRevision = activeRevision;
      if (active || activeLinkRevisions.size) this.notifyChange('nodes');
      this.reconcileStoredBoards();
    }
    return result;
  }

  /** Called inside a transaction: publish no storage clocks until it commits. */
  private stageLiveBoards(db: import('bun:sqlite').Database): void {
    for (const board of this.liveBoards.values()) {
      if (board !== this.boardState && !board.save.dirty) continue;
      this.boardExecution.run(board, () => saveStateToDB(db, board.id!, this.persistedState()));
    }
  }

  /** A stored multi-board write retains each live owner's runtime and camera. */
  private reconcileStoredBoards(ids: Iterable<string> = this.liveBoards.keys(), restartExpiredGates = true): void {
    if (!this._db) return;
    for (const id of ids) {
      const board = this.liveBoards.get(id);
      if (!board) continue;
      if (board.storageVersion === boardStorageVersion(this._db, board.id!)) continue;
      const state = loadStateFromDB(this._db, board.id!)!;
      this.boardExecution.run(board, () => {
        board.save.cancel();
        board.save.error = null;
        this.applyPersistedState(state, false, restartExpiredGates);
        this.notifyChange('nodes');
        this.notifyChange('pins');
        this.notifyChange('ax');
      });
    }
  }

  /** Read a board without activating it. This projection is not a write payload. */
  readBoard(
    id: string,
    includeBlobs: boolean | 'summary' = true,
  ): { board: CanvasBoard; state: PersistedCanvasState; layout: CanvasLayout } | null {
    if (!this._db) return null;
    const live = this.liveBoards.get(id);
    if (id !== this._activeBoardId && live && live.save.dirty)
      return this.boardExecution.run(live, () => this.readBoard(id, includeBlobs));
    const board = this.listBoards().find((entry) => entry.id === id);
    if (!board) return null;
    if (id === this._activeBoardId) {
      // Summaries need live task titles even on dirty background boards. Persistence has cached titles.
      const layout = includeBlobs === false ? this.getLayoutForPersistence() : this.getLayout(includeBlobs === true);
      if (includeBlobs === false)
        layout.nodes = layout.nodes.map((node) => ({
          ...node,
          pinned: node.pinned || this._contextPinnedNodeIds.has(node.id),
        }));
      return {
        board,
        layout,
        state: {
          storageVersion: this._storageVersion,
          version: 1,
          theme: this._theme,
          tour: layout.tour,
          ax: this.getAxState(),
          viewport: layout.viewport,
          nodes: layout.nodes,
          edges: layout.edges,
          annotations: layout.annotations,
          contextPins: Array.from(this._contextPinnedNodeIds),
          contextPinMeta: this.pinMetaRecord(),
          revisionState: this.revisionState(),
        },
      };
    }
    const state = this.readProjectedBoard(id);
    if (!state) return null;
    this.initializePersistedWikiLinks(state, id);
    const pins = new Set(state.contextPins);
    state.nodes = state.nodes.map((node) => ({
      ...(node.type === 'status' && typeof node.data.workItemId === 'string'
        ? this.normalizeNode(node, state.ax?.workItems ?? [], { boardId: id })
        : includeBlobs === true
          ? this.persistence.resolveNodeDataBlobs(node)
          : node),
      pinned: node.pinned || pins.has(node.id),
    }));
    return {
      board,
      state,
      layout: {
        tour: state.tour,
        theme: state.theme ?? this._theme,
        viewport: state.viewport,
        nodes: state.nodes,
        edges: state.edges,
        annotations: state.annotations ?? [],
      },
    };
  }
  listBoards() {
    return this.catalog.listBoards();
  }
  storeAttachment(...args: Parameters<BoardCatalog['storeAttachment']>) {
    return this.catalog.storeAttachment(...args);
  }
  getAttachment(id: string) {
    return this.catalog.getAttachment(id);
  }
  readAttachmentBytes(id: string) {
    return this.catalog.readAttachmentBytes(id);
  }
  createDocumentImport(attachmentId: string, position: { x: number; y: number }) {
    return this.catalog.createDocumentImport(attachmentId, position);
  }
  getDocumentImport(id: string) {
    return this.catalog.getDocumentImport(id);
  }
  listDocumentImports(boardId?: string) {
    return this.catalog.listDocumentImports(boardId);
  }
  updateDocumentImport(...args: Parameters<BoardCatalog['updateDocumentImport']>) {
    return this.catalog.updateDocumentImport(...args);
  }
  requestDocumentImport(id: string): DocumentImport | null {
    const writer = this.writer.getStore();
    if (writer?.agent) throw new OperationError('Only a human can request an import.', 403);
    return this._db ? updateImport(this._db, id, 'requested', { requestedBy: writer?.subject }) : null;
  }
  hasAttachmentCard(id: string) {
    for (const node of this.nodes.values()) if (node.data.attachmentId === id) return true;
    return false;
  }
  sponsoredImportRequests() {
    const writer = this.writer.getStore();
    if (!this._db || !writer?.agent || !this.activeBoardId) return [];
    return this._db
      .query<{ id: string; boardId: string; attachmentId: string }, [string, string]>(
        `SELECT id, board_id AS boardId, attachment_id AS attachmentId FROM document_imports
         WHERE board_id = ? AND requested_by = ? AND status = 'requested' ORDER BY created_at DESC`,
      )
      .all(this.activeBoardId, writer.subject)
      .filter((job) => this.hasAttachmentCard(job.attachmentId));
  }
  commitDocumentImport(id: string, nodeIds: string[]): DocumentImport | null {
    if (!this._db) return null;
    this.boardState.save.cancel();
    let storageVersion = this._storageVersion;
    const result = this._db
      .transaction(() => {
        if (this._activeBoardId) storageVersion = saveStateToDB(this._db!, this._activeBoardId, this.persistedState());
        return updateImport(this._db!, id, 'committed', { committedNodeIds: nodeIds });
      })
      .immediate();
    this._storageVersion = storageVersion;
    return result;
  }
  getContextBriefCursor(boardId: string, consumer: string) {
    return this.catalog.getContextBriefCursor(boardId, consumer);
  }
  advanceContextBriefCursor(boardId: string, consumer: string, revision: number) {
    this.catalog.advanceContextBriefCursor(boardId, consumer, revision);
  }
  createBoard(name: string, folder: string | null = null) {
    return this.catalog.createBoard(name, folder);
  }

  createJournaledBoard(
    subject: string,
    requestId: string,
    name: string,
    folder: string | null,
    onCreated: () => void,
    agent: string | null = null,
  ): CanvasBoard {
    if (!this._db) throw new OperationError('Boards need a workspace database.', 409);
    const db = this._db,
      id = `board-${requestId}`;
    let created = false;
    const result = commitBoardChange(
      db,
      id,
      subject,
      agent,
      requestId,
      'board.create',
      JSON.stringify([name, folder]),
      () => {
        created = true;
        // The request key identifies a receipt, not a board. A retry must never
        // recreate a deleted board ID with its former access grants.
        return createBoardInDB(db, name, folder);
      },
    );
    if (!created && !this.listBoards().some((board) => board.id === result.id))
      throw new OperationError('This request created a board that has since been deleted.', 409);
    if (created) onCreated();
    return result;
  }

  /** The host supplies runtime ownership, not another copy of board state. */
  setMoveRuntimeBlockers(read: () => ReadonlyMap<string, string>): void {
    this.moveRuntimeBlockers = read;
  }

  moveSelectionToNewBoard(input: BoardMoveInput) {
    return this.catalog.moveSelectionToNewBoard(
      input,
      { id: this.activeBoardId, storageVersion: this._storageVersion, theme: this.theme },
      (id) => {
        const board = this.liveBoards.get(id);
        return board && (id === input.sourceBoardId || board.save.dirty)
          ? this.boardExecution.run(board, () => this.persistedState(false))
          : undefined;
      },
      this.moveRuntimeBlockers,
      (committed, affected) => this.applyBoardMove(committed, affected),
    );
  }
  private applyBoardMove(committed: PersistedCanvasState, affected: string[]) {
    // This is not a board activation: retain the camera, runtime partition and
    // mounted viewers. Only the committed nodes, relations and pins changed.
    const retained = new Set(committed.nodes.map((node) => node.id));
    const removed = [...this.nodes.keys()].filter((id) => !retained.has(id));
    this.nodes.clear();
    for (const node of committed.nodes) this.nodes.set(node.id, this.persistence.resolveNodeDataBlobs(node));
    this.edges.clear();
    for (const edge of committed.edges) this.edges.set(edge.id, edge);
    this._contextPinnedNodeIds = new Set(committed.contextPins);
    this._contextPinMeta = new Map(Object.entries(committed.contextPinMeta ?? {}));
    this._storageVersion = committed.storageVersion!;
    this._contentRevision = committed.revisionState!.revision;
    this._revisionFloor = committed.revisionState!.floor;
    this._deletionTombstones = [];
    for (const id of removed) this.ax.revalidateAfterNodeRemoval(id);
    this.boardState.moveBoundary = committed.moveBoundary ?? null;
    mutationHistory.reset();
    this.boardState.save.error = null;
    this.notifyChange('nodes');
    this.notifyChange('pins');
    this.notifyChange('ax');
    this.reconcileStoredBoards(affected);
  }
  updateBoard(...args: Parameters<BoardCatalog['updateBoard']>) {
    return this.catalog.updateBoard(...args);
  }
  setBoardReadme(id: string, nodeId: string | null) {
    return this.catalog.setBoardReadme(id, nodeId);
  }
  pinBoard(id: string, reason?: string) {
    return this.catalog.pinBoard(id, reason);
  }
  unpinBoard(id: string) {
    return this.catalog.unpinBoard(id);
  }
  createBoardFromBoard(...args: Parameters<BoardCatalog['createBoardFromBoard']>) {
    return this.catalog.createBoardFromBoard(...args);
  }

  /** Deletes a board and its snapshots; deleting the open board returns to Home first. */
  deleteBoard(id: string): boolean {
    if (!this._db) return false;
    if (id === this.visibleBoard.id && !this.withVisibleBoard(() => this.switchBoard(null))) return false;
    // Reverse relations must include outgoing links still debounced on the open board.
    this.flushToDisk();
    const removed = deleteBoardFromDB(this._db, id, (boardId, nodeId) =>
      this.invalidateRelationTarget(boardId, nodeId),
    );
    if (removed) {
      const board = this.liveBoards.get(id);
      if (board) {
        board.disposed = true;
        this.disposeBoardRuntime(board);
      }
      this.liveBoards.delete(id);
    }
    return removed;
  }

  /**
   * Save pending boards, then select the visible owner. Existing partitions
   * remain live; canvas-operations starts the selected board's runtime/SSE.
   */
  switchBoard(id: string | null): boolean {
    if (!this._db) return false;
    if (this.boardExecution.getStore())
      throw new OperationError('Board-scoped operations cannot change navigation.', 409);
    if (id && !getBoardFromDB(this._db, id)) return false;
    this.flushToDisk();
    this.visibleBoard = id ? this.loadBoardState(id) : this.createBoardState();
    this.navigationGeneration = ++this.nextGeneration;
    setActiveBoardIdInDB(this._db, id);
    this.notifyChange('nodes');
    this.notifyChange('pins');
    this.notifyChange('ax');
    return true;
  }

  /**
   * Content written while no board is open (Home) lands on a new board, which
   * opens: nothing the human was looking at is displaced.
   */
  private ensureActiveBoard(): string | null {
    if (!this._db) return null;
    if (this._activeBoardId) return this._activeBoardId;
    const board = createBoardInDB(this._db, defaultBoardName());
    this._activeBoardId = board.id;
    setActiveBoardIdInDB(this._db, board.id);
    return board.id;
  }

  private hasBoardContent(): boolean {
    const ax = this.getAxState();
    return (
      this._tour !== undefined ||
      this.nodes.size > 0 ||
      this.edges.size > 0 ||
      this.annotations.size > 0 ||
      ax.workItems.length > 0 ||
      ax.approvalGates.length > 0 ||
      ax.reviewAnnotations.length > 0
    );
  }

  /** Debounced save — coalesces rapid mutations into a single write. */
  private scheduleSave(editedNodeId?: string): void {
    if (this.pendingCommit) return;
    this.localSaves.getStore()?.touched?.add(this.boardState);
    if (this._db)
      this.boardState.save.schedule(
        this.bindBoard((isolatedNodeId?: string) => this.saveToDisk(isolatedNodeId)),
        editedNodeId,
      );
  }

  private saveToDisk(isolatedNodeId?: string) {
    const edited = isolatedNodeId ? this.nodes.get(isolatedNodeId) : undefined;
    return this.persistence.save(
      this.boardState,
      this._theme,
      () => (this._activeBoardId || this.hasBoardContent() ? this.ensureActiveBoard() : null),
      () => this.persistedState(),
      edited && { node: edited, revision: this.revisionState() },
    );
  }

  /** A batch and its nested calls share one save set, independent of concurrent requests. */
  withLocalSaves<T>(edit: () => Promise<T>): Promise<T>;
  withLocalSaves<T>(edit: () => T): T;
  withLocalSaves<T>(edit: () => T | Promise<T>): T | Promise<T> {
    if (this.boardWriter || this.localSaves.getStore()?.touched) return edit();
    const touched = new Set<LiveBoardState>();
    const scope: { touched?: Set<LiveBoardState> } = { touched };
    // A delayed callback may outlive its operation. It must start its own save.
    const close = () => {
      scope.touched = undefined;
    };
    const finish = (result: T) => {
      if (touched.size) this.commitLocalSaves(touched);
      return result;
    };
    let result: T | Promise<T> | undefined;
    try {
      result = this.localSaves.run(scope, edit);
      return result instanceof Promise ? result.then(finish).finally(close) : finish(result);
    } finally {
      if (!(result instanceof Promise)) close();
    }
  }

  private commitLocalSaves(touched: Set<LiveBoardState>): void {
    const db = this._db;
    if (!db) {
      if (!this.persistenceHealth.ok)
        throw new OperationError('Canvas database unavailable. Changes are not saved.', 503);
      return;
    }
    const dirty = [...touched].filter((board) => !board.disposed && board.save.dirty);
    if (!dirty.length) return;
    // Keep the source and resident backlink clocks together. Publish storage
    // versions only after the transaction commits, without checkpointing the WAL.
    const versions = new Map<LiveBoardState, number>();
    try {
      for (const board of dirty) {
        if (!board.id)
          this.boardExecution.run(board, () => {
            if (this.hasBoardContent()) this.ensureActiveBoard();
          });
      }
      db.transaction(() => {
        for (const board of dirty)
          this.boardExecution.run(board, () => {
            if (!board.id) return saveThemeToDB(db, this._theme);
            const edited = board.save.isolatedNodeId && board.nodes.get(board.save.isolatedNodeId);
            const version = edited
              ? saveNodeEditToDB(
                  db,
                  board.id,
                  board.storageVersion,
                  this.persistence.externalizeNodeDataBlobs(edited),
                  this.revisionState(),
                )
              : saveStateToDB(db, board.id, this.persistedState());
            versions.set(board, version);
          });
      }).immediate();
    } catch (error) {
      const failure = { message: error instanceof Error ? error.message : String(error), at: new Date().toISOString() };
      for (const board of dirty) {
        board.save.cancel();
        board.save.error = failure;
      }
      if (error instanceof OperationError) throw error;
      throw new OperationError(
        'Changes are in memory only. Restore database access before continuing. Do not repeat the action.',
        503,
      );
    }
    for (const board of dirty) {
      board.save.cancel();
      board.save.error = null;
      board.save.reconciled = versions.has(board);
      board.storageVersion = versions.get(board) ?? board.storageVersion;
    }
  }

  flushToDisk(): void {
    // The enclosing synchronous transaction staged dirty boards before opening its draft.
    if (!this._db || this.pendingCommit) return;
    this.persistence.flushToDisk(this.boardState, new Set([this.visibleBoard, ...this.liveBoards.values()]), (board) =>
      this.boardExecution.run(board, () => this.saveToDisk()),
    );
  }

  private persistedState(externalize = true) {
    return this.persistence.persistedState(
      this.boardState,
      this._theme,
      this.pinMetaRecord(),
      this.revisionState(),
      externalize,
    );
  }

  get persistenceHealth() {
    return this.persistence.health([this.visibleBoard, ...this.liveBoards.values()]);
  }

  /** Close the SQLite database cleanly. Call on server shutdown. */
  close(): void {
    // A failed debounce has no timer left, but its edits still need saving.
    // Leave the database and memory intact if the retry fails.
    if ([this.visibleBoard, ...this.liveBoards.values()].some((board) => board.save.dirty)) this.flushToDisk();
    this.persistence.close();
    for (const board of new Set([this.visibleBoard, ...this.liveBoards.values()])) {
      board.disposed = true;
      this.disposeBoardRuntime(board);
    }
    this.liveBoards.clear();
    this.hostState.capability = null;
    this.visibleBoard = this.createBoardState();
    this.navigationGeneration = ++this.nextGeneration;
  }

  // ── Snapshots ───────────────────────────────────────────────

  private get snapshotsDir(): string | null {
    if (!this.persistence.workspaceRoot) return null;
    return join(this.persistence.workspaceRoot, PMX_CANVAS_DIR, SNAPSHOTS_SUBDIR);
  }

  private applyPersistedState(state: PersistedCanvasState, replaced = true, restartExpiredGates = true) {
    // Replacements can be replayed from a snapshot. In-place refreshes own fresh SQLite rows.
    const nodes = (Array.isArray(state.nodes) ? state.nodes : [])
      .filter((node) => node?.id)
      .map((node) => this.normalizeNode(replaced ? structuredClone(node) : node, undefined, { projectWork: false }));
    if (replaced) {
      this._boardGeneration = ++this.nextGeneration;
      if (this.boardState === this.visibleBoard) this.navigationGeneration = ++this.nextGeneration;
    }

    this._theme = normalizeCanvasTheme(state.theme, this._theme);
    applyPersistedState(this.boardState, state, nodes, restartExpiredGates);
    // A move by this process or another writer can retarget links on a
    // resident board. Its old inverses still point at the previous location.
    if (state.moveBoundary !== undefined && state.moveBoundary !== this.boardState.moveBoundary) {
      this.boardState.moveBoundary = state.moveBoundary;
      mutationHistory.reset();
    }
  }

  private readResolvedSnapshot(idOrName: string): {
    snapshot: CanvasSnapshot;
    state: PersistedCanvasState;
  } | null {
    if (!this._activeBoardId) return null;

    // Try SQLite first
    if (this._db) {
      const result = loadSnapshotFromDB(this._db, idOrName, this._activeBoardId);
      if (result) return result;
      const ownedByAnotherBoard = this._db
        .query<{ found: number }, [string, string]>('SELECT 1 AS found FROM snapshots WHERE id = ? OR name = ? LIMIT 1')
        .get(idOrName, idOrName);
      if (ownedByAnotherBoard) return null;
    }

    // Fallback to filesystem (legacy on-disk snapshots are still readable in place)
    const dir = this.snapshotsDir;
    if (!dir || !existsSync(dir)) return null;

    const directPath = join(dir, `${idOrName}.json`);
    if (existsSync(directPath)) {
      try {
        const raw = readFileSync(directPath, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedCanvasState & { snapshot?: CanvasSnapshot };
        if (parsed.snapshot) {
          return { snapshot: parsed.snapshot, state: parsed };
        }
      } catch (error) {
        logCanvasStateWarning('read snapshot by id failed', error, { idOrName, directPath });
      }
    }

    try {
      const matches: Array<{ snapshot: CanvasSnapshot; path: string }> = [];
      const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        try {
          const snapshotPath = join(dir, file);
          const raw = readFileSync(snapshotPath, 'utf-8');
          const parsed = JSON.parse(raw) as PersistedCanvasState & { snapshot?: CanvasSnapshot };
          if (!parsed.snapshot) continue;
          if (parsed.snapshot.name === idOrName || parsed.snapshot.id === idOrName) {
            matches.push({ snapshot: parsed.snapshot, path: snapshotPath });
          }
        } catch (error) {
          logCanvasStateWarning('skip unreadable snapshot while searching by name', error, {
            idOrName,
            file,
          });
        }
      }
      matches.sort((a, b) => b.snapshot.createdAt.localeCompare(a.snapshot.createdAt));
      const match = matches[0];
      if (!match) return null;
      try {
        const raw = readFileSync(match.path, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedCanvasState & { snapshot?: CanvasSnapshot };
        if (parsed.snapshot) return { snapshot: parsed.snapshot, state: parsed };
      } catch (error) {
        logCanvasStateWarning('read matched snapshot by name failed', error, { idOrName, path: match.path });
      }
      return null;
    } catch (error) {
      logCanvasStateWarning('search snapshots by name failed', error, { idOrName, dir });
      return null;
    }
  }

  getSnapshotDataForPersistence(idOrName: string): { snapshot: CanvasSnapshot; state: PersistedCanvasState } | null {
    const resolved = this.readResolvedSnapshot(idOrName);
    if (!resolved) return null;
    return {
      snapshot: resolved.snapshot,
      state: structuredClone(resolved.state),
    };
  }

  matchesSnapshot(id: string): boolean {
    if (!this._db || !this._activeBoardId) return false;
    const state = this.readResolvedSnapshot(id)?.state;
    return (
      !!state &&
      (state.moveBoundary ?? null) === boardMoveBoundary(this._db, this._activeBoardId) &&
      snapshotContent(state) === snapshotContent(this.persistedState())
    );
  }

  /** Save current canvas state as a named snapshot. */
  saveSnapshot(name: string): CanvasSnapshot | null {
    if (!this._db) return null;

    const id = `snap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const snapshot: CanvasSnapshot = {
      id,
      name,
      createdAt: new Date().toISOString(),
      nodeCount: this.nodes.size,
      edgeCount: this.edges.size,
    };

    try {
      const payload = this.persistedState();
      const boardId = this.ensureActiveBoard();
      if (!boardId) return null;
      saveSnapshotToDB(this._db, boardId, snapshot, payload);
      snapshot.nodeCount = payload.nodes.length;
      snapshot.edgeCount = payload.edges.length;
      return snapshot;
    } catch (error) {
      logCanvasStateWarning('save snapshot failed', error, { id, name });
      return null;
    }
  }

  /** List saved snapshots, newest first. */
  listSnapshots(options: CanvasSnapshotListOptions = {}): CanvasSnapshot[] {
    if (this._db) {
      try {
        return this._activeBoardId ? listSnapshotsFromDB(this._db, this._activeBoardId, options) : [];
      } catch (error) {
        logCanvasStateWarning('list snapshots from db failed', error, {});
      }
    }

    // Fallback to filesystem
    const dir = this.snapshotsDir;
    if (!dir || !existsSync(dir)) return [];

    try {
      const files = readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort();
      const snapshots: CanvasSnapshot[] = [];
      for (const file of files) {
        try {
          const raw = readFileSync(join(dir, file), 'utf-8');
          const parsed = JSON.parse(raw) as { snapshot?: CanvasSnapshot };
          if (parsed.snapshot) snapshots.push(parsed.snapshot);
        } catch (error) {
          logCanvasStateWarning('skip corrupt snapshot file', error, { file });
        }
      }
      const query = options.query?.trim().toLowerCase();
      const before = normalizeSnapshotTimestamp(options.before);
      const after = normalizeSnapshotTimestamp(options.after);
      const filtered = snapshots.filter((snapshot) => {
        if (query && !snapshot.id.toLowerCase().includes(query) && !snapshot.name.toLowerCase().includes(query)) {
          return false;
        }
        if (before && snapshot.createdAt > before) return false;
        if (after && snapshot.createdAt < after) return false;
        return true;
      });
      const sorted = filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const limit = options.all ? undefined : (normalizePositiveInteger(options.limit) ?? 20);
      return limit === undefined ? sorted : sorted.slice(0, limit);
    } catch (error) {
      logCanvasStateWarning('list snapshots failed', error, { dir });
      return [];
    }
  }

  gcSnapshots(options: CanvasSnapshotGcOptions = {}): CanvasSnapshotGcResult {
    const keep = normalizePositiveInteger(options.keep) ?? 20;
    const dryRun = options.dryRun ?? false;
    const snapshots = this.listSnapshots({ all: true });
    const deleted = snapshots.slice(keep);

    if (!dryRun) {
      for (const snapshot of deleted) {
        this.deleteSnapshot(snapshot.id);
      }
    }

    return {
      ok: true,
      kept: Math.min(keep, snapshots.length),
      deleted,
      dryRun,
    };
  }

  /** Restore canvas state from a snapshot. */
  restoreSnapshot(idOrName: string): boolean {
    const resolved = this.readResolvedSnapshot(idOrName);
    if (!resolved || resolved.state.version !== 1) return false;
    this.assertSnapshotRestorable(idOrName);

    const previousState: PersistedCanvasState = this.persistence.externalizePersistedStateBlobs({
      version: 1,
      tour: this._tour,
      theme: this._theme,
      viewport: structuredClone(this._viewport),
      nodes: Array.from(this.nodes.values(), (node) => structuredClone(node)),
      edges: Array.from(this.edges.values(), (edge) => structuredClone(edge)),
      annotations: Array.from(this.annotations.values(), (annotation) => structuredClone(annotation)),
      contextPins: Array.from(this._contextPinnedNodeIds),
      contextPinMeta: this.pinMetaRecord(),
      ax: this.getAxState(),
      revisionState: this.revisionState(),
    });
    const nextState: PersistedCanvasState = {
      version: 1,
      tour: resolved.state.tour,
      theme: normalizeCanvasTheme(resolved.state.theme, this._theme),
      viewport: structuredClone(resolved.state.viewport),
      nodes: Array.isArray(resolved.state.nodes)
        ? resolved.state.nodes.map((node) => {
            const cloned = structuredClone(node);
            const current = this.nodes.get(cloned.id);
            return cloned.type === 'markdown' && cloned.data.wikiLinks === undefined
              ? this.bindWikiLinks(this.persistence.resolveNodeDataBlobs(cloned), current)
              : cloned;
          })
        : [],
      edges: Array.isArray(resolved.state.edges) ? resolved.state.edges.map((edge) => structuredClone(edge)) : [],
      annotations: Array.isArray(resolved.state.annotations)
        ? resolved.state.annotations.map((annotation) => structuredClone(annotation))
        : [],
      contextPins: Array.isArray(resolved.state.contextPins) ? [...resolved.state.contextPins] : [],
      contextPinMeta: resolved.state.contextPinMeta ? structuredClone(resolved.state.contextPinMeta) : undefined,
      ax: resolved.state.ax ? structuredClone(resolved.state.ax) : createEmptyAxState(),
      revisionState: resolved.state.revisionState ? structuredClone(resolved.state.revisionState) : undefined,
    };

    try {
      const revisionBeforeRestore = this._contentRevision;
      this.applyPersistedState({
        ...nextState,
        storageVersion: this._storageVersion,
        revisionState: this.revisionState(),
      });
      this.restampRestoredContent(previousState.nodes, previousState.edges, revisionBeforeRestore);
      this.scheduleSave();
      this.notifyChange('nodes');
      this.notifyChange('pins');
      this.notifyChange('ax');
      this.recordMutation({
        operationType: 'restoreSnapshot',
        description: `Restored snapshot "${resolved.snapshot.name}"`,
        forward: this.suppressed(() => {
          const before = Array.from(this.nodes.values(), (node) => structuredClone(node));
          const edgesBefore = this.getEdges();
          const revisionBeforeReplay = this._contentRevision;
          this.applyPersistedState({
            ...nextState,
            storageVersion: this._storageVersion,
            revisionState: this.revisionState(),
          });
          this.restampRestoredContent(before, edgesBefore, revisionBeforeReplay);
          this.scheduleSave();
          this.notifyChange('nodes');
          this.notifyChange('pins');
          this.notifyChange('ax');
        }),
        inverse: this.suppressed(() => {
          const before = Array.from(this.nodes.values(), (node) => structuredClone(node));
          const edgesBefore = this.getEdges();
          const revisionBeforeReplay = this._contentRevision;
          this.applyPersistedState({
            ...previousState,
            storageVersion: this._storageVersion,
            revisionState: this.revisionState(),
          });
          this.restampRestoredContent(before, edgesBefore, revisionBeforeReplay);
          this.scheduleSave();
          this.notifyChange('nodes');
          this.notifyChange('pins');
          this.notifyChange('ax');
        }),
      });
      return true;
    } catch (error) {
      logCanvasStateWarning('restore snapshot failed', error, {
        idOrName,
        snapshotId: resolved.snapshot.id,
        snapshotName: resolved.snapshot.name,
      });
      return false;
    }
  }

  /** Old snapshots stay readable, but neither whole-board nor one-card restore crosses a move. */
  assertSnapshotRestorable(idOrName: string): void {
    if (!this._db || !this._activeBoardId) return;
    const resolved = this.readResolvedSnapshot(idOrName);
    if (!resolved) throw new OperationError('Snapshot not found.', 404);
    assertBoardStorageVersion(this._db, this._activeBoardId, this._storageVersion);
    if ((resolved.state.moveBoundary ?? null) !== boardMoveBoundary(this._db, this._activeBoardId))
      throw new OperationError(
        'This snapshot predates a move. Inspect it and reapply desired content to the current card, or restore a whole-library backup.',
        409,
      );
  }

  /** Read a snapshot's data without restoring it (for diff). Resolves by ID or name. */
  getSnapshotData(idOrName: string): {
    name: string;
    nodes: CanvasNodeState[];
    edges: CanvasEdge[];
    annotations: CanvasAnnotation[];
    tour?: Tour;
  } | null {
    const resolved = this.readResolvedSnapshot(idOrName);
    if (!resolved) return null;
    const state = {
      ...resolved.state,
      nodes: Array.isArray(resolved.state.nodes)
        ? resolved.state.nodes.map((node) => this.persistence.resolveNodeDataBlobs(node))
        : [],
    };
    return {
      name: resolved.snapshot.name,
      ...(state.tour ? { tour: structuredClone(state.tour) } : {}),
      nodes: Array.isArray(state.nodes) ? state.nodes.map((node) => structuredClone(node)) : [],
      edges: Array.isArray(state.edges) ? state.edges.map((edge) => structuredClone(edge)) : [],
      annotations: Array.isArray(state.annotations)
        ? state.annotations.map((annotation) => structuredClone(annotation))
        : [],
    };
  }

  /** Delete a snapshot. */
  renameSnapshot(id: string, name: string): boolean {
    if (!this._db || !this._activeBoardId) return false;
    try {
      return renameSnapshotInDB(this._db, this._activeBoardId, id, name);
    } catch (error) {
      logCanvasStateWarning('rename snapshot failed', error, { id, name });
      return false;
    }
  }

  deleteSnapshot(id: string): boolean {
    if (!this._activeBoardId) return false;
    // Try SQLite first
    if (this._db) {
      try {
        const snapshot = this._db
          .query<{ board_id: string }, [string]>('SELECT board_id FROM snapshots WHERE id = ?')
          .get(id);
        if (snapshot) {
          if (snapshot.board_id !== this._activeBoardId) return false;
          return deleteSnapshotFromDB(this._db, id);
        }
      } catch (error) {
        logCanvasStateWarning('delete snapshot from db failed', error, { id });
        return false;
      }
    }

    // Fallback to filesystem
    const dir = this.snapshotsDir;
    if (!dir) return false;
    const filePath = join(dir, `${id}.json`);
    if (!existsSync(filePath)) return false;
    try {
      unlinkSync(filePath);
      return true;
    } catch (error) {
      logCanvasStateWarning('delete snapshot failed', error, { id, filePath });
      return false;
    }
  }

  /** Remove all snapshots from the DB. Used by test teardown. */
  clearAllSnapshots(): void {
    if (this._db) {
      this._db.run('DELETE FROM snapshots');
      this._db.run('DELETE FROM snapshot_nodes');
      this._db.run('DELETE FROM snapshot_edges');
      this._db.run('DELETE FROM snapshot_annotations');
      this._db.run('DELETE FROM snapshot_pins');
      this._db.run('DELETE FROM snapshot_meta');
    }
    // Also clear filesystem snapshots dir
    const dir = this.snapshotsDir;
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ── Node CRUD ──────────────────────────────────────────────

  private restampRestoredContent(
    beforeNodes: CanvasNodeState[],
    beforeEdges: CanvasEdge[],
    minimumRevision: number,
  ): void {
    this._contentRevision = Math.max(this._contentRevision, minimumRevision);
    const before = new Map(beforeNodes.map((node) => [node.id, node]));
    const restoredIds = new Set(this.nodes.keys());
    for (const [id, node] of this.nodes) {
      const old = before.get(id);
      const linksRevision = old ? old.linksRevision : node.linksRevision;
      if (old && !this.nodeContentChanged(old, node)) {
        this.nodes.set(id, {
          ...node,
          contentRevision: old.contentRevision,
          contentChangedAt: old.contentChangedAt,
          linksRevision,
          lastEditedBy: old.lastEditedBy,
        });
        continue;
      }
      const revision = this.nextContentRevision();
      this.nodes.set(id, {
        ...node,
        lastEditedBy: currentActor(),
        contentRevision: revision,
        contentChangedAt: new Date().toISOString(),
        linksRevision,
      });
    }
    for (const id of new Set([...before.keys(), ...restoredIds]))
      this.touchWikiRelations(before.get(id), this.nodes.get(id));
    for (const id of new Set([...before.keys(), ...restoredIds])) {
      if (before.has(id) !== restoredIds.has(id)) this.invalidateIncomingRelations(id);
    }
    for (const old of beforeNodes) {
      if (!restoredIds.has(old.id)) this.recordDeletion(old.id);
    }
    // A link the restore added, retyped, relabelled or removed is a link change on both ends.
    // It comes back as it was saved, author included, under a new revision.
    const relation = (edge: CanvasEdge) =>
      JSON.stringify([edge.from, edge.toBoardId, edge.to, edge.type, edge.kind, edge.label, edge.reason]);
    const edgesBefore = new Map(beforeEdges.map((edge) => [edge.id, edge]));
    for (const [id, edge] of this.edges) {
      const old = edgesBefore.get(id);
      if (old && relation(old) === relation(edge)) {
        this.edges.set(id, { ...edgeWithoutStamp(edge), ...edgeStamp(old) });
        continue;
      }
      if (old && (old.from !== edge.from || old.to !== edge.to || old.toBoardId !== edge.toBoardId))
        this.touchRelations(old);
      const stamp = this.touchRelations(edge);
      this.edges.set(
        id,
        edge.changedBy
          ? { ...edge, ...(stamp.revision !== undefined ? { revision: stamp.revision } : {}) }
          : { ...edge, ...stamp },
      );
    }
    for (const old of beforeEdges) {
      if (!this.edges.has(old.id)) this.touchRelations(old);
    }
  }

  private semanticData(data: Record<string, unknown>): Record<string, unknown> {
    const copy = { ...data };
    delete copy.strictSize;
    delete copy.arrangeLocked;
    delete copy.lifecycleOverride;
    delete copy.fetchedAt;
    if (copy.provenance && typeof copy.provenance === 'object') {
      const provenance = { ...(copy.provenance as Record<string, unknown>) };
      delete provenance.syncedAt;
      copy.provenance = provenance;
    }
    return copy;
  }

  /** A small name/ID catalog, read only when Markdown is saved, never on a drag frame. */
  wikiCatalog(): WikiBoard[] {
    return this.listBoards().map((board) => ({
      id: board.id,
      name: board.name,
      cards: (board.id === this._activeBoardId
        ? [...this.nodes.values()]
        : this._db
          ? (loadStateFromDB(this._db, board.id)?.nodes ?? [])
          : []
      ).map((node) => ({ id: node.id, title: typeof node.data.title === 'string' ? node.data.title : node.id })),
    }));
  }

  /** Backfill only uninitialized live rows, not snapshots or authoritative empty/unresolved bindings. */
  private initializePersistedWikiLinks(state: PersistedCanvasState, boardId: string): void {
    const legacy = state.nodes.filter((node) => node.type === 'markdown' && node.data.wikiLinks === undefined);
    if (!legacy.length || !this._db) return;
    // Read the persisted catalog directly: readBoard would recursively initialize other boards.
    const catalog = listBoardsFromDB(this._db).map((board) => ({
      id: board.id,
      name: board.name,
      cards: (board.id === this._activeBoardId && board.id !== boardId
        ? [...this.nodes.values()]
        : board.id === boardId
          ? state.nodes
          : (loadStateFromDB(this._db!, board.id)?.nodes ?? [])
      ).map((node) => ({ id: node.id, title: typeof node.data.title === 'string' ? node.data.title : node.id })),
    }));
    state.storageVersion = this._db
      .transaction(() => {
        assertBoardStorageVersion(this._db!, boardId, state.storageVersion ?? 0);
        for (const node of legacy) {
          const resolved = this.persistence.resolveNodeDataBlobs(node);
          const content = typeof resolved.data.content === 'string' ? resolved.data.content : '';
          node.data = { ...node.data, wikiLinks: resolveWikiLinks(content, [], catalog) };
          this._db!.run('UPDATE nodes SET data = ? WHERE board_id = ? AND id = ?', [
            JSON.stringify(node.data),
            boardId,
            node.id,
          ]);
        }
        return boardStorageVersion(this._db!, boardId);
      })
      .immediate();
  }

  private bindWikiLinks(
    node: CanvasNodeState,
    existing?: CanvasNodeState,
    savedWikiLinks?: WikiLink[],
    savingContent = false,
  ): CanvasNodeState {
    if (node.type !== 'markdown') return node;
    if (savedWikiLinks !== undefined) {
      const data = { ...node.data };
      data.wikiLinks = structuredClone(savedWikiLinks);
      return { ...node, data };
    }
    if (
      !savingContent &&
      existing?.type === node.type &&
      existing.data.content === node.data.content &&
      existing.data.wikiLinks !== undefined
    ) {
      const data = { ...node.data };
      data.wikiLinks = structuredClone(existing.data.wikiLinks);
      return { ...node, data };
    }
    const content = typeof node.data.content === 'string' ? node.data.content : '';
    const previous = existing ? wikiLinksFromData(existing.data) : [];
    const initializedRefs =
      existing?.data.wikiLinks !== undefined && typeof existing.data.content === 'string'
        ? wikiReferences(existing.data.content)
        : [];
    const refs = wikiReferences(content).filter(
      (ref) => !initializedRefs.includes(ref) || previous.some((link) => link.ref === ref),
    );
    const needsResolution = refs.some(
      (ref) => !previous.some((link) => link.ref === ref && (!savingContent || link.target)),
    );
    const catalog = needsResolution
      ? this.wikiCatalog().filter((b) => this.boardWriter?.mayEdit?.(b.id) !== false)
      : [];
    const links = refs.map((ref) => {
      const saved = previous.find((link) => link.ref === ref);
      return saved && (!savingContent || saved.target) ? saved : resolveWikiLinks(`[[${ref}]]`, [], catalog)[0];
    });
    const data = { ...node.data };
    data.wikiLinks = links;
    return { ...node, data };
  }

  private nodeContentChanged(a: CanvasNodeState, b: CanvasNodeState): boolean {
    return a.type !== b.type || JSON.stringify(this.semanticData(a.data)) !== JSON.stringify(this.semanticData(b.data));
  }

  private setSemanticNode(node: CanvasNodeState): void {
    const existing = this.nodes.get(node.id);
    node = this.bindWikiLinks(node, existing);
    if (!existing || !this.nodeContentChanged(existing, node)) {
      this.nodes.set(node.id, node);
      return;
    }
    const data = { ...node.data };
    if (data.agentSummary === existing.data.agentSummary) delete data.agentSummary;
    if (data.summary === existing.data.summary) delete data.summary;
    this.nodes.set(node.id, {
      ...node,
      data,
      createdBy: existing.createdBy,
      lastEditedBy: currentActor(),
      contentRevision: this.nextContentRevision(),
      contentChangedAt: new Date().toISOString(),
    });
  }

  private recordDeletion(nodeId: string): void {
    const tombstone = { nodeId, revision: this.nextContentRevision(), deletedBy: currentActor() };
    this._deletionTombstones.push(tombstone);
    const limit = 500;
    if (this._deletionTombstones.length > limit) {
      const removed = this._deletionTombstones.splice(0, this._deletionTombstones.length - limit);
      this._revisionFloor = Math.max(this._revisionFloor, removed.at(-1)?.revision ?? 0);
    }
  }

  get viewport(): ViewportState {
    return structuredClone(this._viewport);
  }

  addNode(node: CanvasNodeState, savedWikiLinks?: WikiLink[]): void {
    node = this.normalizeNode(node);
    const actor = currentActor();
    const now = new Date().toISOString();
    const provenance = node.data.provenance as { sourceKind?: string } | undefined;
    const imported =
      node.data.contentOrigin === 'imported' ||
      node.data.source !== undefined ||
      (provenance !== undefined && provenance.sourceKind !== 'recipe');
    const cloned = structuredClone(
      this.normalizeNode(
        this.bindWikiLinks(
          {
            ...node,
            createdBy: actor,
            lastEditedBy: actor,
            contentRevision: this.nextContentRevision(),
            contentChangedAt: now,
            freshnessStartedAt: imported ? undefined : now,
          },
          undefined,
          savedWikiLinks,
        ),
      ),
    );
    this.nodes.set(node.id, cloned);
    this.touchWikiRelations(undefined, cloned);
    this.invalidateIncomingRelations(node.id);
    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordNodeCreation(cloned);
  }

  private recordNodeCreation(cloned: CanvasNodeState): void {
    this.recordMutation({
      operationType: 'addNode',
      description: `Added ${cloned.type} node "${(cloned.data.title as string) ?? cloned.id}"`,
      forward: this.suppressed(() => {
        this.nodes.set(cloned.id, {
          ...this.normalizeNode(structuredClone(cloned)),
          contentRevision: this.nextContentRevision(),
          contentChangedAt: new Date().toISOString(),
          lastEditedBy: currentActor(),
        });
        this.touchWikiRelations(undefined, this.nodes.get(cloned.id));
        this.invalidateIncomingRelations(cloned.id);
        this.scheduleSave();
        this.notifyChange('nodes');
      }),
      inverse: this.suppressed(() => this.removeNode(cloned.id)),
    });
  }

  addJsonRenderNode(node: CanvasNodeState): void {
    this.addNode(node);
  }

  addGraphNode(node: CanvasNodeState): void {
    this.addNode(node);
  }

  /** Metadata stays on the stored node: no blob hydration, wiki resolution or group reflow. */
  setNodeLifecycle(id: string, value: Lifecycle | null): void {
    const existing = this.nodes.get(id);
    if (!existing) throw new OperationError('Card not found.', 404);
    const lifecycle = value === null ? null : lifecycleSchema.parse(value);
    const previous = structuredClone(existing.data.lifecycleOverride) as Lifecycle | null | undefined;
    const apply = (override: Lifecycle | null | undefined) => {
      const node = this.nodes.get(id);
      if (!node) return;
      const data = { ...node.data };
      if (override === undefined) delete data.lifecycleOverride;
      else data.lifecycleOverride = structuredClone(override);
      this.nodes.set(id, { ...node, data });
      this.scheduleSave();
      this.notifyChange('nodes');
    };
    apply(lifecycle);
    this.recordMutation({
      operationType: 'updateNode',
      description: `Changed lifecycle of "${existing.data.title ?? id}"`,
      forward: this.suppressed(() => apply(lifecycle)),
      inverse: this.suppressed(() => apply(previous)),
    });
  }

  // null replays a legacy snapshot using existing records before resolving new refs.
  updateNode(id: string, patch: Partial<CanvasNodeState>, savedWikiLinks?: WikiLink[] | null): void {
    const existing = this.nodes.get(id);
    if (!existing) return;
    if (
      existing.type === 'status' &&
      typeof existing.data.workItemId === 'string' &&
      ((patch.type !== undefined && patch.type !== existing.type) ||
        (patch.data && patch.data.workItemId !== existing.data.workItemId))
    ) {
      throw new OperationError('Live work card references are immutable.');
    }
    if (patch.data) {
      if (patch.data.contentOrigin !== existing.data.contentOrigin) {
        throw new OperationError('Content origin is immutable after creation.');
      }
      const attachmentId = existing.data.attachmentId;
      if (typeof attachmentId === 'string' && patch.data.attachmentId !== attachmentId) {
        throw new Error('Attachment identity is immutable.');
      }
      const source = existing.data.source;
      const importedSource =
        source && typeof source === 'object' && typeof (source as Record<string, unknown>).attachmentId === 'string';
      if (importedSource && JSON.stringify(patch.data.source) !== JSON.stringify(source)) {
        throw new Error('Import provenance is immutable.');
      }
    }
    const oldSnapshot = structuredClone(existing);
    let nextNode = this.normalizeNode(
      this.bindWikiLinks(
        { ...existing, ...patch, freshnessStartedAt: existing.freshnessStartedAt },
        existing,
        savedWikiLinks ?? undefined,
        savedWikiLinks !== null && !!patch.data && 'content' in patch.data,
      ),
    );
    const originals = new Map<string, CanvasNodeState>();
    if (patch.position || patch.size || patch.collapsed !== undefined || patch.zIndex !== undefined)
      originals.set(id, existing);
    if (existing.type === 'group' && patch.position) {
      this.translateGroupChildren(
        id,
        patch.position.x - existing.position.x,
        patch.position.y - existing.position.y,
        originals,
      );
    }
    if (this.nodeContentChanged(existing, nextNode)) {
      const data = { ...nextNode.data };
      const suppliedData = patch.data;
      if (!suppliedData || suppliedData.agentSummary === existing.data.agentSummary) delete data.agentSummary;
      if (!suppliedData || suppliedData.summary === existing.data.summary) delete data.summary;
      nextNode = {
        ...nextNode,
        data,
        createdBy: existing.createdBy ?? unknownActor(),
        lastEditedBy: currentActor(),
        contentRevision: this.nextContentRevision(),
        contentChangedAt: new Date().toISOString(),
      };
    } else {
      nextNode = {
        ...nextNode,
        createdBy: existing.createdBy,
        lastEditedBy: existing.lastEditedBy,
        contentRevision: existing.contentRevision,
        contentChangedAt: existing.contentChangedAt,
      };
    }
    this.nodes.set(id, nextNode);
    this.touchWikiRelations(existing, nextNode);
    const parentGroupId = existing.data.parentGroup as string | undefined;
    // A fold or stacking change doesn't own the frame's bounds, even on replay.
    const movesPeers =
      (parentGroupId && (patch.position || patch.size) && this.recomputeParentGroupBounds(parentGroupId, originals)) ||
      (existing.type === 'group' && patch.position);
    this.scheduleSave(movesPeers ? undefined : id);
    this.notifyChange('nodes');
    // Replay content against the live card. Layout writes can bypass history,
    // so only geometryReplay may restore positions, sizes, stacking or folds.
    const replayGeometry = this.geometryReplay(originals);
    const replay = (undo: boolean) => {
      const current = this.nodes.get(id);
      if (!current) return;
      const source = undo ? oldSnapshot : nextNode;
      const restored = {
        ...current,
        ...(patch.type !== undefined && { type: source.type }),
        ...(patch.data && { data: structuredClone(source.data) }),
        ...(patch.pinned !== undefined && { pinned: source.pinned }),
      };
      if (this.nodeContentChanged(current, restored)) {
        restored.contentRevision = this.nextContentRevision();
        restored.contentChangedAt = new Date().toISOString();
        restored.lastEditedBy = currentActor();
      }
      this.nodes.set(id, restored);
      this.touchWikiRelations(current, restored);
      replayGeometry(undo);
    };
    this.recordMutation({
      operationType: 'updateNode',
      description: `Updated node "${(existing.data.title as string) ?? id}"`,
      forward: this.suppressed(() => replay(false)),
      inverse: this.suppressed(() => replay(true)),
    });
  }

  journalHistoryHead(floor: number) {
    const db = this._db!,
      board = this.activeBoardId!;
    const undo: number[] = [],
      redo: number[] = [];
    let previous: number | null = null;
    for (const row of db
      .query<
        {
          seq: number;
          operation: string;
          reversible: number;
          before_revision: number | null;
          after_revision: number | null;
        },
        [string, number]
      >(
        'SELECT seq,operation,inverse IS NOT NULL AS reversible,before_revision,after_revision FROM board_changes WHERE board_id=? AND seq>? ORDER BY seq',
      )
      .all(board, floor)) {
      if (
        previous !== row.before_revision ||
        (row.operation !== WORK_PROJECTION && !row.reversible && row.before_revision !== row.after_revision)
      ) {
        undo.length = 0;
        redo.length = 0;
      }
      if (row.reversible) {
        if (row.operation === 'canvas.undo') {
          undo.pop();
          redo.push(row.seq);
        } else {
          if (row.operation === 'canvas.redo') redo.pop();
          else redo.length = 0;
          undo.push(row.seq);
        }
      }
      previous = row.after_revision;
    }
    const current = previous !== null && previous === boardStorageVersion(db, board);
    return { undo: current ? undo.at(-1) : undefined, redo: current ? redo.at(-1) : undefined };
  }

  replayJournalEdit(direction: 'undo' | 'redo', floor: number) {
    if (!this.pendingCommit) throw new Error('Journal replay requires a checked write.');
    const seq = this.journalHistoryHead(floor)[direction];
    if (!seq) throw new OperationError(`Nothing to ${direction} in the current history window.`, 409);
    const row = this._db!.query<{ inverse: string }, [string, number]>(
      'SELECT inverse FROM board_changes WHERE board_id=? AND seq=?',
    ).get(this.activeBoardId!, seq)!;
    return this.applyJournalInverse(JSON.parse(row.inverse));
  }

  journalBookmarks(floor: number) {
    return this._db!.query<
      { seq: number; result: string },
      [string, number]
    >(`SELECT seq,result FROM board_changes c WHERE board_id=? AND seq>? AND operation='snapshot.save' AND NOT EXISTS (
      SELECT 1 FROM board_changes d WHERE d.board_id=c.board_id AND d.operation='snapshot.delete' AND json_extract(d.result,'$.id')=json_extract(c.result,'$.id')) ORDER BY seq DESC`)
      .all(this.activeBoardId!, floor)
      .map(({ seq, result }) => ({ seq, snapshot: (JSON.parse(result) as { snapshot: CanvasSnapshot }).snapshot }));
  }

  restoreJournalBookmark(seq: number) {
    if (!this.pendingCommit) throw new Error('Restore requires a checked write.');
    const patch: Required<BoardInverse> = { nodes: [], edges: [], annotations: [], workItems: [], elicitations: [] };
    let revision = this.boardStorageRevision;
    for (const row of this._db!.query<
      { operation: string; before_revision: number; after_revision: number; inverse: string | null },
      [string, number]
    >(
      'SELECT operation,before_revision,after_revision,inverse FROM board_changes WHERE board_id=? AND seq>=? ORDER BY seq DESC',
    ).all(this.activeBoardId!, seq)) {
      if (
        row.after_revision !== revision ||
        (row.operation !== WORK_PROJECTION && !row.inverse && row.before_revision !== row.after_revision)
      )
        throw new OperationError('An intervening write cannot be restored from board history.', 409);
      revision = row.before_revision;
      if (!row.inverse) continue;
      const inverse: BoardInverse = JSON.parse(row.inverse);
      for (const item of inverse.nodes) patch.nodes.push(item);
      for (const item of inverse.edges) patch.edges.push(item);
      for (const item of inverse.annotations) patch.annotations.push(item);
      for (const item of inverse.workItems ?? []) patch.workItems.push(item);
      for (const item of inverse.elicitations ?? []) patch.elicitations.push(item);
    }
    return this.applyJournalInverse(patch);
  }

  private applyJournalInverse(patch: BoardInverse) {
    if (this.boardWriter?.agent && patch.elicitations?.length)
      throw new OperationError('Only a person can restore decision history.', 403);
    const before = this.persistedState(false);
    const apply = <T extends { id: string }>(map: Map<string, T>, entries: Array<[string, T | null]>) => {
      for (const [id, value] of entries) {
        if (value) map.set(id, value);
        else map.delete(id);
      }
    };
    apply(
      this.nodes,
      patch.nodes.map(([id, node]) => [id, node ? this.persistence.resolveNodeDataBlobs(node) : null]),
    );
    apply(this.edges, patch.edges);
    apply(this.annotations, patch.annotations);
    if (patch.workItems?.length || patch.elicitations?.length) {
      const ax = this.getAxState();
      const workItems = new Map(ax.workItems.map((item) => [item.id, item]));
      const elicitations = new Map(ax.elicitations.map((item) => [item.id, item]));
      apply(workItems, patch.workItems ?? []);
      apply(elicitations, patch.elicitations ?? []);
      this.ax.applyPersistedAx(
        { ...ax, workItems: [...workItems.values()], elicitations: [...elicitations.values()] },
        false,
      );
    }
    this.restampRestoredContent(before.nodes, before.edges, this._contentRevision);
    this.scheduleSave();
    this.notifyChange('nodes');
    return { ok: true };
  }

  /** Shared writers mutate a detached board. Commit its SQL side effects before updating live state. */
  commitEdit<T extends object>(
    requestId: string,
    operation: string,
    fingerprint: string,
    edit: () => T & { then?: never },
    expectedTargets: Readonly<Record<string, number>> = {},
  ): T {
    const db = this._db,
      board = this.activeBoardId,
      writer = this.writer.getStore();
    if (!db || !board || !writer) throw new Error('A board and authenticated writer are required.');
    if (writer.mayEdit && !writer.mayEdit(board)) throw new OperationError('Edit permission required.', 403);
    const changes = new Set<CanvasChangeType>(),
      mutations: MutationRecordInfo[] = [],
      backlinks = new Map<string, Set<string>>(),
      checkedTargets = new Set<string>();
    let applied = false,
      inverse: string | null = null;
    const result = commitBoardChange(
      db,
      board,
      writer.subject,
      writer.agent,
      requestId,
      operation,
      fingerprint,
      () => {
        if (this.boardState.save.dirty) saveStateToDB(db, board, this.persistedState());
        const state = loadStateFromDB(db, board)!;
        const undoable =
          /^(?:node\.|edge\.|card\.|group\.|annotation\.|arrange$|canvas\.(apply-updates|batch|undo|redo)$|jsonrender\.add$|graph\.add$|render\.workboard$|ax\.(work\.(create|update)|elicitation\.(request|respond))$|snapshot\.restore$)/.test(
            operation,
          );
        const before = undoable
          ? {
              nodes: captureInverse(state.nodes),
              edges: captureInverse(state.edges),
              annotations: captureInverse(state.annotations ?? []),
              workItems: captureInverse(state.ax?.workItems ?? []),
              elicitations: captureInverse(state.ax?.elicitations ?? []),
            }
          : null;
        const draft = this.createBoardState();
        draft.id = board;
        return this.boardExecution.run(draft, () => {
          this.pendingCommit = { changes, mutations, backlinks, checkedTargets };
          try {
            this.applyPersistedState(state, false, false);
            const receipt = edit();
            // Save live mirrors with their task so a later cache write cannot split the undo history.
            if (
              operation.startsWith('ax.work.') ||
              ['canvas.undo', 'canvas.redo', 'snapshot.restore'].includes(operation)
            )
              this.refreshCurrentLiveWorkCards(true);
            const next = this.persistedState();
            let patch: BoardInverse | undefined;
            if (before) {
              patch = {
                nodes: before.nodes(next.nodes),
                edges: before.edges(next.edges),
                annotations: before.annotations(next.annotations ?? []),
              };
              const workItems = before.workItems(next.ax?.workItems ?? []);
              const elicitations = before.elicitations(next.ax?.elicitations ?? []);
              if (workItems.length) patch.workItems = workItems;
              if (elicitations.length) patch.elicitations = elicitations;
              if (Object.values(patch).some((rows) => rows.length)) inverse = JSON.stringify(patch);
            }
            // Undo compared the draft to the rows loaded inside this same write transaction.
            saveStateToDB(db, board, next, patch);
            if (operation === 'board.update')
              db.run('UPDATE boards SET storage_version=storage_version+1 WHERE id=?', [board]);
            for (const [source, ids] of backlinks) {
              const live = this.liveBoards.get(source);
              if (live?.save.dirty)
                this.boardExecution.run(live, () => saveStateToDB(db, source, this.persistedState()));
              // Removing a card can invalidate incoming links from boards the writer cannot see.
              // Other authored relationship changes require current edit rights and a target revision.
              if (operation !== 'node.remove' && operation !== 'card.delete' && checkedTargets.has(source)) {
                if (writer.mayEdit?.(source) === false) throw new OperationError('Target board unavailable.', 403);
                const currentRevision = boardStorageVersion(db, source);
                if (expectedTargets[source] !== currentRevision)
                  throw new OperationError('Target board changed.', 409, { currentRevision, targetBoardId: source });
              }
              const affected = [...ids].filter((id) => invalidateLinksInDB(db, source, id) !== undefined);
              if (affected.length)
                commitBoardChange(db, source, '', null, randomUUID(), 'system.links-changed', '', () => ({
                  ids: affected,
                }));
            }
            applied = true;
            // Return the exact transaction's stamps, including on idempotent replay.
            // Reading the current board later could include someone else's edit.
            const reportRevision = writer.agent
              ? (undoable && !operation.startsWith('card.')) || operation === 'board.update'
              : ['node.remove', 'node.update', 'canvas.apply-updates', 'arrange', 'pin.set'].includes(operation);
            if (reportRevision)
              return {
                ...receipt,
                beforeRevision: state.storageVersion,
                afterRevision: boardStorageVersion(db, board),
              };
            return receipt;
          } finally {
            this.pendingCommit = null;
          }
        });
      },
      writer.historyFloor,
      () => inverse,
    );
    if (applied) {
      this.reconcileStoredBoards([board, ...backlinks.keys()], false);
      for (const info of mutations) this.recordMutation(info);
      if (changes.has('ax-timeline')) this.notifyChange('ax-timeline');
    }
    return result;
  }

  /** Check and remove in one synchronous turn. Incoming links can still be waiting for the save debounce. */
  removeLocalNode(id: string): void {
    function deny(): never {
      throw new OperationError('This card requires standalone Canvas.', 403);
    }
    const board = this._activeBoardId;
    if (!board || !this._db || this.boardWriter) deny();
    const impact = this.ax.nodeRemovalImpact(id);
    if (impact.reanchoredFocus || impact.reanchoredIds.length || impact.removedReviewIds.length) deny();
    const pending = [id];
    // Removal also drops incident edges. Their endpoints may be frames hiding imported sections.
    for (const edge of this.getEdgesForNode(id)) {
      if (edge.toBoardId) deny();
      pending.push(edge.from === id ? edge.to : edge.from);
    }
    this.checkLocalCards(pending, true);
    for (const source of this.liveBoards.values()) {
      for (const edge of source.edges.values()) if (edge.toBoardId === board && edge.to === id) deny();
      for (const node of source.nodes.values()) {
        if (node.type !== 'markdown') continue;
        const links = wikiLinksFromData(node.data);
        if (
          (source.id === board && node.id === id && links.length) ||
          links.some(({ target }) => target?.boardId === board && target.cardId === id)
        )
          deny();
      }
    }
    invalidateIncomingLinksInDB(this._db, board, id, deny);
    this.removeNode(id);
  }

  // Moving or resizing a child can refit every ancestor, including hidden imported groups.
  checkLocalCards(ids: string[], removing = false): void {
    const affected = new Set(ids);
    for (const id of affected) {
      const node = this.nodes.get(id);
      if (!node || !isLocalSharedCard(node) || (removing && (this._contextPinnedNodeIds.has(id) || node.pinned)))
        throw new OperationError('This card requires standalone Canvas.', 403);
      if (node.type === 'group' && Array.isArray(node.data.children)) {
        for (const child of node.data.children) affected.add(child);
      }
      if (typeof node.data.parentGroup === 'string') affected.add(node.data.parentGroup);
    }
  }

  removeNode(id: string): void {
    const existing = this.nodes.get(id);
    const connectedEdges = existing ? this.getEdgesForNode(id).map((e) => structuredClone(e)) : [];
    const cloned = existing ? structuredClone(existing) : null;
    const oldAxState = this.getAxState();
    const wasPinned = this._contextPinnedNodeIds.has(id);
    const pinMeta = this._contextPinMeta.get(id);
    // The enclosing group's membership before this removal — restored verbatim on undo.
    let enclosingBefore: { id: string; children: string[] } | null = null;
    // A removed group DISSOLVES: its children are released — into the enclosing
    // group when nested, else to the board. This is the one implementation of
    // ungroup, so the human's Ungroup and the agent's `group.remove` cannot differ.
    let released: string[] = [];

    if (existing) {
      this.recordDeletion(id);
      const parentGroupId = existing.data.parentGroup as string | undefined;
      const parent = parentGroupId ? this.nodes.get(parentGroupId) : undefined;
      const enclosing = parent && parent.type === 'group' ? parent : null;
      if (enclosing)
        enclosingBefore = { id: enclosing.id, children: ((enclosing.data.children as string[]) ?? []).slice() };
      if (existing.type === 'group') {
        released = ((existing.data.children as string[]) ?? []).filter((cid) => this.nodes.has(cid));
        for (const cid of released) {
          const child = this.nodes.get(cid)!;
          const d = { ...child.data };
          if (enclosing) d.parentGroup = enclosing.id;
          else delete d.parentGroup;
          this.setSemanticNode({ ...child, data: d });
        }
      }
      if (enclosing && enclosingBefore) {
        // The removed node leaves the enclosing group; a dissolved group's children take its place.
        const children = enclosingBefore.children.flatMap((cid) => (cid === id ? released : [cid]));
        this.setSemanticNode({ ...enclosing, data: { ...enclosing.data, children } });
      }
    }

    if (existing) {
      this.touchWikiRelations(existing, undefined);
      this.invalidateIncomingRelations(id, true);
    }
    this.nodes.delete(id);
    this.removeEdgesForNode(id);
    this._contextPinnedNodeIds.delete(id);
    this._contextPinMeta.delete(id);
    // Re-normalize canvas-bound AX against the surviving node set. This strips the
    // dangling node ref from work items / approval gates / elicitations / mode
    // requests (re-anchored) and drops node-anchored review annotations (removed).
    // Previously SILENT — now audited (plan-007 Slice A): if the deleted node
    // orphaned anything, record one `note` timeline event so the human and a
    // resuming agent can see the work that changed instead of it changing quietly.
    const orphaned = this.ax.revalidateAfterNodeRemoval(id);
    this.scheduleSave();
    this.notifyChange('nodes');
    this.notifyChange('pins');
    this.notifyChange('ax');
    // Only record the audit note on a real (user-initiated) deletion. Undo/redo
    // replay removeNode inside `suppressed()` (_suppressRecordingDepth > 0); the
    // original deletion already recorded the note, so replaying must NOT append a
    // duplicate (the timeline is append-only). `revalidateAfterNodeRemoval` above
    // still runs unconditionally — only the timeline note is gated.
    const affected =
      orphaned.reanchoredIds.length > 0 || orphaned.removedReviewIds.length > 0 || orphaned.reanchoredFocus;
    if (existing && this._suppressRecordingDepth === 0 && affected) {
      const title = (existing.data.title as string) ?? id;
      const focusNote = orphaned.reanchoredFocus ? ' (focus anchor cleared)' : '';
      this.recordAxEvent(
        {
          kind: 'note',
          summary: `Node "${title}" deleted — re-anchored ${orphaned.reanchoredIds.length} AX item(s), removed ${orphaned.removedReviewIds.length} node-anchored review annotation(s).${focusNote}`,
          data: {
            systemEvent: 'ax-node-orphan',
            removedNodeId: id,
            reanchoredIds: orphaned.reanchoredIds,
            removedReviewIds: orphaned.removedReviewIds,
            reanchoredFocus: orphaned.reanchoredFocus,
          },
        },
        { source: 'system' },
      );
    }
    if (cloned) {
      const title = (cloned.data.title as string) ?? id;
      this.recordMutation({
        operationType: 'removeNode',
        description:
          cloned.type === 'group'
            ? `Dissolved group "${title}" — ${released.length} node${released.length === 1 ? '' : 's'} released`
            : `Removed ${cloned.type} node "${title}"`,
        forward: this.suppressed(() => this.removeNode(id)),
        inverse: this.suppressed(() => {
          this.addNode(
            structuredClone(cloned),
            cloned.type === 'markdown' ? wikiLinksFromData(cloned.data) : undefined,
          );
          const restored = this.nodes.get(id);
          if (restored) this.nodes.set(id, { ...restored, createdBy: cloned.createdBy ?? unknownActor() });
          // A restored group takes its children back; the enclosing group's membership is restored verbatim.
          for (const cid of released) {
            const child = this.nodes.get(cid);
            if (child) this.setSemanticNode({ ...child, data: { ...child.data, parentGroup: id } });
          }
          if (enclosingBefore) {
            const enclosing = this.nodes.get(enclosingBefore.id);
            if (enclosing) {
              this.setSemanticNode({
                ...enclosing,
                data: { ...enclosing.data, children: enclosingBefore.children },
              });
            }
          }
          for (const edge of connectedEdges) this.addEdge(structuredClone(edge));
          if (wasPinned) {
            this._contextPinnedNodeIds.add(id);
            if (pinMeta) this._contextPinMeta.set(id, pinMeta);
          }
          this.ax.applyPersistedAx(oldAxState);
          this.scheduleSave();
          this.notifyChange('nodes');
          this.notifyChange('pins');
          this.notifyChange('ax');
        }),
      });
    }
  }

  getNode(id: string): CanvasNodeState | undefined {
    const node = this.nodes.get(id);
    return node ? structuredClone(this.nodeForRead(node)) : undefined;
  }

  cardApp(boardId: string, actor: AppActor, command: AppCommand) {
    const { node } = this.readBoardNode(boardId, command.card);
    if (!this._db || node?.type !== 'html' || !isLocalSharedCard(node))
      throw new OperationError('Card unavailable.', 404);
    if ((node.contentRevision ?? 0) !== command.revision)
      throw new OperationError('App changed. Reload this card.', 409);
    return interact(this._db, boardId, String(node.data.html ?? node.data.content), actor, command);
  }

  /** A focused read must not advance a viewer's activation on an external write.
   * A live task may also depend on a different board's storage clock. */
  readBoardNode(boardId: string, id: string, full = true, incident = false) {
    const board = this.liveBoards.get(boardId) ?? this.loadBoardState(boardId);
    return this.boardExecution.run(board, () => {
      const stored = this.nodes.get(id);
      if (!board.save.dirty && board.storageVersion !== boardStorageVersion(this._db!, boardId)) {
        const state = this.readProjectedBoard(boardId)!;
        this.initializePersistedWikiLinks(state, boardId);
        this.applyPersistedState({ ...state, theme: this._theme }, false, false);
      } else if (stored?.type === 'status' && typeof stored.data.workItemId === 'string') {
        this.refreshContextWorkCards();
      }
      const node = full ? this.getNode(id) : this.getNodeForPersistence(id);
      if (node && this._contextPinnedNodeIds.has(id)) node.pinned = true;
      return { node, edges: incident ? this.getEdgesForNode(id) : [] };
    });
  }

  /** Camera targets need geometry, not hydrated documents, frames or image blobs. */
  nodeGeometry(): Array<Pick<CanvasNodeState, 'id' | 'type' | 'position' | 'size'>> {
    return Array.from(this.nodes.values(), ({ id, type, position, size }) => ({
      id,
      type,
      position: { ...position },
      size: { ...size },
    }));
  }

  /** Who made and last edited each card, and its content revision — no content, no copies. */
  nodeStamps(): Array<Pick<CanvasNodeState, 'id' | 'createdBy' | 'lastEditedBy' | 'contentRevision'>> {
    return [...this.nodes.values()].map(({ id, createdBy, lastEditedBy, contentRevision }) => ({
      id,
      createdBy,
      lastEditedBy,
      contentRevision,
    }));
  }

  getNodeForPersistence(id: string): CanvasNodeState | undefined {
    const node = this.nodes.get(id);
    return node ? structuredClone(this.persistence.externalizeNodeDataBlobs(node)) : undefined;
  }

  // ── Edge CRUD ──────────────────────────────────────────────

  /**
   * Links are tracked apart from text (connection changes, option C of
   * docs/design/LinksOptions.dc.html): a link change advances both endpoints'
   * links revision, never their content revision, so cards keep their read
   * marks while the next incremental brief resends them with their new
   * relations. Generated auto-edges (code graph, board map) do not count.
   * Returns the stamp for the changed link.
   */
  private touchRelations(
    edge: Pick<CanvasEdge, 'id' | 'from' | 'to' | 'toBoardId'>,
  ): Pick<CanvasEdge, 'revision' | 'changedBy' | 'changedAt'> {
    if (edge.id.startsWith('codegraph-') || edge.id.startsWith('boardmap-')) return {};
    const revision = this.nextContentRevision();
    for (const id of [edge.from, ...(!edge.toBoardId || edge.toBoardId === this._activeBoardId ? [edge.to] : [])]) {
      const node = this.nodes.get(id);
      if (node) this.nodes.set(id, { ...node, linksRevision: revision });
    }
    if (edge.toBoardId && edge.toBoardId !== this._activeBoardId)
      this.invalidateRelationTarget(edge.toBoardId, edge.to);
    return {
      revision,
      changedBy: namedEdgeActor(currentActor(), this.boardWriter?.subject),
      changedAt: new Date().toISOString(),
    };
  }

  private invalidateRelationTarget(boardId: string, nodeId: string, incomingDeletion = false): void {
    if (this.pendingCommit && boardId !== this.activeBoardId) {
      // A batch can also author a link to this same board. Deletion never waives that check.
      if (!incomingDeletion) this.pendingCommit.checkedTargets.add(boardId);
      const ids = this.pendingCommit.backlinks.get(boardId) ?? new Set<string>();
      ids.add(nodeId);
      this.pendingCommit.backlinks.set(boardId, ids);
      return;
    }
    if (boardId !== this._activeBoardId && this.liveBoards.has(boardId)) {
      this.withBoard(boardId, () => this.invalidateRelationTarget(boardId, nodeId));
      return;
    }
    if (boardId === this._activeBoardId) {
      const node = this.nodes.get(nodeId);
      if (node) {
        this.nodes.set(nodeId, { ...node, linksRevision: this.nextContentRevision() });
        this.scheduleSave();
        this.notifyChange('nodes');
      }
    } else if (this._db) invalidateLinksInDB(this._db, boardId, nodeId);
  }

  /** Saved wiki relationships have the same source/target clocks as native links. */
  private touchWikiRelations(before?: CanvasNodeState, after?: CanvasNodeState): void {
    const previous = before?.type === 'markdown' ? wikiLinksFromData(before.data) : [];
    const next = after?.type === 'markdown' ? wikiLinksFromData(after.data) : [];
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    const source = after ?? before;
    if (source && this._activeBoardId) this.invalidateRelationTarget(this._activeBoardId, source.id);
    const targets = new Map(
      [...previous, ...next].flatMap(({ target }) =>
        target?.cardId ? [[JSON.stringify(target), target] as const] : [],
      ),
    );
    for (const target of targets.values()) this.invalidateRelationTarget(target.boardId, target.cardId!);
  }

  private invalidateIncomingRelations(nodeId: string, deleting = false): void {
    for (const source of this.nodes.values()) {
      if (
        source.type === 'markdown' &&
        wikiLinksFromData(source.data).some(
          ({ target }) => target?.boardId === this._activeBoardId && target.cardId === nodeId,
        )
      )
        this.invalidateRelationTarget(this._activeBoardId!, source.id);
    }
    if (this._db && this._activeBoardId)
      invalidateIncomingLinksInDB(this._db, this._activeBoardId, nodeId, (boardId, sourceId) =>
        this.invalidateRelationTarget(boardId, sourceId, deleting),
      );
  }

  addEdge(edge: CanvasEdge): boolean {
    if (!edge.toBoardId && edge.from === edge.to) return false;
    for (const existing of this.edges.values()) {
      if (
        existing.from === edge.from &&
        existing.to === edge.to &&
        existing.toBoardId === edge.toBoardId &&
        existing.type === edge.type &&
        existing.kind === edge.kind
      ) {
        return false;
      }
    }
    this.insertEdge(edge);
    return true;
  }

  connectSelection(nodeIds: string[], expectedCount: number): number {
    const ids = [...new Set(nodeIds)];
    if (ids.some((id) => !this.nodes.has(id))) throw new OperationError('A selected card no longer exists.', 409);
    const links = selectionLinks(ids, this.edges.values());
    if (links.missing !== expectedCount) throw new OperationError('Links changed. Check the new count and retry.', 409);
    if (!links.missing) return 0;
    const created: CanvasEdge[] = [];
    this.withSuppressedRecording(() => {
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          if (!links.hasPair(i, j)) {
            created.push(this.insertEdge({ id: `edge-${randomUUID()}`, from: ids[i], to: ids[j], type: 'relation' }));
          }
        }
      }
    });
    this.recordMutation({
      operationType: 'batch',
      description: `Connected ${ids.length} cards with ${created.length} new links`,
      forward: this.suppressed(() => {
        for (const edge of created) this.addEdge(edge);
      }),
      inverse: this.suppressed(() => {
        for (const edge of created) this.removeEdge(edge.id);
      }),
    });
    return created.length;
  }

  private insertEdge(edge: CanvasEdge): CanvasEdge {
    if (!edge.changedBy) edge = { ...edge, sourceRevision: this.relationSourceRevision(edge) };
    const stamp = this.touchRelations(edge);
    // A link that arrives with an author is being restored (undo of a removal, a
    // demo seed): it keeps its authorship and only takes a new revision. The API
    // builds new links from scratch, so a new link is always the caller's.
    this.edges.set(
      edge.id,
      edge.changedBy
        ? { ...edge, ...(stamp.revision !== undefined ? { revision: stamp.revision } : {}) }
        : {
            ...edge,
            ...stamp,
            ...(stamp.changedBy ? { createdBy: stamp.changedBy, createdAt: stamp.changedAt } : {}),
          },
    );
    // Redo replays the link as stored, with its author.
    const cloned = structuredClone(this.edges.get(edge.id) as CanvasEdge);
    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordMutation({
      operationType: 'addEdge',
      description: `Added ${edge.type} edge ${edge.from} → ${edge.to}`,
      forward: this.suppressed(() => this.addEdge(structuredClone(cloned))),
      inverse: this.suppressed(() => this.removeEdge(edge.id)),
    });
    return cloned;
  }

  private relationSourceRevision(edge: CanvasEdge): number | undefined {
    const end = relationSourceEnd(edge);
    if (!end) return undefined;
    const node =
      end === 'to' && edge.toBoardId && edge.toBoardId !== this._activeBoardId
        ? this.readBoard(edge.toBoardId, false)?.layout.nodes.find((item) => item.id === edge.to)
        : this.nodes.get(end === 'from' ? edge.from : edge.to);
    return node?.contentRevision;
  }

  updateEdge(
    id: string,
    patch: Partial<Pick<CanvasEdge, 'type' | 'kind' | 'reason' | 'label' | 'style' | 'animated'>>,
  ): CanvasEdge | null {
    const existing = this.edges.get(id);
    if (!existing) return null;
    // Retyping onto an existing from/to/type triple would create the duplicate
    // addEdge refuses.
    const candidate = { ...existing, ...patch };
    if (candidate.type !== existing.type || candidate.kind !== existing.kind) {
      for (const other of this.edges.values()) {
        if (
          other.id !== id &&
          other.from === existing.from &&
          other.to === existing.to &&
          other.toBoardId === existing.toBoardId &&
          other.type === candidate.type &&
          other.kind === candidate.kind
        ) {
          return null;
        }
      }
    }
    const before = structuredClone(existing);
    const updated: CanvasEdge = { ...existing, ...patch };
    if (candidate.type !== existing.type || candidate.kind !== existing.kind)
      updated.sourceRevision = this.relationSourceRevision(updated);
    // An explicit undefined in the patch clears the field (label/style/animated
    // are optional on the wire shape — never store undefined values).
    for (const key of ['kind', 'reason', 'label', 'style', 'animated'] as const) {
      if (key in patch && patch[key] === undefined) delete updated[key];
    }
    const relationChanged =
      updated.type !== before.type ||
      updated.label !== before.label ||
      updated.kind !== before.kind ||
      updated.reason !== before.reason;
    if (relationChanged) Object.assign(updated, this.touchRelations(updated));
    const after = structuredClone(updated);
    this.edges.set(id, updated);
    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordMutation({
      operationType: 'updateEdge',
      description: `Updated ${updated.type} edge ${updated.from} → ${updated.to}`,
      forward: this.suppressed(() => {
        this.edges.set(id, this.replayEdge(after, relationChanged));
        this.scheduleSave();
        this.notifyChange('nodes');
      }),
      inverse: this.suppressed(() => {
        this.edges.set(id, this.replayEdge(before, relationChanged));
        this.scheduleSave();
        this.notifyChange('nodes');
      }),
    });
    return structuredClone(updated);
  }

  /**
   * An edge as undo/redo puts it back. A relation change restores the link as it
   * was, author included, under a new revision so the next brief carries it; a
   * style-only change keeps the current stamp, so it never hides a later relabel.
   */
  private replayEdge(snapshot: CanvasEdge, relationChanged: boolean): CanvasEdge {
    const edge = structuredClone(snapshot);
    if (relationChanged) {
      const { revision } = this.touchRelations(edge);
      return revision === undefined ? edge : { ...edge, revision };
    }
    const current = this.edges.get(snapshot.id);
    return { ...edgeWithoutStamp(edge), ...(current ? edgeStamp(current) : {}) };
  }

  removeEdge(id: string): boolean {
    const existing = this.edges.get(id);
    const cloned = existing ? structuredClone(existing) : null;
    const removed = this.edges.delete(id);
    if (removed && cloned) {
      this.touchRelations(cloned);
      this.scheduleSave();
      this.notifyChange('nodes');
      this.recordMutation({
        operationType: 'removeEdge',
        description: `Removed ${cloned.type} edge ${cloned.from} → ${cloned.to}`,
        forward: this.suppressed(() => this.removeEdge(id)),
        inverse: this.suppressed(() => this.addEdge(structuredClone(cloned))),
      });
    }
    return removed;
  }

  getEdges(): CanvasEdge[] {
    return Array.from(this.edges.values(), (edge) => structuredClone(edge));
  }

  getEdgesForNode(nodeId: string): CanvasEdge[] {
    return Array.from(this.edges.values())
      .filter(
        (edge) =>
          edge.from === nodeId || ((!edge.toBoardId || edge.toBoardId === this._activeBoardId) && edge.to === nodeId),
      )
      .map((edge) => structuredClone(edge));
  }

  addAnnotation(annotation: CanvasAnnotation): void {
    const previous = this.annotations.get(annotation.id);
    const cloned = structuredClone(annotation);
    this.annotations.set(annotation.id, cloned);
    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordMutation({
      operationType: previous ? 'updateAnnotation' : 'addAnnotation',
      description: `${previous ? 'Updated' : 'Added'} annotation ${annotation.id}`,
      forward: this.suppressed(() => this.addAnnotation(structuredClone(cloned))),
      inverse: this.suppressed(() => (previous ? this.addAnnotation(previous) : this.removeAnnotation(annotation.id))),
    });
  }

  removeAnnotation(id: string): boolean {
    const existing = this.annotations.get(id);
    const removed = this.annotations.delete(id);
    if (removed && existing) {
      const cloned = structuredClone(existing);
      this.scheduleSave();
      this.notifyChange('nodes');
      this.recordMutation({
        operationType: 'removeAnnotation',
        description: `Removed annotation ${id}`,
        forward: this.suppressed(() => this.removeAnnotation(id)),
        inverse: this.suppressed(() => this.addAnnotation(structuredClone(cloned))),
      });
    }
    return removed;
  }

  getAnnotations(): CanvasAnnotation[] {
    return Array.from(this.annotations.values(), (annotation) => structuredClone(annotation));
  }

  private removeEdgesForNode(nodeId: string): void {
    for (const [id, edge] of this.edges) {
      if (edge.from === nodeId || ((!edge.toBoardId || edge.toBoardId === this._activeBoardId) && edge.to === nodeId)) {
        this.edges.delete(id);
        // The card on the other end lost a link.
        this.touchRelations(edge);
      }
    }
  }

  private layoutSnapshot<T>(project: (node: CanvasNodeState) => T) {
    return {
      ...(this._activeBoardId ? {} : { boardContext: this.getHomeBoardContext() }),
      tour: this.getTour(),
      viewport: structuredClone(this._viewport),
      theme: this._theme,
      nodes: Array.from(this.nodes.values(), project),
      edges: Array.from(this.edges.values(), (edge) => structuredClone(edge)),
      annotations: this.getAnnotations(),
    };
  }

  getLayout(includeBlobs = true): CanvasLayout {
    const layout = this.layoutSnapshot((node) => structuredClone(this.nodeForRead(node, includeBlobs)));
    for (const edge of layout.edges) {
      if (edge.createdBy) edge.createdBy = namedEdgeActor(edge.createdBy);
      if (edge.changedBy) edge.changedBy = namedEdgeActor(edge.changedBy);
    }
    return layout;
  }

  /** Return the edited card only if replacing it reproduces the entire next layout. */
  captureNodeEdit(id: string): () => CanvasNodeState | undefined {
    // Edits replace stored nodes. Keep their references rather than cloning or
    // resolving unrelated blobs. Live work cards also depend on their source task.
    const surroundings = () => ({
      boardId: this.activeBoardId,
      generation: this.boardGeneration,
      pins: [...this._contextPinnedNodeIds],
      ...this.layoutSnapshot((node) => {
        if (node.id !== id)
          return node.type === 'status' && typeof node.data.workItemId === 'string' ? this.nodeForRead(node) : node;
        const { data, contentRevision, linksRevision, lastEditedBy, contentChangedAt, ...frame } = node;
        return {
          ...frame,
          parentGroup: data.parentGroup,
          children: node.type === 'group' ? data.children : undefined,
          frameMode: data.frameMode,
          arrangeLocked: data.arrangeLocked,
          strictSize: data.strictSize,
        };
      }),
    });
    const before = surroundings();
    return () => (isDeepStrictEqual(before, surroundings()) ? this.getNode(id) : undefined);
  }

  /** Return the cards whose geometry changed only if nothing else in the next layout did. */
  captureGeometryEdit(): () => CanvasNodeGeometry[] | undefined {
    const surroundings = () => ({
      boardId: this.activeBoardId,
      generation: this.boardGeneration,
      pins: [...this._contextPinnedNodeIds],
      ...this.layoutSnapshot((node) =>
        node.type === 'status' && typeof node.data.workItemId === 'string' ? this.nodeForRead(node) : node,
      ),
    });
    const { nodes: before, ...context } = surroundings();
    return () => {
      const { nodes: after, ...nextContext } = surroundings();
      if (after.length !== before.length || !isDeepStrictEqual(context, nextContext)) return undefined;
      const moved: CanvasNodeGeometry[] = [];
      for (const [index, node] of after.entries()) {
        const previous = before[index]!;
        // A fit frame can grow under the pointer and normalize back to its original bounds on drop.
        if (node === previous || (node.type !== 'group' && isDeepStrictEqual(previous, node))) continue;
        const { id, position, size, zIndex, collapsed } = node;
        if (!isDeepStrictEqual({ ...previous, position, size, zIndex, collapsed }, node)) return undefined;
        moved.push(
          structuredClone({ id, position, size, zIndex, collapsed, geometryRevision: this.liveGeometryRevision }),
        );
      }
      return moved.length ? moved : undefined;
    };
  }

  getLayoutForPersistence(): CanvasLayout {
    return {
      tour: this.getTour(),
      viewport: structuredClone(this._viewport),
      theme: this._theme,
      nodes: Array.from(this.nodes.values(), (node) =>
        structuredClone(this.persistence.externalizeNodeDataBlobs(node)),
      ),
      edges: Array.from(this.edges.values(), (edge) => structuredClone(edge)),
      annotations: this.getAnnotations(),
    };
  }

  getTour(): Tour | undefined {
    return this._tour ? structuredClone(this._tour) : undefined;
  }

  setTour(tour: Tour | null): void {
    const previous = this.getTour();
    this._tour = tour === null ? undefined : tourSchema.parse(tour);
    const next = this.getTour();
    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordMutation({
      operationType: 'viewport',
      description: 'Updated board tour',
      forward: this.suppressed(() => this.setTour(next ?? null)),
      inverse: this.suppressed(() => this.setTour(previous ?? null)),
    });
  }

  applyUpdates(updates: CanvasNodeUpdate[], options: ApplyUpdatesOptions = {}): { applied: number; skipped: number } {
    let applied = 0;
    let skipped = 0;
    const touchedParentGroups = new Set<string>();
    const originals = new Map<string, CanvasNodeState>();
    const appliedUpdates: CanvasNodeUpdate[] = [];
    const explicitPositionUpdateIds = new Set(
      updates.filter((update) => update.position !== undefined).map((update) => update.id),
    );

    for (const update of updates) {
      const existing = this.nodes.get(update.id);
      if (!existing) {
        skipped++;
        continue;
      }
      const nextPatch: Partial<CanvasNodeState> = {};
      if (update.position && (update.position.x !== existing.position.x || update.position.y !== existing.position.y)) {
        nextPatch.position = update.position;
      }
      if (update.size && (update.size.width !== existing.size.width || update.size.height !== existing.size.height)) {
        nextPatch.size = update.size;
      }
      if (update.collapsed !== undefined && update.collapsed !== existing.collapsed) {
        nextPatch.collapsed = update.collapsed;
      }
      if (update.zIndex !== undefined && update.zIndex !== existing.zIndex) {
        nextPatch.zIndex = update.zIndex;
      }
      if (Object.keys(nextPatch).length === 0) {
        skipped++;
        continue;
      }
      if (!originals.has(update.id)) originals.set(update.id, existing);
      appliedUpdates.push({ id: update.id, ...nextPatch });
      if (existing.type === 'group' && nextPatch.position && options.skipGroupChildTranslation !== true) {
        this.translateGroupChildren(
          update.id,
          nextPatch.position.x - existing.position.x,
          nextPatch.position.y - existing.position.y,
          originals,
          explicitPositionUpdateIds,
        );
      }
      this.nodes.set(
        update.id,
        this.normalizeNode({
          ...existing,
          ...nextPatch,
        }),
      );
      const parentGroupId = existing.data.parentGroup as string | undefined;
      if (parentGroupId) {
        touchedParentGroups.add(parentGroupId);
      }
      applied++;
    }

    // Moving or resizing a grouped child re-fits the group frame, but must NOT
    // repack siblings — that would discard their explicit positions and the
    // moved child's requested coordinates. Compaction is opt-in, applied only
    // through an explicit layout (group create/add with childLayout, or arrange).
    let movesPeers = false;
    for (const groupId of touchedParentGroups) {
      if (this.recomputeParentGroupBounds(groupId, originals)) movesPeers = true;
    }

    if (applied > 0) {
      // A lone card drop that moved no peers saves only its row, like updateNode.
      const [only] = appliedUpdates;
      const isolated = applied === 1 && !movesPeers && !(this.nodes.get(only.id)?.type === 'group' && only.position);
      this.scheduleSave(isolated ? only.id : undefined);
      this.notifyChange('nodes');
      const replay = this.geometryReplay(originals);
      this.recordMutation({
        operationType: options.arrange ? 'arrange' : 'batch',
        description: options.arrange ? 'Arrange entire board' : formatBatchUpdateDescription(appliedUpdates),
        forward: this.suppressed(() => replay(false)),
        inverse: this.suppressed(() => replay(true)),
      });
    }
    return { applied, skipped };
  }

  setViewport(v: Partial<ViewportState>): void {
    const oldViewport = { ...this._viewport };
    this._viewport = { ...this._viewport, ...v };
    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordMutation({
      operationType: 'viewport',
      description: 'Updated viewport',
      forward: this.suppressed(() => this.setViewport({ ...v })),
      inverse: this.suppressed(() => {
        this._viewport = oldViewport;
        this.scheduleSave();
        this.notifyChange('nodes');
      }),
    });
  }

  get theme(): CanvasTheme {
    return this._theme;
  }

  getWorkspaceSettings(): WorkspaceSettings {
    const stored = this._db ? readMetaFromDB(this._db, 'workspace_settings') : null;
    return stored === null
      ? { ...DEFAULT_WORKSPACE_SETTINGS }
      : workspaceSettingsSchema.parse({ ...DEFAULT_WORKSPACE_SETTINGS, ...JSON.parse(stored) });
  }

  updateWorkspaceSettings(patch: Partial<WorkspaceSettings>): WorkspaceSettings {
    if (!this._db) throw new OperationError('Settings need a workspace database.', 409);
    const next = workspaceSettingsSchema.parse({
      ...this.getWorkspaceSettings(),
      ...workspaceSettingsPatchSchema.parse(patch),
    });
    writeMetaToDB(this._db, 'workspace_settings', JSON.stringify(next));
    return next;
  }

  setTheme(theme: CanvasTheme): CanvasTheme {
    const next = normalizeCanvasTheme(theme, this._theme);
    if (next === this._theme) return this._theme;
    this._theme = next;
    this.scheduleSave();
    this.notifyChange('nodes');
    return this._theme;
  }

  // ── Context pins ─────────────────────────────────────────────

  get contextPinnedNodeIds(): Set<string> {
    return new Set(this._contextPinnedNodeIds);
  }

  // ── AX state delegation (canvas-bound + timeline + host) ──────────
  // All AX state lives in `this.ax` (AxStateManager); these are byte-stable
  // delegations so SDK/HTTP/MCP keep calling canvasState.<method>(...) unchanged.
  getAxState(): PmxAxState {
    return this.ax.getAxState();
  }

  /**
   * Replace the canvas-bound AX partition from a persisted blob, normalized against
   * the current node set — the same operation snapshot restore performs internally
   * (`applyPersistedState`), exposed for the demo seed. Both restore nodes whose
   * `data.axStep.workItemId` only resolves if the work items come back with their
   * original ids, so this preserves them verbatim rather than re-creating them.
   */
  applyPersistedAxState(ax: unknown): void {
    this.ax.applyPersistedAx(ax);
    this.scheduleSave();
    this.refreshLiveWorkCards();
  }

  getAxFocus(): PmxAxFocusState {
    return this.ax.getAxFocus();
  }

  setAxFocus(nodeIds: string[], options: { source?: PmxAxSource; recordHistory?: boolean } = {}): PmxAxFocusState {
    return this.ax.setAxFocus(nodeIds, options);
  }

  clearAxFocus(): PmxAxFocusState {
    return this.ax.clearAxFocus();
  }

  // ── Work items (canvas-bound; snapshotted via getAxState blob) ────
  getWorkItems(): PmxAxWorkItem[] {
    return this.ax.getWorkItems();
  }

  getWorkItemsOnBoard(boardId: string): PmxAxWorkItem[] {
    if (boardId === this._activeBoardId) return this.getWorkItems();
    const live = this.liveBoards.get(boardId);
    if (live && live.save.dirty) return this.boardExecution.run(live, () => live.ax.getWorkItems());
    return this._db ? (loadStateFromDB(this._db, boardId)?.ax?.workItems ?? []) : [];
  }

  addWorkItem(
    input: {
      title: string;
      status?: PmxAxWorkItemStatus;
      detail?: string | null;
      nodeIds?: string[];
      agentId?: string | null;
    },
    options: { source?: PmxAxSource } = {},
  ): PmxAxWorkItem {
    return this.ax.addWorkItem(input, options);
  }

  updateWorkItem(
    id: string,
    patch: {
      title?: string;
      status?: PmxAxWorkItemStatus;
      detail?: string | null;
      nodeIds?: string[];
      agentId?: string | null;
    },
    options: { source?: PmxAxSource } = {},
  ): PmxAxWorkItem | null {
    return this.ax.updateWorkItem(id, patch, options);
  }

  /**
   * A linked node's `data.axWorkStatus` chip is a projection of the work items.
   * Re-derive every chip after any work-item change (write, ingest, undo, redo),
   * unrecorded, so one undo of a work item reverts its chips with it.
   */
  private syncWorkItemProjections(): void {
    const statusByNode = new Map<string, PmxAxWorkItemStatus>();
    for (const item of this.ax.getWorkItems()) {
      for (const nodeId of item.nodeIds) statusByNode.set(nodeId, item.status);
    }
    this.withSuppressedRecording(() => {
      for (const node of [...this.nodes.values()]) {
        if (node.type === 'status' && typeof node.data.workItemId === 'string') continue;
        const status = statusByNode.get(node.id);
        if (node.data.axWorkStatus === status) continue;
        const data = { ...node.data };
        if (status === undefined) delete data.axWorkStatus;
        else data.axWorkStatus = status;
        this.updateNode(node.id, { data });
      }
    });
    this.notifyWorkItemsChanged();
  }

  // ── Approval gates (canvas-bound) ─────────────────────────────────
  getApprovalGates(): PmxAxApprovalGate[] {
    return this.ax.getApprovalGates();
  }

  requestApproval(
    input: { title: string; detail?: string | null; action?: string | null; nodeIds?: string[]; ttlMs?: number },
    options: { source?: PmxAxSource } = {},
  ): PmxAxApprovalGate {
    return this.ax.requestApproval(input, options);
  }

  resolveApproval(
    id: string,
    decision: 'approved' | 'rejected' | 'held',
    options: { resolution?: string; source?: PmxAxSource } = {},
  ): PmxAxApprovalGate | null {
    return this.ax.resolveApproval(id, decision, options);
  }

  /** Reopen an auto-held gate with a fresh TTL. */
  reopenApproval(id: string, options: { ttlMs?: number; source?: PmxAxSource } = {}): PmxAxApprovalGate | null {
    return this.ax.reopenApproval(id, options);
  }

  // ── Review annotations (canvas-bound) ─────────────────────────────
  getReviewAnnotations(): PmxAxReviewAnnotation[] {
    return this.ax.getReviewAnnotations();
  }

  addReviewAnnotation(
    input: {
      body: string;
      kind?: PmxAxReviewKind;
      severity?: PmxAxReviewSeverity;
      anchorType?: PmxAxReviewAnchorType;
      nodeId?: string | null;
      file?: string | null;
      region?: PmxAxReviewRegion | null;
      author?: string | null;
    },
    options: { source?: PmxAxSource } = {},
  ): PmxAxReviewAnnotation | null {
    return this.ax.addReviewAnnotation(input, options);
  }

  updateReviewAnnotation(
    id: string,
    patch: { body?: string; status?: PmxAxReviewStatus; severity?: PmxAxReviewSeverity; kind?: PmxAxReviewKind },
    options: { source?: PmxAxSource } = {},
  ): PmxAxReviewAnnotation | null {
    return this.ax.updateReviewAnnotation(id, patch, options);
  }

  // ── Host capability (own table; reported by adapters) ─────────────
  getHostCapability(): PmxAxHostCapability | null {
    return this.ax.getHostCapability();
  }

  getElicitations(): PmxAxElicitation[] {
    return this.ax.getElicitations();
  }

  requestElicitation(input: PmxAxElicitationInput, options: { source?: PmxAxSource } = {}): PmxAxElicitation {
    return this.ax.requestElicitation(input, options);
  }

  respondElicitation(
    id: string,
    response: Record<string, unknown>,
    options: { source?: PmxAxSource } = {},
  ): PmxAxElicitation | null {
    return this.ax.respondElicitation(id, response, options);
  }

  getModeRequests(): PmxAxModeRequest[] {
    return this.ax.getModeRequests();
  }

  requestMode(
    input: { mode: PmxAxMode; reason?: string | null; nodeIds?: string[] },
    options: { source?: PmxAxSource } = {},
  ): PmxAxModeRequest {
    return this.ax.requestMode(input, options);
  }

  resolveModeRequest(
    id: string,
    decision: 'approved' | 'rejected',
    options: { resolution?: string; source?: PmxAxSource } = {},
  ): PmxAxModeRequest | null {
    return this.ax.resolveModeRequest(id, decision, options);
  }

  // ── Single-item AX readers (canvas-bound; for the blocking-wait endpoints) ──
  getApproval(id: string): PmxAxApprovalGate | null {
    return this.ax.getApproval(id);
  }

  getElicitation(id: string): PmxAxElicitation | null {
    return this.ax.getElicitation(id);
  }

  getModeRequest(id: string): PmxAxModeRequest | null {
    return this.ax.getModeRequest(id);
  }

  getCommandRegistry(): PmxAxCommandDescriptor[] {
    return this.ax.getCommandRegistry();
  }

  /** Invoke a registry-gated PMX command intent — records a timeline event (no execution). */
  invokeCommand(
    name: string,
    args: Record<string, unknown> | null = null,
    options: { source?: PmxAxSource } = {},
  ): PmxAxEvent | null {
    return this.ax.invokeCommand(name, args, options);
  }

  getPolicy(): PmxAxPolicy {
    return this.ax.getPolicy();
  }

  /** Merge a declarative tool/prompt policy patch (canvas-bound, snapshotted). */
  setPolicy(
    patch: {
      tools?: Partial<PmxAxPolicy['tools']>;
      prompt?: Partial<PmxAxPolicy['prompt']>;
      scope?: { nodeIds: string[]; padding?: number } | null;
    },
    options: { source?: PmxAxSource } = {},
  ): PmxAxPolicy {
    return this.ax.setPolicy(patch, options);
  }

  setHostCapability(input: unknown, options: { source?: PmxAxSource } = {}): PmxAxHostCapability {
    return this.ax.setHostCapability(input, options);
  }

  // ── Timeline (DB-direct; NOT in _axState; NOT history-recorded) ───
  recordAxEvent(
    input: {
      kind: PmxAxEventKind;
      summary: string;
      detail?: string | null;
      nodeIds?: string[];
      data?: Record<string, unknown> | null;
    },
    options: { source?: PmxAxSource; agentId?: string | null } = {},
  ): PmxAxEvent {
    return this.ax.recordAxEvent(input, options);
  }

  addEvidence(
    input: {
      kind: PmxAxEvidenceKind;
      title: string;
      body?: string | null;
      ref?: string | null;
      nodeIds?: string[];
      data?: Record<string, unknown> | null;
    },
    options: { source?: PmxAxSource } = {},
  ): PmxAxEvidence {
    return this.ax.addEvidence(input, options);
  }

  recordSteeringMessage(
    message: string,
    options: { source?: PmxAxSource; agentId?: string | null; target?: string | null } = {},
  ): PmxAxSteeringMessage {
    return this.ax.recordSteeringMessage(message, options);
  }

  markSteeringDelivered(id: string, consumer?: string | null): boolean {
    return this.ax.markSteeringDelivered(id, consumer);
  }

  ingestActivity(
    input: {
      kind: PmxAxActivityKind;
      title: string;
      summary?: string | null;
      outcome?: 'success' | 'failure';
      ref?: string | null;
      nodeIds?: string[];
      data?: Record<string, unknown> | null;
      reactions?: {
        workItem?: false | { status?: PmxAxWorkItemStatus; detail?: string | null };
        evidence?: false | { kind?: PmxAxEvidenceKind; body?: string | null };
        review?:
          | false
          | {
              severity?: PmxAxReviewSeverity;
              kind?: PmxAxReviewKind;
              anchorType?: PmxAxReviewAnchorType;
              nodeId?: string | null;
            };
      };
    },
    options: { source?: PmxAxSource } = {},
  ): {
    event: PmxAxEvent;
    workItem: PmxAxWorkItem | null;
    evidence: PmxAxEvidence | null;
    review: PmxAxReviewAnnotation | null;
  } {
    return this.ax.ingestActivity(input, options);
  }

  getAxEvents(q: AxTimelineQuery = {}): PmxAxEvent[] {
    return this.ax.getAxEvents(q);
  }

  getAxEvidence(q: AxTimelineQuery = {}): PmxAxEvidence[] {
    return this.ax.getAxEvidence(q);
  }

  getAxSteering(q: AxTimelineQuery & { onlyPending?: boolean } = {}): PmxAxSteeringMessage[] {
    return this.ax.getAxSteering(q);
  }

  getPendingSteering(
    options: { consumer?: string; limit?: number; addressedOnly?: boolean; offset?: number } = {},
  ): PmxAxSteeringMessage[] {
    return this.ax.getPendingSteering(options);
  }

  getPendingSteeringForContext(
    options: { consumer?: string; limit?: number; addressedOnly?: boolean; offset?: number } = {},
  ): PmxAxSteeringMessage[] {
    return this.ax.getPendingSteeringForContext(options);
  }

  getPendingSteeringCount(consumer?: string): number {
    return this.ax.getPendingSteeringCount(consumer);
  }

  getAxTimelineSummary(): PmxAxTimelineSummary {
    return this.ax.getAxTimelineSummary();
  }

  /** Records one agent context read (diagnostics; never notifies, so a read cannot trigger reads). */
  recordContextRead(input: ContextReadInput, boardId: string | null = this._activeBoardId): ContextRead | null {
    if (!this._db) return null;
    try {
      // A graph read may mark an inactive target seen while its outgoing source
      // edges are still debounced in memory. Never book seen before the source.
      if (this.boardState.save.dirty) this.flushToDisk();
      const { readNodes, seenLinks } = this.readRevisions(input, boardId);
      const read = appendContextReadToDB(this._db, input, boardId, readNodes, seenLinks);
      for (const listener of [...this.contextReadListeners]) {
        try {
          listener(boardId, read);
        } catch (error) {
          logCanvasStateWarning('context-read listener failed', error, { boardId });
        }
      }
      return read;
    } catch (error) {
      // Explicit receipts need a distinguishable outcome, not best-effort diagnostics.
      if (input.deliveryId) throw error;
      logCanvasStateWarning('record context read failed', error);
      return null;
    }
  }

  /**
   * The delivered ids that are nodes on the read board: those read in full with
   * their content revision now, and every one that arrived (summaries included)
   * with its links revision now.
   */
  private readRevisions(
    input: ContextReadInput,
    boardId: string | null,
  ): { readNodes: Record<string, number>; seenLinks: Record<string, number> } {
    const readIds = input.readNodeIds ?? input.deliveredNodeIds;
    const seenIds = input.seenNodeIds ?? readIds;
    if (!boardId || (readIds.length === 0 && seenIds.length === 0)) return { readNodes: {}, seenLinks: {} };
    const nodes =
      boardId === this._activeBoardId ? [...this.nodes.values()] : (this.readBoard(boardId, false)?.state.nodes ?? []);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const readNodes: Record<string, number> = {};
    for (const id of readIds) {
      const node = byId.get(id);
      if (node) readNodes[id] = node.contentRevision ?? 0;
    }
    const seenLinks: Record<string, number> = {};
    for (const id of seenIds) {
      const node = byId.get(id);
      if (!node) continue;
      const revision = input.seenLinkRevisions ? input.seenLinkRevisions[id] : (node.linksRevision ?? 0);
      if (revision !== undefined && Number.isSafeInteger(revision) && revision >= 0)
        seenLinks[id] = Math.min(revision, node.linksRevision ?? 0);
    }
    return { readNodes, seenLinks };
  }

  /** Per node on a board, the newest links revision an agent read carried. */
  getSeenLinks(boardId: string | null = this._activeBoardId): Record<string, number> {
    if (!this._db || !boardId) return {};
    return loadSeenLinksFromDB(this._db, boardId);
  }

  /** Per node on a board, the latest agent read that delivered its content. */
  getNodeReadStatus(boardId: string | null = this._activeBoardId): NodeReadStatus[] {
    if (!this._db || !boardId) return [];
    return loadNodeReadStatusFromDB(this._db, boardId);
  }

  /** The latest agent read on a board, of any kind, or null. */
  getBoardLastRead(boardId: string | null = this._activeBoardId): { lastReadAt: string; lastReadBy: string } | null {
    if (!this._db || !boardId) return null;
    return loadBoardLastReadFromDB(this._db, boardId);
  }

  /** Nodes on a board whose content an agent read at or after `since` (ISO). */
  getReadNodeIdsSince(boardId: string | null, since: string): string[] {
    if (!this._db || !boardId) return [];
    return loadReadNodeIdsSince(this._db, boardId, since);
  }

  getContextReads(limit?: number): { reads: ContextRead[]; summary: ContextReadConsumerSummary[] } {
    return this._db ? loadContextReadsFromDB(this._db, limit) : { reads: [], summary: [] };
  }

  getAxTimeline(q: AxTimelineQuery = {}): {
    events: PmxAxEvent[];
    evidence: PmxAxEvidence[];
    steering: PmxAxSteeringMessage[];
    summary: PmxAxTimelineSummary;
  } {
    return this.ax.getAxTimeline(q);
  }

  /**
   * Replace the pin set. Newly pinned nodes are attributed to the current
   * actor (with `reason` when given); pins that stay keep their attribution.
   * `restore` re-applies saved attribution, so undo does not re-attribute.
   */
  setContextPins(nodeIds: string[], options: { reason?: string; restore?: Map<string, ContextPinMeta> } = {}): void {
    const oldPins = Array.from(this._contextPinnedNodeIds);
    const oldMeta = new Map(this._contextPinMeta);
    const pinnedAt = new Date().toISOString();
    this._contextPinnedNodeIds.clear();
    for (const id of nodeIds) {
      if (!this.nodes.has(id)) continue;
      this._contextPinnedNodeIds.add(id);
      const meta =
        options.restore?.get(id) ??
        (oldPins.includes(id) ? oldMeta.get(id) : undefined) ??
        (oldPins.includes(id)
          ? undefined
          : { pinnedBy: currentActor(), pinnedAt, ...(options.reason ? { reason: options.reason } : {}) });
      if (meta) this._contextPinMeta.set(id, meta);
    }
    for (const id of [...this._contextPinMeta.keys()]) {
      if (!this._contextPinnedNodeIds.has(id)) this._contextPinMeta.delete(id);
    }
    const newMeta = new Map(this._contextPinMeta);
    this.scheduleSave();
    this.notifyChange('pins');
    this.recordMutation({
      operationType: 'setPins',
      description: `Set context pins (${this._contextPinnedNodeIds.size} nodes)`,
      forward: this.suppressed(() => this.setContextPins([...nodeIds], { restore: newMeta })),
      inverse: this.suppressed(() => this.setContextPins(oldPins, { restore: oldMeta })),
    });
  }

  /** Who pinned each current pin, when and why (pins with an unknown pinner are absent). */
  getContextPinMeta(): Record<string, ContextPinMeta> {
    return this.pinMetaRecord();
  }

  private pinMetaRecord(): Record<string, ContextPinMeta> {
    const record: Record<string, ContextPinMeta> = {};
    for (const id of this._contextPinnedNodeIds) {
      const meta = this._contextPinMeta.get(id);
      if (meta) record[id] = structuredClone(meta);
    }
    return record;
  }

  clearContextPins(): void {
    this._contextPinMeta.clear();
    this._contextPinnedNodeIds.clear();
    this.scheduleSave();
    this.notifyChange('pins');
  }

  groupMemberIds(groupId: string): string[] {
    const ids: string[] = [];
    for (const node of this.nodes.values()) if (node.data.parentGroup === groupId) ids.push(node.id);
    return ids;
  }

  /** Move child nodes into a group. Sets data.parentGroup on children and data.children on the group. */
  groupNodes(groupId: string, childIds: string[], options: GroupNodesOptions = {}): boolean {
    const group = this.nodes.get(groupId);
    if (!group || group.type !== 'group') return false;

    const validIds: string[] = [];
    for (const id of childIds) {
      const child = this.nodes.get(id);
      if (child && id !== groupId) validIds.push(id);
    }
    if (validIds.length === 0 && !options.replace) return false;

    const oldChildren = ((group.data.children as string[]) ?? []).slice();
    const merged = [...new Set(options.replace ? validIds : [...oldChildren, ...validIds])];

    // Keep both sides of each membership in the same history entry.
    const oldParents = new Map<string, string | undefined>();
    const frames = new Map([[groupId, group]]);
    for (const id of validIds) {
      const child = this.nodes.get(id)!;
      const parentId = child.data.parentGroup as string | undefined;
      oldParents.set(id, parentId);
      const parent = parentId && this.nodes.get(parentId);
      if (parent && parent.type === 'group') frames.set(parent.id, parent);
    }

    if (options.replace) {
      for (const id of this.groupMemberIds(groupId)) {
        if (oldParents.has(id)) continue;
        const child = this.nodes.get(id)!;
        oldParents.set(id, groupId);
        const data = { ...child.data };
        delete data.parentGroup;
        this.setSemanticNode({ ...child, data });
      }
    }
    for (const frameId of frames.keys()) {
      const frame = this.nodes.get(frameId)!;
      const children =
        frame.id === groupId ? merged : ((frame.data.children as string[]) ?? []).filter((id) => !oldParents.has(id));
      this.setSemanticNode({ ...frame, data: { ...frame.data, children } });
    }
    for (const id of validIds) {
      const child = this.nodes.get(id)!;
      this.setSemanticNode({ ...child, data: { ...child.data, parentGroup: groupId } });
    }
    for (const id of frames.keys()) if (id !== groupId) this.recomputeParentGroupBounds(id);
    const moves = new Set(options.preservePositions ? undefined : this.compactGroupChildren(groupId, options.layout));
    if (!options.keepGroupFrame) this.recomputeParentGroupBounds(groupId);

    const replay = (undo: boolean) => {
      // Swap memberships on each replay. An empty frame has no children to derive
      // bounds from, so keep its latest geometry before fitting it around cards.
      for (const [id, previous] of frames) {
        const frame = this.nodes.get(id);
        if (!frame) continue;
        frames.set(id, frame);
        const children = previous.data.children as string[] | undefined;
        const restoreEmpty =
          !children?.length && (frame.data.children as string[])?.length && frame.data.frameMode !== 'manual';
        this.setSemanticNode({
          ...frame,
          ...(restoreEmpty ? { position: previous.position, size: previous.size } : {}),
          data: { ...frame.data, children },
        });
      }
      for (const [id, parent] of oldParents) {
        const child = this.nodes.get(id);
        if (!child) continue;
        oldParents.set(id, child.data.parentGroup as string | undefined);
        const data = { ...child.data };
        if (parent) data.parentGroup = parent;
        else delete data.parentGroup;
        this.setSemanticNode({ ...child, data });
      }
      // A drag can skip history. Never reapply a move the opposite direction left alone.
      for (const move of moves) {
        const { id, before, after } = move;
        const child = this.nodes.get(id);
        const expected = undo ? after : before;
        if (child && child.position.x === expected.x && child.position.y === expected.y) {
          this.nodes.set(id, { ...child, position: undo ? before : after });
        } else {
          moves.delete(move);
        }
      }
      for (const id of frames.keys()) {
        const data = this.nodes.get(id)?.data;
        if (!data) continue;
        if ((data.children as string[])?.length) this.recomputeParentGroupBounds(id);
        else if (typeof data.parentGroup === 'string') this.recomputeParentGroupBounds(data.parentGroup);
      }
      this.scheduleSave();
      this.notifyChange('nodes');
    };
    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordMutation({
      operationType: 'groupNodes',
      description: `Grouped ${validIds.length} nodes into "${(group.data.title as string) ?? groupId}"`,
      forward: this.suppressed(() => replay(false)),
      inverse: this.suppressed(() => replay(true)),
    });
    return true;
  }

  /**
   * Ungroup = dissolve: the children become independent nodes (members of the
   * enclosing group when nested) and the frame is removed, in one undo step.
   * Delegates to `removeNode` so the human's Ungroup and the agent's
   * `group.remove` are the same operation. False when `groupId` is not a group.
   */
  ungroupNodes(groupId: string): boolean {
    const group = this.nodes.get(groupId);
    if (!group || group.type !== 'group') return false;
    this.removeNode(groupId);
    return true;
  }

  /**
   * Internal membership step: release every child but keep the frame (the
   * first half of "set this group's children to …"). Not an ungroup — a
   * human or agent ungroup dissolves the frame (`ungroupNodes`).
   */
  releaseGroupChildren(groupId: string): boolean {
    const group = this.nodes.get(groupId);
    if (!group || group.type !== 'group') return false;

    const childIds = (group.data.children as string[]) ?? [];
    if (childIds.length === 0) return false;

    const snapshot = childIds.slice();

    this.setSemanticNode({ ...group, data: { ...group.data, children: [] } });
    for (const id of childIds) {
      const child = this.nodes.get(id);
      if (!child) continue;
      const d = { ...child.data };
      delete d.parentGroup;
      this.setSemanticNode({ ...child, data: d });
    }

    this.scheduleSave();
    this.notifyChange('nodes');
    this.recordMutation({
      operationType: 'releaseGroupChildren',
      description: `Released ${childIds.length} nodes from "${(group.data.title as string) ?? groupId}"`,
      forward: this.suppressed(() => this.releaseGroupChildren(groupId)),
      inverse: this.suppressed(() => this.groupNodes(groupId, snapshot)),
    });
    return true;
  }

  clear(): void {
    const oldTour = this.getTour();
    this._tour = undefined;
    const oldNodes = Array.from(this.nodes.values()).map((n) => structuredClone(n));
    const oldEdges = Array.from(this.edges.values()).map((e) => structuredClone(e));
    const oldAnnotations = Array.from(this.annotations.values()).map((annotation) => structuredClone(annotation));
    const oldPins = Array.from(this._contextPinnedNodeIds);
    const oldAxState = this.getAxState();
    const oldViewport = { ...this._viewport };
    for (const edge of oldEdges) this.touchRelations(edge);
    for (const node of oldNodes) {
      this.touchWikiRelations(node, undefined);
      this.invalidateIncomingRelations(node.id);
      this.recordDeletion(node.id);
    }
    this.nodes.clear();
    this.edges.clear();
    this.annotations.clear();
    this._contextPinnedNodeIds.clear();
    this._contextPinMeta.clear();
    // Clears canvas-bound AX state (focus, work items, approvals, review annotations).
    // Timeline tables (ax_events/ax_evidence/ax_steering) and host capability are
    // deliberately retained per the AX state-partition policy.
    this.ax.resetCanvasBound();
    this._viewport = { x: 0, y: 0, scale: 1 };
    this.scheduleSave();
    this.notifyChange('nodes');
    this.notifyChange('pins');
    this.notifyChange('ax');
    this.recordMutation({
      operationType: 'clear',
      description: `Cleared canvas (was ${oldNodes.length} nodes, ${oldEdges.length} edges)`,
      forward: this.suppressed(() => this.clear()),
      inverse: this.suppressed(() => {
        for (const n of oldNodes)
          this.addNode(structuredClone(n), n.type === 'markdown' ? wikiLinksFromData(n.data) : undefined);
        for (const e of oldEdges) this.addEdge(structuredClone(e));
        for (const annotation of oldAnnotations) this.addAnnotation(structuredClone(annotation));
        this.setContextPins(oldPins);
        this.setTour(oldTour ?? null);
        this.ax.applyPersistedAx(oldAxState);
        this.setViewport(oldViewport);
        this.notifyChange('ax');
      }),
    });
  }
}

// Module-level singleton — safe because Bun is single-threaded and this
// module is imported once per process. Agent tools and the HTTP server share
// the same instance; no locking needed.
export const boardCatalogEpoch = randomUUID();
export const canvasState = new CanvasStateManager();
