'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const rss = (items) => `<rss version="2.0"><channel>${items.map(([t, u]) => `<item><title>${t}</title><link>${u}</link></item>`).join('')}</channel></rss>`;

test('a failing source is reported down while the others keep working', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/ok') { res.setHeader('content-type', 'application/rss+xml'); return res.end(rss([['Good story', 'https://e.com/1']])); }
    res.statusCode = 503; res.end('nope');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  process.env.WATCHTOWER_SOURCES = JSON.stringify([
    { id: 'npr', name: 'NPR', home: base, urls: [base + '/ok'] },
    { id: 'pbs', name: 'PBS NewsHour', home: base, urls: [base + '/bad'] },
  ]);
  const feeds = require('../../lib/feeds');
  feeds._resetCacheForTests();
  const out = await feeds.getHeadlines();
  srv.close();
  const by = Object.fromEntries(out.sources.map((s) => [s.id, s]));
  assert.equal(by.npr.status, 'ok');
  assert.equal(by.pbs.status, 'down');
  assert.match(by.pbs.error, /503/);
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].sourceName, 'NPR');
});

test('Google News titles split into headline and publisher', () => {
  const { splitPublisher } = require('../../lib/feeds');
  assert.deepEqual(splitPublisher('Talks resume in Geneva - Reuters'), { title: 'Talks resume in Geneva', publisher: 'Reuters' });
  assert.deepEqual(splitPublisher('Senate vote - what comes next - The Washington Post'), { title: 'Senate vote - what comes next', publisher: 'The Washington Post' });
  assert.deepEqual(splitPublisher('No publisher here'), { title: 'No publisher here', publisher: null });
});

test('the same link or headline from two sources is listed once', async () => {
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/rss+xml');
    if (req.url === '/a') return res.end(rss([['Shared story about the budget', 'https://news.test/x?utm_source=a'], ['Only in A story here today', 'https://news.test/a1']]));
    res.end(rss([['Shared story about the budget', 'https://www.news.test/x'], ['Same headline different link here', 'https://news.test/b1'], ['Same Headline, Different Link Here!', 'https://news.test/b2']]));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  process.env.WATCHTOWER_SOURCES = JSON.stringify([
    { id: 'npr', name: 'NPR', home: base, urls: [base + '/a'] },
    { id: 'pbs', name: 'PBS NewsHour', home: base, urls: [base + '/b'] },
  ]);
  const feeds = require('../../lib/feeds');
  feeds._resetCacheForTests();
  const out = await feeds.getHeadlines();
  srv.close();
  assert.equal(out.items.length, 3);
  assert.equal(out.duplicatesRemoved, 2);
  assert.equal(out.items.filter((i) => i.title.startsWith('Shared')).length, 1);
  assert.equal(out.items.find((i) => i.title.startsWith('Shared')).source, 'npr');
});
