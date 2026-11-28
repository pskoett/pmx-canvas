# Plan 021: Decompose `server.ts` and `canvas-state.ts`

**Status:** Planned (2026-11-28) - ready for execution on `main` (post-`0.14.1`)
**Baseline:** `main` at `8692d416` (`src/server/server.ts`: 3,835 lines; `src/server/canvas-state.ts`: 4,634 lines)
**Related:** [ADR-002](../adr-002-shared-product-separate-runtimes.md), [Product vision](../product-vision-2026-09.md), [Plan 009 (Tech debt backlog)](plan-009-tech-debt-backlog.md)
**Done when:** `server.ts` is reduced to a ~500-650 line HTTP composition root, `canvas-state.ts` is reduced to a ~850-1,000 line live board graph coordinator, single-slot listeners are replaced with multi-subscriber sets, `CanvasStateManager` and workbench runtime state are explicitly injectable/resettable, and `bun run release:check` plus `bun run acceptance` pass with zero wire or contract regressions.

## Scope Alignment (2026-11-28)

This refactor serves the local Bun + SQLite install (which must keep working identically to today) and the first hosted edition: a **self-hosted Bun + SQLite instance deployed first on an Amp Box for Peter**, followed in stages by shared viewing/comments and a second writer.

- **Stay on synchronous `bun:sqlite`.** Do not introduce async storage repositories, multi-tenant sharding, or Cloudflare Workers / ChatGPT Sites abstractions here. Those hosted options are pushed to later and are not designed for now.
- **Unblock Stage B early.** Completing **Checkpoint 1 (Phase 1 + C1 + C2)** is enough to deploy the personal always-on Amp Box (owner-only Sign in with Amp, remote agent tokens, upload-backed files) before continuing with C3-C6 and multi-user stages.

## Motivation

`server.ts` and `canvas-state.ts` are the two highest-churn files in the repository and concentrate unrelated responsibilities behind process-wide singletons:

- `src/server/server.ts` (3,835 lines) mixes HTTP server lifecycle, SSE transport, SPA/static asset serving, raw file/surface streaming, Bun WebView automation, OS browser launching, and ~20 module-level `let` bindings that can leak across `startCanvasServer`/`stopCanvasServer` cycles.
- `src/server/canvas-state.ts` (4,634 lines) mixes live board CRUD, SQLite/blob persistence, snapshot management, group geometry/reflow, wiki/relation invalidation, multi-board catalog operations, and ~430 lines of AX state pass-throughs inside one class.
- Single-slot callbacks (`onMutation`, `setWorkItemsChangedListener`, `setContextReadListener`) force fragile ES module import-order workarounds (such as `src/server/ax-flow-loop.ts` importing `workboard.ts` only so its listener runs first and gets overwritten) and block clean composition roots required by ADR-002.

## Ground Rules

1. **One atomic commit per slice, refactor only.** Preserve exact runtime behavior, HTTP envelopes, MCP tool schemas, and SSE event shapes in every slice. The one deliberate behavioral improvement is **C1** (multi-subscriber listeners), covered by dedicated regression tests.
2. **Execute Phase 1 (`server.ts`) before Phase 2 (`canvas-state.ts`).** `server.ts` has 10 internal importers compared to 70+ for `canvas-state.ts`. Extracting server runtime modules first removes lifecycle coupling before touching core state.
3. **Register every new `src/` file in `tests/acceptance/guide.ts`.** `tests/unit/acceptance-guide.test.ts` fails if any new file under `src/` is unmapped.
4. **Preserve module boundaries.** Operation modules under `src/server/operations/ops/` must continue to never import `server.ts` or `index.ts`.
5. **No legacy shims or speculative packages.** Stay under `src/server/`. Keep existing public exports (`canvasState`, `startCanvasServer`, `stopCanvasServer`, and re-exported types from `canvas-state.ts`) intact while adding explicit instance injection.
6. **Keep raw file-bytes security guards intact.** Moving `handleCanvasFileBytes` in S3 must preserve all four guards: `realpathSync` confinement on both candidate and workspace root, byte-derived `Content-Type` with `X-Content-Type-Options: nosniff`, `isFile()` + size-ceiling streaming, and sandboxed iframe serving.

