/* Your Watchtower Report: what you opened and saved, patterns worth pointing out, and countermeasures.
   Pure functions, no DOM. Loaded by the page as window.WTReport and by Node tests via require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.WTReport = factory(root.WT);
})(typeof self !== 'undefined' ? self : this, function (WT) {
  'use strict';

  const DAY = 24 * 3600 * 1000;
  const WINDOW_DAYS = 7;
  const MIN_STORIES = 8; // below this, say there isn't enough history
  const SITTING_GAP_MS = 45 * 60 * 1000; // a pause this long starts a new sitting
  const STREAK_MIN = 5; // stories on one subject in one sitting
  const LEAN_MIN = 6; // stories from outlets with a known lean before calling a lean
  const LEAN_SHARE = 0.65;

  // Rough outlet leanings: -2 left, -1 leans left, 0 center, 1 leans right, 2 right.
  // A starting point drawn from widely cited media-bias charts, not a verdict. Edit freely.
  // Drudge Report is rated as the curator: it picks what its readers see, whatever outlet wrote the story.
  const LEAN = [
    ['drudge report', 2], ['fox news', 2], ['breitbart', 2], ['daily wire', 2], ['daily caller', 2], ['newsmax', 2], ['the federalist', 2],
    ['the blaze', 2], ['townhall', 2], ['oann', 2], ['one america news', 2],
    ['new york post', 1], ['washington examiner', 1], ['washington times', 1], ['national review', 1], ['the dispatch', 1], ['reason', 1],
    ['associated press', 0], ['ap news', 0], ['reuters', 0], ['bbc', 0], ['axios', 0], ['bloomberg', 0], ['the hill', 0], ['wall street journal', 0],
    ['christian science monitor', 0], ['newsnation', 0], ['forbes', 0], ['financial times', 0], ['the economist', 0], ['al jazeera', -1],
    ['npr', -1], ['pbs', -1], ['new york times', -1], ['washington post', -1], ['cnn', -1], ['the guardian', -1], ['nbc news', -1], ['cbs news', -1],
    ['abc news', -1], ['politico', -1], ['the atlantic', -1], ['usa today', -1], ['los angeles times', -1], ['time', -1], ['the independent', -1],
    ['msnbc', -2], ['ms now', -2], ['huffpost', -2], ['mother jones', -2], ['the nation', -2], ['slate', -2], ['vox', -2], ['the daily beast', -2],
    ['jacobin', -2], ['democracy now', -2], ['the intercept', -2],
  ];
  const LEAN_WORD = { '-2': 'left', '-1': 'leans left', 0: 'center', 1: 'leans right', 2: 'right' };

  // Government, courts and official bodies publishing for themselves.
  const PRIMARY = /\.gov\b|\(\.gov\)|white house|supreme court|congress\.gov|federal reserve|government accountability office|\bcdc\b|census bureau|united nations|un news|world health organization|\bwho\b|nasa|sec\.gov|federal register/i;

  function leanOf(name) {
    if (!name) return null;
    const n = ' ' + String(name).toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim() + ' ';
    for (const [k, v] of LEAN) {
      // Short, common words must be the whole name ("Time", "Reason"); others match as whole words anywhere.
      if (k === 'time' || k === 'reason' ? /^ (time|reason)( magazine| com)? $/.test(n) && n.includes(k) : n.includes(' ' + k + ' ')) return v;
    }
    return null;
  }
  const isPrimary = (name) => !!name && PRIMARY.test(name);

  const EXPLAINER = /\b(explain(?:ed|er|s)?|what to know|what we know|what you need to know|why\b|how\b|timeline|q&a|questions|guide|analysis|the background|key facts|in charts|in maps|fact check)/i;
  const SOLUTIONS = /\b(recover\w*|rebuild\w*|relief|aid\b|helping|helps|solution\w*|reopen\w*|restor\w*|volunteer\w*|donat\w*|peace|ceasefire|truce|agreement|deal\b|vaccin\w*|treatment|progress|survivor\w*|returns? home|back to school|cleanup)/i;

  const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const fmtDay = (t) => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const quoteList = (titles, max = 4) => titles.slice(0, max).map((t) => '“' + t + '”');

  /** Topics of one story, memoized by title. */
  const topicCache = new Map();
  function topicsOf(title) {
    if (!topicCache.has(title)) {
      if (topicCache.size > 4000) topicCache.clear();
      topicCache.set(title, WT.topicsFor(title));
    }
    return topicCache.get(title);
  }

  /**
   * history: [{ k: 'open' | 'read' | 'save', id, title, url, source, sourceName, at }]
   * pool: stories available to suggest (main feed, followed-topic stories, search results)
   */
  function analyze({ history = [], prefs = WT.defaultPrefs(), now = Date.now(), pool = [], windowDays = WINDOW_DAYS } = {}) {
    const from = now - windowDays * DAY;
    const events = history.filter((e) => e && e.at >= from && e.at <= now + 60000).sort((a, b) => a.at - b.at);
    const opens = events.filter((e) => e.k === 'open' || e.k === 'read');
    const saves = events.filter((e) => e.k === 'save');

    // One entry per story, whatever you did with it
    const stories = new Map();
    for (const e of events) {
      const s = stories.get(e.id) || { id: e.id, title: e.title, url: e.url, sourceName: e.sourceName, source: e.source, opened: 0, saved: false, first: e.at, last: e.at };
      if (e.k === 'save') s.saved = true; else s.opened++;
      s.last = e.at;
      stories.set(e.id, s);
    }
    const list = [...stories.values()];
    const openedStories = list.filter((s) => s.opened > 0);

    const out = {
      windowDays, from, now,
      totals: { opened: openedStories.length, saved: list.filter((s) => s.saved).length, stories: list.length, events: events.length },
      historySince: history.length ? Math.min(...history.map((e) => e.at)) : null,
      enough: list.length >= MIN_STORIES,
      topics: [], sources: [], observations: [], countermeasures: [], triggers: [],
    };
    if (!list.length) return out;

    // ---- main topics (by subject, so "Gaza ceasefire" and "Gaza hostages" count together)
    const byCore = new Map();
    for (const s of list) {
      const seen = new Set();
      for (const t of topicsOf(s.title)) {
        if (seen.has(t.core)) continue;
        seen.add(t.core);
        const c = byCore.get(t.core) || { label: t.core, count: 0, titles: [], labels: new Set() };
        c.count++;
        c.titles.push(s.title);
        c.labels.add(t.label);
        byCore.set(t.core, c);
      }
    }
    out.topics = [...byCore.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 6)
      .map((c) => ({ label: c.label, count: c.count, titles: c.titles.slice(-4).reverse(), related: [...c.labels].filter((l) => l !== c.label).slice(0, 3) }));
    const noTopic = list.filter((s) => !topicsOf(s.title).length).length;

    // ---- sources you return to (stories, and on how many different days)
    const bySource = new Map();
    for (const s of list) {
      const name = s.sourceName || s.source || 'Unknown';
      const c = bySource.get(name) || { name, count: 0, days: new Set(), lean: leanOf(name) };
      c.count++;
      for (const e of events) if (e.id === s.id) c.days.add(new Date(e.at).toDateString());
      bySource.set(name, c);
    }
    out.sources = [...bySource.values()].sort((a, b) => b.count - a.count || b.days.size - a.days.size).slice(0, 6)
      .map((c) => ({ name: c.name, count: c.count, days: c.days.size, lean: c.lean, leanWord: c.lean == null ? null : LEAN_WORD[c.lean] }));

    const obs = out.observations;
    const coreOf = (title) => topicsOf(title).map((t) => t.core);

    // ---- doomscrolling: many stories on one subject in one sitting
    const sittings = [];
    for (const e of opens) {
      const cur = sittings[sittings.length - 1];
      if (cur && e.at - cur.end <= SITTING_GAP_MS) { cur.events.push(e); cur.end = e.at; } else sittings.push({ start: e.at, end: e.at, events: [e] });
    }
    const streaks = [];
    for (const st of sittings) {
      const per = new Map();
      for (const e of st.events) {
        for (const c of new Set(coreOf(e.title))) {
          const x = per.get(c) || new Map();
          x.set(e.id, e);
          per.set(c, x);
        }
      }
      for (const [core, m] of per) if (m.size >= STREAK_MIN) streaks.push({ core, stories: [...m.values()], start: st.start, end: st.end });
    }
    streaks.sort((a, b) => b.stories.length - a.stories.length);
    const seenStreak = new Set();
    for (const s of streaks) {
      if (seenStreak.has(s.core)) continue;
      seenStreak.add(s.core);
      const n = s.stories.length;
      obs.push({
        kind: 'doomscroll',
        headline: `Possible doomscrolling streak: you opened ${plural(n, 'story', 'stories')} about ${s.core} in one sitting.`,
        evidence: [`${fmtDay(s.start)}, ${fmtTime(s.start)}–${fmtTime(s.end)}`, ...quoteList(s.stories.map((e) => e.title).reverse())],
      });
      out.triggers.push({ kind: 'crisis', core: s.core, count: n });
    }

    // ---- lean
    const rated = list.map((s) => ({ s, lean: leanOf(s.sourceName) })).filter((x) => x.lean != null);
    const right = rated.filter((x) => x.lean > 0);
    const left = rated.filter((x) => x.lean < 0);
    const tally = (xs) => {
      const m = new Map();
      xs.forEach((x) => m.set(x.s.sourceName, (m.get(x.s.sourceName) || 0) + 1));
      return [...m].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} (${c})`).join(', ');
    };
    if (rated.length >= LEAN_MIN) {
      if (right.length / rated.length >= LEAN_SHARE) {
        obs.push({ kind: 'lean', headline: 'Your reading leaned conservative this week.', evidence: [`${right.length} of ${rated.length} stories from outlets with a known lean came from right-leaning ones: ${tally(right)}.`, 'Leanings are rough outlet ratings, not a judgment of each story.'] });
        out.triggers.push({ kind: 'lean', side: 'right', share: right.length / rated.length });
      } else if (left.length / rated.length >= LEAN_SHARE) {
        obs.push({ kind: 'lean', headline: 'Your reading leaned liberal this week.', evidence: [`${left.length} of ${rated.length} stories from outlets with a known lean came from left-leaning ones: ${tally(left)}.`, 'Leanings are rough outlet ratings, not a judgment of each story.'] });
        out.triggers.push({ kind: 'lean', side: 'left', share: left.length / rated.length });
      } else {
        obs.push({ kind: 'lean', headline: 'A fairly mixed diet: no single viewpoint dominated.', evidence: [`Of ${rated.length} stories from outlets with a known lean: ${right.length} right-leaning, ${rated.length - right.length - left.length} center, ${left.length} left-leaning.`] });
      }
    } else if (list.length) {
      obs.push({ kind: 'lean-thin', headline: 'Too early to call a lean.', evidence: [`Only ${plural(rated.length, 'story', 'stories')} came from outlets Watchtower has a rating for; it needs at least ${LEAN_MIN}.`] });
    }

    // ---- one source doing most of the talking
    const top = out.sources[0];
    if (top && list.length >= MIN_STORIES && top.count / list.length >= 0.6) {
      obs.push({ kind: 'source', headline: `${top.name} is doing most of the talking.`, evidence: [`${top.count} of ${list.length} stories you opened or saved came from ${top.name}, across ${plural(top.days, 'day')}.`] });
    }

    // ---- one-track week
    const tt = out.topics[0];
    if (tt && list.length >= MIN_STORIES && tt.count / list.length >= 0.4 && !seenStreak.has(tt.label)) {
      obs.push({ kind: 'focus', headline: `One-track week: ${tt.label} took up ${Math.round((tt.count / list.length) * 100)}% of your reading.`, evidence: [`${tt.count} of ${list.length} stories.`, ...quoteList(tt.titles, 3)] });
      out.triggers.push({ kind: 'crisis', core: tt.label, count: tt.count, mild: true });
    }

    // ---- night owl
    const late = opens.filter((e) => { const h = new Date(e.at).getHours(); return h >= 0 && h < 5; });
    if (late.length >= 4) {
      obs.push({ kind: 'late', headline: `Night-owl hours: ${late.length} stories opened between midnight and 5 a.m.`, evidence: quoteList([...new Set(late.map((e) => e.title))].reverse(), 3) });
    }

    // ---- saved for later, still later
    const savedEvents = saves.filter((s) => !events.some((e) => e.id === s.id && e.k !== 'save' && e.at > s.at));
    if (saves.length >= 3 && savedEvents.length === saves.length) {
      obs.push({ kind: 'backlog', headline: `Saved for later, still later: you saved ${plural(saves.length, 'story', 'stories')} and haven't opened any of them since.`, evidence: quoteList(saves.map((e) => e.title).reverse(), 3) });
    }

    // ---- follows you never open
    if (openedStories.length >= MIN_STORIES) {
      for (const f of prefs.follows) {
        const any = openedStories.some((s) => WT.matches(f, s.title));
        if (!any) obs.push({ kind: 'ignored-follow', headline: `You follow ${f}, but didn't open a single ${f} story this week.`, evidence: [`${plural(openedStories.length, 'story', 'stories')} opened, none matching “${f}”. Unfollow it in Topics if it no longer matters to you.`] });
      }
    }

    if (noTopic && list.length) out.untopical = noTopic;
    if (out.enough && !obs.some((o) => !/thin/.test(o.kind) && o.kind !== 'lean')) {
      obs.push({ kind: 'calm', headline: 'Nothing alarming. A steady, varied week.', evidence: [`${list.length} stories across ${out.topics.length || 'no clear'} main topics and ${out.sources.length} sources.`] });
    }

    out.countermeasures = countermeasures(out, { pool, prefs, stories });
    return out;
  }

  /** Specific stories to suggest, each with a reason, picked from what Watchtower has loaded. */
  function countermeasures(rep, { pool, prefs, stories }) {
    const seenIds = new Set(stories.keys());
    const used = new Set();
    const candidates = WT.dedupe(pool.filter((it) => it && it.url && it.title && !seenIds.has(it.id)));
    const out = [];
    const take = (it, reason, kind) => {
      if (!it || used.has(it.id)) return false;
      used.add(it.id);
      out.push({ item: it, reason, kind });
      return true;
    };
    const about = (core) => candidates.filter((it) => topicsOf(it.title).some((t) => t.core === core || t.label === core));
    const lean = rep.triggers.find((x) => x.kind === 'lean');
    const otherSide = (it) => {
      const v = leanOf(it.sourceName);
      return lean && v != null && (lean.side === 'right' ? v <= 0 : v >= 0) ? v : null;
    };
    let angled = 0; // suggestions that also come from outside your usual lean
    const angleNote = (it) => {
      const v = otherSide(it);
      if (v == null) return '';
      angled++;
      return ` It also comes from ${it.sourceName} (rated ${LEAN_WORD[v]}), outside your usual outlets.`;
    };

    for (const t of rep.triggers.filter((x) => x.kind === 'crisis')) {
      const on = about(t.core);
      const why = t.mild ? `${t.core} took up much of your week` : `You opened ${t.count} ${t.core} stories in one sitting`;
      const exp = on.find((it) => EXPLAINER.test(it.title));
      const sol = on.find((it) => it !== exp && SOLUTIONS.test(it.title));
      let any = false;
      if (exp) any = take(exp, `${why}. This one steps back and explains, instead of adding another update.` + angleNote(exp), 'explainer') || any;
      if (sol) any = take(sol, `${why}. This is reporting on relief, recovery or a way out, not just the latest damage.` + angleNote(sol), 'solutions') || any;
      // a different topic you already follow
      const other = prefs.follows.find((f) => WT.topicKey(f) !== WT.topicKey(t.core) && candidates.some((it) => WT.matches(f, it.title) && !used.has(it.id)));
      if (other) any = take(candidates.find((it) => WT.matches(other, it.title) && !used.has(it.id)), `A change of scene: you follow ${other}, and this is the newest ${other} story Watchtower has.`, 'change') || any;
      if (!any) out.push({ item: null, kind: 'none', reason: `${why}. Nothing loaded right now explains it or covers recovery. Try searching “${t.core} explained”.` });
    }

    if (lean) {
      const cores = rep.topics.slice(0, 3).map((t) => t.label);
      const want = lean.side === 'right' ? (v) => v <= 0 : (v) => v >= 0;
      const other = candidates
        .map((it) => ({ it, lean: leanOf(it.sourceName), cores: topicsOf(it.title).map((t) => t.core) }))
        .filter((x) => x.lean != null && want(x.lean) && x.cores.some((c) => cores.includes(c)))
        .sort((a, b) => Math.abs(a.lean) - Math.abs(b.lean)); // center first
      const sideWord = lean.side === 'right' ? 'right-leaning' : 'left-leaning';
      let n = 0;
      for (const x of other) {
        const c = x.cores.find((cc) => cores.includes(cc));
        if (take(x.it, `Same subject (${c}) from another angle: most of your reading came from ${sideWord} outlets, and ${x.it.sourceName} is rated ${LEAN_WORD[x.lean]}.`, 'angle')) n++;
        if (n >= 2) break;
      }
      const allCores = rep.topics.map((t) => t.label);
      const prim = candidates.find((it) => isPrimary(it.sourceName) && !used.has(it.id) && topicsOf(it.title).some((t) => allCores.includes(t.core)));
      if (prim) take(prim, `Primary source: this comes straight from ${prim.sourceName}, so you can read the original instead of anyone's take on it.`, 'primary');
      if (!n && !prim && !angled) out.push({ item: null, kind: 'none', reason: `Your reading leaned ${lean.side === 'right' ? 'conservative' : 'liberal'}, but nothing loaded right now covers your main topics from another angle. Try searching one of them.` });
    }
    return out.slice(0, 8);
  }

  return { analyze, leanOf, isPrimary, LEAN_WORD, _consts: { MIN_STORIES, STREAK_MIN, LEAN_MIN, SITTING_GAP_MS } };
});
