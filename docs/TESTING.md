# Stories — Testing

| Suite | Command | What it covers |
|---|---|---|
| Web unit/component | `npm run test:web` | sign-in flow, route guards (members kept out of the console), permission-filtered navigation, grant rules mirror, error mapping, numbering preview, audit trail wording, audit details read only when opened (and "hidden" when refused) |
| Functions unit | `npm --prefix functions run test:unit` | claims, permissions, grants; ISBN, search tokens, **every declared state machine** (`stateMachines.test.ts`: for each of the 20, every from × to pair allowed or refused with `INVALID_TRANSITION` against a list written out in the test, new records only in initial statuses and a missing or unknown stored status refused, every status reachable, audit actions the code records and classifies, employee steps exactly as before, courier and WhatsApp reports make only their own moves (a courier report never leaves CANCELLED, and only a reopen takes an assigned order back to booked), docs/STATE_MACHINES.md up to date and listing the statuses without a machine), ages/phones, month arithmetic, promo pricing, numbering patterns, book-lookup parsing (26 tests) |
| Functions integration | `npm run test:functions` (runs unit + emulator suites) | every Phase 0 callable against the Firestore + Auth emulators: auth required, validation, idempotent retry, audit entry per change, **concurrent duplicate branch code → exactly one succeeds**, org isolation (franchise owner ↛ corporate), self-escalation blocked, branch-scoped grants, claims sync + revocation. **Phase 1 (18):** codes and duplicate ISBNs, head-office-only catalogue, author rename fan-out, barcodes and availability, retire keeps history, guardian and phone rules, payment idempotency, plan versions don't change sold terms, ledger = balance with maker-checker, settlement blocked with a book out, idempotent expiry sweep and returns after expiry, **two librarians issuing one copy → one wins**, limit and one-slot return, **100 exchanges never blocked and no due date**, lost → proposed deduction, **reservation race**, hold expiry passes to next, transfers keep ownership, return by copy code. **Member audit trail (1):** every member action tagged, one return entry per member, what was borrowed and paid kept in the entries' details. **Audit details (`auditDetails.test.ts`, 4):** lines without what changed, details beside them with who may read them, the platform log kept whole; the one-off move of old entries (dry run, batches, run twice). Pay, bank, employee, member, payment and fee entries checked where those actions are tested. **Stored secrets (`sealing.test.ts`, 8; unit: `secrets.test.ts`):** secrets saved sealed (none readable in the database), ones saved before sealing still used by loaders and webhooks and sealed on the next save, a sealed value copied to another branch refused; values sealed with another key: the settings pages still open and flag them, saves ask for them again (or make a new token) and recover; Aadhaar duplicates found under the old and the keyed index id, only keyed ids written; the one-off migration (dry run, refused with another key, refused to write with nothing to check its key against until the maintenance job seals its check value, run twice, conflicts left alone); old idempotency records replay (`core.test.ts`); seal/open refuses a changed value, another place or another key; every deployed function that needs the key is bound to it. Tests make a fresh sealing key each run (`functions/vitest.config.ts`). **Online payments (8, `payments.test.ts`):** secrets write-only, sealed, and never readable or audited, gateway required, link sent by SMS/email with Basic auth and reused, UPI QR with link fallback, webhook signature checked and payment applied exactly once (subscription, ledger, payment), mismatched amount flagged not applied, status check without webhook, cancel. **Book lookup (3):** merged sources, existing titles flagged, ISBN queries, editors only, unreachable sources, cover import from allowed hosts only. **Covers (2):** upload/replace/remove with old files deleted, editors only and images only. **Numbering (6):** branch patterns for copies/members/shelves, only managers change them, clashing patterns refused, employee IDs unique and kept, catalogue book pattern. **State machines:** a move the machine refuses writes nothing (a transfer receipt of a copy retired on the way: no copy, transfer, event or audit change; employee steps from a draft: no history or audit), a partial receipt leaves the transfer in transit, courier tracking skips late and repeated reports (a reopened order excepted; a plain 'open' or 'created' after a rider is assigned, or any report after a cancel, is skipped) and a drop stands against a late cancel, two booking tries at once end with one booking and never write a failure over it, Meta's reports never take a read message back (also when its read and delivered reports arrive together), a send try that finishes after the stuck-message sweep closed the message is refused and nothing is resent, a membership can't be set to the status it has, a document with a missing or unknown status is refused, and a removed letter document stays removed through a newer letter and a withdrawal |
| Security Rules | `npm run test:rules` | org/franchise/branch isolation, self-only profiles, staff directory and audit scoping, Phase 1 library scoping and not-found lookups, numbering settings, member trail and payments queries, audit details only with the record's permission (SLIB no pay, HR no members, FIN no employee contacts, owner of chosen branches no pay, no writes), gateway secrets unreadable, payment requests branch-scoped, default deny (26 tests) |
| Module switches | in the suites above | `functions/test/unit/modules.test.ts`: every action belongs to a module or core (pinned per prefix), the states combine (branch, organization, standard; new modules Off on the live project), the refusal messages, the web's copy up to date. `functions/test/emulator/modules.test.ts`: only a Super Admin sets them, audited, a branch override and clearing it, a replay, two Super Admins at once, the Website only on head office's list (copied to `config/modules`); the router refuses `MODULE_OFF` (also on an older router), Coming soon too, by branch, by a record's branch (both ends of a transfer), head office's calls (`branchId: null`) by the organization's state, the Website by head office's switch for a franchise's branch page too, back on at once; someone outside the organization gets `FORBIDDEN`, never told; one's own check-in, correction and leave at one's own branch (a branch switched off, a one-branch trial); `me-overview`'s member features; with Reservations off copies go on the shelf, not to the queue, and holds still lapse; jobs skipping documents and leave credits where off. Rules: org staff read them, nobody writes. Web (`modules.test.tsx`, `attentionHook.test.tsx`, `workspace.test.tsx`): menu without Off pages and with Coming soon greyed out, counts and reads skipped and waiting for the switches (and counting again when they change), the Website by head office's switch, the page guard, the Modules page (only changes sent, branch follow, Website row only on head office's list, Owner read-only) |
| Speed and loading | in the suites above, and `npm run functions:package` | `functions/test/unit/routers.test.ts`: every action is found through its prefix in exactly the domains that hold it, each older router finds exactly its own, names that are no action find nothing. `dispatch.test.ts` (fail closed with domains loaded on first use): a domain that fails to load refuses the call (INTERNAL) and runs nothing, no such action is UNKNOWN_ACTION, an action two domains define is refused and neither runs, an action of a module that is off is refused (MODULE_OFF) and one whose switches can't be read is BUSY, before its handler. `lazyEntry.test.ts`: a function whose code fails to load answers 500 (HTTP), refuses with INTERNAL (`api`) or fails its run (a job), never waits. `functions/test/emulator/perf.test.ts`: reads counted as Firestore bills them (a document, a query's documents, an empty answer, several at once, a transaction's, a count), calls at the same time kept apart, how a call ended, calls through `api` added up per action and only a Super Admin reads them (`platform-speed`), the period asked for, two instances writing at once, a new instance's first call written at once and then every 2 minutes, writing the figures measured (`perf:flush`), an HTTP function's answer held until its figures are written, nothing written while off; `readCache.test.ts` (unit and emulator): a few seconds' copy, shared reads, failures not kept, forgotten after a command of the organization, off in tests. `tools/test/functionsPackage.test.mjs` and `npm run functions:package` (CI, after the functions build): the entry, loaded in a process of its own as the deploy's discovery loads it (`tools/functions-entry-probe.mjs` lists every file Node reads), reads no file of ours but the three it imports and none of our own dependencies (what `firebase-functions` loads in turn, the Firestore SDK for the Firestore triggers, is allowed and reported), the upload as the Firebase CLI lists it holds every compiled file the entry reaches (a bare `"src"` ignore pattern would drop compiled folders named src), no key file is uploaded, and every module loaded on first use loads. Web: `speedPage.test.tsx` |
| Index audit | at the end of every emulator run, and in the web tests | `functions/test/indexAudit`: each query a test runs is recorded by its shape (collection, filters, orders, sums; never a value) in the git-ignored `.index-audit/`; when the run ends, each shape is checked against `firebase/firestore.indexes.json` by Firestore's rules (equality alone, one order or one range: the single-field indexes, unless a field override took them away; anything else: a composite index with the equality fields first, then the orders, or composite indexes Firestore merges; a collection group: indexes of that scope; a sum or average over a filtered query: one composite index with the equality fields, the orders, then the summed field), and the run fails listing what is missing. The functions' emulator run records what the functions ask (`queries.jsonl`); the rules tests record what they ask through the web SDK (`rules-queries.jsonl`, `firebase/rules-tests/indexAudit.*.mjs`). The screens' own queries are checked without an emulator: `apps/web/src/test/queryIndexes.test.ts` calls every reading function of `apps/web/src/data` with each filter, scope and view the screens offer, checks each query's shape the same way, and fails if a `query(` in `src/data` was never reached (a new one needs a line there). The emulator never asks for an index, so without this a missing one shows only in production. The rules' own tests: `functions/test/unit/indexAudit.test.ts` |
| Stored files and deleting records | in the suites above | `functions/test/unit/files.test.ts`: every area of the file register makes and reads back its paths and refuses unsafe parts; `storage.rules` names only the register's folders and opens to the public only those it marks public; `saveFile` refuses a path the register doesn't know before reaching Storage; every file saved goes through `saveFile` with a `filePath('<area>')` (a call to the storage SDK's save or upload anywhere else fails), and every area is written somewhere. `functions/test/emulator/leftoverFiles.test.ts` (8): files no record owns found by why (record gone, not used, unknown name) and nothing changed; new files left alone; paging; Super Admins only; deleted after the commit with files still in use kept and missing ones counted; a replay gives the same answer and one platform audit entry; files looked at again just before; unsafe paths refused; two Super Admins at once. The Storage emulator is not cleared between test files, so these tests empty the register's folders first. `functions/test/emulator/recordDelete.test.ts` (17): the plan for a member, an employee and a copy; refusals when money moved (payments, published payslips) or the record is in use (a loan, a guardian, a payroll run, reports, a sign-in, a transfer, a cancelled payment link Razorpay has not closed); a mistyped number (`INVALID_INPUT` at `confirm`); Super Admins only, at any branch, others told nothing; a replay of each delete; the audit entry with its details apart; two deletes at once of each kind (one `NOT_FOUND`, the counter moved back once); a member registered while the last one is deleted (no number held twice); the number given back only when it was the latest; an employee's files removed after the commit. Web: `leftoverFiles.test.tsx`, `deleteRecord.test.tsx` (the Delete button only for Super Admins, the plan, the reasons a record is kept, the typed number checked, the reason sent) |
| Generated files | `node tools/rbac/generate.mjs --check`, `npm run docs:check`, `npm run errors:check`, `npm run switches:check`, `npm run help:check` | rules/TS permission maps and docs/RBAC_TABLE.md match `permissions.json`; docs/STATE_MACHINES.md matches `functions/src/machines` (`npm run docs:generate` rewrites it); the web's error reasons (`apps/web/src/generated/errors.ts`) match `functions/src/core/errors.ts` (`npm run gen:errors` rewrites it); the web's module switch list (`apps/web/src/generated/modules.ts`) matches `functions/src/core/modules.ts` (`npm run gen:switches`; docs/MODULE_SWITCHES.md); the Help guides are well made and the help index (`apps/web/src/generated/help.ts`) matches them (`npm run gen:help`; docs/HELP.md) |
| Help and the Training hub | in the suites above | Web: `helpGuides.test.ts` (the guides well made and in the index, every menu page with a guide, guides only for roles that can open their pages and in their pages' module; decks built from the guides, a changed slide not seen again; which guide a page, a person or a search finds; what's new per role), `helpPages.test.tsx` (the Help page's search, role filter, one guide and What's new; Help for this page; the Training hub's decks, the deck viewer saving marks and trying a failed save again, staff progress by branch and head office). `functions/test/emulator/training.test.ts`: own progress only, plain-words refusals, nothing written when nothing changed, replays, at most 60 decks and 200 slides, three marks at once, not audited, the module switch; staff progress by branch, head office and Super Admin, refused for another branch, without `staff.view` and outside the organization. Rules: nobody reads or writes `trainingProgress` from a browser |
| Repository checks | `npm run format`, `npm run lint`, `npm run typecheck`, `npm run secrets:check`, `npm run audit:deps`, `npm run modules:check`, `npm run docs:links`, `npm run test:tools` | the formatting (Prettier, `.prettierrc.json`; `npm run format:fix` rewrites it; `.prettierignore` leaves out the generated files, whose checks compare them byte for byte, the HTML pages, whose inline scripts are allowed by hash, the lock files and the builds); lint with the security rules (eslint.config.mjs); every package type-checks; no secret in a committed file, `.env` files included (secretlint, `.secretlintrc.json`); no high or critical advisory in production dependencies unless accepted until a date in `tools/audit-allowlist.json`; module boundaries and docs/MODULES_MAP.md (docs/MODULES.md); no Markdown link to a missing file; the tools' own tests (`tools/test`: module loops, the dependency audit's allow-list and verdict, CI status, test areas, and the deploy guard itself, run on a throwaway git copy through a symlinked path) |
| Smoke test (the whole stack) | `npm run smoke` (in `npm run ci` and CI's *Smoke test* job; under a minute) | the builds and the emulators together, with `firebase.json` as deployed: the website's pages (200 and a title, the server-rendered ones too), the member area (`/account`) and the staff console (their HTML and every script and stylesheet they load, the chunks Vite preloads included), the website's own 404 page for an unknown path and a 404 (never a page) for a missing script of either app; on each page every security header `firebase.json` gives that path (the member area's own policy included) and its inline scripts allowed by the Content-Security-Policy's hashes; every Hosting rewrite to a function reaches it (an `/api/…` one asked with a POST of `{}`: a refusal counts, a 404 or a failure does not; a page rewrite may answer the function's own not-found page, never Hosting's, and must carry the `X-Served-By: sitePages` header the function sets, so a static file of the same path can't hide a dead rewrite); the `api` function refuses a signed-out call (`UNAUTHENTICATED`) and answers `me-joinOptions` (open to anyone signed in) for a new account; the website's `/api/submit` takes its hourly limit per visitor and refuses the next. Its rules are in `tools/lib/smoke.mjs`, tested by `npm run test:tools` (`tools/test/smoke.test.mjs`) |
| Browser checks (not in CI) | `npm run e2e`, `npm run a11y`, `npm run reads` (on demand: the *Browser checks* workflow, or on your computer) | in Chromium on the seeded emulators: the main flows of the console and the member area (`tools/browser/flows/`), axe-core on every page of the console (each route of `AdminApp.tsx`, a record page of every kind among them, as a Super Admin and a Branch Owner), the member area and the website at desktop and phone size with a page wider than the phone failing, and the Firestore reads of the main pages against their budgets (`tools/browser/read-budgets.json`). Their rules are in `tools/lib/browser.mjs`, tested by `npm run test:tools` (`tools/test/browser.test.mjs`) |

