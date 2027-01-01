# CLI reference

## Start a local board

Install [Bun](https://bun.sh) 1.4.4 or newer. Run `bun add -g pmx-canvas` once, then start Canvas in your project folder:

```bash
pmx-canvas
```

Keep that terminal open. In a second terminal, list your boards. If the server printed a port other than `4313`, [target that port](#choose-a-server) first.

```bash
pmx-canvas board list
```

Copy an existing board's `id` from the list. To start fresh, create a board and copy `board.id` from the result:

```bash
pmx-canvas board create "Cabin budget"
```

**Creating a board doesn’t open it.** Replace `BOARD_ID` with the ID you copied:

```bash
pmx-canvas board open BOARD_ID
```

This switches the board for everyone using the shared workbench. Check that `activeBoardId` matches. Add a card, bring it into view and find its `id` in the list:

```bash
pmx-canvas node add --type markdown --title "Oak flooring" \
  --content "Oak flooring costs £48 per square metre."
pmx-canvas fit
pmx-canvas node list --summary
```

From here you can [read the pins](#pins-and-context), [check a quote](#knowledge-and-reviews) or [export the board](#export). For a shared server with sign-in, use the [hosting guide](self-hosting.md).

## Nodes and edges

The CLI calls a card a **node** and a connection an **edge**. Use the IDs from `node list --summary` or `search` in place of `CARD_ID` and `OTHER_ID`.

```bash
pmx-canvas search "oak"
pmx-canvas search "oak" --library
pmx-canvas node get CARD_ID
pmx-canvas node update CARD_ID --title "Oak flooring quote"
pmx-canvas edge add --from CARD_ID --to OTHER_ID --type references
pmx-canvas edge list
```

Search defaults to the open board. `--library` searches all boards. `--board-id ID` and `--folder PATH` narrow that search together. Folders include descendants; `--folder ""` selects unfiled boards. An explicit `--scope active` keeps the search on the open board. Use `--limit N` to cap results.

`node add` returns the new card, including its ID, content, position and size. `node update` returns `{ ok, id, position, size, updatedFields }`. Add `--full` to get the whole card.

### More card types

See [card types](node-types.md#overview) for the fields each format accepts. These are separate examples:

```bash
pmx-canvas node add --type webpage --url https://example.com/docs
pmx-canvas node add --type graph --graph-type bar \
  --data-file ./metrics.json --x-key label --y-key value
pmx-canvas graph add --graph-type bar \
  --data '[{"x":"Oak","y":48}]' --x-key x --y-key y
pmx-canvas html primitive add --kind choice-grid \
  --data-file ./options.json --title "Options"
pmx-canvas html primitive schema --summary
pmx-canvas node add --help --type webpage --json
pmx-canvas external-app add --kind excalidraw --title "Diagram"
pmx-canvas node update CARD_ID --width 840 --height 620
```

To [collect votes on a card](node-types.md#interactive-cards), save the example as `poll.html` and copy it into the open board:

```bash
pmx-canvas node add --type html \
  --title "Cabin vote" --content ./poll.html
```

Canvas saves the answers separately from the HTML. To load a custom page from disk instead, create a
[Web App with the local SDK](sdk.md#opening-a-saved-app). The CLI can find these
cards with `pmx-canvas node list --type web-artifact --summary` but can't build them.

Mermaid `node add` and `node update` accept `--fit contain|none`, stored as
`data.fit`. Contain is the default and shrinks only overflowing diagrams;
none keeps 100% with scrolling. [Sizing and readability](node-types.md#mermaid-nodes).

### Graph height flags

`graph add` is short for `node add --type graph`. Use `--node-height` (also `--nodeHeight` or `--height`) for the card frame and `--chart-height` for the plot. In MCP and HTTP the fields are `nodeHeight` and `height`, respectively.

### Connect cards by title

```bash
pmx-canvas edge add --from-search "Floor area" \
  --to-search "Oak flooring" --type relation
```

Each search must match exactly one card. Use IDs if titles overlap.

`edge add` and `edge update` accept `--kind` and `--reason`; update also accepts `--clear-kind`
and `--clear-reason`. `board vocabulary <board-id> '<JSON-array>'` sets an editable vocabulary
of `{kind, ink, directed}`. These are semantic relations, independent of edge line type/style.
See [which connections trigger a review](http-api.md#relations-source-observations-and-active-context).

Background `group create` and `edge add` accept `--destination-board <id>`,
`--request-id <logical-id>` and `--expected-board <active-id>`. The destination
does not open in the workbench; `--to-board` on an edge independently selects its
foreign endpoint. Reuse request IDs only for identical retries. See the
[creation/retry contract](http-api.md#nodes).

## Pins and context

Pins tell an assistant which cards to use. **Pinning does not start work.** Read the current selection before changing it:

```bash
pmx-canvas pin --list
pmx-canvas context
```

`pin --list` shows pinned cards. `context` returns a brief that can include other [pinned boards](#boards). To set the selection on the open board, pass **every ID you want to keep**: `pmx-canvas pin CARD_ID OTHER_ID` replaces the set. `pmx-canvas pin --clear` removes all card pins. Send the task in your assistant’s chat.

## Focus and fit

```bash
pmx-canvas focus CARD_ID           # Centre one card
pmx-canvas focus CARD_ID --no-pan  # Select without moving the view
pmx-canvas fit                     # Show the whole board
pmx-canvas fit CARD_ID OTHER_ID    # Show just these cards
```

Canvas can place new cards outside the current view. `fit` uses the connected browser’s dimensions unless you pass `--width` and `--height`. It leaves the cards where they are.

### Discovery and validation

Run `validate` to find overlapping cards, group boundaries and sizing warnings. Check the running server’s schema or validate a spec before adding a complex card:

```bash
pmx-canvas validate
pmx-canvas node schema --type json-render --component Table --summary
pmx-canvas validate spec --type json-render \
  --spec-file ./dashboard.json --summary
pmx-canvas validate spec --type html-primitive --kind choice-grid \
  --data-json '{"items":[{"title":"A"}]}' --summary
```

## Batch and arrange

`arrange` moves cards into a `grid`, `column` or `flow`. To run several operations in order, use `batch`.

```bash
pmx-canvas arrange --layout grid
pmx-canvas batch --file ./canvas-ops.json
```

See [HTTP API → batch](http-api.md#batch-operations) for the operation
schema; the same JSON works for the CLI batch file.

### Work cards

Authored [work cards](node-types.md#work-cards) use structured `data` through batch:

```bash
pmx-canvas batch --json '[{"op":"node.add","args":{"type":"status","title":"Verify","data":{"workState":"todo","detail":"Run browser checks"}}}]'
pmx-canvas batch --json '[{"op":"node.update","args":{"id":"<card-id>","data":{"workState":"done","progress":null}}}]'
```

The ordinary `node add --data` flag is for graph series, not general node data.

Present an existing task read-only on its active board:

```bash
pmx-canvas batch --json '[{"op":"node.add","args":{"type":"status","data":{"workItemId":"<task-id>"}}}]'
```

Do not send title, detail, work state or progress; these follow the task. Removing the card
does not cancel work. Update the task through `ax work update`, not a card patch.

### Annotations

Use `batch` to add or erase a mark on the canvas:

```bash
pmx-canvas batch --json '[{"op":"annotation.add","args":{"id":"question-b","type":"text","points":[{"x":160,"y":320}],"text":"Use option B?"}}]'
pmx-canvas batch --json '[{"op":"annotation.remove","args":{"id":"question-b"}}]'
```

For freehand ink, omit `type` and supply at least two points in canvas world
coordinates. [Annotation defaults and retry rules](http-api.md#annotations) are
shared across transports. Layout/context reads include text notes as well as mark
IDs and bounds. The human can answer in the external agent host's composer;
neither Sessions nor PMX's composer is required.

## Boards

`board list` shows the most recently opened boards first. `activeBoardId: null` means the workbench is on Home. Use IDs to distinguish boards with the same name.

```bash
pmx-canvas board list
pmx-canvas board open BOARD_ID
pmx-canvas board open --home
pmx-canvas status --board BOARD_ID
pmx-canvas layout --summary --board BOARD_ID
```

Use `--board BOARD_ID` with `layout`, `layout --summary`, `status`, `spatial`, `pin --list` or `node get` to **read without switching**. An unknown ID fails. These reads don’t redirect later writes or presence.

By default, writes go to the open board. If someone switches boards, an in-flight asynchronous write stops. A batch keeps completed entries and stops before writing to another board. Check `activeBoardId` again before continuing.

On Home, `status`, `layout`, `layout --summary`, `spatial` and `pin --list` include [boardContext](http-api.md#canvas-state). `context` and `node list` (including `--ids`) return only `{boardContext}`. Reads don’t open the last board. An agent write from Home can reopen the most recent board or create `Untitled board` if none exists. A new `--demo` board is called `Demo board`.

### Organise the library

```bash
pmx-canvas board create "Q4 planning" --folder Planning
pmx-canvas board rename BOARD_ID "Q4 budget"
pmx-canvas board folder BOARD_ID "Planning/Quarterly"
pmx-canvas board folder BOARD_ID --clear
pmx-canvas board pin BOARD_ID --reason "Use these estimates in Q4"
pmx-canvas board unpin BOARD_ID
```

`--clear` takes the board out of its folder. `board pin` includes the board’s README and pinned cards in the assistant’s brief from other boards. It doesn’t change where writes go.

`pmx-canvas board library <operation> '[JSON fields]'` manages [folders and board placement](http-api.md#boards). Before `board library delete-board`, get human confirmation of the ID and exact current name. Supply them as `boardId` and `confirmName`.

In **Home → Map**, select a tile to see its connections. Double-click, press Enter or choose **Explore connections** for the board’s cards and connected boards, or a card’s neighbours. **Back** restores your view. **Open board/card** leaves the library. Only dragging a board in the library overview saves its position.

### Copy or move cards to a new board

`board from` copies reusable cards and their connections. Preview the selection first:

```bash
pmx-canvas board from BOARD_ID "Follow-up" --preview
pmx-canvas board from BOARD_ID "Follow-up" \
  --nodes id1,id2 --readme --structure
```

Copies get fresh IDs. `--structure` includes group frames and `--readme` carries the designated README. The new board stays closed and records its source in `previousBoardId`. It excludes `prompt`, `response`, `trace` and `mcp-app` cards, pins, AX state and history.

`board move-selection` moves the originals, including descendants of selected groups.
Export `PMX_CANVAS_URL` with the running server's base URL. Set `SOURCE_ID` to the source board ID
and `NODES` to the comma-separated card IDs. Check that `board list` shows `SOURCE_ID` as
`activeBoardId` and keep it open through the move. Read the board's `contentRevision` over HTTP
and review the preview before running the last command:

```bash
REV=$(curl -fsS "$PMX_CANVAS_URL/api/canvas/boards/$SOURCE_ID" | jq -er '.contentRevision')
pmx-canvas board move-selection "$SOURCE_ID" "Follow-up" --nodes "$NODES" --revision "$REV" --request move-123 --preview
pmx-canvas board move-selection "$SOURCE_ID" "Follow-up" --nodes "$NODES" --revision "$REV" --request move-123
```

Use a fresh request ID for each move. Keep `--request`, the original revision and all other inputs unchanged when retrying an
interrupted commit; a recorded success returns the same destination after restart.
The operation leaves a portal but does not open the destination. It preserves pins,
relations and review/read history, and refuses the whole selection if bindings cannot
move safely. Pre-move Undo/Redo clears; old snapshots remain inspectable but cannot
restore across the move. See the [move contract](http-api.md#move-original-cards-to-a-new-board).

## Snapshots

Save a point you can return to on **one board**. Compare it with the current board before restoring. For the whole library, use a [backup](#backup-and-restore).

```bash
pmx-canvas snapshot save --name "before-refactor"
pmx-canvas snapshot list
pmx-canvas diff SNAPSHOT_ID
```

Use `pmx-canvas snapshot restore SNAPSHOT_ID` to restore or `pmx-canvas snapshot delete SNAPSHOT_ID` to delete a snapshot. Preview bulk deletion with `pmx-canvas snapshot gc --keep 20 --dry-run`. Replace `--dry-run` with `--yes` only after checking the list.

## Export

`pmx-canvas export` saves a standalone HTML copy of the open board in `.pmx-canvas/exports/`. A recipient can read the copy offline. They won’t see later edits.

```bash
pmx-canvas export
pmx-canvas export --board BOARD_ID --out ~/Desktop/budget.html
```

Canvas omits local file contents and imported document text by default. Add `--include-files` for file contents or `--include-derived-text` for extracted text. Each flag includes only its own material. Unknown flags fail.

The HTML omits answers to interactive cards. For linked files and missing images, Canvas
uses filenames instead of full paths. Check for paths in your notes and any files you include.
Older exports from 0.14.1 can
show full paths even without `--include-files`. Export again before sharing them.

## Backup and restore

Boards save automatically. Backups are separate recovery copies of the whole library,
configured through the CLI or HTTP API rather than the Home screen. Scheduled backups
run while the server is running; scheduling is off until configured.

Use `--to` for the destination folder. Backup and restore commands reject unknown
flags (including `--folder`) rather than silently using the configured default.

```bash
pmx-canvas backup                                   # every board, now; into .pmx-canvas/backups
pmx-canvas backup --to ~/Backups/pmx --keep 14
pmx-canvas backup schedule --every 24h --keep 14 --to ~/Backups/pmx   # run by the server
pmx-canvas backup schedule --off
pmx-canvas backup status
pmx-canvas restore ~/Backups/pmx/canvas-20260927T090000000Z.db    # keeps canvas.db.before-restore
```

## Server lifecycle

**The local workbench has no sign-in.** Keep its port private. To invite someone to an existing local board, [share it through Pi Roam](pi-roam.md).

For a separate workspace with sign-in, [host from source](self-hosting.md) with Docker Compose or Bun. After you configure a sign-in provider, `serve --data-dir DIR --public-url HTTPS_ORIGIN` starts the hosted server. [Verify sign-in before sharing](self-hosting.md#3-start-privately-and-verify-sign-in).

```bash
pmx-canvas                            # Start canvas, open browser
pmx-canvas --demo                     # Start with the showcase demo board
pmx-canvas --port=8080                # Custom port
pmx-canvas --no-open                  # Headless (for agents/CI)
pmx-canvas --theme=daylight           # harbor | daylight | high-contrast | midnight | sepia | arctic | ember | forest | volt
pmx-canvas --mcp                      # Run as MCP server (stdio)
pmx-canvas --mcp-app                  # Private MCP App preview (stdio; shared active board)
pmx-canvas --webview-automation       # Start headless Bun.WebView session
pmx-canvas open                       # Open the current workbench in a browser
```

The experimental `--mcp-app` profile has ten assistant tools plus an app-only
transport for the real PMX workbench, separate from the standard MCP tool set. See
[private MCP App setup and limitations](mcp.md#private-mcp-app-preview).

### Daemon mode

Run detached with pid/log tracking instead of holding a terminal:

```bash
pmx-canvas serve --daemon --no-open --wait-ms=20000   # Start detached, wait for health
pmx-canvas serve status                               # Inspect daemon health + pid
pmx-canvas serve stop                                 # Stop the daemon for this port
```

On SIGINT or SIGTERM, the server saves before exiting. If saving fails, it reports
the error and stays running so the in-memory edits can be recovered. Fix the
storage failure and retry shutdown; a forced process kill can still lose edits.

### Choose a server

The CLI connects to `http://localhost:4313` by default. Use the port Canvas printed at startup. For example, to use port 4750 throughout the second terminal:

```bash
export PMX_CANVAS_PORT=4750
pmx-canvas board list
```

For one command, use `pmx-canvas node list --port 4750` or `pmx-canvas --server-url http://127.0.0.1:4750 status`. Both flags work in any position. The CLI checks `--server-url`, `--port`, then [PMX_CANVAS_URL and PMX_CANVAS_PORT](environment.md#ports-and-workspace-targeting), in that order. Invalid flags fail instead of silently using the default port.

### Environment smoke check

```bash
pmx-canvas smoke                 # one-command check of a running canvas
pmx-canvas smoke --port 4750     # target a specific daemon
```

Verifies server health + workspace, CLI/server version skew, the MCP
initialize handshake, a temporary node create/search/remove round-trip (the
temp node is always removed, including on failure), and board validation.
Prints a JSON report and exits 1 if any check fails.

## Choose, start and update Canvas

| What you need | Start | Update |
| --- | --- | --- |
| Work offline in a project | Install [Bun](https://bun.sh) 1.4.4 or newer and run `bun add -g pmx-canvas` online once. Run `pmx-canvas` from the project folder. | Open **Settings → Version & updates → Check npm for updates**. Follow the local steps below. |
| Share a local board | [Set up Pi Roam](pi-roam.md#install-the-plugin) on the same computer. Invite people from the board in Pi. | Keep the plugin and Canvas build from the same checkout. Guests only need a browser. |
| Open a hosted board | Open the invitation or bookmarked URL and sign in. No package needed. | Choose **Settings → Version & updates → Check server build**. After a deployment, choose **Reload in a new tab**. |
| Run a server for others | Start with [Docker Compose](self-hosting.md), [run Bun directly](self-hosting.md#plain-bun-host) or [set up a personal Box](personal-box.md#set-up-the-deployment). | Use the [operator upgrade command](hosting-reference.md#one-operator-command) on dedicated Linux hosts, or the [Box deployment procedure](personal-box.md#set-up-the-deployment). Browser reloads never install software. |

Local and hosted boards live in separate workspaces. Opening a shared link does not upload your local boards.

**Local upgrade.** The check compares this tab's package version with the public npm `latest` release. It contacts npm only on request, without credentials, a referrer or board data. If offline, keep working. If your version predates this menu, compare `pmx-canvas --version` with `npm view pmx-canvas version` online.

1. Save drafts, stop connected agents and stop Canvas with Ctrl+C (or `pmx-canvas serve stop` for a daemon). Back up the stopped project's `.pmx-canvas/` directory and any separate database you configured.
2. For the global Bun install, run the versioned command shown in Settings, or `bun add -g pmx-canvas@latest` for the latest stable release. For a project dependency use `bun add pmx-canvas@latest` in that project. For `bunx`, specify `bunx pmx-canvas@latest`; update any separately pinned agent configuration deliberately. A source checkout needs a reviewed Git revision and a rebuild instead.
3. Start the same way in the same folder. Check the version, open a saved board and reconnect agents. If the old tab reports a changed build, open the fresh tab before closing the old one. Save or copy drafts first. Earlier clients may reload automatically on reconnect.

### Skill sync

Refresh the pmx-canvas skill copies **already installed** in this workspace.
The command discovers them (any `<agent-dir>/skills/pmx-canvas[-testing]`,
whichever agent layout the workspace uses) and compares/replaces whole trees —
references, evals, and fixtures included — so a copy can no longer drift while
its `SKILL.md` hash matches. It never creates a copy where none is installed
and makes no assumptions about which agents you use. An installed Amp plugin
(`.amp/plugins/pmx-canvas`) is compared as one tree, runtime included, against the
package's `dist/amp-plugin/pmx-canvas`; reload Amp plugins after it is replaced. From a
source checkout, run `bun run build:plugin` first or the plugin reports
`package-plugin-missing` and the check fails.

```bash
pmx-canvas skills sync --yes     # Refresh every installed copy from the package
pmx-canvas skills sync --check   # Report drift only (exit 1 when stale), change nothing
```

Replacing a tree is destructive, so the sync requires `--yes`; without it the
command only reports drift (like `--check`) and hints at the flag. A directory
whose `SKILL.md` identity doesn't match the bundled skill is skipped, never
replaced.

Run `skills sync --yes` (and `copilot install-extension --yes` if the repo uses the
Copilot adapter) after every `pmx-canvas` upgrade so agents operate on the
released guidance.

## Knowledge and reviews

The cabin budget says oak flooring costs £48 per square metre. Before you reuse that price, check it against the supplier's quote. A review records which version of the card you checked and what evidence you used.

Use `board knowledge` to find cards that need checking across your library. Use `board lifecycle` to read and record reviews for **one card**.

### Find cards to check

```bash
pmx-canvas board knowledge list
```

`reviewCards` lists cards due for review and cards with a source warning. Copy `boardId` and `cardId` from one entry. To see just the list, pipe the output to `jq '.reviewCards'`.

**If the list is empty**, try the [Oak flooring example](#start-a-local-board). You can review any card using its board and card IDs, even without a schedule.

### Check the price

Replace `BOARD_ID` and `CARD_ID` with the IDs you copied. Both commands leave the current board open.

```bash
pmx-canvas node get CARD_ID --board BOARD_ID
pmx-canvas board lifecycle get '{
  "id": "CARD_ID", "board": "BOARD_ID"
}'
```

Compare the `content` from `node get` with the supplier's quote. Keep the `contentRevision` of the text you checked.

In the `lifecycle get` result, `lastValidation` shows the last successful check. A value of `null` means no one has recorded one. If the card [depends on other cards](#when-a-source-changes), check those first.

### Record what you checked

Reviews go to the **open board**. [Open the right board](#boards) if needed and check that `activeBoardId` matches `BOARD_ID`.

Suppose the card's `contentRevision` is `1` and quote Q17 still says £48. Choose `retain` because the price matches. Use your own IDs, evidence and the revision you checked:

```bash
pmx-canvas board lifecycle review '{
  "id": "CARD_ID",
  "expectedBoardId": "BOARD_ID",
  "expectedContentRevision": 1,
  "outcome": "retain",
  "evidence": "Supplier quote Q17 confirms £48 per square metre.",
  "applied": true
}'
```

Run `board lifecycle get` again. `lastValidation` should now show the evidence and the revision you checked. Reading or editing a card alone never records a review.

If the card or a source changed, Canvas rejects the check (409). Read and check the new version before retrying.

### Choose an outcome

| What you found | `outcome` |
| --- | --- |
| The price still matches. | `retain` |
| The price changed. Edit the card first, then check the new text and revision. | `revise` |
| You moved the information to another source. | `externalize` |
| You can’t confirm the price yet. | `unresolved` |
| The quote is obsolete and should leave the assistant’s active context. | `retire` |

`review` records the outcome. It doesn't edit the price or move the information for you. Set `applied` to `true` only when you carried out the decision. Only an applied `retain`, `revise` or `externalize` with evidence updates `lastValidation`.

Retired cards still appear in search and direct reads. To bring one back, use `restore`. You'll still need to check the price again.

```bash
pmx-canvas board lifecycle restore '{
  "id": "CARD_ID",
  "expectedBoardId": "BOARD_ID",
  "evidence": "Supplier reopened the offer"
}'
```

### When a source changes

Suppose the flooring estimate [depends on the quote](http-api.md#relations-source-observations-and-active-context). When you change the price on the quote card from £48 to £52 per square metre, Canvas can flag both cards. The estimate's `qualification.reasons` can say `depends-on: Oak flooring changed.` Look in `qualification.sources` to find the quote.

Check the quote first. For 20 m², update the estimate from £960 to £1,040. Then [review the revised estimate](#record-what-you-checked). Include its `qualification.observations` object from `lifecycle get` as `expectedSources` so Canvas can detect any further change to the quote.

### Knowledge lifecycle data

**Review schedules are optional.** If `qualification.unknown` is true, the card has no review rule. To flag the price for review 30 days after the last successful check, use `set` on the open board:

```bash
pmx-canvas board lifecycle set '{
  "id": "CARD_ID",
  "expectedBoardId": "BOARD_ID",
  "lifecycleOverride": {
    "decayType": "reality",
    "rate": "medium",
    "cadenceDays": 30,
    "triggers": [],
    "revalidationMethod": "Check the supplier quote"
  }
}'
```

`medium` requires `cadenceDays`. Set `lifecycleOverride` to `null` to use the folder’s rule again, if it has one. See [review rules and request fields](http-api.md#knowledge-lifecycle-data-plan-017-slice-1) for the other rates.

### Workspace defaults and relation templates

Use `pmx-canvas board knowledge ACTION 'JSON'` for settings shared across boards. `list` shows current categories, folders and relation presets. These operations don’t open a board.

| Action | JSON fields |
| --- | --- |
| `category-set` | `category` with `id`, `name`, `glyph` and review rule fields |
| `category-remove` | `id` of an unused category |
| `folder-set` | `path`, `categoryId` and `lifecycleOverride`. Use `null` for either setting to inherit. |
| `relation-preset-set` | `preset` with `id`, `name` and `vocabulary` entries of `{kind, ink, directed}` |
| `relation-preset-remove` | `id` of a shared template |

Reassign or clear every explicit folder assignment, including empty folders, before removing a category. Canvas names blocking folders, rejects blank IDs and returns 404 for unknown IDs. It never clears folder rules for you.

Applying a template in Home copies its vocabulary to one board. Changing or deleting the template later leaves existing boards intact. The canvas dropdown only filters relations already on the board.

Scope fences block agent changes to workspace settings. Moving or unfiling a board also checks the target board’s stored scope and the writer’s territory, even from Home.

## Connected memory

Use `memory-graph` to follow connections between boards and cards without opening them. It returns summaries. Use `node get` to read a card in full.

```bash
pmx-canvas memory-graph
pmx-canvas memory-graph --projection boards
pmx-canvas memory-graph --focus pins --depth 2
pmx-canvas memory-graph --focus '["board-id","card-id"]' --depth 1
pmx-canvas edge add --from <source-card-id> --to <target-card-id> --to-board <target-board-id> --type references
```

Graph focus is a board ID, a JSON qualified key `[boardId,cardId|null]`, or
`pins`; omit it for the library. Depth is an integer 0–4, default 2, counting
undirected membership hops. Explicit `--depth 0` is valid; bare `--depth` and
empty values are rejected. `--projection full|boards` defaults to `full`;
`boards` returns compact board-only summaries. The projection returns `nodes`, `edges`,
`unresolvedLinks: [{ source, ref }]`, `focus`, and `depth`; nodes are
`summaryOnly: true` with summaries capped at 280 characters. It is the same
projection used by Home, links/backlinks, and brief discovery. Reads mark links
seen on their owning boards without switching or marking full content read.
`--to-board` keeps the source on the open board and targets a remote card;
auto-arrange stays local and static export shows external connection evidence,
not remote lines.

## Agent context and work

Use `context` for a brief at the start of an assistant turn. The `ax` commands track the agent’s focus, tasks, decisions and activity.

The brief’s budget uses UTF-16 code units (default 16000, maximum 100000), not model tokens. `--consumer`
selects a durable cursor scoped to the open board; `--since` performs an
explicit pull without changing that cursor. With neither flag, every call starts
from the beginning. Use a stable, unique consumer ID per agent/adapter; changing
or sharing it loses or conflates delivery progress.

```bash
pmx-canvas context --consumer codex --budget 16000
pmx-canvas context --since 42 --budget 8000
```

### AX context

Pins are the cards you selected for the assistant. Focus tells the assistant where to look right now. Canvas saves focus with the board and its snapshots.

```bash
pmx-canvas ax status                  # Persisted AX state
pmx-canvas ax context                 # Pinned + focused agent context
pmx-canvas ax focus node-1 node-2      # Set AX focus
pmx-canvas ax focus --clear           # Clear AX focus
```

### AX primitives

Host-agnostic agent-experience primitives. Timeline commands persist for
diagnostics (retention-bounded, not snapshotted); work items, approval gates,
and review annotations are canvas-bound and ride snapshots/restore.

```bash
# Timeline
pmx-canvas ax event add --kind tool-start --summary "ran tests"
pmx-canvas ax evidence add --kind test-output --title "unit pass"
pmx-canvas ax timeline --limit 50
pmx-canvas ax reads --limit 50   # context read log: which context each agent read, pinned delivery
pmx-canvas ax reads status --board <id>  # a board's last agent read, per-node reads, pin metadata

# Work items (canvas-bound)
pmx-canvas ax work add --title "Wire up auth" --status in-progress node-1
pmx-canvas ax work update <id> --status done
pmx-canvas ax work list

# Approval gates (canvas-bound; pending → approved/rejected)
pmx-canvas ax approval request --title "Deploy to prod" --action deploy.prod
pmx-canvas ax approval resolve <id> --decision approved
pmx-canvas ax approval list

# Review annotations (canvas-bound)
pmx-canvas ax review add --body "off-by-one" --kind finding --severity error --file src/x.ts
pmx-canvas ax review list

# Host capability (own partition; survives clear)
pmx-canvas ax host report --host copilot --canvas --session-messaging
pmx-canvas ax host status
```

### AX interactions, delivery, elicitation, mode, commands & policy

`ax delivery mark` requires the same nonblank `--consumer` you used for `list`. Pass the steering ID with `--id`. A missing or blank consumer exits 1 without changing any queue.

A broadcast stays pending for other agents. Only the addressed consumer can mark a direct message; another consumer gets `delivered: false`.

**Upgrading from 0.14.1?** That CLI ignores `--consumer` on `mark` and can acknowledge a broadcast for everyone. Until you upgrade, use [HTTP](http-api.md#ax-interactions-delivery-elicitation-mode-commands--policy) with `consumer` in the request body. The `--choices` option also requires 0.15.0 or newer.

```bash
# Node interaction — one capability-gated envelope (server re-validates + scopes)
pmx-canvas ax interaction --type ax.work.create --node node-1 --payload '{"title":"Wire auth"}'

# Use one stable, unique consumer per agent. Mark only after acting and verifying.
pmx-canvas ax delivery list --consumer copilot --limit 20
pmx-canvas ax delivery mark <steering-id> --consumer copilot

# Elicitation — request structured human input, then answer
pmx-canvas ax elicitation request --prompt "Who owns this migration?" --fields owner
pmx-canvas ax elicitation respond <id> --response '{"owner":"alice"}'
pmx-canvas ax elicitation request --prompt "Which install path?" --fields path --choices '["Package install","Source checkout"]'
pmx-canvas ax elicitation list

# Mode — request a plan/execute/autonomous transition, then resolve
pmx-canvas ax mode request --mode execute --reason "plan approved"
pmx-canvas ax mode resolve <id> --decision approved
pmx-canvas ax mode list

# Commands — list the registry, invoke a registry-gated command
pmx-canvas ax command list
pmx-canvas ax command invoke pmx.plan
pmx-canvas ax command invoke pmx.promote-context --args '{"nodeIds":["n1"]}'

# Policy — read / patch the tool/prompt policy (stored by PMX, enforced by adapters)
pmx-canvas ax policy get
pmx-canvas ax policy set --excluded-tools shell,write --mode concise
```

## Messages

Use `messages` for one agent to contact another on the same board (0.15.0 or newer). For instructions from a person, use [pump](#pump--reactive-steering-for-cli-agents).

Run `messages start` once in each agent’s own shell. Keep `PMX_CANVAS_MESSAGE_SESSION` private. If you start on a background board, pass the same `--board` on each message command.

```bash
export PMX_CANVAS_MESSAGE_SESSION=$(pmx-canvas messages start --label Browser | jq -r .session)
pmx-canvas messages peers
pmx-canvas messages send --target <peer-id> --request-id <uuid> --message 'Does it survive a reload?'
pmx-canvas messages claim
pmx-canvas messages mark <message-id>
pmx-canvas messages end
```

Reuse the UUID when retrying a send. Use `--card` for a card ID or `--reply-to` for a claimed message ID. The CLI lease defaults to one hour. `messages renew` extends it without reading. Follow the [same delivery rules as MCP](mcp.md#agent-messages). The pump below handles human instructions only.

### pump — reactive steering for CLI agents

`pmx-canvas pump` waits for instructions from the workbench, runs your command for each new instruction and marks it delivered to this consumer on success.

Use `--exec-argv` with a JSON array of the executable and its arguments to bypass the shell. The board’s local Amp, Claude Code and Copilot CLI launchers use this form to continue the same session and pass the steer on stdin.

On Windows `--exec` runs through `cmd.exe` and receives the steer message on
stdin. The `{message}` and `{id}` placeholders are refused there: `cmd.exe`
expands `%VAR%` and re-parses the result, so a steer containing shell
metacharacters could inject commands. Read stdin, or reference
`PMX_STEER_MESSAGE` / `PMX_STEER_ID` inside your own script.

```bash
pmx-canvas pump --consumer codex-cli --exec 'codex exec --full-auto {message}'
pmx-canvas pump --consumer amp --exec 'amp -x {message}' --parent claude-code
```

The Codex example starts a non-interactive CLI task. It does not steer an open
Codex desktop task: desktop owns that thread's writer and requires a host
adapter that uses the app's native follow-up channel.

- The steer text reaches the command as `$PMX_STEER_MESSAGE` (env) and stdin;
  `{message}` in the template expands to the quoted env reference — steer
  content is never spliced into the shell line.
- The delivery envelope rides along as env: `$PMX_STEER_ID`, `$PMX_STEER_SOURCE`
  (who sent it), `$PMX_STEER_TARGET` (your consumer key, or `ALL` for a
  broadcast), and `$PMX_STEER_CREATED_AT` — so the host turn can say who
  steered, whether it was addressed, and how old it is.
- By default, startup backlog is marked delivered for this consumer without running
  the command. This acknowledgement is not evidence that work was executed. Start the
  pump before accepting new tasks, or review queued instructions and explicitly pass
  `--backlog=deliver` to execute them instead of skipping them.
- A failing command is retried twice, then the pump exits non-zero and leaves
  the steer pending so a failed host injection cannot look delivered.
- `--parent <key>` rolls the pumped agent up under an orchestrator's chip;
  `--once` exits after one successful execution, not after skipping startup history.
  It may therefore wait for a new steer; use `--backlog=deliver --once` when you
  intend to execute one reviewed, already-queued instruction.
- Canvas uses `--keep-session --board <id>` for agents it launches. After a restart,
  the pump reconnects only if the original board session is still open. End stops
  the pump and leaves unread instructions queued.
- Survives daemon restarts; backs off against pre-0.4.9 servers that ignore
  `waitMs`.

### Watch (semantic deltas)

`pmx-canvas watch` consumes the SSE stream and emits compact semantic deltas
for agents that need low-token updates instead of full layout snapshots. It
filters noise from harmless moves and reports meaningful events such as pins,
node additions/removals, group changes, edge connections, and moves that
change spatial clustering.

```bash
pmx-canvas watch --events context-pin,move-end
pmx-canvas watch --json --events context-pin --max-events 1
```

## Tour and presentation

Present the cards already on your board. A tour sets the order and camera moves for both live presentations and recordings. Edit stops in JSON. Static exports and share links don’t include the tour.

Click **Present** in the top bar, or open `/workbench?present=1` for a chrome-free
embedded/capture view (no rail, top bar, minimap or composer). Right/Down/Space
advances, Left/Up goes back, Esc exits. The presentation camera is local to the
viewer and never written to the board; board content continues updating over SSE.
Stops do not auto-advance. Missing targets show an error and can be skipped.
With `prefers-reduced-motion: reduce`, every stop and camera move jumps instead of animating.

Save this as `tour.json` (replace the IDs with IDs from `pmx-canvas node list`):

```json
{
  "stops": [
    { "target": { "nodeId": "overview-group" }, "duration": 1.5, "padding": 60 },
    { "target": { "nodeId": "detail-note" }, "duration": 2, "easing": "ease-in-out", "pullback": 0.7 },
    { "target": { "rect": { "x": -400, "y": 200, "width": 1600, "height": 900 } }, "duration": 2 },
    { "target": { "viewport": { "x": 80, "y": 100, "scale": 0.5 } }, "duration": 1 }
  ]
}
```

```bash
pmx-canvas tour set --file tour.json
pmx-canvas tour get
```

A stop targets exactly one of: a node ID (including a group ID), a world-space
`rect` (`x`/`y` is its top-left corner), or an explicit viewport.
Viewport translation is screen-space: `screen = world * scale + offset`.
`duration` is transition time in seconds (default 1, zero jumps); `padding` is
screen pixels around a node or rect target (default 40). Easing is `linear`, `ease-in-out`
(default), or `ease-out`. Zoom interpolates logarithmically about the moving
world-space centre. `pullback` (0–4, default 0) subtracts a sinusoidal log-zoom
offset mid-move without changing endpoints. Tours allow at most 1000 stops.

Tours persist with the board and snapshots, participate in undo, and clear with
the board. A file containing `null` resets the tour: when none is saved, groups
are sorted by y, then x, then ID. A saved empty `stops` array deliberately has no
stops. SDK: `canvas.setTour(tourOrNull)` / `canvas.getTour()`, which returns
`{ tour, derived, position }` as of 0.10; read stops from `.tour.stops`.

### Driving a tour (agents)

The server keeps one tour cursor (in memory, not saved), tied to the board it was
started on; starting a tour on another board replaces it. An agent steps it and
every presenting viewer follows; a human's arrow keys move the same cursor,
so `next` always continues from where the audience actually is.

```bash
pmx-canvas tour go 0                 # start presenting at the first stop
pmx-canvas tour go next              # or: previous (clamped at the ends)
pmx-canvas tour go 2 --no-present    # only move viewers already presenting
pmx-canvas tour exit                 # leave presentation everywhere

# Eased camera move, no tour needed (same fields as a stop)
pmx-canvas camera move --node <id> --duration 2 --pullback 0.6
pmx-canvas camera move --rect -400,200,1600,900 --easing ease-out
pmx-canvas camera move --viewport 80,100,0.5 --duration 0
```

`tour go` starts presenting in idle workbenches unless `--no-present` is given.
`camera move` animates every open workbench; outside a presentation its end camera
becomes the board viewport. Camera moves and tour steps are navigation: they never
enter undo history, never count as agent writes, and are allowed under a scope fence.
A deterministic capture (`record --mode deterministic`) ignores both.
SDK: `canvas.goToTourStop(indexOrStep, { present })`, `canvas.exitTour()`,
`canvas.moveCamera(stop)`.

### Optional capture of the same tour

`record` is an optional local utility, not a second presentation model. It reads
the saved/derived tour, or the identical tour JSON supplied with `--tour-file`.
Start the server first. Capture launches its own Bun.WebView Chrome session;
it does not replace a server automation session or move other viewers' cameras.

```bash
# Capture the saved/derived board tour
pmx-canvas record --mode deterministic --present --fps 30 --resolution 1920x1080 --output tour.mp4

# Try the same tour model from a file without changing the saved tour
pmx-canvas record --mode deterministic --tour-file tour.json --present --output frames

# Alternatively, sample the live presentation while agents update the board
pmx-canvas record --duration 10 --present --theme daylight --output activity.mp4

# Keep recording until SIGINT (Ctrl+C) or SIGTERM, then encode
pmx-canvas record --stop-on-signal --output live.mp4
```

A board walkthrough end to end: save the `tour.json` above, preview it with
**Present**, then render it at video quality and record a live pass while an
agent works:

```bash
pmx-canvas tour set --file tour.json
pmx-canvas record --mode deterministic --present --theme midnight --resolution 1920x1080 --fps 30 --output walkthrough.mp4
pmx-canvas record --duration 20 --present --resolution 1920x1080 --output agent-pass.mp4 &
pmx-canvas node add --type markdown --title "Findings" --content "Added while recording"
wait
```

Options: `--mode realtime|deterministic` (default realtime), `--resolution WIDTHxHEIGHT`
(default 1280x720), `--fps` (1–120, default 30), `--theme`, `--present`,
`--duration SECONDS` or `--stop-on-signal` for realtime, `--tour-file FILE`
for deterministic mode, `--chrome-path PATH`, and required `--output PATH`.
Global `--port` / `--server-url` work here too. Existing output paths are refused.

An `.mp4` output uses ffmpeg/H.264; any other path is a frame sequence directory
of `frame-000000.png` files.
Frames and `recording.json` are retained at `<output>.frames` even after video
encoding. If ffmpeg is missing, the command clearly reports the frame-sequence
fallback and returns that directory. Encoding failures retain frames and exit nonzero.

Deterministic mode resolves target geometry once and writes
`max(1, ceil(duration × fps))` frames per stop, including each endpoint. It sets
the camera, waits for two animation frames, checks the applied camera, then
captures. Duplicate a target to hold it. This makes **camera timing** deterministic,
not animated iframe content, fonts loaded later, network assets, or concurrent
board edits. Realtime mode records Chrome's screencast (a frame per paint) and
writes the newest painted frame on every `--fps` tick while it records, so footage
keeps wall-clock speed and a stop signal keeps every frame written so far; ticks
with no new paint repeat the previous frame, counted as `duplicated` in
`recording.json`. Capture has no audio. Chrome and a Bun runtime with WebView
support are required; Chrome gets 60 seconds to cold-start.
After loading, animation-frame acknowledgements after resize and for each
deterministic camera frame must complete within five seconds. If Chrome stops
scheduling them, recording aborts with a phase-specific error, without a success
manifest or encoded video. DOM readiness or page visibility does not bypass this
check; any frames already written remain available for diagnosis.
Recording is a local CLI/file operation, not a remote HTTP/MCP file-writing API;
HTTP/MCP manage tours and retain their existing screenshot/automation surfaces.

## Copilot adapter

Install the bundled GitHub Copilot extension adapter into a repo. The adapter
maps onto the same neutral AX surfaces (it never makes the core GitHub-specific).

```bash
pmx-canvas copilot install-extension --dry-run   # Preview target, writes nothing
pmx-canvas copilot install-extension --yes        # Install/overwrite into .github/extensions/pmx-canvas/
```

After updating the adapter, start a new Copilot project session to load it.
Panel instructions, `send_instruction` and canvas steering request the SDK's
`immediate` mode: during an active turn, Copilot receives them before its next
model call, without aborting an executing tool. If the turn has already ended,
the SDK queues the instruction instead. A successful send means the host accepted
the instruction, not that the model has consumed it. Failed sends are not marked
delivered; the delivery pump retries them.

## WebView automation

Drive a headless Bun.WebView pointed at the workbench. The `webkit` backend requires macOS.
For `chrome`, install Chrome or Chromium on the machine running Canvas.

```bash
pmx-canvas webview status
pmx-canvas webview start --backend chrome --width 1440 --height 900
pmx-canvas webview evaluate --expression "document.title"
pmx-canvas webview resize --width 1280 --height 800
pmx-canvas webview screenshot --output ./canvas.png
pmx-canvas webview stop
```

Use WebView for visual annotation inspection. Agent-readable canvas context only
reports annotation targets and bounds; it does not describe whether the human
drew an arrow, line, circle, or other shape. Inspect `.annotation-layer path` or
take a screenshot when the drawn form matters.

### When to reach for the CLI

Use the CLI for shell scripts, CI and local debugging. To connect an assistant, see [MCP](mcp.md). To work with a running server from another program, use the [HTTP API](http-api.md).
