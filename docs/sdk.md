# JavaScript/TypeScript SDK (Bun runtime)

Use the SDK to run Canvas inside a [Bun](https://bun.sh) process. To talk to an existing server or use Node.js, use the [HTTP API](http-api.md), [CLI](cli.md) or [MCP server](mcp.md).

## Quick example

In a new project folder, install the package:

```bash
bun add pmx-canvas
```

Save this as `first.ts` and run `bun run first.ts`. It creates a board, adds a card and prints both IDs. Each run creates a new board.

```ts
import { createCanvas } from 'pmx-canvas';

const canvas = createCanvas();
await canvas.start({ open: false, allowPortFallback: true });
try {
  const board = await canvas.createBoard('Cabin budget');
  await canvas.openBoard(board.id);
  const intro = canvas.addNode({
    type: 'markdown', title: 'Oak flooring',
    content: 'Oak flooring costs £48 per square metre.',
    expectedBoardId: board.id,
  });
  console.log(board.id, intro.id);
} finally {
  canvas.stop();
}
```

Run [the CLI](cli.md#start-a-local-board) in the same folder to see the saved board. To reuse a board in your script, pick its `id` from `canvas.listBoards().boards` instead of calling `createBoard`. `openBoard` changes the shared workbench. `expectedBoardId` stops the write if someone switches boards.

For the examples below, put the calls inside the `try` block after `console.log`.

## Find and read cards

```ts
console.log(canvas.search('oak'));
console.log(canvas.search('oak', { scope: 'library', limit: 10 }));
console.log(canvas.getNode(intro.id, { board: board.id }));
console.log(canvas.getLayout({ board: board.id }));
```

`getNode` and `getLayout` can read another board without opening it. An unknown board ID throws. A missing card returns `undefined`. `addNode`, `addHtmlNode` and `getNode` return cards with `id` (also `nodeId`), position, size, `data` and, for types such as HTML and graphs, `surfaceUrl`.

Search defaults to the open board. A `boardId` or `folder` filter searches the library unless you specify `scope: 'active'`. Both filters apply before `limit`. A folder includes subfolders. Use `folder: ''` for unfiled boards.

## Connect and group cards

```ts
const estimate = canvas.addNode({
  type: 'markdown', title: 'Flooring estimate',
  content: '20 m² at £48 per m² comes to £960.',
  expectedBoardId: board.id,
});
canvas.addEdge({ from: intro.id, to: estimate.id, type: 'references' });
canvas.createGroup({ title: 'Flooring', childIds: [intro.id, estimate.id] });
console.log(canvas.validate());
```

Use `canvas.arrange('grid')` to rearrange the board. To link to a card on another board, pass its ID as `to` and the other board's ID as `toBoardId`.

## Pins and context

Use `'add'` to keep the current pins. The default, `'set'`, replaces them. Pinning selects context. Send your request in the assistant's chat.

```ts
canvas.setContextPins([intro.id], 'add');
console.log(await canvas.getContextBrief({ consumer: 'my-adapter:workspace', budget: 16000 }));
```

Use a stable `consumer` to [read changes since the last brief](mcp.md#resources). To follow connections without opening other boards, request summaries from the [memory graph](cli.md#connected-memory). `depth` defaults to 2 and accepts integers from 0 to 4.

```ts
console.log(await canvas.getMemoryGraph({ focus: 'pins', depth: 2 }));
console.log(await canvas.getMemoryGraph({ focus: JSON.stringify([board.id, intro.id]), depth: 1 }));
console.log(await canvas.getMemoryGraph({ projection: 'boards' }));
```

`await canvas.openBoard(null)` returns to Home. On Home, `getLayout()` includes [boardContext](http-api.md#canvas-state) with the last opened board's ID and name, or `null`. `getContextBrief()` returns only `{boardContext}`.

## Library folders

File the board, choose its README and preview a copy. You can also supply a folder as the second argument to `createBoard`.

```ts
await canvas.updateBoard(board.id, { folder: 'Planning/Cabin' });
await canvas.setBoardReadme(board.id, intro.id);
console.log(await canvas.searchLibrary('flooring', 20));
console.log(await canvas.createBoardFrom({
  sourceBoardId: board.id, name: 'Next quote',
  nodeIds: [intro.id], includeReadme: true, preview: true,
}));
```

Pass `folder: null` to unfile a board. To place it on the Map, pass `mapPosition: { x: 200, y: 120 }` to `updateBoard`, or `null` to restore automatic placement. `await canvas.manageLibrary({ operation: 'list' })` returns folder paths, board locations and pin states. Use the [Library operations](http-api.md#boards) to change them without opening a board.

An authorized agent can delete a board through the Library. Show the
person the board ID and current name and wait for explicit confirmation before
calling `canvas.manageLibrary({ operation: 'delete-board', boardId, confirmName })`.
The server rejects a name that no longer matches. Trusted in-process hosts keep
their existing deletion authority.

## Create on another board and retry safely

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

## Export and backup

[Export](http-api.md#static-board-export) one board as an HTML file that someone can read without Canvas:

```ts
const { path } = await canvas.exportBoard({ board: board.id });
console.log(path);
```

To keep a restorable copy of **all boards**, use a [database backup](http-api.md#backup-and-restore). Scheduled backups run while the server is running. A restore keeps the previous database as `canvas.db.before-restore`.

```ts
await canvas.backup({ to: './backups', keep: 14 });
await canvas.setBackupSchedule({ every: '24h' });
console.log(await canvas.getBackupStatus());
```

## HTML, diagrams and graphs

### Add HTML or a ready-made layout

```ts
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
```

### Sketch a diagram with Excalidraw

```ts
await canvas.addDiagram({
  elements: [
    { type: 'rectangle', id: 'r1', x: 80, y: 80, width: 160, height: 60,
      roundness: { type: 3 }, backgroundColor: '#a5d8ff', fillStyle: 'solid',
      label: { text: 'Agent' } },
  ],
  title: 'Quick sketch',
});
```

### Create a graph and its group in one batch

```ts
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
```

## Opening a saved app

To create a local [Web App](node-types.md#web-app), bundle the frontend into one
HTML file outside Canvas. The SDK doesn't compile TSX. Save the file under the
workspace root and run this in the SDK process that has the target board open:

```ts
import { openWebArtifactInCanvas } from 'pmx-canvas';

openWebArtifactInCanvas({
  title: 'Cabin model',
  filePath: '.pmx-canvas/artifacts/cabin.html',
});
```

Keep the file in place. The SDK creates an `mcp-app` node with
`data.viewerType: 'web-artifact'`. You can't pass `web-artifact` as the type to
`node.add` or `pmx-canvas node add`. To store the document on the board instead,
pass its contents to `canvas.addHtmlNode({ title, html })`.

For a [poll or shared calculator](node-types.md#interactive-cards), use `canvas.addHtmlNode` with the complete definition in `html`. Canvas only recognises the definition on an HTML card.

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

## Knowledge lifecycle data

Use `await canvas.knowledge({ action: 'list' })` to find cards due for review in `reviewCards`. To [check the flooring quote](cli.md#knowledge-and-reviews), read the card and its review history together:

```ts
const quote = canvas.getNode(intro.id, { board: board.id });
if (!quote) throw new Error('Quote not found');
const check = await canvas.lifecycle({ action: 'get', id: intro.id, board: board.id });
console.log(quote.content, quote.contentRevision, check.qualification, check.lastValidation);
```

Compare the price with the supplier's quote. Check any linked sources listed in `qualification.observations`. Only record a match if you verified that exact text and those sources:

```ts
await canvas.lifecycle({
  action: 'review', id: intro.id, expectedBoardId: board.id,
  outcome: 'retain', applied: true,
  evidence: 'Supplier quote Q17 confirms £48 per square metre.',
  expectedContentRevision: quote.contentRevision,
  expectedSources: check.qualification.observations,
});
```

If the card or its sources changed, read and check them again. `set`, `review` and `restore` write to the active board and respect scope and edit locks. Only a successful review can renew validation. New cards start fresh without a review record. Mark historical content with `data: { contentOrigin: 'imported' }`.

For workspace defaults, use `canvas.knowledge` with `category-set` or `folder-set`. These actions use the [HTTP review fields](http-api.md#knowledge-lifecycle-data-plan-017-slice-1) without opening a board.

## Agent context and work

Host adapters use the agent experience (AX) methods to share focus, inspect reads and record evidence. The timeline keeps a limited history and is separate from board snapshots.

```ts
canvas.setAxFocus([intro.id], { source: 'sdk' });
console.log(canvas.getAxState());
console.log(canvas.getAxContext());

canvas.recordAxEvent({ kind: 'tool-start', summary: 'ran tests' }, { source: 'sdk' });
canvas.addEvidence({ kind: 'test-output', title: 'unit pass' }, { source: 'sdk' });
console.log(canvas.getAxTimeline({ limit: 50 }));
console.log(canvas.getContextReads(50)); // context read log + per-consumer delivery summary
console.log(canvas.getNodeReadStatus()); // per node: last agent read, by whom, at which content revision
console.log(canvas.getBoardLastRead(board.id)); // a board's last agent read (a pinned board's map counts), or null
```

### Work items, approvals and review notes

Snapshots include these records. `canvas.clear()` removes them.

```ts
const work = canvas.addWorkItem({ title: 'Wire up auth', status: 'in-progress', nodeIds: [intro.id] }, { source: 'sdk' });
canvas.updateWorkItem(work.id, { status: 'done' });
const gate = canvas.requestApproval({ title: 'Deploy to prod', action: 'deploy.prod' }, { source: 'sdk' });
canvas.resolveApproval(gate.id, 'approved', { source: 'sdk' });
// Only held gates can reopen. Approved/rejected gates are final and return null.
canvas.reopenApproval(gate.id); // null; use requestApproval() for a new decision
canvas.addReviewAnnotation({ body: 'off-by-one', kind: 'finding', severity: 'error', anchorType: 'file', file: 'src/x.ts' }, { source: 'sdk' });
```

### Host capabilities and delivery

Host capabilities survive `canvas.clear()`. A sandboxed card can only submit interactions for itself. Mark a message delivered after the consumer receives it.

```ts
canvas.reportHostCapability({ host: 'copilot', canvas: true, sessionMessaging: true }, { source: 'sdk' });
console.log(canvas.getHostCapability());

canvas.submitAxInteraction({ type: 'ax.work.create', sourceNodeId: intro.id, payload: { title: 'Wire auth' } });

const pending = canvas.getPendingSteering({ consumer: 'copilot', limit: 20 });
// After delivery: canvas.markSteeringDelivered(pending[0].id, 'copilot');
```

### Questions, modes and command policy

```ts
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

## Agent messages

These methods need PMX Canvas 0.15.0 or newer.

Use `const { session } = await canvas.startMessageSession({ label: 'Browser' })` once per agent. Keep the session private. Pass it to `await canvas.messages(session, { action: 'peers' })` or the other [message actions](mcp.md#agent-messages). If you supplied `targetBoardId` at registration, include it in every message action.

Calls refresh the lease (60 seconds by default). Use `await canvas.renewMessageSession(session)` to renew without claiming anything and `await canvas.endMessageSession(session)` when done. Separate processes should connect to the same server over HTTP rather than opening independent in-memory inboxes.

## Board tours

`canvas.getTour()` returns `{ tour, derived, position }`, matching HTTP and MCP.
Read stops from `canvas.getTour().tour.stops`. `derived` is true when stops come
from group reading order rather than a saved tour. `position` is the current
stop index, or null outside a tour.
This is a breaking change in 0.10: replace `.getTour().stops` with `.getTour().tour.stops`.
`canvas.setTour(tourOrNull)` saves the tour or resets it to derived group order.
See the [tour contract](http-api.md#board-tours) for navigation and camera moves.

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

## See also

- [Node types](node-types.md) — what each node type is for
- [HTTP API](http-api.md) — the same operations from any language
- [MCP reference](mcp.md) — the agent-facing surface