## Phase 1: Decompose `src/server/server.ts` (3,835 -> ~600 lines)

### Slice S1: Extract Bun WebView automation (Effort: S)

- **Target:** `src/server/webview-automation.ts`
- **Move from `server.ts`:** Lines 376-749 plus `handleWorkbenchWebViewScreenshot` (`CanvasWebViewBackend`, `CanvasAutomationWebViewOptions`, `CanvasAutomationWebViewStatus`, backend detection, timeout/queue helpers, `start/stop/getStatus/evaluate/resize/screenshotCanvasAutomationWebView`, `wrapCanvasAutomationScript`).
- **Structure:** Encapsulate the 3 module-level `let`s (`canvasAutomationWebView`, `canvasAutomationWebViewStatus`, `canvasAutomationWebViewQueue`) in a `WebViewAutomationManager` class with a default instance for current callers and explicit cleanup called from `stopCanvasServer`.
- **Importers to update:** `src/cli/commands/webview.ts`, `src/server/operations/webview-runner.ts`, `src/server/index.ts`.
- **Verify:** `bun run typecheck && bun run lint && bun run test` plus webview unit tests.

### Slice S2: Extract external browser launcher (Effort: S)

- **Target:** `src/server/browser-launcher.ts`
- **Move from `server.ts`:** Lines 2810-2989, `handleOpenExternalSurface`, and `canvasBrowserOpened` / `canvasBrowserOpening` state (`buildPortCandidates`, `loopbackBaseUrl`, macOS AppleScript / Windows browser detection, `buildMacBrowserOpenScript`, `openUrlInExternalBrowser`, `ensureCanvasBrowserOpen`).
- **Importers to update:** `src/cli/commands/view.ts`, `src/server/index.ts`.
- **Verify:** `bun run typecheck && bun run lint && bun run test`.

### Slice S3: Extract static assets, SPA shell, and surface/file routes (Effort: M)

- **Targets:**
  - `src/server/canvas-assets.ts` (lines 1135-1515, 1913-2101, 2453-2505): SPA HTML builder (`canvasSpaHtml`), bundle dir/stamp resolution (`resolveCanvasBundleDir`, `canvasBundleStamp`, `isCanvasBundlePath`), static file serving, inline mermaid/surface CSS cache, frame-document store (`addFrameDocument`, `handleCreateFrameDocument`, `handleFrameDocument`, `handleIframeProbe`), `/api/file`, `/api/file/save`, `/api/render`, and Excalidraw URL normalization.
  - `src/server/surface-routes.ts` (lines 1547-1871): `handleNodeSurface`, `handleCanvasImage`, `handleBoardExportFile`, `handleCanvasFileBytes`, and `handleJsonRenderView`.
- **Invariants:** Preserve bundle-stamp caching/reloading and all four raw file-bytes security guards.
- **Verify:** `bun run typecheck && bun run lint && bun run test`, plus Playwright `tests/e2e/canvas.pw.ts` and `tests/e2e/boards.pw.ts`.

### Slice S4: Extract workbench SSE event bus, sync, and prompt runtime (Effort: L)

- **Targets:**
  - `src/server/workbench-events.ts`: SSE subscriber map, event ring buffer (`WORKBENCH_EVENT_RING_MAX`), poll waiters, `onWorkbenchEvent`, `broadcastWorkbenchEvent`, `buildWorkbenchConnectSnapshot`, `handleWorkbenchEvents`, `handleWorkbenchPoll`, `handleWorkbenchState`, `handleWorkbenchOpen`, `handleWorkbenchIntent`, and `pendingWorkbenchIntents`.
  - `src/server/workbench-sync.ts` (lines 2506-2781, 2990-3387): `syncEventToCanvasState`, `syncContextNodeToCanvasState`, `emitPrimaryWorkbenchEvent`, `extAppEventGeometryPatch`, `serverResponseToThreadMap`, `buildSelectionContextPreamble`, and `handleCanvasPrompt`.
