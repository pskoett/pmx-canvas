import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Storage ranks are append-only across both scopes.
const levels = ['read', 'comment', 'edit'] as const;
type GrantLevel = (typeof levels)[number];
type Scope = 'canvas' | `board:${string}`;

export function isScope(value: string | undefined): value is Scope {
  return value === 'canvas' || (value !== undefined && /^board:[^\s:]+$/.test(value));
}

/** Box access policy is operator data, never restored from a board backup. */
export function boardGrants(directory: string, canvasPath = join(directory, '.pmx-canvas', 'canvas.db')) {
  const db = new Database(join(directory, 'grants.sqlite'), { create: true });
  db.exec(`CREATE TABLE IF NOT EXISTS grants (
    subject TEXT NOT NULL CHECK(length(subject) > 0),
    scope TEXT NOT NULL CHECK(scope = 'canvas' OR scope GLOB 'board:?*'),
    rank INTEGER NOT NULL CHECK(rank >= 1),
    PRIMARY KEY(subject, scope)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS history_windows (
    subject TEXT NOT NULL, scope TEXT NOT NULL, epoch TEXT NOT NULL, floor INTEGER NOT NULL,
    PRIMARY KEY(subject,scope)
  ) STRICT`);
  const put = db.query('INSERT OR IGNORE INTO history_windows VALUES (?,?,?,?)');
  const get = db.query<{ epoch: string; floor: number }, [string, string]>(
    'SELECT epoch,floor FROM history_windows WHERE subject=? AND scope=?',
  );
  const start = (subject: string, scope: Scope, attached: boolean) => {
    if (get.get(subject, scope)) return;
    const covering = get.get(subject, 'canvas');
    if (covering) {
      put.run(subject, scope, covering.epoch, covering.floor);
      return;
    }
    const epoch = crypto.randomUUID();
    // Existing boards start at their committed head. Boards created later begin at zero.
    if (attached && db.query("SELECT 1 FROM canvas.sqlite_schema WHERE name='board_changes'").get()) {
      db.query(`INSERT OR IGNORE INTO history_windows SELECT ?, 'board:'||board_id, ?, MAX(seq)
        FROM canvas.board_changes WHERE seq>0 AND (?='canvas' OR 'board:'||board_id=?) GROUP BY board_id`).run(
        subject,
        epoch,
        scope,
        scope,
      );
    }
    put.run(subject, scope, epoch, 0);
  };
  // The operator and the Box run in different processes. Hold both SQLite write locks
  // while observing journal heads, but never store or restore policy in a canvas backup.
  const atHead = <T>(run: (attached: boolean) => T) => {
    const attached = existsSync(canvasPath);
    if (attached) db.query('ATTACH DATABASE ? AS canvas').run(canvasPath);
    try {
      return db.transaction(() => run(attached)).immediate();
    } finally {
      if (attached) db.exec('DETACH DATABASE canvas');
    }
  };
  const missing = db.query<{ subject: string; scope: Scope }, []>(`SELECT g.subject,g.scope FROM grants g
    LEFT JOIN history_windows w USING(subject,scope) WHERE w.epoch IS NULL ORDER BY g.scope='canvas' DESC`);
  const current = db.query<{ rank: number }, [string, string]>('SELECT rank FROM grants WHERE subject=? AND scope=?');
  const matches = (subject: string, scope: Scope, expected: GrantLevel | null | undefined) =>
    expected === undefined ||
    (current.get(subject, scope)?.rank ?? 0) === (expected === null ? 0 : levels.indexOf(expected) + 1);
  // Older grants have no provable start. Preserve permission, start history at upgrade.
  if (missing.get())
    atHead((attached) => {
      for (const { subject, scope } of missing.all()) start(subject, scope, attached);
    });
  return {
    /** Which tools to advertise, never authorization for a board operation. */
    discoveryLevel(subject: string): GrantLevel | null {
      const row = db
        .query<{ rank: number }, [string]>('SELECT rank FROM grants WHERE subject=? ORDER BY rank DESC LIMIT 1')
        .get(subject);
      return row ? (levels[row.rank - 1] ?? null) : null;
    },
    set(subject: string, scope: Scope, level: GrantLevel, expected?: GrantLevel | null) {
      return atHead((attached) => {
        if (!matches(subject, scope, expected)) return false;
        start(subject, scope, attached);
        db.query(`INSERT INTO grants VALUES (?, ?, ?) ON CONFLICT(subject, scope)
        DO UPDATE SET rank = excluded.rank`).run(subject, scope, levels.indexOf(level) + 1);
        return true;
      });
    },
    revoke(subject: string, scope: Scope, expected?: GrantLevel) {
      return atHead(() => {
        if (!matches(subject, scope, expected)) return false;
        db.query('DELETE FROM grants WHERE subject = ? AND scope = ?').run(subject, scope);
        db.query(`DELETE FROM history_windows WHERE subject=? AND NOT EXISTS
        (SELECT 1 FROM grants g WHERE g.subject=history_windows.subject AND g.scope IN ('canvas',history_windows.scope))`).run(
          subject,
        );
        return true;
      });
    },
    historyWindow(subject: string, board: string) {
      return get.get(subject, `board:${board}`) ?? get.get(subject, 'canvas');
    },
    list() {
      return db
        .query<{ subject: string; scope: Scope; rank: number }, []>(
          'SELECT subject, scope, rank FROM grants ORDER BY subject, scope',
        )
        .all()
        .map(({ subject, scope, rank }) => ({ subject, scope, level: levels[rank - 1] ?? null }));
    },
    /** Grants add rights. Only these two exact scopes participate; never follow links. */
    permission(subject: string, boardId: string): GrantLevel | null {
      const row = db
        .query<{ rank: number }, [string, string]>(`SELECT rank FROM grants
        WHERE subject = ? AND scope IN ('canvas', ?) ORDER BY rank DESC LIMIT 1`)
        .get(subject, `board:${boardId}`);
      return row ? (levels[row.rank - 1] ?? null) : null;
    },
    close: () => db.close(true),
  };
}

if (import.meta.main) {
  const [action, subject, scope, level, ...extra] = process.argv.slice(2);
  const directory = process.env.AMP_DEPLOYMENT_DATA_DIRECTORY;
  if (!directory) throw new Error('Run on the Box with its deployment data directory.');
  const grants = boardGrants(directory);
  try {
    if (action === 'list' && subject === undefined) console.log(JSON.stringify(grants.list()));
    else if (subject && isScope(scope) && extra.length === 0) {
      const requested = levels.find((value) => value === level);
      if (action === 'grant' && requested) grants.set(subject, scope, requested);
      else if (action === 'revoke' && level === undefined) grants.revoke(subject, scope);
      else if (action === 'check' && scope !== 'canvas' && level === undefined)
        console.log(grants.permission(subject, scope.slice('board:'.length)) ?? 'none');
      else throw new Error('Expected grant read|comment|edit, revoke, or check on a board.');
    } else
      throw new Error(
        'Usage: grants.ts list | grant|revoke|check <principal-id> canvas|board:<id> [read|comment|edit]',
      );
  } finally {
    grants.close();
  }
}
