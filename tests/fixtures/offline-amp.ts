// Deterministic substitute for the external Amp client. Run only from the local launch audit.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2);
const copilot = args.includes('--additional-mcp-config');
const config = JSON.parse(args[args.indexOf(copilot ? '--additional-mcp-config' : '--mcp-config') + 1]!);
const server = (config.mcpServers ?? config)['pmx-canvas-local'];
assert.equal(server.env.PMX_CANVAS_WORKSPACE_ROOT, process.cwd());
const first = !args.includes('continue') && !args.includes('--resume');
const task = first ? args[args.indexOf(config.mcpServers ? '-p' : '-x') + 1]! : await Bun.stdin.text();
const uuid = '95d0164c-9d9e-41d2-8ded-b69fb41db4bb';
if (first) {
  assert.match(task, /Selected cards.*"Local note" \(id /s);
  assert.match(task, /private threadKey UUID.*canvas_messages/);
  if (config.mcpServers) assert.ok(args.some((arg) => arg.includes('canvas_messages')));
  console.log(
    JSON.stringify(
      copilot
        ? { type: 'session.start', data: { sessionId: uuid } }
        : { session_id: config.mcpServers ? uuid : 'T-offline-audit' },
    ),
  );
} else {
  if (config.mcpServers) assert.equal(args[args.indexOf('--resume') + 1], uuid);
  else assert.deepEqual(args.slice(0, 3), ['threads', 'continue', 'T-offline-audit']);
  assert.equal(task, 'Record the follow-up');
}
const client = new Client({ name: 'offline-audit', version: '1' });
try {
  await client.connect(new StdioClientTransport({ ...server, cwd: process.cwd(), stderr: 'inherit' }));
  const peers = await client.callTool({
    name: 'canvas_messages',
    arguments: { action: 'peers', threadKey: crypto.randomUUID() },
  });
  assert.notEqual(peers.isError, true);
  const result = await client.callTool({
    name: 'canvas_node',
    arguments: {
      action: 'add',
      type: 'markdown',
      title: first ? 'Initial result' : 'Steered result',
      content: first ? 'Read the local note.' : task,
    },
  });
  assert.notEqual(result.isError, true);
} finally {
  await client.close();
}
