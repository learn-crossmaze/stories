# StoryMaze — Firebase & GitHub Setup

Two services, nothing in between:

- **GitHub** holds the code and runs CI.
- **Firebase** (one project) hosts the web app and provides Auth and Firestore.

| Where       | Firebase project                                                          | Config                                                  |
| ----------- | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| Your laptop | `demo-storymaze` (Emulator Suite only; `demo-` IDs never touch the cloud) | `apps/web/.env.emulator`                                |
| Live site   | `storymaze` (alias of the permanent project ID `stories-by-crossmaze`)    | `apps/web/.env.production` (written by `provision.mjs`) |

## 1. Local development (no cloud access needed)

```bash
npm ci && npm --prefix functions ci
npm run emulators      # builds functions; Auth :9099, Firestore :8080, Functions :5001, Storage :9199, UI :4000 (Java 21)
                       # (the first time, also gives the emulators their own sealing key in functions/.secret.local)
npm run seed           # demo data: orgs, branches, 10 personas (password stories-demo), 36 books, 84 copies, plans, members — emulator only
npm run dev            # app on http://localhost:8081 against the emulators
```

Demo personas: `super@`, `ho@`, `finance@`, `hr@`, `manager@`, `librarian@`, `delivery@`, `employee@`,
`franchise@`, `member@` — all `@stories.test`. The seed script forces the emulator hosts and the `demo-storymaze`
project, so it cannot touch the live project. Tests: see [TESTING.md](TESTING.md).

## 2. Create the Firebase project (once)

Firebase project IDs are globally unique and permanent; pick it deliberately. The owner account is
`learn@crossmaze.in`.

Run these from the repository folder (not your home or System32 folder), after `npm ci`:

```bash
npx firebase login --reauth
node tools/firebase/provision.mjs --project stories-by-crossmaze
```

If login fails with "Unable to authenticate using the provided code", run `npx firebase logout`, then
`npx firebase login` again and finish the browser sign-in within a few minutes.

`provision.mjs` is idempotent. It creates the project, registers the **Stories Web** app, writes its public config to
`apps/web/.env.production`, sets the project as the default in `.firebaserc`, creates Firestore in **asia-south1**
(delete protection on), enables **email/password** sign-in, deploys Firestore rules + indexes, and publishes the site
to `https://<project>.web.app`. Commit the two changed files.

## 3. Deploy from GitHub (done)

Backend deploys (functions, rules, indexes): see [DEPLOYMENT.md](DEPLOYMENT.md).

```bash
npx firebase init hosting:github
```

Answers: repository `learn-crossmaze/stories`; run a build script → **Yes**, `npm ci && npm run build`; deploy on
merge → **Yes**, branch `main`. This stores a deploy key as a GitHub secret and writes the workflows to
`.github/workflows/`. It also writes a pull-request preview workflow: delete it, because `ci.yml` already builds
PR previews, and only after the tests pass.

From then on: **merge to `main` → site is live.** Hosting deploys from GitHub; Security Rules and indexes are
deployed with the backend (`npm run publish:all`, docs/DEPLOYMENT.md §2) when they change. Every deploy from a
computer first checks that it is GitHub's `main` and that its tests passed.

In GitHub → Settings → Branches, make `main` the default branch and protect it (require PRs and the CI checks).

## 4. Console-only steps (owner)

| Step                                             | Where                                                                            | When                                                                         |
| ------------------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Enable **Google** sign-in                        | Authentication → Sign-in method                                                  | Now (creates the OAuth client)                                               |
| Custom domain                                    | Hosting → Add custom domain; then Authentication → Settings → Authorized domains | When the domain is decided                                                   |
| Upgrade to **Blaze** + budget alert              | Usage and billing                                                                | Before Cloud Functions / Storage                                             |
| **App Check** (reCAPTCHA Enterprise)             | App Check → Apps                                                                 | Before launch; put the site key in `VITE_APP_CHECK_RECAPTCHA_ENTERPRISE_KEY` |
| **Zoho Mail sign-in** for staff (OpenID Connect) | Authentication → Identity Platform, Sign-in method                               | When staff mailboxes exist; see §6                                           |

## 5. Configuration & secrets policy

- `apps/web/.env.*` hold only the **public** Firebase web config. Everything prefixed `VITE_` ends up in the browser
  bundle, so nothing secret may go there. They are committed.
- The only secret is the deploy key GitHub stores for you in step 3. Never commit service-account keys, App Check
  debug tokens, payment keys or SMTP credentials.
