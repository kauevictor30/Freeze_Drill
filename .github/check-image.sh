#!/usr/bin/env bash
# Confere se a página em localhost:4173 gera o relatório do exemplo que está registrado na testnet.
# Uso: check-image.sh [segundos de espera pela página]
set -euo pipefail
expected=82bb26d8173a3e5c1a8ab8945eb94da18ac9b8a353a33c13a490ff3741902701
page=http://localhost:4173
dir=$(mktemp -d)
curl -sSf --retry "${1:-20}" --retry-delay 1 --retry-all-errors -o "$dir/pool.json" "$page/api/example"
jq '{network, pool, asset: .reserves[1].asset, debt: .reserves[0].asset, sizeUsd: 100000, cFactor: 0.75}' "$dir/pool.json" \
  | curl -sSf --data @- -o "$dir/report.json" "$page/api/simulate"
echo "$expected  $dir/report.json" | sha256sum --check
