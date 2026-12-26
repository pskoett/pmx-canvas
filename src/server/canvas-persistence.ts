import { createHash } from 'node:crypto';
import type { Tour } from '../shared/tour.js';
import { copyFileSync, existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { basename, isAbsolute, join, dirname, relative } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  openCanvasDb,
  journalWriteError,
  saveStateToDB,
  saveNodeEditToDB,
  writeBlobToDB,
  readBlobFromDB,
  checkpointCanvasDb,
  getActiveBoardIdFromDB,
  readThemeFromDB,
  saveThemeToDB,
  finalizeCanvasDbForClose,
  type ContextPinMeta,
  type PersistedCanvasState,
  type CanvasTheme,
} from './canvas-db.js';
import type { AxStateManager } from './ax-state-manager.js';
import {
  PMX_CANVAS_DIR,
  type CanvasNodeState,
  type CanvasAnnotation,
  type CanvasEdge,
  type PersistedBlobRef,
  type ViewportState,
  type NodeDeletionTombstone,
} from './canvas-types.js';
function logCanvasStateWarning(action: string, error: unknown, details?: Record<string, unknown>): void {
  console.warn(`[canvas-state] ${action}`, { error, ...(details ?? {}) });
}
const DB_FILENAME = 'canvas.db';
const BLOBS_SUBDIR = 'blobs';
const SAVE_DEBOUNCE_MS = 500;
const BLOB_JSON_THRESHOLD_BYTES = Number(process.env.PMX_CANVAS_BLOB_THRESHOLD_BYTES ?? '2048');
const BLOB_DATA_FIELDS = new Set([
  'html',
  'toolInput',
  'toolResult',
  'toolDefinition',
  'resourceMeta',
  'appModelContext',
  'appCheckpoint',
]);
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isPersistedBlobRef(value: unknown): value is PersistedBlobRef {
  return (
    isRecord(value) &&
    value.__pmxCanvasBlob === 'v1' &&
    typeof value.path === 'string' &&
    typeof value.sha256 === 'string' &&
    value.encoding === 'json+gzip' &&
    typeof value.bytes === 'number' &&
    typeof value.jsonBytes === 'number'
  );
}

export class BoardSave {
  private timer: ReturnType<typeof setTimeout> | null = null;
  // Loading a board can normalize nodes and restart expired approval gates.
  // Only a successful full save establishes a baseline for isolated edits.
  reconciled = false;
  isolatedNodeId?: string;
  error: { message: string; at: string } | null = null;
  get pending() {
    return this.timer !== null;
  }
  get dirty() {
    return this.pending || !!this.error;
  }
  cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.isolatedNodeId = undefined;
  }
  schedule(save: (isolatedNodeId?: string) => void, editedNodeId?: string) {
    // Any pending write or failed commit requires reconciliation of the entire board.
    const isolated = this.reconciled && !this.dirty;
    this.reconciled = false;
    this.cancel();
    if (isolated) this.isolatedNodeId = editedNodeId;
    this.timer = setTimeout(() => {
      const nodeId = this.isolatedNodeId;
      this.cancel();
      save(nodeId);
    }, SAVE_DEBOUNCE_MS);
  }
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
export function applyPersistedState(
  board: LiveBoardState,
  state: PersistedCanvasState,
  nodes: CanvasNodeState[],
  restartExpiredGates: boolean,
) {
  board.tour = state.tour ? structuredClone(state.tour) : undefined;
  board.nodes.clear();
  board.edges.clear();
  board.annotations.clear();
  board.contextPinnedNodeIds.clear();
  board.contextPinMeta.clear();
  board.ax.resetCanvasBound();
  board.save.reconciled = false;
  board.save.isolatedNodeId = undefined;
  board.storageVersion = state.storageVersion ?? 0;
  board.contentRevision = state.revisionState?.revision ?? 0;
  board.revisionFloor = state.revisionState?.floor ?? 0;
  board.deletionTombstones = structuredClone(state.revisionState?.tombstones ?? []);

  board.viewport = {
    x: state.viewport?.x ?? 0,
    y: state.viewport?.y ?? 0,
    scale: state.viewport?.scale ?? 1,
  };

  for (const node of nodes) board.nodes.set(node.id, node);
  if (Array.isArray(state.edges)) {
    for (const edge of state.edges) {
      if (edge?.id) board.edges.set(edge.id, structuredClone(edge));
    }
  }
  if (Array.isArray(state.annotations)) {
    for (const annotation of state.annotations) {
      if (annotation?.id) board.annotations.set(annotation.id, structuredClone(annotation));
    }
  }
  if (Array.isArray(state.contextPins)) {
    for (const pinId of state.contextPins) {
      if (!board.nodes.has(pinId)) continue;
      board.contextPinnedNodeIds.add(pinId);
      const meta = state.contextPinMeta?.[pinId];
      if (meta) board.contextPinMeta.set(pinId, structuredClone(meta));
    }
  }
  board.ax.applyPersistedAx(state.ax, restartExpiredGates);
}

