import { execSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';

const MARKER = '<!-- pr-complexity -->';
const INCLUDE = /\.(ts|tsx|js|jsx|mts|cts|json|ya?ml|md|css|scss|html)$/;
const EXCLUDE = [
  /(^|\/)node_modules\//,
  /(^|\/)(dist|build|out|coverage|vendor|fixtures?)(\/|$)/,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb)$/,
  /\.(min\.(js|css)|map|snap|lock|gen\.\w+|pb\.\w+)$/i,
];
const CTX_LIMIT = 256 * 1024;

const sh = (cmd) => execSync(cmd, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const scoreable = (p) => INCLUDE.test(p) && !EXCLUDE.some((re) => re.test(p));

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const pr = event.pull_request;
if (!pr) {
  console.log('Not a pull_request event; skipping.');
  process.exit(0);
}

let diff;
try {
  diff = sh(`git diff --unified=0 --no-color ${pr.base.sha}...${pr.head.sha}`);
} catch {
  diff = sh(`git diff --unified=0 --no-color ${pr.base.sha} ${pr.head.sha}`);
}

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

let ctx = '';
for (const p of sh('git ls-files').split('\n')) {
  if (ctx.length >= CTX_LIMIT) break;
  if (!p || !scoreable(p)) continue;
  try {
    ctx += readFileSync(p, 'utf8') + '\n';
  } catch {}
}
ctx = ctx.slice(0, CTX_LIMIT);

const norm = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const compress = (s) =>
  brotliCompressSync(Buffer.from(s), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;

const cCtx = compress(ctx);
const marginal = (s) => {
  const t = norm(s);
  return t ? Math.max(0, compress(ctx + t) - cCtx) : 0;
};

const added = marginal(files.map((f) => f.added.join('\n')).join('\n'));
const removed = marginal(files.map((f) => f.removed.join('\n')).join('\n'));
const net = added - removed;
const sign = net > 0 ? '+' : '';

const toPoints = (b) => {
  const p = Math.round(10 * Math.log2(1 + Math.abs(b) / 100));
  return b < 0 ? -p : p;
};
const points = toPoints(net);

const band =
  points <= 0
    ? 'net simplifier'
    : points < 20
      ? 'trivial'
      : points < 40
        ? 'small'
        : points < 60
          ? 'moderate'
          : points < 80
            ? 'large'
            : 'split-worthy';

const verdict =
  points <= 0
    ? 'Net simplifier — reward these.'
    : points < 20
      ? 'Trivial change.'
      : points < 40
        ? 'Small amount of new logic.'
        : points < 60
          ? 'Moderate new complexity.'
          : points < 80
            ? 'Large new complexity — make sure it earns its keep.'
            : 'Very heavy new complexity — strongly consider splitting.';

const body = `${MARKER}
### PR complexity: **${points} pts** (${band})

| | |
|---|---:|
| Added information | ~${added} bytes |
| Removed information | ~${removed} bytes |
| **Net complexity** | **${sign}${net} bytes** |

${verdict}

<sub>Approximates K(diff | codebase): the marginal brotli-compressed size of the change given the repo it modifies, on a log scale — 10 pts ≈ 100 bytes of novel logic, every +10 pts doubles it. <20 trivial · <40 small · <60 moderate · <80 large · ≥80 split-worthy. Lockfiles, generated code and build output are excluded.</sub>`;

console.log(JSON.stringify({ pr: pr.number, added, removed, net, points, band }));

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, `points=${points}\nnet_bytes=${net}\n`);

const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
const api = `https://api.github.com/repos/${owner}/${repo}`;
const headers = {
  Authorization: `Bearer ${process.env.GH_TOKEN}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'pr-complexity-action',
};

const comments = await (
  await fetch(`${api}/issues/${pr.number}/comments?per_page=100`, { headers })
).json();
const existing = Array.isArray(comments)
  ? comments.find((c) => c.body?.includes(MARKER))
  : null;
const res = await fetch(
  existing ? `${api}/issues/comments/${existing.id}` : `${api}/issues/${pr.number}/comments`,
  { method: existing ? 'PATCH' : 'POST', headers, body: JSON.stringify({ body }) }
);
if (!res.ok) {
  console.error(`GitHub API error: ${res.status} ${await res.text()}`);
  process.exit(1);
}
console.log(`net complexity: ${sign}${net} bytes across ${files.length} scoreable files`);
