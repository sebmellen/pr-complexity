import { appendFileSync, readFileSync } from 'node:fs';
import { parseDiff, score, sh } from './lib.mjs';

const MARKER = '<!-- pr-complexity -->';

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

const { added, removed, net, points, band, scatter, filesChanged, files } = score(
  parseDiff(diff)
);
const sign = net > 0 ? '+' : '';
const scatterRow =
  scatter > 0 ? `\n| File-scatter penalty | +${scatter} pts (${filesChanged} files) |` : '';

const verdict =
  points <= 0
    ? 'Net simplifier — reward these.'
    : points < 10
      ? 'Trivial change.'
      : points < 30
        ? 'Small amount of new logic.'
        : points < 50
          ? 'Moderate new complexity.'
          : points < 70
            ? 'Large new complexity — make sure it earns its keep.'
            : points < 100
              ? 'Very heavy new complexity — strongly consider splitting.'
              : 'At the limit — this PR is too big to review. Split it.';

const body = `${MARKER}
### PR complexity: **${points} pts** (${band})

| | |
|---|---:|
| Added information | ~${added} bytes |
| Removed information | ~${removed} bytes |
| **Net complexity** | **${sign}${net} bytes** |${scatterRow}

${verdict}

<sub>Approximates K(diff | codebase): the marginal brotli-compressed size of the change given the repo it modifies, on a Fahrenheit-style 0–100 scale — 0 = no new information, 50 ≈ 2.4 KB of novel logic, 100 = the limit (~16 KB). <10 trivial · <30 small · <50 moderate · <70 large · ≥70 split-worthy. Lockfiles, generated code and build output are excluded.</sub>`;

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
