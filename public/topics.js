/* Watchtower topics: find recognizable topics in a headline ("Gaza ceasefire", "hospital cyberattacks", "Elon Musk").
   Used to learn from votes and to describe reading history. Pure functions, no DOM.
   Loaded by the page as window.WTTopics and by Node via require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WTTopics = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Each entry: [label, ...spellings]. Spellings are matched as whole words, plural-insensitive.
  // A spelling that starts with "=" must match with exactly that capitalization (ICE, not "ice").
  const PLACES = [
    ['Gaza'], ['Israel'], ['West Bank'], ['Lebanon'], ['Syria'], ['Iran'], ['Iraq'], ['Yemen'], ['Red Sea'], ['Middle East'],
    ['Ukraine', 'ukraine', 'ukrainian'], ['Russia', 'russia', 'russian', 'kremlin'], ['Kyiv'], ['Crimea'], ['Belarus'],
    ['China', 'china', 'chinese', 'beijing'], ['Taiwan'], ['Hong Kong'], ['North Korea'], ['South Korea'], ['Japan'],
    ['India'], ['Pakistan'], ['Afghanistan'], ['Myanmar'], ['Philippines'], ['Australia'],
    ['Venezuela'], ['Mexico'], ['Canada'], ['Cuba'], ['Haiti'], ['Panama'], ['Greenland'], ['Brazil'], ['Argentina'], ['Colombia'],
    ['Sudan'], ['South Sudan'], ['Ethiopia'], ['Somalia'], ['Nigeria'], ['Congo'], ['Libya'], ['Egypt'],
    ['Saudi Arabia'], ['Qatar'], ['Turkey'], ['Armenia'], ['Azerbaijan'], ['Serbia'], ['Kosovo'],
    ['Britain', 'britain', 'british', 'united kingdom', '=UK'], ['France', 'france', 'french'], ['Germany', 'germany', 'german'],
    ['Poland'], ['Hungary'], ['Italy'], ['Spain'], ['European Union', 'european union', '=EU'], ['Arctic'],
    ['California'], ['Texas'], ['Florida'], ['New York City', 'new york city', 'nyc'], ['Chicago'], ['Los Angeles'], ['Minneapolis'], ['Puerto Rico'],
  ];

  // Issues. combineOnly: too vague alone ("war"), used only as "Ukraine war". qualify: can take a target, "hospital cyberattacks".
  const ISSUES = [
    { label: 'ceasefire', s: ['ceasefire', 'cease-fire', 'cease fire', 'truce'] },
    { label: 'peace talks', s: ['peace talks', 'peace talk', 'peace deal', 'peace plan', 'peace agreement'] },
    { label: 'war', s: ['war'], combineOnly: true },
    { label: 'cyberattacks', s: ['cyberattack', 'cyber attack', 'cyber-attack', 'hack', 'hacker', 'hacked', 'ransomware', 'data breach'], qualify: true },
    { label: 'shootings', s: ['shooting', 'mass shooting', 'gunman', 'gunfire'], qualify: true },
    { label: 'hostages', s: ['hostage'] },
    { label: 'airstrikes', s: ['airstrike', 'air strike', 'missile strike', 'drone strike', 'drone attack'] },
    { label: 'famine', s: ['famine', 'starvation', 'hunger crisis'] },
    { label: 'humanitarian aid', s: ['humanitarian aid', 'aid convoy', 'aid workers', 'aid trucks'] },
    { label: 'refugees', s: ['refugee', 'asylum'] },
    { label: 'immigration', s: ['immigration', 'immigrant', 'migrant'] },
    { label: 'deportations', s: ['deportation', 'deported', 'deport'] },
    { label: 'tariffs', s: ['tariff', 'trade war'] },
    { label: 'inflation', s: ['inflation', 'consumer prices'] },
    { label: 'interest rates', s: ['interest rate', 'rate cut', 'rate hike'] },
    { label: 'recession', s: ['recession'] },
    { label: 'stock market', s: ['stock market', 'stocks', 'wall street', 'dow jones'] },
    { label: 'jobs report', s: ['jobs report', 'unemployment', 'jobless'] },
    { label: 'layoffs', s: ['layoff', 'job cuts'] },
    { label: 'housing costs', s: ['mortgage rate', 'home prices', 'housing market', 'rent prices'] },
    { label: 'government shutdown', s: ['government shutdown', 'shutdown'] },
    { label: 'elections', s: ['election', 'midterms', 'ballot'] },
    { label: 'redistricting', s: ['redistricting', 'gerrymander'] },
    { label: 'impeachment', s: ['impeachment', 'impeach'] },
    { label: 'Supreme Court', s: ['supreme court', 'scotus'] },
    { label: 'Congress', s: ['congress', 'congressional'], org: true },
    { label: 'abortion', s: ['abortion'] },
    { label: 'gun laws', s: ['gun control', 'gun law', 'gun laws', 'assault weapon'] },
    { label: 'climate change', s: ['climate change', 'climate crisis', 'global warming'] },
    { label: 'wildfires', s: ['wildfire', 'bushfire'] },
    { label: 'hurricanes', s: ['hurricane', 'tropical storm'] },
    { label: 'tornadoes', s: ['tornado'] },
    { label: 'earthquakes', s: ['earthquake'] },
    { label: 'flooding', s: ['flood', 'flooding', 'flash flood'] },
    { label: 'winter storms', s: ['winter storm', 'ice storm', 'blizzard', 'snowstorm'] },
    { label: 'heat waves', s: ['heat wave', 'heatwave'] },
    { label: 'measles', s: ['measles'] },
    { label: 'bird flu', s: ['bird flu', 'h5n1', 'avian flu'] },
    { label: 'Covid', s: ['covid', 'covid-19', 'coronavirus'] },
    { label: 'vaccines', s: ['vaccine', 'vaccination'] },
    { label: 'Medicaid', s: ['medicaid'] },
    { label: 'Medicare', s: ['medicare'] },
    { label: 'Social Security', s: ['social security'] },
    { label: 'health insurance', s: ['health insurance', 'obamacare', 'affordable care act'] },
    { label: 'student loans', s: ['student loan', 'student debt'] },
    { label: 'artificial intelligence', s: ['artificial intelligence', '=AI', 'chatbot', 'openai', 'chatgpt'] },
    { label: 'social media', s: ['social media', 'tiktok'] },
    { label: 'crypto', s: ['crypto', 'cryptocurrency', 'bitcoin'] },
    { label: 'nuclear weapons', s: ['nuclear weapon', 'nuclear warhead', 'nuclear test', 'nuclear program'] },
    { label: 'sanctions', s: ['sanction'] },
    { label: 'opioids', s: ['opioid', 'fentanyl', 'overdose'] },
    { label: 'protests', s: ['protest', 'protester', 'demonstrator'] },
    { label: 'Epstein files', s: ['epstein'] },
    { label: 'executive orders', s: ['executive order'] },
    { label: 'National Guard', s: ['national guard'] },
    { label: 'NATO', s: ['nato'], org: true },
    { label: 'Pentagon', s: ['pentagon'], org: true },
    { label: 'FBI', s: ['=FBI'], org: true },
    { label: 'CIA', s: ['=CIA'], org: true },
    { label: 'ICE', s: ['=ICE', 'immigration and customs enforcement'], org: true },
    { label: 'FDA', s: ['=FDA'], org: true },
    { label: 'CDC', s: ['=CDC'], org: true },
    { label: 'FEMA', s: ['=FEMA'], org: true },
    { label: 'NASA', s: ['nasa'], org: true },
    { label: 'Federal Reserve', s: ['federal reserve', '=Fed'], org: true },
    { label: 'White House', s: ['white house'], org: true },
    { label: 'Justice Department', s: ['justice department', '=DOJ'], org: true },
    { label: 'United Nations', s: ['united nations', '=UN', '=U.N.'], org: true },
    { label: 'Hamas', s: ['hamas'], org: true },
    { label: 'Hezbollah', s: ['hezbollah'], org: true },
    { label: 'Houthis', s: ['houthi'], org: true },
    { label: 'Taliban', s: ['taliban'], org: true },
  ];

  // Well-known names, so Title Case headlines ("Musk Says...") still yield a person.
  const PEOPLE = [
    ['Donald Trump', 'trump'], ['JD Vance', 'vance'], ['Joe Biden', 'biden'], ['Kamala Harris', 'kamala harris'], ['Elon Musk', 'musk'],
    ['Benjamin Netanyahu', 'netanyahu'], ['Vladimir Putin', 'putin'], ['Volodymyr Zelensky', 'zelensky', 'zelenskyy'], ['Xi Jinping', 'xi jinping'],
    ['Pete Hegseth', 'hegseth'], ['Marco Rubio', 'rubio'], ['Robert F. Kennedy Jr.', 'rfk', 'kennedy jr'], ['Mike Johnson', 'speaker johnson'],
    ['Chuck Schumer', 'schumer'], ['Hakeem Jeffries', 'jeffries'], ['Gavin Newsom', 'newsom'], ['Ron DeSantis', 'desantis'],
    ['Zohran Mamdani', 'mamdani'], ['Kash Patel', 'kash patel'], ['Pam Bondi', 'bondi'], ['Jerome Powell', 'powell'], ['Pope Leo', 'pope leo'],
    ['Democrats', 'democrat', 'democratic party'], ['Republicans', 'republican', '=GOP'],
  ];

  // Targets that make an issue specific: "hospital cyberattacks", "school shootings".
  const QUALIFIERS = ['hospital', 'school', 'bank', 'airport', 'airline', 'port', 'pipeline', 'power grid', 'water system', 'utility', 'university',
    'retailer', 'church', 'mall', 'campus', 'city', 'county', 'state agency', 'election system'];
  const QUALIFY_LINK = new Set(['attack', 'attacks', 'hit', 'hits', 'on', 'against', 'target', 'targets', 'targeting', 'targeted', 'at', 'disrupt', 'disrupts', 'cripple', 'cripples', 'shut', 'shuts', 'in', 'of', 'the', 'a', 'an', 'two', 'three', 'several', 'more', 'local', 'us', 'u.s']);

  // Capitalized words that are not names when they appear mid-headline.
  const NOT_NAMES = new Set(('I A An The And Or But Of In On At To For With From By After Before Over Under Into About As Is Are Was Were Be ' +
    'Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December ' +
    'Breaking Live Update Updates Exclusive Opinion Analysis Watch Video Photos Report Here What Why How Who When Where New Old ' +
    'U.S US USA America American Americans Mr Mrs Ms Dr St Jr Sr').split(/\s+/));

  const SAYS = new Set(['says', 'said', 'warns', 'tells', 'calls', 'asks', 'urges', 'slams', 'sues', 'wins', 'dies', 'plans', 'vows', 'denies', 'admits', 'announces', 'pledges', 'resigns']);

  const WORD_RE = /[\p{L}\p{N}]+(?:[.\-][\p{L}\p{N}]+)*\.?/gu;

  function singular(w) {
    if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.length > 4 && /(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
    return w;
  }

  /** Words of a headline with their original form, a plain lowercase form and a singular form. */
  function tokenize(title) {
    const out = [];
    for (const m of String(title).matchAll(WORD_RE)) {
      let raw = m[0].replace(/\.$/, (d) => (/^(?:[A-Z]\.)+$/.test(m[0]) ? d : ''));
      const low = raw.toLowerCase();
      out.push({ raw, low, sing: singular(low.replace(/\./g, '')), start: m.index });
    }
    // Drop the "s" that follows an apostrophe: "Gaza’s" -> "Gaza"
    return out.filter((t, i) => !(t.low === 's' && i > 0 && /['’]$/.test(String(title).slice(t.start - 1, t.start))));
  }

  function compileSpelling(s) {
    const exact = s.startsWith('=');
    const text = exact ? s.slice(1) : s;
    const words = text.split(/[\s]+/).map((w) => (exact ? w : w.toLowerCase()));
    return { exact, words, sing: words.map((w) => singular(w.replace(/\./g, ''))) };
  }

  const compile = (label, spellings, extra) => ({ label, ...extra, forms: spellings.map(compileSpelling) });
  const PLACE_LIST = PLACES.map(([label, ...rest]) => compile(label, rest.length ? rest : [label.toLowerCase()], { kind: 'place' }));
  const ISSUE_LIST = ISSUES.map((i) => compile(i.label, i.s, { kind: i.org ? 'org' : 'issue', combineOnly: !!i.combineOnly, qualify: !!i.qualify }));
  const PEOPLE_LIST = PEOPLE.map(([label, ...rest]) => compile(label, [label.toLowerCase(), ...rest], { kind: 'person' }));
  const QUAL_LIST = QUALIFIERS.map((q) => compile(q, [q], { kind: 'qualifier' }));

  /** Positions where a spelling occurs in the tokens: [{ at, len }]. Hyphenated words also match their joined form. */
  function findForm(tokens, form) {
    const hits = [];
    const n = form.words.length;
    for (let i = 0; i + n <= tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < n && ok; j++) {
        const t = tokens[i + j];
        if (form.exact) ok = t.raw.replace(/\.$/, '') === form.words[j].replace(/\.$/, '') || t.raw === form.words[j];
        else ok = t.low === form.words[j] || t.sing === form.sing[j] || t.low.replace(/-/g, '') === form.words[j].replace(/[-\s]/g, '') || singular(t.low.replace(/-/g, '')) === form.sing[j].replace(/-/g, '');
      }
      if (ok) hits.push({ at: i, len: n });
    }
    return hits;
  }

  function findAll(tokens, list) {
    const out = [];
    for (const entry of list) {
      for (const f of entry.forms) {
        for (const h of findForm(tokens, f)) out.push({ entry, at: h.at, len: h.len });
      }
    }
    // keep the longest match at each position, and each entry once
    out.sort((a, b) => a.at - b.at || b.len - a.len);
    const seen = new Set();
    const used = new Set();
    return out.filter((h) => {
      if (seen.has(h.entry.label)) return false;
      for (let k = h.at; k < h.at + h.len; k++) if (used.has(k)) return false;
      seen.add(h.entry.label);
      for (let k = h.at; k < h.at + h.len; k++) used.add(k);
      return true;
    });
  }

  /** Is the headline in sentence case ("Elon Musk says rockets will fly") rather than Title Case? */
  function isSentenceCase(tokens) {
    const later = tokens.slice(1).filter((t) => /^\p{L}{4,}$/u.test(t.raw));
    if (later.length < 2) return false;
    const lower = later.filter((t) => t.raw[0] === t.raw[0].toLowerCase()).length;
    return lower / later.length >= 0.5;
  }

  /** Capitalized runs in a sentence-case headline: "Keir Starmer", "Mamdani". */
  function namesIn(tokens, taken) {
    if (!isSentenceCase(tokens)) return [];
    const out = [];
    let run = [];
    const flush = () => {
      while (run.length && NOT_NAMES.has(run[0].raw.replace(/\.$/, ''))) run.shift();
      while (run.length && NOT_NAMES.has(run[run.length - 1].raw.replace(/\.$/, ''))) run.pop();
      // A lone capitalized first word is just the start of the sentence.
      const loneStart = run.length === 1 && run[0].i === 0 && !(tokens[1] && SAYS.has(tokens[1].low));
      if (run.length && !loneStart && run.length <= 3 && !run.some((t) => taken.has(t.i))) {
        const label = run.map((t) => t.raw.replace(/\.$/, '')).join(' ');
        if (label.length >= 3 && /\p{L}/u.test(label)) out.push({ label, at: run[0].i, len: run.length });
      }
      run = [];
    };
    tokens.forEach((t, i) => {
      const cap = /^\p{Lu}/u.test(t.raw) && !/^\p{Lu}{2,}$/u.test(t.raw.replace(/\./g, '')) && !/-\p{Ll}+$/u.test(t.raw); // acronyms are handled by the lists; "NATO-like" is not a name
      if (cap && !NOT_NAMES.has(t.raw.replace(/\.$/, ''))) run.push({ ...t, i });
      else if (cap && run.length) run.push({ ...t, i });
      else flush();
    });
    flush();
    return out;
  }

  // Companies that are often the whole story, known even when no other headline names them.
  const COMPANIES = ['Nvidia', 'Apple', 'Microsoft', 'Amazon', 'Google', 'Tesla', 'Netflix', 'Oracle', 'Intel', 'Boeing', 'Walmart', 'Disney', 'OpenAI', 'Anthropic', 'SpaceX', 'Motorola', 'Samsung'];
  const NOT_ACRONYMS = new Set('WATCH LIVE NPR PBS NEW USA THE AND FOR NOT BREAKING VIDEO CEO'.split(' '));
  /**
   * Names used in a set of headlines, read from the ones written in sentence case, where capitals mean something.
   * They let a headline that Capitalizes Every Word (or SHOUTS) be recognized too: "Inside Lavish G20 Summit".
   */
  function knownNames(titles) {
    const out = new Set(COMPANIES);
    const common = new Set(); // words also written in lowercase somewhere: "Now", "Week", "House" are not names
    for (const title of titles) for (const t of tokenize(title)) if (t.raw === t.low) { common.add(t.low); common.add(t.sing); }
    for (const title of titles) {
      const tokens = tokenize(title);
      if (!isSentenceCase(tokens)) continue;
      for (const n of namesIn(tokens, new Set())) {
        const t = tokens[n.at];
        // One capitalized word that opens a sentence or a quotation is probably not a name.
        const opens = n.len === 1 && (n.at === 0 || /(['"‘“]|[.?!:]['"’”]?\s*|[-–—|]\s+)$/.test(String(title).slice(0, t.start)));
        if (!opens && !(n.len === 1 && (common.has(t.low) || common.has(t.sing)))) out.add(n.label);
      }
      for (const t of tokens) if (/^[A-Z]{3,5}$/.test(t.raw) && !NOT_ACRONYMS.has(t.raw)) out.add(t.raw);
    }
    return out;
  }

  /** Which of those names a headline mentions, longest first, as topics. Names the lists already cover are left to them. */
  function namesFrom(title, names) {
    const tokens = tokenize(title);
    const hits = [];
    for (const label of names) {
      const parts = [['=' + label, '=' + label.toUpperCase()]];
      if (parts[0].some((s) => findForm(tokens, compileSpelling(s)).length)) hits.push({ label, core: label, components: [label], parts, head: 0 });
    }
    hits.sort((a, b) => b.label.length - a.label.length);
    return hits.filter((h, i) => !hits.slice(0, i).some((o) => o.label.includes(h.label)) && !extract(h.label).some((t) => isSubject(t) || isBroad(t)));
  }

  const spellingsOf = (entry) => entry.forms.map((f) => (f.exact ? '=' : '') + f.words.join(' '));

  /**
   * Recognizable topics in a headline, most specific first, at most `max` (default 3).
   * Each: { label, core, parts: [[spellings], ...], head } where `core` is the broader subject ("Gaza" for "Gaza ceasefire") and a story matches the topic when every part matches,
   * and `head` is the index of the part that carries the topic on its own (for partial matches).
   * Returns [] when nothing recognizable is there; callers then learn nothing from the headline.
   */
  function extract(title, max = 3) {
    const tokens = tokenize(title);
    if (!tokens.length) return [];
    const places = findAll(tokens, PLACE_LIST);
    const issues = findAll(tokens, ISSUE_LIST);
    const people = findAll(tokens, PEOPLE_LIST);
    const quals = findAll(tokens, QUAL_LIST);
    const taken = new Set();
    for (const h of [...places, ...issues, ...people, ...quals]) for (let k = h.at; k < h.at + h.len; k++) taken.add(k);

    const out = [];
    const used = new Set(); // labels already inside a more specific topic
    const push = (t) => { if (!out.some((o) => o.label.toLowerCase() === t.label.toLowerCase())) out.push(t); };

    // 1. Target + issue: "hospital cyberattacks" (target right before the issue, or after a linking word or two)
    for (const is of issues.filter((h) => h.entry.qualify)) {
      const q = quals.find((qh) => {
        if (qh.at + qh.len === is.at || qh.at + qh.len === is.at - 1) return true; // "hospital cyberattack", "hospital system cyberattack"
        if (qh.at > is.at + is.len - 1 && qh.at - (is.at + is.len) <= 3) {
          return tokens.slice(is.at + is.len, qh.at).every((t) => QUALIFY_LINK.has(t.low));
        }
        return false;
      });
      if (q) {
        push({ label: q.entry.label + ' ' + is.entry.label, parts: [spellingsOf(q.entry), spellingsOf(is.entry)], head: 1, core: is.entry.label, components: [q.entry.label, is.entry.label] });
        used.add(is.entry.label);
      }
    }

    // 2. Place + issue close together: "Gaza ceasefire", "Ukraine war", "ceasefire in Gaza"
    // Closest pairs first, so "Israel strikes Gaza as ceasefire frays" pairs Gaza (not Israel) with the ceasefire.
    const gap = (pl, is) => (is.at > pl.at ? is.at - (pl.at + pl.len) : pl.at - (is.at + is.len));
    const pairs = [];
    for (const pl of places) for (const is of issues) if (is.entry.kind === 'issue' && gap(pl, is) <= 3) pairs.push({ pl, is, g: gap(pl, is) });
    pairs.sort((a, b) => a.g - b.g || a.pl.at - b.pl.at);
    for (const { pl, is } of pairs) {
      if (used.has(is.entry.label) || used.has(pl.entry.label)) continue;
      push({ label: pl.entry.label + ' ' + is.entry.label, parts: [spellingsOf(pl.entry), spellingsOf(is.entry)], head: 0, core: pl.entry.label, components: [pl.entry.label, is.entry.label] });
      used.add(is.entry.label);
      used.add(pl.entry.label);
    }

    // 3. People and names
    for (const p of people) push({ label: p.entry.label, parts: [spellingsOf(p.entry)], head: 0 });
    for (const n of namesIn(tokens, taken)) push({ label: n.label, parts: [['=' + n.label]], head: 0 });

    // 4. Places and issues on their own
    for (const pl of places) if (!used.has(pl.entry.label)) push({ label: pl.entry.label, parts: [spellingsOf(pl.entry)], head: 0 });
    for (const is of issues) if (!used.has(is.entry.label) && !is.entry.combineOnly) push({ label: is.entry.label, parts: [spellingsOf(is.entry)], head: 0 });

    return out.slice(0, max).map((t) => ({ core: t.label, components: [t.label], ...t }));
  }

  const SUBJECTS = new Set(ISSUES.filter((i) => !i.org).map((i) => i.label));
  /** Is this topic about a subject ("tariffs", "Gaza ceasefire"), rather than only a person, place or agency? */
  function isSubject(topic) {
    return (topic.components || [topic.label]).some((c) => SUBJECTS.has(c));
  }

  const BROAD = new Set([...PLACES, ...PEOPLE].map((p) => p[0]).concat(ISSUES.filter((i) => i.org).map((i) => i.label)));
  /** A person, place or agency that is in the news all the time ("Donald Trump", "China"), so one story says little about it. */
  function isBroad(topic) {
    return !isSubject(topic) && BROAD.has(topic.label);
  }

  /** Does one part (a list of spellings) occur in a headline? */
  function partMatches(spellings, title) {
    const tokens = tokenize(title);
    return spellings.some((s) => findForm(tokens, compileSpelling(s)).length > 0);
  }

  /** 'full' when every part matches, 'head' when only the head part does, otherwise null. */
  function topicMatch(topic, title) {
    if (!topic || !Array.isArray(topic.parts) || !topic.parts.length) return null;
    const hits = topic.parts.map((p) => partMatches(p, title));
    if (hits.every(Boolean)) return 'full';
    if (topic.parts.length > 1 && hits[topic.head || 0]) return 'head';
    return null;
  }

  return { extract, isSubject, isBroad, knownNames, namesFrom, topicMatch, partMatches, tokenize, isSentenceCase, _lists: { PLACES, ISSUES, PEOPLE, QUALIFIERS } };
});
