# PMX Canvas

Standalone spatial canvas workbench for coding agents. Infinite 2D canvas with nodes, edges, pan/zoom, minimap and real-time updates, controlled through MCP, HTTP API or a Bun-based JavaScript/TypeScript SDK.

The canvas is the agent's extended working memory. Humans curate context spatially. Agents consume that context through MCP resources.

## Project decisions

- Work on `main`. No feature or candidate branches.
- **No backwards compatibility.** No legacy shims, deprecation aliases, dual code paths or migration scaffolding for old clients or configurations. Change behavior cleanly and update everything that depends on it.
- `AGENTS.md` is the authoritative project instruction file. Don't maintain duplicate instruction files.
- Project-specific architecture, verification and release requirements apply regardless of the agent or development environment.

## Technology

- Runtime and bundler: Bun.
- UI: Preact and `@preact/signals`.
- Styling: CSS custom properties (`--c-*`) for the main canvas UI. Use Tailwind CLI only for the json-render viewer.
- Server: `Bun.serve` with HTTP and SSE.
- MCP: `@modelcontextprotocol/sdk` with stdio transport.

Server modules live in `src/server/`. Client Preact components live in `src/client/`.

## TypeScript engineering

### Type safety

- Model the actual domain. Make invalid states difficult to represent.
- Don't introduce `any`, `as any`, `Promise<any>` or equivalent type escapes.
- Use `unknown` at untrusted boundaries and narrow it before use.
- Prefer inference, discriminated unions and existing domain types over unnecessary annotations and type assertions.
- Don't silence compiler errors through double assertions, non-null assertions or suppression directives merely to make checks pass. Resolve the underlying type mismatch.
- Keep types proportionate to the problem. Avoid unnecessary generic abstractions and complex type-level programming.

### Imports and dependencies

- Use static imports by default and `.js` extensions for Bun module resolution.
- Introduce dynamic loading only when explicitly requested or required by the existing architecture.
- Preserve the shared Mermaid renderer's lazy-loading behavior. Only diagram rendering loads Mermaid. The SPA splits its chunks; self-contained MCP documents defer initialization without external asset requests.
- Prefer existing dependencies and platform capabilities when they meet the requirements.

### Runtime boundaries and error handling

- Validate external input at the boundary where it enters the system. Reuse established schemas and validators.
- Trust validated internal contracts. Don't repeat validation throughout the call chain without a demonstrated need.
- Add defensive checks only for reachable failure conditions.
- Catch errors where the caller can recover, translate the failure, perform cleanup or provide meaningful diagnostic context.
- Don't hide failures behind broad exception handling, silent fallbacks or invented default values.

### TypeScript checks

- Keep TypeScript strict mode intact. Don't weaken compiler or lint configuration to accommodate a change.
- Run `bun run typecheck` and `bun run lint` for TypeScript changes. Verify affected code outside their coverage separately.

## Canvas architecture

### State ownership and consistency

- `CanvasStateManager` in `src/server/canvas-state.ts` is the singleton source of truth. All canvas mutations go through it.
- The browser renders server-owned state. State survives refresh.
- HTTP handlers, MCP tools and the SDK share the same `canvasState`. The MCP server imports from `src/server/index.ts`. It must not duplicate state management.
- Preserve shared-state ownership when changing concurrency, synchronization or persistence. Serialize through `CanvasStateManager` where domain consistency requires it.
- Before adding locks or queues, check whether writers can own separate files, keys or state. Keep changes local to the operation. Don't introduce a general retry framework or repartition unrelated state.
- For retryable mutations, preserve logical request identity. Distinguish intentional repetition from retries. Verify interruption and retry without duplicate effects.
- Register independent listeners through `onMutation`, `onWorkItemsChanged` and `onContextRead`. Retain and call unsubscribe functions when their owner stops. Register runtime consumers at startup, never as import side effects.

### Synchronization and context

- Nodes created through `workbench-open` and `ext-app-open` SSE events must also exist in server-side `canvasState`. Layout queries and reconciliation must see the same nodes as the browser.
- Canvas edits happen in place. Adding documents or nodes must preserve the existing session and its contents.
- Context pins connect human spatial curation to agent context through `canvas://pinned-context`. Preserve that flow.

### Operations and interfaces

- Define operation schemas, handlers and transport metadata in `src/server/operations/ops/`.
- Register operations in `operations/index.ts`. Group MCP actions in `operations/composites.ts`.
- HTTP dispatch, MCP and CLI share operation definitions and behavior.
- Keep `PmxCanvas` as an explicit SDK facade. Synchronous methods share operation cores.
- Keep exposed surfaces aligned without duplicating handlers. Mutations remain owned by `CanvasStateManager`.
- Check [API stability](docs/api-stability.md) before changing public contracts.

### Browser and rendering