All run in CI (`.github/workflows/ci.yml`) on every pull request and push to `main`. Emulator suites need Java 21.

## Running the checks on your computer

- **Everything GitHub runs:** `npm run ci` (formatting, lint, type checks, secrets, dependency audit, generated files, module
  and link checks, every test suite, every build, then the smoke test). It takes several minutes and starts the emulators three times.
- **One area while you work on it:** `npm run test:module -- <area>`, e.g. `npm run test:module -- hr`. It runs the
  module check, the type checks of the packages involved and only the test files of that area (functions unit and
  emulator tests, web, site and rules tests, whichever it has). Areas are the backend modules (`core`, `platform`,
  `organization`, `catalogue`, `inventory`, `members`, `billing`, `circulation`, `delivery`, `hr`, `messaging`,
  `site`, `records`: birthdays, missing details, the page menus, ID cards and payslips in bulk) plus `console` (the
  staff app's shell) and `rules`, or any word of a test file's name (`leavePage`); give
  several to run them together. `--list` shows
  which test files each area runs (a test file in no area is reported, so new files get an area);
  `--no-emulator` skips the emulator suites; `--config <file>` passes another `firebase.json` to the emulators (for
  example one with other ports, when another copy of the emulators is already running). The areas are in
  `tools/test-module.mjs`.
- **Formatting:** `npm run format:fix` rewrites every file Prettier formats (`.prettierrc.json`: single quotes,
  trailing commas, lines up to 200 characters, the width that changed the least of the code as it was written);
  `npm run format` only checks, and runs first in `npm run ci` and in CI. Comments are not rewrapped: keep them
  within 120 characters by hand. `.prettierignore` leaves out the generated files (their checks compare them byte for
  byte with what the generator writes), the HTML pages and partials (`firebase.json` allows their inline scripts
  by hash, and the site's tests and the server's page filling read their lines as written), the lock files, the
  builds and the static files served as they are.

## Smoke test (the whole stack on the emulators)

`npm run smoke` builds the staff console (`npm run build`), the website with the member area in its `dist/account`
(`npm run build:site`, docs/SITE.md) and the functions, makes sure the emulators have their sealing key, starts the
Functions, Firestore, Auth, Storage and Hosting emulators (`firebase emulators:exec`) and runs
`tools/smoke-checks.mjs` against them. It stops at the first problem and says what it was, for example
`site /plans security headers: no x-frame-options header` or `site rewrite /api/refer → sitePublic: POST /api/refer:
it answered 404: the rewrite or the function is missing`. The table above lists what it checks; its rules are in
`tools/lib/smoke.mjs`.

- **Hosting, rewrites and headers always come from `firebase.json`**, as they are deployed. `--config <file>` takes
  only the emulator ports from another copy (`npm run smoke -- --config firebase.alt.json` when another copy of the
  emulators is running), so a stale copy can't hide a change; the run writes `firebase.smoke.json` (git-ignored) and
  removes it after.
- The second Hosting site (the website) listens 5 ports above the first (firebase-tools' rule: 5005 with the standard
  ports); the smoke test tells `sitePages` to read its page template from there (`SITE_TEMPLATE_ORIGIN`) and stops
  with a plain message if that port was taken.
- The Storage emulator keeps its files under `$TMPDIR/firebase`: when two copies of Stories run the emulators on one
  computer, give each its own (`TMPDIR=/tmp/stories-b npm run smoke -- --config firebase.b.json`).
- The website's limits count per clock hour (UTC). If the hour turns while the limit check runs, the count starts
  again partway and the one past the limit gets through: the check then runs once more from another visitor address,
  says so in its output, and fails only if the second try misses too.
- `--no-build` reuses the last builds (`npm run ci` runs it this way, after its own builds).

It takes under a minute (about 45 seconds with the builds), so it runs in `npm run ci` and in CI, and before a
release (docs/DEPLOYMENT.md §2). A new rewrite to a function in `firebase.json` is checked without any change here;
a new website page worth checking goes in `SITE_PAGES` (`tools/lib/smoke.mjs`).

## Browser checks (Chromium on the emulators)

Three checks drive a real browser (Chromium through `playwright-core`) against the whole stack on the emulators,
signed in through the Auth emulator as the demo data's people (`npm run seed`, then `functions/src/tools/browserSeed.ts`
turns every module switch on in both demo organizations). Each builds the console, the website and the member area
for the emulators into `.browser-checks/` (git-ignored), starts the Functions, Firestore, Auth, Storage and Hosting
emulators with `firebase.json` as deployed, and writes its report to `.browser-checks/out/`. They take several minutes,
so they are not in `npm run ci`: run them before a release or after changing many screens, on your computer or from
GitHub's Actions tab (*Browser checks*, which keeps the report as the run's artifact).