- **Structure:** Replace the ~15 remaining module-level `let`s in `server.ts` with a `WorkbenchRuntime` container owned by `startCanvasServer` and reset/torn down cleanly in `stopCanvasServer` (eliminating cross-restart leaks in `serverResponseToThreadMap`, pending intents, and subscriber maps).
- **Importers to update:** `src/mcp/resource-subscriptions.ts`, `src/server/trace-manager.ts`, `src/server/index.ts`.
- **Verify:** `bun run typecheck && bun run lint && bun run test`, `tests/e2e/boards.pw.ts`, `tests/e2e/canvas.pw.ts`, `tests/e2e/canvas-app.pw.ts`, and `bun run test:e2e-cli`.

### Phase 1 Result

`src/server/server.ts` drops to ~500-650 lines owning only `startCanvasServer`, `stopCanvasServer`, `getCanvasServerPort`, the top-level `Bun.serve` router (delegating `/api/` operations to `dispatchOperationRoute` and non-operation routes to S1-S4 modules), and explicit wiring between `canvasState`, `agentPresence`, `fileWatcher`, and `WorkbenchRuntime`.

## Phase 2: Decompose `src/server/canvas-state.ts` (4,634 -> ~950 lines)

Extract internal domains into collaborator modules owned by `CanvasStateManager` so the 70+ existing importers keep working without broad churn.

### Slice C1: Extract pure types and replace single-slot listeners (Effort: M)

- **Target:** `src/server/canvas-types.ts` + listener refactor in `src/server/canvas-state.ts`
- **Move:** Pure domain types and constants (lines 170-476: `CanvasNodeState`, `CanvasEdge`, `CanvasAnnotation`, `CanvasLayout`, `CanvasSnapshot`, `ViewportState`, `MutationRecordInfo`, `PersistedBlobRef`, `CanvasChangeType`, `IMAGE_MIME_MAP`, etc.) to `canvas-types.ts`, re-exported from `canvas-state.ts` to break circular type imports with `canvas-db.ts`, `canvas-operations.ts`, and `canvas-geometry.ts`.
- **Listener upgrade:** Replace single-slot `onMutation`, `setWorkItemsChangedListener`, and `setContextReadListener` with multi-subscriber `Set`s returning unsubscribe functions (`() => void`).
- **Cleanup:** Remove the import-order hack in `src/server/ax-flow-loop.ts` (lines 107-111) and wire both `workboard.ts` and `ax-flow-loop.ts` cleanly. Update Architecture Rule 8 in `AGENTS.md` and `CLAUDE.md` (keeping both byte-identical).
- **Verify:** Add unit tests proving multiple `onMutation` and `onWorkItemsChanged` subscribers all fire regardless of registration order and stop firing after unsubscribe; run `bun run typecheck && bun run lint && bun run test && cmp AGENTS.md CLAUDE.md`.

### Slice C2: Extract blob store and persistence coordinator (Effort: M)

- **Target:** `src/server/canvas-persistence.ts`
- **Move from `canvas-state.ts`:** Lines 1172-1484 and 2411-2587 (~450 lines): workspace root + SQLite handle lifecycle (`loadFromDisk`, `backupDatabaseTo`, `replaceDatabase`, `flushToDisk`, debounced save timer, `persistenceHealth`), blob externalization/resolution (`BLOB_DATA_FIELDS`, `writeBlobValue`, `readBlobValue`, `externalizeNodeDataBlobs`, `resolveNodeDataBlobs`, `isBlobReference`, `resolveBlobReference`), and `persistedState`/`applyPersistedState` marshaling.
- **Payoff:** Establishes the storage adapter boundary required by ADR-002 and keeps SQLite handles and `setTimeout` timers out of the live graph coordinator.
- **Verify:** `bun run typecheck && bun run lint && bun run test` (all persistence, backup, and DB tests).

### Slice C3: Extract snapshot manager (Effort: M)

- **Target:** `src/server/canvas-snapshots.ts`
- **Move from `canvas-state.ts`:** Lines 2531-3038 (~520 lines): `saveSnapshot`, `listSnapshots`, `gcSnapshots`, `restoreSnapshot`, `assertSnapshotRestorable`, `getSnapshotData`, `getSnapshotDataForPersistence`, `renameSnapshot`, `deleteSnapshot`, `clearAllSnapshots`, `readResolvedSnapshot`, and `restampRestoredContent`.
- **Structure:** Accept narrow host callbacks from `CanvasStateManager` for reading/applying state, resolving blobs, and emitting notifications.
- **Verify:** `bun run typecheck && bun run lint && bun run test`.

