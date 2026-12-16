'use strict';
// Live check against the real sites. Run on your own machine:  npm run check:live
// 1. Fetches the main feed (Drudge, NPR, PBS, Google News top stories) and reports each source.
// 2. Searches Google News for "Ukraine" and "cyber attacks".
// 3. Verdict:
//      PASS          every source and both searches worked, and at least one search found a story not in the main feed
//      PARTIAL PASS  a search found a new story, but a source or a search failed
//      FAIL          no search found a story that is not in the main feed
//    Exit code: 0 for PASS, 2 for PARTIAL PASS, 1 for FAIL.
// It never retries. A rate-limited search is reported with its retry time and the check moves on.
const { getHeadlines } = require('../lib/feeds');
const { searchNews } = require('../lib/search');

const TERMS = ['Ukraine', 'cyber attacks'];

/** Pure verdict, so it can be tested without the network. */
function verdict(sources, results) {
  const problems = [];
  for (const s of sources) if (s.status !== 'ok') problems.push(`${s.name} is ${s.status}: ${s.error}`);
  for (const r of results) if (!r.ok) problems.push(`search "${r.term}" failed: ${r.error}`);
  // Only a search that actually worked this time counts; results kept from an earlier run do not.
  const found = results.filter((r) => r.ok && r.newCount > 0);
  if (!found.length) return { level: 'FAIL', exitCode: 1, problems, found };
  if (problems.length) return { level: 'PARTIAL PASS', exitCode: 2, problems, found };
  return { level: 'PASS', exitCode: 0, problems, found };
}

function summary(v) {
  const names = v.found.map((r) => `"${r.term}"`).join(' and ');
  if (v.level === 'PASS') return `PASS: all sources and both searches worked; ${names} found stories not in the main feed.`;
  if (v.level === 'PARTIAL PASS') return `PARTIAL PASS: ${names} found stories not in the main feed, but ${v.problems.length} ${v.problems.length === 1 ? 'thing' : 'things'} failed:`;
  return 'FAIL: no search returned a story that was not in the main feed.' + (v.problems.length ? ' Failures:' : '');
}

async function main(log = console.log) {
  const main = await getHeadlines({ force: true });
  log('Main feed');
  for (const s of main.sources) log(`  ${s.status.padEnd(5)} ${s.name.padEnd(14)} ${String(s.count).padStart(3)} headlines${s.error ? '   ERROR: ' + s.error : ''}`);
  log(`  ${main.items.length} headlines total, ${main.duplicatesRemoved} duplicate links removed\n`);

  const { results, mainFeedChecked } = await searchNews(TERMS, { force: true });
  for (const r of results) {
    log(`Search "${r.term}"  ->  ${r.ok ? 'ok' : 'FAILED'}`);
    if (!r.ok) log(`  ERROR: ${r.error}`);
    if (r.rateLimited && r.retryAt) log(`  Google News asked to wait. Next search allowed at ${new Date(r.retryAt).toLocaleTimeString()} (in ${Math.ceil((r.retryAt - Date.now()) / 1000)} s).`);
    log(`  sent: ${r.query}`);
    log(r.ok ? `  ${r.count} stories, ${r.newCount} not in the main feed` : '  0 stories this time');
    if (r.ok) r.items.filter((i) => i.isNew).slice(0, 3).forEach((i) => log(`    new: ${i.title}  [${i.sourceName}]`));
  }
  if (!mainFeedChecked) log('\n(The main feed could not be loaded, so "new" means "not checked".)');

  const v = verdict(main.sources, results);
  log('\n' + summary(v));
  for (const p of v.problems) log('  - ' + p);
  return v;
}

module.exports = { verdict, summary, main };

if (require.main === module) {
  main().then((v) => process.exit(v.exitCode)).catch((e) => { console.error('Check failed:', e.message); process.exit(1); });
}
