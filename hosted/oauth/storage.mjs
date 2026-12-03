import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Provider payloads can contain bearer identifiers and client state. Keep lookup keys
// keyed and payloads sealed, including the provider's own persistent signing key.
export function storage(file, secret, policy) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS records(model TEXT, id TEXT, uid TEXT, grantId TEXT,
    payload BLOB, expires INTEGER, consumed INTEGER, PRIMARY KEY(model,id));
    CREATE INDEX IF NOT EXISTS grants ON records(grantId);
    CREATE INDEX IF NOT EXISTS sessions ON records(model,uid);`);
  // This label is part of the on-disk format. Renaming it would make existing issuer records unreadable.
  const key = hkdfSync('sha256', secret, '', 'pilot records', 32);
  const hash = (v) => (v ? createHmac('sha256', secret).update(v).digest('hex') : null);
  return class Adapter {
    constructor(model) {
      this.model = model;
    }
    upsert(id, payload, ttl) {
      const iv = randomBytes(12);
      const enc = createCipheriv('aes-256-gcm', key, iv);
      const recordId = hash(id);
      enc.setAAD(Buffer.from(`${this.model}:${recordId}`));
      const data = Buffer.concat([enc.update(JSON.stringify(payload)), enc.final()]);
      db.prepare('DELETE FROM records WHERE expires <= unixepoch()').run();
      db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?,?,?,?,NULL)').run(
        this.model,
        recordId,
        hash(payload.uid),
        hash(payload.grantId),
        Buffer.concat([iv, enc.getAuthTag(), data]),
        ttl ? Math.ceil(Date.now() / 1000) + ttl : null,
      );
    }
    read(row) {
      if (!row) return undefined;
      const data = Buffer.from(row.payload);
      const dec = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      dec.setAuthTag(data.subarray(12, 28));
      dec.setAAD(Buffer.from(`${this.model}:${row.id}`));
      const payload = JSON.parse(Buffer.concat([dec.update(data.subarray(28)), dec.final()]).toString());
      return row.consumed ? { ...payload, consumed: row.consumed } : payload;
    }
    find(id) {
      const payload = this.read(
        db
          .prepare('SELECT * FROM records WHERE model=? AND id=? AND (expires IS NULL OR expires>unixepoch())')
          .get(this.model, hash(id)),
      );
      const family = this.model === 'Grant' ? id : payload?.grantId;
      return family && !policy.liveGrant(family) ? undefined : payload;
    }
    findByUid(uid) {
      return this.read(
        db.prepare('SELECT * FROM records WHERE model=? AND uid=? AND expires>unixepoch()').get(this.model, hash(uid)),
      );
    }
    destroy(id) {
      db.prepare('DELETE FROM records WHERE model=? AND id=?').run(this.model, hash(id));
      if (this.model === 'Grant') policy.revoke(id);
    }
    consume(id) {
      if (
        !db
          .prepare('UPDATE records SET consumed=unixepoch() WHERE model=? AND id=? AND consumed IS NULL')
          .run(this.model, hash(id)).changes
      )
        throw new Error('Already consumed');
    }
    revokeByGrantId(id) {
      policy.revoke(id);
      db.prepare('DELETE FROM records WHERE grantId=?').run(hash(id));
    }
  };
}
