'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFeed } = require('../../lib/parse');

test('RSS: CDATA, entities, dates, dedupe', () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
  <item><title><![CDATA[Senate &amp; House talk &quot;deal&quot;]]></title><link>https://ex.com/a</link><pubDate>Wed, 25 Nov 2026 12:00:00 GMT</pubDate></item>
  <item><title>Second story</title><link>https://ex.com/b</link></item>
  <item><title>Second story</title><link>https://ex.com/c</link></item>
  <item><title>Dup url</title><link>https://ex.com/a</link></item>
  <item><title>Bad link</title><link>javascript:alert(1)</link></item>
  </channel></rss>`;
  const items = parseFeed(xml, 'https://ex.com/feed');
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Senate & House talk "deal"');
  assert.equal(items[0].time, Date.parse('2026-11-25T12:00:00Z'));
  assert.equal(items[1].time, null);
});

test('Atom links and dates', () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Hello</title>
  <link rel="alternate" href="https://ex.com/x"/><updated>2026-11-25T10:00:00Z</updated></entry></feed>`;
  const [it] = parseFeed(xml, 'https://ex.com/');
  assert.equal(it.url, 'https://ex.com/x');
  assert.equal(it.time, Date.parse('2026-11-25T10:00:00Z'));
});

test('HTML fallback keeps external story links only', () => {
  const html = `<a href="/about">About this site and more</a>
  <a href="https://www.drudgereport.com/x">Internal page link long</a>
  <a href="https://news.example.org/story1">BIG STORY BREAKS TONIGHT</a>
  <a href="https://news.example.org/s2">short</a>`;
  const items = parseFeed(html, 'https://www.drudgereport.com/');
  assert.deepEqual(items.map((i) => i.url), ['https://news.example.org/story1']);
});

test('real Google News search feed: publisher split, redirect links, dates', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { splitPublisher } = require('../../lib/feeds');
  const xml = fs.readFileSync(path.join(__dirname, '../fixtures/google-news-real-sample.xml'), 'utf8');
  const items = parseFeed(xml, 'https://news.google.com/rss/search');
  assert.equal(items.length, 3);
  assert.match(items[0].url, /^https:\/\/news\.google\.com\/rss\/articles\/CBMi/);
  assert.equal(items[0].time, Date.parse('2026-11-25T00:33:24Z'));
  const split = items.map((i) => splitPublisher(i.title, i.publisher));
  assert.deepEqual(split.map((s) => s.publisher), ['Federal News Network', 'Reuters', 'ABC News - Breaking News, Latest News and Videos']);
  assert.equal(split[0].title, 'An unclassified CIA system was breached in a cyberattack, AP source says');
  assert.equal(split[2].title, 'USDA hit with cyberattack: Sources'); // a publisher name with its own " - "
});

test('accented letters written as named entities are decoded (PBS writes "G&eacute;rard")', () => {
  const { decodeEntities } = require('../../lib/parse');
  assert.equal(decodeEntities('G&eacute;rard Depardieu, &Eacute;mile, Pe&ntilde;a, M&uuml;ller'), 'Gérard Depardieu, Émile, Peña, Müller');
});
