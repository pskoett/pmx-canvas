# HTTP API reference

[Start Canvas](cli.md#start-a-local-board) in your project folder. These examples use the local server. If it prints a different port, replace `4313`.

## Render the locally shared board

On the trusted local server, `POST /api/canvas/board-image` accepts `{boardId, nodeId?}` and returns `{data, mimeType, text}` with a base64 JPEG. The server applies Pi's sharing filter, including hidden groups. A private or missing card returns 404. The endpoint does not authorize Pi sessions. A bridge must check the session's read grant for the bound board before requesting the image and again before delivering it. Hosted agents use `canvas_board_image` through authenticated MCP.

## Add a card without switching boards

List the boards. `activeBoardId` identifies the open board, or `null` on Home.

```bash
api=http://localhost:4313/api/canvas
curl "$api/boards"
```

Pick an existing board's `id`, or create a new board and copy `board.id`:

```bash
curl "$api/boards" -H 'Content-Type: application/json' \
  -d '{"name":"Cabin budget"}'
```

Replace `BOARD_ID` below. Read the board to confirm its name. Use `targetBoardId` to send the card to that board even if someone opens a different one.

```bash
curl "$api/boards/BOARD_ID"

curl "$api/node" -H 'Content-Type: application/json' -d '{
  "targetBoardId": "BOARD_ID",
  "type": "markdown",
  "title": "Oak flooring",
  "content": "Oak flooring costs £48 per square metre."
}'
```

The response includes the new card's `id`. Replace `CARD_ID` with it and check the returned `content`:

```bash
curl "$api/node/CARD_ID?board=BOARD_ID"
```

Next: [find a card](#search-for-cards), [read pinned context](#pins), [connect cards](#edges) or [export a board](#static-board-export). For a live client, see [events](#sse-event-stream) and [polling](#polling-transport-proxy-safe).

## Boards

`GET /api/canvas/boards` lists boards by most recently opened. `POST /api/canvas/boards` accepts `name` and an optional `folder` and leaves the new board closed. Names can repeat, so use the ID to identify a board.

### Open a board in the shared workbench

Opening a board changes where untargeted writes go. Verify `activeBoardId` in the response. Pass `{"id":null}` to return to Home.

```bash
curl -X POST http://localhost:4313/api/canvas/boards/open \
  -H 'Content-Type: application/json' -d '{"id":"BOARD_ID"}'
```

On Home, an untargeted card write opens the most recent board or creates one if none exists. `canvas.clear` on Home opens nothing. Use [targetBoardId](#board-targeted-operations) to work without moving anyone's view.

### Copy, rename and pin boards

```bash
# Preview/create an inactive copy from reusable cards (preview false creates)
curl -X POST http://localhost:4313/api/canvas/boards/from \
  -H "Content-Type: application/json" \
  -d '{"sourceBoardId":"board-source","name":"Follow-up","nodeIds":["node-1"],"includeReadme":true,"includeStructure":true,"preview":true}'

# Rename and/or file under a folder on Home ("folder": "" removes it)
curl -X PATCH http://localhost:4313/api/canvas/boards/BOARD_ID \
  -H "Content-Type: application/json" -d '{"name":"Q4 planning (final)","folder":"Planning"}'

# Designate a Markdown card on this board as its README (null clears it)
curl -X PATCH http://localhost:4313/api/canvas/boards/BOARD_ID \
  -H "Content-Type: application/json" -d '{"readmeNodeId":"CARD_ID"}'

# Pin a board into the agent's working set (its README and pinned cards reach every
# brief, whichever board is open; read-only context, never a write target), or unpin it.
# A repeat pin keeps its first attribution. Every board carries `pin` ({pinnedBy,
# pinnedAt, reason} or null).
curl -X POST http://localhost:4313/api/canvas/boards/BOARD_ID/pin \
  -H "Content-Type: application/json" -d '{"reason":"Q4 rests on it"}'
curl -X POST http://localhost:4313/api/canvas/boards/BOARD_ID/unpin
```

### Manage the library

`POST /api/canvas/library` manages the local Library without opening a board. Pass `operation` and the fields below. Results include `folders` and `boards` with `id`, `name`, `folder` and `pinned`.

| `operation` | Fields and effect |
| --- | --- |
| `list` | No other fields. |
| `create-folder` | `path` |
| `rename-folder` | `path`, `destination`. Keeps boards, subfolders and settings. Cannot merge or overwrite folders. |
| `move-board` | `boardId`, `path`. Use `""` for Unfiled. |
| `rename-board` | `boardId`, `name` |
| `pin-board`, `unpin-board` | `boardId` |
| `place-board` | `boardId`, `mapPosition: {x,y}` or `null` for automatic placement. |
| `copy-board` | `boardId`, `name`, fresh UUID `requestId`. Optional `path`, `nodeIds`, `includeReadme`, `includeStructure`. Defaults to the source folder and all reusable cards with README and structure. Returns `copiedBoardId`. |
| `delete-folder` | `path` of an empty folder. |
| `delete-board` | `boardId`, `confirmName`. The name must exactly match the current one. |

Before permanent deletion, the agent must show the board name and ID and wait for explicit human confirmation. The server checks the target, not the chat transcript. The workbench's separate `DELETE /api/canvas/boards/:id` route requires both `x-pmx-workbench: 1` and the per-boot `x-pmx-workbench-token`. It deletes snapshots too and returns to Home if the board was open. In-process SDK hosts retain deletion authority.

### Track board changes

Every change emits a `boards-changed` SSE frame with
`{ activeBoardId, boards, catalogEpoch, catalogRevision, reloadRevision, boardGeneration }`.
Board-list and board-mutation responses carry the same catalog fields. Within a server
process, `catalogRevision` increases for every catalog snapshot; reject older or duplicate
snapshots before changing board identity or camera. Only a current `connected` handshake
authorizes a replacement `catalogEpoch`. `reloadRevision` is a sticky library-restore marker,
retained by subsequent GETs so an overtaking response cannot hide a restore.
`boardGeneration` identifies the loaded board incarnation, including revisits and restores.

### Folders and Map

`folder` is a folder path, for example `Engineering/Canvas/Decisions`.
Home renders nested, collapsible folders and searches board names and paths.
Paths support up to eight levels, each with 1–60 characters; surrounding spaces
are trimmed. Empty segments and `.`/`..` are rejected. `null` or `""` unfiles a
board. The Library includes folders derived from board paths and folders created
with `create-folder`. Explicit folders persist when empty. Moving a board changes
its path, not its ID or content.

Home offers Folders and Map. Folders are neutral organization, independent
of links. `PATCH /api/canvas/boards/<board-id>` accepts
`mapPosition: { x, y }` (finite numbers) to persist a dragged Map position in
SQLite, or `mapPosition: null` to return to the generated folder layout.
Creating a copy records `previousBoardId` as its source board ID; it does not
open either board.
Board-list `links` expose qualified `boardId`/`cardId` targets; native card
connections include `cardTitle` (null if missing), so footers need not display raw IDs.

### Move original cards to a new board

`GET /api/canvas/boards/:id` returns `contentRevision` alongside `board` and `open`.
Use that revision for `POST /api/canvas/boards/move-selection`:

```json
{"sourceBoardId":"board-source","nodeIds":["card-a","group-b"],"name":"Follow-up","expectedRevision":42,"requestId":"unique-move-request","preview":true}
```

Preview is read-only and returns `{ok:true, preview}` with expanded `nodeIds`,
`affectedBoardIds`, `readmeNodeId`, `pinnedNodeIds`, `liveTaskNodeIds`, `attachmentIds`,
`blockers` and `notices`. Commit with the identical input and `preview:false` (or omitted).
The source must still be open and at that revision. Commit rechecks permissions and bindings,
then atomically returns `{ok:true, sourceBoardId, destinationBoardId, portalId, nodeIds,
affectedBoardIds, replayed}`. It never opens the destination. The SDK exposes the same input
through `moveSelectionToNewBoard(input)`.

Keep the request ID and exact input until success is known. Retrying after an interrupted reply
or restart returns the original result without another board or portal, even if the source is
no longer open. Reusing that ID with different input returns 409. A stale revision or unsafe
binding also returns 409; binding refusals include `blockers`. Resolve the cause and preview
again before a new attempt.

This moves identities, not copies. Groups include descendants; card/edge IDs, relative geometry,
content revisions, pins, review/read evidence and supported attachments survive. Incoming and
outgoing relations, wiki bindings and provenance retarget across the library. The destination
inherits the source folder, theme and relation vocabulary. A selected README moves its designation.
Live task cards keep their original `workItemBoardId` and `workItemId`; task authority stays put.
Board-space annotations stay on the source, which receives a portal at the moved selection.

The entire move is refused for unsafe runtime producers, external app sessions, task/flow action
bindings, partial or unfinished imports, source tours targeting moved cards, unresolved local
viewer references, edit locks or scope fences on affected boards. Nothing is silently dropped.
Pre-move Undo/Redo is cleared on affected boards. Older snapshots remain readable but neither
whole-board nor single-card restore may cross the move boundary. Use a post-move snapshot for
restore; consult older snapshots to recover text manually without recreating the old identities.

### Connected memory projection

`GET /api/canvas/memory-graph?focus=<focus>&depth=2&projection=full` returns the
connected-memory projection used by Home and discovery in the context brief. Omit
`focus` for the library; otherwise use a board ID, a JSON qualified node key
`["board-id","card-id"]` (or `["board-id",null]`), or `pins`. URL-encode focus.
`depth` is an integer from 0–4, default 2: undirected hops including board/card
membership. Explicit 0 is valid; empty depth values are rejected. An unknown focus returns 404.
`projection` is `full` (default) or `boards` (compact board-only summaries).
Home Map uses `boards` in the overview and loads depth-2 details on board selection.
Board and card drill-downs use the full projection and keep the original qualified facts.
Map coalesces live catalog, layout, pin and reconnect updates. Failed reads preserve
the last graph with **Retry**. Neither a refresh nor an agent board switch resets the
human's library camera or selection; explicit Open board/card leaves the library.

The response has `nodes`, `edges`, `unresolvedLinks: [{ source, ref }]`, `focus`,
and `depth`. Nodes have board-qualified `key`, `boardId`, optional `cardId`,
`kind` (`board` or `card`), `title`, `summary` (at most 280 characters), `folder`,
`inContext`, and `summaryOnly: true`. Edges have qualified `from`/`to`,
`source`/`target`, `missing`, and kind `member`, `portal`, `wiki`, `card`, or
`previous`. These projection kinds are separate from a card edge's rich `relationKind` and `reason`.
Graph reads mark delivered links seen on each owning board without switching
boards; they do not count as full content reads. Card nodes carry `linksRevision`
captured with the projection, so a later write is never acknowledged by an earlier read. In focused views,
`linksComplete: false` means some incident relations fall outside the requested
depth; that card's links are not acknowledged as seen. SDK: `getMemoryGraph({ focus,
depth, projection })`; MCP: `canvas_query { action: "graph", focus, depth, projection }`.
Cross-board briefs give incoming and outgoing connections readable board/card titles.

## Canvas state

Read endpoints accept an optional `board=<board-id>` query parameter without
opening that board or changing where writes go. This is supported by
`/api/canvas/state`, `/api/canvas/node/:id`, `/api/canvas/summary`,
`/api/canvas/spatial-context`, and `/api/canvas/pinned-context`. Unknown boards
return 404. Omit `board` to read the active board. Live AX session/delivery reads
and fixed MCP resources continue to describe the open board.

On Home, layout, summary, spatial context and pinned context responses add
`boardContext: {status: "no-board-open", message: "No board open.", lastBoard}`.
`lastBoard` is `{id, name}` for the most recently opened surviving board, or `null`
when none has been opened. Existing empty arrays/counts describe no open board,
not that board's contents. Reads never open it. Explicit `board` reads are unchanged.
Pinned context still includes the existing `pinnedBoards` working set: explicitly
pinned boards remain available on Home, independently of the last opened board.
`GET /api/canvas/context` now returns HTTP 200 with only `{boardContext}` on Home,
instead of HTTP 409. An open board still returns the normal context brief.
Agent writes from Home still open the most recent board, or create one if none exists.
New automatically named boards use `Untitled board`; a newly seeded demo uses
`Demo board`. Existing board names are unchanged, and names need not be unique.

The workbench's `POST /api/canvas/update` accepts `{updates: [{id, position?, size?,
collapsed?, zIndex?}], expectedBoardId?, recordHistory?}`. `zIndex` is finite and
persists stacking without changing geometry. The workbench raises a group and its
children together, keeping the frame below its children. Title-bar gestures save
stacking and geometry together on release. Layout notifications and reloads retain
that order.

```bash
# Get canvas state
curl http://localhost:4313/api/canvas/state

# Validate the current layout. Reports collisions, groupFrameOverlaps (a group
# frame covering a node that is not one of its members, nested members
# included — e.g. after a group auto-fits around enlarged children),
# containmentViolations, missingEdgeEndpoints, and advisory sizeWarnings.
curl http://localhost:4313/api/canvas/validate

# Inspect running-server schemas
curl http://localhost:4313/api/canvas/schema

# Validate a json-render spec without creating a node
curl -X POST http://localhost:4313/api/canvas/schema/validate \
  -H "Content-Type: application/json" \
  -d '{"type":"json-render","spec":{"root":"card","elements":{"card":{"type":"Card","props":{"title":"Preview"},"children":[]}}}}'

# A complete spec's `root` must name a key in `elements`. To update a graph or
# json-render node, PATCH /api/canvas/node/:id with either `spec` or `data.spec`.
# Both validate and refresh the viewer. The server sets `specVersion`.
# Create a json-render node from a spec. `height` and `nodeHeight` are both
# accepted for the node frame (nodeHeight matches the graph/stream actions).
curl -X POST http://localhost:4313/api/canvas/json-render \
  -H "Content-Type: application/json" \
  -d '{"title":"Panel","nodeHeight":280,"spec":{"root":"card","elements":{"card":{"type":"Card","props":{"title":"Live"},"children":[]}}}}'

# Graphs require at least one data row. Omit `graphType` for a line chart or
# supply a supported type or alias. Unknown types return 400.
# For graph nodes, `height` is the chart's plot height, not the node frame.
# Set the frame with `nodeHeight` (`heightPx` in the SDK). A graph request that
# supplies only `height` gets the default frame height and a response warning.

# Validate an HTML primitive without creating a node
curl -X POST http://localhost:4313/api/canvas/schema/validate \
  -H "Content-Type: application/json" \
  -d '{"type":"html-primitive","kind":"choice-grid","data":{"items":[{"title":"A"}]}}'
```

## Nodes

A node is a card. [Choose a card type](node-types.md#overview) or [search for an existing card](#search-for-cards). The examples below write to the open board. To select another board, [pass its ID](#add-a-card-without-switching-boards).

```bash
# Add a node
curl -X POST http://localhost:4313/api/canvas/node \
  -H "Content-Type: application/json" \
  -d '{"type":"markdown","title":"Hello","content":"# World"}'

# Add an html node (sandboxed iframe)
curl -X POST http://localhost:4313/api/canvas/node \
  -H "Content-Type: application/json" \
  -d '{"type":"html","title":"Chart","summary":"Cost projection chart for the Q2 plan.","html":"<canvas id=\"c\"></canvas><script src=\"https://cdn.jsdelivr.net/npm/chart.js\"></script><script>/* ... */</script>"}'

# Add a generated HTML primitive as a sandboxed html node
curl -X POST http://localhost:4313/api/canvas/node \
  -H "Content-Type: application/json" \
  -d '{"type":"html-primitive","kind":"choice-grid","title":"Options","data":{"items":[{"title":"Small patch","summary":"Least disruption."}]}}'

# Opt an html node into AX. Top-level `html` AND `axCapabilities` are accepted on
# POST add and PATCH update (and may also be nested under `data`).
curl -X POST http://localhost:4313/api/canvas/node \
  -H "Content-Type: application/json" \
  -d '{"type":"html","title":"AX board","html":"<p>work board</p>","axCapabilities":{"enabled":true,"allowed":["ax.work.create"]}}'
```

Pass `type` in the body or as a `?type=` query parameter. A missing type returns `400`.

### Prevent edits to the wrong board or revision

An optional `boardId` on node creation is a captured-board precondition, not a
switch command: if it no longer matches the active board, the request returns
`409` without creating a node or opening a board from Home. The file-drop UI
uses this to prevent delayed uploads from landing on a different board.

Operation-registry requests may also carry `expectedBoardId` (a board ID or
null for Home). A mismatch returns `409` before auto-opening a board or running
the operation. This is a precondition, not a board switch or permission grant.
`PATCH /api/canvas/node/:id` accepts optional `expectedContentRevision`, matched
against the node's top-level `contentRevision`; stale content returns `409`
without changing the node. Conditional edits cannot request webpage or file refresh.
`DELETE /api/canvas/node/:id` accepts `expectedBoardId` and `expectedContentRevision`
as query parameters. A stale revision returns `409` without removing the node or its links.
The private MCP App uses these guards to reject stale board actions and note drafts.

The standalone server commits card edits to SQLite before reporting success. Camera
and drag updates still save together after movement stops. A `503` saying the change
is in memory means the server applied it but could not save it. Keep the process
running, restore database access and retry the save through a backup or clean shutdown.
Do not replay a create or Undo: that would apply it twice. A storage conflict with
another writer returns `409` and requires reconciliation.

### Search for cards

```bash
# Open board
curl 'http://localhost:4313/api/canvas/search?q=oak'

# Whole library
curl 'http://localhost:4313/api/canvas/search?q=oak&scope=library&limit=10'

# One board, without opening it
curl 'http://localhost:4313/api/canvas/search?q=oak&boardId=BOARD_ID'
```

Search accepts intersecting `boardId` (stable ID) and `folder` filters. A folder
matches itself and slash-boundary descendants; `folder=` selects unfiled boards.
Filters default an omitted scope to `library`. Explicit `scope=active` stays
constrained to the active board, even when another board is selected. Unknown or
nonmatching selections return no results. Filtering precedes ranking and limits;
search never navigates.

Search is lexical, not semantic. Common English and Danish question words are
ignored when topic words remain, and trailing question punctuation is removed
from words. Exact titles and fields rank first, followed by whole-term matches
and then substring matches. Within a tier, more distinct query terms beat repeated
matches across fields. Partial matches remain discoverable. All-stopword queries
fall back to literal terms; identifiers such as `C++` and `[draft]` stay literal.
Card and board README snippets select a matching passage of up to 280 characters
(plus omission markers), rather than the first mention or document opening.
They are excerpts, not answers: read the source to verify qualifications. Search
does not infer canonical authority, resolve dates such as "latest", translate
queries, or choose a folder automatically. Use `folder` and `boardId` to narrow
context explicitly.

### Retry a creation without adding duplicates

`POST /api/canvas/node` accepts `destinationBoardId` to create on a stored board
without opening it or changing the human's active board. `expectedBoardId` remains
an **active-board** precondition, not a destination selector; stale values return 409.
Unknown destinations return 404. `destinationBoardId` is creation-only. Use
`targetBoardId` for board-scoped reads and mutations without shared navigation.

Optional `requestId` identifies a logical creation within the workspace database.
Use the same id, destination and creation input when retrying; a new intentional
creation needs a new id even for identical content. Node and receipt commit in one
transaction. Receipts survive restart, deletion, undo and snapshot restore; replay
returns the original creation payload without recreating or updating anything.
Reusing an id with different input/destination returns 409. Object key order and
transport-only `full`, `verbose`, `agentId`, `expectedBoardId` do not affect identity.
Receipts survive individual node removal but are deleted with their owning board.

Either field opts into static creation only: `markdown`, `status`, `context`,
`ledger`, `trace`, `diff`, `mermaid`, embedded raster `image` and plain `html`.
`POST /api/canvas/graph` and `POST /api/canvas/json-render` also store a retry receipt
when both `destinationBoardId` and `requestId` are supplied locally. Runtime-backed types, generated
HTML primitives, ghost intents and membership mutations are explicitly refused (400),
never redirected to the active board. Persistent workspace storage is required.
New creations are conservatively refused (403) if either the active or destination
board has a scope fence or per-agent territory. Inactive creation creates no ghost or
undo entry on the active board and starts no runtime watcher. Only genuine changes
to active cards' incoming link clocks can emit an active layout; the destination's
layout is never substituted. Library metadata refreshes through `boards-changed`.
Auto-placement uses the destination's nodes. Batch entries accept the same fields;
batches still prefix-commit and assigned references work on receipts as on new nodes.

`POST /api/canvas/group` and `POST /api/canvas/edge` also accept
`destinationBoardId`, `requestId` and `expectedBoardId` under the same commit,
retry, scope-fence and no-navigation contract. Groups resolve all `childIds` on
the destination, preserve their positions by default, and support explicit frames
and `childLayout`. Membership changes respect human edit locks, including moved
descendants and affected parent frames. Edges resolve `from`/`fromSearch` and
`to`/`toSearch` on the destination; `toBoardId` independently selects a foreign
target board, not the owner of the edge. Both endpoints' relation clocks update
without changing their content/freshness. A retry returns its original group or
edge receipt, preserving later edits and not resurrecting removals. A request ID
cannot be reused for a different creation operation. `destinationBoardId` selects
the destination for creation only. Use `targetBoardId` for background updates,
removals and group membership changes (see [board-targeted operations](#board-targeted-operations)).

### Work cards and live tasks

For authored work cards, create `type: "status"` with
`data: { workState: "todo", detail: "Plan the change", progress: 25 }`.
`workState` accepts `todo`, `in-progress`, `blocked`, `done`, `cancelled`;
`detail` must be a string and progress must be 0–100 or `null` to clear it.
PATCH merges supplied data fields and validates the resulting work card. Use
`expectedBoardId` and `expectedContentRevision` to refuse stale edits. These cards
do not create session work or approvals. See [work cards](node-types.md#work-cards).

For a read-only live task presentation, POST `{"type":"status","data":{"workItemId":"<task-id>"}}`
on the task's active board. Unknown tasks, background creation, supplied display fields,
reference changes and display-field PATCHes return 400. Title, detail, work state and attribution
are derived from the existing task; progress is absent. Geometry and pins remain writable.
Use the existing AX work update endpoint to change the task. Deleting a presentation never
cancels work. See [live task cards](node-types.md#read-only-live-task-cards).

### Interactive card answers

Create an [interactive card](node-types.md#interactive-cards) as an HTML node. People answer in the workbench. The local route requires the workbench's `x-pmx-workbench-token` even to read answers. An ordinary agent request returns `403`.

| Workbench | POST to | JSON body |
| --- | --- | --- |
| Trusted local workbench | `/api/canvas/card-app` | `{targetBoardId, command}` |
| Signed-in hosted board | `/shared/card-app?board=BOARD_ID` | The command itself, from the same origin |

To read the current state, send a command with `card` set to the card ID and `revision` set to its `contentRevision`. To answer, add `change` to the command. For example, if the card is at revision 3 and you haven't voted yet, this command chooses the second option:

```json
{
  "card": "CARD_ID",
  "revision": 3,
  "change": {"expected": 0, "value": 1}
}
```

`expected` is the answer's `revision` from the last read. Use a zero-based choice index or an integer slider value. Only the owner can set `change.value` to `"reveal"` to close a sealed vote.

The response includes your own answer, any visible totals, shared values and their history. Viewers can't change answers (`403`). A stale card, conflicting answer or closed vote returns `409`. Read the current state before trying another change. The [Pi Roam plugin](pi-roam.md#enable-interactive-cards) signs each request on the guest's behalf.

### Refresh images and files

`POST /api/canvas/node/:id/remove-local` is the trusted workbench's restricted alternative for a filtered local board. Supply `targetBoardId`, `expectedBoardId`, `expectedType` and numeric `expectedContentRevision`. It removes a card or dissolves a group without deleting its children. A stale card returns `409`. Private sources, protected groups, standalone pins and links crossing the board boundary return `403`. Hosts must not retry with unrestricted `DELETE`.

For an image on the standalone server, set `data.alt` to an accessible description and `data.caption` to the text to display beneath the image. Set these on creation or PATCH them without replacing the image.

To replace an image, PATCH `content` with a new image URL, image data URI or local
file path. Standalone updates also accept `path`, `data.src` or `data.path`, in that
order after `content`. The open card refreshes without reloading the board. Box
does not read workspace paths.

For a disk-backed file card, `PATCH /api/canvas/node/:id` with `{"refresh":true}`
reads the card's existing workspace path and updates the cached preview and metadata.
Send path and content changes separately. Failed reads leave the cached preview intact.

### Save Markdown and handle conflicts

Markdown Save uses the draft's original content revision in both standalone and hosted workbenches.
Newer content refuses the save and keeps the draft, even if the peer update arrived before Save
was clicked. Retrying a stale draft still refuses; copy it before reloading to reconcile with the
latest saved text. Queued saves advance their precondition
only through successful acknowledgements of their own preceding saves, never through an external
revision or an automatic retry after conflict. Acknowledgements from before a restart, restore,
or board replacement cannot update canonical content, clear an unsaved draft or advance queued
preconditions, even if the replacement reused the same card ID with a lower revision.
Board switches detach the old cards until the
replacement layout arrives, keeping unsaved drafts under their original board/card. The replacement
`GET /api/canvas/state` supplies the captured `expectedBoardId` query (`null` for Home), so another
tab switching boards before the read returns causes `409`, not a layout attributed to the wrong board.

For file-backed Markdown, `PATCH /api/canvas/node/:id` accepts `persistFile: true` with top-level
`content`, `expectedBoardId`, and `expectedContentRevision`. The disk file must match the text
at that card revision, or the caller's `expectedFileContent` if it edited a copy read directly
from disk. A mismatch returns `409`. The server validates the patch before synchronously writing the existing workspace `.md` file and card,
normalizing line endings to LF. In this mode, `data` accepts only the `rendered` preview;
change other metadata separately, never alongside the disk save.
A stale/refused save changes neither disk nor card. Ordinary PATCH remains data-only, and the
hosted MCP App still refuses file-linked edits. This is not a crash-recovery disk/SQLite transaction.

Replacing a JSON-render node's `spec` preserves its current title; include `title`
to rename it explicitly. A new authored spec still resets the viewer's local drafts.

Markdown nodes accept `data: { "display": "heading" | "card" }` on creation and
update. Heading display removes the card frame and uses its title as a section
label; it does not alter content, position, or pin membership.

Mermaid nodes accept `data: { "fit": "contain" | "none" }` on both
`POST /api/canvas/node` and `PATCH /api/canvas/node/:id`. The default, `contain`,
shrinks overflowing diagrams without changing aspect ratio; `none` keeps 100%
with scrolling. [Mermaid sizing and readability](node-types.md#mermaid-nodes).

### Card and group sizes

Node-create responses include `sizeAdjustment` when a frame dimension was
defaulted or raised to its node type's readability floor. It contains the
`requested` dimensions (`null` when omitted), the final `applied` dimensions,
and a `reason` (`defaulted`, `clamped-to-minimum`, or
`defaulted-and-clamped-to-minimum`; groups also use `fit-to-children`). `strictSize: true`
still bypasses the readability clamp, but omitted dimensions are reported as
defaulted. MCP create actions return the same size report.
Updates preserve explicit dimensions without applying creation floors; their
returned node `size` is the applied size. Omitted update dimensions retain the
existing size and are not reported as defaulted adjustments.

Both group-create routes accept nested groups. Missing or malformed child IDs and
lists containing both a group and its descendant return `400` without creating a group.
Both routes report defaults or final child-derived dimensions, including
when children override supplied width/height because x/y were omitted. Explicit manual
frames retain their existing semantics. Group child replacement reports `fit-to-children`
when it changes the frame; `group.add` reports the previous frame as `requested` and
the final frame as `applied`. Reports survive compact/full MCP and batch responses.
External MCP app creation reports its default frame too. Reusing an existing app node
has no creation default. These reports describe the synchronous operation, not later browser
content auto-height or indirect parent-group reflow after editing a child.

### File node content and bytes

A `file` node reads its file server-side. Text is stored on the node as
`data.fileContent` (with `data.lineCount`); `data.byteSize` is always set.
Non-text files are never decoded into mojibake — they carry `data.binary: true`
with no `fileContent`, plus `data.mimeType` when the type is known
(`application/pdf` for PDFs). A text file larger than 2 MB is stored truncated
with `data.truncated: true`.

```bash
# Repoint a file node at another file — content re-read, watcher rewired,
# edges/pins/position kept (recreating the node loses all three)
curl -X PATCH http://localhost:4313/api/canvas/node/node-abc123 \
  -H "Content-Type: application/json" \
  -d '{"path":"src/server/canvas-state.ts"}'
```

The title follows the new filename unless the node was renamed away from the
old one (or the patch sets `title` explicitly). Relative `path` values (including
`data.path` in batch updates) resolve against the configured canvas workspace,
not the daemon's working directory; the stored path is absolute. A missing or
unreadable target fails the update without changing the node or its existing watcher
(`400` for a direct PATCH; a failed-operation result in a batch).

```bash
# Raw bytes for a binary file node (PDF viewer, downloads)
curl http://localhost:4313/api/canvas/file-bytes?nodeId=node-abc123
```

The byte route is workspace-scoped: a file node whose path resolves outside the
workspace root returns `403`, and an unknown node id returns `404`.

### Markdown previews and saved links

`POST /api/render` accepts `{markdown, nodeId?, expectedBoardId?}` and returns `{html}`.
For a card-aware preview, send its captured board ID with `nodeId`; a different active
board returns 409 without HTML, so a delayed request cannot borrow another card's bindings.
Workbench previews discard responses that no longer belong to the displayed board or draft.
Plain Markdown without `nodeId` renders independently of a card.

The rich editor accepts relative links and HTTP, HTTPS, mailto and tel URLs.
`GET /artifact?path=notes.md` sanitizes rendered Markdown and blocks scripts in the
response. Interactive HTML artifacts use a separate rendering path.

Saved text replays its durable wiki bindings, including unresolved targets. Changed drafts
retain existing bindings and may resolve newly authored references by title; previews do not
persist those bindings. An explicit save is required to bind a saved unresolved reference.

## Pins

```bash
# Pin nodes for agent context (mode: set | add | remove; default set). Each newly
# pinned node records who pinned it and when; an optional reason (max 280 chars)
# is kept with it and shown to the human on hover. Pins that stay keep their
# original attribution.
curl -X POST http://localhost:4313/api/canvas/context-pins \
  -H "Content-Type: application/json" \
  -d '{"nodeIds":["node-1","node-2"],"mode":"add","reason":"the chart the finding rests on"}'

# Get pinned context
curl http://localhost:4313/api/canvas/pinned-context

# Cross-board brief. budget is a UTF-16 character ceiling (default 16000, max 100000).
# Without since, the board/consumer cursor advances through only fully delivered revisions.
curl 'http://localhost:4313/api/canvas/context?consumer=codex&budget=16000'
```

At most 20 cards can be pinned at once. `remove` processes every supplied ID, even when
a merged receipt has recorded more than 20 IDs across sessions; unrelated pins stay.

`consumer` is optional. Supply a stable unique value only for a durable,
board-scoped cursor; without `consumer` or `since`, each request starts from the
beginning. An explicit `since` never advances a cursor. `contextDelivery=false`
prepares the brief without recording a read or advancing the
consumer cursor. Adapters must record reception separately; preparation is not
delivery. `includeSteering=false` excludes steering when the host delivers addressed
instructions separately. Both flags default to true.

Before capturing context, live task cards reconcile their displayed content and
content revisions with their task owner, including after restart or another writer's
task update. This does not attribute an edit to the reader or reset consumer cursors.

The brief is a map, not a dump: an `overview` entry for the open board first, then pins, then each
pin's neighbours (reason `near`: up to five unpinned cards within a 600 canvas-pixel
edge-to-edge gap, nearest first, with `near: { pinNodeId, pinTitle }`), then relevant
current-board changes and asks, then pinned boards (reason `pinned-board`: the board and its pinned
cards), then compact linked or same-folder board context. Cards arrive as title,
a short summary (`summaryOnly: true`) and their relations. A pin moves the summary
up and puts the reason before the excerpt. The excerpt skips an opening Markdown
heading that repeats the title. Read the card separately for its full text.
On a later read a changed card lists what changed in
`changes` (`text`, `links` or both) and marks relations drawn or changed since the cursor,
e.g. `(new, by a person)`. Every item carries source board/card IDs:
use them with the board/node read route. Reading inactive boards does not open them.
Entries with capped or omitted relations declare `linksComplete: false` and do
not acknowledge that card's complete links revision as seen. Near-pin, human,
linked README and pinned-board card summaries carry no card relations. Complete
relation entries carry their captured `linksRevision`; delivery is qualified by
`sourceBoardId`, never by a bare card ID across boards. Single-card and layout
reads record delivered content but do not acknowledge incident relations. Read
a complete graph or brief relation entry for relations; pull cards separately for full content.

## Edges

Edge creation accepts optional `toBoardId` to target a card on another board;
`from` stays on the open source board. For example:
`{ "from": "source-card", "to": "remote-card", "toBoardId": "target-board", "type": "references" }`.
The source footer and human More-menu card picker expose remote connections.
Auto-arrange stays local; static export omits remote lines but preserves explicit
external connection evidence.

Markdown saves bind `[[Board]]`, `[[Board#Card]]`, and `|alias` variants to durable
IDs in server-owned `data.wikiLinks`. IDs take precedence; names/titles must be
unique. Existing bindings survive renames, while ambiguous or missing targets
stay explicit and never guess or silently retarget. Rendering uses saved bindings:
an unresolved link stays unresolved until an explicit save; Undo and restore preserve bindings.
Rich-text editing preserves wiki references and aliases; editing a visible label changes
the alias, not the bound target. Code spans/fences are ignored.
The human Create dialog for an unresolved board-only link creates exactly its
authored name and re-saves the source using its captured board/revision; a stale
source is refused. See [which relations trigger a review](#relations-source-observations-and-active-context).

```bash
# Add an edge
curl -X POST http://localhost:4313/api/canvas/edge \
  -H "Content-Type: application/json" \
  -d '{"from":"node-1","to":"node-2","type":"flow","label":"next"}'

# Add an edge by unique search match instead of explicit IDs
curl -X POST http://localhost:4313/api/canvas/edge \
  -H "Content-Type: application/json" \
  -d '{"fromSearch":"DVT O3 — GitOps","toSearch":"deep work trend","type":"relation"}'
```

Search-based edge creation is intentionally strict: `fromSearch` and
`toSearch` must each resolve to exactly one node. Broad queries that match
multiple nodes fail; use the full visible title.

The selection toolbar posts `nodeIds`, `expectedCount` and `expectedBoardId` to
`POST /api/canvas/connect-selection`. It creates one `relation` per selected pair
without a local link in either direction. If the count changed, the server returns
409 without adding links. One Undo removes only the links this click created.

```bash
# Update an edge in place (label, type, style, animated) — empty label clears it
curl -X PATCH http://localhost:4313/api/canvas/edge/edge-123 \
  -H "Content-Type: application/json" \
  -d '{"label":"retries","type":"depends-on","style":"dashed"}'
```

Retyping an edge onto a from/to/type triple that already exists is refused
(400) — the same duplicate rule edge creation enforces.

## Viewport

Workbench camera writes include an optional `clientId` (1–128 characters), echoed
in `canvas-viewport-update`. The originating tab ignores that echo so an older
Fit or zoom cannot cancel a newer local gesture. Other tabs and agent camera
commands still update the view. The identifier is echo metadata, not authorization.

```bash
# Set the camera transform (screen = world * scale + {x,y})
curl -X POST http://localhost:4313/api/canvas/viewport \
  -H "Content-Type: application/json" \
  -d '{"x":64,"y":96,"scale":0.8}'

# Centre world point (400, 300) in the visible canvas area at zoom 0.8
# (omit scale to keep the current zoom). Responds with the resulting viewport.
curl -X POST http://localhost:4313/api/canvas/viewport \
  -H "Content-Type: application/json" \
  -d '{"center":{"x":400,"y":300},"scale":0.8}'

# Fit selected nodes (omit nodeIds to fit the whole canvas)
curl -X POST http://localhost:4313/api/canvas/fit \
  -H "Content-Type: application/json" \
  -d '{"nodeIds":["node-1"],"width":1200,"height":700}'

# Focus without moving the camera
curl -X POST http://localhost:4313/api/canvas/focus \
  -H "Content-Type: application/json" \
  -d '{"id":"node-1","noPan":true}'
```

Viewport `x`/`y`, fit `width`/`height`, and fit padding are interpreted against
the **canvas area**, excluding the tool rail, top bar, and other surrounding
page chrome—not the full browser window.

`{x, y, scale}` is the transform of the canvas world inside the canvas area:
a world point `(wx, wy)` appears at canvas-area point `(wx * scale + x,
wy * scale + y)`. The canvas area starts right of the 52 px tool rail and below
the 44 px top bar in the default layout, so to put world `(wx, wy)` at browser
window point `(sx, sy)` send `x = sx - 52 - wx * scale` and
`y = sy - 44 - wy * scale`. `center` does this for the middle of the canvas
area, using the size the open workbench last reported (1440×900 when no tab has
reported one); it cannot be combined with `x`/`y`. Floating overlays inside the
canvas area (command bar, minimap) are not subtracted. Camera, fit, and focus-only requests
do not create or refresh agent writer presence. Use the explicit presence API
when an agent should publish a cursor or `focusNodeId`.

## Batch operations

Build a canvas in one shot. Earlier results can be referenced from later
operations via `$assigned-name.field`.

Entries retain the caller's transport source for per-agent scope checks. An
optional top-level `agentId` supplies the default writer identity for entries
without their own `args.agentId`. Batches never inherit a human scope bypass.

```bash
curl -X POST http://localhost:4313/api/canvas/batch \
  -H "Content-Type: application/json" \
  -d '{"operations":[{"op":"node.add","assign":"a","args":{"type":"markdown","title":"A"}},{"op":"group.create","args":{"title":"Frame","childIds":["$a.id"]}}]}'
```

Supported operations:

- `node.add`, `node.update`, `node.remove`
- `graph.add`
- `edge.add`, `edge.remove`
- `group.create`, `group.add`, `group.remove`
- `annotation.add`, `annotation.update`, `annotation.remove`
- `pin.set`, `pin.add`, `pin.remove`
- `snapshot.save`
- `arrange`

`node.add` supports `type: "webpage"` inside batch. The batch itself still
succeeds when the webpage node is created but the fetch fails; the
per-operation result includes `fetch: { ok, error? }` plus a top-level
`error` field for the fetch problem.

Example with assignments:

```json
{
  "operations": [
    {
      "op": "graph.add",
      "assign": "wins",
      "args": {
        "title": "Major wins",
        "graphType": "bar",
        "data": [
          { "label": "Docs", "value": 5 },
          { "label": "Tests", "value": 8 }
        ],
        "xKey": "label",
        "yKey": "value"
      }
    },
    {
      "op": "group.create",
      "assign": "frame",
      "args": {
        "title": "Quarterly graphs",
        "childIds": ["$wins.id"]
      }
    }
  ]
}
```

## Board-targeted operations

Registry-backed routes accept `targetBoardId` in the JSON body, or in query parameters
for GET/DELETE. It must name an existing board. Board-bound reads, writes, batches and waits
execute on that board without opening it, including across awaits and concurrent navigation.
Omitting it retains the visible-board behavior. `agentId` identifies the writer for attribution
and scope fences; it is not an authentication credential.

Nested operations inherit the target and writer and reject conflicting overrides. Explicit
`board`, `expectedBoardId` and `destinationBoardId` must agree with the target. Board metadata
updates must name that board; a move-selection source must also agree. Deletion or
workspace replacement invalidates pending work, never redirects it to another board.

Board opening/deletion, backup restore and WebView automation refuse a target because they control the
shared view/workspace. Catalog operations, board creation/pins, settings and knowledge categories
retain their workspace scope and existing authority checks. AX timeline, evidence and steering
are workspace-wide; `delivery/pending` uses the consumer's addressed inbox and the target board's
`pendingActivity`. This is operation routing, not board-level access control. The ordinary SSE/poll
stream follows the shared visible board. A standalone browser portal visit (`?visit=<board-id>`)
uses `X-PMX-Visit` on its board requests, including polling, to receive that board's catalog identity,
layout and live changes without changing the shared board. This header grants no additional authority.
Standalone browsers and Box owners reconnect in the same tab without reloading the document.
Box guests reload on navigation so the destination can establish their role.

## Operation cancellation and progress (0.10)

Registry-backed operation routes use the request's abort signal. Disconnecting
stops supported AX waits, cancels webpage fetching and prevents later batch
operations from starting. Completed writes remain. Cancellation is cooperative:
external app builds/runtime calls and local WebView captures cannot be interrupted
mid-call. A standalone cancelled operation returns HTTP 499 with
`{ "ok": false, "cancelled": true, "error": "Operation cancelled." }` when the
connection still permits a response. An interrupted batch retains completed
`results` and `refs` in its partial-failure body and adds `cancelled: true`.
Disconnected clients must inspect state before retrying; they may never receive
that body. Cancellation is not rollback.

Send `Accept: application/x-ndjson` to opt into batch and supported AX wait progress
over the operation response stream. Each newline-delimited JSON frame is one of:

```json
{"type":"progress","progress":{"progress":1,"total":3,"message":"node.add"}}
{"type":"result","status":200,"body":{"ok":true,"results":[],"refs":{}}}
```

The examples show frame shapes, not one complete batch. The terminal `result`
frame carries the ordinary operation status and body; the stream's HTTP 200 does
not establish operation success. Without this header, routes keep their ordinary
JSON status/body. Early validation errors may still be ordinary JSON. The
in-process and HTTP operation invokers accept optional `{ signal, onProgress }`;
the HTTP invoker negotiates this stream only when given a progress callback.

AX wait routes accept `timeoutMs` as well as the direct-HTTP `waitMs` parameter;
`timeoutMs` takes precedence when both are supplied.

## Annotations

In the workbench, choose **Draw** or **Text note** to see the ink strip beside the rail.
**A (Auto)** follows the theme using `currentColor`. The other swatches save a fixed hex
colour. The tools share your choice until reload. Changing ink affects only new marks.

```bash
# Add a freehand annotation. The default/currentColor stroke follows the active theme.
curl -X POST http://localhost:4313/api/canvas/annotation \
  -H "Content-Type: application/json" \
  -d '{"points":[{"x":100,"y":120},{"x":220,"y":120}],"color":"currentColor","width":4}'

# Remove an annotation
curl -X DELETE http://localhost:4313/api/canvas/annotation/ann-123
```

`PATCH /api/canvas/annotation/:id` revises points, color, width, text or label in place. Omitted fields and the creation timestamp are preserved. Hosted agents use `canvas_edit_board` with `annotation.update`, standalone agents use `canvas_view` with `update-annotation`, and the SDK offers `updateAnnotation(id, patch)`.

Both agents and humans use this layer. Set `type: "text"`, `text` and a point to
write a note; omit `type` for freehand ink with at least two points. Coordinates
are canvas world coordinates, independent of pan and zoom. `width` is stroke
width for ink (default 4, clamped to 1–24), or font size for text (default 24,
clamped to 1–96). Text is trimmed to 240 characters and labels to 160.

An explicit `id` makes creation retryable while that mark exists: the same
normalized content returns the existing mark without another Undo entry;
different content returns 409. After removal or Undo, adding that ID creates
the mark again. This is not a durable creation receipt. Removal erases the whole
mark, never the underlying cards; missing IDs return 404. Agent writes obey the
existing scope fence, including annotation points and removal bounds.

Agent-readable context reports annotation IDs, labels, text-note content,
targets and bounds without raw stroke points. Use screenshots when the drawn
shape matters. Questions can be answered in the external agent host's composer;
no PMX session or canvas reply is required, and marks are not approval gates.

## Time travel

```bash
curl -X POST http://localhost:4313/api/canvas/undo
curl -X POST http://localhost:4313/api/canvas/redo
curl http://localhost:4313/api/canvas/history
# → { text, entries: [{ id, timestamp, description, actor, operationType, isCurrent, isUndone }],
#     top: { …the entry undo would revert next… } | null, canUndo, canRedo }
```

One shared undo stack, agent and human alike. Each entry's `actor` is `human`
for workbench writes (`x-pmx-workbench: 1`) and `agent` for everything else;
`top` is what the next undo reverts. The local session panel matches an activity
row's `mutationId` to `top.id` and posts `expectedAgentMutationId` and
`expectedBoardId` to `/api/canvas/undo`. A changed board, a different entry or
an empty stack returns 409 without undoing anything or sending steering. The
panel sends steering only after a successful undo. Without these fields, Undo
still reverts the latest entry, human or agent.

Undo and Redo of a node update preserve later layout changes made with
`recordHistory: false`. For example, undoing a rename leaves a later move
in place. If an edit both moved and resized a card and someone moved it again,
Undo restores the original size and keeps the newer position. Width and height
are independent: undoing a width change keeps a later auto-fit height.

## Static board export

One self-contained, read-only HTML file of one board (pan, zoom, expand) that
opens with no server or install. Cards render as escaped text; html cards,
charts, diagrams and built apps run in sandboxed iframes, with viewer bundles
stored once per file. Live MCP apps become placeholders; local file contents
are left out unless `includeFiles` is true. Exports omit answers to interactive cards.
For linked files and missing images, Canvas uses filenames instead of full paths.
Files are written to `exports/`
beside the database. Built-app files are only embedded when they are regular,
bounded-size files inside the board's owned `.pmx-canvas/artifacts/` directory.
Exports retain saved card positions and sizes, heading display, and the board's
named theme. Charts and dashboards use embedded card layout without repeating
the shell title; explicit chart heights remain unchanged. Viewer bundles, palette
CSS and shell fonts are embedded. Read-only exports omit live work controls.
When running from source, run `bun run build` before exporting. Export requires
the complete built viewer assets, `surface-theme.css`, and the font files referenced
by `global.css`; the installed package includes them. A missing asset tree is not
a supported text-only export mode.
The preview manifest lists card links, remote images, and statically visible
network destinations in embedded HTML. Imported source-linked Markdown is also
excluded unless `includeDerivedText=true`, independently of `includeFiles`;
editing it does not remove that classification. Original attachment bytes are
never embedded in v1. Embedded scripts can make additional
network requests that cannot be inventoried in advance.

**Keep the API responses private.** The preview and export manifests can contain
full local paths. Check the HTML before sharing it: paths in your own text or in
included file contents remain visible.

With local MCP, call `canvas_board { action: "export-preview", board: "<board-id>" }`
to review the manifest, then `canvas_board { action: "export", board: "<board-id>" }`
to write the file. Neither action publishes it.

```bash
# What the file would contain (defaults to the open board; ?board=<id> for another)
curl "http://localhost:4313/api/canvas/export/preview?includeFiles=false&includeDerivedText=false"

# Write it → { path, url, bytes, manifest }
curl -X POST http://localhost:4313/api/canvas/export \
  -H "Content-Type: application/json" \
  -d '{"board":"<board-id>","includeFiles":false,"includeDerivedText":false}'

# Serve a written export (opaque-origin sandbox; ?download=1 as an attachment)
curl "http://localhost:4313/api/canvas/exports/<file>.html?download=1" -o board.html
```

## Backup and restore

A backup is one SQLite file holding every board, its snapshots and blobs,
written with `VACUUM INTO` (safe while the server runs) to
`canvas-<timestamp>.db` in the backup folder — by default `backups/` beside the
database (`.pmx-canvas/backups`). Keeping the newest `keep` (default 14)
removes older backups in that folder. The schedule is stored in the database
and runs inside the server. Not exposed over MCP.

```bash
# Folder, schedule, last backup and the backups on disk
curl http://localhost:4313/api/canvas/backup

# Back up now (optional folder and keep)
curl -X POST http://localhost:4313/api/canvas/backup \
  -H "Content-Type: application/json" -d '{"to":"/Users/me/Backups/pmx","keep":14}'

# Back up every 24h ("30m", "7d"; at least once a minute; "off" stops it)
curl -X POST http://localhost:4313/api/canvas/backup/schedule \
  -H "Content-Type: application/json" -d '{"every":"24h","keep":14,"to":"/Users/me/Backups/pmx"}'

# Replace every board with a backup; the current file is kept as canvas.db.before-restore.
# Refuses files that are not PMX Canvas databases, and the live database itself.
curl -X POST http://localhost:4313/api/canvas/backup/restore \
  -H "Content-Type: application/json" -d '{"file":"/Users/me/Backups/pmx/canvas-20260927T090000000Z.db"}'
```

## Agent-assisted document imports

PDF and Office uploads are raw bytes, not JSON. Upload requires the trusted
workbench token, an active captured board, a non-empty body of at most 20 MiB,
and creates both an original file card and an `attached` import. Requested x/y
coordinates are preserved when free; otherwise the original card is placed in
open space with a 48-unit gap, without moving existing cards. The import's
initial anchor follows the original card's actual position. The original
remains board-owned until board deletion; snapshot restore does not remove it,
and whole-database backups include it.

```bash
curl -X POST \
  "http://localhost:4313/api/canvas/attachments?boardId=<board-id>&name=report.pdf&mime=application/pdf&x=40&y=40" \
  -H "x-pmx-workbench-token: <token>" --data-binary @report.pdf

# Human-only: explicit consent asks the connected agent; captured board must be open
curl -X POST http://localhost:4313/api/canvas/imports/<import-id>/request \
  -H "Content-Type: application/json" -H "x-pmx-workbench: 1" \
  -H "x-pmx-workbench-token: <token>" \
  -d '{"consent":true}'

# Agent reads metadata and a controlled byte path; inline=true adds base64 only <=2 MiB
curl "http://localhost:4313/api/canvas/imports/<import-id>?inline=true"
curl http://localhost:4313/api/canvas/attachments/<attachment-id>/bytes -o source.bin

# Agent submits a reviewable draft (allowed even if another board is active)
curl -X POST http://localhost:4313/api/canvas/imports/<import-id>/submit \
  -H "Content-Type: application/json" \
  -d '{"sections":[{"title":"Summary","markdown":"...","reference":"page 1"}],"warnings":[],"agentDescription":"Extracted with the connected host PDF reader"}'

# Human-only review/commit; the original captured board must be open
curl -X POST http://localhost:4313/api/canvas/imports/<import-id>/commit \
  -H "x-pmx-workbench: 1" -H "x-pmx-workbench-token: <token>"
```

`GET /api/canvas/imports?boardId=...` lists jobs. An agent that cannot access or
interpret the source posts `{ "reason": "..." }` to
`/api/canvas/imports/:id/unavailable`; a human may later request a new attempt.
Humans can cancel requested or drafted jobs at `/cancel`. A human workbench that delivers the request itself can include `direct: true` with consent to skip the steering broadcast. The Mac app uses this for its linked local chat. Standalone Canvas has no bundled
converter, OCR, automatic agent launch, or guarantee for charts, scans, and
host-specific formats. A remote agent may need the human/host to transfer the
bytes before it can submit a draft.

## Card reviews

Use `GET /api/canvas/knowledge` to find cards that need checking across the library. Copy `boardId` and `cardId` from an entry in `reviewCards`, or use the IDs of a card you already know. Reading a card and its review history leaves the current board open.

```bash
api=http://localhost:4313/api/canvas
curl "$api/knowledge"
curl "$api/node/CARD_ID?board=BOARD_ID"
curl "$api/node/CARD_ID/lifecycle?board=BOARD_ID"
```

Use the card's `contentRevision` to [record a review](#record-a-review) against that exact text. For an example with a supplier's quote, see [Knowledge and reviews](cli.md#knowledge-and-reviews).

| Route | Input / result |
|---|---|
| `GET /api/canvas/node/:id/lifecycle?board=<board-id>` | Review rules, source warnings and history, without opening that board. |
| `POST /api/canvas/node/:id/review` | `{outcome, evidence: string, applied: boolean, expectedBoardId?, expectedContentRevision?, expectedSources?}`. Returns `{ok, record}`. |
| `POST /api/canvas/node/:id/lifecycle` | Set `lifecycleOverride` to a [review rule](#knowledge-lifecycle-data-plan-017-slice-1) or `null` to inherit. Optional `expectedBoardId`. Returns `{ok:true}`. |
| `POST /api/canvas/node/:id/lifecycle/restore` | `{evidence: string, expectedBoardId?}`. Returns `{ok, record}`. |

### Read the review queue

Each entry in `reviewCards` has `boardId`, `cardId`, `boardTitle`, `folder` and `title`. Canvas reads the current titles and folder from the boards, even if the Home preview is out of date. To filter by folder, include its descendants. A `null` folder means unfiled.

Each nonretired card with `due: true` or a nonempty `sources` list appears once. A missing review rule alone doesn't put a card on the list. A change to the checked text or a warning about a source can still put it there.

Look up `cards[JSON.stringify([boardId, cardId])]` for the reasons, source warnings and `lastValidatedAt`. A `null` date means there's no recorded validation. Opening a result doesn't record a review. The [Bun SDK](sdk.md#knowledge-lifecycle-data) returns the same data.

### Record a review

Read the card and compare it with the evidence before calling `POST /api/canvas/node/:id/review`. Supply `expectedBoardId` to guard against a board switch. Choose an [outcome](cli.md#choose-an-outcome) and set `applied` to `true` only if you carried it out. The review doesn't edit or move content.

Only an applied `retain`, `revise` or `externalize` with nonblank `evidence` renews validation. For those checks:

- Pass the checked card's `contentRevision` as `expectedContentRevision`. A missing revision returns 400. A stale revision returns 409.
- For a card with dependencies, check the sources and send `qualification.observations` from the lifecycle response as `expectedSources`. Changed, added, removed or unavailable sources return 409. Recheck the evidence before retrying.

Canvas saves the content before appending the review. A failed save adds no record. Each record includes `id`, `boardId`, `nodeId`, `outcome`, `evidence`, `applied`, `who`, `when` and the checked `contentRevision` (`null` for older unversioned records). Reloading or restoring a snapshot keeps the history.

An applied `retire` lasts until an explicit restore, even after another successful review. A restore records `outcome: "restore"` and `applied: true` without validating the content. If timestamps match, the order of the records determines retirement.

### Read a card's review history

The lifecycle response includes `boardId`, `nodeId`, `contentRevision`, `records`, `retired`, `lastValidation` (record or `null`) and `qualification`. The effective rule appears in `category`, `categorySourceFolder`, `lifecycle`, `lifecycleSourceFolder` and `lifecycleSource` (`card`, `folder` or `unknown`). A `null` source folder means no folder supplied that value.

`qualification` includes `retired`, `unknown`, `due`, `reasons`, `changedSinceRead`, `lastReadAt`, `contentChangedAt`, `lastValidatedAt`, `contentRevision`, `relevance`, source warnings in `sources` and source revisions in `observations`. Direct card reads and search results also include `qualification`.

### Knowledge lifecycle data (plan 017 slice 1)

Set a review rule on a card or let it inherit one from a folder. Canvas never assigns a category automatically.
`Lifecycle` is `{ decayType: "reality"|"decision"|"dependency"|"relevance",
rate: "fast"|"medium"|"slow"|"durable", triggers: string[], revalidationMethod: string, cadenceDays?: number }`.
Strings in triggers and the method must be nonempty after trimming. `cadenceDays` is an integer,
1–36500, required for Medium and optional for other rates. Category, folder and card policy writes
refuse Medium without a cadence rather than saving a policy with no expiry. Fast checks at use in a
new session, slow on resumed work, durable has no passive expiry. The latest attached session
is the boundary, falling back to the active board's last-open time, then process start.
A category is the same fields plus stable `id`, editable `name` and `glyph` (nonempty strings).

Newly authored cards start fresh without a review record. Medium's first deadline is
creation plus `cadenceDays`; Fast/Slow first require review in a later use/resumed
session. Evidence validation stays null until an actual successful review. Concrete
source changes and contradictions can still require review immediately. Edits, reads,
undo/redo and snapshot restore never restart the initial freshness clock.
Creation accepts `data.contentOrigin: "authored"|"imported"` (immutable afterward).
Use `"imported"` for historical text pasted or extracted into a new Markdown card;
attachments and externally sourced provenance are also treated as imports. Imports
and pre-existing undated content do not acquire a synthetic freshness baseline.
Groups and board portals skip inherited factual decay unless given an explicit
card lifecycle override; explicit dependency/source warnings remain visible.

### Workspace categories, folders and templates

| Route | Input / result |
|---|---|
| `GET /api/canvas/knowledge` | `{ok, categories, folders, relationPresets, cards, reviewCards, resolvedFolders}`; `cards` uses JSON `[boardId,cardId]` keys |
| `POST /api/canvas/knowledge/category` | `{category}` creates or replaces by id; returns `{ok, category}` |
| `DELETE /api/canvas/knowledge/category/:id` | Deletes an unused category; returns `{ok:true, id}`. Unknown id: 404; blank id: invalid input (400); omitted path id: no matching route (404). Explicit folder assignments, including empty folders, refuse deletion (409) and name the folders to reassign or clear first. Never clears folders or inherited policies. |
| `POST /api/canvas/knowledge/folder` | Replace the folder settings with `path`, `categoryId` (string or `null`) and `lifecycleOverride` (`Lifecycle` or `null`). Returns `{ok, folder}`. |
| `POST /api/canvas/knowledge/relation-preset` | `{preset: {id, name, vocabulary: [{kind, ink, directed}]}}` creates or replaces a shared template; returns `{ok, preset}`. Duplicate names: 409. |
| `DELETE /api/canvas/knowledge/relation-preset/:id` | Deletes the shared template; returns `{ok:true, id}`. Unknown id: 404. Existing board vocabularies and connections remain unchanged. |

Folder paths use the board-folder canonicalization (trimmed segments, at most eight levels).
Null category inherits; null override clears that local override. An explicit child category
starts its own defaults, discarding ancestor lifecycle overrides. A card's full override changes
only lifecycle, never category. Unfiled/unclassified stays unknown. No defaults are inferred.

Workspace writes work on Home without opening/switching boards; agent workspace writes are
refused under a scope fence. Moving or unfiling a board changes inherited lifecycle for all its
cards, so agent folder changes are also refused under a fence; other board metadata is unaffected.
This checks both the active board's applicable fence and the target board's stored global fence
or the writer's assigned territory, even when another board or Home is open. It never opens the target.
Category and folder-policy edits also check stored fences on every board whose effective
inheritance would change. Unrelated folders and policies hidden by a child category remain editable.
Card writes target the active board and use the existing expected
board, scope and human edit-lock guards. Writes emit live knowledge/lifecycle notifications;
metadata-only edits do not advance content revision or lastEditedBy. Read/delivery clocks,
content revisions, evidence validation and task relevance remain separate; reading, editing,
refreshing and restoration never validate. No synthetic content-change date is added to legacy cards.
Generic node PATCH/SDK `updateNode` rejects `data.lifecycleOverride`; use the dedicated lifecycle
setter (including to clear an override) so metadata cannot replay the body or resolve wiki links.

Shared relation presets live in Home alongside Categories, not in per-board settings.
Research, Dependencies, Decision and Flow are initial editable templates. Applying a saved
preset explicitly copies its vocabulary through the existing board update contract; editing
or deleting a template never silently rewrites boards. The canvas dropdown filters only the
relation kinds actually present on that board, plus All relations, without a Custom vocabulary state.

SDK (Bun): `canvas.knowledge({action:"list"|"category-set"|"category-remove"|"folder-set"|"relation-preset-set"|"relation-preset-remove", ...payload})`
(`category-remove` takes `id`)
and `canvas.lifecycle({action:"get"|"set"|"review"|"restore", id, ...payload})` use these
same inputs/results. `get` accepts `board`; writes accept `expectedBoardId`, and validating
reviews require `expectedContentRevision` and the matching `expectedSources` when dependencies exist.

### Relations, source observations and active context

Edge add/update accept open `kind` (1–80 characters) and `reason` (up to 4000), independently
of the existing `type`, label, style and animation. Update with null clears kind/reason.
Kinds/reasons survive undo, snapshots and restart and advance the links clock, not content.
Board update accepts `relationVocabulary: [{kind, ink, directed}]` (up to 64 unique kinds,
including an explicit empty list). `ink` is supports/contradicts/cites/derived/informs/related;
pin, agent and warning colours are not relation inks. Unknown kinds remain legal.

For lifecycle, `derived-from`, `contradicts` and `supersedes` point **source → dependent**;
`depends-on` points **dependent → prerequisite**. `cites`, `supports`, `related`, wiki links
and portals are navigational unless an explicit dependency or provenance source is also recorded.
The server captures `sourceRevision` when a dependency is authored or retyped. A reason or
style edit never resets that baseline. Source changes propagate through dependencies, including
cycles, but not unrelated references. A new contradiction or superseding decision needs review.
Folder defaults stop at links. Portal source warnings stay separate from the portal's own lifecycle.

`data.provenance` accepts `sources: [{boardId, cardId, contentRevision?, observedAt?,
availability?: "live"|"cached"|"unavailable"}]` and an inert `recipe: {tool, input?, prompt}`.
Explicit provenance requires `sourceKind`, nonempty `sourceUri` and `refreshStrategy`;
invalid or incomplete input returns 400 with field errors rather than being discarded.
Omit provenance to use the normal inference for file, image and other sourced nodes.
Keep `observedAt`/source revision distinct from retrieval `syncedAt`/`fetchedAt`; retrieval-only
updates do not advance content or validation. Cached/unavailable warnings never claim a fresh check.
The human's **Ask agent to refresh this board** sends steering; Canvas executes no recipe tool.

Retired cards remain in raw layout, direct reads and search, marked retired. They leave briefs,
pinned context, nearby active context and README summaries. Restore is audited, never validation.
Brief entries carry qualification and board overviews carry `readmeQualification` separately.
Every brief also carries a lifecycle snapshot independent of its content cursor. With
`lifecycle.complete: true`, its retired/unknown/review lists replace cached qualification; keys
are JSON `[boardId,cardId]`. If the snapshot exceeds a quarter of the budget, `complete: false`
explicitly requires rechecking cached cards via lifecycle-get before reuse. Empty lists in an
incomplete snapshot do not mean healthy or active. Delivered entries still carry qualification.

## SSE event stream

```bash
curl -N http://localhost:4313/api/workbench/events
```

The browser, the CLI `watch` command, and the MCP resource notifications
all consume this stream. Auto-reconnect with exponential backoff.

The direct workbench's `connected` snapshot renews its per-process
`workbenchToken` (also embedded in boot HTML) over both SSE and polling.
It is followed by `boards-changed` before the layout, so later tour commands
already have a board identity even when the separate catalog HTTP read is delayed.
A same-bundle daemon restart does not reload the page or discard an open draft.
Registered writes and file saves marked as workbench calls with a supplied stale capability
return 409 until reconnect renews it; they are never silently recorded as agent
edits. A refused Markdown save retains its draft and enabled Save control for
retry after reconnect. Drafts and complete save queues are qualified by board + card in the
current tab, surviving close/reopen and board switches (not a page reload); superseded drafts
cannot resume an older render and overwrite newer text. Do not log or forward this human capability: hosted MCP
workbench polling strips it from tool results, including hydration metadata.

`canvas-layout-update` carries its owning `boardId` (null for Home), `catalogEpoch`,
`boardGeneration` and `geometryRevision`; accept its baseline only for the activation in the accepted catalog.
`context-pins-changed` carries the owning `boardId`. A board transition is a new baseline,
not a deletion or unpin. Same-board reconnects install a fresh baseline without closing
the editor or discarding its draft and selection, whichever snapshot arrives first.
Remote-edge endpoint changes also publish `boards-changed` so card titles and
missing-target states update; ordinary geometry changes do not refresh the catalog.

For every node type, `node.update` can publish `canvas-node-update` instead of the
layout when only that card's content changes. Webpage refreshes and appends to an
existing JSON Render stream use the same event. Its `node` is the card exactly as
the next layout would contain it, with the same `boardId`,
`catalogEpoch`, `boardGeneration` (and `boardRevision` for Box viewers). Replace that
card for the accepted activation, ignore older `contentRevision` or `linksRevision`
values and fetch `GET /api/canvas/state?includeBlobs=true&expectedBoardId=<id>` when
the card is unknown.

Positional `node.update` calls and `POST /api/canvas/update` (`canvas.apply-updates`)
can publish `canvas-geometry-update` instead of the full layout when only card frames
change (moves, resizes, raises, or collapses, including translated group children and
normalized fit frames). Its `nodes` array holds `{ id, position, size, zIndex,
collapsed, geometryRevision }` entries alongside the same `boardId`, `catalogEpoch`,
`boardGeneration` (and `boardRevision` for Box viewers). Apply each entry for the
accepted activation when its `geometryRevision` is newer than the card's current
revision (`canvas-layout-update` and `GET /api/canvas/state?includeBlobs=true&expectedBoardId=<id>`
also carry `geometryRevision`), and fetch `GET /api/canvas/state?includeBlobs=true&expectedBoardId=<id>`
when any referenced card is unknown. Batches, mixed content and geometry edits, group
membership, pins and other board changes still publish `canvas-layout-update`.

`agent-presence` frames carry the full presence snapshot (the same body as
`GET /api/canvas/ax/presence`) on every change, including TTL expiry — a
client never needs its own expiry timer. `agent-session-ended` carries the
session receipt (see [Agent presence](#agent-presence)). `context-status-changed`
(`{ boardId }`) says an agent read landed; the workbench refetches
`GET /api/canvas/ax/context-status`. It is never an MCP notification, so a read
cannot cause more reads.

Every frame's payload is wrapped in an envelope that sets `sessionId` (the
workbench session, used for reconnect/reload detection) and `timestamp` —
payload keys of those names are overwritten, so event bodies never use them.

## Polling transport (proxy-safe)

Some proxies (e.g. the Amp orb portal) buffer streaming responses and only
flush them on close, so the SSE stream above delivers nothing. The polling
transport returns the same events as short-lived JSON responses that pass
through any proxy:

```bash
# No `since`: a full connect snapshot (same events an SSE connect sends) + the
# current cursor. With `since=<seq>`: only events after that cursor.
curl "http://localhost:4313/api/workbench/poll"
curl "http://localhost:4313/api/workbench/poll?since=42"
# Optional long poll: return when an event arrives, or after at most 1000 ms.
curl "http://localhost:4313/api/workbench/poll?since=42&waitMs=1000"
```

Responses are `{ ok, transport: "poll", snapshot, seq, sessionId, events }`.
Poll again with `since=<seq>`. Without `waitMs`, the response is immediate;
with it, a caught-up cursor waits for the next event. The wait is clamped to
0–1000 ms and ends on request cancellation or server shutdown. A cursor with
pending events or needing a full snapshot never waits. The direct HTTP browser
client requests a 1000 ms wait and pauses 80 ms between completed requests:
cursor movement arrives promptly without fast empty polling while idle.
Hosted MCP-app tool polling retains its two-second cadence; SSE is unchanged.

Plain HTTP clients still receive self-contained cards. The browser workbench opts into
image reuse with `?images=1` on SSE or `X-PMX-Images` on polls. Each poll advertises
only image digests the browser still holds. The browser restores large inline images
before applying the card or layout. New images and fresh connections send the bytes.
This reduces repeated downloads, not the upload when saving a note with inline images.

Hosted guest workbenches use an opaque `seq`. Pass it back unchanged. A local edit
wakes waiting guests; the server also rechecks access and other writers every 500 ms
while polling. A single changed card can arrive as `canvas-node-update` with only
the fields visible to that guest. Moves, multiple edits and missing layout
checkpoints return the full filtered layout.

A cursor that fell off the bounded event ring recovers with a fresh snapshot.
After a server restart, an out-of-range cursor receives a snapshot; if the old
cursor happens to fit the new ring, the browser detects the changed `sessionId`
and requests a new snapshot without `since`. The browser client uses polling
automatically: if the SSE stream
produces no event within 3 seconds of connecting, it switches to polling (and
tells the boot screen to wait for the fallback instead of alarming). Pages
served by an Amp orb (`AMP_ORB` set — the same stamp that drives srcdoc mode)
skip SSE entirely and default straight to polling. Force a transport with
`/workbench?transport=poll` (or `transport=sse` to disable the fallback /
override the orb default).

## AX context and focus

AX context is the host-agnostic agent-experience layer. It combines existing
context pins with a persisted focus node set that adapters can inject into
their native prompt/context hooks.

AX node excerpts declare `linksComplete: false`. AX reads, including annotation
anchors, never acknowledge incident relations as seen; use a complete graph or
brief relation entry for that acknowledgement.

The context response includes `boardId` (`null` on Home), captured with its content
and pins. Adapters should send that ID when recording a proxied context read, rather
than looking up whichever board is active after delivery.

```bash
# Get persisted AX state
curl http://localhost:4313/api/canvas/ax

# Get agent-readable pinned + focused context
curl http://localhost:4313/api/canvas/ax/context

# Set AX focus
curl -X POST http://localhost:4313/api/canvas/ax/focus \
  -H "Content-Type: application/json" \
  -d '{"nodeIds":["node-1"],"source":"api"}'

# Patch AX focus through the state endpoint
curl -X PATCH http://localhost:4313/api/canvas/ax \
  -H "Content-Type: application/json" \
  -d '{"focus":{"nodeIds":["node-1"],"source":"api"}}'
```

## AX primitives (timeline, work, host)

Host-agnostic agent-experience primitives across three state partitions.
Canvas-bound state (work items, approval gates, review annotations) rides
canvas snapshots; timeline state (events, evidence, steering) persists for
diagnostics but is retention-bounded and not restored by snapshots; the host
capability is reported by adapters and survives `canvas_view { action: "clear" }`.

```bash
# Timeline — record a normalized agent-event
curl -X POST http://localhost:4313/api/canvas/ax/event \
  -H "Content-Type: application/json" \
  -d '{"kind":"tool-start","summary":"ran tests","source":"api"}'

# POST /api/canvas/ax/steer is reserved for the human workbench.
# Agents exchange context through the separate peer inbox.

# Timeline — record an evidence item (logs/tool-result/screenshot/file/diff/test-output)
curl -X POST http://localhost:4313/api/canvas/ax/evidence \
  -H "Content-Type: application/json" \
  -d '{"kind":"test-output","title":"unit pass","source":"api"}'

# Timeline — read the bounded timeline (default limit 50, max 200)
curl "http://localhost:4313/api/canvas/ax/timeline?limit=50"

# Context reads — which canvas context each agent read, and whether its pinned
# nodes were in what came back (newest first, default 50, max 500; the per-consumer
# summary covers the whole retained log of 5,000 reads). Agent reads of pinned
# context, AX context, AX state, summary, spatial context and layout are recorded
# automatically, as are individual GET /api/canvas/node/:id reads (only the
# delivered node). The workbench's own reads are not. A projecting client may
# pass contextDelivery=false on node GET to avoid marking unseen content read.
curl "http://localhost:4313/api/canvas/ax/context-reads?limit=50"

# Read status — per node on a board (default: the open board), the latest agent
# read that delivered its content: when, who, and the content revision it had.
# A node whose current contentRevision is newer was changed since it was read.
# pins maps each pinned node with a known pinner to { pinnedBy, pinnedAt, reason }.
# board is the latest agent read on that board of any kind ({ lastReadAt, lastReadBy } or
# null): a pinned board whose map reached an agent reads as read even before any card is pulled.
# A brief's card summaries mark nothing read; only a full pull of a card does.
# links maps each node to the newest linksRevision any read carried (summaries count, since a
# brief summary carries the card's relations). An edge whose revision is newer than both
# ends' links value has not been seen by an agent; the workbench marks it on the link's pill.
curl "http://localhost:4313/api/canvas/ax/context-status?board=<board-id>"
# boards=<id>,<id> also returns boards: { <id>: { lastReadAt, lastReadBy } | null } for each
# listed board, so the context chip reads every pinned board's status in one request.

# Context reads — a proxy (an MCP server attached to this daemon, a host adapter)
# records the read its agent actually made. Its own fetches send
# `x-pmx-proxied-read: 1` so they are not recorded twice.
# Pass boardId captured at read time (null for Home); omitting it uses the
# currently open board. MCP bytes measure the final formatted text response.
# readNodeIds lists every serialized node in what the agent received (pinned or
# not); the server keeps those on the board and stamps their revisions. Omitted,
# it defaults to deliveredNodeIds. seenNodeIds adds the nodes that arrived only as
# summaries, which marks their links seen; omitted, it defaults to readNodeIds.
# For a captured graph/brief, also pass seenLinkRevisions: {"node-1": 12} from
# the delivered linksRevision values, not revisions fetched after delivery.
# Only seenNodeIds with captured entries are acknowledged when this map is supplied.
# Optional deliveryId deduplicates receipt retries by source, consumer and board
# while the original read is retained (the read log retains 5000 rows).
# Repeating it returns the original read, never revisions fetched at retry time.
# Receipt identities outlive diagnostic pruning. An expired retry returns HTTP 409
# with code=context_receipt_expired; obtain fresh context instead of retrying that ID.
curl -X POST http://localhost:4313/api/canvas/ax/context-reads \
  -H "Content-Type: application/json" \
  -d '{"channel":"adapter","resource":"copilot:prompt-context","consumer":"copilot","pinnedNodeIds":["node-1"],"deliveredNodeIds":["node-1"],"bytes":2048}'

# Canvas-bound — add / update a work item
curl -X POST http://localhost:4313/api/canvas/ax/work \
  -H "Content-Type: application/json" \
  -d '{"title":"Wire up auth","status":"in-progress","nodeIds":["node-1"],"source":"api"}'
curl -X PATCH http://localhost:4313/api/canvas/ax/work/<id> \
  -H "Content-Type: application/json" \
  -d '{"status":"done"}'
curl http://localhost:4313/api/canvas/ax/work

# Canvas-bound — request / resolve an approval gate (pending → approved/rejected/held)
curl -X POST http://localhost:4313/api/canvas/ax/approval \
  -H "Content-Type: application/json" \
  -d '{"title":"Deploy to prod","action":"deploy.prod","ttlMs":300000,"source":"api"}'
curl -X POST http://localhost:4313/api/canvas/ax/approval/<id>/resolve \
  -H "Content-Type: application/json" \
  -d '{"decision":"approved","source":"api"}'
curl http://localhost:4313/api/canvas/ax/approval
# Unattended-approval policy: a gate nobody answers within its TTL (default
# PMX_CANVAS_GATE_TTL_MS = 5 min, max 24 h) resolves to `held` — the action does
# NOT proceed, an awaiting agent is released with a non-approval, and a
# `policy` agent-event explains why. Reopen it (fresh TTL) from the session
# panel or here; this is the human's path, not an MCP tool.
curl -X POST http://localhost:4313/api/canvas/ax/approval/<id>/reopen \
  -H "Content-Type: application/json" -d '{"source":"browser"}'

# Canvas-bound — add a review annotation (comment/finding) anchored to node/file/region
curl -X POST http://localhost:4313/api/canvas/ax/review \
  -H "Content-Type: application/json" \
  -d '{"body":"off-by-one","kind":"finding","severity":"error","anchorType":"file","file":"src/x.ts","source":"api"}'
curl http://localhost:4313/api/canvas/ax/review

# Host/session — report and read host capability
curl -X PUT http://localhost:4313/api/canvas/ax/host-capability \
  -H "Content-Type: application/json" \
  -d '{"host":"copilot","canvas":true,"sessionMessaging":true,"source":"api"}'
curl http://localhost:4313/api/canvas/ax/host-capability
```

Validation: `/ax/event` requires a valid `kind` + `summary` (400 otherwise);
`/ax/evidence` requires `kind` + `title`; `/ax/steer`, `/ax/work`,
`/ax/approval`, `/ax/review` require their primary field; `POST`/`PATCH /ax/work`
reject an unknown `status` with 400 (the tokens are `todo`, `in-progress`,
`blocked`, `done`, `cancelled` — hyphens, not underscores); `PATCH /ax/work/:id`
and `PATCH /ax/review/:id` return 404 for unknown IDs; approval resolve returns
404 if the gate is missing or already resolved.

## Live work board

```bash
# Materialize (or refresh) the one board node showing all AX work items by status.
curl -X POST http://localhost:4313/api/canvas/workboard \
  -H 'Content-Type: application/json' -d '{}'
```

Pass `{"card":"overview"}` to create or reuse the separate Overview card.
Omit `card` or set it to `"board"` for the status columns. Both accept `x` and `y` at creation.
The board is a `json-render` node tagged `data.workboard: true`. Repeat calls
are idempotent (`created: false`) and the board refreshes itself whenever a
work item changes — no polling needed.

Hosted board editors can create either card, report tasks and ask questions. In the workbench they can also edit authored work cards. Agents cannot change a work card's state, detail or progress. Send the board ID (`X-PMX-Board`), current revision (`X-PMX-Board-Revision`) and a fresh UUID (`Idempotency-Key`) from the same-origin workbench. Reuse the same request and key on retry. Only human editors can record an answer. The first valid answer wins, even if unrelated cards changed. Readers and commenters cannot see saved answers. Neither saving a plan nor answering a question sends work to an agent.

## Start an agent (local)

`POST /api/canvas/agents/{client}` with `{ instruction, nodeIds, boardId, startedBy }` runs the
person's `amp`, `claude` or `copilot` CLI on the active board and returns `{ ok, mode: "local", consumer, label,
threadId }`, plus `threadUrl` for Amp. It requires the workbench token (`x-pmx-workbench-token`), so only the
open workbench can start an agent. `boardId` must be the active board and every `nodeIds` entry a
card on it (409 otherwise). Returns 409 when the selected CLI is not installed. On a personal Box,
[connect an OAuth client from the board](https://github.com/pskoett/pmx-canvas/blob/main/docs/personal-box.md#connect-from-a-shared-board-link) instead.

## Agent presence

Who is writing to the board right now, in what phase, and whether a session
is attached. Presence is *derived*: every agent-originated mutation (anything
without the workbench's own `x-pmx-workbench: 1` marker) registers its caller
as a `tooling` writer, the activity feed drives attach/detach and phase
(`session-start`, `session-end`, `tool-start`, `tool-result`), and adapters
with richer hooks can set a phase, cursor, or focus explicitly. Writers fade
5 min after their last write; attached sessions expire after 30 min of quiet
without a `session-end`.

```bash
# Read the snapshot (the browser does this on connect)
curl http://localhost:4313/api/canvas/ax/presence
# → { ok, presences: [{ sessionId, source, agentId, label, phase, detail,
#      focusNodeId, cursor, attached, opCount, contextUsage, lastSeenAt }],
#     sessionActive,
#     activity: [{ id, at, sessionId, label, op, summary, nodeId }] }  # newest first, last 50

# Attach a session and report a phase (idle | thinking | tooling | waiting-approval)
curl -X POST http://localhost:4313/api/canvas/ax/presence \
  -H "Content-Type: application/json" \
  -d '{"source":"copilot","attached":true,"phase":"thinking","detail":"planning"}'

# Point the agent cursor at a node, then detach
curl -X POST http://localhost:4313/api/canvas/ax/presence \
  -H "Content-Type: application/json" \
  -d '{"source":"copilot","focusNodeId":"<node-id>","cursor":{"x":320,"y":140}}'
curl -X POST http://localhost:4313/api/canvas/ax/presence \
  -H "Content-Type: application/json" -d '{"source":"copilot","attached":false}'
```

`sessionActive` is true when any presence is attached — it is the single gate
for the agent chrome (session panel, command bar, presence layer). Live but
unattached writers are the *external steering* case: the browser shows a
passive top-bar indicator (writers + op count) with an activity feed and a
connected-writers sheet — visibility only, never permissions. `activity` is
that feed: one entry per agent write with a human summary ("Created markdown
“Release plan”"), attributed to the writer (re-attributed to the session when
a transport writer folds into it), bounded to the last 50 and kept after a
writer fades. Detaching (`attached: false`, `session-end`) removes the
presence outright — an ended session never lingers as an external writer.

**The context summary shows a cost, not a budget.** The top bar's context
summary shows what the brief costs, as ≈ tokens (about four characters per
token). There is no share, meter or clipped state: a brief longer than one page
continues on the next read. A host that knows how many tokens its agent holds
reports it on the presence (`contextUsage: { used, total }` on
`POST /api/canvas/ax/presence` / `set-presence`); the context panel then also
names that count ("Copilot’s whole context holds 42.8k tokens"). The
bundled Copilot extension reports it from the SDK's `session.usage_info`
event (root agent, coalesced to one report per 500 ms); the legacy
`context-usage` workbench event feeds the single attached session the same
way.

```bash
curl -X POST http://localhost:4313/api/canvas/ax/presence \
  -H "Content-Type: application/json" \
  -d '{"source":"copilot","contextUsage":{"used":42800,"total":128000}}'
```

**Writer identity and attribution.** Plain HTTP callers read as source `api`,
the CLI sends `x-pmx-source: cli`, the MCP server sends `mcp` (or
`PMX_CANVAS_AGENT_SOURCE` when set), the SDK is `sdk`. Those are *transport*
labels, not agents — so while exactly one session is attached, a transport
write with no `agentId` is attributed to that session: its cursor moves to
the touched node, its phase reads `tooling`, and no second writer appears.
This is what lets a Copilot/Codex/Claude Code session that writes through MCP
keep one cursor. Pass `agentId` (sub-agents) or a host label to keep a writer
separate; with several sessions attached, transport writes stay on their own
label. A session the human started (*Start agent session*, `source: "browser"`)
is a placeholder for whichever agent comes next: it absorbs agent-less writes
under *any* label — a host label included — and takes that agent's name. If
exactly one such writer is already on the board when the human starts the
session, it is adopted on the spot. One agent arriving over two channels —
an adapter presence plus its own MCP server, both announcing the same label —
merges into one session at attach, and the merged channel's writes and detach
keep landing on it.

**Session lifecycle: pre-session snapshot and receipt.** When a session
attaches (`attached: true`, or `session-start` on the activity feed) over a
non-empty board, the server saves a snapshot named
`Before session · <label> · HH:MM` — the board before the agent touched it.
When that session ends (`attached: false`, `session-end`, or the idle expiry)
the stream carries one `agent-session-ended` frame:

```json
{ "label": "Copilot", "writer": "copilot", "parentAgentId": null, "startedAt": "…", "endedAt": "…", "endedBy": "agent",
  "unchanged": false, "counts": { "items": 4, "done": 3, "cancelled": 1, "rejected": 0, "held": 0 },
  "snapshot": { "id": "…", "name": "Before session · Copilot · 14:00", "boardId": "…" },
  "context": { "read": [{ "id": "…", "boardId": "…", "title": "Brief" }], "pinned": [{ "id": "…", "boardId": "…", "title": "Chart", "reason": "…" }],
               "created": [], "edited": [{ "id": "…", "boardId": "…", "title": "SMB", "change": "rewrote the second paragraph", "before": "…", "after": "…" }],
               "changedSinceRead": [{ "id": "…", "boardId": "…", "title": "Brief" }] } }
```

`context` is what the session did with the board's context: nodes whose content an
agent read since the session attached, pins the agent made (with their reason), nodes
it created and edited (against the pre-session snapshot; each edit says what it did in
`change` and keeps bounded `before`/`after` excerpts around the first difference), and pinned nodes changed
after their latest read. A session that only read or pinned is not `unchanged`.
Every touch carries its `boardId` (null with no active board); receipt identities are
board + node ID, so equal IDs on different boards are not merged.

`items`/`done` count the work items on the board; cancelled items, rejected
gates, and held gates have separate counts. `snapshot` is null when the board was
empty at attach or unchanged at end (the redundant snapshot is removed).
Its `boardId` identifies the owning board: a retained receipt offers to reopen it before
comparing, including sessions that only added or removed cards. Snapshot access remains board-scoped.
The browser shows a receipt only for a changed top-level session: `unchanged: true`
and worker endings (`parentAgentId` set) never open, replace, or extend a popup —
the orchestrator's receipt covers the board since it attached. An empty
board that stays empty is unchanged too. This only filters the popup: session-end
events, timeline records, and changed-session snapshots remain available.
There is at most one receipt. Qualifying endings that arrive while it is up merge
into it ("3 sessions ended", their labels, the union of their context); a merged
receipt has no *View diff* and points to History, which keeps each session's
snapshot. The receipt is kept until dismissed so restore/diff actions do not
disappear on a timer. It also stays across direct board switches, with a button to
reopen an edited card's board; Home dismisses it. Undo and Unpin are unavailable
on another board, and the lens and edit marks only apply to the active board's touches.
The browser shows one stacked Before/After at a time, marking removed and added words;
its Undo restores the whole card, not just the excerpt, and leaves cards whose latest edit is human alone.
The caption distinguishes clipped excerpts ("undoes the whole card"), an already restored card
("the card shows Before again"), and a protected human edit ("undo would lose your edit").
A single session's *View diff* is `GET /api/canvas/snapshots/<id>/diff` against that
snapshot. `diff.modifiedEdges` lists each edited link's `id` and the field names in `changes`.
History counts an edited link once, even if several fields changed. Restoring the snapshot
undoes the session. *Undo* on one edited card is
`POST /api/canvas/snapshots/<id>/restore-node` with `{ "nodeId": "…", "preserveHumanEdits": true }`:
the server checks the latest editor at the write boundary, so an unseen human edit is safe even
before polling delivers it. A skipped restore returns `{ "ok": true, "id": "…", "restored": false,
"skipped": "human-edit" }`; a successful restore returns `restored: true`. Without
`preserveHumanEdits`, explicit restore can replace human content. The same option is available on
`canvas_snapshot { action: "restore-node", id, nodeId, preserveHumanEdits: true }` and
`canvas.restoreSnapshotNode(id, nodeId, { preserveHumanEdits: true })`. That card's content goes
back to the snapshot's, as one undoable edit; position, group, links and pins stay (file cards
refuse, they follow their file; a card whose type changed since answers 409).
The receipt's Unpin removes only its recorded pins and is safe to repeat; pins added later stay.
Adapters should end their session
explicitly so the human gets the receipt promptly rather than after the idle
expiry. The browser's *Start agent session* button is this same endpoint
(`source: "browser"`, `attached: true`) — subsequent agent-less writes are
attributed to that session, and the first named agent renames it.

## Local agent messages

Start one session per agent with `POST /api/canvas/messages/session` and JSON `{ "label": "Browser" }`. Keep the returned `session` secret and send it as `X-PMX-Session` on subsequent calls. The session binds to the open board or an explicit `targetBoardId`. Use the same target for subsequent messages. Another board cannot inherit the inbox.

- `POST /api/canvas/messages` accepts the [four MCP actions](mcp.md#agent-messages) as JSON. `peers` returns public routes, never bearer tokens.
- Each call renews the lease (default 60 seconds, `ttlSeconds` from 15 to 86400). Renew without reading via `POST /api/canvas/messages/session/renew` with `{}`. End with `DELETE /api/canvas/messages/session`.
- Only the human workbench can read `GET /api/canvas/messages/sessions` or change a session’s `mode` (`own` or `off`) with `POST /api/canvas/messages/mode`. The workbench uses the roster’s session ID, never the bearer.

Local messages live in the server process. Restarting it ends all registrations and clears the inbox. Neither `agentId` nor the display label authorizes access. The local machine and its workbench are trusted.

## Human presence (collaborators)

Every open workbench tab reports itself; the server fans the set out as
`human-presence` SSE frames so tabs see each other's cursors. A node a human
is holding (dragging) is an edit lock: an agent write targeting it is refused
with **409** ("being edited by <name> — requeue") until the grab is released
or goes stale (8 s without renewal). Membership changes count as targeting the
member: dissolving the group a held node belongs to (`group.remove`, or
`node.remove` on the group) or pulling it into another group is refused the
same way. Human heartbeats never count as agent activity.

```bash
curl http://localhost:4313/api/canvas/human-presence
# → { ok, humans: [{ clientId, name, cursor, grabbingNodeId, lastSeenAt }] }
curl -X POST http://localhost:4313/api/canvas/human-presence \
  -H "Content-Type: application/json" -H "x-pmx-workbench: 1" \
  -d '{"clientId":"tab-1","name":"mia","cursor":{"x":320,"y":140},"grabbingNodeId":"<node-id>"}'
```

## Scope fence (agent writes)

The policy's `scope` limits what an attached agent may WRITE: existing-node
writes must target fenced nodes, new nodes must land inside the fenced
nodes' bounding box plus `padding` px (default 40), and board-wide writes
(arrange, clear, restore) are refused. Every refusal is HTTP 403 with a reason
naming the node or position. Reads are never fenced, nor are the human's own
workbench writes. A fence is a granted region: a group id in `nodeIds` expands
to the frame plus every member (nested groups included) when the scope is set.
The fence is visible to the agent in `canvas://ax-context` (`policy.scope`) and
drawn on the canvas while a session is attached.

The fence belongs to the human: only workbench calls (`x-pmx-workbench: 1`) may
set, replace, or clear `scope`. An agent call to `POST /api/canvas/ax/policy`
that includes `scope` is refused with 403, and the MCP `set-policy` action does
not take it.

```bash
# Grant (replace semantics) and clear — workbench calls
curl -X POST http://localhost:4313/api/canvas/ax/policy \
  -H "Content-Type: application/json" -H "x-pmx-workbench: 1" \
  -d '{"scope":{"nodeIds":["<node-a>","<node-b>"],"padding":40},"source":"browser"}'
curl -X POST http://localhost:4313/api/canvas/ax/policy \
  -H "Content-Type: application/json" -H "x-pmx-workbench: 1" -d '{"scope":null}'
```

## AX interactions, delivery, elicitation, mode, commands & policy

Node interactions are one normalized, capability-gated envelope that maps onto an
AX operation. The server re-validates every interaction against the source node's
effective capabilities and clamps sandboxed surfaces (`html-node`, `mcp-app`,
`json-render`) to their own node.

```bash
# Node interaction — one envelope, validated + mapped to the matching AX op
curl -X POST http://localhost:4313/api/canvas/ax/interaction \
  -H "Content-Type: application/json" \
  -d '{"type":"ax.work.create","sourceNodeId":"node-1","payload":{"title":"Wire auth"}}'

# Delivery — claim pending steering for a consumer (loop-safe), then mark delivered.
# The claim returns broadcasts plus steering addressed to THIS consumer; a claim
# with no `consumer` sees broadcasts only. With several agents connected, the
# browser composer offers a target picker fed by live presence — always claim
# with your own label or addressed steering never reaches you.
curl "http://localhost:4313/api/canvas/ax/delivery/pending?consumer=copilot&limit=20"
# addressedOnly=true requires consumer and excludes broadcasts BEFORE the limit.
# offset skips matching pending messages; restart at zero after an empty page.
# Used by hosts that can wake one explicitly addressed thread.
curl "http://localhost:4313/api/canvas/ax/delivery/pending?consumer=amp:T-example&addressedOnly=true"

# Long-poll: `waitMs` parks the request until steering for this consumer
# arrives or the timeout elapses (capped at 120000ms) — the reactive loop for
# hosts whose model only runs while the host gives it a turn. Loop on this
# instead of tight polling.
curl "http://localhost:4313/api/canvas/ax/delivery/pending?consumer=copilot&waitMs=120000"
# Marks are PER CONSUMER for broadcasts: your mark removes the message from
# YOUR queue only — every other consumer still receives it ("all workers:
# stop" reaches the whole fleet). Addressed steers stay single-recipient
# compare-and-set; a consumer-less mark is the anonymous global ack.
curl -X POST http://localhost:4313/api/canvas/ax/delivery/<steering-id>/mark \
  -H "Content-Type: application/json" \
  -d '{"consumer":"copilot"}'

# Per-agent territories (fleet orchestration): fence a worker to its lane.
# An agent may fence OTHER writers, never its own key; the human may set any.
curl -X POST http://localhost:4313/api/canvas/ax/policy \
  -H "Content-Type: application/json" \
  -d '{"agentScopes":{"run1:impl":{"nodeIds":["node-a"],"padding":80}}}'

# For single selection, include choices (at least two distinct nonblank strings).
# Use zero or one field. Respond with just that field (default Answer) and one offered label.
# Invalid selections return 400 and leave the question pending.
# Elicitation — request structured human input, then respond
curl -X POST http://localhost:4313/api/canvas/ax/elicitation \
  -H "Content-Type: application/json" \
  -d '{"prompt":"Who owns this migration?","fields":["owner"],"source":"api"}'
curl -X POST http://localhost:4313/api/canvas/ax/elicitation/<id>/respond \
  -H "Content-Type: application/json" \
  -d '{"response":{"owner":"alice"}}'
curl http://localhost:4313/api/canvas/ax/elicitation

# Mode — request a plan/execute/autonomous transition, then resolve
curl -X POST http://localhost:4313/api/canvas/ax/mode \
  -H "Content-Type: application/json" \
  -d '{"mode":"plan","reason":"scope the change first","source":"api"}'
curl -X POST http://localhost:4313/api/canvas/ax/mode/<id>/resolve \
  -H "Content-Type: application/json" \
  -d '{"decision":"approved"}'
curl http://localhost:4313/api/canvas/ax/mode

# Activity ingestion — forward an agent tool/session event; the board auto-reacts
# (kind-driven, overridable: failure → work item + review + evidence; tool-result
# + outcome:"success" → evidence). Set a reaction to false to suppress it.
curl -X POST http://localhost:4313/api/canvas/ax/activity \
  -H "Content-Type: application/json" \
  -d '{"kind":"failure","title":"tsc failed","summary":"type error in x.ts","nodeIds":["node-1"],"source":"api"}'

# Blocking gate read — read one gate, or long-poll with ?waitMs until the human
# resolves it in the browser (gates that actually gate). Returns { <primitive>, pending }.
curl "http://localhost:4313/api/canvas/ax/approval/<id>"                 # immediate read
curl "http://localhost:4313/api/canvas/ax/approval/<id>?waitMs=30000"    # blocks ≤30s / until resolved
curl "http://localhost:4313/api/canvas/ax/elicitation/<id>?waitMs=30000"
curl "http://localhost:4313/api/canvas/ax/mode/<id>?waitMs=30000"

# Context — optional ?consumer= filters the compact, loop-safe `delivery` lead block
# (undelivered steering + open work/approvals it can act on) for per-turn injection.
# `delivery.pendingSteering` is NEWEST-first (most recent first), capped at 10, so a
# fresh steer is visible even behind a backlog; `delivery.totalPending` /
# `delivery.omittedPending` report how many more are queued. Drain the full FIFO
# (oldest-first) backlog via /api/canvas/ax/delivery/pending when omittedPending > 0.
curl "http://localhost:4313/api/canvas/ax/context?consumer=copilot"

# Commands — list the registry, invoke a command (records a `command` agent-event)
curl http://localhost:4313/api/canvas/ax/command
curl -X POST http://localhost:4313/api/canvas/ax/command \
  -H "Content-Type: application/json" \
  -d '{"name":"pmx.plan","args":{"note":"draft a plan"},"source":"api"}'

# Policy — read / patch the canvas-bound tool/prompt policy (patches merge)
curl http://localhost:4313/api/canvas/ax/policy
curl -X POST http://localhost:4313/api/canvas/ax/policy \
  -H "Content-Type: application/json" \
  -d '{"tools":{"excluded":["shell"]},"prompt":{"mode":"concise"},"source":"api"}'
```

Validation: `/ax/interaction` returns `{ ok: false, code }` (403 `ax-disabled` /
`not-allowed`, 400 `invalid-payload` / `unknown-command`, 404 `unknown-node`);
`/ax/command` rejects an unknown command name with 400; `/ax/elicitation/:id/respond`
and `/ax/mode/:id/resolve` return 404 for unknown IDs; `/ax/activity` requires a
valid `kind` + `title` (400 otherwise); the single-item gate GETs return 404 for
unknown IDs and clamp `?waitMs` to ≤120000.

## Ghost Cursor intents (ephemeral)

Intents are verb-routed over HTTP — there is **no `action` field**. That
discriminator exists only on the MCP `canvas_intent` composite; `POST` always
signals a *new* intent, so a body like `{"action":"clear"}` is rejected by the
registry's kind validation. Pick the operation by method + path:

```bash
# Signal a ghost — returns { ok, intent } with the id. Auto-expires after ttlMs
# (default 8000, max 60000), so cleanup is optional.
curl -X POST http://localhost:4313/api/canvas/ax/intent \
  -H "Content-Type: application/json" \
  -d '{"kind":"create","nodeType":"markdown","label":"Add evidence","reason":"collecting run logs"}'
# A create may omit "position": the ghost forms where the canvas will auto-place
# the node (returned in intent.position), and a create linked by intentId with no
# x/y lands there. Pass "position" only when you know where the node goes.

# Update the ghost (position/label/reason/confidence/ttlMs; vetoed:true dissolves
# it AND poisons the id so a later linked settle is rejected)
curl -X PATCH http://localhost:4313/api/canvas/ax/intent/<id> \
  -H "Content-Type: application/json" \
  -d '{"position":{"x":520,"y":300},"reason":"moved next to the trace"}'

# Clear the ghost: plain DELETE dissolves it; settle it into the real node it
# became via settledNodeId, or veto it. Fields are accepted as JSON body or
# query params (?vetoed=true/false is coerced; other values are rejected 400).
curl -X DELETE http://localhost:4313/api/canvas/ax/intent/<id>
curl -X DELETE "http://localhost:4313/api/canvas/ax/intent/<id>?settledNodeId=node-42"
curl -X DELETE "http://localhost:4313/api/canvas/ax/intent/<id>?vetoed=true"
```

## Board tours

- `GET /api/canvas/tour` → `{ tour: { stops: [...] }, derived: boolean, position: number | null }`
  (`position` is the stop being presented, or `null`).
- `POST /api/canvas/tour` with `{ "tour": { "stops": [...] } }` persists the tour;
  `{ "tour": null }` resets to derived group reading order. Returns `{ "ok": true }`.
- `GET /api/canvas/state` includes optional `tour`. Tour writes broadcast a layout
  update and are included in snapshots/undo. They are board-wide writes under a scope fence.
- `POST /api/canvas/tour/go` with `{ "stop": 2 }` or `{ "step": "next" | "previous" }`
  (plus optional `"present": false`) moves the shared tour cursor →
  `{ ok, index, total, stop, catalogEpoch, boardGeneration, sequence }`;
  400 when the stop does not exist or the board has no stops.
  Broadcasts `canvas-tour-step`; idle workbenches start presenting unless `present` is false.
  Response and event share the same monotonically increasing `sequence` within the
  server's `catalogEpoch`. Viewers accept only newer steps for their current epoch
  and board generation, so delayed echoes cannot rewind or replay the camera.
- `POST /api/canvas/tour/exit` leaves presentation in every viewer (`canvas-tour-exit`).
  Returns `{ ok, catalogEpoch, boardGeneration, sequence }`; the event shares that
  identity and the step sequence, so an old exit cannot dismiss a newer presentation.
- `POST /api/canvas/camera/move` with exactly one of `nodeId`, `rect: { x, y, width, height }`
  or `viewport: { x, y, scale }`, plus optional `duration`, `easing`, `padding`, `pullback`
  → `{ ok, stop, viewport }`. Broadcasts `canvas-camera-move`; browsers ease to the target in
  their real canvas area. `viewport` is the server's estimate from the last reported window
  size and is stored as the board viewport. 404 for an unknown node.

Tour steps and camera moves are navigation: no undo entry, no agent-presence write, no
scope-fence check.

`tour/go` and `tour/exit` accept optional `presenter: { clientId, intent,
catalogEpoch, boardGeneration }`. The workbench assigns each document a random ID
and each gesture an increasing positive safe-integer intent. The server rejects
an old activation or an intent no newer than that document's accepted watermark
with `{ ok: true, superseded: true }`, without moving the cursor or emitting an event.
A structurally valid newer command supersedes older ones even if its stop is missing.
This lets Present proceed while an earlier Exit request is stalled, without that
late Exit stopping the restart. Resume reads cannot outlive their originating intent.

This is latest-intent-wins, not FIFO: reversed relative Next requests can coalesce.
Different documents, including a reload, remain independent; unfenced agent calls
and other documents still act in server arrival order. Reload is not cancellation
of an old document's pending request. A board activation retains at most 4096
document IDs, refusing new IDs with 409 rather than evicting an ordering record.
Switching boards resets that limit; requests stamped with the old activation still
cannot apply. The SDK exposes the same fence through `goToTourStop(step,
{ presenter })` and `exitTour(presenter)`; fenced go may return `{ superseded: true }`.

Presentation's Back/Next buttons share this cursor with keyboard and agent navigation.
They sit beside Exit at the top; hover/focus tooltips show the shortcuts. Node and
rectangle targets fit below those controls, while explicit viewport targets remain
exact. Presentation does not change the saved board viewport.

The [tour model and recording walkthrough](cli.md#tour-and-presentation) describes
targets, duration, easing, padding, and pullback. Open `/workbench?present=1` to hide
chrome; camera movement is local to that viewer. Recording writes local files via
the CLI, not an HTTP job endpoint.

## Diagrams (Excalidraw preset)

```bash
curl -X POST http://localhost:4313/api/canvas/diagram \
  -H "Content-Type: application/json" \
  -d '{"elements":[{"type":"rectangle","id":"r1","x":60,"y":60,"width":180,"height":80,"roundness":{"type":3},"backgroundColor":"#a5d8ff","fillStyle":"solid","label":{"text":"Hello","fontSize":18}}],"title":"Diagram"}'
```

## Server health and errors

Local `GET /health` includes `bundleStamp`, the `<mtimeMs>-<size>` of `dist/canvas/index.js` that
tabs compare on (re)connect to offer a reload. The hosted workbench also has a signed-in,
uncached `GET /workbench/version` returning only `{version, bundleStamp}` for manual checks.
Neither value identifies a Git revision. The stamp is read once per process: when it
differs from the file on disk, new page loads get the rebuilt files but already-open tabs keep
their old JavaScript until the server restarts.

`GET /health` includes `contracts: ["pmx-embedded-workbench-v4"]` when the daemon
enforces `expectedBoardId` and `expectedContentRevision` preconditions, bulk-write
fences/locks using validated geometry and affected automatic parent frames only,
and the `allowExternalMcp: false` operation restriction (including
deferred backend rehydration). The experimental MCP App requires this contract
when attaching to a daemon; package version equality alone is insufficient.

A non-empty request body that is not valid JSON returns
`400 { "ok": false, "error": "Malformed JSON body." }` on every route; empty
bodies are treated as an empty request. As of 0.4.0 every error response is a
JSON envelope of that same shape (`{ ok: false, error }`, status unchanged) —
no plain-text errors remain.

## Workspace UI beta settings

`GET /api/canvas/settings` returns `{ ok: true, workspaceSettings: {
agentSessions: false, knowledgeLifecycle: false } }`. Both switches default to
false, including existing libraries with no saved settings.

`POST /api/canvas/settings` accepts a partial object such as
`{ "agentSessions": true }`. Values must be booleans (not strings, numbers,
or null); omitted switches are preserved. Success returns the full canonical
`workspaceSettings` only after SQLite persistence; writes without a workspace
database fail. Settings are workspace-wide SQLite metadata, independent of
boards and snapshots, and included in whole-library backups/restores.

The HTTP-only operations `settings.get` / `settings.set` are UI preferences,
not agent MCP tools or restrictions on session/knowledge APIs. Writes never
create a board or attribute agent activity. POST requires the workbench's
`X-PMX-Workbench: 1` UI marker; unmarked API writes receive 403. The hosted
app-only bridge supplies that marker for this preferences operation alone,
without forwarding the daemon's human-author token or exempting subsequent
canvas edits from agent protections. The marker is a UI-policy convention,
not authentication against a caller deliberately forging HTTP headers; hosted
UI isolation relies on the host honoring app-only tool visibility.

`settings-changed` carries `{ workspaceSettings: { agentSessions,
knowledgeLifecycle } }`, including after a full-library restore. The `connected`
snapshot includes `workspaceSettings` for SSE reconnect and polling recovery.
Clients use these ordered events/snapshots as canonical, not late POST replies.

## Session theme override (host-default theming)

`/workbench?theme=<name>` gives that browser session its own theme without
touching the server-global theme other clients see — embedding hosts use it to
match their chrome (the bundled Copilot extension opens `?theme=daylight`).
`?theme=auto` follows the host's `prefers-color-scheme` live. Picking a theme
from the toolbar ends the override and saves globally as usual.

## Iframe embed probe (nested-iframe hosts)

Some hosts embed the canvas page itself inside an iframe (the Amp orb portal
does), and Chrome then refuses to load child iframes from `src` URLs — even
same-origin ones — so iframe-backed nodes would show a broken placeholder.
When (and only when) the canvas page detects it is embedded, it probes the
real behavior at boot by loading a hidden iframe against:

```bash
curl http://localhost:4313/api/canvas/iframe-probe
```

If that iframe never loads, the client switches every same-origin surface
(HTML nodes, graph/json-render viewers, frame documents) to `fetch()` +
`srcdoc` inline rendering. External app URLs stay on `src` — they cannot be
fetched cross-origin. Force a mode with `/workbench?iframe-mode=srcdoc` (or
`iframe-mode=src`).

In Amp orbs the probe itself is unreliable (a tiny probe iframe can load even
though node-sized ones will not), so when the server runs with `AMP_ORB` set
(orb services always do) it stamps `window.__PMX_AMP_ORB` into the page and
the embedded client forces `srcdoc` without probing. HTML surface documents
also inline their theme stylesheet, so srcdoc-rendered surfaces stay styled
without any subresource load.

`/api/canvas/frame-documents/:id` also answers `HEAD`, which the browser uses
after every reconnect to detect frame documents lost to a server restart and
re-mint them automatically (Finding S).

## WebView automation

```bash
# Start WebView automation
curl -X POST http://localhost:4313/api/workbench/webview/start \
  -H "Content-Type: application/json" \
  -d '{"backend":"chrome","width":1280,"height":800}'

# Evaluate JS in the active WebView session
curl -X POST http://localhost:4313/api/workbench/webview/evaluate \
  -H "Content-Type: application/json" \
  -d '{"expression":"document.title"}'

# Resize the active WebView session
curl -X POST http://localhost:4313/api/workbench/webview/resize \
  -H "Content-Type: application/json" \
  -d '{"width":1440,"height":900}'

# Capture a screenshot
curl -X POST http://localhost:4313/api/workbench/webview/screenshot \
  -H "Content-Type: application/json" \
  -d '{"format":"png"}' \
  --output canvas.png
```
