#!/usr/bin/env bash
# Repete um comando até 4 vezes: o registro de imagens do GitHub às vezes recusa um envio válido.
# Uso: retry.sh comando [argumentos]
set -uo pipefail
for wait in 5 15 30 0; do
  "$@" && exit 0
  status=$?
  [ "$wait" -gt 0 ] && echo "::warning::'$1 $2' failed, trying again in ${wait}s" && sleep "$wait"
done
exit "$status"
