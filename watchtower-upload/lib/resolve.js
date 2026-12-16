'use strict';
// Finding a story's own article from its publisher, headline and date, when the link Watchtower has
// doesn't lead to it (Google News links only redirect inside a browser).
// The same sources are checked for every publisher, nothing publisher-specific:
//   1. the news feeds the publisher's homepage advertises (<link rel="alternate" type="application/rss+xml">),
//   2. the news sitemaps its robots.txt lists (the standard Google News sitemap format: URL, headline and date
//      for the last two days of stories), and
//   3. Watchtower's own configured feeds from the same website.
// A match must be on the publisher's own website, have the same headline (or one that differs by a word or two,
// published within two days of it), and be the only article that does. Anything less keeps the original link.
const zlib = require('node:zlib');
const { fetchPage } = require('./safefetch');
const { parseFeed, safeUrl, decodeEntities, cleanText } = require('./parse');
const WT = require('../public/core.js');

const FEED_CACHE_MS = 10 * 60 * 1000;
const DISCOVERY_CACHE_MS = 6 * 60 * 60 * 1000;
const MAX_FEEDS = 3; // advertised on the homepage
const MAX_SITEMAPS = 3; // news sitemaps read per publisher (after opening any sitemap index)
const NEAR = 0.8; // share of headline words that must agree for a near-identical headline
const NEAR_HOURS = 48; // ...and how close its date must be

const baseHost = (host) => String(host || '').toLowerCase().replace(/^www\./, '');
const hostOf = (u) => { try { return baseHost(new URL(u).hostname); } catch { return ''; } };
// "bbc.co.uk" and "bbc.com" are different websites; "edition.cnn.com" and "cnn.com" are the same one.
const siteOf = (host) => {
  const parts = baseHost(host).split('.');
  const n = parts.length > 2 && /^(co|com|org|net|gov|ac)$/.test(parts[parts.length - 2]) && parts[parts.length - 1].length === 2 ? 3 : 2;
  return parts.slice(-n).join('.');
};
const sameSite = (a, b) => !!a && !!b && siteOf(a) === siteOf(b);

// ---- where a publisher lists its stories ---------------------------------------------------

const discovered = new Map(); // key -> { at, value }
async function remember(key, fn) {
  const hit = discovered.get(key);
  if (hit && Date.now() - hit.at < DISCOVERY_CACHE_MS) return hit.value;
  let value = [];
  try { value = await fn(); } catch { /* nothing found */ }
  discovered.set(key, { at: Date.now(), value });
  return value;
}

function feedLinks(html, base) {
  const out = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel\s*=\s*["']?alternate/i.test(tag) || !/type\s*=\s*["']application\/(rss|atom)\+xml/i.test(tag)) continue;
    const h = tag.match(/href\s*=\s*["']([^"']+)["']/i);
    const u = h && safeUrl(decodeEntities(h[1]), base);
    if (u && !out.includes(u)) out.push(u);
  }
  return out.slice(0, MAX_FEEDS);
}

const advertisedFeeds = (home) => remember('feeds ' + home, async () => {
  const page = await fetchPage(home);
  return feedLinks(page.html, page.url);
});

/** News sitemaps from robots.txt ("Sitemap:" lines whose address mentions news). */
function robotsSitemaps(text, base) {
  const out = [];
  for (const m of String(text).matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)) {
    const u = safeUrl(m[1], base);
    if (u && /news/i.test(u) && !out.includes(u)) out.push(u);
  }
  return out;
}

const newsSitemaps = (origin) => remember('sitemaps ' + origin, async () => {
  const page = await fetchPage(origin + '/robots.txt');
  return robotsSitemaps(page.html, page.url).slice(0, MAX_SITEMAPS);
});

/** A sitemap or sitemap index: { index: [urls] } or { items: [{title, url, time}] }. Plain sitemaps without headlines are skipped. */
function parseSitemap(xml) {
  if (/<sitemapindex\b/i.test(xml)) {
    const kids = [...xml.matchAll(/<sitemap>([\s\S]*?)<\/sitemap>/gi)].map((m) => ({
      loc: cleanText((m[1].match(/<loc>([\s\S]*?)<\/loc>/i) || [])[1] || ''),
      mod: Date.parse(cleanText((m[1].match(/<lastmod>([\s\S]*?)<\/lastmod>/i) || [])[1] || '')) || 0,
    })).filter((k) => /^https?:\/\//i.test(k.loc));
    // news sitemaps before anything else, newest first
    kids.sort((a, b) => (/news/i.test(b.loc) - /news/i.test(a.loc)) || b.mod - a.mod);
    return { index: kids.map((k) => k.loc) };
  }
  const items = [];
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const u = m[1];
    const title = cleanText(decodeEntities((u.match(/<news:title>([\s\S]*?)<\/news:title>/i) || [])[1] || ''));
    const url = cleanText((u.match(/<loc>([\s\S]*?)<\/loc>/i) || [])[1] || '');
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const t = Date.parse(cleanText((u.match(/<news:publication_date>([\s\S]*?)<\/news:publication_date>/i) || [])[1] || ''));
    items.push({ title, url, time: Number.isFinite(t) ? t : null });
  }
  return { items };
}

// ---- reading what they list ----------------------------------------------------------------

const listCache = new Map(); // url -> { at, items, error, index }

async function fetchXml(url) {
  const page = await fetchPage(url, { binary: true });
  const buf = page.body;
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf, { maxOutputLength: 20 * 1024 * 1024 }).toString('utf8') : buf.toString('utf8');
  return { url: page.url, text };
}

