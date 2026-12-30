# Release process

Internal recipe for cutting a new `pmx-canvas` release. Lives in `docs/`
rather than the README so end-user agents and humans driving the canvas
aren't distracted by maintainer-only flow. Agents working **on** this
repo (improving the canvas itself) should treat this file as the
single source of truth for the release dance — see also
[`AGENTS.md`](../AGENTS.md) and [`CLAUDE.md`](../CLAUDE.md).

## Pi Roam ships separately

The optional [Pi Roam plugin](../plugins/pi-roam/README.md) has its own npm version. Use Node 26.15.1 for `bun run check:roam`. It stages the shared display fields, installs the plugin lockfile, checks the manifest and types, then runs two Roam workers against the unpacked npm tarball. The root release check includes this gate. Standalone Canvas needs neither Pi nor the plugin's dependencies.

For a plugin release, match `plugins/pi-roam/package.json`, its lockfile and `plugin.json` versions. Check the tarball in a clean Pi using the installation steps below the linked guide's heading, including the guest permission checks. Publishing `pmx-canvas` does not publish `pmx-canvas-roam`. Obtain separate approval before publishing either package.

## TL;DR

1. Land all the changes you want in the release on `main` with green CI.
   Run the tech-debt sweep (below) on everything since the last tag and fix what it finds
   before bumping the version.
2. Bump `package.json` `version`.
   Run `bun run build:plugin` to update the Agent Plugins manifest, canonical adapter runtime
   pin, and generated plugin copies. The portable catalog refreshes only when the pin changes.
   Verify that both the catalog and Amp filter include `canvas_messages`:
   ```bash
   jq -e 'any(.tools[]; .name == "canvas_messages")' plugins/pmx-canvas/tools.json
   jq -e '.["pmx-canvas"].includeTools | index("canvas_messages") != null' dist/amp-plugin/pmx-canvas/skills/pmx-canvas/mcp.json
   ```
   Publish that exact npm runtime version before advertising
   a GitHub plugin release pinned to it.
3. Add a `## [X.Y.Z]` block to `CHANGELOG.md`.
4. Commit, push, wait for `test.yml` green.
5. `git tag -a vX.Y.Z -m "..." && git push origin vX.Y.Z` →
   `publish.yml` runs `npm publish --access public --provenance`.
6. `gh release create vX.Y.Z --notes-file <notes.md>`.
7. Smoke-test the published tarball: `bunx pmx-canvas@X.Y.Z --no-open`.

## Review, evidence and authorization

The agent performs the implementation and release review, including focused review of
high-blast-radius files and breaking contracts. Complete the required checks and inspect
the affected UI workflows before presenting the result. Provide reproducible commands,
decisive outputs, the tested build/commit and environment, and inspected screenshots or
recordings for visual changes. Include review findings and their resolution.

Owner approval to proceed is authorization, not an assignment for Peter to personally
review the diff or repeat the acceptance run. Carry explicit approval forward for the same
action and scope without requesting it again. Pushes, tagging/publication, production or
destructive actions still require their applicable authorization; approval for implementation
or a push alone does not authorize publication. Ask only for a new action, material scope
change or unresolved decision outside the existing approval.

Record unavailable visual/native-host checks as unverified coverage, with the exact missing
evidence. `ownerChecks` in the acceptance guide do not assign those checks to Peter. Exercise
them wherever access permits and ask for human help only for a specific inaccessible check
or action. An automated pass, an owner's go-ahead or an unchecked checklist is not proof that
such a check passed. Missing required evidence and failing pre-flight/CI gates still block
release; best-effort checks remain explicitly qualified and do not create a second owner
sign-off gate. Historical "owner acceptance pending" notes do not require fresh approval
for an already-authorized release.

## Pre-flight gates

Run these locally before tagging. `test.yml` runs the client and browser suites.
For tag releases, `publish.yml` requires a successful Test run for the exact
tagged commit, then reruns build, typecheck, unit tests and release smoke.
Publish does not rerun the client or browser suites. A green remote run does
not clear an unresolved local failure.

```bash
bun install --frozen-lockfile
bun run release:check       # build once, typecheck, lint, unit, client and Playwright
bun run test:e2e-cli        # fresh-workspace CLI eval
bun run release:smoke       # compile the SDK consumer against npm latest and the pack; crash/restart the packed daemon
bun run pack:dry-run        # confirms the tarball shape
```

