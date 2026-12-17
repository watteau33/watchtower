'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const WT = require('../../public/core.js');

const NOW = Date.parse('2026-11-25T14:00:00Z');
const mk = (id, title, hoursAgo, rank = 0) => ({ id, source: 'npr', sourceName: 'NPR', title, url: 'https://e.com/' + id, time: NOW - hoursAgo * 36e5, rank });
const prep = (items, p) => WT.withTimes(items, p, NOW);

test('matcher handles plurals, phrases and short words', () => {
  assert.ok(WT.matches('cyberattacks', 'Hospital hit by cyberattack'));
  assert.ok(WT.matches('Epstein files', 'New Epstein file released'));
  assert.ok(WT.matches('Ukraine', "Ukraine's army advances"));
  assert.ok(!WT.matches('AI', 'Airline strike ends'));
  assert.ok(WT.matches('AI', 'AI rules debated'));
});

test('follows lift matching stories above newer ones', () => {
  const p = WT.defaultPrefs();
  const items = [mk('a', 'Local weather outlook', 1), mk('b', 'Talks on Ukraine ceasefire', 6)];
  assert.equal(WT.rank(prep(items, p), p, NOW)[0].id, 'a');
  WT.addFollow(p, 'Ukraine');
  const r = WT.rank(prep(items, p), p, NOW);
  assert.equal(r[0].id, 'b');
  assert.deepEqual(r[0].reason, ['Ukraine']);
});

test('voting a story up/down shifts related stories, and toggling clears', () => {
  const p = WT.defaultPrefs();
  const items = [mk('a', 'Cyberattacks hit hospitals', 5), mk('b', 'Stocks edge higher', 4), mk('c', 'Cyberattacks target banks', 8)];
  WT.voteStory(p, items[0], -1);
  const r = WT.rank(prep(items, p), p, NOW).map((x) => x.id);
  assert.equal(r.at(-1), 'a');
  assert.ok(r.indexOf('c') > r.indexOf('b'), 'related story also demoted');
  WT.voteStory(p, items[0], -1); // toggle off
  assert.deepEqual(p.topicVotes, {});
  assert.deepEqual(p.storyVotes, {});
});

const hiddenIds = (p, items) => { const f = WT.lessFilter(p, NOW); return items.filter((i) => f(i)).map((i) => i.id); };

test('Less hides the story and its subject, and only lowers the people in it', () => {
  const p = WT.defaultPrefs();
  const items = [
    mk('a', 'Trump raises tariffs on steel', 1),
    mk('b', 'New tariff hits furniture makers', 1),
    mk('c', 'Trump visits Ohio factory', 1),
    mk('d', 'Orchestra opens its winter season', 9),
  ];
  WT.voteStory(p, items[0], -1, NOW);
  assert.deepEqual(hiddenIds(p, items), ['a', 'b']);
  assert.equal(WT.lessState('donaldtrump', p.learned.donaldtrump), 'lowered');
  assert.deepEqual(WT.rank(prep([items[2], items[3]], p), p, NOW).map((x) => x.id), ['d', 'c'], 'pushed under older news');
  WT.voteStory(p, items[2], -1, NOW); // a second Less on the same person hides them
  assert.deepEqual(hiddenIds(p, items), ['a', 'b', 'c']);
  WT.voteStory(p, items[2], -1, NOW);
  WT.voteStory(p, items[0], -1, NOW); // undo both
  assert.deepEqual(hiddenIds(p, items), []);
  assert.deepEqual(p.lessStories, []);
});

