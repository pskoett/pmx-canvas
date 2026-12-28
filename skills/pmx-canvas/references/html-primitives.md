# HTML Primitive Authoring

Use this guide when creating reusable sandboxed HTML communication primitives through
`canvas_node { action: "add", type: "html", primitive, data }` or `pmx-canvas html primitive add`.

## What They Are

HTML primitives are generated `html` nodes. PMX Canvas stores the generated HTML in the normal
sandboxed iframe node, plus metadata describing the primitive kind and source data.

- Use them when markdown becomes too dense.
- Prefer them for communication artifacts: choices, plans, reviews, maps, explainers, reports,
  lightweight editors, and handoff boards.
- Keep using `canvas_node { action: "add", type: "html", html }` for bespoke one-off HTML and JS.

The design language is inspired by high-density HTML communication patterns: strong hierarchy,
metric cards, sticky context panels, annotated snippets, inline SVG figures, and copy/export actions.
Do not copy upstream demo HTML verbatim; use the PMX primitive catalog and data shapes instead.

## Current Catalog

| Kind | Best use |
|------|----------|
| `choice-grid` | Side-by-side options with pros, cons, tradeoffs, and evidence |
| `plan-timeline` | Sequenced implementation plans with risks, flow, and checkpoints |
| `review-sheet` | PR or code review findings with severity, file, line, and diff context |
| `verification` | Create four separate cards: What changed (`part: "change"`, labeled `steps`), Decisions (`decisions`), Video proof (`video`), Screenshots (`screenshots`). Give each its own evidence and the same revision. Group the four IDs, and link each card to the result with `supports` or `contradicts` so Return view can open it directly. |
| `pr-writeup` | Reviewer-ready PR narrative with motivation, file tour, tests, and rollout |
| `system-map` | Architecture/module maps with entry points and relationships |
| `code-walkthrough` | Guided source-path explanations with ordered steps and snippets |
| `design-sheet` | Visual directions, palettes, tokens, type samples, and rationale |
| `component-gallery` | Component variants, states, sizes, and accessibility notes |
| `interaction-prototype` | Throwaway interaction or motion studies with live controls |
| `flowchart` | Process, journey, pipeline, and failure-path diagrams |
| `deck` | Compact arrow-key narrative decks with speaker notes |
| `presentation` | Fullscreen-ready PowerPoint-like slide decks for briefings and pitches |
| `illustration-set` | Inline SVG figure sheets with captions and SVG copy/export |
| `explainer` | Feature or algorithm explainers with TLDR, steps, FAQ, and glossary |
| `status-report` | Skimmable project health with metrics, shipped/slipped lists, and next actions |
| `incident-report` | Incident summaries with impact, timeline, root cause, logs, and action items |
| `triage-board` | Human-reorderable Now/Next/Later/Cut boards with markdown export |
| `config-editor` | Feature flag or config editors with dependency warnings and diff export |
| `prompt-tuner` | Prompt/template editors with variable previews and copy export |
| `ax-board` | Create tasks, watch the live queue and control bounded loops |
| `ax-flow` | Drive ordered steps and materialize them as linked cards and work items |

## Request Shape

Use the running server as the source of truth before constructing data payloads:

```bash
pmx-canvas html primitive schema --summary
pmx-canvas html primitive schema --kind explainer
```

Local MCP: pass one of these objects to `canvas_node`. For an explanation:

```json
{
  "action": "add",
  "type": "html",
  "primitive": "explainer",
  "title": "HTML Primitives",
  "data": {
    "summary": "Reusable generated HTML nodes for rich agent-to-human communication.",
    "steps": [
      { "title": "Pick a primitive", "detail": "Match the work product to the catalog kind." }
    ]
  },
  "x": 120,
  "y": 80,
  "width": 980,
  "height": 760
}
```

For a task queue:

```json
{"action":"add","type":"html","primitive":"ax-board","data":{"note":"Add review tasks here","defaultRuns":2}}
```

For an ordered review:

```json
{"action":"add","type":"html","primitive":"ax-flow","data":{"steps":[{"title":"Read the change"},{"title":"Check the result"}],"loop":{"enabled":true,"maxRuns":2}}}
```

