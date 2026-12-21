import type { Database } from 'bun:sqlite';
import { z } from 'zod';
import { OperationError } from '../src/server/operations/types.js';
import { commitBoardChange } from '../src/server/canvas-db.js';

const id = z.string().min(1).max(512);
export const ideaAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('like'), card: id, liked: z.boolean(), requestId: z.uuid() }),
  z.strictObject({ action: z.literal('start'), cards: z.array(id).min(2).max(100), requestId: z.uuid() }),
  z.strictObject({ action: z.literal('vote'), round: z.uuid(), card: id.nullable(), requestId: z.uuid() }),
  z.strictObject({ action: z.literal('close'), round: z.uuid(), requestId: z.uuid() }),
]);
export type IdeaAction = z.infer<typeof ideaAction>;

export function ideaVoting(db: Database, board: string, subject: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS idea_likes(board TEXT,card TEXT,subject TEXT,PRIMARY KEY(board,card,subject));
    CREATE TABLE IF NOT EXISTS idea_round(board TEXT PRIMARY KEY,id TEXT NOT NULL,cards TEXT NOT NULL,closed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS idea_votes(board TEXT,subject TEXT,card TEXT,PRIMARY KEY(board,subject));
    CREATE TRIGGER IF NOT EXISTS delete_board_voting AFTER DELETE ON boards BEGIN
    DELETE FROM idea_likes WHERE board=OLD.id; DELETE FROM idea_round WHERE board=OLD.id; DELETE FROM idea_votes WHERE board=OLD.id; END;`);
  const round = () => {
    const row = db
      .query<{ id: string; cards: string; closed: number }, [string]>('SELECT * FROM idea_round WHERE board=?')
      .get(board);
    return row && { id: row.id, cards: JSON.parse(row.cards) as string[], closed: !!row.closed };
  };
  function counts(table: 'idea_likes' | 'idea_votes') {
    return db
      .query<{ card: string; total: number; mine: number }, [string, string]>(
        `SELECT card,count(*) total,max(subject=?) mine FROM ${table} WHERE board=? GROUP BY card`,
      )
      .all(subject, board);
  }
  return {
    read: db.transaction(() => ({ likes: counts('idea_likes'), round: round(), votes: counts('idea_votes') })),
    write(input: IdeaAction, floor: () => number, isIdea: (id: string) => boolean) {
      return commitBoardChange(
        db,
        board,
        subject,
        null,
        input.requestId,
        `idea.${input.action}`,
        JSON.stringify(input),
        () => {
          const current = round();
          if (input.action === 'like') {
            if (!isIdea(input.card)) throw new OperationError('Idea unavailable.', 404);
            db.query(
              input.liked
                ? 'INSERT OR IGNORE INTO idea_likes VALUES(?,?,?)'
                : 'DELETE FROM idea_likes WHERE board=? AND card=? AND subject=?',
            ).run(board, input.card, subject);
          } else if (input.action === 'start') {
            if (current && !current.closed) throw new OperationError('A round is already open.', 409);
            if (new Set(input.cards).size !== input.cards.length || !input.cards.every(isIdea))
              throw new OperationError('Choose distinct ideas on this board.', 400);
            db.query('INSERT OR REPLACE INTO idea_round VALUES(?,?,?,0)').run(
              board,
              input.requestId,
              JSON.stringify(input.cards),
            );
            db.query('DELETE FROM idea_votes WHERE board=?').run(board);
          } else {
            if (!current || current.closed || input.round !== current.id)
              throw new OperationError('Round is no longer open.', 409);
            if (input.action === 'close') db.query('UPDATE idea_round SET closed=1 WHERE board=?').run(board);
            else if (input.card === null)
              db.query('DELETE FROM idea_votes WHERE board=? AND subject=?').run(board, subject);
            else if (current.cards.includes(input.card) && isIdea(input.card))
              db.query('INSERT OR REPLACE INTO idea_votes VALUES(?,?,?)').run(board, subject, input.card);
            else throw new OperationError('Idea is not on the shortlist.', 400);
          }
          return { ok: true };
        },
        floor,
      );
    },
  };
}
