# Copilot Instructions

## Design

Before changing anything a person sees (styles, chrome, node renderers, Home, edges), follow the
Design section of `AGENTS.md`: build to the drawings in `docs/design/` per the guide and build
plan in `docs/design.md`.

## Review and completion

Follow `AGENTS.md` for agent-performed review, visual verification and reproducible evidence,
including focused review of high-blast-radius changes. Do not assign Peter another personal
review or request the same approval again. Report unverified coverage honestly and keep
authorization for publishing, production and destructive actions separate, as described in
`docs/RELEASE.md`.

## Verify before asking for review

Reviewers should see the change working, not take the description's word for it. Before you ask
for review on any change to behavior or UI:

1. Run the tests that own the risk (see `skills/pmx-canvas-testing/SKILL.md`): at least
   `bun run lint`, `bun run typecheck` and `bun run test`; for anything under `src/client/` or a
   user-visible flow, also `bun run test:web-canvas` (it rebuilds the bundle first). On GitHub
   Actions the setup steps already installed Bun, Node, dependencies, ffmpeg and Playwright
   Chromium. In a cloud sandbox session they did not run: if `bun --version` is not 1.4.4 or
   Chromium is missing, run `bash scripts/agent-setup.sh` first.
2. Add or extend a Playwright test under `tests/e2e/` that drives the changed behavior through the
   real UI and fails without your change. Tag it as proof and attach a screenshot of each state a
   reviewer should judge:

   ```ts
   test('Pinned cards show a blue rim', { tag: '@proof' }, async ({ page }) => {
     // ... drive the feature ...
     await test.info().attach('Card pinned', { body: await page.screenshot(), contentType: 'image/png' });
   });
   ```

   Proof tests record video automatically. Keep each one short and focused on the change.
3. Run your proof tests by file, for example `bun run test:proof tests/e2e/canvas.pw.ts`, then
   `bun scripts/pr-proof.ts collect`. Open the PNGs in `test-results/proof/media/` and check that
   they show what you claim; fix the change or the test if they do not. `test-results/` is
   gitignored: never commit screenshots or videos. If you changed exported types, run
   `bun run build:types` and commit `dist/types`; CI fails on a stale copy.
4. In the pull request description, list the commands you ran with their pass/fail result and say
   what each screenshot should show. Do not write a Proof section yourself: the `PR proof`
   workflow records the `@proof` tests your pull request changed and posts screenshots, an animated
   recording and the full WebM as a Proof comment on the pull request. In a session that does not open a pull request, show the user the
   screenshots and the `.webm` recordings from `test-results/proof/media/` instead.
5. If a check could not run or failed for reasons you could not fix, say so plainly in the
   description. A missing check is not a pass.

You can also check the UI yourself with the Playwright MCP browser against a server you start
with `PMX_CANVAS_DISABLE_BROWSER_OPEN=1 bun run src/cli/index.ts --no-open --port=4313`.

## Agent Skill Pipeline

This repo ships an agent-facing skill pipeline under `.agents/skills/`, `.claude/skills/`, and `.opencode/skills/`.

- Use `skill-pipeline` to classify coding tasks and route them through the right depth.
- For larger implementation work, prefer the pipeline of `plan-interview`, `intent-framed-agent`, `context-surfing`, `verify-gate`, `simplify-and-harden`, and `self-improvement`.
- Use `learning-aggregator` and `eval-creator` for cross-session improvement loops.
- Use the `*-ci` variants for headless CI workflows only.

## Learnings

After solving non-obvious issues, consider logging to `.learnings/` using the `self-improvement` skill format.

- Corrections and best practices: `.learnings/LEARNINGS.md`
- Failures and debugging outcomes: `.learnings/ERRORS.md`
- Missing capabilities: `.learnings/FEATURE_REQUESTS.md`

Promote broadly reusable patterns into `CLAUDE.md`, `AGENTS.md`, or this file when they should guide future sessions.
