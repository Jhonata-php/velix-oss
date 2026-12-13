#!/usr/bin/env bash
# Roda todos os self-checks (*.spec.ts, node:assert sem framework). Sai com
# erro se algum falhar e lista quais. Uso: npm test (em apps/api).
set -u
cd "$(dirname "$0")/.."
fails=()
total=0
while IFS= read -r f; do
  total=$((total + 1))
  if out=$(npx ts-node --transpile-only "$f" 2>&1); then
    echo "✓ $f"
  else
    echo "✗ $f"
    echo "$out" | grep -v '^    at ' | head -15 | sed 's/^/    /'
    fails+=("$f")
  fi
done < <(find src -name '*.spec.ts' | sort)
echo
echo "$((total - ${#fails[@]}))/$total passaram"
[ ${#fails[@]} -eq 0 ]
