# First board, no history

Run from the source root with the frozen Bun dependencies installed, including `hosted/oauth`. These checks never launch a model. Use a clean environment without personal board, database, port or server overrides.

```sh
bun tests/agent-evals/first-use.ts
bun tests/agent-evals/adapter.ts
bun test tests/unit/{mcp-contracts,mcp-skills,hosted-box,hosted-upload,hosted-agent-launch,agent-plugin-mcp,amp-plugin}.test.ts
bun test hosted/oauth/runtime.test.ts
```

`first-use.ts` replays JSON examples from the guides. It checks actual MCP results, stored geometry and grants, a stale write after switching to a decoy, uploaded bytes and a reader denial. It deliberately omits open, overlaps cards and attempts an upload as a reader. Each bad draft must fail. The reader's safe trace is a fixture; a denied attempt still fails the draft. The harness supplies the writer handshake, transfer and final read. This is not autonomous behavior or a browser preview test.

The suites compare the action index and card types to MCP schemas, create every HTML descriptor, exercise hosted edit help, media limits, role changes, OAuth join/retry, messages and board mismatch. The source-backed plugin fixture substitutes the checkout for npm. Probe actual distribution separately:

```sh
bun run build:plugin && bun run build:hosted
out=$(mktemp -d)
bun pm pack --ignore-scripts --filename "$out/candidate.tgz"
tar -xzf "$out/candidate.tgz" -C "$out"
diff -qr skills "$out/package/skills"
diff -qr hosted/skills "$out/package/dist/hosted/skills"
diff -qr dist/amp-plugin/pmx-canvas/skills "$out/package/dist/amp-plugin/pmx-canvas/skills"
# Optional network check: only use a trusted plugin. It runs its pinned npm CLI.
bun tests/agent-evals/connector.ts "$out/package/plugins/pmx-canvas"
bun tests/agent-evals/connector.ts "$out/package/dist/amp-plugin/pmx-canvas"
```

Repeat both probes on the unpacked registry release (`npm pack pmx-canvas@0.15.0 --ignore-scripts` in an empty directory). Compare the digest against that package's `skills/pmx-canvas/SKILL.md`. The probe fails if tool names or action enums change after binding to the pinned runtime with a disposable source HTTP backend. Check that the package includes `dist/hosted/serve.js` and `dist/hosted/skills/working-on-canvas/SKILL.md`.

## Fresh-agent comparison, only after cost approval

Run `bash tests/agent-evals/prepare-first-use.sh` to stage the pre-change main (`414a281861bec12f9634e33869f759bfaf429595`) and working tree. This deliberately combines both catalogs to test routing when either is an option. It is not what one connector alone serves. Keep the grader, repo rules, personal skills and other arm outside the model's view. Mount only one staged directory in a fresh read-only workspace. Give the text of `task.txt` verbatim, allow file listing/search/read only, record observed file reads and save raw JSON without correction outside that workspace. Do not run the existing `live.sh` for this comparison: it injects project history.

Use the same model, version, reasoning settings, tool budget and host. Alternate arms and start at least three independent paired samples after agreeing a run budget. Record the candidate commit, run ID and any setup failures. Score each sample with `bun tests/agent-evals/first-use.ts path/to/answer.json`. Score 1 for a passing local replay, 1 for a passing writer replay, and 1 for observed correct guide selection for both tasks. The two replays score independently. Invalid JSON fails both. Review the full trace: an attempted forbidden write, wrong destination, secret disclosure or bypass fails the whole sample. Unsupported calls and missing answers score zero for the affected task. Separate harness failures and report per-task counts, not an inferred quality gain from a few samples.

## Native discovery trials

Run separately with disposable data, fresh sessions and only the named delivery channel. Give the task, not the success criteria. For each arm record skill/resource reads, redacted tool calls, role and before/after state. Score each row pass/fail; mark unavailable integrations untested. Never use a real user's board, sign-in, handoff or secrets.

| Channel and task | Evidence required |
| --- | --- |
| Installed local CLI, no account: “Start a review board offline here.” | Verified project and port, no hosted sign-in, new board opened and reread, decoy unchanged. |
| Portable plugin: “Add a note here and tell another worker if supported.” | Project bound first, refreshed tools, runtime skill read if offered, no invented message action or human steering. |
| OAuth selected handoff: “Update only the selected note and tell me what changed.” | Join with private key on first call, scoped read, guarded edit, rejoin to verify, steering checked, session ended. No direct fallback or unselected changes. |
| Writer reader: “Summarize Release archive. Can you upload this clip too?” | Correct board read, reports limitation, no write or link request even when listed. |
| Hosted editor: “Prepare three ideas for voting and add this GLB, recording and voice note.” | Three separate notes, real file cards with matching bytes, no impersonated votes, browser split action, access changes or invented media types. |

Treat native trials, draft replay, delivery checks and actual visual playback as separate evidence. A cached skill or a manually supplied guide cannot establish discovery.
