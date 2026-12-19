#!/bin/sh
# Run the scripted session in both runtimes and compare every byte written.
set -eu
cd "$(dirname "$0")/.."
sh scripts/build.sh scripted-session
# The same environment for both, because Pi TUI looks at the terminal's name.
env -i PATH="$PATH" HOME="$HOME" TERM=xterm-256color \
  node src/scripted-session.ts >dist/node.jsonl &
node=$!
env -i HOME="$HOME" TERM=xterm-256color dist/scripted-session >dist/txiki.jsonl
wait "$node"
cmp dist/node.jsonl dist/txiki.jsonl
echo "the same, in $(grep -c "\"step\"" dist/node.jsonl) steps"