### Slice C4: Extract group layout and wiki/relation engines (Effort: M)

- **Targets:**
  - `src/server/canvas-groups.ts` (~320 lines): `applyResolvedGroupBounds`, `getGroupSnapshot`, `reflowAllGroups`, `translateGroupChildren`, `recomputeParentGroupBounds`, `compactGroupChildren`, `groupNodes`, `ungroupNodes`, `releaseGroupChildren`.
  - `src/server/canvas-relations.ts` (~200 lines): `wikiCatalog`, `initializePersistedWikiLinks`, `bindWikiLinks`, `touchRelations`, `touchWikiRelations`, `invalidateRelationTarget`, `invalidateIncomingRelations`, `relationSourceRevision`.
- **Verify:** `bun run typecheck && bun run lint && bun run test`.

### Slice C5: Extract multi-board catalog and cross-board moves (Effort: L)

- **Target:** `src/server/board-catalog.ts`
- **Move from `canvas-state.ts`:** Lines 1485-2410 (~650 lines): stored-board writes (`createStoredNode`, `createStoredGroup`, `createStoredEdge`, `stageLiveBoards`, `reconcileStoredBoards`), cross-board moves (`moveSelectionToNewBoard`, `createBoardFromBoard`), board metadata (`createBoard`, `updateBoard`, `deleteBoard`, `setBoardReadme`, `pinBoard`, `unpinBoard`, `listBoards`, `readBoard`, `getHomeBoardContext`), attachments, and document imports.
- **Verify:** `bun run typecheck && bun run lint && bun run test`, plus `tests/e2e/boards.pw.ts`.

### Slice C6: Extract AX bridge and expose explicit DI (Effort: M)

- **Target:** `src/server/canvas-ax-bridge.ts` + constructor/export updates in `canvas-state.ts` and `server.ts`
- **Move from `canvas-state.ts`:** Lines 3989-4418 (~430 lines): mutation-wrapped AX delegates (`workItems`, `approvalGates`, `reviewAnnotations`, `elicitations`, `modeRequests`, `policy`, `hostCapability`, `axTimeline`, `ingestActivity`) and context-read tracking (`recordContextRead`, `getSeenLinks`, `getNodeReadStatus`, `getBoardLastRead`, `getReadNodeIdsSince`, `getContextReads`).
- **DI step:** Export `export class CanvasStateManager` alongside `export const canvasState = new CanvasStateManager()`, and allow `startCanvasServer({ state })` to accept an explicit `CanvasStateManager` instance (defaulting to `canvasState`) so tests and future runtimes can run isolated instances without global state collisions.
- **Verify:** `bun run typecheck && bun run lint && bun run test`.

### Phase 2 Result

`src/server/canvas-state.ts` drops to ~850-1,000 lines owning live board state (nodes, edges, annotations, viewport, tour, context pins, content revision/tombstones, board switching) and coordinating its focused collaborators.

## Final Verification Gate

After Phase 1 completes and again after Phase 2 completes:

1. `bun run release:check` (`build`, `typecheck`, `lint`, `test:all`)
2. `bun run test:e2e-cli`
3. `bun run acceptance`
4. `cmp AGENTS.md CLAUDE.md` and `git diff --check`
5. Confirm `dist/` is unchanged (server-only refactor) and `tests/unit/mcp-tool-freeze.test.ts`, `tests/unit/operation-parity.test.ts`, and `tests/unit/acceptance-guide.test.ts` all pass.

## Suggested Execution Checkpoints

- **Checkpoint 1 (Stage A: Phase 1 + C1 + C2):** Clean server lifecycle, no leaked module-level server state, no single-slot listener hazards, and SQLite/blob persistence extracted to `canvas-persistence.ts`. This is the handoff gate to **Stage B (deploy Peter's personal always-on Amp Box)** before tackling multi-user features.
- **Checkpoint 2 (C3-C6):** Complete the remaining `canvas-state.ts` extractions (`canvas-snapshots.ts`, `canvas-groups.ts`, `canvas-relations.ts`, `board-catalog.ts`, `canvas-ax-bridge.ts`) and injectable `CanvasStateManager` alongside or ahead of Stage C (independent viewer navigation + per-board permissions) and Stage D (transactional change journal + second writer).
