'use strict';
// Article previews: fetch a story's page, pull out its text, and pick 3-5 sentences that sum it up.
// The summary is extractive (sentences taken from the article itself), so it never says anything the article doesn't.
// Every headline goes through the same two steps, whichever feed it came from:
//   1. identify the exact article (follow the link's redirects, read the page's own metadata, and if the link still
//      leads to no page, look for the publisher's own copy by headline and date), then
//   2. read it with one extractor: a 3-5 sentence summary, an excerpt, or the headline only.
// Every preview says what it was built from and, when it falls short, whether finding or reading the article failed.
const { cleanText, decodeEntities } = require('./parse');
const { fetchPage, isPrivateIp } = require('./safefetch');
const { findByHeadline } = require('./resolve');
const { titleKey, normalizeUrl } = require('../public/core.js');

// Invisible characters some sites put inside words and before punctuation ("battlefield ,").
const tidy = (t) => String(t || '').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
const CACHE_MS = 30 * 60 * 1000;
const CACHE_MAX = 300;

// ---- reading the page ----------------------------------------------------------------------

function metaContent(html, names) {
  for (const n of names) {
    const re = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${n}["'][^>]*>`, 'i');
    const tag = html.match(re);
    if (tag) {
      const c = tag[0].match(/\bcontent\s*=\s*("([^"]*)"|'([^']*)')/i);
      if (c) return cleanText(c[2] != null ? c[2] : c[3]);
    }
  }
  return '';
}

/** Article text from JSON-LD (many news sites publish the full body there), if present. */
function jsonLdBody(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (x) => {
        if (!x || typeof x !== 'object') return;
        if (Array.isArray(x)) return x.forEach(walk);
        if (typeof x.articleBody === 'string') out.push(x.articleBody);
        if (x['@graph']) walk(x['@graph']);
      };
      walk(JSON.parse(m[1].trim()));
    } catch { /* ignore broken JSON-LD */ }
  }
  const body = out.sort((a, b) => b.length - a.length)[0];
  return body ? tidy(decodeEntities(body).replace(/\s+/g, ' ')) : '';
}

// Signs of a paywall, not just a "Subscribe" link: schema.org's isAccessibleForFree=false, or paywall markup.
const PAYWALL = /["']isAccessibleForFree["']\s*:\s*["']?false|class\s*=\s*["'][^"']*\b(paywall|meter(ed)?-?wall|regwall)|id\s*=\s*["'][^"']*paywall/i;
const BOILERPLATE = /(cookie|subscribe|subscription|sign up|newsletter|all rights reserved|©|copyright|advertisement|click here|follow us|share this|read more|related:|terms of (use|service)|privacy policy|enable javascript|support (our|independent) journalism|donate|this story has been updated|contributed to this report|email us at)/i;

/** The paragraphs of the article body, best effort, without dependencies. */
function paragraphs(html) {
  const h = html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|form|iframe|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|header|footer|aside|figure|figcaption)\b[\s\S]*?<\/\1>/gi, ' ');
  const page = paragraphsIn(h);
  // Prefer the <article> element (the largest one) when it holds most of the page's text; some pages use
  // <article> for a sidebar or a related-story card instead, and then the whole page is the better source.
  const arts = [...h.matchAll(/<article\b[\s\S]*?<\/article>/gi)].map((m) => m[0]).sort((a, b) => b.length - a.length);
  if (arts.length && arts[0].length > 1500) {
    const inArt = paragraphsIn(arts[0]);
    const len = (ps) => ps.join(' ').length;
    if (len(inArt) >= 0.5 * len(page)) return inArt;
  }
  return page;
}

