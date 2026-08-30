import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';

export const INCLUDE =
  /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs|py|go|rs|rb|java|kt|kts|scala|sc|c|h|cc|cpp|cxx|hpp|cs|php|swift|m|mm|sql|sh|bash|zsh|lua|pl|pm|r|jl|dart|vue|svelte|hs|ml|fs|fsx|ex|exs|erl|clj|cljs|groovy|tf|hcl|graphql|proto|json|ya?ml|toml|xml|html?|css|scss|less|md|mdx)$/;
export const INCLUDE_FILES = /(^|\/)(Dockerfile|Makefile|Justfile)$/i;
export const EXCLUDE = [
  /(^|\/)node_modules\//,
  /(^|\/)(dist|build|out|coverage|vendor|fixtures?|target|__pycache__)(\/|$)/,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb)$/,
  /\.(min\.(js|css)|map|snap|lock|sum|gen\.\w+|pb\.\w+)$/i,
];
export const CTX_LIMIT = 256 * 1024;

export const scoreable = (p) =>
  (INCLUDE.test(p) || INCLUDE_FILES.test(p)) && !EXCLUDE.some((re) => re.test(p));

export const sh = (cmd) => execSync(cmd, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const CEILING_BYTES = 16 * 1024;
const SCALE = 100 / Math.pow(Math.log2(1 + CEILING_BYTES / 100), 1.5);

export const toPoints = (b) => {
  const p = Math.round(SCALE * Math.pow(Math.log2(1 + Math.abs(b) / 100), 1.5));
  return (b < 0 ? -1 : 1) * Math.min(100, p);
};

// File-scatter penalty: every file is a fresh review context even when its
// diff is informationally cheap (renames, repeated patterns). Free up to 10
// files, +6 pts per doubling beyond, capped at +30 so bytes stay dominant.
// Net-negative PRs are exempt — don't tax simplification.
export const scatterOf = (n) =>
  n <= 10 ? 0 : Math.min(30, Math.round(6 * Math.log2(n / 10)));

export const bandOf = (points) =>
  points <= 0
    ? 'net simplifier'
    : points < 10
      ? 'trivial'
      : points < 30
        ? 'small'
        : points < 50
          ? 'moderate'
          : points < 70
            ? 'large'
            : 'split-worthy';

export function parseDiff(diff) {
  const files = [];
  let cur = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git')) {
      cur = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (line.startsWith('+++ b/') && scoreable(line.slice(6))) {
        cur = { path: line.slice(6), added: [], removed: [] };
        files.push(cur);
      }
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
  }
  return files;
}

// Heuristic comment stripping across languages. `#` and `--` require a
// following space so JS private fields (`#count`) and decrements (`x--`)
// survive; `https://` in strings is still mangled. Good enough.
const norm = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
    .replace(/(^|\s)#(\s|$)[^\n]*/g, '$1')
    .replace(/(^|\s)--(\s|$)[^\n]*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const compress = (s) =>
  brotliCompressSync(Buffer.from(s), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;

// Repo content as compression context, excluding files present in the diff
// so new code can't compress against itself.
export function buildContext(excludePaths = new Set()) {
  let ctx = '';
  for (const p of sh('git ls-files').split('\n')) {
    if (ctx.length >= CTX_LIMIT) break;
    if (!p || !scoreable(p) || excludePaths.has(p)) continue;
    try {
      ctx += readFileSync(p, 'utf8') + '\n';
    } catch {}
  }
  return ctx.slice(0, CTX_LIMIT);
}

// Totals are pooled across files: a pattern repeated in 20 files is one
// idea, not twenty — the file-scatter penalty separately captures the
// per-file review burden. Per-file bytes are for attribution only.
export function score(files) {
  const ctx = buildContext(new Set(files.map((f) => f.path)));
  const cCtx = compress(ctx);
  const marginal = (lines) => {
    const t = norm(lines.join('\n'));
    return t ? Math.max(0, compress(ctx + t) - cCtx) : 0;
  };
  const added = marginal(files.flatMap((f) => f.added));
  const removed = marginal(files.flatMap((f) => f.removed));
  for (const f of files) {
    f.addedBytes = marginal(f.added);
    f.removedBytes = marginal(f.removed);
    f.netBytes = f.addedBytes - f.removedBytes;
    delete f.added;
    delete f.removed;
  }
  files.sort((a, b) => b.netBytes - a.netBytes);
  const net = added - removed;
  const bytePoints = toPoints(net);
  const scatter = net > 0 ? scatterOf(files.length) : 0;
  const points = net > 0 ? Math.min(100, bytePoints + scatter) : bytePoints;
  return {
    added,
    removed,
    net,
    points,
    bytePoints,
    scatter,
    filesChanged: files.length,
    band: bandOf(points),
    files,
  };
}