export class CanvasPersistence {
  workspaceRoot = process.cwd();
  // ── Persistence ────────────────────────────────────────────
  db: import('bun:sqlite').Database | null = null;
  private dbPath: string | null = null;
  /** Set when the workspace database could not be opened: the canvas then runs memory-only. */
  private dbOpenError: { message: string; at: string } | null = null;
  open(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;

    // Determine DB path. PMX_CANVAS_DB_PATH wins; PMX_CANVAS_STATE_FILE is
    // honored only as a legacy alias when it points at a `.db` file.
    const dbOverride = (process.env.PMX_CANVAS_DB_PATH ?? '').trim();
    const stateFileOverride = (process.env.PMX_CANVAS_STATE_FILE ?? '').trim();
    let dbPath: string;
    if (dbOverride) {
      dbPath = dbOverride;
    } else if (stateFileOverride && stateFileOverride.endsWith('.db')) {
      dbPath = stateFileOverride;
    } else {
      dbPath = join(workspaceRoot, PMX_CANVAS_DIR, DB_FILENAME);
    }
    if (stateFileOverride && !stateFileOverride.endsWith('.db')) {
      logCanvasStateWarning(
        'PMX_CANVAS_STATE_FILE ignored',
        'legacy JSON state files are no longer supported as of 0.4.0 — use PMX_CANVAS_DB_PATH',
        { stateFileOverride },
      );
    }

    // Legacy pre-0.2 formats (`.pmx-canvas/state.json`, `.pmx-canvas.json`,
    // `.pmx-canvas-snapshots/`, loose blob files) are no longer imported as of
    // 0.4.0 — the one-shot boot migration that copied them into SQLite and
    // renamed the originals to `.bak` was retired.
    this.dbOpenError = null;
    try {
      this.db = openCanvasDb(dbPath, { migratedBoardName: basename(workspaceRoot) || 'Board' });
      this.dbPath = dbPath;
    } catch (error) {
      this.dbOpenError = {
        message: `Canvas database could not be opened; changes are not being saved: ${error instanceof Error ? error.message : String(error)}`,
        at: new Date().toISOString(),
      };
      logCanvasStateWarning('open canvas database failed', error, { dbPath });
    }
  }
  private get blobsDir(): string | null {
    if (!this.workspaceRoot) return null;
    return join(this.workspaceRoot, PMX_CANVAS_DIR, BLOBS_SUBDIR);
  }

  private relativeBlobPath(filePath: string): string {
    const base = join(this.workspaceRoot, PMX_CANVAS_DIR);
    const rel = relative(base, filePath);
    return rel || filePath;
  }

  private resolveBlobPath(ref: PersistedBlobRef): string | null {
    if (isAbsolute(ref.path)) return null;
    const base = join(this.workspaceRoot, PMX_CANVAS_DIR);
    const resolved = join(base, ref.path);
    const rel = relative(base, resolved);
    if (rel === '' || rel.startsWith('..') || rel === '..' || isAbsolute(rel)) return null;
    return resolved;
  }

  private writeBlobValue(value: unknown): PersistedBlobRef | null {
    const json = JSON.stringify(value);
    if (typeof json !== 'string') return null;
    const jsonBytes = Buffer.byteLength(json);
    if (jsonBytes < BLOB_JSON_THRESHOLD_BYTES) return null;
    const sha256 = createHash('sha256').update(json).digest('hex');

    // Write to SQLite if DB is available
    if (this.db) {
      try {
        const bytes = writeBlobToDB(this.db, sha256, json);
        return {
          __pmxCanvasBlob: 'v1',
          path: `blobs/${sha256}`,
          sha256,
          encoding: 'json+gzip',
          bytes,
          jsonBytes,
        };
      } catch (error) {
        logCanvasStateWarning('write blob to db failed', error, { sha256 });
        return null;
      }
    }

    // Fallback to filesystem (for when DB is not yet initialized)
    const dir = this.blobsDir;
    if (!dir) return null;
    const prefix = sha256.slice(0, 2);
    const filePath = join(dir, prefix, `${sha256}.json.gz`);
    try {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      if (!existsSync(dirname(filePath))) mkdirSync(dirname(filePath), { recursive: true });
      const compressed = gzipSync(json);
      if (!existsSync(filePath)) writeFileSync(filePath, compressed);
      return {
        __pmxCanvasBlob: 'v1',
        path: this.relativeBlobPath(filePath),
        sha256,
        encoding: 'json+gzip',
        bytes: compressed.byteLength,
        jsonBytes,
      };
    } catch (error) {
      logCanvasStateWarning('write blob failed', error, { filePath });
      return null;
    }
  }

