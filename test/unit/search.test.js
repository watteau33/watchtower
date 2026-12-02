'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const H = 36e5;
const rfc = (h) => new Date(Date.now() - h * H).toUTCString();
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items
  .map(([t, u, h]) => `<item><title>${t}</title><link>${u}</link><pubDate>${rfc(h)}</pubDate></item>`).join('')}</channel></rss>`;
const G = (id) => `https://news.google.com/rss/articles/${id}?oc=5`;

test('Google News searches: new stories, equivalents, duplicates and failures', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    res.setHeader('content-type', 'application/rss+xml');
    if (u.pathname === '/main') {
      return res.end(rss([
        ['Ukraine and Russia trade strikes overnight', 'https://news.test/npr/ukraine', 2],
        ['Hospitals recover after cyberattacks', 'https://news.test/npr/cyber', 3],
        ['Weather service warns of ice storm', 'https://news.test/npr/ice', 1],
      ]));
    }
    const q = (u.searchParams.get('q') || '').toLowerCase();
    seen.push(q);
    if (q.includes('boom')) { res.statusCode = 503; return res.end('nope'); }
    if (q.includes('ukraine')) {
      return res.end(rss([
        ['Ukraine and Russia trade strikes overnight - NPR', G('DUP1'), 2], // same headline as the main feed
        ['Ukraine drone strikes hit power grid - Reuters', G('NEW1'), 1],
        ['Ukraine drone strikes hit power grid - Reuters', G('NEW1') + '&utm_source=x', 1], // repeated link
        ['Kyiv braces for winter outages - AP', G('NEW2'), 4],
      ]));
    }
    if (q.includes('cyber')) {
      return res.end(rss([
        ['Hospitals recover after cyberattacks - STAT', G('DUP2'), 3],
        ['Cyber attacks hit port operators across Europe - BBC', G('NEW3'), 2],
      ]));
    }
    if (q.includes('lead')) return res.end(rss([['Lead found in city water supply again - AP', G('L1'), 5]]));
    res.end(rss([]));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  process.env.WATCHTOWER_SOURCES = JSON.stringify([{ id: 'npr', name: 'NPR', home: base, urls: [base + '/main'] }]);
  process.env.WATCHTOWER_SEARCH_URL = base + '/search';

  const { searchNews, handleSearch } = require('../../lib/search');

  // Ukraine: two stories the main feed does not have, one it already has, repeated link removed
  const u = (await searchNews(['Ukraine'])).results[0];
  assert.equal(u.ok, true);
  assert.equal(u.count, 3);
  assert.equal(u.newCount, 2);
  assert.deepEqual(u.items.filter((i) => !i.isNew).map((i) => i.title), ['Ukraine and Russia trade strikes overnight']);
  assert.equal(u.items.find((i) => i.url.includes('NEW1')).sourceName, 'Reuters');

  // cyber attacks: the query carries every spelling, and one story is new
  const c = (await searchNews(['cyber attacks'])).results[0];
  assert.equal(c.ok, true);
  assert.equal(c.newCount, 1);
  assert.equal(c.items.find((i) => i.isNew).title, 'Cyber attacks hit port operators across Europe');
  const cyberQuery = seen.find((q) => q.includes('cyber'));
  for (const part of ['"cyber attack"', '"cyber attacks"', 'cyberattack', 'cyberattacks']) assert.ok(cyberQuery.includes(part), part);

  // "cyberattacks" is the same topic, so it is served from the same cached search
  const before = seen.length;
  const same = (await searchNews(['cyberattacks'])).results[0];
  assert.equal(seen.length, before);
  assert.equal(same.newCount, 1);

  // commas make separate searches; one failing does not hurt the other
  const mixed = (await searchNews(['lead, boom'])).results;
  assert.deepEqual(mixed.map((r) => r.term), ['lead', 'boom']);
  assert.equal(mixed[0].ok, true);
  assert.equal(mixed[0].newCount, 1);
  assert.equal(mixed[1].ok, false);
  assert.match(mixed[1].error, /503/);
  assert.deepEqual(mixed[1].items, []);

  // the HTTP helper
  const bad = await handleSearch(new URLSearchParams(''));
  assert.equal(bad.status, 400);
  const good = await handleSearch(new URLSearchParams([['q', 'Ukraine']]));
  assert.equal(good.status, 200);
  assert.equal(good.body.results[0].newCount, 2);
  srv.close();
});
