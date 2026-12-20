# Stories — agent instructions

Stories is a subscription library platform (members borrow, exchange and reserve books, with pickup or home
delivery) that also runs its branches' staff HRMS. One web app on Firebase: the staff console in `apps/web`
(app.storiesforall.in); the public website in `apps/site` (storiesforall.in); the member area at
storiesforall.in/account, whose code is in `apps/web` too (`src/member`, `src/memberMain.tsx`,
`vite.member.config.ts`; `npm run build:site` builds it into the website's `dist/account`, docs/SITE.md); Cloud
Functions in `functions/` (Node 22, TypeScript), rules in `firebase/`, developer tools in `tools/` (the scripts;
their rules in `tools/lib`, tested by `npm run test:tools`). One Firebase project, India region (docs/DECISIONS.md
D10, D12).

Read first: `README.md`, then `docs/ARCHITECTURE.md`, `docs/BUSINESS_RULES.md`, `docs/DECISIONS.md`, `docs/RBAC.md`,
`docs/API.md`, `docs/MODULES.md` and, for screens, `docs/UI.md`. The area's own page (`docs/HRMS.md`,
`docs/DELIVERY.md`, `docs/CIRCULATION.md`, …) says how it works today.

## Non-negotiables

- **Every change is an action on the server.** Clients only read Firestore, and only what the rules allow (they deny
  every client write except marking one's own notification read). An action is `command()` (changes data) or
  `query()` in `functions/src/core/callable.ts`, added to its domain's `index.ts` (served by the one `api`
  function, D19). Validate input with a strict zod schema; commands take a `requestId` and are replayed, not
  repeated.
- **Actions fail closed (D20).** Every handler tests a right (`actor.require`, `can`, `requireMember`, …) or records
  an ownership decision (`recordDecision`); one that decides nothing is refused. An action open to anyone signed in
  says why (`{ open: '…' }`). A query that writes or calls another service calls `actor.assertDecided()` before the
  first such step. `functions/test/emulator/routesClosed.test.ts` calls every action as someone with no role: give a
  new action's ids or linked fields in its `IDS` / `OVERRIDES` when `sampleInput` can't make them up.
- **Permissions live only in `firebase/rules-src/permissions.json`**; run `npm run gen:rbac`, which writes the
  Firestore rules, the permission maps of the functions and the web app, and `docs/RBAC_TABLE.md` (D29). CI fails
  on stale output. Never `if (role === …)` in code; never edit `firestore.rules` or a `generated/` file by hand.
- **Branch and organization scope:** check the permission at the record's own branch (records without a branch need
  access to all branches); an organization never sees another's data; a member borrows and reserves at their home
  branch (D11).
- **Transactions:** all reads before any write. `recordAudit` inside the same transaction as the change. Audit
  details are kept apart and read only with the record's permission (D22): a new audited action type needs its
  entry in `AUDIT_DETAIL_NEEDS` (`core/audit.ts`). Uniqueness through index documents created in the same
  transaction; numbers through `core/numbering.ts` and `core/counters.ts`, never "highest + 1".
- **Side effects after the commit (D24):** calls to other services (Razorpay, Meta, couriers, Google Books) never run
  inside a transaction. Before it they go in `prepare`; after it in `after`, which must be idempotent, gets only the
  stored result and `AfterContext`, sends notices with `notifyNew` keyed by the `requestId`, and throws `RetryLater`
  for a failure that may pass. The maintenance job finishes what a caller left pending.
- **Secrets (D23):** keys staff save are sealed with `core/secrets.ts` and never returned to a browser (screens learn
  only that one is set). Never commit a secret: `functions/.env.stories-for-all`, `functions/.secret.local`,
  `firebase.*.json` with local ports and service account keys under their usual names (`*-firebase-adminsdk-*.json`,
  `service-account*.json` and the others `.gitignore` lists) stay git-ignored; a key under any other name is yours
  to keep out of the repository. `npm run secrets:check` scans every file git doesn't ignore, `.env` files
  included. `STORIES_SEALING_KEY` is never changed.
