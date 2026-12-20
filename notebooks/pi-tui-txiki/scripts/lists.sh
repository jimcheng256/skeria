#!/bin/sh
# Check the three lists against a simple layout, or time them in txiki.js.
# The checks run side by side. The timings must not, or they disturb each other.
set -eu
cd "$(dirname "$0")/.."
case "${1:-}" in
check)
  sh scripts/build.sh list-check
  out=$(mktemp)
  trap 'rm -f "$out"' EXIT
  for first in 1 151 301; do
    node src/list-check.ts virtual $first 150 >>"$out" &
  done
  node src/list-check.ts growing 1 100 >>"$out" &
  node src/list-check.ts container 1 60 >>"$out" &
  dist/list-check virtual 1001 20 >>"$out" &
  dist/list-check growing 1001 10 >>"$out" &
  wait
  cat "$out"
  # Every one must have finished, and be right.
  [ "$(grep -c '^right:' "$out")" -eq 7 ]
  ;;
speed)
  sh scripts/build.sh list-speed
  for size in 1000 10000 50000; do
    for kind in container growing virtual; do dist/list-speed $kind $size; done
  done
  ;;
*)
  echo "usage: sh scripts/lists.sh check|speed" >&2
  exit 64
  ;;
esac
