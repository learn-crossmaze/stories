# StoryMaze — Deployment

One Firebase project, `storymaze` (alias of the permanent project ID `stories-by-crossmaze`; docs/ENVIRONMENTS.md §7),
Blaze plan, region `asia-south1`. The app is at `https://app.storymaze.in`, the public website at
`https://storymaze.in` (docs/SITE.md).

Until 2026-12-22 the alias was `stories-for-all` (D92). On a computer that deployed before then, once: rename a local
`functions/.env.stories-for-all` to `functions/.env.storymaze` (PowerShell:
`Rename-Item functions\.env.stories-for-all .env.storymaze`), and if you chose the project with `firebase use`, run
`npx firebase use storymaze` (docs/ENVIRONMENTS.md §7). Firebase skips a file left under the old name without a
word, so the deploy guard and `publish:all` stop until it is renamed. The website moves to the Hosting site
`storymaze-website`, which must exist before the change that names it reaches `main` (docs/SITE.md, "Moving the
website to the `storymaze-website` site").

| What                                                                               | How                                                                                                                    | When                                                                    |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Tests                                                                              | `.github/workflows/ci.yml`                                                                                             | every pull request, and as the first step of every deploy               |
| Backend: Cloud Functions, Firestore rules, indexes and TTL policies, Storage rules | `deploy.yml` → _Backend_ job once `DEPLOY_BACKEND` is on (§1); otherwise `npm run publish:all` from your computer (§2) | every push to `main`                                                    |
| Web app (Hosting target `app`)                                                     | `deploy.yml` → _Web app_ job                                                                                           | every push to `main`, **after** the tests pass and the backend deployed |
| Public website (Hosting target `site`)                                             | `deploy.yml` → _Public website_ job, once `DEPLOY_SITE` is on (docs/SITE.md); or `npm run deploy:site` (§2)            | every push to `main`, after the tests and the backend                   |
| PR previews                                                                        | `ci.yml` → _Preview channel_ job, after every test passed                                                              | every pull request from this repo (not forks or Dependabot)             |

`deploy.yml` runs one deploy at a time (a newer merge waits for the running one) and never publishes a site whose tests
failed or whose backend deploy failed, so the site can't get ahead of the backend ("the server is out of date").
Every deploy from a computer goes through the deploy guard (§2): it refuses anything but GitHub's tested `main`.

## 0. The sealing key (once, before the first backend deploy that needs it)

The functions seal the integration secrets branches save (Razorpay key and webhook secrets, the WhatsApp access token,
app secret and verify token, courier API keys and the delivery webhook token, and an organization's Facebook page
token, Meta app secret and verify token) and key the Aadhaar duplicate index and
the idempotency records (`functions/src/core/secrets.ts`). The key is a secret in Secret Manager, `STORIES_SEALING_KEY`
(32 random bytes, base64), never in Firestore or in this repository. **Create it before the next backend deploy**:
until it exists a deploy from GitHub stops ("In non-interactive mode but have no value for the secret
STORIES_SEALING_KEY"), and a deploy from your computer asks for the value (paste a key made with the first command
below; never type one: anything but 32 random bytes in base64 makes every action fail). From your computer, signed in
to Firebase as an Owner of the project:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"     # prints a new key: copy it
npx firebase functions:secrets:set STORIES_SEALING_KEY --project storymaze        # paste it when asked
npx firebase functions:secrets:get STORIES_SEALING_KEY --project storymaze        # shows version 1, ENABLED
```

Don't keep the key anywhere else (a note, a chat, a file): the functions read it from Secret Manager, and the one-off
migration below reads it from there too. The first deploy after this grants the functions' runtime service account
access to it (_Secret Manager Secret Accessor_, on that secret only).

**Never change the key** (no second `functions:secrets:set`, no new version, no "rotation"): secrets sealed with the
old key would no longer open, and Aadhaar index entries keyed with it would no longer match, so duplicate numbers
would get through. Payments, WhatsApp messages and courier bookings then stop until each branch enters its keys
again: _Settings → WhatsApp_ and _Settings → Delivery_ say which keys can't be read and ask for them on the next
save, and _Branches → Payments_ asks for the Razorpay secrets when it is saved. The WhatsApp verify token and the
delivery webhook URL are made anew on that save (give the courier the new URL). The maintenance job logs an error
("sealing check") within 15 minutes of a deploy with another key. If the key ever leaks, ask for a planned change of
key: it needs code that opens with the old key and seals with the new one.

If automatic backend deploys are on (§1), the GitHub deploy account needs one more role for the first deploy that
uses the key: see §1, step 1.

## 1. Turning on automatic backend deploys (once)

Until this is done the _Backend_ job is skipped and the owner deploys the backend by hand (next section) **before**
merging web changes that depend on it.

1. Google Cloud console → IAM → the service account in the GitHub secret `FIREBASE_SERVICE_ACCOUNT_STORIES_BY_CROSSMAZE`
   (it ends in `@stories-by-crossmaze.iam.gserviceaccount.com`; today it can only deploy Hosting) → add the roles
   _Cloud Functions Admin_, _Cloud Run Admin_, _Service Account User_, _Cloud Scheduler Admin_, _Firebase Rules Admin_,
   _Cloud Datastore Index Admin_, _Cloud Datastore Owner_ (TTL policies), _Artifact Registry Administrator_,
   _Secret Manager Viewer_, _Firebase Extensions Viewer_ and _Service Usage Consumer_.

   The functions use a secret (`STORIES_SEALING_KEY`, §0). _Secret Manager Viewer_ lets a deploy check that it
   exists, but a deploy that binds a function to it for the first time (the first deploy with the key, or a later
   one that adds a function using it) also reads the secret's access policy and grants the functions' runtime
   service account access to it, which Viewer can't. So also give this account **Secret Manager Admin on that one
   secret** (not on the project), once the secret exists: Google Cloud console → Security → Secret Manager →
   `STORIES_SEALING_KEY` → Permissions → Grant access → the same service account, role _Secret Manager Admin_. Or,
   with the Google Cloud CLI:

   ```bash
   gcloud secrets add-iam-policy-binding STORIES_SEALING_KEY --project stories-by-crossmaze \
     --member="serviceAccount:<the account's email>" --role="roles/secretmanager.admin"
   ```

   Without it such a _Backend_ job fails with a permission error on `secretmanager.secrets.getIamPolicy`. (Deploying
   from your own computer, `npm run publish:all`, needs nothing more: an Owner can already do this.)

2. Only if you keep private settings in a local `functions/.env.storymaze` (e.g. `GOOGLE_BOOKS_API_KEY=…`, and
   after App Check `ENFORCE_APP_CHECK=true`): GitHub → Settings → Secrets and variables → Actions → **Secrets** →
   `FUNCTIONS_ENV` = that file's whole content, so CI deploys keep them. `BOOTSTRAP_SUPER_ADMIN_EMAIL` is committed in
   `functions/.env` and needs nothing.
3. Same page → **Variables** → `DEPLOY_BACKEND` = `true`.
4. Run it once by hand: Actions → _Deploy_ → _Run workflow_. If it fails on a missing permission, the error names the
   role to add.

The job deploys without `--force`: if a change removes a function, the deploy stops and asks for confirmation — run
`npm run publish:all` once from your computer and answer **yes**, then re-run the workflow. Unchanged functions are skipped,
so a deploy that touches only the web app adds about a minute.

## 2. Publishing: GitHub for the sites, `npm run publish:all` for the backend

The same routine as the crossmaze-website project:

- **The staff app and the website deploy from GitHub by themselves** after every merge to `main` (Actions →
  _Deploy_): GitHub runs all the tests, builds, and publishes. Nothing to do on your computer. For the website,
  set the repository variable `DEPLOY_SITE` = `true` once (GitHub → Settings → Secrets and variables → Actions →
  Variables); the staff app already deploys this way.
- **The backend deploys from your computer**, when a change touches the functions or the Firestore/Storage rules
  (the change's notes say so). One command:

```bash
npm run publish:all
```

It gets the latest code (refusing a copy with changes or new files, as the deploy guard below does, whatever the
options), installs (`npm ci` for the apps and the functions), signs you in to Firebase if needed, and deploys
`firestore,functions,storage` (with `FUNCTIONS_DISCOVERY_TIMEOUT` set to 60 seconds, below). No tests and no site
builds run on your computer: GitHub has done them. Options: `--dry-run`, `--no-pull`, `--no-install`, `--skip-ci-check`
(emergency only, below). The script is `tools/publish.mjs`.

If a deploy would delete a function, Firebase asks first: answer **yes** when the function was removed on purpose.

**Before a release, the whole stack runs once on the emulators:** `npm run smoke` (docs/TESTING.md, Smoke test). It
builds the staff console, the website with the member area and the functions, starts the emulators with
`firebase.json` as it is deployed and checks the pages, their security headers, every rewrite to a function, the
`api` function signed out and in, and a public limit, stopping at the first problem. GitHub runs it with the other
tests (the _Smoke test_ job, so the deploy guard waits for it too); run it yourself after changing `firebase.json`,
a rewrite, a header or the build, before the pull request.

To publish a site from your computer instead (if GitHub's Deploy job failed after the tests passed): `npm run build
&& npx firebase deploy --only hosting:app --project storymaze`, and `npm run deploy:site` for the website.

### The deploy guard

Every `firebase deploy` of Hosting, Functions, Firestore or Storage first runs `tools/guard-deploy.mjs` (the
`predeploy` steps in `firebase.json`), whichever command started it: `publish:all`, `deploy:backend`, `deploy:site`,
`deploy`, a plain `npx firebase deploy`, and preview channels (`hosting:channel:deploy`) from a computer too. It
refuses unless:

1. the copy has no changes and no new files (`git status` is empty);
2. it is on `main`, at the same commit as GitHub's `main` (it fetches `origin/main` to compare);
3. GitHub's tests passed for that commit: the `ci / …` jobs of the _Deploy_ run in Actions (a skipped job, such as
   the PR preview on a push to `main`, counts as passed). This needs the GitHub CLI, signed in, once per computer:
   install it from cli.github.com, then `gh auth login`. `tools/ci-status.mjs` asks; a pass is remembered in
   `.firebase/ci-passed.json`, so a deploy of several parts asks GitHub once.

Before those it refuses, even with `STORIES_DEPLOY_FORCE=1`, while a `functions/.env.stories-for-all` is on the
computer: the private function settings under the alias used until 2026-12-22 (D92), which Firebase no longer reads,
so the deploy would quietly go out without them (App Check enforcement, the Google Books key). Git ignores the file,
so test 1 can't see it. Rename it (`Rename-Item functions\.env.stories-for-all .env.storymaze`) and deploy again.

What goes live is then exactly what GitHub tested. When it refuses, it says which of these failed and what to do
(usually `git checkout main && git pull`, or wait for Actions to finish). Inside GitHub Actions the workflows have
already tested the commit, so the guard lets those deploys through (`GITHUB_ACTIONS=true`). The guard checks every
time it is started, however its path is written (through a symlink or a Windows junction too): its rules are in
`tools/lib/deploy.mjs`, and `npm run test:tools` runs it on a throwaway copy through a symlinked path.

**Emergency only** (GitHub is down and production is broken): commit the fix on `main` on your computer, then
`npm run publish:all -- --no-pull --skip-ci-check` (`--no-pull`, because getting the latest code needs GitHub;
`--skip-ci-check`, because so does asking whether the tests passed). Or set `STORIES_DEPLOY_FORCE=1` for one command
(`STORIES_DEPLOY_FORCE=1 npm run deploy:backend`; in PowerShell
`$env:STORIES_DEPLOY_FORCE=1; npm run deploy:backend; Remove-Item Env:STORIES_DEPLOY_FORCE`). The guard then prints a
red warning listing what it skipped and lets the deploy go on. Tell the team why, and put the change through a pull
request straight after, so `main` matches production again.

## 3. Deploying the backend by hand (first time on a computer)

**Once, before the first deploy that seals secrets:** create the sealing key (§0), then run the one-off migration
15 minutes or more after that deploy ("One-off: sealing stored secrets", below).

**Once, before the first deploy that includes Storage** (book covers): Firebase console → **Storage** → _Get started_ →
location **asia-south1** (or the default), _production mode_. This creates the default bucket
(`stories-by-crossmaze.firebasestorage.app`); the backend deploy then publishes `firebase/storage.rules` and fails with
"Firebase Storage has not been set up" until this is done.

**Once, with the first deploy of the album rules** (2026-12-19, docs/ALBUMS.md §4): `storage.rules` read Firestore
(the album passes), which needs the Storage service agent to hold the _Firebase Rules Firestore Service Agent_ role.
`firebase deploy --only storage` asks to grant it the first time; if the deploy ran without asking, grant it once:

```bash
PROJECT_NUMBER=$(gcloud projects describe stories-by-crossmaze --format='value(projectNumber)')
gcloud projects add-iam-policy-binding stories-by-crossmaze \
  --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-firebasestorage.iam.gserviceaccount.com" \
  --role="roles/firebaserules.firestoreServiceAgent"
```

Until then members and staff see no album photos (every read is refused).

```bash
gh auth login                    # once: the deploy guard asks GitHub whether the tests passed (§2)
git checkout main && git pull --ff-only
npm ci && npm --prefix functions ci
npx firebase login
npm run deploy:backend
```

Later deploys need only `npm run publish:all`, which does all of the above (§2). The functions predeploy step
(`firebase.json`) installs any new function dependencies before building.

The first deploy enables the Cloud Functions, Cloud Build, Artifact Registry and Cloud Run APIs (a few minutes).
Scheduled functions also enable Cloud Scheduler. The backend deploys as **36 services** (`maxInstances: 5` each,
except `api` with 10 and the four webhooks and the kiosk with 3, so traffic on the public website or a burst of webhook
calls cannot take the CPU quota the staff app needs), well inside the project's Cloud Run CPU quota: `api`, which serves
every action of the app (512 MiB); the 7 older routers (`admin`, `catalogue`, `inventory`, `members`, `billing`,
`circulation`, `hr`), kept for one release so that open browser tabs and a web build that goes out before or after the backend keep working (remove them from
`functions/src/index.ts` in a later release; the deploy then asks to delete them, and 29 services remain);
4 webhooks (`razorpayWebhook`, `whatsappWebhook`, `deliveryWebhook`, `metaLeadsWebhook`), the check-in kiosk's calls
`kiosk` (`/api/kiosk` on the console's site, bound to the sealing key; docs/HRMS.md §8), the public website's
data endpoint `sitePublic` (which also takes both apps' browser error reports, `/api/client-error` on both sites, the feedback page's `/api/feedback`, the offer page's `/api/offer` and the referral page's `/api/refer`) and its server-rendered pages `sitePages` (blog, branch pages, About, sitemap), the `whatsapp-send`,
`email-send`, `enquiries-fromWebsite` and `imports-work` triggers (the last runs an import's check, import or rollback a
slice at a time, docs/IMPORT.md §6) and 18 scheduled jobs (`expireSubscriptions`, `enquiries`, `staffHourly` and
`stock` hourly, `expireHolds`, `maintenance`, `shop` and `kiosks` every 15 minutes (`kiosks`: check-in kiosks quiet in
opening hours, and scan photos past their 40 days, docs/HRMS.md §8), `expireDocuments`, `accrueLeave`,
`paymentsNightly`, `billsDue`, `branchMorning`, `dailySummaries`, `summaryEmails`, `birthdayWishes`, `partners` and
`albums` daily: `branchMorning` at 08:40 for branch upkeep's reminders (overdue upkeep tasks, missed checklists,
circulars to acknowledge, warranties and AMCs ending), each where its module is On at the branch (circulars: for the
organization, their one switch), docs/BRANCH_OPS.md; `dailySummaries` and `summaryEmails` at 09:45 India time to write
each staff member's daily summary and at
11:00 to email those still unread, docs/INSIGHTS.md; `birthdayWishes` at 09:15 for the birthday wishes an
organization switched on, after filling in older records, docs/LIBRARY.md §Members; `enquiries` reminds staff of
follow-ups from 9 am and fetches Facebook leads again, docs/ENQUIRIES.md; `billsDue` tells those who pay a branch's
bills at 09:20 which are due, docs/EXPENSES.md; `staffHourly` reminds managers of requests waiting for them and opens
those not decided in time to everyone who approves, docs/HRMS.md §15, then starts the offboarding of those whose last
working day has passed, §16, and closes joining links past their last day, deleting what was uploaded on them, §18; `albums` at 03:20 archives old photo albums and sweeps ended album
passes, docs/ALBUMS.md §5; `stock` sends the _Stock running low_ notices, docs/STOCK.md §4; `shop` checks unpaid orders with
Razorpay and gives back the items of those whose hold lapsed, docs/SHOP.md §5). `maintenance` finishes interrupted work: token updates
after role changes (users marked `claimsStale`), commands' steps after the commit that failed (docs/API.md), WhatsApp
messages and emails whose send never ran, was cut off or is due to be tried again (and tells a branch's WhatsApp
managers when messages keep failing, docs/WHATSAPP.md, and an organization's settings managers when emails do,
docs/EMAIL.md), and the website's book shelves (rebuilt every 6 hours). `paymentsNightly`
(02:10 India time) asks Razorpay about payments and refunds whose webhook may have been lost (docs/PAYMENTS.md
§Nightly check). Don't split actions back into separate exported functions: a new action in its domain's
`index.ts` is served by `api` (`functions/src/routes.ts`).

Reading `functions/src/index.ts` loads `firebase-functions` and three small files of ours (`core/options.ts`,
`core/router.ts`, `routes.ts`); each domain loads on its first call (docs/ARCHITECTURE.md §Loading on first use).
`firebase-functions` still loads the Firestore SDK for the four Firestore triggers (`whatsapp-send`, `email-send`, `enquiries-fromWebsite`, `imports-work`):
about 430 of the 760 files the entry reads (1,210 before). On Linux the entry loads in about 0.5 to 0.7 seconds
(1.1 to 1.5 before). The deploy's discovery step reads it with a 10-second limit by default; on Windows, where reading
many small files is slow, it has not been measured, so `npm run publish:all` keeps `FUNCTIONS_DISCOVERY_TIMEOUT=60`.
`npm run functions:package` (in CI after the functions build) loads the entry in a process of its own, as discovery
does, and fails if it reads another file of ours or one of our own dependencies (`pdf-lib`, `zod`, …), or if the
upload, as the Firebase CLI computes it from `firebase.json`, would miss a file the functions load; it prints what the
entry read and how long it took.

`api` goes to sleep when nobody has called it for about 15 minutes, and the first call after that waits a few
seconds while it starts. The app softens this by pinging it when someone opens the console or the member area.
To remove the wait altogether, keep one instance always running: add `minInstances: 1` next to `memory` on the
`api` line in `functions/src/index.ts`, merge it, and deploy once from your computer (`npm run publish:all`, answering **yes** to the
question about the higher minimum bill; the automatic deploy refuses it). That costs roughly USD 13-14 a month.

When a deploy removes
functions that no longer exist in the code, the CLI asks to delete them: answer **yes**. New Firestore indexes build in the background for a few minutes after deploy; until then the affected
screens show "couldn't load" and recover on their own.

## Optional: Google Books for "Find book details"

Book search works with Open Library alone. To add Google Books (better coverage of Indian editions):

1. Google Cloud console (project `stories-by-crossmaze`, shown as "StoryMaze") → **APIs & Services → Library** → enable **Books API**.
2. **Credentials → Create credentials → API key**; restrict it to the **Books API**.
3. Create `functions/.env.storymaze` (git-ignored, so the deploy guard doesn't count it as a change) with
   `GOOGLE_BOOKS_API_KEY=<the key>` and run `npm run publish:all`.

Without a key Google Books' shared anonymous quota is usually exhausted, and the search quietly uses Open Library only.

## Optional: Google Maps for home delivery (Delivery maps)

Home delivery works without Maps: typed addresses, the branch's flat fee, the rider's run in nearest-next order.
To add address search, checked locations, the fee by road distance and Google's route order (docs/DELIVERY.md §8):

1. Google Cloud console (the project the key will belong to; StoryMaze's own is fine) → make sure **billing** is on.
2. **APIs & Services → Library** → enable **Places API (New)**, **Geocoding API** and **Routes API**.
3. **Credentials → Create credentials → API key**. Edit it: _API restrictions_ → _Restrict key_ → tick only those
   three APIs. Leave _Application restrictions_ at _None_ (the calls come from Cloud Functions, which have no fixed
   address or referrer; the key never reaches a browser).
4. **Quotas**: a daily cap on each of the three APIs, and a **budget alert** on the billing account.
5. In StoryMaze, signed in as a Super Admin: **Settings → Platform → Maps** → paste the key, tick _Use Google Maps_, save,
   then **Try the key**. The key is sealed on the server (D23); it is not an environment variable and needs no deploy.
6. **Master Control → Modules** → switch **Delivery maps** on for the organization or the branches that should use
   it (it is Off on the live project until then).
7. For the fee by distance: each branch sets its map location and fee bands in **Settings → Delivery**.

To stop, untick _Use Google Maps_ (the key is kept) or switch the module off. To change the key, paste the new one,
save, and delete the old one in Google Cloud.

## One-time console steps after the first backend deploy

1. **TTL policies** are deployed with the indexes (`fieldOverrides` with `"ttl": true` in
   `firebase/firestore.indexes.json`): `idempotency` (30 days), `notifications` and `whatsappOutbox` (90 days),
   `siteCalls` (400 days), `rateLimits` (the hourly limits' counters, kept an hour past their hour), `signinCodes`
   (codes of the second sign-in step nobody used, a day), `vaultCodes` (codes to open a password nobody used, a day), `perfStats` (the speed figures, 60 days) and `siteRate` (the website's
   counters before `rateLimits`; nothing writes there any more, so its policy can go once the last ones have
   expired), all on `expireAt`. Nothing to do by hand; Firestore → TTL shows them a few minutes after the deploy.
2. **Claim Super Admin:** sign in to the site as `learn@crossmaze.in` (email verified), open `/setup`, click
   _Become Super Admin_. This works once; afterwards grant roles from _Staff & roles_.
3. **App Check (before launch):** register the web app with reCAPTCHA Enterprise, put the site key in
   `apps/web/.env.production`, then set `ENFORCE_APP_CHECK=true` in `functions/.env.storymaze` (and in the
   `FUNCTIONS_ENV` secret, §1) and redeploy.
4. **Storage CORS (for logos on downloaded ID cards):** the ID card's Download button draws the card in the browser,
   and the browser lets it include the organization's logo (docs/CONFIGURATION.md §Branding) only if the Storage
   bucket allows the two sites to read files. Once, from your computer with your own Google sign-in:

   ```bash
   gcloud storage buckets update gs://stories-by-crossmaze.firebasestorage.app --cors-file=firebase/storage.cors.json
   gcloud storage buckets describe gs://stories-by-crossmaze.firebasestorage.app --format="default(cors_config)"
   ```

   It lets the listed sites only read (GET). Without it a downloaded card is saved without the logo; the card on the
   screen and the printed card show it either way.

## Facebook and Instagram lead ads (for an organization that wants them)

Lead ads come in only after these steps at Meta and Settings → Platform → Facebook leads is switched on
(docs/ENQUIRIES.md §7). The Enquiries module must be On for the branches the leads go to. Per organization:

1. **A Meta app** (developers.facebook.com → My Apps → Create app, type _Business_), owned by the library's Business
   account. Add the **Webhooks** product. Its **App secret** is under App settings → Basic.
2. **Permissions:** the app needs `leads_retrieval`, `pages_manage_metadata`, `pages_show_list` and
   `pages_read_engagement` (and `ads_management` where Meta asks for it). For leads from people who are not the
   app's own admins or testers, the app must pass **App Review** for `leads_retrieval` and be switched to **Live**.
3. **A page access token** that does not expire: in Business Settings → System users, add a system user, give it the
   page and the app, and _Generate new token_ for the app with the permissions above. The library's page must give
   the app access to its leads (Page settings → Leads access → CRM: allow the app).
4. **Settings → Platform → Facebook leads** (a Super Admin): paste the page id, the page token, the app secret and a
   verify token you make up (any long random text), choose a default branch, _Check with Facebook_, give each lead
   form its branch, and save. Copy the **webhook address** the page shows:
   `https://asia-south1-stories-by-crossmaze.cloudfunctions.net/metaLeadsWebhook?o=<orgId>`.
5. **The webhook at Meta:** the app → Webhooks → _Page_ → _Subscribe to this object_: the callback URL from step 4 and
   the same verify token (Meta calls it once to check), then subscribe to the **`leadgen`** field.
6. **Subscribe the page to the app** (once, with the page token):

   ```bash
   curl -X POST "https://graph.facebook.com/v23.0/<page-id>/subscribed_apps?subscribed_fields=leadgen&access_token=<page-token>"
   ```

   (or Business Settings → Integrations → Leads access). Then switch **Leads come in** on and save.

7. **Test** with Meta's Lead Ads Testing Tool (developers.facebook.com/tools/lead-ads-testing): the lead appears under
   _Recent leads_ and as an enquiry at the form's branch within a minute.

Changing the app secret or the token later: paste the new one in Settings → Platform → Facebook leads (a blank field keeps
the saved one). Never put these keys anywhere else.

## One-off: audit details (once, after the deploy that keeps them apart)

Since this release an audit entry's details (what changed: before and after) live beside it in
`orgs/{o}/auditDetails`, for those who may open that kind of record (docs/RBAC.md §5.1). Entries written before still
carry them on the line, where every audit reader sees them, and the console shows no Details for them. Move them
once, right after the backend deploy, from your computer with your own Google sign-in (an Owner or Editor of the
project). It needs the Google Cloud CLI (`gcloud`; https://cloud.google.com/sdk/docs/install):

```bash
gcloud auth application-default login
gcloud auth application-default set-quota-project stories-by-crossmaze
npm --prefix functions ci
npm --prefix functions run migrate:audit-details -- --project storymaze                 # dry run: counts only
npm --prefix functions run migrate:audit-details -- --project storymaze --apply         # moves them
```

The dry run writes nothing and prints, per organization, how many entries it would move; `--apply` moves them, 200
entries per batch (each entry's details and its line change together). It is safe to stop and run again: an entry
already moved is skipped, so a second run reports everything as already done. A line "action no longer listed" names
an action the code no longer records: its details stay readable by Super Admins only. The script is
`functions/src/tools/moveAuditDetails.ts`; it costs one read per entry and two writes per entry moved.

## One-off: sealing stored secrets (once, after the deploy that seals them)

Since this release the secrets branches save are stored sealed, and the Aadhaar duplicate index is keyed (§0).
Everything saved before keeps working: a plaintext secret is read as it is and sealed the next time its settings page
is saved, and an index entry under its old id still blocks that number. To seal and re-key everything at once, run
the migration once, from your computer with your own Google sign-in (an Owner or Editor of the project), **at least
15 minutes after the backend deploy**: by then the maintenance job has sealed a check value with the functions' key
(`platform/sealingCheck`), which the migration checks its own key against. It needs the Google Cloud CLI (`gcloud`;
https://cloud.google.com/sdk/docs/install) and the functions' own key, copied straight from Secret Manager into this
terminal only. The functions use the version of the secret that was newest when they were deployed, so first check
that there is only one:

```bash
gcloud auth application-default login
gcloud auth application-default set-quota-project stories-by-crossmaze
npm --prefix functions ci
npx firebase functions:secrets:get STORIES_SEALING_KEY --project storymaze         # must list one version: 1, ENABLED
export STORIES_SEALING_KEY="$(npx firebase functions:secrets:access STORIES_SEALING_KEY@1 --project storymaze)"
npm --prefix functions run migrate:seal-secrets -- --project storymaze                 # dry run: counts only
npm --prefix functions run migrate:seal-secrets -- --project storymaze --apply         # seals and re-keys
unset STORIES_SEALING_KEY
```

If `functions:secrets:get` lists more than one version, stop and ask: the key was changed (§0), and the functions use
whichever version was newest at their last deploy. In PowerShell, set the key with `$env:STORIES_SEALING_KEY = (npx
firebase functions:secrets:access STORIES_SEALING_KEY@1 --project storymaze)` and clear it afterwards with
`Remove-Item Env:STORIES_SEALING_KEY`.

The dry run writes nothing and prints how many secrets it would seal and how many index entries it would move;
`--apply` makes the changes, each document in its own transaction. Before writing anything it opens, with the key it
was given, the maintenance job's check value and every value the functions have sealed since the deploy, and stops if
one doesn't open: the key is not the functions', or, when it opens the check value, that one value was changed or
copied from another branch (enter it again on that branch's settings page). `--apply` also stops if there is nothing
to check yet (the maintenance job has not run since the deploy): wait a few minutes and run it again.
(`--no-key-check` skips that stop; it is only for data no function has run on, such as a local emulator. Never use it
in production.) It is safe to stop and run again: what is already sealed or keyed is skipped, so a second run reports
everything as done. It reports, and leaves as they are, a text field in the private settings that is not a known
secret, an index entry that names another member than the one whose number it is, and index entries no member's
number accounts for.
The script is `functions/src/tools/sealSecrets.ts`. It costs a few reads per branch, and per member one read plus,
for members with an Aadhaar number, three reads and up to two writes.

After it has run, and once the idempotency records written before the deploy have expired (30 days), the code that
still looks for the old unkeyed ids (`legacyAadhaarKey` in `functions/src/core/aadhaar.ts`, `legacyInputHash` in
`functions/src/core/callable.ts`) can be removed.

## One-off: moving staff to a new email domain (D92, storiesforall.in to storymaze.in)

Staff who sign in with name@storiesforall.in keep their account (the same sign-in, roles and employee record) under
name@storymaze.in. Access goes by account, never by address, but the address is kept in a few places, and the
sign-in itself must move **before anyone signs in with a new Zoho mailbox**: a sign-in with an address no account has
makes a new account, with no roles. So, in this order:

1. Create the new Zoho mailboxes on storymaze.in. Tell staff not to sign in with them yet.
2. Run the move below, first as a dry run, then with `--apply`.
3. Press **Resend** on each invitation it lists (on the Staff page, under Invitations; a new franchise owner's on the
   Organizations page, under Invitations to franchise owners): the old link went to the old mailbox, and the new one
   goes to the new address.
4. Tell staff to sign in with the new address. Someone who used Continue with Zoho Mail presses it again, and signs in
   once with their password or Google when asked: the new mailbox is then linked. Someone the run lists as having
   signed in only with Zoho Mail first sets a password with "Forgot password?" (the email goes to the new mailbox).
5. Only then retire the old mailboxes.

Run it from your computer with your own Google sign-in (an Owner or Editor of the project). It needs the Google Cloud
CLI (`gcloud`; https://cloud.google.com/sdk/docs/install). In bash:

```bash
gcloud auth application-default login
gcloud auth application-default set-quota-project stories-by-crossmaze
npm --prefix functions ci
npm --prefix functions run migrate:staff-emails -- --project storymaze --from storiesforall.in --to storymaze.in                 # dry run
npm --prefix functions run migrate:staff-emails -- --project storymaze --from storiesforall.in --to storymaze.in --apply         # moves them
```

In PowerShell (the same commands):

```powershell
gcloud auth application-default login
gcloud auth application-default set-quota-project stories-by-crossmaze
npm --prefix functions ci
npm --prefix functions run migrate:staff-emails -- --project storymaze --from storiesforall.in --to storymaze.in
npm --prefix functions run migrate:staff-emails -- --project storymaze --from storiesforall.in --to storymaze.in --apply
```

Someone whose new mailbox has another name (ravi@storiesforall.in is now ravi.kumar@storymaze.in) is given with
`--map ravi@storiesforall.in=ravi.kumar@storymaze.in`, once per person, in both runs. `--apply` records who ran it:
the Google account of your sign-in, or, when that can't be found, the address you give with `--by <your email>`; with
neither it changes nothing.

What it does, for every sign-in account on the old domain (Firebase Authentication, all of them, a page at a time):
the copies of the address first, in one transaction per person with its audit entries (the profile, where staff
emails and the second-step code go; each organization's membership; the employee record linked to the account; the
website inbox's alert addresses), then the sign-in itself: the new address, marked confirmed, with the old Zoho Mail
sign-in unlinked so the new mailbox can link, and a refresh of the person's roles so a console that is open stops
using the old address at once. Firebase counts an email change as a major account change, which can end the person's
open sessions: expect staff to be signed out and to sign in again with the new address (step 4). An account whose
sign-in was already given its new address by hand (in the Firebase console) but whose roles and records were not is
found by those and has them moved. It also moves invitations still waiting for an old-domain address, account or
not, with their index entry (and, for one made with a joining, the employee record it links to), and lists them for
step 3.

It leaves as they are, and says so: someone whose new address already belongs to another account (usually one made by
signing in with the new mailbox too early: delete that account in the Firebase console, it has no roles, then run
again); two people who would get the same address (give one another with `--map`); someone whose new address another
employee record in the same organization already has (look at the two records in People); an invitation when one for
the new address is already waiting in that organization (cancel one), when the sign-in account on its old address is
left as it is or failed (it moves with that account on a later run, so the roles reach the account that moves), or
when its new address is another person's; an account whose sign-in was given some other address by hand while its
roles and records still have the old one (it says what to do); employee records with an old-domain address that no
moved account is linked to (change the email on the record in People if it should); and library members with an
old-domain address, whose contact details are theirs to change. History keeps the old address: audit entries, "by"
fields and employee history are not rewritten.

The dry run writes nothing and prints each change it would make; it ends with "Run again with --apply" when there is
work. It is safe to stop and run again: a moved account is no longer on the old domain, and one stopped between its
copies and its sign-in is still on it, so the next run finishes it. A second run after a full one finds nothing to do.
A line "FAILED, run again" names an account a step failed for before its sign-in moved. A line "moved, but" names
an account whose sign-in moved and a step after it failed; there is nothing to run again: if it says open sessions
were not told to refresh, the maintenance job does it within 15 minutes. Every move is in the platform's audit log
(`user.emailCopiesMoved` for the copies, `user.emailMoved` once the sign-in itself has moved, `invite.emailMoved`; by
`tools/staffEmails` with your address) and in each organization's (`staff.emailMoved`, `invite.emailMoved`, details
for those who see staff). With `FIRESTORE_EMULATOR_HOST` and
`FIREBASE_AUTH_EMULATOR_HOST` set it works on the emulators instead (and says so). The script is
`functions/src/tools/moveStaffEmails.ts` (the work: `functions/src/tools/staffEmails.ts`); it costs a read of every
employee, member and staff membership record, and a few reads and writes per person moved.

## Monitoring

Create these log-based alerts once (Cloud Logging → Logs Explorer → _Create alert_), sending to the owner's email:

| Alert                                                | Query                                                                 |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| Unexpected errors in actions                         | `resource.type="cloud_run_revision" severity>=ERROR jsonPayload.fn:*` |
| A scheduled job skipped documents or ran out of time | `severity>=WARNING jsonPayload.job:*`                                 |
| WhatsApp webhook signature failures                  | `jsonPayload.message="whatsapp webhook: bad signature"`               |
| Facebook lead webhook signature failures             | `jsonPayload.message="meta leads webhook: bad signature"`             |
| The functions' sealing key changed (§0)              | `jsonPayload.job="sealing-check"`                                     |

Also set a **budget alert** (Billing → Budgets) if not done yet.

## The staff app: installable, offline page, new versions

- **Installable:** `apps/web/public/manifest.webmanifest` and a small service worker (`apps/web/src/sw.js`, served as
  `/sw.js`, production builds only). Pages always come from the network (so a release shows at once and old code is
  never served); without a connection the worker shows `public/offline.html`, which tries again by itself. Only the
  offline page and the build's hashed files (`/assets/…`) are cached, in caches named after the build, which the
  next release clears. Firebase, `/__/` and `/version.json` are never touched. _Install app_ is in the account menu
  where the browser offers it (Chrome, Edge, Android); on an iPhone or iPad it shows Safari's steps (Share → Add to
  Home Screen). The member area has the same button in its header (`docs/SITE.md`).
- **Which build is running:** `apps/web/buildStamp.ts` records the commit (`STORIES_COMMIT` if set, else git, else
  `GITHUB_SHA`, else none: "local build") and the build time, and names the app with an id: a hash of the built
  files' names (each carries a hash of its content) and the offline page. All three go into a
  `<meta name="stories-build">` tag in `index.html` and into `/version.json`, never into the JavaScript, so building
  the same app again (a push that changed only the backend or the docs) keeps every file's name: open tabs keep
  loading their pages and the service worker keeps its caches. The app shows the version in the account menu; Super
  Admins see it in full on **Settings → Platform → Versions**, with every release from `apps/web/src/admin/changelog.ts`.
- **A release while a tab is open:** open tabs read `/version.json` every ten minutes and when they come back into
  view, and show _A new version is ready_ with Reload when its id differs from their own (a new commit with the same
  app offers nothing). Nothing reloads by itself, except a page whose code is gone (`shared/staleChunks.ts`).
- `firebase.json` serves `/sw.js`, `/version.json`, `/offline.html` and the manifest with `Cache-Control: no-cache`;
  the policy below already allows the worker (`worker-src 'self'`) and the version file (`connect-src 'self'`).
- **With each release people will notice,** add its lines to `apps/web/src/admin/changelog.ts` (plain words, who it
  affects, under the day it goes out).

## Backups

Enable Firestore **point-in-time recovery** (Firestore → Disaster recovery) before real member data is entered.
Scheduled exports are a later hardening step.

## Content Security Policy (report-only for now)

`firebase.json` sends a `Content-Security-Policy-Report-Only` header on both Hosting targets: the website (`site`,
one policy for the pages and a wider one for the member area at `/account`, which signs in and talks to Firebase)
and the staff app (`app`). Report-only means the browser **blocks nothing**: it only reports what the policy
would have blocked. Hosting applies matching header rules in order, so the `/account{,/**}` rule (after `**`)
replaces the site-wide values for the member area. `apps/site/src/test/hosting.test.ts` checks the policies.

What the policies allow, and why:

| Directive                                                                              | Allows                                                                                                                                                              | For                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `script-src`                                                                           | `'self'`, one `sha256-…` per inline script; apps also `apis.google.com` and reCAPTCHA; staff also `'wasm-unsafe-eval'`                                              | The theme/appearance script in each page's head; Google sign-in; App Check if turned on; reading a photo of an invoice (Tesseract is WebAssembly, D182) |
| `connect-src`                                                                          | site: `'self'` only. Apps: `'self'`, Identity Toolkit, Secure Token, Firestore, `*.cloudfunctions.net`, Firebase Storage, App Check; staff also `ifsc.razorpay.com` | `/api/public`; `/api/client-error` (both apps' error reports, docs/SITE.md); Firebase; the bank-branch lookup                                           |
| `frame-src`                                                                            | site: Google Maps embeds. Apps: `stories-by-crossmaze.firebaseapp.com` (sign-in), reCAPTCHA; staff also Firebase Storage (document previews)                        |                                                                                                                                                         |
| `img-src`                                                                              | `'self' data: blob: https:`                                                                                                                                         | Book covers come from Google Books, Open Library (and archive.org) and Firebase Storage                                                                 |
| `style-src`                                                                            | `'self' 'unsafe-inline'`                                                                                                                                            | A few inline `style` attributes (and React styles); inline styles can't run code                                                                        |
| `font-src`                                                                             | `'self' data:`                                                                                                                                                      | Poppins and Nunito are self-hosted (`@fontsource`)                                                                                                      |
| `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` |                                                                                                                                                                     | No framing (as `X-Frame-Options: DENY`), no plugins                                                                                                     |

JSON-LD (`<script type="application/ld+json">`) is data, not code, so it needs no hash.

**If you change an inline `<script>`** (in `apps/site/src/partials/head.html`, `apps/web/member.html` or
`apps/web/index.html`) or the `VITE_SITE_THEME` it contains, its hash changes: `npm run test:site` fails and prints
the new value; put it in `firebase.json`. If the Firebase project or auth domain changes, update the
`firebaseapp.com` host too.

**Checking for violations:** open the site, the member area (sign in, pay, reserve, book a delivery, show the ID
card) and the staff console with the browser's developer tools open (Console). Each would-be block shows as
`[Report Only] Refused to load … because it violates the following Content Security Policy directive: …`. The
Network tab shows the request it was about. Nothing is sent anywhere: there's no `report-uri` endpoint yet.

**When to enforce:** after at least a couple of weeks live with no reports on a full walk-through of every page
(Chrome and Safari, phone and desktop, both looks, signed in and out). Then rename the header key to
`Content-Security-Policy` in `firebase.json` (one target at a time, the website first), deploy, and walk through
again. Anything new that loads from another site (an analytics script, a payment widget, an embed) must be added
to the policy before it ships.
