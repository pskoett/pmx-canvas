import type { Database } from 'bun:sqlite';
import {
  calculate,
  cardApp,
  type AppCommand,
  type AppInput,
  type AppView,
  type FieldView,
} from '../shared/card-app.js';
import { OperationError } from './operations/types.js';

export type AppActor = { subject: string; role: 'read' | 'comment' | 'edit'; facilitator: boolean };
const peers = new Map<string, Map<string, number>>();

// A distinct table keeps answers out of layout, undo, copy, export and the agent journal.
export function interact(db: Database, board: string, html: string, actor: AppActor, command: AppCommand): AppView {
  const app = cardApp(html);
  if (!app || app.scope === 'digest') throw new OperationError('Not an interactive card.', 400);
  const { card, change } = command;
  const fields = app.scope === 'compose' ? app.fields : [app];
  if (change && (app.scope === 'compose' ? !fields.some((f) => f.key === change.field) : change.field !== undefined))
    throw new OperationError('Unknown field.', 400);
  const now = Date.now();
  const room = JSON.stringify([db.filename, board, card, app.key, actor.subject.split(':', 1)[0]]);
  for (const [id, people] of peers) {
    for (const [person, time] of people) if (now - time > 5000) people.delete(person);
    if (!people.size) peers.delete(id);
  }
  const people = peers.get(room) ?? new Map<string, number>();
  people.set(actor.subject, now);
  peers.set(room, people);
  db.exec(`CREATE TABLE IF NOT EXISTS card_answers (
    board TEXT NOT NULL, app TEXT NOT NULL, subject TEXT NOT NULL, revision INTEGER NOT NULL,
    value INTEGER NOT NULL, history TEXT NOT NULL, PRIMARY KEY(board,app,subject)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS delete_card_answers AFTER DELETE ON boards BEGIN
    DELETE FROM card_answers WHERE board=OLD.id;
  END;
  CREATE TABLE IF NOT EXISTS card_versions (board TEXT NOT NULL, card TEXT NOT NULL, app TEXT NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(board,card,app,version)) STRICT;
  CREATE TRIGGER IF NOT EXISTS delete_card_versions AFTER DELETE ON boards BEGIN
    DELETE FROM card_versions WHERE board=OLD.id;
  END`);
  const field = (spec: AppInput, change: AppCommand['change']): FieldView => {
    // Names and presentation can change; field identity, visibility and value domain cannot.
    const identity = [
      card,
      app.scope === 'compose' ? [app.key, spec.key] : spec.key,
      spec.scope,
      spec.options ?? spec.max,
    ];
    if (spec.scope === 'sealed') identity.push(actor.subject.split(':', 1)[0]);
    const key = JSON.stringify(identity);
    const capacity = spec.options?.length ?? spec.max! + 1;
    const shared = spec.scope === 'shared';
    const subject = shared ? '' : actor.subject;
    const rows = db
      .query<{ subject: string; revision: number; value: number; history: string }, [string, string]>(
        'SELECT subject,revision,value,history FROM card_answers WHERE board=? AND app=?',
      )
      .all(board, key);
    const mine = rows.find((r) => r.subject === subject);
    const history: number[] = mine ? JSON.parse(mine.history) : [];
    let revision = mine?.revision ?? 0,
      value = mine?.value ?? null;
    let revealed = spec.scope === 'sealed' && rows.some((r) => r.subject === '');
    const writable = actor.role !== 'read';
    if (change) {
      if (!writable) throw new OperationError('Participation required.', 403);
      if (change.value === 'reveal') {
        if (!actor.facilitator || spec.scope !== 'sealed') throw new OperationError('Facilitator required.', 403);
        db.run("INSERT OR IGNORE INTO card_answers VALUES(?,?,'',0,-1,'[]')", [board, key]);
        revealed = true;
      } else {
        const replay = change.expected === revision - 1 && value === change.value;
        if (revealed && !replay) throw new OperationError('Responses closed.', 409);
        if (change.value < 0 || change.value >= capacity) throw new OperationError('Invalid response.', 400);
        if (change.expected !== revision && !replay) throw new OperationError('Answer changed.', 409);
        if (change.value !== value) {
          if (shared && value !== null) history.unshift(value);
          history.splice(20);
          revision++;
          value = change.value;
          db.run('INSERT OR REPLACE INTO card_answers VALUES(?,?,?,?,?,?)', [
            board,
            key,
            subject,
            revision,
            value,
            JSON.stringify(history),
          ]);
          if (mine) mine.value = value;
          else rows.push({ subject, revision, value, history: '[]' });
        }
      }
    }
    const answers = rows.filter((r) => r.subject !== '');
    const totals = spec.scope === 'poll' || revealed ? Array<number>(capacity).fill(0) : null;
    if (totals) for (const row of answers) totals[row.value]++;
    return {
      ok: true,
      writable: writable && !revealed,
      facilitator: actor.facilitator,
      online: people.size,
      revision,
      value,
      count: spec.scope === 'personal' || shared ? Number(value !== null) : answers.length,
      totals,
      revealed,
      history,
    };
  };
  const run = db.transaction((): AppView => {
    const views = fields.map((f) => field(f, app.scope !== 'compose' || change?.field === f.key ? change : undefined));
    const shared = new Map<string, number | null>();
    for (const [i, f] of fields.entries()) if (f.scope === 'shared') shared.set(f.key, views[i].value);
    const outputs = app.scope === 'compose' ? app.outputs : [];
    const results = outputs.map((o) => calculate(o.formula, shared));
    const report = JSON.stringify({
      shared: Object.fromEntries(shared),
      results: outputs.map((o, i) => [o.label, results[i]]),
    });
    const versions = db
      .query<{ version: number }, [string, string, string]>(
        'SELECT version FROM card_versions WHERE board=? AND card=? AND app=? ORDER BY rowid DESC LIMIT 20',
      )
      .all(board, card, app.key)
      .map((v) => v.version);
    if (!versions.includes(app.version)) {
      db.run('INSERT OR IGNORE INTO card_versions VALUES(?,?,?,?)', [board, card, app.key, app.version]);
      versions.unshift(app.version);
    }
    const base =
      app.scope === 'compose'
        ? {
            ok: true as const,
            fields: views,
            facilitator: actor.facilitator,
            online: people.size,
            writable: actor.role !== 'read',
            revision: 0,
            value: null,
            history: [],
            count: 0,
            totals: null,
            revealed: false,
          }
        : views[0];
    return { ...base, versions, report, results };
  });
  return change ? run.immediate() : run.deferred();
}