- **`npm run e2e`**: the main things people do, each a flow of its own with a plain name (`tools/browser/flows/`):
  signing in, the dashboard, registering a member, taking a payment at the counter, issuing and taking back a book,
  reserving a title and cancelling it, booking a home delivery, checking in, applying for leave and approving it,
  working out payroll again after Finance sends it back; in the member area signing in, browsing and reserving a
  title, and the books borrowed and the payments made. A flow checks what the screen says and what the server kept,
  fails on a page error or a server failure (5xx), and leaves a screenshot of each of its windows when it fails
  (`e2e-<flow>-<n>.png`, at scale 1). Flows make or pick their own records, so any runs alone:
  `npm run e2e -- --only leave`.
- **`npm run a11y`**: axe-core (its default rule set: the WCAG 2.0, 2.1 and 2.2 A and AA rules and its best practices,
  such as a dialog with a name and no positive `tabindex`; not the experimental ones) on every page of the console:
  each menu page as a Super Admin and as a Branch Owner, and every other route of `AdminApp.tsx` as each of them whose
  menu has the page guarding it: a record page of every kind (one record each, from the demo data and
  `functions/src/tools/browserSeed.ts`, which makes what the demo data lacks; `RECORD_KINDS` in `tools/lib/browser.mjs`
  says where to find each, and a test fails on a new record page without its line) and the pages the menu doesn't name
  (the label sheet, Appearance and the like). Also the pages outside the console's shell (the kiosk, an invitation's
  link, setup), the sign-in pages, every page of the member area (an album's page included) and of the website, at
  1366×900 and 390×844. A serious or critical violation fails, and so do a page wider than the phone (it scrolls
  sideways), a menu page neither role was offered (`not-offered`: it would go unchecked) and a kind of record the demo
  data has none of. The report lists page, size, rule and element (`a11y.txt`). Something that can't be fixed yet goes
  in `tools/browser/a11y-allowlist.json` with its rule, page (a path ending in `*` covers the pages under it), optional
  size, a reason and an `until` date at most 90 days ahead; the check refuses a list without them.
- **`npm run reads`**: each main page loaded in a fresh window by the person who uses it most, after the server's
  5-second read cache has emptied; its reads are the browser's (the documents its Firestore listens receive and its
  counts) plus its server calls' (each action's own count from its log line, `core/perf.ts`). It prints a table and
  fails when a page reads more than its budget in `tools/browser/read-budgets.json`, set from a day's numbers with
  room to spare. A page that reads more on purpose raises its budget in the same change, saying why. The emulators
  count close to, but not exactly as, Firestore bills.

