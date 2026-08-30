#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseDiff, score, scoreable, sh } from './lib.mjs';

const USAGE = `pr-complexity — score code changes by information content, K(diff | codebase)

Usage:
  pr-complexity              score uncommitted changes vs HEAD (incl. untracked files)
  pr-complexity --base main  score HEAD vs merge-base of <ref> (PR mode)
  pr-complexity --budget 40  exit 1 if the score exceeds <pts> (gate an agent loop)
  pr-complexity --json       machine-readable output with per-file attribution
`;

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    budget: { type: 'string' },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}

let diff;
try {
  diff = values.base
    ? sh(`git diff --unified=0 --no-color ${values.base}...HEAD`)
    : sh('git diff --unified=0 --no-color HEAD');
} catch {
  console.error('error: not a git repo, or bad --base ref');
  process.exit(2);
}

const files = parseDiff(diff);
if (!values.base) {
  for (const p of sh('git ls-files --others --exclude-standard').split('\n')) {
    if (p && scoreable(p)) {
      try {
        files.push({ path: p, added: readFileSync(p, 'utf8').split('\n'), removed: [] });
      } catch {}
    }
  }
}

const result = score(files);
const budget = values.budget !== undefined ? Number(values.budget) : null;
const over = budget !== null && result.points > budget;
const scope = values.base ? `HEAD vs ${values.base}` : 'working tree vs HEAD';
const hint =
  'lower the score by reusing existing utilities, matching local patterns, and deleting dead code';

if (values.json) {
  console.log(JSON.stringify({ scope, ...result, budget, over, hint }));
} else {
  const sign = result.net > 0 ? '+' : '';
  console.log(
    `${result.points} pts (${result.band}) — net ${sign}${result.net} bytes, ${scope}`
  );
  if (result.scatter > 0)
    console.log(`  scatter: +${result.scatter} pts (${result.filesChanged} files changed)`);
  for (const f of result.files.filter((f) => f.netBytes > 0).slice(0, 5))
    console.log(`  +${f.netBytes}B  ${f.path}`);
  if (budget !== null)
    console.log(over ? `budget ${budget}: OVER by ${result.points - budget} pts` : `budget ${budget}: ok`);
  if (result.points > 0) console.log(`hint: ${hint}`);
}

process.exit(over ? 1 : 0);
