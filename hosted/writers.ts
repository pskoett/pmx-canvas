import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { boardGrants } from './grants.js';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export class WriterExists extends Error {}

export function writerStore(directory: string) {
  const db = new Database(join(directory, 'writers.sqlite'), { create: true });
  db.exec('CREATE TABLE IF NOT EXISTS writers (name TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE)');
  if (!db.query("SELECT 1 FROM pragma_table_info('writers') WHERE name='sponsor'").get())
    db.exec('ALTER TABLE writers ADD COLUMN sponsor TEXT');
  if (!db.query("SELECT 1 FROM pragma_table_info('writers') WHERE name='generation'").get())
    db.exec("ALTER TABLE writers ADD COLUMN generation TEXT NOT NULL DEFAULT 'initial'");
  return {
    list: () =>
      db
        .query<{ name: string; sponsor: string | null; digest: string; generation: string }, []>(
          'SELECT name, sponsor, digest,generation FROM writers ORDER BY name',
        )
        .all()
        .map(({ name, sponsor, digest: hash, generation }) => ({ name, sponsor, version: digest(hash), generation })),
    issue(name: string, sponsor: string, generation = 'initial') {
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
        throw new Error('Use a lowercase writer name (1-63 letters, digits or hyphens).');
      if (!sponsor.trim()) throw new Error('Expected a sponsor principal ID.');
      const token = randomBytes(32).toString('base64url');
      if (
        !db
          .query('INSERT OR IGNORE INTO writers (name, digest, sponsor,generation) VALUES (?, ?, ?,?)')
          .run(name, digest(token), sponsor, generation).changes
      )
        throw new WriterExists('Writer exists. Revoke it before reissuing.');
      return token;
    },
    revoke(name: string, version?: string) {
      if (version === undefined) return db.query('DELETE FROM writers WHERE name = ?').run(name).changes;
      const row = db.query<{ digest: string }, [string]>('SELECT digest FROM writers WHERE name=?').get(name);
      return row && digest(row.digest) === version
        ? db.query('DELETE FROM writers WHERE name=? AND digest=?').run(name, row.digest).changes
        : 0;
    },
    identify(header: string | null) {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1];
      return token
        ? db
            .query<{ name: string; sponsor: string; generation: string }, [string]>(
              'SELECT name, sponsor,generation FROM writers WHERE digest = ? AND sponsor IS NOT NULL',
            )
            .get(digest(token))
        : undefined;
    },
    close: () => db.close(true),
  };
}

if (import.meta.main) {
  const [action, name, sponsor] = process.argv.slice(2);
  const directory = process.env.AMP_DEPLOYMENT_DATA_DIRECTORY;
  if (!directory || !name || !['issue', 'revoke'].includes(action) || (action === 'issue' && !sponsor))
    throw new Error('Usage in deployment: writers.ts issue <writer-name> <principal-id> | revoke <writer-name>');
  const writers = writerStore(directory);
  try {
    if (action === 'issue') {
      const grants = boardGrants(directory);
      try {
        const policy = grants.policy(sponsor!);
        if (!policy.enabled && sponsor !== process.env.PMX_OWNER_ID)
          throw new Error('Agent access is off for this person.');
        console.log(writers.issue(name, sponsor!, policy.version));
      } finally {
        grants.close();
      }
    } else writers.revoke(name);
  } finally {
    writers.close();
  }
}