function paragraphsIn(h) {
  const out = [];
  for (const m of h.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const t = tidy(cleanText(m[1]));
    if (t.length < 60 || t.length > 1500) continue;
    if (t.length < 300 && BOILERPLATE.test(t)) continue; // a long paragraph that mentions "subscribe" once is still the story
    if (!/[.!?]["'”’)]?$/.test(t)) continue; // captions and fragments rarely end like a sentence
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

const ABBR = /\b(?:Mr|Mrs|Ms|Dr|Gov|Sen|Rep|Gen|Lt|Col|Sgt|St|Jr|Sr|Inc|Co|Corp|Ltd|vs|No|U\.S|U\.N|a\.m|p\.m|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec)\.$/;

function sentences(text) {
  const parts = text.match(/[^.!?]+(?:[.!?]+["'”’)]*|$)/g) || [];
  const out = [];
  let buf = '';
  for (const p of parts) {
    buf += p;
    const t = buf.trim();
    if (ABBR.test(t) || /(^|[\s(.])[a-zA-Z]\.$/.test(t)) continue; // "U.S.", "4 p.m." or an initial, not a sentence end
    if (t) out.push(t);
    buf = '';
  }
  if (buf.trim()) out.push(buf.trim());
  return out.filter((s) => s.length >= 40 && s.length <= 400);
}

const STOP = new Set(('a an and are as at be been but by for from had has have he her his i in is it its of on or our said say says she that ' +
  'the their them they this to was we were what when which who will with would you about after also more than into over not no').split(' '));
const words = (s) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length > 2 && !STOP.has(w));

/** Pick 3-5 sentences that cover the article: frequent words, headline words, and an early-position bonus. Kept in article order. */
function summarize(text, title, want = 4) {
  const sents = sentences(text).filter((s) => !BOILERPLATE.test(s));
  if (sents.length <= 3) return sents;
  const freq = new Map();
  for (const s of sents) for (const w of new Set(words(s))) freq.set(w, (freq.get(w) || 0) + 1);
  const titleWords = new Set(words(title || ''));
  const scored = sents.map((s, i) => {
    const ws = words(s);
    if (!ws.length) return { s, i, score: -1 };
    const f = ws.reduce((n, w) => n + Math.log(1 + (freq.get(w) || 0)), 0) / Math.sqrt(ws.length);
    const t = ws.filter((w) => titleWords.has(w)).length * 0.6;
    const pos = i === 0 ? 1.5 : i < 3 ? 0.8 : i < 8 ? 0.3 : 0;
    const quote = /^["“]/.test(s) ? -0.4 : 0; // a bare quote out of context reads badly
    return { s, i, score: f + t + pos + quote };
  });
  const n = Math.max(3, Math.min(5, want, sents.length));
  const picked = [];
  for (const c of scored.slice().sort((a, b) => b.score - a.score)) {
    // skip near-duplicates of what is already picked
    const cw = new Set(words(c.s));
    if (picked.some((p) => { const pw = words(p.s); return pw.filter((w) => cw.has(w)).length / Math.max(1, Math.min(pw.length, cw.size)) > 0.7; })) continue;
    picked.push(c);
    if (picked.length >= n) break;
  }
  return picked.sort((a, b) => a.i - b.i).map((p) => p.s);
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

// ---- step 1: identify the exact article ----------------------------------------------------

// Links that only redirect inside a browser. Watchtower doesn't fetch them: there is nothing to read, and
// Google rate-limits automated requests (which would also block Watchtower's searches).
const BROWSER_ONLY = /^https?:\/\/news\.google\.com\//i;

const ARTICLE_TYPE = /(Article|BlogPosting|Report|LiveBlogPosting)$/;

/** What the page says about itself: its own address, the publisher credit, and whether it calls itself an article. */
function articleMeta(html, pageUrl) {
  const abs = (u) => { try { const x = new URL(decodeEntities(u), pageUrl); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
  const canonTag = (html.match(/<link\b[^>]*rel\s*=\s*["']?canonical["']?[^>]*>/i) || [])[0] || '';
  let canonical = abs((canonTag.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1] || '') || abs(metaContent(html, ['og:url']));
  let publisher = metaContent(html, ['og:site_name', 'application-name']);
  let published = Date.parse(metaContent(html, ['article:published_time', 'og:article:published_time', 'date'])) || null;
  let isArticle = /^article$/i.test(metaContent(html, ['og:type']));
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (x) => {
        if (!x || typeof x !== 'object') return;
        if (Array.isArray(x)) return x.forEach(walk);
        const types = [].concat(x['@type'] || []);
        if (types.some((t) => ARTICLE_TYPE.test(String(t)))) {
          isArticle = true;
          const main = typeof x.mainEntityOfPage === 'string' ? x.mainEntityOfPage : x.mainEntityOfPage && x.mainEntityOfPage['@id'];
          if (!canonical) canonical = abs(x.url || main || '');
          if (!publisher && x.publisher) publisher = cleanText([].concat(x.publisher)[0].name || '');
          if (!published && x.datePublished) published = Date.parse(x.datePublished) || null;
        }
        if (x['@graph']) walk(x['@graph']);
      };
      walk(JSON.parse(m[1].trim()));
    } catch { /* ignore broken JSON-LD */ }
  }
  const any = !!(canonical || publisher || isArticle || metaContent(html, ['og:title', 'og:description']));
  return { canonical, publisher, published, isArticle, any };
}

let ownFeeds = () => { try { return require('./feeds').getSources(); } catch { return []; } };

/**
 * Find the article a link points to. Never throws.
 * Returns { status, articleUrl, page?, meta?, how, why?, checked? }:
 *   status 'confirmed'  the link (after redirects) opened a page, or its canonical address did
 *          'matched'    the link led nowhere readable, and the publisher's own copy was found by headline and date
 *          'unresolved' no article could be pinned down; articleUrl stays the original link
 *          'ambiguous'  more than one article could be it; articleUrl stays the original link
 */
async function identify(link, { title = '', publisher = '', home = '', time = null } = {}) {
  let page = null;
  let failed = null;
  if (!BROWSER_ONLY.test(link)) {
    try {
      page = await fetchPage(link);
    } catch (e) {
      failed = e;
    }
  }

  if (page) {
    const meta = articleMeta(page.html, page.url);
    const hops = normalizeUrl(page.url) === normalizeUrl(link) ? 'the link' : 'the link’s redirects';
    // An article page that names a different canonical address (a syndicated copy, an AMP page) is still the
    // same story; Watchtower reads the page it has and only moves to the canonical one if this page is empty.
    return { status: 'confirmed', articleUrl: page.url, page, meta, how: `followed ${hops} to ${hostOf(page.url)}` };
  }

  if (failed && !BROWSER_ONLY.test(link)) {
    // The link points at one specific page; it just couldn't be opened.
    return { status: 'confirmed', articleUrl: failed.url || link, page: null, failed, how: 'the link itself' };
  }

  // A link that leads to no page: look for the publisher's own copy by headline and date.
  const r = await findByHeadline({ title, publisher, home, time, ownFeeds: ownFeeds() });
  const why = 'Google News links only open the article inside a browser';
  if (r.status === 'matched') {
    try {
      const p = await fetchPage(r.url);
      return { status: 'matched', articleUrl: p.url, page: p, meta: articleMeta(p.html, p.url), how: r.how, source: r.source, checked: r.checked };
    } catch (e) {
      return { status: 'matched', articleUrl: r.url, page: null, failed: e, how: r.how, source: r.source, checked: r.checked };
    }
  }
  return { status: r.status === 'ambiguous' ? 'ambiguous' : 'unresolved', articleUrl: link, page: null, why, result: r, checked: r.checked };
}

function lookedNote(id, who) {
  const r = id.result || {};
  const checked = r.checked || [];
  const feeds = checked.filter((c) => c.kind === 'feed').length;
  const maps = checked.filter((c) => c.kind === 'sitemap').length;
  const parts = [feeds && `${feeds} ${feeds === 1 ? 'feed' : 'feeds'}`, maps && `${maps} news ${maps === 1 ? 'sitemap' : 'sitemaps'}`].filter(Boolean).join(' and ');
  if (r.status === 'ambiguous') return ` Watchtower found ${r.candidates.length} different articles on ${who}’s website that could match this headline, so it kept the original link.`;
  if (parts) return ` Watchtower checked ${who}’s own ${parts} for this headline and date and found no match.`;
  if (r.reason) return ` Watchtower couldn't look for it by headline: ${r.reason}.`;
  return '';
}

// ---- step 2: read it -----------------------------------------------------------------------

/** The one article extractor: the same rules for every page. */
function readPage(html, title) {
  const description = tidy(metaContent(html, ['og:description', 'description', 'twitter:description']));
  const pageTitle = metaContent(html, ['og:title', 'twitter:title']) || cleanText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  const ld = jsonLdBody(html);
  const paras = paragraphs(html);
  const bodyText = ld.length > paras.join(' ').length ? ld : paras.join(' ');
  const bodySents = sentences(bodyText);
  if (bodySents.length >= 4 && bodyText.length >= 600) {
    return { basis: 'article', pageTitle, sentences: summarize(bodyText, title || pageTitle), paragraphs: ld ? null : paras.length, words: bodyText.split(/\s+/).length };
  }
  // An excerpt is only shown when it is real text about the story: not the headline again, not a site slogan.
  const reliable = (s) => s.length >= 50 && titleKey(s) !== titleKey(title) && titleKey(s) !== titleKey(pageTitle) && !BOILERPLATE.test(s);
  const excerpt = [description, ...bodySents].filter((s) => s && reliable(s));
  const uniq = excerpt.filter((s, i) => excerpt.findIndex((x) => x.slice(0, 60) === s.slice(0, 60)) === i).slice(0, 3);
  if (uniq.length) {
    const why = PAYWALL.test(html) ? ' The rest may be behind a paywall.' : '';
    return { basis: 'excerpt', pageTitle, sentences: uniq, note: (description && uniq[0] === description ? "Only the publisher's short description was readable." : 'Only a few lines of the article were readable.') + why };
  }
  return { basis: 'headline', pageTitle, sentences: [], note: 'The page opened, but no article text could be found in it (it may need JavaScript or a subscription).' };
}

const RANK = { article: 2, excerpt: 1, headline: 0 };

/**
 * Build a preview. Never throws: when the article can't be found or read, the preview says which, and keeps
 * the best link Watchtower has for "Read original article".
 * basis: 'article' (3-5 sentences from the article), 'excerpt' (a reliable short description or a few lines), 'headline'.
 * miss:  null for a full preview, else 'identify' (couldn't tell which article it is) or 'read' (found it, couldn't read its text).
 */
async function buildPreview(url, meta = {}) {
  const { title = '', publisher = '' } = meta;
  const id = await identify(url, meta);
  let read;
  let { page, articleUrl } = id;
  if (page) {
    read = readPage(page.html, title);
    // An empty page that names its canonical article elsewhere (a shell or redirect page): read that one instead.
    const canon = id.meta && id.meta.canonical;
    if (read.basis !== 'article' && canon && normalizeUrl(canon) !== normalizeUrl(page.url)) {
      try {
        const p2 = await fetchPage(canon);
        const r2 = readPage(p2.html, title);
        if (RANK[r2.basis] > RANK[read.basis]) {
          read = r2; page = p2; articleUrl = p2.url;
          id.meta = articleMeta(p2.html, p2.url);
          id.how += ', then its canonical address';
        }
      } catch { /* keep what we have */ }
    }
  } else if (id.failed) {
    read = { basis: 'headline', sentences: [], note: `Watchtower couldn't open the article (${id.failed.message}).` };
  } else {
    read = { basis: 'headline', sentences: [], note: `${id.why}, so Watchtower couldn't tell which article this is.` + lookedNote(id, publisher || hostOf(meta.home) || 'the publisher') };
  }

  const found = id.status === 'confirmed' || id.status === 'matched';
  if (found && read.basis === 'headline' && page) read.note = 'Watchtower found the article, but ' + read.note.replace(/^The page opened, but /, '');
  const credit = (id.meta && id.meta.publisher) || '';
  return {
    url,
    articleUrl,
    finalUrl: articleUrl,
    title,
    publisher: publisher || credit || hostOf(articleUrl),
    pageTitle: read.pageTitle || '',
    basis: read.basis,
    sentences: read.sentences,
    ...(read.words ? { words: read.words, paragraphs: read.paragraphs } : {}),
    note: read.note || '',
    identified: { status: id.status, how: id.how || null },
    miss: read.basis === 'article' ? null : found ? 'read' : 'identify',
    ...(id.status === 'matched' ? { resolved: { url: articleUrl, source: id.source, how: id.how } } : {}),
  };
}

const cache = new Map(); // url -> { at, value, inflight }

async function getPreview(url, meta = {}) {
  // Google links resolve differently depending on the publisher homepage, so it is part of the key.
  const key = url + '|' + (meta.home || '');
  const hit = cache.get(key);
  if (hit && hit.inflight) return hit.inflight;
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const p = buildPreview(url, meta).then((value) => {
    cache.set(key, { at: Date.now(), value });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return value;
  });
  cache.set(key, { at: 0, inflight: p });
  return p;
}

/** Shared by the local server and the Vercel function. */
async function handlePreview(searchParams) {
  const url = searchParams.get('url') || '';
  let parsed;
  try { parsed = new URL(url); } catch { return { status: 400, body: { error: 'Add a story link, like ?url=https://…' } }; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { status: 400, body: { error: 'Only http(s) links can be previewed.' } };
  const title = (searchParams.get('title') || '').slice(0, 300);
  const publisher = (searchParams.get('publisher') || '').slice(0, 120);
  const homeRaw = (searchParams.get('home') || '').slice(0, 300);
  const time = Number(searchParams.get('time')) || null;
  const home = /^https?:\/\//i.test(homeRaw) ? homeRaw : '';
  return { status: 200, body: await getPreview(parsed.href, { title, publisher, home, time }) };
}

function _resetCacheForTests() { cache.clear(); require('./resolve')._resetCacheForTests(); }

module.exports = { handlePreview, getPreview, buildPreview, identify, readPage, articleMeta, summarize, sentences, paragraphs, isPrivateIp, _resetCacheForTests };