- The sealing key (`STORIES_SEALING_KEY`, which seals the secrets branches save and keys the Aadhaar index) lives in
  Secret Manager only (docs/DEPLOYMENT.md §0). The emulators use a random key of their own in the git-ignored
  `functions/.secret.local` (`tools/emulator-key.mjs`; the seed script reads it too), and the tests make a fresh one
  each run (`functions/vitest.config.ts`). Deleting `functions/.secret.local` makes a new key: secrets already saved
  in the emulators' data then no longer open (enter them again on their settings pages, which say which ones can't be
  read, or start from fresh data).
- Restrict the web API key in Google Cloud Console → APIs & Services → Credentials to the Firebase APIs and your
  site's domains.

## 6. Staff sign-in with Zoho Mail (single sign-on)

Staff with a Zoho Mail mailbox (e.g. `name@storymaze.in`) can sign in with **Continue with Zoho Mail** instead
of a separate StoryMaze password. Zoho is added to Firebase Authentication as an OpenID Connect provider with the id
`oidc.zoho`. Access still comes only from roles: a Zoho sign-in alone gives no staff access until someone grants
roles to that email in **Staff & roles**. Members keep signing in with email/password or Google.

**Cost:** Firebase charges nothing for the first 49 monthly users of OpenID Connect providers, then about $0.015
per monthly user (Identity Platform pricing). Zoho charges nothing for the sign-in itself.

Set up once (owner):

