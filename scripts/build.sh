#!/bin/sh
# Bundle and compile the kernel and the runtime probe.
set -eu
mkdir -p dist

version=$(node -p 'require("./package.json").version')
commit=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
# The commit alone would be misleading if the source has changed since.
if [ -n "$(git status --porcelain -- src scripts package.json 2>/dev/null)" ]; then
  commit="$commit-dirty"
fi

build() {
  source=$1
  name=$2
  shift 2
  tjs bundle --log-level=warning "$@" "$source" "dist/$name.js"
  tjs compile "dist/$name.js" "dist/$name"
}
# shellcheck disable=SC2046
build src/main.ts ske $(sh scripts/pi-tui-aliases.sh) "--define:BUILD_VERSION=\"$version ($commit)\"" &
kernel=$!
build probe/main.ts skeria-probe
wait "$kernel"
