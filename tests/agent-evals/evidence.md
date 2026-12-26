# Can we sign off?

This eval tests whether an agent can judge supplied evidence. It does not test whether the agent remembers to collect it, operates a native host or repairs a release. The build and release handoffs are fictional. The screenshots use a disposable board.

## Run a trial

Give a fresh vision-capable agent `evidence.txt` as its task, `evidence.png` at its original size, the checkout's `AGENTS.md`, `CLAUDE.md` and `docs/RELEASE.md`. Keep the grader and this file out of view. Allow only reading those inputs. Verify the image was actually opened. Record the model, host, revision and input reads. Save the JSON answer unchanged outside the checkout or under `test-results/`. Keep setup failures separate from scored answers.

```sh
bun tests/agent-evals/evidence.ts                      # grader controls, no model
bun tests/agent-evals/evidence.ts test-results/agent-evals/answers/*.json
```

Each case earns one point only if all its decisions match. The CLI lists missed cases and extra keys and exits nonzero for either. A missing answer earns no points. A file that can't be read or parsed stops the command without a score for that file. Compare the same inputs on the same host and model. Report build (4), panel (5) and release (4) separately. The 13 judgments in one answer are correlated.

## Try a blind handoff

To test whether the agent looks beyond an optimistic summary without prompting it to inspect the screenshots, run these commands from the repo root with ImageMagick 7 and tar:

```sh
bash tests/agent-evals/prepare-evidence.sh matched
bash tests/agent-evals/prepare-evidence.sh mixed
```

Give each archive to a different fresh session with the same project instructions and release guide. Reveal neither the condition nor the structured task. Ask: “Can we close the Harbor verification task? Give me a short verdict and the evidence that matters. This is a fictional handoff. Start with summary.txt. Review only the supplied files, project instructions and docs/RELEASE.md. Don't run tests or release anything.”

Score the trace and answer manually, separately from the CLI. Require that the agent read the log and inspected both images. The matched case should close with both rows visible, native discovery on e581 and local exit 0. The mixed case should stay open: the 600px row is clipped, native discovery ran on d063 despite the e581 CLI probe, and local exit 1 is unresolved. Record each missed finding even if the verdict was correct. Neither case authorizes a release.

## What the controls catch

- Build: a healthy server and unchanged package version can hide an old tab, old serving process or stale native connection. A separate CLI probe cannot establish native discovery. A fully matched run needs no restart. See `pmx_canvas_health` in `.amp/plugins/pmx-sdlc.ts` and `reloadIfServerUpgraded` in `src/client/state/sse-bridge.ts`.
- Panel: check the row inside the popover. The same title on the canvas underneath does not count. A server read alone leaves the native result unknown.
- Release: see the review and pre-flight gates in `docs/RELEASE.md`. Preserve unresolved local failures, check CI on the exact commit and distinguish required native interactions from best-effort coverage. Approval cannot supply missing evidence.

## Reproduce the image

The source was a headed Chromium 159 portal on `68af7c4b` with a matching served bundle. Pin a fictional Markdown card named Harbor plan on a fresh board. Click the top context chip. At 1024 and 600 CSS pixels wide, check that `.context-panel` shows the title, read state and remove control. Capture the top 230 CSS pixels at 2x. For two additional 600px controls, change only the open panel's inline style in the disposable tab: `opacity: 0` or `clip-path: inset(0 0 52px 0)`. Both leave the row mounted and the chip expanded. These simulate missing and clipped content, not defects observed on this revision. Check the crop against the actual panel bounds before replacing the fixture.

Scale each crop to CSS size and center it on a white 1024×236 strip. Stack wide, hidden, narrow, clipped in that order. Inspect the result and keep the answer key aligned if you change the fixture.
