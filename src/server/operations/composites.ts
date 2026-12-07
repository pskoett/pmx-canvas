/**
 * Composite MCP tools (plan-006: MCP tool consolidation).
 *
 * A composite tool folds several single-purpose MCP tools into one tool with an
 * `action` discriminator. It is a PRESENTATION-LAYER construct only: each action
 * dispatches to an already-registered operation (`src/server/operations/ops/*`)
 * via the same invoker, reusing that operation's own `mcp.buildInput` and
 * `mcp.formatResult`. So `canvas_edge { action: "add", ... }` is byte-identical
 * to the standalone `canvas_add_edge` — same op, same arg mapping, same result
 * shape — by construction. No handler logic lives here.
 *
 * Migration (docs/api-stability.md + plan-006): composites landed ADDITIVELY in
 * v0.2 alongside the legacy single-purpose tools. As of v0.3.0 the legacy tools
 * those composites fold are REMOVED (registration-suppressed — see
 * `compositeFoldedOpNames` below); every action here maps to a registry-backed
 * operation (plan-005 slices 1–7 + plan-008 Wave 1) that is now reachable ONLY
 * through its composite (or `canvas_batch`).
 *
 * v0.4.0 completed the fold: the `canvas_snapshot` composite shipped (its name
 * was held by the legacy save-snapshot standalone through v0.3.x, which — with
 * the other 5 snapshot standalones — was deprecated in 0.3.0 and removed here
 * per docs/api-stability.md's deprecate-one-minor-before-removal rule).
 * `canvas_screenshot` stays standalone — it returns a binary image payload the
 * composite/registry JSON wire shape does not model.
 *
 * This module must never import server.ts or index.ts.
 */

import { z, type ZodRawShape, type ZodTypeAny } from 'zod';

/**
 * One composite MCP tool: a frozen tool name + its action→operation routing.
 *
 * Two flavours:
 *  - Single-discriminator (the wave-1 composites + the 4 single-discriminator AX
 *    composites): the flat `actions` map routes one `action` value → one op.
 *  - Two-discriminator (`canvas_ax_gate`, plan-007 Slice C): a `kind` × `action`
 *    matrix folds 9 ops into one tool. Set `extraDiscriminatorShape` (the `kind`
 *    enum), `memberOps` (the op names — used to derive the schema union + the
 *    folded-op set), `actionEnum` (the action discriminator values), and
 *    `resolveOp` (maps `{ kind, action }` → op name, or undefined for an invalid
 *    combo → a loud error at dispatch). The flat `actions` map is left empty for
 *    these; the matrix path uses `resolveOp` instead.
 */
export interface CompositeToolDefinition {
  /** Frozen public tool name (see tests/unit/mcp-tool-freeze.test.ts). */
  toolName: string;
  description: string;
  /** Human-readable action list for the `action` enum description. */
  actionSummary: string;
  /**
   * Map of `action` value → registry operation name (single-discriminator
   * composites). Empty for two-discriminator composites. Every referenced op
   * MUST have an `mcp` block — its `buildInput`/`formatResult` are reused so the
   * composite action matches the legacy standalone tool exactly.
   */
  actions: Record<string, string>;
  /**
   * Two-discriminator extension (e.g. `canvas_ax_gate`). The extra discriminator
   * shape — a single `kind` enum — merged into the advertised schema alongside
   * `action`.
   */
  extraDiscriminatorShape?: ZodRawShape;
  /**
   * Two-discriminator extension: the action enum values (used to build the
   * `action` discriminator when there is no flat `actions` map to derive it from).
   */
  actionEnum?: readonly string[];
  /**
   * Two-discriminator extension: every member op name. Used to build the schema
   * union (all member-op fields, optional) and to populate the folded-op set
   * (`compositeFoldedOpNames`) that suppresses each member op's standalone
   * registration.
   */
  memberOps?: string[];
  /**
   * Two-discriminator extension: resolve the op name from the validated
   * discriminators. Returns `undefined` for an invalid combo so dispatch can
   * raise a loud error instead of silently no-op'ing.
   */
  resolveOp?: (input: { kind: string; action: string }) => string | undefined;
  /**
   * Field-name remap applied to the composite's advertised schema and undone at
   * dispatch. Resolves a collision between a discriminator name and a member-op
   * field of the same name (e.g. `ax.approval.request` has its own `action`
   * field — namespaced to `approvalAction` in the composite so the `action`
   * discriminator wins, then mapped back before invoking the op). Keys are the
   * composite (public) field names; values are the op field names.
   */
  fieldRemap?: Record<string, string>;
}