- Client writes must use `requestJson`, `requestOk` or `requestBestEffort` from `src/client/state/intent-bridge.ts`, never a bare `fetch`. These carry the `X-PMX-Workbench` marker that distinguishes human actions from agent writes.
- No native browser prompts, alerts, confirmations or title-attribute tooltips. Embedded hosts can silently ignore them. Use `askText`/`TextPrompt`, `BarHint` or an in-flow caption.
- The viewport is a screen-space translation: `screen = world * scale + viewport`. To place a node at a fixed screen margin, use `margin - node.position * scale`.
- Measure the available canvas through `canvasArea()`, excluding chrome. Keep overlay clearances in screen-space units.
- JSON-render and graph viewers read their specification at document load. Content updates must bump `specVersion` so the iframe URL changes and the viewer reloads.

### Performance and evaluation

For performance work involving pan, zoom, dragging, layout, reconciliation, event processing, serialization or persistence:

- Establish a baseline on representative workloads. Use populated boards where board complexity affects the result.
- Identify repeated per-frame, per-node and per-event work. Check how costs grow with nodes, edges, documents and viewers.
- Preserve interaction fidelity, event ordering, persistence, synchronization and required side effects.
- Verify improvements through the affected user workflow. Don't claim faster rendering from server timings alone or faster processing by skipping required work.

For all performance and evaluation claims:

- Report the baseline, workload, environment and conditions. Compare equivalent work and verify correctness.
- Control for caching, warm-up, skipped or deferred work and measurement overhead.
- Repeat enough to assess noise and report uncertainty. Distinguish measured results from hypotheses.
- Keep comparisons reproducible and separate results from materially different environments.

### Server discovery

- Don't assume a fixed server port. Server startup resolves `--port`, `PMX_WEB_CANVAS_PORT`, `PMX_CANVAS_PORT`, orb `PORT` and finally the default 4313, with fallback ports where applicable.
- `PMX_CANVAS_WORKSPACE_ROOT` explicitly selects the workspace. Without an explicit root, MCP can attach to an existing preferred-port daemon from another workspace.
- Use `PMX_CANVAS_ALLOW_WORKSPACE_SPLIT=1` or a distinct port for an intentional separate canvas.
- Confirm the served workspace before investigating missing state.

### Persistence

- Generated state lives under `.pmx-canvas/`. SQLite `canvas.db` contains boards, snapshots, context pins and blobs.
- `PMX_CANVAS_DB_PATH` overrides the database location. See [environment variables](docs/environment.md) for configuration details.
- Stop the server or flush and close the SDK before committing `canvas.db` so SQLite WAL data is checkpointed.
- Demo seeding must not overwrite restored state.

See [API and product reference](docs/api-reference.md) for canvas types, MCP, AX primitives, spatial semantics, history, code graphs and integration paths.

## Design

Before changing anything a person sees, read [the design guide](docs/design.md) and the relevant [artboard sources](docs/design/).

- Build to the drawing. Use dimensions, colours, spacing, copy and computed `renderVals()` values from the relevant artboard.
- If no drawing covers the surface, draw it or ask before implementing.
- Ship design with the corresponding functionality and vision wave. Don't restyle a surface ahead of its wave or ship new functionality with superseded styling.
- Blue means in the agent's context. Violet means agent activity. Amber means attention is required. Relation inks must not reuse these meaning colours. Include a glyph and a word alongside each meaning.
- Verify reference cases at 600, 1024 and 1920 px across all nine themes. Regenerate the demo board and update applicable user-facing documentation.
- Keep decisions and deviations in `docs/design.md`. Re-export changed proposal drawings into `docs/design/` in the same change. Don't create additional design folders.

Settle unresolved design and naming decisions together with the owner before acceptance testing.

## Build and development

Reuse installed dependencies when they match the lockfile.

```bash
bun install
bun run build
bun run dev
bun run dev:demo
bun run start
bun run typecheck
bun run lint
```

After modifying `src/client/`, run `bun run build` before browser testing and restart the development server serving the changed bundle.

**Confirm which bundle is running before diagnosing UI issues.** Verify the served workspace, version and `bundleStamp` through `/health`. Confirm the served JavaScript matches the current build and that the reporting browser has loaded it. Hard-reload when needed.

In Amp, use `pmx_canvas_health` before reporting UI results. The development service is defined in `.amp/services.yaml`.

## Testing and acceptance

Use the [PMX Canvas testing skill](skills/pmx-canvas-testing/SKILL.md) for the verification ladder, command selection and handoff requirements.

Use the [published consumer E2E skill](skills/published-consumer-e2e/SKILL.md) when validating the installed package outside the repository.

### Verification

- Run focused regressions while iterating. Retain the full applicable final checks.
- For non-trivial changes, default to `bun run test:all` unless there is a clear reason to narrow verification.
- Verify the affected stack: server startup, endpoints, SPA loading, persistence, MCP and client integration.
- Test MCP separately through JSON-RPC over stdin. A successful MCP handshake does not establish that a native host discovers or uses the tools.
- Preserve complete logs, exit codes and first-failure evidence. Investigate every failure. Report unexpected diagnostics, unresolved failures and unavailable coverage explicitly.
- A passing retry does not explain an earlier failure.

