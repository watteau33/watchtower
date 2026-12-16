# Roadmap

## Milestone 1 (this version)
Headlines from three sources, search, follows, votes, bookmarks, For you and Latest views. Preferences in browser storage.

## Milestone 2: sync and hosting

**GitHub.** Push this folder as a private repo. `.github/workflows/ci.yml` runs the unit tests on every push.

**Vercel.** Static files in `public/` plus the function in `api/headlines.js`. Vercel serves `public/` at the root. The function sets a 5-minute edge cache, so many page loads cost one fetch per source. `vercel.json` already sets the function timeout.

**Supabase.** Replace localStorage with a signed-in account so your follows, votes and bookmarks follow you across devices. Draft tables are in `supabase/schema.sql` (not applied anywhere yet). Plan:
1. Turn on email sign-in.
2. Add `SUPABASE_URL` and `SUPABASE_ANON_KEY` to Vercel and `.env`.
3. On first sign-in, upload the existing browser preferences, then read and write through Supabase.
4. Keep localStorage as the offline copy.
5. Row-level security so each row is readable and writable only by its owner.

## Milestone 3: Clean Read and Bias Check

**Clean Read.** A Safari Reader-style view for publicly accessible articles.
- A reader route fetches the article server-side and extracts the main text (Mozilla Readability or similar).
- Always show the source name, the author and date when present, and a prominent link to the original.
- Skip anything behind a login or paywall, and show a clear "open the original" message instead of working around it.
- Show a short excerpt for the extraction and respect robots.txt and `noindex`/reader opt-outs.
- Open question: how much of an article to store. Plan is to not store article text, only fetch on demand.

**Bias Check.** Compare how different sources cover the same story.
- Group headlines about one event across sources, starting with shared names, places and numbers in headlines.
- Show the headlines side by side with their source labels, so wording differences are visible.
- Optional later step: summarize what each source includes or leaves out. Frame it as a comparison, not a verdict on any source.
- Needs more than three sources to be useful. Candidates to add: AP, Reuters, BBC, and others you pick.
