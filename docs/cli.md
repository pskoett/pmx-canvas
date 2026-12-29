# CLI reference

## Choose, start and update Canvas

| What you need | Start | Update |
| --- | --- | --- |
| Work offline in a project | Install [Bun](https://bun.sh) 1.4.4 or newer and run `bun add -g pmx-canvas` online once. Run `pmx-canvas` from the project folder. | Open **Settings → Version & updates → Check npm for updates**. Follow the local steps below. |
| Open a shared board | Open the invitation or bookmarked URL and sign in. No package needed. | Choose **Settings → Version & updates → Check server build**. After a deployment, choose **Reload in a new tab**. |
| Run a server for others | Start with [Docker Compose](self-hosting.md), [run Bun directly](self-hosting.md#plain-bun-host) or [set up a personal Box](personal-box.md#set-up-the-deployment). | Use the [operator upgrade command](hosting-reference.md#one-operator-command) on dedicated Linux hosts, or the [Box deployment procedure](personal-box.md#set-up-the-deployment). Browser reloads never install software. |

Local and hosted boards live in separate workspaces. Opening a shared link does not upload your local boards.

**Local upgrade.** The check compares this tab's package version with the public npm `latest` release. It contacts npm only on request, without credentials, a referrer or board data. If offline, keep working. If your version predates this menu, compare `pmx-canvas --version` with `npm view pmx-canvas version` online.

1. Save drafts, stop connected agents and stop Canvas with Ctrl+C (or `pmx-canvas serve stop` for a daemon). Back up the stopped project's `.pmx-canvas/` directory and any separate database you configured.
2. For the global Bun install, run the versioned command shown in Settings, or `bun add -g pmx-canvas@latest` for the latest stable release. For a project dependency use `bun add pmx-canvas@latest` in that project. For `bunx`, specify `bunx pmx-canvas@latest`; update any separately pinned agent configuration deliberately. A source checkout needs a reviewed Git revision and a rebuild instead.
3. Start the same way in the same folder. Check the version, open a saved board and reconnect agents. If the old tab reports a changed build, open the fresh tab before closing the old one. Save or copy drafts first. Earlier clients may reload automatically on reconnect.

## Knowledge lifecycle data

`pmx-canvas board knowledge list` reads workspace categories/folders and shared relation presets.
`pmx-canvas board knowledge category-set '<JSON>'` accepts `{category: {...}}`;
`pmx-canvas board knowledge category-remove '{"id":"unused-category"}'` deletes an unused category. Explicit folder assignments (even empty folders) refuse deletion and name the folders to reassign or clear first. Unknown IDs are 404; missing/blank IDs are invalid input. No folder settings or inherited policies are silently cleared.
`board knowledge folder-set '<JSON>'` accepts `{path, categoryId, lifecycleOverride}`.
`board knowledge relation-preset-set '<JSON>'` accepts `{preset: {id, name, vocabulary}}`;
`board knowledge relation-preset-remove '{"id":"preset-id"}'` deletes a shared template.
Vocabulary entries are `{kind, ink, directed}`. These templates are managed in Home;
editing/deleting one does not rewrite boards. Applying a saved template explicitly copies
its vocabulary to a selected board. The canvas dropdown only filters existing relation kinds.
No workspace write opens a board; scope fences refuse agent workspace writes.
Moving/unfiling a board also checks its stored global scope or writer territory alongside
the active scope, without opening it. Home or an unfenced board does not bypass that policy.
`pmx-canvas board lifecycle get|set|review|restore '<JSON>'` uses `id` and the
[HTTP contract fields](http-api.md#knowledge-lifecycle-data-plan-017-slice-1).
For example: `pmx-canvas board lifecycle review '{"id":"card-id","outcome":"retain",
"evidence":"Checked source revision v2","applied":true,"expectedBoardId":"board-id",
"expectedContentRevision":12}'` (replace 12 with the revision of the card content actually checked).
Read supports `board`; writes target the open board. For dependencies also send `expectedSources`
from the checked lifecycle result's `qualification.observations`; stale or unavailable sources refuse
validation. Qualification includes due reasons, unknown/retired status and separate clocks.
Retired cards leave active context but remain in direct reads and search, explicitly marked.

`edge add` and `edge update` accept `--kind` and `--reason`; update also accepts `--clear-kind`
and `--clear-reason`. `board vocabulary <board-id> '<JSON-array>'` sets an editable vocabulary
of `{kind, ink, directed}`. These are semantic relations, independent of edge line type/style.
Dependency directions and the bounded brief lifecycle snapshot are documented in the HTTP contract.

The CLI is the shell-native way to run and control PMX Canvas. It targets
`http://localhost:4313` by default — override with `PMX_CANVAS_URL` or
`PMX_CANVAS_PORT` when the server runs elsewhere, or per invocation with the
global `--port <n>` / `--server-url <url>` flags (any position; `--server-url`
wins over `--port`, and both win over the environment variables). An invalid
value for either flag is a hard error — the CLI never falls back silently to
the default port.

Read commands accept `--board <board-id>` without switching the active board:
`layout` (including `--summary`), `status`, `spatial`, `pin --list`, and
`node get`. Writes and presence still target the board open in the workbench;
unknown board IDs fail rather than falling back to it.

On Home, `status`, `layout`, `layout --summary`, `spatial` and `pin --list`
include the [no-board-open `boardContext`](http-api.md#canvas-state). `context`
and `node list` (including `--ids`) return `{boardContext}` rather than a brief
or array. No last-board contents are read implicitly. Agent writes retain their
existing Home behavior. Automatic names are `Untitled board`, or `Demo board`
for a newly created `--demo` board; existing names are not changed.

An in-flight asynchronous write stops if the board changes; subsequent calls use
the newly open board. Batches stop rather than continuing on another board, and
already-completed entries remain applied.

On SIGINT or SIGTERM, the server saves before exiting. If saving fails, it reports
the error and stays running so the in-memory edits can be recovered. Fix the
storage failure and retry shutdown; a forced process kill can still lose edits.

```bash
pmx-canvas node list --port 4750                      # target a non-default daemon
pmx-canvas --server-url http://127.0.0.1:4750 status  # same, by URL
```

## Tour and presentation

This is the small tour slice of the [vision's “board is the presentation”](https://github.com/pskoett/pmx-canvas/blob/main/docs/product-vision-2026-09.md#12-tours-the-board-is-the-presentation-m):
the existing cards remain the content, rather than being rebuilt as a separate deck.
The same stops and camera interpolation drive interactive presentation and optional capture.
A visual stop editor and carrying tours into static exports/share links are not implemented here.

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

## messages

The `messages` commands need PMX Canvas 0.15.0 or newer.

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

## pump — reactive steering for CLI agents

`pmx-canvas pump` turns any CLI agent (Codex, Amp, a script) into a steerable
board citizen: it long-polls the per-consumer delivery claim and runs your
command once per steer, marking per-consumer on success.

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
- Survives daemon restarts; backs off against pre-0.4.9 servers that ignore
  `waitMs`.

## Server lifecycle

**The local workbench has no sign-in.** Keep it private. For a shared board, [host from source](self-hosting.md) with Docker Compose or Bun. In 0.15.0, `serve --data-dir DIR --public-url HTTPS_ORIGIN` starts the hosted server with your configured sign-in provider. [Verify sign-in before sharing](self-hosting.md#3-start-privately-and-verify-sign-in).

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

## Nodes and edges

```bash
pmx-canvas node add --type webpage --url https://example.com/docs
pmx-canvas node add --type graph --graph-type bar --data-file ./metrics.json --x-key label --y-key value
pmx-canvas node add --type graph --graph-type bar --data '[{"x":"a","y":1}]' --x-key x --y-key y
pmx-canvas graph add --graph-type bar --data '[{"x":"a","y":1}]' --x-key x --y-key y   # Alias
pmx-canvas html primitive add --kind choice-grid --data-file ./options.json --title "Options"
pmx-canvas html primitive schema --summary
pmx-canvas node add --help --type webpage --json                                        # Schema for one type

pmx-canvas external-app add --kind excalidraw --title "Diagram"

pmx-canvas edge add --from-search "DVT O3 — GitOps" --to-search "deep work trend" --type relation

# Updates return a compact { ok, id, position, size, updatedFields } envelope;
# pass --full for the complete node payload (ext-app payloads can be huge).
pmx-canvas node update <node-id> --width 840 --height 620
pmx-canvas node update <node-id> --title "Renamed" --full
```

`pmx-canvas node add --type html --title "Platform poll" --content ./poll.html`
copies the document into the board. To load the file from disk instead, create a
[Web App with the local SDK](sdk.md#opening-a-saved-app). The CLI can find these
cards with `pmx-canvas node list --type web-artifact --summary` but can't build them.

Mermaid `node add` and `node update` accept `--fit contain|none`, stored as
`data.fit`. Contain is the default and shrinks only overflowing diagrams;
none keeps 100% with scrolling. [Sizing and readability](node-types.md#mermaid-nodes).

`--from-search` / `--to-search` must each resolve to exactly one node — broad
queries fail rather than guess. Use the full visible title.

Background `group create` and `edge add` accept `--destination-board <id>`,
`--request-id <logical-id>` and `--expected-board <active-id>`. The destination
does not open in the workbench; `--to-board` on an edge independently selects its
foreign endpoint. Reuse request IDs only for identical retries. See the
[creation/retry contract](http-api.md#nodes).

`search <query>` accepts `--board-id <id>`, `--folder <path>`, `--scope active|library`
and `--limit <n>` (`--library` also selects library scope). Board/folder filters
intersect; folders include descendants, and `--folder ""` selects unfiled boards.
Filters default omitted scope to library; explicit active scope stays active.

CLI create commands return the created node shape with normalized title,
content, and geometry, which makes scripting stacked layouts and batch
follow-ups easier.

### Graph height flags

Graph height flags split by target:

- `--node-height` / `--nodeHeight` — the canvas node frame
- `--chart-height` — the chart content inside the node
- `--height` — accepted as a frame-height compatibility alias

For MCP/HTTP payloads, use `nodeHeight` for the frame and `height` for chart
content.

## Discovery and validation

```bash
pmx-canvas node schema --type json-render --component Table --summary
pmx-canvas validate                                                      # Layout validation (collisions, groupFrameOverlaps, sizeWarnings)
pmx-canvas validate spec --type json-render --spec-file ./dashboard.json --summary
pmx-canvas validate spec --type html-primitive --kind choice-grid --data-json '{"items":[{"title":"A"}]}' --summary
```

The schema commands surface the running server's data, which is strictly
better than guessing flags or payloads.

## Batch and arrange

```bash
pmx-canvas batch --file ./canvas-ops.json
```

See [HTTP API → batch](http-api.md#batch-operations) for the operation
schema; the same JSON works for the CLI batch file.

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

## Watch (semantic deltas)

`pmx-canvas watch` consumes the SSE stream and emits compact semantic deltas
for agents that need low-token updates instead of full layout snapshots. It
filters noise from harmless moves and reports meaningful events such as pins,
node additions/removals, group changes, edge connections, and moves that
change spatial clustering.

```bash
pmx-canvas watch --events context-pin,move-end
pmx-canvas watch --json --events context-pin --max-events 1
```

## Focus and fit

```bash
pmx-canvas focus <node-id>            # Pan viewport to a node
pmx-canvas focus <node-id> --no-pan   # Select/raise without panning
pmx-canvas fit                        # Fit the viewport to every node
pmx-canvas fit <id-a> <id-b>          # Fit to just these nodes
```

`fit` sizes itself to the connected browser window, so you rarely need to pass
`--width` / `--height`. After creating output a human should see, focus a single
node or fit the new ids — auto-placement is board-relative, not camera-relative.

## Boards

`pmx-canvas board library <operation> '[JSON fields]'` manages folders and board placement. See [Library operations](http-api.md#boards) for inputs.

In Home → Map, select a tile to see its connections. Double-click it, press Enter,
or choose **Explore connections** to explore its board or card. A board shows local
cards and connected boards; a card shows its direct neighbors. **Back** restores
your view. **Open board/card** leaves the library. Dragging a board in the library
overview saves its position; dragging a tile inside a board or card view does not.

```bash
pmx-canvas board list                          # most recently opened first; activeBoardId null = Home
pmx-canvas board create "Q4 planning"          # created, not opened
pmx-canvas board open <board-id>               # open the returned ID before writing
pmx-canvas board open --home                   # return the shared workbench to Home
pmx-canvas board rename <board-id> "New name"
pmx-canvas board create "Q4 planning" --folder Planning
pmx-canvas board folder <board-id> "Planning/Quarterly" # nested folders; --clear unfiles it
pmx-canvas board pin <board-id> --reason "Q4 rests on it" # join the agent's working set
pmx-canvas board unpin <board-id>
pmx-canvas board from <source-id> "Follow-up" --preview
pmx-canvas board from <source-id> "Follow-up" --nodes id1,id2 --readme --structure
```

Commands write to the board open in the workbench. `board open` switches the
shared visible board, not a private CLI target. Verify its returned
`activeBoardId` before writing; another participant can switch it later.
A pinned board's README and pinned cards reach the agent's brief whichever board is open; it
is read-only context, never a write target. After human confirmation, `board library delete-board` takes the board ID and exact current name as `boardId` and `confirmName`. `board from`
excludes `prompt`, `response`, `trace`, and `mcp-app` cards; selected reusable
cards get fresh IDs. `--structure` includes group frames; edges between copied
cards are retained automatically. `--readme` carries the designated README. The new board remains inactive and
does not inherit pins, AX state, or mutation history. Its `previousBoardId`
records the source board.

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

## Connected memory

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

## Export

```bash
pmx-canvas export                                  # the open board → .pmx-canvas/exports/<board>-<time>.html
pmx-canvas export --board <board-id> --out ~/Desktop/okrs.html
pmx-canvas export --include-files                  # include local file contents (left out by default)
pmx-canvas export --include-derived-text           # include imported document text (left out by default)
```

The two private-content flags are independent opt-ins. `--include-files` does not include
source-derived document text, and `--include-derived-text` does not include local file contents.
Unknown export flags are rejected instead of being ignored.

In 0.15.0, the HTML shows only the names of linked files and missing images. Check any
paths you typed into cards or included in file contents. Older exports from 0.14.1 can
show full paths even without `--include-files`. Export again before sharing them.

## Snapshots

```bash
pmx-canvas snapshot save --name "before-refactor"
pmx-canvas snapshot list
pmx-canvas snapshot restore <snapshot-id>
pmx-canvas snapshot delete <snapshot-id>
pmx-canvas snapshot gc --keep 20 --dry-run  # Preview what would be deleted
pmx-canvas snapshot gc --keep 20 --yes      # After review, keep the newest 20
pmx-canvas diff <snapshot-id>         # Compare the canvas against a snapshot
```

## AX context

The cross-board brief has its own compact command. Its budget is measured in
UTF-16 code units (default 16000, maximum 100000), not model tokens. `--consumer`
selects a durable cursor scoped to the open board; `--since` performs an
explicit pull without changing that cursor. With neither flag, every call starts
from the beginning. Use a stable, unique consumer ID per agent/adapter; changing
or sharing it loses or conflates delivery progress.

```bash
pmx-canvas context --consumer codex --budget 16000
pmx-canvas context --since 42 --budget 8000
```

AX commands expose the host-agnostic context contract used by adapters. Pins
remain the explicit human-curated context set; AX focus is the current
attention target and persists with canvas state and snapshots.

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

In 0.15.0, `ax delivery mark` requires the same nonblank `--consumer` you used for `list`. You can still pass the steering ID with `--id`. A missing or blank consumer exits 1 without changing any queue.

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

## Environment smoke check

```bash
pmx-canvas smoke                 # one-command check of a running canvas
pmx-canvas smoke --port 4750     # target a specific daemon
```

Verifies server health + workspace, CLI/server version skew, the MCP
initialize handshake, a temporary node create/search/remove round-trip (the
temp node is always removed, including on failure), and board validation.
Prints a JSON report and exits 1 if any check fails.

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

## Skill sync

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

Humans and agents share pen, text and whole-mark erasing. CLI agents use the
existing batch command:

```bash
pmx-canvas batch --json '[{"op":"annotation.add","args":{"id":"question-b","type":"text","points":[{"x":160,"y":320}],"text":"Use option B?"}}]'
pmx-canvas batch --json '[{"op":"annotation.remove","args":{"id":"question-b"}}]'
```

For freehand ink, omit `type` and supply at least two points in canvas world
coordinates. [Annotation defaults and retry rules](http-api.md#annotations) are
shared across transports. Layout/context reads include text notes as well as mark
IDs and bounds. The human can answer in the external agent host's composer;
neither Sessions nor PMX's composer is required.

## When to reach for the CLI

- Direct terminal control without MCP wiring
- Shell scripts and CI-friendly automation
- Schema-driven discovery from the running server
- Local debugging of canvas, webview, and screenshot flows
- A control surface that covers normal canvas work without MCP wiring
