// If this test fails, you renamed/removed a public MCP tool. That is a
// breaking change. Update CHANGELOG and this list deliberately.
//
// Pre-refactor safety net for the operation-registry refactor: the literal
// lists below were generated from a real listTools/listResources call against
// the current MCP server and freeze the public MCP surface. Per-skill resources
// (canvas://skills/<name>) track the skills/ directory contents and are
// intentionally NOT frozen by name.
//
// plan-006 through plan-008 (MCP tool consolidation) grew this list ADDITIVELY
// across v0.2, landing at 84 tools: 69 legacy single-purpose tools + 15
// action-discriminated composites (canvas_node, canvas_render, canvas_edge,
// canvas_group, canvas_history, canvas_view, canvas_query, canvas_webview,
// canvas_app, canvas_ax_state, canvas_ax_work, canvas_ax_gate,
// canvas_ax_timeline, canvas_ax_delivery, canvas_intent). Every composite
// action dispatched to an already-registered op, so the composite was
// byte-identical to its legacy standalone by construction.
//
// v0.3.0 is the SHRINK: per docs/api-stability.md's deprecate-one-minor-before-
// removal rule, the 57 legacy single-purpose tools folded by a composite are
// REMOVED (registration-suppressed via `compositeFoldedOpNames` in
// src/server/operations/composites.ts + the filter in
// src/server/operations/mcp.ts `registerOperationTools`) — the op itself is
// untouched and stays reachable through its composite (or canvas_batch). Three
// hand-registered tools with no composite of their own (canvas_add_html_node,
// canvas_add_html_primitive, canvas_refresh_webpage_node — folded into
// canvas_node add/update params) were deleted outright from src/mcp/server.ts.
// v0.3.0 dropped the surface from 84 to 27, keeping the 6 legacy snapshot
// tools deprecated (the canvas_snapshot composite name collided with the
// legacy save-snapshot tool, so it could not land additively).
//
// v0.4.0 completed the fold: the canvas_snapshot COMPOSITE ships (actions
// save | list | restore | delete | gc | diff), repurposing the freed name and
// removing the 6 deprecated snapshot standalones the same way v0.3.0 folded
// everything else. 0.7 added the canvas_board composite (plan 012).
// Surface: 27 tools = 18 composites + canvas_messages, canvas_help, canvas_batch,
// canvas_pin_nodes, canvas_invoke_command, canvas_ax_interaction,
// canvas_ingest_activity, canvas_screenshot, canvas_board_image.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createTestWorkspace, getAvailablePort, removeTestWorkspace } from './helpers.ts';

const mcpServerPath = fileURLToPath(new URL('../../src/mcp/server.ts', import.meta.url));

const FROZEN_TOOL_NAMES = [
  'canvas_app',
  'canvas_ax_delivery',
  'canvas_ax_gate',
  'canvas_ax_interaction',
  'canvas_ax_state',
  'canvas_ax_timeline',
  'canvas_ax_work',
  'canvas_batch',
  'canvas_board',
  'canvas_board_image',
  'canvas_edge',
  'canvas_group',
  'canvas_help',
  'canvas_history',
  'canvas_import',
  'canvas_ingest_activity',
  'canvas_intent',
  'canvas_invoke_command',
  'canvas_messages',
  'canvas_node',
  'canvas_pin_nodes',
  'canvas_query',
  'canvas_render',
  'canvas_screenshot',
  'canvas_snapshot',
  'canvas_view',
  'canvas_webview',
];

const FROZEN_RESOURCE_URIS = [
  'canvas://ax',
  'canvas://ax-context',
  'canvas://ax-delivery',
  'canvas://ax-pending-steering',
  'canvas://ax-timeline',
  'canvas://ax-work',
  'canvas://boards',
  'canvas://code-graph',
  'canvas://history',
  'canvas://layout',
  'canvas://pinned-context',
  'canvas://schema',
  'canvas://skills',
  'canvas://spatial-context',
  'canvas://summary',
];

let workspaceRoot: string;
let client: Client;
let transport: StdioClientTransport;

