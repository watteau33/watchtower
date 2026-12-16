'use strict';
// End-to-end check in a real browser against local fixture feeds (no internet needed).
// Run: node test/e2e.js   (needs playwright; set NODE_PATH if it is installed globally)
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const H = 36e5;
const rfc = (h) => new Date(Date.now() - h * H).toUTCString();
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items
  .map(([t, u, h]) => `<item><title>${t}</title><link>${u}</link><pubDate>${rfc(h)}</pubDate></item>`).join('')}</channel></rss>`;
const G = (id) => `https://news.google.com/rss/articles/${id}?oc=5`;

const FEEDS = {
  '/npr': rss([
    ['Weather service warns of ice storm', 'https://news.test/npr/ice', 1],
    ['Ukraine and Russia trade strikes overnight', 'https://news.test/npr/ukraine', 7],
    ['Hospitals recover after cyberattacks', 'https://news.test/npr/cyber', 5],
  ]),
  '/pbs': rss([
    ['Senate hearing on Epstein files', 'https://news.test/pbs/epstein', 9],
    ['Holiday travel expected to hit record', 'https://news.test/pbs/travel', 2],
    ['Ukraine aid package faces vote', 'https://news.test/pbs/aid', 3],
  ]),
};

// Stand-in for Google News search. Titles end in " - Publisher" like the real thing.
function google(q) {
  if (q.includes('boom')) return null; // simulated outage
  if (q.includes('ukraine')) return rss([
    ['Ukraine and Russia trade strikes overnight - NPR', G('DUP1'), 7], // already in the main feed
    ['Ukraine drone strikes hit power grid - Reuters', G('NEW1'), 1],
    ['Kyiv braces for winter outages - AP', G('NEW2'), 4],
  ]);
  if (q.includes('cyber')) return rss([
    ['Hospitals recover after cyberattacks - STAT', G('DUP2'), 5], // already in the main feed
    ['Cyber attacks hit port operators across Europe - BBC', G('NEW3'), 2],
  ]);
  if (q.includes('lead')) return rss([['Lead found in city water supply again - AP', G('NEW4'), 6]]);
  return rss([]);
}

