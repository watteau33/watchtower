/* Watchtower core: preferences, topic matching, ranking, search.
   Pure functions, no DOM. Loaded by the page as window.WT and by Node tests via require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./topics.js'));
  else root.WT = factory(root.WTTopics);
})(typeof self !== 'undefined' ? self : this, function (Topics) {
  'use strict';

  const STORAGE_KEY = 'watchtower:v1';
  const MAX_TOPIC_VOTE = 5; // per term
  const MAX_LEARNED_TOPICS = 200;
  const MAX_VOTES_PER_TOPIC = 25;
  const MAX_LESS_STORIES = 150;
  const LESS_STORY_MS = 21 * 24 * 36e5; // how long a "Less" story keeps hiding other headlines about the same event

  function defaultPrefs() {
    return {
      version: 1,
      follows: [], // phrases the user follows
      ticker: ['SPY', 'gold', 'gas'], // what the price ticker shows: stock or fund symbols, or gold, oil, silver, bitcoin, gas
      topicVotes: {}, // followed phrase -> integer nudge (older versions also stored single learned words here)
      learned: {}, // topic key -> { label, parts, head, adj, votes: [{ id, title, v, at }] }, learned from story votes
      storyVotes: {}, // story id -> 1 | -1
      lessStories: [], // [{ id, title, at }] stories voted Less, so the same event from another source stays hidden too
      bookmarks: [], // full story objects, newest first
      firstSeen: {}, // story id -> ms, for sources that publish no timestamps
      hiddenSources: [], // source ids the user has switched off
      view: 'foryou',
    };
  }

  function sanitizePrefs(raw) {
    const d = defaultPrefs();
    if (!raw || typeof raw !== 'object') return d;
    const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
    const numMap = (o, lim) => {
      const out = {};
      if (o && typeof o === 'object') {
        for (const [k, v] of Object.entries(o)) {
          if (typeof k === 'string' && Number.isFinite(v) && v !== 0) out[k] = Math.max(-lim, Math.min(lim, Math.round(v)));
        }
      }
      return out;
    };
    d.follows = [];
    for (const f of strs(raw.follows)) if (topicKey(f) && !d.follows.some((x) => topicKey(x) === topicKey(f))) d.follows.push(f);
    if (Array.isArray(raw.ticker)) d.ticker = [...new Set(strs(raw.ticker).map((x) => x.slice(0, 12)))].slice(0, 10);
    d.topicVotes = numMap(raw.topicVotes, MAX_TOPIC_VOTE);
    d.learned = {};
    if (raw.learned && typeof raw.learned === 'object') {
      for (const [k, e] of Object.entries(raw.learned)) {
        if (!e || typeof e.label !== 'string' || !Array.isArray(e.parts) || !e.parts.length) continue;
        const parts = e.parts.filter((pt) => Array.isArray(pt) && pt.length && pt.every((x) => typeof x === 'string'));
        if (parts.length !== e.parts.length) continue;
        const votes = Array.isArray(e.votes)
          ? e.votes.filter((v) => v && typeof v.id === 'string' && typeof v.title === 'string' && (v.v === 1 || v.v === -1)).slice(-MAX_VOTES_PER_TOPIC)
          : [];
        const adj = Number.isFinite(e.adj) ? clampVote(Math.round(e.adj)) : 0;
        if (!votes.length && !adj) continue;
        d.learned[k] = { label: e.label, parts, head: Number.isInteger(e.head) && e.head >= 0 && e.head < parts.length ? e.head : 0, adj, votes };
      }
    }
    d.storyVotes = {};
    if (raw.storyVotes && typeof raw.storyVotes === 'object') {
      for (const [k, v] of Object.entries(raw.storyVotes)) if (v === 1 || v === -1) d.storyVotes[k] = v;
    }
    d.lessStories = Array.isArray(raw.lessStories)
      ? raw.lessStories.filter((s) => s && typeof s.id === 'string' && typeof s.title === 'string' && Number.isFinite(s.at)).slice(-MAX_LESS_STORIES)
      : [];
    d.bookmarks = Array.isArray(raw.bookmarks)
      ? raw.bookmarks.filter((b) => b && typeof b.id === 'string' && typeof b.url === 'string' && typeof b.title === 'string')
      : [];
    d.firstSeen = {};
    if (raw.firstSeen && typeof raw.firstSeen === 'object') {
      for (const [k, v] of Object.entries(raw.firstSeen)) if (Number.isFinite(v)) d.firstSeen[k] = v;
    }
    d.hiddenSources = strs(raw.hiddenSources);
    d.view = ['foryou', 'latest', 'saved'].includes(raw.view) ? raw.view : 'foryou';
    return d;
  }

  // ---- topic matching -------------------------------------------------------
  // A topic is reduced to a "key": its words joined with no spaces, last word singular.
  // "cyber attack", "cyber attacks", "Cyber-Attacks" and "cyberattacks" all become "cyberattack",
  // and a headline matches when a run of its words (joined by spaces or hyphens only) starts with that key.

  const TOKEN_RE = /[\p{L}\p{N}]+/gu;
  const JOIN_GAP = /^[\s\-‐-―]+$/;
  const SUFFIX_OK = /^(s|es|ed|d|ing)$/; // "bomb" also finds bombs, bombed, bombing
  // One-word spellings of two-word topics, so a typed "cyberattacks" also searches "cyber attack".
  const COMPOUNDS = {
    cyberattack: ['cyber', 'attack'],
    cybersecurity: ['cyber', 'security'],
    cybercrime: ['cyber', 'crime'],
    cyberwarfare: ['cyber', 'warfare'],
  };

  function singular(w) {
    return w.length > 3 && w.endsWith('s') && !/(ss|us|is|ws)$/.test(w) ? w.slice(0, -1) : w;
  }

  function wordsOf(text) {
    return String(text || '').toLowerCase().match(TOKEN_RE) || [];
  }

  const keyCache = new Map();
  function topicKey(phrase) {
    let k = keyCache.get(phrase);
    if (k !== undefined) return k;
    const w = wordsOf(phrase);
    if (w.length) w[w.length - 1] = singular(w[w.length - 1]);
    k = w.join('');
    if (keyCache.size > 3000) keyCache.clear();
    keyCache.set(phrase, k);
    return k;
  }

  const tokCache = new Map();
  function tokensOf(text) {
    let t = tokCache.get(text);
    if (t) return t;
    const s = String(text).toLowerCase();
    t = [];
    const re = new RegExp(TOKEN_RE.source, 'gu');
    let m;
    let prevEnd = -1;
    while ((m = re.exec(s))) {
      t.push({ w: m[0], joinPrev: prevEnd >= 0 && JOIN_GAP.test(s.slice(prevEnd, m.index)) });
      prevEnd = m.index + m[0].length;
    }
    if (tokCache.size > 4000) tokCache.clear();
    tokCache.set(text, t);
    return t;
  }

  // ---- stock tickers ----------------------------------------------------------
  // Following "SPY" means the fund, not espionage. A known ticker, or anything written as "$XYZ", matches only
  // when written in capitals (or as $SPY), or when the headline names what it stands for.
  const TICKERS = {
    SPY: ['S&P 500', 'S&P'], VOO: ['S&P 500', 'S&P'], IVV: ['S&P 500', 'S&P'], QQQ: ['Nasdaq 100', 'Nasdaq'], DIA: ['Dow Jones', 'Dow'],
    IWM: ['Russell 2000'], GLD: ['gold prices', 'gold price', 'price of gold'], SLV: ['silver prices', 'silver price'], USO: ['oil prices', 'crude oil'],
    AAPL: ['Apple'], MSFT: ['Microsoft'], NVDA: ['Nvidia'], TSLA: ['Tesla'], AMZN: ['Amazon'], GOOGL: ['Alphabet', 'Google'], GOOG: ['Alphabet', 'Google'],
    META: ['Meta'], NFLX: ['Netflix'], AMD: ['AMD'], INTC: ['Intel'], JPM: ['JPMorgan'], BRK: ['Berkshire Hathaway'], WMT: ['Walmart'], DIS: ['Disney'],
    BTC: ['Bitcoin'], ETH: ['Ethereum'],
  };
  // In an all-capitals headline ("RUSSIAN SPY ARRESTED") a bare ticker only counts next to market words.
  const MARKET = /\b(STOCKS?|SHARES?|MARKETS?|ETFS?|FUND|INDEX|WALL ST(REET)?|DOW|NASDAQ|S&P|RALL(Y|IES)|SELL-?OFF|INVESTORS?|TRADING|EARNINGS|RECORD HIGH)\b|%/;

  /** The ticker a follow stands for ("SPY", "$aapl"), or null. Acronyms like "AI" or "FBI" are not tickers. */
  function tickerOf(phrase) {
    const p = String(phrase || '').trim();
    const m = p.match(/^\$([A-Za-z]{1,5})$/) || p.match(/^([A-Z]{1,5})$/);
    if (!m) return null;
    const sym = m[1].toUpperCase();
    return p[0] === '$' || TICKERS[sym] ? { sym, names: TICKERS[sym] || [] } : null;
  }

  const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function tickerMatches(tk, text) {
    const t = String(text || '');
    const bare = new RegExp('(^|[^A-Za-z0-9$])\\$?' + tk.sym + '(?![A-Za-z0-9])').test(t);
    if (new RegExp('\\$' + tk.sym + '(?![A-Za-z0-9])', 'i').test(t)) return true;
    const letters = t.replace(/[^A-Za-z]/g, '');
    const shouting = letters.length >= 8 && letters === letters.toUpperCase();
    if (bare && (!shouting || MARKET.test(t))) return true;
    // the names it stands for, capitalized as written ("Apple", not "apple farmers")
    return tk.names.some((n) => new RegExp('(^|[^A-Za-z0-9])' + escRe(n) + '(?![A-Za-z0-9])').test(t));
  }

  /** True when `text` mentions the topic `phrase`, in any of its equivalent spellings. */
  function matches(phrase, text) {
    const tk = tickerOf(phrase);
    if (tk) return tickerMatches(tk, text);
    const key = topicKey(phrase);
    if (!key) return false;
    const exact = key.length <= 3; // "AI" must not match "airline"
    const toks = tokensOf(text);
    for (let i = 0; i < toks.length; i++) {
      let acc = '';
      for (let j = i; j < toks.length && j < i + 5; j++) {
        if (j > i && !toks[j].joinPrev) break;
        acc += toks[j].w;
        if (acc.length < key.length) {
          if (!key.startsWith(acc)) break;
          continue;
        }
        if (!acc.startsWith(key)) break;
        const rest = acc.slice(key.length);
        if (rest === '' || (!exact && SUFFIX_OK.test(rest))) return true;
        break;
      }
    }
    return false;
  }

  /** Split "lead, bomb" into separate topics. Equivalent spellings collapse into one. Max 10. */
  function parseTerms(input) {
    const out = [];
    const seen = new Set();
    for (let part of String(input || '').split(/[,;\n]+/)) {
      part = part.replace(/^["'“‘\s]+|["'”’\s]+$/g, '').replace(/\s+/g, ' ').slice(0, 60).trim();
      const k = topicKey(part);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(part);
      if (out.length >= 10) break;
    }
    return out;
  }

  /** The spellings to send to a search engine for one topic, e.g. "cyber attacks" -> 4 variants. */
  function queryVariants(term) {
    const tk = tickerOf(term);
    if (tk) return [tk.sym + ' stock', ...new Set(tk.names.filter((n) => n.length > 3))].slice(0, 4);
    let ws = wordsOf(term);
    if (!ws.length) return [];
    if (ws.length === 1 && COMPOUNDS[singular(ws[0])]) ws = COMPOUNDS[singular(ws[0])].slice();
    const head = ws.slice(0, -1);
    const base = singular(ws[ws.length - 1]);
    const forms = base.length > 3 && !base.endsWith('s') ? [base, base + 's'] : [base];
    const out = [];
    for (const f of forms) {
      out.push(head.concat(f).join(' '));
      if (head.length) out.push(head.concat(f).join(''));
    }
    return [...new Set(out)].slice(0, 8);
  }

  /** The Google News search string for one topic. */
  function searchQuery(term) {
    const v = queryVariants(term).map((x) => (/\s/.test(x) ? '"' + x + '"' : x));
    if (!v.length) return '';
    if (tickerOf(term)) return '(' + v.join(' OR ') + ') when:7d'; // the search is loose; results are filtered by tickerMatches
    return (v.length > 1 ? '(' + v.join(' OR ') + ')' : v[0]) + ' when:7d';
  }

  // ---- duplicate links --------------------------------------------------------

  const TRACKING = /^(utm_|mc_|fbclid$|gclid$|igshid$|ocid$|cid$|ref$|ref_src$|smid$|taid$|campaign$|oc$|cmp$)/i;

  function normalizeUrl(u) {
    try {
      const url = new URL(u);
      const host = url.hostname.toLowerCase().replace(/^www\./, '');
      const params = [...url.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const q = params.length ? '?' + params.map(([k, v]) => k + '=' + v).join('&') : '';
      const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '';
      return host + path + q;
    } catch {
      return String(u || '');
    }
  }

  function titleKey(title) {
    return String(title || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function itemKeys(it) {
    const keys = ['u:' + normalizeUrl(it.url)];
    const t = titleKey(it.title);
    if (t.length >= 12) keys.push('t:' + t);
    return keys;
  }

  /** Keep the first of any items that share a link or a headline. `known` (a Set of keys) is shared across calls. */
  function dedupe(items, known) {
    const seen = known || new Set();
    const out = [];
    for (const it of items) {
      const ks = itemKeys(it);
      if (ks.some((k) => seen.has(k))) continue;
      ks.forEach((k) => seen.add(k));
      out.push(it);
    }
    return out;
  }

  /** Recognizable topics in a headline ("Gaza ceasefire", "hospital cyberattacks"), or [] when there is no clear one. */
  function topicsFor(title) {
    return Topics.extract(title).map((t) => ({ ...t, key: topicKey(t.label) })).filter((t) => t.key);
  }

  // ---- voting ---------------------------------------------------------------

  function clampVote(n) {
    return Math.max(-MAX_TOPIC_VOTE, Math.min(MAX_TOPIC_VOTE, n));
  }

  /** A learned topic's weight: its votes plus any manual nudges, capped. */
  function learnedScore(e) {
    return clampVote(e.votes.reduce((n, v) => n + v.v, 0) + (e.adj || 0));
  }

  const lastVoteAt = (e) => Math.max(0, ...e.votes.map((v) => v.at || 0));
  function trimLearnedTopics(p) {
    const keys = Object.keys(p.learned);
    if (keys.length <= MAX_LEARNED_TOPICS) return;
    keys
      .sort((a, b) => Math.abs(learnedScore(p.learned[a])) - Math.abs(learnedScore(p.learned[b])) || lastVoteAt(p.learned[a]) - lastVoteAt(p.learned[b]))
      .slice(0, keys.length - MAX_LEARNED_TOPICS)
      .forEach((k) => delete p.learned[k]);
  }

  /**
   * Set a vote on a story (1, -1, or 0 to clear). The vote is always recorded on the story itself.
   * Recognizable topics in its headline learn from it too, and remember which vote taught them.
   * A headline with no clear topic teaches nothing beyond the story vote.
   * `names` (from knownNames) helps with headlines that name nothing recognizable on their own.
   * Topics you already follow are left to the follow (returned as `followed`). Mutates prefs.
   */
  function voteStory(prefs, story, value, now = Date.now(), names = null) {
    const prev = prefs.storyVotes[story.id] || 0;
    const next = prev === value ? 0 : value; // clicking the active vote clears it
    if (next === 0) delete prefs.storyVotes[story.id];
    else prefs.storyVotes[story.id] = next;

    prefs.lessStories = (prefs.lessStories || []).filter((s) => s.id !== story.id);
    if (next === -1) prefs.lessStories = prefs.lessStories.concat({ id: story.id, title: story.title, at: now }).slice(-MAX_LESS_STORIES);

    // Take back this story's earlier contribution, then add the new one.
    for (const [k, e] of Object.entries(prefs.learned)) {
      const before = e.votes.length;
      e.votes = e.votes.filter((v) => v.id !== story.id);
      if (e.votes.length !== before && !e.votes.length && !e.adj) delete prefs.learned[k];
    }

    const learned = [];
    const followed = [];
    const topics = topicsFor(story.title);
    if (names && !topics.some((t) => !Topics.isBroad(t))) {
      for (const t of Topics.namesFrom(story.title, names).slice(0, 2)) topics.unshift({ ...t, key: topicKey(t.label), named: true });
    }
    for (const t of topics) {
      const f = followFor(prefs, t);
      if (f) { followed.push(f); continue; }
      if (next === 0) continue;
      const e = prefs.learned[t.key] || (prefs.learned[t.key] = { label: t.label, parts: t.parts, head: t.head, adj: 0, votes: [] });
      e.votes.push({ id: story.id, title: story.title, v: next, at: now, ...(t.named ? { named: true } : {}) });
      if (e.votes.length > MAX_VOTES_PER_TOPIC) e.votes = e.votes.slice(-MAX_VOTES_PER_TOPIC);
      learned.push(t.label);
    }
    trimLearnedTopics(prefs);
    return { vote: next, topics: learned, followed };
  }

  /** Nudge a learned topic up or down one step without a story vote. Mutates prefs. */
  function nudgeLearned(prefs, key, delta) {
    const e = prefs.learned[key];
    if (!e) return 0;
    e.adj = clampVote((e.adj || 0) + delta);
    if (!e.votes.length && !e.adj) { delete prefs.learned[key]; return 0; }
    return learnedScore(e);
  }

  /** Forget a learned topic that got the wrong idea. Story votes stay on their stories. */
  function forgetLearned(prefs, key) {
    delete prefs.learned[key];
  }

  /** Single words learned by older versions of Watchtower (anything in topicVotes that is not a followed phrase). */
  function legacyWords(prefs) {
    return Object.keys(prefs.topicVotes).filter((k) => !isFollowing(prefs, k));
  }

  /** Clear the old learned words. Follows and their nudges, learned topics, story votes and bookmarks stay. */
  function clearLegacyWords(prefs) {
    const gone = legacyWords(prefs);
    gone.forEach((k) => delete prefs.topicVotes[k]);
    return gone.length;
  }

  /** Nudge a topic (follow phrase or learned term) up or down by one step. Mutates prefs. */
  function voteTopic(prefs, phrase, delta) {
    const v = clampVote((prefs.topicVotes[phrase] || 0) + delta);
    if (v === 0) delete prefs.topicVotes[phrase];
    else prefs.topicVotes[phrase] = v;
    return v;
  }

  const isFollowing = (prefs, term) => prefs.follows.some((f) => topicKey(f) === topicKey(term));

  /** The follow that already covers a topic, so "Trump" covers "Donald Trump" but "Gaza" doesn't cover "Gaza ceasefire". */
  function followFor(prefs, topic) {
    return prefs.follows.find((f) => topicKey(f) === topic.key || topicsFor(f).some((t) => t.key === topic.key)) || null;
  }

  /** Follows that are still wanted. Voting a follow below zero in Topics pauses it. */
  const activeFollows = (prefs) => prefs.follows.filter((f) => !(prefs.topicVotes[f] < 0));

  /** Add one or more follows from text like "lead, bomb". Returns what was added and what was already followed. */
  function addFollows(prefs, input) {
    const added = [];
    const duplicates = [];
    for (const t of parseTerms(input)) {
      if (isFollowing(prefs, t) || added.some((a) => topicKey(a) === topicKey(t))) duplicates.push(t);
      else added.push(t);
    }
    prefs.follows.unshift(...added);
    // Following something again ends an earlier "Less" of it.
    for (const a of added) {
      for (const k of [topicKey(a), ...topicsFor(a).map((t) => t.key)]) {
        if (prefs.learned[k] && learnedScore(prefs.learned[k]) < 0) delete prefs.learned[k];
      }
    }
    return { added, duplicates };
  }

  function addFollow(prefs, phrase) {
    return addFollows(prefs, phrase).added.length > 0;
  }

  function removeFollow(prefs, phrase) {
    const k = topicKey(phrase);
    const gone = prefs.follows.filter((f) => f === phrase || topicKey(f) === k);
    prefs.follows = prefs.follows.filter((f) => !gone.includes(f));
    gone.forEach((f) => delete prefs.topicVotes[f]);
  }

  // ---- Less: hiding ---------------------------------------------------------
  // "Less" hides the story, the subject it was about, and the same event from other sources.
  // One vote on "Trump raises tariffs" hides tariffs and only pushes Donald Trump stories down, because one story
  // is weak evidence against everyone in it. A second Less on that person or place hides it too.

  const COMMON = new Set(('the and for are was has had its his her him she you our who why how not but all any can may one two out off now new say per via get got man men let set way day big top use ' +
    'about after again against ahead along amid among another around back been before being below between both call calls came come comes could despite does down during each even ever every ' +
    'first from gets give gives goes have here high into just keep keeps know last late later latest live made make makes many more most much must near need news next once only other over part people plan plans ' +
    'report reports right said same says seen several should show shows since some still such take takes tell tells than that their them then there these they this those three through time today told took toward ' +
    'under until update updates upon very want wants warn warns week well were what when where which while whose will with without would year years your').split(' '));

  const eventCache = new Map();
  function eventWords(title) {
    let w = eventCache.get(title);
    if (w) return w;
    w = new Set(wordsOf(title).filter((x) => x.length >= 3 && !COMMON.has(x)).map(singular));
    if (eventCache.size > 4000) eventCache.clear();
    eventCache.set(title, w);
    return w;
  }

  /** Two headlines about the same event: at least 3 telling words in common, and half of the shorter headline's. */
  function sameEvent(a, b) {
    const x = eventWords(a);
    const y = eventWords(b);
    let n = 0;
    for (const w of x) if (y.has(w)) n++;
    return n >= 3 && n * 2 >= Math.min(x.size, y.size);
  }

  const subjectCache = new Map();
  const keysCache = new Map();
  function topicKeysOf(title) {
    let k = keysCache.get(title);
    if (k) return k;
    k = topicsFor(title).map((t) => t.key);
    if (keysCache.size > 4000) keysCache.clear();
    keysCache.set(title, k);
    return k;
  }
  /** Two topics in common ("Russia" and "Ukraine") make two headlines related, even when each topic alone is too broad. */
  const sharesTopics = (a, b) => {
    const y = topicKeysOf(b);
    return topicKeysOf(a).filter((k) => y.includes(k)).length >= 2;
  };

  /**
   * The topics a headline is mainly about: its subjects ("tariffs"), else its less common names ("G20"),
   * else the one person or place it names. Several broad names and nothing else ("China", "Donald Trump") gives none.
   */
  function mainTopicKeys(title) {
    let k = subjectCache.get(title);
    if (k) return k;
    const all = topicsFor(title);
    const subjects = all.filter((t) => Topics.isSubject(t));
    const names = all.filter((t) => !Topics.isBroad(t));
    k = new Set((subjects.length ? subjects : names.length ? names : all.length === 1 ? all : []).map((t) => t.key));
    if (subjectCache.size > 4000) subjectCache.clear();
    subjectCache.set(title, k);
    return k;
  }

  /** What Less has done to a learned topic: 'hidden', 'lowered', or null when its score isn't below zero. */
  function lessState(key, e) {
    const score = learnedScore(e);
    if (score >= 0) return null;
    if (score <= -2 || e.adj < 0) return 'hidden';
    return e.votes.some((v) => v.v < 0 && (v.named || mainTopicKeys(v.title).has(key))) ? 'hidden' : 'lowered';
  }

  /** A function that says why a story is hidden by Less (a short label), or null if it isn't. */
  function lessFilter(prefs, now = Date.now()) {
    const topics = Object.entries(prefs.learned || {})
      .filter(([k, e]) => lessState(k, e) === 'hidden')
      .map(([, e]) => ({ e, wide: learnedScore(e) <= -2 })); // a repeated Less on "Gaza ceasefire" covers all of Gaza
    const paused = prefs.follows.filter((f) => prefs.topicVotes[f] < 0);
    const events = (prefs.lessStories || []).filter((s) => now - s.at < LESS_STORY_MS);
    return (item) => {
      for (const { e, wide } of topics) {
        const m = Topics.topicMatch(e, item.title);
        if (m === 'full' || (m && wide)) return e.label;
      }
      for (const f of paused) if (matches(f, item.title) || (item.via || []).some((v) => topicKey(v) === topicKey(f))) return f;
      if (prefs.storyVotes[item.id] === -1 || events.some((s) => s.id === item.id || sameEvent(s.title, item.title) || sharesTopics(s.title, item.title))) return 'stories you marked Less';
      return null;
    };
  }

  // ---- keeping topics short ----------------------------------------------------
  // No topic gets a whole column. A topic you asked for More of (or follow) shows its 3 newest stories from the last day.
  // A topic you asked for Less of shows its 2 newest from the last 3 days, or 1 after a second Less.

  const DAY = 24 * 36e5;
  const LIMITS = { more: { cap: 3, age: DAY }, less: { cap: 2, age: 3 * DAY }, lessAgain: { cap: 1, age: 3 * DAY }, event: { cap: 1, age: 3 * DAY } };

  /** The topics that are limited, Less ones first: [{ label, kind, cap, age, test(item) }]. */
  function topicLimits(prefs, now = Date.now(), withMore = true) {
    const out = [];
    const viaFollow = (f, it) => matches(f, it.title) || (it.via || []).some((v) => topicKey(v) === topicKey(f));
    for (const [k, e] of Object.entries(prefs.learned || {})) {
      if (lessState(k, e) !== 'hidden') continue;
      const again = learnedScore(e) <= -2; // a second Less also covers the broader part: all of Gaza, not just the Gaza ceasefire
      out.push({ label: e.label, kind: 'less', ...LIMITS[again ? 'lessAgain' : 'less'], test: (it) => { const m = Topics.topicMatch(e, it.title); return m === 'full' || (!!m && again); } });
    }
    for (const f of prefs.follows) {
      if (prefs.topicVotes[f] < 0) out.push({ label: f, kind: 'less', ...LIMITS[prefs.topicVotes[f] <= -2 ? 'lessAgain' : 'less'], test: (it) => viaFollow(f, it) });
    }
    for (const s of prefs.lessStories || []) {
      if (now - s.at < LESS_STORY_MS) out.push({ label: 'stories like ones you marked Less', kind: 'less', ...LIMITS.event, test: (it) => sameEvent(s.title, it.title) || sharesTopics(s.title, it.title) });
    }
    if (withMore) {
      for (const f of activeFollows(prefs)) out.push({ label: f, kind: 'more', ...LIMITS.more, test: (it) => viaFollow(f, it) });
      Object.values(prefs.learned || {})
        .filter((e) => learnedScore(e) > 0)
        .sort((a, b) => learnedScore(b) - learnedScore(a))
        .forEach((e) => out.push({ label: e.label, kind: 'more', ...LIMITS.more, test: (it) => Topics.topicMatch(e, it.title) === 'full' }));
    }
    return out;
  }

  /**
   * Which stories to leave out so no topic takes over: a Map of story id -> the topic that left it out.
   * Each story counts toward the first limited topic it belongs to (Less topics first), newest stories first.
   * Stories you marked Less are always left out. `withMore` limits More and followed topics too (For you only).
   */
  function limitStories(items, prefs, now = Date.now(), withMore = true) {
    const limits = topicLimits(prefs, now, withMore);
    const used = new Map();
    const out = new Map();
    for (const it of items.slice().sort((a, b) => (b.t ?? b.time ?? 0) - (a.t ?? a.time ?? 0))) {
      if (prefs.storyVotes[it.id] === -1) { out.set(it.id, 'stories you marked Less'); continue; }
      const g = limits.find((l) => l.test(it));
      if (!g) continue;
      const n = used.get(g) || 0;
      if (now - (it.t ?? it.time ?? now) > g.age || n >= g.cap) out.set(it.id, g.label);
      else used.set(g, n + 1);
    }
    return out;
  }

  // ---- ranking --------------------------------------------------------------

  const W = { recency: 3, halfLifeH: 12, follow: 4, followCap: 8, topic: 0.9, topicCap: 6, less: 3, story: 2.5 };

  /**
   * Score one story. `item.t` is its sort time (ms) and `item.approx` marks times Watchtower
   * assigned itself because the source publishes none; those use feed position for recency.
   */
  function scoreItem(item, prefs, now) {
    const recency = item.approx
      ? W.recency * Math.exp(-(item.rank || 0) / 25)
      : W.recency * Math.exp(-Math.max(0, now - item.t) / 36e5 / W.halfLifeH);

    const via = item.via || [];
    const hits = activeFollows(prefs).filter((f) => matches(f, item.title) || via.some((v) => topicKey(v) === topicKey(f)));
    const follow = Math.min(hits.length * W.follow, W.followCap);

    let votes = 0;
    let less = 0; // learned topics below zero pull much harder than the ones above it
    for (const [term, v] of Object.entries(prefs.topicVotes)) if (v && matches(term, item.title)) votes += v;
    // Learned topics: full weight when the whole topic matches ("Gaza ceasefire"), half when only its core does ("Gaza").
    for (const e of Object.values(prefs.learned || {})) {
      const m = Topics.topicMatch(e, item.title);
      if (!m) continue;
      const v = learnedScore(e) * (m === 'full' ? 1 : 0.5);
      if (v < 0) less += v;
      else votes += v;
    }
    const topic = Math.max(-W.topicCap, Math.min(W.topicCap, votes)) * W.topic + Math.max(-W.topicCap, less) * W.less;

    const story = (prefs.storyVotes[item.id] || 0) * W.story;
    return { score: recency + follow + topic + story, follows: hits, topicVotes: votes + less };
  }

  /** Attach sort time. Undated stories use the moment Watchtower first saw them. Mutates prefs.firstSeen. */
  function withTimes(items, prefs, now) {
    return items.map((it) => {
      let t = it.time;
      let approx = false;
      if (t == null) {
        approx = true;
        if (prefs.firstSeen[it.id] == null) prefs.firstSeen[it.id] = now;
        t = prefs.firstSeen[it.id];
      }
      return { ...it, t, approx };
    });
  }

  function pruneFirstSeen(prefs, now, maxAgeMs) {
    for (const [k, v] of Object.entries(prefs.firstSeen)) if (now - v > maxAgeMs) delete prefs.firstSeen[k];
  }

  function rank(items, prefs, now) {
    return items
      .map((it) => ({ it, s: scoreItem(it, prefs, now) }))
      .sort((a, b) => b.s.score - a.s.score || b.it.t - a.it.t || (a.it.rank || 0) - (b.it.rank || 0))
      .map(({ it, s }) => ({ ...it, score: s.score, reason: s.follows }));
  }

  function latest(items) {
    return items.slice().sort((a, b) => b.t - a.t || (a.rank || 0) - (b.rank || 0));
  }

  /** Local filter. Commas make separate searches ("lead, bomb" finds either). Spellings like "cyber attacks" are equivalent. */
  function search(items, query) {
    const terms = parseTerms(query);
    if (!terms.length) return items;
    return items.filter((it) => terms.some((t) => matchesQuery(t, it)));
  }

  function matchesQuery(term, it) {
    if (matches(term, it.title)) return true;
    const hay = (it.title + ' ' + (it.sourceName || '')).toLowerCase();
    const hayWords = wordsOf(hay);
    return term.toLowerCase().split(/\s+/).filter(Boolean).every((t) => (t.length <= 3 ? hayWords.includes(t) : hay.includes(t)));
  }

  function timeAgo(t, now) {
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 60) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return m + 'm ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + 'h ago';
    const d = Math.round(h / 24);
    return d + 'd ago';
  }

  /**
   * A search term that failed and came back empty keeps the stories it had before (same topic),
   * so a rate limit or outage never blanks results that were already on screen.
   * prevItemsFor(term) returns the earlier stories for that term.
   */
  function keepPrevious(results, prevItemsFor) {
    return results.map((r) => {
      if (r.ok || (r.items && r.items.length)) return r;
      const items = prevItemsFor(r.term) || [];
      if (!items.length) return r;
      return { ...r, items, count: items.length, newCount: items.filter((i) => i.isNew).length, keptFromEarlier: true };
    });
  }

  /** "3:42 PM (in 2 min)" for a retry time, or null once it has passed. */
  function retryLabel(at, now) {
    if (!at || at <= now) return null;
    const clock = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const s = Math.ceil((at - now) / 1000);
    const wait = s < 60 ? s + ' s' : Math.ceil(s / 60) + ' min';
    return clock + ' (in ' + wait + ')';
  }

  return {
    STORAGE_KEY, defaultPrefs, keepPrevious, retryLabel, sanitizePrefs, matches, topicKey, topicsFor, learnedScore, nudgeLearned, forgetLearned, legacyWords, clearLegacyWords, parseTerms, queryVariants, searchQuery,
    normalizeUrl, titleKey, itemKeys, dedupe, isFollowing, tickerOf,
    knownNames: Topics.knownNames, limitStories, LIMITS, lessFilter, lessState, sameEvent, activeFollows,
    voteStory, voteTopic, addFollow, addFollows, removeFollow,
    scoreItem, withTimes, pruneFirstSeen, rank, latest, search, timeAgo,
  };
});
