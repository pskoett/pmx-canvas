import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
export async function withBox(
  run: (box: { origin: string; boards: [string, string]; writer?: string }) => Promise<void>,
  mode?: 'oauth' | 'sessions' | 'messages' | 'webmcp' | 'writer' | 'voting' | 'viewers' | 'edge-authors' | 'card-app',
) {
  const root = mkdtempSync(join(tmpdir(), 'pmx-viewers-'));
  const server = spawn('bun', ['tests/e2e/box-navigation-fixture.ts', root, ...(mode ? [mode] : [])], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PMX_CANVAS_DB_PATH: join(root, '.pmx-canvas', 'canvas.db') },
  });
  const exited = once(server, 'exit');
  try {
    const lines = createInterface({ input: server.stdout });
    const [line] = await once(lines, 'line');
    await run(JSON.parse(line));
  } finally {
    server.kill();
    await exited;
    rmSync(root, { force: true, recursive: true });
  }
}
