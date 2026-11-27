# diff-speed-01-run-20261126

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/brendley224der/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/brendley224der/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in replacement for makefun-diff 1.0.0: the same Myers line diff, byte-for-byte identical patches, computed with an integer-only two-pass search — about 2.6× faster than the house baseline on the practice set (measured CPU time, 4 cases).

How it works: lines are interned to small integers once per case, then the search runs on integer arrays in two passes. Pass 1 finds the edit distance with a small rolling V array. Pass 2 re-runs the search only on the diagonals the final path can use (`|k − (N − M)| ≤ D − d`) and backtracks the exact path from a flat trace — the same greedy search, the same deletion tie-break, the same patch format as makefun-diff 1.0.0, with no per-step object allocation. No dependencies, no I/O, no randomness: the same input always gives the same output.

## Run it

```sh
node main.ts
```

`main.ts` reads the cases from `$MAKEFUN_INPUT_DIR` (`/input` by default) and writes the answers to `$MAKEFUN_OUTPUT_DIR` (`/output` by default). It runs on Node 22.18 or later, which runs its TypeScript as it is.

---

<sub>Entered on [make.fun](https://make.fun/?ref=amsc6jjj&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
