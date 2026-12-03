// Deterministic substitute for the external Amp client. Run only from the local launch audit.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2);
const server = JSON.parse(args[args.indexOf('--mcp-config') + 1]!)['pmx-canvas-local'];
assert.equal(server.env.PMX_CANVAS_WORKSPACE_ROOT, process.cwd());
const first = args[0] === '-x';
const task = first ? args[1]! : await Bun.stdin.text();
if (first) {
  assert.match(task, /Selected cards.*"Local note" \(id /s);
  console.log(JSON.stringify({ session_id: 'T-offline-audit' }));
} else {
  assert.deepEqual(args.slice(0, 3), ['threads', 'continue', 'T-offline-audit']);
  assert.equal(args.at(-1), '-x');
  assert.equal(task, 'Record the follow-up');
}
const client = new Client({ name: 'offline-audit', version: '1' });
try {
  await client.connect(new StdioClientTransport({ ...server, cwd: process.cwd(), stderr: 'inherit' }));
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
