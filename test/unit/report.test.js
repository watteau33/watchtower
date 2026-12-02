'use strict';
// Your Watchtower Report: observations backed by activity, thin history, and countermeasures.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../../public/report.js');
const WT = require('../../public/core.js');

const NOW = Date.parse('2026-11-26T22:00:00');
const MIN = 60 * 1000;
let n = 0;
const ev = (k, title, sourceName, at) => ({ k, id: 's' + (n++), title, url: 'https://e.com/' + n, source: 'x', sourceName, at });

const GAZA = ['Gaza ceasefire talks stall over hostage list', 'Israel strikes Gaza as ceasefire frays', 'Gaza aid trucks blocked at border',
  'Hostages in Gaza: families plead', 'Gaza hospital runs out of fuel', 'Gaza death toll climbs, officials say', 'Gaza ceasefire envoy heads to Cairo',
  'Protests over Gaza spread to campuses', 'More Gaza strikes overnight'];

test('no history at all: says so, suggests nothing', () => {
  const rep = R.analyze({ history: [], now: NOW });
  assert.equal(rep.totals.stories, 0);
  assert.equal(rep.enough, false);
  assert.deepEqual(rep.observations, []);
  assert.deepEqual(rep.countermeasures, []);
});

test('a little history: not enough, and no lean is called', () => {
  const h = [ev('open', 'Gaza ceasefire talks stall', 'Drudge Report', NOW - 3600e3), ev('open', 'Fed signals rate cut', 'Fox News', NOW - 7200e3)];
  const rep = R.analyze({ history: h, now: NOW });
  assert.equal(rep.enough, false);
  assert.ok(rep.observations.some((o) => o.kind === 'lean-thin' && /Too early/.test(o.headline)));
  assert.ok(!rep.observations.some((o) => /leaned/.test(o.headline)));
});

test('history older than a week is left out', () => {
  const h = GAZA.map((t, i) => ev('open', t, 'Drudge Report', NOW - 10 * 864e5 + i * MIN));
  const rep = R.analyze({ history: h, now: NOW });
  assert.equal(rep.totals.stories, 0);
});

test('a doomscrolling streak and a conservative lean, each with the activity behind it, plus countermeasures', () => {
  const h = GAZA.map((t, i) => ev('open', t, 'Drudge Report', NOW - 3 * 3600e3 + i * 6 * MIN));
  h.push(ev('open', 'Hospital cyberattack forces ambulances to divert', 'Fox News', NOW - 864e5));
  const prefs = WT.defaultPrefs();
  prefs.follows = ['Ukraine'];
  const pool = [
    { id: 'p1', title: 'Gaza ceasefire explained: what to know about the deal', url: 'https://e.com/p1', sourceName: 'Reuters' },
    { id: 'p2', title: 'Gaza families return home as aid convoys resume', url: 'https://e.com/p2', sourceName: 'Associated Press' },
    { id: 'p3', title: 'Ukraine peace talks resume in Geneva', url: 'https://e.com/p3', sourceName: 'NPR' },
    { id: 'p4', title: 'Gaza hostage deal: inside the negotiations', url: 'https://e.com/p4', sourceName: 'BBC' },
    { id: 'p5', title: 'UN News: Gaza aid deliveries rise for third day', url: 'https://e.com/p5', sourceName: 'UN News' },
  ];
  const rep = R.analyze({ history: h, prefs, now: NOW, pool });

  const doom = rep.observations.find((o) => o.kind === 'doomscroll');
  assert.equal(doom.headline, 'Possible doomscrolling streak: you opened 9 stories about Gaza in one sitting.');
  assert.ok(doom.evidence.some((e) => e.includes('More Gaza strikes overnight')));

  const lean = rep.observations.find((o) => o.kind === 'lean');
  assert.equal(lean.headline, 'Your reading leaned conservative this week.');
  assert.match(lean.evidence[0], /10 of 10 stories .* Drudge Report \(9\), Fox News \(1\)/);

  assert.ok(rep.observations.some((o) => o.kind === 'ignored-follow' && /Ukraine/.test(o.headline)));
  assert.equal(rep.topics[0].label, 'Gaza');
  assert.equal(rep.sources[0].name, 'Drudge Report');

  const kinds = rep.countermeasures.map((c) => c.kind);
  assert.ok(kinds.includes('explainer'));
  assert.ok(kinds.includes('solutions'));
  assert.ok(kinds.includes('change'));
  assert.ok(kinds.includes('angle') || kinds.includes('primary'));
  for (const c of rep.countermeasures) assert.ok(c.reason.length > 20, 'every suggestion says why');
  assert.equal(rep.countermeasures.find((c) => c.kind === 'explainer').item.id, 'p1');
  assert.equal(rep.countermeasures.find((c) => c.kind === 'change').item.id, 'p3');
});

test('a liberal lean, and nothing loaded to counter it, says so', () => {
  const titles = ['Senate passes budget bill', 'Supreme Court hears abortion case', 'Wildfire forces evacuations in California', 'Measles cases rise in Texas',
    'Inflation cools in October', 'Tariffs hit Canada lumber', 'Hurricane season ends quietly', 'Student loans relief expands'];
  const h = titles.map((t, i) => ev('open', t, i % 2 ? 'NPR' : 'MSNBC', NOW - i * 864e5 / 2));
  const rep = R.analyze({ history: h, now: NOW, pool: [] });
  assert.equal(rep.observations.find((o) => o.kind === 'lean').headline, 'Your reading leaned liberal this week.');
  assert.ok(rep.countermeasures.some((c) => c.kind === 'none' && /liberal/.test(c.reason)));
});

test('a mixed diet is called mixed', () => {
  const src = ['Fox News', 'NPR', 'Reuters', 'Drudge Report', 'The Guardian', 'Associated Press'];
  const h = src.concat(src).map((s, i) => ev('open', 'Story number ' + i + ' about inflation', s, NOW - i * 3 * 3600e3));
  const rep = R.analyze({ history: h, now: NOW });
  assert.match(rep.observations.find((o) => o.kind === 'lean').headline, /mixed/);
});

test('saved but never opened: a backlog', () => {
  const h = ['Inflation cools', 'Measles cases rise', 'Tariffs hit Canada'].map((t, i) => ev('save', t, 'Reuters', NOW - i * 3600e3));
  const rep = R.analyze({ history: h, now: NOW });
  assert.ok(rep.observations.some((o) => o.kind === 'backlog' && /saved 3 stories/.test(o.headline)));
});
