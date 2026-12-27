# JavaScript/TypeScript SDK (Bun runtime)

The published SDK entrypoint is Bun-first. Node.js consumers should use the
[CLI](cli.md), [MCP server](mcp.md), or [HTTP API](http-api.md) instead.

```bash
bun add pmx-canvas
```

On Home, `canvas.getLayout()` adds the [no-board-open `boardContext`](http-api.md#canvas-state),
including the last opened board's id and name, or `null`. `getContextBrief()` returns
`{boardContext}` on Home instead of rejecting. `getLayout({board: id})` still reads
that board without opening it. Existing write behavior is unchanged.

## Agent messages

These methods are on the main branch. They aren’t in the npm release `0.14.1`.

Use `const { session } = await canvas.startMessageSession({ label: 'Browser' })` once per agent. Keep the session private. Pass it to `await canvas.messages(session, { action: 'peers' })` or the other [message actions](mcp.md#agent-messages). If you supplied `targetBoardId` at registration, include it in every message action.

Calls refresh the lease (60 seconds by default). Use `await canvas.renewMessageSession(session)` to renew without claiming anything and `await canvas.endMessageSession(session)` when done. Separate processes should connect to the same server over HTTP rather than opening independent in-memory inboxes.

## Opening a saved app

To create a local [Web App](node-types.md#web-app), bundle the frontend into one
HTML file outside Canvas. The SDK doesn't compile TSX. Save the file under the
workspace root and run this in the SDK process that has the target board open:

```ts
import { openWebArtifactInCanvas } from 'pmx-canvas';

openWebArtifactInCanvas({
  title: 'Platform poll',
  filePath: '.pmx-canvas/artifacts/poll.html',
});
```

Keep the file in place. The SDK creates an `mcp-app` node with
`data.viewerType: 'web-artifact'`. You can't pass `web-artifact` as the type to
`node.add` or `pmx-canvas node add`. To store the document on the board instead,
pass its contents to `canvas.addHtmlNode({ title, html })`.

## Listener migration from 0.14.1

Hosts that use the exported `canvasState` now own their subscriptions. Replace
`setContextReadListener(handler)` with `onContextRead(handler)` and
`setWorkItemsChangedListener(handler)` with `onWorkItemsChanged(handler)`.
`onMutation(handler)` also subscribes independently. Calling it again keeps the
first handler active. To replace a handler, call its unsubscribe function first.

```ts
const stopReads = canvasState.onContextRead(handleRead);
const stopWorkItems = canvasState.onWorkItemsChanged(handleWorkItems);
const stopMutations = canvasState.onMutation(handleMutation);
// When this host stops:
stopReads();
stopWorkItems();
stopMutations();
```

## Knowledge lifecycle data

`await canvas.knowledge({action: "list"})` reads the workspace category list and folder
properties. `category-set` and `folder-set` use the [HTTP contract fields](http-api.md#knowledge-lifecycle-data-plan-017-slice-1)
without opening a board. `await canvas.lifecycle({action: "get", id, board})` reads inherited
policy and review history; `set`, `review` and `restore` write the active board and accept
`expectedBoardId`. These registry-backed SDK writes obey the same scope and human edit locks
as HTTP/MCP. New authored cards start fresh until their effective policy first requires
review, without an evidence-validation record. Use `data: {contentOrigin: 'imported'}`
on historical content; edits never reset its freshness or validate it. See the
[lifecycle contract](http-api.md#knowledge-lifecycle-data-plan-017-slice-1).

After actually checking the card and its evidence, capture its semantic version rather than
acknowledging a newer body you have not read:

```ts
const reviewed = canvas.getNode(cardId)!;
// Inspect this content and verify its source before recording success.
await canvas.lifecycle({
  action: 'review', id: cardId, expectedBoardId: boardId,
  outcome: 'retain', evidence: 'Checked source revision v2', applied: true,
  expectedContentRevision: reviewed.contentRevision ?? 0,
});
```

Missing/stale validating preconditions fail. Reviewed content must persist before the audit
record. Read, edit, refresh and explicit retirement restore never renew validation; historical
records retain their reviewed revision, and legacy unversioned evidence remains unknown.

## Canvas annotations

```ts
const markId = await canvas.addAnnotation({
  id: 'question-about-option-b',
  type: 'text',
  points: [{ x: 160, y: 320 }],
  text: 'Use this option?',
});
await canvas.removeAnnotation(markId);
```

Omit `type` for freehand ink and supply at least two world-coordinate points.
Both methods are asynchronous and use the same validation and scope fences as
HTTP/MCP. Creation returns the mark ID; removal returns `true` or rejects if the
ID does not exist. Bounds and creation time are server-derived, not SDK inputs.
See [annotation defaults and retries](http-api.md#annotations).

## Library folders

`canvas.manageLibrary({ operation: 'list' })` returns folder paths, board locations and pin states. Use the [Library operations](http-api.md#boards) to change them without opening a board.

An authorized agent can now delete a board through the Library. Show the
person the board ID and current name and wait for explicit confirmation before
calling `canvas.manageLibrary({ operation: 'delete-board', boardId, confirmName })`.
The server rejects a name that no longer matches. Trusted in-process hosts keep
their existing deletion authority.

## Board tours

`canvas.getTour()` returns `{ tour, derived, position }`, matching HTTP and MCP.
Read stops from `canvas.getTour().tour.stops`. `derived` is true when stops come
from group reading order rather than a saved tour. `position` is the current
stop index, or null outside a tour.
This is a breaking change in 0.10: replace `.getTour().stops` with `.getTour().tour.stops`.
`canvas.setTour(tourOrNull)` saves the tour or resets it to derived group order.
See the [tour contract](http-api.md#board-tours) for navigation and camera moves.

## Quick example

`canvas.addNode` also accepts `destinationBoardId`, `requestId`, and
`expectedBoardId` for [static destination creation and durable retries](http-api.md#nodes).
The destination does not activate that board; `expectedBoardId` guards the active board.
Use a new request id for a new logical creation, including intentional identical content.
Retrying the same id/input/destination returns the original receipt, even after removal,
and never resurrects the node. Mismatched reuse fails. Either destination/retry field
restricts creation to markdown, status, context, ledger, trace, diff, mermaid and plain html;
runtime types, primitives, intents and membership changes fail explicitly. Both boards'
fences are conservatively enforced. This is creation-only, not background CRUD.

`canvas.createGroup` and `canvas.addEdge` accept those same three fields, so a
background import can create its cards, enclosing frame and relations without
navigation. Group children and edge endpoints resolve on the destination;
`toBoardId` still selects an independent foreign edge target. Both methods return
IDs as before. Replaying a request returns its original ID, not a later edited
value or a resurrected object.

`canvas.search(query, { boardId, folder, scope, limit })` shares HTTP/MCP search
ranking. Board and folder filters intersect; a folder includes its descendants
(`""` means unfiled). Filters default omitted scope to library, while explicit
active scope never widens. Filtering precedes limits and never opens boards.

```ts
import { createCanvas } from 'pmx-canvas';

const canvas = createCanvas({ port: 4313 });
await canvas.start({ open: true });

// Add nodes — addNode/getNode/addHtmlNode return the created node: `.id`
// (plus a `.nodeId` alias), geometry, `.data`, and `.surfaceUrl` for
// surface-eligible types (html, json-render, graph, …).
const n1 = canvas.addNode({ type: 'markdown', title: 'Plan', content: '# Step 1\nDo the thing.' });
const n2 = canvas.addNode({ type: 'status', title: 'Build', content: 'passing' });
const n3 = canvas.addNode({ type: 'file', content: 'src/index.ts' });

// Connect them (edges and groups reference node ids)
canvas.addEdge({ from: n1.id, to: n2.id, type: 'flow' });

// Group related nodes
canvas.createGroup({ title: 'Build Pipeline', childIds: [n1.id, n3.id] });

// Self-contained HTML in a sandboxed iframe
canvas.addHtmlNode({
  title: 'Cost projection',
  summary: 'The Q2 plan uses 60% of the budget.',
  html: '<p>Q2 budget: £6,000 of £10,000</p><meter value="6000" max="10000">60%</meter>',
});

// Generated HTML communication primitive, stored as a sandboxed html node
canvas.addHtmlPrimitive({
  kind: 'choice-grid',
  title: 'Implementation options',
  data: {
    items: [
      { title: 'Small patch', summary: 'Least disruption.', pros: ['Fast'], cons: ['Less flexible'] },
    ],
  },
});

// Hand-drawn diagram via the Excalidraw MCP-app preset
await canvas.addDiagram({
  elements: [
    { type: 'rectangle', id: 'r1', x: 80, y: 80, width: 160, height: 60,
      roundness: { type: 3 }, backgroundColor: '#a5d8ff', fillStyle: 'solid',
      label: { text: 'Agent' } },
  ],
  title: 'Quick sketch',
});

// Batch-build a graph and group around it
await canvas.runBatch([
  {
    op: 'graph.add',
    assign: 'graph',
    args: {
      title: 'Major wins',
      graphType: 'bar',
      data: [
        { label: 'Docs', value: 5 },
        { label: 'Tests', value: 8 },
      ],
      xKey: 'label',
      yKey: 'value',
    },
  },
  {
    op: 'group.create',
    args: {
      title: 'Quarterly graphs',
      childIds: ['$graph.id'],
    },
  },
]);

// Arrange and inspect
canvas.arrange('grid');
console.log(canvas.validate());
console.log(canvas.getLayout());

// AX context for host adapters
canvas.setAxFocus([n1.id], { source: 'sdk' });
console.log(canvas.getAxState());
console.log(canvas.getAxContext());

// Agents may delete through the Library after confirmation of the board name and ID.
// Open the intended board before writing: this also switches the shared workbench.
const board = await canvas.createBoard('Q4 planning', 'Planning'); // optional folder
await canvas.updateBoard(board.id, { folder: 'Planning/Quarterly' }); // nested folders; null unfiles it
await canvas.openBoard(board.id);
console.log(canvas.listBoards()); // { activeBoardId, boards }
const intro = canvas.addNode({ type: 'markdown', title: 'README', content: '# Quarterly planning' });
await canvas.setBoardReadme(board.id, intro.id);
console.log(await canvas.searchLibrary('quarterly', 20));
console.log(await canvas.createBoardFrom({
  sourceBoardId: board.id, name: 'Q1 follow-up', nodeIds: [intro.id], includeReadme: true, preview: true,
}));
console.log(await canvas.getContextBrief({ consumer: 'my-adapter:workspace', budget: 16000 }));
// The same summary-only board/card projection as Home Map, without switching.
console.log(await canvas.getMemoryGraph({ focus: 'pins', depth: 2 }));
console.log(await canvas.getMemoryGraph({ focus: JSON.stringify([board.id, intro.id]), depth: 1 }));
console.log(await canvas.getMemoryGraph({ projection: 'boards' })); // Compact board-only summaries; default is 'full'
// Depth defaults to 2; explicit 0 is valid, bounded to integer values 0–4.
await canvas.updateBoard(board.id, { mapPosition: { x: 200, y: 120 } }); // null resets to generated Map placement
await canvas.openBoard(null); // Home

// Read another board without opening it; unknown board IDs throw.
console.log(canvas.getLayout({ board: board.id }));
console.log(canvas.getNode(intro.id, { board: board.id }));
await canvas.openBoard(board.id);
// With a source board open, connect a local card to a remote card by qualified identity.
// canvas.addEdge({ from: intro.id, to: remoteCardId, toBoardId: remoteBoardId, type: 'references' });

// Export — one self-contained HTML file of a board, readable with no install
const { path } = await canvas.exportBoard({ board: board.id });

// Backup — every board in one file; restore keeps canvas.db.before-restore
await canvas.backup({ to: './backups', keep: 14 });
await canvas.setBackupSchedule({ every: '24h' });
console.log(await canvas.getBackupStatus());

// AX primitives — host-agnostic agent-experience layer
// Timeline (persisted for diagnostics, retention-bounded, not snapshotted)
canvas.recordAxEvent({ kind: 'tool-start', summary: 'ran tests' }, { source: 'sdk' });
canvas.addEvidence({ kind: 'test-output', title: 'unit pass' }, { source: 'sdk' });
console.log(canvas.getAxTimeline({ limit: 50 }));
console.log(canvas.getContextReads(50)); // context read log + per-consumer delivery summary
console.log(canvas.getNodeReadStatus()); // per node: last agent read, by whom, at which content revision
console.log(canvas.getBoardLastRead(board.id)); // a board's last agent read (a pinned board's map counts), or null

// Canvas-bound (rides snapshots + restore, cleared by canvas.clear())
const work = canvas.addWorkItem({ title: 'Wire up auth', status: 'in-progress', nodeIds: [intro.id] }, { source: 'sdk' });
canvas.updateWorkItem(work.id, { status: 'done' });
const gate = canvas.requestApproval({ title: 'Deploy to prod', action: 'deploy.prod' }, { source: 'sdk' });
canvas.resolveApproval(gate.id, 'approved', { source: 'sdk' });
// Only held gates can reopen. Approved/rejected gates are final and return null.
canvas.reopenApproval(gate.id); // null; use requestApproval() for a new decision
canvas.addReviewAnnotation({ body: 'off-by-one', kind: 'finding', severity: 'error', anchorType: 'file', file: 'src/x.ts' }, { source: 'sdk' });

// Host/session capability (own table, survives clear)
canvas.reportHostCapability({ host: 'copilot', canvas: true, sessionMessaging: true }, { source: 'sdk' });
console.log(canvas.getHostCapability());

// Node interactions — one capability-gated envelope; the server re-validates and
// clamps sandboxed surfaces (html-node/mcp-app/json-render) to their own node.
canvas.submitAxInteraction({ type: 'ax.work.create', sourceNodeId: intro.id, payload: { title: 'Wire auth' } });

// Delivery — claim pending steering for a consumer (loop-safe), then acknowledge
const pending = canvas.getPendingSteering({ consumer: 'copilot', limit: 20 });
if (pending[0]) canvas.markSteeringDelivered(pending[0].id, 'copilot');

// Elicitation + mode requests (canvas-bound, snapshotted)
const elic = canvas.requestElicitation({ prompt: 'Who owns this?', fields: ['owner'] }, { source: 'sdk' });
canvas.respondElicitation(elic.id, { owner: 'alice' });
const mode = canvas.requestMode({ mode: 'execute', reason: 'plan approved' }, { source: 'sdk' });
canvas.resolveModeRequest(mode.id, 'approved');

// Command registry + tool/prompt policy
console.log(canvas.getCommandRegistry());
canvas.invokeCommand('pmx.plan', { note: 'draft a plan' }, { source: 'sdk' });
canvas.setPolicy({ tools: { excluded: ['shell'] }, prompt: { mode: 'concise' } }, { source: 'sdk' });
console.log(canvas.getPolicy());
```

## Agent-assisted document import

With the `canvas` and `board` above, attach a local PDF of up to 20 MiB. The target board must be open.

```ts
await canvas.openBoard(board.id);
const attached = canvas.attachDocument({
  boardId: board.id,
  name: 'report.pdf',
  mime: 'application/pdf',
  bytes: await Bun.file('report.pdf').bytes(),
});
console.log(attached.import.id);
```

In the workbench, ask for the import. Only after the job is `requested` can the connected
agent submit a draft. `canvas.readImport(id)` includes `bytes` for sources up to 2 MiB and
a `downloadPath` for larger files. After reading the source, the agent calls
`canvas.submitImport(id, sections, agentDescription, warnings)` with the extracted Markdown,
page references and any limitations. The SDK doesn’t launch an agent or convert files.

Review the draft on the original board before committing it. `requestImport`, `cancelImport`
and `commitImport` require the workbench’s trusted human token. See the
[import workflow](http-api.md#agent-assisted-document-imports) for the request and review steps.

## WebView automation

```ts
const webview = await canvas.startAutomationWebView({ backend: 'chrome', width: 1280, height: 800 });
console.log(webview.active);
console.log(await canvas.evaluateAutomationWebView('document.title'));
await canvas.resizeAutomationWebView(1440, 900);
const screenshot = await canvas.screenshotAutomationWebView({ format: 'png' });
console.log(screenshot.byteLength);
await canvas.stopAutomationWebView();
```

## See also

- [Node types](node-types.md) — what each node type is for
- [HTTP API](http-api.md) — the same operations from any language
- [MCP reference](mcp.md) — the agent-facing surface
