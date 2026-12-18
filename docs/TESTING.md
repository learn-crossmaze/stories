# Stories — Testing

| Suite | Command | What it covers |
|---|---|---|
| Web unit/component | `npm run test:web` | sign-in flow, route guards (members kept out of the console), permission-filtered navigation, grant rules mirror, error mapping, numbering preview, audit trail wording, audit details read only when opened (and "hidden" when refused) |
| Functions unit | `npm --prefix functions run test:unit` | claims, permissions, grants; ISBN, search tokens, **every declared state machine** (`stateMachines.test.ts`: for each of the 20, every from × to pair allowed or refused with `INVALID_TRANSITION` against a list written out in the test, new records only in initial statuses and a missing or unknown stored status refused, every status reachable, audit actions the code records and classifies, employee steps exactly as before, courier and WhatsApp reports make only their own moves (a courier report never leaves CANCELLED, and only a reopen takes an assigned order back to booked), docs/STATE_MACHINES.md up to date and listing the statuses without a machine), ages/phones, month arithmetic, promo pricing, numbering patterns, book-lookup parsing (26 tests) |
| Functions integration | `npm run test:functions` (runs unit + emulator suites) | every Phase 0 callable against the Firestore + Auth emulators: auth required, validation, idempotent retry, audit entry per change, **concurrent duplicate branch code → exactly one succeeds**, org isolation (franchise owner ↛ corporate), self-escalation blocked, branch-scoped grants, claims sync + revocation. **Phase 1 (18):** codes and duplicate ISBNs, head-office-only catalogue, author rename fan-out, barcodes and availability, retire keeps history, guardian and phone rules, payment idempotency, plan versions don't change sold terms, ledger = balance with maker-checker, settlement blocked with a book out, idempotent expiry sweep and returns after expiry, **two librarians issuing one copy → one wins**, limit and one-slot return, **100 exchanges never blocked and no due date**, lost → proposed deduction, **reservation race**, hold expiry passes to next, transfers keep ownership, return by copy code. **Member audit trail (1):** every member action tagged, one return entry per member, what was borrowed and paid kept in the entries' details. **Audit details (`auditDetails.test.ts`, 4):** lines without what changed, details beside them with who may read them, the platform log kept whole; the one-off move of old entries (dry run, batches, run twice). Pay, bank, employee, member, payment and fee entries checked where those actions are tested. **Stored secrets (`sealing.test.ts`, 8; unit: `secrets.test.ts`):** secrets saved sealed (none readable in the database), ones saved before sealing still used by loaders and webhooks and sealed on the next save, a sealed value copied to another branch refused; values sealed with another key: the settings pages still open and flag them, saves ask for them again (or make a new token) and recover; Aadhaar duplicates found under the old and the keyed index id, only keyed ids written; the one-off migration (dry run, refused with another key, refused to write with nothing to check its key against until the maintenance job seals its check value, run twice, conflicts left alone); old idempotency records replay (`core.test.ts`); seal/open refuses a changed value, another place or another key; every deployed function that needs the key is bound to it. Tests make a fresh sealing key each run (`functions/vitest.config.ts`). **Online payments (8, `payments.test.ts`):** secrets write-only, sealed, and never readable or audited, gateway required, link sent by SMS/email with Basic auth and reused, UPI QR with link fallback, webhook signature checked and payment applied exactly once (subscription, ledger, payment), mismatched amount flagged not applied, status check without webhook, cancel. **Book lookup (3):** merged sources, existing titles flagged, ISBN queries, editors only, unreachable sources, cover import from allowed hosts only. **Covers (2):** upload/replace/remove with old files deleted, editors only and images only. **Numbering (6):** branch patterns for copies/members/shelves, only managers change them, clashing patterns refused, employee IDs unique and kept, catalogue book pattern. **State machines:** a move the machine refuses writes nothing (a transfer receipt of a copy retired on the way: no copy, transfer, event or audit change; employee steps from a draft: no history or audit), a partial receipt leaves the transfer in transit, courier tracking skips late and repeated reports (a reopened order excepted; a plain 'open' or 'created' after a rider is assigned, or any report after a cancel, is skipped) and a drop stands against a late cancel, two booking tries at once end with one booking and never write a failure over it, Meta's reports never take a read message back (also when its read and delivered reports arrive together), a send try that finishes after the stuck-message sweep closed the message is refused and nothing is resent, a membership can't be set to the status it has, a document with a missing or unknown status is refused, and a removed letter document stays removed through a newer letter and a withdrawal |
| Security Rules | `npm run test:rules` | org/franchise/branch isolation, self-only profiles, staff directory and audit scoping, Phase 1 library scoping and not-found lookups, numbering settings, member trail and payments queries, audit details only with the record's permission (SLIB no pay, HR no members, FIN no employee contacts, owner of chosen branches no pay, no writes), gateway secrets unreadable, payment requests branch-scoped, default deny (26 tests) |
| Module switches | in the suites above | `functions/test/unit/modules.test.ts`: every action belongs to a module or core (pinned per prefix), the states combine (branch, organization, standard; new modules Off on the live project), the refusal messages, the web's copy up to date. `functions/test/emulator/modules.test.ts`: only a Super Admin sets them, audited, a branch override and clearing it; the router refuses `MODULE_OFF` (also on an older router), Coming soon too, by branch, by a record's branch (both ends of a transfer), the Website by head office, back on at once; `me-overview`'s member features; jobs skipping holds, documents and leave credits where off. Rules: org staff read them, nobody writes. Web (`modules.test.tsx`, `attentionHook.test.tsx`): menu without Off pages and with Coming soon greyed out, counts and reads skipped, the page guard, the Modules page (only changes sent, branch follow, Owner read-only) |
| Generated files | `node tools/rbac/generate.mjs --check`, `npm run docs:check`, `npm run errors:check`, `npm run switches:check`, `npm run help:check` | rules/TS permission maps and docs/RBAC_TABLE.md match `permissions.json`; docs/STATE_MACHINES.md matches `functions/src/machines` (`npm run docs:generate` rewrites it); the web's error reasons (`apps/web/src/generated/errors.ts`) match `functions/src/core/errors.ts` (`npm run gen:errors` rewrites it); the web's module switch list (`apps/web/src/generated/modules.ts`) matches `functions/src/core/modules.ts` (`npm run gen:switches`; docs/MODULE_SWITCHES.md); the Help guides are well made and the help index (`apps/web/src/generated/help.ts`) matches them (`npm run gen:help`; docs/HELP.md) |
| Help and the Training hub | in the suites above | Web: `helpGuides.test.ts` (the guides well made and in the index, every menu page with a guide, guides only for roles that can open their pages and in their pages' module; decks built from the guides, a changed slide not seen again; which guide a page, a person or a search finds; what's new per role), `helpPages.test.tsx` (the Help page's search, role filter, one guide and What's new; Help for this page; the Training hub's decks, the deck viewer saving marks and trying a failed save again, staff progress by branch and head office). `functions/test/emulator/training.test.ts`: own progress only, plain-words refusals, nothing written when nothing changed, replays, at most 60 decks and 200 slides, three marks at once, not audited, the module switch; staff progress by branch, head office and Super Admin, refused for another branch, without `staff.view` and outside the organization. Rules: nobody reads or writes `trainingProgress` from a browser |
| Repository checks | `npm run lint`, `npm run typecheck`, `npm run secrets:check`, `npm run audit:deps`, `npm run modules:check`, `npm run docs:links`, `npm run test:tools` | lint with the security rules (eslint.config.mjs); every package type-checks; no secret in a committed file, `.env` files included (secretlint, `.secretlintrc.json`); no high or critical advisory in production dependencies unless accepted until a date in `tools/audit-allowlist.json`; module boundaries and docs/MODULES_MAP.md (docs/MODULES.md); no Markdown link to a missing file; the tools' own tests (`tools/test`: module loops, the dependency audit's allow-list and verdict, CI status, test areas, and the deploy guard itself, run on a throwaway git copy through a symlinked path) |

All run in CI (`.github/workflows/ci.yml`) on every pull request and push to `main`. Emulator suites need Java 21.

## Running the checks on your computer

- **Everything GitHub runs:** `npm run ci` (lint, type checks, secrets, dependency audit, generated files, module
  and link checks, every test suite, every build). It takes several minutes and starts the emulators twice.
- **One area while you work on it:** `npm run test:module -- <area>`, e.g. `npm run test:module -- hr`. It runs the
  module check, the type checks of the packages involved and only the test files of that area (functions unit and
  emulator tests, web, site and rules tests, whichever it has). Areas are the backend modules (`core`, `platform`,
  `organization`, `catalogue`, `inventory`, `members`, `billing`, `circulation`, `delivery`, `hr`, `messaging`,
  `site`) plus `console` (the staff app's shell) and `rules`, or any word of a test file's name (`leavePage`); give
  several to run them together. `--list` shows
  which test files each area runs (a test file in no area is reported, so new files get an area);
  `--no-emulator` skips the emulator suites; `--config <file>` passes another `firebase.json` to the emulators (for
  example one with other ports, when another copy of the emulators is already running). The areas are in
  `tools/test-module.mjs`.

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