1. **Zoho API Console** (<https://api-console.zoho.in>, signed in as the Zoho Mail admin) → _Add Client_ →
   _Server-based Applications_:
   - Client name: `StoryMaze`; Homepage URL: `https://storymaze.in`
   - Authorized redirect URIs: `https://app.storymaze.in/__/auth/handler` and, until §7 step 3 is done,
     `https://stories-by-crossmaze.firebaseapp.com/__/auth/handler`.
   - Create, then copy the **Client ID** and **Client Secret**.
2. **Firebase console** → Authentication → Settings → **Upgrade to Firebase Authentication with Identity Platform**
   (needs the Blaze plan, which the project already has; existing users and sign-in methods are unchanged).
3. Authentication → Sign-in method → _Add new provider_ → **OpenID Connect**:
   - Grant type: **Code flow**
   - Name: `zoho` (the provider id must become exactly `oidc.zoho`)
   - Client ID and Client secret from step 1
   - Issuer (URL): `https://accounts.zoho.in` (Zoho's India data centre; if your Zoho account was created on another
     data centre, use that one, e.g. `https://accounts.zoho.com`)
4. Authentication → Settings → **Authorized domains**: add `app.storymaze.in` once the app is served there.
5. Set `VITE_ZOHO_SIGN_IN=true` in `apps/web/.env.production` and merge: the button appears after the deploy.

**People who already have a StoryMaze account** with the same email (password or Google): their first _Continue with
Zoho Mail_ is refused with a message asking them to sign in once the usual way; that sign-in links Zoho to their
account, and from then on either way works. Use the same email in Staff & roles as the Zoho mailbox.

Locally, `.env.emulator` switches the button on and the Auth emulator shows a fake sign-in screen for `oidc.zoho`.

## 7. Name and addresses: StoryMaze and storymaze.in

The platform is called StoryMaze (D92): the brand, the domain storymaze.in, the Firebase CLI alias, the website's
Hosting site, the emulators' project and the package names all carry the new name. What people see:

| Where                                           | Name                                                                                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| CLI and workflows                               | `--project storymaze` (alias in `.firebaserc`; until 2026-12-22 `stories-for-all`)                                                      |
| Function settings                               | `functions/.env` (committed, non-secret); private ones in `functions/.env.storymaze` (git-ignored; the CLI loads `.env.<alias>`)        |
| Staff app                                       | `https://app.storymaze.in` (custom domain on Hosting site `stories-by-crossmaze`)                                                       |
| Member area                                     | `https://storymaze.in/account` (part of the website; docs/SITE.md)                                                                      |
| Public website                                  | `https://storymaze.in` and `www` (Hosting site `storymaze-website`; until 2026-12-22 `storiesforall-website`; docs/SITE.md)             |
| Sign-in windows, password-reset links           | `app.storymaze.in` (after step 3)                                                                                                       |
| Firebase console, Google sign-in consent screen | "StoryMaze" (display names)                                                                                                             |
| Emulators (your laptop)                         | project `demo-storymaze` (until 2026-12-22 `demo-stories`; if data you saved from the emulators doesn't show, run `npm run seed` again) |
| Packages                                        | `storymaze` (root), `@storymaze/web`, `@storymaze/site`, `storymaze-functions`                                                          |

What keeps its old name, on purpose:

| What                                                                                                                                                                         | Why                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Firebase project ID `stories-by-crossmaze` and its default Hosting site (serves app.storymaze.in)                                                                        | A project ID and a default site can never change. Google needs the real ID in `VITE_FIREBASE_PROJECT_ID`, service-account emails, Cloud Functions URLs and the Hosting deploy action. |
| The storage bucket `stories-by-crossmaze.firebasestorage.app`                                                                                                                | A bucket can't be renamed; every stored file and its download address lives there.                                                                                                    |
| Names of settings and secrets: `STORIES_SEALING_KEY`, `VITE_STORIES_*`, `STORIES_SITE_URL`, `STORIES_DEPLOY_FORCE`, GitHub's `FIREBASE_SERVICE_ACCOUNT_STORIES_BY_CROSSMAZE` | The values are saved under these names (Secret Manager, `.env` files, GitHub). A new name would silently drop them; the sealing key must never change (D23).                          |
| Firestore data (collections, fields, codes stored on records)                                                                                                                | Data already written keeps working; nothing in it names the platform for people to see.                                                                                               |
| Keys the browser keeps (`localStorage`, `stories:` names)                                                                                                                    | People's saved choices (look, branch, columns) would reset.                                                                                                                           |
| Names in the code (TypeScript identifiers), the git repository `learn-crossmaze/stories`, the Firebase web app "Stories Web"                                                 | Not seen by people. `provision.mjs` finds the web app by that name. The owner may rename the repository on GitHub later (GitHub redirects the old address).                           |
| The staff card code prefix `STORIES-STAFF:` on cards printed before 2026-12-22                                                                                               | Cards already printed carry it, so kiosks and scanners still read it; cards printed since carry `STORYMAZE-STAFF:` (docs/DEVICES.md §5, D141).                                        |
| `storiesforall.in` in the history (changelog, D92, the one-off staff email move)                                                                                             | It records what happened; the domain itself is retired.                                                                                                                               |

One-time steps (owner), in this order. Before the change that renamed the alias and the website's Hosting site
reaches `main`, create the new site, so the first Deploy run after it can publish the website there:
`npx firebase hosting:sites:create storymaze-website --project stories-by-crossmaze` (the `storymaze` alias exists only
once that change is on your computer; docs/SITE.md, "Moving the website to the `storymaze-website` site", step 1).

1. **Private function settings (only if you have them):** if you kept a local `functions/.env.stories-for-all` (or an
   older `functions/.env.stories-by-crossmaze`), e.g. with a Google Books key, rename it to `functions/.env.storymaze`
   (PowerShell: `Rename-Item functions\.env.stories-for-all .env.storymaze`). Under the old alias Firebase skips it
   without a word, and the deploy would go out without what it holds (App Check enforcement, the Google Books key):
   the deploy guard and `npm run publish:all` stop while `functions/.env.stories-for-all` exists. The Firebase CLI
   itself refuses only `.env.stories-by-crossmaze` (the project ID) next to `.env.storymaze`; keep one of them.
   Non-secret settings stay in the committed `functions/.env`.
   If you once chose the project with `npx firebase use stories-for-all`, choose it again by its new alias:
   `npx firebase use storymaze`.
2. **App domain:** Firebase console → Hosting → the **stories-by-crossmaze** site → _Add custom domain_ →
   `app.storymaze.in`. Add the DNS record it shows at your registrar (host `app`), next to Zoho's mail records,
   and wait until Hosting says _Connected_ (SSL can take up to a day). Then Authentication → Settings →
   **Authorized domains** → add `app.storymaze.in`. The bare `storymaze.in` and `www` go to the public
   website (docs/SITE.md).
3. **Sign-in on your own domain:** Google Cloud console → APIs & Services → Credentials → the _Web client (auto created
   by Google Service)_ → add the authorized redirect URI `https://app.storymaze.in/__/auth/handler`. Then set
   `VITE_FIREBASE_AUTH_DOMAIN=app.storymaze.in` in `apps/web/.env.production` and merge. Don't do this before step 2
   is _Connected_: until then Google sign-in would fail.
4. **Names people see:** Firebase console → Project settings → _Project name_ → `StoryMaze`. Google Cloud
   console → APIs & Services → OAuth consent screen → _App name_ `StoryMaze`, home page
   `https://storymaze.in`, authorized domain `storymaze.in` (covers `app.`).
5. **Emails:** Authentication → Templates → sender name `StoryMaze`; _Customize domain_ → `storymaze.in`
   (adds DNS records); _Customize action URL_ → `https://app.storymaze.in/__/auth/action`.
6. **Payments and messages (optional):** the Razorpay, Meta and Porter webhook URLs don't change. Update only the
   business name and website shown to customers in the Razorpay dashboard and the WhatsApp Business profile.
7. **Website on its new Hosting site** (2026-12-22): create `storymaze-website` (before the change reaches `main`,
   above), deploy, allow its address in the Storage bucket's CORS, move the `storymaze.in` and `www` domains to it
   and then delete `storiesforall-website` (docs/SITE.md, "Moving the website to the `storymaze-website` site").