The `package.json` `files` allowlist selects the public Markdown documents and README screenshots shipped from `docs/`. Design sources, plans, evaluations and release instructions stay in the repository. Check relative links in shipped docs against that allowlist; link to GitHub for unshipped files, including tests and workflows. `skills/` ships in full, but its source-checkout testing helpers still need the repository.

Finish builds and type checks before running browser suites or packed-install browser checks on the same machine. The five-cursor test starts five MCP processes within its 60-second budget.

`bun run test:web-canvas` invokes Playwright through
`scripts/run-playwright.sh`, which runs the Playwright CLI under Node —
do not call `bun x playwright test` directly; it fails before test
discovery with a `.esm.preflight` loader error (ERR-20260508-001).

The reference cases (`tests/e2e/reference-pane.pw.ts`) run in three
Playwright projects, `narrow-600`, `middle-1024` and `wide-1920`: the
workbench lives anywhere from a narrow side pane to a full window. Every
node type must paint at all three or the release does not ship.
Embedded WebKit panes (the Copilot app) stay best-effort.

`bun run test:e2e-cli` starts a local server in a fresh temp workspace
and exercises the CLI flows from
[`docs/evals/e2e-cli-coverage.md`](evals/e2e-cli-coverage.md).

**Bump the pinned version examples.** `Readme.md` pins an exact version in
its install/orb-setup snippets *because* it tells readers to pin. Three
releases in a row shipped pointing at the previous version — twice the
surrounding prose described features that pin does not have, so a reader
following it copy-pasted a broken setup. Before tagging, check both install pins and plain references to the previous release, including version-specific feature notes in skills.

```bash
previous=$(git describe --tags --abbrev=0 --match 'v[0-9]*')
grep -rnF "${previous#v}" Readme.md docs/ skills/
grep -rnE 'pmx-canvas@[0-9]+\.' Readme.md docs/ skills/
```

Update install examples in the docs and skill sources before regenerating plugins. Get approval for README changes. Keep historical warnings tied to the version they describe.

**Sweep for tech debt before every release.** Read `git diff <last-tag>..HEAD` for what
this release leaves behind, not just whether it works, and fix it before tagging rather
than listing it for later:

- **Orphans.** A surface removed but its data path kept: server work, env vars, protocol
  fields, store signals, CSS, tests and docs that only served it.
- **Duplicates.** A second helper, constant or type doing what an existing one does;
  parallel code paths for the same job.
- **Redundant work.** The same board, file or query read more than once per request; work
  that runs on every event but whose result nobody uses.
- **Stand-ins.** A field or revision reused for a meaning it was not built for, where the
  design is still open: record it in the plan with the decision it waits on.
- **Docs that describe what no longer exists**: `docs/`, skills, CLI help, Readme.

**If this release touches CI or the release workflows, review that as
release content.** A changed gate gets its first real run *on this
release*: `e2e-cli` once launched Playwright without installing the
browser, the publish gate once queried `GITHUB_SHA` (the tag object, not
the commit) so it would have blocked every annotated tag, and
`test:coverage` once lacked `PMX_CANVAS_DISABLE_BROWSER_OPEN=1` so it
failed *and* opened a real browser. Ask what happens on a fresh runner
and on a tag event, not just on your machine.

## Versioning

Semantic versioning, in 0.x semver honestly (see `docs/api-stability.md`).
We are pre-1.0, so minor versions — not just major — are the breaking-change
boundary:

- Patch (`0.x.y → 0.x.y+1`): bug fixes, hardening, internal cleanups,
  additive CLI flags / MCP fields. Never breaks a public surface.
- Minor (`0.x → 0.x+1`): documented breaking changes are allowed only here
  (e.g. the 0.2 → 0.3 removal of the 57 deprecated legacy single-purpose MCP
  tools in favor of their composite replacements). Every breaking change in
  a minor needs a `### Breaking` CHANGELOG entry naming the replacement —
  see the release-blocker gate below.
- Major (`0.x → 1.0`): production-stability commitment.