Options: `--config firebase.<name>.json` takes only the emulator ports from another copy (as the smoke test does; give
the run its own `TMPDIR` too), `--no-build` reuses the last builds, `--only a,b` runs the flows or pages whose names
contain one of the words. `node tools/browser.mjs serve` starts the same seeded stack and waits, to look around.
Chromium comes with `playwright-core` once installed (`npx playwright-core install chromium`); without it the checks
use the Chromium at `PLAYWRIGHT_CHROMIUM`, or else `/opt/pw-browsers/chromium`.

## Manual end-to-end check (emulators)

```bash
npm run emulators   # terminal 1 (builds functions, starts Auth/Firestore/Functions/Storage/Hosting emulators)
npm run seed        # terminal 2 — 10 demo personas, password stories-demo
npm run dev         # terminal 3 — http://localhost:8081
```

Sign in as e.g. `owner@stories.test` (Branch Owner of Central), `senior@stories.test`, `franchise@stories.test` (Branch Owner, all branches), `catalogue@stories.test` (a role of the organization's own), `librarian@stories.test` and confirm each sees only
their organization, branches and pages. Phase 0 was verified this way in Chromium (desktop and 390px width).

Phase 1 browser walkthrough (17 checks, all passing on seeded data): librarian dashboard counts; catalogue search
and book availability; member page; desk — collect a held book, limit message, exchange, quick return for an
expired member, inspection; register + subscribe + record payment; minor without guardian blocked; label sheet;
manager declares a loan lost → finance approves the deduction; head office catalogue/plans; librarian can't edit
the catalogue; franchise owner sees only franchise members; desk at 390px without sideways scroll.

The desk's newer steps are covered by a component test (`apps/web/src/test/desk.test.tsx`: card, books and Enter
without the mouse, the receipt and *Open again*, scans faster than lookups, renewing and paying with the scanned
books kept, a pile of 31 in Quick return, passing several inspections at once) and still need the same walkthrough
in a browser with a real scanner.

