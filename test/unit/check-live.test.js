'use strict';
// npm run check:live verdicts, run against fake local feeds. Nothing here talks to Google.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const H = 36e5;
const rfc = (h) => new Date(Date.now() - h * H).toUTCString();
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items
  .map(([t, u, h]) => `<item><title>${t}</title><link>${u}</link><pubDate>${rfc(h)}</pubDate></item>`).join('')}</channel></rss>`;
const G = (id) => `https://news.google.com/rss/articles/${id}?oc=5`;

// What each fake endpoint does in the current scenario
let mode;
let searchRequests = 0;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'application/rss+xml');
  const src = u.pathname.slice(1);
  if (['drudge', 'npr', 'pbs', 'google'].includes(src)) {
    if (mode.down === src) { res.statusCode = 503; return res.end('down'); }
    return res.end(rss([
      [`${src} reports Ukraine and Russia trade strikes overnight`, `https://news.test/${src}/ukraine`, 2],
      [`${src} story about hospitals recovering after cyberattacks`, `https://news.test/${src}/cyber`, 3],
    ]));
  }
  searchRequests++;
  const q = (u.searchParams.get('q') || '').toLowerCase();
  const term = q.includes('ukraine') ? 'ukraine' : 'cyber';
  const how = mode[term];
  if (how === '429') { res.statusCode = 429; res.setHeader('retry-after', '120'); return res.end('Too Many Requests'); }
  if (how === 'dupes') return res.end(rss([[`npr reports Ukraine and Russia trade strikes overnight - NPR`, G('D1'), 2], [`npr story about hospitals recovering after cyberattacks - NPR`, G('D2'), 3]]));
  return res.end(rss([[`Fresh ${term} story nobody else has - Reuters`, G(term + 'NEW'), 1]]));
});

test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  process.env.WATCHTOWER_SOURCES = JSON.stringify(['drudge', 'npr', 'pbs', 'google'].map((id) => ({ id, name: id.toUpperCase(), home: base, urls: [`${base}/${id}`] })));
  process.env.WATCHTOWER_SEARCH_URL = base + '/search';
});
test.after(() => srv.close());

const feeds = require('../../lib/feeds');
const search = require('../../lib/search');
const { main } = require('../../scripts/check-live');

async function run(m) {
  mode = m;
  feeds._resetCacheForTests();
  search._resetCacheForTests();
  const out = [];
  const v = await main((line) => out.push(line));
  return { v, text: out.join('\n') };
}

test('PASS: every source and both searches work and a search finds something new', async () => {
  const { v, text } = await run({});
  assert.equal(v.level, 'PASS');
  assert.equal(v.exitCode, 0);
  assert.deepEqual(v.problems, []);
  assert.match(text, /Search "Ukraine"  ->  ok\n[\s\S]*1 stories, 1 not in the main feed/);
  assert.match(text, /Search "cyber attacks"  ->  ok/);
  assert.match(text, /^PASS: all sources and both searches worked/m);
});

test('PARTIAL PASS: Ukraine is rate-limited, cyber attacks finds a new story; the exact error is shown', async () => {
  const { v, text } = await run({ ukraine: '429' });
  assert.equal(v.level, 'PARTIAL PASS');
  assert.equal(v.exitCode, 2);
  assert.match(text, /Search "Ukraine"  ->  FAILED\n  ERROR: HTTP 429 \(Retry-After: 120\)/);
  assert.match(text, /Next search allowed at .* \(in 1[12]\d s\)/);
  assert.match(text, /^  - search "Ukraine" failed: HTTP 429 \(Retry-After: 120\)$/m);
  // The cooldown holds: a second search in the same process sends nothing to Google
  const before = searchRequests;
  const again = await search.searchNews(['Ukraine', 'cyber attacks'], { force: true });
  assert.equal(searchRequests, before);
  assert.equal(again.results[0].rateLimited, true);
  assert.ok(again.rateLimitedUntil > Date.now() + 100 * 1000);
});

test('PARTIAL PASS: a source is down even though both searches work', async () => {
  const { v, text } = await run({ down: 'pbs' });
  assert.equal(v.level, 'PARTIAL PASS');
  assert.match(text, /down  PBS .*ERROR: HTTP 503/);
  assert.deepEqual(v.problems, ['PBS is down: HTTP 503']);
});

test('FAIL: both searches work but find nothing new', async () => {
  const { v, text } = await run({ ukraine: 'dupes', cyber: 'dupes' });
  assert.equal(v.level, 'FAIL');
  assert.equal(v.exitCode, 1);
  assert.deepEqual(v.problems, []);
  assert.match(text, /^FAIL: no search returned a story/m);
});

test('FAIL: both searches are rate-limited, errors listed', async () => {
  const { v, text } = await run({ ukraine: '429', cyber: '429' });
  assert.equal(v.level, 'FAIL');
  assert.equal(v.problems.length, 2);
  assert.match(text, /FAIL: .* Failures:\n  - search "Ukraine" failed: HTTP 429/);
});
