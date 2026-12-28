# StoryMaze — Public website (storymaze.in)

The public website is a small, fast static site for everyone, including search engines: what StoryMaze is, plans and
prices, branches and hours, how it works, franchising and contact, plus a **Books** page of what's popular and new. The app (members and staff) lives separately at
`app.storymaze.in`.

| Address                            | What                                      | Code                                                                                  | Hosting target                               |
| ---------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------- |
| `storymaze.in`, `www.storymaze.in` | Public website                            | `apps/site`                                                                           | `site` (Hosting site `storymaze-website`)    |
| `storymaze.in/account`             | **Member area**: everything a member does | `apps/web` member pages (`member.html`, `src/memberMain.tsx`, `src/memberRoutes.tsx`) | `site` (built into `apps/site/dist/account`) |
| `app.storymaze.in`                 | Staff app (console only)                  | `apps/web`                                                                            | `app` (Hosting site `stories-by-crossmaze`)  |

## How it's built

- **Plain HTML pages** (`apps/site/index.html`, `books/`, `plans/`, `branches/`, `how-it-works/`, `franchise/`, `contact/`,
  `feedback/`, `offer/`, `join/`, `refer/`, `404.html`), so every page's text is in the HTML that search engines read. Vite builds them; the shared header,
  footer and head tags are in `apps/site/src/partials` (included with `<!-- include:header -->`).
- **Two looks**, both kept (`apps/site/src/site.css`; fonts Poppins and Nunito, self-hosted): _Aurora night_ (the
  default, `data-theme="candy"`) and _Reading room_ (`data-theme="library"`). How they're drawn: [Look](#look).
  - **Choosing:** the default is `VITE_SITE_THEME` in `apps/site/.env` (and in `apps/web/.env.production` for the
    member area). Visitors can switch in the footer (_Look: Night sky · Reading room_; Night sky is stored as
    `candy`, the name the member area uses); the choice is saved in the browser for the website and the member area.
    Preview either with `?theme=candy` or `?theme=library`.
  - Text meets WCAG AA in both, light and dark; animation stops for people who prefer reduced motion.
  - The member area keeps its own two looks (`apps/web/src/member/memberTheme.css`). Logo: `public/logo.svg`.
- **Live data:** plans with today's prices (offers included), branches with hours, phone and delivery, and the number
  of titles come from `GET /api/public`. That's a Hosting rewrite to the `sitePublic` function
  (`functions/src/site/public.ts`), which returns only public fields of active organizations, branches and plans.
  The CDN caches it for 5 minutes (browsers for 1), so a price change shows on the site within about 5 minutes.
  Every page's head preloads it (`partials/head.html`), so the request starts before the script has loaded; the
  script's own request (`loadSnapshot` in `src/data.ts`) must stay a plain GET with no headers, or the browser would
  fetch the data twice. Rendering is in
  `apps/site/src/render.ts` (every value escaped) and tested in `apps/site/src/test`.