// ── canvas_ax_gate (plan-007 Slice C): kind × action → 9 ops → 1 tool ─────────

const GATE_KINDS = ['approval', 'elicitation', 'mode'] as const;
const GATE_ACTIONS = ['request', 'resolve', 'await'] as const;

/**
 * Resolve a gate op from its discriminators. Note the irregularities:
 *  - `await` reads the long-poll GET op (`ax.<kind>.get`), NOT `ax.<kind>.await`.
 *  - `resolve` for an elicitation is `ax.elicitation.respond` (not `.resolve`).
 * Returns undefined for an invalid combo so dispatch raises a loud error.
 */
function resolveGateOp(input: { kind: string; action: string }): string | undefined {
  const { kind, action } = input;
  if (!(GATE_KINDS as readonly string[]).includes(kind)) return undefined;
  if (action === 'request') return `ax.${kind}.request`;
  if (action === 'await') return `ax.${kind}.get`;
  if (action === 'resolve') return kind === 'elicitation' ? 'ax.elicitation.respond' : `ax.${kind}.resolve`;
  return undefined;
}

/** The 9 gate ops, in (kind, action) order — single source for memberOps. */
const GATE_OPS: Array<{ op: string; kind: string; action: string }> = GATE_KINDS.flatMap((kind) =>
  GATE_ACTIONS.map((action) => {
    const op = resolveGateOp({ kind, action });
    // Every (GATE_KINDS × GATE_ACTIONS) combo must resolve. Fail loud at module
    // load if a new action/kind is added without a matching resolveGateOp branch,
    // rather than silently propagating the string "undefined" as an op name.
    if (!op) throw new Error(`resolveGateOp has no mapping for kind="${kind}" action="${action}".`);
    return { op, kind, action };
  }),
);

