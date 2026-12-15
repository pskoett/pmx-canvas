# Canvas task checklists

Follow the sections for the work you are doing. Paths start at the repository root.

## Demo Board

`src/server/demo-state.json` is a **generated fixture — never hand-edit it.** Rebuild it with:

```bash
bun run scripts/generate-demo-board.ts
```

The generator builds the board through the real HTTP API, then rewrites live ids and timestamps
to stable ones so the output is byte-deterministic (run it twice, get the same file). Anything it
creates must go through the API — that is what keeps the fixture honest about what the product
actually produces.

The fixture embeds each HTML primitive's generated markup plus the canvas-bound AX partition, so
it goes stale the moment a renderer, primitive, or node type changes — silently, because counts
and coverage assertions are just as happy with month-old markup. `tests/unit/demo.test.ts` guards
this by rebuilding every primitive from the stored `primitiveData` and byte-comparing against the
current renderer. Regenerate and re-run that test after touching any of the above.

## Themes

The workbench stylesheet is assembled from nine ordered files under `src/client/theme/` by `scripts/build-canvas-css.ts`, shared by the SPA and self-contained MCP app builds. `global.css` holds fonts, theme tokens and the reset; component styles live in the other fragments. Edit the owning fragment, and add any new fragment to the script's `sources` list in cascade order or it will not ship. Do not sort that list or edit generated `dist/canvas/global.css`.

Nine themes: `harbor` (default), `daylight`, `high-contrast`, `midnight`, `sepia`, `arctic`, `ember`, `forest`, `volt`. The canonical registry is `src/shared/themes.ts`; per-theme CSS variable blocks live in `src/client/theme/global.css` + `surface-theme.css` (kept in sync by `tests/unit/surface-theme-tokens.test.ts`). Set via:
- CLI: `--theme=daylight`
- Env: `PMX_CANVAS_THEME=daylight`
- Browser: rail theme picker (sun/moon button in the left tool rail opens the theme menu)

JSON viewers inherit the named canvas palette. External MCP apps receive its dark/light scheme via `canvasThemeScheme` (e.g. `sepia` → light, `ember` → dark) and the host's style variables.

## Releasing

The full release recipe (pre-flight gates, version bump, tag → publish, smoke,
common gotchas) lives in [`docs/RELEASE.md`](RELEASE.md). The README
intentionally does not document the release flow — it's an end-user-facing file
and the release process is maintainer-only.

Use `pmx_release_status` (tag, npm, GitHub release and CI for a version) instead of polling npm
or GitHub by hand. After publishing, set a thread schedule to report when the version is live on
npm instead of waiting in the turn.

## Changelog Style

Keep `CHANGELOG.md` entries simple and user-facing — short, plain sentences, no
deep technical exposition, no exhaustive migration tables. Per release:

- Optional **Highlights** — 3–5 one-line bullets of the most notable changes
- **Added** / **Changed** / **Fixed** (and **Breaking** when needed) — each
  bullet is one plain sentence describing the change from the user's
  perspective (what they can now do or what behaves differently)
- No nested sub-bullets, tool-by-tool mappings, or implementation detail; link
  to docs for anything long-form

Example bullet: "Added a `/rename` slash command to rename the current session
directly from the composer."

## Adding New Node Types

1. Add the type string to the union in `src/server/canvas-types.ts` (`CanvasNodeState.type`),
   plus `canvas-provenance.ts` (`CanvasNodeType`), `ax-interaction.ts`
   (`DEFAULT_NODE_AX_CAPABILITIES` — exhaustive record), `canvas-schema.ts` (create schema),
   `canvas-validation.ts` (`NODE_MIN_CREATE_SIZES` floor)
