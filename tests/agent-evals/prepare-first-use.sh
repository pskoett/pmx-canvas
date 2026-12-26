#!/usr/bin/env bash
# Prepare two read-only comparison inputs. Never run a model or copy personal settings.
set -euo pipefail
base=${1:-414a281861bec12f9634e33869f759bfaf429595}
git rev-parse --verify "$base^{commit}" >/dev/null
mkdir -p test-results/agent-evals
out=$(mktemp -d "$PWD/test-results/agent-evals/first-use.XXXXXXXX")
mkdir "$out/baseline" "$out/candidate"
git archive "$base" skills hosted/skills | tar -x -C "$out/baseline"
mkdir "$out/candidate/hosted"
cp -R skills "$out/candidate/"
cp -R hosted/skills "$out/candidate/hosted/"
for arm in baseline candidate; do
  input="$out/$arm"
  mv "$input/hosted/skills/working-on-canvas" "$input/skills/"
  rmdir "$input/hosted/skills" "$input/hosted"
  # Do not expose model answers, fixtures or executable helpers as task context.
  find "$input/skills" -mindepth 2 -maxdepth 2 -type d ! -name references -exec rm -rf -- {} +
  cp tests/agent-evals/first-use.txt "$input/task.txt"
done
printf '%s\n' "$out"
