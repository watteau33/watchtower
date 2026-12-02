'use strict';
// Dependency-free parsing for RSS 2.0, RSS 1.0 (RDF), Atom, and a plain-HTML
// link fallback (used for the Drudge Report front page).

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201D', ldquo: '\u201C',
  mdash: '\u2014', ndash: '\u2013', hellip: '\u2026',
  szlig: 'ß', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø', euro: '€', pound: '£', copy: '©', reg: '®', trade: '™', deg: '°', middot: '·', bull: '•',
};
// Accented letters (&eacute; &Ntilde; &uuml; …): some feeds write them as named entities.
const MARKS = { grave: '\u0300', acute: '\u0301', circ: '\u0302', tilde: '\u0303', uml: '\u0308', ring: '\u030A', cedil: '\u0327' };
for (const [name, mark] of Object.entries(MARKS)) {
  for (const ch of 'aeiouycnAEIOUYCN') {
    const v = (ch + mark).normalize('NFC');
    if (v.length === 1) ENTITIES[ch + name] = v;
  }
}

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    const v = ENTITIES[e] !== undefined ? ENTITIES[e] : ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** Turn a raw XML/HTML text fragment into clean single-line plain text. */
function cleanText(raw) {
  if (raw == null) return '';
  let t = String(raw).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  t = decodeEntities(t);
  t = t.replace(/<\/?[a-z][^>]*>/gi, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

/** Return an absolute http(s) URL or null. */
function safeUrl(u, base) {
  if (!u) return null;
  try {
    const url = new URL(decodeEntities(String(u)).trim(), base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function tagContent(block, name) {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}

function linkOf(block) {
  // RSS: <link>url</link>   Atom: <link rel="alternate" href="url"/>
  const text = cleanText(tagContent(block, 'link'));
  if (text) return text;
  const links = [...block.matchAll(/<link\b([^>]*)>/gi)].map((m) => m[1]);
  const alt = links.find((a) => /rel=["']alternate["']/i.test(a)) || links.find((a) => !/rel=/i.test(a)) || links[0];
  if (alt) {
    const h = alt.match(/href=["']([^"']+)["']/i);
    if (h) return h[1];
  }
  const guid = cleanText(tagContent(block, 'guid'));
  return /^https?:/i.test(guid) ? guid : '';
}

function parseDate(raw) {
  const s = cleanText(raw);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function parseXmlFeed(xml, baseUrl) {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  const out = [];
  for (const b of blocks) {
    const title = cleanText(tagContent(b, 'title'));
    const url = safeUrl(linkOf(b), baseUrl);
    if (!title || !url) continue;
    const time =
      parseDate(tagContent(b, 'pubDate')) ??
      parseDate(tagContent(b, 'dc:date')) ??
      parseDate(tagContent(b, 'published')) ??
      parseDate(tagContent(b, 'updated'));
    const publisher = cleanText(tagContent(b, 'source'));
    // Google News: <source url="https://www.theguardian.com">The Guardian</source> is the publisher's homepage
    const srcTag = b.match(/<source\b[^>]*\burl=["']([^"']+)["']/i);
    const publisherUrl = srcTag ? safeUrl(srcTag[1]) : null;
    const item = { title, url, time };
    if (publisher) item.publisher = publisher;
    if (publisherUrl) item.publisherUrl = publisherUrl;
    out.push(item);
  }
  return out;
}

// Links that are chrome rather than stories on a front page.
const NOISE = /^(drudge report|drudge|home|search|about|contact|privacy|terms|advertise|login|log in|sign in|subscribe|more|next|previous)$/i;

function parseHtmlLinks(html, baseUrl) {
  const base = new URL(baseUrl);
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const href = (m[1].match(/href=["']([^"']+)["']/i) || [])[1];
    const url = safeUrl(href, baseUrl);
    if (!url) continue;
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (host === base.hostname.replace(/^www\./, '')) continue; // internal navigation
    const title = cleanText(m[2]);
    if (title.length < 12 || NOISE.test(title)) continue;
    out.push({ title, url, time: null });
  }
  return out;
}

/** Parse any supported document into [{ title, url, time|null }], de-duplicated, in source order. */
function parseFeed(text, baseUrl) {
  const isXml = /<(rss|feed|rdf:RDF)[\s>]/i.test(text.slice(0, 2000));
  const items = isXml ? parseXmlFeed(text, baseUrl) : parseHtmlLinks(text, baseUrl);
  const seenUrl = new Set();
  const seenTitle = new Set();
  return items.filter((i) => {
    const t = i.title.toLowerCase();
    if (seenUrl.has(i.url) || seenTitle.has(t)) return false;
    seenUrl.add(i.url);
    seenTitle.add(t);
    return true;
  });
}

module.exports = { parseFeed, cleanText, safeUrl, decodeEntities };
