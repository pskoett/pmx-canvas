#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUN_BIN="${BUN_BIN:-$(command -v bun)}"
PORT="${PMX_CANVAS_E2E_PORT:-4567}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pmx-canvas-e2e.XXXXXX")"
SERVER_LOG="${WORK_DIR}/pmx-canvas.log"
SERVER_PID=""
CLI=("${BUN_BIN}" "run" "${ROOT_DIR}/src/cli/index.ts")

cleanup() {
  if [[ -n "${SERVER_PID}" ]] && kill -0 "${SERVER_PID}" 2>/dev/null; then
    kill "${SERVER_PID}" 2>/dev/null || true
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  if [[ "${PMX_CANVAS_E2E_KEEP_WORKDIR:-}" != "1" ]]; then
    rm -rf "${WORK_DIR}"
  else
    echo "Kept workdir: ${WORK_DIR}"
  fi
}

json_check() {
  python3 -c 'import sys,json; json.load(sys.stdin)'
}

node_id() {
  python3 -c 'import sys,json; print(json.load(sys.stdin)["id"])'
}

assert_json() {
  local expr="$1"
  python3 -c "import sys,json; d=json.load(sys.stdin); assert ${expr}, d"
}

trap cleanup EXIT

if [[ -z "${BUN_BIN}" || ! -x "${BUN_BIN}" ]]; then
  echo "Bun binary not found. Set BUN_BIN or install Bun." >&2
  exit 1
fi

cd "${WORK_DIR}"

# Diagrams use the local MCP fixture so an outage at mcp.excalidraw.com cannot fail this test.
PMX_CANVAS_EXCALIDRAW_MCP_COMMAND="${BUN_BIN} run ${ROOT_DIR}/tests/fixtures/mcp-app-fixture.ts" \
  PMX_CANVAS_DISABLE_BROWSER_OPEN=1 "${CLI[@]}" --no-open --port="${PORT}" >"${SERVER_LOG}" 2>&1 &
SERVER_PID="$!"

READY=0
for _ in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1 \
    && curl -fsS "http://127.0.0.1:${PORT}/api/canvas/state" | json_check \
    && curl -fsS "http://127.0.0.1:${PORT}/canvas/index.js" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.5
done

if [[ "${READY}" -ne 1 ]]; then
  echo "PMX Canvas did not become ready. Server log:" >&2
  cat "${SERVER_LOG}" >&2 || true
  exit 1
fi

export PMX_CANVAS_URL="http://127.0.0.1:${PORT}"

cat > README.md <<'MD'
# E2E Fixture

This is a local file fixture for PMX Canvas CLI coverage.
MD

python3 - <<'PY'
from pathlib import Path
Path('pixel.png').write_bytes(bytes.fromhex(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
  '0000000d49444154789c6360000002000100ffff03000006000557bfab5f0000000049454e44ae426082'
))
PY

cat > dashboard.json <<'JSON'
{
  "root": "card",
  "elements": {
    "card": { "type": "Card", "props": { "title": "Coverage Dashboard" }, "children": ["copy"] },
    "copy": { "type": "Text", "props": { "text": "json-render is working" }, "children": [] }
  }
}
JSON

cat > dashboard-wide.json <<'JSON'
{
  "root": "grid",
  "elements": {
    "grid": { "type": "Grid", "props": { "columns": 2, "gap": "md" }, "children": ["card1", "card2"] },
    "card1": { "type": "Card", "props": { "title": "Adoption" }, "children": ["t1"] },
    "t1": { "type": "Text", "props": { "text": "78%" }, "children": [] },
    "card2": { "type": "Card", "props": { "title": "Quality" }, "children": ["t2"] },
    "t2": { "type": "Text", "props": { "text": "99.2%" }, "children": [] }
  }
}
JSON

"${CLI[@]}" layout | json_check
"${CLI[@]}" node list | json_check

