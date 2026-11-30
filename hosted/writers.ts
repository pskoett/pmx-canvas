import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export function writerStore(directory: string) {
  const db = new Database(join(directory, 'writers.sqlite'), { create: true });
  db.exec('CREATE TABLE IF NOT EXISTS writers (name TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE)');
  return {
    issue(name: string) {
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
        throw new Error('Use a lowercase writer name (1-63 letters, digits or hyphens).');
      const token = randomBytes(32).toString('base64url');
      if (!db.query('INSERT OR IGNORE INTO writers VALUES (?, ?)').run(name, digest(token)).changes)
        throw new Error('Writer exists. Revoke it before reissuing.');
      return token;
    },
    revoke: (name: string) => db.query('DELETE FROM writers WHERE name = ?').run(name).changes,
    identify(header: string | null) {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1];
      return token
        ? db.query<{ name: string }, [string]>('SELECT name FROM writers WHERE digest = ?').get(digest(token))?.name
        : undefined;
    },
    close: () => db.close(true),
  };
}

if (import.meta.main) {
  const [action, name] = process.argv.slice(2);
  const directory = process.env.AMP_DEPLOYMENT_DATA_DIRECTORY;
  if (!directory || !name || !['issue', 'revoke'].includes(action))
    throw new Error('Usage in deployment: writers.ts issue|revoke <writer-name>');
  const writers = writerStore(directory);
  try {
    if (action === 'issue') console.log(writers.issue(name));
    else writers.revoke(name);
  } finally {
    writers.close();
  }
}
