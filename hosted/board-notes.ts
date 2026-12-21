import { Database } from 'bun:sqlite';
import { ideaVoting } from './idea-voting.js';
import { commitBoardChange } from '../src/server/canvas-db.js';
import { OperationError } from '../src/server/operations/types.js';

export interface CommentCard {
  id: string;
  boardId: string;
  subject: string;
  agent: string | null;
  parent: string | null;
  body: string;
  createdAt: string;
}

/** The Box owns these rows in canvas.db. A normal board save never replaces them. */
export function boardNotes(path: string) {
  const db = new Database(path, { readwrite: true });
  try {
    db.exec('PRAGMA synchronous=FULL');
    return openNotes(db);
  } catch (error) {
    db.close(true);
    throw error;
  }
}

function openNotes(db: Database) {
  const fields = 'id, boardId, subject, agent, parent, body, createdAt';
  const commentsTable = `CREATE TABLE IF NOT EXISTS board_comments (
    id TEXT PRIMARY KEY, boardId TEXT NOT NULL, subject TEXT NOT NULL, agent TEXT,
    parent TEXT, body TEXT NOT NULL, createdAt TEXT NOT NULL
  ) STRICT`;
  const migrate = () => !!db.query("SELECT 1 FROM pragma_table_info('board_comments') WHERE name='requestId'").get();
  if (migrate())
    db.transaction(() => {
      if (!migrate()) return;
      db.exec(`DROP TRIGGER IF EXISTS delete_board_notes;
      ALTER TABLE board_comments RENAME TO previous_comments; ${commentsTable};`);
      for (const { requestId, rowid, ...comment } of db
        .query<CommentCard & { requestId: string; rowid: number }, []>(
          `SELECT ${fields}, requestId,rowid FROM previous_comments ORDER BY rowid`,
        )
        .all()) {
        // Preserve old receipts without manufacturing a new event after a grant started.
        db.run(
          `INSERT INTO board_changes(board_id,seq,subject,agent,request_id,operation,fingerprint,result,committed_at)
          VALUES(?,?,?,?,?,'comment.add',?,?,?)`,
          [
            comment.boardId,
            -rowid,
            comment.subject,
            comment.agent ?? '',
            requestId,
            JSON.stringify([comment.parent, comment.body]),
            JSON.stringify(comment),
            comment.createdAt,
          ],
        );
      }
      db.exec(
        `INSERT INTO board_comments SELECT ${fields} FROM previous_comments ORDER BY rowid; DROP TABLE previous_comments;`,
      );
    }).immediate();
  db.exec(`CREATE TABLE IF NOT EXISTS personal_pins (
    subject TEXT NOT NULL, boardId TEXT NOT NULL, cardId TEXT NOT NULL,
    PRIMARY KEY (subject, boardId, cardId)
  ) STRICT;
  ${commentsTable};
  CREATE TRIGGER IF NOT EXISTS delete_board_notes AFTER DELETE ON boards BEGIN
    DELETE FROM personal_pins WHERE boardId = OLD.id;
    DELETE FROM board_comments WHERE boardId = OLD.id;
  END`);
  const append = (
    boardId: string,
    subject: string,
    agent: string | null,
    parent: string | null,
    body: string,
    requestId: string,
    historyFloor?: () => number,
  ): CommentCard =>
    commitBoardChange(
      db,
      boardId,
      subject,
      agent,
      requestId,
      'comment.add',
      JSON.stringify([parent, body]),
      () => {
        if (parent !== null && !db.query('SELECT 1 FROM board_comments WHERE boardId=? AND id=?').get(boardId, parent))
          throw new OperationError('Reply target not found.', 404);
        const id = crypto.randomUUID(),
          createdAt = new Date().toISOString();
        db.query(`INSERT INTO board_comments (${fields}) VALUES (?,?,?,?,?,?,?)`).run(
          id,
          boardId,
          subject,
          agent,
          parent,
          body,
          createdAt,
        );
        return { id, boardId, subject, agent, parent, body, createdAt };
      },
      historyFloor,
    );
  return {
    append,
    voting: (board: string, subject: string) => ideaVoting(db, board, subject),
    // Only opaque checkpoints leave this store. Neither receipts nor authored input are replay payloads.
    changes(boardId: string, floor: number) {
      return db
        .query<
          { seq: number; request_id: string; subject: string; agent: string; committed_at: string; operation: string },
          [string, number]
        >(
          'SELECT seq, request_id, subject, agent, committed_at, operation FROM board_changes WHERE board_id=? AND seq>? ORDER BY seq DESC LIMIT 129',
        )
        .all(boardId, floor)
        .reverse();
    },
    comments(boardId: string) {
      return db
        .query<CommentCard, [string]>(`SELECT ${fields} FROM board_comments WHERE boardId=? ORDER BY rowid`)
        .all(boardId);
    },
    // The empty card key denotes a board pin; actual card IDs are nonempty.
    pin(subject: string, boardId: string, cardId: string | null, pinned: boolean) {
      const query = pinned
        ? 'INSERT OR IGNORE INTO personal_pins VALUES (?,?,?)'
        : 'DELETE FROM personal_pins WHERE subject=? AND boardId=? AND cardId=?';
      db.query(query).run(subject, boardId, cardId ?? '');
    },
    replacePins(subject: string, boardId: string, ids: string[]) {
      db.transaction(() => {
        db.query("DELETE FROM personal_pins WHERE subject=? AND boardId=? AND cardId!=''").run(subject, boardId);
        for (const id of ids) db.query('INSERT INTO personal_pins VALUES (?,?,?)').run(subject, boardId, id);
      }).immediate();
    },
    pins(subject: string, boardId: string) {
      const keys = db
        .query<{ cardId: string }, [string, string]>(
          'SELECT cardId FROM personal_pins WHERE subject=? AND boardId=? ORDER BY rowid',
        )
        .all(subject, boardId)
        .map((r) => r.cardId);
      return { boardPinned: keys.includes(''), nodeIds: keys.filter(Boolean) };
    },
    close: () => db.close(true),
  };
}
