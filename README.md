# pr-complexity

A GitHub Action that scores pull requests by **information content** instead of lines of code.

It compresses the diff against the rest of your codebase (brotli). Code that repeats existing patterns — boilerplate, renames, house style — compresses to almost nothing. Genuinely new logic doesn't. Deletions earn symmetric credit. The result is a single number approximating the Kolmogorov complexity of the change given the codebase: `K(diff | repo)`.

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

| Net score | Meaning |
|---|---|
| `< 0` | Net simplifier — the PR removes more information than it adds. Reward these. |
| `≈ 0` | Refactor, rename, or boilerplate. Big diff, little new logic. |
| `> 0` | New complexity the codebase didn't already contain. |

## How it works

1. Diff the PR against its merge base (`git diff base...head`).
2. Drop lockfiles, `*.gen.*`, `*.pb.*`, minified files, `dist/`, `node_modules/`, etc.
3. Strip comments and whitespace from the added/removed lines.
4. Concatenate the repo's source files (capped at 256 KB) as a compression context.
5. Score = `compress(context + added) − compress(context)` minus the same for removed lines.

Because compression is a novelty detector, unusual identifiers, magic numbers, and new abstractions cost full entropy, while the 50th `return` statement costs ~zero.

Zero dependencies — just Node's built-in `zlib`, `git`, and the GitHub REST API.
