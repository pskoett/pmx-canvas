import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEmptyAxState } from '../../src/server/ax-state.js';
import {
  createBoardInDB,
  getActiveBoardIdFromDB,
  getBoardFromDB,
  listSnapshotsFromDB,
  loadStateFromDB,
  openCanvasDb,
  saveNodeEditToDB,
  saveStateToDB,
  setActiveBoardIdInDB,
  updateBoardInDB,
} from '../../src/server/canvas-db.js';
import { removeTempDirWithRetry } from './helpers.js';
import type { PersistedCanvasState } from '../../src/server/canvas-state.js';

// Issue #22: every debounced save used to DELETE and re-INSERT every row, so a
// single node move rewrote the whole board — multi-MB html payloads included.
// The write cost scaled with board size instead of change size.

let dir: string;
let db: Database;
let boardId: string;

function makeState(nodeCount: number, htmlBytes = 64): PersistedCanvasState {
  return {
    version: 1,
    theme: 'harbor',
    viewport: { x: 0, y: 0, scale: 1 },
    nodes: Array.from({ length: nodeCount }, (_, i) => ({
      id: `n${i}`,
      type: 'html' as const,
      position: { x: i * 10, y: 0 },
      size: { width: 400, height: 300 },
      zIndex: 0,
      collapsed: false,
      pinned: false,
      data: { html: 'x'.repeat(htmlBytes) },
    })),
    edges: [{ id: 'e0', from: 'n0', to: 'n1', type: 'flow' as const, animated: false }],
    annotations: [],
    contextPins: ['n0'],
    ax: createEmptyAxState(),
  } as unknown as PersistedCanvasState;
}

/** Rows actually written by one save — 0 means SQLite wrote no page. */
function rowsWrittenBy(save: () => void): number {
  const before = db.query<{ c: number }, []>('SELECT total_changes() AS c').get()?.c ?? 0;
  save();
  const after = db.query<{ c: number }, []>('SELECT total_changes() AS c').get()?.c ?? 0;
  return after - before;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pmx-db-'));
  db = openCanvasDb(join(dir, 'canvas.db'));
  boardId = createBoardInDB(db, 'Board').id;
});

afterEach(() => {
  db.close();
  removeTempDirWithRetry(dir);
});

describe('atomic board writes', () => {
  test('a failed metadata patch rolls back every field and can be retried', () => {
    db.run(`CREATE TRIGGER reject_folder BEFORE UPDATE OF folder ON boards
      BEGIN SELECT RAISE(ABORT, 'blocked folder'); END`);
    expect(() => updateBoardInDB(db, boardId, { name: 'Renamed', folder: 'Shelf' })).toThrow('blocked folder');
    expect(getBoardFromDB(db, boardId)).toMatchObject({ name: 'Board', folder: null });
    db.run('DROP TRIGGER reject_folder');
    expect(updateBoardInDB(db, boardId, { name: 'Renamed', folder: 'Shelf' })).toBe(true);
    expect(getBoardFromDB(db, boardId)).toMatchObject({ name: 'Renamed', folder: 'Shelf' });
  });

  test('failed activation retains the previous board and opening times, then retries', () => {
    const previous = createBoardInDB(db, 'Previous').id;
    setActiveBoardIdInDB(db, previous);
    const previousOpenedAt = getBoardFromDB(db, previous)!.lastOpenedAt;
    db.run(`CREATE TRIGGER reject_open BEFORE UPDATE OF last_opened_at ON boards
      BEGIN SELECT RAISE(ABORT, 'blocked activation'); END`);
    expect(() => setActiveBoardIdInDB(db, boardId)).toThrow('blocked activation');
    expect(getActiveBoardIdFromDB(db)).toBe(previous);
    expect(getBoardFromDB(db, previous)!.lastOpenedAt).toBe(previousOpenedAt);
    expect(getBoardFromDB(db, boardId)!.lastOpenedAt).toBeNull();
    db.run('DROP TRIGGER reject_open');
    setActiveBoardIdInDB(db, boardId);
    expect(getActiveBoardIdFromDB(db)).toBe(boardId);
    expect(getBoardFromDB(db, boardId)!.lastOpenedAt! > previousOpenedAt!).toBe(true);
    setActiveBoardIdInDB(db, null);
    expect(getActiveBoardIdFromDB(db)).toBeNull();
  });
});

