import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { LoginProfile } from './oidc.js';

// Storage ranks are append-only across both scopes.
const levels = ['read', 'comment', 'edit'] as const;
type GrantLevel = (typeof levels)[number];
type Scope = 'canvas' | `board:${string}`;
const digest = (code: string) => createHash('sha256').update(code).digest('hex');
const namespaces = (value: string | string[]) => JSON.stringify(Array.isArray(value) ? value : [value]);
type Invite = {
  id: string;
  scope: Scope;
  level: GrantLevel;
  expires: number;
  joined: string | null;
  revoked: number;
  agents: number;
};
type AccessRequest = {
  id: string;
  subject: string;
  board: string;
  level: GrantLevel | null;
  agents: number;
  status: 'pending' | 'approved' | 'denied' | 'superseded';
};

export function isScope(value: string | undefined): value is Scope {
  return value === 'canvas' || (value !== undefined && /^board:[^\s:]+$/.test(value));
}

/** Box access policy is operator data, never restored from a board backup. */
export function boardGrants(directory: string, canvasPath = join(directory, '.pmx-canvas', 'canvas.db')) {
  const db = new Database(join(directory, 'grants.sqlite'), { create: true });
  db.exec('PRAGMA busy_timeout=1000'); // The Box issuer writes this file from a separate process.
  db.exec(`CREATE TABLE IF NOT EXISTS grants (
    subject TEXT NOT NULL CHECK(length(subject) > 0),
    scope TEXT NOT NULL CHECK(scope = 'canvas' OR scope GLOB 'board:?*'),
    rank INTEGER NOT NULL CHECK(rank >= 1),
    PRIMARY KEY(subject, scope)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS profiles(subject TEXT PRIMARY KEY, label TEXT, picture TEXT) STRICT;
  CREATE TABLE IF NOT EXISTS history_windows (
    subject TEXT NOT NULL, scope TEXT NOT NULL, epoch TEXT NOT NULL, floor INTEGER NOT NULL,
    PRIMARY KEY(subject,scope)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS grant_epochs(epoch TEXT PRIMARY KEY, openedAt INTEGER NOT NULL) STRICT;
  INSERT OR IGNORE INTO grant_epochs SELECT DISTINCT epoch,0 FROM history_windows`);
  const put = db.query('INSERT OR IGNORE INTO history_windows VALUES (?,?,?,?)');
  const profile = (subject: string) => {
    const row = db.query<LoginProfile, [string]>('SELECT label,picture FROM profiles WHERE subject=?').get(subject);
    return { label: row?.label ?? `Member ${digest(subject).slice(0, 6)}`, picture: row?.picture ?? null };
  };
  // Management controls need an unambiguous account even when two people share a display name.
  const adminLabel = (subject: string) => {
    const { label } = profile(subject);
    const id = subject.includes('@') ? `Member ${digest(subject).slice(0, 6)}` : subject;
    return label === id ? label : `${label} (${id})`;
  };
  const get = db.query<{ epoch: string; floor: number; openedAt: number }, [string, string]>(
    'SELECT epoch,floor,openedAt FROM history_windows JOIN grant_epochs USING(epoch) WHERE subject=? AND scope=?',
  );
  const start = (subject: string, scope: Scope, attached: boolean) => {
    if (get.get(subject, scope)) return;
    const covering = get.get(subject, 'canvas');
    if (covering) {
      put.run(subject, scope, covering.epoch, covering.floor);
      return;
    }
    const epoch = crypto.randomUUID();
    db.query('INSERT INTO grant_epochs VALUES(?,?)').run(epoch, Date.now());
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
  db.exec(`CREATE TABLE IF NOT EXISTS invites (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, provider TEXT NOT NULL, scope TEXT NOT NULL,
    level TEXT NOT NULL, expires INTEGER NOT NULL, joined TEXT, revoked INTEGER NOT NULL DEFAULT 0, agents INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS agent_policy (subject TEXT PRIMARY KEY, enabled INTEGER NOT NULL, version TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS access_requests (id TEXT PRIMARY KEY,subject TEXT NOT NULL,board TEXT NOT NULL,level TEXT,agents INTEGER NOT NULL,status TEXT NOT NULL) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON access_requests(subject,board) WHERE status='pending';
  CREATE TABLE IF NOT EXISTS oauth_accounts(id TEXT PRIMARY KEY, provider TEXT NOT NULL, subject TEXT NOT NULL,
    generation TEXT NOT NULL, UNIQUE(provider,subject,generation)) STRICT;
  CREATE TABLE IF NOT EXISTS oauth_clients(id TEXT PRIMARY KEY, origin TEXT NOT NULL, label TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS oauth_connections(id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES oauth_accounts(id),
    client TEXT NOT NULL REFERENCES oauth_clients(id), grantedAt INTEGER NOT NULL, lastUsedAt INTEGER,
    revokedAt INTEGER, version TEXT NOT NULL, expiresAt INTEGER NOT NULL) STRICT;
  CREATE INDEX IF NOT EXISTS by_account ON oauth_connections(account);
  CREATE TABLE IF NOT EXISTS admins(subject TEXT PRIMARY KEY) STRICT`);
  if (!db.query("SELECT 1 FROM pragma_table_info('invites') WHERE name='creator'").get())
    db.exec('ALTER TABLE invites ADD COLUMN creator TEXT');
  const anyGrant = (s: string) => !!db.query('SELECT 1 FROM grants WHERE subject=? LIMIT 1').get(s);
  // Only the browser access routes read this. Board, Library and MCP authorization never do.
  const isAdmin = (s: string) => !!db.query('SELECT 1 FROM admins WHERE subject=?').get(s);
  // A removed admin may have kept an invite link, which would let them back in.
  const endAdmin = (s: string) => {
    db.query('DELETE FROM admins WHERE subject=?').run(s);
    db.query('UPDATE invites SET revoked=1 WHERE creator=? AND joined IS NULL').run(s);
  };
  const policy = (s: string) =>
    db
      .query<{ enabled: number; version: string }, [string]>('SELECT enabled,version FROM agent_policy WHERE subject=?')
      .get(s) ?? { enabled: 1, version: 'initial' };
  const agentGeneration = (subject: string, owner: string) => {
    const p = policy(subject);
    return p.enabled && (subject === owner || anyGrant(subject)) ? p.version : null;
  };
  const supersede = (subject: string, scope: Scope) =>
    db
      .query(
        "UPDATE access_requests SET status='superseded' WHERE status='pending' AND subject=? AND (?='canvas' OR 'board:'||board=?)",
      )
      .run(subject, scope, scope);
  const setPolicy = (s: string, enabled: boolean) => {
    supersede(s, 'canvas');
    db.query('INSERT OR REPLACE INTO agent_policy VALUES(?,?,?)').run(s, Number(enabled), crypto.randomUUID());
  };
  const rank = (s: string, b: string) =>
    Math.max(current.get(s, 'canvas')?.rank ?? 0, current.get(s, `board:${b}`)?.rank ?? 0);
  const writeGrant = (subject: string, scope: Scope, level: GrantLevel, attached: boolean, agents = false) => {
    if (!anyGrant(subject)) setPolicy(subject, agents);
    start(subject, scope, attached);
    if (current.get(subject, scope)?.rank !== levels.indexOf(level) + 1) supersede(subject, scope);
    db.query('INSERT OR REPLACE INTO grants VALUES (?,?,?)').run(subject, scope, levels.indexOf(level) + 1);
  };
  const matches = (subject: string, scope: Scope, expected: GrantLevel | null | undefined) =>
    expected === undefined ||
    (current.get(subject, scope)?.rank ?? 0) === (expected === null ? 0 : levels.indexOf(expected) + 1);
  // Older grants have no provable start. Preserve permission, start history at upgrade.
  if (missing.get())
    atHead((attached) => {
      for (const { subject, scope } of missing.all()) start(subject, scope, attached);
    });
  return {
    policy,
    profile,
    adminLabel,
    isAdmin,
    /** Admins need a board role, so removing someone's last role also ends their admin role. */
    setAdmin: db.transaction((subject: string, admin: boolean) => {
      if (admin)
        db.query('INSERT OR IGNORE INTO admins SELECT ?1 WHERE EXISTS(SELECT 1 FROM grants WHERE subject=?1)').run(
          subject,
        );
      else endAdmin(subject);
      return isAdmin(subject) === admin;
    }).immediate,
    changeStamp() {
      return db.query('SELECT total_changes(), data_version FROM pragma_data_version').values()[0];
    },
    saveProfile(subject: string, { label, picture }: LoginProfile) {
      // Sign-in can succeed without a name, for example during a profile outage. Keep the last verified one.
      db.query(
        'INSERT INTO profiles VALUES(?,?,?) ON CONFLICT DO UPDATE SET label=coalesce(excluded.label,label), picture=excluded.picture',
      ).run(subject, label, picture);
    },
    agentGeneration,
    historicalClient(id: string, provider: string | string[]) {
      // Revocation controls future writes. It does not change the author of past writes.
      return db
        .query<
          { client: string; ownerLabel: string | null },
          [string, string]
        >(`SELECT c.client,p.label AS ownerLabel FROM oauth_connections c
        JOIN oauth_accounts a ON c.account=a.id LEFT JOIN profiles p ON p.subject=a.subject
        WHERE c.id=? AND a.provider IN (SELECT value FROM json_each(?))`)
        .get(id, namespaces(provider));
    },
    oauthAccount(provider: string, subject: string, owner: string) {
      const generation = agentGeneration(subject, owner);
      if (!generation) return null;
      db.query('INSERT OR IGNORE INTO oauth_accounts VALUES(?,?,?,?)').run(
        crypto.randomUUID(),
        provider,
        subject,
        generation,
      );
      return db
        .query<{ id: string }, [string, string, string]>(
          'SELECT id FROM oauth_accounts WHERE provider=? AND subject=? AND generation=?',
        )
        .get(provider, subject, generation)!.id;
    },
    connections(provider: string | string[], me: string, owner: string) {
      return db
        .query<
          {
            id: string;
            subject: string;
            generation: string;
            clientLabel: string;
            clientOrigin: string;
            grantedAt: number;
            lastUsedAt: number | null;
            revokedAt: number | null;
            expiresAt: number;
            version: string;
          },
          [string, string, string]
        >(`SELECT c.id,a.subject,a.generation,k.label AS clientLabel,k.origin AS clientOrigin,c.grantedAt,c.lastUsedAt,c.revokedAt,c.expiresAt,c.version
        FROM oauth_connections c JOIN oauth_accounts a ON a.id=c.account JOIN oauth_clients k ON k.id=c.client
        WHERE a.provider IN (SELECT value FROM json_each(?1)) AND (?2=?3 OR a.subject=?2 OR
        (a.subject<>?3 AND EXISTS(SELECT 1 FROM admins WHERE subject=?2))) ORDER BY c.grantedAt DESC`)
        .all(namespaces(provider), me, owner)
        .map(({ subject, generation, revokedAt, expiresAt, ...row }) => ({
          ...row,
          subjectLabel: me === owner || isAdmin(me) ? adminLabel(subject) : profile(subject).label,
          mine: subject === me,
          state:
            revokedAt !== null || policy(subject).version !== generation
              ? 'revoked'
              : expiresAt <= Date.now()
                ? 'expired'
                : 'active',
          canDisconnect: revokedAt === null && expiresAt > Date.now() && policy(subject).version === generation,
        }));
    },
    disconnect(provider: string | string[], me: string, owner: string, id: string, version: string) {
      return !!db
        .query(`UPDATE oauth_connections SET revokedAt=?1,version=?2 WHERE id=?3 AND version=?4 AND revokedAt IS NULL AND account IN
        (SELECT a.id FROM oauth_accounts a WHERE a.provider IN (SELECT value FROM json_each(?5)) AND (?6=?7 OR a.subject=?6 OR
        (a.subject<>?7 AND EXISTS(SELECT 1 FROM admins WHERE subject=?6))))`)
        .run(Date.now(), crypto.randomUUID(), id, version, namespaces(provider), me, owner).changes;
    },
    connection(id: string, provider: string | string[], owner: string) {
      const row = db
        .query<{ subject: string; generation: string; client: string }, [string, string]>(
          `SELECT a.subject,a.generation,c.client FROM oauth_connections c JOIN oauth_accounts a ON c.account=a.id WHERE c.id=? AND a.provider IN (SELECT value FROM json_each(?)) AND c.revokedAt IS NULL AND c.expiresAt>unixepoch('subsec')*1000`,
        )
        .get(id, namespaces(provider));
      return row && agentGeneration(row.subject, owner) === row.generation ? row : null;
    },
    toggleAgents: db.transaction((s: string, enabled: boolean, previous: string, owner?: string) => {
      if ((s !== owner && !anyGrant(s)) || policy(s).version !== previous) return false;
      setPolicy(s, enabled);
      return true;
    }).immediate,
    request: db.transaction((s: string, b: string, level: GrantLevel | null, agents: boolean) => {
      const base = rank(s, b);
      if (!base || (level && levels.indexOf(level) + 1 <= base) || (agents && policy(s).enabled) || (!level && !agents))
        return false;
      return !!db
        .query("INSERT OR IGNORE INTO access_requests VALUES(?,?,?,?,?,'pending')")
        .run(crypto.randomUUID(), s, b, level, Number(agents)).changes;
    }).immediate,
    requests: (subject: string | null) =>
      db
        .query<AccessRequest, [string | null, string | null]>(
          'SELECT * FROM access_requests WHERE ? IS NULL OR subject=? ORDER BY rowid DESC',
        )
        .all(subject, subject),
    decide(
      id: string,
      approve: boolean,
      level: GrantLevel | null,
      agents: boolean,
      available: (subject: string, board: string) => boolean,
    ) {
      return atHead((attached) => {
        const row = db
          .query<AccessRequest, [string]>("SELECT * FROM access_requests WHERE id=? AND status='pending'")
          .get(id);
        if (!row) return false;
        if (approve) {
          if (!available(row.subject, row.board) || !rank(row.subject, row.board)) return false;
          if (
            (agents && !row.agents) ||
            (level &&
              (levels.indexOf(level) + 1 <= rank(row.subject, row.board) ||
                levels.indexOf(level) > levels.indexOf(row.level ?? 'read'))) ||
            (!level && !agents)
          )
            return false;
          if (level) writeGrant(row.subject, `board:${row.board}`, level, attached);
          if (agents) setPolicy(row.subject, true);
        }
        db.query('UPDATE access_requests SET status=?,level=?,agents=? WHERE id=?').run(
          approve ? 'approved' : 'denied',
          approve ? level : row.level,
          approve ? Number(agents) : row.agents,
          id,
        );
        return true;
      });
    },
    invite(
      provider: string,
      scope: Scope,
      level: GrantLevel,
      days: number,
      agents = false,
      creator: string | null = null,
    ) {
      const code = randomBytes(32).toString('base64url');
      const id = crypto.randomUUID();
      db.query(
        'INSERT INTO invites (id,digest,provider,scope,level,expires,agents,creator) VALUES (?,?,?,?,?,?,?,?)',
      ).run(id, digest(code), provider, scope, level, Date.now() + days * 86400000, Number(agents), creator);
      return { code, id };
    },
    invites: () =>
      db
        .query<Invite, []>('SELECT id,scope,level,expires,joined,revoked,agents FROM invites ORDER BY rowid DESC')
        .all(),
    revokeInvite: (id: string) =>
      db
        .query('UPDATE invites SET revoked=1 WHERE id=? AND revoked=0 AND joined IS NULL AND expires>?')
        .run(id, Date.now()).changes,
    redeem(provider: string | string[], code: string, subject: string, available: (scope: Scope) => boolean) {
      return atHead((attached) => {
        const invite = db
          .query<Invite, [string, string, number]>(`SELECT id,scope,level,expires,joined,revoked,agents FROM invites
          WHERE digest=? AND provider IN (SELECT value FROM json_each(?)) AND expires>? AND revoked=0 AND joined IS NULL`)
          .get(digest(code), namespaces(provider), Date.now());
        if (!invite || !available(invite.scope)) return null;
        if ((current.get(subject, invite.scope)?.rank ?? 0) < levels.indexOf(invite.level) + 1)
          writeGrant(subject, invite.scope, invite.level, attached, !!invite.agents);
        db.query('UPDATE invites SET joined=? WHERE id=?').run(subject, invite.id);
        return invite.scope;
      });
    },
    /** Where a used link takes the person who accepted it. Reads live access and never grants any. */
    reopen(code: string, subject: string, available: (scope: Scope) => boolean) {
      const scope = db
        .query<{ scope: Scope }, [string, string]>('SELECT scope FROM invites WHERE digest=? AND joined=?')
        .get(digest(code), subject)?.scope;
      if (!scope || !available(scope)) return null;
      return (scope === 'canvas' ? current.get(subject, scope) : rank(subject, scope.slice(6))) ? scope : null;
    },
    /** Which tools to advertise, never authorization for a board operation. */
    discoveryLevel(subject: string): GrantLevel | null {
      const row = db
        .query<{ rank: number }, [string]>('SELECT rank FROM grants WHERE subject=? ORDER BY rank DESC LIMIT 1')
        .get(subject);
      return row ? (levels[row.rank - 1] ?? null) : null;
    },
    set(subject: string, scope: Scope, level: GrantLevel, expected?: GrantLevel | null, agents = false) {
      return atHead((attached) => {
        if (!matches(subject, scope, expected)) return false;
        writeGrant(subject, scope, level, attached, agents);
        return true;
      });
    },
    revoke(subject: string, scope: Scope, expected?: GrantLevel) {
      return atHead(() => {
        if (!matches(subject, scope, expected)) return false;
        if (db.query('DELETE FROM grants WHERE subject = ? AND scope = ?').run(subject, scope).changes) {
          if (anyGrant(subject)) supersede(subject, scope);
          else {
            setPolicy(subject, Boolean(policy(subject).enabled));
            endAdmin(subject);
          }
        }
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
    isShared(board: string, owner: string) {
      return !!db
        .query("SELECT 1 FROM grants WHERE scope IN ('canvas',?) AND subject<>? LIMIT 1")
        .get(`board:${board}`, owner);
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
      return levels[rank(subject, boardId) - 1] ?? null;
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