"${CLI[@]}" node add --type markdown --title "Markdown" --content "# Hello" --x 40 --y 40 | json_check
"${CLI[@]}" node add --type status --title "Status" --content "passing" | json_check
"${CLI[@]}" node add --type context --title "Context" --content "important" | json_check
"${CLI[@]}" node add --type trace --title "Trace" --content "step 1" | json_check
"${CLI[@]}" node add --type ledger --title "Ledger" --content "entry" | json_check
"${CLI[@]}" node add --type file --content ./README.md | json_check
"${CLI[@]}" node add --type image --content ./pixel.png | json_check
"${CLI[@]}" node add --type webpage --url https://example.com | json_check
"${CLI[@]}" node add --type webpage --content https://example.org | json_check

SCHEMA_GRAPH_TYPES="$("${CLI[@]}" node schema --summary | python3 -c 'import sys,json; d=json.load(sys.stdin); print(" ".join(d["graph"]["graphTypes"]))')"
for graph_type in line bar pie area scatter radar stacked-bar composed; do
  if [[ " ${SCHEMA_GRAPH_TYPES} " != *" ${graph_type} "* ]]; then
    echo "Missing graph type in schema: ${graph_type}" >&2
    exit 1
  fi
done

GRAPH_ID="$("${CLI[@]}" node add --type graph --graph-type bar --title "Graph Alias" --data '[{"x":"a","y":1},{"x":"b","y":2}]' --x-key x --y-key y --x 40 --y 40 --width 320 --height 240 | node_id)"
"${CLI[@]}" node get "${GRAPH_ID}" | assert_json 'd["type"] == "graph"'
CAMEL_GRAPH_ID="$("${CLI[@]}" node add --type graph --graphType bar --title "Graph Camel Flags" --data '[{"x":"a","y":1}]' --xKey x --yKey y | node_id)"
"${CLI[@]}" node get "${CAMEL_GRAPH_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "bar" and d["data"]["graphConfig"]["xKey"] == "x" and d["data"]["graphConfig"]["yKey"] == "y" and d["data"]["spec"]["elements"]["chart"]["type"] == "BarChart"'

LINE_ID="$("${CLI[@]}" node add --type graph --graph-type line --title "Graph-Line" --data-json '[{"day":"Mon","value":3},{"day":"Tue","value":5},{"day":"Wed","value":4}]' --x-key day --y-key value --color '#60b5ff' | node_id)"
BAR_ID="$("${CLI[@]}" node add --type graph --graph-type bar --title "Graph-Bar" --data-json '[{"team":"Docs","tickets":11},{"team":"Build","tickets":7},{"team":"QA","tickets":13}]' --x-key team --y-key tickets --aggregate sum --color '#65d69b' | node_id)"
PIE_ID="$("${CLI[@]}" node add --type graph --graph-type pie --title "Graph-Pie" --data-json '[{"name":"Product","value":38},{"name":"Platform","value":27},{"name":"Data","value":21}]' --name-key name --value-key value | node_id)"
AREA_ID="$("${CLI[@]}" node add --type graph --graph-type area --title "Graph-Area" --data-json '[{"week":"W1","risk":12},{"week":"W2","risk":8},{"week":"W3","risk":5}]' --x-key week --y-key risk --color '#d7a83f' | node_id)"
SCATTER_ID="$("${CLI[@]}" node add --type graph --graph-type scatter --title "Graph-Scatter" --data-json '[{"x":1,"y":2,"z":4},{"x":2,"y":5,"z":8},{"x":4,"y":7,"z":12}]' --x-key x --y-key y --z-key z --color '#ff7a90' | node_id)"
RADAR_ID="$("${CLI[@]}" node add --type graph --graph-type radar --title "Graph-Radar" --data-json '[{"axis":"Speed","north":5,"south":3},{"axis":"Quality","north":4,"south":6},{"axis":"Safety","north":6,"south":5}]' --axis-key axis --metrics north,south | node_id)"
STACKED_ID="$("${CLI[@]}" node add --type graph --graph-type stacked-bar --title "Graph-Stacked" --data-json '[{"month":"Jan","north":5,"south":3},{"month":"Feb","north":4,"south":6},{"month":"Mar","north":7,"south":4}]' --x-key month --series north,south --aggregate sum | node_id)"
COMPOSED_ID="$("${CLI[@]}" node add --type graph --graph-type composed --title "Graph-Composed" --data-json '[{"month":"Jan","visits":120,"conversion":0.2},{"month":"Feb","visits":160,"conversion":0.3},{"month":"Mar","visits":180,"conversion":0.34}]' --x-key month --bar-key visits --line-key conversion --bar-color '#60b5ff' --line-color '#d7a83f' | node_id)"
STACK_ALIAS_ID="$("${CLI[@]}" node add --type graph --graph-type stack --title "Graph-Stack-Alias" --data-json '[{"month":"Apr","north":3,"south":2},{"month":"May","north":6,"south":4}]' --x-key month --series north,south | node_id)"
COMBO_ALIAS_ID="$("${CLI[@]}" node add --type graph --graph-type combo --title "Graph-Combo-Alias" --data-json '[{"month":"Apr","visits":140,"conversion":0.25},{"month":"May","visits":175,"conversion":0.31}]' --x-key month --bar-key visits --line-key conversion | node_id)"