describe('saveStateToDB writes only what changed', () => {
  test('stale writers cannot resurrect relocated cards or reverse incoming links', () => {
    saveStateToDB(db, boardId, makeState(2));
    const incoming = createBoardInDB(db, 'Incoming').id;
    const destination = createBoardInDB(db, 'Destination').id;
    const incomingState = makeState(1);
    incomingState.edges = [{ id: 'in', from: 'n0', to: 'n1', toBoardId: boardId, type: 'references' }];
    saveStateToDB(db, incoming, incomingState);
    const staleSource = loadStateFromDB(db, boardId)!;
    const staleIncoming = loadStateFromDB(db, incoming)!;
    const writer = openCanvasDb(join(dir, 'canvas.db'));
    try {
      writer
        .transaction(() => {
          writer.run('UPDATE nodes SET board_id = ? WHERE board_id = ? AND id = ?', [destination, boardId, 'n1']);
          writer.run('UPDATE edges SET to_board_id = ? WHERE board_id = ? AND id = ?', [destination, incoming, 'in']);
        })
        .immediate();
      staleSource.nodes[0].data = { html: 'unsaved local edit' };
      expect(() => saveStateToDB(db, boardId, staleSource)).toThrow(/changed in another writer/);
      expect(() =>
        db
          .transaction(() =>
            saveNodeEditToDB(
              db,
              boardId,
              staleSource.storageVersion!,
              staleSource.nodes[1],
              staleSource.revisionState!,
            ),
          )
          .immediate(),
      ).toThrow(/changed in another writer/);
      expect(() => saveStateToDB(db, incoming, staleIncoming)).toThrow(/changed in another writer/);
      expect(staleSource.nodes[0].data.html).toBe('unsaved local edit');
      expect(loadStateFromDB(db, boardId)!.nodes.map((node) => node.id)).toEqual(['n0']);
      expect(loadStateFromDB(db, destination)!.nodes.map((node) => node.id)).toEqual(['n1']);
      expect(loadStateFromDB(db, incoming)!.edges[0].toBoardId).toBe(destination);
    } finally {
      writer.close();
    }
  });

  test('a rolled-back save keeps the original baseline reusable and does not publish partial data', () => {
    const state = makeState(3);
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.nodes[1].data.html = 'local change';
    const before = structuredClone(state);
    expect(() =>
      db
        .transaction(() => {
          saveStateToDB(db, boardId, state);
          throw new Error('interrupt before commit');
        })
        .immediate(),
    ).toThrow('interrupt before commit');
    expect(state).toEqual(before);
    expect(loadStateFromDB(db, boardId)!.nodes[1].data.html).toBe('x'.repeat(64));
    state.storageVersion = saveStateToDB(db, boardId, state);
    expect(loadStateFromDB(db, boardId)!.nodes[1].data.html).toBe('local change');
    expect(rowsWrittenBy(() => saveStateToDB(db, boardId, state))).toBe(0);
  });

  test('re-saving identical state writes nothing', () => {
    const state = makeState(50, 20_000);
    state.storageVersion = saveStateToDB(db, boardId, state);
    expect(rowsWrittenBy(() => saveStateToDB(db, boardId, state))).toBe(0);
  });

  test('moving one node writes only that node and the board storage clock', () => {
    const state = makeState(50, 20_000);
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.nodes[7].position = { x: 999, y: 42 };
    expect(rowsWrittenBy(() => saveStateToDB(db, boardId, state))).toBe(2);
  });

  test('editing one node body writes only that node and the board storage clock', () => {
    const state = makeState(50, 20_000);
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.nodes[3].data = { html: 'y'.repeat(20_000) };
    expect(rowsWrittenBy(() => saveStateToDB(db, boardId, state))).toBe(2);
  });

  test('a changed viewport does not drag the nodes along', () => {
    const state = makeState(50, 20_000);
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.viewport = { x: -120, y: 64, scale: 0.8 };
    // Board viewport and storage clock, no node rows.
    expect(rowsWrittenBy(() => saveStateToDB(db, boardId, state))).toBe(2);
  });

  test('saving one board never touches another board', () => {
    const other = createBoardInDB(db, 'Other').id;
    saveStateToDB(db, other, makeState(3));
    const state = makeState(2);
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.nodes = [];
    saveStateToDB(db, boardId, state);
    expect(loadStateFromDB(db, other)?.nodes.map((n) => n.id)).toEqual(['n0', 'n1', 'n2']);
    expect(loadStateFromDB(db, boardId)?.nodes).toEqual([]);
  });

  test('removed nodes, edges and pins are deleted', () => {
    const state = makeState(6);
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.nodes = state.nodes.slice(0, 4);
    state.edges = [];
    state.contextPins = [];
    saveStateToDB(db, boardId, state);
    const loaded = loadStateFromDB(db, boardId);
    expect(loaded?.nodes.map((n) => n.id)).toEqual(['n0', 'n1', 'n2', 'n3']);
    expect(loaded?.edges).toEqual([]);
    expect(loaded?.contextPins).toEqual([]);
  });

  test('round-trips every field after an incremental save — no silently skipped write', () => {
    const state = makeState(4);
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.nodes[1].position = { x: 77, y: 88 };
    state.nodes[1].size = { width: 512, height: 256 };
    state.nodes[1].collapsed = true;
    state.nodes[1].pinned = true;
    state.nodes[1].zIndex = 9;
    state.nodes[1].data = { html: 'changed' };
    state.nodes.push({
      id: 'n-new',
      type: 'markdown',
      position: { x: 5, y: 5 },
      size: { width: 360, height: 180 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: { content: 'hello' },
    } as unknown as (typeof state.nodes)[number]);
    state.edges = [
      {
        id: 'e0',
        from: 'n0',
        to: 'n2',
        type: 'depends-on',
        label: 'lbl',
        animated: true,
      } as unknown as (typeof state.edges)[number],
    ];
    saveStateToDB(db, boardId, state);

    const loaded = loadStateFromDB(db, boardId);
    const moved = loaded?.nodes.find((n) => n.id === 'n1');
    expect(moved?.position).toEqual({ x: 77, y: 88 });
    expect(moved?.size).toEqual({ width: 512, height: 256 });
    expect(moved?.collapsed).toBe(true);
    expect(moved?.pinned).toBe(true);
    expect(moved?.zIndex).toBe(9);
    expect(moved?.data).toEqual({ html: 'changed' });
    expect(loaded?.nodes.find((n) => n.id === 'n-new')?.data).toEqual({ content: 'hello' });
    expect(loaded?.edges[0]).toMatchObject({ from: 'n0', to: 'n2', type: 'depends-on', label: 'lbl', animated: true });
  });

  test('clearing a nullable field back to null is persisted', () => {
    const state = makeState(2);
    state.edges = [
      {
        id: 'e0',
        from: 'n0',
        to: 'n1',
        type: 'flow',
        label: 'first',
        animated: false,
      } as unknown as (typeof state.edges)[number],
    ];
    state.storageVersion = saveStateToDB(db, boardId, state);
    state.edges = [
      { id: 'e0', from: 'n0', to: 'n1', type: 'flow', animated: false } as unknown as (typeof state.edges)[number],
    ];
    expect(rowsWrittenBy(() => saveStateToDB(db, boardId, state))).toBe(2);
    expect(loadStateFromDB(db, boardId)?.edges[0].label).toBeUndefined();
  });
});

describe('snapshot history', () => {
  test('a writer can defer the index until the next open without blocking history reads', () => {
    const path = join(dir, 'canvas.db');
    db.exec('DROP INDEX IF EXISTS idx_snapshots_board_created');
    db.run("INSERT INTO snapshots VALUES ('saved', ?, 'saved', '2026-01-01', 0, 0)", [boardId]);
    db.transaction(() => {
      using reader = openCanvasDb(path);
      expect(listSnapshotsFromDB(reader, boardId).map((snapshot) => snapshot.id)).toEqual(['saved']);
      expect(reader.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    }).immediate();
    using reopened = openCanvasDb(path);
    expect(
      reopened.query("SELECT name FROM sqlite_master WHERE name = 'idx_snapshots_board_created'").get(),
    ).toBeTruthy();
  });

  test('a database from before the history index gains it and lists newest first without sorting', () => {
    const path = join(dir, 'canvas.db');
    db.exec('DROP INDEX IF EXISTS idx_snapshots_board_created');
    const insert = db.prepare(
      'INSERT INTO snapshots (id, board_id, name, created_at, node_count, edge_count) VALUES (?, ?, ?, ?, 0, 0)',
    );
    // Inserted out of time order, with two snapshots sharing a timestamp and another board between them.
    insert.run('late', boardId, 'late', '2026-03-01T00:00:00.000Z');
    insert.run('early', boardId, 'early', '2026-01-01T00:00:00.000Z');
    insert.run('tie-first', boardId, 'tie', '2026-02-01T00:00:00.000Z');
    insert.run('other', 'other-board', 'other', '2026-02-01T00:00:00.000Z');
    insert.run('tie-second', boardId, 'tie', '2026-02-01T00:00:00.000Z');
    db.close();

    db = openCanvasDb(path);
    const plan = db
      .query<{ detail: string }, [string]>(
        'EXPLAIN QUERY PLAN SELECT * FROM snapshots WHERE board_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20',
      )
      .all(boardId)
      .map((row) => row.detail)
      .join('\n');
    expect(plan).toContain('USING INDEX idx_snapshots_board_created');
    expect(plan).not.toContain('TEMP B-TREE');
    expect(listSnapshotsFromDB(db, boardId).map((snapshot) => snapshot.id)).toEqual([
      'late',
      'tie-second',
      'tie-first',
      'early',
    ]);
    expect(listSnapshotsFromDB(db, boardId, { limit: 2 }).map((snapshot) => snapshot.id)).toEqual([
      'late',
      'tie-second',
    ]);
  });
});
