# StoryMaze — Architecture

> Status: **Approved; Phase 0 implemented.** Where this document says Flutter, read "the web app" (see the decision below).
> Companion documents: [DATABASE.md](DATABASE.md) · [RBAC.md](RBAC.md) · [BUSINESS_RULES.md](BUSINESS_RULES.md) · [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)
>
> **Decision (2026-09-27): web only, one Firebase project.** The client is a Vite + React + TypeScript web app in
> `apps/web`, hosted on Firebase Hosting; there are no Android/iOS apps and no dev/staging/prod split. Sections below
> that mention Flutter, mobile apps, flavors or multiple environments are superseded by this; read "Flutter" as
> "the web app". Setup lives in [ENVIRONMENTS.md](ENVIRONMENTS.md); deployment in [DEPLOYMENT.md](DEPLOYMENT.md);
> callable conventions in [API.md](API.md).
>
> **As built (Phase 0):** `apps/web` (React, React Router, Firebase JS SDK) · `functions/` (2nd-gen TypeScript Cloud
> Functions, `asia-south1`) · `firebase/` (rules generated from `firebase/rules-src/`) · `tools/rbac` (generator).
> Claims are synced directly by the role-changing callables after commit, not by a Firestore trigger (simpler, no
> Eventarc; see RBAC.md §4).

---

## 1. Repository audit (2026-09-27)

| Item                                         | Finding                                                         |
| -------------------------------------------- | --------------------------------------------------------------- |
| Repository                                   | `learn-crossmaze/stories` (GitHub, private)                     |
| Commits / branches / files                   | **None.** The remote has no refs; the repository is empty.      |
| Flutter / Dart version                       | Not present (no `pubspec.yaml`)                                 |
| Firebase configuration                       | Not present (no `firebase.json`, `.firebaserc`, rules, indexes) |
| Cloud Functions                              | Not present                                                     |
| Screens / routes / models / state management | Not present                                                     |
| Design system / reusable components          | Not present                                                     |
| Tests                                        | Not present                                                     |
| CI/CD                                        | Not present (no `.github/workflows`)                            |
| Environment configuration                    | Not present                                                     |

**Conclusion:** greenfield. There is nothing to reuse, refactor, or conflict with. We adopt the target stack directly
(the brief allows this when the repository is empty).

### 1.1 Development-container audit

| Tool                | Status                                            | Impact                                                                                                         |
| ------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Node.js 22 / npm    | Available                                         | Cloud Functions (TypeScript), Firebase CLI, rules tests                                                        |
| Java                | Available                                         | Required by Firestore/Auth/Storage emulators                                                                   |
| Flutter / Dart SDK  | **Not installed**; SDK download host is reachable | Phase 0 installs a pinned Flutter SDK (via a SessionStart hook) so `flutter analyze/test` run in every session |
| Firebase CLI        | Not installed; npm reachable                      | Installed as a dev dependency (`firebase-tools`) — pinned, no global install                                   |
| firebase.google.com | Blocked by proxy                                  | Not required for emulators; real project deploys happen from GitHub Actions                                    |

### 1.2 Technology stack verification

| Required                               | Current            | Action                                                                                                        |
| -------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------- |
| Flutter + Dart (Material 3)            | absent             | Adopt — Flutter stable (3.3x), Dart 3.x, null-safe                                                            |
| Firebase Auth                          | absent             | Adopt — email/password, phone OTP, Google                                                                     |
| Cloud Firestore                        | absent             | Adopt — sole transactional DB                                                                                 |
| Cloud Functions                        | absent             | Adopt — **2nd gen, TypeScript, Node 22**                                                                      |
| Firebase Storage                       | absent             | Adopt                                                                                                         |
| FCM, Crashlytics, Analytics, App Check | absent             | Adopt (Crashlytics mobile-only; App Check reCAPTCHA Enterprise on web, Play Integrity / App Attest on mobile) |
| Firebase Hosting                       | absent             | Adopt — Flutter Web                                                                                           |
| Emulator Suite                         | absent             | Adopt — Auth, Firestore, Functions, Storage, Pub/Sub (scheduled jobs)                                         |
| GitHub + GitHub Actions                | repo exists, no CI | Adopt                                                                                                         |
| Riverpod / GoRouter                    | absent             | Adopt — Riverpod 2.x with code generation, GoRouter                                                           |
| Freezed + json_serializable            | absent             | Adopt for domain models                                                                                       |

No deviations from the required stack are proposed.

### 1.3 Technical & security risks identified up-front

| #   | Risk                                                                       | Mitigation                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Firestore has no joins, no unique constraints, no cross-document `CHECK`s  | All invariant-bearing writes go through Cloud Functions inside Firestore transactions; uniqueness via _index documents_ (e.g. `barcodes/{barcode}`) created in the same transaction                                                                                        |
| R2  | Custom-claims size limit (1000 bytes) vs. multi-org, multi-branch staff    | Claims carry only compact role/branch scope; authoritative membership lives in Firestore (see RBAC.md §4)                                                                                                                                                                  |
| R3  | Scheduled functions retry / overlap                                        | Deterministic document IDs for generated records (tasks, attendance, reminders) make generation idempotent                                                                                                                                                                 |
| R4  | Hot documents (global counters, per-branch daily stats)                    | Per-scope counters, sharded counters for high-write aggregates, human-readable codes allocated per scope                                                                                                                                                                   |
| R5  | Clients writing financial/inventory state directly                         | Rules **deny client writes** on every invariant-bearing collection; only the Admin SDK (functions) writes them                                                                                                                                                             |
| R6  | Offline cache showing stale availability or unconfirmed operations as done | Critical operations are callables (online-only); UI shows `Syncing / Confirmed / Failed` states; no optimistic success. Lists a page kept from an earlier visit are session memory only, always read again, and never used for availability, limits or money (§3, Loading) |
| R7  | Cost blow-ups from listeners and dashboard aggregation                     | Listeners only where real-time matters (librarian queue, delivery status, my tasks); dashboards read pre-aggregated summary docs                                                                                                                                           |
| R8  | Firestore search is weak (no full-text)                                    | `SearchService` abstraction; Phase 1 uses normalized prefix tokens + exact ISBN/barcode lookups; can be swapped for Typesense/Algolia extension later without UI changes                                                                                                   |
| R9  | Time zones (attendance, task due times, subscription end)                  | All instants stored as UTC `Timestamp`; every branch has an IANA `timeZone`; calendar keys (`2026-09-27`) computed in branch-local time                                                                                                                                    |
| R10 | Money rounding                                                             | All money stored as **integer minor units** (paise) + ISO currency; never floating point                                                                                                                                                                                   |
| R11 | Flutter Web bundle serving both members and admins                         | Single codebase, but two web entrypoints/hosting sites (member vs. staff console) so the member bundle stays lean — decided in M0                                                                                                                                          |
| R12 | Cloud Functions require the Blaze (pay-as-you-go) plan                     | Needs to be enabled on `stories-dev/staging/prod` by the project owner                                                                                                                                                                                                     |