Breaking changes have no deprecation window or compatibility aliases. Update the affected docs, skills and plugin descriptions in the same minor release. The Home `{boardContext}` response replacing a context error or `node list` array is a breaking change, so it cannot ship as a 0.13.x patch.

CLAUDE.md architecture rule #5 keeps public surfaces aligned through registry-owned operations, generated HTTP/MCP dispatch, CLI invocations and the explicit SDK facade. Check the affected transport contracts as well as shared handlers.

## CHANGELOG

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/).
Each release section uses these subheadings:

- **Added** — new public surface (HTTP endpoint, MCP tool/resource, CLI
  command/flag, SDK export, JSON shape).
- **Changed** — behavior changes that aren't strictly bug fixes
  (response shape additions, schema cleanups, stricter validation).
- **Breaking** — removed or incompatibly changed public surface (see
  `docs/api-stability.md`). Required at minor version boundaries whenever a
  public surface breaks; must name the replacement.
- **Fixed** — bug fixes.
- **Internal** — refactors, test additions, docs that don't affect
  the public surface.

Don't ship a release without a CHANGELOG entry. The GitHub release
notes file (`/tmp/pmx-canvas-vX.Y.Z-release-notes.md` by convention)
expands on the CHANGELOG with examples and migration notes.

**Check the entries are under a NEW heading.** Feature commits land bullets
at the top of the file, and three times in the 0.3.x–0.4.x cycles they were
appended under the *already-published* section instead — so the release
notes shipped empty while the previous release's published history claimed
features it never had. Before tagging:

```bash
# every bullet added since the last tag must sit above the last released heading
git diff v<PREVIOUS>..HEAD -- CHANGELOG.md | grep '^+' | head -40
grep -n '^## \[' CHANGELOG.md | head -3
```

Same rule in reverse: never retro-edit a published section to describe new
behavior (a theme's colour was changed in place once, so the released notes
described a build that never shipped it). Correct it forward under the new
version instead.

**Release-blocker gate:** a breaking change without a `### Breaking`
CHANGELOG entry blocks the release (`docs/api-stability.md`). Check the
diff against the previous tag for removed/renamed public surface — MCP
tool names, HTTP routes, SDK exports, CLI flags — before tagging; if
anything broke and isn't named under `### Breaking`, add the entry first.

## Tag → publish

**Immediately before tagging, re-read the Test CI conclusion — never assert it
from memory.** v0.3.2 was tagged and published while its Test run had concluded
*failure*: an interruption landed between the watch finishing and the tag step,
and "CI was green" was recalled rather than checked. A `gh run watch` exiting 0
is only evidence if you actually read its output.

```bash
gh run view <run-id> --json status,conclusion -q '.status + " / " + .conclusion'
gh run view <run-id> --json jobs -q '.jobs[] | .name + ": " + .conclusion'
# every job must read `success` — a matrix job added in THIS release has never run green before
```

The publish workflow ([`/.github/workflows/publish.yml`](../.github/workflows/publish.yml))
triggers on tags matching `v*`:

```bash
git tag -a v0.1.6 -m "v0.1.6 — short summary"
git push origin v0.1.6
```

It will:

1. Verify the tag matches `package.json` version.
2. Require a successful Test workflow run for the exact tagged commit.
3. Re-run build, typecheck, unit tests and release smoke (pack and clean-consumer checks).
   Browser E2E is covered by Test, not rerun by Publish.
4. `npm publish --access public --provenance` using npm Trusted Publishing
   (GitHub Actions OIDC), without an npm token secret. Provenance attestations
   are signed via sigstore and visible on the npm package page.

Watch it complete:

```bash
gh run watch
```

If publish fails after npm has accepted the tarball, you cannot reuse
the same version number. Bump the patch and re-tag.

CI needs no local npm login or `NPM_TOKEN`. The package's Trusted Publisher
must authorize GitHub owner `pskoett`, repository `pmx-canvas`, workflow
`publish.yml`, no environment name, and the `npm publish` action. The job
uses a GitHub-hosted runner with `id-token: write`; Node 24.24.0 bundles
npm 11.21.3, above the OIDC minimum of npm 11.5.1.

A new trust configuration must complete its first successful publish within
2 days or it expires. A manual workflow run validates only and cannot activate
the connection. After the first successful OIDC release, remove the unused
GitHub `NPM_TOKEN` secret, revoke the old npm token, and select npm's publishing
access option that requires 2FA and disallows bypass-2FA tokens. That option
still permits Trusted Publishing. Local manual publishing requires a current
interactive `npm login` session and 2FA.

