'use strict';
// The shared preview pipeline: identify the exact article, then read it. A fake publisher site only;
// nothing here talks to Google, MSN, Tom's Guide or any other real website.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');

const TITLE = 'Ukraine war briefing: Stop using teargas on battlefield, dozens of countries tell Russia';
const GOOGLE = 'https://news.google.com/rss/articles/CBMiTEST?oc=5';
const NOW = Date.parse('2026-11-26T19:00:00Z');
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items.map(([t, u, d]) =>
  `<item><title>${t}</title><link>${u}</link>${d ? `<pubDate>${new Date(d).toUTCString()}</pubDate>` : ''}</item>`).join('')}</channel></rss>`;
const newsSitemap = (items) => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${
  items.map(([t, u, d]) => `<url><loc>${u}</loc><news:news><news:publication><news:name>Example</news:name></news:publication><news:title>${t}</news:title><news:publication_date>${new Date(d || NOW).toISOString()}</news:publication_date></news:news></url>`).join('')}</urlset>`;
const para = (s) => `<p>${s}</p>`;
const ARTICLE = `<html><head><meta property="og:site_name" content="Example Guardian"></head><body><article>
${para('Officials from 34 countries and the EU have called on Russia to stop using riot-control gas on the ⁠battlefield , after a watchdog confirmed traces of teargas.')}
${para('Ukraine said it had documented more than 14,000 cases of munitions filled with riot-control agents used by Russia on the frontline since 2022.')}
${para('Ukrainian forces struck a major airbase in Russia, damaging five planes used to launch missiles and bombs at Ukraine, the general staff said.')}
${para('A US envoy warned against a downward spiral in the conflict, which he called a proxy war in remarks to reporters on Wednesday evening.')}
${para('European ministers are expected to discuss further sanctions at a meeting in Brussels next week, diplomats said on Thursday afternoon.')}
</article></body></html>`;
// What MSN serves to anything that isn't a full browser: a script shell with no title, metadata or text.
const MSN_SHELL = '<!DOCTYPE html><html lang="en-us"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width" /><title>MSN</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>';

let site; // path -> { type, body, status, location }, set per test
let base;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const r = site[u.pathname + u.search] || site[u.pathname];
  if (!r) { res.statusCode = 404; return res.end('missing'); }
  if (r.location) { res.statusCode = 302; res.setHeader('location', r.location); return res.end(); }
  res.statusCode = r.status || 200;
  res.setHeader('content-type', r.type || 'text/html');
  res.end(typeof r.body === 'function' ? r.body() : r.body);
});