Members and billing at the counter have component tests too: `sellPlan.test.tsx` (plan and payment in one step,
the remembered method, a changed total, one request per open dialog after a lost answer, the plan chooser opening
by itself), `membersPage.test.tsx` (Enter or a scanned card opens the member, registering lands on the plan
chooser), `memberSearch.test.ts` (search words and narrowing, codes made of digits and dashes) and
`depositApprovals.test.tsx` (approve without a note, several at once, a failed row, one decided by someone else
first, focus while a batch runs). The one-step sale's money rules are in
`functions/test/emulator/speedMembers.test.ts`. A browser walkthrough is still needed for a member with no deposit
yet and for a branch-scoped librarian.

Finding things has component tests as well: `quickFind.test.tsx` (the header's find box: its shortcuts are ignored
in fields, over dialogs and mid-scan; copy before member code before ISBN before a list; a mobile number that
passes the ISBN check still finds the member; nothing offered that the person's menu lacks; no working branch; a
copy at another branch or not found; a failed or late lookup; the arriving page takes focus), `searchWords.test.ts`
(the words of a search and the one asked of the database), `bookSearch.test.ts` (title search against a stand-in
database: narrowing by every word, where reading stops, the cursor, ISBN in any form and its fallback, the best few
for pickers) and `bookSearchPages.test.tsx` (*Keep looking* on the Catalogue and Explore pages, the Catalogue
landing in its search box, what the title picker asks for). The find box still needs a walkthrough in a browser
with a real scanner and at phone width.