## Sync consumer skill mirrors

Every release since 0.3.0 has been retested against **stale** skill mirrors:
consumer workspaces (e.g. `personalclaude`) carry copies of the pmx-canvas
skills under `.github/`, `.codex/`, `.claude/`, and `.agents/`, and testers
repeatedly had to sync them mid-cycle before results were trustworthy. After
publishing, update the installed package in the consumer workspace and check
its installed skill copies against that package before trusting skill-guided results.

Start with drift detection, which does not overwrite local changes:

```bash
pmx-canvas skills sync --check   # drift detection only (exit 1 when stale)
```

It discovers the skill copies already installed in the workspace (whatever
agent layout owns them — no host list is assumed) and compares
**whole trees** — `references/`, `evals/`, fixtures — not `SKILL.md` hashes
alone (the 0.3.x–0.4.x cycles repeatedly hit drift where the hash matched but
supporting files were stale). Review the differences and preserve local edits.
Only run `pmx-canvas skills sync --yes` after the owner approves replacing the
affected copies; it replaces all drifted installed copies of `pmx-canvas`,
`pmx-canvas-testing` and `pmx-canvas-orchestration`, and a drifted
`.amp/plugins/pmx-canvas` Amp plugin as a whole tree (reload Amp plugins afterwards). For a clean release-guidance
check without that approval, use a disposable consumer workspace.
Updating the Copilot adapter with `pmx-canvas copilot install-extension --yes`
likewise requires approval to replace its installed files.

## GitHub release

After `npm publish` succeeds:

```bash
gh release create v0.1.6 \
  --title "pmx-canvas 0.1.6 — short theme" \
  --notes-file /tmp/pmx-canvas-v0.1.6-release-notes.md \
  --verify-tag
```

`--verify-tag` makes the command fail if the local tag drifted from
the remote — a small but useful guard.

## Smoke test from npm

```bash
cd /tmp && rm -rf smoke && mkdir smoke && cd smoke
bunx --bun pmx-canvas@<version> --no-open --port=4926 > smoke.log &
SP=$!
for i in 1 2 3 4 5 6 7 8 9 10; do
  curl -sf http://localhost:4926/health >/dev/null 2>&1 && break
  sleep 1
done
curl -s http://localhost:4926/health      # → {"ok":true,"workspace":"…"}
bunx pmx-canvas@<version> --version       # → <version>
kill $SP
```

If `bunx pmx-canvas@<version>` resolves and the health endpoint replies
with `ok: true`, the published tarball is intact end-to-end.

## Common gotchas

- **Showcase screenshots** go to Playwright's per-test output directory as
  `screenshot.png`, leaving tracked images unchanged. To intentionally refresh
  the README image, copy that capture to `docs/screenshot.png`, run
  `bun run build:plugin`, and commit both the source image and
  `plugins/pmx-canvas/assets/preview.png` together.
- **CHANGELOG dates**: use the actual publish date in the
  `## [version] - YYYY-MM-DD` header, not the day you wrote the entry.
- **npm publish is asynchronous now**: a successful publish prints "Your
  package is being processed and may take a few minutes to become
  available" — `npm view` 404s on the new version and `latest` stays on
  the old one for several minutes (~4 min observed for 0.4.8). Poll
  before diagnosing a failed publish; the Publish CI step log's
  `+ pmx-canvas@X.Y.Z` line is the proof it landed.
- **Node 24 deprecation timeline**: GitHub Actions is migrating
  `actions/checkout`, `setup-node`, `upload-artifact` to Node 24 by
  June 2, 2026. The publish workflow already pins `@v5` of all three.
- **OIDC publishing authentication failures**: check that the npm Trusted
  Publisher matches the repository and `publish.yml`, permits `npm publish`,
  and has not expired before its first publish. Check the job still has
  `id-token: write`, runs on a GitHub-hosted runner, and uses npm 11.5.1 or
  newer. Do not restore `NPM_TOKEN` as a workaround. A rerun uses the workflow
  from the original commit, so rerunning an older token-based release does
  not pick up the OIDC change.
