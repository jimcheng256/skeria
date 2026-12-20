#!/bin/sh
# Bundle each test file and run them all inside txiki.js.
set -eu
rm -rf dist/test
mkdir -p dist/test
pids=
aliases=$(sh scripts/pi-tui-aliases.sh)
for file in test/txiki/test-*.ts; do
  # shellcheck disable=SC2086
  tjs bundle --log-level=warning $aliases "$file" "dist/test/$(basename "$file" .ts).js" &
  pids="$pids $!"
done
for pid in $pids; do wait "$pid"; done
exec tjs test dist/test
