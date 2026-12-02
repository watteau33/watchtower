'use strict';
// Prices for the scrolling ticker. Each entry is one instrument the user can put on the ticker:
//   - any stock or fund symbol ("SPY", "AAPL"): Yahoo Finance's public chart data, about 15 minutes delayed for US stocks
//   - "gold": COMEX gold futures (GC=F) from the same source, US dollars per troy ounce
//   - "oil": WTI crude futures (CL=F), dollars per barrel
//   - "gas": the US average retail price of regular unleaded, from the US Energy Information Administration,
//     published weekly (Mondays). It is a pump price, not a futures price.
// Yahoo's chart endpoint is free and needs no account but is unofficial, so it can change or refuse requests.
// Every price says when it is from, and a failing source keeps its last good price (marked stale) for a day.
const { fetchText } = require('./feeds');

const MARKET_CACHE_MS = 5 * 60 * 1000;
const GAS_CACHE_MS = 6 * 60 * 60 * 1000;
const STALE_KEEP_MS = 24 * 60 * 60 * 1000;
const MAX_SYMBOLS = 10;
const DEFAULT = ['SPY', 'gold', 'gas'];

const NAMED = {
  gold: { label: 'GOLD', yahoo: 'GC=F', unit: '/oz', note: 'COMEX gold futures' },
  oil: { label: 'OIL', yahoo: 'CL=F', unit: '/bbl', note: 'WTI crude futures' },
  silver: { label: 'SILVER', yahoo: 'SI=F', unit: '/oz', note: 'COMEX silver futures' },
  bitcoin: { label: 'BTC', yahoo: 'BTC-USD', unit: '', note: 'Bitcoin in US dollars' },
  gas: { label: 'GAS', eia: true, unit: '/gal', note: 'US average, regular unleaded, weekly (EIA)' },
};

/** "SPY" / "gold" / "$aapl" -> a known instrument, or null for anything that isn't a name or a plausible symbol. */
function instrument(raw) {
  const s = String(raw || '').trim().replace(/^\$/, '');
  const named = NAMED[s.toLowerCase()];
  if (named) return { id: s.toLowerCase(), ...named };
  if (/^[A-Za-z]{1,5}([.-][A-Za-z]{1,2})?$/.test(s)) {
    const sym = s.toUpperCase();
    return { id: sym, label: sym, yahoo: sym, unit: '', note: 'stock or fund price, about 15 minutes delayed' };
  }
  return null;
}

/** The chart response's latest price and the change from the previous close. */
function parseYahoo(json) {
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  const m = r && r.meta;
  if (!m || typeof m.regularMarketPrice !== 'number') throw new Error((json && json.chart && json.chart.error && json.chart.error.description) || 'no price in the response');
  const prev = typeof m.chartPreviousClose === 'number' ? m.chartPreviousClose : m.previousClose;
  const price = m.regularMarketPrice;
  const change = typeof prev === 'number' ? price - prev : null;
  return { price, change, changePct: change != null && prev ? (change / prev) * 100 : null, asOf: m.regularMarketTime ? m.regularMarketTime * 1000 : null, currency: m.currency || 'USD' };
}

/** The EIA weekly table: the last two weeks with a price give the price and the weekly change. */
function parseEia(html) {
  const rows = [];
  let year = null;
  const cells = String(html).matchAll(/<td class='(B6|B5|B3)'>([^<]*)/g);
  let date = null;
  for (const [, cls, rawText] of cells) {
    const t = rawText.replace(/&nbsp;/g, ' ').trim();
    if (cls === 'B6') { const m = t.match(/^(\d{4})-(\w{3})$/); if (m) year = Number(m[1]); }
    else if (cls === 'B5') date = /^\d{2}\/\d{2}$/.test(t) && year ? `${year}-${t.slice(0, 2)}-${t.slice(3)}` : null;
    else if (cls === 'B3' && date && /^\d+\.\d+$/.test(t)) { rows.push({ date, price: Number(t) }); date = null; }
  }
  if (!rows.length) throw new Error('no weekly prices in the EIA table');
  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const change = prev ? last.price - prev.price : null;
  return { price: last.price, change, changePct: prev ? (change / prev.price) * 100 : null, asOf: Date.parse(last.date + 'T12:00:00Z'), currency: 'USD', period: 'week' };
}

async function fetchQuote(inst) {
  if (inst.eia) return parseEia(await fetchText('https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=EMM_EPMR_PTE_NUS_DPG&f=W'));
  let text;
  try {
    text = await fetchText(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(inst.yahoo)}?range=1d&interval=1d`);
  } catch (e) {
    if (e.status === 404) throw new Error('no such symbol');
    throw e;
  }
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('the price service sent something other than prices'); }
  return parseYahoo(json);
}

const cache = new Map(); // id -> { at, value, good, inflight }

async function quote(inst) {
  const hit = cache.get(inst.id);
  const ttl = inst.eia ? GAS_CACHE_MS : MARKET_CACHE_MS;
  if (hit && hit.inflight) return hit.inflight;
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const base = { id: inst.id, label: inst.label, unit: inst.unit, note: inst.note };
  const p = (async () => {
    const at = Date.now();
    let value;
    try {
      value = { ...base, ok: true, stale: false, error: null, ...(await fetchQuote(inst)), fetchedAt: at };
      cache.set(inst.id, { at, value, good: value });
    } catch (e) {
      const good = hit && hit.good && at - hit.good.fetchedAt < STALE_KEEP_MS ? hit.good : null;
      value = good ? { ...good, stale: true, error: e.message } : { ...base, ok: false, stale: false, error: e.message, price: null };
      // try again sooner after a failure
      cache.set(inst.id, { at: at - ttl + Math.min(ttl, 60 * 1000), value, good: hit && hit.good });
    }
    return value;
  })();
  cache.set(inst.id, { ...(hit || {}), inflight: p });
  p.finally(() => { const c = cache.get(inst.id); if (c) delete c.inflight; });
  return p;
}

async function getTicker(list) {
  const seen = new Set();
  const insts = [];
  const unknown = [];
  for (const raw of list && list.length ? list : DEFAULT) {
    const inst = instrument(raw);
    if (!inst) { unknown.push(String(raw).slice(0, 20)); continue; }
    if (seen.has(inst.id)) continue;
    seen.add(inst.id);
    insts.push(inst);
    if (insts.length >= MAX_SYMBOLS) break;
  }
  return { generatedAt: Date.now(), items: await Promise.all(insts.map(quote)), unknown };
}

/** Shared by the local server and the Vercel function. ?s=SPY,gold,gas */
async function handleTicker(searchParams) {
  const raw = (searchParams.get('s') || '').split(',').map((x) => x.trim()).filter(Boolean);
  return { status: 200, body: await getTicker(raw) };
}

function _resetCacheForTests() { cache.clear(); }

module.exports = { handleTicker, getTicker, instrument, parseYahoo, parseEia, DEFAULT, NAMED, _resetCacheForTests };
