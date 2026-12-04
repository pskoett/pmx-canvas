#!/usr/bin/env bash
# From the repository root. Requires the Box Node/Bun versions, openssl and headed Playwright Chromium.
set -euo pipefail
root=$PWD
if [[ -z ${DISPLAY:-} ]]; then exec xvfb-run -a bash "$0" "$@"; fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/src" "$work/data"
git ls-files --cached --others --exclude-standard -z -- src scripts hosted docs/design dist/canvas package.json bun.lock tsconfig.json | tar --null -T - -cf - | tar -xf - -C "$work/src"
build=$(bun -e 'console.log(Bun.YAML.parse(await Bun.file(".amp/box.yaml").text()).build)')
(cd "$work/src" && bash -ec "$build")
mkdir "$work/pkg"
while IFS= read -r artifact; do
  mkdir -p "$work/pkg/$(dirname "$artifact")"
  mv "$work/src/$artifact" "$work/pkg/$artifact"
done < <(bun -e 'console.log(Bun.YAML.parse(await Bun.file(".amp/box.yaml").text()).artifacts.join("\n"))')
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/key" -out "$work/cert" -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1,DNS:localhost >/dev/null 2>&1
# Exercise each OAuth client and five simultaneous sessions across five people and four roles.
bun tests/e2e/packaged-box-audit.ts "$work" "${1:-$root/test-results/box-audit}"
for panel in copilot-app-home copilot-other-setups copilot-app-handoff setup-chatgpt.com; do
  test -s "${1:-$root/test-results/box-audit}/$panel.jpg"
done
for role in owner edit comment read; do
  for width in 390 1440 2560; do test -s "${1:-$root/test-results/box-audit}/roster-$role-$width.jpg"; done
done
# Match the packaged OAuth card focus, receipt and offline export with the standalone flows.
# The first-spreadsheet test checks upload refresh and minimap visibility in both editions.
flows='One hosted workbench for all four roles|offline local .* launch passes selected cards|inline markdown save updates authoritative|guest names survive reload'
flows+='|human-started session: start from the quiet board|first spreadsheet appears on an empty|export a board from the top bar and open the file with no server'
flows+='|standalone stdio MCP cursor moves between created cards'
flows+='|standalone prompt revisions and self-linked board counts'
flows+='|five standalone stdio MCP cursor labels'
flows+='|renders every canvas node type in the browser|hosts a standard MCP App node and proxies app-only tool calls'
PMX_PLAYWRIGHT_DB_PATH="$work/local.db" bunx playwright test --headed --project=desktop --output "$work/playwright-results" -g "$flows"
find "$work/playwright-results" \( -name 'sessions-*.png' -o -name 'five-local-*.png' -o -name 'launch-local-*.png' \) -exec cp {} "${1:-$root/test-results/box-audit}/" \;
