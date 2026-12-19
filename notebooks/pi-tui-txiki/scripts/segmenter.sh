#!/bin/sh
# Compare our segmenter with Node's, and the two runtimes with each other.
# Downloads the official test file from unicode.org the first time.
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist
test=dist/GraphemeBreakTest-17.0.0.txt
[ -s "$test" ] || curl -sSf -o "$test" \
  https://www.unicode.org/Public/17.0.0/ucd/auxiliary/GraphemeBreakTest.txt
sh scripts/build.sh segmenter-cases

pids=
start() {
  out=dist/$1.jsonl
  shift
  "$@" "$test" >"$out" &
  pids="$pids $!"
}
for part in cases joins; do
  start "$part-native" node src/segmenter-cases.ts native $part
  start "$part-ours" node src/segmenter-cases.ts ours $part
done
start widths-node node src/segmenter-cases.ts ours widths
start cases-txiki dist/segmenter-cases ours cases
start widths-txiki dist/segmenter-cases ours widths
for pid in $pids; do wait "$pid"; done

failed=0
same() {
  if cmp -s "$2" "$3"; then echo "same:      $1"; else
    echo "DIFFERENT: $1"
    failed=1
  fi
}
for side in native ours; do
  grep -v '^{"command"' dist/cases-$side.jsonl >dist/graphemes-$side.jsonl
done
same "graphemes, ours and Node's" dist/graphemes-native.jsonl dist/graphemes-ours.jsonl
same "every code point beside others, ours and Node's" dist/joins-native.jsonl dist/joins-ours.jsonl
same "every case, in Node and txiki.js" dist/cases-ours.jsonl dist/cases-txiki.jsonl
same "the width of every code point, in Node and txiki.js" dist/widths-node.jsonl dist/widths-txiki.jsonl
echo "commands divided into different words than in Node:"
grep '^{"command"' dist/cases-ours.jsonl | grep -vxFf dist/cases-native.jsonl || true
exit $failed
