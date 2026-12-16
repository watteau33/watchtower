# Running Watchtower on your own

This guide covers putting Watchtower online, using it on your iPhone, updating it, and fixing it when something breaks. Nothing here needs Claude: everything runs on GitHub and Vercel's free plans, and you only need a browser (plus Terminal if you want to try changes on your Mac first).

## How it fits together

| Piece | What it does | Cost |
|---|---|---|
| **Your Mac** (`~/Documents/watchtower`) | Where you edit the code and try changes (`npm start`) | Free |
| **GitHub** (the `watchtower` repository on your account) | Keeps every version of the code. Uploading or editing files there publishes the site | Free |
| **Vercel** (Hobby plan, project `watchtower`) | Runs the live website at **https://watchtower-cdu8.vercel.app**. Every change on GitHub's `main` branch deploys automatically in about a minute | Free |
| **Supabase** | Not used yet. `supabase/schema.sql` is a draft for syncing follows and bookmarks between devices later (see `docs/ROADMAP.md`) | Free tier when you get to it |

The live site doesn't use your Mac at all. Once it's deployed, your Mac can be off.

Watchtower needs **no accounts, API keys or secrets**. It reads public news feeds, Yahoo Finance's public price data and the US Energy Information Administration's gas prices. Nothing in it calls Claude or any paid service.

Your follows, votes, bookmarks, ticker list and reading history are stored **in the browser on each device**, not on a server. Your iPhone and your Mac each keep their own set. Clearing Safari's website data deletes them.

## One-time setup

### 1. Create the GitHub repository

Already done. To make one again: sign in at github.com, open **github.com/new**, name it `watchtower`, choose **Private**, leave README, .gitignore and license **unticked**, and click **Create repository**.

### 2. Make a clean upload folder

The upload folder holds exactly what the website needs and nothing private: no `.env` files, no `node_modules`, no local settings. On this Mac it is `~/Documents/watchtower-upload`.

To make a fresh one after changing files in `~/Documents/watchtower`, run this in Terminal. It copies everything except `.env` files, `node_modules`, git history, Vercel and Mac settings, and logs:

```bash
rm -rf ~/Documents/watchtower-upload && rsync -a --exclude node_modules --exclude '.env*' --exclude .git --exclude .vercel --exclude .DS_Store --exclude '*.log' --exclude test/.tmp ~/Documents/watchtower/ ~/Documents/watchtower-upload/
```

### 3. Upload it through the browser

1. Open the repository page on github.com. Click **uploading an existing file** (on an empty repository) or **Add file → Upload files**.
2. In Finder, open `watchtower-upload` and press **Cmd-Shift-.** (period) to show hidden files. You should now see `.github` and `.gitignore`.
3. Press **Cmd-A** to select everything **inside** the folder, and drag it onto the GitHub page. Don't drag the folder itself, or everything ends up one level too deep.
4. Wait until every file is listed. Under "Commit changes", type a short message such as "Watchtower" and click **Commit changes**.
5. Check the result: the repository's top level must show `api`, `lib`, `public`, `vercel.json` and `package.json` directly, not inside a `watchtower-upload` folder.

Press **Cmd-Shift-.** again in Finder to hide hidden files again.

### 4. Put it on Vercel

