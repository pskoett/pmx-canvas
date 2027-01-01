// The app owns both foreground servers. Only the native window receives the one-use owner URL.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

process.umask(0o077);
const resources = import.meta.dirname;
const data = process.cwd();
const pi = join(data, 'Roam');
const boards = join(data, 'Boards');
mkdirSync(boards, { recursive: true });
cpSync(join(resources, 'plugin'), join(pi, 'plugins', 'pmx'), { recursive: true });
const cli = join(resources, 'node_modules/@earendil-works/pi-roam/dist/pi-roam.js');
const children = new Set();
let closing = false;
function stop(code) {
  if (closing && code !== 0) return;
  closing = true;
  for (const child of children) child.kill();
  process.exitCode = code;
  process.stdin.destroy();
}
process.stdin.resume().on('end', () => stop(0));
process.on('SIGTERM', () => stop(0));
function start(executable, args) {
  const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'inherit'] });
  children.add(child);
  child.on('error', () => stop(1));
  child.on('exit', () => {
    children.delete(child);
    stop(1);
  });
}
async function port() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const value = socket.address().port;
  socket.close();
  return value;
}
async function ready(url, accepts) {
  for (let i = 0; i < 165 && !closing; i++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok && (await accepts(response))) return;
    await delay(i < 20 ? 50 : 200);
  }
  throw new Error('Local server unavailable');
}
try {
  const canvas = await port();
  process.env.PMX_ROAM_SECRET = randomBytes(32).toString('hex');
  process.env.PMX_CANVAS_PORT = String(canvas);
  process.env.PMX_ROAM_SKILLS = join(resources, 'node_modules/pmx-canvas/skills/pmx-canvas');
  process.env.PMX_ROAM_EXTRACT = join(resources, 'extraction/extract.mjs');
  process.env.PMX_ROAM_LINKS = join(data, 'BoardLinks');
  mkdirSync(process.env.PMX_ROAM_LINKS, { recursive: true });
  process.env.PMX_CANVAS_WORKSPACE_ROOT = boards;
  start(join(resources, 'bun'), [join(resources, 'node_modules/pmx-canvas/src/cli/index.ts'), '--no-open', '--theme=daylight', `--port=${canvas}`]);
  let roam = await port();
  while (roam === canvas) roam = await port();
  start(process.execPath, [cli, 'server', '--dir', pi, '--port', String(roam), '--host', '127.0.0.1']);
  const origin = `http://127.0.0.1:${roam}`;
  await Promise.all([
    ready(`http://127.0.0.1:${canvas}/health`, async (response) => (await response.json()).workspace === boards),
    ready(origin, () => true),
  ]);
  const login = execFileSync(process.execPath, [cli, 'login', '--link', '--dir', pi], { encoding: 'utf8', timeout: 15000 });
  const link = login.match(/http:\/\/127\.0\.0\.1:\d+\/_pi-roam\/sign-in\/owner\/#[\w-]+/)?.[0];
  if (!link || new URL(link).origin !== origin || closing) throw new Error('Owner link unavailable');
  process.stdout.write(`${canvas} ${link}\n`);
} catch {
  stop(1);
}
