import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

// Run from the disposable consumer, using only its installed binary and HTTP API.
const root = realpathSync('.');
const port = process.argv[2];
const origin = `http://127.0.0.1:${port}`;
// Windows bin shims have a different PID from the daemon checked by ready().
const command = process.platform === 'win32'
  ? [process.execPath, resolve('node_modules/pmx-canvas/src/cli/index.ts')]
  : [resolve('node_modules/.bin/pmx-canvas')];
const start = () => Bun.spawn([...command, '--no-open', `--port=${port}`], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, PMX_CANVAS_WORKSPACE_ROOT: root },
  stdout: 'ignore', stderr: 'inherit',
});
async function ready(server) {
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    const health = await fetch(`${origin}/health`).then(r => r.json()).catch(() => null);
    if (health?.pid === server.pid && health.workspace === root) return;
    await Bun.sleep(100);
  }
  throw Error('Packed daemon did not serve the consumer workspace');
}
async function request(path, method, body) {
  const response = await fetch(origin + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  assert(response.ok, JSON.stringify(data));
  return data;
}

let server = start();
try {
  await ready(server);
  const { board } = await request('/api/canvas/boards', 'POST', { name: 'Crash recovery' });
  const open = () => request('/api/canvas/boards/open', 'POST', { id: board.id });
  await open();
  const { id } = await request('/api/canvas/node', 'POST', { type: 'markdown', content: 'Before' });
  const path = `/api/canvas/node/${id}`;
  const saved = await request(path, 'PATCH', { content: 'Acknowledged change', expectedBoardId: board.id });
  server.kill('SIGKILL');
  await server.exited;
  if (process.platform === 'win32') assert.notEqual(server.exitCode, 0);
  else assert.equal(server.signalCode, 'SIGKILL');
  server = start();
  await ready(server);
  await open();
  const reopened = await request(path, 'GET');
  assert.equal(reopened.id, id);
  assert.equal(reopened.data.content, 'Acknowledged change');
  assert(Number.isInteger(saved.contentRevision));
  assert.equal(reopened.contentRevision, saved.contentRevision);
  console.log(`Packed daemon restored the acknowledged edit at revision ${saved.contentRevision}`);
} finally {
  server.kill();
  await server.exited;
}