test.before(async () => {
  process.env.WATCHTOWER_PREVIEW_ALLOW_PRIVATE = '1'; // the fake publisher runs on 127.0.0.1
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => { srv.close(); delete process.env.WATCHTOWER_PREVIEW_ALLOW_PRIVATE; delete process.env.WATCHTOWER_SOURCES; });

const R = require('../../lib/resolve');
const P = require('../../lib/preview');
const fresh = (pages) => { P._resetCacheForTests(); delete process.env.WATCHTOWER_SOURCES; site = pages; };
const article = () => `${base}/world/2026/nov/26/ukraine-war-briefing-stop-using-tear-gas`;
const home = (feeds = ['/rss']) => ({ type: 'text/html', body: () => `<html><head>${feeds.map((f) => `<link rel="alternate" type="application/rss+xml" href="${f}">`).join('')}</head><body>home</body></html>` });
const xml = (body) => ({ type: 'application/rss+xml', body: () => body });
const page = (body) => ({ type: 'text/html', body: () => body });
const google = (meta = {}) => P.buildPreview(GOOGLE, { title: TITLE, publisher: 'Example', home: base + '/', time: NOW, ...meta });

// ---- finding the article from a link that leads nowhere readable ----------------------------

test('exact headline in the publisher’s own feed: matched, and the preview reads that article', async () => {
  fresh({ '/': home(), '/rss': xml(rss([['Something else entirely', `${base}/other`], [TITLE, article()]])), '/world/2026/nov/26/ukraine-war-briefing-stop-using-tear-gas': page(ARTICLE) });
  const r = await R.findByHeadline({ title: TITLE, publisher: 'Example', home: base + '/' });
  assert.equal(r.status, 'matched');
  assert.equal(r.url, article());

  const p = await google({ publisher: 'The Guardian' });
  assert.equal(p.basis, 'article');
  assert.equal(p.miss, null);
  assert.equal(p.identified.status, 'matched');
  assert.equal(p.articleUrl, article(), '"Read original article" goes to the publisher’s own page');
  assert.equal(p.url, GOOGLE);
  assert.ok(p.sentences[0].includes('on the battlefield, after'), 'invisible characters and the space before the comma are gone');
});

test('punctuation and capitalization differences still match', async () => {
  fresh({ '/': home(), '/rss': xml(rss([['UKRAINE WAR BRIEFING — stop using teargas on battlefield; dozens of countries tell Russia', article()]])) });
  assert.equal((await R.findByHeadline({ title: TITLE, home: base })).status, 'matched');
});

test('a near-identical headline matches only when its date agrees', async () => {
  const edited = 'Ukraine war briefing: Stop using teargas on the battlefield, dozens of countries tell Russia';
  fresh({ '/': home(), '/rss': xml(rss([[edited, article(), NOW - 3 * 3600e3]])) });
  const near = await R.findByHeadline({ title: TITLE, home: base, time: NOW });
  assert.equal(near.status, 'matched');
  assert.match(near.how, /near-identical headline/);
  fresh({ '/': home(), '/rss': xml(rss([[edited, article(), NOW - 9 * 24 * 3600e3]])) });
  assert.equal((await R.findByHeadline({ title: TITLE, home: base, time: NOW })).status, 'none', 'nine days apart: a different story');
  fresh({ '/': home(), '/rss': xml(rss([[edited, article(), NOW]])) });
  assert.equal((await R.findByHeadline({ title: TITLE, home: base })).status, 'none', 'no date to compare: not strong enough');
});

test('a headline that shares only some words is not a match: headline only, and the miss is finding the article', async () => {
  fresh({ '/': home(), '/rss': xml(rss([['Russia denies using teargas in Ukraine as countries call for inquiry', article(), NOW]])) });
  const p = await google();
  assert.equal(p.basis, 'headline');
  assert.equal(p.miss, 'identify');
  assert.equal(p.articleUrl, GOOGLE, 'the original link is kept');
  assert.match(p.note, /checked Example’s own 1 feed for this headline and date and found no match/);
});

test('the same headline on another website is not the publisher’s article', async () => {
  fresh({ '/': home(), '/rss': xml(rss([[TITLE, 'https://aggregator.example.net/copy-of-the-story']])) });
  assert.equal((await R.findByHeadline({ title: TITLE, home: base })).status, 'none');
});

test('two different articles with the same headline: ambiguous, the original link is kept', async () => {
  fresh({ '/': home(['/rss', '/world/rss']), '/rss': xml(rss([[TITLE, article()]])), '/world/rss': xml(rss([[TITLE, `${base}/world/2026/nov/25/a-different-one`]])) });
  const p = await google();
  assert.equal(p.basis, 'headline');
  assert.equal(p.identified.status, 'ambiguous');
  assert.equal(p.articleUrl, GOOGLE);
  assert.match(p.note, /found 2 different articles/);
});

test('the same article in two lists (tracking parameters aside) is still one match', async () => {
  fresh({ '/': home(['/rss', '/world/rss']), '/rss': xml(rss([[TITLE, article()]])), '/world/rss': xml(rss([[TITLE, article() + '?CMP=share_btn_url']])) });
  assert.equal((await R.findByHeadline({ title: TITLE, home: base })).status, 'matched');
});

test('news sitemaps from robots.txt are checked too, including a sitemap index and a gzip sitemap', async () => {
  const gz = zlib.gzipSync(newsSitemap([[TITLE, article()]]));
  fresh({
    '/': home([]),
    '/robots.txt': { type: 'text/plain', body: () => `User-agent: *\nSitemap: ${base}/sitemap.xml\nSitemap: ${base}/news-index.xml\n` },
    '/news-index.xml': xml(`<sitemapindex><sitemap><loc>${base}/old.xml</loc><lastmod>2020-01-01</lastmod></sitemap><sitemap><loc>${base}/sitemap-news-1.xml.gz</loc><lastmod>2026-11-26T18:00:00Z</lastmod></sitemap></sitemapindex>`),
    '/sitemap-news-1.xml.gz': { type: 'application/x-gzip', body: () => gz },
  });
  const r = await R.findByHeadline({ title: TITLE, publisher: 'Example', home: base + '/' });
  assert.equal(r.status, 'matched');
  assert.match(r.how, /Example's own news sitemap/);
  assert.deepEqual(R.robotsSitemaps('Sitemap: https://x.test/sitemap.xml\nsitemap: https://x.test/news.xml', 'https://x.test/'), ['https://x.test/news.xml'], 'only sitemaps for news');
});

test('a publisher whose homepage lists nothing can still be matched in Watchtower’s own feeds from the same website', async () => {
  fresh({ '/': home([]), '/own.xml': xml(rss([[TITLE, article()]])), '/world/2026/nov/26/ukraine-war-briefing-stop-using-tear-gas': page(ARTICLE) });
  process.env.WATCHTOWER_SOURCES = JSON.stringify([{ id: 'own', name: 'Own', home: base + '/newshour/', urls: [base + '/own.xml'] }]);
  const p = await google();
  assert.equal(p.basis, 'article');
});

test('no publisher website from Google: headline only, with the reason', async () => {
  fresh({});
  const p = await P.buildPreview(GOOGLE, { title: TITLE, publisher: 'Example' });
  assert.equal(p.basis, 'headline');
  assert.equal(p.miss, 'identify');
  assert.match(p.note, /no publisher website is known/);
});

// ---- direct links: the same pipeline -------------------------------------------------------

test('a redirect link (Drudge goes through feedpress) is followed to the article, and that is the link to read', async () => {
  fresh({ '/link/1': { location: '/world/2026/nov/26/ukraine-war-briefing-stop-using-tear-gas' }, '/world/2026/nov/26/ukraine-war-briefing-stop-using-tear-gas': page(ARTICLE) });
  const p = await P.buildPreview(base + '/link/1', { title: 'TEARGAS!' });
  assert.equal(p.basis, 'article');
  assert.equal(p.identified.status, 'confirmed');
  assert.equal(p.articleUrl, article());
  assert.equal(p.publisher, 'Example Guardian', 'the publisher credit comes from the page itself');
});

test('an empty page that names its canonical article is read from that address', async () => {
  fresh({ '/amp/story': page(`<html><head><link rel="canonical" href="${article()}"></head><body><div id="app"></div></body></html>`), '/world/2026/nov/26/ukraine-war-briefing-stop-using-tear-gas': page(ARTICLE) });
  const p = await P.buildPreview(base + '/amp/story', { title: TITLE });
  assert.equal(p.basis, 'article');
  assert.equal(p.articleUrl, article());
});

test('a page that won’t open is a reading miss, not a finding one', async () => {
  fresh({ '/link/2': { location: '/blocked' }, '/blocked': { status: 403, body: 'no' } });
  const p = await P.buildPreview(base + '/link/2', { title: 'Something' });
  assert.equal(p.basis, 'headline');
  assert.equal(p.miss, 'read');
  assert.equal(p.articleUrl, base + '/blocked');
  assert.match(p.note, /couldn't open the article \(HTTP 403\)/);
});

// ---- regressions from real headlines -------------------------------------------------------

test('regression, Tom’s Guide on Google News: a live blog missing from the RSS feed is found in the news sitemap', async () => {
  // 2026-11-26: "37 best Apple Black Friday deals live…" from Tom's Guide was "Headline only" because its RSS feed
  // (the latest 50 stories) no longer held the live blog. Its news sitemap, listed in robots.txt, did.
  const LIVE = '37 best Apple Black Friday deals live — lowest prices ever on AirPods Pro 3, MacBook Neo, Apple Watch 12 and more';
  const URL_ = `${base}/sales-events/black-friday/live/apple-black-friday-deals-live`;
  const body = `<html><head><meta property="og:site_name" content="Tom's Guide"><meta property="og:type" content="article"></head><body><article>${[
    'Black Friday is here, and Apple deals are already live at Amazon, Best Buy and Walmart with record low prices on several products.',
    'The AirPods Pro 3 have dropped to their lowest price ever, while the MacBook Neo is down to $599 at several big retailers today.',
    'Apple Watch Series 12 deals start at $299, and the Apple Watch Ultra 4 is also discounted for the first time since its launch.',
    'We are updating this live blog throughout the day with the best Apple deals we find, so check back often for new discounts.',
    'Our deals editors test and compare prices across retailers before recommending any discount to make sure it is genuine.',
  ].map(para).join('')}</article></body></html>`;
  fresh({
    '/': home(['/feeds.xml']),
    '/feeds.xml': xml(rss([['Amazon’s Black Friday Shark sale: Save up to 47% on vacuums', `${base}/home/shark`, NOW], ['Best Apple Watch Black Friday deals: Save up to 28% on the Apple Watch SE 3', `${base}/wellness/apple-watch`, NOW]])),
    '/robots.txt': { type: 'text/plain', body: () => `Sitemap: ${base}/sitemap.xml\nSitemap: ${base}/sitemap-news.xml\n` },
    '/sitemap-news.xml': xml(newsSitemap([['MacBook Neo just crashed to $599 in epic Apple Black Friday deal', `${base}/macbook`], [LIVE, URL_, NOW - 4 * 3600e3]])),
    '/sales-events/black-friday/live/apple-black-friday-deals-live': page(body),
  });
  const p = await P.buildPreview('https://news.google.com/rss/articles/CBMinwFBVV95cUxN?oc=5', { title: LIVE, publisher: "Tom's Guide", home: base + '/', time: NOW });
  assert.equal(p.basis, 'article');
  assert.equal(p.articleUrl, URL_);
  assert.match(p.resolved.how, /Tom's Guide's own news sitemap/);
});

test('regression, the MSN link from Drudge: the redirect is followed to MSN, which serves no readable text, so it is a reading miss', async () => {
  // 2026-11-26: Drudge's "Hegseth floated wartime law to reinstate Huang..." goes feedpress → msn.com/en-us/news/other/ar-…,
  // and MSN sends a script-only page. Watchtower knows the article but can't read it: headline only, linking to MSN itself.
  fresh({ '/link/drudge-msn': { location: '/en-us/news/other/ar-AA2ieodR' }, '/en-us/news/other/ar-AA2ieodR': page(MSN_SHELL) });
  const p = await P.buildPreview(base + '/link/drudge-msn', { title: 'Hegseth floated wartime law to reinstate Huang...' });
  assert.equal(p.basis, 'headline');
  assert.equal(p.identified.status, 'confirmed');
  assert.equal(p.miss, 'read');
  assert.equal(p.articleUrl, base + '/en-us/news/other/ar-AA2ieodR', '"Read original article" opens MSN directly, not the redirect');
  assert.match(p.note, /found the article, but no article text/);
});

test('similarity: the same headline scores 1, unrelated ones score low, short ones must be exact', () => {
  assert.equal(R.similarity(TITLE, TITLE.toUpperCase()), 1);
  assert.ok(R.similarity(TITLE, 'Ukraine war briefing: countries call on Russia to stop using teargas') < 0.8);
  assert.equal(R.similarity('Fed cuts rates', 'Fed cuts rates again'), 0);
  assert.equal(R.sameSite('edition.cnn.com', 'cnn.com'), true);
  assert.equal(R.sameSite('bbc.co.uk', 'bbc.com'), false);
  assert.equal(R.sameSite('news.bbc.co.uk', 'bbc.co.uk'), true);
});
