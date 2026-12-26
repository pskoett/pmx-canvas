import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// Core trees that must remain host-agnostic (no @github/copilot-sdk import).
const CORE_TREES = ['src/server', 'src/mcp', 'src/cli', 'src/shared', 'src/json-render', 'src/client'];

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function readFile(relPath: string): string {
  return readFileSync(join(repoRoot, relPath), 'utf-8');
}

/** Concatenate every source file under a directory (for registry op lookups). */
function readDir(relPath: string): string {
  return walkFiles(join(repoRoot, relPath))
    .map((file) => readFileSync(file, 'utf-8'))
    .join('\n');
}

describe('AX neutral-primitive parity and host isolation', () => {
  test('no core source imports @github/copilot-sdk', () => {
    const offenders: string[] = [];
    for (const tree of CORE_TREES) {
      for (const file of walkFiles(join(repoRoot, tree))) {
        const source = readFileSync(file, 'utf-8');
        if (source.includes('@github/copilot-sdk')) {
          offenders.push(file.slice(repoRoot.length));
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('AX operations have SDK, HTTP, MCP and CLI declarations', () => {
    const sdk = readFile('src/server/index.ts');
    const opsRegistry = readDir('src/server/operations/ops');
    const httpServer = readFile('src/server/server.ts') + opsRegistry;
    const mcp = readFile('src/mcp/server.ts') + opsRegistry;
    // The CLI command registrations live in per-domain modules under
    // src/cli/commands/ (plan-009 H3 split); concatenate the whole CLI tree.
    const cli = readDir('src/cli');
    const ops = [
      {
        label: 'agent-event',
        sdkMethod: 'recordAxEvent(',
        httpRoute: '/api/canvas/ax/event',
        mcpTool: "'canvas_record_ax_event'",
        cliCommand: "'ax event add',",
      },
      // Steering is deliberately absent: only the human workbench sends it, so it
      // has no SDK, MCP or CLI surface (server-api-ax covers the refusal).
      {
        label: 'timeline-read',
        sdkMethod: 'getAxTimeline(',
        httpRoute: '/api/canvas/ax/timeline',
        mcpTool: "'canvas_get_ax_timeline'",
        cliCommand: "'ax timeline',",
      },
      {
        label: 'context-reads',
        sdkMethod: 'getContextReads(',
        httpRoute: '/api/canvas/ax/context-reads',
        mcpTool: "'canvas_get_context_reads'",
        cliCommand: "'ax reads',",
      },
      {
        label: 'work-item-add',
        sdkMethod: 'addWorkItem(',
        httpRoute: '/api/canvas/ax/work',
        mcpTool: "'canvas_add_work_item'",
        cliCommand: "'ax work add',",
      },
      {
        label: 'work-item-update',
        sdkMethod: 'updateWorkItem(',
        httpRoute: '/api/canvas/ax/work/',
        mcpTool: "'canvas_update_work_item'",
        cliCommand: "'ax work update',",
      },
      {
        label: 'approval-request',
        sdkMethod: 'requestApproval(',
        httpRoute: '/api/canvas/ax/approval',
        mcpTool: "'canvas_request_approval'",
        cliCommand: "'ax approval request',",
      },
      {
        label: 'approval-resolve',
        sdkMethod: 'resolveApproval(',
        httpRoute: '/api/canvas/ax/approval/',
        mcpTool: "'canvas_resolve_approval'",
        cliCommand: "'ax approval resolve',",
      },
      {
        label: 'evidence-item',
        sdkMethod: 'addEvidence(',
        httpRoute: '/api/canvas/ax/evidence',
        mcpTool: "'canvas_add_evidence'",
        cliCommand: "'ax evidence add',",
      },
      {
        label: 'review-annotation',
        sdkMethod: 'addReviewAnnotation(',
        httpRoute: '/api/canvas/ax/review',
        mcpTool: "'canvas_add_review_annotation'",
        cliCommand: "'ax review add',",
      },
      {
        label: 'host-capability',
        sdkMethod: 'reportHostCapability(',
        httpRoute: '/api/canvas/ax/host-capability',
        mcpTool: "'canvas_report_host_capability'",
        cliCommand: "'ax host report',",
      },
      {
        label: 'node-interaction',
        sdkMethod: 'submitAxInteraction(',
        httpRoute: '/api/canvas/ax/interaction',
        mcpTool: "'canvas_ax_interaction'",
        cliCommand: "'ax interaction',",
      },
      {
        label: 'steering-delivery',
        sdkMethod: 'getPendingSteering(',
        httpRoute: '/api/canvas/ax/delivery/',
        mcpTool: "'canvas_claim_ax_delivery'",
        cliCommand: "'ax delivery list',",
      },
      {
        label: 'elicitation',
        sdkMethod: 'requestElicitation(',
        httpRoute: '/api/canvas/ax/elicitation',
        mcpTool: "'canvas_request_elicitation'",
        cliCommand: "'ax elicitation request',",
      },
      {
        label: 'mode-request',
        sdkMethod: 'requestMode(',
        httpRoute: '/api/canvas/ax/mode',
        mcpTool: "'canvas_request_mode'",
        cliCommand: "'ax mode request',",
      },
      {
        label: 'command',
        sdkMethod: 'invokeCommand(',
        httpRoute: '/api/canvas/ax/command',
        mcpTool: "'canvas_invoke_command'",
        cliCommand: "'ax command invoke',",
      },
      {
        label: 'policy',
        sdkMethod: 'setPolicy(',
        httpRoute: '/api/canvas/ax/policy',
        mcpTool: "'canvas_set_ax_policy'",
        cliCommand: "'ax policy set',",
      },
    ];

    const missing: string[] = [];
    for (const op of ops) {
      if (!sdk.includes(op.sdkMethod)) missing.push(`${op.label}: SDK ${op.sdkMethod}`);
      if (!httpServer.includes(op.httpRoute)) missing.push(`${op.label}: HTTP ${op.httpRoute}`);
      if (!mcp.includes(op.mcpTool)) missing.push(`${op.label}: MCP ${op.mcpTool}`);
      if (!cli.includes(op.cliCommand)) missing.push(`${op.label}: CLI ${op.cliCommand}`);
    }
    expect(missing).toEqual([]);
  });

  test('the new AX resources are registered on the MCP server', () => {
    const mcp = readFile('src/mcp/server.ts');
    expect(mcp).toContain("'canvas://ax-timeline'");
    expect(mcp).toContain("'canvas://ax-work'");
  });

  test('package.json files include the bundled Copilot adapter', () => {
    const pkg = JSON.parse(readFile('package.json')) as { files: string[] };
    expect(pkg.files).toContain('.github/extensions/pmx-canvas/');
  });

  test('the Copilot adapter and runtime only import Node, the SDK, and bundled helpers', () => {
    for (const file of ['extension.mjs', 'runtime.mjs']) {
      const source = readFile(`.github/extensions/pmx-canvas/${file}`);
      const importLines = source.split('\n').filter((line) => /^\s*import\s/.test(line));
      expect(importLines.length).toBeGreaterThan(0);
      for (const line of importLines) {
        const match = line.match(/from\s+["']([^"']+)["']/);
        expect(match).not.toBeNull();
        const specifier = match![1];
        const allowed =
          specifier.startsWith('node:') ||
          specifier.startsWith('@github/copilot-sdk') ||
          specifier === './steering-delivery.mjs' ||
          specifier === './runtime.mjs';
        expect(allowed).toBe(true);
      }
    }
  });
});
