# Replay agent requests

These evals measure whether a fresh agent can draft requests from the bundled guides. The agent never gets a live board. Bun sends the drafts to real Canvas handlers on a disposable database. The React case checks a spec against the Canvas validator, not the rendered UI.

## Run from the repository root

```sh
bun tests/agent-evals/adapter.ts                         # offline controls, no model
bash tests/agent-evals/live.sh adapter                   # one Claude Code session
bash tests/agent-evals/live.sh react                     # one Claude Code session
bun tests/agent-evals/adapter.ts test-results/agent-evals/adapter.*/answer.json
bun tests/agent-evals/react.ts test-results/agent-evals/react.*/answer.json
```

The local launcher needs a subscription login and a Claude Code CLI with `--restricted` and `--safe-mode`. It saves each run's inputs and answer separately. It passes `AGENTS.md` as extra system instructions, makes `CLAUDE.md` and the relevant guides available to read, and restricts tools to file reads and searches. Edit the `.txt` tasks, guide files or launcher in a disposable checkout. Never include transcripts, private boards or credentials.

In Amp, start a fresh Claude Code agent with Sonnet 5.5 for each sample. Send `adapter.txt` or `react.txt` verbatim, pointing the React agent at `skills/json-render-react/SKILL.md`. Amp supplies its own system prompt, tools and `AGENTS.md`. Verify which files it read and save just the answer's JSON object without correcting it. Pass the saved file paths to the matching Bun command. Keep Amp and CLI scores separate.

For comparisons, hold the task, model, host, tools, project instructions and grader fixed. Swap only the guide under test. For the old examples, take the skill files from `3640b22b` (before `f7eb917a`). Use fresh sessions per condition and report each check separately. A missing request scores zero. Unsupported shapes are not dispatched. A nonzero exit can also mean an invalid file or setup failure. Never count a run without a score as a pass.

## What the controls catch

| Case | Historical mistake or control | Pass condition |
| --- | --- | --- |
| Backup | 0.11 release check queried `/api/canvas/schedules` (404) | Read the disabled schedule without starting a backup. |
| Work | 0.13 guidance audit (`25b71048`): `canvas_ax_work list` fails validation | Return the seeded completed task without serialized context. |
| Poll | 0.12.1 worker guide (`f7eb917a`): POST to the inbox returns 404 | Return the broadcast and amber's message, excluding blue's. |
| Mark | Negative control: an anonymous acknowledgement can succeed while hiding the broadcast from everyone | Remove only amber's copy. The grader substitutes the generated broadcast ID for `s-17`. |
| React | 0.12.1 React guide (`f7eb917a`): an object-valued root with nested children fails validation | Canvas accepts the spec and the Release card contains a primary Approve button. |

The no-argument adapter run checks both known mistakes and valid requests. It does not estimate model quality. The evals complement the broader scenarios in `skills/pmx-canvas/evals/evals.json`; they do not score that whole catalog, skill discovery or autonomous tool execution.
