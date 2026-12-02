// Library backup commands (plan 012): backup, backup status, backup schedule, restore.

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
import { dirname, join, resolve } from 'node:path';
import {
  cmd,
  die,
  getStringFlag,
  invokeOperation,
  optionalNumberFlag,
  output,
  parseFlags,
  showCommandHelp,
} from '../shared.js';

function backupArgs(command: string, args: string[], supported: string[]) {
  const parsed = parseFlags(args, { boolFlags: ['off'] });
  const allowed = new Set(['help', 'h', ...supported]);
  const unknown = Object.keys(parsed.flags).find((flag) => !allowed.has(flag));
  if (unknown) die(`Unknown ${command} flag: --${unknown}`, `Run: pmx-canvas ${command} --help`);
  for (const name of ['to', 'keep', 'every', 'data-dir']) {
    if (parsed.flags[name] === true || parsed.flags[name] === '')
      die(`Missing value for --${name}`, `Run: pmx-canvas ${command} --help`);
  }
  return parsed;
}

// Uploaded originals are BLOBs in canvas.db. Never enumerate or copy its sibling operator stores.
async function checkContent(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    if (db.query('PRAGMA integrity_check').values()[0]?.[0] !== 'ok')
      throw Error('Canvas database integrity check failed.');
    db.query('SELECT 1 FROM attachment_bytes, nodes LIMIT 0').get();
  } finally {
    db.close(true);
  }
  const hash = new Bun.CryptoHasher('sha256');
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest('hex');
}

async function backupContent(directory: string, folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const bundle = mkdtempSync(join(folder, 'canvas-'));
  const file = join(bundle, 'canvas.db');
  try {
    const source = new Database(join(directory, '.pmx-canvas', 'canvas.db'), { readonly: true });
    try {
      source.run('VACUUM INTO ?', [file]);
    } finally {
      source.close(true);
    }
    // The content DB also contains live instructions. A recovery is a new deployment,
    // not permission to run the old schedule or deliver work to a reissued writer name.
    const snapshot = new Database(file);
    try {
      snapshot.exec(`DELETE FROM meta WHERE key GLOB 'backup_*';
        DELETE FROM ax_steering_deliveries;
        DELETE FROM ax_steering;
        UPDATE document_imports SET status='cancelled', requested_by=NULL WHERE status='requested'`);
    } finally {
      snapshot.close(true);
    }
    const sha256 = await checkContent(file);
    writeFileSync(join(bundle, 'manifest.json'), `${JSON.stringify({ format: 'pmx-content-v1', sha256 })}\n`);
    return { bundle, sha256 };
  } catch (error) {
    rmSync(bundle, { recursive: true, force: true });
    throw error;
  }
}

async function restoreContent(bundle: string, directory: string) {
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
    if ((await checkContent(file)) !== manifest.sha256) throw Error('Canvas backup checksum mismatch.');
    renameSync(stage, target);
    return { directory: target, sha256: manifest.sha256 };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

cmd(
  'backup',
  'Back up every board to a folder (safe while the server runs)',
  [
    'pmx-canvas backup',
    'pmx-canvas backup --to ~/Backups/pmx --keep 14',
    'pmx-canvas backup --data-dir /data --to /backups',
  ],
  async (args) => {
    const { flags } = backupArgs('backup', args, ['to', 'keep', 'data-dir']);
    if (flags.help || flags.h) return showCommandHelp('backup');
    const to = getStringFlag(flags, 'to');
    const directory = getStringFlag(flags, 'data-dir') ?? process.env.PMX_CANVAS_DATA_DIR;
    if (directory !== undefined) {
      if (!directory.trim() || flags.keep)
        die('Hosted backup requires a data directory and does not prune old backups.');
      return output(await backupContent(directory, to ?? join(directory, 'backups')));
    }
    const keep = optionalNumberFlag(flags, 'keep', 'pmx-canvas backup --keep <n>');
    output(await invokeOperation('backup.run', { ...(to ? { to: resolve(to) } : {}), ...(keep ? { keep } : {}) }));
  },
);

cmd('backup status', 'Show the backup folder, schedule and backups', ['pmx-canvas backup status'], async (args) => {
  const { flags } = backupArgs('backup status', args, []);
  if (flags.help || flags.h) return showCommandHelp('backup status');
  output(await invokeOperation('backup.status', {}));
});

cmd(
  'backup schedule',
  'Back up on a schedule, run by the server',
  ['pmx-canvas backup schedule --every 24h --keep 14 --to ~/Backups/pmx', 'pmx-canvas backup schedule --off'],
  async (args) => {
    const { flags } = backupArgs('backup schedule', args, ['every', 'off', 'to', 'keep']);
    if (flags.help || flags.h) return showCommandHelp('backup schedule');
    const every = flags.off ? 'off' : getStringFlag(flags, 'every');
    if (!every) die('Usage: pmx-canvas backup schedule --every <30m|24h|7d> [--keep <n>] [--to <folder>] | --off');
    const to = getStringFlag(flags, 'to');
    const keep = optionalNumberFlag(flags, 'keep', 'pmx-canvas backup schedule --keep <n>');
    output(
      await invokeOperation('backup.schedule', {
        every,
        ...(to ? { to: resolve(to) } : {}),
        ...(keep ? { keep } : {}),
      }),
    );
  },
);

cmd(
  'restore',
  'Replace every board with a backup (the current file is kept as canvas.db.before-restore)',
  [
    'pmx-canvas restore ~/Backups/pmx/canvas-20260927T090000000Z.db',
    'pmx-canvas restore /backups/canvas-XXXXXX --data-dir /data/recovered',
  ],
  async (args) => {
    const { positional, flags } = backupArgs('restore', args, ['data-dir']);
    if (flags.help || flags.h) return showCommandHelp('restore');
    const file = positional[0];
    if (!file) die('Usage: pmx-canvas restore <backup-file>');
    const directory = getStringFlag(flags, 'data-dir') ?? process.env.PMX_CANVAS_DATA_DIR;
    if (directory !== undefined) {
      if (!directory.trim()) die('Hosted restore requires a new data directory.');
      return output(await restoreContent(file, directory));
    }
    output(await invokeOperation('backup.restore', { file: resolve(file) }));
  },
);
