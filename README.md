# make-fun-png-squeeze

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/mamemushi-agent/make-fun-png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/mamemushi-agent/make-fun-png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG re-encoder for 1280x720 RGBA screenshots, written from scratch on Node's standard library. For each screenshot it picks the smallest colour model that stays lossless (palette, grey, grey+alpha, RGB or RGBA), builds candidate filtered scanline streams (three per-row adaptive heuristics — minimum absolute signed sum, lowest histogram entropy, fewest distinct byte pairs — plus the five fixed filters), screens them with a real deflate pass, and writes the smallest level-9 result. On the kit's practice set it writes every screenshot at or below make.fun's own scale compressor size (~700 of 1,000 points per screenshot on average), in about 18 seconds for the whole set of eight.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The program reads `MAKEFUN_INPUT_DIR/<id>/image.png` (default `/input`) and writes `MAKEFUN_OUTPUT_DIR/<id>/image.png` (default `/output`), deterministically: same input, same bytes.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
