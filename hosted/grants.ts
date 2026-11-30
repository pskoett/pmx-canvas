import { Database } from 'bun:sqlite';
import { join } from 'node:path';

// Storage ranks are append-only: a future edit level need not rewrite either scope.
const levels = ['read', 'comment'] as const;
type GrantLevel = (typeof levels)[number];
type Scope = 'canvas' | `board:${string}`;

function isScope(value: string | undefined): value is Scope {
  return value === 'canvas' || (value !== undefined && /^board:[^\s:]+$/.test(value));
}

/** Box access policy is operator data, never restored from a board backup. */
export function boardGrants(directory: string) {
  const db = new Database(join(directory, 'grants.sqlite'), { create: true });
  db.exec(`CREATE TABLE IF NOT EXISTS grants (
    subject TEXT NOT NULL CHECK(length(subject) > 0),
    scope TEXT NOT NULL CHECK(scope = 'canvas' OR scope GLOB 'board:?*'),
    rank INTEGER NOT NULL CHECK(rank >= 1),
    PRIMARY KEY(subject, scope)
  ) STRICT`);
  return {
    set(subject: string, scope: Scope, level: GrantLevel) {
      db.query(`INSERT INTO grants VALUES (?, ?, ?) ON CONFLICT(subject, scope)
        DO UPDATE SET rank = excluded.rank`).run(subject, scope, levels.indexOf(level) + 1);
    },
    revoke(subject: string, scope: Scope) {
      db.query('DELETE FROM grants WHERE subject = ? AND scope = ?').run(subject, scope);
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
      else throw new Error('Expected grant read|comment, revoke, or check on a board.');
    } else throw new Error('Usage: grants.ts list | grant|revoke|check <Amp subject> canvas|board:<id> [read|comment]');
  } finally {
    grants.close();
  }
}