  private readBlobValue(ref: PersistedBlobRef): unknown {
    // Try SQLite first
    if (this.db) {
      try {
        const json = readBlobFromDB(this.db, ref.sha256);
        if (json) {
          const sha256 = createHash('sha256').update(json).digest('hex');
          if (sha256 !== ref.sha256) {
            logCanvasStateWarning('blob checksum mismatch (db)', 'checksum mismatch', { sha256: ref.sha256 });
            return ref;
          }
          return JSON.parse(json) as unknown;
        }
      } catch (error) {
        logCanvasStateWarning('read blob from db failed', error, { sha256: ref.sha256 });
      }
    }

    // Fallback to filesystem (legacy on-disk blobs are still readable in place)
    const filePath = this.resolveBlobPath(ref);
    if (!filePath) return ref;
    try {
      const compressed = readFileSync(filePath);
      const json = gunzipSync(compressed).toString('utf-8');
      const sha256 = createHash('sha256').update(json).digest('hex');
      if (sha256 !== ref.sha256) {
        logCanvasStateWarning('blob checksum mismatch', 'checksum mismatch', { filePath });
        return ref;
      }
      return JSON.parse(json) as unknown;
    } catch (error) {
      logCanvasStateWarning('read blob failed', error, { filePath });
      return ref;
    }
  }

  externalizeNodeDataBlobs(node: CanvasNodeState): CanvasNodeState {
    if (node.type !== 'mcp-app' && node.type !== 'html') return node;
    let changed = false;
    const data = { ...node.data };
    for (const [key, value] of Object.entries(data)) {
      if (!BLOB_DATA_FIELDS.has(key) || isPersistedBlobRef(value)) continue;
      const ref = this.writeBlobValue(value);
      if (!ref) continue;
      data[key] = ref;
      changed = true;
    }
    return changed ? { ...node, data } : node;
  }

  resolveNodeDataBlobs(node: CanvasNodeState): CanvasNodeState {
    if (node.type !== 'mcp-app' && node.type !== 'html') return node;
    let changed = false;
    const data = { ...node.data };
    for (const [key, value] of Object.entries(data)) {
      if (!BLOB_DATA_FIELDS.has(key) || !isPersistedBlobRef(value)) continue;
      data[key] = this.readBlobValue(value);
      changed = true;
    }
    return changed ? { ...node, data } : node;
  }

  isBlobReference(value: unknown): value is PersistedBlobRef {
    return isPersistedBlobRef(value);
  }

  resolveBlobReference(value: unknown): unknown {
    return isPersistedBlobRef(value) ? this.readBlobValue(value) : value;
  }

