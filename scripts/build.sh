#!/bin/sh
# Bundle and compile the kernel and the runtime probe.
set -eu
mkdir -p dist
build() {
  tjs bundle --log-level=warning "$1" "dist/$2.js"
  tjs compile "dist/$2.js" "dist/$2"
}
build src/main.ts skeria &
kernel=$!
build probe/main.ts skeria-probe
wait "$kernel"
