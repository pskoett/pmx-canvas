// Opt-in consumer probe: the unmodified portable connector resolves its own pinned npm package.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startCanvasServer, stopCanvasServer } from '../../src/server/server.js';
import { createTestWorkspace, removeTestWorkspace } from '../unit/helpers.js';

const root = createTestWorkspace('first-connector-');
const plugin = resolve(process.argv[2] ?? 'plugins/pmx-canvas');
const client = new Client({ name: 'first-connector', version: '1' });
try {
  // Supply a disposable loopback workbench, never an existing user's daemon.
  const base = startCanvasServer({ workspaceRoot: root, port: 0, autoOpenBrowser: false, allowExternalMcp: false });
  assert(base);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve(plugin, 'start-mcp.mjs')],
      cwd: root,
      env: {
        PATH: process.env.PATH!,
        PMX_CANVAS_URL: base,
        PMX_CANVAS_WORKSPACE_ROOT: root,
        PMX_CANVAS_DISABLE_BROWSER_OPEN: '1',
      },
    }),
  );
  const catalog = async () =>
    (await client.listTools()).tools.flatMap((t) => {
      const action = t.inputSchema.properties?.action as { enum?: string[] } | undefined;
      return action?.enum?.map((a) => `${t.name}:${a}`) ?? [t.name];
    });
  const before = await catalog();
  assert(before.includes('canvas_connect_workspace'));
  assert.equal((await client.listResources()).resources.length, 0);
  const connection = await client.callTool({ name: 'canvas_connect_workspace', arguments: { workspaceRoot: root } });
  const target = connection.structuredContent;
  assert(
    !connection.isError &&
      target &&
      typeof target === 'object' &&
      'workspaceRoot' in target &&
      target.workspaceRoot === root,
  );
  const after = await catalog();
  const guide = (await client.readResource({ uri: 'skill://pmx-canvas/SKILL.md' })).contents[0];
  assert(guide && 'text' in guide && typeof guide.text === 'string' && guide.text.includes('name: pmx-canvas'));
  const ref = await client.readResource({ uri: 'skill://pmx-canvas/references/html-primitives.md' });
  assert(ref.contents.length);
  console.log({
    pin: client.getServerVersion()?.version,
    guideDigest: new Bun.CryptoHasher('sha256').update(guide.text).digest('hex'),
    onlyBefore: before.filter((a) => !after.includes(a)),
    onlyAfter: after.filter((a) => !before.includes(a)),
  });
} finally {
  await client.close();
  stopCanvasServer();
  removeTestWorkspace(root);
}
