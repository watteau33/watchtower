'use strict';
// Fresh-headline search through Google News, one query per topic.
const WT = require('../public/core.js');
const { parseFeed } = require('./parse');
const { fetchText, splitPublisher, idFor, getHeadlines, ttl, MIN_REFRESH_MS, STALE_KEEP_MS } = require('./feeds');

const MAX_TERMS = 8;
const MAX_ITEMS = 40;

function baseUrl() {
  return process.env.WATCHTOWER_SEARCH_URL || 'https://news.google.com/rss/search';
}

function feedUrl(term) {
  return baseUrl() + '?q=' + encodeURIComponent(WT.searchQuery(term)) + '&hl=en-US&gl=US&ceid=US:en';
}

// topic key -> { value, at, inflight }
const cache = new Map();

async function fetchTerm(term) {
  const text = await fetchText(feedUrl(term));
  const parsed = parseFeed(text, baseUrl());
  // A search with no stories is fine. Something that isn't a news feed at all (an error or consent page) is a failure.
  if (!parsed.length && !/<(rss|feed|rdf:RDF)[\s>]/i.test(text.slice(0, 2000))) throw new Error('Google News returned something other than a news feed');
  const now = Date.now();
  const mapped = parsed.map((it, rank) => {
    const g = splitPublisher(it.title, it.publisher);
    return {
      id: idFor(it.url),
      source: 'google',
      sourceName: g.publisher || 'Google News',
      publisherUrl: it.publisherUrl || null,
      title: g.title,
      url: it.url,
      time: it.time == null ? null : Math.min(it.time, now),
      rank,
    };
  });
  // Google's search ignores capitals, so a ticker search also returns spy stories; keep only real matches.
  const kept = WT.tickerOf(term) ? mapped.filter((it) => WT.matches(term, it.title)) : mapped;
  return WT.dedupe(kept).slice(0, MAX_ITEMS);
}

// Google rate-limits the search endpoint as a whole, so one HTTP 429 pauses every search term.
// Retry-After is honored when Google sends it; otherwise the wait starts at a minute and doubles.
const BACKOFF_START_MS = 60 * 1000;
const BACKOFF_MAX_MS = 15 * 60 * 1000;
const RETRY_AFTER_MAX_MS = 60 * 60 * 1000;
const limit = { until: 0, strikes: 0, error: null };

function isRateLimit(err) {
  return !!err && (err.status === 429 || (err.status === 503 && err.retryAfterMs != null));
}

function noteRateLimit(err, now) {
  if (now >= limit.until) limit.strikes++; // several terms failing at once count as one strike
  const wait = err.retryAfterMs != null
    ? Math.min(Math.max(err.retryAfterMs, 1000), RETRY_AFTER_MAX_MS)
    : Math.min(BACKOFF_START_MS * 2 ** (limit.strikes - 1), BACKOFF_MAX_MS);
  limit.until = Math.max(limit.until, now + wait);
  limit.error = err.message;
}

/** When searches may run again (ms timestamp), or null if they can run now. */
function rateLimitedUntil(now = Date.now()) {
  return now < limit.until ? limit.until : null;
}

async function searchOne(term, force) {
  const key = WT.topicKey(term);
  const e = cache.get(key);
  if (e && e.inflight) return e.inflight;
  const now = Date.now();
  const maxAge = force ? MIN_REFRESH_MS : ttl();
  // A rate-limited result stands until its retry time, even on a forced refresh.
  if (e && e.value && (e.value.rateLimited ? now < e.value.retryAt : now - e.at < maxAge)) return e.value;

  const base = { term, query: WT.searchQuery(term), variants: WT.queryVariants(term) };
  // The last good results, kept for up to an hour while searches fail
  const prev = e && e.value && e.value.items.length && e.value.fetchedAt && now - e.value.fetchedAt < STALE_KEEP_MS ? e.value : null;
  const failed = (at, error, extra) => {
    const value = { ...base, ok: false, error, rateLimited: false, retryAt: null, ...extra, fetchedAt: prev ? prev.fetchedAt : null, items: prev ? prev.items : [] };
    cache.set(key, { value, at });
    return value;
  };

  // Still waiting out a rate limit: send nothing to Google
  if (now < limit.until) {
    return failed(now, 'not sent: waiting out a Google News rate limit (' + limit.error + ')', { rateLimited: true, retryAt: limit.until });
  }

  const p = (async () => {
    const at = Date.now();
    try {
      const items = await fetchTerm(term);
      limit.strikes = 0;
      const value = { ...base, ok: true, error: null, rateLimited: false, retryAt: null, fetchedAt: at, items };
      cache.set(key, { value, at });
      return value;
    } catch (err) {
      if (isRateLimit(err)) {
        noteRateLimit(err, Date.now());
        return failed(at, err.message, { rateLimited: true, retryAt: limit.until });
      }
      return failed(at, err.message);
    }
  })();
  cache.set(key, { ...(e || {}), inflight: p });
  p.finally(() => { const c = cache.get(key); if (c) delete c.inflight; });
  return p;
}

/**
 * Search several topics. Each topic succeeds or fails on its own. Every story is marked isNew
 * when it is not already in the main feed (compared by link and by headline).
 */
async function searchNews(inputTerms, { force = false } = {}) {
  const terms = WT.parseTerms(inputTerms.join(',')).slice(0, MAX_TERMS);
  const main = await getHeadlines({ force: false }).catch(() => null);
  const known = new Set();
  if (main) main.items.forEach((it) => WT.itemKeys(it).forEach((k) => known.add(k)));
  const results = await Promise.all(terms.map((t) => searchOne(t, force)));
  return {
    generatedAt: Date.now(),
    mainFeedChecked: !!main,
    rateLimitedUntil: rateLimitedUntil(),
    results: results.map((r) => {
      const items = r.items.map((it) => ({ ...it, isNew: !WT.itemKeys(it).some((k) => known.has(k)) }));
      return { ...r, count: items.length, newCount: items.filter((i) => i.isNew).length, items };
    }),
  };
}

/** Shared by the local server and the Vercel function. */
async function handleSearch(searchParams) {
  const raw = searchParams.getAll('q').filter((q) => q && q.length <= 200);
  const terms = WT.parseTerms(raw.join(','));
  if (!terms.length) return { status: 400, body: { error: 'Add a search, like ?q=Ukraine' } };
  try {
    return { status: 200, body: await searchNews(terms, { force: searchParams.get('refresh') === '1' }) };
  } catch (e) {
    return { status: 500, body: { error: 'Could not run the search.' } };
  }
}

function _resetCacheForTests() {
  cache.clear();
  Object.assign(limit, { until: 0, strikes: 0, error: null });
}

module.exports = { searchNews, handleSearch, feedUrl, rateLimitedUntil, _resetCacheForTests };
