# Review brief for Watchtower (first working version)

Please check this project independently. Don't assume the claims below are true; verify them.

## What it is
A personal news reader. Node 20+ server with no runtime dependencies (`server.js`, `lib/`), a plain HTML/CSS/JS front end (`public/`), and a Vercel-style function (`api/headlines.js`). Sources: Drudge Report, NPR, PBS NewsHour, Google News. Preferences (follows, votes, bookmarks) are stored in browser localStorage.

## Run it
```
npm test          # 12 unit tests, no network needed
npm start         # http://localhost:3000
```
`npm run test:e2e` runs a Playwright browser test against local fixture feeds (needs `npm i --no-save playwright` and `npx playwright install chromium`).

## Claimed as verified (by the author, in a sandbox)
- 22 of 22 unit tests pass.
- 17 browser checks pass against local fixture feeds, including Google News search ("Ukraine", "cyber attacks", "lead, bomb"), new-story detection, Follow this search, equivalent spellings, duplicate removal, and failure notices for a failed search and a failed followed topic.
- The real Google News search feed was opened in a browser on the author's Mac: both example queries returned HTTP 200 with 100 stories each, in the format the parser expects (`Headline - Publisher` titles, news.google.com redirect links, `<source>` tags). `test/fixtures/google-news-real-sample.xml` is a trimmed copy.

## NOT verified. Please look hardest here
1. **Live feeds.** The sandbox could not reach any news site, so the app itself has not run against real feeds. Run `npm run check:live` to do that (it searches Ukraine and cyber attacks and checks that at least one returns a story not in the main feed). These URLs in `lib/feeds.js` are unconfirmed:
   - Drudge: `https://feedpress.me/drudgereportfeed` (written from memory), with the front page as fallback.
   - NPR: `https://feeds.npr.org/1001/rss.xml`
   - PBS: `https://www.pbs.org/newshour/feeds/rss/headlines`
   - Google News: `https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en`
2. **Drudge front-page fallback** (`parseHtmlLinks` in `lib/parse.js`) was only tested on a tiny made-up snippet, not the real page.
3. **Google News.** Titles end in " - Publisher"; `splitPublisher` in `lib/feeds.js` strips that using the feed's `<source>` name. Links are Google redirect URLs (an extra hop to the publisher), so a story that NPR also publishes can look "new" unless the headlines match exactly. Google caps a search at 100 stories; Watchtower keeps 40.
4. **Ranking weights** (`W` in `public/core.js`) are reasonable guesses, not tuned.

## Specific things worth reviewing
- XML/HTML parsing is regex-based (`lib/parse.js`). Look for edge cases: CDATA, namespaces, odd entities, malformed feeds.
- `lib/feeds.js`: per-source failure isolation, caching, the 15-second minimum between forced refreshes, stale-copy handling.
- `server.js`: static file serving and path traversal protection.
- `public/app.js`: any place untrusted headline text could reach `innerHTML` (the intent is that all text goes through `textContent`).
- Links open with `target="_blank"` and `rel="noopener noreferrer"`; only http(s) URLs are accepted (`safeUrl`).
- Accessibility: keyboard focus, labels, contrast on the dark theme.

## Not built yet (planned, see docs/ROADMAP.md)
Supabase sync (draft schema in `supabase/schema.sql`, not applied), GitHub/Vercel deployment, Clean Read, Bias Check.

## Notes
- `docs/preview.html` is a standalone mock-up with made-up sample headlines. It is not the app.
- `docs/preview.html` shows an older design of the keyword box; the real app uses the Topics panel plus "Follow this search".
