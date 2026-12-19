#!/bin/sh
# Bundle each test file and run them all inside txiki.js.
set -eu
rm -rf dist/test
mkdir -p dist/test
pids=
for file in test/txiki/test-*.ts; do
  tjs bundle --log-level=warning "$file" "dist/test/$(basename "$file" .ts).js" &
  pids="$pids $!"
done
for pid in $pids; do wait "$pid"; done
exec tjs test dist/test