2. Create a renderer component in `src/client/nodes/YourNode.tsx`, to its artboard in `docs/design/`
   (draw one first if none exists — see [Design](../AGENTS.md#design))
3. Add the case to the render switches in `src/client/canvas/CanvasViewport.tsx` AND
   `ExpandedNodeOverlay.tsx`, plus the exhaustive records in `state/node-factory.ts`, `types.ts`
   (union, `TYPE_LABELS`, `EXPANDABLE_TYPES`), `icons.tsx`
4. **Add the type to `isCanvasNodeType` in `src/client/state/sse-bridge.ts`** — this runtime
   guard silently DROPS unknown types during layout apply, so a missed entry renders nothing
   in the live workbench even though every unit/client test passes
5. Add to `NODE_TYPES` in `src/server/operations/ops/nodes.ts` (MCP uses that same enum)
   and a `defaultNodeSize` case
6. Update `SKILL.md`, `readme.md`, and `docs/node-types.md` with the new type
7. Regenerate the demo board (`bun run scripts/generate-demo-board.ts`) and add the type to it —
   see [Demo Board](#demo-board)
8. **Open the type in a real browser before calling it done.** Steps 3–5 can all be complete and
   every unit and client test green while the node renders nothing (see step 4). A DOM check on a
   live board is the only thing that catches it.

## Adding New HTTP Endpoints

1. For a JSON canvas operation, use `defineOperation` in the owning `src/server/operations/ops/` module: input schema, handler, HTTP method/path and applicable MCP metadata. Register a new module in `operations/index.ts`; existing modules export their operation arrays. Reuse `canvas-operations.ts` and `CanvasStateManager` for mutations.
2. `operations/http.ts` dispatches registered routes through the existing gate in `server.ts`; do not add a duplicate pathname branch. Keep SSE, binary/static responses and handlers tied to server-local state in `server.ts` when they do not fit the operation contract. Operation modules must not import `server.ts` or the SDK `index.ts`.
3. For agent-facing actions, update the owning composite in `operations/composites.ts` or the operation's standalone MCP metadata. `operations/mcp.ts` handles registration; `src/mcp/server.ts` wires it to the host.
4. Add the applicable SDK facade method in `src/server/index.ts` and CLI command/help in `src/cli/commands/`. Async SDK methods can call `executeOperation`; preserve synchronous contracts by sharing the operation core. CLI commands use the operation invoker.
5. Document the public route in `docs/http-api.md` and its exposed MCP/CLI/SDK surfaces in their contract docs. Update the bundled `skills/pmx-canvas/` guidance and action lists as needed; README edits still require explicit approval. Verify transport behavior with `tests/unit/operation-parity.test.ts` and the affected domain tests; check `mcp-tool-freeze.test.ts` when tool names or resources change.

**Routes that serve raw file bytes need four separate guards** (the 0.4.7 `file-bytes` route
shipped without any of them):
- **Confine on REAL paths** — `realpathSync` the candidate *and* the workspace root before
  comparing. A lexical `resolve()`/`relative()` check stops `..` and absolute escapes but not a
  symlink inside the workspace; realpath the root too, or a symlinked root (macOS `/tmp`)
  rejects legitimate files.
- **Derive `Content-Type` from the bytes**, never from caller-writable node data, and send
  `X-Content-Type-Options: nosniff` plus a non-inline disposition for anything not deliberately
  rendered.
- **Stream** (`Bun.file`) with a size ceiling and an `isFile()` check — a directory 500s and a
  FIFO hangs a server that has no request timeout.
- **Sandbox any iframe pointing at it.** If every other iframe in the client is sandboxed, a new
  unsandboxed one is the bug.

## Creating a New Skill

1. Create folder in `skills/` with skill name (lowercase, hyphens)
2. Create `SKILL.md` with YAML frontmatter:
   ```yaml
   ---
   name: skill-name
   description: What it does and when to use it.
   ---
   ```
3. Add optional directories: `scripts/`, `references/`, `assets/`
4. Ensure folder name matches `name` field

## Validating Skills

- Frontmatter has required `name` and `description`
- `name` is lowercase, hyphens only, matches folder
- `description` explains what AND when to use
- No README.md or other auxiliary files in skill folder
- Agent-facing pipeline skills live in `.agents/skills/` and must be mirrored identically in `.claude/skills/` and `.opencode/skills/`
- Run `bun run validate:agent-skills` after changing any mirrored skill files
