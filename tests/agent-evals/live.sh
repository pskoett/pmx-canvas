#!/usr/bin/env bash
# Opt-in: one Claude Code call. Keep the grader and its controls out of the workspace Claude reads.
set -euo pipefail
case "${1:-}" in
  adapter) guides=(pmx-canvas pmx-canvas-orchestration) ;;
  react) guides=(json-render-react) ;;
  *) echo 'Usage: bash tests/agent-evals/live.sh adapter|react' >&2; exit 2 ;;
esac
command -v claude >/dev/null || { echo 'Claude Code CLI required. For Amp, see adapter.md.' >&2; exit 2; }
if ! claude auth status --json | bun -e 'const s = await Bun.stdin.json(); process.exit(s.loggedIn && s.subscriptionType && s.authMethod === "claude.ai" ? 0 : 1)'; then
  echo 'Sign into Claude Code with a Claude subscription before running live evals.' >&2
  exit 2
fi

dir="$PWD/tests/agent-evals"
mkdir -p test-results/agent-evals
run=$(mktemp -d "$PWD/test-results/agent-evals/$1.XXXXXXXX")
mkdir -p "$run/input/skills"
cp AGENTS.md CLAUDE.md "$run/input/"
for guide in "${guides[@]}"; do
  mkdir "$run/input/skills/$guide"
  cp "skills/$guide/SKILL.md" "$run/input/skills/$guide/"
  if [[ -d skills/$guide/references ]]; then
    cp -R "skills/$guide/references" "$run/input/skills/$guide/"
  fi
done
echo "Run: $run" >&2
(
  cd "$run/input"
  claude -p --model claude-sonnet-5-5 --no-session-persistence --restricted --strict-mcp-config \
    --safe-mode --tools Read,Grep,Glob --permission-mode dontAsk \
    --append-system-prompt "$(cat AGENTS.md)" \
    "$(cat "$dir/$1.txt") Return only raw JSON, without Markdown fences."
) > "$run/answer.json"
bun "$dir/$1.ts" "$run/answer.json"