- **Book shelves** (Books page, and two on the home page): _Trending this month_ (most loans in 30 days), _New to
  the library_ (newest titles), _All-time favourites_ (sum of every copy's loans), _Most wanted_ (members waiting
  in reservation queues), _Top picks for every age_ (most loans in 90 days per age group, as tabs) and _Explore by
  genre_ (titles per genre). They're built from counts only, never member details, by `functions/src/site/showcase.ts`
  into `public/showcase` (rules deny clients), rebuilt by the maintenance job every 6 hours, and shown as
  sideways-scrolling shelves with the cover (or a drawn cover: a colour and a moon, sun, star, wave or
  stripe motif picked from the title), a ribbon (#1, New, 5 waiting)
  and why the book is there. An empty shelf hides its section (and its _jump to_ chip), so a new library never
  shows blank shelves; with every shelf empty the Books page hides its _jump to_ bar too and says the shelves are
  being filled, with links to the branches and the catalogue. Arrow buttons scroll a shelf with a mouse; touch screens swipe. A book opens a quick view
  (cover, author, age group, genres, why it's popular) with _Reserve it_ (`/account/explore?q=<title>`) and
  _Become a member_.
- **Plans** show one price per card with a _Monthly / 3 months / 6 months / Yearly_ switcher, the monthly cost and
  saving of longer periods, the offer badge and the refundable deposit. _Choose_ goes to
  `/account/membership?plan=<id>&d=<period>`: after sign-in (or sign-up and joining a branch) the member area
  highlights that plan with that period picked. The organization's recommended plan (staff tick _Recommended plan
  on the website_ in the console's Subscription plans; docs/SUBSCRIPTIONS.md) comes in the feed with
  `featured: true` and is drawn as a night card with a _Recommended_ ribbon on its top edge (out of the flow, so the
  prices of cards side by side stay level), and only its _Choose_ buttons filled. On the home page's short list (three
  plans, all organizations in one grid) each organization's recommended plan keeps a place, taking the place of the
  last of the others when it would otherwise fall outside, and has its ribbon beside its own organization's plans. An
  organization with no recommended plan has all its plans alike, each with a filled _Choose_ button; on the plans
  page each organization's group shows its own. A change shows
  within the feed's cache time (about five minutes). With no plans or no branches yet, the section
  shows a card with _Call_ and _WhatsApp_ for head office's number (Website → Contact) and hides its _All …_ link.
- **Branches** show the phone as read aloud (+91 72599 21508), _Call_, _WhatsApp_ (Indian mobile numbers),
  _Directions_ and email (above the buttons, so the button rows of cards side by side line up). A single branch sits beside a Google map (no key needed). Contact lists the same for
  every branch.
- **Forms and taps:** enquiry forms post to `/api/submit` and taps on _Call_ / _WhatsApp_ buttons to `/api/tap`, both
  served by `sitePublic` (`functions/src/site/inbox.ts`; what the console does with them: WEBSITE_ADMIN.md). Each
  has hourly limits (`SITE_LIMITS`, on the shared counters of `functions/src/core/limits.ts`), per visitor and for
  the whole website:

  |               | Per visitor per hour | Whole website per hour | Over the limit                                                          |
  | ------------- | -------------------- | ---------------------- | ----------------------------------------------------------------------- |
  | `/api/submit` | 8                    | 60                     | `429` with a plain message asking them to call instead; nothing is kept |
  | `/api/tap`    | 60                   | 1,500                  | still `204` (the page doesn't wait for it); the tap is not kept         |

  The feedback page (`/feedback?o=…&b=…`, not in the menu or the sitemap: a branch's link or QR code opens it) posts
  answers to `/api/feedback`, served by `sitePublic` too, with the same kind of hidden field for robots and limits of
  its own (10 an hour per visitor, 300 for everyone together; docs/FEEDBACK.md §4).

  The offer page (`/offer?o=…&l=…&c=…`, `noindex`, not in the menu or the sitemap, sends no referrer) is where someone
  without a StoryMaze sign-in reads and answers their offer letter through the joining link HR sent them
  (docs/HRMS.md §12): it shows the letter's terms, opens its PDF and takes "I accept" or "Decline" with a reason
  (`apps/site/src/offer.ts`; `GET`/`POST /api/offer`, served by `sitePublic`, never cached; 30 tries an hour per
  visitor and 600 for everyone together). A link that doesn't fit, or one for a letter replaced or withdrawn, says
  only that it is not available and to ask HR for a new one. Once the letter is answered or its date has passed, the
  link is used up: it says only that (already accepted or declined, or the date has passed), never the terms or the
  PDF again. The answer is kept with the time, the browser and the chain of addresses the request came through
  (`X-Forwarded-For`, whose right-hand entries Google's servers add).

  The joining page (`/join?o=…&l=…&c=…`, `noindex`, not in the menu or the sitemap, sends no referrer) is where a new
  joiner without a StoryMaze sign-in fills in their personal details, emergency contact, ID and bank details and
  uploads their photo and documents through the joining link HR sent them (docs/HRMS.md §18, D144;
  `apps/site/src/join.ts`; `GET`/`POST /api/join`, served by `sitePublic`, never cached; 60 tries an hour per visitor
  and 1,200 for everyone together). It asks only what the link asks for, marks what is needed, makes a large picture
  smaller (a JPEG, as the console does) and checks a file's size before sending it. A link that doesn't fit, was stopped, was used or has expired says only that it is
  not available and to ask HR for a new one. Once the form is sent, the link is used up.

  The referral page (`/refer?c=…`, `noindex`, not in the menu or the sitemap: a member's invitation link or QR code
  opens it) reads the invitation from `/api/refer` and posts the friend's details there, also served by `sitePublic`,
  with the same kind of hidden field and limits of its own (sending: 10 an hour per visitor, 30 per link, 300 for
  everyone together; reading the invitation: 60 an hour per visitor, 3,000 for everyone together; docs/ENQUIRIES.md
  §5).

  The document check (`/verify?code=…`, `noindex`, not in the menu or the sitemap: the code printed on a member's
  letter or certificate opens it) reads `/api/verify`, also served by `sitePublic`, and shows only whether the document
  is valid, its title, number and date, the member's first name and last initial, and the library and branch (30 checks
  an hour per visitor, 3,000 for everyone together; docs/MEMBER_LETTERS.md §5).

  A visitor is their address as the first `X-Forwarded-For` entry, hashed with the day (nothing that identifies them
  is kept). Anyone can claim any address there, so only the whole-website caps bound a flood; they sit far above real
  traffic. A tap is counted and saved in one transaction, so it is kept exactly when it was counted; a tap that can't
  be saved (many at once) is dropped with a warning, never answered with an error. A log line
  (`hourly limit reached: site-tap:all`, warning) marks the moment a cap fills.

- **Browser error reports:** the staff console and the member area (`/account`) post the failures people meet to
  `/api/client-error`, a rewrite to `sitePublic` on both Hosting sites (so it is same-origin, inside each CSP's
  `connect-src 'self'`; `functions/src/site/clientErrors.ts`). The browser sends faults only, at most 5 per page
  load, each different failure once, and none while offline (`apps/web/src/shared/reportError.ts`, production builds
  only). The server's own answers (no permission, not found, too many tries, a business rule) and a lost connection
  are what the app expects and tells the person about, so they are not sent; an error on the server's side
  (`INTERNAL`, `NO_ACCESS_CHECK`), an answer the app can't read and an action the deployed server lacks are. A report
  holds the app (`staff` or `member`), the message and the stack's first 10 lines, the route's pattern
  (`/ops/members/:memberId`, never the address with its ids or query) and the build id from the page's
  `stories-build` meta tag. The console's page patterns come with its code (`admin/AdminApp.tsx` adds them); a failure
  before that is named by its section (`/ops/*`), the server keeps the `*`. Emails, long
  numbers, ids, tokens and the query of addresses are masked in the browser and again on the server. Each report is
  one Cloud Error Reporting event (a `ReportedErrorEvent` log entry), grouped under the service `stories-staff` or
  `stories-member` and the build as its version. Limits: 30 an hour per visitor (as above) and 600 an hour from
  everyone together (`CLIENT_ERROR_LIMITS`); over them the report is dropped. The answer is always `204` (`405` for
  anything but POST), and nothing is stored but the limit counters.
- **Menu (phones):** a solid panel over a dimmed page; Escape, a tap outside or choosing a page closes it.
- **Settings** (`apps/site/.env`): `VITE_APP_URL` (where _Become a member_ and _Sign in_ go) and
  `VITE_CONTACT_EMAIL` (shown on Contact and Franchise; empty hides it and points people to the branches).
- **SEO:** a title, description, canonical URL and Open Graph tags per page, `robots.txt`, `sitemap.xml`, and an
  Organization description on the home page.

To change wording, edit the HTML page. To change what plans or branches show, change them in the app (Plans,
Branches); the site follows.

## Look

_Aurora night_ (`apps/site/src/site.css`, plain CSS with custom properties, no libraries, no remote fonts):

- **Night surfaces and paper.** The hero, page heads, the header pill, the _New to the library_ panel, the featured
  plan, calls to action, the contact panel and the footer are night sky (`--night-0/1/2`, an aurora glow, faint stars
  and a curved horizon of light); everything else is warm paper with white cards. Each surface sets `--fg`, `--fg-2`,
  `--accent`, `--hair` and `--focus`, so text, links and the focus ring follow it and cards inside go back to paper.
- **One brand colour.** `--brand` (default `#a3127a`) drives every accent: buttons, gradients, kickers, chips, the
  aurora. Its shades (`--brand-ink` for text on paper, `--brand-light` for text on night, `--brand-2`/`--brand-3`
  for the gradient, `--brand-btn`, `--brand-wash`, `--brand-glow`) are worked out in CSS with relative colours
  (`oklch(from var(--brand) …)`), with a `color-mix` fallback for older browsers, and keep AA contrast for dark and
  light brand colours alike (checked with teal `#0f766e`, yellow `#f5c400`, blue and green). Pages that know the
  organization (feedback, offer, referral) set it from the organization's colour with `applyBrandColour`
  (`src/theme.ts`); the public data carries no colour, so the main pages use the default. Browsers without relative
  colours (Chrome before 119, Safari before 16.4) get the same lightness-clamped shades worked out in
  `applyBrandColour` (`brandShades`, tested with yellow and white), passed to the `color-mix` fallback as
  `--brand-fb-*`; the plain mixes are only ever used with the default colour, which keeps AA with them.
- **Reading room** maps the night tokens to paper (light page heads, white header pill) and keeps the same layout.
- **Dark mode** (the device setting) darkens the paper, and night panels get a faint rim so they don't merge with it;
  **forced colours** get plain edges. **Print** turns the night into paper and ink (as the Reading room does), drops
  the gradient-clipped words to plain text and shows the sections that otherwise rise in on scroll.
- The phone's browser bar follows the look (`theme-color`: night navy, or the Reading room's paper), set by
  `syncBarColour` in `src/theme.ts`.
- **Motion** (floating covers, twinkling stars, a drifting aurora) runs only under
  `prefers-reduced-motion: no-preference`. Focus rings are always visible: gold on night, the brand ink on paper.
- **Phones:** the menu becomes a sheet under the header pill below 1100px; below 440px the wordmark hides to keep
  _Become a member_ and the menu button in one row. Every page is checked at 360px with no sideways scrolling.
- The server-written pages (`_t/page.html`: blog, posts, branch pages, About, Careers) and the festive cards use the
  same classes, so they follow the look without changes to `functions/src/site/render.ts`. The `k-N` colour classes
  they (and the home page's quotes) still carry are no longer styled: chips and quotes share one look.
- **Weight.** Every page loads one shared stylesheet (`site.css`, with the fonts' `@font-face` rules: about 13.7 kB
  gzipped); the home page adds `home.css` (hero, readers' tiles, franchise panel: about 3.2 kB) through `src/home.ts`,
  and the server-written pages add `pages.css` (post designs, branch pages, Careers: about 1.9 kB) through
  `src/pages.ts`. Both load after `site.css`. Keep the shared sheet near 14 kB gzipped: styles for one page go in
  that page's sheet. No JavaScript library; the motion is CSS.

## Managed content (console → Website)

Blog posts, branch pages (with the head librarian and their picks), offers, festive cards and site-wide words are
edited and published in the staff console: see [WEBSITE_ADMIN.md](WEBSITE_ADMIN.md). The blog, branch pages, About
and the sitemap are written by the `sitePages` function into the site's template `_t/page.html`.

## Member area (storymaze.in/account)

Members don't use the staff app. Everything they do is in the member area on the website, in the same look:
their account (plan, renewal, books with them, deposit; switch between their own and their children's
memberships), Explore and reserve, My books (borrowed, reservations, history, home delivery), Membership (choose or
renew a plan, upgrade, pay online or at the branch, payments, subscription history, deposit ledger, add a child) and
Profile (library ID card, details, appearance). It is the member pages of `apps/web`, built on their own by
`vite.member.config.ts` (base `/account/`) into the website's build, with the website's header, account tabs and
footer (`src/member/MemberShell.tsx`, `src/member/memberTheme.css`). Sign-in is on `/account/sign-in` (email and
password or Google; Zoho sign-in is for staff only). The backend is unchanged: the same `me-*` actions.

- The website's _Sign in_ goes to `/account/sign-in` and _Become a member_ to `/account/sign-in?create=1` (the
  create-account form) (`VITE_APP_URL` in `apps/site/.env`). A signed-out visitor sent to a member page signs in and
  comes back to it (`/account/sign-in?next=/membership…`; only paths on the site are followed).
- The staff app sends anyone who isn't staff to the member area, and old member addresses (`/membership`,
  `/my-books`…) to the same page there (`VITE_MEMBER_URL` in `apps/web/.env.production`). Staff see a _Staff
  console_ link in the member area (`VITE_STAFF_URL`) and _Member view_ in the console.
- Hosting serves `/account` and its pages from `account/member.html` (`firebase.json`, target `site`).
- **Installable, and the ID card works offline:** `/account/member.webmanifest` (scope `/account/`) and a small
  service worker (`src/member/sw.js`, production builds only: app shell network-first, hashed files cache-first,
  never Firebase or `/api`). Profile shows the last ID card saved on the device when the account can't load
  (`src/member/offlineCard.ts`: card fields only, cleared on sign-out). On phones the account tabs are a bottom bar.
  The header has _Install app_ where the browser offers it (on an iPhone, Safari's steps: Share → Add to Home
  Screen; `src/shared/InstallApp.tsx`).
- **Reservations** are placed at the member's home branch only (business rule D11); Explore shows other branches'
  shelves for information and _Reservations: n of max_ (waiting + held, against the plan's books at a time).
- **Event photos and the shop** (2026-12-19, where the _Event photo albums_ and _Members' shop_ modules are on):
  _Photos_ (`/account/photos`) lists the albums published to the member, opens one (the photos are read from
  Storage with the member's sign-in and a pass the server gives for a few hours, never by a public address,
  docs/ALBUMS.md §4) and takes the member's (or parent's) answer about photos; _Shop_ (`/account/shop`) shows what
  the home branch sells, takes an order (collect at the branch or with the next home delivery) and its online
  payment, and lists the member's orders (docs/SHOP.md). Both are linked from the account's home page.
- **Sign-in needs the website's address authorized:** Firebase → Authentication → Settings → Authorized domains →
  add `storymaze-website.web.app` (and `storymaze.in` once connected).

## Local development

```bash
npm run emulators   # terminal 1 (serves sitePublic from the seeded data)
npm run seed        # terminal 2, once
npm run dev:site    # terminal 2 → http://localhost:8082 (the website)
npm run dev:member  # terminal 3 → http://localhost:8083/account/ (the member area)
```

Tests and build: `npm run test:site`, `npm run build:site` (CI runs both).

## Going live (once)

1. **Create the Hosting site:** `npx firebase hosting:sites:create storymaze-website --project storymaze` (or Firebase
   console → Hosting → _Add another site_ → site ID `storymaze-website`). Site IDs are unique across all of Firebase;
   if it's taken, pick another (e.g. `storymaze-in`) and change `"site"` in `.firebaserc` → `targets`, `SITE_HOSTS` in
   `functions/src/site/pages.ts`, `WEBSITE` in `tools/publish.mjs` and `firebase/storage.cors.json` to that ID.
2. **Deploy the backend** (adds the `sitePublic` function): `npm run publish:all` (docs/DEPLOYMENT.md §2).
3. **Deploy the site once by hand:** `npm run deploy:site` (from an up-to-date `main` whose GitHub tests passed:
   the deploy guard, docs/DEPLOYMENT.md §2). It's then live at `https://storymaze-website.web.app` (or
   your site ID). Check the pages and that plans and branches load.
4. **Automatic deploys:** GitHub → Settings → Secrets and variables → Actions → **Variables** → `DEPLOY_SITE` =
   `true`. From then on every merge to `main` deploys the site after the tests (and the backend, when automatic).
5. **Domains** (docs/ENVIRONMENTS.md §7): in Hosting, open the **storymaze-website** site → _Add custom domain_ →
   `storymaze.in`, then `www.storymaze.in` redirecting to it. Open the **stories-by-crossmaze** site → _Add
   custom domain_ → `app.storymaze.in`. Add each record Hosting shows at your registrar.
6. **Update the addresses** once the domains say _Connected_: in `apps/web/.env.production`, set
   `VITE_MEMBER_URL=https://storymaze.in/account` and `VITE_STAFF_URL=https://app.storymaze.in`, and merge.

## Moving the website to the `storymaze-website` site (once, D92)

Until 2026-12-22 the website was served by the Hosting site `storiesforall-website`. With the StoryMaze name it moves
to a new site, `storymaze-website` (a Hosting site ID can't be renamed). The code already names the new site
(`.firebaserc` target `site`, `SITE_HOSTS` in `functions/src/site/pages.ts`, `firebase/storage.cors.json`,
`tools/publish.mjs`); the owner does the rest, in this order:

1. **Create the site, before the change that names it reaches `main`:**
   `npx firebase hosting:sites:create storymaze-website --project stories-by-crossmaze` (the project ID: the
   `storymaze` alias exists only once that change is on your computer; or Firebase console → Hosting → _Add another
   site_ → site ID `storymaze-website`). The merge starts a Deploy run whose _Public website_ job (`DEPLOY_SITE` is on)
   publishes to target `site`, now `storymaze-website`; without the site it fails. If the change reached `main` first,
   create the site now and re-run that job (Actions → Deploy → the run → _Re-run failed jobs_). Until the site
   serves, `storymaze.in` keeps working (the old site still serves it, and `sitePublic` takes the page template from
   the address the visitor is on), but pages on `storiesforall-website.web.app` fail: for an address not in
   `SITE_HOSTS` the template comes from `storymaze-website.web.app`. `npm run publish:all`'s last line also says it
   couldn't reach the website.
2. **Deploy:** the Deploy run after the merge publishes the site (with `DEPLOY_SITE` off: `npm run deploy:site` from an
   up-to-date `main` whose GitHub tests passed), and the backend when automatic deploys are on; otherwise
   `npm run publish:all` (docs/DEPLOYMENT.md §2), so `sitePublic` knows the new site's addresses and takes the page
   template from them. Check `https://storymaze-website.web.app`: the pages, plans and branches load.
3. **Storage CORS:** the bucket's list of sites allowed to read files is not part of any deploy. Once, from your
   computer with your own Google sign-in (docs/DEPLOYMENT.md, "One-time console steps", Storage CORS):
   `gcloud storage buckets update gs://stories-by-crossmaze.firebasestorage.app --cors-file=firebase/storage.cors.json`
   (it replaces `storiesforall-website.web.app` with `storymaze-website.web.app`).
4. **Sign-in:** Firebase → Authentication → Settings → Authorized domains → add `storymaze-website.web.app`. Then
   check that the member area signs in at `https://storymaze-website.web.app/account`.
5. **Domains:** in Hosting, open the old **storiesforall-website** site and remove the custom domains `storymaze.in`
   and `www.storymaze.in`; then open **storymaze-website** → _Add custom domain_ → `storymaze.in`, then
   `www.storymaze.in` redirecting to it, and update the records Hosting shows at your registrar. Wait until both say
   _Connected_ (SSL can take up to a day).
6. **Delete the old site** once the new one serves `storymaze.in`: Hosting → **storiesforall-website** → ⋮ → _Delete
   site_ (or `npx firebase hosting:sites:delete storiesforall-website --project storymaze`), and remove
   `storiesforall-website.web.app` from the authorized domains.
