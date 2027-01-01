import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const contents = realpathSync(join(process.argv[2], 'Contents'));
const resources = join(contents, 'Resources');
const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8', timeout: 75000 }).trim();
const version = path => JSON.parse(readFileSync(join(resources, path), 'utf8')).version;
const canvas = version('node_modules/pmx-canvas/package.json');
console.log('Canvas', canvas, 'Bun', run(join(resources, 'bun'), '--version'),
  'Node', run(join(resources, 'node'), '--version'), 'Pi Roam', version('node_modules/@earendil-works/pi-roam/package.json'),
  'plugin', version('plugin/plugin.json'));

const home = realpathSync(mkdtempSync(join(tmpdir(), 'pmx-smoke-')));
const boards = join(home, 'Library/Application Support/PMX Canvas Prototype/Boards');
async function launch(check) {
  const app = spawn(join(contents, 'MacOS/PMX Canvas'), [], {
    env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home }, stdio: 'ignore',
  });
  await once(app, 'spawn');
  let group;
  try {
    // Only the main window becomes opaque after WebKit signals launch readiness.
    run('swift', '-e', `import Cocoa
      let deadline = Date().addingTimeInterval(60)
      while Date() < deadline && kill(${app.pid}, 0) == 0 {
        let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as! [[String: Any]]
        if windows.contains(where: {
          $0["kCGWindowOwnerPID"] as? Int == ${app.pid} && $0["kCGWindowAlpha"] as? Double == 1 &&
          (($0["kCGWindowBounds"] as? [String: Double])?["Width"] ?? 0) >= 600
        }) { exit(0) }
        Thread.sleep(forTimeInterval: 0.25)
      }
      fatalError("PMX main window did not appear")`);

    // Foundation starts launch.mjs in its own process group with both servers.
    const processes = run('ps', '-axww', '-o', 'pid,ppid,pgid,command').split('\n').map(line => line.trim().split(/\s+/));
    const launcher = processes.find(row => Number(row[1]) === app.pid && row.at(-1).endsWith('/launch.mjs'));
    assert(launcher && launcher[0] === launcher[2], 'Missing packaged launcher group');
    group = -Number(launcher[0]);
    const children = processes.filter(row => row[1] === launcher[0] && row[2] === launcher[2]);
    const bun = children.find(row => row.some(arg => arg.endsWith('/pmx-canvas/src/cli/index.ts')));
    const roam = children.find(row => row.some(arg => arg.endsWith('/pi-roam/dist/pi-roam.js')) && row.includes('server'));
    assert(bun && roam, 'Missing Canvas or Pi Roam');
    const origin = `http://127.0.0.1:${bun.find(arg => arg.startsWith('--port=')).slice(7)}`;
    const request = async (path, body) => {
      const response = await fetch(origin + path, {
        method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
      assert(response.ok, `${path}: ${response.status}`);
      return response.json();
    };
    const health = await request('/health');
    assert.equal(health.pid, Number(bun[0]));
    assert.equal(health.workspace, boards);
    assert.equal(health.version, canvas);
    assert(health.ok && health.persistence.ok);
    const pi = await fetch(`http://127.0.0.1:${roam[roam.indexOf('--port') + 1]}/`, { signal: AbortSignal.timeout(5000) });
    assert(pi.ok, `Pi Roam: ${pi.status}`);
    await check(request);
    run('swift', '-e', `import Cocoa; guard NSRunningApplication(processIdentifier: ${app.pid})?.terminate() == true else { exit(1) }`);
    const [code] = await once(app, 'exit', { signal: AbortSignal.timeout(15000) });
    assert.equal(code, 0);
    assert.throws(() => process.kill(group, 0), { code: 'ESRCH' }, 'Packaged services survived quit');
    console.log(`App ${app.pid}, Canvas ${bun[0]} and Pi Roam ${roam[0]} started and stopped`);
  } catch (failure) {
    if (app.exitCode === null && !app.signalCode) {
      // A startup timeout can happen before we have sampled the process tree.
      if (!group) {
        const leader = run('ps', '-axo', 'pid,ppid,pgid').split('\n').map(line => line.trim().split(/\s+/))
          .find(([pid, parent, pgid]) => Number(parent) === app.pid && pid === pgid);
        if (leader) group = -Number(leader[0]);
      }
      app.kill('SIGKILL');
    }
    if (group) {
      try { process.kill(group, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    throw failure;
  }
}

try {
  let board, node;
  const openBoard = async request => {
    const opened = await request('/api/canvas/boards/open', { id: board.id });
    assert.equal(opened.activeBoardId, board.id);
  };
  await launch(async request => {
    ({ board } = await request('/api/canvas/boards', { name: 'Mac restart' }));
    await openBoard(request);
    node = await request('/api/canvas/node', { type: 'markdown', content: 'Saved before quit' });
  });
  await launch(async request => {
    await openBoard(request);
    const restored = await request(`/api/canvas/node/${node.id}`);
    assert.equal(restored.id, node.id);
    assert.equal(restored.data.content, 'Saved before quit');
  });
  console.log('Restored the board and note after native restart');
} finally {
  rmSync(home, { recursive: true, force: true });
}