---

## 2. High-level architecture

```text
                             STORYMAZE
                                 │
          ┌──────────────────────┴───────────────────────┐
          │                                              │
   Flutter mobile (Android / iOS)              Flutter Web (Firebase Hosting)
   one app, role-gated modules:                ├─ app.   → member experience
   Member · Employee · Librarian · Delivery    └─ admin. → HQ · Branch · HR · Finance · Franchise
          │                                              │
          └──────────────────────┬───────────────────────┘
                                 │ Firebase SDKs (+ App Check token)
       ┌─────────────┬───────────┼──────────────┬──────────────┐
       │             │           │              │              │
  Firebase Auth   Firestore    Storage       FCM        Crashlytics / Analytics
  (identity)      (reads via   (files via       ▲
       │          rules;       rules + signed   │
       │          client       URLs)            │
       │          writes only                   │
       │          on low-risk                   │
       │          docs)                         │
       │             ▲                          │
       ▼             │ Admin SDK (transactions) │
  ┌──────────────────┴──────────────────────────┴───────────────┐
  │              Cloud Functions (2nd gen, TypeScript)          │
  │  callable   → trusted business operations (issue, return,   │
  │               exchange, deposit adjust, payroll approve…)   │
  │  https      → payment webhooks (Razorpay), QR attendance    │
  │  scheduled  → subscription expiry, task generation,         │
  │               reminders, escalations, daily aggregates      │
  │  triggers   → claims sync, audit fan-out, notifications,    │
  │               availability & summary counters               │
  └─────────────────────────────────────────────────────────────┘
                                 │
                        Razorpay (payments/refunds) · Email provider (later SMS)

   GitHub ─► GitHub Actions ─► stories-dev ─► stories-staging ─► stories-prod
```

### 2.1 Where business logic lives

| Layer           | Responsibility                                                                                                                           | Never does                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Flutter         | Presentation, input validation for UX, state, offline-tolerant reads                                                                     | Decide availability, borrowing limits, money, statuses                        |
| Security Rules  | Read authorization (org/branch/role/ownership), write authorization for the few client-writable docs, field-shape validation on those    | Complex cross-document business rules                                         |
| Cloud Functions | Every state change with an invariant: circulation, subscriptions, deposits, payments, delivery, attendance, leave, payroll, tasks, audit | Trust anything from the client beyond the authenticated uid + validated input |
| Firestore       | Source of truth                                                                                                                          | —                                                                             |
| Storage         | Binary files; Firestore holds metadata + path                                                                                            | —                                                                             |

**Write policy (important):** clients write directly _only_ to low-risk, self-owned documents — notification read
flags, wishlist, preferences, draft checklist responses, and file uploads to their own staging paths. Everything else is
written by functions. This makes rules simpler (mostly read rules), makes audit logging uniform (one server-side
helper), and makes concurrency testable.

---

## 3. Repository layout

Code is organized **by domain**, and the same domain names are used in the backend, the web app and the docs.
Each domain on the server is one folder whose `index.ts` lists its actions; `functions/src/routes.ts` joins
them into the one deployed function, `api`.

```text
stories/
├─ apps/web/                        # the web app (React 19 + Vite + TypeScript), npm workspace
│  └─ src/
│     ├─ main.tsx  routes.tsx  paths.ts  styles.css
│     ├─ auth/                      # Firebase Auth context, claims, repository
│     ├─ config/                    # environment and Firebase bootstrap
│     ├─ data/                      # Firestore reads and server calls, one file per domain
│     │    api.ts (command/call/warm)  files.ts (PDFs and uploads)  services.ts  common.ts (vocabularies, query helpers)
│     │    catalogue.ts  inventory.ts  members.ts  billing.ts  circulation.ts  org.ts  hr.ts  me.ts
│     ├─ shared/                    # UI used by both apps: ui.tsx, format.ts, dates.ts (IST), useAsync, useDebounced,
│     │                             # appearance, BookCover, QrCode, IdCard
│     ├─ strings/                   # user-facing text: index.ts (t), library.ts (lt), hr.ts (ht)
│     ├─ public/                    # SignIn, Setup
│     ├─ member/                    # member app: MemberShell, memberData, one file per page, common.tsx
│     ├─ admin/                     # staff console (lazy-loaded chunk; each page its own chunk)
│     │  ├─ AdminApp.tsx AdminShell.tsx Workspace.tsx nav.ts guards.tsx grants.ts
│     │  ├─ components/             # Dialog, kit, ActionMenu (More and Bulk actions), CameraScanner, scan.ts, barcode (+ worker)
│     │  ├─ dashboard/  catalogue/  inventory/  circulation/  members/  organization/  people/  feedback/  reviews/  records/  enquiries/  cash/  expenses/  purchasing/  invoices/
│     ├─ generated/rbac.ts          # generated from permissions.json (never edit)
│     ├─ generated/errors.ts        # the server's error reasons, from functions/src/core/errors.ts (npm run gen:errors)
│     ├─ help/                      # the Help guides as data (guides/<guide>.ts), their slide decks, the help index (docs/HELP.md)
│     ├─ generated/help.ts          # the help index, from help/guides (npm run gen:help)
│     └─ test/
├─ functions/                       # Cloud Functions v2, TypeScript, Node 22
│  ├─ src/
│  │  ├─ index.ts                   # deployed functions only (api, webhooks, scheduled jobs); loads no domain
│  │  ├─ routes.ts                  # which domain holds each action prefix, loaded on first use (and the older routers, kept one release)
│  │  ├─ core/                      # callable pipeline, router, RBAC actor, audit, errors (the closed list of reasons) and input issues, numbering, counters, state machines
│  │  ├─ machines/                  # every declared status machine (docs/STATE_MACHINES.md is generated from them)
│  │  ├─ platform/                  # user profiles, Super Admin bootstrap, browser error reports (/api/client-error)
│  │  ├─ organization/              # orgs, branches, numbering, departments, staff
│  │  ├─ catalogue/                 # books, covers, ISBN lookup, search tokens
│  │  ├─ inventory/                 # copies, copy statuses and conditions, locations
│  │  ├─ members/                   # members, member self-service (me-*)
│  │  ├─ billing/                   # plans, subscriptions, payments, Razorpay, deposits, expiry sweep
│  │  ├─ circulation/               # issue/return/exchange, reservations, transfers
│  │  ├─ hr/                        # employees, lifecycle, HR settings
│  │  ├─ generated/rbac.ts
│  │  ├─ feedback/                  # feedback forms, answers (member area, the website's /api/feedback), results (docs/FEEDBACK.md)
│  │  ├─ reviews/                   # weekly branch reviews and their action points (docs/REVIEWS.md)
│  │  ├─ enquiries/                 # enquiries, follow-ups, making members, refer-a-friend (/api/refer), lead ads (docs/ENQUIRIES.md)
│  │  ├─ cashbook/                  # Cash at branch: cash payments entered, petty cash, handovers, closes, reports, limits (docs/CASHBOOK.md)
│  │  ├─ staffcash/                 # staff petty cash held by a person: given, confirmed, spent with bills, given back (docs/STAFF_CASH.md)
│  │  ├─ tds/                       # TDS: sections, deductions, challans, returns, the workbook and the deposit reminder (docs/TDS.md)
│  │  ├─ expenses/                  # bills and expenses: approval by amount, paying, bills due, reports, settings (docs/EXPENSES.md)
│  │  ├─ purchasing/                # vendors, purchase orders by amount, the PDF and sending it, deliveries, vendor bills, reports (docs/PURCHASING.md)
│  │  ├─ upkeep/                    # problems reported at a branch, given to staff or a handyman, done with a photo, signed off (docs/BRANCH_OPS.md §1)
│  │  ├─ checklists/                # checklist templates, branch schedules, a day's run filled in on duty, missed ones (docs/BRANCH_OPS.md §2)
│  │  ├─ circulars/                 # policy circulars by audience and version, acknowledgements, reminders, report (docs/BRANCH_OPS.md §3)
│  │  ├─ assets/                    # the asset register: tags, hand-outs, moves, repairs, disposal, documents, report (docs/BRANCH_OPS.md §4)
│  │  ├─ invoices/                  # GST settings, tax invoices and credit notes issued with payments and refunds, their PDF, the monthly summary (docs/INVOICES.md)
│  │  ├─ partners/                  # partner tie-ups, members linked by code, renewals and lapses (docs/PARTNERS.md)
│  │  ├─ memberLetters/             # member letter templates, issuing, the PDF, the website's /api/verify (docs/MEMBER_LETTERS.md)
│  │  ├─ albums/                    # event photo albums, photos and tags, members' answers about photos, passes to the photos, archiving (docs/ALBUMS.md)
│  │  ├─ stock/                     # stock items, each branch's ledger of moves, transfers, counts, low stock (docs/STOCK.md)
│  │  ├─ shop/                      # the members' shop: orders, paying online, counter sales, ready, delivery, handover, cancelling (docs/SHOP.md)
│  │  ├─ incidents/                 # the incident register: recording, handling, follow-up actions, files, closing, reports (docs/INCIDENTS.md)
│  │  ├─ vault/                     # Passwords: entries and PINs sealed at rest, who may open each, opening with an emailed code, who opened what (docs/VAULT.md)
│  │  ├─ printkit/                  # the print & brand kit: head office's and own items, uploads, previews, downloads, filled PDFs (docs/PRINT_KIT.md)
│  │  ├─ training/                  # Training hub progress (training-mine, -seen, -team; docs/HELP.md)
│  │  ├─ records/                   # birthdays and records missing details across members and staff, birthday wishes (docs/LIBRARY.md §Members)
│  │  └─ tools/                     # seed.ts (emulator demo data), stateMachineDocs.ts, errorReasons.ts, helpIndex.ts, one-off migrations
│  └─ test/  unit/  emulator/
├─ firebase/                        # rules (generated from rules-src), indexes, storage rules, rules tests
├─ tools/rbac/generate.mjs          # permissions.json → rules, functions and web RBAC
└─ docs/
```

