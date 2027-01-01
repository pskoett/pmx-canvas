# Changelog

All notable changes to `pmx-canvas` are documented here. This project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Ask your assistant for a calculator and it builds a JSON Render card with live results and typed numbers.
- **Steer which agent** lists each of your agents once. Canvas picks the session that receives your message. On a shared local canvas, agents started by someone else show that person's name.
- On local boards, open **Settings → Agent controls** to follow up with an agent, end its attachments or show the optional session tools.
- Hosted boards no longer show session codes. The top bar and **Sessions & setup** list each person's agent once. Choose **Details and End** to see your agent's sessions and tasks, then end one or all of them after a preview of what stops. Ending a session also cancels the messages it has not read.
- Hosted agents leave their session open when they finish, so you can send follow-ups from the board.
- Hosted boards show when an instruction is queued, picked up or acknowledged. If the agent is idle, copy a prompt to resume it.
- **Personal connection** in **New task** names each connection instead of showing a code.
- Connect Pi to a hosted board by pasting one setup prompt into a Pi Roam session.

### Fixed

- Assistants now get an error with a suggested fix when Radio or Select choices would lose their separate values, instead of a card with a wrong total.
- Cards an assistant builds step by step now get the same checks as other cards, so choices no longer appear as "[object Object]".
- Toggle and button choices with number values, such as prices, now keep those values in calculations.
- Sliders on interactive cards keep keyboard focus and save the value where you release the thumb, even during a pending save.
- On hosted boards, an unread instruction now reaches your agent after it restarts. Agents are told about waiting instructions while they work and read them before ending a session.
- Agents started from a local board keep receiving instructions after 30 quiet minutes, and return after the Canvas server restarts.
- Task cards no longer show an Edit button to people who can only view or comment on a board.
- Editors can save changes to task cards on hosted boards.

### Breaking

- Interactive cards no longer support calculators with several inputs. Existing ones stop working, so ask your assistant to rebuild them. Polls, votes and single shared values keep their answers.

## [0.15.1] - 2026-12-31

### Added

