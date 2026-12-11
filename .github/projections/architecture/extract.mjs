// Extracts PMX Canvas's subsystem module graph for Projections:
// client, server, operations, mcp, cli, shared, json-render, hosted, and plugins,
// with the runtime imports between them, so PR diffs show structural impact
// and architectural boundaries can be enforced with `.rules.yaml`.
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
const { repository } = JSON.parse(readFileSync(0, 'utf8'));

const parsers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) };

const SUBSYSTEMS = [
  {
    id: 'subsystem:client-canvas',
    label: 'Client canvas',
    prefix: 'src/client/canvas/',
    layer: 'client',
    group: 'client',
  },
  {
    id: 'subsystem:client-nodes',
    label: 'Client nodes',
    prefix: 'src/client/nodes/',
    layer: 'client',
    group: 'client',
  },
  {
    id: 'subsystem:client-state',
    label: 'Client state',
    prefix: 'src/client/state/',
    layer: 'client',
    group: 'client',
  },
  { id: 'subsystem:client-core', label: 'Client shell', prefix: 'src/client/', layer: 'client', group: 'client' },
  {
    id: 'subsystem:server-ops',
    label: 'Operations ops',
    prefix: 'src/server/operations/ops/',
    layer: 'operations',
    group: 'server',
  },
  {
    id: 'subsystem:server-registry',
    label: 'Operations registry',
    prefix: 'src/server/operations/',
    layer: 'operations',
    group: 'server',
  },
  {
    id: 'subsystem:server-http',
    label: 'HTTP server',
    prefix: 'src/server/server.ts',
    exact: true,
    layer: 'server-entry',
    group: 'server',
  },
  {
    id: 'subsystem:server-sdk',
    label: 'SDK facade',
    prefix: 'src/server/index.ts',
    exact: true,
    layer: 'server-entry',
    group: 'server',
  },
  { id: 'subsystem:server-core', label: 'Server core', prefix: 'src/server/', layer: 'server', group: 'server' },
  { id: 'subsystem:mcp', label: 'MCP server', prefix: 'src/mcp/', layer: 'transport', group: 'transports' },
  { id: 'subsystem:cli', label: 'CLI', prefix: 'src/cli/', layer: 'transport', group: 'transports' },
  { id: 'subsystem:shared', label: 'Shared contracts', prefix: 'src/shared/', layer: 'shared', group: 'shared' },
  {
    id: 'subsystem:json-render-viewer',
    label: 'JSON render viewer',
    prefix: 'src/json-render/renderer/',
    layer: 'client',
    group: 'client',
  },
  {
    id: 'subsystem:json-render',
    label: 'JSON render catalog',
    prefix: 'src/json-render/',
    layer: 'server',
    group: 'server',
  },
];

function subsystemFor(file) {
  for (const sub of SUBSYSTEMS) {
    if (sub.exact ? file === sub.prefix : file.startsWith(sub.prefix)) return sub;
  }
  return null;
}

function resolveRelative(fromFile, spec, knownFiles) {
  const base = normalize(join(dirname(fromFile), spec)).replace(/\\/g, '/');
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    base.replace(/\.jsx$/, '.tsx'),
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ];
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

const allFiles = [...new Bun.Glob('src/**/*.{ts,tsx}').scanSync(repository.root)]
  .filter((f) => !f.endsWith('.d.ts'))
  .sort();
const knownFiles = new Set(allFiles);

const presentSubsystems = new Map();
const edgeMap = new Map();

for (const file of allFiles) {
  const fromSub = subsystemFor(file);
  if (!fromSub) continue;
  if (!presentSubsystems.has(fromSub.id)) {
    presentSubsystems.set(fromSub.id, {
      id: fromSub.id,
      kind: 'subsystem',
      label: fromSub.label,
      data: {
        name: fromSub.label,
        path: fromSub.prefix.replace(/\/$/, ''),
        layer: fromSub.layer,
        group: fromSub.group,
      },
      evidence: [{ kind: 'file', source: file }],
    });
  }

  const parser = file.endsWith('.tsx') ? parsers.tsx : parsers.ts;
  const source = readFileSync(join(repository.root, file), 'utf8').replace(/^#![^\n]*/, '');
  for (const entry of parser.scanImports(source)) {
    if (!entry.path.startsWith('.')) continue;
    const target = resolveRelative(file, entry.path, knownFiles);
    if (!target) continue;
    const toSub = subsystemFor(target);
    if (!toSub || toSub.id === fromSub.id) continue;

    const kind = 'imports';
    const key = `${fromSub.id}|${kind}|${toSub.id}`;
    if (!edgeMap.has(key)) {
      edgeMap.set(key, {
        id: `${kind}:${fromSub.id}->${toSub.id}`,
        kind,
        from: fromSub.id,
        to: toSub.id,
        evidence: [],
      });
    }
    const edge = edgeMap.get(key);
    if (edge.evidence.length < 5 && !edge.evidence.some((e) => e.source === file)) {
      edge.evidence.push({ kind: 'file', source: file });
    }
  }
}

console.log(
  JSON.stringify({
    protocolVersion: 0,
    schema: 'architecture/v0',
    entities: [...presentSubsystems.values()],
    relationships: [...edgeMap.values()],
  }),
);
