# API stability contract

During 0.x, **patch releases preserve the public API**. A minor release can rename or remove an operation without a deprecation period. Before upgrading across a minor version, read the **Breaking** entries in the [changelog](../CHANGELOG.md) for each release you cross.

Update your client to use the listed replacements and test it against the new version. Allow extra fields in responses, even on a patch upgrade.

## Public surfaces

The contract covers the following interfaces:

| Interface | What the policy covers |
| --- | --- |
| [CLI](cli.md) | Documented `pmx-canvas` subcommands, flags, arguments and machine-readable output formats. |
| [MCP](mcp.md) | Tool names, input fields, types, required or optional status and the 15 fixed resource URIs. Individual `canvas://skills/<name>` resources follow the bundled skills and can change. |
| [HTTP API](http-api.md) | Method, path, request and response shapes and status codes for documented `/api/canvas/*` routes. |
| [Bun SDK](sdk.md) | Exports from the package entry point, including `PmxCanvas`, `createCanvas`, types and helpers. The [SDK requires Bun](adr-001-bun-only-runtime.md). |

## Policy

The policy dates from 0.2.0, after 0.1.35 and 0.1.36 changed HTTP behavior in patch releases.

- **Minor versions (0.2 → 0.3) may break public surfaces.** Breaking changes are allowed only at minor boundaries.
- **Patch versions never break public surfaces.** A patch may fix bugs, tighten validation of inputs that were never accepted as documented, and add purely additive fields. If a documented request that worked stops working, or a documented response shape changes, that is not a patch.
- **Every breaking change gets a CHANGELOG entry under a `### Breaking` heading before release.** Not after, not in a follow-up. The release checklist in docs/RELEASE.md treats a breaking change without that heading as a release blocker.
- **MCP tool names are frozen by `tests/unit/mcp-tool-freeze.test.ts`.** The test pins the literal tool-name list and the fixed resource URIs. Renaming or removing a tool requires editing that test in the same commit, which makes the break deliberate and reviewable rather than accidental. If you find yourself updating the freeze test, you owe a `### Breaking` entry and a minor version.
- **Additive changes are always allowed:** new tools, new routes, new optional input fields, new response fields. Consumers must tolerate unknown fields in responses.

## No deprecation window

PMX Canvas does not code for backwards compatibility. There are no legacy shims, deprecation aliases, dual code paths, or migration scaffolding for old clients or configs. When a public surface changes or is removed:

1. It changes cleanly at a minor boundary, and the docs (`docs/http-api.md`, `docs/mcp.md`, `docs/cli.md`, `docs/sdk.md`), bundled skills and plugins that depend on it are updated in the same release.
2. The CHANGELOG records it under `### Breaking`, naming the replacement.

Releases up to 0.4.0 kept a removed surface alive for one minor first (the MCP tool consolidation). That window is retired.

## Explicitly out of contract

These can change in any release without notice:

- **SSE event payload internals.** The existence of the `/api/workbench/events` stream is public; the field-level shape of individual event frames is not. Build on the HTTP read endpoints, not on event internals.
- **Undocumented endpoints.** Anything reachable but not in `docs/http-api.md` (internal prompt/trace/theme plumbing, browser-only routes) is internal.
- **The `.pmx-canvas/` on-disk layout.** `canvas.db` schema, artifact directory structure, daemon pid/log files. Migrations keep old data readable; the format itself is ours to change.
- **Anything under `src/` not exported from the package entry.** Deep imports (`pmx-canvas/src/server/whatever`) get no stability promise even where the file layout makes them possible.
- **Browser UI:** DOM structure, CSS custom properties, client bundle internals.

## Enforcement: the operation registry

The operation registry (`src/server/operations/`) owns operation schemas, handlers and transport metadata. HTTP dispatch and MCP registration use those definitions; composites group MCP actions. CLI commands invoke the operations. `PmxCanvas` remains an explicit SDK facade, with synchronous methods sharing operation cores rather than generated async wrappers. Keep each exposed contract aligned with the registry when changing it.

Two mechanical guards back the policy:

- `tests/unit/mcp-tool-freeze.test.ts`: tool names and fixed resource URIs cannot change silently.
- `tests/unit/operation-parity.test.ts`: migrated operations behave identically across surfaces, including tolerance of unknown input keys (schemas stay loose; strict parsing would be an invisible break).

Operations not yet migrated to the registry are covered by the same policy; the registry just makes compliance cheap instead of disciplined.