1. Go to **vercel.com** and sign up or log in **with GitHub** (Hobby plan, free).
2. **Add New → Project**, then **Import** the `watchtower` repository. If it isn't listed, click "Adjust GitHub App Permissions" and give Vercel access to it.
3. Leave every setting as it is: `vercel.json` already sets them (no install or build step; the site is the `public` folder plus the four functions in `api/`).
4. Click **Deploy**. About a minute later you get an address like `https://watchtower-xxxx.vercel.app`. (Already done: **https://watchtower-cdu8.vercel.app**.)

If the build fails with "The pattern api/headlines.js defined in functions doesn't match any Serverless Functions", Vercel guessed the wrong project type: check that `vercel.json` contains `"framework": null`, or set **Settings → Build and Deployment → Framework Preset** to **Other**, then redeploy.

If the site shows Vercel's "404: NOT_FOUND" on every page, the files aren't at the top level of the repository on GitHub: check that `api`, `lib`, `public` and `vercel.json` appear on the repository's main page.

Optional: under **Settings → Domains** you can rename the free address (for example `yourname-watchtower.vercel.app`) or add a domain you own.

### 5. Add it to your iPhone

1. Open **https://watchtower-cdu8.vercel.app** in **Safari** on the iPhone.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.

Watchtower opens full screen with its tower icon. The Home Screen app keeps its own follows and bookmarks, separate from Watchtower opened in a Safari tab, so pick one way and stick with it.

## The Support button (Ko-fi)

The ♥ Donate button in the bottom-right corner links to Watchtower's Ko-fi page, **https://ko-fi.com/watchtower2** (set in `public/config.js`). With no address there, the button is hidden. It never shows personal payment details: it opens a small "Support Watchtower" card with one link to the Ko-fi page.

1. Make a Ko-fi page under Watchtower's name (for example `ko-fi.com/watchtowernews`), not your own, so tips don't show your personal identity.
2. On GitHub, open `public/config.js`, click the **pencil** icon, and fill in the address:

   ```js
   kofiUrl: 'https://ko-fi.com/watchtowernews',
   ```

3. Click **Commit changes**. The button appears on the live site in about a minute.

Only `https://ko-fi.com/<name>` addresses are accepted; anything else keeps the button hidden. To turn it off again, set it back to `''`.

## Updating Watchtower

Any change that reaches GitHub's `main` branch is deployed by Vercel within about a minute. Watch it under your project's **Deployments** tab. GitHub also runs the tests on every change (the **Actions** tab, set up in `.github/workflows/ci.yml`). A red ✗ there means a test failed.

**A small edit (one file):** on github.com, open the file, click the **pencil** icon, make the change, and click **Commit changes**.

**Changed files from your Mac:**

1. Edit the code in `~/Documents/watchtower`.
2. Try it on your Mac:

   ```bash
   npm start
   ```

   Open http://localhost:3000. Stop it with **Ctrl-C**.
3. Run the tests (about 3 seconds, no internet needed):

   ```bash
   npm test
   ```

4. On github.com, open the **folder** the file belongs in (for example `public`), click **Add file → Upload files**, drag in the changed files, and commit. Files with the same name are replaced. To upload several folders at once, drag the whole contents of a fresh upload folder (step 2 above) onto the repository's top level instead: unchanged files stay as they are.
5. To delete a file, open it on github.com, click **⋯ → Delete file**, and commit.

## Undoing a bad update

- **Fastest:** in Vercel, open **Deployments**, find the last version that worked, open its **⋯** menu and choose **Promote** or **Instant Rollback**. The site switches back within seconds. Your code on GitHub is unchanged.
- **In the code:** on github.com, open the file's **History**, open the version that worked, copy its text, and paste it into the file with the pencil editor. Or re-upload your earlier copy of that file.

## "Restarting" it

- **The live site** never needs restarting. Vercel starts the functions on demand and stops them when idle. If it seems stuck, open **Deployments**, then the latest deployment's **⋯** menu, and choose **Redeploy**.
- **On your Mac:** stop `npm start` with **Ctrl-C** and run it again. Restart after changing anything in `lib/`, `api/` or `server.js`. Changes to files in `public/` only need a page reload.

## When something breaks

Most problems come from outside sources changing, not from Watchtower.

| Symptom | Likely cause | What to do |
|---|---|---|
| A source chip turns red ("is down") | That site changed or removed its feed address | Find the new RSS address on the publisher's site and update it in `lib/feeds.js` (the `DEFAULT_SOURCES` list near the top). Then commit and push. |
| Search says Google is rate-limiting | Google limits automated searches. On Vercel, many sites share the same servers, so this can happen more often than at home | It recovers on its own. The headlines still work. |
| Ticker shows dashes or "(old)" | Yahoo Finance's free price data is unofficial and occasionally refuses requests | Usually recovers within minutes. If it never does, the address in `lib/ticker.js` needs updating. |
| Previews say "headline only" more than before | A publisher changed its page layout or started blocking readers | Run `npm run check:previews` (with `npm start` running) for a report of what works and why each miss failed. |
| The site shows an error page | Look at the function logs | Vercel → your project → **Logs**. Errors show which file and line failed. |

Health checks you can run on your Mac:

```bash
npm run check:live
```

That one checks every news feed. With `npm start` running in another tab:

```bash
npm run check:previews
```

That one tests 25 real article previews.

## Free plan limits

Vercel's Hobby plan is free for personal, non-commercial projects. Watchtower uses a small part of its monthly allowance: headline, search and ticker results are cached for 5 minutes, so many page loads cost one fetch. Vercel emails you if you get close to a limit; it doesn't charge on its own.

Vercel's Fair Use Guidelines restrict the Hobby plan to non-commercial use. Before turning on the Support button, read those guidelines on vercel.com to check whether a tip link fits your situation.

## Where things are

| Path | What it is |
|---|---|
| `public/` | The website: `index.html`, `style.css`, `app.js` (the page), `core.js` (shared matching and ranking), `topics.js`, `report.js`, icons |
| `api/` | The four Vercel functions: headlines, search, preview, ticker. Each one calls the same code in `lib/` as the local server |
| `lib/` | Feeds, search, article previews, prices |
| `server.js` | The local server for `npm start` (Vercel doesn't use it) |
| `vercel.json` | Vercel settings: the `public` folder and the function time limits |
| `test/unit/` | Tests (`npm test`) |
| `scripts/` | Health checks, plus `make-icon.js`, which redraws the Home Screen icon |
| `README.md` | What every feature does |
