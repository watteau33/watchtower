/* Watchtower front end. Preferences live in localStorage for this first version. */
(function () {
  'use strict';
  const { STORAGE_KEY } = WT;
  const CACHE_KEY = 'watchtower:last-headlines';
  const REFRESH_MS = 5 * 60 * 1000;
  const SEVEN_DAYS = 7 * 24 * 3600 * 1000;

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const ICON = {
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    save: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4z"/></svg>',
    x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };
  const SOURCE_COLOR = { drudge: 'var(--drudge)', npr: 'var(--npr)', pbs: 'var(--pbs)' };
  const SHORT_NAME = { drudge: 'Drudge', npr: 'NPR', pbs: 'PBS' };

  // ---- state & storage --------------------------------------------------------

  let storageOk = true;
  function loadPrefs() {
    try {
      return WT.sanitizePrefs(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    } catch {
      return WT.defaultPrefs();
    }
  }
  const FOLLOW_CACHE_KEY = 'watchtower:follow-results';
  const S = {
    prefs: loadPrefs(),
    data: null,
    apiError: null,
    query: '',
    loading: false,
    lastLoad: 0,
    // Google News search for whatever is typed in the search box
    search: { token: 0, query: '', loading: false, results: [], error: null },
    // Stories pulled in by followed topics (shown in For you)
    follow: { items: [], via: {}, failed: [], error: null, sig: '', loading: false, queued: false, fetchedAt: 0 },
    // Showing Your Watchtower Report instead of the headlines (#report)
    report: location.hash === '#report',
  };
  if (S.report) document.title = 'Your Watchtower Report';
  try {
    const fc = JSON.parse(localStorage.getItem(FOLLOW_CACHE_KEY));
    if (fc && Array.isArray(fc.items)) Object.assign(S.follow, { items: fc.items, via: fc.via || {}, sig: fc.sig || '', fetchedAt: fc.fetchedAt || 0 });
  } catch { /* cache is optional */ }
  try {
    S.data = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (!S.data || !Array.isArray(S.data.items)) S.data = null;
  } catch { S.data = null; }
  WT.pruneFirstSeen(S.prefs, Date.now(), SEVEN_DAYS);

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(S.prefs));
      if (!storageOk) { storageOk = true; renderNotice(); }
    } catch {
      if (storageOk) { storageOk = false; renderNotice(); }
    }
  }

  // ---- data ---------------------------------------------------------------------

  async function load(force) {
    if (S.loading) return;
    S.loading = true;
    $('refresh').disabled = true;
    $('refresh').textContent = 'Refreshing…';
    try {
      const res = await fetch('/api/headlines' + (force ? '?refresh=1' : ''), {
        cache: 'no-store',
        signal: AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data || !Array.isArray(data.items) || !Array.isArray(data.sources)) throw new Error('unexpected response');
      S.data = data;
      S.apiError = null;
      S.lastLoad = Date.now();
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* cache is optional */ }
    } catch (e) {
      S.apiError = e.name === 'TimeoutError' ? 'The Watchtower server took too long to answer.' : "Couldn't reach the Watchtower server.";
    } finally {
      S.loading = false;
      $('refresh').disabled = false;
      $('refresh').textContent = 'Refresh';
      render();
    }
  }

  // ---- derived lists --------------------------------------------------------------

  function order(items, p, now) {
    const all = WT.withTimes(items, p, now);
    return p.view === 'latest' ? WT.latest(all) : WT.rank(all, p, now);
  }

  /** The main feed, plus (in For you) stories found by followed topics, with repeats removed. */
  function pool() {
    const p = S.prefs;
    const hidden = new Set(p.hiddenSources);
    const main = ((S.data && S.data.items) || []).filter((i) => !hidden.has(i.source));
    if (p.view !== 'foryou') return main;
    const extras = S.follow.items.filter((it) => (it.via || []).some((v) => WT.isFollowing(p, v)));
    return WT.dedupe(main.concat(extras)).map((it) => {
      const via = [...new Set(WT.itemKeys(it).flatMap((k) => S.follow.via[k] || []))].filter((v) => WT.isFollowing(p, v));
      return via.length ? { ...it, via } : it;
    });
  }

  /** Google News results for the query currently in the box, or null if they haven't arrived. */
  function googleFor(q) {
    const s = S.search;
    if (s.query !== q || !s.results.length) return null;
    const items = WT.dedupe(s.results.flatMap((r) => r.items));
    return { items, keys: new Set(items.flatMap((it) => WT.itemKeys(it))) };
  }

  /** local: matches among stories already loaded. fresh: Google News stories that aren't loaded yet. */
  function currentItems() {
    const now = Date.now();
    const p = S.prefs;
    if (p.view === 'saved') {
      const saved = p.bookmarks.map((b) => ({ ...b, t: b.savedAt || 0, approx: false }));
      return { local: WT.search(saved, S.query), fresh: [] };
    }
    const before = Object.keys(p.firstSeen).length;
    const ordered = order(pool(), p, now);
    let out = { local: ordered, fresh: [] };
    // Topics are kept short in For you and Latest. A search still finds them, since it asks for them by name.
    if (!S.query) {
      const left = WT.limitStories(ordered, p, now, p.view === 'foryou'); // More and follows are limited in For you; Less in both
      const hidden = [];
      const kept = ordered.filter((it) => { const w = left.get(it.id); if (w) hidden.push(w); return !w; });
      out = { local: S.showLess ? ordered : kept, fresh: [], hidden };
    }
    if (S.query) {
      const g = googleFor(S.query);
      const matched = new Set(WT.search(ordered, S.query));
      const local = ordered.filter((it) => matched.has(it) || (g && WT.itemKeys(it).some((k) => g.keys.has(k))));
      let fresh = [];
      if (g) {
        const known = new Set();
        ((S.data && S.data.items) || []).concat(ordered).forEach((it) => WT.itemKeys(it).forEach((k) => known.add(k)));
        fresh = order(WT.dedupe(g.items, known), p, now);
      }
      out = { local, fresh };
    }
    if (Object.keys(p.firstSeen).length !== before) save();
    return out;
  }

  const isSaved = (id) => S.prefs.bookmarks.some((b) => b.id === id);

  // ---- rendering ----------------------------------------------------------------------

  function iconButton(kind, label, pressed, onClick) {
    const b = el('button', 'ic ' + kind);
    b.type = 'button';
    b.innerHTML = ICON[kind === 'save' ? 'save' : kind];
    b.setAttribute('aria-label', label);
    b.title = label;
    if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', onClick);
    return b;
  }

  function rowEl(it, mode) {
    const now = Date.now();
    const li = el('li', 'row');
    li.dataset.id = it.id;

    const src = el('div', 'src');
    src.style.setProperty('--tick', SOURCE_COLOR[it.source] || 'var(--other)');
    src.append(el('span', 'src-name', SHORT_NAME[it.source] || it.sourceName || it.source));
    let when;
    if (mode === 'saved') when = 'Saved ' + WT.timeAgo(it.savedAt || now, now);
    else if (it.approx) when = 'Seen ' + WT.timeAgo(it.t, now);
    else when = WT.timeAgo(it.t, now);
    const time = el('time', null, when);
    if (mode !== 'saved') time.dateTime = new Date(it.t).toISOString();
    src.append(time);

    const body = el('div', 'body');
    const a = el('a', 'hl', it.title);
    a.href = it.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    wireHeadline(a, it);
    body.append(a);
    if (mode === 'foryou' && it.reason && it.reason.length) body.append(el('p', 'why', 'Following ' + it.reason.join(', ')));

    const acts = el('div', 'acts');
    const vote = S.prefs.storyVotes[it.id] || 0;
    acts.append(
      iconButton('up', 'More like this', vote === 1, () => onVote(it, 1)),
      iconButton('down', 'Less like this', vote === -1, () => onVote(it, -1)),
      iconButton('save', isSaved(it.id) ? 'Remove bookmark' : 'Bookmark', isSaved(it.id), () => onSave(it)),
    );
    li.append(src, body, acts);
    return li;
  }

  function renderTabs() {
    document.querySelectorAll('.tabs [role=tab]').forEach((b) => {
      const on = !S.report && b.dataset.view === S.prefs.view;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $('saved-count').textContent = S.prefs.bookmarks.length ? '(' + S.prefs.bookmarks.length + ')' : '';
  }

  function renderSources() {
    const wrap = $('sources');
    wrap.textContent = '';
    if (!S.data) return;
    const hidden = new Set(S.prefs.hiddenSources);
    for (const s of S.data.sources) {
      const down = s.status === 'down';
      const b = el('button', 'chip' + (down ? ' down' : ''));
      b.type = 'button';
      b.style.setProperty('--c', SOURCE_COLOR[s.id] || 'var(--other)');
      b.textContent = SHORT_NAME[s.id] || s.name;
      if (down) {
        b.textContent += ' is down';
        b.title = s.name + ' is down: ' + s.error + '. Click to retry.';
        b.addEventListener('click', () => load(true));
      } else {
        b.setAttribute('aria-pressed', String(!hidden.has(s.id)));
        b.title = (hidden.has(s.id) ? 'Show ' : 'Hide ') + s.name + ' (' + s.count + ' headlines)';
        b.addEventListener('click', () => {
          const h = new Set(S.prefs.hiddenSources);
          if (h.has(s.id)) h.delete(s.id); else h.add(s.id);
          S.prefs.hiddenSources = [...h];
          save();
          render();
        });
      }
      wrap.append(b);
    }
  }

  function renderNotice() {
    const n = $('notice');
    n.textContent = '';
    const lines = []; // { text, retry }
    if (S.apiError) lines.push({ text: S.apiError + (S.data ? ' Showing the last headlines this browser saved.' : ''), retry: () => load(true) });
    if (S.data) {
      for (const s of S.data.sources) {
        if (s.status === 'down') lines.push({ text: s.name + ' is down (' + s.error + '). The other sources are still shown.', retry: () => load(true) });
        else if (s.status === 'stale') lines.push({ text: s.name + " couldn't be refreshed (" + s.error + '). Showing its headlines from ' + WT.timeAgo(s.fetchedAt, Date.now()) + '.', retry: () => load(true) });
      }
    }
    if (S.query && S.search.query === S.query && !S.search.loading) {
      if (S.search.error) lines.push({ text: 'Google News search failed (' + S.search.error + '). Showing matches from the headlines already loaded' + (S.search.results.some((r) => r.items.length) ? ' and the earlier search results.' : '.'), retry: () => runSearch(true) });
      for (const r of S.search.results) {
        if (!r.ok) lines.push(failLine('Google News search for “' + r.term + '”', '“' + r.term + '”', r, () => runSearch(true)));
      }
    }
    if (S.follow.error) lines.push({ text: "Couldn't check Google News for your followed topics (" + S.follow.error + '). Showing what was found last time.', retry: () => loadFollows(true) });
    for (const r of S.follow.failed) {
      lines.push(failLine('Followed topic “' + r.term + '”', 'followed topic “' + r.term + '”', r, () => loadFollows(true)));
    }
    if (!storageOk) lines.push({ text: "This browser blocked saving, so your topics, votes and bookmarks won't last past this tab." });
    n.hidden = lines.length === 0;
    const now = Date.now();
    let nextRetry = Infinity;
    for (const l of lines) {
      const d = el('div', null, l.text);
      if (l.retry) {
        const r = el('button', null, 'Retry');
        r.type = 'button';
        if (l.retryAt && l.retryAt > now) {
          r.disabled = true;
          r.title = 'Google News asked Watchtower to wait. Retry opens at ' + WT.retryLabel(l.retryAt, now) + '.';
          nextRetry = Math.min(nextRetry, l.retryAt);
        }
        r.addEventListener('click', l.retry);
        d.append(' ', r);
      }
      n.append(d);
    }
    // Re-render when the earliest wait ends so the text and the Retry button update.
    clearTimeout(retryTimer);
    if (nextRetry < Infinity) retryTimer = setTimeout(renderNotice, Math.min(nextRetry - now + 250, 60 * 1000));
  }

  let retryTimer;
  /** Notice for one failed search term. Rate limits say when a retry is allowed. */
  function failLine(what, short, r, retry) {
    const kept = r.items.length ? ' Showing its earlier results.' : '';
    if (!r.rateLimited) return { text: what + ' failed (' + r.error + ').' + kept, retry };
    const when = WT.retryLabel(r.retryAt, Date.now());
    return {
      text: 'Google News is rate-limiting searches, so ' + short + " wasn't updated (" + r.error + ').' + kept +
        (when ? ' You can retry at ' + when + '.' : ' You can retry now.'),
      retry,
      retryAt: r.retryAt,
    };
  }

  function renderSearchControls(freshCount) {
    const status = $('search-status');
    const btn = $('follow-search');
    const terms = WT.parseTerms(S.query);
    const searching = S.query && S.prefs.view !== 'saved' && terms.length && S.query.length >= 2;
    let text = '';
    if (searching) {
      const mine = S.search.query === S.query;
      if (!mine || S.search.loading) text = 'Searching Google News…';
      else if (!S.search.error && S.search.results.some((r) => r.ok || r.items.length)) {
        text = freshCount ? 'Google News added ' + freshCount + ' new ' + (freshCount === 1 ? 'story' : 'stories') + '.' : "Google News had nothing new beyond what's listed.";
      }
    }
    status.textContent = text;
    btn.hidden = !(S.query && S.prefs.view !== 'saved' && terms.length);
    if (!btn.hidden) {
      const all = terms.every((t) => WT.isFollowing(S.prefs, t));
      btn.textContent = all ? 'Following ✓ (undo)' : 'Follow this search';
      btn.setAttribute('aria-pressed', String(all));
      btn.title = all ? 'Stop following ' + terms.join(', ') : 'Keep bringing new stories about ' + terms.join(' and ') + ' into For you';
    }
  }

  /** "12 stories hidden by Less: tariffs, Elon Musk. Show · Manage" */
  function renderLessLine(hidden) {
    const box = $('less-line');
    box.textContent = '';
    box.hidden = !hidden.length;
    if (!hidden.length) return;
    const counts = new Map();
    hidden.forEach((w) => counts.set(w, (counts.get(w) || 0) + 1));
    const names = [...counts].sort((a, b) => b[1] - a[1]).map(([w]) => w);
    const n = hidden.length;
    const more = names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '';
    box.append(n + (n === 1 ? ' story' : ' stories') + (S.showLess ? ' normally hidden to keep topics short: ' : ' hidden to keep topics short: ') + names.slice(0, 3).join(', ') + more + '. ');
    const show = el('button', 'link', S.showLess ? 'Hide them' : 'Show');
    show.type = 'button';
    show.addEventListener('click', () => { S.showLess = !S.showLess; render(); });
    const manage = el('button', 'link', 'Manage');
    manage.type = 'button';
    manage.addEventListener('click', openTopics);
    box.append(show, ' ', manage);
  }

  function render() {
    renderTabs();
    renderSources();
    renderNotice();

    const inReport = !!S.report;
    $('report').hidden = !inReport;
    $('list').hidden = inReport;
    document.querySelector('.meta-row').hidden = inReport;
    if (inReport) $('report-link').setAttribute('aria-current', 'page'); else $('report-link').removeAttribute('aria-current');
    if (inReport) { $('empty').hidden = true; renderReport(); return; }

    const mode = S.prefs.view;
    const { local: items, fresh, hidden = [] } = currentItems();
    renderLessLine(hidden);
    const list = $('list');
    list.textContent = '';
    const frag = document.createDocumentFragment();
    items.forEach((it) => frag.append(rowEl(it, mode)));
    if (fresh.length) {
      frag.append(el('li', 'group', 'From Google News: ' + fresh.length + ' new ' + (fresh.length === 1 ? 'story' : 'stories') + ' not in your feed yet'));
      fresh.forEach((it) => frag.append(rowEl(it, mode)));
    }
    list.append(frag);

    // meta + empty states
    const meta = $('meta');
    const empty = $('empty');
    const shown = items.length + fresh.length;
    empty.hidden = shown > 0;
    const total = mode === 'saved' ? S.prefs.bookmarks.length : (S.data ? S.data.items.filter((i) => !S.prefs.hiddenSources.includes(i.source)).length : 0);
    if (S.query) meta.textContent = items.length + ' of ' + total + ' ' + (mode === 'saved' ? 'saved stories' : 'headlines') + ' match “' + S.query + '”';
    else if (mode === 'saved') meta.textContent = total ? total + ' saved ' + (total === 1 ? 'story' : 'stories') : '';
    else if (S.data) meta.textContent = total + ' headlines, updated ' + WT.timeAgo(S.data.generatedAt, Date.now());
    else meta.textContent = '';
    renderSearchControls(fresh.length);

    if (!shown) {
      if (S.query) empty.textContent = 'No ' + (mode === 'saved' ? 'saved stories' : 'headlines') + ' match “' + S.query + '”.';
      else if (mode === 'saved') empty.textContent = 'No saved stories yet. Use the bookmark on any headline to keep it here.';
      else if (!S.data) empty.textContent = S.loading ? 'Loading headlines…' : 'No headlines yet. Check that the Watchtower server is running, then refresh.';
      else if (S.data.sources.every((s) => s.status === 'down')) empty.textContent = 'Every source is down right now. Try Refresh in a minute.';
      else if (hidden.length) empty.textContent = 'Every story here is hidden to keep topics short. Use Show above to see them.';
      else empty.textContent = 'All sources are switched off. Turn one back on above.';
    }
  }

  // ---- Google News: the search box and followed topics --------------------------------------

  const apiUrl = (terms, force) => '/api/search?' + terms.map((t) => 'q=' + encodeURIComponent(t)).join('&') + (force ? '&refresh=1' : '');
  const fetchSearch = async (terms, force) => {
    const res = await fetch(apiUrl(terms, force), { cache: 'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !Array.isArray(data.results)) throw new Error((data && data.error) || 'HTTP ' + res.status);
    return data;
  };
  const errText = (e) => (e && e.name === 'TimeoutError' ? 'timed out' : e && e.name === 'TypeError' ? "couldn't reach the Watchtower server" : (e && e.message) || 'unknown error');

  let searchTimer;
  function scheduleSearch(immediate) {
    clearTimeout(searchTimer);
    const terms = WT.parseTerms(S.query);
    if (!terms.length || S.query.length < 2 || S.prefs.view === 'saved') {
      S.search.token++; // drop anything still in flight
      S.search.loading = false;
      return;
    }
    searchTimer = setTimeout(() => runSearch(false), immediate ? 0 : 450);
  }

  async function runSearch(force) {
    const q = S.query;
    const terms = WT.parseTerms(q).slice(0, 5);
    if (!terms.length) return;
    const token = ++S.search.token;
    const prev = S.search.query === q ? S.search.results : [];
    const prevFor = (t) => (prev.find((r) => WT.topicKey(r.term) === WT.topicKey(t)) || {}).items;
    S.search = { token, query: q, loading: true, results: prev, error: null };
    render();
    try {
      const data = await fetchSearch(terms, force);
      if (token !== S.search.token) return; // the box changed while we waited
      S.search = { token, query: q, loading: false, results: WT.keepPrevious(data.results, prevFor), error: null };
    } catch (e) {
      if (token !== S.search.token) return;
      S.search = { token, query: q, loading: false, results: prev, error: errText(e) };
    }
    render();
  }

  const followSig = () => WT.activeFollows(S.prefs).map(WT.topicKey).sort().join('|');
  function cacheFollows() {
    try {
      localStorage.setItem(FOLLOW_CACHE_KEY, JSON.stringify({ items: S.follow.items.slice(0, 100), via: S.follow.via, sig: S.follow.sig, fetchedAt: S.follow.fetchedAt }));
    } catch { /* cache is optional */ }
  }

  async function loadFollows(force) {
    const terms = WT.activeFollows(S.prefs).slice(0, 10); // topics voted below zero are not searched for
    const sig = followSig();
    if (S.follow.loading) { S.follow.queued = true; return; }
    if (!terms.length) {
      S.follow = { items: [], via: {}, failed: [], error: null, sig, loading: false, queued: false, fetchedAt: Date.now() };
      cacheFollows();
      render();
      return;
    }
    S.follow.loading = true;
    try {
      const data = await fetchSearch(terms, force);
      const results = WT.keepPrevious(data.results, (t) => S.follow.items.filter((i) => (i.via || []).some((v) => WT.topicKey(v) === WT.topicKey(t))));
      const byKey = new Map();
      const via = {};
      for (const r of results) {
        for (const it of r.items) {
          const keys = WT.itemKeys(it);
          keys.forEach((k) => { via[k] = [...new Set((via[k] || []).concat(r.term))]; });
          const ex = byKey.get(keys[0]);
          if (ex) ex.via = [...new Set(ex.via.concat(r.term))];
          else byKey.set(keys[0], { ...it, via: [r.term] });
        }
      }
      S.follow = { items: WT.dedupe([...byKey.values()]).slice(0, 150), via, failed: results.filter((r) => !r.ok), error: null, sig, loading: false, queued: S.follow.queued, fetchedAt: Date.now() };
      cacheFollows();
    } catch (e) {
      S.follow.error = errText(e);
      S.follow.loading = false;
    }
    const again = S.follow.queued && followSig() !== S.follow.sig;
    S.follow.queued = false;
    render();
    if (again) loadFollows(false);
  }

  function syncFollows() {
    if (followSig() !== S.follow.sig) loadFollows(false);
  }

  function refreshAll(force) {
    load(force);
    if (S.prefs.follows.length) loadFollows(force);
    if (S.query && S.prefs.view !== 'saved') runSearch(force);
  }

  // ---- toast ---------------------------------------------------------------------------

  let toastTimer;
  function toast(text, action, ms) {
    $('toast-text').textContent = text;
    const b = $('toast-action');
    b.hidden = !action;
    b.onclick = action ? () => { hideToast(); action.fn(); } : null;
    if (action) b.textContent = action.label;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, ms || 5000);
  }
  function hideToast() { $('toast').hidden = true; }

  // ---- actions ---------------------------------------------------------------------------

  function setPressed(row, cls, v) {
    const b = row && row.querySelector('.ic.' + cls);
    if (b) b.setAttribute('aria-pressed', String(v));
  }

  /** Names seen in the headlines loaded right now. */
  const feedNames = () => WT.knownNames(((S.data && S.data.items) || []).concat(S.follow.items, S.search.results.flatMap((r) => r.items)).map((i) => i.title));

  function onVote(it, value) {
    const before = S.prefs.storyVotes[it.id] || 0;
    const names = feedNames();
    const r = WT.voteStory(S.prefs, it, value, Date.now(), names);
    save();
    const row = document.querySelector('.row[data-id="' + it.id + '"]');
    setPressed(row, 'up', r.vote === 1);
    setPressed(row, 'down', r.vote === -1);
    if (r.vote === 0) { toast('Vote removed.'); return; }
    if (r.vote === -1) { onLess(it, r, before); return; }
    let text = 'More like this';
    if (r.topics.length) text += '. Showing the 3 newest stories from the last day about ' + r.topics.join(', ');
    if (r.topics.length) text += '.';
    else if (r.followed.length) text += '. Already following ' + r.followed.join(', ') + '.';
    else text += '. No clear topic in this headline, so only this story was marked.';
    // Don't move rows under the cursor; offer to re-rank instead.
    toast(text, S.prefs.view === 'foryou' ? { label: 'Re-rank now', fn: render } : null, 6000);
  }

  /** Less takes effect straight away: the story and others like it leave the list, with Undo. */
  function onLess(it, r, before) {
    const state = (label) => { const k = WT.topicKey(label); return S.prefs.learned[k] ? WT.lessState(k, S.prefs.learned[k]) : null; };
    const gone = r.topics.filter((t) => state(t) === 'hidden');
    const lower = r.topics.filter((t) => state(t) === 'lowered');
    const cap = (t) => (WT.learnedScore(S.prefs.learned[WT.topicKey(t)]) <= -2 ? 'only the newest story' : 'only the 2 newest stories');
    let text = gone.length
      ? gone.map((t) => 'Showing ' + cap(t) + ' about ' + t).join('. ') + ', from the last 3 days.'
      : 'Hiding this story, and showing just one other like it.';
    if (lower.length) text += ' Fewer about ' + lower.join(', ') + '.';
    const inFeed = !S.query && S.prefs.view !== 'saved';
    if (inFeed) render();
    if (r.followed.length) {
      toast(text + ' You still follow ' + r.followed.join(', ') + '.', { label: 'Unfollow', fn: () => {
        r.followed.forEach((f) => WT.removeFollow(S.prefs, f));
        // With the follow gone, count this vote again, and hide what was just unfollowed.
        WT.voteStory(S.prefs, it, -1);
        WT.voteStory(S.prefs, it, -1, Date.now(), feedNames());
        r.followed.flatMap((f) => WT.topicsFor(f)).forEach((t) => WT.nudgeLearned(S.prefs, t.key, -1));
        save();
        render();
        syncFollows();
      } }, 9000);
      return;
    }
    toast(text, { label: 'Undo', fn: () => {
      if (S.prefs.storyVotes[it.id] === -1) WT.voteStory(S.prefs, it, before === 1 ? 1 : -1, Date.now(), feedNames());
      save();
      render();
    } }, 8000);
  }

  function onSave(it) {
    const p = S.prefs;
    const i = p.bookmarks.findIndex((b) => b.id === it.id);
    if (i >= 0) {
      const [removed] = p.bookmarks.splice(i, 1);
      save();
      if (p.view === 'saved') render(); else { setPressed(document.querySelector('.row[data-id="' + it.id + '"]'), 'save', false); renderTabs(); }
      toast('Bookmark removed.', { label: 'Undo', fn: () => { p.bookmarks.splice(i, 0, removed); save(); render(); } });
    } else {
      p.bookmarks.unshift({ id: it.id, source: it.source, sourceName: it.sourceName, title: it.title, url: it.url, time: it.time ?? null, savedAt: Date.now() });
      save();
      logReading('save', it);
      setPressed(document.querySelector('.row[data-id="' + it.id + '"]'), 'save', true);
      const b = document.querySelector('.row[data-id="' + it.id + '"] .ic.save');
      if (b) { b.setAttribute('aria-label', 'Remove bookmark'); b.title = 'Remove bookmark'; }
      renderTabs();
      toast('Saved.');
    }
  }

  // ---- topics sheet ------------------------------------------------------------------------

  function matchCount(phrase) {
    if (!S.data) return 0;
    return S.data.items.filter((i) => WT.matches(phrase, i.title)).length;
  }

  function topicRow(name, sub, score, onMore, onLess, onRemove, removeLabel) {
    const li = el('li', 'topic');
    const nm = el('span', 'topic-name', name);
    if (sub) nm.append(el('span', 'topic-sub', sub));
    const less = iconButton('down', 'Less coverage of ' + name, null, onLess);
    const more = iconButton('up', 'More coverage of ' + name, null, onMore);
    const sc = el('span', 'score', score > 0 ? '+' + score : String(score));
    const rm = iconButton('x', removeLabel, null, onRemove);
    li.append(nm, less, sc, more, rm);
    return li;
  }

  function renderTopics() {
    const p = S.prefs;
    renderTickerSettings();
    const fl = $('follow-list');
    fl.textContent = '';
    p.follows.forEach((f) => {
      const n = matchCount(f);
      fl.append(topicRow(
        f, p.topicVotes[f] < 0 ? 'Paused, ' + (p.topicVotes[f] <= -2 ? '1' : '2') + ' newest, last 3 days' : n + (n === 1 ? ' headline now' : ' headlines now') + ', 3 newest from the last day shown', p.topicVotes[f] || 0,
        () => { WT.voteTopic(p, f, 1); save(); renderTopics(); },
        () => { WT.voteTopic(p, f, -1); save(); renderTopics(); },
        () => { WT.removeFollow(p, f); save(); renderTopics(); },
        'Unfollow ' + f,
      ));
    });
    $('follow-empty').hidden = p.follows.length > 0;

    const ll = $('learned-list');
    ll.textContent = '';
    const learned = Object.entries(p.learned)
      .map(([k, e]) => [k, e, WT.learnedScore(e)])
      .sort((a, b) => Math.abs(b[2]) - Math.abs(a[2]) || a[1].label.localeCompare(b[1].label))
      .slice(0, 40);
    learned.forEach(([k, e, v]) => {
      const n = e.votes.length;
      const row = topicRow(
        e.label, v > 0 ? '3 newest, last day' : { hidden: (v <= -2 ? '1' : '2') + ' newest, last 3 days', lowered: 'Pushed down' }[WT.lessState(k, e)] || null, v,
        () => { WT.nudgeLearned(p, k, 1); save(); renderTopics(); },
        () => { WT.nudgeLearned(p, k, -1); save(); renderTopics(); },
        () => { WT.forgetLearned(p, k); save(); renderTopics(); toast('Forgot ' + e.label + '. Your votes on those stories still count for the stories themselves.'); },
        'Forget ' + e.label,
      );
      // Which votes taught this topic
      const det = el('details', 'from');
      det.append(el('summary', null, n ? 'From ' + n + (n === 1 ? ' vote' : ' votes') + (e.adj ? ', plus ' + (e.adj > 0 ? '+' : '') + e.adj + ' set by hand' : '') : 'Set by hand'));
      const ul = el('ul');
      e.votes.slice().reverse().forEach((vt) => {
        const li = el('li', null, (vt.v > 0 ? 'more: ' : 'less: '));
        li.append(el('q', null, vt.title));
        ul.append(li);
      });
      if (n) det.append(ul);
      row.querySelector('.topic-name').append(det);
      ll.append(row);
    });
    $('learned-empty').hidden = learned.length > 0;
    $('reset-learned').hidden = learned.length === 0;

    const old = WT.legacyWords(p);
    $('legacy').hidden = old.length === 0;
    $('legacy-text').textContent = 'Older versions of Watchtower learned ' + old.length + ' single ' + (old.length === 1 ? 'word' : 'words') + ' from your votes (' + old.slice(0, 6).join(', ') + (old.length > 6 ? ', …' : '') + '). They still nudge rankings. Clearing them keeps your follows, learned topics, votes and saved stories.';
  }

  function openTopics() {
    renderTopics();
    $('topics').showModal();
    $('follow-input').focus();
  }

  // ---- reading history (kept in this browser only) -------------------------------------------

  const HISTORY_KEY = 'watchtower:history';
  const HISTORY_MAX = 2000;
  const HISTORY_DAYS = 90;
  let historyCache = null;

  function readHistory() {
    if (historyCache) return historyCache;
    try {
      const h = JSON.parse(localStorage.getItem(HISTORY_KEY));
      historyCache = Array.isArray(h) ? h.filter((e) => e && typeof e.id === 'string' && typeof e.title === 'string' && Number.isFinite(e.at) && ['open', 'read', 'save'].includes(e.k)) : [];
    } catch { historyCache = []; }
    return historyCache;
  }

  /** Record that a story was opened (preview), read (original article) or saved. */
  function logReading(kind, it) {
    const now = Date.now();
    const h = readHistory().filter((e) => now - e.at < HISTORY_DAYS * SEVEN_DAYS / 7);
    if (h.some((e) => e.id === it.id && e.k === kind && now - e.at < 2 * 60 * 1000)) return; // same thing twice in a row
    h.push({ k: kind, id: it.id, title: it.title, url: it.url, source: it.source, sourceName: it.sourceName, at: now });
    historyCache = h.slice(-HISTORY_MAX);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(historyCache)); } catch { /* history is optional */ }
  }

  function clearHistory() {
    historyCache = [];
    try { localStorage.removeItem(HISTORY_KEY); } catch { /* nothing to clear */ }
  }

  // ---- article preview bubble ------------------------------------------------------------------

  const previewCache = new Map();
  let bubble = null; // { el, anchor, it, scrim }
  const isPhone = () => window.matchMedia('(max-width: 620px)').matches;

  async function loadPreview(it) {
    if (previewCache.has(it.url)) return previewCache.get(it.url);
    // Drudge links to other sites, so the real publisher comes from the page itself.
    const pub = it.source === 'drudge' ? '' : (it.sourceName || '');
    // Every story goes through the same pipeline. The publisher's website and the story's date help it find the
    // article when the link itself doesn't lead to one (Google News links).
    const url = '/api/preview?url=' + encodeURIComponent(it.url) + '&title=' + encodeURIComponent(it.title) + '&publisher=' + encodeURIComponent(pub) +
      (it.publisherUrl ? '&home=' + encodeURIComponent(it.publisherUrl) : '') + (it.time ? '&time=' + it.time : '');
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined });
      // A server started before previews existed answers 404 in plain text; say what fixes it.
      if (res.status === 404) {
        return { basis: 'headline', sentences: [], note: 'Previews need a newer Watchtower server than the one running. Restart Watchtower (Ctrl-C in its terminal, then npm start) and try again.' };
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error((data && data.error) || 'HTTP ' + res.status);
      previewCache.set(it.url, data);
      return data;
    } catch (e) {
      return { basis: 'headline', sentences: [], note: "Watchtower's preview service couldn't be reached (" + errText(e) + ').' };
    }
  }

  function closeBubble(restoreFocus) {
    if (!bubble) return;
    const { el: b, anchor, scrim } = bubble;
    b.remove();
    if (scrim) scrim.remove();
    document.body.classList.remove('bubble-open');
    bubble = null;
    if (restoreFocus && anchor && document.contains(anchor)) anchor.focus({ preventScroll: true });
  }

  function openPreview(it, anchor) {
    if (bubble && bubble.it.id === it.id) { closeBubble(true); return; } // a second click on the same headline closes it
    closeBubble(false);
    logReading('open', it);

    const b = el('div', 'bubble');
    b.setAttribute('role', 'dialog');
    b.setAttribute('aria-label', 'Preview of ' + it.title);
    b.tabIndex = -1;

    const head = el('div', 'bubble-head');
    const pub = el('span', 'bubble-pub', it.source === 'drudge' ? 'via Drudge Report' : (it.sourceName || ''));
    const x = el('button', 'bubble-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close preview');
    x.addEventListener('click', () => closeBubble(true));
    head.append(el('span', 'bubble-grip'), pub, x);

    const body = el('div', 'bubble-body');
    body.append(el('p', 'bubble-loading', 'Reading the article'));

    const foot = el('div', 'bubble-foot');
    const a = el('a', 'bubble-read', 'Read original article ↗');
    a.href = it.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.addEventListener('click', () => logReading('read', it));
    foot.append(a);

    const trail = el('span', 'bubble-trail');
    trail.setAttribute('aria-hidden', 'true');
    trail.append(el('i'), el('i'), el('i'));

    b.append(head, el('p', 'bubble-title', it.title), body, foot, trail);

    let scrim = null;
    if (isPhone()) {
      scrim = el('div', 'bubble-scrim');
      scrim.addEventListener('click', () => closeBubble(true));
      document.body.append(scrim);
      document.body.classList.add('bubble-open');
    }
    document.body.append(b);
    bubble = { el: b, anchor, it, scrim };
    placeBubble();
    b.focus({ preventScroll: true });
    swipeToClose(head);

    loadPreview(it).then((p) => {
      if (!bubble || bubble.it.id !== it.id) return;
      if (it.source === 'drudge' && p.publisher) pub.textContent = p.publisher + ' · via Drudge Report';
      else if (!it.sourceName && p.publisher) pub.textContent = p.publisher;
      fillBubble(body, p);
      // "Read original article" opens the article Watchtower identified (past redirects), or the original link.
      if (p.articleUrl && /^https?:/i.test(p.articleUrl)) a.href = p.articleUrl;
      placeBubble();
    });
  }

  /** Say how much the preview is based on, then show it. */
  function fillBubble(body, p) {
    body.textContent = '';
    const basis = el('p', 'bubble-basis basis-' + p.basis);
    if (p.basis === 'article') basis.textContent = 'From the full article' + (p.words ? ' (~' + p.words + ' words)' : '') + ': ' + p.sentences.length + ' of its own sentences';
    else if (p.basis === 'excerpt') basis.textContent = 'Excerpt only';
    else basis.textContent = 'Headline only';
    body.append(basis);
    if (p.resolved) body.append(el('p', 'bubble-note', 'This link only opens the article inside a browser, so Watchtower found it by ' + p.resolved.how + '.'));
    if (p.note) body.append(el('p', 'bubble-note', p.note));
    if (p.sentences && p.sentences.length) {
      const txt = el('div', 'bubble-text');
      p.sentences.forEach((s) => txt.append(el('p', null, s)));
      body.append(txt);
    } else {
      body.append(el('p', 'bubble-text bubble-empty', 'The headline above is all Watchtower has for this story. The original article has the rest.'));
    }
  }

  function placeBubble() {
    if (!bubble) return;
    const b = bubble.el;
    if (isPhone()) {
      b.classList.add('sheet-mode');
      b.style.left = '';
      b.style.top = '';
      return;
    }
    b.classList.remove('sheet-mode');
    let anchor = bubble.anchor;
    if (!document.contains(anchor)) { // the list re-rendered: find the same headline again
      anchor = document.querySelector('.row[data-id="' + CSS.escape(bubble.it.id) + '"] .hl') || anchor;
      bubble.anchor = anchor;
    }
    const r = anchor.getBoundingClientRect();
    const w = b.offsetWidth;
    const h = b.offsetHeight;
    const gap = 30;
    const left = Math.max(12, Math.min(r.left - 6, window.innerWidth - w - 12));
    const below = window.innerHeight - r.bottom;
    const putAbove = below < h + gap + 12 && r.top > below;
    const top = putAbove ? r.top - h - gap : r.bottom + gap;
    b.classList.toggle('above', putAbove);
    b.style.left = Math.round(left + window.scrollX) + 'px';
    b.style.top = Math.round(top + window.scrollY) + 'px';
    b.style.setProperty('--trail-x', Math.round(Math.max(12, Math.min(w - 44, r.left - left + 14))) + 'px');
  }

  function swipeToClose(handle) {
    let y0 = null;
    handle.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
    handle.addEventListener('touchend', (e) => {
      if (y0 != null && e.changedTouches[0].clientY - y0 > 60) closeBubble(true);
      y0 = null;
    });
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && bubble) { e.preventDefault(); closeBubble(true); } });
  document.addEventListener('pointerdown', (e) => {
    if (!bubble || bubble.el.contains(e.target) || e.target.closest('.hl') || e.target.closest('.bubble-scrim')) return;
    closeBubble(false);
  });
  window.addEventListener('resize', () => placeBubble());

  /** Plain click previews; modified or middle clicks open the original as usual. */
  function wireHeadline(a, it) {
    a.setAttribute('aria-haspopup', 'dialog');
    a.addEventListener('click', (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) { logReading('read', it); return; }
      e.preventDefault();
      openPreview(it, a);
    });
    a.addEventListener('auxclick', (e) => { if (e.button === 1) logReading('read', it); });
  }

  // ---- Your Watchtower Report ---------------------------------------------------------------

  const reportExtra = new Map(); // subject -> Google News stories fetched to find countermeasures
  let reportFetches = 0;

  function reportPool() {
    const items = [];
    if (S.data) items.push(...S.data.items);
    items.push(...S.follow.items);
    for (const r of S.search.results) items.push(...r.items);
    for (const v of reportExtra.values()) items.push(...v);
    const why = WT.lessFilter(S.prefs);
    return items.filter((it) => !why(it)); // never suggest what you asked to see less of
  }

  function setReport(on) {
    S.report = on;
    document.title = on ? 'Your Watchtower Report' : 'Watchtower';
    if (on) closeBubble(false);
    render();
    if (on) window.scrollTo(0, 0);
  }

  function leaveReport() {
    if (!S.report) return;
    if (location.hash === '#report') history.pushState('', '', location.pathname + location.search);
    setReport(false);
  }

  function section(title, id) {
    const s = el('section', 'rep-sec');
    const h = el('h2', null, title);
    if (id) h.id = id;
    s.append(h);
    return s;
  }

  function storyLink(it) {
    const a = el('a', 'hl', it.title);
    a.href = it.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    wireHeadline(a, it);
    return a;
  }

  function renderReport() {
    const sec = $('report');
    sec.textContent = '';
    const rep = WTReport.analyze({ history: readHistory(), prefs: S.prefs, now: Date.now(), pool: reportPool() });

    const h1 = el('h1', null, 'Your Watchtower Report');
    h1.id = 'report-title';
    sec.append(h1);
    const t = rep.totals;
    sec.append(el('p', 'rep-sub', 'The last ' + rep.windowDays + ' days: ' + t.opened + (t.opened === 1 ? ' story' : ' stories') + ' opened and ' + t.saved + ' saved in this browser.'));

    if (!t.stories) {
      sec.append(el('p', 'rep-thin', "Not enough history yet: nothing opened or saved in the last week. Click a headline to preview it, or save a few, and this report fills in."));
    } else {
      if (!rep.enough) sec.append(el('p', 'rep-thin', 'Not much history yet: only ' + t.stories + (t.stories === 1 ? ' story' : ' stories') + ' this week. Take these notes lightly; they get sharper after about 8.'));

      const tp = section('Main topics');
      if (rep.topics.length) {
        const ol = el('ol', 'rep-list');
        rep.topics.forEach((x) => {
          const li = el('li');
          li.append(el('strong', null, x.label), el('span', 'rep-n', ' · ' + x.count + (x.count === 1 ? ' story' : ' stories')));
          if (x.related.length) li.append(el('span', 'rep-dim', ' (' + x.related.join(', ') + ')'));
          const d = el('details', 'from');
          d.append(el('summary', null, 'Which stories'));
          const ul = el('ul');
          x.titles.forEach((ti) => { const l = el('li'); l.append(el('q', null, ti)); ul.append(l); });
          d.append(ul);
          li.append(d);
          ol.append(li);
        });
        tp.append(ol);
      } else tp.append(el('p', 'rep-dim', 'No clear topics in the headlines you opened yet.'));
      if (rep.untopical) tp.append(el('p', 'rep-dim', rep.untopical + (rep.untopical === 1 ? ' story had' : ' stories had') + ' no clear topic and are left out of this list.'));
      sec.append(tp);

      const sp = section('Sources you return to');
      const sl = el('ol', 'rep-list');
      rep.sources.forEach((x) => {
        const li = el('li');
        li.append(el('strong', null, x.name), el('span', 'rep-n', ' · ' + x.count + (x.count === 1 ? ' story' : ' stories') + ' on ' + x.days + (x.days === 1 ? ' day' : ' days')));
        if (x.leanWord) li.append(el('span', 'rep-dim', ' · rated ' + x.leanWord));
        sl.append(li);
      });
      sp.append(sl);
      sec.append(sp);

      const pp = section('Patterns');
      rep.observations.forEach((o) => {
        const d = el('div', 'rep-obs rep-' + o.kind);
        d.append(el('p', 'rep-head', o.headline));
        if (o.evidence.length) {
          const ul = el('ul', 'rep-ev');
          o.evidence.forEach((ev) => ul.append(el('li', null, ev)));
          d.append(el('p', 'rep-dim rep-why', 'Based on:'), ul);
        }
        pp.append(d);
      });
      sec.append(pp);
    }

    const cp = section('Watchtower Countermeasures');
    if (!rep.countermeasures.length) {
      cp.append(el('p', 'rep-dim', rep.enough ? 'No countermeasures needed right now. Nothing in your week calls for one.' : 'Countermeasures appear once there is enough history to spot a streak or a lean.'));
    } else {
      const ul = el('ul', 'rep-cm');
      rep.countermeasures.forEach((c) => {
        const li = el('li', 'cm-' + c.kind);
        if (c.item) {
          li.append(storyLink(c.item));
          li.append(el('span', 'rep-n', ' · ' + (c.item.sourceName || '')));
        }
        li.append(el('p', 'rep-reason', c.reason));
        ul.append(li);
      });
      cp.append(ul);
    }
    sec.append(cp);

    const hp = section('Reading history');
    const n = readHistory().length;
    const since = rep.historySince ? new Date(rep.historySince).toLocaleDateString([], { month: 'short', day: 'numeric' }) : null;
    hp.append(el('p', 'rep-dim', n
      ? 'Kept in this browser only: ' + n + (n === 1 ? ' entry' : ' entries') + (since ? ' since ' + since : '') + ', up to 90 days. It is never sent anywhere.'
      : 'No reading history saved in this browser.'));
    const clr = el('button', 'link danger', 'Clear reading history');
    clr.type = 'button';
    clr.hidden = !n;
    clr.addEventListener('click', () => {
      if (!confirm('Clear your reading history from this browser? Follows, votes and saved stories stay.')) return;
      clearHistory();
      renderReport();
      toast('Reading history cleared.');
    });
    hp.append(clr);
    sec.append(hp);

    // Widen the pool once per subject: a Google News search can turn up explainers or other angles the feed lacks.
    const subjects = rep.triggers.filter((x) => x.kind === 'crisis').map((x) => x.core);
    const lean = rep.triggers.find((x) => x.kind === 'lean');
    if (lean && rep.topics[0]) subjects.push(rep.topics[0].label);
    const why = WT.lessFilter(S.prefs);
    const next = subjects.find((s) => !reportExtra.has(s) && !why({ id: '', title: s }));
    if (next && reportFetches < 3) {
      reportFetches++;
      reportExtra.set(next, []);
      fetchSearch([next], false).then((data) => {
        reportExtra.set(next, data.results.flatMap((r) => r.items));
        if (S.report) renderReport();
      }).catch(() => { /* the feed's own stories are still used */ });
    }
  }

  // ---- wiring ---------------------------------------------------------------------------------

  /** Leave search: empty the box and drop any Google News answer still on its way. */
  function exitSearch() {
    clearTimeout(qTimer);
    clearTimeout(searchTimer);
    $('q').value = '';
    S.query = '';
    S.search = { token: S.search.token + 1, query: '', loading: false, results: [], error: null };
  }

  document.querySelectorAll('.tabs [role=tab]').forEach((b) =>
    b.addEventListener('click', () => {
      leaveReport();
      // For you always means the personalized feed, so it ends any search, even if already selected.
      if (b.dataset.view === 'foryou') exitSearch();
      S.prefs.view = b.dataset.view;
      save();
      render();
      if (S.query && S.prefs.view !== 'saved' && S.search.query !== S.query) scheduleSearch(true);
    }));

  let qTimer;
  $('q').addEventListener('input', (e) => {
    leaveReport();
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { S.query = e.target.value.trim(); render(); scheduleSearch(false); }, 120);
  });
  $('q').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { clearTimeout(qTimer); e.target.value = ''; S.query = ''; render(); scheduleSearch(true); }
    else if (e.key === 'Enter') { clearTimeout(qTimer); S.query = e.target.value.trim(); render(); scheduleSearch(true); }
  });
  $('follow-search').addEventListener('click', () => {
    const terms = WT.parseTerms(S.query);
    if (!terms.length) return;
    if (terms.every((t) => WT.isFollowing(S.prefs, t))) {
      terms.forEach((t) => WT.removeFollow(S.prefs, t));
      save();
      toast('Stopped following ' + terms.join(', ') + '.');
    } else {
      const r = WT.addFollows(S.prefs, S.query);
      save();
      toast('Following ' + r.added.join(', ') + '. New matching stories will show up in For you.' + (r.duplicates.length ? ' Already following ' + r.duplicates.join(', ') + '.' : ''), null, 6000);
    }
    render();
    syncFollows();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
      e.preventDefault();
      $('q').focus();
    }
  });

  $('refresh').addEventListener('click', () => refreshAll(true));
  window.addEventListener('hashchange', () => setReport(location.hash === '#report'));
  $('open-topics').addEventListener('click', openTopics);
  $('tick-edit').addEventListener('click', () => {
    openTopics();
    $('tick-section').scrollIntoView({ block: 'start' });
    $('tick-input').focus({ preventScroll: true });
  });
  $('close-topics').addEventListener('click', () => $('topics').close());
  $('topics').addEventListener('close', () => { render(); syncFollows(); }); // follows/votes changed: re-rank and re-check Google News
  $('topics').addEventListener('click', (e) => { if (e.target === $('topics')) $('topics').close(); });

  $('follow-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('follow-input');
    const r = WT.addFollows(S.prefs, input.value);
    if (r.added.length) { save(); renderTopics(); }
    const note = $('follow-note');
    const bits = [];
    if (r.added.length) bits.push('Following ' + r.added.join(', ') + '.');
    if (r.duplicates.length) bits.push('Already following ' + r.duplicates.join(', ') + '.');
    note.textContent = bits.join(' ');
    note.hidden = !bits.length;
    input.value = '';
    input.focus();
  });
  $('reset-learned').addEventListener('click', () => {
    if (!confirm('Forget every learned topic? Your follows and saved stories stay.')) return;
    S.prefs.learned = {};
    WT.clearLegacyWords(S.prefs);
    S.prefs.storyVotes = {};
    S.prefs.lessStories = [];
    save();
    renderTopics();
  });
  $('clear-legacy').addEventListener('click', () => {
    const n = WT.clearLegacyWords(S.prefs);
    save();
    renderTopics();
    toast('Cleared ' + n + ' old learned ' + (n === 1 ? 'word' : 'words') + '. Follows, learned topics and saved stories are unchanged.');
  });
  $('reset-all').addEventListener('click', () => {
    if (!confirm('Clear all follows, votes and bookmarks from this browser?')) return;
    S.prefs = WT.defaultPrefs();
    save();
    renderTopics();
    TICK.data = null;
    runTicker();
    render();
    syncFollows();
  });

  // ---- retro price ticker -----------------------------------------------------------------------
  // Scrolls across once, rests for a minute, and comes back. With reduced motion it stands still instead.
  // Clicking a price searches the headlines for it. What it shows is S.prefs.ticker.
  const TICK = { data: null, at: 0, anim: null, rest: null, busy: false, again: false };
  const TICK_REFRESH_MS = 5 * 60 * 1000;
  const TICK_REST_MS = 60 * 1000;
  const TICK_SPEED = 70; // pixels per second
  const TICK_SEARCH = { gold: 'gold prices', gas: 'gas prices', oil: 'oil prices', silver: 'silver prices', bitcoin: 'bitcoin' };
  const stillMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function fmtPrice(q) {
    const digits = q.price >= 1000 ? 2 : q.price < 10 ? 3 : 2;
    const n = q.price.toLocaleString('en-US', { minimumFractionDigits: digits === 3 ? 3 : 2, maximumFractionDigits: digits });
    return (q.id === 'gold' || q.id === 'gas' || q.id === 'oil' || q.id === 'silver' || q.id === 'bitcoin' ? '$' : '') + n + (q.unit || '');
  }

  function tickItem(q) {
    const b = el('button', 'tick');
    b.type = 'button';
    b.append(el('span', 'tick-sym', q.label), document.createTextNode(' '));
    if (q.price == null) {
      b.append(el('span', 'tick-off', '— — —'));
      b.title = q.note + ': no price right now (' + (q.error || 'unavailable') + ')';
    } else {
      b.append(document.createTextNode(fmtPrice(q) + ' '));
      if (q.changePct != null) {
        const up = q.changePct >= 0;
        b.append(el('span', up ? 'tick-up' : 'tick-down', (up ? '▲' : '▼') + Math.abs(q.changePct).toFixed(q.period ? 1 : 2) + '%'));
      }
      if (q.period) b.append(el('span', 'tick-note', ' wk'));
      if (q.stale) b.append(el('span', 'tick-note', ' (old)'));
      const when = q.asOf ? new Date(q.asOf).toLocaleString([], q.period ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      b.title = q.note + (when ? (q.period ? ', week of ' : ', as of ') + when : '') + (q.stale ? '. The price service is failing, so this is the last price Watchtower got' : '') + '. Click to search the headlines.';
    }
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', () => {
      const term = TICK_SEARCH[q.id] || q.label;
      leaveReport();
      $('q').value = term;
      S.query = term;
      render();
      scheduleSearch(true);
    });
    return b;
  }

  async function loadTicker() {
    const list = S.prefs.ticker || [];
    if (!list.length) return null;
    const key = list.join(','); // the list as it is now; it can change while this request is out
    try {
      const res = await fetch('/api/ticker?s=' + encodeURIComponent(list.join(',')), { signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      TICK.data = await res.json();
      TICK.at = Date.now();
      TICK.key = key;
      if ($('topics').open) renderTickerSettings();
    } catch { /* keep the last prices, if any */ }
    return TICK.data;
  }

  async function runTicker() {
    const box = $('ticker');
    const run = $('ticker-run');
    if (!(S.prefs.ticker || []).length) { box.hidden = true; if (TICK.anim) TICK.anim.cancel(); return; }
    // A change while prices are loading runs again once they arrive, so the newest list always wins.
    if (TICK.busy) { TICK.again = true; return; }
    TICK.busy = true;
    clearTimeout(TICK.rest);
    do {
      TICK.again = false;
      if (!TICK.data || TICK.key !== S.prefs.ticker.join(',') || Date.now() - TICK.at > TICK_REFRESH_MS) await loadTicker();
    } while (TICK.again);
    TICK.busy = false;
    const items = TICK.data && TICK.data.items ? TICK.data.items : [];
    if (!items.length) { box.hidden = true; TICK.rest = setTimeout(runTicker, TICK_REST_MS); return; }
    run.replaceChildren(...items.map(tickItem));
    box.hidden = false;
    if (TICK.anim) TICK.anim.cancel();
    if (stillMotion() || !run.animate) {
      box.classList.add('static');
      box.classList.remove('resting');
      TICK.rest = setTimeout(runTicker, TICK_REFRESH_MS);
      return;
    }
    box.classList.remove('static', 'resting');
    const from = run.parentElement.clientWidth;
    const to = -run.scrollWidth;
    TICK.anim = run.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], { duration: ((from - to) / TICK_SPEED) * 1000, easing: 'linear' });
    TICK.anim.onfinish = () => {
      box.classList.add('resting');
      TICK.rest = setTimeout(() => { if (!document.hidden) runTicker(); }, TICK_REST_MS);
    };
  }

  // Hovering or tabbing onto a price holds it still so it can be read and clicked.
  $('ticker').addEventListener('pointerenter', () => TICK.anim && TICK.anim.playState === 'running' && TICK.anim.pause());
  $('ticker').addEventListener('pointerleave', () => TICK.anim && TICK.anim.playState === 'paused' && TICK.anim.play());
  $('ticker').addEventListener('focusin', () => TICK.anim && TICK.anim.playState === 'running' && TICK.anim.pause());
  $('ticker').addEventListener('focusout', () => TICK.anim && TICK.anim.playState === 'paused' && TICK.anim.play());
  document.addEventListener('visibilitychange', () => {
    // a hidden tab missed its turn: come back when it is seen again
    if (!document.hidden && $('ticker').classList.contains('resting') && Date.now() - TICK.at > TICK_REST_MS) runTicker();
  });
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => runTicker());

  // ---- ticker settings (in the Topics panel) ----------------------------------------------------

  const TICK_DEFAULT = ['SPY', 'gold', 'gas'];
  const TICK_MAX = 10;
  const tickKey = (s) => String(s).trim().replace(/^\$/, '').toLowerCase();

  function tickerChanged() {
    save();
    renderTickerSettings();
    TICK.data = null; // fetch prices for the new list
    if (TICK.anim) TICK.anim.cancel();
    runTicker();
  }

  function renderTickerSettings() {
    const list = S.prefs.ticker || [];
    const ul = $('tick-list');
    ul.textContent = '';
    const quotes = (TICK.data && TICK.data.items) || [];
    list.forEach((sym, i) => {
      const q = quotes.find((x) => tickKey(x.id) === tickKey(sym));
      const li = el('li', 'topic');
      const nm = el('span', 'topic-name', q ? q.label : sym.toUpperCase());
      nm.append(el('span', 'topic-sub', q ? (q.price != null ? fmtPrice(q) + ' · ' : '') + q.note : ''));
      const move = (d) => () => {
        const j = i + d;
        if (j < 0 || j >= list.length) return;
        [list[i], list[j]] = [list[j], list[i]];
        tickerChanged();
        const btn = $('tick-list').children[j] && $('tick-list').children[j].querySelector(d < 0 ? '.ic-up' : '.ic-down');
        if (btn) btn.focus();
      };
      const up = iconButton('up', 'Move ' + sym + ' earlier', null, move(-1));
      const down = iconButton('down', 'Move ' + sym + ' later', null, move(1));
      up.classList.add('ic-up');
      down.classList.add('ic-down');
      up.disabled = i === 0;
      down.disabled = i === list.length - 1;
      const rm = iconButton('x', 'Remove ' + sym + ' from the ticker', null, () => { list.splice(i, 1); tickerChanged(); });
      li.append(nm, up, down, rm);
      ul.append(li);
    });
    $('tick-empty').hidden = list.length > 0;
    const isDefault = list.length === TICK_DEFAULT.length && list.every((x, i) => tickKey(x) === tickKey(TICK_DEFAULT[i]));
    $('tick-reset').hidden = isDefault;
  }

  $('tick-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('tick-input');
    const note = $('tick-note');
    const list = S.prefs.ticker || (S.prefs.ticker = []);
    const wanted = input.value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    if (!wanted.length) return;
    const fresh = [...new Set(wanted.map(tickKey))].filter((k) => !list.some((x) => tickKey(x) === k));
    const already = wanted.filter((w) => list.some((x) => tickKey(x) === tickKey(w)));
    const bits = [];
    if (already.length) bits.push('Already on the ticker: ' + already.join(', ') + '.');
    if (!fresh.length) { note.textContent = bits.join(' '); note.hidden = false; input.value = ''; return; }
    const btn = e.submitter || $('tick-form').querySelector('button');
    btn.disabled = true;
    note.textContent = 'Checking ' + fresh.join(', ').toUpperCase() + '…';
    note.hidden = false;
    try {
      // Only add what has a price right now, so a typo doesn't leave dashes on the ticker.
      const res = await fetch('/api/ticker?s=' + encodeURIComponent(fresh.join(',')), { signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
      const data = await res.json();
      const added = [];
      const missing = [];
      for (const k of fresh) {
        const q = (data.items || []).find((x) => tickKey(x.id) === k);
        if (q && q.price != null) {
          if (list.length >= TICK_MAX) { missing.push(q.label + ' (the ticker holds ' + TICK_MAX + ')'); continue; }
          list.push(q.id);
          added.push(q.label);
        } else missing.push(k.toUpperCase() + (q && q.error ? ' (' + q.error + ')' : ' (not a symbol Watchtower can price; try a stock symbol, or gold, oil, silver, bitcoin, gas)'));
      }
      if (added.length) bits.unshift('Added ' + added.join(', ') + '.');
      if (missing.length) bits.push('No price found for ' + missing.join('; ') + ', so ' + (missing.length === 1 ? 'it was' : 'they were') + ' not added.');
      if (added.length) { tickerChanged(); input.value = ''; }
    } catch (err) {
      bits.push("Couldn't check prices right now (" + errText(err) + '). Nothing was added.');
    } finally {
      btn.disabled = false;
    }
    note.textContent = bits.join(' ');
    note.hidden = !bits.length;
    input.focus();
  });
  $('tick-reset').addEventListener('click', () => {
    S.prefs.ticker = TICK_DEFAULT.slice();
    $('tick-note').hidden = true;
    tickerChanged();
  });

  setInterval(() => { if (!document.hidden) { load(false); if (S.prefs.follows.length) loadFollows(false); } }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - S.lastLoad > REFRESH_MS) { load(false); if (S.prefs.follows.length) loadFollows(false); }
  });

  render(); // instant paint from the last saved headlines, if any
  load(false);
  if (S.prefs.follows.length) loadFollows(false);
  runTicker();
})();

// ---- floating Support button (bottom right) ------------------------------------------------------
// Shown only when public/config.js holds a Ko-fi page address (https://ko-fi.com/<name>).
(() => {
  const cfg = window.WATCHTOWER_CONFIG || {};
  const raw = String(cfg.kofiUrl || '').trim();
  let url = null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' && /^(www\.)?ko-fi\.com$/i.test(u.hostname) && /^\/[A-Za-z0-9_]+\/?$/.test(u.pathname)) url = u.href;
  } catch { /* not set, or not an address */ }
  const box = document.getElementById('donate');
  if (!url) { box.hidden = true; return; }
  document.getElementById('donate-link').href = url;
  box.hidden = false;
  const btn = document.getElementById('donate-btn');
  const card = document.getElementById('donate-card');
  const set = (open) => { card.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', () => set(card.hidden));
  document.getElementById('donate-x').addEventListener('click', () => { set(false); btn.focus(); });
  document.addEventListener('click', (e) => { if (!card.hidden && !box.contains(e.target)) set(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !card.hidden) { set(false); btn.focus(); } });
})();
