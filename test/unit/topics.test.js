'use strict';
// Learned topics: recognizable topics and phrases from votes, not stray words.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../public/topics.js');
const WT = require('../../public/core.js');

const labels = (title) => T.extract(title).map((t) => t.label);

test('a headline teaches recognizable topics, not stray words', () => {
  assert.deepEqual(labels('Gaza bodybuilder trains for a life beyond the condition of another dimension'), ['Gaza']);
  assert.deepEqual(labels('Gaza ceasefire talks stall over hostage list'), ['Gaza ceasefire', 'hostages']);
  assert.deepEqual(labels('Ceasefire in Gaza holds as aid trucks roll in').slice(0, 1), ['Gaza ceasefire']);
  assert.deepEqual(labels('Cyberattacks hit hospitals across the Midwest').slice(0, 1), ['hospital cyberattacks']);
  assert.deepEqual(labels('Ransomware attack cripples two hospitals in Ohio').slice(0, 1), ['hospital cyberattacks']);
  assert.deepEqual(labels('Hospital cyberattack forces ambulances to divert'), ['hospital cyberattacks']);
  assert.deepEqual(labels('Ukraine war spilling into NATO territory'), ['Ukraine war', 'NATO']);
  assert.deepEqual(labels('Keir Starmer faces backlash over budget plans'), ['Keir Starmer']);
  assert.deepEqual(labels('Musk Says Tesla Robotaxis Coming Next Year'), ['Elon Musk']);
  assert.ok(labels('Kushner says Russia is comfortable with NATO-like guarantees').includes('Kushner'));
  assert.ok(!labels('Kushner says Russia is comfortable with NATO-like guarantees').some((l) => /like/i.test(l)));
});

test('no clear topic means nothing is learned', () => {
  assert.deepEqual(labels('Local weather outlook'), []);
  assert.deepEqual(labels('Man finds his lost dog after three years'), []);
  assert.deepEqual(labels('Is This the Best Way to Live Your Life?'), []);
});

test('capitalization matters only where it should: ICE the agency vs an ice storm', () => {
  assert.ok(labels('ICE raids spark protests in Chicago').includes('ICE'));
  assert.ok(!labels('Ice storm knocks out power in Texas').includes('ICE'));
  assert.ok(labels('Ice storm knocks out power in Texas').some((l) => /winter storms/.test(l)));
});

test('a learned topic matches related stories fully or by its core', () => {
  const [gc] = T.extract('Gaza ceasefire talks stall');
  assert.equal(T.topicMatch(gc, 'Truce in Gaza holds for a third day'), 'full');
  assert.equal(T.topicMatch(gc, 'Gaza hospital runs out of fuel'), 'head');
  assert.equal(T.topicMatch(gc, 'Ceasefire in Sudan collapses'), null);
  assert.equal(gc.core, 'Gaza');
});

test('votes record which story taught each topic, and can be undone', () => {
  const p = WT.defaultPrefs();
  const s1 = { id: 's1', title: 'Gaza ceasefire talks stall over hostage list' };
  const s2 = { id: 's2', title: 'Truce in Gaza holds for a third day' };
  const r1 = WT.voteStory(p, s1, 1, 1000);
  assert.deepEqual(r1.topics, ['Gaza ceasefire', 'hostages']);
  WT.voteStory(p, s2, 1, 2000);
  const gc = p.learned[WT.topicKey('Gaza ceasefire')];
  assert.deepEqual(gc.votes.map((v) => v.title), [s1.title, s2.title]);
  assert.equal(WT.learnedScore(gc), 2);
  // turning a vote off takes back only that story's contribution
  WT.voteStory(p, s1, 1);
  assert.deepEqual(p.learned[WT.topicKey('Gaza ceasefire')].votes.map((v) => v.id), ['s2']);
  assert.equal(p.learned[WT.topicKey('hostages')], undefined);
  // switching up to down moves the vote, it doesn't stack
  WT.voteStory(p, s2, -1);
  assert.equal(WT.learnedScore(p.learned[WT.topicKey('Gaza ceasefire')]), -1);
});

test('a headline with no clear topic only records the story vote', () => {
  const p = WT.defaultPrefs();
  const r = WT.voteStory(p, { id: 'x', title: 'Man finds his lost dog after three years' }, 1);
  assert.deepEqual(r.topics, []);
  assert.equal(p.storyVotes.x, 1);
  assert.deepEqual(p.learned, {});
  assert.deepEqual(p.topicVotes, {});
});

