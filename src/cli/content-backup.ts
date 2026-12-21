// The Box ships this entrypoint alone, without the standalone CLI or HTTP fallback.
import { Database } from 'bun:sqlite';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

async function checksum(path: string) {
  const hash = new Bun.CryptoHasher('sha256');
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest('hex');
}

function checkContent(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    if (db.query('PRAGMA integrity_check').values()[0]?.[0] !== 'ok')
      throw Error('Canvas database integrity check failed.');
    db.query('SELECT 1 FROM boards, nodes, board_changes LIMIT 0').get();
    if (
      db
        .query(`SELECT 1 FROM meta WHERE key GLOB 'backup_*'
      UNION ALL SELECT 1 FROM ax_steering UNION ALL SELECT 1 FROM ax_steering_deliveries
      UNION ALL SELECT 1 FROM document_imports WHERE status='requested' OR requested_by IS NOT NULL LIMIT 1`)
        .get()
    )
      throw Error('Backup contains live settings, steering or upload consent.');
    // SQLite integrity_check cannot detect a missing original or a valid BLOB with the wrong bytes.
    if (
      db
        .query(`SELECT 1 FROM attachments a LEFT JOIN attachment_bytes b ON b.sha256=a.sha256
      WHERE b.sha256 IS NULL OR b.size != a.size LIMIT 1`)
        .get()
    )
      throw Error('Missing or invalid attachment.');
    for (const { sha256, data, size } of db
      .query<{ sha256: string; data: Uint8Array; size: number }, []>('SELECT sha256, data, size FROM attachment_bytes')
      .iterate()) {
      if (data.byteLength !== size || new Bun.CryptoHasher('sha256').update(data).digest('hex') !== sha256)
        throw Error('Attachment checksum mismatch.');
    }
  } finally {
    db.close(true);
  }
}

export async function backupContent(directory: string, folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(folder, '.canvas-'));
  const file = join(stage, 'canvas.db');
  try {
    const source = new Database(join(directory, '.pmx-canvas', 'canvas.db'), { readonly: true });
    try {
      source.run('VACUUM INTO ?', [file]);
    } finally {
      source.close(true);
    }
    const snapshot = new Database(file);
    try {
      snapshot.exec(`PRAGMA secure_delete=ON;
        DELETE FROM meta WHERE key GLOB 'backup_*';
        DELETE FROM ax_steering_deliveries;
        DELETE FROM ax_steering;
        UPDATE document_imports SET status='cancelled', requested_by=NULL WHERE status='requested'`);
    } finally {
      snapshot.close(true);
    }
    checkContent(file);
    const sha256 = await checksum(file);
    writeFileSync(join(stage, 'manifest.json'), `${JSON.stringify({ format: 'pmx-content-v1', sha256 })}\n`);
    const bundle = join(folder, basename(stage).slice(1));
    renameSync(stage, bundle);
    return { bundle, sha256 };
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

export async function restoreContent(bundle: string, directory: string) {
  const target = resolve(directory);
  if (existsSync(target))
    throw Error('Restore requires a new data directory. Never restore over a live workspace or its grants.');
  const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8'));
  if (manifest?.format !== 'pmx-content-v1') throw Error('Not a PMX content backup.');
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(dirname(target), '.pmx-restore-'));
  try {
    mkdirSync(join(stage, '.pmx-canvas'));
    const file = join(stage, '.pmx-canvas', 'canvas.db');
    copyFileSync(join(bundle, 'canvas.db'), file);
    const sha256 = await checksum(file);
    if (sha256 !== manifest.sha256) throw Error('Canvas backup checksum mismatch.');
    checkContent(file);
    renameSync(stage, target);
    return { directory: target, sha256 };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [action, source, target, extra] = process.argv.slice(2);
  if (!source?.trim() || !target?.trim() || extra !== undefined || (action !== 'backup' && action !== 'restore'))
    throw Error('Usage: recovery.ts backup <data-dir> <folder> | restore <bundle> <new-data-dir>');
  console.log(JSON.stringify(await (action === 'backup' ? backupContent : restoreContent)(source, target)));
}
