# Node types

Use the type name in the [CLI](cli.md#nodes-and-edges), [MCP tools](mcp.md#node-type-routing), [HTTP API](http-api.md#nodes) or [Bun SDK](sdk.md#quick-example). To check the fields for a type, [ask the running server](#schema-driven-discovery).

## Overview

| Type | Use it to |
|------|---------|
| [`markdown`](#markdown-tasks) | Write a note, decision, checklist or full document. |
| [`file`](#file-nodes) | Follow changes in a project file, read a PDF or view CSV and TSV data as a table. |
| [`image`](#image-nodes) | Show a photo or sketch with a caption. |
| [`mermaid`](#mermaid-nodes) | Draw a flowchart, sequence or state diagram from text. |
| [`graph`](#graph-nodes) | Compare prices or plot a forecast. |
| [`webpage`](#webpage-nodes) | Save a page with its URL and searchable text. Refresh it when the source changes. |
| [`status`](#work-cards) | Track a task, show progress or display a short status message. |
| [`group`](#groups) | Put related cards in a frame. |
| [`board`](#board-links) | Link to another board with a thumbnail and README summary. |
| [`json-render`](#json-render-nodes) | Build a table, form or dashboard from a JSON specification. |
| [`html`](#html-nodes) | Run a [poll](#interactive-cards), or store a page and its JavaScript on the board. |
| [`mcp-app`](#mcp-app-nodes) | Open a tool such as Excalidraw or load a local [Web App](#web-app). |
| `diff` | Compare changes by file and line in a unified diff. |
| `context` | Show workspace context and token use. |
| `ledger` | Summarize an agent's execution history. |
| `trace` | Show individual tool calls and subagent activity. |

## Markdown tasks

Use one short paragraph for a question or decision. Canvas shows it in larger type when it fits the card. Bold, italic and links work. Longer text, multiple paragraphs, headings, lists, code, tables and file-backed documents keep the usual preview. Resize the card or choose **Expand** to read more. The preview never changes your Markdown or the size of the editor.

Use **Display as heading** in a Markdown card's context menu for a frameless section
label. Its title becomes the heading and its content remains below it. **Display as card**
restores the frame; this does not change the content or context pins. Agents can set
`data.display` to `"heading"` or `"card"` through ordinary node creation or updates.
**Set as README** in the card's ⋯ menu designates the board's existing README field;
the current README instead offers **Remove as README** to clear it. A quiet **README**
word stays visible in the designated card's header, including heading display.
**Edit** stays visible below ordinary Markdown. Heading display has no footer.

Tick a task directly on its card, including quoted and nested tasks. A card click changes
only that task's `[ ]` or `[x]` marker, preserving the rest of the source exactly.
Task-shaped text in code examples and raw HTML checkboxes are not Markdown task controls.

Choose **Edit** on a Markdown card. The formatting tools stay visible while you type
and scroll. Select text to enable Link and Inline code. Place the cursor on a line and choose
**H1**, **H2**, or **H3** above the text to make it a heading. On an empty
line, choose the level first and then type. **¶** turns the line back into a paragraph.
These controls save ordinary Markdown. Source stays outside the
scrolling text, below ordinary documents and above documents with flow actions.

## File nodes

File nodes display project files with line numbers and language detection.
When an agent edits a file through its normal tools, the canvas node updates
automatically via `fs.watch()`.

```ts
canvas_node({ action: 'add', type: 'file', content: 'src/server/index.ts' })
```

A PDF, Office file, or any file that is not UTF-8 text (3D models, video, audio,
archives) dropped in the browser follows a different, attachment-backed path: Canvas stores the original bytes (maximum 20 MiB) in SQLite and
shows a file card. The human may explicitly consent to ask the connected agent
for Markdown sections, then review and commit them as ordinary source-linked
Markdown cards. A single-file GLB model can be turned in its card, and video and audio
play there when the viewer's browser supports the format. Audio longer than ten
minutes plays without a waveform. GLB files that use Draco,
Meshopt or KTX2 compression, and files with no preview, can still be downloaded. For
these cards the import request is in the ⋯ menu. Drop alone does not launch an agent. Canvas includes no document
converter or OCR; remote access may require manual transfer, and charts, scans,
or host-specific formats may remain unreadable. Originals persist until board
deletion (including across snapshot restore and in database backups).

Static export never embeds those original bytes in v1. Source-linked Markdown
is separately excluded unless `includeDerivedText=true`; `includeFiles` controls
ordinary local file contents and does not override that choice.

The same node type handles non-source files, so you never have to pick a
different type by extension:

- **`.csv` / `.tsv`** render as a real table (quoted fields, embedded newlines,
  and escaped quotes are parsed properly) instead of raw delimited text. Very
  long files render a bounded number of rows and say how many were omitted.
- **`.pdf`** renders in an embedded viewer, served from
  `GET /api/canvas/file-bytes?nodeId=…`. In hosts that block src-URL iframes
  (Amp orb portals) the node offers an "Open PDF" link instead of a blank frame.
- **Other binary files** show a placeholder with the name and size rather than
  decoding bytes into mojibake.
- **Text files over 2 MB** render truncated with a banner saying so, so a huge
  log can never exhaust memory.

## Image nodes

Image nodes display local paths, remote URLs, and data URIs. File-backed and
HTTP(S)-backed images preserve provenance so agents can tell where evidence
came from. Nodes can carry validation status or warnings.

The card fits the whole image above its caption. Scroll over the image to zoom, drag a zoomed image to pan, or choose **Reset zoom**. Expand the card to see its pixel dimensions and the full caption. On a local board use `data.alt` to describe the image and `data.caption` to explain what to look for.

```ts
canvas_node({
  action: 'add',
  type: 'image',
  content: 'artifacts/dashboard.png',
  data: {
    alt: 'A line chart of daily orders for May.',
    caption: 'Orders doubled on the first Friday.',
    validationStatus: 'passed',
    validationMessage: 'Screenshot matches the requested dashboard state.',
  },
})
```

## Mermaid nodes

Omit `content` or pass an empty string for a blank card. When supplied, `content`
must be a string and `data.fit` must be `contain` or `none`. The browser renders
the source inline with the canvas palette. A syntax error replaces the previous
diagram with the error and **Retry**. Native WebKit hosts remain best-effort.

Mermaid diagrams default to `data.fit: "contain"`: when the diagram overflows
the available body, it shrinks uniformly until the entire diagram fits. Small
diagrams stay at 100%; aspect ratio, labels, and edges are preserved, in both
dark and light themes. Resizing a card or expanding it recalculates the fit.
`strictSize` keeps the requested node geometry while the diagram fits inside it;
ordinary cards retain their grow-only automatic sizing.

Fitting a large diagram makes its text smaller. Use **Expand** for more space,
or **Open as site** for a 100% natural-size diagram with scrolling. Set
`data.fit: "none"` to use that natural-size, scrollable view inside the card too.
This setting is independent of the canvas camera's **Fit view** action.

```ts
canvas_node({ action: 'add', type: 'mermaid', content: 'flowchart TD; A-->B-->C-->D',
  width: 920, height: 870, strictSize: true, data: { fit: 'contain' } })
canvas_node({ action: 'update', id: 'node-id', data: { fit: 'none' } })
```

HTTP uses the same `data` object in `POST /api/canvas/node` and
`PATCH /api/canvas/node/:id`. CLI creation and updates expose `--fit`:

```bash
pmx-canvas node add --type mermaid --content 'flowchart TD; A-->B-->C-->D' --fit contain --width 920 --height 870 --strict-size
pmx-canvas node update node-id --fit none
```

## Graph nodes

To compare flooring prices per square metre, use one row per material. `xKey` picks the label and `yKey` picks the value.

```bash
pmx-canvas graph add --graph-type bar \
  --data '[{"x":"Oak","y":48},{"x":"Pine","y":32}]' \
  --x-key x --y-key y
```

Other chart types include `line`, `pie`, `area`, `scatter`, `radar`, `stacked-bar`, `composed`, `sparkline`, `dot-plot`, `bullet` and `slopegraph`.

For `graph` nodes, `height` controls the chart plot inside the viewer.
`nodeHeight` controls the canvas node frame (`heightPx` is the SDK alias). If
only `height` is supplied, the frame keeps its default height and the create
response warns about the distinction. The [CLI height flags](cli.md#graph-height-flags) use different names.

## Webpage nodes

Webpage nodes store the source URL on the node, fetch the page server-side,
and cache extracted text for search, pins, and agent context. Saved canvases
keep enough information for an agent to refresh the node from the original
URL later.

Standalone creation takes the first nonblank URL from `url`, `data.url`, then `content`.
Update `url` to retarget the card. The embedded page uses the new address, and the old cached text is cleared. Box edits fetch a fresh public snapshot; standalone clients can request a refresh.

```ts
canvas_node({ action: 'add', type: 'webpage', url: 'https://example.com/docs' })
canvas_node({ action: 'update', id: 'node-abc123', refresh: true })
```

## Work cards

Choose **New work card** in the canvas background menu, then **Edit** inside the card.
Title, work state, detail and optional progress save together. Cancel (or Escape inside
the form) discards the draft. Editing grows the card locally without resizing its saved
frame. A refused or stale save keeps the draft; Cancel returns to the latest saved state.
Drafts, refused saves and pending saves survive opening and closing focus mode in the
same browser tab. Unsaved drafts are not persisted across a page reload.

Agents use ordinary status-node creation/update with `data.workState`: `todo`,
`in-progress`, `blocked`, `done` or `cancelled`. `data.detail` is a string;
`data.progress` is an optional number from 0 to 100, or `null` to clear it.
State and progress are independent: Done does not invent 100%.

```json
{"type":"status","title":"3. Verify","data":{"workState":"in-progress","detail":"Run the browser checks.","progress":60}}
```

These are deliberately authored plans, not a task feed. They create no session, task,
approval or execution. Connect them with existing relations, including intentional loops.
Status nodes without `workState` or `workItemId` keep their existing phase/tool display.

### Read-only live task cards

Choose **Show on board** on a session task row to present that existing task. **Show card**
focuses its existing presentation. No task or session automatically creates a card.
Agents use ordinary status creation with `data: { workItemId: "<existing-task-id>" }` on
the active board. The immutable reference includes `workItemBoardId`, defaulting to the
active board. Moving the presentation to another board preserves that original task owner;
an ordinary planning card cannot be converted by patching it.

Title, detail, work state and attribution are derived from the task record, not independently
editable card fields. Do not supply those fields or progress when creating a live card.
The persisted display cache is refreshed on task changes, Undo and reload. Update the task
through the existing work-item API, not a card PATCH. Geometry, pins and relations remain editable.
Ending a session preserves its task cards; removing a card does not cancel the task.
A missing task displays **Task unavailable**, never an actionable control. Static exports
label live cards as read-only snapshots. No progress percentage or approval controls are added.
Selective board copies become independent authored work cards, without a task reference or task attribution.

## Groups

Groups are spatial containers that visually contain other nodes. They render
as dashed-border frames with a title bar and optional accent color.

- Select 2+ nodes and click "Group" in the selection bar
- Ungroup from the frame's ⋯ menu, the double-click menu, or Shift+G — the frame dissolves and
  its children stay as independent nodes (one undo step); `canvas_group { action: "ungroup" }`
  does exactly the same
- Collapsing a group hides children and shows a summary
- **Open group** in the frame menu, or Enter on the focused frame, drills into its
  original cards. Breadcrumbs and Escape restore the parent camera and selection.
  Outside-link stubs navigate to the actual cards. This view creates no boards or
  copies and does not change context pins or what agents can read.
- By default, group creation preserves the children's current positions and
  expands the frame around them
- Pass `childLayout` to auto-pack children (`grid`, `column`, `flow`)
- Pass explicit `x`, `y`, `width`, and `height` to create a manual frame and
  lay children out inside it

```ts
canvas_group({ action: 'create', title: 'Auth Module', childIds: ['node-1', 'node-2'], color: '#4a9eff' })
```

## Board links

`board` is a native link with a lightweight board thumbnail. Set `data.boardId` to the durable target ID. Its header pin pins the
linked board into the agent's working set (`canvas_board { action: "pin" }`), not the portal card.
Titles resolve from that ID, so renames and folder moves are safe; deleted
targets render explicitly as missing, with **Link to board…** to choose a replacement. It is not an iframe or a cross-board card
edge. Static exports lock the card and intentionally do not embed the target
title or summary, so exporting this board does not disclose another board.

In the browser workbench, **Open board** visits the destination in your tab. You can edit there without
changing the board another tab is viewing. **Back to [source board]** and browser Back return to the
portal card at your previous pan and zoom. The standalone board switcher still changes the shared board.

## Edge types

All edges support labels, styles (solid/dashed/dotted), and animation.

Select an edge to edit its kind, label or reason inline, or delete it. Parallel
links show their pair count. Dependency counts report cyclic clusters and cards
affected downstream of the selected cards; `loop` and `if-fails` remain inert flow
illustrations. Qualified dependency/source warnings carry a separate amber mark.
In a card's Relations panel, **Show lineage** highlights its local dependency and
derivation component; **Show on canvas** highlights its direct connections. Remote
targets remain accessible through their named references.

Native edges optionally carry `toBoardId`: `from` belongs to the open source
board and `to` identifies a card on that target board. These connections appear
in the visible source card footer with readable board/card titles; missing
targets are disabled. The human **More** menu opens a remote-card picker.
Auto-arrange remains local. Static exports omit remote lines but retain explicit
external connection evidence.

Markdown saves bind `[[Board]]`, `[[Board#Card]]`, and either form with `|alias`
to durable board/card IDs in server-owned `data.wikiLinks`. Exact IDs take
precedence; name/title matches must be unique. Saved bindings survive renames;
ambiguous or missing targets stay explicit and never guess or silently retarget.
Rendering follows saved bindings: unresolved links stay unresolved until an explicit
save, and Undo or restore preserves the binding.
Relation and target-availability updates refresh the Markdown preview without replacing
an unsaved document or Source draft or its selection. Saving a file-backed draft also
rejects an older in-flight draft render.
Legacy Markdown without a binding record gets a one-time persisted backfill;
saved empty or unresolved records are not reinterpreted on reads.
Code spans and fenced code are ignored. An unresolved board-only link offers a
human Create dialog: it creates exactly the authored board name and re-saves
the source using its captured board and revision, refusing a stale source.
Wiki links, backlinks, portals, native edges, and create-from's `previousBoardId`
share the Home/agent memory projection. Native edges also carry open `kind` and `reason`,
independently of their line type. Boards may set `relationVocabulary: [{kind, ink, directed}]`.
Explicit dependency relations or provenance sources drive downstream review; ordinary navigation
does not. See [lifecycle and source contracts](http-api.md#knowledge-lifecycle-data-plan-017-slice-1).

| Type | Use case |
|------|----------|
| `flow` | Sequential steps, data flow |
| `depends-on` | Dependencies between tasks |
| `relation` | General relationships |
| `references` | Cross-references, evidence links |

## Choosing the right visual tier

Use a spec for structured UI. For custom JavaScript, choose based on where the app lives:

| Tier | Type | Use when | Bundle weight |
|------|------|----------|---------------|
| 1 | `json-render` | You can describe the UI as a spec (forms, tables, dashboards from a component catalog) | None — runtime already loaded |
| 2 | `html` | You want an interactive document that travels with the board, locally or hosted | None — sandboxed iframe |
| 2 | Web App (`web-artifact`) | You build the frontend separately and want a local card to load the output file | One HTML file with bundled CSS and JavaScript |

## json-render nodes

Embedded dashboards and charts inherit all nine named canvas themes. Their root
card fills the viewer without an extra panel or shadow. A root title identical to
the canvas card title is hidden; distinct authored titles and descriptions remain.
Theme changes preserve viewer-local inputs. A failed replacement keeps the last
painted document and offers **Retry** instead of repeatedly reloading it.

`json-render` nodes turn structured JSON specs into rendered UI panels
(dashboards, tables, forms, cards) without writing HTML. PMX Canvas ships the
[`@json-render/*`](https://www.npmjs.com/package/@json-render/core) 0.24.0 runtime
and component catalog (core + react + shadcn). Agent summaries use saved state
to resolve bindings, repeated rows and visibility conditions. Edits in an open
viewer stay local and do not change the summary.

```ts
canvas_render({
  action: 'add-json-render',
  title: 'Deploy status',
  spec: {
    root: 'card',
    elements: {
      card: { type: 'Card', props: { title: 'Deploy' }, children: ['status'] },
      status: { type: 'Badge', props: { variant: 'default', text: 'Healthy' } },
    },
  },
});
```

`Badge` uses shadcn variants: `default`, `secondary`, `destructive`,
`outline`. Older saved specs using `label` or status variants such as
`success`/`warning` are normalized during validation.

Replacing a JSON form's spec keeps its existing card title unless a non-empty title is
explicitly supplied, and reloads the viewer for the new spec. The viewer uses bundled IBM
Plex Sans and Mono fonts, including hosted viewers and offline exports.
During embedded JSON/graph refreshes, the previous viewer stays visible until its replacement
has restored its tab-local state and committed the new UI; document load alone is not readiness.
After document load, runtime readiness waits up to 10 seconds and retries a failed
handoff once, keeping the last painted document. If that retry fails, the error
toast and history say **Reload to retry**. A later healthy authored update can recover.
This readiness limit is not an overall network-load timeout.
Authored spec revisions still reset drafts to the spec's initial state.

Specs preserve top-level `state` and element-level `repeat`, `watch`, and
`slots`. Use `$bindState` with JSON Pointer paths for editable form values;
`$state` only reads a value. Nested repeats can use `statePath: { "$item": "tasks" }`
to iterate the current item's tasks. Watchers run after changes, not on mount.

**Radio and Select options are strings.** The selected label is the value. PMX rejects an option
such as `{ "label": "Cedar", "value": "7000" }` and suggests a fix, because the value would be lost.
To keep both, use `ToggleGroup` with `items` or `ButtonGroup` with `buttons`. Number values are stored as text.

**Literal form values are bound for you.** In shadcn 0.24, `Input`,
`Textarea`, `Select`, `Radio`, `Slider`, `ToggleGroup`, and `Tabs` ignore an
unbound `value`, and `ButtonGroup` ignores an unbound `selected`, so the control
would render empty. During validation PMX rewrites a literal value on these
props into `{ "$bindState": "/form/<elementKey>" }` and seeds
`state.form.<elementKey>` with it (adding `-2`, `-3`, … if that field already
exists). This input:

```json
{ "type": "Input", "props": { "label": "Postcode", "value": "nw1 6xe" } }
```

is stored as (bare elements are wrapped under the key `root`):

```json
{
  "root": "root",
  "state": { "form": { "root": "nw1 6xe" } },
  "elements": {
    "root": {
      "type": "Input",
      "props": { "label": "Postcode", "name": "root", "value": { "$bindState": "/form/root" } }
    }
  }
}
```

PMX does not rewrite `$state` or other expressions, controls inside a `repeat`
(one path would be shared by every item), or specs whose `state.form` is not an
object. For those it returns a `warnings` array naming the element/property from
`POST /api/canvas/json-render`, `POST /api/canvas/schema/validate`, and
`canvas_render` actions `add-json-render` and `validate`. Bind them yourself
when the field needs a known path for actions, watchers, or `$state` reads:

```json
{
  "root": "postcode",
  "state": { "form": { "postcode": "nw1 6xe" } },
  "elements": {
    "postcode": {
      "type": "Input",
      "props": {
        "label": "Postcode",
        "name": "postcode",
        "value": { "$bindState": "/form/postcode" }
      }
    }
  }
}
```

Inside repeats, use `$bindItem` with seeded item data. `Checkbox`/`Switch`
honor literal `checked`, `Toggle` honors literal `pressed`, and `Tabs` honors
`defaultValue` for an uncontrolled initial tab. `Pagination` reads `page`
directly; `DropdownMenu.value` is an output binding for selection, not a
displayed selection. These are neither rewritten nor warned about.
Use two-way bindings whenever edits or form checks must participate in state.

Cards keep their body in `children` and accept
`slots: { header: ['headingId'], footer: ['actionsId'] }`. Slot IDs reference
entries in `elements`; a custom header replaces the title and description props.
See the bundled [json-render guide](../skills/json-render-mcp/SKILL.md)
for a complete state-bound form with watchers and footer actions.

Form edits are viewer-local, not saved into the stored spec. Reloading the iframe
or updating its spec (including streaming patches) resets that state. Finish
streaming before collecting input, and persist important changes through an
explicit server interaction.

Elements may carry an `on` map (`on.press`, `on.change`, …) binding events to
actions (`{ action, params }`) — built-in actions (`setState`, `pushState`, …) or
host-provided handlers. PMX wires AX handlers named after interaction types, so a
spec action named `ax.*` becomes a capability-gated AX interaction:

```ts
canvas_render({
  action: 'add-json-render',
  title: 'Approve plan',
  spec: {
    root: 'btn',
    elements: {
      btn: {
        type: 'Button',
        props: { label: 'Track as work', variant: 'primary' },
        on: { press: { action: 'ax.work.create', params: { title: 'Ship the plan' } } },
      },
    },
  },
});
```

The viewer forwards the emit to the parent canvas, which validates it (iframe
source + per-viewer nonce + node id) and submits it server-side; `json-render` /
`graph` viewers are sandboxed surfaces, so caller-supplied `nodeIds` are clamped
to the node's own id. See the [MCP reference](mcp.md#node-interactions-capability-gated).

AX handlers are fire-and-forget: `onSuccess` means local dispatch completed,
not that the server accepted the operation. Confirm acceptance through AX state
or timeline before showing a saved state or clearing a draft. The built-in
`validateForm` action returns without calling `onSuccess`; do not chain submission
through that callback.

Use `canvas_render { action: "describe-schema" }` / `canvas_render { action:
"validate" }` to introspect the component catalog before building a spec.

## Interactive cards

In PMX Canvas 0.15.1 or newer, you can collect votes or share one value without running a separate API. Canvas draws the controls and saves the answers. Custom JavaScript can't read them.

### Try a sealed vote

Ask your assistant to add an HTML card with the following contents. Use the entire block on its own, without a surrounding web page. Single or double quotes work around the script type. If Canvas shows “Invalid interactive card”, check the JSON and the fields against this example. Canvas never guesses a vote’s privacy setting.

```html
<script type="application/pmx+json">
{
  "version": 1,
  "key": "site",
  "scope": "sealed",
  "prompt": "Where should we build?",
  "options": ["Flat ground", "Slope"]
}
</script>
```

Or save the block as `poll.html` and run this with a [local board open](cli.md#start-a-local-board):

```sh
pmx-canvas node add --type html \
  --title "Cabin vote" --content ./poll.html
```

Choose **Slope**. You can change your vote while the poll is open. Everyone sees the response count. When the owner chooses **Reveal totals**, voting closes and everyone sees the totals for each option.

Standalone Canvas counts all local tabs as one person. For separate votes, use a hosted board with **Can comment** or **Can edit**, or [enable interactive cards in Pi Roam](pi-roam.md#enable-interactive-cards). Viewers can see the card but can't answer. A sealed vote in Pi Roam is separate from the vote in standalone Canvas.

### Show the same vote under a viewer

Ask your assistant to link a JSON Render panel, graph, MCP App or sandboxed HTML card **to the original poll** on the same board. For example, `canvas_edge {action:"add", from:viewerId, to:pollId, type:"references", label:"embed-poll"}`. Use exactly one outgoing `embed-poll` link per viewer. Several viewers can point to one vote. Removing the link leaves the answers on the original poll.

Canvas shows the native controls below the viewer, outside its iframe. Changing your choice in any view updates the same ballot. Only `poll` and `sealed` targets work. A hosted board's **Open in tab** keeps the Canvas controls. Standalone viewer documents, HTML presentations, static exports and other card types don't embed a live poll. If your MCP host disables interactive answers, open the board in Canvas.

### Choose what people see

| `scope` | What happens when someone answers |
| --- | --- |
| `sealed` | Everyone sees how many people answered. The owner decides when to close voting and show totals. |
| `poll` | Everyone sees the totals change as people vote. |
| `personal` | Each person sees only their own answer. The server still stores it, so don't use it for secrets. |
| `shared` | Everyone sees one value and up to 20 previous values. Anyone who can answer can change it. |

Use `options` for 2 to 16 choices. For a slider, replace `options` with `"max": 100`. Set the maximum to a whole number from 1 to 100. The slider accepts values from zero to that maximum and shows **Unset** until someone answers.

Changing the prompt or `version` keeps the answers. Use a new `key` for another round. To use the card on a different board, choose **Reuse without answers** and copy the definition into a new HTML card. Answers stay on the original board and don't appear in HTML exports.

Where available, **Review with agent** prepares the shared value for you to send. It leaves out personal answers and votes.

For a calculator, ask your assistant to build a [`json-render`](#json-render-nodes) card.

## HTML nodes

Except for [interactive card definitions](#interactive-cards), `html` nodes render a self-contained HTML/JS document in a sandboxed iframe.
Use them for Chart.js, D3, custom widgets, or any HTML you can write or paste.

The sandbox runs with `allow-scripts` only — no same-origin access, no
top-level navigation, no form submission. Inline `<script>` and CDN
`<script src>` both work. In the browser workbench, local or hosted, a card can import a
library such as three.js. Taller content grows the card. A page that follows its viewport
(`100vh`, or a canvas resized in a `resize` handler) keeps the card's height and scrolls any
overflow. The canvas auto-injects its theme tokens
(`--c-*` and `--color-*` aliases) into the iframe `<head>` so artifacts can
match the active theme. Theme updates are posted into sandboxed HTML iframes,
so theme-aware HTML can follow dark/light switches without reopening the node.

```ts
canvas_node({
  action: 'add',
  type: 'html',
  title: 'Cost projection',
  html: '<canvas id="c"></canvas><script src="https://cdn.jsdelivr.net/npm/chart.js"></script><script>...</script>',
})
```

A fragment without `<html>`/`<head>` is wrapped in a full document
automatically. Default size is 720×640.

Changing a mounted HTML card's `data.axCapabilities` reboots its iframe bridge, including
late enable and disable/re-enable. Emits from the old document are rejected; enabling AX
still cannot exceed the HTML node's capability ceiling.

Presentation mode is opt-in. Raw HTML nodes do not show the browser `Present`
button unless callers set `presentation: true`; prefer the `presentation`
primitive when the user explicitly asks for a PowerPoint-like deck, pitch,
briefing, workshop walkthrough, or fullscreen story.

HTML nodes also store an agent-readable semantic sidecar. Callers can pass
`summary`, `agentSummary`, `embeddedNodeIds`, or `embeddedUrls`; when no summary
is provided, PMX derives `data.contentSummary` from visible HTML text and stores
`data.agentSummary` for search, pinned context, and spatial context. Scripts and
styles are ignored during extraction.

### HTML primitives

`html-primitive` is a virtual schema type that creates a normal sandboxed
`html` node from a reusable communication template. Use it when a long markdown
answer would be easier to review as an option grid, implementation timeline,
review sheet, PR writeup, code walkthrough, system map, design sheet,
component gallery, interaction prototype, flowchart, SVG illustration set,
presentation, explainer, status report, incident report, triage board, config
editor, or prompt tuner.

The card's ⋯ menu offers **Copy JSON** for primitives with JSON export (all except
the custom `presentation` template). It copies the mounted document's current
state, including interactive edits, rather than the original server data.
Open the viewer first; unavailable/reloading content or denied clipboard access
shows a failure message. Copy prompt and the shared inner-header copy buttons are
removed. Primitive-specific actions such as Copy diff and Copy SVG remain.
Ordinary HTML nodes do not receive this menu item.

Omitted fields may use the template's examples. Explicit empty arrays, empty
strings, or `null` mean “show nothing”: the field's section, heading, and
dependent controls are omitted rather than replaced with sample content.
Other populated or omitted fields keep their normal behavior. Empty `slides`
or flow `steps` also omit navigation/run controls; an AX board's live task
controls remain available when only its optional note is empty.

Two kinds are **live AX control surfaces** rather than static documents, and are
the only primitives created with AX enabled:

- **`ax-board`** — give the agent tasks, watch their status change as it works,
  and run a bounded task loop. Task rows read from live AX state,
  so a status the agent sets anywhere shows up here.
- **`ax-flow`** — the same controls drawn as a task flow with an explicit
  loop-back rail, plus **Materialize to board**: the flow is laid out as real
  canvas nodes joined by `flow` edges (and a dashed `references` loop edge),
  each linked to a work item so the node's status chip tracks progress.
  Re-materializing replaces the previous flow instead of duplicating it.

Use the workbench composer for human steering. Sandboxed panels cannot send instructions.
Both panels stop their loop on reload; the work items are the durable record.

**Overview** and **Work Board** are separate cards. Place, resize or close either independently. Both read the same tasks. Use `canvas_render { action: "workboard", card: "overview" }` for planning and `card: "board"` for status columns. Repeat requests reuse the corresponding card.

In the local workbench, Overview shows pending questions, blocked work first under **Agent activity**, and evidence beside each result. Choose one of the agent’s options or type an answer for an open question. Nothing is selected in advance. **Record answer** saves the answer for waiting agents without sending a handoff.

**New plan** saves a work card without starting an agent. **Review handoff** copies the card into the workbench composer. Choose a receiving agent and select **Send to** that agent. A local inbox write does not confirm host pickup. **Keep draft in tab** sets an edited handoff aside; **Resume draft** reopens it beside the original plan. Reloading or leaving the board clears these drafts. If the plan changed, copy any edits and prepare a fresh handoff before sending.

For a verified result, create four `html` nodes with `primitive: "verification"`. Title them **What changed**, **Decisions**, **Video proof**, and **Screenshots**. Set `data.part` to `change`, `decisions`, `video`, or `screenshots` respectively. Supply the same revision and only that part’s evidence: `steps: [{title, detail}]` for the changed flow, `decisions: [{title, rationale, commit}]`, `video: {src, caption}`, or `screenshots: [{src, caption}]`. Media accepts HTTPS or inline raster images and WebM/MP4 video. Missing proof is labeled. Frame the four nodes with a single group named for the result, then link **each child to the result** with `supports` or `contradicts`. Overview opens the original cards from these edges.

### The flow on ordinary nodes

You do not need the panel to drive a flow. A materialized step node carries
`data.axStep`, and the canvas renders native controls on it — **Start / Done /
Blocked** on every step, plus **Run loop / Stop** and a steer box on the first
one. These are canvas chrome, not sandboxed content, so they work on any node
type carrying the stamp.

The native loop runs **server-side**, which is the one real difference from the
panel: it advances when a step's work item is completed, survives a browser
reload, and keeps going while the tab is closed. Same bounds either way — it only
advances while running, stops at its run cap (hard limit 20), and Stop is
persisted immediately. `blocked` or `cancelled` halts it without disarming.

```ts
canvas_node({
  action: 'add',
  type: 'html',
  primitive: 'choice-grid',
  title: 'Implementation options',
  data: {
    items: [
      { title: 'Small patch', summary: 'Least disruption.', pros: ['Fast'], cons: ['Less flexible'] },
    ],
  },
});
```

HTTP callers may post either `{ "type": "html-primitive", "kind": "choice-grid", "data": ... }`
or `{ "type": "html", "primitive": "choice-grid", "data": ... }`. The stored
node remains `type: "html"` with `data.htmlPrimitive`, `data.primitiveData`, and
the generated `data.html` payload. Generated primitives also get an
agent-readable summary sidecar.

Only presentation-marked HTML nodes expose a `Present` button in the browser.
Use the `presentation` primitive for PowerPoint-like decks; it persists
`presentation`, `slideCount`, `slideTitles`, optional `speakerNotes`, and
optional `presentationTheme` metadata while the iframe handles
Arrow/Space/Page Up/Page Down slide navigation. Presentation data supports
`theme: "canvas" | "midnight" | "paper" | "aurora"` or a custom color object with
`bg`, `panel`, `surface`, `border`, `text`, `textSecondary`, `textMuted`,
`accent`, and `colorScheme`.

## Web App

Use a **Web App** when a local build produces a single HTML file. Save it in
`.pmx-canvas/artifacts/` and [open it with the SDK](sdk.md#opening-a-saved-app).
The card stores a path. If you move the board, copy the file to the same relative
path in the new workspace or the app won't load.

Hosted Canvas can't serve workspace files. Use an [HTML card](#html-nodes) instead.
With `canvas_edit_board`, use `operation: "node.add"` and
`args: { type: "html", title: "Cabin vote", html: "..." }`. Replace `...`
with the [poll definition](#interactive-cards) or the document contents, not a file path.

If your own JavaScript needs to share data across browsers, supply an API for it.
For hosted boards, use an HTTPS endpoint reachable from the viewer's browser.
Check CORS and the host's content security policy. Sandboxed requests can send
`Origin: null`, which doesn't identify the caller. Keep secrets on the server.

## MCP App nodes

`mcp-app` nodes embed other MCP servers' UI resources (`ui://...`) directly
on the canvas as sandboxed iframes. Any server implementing the
[MCP Apps extension](https://modelcontextprotocol.io/docs/extensions/apps)
can be opened with `canvas_app { action: "open-mcp-app" }`.

For a standalone `POST /api/canvas/node`, supply `data.url` for a hosted viewer or `data.mode: "ext-app"` with `data.html` for an inline viewer. Without the selected viewer's source, creation returns 400 and adds no card.

On a personal Box, create or update an `mcp-app` card with its self-contained UI resource HTML in `content`. The board viewer uses the same app initialization and display bridge in a scripts-only sandbox. It does not start an MCP server, load workspace paths, or proxy tool calls. Bundle the viewer's scripts and styles inline.

Generic `pmx-canvas node add --type mcp-app` is intentionally rejected —
these nodes need tool/session metadata. Use `canvas_app { action:
"open-mcp-app" }` (or the `canvas_app { action: "diagram" }` Excalidraw
preset) instead.

### Excalidraw preset (hand-drawn diagrams)

[Excalidraw](https://github.com/excalidraw/excalidraw-mcp) ships a hosted MCP
server at `https://mcp.excalidraw.com/mcp`. PMX Canvas exposes a one-call
preset:

```ts
canvas_app({
  action: 'diagram',
  elements: [
    { type: 'rectangle', id: 'a', x: 80, y: 120, width: 180, height: 80,
      roundness: { type: 3 }, backgroundColor: '#a5d8ff', fillStyle: 'solid',
      label: { text: 'Agent', fontSize: 18 } },
    { type: 'rectangle', id: 'b', x: 380, y: 120, width: 180, height: 80,
      roundness: { type: 3 }, backgroundColor: '#d0bfff', fillStyle: 'solid',
      label: { text: 'PMX Canvas', fontSize: 18 } },
    { type: 'arrow', id: 'a1', x: 260, y: 160, width: 120, height: 0,
      startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' },
      label: { text: 'adds nodes' } },
  ],
  title: 'Agent → Canvas',
});
```

For any other MCP App, call `canvas_app { action: "open-mcp-app" }` directly
with the server's transport, tool name, and arguments.

## Shared node behavior

The spatial board and its content scale proportionally at every zoom, without
switching layouts. Iframe previews mount automatically near the viewport and
remain mounted to preserve arbitrary app state. There is no lifetime preview cap;
memory use grows with the viewers visited. Board links and Mermaid render inline.

Full node reads expose server-owned `createdBy`, `lastEditedBy`, and
`contentRevision`. Authors distinguish human, agent, system, and unknown;
legacy nodes remain unknown. The revision advances on semantic content changes,
including group membership and undo, but not moves or resizes. Links are tracked
apart: `linksRevision` advances on both ends when a link is added, retyped,
relabelled or removed, and never advances `contentRevision`. Each edge carries
the `revision`, `changedBy` and `changedAt` of its latest such change — its author
until someone changes it again — and the `createdBy` and `createdAt` of whoever first
drew it (generated code-graph and board-map edges carry none). Undoing a deletion
restores the link with its original author. These fields describe provenance, not permission, and
caller-supplied author fields are ignored.

Creation applies per-type frame defaults and readability minimums. When a
dimension is defaulted or clamped, HTTP and MCP create responses include a
`sizeAdjustment` with requested and applied dimensions plus the reason.
`strictSize: true` bypasses minimum-size clamping; it does not change defaults
for omitted dimensions.

`prompt` and `response` render conversation turns. Direct node creation through
HTTP or MCP excludes these internal types. Batch `node.add` accepts them only
without `destinationBoardId` or `requestId`.

### Automatic sizing of authored iframe cards

HTML (except presentation decks), Mermaid, JSON-render, graph, and Web App
cards can grow as their rendered content changes. This changes node geometry;
**Fit view** only changes the camera. Height measurements include title-bar and
body padding, grow only up to 1400px, and never change the width. Content beyond
that limit may still scroll; this is not a general shrink-to-content action.

Fitting waits for local or remote human grabs to end. A growing ungrouped,
screen-unpinned card moves downward if needed to leave a 24px gap from neighboring
cards, without moving those neighbors. A relocation records one undo step for
both size and position; height-only adjustments do not add undo entries.
Repeated measurements from the same document do not reverse Undo or a smaller
height set by another writer. Changed content dimensions, width or chrome can
fit again. Replacing or reopening the viewer starts a fresh measurement, so this
suppression does not survive reload, collapse/reopen or a board switch.
Grouped or screen-pinned cards retain their positions. Collapsed cards and cards
marked `strictSize` or `userResized` are not automatically resized. Hosted MCP
apps and webpage viewers do not use this authored-content fitting behavior.

Read the settled node geometry after mounting rather than treating requested
dimensions as final. Prefer targeted node reads or the CLI's projected layout
fields over fetching full content merely to check spacing.

### Move original cards between boards

Use **Move to new board** from the selection bar or a group's **⋯** menu. Name the
destination, preview the expanded selection and its pins/README/history effects, then
choose **Move and open**. Groups include all descendants. The source receives a working
portal; the destination contains the same card identities, not copies. A late reply never
overrides a newer board choice. If the reply is interrupted, **Retry move** reuses the same
request without creating a duplicate destination.

You can't move an [interactive card](#interactive-cards) or a group containing one.
Choose **Reuse without answers** on the card to copy its definition instead.

Save or cancel local drafts first. Runtime sessions, streams, authority-bearing controls,
partial imports and unsupported cross-board references can refuse the whole move with a
reason. Read-only live task cards keep their original owner; moving never starts or cancels
a task. Board-space annotations stay on the source. Pre-move Undo/Redo clears on affected
boards; older snapshots remain inspectable, but cannot restore across that boundary.
See the [move contract](http-api.md#move-original-cards-to-a-new-board) for agent access.

## Schema-driven discovery

Agents don't have to guess node shapes. The running server exposes its create
schemas, json-render component catalog, and node-type examples:

- `canvas_render { action: "describe-schema" }` / `GET /api/canvas/schema` — list all
  node-create schemas, required fields, json-render components, HTML primitives, and sample payloads
- `canvas_render { action: "validate" }` / `POST /api/canvas/schema/validate` — validate a
  json-render spec, graph payload, or HTML primitive payload **without** creating a node
- `canvas_query { action: "validate" }` / `GET /api/canvas/validate` — validate the current
  layout for collisions, containment, and missing edge endpoints
- `canvas://schema` — the same data as an MCP resource

The CLI's `node schema` / `validate spec` subcommands surface the same data
from the terminal.

MCP node creation uses dedicated composite actions for structured node
families. Read `mcp.nodeTypeRouting` from `canvas_render { action:
"describe-schema" }` when in doubt:
`json-render` → `canvas_render { action: "add-json-render" }`,
`graph` → `canvas_render { action: "add-graph" }`,
`html-primitive` → `canvas_node { action: "add", type: "html", primitive: "<kind>" }`,
`html` → `canvas_node { action: "add", type: "html" }`,
`mcp-app` → `canvas_app { action: "open-mcp-app" }`,
`group` → `canvas_group { action: "create" }`.
Basic nodes (`markdown`, `status`, `file`, `image`, `webpage`) use
`canvas_node { action: "add" }`.
