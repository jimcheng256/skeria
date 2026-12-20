#!/bin/sh
# Print the options for "tjs bundle" that replace the Node modules of Pi TUI.
printf %s --alias:events=./src/tui/node-stand-ins.ts
for module in child_process os path url perf_hooks; do
  printf ' --alias:node:%s=./src/tui/node-stand-ins.ts' "$module"
done