beforeAll(async () => {
  workspaceRoot = createTestWorkspace('pmx-canvas-mcp-freeze-');
  const port = await getAvailablePort();
  transport = new StdioClientTransport({
    command: 'bun',
    args: ['run', mcpServerPath],
    cwd: workspaceRoot,
    env: {
      ...process.env,
      PMX_CANVAS_DISABLE_BROWSER_OPEN: '1',
      PMX_CANVAS_PORT: String(port),
    },
    stderr: 'pipe',
  });
  client = new Client({ name: 'pmx-canvas-mcp-freeze-test', version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);
}, 30000);

afterAll(async () => {
  await client?.close();
  await transport?.close();
  if (workspaceRoot) removeTestWorkspace(workspaceRoot);
});

describe('MCP public surface freeze', () => {
  test('the sorted tool-name list matches the frozen 27-tool list exactly', async () => {
    const tools = await client.listTools();
    const sortedNames = tools.tools.map((tool) => tool.name).sort();
    expect(FROZEN_TOOL_NAMES).toHaveLength(27);
    expect(sortedNames).toEqual(FROZEN_TOOL_NAMES);
  }, 30000);

  test('the bundled skill quick reference matches live composite discovery', async () => {
    const { tools } = await client.listTools();
    const skill = await Bun.file(new URL('../../skills/pmx-canvas/SKILL.md', import.meta.url)).text();
    expect(skill).toContain('(references/workbench-workflows.md#current-mcp-composites)');
    const reference = await Bun.file(
      new URL('../../skills/pmx-canvas/references/workbench-workflows.md', import.meta.url),
    ).text();
    const composites = tools.filter((tool) => tool.inputSchema.properties?.action);
    const docs = await Bun.file(new URL('../../docs/mcp.md', import.meta.url)).text();
    expect(docs).toContain(`**${tools.length} tools**`);
    expect(docs).toContain(`${composites.length} composites plus ${tools.length - composites.length} standalones.`);
    expect(reference).toContain(`Prefer the ${composites.length} composite MCP tools`);
    expect(reference).toContain(
      `**${tools.length} tools**: the ${composites.length} composites below plus ${tools.length - composites.length} standalones`,
    );
    const table = reference.split('## Current MCP Composites')[1]!.split('Important routing:')[0]!;
    const rows = [...table.matchAll(/^\| `(canvas_\w+)` \| (.+) \|$/gm)];
    expect(rows.map((row) => row[1]).sort()).toEqual(composites.map((tool) => tool.name).sort());
    for (const tool of composites) {
      const row = rows.find((row) => row[1] === tool.name)!;
      const documentedActions = [...row[2]!.split(' with ')[0]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
      const actionSchema = tool.inputSchema.properties!.action as { enum: string[] };
      expect(documentedActions.sort(), tool.name).toEqual([...actionSchema.enum].sort());
    }
  }, 30000);

  test('local skill routes Web App files to the SDK, not a removed MCP or CLI builder', async () => {
    for (const path of ['SKILL.md', 'references/full-reference.md', 'references/workbench-workflows.md']) {
      const { contents } = await client.readResource({ uri: `skill://pmx-canvas/${path}` });
      const resource = contents[0]!;
      if (!('text' in resource)) throw new Error(`Expected Markdown for ${path}`);
      const text = resource.text;
      expect(text, path).toContain('Web App');
      expect(text, path).toContain('openWebArtifactInCanvas');
      expect(text, path).not.toMatch(/web-artifact build|node add --type web-artifact|action:\s*['"]build-artifact/);
    }
    const { tools } = await client.listTools();
    const app = tools.find((tool) => tool.name === 'canvas_app')!;
    expect(app.inputSchema.properties?.action).toMatchObject({ enum: expect.not.arrayContaining(['build-artifact']) });
  });

  test('the fixed resource URI list matches the frozen 15-resource list exactly', async () => {
    const resources = await client.listResources();
    const uris = resources.resources.map((resource) => resource.uri);

    // Per-skill resources are derived from skills/ content and may grow or
    // shrink without being an API break — but everything that is not a
    // per-skill resource must match the frozen list exactly.
    const isSkill = (uri: string) => uri.startsWith('canvas://skills/') || uri.startsWith('skill://');
    const fixedUris = uris.filter((uri) => !isSkill(uri)).sort();
    expect(FROZEN_RESOURCE_URIS).toHaveLength(15);
    expect(fixedUris).toEqual(FROZEN_RESOURCE_URIS);
  }, 30000);
});
