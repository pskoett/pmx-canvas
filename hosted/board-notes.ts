import { Database } from 'bun:sqlite';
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
  db.exec(`CREATE TABLE IF NOT EXISTS personal_pins (
    subject TEXT NOT NULL, boardId TEXT NOT NULL, cardId TEXT NOT NULL,
    PRIMARY KEY (subject, boardId, cardId)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS board_comments (
    id TEXT PRIMARY KEY, boardId TEXT NOT NULL, subject TEXT NOT NULL, agent TEXT,
    parent TEXT, body TEXT NOT NULL, createdAt TEXT NOT NULL, requestId TEXT NOT NULL,
    UNIQUE(boardId, subject, requestId)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS delete_board_notes AFTER DELETE ON boards BEGIN
    DELETE FROM personal_pins WHERE boardId = OLD.id;
    DELETE FROM board_comments WHERE boardId = OLD.id;
  END`);
  const fields = 'id, boardId, subject, agent, parent, body, createdAt';
  const append = db.transaction(
    (
      boardId: string,
      subject: string,
      agent: string | null,
      parent: string | null,
      body: string,
      requestId: string,
    ): CommentCard => {
      const previous = db
        .query<CommentCard, [string, string, string]>(
          `SELECT ${fields} FROM board_comments WHERE boardId=? AND subject=? AND requestId=?`,
        )
        .get(boardId, subject, requestId);
      if (previous) {
        if (previous.agent !== agent || previous.parent !== parent || previous.body !== body)
          throw new OperationError('Comment request already used.', 409);
        return previous;
      }
      if (parent !== null && !db.query('SELECT 1 FROM board_comments WHERE boardId=? AND id=?').get(boardId, parent))
        throw new OperationError('Reply target not found.', 404);
      const id = crypto.randomUUID(),
        createdAt = new Date().toISOString();
      db.query(
        'INSERT INTO board_comments (id,boardId,subject,agent,parent,body,createdAt,requestId) VALUES (?,?,?,?,?,?,?,?)',
      ).run(id, boardId, subject, agent, parent, body, createdAt, requestId);
      return { id, boardId, subject, agent, parent, body, createdAt };
    },
  );
  return {
    append,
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
