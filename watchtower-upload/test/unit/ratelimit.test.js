'use strict';
// Google News rate limits: Retry-After, backoff, and earlier results kept. Fake local server only.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const rss = (title, id) => `<?xml version="1.0"?><rss version="2.0"><channel><item><title>${title}</title><link>https://news.google.com/rss/articles/${id}</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;

let reply; // (req, res) => void
let hits = 0;
const srv = http.createServer((req, res) => { hits++; reply(req, res); });
const limited = (retryAfter) => (req, res) => { res.statusCode = 429; if (retryAfter != null) res.setHeader('retry-after', retryAfter); res.end('slow down'); };
const good = (req, res) => { res.setHeader('content-type', 'application/rss+xml'); res.end(rss('Ukraine story - AP', 'U1')); };

test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  process.env.WATCHTOWER_SOURCES = JSON.stringify([{ id: 'npr', name: 'NPR', home: base, urls: [base + '/main'] }]);
  process.env.WATCHTOWER_SEARCH_URL = base + '/search';
});
test.after(() => srv.close());

const { parseRetryAfter } = require('../../lib/feeds');
const search = require('../../lib/search');
const WT = require('../../public/core.js');
const one = async (force = true) => (await search.searchNews(['Ukraine'], { force })).results[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('Retry-After: seconds, HTTP dates, missing and junk', () => {
  const now = Date.parse('2026-11-25T12:00:00Z');
  assert.equal(parseRetryAfter('120', now), 120000);
  assert.equal(parseRetryAfter('Wed, 25 Nov 2026 12:05:00 GMT', now), 300000);
  assert.equal(parseRetryAfter('Wed, 25 Nov 2026 11:00:00 GMT', now), 0);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(parseRetryAfter('soon', now), null);
});

test('a 429 honors Retry-After, sends nothing to Google until then, then recovers', async () => {
  search._resetCacheForTests();
  reply = limited('1');
  const r = await one();
  assert.equal(r.ok, false);
  assert.equal(r.rateLimited, true);
  assert.equal(r.error, 'HTTP 429 (Retry-After: 1)');
  const wait = r.retryAt - Date.now();
  assert.ok(wait > 800 && wait <= 1000, 'waits the 1 s Google asked for');

  // during the wait no request goes out, for any term, even a forced refresh
  const before = hits;
  const other = (await search.searchNews(['lead'], { force: true })).results[0];
  assert.equal(hits, before);
  assert.equal(other.rateLimited, true);
  assert.equal(other.error, 'not sent: waiting out a Google News rate limit (HTTP 429 (Retry-After: 1))');

  // after the wait, the next search goes out and succeeds
  await sleep(1100);
  reply = good;
  const after = await one();
  assert.equal(after.ok, true);
  assert.equal(search.rateLimitedUntil(), null);
});

test('a rate-limited term keeps the results it had', async () => {
  search._resetCacheForTests();
  process.env.WATCHTOWER_TTL_MS = '0'; // every non-forced call refetches
  reply = good;
  assert.equal((await one(false)).items.length, 1);
  reply = limited('1');
  const r = await one(false);
  assert.equal(r.ok, false);
  assert.equal(r.rateLimited, true);
  assert.equal(r.items.length, 1, 'earlier Ukraine story is still there');
  assert.equal(r.items[0].title, 'Ukraine story');
  delete process.env.WATCHTOWER_TTL_MS;
  await sleep(1100);
});

test('without Retry-After the first wait is a minute', async () => {
  search._resetCacheForTests();
  reply = limited(null);
  const t0 = Date.now();
  const r = await one();
  assert.equal(r.error, 'HTTP 429');
  assert.ok(Math.abs(r.retryAt - t0 - 60000) < 1000, 'first wait is 60 s');
});

test('the page keeps earlier stories for a term that failed empty', () => {
  const earlier = [{ title: 'Old Ukraine story', isNew: true }];
  const out = WT.keepPrevious(
    [{ term: 'Ukraine', ok: false, rateLimited: true, items: [] }, { term: 'cyber attacks', ok: true, items: [{ title: 'x', isNew: false }] }],
    (t) => (WT.topicKey(t) === WT.topicKey('ukraine') ? earlier : []),
  );
  assert.deepEqual(out[0].items, earlier);
  assert.equal(out[0].newCount, 1);
  assert.equal(out[0].keptFromEarlier, true);
  assert.equal(out[1].items[0].title, 'x');
  const now = Date.parse('2026-11-25T12:00:00Z');
  assert.match(WT.retryLabel(now + 125000, now), /\(in 3 min\)$/);
  assert.match(WT.retryLabel(now + 30000, now), /\(in 30 s\)$/);
  assert.equal(WT.retryLabel(now - 1, now), null);
});