Only these two AX controls default to enabled through local registry creation. Creating a panel does not run a worker. **Materialize to board** creates cards and tasks. Before repeating it, inspect the [existing flow and task history](workbench-workflows.md#ready-made-control-surfaces-047--prefer-these-over-hand-rolling).

CLI shape:

```bash
pmx-canvas html primitive add \
  --kind choice-grid \
  --title "Implementation Options" \
  --data-json '{"items":[{"title":"Small patch","summary":"Least disruption","tradeoff":"Limited future flexibility","pros":["Fast"],"cons":["May need follow-up"]}]}'
```

Important details:

- MCP uses `primitive` (`kind` is an alias). CLI uses `--kind`. The Bun SDK uses `canvas.addHtmlPrimitive({kind: "explainer", data: {summary: "Release notes"}})`. That SDK method does not copy descriptor AX grants. For live controls use registry creation and verify the saved capabilities and actual interaction.
- `title`, `data`, `x`, `y`, `width`, `height`, and `strictSize` are optional.
- The persisted node type is `html`, not a separate durable `html-primitive` node type.
- `html-primitive` is accepted by schema validation and convenience creation paths as a virtual type.
- Local `canvas_batch` accepts `node.add` with the same `args` minus `action`. To create a generated primitive on another board without opening it, use `targetBoardId` or the Amp plugin's existing binding. Omit `destinationBoardId` and `requestId`; those fields are for static creation. Hosted Box edits use a separate schema.

## Payload Rules

- Keep titles short and scannable; put detail in structured fields.
- Prefer arrays of small records over one large prose blob.
- Include file paths, line numbers, test commands, and exact statuses when the primitive is review or engineering focused.
- Use `summary`, `why`, `risks`, `next`, `tests`, and `reviewFocus` fields when the chosen primitive supports them.
- For `presentation`, use `slides: [{ title, kicker?, body?, bullets?, metrics?, note? }]`; keep one idea per slide, use `metrics` for big numbers, and put speaker notes in `note`.
- Only choose `presentation` when the user explicitly asks for a PowerPoint-like deck, pitch, briefing, workshop walkthrough, or fullscreen story. Otherwise create a normal `html` node or a non-presentation primitive.
- Presentation data supports `theme: "canvas" | "midnight" | "paper" | "aurora"` or a custom color object with `bg`, `panel`, `surface`, `border`, `text`, `textSecondary`, `textMuted`, `accent`, and `colorScheme`.
- For visual primitives, provide colors as hex/rgb/hsl values only; unsafe color strings are discarded.
- For editor primitives, seed realistic initial columns, flags, controls, variables, or template text so the human can interact immediately.

## Human Feedback Loop

Interactive/editor primitives are useful when the human should modify state and return it to the
agent.

- `triage-board` lets the human reorder and rebucket items, then copy markdown.
- `config-editor` lets the human toggle flags and copy a diff-like export.
- `prompt-tuner` lets the human edit prompts, preview sample substitutions, and copy the current prompt state.
- `interaction-prototype` exposes live controls and copyable config for implementation tuning.
- Tell the human which copy/export button to use, then ask them to paste the result back if you need to act on edits.

The card menu also offers **Copy JSON** for non-presentation HTML primitives. Open the viewer
first: this reads its current interactive state, preferring the expanded frame when present,
not a stale export of saved node data. The reply is bound to the frame source, document token
and request ID; the parent workbench requests clipboard access from the human's click.
Clipboard permission or host limitations can still refuse the copy and show an error.
This does not persist edits, support arbitrary raw HTML, or replace the per-format buttons above.

## Sandbox And Persistence

- Primitive output runs inside the existing HTML iframe sandbox with scripts allowed but no same-origin access.
- Generated HTML receives PMX Canvas theme CSS variables so it adapts to the current canvas theme, and sandboxed iframes receive live theme updates when the canvas theme changes.
- Generated and raw HTML nodes store an agent-readable summary sidecar (`agentSummary`, `contentSummary`, and embedded references) for search, pinned context, and spatial context.
- Only presentation-marked HTML nodes have a browser `Present` button. Use it for `presentation` nodes so the human can review the deck fullscreen, navigate slides with arrow keys/Space/Page Up/Page Down, and exit with `Esc` or `Exit presentation`.
- Presentation primitives also persist `presentation`, `slideCount`, `slideTitles`, and optional `speakerNotes` metadata so agents can understand the deck without parsing the iframe HTML.
- Primitive data is persisted in canvas state; do not include secrets, credentials, private tokens, or unnecessary personal data.
- Treat primitives as communication surfaces, not authoritative application state. If the result must be machine-roundtrippable, keep the original data in the node metadata or another structured node as well.

## Picking The Right Primitive

- Pick `choice-grid` when a decision has competing options.
- Pick `plan-timeline` when sequence, dependency, and risk matter.
- Pick `review-sheet` or `pr-writeup` for code review and pull-request communication.
- Pick `system-map`, `code-walkthrough`, or `flowchart` for architecture and source explanations.
- Pick `design-sheet`, `component-gallery`, `interaction-prototype`, or `illustration-set` for visual/product work.
- Pick `presentation` when the human asks for a PowerPoint-like deck, pitch, briefing, workshop walkthrough, or fullscreen story.
- Pick `explainer`, `deck`, `status-report`, or `incident-report` for narrative reporting.
- Pick `triage-board`, `config-editor`, or `prompt-tuner` when the human needs to edit or return structured feedback.