export const compositeToolDefinitions: CompositeToolDefinition[] = [
  {
    toolName: 'canvas_import',
    description:
      'Agent-assisted document ingestion. List jobs, read attachment metadata/download bytes, submit bounded Markdown extraction, or report unavailable. Request, commit, and cancel are human-only HTTP actions.',
    actionSummary: 'list | read | submit | unavailable',
    actions: { list: 'import.list', read: 'import.read', submit: 'import.submit', unavailable: 'import.unavailable' },
  },
  {
    // v0.4.0: the long-deferred snapshot composite (plan-006 #7). The name was
    // held by the legacy save-snapshot standalone through v0.3.x; listing the
    // composite here suppresses all 6 legacy snapshot standalones via
    // compositeFoldedOpNames and frees the name in the same change.
    toolName: 'canvas_snapshot',
    description:
      'Canvas snapshots: save the current state, list saved snapshots, restore one, delete one, garbage-collect old ones, or diff the live canvas against one. Action "save" stores a named snapshot; "list" returns saved snapshots (newest first); "restore" replaces the live canvas with a snapshot; "delete" removes one; "gc" keeps the newest N and deletes the rest (dryRun to preview); "diff" shows added/removed/modified nodes and edges versus a snapshot (by name or id); "restore-node" puts one card (nodeId) back to its content in a snapshot, leaving the rest of the board as it is.',
    actionSummary: 'save | list | restore | restore-node | delete | gc | diff',
    actions: {
      save: 'snapshot.save',
      list: 'snapshot.list',
      restore: 'snapshot.restore',
      'restore-node': 'snapshot.restore-node',
      delete: 'snapshot.delete',
      gc: 'snapshot.gc',
      diff: 'snapshot.diff',
    },
  },
  {
    toolName: 'canvas_board',
    description:
      'Use action "library" for folders and their boards. operation: list, create-folder (path), rename-folder (path, destination), delete-folder (path of an empty folder), move-board (boardId, path; empty string to unfile), pin-board or unpin-board (boardId). To make a subboard, create the child, then add a board node on the parent with data.boardId set to the child id. ' +
      '"move-selection" previews or atomically relocates selected cards and group descendants to a new board, preserves identity and leaves a portal. Supply sourceBoardId, nodeIds, name, expectedRevision and requestId; preview:true reports blockers and the Undo/snapshot boundary. Retry identical input with the same requestId. It never opens the destination. ' +
      'Knowledge data: knowledge-list reads categories/folders/shared relation presets; category-set replaces category (id/name/glyph/decayType/rate/triggers/revalidationMethod); category-remove deletes an unused category by id (explicit folder assignments, including empty folders, refuse deletion); relation-preset-set saves preset (id/name/vocabulary); relation-preset-remove deletes a template without changing existing board vocabularies; folder-set replaces path/categoryId/lifecycleOverride (null inherits). These workspace actions never open a board and are refused under agent scope fences. ' +
      'Boards in this workspace — the library of the human\'s and your working memory, filed in folders on Home. Your writes always go to the open board (activeBoardId); on Home (no board open) your first write opens the most recent board, or a new one when there are none. Action "list" returns every board (with its folder), most recently opened first; "get" reads one (default: the open board); "create" makes a new empty board WITHOUT opening it (optional folder); "open" explicitly switches the server active board to id (null or omitted opens Home), changing the subsequent write target. Humans browsing Map/Graph stay in the library until they explicitly open a board/card; do not infer activeBoardId from their visible library. After creating a board, open its returned id and verify activeBoardId before writing; another participant can switch the board later. "update" renames a board, files it under a folder (folder "" removes it), or designates its README via readmeNodeId. As part of normal board authoring, read the board metadata; if readmeNodeId is null, choose or create a concise markdown introduction explaining its purpose and key context, then designate that node with "update". Preserve an existing README unless the human asks to change it; humans can override the designation manually. "pin" adds a board to the working set (its README and pinned cards reach your brief whichever board is open; optional reason), "unpin" removes it; a pinned board is read-only context, never a write target. Only the human deletes boards.',
    actionSummary:
      'list | get | create | create-from | move-selection | open | update | pin | unpin | library | knowledge-list | category-set | category-remove | relation-preset-set | relation-preset-remove | folder-set',
    actions: {
      library: 'board.library',
      list: 'board.list',
      get: 'board.get',
      create: 'board.create',
      'create-from': 'board.create-from',
      'move-selection': 'board.move-selection',
      open: 'board.open',
      update: 'board.update',
      'knowledge-list': 'knowledge.list',
      'category-set': 'knowledge.category-set',
      'category-remove': 'knowledge.category-remove',
      'relation-preset-set': 'knowledge.relation-preset-set',
      'relation-preset-remove': 'knowledge.relation-preset-remove',
      'folder-set': 'knowledge.folder-set',
      pin: 'board.pin',
      unpin: 'board.unpin',
    },
  },
  {
    toolName: 'canvas_node',
    description:
      'Lifecycle data: lifecycle-get reads effective inheritance, due/source qualification and review history (optional board); lifecycle-set sets full lifecycleOverride or null; review requires outcome retain/revise/externalize/retire/unresolved, evidence and applied. Applied retain/revise/externalize with nonempty evidence also requires expectedContentRevision and expectedSources from the content and sources actually checked; stale reviews fail. Records keep those observations and persist content before evidence. lifecycle-restore requires evidence and explicitly restores retirement, never validation. Retired cards are excluded from active briefs by default. Writes accept expectedBoardId and obey edit locks/scope. ' +
      'Create, read, update, or remove a canvas node. One tool for node CRUD: action "add" creates a node (requires type — markdown, board with data.boardId for a portal, status, context, ledger, trace, file, image, webpage, html, group, etc.); "get" reads one node by id; "update" patches an existing node (title, content, position, size, data); "remove" deletes a node by id. For spec-driven content (json-render, graph) use canvas_render; for external/built apps use canvas_app (actions: open-mcp-app, diagram, build-artifact).',
    actionSummary: 'add | get | update | remove | lifecycle-get | lifecycle-set | review | lifecycle-restore',
    actions: {
      add: 'node.add',
      get: 'node.get',
      update: 'node.update',
      remove: 'node.remove',
      'lifecycle-get': 'node.lifecycle-get',
      'lifecycle-set': 'node.lifecycle-set',
      review: 'node.review',
      'lifecycle-restore': 'node.lifecycle-restore',
    },
  },
  {
    toolName: 'canvas_render',
    description:
      'Spec-driven content: discover the schema, validate a payload, or create a json-render / graph node. Action "describe-schema" returns the json-render component catalog + create schemas; "validate" checks a spec or graph payload without creating a node; "add-json-render" creates a json-render node from a complete spec; "stream-json-render" progressively builds one from SpecStream patches (omit nodeId to create, pass it back to append, done=true to finish); "add-graph" creates a chart node (line, bar, pie, area, scatter, radar, stacked-bar, composed, sparkline, dot-plot, bullet, slopegraph); "workboard" materializes a live AX work-item board (a json-render node with a column per status) that auto-refreshes whenever work items change — idempotent, rebuilding the existing board in place.',
    actionSummary: 'describe-schema | validate | add-json-render | stream-json-render | add-graph | workboard',
    actions: {
      'describe-schema': 'schema.describe',
      validate: 'spec.validate',
      'add-json-render': 'jsonrender.add',
      'stream-json-render': 'jsonrender.stream',
      'add-graph': 'graph.add',
      workboard: 'render.workboard',
    },
  },
  {
    toolName: 'canvas_edge',
    description:
      'Create structural links that tools and the relations overview can read. Action "add" connects two nodes (type: flow=sequential, depends-on=dependency, relation=general, references=cross-reference; from/to take node ids, or fromSearch/toSearch resolve by title/content); "update" patches an existing edge in place (label, type, style, animated); "remove" deletes an edge by id.',
    actionSummary: 'add | remove',
    actions: {
      add: 'edge.add',
      update: 'edge.update',
      remove: 'edge.remove',
    },
  },
  {
    toolName: 'canvas_group',
    description:
      'Manage node groups. Action "create" makes a new group (optionally with initial child node ids); "add" moves nodes into an existing group; "ungroup" dissolves a group, releasing its children.',
    actionSummary: 'create | add | ungroup',
    actions: {
      create: 'group.create',
      add: 'group.add',
      ungroup: 'group.remove',
    },
  },
  {
    toolName: 'canvas_history',
    description:
      'Step through canvas mutation history. Action "undo" reverses the last mutation; "redo" reapplies it. History is session-scoped (in-memory, last 200 operations).',
    actionSummary: 'undo | redo',
    actions: {
      undo: 'canvas.undo',
      redo: 'canvas.redo',
    },
  },
  {
    toolName: 'canvas_view',
    description:
      'Canvas viewport and layout control. Action "arrange" auto-lays-out nodes (grid/columns/etc.); "focus" pans/zooms the viewport to a node; "fit" zooms to fit all nodes in view; "clear" removes every node and edge from the canvas; "add-annotation" draws marks or text in world coordinates, including arrows between cards for visual emphasis (use canvas_edge for a structural link); "update-annotation" changes supplied fields on a mark by id; "remove-annotation" erases a whole mark by id; "get-tour"/"set-tour" read or persist the presentation tour; "tour-go" presents a stop (stop index or step next/previous); "tour-exit" leaves presentation; "move" eases the camera to a nodeId, world rect or viewport over a duration. Camera actions never enter undo history.',
    actionSummary:
      'arrange | focus | fit | clear | add-annotation | update-annotation | remove-annotation | get-tour | set-tour | tour-go | tour-exit | move',
    actions: {
      'get-tour': 'tour.get',
      'set-tour': 'tour.set',
      'tour-go': 'tour.go',
      'tour-exit': 'tour.exit',
      move: 'camera.move',
      arrange: 'arrange',
      focus: 'node.focus',
      fit: 'view.fit',
      clear: 'canvas.clear',
      'add-annotation': 'annotation.add',
      'update-annotation': 'annotation.update',
      'remove-annotation': 'annotation.remove',
    },
  },
  {
    toolName: 'canvas_query',
    description:
      'Read the board cheapest-first. Action "context" returns a budgeted cross-board brief with a durable consumer cursor (budget is UTF-16 characters); "graph" explores the library relation graph (focus: board ID, qualified node key, or pins; depth: 0–4), summaries only; "search" finds nodes by title/content keywords; "layout" returns a compact layout (full:true includes node data); "validate" checks geometry and endpoints. With no board open and no explicit board target, context returns only {boardContext}; layout adds boardContext. Its status is "no-board-open", message is "No board open.", and lastBoard is {id, name} or null, not that board\'s contents. Reads never open it.',
    actionSummary: 'context | graph | search | layout | validate',
    actions: {
      context: 'context.get',
      graph: 'memory-graph.get',
      search: 'search',
      layout: 'layout.get',
      validate: 'validate.get',
    },
  },
  {
    toolName: 'canvas_app',
    description:
      'Open external / built-content apps on the canvas. Action "open-mcp-app" connects to an external MCP server that declares a ui:// app resource, calls a tool, and opens the result inside an mcp-app node (full transport call — pass transport + toolName); "diagram" draws a hand-drawn diagram via the hosted Excalidraw preset (pass elements); "build-artifact" bundles a single-file HTML web artifact from React/Tailwind source (title + appTsx) and optionally opens it on the canvas. build-artifact can be long-running (minutes) on cold workspaces — set a long client timeout.',
    actionSummary: 'open-mcp-app | diagram | build-artifact',
    actions: {
      'open-mcp-app': 'mcpapp.open',
      diagram: 'diagram.open',
      'build-artifact': 'webartifact.build',
    },
  },
  {
    toolName: 'canvas_webview',
    description:
      'Drive the headless Bun.WebView automation session for the workbench. Action "status" reads automation status (supported, active, backend, viewport, url); "start" starts/replaces the session (backend chrome|webkit, width, height, chromePath, chromeArgv, dataStoreDir); "stop" stops the active session; "resize" sets the viewport (width, height required); "evaluate" runs JavaScript in the page (pass exactly one of expression or script; script is wrapped in an async IIFE). Capturing a screenshot is NOT folded here — use the standalone canvas_screenshot tool (it returns a binary image payload).',
    actionSummary: 'status | start | stop | resize | evaluate',
    actions: {
      status: 'webview.status',
      start: 'webview.start',
      stop: 'webview.stop',
      resize: 'webview.resize',
      evaluate: 'webview.evaluate',
    },
  },
  // ── AX composites (plan-007 Slice C / plan-006 §11–15) ───────────
  {
    toolName: 'canvas_ax_state',
    description:
      'Read or set host-agnostic PMX AX state. Action "get" reads the AX state + agent-ready context (pinned/focused context, focus field); "set-focus" places node IDs in the AX focus field (nodeIds); "set-policy" patches the tool/prompt policy (tools.allowed|excluded|approvalRequired, prompt.systemAppend|mode — merges with existing); "report-capability" records a host/session capability for diagnostics; "presence" reads agent presence (who is writing, phase, attached session); "set-presence" updates this caller\'s presence (phase idle|thinking|tooling|waiting-approval, detail, focusNodeId, cursor, attached — attached:true starts a session, false ends it; contextUsage {used,total} reports the agent\'s real token usage, which the board\'s context panel names). Adapters may pass a source label (e.g. codex).',
    actionSummary: 'get | set-focus | set-policy | report-capability | presence | set-presence',
    actions: {
      get: 'ax.get',
      'set-focus': 'ax.focus.set',
      'set-policy': 'ax.policy.set',
      'report-capability': 'ax.host-capability.report',
      presence: 'ax.presence.get',
      'set-presence': 'ax.presence.set',
    },
  },
  {
    toolName: 'canvas_ax_work',
    description:
      'Manage canvas-bound AX work items and review annotations. Action "add" creates a work item (title, optional status todo|in-progress|blocked|done|cancelled, detail, nodeIds); "update" patches a work item by id (title/status/detail/nodeIds); "annotate" adds a review annotation (comment/finding) anchored to a node, file, or region (body, kind, severity, anchorType, nodeId/file/region). Work items and review annotations participate in snapshots and are exposed via canvas://ax-work.',
    actionSummary: 'add | update | annotate',
    actions: {
      add: 'ax.work.create',
      update: 'ax.work.update',
      annotate: 'ax.review.add',
    },
  },
  {
    toolName: 'canvas_ax_gate',
    description:
      'Drive the full lifecycle of a canvas-bound AX gate — request, resolve, or await — across all three gate kinds. kind: approval | elicitation | mode. action: request (open a pending gate), resolve (approval/mode take a decision approved|rejected; elicitation takes a response object), await (block until the gate leaves pending or timeoutMs elapses; 0 = immediate read). Gates are canvas-bound, snapshotted, and exposed via canvas://ax-work. NOTE: the approval machine-readable action identifier is passed as approvalAction (the action field is the lifecycle discriminator).',
    actionSummary: 'request | resolve | await (× kind: approval | elicitation | mode)',
    actions: {},
    actionEnum: GATE_ACTIONS,
    extraDiscriminatorShape: {
      kind: z.enum(GATE_KINDS).describe('Gate kind: approval | elicitation | mode.'),
    },
    memberOps: GATE_OPS.map((entry) => entry.op),
    resolveOp: resolveGateOp,
    // ax.approval.request defines its own optional `action` field (a
    // machine-readable identifier the gate guards) — it collides with the gate
    // lifecycle `action` discriminator. Namespace it to `approvalAction` in the
    // composite schema and map it back to `action` before invoking the op, so the
    // approval field stays settable AND the discriminator stays clean. (Verified:
    // `action` is the ONLY field on any of the 9 gate ops that collides with a
    // discriminator name.)
    fieldRemap: {
      approvalAction: 'action',
    },
  },
  {
    toolName: 'canvas_ax_timeline',
    description:
      'Read or write the bounded PMX AX timeline. Action "read" returns recent agent-events, evidence, and steering messages plus counts (limit); "record-event" records a normalized agent-event (kind prompt|assistant-message|tool-start|tool-result|failure|approval|steering, summary, detail, data); "add-evidence" records an evidence item (kind logs|tool-result|screenshot|file|diff|test-output, title, body, ref); "send-steering" records a steering message (message); "reads" returns the context read log — which canvas context each agent read and which pinned nodes reached it — with a per-consumer summary (limit); "read-status" returns, per node on a board, when an agent last read its content, who, and the content revision it read (board). Timeline rows persist for diagnostics/continuity but are not restored by snapshots; exposed via canvas://ax-timeline.',
    actionSummary: 'read | record-event | add-evidence | send-steering | reads | read-status',
    actions: {
      read: 'ax.timeline.get',
      'record-event': 'ax.event.record',
      'add-evidence': 'ax.evidence.add',
      'send-steering': 'ax.steer',
      reads: 'ax.reads.list',
      'read-status': 'ax.reads.status',
    },
  },
  {
    toolName: 'canvas_ax_delivery',
    description:
      'Adapterless PMX AX delivery. Action "claim" claims pending undelivered steering for a consumer (loop-safe — never returns steering the consumer originated) plus pendingActivity (open work items / approval gates / elicitations / mode requests awaiting the agent); "mark" marks a steering message delivered by id so it is not handed out again. Resolve pendingActivity via canvas_ax_gate / canvas_ax_work, not mark.',
    actionSummary: 'claim | mark',
    actions: {
      claim: 'ax.delivery.pending',
      mark: 'ax.delivery.mark',
    },
  },
  {
    toolName: 'canvas_intent',
    description:
      'Ghost Cursor of Intent: announce the spatial move you are ABOUT to make so the canvas paints a faint pre-commit placeholder (legibility: the human sees the next move forming, and can veto it). Action "signal" registers an intent (kind create|move|connect|remove|edit; pass position for move; omit it for create to ghost where the canvas will place the node, and the linked create lands there; nodeId for move/edit/remove, edge for connect; optional label, reason, confidence 0..1, seq, ttlMs, and a stable id); "update" patches a live intent by id; "clear" abandons/dissolves it. To make veto authoritative, pass the returned id as intentId on the real canvas_node/canvas_edge/canvas_group/canvas_render mutation: a human veto rejects the mutation; quiet expiry lets it proceed unlinked. A successful linked mutation settles the ghost automatically. Intents are ephemeral presence: never persisted, never snapshotted, auto-expire (~8s).',
    actionSummary: 'signal | update | clear',
    actions: {
      signal: 'intent.signal',
      update: 'intent.update',
      clear: 'intent.clear',
    },
  },
];

/**
 * Operation names FOLDED by a composite, DERIVED from the composites: every op
 * a composite folds had its standalone single-purpose tool REMOVED in v0.3.0
 * (see docs/api-stability.md). This set is the do-not-register list —
 * `registerOperationTools` skips any op whose name is in it, since the op is
 * only reachable through its composite (and through `canvas_batch`) now.
 * Deriving it from the composites keeps suppression in lockstep with them — a
 * newly folded action is automatically suppressed from standalone registration.
 */
export function compositeFoldedOpNames(definitions: CompositeToolDefinition[] = compositeToolDefinitions): Set<string> {
  const names = new Set<string>();
  for (const def of definitions) {
    // Single-discriminator composites: the flat `actions` map values.
    for (const opName of Object.values(def.actions)) {
      names.add(opName);
    }
    // Two-discriminator composites (canvas_ax_gate): the explicit `memberOps`
    // list (the flat `actions` map is empty for these).
    if (def.memberOps) {
      for (const opName of def.memberOps) {
        names.add(opName);
      }
    }
  }
  return names;
}
