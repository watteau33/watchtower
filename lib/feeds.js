'use strict';
const crypto = require('node:crypto');
const { parseFeed } = require('./parse');
const WT = require('../public/core.js'); // shared link/headline de-duplication

const DEFAULT_SOURCES = [
  {
    id: 'drudge',
    name: 'Drudge Report',
    home: 'https://www.drudgereport.com/',
    // Official RSS first; the front page itself is the fallback.
    urls: ['https://feedpress.me/drudgereportfeed', 'https://www.drudgereport.com/'],
    limit: 60,
  },
  {
    id: 'npr',
    name: 'NPR',
    home: 'https://www.npr.org/',
    urls: ['https://feeds.npr.org/1001/rss.xml'],
    limit: 40,
  },
  {
    id: 'pbs',
    name: 'PBS NewsHour',
    home: 'https://www.pbs.org/newshour/',
    urls: ['https://www.pbs.org/newshour/feeds/rss/headlines'],
    limit: 40,
  },
  {
    id: 'google',
    name: 'Google News',
    home: 'https://news.google.com/',
    urls: ['https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en'],
    limit: 40,
  },
];

const FETCH_TIMEOUT_MS = 8000;
const MAX_BYTES = 3 * 1024 * 1024;
const MIN_REFRESH_MS = 15 * 1000; // manual refresh can't hammer the sources
const STALE_KEEP_MS = 60 * 60 * 1000; // keep last good copy for an hour if a source fails

function getSources() {
  if (process.env.WATCHTOWER_SOURCES) {
    try {
      const s = JSON.parse(process.env.WATCHTOWER_SOURCES);
      if (Array.isArray(s) && s.length) return s;
    } catch { /* fall through to defaults */ }
  }
  return DEFAULT_SOURCES;
}

function ttl() {
  const n = Number(process.env.WATCHTOWER_TTL_MS);
  return Number.isFinite(n) && n >= 0 ? n : 5 * 60 * 1000;
}

/**
 * Retry-After is either a number of seconds or an HTTP date. Returns milliseconds to wait,
 * or null when the header is missing or unreadable.
 */
function parseRetryAfter(raw, now) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

async function fetchText(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'user-agent': 'Watchtower/0.1 (personal news reader)',
        accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5',
      },
    });
    if (!res.ok) {
      const raw = res.headers.get('retry-after');
      const err = new Error(`HTTP ${res.status}` + (raw ? ` (Retry-After: ${raw})` : ''));
      err.status = res.status;
      err.retryAfterMs = parseRetryAfter(raw, Date.now());
      throw err;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('response too large');
    return buf.toString('utf8');
  } catch (e) {
    if (e.status) throw e;
    if (e.name === 'AbortError') throw new Error(`timed out after ${FETCH_TIMEOUT_MS / 1000}s`);
    const cause = e.cause && (e.cause.code || e.cause.message);
    throw new Error(cause ? `${e.message} (${cause})` : e.message);
  } finally {
    clearTimeout(timer);
  }
}

async function loadSource(src) {
  let lastErr = 'no URLs configured';
  for (const url of src.urls) {
    try {
      const text = await fetchText(url);
      const items = parseFeed(text, url).slice(0, src.limit || 50);
      if (items.length) return { items };
      lastErr = 'feed had no readable headlines';
    } catch (e) {
      lastErr = e.message;
    }
  }
  return { error: lastErr };
}

// id -> { items, fetchedAt, attemptedAt, error, inflight }
const cache = new Map();

async function refreshSource(src) {
  const prev = cache.get(src.id) || {};
  const attemptedAt = Date.now();
  const r = await loadSource(src);
  if (r.items) {
    cache.set(src.id, { items: r.items, fetchedAt: attemptedAt, attemptedAt, error: null });
  } else {
    const keep = prev.items && attemptedAt - prev.fetchedAt < STALE_KEEP_MS;
    cache.set(src.id, {
      items: keep ? prev.items : [],
      fetchedAt: keep ? prev.fetchedAt : null,
      attemptedAt,
      error: r.error,
    });
  }
  return cache.get(src.id);
}

async function getSource(src, force) {
  const entry = cache.get(src.id);
  if (entry && entry.inflight) return entry.inflight;
  const age = entry ? Date.now() - entry.attemptedAt : Infinity;
  const fresh = entry && !entry.inflight && age < (force ? MIN_REFRESH_MS : ttl());
  if (fresh) return entry;
  const p = refreshSource(src).finally(() => {
    const e = cache.get(src.id);
    if (e) delete e.inflight;
  });
  cache.set(src.id, { ...(entry || { items: [], fetchedAt: null, attemptedAt: 0, error: null }), inflight: p });
  return p;
}

/**
 * Google News titles end in " - Publisher". Split that off so the publisher can be the label.
 * The feed's <source> name is exact (some publishers contain " - " themselves); the last " - " is the fallback.
 */
function splitPublisher(title, publisher) {
  if (publisher && title.endsWith(' - ' + publisher) && title.length > publisher.length + 6) {
    return { title: title.slice(0, -(publisher.length + 3)).trim(), publisher };
  }
  const i = title.lastIndexOf(' - ');
  if (i < 10 || i > title.length - 3) return { title, publisher: publisher || null };
  return { title: title.slice(0, i).trim(), publisher: title.slice(i + 3).trim() };
}

function idFor(url) {
  return crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
}

/**
 * Fetch every source independently. One failing source never affects the others:
 * it is reported with status "down" (or "stale" if an older copy is still shown).
 */
async function getHeadlines({ force = false } = {}) {
  const sources = getSources();
  const now = Date.now();
  const results = await Promise.all(
    sources.map((src) => getSource(src, force).catch((e) => ({ items: [], fetchedAt: null, error: e.message }))),
  );

  // Build each source's list, then drop repeats. Sources are in priority order, so when the same
  // link or headline shows up twice, the earlier source keeps it.
  const known = new Set();
  let duplicatesRemoved = 0;
  const items = [];
  const status = sources.map((src, i) => {
    const r = results[i];
    const mapped = r.items.map((it, rank) => {
      // Never trust a future timestamp; undated items stay null (the client handles them).
      const time = it.time == null ? null : Math.min(it.time, now);
      const g = src.id === 'google' ? splitPublisher(it.title, it.publisher) : { title: it.title, publisher: null };
      return {
        id: idFor(it.url),
        source: src.id,
        sourceName: g.publisher || src.name,
        ...(it.publisherUrl ? { publisherUrl: it.publisherUrl } : {}),
        title: g.title,
        url: it.url,
        time,
        rank,
      };
    });
    const kept = WT.dedupe(mapped, known);
    duplicatesRemoved += mapped.length - kept.length;
    items.push(...kept);
    return {
      id: src.id,
      name: src.name,
      home: src.home,
      status: r.error ? (kept.length ? 'stale' : 'down') : 'ok',
      error: r.error || null,
      count: kept.length,
      fetchedAt: r.fetchedAt,
    };
  });

  return { generatedAt: now, sources: status, duplicatesRemoved, items };
}

function _resetCacheForTests() {
  cache.clear();
}

module.exports = { splitPublisher, idFor, fetchText, parseRetryAfter, ttl, MIN_REFRESH_MS, STALE_KEEP_MS, getHeadlines, getSources, DEFAULT_SOURCES, _resetCacheForTests };
