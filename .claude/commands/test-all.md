---
description: Full test pass of every StoryMaze module (automated suites + per-role checks), report only
---

# StoryMaze full test pass

Test every StoryMaze module end to end and write a report. **Do not fix anything in this pass**: the report is the
deliverable, so the owner can decide what to fix and in which order. $ARGUMENTS (if an area is given, test only
that area).

Read first, and treat as ground truth: `CLAUDE.md`, `docs/BUSINESS_RULES.md`, `docs/DECISIONS.md`, `docs/RBAC.md`
with `docs/RBAC_TABLE.md`, `docs/UI.md`, `docs/MODULES.md`, `docs/API.md` and the module's own page in `docs/`
(e.g. `docs/HRMS.md`, `docs/DELIVERY.md`, `docs/CIRCULATION.md`).

## 1. Baseline (whole repository)

Run, in order, and record pass or fail with the first error of each failure:

1. `npm run lint`, `npm run typecheck`
2. `npm run gen:rbac -- --check`, `npm run modules:check`, `npm run docs:links`, `npm run secrets:check`,
   `npm run audit:deps`, `npm run test:tools`
3. `npm run test:web`, `npm run test:site`
4. `npm --prefix functions run test:unit`
5. The emulator suites (Java 21): `npm run test:functions` and `npm run test:rules`. If another copy of the
   emulators is already running on this computer, run them with a `firebase.*.json` of other ports instead (see
   CLAUDE.md, Checks).
6. `npm run build` (note every chunk over 300 kB), `npm run build:site`, `npm --prefix functions run build`
7. `npm run smoke -- --no-build` (the whole stack on the emulators, docs/TESTING.md; with `--config` and its own
   `TMPDIR` when another copy of the emulators is running)

If a step cannot run here (no Java, ports taken), say so and carry on with the rest.

## 2. Per area

Areas are those of `npm run test:module -- --list` (one row each in the report): core, platform, organization,
catalogue, inventory, members, billing, circulation, delivery, hr, messaging, site, console, rules, plus the member
area (storymaze.in/account) and the public website.

For each area:

**a. Automated** — `npm run test:module -- <area>`; list which unit, emulator, web, site and rules test files it
runs. An area whose actions have no emulator test is a finding.

**b. Coverage of the "Done" rule** (CLAUDE.md) — for every action of the area (its `index.ts`), check there is a
test for: a role that may, a role that may not, another branch's record refused, a refused entry named in plain
words, a repeat with the same `requestId` answered without a second change, a wrong state change refused, the audit
entry (and its details kept apart), and concurrency where two people can act on one record (copies, reservations,
numbers, money, approvals). List each missing case as `file — action — missing case`.

**c. Roles** — for each ready-made role in `docs/RBAC_TABLE.md` (Super Admin, Branch Owner with chosen branches and
with all branches, Senior Librarian, Librarian, Delivery Person, Website Editor, HR Admin, Finance Admin, Employee)
and for a member: what the role can see and do in this area. Check that the server refuses what the menu hides
(call the action directly in a test, not just the screen), and that private details (Aadhaar, PAN, bank account,
salary, member phone and address, deposits and payments, documents) never reach a role without the permission —
including lists, exports, PDFs, audit details, WhatsApp messages and notifications.

**d. Screens** — open every page, tab and dialog of the area in the emulator with the seed data (`npm run seed`),
at desktop (1440 px), tablet (1024 px) and phone (390 px), light and dark, and with large text and compact density
(Appearance). Check against `docs/UI.md`:

- loading, empty, error and crash states all show and look alike;
- forms: labels, refused entries named at the field, first error focused, double-submit blocked;
- lists: paged on the server, filters, the phone's card layout;
- numbers: money in rupees from paise, dates in India time, no `NaN`, `undefined`, `[object Object]`;
- consistency with the rest of the console: the same buttons (`btn-filled`, `btn-outlined`, `btn-text`,
  `btn-danger`), page header, table, badge and spacing — list every screen that looks different and how;
- speed: time to first content, requests fired on open, duplicate requests, re-renders while typing in a search.

**e. Business rules** — walk the area's main flows in its doc and the state machines in `docs/BUSINESS_RULES.md`;
note any behaviour that differs from the written rule, and any open question the code already decided silently.

## 3. Report

Write `docs/test-reports/<YYYY-MM-DD>-full-pass.md` with:

1. Summary table: area | automated (pass/fail) | missing tests | security | UI consistency | speed | verdict
2. **Must fix** — data leaks, another branch's or organization's data, wrong money, broken flows, failing suites
3. **Should fix** — missing tests, inconsistent screens, slow pages, duplicated code or data
4. **Polish** — wording, spacing, small visual differences
5. What could not be tested and why

Every finding: `area — file:line or page — what happens — what should happen — suggested fix`. Seed data only; never
put real names, phone numbers, Aadhaar, PAN, bank or salary details in the report or in test data. End with the
list of areas ordered by how urgently they need work.
