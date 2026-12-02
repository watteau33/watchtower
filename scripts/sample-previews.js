#!/usr/bin/env node
'use strict';
// How often previews work: run the preview pipeline on a sample of real headlines from all four feeds and count
// full previews, excerpts and headline-only results. For every miss, say whether Watchtower couldn't identify the
// article or couldn't read its text.
//
//   npm run check:previews            25 headlines (the default)
//   npm run check:previews -- 40      a bigger sample
//
// Headlines come from the running Watchtower (http://localhost:3000, or WATCHTOWER_URL) so this sends no extra
// request to Google; if it isn't running, the feeds are read once directly. Previews never fetch Google.
const { getHeadlines } = require('../lib/feeds');
const { buildPreview } = require('../lib/preview');

const SIZE = Math.max(4, Number(process.argv[2]) || 25);
const ORDER = ['drudge', 'npr', 'pbs', 'google'];
const MUST = [/tom.?s guide/i]; // regression stories, included whenever they are in the feed

async function headlines() {
  const base = process.env.WATCHTOWER_URL || 'http://localhost:3000';
  try {
    const r = await fetch(base + '/api/headlines', { signal: AbortSignal.timeout(15000) });
    if (r.ok) return { from: base, data: await r.json() };
  } catch { /* not running */ }
  return { from: 'the feeds directly', data: await getHeadlines() };
}

/** Where a redirect link goes, one hop, without reading the page (to find Drudge's MSN links). */
async function firstHop(url) {
  try {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Watchtower/0.1 (personal news reader)' } });
    return r.headers.get('location') || url;
  } catch { return url; }
}

/** An even spread: the same number from each feed, taken across each feed's whole list (not just its top). */
async function pick(items) {
  const by = Object.fromEntries(ORDER.map((id) => [id, items.filter((i) => i.source === id)]));
  const chosen = [];
  const take = (it) => { if (it && !chosen.includes(it)) chosen.push(it); };
  for (const it of items) if (MUST.some((re) => re.test(it.sourceName || ''))) take(it);
  // One Drudge link that ends at MSN, if there is one today.
  for (const it of by.drudge.slice(0, 40)) { if (/(^|\.)msn\.com\//.test((await firstHop(it.url)).replace(/^https?:\/\//, ''))) { take(it); break; } }
  // Equal quotas that add up to SIZE (25 → 7, 6, 6, 6); the regression stories count toward their feed's quota.
  const quota = ORDER.map((id, i) => Math.floor(SIZE / ORDER.length) + (i < SIZE % ORDER.length ? 1 : 0));
  for (const [i, id] of ORDER.entries()) {
    const list = by[id];
    const have = chosen.filter((c) => c.source === id).length;
    const want = Math.min(list.length, quota[i]) - have;
    const step = list.length / Math.max(1, want);
    for (let k = 0, got = 0; got < want && k < list.length * 2; k++) { const it = list[Math.floor(k * step) % list.length]; if (!chosen.includes(it)) { take(it); got++; } }
  }
  return chosen.slice(0, SIZE).sort((a, b) => ORDER.indexOf(a.source) - ORDER.indexOf(b.source));
}

async function pool(list, n, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); } }));
  return out;
}

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function main(log = console.log) {
  const { from, data } = await headlines();
  const sample = await pick(data.items);
  log(`Preview sample: ${sample.length} headlines from ${from} (${new Date().toISOString()})\n`);
  const t0 = Date.now();
  const rows = await pool(sample, 4, async (it) => {
    const t = Date.now();
    const p = await buildPreview(it.url, { title: it.title, publisher: it.source === 'drudge' ? '' : it.sourceName || '', home: it.publisherUrl || '', time: it.time });
    return { it, p, ms: Date.now() - t };
  });

  rows.forEach(({ it, p, ms }, i) => {
    const label = p.basis === 'article' ? 'FULL    ' : p.basis === 'excerpt' ? 'EXCERPT ' : 'HEADLINE';
    const why = p.miss === 'identify' ? 'miss: couldn’t identify the article' : p.miss === 'read' ? 'miss: couldn’t read its text' : '';
    log(`${String(i + 1).padStart(2)}. ${label} ${it.source.padEnd(6)} ${cut(p.publisher || it.sourceName || '', 22).padEnd(22)} ${cut(it.title, 64)}`);
    log(`      ${p.identified.status}: ${host(p.articleUrl)}${p.identified.how ? ' (' + p.identified.how + ')' : ''} · ${ms}ms`);
    if (why) log(`      ${why}. ${p.note}`);
  });

  const n = (f) => rows.filter(f).length;
  const full = n((r) => r.p.basis === 'article');
  const excerpt = n((r) => r.p.basis === 'excerpt');
  const headline = n((r) => r.p.basis === 'headline');
  const idMiss = n((r) => r.p.miss === 'identify');
  const readMiss = n((r) => r.p.miss === 'read');
  log('\nResults');
  log(`  Full preview (3-5 sentences): ${full} of ${rows.length}`);
  log(`  Excerpt only:                 ${excerpt}`);
  log(`  Headline only:                ${headline}`);
  log(`  Misses (excerpt or headline): ${idMiss + readMiss}: couldn’t identify the article ${idMiss}, couldn’t read its text ${readMiss}`);
  log('\nBy feed');
  for (const id of ORDER) {
    const mine = rows.filter((r) => r.it.source === id);
    if (!mine.length) continue;
    const c = (b) => mine.filter((r) => r.p.basis === b).length;
    const im = mine.filter((r) => r.p.miss === 'identify').length;
    const rm = mine.filter((r) => r.p.miss === 'read').length;
    log(`  ${id.padEnd(7)} ${mine.length} stories: ${c('article')} full, ${c('excerpt')} excerpt, ${c('headline')} headline only (identify misses ${im}, read misses ${rm})`);
  }
  const bigger = idMiss > readMiss ? 'finding the article' : readMiss > idMiss ? 'reading the page' : 'both equally';
  log(`\nBiggest remaining problem: ${bigger}. (${Math.round((Date.now() - t0) / 1000)}s)`);
  return { rows, full, excerpt, headline, idMiss, readMiss };
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { main, pick };
