# Stories — Backend modules

The backend (`functions/src`) is organized by domain, one folder each. A module that only builds on the ones below
it can be changed, tested and reviewed without touching the others; two modules that need each other have to be
changed together, and a mistake in one breaks both. This page says what the rule is, how it is checked and how to
work on one module. Who depends on whom today is generated: [MODULES_MAP.md](MODULES_MAP.md).

## The modules

| Module | Holds |
|---|---|
| `core` | the `command()` / `query()` pipeline (`callable.ts`), the router, the caller's rights (`rbac.ts`), audit, limits, idempotency, sealed secrets, money, numbering helpers, notifications, sweeps |
| `generated` | `rbac.ts`, written by `npm run gen:rbac` from `firebase/rules-src/permissions.json`; counts as core |
| `platform` | bootstrap of the first Super Admin, users, the maintenance job, the sealing check |
| `organization` | organizations, branches, departments, staff and roles, library rules, numbering patterns |
| `catalogue` | books, covers, ISBN look-ups, search tokens |
| `inventory` | copies, locations, receiving, shelving, the copy state machine |
| `members` | members and guardians, member self-service (`me.ts`) |
| `billing` | plans, subscriptions, payments (offline and Razorpay), deposits, refunds, every payment's receipt and member discounts (docs/INVOICES.md) |
| `circulation` | the desk (issue, return, exchange), reservations, transfers |
| `delivery` | home deliveries, couriers, fees, the courier webhook, Google Maps in delivery (address search, checked locations, the fee by distance, the run in route order; the Maps client is `core/maps.ts`) and the handover code (docs/DELIVERY.md §8–§9) |
| `hr` | employees, documents, attendance, leave, payroll, letters, offers |
| `messaging` | WhatsApp settings, the outbox and its webhook |
| `site` | the public website's content, pages and inbox |
| `insights` | figures drawn from the other modules' records (overviews, the monthly branch report, branches side by side, targets) and the daily summary, with its email at 11 am through `messaging`; reads only, except targets, the summaries and the emails they queue (docs/INSIGHTS.md) |
| `feedback` | feedback forms, their answers (kept without who gave them) and results, the member area's and the website's ways to answer (docs/FEEDBACK.md); builds on `members` for who may answer for a membership |
| `reviews` | weekly branch reviews and their action points (docs/REVIEWS.md); reads the week's figures through `insights` |
| `enquiries` | people who may join, per branch: follow-ups and reminders, making them members, the overview, the website's membership enquiries taken in, members' referral codes and the public referral page, Facebook and Instagram lead ads and their webhook (docs/ENQUIRIES.md); builds on `members` to register and link members; the referrer's reward is `billing`'s (it writes only the rule on the new member's record, so `billing` never reads the enquiry settings) |
| `cashbook` | each branch's cash book: entries (cash payments from `billing` and `delivery`, other cash in and out, petty cash, corrections), handovers to the accountant, closing the day, the cash reports (docs/CASHBOOK.md); builds on the core and `machines` only, so `billing`, `delivery` and `expenses` can build on it |
| `expenses` | expenses and vendor bills, their approval by amount, paying them (from the petty cash through `cashbook`, or by bank), the bills due and their reminder, the monthly reports, Expense settings (docs/EXPENSES.md) |
| `purchasing` | vendors, purchase orders, their approval by amount, sending them (the PDF on the organization's letterhead; the email through `messaging`), deliveries and short and excess quantities, vendor bills and the reports (docs/PURCHASING.md); builds on the core, `machines` and `messaging` only, so `inventory` can count Receive books' deliveries on an order (`purchasing/receiving.ts`) without a loop |
| `invoices` | GST invoices for members: the settings (the organization's and a branch's own registration, the charges, whether prices include tax), issuing tax invoices and credit notes in the payment's or refund's transaction (`invoices/issue.ts`, called by `billing` and `delivery`), their PDF, the list and the monthly GST summary (docs/INVOICES.md); builds on the core only, so `billing` and `delivery` can build on it. Receipts and member discounts are `billing`'s (`billing/receipts.ts`, `billing/discounts.ts`) |
| `hiring` | job openings, applications (from staff and the website's job form, with their private CVs), interviews and their feedback, the offer and joining (docs/HIRING.md); builds on `hr` for the draft employee, its offer letter and onboarding (`addDraftEmployee`, the checklists), and on `cashbook`'s upload helpers for the CV; nothing imports it |
| `upkeep` | upkeep tasks at a branch: reported with photos, given to staff or a handyman, done with a photo, signed off or reopened, the cost, the overdue reminder (docs/BRANCH_OPS.md §1); builds on the core, `machines` and `cashbook`'s upload helpers; nothing imports it |
| `checklists` | checklist templates, each branch's schedules, a day's run filled in with ticks, notes and photos, the missed ones each morning (docs/BRANCH_OPS.md §2); builds on the core, `machines` and `cashbook`'s upload helpers; nothing imports it |
| `circulars` | policy circulars addressed by branch, role and department, their versions, acknowledgements, reminders and report (docs/BRANCH_OPS.md §3); builds on the core, `machines` and `cashbook`'s helpers; nothing imports it |
| `assets` | the asset register: tags, purchase, warranty and AMC, handing out and taking back, moves, repairs, disposal, documents, the expiry reminder, the report and the assets someone holds (docs/BRANCH_OPS.md §4); builds on the core, `machines`, `cashbook`'s upload helpers, `hr` (the employees it is handed to) and `purchasing` (the vendors it was bought from); what someone holds, which `hr`'s exit checklist and offboarding need too, is in `core/assetHolders.ts` (used by `assets-held` as well), so `hr` never imports it; `hr`'s record delete reads its records by path |
| `imports` | bringing an old system's members (with their family), active plans, deposits held and books on loan in from Excel or CSV files: the import and its rows, the check that changes nothing, the job that checks, imports and rolls back in batches and its index of what was brought in (docs/IMPORT.md); builds on `members`, `billing`, `inventory`, `catalogue` and `machines` for the records it makes, none of which knows of it |
| `partners` | partner tie-ups (schools, companies, housing societies): their terms, members, renewals and the job that reminds and lapses them (docs/PARTNERS.md). What `members` and `billing` need (a partner by its code, linking a member, the rate on a sale) is in `core/partners.ts`, so neither imports the module |
| `memberLetters` | member letters and certificates: templates, issuing one or in bulk with a number from the register, the PDF, withdrawing, the member's own and the website's check (docs/MEMBER_LETTERS.md); builds on `members` for whose they are and the notification registry for sending |
| `albums` | event photo albums: albums and their photos, tags, members' answers about photos, the consent check, publishing, passes to the files and the nightly archiving (docs/ALBUMS.md); builds on `members` for whose membership a caller holds and their record |
| `stock` | items besides books, each branch's stock as a ledger of moves, transfers between branches, counts and the low-stock job (docs/STOCK.md); builds on the core and `machines` only, so `shop` can build on it |
| `shop` | the members' shop: orders, holding and selling stock through `stock`, the payment link and its webhook payments (reached from `billing`'s webhook through the gateway registry in `core/gateways.ts`, so `billing` never imports the shop), counter sales with `billing`'s receipts and `cashbook`'s capture, and its job (docs/SHOP.md); builds on `members`, `billing`, `stock`, `cashbook` and `messaging` |
| `incidents` | the incident register: incidents at a branch, the people handling each, follow-up actions, photos and files, restricted incidents, the monthly summaries and the report (docs/INCIDENTS.md); builds on the core and `machines` only. Deleting a member or employee reads its incidents by collection path, not through it |
| `vault` | the password vault: entries, their sealed values (`core/secrets.ts`), showing one and recording it, the report (docs/VAULT.md); builds on the core and `machines` only |
| `printkit` | head office's print and brand kit: items, versions, downloads, filling a PDF in with a branch's details (`core/letterhead.ts`, `core/qr.ts`) and announcing new versions (docs/PRINT_KIT.md); builds on the core and `machines` only |
| `training` | each person's progress through the Training hub's slide decks, and a branch's for managers; knows nothing of the guides themselves, which are the web app's (docs/HELP.md) |
| `records` | across members and staff: filling in a branch's older records for the birthday and missing-details lists, which member details the organization needs, and the daily birthday wishes (docs/LIBRARY.md §Members, D45, D46); builds on `members` and `hr`, whose records work out their own fields (`memberFacts`, `employeeFacts`) |
| `tools` | scripts run by hand (seed, one-off migrations) and the help index generator (`npm run gen:help`); nothing imports them |

`functions/src/index.ts` (the deployed functions, schedules and webhooks) and `functions/src/routes.ts` (every action
of the `api` router) join all modules together: they are the composition root and may import anything. They load a
module with `import()` when it is first needed (docs/ARCHITECTURE.md §5, Loading on first use); what they import
when read is checked by `npm run functions:package`.

## The rules (checked in CI; docs/DECISIONS.md D27)

1. **The core never imports a domain module.** Everything builds on the core; a core that needs a module makes
   every module depend on that one. A module adds to the core by passing what it needs in (a callback, a registered
   handler), or the shared part moves into the core.
2. **No loops between modules.** A module may build on another in one direction only. When two modules need each
   other, move what both need into the one that owns it, or into the core (types, schemas, small helpers), or call
   through the module that owns the data.

`npm run modules:check` (part of `npm run ci` and of CI) reads every relative import in `functions/src` (type-only
ones too: they tie modules together all the same; `tools/check-modules.mjs`, with the rules in
`tools/lib/modules.mjs`, tested by `npm run test:tools`) and fails on:

- an import that closes a loop between modules, or a core import of a module, that is **not** in
  `tools/modules-allowlist.json`;
- an entry of that list that no longer exists: remove it, so the list can only shrink;
- a stale [MODULES_MAP.md](MODULES_MAP.md) (`npm run modules:map` rewrites it).

The list was frozen on 2026-12-18 with what the code did then: one loop through eight modules (`billing`,
`catalogue`, `circulation`, `delivery`, `hr`, `inventory`, `members`, `organization`; 20 imports) and one core import
(`core -> messaging`: `core/notify.ts` queued WhatsApp messages through `messaging/whatsapp.ts`; removed on the same
day: `messaging` now registers its WhatsApp and email queues with `core/channels.ts` when it loads). **Never add to it**:
a new dependency between modules goes one way, or the check fails.

## Making the list shorter

Each removed edge is a small pull request of its own, with no change in behaviour. Good first ones, where the
dependency is only a shared helper or type:

- `billing -> catalogue`: billing uses only the `money` schema and `AGE_GROUPS` from `catalogue/model.ts`, which
  belong in `core/schemas.ts`.
- `hr -> catalogue`: hr uses only the Storage helpers in `catalogue/covers.ts` (`bucket`, `downloadUrl`,
  `IMAGE_TYPES`), which belong in the core.

Moving something from one module of the loop into another one only turns the arrow round, and the check refuses
the new edge: move it into the core, or into a module outside the loop. Run `npm run modules:check` after the move:
it names the entries that are gone, to remove from the list.

## Working on one module

- While working: `npm run test:module -- <area>` (e.g. `hr`, `delivery`, `billing`; `npm run test:module -- --list`
  shows every area and its test files): the module rules, the type checks, then that area's unit, web and emulator
  tests (`tools/test-module.mjs`; the areas are listed in `tools/lib/test-areas.mjs`). `--no-emulator` skips the
  emulator suites for a quicker loop.
- Before the pull request: `npm run ci` (everything; CI runs the same checks), see [TESTING.md](TESTING.md).
- A change that needs another module changed too: change that module through what it exports, or first move the
  shared part (its own small pull request).

## Where a module's pieces are

| Piece | Where |
|---|---|
| Actions (commands and queries) | `functions/src/<module>/*.ts`, listed in `functions/src/<module>/index.ts`; routed in `functions/src/routes.ts` |
| Scheduled jobs, webhooks, triggers | exported by the module's `index.ts`, deployed from `functions/src/index.ts` |
| Permissions | `firebase/rules-src/permissions.json`, then `npm run gen:rbac` ([RBAC.md](RBAC.md), [RBAC_TABLE.md](RBAC_TABLE.md)) |
| Security Rules (client reads) | `firebase/rules-src/firestore.rules.tmpl`, then `npm run gen:rbac` |
| Indexes and TTL policies | `firebase/firestore.indexes.json` |
| Web app: data layer, pages, text | `apps/web/src/data/<module>.ts`, `apps/web/src/admin/<area>/`, `apps/web/src/strings/<area>.ts` |
| Tests | `functions/test/unit/`, `functions/test/emulator/` (plus a sample input in `sampleInput.ts` for each new action), `apps/web/src/test/` |
| Docs | the module's page in `docs/` (e.g. [HRMS.md](HRMS.md), [DELIVERY.md](DELIVERY.md)), [API.md](API.md), [DECISIONS.md](DECISIONS.md) |
| What staff notice | `apps/web/src/admin/changelog.ts` (Versions page) |