(async () => {
  const fixture = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    res.setHeader('content-type', 'application/rss+xml');
    if (FEEDS[u.pathname]) return res.end(FEEDS[u.pathname]);
    if (u.pathname === '/search') {
      const body = google((u.searchParams.get('q') || '').toLowerCase());
      if (body == null) { res.statusCode = 503; return res.end('down'); }
      return res.end(body);
    }
    res.statusCode = 503; res.end('down');
  });
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const fb = `http://127.0.0.1:${fixture.address().port}`;
  const PORT = 3100 + Math.floor(Math.random() * 400);
  const server = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), WATCHTOWER_SEARCH_URL: fb + '/search', WATCHTOWER_SOURCES: JSON.stringify([
      { id: 'drudge', name: 'Drudge Report', home: fb, urls: [fb + '/drudge-down'] },
      { id: 'npr', name: 'NPR', home: fb, urls: [fb + '/npr'] },
      { id: 'pbs', name: 'PBS NewsHour', home: fb, urls: [fb + '/pbs'] },
    ]) },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${PORT}`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/503/.test(m.text())) errors.push(m.text()); });
  let n = 0;
  const ok = (m) => console.log(`ok ${++n} - ${m}`);
  const titles = () => page.$$eval('.row .hl', (a) => a.map((x) => x.textContent));
  const split = async () => {
    const rows = await page.$$eval('#list > li', (lis) => lis.map((li) => ({
      group: li.classList.contains('group'), title: li.querySelector('.hl') && li.querySelector('.hl').textContent,
      label: li.querySelector('.src-name') && li.querySelector('.src-name').textContent, href: li.querySelector('.hl') && li.querySelector('.hl').href })));
    const g = rows.findIndex((r) => r.group);
    return { local: g < 0 ? rows : rows.slice(0, g), fresh: g < 0 ? [] : rows.slice(g + 1), heading: g < 0 ? null : rows[g] };
  };
  const status = () => page.textContent('#search-status');
  async function doSearch(q) {
    await page.fill('#q', q);
    await page.waitForFunction((x) => document.getElementById('meta').textContent.includes(x), q);
    await page.waitForFunction(() => /Google News (added|had nothing)/.test(document.getElementById('search-status').textContent), null, { timeout: 8000 });
  }

  try {
    // 1. headlines, labels, links
    await page.goto(base);
    await page.waitForSelector('.row');
    assert.equal((await titles()).length, 6);
    assert.deepEqual(await page.$$eval('.row .src-name', (a) => [...new Set(a.map((x) => x.textContent))].sort()), ['NPR', 'PBS']);
    const link = await page.$eval('.row .hl', (a) => ({ href: a.href, target: a.target, rel: a.rel }));
    assert.match(link.href, /^https:\/\/news\.test\//);
    assert.equal(link.target, '_blank');
    assert.match(link.rel, /noopener/);
    ok('6 headlines from NPR and PBS, each labeled with source and linking to the original story');

    // 2. down source is named and the others keep working
    assert.match(await page.textContent('#notice'), /Drudge Report is down/);
    assert.match(await page.textContent('.chip.down'), /Drudge is down/);
    ok('Drudge Report shown as down while NPR and PBS still list');

    // 3. search: local matches plus fresh Google News stories that were not in the feed
    await doSearch('Ukraine');
    let r = await split();
    assert.deepEqual(r.local.map((x) => x.title).sort(), ['Ukraine aid package faces vote', 'Ukraine and Russia trade strikes overnight'].sort());
    assert.deepEqual(r.fresh.map((x) => x.title).sort(), ['Kyiv braces for winter outages', 'Ukraine drone strikes hit power grid']);
    assert.deepEqual(r.fresh.map((x) => x.label).sort(), ['AP', 'Reuters']);
    assert.match(r.fresh[0].href, /^https:\/\/news\.google\.com\/rss\/articles\/NEW/);
    assert.match(r.heading.title === null ? await page.textContent('.group') : '', /2 new stories/);
    assert.match(await status(), /added 2 new stories/);
    assert.match(await page.textContent('#meta'), /2 of 6/);
    assert.equal((await titles()).filter((t) => t.startsWith('Ukraine and Russia')).length, 1, 'the story Google also returned is not listed twice');
    ok('"Ukraine": 2 loaded matches, plus 2 new Google News stories that were not in the main feed (no repeat of the one already loaded)');

    // 3b. equivalent spellings
    await doSearch('cyber attacks');
    r = await split();
    assert.deepEqual(r.local.map((x) => x.title), ['Hospitals recover after cyberattacks']);
    assert.deepEqual(r.fresh.map((x) => x.title), ['Cyber attacks hit port operators across Europe']);
    await doSearch('cyberattacks');
    r = await split();
    assert.deepEqual(r.local.map((x) => x.title), ['Hospitals recover after cyberattacks']);
    assert.deepEqual(r.fresh.map((x) => x.title), ['Cyber attacks hit port operators across Europe']);
    ok('"cyber attacks" and "cyberattacks" find the same stories, including 1 new one from Google News');

    // 3c. commas search each term
    await doSearch('lead, bomb');
    r = await split();
    assert.deepEqual(r.fresh.map((x) => x.title), ['Lead found in city water supply again']);
    ok('"lead, bomb" searches each word separately');

    // 3d. a failing search is shown, and local results still work
    await page.fill('#q', 'boom');
    await page.waitForFunction(() => /Google News search for .boom. failed \(HTTP 503\)/.test(document.getElementById('notice').textContent), null, { timeout: 8000 });
    assert.match(await page.textContent('#empty'), /No headlines match/);
    assert.ok(await page.$('#notice button'), 'failure has a Retry button');
    await page.fill('#q', 'ukraine');
    await page.waitForFunction(() => !/failed/.test(document.getElementById('notice').textContent.replace(/Drudge[^.]*\./, '')));
    ok('a failed Google News search says so (with Retry) and the loaded headlines still filter');

    // 3e. a no-results search is not an error
    await doSearch('zzzz');
    assert.match(await status(), /nothing new/);
    assert.doesNotMatch(await page.textContent('#notice'), /zzzz/);
    await page.fill('#q', '');
    await page.waitForFunction(() => document.querySelectorAll('.row').length === 6);
    ok('a search with no results is reported as nothing new, not as a failure');

    // 4. Latest is strictly chronological
    await page.click('[data-view=latest]');
    assert.deepEqual(await titles(), [
      'Weather service warns of ice storm', 'Holiday travel expected to hit record', 'Ukraine aid package faces vote',
      'Hospitals recover after cyberattacks', 'Ukraine and Russia trade strikes overnight', 'Senate hearing on Epstein files']);
    ok('Latest view is newest-first');

    // 5. Follow this search keeps bringing matching stories into For you
    await page.click('[data-view=foryou]');
    await doSearch('Ukraine');
    assert.equal((await page.textContent('#follow-search')).trim(), 'Follow this search');
    await page.click('#follow-search');
    assert.match(await page.textContent('#follow-search'), /Following/);
    await page.fill('#q', '');
    await page.waitForFunction(() => document.querySelectorAll('.row').length >= 8, null, { timeout: 8000 });
    let fy = await titles();
    assert.ok(fy.includes('Ukraine drone strikes hit power grid') && fy.includes('Kyiv braces for winter outages'));
    assert.ok(fy.indexOf('Ukraine drone strikes hit power grid') < fy.indexOf('Holiday travel expected to hit record'));
    assert.match(await page.textContent('.row:has-text("power grid") .why'), /Following Ukraine/);
    await page.click('[data-view=latest]');
    assert.ok(!(await titles()).includes('Ukraine drone strikes hit power grid'), 'Latest stays the plain feed');
    await page.click('[data-view=foryou]');
    ok('"Follow this search" on Ukraine pulls 2 new Google News stories into For you (Latest stays chronological and unchanged)');

    // 6. follows from the Topics panel: commas, equivalents, ranking
    await page.click('#open-topics');
    await page.fill('#follow-input', 'Ukraine, cyberattacks, Epstein files');
    await page.press('#follow-input', 'Enter');
    assert.match(await page.textContent('#follow-note'), /Already following Ukraine/);
    assert.equal((await page.$$('#follow-list .topic')).length, 3);
    await page.fill('#follow-input', 'cyber attacks');
    await page.press('#follow-input', 'Enter');
    assert.match(await page.textContent('#follow-note'), /Already following cyber attacks/);
    assert.equal((await page.$$('#follow-list .topic')).length, 3);
    await page.click('#close-topics');
    await page.waitForFunction(() => [...document.querySelectorAll('.row .hl')].some((a) => /port operators/.test(a.textContent)), null, { timeout: 8000 });
    fy = await titles();
    const followed = ['Ukraine and Russia trade strikes overnight', 'Ukraine aid package faces vote', 'Hospitals recover after cyberattacks',
      'Senate hearing on Epstein files', 'Ukraine drone strikes hit power grid', 'Kyiv braces for winter outages', 'Cyber attacks hit port operators across Europe'];
    assert.deepEqual(new Set(fy.slice(0, 7)), new Set(followed));
    ok('commas make separate follows, "cyber attacks" is recognized as the same as "cyberattacks", and followed stories lead For you');

    // 7. votes: "less" sinks a story, "more" lifts one
    const row = page.locator('.row', { hasText: 'Holiday travel' });
    await row.locator('.ic.down').click();
    assert.equal(await row.locator('.ic.down').getAttribute('aria-pressed'), 'true');
    assert.match(await page.textContent('#toast-text'), /Less like this/);
    await page.click('#toast-action');
    assert.equal((await titles()).at(-1), 'Holiday travel expected to hit record');
    const before = (await titles()).indexOf('Weather service warns of ice storm');
    await page.locator('.row', { hasText: 'ice storm' }).locator('.ic.up').click();
    await page.click('#toast-action');
    assert.ok((await titles()).indexOf('Weather service warns of ice storm') < before);
    ok('"less" sinks a story, "more" lifts one, and clicking re-ranks');

    // 8. bookmarks
    await page.locator('.row', { hasText: 'Epstein files' }).locator('.ic.save').click();
    assert.equal(await page.textContent('#saved-count'), '(1)');
    await page.click('[data-view=saved]');
    assert.deepEqual(await titles(), ['Senate hearing on Epstein files']);
    ok('bookmark saves a story and lists it under Saved');

    // 9. persistence and undo
    await page.reload();
    await page.waitForSelector('.row');
    assert.equal(await page.getAttribute('[data-view=saved]', 'aria-selected'), 'true');
    assert.deepEqual(await titles(), ['Senate hearing on Epstein files']);
    await page.click('[data-view=foryou]');
    await page.waitForFunction(() => [...document.querySelectorAll('.row .hl')].some((a) => /power grid/.test(a.textContent)), null, { timeout: 8000 });
    await page.click('#open-topics');
    assert.equal((await page.$$('#follow-list .topic')).length, 3);
    assert.ok((await page.$$('#learned-list .topic')).length > 0);
    await page.click('#close-topics');
    await page.click('[data-view=saved]');
    await page.locator('.row .ic.save').click();
    assert.equal((await titles()).length, 0);
    await page.click('#toast-action');
    assert.equal((await titles()).length, 1);
    ok('follows, followed-search stories, votes, bookmarks and the chosen view persist across reload; bookmark removal can be undone');

    // 10. a followed topic that fails to update says so; lead, bomb become two follows
    await page.click('[data-view=foryou]');
    await page.click('#open-topics');
    await page.fill('#follow-input', 'lead, bomb, boom');
    await page.press('#follow-input', 'Enter');
    assert.equal((await page.$$('#follow-list .topic')).length, 6);
    const names = await page.$$eval('#follow-list .topic-name', (a) => a.map((x) => x.firstChild.textContent));
    for (const t of ['lead', 'bomb', 'boom']) assert.ok(names.includes(t), t);
    await page.click('#close-topics');
    await page.waitForFunction(() => /Followed topic .boom. failed to update \(HTTP 503\)/.test(document.getElementById('notice').textContent), null, { timeout: 8000 });
    assert.ok((await titles()).includes('Lead found in city water supply again'));
    await page.click('#open-topics');
    await page.click('#follow-list .topic:has-text("boom") .ic.x');
    await page.click('#close-topics');
    await page.waitForFunction(() => !/boom/.test(document.getElementById('notice').textContent));
    ok('"lead, bomb" become separate follows, and a followed topic that fails to update is named in a notice');

    // 11. hide a source
    await page.click('[data-view=latest]');
    await page.click('.chip[aria-pressed]:has-text("NPR")');
    assert.deepEqual(new Set(await page.$$eval('.row .src-name', (a) => a.map((x) => x.textContent))), new Set(['PBS']));
    ok('a source can be switched off');

    // 12. phone layout
    await page.setViewportSize({ width: 375, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    ok('phone-width layout fits without sideways scrolling');

    await page.screenshot({ path: path.join(__dirname, '..', 'docs', 'screenshot-mobile.png') });
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.click('.chip[aria-pressed]:has-text("NPR")');
    await page.click('[data-view=foryou]');
    await doSearch('cyber attacks');
    await page.screenshot({ path: path.join(__dirname, '..', 'docs', 'screenshot.png') });

    assert.deepEqual(errors, [], 'no browser errors: ' + errors.join('; '));
    ok('no console or page errors');
    console.log(`\nAll ${n} end-to-end checks passed.`);
  } catch (e) {
    console.error('\nFAILED:', e.message);
    await page.screenshot({ path: path.join(__dirname, '..', 'docs', 'failure.png') }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await browser.close(); server.kill(); fixture.close();
  }
})();