  externalizePersistedStateBlobs<T extends PersistedCanvasState>(state: T): T {
    return {
      ...state,
      nodes: Array.isArray(state.nodes) ? state.nodes.map((node) => this.externalizeNodeDataBlobs(node)) : [],
    };
  }
  /** A consistent copy of the whole library, safe while the server runs. */
  backupDatabaseTo(path: string, flush: () => void): void {
    if (!this.db) throw new Error('No workspace database to back up.');
    flush();
    this.db.run('VACUUM INTO ?', [path]);
  }
  /**
   * Replace the library with `file`: the current file is kept beside it as
   * `<db>.before-restore`, then the restored file opens (migrating an older
   * layout) on the board it had open last.
   */
  replaceDatabase(
    file: string,
    workspace: {
      flushToDisk(): void;
      close(): void;
      setWorkspaceRoot(root: string): void;
      loadFromDisk(options: { clearExisting: boolean }): boolean;
    },
  ): void {
    const dbPath = this.databasePath;
    if (!dbPath) throw new Error('No workspace database to restore into.');
    const root = this.workspaceRoot;
    const recoveryPath = `${dbPath}.before-restore`;
    const stagedPath = `${dbPath}.restore-${process.pid}-${Date.now()}`;
    workspace.flushToDisk();
    copyFileSync(file, stagedPath);
    let closed = false;
    let recoveryReady = false;
    try {
      workspace.close();
      closed = true;
      copyFileSync(dbPath, recoveryPath);
      recoveryReady = true;
      for (const suffix of ['-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
      copyFileSync(stagedPath, dbPath);
      workspace.setWorkspaceRoot(root);
      if (!this.db) throw new Error('Could not open the restored database.');
      const expectedBoard = getActiveBoardIdFromDB(this.db);
      const loaded = workspace.loadFromDisk({ clearExisting: true });
      if (expectedBoard && !loaded) throw new Error('Could not load the restored board.');
    } catch (error) {
      if (closed) {
        workspace.close();
        if (recoveryReady) {
          for (const suffix of ['-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
          copyFileSync(recoveryPath, dbPath);
        }
        workspace.setWorkspaceRoot(root);
        workspace.loadFromDisk({ clearExisting: true });
      }
      throw error;
    } finally {
      rmSync(stagedPath, { force: true });
    }
  }
  persistedState(
    board: LiveBoardState,
    theme: CanvasTheme,
    pinMeta: Record<string, ContextPinMeta>,
    revisionState: PersistedCanvasState['revisionState'],
    externalize: boolean,
  ): PersistedCanvasState {
    const state: PersistedCanvasState = {
      storageVersion: board.storageVersion,
      version: 1,
      theme,
      tour: board.tour,
      viewport: board.viewport,
      nodes: Array.from(board.nodes.values()),
      edges: Array.from(board.edges.values()),
      annotations: Array.from(board.annotations.values()),
      contextPins: Array.from(board.contextPinnedNodeIds),
      contextPinMeta: pinMeta,
      ax: board.ax.getAxState(),
      revisionState,
    };
    return externalize ? this.externalizePersistedStateBlobs(state) : state;
  }
  /** Write current state to SQLite immediately. */
  save(
    board: LiveBoardState,
    theme: CanvasTheme,
    boardForSave: () => string | null,
    snapshot: () => PersistedCanvasState,
    edit?: { node: CanvasNodeState; revision: NonNullable<PersistedCanvasState['revisionState']> },
  ): boolean {
    const db = this.db;
    if (!db) return false;
    try {
      const boardId = boardForSave();
      if (!boardId) {
        saveThemeToDB(db, theme);
        board.save.error = null;
        return true;
      }
      // An isolated edit on a reconciled board writes only its row, as withLocalSaves does.
      board.storageVersion = edit
        ? db
            .transaction(() =>
              saveNodeEditToDB(
                db,
                boardId,
                board.storageVersion,
                this.externalizeNodeDataBlobs(edit.node),
                edit.revision,
              ),
            )
            .immediate()
        : saveStateToDB(db, boardId, snapshot());
      board.save.reconciled = true;
      board.save.error = null;
      return true;
    } catch (error) {
      // Persistence failures are otherwise warn-and-continue (the canvas keeps
      // working from memory) — record the failure so /health can report a
      // degraded persistence state instead of silently losing durability (M4).
      board.save.error = {
        message: error instanceof Error ? error.message : String(error),
        at: new Date().toISOString(),
      };
      logCanvasStateWarning('save state to sqlite failed', error, {});
      return false;
    }
  }
  /** Health view of state persistence: not ok while the database is unopened or the last save failed. */
  health(boards: LiveBoardState[]): { ok: boolean; lastError: { message: string; at: string } | null } {
    const lastError =
      this.dbOpenError ??
      (this.db && journalWriteError(this.db)) ??
      boards.find((board) => board.save.error)?.save.error ??
      null;
    return { ok: lastError === null, lastError };
  }
  /** The SQLite file holding every board, or null without a workspace database. */
  get databasePath(): string | null {
    return this.db ? this.dbPath : null;
  }
  loadFromDisk(
    loadBoard: (id: string) => boolean,
    setTheme: (theme: CanvasTheme | undefined) => void,
    clear?: () => void,
  ) {
    if (this.db) {
      try {
        const id = getActiveBoardIdFromDB(this.db);
        if (id && loadBoard(id)) return true;
        setTheme(readThemeFromDB(this.db));
      } catch (error) {
        logCanvasStateWarning('load state from sqlite failed', error, {});
        return false;
      }
    }
    clear?.();
    return false;
  }

  flushToDisk(current: LiveBoardState, boards: Set<LiveBoardState>, save: (board: LiveBoardState) => boolean) {
    if (!this.db) return;
    for (const board of boards) {
      if (board !== current && !board.save.dirty) continue;
      board.save.cancel();
      if (!save(board)) throw new Error(board.save.error?.message ?? 'Failed to save canvas state.');
    }
    try {
      checkpointCanvasDb(this.db);
    } catch (error) {
      logCanvasStateWarning('checkpoint database failed', error, {});
      throw error;
    }
  }
  close() {
    if (this.db) {
      try {
        finalizeCanvasDbForClose(this.db);
      } catch (error) {
        logCanvasStateWarning('finalize database failed', error, {});
      }
      // Default close can hold the file open until prepared statements are collected.
      this.db.close(true);
      this.db = null;
    }
  }
}
