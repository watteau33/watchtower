# Watchtower

A personal news reader. One fast list of headlines from Drudge Report, NPR and PBS NewsHour. Every headline is labeled with its source and links to the original story.

**Putting it online, using it on your iPhone, updating and fixing it:** see [DEPLOY.md](DEPLOY.md).

## Run it

Needs Node 20 or newer. No install step: the app has no runtime dependencies.

```sh
npm start          # http://localhost:3000
PORT=4000 npm start
```

## What it does

- **For you** ranks headlines by recency plus your follows, votes and learned topics. No topic takes over the list: each followed topic, and each topic you voted More on, shows only its 3 newest stories from the last 24 hours.
- **Latest** is strict newest-first. Your preferences never reorder it, but topics you voted Less on are kept short there too.
- **Saved** lists your bookmarks.
- **Search** (press `/`) filters the headlines already loaded and also searches Google News for fresh ones. New stories that aren't in your feed yet appear under a "From Google News" line. Commas search each term separately (`lead, bomb`). If Google News can't be reached, a red notice says so (with Retry) and the loaded headlines still filter. If Google rate-limits searches (HTTP 429), Watchtower stops sending searches until Google's Retry-After time (or 1 minute, doubling up to 15, when it gives none), keeps the main headlines and the last results on screen, and says when you can retry.
- **Follow this search** (under the search box) saves what you searched as a followed topic. Watchtower keeps checking Google News for it and brings new matching stories into For you. Latest is never affected.
- **Topics** (top right) is where you follow phrases like "Ukraine", "cyberattacks" or "Epstein files". Type several at once with commas (`lead, bomb` makes two follows). Spellings are treated as the same topic: `cyber attack`, `cyber attacks`, `Cyber-Attacks` and `cyberattacks` all match each other, and following one when you already follow another says so.
- **No repeats:** the same link (ignoring tracking parameters and `www`) or the same headline is listed once. Sources are in priority order, so Drudge, NPR and PBS keep a story over a Google News copy.
- **Click a headline** to open a small pixel-art preview: 3-5 sentences taken from the article itself, the publisher, and a "Read original article ↗" link. A label says what the preview is based on: the full article, an excerpt only (for example a paywall teaser), or the headline only (with the reason). Cmd/Ctrl-click still opens the original in a new tab. On phones the preview is a sheet along the bottom; tap outside, swipe down, × or Esc closes it. Every headline goes through the same pipeline, whatever feed it came from (`lib/preview.js`): first it **identifies the exact article** (follows the link's redirects, e.g. Drudge's feedpress links, and reads the page's own metadata such as its canonical address and publisher credit). Google News links only redirect inside a browser, so for those it looks for the publisher's own copy by headline and date in the same places for every publisher (`lib/resolve.js`): the feeds the publisher's homepage lists, the news sitemaps its robots.txt lists, and Watchtower's own feeds from that website. A match must be on the publisher's site, have the same headline (or a near-identical one published within 48 hours), and be the only candidate; otherwise the original link is kept. Then **one extractor reads it**: full preview, excerpt only, or headline only. "Read original article" always opens the identified article, or the original link if none was found. A preview that falls short says whether Watchtower couldn't identify the article or couldn't read its text.
- **Price ticker:** a retro LED strip under the Report row scrolls the latest prices across once, rests for a minute, and comes back (it stands still if your system asks for reduced motion, and holds still while you hover over it). By default it shows SPY, gold (COMEX futures, per ounce) and the US average pump price for regular unleaded (the EIA's weekly figure, with the change from the week before). Stock and fund prices come from Yahoo Finance's free chart data, which needs no account, is about 15 minutes delayed, and is unofficial, so a failing price shows dashes or its last known value marked "(old)". Click a price to search the headlines for it. Choose what it shows under **Topics → Price ticker**: add stock or fund symbols (AAPL, QQQ) or gold, oil, silver, bitcoin, gas (several at once with commas); each is checked for a live price first, so a typo isn't added. Move prices earlier or later, remove them (removing all of them turns the ticker off), or reset to SPY, gold and gas. The **+** button at the end of the ticker opens these settings. Up to 10; saved in this browser.
- **Stock tickers as topics:** following `SPY` (or anything written `$XYZ`) means the stock, not the word: it matches "SPY" in capitals, "$SPY", or what it stands for ("S&P 500"), skips "Russian spy" headlines, and Google results are filtered the same way.
- **How often previews work:** `npm run check:previews` runs the pipeline on 25 real headlines across all four feeds (`-- 40` for more) and counts full previews, excerpts and headline-only results, with the reason for each miss. It takes the headlines from the running Watchtower, so it sends no extra request to Google.
- **More/less** on a headline votes for that story and teaches Watchtower the recognizable topics in its headline, such as "Gaza ceasefire", "hospital cyberattacks" or a person's name. A headline with no clear topic only counts for that story. "Learned from your votes" (in Topics) shows which votes taught each topic; you can nudge or forget each one. Single words learned by older versions can be cleared there without touching follows, learned topics or saved stories.
- **Less** takes effect right away, in both For you and Latest. The story itself goes, and its subject is cut down to the 2 newest stories from the last 3 days (1 after a second Less on that subject). The same event from other sources is cut to 1. If a headline also names someone or somewhere that is always in the news ("Trump raises tariffs"), only the subject (tariffs) is cut down, and the big name is pushed lower; a second Less on that name cuts it down too. A line above the list says how many stories are left out and why, with **Show** and **Manage** (Topics). Limits last until you undo the vote or forget the topic; the same-event matching lasts 21 days. Headlines that Capitalize Every Word are matched using names from the other headlines loaded at the time ("G20", "Nvidia"). Search still finds everything. Voting a follow below zero in Topics pauses it: it stops its Google News searches and is cut down like a Less topic.
- **Report** (center of the menu row) is "Your Watchtower Report": your main topics, the sources you return to, and patterns such as a lean or a doomscrolling streak, each with the activity behind it. **Watchtower Countermeasures** suggests specific stories with a reason: an explainer or recovery story when you keep opening one crisis, another followed topic, or coverage from a differently rated outlet or a primary source when your reading leans one way. Outlet leanings are rough ratings in `public/report.js` (`LEAN`); edit them freely.
- **Source chips** switch a source off. A chip turns red and says "is down" when a feed can't be fetched; the other sources keep working. If a feed fails after working earlier, its last headlines stay up for an hour with a note.
- **Support button:** the ♥ Donate button in the bottom-right corner opens a "Support Watchtower" card with a link to a Ko-fi page. It stays hidden until you set `kofiUrl` in `public/config.js` (see DEPLOY.md).

Follows, votes, bookmarks, your chosen view and your reading history (the stories you open, read and save, kept 90 days, for the Report) are saved in this browser (localStorage) and never sent anywhere. The Report has a "Clear reading history" button. Clearing site data erases all of it. Nothing is synced yet; see the roadmap.

## How ranking works

`score = recency + follows + topic votes + story vote`

| Part | Weight |
| --- | --- |
| Recency | up to 3, halving every 12 hours |
| Each followed phrase that matches | +4, capped at +8 |
| Topic votes (follows and learned words) | ±0.9 per step, capped at ±6 steps |
| Your vote on the story itself | ±2.5 |

Drudge's front page publishes no timestamps, so those headlines use the time this browser first saw them, shown as "Seen 2h ago". The weights live in `public/core.js` (`W`).

## Layout

```
server.js            local server (static files + /api/headlines)
api/headlines.js     the same endpoint as a Vercel function
lib/feeds.js         sources, fetching, caching, per-source failure handling
lib/parse.js         RSS / Atom / HTML-link parsing, no dependencies
lib/search.js        Google News search per topic, per-topic failure handling
lib/preview.js       article previews: article text and extractive summary
lib/safefetch.js     fetching pages and feeds from public addresses only
lib/ticker.js        prices for the ticker (Yahoo Finance chart data, EIA weekly gas prices)
lib/resolve.js       finding a story's own article by publisher, headline and date (feeds, news sitemaps)
scripts/sample-previews.js  npm run check:previews: preview success rate on real headlines
api/preview.js       the same preview endpoint as a Vercel function
api/search.js        the same search endpoint as a Vercel function
scripts/check-live.js  live check against the real sites
public/              the page (core.js: ranking and preferences; topics.js: topics in headlines; report.js: the Report)
test/unit/           npm test
test/e2e.js          browser test against fixture feeds (needs playwright)
docs/ROADMAP.md      GitHub, Supabase, Vercel, Clean Read, Bias Check
```

## Tests

```sh
npm test                      # unit tests
npm run check:live            # real Drudge/NPR/PBS/Google check; searches Ukraine and cyber attacks
                              # PASS (exit 0): all sources and both searches worked, one found something new
                              # PARTIAL PASS (exit 2): something new found, but a source or search failed
                              # FAIL (exit 1): no search found anything new
npm i --no-save playwright && npx playwright install chromium && npm run test:e2e
```

The end-to-end test uses local fixture feeds, so it runs without internet.

## Sources

Defined in `lib/feeds.js`. If an RSS address changes, edit it there. Drudge tries its RSS feed first and falls back to reading links from the front page.
