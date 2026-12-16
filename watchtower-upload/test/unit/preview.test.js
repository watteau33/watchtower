'use strict';
// Article previews: what the summary is based on, and what the server refuses to fetch. Local fake pages only.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const para = (s) => `<p>${s}</p>`;
const ARTICLE = `<!doctype html><html><head><meta property="og:site_name" content="Example Times">
<meta name="description" content="Officials say the ceasefire is holding."><title>Ceasefire holds</title></head><body>
<nav><p>Home. Sections. Subscribe to our newsletter today for more.</p></nav>
<article><h1>Ceasefire holds for a third day</h1>
${para('GAZA CITY — A fragile ceasefire in Gaza held for a third straight day on Thursday, officials said, as aid trucks crossed into the territory.')}
${para('The truce, brokered by Egypt and Qatar, has paused fighting that killed thousands of people and displaced most of the population.')}
${para('Aid groups said 200 trucks carrying food, water and medicine entered through the Rafah crossing by 4 p.m. local time.')}
${para('Negotiators are expected to meet again next week to discuss the release of the remaining hostages and a longer-term agreement.')}
${para('Residents in northern Gaza began returning to damaged neighborhoods, though officials warned that unexploded munitions remain a danger.')}
${para('The United Nations said it would expand food distribution if the ceasefire continues to hold through the weekend.')}
${para('Sign up for our newsletter to get the latest updates delivered to your inbox every morning.')}
</article><footer><p>© 2026 Example Times. All rights reserved and more words here.</p></footer></body></html>`;

let srv;
let base;
test.before(async () => {
  srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/article') return res.end(ARTICLE);
    if (req.url === '/paywalled') return res.end('<html><head><meta property="og:description" content="A short teaser about the budget vote and what it means for you."></head><body><p>Subscribe to keep reading.</p><div class="paywall"></div></body></html>');
    if (req.url === '/empty') return res.end('<html><body><div id="app"></div><script>render()</script></body></html>');
    if (req.url === '/redirect') { res.statusCode = 302; res.setHeader('location', '/article'); return res.end(); }
    if (req.url === '/pdf') { res.setHeader('content-type', 'application/pdf'); return res.end('%PDF'); }
    res.statusCode = 404; res.end('missing');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => srv.close());

const P = require('../../lib/preview');
const withPrivate = async (fn) => { process.env.WATCHTOWER_PREVIEW_ALLOW_PRIVATE = '1'; try { return await fn(); } finally { delete process.env.WATCHTOWER_PREVIEW_ALLOW_PRIVATE; } };

test('a readable article gets a 3-5 sentence summary taken from its own text', async () => {
  P._resetCacheForTests();
  const p = await withPrivate(() => P.buildPreview(base + '/article', { title: 'Ceasefire holds for a third day' }));
  assert.equal(p.basis, 'article');
  assert.equal(p.publisher, 'Example Times');
  assert.ok(p.sentences.length >= 3 && p.sentences.length <= 5, String(p.sentences.length));
  assert.match(p.sentences[0], /^GAZA CITY/);
  assert.ok(p.sentences.every((s) => ARTICLE.includes(s)), 'every sentence is from the article');
  assert.ok(!p.sentences.some((s) => /newsletter|rights reserved/i.test(s)), 'boilerplate is skipped');
  assert.ok(p.sentences.some((s) => s.includes('4 p.m. local time')) || !p.sentences.some((s) => /4 p\.$/.test(s)), '"p.m." does not split a sentence');
});

test('only a short description: labeled as an excerpt', async () => {
  const p = await withPrivate(() => P.buildPreview(base + '/paywalled', { title: 'Budget vote' }));
  assert.equal(p.basis, 'excerpt');
  assert.deepEqual(p.sentences, ['A short teaser about the budget vote and what it means for you.']);
  assert.match(p.note, /short description/);
  assert.match(p.note, /paywall/);
});

test('nothing readable, a missing page, or a PDF: headline only, with the reason', async () => {
  const empty = await withPrivate(() => P.buildPreview(base + '/empty', { title: 'X' }));
  assert.equal(empty.basis, 'headline');
  assert.match(empty.note, /no article text/);
  const missing = await withPrivate(() => P.buildPreview(base + '/missing', { title: 'X' }));
  assert.equal(missing.basis, 'headline');
  assert.match(missing.note, /HTTP 404/);
  const pdf = await withPrivate(() => P.buildPreview(base + '/pdf', { title: 'X' }));
  assert.match(pdf.note, /not a web page/);
});

test('redirects are followed', async () => {
  const p = await withPrivate(() => P.buildPreview(base + '/redirect', { title: 'Ceasefire' }));
  assert.equal(p.basis, 'article');
  assert.equal(p.finalUrl, base + '/article');
});

test('Google News redirect links say why there is no article text', async () => {
  const p = await P.buildPreview('https://news.google.com/rss/articles/CBMiabc?oc=5', { title: 'Story', publisher: 'Reuters' });
  assert.equal(p.basis, 'headline');
  assert.equal(p.publisher, 'Reuters');
  assert.match(p.note, /Google News link/);
});

test('the server will not fetch this machine or the local network', async () => {
  for (const u of [base + '/article', 'http://localhost:3000/', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://10.0.0.5/', 'http://192.168.1.1/']) {
    const p = await P.buildPreview(u, { title: 'x' });
    assert.equal(p.basis, 'headline', u);
    assert.match(p.note, /(private network|local) addresses are not previewed/, u);
  }
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) assert.equal(P.isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '151.101.1.69', '2606:4700::1111']) assert.equal(P.isPrivateIp(ip), false, ip);
  const bad = await P.handlePreview(new URLSearchParams([['url', 'javascript:alert(1)']]));
  assert.equal(bad.status, 400);
  const none = await P.handlePreview(new URLSearchParams());
  assert.equal(none.status, 400);
});

test('an <article> element that is only a sidebar card does not hide the story around it', async () => {
  const story = ['Severe storms sweeping across the nation threaten to cause widespread travel delays today, as millions of people head out for the holiday.',
    'Forecasters said heavy rain and high winds would hit both coasts, with the worst conditions expected in the Northeast by the evening.',
    'Airlines have issued travel waivers for dozens of airports, allowing passengers to change flights without paying a fee this week.',
    'In New York, organizers said the parade balloons may be flown lower than usual if wind gusts exceed safety limits on Thursday morning.',
    'Apple farmers across the Pacific Northwest are ripping out orchards as prices fall; subscribe to our newsletter for more stories like this one, which ran long.'];
  const card = `<article class="related">${'<p>Related story teaser text that is long enough to count as a paragraph on its own here.</p>'.repeat(1)}${'<span>x</span>'.repeat(200)}</article>`;
  const html = `<html><body>${card}<div class="storytext">${story.map((s) => `<p>${s}</p>`).join('')}</div></body></html>`;
  const ps = P.paragraphs(html);
  assert.ok(ps.length >= 5, 'the story paragraphs are read, including a long one that mentions subscribing');
  const r = P.readPage(html, 'Storms disrupt holiday travel');
  assert.equal(r.basis, 'article');
  assert.ok(!r.sentences.some((s) => /subscribe/i.test(s)), 'the subscribe sentence is not in the summary');
});

test('"Subscribe" links alone are not called a paywall', () => {
  const r = P.readPage('<html><head><meta name="description" content="A dish with a story: a culinary historian on Thanksgiving food and its history."></head><body><a>Subscribe</a></body></html>', 'A dish with a story');
  assert.equal(r.basis, 'excerpt');
  assert.doesNotMatch(r.note, /paywall/);
});