test('Less on a story with only broad names hides stories sharing two of them', () => {
  const p = WT.defaultPrefs();
  const items = [
    mk('a', 'Russia and Ukraine begin second day of prisoner swap', 1),
    mk('b', 'Ukraine drones reach deep into Russia', 1),
    mk('c', 'Russia expels two diplomats', 1),
  ];
  WT.voteStory(p, items[0], -1, NOW);
  assert.deepEqual(hiddenIds(p, items), ['a', 'b']);
  // a less common name is hidden ahead of the famous one beside it
  const q = WT.defaultPrefs();
  const g = [mk('d', 'What leaders expect from Trump at the G20 summit', 1), mk('e', 'Protests planned as the G20 opens', 1), mk('f', 'Trump signs a bill', 1)];
  WT.voteStory(q, g[0], -1, NOW);
  assert.deepEqual(hiddenIds(q, g), ['d', 'e']);
});

test('Less with no clear topic hides the same event from other sources, for a while', () => {
  const p = WT.defaultPrefs();
  const s = mk('a', 'Man finds his lost dog after three years in the wilderness', 1);
  const items = [s, mk('b', 'Lost dog found in wilderness after three years', 1), mk('c', 'Dog show crowns a new champion', 1)];
  WT.voteStory(p, s, -1, NOW);
  assert.deepEqual(hiddenIds(p, items), ['a', 'b']);
  const back = WT.sanitizePrefs(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(hiddenIds(back, items), ['a', 'b'], 'survives a reload');
  const later = WT.lessFilter(p, NOW + 30 * 24 * 36e5);
  assert.equal(later(items[1]), null);
});

test('Less votes cast before this version also hide their subject', () => {
  const p = WT.defaultPrefs();
  WT.voteStory(p, mk('old', 'Ransomware attack hits banks', 1), -1, NOW);
  delete p.lessStories;
  const back = WT.sanitizePrefs(p);
  assert.deepEqual(hiddenIds(back, [mk('n', 'Bank hackers strike again in data breach', 1)]), ['n']);
});

test('follows and Less', () => {
  const p = WT.defaultPrefs();
  WT.addFollow(p, 'Trump');
  const r = WT.voteStory(p, mk('a', 'Trump visits Ohio factory', 1), -1, NOW);
  assert.deepEqual(r.followed, ['Trump'], 'a follow is never hidden by accident');
  const other = mk('b', 'Trump signs a bill', 1);
  assert.deepEqual(hiddenIds(p, [other]), []);
  WT.voteTopic(p, 'Trump', -1); // voted down by hand in Topics
  assert.deepEqual(WT.activeFollows(p), [], 'no longer searched for');
  assert.deepEqual(hiddenIds(p, [other]), ['b']);
  // following something clears an earlier Less of it
  const q = WT.defaultPrefs();
  WT.voteStory(q, mk('c', 'New tariff hits furniture makers', 1), -1, NOW);
  WT.addFollow(q, 'tariffs');
  assert.deepEqual(hiddenIds(q, [mk('d', 'Tariffs on lumber doubled', 1)]), []);
});

const limited = (p, items, more = true) => { const m = WT.limitStories(prep(items, p), p, NOW, more); return items.filter((i) => m.has(i.id)).map((i) => i.id); };

test('More keeps a topic to its 3 newest stories from the last day', () => {
  const p = WT.defaultPrefs();
  WT.voteStory(p, mk('v', 'New tariff hits furniture makers', 30), 1, NOW);
  const items = [1, 2, 3, 4].map((h) => mk('t' + h, 'Tariffs rise on item ' + h, h)).concat(mk('old', 'Tariffs explained', 26), mk('x', 'Orchestra opens its season', 40));
  assert.deepEqual(limited(p, items), ['t4', 'old']);
  assert.deepEqual(limited(p, items, false), [], 'Latest is not limited by More');
});

test('follows are kept to 3 a day, and Less to 2 (then 1) from the last 3 days', () => {
  const p = WT.defaultPrefs();
  WT.addFollow(p, 'Ukraine');
  const uk = [1, 5, 9, 13, 30].map((h) => mk('u' + h, 'Ukraine update number ' + h, h));
  assert.deepEqual(limited(p, uk), ['u13', 'u30']);
  const q = WT.defaultPrefs();
  const g = [mk('g0', 'Crowds arrive as the G20 opens', 2), mk('g1', 'Leaders gather for the G20', 5), mk('g2', 'What the G20 means', 10), mk('g3', 'G20 security tightens', 20), mk('g4', 'G20 venue chosen', 80)];
  const names = WT.knownNames(g.map((i) => i.title));
  WT.voteStory(q, g[0], -1, NOW, names);
  assert.deepEqual(limited(q, g), ['g0', 'g3', 'g4'], 'the voted story goes; the 2 newest others stay');
  WT.voteStory(q, g[1], -1, NOW, names);
  assert.deepEqual(limited(q, g), ['g0', 'g1', 'g3', 'g4'], 'a second Less leaves only the newest');
});

test('Latest is strictly chronological', () => {
  const p = WT.defaultPrefs();
  WT.addFollow(p, 'Ukraine');
  const items = [mk('a', 'Ukraine talks', 9), mk('b', 'Other', 1), mk('c', 'More', 3)];
  assert.deepEqual(WT.latest(prep(items, p)).map((x) => x.id), ['b', 'c', 'a']);
});

test('undated stories use first-seen time and stay stable', () => {
  const p = WT.defaultPrefs();
  const u = { id: 'u', source: 'drudge', sourceName: 'Drudge Report', title: 'No date', url: 'https://e.com/u', time: null, rank: 0 };
  const first = WT.withTimes([u], p, NOW)[0];
  assert.equal(first.approx, true);
  const later = WT.withTimes([u], p, NOW + 5000)[0];
  assert.equal(later.t, NOW);
});

test('search requires every word', () => {
  const items = [mk('a', 'Ukraine peace talks', 1), mk('b', 'Peace prize announced', 1)];
  assert.deepEqual(WT.search(items, 'peace ukraine').map((i) => i.id), ['a']);
  assert.equal(WT.search(items, 'npr').length, 2);
});

test('sanitizePrefs rejects junk', () => {
  const p = WT.sanitizePrefs({ follows: ['x', 5, ''], topicVotes: { a: 99, b: 'z' }, storyVotes: { s: 3 }, view: 'nope' });
  assert.deepEqual(p.follows, ['x']);
  assert.deepEqual(p.topicVotes, { a: 5 });
  assert.deepEqual(p.storyVotes, {});
  assert.equal(p.view, 'foryou');
});

// ---- search, follows, equivalents, duplicates ---------------------------------

test('"cyber attack", "cyber attacks" and "cyberattacks" are the same topic', () => {
  const spellings = ['cyber attack', 'cyber attacks', 'cyberattacks', 'Cyber-Attacks'];
  assert.equal(new Set(spellings.map(WT.topicKey)).size, 1);
  const headlines = ['Hospital hit by cyberattack', 'Cyber attacks hit port operators', 'A cyber-attack on the grid', 'Cyberattacks rise again'];
  for (const f of spellings) for (const h of headlines) assert.ok(WT.matches(f, h), `${f} should match "${h}"`);
  for (const f of spellings) {
    assert.ok(!WT.matches(f, 'Cyber attackers arrested in raid'));
    assert.ok(!WT.matches(f, 'Cybersecurity bill passes Senate'));
  }
});

test('typing lead, bomb makes two separate follows', () => {
  const p = WT.defaultPrefs();
  assert.deepEqual(WT.parseTerms('lead, bomb'), ['lead', 'bomb']);
  const r = WT.addFollows(p, 'lead, bomb');
  assert.deepEqual(r.added, ['lead', 'bomb']);
  assert.deepEqual(p.follows, ['lead', 'bomb']);
  assert.ok(WT.matches('bomb', 'Bomb threat empties school') && WT.matches('bomb', 'Bombing suspect held'));
  assert.ok(WT.matches('lead', 'Lead found in city water'));
  assert.ok(!WT.matches('lead', 'Leader resigns'));
});

test('follows treat equivalent spellings as one and report duplicates', () => {
  const p = WT.defaultPrefs();
  assert.deepEqual(WT.addFollows(p, 'cyber attacks').added, ['cyber attacks']);
  const again = WT.addFollows(p, 'cyberattacks, Ukraine');
  assert.deepEqual(again.added, ['Ukraine']);
  assert.deepEqual(again.duplicates, ['cyberattacks']);
  assert.equal(p.follows.length, 2);
  assert.ok(WT.isFollowing(p, 'Cyber-Attack'));
  WT.removeFollow(p, 'cyberattacks');
  assert.deepEqual(p.follows, ['Ukraine']);
});

test('local search accepts commas and equivalent spellings', () => {
  const items = [mk('a', 'Cyberattack hits hospital', 1), mk('b', 'Ukraine talks resume', 2), mk('c', 'Weather turns cold', 3)];
  assert.deepEqual(WT.search(items, 'cyber attacks').map((i) => i.id), ['a']);
  assert.deepEqual(WT.search(items, 'cyberattacks, ukraine').map((i) => i.id), ['a', 'b']);
  assert.deepEqual(WT.search(items, 'AI').map((i) => i.id), []);
});

test('search queries include every spelling', () => {
  const q = WT.searchQuery('cyber attacks');
  for (const part of ['"cyber attack"', '"cyber attacks"', 'cyberattack', 'cyberattacks']) assert.ok(q.includes(part), part);
  assert.equal(WT.searchQuery('cyberattacks'), q);
  assert.ok(WT.searchQuery('Ukraine').startsWith('(ukraine'));
});

test('duplicate links are removed, including tracking-parameter and www variants', () => {
  const a = { url: 'https://www.example.com/story/1/?utm_source=x&id=7', title: 'Big story breaks tonight' };
  const b = { url: 'http://example.com/story/1?id=7#top', title: 'Something else entirely here' };
  const c = { url: 'https://other.com/z', title: 'Big Story Breaks Tonight!' }; // same headline, different link
  const d = { url: 'https://other.com/y', title: 'A separate story altogether' };
  assert.equal(WT.normalizeUrl(a.url), WT.normalizeUrl(b.url));
  assert.deepEqual(WT.dedupe([a, b, c, d]), [a, d]);
});

test('a story pulled in by a followed search counts as a follow match', () => {
  const p = WT.defaultPrefs();
  WT.addFollow(p, 'Ukraine');
  const plain = mk('a', 'Grid operators brace for winter', 3);
  const pulled = { ...mk('b', 'Grid operators brace for winter outages', 3), via: ['Ukraine'] };
  const r = WT.rank(prep([plain, pulled], p), p, NOW);
  assert.equal(r[0].id, 'b');
  assert.deepEqual(r[0].reason, ['Ukraine']);
});

test('following a ticker like SPY means the fund, not espionage', () => {
  const WT = require('../../public/core.js');
  const yes = ['SPY falls 1.2% as tariff fears hit stocks', 'Stocks slide: S&P 500 posts worst week since March', 'SPY HITS RECORD AS STOCKS RALLY', '$SPY options volume surges'];
  const no = ['Russian spy ring arrested in Poland', 'Spy thriller tops box office', 'RUSSIAN SPY ARRESTED', 'Former spy chief warns of threats'];
  for (const h of yes) assert.equal(WT.matches('SPY', h), true, h);
  for (const h of no) assert.equal(WT.matches('SPY', h), false, h);
  assert.equal(WT.matches('$spy', 'SPY slips'), true, '"$spy" is the ticker too');
  assert.equal(WT.tickerOf('AI'), null, 'acronyms are not tickers');
  assert.equal(WT.tickerOf('spy'), null, 'lowercase "spy" is the ordinary word');
  assert.equal(WT.searchQuery('SPY'), '("SPY stock" OR "S&P 500") when:7d');
});