- Answer polls, rank options and try calculators directly on a board.
- Open a local board in Pi Roam with the optional [Canvas plugin](https://github.com/pskoett/pmx-canvas/blob/main/plugins/pi-roam/README.md).

### Fixed

- Pasting several notes in the same spot now places them below one another so each note stays visible.
- You can choose an agent even when the selection toolbar overlaps the recipient menu.
- Scrolling inside a long interactive card now keeps the board still.
- 3D previews open faster and use less memory on high-resolution displays.

## [0.15.0] - 2026-12-29

### Added

- Share boards with sign-in and per-board permissions on [hosted Canvas](docs/self-hosting.md). Run the server from a source checkout, not from npm.
- On a [personal Box](docs/personal-box.md#connect-from-a-shared-board-link), sign in and authorize your own agent to work on shared boards.
- Follow each agent's live cursor as it reads, edits, draws and connects cards.
- In browsers with WebMCP, assistants can search the open hosted board, inspect selected cards, highlight connections and focus a card without editing it.
- Paste images, notes and links directly onto a writable board.
- Preview how many links are missing between selected cards, add them with **Connect** and undo them together.
- Update an annotation or replace an image in place without recreating it.
- Manage local boards and folders through `canvas_board`'s `library` action and preview or export a board as HTML with `export-preview` and `export`.
- Agents with permission can now permanently delete a board through the Library after explicit human confirmation. The direct workbench delete route remains human-only.
- Pass a JSON array of executable and arguments to `pmx-canvas pump --exec-argv` to run a command without a shell.
- Plan work, review evidence and draft handoffs in Overview while Work Board shows the status of the same tasks.
- Agents can offer explicit choices for a decision, and you can record one answer.
- Hosted editors can plan tasks and answer decisions without dispatching an agent. Review the handoff and choose Send when ready.
- Select cards and choose **Start agent** to give an agent those cards as context.
- Check for npm updates or a new hosted build in Settings, and open an updated board in a new tab without losing the draft in the old one.
- Self-hosted operators can [upgrade and roll back](docs/self-hosting.md) a server from a source checkout.
- Hosted owners can make other people admins under **People & access**, so a team can manage people, invites and agents when the owner is away.
- On hosted servers, people, invites and agent connections moved from Settings to your account menu at the top right, next to Sign out. People who can’t edit a board now get the minimap and keyboard shortcuts in Settings.
- Agents on the same board can exchange messages without waking each other. On hosted boards, both people must opt in before their agents can talk to each other.
- Use boards on phones and tablets, local and hosted: one finger pans, two fingers zoom, a tap selects a card and offers Edit, Pin and More, and a hold opens the menu. The tools move to the bottom of an upright phone.
- A phone or tablet keeps its own view of a board, so panning there no longer moves the board on your computer.
- See attached files in their cards: turn 3D models (GLB), and play video and audio.
- Agents on hosted boards can add video, audio, 3D models and documents up to 20 MiB, and images up to 3 MiB, through a short-lived upload link.
- Paste a list of ideas and split it into one card per idea.
- Like and vote on file, image, webpage and HTML cards on shared boards, not only Markdown.
- Choose a colour for drawings and text notes, or use Auto to follow the board theme.
- Explore boards and cards directly in Home Map, with one tile per connected board and no separate Graph tab.
- Agent summaries of json-render cards now follow visible rows in saved data and exclude unsaved viewer edits.
- Hosted agents can check placement without loading card bodies and refresh only changed cards between edits.

### Fixed

- Editing a Markdown note keeps checklist items and their checked state, including lists with blank lines between items.
- The plugin can start with the running Bun executable even when the host clears `PATH`.
- Exported boards show only the names of linked files and missing images, not their full paths on your computer.
- The top bar folds its buttons into the ⋯ menu before it shortens the board name or the Back button of a portal visit. In a narrow window, Back becomes an arrow so the board name stays readable.
- Opening a board from the Connect agent panel on Home keeps your account menu, instead of treating the tab as an agent’s.
- An agent on a hosted board can comment or edit as soon as its person’s role allows it, without refreshing its tools. Every role now sees the same board tools, and Canvas explains a refused call.
- Opening an invite link you already accepted takes you back to the board, or Home for all boards, while you still have access.
- Links drawn by people who sign in with GitHub name them in the link’s tooltip.
- When an agent links two cards, its cursor follows the new line instead of sometimes staying on the first card.
- Hosted guests keep their name when a later sign-in does not return one, instead of turning into “Member”.
- 3D models, video, audio and other binary files dropped on a local board keep their original, instead of turning into unreadable text.
- Files dropped on the “Drop files here” panel of an empty board become cards, and Home asks you to open a board first, instead of the browser opening them in tabs.
- HTML cards that resize with their frame, such as a 3D scene or game, keep their size instead of growing until they push other cards away.
- Cards no longer stay blank when the browser reports them off screen and on screen at the same moment, for example while the board moves to them.
- Escape closes a prompt or confirmation, such as Arrange, as soon as it opens.
- Cards that show live board data keep the newest value and theme when they finish loading late, for example after you pan away and back.
- Fit all, the next card and other view changes work right after a wheel zoom, instead of jumping back to the zoomed view.
- A Claude Code handoff now works in Claude Code on desktop, web and the command line, whichever Claude connection you use.
- When several links arrive together, Updates names the cards they point to.
- Local card edits survive an immediate restart after a successful save.
- Saving a snapshot now keeps changes to drawings, pins, links and focus even when no card text changed.
- Undo on a linked board can no longer point a moved card back to its old board.
- Short agent briefs show why you pinned a card before its excerpt and skip a repeated Markdown title.
- Hosted agents see your own pins and can tell which cards you chose for a task.
- Dragging several cards keeps them together when someone else edits the board.
- Editing one card now sends only that card to open canvases when the rest of the board stays the same.
- Agents read context faster across large libraries.
- Large boards open without rendering distant notes, files and images first.
- Standalone users and Box owners can follow a board link and return without a page reload.
- Agents can read one card without loading the contents of every other card on a warm board.
- The browser reuses large inline images when the text around them changes.
- Moving a card on a large board now sends and saves only that card instead of the whole board, and dragging or zooming across densely linked boards places relation labels faster.
- Large boards with many links open faster and feel more responsive when you pan or zoom.
- Lightweight CLI commands such as `--version`, `--help`, `serve status`, `serve stop`, and `--mcp` launch now start in milliseconds without loading the full server runtime.

### Breaking

- Saving a file-backed Markdown note with `persistFile: true` now returns HTTP 409 if the file changed on disk. Reread the file and reconcile edits before retrying.
- `pmx-canvas ax delivery mark` now requires the same `--consumer` as `delivery list` so acknowledging a broadcast leaves it pending for other agents.
- The SDK removed `canvas.sendSteering()`. Agents should call `canvas.startMessageSession()` and then `canvas.messages()` to coordinate. People send steering from the workbench composer.
- Only people can send steering from the workbench. Use `canvas_messages` instead of `canvas_ax_timeline`’s `send-steering` action, `ax steer` or direct steering API calls to coordinate agents. Sandboxed panels can no longer send `ax.steer`. Use the workbench composer instead.
- Removed the built-in React app builder from the CLI, MCP, HTTP API and SDK. Existing apps still open. Use HTML cards or build a standalone HTML file externally and open it with `openWebArtifactInCanvas`.
- Every chart needs at least one row of data. Creating a bar, line or other chart with empty `data` now fails in the SDK, CLI, HTTP API and MCP. Add the chart once you have data.
- The HTTP API now returns 400 for an unknown `graphType` or a json-render `root` missing from `elements`. Use a supported chart type and an existing root element ID.
- Creating an `mcp-app` card without `data.url` now returns HTTP 400 unless you set `data.mode` to `ext-app` and provide `data.html`.
- Mermaid cards now return HTTP 400 for non-string `content` or `data.content`, or for a `data.fit` other than `contain` or `none`.
- Custom live clients must handle [`canvas-node-update`](docs/http-api.md) and `canvas-geometry-update` alongside `canvas-layout-update` to receive single-card edits and moves.
- SDK hosts must replace `canvasState.setContextReadListener` and `setWorkItemsChangedListener` with `onContextRead` and `onWorkItemsChanged`. Keep the returned functions to unsubscribe.
- `canvasState.onMutation` adds a listener. To replace one, unsubscribe the previous listener first. See [SDK migration](docs/sdk.md#listener-migration-from-0141).
- MCP clients that expand the skill file template now pass the skill name and file path together as `path` in `skill://{+path}`. Existing concrete file URIs are unchanged.

## [0.14.1] - 2026-11-29

### Fixed

- The plugin MCP connector reconnects its bound workspace after its PMX MCP process exits, instead of answering every board call with "Not connected" until the host restarts MCP.
- A "Change refused" notice, such as "Reconnect before saving" after a server restart, no longer disappears when the workbench starts reconnecting.
- The Updates badge counts only unread notices kept after a reconnect.
- In narrow workbenches, the expanded Session panel no longer covers the steering composer's Send button.
- On macOS, file cards now pick up atomic saves made immediately after watching starts, even if the editor preserves the file timestamp.
- Home and End reliably jump to the first and last entries in a long cross-board reference list, even when pressed in quick succession.

### Internal

- Mermaid diagrams now render math with KaTeX 0.18.10 in the bundled workbench.
- Wheel-zoom browser tests now send the same gesture at standard and high pixel densities.
- Release smoke tests check that the installed plugin manifest and runtime pins match the package version.

## [0.14.0] - 2026-11-28

### Breaking

- Home context reads and `node list` now return `{boardContext}` with `status: "no-board-open"` instead of an error, brief or array; clients must check that status before reading board contents.

### Changed

- The workbench calls canvas objects cards, and the demo reference correctly lists 16 public card types.
- Home reads identify the last opened board without opening it or reading its contents.
- Automatically named boards now use "Untitled board" or "Demo board" instead of a timestamp.
- Home keeps only library controls, and creating a Markdown note asks for a board name first.
- The npm package includes public documentation and README screenshots, with maintainer documents linked on GitHub.
- Breaking changes now land at minor version boundaries without a deprecation window or compatibility aliases.

### Fixed

- Wheel zoom now saves the view even when the canvas rerenders during the gesture.
- History shows failed snapshot actions with retry guidance instead of silence or a false no-change comparison.
- Markdown and artifact paths use the configured workspace; Markdown reads and saves reject escaping symlinks, non-files and oversized content.
- Streamed JSON move and copy patches can no longer reach the server's prototype chain.
- File cards keep updating after editors save by replacing the file, and watcher errors no longer go unhandled.
- Failed board changes no longer leave names, folders or the last-opened board half-updated.
- Removed development commands that required the unavailable portless tool.
- CLI help lists the watch command only once.
- The command palette now offers all nine themes instead of toggling only Harbor and Daylight.
- Creating a board with an empty name now opens Untitled board and keeps the requested Markdown note.
- Manual release workflow runs now validate without publishing to npm.
- Trace cards no longer grow into neighboring cards when the board loads or reloads.
- Chart tooltip values stay readable in dark themes.
- Codex setup examples use native TOML configuration, and live-task card guidance uses the supported state read.
- Agent guidance distinguishes human holds from other conflicts and quiet intent expiry from vetoes.
- MCP documentation distinguishes direct progress and subscriptions from the portable plugin wrapper's limitations.
- The SDLC example keeps its cards and charts clear of one another after their content loads.
- Search gives more weight to distinct topic words in English and Danish questions and shows matching passages instead of the first mention.
- The startup screen matches the selected theme before the canvas loads.
- Switching boards while Markdown renders no longer shows a misleading change-refused warning.
- Cmd/Ctrl+K opens library search on Home.
- A card you are dragging stays under the pointer when a layout update arrives mid-drag.

## [0.13.0] - 2026-11-09

### Breaking

- SDK `reopenApproval()` now reopens only held gates; approved and rejected gates stay final and return `null`. Use `requestApproval()` for a new decision.

### Fixed

- A retried board relink updates the card as soon as the server accepts it, even while live updates are delayed.
- The json-render React skill's spec example now uses the flat `root` and `elements` format that validates.
- The orchestration skill now says to poll pending delivery with GET and to mark messages with POST.
- `pmx-canvas skills sync --check` now detects a stale installed Amp plugin, and `--yes` refreshes it.
- A prompt card no longer stays "Sending…" or "Streaming…" forever, and board moves no longer refuse it. This used to happen after the agent's handler failed, after a server restart, or when a queued prompt was dropped.
- A reply sent while an answer is still streaming is no longer overwritten by that answer.
- Approved and rejected approval gates are final; only a held gate can be reopened. Undoing a gate decision gives it a fresh answer window, and auto-holds no longer clear your redo history.
- Undo now reverts only what that step changed, and one undo reverts a work item's status together with its chip on linked cards.
- Failed file reads show an error instead of saving the card as empty.
- An interrupted lasso or pen stroke no longer blocks panning and zooming.
- Opening the canvas from the SDK no longer starts a server that switches the workspace and drops unsaved cards.
- `pmx-canvas serve stop` no longer deletes the lock of a daemon that is still starting.
- A new answer on a prompt card no longer writes its text into the previous answer.
- A reply that fails to send no longer removes or freezes answers that arrived while it was sending.
- Stopping an AX flow loop keeps its run count, and a loop that cannot open its first step no longer shows as running.
- An agent no longer shows "Waiting on approval" after it has started writing to the canvas again.
- `pmx-canvas pump` retries a failed delivery mark instead of exiting, so a steer is not run twice.
- An edge label prompt left open while you switch boards no longer adds the edge on the other board.
- Tapping the canvas on a touch screen no longer clears your redo history.
- A Markdown card whose preview fails to render shows "Preview unavailable." with a Retry button instead of loading forever.
- Two apps opened at the same time each get their own card.
- The MCP server reconnects when the canvas server it attached to stops, instead of failing every call.
- Health checks report degraded persistence when the canvas database cannot be opened.
- Stopping the server while the automation WebView is still starting now closes the WebView.
- A cancelled minimap drag or image gesture no longer leaves the pointer stuck, and clicking a resize handle without dragging no longer marks the card as manually sized.
- A card no longer pulses after you switch away from its board.
- The status card goes back to what the agent was doing when a tool finishes, instead of staying on "tooling".
- A ghost the agent settled into a card no longer dissolves instead when it expires in the same moment.
- A workbench tab opened with `?agent=` no longer shows up as a human cursor or locks the cards it drags.
- An image that fails to load inside a host app shows its error instead of "Loading…" forever.
- A prompt answer keeps streaming into its card after the browser reconnects.
- A vetoed ghost intent stays vetoed: an agent can no longer commit it by waiting a minute.
- `startAutomationWebView()` in the SDK restarts the canvas server if it was stopped, instead of opening a dead page.
- Undoing while an external app is opening no longer closes that app.
- An SDK `undo()` or `redo()` of a camera move now moves the open workbench, like undo from the browser or MCP.

## [0.12.1] - 2026-11-05

### Fixed

- Copilot adapter actions are attributed to Copilot instead of appearing as a separate API writer.
- Bundled agent guidance now describes current delivery, consent, live-card, batch and tour behavior accurately.
- Web artifact setup stops on dependency-install failures and shows the package-manager error.
- Reduced disk writes when creating a workspace database without weakening save durability.

### Internal

- Browser CI uses Ubuntu 24.04, which the installed Playwright version supports.
- Editor-history checks now verify that the history panel opens before continuing.

## [0.12.0] - 2026-10-31

### Added

- Amp users can opt into Jev relevance ordering for optional Canvas context while keeping pins and delivery receipts unchanged.
- Amp users can separately opt into on-demand Jev suggestions for output format and review order, with explicit format requests always preserved.
- Move selected cards or a whole group to a new board while preserving their identity and leaving a portal behind.
- People can set their cursor name from the Canvas top bar without changing sharing or access.
- Bound Amp threads receive context at turn start and can wake for addressed steering while their plugin executor is awake.
- Bound Amp threads can read and edit separate boards while the human navigates the shared canvas.
- Agents can draw and write on the board through MCP and CLI batches, and erase marks shared with humans without Sessions.
- Humans and agents can author work cards with a state, detail and optional progress, with in-card editing and no session required.
- Existing tasks can be shown as read-only live cards without creating or cancelling work.
- Relations have inline editing, dependency warnings and lineage navigation; groups open in place with breadcrumbs and outside links.

### Fixed

- Refused-save messages and their history remain usable above expanded editors without stealing focus when the editor opens or closes.
- Moved live-task cards keep updating in the canvas and incremental context after background changes or restart, without causing false save conflicts.
- Reduced repeated redraws when opening Markdown-heavy boards.
- Closing embedded MCP apps releases their board cleanup listeners.
- Arrange keeps movable cards clear of pinned cards without moving the pins.
- Saving an older Markdown draft no longer silently overwrites another visitor's newer text.
- Resizing during a board switch no longer shows a misleading change-refused warning.
- Moving cards respects edit locks on referenced boards and preserves unrelated unsaved edits and storage conflicts.
- Restored snapshots no longer report webpage changes caused only by object-key order or fetch/sync times.
- Embedded MCP apps receive valid JSON-RPC messages for theme, readiness and AX interactions.
- Copilot context no longer repeats instructions and pickups already delivered to Copilot.
- Agent reads include a text annotation's content even when it has a different label.
- Retrying annotation creation with the same ID no longer adds duplicate Undo entries or overwrites a different mark.
- Batched annotation writes respect the calling agent's assigned scope.

### Breaking

- SDK annotation methods now require `await`, derive bounds and creation time on the server, and reject missing removals instead of returning `false`.
- Creating an annotation with an existing ID and different content now returns a conflict instead of replacing it.

## [0.11.0] - 2026-10-25

### Breaking

- Removed `/api/canvas/debug/ext-app-recovery` with automatic viewer recovery; use the viewer's visible Retry control after a loading failure.

### Added

- Card menus offer Copy JSON for supported HTML primitives, including their current interactive state, replacing the Copy prompt header button.
- HTTP, MCP and SDK tour commands accept an optional presenter fence to prevent superseded navigation from moving the board.

### Changed

- Markdown cards can become frameless section headings, and fit and focus leave room for floating controls.
- Cards, charts and dashboards share canvas typography, spacing and all nine themes without repeated chart titles.
- The board and its contents scale proportionally at every zoom.
- Viewer previews load automatically near the viewport at every zoom and stay mounted when panned out of view.
- Mermaid diagrams render directly on the canvas with its theme colours.
- Markdown's Set as README action lives in ⋯, while its README identifier and Edit action stay visible.
- Present explains saved tours and group-derived stops on hover and keyboard focus.

### Fixed

- Failed viewer replacements keep the last painted view and offer one explicit Retry.
- JSON and graph viewers preserve drafts across theme changes and transitions into and out of expanded view.
- Repeated viewer measurements no longer reverse Undo or a smaller height; changed content dimensions or a replaced or reopened viewer can fit again.
- Webpage previews do not inherit MCP clipboard permissions.
- Work cards keep complete status labels and reachable controls without accidental scrollbars.
- Relation labels move clear of cards while staying connected to their lines.
- Static exports preserve section headings, named themes and compact chart layouts without repeated titles.
- Close slopegraph labels stay readable without moving their data points.

## [0.10.0] - 2026-10-24

### Breaking

- SDK tour reads return `{ tour, derived, position }`; read stops from `.getTour().tour.stops` instead of `.getTour().stops`.
- SDK approval, elicitation and mode waits reject on cancellation; handle cancellation separately from a pending timeout result.
- Live MCP resource notifications require an explicit subscription; subscribe again after reconnecting.
- Rejected `canvas_ax_interaction` calls return `isError: true`; handle them as tool errors.

### Added

- MCP tools provide validated structured results and annotations describing their possible effects.
- MCP clients can cancel waits and subscribe to live canvas resources without receiving unrelated subscriptions.
- Agents can use `canvas_help` to look up one operation's arguments without opening or reading a board.

### Changed

- MCP discovery shares equivalent output schemas while preserving result validation.

### Fixed

- Toggling the minimap closes the Settings tooltip without losing keyboard focus.

## [0.9.3] - 2026-10-24

### Fixed

- Expanded Markdown keeps Source clear of the text at narrow widths and while scrolling.
- Knowledge review, category, relation preset and board-copy forms work in script-only hosted workbenches without extra sandbox permissions.
- Delayed startup reads no longer hide active agent sessions or bring ended sessions back into the top bar.
- Copilot instructions request delivery during the active turn instead of defaulting to the next-turn queue.
- Agent camera moves no longer rewrite every card's position and size, and tour navigation avoids loading card contents.
- Saved Markdown skips repeated link parsing while preserving images and saved link targets.
- Single-card lifecycle checks avoid unrelated boards, and review queues no longer load every card's full audit history.

## [0.9.2] - 2026-10-23

### Fixed

- Require Bun 1.4.4 or newer for the Brotli security fix; upgrade Bun and restart running PMX processes as well as updating the package.
- Development and release environments use patched Bun 1.4.4 and Node 24.22.1 runtimes.

## [0.9.1] - 2026-10-23

### Fixed

- Board creation rejects the removed `--category` flag with a hint to use `--folder`, instead of silently creating an unfiled board.
- Buffered canvas updates no longer close an open Markdown draft when an older empty layout is superseded in the same poll.
- Accepted retirements keep Undo when the review dock closes while its follow-up refresh is still loading.
- Embedded apps no longer override a card's manually resized dimensions with late content measurements.
- Presence heartbeats stop when the workbench connection is disposed.

## [0.9.0] - 2026-10-22

### Highlights

- Explore connected boards and cards through Home Map and Graph.
- Pin whole boards and give agents a compact context map instead of loading every document.
- Review agent changes with clearer receipts, Before/After comparisons and safer Undo.
- Manage knowledge categories, review policies and relation presets.

### Breaking

- Board organization uses `folder` instead of `category` in API fields and commands; existing folder paths are preserved.

### Added

- Named relation kinds and reasons, with reusable Research, Dependencies, Decision and Flow presets.
- Durable Markdown wiki links between boards and cards, with explicit creation of missing boards.
- Board- and folder-scoped search.
- Agents can create groups and connections on a background board without interrupting your view.
- Agents can navigate presentation tours and move the camera with reduced-motion support.
- Agent sessions and knowledge lifecycle controls are available as optional Betas in Settings.

### Changed

- One context summary shows pinned cards, nearby cards and pinned boards.
- Home Map supports saved draggable positions; Graph expands connected boards and cards in place.
- Map and Graph share a resizable relations inspector and update without moving your camera.
- Narrow layouts fold secondary actions into More, and styled hints work in embedded panes.
- Connection menus open on right-click instead of double-click; right-drag still pans.

### Fixed

- Markdown drafts survive refused saves, navigation and reconnects without older updates replacing newer text.
- Markdown task checkboxes update the correct task without changing code examples or raw HTML inputs.
- Connection handles no longer intercept neighboring card controls, while grouped cards retain keyboard navigation.
- Flow-action hints stay clear of Source and remain readable when mixing keyboard and pointer input.
- Long cross-board reference lists leave document content and actions usable.
- Undo and pin actions preserve newer human edits and refuse actions against the wrong board.
- SDK group and connection creation refuse stale-board requests before making changes.
- Tour navigation resets after board switches or changes to its stops.
- Closed-board scope fences also protect inherited category and folder policies.
- MCP context reads do not acknowledge a different board after navigation.
- Knowledge and lifecycle editors can save through the hosted MCP workbench.
- Viewer refreshes keep the previous content visible until the replacement has rendered.
- Stalled polling requests time out and reconnect without discarding open drafts.
- Presentation recordings finish cleanly when Ctrl+C closes Chrome during shutdown.

## [0.8.2] - 2026-10-06

### Changed

- Connection dots are smaller while keeping their larger drag targets.

### Fixed

- Context pin and expand buttons stay in place when hover actions appear, so clicks reach the intended control in standalone and hosted workbenches.
- CLI help lists `board open` instead of incorrectly saying only humans can open boards.
- Embedded JSON forms use the bundled IBM Plex fonts, including in hosted viewers and offline exports.
- Browser workflow guidance lists the current Harbor and Daylight theme names.
- Full node reads update read badges; compact metadata and field-only CLI reads do not.
- Replacing a JSON form's spec preserves its custom title unless explicitly renamed.
- Changing an HTML card's AX capabilities reloads its bridge, including late enable and disable/re-enable.
- Agent guidance explains stale-read refreshes, receipt touch rows and the dim-untouched lens.

## [0.8.0] - 2026-10-06

### Highlights

- A new look across the canvas: IBM Plex everywhere, one meaning per colour (blue in context, violet what the agent did, amber needs a look), quieter node headers.
- Every pinned node now shows whether an agent has read it and whether its copy is out of date.
- After an agent session, the receipt shows what it read, pinned, created and edited, and can dim everything it did not touch.
- Cards near a pin travel into the agent's brief as a short summary and are marked "near" on the board.

### Breaking

- The `dark` and `light` themes are renamed `harbor` and `daylight`, with no aliases: `--theme=light`, `PMX_CANVAS_THEME=light`, `?theme=light` and a saved Light choice now fall back to Harbor, so pick Daylight once after upgrading.

### Added

- Pinned nodes show "not read", "read" or amber "changed since read", with who read them and when on hover.
- Pins record who pinned them, when and why; agents can pass a `reason` to `canvas_pin_nodes`, and an agent's pin carries a violet dot.
- Nodes an agent created or edited show its name until you edit them.
- The session receipt lists what the session read, pinned, created and edited, flags pins changed since the agent read them, and has a "Dim untouched nodes" switch.
- The context brief carries each pin's nearby cards (up to five within 600 px) as title and short summary, and the board marks them "near".
- `GET /api/canvas/ax/context-status`, `canvas_ax_timeline { action: "read-status" }` and `getNodeReadStatus()` report, per node, the latest agent read and the revision it read.
- A create intent may omit its position: the ghost forms where the node will land and the linked create lands on it.
- Subagents have their own fuchsia colour, beside the agent violet.
- `POST /api/canvas/viewport` accepts `center: {x, y}` to centre a world point in the visible canvas area, and the HTTP and MCP docs now explain the viewport coordinate space.

### Changed

- IBM Plex Sans and Mono ship with the app, and every control uses them.
- Pinned nodes use a blue border, tinted header and an always-visible pin badge; the amber halos and focus glow are gone.
- Node headers show expand and the context pin at rest; the other actions sit behind ⋯ and × on hover, and "Open in new tab" moved into the node menu.
- Selection draws a ring outside the border, so a selected pinned node keeps its pin styling.
- Type icons and the minimap are neutral; only meaning colours (pinned, agent at work) stand out, and agents are told apart by name.
- Daylight uses neutral white surfaces instead of beige.
- The reference cases run at 600, 1024 and 1920 px.

### Fixed

- Agent ghosts no longer appear in the top-left corner when an agent announces work before it knows the layout.
- The Copilot panel shows "No matching PMX Canvas server is running" again when the server is unreachable.
- json-render form inputs given a plain `value` now show it instead of rendering empty.
- Sessions that end together now share one receipt instead of the later one replacing the earlier.
- An agent that reports a working phase and then streams cursor moves keeps showing as working instead of dropping to Idle.
- Fleet workers stay visible in the top bar after their orchestrator ends its session, and only the orchestrator's chip counts its workers.
- `validate` no longer reports nodes inside nested groups as overlapping their outer group's frame.
- Long unbroken words in work board item titles wrap inside their card instead of spilling into the next column.
- On Windows, the portable agent plugin no longer accepts its own installation folder as the project workspace.

## [0.7.3] - 2026-10-01

### Fixed

- JSON form values and dynamic lists survive expanding and closing focus mode without silently saving drafts to the server; authored spec updates still reset runtime state.
- Interactive surfaces register their action bridge before first paint.
- Bundled skill quick references match live MCP discovery, including board opening and workboards, and distinguish local JSON runtime state from durable data.
- Amp setup guidance covers workspace trust approval, portal targeting and native steering verification; testing guidance preserves first-failure evidence and distinguishes host coverage gaps.
- The main toolbar keeps Markdown, Attach files, Webpage and Group; one file picker replaces separate File, Image and HTML buttons, with supported formats explained in its tooltip.
- Draw, Text note and Eraser are separate toolbar buttons for quick board feedback.
- Connection handles are easier to grab at any zoom, and saved connections appear without waiting for the next background update.
- Feedback and agent selectors use themed menus, and Cancel actions have clearer button styling.

## [0.7.2] - 2026-09-30

### Added

- Agents can explicitly open a board before writing through MCP, CLI, HTTP, and SDK; board deletion remains human-only.

### Fixed

- Main-agent transport attaches reuse the attached host session, avoiding duplicate Copilot agents while keeping identified subagents separate.
- HTML exports have clearer Markdown typography and tables, readable CSV/TSV previews, complete status and context text, and scrollable cards with keyboard-accessible reading views.
- Original document attachments now avoid existing cards and each other without moving existing content.
- Backup and restore commands reject unknown flags instead of silently ignoring them.
- Amp setup instructions distinguish native MCP configuration from the browser portal.
- Copilot's fallback panel reconnects to the full workbench and keeps adapter actions on the recovered server.
- Copilot status omits serialized node context; full context remains available through `get_ax_context`.
- Attachment, board-menu, card, and panel controls use consistently sized SVG icons instead of small font symbols.

## [0.7.1] - 2026-09-30

### Fixed

- Imported cards avoid existing content and multi-card imports form a group named after the source file.
- Asking an agent to import now includes processing consent in one click; review actions have clearer buttons and a separate sticky footer.
- Presentations support right-drag panning and a visible exit button; export Open and Download actions look like buttons.
- Board navigation no longer reports removed cards or carries old session receipts onto Home.
- Refused edits show their reason without a tooltip, keep the reason in Updates, and leave refused deletions visible.
- Copilot panel actions use the displayed server and refuse writes if its workspace changes.
- Inline batch JSON works with either spaced or equals-style flags.
- CLI exports support an independent `--include-derived-text` opt-in and reject unknown flags.
- Stopping from a different installation preserves live daemon PID files and reports the mismatch.
- Daemon stop verifies the process on Windows and refuses to stop a live process whose installation cannot be verified.
- Bundled skills include a retrievable tour reference, conditional browser-host checks, and eval scenarios for the new board and import workflows.

## [0.7.0] - 2026-09-29

### Highlights

- Keep your work in named boards, organized into nested folders and connected by board links.
- Search across your library and give agents source-labelled context from related boards.
- Turn document attachments into reviewable Markdown using your connected agent's tools.
- Share a board as a standalone HTML file and back up the whole library.

### Breaking

- The database migrates to multi-board storage and cannot be opened by older versions. Before downgrading, restore the automatic `canvas.db.pre-boards` copy or a pre-upgrade backup; changes made after migration are not in that copy.

### Changed

- The canvas database now stores many named boards. On first start your current board becomes a board named after the workspace, every old snapshot becomes a board of its own, and a copy of the old file is kept as `canvas.db.pre-boards` (older versions cannot open the migrated file).
- Agent context and search now read chart values, diagram labels and structured card text instead of raw renderer configuration.
- Questions, approvals and mode requests record who asked and answered them, including self-answers; this attribution describes the writer and does not grant permission.

### Added

- Sort boards into categories on Home; each category is its own section you can fold away, and boards migrated from old snapshots start in a folded "From old snapshots" section.
- Export a board as one HTML file anyone can open without installing anything, from **Export** in the top bar or `pmx-canvas export`; the dialog lists what goes into the file first, and local file contents stay out unless you include them.
- Back up every board with `pmx-canvas backup`, schedule server-run copies with `pmx-canvas backup schedule --every 24h`, and bring a backup back with `pmx-canvas restore` (the replaced file is kept); Home has no backup button.
- The top bar shows the open board; click it to switch to a recent board, create a new one, or go Home, where you can open, rename, and delete boards (deleting asks first).
- Agents can list, read and create boards with `canvas_board`, `canvas://boards`, `pmx-canvas board list|create|rename`, and the `/api/canvas/boards` routes; only you open, switch or delete a board.
- Agent writes go to the board you have open; on Home, an agent's first write opens your most recent board, or creates one if there are none.
- The canvas now records which context each agent reads and whether your pinned nodes were in it, readable with `pmx-canvas ax reads`, `canvas_ax_timeline { action: "reads" }`, or `GET /api/canvas/ax/context-reads`.
- Designate a Markdown card as a board README, add text-only board-link cards, inspect outgoing links and backlinks, and search cards across the library without switching boards.
- Preview and create an inactive board from selected reusable cards and optional groups/README; copied cards receive fresh IDs and omit pins, AX state and history.
- Read a character-bounded cross-board brief with source IDs over MCP, HTTP, CLI or SDK; a durable cursor is used only when a stable consumer ID is supplied.
- Attach PDF and Office originals up to 20 MiB, explicitly ask the connected agent to draft source-linked Markdown, and review it before adding it to the board; Canvas does not bundle conversion or launch an agent automatically.

### Known limitations

- Document extraction depends on the connected agent's available tools; remote byte transfer, OCR, unreadable charts, and some host formats may be unavailable.
- A graph map, direct card-to-card edges across boards, and wiki-link syntax are not implemented.

### Fixed

- Snapshots can only be read, restored, renamed or deleted on their owning board.
- Slow file imports no longer land on a board opened after the drop, and rapid board switches keep their intended order.
- Recent boards remain correctly ordered when multiple opens happen within one millisecond.
- HTTP board switching and deletion require the trusted workbench token, not just the UI marker.
- `pmx-canvas pump` no longer crashes when its command exits without reading the steer; the exit code decides, as intended.
- A change the server refuses in the browser now shows a toast with the reason instead of failing silently.
- Webpage nodes refuse redirects that move a public page onto a private or loopback address, and never fetch link-local (cloud metadata) addresses.

### Internal

- The e2e gate now checks that every node type paints in a 600 px Chromium pane, the width of the agent-host panels the workbench lives in.

## [0.6.5] - 2026-09-26

### Added

- Present saved board tours or derive stops from groups, with keyboard navigation and optional local PNG/MP4 capture using the same camera path.
- Creation responses report requested and applied sizes, including group fitting, across HTTP, MCP, and batches.
- JSON-render warns when unbound form values would be ignored.

### Fixed

- Workboards use equal-width columns across narrow and wide frames.
- Embedded HTML and JSON-render updates keep the previous frame visible until the replacement is ready.
- Explicitly empty HTML primitive fields omit their sections instead of inserting example content.
- Mermaid diagrams fit overflowing content without enlarging small diagrams; authored sizes and optional natural scrolling are preserved.
- Titlebar clicks select nodes without adding a selection after a drag.
- Detached agents expire promptly, workers roll up under their parent, and camera operations no longer claim writer activity.
- Unchanged and worker sessions do not replace useful receipts or reopen the panel.
- Ghosts finish their rendered settle animation before removal, and tour-only changes create distinct snapshots.

## [0.6.4] - 2026-09-24

### Added

- A bug icon in the left toolbar opens a form for bug reports, feature requests, and general feedback, with a reviewable GitHub issue draft.

### Internal

- Viewport-fit tests cancel pending animations during teardown so they cannot write the next test's nodes.
- Documented JSON-render state and slots, authored-card fitting limits, and bundled MCP skill resources.
- Clarified that the CLI pump skips and acknowledges startup backlog by default; added skill evals for skipping history and explicitly delivering reviewed backlog.

## [0.6.3] - 2026-09-23

### Added

- MCP Skills extension support lets compatible hosts discover bundled skills and read their references, scripts, and assets on demand.
- JSON-render Cards support custom header and footer slots around their body content.

### Changed

- Updated the json-render packages to 0.21.0.

### Fixed

- JSON-render validation preserves initial state, repeat definitions, watchers, and named-slot references instead of dropping them.
- Authored iframe cards remeasure changing content and leave space around neighbors when growing automatically.
- Automatic card fitting waits for human grabs to end, and relocations can be undone.
- Repointing file nodes resolves relative paths against the workspace and rejects unreadable targets without losing the existing content or watcher.
- Bundled installation instructions match the package version, and paint guidance requires visual confirmation in the affected host.

## [0.6.2] - 2026-09-09

### Changed

- Double-left-click opens the board, node, or edge menu; right-button dragging pans with a grabbing-hand cursor, while single-left-click still selects.
- Rename nodes through their action menu instead of double-clicking the title.
- The Session panel starts compact, opens for pending approvals, and closes after they settle unless the user opened it manually.
- Skill guidance distinguishes product-source testing from consumer testing and requested app dimensions from persisted post-mount sizes.

### Fixed

- Focusing a node stays clear of the minimap and command bar instead of being interrupted by server layout or window-size updates.
- Relative file paths resolve against the configured workspace rather than the daemon's process directory.
- Published artifact builds automatically clear a corrupted Parcel cache and retry once; genuine build errors still fail.
- Expanded embedded apps accept their first click reliably during loading in Chromium.
- The extreme resize corner is hittable, and all timeline filter chips fit on one row.
- WebView startup errors now retain the Chrome constructor failure in `lastError`.

### Known limitations

- Native Copilot/WebKit Excalidraw tiles can still appear blank despite a successful paint probe; expand-close remains a workaround, not a confirmed first-render fix.

## [0.6.1] - 2026-09-07

The Bun 1.4.2 upgrade and fixes from the 0.5.1 field reports (Amp orb, Copilot app).
Version 0.6.0 was tagged but not published; this release includes its full changes.

### Breaking

- Bun 1.4.2 or newer is now required. Upgrade Bun before installing this release.

### Internal

- Fresh orbs prepare and cache the pinned toolchain, dependencies, and Chromium during setup.
- CI uses Bun 1.4.2, and browser tests handle delayed transport startup and early iframe input reliably.
- WebView integration tests allow server navigation timeouts and cleanup to complete on slower hosts.
- Installation and skill guidance now explain workspace targeting, managed services, and safe disposable smoke tests.
- Added the September product review and vision documents, including the direction for personal and shared context.

### Fixed

- MCP calls now reject removed or dead fields (such as `dockPosition`) with the same error HTTP returns, instead of silently dropping them.
- `canvas_ax_state { action: "set-presence" }` accepts `contextUsage` over MCP, so agents can report their real token window from any transport.
- Focusing a node (including the automatic focus when an MCP app opens) keeps the whole node clear of the command bar and minimap, zooming out when it would not fit.
- Panning from a node can no longer start a stray text drag that minted webpage nodes from card text; pan now works across the entire node surface.
- Embedded app tiles verify painted pixels, not just a laid-out canvas — a blank Excalidraw surface now fails honestly, keeps its overlay, and offers Retry instead of logging a false `content-verified`.
- The web-artifact bundler recovers from a corrupted Parcel cache in a reused build project (clear and retry cold) instead of failing every later build.
- Idle agents no longer park their cursor pills over the board — a cursor fades out when its agent goes idle and returns the moment it works again.
- On a many-agent board the top bar shows the most active agents plus one census chip with the total (e.g. `+13 · 16 agents`), instead of one chip per agent flooding the bar and pushing the zoom controls over the session panel.

## [0.5.1] - 2026-08-28

Fixes from the 0.5.0 field reports (Amp orb, Copilot app, Codex app).

### Fixed

- Fit now reserves the space under the command bar and minimap, so fitted nodes are never hidden behind the floating UI.
- Embedded app tiles (Excalidraw and other MCP apps) verify that real content rendered before reporting success; a tile that fails to paint keeps its loading overlay and offers a visible Retry — including in the expanded view.
- The Bun SDK's `saveSnapshot()` reuses the existing snapshot for an unchanged board, matching HTTP and MCP.
- `pmx-canvas pump` is listed in `--help`, `pmx-canvas pump --help` prints usage, and the bundled skill documents the pump recipe for agents without an adapter.
- The session timeline's filter row no longer overflows narrow panels.
- Creating or updating a node with the removed `dockPosition` field now returns an error instead of silently ignoring it.

### Changed

- The fit endpoint's `padding` option is measured in screen pixels.

## [0.5.0] - 2026-08-28

The multi-agent workbench release. The canvas becomes a live, shared surface
where several agents and a human can work at once — everyone can see who is
writing where, steer any connected agent, and take the board back when they
need it.


### Breaking

- Node docking is gone. `dockPosition` is removed from node payloads, from
  `canvas_update_node`'s input, and from the SDK's `CanvasNodeState` and node
  updates; the docked HUD pills and the first-run docked status/context widgets
  are retired. Nodes always live on the canvas now — use `position` and
  `pinned`. Old boards load fine and previously docked nodes appear as normal
  nodes. The validator's advisory `hiddenEdgeEndpoints` field went with them.
- Ungrouping now dissolves the group in one undo step: children are released
  (into the enclosing group when nested) and the frame is removed — it no
  longer survives to be deleted separately. A missing group now returns 404,
  and an empty group dissolves instead of erroring. To release children while
  keeping the frame, patch the group with `childIds: []`.
- Approval gates no longer wait forever: an unanswered gate auto-resolves to
  the new `held` status (a non-approval — the action does not proceed) after
  its TTL, default 5 minutes via `PMX_CANVAS_GATE_TTL_MS`; reopen it with
  `POST /api/canvas/ax/approval/:id/reopen`. Consumers switching on gate status
  must handle `held`.
- Broadcast steering is delivered per consumer: marking a broadcast with your
  `consumer` clears it from your queue only, and every other consumer still
  receives it (previously the first mark removed it for everyone — fleets must
  no longer rely on that for dedupe). Unclaimed broadcasts leave the pending
  queue after 15 minutes; addressed steers still wait for their consumer
  indefinitely.
### Highlights

- See who is on the board in real time — every writing agent paints a named,
  colored cursor and a phase, and a top-bar indicator shows external steering
  even for agents that aren't attached.
- Steer any connected agent from the composer: address one by name or broadcast
  to the whole fleet, and `pmx-canvas pump` turns any CLI agent into a steerable
  board citizen.
- Human-wins editing: grab a node and agents are locked out of it until you let
  go, and you can undo an agent's last edit straight from the session panel.
- A redesigned board — tool rail, top bar, session panel, command bar, minimap,
  History drawer, groups, and an expanded node view.
- Unattended approval gates now resolve themselves safely instead of hanging
  forever, and an orchestrator can fence each agent to its own lane.

### Added

- Agent presence: a live view of every agent writing to the board — identity
  color, phase (thinking / working / waiting), a cursor that tracks where it is
  working, and whether a session is attached. Read it at
  `GET /api/canvas/ax/presence` or set it via `canvas_ax_state`
  (`presence` / `set-presence`).
- Human presence and a user-wins edit lock: your cursor is shared with agents,
  and while you are holding a node an agent write to it is refused until you
  release it.
- Addressed steering: the composer picks which connected agent to steer, and a
  broadcast reaches every consumer in the fleet; the steering timeline names the
  agent behind each message.
- `pmx-canvas pump` — a new CLI command that makes any CLI agent (Codex, Amp, a
  script) steerable: it long-polls for steers and runs your command once per
  message. Supports `--consumer`, `--exec`, `--parent`, `--once`, and
  `--backlog`. On Windows the command runs through `cmd.exe` and receives the
  steer on stdin; the `{message}` / `{id}` placeholders are refused there,
  because `cmd.exe` re-parses expanded variables and a steer could inject
  commands.
- Edges can be edited in place — update an edge's label, type, style, or
  animation without deleting and redrawing it (`PATCH /api/canvas/edge/:id`,
  `canvas_edge { action: "update" }`).
- File nodes can be repointed at another file with a patch — content is re-read
  and the watcher rewired, keeping the node's edges, pins, and position
  (`PATCH /api/canvas/node/:id` with `path`).
- Shared undo of agent edits: when an agent's change tops the history stack, a
  fixed "Undo" row appears in the session panel and taking it back posts a
  steering note.
- Unattended-approval policy: an approval gate nobody answers within its TTL
  resolves to `held` (the action does not proceed) instead of hanging; reopen it
  with a fresh clock from the session panel or
  `POST /api/canvas/ax/approval/:id/reopen`.
- Scope fence: an orchestrator can fence each agent to a set of nodes, and
  agent writes outside the fence are refused (403) — the human is never fenced.
- Session receipts that say why a session ended (by you, by the agent, or idle
  timeout), and a History drawer that stops hoarding duplicate snapshots.
- A redesigned board: tool rail with hover labels and shortcuts, top bar,
  command bar, session panel, minimap v2, groups v2, an empty state, a palette,
  a selection bar, a connection banner, and an expanded node view.
- An honest context meter: it shows the agent's real context window when the
  host reports usage, and otherwise a "Pins" estimate of what your pinned
  context would cost.
- In-canvas prompt entry (Shift+F / W / I everywhere), right-click Delete and
  "Remove from ‹frame›" on member cards, and a work-item Assistant filter.
- New environment variables: `PMX_CANVAS_AGENT_SOURCE` (name the agent behind a
  transport), `PMX_CANVAS_CONTEXT_BUDGET_TOKENS` (the Pins-meter ceiling,
  default 32000), and `PMX_CANVAS_GATE_TTL_MS` (approval-gate TTL, default 5 min).

### Changed

- Create and patch now reject the dead `path` (on non-image nodes) and `src`
  (anywhere) fields with a clear 400 instead of silently dropping them and
  leaving an empty node — the canonical field is `content`. The image-node
  `path` alias still works.
- Approval gates report a new `held` outcome (from the unattended-approval
  policy); consumers reading gate status should tolerate it alongside
  `approved` / `rejected`.
- Steering delivery claims can long-poll (`timeoutMs`) so a host that can't be
  woken parks on the claim, and delivery is per-consumer so a broadcast reaches
  the whole fleet without double-delivering.
- Auto-arrange is cluster-aware — each on-board neighborhood packs in place
  instead of being interleaved with the others.
- Saving a snapshot on an unchanged board now returns the existing snapshot (marked `reused`) instead of creating a duplicate — a checkpoint-by-name on an unchanged board keeps the earlier snapshot's name.
- Cancelled work items no longer read as vetoed backlog in the timeline.
- Keyboard shortcuts are platform-aware on Windows keyboards (Ctrl+Y redo,
  AltGr guard, platform-correct labels).
- Humans now draw annotations from the rail's Annotate popover (pen / text /
  eraser) rather than separate toolbar buttons.

### Fixed

- Node headlines stay crisp at high zoom instead of blurring.
- HTML and mermaid surfaces render in embedded hosts that block sub-frame
  requests or use `srcdoc` (Copilot, Codex, Claude panels).
- Open webpage / file / image work on every surface — no flow depends on
  `window.prompt`, which is a silent no-op in embedded browser panes.
- Edges no longer draw as degenerate straight lines — side-tangent bezier
  routing gives them a real bend, and the draw preview no longer jumps.
- A focus glow no longer wraps the whole board when an attention region spans
  everything.
- Card checkboxes survive a human-speed press, expanded-view checkboxes tick,
  and closing a document with Esc no longer wipes it.
- Stale browser tabs self-heal on a dev rebuild instead of faithfully
  reproducing already-fixed bugs.
- Timeline filter hints and selection-bar tooltips render in-flow as styled
  hints (native title tooltips never show in embedded panes), and the filter
  chips fit one row.
- Presence overlay expiry always emits, held gates no longer pin the session
  panel open, and Copilot presence is preserved during steering.

## [0.4.8] - 2026-08-20

### Fixed

- Saving now writes only what actually changed instead of rewriting the whole
  board on every save, so the write cost of dragging one node no longer grows
  with board size ([#22](https://github.com/pskoett/pmx-canvas/issues/22)).
- Saves are now fsynced (`synchronous=FULL`), so an abrupt host crash no longer
  loses the most recent saves — affordable now that saves are incremental.
- Orphaned large-content blobs are removed on shutdown — only when nothing
  else has the canvas open, so a second live process can never lose content —
  and `canvas.db` no longer grows without bound as node content is edited.
- MCP-app tiles now recover from black tiles in embedded hosts that never
  report the page as visible (e.g. the GitHub Copilot panel), and recovery
  logs no longer claim an unverified paint as a success there.

## [0.4.7] - 2026-08-09

### Added

- The flow works without the panel too: materialized step nodes get native
  Start / Done / Blocked controls, and the first step adds Run loop / Stop and
  a steer box. That loop runs server-side, so it survives a browser reload and
  keeps advancing while the tab is closed.
- Two live AX control surfaces you can put on the board: **`ax-board`** (give
  the agent tasks, watch their status change as it works, steer it, and run a
  bounded task loop) and **`ax-flow`** (the same controls drawn as a task flow
  with a loop-back rail, plus a **Materialize to board** button that lays the
  flow out as real nodes joined by edges, each tracking its own status).
- The demo board is a proper showcase now: every node type, every chart type,
  every HTML primitive, a grouped cluster, labelled edges and context pins —
  laid out in labelled bands instead of the old three-group OKR dashboard.
- `GET /api/canvas/file-bytes?nodeId=…` serves a file node's bytes from the
  workspace (used by the inline PDF viewer); paths outside the workspace, or
  reached through a symlink out of it, are refused.
- File nodes now handle more than source code: `.csv` and `.tsv` files render
  as real tables, PDFs render in an embedded viewer, and other binary files
  show a name-and-size placeholder instead of decoded gibberish. Text files
  larger than 2 MB render truncated with a notice rather than being read into
  memory whole.

### Changed

- The mouse wheel now zooms the canvas (trackpad two-finger scrolling still
  pans, and the toolbar +/- buttons and their keyboard shortcuts both zoom
  around the viewport centre).
- The browser honors the server's readability floor, so content-fit never
  shrinks a node back below it.
- `validate` now reports edges whose endpoint node is docked (and therefore
  cannot be drawn) as an advisory `hiddenEdgeEndpoints` list. Like
  `sizeWarnings` it does not fail `ok`, so boards that passed before still
  pass.

### Fixed

- `strictSize` is no longer dropped on file, image and webpage nodes — it used
  to be honored when sizing the node but never stored, so the browser resized
  the node anyway.
- Node chrome no longer crowds out short nodes when you zoom out: the title bar
  used to grow until it took most of a small node and clipped its text away.
- Context nodes no longer dock themselves invisibly: a node you create lands on
  the canvas where you put it, and docking to the HUD column is something you
  ask for. Previously an agent-created context node existed in the API and
  passed validation but never rendered, so edges to it trailed off into empty
  space.
- `fit` now sizes the board to the connected browser window instead of assuming
  1440x900, so fitting no longer leaves nodes clipped on both sides.
- Edges stay legible when you zoom out: strokes, dashes, arrowheads, and labels
  now hold their on-screen size instead of shrinking to invisible hairlines,
  and `references` edges use a higher-contrast colour.
- CLI flag values that begin with a dash now work, so a unified diff starting
  with `--- a/file` can be passed straight to `--content` (and a bare `--` ends
  flag parsing).
- Web-artifact builds now fail fast with a clear message naming the Node.js
  version they need, instead of an opaque package-manager error.

## [0.4.6] - 2026-08-08

### Added

- A `pmx-canvas smoke` command: one-command check that a running canvas works
  in the current environment — server health + workspace, CLI/server version
  skew, MCP initialize handshake, a temporary node create/search/remove
  round-trip, and board validation. JSON report, exit 1 on failure.
- The `/health` endpoint now reports the server's package `version`, so tools
  can detect version skew between a CLI and the daemon it targets.
- The CLI now accepts `--agent-id` on `ax work add/update` and `ax event add`,
  and `--agent-id` / `--target` on `ax steer`; the SDK's work, event, and
  steering methods accept the same identity fields.
- The skill now teaches in-view placement and content sizing: focus or fit
  newly created user-facing nodes, use per-type default sizes, and keep AX
  state reads lean.
- A new `diff` node type: unified diffs render with per-file headers, hunk
  rows, and colored added/removed lines instead of a plain code fence.
- A new `mermaid` node type: flowcharts, sequence and state diagrams render
  client-side from mermaid text — no hosted app needed; Excalidraw remains
  for interactive drawing.
- A live work-item board: `canvas_render { action: "workboard" }` (HTTP
  `POST /api/canvas/workboard`) materializes one board node showing all AX
  work items by status, and it refreshes automatically whenever work items
  change.


### Changed

- **Nodes created with unreadably small explicit sizes are now clamped up to a
  per-type minimum.** A request for e.g. 200x100 now yields a readable
  default-ish size instead; pass `strictSize: true` to keep a genuinely small
  fixed frame. `validate` reports any undersized nodes as advisory size
  warnings. Agents doing their own layout arithmetic should read back the
  created size (or set `strictSize`).
- The README's MCP and Amp orb setup guides now cover portable configs: pin
  the package version in orb setup scripts and avoid hard-coding an absolute
  `PMX_CANVAS_WORKSPACE_ROOT` in committed MCP configs.
- Focus margins are now screen-space and zoom-aware, so a focused node clears
  the floating toolbar at any scale.

### Fixed

- A browser panel left open across a `pmx-canvas` upgrade now reloads itself
  once on reconnect instead of silently running the old client bundle (which
  hid new client behavior such as the auto-ghost minimum dwell).
- A batch that pins nodes now updates the browser's pin state immediately —
  the context menu no longer shows a stale "Pin as context" until reload.
- The MCP stdio server now exits when its client closes the connection instead
  of remaining as an orphaned process.
- Black app tiles in WebKit host panels (e.g. the GitHub Copilot app): hosted
  app frames now boot one at a time, confirm they actually painted via a paint
  probe, and recover automatically when they did not — soft resize, then
  remount, then an explicit Retry button instead of a silent black tile. The
  loading overlay stays up until the paint is confirmed.

## [0.4.5] - 2026-08-07

### Added

- A third bundled skill, `pmx-canvas-orchestration`: the choreography for
  multi-agent orchestration ON a canvas board — the agent host executes, the
  canvas is the shared graph, state, human-steering surface, and audit trail.
  It ships in the package's `skills/`; `pmx-canvas skills sync --yes` refreshes
  installed copies of it like the others (sync never creates a copy — install
  one the way your agent layout expects first).
- Per-agent identity for orchestration: work items, timeline events, and
  steering messages accept an optional `agentId` (who within the host), on
  top of the coarse `source` host label.
- Addressed steering: a steer can carry a `target` agent id — a consumer
  claiming deliveries only sees steers addressed to it or broadcast steers.
- Work-item status now mirrors onto linked canvas nodes automatically (an
  `axWorkStatus` chip on the node), so the board reflects step state without
  double-writing.
- Running as an Amp orb service now binds the portal-assigned `$PORT`
  automatically, so the service command is just `pmx-canvas --no-open` — no
  port flags or `$PORT` interpolation. Honored only when `AMP_ORB` is set, so
  a stray `PORT` in normal shells never changes the default. The README now
  carries the full zero-config orb recipe (setup + services.yaml).
- Auto-ghost: agent mutations that arrive without an explicit `canvas_intent`
  signal now synthesize a short ghost that settles the moment the mutation
  lands, so agent activity is visible even when the caller doesn't signal.
  Auto-ghosts render lighter (dimmer, dotted, no veto) than a deliberate
  signal; human actions in the browser and `canvas_batch` churn never ghost.
  Disable with `PMX_CANVAS_AUTO_INTENT=0`.
- Ghost minimum dwell: a ghost now stays visible for a perceptible floor
  (~0.65s) even when its mutation settles within milliseconds.
- The `amp` AX source label, for Amp host adapters and steering loop
  prevention.

### Changed

- The `volt` theme's accent was retuned from coral to the Amp app's cream
  (`#DFDFC1`).
- Marking an AX delivery is now compare-and-set: `delivered:true` only on the
  actual undelivered→delivered transition, so racing adapters can detect lost
  claims.
- The WebView-automation unavailable error now names the running Bun version
  and clarifies that the canvas itself keeps working — only automation and
  screenshots need Bun >= 1.3.12.

### Fixed

- File nodes are no longer created as content-less slivers: they get a real
  code-preview default size, and untitled file nodes show their filename in
  the title bar instead of a bare "FILE" chip.

## [0.4.4] - 2026-08-06

### Fixed

- Amp orb pages now default straight to the polling transport instead of
  waiting out the 3-second SSE watchdog behind the portal's buffering proxy —
  on slow proxy days that wait could trip the "did not finish booting" modal.
  `?transport=sse` still overrides for diagnosis.
- When the SSE watchdog does fall back to polling mid-boot (non-orb buffering
  proxies), the boot screen now shows "switching to polling" and restarts its
  deadline instead of alarming while the fallback is already recovering.

### Added

- A ninth theme, `volt` — built from the Amp app's real palette (green-tinted
  charcoal neutrals, warm green-white text, coral accent). `ember` stays
  unchanged.
- `pmx-canvas skills sync --yes` refreshes the pmx-canvas skill copies already
  installed in the workspace — whatever agent layout owns them — by comparing
  and replacing whole trees from the installed package; `--check` (or running
  without `--yes`) reports drift and exits 1 without changing anything. A
  directory whose `SKILL.md` identity doesn't match the bundled skill is
  skipped, never replaced, and it never creates a copy where none is
  installed. This automates the sync every release test cycle previously did
  by hand.

## [0.4.3] - 2026-08-05

### Added

- Host-default theming: open the workbench with `?theme=<name>` (or
  `?theme=auto` to follow the host's light/dark appearance) and that panel
  gets its own session-local theme without changing the server-global theme
  other clients see. Picking a theme from the toolbar ends the override. The
  bundled GitHub Copilot extension now opens its panel with `?theme=light`.

### Changed

- The `ember` theme was retuned to its intended look: neutral charcoal
  surfaces, warm off-white text, and a vivid orange-red accent.

### Fixed

- The theme picker and More menus now open anchored to their buttons instead
  of at the toolbar's right edge (0.4.2 report Finding T).
- `POST /api/canvas/theme` now rejects unknown theme names with a 400 error
  instead of silently keeping the previous theme.
- An app node whose live session errors after a stressed reconnect (0.4.2
  report Finding U, e.g. "MCP error -32001") now shows a soft
  degraded-interactivity notice over its still-rendered saved content instead
  of a red error banner.
- Graph, json-render, and app nodes no longer stay blank after a refresh in
  srcdoc mode until scrolled or expanded — inline documents now load eagerly
  (lazy loading only applies in `src` mode, where it defers a real HTTP
  request).
- The npm package's `test` scripts now explain that the test suite is not
  shipped instead of failing with a confusing "no test files" error.

## [0.4.2] - 2026-08-04

### Added

- Five new themes — `midnight`, `sepia`, `arctic`, `ember`, and `forest` —
  alongside `dark`, `light`, and `high-contrast`, selectable from a new theme
  picker in the toolbar, via `--theme=...`, or `PMX_CANVAS_THEME`.
- The toolbar now collapses on narrow screens and mobile into a single compact
  bar with a "⋯" menu holding every secondary action as labeled touch-friendly
  rows, replacing the wrapped two-bar layout.
- Amp orbs are auto-detected: when the server runs with `AMP_ORB` set, the
  embedded canvas skips the (there-unreliable) iframe probe and uses `srcdoc`
  mode directly.

### Changed

- Refreshed the bundled skill's accuracy: tool tables verified against the
  live 22-tool MCP surface, stale composite counts corrected, and the browser
  guidance now documents the toolbar theme picker and the narrow-screen More
  menu.

### Fixed

- HTML surfaces now inline their theme stylesheet instead of linking it, so
  srcdoc-rendered surfaces in nested-iframe hosts render styled instead of
  blank (dark-on-dark).

## [0.4.1] - 2026-08-04

### Added

- Iframe-backed nodes (HTML, graph, json-render, MCP apps) now render inside
  nested-iframe hosts like Amp orb portals: the canvas probes at boot whether
  the embedding context loads iframe `src` URLs at all, and falls back to
  fetching same-origin surfaces and rendering them inline via `srcdoc` when it
  does not. Force a mode with `/workbench?iframe-mode=srcdoc` (or `=src`).

### Fixed

- Ext-app nodes now survive a daemon restart without a full panel reload
  (Finding S): the browser revalidates its frame-document URLs on every
  reconnect and automatically re-mints them against the new server process
  when they have gone stale.
- Best-effort mitigation for residual black ext-app tiles in WebKit host
  panels (Finding N): after an app finishes booting, the canvas briefly nudges
  the iframe's layout size so WebKit must re-rasterize the frame — the same
  mechanism as the manual enlarge-then-close unstick, without the reload. The
  nudge is recorded as `repaint-nudge` in the ext-app recovery trail.

## [0.4.0] - 2026-08-04

### Breaking

- **The `canvas_snapshot` MCP tool is now a composite** with actions `save`,
  `list`, `restore`, `delete`, `gc`, and `diff`, and the 6 deprecated snapshot
  standalones (`canvas_snapshot` save tool, `canvas_list_snapshots`,
  `canvas_restore`, `canvas_delete_snapshot`, `canvas_gc_snapshots`,
  `canvas_diff`) are removed after their deprecated 0.3.x window. The MCP
  surface is now 22 tools: 16 composites + 6 standalones. Arguments are
  unchanged apart from adding the `action` field; the CLI and HTTP snapshot
  surfaces are unaffected.
- Pre-0.2 legacy layouts (`.pmx-canvas/state.json`, `.pmx-canvas.json`, legacy
  snapshot dirs and blob files) are no longer imported on boot. Upgrade
  through a 0.3.x install first if you still have one. `PMX_CANVAS_STATE_FILE`
  remains only as a `.db`-path alias; other values are ignored with a warning.
- HTTP error responses are now JSON envelopes (`{ ok: false, error }`) with
  unchanged status codes, instead of plain text — one error shape across every
  endpoint.

### Added

- The canvas now works behind proxies that buffer streaming responses (e.g.
  Amp orb portals): if the live event stream delivers nothing shortly after
  connecting, the browser switches to a polling transport
  (`GET /api/workbench/poll`) that carries the same events as ordinary JSON
  responses. Force a mode with `/workbench?transport=poll` or `?transport=sse`.
- `crypto.randomUUID` is polyfilled in the browser client, so the canvas also
  boots in embedded pages served outside a secure context.
- `/health` reports persistence health: `persistence.ok` turns false after a
  failed state save (the canvas keeps serving from memory) and true again
  after the next successful save.

### Changed

- The server now falls back to `PMX_CANVAS_PORT` when `--port` and
  `PMX_WEB_CANVAS_PORT` are unset, so one variable can point the client and
  server at the same port.

- `pmx-canvas node update` returns a compact `{ ok, id, position, size,
  updatedFields }` envelope by default; pass `--full` for the complete node
  payload (a no-op ext-app resize previously echoed ~940 KB — 0.3.4 report
  Finding R).

### Fixed

- App documents are made background-transparent so tiles that letterbox at the
  document level show the theme background instead of black. Narrow or tall
  Excalidraw tiles can still show the app's own dark fill below the diagram —
  that part lives inside the hosted app bundle (0.3.4 report Finding Q,
  documented with a sizing workaround in the skill).

## [0.3.4] - 2026-08-03

### Added

- A client component test harness (happy-dom + Testing Library) with the
  first 20 render tests, plus dedicated suites for the semantic watch
  reducer and the canvas schema (46 new tests). Test files are now
  typechecked, and CI fails when total coverage drops below the recorded
  floor.

### Fixed

- App tiles now show a spinner and a "Connecting to <app>..." overlay while an
  app frame boots or recovers, instead of a dark tile body (0.3.3 report: the
  transient black window during automatic recovery).
- Composite tools now name the missing field when a required argument for the
  chosen action is absent, instead of failing deep in the handler or silently
  doing nothing.
- A pending code-graph recompute timer no longer outlives its server across
  start/stop cycles.

### Changed

- The sandboxed-surface AX bridge (the listener that validates and submits
  iframe interactions) is now one shared implementation across html, app, and
  viewer nodes, with the protocol tags defined in a single module. No behavior
  change — this hardens a security boundary that was previously copy-pasted.
- The CLI dispatches every canvas command through the operation registry's
  HTTP invoker instead of hand-written request paths; success output is
  unchanged. One failure-path improvement: a failed `pmx-canvas batch` now
  prints the full result envelope (`ok:false`, `failedIndex`, partial
  `results`, `refs`) on stdout and exits 1, instead of a bare stderr error.

### Docs

- WebView backend preflight: prefer webkit on macOS; the chrome backend can
  show an "Allow remote debugging?" dialog that must be approved promptly, and
  `PMX_CANVAS_WEBVIEW_TIMEOUT_MS` can be raised for slow starts.
- Skill evals: the two file-node eval prompts now reference the bundled
  fixture paths, so a literal eval run works in any workspace.
- Web-artifact builds are documented as POSIX-only (the build pipeline runs
  bash scripts); already-built artifacts render on every platform.
- All `PMX_*` environment variables are documented in
  [`docs/environment.md`](docs/environment.md).

## [0.3.3] - 2026-07-08

### Fixed

- App tiles that load while a WebKit host panel is hidden now retry their
  repaint when the panel becomes visible, instead of staying black until a
  manual expand-and-close (0.3.2 report Finding N; best-effort — the manual
  recovery still applies).
- The WebKit repaint watchdog no longer remount-loops apps that boot without
  sending an initialized handshake.
- `HEAD` requests to graph and json-render surface URLs now answer like `GET`
  instead of returning 404 (Finding O).
- `serve status` now reports the pid actually serving the port and marks a
  stale pid file explicitly, instead of the confusing `running: true,
  pidRunning: false` combination after a host adapter respawn (Finding P).

### Added

- Black-tile diagnostics: the canvas mirrors its app-recovery trail to the
  server; read it at `GET /api/canvas/debug/ext-app-recovery` when reporting a
  rendering issue from a host panel.

## [0.3.2] - 2026-07-08

### Added

- `canvas_batch` supports `edge.remove` (0.3.1 test-report Finding M) — edge
  cleanup no longer needs a separate `canvas_edge` call.
- Global `--port <n>` and `--server-url <url>` CLI flags target a specific
  daemon for one invocation (they override `PMX_CANVAS_PORT` /
  `PMX_CANVAS_URL`). Previously `--port` was silently ignored and the command
  hit the default port; an invalid value is now a hard error.
- CI runs the typecheck and unit suite on Windows and macOS on every push and
  pull request, so platform-specific breakage (like the Windows static-asset
  bug) is caught before release.

### Fixed

- **Windows: the canvas SPA now boots.** Bundle assets (`/canvas/index.js`,
  `/canvas/global.css`) were rejected by a path check that compared Windows
  backslash paths against a forward-slash template, so every asset returned 404
  and the browser showed "PMX Canvas did not finish booting".
- Excalidraw/ext-app tiles that went black on canvas reload in WebKit host
  panels (e.g. the GitHub Copilot app) now auto-recover: present-at-load apps
  are remounted through a serialized, boot-aware queue with a watchdog retry,
  instead of a single fixed-delay repaint that re-collided on multi-app boards.
  Rare stragglers still recover via expand-then-close.
- File and image node titles on Windows now use the file name instead of the
  full backslash path.

### Docs

- The pmx-canvas skill documents the batch op support list, the
  WebView-before-screenshot requirement, the `query` (not `q`) search
  parameter, and the intent TTL + linked-settle pattern for agent turns.

## [0.3.1] - 2026-07-07

### Fixed

- Documented the Ghost Cursor intent HTTP endpoints in `docs/http-api.md`: the
  operation is chosen by method and path (POST signals, PATCH updates, DELETE
  clears/settles/vetoes) — there is no `action` field over raw HTTP; that
  discriminator exists only on the MCP `canvas_intent` composite.
- `DELETE /api/canvas/ax/intent/:id?vetoed=true` now works: the query-string
  form of `vetoed` is coerced to a boolean (literal `true`/`false` only; other
  values are still rejected with 400).
- `serve --daemon` lifecycle is now race- and orphan-free: the pid file is
  created as a lock before the child spawns and records the pid immediately,
  a failed startup kills the child instead of leaving it orphaned, and a
  liveness check guards against recycled pids.
- `serve --daemon` no longer reports "already running" when the port is held
  by a daemon for a different workspace (or another application) — it refuses
  with the owner's workspace named and a hint to pick another port.
- `serve status` no longer deletes a concurrent `serve --daemon`'s in-progress
  spawn lock, closing a race that could otherwise let two daemons start on the
  same port.

### Changed

- The `/api/ext-app/*` endpoints are now served by the operation registry;
  request and response wire shapes are unchanged.
- The AX read endpoints (`ax/work`, `ax/approval`, `ax/review`,
  `ax/elicitation`, `ax/mode`, `ax/command`, `ax/policy`,
  `ax/host-capability`, `ax/context`, `ax/surface-snapshot`),
  `pinned-context`, `code-graph`, `ax/activity`, `ax/interaction`, and
  `PATCH /api/canvas/ax` are likewise registry-served with unchanged wire
  shapes.
- The theme, update, viewport, annotation, and webpage-refresh endpoints are
  also registry-served now; wire shapes unchanged. One edge-case difference:
  a malformed JSON body on the refresh endpoint returns 400 before the
  missing-node 404 check (previously the 404 won).

## [0.3.0] - 2026-07-07

### Breaking

- **MCP tool surface shrinks from 84 to 27.** The 57 deprecated legacy
  single-purpose MCP tools left over from the v0.2 composites migration are
  removed. Each has a direct composite replacement — same operation, new
  entry point:
  - **`canvas_node`**: `canvas_add_node` → `action: "add"`; `canvas_get_node`
    → `action: "get"`; `canvas_update_node` → `action: "update"`;
    `canvas_remove_node` → `action: "remove"`; `canvas_add_html_node` →
    `action: "add"` with `type: "html"`; `canvas_add_html_primitive` →
    `action: "add"` with `type: "html"` + `primitive: "<kind>"`;
    `canvas_refresh_webpage_node` → `action: "update"` with `refresh: true`.
  - **`canvas_render`**: `canvas_describe_schema` → `action:
    "describe-schema"`; `canvas_validate_spec` → `action: "validate"`;
    `canvas_add_json_render_node` → `action: "add-json-render"`;
    `canvas_stream_json_render_node` → `action: "stream-json-render"`;
    `canvas_add_graph_node` → `action: "add-graph"`.
  - **`canvas_edge`**: `canvas_add_edge` → `action: "add"`;
    `canvas_remove_edge` → `action: "remove"`.
  - **`canvas_group`**: `canvas_create_group` → `action: "create"`;
    `canvas_group_nodes` → `action: "add"`; `canvas_ungroup` → `action:
    "ungroup"`.
  - **`canvas_history`**: `canvas_undo` → `action: "undo"`; `canvas_redo` →
    `action: "redo"`.
  - **`canvas_view`**: `canvas_arrange` → `action: "arrange"`;
    `canvas_focus_node` → `action: "focus"`; `canvas_fit_view` → `action:
    "fit"`; `canvas_clear` → `action: "clear"`; `canvas_remove_annotation` →
    `action: "remove-annotation"`.
  - **`canvas_query`**: `canvas_search` → `action: "search"`;
    `canvas_get_layout` → `action: "layout"`; `canvas_validate` → `action:
    "validate"`.
  - **`canvas_app`**: `canvas_open_mcp_app` → `action: "open-mcp-app"`;
    `canvas_add_diagram` → `action: "diagram"`; `canvas_build_web_artifact` →
    `action: "build-artifact"`.
  - **`canvas_webview`**: `canvas_webview_status` → `action: "status"`;
    `canvas_webview_start` → `action: "start"`; `canvas_webview_stop` →
    `action: "stop"`; `canvas_resize` → `action: "resize"`; `canvas_evaluate`
    → `action: "evaluate"`.
  - **`canvas_ax_state`**: `canvas_get_ax` → `action: "get"`;
    `canvas_set_ax_focus` → `action: "set-focus"`; `canvas_set_ax_policy` →
    `action: "set-policy"`; `canvas_report_host_capability` → `action:
    "report-capability"`.
  - **`canvas_ax_work`**: `canvas_add_work_item` → `action: "add"`;
    `canvas_update_work_item` → `action: "update"`;
    `canvas_add_review_annotation` → `action: "annotate"`.
  - **`canvas_ax_gate`**: `canvas_request_approval` → `kind: "approval"`,
    `action: "request"`; `canvas_resolve_approval` → `kind: "approval"`,
    `action: "resolve"`; `canvas_await_approval` → `kind: "approval"`,
    `action: "await"`; `canvas_request_elicitation` → `kind: "elicitation"`,
    `action: "request"`; `canvas_respond_elicitation` → `kind:
    "elicitation"`, `action: "resolve"`; `canvas_await_elicitation` → `kind:
    "elicitation"`, `action: "await"`; `canvas_request_mode` → `kind:
    "mode"`, `action: "request"`; `canvas_resolve_mode` → `kind: "mode"`,
    `action: "resolve"`; `canvas_await_mode` → `kind: "mode"`, `action:
    "await"`.
  - **`canvas_ax_timeline`**: `canvas_get_ax_timeline` → `action: "read"`;
    `canvas_record_ax_event` → `action: "record-event"`; `canvas_add_evidence`
    → `action: "add-evidence"`; `canvas_send_steering` → `action:
    "send-steering"`.
  - **`canvas_ax_delivery`**: `canvas_claim_ax_delivery` → `action: "claim"`;
    `canvas_mark_ax_delivery` → `action: "mark"`.

  The HTTP API, the SDK, and `canvas_batch` are unaffected — these are the
  same underlying operations, only the standalone MCP tool entry points are
  removed. `docs/mcp.md` retains the full migration table for reference.

- **Malformed JSON request bodies now return 400.** Every HTTP API route
  responds `400 { ok: false, error: "Malformed JSON body." }` when a non-empty
  body fails to parse, instead of silently treating it as an empty request.
  Empty bodies are still accepted.

### Deprecated

- The 6 snapshot standalone tools (`canvas_snapshot`, `canvas_list_snapshots`,
  `canvas_restore`, `canvas_delete_snapshot`, `canvas_gc_snapshots`,
  `canvas_diff`) now carry deprecation notices in their tool descriptions and
  fold into a `canvas_snapshot` composite (`action: save|list|restore|delete
  |gc|diff`) in v0.4.

### Removed

- Legacy `ext-app-ext-app-…` double-prefix blob-lookup fallback in
  `findCanvasExtAppNodeId` (`src/server/ext-app-lookup.ts`), scheduled for
  removal since v0.1.4. All ext-app node IDs have carried the single-prefix
  form since then; the primary lookup and the data-scan fallback are
  unaffected.
- The orphaned `dist/client` bundle and the generated web-artifact build
  projects under `.pmx-canvas/artifacts/.web-artifacts/` are no longer
  committed to the repo.

### Fixed

- HTTP `GET /api/canvas/search` now honors the `limit` query parameter
  (previously only the MCP tool applied it).
- The SDK's `setContextPins` emits the same `context-pins-changed` event as
  the HTTP API and MCP tool, instead of a full layout update.
- `canvas_ax_interaction` and `canvas_ingest_activity` return a clean tool
  error instead of an MCP protocol error when they fail.
- The code graph resolves workspace-relative imports against the configured
  workspace root instead of the server process working directory.
- The MCP server now reports the real package version in its handshake
  (read from `package.json`) instead of a stale hard-coded `0.1.0`.

### Docs

- Operation descriptions and field hints no longer route agents to MCP tools
  removed in v0.3.0.

## [0.2.7] - 2026-06-25

### Fixed

- **Ghost Cursor of Intent is no longer hidden behind the welcome card on an empty board (report
  Finding J).** The intent ghost lives inside the zoom/pan world transform (its own stacking
  context), so its high z-index could not lift it above the `.welcome-card`, which is a sibling
  outside the transform. The welcome card is now suppressed while a ghost intent is live
  (`intents.value.size > 0`), so a `canvas_intent` signal on a fresh board is visible immediately;
  the card returns when the intent clears/settles and the board is still empty. Verified by
  screenshot in the WebKit backend.
- **MCP `--mcp` no longer silently splits to (or silently adopts) a wrong workspace — structural
  fix (report Finding I).** The GitHub Copilot adapter spawns `pmx-canvas --mcp` from an incidental
  cwd (e.g. `~/.copilot`); the old code then either split to a hidden fallback port (when the
  preferred port was held) or adopted that incidental cwd as the workspace (when the port was free),
  so writes landed on a canvas the project panel never renders. Now, in `createCanvasAccess`:
  - **Port held by a different-workspace daemon →** the MCP server **attaches** to it (inherits its
    workspace) so writes are visible where the panel renders, instead of splitting.
  - **Free port + incidental launch cwd (`~/.copilot`-shaped) →** it still binds (the agent always
    gets a working canvas) but emits a loud, actionable stderr warning instead of silently adopting
    the cwd; a race-tolerant re-probe first attaches to any daemon that appeared on the port.
  - **`PMX_CANVAS_WORKSPACE_ROOT=<abs project root>`** (new) pins the workspace for both the lookup
    and the bound daemon (`startCanvasServer` honors it), overriding the launch cwd — the deterministic
    host fix. `PMX_CANVAS_ALLOW_WORKSPACE_SPLIT=1` (or a distinct `PMX_CANVAS_PORT`) forces a separate
    canvas. The incidental detector is **positive-signal only** (home dir / dot-child of home), so the
    `mkdtemp` temp dirs the test suite runs from are never misflagged — startup behavior is
    byte-identical for real projects and tests.
  Verified on the real `--mcp` stdio path: port-held → attach (no fallback); incidental + free →
  bind-but-warn (no split); `PMX_CANVAS_WORKSPACE_ROOT` → binds the project root (no warning); real
  project → binds (no warning). Pure `shouldAttachToExistingDaemon` + `looksLikeIncidentalCwd`
  helpers are unit-tested.

### Docs

- **Clarified the `color` contract: renderer color vs persisted metadata (report Finding H).** A
  top-level `color` is a renderer parameter only for `group` (frame accent) and `graph` nodes; on
  `markdown` / `status` / `context` it is dropped, and while an arbitrary `data.color` posted under
  `data` persists like any `data.*` metadata, it is not read as a render color for basic node types.
  The reference now states this renderer-vs-storage distinction so docs/schema/runtime agree.
- **Made the WebView automation timeout error actionable (report Finding G).** The chrome backend is
  known-flaky on some hosts (Bun.WebView), reproduced in both the Copilot and Codex hosts; the webkit
  backend (the macOS default) works. The timeout error now points to `start --backend webkit` and the
  already-configurable `PMX_CANVAS_WEBVIEW_TIMEOUT_MS` instead of a dead-end "may be unavailable".
  Not a PMX regression — no canvas source touches the WebView/automation path.

## [0.2.6] - 2026-06-25

### Fixed

- **WebKit ext-app black tile — single-app cold hydration now repaints (report Finding F, 0.2.5
  reopened).** Reproduced locally for the first time in Bun's headless `webkit` WebView (A/B/A:
  a node painted live, then black after a `webview stop`/`start` so it was present at cold load).
  The mcp-app shell loads blank and the app draws its content *after* load (over the bridge); under
  a cold-hydration burst WebKit fails to composite that late draw, so the layer stays black (clean
  in Blink, and clean for a node created live into an idle panel). A parent-side transform/src nudge
  does not repair a black layer — only a full remount (new iframe + bridge re-init, what expand+close
  does) does, and only when it lands in an idle moment. Replaced the 0.2.4 fire-on-mount remount with
  a post-boot (`ready` for empty apps, `done` after replayed tool output for restored apps),
  **serialized** WebKit-only remount so each ext-app repaints into a progressively-quieter panel,
  with the one-shot timer cleared only on unmount. This reliably repaints a **single**
  present-at-load ext-app (verified by screenshot). A board with **several** ext-apps present at
  WebKit panel-load can still black out (the simultaneous compositing burst is a host limit) —
  expand-then-close or Chrome remains the fallback, and the skill caveat states this accurately.
  Strict no-op in Blink/Gecko
  (Chrome/Codex/Playwright unaffected). (The `.mcp-app-frame` GPU-layer class was evaluated and
  rejected: its `translateZ(0)` stacking context breaks the AX emit→ack round-trip in the expanded
  ext-app overlay.)

### Docs

- **Aligned the `color` contract to the runtime (report Finding H, 0.2.5).** `color` is honored only
  on **group** (frame accent) and **graph** nodes; a top-level `color` on `markdown` / `status` /
  `context` is ignored over both HTTP and CLI. The reference no longer implies basic nodes take a
  `color` param — their meaning comes from node type/value (a `status` node color-codes from its
  content). Group the nodes and color the group to tint a region.
- **Added an MCP wrong-workspace-split caveat to Workspace Safety (report Finding I).** An
  `pmx-canvas --mcp` server binds a fallback port adopting its own launch `cwd` as the workspace if
  its preferred port is taken by another workspace, so its writes land on a daemon the panel never
  renders. Verify the MCP server's workspace before trusting its state; pin `cwd=<project>` or
  `PMX_CANVAS_PORT`, or prefer the CLI's query/mutation commands (which never spawn a server) for
  automation loops.
- **Finding G (chrome WebView `start` timeout) is environment-specific, not a 0.2.5 regression.** No
  0.2.5 source touched the WebView/automation path; the chrome backend starts cleanly locally and in
  the Codex retest. It timed out only in the Copilot-hosted pass — track as a host/environment issue.

## [0.2.5] - 2026-06-24

### Fixed

- **A vetoed-via-`update` intent now blocks its linked settle (report #C, 0.2.4).**
  `canvas_intent { action: "update", vetoed: true }` dissolved the ghost visually but did not
  record the veto, so a subsequently linked `canvas_node` settle still landed — only
  `action: "clear"` was authoritative. `IntentRegistry.update` now treats `vetoed: true` as a veto
  (poisons the intent id + emits the `ax-intent-clear` dissolve), so a later linked commit is
  rejected with `Intent "<id>" was vetoed`, matching `clear { vetoed: true }`. Applies across
  HTTP, MCP (`canvas_intent`), and the SDK (`updateIntent`); `vetoed` is now an advertised field
  on the update op.
- **Mitigated the WebKit ext-app black-tile paint race on board load (report Finding F, 0.2.4).**
  A hosted ext-app (Excalidraw) node already on the board when a WebKit host panel loads (e.g. the
  GitHub Copilot app's WKWebView) could come up as a black tile — a host paint race on the
  doubly-nested iframe, healthy server-side, clean in Chrome / the Codex browser / on live-created
  nodes. `ExtAppFrame` now forces one iframe remount on mount **only under a WebKit-only host**
  (Safari/WKWebView; Blink — Chrome/Edge/Codex — and Gecko are a strict no-op), replicating the
  deterministic expand+close recovery so present-at-load nodes repaint without manual interaction.
  Expand-then-close or a normal browser remains the fallback; the durable fix is upstream in the
  host panel.

### Docs

- **Corrected the `canvas_webview status` field names in the reference (report Finding D, 0.2.4).**
  The status response is `{ supported, active, headlessOnly, url, backend, width, height,
  dataStoreDir, startedAt, lastError }` — the viewport size is `width` / `height`, not
  `viewportWidth` / `viewportHeight`.
- **Added a WebKit ext-app black-tile host caveat to the skill** so agents don't misdiagnose a
  healthy app session as a broken node (Finding F).

## [0.2.4] - 2026-06-24

### Fixed

- **`canvas_ax_delivery` claim can surface the newest steering first (report #68).** The
  delivery claim (`canvas_claim_ax_delivery` / `GET /api/canvas/ax/delivery/pending` / CLI
  `ax delivery list`) defaults to oldest-first FIFO for ordered processing, but on a
  long-lived board with stale undelivered steering an agent claiming with a small `limit`
  could process old leftovers and miss the human's latest in-canvas action. A new `order`
  parameter (`"oldest"` default, `"newest"`) lets an adapter claim newest-first so a fresh
  browser-originated steer is never buried behind the backlog. Additive — the default FIFO
  order, wire shape, and the compact `canvas://ax-context` newest-first lead block are all
  unchanged.
- **CLI `ax` commands honor `--source` (report #69).** `pmx-canvas ax focus … --source codex`
  (and the other `ax` subcommands that record a source — `steer`, `event add`, `interaction`,
  `work`, `approval`, `review`, `evidence`, `elicitation`, `mode`, `command`, `policy`) now
  persist the given source instead of always recording `cli`, so an adapterless agent using
  the CLI as a fallback transport attributes its actions correctly (keeping AX loop-safety
  accurate). The flag defaults to `cli` when omitted — unchanged for existing usage.

### Docs

- **Ghost Cursor skill guidance: default-on, with concrete use/skip + settle scope.** The
  bundled `pmx-canvas` skill now frames proactive `canvas_intent` signalling as the default
  before meaningful spatial mutations, with explicit use-vs-skip lists and a one-ghost-per-
  human-meaningful-move rule for batches. It also documents that linked settle is scoped to
  node / edge / group mutations — `canvas_app` (diagram / mcp-app) and `canvas_webview`
  reject an `intentId` (HTTP 400), so signal a ghost, then clear it and open without one.

## [0.2.3] - 2026-06-23

### Fixed

- **`canvas_webview` `start` now returns parseable JSON on failure (report #66).** A start
  failure (e.g. the Bun.WebView startup timeout in a headless host) surfaced the bare error
  message as the MCP tool text, so a client expecting JSON choked with
  `Unexpected token 'T', "Timed out "... is not valid JSON`. The failure path now returns
  `{ ok:false, error, webview }` (still flagged `isError:true`), so callers can reliably
  distinguish a failure/timeout from valid content.
  The composite and the legacy `canvas_webview_start` share the fix.
- **Expanded ext-app clicks now wait for bridge readiness.** The iframe no longer accepts input
  while reconnecting, preventing the first interaction from being lost during a frame remount.

### Docs

- **Documented #67 (standalone graph/json-render live-resize) as a host-browser limitation.** The
  `display=site` chart reflows correctly on a live window resize in a normal browser (added an
  e2e regression that resizes a loaded standalone surface in both directions and asserts the SVG
  tracks the viewport with no horizontal overflow). The report's stale-until-reload behavior was
  observed only in the Codex single-tab in-app browser, which does not deliver live-resize events
  to the page (both width *and* height froze) — no canvas code can supply a resize signal the host
  never sends. Skill **Known Limitations** + the Open-as-Site reference now recommend a system
  browser for separate full-page viewing.
- **Skill eval suite 15 → 17, plus fixtures and a portability fix (report skill-audit addendum).**
  Added a Ghost Cursor eval (`canvas_intent` signal → linked-settle → veto rejection) and a
  standalone-surface eval (`display=site` URL, ext-app-not-open-as-site, host-resize caveat).
  Bundled real fixture source files under `evals/fixtures/` for the investigation-board and
  code-exploration evals (which referenced files that did not exist, so a real run failed on
  missing fixtures rather than skill quality), and relaxed the pinned-context eval to accept the
  host-equivalent read path (`canvas_ax_state` / HTTP) like the context-pin eval.

## [0.2.2] - 2026-06-22

### Added

- **Ghost Cursor of Intent — a pre-commit presence layer.** An agent can announce the
  spatial move it is *about* to make, so the canvas paints a faint, dashed "ghost"
  placeholder *before* the real mutation lands — modeled on a multiplayer cursor
  (ephemeral presence, never canvas state). An intent describes one of five moves
  (`create` / `move` / `connect` / `remove` / `edit`) at a spatial anchor, with an
  optional `label`, `reason` (why the agent wants it), `confidence` (0–1, drives ghost
  opacity), and `seq` (staged-batch ordering). The human watching the browser can
  **veto** a forming ghost (✕ on the ghost or Esc while hovered) before it happens — a
  veto dissolves the ghost, queues a steering message back to the agent, and *poisons
  that intent id* so the linked mutation is rejected. When the agent runs the real
  mutation **linked** to the intent (by passing the returned `intent.id` as
  `intentId`), the ghost **settles** into the real node automatically. Ghosts are never
  persisted, never snapshotted, never in `canvas_get_layout`; they auto-expire (~8 s
  default, 60 s max) and are count-capped (12 live, oldest evicted).
  - **New MCP tool `canvas_intent`** (composite-only): `signal` (register/replace an
    intent → `{ ok, intent }`), `update` (patch a live intent + reset its TTL), `clear`
    (dissolve a ghost; `vetoed:true` for a human veto, `settledNodeId` to morph it into a
    real node). The public MCP surface grows from 83 to 84 tools (15 composites).
  - **New optional `intentId`** on the mutation tools/ops (`canvas_node`, `canvas_edge`,
    `canvas_group`, `canvas_render`) and the matching SDK methods — passing it links the
    mutation to a live ghost so it settles on success and is rejected if vetoed/expired.
    Omitting it (every prior caller) is byte-identical to before.
  - **New HTTP routes** `POST /api/canvas/ax/intent`, `PATCH`/`DELETE
    /api/canvas/ax/intent/:id`; **new SSE frames** `ax-intent` / `ax-intent-clear`
    (replayed to reconnecting browsers); **new SDK methods** `signalIntent` /
    `updateIntent` / `clearIntent`. Purely additive — no existing behavior changes.

### Fixed

- **Daemon status reports its workspace identity.** `pmx-canvas serve status` now returns the
  canonical `workspace` from the live `/health` response, so agents can safely verify that a
  responsive listener belongs to the intended project before mutating its board.
- **Status nodes can be removed (report #64).** Status nodes now show the standard ×
  remove control in their title bar (and a "Close" context-menu item) like every other
  node type, with the same undo/history behavior — they were previously the only node
  type with no removal control, so temporary/test status nodes accumulated with no way
  to dismiss them from the node UI.
- **Right-click "Pin" now pins to the agent context set (report #63).** The node
  context menu offered the niche arrange-lock as the obvious "Pin"/"Unpin" item while
  the primary human→agent context pin was buried under "Add to context", so clicking
  "Pin" appeared to do nothing. The menu now lists **"Pin as context" / "Unpin from
  context"** first (matching the SelectionBar wording; drives the context count +
  indicator), and the arrange-lock item is renamed **"Lock position (no auto-arrange)"**
  and now persists like other layout mutations.
- **Hosted MCP-app nodes no longer offer a broken "Open as site" (report #61).** A
  hosted ext-app (e.g. Excalidraw) is a live MCP-app shell that only renders with the
  in-canvas AppBridge host; opening it as a standalone browser tab produced
  `MCP error -32601: Method not found`. Such apps are no longer openable as a PMX site
  (the control is hidden and the surface route returns a clean 404) — open them
  externally through their own app, or view them in the canvas. Bundled web-artifacts
  and url-backed viewers still open as a site.
- **Expanded MCP-app nodes no longer clip text (report #62).** The expand/collapse
  host-context update measured the iframe synchronously, before the expanded overlay had
  laid out, so an app like Excalidraw reflowed bound text against the stale inline size
  and clipped the start of labels. The measurement + host-context send now wait for
  layout (double rAF, mirroring the post-ready nudge) so the app gets the real expanded
  dimensions.
- **Graph / json-render "Open as site" fills the browser viewport (report #65).** The
  standalone viewer reused the in-canvas card height, so a graph opened as a site sat in
  a shallow band at the top of a large window. The "Open as site" surface now serves the
  viewer in a `display=site` mode that fills the viewport (flex `100dvh`, chart height
  measured from the full window, resize-responsive) — distinct from the in-canvas
  content-fit grow and the expanded-overlay fill, neither of which changes.

### Docs

- **Bundled skill audit fixes (skill-audit 2026-06-22).** `skills/pmx-canvas/SKILL.md`:
  added a mandatory **workspace-identity preflight** (read `/health`, match
  `workspace`, treat `responsive:true`+`pidRunning:false` as a stale listener,
  isolate with an explicit `--port`) so an agent never mutates another project's canvas
  via a leftover port-4313 daemon; a short **Quick Operating Path** front-door; corrected
  the **MCP composite map to the current 15** (added `canvas_app` + `canvas_webview`,
  `canvas_query validate`, `canvas_node`-creates-html/primitive) and reclassified the
  folded standalones as deprecated→composite (removed in v0.3); and a **Known limitations
  & host differences** section reflecting the #61–#65 fixes plus the remaining Codex
  sandboxed-iframe automation limit. The eval suite grew from 7 to 15 cases (workspace
  mismatch, current composites, board extension, verified pinning, status cleanup, AX
  control surface, AX delivery, final cleanup/validate). The top-level skill is now a
  224-line operational guide; the complete long-form manual lives in
  `references/full-reference.md`.

## [0.2.1] - 2026-06-17

### Fixed

- **Compact AX context surfaces the NEWEST steering first (report #57).** The
  `delivery.pendingSteering` lead block on `GET /api/canvas/ax/context` /
  `canvas://ax-context` returned the OLDEST 10 undelivered steers, so on a long-lived
  board a fresh steer was buried behind old unacked ones and never appeared in the
  compact block. It now returns the **newest** undelivered steering first (capped at
  10), so a fresh steer is always visible. The FIFO claim/ack delivery queue
  (`/api/canvas/ax/delivery/pending`, `canvas_ax_delivery { action: "claim" }`) is
  unchanged — still oldest-first for ordered processing.

### Added

- **AX context delivery backlog counts (report #57).** `delivery` now includes
  `totalPending` (undelivered steering for the consumer, loop-safe) and `omittedPending`
  (`= totalPending − pendingSteering.length`), so an agent can tell the compact block
  omitted a backlog and drain the full FIFO queue when `omittedPending > 0`. Additive,
  non-breaking.
- **Blessed AX HTML Control Surface recipe (report #60).** New
  `skills/pmx-canvas/references/ax-html-control-surface.md` (linked from `SKILL.md`): a
  copy-paste-safe template (awaited `emit` + live ack display + `pmx-ax-update`
  reflection) plus the three footguns that make a hand-rolled AX node look inert — the
  sandboxed opaque-origin iframe throws on `localStorage`/`sessionStorage`/cookies,
  `emit` must be awaited, and `ax.steer` is recorded (queued), not delivered.

### Docs

- **Canvas-origin steering does not wake the active agent by itself (report #59).** The
  host-adapter contract, `SKILL.md`, and the GitHub Copilot adapter reference now state
  plainly that a browser-origin `ax.steer` (and its `ok:true` emit ack) is *queued*, not
  pushed into the live session; the wake is host-adapter-owned (drain
  `canvas_ax_delivery { action: "claim" }` → native send → `mark`), and a steering button
  must be labeled "queued for the agent's next turn." Adapters should read steering from
  the compact `delivery.pendingSteering` block, not `timeline.pendingSteering`.

## [0.2.0] - 2026-06-16

### Breaking

Per [`docs/api-stability.md`](docs/api-stability.md), v0.2.0 is the first minor
allowed to change public-surface behavior, and every such change is collected here.
All are **cross-surface unifications** — a surface that silently diverged from the
others is brought into line, never a new restriction invented for this release. The
detailed per-slice rationale is under **Changed**. MCP tool *names* + input *schemas*,
HTTP routes + documented success shapes, and CLI flags are all unchanged (frozen by
`tests/unit/mcp-tool-freeze.test.ts`).

- **SDK `PmxCanvas.removeNode(id)` now throws `Node "<id>" not found.` on an unknown
  id** instead of silently succeeding — matching the HTTP `DELETE` (already 404) and
  local MCP `canvas_remove_node`. Idempotent-delete callers must guard or catch.
- **Local (in-process) MCP error surfacing now matches HTTP for missing targets:**
  `canvas_remove_node`, `canvas_remove_edge`, `canvas_create_group` (missing child ids),
  `canvas_focus_node`, and `canvas_ungroup` now return an MCP error result (were silent
  success / a different message).
- **MCP `*_resolve` / `*_respond` / `update_work_item` / review `update` /
  `invoke_command` now return an `isError` result** (not a success-shaped
  `{ ok:false, <item>:null }`) when the target is missing, already resolved, or an
  unknown command. Success shapes are unchanged.
- **AX blocking-gate await over a *remote* MCP transport** surfaces a missing gate as an
  `isError` rather than `{ <gate>:null }` (the in-process path is unchanged). The HTTP
  single-gate read keeps its 404 status but its missing-gate body changed to
  `{ ok:false, <gate>:null, pending:false }`, and it no longer aborts the long-poll on
  client disconnect (it runs to its ≤120 s timeout).
- **`canvas_batch` entries now inherit each operation's validation** (they dispatch
  through the same registry op as the standalone tools): a `node.add` with no `type`
  fails the batch (was a silent markdown node), an empty-name `snapshot.save` fails the
  batch (was `ok:true`), and `node.add type:"html-primitive"` now succeeds (was a
  batch-only rejection). A batched `node.update` now applies the full HTTP superset
  (webpage `refresh`, top-level `html`, group `children`). The
  `{ ok, results, refs, failedIndex?, error? }` envelope itself is unchanged.

### Added

- **AX state isolated into `AxStateManager` (plan-007 Slice A).** The canvas-bound
  AX state, its mutators/readers, and the timeline-direct ops moved out of the
  2,498-line `CanvasStateManager` into `src/server/ax-state-manager.ts`;
  `CanvasStateManager` delegates, so the public surface (SDK/HTTP/MCP) is
  unchanged. The three-partition snapshot-vs-audit contract is now documented
  authoritatively in `docs/ax-state-contract.md`.

- **Composite MCP tools (plan-006 MCP tool consolidation, wave 1).** Seven
  action-discriminated tools fold the single-purpose tools behind a clear
  `action` enum: `canvas_node` (add/get/update/remove), `canvas_render`
  (describe-schema/validate/add-json-render/stream-json-render/add-graph),
  `canvas_edge` (add/remove), `canvas_group` (create/add/ungroup),
  `canvas_history` (undo/redo), `canvas_view` (arrange/focus/fit/clear), and
  `canvas_query` (search/layout). Each action dispatches to the same registered
  operation as its standalone tool — reusing that op's input mapping and result
  formatting — so behavior is byte-identical (proven by
  `tests/unit/mcp-composites.test.ts`). Additive: the legacy single-purpose
  tools keep working and are removed in v0.3 per `docs/api-stability.md`. The
  public MCP surface grows from 69 to 76 tools (deliberate; see
  `tests/unit/mcp-tool-freeze.test.ts`). Composites/actions whose targets are
  not yet registry-backed (`canvas_snapshot`, and the `refresh` /
  `add-primitive` / `remove-annotation` / board-validation actions) land in later
  waves as the AX / side-channel registry slices complete.

- **AX composite MCP tools (plan-006 MCP tool consolidation, wave 2 / plan-007
  Slice C).** Five action-discriminated tools fold the 22 legacy AX tools behind
  clear enums: `canvas_ax_state` (get/set-focus/set-policy/report-capability),
  `canvas_ax_work` (add/update/annotate), `canvas_ax_timeline`
  (read/record-event/add-evidence/send-steering), `canvas_ax_delivery`
  (claim/mark), and `canvas_ax_gate` — which folds **9 gate tools into 1** via two
  discriminators `{ kind: approval|elicitation|mode, action: request|resolve|await }`
  so the request/resolve/await lifecycle finally reads as one tool. Each action
  dispatches to the same registered AX operation as its standalone tool — reusing
  that op's input mapping and result formatting — so behavior is byte-identical
  (proven by `tests/unit/mcp-composites.test.ts`). `canvas_ax_interaction`,
  `canvas_ingest_activity`, and `canvas_invoke_command` deliberately stay
  standalone (trust-boundary / firehose / execution-intent tools). Additive: the
  legacy AX tools keep working and are removed in v0.3 per `docs/api-stability.md`.
  The public MCP surface grows from 76 to 81 tools (deliberate; see
  `tests/unit/mcp-tool-freeze.test.ts`).

- **`canvas_webview` composite + the 5 webview ops migrated to the operation
  registry via runner injection (plan-008 Wave 3).** The five browser-automation
  tools (`canvas_webview_status`, `canvas_webview_start`, `canvas_webview_stop`,
  `canvas_resize`, `canvas_evaluate`) are now defined once in
  `src/server/operations/ops/webview.ts` and shared by HTTP, MCP, and the SDK.
  The Bun.WebView machinery lives in `server.ts` (which `operations/` must not
  import), so the runner is **injected** — `src/server/operations/webview-runner.ts`
  declares a `WebviewRunner` interface + `setWebviewRunner`/`getWebviewRunner`,
  and `server.ts` wires the real automation functions at module load, exactly
  mirroring the `setOperationEventEmitter` SSE-emitter injection. The new
  `canvas_webview` composite folds the five tools behind a `status` / `start` /
  `stop` / `resize` / `evaluate` action enum; each action dispatches to the same
  op, so behavior is byte-identical (proven by `tests/unit/mcp-composites.test.ts`).
  Wire shapes, MCP result shapes, and the `canvas_evaluate` arbitrary-eval trust
  posture are unchanged. `canvas_screenshot` is deliberately **not** folded — it
  returns a binary image payload the registry JSON wire shape does not model — and
  stays a standalone hand-written tool (its `POST /api/workbench/webview/screenshot`
  route also stays hand-written). The public MCP surface grows from 81 to 82 tools
  (deliberate; see `tests/unit/mcp-tool-freeze.test.ts`).

- **`canvas_app` composite + the 3 external / built-content tools migrated to the
  operation registry (plan-008 Wave 4).** `canvas_open_mcp_app`,
  `canvas_add_diagram`, and `canvas_build_web_artifact` are now defined once in
  `src/server/operations/ops/app.ts` (ops `mcpapp.open`, `diagram.open`,
  `webartifact.build`) and shared by HTTP, MCP, and the SDK. They were previously
  deferred as "poor fits" (stateful external session + custom SSE; long-running
  build), but they migrate cleanly: `executeOperation` is async (the long-running
  build fits — the "long-running" caveat is about MCP-client timeouts, not registry
  fit), and their runtimes are server-independent **domain modules**
  (`mcp-app-runtime.ts`, `diagram-presets.ts`, `web-artifacts.ts`), not `server.ts`
  — so the op handlers call them directly, no runner injection. To keep
  `web-artifacts.ts` server-independent its one `emitPrimaryWorkbenchEvent` call
  was switched to the already-injected `emitCanvasLayoutUpdate` (canvas-operations'
  `setCanvasLayoutUpdateEmitter`, wired by `server.ts`). The three ops are
  `mutates:false`: `mcpapp.open` / `diagram.open` emit `ext-app-open` +
  `ext-app-result` via `ctx.emit` (byte-identical to the legacy events, fired
  once); `webartifact.build`'s node creation emits its own `canvas-layout-update`
  from inside `web-artifacts.ts`. The new `canvas_app` composite folds the three
  behind an `open-mcp-app` / `diagram` / `build-artifact` action enum; each action
  dispatches to the same op, so behavior is byte-identical (proven by
  `tests/unit/mcp-composites.test.ts`). Wire shapes and MCP result shapes are
  unchanged. The public MCP surface grows from 82 to 83 tools (deliberate; see
  `tests/unit/mcp-tool-freeze.test.ts`).

### Changed

- **Board validation and annotation removal migrated to the operation registry
  (plan-008 Wave 1).** `canvas_validate` (board validation, a pure read) and
  `canvas_remove_annotation` (DELETE-by-id) are now defined once in
  `src/server/operations/ops/validate.ts` and
  `src/server/operations/ops/annotation.ts`, shared by HTTP, MCP, and the CLI
  (legacy hand-written handlers + routes + MCP tool blocks + the orphaned
  `CanvasAccess.validate` / `CanvasAccess.removeAnnotation` methods deleted; the
  SDK `PmxCanvas.validate()` / `removeAnnotation()` stay public). Tool names,
  HTTP routes (`GET /api/canvas/validate`, `DELETE /api/canvas/annotation/:id`),
  the 404 denial body, MCP result shapes, and the `canvas-layout-update` SSE
  frame are unchanged. Two new composite actions land additively:
  `canvas_query` gains `validate` (→ `validate.get`) and `canvas_view` gains
  `remove-annotation` (→ `annotation.remove`).

- **Batch migrated to the `canvas.batch` registry meta-op (plan-008 Wave 2 —
  the last and highest-risk registry slice).** `canvas_batch` now dispatches
  each entry through the shared `executeOperation` path (defined once in
  `src/server/operations/ops/batch.ts`) instead of a hand-written ~290-line
  switch in `canvas-operations.ts`, which is deleted along with its
  `resolveBatchRefs` / `serializeCreatedNode` helpers, the
  `handleCanvasBatch` HTTP handler + route, and the standalone `canvas_batch`
  MCP tool block. `executeOperation` gained an internal, depth-counted
  emit-suppression (`runWithSuppressedEmits`) so the meta-op runs every entry
  with per-entry SSE frames suppressed and then emits exactly ONE final
  `canvas-layout-update` — preserving the single-final-frame behavior. The
  `canvas_batch` tool name, the `{ operations:[...] }` and bare-`[...]` body
  shapes, per-entry result shapes, and the `{ ok, results, refs, failedIndex?,
  error? }` envelope are unchanged; per-entry ops record their own undo/redo
  history as before. The SDK `PmxCanvas.runBatch` stays public and delegates to
  the meta-op.

- **Deleting a node no longer silently re-anchors AX work (plan-007 Slice A).**
  Node deletion already re-normalized canvas-bound AX state (work items / approval
  gates / elicitations / mode requests keep the item but lose the dangling node
  ref; node-anchored review annotations are dropped) — but did so silently. It now
  records exactly one auditable timeline event (`kind:'note'`, `source:'system'`,
  `data.systemEvent:'ax-node-orphan'`) naming what was re-anchored/removed, so the
  human and a resuming agent can see the change. The note is append-only (not
  rolled back on undo, not duplicated on redo). See `docs/ax-state-contract.md`.

- **AX state ops migrated to the operation registry (plan-007 Slice B, wave 1).**
  `canvas_get_ax`, `canvas_set_ax_focus`, `canvas_set_ax_policy`, and
  `canvas_report_host_capability` are now defined once in
  `src/server/operations/ops/ax-state.ts` and shared by HTTP, MCP, and the SDK
  (legacy hand-written handlers + tools + CanvasAccess methods deleted). Tool
  names, MCP result shapes, SSE frames (`ax-state-changed`), and `source`
  defaulting are unchanged. One deliberate HTTP expansion: `GET /api/canvas/ax`
  now returns `{ ok, state, host, context }` (previously `{ ok, state }`) — the
  registry serves one wire body that the remote-MCP invoker also consumes, so the
  `canvas_get_ax` aggregate is preserved across local and remote MCP. Additive;
  existing clients that read `state` are unaffected.

- **AX work / review / gate ops migrated to the operation registry (plan-007
  Slice B, wave 2).** `canvas_add_work_item`, `canvas_update_work_item`,
  `canvas_add_review_annotation`, `canvas_request_approval`,
  `canvas_resolve_approval`, `canvas_request_elicitation`,
  `canvas_respond_elicitation`, `canvas_request_mode`, `canvas_resolve_mode`
  (plus the HTTP-only review-annotation update) are now defined once in
  `src/server/operations/ops/ax-work.ts` (legacy handlers + tools + CanvasAccess
  methods deleted). Tool names, success wire shapes, denial bodies (and their
  404/400 status codes), SSE frames, and `source` defaulting are unchanged.
  Cross-surface unification (same class as plan-005 slices 1–4): the
  `update`/`resolve`/`respond` MCP tools previously returned a success-shaped
  `{ ok:false, <item>:null }` on a missing/already-resolved target; they now
  surface the HTTP 404 as an MCP `isError` result with the same message —
  success shapes are unchanged.

- **AX timeline / delivery / command ops migrated to the operation registry
  (plan-007 Slice B, wave 3).** `canvas_record_ax_event`, `canvas_add_evidence`,
  `canvas_send_steering`, `canvas_get_ax_timeline`, `canvas_claim_ax_delivery`,
  `canvas_mark_ax_delivery`, and `canvas_invoke_command` are now defined once in
  `src/server/operations/ops/ax-timeline.ts` (legacy handlers + tools +
  CanvasAccess methods deleted). Tool names, success wire shapes (`{ ok, event }`,
  `{ ok, evidence }`, `{ ok, steering }`, the timeline aggregate, `{ ok, delivered }`),
  the timeline SSE frame (`ax-event-created`, distinct from the wave-1/2
  `ax-state-changed`), the `delivery.mark` `{ steeringDelivered }` frame (emitted
  only when a message is actually marked), the loop-safe consumer scoping of
  `canvas_claim_ax_delivery` (steering + `pendingActivity` both filtered), the
  command allowlist (unknown name → 400 `Unknown command "…"`), and `source`
  defaulting are unchanged. Two deliberate unifications: (1) `GET
  /api/canvas/ax/delivery/pending` now returns `{ ok, pending, pendingActivity }`
  (previously `{ ok, pending }`) so the one wire body matches the
  `canvas_claim_ax_delivery` aggregate across local and remote MCP — additive,
  existing clients reading `pending` are unaffected; (2) `canvas_invoke_command`
  on an unknown name previously returned a success-shaped `{ ok:false, event:null }`
  over MCP and now surfaces the HTTP 400 as an MCP `isError` (same class as the
  wave-2 resolve/respond unification). The legacy `GET /api/canvas/ax/command`
  registry list, `canvas_ingest_activity`, and `canvas_ax_interaction` remain on
  the standalone surface (deferred to later waves).

- **AX long-poll gate reads migrated to the operation registry (plan-007 Slice
  B, wave 4).** `canvas_await_approval`, `canvas_await_elicitation`, and
  `canvas_await_mode` (the report primitive D "gates that actually gate" reads,
  HTTP `GET /api/canvas/ax/{approval,elicitation,mode}/:id`) are now defined once
  in `src/server/operations/ops/ax-await.ts` (legacy MCP tools, HTTP single-read
  handlers, and the orphaned CanvasAccess `await*` methods deleted; the public
  SDK `PmxCanvas.await*` methods stay). The async handler performs the wait via
  `waitForAxResolution` (`status !== 'pending'` resolution predicate for all
  three, matching the legacy HTTP + SDK). `timeoutMs` is normalized to one field
  the handler reads: HTTP parses `?waitMs` (absent/non-positive ⇒ 0 = immediate
  read), MCP defaults an omitted `timeoutMs` to 30000; both clamp to
  [0, 120000]. Tool names, the `{ <gate>, pending }` success shapes, and the
  HTTP 404 status on a missing gate are unchanged. Two documented behavior
  changes, both the plan's accepted long-poll tradeoff: (1) the HTTP handler no
  longer aborts the wait on client disconnect — the registry handler has no
  access to the `Request`, so the wait runs to its (≤120s, subscription-based,
  cheap) timeout instead of honoring `req.signal`; resolution detection,
  timeout, and the `{ value, pending }` result are otherwise identical. (2) The
  HTTP missing-gate body changed from `{ ok:false, error:"<gate> not found." }`
  to `{ ok:false, <gate>:null, pending:false }` (status stays 404) so one wire
  body serves both surfaces; the in-process (Local) MCP path still round-trips
  the success-shaped `{ <gate>:null }` JSON exactly as before. (Over a remote
  MCP transport — untested for these reads — an await-on-missing now surfaces as
  an `isError` rather than the legacy `{ <gate>:null }`, since the generic
  HTTP invoker throws on 404.)

- **Removing a missing node now errors on every surface (plan-005 slice 1).**
  Node CRUD + layout reads (`node.add` / `node.get` / `node.update` /
  `node.remove` / `layout.get`) are defined once in a new operation registry
  (`src/server/operations/`) shared by HTTP, MCP, CLI, and the SDK. As part of
  the unification, `canvas_remove_node` over local (in-process) MCP access and
  `PmxCanvas.removeNode` no longer silently succeed on an unknown node id —
  they now report the same `Node "<id>" not found.` error the HTTP DELETE
  already returned (404). The SDK's `updateNode` also gained the HTTP superset
  patch semantics (webpage `titleSource`/`url`, html top-level `html` /
  `axCapabilities`, group `children`), erasing long-standing cross-surface
  drift. Wire shapes and MCP tool names are unchanged.

- **Edges, arrange/focus/fit/clear, and groups migrated to the operation
  registry (plan-005 slice 2).** Same unification class as slice 1:
  `canvas_remove_edge` over local MCP access now errors on a missing edge
  (remote already did); `canvas_create_group` over local access now rejects
  missing child ids (HTTP already did); `canvas_focus_node` on a missing node
  now returns a proper MCP error result; `canvas_ungroup` failure text is now
  the HTTP message `Group not found or empty.`. Group and focus SSE frames now
  carry the standard sessionId/timestamp envelope like every other mutation.
  HTTP paths, wire shapes, and MCP tool names are unchanged.

- **Pins, search, history, undo/redo, and snapshots migrated to the operation
  registry (plan-005 slice 3).** Same unification class as earlier slices:
  pin updates are now computed server-side authoritatively; undo/redo over
  local MCP now use the HTTP emit set; restore/delete/diff on a missing
  snapshot now return the same error on every surface; percent-encoded
  snapshot ids now work on DELETE. POST `/api/canvas/context-pins` honors an
  optional `mode` field (`set`/`add`/`remove`, default `set`). Plain-text
  legacy snapshot error bodies became the standard `{ ok:false, error }`
  envelope. HTTP paths, wire shapes, and MCP tool names are unchanged.

- **json-render, graph, streaming, schema, and spec-validation migrated to the
  operation registry (plan-005 slice 4 / migration item 6).** `jsonrender.add`,
  `jsonrender.stream`, `graph.add`, `schema.describe`, and `spec.validate` are
  now defined once and shared by HTTP, MCP, CLI, and the SDK. The frame-height
  alias triangle (`heightPx` from the SDK, `nodeHeight` over HTTP/MCP, `height`
  for chart content, plus `size.height`) is absorbed into one schema with a
  legacy-exact resolution order (`nodeHeight ?? heightPx ?? size.height`). The
  CLI `node add --type json-render`/`--type graph` and `graph add` commands now
  route through the registry invoker instead of hand-written `fetch` paths, and
  the SDK's `streamJsonRenderNode` shares the create-or-append core with the op
  handler. `spec.validate`'s graph branch now honors the full graph payload
  surface (previously the HTTP handler silently dropped fields the MCP tool and
  graph-create route honored). The spec-validation error body keeps its exact
  `{ ok, error, type }` shape. HTTP paths, wire shapes, and MCP tool names are
  unchanged.

- **Smaller consolidation behavior changes (surfaced by the v0.2.0 release review,
  documented here for completeness).** Beyond the slice entries above, the unification
  also changed a few smaller behaviors: (1) `PmxCanvas.addNode({ type:"html" })` and
  `canvas_add_node { type:"html" }` *without* an explicit size now default to **720×640**
  (was 360×200 on those two surfaces — their size ladder lacked an html case; this
  converges to the documented html default and the dedicated `canvas_add_html_node`).
  (2) The HTTP `POST /api/canvas/mcp-app/open` and `/api/canvas/diagram` success bodies no
  longer echo `serverName` / `toolName` (both are caller-supplied inputs and remain on the
  `ext-app-open` / `ext-app-result` SSE frames; the MCP results were never affected).
  (3) `webview start`'s `dataStoreDir` is now workspace-sandboxed on the HTTP surface too
  (out-of-workspace → 400), matching the MCP tool. (4) The batch unsupported-operation
  error text is now `Unsupported canvas_batch operation "<op>".`. None of these change a
  frozen tool name, input schema, or documented success response shape.

### Deprecated

- **`canvas_validate` and `canvas_remove_annotation` superseded by composite
  actions (plan-008 Wave 1).** Both tools now carry a `Deprecated: use canvas_x
  with action "y".` prefix on their tool description (derived automatically from
  the composite definitions): `canvas_validate` → `canvas_query` action
  `validate`; `canvas_remove_annotation` → `canvas_view` action
  `remove-annotation`. They keep working through v0.2 and are removed in v0.3 per
  `docs/api-stability.md`.

- **The 5 webview MCP tools superseded by the `canvas_webview` composite
  (plan-008 Wave 3).** `canvas_webview_status`, `canvas_webview_start`,
  `canvas_webview_stop`, `canvas_resize`, and `canvas_evaluate` now carry a
  `Deprecated: use canvas_webview with action "y".` prefix on their tool
  description (derived automatically from the composite definition):
  `canvas_webview_status` → action `status`; `canvas_webview_start` → `start`;
  `canvas_webview_stop` → `stop`; `canvas_resize` → `resize`; `canvas_evaluate`
  → `evaluate`. They keep working through v0.2 (now registry-served) and are
  removed in v0.3 per `docs/api-stability.md`. `canvas_screenshot` is NOT
  deprecated — it stays standalone (binary payload).

- **The 3 external / built-content MCP tools superseded by the `canvas_app`
  composite (plan-008 Wave 4).** `canvas_open_mcp_app`, `canvas_add_diagram`, and
  `canvas_build_web_artifact` now carry a `Deprecated: use canvas_app with action
  "y".` prefix on their tool description (derived automatically from the composite
  definition): `canvas_open_mcp_app` → action `open-mcp-app`; `canvas_add_diagram`
  → `diagram`; `canvas_build_web_artifact` → `build-artifact`. They keep working
  through v0.2 (now registry-served) and are removed in v0.3 per
  `docs/api-stability.md`.

- **The 3 HTML/webpage MCP tools superseded by `canvas_node` (plan-008 Wave 5 — the
  final fold).** `canvas_add_html_node` → `canvas_node` with `action: "add"` and
  `type: "html"`; `canvas_add_html_primitive` → `canvas_node` with `action: "add"`,
  `type: "html"`, `primitive: "<kind>"` (and `data`); `canvas_refresh_webpage_node`
  → `canvas_node` with `action: "update"` and `refresh: true`. All three now carry a
  `Deprecated: use canvas_node …` prefix on their tool description. **No new action,
  composite mechanism, op, or SDK change was needed** — the earlier plan-008 verdict
  that a fold required a per-action input-injection mechanism was wrong:
  `node.add` already routes `type:"html"` + `primitive|kind` → `createHtmlPrimitiveNode`
  and merges the top-level html fields (`summary`/`agentSummary`/`description`/
  `presentation`/`slideTitles`/`embeddedNodeIds`/`embeddedUrls`) into the node data,
  and `node.update` already routes `refresh:true` → `refreshCanvasWebpageNode`. Two
  small correctness fixes made the fold sound: (a) `axCapabilities` is now **advertised**
  in `node.add`'s schema (it previously only passed through `z.looseObject`, so
  schema-guided agents migrating off `canvas_add_html_node` would silently drop the
  AX-bridge config); (b) `node.update`'s `formatResult` now surfaces a FAILED webpage
  refresh as `isError` + `{ ok:false, error }` (it previously masked it as a false
  `{ ok:true }` over the MCP-default local invoker — a live bug), matching the HTTP
  400 and the legacy tool. Parity (incl. the refresh failure path) is proven by
  `tests/unit/mcp-composites.test.ts`. All three keep working through v0.2 and are
  removed in v0.3 per `docs/api-stability.md`.

- **Single-purpose MCP tools superseded by wave-1 composites.** The standalone
  tools folded by the composites above (`canvas_add_node`, `canvas_get_node`,
  `canvas_update_node`, `canvas_remove_node`, `canvas_add_edge`,
  `canvas_remove_edge`, `canvas_arrange`, `canvas_focus_node`, `canvas_fit_view`,
  `canvas_clear`, `canvas_create_group`, `canvas_group_nodes`, `canvas_ungroup`,
  `canvas_undo`, `canvas_redo`, `canvas_search`, `canvas_get_layout`,
  `canvas_add_json_render_node`, `canvas_stream_json_render_node`,
  `canvas_add_graph_node`, `canvas_describe_schema`, `canvas_validate_spec`) now
  carry a `Deprecated: use canvas_x with action "y".` prefix on their tool
  description (derived automatically from the composite definitions). They keep
  working through v0.2 and are removed in v0.3 per `docs/api-stability.md`.

- **Legacy AX MCP tools superseded by the AX composites (wave 2).** The 22
  standalone AX tools folded by the composites above now carry a `Deprecated: use
  canvas_x …` prefix on their tool description (derived automatically from the
  composite definitions): `canvas_get_ax`, `canvas_set_ax_focus`,
  `canvas_set_ax_policy`, `canvas_report_host_capability` → `canvas_ax_state`;
  `canvas_add_work_item`, `canvas_update_work_item`, `canvas_add_review_annotation`
  → `canvas_ax_work`; `canvas_request_approval`, `canvas_resolve_approval`,
  `canvas_await_approval`, `canvas_request_elicitation`,
  `canvas_respond_elicitation`, `canvas_await_elicitation`, `canvas_request_mode`,
  `canvas_resolve_mode`, `canvas_await_mode` → `canvas_ax_gate` (with kind/action);
  `canvas_get_ax_timeline`, `canvas_record_ax_event`, `canvas_add_evidence`,
  `canvas_send_steering` → `canvas_ax_timeline`; `canvas_claim_ax_delivery`,
  `canvas_mark_ax_delivery` → `canvas_ax_delivery`. They keep working through v0.2
  and are removed in v0.3 per `docs/api-stability.md`.

### Fixed

- **Webview `evaluate` / `resize` runtime failures return the legacy `400` JSON, not a
  `500` HTML overlay (v0.2.0 release-review fix).** During the registry migration these
  ops let the automation runner's plain `Error` (e.g. "no active session") escape
  `dispatchOperationRoute` (which maps only `OperationError`); with no `Bun.serve`
  request-level boundary, Bun rendered its dev error overlay — HTTP `500 text/html`
  disclosing the absolute server source path. The handlers now convert runner failures to
  the legacy `400 { ok:false, error, webview }` contract, the dispatcher returns a clean
  JSON `500` for any other unexpected throw, and a `Bun.serve` `error()` boundary
  guarantees no route can ever render the overlay. Covered by a new no-session regression
  test.
- **In-place mcp-app / diagram update preserves the node's existing title (v0.2.0
  release-review fix).** Re-opening an existing `mcp-app` node in place *without* a
  `title` no longer resets the node title to the external tool's name — the
  `ext-app-open` title fallback restores the legacy `targetNode.data.title` step.

- **json-render and graph viewer iframes crashed at mount (blank iframes).**
  Bun 1.3.14 ignores the `NODE_ENV` define for JSX dev/prod selection when a
  tsconfig is in scope, so the viewer bundle shipped the dev JSX transform
  (`jsxDEV`) against production React, which exports it as `undefined`. Every
  json-render/graph iframe failed with `TypeError: t is not a function`.
  `scripts/build-json-render.sh` now passes `--production` to `bun build`,
  forcing the production JSX transform. Caught by the restored Playwright e2e
  gate (8 tests had been failing silently on main).

## [0.1.36] - 2026-06-09

### Added

- **Activity ingestion closes the AX loop (report primitive A).** New
  `POST /api/canvas/ax/activity` + `canvas_ingest_activity` MCP tool let a harness
  forward the agent's real tool/session events; the board auto-reacts with
  kind-driven, overridable defaults — `failure`/`error` (or `outcome:"failure"`) →
  a blocked work item + a review finding + a `logs` evidence item; `tool-result` +
  `outcome:"success"` → a `tool-result` evidence item; everything else (tool-start,
  `session-start`/`session-end`, command, note) records a timeline event only. A
  reaction set to `false` suppresses it; an object overrides its fields. AX is now
  bidirectional (agent → board *and* work → board), no longer one-directional.
- **Blocking gates (report primitive D).** Single-item `GET /api/canvas/ax/{approval
  |elicitation|mode}/<id>` returns the primitive (404 if unknown) and accepts an
  optional `?waitMs=` long-poll that resolves the moment the human resolves the gate
  in the browser (or times out, ≤120000ms). New `canvas_await_approval` /
  `canvas_await_elicitation` / `canvas_await_mode` MCP tools block the same way, so an
  agent can request a gate and *wait* for the decision instead of polling. Gates that
  actually gate.
- **Context delivery lead block (report #54 hardening, harness-neutral).**
  `GET /api/canvas/ax/context` (and `canvas://ax-context`) now include a compact
  `delivery: { pendingSteering, pendingActivity }` block, with an optional
  `?consumer=` filter (loop-safe — a consumer never sees what it originated). A host
  adapter can inject this small, un-truncated block per turn so steering survives the
  full-context char clip on a busy board.
- **AX host-adapter contract.** New `docs/ax-host-adapter-contract.md` documents the
  harness-neutral interface (pull-context / deliver-steer / ingest-activity /
  await-gate / mirror-log), what PMX owns vs. what each adapter implements, and the
  steering lifecycle + gating conditions.

### Fixed

- **`window.PMX_AX.emit` now confirms (report #55).** Emit returns a Promise that
  resolves with the interaction result once the parent acks it (and fires a
  `pmx-ax-ack` event / `window.PMX_AX.on('ack', cb)`), so a surface button can
  self-confirm (`queued ✓`) instead of looking like "nothing happened". Falls back to
  an `ax-ack-timeout` result after 10s so `await emit()` never hangs.
- **HTTP node creation requires a `type` (report #50).** `POST /api/canvas/node` with
  an empty / type-less body now returns `400` (with the valid-type list) instead of
  silently creating a phantom markdown node. The `?type=` query param still resolves it.
- **HTTP accepts top-level `html` / `axCapabilities` on html nodes (report #53).** Both
  `POST /api/canvas/node` and `PATCH /api/canvas/node/<id>` now accept these fields at
  the top level (previously dropped on update, and `axCapabilities` dropped on add) —
  transport parity with `canvas_add_html_node` / `canvas_update_node`. `data.*` nesting
  still works.
- **`POST`/`PATCH /api/canvas/ax/work` reject an unknown status (report #56).** Sending
  `status: "in_progress"` (underscore) now returns `400` with the valid enum instead of
  `ok:true` + a silent no-op. Accepted tokens: `todo`, `in-progress`, `blocked`, `done`,
  `cancelled`.

## [0.1.35] - 2026-06-08

### Fixed

- **HTTP batch accepts a bare-array body again (report #49).** `POST /api/canvas/batch`
  with a top-level `[ ... ]` array created nothing and returned `{ ok: true, results: [] }`
  — the 0.1.33 `readJson` hardening (empty/whitespace/non-object → `{}`) also coerced
  top-level arrays to `{}`, so the handler's bare-array branch was dead. Batch now reads
  the body with an array-preserving variant, so both documented shapes work: the canonical
  `{ "operations": [...] }` and a bare `[...]`. `readJson` is unchanged for every other
  endpoint (still object-only), so the malformed-body robustness is preserved.

## [0.1.34] - 2026-06-08

### Added

- **Adapterless agents see browser-originated AX activity (report #43).**
  `canvas://ax-pending-steering` and `canvas_claim_ax_delivery` now return a
  `pendingActivity` digest alongside `pending` steering: open canvas-bound items
  awaiting the agent — open work items and pending approval gates / elicitations /
  mode requests, typically created by the human in the browser. Every AX mutation
  already fires `ax-state-changed` (so MCP clients that subscribe are pushed
  `canvas://ax-work` live); `pendingActivity` closes the gap for clients that
  **poll** the delivery surface instead. Loop-safe (a consumer never sees items it
  originated) and read-only there — resolve each via its own tool
  (`canvas_resolve_approval` / `canvas_respond_elicitation` / `canvas_resolve_mode`
  / `canvas_update_work_item`), not `canvas_mark_ax_delivery` (that stays
  steering-only).

### Changed

- **`POST /api/canvas/graph` accepts `heightPx` / `nodeHeight` for the node frame
  height.** `height` sets the chart's plot height; the node frame previously only
  honored `nodeHeight` / `size.height`, so a caller passing `height`/`heightPx`
  expecting the node to resize got the default. `heightPx` is now an alias for the
  node frame height (matching the SDK input field), removing the silent surprise.
  (With content-fit the node grows to the chart regardless; this is a DX fix.)
- **"Open as site" opens in the system browser.** A node's "Open as site" action
  (the header `↗` and the expanded-overlay button) now opens the standalone surface
  in the real OS browser via `POST /api/canvas/open-external`, replacing the
  separate "Open in system browser" button (one action instead of two). The
  endpoint accepts an optional `{ url }` limited to the node's own surface route
  (origin + pathname checked, `400` otherwise) so a caller can preserve safe
  presentation params like the current theme without any SSRF risk; it still falls
  back to a normal new browser tab when the OS launch is unavailable.

### Fixed

- **Nodes grow to fit their content — graph clipping (report #48).** Iframe-backed
  surfaces (graph, json-render, html/html-primitive, web-artifact) now report their
  natural content height to the parent over a nonce-validated `content-height`
  postMessage bridge, and the node **grows** to fit it. This fixes graphs created at
  a small height (e.g. 300px in an embedded panel) rendering with the chart cut off
  at the bottom — the node now sizes to the chart (title + plot + axes + labels).
  - **Grow-only & gated:** a node only ever grows (never shrinks), so it can't
    clip and — being monotonic with a dead-band — can't oscillate (the old
    Tufte-chart flicker is structurally impossible). Skipped for `strictSize`,
    user-resized, docked, collapsed, and group nodes, and for unbounded/scrolling
    surfaces (presentation decks, hosted ext-apps, URL/webpage viewers).
  - Charts render at their **intrinsic** height when the node is auto-fitting (so
    the reported height is stable and the node converges in one step); they still
    fill the frame down for fixed-size (strictSize / user-resized) nodes.
  - Iframe surfaces grow up to ~1400px before scrolling (text nodes keep the ~600px
    cap). A manual resize marks the node `userResized` and turns content-fit off.

## [0.1.33] - 2026-06-08

### Changed

- **Edge creation echoes the full edge.** `POST /api/canvas/edge` now returns the
  complete created edge — `from`, `to`, `type`, `style`, and `animated` alongside
  `ok` and `id` — instead of just `{ ok, id }`. This mirrors how node creation
  echoes the created node, so a client no longer has to re-read the layout to learn
  the resolved edge shape. Additive on the HTTP response; the SDK `addEdge` still
  returns the bare edge id.

### Fixed

- **Bodyless and malformed JSON `POST`s are handled cleanly.** `readJson` now
  reads the raw request body and treats an empty/whitespace body as `{}` without
  logging a spurious warning (e.g. `POST /api/canvas/fit` with no body), and
  rejects a top-level JSON array (or any non-object) to `{}` instead of letting it
  flow through as though it were an object. Endpoints that read optional fields
  from the body keep working with or without a payload.

## [0.1.32] - 2026-06-07

### Added

- **Composable AX surfaces (emit + reflect).** AX-enabled `html`, `json-render`,
  and `web-artifact` nodes can now both EMIT AX interactions and RENDER live AX
  state, so an agent (or human) can build an interactive work board / review board
  / inbox as a canvas node. The canvas seeds each surface with a compact AX
  snapshot and pushes live updates over the existing nonce-validated postMessage
  channel: `html` exposes `window.PMX_AX.state` + a `pmx-ax-update` event;
  `json-render` binds the snapshot under `/ax` (e.g. `{ "$state": "/ax/workItems" }`);
  `web-artifact` gets the same `window.PMX_AX` bridge injected at the `/artifact`
  route. New `GET /api/canvas/ax/surface-snapshot`. See the "Building an AX
  surface" section in the pmx-canvas skill.
- **AX opt-in via MCP/SDK (report #42).** `canvas_add_html_node` and
  `canvas_update_node` accept an `axCapabilities` parameter ({ enabled, allowed })
  so an agent can turn an html node into an AX surface without hand-crafting raw
  HTTP — the previously-missing opt-in that made the (already-working) AX bridge
  look broken. Clamped to the node-type ceiling server-side; cannot escalate.
  (#42 was not a missing listener — the emit bridge + listeners already existed
  and are e2e-verified.)
- **Open in system browser.** A node-header / expanded-overlay "Open in system
  browser" action (and `POST /api/canvas/open-external`) opens a node's surface in
  the real OS browser via the existing launcher — for hosts (e.g. Codex) whose
  embedded browser makes a normal new tab feel in-place. Accepts only `{ nodeId }`
  (opens this server's own surface URL — no arbitrary-URL launch), honors
  `PMX_CANVAS_DISABLE_BROWSER_OPEN`, and falls back to a normal new tab.

### Changed

- **Responsive top HUD (report #41).** The toolbar + docked status/context pills
  now wrap instead of clipping in narrow embedding panels (e.g. the Copilot side
  panel); low-value text (session id, zoom %, counts) is hidden below ~720px.

### Fixed

- **Body-only review annotations succeed (report #39).** `ax.review.add` /
  `canvas_add_review_annotation` with only a `body` (no `anchorType`, no `nodeId`)
  now creates an unanchored note instead of returning 400 — `anchorType` defaults
  to a node anchor only when a usable `nodeId` is present. An explicit bad node
  anchor still rejects.
- **CLI can undock a node (report #40).** `pmx-canvas node update --dock-position
  left|right|none` docks/undocks a node (`none` → `null`). The previous
  `--data '{"dockPosition":null}'` never worked because `--data` is reserved for
  graph datasets; the CLI had no path mapping it to the top-level field.

### Removed

- **Status node "Track as work" button.** Tracking a status signal as a work item
  produced a thin, auto-titled item (often just "idle") with no visible effect on
  the board and no proactive agent reaction — confusing UI for little value. The
  underlying AX work-item primitive (`ax.work.create`) is unchanged and still
  available to agents, the SDK/MCP/HTTP API, and authored AX surfaces
  (json-render/HTML bridges) — the better home for a deliberate, in-canvas
  work-item/steering experience.

## [0.1.31] - 2026-06-07

### Added

- **Default docked status + context widgets.** A freshly opened canvas now shows
  the agent's status widget docked at the left of the top menu and the context
  widget docked at the right — flanking the toolbar as one continuous bar at the
  same height. They are the same `status-main` / `context-main` nodes the
  agent-event path already creates, just present from the start. Each collapsed
  widget has an expand (▸) and an undock (⊙) control; undocking returns it to the
  canvas as a normal node. Seeded **once on first run** (brand-new workspace
  only) — never added to a canvas that already has content, and deleting or
  undocking them is remembered (they are not re-seeded). `--demo` is unaffected
  (it seeds the demo board instead).

### Changed

- **Collapsed docked widgets match the toolbar height.** The collapsed context
  widget now renders inline in the top HUD row (mirroring the status widget)
  instead of as a separate right-edge side-tab, and a shared `--hud-bar-height`
  keeps the toolbar and both docked pills at an identical height.

### Fixed

- **Context nodes can be undocked.** Previously a `context` node was re-forced to
  `dockPosition: 'right'` on every write, so it could never leave the dock. The
  right-docked collapsed default is now applied at create time only; updates
  (including undock → `dockPosition: null`) are respected.

- **SDK node-response parity (report #31/#32).** `PmxCanvas.addNode`, `getNode`,
  and `addHtmlNode` now return the fully serialized node enriched with a
  `surfaceUrl` (for surface-eligible types) and a `nodeId` alias for `id`,
  matching the HTTP/CLI `node`-create responses field-for-field. `addHtmlNode`
  now returns the created node object instead of a bare id string (consistent
  with `addNode`); read `.id` if you only need the identifier. The internal
  `CanvasAccess` contract is unchanged (still returns a bare id).

- **HTML "Open as site" tab title (report #35).** The standalone surface document
  for an `html` node now carries a `<title>` (the node title) when the author
  HTML does not already declare one, so the browser tab shows the node title
  instead of falling back to the raw `/api/canvas/surface/<id>` URL. An
  author-provided `<title>` is never overridden, and the injected title is
  HTML-escaped.

### Notes

- **Report #33/#34/#36 — not reproduced.** #33 (elicitation/mode immediate
  resolve) and #34 (delivery "claim" route) were already closed by the tester's
  Codex retest as wrong-route repros. #36 (CLI emitting invalid JSON for html
  primitives) does not reproduce: all 19 primitive kinds return valid JSON
  through both `pmx-canvas html primitive add | jq` and raw `curl | jq`, with
  zero unescaped control characters — the CLI re-serializes via `JSON.stringify`
  and the server uses `Response.json`, both of which always escape U+0000–U+001F.
  The full rendered HTML body is intentionally retained in the create response
  (it is relied upon by consumers and renderer tests; agents wanting a compact
  payload can use the MCP tool, which is already compact by default).

## [0.1.30] - 2026-06-07

### Added

- **PMX-AX node interactions (plan-004 Phase 1).** A host-agnostic, capability-gated
  interaction layer over the existing AX primitives. Eligible nodes emit one
  normalized `PmxAxInteraction` envelope (`{ type, sourceNodeId, payload, ... }`)
  that is validated against a per-node-type capability registry (with optional
  per-node `data.axCapabilities` opt-in/narrowing, clamped to a server ceiling)
  and mapped onto the matching AX operation — work item, evidence, approval,
  review, focus, steering, or event. New `POST /api/canvas/ax/interaction`
  endpoint plus full SDK (`PmxCanvas.submitAxInteraction`), CanvasAccess, MCP
  (`canvas_ax_interaction`), and CLI (`pmx-canvas ax interaction`) coverage.
  Interactions are sandbox/transport-agnostic (the same envelope will back native
  nodes, json-render actions, the HTML bridge, MCP apps, and host adapters in
  later phases); `html`/`html-primitive`, `mcp-app`, and internal `prompt`/`response`
  nodes are disabled by default. Accepted and rejected interactions emit SSE
  (`ax-interaction`) plus the underlying AX state event. PMX core still imports no
  host SDK (guarded by `ax-parity.test.ts`).

- **PMX-AX sandboxed HTML bridge (plan-004 Phase 3).** Opted-in `html` /
  `html-primitive` nodes can emit AX interactions from inside the sandbox via
  `window.PMX_AX.emit(type, payload)`. The server injects the bridge into the
  surface document only when the node's AX capabilities are enabled; the bridge
  posts a nonce-tagged message to the parent canvas, which validates the nonce +
  node id and submits through the capability-gated endpoint (the server
  re-validates, so the bridge is convenience, not a trust boundary). The iframe
  sandbox stays `allow-scripts` only. (json-render action→AX mapping remains a
  documented follow-up — the viewer needs a parent channel, same shape as this
  bridge.)

- **PMX-AX delivery semantics (plan-004 Phase 4).** Steering messages can be
  claimed and acknowledged by adapterless consumers. New
  `GET /api/canvas/ax/delivery/pending?consumer=` (loop-safe — excludes steering
  the consumer itself originated) and `POST /api/canvas/ax/delivery/:id/mark`,
  plus SDK/CanvasAccess (`getPendingSteering`, `markSteeringDelivered`), MCP tools
  (`canvas_claim_ax_delivery`, `canvas_mark_ax_delivery`), MCP resources
  (`canvas://ax-pending-steering`, `canvas://ax-delivery`), an MCP prompt
  template (`pmx-current-context`) so MCP-aware clients can inject PMX context
  without a host adapter, and CLI (`pmx-canvas ax delivery list|mark`).

- **PMX-AX elicitation + mode-request primitives (plan-004 Phase 5).** Two new
  canvas-bound, snapshotted AX primitives: `elicitation` (request structured
  human input → respond) and `mode-request` (request a plan/execute/autonomous
  transition → resolve). Full HTTP / SDK / CanvasAccess / MCP
  (`canvas_request_elicitation`, `canvas_respond_elicitation`,
  `canvas_request_mode`, `canvas_resolve_mode`) / CLI coverage, and both are
  executable via the interaction envelope (`ax.elicitation.request`,
  `ax.mode.request`). Command registry and tool/prompt policy primitives are
  intentionally deferred pending the plan's open product questions (which
  commands are first-class; how much prompt/system-message mutation PMX should
  allow by default); the capability registry already reserves `mcp-app` (disabled
  by default), so the MCP-app interaction bridge (Phase 6) is gated and
  forward-compatible until that trust boundary is designed.

- **PMX-AX follow-ups — command registry, tool/prompt policy, json-render +
  MCP-app bridges.** The four documented deferrals now ship. (1) A **command
  registry** (`pmx.plan`, `pmx.execute`, `pmx.promote-context`, `pmx.summarize`,
  `pmx.review`) with a registry-gated `invokeCommand` (records an `agent-event`
  of kind `command`); unknown names are rejected (`400`). Executable via the
  envelope (`ax.command.invoke`) and exposed over HTTP
  (`GET|POST /api/canvas/ax/command`), SDK, CanvasAccess, MCP
  (`canvas_invoke_command`), and CLI (`pmx-canvas ax command list|invoke`).
  (2) A canvas-bound, snapshotted **tool/prompt policy** singleton
  (`tools.allowed|excluded|approvalRequired`, `prompt.systemAppend|mode`) read
  into `canvas://ax-context`; set via `GET|POST /api/canvas/ax/policy`,
  `canvas_set_ax_policy`, and `pmx-canvas ax policy get|set` (patches merge and
  are normalized server-side). (3) The **json-render viewer → AX channel**: a
  spec action named after an AX type (e.g. `on.press → { action:
  "ax.work.create" }`) is forwarded by the viewer bundle to the parent canvas,
  which validates (iframe source + per-viewer nonce + node id) and submits
  through the capability-gated endpoint (`sourceSurface: 'json-render'`). The
  bridge nonce/node-id globals are injected into the viewer HTML only when the
  embedding node requests them. (4) The **MCP-app interaction bridge (Phase 6)**:
  opted-in ext-app `mcp-app` nodes get `window.PMX_AX.emit(...)` injected into
  the app HTML (same nonce-tagged shape as the HTML bridge,
  `sourceSurface: 'mcp-app'`), disabled by default and node-scoped. All emit
  surfaces remain convenience-only — the server re-validates every interaction
  against the node's effective capabilities, so it stays the single trust
  boundary.

- **PMX-AX native node controls (plan-004 Phase 2).** Inline AX controls on
  native nodes that submit interactions through the browser: status nodes get a
  "Track as work" button (→ `ax.work.create`), file nodes a "mark as evidence"
  control (→ `ax.evidence.add`), and context nodes a "Set focus" button
  (→ `ax.focus.set`). A client helper (`submitAxInteractionFromClient`) posts to
  the interaction endpoint and surfaces the outcome as a transient toast.
  (json-render action → AX mapping is deferred to the bridge-transport work: the
  json-render viewer consumes actions internally and needs a viewer→parent
  channel, the same shape as the HTML and MCP-app bridges.)

- **Open as site — standalone node surfaces.** Every renderable surface node can
  now be opened full-page in its own browser tab via an ↗ "Open as site" button
  (node title bar and expanded overlay), covering `html` / `html-primitive`,
  bundled `web-artifact`, `json-render` / `graph`, `webpage`, and hosted ext-app
  `mcp-app` nodes. A new stable route, `GET /api/canvas/surface/:nodeId`, serves
  (or redirects to) the surface, and the in-canvas `html` iframe now loads that
  **same URL** — one render path, no separate "preview" document, and the URL
  reflects current node state and survives a refresh. Node payloads expose the
  URL as `surfaceUrl` (`canvas_get_node` / `canvas_get_layout`) so agents can
  point a human at "the artifact" without disturbing the canvas. Served HTML
  keeps its opaque-origin posture (`Content-Security-Policy: sandbox`), so author
  code opened top-level cannot reach the canvas origin. The html surface theme is
  served from a new same-origin stylesheet (`/canvas/surface-theme.css`) and
  live-switches via the existing theme bridge. ext-app surfaces render their UI
  but, opened standalone, cannot run interactive tool-calls (no host bridge in a
  bare tab); `webpage` / URL-backed `mcp-app` nodes redirect to their site.

### Fixed

- **json-render specs preserve `on` event bindings through validation.** The
  json-render element schema dropped the `on` field during validation, so
  spec-authored action bindings (`on.press`, `on.change`, …) were silently
  stripped before reaching the viewer and never fired. `on` is now retained,
  which both makes general json-render interactivity work and is what lets the
  json-render → AX channel above dispatch its `ax.*` actions. `on` is optional —
  normalization defaults it to an empty bindings object, so specs whose elements
  have no event bindings still validate.

- **Canvas iframes are promoted to their own compositing layer**
  (`transform: translateZ(0)` on `.html-node-frame` / `.mcp-app-frame`) to
  mitigate an intermittent blank-iframe glitch — an HTML/app node iframe in
  the zoom/pan-transformed canvas (near the chrome's heavy backdrop-filter
  blur and behind group frames) could occasionally paint blank until a
  resize/zoom forced a repaint. Investigation ruled out a content/load issue
  (the frame document served valid HTML) and a DOM-reorder/reload on grouping
  (reproduced grouping single and multiple HTML nodes with the iframe keeping
  its src and content); the remaining cause is a browser compositor paint
  invalidation, which the dedicated GPU layer addresses.

### Changed

- **Group frames are roomier.** Auto-fit group frames now leave more margin
  around their children (`GROUP_PAD` 40 → 56) so the group header and its
  node-count badge stay visible instead of sitting under the top-left child.
- **Skill guidance: open the canvas first, always.** The bundled
  `pmx-canvas` skill now tells agents to open/focus the workbench themselves
  before mutating nodes on **every** host (Codex in-app Browser, Copilot
  panel, or any plain browser) rather than assuming the host opened it — some
  hosts don't. Added layout guidance too: space nodes generously (more when
  edges connect them and inside groups, so the edge flow is visible) and size
  group frames larger than their children.

### Fixed

- **Group operations no longer auto-pack or repack children.** Grouping
  existing nodes (`canvas_group_nodes` / `/api/canvas/group/add`) without
  an explicit `childLayout` now preserves their positions (matching
  `canvas_create_group` and the batch `group.add`), and moving or resizing
  a grouped child re-fits the group frame **without** repacking siblings or
  discarding the child's requested coordinates. Compaction is opt-in via an
  explicit layout. (0.1.29 report Bug #32.)
- **HTTP/CLI node-create responses now include the `nodeId` alias.** The
  0.1.29 `id`/`nodeId` alias only reached the MCP responses; the
  `/api/canvas/node` (and graph/json-render) responses used by the CLI now
  expose both keys too. (0.1.29 report Bug #31.)
- **`canvas_batch` now supports `node.remove`.** The operation is
  implemented (and listed in the tool description) instead of being
  rejected as unsupported. (0.1.29 report Bug #33.)

## [0.1.29] - 2026-06-06

### Changed

- **Bullet graph nodes accept the conventional `actual` measure key** in
  addition to `value`, so `data: [{ label, actual, target }]` renders
  without an explicit `valueKey` instead of failing the data-key check.
- **Node-create MCP responses expose both `id` and a `nodeId` alias.**
  All node-create tools (including SpecStream) now return both keys,
  matching the existing external-app / web-artifact responses, so agents
  using either key (or a cached schema) work.
- **Friendlier AX CLI errors for bare subcommands.** Running `pmx-canvas
  ax event` (or `evidence`/`host`/`work`/`approval`/`review`) without the
  action now suggests the full command (e.g. `ax event add`) or lists the
  available actions instead of a generic unknown-command error.

### Fixed

- **`pmx-canvas --mcp` no longer crashes with `EADDRINUSE`** when a daemon
  already holds the target port for a *different* workspace. The MCP/SDK
  auto-start now falls back to a free port (a same-workspace daemon is
  still attached to as before) and prints a stderr note explaining how to
  share one canvas (`PMX_CANVAS_URL` / `PMX_CANVAS_PORT` or run the daemon
  from this workspace). An explicit SDK `start()` port is still honored
  exactly unless `allowPortFallback` is passed.
- **Ledger nodes render body `content` as a log** — one line per entry,
  no stray "Content" field label, and a literal `\n` (as the shell
  passes through `--content "a\nb"`) is treated as a line break instead
  of being shown verbatim. Structured key/value fields still render as
  rows, now with a gap so the label never runs into the value.

## [0.1.28] - 2026-06-06

### Changed

- **BREAKING (SDK): `PmxCanvas.addNode()` now returns the created node**
  (a `CanvasNodeState` with `id`, geometry, and data) instead of a bare
  id string. Use `const { id } = canvas.addNode(...)` or keep the whole
  node. The MCP / HTTP / CLI surfaces and the internal `CanvasAccess`
  contract are unchanged (still id-based).

### Fixed

- Tufte graph nodes (DotPlot/Bullet/Slopegraph) no longer flicker: the
  chart-height ResizeObserver no longer feeds the document's own scroll
  overflow back into its height.
- Expanded Tufte graph views now fill the modal instead of staying
  tile-sized with whitespace.
- Graph node iframes no longer show a doubled scrollbar; a chart that
  fits shows none, a dense chart shows exactly one.
- Excalidraw / ext-app nodes paint on first mount instead of rendering
  black until a manual expand/collapse (a post-layout host-context
  nudge is delivered once the iframe has settled).
- `image` and `ledger` nodes get roomier default sizes (480×360 /
  420×280) instead of a cramped 360-wide frame.
- `pmx-canvas web-artifact build` streams a stderr heartbeat during the
  long install+bundle so agents don't see it as hung.
- json-render rejects an unknown `$`-directive (e.g. `$path`) with a
  clear error pointing at `$state`, instead of rendering
  `"[object Object]"`.
- Web-artifact script-path overrides are contained to the workspace with
  a symlink-aware (realpath) check, fixing a false rejection on macOS.
- **Security:** the `/api/canvas/image/<id>` route now refuses to serve
  files outside the workspace root (returns 403), closing a path-
  traversal read (e.g. an image node pointed at `../../etc/passwd`).

## [0.1.27] - 2026-06-06

Big release: the full host-agnostic agent-experience (AX) primitive
contract and a json-render 0.19 upgrade with Tufte charts, directives,
and live SpecStream rendering. The MCP canvas now exposes 56 tools (was
45) and four AX resources. Plus the native GitHub Copilot and Codex
canvas adapters are featured in the README.

### Added

- **Full AX primitive contract (plan-004 Phases 2-5).** Eleven new MCP
  tools, each with complete parity across CanvasStateManager, SQLite
  persistence, the Bun SDK, HTTP, the MCP server, the RemoteCanvasAccess
  proxy, and the CLI, organized into three lifecycle partitions:
  - **Canvas-bound** (participate in snapshots + restore, cleared by
    `canvas_clear`, read via `canvas_get_ax` / `canvas://ax-work`):
    `canvas_add_work_item`, `canvas_update_work_item`,
    `canvas_request_approval`, `canvas_resolve_approval` (state machine
    `pending → approved/rejected`, double-resolve rejected),
    `canvas_add_review_annotation`.
  - **Timeline** (persist in dedicated DB tables bounded by 500-row
    retention, NOT restored by snapshots, NOT cleared by
    `canvas_clear`, read via `canvas_get_ax_timeline` /
    `canvas://ax-timeline`): `canvas_add_evidence`,
    `canvas_record_ax_event`, `canvas_send_steering`.
  - **Host/session** (survives `canvas_clear`):
    `canvas_report_host_capability`.
  New resources: `canvas://ax-work` and `canvas://ax-timeline` (joining
  `canvas://ax` and `canvas://ax-context`). CLI gains `pmx-canvas ax`
  subcommands.
- **`canvas_stream_json_render_node` (SpecStream).** Progressively build
  a json-render node by streaming JSON-Patch operations; the server
  accumulates the spec (it is the source of truth) and the live node
  re-renders as patches arrive. Omit `nodeId` to create, pass it back to
  append, set `done:true` to finish.
- **Tufte chart types.** json-render graph nodes gain `Sparkline`,
  `DotPlot`, `BulletChart`, and `Slopegraph`, wired through the full
  definitions → catalog → component-registry pipeline alongside the
  existing chart types.
- **json-render 0.19.0 upgrade + directives + devtools.** All
  `@json-render/*` packages move to 0.19.0. Specs can use the standard
  stateless directives (`$format`, `$math`, `$concat`, `$count`,
  `$truncate`, `$pluralize`, `$join`) for server-side derivations; an
  opt-in devtools panel (double-gated behind an env flag + `?devtools=1`)
  is available for debugging.
- **Native GitHub Copilot and Codex canvas adapters featured in the
  README**, with the `.github/extensions/pmx-canvas` Copilot extension
  and the Codex/Copilot app-adapter skill references.

### Fixed

- **SpecStream rejects prototype-pollution patch paths.** Streamed
  JSON-Patch paths whose JSON-Pointer contains a `__proto__`,
  `constructor`, or `prototype` segment are now skipped (and counted)
  rather than applied, closing a server-side prototype-pollution vector
  in the new streaming path.
- **`canvas_add_review_annotation` no longer reports false success for
  invalid node anchors.** A node-anchored review annotation whose
  `nodeId` is missing or not on the canvas was silently dropped by
  normalization yet returned as a populated success object. It now
  rejects up front (`ok:false` / HTTP 400 / MCP error) across every
  layer, so agents can't lose review findings to a typo'd node id.

### Internal

- Regression coverage added for: SpecStream patch application (happy
  path, malformed-item skipping, and the prototype-pollution guard with
  an explicit `Object.prototype` cleanliness assertion), the Tufte
  Sparkline/Slopegraph spec builders, and node-anchor validation for
  review annotations (missing / unknown / file / valid). Docs updated:
  `docs/mcp.md` adds the `canvas_fit_view` row, and
  `skills/pmx-canvas/SKILL.md` lists the four `canvas://ax*` resources.

## [0.1.26] - 2026-06-03

Small follow-up to 0.1.25. `canvas_add_node` can now create populated
groups directly, the snapshot diff is available over HTTP, and the
packaged skill documents host-aware browser-panel etiquette.

### Added

- **`canvas_add_node({ type: 'group' })` creates a populated group.**
  The generic add path (MCP and SDK) now routes `type: 'group'` to
  `createGroup`, accepting `children` / `childIds` (node IDs to
  enclose), an optional `childLayout` (`grid` / `column` / `flow`),
  and a frame `color`. `canvas_create_group` remains the dedicated
  entry point; this just removes the dead-end where `canvas_add_node`
  produced an empty group node. Child-ID validation is inherited from
  `createGroup` (missing / self / nested-group children rejected).
- **`GET /api/canvas/snapshots/diff` over HTTP.** The snapshot-vs-
  current-layout diff that was previously MCP-only (`canvas_diff`) is
  now reachable over HTTP at
  `/api/canvas/snapshots/diff?name=<name|id>`, returning both the
  structured `diff` and a `text` rendering. Missing name → 400,
  unknown snapshot → 404.

### Changed

- **Packaged skill documents host-aware browser-panel etiquette.**
  `skills/pmx-canvas/SKILL.md` now tells agents to reuse an existing
  native canvas panel (e.g. the GitHub Copilot `pmx-canvas` extension
  or Codex's in-app Browser on `/workbench`) instead of opening a
  second browser panel to the same workbench, and to open the browser
  workbench only when no native adapter is present. It also restates
  that only same-origin `/api/canvas/frame-documents/<id>` URLs are
  auto-trusted — external `mcp-app` URLs show the unverified-domain
  interstitial by design.

### Internal

- Regression coverage for: `canvas_add_node` group creation via both
  `children` and `childIds` (MCP), and the HTTP snapshot-diff endpoint
  returning the snapshot name in the structured diff.

## [0.1.25] - 2026-06-03

Adapter-regression cleanup on top of 0.1.24. Fixes several issues the
GitHub Copilot and Codex canvas adapters surfaced: effective pinned
state now shows up on node reads, PMX-served frame-document iframes are
trusted automatically, group membership is settable through the generic
node APIs, default node sizes were retuned, and the mutation-history
diff no longer reports spurious "data changed" for title/content edits.

### Changed

- **Node reads report effective pinned state.** `canvas_get_node` and
  `canvas_get_layout` (and every read path) now return `pinned: true`
  when a node is in the context-pin set, not only when its own
  `pinned` flag is set. Adapters that key off `pinned` now see what
  the human actually pinned.
- **Larger default node sizes.** Markdown nodes default to 640×420
  (was 520×360) and `mcp-app` nodes get an explicit 960×600 default,
  applied consistently across the HTTP create/batch path, the SDK,
  and browser auto-placement. Larger app frames render their embedded
  content without immediate manual resizing.
- **Mutation-history diff ignores title/content for "data changed".**
  `canvas_diff` and the history timeline no longer flag a generic
  "data changed" when only a node's `title` or `content` differs —
  those are already reported as their own title/content changes, so
  the data-level diff now compares the remaining fields.

### Added

- **PMX-served frame documents are trusted automatically.** Embedded
  `mcp-app` iframes whose source is a same-origin
  `/api/canvas/frame-documents/<id>` URL are now treated as trusted
  (no sandbox-escape warning), via a new
  `isSameOriginFrameDocumentUrl()` guard that validates both the
  origin and the path prefix. External URLs and unrelated same-origin
  paths remain untrusted.
- **Group membership through the generic node APIs.** `POST
  /api/canvas/group` and the node update path accept `children` /
  `childIds` (or `data.children`) and persist group membership, with
  validation that rejects missing child IDs, self-references, and
  nested-group children. Snapshot diffs expose the resulting
  membership.

### Internal

- Regression coverage for: frame-document trust (same-origin PMX path
  trusted; external and unrelated same-origin paths not), generic
  group-children APIs persisting membership and surfacing it in
  snapshot diffs, the retuned default node sizes through CLI/HTTP/MCP,
  effective-pinned read state, and the title/content-aware
  mutation-history diff.

## [0.1.24] - 2026-06-03

Host-adapter and agent-experience (AX) release. Adds host-agnostic AX
focus/context primitives across every layer, ships GitHub Copilot and
Codex canvas adapters, moves embedded HTML/MCP-app iframes onto a
same-origin frame-document transport (still strictly sandboxed via a
CSP `sandbox` response header), and fixes a batch of iframe-backed
node drag/resize/fullscreen interaction glitches.

### Added

- **PMX AX focus + context primitives.** A new host-agnostic
  "agent experience" focus field lets any surface mark which nodes
  an agent is attending to without moving the viewport. Implemented
  end to end with full parity:
  - State: `CanvasStateManager.getAxFocus()` / `setAxFocus()` /
    `getAxState()`, recorded as a `setAxFocus` mutation-history op
    (undo/redo) and persisted in a new SQLite `ax_state` table.
  - SDK: `PmxCanvas.getAxState()`, `getAxContext()`, `setAxFocus()`.
  - HTTP: `GET`/`PATCH /api/canvas/ax`, `GET /api/canvas/ax/context`,
    `POST /api/canvas/ax/focus`.
  - MCP: `canvas_get_ax`, `canvas_set_ax_focus` (45 tools total),
    plus `canvas://ax` and `canvas://ax-context` resources that emit
    `notifications/resources/updated` on change.
  - CLI: `pmx-canvas ax focus <node-id...>` / `--clear`.
  Focus state carries a `source` tag (`agent`/`api`/`browser`/`cli`/
  `codex`/`copilot`/`mcp`/`sdk`/`system`) and node IDs are validated
  against the live layout.
- **GitHub Copilot canvas adapter.** A new
  `.github/extensions/pmx-canvas/extension.mjs` (591 lines) plus
  `skills/pmx-canvas/references/github-copilot-app-adapter.md`
  document and implement driving the canvas from GitHub Copilot.
- **Codex canvas adapter coverage.**
  `skills/pmx-canvas/references/codex-app-adapter.md` documents the
  Codex host integration, with browser regression coverage.
- **Same-origin frame-document transport for embedded apps.**
  Embedded HTML and MCP-app iframes now load their document from
  `POST /api/canvas/frame-documents` → `GET /api/canvas/frame-
  documents/<id>` instead of an inline `srcdoc`. The served document
  carries `Content-Security-Policy: sandbox <tokens>`,
  `Referrer-Policy: no-referrer`, and `X-Content-Type-Options:
  nosniff`. The sandbox-token allowlist deliberately excludes
  `allow-same-origin` and top-navigation tokens, so frame content
  stays in an opaque origin and cannot reach the canvas host. The
  document store is in-memory, capped at 128 entries (LRU eviction)
  and 5 MB per document.

### Changed

- **Iframe-backed node drag is flicker-free.** Node drag now
  rAF-throttles pointer moves, clears the browser text selection,
  and toggles an `is-node-dragging` document class to suppress
  selection and attention-field repaint artifacts. Inline app
  iframes are kept pointer-inert near the resize handle so resize
  starts reliably.
- **Docs tool/resource references updated.** `docs/mcp.md` and the
  README now read 45 tools + 9 core resources; the `AGENTS.md` and
  `CLAUDE.md` MCP tool enumerations were corrected to the full
  45-tool list (they had drifted to 42 and 39 respectively and were
  missing `canvas_fit_view` and the new AX tools).

### Internal

- Regression coverage for: AX focus set/clear/persistence through
  state, HTTP, MCP, SDK, and CLI; AX focus round-tripping through
  SQLite; arrange-lock interactions; iframe-backed node
  drag/resize/fullscreen behavior (large browser e2e additions); and
  the Copilot/Codex adapter surfaces.

## [0.1.23] - 2026-05-12

Persistence overhaul. Canvas state, snapshots, context pins, and the
large-payload blob store all move from filesystem JSON files into a
single SQLite database at `.pmx-canvas/canvas.db` (WAL mode). The
old `state.json`, `snapshots/`, and per-blob files are auto-imported
on first boot and renamed to `.bak`. Adds dock-aware validation and
arrange behavior, accepts the documented `?type=` query string on
node creation, and grows the schema-metadata kebab-case aliases to
include both singular and plural variants.

### Added

- **SQLite persistence (`src/server/canvas-db.ts`, 710 lines).**
  Canvas state, snapshots, context pins, and the blob sidecar
  store now live in `.pmx-canvas/canvas.db` (Bun SQLite in WAL
  mode). Shape preserved across the migration: nodes, edges,
  annotations, viewport, context pins, history, snapshots, and
  blob payloads with checksum validation.
  - Override DB path: `PMX_CANVAS_DB_PATH` env var.
  - Backward-compatible legacy path: `PMX_CANVAS_STATE_FILE` (if
    you set a `.db` path there, it's used as the DB; if not, it's
    treated as a legacy JSON path for migration).
  - `stopCanvasServer()` now calls `canvasState.close()` which
    checkpoints WAL data into the DB file — stop the server (or
    flush/close the SDK) before committing `canvas.db`.
  - SQLite WAL/SHM files (`*.db-wal`, `*.db-shm`) are gitignored;
    `canvas.db` itself is git-committable.
- **Legacy migration on first boot.** Existing
  `.pmx-canvas/state.json`, root `.pmx-canvas.json`,
  `.pmx-canvas/snapshots/`, `.pmx-canvas-snapshots/`, and blob
  files are imported into the SQLite database and renamed to
  `.bak` on first start. The migration is idempotent and only
  runs when the DB is empty.
- **HTTP node create accepts `?type=` query string.** `POST
  /api/canvas/node?type=html-primitive` with the body's `data`
  fields is accepted as an alternative to passing `type` in the
  body — handy for `curl` and shell-based agents. The body form
  still wins when both are present.

### Changed

- **Docked nodes are excluded from layout collision validation.**
  `validateCanvasLayout` no longer flags `dockPosition !== null`
  nodes as overlap or containment violations. Docked HUD-style
  nodes intentionally sit on top of canvas content; the validator
  now models that.
- **Docked nodes are treated as arrange-locked.** `arrange()`
  now skips translating nodes with `dockPosition !== null` along
  with pinned and explicitly arrange-locked nodes. Dock geometry
  is anchored to the HUD layer, not the world grid.
- **Schema kebab-case aliases include plural forms.** `--embedded-
  node-ids`, `--embedded-urls`, and `--slide-titles` are now
  documented aliases for the array-shaped HTML sidecar fields,
  alongside the existing singular `--embedded-node-id`,
  `--embedded-url`, and `--slide-title`.
- **Bun engine bumped to `>=1.3.14`.** `package.json#engines.bun`
  raised from `>=1.3.12` to `>=1.3.14` to pick up the
  `bun:sqlite` improvements the new persistence layer depends on.

### Internal

- Regression coverage for: `validateCanvasLayout` ignoring docked
  nodes as collision candidates, html primitive node creation
  accepting the documented query-string `?type=` form, and the
  existing canvas-state and operations suites continuing to pass
  against the SQLite-backed persistence (including snapshot
  save/restore, blob round-trip, and undo/redo history).

## [0.1.22] - 2026-05-12

CLI ergonomics and response-size polish on top of 0.1.21. Adds a
`pmx-canvas diagram add` alias, declares kebab-case aliases for the
HTML sidecar fields in the schema, advertises those flags in `node
add --help --type html`, elides full file bodies from compact node
responses, validates presentation theme names with a clear error,
and improves keyboard focus inside present mode.

### Added

- **`pmx-canvas diagram add` CLI alias.** A thin wrapper that
  delegates to `pmx-canvas external-app add --kind excalidraw` so
  diagram creation has a discoverable top-level command. The `diagram`
  subcommand is now registered in `AGENT_COMMANDS` and surfaces in
  `pmx-canvas --help`. The help text for `diagram add` notes the
  equivalence so agents can switch between the two without guessing.
- **`node add --help --type html` advertises sidecar flags.** The
  help output now includes a dedicated "HTML sidecar flags" section
  listing `--summary`, `--agent-summary`, `--description`,
  `--presentation true`, `--slide-title`, and `--embedded-node-id`,
  matching the sidecars added in 0.1.21.
- **Kebab-case aliases for HTML sidecar fields in
  `canvas_describe_schema`.** The schema entries for `agentSummary`,
  `embeddedNodeIds`, `embeddedUrls`, and `slideTitles` now declare
  the corresponding kebab-case flag names so agents reading the
  schema discover the CLI shape without trial and error.

### Changed

- **Compact node responses elide file content.**
  `serializeCanvasNodeCompact` replaces a file node's full
  `data.fileContent` with `{ omitted: 'file-content', bytes,
  lineCount, sha256 }`. Agents that hit `canvas_get_node`,
  `canvas_get_layout`, or batch-style responses without
  `full: true` no longer re-receive the file body on every read;
  the file `path` is still exposed as `content` so the node remains
  fetchable.
- **Presentation theme names are validated.** Passing an invalid
  `theme` (or `theme.base`) to a `presentation` primitive now
  fails fast with a clear "use canvas, midnight, paper, aurora, or
  a custom theme object" message instead of silently falling
  through to a default. The HTTP `POST /api/canvas/node?type=html-
  primitive` endpoint wraps `buildHtmlPrimitive` in a try/catch and
  returns a 400 with the message.
- **Present-mode keyboard focus is tighter.** Tabbing inside the
  presentation overlay now jumps to the Exit button instead of
  escaping to the underlying canvas, Space and Enter on the Exit
  button no longer trigger slide navigation, and the overlay
  re-focuses itself when keyboard focus drifts outside. The deck
  iframe loses its 18px corner radius in present mode for an
  edge-to-edge fullscreen frame.

### Internal

- Regression coverage for: `node add` forwarding HTML sidecar flags
  through to the underlying html node, `node add --help --type
  html` advertising the new flags, `diagram add` always invoking
  the Excalidraw external app alias, `diagram` routing through the
  agent CLI (not the server-startup path), presentation primitives
  rejecting unknown theme names, and batch `file` node add
  responses returning compact `file-content` metadata instead of
  the full body.

## [0.1.21] - 2026-05-09

HTML communication maturity pass on top of 0.1.20. Adds a
`presentation` primitive kind (PowerPoint-style decks with themes),
turns every html node into a first-class agent context surface with
semantic sidecars (summary, agent summary, description, slide
titles, embedded refs), wires a real Present-mode overlay with
iframe-focused keyboard navigation and a live theme bridge, and
routes the `pmx-canvas html` subcommand correctly through the agent
CLI.

### Added

- **New `presentation` HTML primitive kind.** `canvas_add_html_primitive
  --kind presentation` generates a PowerPoint-style fullscreen deck
  inside the standard sandboxed `html` node and persists the deck
  metadata (`presentation: true`, `slideCount`, `slideTitles`,
  optional `presentationTheme`). Themes: `canvas`, `midnight`,
  `paper`, `aurora`, or a custom color object with `bg`, `panel`,
  `surface`, `border`, `text`, `textSecondary`, `textMuted`,
  `accent`, and `colorScheme`. The MCP canvas now exposes 19 HTML
  primitives (was 18).
- **HTML node semantic sidecars.** Every html node can now carry
  agent-readable metadata that agents see without parsing the
  iframe payload: `summary`, `agentSummary`, `description`,
  `presentation`, `slideTitles`, `embeddedNodeIds`, `embeddedUrls`.
  Same surface lands on CLI (`pmx-canvas node add --type html
  --summary "..." --agent-summary "..." --description "..."
  --presentation true --slide-title "..." --embedded-node-id ...`),
  HTTP `POST /api/canvas/node`, MCP `canvas_add_html_node`, SDK
  `PmxCanvas.addHtmlNode()`, and `canvas_describe_schema`.
  `agent-context` and `canvas://pinned-context` now expose this
  metadata for HTML nodes.
- **Auto-derived `contentSummary` for html nodes.** When the agent
  doesn't supply an explicit summary, PMX runs the rendered HTML
  through a new `summarizeHtmlText()` (in
  `src/server/html-node-summary.ts`) to extract a bounded plain-
  text summary that drives search, pinned context, and spatial
  context. `normalizeHtmlNodeSemanticData()` keeps existing
  provenance and semantic fields stable across edits.
- **Browser-side Present mode.** Presentation-marked html nodes
  surface a Present button in `ExpandedNodeOverlay` that opens a
  fullscreen overlay with the deck iframe focused. Arrow keys,
  Page Up/Down, Space, Home, and End are forwarded into the iframe
  via a token-scoped postMessage bridge, and pressing Escape inside
  the iframe exits via the same bridge. A live theme bridge
  re-injects the canvas theme tokens into the iframe whenever the
  theme changes, so present mode reflects light/dark toggles
  instantly.
- **`html-primitives.md` skill reference.** New 132-line authoring
  guide under `skills/pmx-canvas/references/` covers when to use
  primitives versus `canvas_add_html_node` versus
  `canvas_build_web_artifact`, the catalog, and shared design
  language.

### Changed

- **`canvas_add_html_node` clarifies presentation is opt-in.** The
  MCP tool description now states explicitly that presentation
  mode is opt-in (pass `presentation: true` or use the
  `presentation` primitive) — normal html nodes remain the default
  for reports, widgets, and bespoke visualizations.
- **Auto-fit no longer shrinks presentation html nodes.** Like
  graph and json-render frames, presentation-marked html nodes
  keep their explicit width and height so decks aren't squeezed
  by the content-fit pass.
- **`pmx-canvas html` subcommand routes through the agent CLI.**
  Same fix as the earlier `fit` and `screenshot` routing issues —
  `html` is now in the `AGENT_COMMANDS` set in `src/cli/index.ts`
  so it doesn't get treated as a server-startup invocation.

### Internal

- Regression coverage for: HTML node semantic sidecars persisting
  through CLI/HTTP/MCP, presentation primitives storing slide
  metadata and theme metadata (named + custom), agent context
  exposing html sidecars and presentation metadata, auto-fit
  excluding presentation html frames, the `html` CLI routing,
  client-side present-mode behavior (only explicit presentation
  html nodes can present; theme bridge injected; srcdoc marker
  distinguishes review vs present mode), live theme update on
  present-mode iframe (e2e), and present mode focusing iframe
  keyboard navigation while hiding review hints (e2e).

## [0.1.20] - 2026-05-06

A bigger feature release. Adds 18 reusable HTML communication
primitives (choice grids, plans, review sheets, system maps, design
sheets, decks, explainers, status reports, throwaway editors…) so
agents can stop reaching for long markdown for structured artifacts,
introduces text annotations alongside the existing pen/eraser, makes
expanded mcp-app/webpage/json-render/graph viewers stretch to fill
the overlay, fixes grid arrange to respect grouped children, and
extracts the project-tour demo to a declarative JSON seed.

### Added

- **`canvas_add_html_primitive` and 18 communication primitives.**
  A new MCP tool plus CLI `html primitive add` / `html primitive
  schema` and HTTP `POST /api/canvas/node` with `{type:
  "html-primitive", kind, data}` (or the alternative `{type:
  "html", primitive: kind, data}`) generate sandboxed `html` nodes
  from named primitives: `choice-grid`, `plan-timeline`,
  `review-sheet`, `pr-writeup`, `system-map`, `code-walkthrough`,
  `design-sheet`, `component-gallery`, `interaction-prototype`,
  `flowchart`, `deck`, `illustration-set`, `explainer`,
  `status-report`, `incident-report`, `triage-board`,
  `config-editor`, `prompt-tuner`. The MCP canvas now exposes 42
  tools (was 41). `canvas_describe_schema` adds an `htmlPrimitives`
  array describing each primitive's data shape.
- **Text annotations.** The annotation toolbar gains a third tool
  alongside pen and eraser. Text annotations render as SVG `<text>`
  using the `--c-annotation` token, persist alongside freehand
  strokes (`type: 'text'` on `CanvasAnnotation`), and route through
  the same HTTP create/delete + canvas-state undo/redo paths as the
  freehand layer.
- **Declarative demo seed (`src/server/demo-state.json`).** The
  project-tour demo is now a 28KB JSON snapshot loaded by a small
  `demo.ts` shim, replacing the 800-line imperative seed. Editing
  the tour is now a JSON edit, and the unit tests exercise the
  loader and verify a stable grouped layout.
- **Install section in the README.** Documents `bunx pmx-canvas`,
  `bun add -g pmx-canvas`, `bun add pmx-canvas` (for the SDK), and
  `npm install -g pmx-canvas`, plus the Bun-on-PATH caveat (the
  CLI uses a `#!/usr/bin/env bun` shebang). (Released as commits
  `f9449e5`, `fe0843c`.)

### Changed

- **Expanded mcp-app / webpage / json-render / graph viewers
  stretch to fill the overlay.** `ExpandedNodeOverlay` now wraps
  embedded viewers in a flex container, json-render and graph
  viewers receive `?display=expanded` in the URL plus a
  `window.__PMX_CANVAS_JSON_RENDER_DISPLAY__` global, and a new
  `useChartFrameHeight()` hook computes available content height
  dynamically. Expanded charts no longer leave a white band at the
  bottom of the overlay.
- **Grid arrange preserves grouped child offsets.** The arrange
  algorithm in the new shared `auto-arrange.ts` excludes grouped
  children from translation. Previously the parent group was moved
  *and* the child was moved relative to it, double-translating the
  child off-screen. Undo restores the original positions exactly.
- **CommandPalette gains a "New note" markdown shortcut.** Quick-
  add a `markdown` node from the palette with the standard
  520×360 default size.

### Internal

- Regression coverage for: HTML primitive CLI/MCP creation
  producing searchable html nodes with primitive metadata, text
  annotation persistence and HTTP create/delete, grid arrange
  preserving grouped child offsets through the operation and its
  undo, declarative demo seed loading into a stable grouped layout,
  graph chart-height absent unless explicitly provided, and
  expanded graph nodes stretching content to the overlay frame
  (e2e), plus pen and text annotations starting over nodes (e2e).

## [0.1.19] - 2026-05-05

Snapshot ergonomics and reference-doc distribution. Adds `before` /
`after` ISO timestamp filters on snapshot listing across CLI, HTTP,
and MCP, ships the `docs/` reference tree inside the npm tarball so
consumers see the same surface docs as the repo, and surfaces the
existing trace-field flags in `node update --help`. Also lands the
deflake of the MCP-app fullscreen reopen e2e (originally
`LRN-20260505-001`) — 9/20 → 50+/50 stability via a retry-on-stuck-
iframe helper.

### Added

- **`pmx-canvas snapshot list --before / --after`.** Both flags
  accept ISO 8601 timestamps and filter against `snapshot.createdAt`.
  Same surface lands on `GET /api/canvas/snapshots?before=&after=`,
  `RemoteCanvasAccess.listSnapshots()`, and the `canvas_list_snapshots`
  MCP tool schema. The CLI help (`pmx-canvas snapshot list --help`)
  now lists the new flags alongside `--limit`, `--query`, and
  `--all`.
- **`docs/` shipped in the npm tarball.** The package `files`
  allowlist now includes `docs/`, so consumers installing
  `pmx-canvas` see the same `docs/cli.md`, `docs/http-api.md`,
  `docs/mcp.md`, `docs/node-types.md`, and `docs/sdk.md` reference
  files that ship in the repo.
- **`node update --help` advertises trace flags.** The CLI help now
  documents `--tool-name` / `--toolName`, `--category`, `--status`,
  `--duration`, `--result-summary` / `--resultSummary`, and `--error`
  so agents discover trace-field updates without reading the source
  or schema.

### Fixed

- **MCP-app fullscreen reopen e2e is no longer flaky.** The
  visibility check for the fixture editor used to race the ext-app
  bridge handshake — if the iframe started parsing before the
  parent registered its postMessage listener, the iframe's
  `ui/initialize` request was lost and `app.connect()` hung. The
  test now wraps the assertion in a retry-on-stuck-iframe helper
  that closes and reopens the fullscreen overlay (each remount is
  independent of the prior failed handshake), with three 5s
  attempts to match the original 15s budget. Pass rate moved from
  9/20 to 50+/50 consecutive runs.

### Internal

- Regression coverage for: snapshot list before/after filtering at
  the canvas-state layer and through the CLI, snapshot list help
  advertising the new flags, `node update --help` advertising
  trace flags, the `docs/` allowlist entry surviving in
  `package.json` for npm consumers, and the existing arrange
  operation recording as a single undoable history entry.

## [0.1.18] - 2026-05-05

Token-budget polish on top of 0.1.17. Full-mode MCP responses for
hosted external-MCP-app nodes now elide the rendered shell HTML in
favor of a compact `{ omitted, resourceUri, bytes, sha256 }` summary,
so an agent that asks for `full: true` no longer re-receives the same
ext-app shell HTML on every read. Adds a dedicated
`excalidraw-diagram-authoring.md` skill reference and folds the
freehand annotation feature into the README's main feature list.

### Added

- **`serializeCanvasNodeForAgent` / `serializeCanvasLayoutForAgent`.**
  New agent-facing serializers wrap the existing
  `serializeCanvasNode` / `serializeCanvasLayout` helpers and replace
  hosted ext-app shell HTML (`mcp-app` nodes in `ext-app` mode that
  carry a `resourceUri`) with a `{ omitted: 'external-mcp-app-html',
  resourceUri, bytes, sha256 }` descriptor. The MCP server uses
  these wrappers for `canvas_get_node` (full), `canvas_get_layout`
  (full), and the full-payload branch of every add-style response.
  Non-external-app HTML — `html` nodes, bundled web-artifact
  output — is preserved exactly as before.
- **`skills/pmx-canvas/references/excalidraw-diagram-authoring.md`.**
  A 145-line authoring guide for `canvas_add_diagram` covering shape-
  level `label` format, sizing and camera rules, the pastel palette,
  and common pitfalls. The SKILL points to it from the diagram
  guidance section.

### Changed

- **README adds an `03 / Annotate` section.** The annotation feature
  shipped in 0.1.17 is now part of the main README feature list
  alongside Curate / Mix / Control / Save / Any agent. Subsequent
  sections were renumbered (Control your context → 04, Save → 05,
  Any agent → 06).

### Internal

- Regression coverage for: agent-mode node serialization eliding
  hosted ext-app shell HTML, agent-mode layout serialization not
  repeating the ext-app shell across multiple nodes, non-external-
  app HTML payloads being preserved unchanged, and `canvas_get_node`
  / `canvas_get_layout` full-mode elision through the MCP server.

## [0.1.17] - 2026-05-04

Adds a freehand annotation layer so humans can draw directly on the
canvas and agents read compact spatial annotation context (bounds,
target nodes, optional label) without seeing the raw ink. Excalidraw
bound-text → label hoisting now covers the full set of canonical and
shorthand shapes the hosted app emits, and the `html` node type gets
its first-class entry in `canvas_describe_schema` plus a CLI
`--content` alias that maps to `data.html`.

### Added

- **Freehand canvas annotations.** A new top-level annotation layer
  lets humans draw freehand strokes on the canvas with pen and
  eraser tools wired into the toolbar. Annotations live alongside
  nodes and edges in `canvasState` (their own `addAnnotation` /
  `removeAnnotation` history operations), persist into snapshots,
  and are rendered as SVG paths whose default `currentColor` stroke
  follows the active theme via a new `--c-annotation` token.
  Surfaces:
  - HTTP: `POST /api/canvas/annotation`, `DELETE
    /api/canvas/annotation/:id`.
  - MCP: `canvas_remove_annotation` (the canvas now exposes 41 MCP
    tools, was 40).
  - Client: pen / eraser toolbar buttons with theme-aware iconography
    and an `AnnotationLayer` that renders the strokes.
- **Spatial annotation context for agents.** Each pinned-context /
  spatial-context read now includes a compact
  `SpatialAnnotationContext` per annotation: `id`, `label`,
  `bounds`, `targetNodeIds`, `targetNodeTitles`, and `target`
  summary. Agents see what the annotation *circles* (which nodes it
  overlaps), not the freehand path itself, keeping the read budget
  small while still letting the agent act on the human's intent.
- **HTML node schema entry in `canvas_describe_schema`.** The `html`
  node type added in 0.1.15 now appears in the schema tour with a
  documented `html` field, `--content` / `--stdin` aliases, the
  sandboxed-iframe note, and an example payload.
- **CLI `--content` alias for HTML nodes.** `pmx-canvas node add
  --type html --content '<main>Hello</main>'` is accepted as a
  shorthand for setting `data.html` (also supported via `--stdin`).

### Changed

- **Excalidraw bound-text → container label hoisting now covers
  every canonical shape.** The diagram preset
  (`normalizeExcalidrawElementsForToolInput`) hoists text into a
  `rectangle` / `ellipse` / `diamond` container's `label` for all
  four patterns the hosted app emits: the canonical
  `containerId`-pointing text, the centered-container variant,
  pre-existing shorthand labels (preserved as-is), and the
  `boundElements`-only path where the text lacks a back-reference.
  Text alignment and vertical-alignment hints are forwarded into
  the label when present.

### Internal

- Regression coverage for: annotation persistence and removal in
  `canvasState`, annotation undo/redo history operations,
  annotation create/delete over HTTP, html-content CLI alias
  mapping, all four Excalidraw bound-text patterns, html node
  rendering from server state in the browser (e2e), annotation
  theme contrast plus eraser flow (e2e), and annotation toolbar
  actions preserving the active light theme (e2e).

## [0.1.16] - 2026-05-04

Live-context-dock and undo-history hygiene pass on top of 0.1.15. The
context dock now renders the actual pinned nodes instead of falling back
to stale context-card data, auto-focus from ext-app opens stops
polluting undo history, and a couple of HTTP endpoints reject malformed
payloads instead of creating blank or empty nodes.

### Added

- **`ContextNode` renders the active pinned nodes.** A new exported
  `normalizePinnedContextDisplay()` produces a stable `{id, title,
  summary, kind, path}` shape per pinned node, and the component now
  takes a `pinnedNodes` prop. The dock falls back to the previous
  context-card data only when no nodes are pinned, so what the agent
  reads via `canvas://pinned-context` and what the human sees in the
  dock are now the same view.
- **`StatusNode` exposes `getStatusDisplayPhase()` with a documented
  fallback chain.** The display phase falls back `phase → content
  → status → 'idle'` and is shared by the inline node, the summary,
  and any consumer that needs the phase shown to the user.

### Changed

- **`ContextPinBar` is mutually exclusive with the Updates panel.**
  Like the docked context node, the floating pin bar now hides while
  the right-edge attention history panel is open so the two surfaces
  no longer collide on the same anchor.
- **Browser-driven viewport updates support `recordHistory: false`.**
  Client `focusNode(id, options)` and the matching
  `commitViewportWithOptions()` thread an optional
  `{ recordHistory: false }` flag through to `POST
  /api/canvas/viewport`, which now wraps the mutation in
  `withSuppressedRecording` when the flag is set. Auto-focus
  triggered by ext-app opens uses this path so opening an external
  app no longer fills undo history with viewport churn.

### Fixed

- **HTML nodes reject non-string `html` payloads.** `POST
  /api/canvas/node` and the matching MCP path now return a 400
  with a clear error when an html node is created with `html` (or
  `data.html`) set to a non-string value, instead of accepting the
  payload and producing a blank node.
- **Group creation rejects missing child IDs.** `POST
  /api/canvas/group` (and `canvas_create_group`) no longer silently
  creates an empty group when one or more of the requested children
  do not exist; it returns a 400 listing the missing IDs.

### Internal

- Regression coverage for: client status-node display-phase fallback,
  ext-app auto-focus history suppression on the client side, the
  context dock rendering pinned nodes (e2e), HTML-node payload type
  validation over HTTP, group-create child-presence validation over
  HTTP, and the `recordHistory: false` flag on the viewport
  endpoint.

## [0.1.15] - 2026-05-03

A bigger release focused on right-sizing what flows through MCP and the
canvas state file. Adds an `html` node type, sidecar blob storage so
rich ext-app payloads stay out of the main `state.json`, compact-by-
default MCP responses with an opt-in `full` mode, `canvas_gc_snapshots`,
a shared `getCanvasNodeKind` classifier so pinned reads tell agents the
real kind of `mcp-app` subtypes, web-artifact source context for pinned
reads, an extracted demo module, and a five-file `docs/` reference set.
The README, AGENTS.md, and CLAUDE.md catch up to the new shape.

### Added

- **`html` node type and `canvas_add_html_node` MCP tool.** Adds a
  dedicated HTML node renderer that sandboxes user-authored markup in
  an iframe and injects canvas theme tokens (`--c-*` plus
  `--color-*` aliases) so embedded content inherits the theme. Token
  values are sanitized before interpolation. `canvas_add_node` now
  also accepts `type: 'html'` for parity, with `canvas_add_html_node`
  the preferred entry point. MCP tool count is now 40 (was 39).
- **Snapshot list filtering and `canvas_gc_snapshots`.**
  `canvas_list_snapshots` accepts options (`limit`, `before`,
  `after`), and `canvas_gc_snapshots({keep, dryRun})` deletes older
  snapshots while keeping the newest N. CLI `pmx-canvas snapshot
  list` and `pmx-canvas snapshot gc` expose the same surface; HTTP
  endpoints support both.
- **Sidecar blob storage for large ext-app payloads.** When an
  ext-app field on a node would exceed the configured threshold
  (default 2048 bytes; override via
  `PMX_CANVAS_BLOB_THRESHOLD_BYTES`), the value is written to
  `.pmx-canvas/blobs/<sha>.json` and replaced with a checksum
  reference in the main `state.json`. Blob refs are reinflated
  transparently on read, with a checksum-mismatch warning if the
  sidecar file has been tampered with.
- **`getCanvasNodeKind()` shared classifier.** New
  `src/shared/canvas-node-kind.ts` returns
  `'web-artifact' | 'external-app' | 'mcp-app' | <type>` so pinned
  reads, agent context, and CLI output report the real subtype of
  `mcp-app` nodes (web-artifact viewers vs. external apps vs. plain
  hosted content). `canvas://pinned-context` now includes `kind` for
  every node.
- **Web-artifact source context on pinned reads.** When a pinned
  node is a web-artifact, agent context now exposes a bounded source
  summary (`buildWebArtifactSourceContext`): a capped list of source
  filenames plus a truncated preview, instead of inlining the full
  bundled HTML. Total file count is preserved even when the list is
  truncated.
- **Standalone reference docs.** New `docs/cli.md`,
  `docs/http-api.md`, `docs/mcp.md`, `docs/node-types.md`, and
  `docs/sdk.md` document each surface in detail alongside the
  README.
- **Extracted demo module (`src/server/demo.ts`).** The project-tour
  demo seed is now its own module with `seedDemoCanvas()` exported
  and unit-tested, so contributors can read and iterate on the
  demo without spelunking through the server boot path.
- **DockedNode context dock with item-count badge.** The dock
  surfaces a pill with the count of pinned cards plus aux tabs, and
  the dock and the right-edge Updates panel are mutually exclusive
  (one open at a time) so they no longer collide on the same anchor.
- **Trace field aliases on `node update`.** `node update` accepts
  both camel (`--toolName`) and kebab (`--tool-name`) variants for
  trace fields, matching the `node add` flag style.

### Changed

- **MCP responses are compact by default.** `canvas_add_node`,
  `canvas_get_node`, `canvas_get_layout`, and `canvas_batch` now
  return compact node/layout payloads (id, type, position, size,
  pinned, kind, plus a small data digest) by default. Pass
  `full: true` (or `verbose: true`) to opt into the full payload.
  This keeps response token counts stable for agents iterating over
  large boards.
- **README reframed around "moldable canvas" + curation flow.** The
  README opens with a moldable-canvas summary, calls out
  curation-as-communication, and adds two top-level sections:
  `01 / Curate` (drag, group, pin) and `02 / Mix any data source`.
- **AGENTS.md and CLAUDE.md updated for the new tool set.** Both
  guidance files now list `canvas_add_html_node` and
  `canvas_gc_snapshots` and the new `html` node type. Quick-start
  shows `bun run dev:demo` for the project-tour board.

### Internal

- Regression coverage for: snapshot list filtering and gc through
  CLI / HTTP / MCP, blob-sidecar persistence for large ext-app
  payloads with opt-in full reads, pinned-context `kind`
  serialization for native, graph, and mcp-app subtype nodes,
  web-artifact pinned context returning a bounded source-file
  summary instead of bundled HTML, capped source file metadata
  preserving total count, trace field camel/kebab alias forwarding
  on update, demo seeding, and external-app kind serialization
  for pinned context consumers.

## [0.1.14] - 2026-05-02

External-MCP-app and trace-node ergonomics on top of 0.1.13. Trace node
fields land as top-level inputs across CLI / HTTP / MCP / SDK,
`canvas_open_mcp_app` and `canvas_add_diagram` gain `nodeId` for
update-in-place plus `timeoutMs` for cold external servers, expanded
mcp-app frames receive the matching host context, and ext-app result
streaming no longer pollutes undo/redo history.

### Added

- **Trace node fields on the add/update surfaces.** `pmx-canvas node add
  --type trace` now accepts `--toolName`, `--category`, `--status`,
  `--duration`, `--resultSummary`, and `--error` flags. The same fields
  are accepted top-level on `POST /api/canvas/node`, `PATCH
  /api/canvas/node/<id>`, MCP `canvas_add_node`, and SDK
  `PmxCanvas.addNode()`/`updateNode()`. Updates merge per-field through
  `mergeTraceNodeDataFields` so partial patches keep the rest intact.
- **`canvas_open_mcp_app` and `canvas_add_diagram` accept `nodeId` for
  update-in-place.** Passing an existing `mcp-app` ext-app node id
  closes the previous session and reuses the node id, title, and
  geometry instead of creating a new node. Available on MCP, HTTP
  `POST /api/canvas/mcp-app` and `POST /api/canvas/diagram`, and CLI
  `external-app add --node-id` (also `--nodeId` / `--id`).
- **`canvas_open_mcp_app` and `canvas_add_diagram` accept `timeoutMs`.**
  The value is forwarded to the external MCP client's `connect()` and
  `listTools()` calls so cold external app servers don't fail under
  the default request timeout. CLI `external-app add` exposes the
  same flag as `--timeout-ms`. The MCP error message for a
  client-cancelled `canvas_add_diagram` now points users at this
  knob.
- **`pmx-canvas external-app add --elements` alias.** `--elements`
  is now accepted as an alias for `--elements-json`.

### Changed

- **Excalidraw bound text is folded into container labels.** When a
  text element references a container (`containerId`) that supports a
  native label — `rectangle`, `ellipse`, or `diamond` — the diagram
  preset now hoists the text into the container's `label` field
  instead of leaving a separate text element behind. This restores
  the native Excalidraw shape so the hosted app renders the label as
  expected. Other container shapes still keep bidirectional
  `boundElements` references.
- **Expanded mcp-app frames receive `fullscreen` host context.**
  `ExpandedNodeOverlay` now passes `expanded={true}` to `McpAppNode`
  for `mcp-app`, `json-render`, and `graph` nodes; `ExtAppFrame`
  forwards it to the bridge as a `host-context-change` so external
  apps know when they're rendered fullscreen versus inline.

### Fixed

- **Ext-app runtime result streaming no longer pollutes undo/redo.**
  Streaming HTML updates and result-handling for hosted external apps
  now run through `canvasState.withSuppressedRecording()` so undo no
  longer needs to walk through every intermediate ext-app html
  patch. Opening an ext-app remains a user-visible history step.

### Internal

- Regression coverage for: trace fields landing on add and patch
  through CLI / HTTP / MCP, Excalidraw bound-text → container label
  hoisting (including centered container text), `external-app add`
  accepting the `--elements` alias and an existing node target,
  `canvas_add_diagram` updating an existing Excalidraw node in
  place, and ext-app result streaming preserving redo history after
  an undo.

## [0.1.13] - 2026-05-02

Live-collaboration polish on top of 0.1.12. Server-driven SSE updates no
longer reset the user's viewport, the MCP server hot-promotes itself to
a daemon-backed access when one shows up later, agent-authored trace
nodes get first-class schema for the fields the renderer reads,
`canvas_batch` exposes partial-failure envelopes and bare-step refs,
`canvas_restore` returns a compact summary, and the web-artifact init
path stops leaking macOS `sed -i ''` backup files into Linux projects.

### Added

- **First-class trace node fields in `canvas_describe_schema`.** The
  trace `add` schema now lists `toolName`, `category`, `status`,
  `duration`, `resultSummary`, and `error` as documented optional
  fields, with the same defaults the renderer uses. Trace rendering was
  also extracted to `src/client/nodes/trace-model.ts` so the
  field-fallback contract is unit-testable.
- **MCP can hot-promote to a daemon.** `refreshCanvasAccess()` is
  exported from the canvas-access module and called on every
  `ensureCanvas()` after the first. If a workspace canvas daemon comes
  online after the MCP server started in local mode, the MCP switches
  to the remote backend without losing its tool registration. Resource
  notifications now track local vs remote subscriptions independently
  so a refresh does not double-subscribe.
- **Web-artifact build response carries a completion timestamp.**
  `WebArtifactCanvasBuildResult` and the `/api/canvas/web-artifact`
  HTTP response now include `completedAt` (ISO 8601) so agents that
  trigger long builds can correlate their request with the response.
- **`canvas_build_web_artifact` schema documents `timeoutMs` and cold-
  build behavior.** The schema lists `timeoutMs` as the subprocess
  timeout (distinct from the MCP client request timeout) and adds a
  note that cold builds can exceed the default 60s MCP client timeout.

### Changed

- **Server SSE layout updates no longer clobber the user's pan/zoom.**
  `applyServerCanvasLayout` only re-applies the server viewport when
  the caller explicitly opts in via `{ applyViewport: true }`. The
  `canvas-layout-update` SSE handler now only opts in on the very
  first layout sync; later updates from agent or HTTP mutations leave
  the user's current viewport alone.
- **`canvas_restore` returns a compact summary instead of the full
  layout.** Restoring a snapshot now responds with `{ok, restored,
  summary: { ... }}` containing node and edge counts, pinned ids, and
  group counts. Use `canvas_get_layout` afterwards if the full layout
  is needed.
- **`canvas_batch` exposes partial-failure envelopes.** When the batch
  endpoint returns a structured failure body (HTTP non-2xx with an
  object payload), the MCP tool surfaces that body to the caller
  instead of throwing. Bare `$step` references in batch payloads now
  resolve to that step's `id`, matching the ergonomic
  `{from: '$step1', to: '$step2'}` pattern.
- **Diagram preset keeps Excalidraw text elements as text.** The
  bound-text → container `label` conversion added in 0.1.10 has been
  removed; text elements now stay as text elements while
  `boundElements` references are kept bidirectional, restoring the
  Excalidraw-native shape the MCP app expects.

### Fixed

- **`init-artifact.sh` no longer leaks literal `''` backup files on
  Linux.** The script now wraps `sed -i` in a `sed_in_place` function
  that picks the right syntax per OS instead of relying on a
  `$SED_INPLACE` variable that contained a literal empty argument on
  macOS and broke under word-splitting on Linux.
- **Web-artifact build cleans up pre-existing literal `''` files.**
  Reusable build projects scaffolded by older versions of the init
  script may still carry `index.html''`-style stragglers. The bundle
  step now removes any literal-`''`-suffixed files in the project
  directory before delegating to Parcel.

### Internal

- Regression coverage for: trace-model field fallbacks, applying server
  layouts without auto-applying viewport plus the explicit
  initial-sync path, MCP local→remote daemon promotion, `canvas_batch`
  bare-ref resolution and partial-failure envelopes, `canvas_restore`
  compact summary shape, Excalidraw bound-text repair without dropping
  text elements, and the `init-artifact.sh` sed-backup cleanup.

## [0.1.12] - 2026-05-02

MCP/canvas state-sharing pass on top of 0.1.11. The MCP server now
attaches to an already-running canvas daemon for the current workspace
instead of spinning up a parallel in-process state, so HTTP-created
nodes and browser pins show up immediately in MCP responses and emit
the matching resource notifications. The SDK's port binding is also
hardened so explicit `port:` requests no longer silently land on a
fallback port.

### Added

- **`startCanvasServer({ allowPortFallback: false })` and SDK port
  determinism.** The HTTP server option lets callers opt out of the
  fallback-port walk. The Bun SDK's `PmxCanvas.start()` and
  `PmxCanvas.startAutomationWebView()` now pass this flag, so when an
  SDK consumer says `createCanvas({ port: 4313 })` they either bind to
  4313 or fail loudly — preventing two SDK instances or an SDK + a
  daemon from racing onto silently different ports.
- **`CanvasAccess` abstraction with local + remote backends.** A new
  `src/mcp/canvas-access.ts` module defines the interface the MCP
  server uses to talk to canvas state. `LocalCanvasAccess` wraps an
  in-process `PmxCanvas` (legacy behavior); `RemoteCanvasAccess` talks
  to an existing daemon over HTTP and consumes its SSE stream. The
  factory probes for an existing canvas server in the workspace before
  starting a new one.

### Changed

- **MCP server defers to an existing canvas daemon as the state
  authority.** When `pmx-canvas --mcp` boots in a workspace that
  already has a canvas server running on the agreed port, the MCP
  process now reads and writes through that daemon's HTTP API instead
  of starting its own canvas. Nodes created via the daemon's HTTP API
  (or by a human in the browser) are visible to MCP queries
  immediately, and SSE events from the daemon are translated into
  MCP `notifications/resources/updated` calls for `canvas://layout`,
  `canvas://summary`, `canvas://spatial-context`, `canvas://history`,
  `canvas://code-graph`, and `canvas://pinned-context`.

### Internal

- Regression coverage for: `canvas_add_node` strict-size persistence
  through MCP, an MCP session using an existing daemon as the state
  authority for HTTP-created nodes, and HTTP node creation broadcasting
  a live `canvas-layout-update` SSE event.

## [0.1.11] - 2026-05-02

Agent ergonomics + chart polish on top of 0.1.10. Adds a `--strict-size`
mode for nodes that should scroll instead of auto-fit, surfaces
`pmx-canvas json-render` and `pmx-canvas screenshot` as top-level CLI
shortcuts, lets graph nodes hide legends and pie labels for compact
tile layouts, propagates explicit geometry to reused MCP-app nodes, and
folds Excalidraw bound text into container labels before sending it
through the diagram MCP.

### Added

- **`--strict-size` / `--scroll-overflow` for node create and update.**
  All node types now accept `strictSize` to keep the explicit
  `width`/`height` frame fixed and scroll overflowing content instead of
  letting the canvas auto-fit the node to its content. Surfaced through
  CLI flags, HTTP `POST/PATCH /api/canvas/node`, dedicated json-render
  and graph endpoints, and MCP tools (`canvas_add_node`,
  `canvas_add_json_render_node`, `canvas_add_graph_node`).
  `canvas_describe_schema` and `canvas://schema` advertise the field on
  markdown, webpage, and graph entries with kebab-case aliases.
- **`pmx-canvas json-render` top-level CLI command.** Agent-friendly
  shortcut for the json-render schema/example explorer. Supports
  `--schema`, `--summary`, `--component <name>`, `--field <name>`, and
  `--example`/`--examples`, mirroring the existing `node schema --type
  json-render` data in a more direct shape.
- **`pmx-canvas screenshot` top-level CLI command.** Shorthand for
  `pmx-canvas webview screenshot`, with the same `--output`,
  `--format`, and `--quality` flags. Routes through the agent CLI like
  the other top-level subcommands.
- **`showLegend` / `showLabels` chart display flags.** Graph node
  payloads now accept `showLegend` and `showLabels` booleans that
  cascade through CLI (`--show-legend`, `--show-labels`), HTTP, MCP,
  and the json-render chart components. Set `showLegend: false` for
  compact tile dashboards or `showLabels: false` to hide pie slice
  labels.
- **Skill catches up to the new CLI surface.** The agent-facing
  `skills/pmx-canvas/SKILL.md` now documents `pmx-canvas screenshot`,
  `pmx-canvas json-render`, the `--strict-size` flag, and the chart
  display flags, so agents do not have to discover them by reading the
  CHANGELOG.

### Changed

- **Reused MCP-app nodes accept explicit geometry on reopen.** When
  `canvas_open_mcp_app` (or the workbench `ext-app-open` SSE event)
  reopens an existing mcp-app node and the call passes `x`, `y`,
  `width`, or `height`, the server now applies that geometry to the
  existing node instead of leaving the original frame in place. This
  lets agents resize a previously created Excalidraw or other reusable
  app node with a single call.
- **Compact json-render charts trim whitespace.** Bar, line, area,
  scatter, pie, radar, stacked-bar, and composed charts share new
  `chartMargin`, `polarChartMargin`, `axisTickMargin`, and
  `legendMargin` constants, so axis ticks and legends sit closer to the
  plot and small graph nodes keep more of their frame for the actual
  chart.
- **Diagram preset folds bound text into container labels.** The
  Excalidraw normalization path now collapses `text` elements that
  reference a container into the container's `label` field (when the
  container does not already carry a label) and removes the redundant
  text element from the outgoing payload. This produces the in-shape
  labels Excalidraw renders by default while still keeping the
  bound-element references repaired from 0.1.10. The same normalization
  also runs through `buildExcalidrawOpenMcpAppInput` so MCP `open`
  payloads are repaired identically to checkpoint and tool-input
  payloads.
- **Diagram preset seeds defaults when nothing renderable is present.**
  An elements array containing only deletion or camera-update entries
  (or stale ghosts) now falls back to the default Excalidraw preset
  instead of being sent as an empty diagram.

### Internal

- Regression coverage for: `--strict-size` end-to-end through CLI,
  HTTP, and MCP plus the auto-fit guard that keeps strict-size content
  nodes from being auto-fitted; top-level CLI routing for `screenshot`
  and `json-render`; compact graph specs that hide legends and pie
  labels; reused mcp-app open with explicit geometry; Excalidraw
  defaults for non-renderable element arrays; shared MCP open
  normalization through the diagram-preset path.

## [0.1.10] - 2026-05-01

Agent-ergonomics and correctness pass on top of 0.1.9. Tightens
structured-frame auto-fit behavior, restores semantic Badge variants in
json-render, repairs Excalidraw bound-text references on the way out,
fixes `pmx-canvas fit` routing through the top-level CLI, and grows the
`node update` surface with `--pinned` and `--node-height`.

### Added

- **`pmx-canvas node update --pinned <true|false>`.** Agents can flip a
  node's pin state directly through `node update` without round-tripping
  through `pin add`/`pin remove`. The flag goes through the same
  PATCH path as the rest of `node update`, so it composes with geometry
  and arrange-lock flags.
- **`pmx-canvas node update --node-height` alias.** `--node-height` is now
  accepted as an alias for `--height` on `node update`, matching the
  alias already supported on `node add`. Passing both `--height` and
  `--node-height` rejects with a clear error.
- **AGENTS.md mirrors CLAUDE.md for harness-agnostic guidance.** The
  AGENTS.md guidance file is now a complete, self-contained mirror of
  the project instructions in CLAUDE.md so any coding agent harness
  finds the same architecture rules, TypeScript guardrails, build
  commands, and testing conventions.

### Changed

- **`pmx-canvas fit` routes through the top-level CLI.** The `fit`
  subcommand was added to the agent dispatcher in 0.1.9 but was missing
  from the top-level CLI's known-subcommand list, so `pmx-canvas fit`
  was being treated as a server-startup invocation. It now routes to
  the agent CLI like every other subcommand.
- **All explicit graph and json-render frames are preserved by auto-fit.**
  The client-side auto-fit guard previously only respected explicit
  heights when they exceeded the 600px content-fit cap. It now treats
  all `graph` and `json-render` nodes as having explicit visual frames,
  so agent-authored sizes survive expand-and-close cycles regardless of
  the chosen height.
- **json-render Badge keeps semantic variants.** The 0.1.6 normalizer
  that mapped `success`/`info`/`warning`/`error`/`danger` to the
  shadcn-default `default`/`secondary`/`outline`/`destructive` set has
  been removed. The json-render catalog now declares these variants as
  first-class, and the bundled renderer ships a Badge component that
  styles them, so dashboards keep their intended traffic-light
  semantics instead of collapsing to a generic neutral palette.

### Fixed

- **Group containment accepts the canonical children list.** Layout
  validation flagged group/child overlaps as containment violations
  whenever the child only carried `parentGroup` via the parent's
  `children` array instead of the back-reference field. The check now
  treats either side of the relationship as authoritative, so grouped
  nodes pinned via `data.children` are no longer reported as overlap
  violations.
- **Excalidraw tool input repairs one-sided bound-text references.**
  When a text element points at a container via `containerId` but the
  container's `boundElements` list is missing the reverse pointer, the
  diagram preset now reattaches the missing reference before sending
  the elements to the Excalidraw MCP app. This stops labels from
  silently dropping out of agent-authored diagrams.

### Internal

- Regression coverage for: structured-frame auto-fit preservation across
  graph and json-render heights (including small frames), `node update
  --pinned` end-to-end through CLI/HTTP, top-level CLI routing for the
  `fit` subcommand, group-children list containment validation, and
  Excalidraw bound-text repair on the diagram preset.

## [0.1.9] - 2026-05-01

Workflow ergonomics pass for agent-authored boards. This release tightens
geometry contracts, adds in-place structured-node updates, and gives agents a
first-class viewport fit operation for screenshot/review flows.

### Added

- **`pmx-canvas fit`, `POST /api/canvas/fit`, and `canvas_fit_view`.** Agents
  can fit the server viewport to the whole canvas or selected node IDs using
  consistent width/height/padding/max-scale options before screenshots or
  whole-board review.
- **In-place json-render and graph updates.** `node update --spec-file`, HTTP
  `PATCH /api/canvas/node/<id>`, and MCP `canvas_update_node` can update
  json-render specs and graph datasets/configuration without replacing the
  node, preserving IDs, edges, pins, and placement.
- **Nested `node` payloads on node create/update responses.** Node responses now
  include `node: { ...serializedNode }` while retaining the existing flat
  `id`, `position`, `size`, and data fields for compatibility.
- **README adds reference sections for image nodes and `pmx-canvas watch`.**
  The README now lists all four control surfaces (CLI, MCP, HTTP, Bun SDK)
  side-by-side, documents the image node payload with provenance and
  validation metadata, documents `pmx-canvas watch` semantic deltas, and
  notes that bundled skills are readable as MCP resources at
  `canvas://skills/<name>`.

### Changed

- **HTTP node geometry accepts flat and nested shapes.** Create/update paths now
  accept both `{ x, y, width, height }` and `{ position, size }`, with invalid
  sizes still rejected instead of silently ignored.
- **Graph/json-render explicit heights are preserved in the canvas renderer.**
  The client no longer auto-shrinks large explicit structured-node frames to the
  generic 600px auto-fit cap.
- **MCP schema metadata advertises update and fit tools.** `canvas_describe_schema`
  and `canvas://schema` include `canvas_update_node` and `canvas_fit_view` in
  the tool list.
- **Agent-facing `skills/pmx-canvas/SKILL.md` documents the new operations.**
  The skill now covers `canvas_fit_view`, the `node update --spec-file` flag for
  in-place json-render updates, the per-graph-field flags for in-place graph
  rebuilds, the `chartHeight` vs `height`/`nodeHeight` distinction, and a
  caveat that `canvas_evaluate` scripts should not call PMX HTTP APIs via
  `fetch()` (use the matching MCP tools instead).

### Fixed

- **Embedded Excalidraw previews receive unscaled host dimensions.** The ext-app
  host now reports layout dimensions instead of canvas-zoomed bounding boxes, so
  text inside diagram boxes remains visible in inline previews instead of only
  appearing after expansion.

### Internal

- Regression coverage for HTTP/CLI/MCP fit-view parity, nested geometry inputs,
  json-render and graph in-place updates, richer node response payloads, and the
  structured-node auto-fit height guard. Ext-app host sizing now also covers the
  zoomed-canvas case that affected embedded Excalidraw previews.
- Published-consumer e2e harness swaps the Bun stdin parser for `python3` for
  portability across hosts.
- Web-artifact reusable build project no longer commits its Parcel cache.
  `.parcel-cache` is now gitignored and the previously committed copy was
  removed; CI no longer inherits a stale cache that prevented Parcel from
  producing `dist/index.html` for the SDLC Control Room showcase build.

## [0.1.8] - 2026-04-25

Retest-driven follow-up to 0.1.7. This next release restores compatibility
for image and json-render node creation, fixes the counter MCP fixture's
accidental iframe overflow, and syncs packaged testing guidance with the
canonical repo skill.

### Fixed

- **Image `path` is accepted as a compatibility alias for `content`.**
  `pmx-canvas node add --type image --path <file>`, HTTP
  `/api/canvas/node` payloads with `{ type: "image", path }`, and MCP
  `canvas_add_node({ type: "image", path })` now all validate the file
  and populate `data.src` instead of creating an empty/broken image node.
- **json-render creation keeps 0.1.7 compatibility.**
  `canvas_add_json_render_node`, `POST /api/canvas/json-render`, and
  CLI `node add --type json-render` accept omitted titles and infer a
  node title from the root element. Bare legacy component specs like
  `{ type: "Badge", props: {...} }` are wrapped into a one-element
  document before validation, while complete `{ root, elements }` specs
  remain the canonical shape.
- **Counter MCP fixture no longer creates a scrollable iframe by
  accident.** The fixture now uses border-box sizing and hides root
  overflow so `100vh` layouts with padding do not become `100vh +
  padding`. This removes the observed repeated downward scroll in the
  counter app and adds browser coverage for zero iframe body overflow.

### Changed

- **Packaged PMX Canvas testing skill is back in sync with canonical
  guidance.** It now documents that `test:coverage` covers only the Bun
  unit suite, names the coverage artifact, and calls out the WebView
  automation timeout caveat used to distinguish environment limits from
  product regressions.
- **Schema metadata for the `path` alias and relaxed json-render contract
  is version-stable.** `canvas_describe_schema` and `canvas://schema`
  surface the image `path` alias and `title.required: false` on
  json-render so agents discover the new shapes without reading the
  CHANGELOG.
- **Agent-facing `skills/pmx-canvas/SKILL.md` documents the same
  contract.** The skill now describes the `path` alias for image nodes
  and the relaxed json-render contract (omitted titles, bare component
  specs) so agents do not need to retry across shapes.

### Internal

- Regression coverage for image `path` alias handling across CLI/HTTP/MCP,
  json-render compatibility for omitted titles plus bare component specs,
  and hosted counter MCP app iframe overflow.

## [0.1.7] - 2026-04-26

Small retest-driven follow-up to 0.1.6. Three agent-facing ergonomics:
`canvas_evaluate` now accepts top-level `await`, snapshot responses gain
a flat `id` alias for add-style consistency, and the PMX Canvas skill
documents real DOM selectors plus several quirks an agent would
otherwise have to discover by trial and error.

### Added

- **Snapshot save responses include a flat `id` alias.** Both
  `canvas_snapshot` and `POST /api/canvas/snapshots` still return the
  nested `snapshot` object, and now also include `id: snapshot.id` at
  the top level — same shape as every other add-style response in the
  canvas API. HTTP and MCP surfaces are aligned.

### Changed

- **`canvas_evaluate` script mode supports top-level `await`.** Both
  MCP and HTTP WebView script mode wrap multi-statement bodies in an
  async IIFE and serialize the resolved return value, so an agent can
  write `const r = await fetch(...); return r.json();` directly without
  scaffolding the wrapper itself. WebView script documentation now
  describes the async behavior explicitly.
- **PMX Canvas skill docs now ship a defensive ID extractor pattern.**
  The skill recommends `r.id ?? r.nodeId ?? r.snapshot?.id` so agents
  pull the right id field across add-style, web-artifact, and snapshot
  responses without branching per tool.
- **PMX Canvas skill docs name the real WebView CSS selectors.** The
  bundled skill calls out `.canvas-node`, `.hud-layer`,
  `.canvas-toolbar`, `.connection-dot`, and related classes, and is
  explicit that nodes do **not** expose stable `data-node-id`
  attributes — agents driving the canvas via `canvas_evaluate` no
  longer have to discover selectors by trial and error.
- **PMX Canvas skill edge docs list the valid edge types.** `flow`,
  `depends-on`, `relation`, `references` — same as the rest of the
  surface but now explicit in the skill so the agent doesn't guess.
- **PMX Canvas skill diagram docs clarify
  `canvas_add_diagram.elements`.** The field expects Excalidraw element
  objects (rectangles, ellipses, arrows with bindings, labels), not
  Mermaid / DOT / Graphviz source text or any other diagram DSL.

### Internal

- Regression coverage for snapshot flat-`id` aliases on both MCP and
  HTTP surfaces, plus async / top-level-`await` WebView script bodies.

[0.5.0]: https://github.com/pskoett/pmx-canvas/compare/v0.4.8...v0.5.0
[0.4.8]: https://github.com/pskoett/pmx-canvas/compare/v0.4.7...v0.4.8
[0.4.7]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.7
[0.4.6]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.6
[0.4.5]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.5
[0.4.4]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.4
[0.4.3]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.3
[0.4.2]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.2
[0.4.1]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.1
[0.4.0]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.4.0
[0.3.4]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.3.4
[0.3.3]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.3.3
[0.3.2]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.3.2
[0.3.1]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.3.1
[0.3.0]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.3.0
[0.2.7]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.7
[0.2.6]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.6
[0.2.5]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.5
[0.2.4]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.4
[0.2.3]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.3
[0.2.2]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.2
[0.2.1]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.1
[0.2.0]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.2.0
[0.1.36]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.36
[0.1.35]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.35
[0.1.34]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.34
[0.1.33]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.33
[0.1.32]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.32
[0.1.31]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.31
[0.1.30]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.30
[0.1.29]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.29
[0.1.28]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.28
[0.1.27]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.27
[0.1.26]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.26
[0.1.25]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.25
[0.1.24]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.24
[0.1.23]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.23
[0.1.22]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.22
[0.1.21]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.21
[0.1.20]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.20
[0.1.19]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.19
[0.1.18]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.18
[0.1.17]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.17
[0.1.16]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.16
[0.1.15]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.15
[0.1.14]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.14
[0.1.13]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.13
[0.1.12]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.12
[0.1.11]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.11
[0.1.10]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.10
[0.1.9]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.9
[0.1.8]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.8
[0.1.7]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.7

## [0.1.6] - 2026-04-26

CLI/MCP regression cleanup after the 0.1.5 coverage pass. This release tightens
graph creation routing, restores legacy json-render Badge compatibility, and
makes MCP node creation routes explicit enough for agents to recover from schema
drift without guessing.

### Added

- **Top-level `pmx-canvas graph add`.** This now routes through the agent CLI
  and creates graph nodes via the same HTTP path as the canonical
  `pmx-canvas node add --type graph ...` command, instead of falling through to
  server startup.
- **MCP node-type routing metadata.** `canvas_describe_schema` and
  `canvas://schema` now expose `mcp.nodeTypeRouting`, so agents can discover
  that `json-render`, `graph`, `web-artifact`, `external-app`, and `group`
  use dedicated creation tools instead of guessing `canvas_add_node`.
- **MCP schema entry for `external-app`.** The running schema now lists
  `external-app` as a virtual node family backed by `canvas_open_mcp_app`, with
  notes pointing Excalidraw callers to the higher-level `canvas_add_diagram`
  preset.
- **`mcpTool` field on every node-type schema entry**, plus
  `canvas_open_mcp_app` and `canvas_create_group` added to the published
  `mcp.tools` array — both surfaces help an agent discover the right tool for
  each canvas operation without guessing.

### Changed

- **Graph height semantics are documented consistently across surfaces.** For
  CLI graph commands, `--node-height` / `--nodeHeight` set the canvas node frame
  height, `--chart-height` sets the chart content height, and `--height` remains
  a compatibility alias for frame height. For MCP/HTTP/batch payloads,
  `nodeHeight` is frame height and `height` is chart content height.
- **PMX Canvas skill guidance now includes MCP-specific gotchas.** The bundled
  skill documents the MCP node-type routing table, `canvas_open_mcp_app`
  transport requirements, `canvas_build_web_artifact` source-string behavior and
  cold-build timeout expectations, `canvas_pin_nodes.nodeIds`, and the required
  `canvas_diff.snapshot` argument.
- **Legacy `props.label` is removed from Badge specs after normalization.** The
  validated/persisted spec now carries exactly one of `text` or `label`, never
  both — a stricter future validator can flag the legacy key without breaking
  saved canvases written before this release.
- **`canvas_build_web_artifact` `id` alias is conditional.** When
  `openInCanvas` is `false` (or no canvas node was created), the `id` field is
  omitted from the response instead of being `undefined`. Consumers can now
  reliably use `'id' in response` to detect the build-only case. `nodeId` is
  always present and remains the canonical identifier.
### Fixed

- **`pmx-canvas graph add` no longer starts a rogue server.** The top-level
  command is registered with the agent CLI, so malformed or valid graph commands
  cannot fall through to server startup and leak a fallback daemon.
- **Legacy json-render `Badge` specs are accepted again.** Saved specs using
  `props.label` now normalize to `props.text`, and legacy status variants
  (`success`, `info`, `warning`, `error`, `danger`) normalize to the current
  shadcn Badge enum before validation.
- **Web-artifact build responses include `id` (alias for `nodeId`) when a
  canvas node was created.** Keeps MCP/HTTP add-style responses consistent.
- **Graph CLI node-height aliases now work.** `--node-height` and
  `--nodeHeight` set the canvas node frame height, `--chart-height` sets the
  chart content height, and CLI `--height` remains a compatibility alias for
  the frame height.

### Internal

- Regression coverage for top-level graph CLI routing, graph height flags,
  legacy Badge normalization (now including `info → secondary` and
  `error → destructive` plus the post-normalization `label` removal), MCP
  node-type routing metadata, and web-artifact response ID aliases.

[0.1.6]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.6

## [0.1.5] - 2026-04-26

Image-validation hardening + CLI ergonomics. The boundary where untrusted
file paths become canvas state now validates magic bytes, and common CLI
typos produce one-line suggestions instead of help-block dumps.

### Added

- **Magic-byte validation for local image nodes.** PNG / JPEG / GIF / SVG /
  WebP / BMP / ICO / AVIF headers are sniffed before a file becomes an
  `image` node. A file renamed `screenshot.png` containing PowerPoint XML
  is now rejected with a clear error before it reaches the renderer.
- **macOS cloud-on-demand placeholder detection.** Files in iCloud Drive,
  OneDrive, etc. that are not yet downloaded locally are detected via
  `stat -f %Xf` flags and rejected with a hint to download them first —
  no more silent freezes when an iCloud-only file is dropped on the canvas.
- **`/bin/dd` escape hatch with a 5s timeout** for macOS-only paths where
  the direct fs read could hang on an unresponsive volume (e.g. an
  unmounted SMB share that still satisfies `existsSync`). Distinguishes
  timeout (`SIGTERM` / `ETIMEDOUT`) from generic spawn failures so the
  cloud-storage hint isn't shown for unrelated errors.
- **CLI typo hints for resource subcommands.**
  - `pmx-canvas node delete <id>` and `pmx-canvas node rm <id>` exit 1 with
    `Did you mean: pmx-canvas node remove?`.
  - `pmx-canvas edge delete <id>` and `pmx-canvas edge rm <id>` get the
    same treatment.
  - `pmx-canvas node pin <id>` redirects to the top-level
    `pmx-canvas pin <id>` command.

### Changed

- **`GET /api/canvas/image/:id` is now async** (`fs/promises.readFile`) and
  validates content before serving — returns **400** on invalid image bytes
  instead of 200 with `application/octet-stream`.
- **Bare `pmx-canvas node` (no subcommand)** now exits 1 with structured
  JSON instead of printing the resource help block. Use
  `pmx-canvas node --help` for the listing.

### Internal

- New module `src/server/image-source.ts` extracts and extends image
  validation from `canvas-operations.ts`. Same error contract; richer
  checks. The MCP and HTTP layers both flow through `addCanvasNode`, so
  CLAUDE.md rule #5 (four-layer parity) is preserved without touching
  the SDK or MCP server.
- Direct fs read is the fast path on every platform (no fork, no shell);
  `dd` is only consulted on macOS as a fallback when direct read fails on
  a path that wasn't flagged as a placeholder.
- Real magic-byte fixtures in `tests/unit/canvas-operations.test.ts` (was:
  `*.png` extension smoke tests). New HTTP coverage in
  `tests/unit/server-api.test.ts` for valid / invalid / missing image
  paths. New CLI coverage for `node delete`, `node pin`, `edge delete`,
  `edge rm` typo hints.

[0.1.5]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.5

## [0.1.4] - 2026-04-26

Graph/CLI ergonomics + canvas-node taxonomy hardening. Three threads:
(1) full graph payload surface (`zKey`, `axisKey`, `metrics`, `series`,
`barKey`/`lineKey`, `barColor`/`lineColor`) reaches CLI/MCP/HTTP/batch with
both kebab-case and camelCase flag aliases, (2) `mcp-app` nodes serialize a
`kind` discriminator so agents can target `web-artifact` / `external-app` /
`mcp-app` subtypes without inspecting `data`, (3) the long-standing
`ext-app-ext-app-…` double-prefix bug on node IDs is fixed with explicit
`nodeId` propagation through SSE.

### Added

- Serialized `kind` discriminator on every canvas node. `mcp-app` nodes now
  surface as `web-artifact`, `external-app`, or `mcp-app` so agents can
  filter via `node list --type web-artifact` or
  `--type external-app` directly.
- Full graph payload surface on MCP, HTTP `validate-spec`, and `batch`:
  `zKey`, `axisKey`, `metrics`, `series`, `barKey`, `lineKey`, `barColor`,
  `lineColor`. Radar (`metrics`), stacked-bar (`series`), and composed
  (`barKey`/`lineKey`) configs are now uniformly addressable.
- CLI camelCase aliases for graph flags: `--graphType`, `--xKey`, `--yKey`,
  `--zKey`, `--axisKey`, `--barKey`, `--lineKey`, `--barColor`,
  `--lineColor`, alongside existing kebab-case forms. Same fields land in
  `canvas_validate_spec` and `canvas_batch`.
- `id` field on `external-app add` / `canvas_open_mcp_app` /
  `canvas_add_diagram` responses (alias for the canvas node ID, matches
  HTTP).
- `viewerType: 'web-artifact'` persisted on web-artifact mcp-app nodes for
  authoritative `kind` classification.

### Changed

- `SerializedCanvasNode` now includes `kind: string` (additive; consumers
  grouping by `type === 'mcp-app'` should switch to `kind`).
- `canvas://summary` `typeCounts` keys are derived from `kind`, not `type` —
  `mcp-app` totals split into `web-artifact` / `external-app` / `mcp-app`.
- Charts wrap with type-specific CSS modifier classes
  (`pmx-chart--line/--bar/--pie/--area/--scatter/--radar/--stacked-bar/--composed`)
  and per-type minimum widths, so axes don't clip in narrow nodes.
- `canvas-schema.ts` cleanup based on the v0.1.4 review:
  - `nodeHeight` no longer aliases `height` (collision with the chart-content
    `height` field). Use `--node-height` going forward; `--height` always
    means chart content height.
  - `stdin` removed from the `data` and `appTsx` aliases — `--stdin` is an
    input-mode (read from pipe), not a flag synonym. Behavior unchanged;
    schema is now accurate.

### Fixed

- Excalidraw / external-app node IDs no longer double-prefix to
  `ext-app-ext-app-…`. The canvas node ID retains the `ext-app-` prefix; the
  `toolCallId` is the random suffix only.
- SSE `ext-app-open` / `ext-app-update` / `ext-app-result` events now carry
  an explicit `nodeId` so the client and server agree on node identity even
  after the ID-format change.
- `getCanvasNodeKind` precedence reordered so a future URL-only web-artifact
  (no `data.path`) still classifies correctly via `viewerType`. The legacy
  `hostMode + path` heuristic is now an explicitly-documented backwards-compat
  fallback for canvas state.json files persisted before v0.1.4.

### Internal

- `findCanvasExtAppNodeId` extracted into `src/server/ext-app-lookup.ts` and
  shared between `src/server/index.ts` and `src/server/server.ts` (was
  duplicated; drift risk eliminated).
- `shouldReplayAppToolResult` documented with explicit intent: only `isError`
  or `structuredContent` results overwrite the bootstrap-replay
  `toolResult`, so a plain-text `read_checkpoint`-style return doesn't
  clobber widget state on reload.
- E2E coverage now exercises camelCase graph flags and asserts the
  single-prefix node-ID fix.
- New unit coverage:
  - `kind` discriminator across fresh, URL-only, legacy, ext-app, and
    plain-mcp-app paths (6 tests).
  - Camel-case graph flags in CLI.
  - Full-surface graph validation in MCP `canvas_validate_spec`.
  - Single-prefix node-ID round-trip in `external-app add`.
  - Post-restart text-tool replay semantics.

[0.1.4]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.4

## [0.1.3] - 2026-04-25

CLI hardening release with full MCP parity for the new affordances. Closes
gaps surfaced by the v0.1.2 fresh-install E2E (silent web-artifact failures,
generic `mcp-app` confusion, viewport-hijacking focus), persists Excalidraw
edits across iframe remounts, and ships a new `test:e2e-cli` coverage eval.

### Added

- `pmx-canvas external-app add --kind excalidraw` for tool-backed Excalidraw
  nodes, with optional `--elements-json` / `--elements-file` / position +
  size flags.
- `pmx-canvas web-artifact build --deps <csv|json>` and matching HTTP
  `deps?: string[]` for adding npm dependencies before bundling. Validated
  against npm-name format; flags and shell metacharacters are rejected. The
  web-artifact scaffold now bundles `recharts` by default.
  **MCP:** `canvas_build_web_artifact` accepts `deps` for parity.
- `pmx-canvas focus <id> --no-pan` (and HTTP `noPan: true`) selects/raises
  a node without moving the viewport. The HTTP response gains
  `panned: boolean`; the SSE `canvas-focus-node` event payload gains
  `noPan`. **MCP:** `canvas_focus_node` accepts `noPan` for parity. **SDK:**
  `c.focusNode(id, { noPan? })` returns `{ focused, panned } | null`.
- `pmx-canvas node add --type graph --data <json>` as an alias for
  `--data-json`.
- `bun run test:e2e-cli` (`scripts/e2e-cli-coverage.sh` +
  `docs/evals/e2e-cli-coverage.md`) — fresh-workspace CLI coverage eval.
- `skills/pmx-canvas/references/installing-pmx-canvas.md` install reference
  for first-run agents.

### Changed

- `pmx-canvas node add --type mcp-app …` is now rejected with guidance
  pointing at `web-artifact build` or `external-app add` instead of creating
  an empty node.
- `pmx-canvas web-artifact build` exits non-zero with `ok: false` JSON on
  bundle failure and does not create a canvas node.
- `pmx-canvas status` buckets hosted artifact `mcp-app` nodes under
  `web-artifact`.
- Grid arrange spaces columns by the widest movable node so wide artifacts
  do not overlap; `POST /api/canvas/arrange` returns `validation` +
  `collisions` when the resulting layout has overlaps.

### Fixed

- Excalidraw edits made in fullscreen are now persisted into a replayable
  `toolResult` and survive iframe remounts
  (`POST /api/ext-app/model-context`).
- Web-artifact builds fail loudly instead of emitting a zero-byte HTML when
  Parcel/html-inline produce empty output (`bundle-artifact.sh` exits early
  on missing/empty Parcel output).

### Internal

- Web-artifact dep installer now uses `bash -c` instead of `bash -lc`, so
  the user's login profile (`~/.bashrc`/`~/.zshrc`) cannot perturb installs.
- Removed the redundant post-copy bundle-size check (the script-side check
  already guarantees a non-empty source; CLAUDE.md TypeScript Guardrail #3).
- New unit coverage in `cli-node`, `server-api`, `web-artifacts`, and
  `canvas-operations` test suites.

[0.1.3]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.3

## [0.1.2] - 2026-04-24

Follow-up to 0.1.1 driven by fresh-install review feedback. Two validation /
UX bugs, one long-tail stability fix in the MCP App host, plus new agent
ergonomics (version flag, skill discovery).

### Added

- **`pmx-canvas --version` / `-v`.** Prints the installed package version and
  exits. Version is read from the sibling `package.json` so it stays accurate
  whether the CLI is invoked via `bunx`, a global npm install, or a repo-local
  `bun run` — no hard-coded string, no build step required.
- **`canvas://skills` MCP resource.** Agent skills bundled with the npm install
  (`skills/<name>/SKILL.md`) are now discoverable through MCP. The `canvas://skills`
  resource returns a JSON index (name, description, per-skill URI), and each
  skill is addressable individually at `canvas://skills/<name>`. The
  `canvas_build_web_artifact` tool description now explicitly points agents at
  `canvas://skills/web-artifacts-builder` for the full workflow, stack choices,
  and anti-slop design guidelines.

### Fixed

- **`image` node no longer accepts non-image file paths.** Creating an image
  node with a path like `report.pptx` previously stored the path silently
  with no `mimeType`; the server now rejects the request with a 400 and a
  helpful message listing the accepted extensions (png, jpg, jpeg, gif, svg,
  webp, bmp, avif, ico). `data:` URIs are validated against `image/*` media
  types. Use `type="file"` or `type="webpage"` for non-image sources.
- **`web-artifact` init is more resilient on machines with tight process
  limits.** `init-artifact.sh` and `bundle-artifact.sh` now spawn in their
  own POSIX process group so timeouts and failures kill every descendant
  (pnpm, bun, parcel, swc, lmdb) instead of leaving orphans that accumulate
  FDs and eventually produce `fork: Resource temporarily unavailable`. pnpm's
  internal child concurrency is capped to 2 via
  `pnpm_config_child_concurrency` so the ~30-package shadcn install doesn't
  blow past macOS's default `ulimit -u`. Failure responses now include the
  last 20 lines of stderr (falling back to stdout) so the cause of an exit
  code is visible directly in the API response rather than requiring a manual
  re-run of the shell script.
- **MCP App (`mcp-app` / Excalidraw) state sync.** Edits saved by an MCP App
  widget now propagate via SSE to other clients hosting the same app node
  (fixes Excalidraw losing multi-client sync). The host also suppresses
  echo-back re-renders when a layout update mints a new `toolResult`
  reference with unchanged content — so a widget's own `callServerTool` call
  no longer causes its UI to re-render mid-interaction.
- **MCP App inline-mode click safety.** The ext-app iframe in inline mode is
  now covered by a transparent `ext-app-preview-catcher` overlay that opens
  the fullscreen view on click, rather than letting stray canvas clicks
  reach the widget. Agents / users interact with widgets in the expanded
  overlay (via MCP tools or direct click); inline mode stays a safe
  preview.

### Internal

- New unit tests: `image` node validation (accepted extensions, URL + data
  URI paths, rejected non-image extensions, rejected non-image data URIs)
  and `canvas://skills` discovery (loader resolves the packaged skills
  directory, index is stable-sorted, individual skill contents resolve,
  unknown names return null).
- Shared `extAppToolResultsMatch` helper in `src/shared/ext-app-tool-result.ts`
  for structural equality between `CallToolResult` values, used by the host
  ExtAppFrame to dedupe SSE-delivered tool results.
- E2E: Counter-fixture test updated for the new expand-to-interact
  interaction model (opens the `.ext-app-preview-catcher` overlay, finds
  the iframe in `.expanded-overlay-panel`, force-clicks the in-widget button
  to tolerate the widget's auto-resize settling).

[0.1.2]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.2

## [0.1.1] - 2026-04-24

### Changed

- Bumped CI action versions to Node 24-compatible releases:
  `actions/checkout@v5`, `actions/setup-node@v5`, `actions/upload-artifact@v5`,
  and publish Node runtime to `24`.

### Internal

- Hardened end-to-end test helpers (`addNode`, `addEdge`, `addGraph`,
  `addJsonRender`, `createGroup`, `buildArtifact`) via a shared `postOrThrow`
  primitive that surfaces HTTP failures and server validation errors instead
  of silently returning `undefined`. Prevents the class of "missing edge
  endpoint" cascade that caused the late-cycle red CI on the v0.1.0 branch.

[0.1.1]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.1

## [0.1.0] - 2026-04-21

Initial public release.

### Added

- Infinite 2D spatial canvas workbench with pan, zoom, minimap, and keyboard shortcuts.
- Node types: `markdown`, `status`, `context`, `ledger`, `trace`, `file`, `image`,
  `mcp-app`, `json-render`, `graph`, `group`, plus internal thread types.
- Edge types: `flow`, `depends-on`, `relation`, `references`, each with labels,
  styles (solid/dashed/dotted), and optional animation.
- Three themes: `dark` (default), `light`, `high-contrast`, switchable via CLI flag,
  environment variable, or toolbar.
- State persistence to `.pmx-canvas/state.json` (debounced auto-save, auto-load on start, with legacy migration from `.pmx-canvas.json`).
- Undo / redo backed by a 200-operation ring buffer; compound `arrange()` mutations
  recorded as single history entries.
- Snapshots with list, restore, delete, and diff against current state.
- Spatial semantics layer: proximity clusters, reading order, pinned neighborhoods,
  and pinned-context resource enriched with nearby unpinned nodes.
- Code graph with auto-detected `depends-on` edges between file nodes
  (JavaScript/TypeScript, Python, Go, Rust).
- Resource change notifications so agents observe human curation in real time.
- MCP server with 38 tools and 7 resources; stdio transport via
  `@modelcontextprotocol/sdk`. Includes `canvas_add_diagram`, a preset that
  renders hand-drawn diagrams via the hosted Excalidraw MCP app.
- HTTP API plus Server-Sent Events stream for live updates.
- Bun SDK (`import { createCanvas } from 'pmx-canvas'`).
- Daemonized server via `pmx-canvas serve --daemon` with pid + log tracking.
- Web artifacts build pipeline and ext-app hosting via
  `@modelcontextprotocol/ext-apps`.
- Agent skills shipped in the package under `skills/`; repo workflow mirrors them for agent-specific trees where needed.

[0.1.0]: https://github.com/pskoett/pmx-canvas/releases/tag/v0.1.0
