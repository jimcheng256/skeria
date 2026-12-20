# Pi TUI on txiki.js

A spike, not part of Skeria. It asks whether the scroll area and composer of [Pi TUI](https://github.com/earendil-works/pi) can run in txiki.js, and what can stand in for `Intl.Segmenter`, which txiki.js does not have.

It has its own packages and never goes into `ske`. `ske play` stays as it is. See the [workplan](.ai/workplan.md).

```sh
npm ci --ignore-scripts      # in this folder
sh scripts/compare.sh        # the same session in Node and txiki.js
sh scripts/segmenter.sh      # our text segmenter and Node's, about a minute
sh scripts/lists.sh check    # three lists against a simple layout
sh scripts/lists.sh speed    # how long they take, about a minute

sh scripts/build.sh try-it
dist/try-it                  # try it by hand, with made-up output
dist/try-it 10000 100        # 10,000 entries first, then 100 lines a second
python3 scripts/drive-try-it.py use|leave|speed    # or automatically

sh scripts/build.sh play-it
dist/play-it NAME            # a running ske session. ctrl+t takes control
python3 scripts/drive-play-it.py    # or automatically. Needs `npm run build` in the repository
```
