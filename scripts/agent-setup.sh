#!/usr/bin/env bash
# Prepares a Copilot cloud sandbox session (or any fresh Linux box) to build and run the e2e and
# proof suites. Sessions on GitHub Actions get the same tools from copilot-setup-steps.yml instead.
# Idempotent; uses only hosts on Copilot's recommended firewall allowlist (npm and Playwright CDNs,
# Ubuntu/Debian archives). Keep the versions in step with .github/actions/setup-e2e/action.yml.
set -euo pipefail
cd "$(dirname "$0")/.."

BUN_VERSION=1.4.4

if [[ "$(bun --version 2>/dev/null || true)" != "$BUN_VERSION" ]]; then
  echo "[agent-setup] Installing Bun $BUN_VERSION from npm"
  npm install --global --no-fund --no-audit "bun@$BUN_VERSION"
  hash -r
fi
echo "[agent-setup] bun $(bun --version), node $(node --version)"

echo '[agent-setup] Installing locked dependencies'
bun install --frozen-lockfile

sudo_cmd=()
if [[ $EUID -ne 0 ]] && command -v sudo >/dev/null 2>&1; then sudo_cmd=(sudo); fi

echo '[agent-setup] Installing Playwright Chromium'
if ! "${sudo_cmd[@]}" env "PATH=$PATH" node node_modules/@playwright/test/cli.js install-deps chromium; then
  echo '[agent-setup] Could not install Chromium system libraries; trying the browser anyway' >&2
fi
# Run the browser installer under Bun: Playwright 1.58.2's zip extraction stalls under Node 26.
bun node_modules/@playwright/test/cli.js install chromium
node -e "require('@playwright/test').chromium.launch().then((browser) => browser.close())"

# Only scripts/pr-proof.ts needs ffmpeg (for the GIF preview); the tests run without it.
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo '[agent-setup] Installing ffmpeg'
  if ! { "${sudo_cmd[@]}" apt-get update -qq && "${sudo_cmd[@]}" apt-get install -y -qq --no-install-recommends ffmpeg; }; then
    echo '[agent-setup] ffmpeg unavailable: proof runs still record WebM, but without GIF previews' >&2
  fi
fi

echo '[agent-setup] Ready'