test('followed topics are left to the follow', () => {
  const p = WT.defaultPrefs();
  WT.addFollow(p, 'Gaza ceasefire');
  const r = WT.voteStory(p, { id: 'y', title: 'Gaza ceasefire talks stall' }, 1);
  assert.deepEqual(r.followed, ['Gaza ceasefire']);
  assert.equal(p.learned[WT.topicKey('Gaza ceasefire')], undefined);
});

test('forgetting a topic, nudging it, and clearing old learned words', () => {
  const p = WT.sanitizePrefs({
    follows: ['Ukraine'],
    topicVotes: { Ukraine: 2, life: 1, condition: 1, dimension: -1, bodybuilding: 1 }, // old single words from an earlier version
    bookmarks: [{ id: 'b', url: 'https://e.com/b', title: 'Saved one' }],
  });
  WT.voteStory(p, { id: 'z', title: 'Gaza ceasefire talks stall' }, 1);
  assert.deepEqual(WT.legacyWords(p).sort(), ['bodybuilding', 'condition', 'dimension', 'life']);
  assert.equal(WT.clearLegacyWords(p), 4);
  assert.deepEqual(p.topicVotes, { Ukraine: 2 }, 'the follow nudge stays');
  assert.deepEqual(p.follows, ['Ukraine']);
  assert.equal(p.bookmarks.length, 1);
  assert.ok(p.learned[WT.topicKey('Gaza ceasefire')], 'learned topics stay');
  assert.equal(p.storyVotes.z, 1);

  const k = WT.topicKey('Gaza ceasefire');
  assert.equal(WT.nudgeLearned(p, k, 1), 2);
  WT.forgetLearned(p, k);
  assert.equal(p.learned[k], undefined);
  assert.equal(p.storyVotes.z, 1, 'the story vote itself stays');
});

test('learned topics survive a save and reload, junk is dropped', () => {
  const p = WT.defaultPrefs();
  WT.voteStory(p, { id: 'a', title: 'Hospital cyberattack forces ambulances to divert' }, 1);
  const back = WT.sanitizePrefs(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(back.learned, p.learned);
  const junk = WT.sanitizePrefs({ learned: { x: { label: 'x', parts: 'nope', votes: [] }, y: { label: 'y', parts: [['y']], votes: [{ id: 1 }] } } });
  assert.deepEqual(junk.learned, {});
});

test('names in other headlines help with ones that Capitalize Every Word', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const feed = [
    '5 Wildest Details from Deep-Dive Inside Lavish G20 Summit...',
    'Protests planned as the G20 opens in Miami',
    'What leaders want from the G20 this week',
    'Baker opens shop. Now she has a line out the door',
    'Musical About Love Returns. Now He Has to Defend It.',
    'NVIDIA LOSES HALF OF VALUE IN WEEKS!',
    'Chip rally fades as Nvidia slips again',
  ].map((title, i) => ({ id: 'n' + i, title }));
  const names = WT.knownNames(feed.map((i) => i.title));
  assert.ok(names.has('G20'));
  assert.ok(!names.has('Now'));
  const hiddenAfter = (i) => {
    const p = WT.sanitizePrefs(JSON.parse(JSON.stringify((() => { const q = WT.defaultPrefs(); WT.voteStory(q, feed[i], -1, now, names); return q; })())));
    const f = WT.lessFilter(p, now);
    return feed.filter((x) => f(x)).map((x) => x.id);
  };
  assert.deepEqual(hiddenAfter(0), ['n0', 'n1', 'n2']);
  assert.deepEqual(hiddenAfter(5), ['n5', 'n6']);
  assert.deepEqual(hiddenAfter(4), ['n4']);
});

test('a learned topic lifts related stories in For you', () => {
  const NOW = Date.parse('2026-11-26T12:00:00Z');
  const p = WT.defaultPrefs();
  WT.voteStory(p, { id: 'v', title: 'Hospital cyberattack forces ambulances to divert' }, 1);
  const items = [
    { id: 'a', title: 'Stocks edge higher', time: NOW - 1 * 36e5 },
    { id: 'b', title: 'Ransomware attack cripples two hospitals in Ohio', time: NOW - 5 * 36e5 },
  ];
  const ranked = WT.rank(WT.withTimes(items, p, NOW), p, NOW).map((x) => x.id);
  assert.deepEqual(ranked, ['b', 'a']);
});
