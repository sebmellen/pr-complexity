# pr-complexity

A GitHub Action that scores pull requests by **information content** instead of lines of code.

It compresses the diff against the rest of your codebase (brotli). Code that repeats existing patterns — boilerplate, renames, house style — compresses to almost nothing. Genuinely new logic doesn't. Deletions earn symmetric credit. The raw byte count is then mapped onto a log-scale points score approximating the Kolmogorov complexity of the change given the codebase: `K(diff | repo)`.

Lockfiles, generated code, and build output are ignored.

## Usage

```yaml
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  complexity:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: sebMellen/pr-complexity@v1
```

The action posts one comment per PR and updates it on every push.

## Reading the score

Points are a **Fahrenheit-style 0–100 scale**: 0 means the PR adds no new information, and 100 is the limit — roughly 16 KB of novel compressed logic, the largest change that should ever land in one PR. Scores are clamped to ±100.

**Points = `min(100, 5 · log2(1 + bytes/100)^1.5)`**, signed — deletions push negative. The 1.5 exponent compresses the everyday range (most PRs land under 50) and stretches the top end, so genuinely huge changes still shoot toward the ceiling.

| Points | Band | Meaning |
|---|---|---|
| `≤ 0` | net simplifier | Removes more information than it adds. Reward these. |
| `< 10` | trivial | Typos, config tweaks, one-line fixes. |
| `< 30` | small | A focused fix or small feature slice. |
| `< 50` | moderate | Real new logic; review carefully. |
| `< 70` | large | Heavy new complexity — should earn its keep. |
| `70–99` | split-worthy | Strongly consider splitting. |
| `100` | the limit | Too big to review. Split it. |

Calibration data from a large production TypeScript API: focused bug fixes score 2–17, meaty fixes ~30, feature slices 41–51, major upgrades (Prisma v7, CI reworks) 60–72, and a whole new platform API prototype (~3.3K lines) scores 79. Because the scale is anchored to information content rather than repo size, a point means roughly the same thing across codebases.

## Outputs

The action sets `points` and `net_bytes` as step outputs, so you can gate on them (e.g. require extra review above a threshold).

## How it works

1. Diff the PR against its merge base (`git diff base...head`).
2. Drop lockfiles, `*.gen.*`, `*.pb.*`, minified files, `dist/`, `node_modules/`, etc.
3. Strip comments and whitespace from the added/removed lines.
4. Concatenate the repo's source files (capped at 256 KB) as a compression context.
5. Score = `compress(context + added) − compress(context)` minus the same for removed lines.

Because compression is a novelty detector, unusual identifiers, magic numbers, and new abstractions cost full entropy, while the 50th `return` statement costs ~zero.

Zero dependencies — just Node's built-in `zlib`, `git`, and the GitHub REST API.