### Browser and visual acceptance

Use visible, headed browsers for interactive UI investigation and manual acceptance unless the user explicitly requests otherwise. Automated test suites may use their configured browser mode. Automated tests do not replace interactive visual acceptance.

- Exercise the complete affected workflow on a populated board through the actual application. Use the portal when running in an orb.
- Use real pointer and keyboard input. Inspect screenshots and recordings of the affected states.
- For viewport changes, verify rendered positions with `getBoundingClientRect()` and inspect the result. For iframe updates, verify both URL changes and rendered content. Server state and intermediate values alone cannot establish rendered correctness.
- For shared canvas and viewer changes, cover affected node types, pan across populated regions and back, repeatedly zoom through fractional scales and fit-all, resize, expand, close and reload. Verify that content, connections and drafts survive.
- Check the required widths and themes. Run relevant browser engines, including WebKit for iframe and scaling changes. Record engine versions.
- Distinguish browser-engine coverage from native-host acceptance.

Don't claim acceptance for workflows that have not been exercised and inspected.

### Acceptance guide

[The acceptance guide](tests/acceptance/guide.ts) defines criteria, proving tests and invalidating files.

- Run `bun run acceptance` for affected rows and inspect the report and recordings in `test-results/acceptance/`.
- Every user-facing change must add or update the relevant acceptance criterion and proving test. Every new `src/` file must belong to a guide row.
- `ownerChecks` describe additional coverage. Exercise them independently wherever access permits.
- Keep required gates blocking when evidence is missing. Qualify best-effort coverage separately.
- Retire obsolete acceptance rows at release.

Acceptance is agent-run verification. Don't assign routine acceptance work to the owner.

## Review and delivery

### Independent review

New features require an independent, skeptical oracle review before requesting a push. Give the reviewer the intended outcome and relevant diff without priming it with your conclusion.

Resolve or explicitly answer every finding. Report the review outcome alongside the acceptance results. If independent review is unavailable, report the missing review. Do not represent the requirement as satisfied.

Small fixes and refactors do not require an oracle unless they affect a high-impact boundary. Obtain focused agent review for changes to:

- `src/server/canvas-db.ts`: schema and migrations.
- `src/server/canvas-state.ts`: state ownership and subscribers.
- `src/server/workbench-auth.ts`: human-write attribution.
- `.github/workflows/`: CI and publishing.
- Breaking changes to the public contract in `docs/api-stability.md`.

Explain consequential decisions and show the relevant diff with verification evidence. Don't assign the owner a separate review gate.

### Delegation

- Use separately owned sessions for delegated implementation, acceptance runs and parallel work.
- Restrict subagents to read-only exploration, research and independent review.
- Transfer unpushed work through the host's workspace transfer tools. Never push to `main` merely to share work.
- Verify returned changes and evidence before integration. Another agent's summary alone is insufficient.

### Authorization and CI

- Reuse explicit approval for the same action and scope. Ask again only for a new action, material scope change or unresolved decision.
- Pushes, publication, production changes and destructive actions require applicable authorization. Approval never substitutes for verification or clears failing gates.
- After every push, subscribe to CI completion events for the exact commit. Report the result when it arrives. Don't substitute polling or ask the owner to monitor CI.

### Completion evidence

Before reporting completion, review the diff and verify the affected workflows.

Report the relevant commands, decisive results, build or commit, environment, review findings and remaining verification gaps. For UI work, include inspected screenshots or recordings.

## Documentation and releases

Read the applicable sections of [the agent checklists](docs/agent-checklists.md) before changing:

- Renderers, primitives, node types or themes: Demo Board, Themes and Adding New Node Types.
- Operations and routes: Adding New HTTP Endpoints, including file-serving rules.
- Agent skills: Creating a New Skill and Validating Skills.
- Changelogs and releases: Changelog Style, Releasing and [release gates](docs/RELEASE.md).

Never edit `src/server/demo-state.json` by hand.

### README approval

Do not change `Readme.md`, its screenshots or its demo video without explicit owner approval. A feature, fix or release does not grant that approval. This rule overrides other documentation checklists.

Keep the README a short product introduction and getting-started guide. Recommend agent-skill setup first. Reserve repository cloning for development. Use fictional content in screenshots and demonstrations.

Keep detailed behavior, contracts and release notes in their respective documentation.

## Repository tooling and learnings

- Repository skills are available under `skills/`.
- Local mirrors in `.agents/skills/`, `.claude/skills/` and `.opencode/skills/` are optional. When present, keep them byte-identical and verify with `bun run validate:agent-skills`.
- Capture project-specific corrections and recurring failure patterns in `.learnings/`. Prefer executable prevention where possible.
- Keep active learnings concise. Remove one-off resolved noise after extracting reusable guidance.
- Promote durable project-specific lessons to `AGENTS.md` when automated enforcement cannot capture the necessary judgment.