async function readList(url, kind) {
  const hit = listCache.get(url);
  if (hit && Date.now() - hit.at < FEED_CACHE_MS) return hit;
  let value;
  try {
    const { url: final, text } = await fetchXml(url);
    if (kind === 'sitemap') {
      const s = parseSitemap(text);
      value = { at: Date.now(), items: s.items || [], index: s.index || null };
    } else {
      value = { at: Date.now(), items: parseFeed(text, final) };
    }
  } catch (e) {
    value = { at: Date.now(), items: [], error: e.message };
  }
  listCache.set(url, value);
  if (listCache.size > 300) listCache.delete(listCache.keys().next().value);
  return value;
}

/** Read every list; a sitemap index is opened one level (its newest news sitemaps). */
async function readAll(lists) {
  const first = await Promise.all(lists.map((l) => readList(l.url, l.kind).then((r) => ({ ...l, ...r }))));
  const out = [];
  const more = [];
  for (const r of first) {
    if (r.index) {
      for (const kid of r.index.slice(0, MAX_SITEMAPS)) more.push({ url: kid, kind: 'sitemap', label: 'news sitemap' });
    } else out.push(r);
  }
  if (more.length) out.push(...await Promise.all(more.map((l) => readList(l.url, l.kind).then((r) => ({ ...l, ...r })))));
  return out;
}

// ---- matching ------------------------------------------------------------------------------

const words = (t) => WT.titleKey(t).split(' ').filter(Boolean);

/** How alike two headlines are: 1 for the same headline, else the share of words they have in common (Dice). */
function similarity(a, b) {
  const ka = WT.titleKey(a);
  const kb = WT.titleKey(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const A = new Set(words(a));
  const B = new Set(words(b));
  if (A.size < 5 || B.size < 5) return 0; // short headlines must match exactly
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return Math.min(0.99, (2 * common) / (A.size + B.size));
}

function judge(title, time, it) {
  const sim = similarity(title, it.title);
  if (sim === 1) return { sim, exact: true };
  if (sim < NEAR) return null;
  // A near-identical headline also needs a date that agrees, or it could be last year's story.
  if (time == null || it.time == null || Math.abs(time - it.time) > NEAR_HOURS * 3600e3) return null;
  return { sim, exact: false };
}

/**
 * Look for the publisher's own article with this headline (and date).
 * Returns { status: 'matched', url, source, how, checked } or
 *         { status: 'none' | 'ambiguous' | 'unavailable', checked, candidates?, reason? }.
 * `ownFeeds` are Watchtower's configured feeds: [{ home, urls }].
 */
async function findByHeadline({ title, publisher, home, time = null, ownFeeds = [] }) {
  const homeUrl = safeUrl(home);
  if (!homeUrl || !title) return { status: 'unavailable', checked: [], reason: 'no publisher website is known for this story' };
  const site = hostOf(homeUrl);
  const who = publisher || site;
  const origin = new URL(homeUrl).origin;

  const [feeds, sitemaps] = await Promise.all([advertisedFeeds(homeUrl), newsSitemaps(origin)]);
  const lists = [];
  const add = (url, kind, label) => { if (url && !lists.some((l) => l.url === url)) lists.push({ url, kind, label }); };
  feeds.forEach((u) => add(u, 'feed', 'feed'));
  sitemaps.forEach((u) => add(u, 'sitemap', 'news sitemap'));
  for (const src of ownFeeds) if (sameSite(hostOf(src.home), site)) (src.urls || []).forEach((u) => add(u, 'feed', 'feed'));
  if (!lists.length) return { status: 'none', checked: [], reason: `${who}'s website lists no news feed or news sitemap` };

  const results = await readAll(lists);
  const found = new Map(); // normalized url -> best { url, source, sim, exact }
  for (const r of results) {
    for (const it of r.items) {
      const j = judge(title, time, it);
      if (!j) continue;
      if (!sameSite(hostOf(it.url), site)) continue; // must be on the publisher's own website
      const k = WT.normalizeUrl(it.url);
      const prev = found.get(k);
      if (!prev || j.sim > prev.sim) found.set(k, { url: it.url, source: r, sim: j.sim, exact: j.exact });
    }
  }
  const checked = results.map((r) => ({ url: r.url, kind: r.kind, items: r.items.length, error: r.error || null }));
  const all = [...found.values()].sort((a, b) => b.sim - a.sim);
  // One exact headline wins over near ones; otherwise there must be exactly one candidate.
  const exact = all.filter((m) => m.exact);
  const pick = exact.length === 1 ? exact[0] : exact.length === 0 && all.length === 1 ? all[0] : null;
  if (pick) {
    const how = (pick.exact ? 'the same headline' : `a near-identical headline (${Math.round(pick.sim * 100)}% of its words, published within ${NEAR_HOURS} hours)`) +
      ` in ${who}'s own ${pick.source.label}`;
    return { status: 'matched', url: pick.url, source: { url: pick.source.url, kind: pick.source.kind }, how, checked };
  }
  if (all.length > 1) return { status: 'ambiguous', checked, candidates: all.map((m) => m.url) };
  return { status: 'none', checked };
}

function _resetCacheForTests() {
  discovered.clear();
  listCache.clear();
}

module.exports = { findByHeadline, similarity, feedLinks, robotsSitemaps, parseSitemap, sameSite, siteOf, _resetCacheForTests };