- **Money (D25):** whole paise in billing, whole rupees in HR; rounding only through `core/money.ts`.
- **Limits (D21):** member self-service and the website's public actions declare an hourly `limit`.
- **Modules (D27):** the core never imports a domain module and modules don't form loops; `npm run modules:check`
  fails on a new one (`tools/modules-allowlist.json` may only shrink). Share through `core/` or the module that
  owns the data.
- **Screens:** follow `docs/UI.md`. Every word people see is in `apps/web/src/strings/` (or the site's own strings),
  in plain words; labelled controls, real buttons and links, one `<h1>` per page. No raw HTML in the page: lint
  refuses `dangerouslySetInnerHTML` and `innerHTML` except at a site that escapes its input, with a disable comment
  saying why (D26).
- **Code style:** match the surrounding code; comments explain why, not what; no `any`; no regular expression that
  lint calls unsafe (nested quantifiers; rewrite it, don't disable the rule).
- **Tests:** a new action gets emulator tests for: a role that may, one that may not, another branch, a plain-words
  refusal, a replay, a wrong state, the audit entry, and two people at once where that can happen. Never skip,
  delete or weaken a test to get green; re-run a flaky one once and say so.
- **Docs, Help and changelog:** update the `docs/*.md` that describe what you change (and `docs/DECISIONS.md` for a
  new decision, `docs/CONFIGURATION.md` for a new setting). Every change staff will notice updates its Help guide
  (`apps/web/src/help/guides/<guide>.ts`, then `npm run gen:help`; a new page goes in a guide's `routes`;
  docs/HELP.md), which also updates its Training hub deck, and every change staff or members will notice adds
  plain-words lines under today's date in `apps/web/src/admin/changelog.ts`; internal work (tests, CI, tools) does
  neither.

## Checks

`npm run ci` runs everything GitHub runs: `format` (Prettier; `npm run format:fix` fixes it), lint (with the security rules), `typecheck`, `secrets:check`,
`audit:deps`, `gen:rbac -- --check`, `docs:links`, `modules:check`, the generated-file checks (`docs:check`,
`errors:check`, `switches:check`, `help:check`), `test:tools`, the web, site, functions and rules tests, the
builds, and last `smoke` (`npm run smoke -- --no-build`: the whole stack on the emulators, docs/TESTING.md). While working on one area: `npm run test:module -- <area>` (`--list` shows the areas;
`--no-emulator` skips the emulator suites). The emulator suites need Java 21.
Browser checks, not in `ci` (Chromium on the seeded emulators, docs/TESTING.md): `npm run e2e` (flows), `npm run a11y` (axe-core, desktop and phone), `npm run reads` (Firestore reads per page against `tools/browser/read-budgets.json`).

The emulators use the ports in `firebase.json`. If another copy of Stories is already running them on this
computer, don't stop it: copy `firebase.json` to a git-ignored `firebase.<name>.json` with other ports and pass it
with `--config` (`npm run test:module -- hr --config firebase.<name>.json`, or
`npx firebase emulators:exec --config firebase.<name>.json --project demo-stories --only firestore "npx vitest run"`
for the rules tests, or `TMPDIR=/tmp/stories-<name> npm run smoke -- --config firebase.<name>.json` for the smoke test,
whose Storage emulator keeps files under `$TMPDIR`).

A dependency advisory that can't be fixed yet goes in `tools/audit-allowlist.json` with a reason and an expiry at
most 90 days ahead; never longer.

A check in `tools/` runs whenever its script is started: what its tests import goes in `tools/lib`, never behind an
"is this the main module?" test, which a path through a symlink turns into a silent pass.

## Deploying

Never deploy from a branch or a copy with changes. Every deploy from a computer runs `tools/guard-deploy.mjs`
first, which refuses anything but a clean copy of GitHub's `main` whose GitHub tests passed (D28); the owner
publishes the backend with `npm run publish:all` (docs/DEPLOYMENT.md). `STORIES_DEPLOY_FORCE=1` is for the owner in
an emergency, never for an agent.