**Conventions**

- A new action goes in its domain's `index.ts` (`'<prefix>-<verb>': handler`); `api` then serves it. Two domains
  may not define the same action: `functions/test/unit/routers.test.ts` fails, and were one deployed, `api` would
  refuse that action (`routes.ts` `lookupIn`, INTERNAL, logged) and the maintenance job, which loads every domain,
  would fail on every run.
  A new prefix also goes in `PREFIXES` in `routes.ts` (the same test fails until it does).
  While the seven older routers are kept (one release, see docs/API.md), a new prefix also goes in the web `ROUTERS`
  table (`apps/web/src/data/api.ts`), which the same test checks against them.
- The deployed function names (`api`, `razorpayWebhook`, `scheduled-*`, …) do not change; moving code between
  folders does not change them. The older router names (`admin`, `catalogue`, `inventory`, `members`, `billing`,
  `circulation`, `hr`) go away in a later release.
- Cross-domain calls go through exported functions (for example, member self-service calls the billing and
  circulation cores with an ownership check); a domain never writes another domain's collections except inside
  those shared cores.
- **One menu (as in LITMUS):** the staff console has a single sidebar, the same for everyone, showing only what
  each person's roles allow (no view switcher), in LITMUS's groups and order adapted to a library (D93,
  `admin/nav.ts`): **Dashboard**; **Members & enquiries** (enquiries, website, members, letters, shop, feedback);
  **Staff** (employees, documents and letters, attendance, leave, payroll, hiring, circulars, training);
  **Circulation** (the desk, reservations, transfers, deliveries); **Collection** (catalogue, inventory, shelving);
  **Operations** (incidents, facility tasks, passwords, print & brand kit, assets, stock, albums, partners);
  **Finance** (membership payments, purchases & payments — purchase orders, bills, payments, vendors and their
  settings on one page, D111 —, cash at branch, staff petty cash, TDS, tax invoices, member discounts);
  **Analytics** (imports, branch reviews, reports and overviews); **Organisation** (branches, users,
  roles, devices — kiosks, scanner phones and USB scanners, D140, D141 —, audit log, organisations; D96); **Settings** (Master Control: every setting on one page, D95; Master
  data: the lists other pages choose from; Platform for Super Admins); **My
  employment** for every staff member (my profile, attendance, leave, payslips, deliveries, completing the
  profile); and **Help**. A group lists one entry per module; the module's views are tabs inside its page
  (`admin/components/ModulePage.tsx`), each tab a link to its own address, and a tab the person may not open is left
  out. A page that keeps its own tabs (Purchases & payments, Staff petty cash, TDS, Devices) is one tab or entry. Only one group is open at a time: the current page's, until another is opened by hand. docs/UI.md says how
  the menu and a module's page look. Members (no staff role) never see the console: they are sent to the member
  area on the website. Staff who are also members open it from the account menu.

  **Module switches** (docs/MODULE_SWITCHES.md): a page whose module is Off at the branch the person works at (the
  Website: head office's switch) is left out of the menu, Quick find, the Dashboard and the counts, which wait for the
  switches before reading; one Coming soon shows greyed out with a badge. The router refuses calls to such a module
  (`MODULE_OFF`) whatever the console shows.

  **Landing:** after sign-in, people whose roles go beyond their own job land on the Dashboard (`/admin`); everyone
  else on My profile (`/me`) (`staffHome` in `auth/claims.ts`).

  **What waits for you** (as in LITMUS): beside each menu page, a count of what waits there for the person (books to
  inspect or shelve, incoming transfers, deliveries, deposit approvals, renewals due, documents to verify,
  attendance corrections and the month to finalize, leave and payroll to approve, website changes to publish, posts
  to review, new enquiries, the person's own missing profile items); a closed group shows its total, and the browser
  tab the overall total ("(5) Dashboard · StoryMaze"). The same checks as the Dashboard's list (`admin/attention.ts`).
  - **When they are read:** once the organization's branches are known (one run at the start), then on moving
    between pages (at most every 30 seconds), every 2 minutes while the tab is in view, every 10 minutes while it
    is not (the total is in the tab's title), and straight away when the tab comes back into view. Each count shows
    as soon as its own read answers; a run under way is never dropped because the person moved to another page,
    only replaced by a newer run or a new organization or branch.
  - **Only what the menu shows is asked for:** three branch counts, one renewals count, two delivery counts
    (`deliveries-counts`), two document counts. The Website counts come from the shared 30-second read of the
    overview (`siteOverview(uid)`, docs/WEBSITE_ADMIN.md) and are asked only for people who manage the website or
    a branch's pages in some organization (`countsWebsite`); they are read again, alone, when something in the
    Website section is saved or published. The person's own missing profile items come from the shell's one
    shared read (`OnboardingProvider`, docs/HRMS.md §14), not from a read of the menu's own.
  - **Shared with the Dashboard:** what both read goes through `waiting` in `admin/attention.ts`
    (`sharedLoad` in `data/shared.ts`: one read for askers at the same moment, its answer kept 5 seconds, a
    failure never kept, the person's uid in every key), so opening the console asks once, not once each.
  - **Master Control counts** show only where something there is missing or broken and needs the person to act:
    Shifts & holidays (no holiday entered for this year in India; from December also next year), Leave types (none
    active), Letter templates (drafts never published), Payroll settings (never saved although a salary exists),
    WhatsApp at the chosen branch (notifications Meta rejected, paused or disabled, plus, while WhatsApp is switched
    on there, ones switched on but never sent to Meta), Delivery at the chosen branch (a courier app still on its
    test account while home delivery is on) and Connections (nobody on the enquiry alerts list). Roles, Library
    rules, Job titles & checklists and Document types have none. Each is asked only of people who see its menu
    item, and one that cannot be read shows no count. They have their own slow cycle: a new organization or branch,
    leaving a Master Control page (so a fix shows at once), and otherwise at most every 10 minutes. The reads are
    one row or one count each (`data/setupCounts.ts`); WhatsApp is one `whatsapp-overview` call, made only when the
    branch is connected; Delivery is read from the branch document the workspace already holds. The Dashboard
    lists the same items from the same answer (`useWaiting`). The rules are small pure functions in
    `admin/attention.ts`, covered by `test/attention.test.ts`.

  The menu only arranges screens; the rules and functions still check every read and write.

- **Menus and page access:** the menu is defined once in `apps/web/src/admin/nav.ts` (`MENU`): pages and groups of
  pages, at most one level deep, with icon, who sees each item and who may open the page. Routes in `AdminApp.tsx`
  take their guard from it.
  - **Groups** open and close. The group holding the current page opens on arrival, and open groups are
    remembered on the device.
  - **Emptied groups:** a group with nothing visible to you is removed.
  - **Account menu:** personal actions (my profile, appearance, member view, sign out).
  - **Small screens:** under 900px the menu, switcher included, is a drawer behind a Menu button.
- **Accessibility:** every page has one `<h1>` (a page that is only an empty state uses `EmptyState page`, whose
  title becomes the heading); `shared/useRouteFocus.ts` names the browser tab after it and moves focus to it after
  navigation. Both shells have a "Skip to content" link. Dialogs keep focus inside and return
  it on close. Every interactive element shows a focus outline, and text meets WCAG AA contrast (checked with axe).
  - **Pages that open ready to scan or type** mark that one field with `data-autofocus` (`ScanInput autoFocus`
    does it): focus then goes to the field instead of the heading, on the first load too, and the tab is still
    named after the heading. A dialog starts on its marked field the same way, otherwise on its first control. A
    plain `autoFocus` is not enough on a page: the heading takes focus after it.
  - **Scan fields** (`ScanInput` in `admin/components/kit.tsx`) hold one lookup at a time. Screens where a stack is
    scanned use `queue` (later scans wait their turn under a "Looking up N scans" line; failures are listed as
    "CODE: message"), `focusSignal` to take focus back after a save, and `onEmptyEnter` to confirm with Enter. A
    scanner's own Enter never confirms. A page that confirms what was scanned listens to `onPendingChange` and
    holds its confirm button, and keeps the field on screen, until the count is back to 0: codes still waiting
    when the field goes away are dropped. The field never takes focus from a dialog that has opened over it.
  - **Remembered choices** (last shelf, last rider) go through `shared/remember.ts`: kept in the browser per
    organization and branch, checked against what is still on offer when read, never anything personal.
  - **Find box** (`admin/QuickFind.tsx`, in the console header): a button, Ctrl+K / ⌘K, or `/` outside any field
    and dialog opens a dialog with one field; Enter looks up a copy, a member or a title with the pages' own
    reads and goes there (order and rules in [LIBRARY.md](LIBRARY.md), Search). It offers only what the person's
    menu has, never opens or takes focus by itself, and closes in the same step as it navigates so the arriving
    page takes focus as usual.
  - **Search words** (`shared/searchWords.ts`, no database code; re-exported by `data/common.ts`): how typed text
    becomes the words matched against `searchTokens` (`queryWords`), which one the database is asked for
    (`primaryWord`) and how the others narrow (`matchesAll`). Title search and the pickers use it.
- Web pages live with their feature; anything used by two features moves to `shared/` (UI), `admin/components/`
  (console-only UI) or `data/` (reads and calls).
- **Shared helpers:** server calls go through `command` (replay-safe writes) or `call` (reads and jobs) in
  `data/api.ts`, which turn failures into user-facing `ApiError`s. Files from the server are read with `fetchFile`
  (`data/files.ts`) and saved with `downloadFile`; `openFile` shows one in the console's **file viewer**.
  - **File viewer** (`shared/FileViewer.tsx`, opened through `shared/fileView.ts` so data code needs no React):
    mounted once by the staff shell (another page closes it; with none mounted a file opens in a new tab). Pictures
    zoom and turn; PDFs show in the browser's own viewer in an iframe on a blob address (no PDF library); other
    files, and SVG or HTML (which would run as the console from a blob address), get Download only. Opened on a list
    (`viewFiles`), Previous and Next or the arrow keys step through it; each file is fetched once, and only after it
    has stayed on screen 300 ms, because a fetch can be an audited opening (payslips, employee documents). Download
    and Open in new tab stay on PDFs and pictures; blob addresses are freed a minute after it closes.
  - **Exports** (`shared/xlsx.ts`, `admin/components/ExportMenu.tsx`, `admin/exports.ts`): a small dependency-free
    XLSX writer (stored zip, inline strings, bold heading and frozen first row) and CSV with a BOM, where a cell
    starting with `=`, `+`, `-` or `@` is kept as text. _Export_ is shown only where the page already shows the
    rows; paged lists are read again by `collectPages` (500 a time, up to 5,000, saying when rows were left out),
    and files are named by what, the branch and the India date (`exportName`). Business dates in India come from `shared/dates.ts` (`todayIST`,
    `monthIST`, `addDays`, `daysUntil`). Money: `money` (paise) and `rupees` (whole rupees, payroll) in
    `shared/format.ts`. On the server, `core/time.ts` has the dates and `core/pdfText.ts` makes text safe for the
    standard PDF fonts.
- **Phone numbers** show with `PhoneLink` (`shared/PhoneLink.tsx`): the number calls it (`tel:`, in international
  form, India when no country is typed) and a WhatsApp button beside a mobile opens a chat (`wa.me`), with a
  message typed in where one fits. A number typed with a leading 0 is taken for a landline: call only.
- **Questions** ("Delete this?") are asked with `confirmAsk` (`shared/Ask.tsx`) in the app's own dialog, never the
  browser's `confirm`, `alert` or `prompt` (a test fails if one appears). Each shell mounts one `AskHost`; a risky
  question starts on Cancel. With dialogs on top of one another, Escape and Tab belong to the newest.
- **A page that crashes** (`shared/PageErrorBoundary.tsx`, around the page in each shell) shows a short message
  with Try again and Reload in its place and is reported; the menu and the top bar stay, and it clears on moving to
  another page or on Refresh. A page's code from before a deploy reloads once for the new version. The root
  route's `RouteError` still catches the shell itself failing.
- **Loading:** every page is loaded on first visit (`lazyPage` in `AdminApp.tsx`, `lazy` in `routes.tsx`); the
  shells show a skeleton meanwhile. Firebase and React are built into their own files (`vite.config.ts`) so they
  stay cached across deploys. The barcode decoder (ZXing) loads only inside its Web Worker.
  - **Top loading bar** (`shared/TopLoader.tsx`, `shared/loadingBar.ts`): a thin bar across the console while a
    command, a page's code, or a read takes longer than 150 ms. A read counts when it starts within a second of a
    click, key or page change, or while a command, page or counted read is still running or within a second of its
    end (the list read again after a save, a page's reads after its slow code). Background refreshes, on their own
    clock, don't move it. Hidden from screen readers; it doesn't slide with reduced motion.
  - **First screen:** the console's code (`AdminApp`) starts downloading when `routes.tsx` loads, while sign-in is
    still being checked; `index.html` opens the connections to sign-in and the database early (`preconnect`).
    Later pages are not fetched ahead: a speculative fetch that fails in a tab from before a deploy would reload
    the page.
  - **Organization and branches** are read side by side (`admin/Workspace.tsx`): the branches of the remembered
    organization, or the first by id in the person's claims, are asked for while the organizations load (a Super
    Admin's list is not in the claims, so only a remembered one is). The rows carry their organization and are
    used only once that organization is the one resolved; `branchesLoading` stays true from the moment the
    organization is known until its own branches are in, so nothing runs once without the branch and again with it.
  - **Coming back to a page** (`useAsync`'s `cache` option, `shared/asyncCache.ts`): a read that opts in paints
    what it showed last time with the same inputs, marked `cached`, while it reads again; if that read fails the
    old data goes and the error shows. Memory only (never the disk), at most 5 minutes old and 100 answers, and
    emptied when another person signs in, permissions change or the console is left. Always read again, and never
    used for forms, availability, limits or money; one-click actions stay disabled while `cached` is true. The
    Dashboard uses it today.
- **Dashboards** never say "all clear" while loading, and say so when part of them could not be loaded (with a
  retry) instead of hiding the items that failed.
- **Staff sessions** (`auth/session.ts`, the most in `SESSION_LIMITS`): "Keep me signed in" on the staff sign-in,
  ticked by default, keeps the sign-in on the device for up to 30 days; unticked (a shared counter computer) it
  ends with the browser and 12 hours after signing in at most. An organisation may set shorter limits in Master
  Control → Signing in (D95; 0 days: no session is kept), which the console follows once it has read them, never
  longer than the most. The console checks when it opens, on focus and every 5 minutes, signs out when the time is
  up, and the sign-in page says why, naming the limit that ended the session (noted with it in this tab). A kept sign-in stays where Firebase
  starts every tab (IndexedDB), so tabs share it and a sign-out reaches them all; the choice is tied to the sign-in
  it was made for (who and when), so one left behind by an earlier sign-in never applies to a later one.

---

## 4. Flutter architecture

- **Feature-first.** Each feature folder owns its providers, repositories, and widgets. `data/domain/presentation`
  split only for complex features (circulation, tasks, payroll); simple ones (e.g. holidays) stay flat.
- **Riverpod 2 with code generation** (`@riverpod`). Rules:
  - Repositories are providers; widgets never call Firebase SDKs directly.
  - Streams (`snapshots()`) only for genuinely live screens; everything else `get()` + pull-to-refresh.
    `autoDispose` by default so listeners detach with the screen.
  - Mutations are `AsyncNotifier` methods that call a `FunctionsGateway` and expose
    `idle → submitting → confirmed | failed`; there is no optimistic "success".
  - Session state: `authStateProvider` → `sessionProvider` (user + memberships + active org/branch)
    → `permissionsProvider` (resolved from the same matrix as the backend).
- **GoRouter** with `ShellRoute`s per persona (member bottom-nav, employee/librarian, delivery, staff console
  side-nav). A single redirect guard checks: signed in → profile complete → has permission for the route.
  Deep links: `/book/:bookId`, `/subscription/:planId`, `/orders/:orderId`, `/task/:taskId`
  (mobile scheme `stories://`).
- **Models:** Freezed + json_serializable. Firestore converters live in the repository layer; `Timestamp` ↔ `DateTime`
  (UTC) and money as `Money(minorUnits, currency)`.
- **Errors:** functions return typed error codes (`COPY_NOT_AVAILABLE`, `BORROW_LIMIT_REACHED`,
  `SUBSCRIPTION_NOT_ACTIVE`, …). The app maps codes → localized, actionable messages. Raw `FirebaseException`
  text is never shown; unknown errors go to Crashlytics (PII-scrubbed) and show a generic message.
- **Flavors:** `dev`, `staging`, `prod` via `--dart-define-from-file` + `flutterfire configure` per flavor.
  Dev builds connect to the emulators when `USE_EMULATORS=true`.
- **Scanning:** `mobile_scanner` for camera; hardware (HID/Bluetooth keyboard-wedge) scanners supported on web and
  Android via a focused scan-input widget — scanner-first librarian flows.
- **Localization:** `flutter_localizations` + ARB from day one; no literal user-facing strings in widgets.
- **Accessibility:** semantic labels, 48dp targets, text-scale-safe layouts, status badges carry icon + text (never
  color only).

---

## 5. Cloud Functions architecture

- **Runtime:** 2nd-gen functions, Node 22, TypeScript strict, region `asia-south1` (Mumbai), `maxInstances: 5`.
  Every action is served by one function, `api` (docs/API.md), so any call keeps the whole backend awake; the app
  also pings it when it opens, and browsers may cache its CORS preflight for 2 hours. With the seven older routers
  kept for one release there are 31 services in all, 24 once they are removed (docs/DEPLOYMENT.md).
- **Loading on first use:** `functions/src/index.ts` imports only `firebase-functions` and three small files of
  ours: `core/options.ts` (region, secrets, settings), `core/router.ts` (the callable wrapper) and `routes.ts`, which
  maps each action prefix (`books`, `hr`, `me`, …) to the domain `index.ts` files that may hold it and imports them
  with `import()` on the first call that needs them. Webhooks, the website's endpoints, triggers and scheduled jobs
  load their domain inside the function. (A Firestore trigger's event is read by `firebase-functions` before any of
  that, and it makes an app of its own when there is no default one yet, so `core/firebase.ts` makes the default app
  unless that one exists, whatever others do; `functions/test/unit/firebaseApp.test.ts`.) So the deploy's discovery
  step and a new instance's start read 760 files instead of 1,210 (about 0.6 s instead of 1.2 s on Linux). Most of
  those 760 are the Firestore SDK, which `firebase-functions/v2/firestore` loads for the Firestore triggers;
  `npm run publish:all` keeps the discovery limit at 60 seconds (docs/DEPLOYMENT.md). The two message channels (`messaging/whatsapp.ts`,
  `messaging/email.ts`) register themselves when loaded, so every lookup loads them first; `maintenance` loads every
  domain, since it finishes any command's steps after the commit. `functions/test/unit/routers.test.ts` checks that
  every action is found through its prefix, and `npm run functions:package` loads the entry as discovery does and
  checks that it reads no other file of ours and none of our own dependencies, and that the upload holds every file
  loaded this way.
- **Speed figures** (`core/perf.ts`; Settings → Platform → Speed for Super Admins; D35): every call through a deployed
  function (each action through `api` or an older router, `ping`, the webhooks, the website's endpoints, the two
  senders, each scheduled job) is timed and the Firestore documents it reads are counted, as Firestore bills them (a
  query's documents, one for an empty answer, one per document of a `getAll`, one per 1,000 counted). The count wraps
  the Admin SDK's read methods once and keeps each call's own tally in an `AsyncLocalStorage`, so calls served at
  the same time never mix. Each call writes one log line (`perf: true`, `call`, `ms`, `reads`, `outcome`: docs/API.md,
  Logs) and is added to its instance's tally per call name, written to `perfStats/{India date}` in a transaction, so
  instances add up: an instance's first call at once (many instances serve a call or a few and stop: webhooks,
  senders, the website's endpoints, `api` scaled out), then at most every 2 minutes, a job's at once. They are written
  while the call is still being served, since Cloud Run gives an instance next to no CPU once it has answered: a
  callable's or trigger's answer goes after, and an HTTP function (webhooks, the website's endpoints) holds its answer
  until they are written (`timedAnswer`). Writing them is measured too (`perf:flush`), so the time a call waits for it
  shows on the page. Numbers only, never who called or with what; kept 60 days (TTL); only on the live project (tests
  and the emulators count and log, and write nothing). An instance that stops loses at most the calls of its last 2
  minutes. The page shows the slowest calls and those that read the most,
  for today, 7 or 30 days (`platform-speed`).
- **Read cache** (`core/readCache.ts`): an instance remembers, for 5 seconds, an organization's or a branch's own
  document where it is only shown: the member area's overview, the desk's copy lookup (branch names on every scan),
  each email's look and signature, the website's live branch pages. Never for a decision (a permission, a rule, a
  status, a secret), never in a transaction, never on a settings page or a preview; a failed read is not kept; a
  command forgets its organization's copies on its instance once it commits, and other instances follow within the 5
  seconds. Off in tests and the emulators. The module switches (30 seconds) and the notification settings keep their
  own copies the same way; roles cost no read (they are compiled into the code and copied into each membership), and
  a caller's profile and membership are read afresh on every call.
- **Every command follows one pipeline** (`core/callable.ts`, details in docs/API.md):

```text
App Check (when enforced) → authenticated → zod-validate input (+ requestId)
→ load actor (profile; a disabled account is refused), in parallel with the transaction's first read below
→ prepare (optional: calls to other services, outside the transaction; skipped on a replay; must decide who asks)
→ db.runTransaction(idempotency lookup + the caller's membership of input.orgId, in one read
   → permission checks (from that read) → business rules → writes → audit
   → no permission or ownership decision made? refuse (NO_ACCESS_CHECK): nothing commits
   → idempotency record)
→ after (optional, idempotent: claims sync, notifications; retried with the same requestId until it succeeds)
→ result, plus one structured log line (fn, uid, orgId, requestId, phase, ms)
```

Queries run the same first steps (signed in, validated, the caller and their membership loaded together), then the
handler; an answer whose handler decided nothing about the caller is withheld. That check comes after the handler,
so it undoes nothing the handler already did (see Fail closed below).

- **Fail closed:** the caller's `Actor` (`core/rbac.ts`) records every check that tests a right (`can`, `require`,
  `canCatalog`, `requireMember`, `has` on the set `permissions` returns, the website's `isManager` / `canEditBranch` /
  …, whatever it answered) and every ownership decision (`recordDecision`: a member's own membership, an employee's
  own record). Loading rights (`membership`, `permissions`, the website's `rightsOf`) records nothing by itself, so a
  handler that loads them and forgets to test them is still caught. A command whose handler finished without a
  decision is refused with an error log naming the action, inside its transaction, so it writes nothing. A query
  without one only has its answer withheld: whatever it wrote or asked another service to do before returning stays
  done. Queries that write or change something elsewhere (refunds, payment requests, payroll and attendance runs,
  uploads, audited reveals; listed in docs/API.md) therefore call `actor.assertDecided()` after their check and
  before the first such step, which refuses the same way before anything happens. The few actions meant for anyone
  signed in declare it with the reason (`{ open: '…' }`; listed in docs/API.md). An emulator test calls every other
  action as a signed-in person with no role and no membership and fails if any answers or if any document or stored
  file changes while it tries, other than the count of their own tries at actions with an hourly limit
  (`functions/test/emulator/routesClosed.test.ts`); it cannot see calls to other services.
- **Hourly limits:** an action may declare how often one caller (and, optionally, everyone within one organization)
  may call it per clock hour (`limit` on `command` / `query`; `core/limits.ts`). Every try counts, refused ones too,
  in a transaction of its own before the handler (a cap the organization shares counts only active callers the action
  names, so throwaway accounts can't fill it); once a limit is used up the call is refused with
  `resource-exhausted`/`RATE_LIMITED` and nothing is written. The member self-service actions have them, as do the
  website's public forms and taps (docs/API.md, Limits; docs/SITE.md).
- **Declared statuses:** the records with a lifecycle (copies, loans, reservations, transfers, members,
  subscriptions, payment requests, refunds, deposit adjustments and accounts, deliveries and their courier orders,
  WhatsApp messages, leave requests, attendance corrections and months, payroll runs, employees, their documents and
  letters) each have a machine in `functions/src/machines`, built with `core/stateMachine.ts`. A new record starts
  through its `start`; every later status write goes through its `assert`, checked against the status stored at that
  moment (in the same transaction), which refuses an undeclared move, or a missing or unknown status, with
  `failed-precondition` / `INVALID_TRANSITION` before anything is written. Reports from outside that may arrive late,
  twice or at once (courier tracking, Meta's delivery reports) make only the moves declared for them (`canMoveBy`,
  mover `report`) and skip any other. The statuses that have no machine yet (on/off switches, payments, the delivery
  fee, WhatsApp templates, attendance days) are listed in `UNDECLARED` and at the end of docs/STATE_MACHINES.md, which
  is generated from the machines (`npm run docs:generate`); CI fails when it is stale (`npm run docs:check`).
- **Idempotency:** each command takes a client-generated `requestId`; the transaction creates
  `idempotency/{fn}:{uid}:{requestId}` with the result (TTL 30 days); a retry returns it. The web retries transient
  failures with the same id. Webhooks dedupe on the gateway's own ids; scheduled jobs use deterministic ids (e.g.
  one renewal reminder per plan and threshold).
- **Audit:** `recordAudit(tx, …)` is called _inside_ the same transaction as the change, so an audited change can
  never commit without its audit entry. In an organization an entry is two documents: the line
  (`orgs/{o}/auditLogs/{id}`: who, what, which record, when, where, why), read by every `audit.view` holder at the
  branch, and its details (`orgs/{o}/auditDetails/{same id}`: before and after), read only by those who also hold the
  permission that opens that kind of record there (`need`, decided centrally from the action in `core/audit.ts`;
  docs/RBAC.md §5.1). Rules can't hide fields, hence two documents. The console reads the details only when an
  entry's Details are opened. The platform log (`platformAuditLogs`, read by nobody through the rules) keeps both on
  one document.
- **Callable vs HTTPS:** callables for app operations; HTTPS only for the Razorpay, WhatsApp (Meta) and courier
  webhooks, each verified (HMAC signature or per-branch token, compared in constant time via `core/crypto.ts`).
- **Scheduled jobs** (`core/sweep.ts`: paged, one failing document never blocks the rest, 540 s timeout, one summary
  log line): subscription expiry and renewal reminders (hourly), reservation holds (15 min), maintenance (15 min:
  stale claims, commands' steps after the commit that failed, imports whose job stopped half way, stuck WhatsApp messages and emails and their retries, the
  website's shelves, the sealing check value), document expiry, leave accrual and the nightly payment check against
  Razorpay (daily). All idempotent.
- **Triggers:** Firestore triggers: `whatsapp-send` (each queued WhatsApp message), `email-send` (each queued
  email, docs/EMAIL.md), `enquiries-fromWebsite` (docs/ENQUIRIES.md) and `imports-work` (each slice of an import's
  check, import or rollback, docs/IMPORT.md §6). Custom claims are synced by the
  role-changing commands after commit; users stay `claimsStale` until the token is updated, and the maintenance job
  finishes any sync that failed.
- **Secrets:** per-branch payment, WhatsApp and courier keys live in `branches/{b}/private/*` documents (the email
  key in `platform/email`) that Security
  Rules deny to every client, sealed (AES-256-GCM, `functions/src/core/secrets.ts`) with a key held in Secret Manager
  (`STORIES_SEALING_KEY`, docs/DEPLOYMENT.md §0), each bound to its document and field, so the database console, an
  export or a backup shows none of them. Screens learn only that a key or secret is set (or that a saved one can no
  longer be read and has to be entered again), except two values shown to those who configure them, to paste into
  another service: the WhatsApp verify token (it grants nothing) and the delivery webhook URL with its token (it lets
  a courier post status updates). Values saved before sealing stay plaintext until their settings page is next saved
  or the one-off migration runs (docs/DEPLOYMENT.md). The same key, through a separate subkey, makes the keyed
  digests (HMAC-SHA-256) of values that are compared but never read back: the Aadhaar duplicate index and the
  commands' idempotency records. Function settings: non-secret ones (`BOOTSTRAP_SUPER_ADMIN_EMAIL`) in the committed `functions/.env`
  (`functions/.env.local` for the emulator); private ones (`GOOGLE_BOOKS_API_KEY`, `ENFORCE_APP_CHECK`) in the
  git-ignored `functions/.env.storymaze` (the optional `FUNCTIONS_ENV` secret for CI deploys).
- **Stored files** (`core/files.ts`, the file register): every place in Cloud Storage the app writes a file is
  listed with the record that owns each file there. Covers are under `covers/{bookId}/` and owned by the book's
  `coverPath`. Website pictures are under `site/{month}/` and owned by any website item that shows them. CVs are under
  `submissions/{id}/` and owned by the enquiry's `resume.path`. Employees' documents and letters are under
  `hr/{orgId}/{employeeId}/` and owned by the document's `storagePath`. Staff photos are under
  `employee-photos/{orgId}/{employeeId}/` and owned by the employee's `photoPath`. Receipts of petty cash spends are
  under `cash/{orgId}/{entryId}/` and owned by the cash entry's `receipt.path`, the other files of a spend under
  `cash-files/{orgId}/{entryId}/` by its `files` records (docs/CASHBOOK.md), and the bills of staff petty cash spends
  under `staff-cash/{orgId}/{entryId}/` by theirs (docs/STAFF_CASH.md); the bills of
  expenses are under `expenses/{orgId}/{expenseId}/` and owned by the expense's `attachment.path` (docs/EXPENSES.md);
  a purchase order's PDF, as last emailed to its vendor, is under `purchasing/{orgId}/{orderId}/` and owned by the
  order's `pdf.path` (docs/PURCHASING.md); a payment's receipt, as emailed to the member, is under
  `receipts/{orgId}/{paymentId}/` and owned by the payment's `receiptPdfPath` (docs/INVOICES.md); a member letter's PDF, as
  emailed to the member, is under `member-letters/{orgId}/{letterId}/` and owned by the letter's `pdfPath`
  (docs/MEMBER_LETTERS.md). Logos are under `branding/{orgId}/`
  and owned by the organization's `branding.logoPath`. Paths are made with `filePath(area, parts)`, which refuses a
  part that could leave its folder, and saved with `saveFile` (`core/storage.ts`), which refuses a path the register
  doesn't know. `functions/test/unit/files.test.ts` fails in three cases: `storage.rules` names a folder the register
  doesn't (or opens one to the public that isn't), a file is saved anywhere but through `saveFile` with a
  `filePath(…)`, or an area is never written. **Leftover files** are files in those places that no record owns any
  more. Their record was deleted, the file was replaced, or an upload's change never committed. Master Control →
  Leftover files (Super Admins; `platform-leftoverFiles`, `platform-deleteLeftoverFiles`) and the script
  `npm --prefix functions run files:leftovers -- --project <id> [--delete [--by <email>]]` list them first, which changes nothing,
  and offer the list as a CSV. They delete only once the person confirms. The delete looks at each file again in its
  transaction and deletes only those still owned by nothing, after the commit (D24), with one entry in the
  platform's audit log (`files.leftovers.delete`). The script, which has no transaction, writes that entry before it
  deletes anything, naming who ran it (the Google account of their sign-in, asked of Google, or the email given with
  `--by`; with neither it refuses), and a second entry (`files.leftovers.deleteFailed`) for files it could not
  delete. Files less than two days old are left alone (an upload may still
  be on its way), and nothing outside the register's folders is ever looked at.
- **Deleting a record added by mistake** (`core/recordDelete.ts`; Super Admins, permission `records.delete`; D36): a
  member, an employee or a copy that should never have been made (a duplicate, a typo in the wrong branch). The
  module that owns each kind lists what goes with it (`members/delete.ts`, `hr/delete.ts`, `inventory/delete.ts`).
  The plan (`*-deletePlan`, a read-only transaction that changes nothing) lists the documents, files and index
  entries that would go, and whether the number would be given back. The delete reads it all again in its own
  transaction. It is refused with `MONEY_MOVED` when money moved (payments received, a deposit taken, pay published, staff petty cash given)
  and with `RECORD_IN_USE` when other records refer to it (plans, loans, reservations, deliveries, exchanges,
  transfers, payslips, reports, a sign-in with roles) or work that reads it outside a transaction is under way and
  would write about it again (a payment link being made for the member; the employee's branch attendance being
  finalized or a payroll run being prepared from it). `TOO_MANY_LINKED` means there is more linked data than one
  transaction may remove. Those records are closed, offboarded or written off instead, as before. The delete asks for
  the record's number typed out (spaces and letter case aside) and a reason, and removes everything in
  one transaction with its audit entry. The number counter goes back by one only when the number was the last one
  issued (`planCounterRollback` in `core/numbering.ts`), so no number is ever issued twice for records that still
  exist. Stored files (an employee's photo, documents and letters) are deleted after the commit (`removeRecordFiles`,
  retried by the maintenance job).
- **Testing:** unit tests on pure domain functions (state machines, payroll math, recurrence) with Vitest;
  integration tests against the emulators (including concurrency tests that fire parallel callables).

---

## 6. Module dependency map

```text
                     ┌──────────────────────── Platform core ────────────────────────┐
                     │ Auth · Organizations · Branches · RBAC · Config · Audit ·     │
                     │ Notifications · Files                                         │
                     └───────────────────────────────┬───────────────────────────────┘
                                                     │ (every module depends on core)
      ┌──────────────────────────────┬───────────────┴────────────┬──────────────────────────┐
      ▼                              ▼                            ▼                          ▼
   Catalogue (Books) ──► Inventory (Copies, Locations, Transfers)          HRMS (Employees, Assignments, Docs)
      │                              │                                        │
      │        Members ──► Subscriptions ──► Deposits                         ├──► Shifts ──► Attendance ──┐
      │           │             │  ▲            ▲                             │                            │
      │           │             │  └─ Payments ─┘ (subscription, deposit,     ├──► Leave ──────────────────┤
      │           │             │                 delivery, refunds)          │                            ▼
      ▼           ▼             ▼                    ▲                        │                        Payroll
   Reservations ──► Circulation (Loans, Returns, Exchanges)                   │
                         │                           │                        └──► Tasks ◄── SOPs
                         ▼                           │                              ▲ (uses Shifts, Leave,
                     Delivery (Orders, Items, Zones)─┘                              │  Holidays, Attendance)
                                                                                    │
   Franchise (royalty, settlements, revenue attribution) ◄── Payments, Inventory, Circulation
   Reports / Analytics ◄── summary documents produced by every module
```

Rules of the map: dependencies point one way; circulation never calls HRMS; tasks read HRMS but HRMS doesn't know
about tasks; reports only consume summary docs.

**As built (2026-12-18):** the map above is the intent. The code's own map is generated from its imports into
[MODULES_MAP.md](MODULES_MAP.md); today eight modules still depend on each other in one loop and the core imports
`messaging` once. `npm run modules:check` (CI) refuses any new loop edge or core import and lets the frozen list of
today's only shrink ([MODULES.md](MODULES.md)).

---

## 7. Deployment architecture

```text
feature/* ─PR─► develop ──auto──► stories-dev      (functions, rules, indexes, hosting preview channels)
                   │
               release/* ──auto──► stories-staging (+ Play internal track, TestFlight)
                   │
                 main (tag vX.Y.Z, manual approval via GitHub Environment) ──► stories-prod
hotfix/* ─► main + back-merge to develop
```

**CI (every PR):** `dart format --set-exit-if-changed` → `flutter analyze` → unit & widget tests → functions lint +
typecheck + unit tests → emulator suite: rules tests + functions integration tests → `flutter build web` (both
entrypoints) + `flutter build apk --debug` as build validation. PR preview channel on Firebase Hosting (dev project).

**CD:** Workload Identity Federation from GitHub Actions to each GCP project (no long-lived JSON keys); per-environment
GitHub Environments with required reviewers on `prod`.

| Environment | Firebase project  | Deploy from                    | Data            |
| ----------- | ----------------- | ------------------------------ | --------------- |
| Development | `stories-dev`     | `develop`                      | seed/demo only  |
| Staging     | `stories-staging` | `release/*`                    | anonymized/seed |
| Production  | `stories-prod`    | tagged `main`, manual approval | real            |

Backups: Firestore **PITR** (7-day) + scheduled daily managed exports to a separate GCS bucket with retention lock;
quarterly restore drill into staging. Documented in DEPLOYMENT.md at M0.