"${CLI[@]}" node get "${LINE_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "line"'
"${CLI[@]}" node get "${BAR_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "bar" and d["data"]["graphConfig"]["aggregate"] == "sum"'
"${CLI[@]}" node get "${PIE_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "pie" and d["data"]["graphConfig"]["nameKey"] == "name"'
"${CLI[@]}" node get "${AREA_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "area"'
"${CLI[@]}" node get "${SCATTER_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "scatter" and d["data"]["graphConfig"]["zKey"] == "z"'
"${CLI[@]}" node get "${RADAR_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "radar" and d["data"]["graphConfig"]["metrics"] == ["north", "south"]'
"${CLI[@]}" node get "${STACKED_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "stacked-bar" and d["data"]["graphConfig"]["series"] == ["north", "south"]'
"${CLI[@]}" node get "${COMPOSED_ID}" | assert_json 'd["data"]["graphConfig"]["graphType"] == "composed" and d["data"]["graphConfig"]["barKey"] == "visits" and d["data"]["graphConfig"]["lineKey"] == "conversion"'
"${CLI[@]}" node get "${STACK_ALIAS_ID}" | assert_json 'd["data"]["spec"]["elements"]["chart"]["type"] == "StackedBarChart"'
"${CLI[@]}" node get "${COMBO_ALIAS_ID}" | assert_json 'd["data"]["spec"]["elements"]["chart"]["type"] == "ComposedChart"'

"${CLI[@]}" node add --type json-render --title "JSON Render" --spec-file ./dashboard.json --x 40 --y 320 --width 520 --height 360 | json_check
"${CLI[@]}" node add --type json-render --title "Dashboard Render" --spec-file ./dashboard-wide.json --x 620 --y 320 --width 960 --height 520 | json_check

MCP_APP_OUT="$(${CLI[@]} node add --type mcp-app --title T --content C 2>&1 >/dev/null || true)"
printf '%s' "${MCP_APP_OUT}" | assert_json '"error" in d and "cannot be created" in d["error"]'

DIAGRAM_ID="$("${CLI[@]}" external-app add --kind excalidraw --title "Diagram" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["ok"] is True and d.get("id") == d.get("nodeId") and isinstance(d.get("nodeId"), str) and d["nodeId"] and not d["nodeId"].startswith("ext-app-ext-app-"); print(d["nodeId"])')"
"${CLI[@]}" node get "${DIAGRAM_ID}" | assert_json 'd["type"] == "mcp-app" and d["kind"] == "external-app" and d["data"]["title"] == "Diagram"'

"${CLI[@]}" layout | json_check
"${CLI[@]}" node list | json_check

FOCUS_ID="$(${CLI[@]} node add --type markdown --title Focus --content x --x 0 --y 0 | node_id)"
"${CLI[@]}" focus "${FOCUS_ID}" --no-pan | assert_json 'd["focused"] == "'"${FOCUS_ID}"'" and d["panned"] is False'

"${CLI[@]}" arrange --layout grid | assert_json 'd["ok"] is True'
"${CLI[@]}" validate | assert_json 'd["ok"] is True'

"${CLI[@]}" search "Dashboard Render" | assert_json 'len(d["results"]) >= 1'
"${CLI[@]}" status | assert_json 'd["types"].get("graph", 0) >= 11 and d["types"].get("json-render", 0) >= 2'

echo "PMX Canvas CLI E2E coverage passed"
