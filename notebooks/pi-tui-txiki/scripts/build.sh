#!/bin/sh
# Bundle and compile one entry for txiki.js.
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist
name=$1
aliases=--alias:events=./src/stand-ins/node.ts
for module in child_process os path url perf_hooks; do
  aliases="$aliases --alias:node:$module=./src/stand-ins/node.ts"
done
# shellcheck disable=SC2086
tjs bundle --minify --log-level=warning $aliases "src/$name.ts" "dist/$name.js"
tjs compile "dist/$name.js" "dist/$name"
