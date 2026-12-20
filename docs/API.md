# Stories — Cloud Functions API conventions

All app operations are **actions** named `<group>-<name>` (e.g. `branches-create`), implemented in
`functions/src/core/callable.ts`. They are all served by **one function, `api`**, in `asia-south1`
(`functions/src/index.ts`), plus the scheduled jobs listed at the end. The client calls it with
`{ action, ...data }` (`apps/web/src/data/api.ts`). Each Cloud Function is its own Cloud Run service that reserves CPU
and goes to sleep on its own when idle, so one function for everything means any call from any screen keeps the whole
backend awake (the services are listed in docs/DEPLOYMENT.md). Routing doesn't change behaviour: the router
(`core/router.ts`) passes the request to the action's own handler, so every check below applies unchanged; unknown
actions are rejected (`not-found`, "Unknown action.").

- **The seven older routers** (`admin`, `catalogue`, `inventory`, `members`, `billing`, `circulation`, `hr`) still
  serve the actions they always served, **for one release**: browser tabs still open on the older app keep working,
  and so does a web build that reaches people before the backend is deployed (the web falls back to them, with the
  same `requestId`, while `api` is not there yet). Remove them, and the web's fallback, in a later release.
- **`{ action: 'ping' }`** is the router's own: a signed-in caller gets `{ ok: true }`, nothing is written. The
  console and the member area send it when they open and when their tab comes back into view (at most once in
  10 minutes), so the first real action does not wait for the function to start.
- **The CORS preflight is cached for 2 hours** (`Access-Control-Max-Age: 7200`), so a call is one HTTP round trip,
  not two.
- **Module switches** (docs/MODULE_SWITCHES.md): every action belongs to a module (`desk`, `reservations`, `payroll`, …) or
  to core, declared where its domain lists it (`inModule` in `core/modules.ts`). Before the handler runs, the router
  refuses a call to a module that isn't On for the organization or branch the call is about:
  `failed-precondition`/`MODULE_OFF`, with a message naming the module ("Home delivery is switched off at this
  branch."). `branchId: null` is about head office (the organization's own state); a call about the caller's own
  records checks again at their own branch; the Website follows head office's switch. Someone outside the
  organization is refused `FORBIDDEN` instead, never told its switches. The switches are read once per 30 seconds per
  instance; if they can't be read the call is `BUSY`.

## Two kinds of callable

| Kind | Helper | Pipeline |
|---|---|---|
| **Command** (changes data) | `command(name, schema, handler, after?, { prepare?, open?, limit? })` | signed in → zod validation (strict: unknown fields rejected) → with a `limit`, the try is counted (see Limits below) → optional `prepare` (network calls, outside the transaction; skipped on a replay; must decide who is asking, see below) → **one Firestore transaction**: idempotency lookup, read together with the caller's membership of `input.orgId`, while their profile loads (a disabled account is refused, also on a replay) → handler (permission check via `actor.require`, business rules, writes, `recordAudit`) → **the handler must have decided who may call it**, else the transaction is abandoned → store result under `idempotency/{name}:{uid}:{requestId}` → commit → `after` side effects (e.g. claims sync) |
| **Query / idempotent op** | `query(name, schema, handler, { open?, limit? })` | signed in → validation → load the caller (with their membership of `input.orgId`, in the same read; with a `limit`, the try is counted meanwhile, or once they loaded for an organization-wide one) → handler → **the handler must have decided who may call it**, else its answer is withheld (what it already did stays done: a query that writes or changes something elsewhere calls `actor.assertDecided()` before that step, see below) |

- **`requestId`** (UUID, required on commands): the web client generates one per user action (`data/api.ts`
  `command()`); a retry with the same id returns the stored result instead of repeating the change. Records expire
  via Firestore TTL on `expireAt` (30 days). The record keeps a keyed digest of the validated input (`inputHash`, an
  HMAC-SHA-256 with keys sorted, `core/secrets.ts`; inputs carry Aadhaar and bank account numbers and pasted API keys,
  so a plain hash could be tested against guesses): the same id sent with different input is refused
  (`invalid-argument` / `REQUEST_ID_REUSED`) instead of answered with the first result. Records written before
  `inputHash` existed replay as before; records from before it was keyed hold a plain SHA-256, which a replay still
  matches until they expire. A command can narrow what counts
  (`replayKey`): `subscriptions-create` hashes only the sale (organization, member, plan, duration, paid or not), as the
  sale dialog keeps one requestId while the payment method or reference is corrected.
- **`after` must be idempotent.** Until it succeeds the stored record stays `afterPending`; the caller gets
  `aborted`/`AFTER_PENDING` and a retry with the same requestId runs `after` again (the web retries automatically).
  - `after(result, { uid, requestId, orgId })` gets only the stored result and that context (`AfterContext`), never
    the input: the maintenance job may run it later from the record alone. Put what it needs in the result.
  - **The maintenance job finishes it** (`core/afterSteps.ts retryAfterSteps`, every 15 minutes): a record still
    `afterPending` 5 minutes after the commit (`afterDueAt`) is claimed, its try counted (`afterAttempts`), and the
    step run again, up to 6 times, waiting 15 minutes, then 30, 1, 2 and 4 hours. Then it gives up: the record keeps
    `afterError` and `afterGaveUpAt`, and the log has `afterStep: GAVE_UP` at error level. Every command's `after`
    is registered by name as its module loads (domains load on first use; the maintenance job loads every one
    through `everyAction()` in `routes.ts` before it starts); a record whose action no longer has one is given up at
    once.
  - **Records from before the sweep** (`adoptOldRecords`) kept only the action, the caller and the result, so the
    sweep's query can't see them. Each run of the job takes them up once: the requestId from the record's id, the
    organization from the audit entry the command wrote with that requestId, due once its 5 minutes have passed.
    One whose action takes an `orgId` but whose organization can't be found is given up (logged). Steps whose
    result has since grown read what an old result lacks: `payroll-decide` the run's month, `deliveries-cancel` the
    delivery by its courier order.
  - **`throw new RetryLater(why)`** (`core/retry.ts`) when the work failed in a way that may pass and the caller
    need not wait (Razorpay didn't answer about closing a link, a courier cancel, a cover file to delete): the call
    succeeds, `afterError` is saved, and the record is left pending for the maintenance job. Any other error answers
    `AFTER_PENDING` as above.
  - Notices sent from a step use `notifyNew` with `key: requestId` (`core/notify.ts`), so a step run again writes
    only the ones still missing and nobody is told twice.
- **Never call another service inside the transaction** (it re-runs on contention and holds the transaction open):
  use `prepare`, which must check permissions itself before reading anything private.
- **The web client retries** `aborted`, `unavailable`, `deadline-exceeded` and dropped connections with the same
  requestId, and remembers the requestId of a command whose outcome stayed unknown, so a second click replays it.
- **Don't return secrets from a command**: its result is stored in `idempotency/*` for 30 days. Reveal private
  values with a `query` plus `recordAuditNow`.
- **Permissions** are checked against the *authoritative* membership documents inside the transaction, not token
  claims (claims can lag a revocation).
- **Fail closed: every action decides who may call it.** The caller's `Actor` (`core/rbac.ts`) records each check
  that tests a right: `can`, `require`, `canCatalog`, `requireCatalog`, `requireMember` (any active membership of the
  organization), `requireSuperAdmin` and each `has` on the set `permissions` returns, whatever they answered (a `can`
  that said no counts: the handler then acts on the no), a yes from `asSuperAdmin`, and `recordDecision` where the
  decision is ownership rather than a permission (`requireOwner` in `members/me.ts`, `isOwnRecord` in `hr/model.ts`).
  Loading rights is not deciding: `membership` and `permissions` record nothing until something is tested, and the
  website's `rightsOf` (`site/admin.ts`) loads rights that its tests (`isManager`, `requireManager`, `editsBranches`,
  `canEditBranch`, `canWrite` and those built on them) record as they run. Helpers such as `requireFor`, `canFor`,
  `requireSelfOr` and `requireBranch` go through these. A handler that finishes without any is refused with
  `internal`/`NO_ACCESS_CHECK` and an error log line naming the action. For a command that happens inside its
  transaction, before anything is written (no change, no audit entry, no idempotency record, no `after`); each
  attempt of the transaction decides afresh, and a `prepare` step must decide too (what it made is then undone). For
  a query it happens only after the handler returned: the answer is withheld, but what the handler already wrote or
  asked another service to do stays done. So every query that writes or changes something elsewhere calls
  `actor.assertDecided()`, which refuses the same way, after its check and before its first such step:
  `payments-createRequest`, `me-pay`, `payments-checkRequest`, `payments-cancelRequest`, `payments-refund`,
  `payments-checkRefund`, `me-checkPayment`, `books-setCover`, `site-uploadImage`, `deliveries-book`,
  `deliveries-sync`, `attendance-finalize`, `payroll-prepare`, `leave-accrue`, `members-indexList`, the
  `whatsapp-submitTemplate` / `-syncTemplates` / `-sendTest` actions, `email-sendTest`, and the audited reveals and downloads
  (`employees-revealAadhaar`, `employees-revealBank`, `members-revealAadhaar`, `documents-open`, `offers-open`,
  `payslips-download`). A new query of that kind does the same. An action meant for anyone signed in says so, with
  the reason, in its definition (`{ open: '…' }`); these are exactly `copies-availability`, `copies-availabilityMany`
  (counts only), `me-overview`, `me-joinOptions`, `me-join` (member self-service scoped to the caller),
  `users-ensureProfile` (their own profile), `platform-bootstrapSuperAdmin` (the configured email, once) and the
  second sign-in step's `signin-status`, `signin-sendCode`, `signin-verifyCode`, `signin-skip` (the caller's own
  sign-in), plus the router's `ping`. `functions/test/emulator/routesClosed.test.ts` calls every other action as a
  signed-in person with no role and no membership, with made-up input that passes its validation, and fails if any
  answers, if any refuses only because its handler checked nothing, or if any document or stored file changed while
  they tried (it lists the whole database and bucket before and after), bar the count of their own tries at the
  actions with an hourly limit (see Limits: a refused try counts too), which it checks is there for each of those. It
  cannot see calls to other services: the emulators have no gateway, courier or WhatsApp account set up.
- **The second sign-in step** (docs/RBAC.md §4.2): before the handler, the pipeline refuses someone whose roles ask
  for it with `permission-denied`/`SECOND_STEP_REQUIRED` until this sign-in (the ID token's `auth_time`) has passed
  it, decided from the profile it reads anyway. Only the step's own four actions answer before that; they say why in
  their definition (`{ beforeSecondStep: '…' }`), which nothing else may set: `functions/test/unit/routers.test.ts`
  and `routesClosed.test.ts` pin the four, and the latter calls every other action, open ones included, as a Super
  Admin and as an all-branches Branch Owner whose sign-in hasn't passed it, and fails unless each refuses them with
  `SECOND_STEP_REQUIRED` and nothing changed but the count of their tries.
- **Audit**: `recordAudit(tx, …)` writes `orgs/{o}/auditLogs` (or `platformAuditLogs`) in the same transaction, so a
  change can never commit without its audit entry. In an organization, `before`/`after` go to
  `orgs/{o}/auditDetails/{same id}` with the permission needed to read them, decided from the action in
  `core/audit.ts` (`AUDIT_DETAIL_NEEDS`); a new action needs its line there (a unit test checks; docs/RBAC.md §5.1).

## Errors

Domain failures throw `AppError(reason, message?)` (`functions/src/core/errors.ts`), mostly through the `errors`
helpers. Every reason is in one closed list there, `REASONS`: each with its kind (the HTTPS error code it is sent
with: `failed-precondition` for a business rule, `invalid-argument`, `not-found`, …) and a default message in plain
words. The type system holds every thrown reason to that list (`errors.conflict` takes only the business-rule ones), and
a unit test fails if a listed reason is no longer thrown anywhere. The answer carries `details: { reason }`;
`message` is written for end users, `reason` is the stable code to branch on (`FORBIDDEN`, `INVALID_INPUT`,
`NOT_FOUND`, `BRANCH_CODE_TAKEN`, `USER_NOT_FOUND`, `EMAIL_NOT_VERIFIED`, `ALREADY_BOOTSTRAPPED`, …). A new reason
goes into `REASONS`, then `npm run gen:errors` writes the web's copy, `apps/web/src/generated/errors.ts` (as the RBAC
table is generated; `npm run errors:check` in CI fails while it is out of date). The web's `ApiError.reason` is one of
those reasons, or the app's own (`NETWORK`, `SERVER_OUTDATED`, `UNKNOWN`) for a failure no server reason explains.

Input that does not match an action's schema returns `invalid-argument`/`INVALID_INPUT` with **every** problem, not
only the first: `details.issues` lists them, one per field, as `{ path, label, message }`, e.g.
`{ path: "address.postalCode", label: "Address PIN code", message: "Must be a 6-digit PIN code." }` (`core/issues.ts` maps zod's
issues: `path` is the input path, dots between parts and list positions from 0; `label` the field's name for people,
list items counted from 1, "Option 2 price"; `message` a plain sentence). The message sums them up ("Please correct 3
fields. Name: …"). A handler's own check of one field says which (`errors.invalid(message, 'phone')`,
`errors.conflict('DUPLICATE_PHONE', message, 'phone')`), so the same `issues` carry it. The web shows each at its
field (`apps/web/src/shared/formIssues.tsx`: a form gives its fields a `name` that is their input path; a control
that is not a field, such as a picker or a list of rows, shows its problem with `<IssueAt name value>`) and says the
rest above the buttons. A problem goes once its field changes, with those of the lists the field is in and of the
field's own parts (a list's positions may have moved). A status change its record's state machine doesn't declare
(docs/STATE_MACHINES.md) returns `failed-precondition`/`INVALID_TRANSITION` with a plain message (e.g. "Copy C-0042
is retired and can't become available."); most commands check the status first and give a reason of their own
(`NOT_PENDING`, `TRANSFER_STATE`…), so this is the reason when nothing else caught it (e.g. `members-setStatus` to
the status the membership already has). Firestore contention or
overload returns `aborted`/`BUSY` (retryable). An hourly limit used up returns `resource-exhausted`/`RATE_LIMITED`, "Too many tries. Please wait a
while and try again." (not retried by the web; see Limits). The web shows that message only when the error carries
the server's reason: the same code without one is the platform shedding load (a 429, "resource-exhausted"), shown as
the generic message. A call to a module switched off (or Coming soon) where it applies returns
`failed-precondition`/`MODULE_OFF` with a message naming the module (docs/MODULE_SWITCHES.md §4). Unexpected errors are logged server-side and returned
as a generic "Something went wrong" (`INTERNAL`) — internals never reach the client. An action whose handler checked nothing returns the same generic message with the reason
`NO_ACCESS_CHECK` (a bug in that action; its log line says `refused, the handler made no permission or ownership
check`, with `security: true`).

## Limits

Sign-up is open, so anyone with an account can call the member self-service actions. Each of them has an hourly limit
per caller (their uid), declared on the action (`limit: { perUser, perOrg?, orgCounts? }` on `command` / `query`, the
values in `functions/src/members/limits.ts`, `ME_LIMITS`), and sign-up also one per library for everyone together:

| Action | Tries per caller per hour | Also |
|---|---|---|
| `me-overview` | 240 | |
| `me-joinOptions` | 60 | |
| `me-join` | 10 | 300 per hour per library (`orgId`), all callers with a verified email together |
| `me-addChild` | 10 | at most 8 open children per account, across every library it belongs to, however they were added (`TOO_MANY_CHILDREN`; closed ones don't count; staff can register more) |
| `me-subscribe`, `me-upgradeQuote`, `me-upgrade`, `me-cancelPending` | 30 each | |
| `me-pay` | 20 | each opens (or reuses) a Razorpay payment page |
| `me-checkPayment` | 60 | each asks Razorpay |
| `me-reserve`, `me-cancelReservation` | 30 each | |
| `me-requestDelivery`, `me-cancelDelivery` | 20 each | |
| `me-feedback` | 120 | |
| `me-feedbackAnswer` | 20 | one answer per form and member (`ALREADY_ANSWERED`) |
| `me-referral` | 60 | the first call makes the member's referral code (docs/ENQUIRIES.md §5) |
| `me-searchAddress`, `me-placeAddress` | 120, 40 | each asks Google Maps (docs/DELIVERY.md §8) |
| `me-handoverCode` | 60 | the 4-digit code for a visit on its way (docs/DELIVERY.md §9) |
| `me-letters`, `me-letterPdf` | 120, 60 | the member's letters and certificates (docs/MEMBER_LETTERS.md §6) |
| `me-albums`, `me-album` | 120 each | event photo albums; opening one gives a 3-hour pass to its photos (docs/ALBUMS.md §4; 2026-12-19) |
| `me-photoConsent` | 20 | the member's answer about photos (docs/ALBUMS.md §3; 2026-12-19) |
| `me-shopItems`, `me-shopOrders` | 120 each | the shop's items and the member's orders (docs/SHOP.md; 2026-12-19) |
| `me-shopOrder`, `me-shopPay`, `me-shopCancel` | 20 each | at most 3 orders waiting for payment (`TOO_MANY_OPEN_ORDERS`); paying opens a Razorpay page and holds the items (2026-12-19) |
| `me-shopCheck` | 60 | each may ask Razorpay (2026-12-19) |

The second sign-in step's actions have limits of their own (`SIGNIN_LIMITS`, `functions/src/platform/secondStep.ts`):
`signin-sendCode` 10, `signin-verifyCode` 20, `signin-skip` 20 per person per hour (docs/RBAC.md §4.2).

Importing from an old system and inviting by email have them too (docs/IMPORT.md, docs/RBAC.md §4.3), per person per
hour: `imports-create` 30, `imports-addRows` 1,000 (a file of 20,000 rows is 100 calls), `imports-check` 60,
`imports-run` 60, `imports-rollback` 30, `imports-cancel` 60, `imports-stop` 30; `invites-create` 60, `invites-createOwner` 30,
`invites-resend` 60, `invites-accept` 20.

Staff calls that reach Google Maps have them as well (`SEARCH_LIMITS`, `functions/src/delivery/maps.ts`), per person
per hour: `deliveries-searchAddress` 300, `deliveries-placeAddress` 120, `deliveries-planRun` 30 (docs/DELIVERY.md §8).

Showing a password from the vault has one: `vault-show` 30 per person per hour (`SHOWS_PER_HOUR`,
`functions/src/vault/model.ts`; docs/VAULT.md §3).

- **How it counts** (`functions/src/core/limits.ts`): one counter per action, key (`uid` or `orgId`) and clock hour
  (UTC), `rateLimits/{action}:uid:{uid}@{YYYY-MM-DDTHH}` (or `:org:{orgId}`), deleted by a TTL policy on `expireAt`
  an hour after its hour ends. Clients can neither read nor write them.
- **Every try counts, refused ones too**, before the handler runs, in a transaction of its own: a count kept only with
  a change that commits would let refused tries through without end, and those are the ones that probe (`me-join`
  answers `DUPLICATE_PHONE` / `DUPLICATE_AADHAAR`, so the library-wide cap stops many new accounts from testing
  number after number). Being its own transaction, a burst of calls at the same moment can't slip past a counter
  they all read before any had written. The count runs alongside the caller's profile load (and, for a command, the
  idempotency read), so it adds about one round trip; an organization-wide limit waits for the profile (below), one
  round trip more.
- **Once a limit is used up** the call is refused before its handler (`resource-exhausted`/`RATE_LIMITED`) and
  nothing is written, not even to the counters. A retry of a command that already went through (same `requestId`)
  still gets its stored answer; it counts as a try while there is room.
- A try the handler refuses (a number already registered, say) still counts, against the caller and, for `me-join`,
  the library. The library-wide cap is shared: when it is reached, self sign-up at that library pauses for everyone
  until the hour turns (staff can still register people at the branch). A log line (`hourly limit reached: <key>`,
  warning) marks each counter the moment it fills.
- **A shared cap counts only callers who could learn something**: an organization-wide limit is counted once the
  caller's profile has loaded (a disabled account is refused and counted nowhere), and only for callers its
  `orgCounts` names. For `me-join` that is a verified sign-in email, the first thing sign-up checks: accounts cost
  nothing to make, so a cap that unverified ones could fill would close sign-up at a library for everyone without
  protecting a single number. Their tries still count against themselves, and once the library's cap is reached they
  are still told to verify their email. A verified account already in the library counts too: it could as well use
  its tries on numbers that are registered, so leaving it out would not make the cap harder to fill.
- The website's public forms and taps, its feedback page (`/api/feedback`) and its referral page (`/api/refer`: 10 per
  visitor, 30 per link, 300 for everyone together) have their own hourly limits on the same counters (docs/SITE.md,
  docs/FEEDBACK.md, docs/ENQUIRIES.md §5). So does the check of a member letter or certificate (`/api/verify`, `VERIFY_LIMITS` in
`functions/src/memberLetters/verify.ts`): 30 per visitor and 3,000 for everyone together per hour (docs/MEMBER_LETTERS.md
§5). So does its offer page (`/api/offer`, `OFFER_LINK_LIMITS` in
  `functions/src/hr/offerPublic.ts`): 30 tries per visitor and 600 for everyone together per hour, every try
  counted, a wrong code too (docs/HRMS.md §12). Meta's lead webhook has none: its gate is the app secret's signature
  (docs/ENQUIRIES.md §7).

## Logs

Every call writes one structured line (`fn`, `uid`, `orgId`, `requestId`, `phase`, `ms`, `replayed`); domain errors
are logged at info level with their `reason`, unexpected ones at error level with the stack. Inputs are never
logged. Scheduled jobs log one summary per run (`job`, `processed`, `changed`, `failed`, `complete`) and one error
line per failed document (`path`). Useful Cloud Logging filters: `jsonPayload.fn="copies-receive"`,
`severity>=WARNING AND jsonPayload.job:*`.

Every call through a deployed function (an action through `api` or an older router, `ping`, a webhook, the
website's endpoints, a sender, a scheduled job) also writes one speed line: `"<name>: <ms> ms, <reads> reads"` with
`perf: true`, `call`, `ms`, `reads` (documents read, as Firestore bills them) and `outcome` (`ok`, `refused`: a reason
the caller is told, `failed`). Filter: `jsonPayload.perf=true AND jsonPayload.ms>2000`. The same figures are added up
per day for Master control → Speed (`platform-speed`; docs/ARCHITECTURE.md §5, Speed figures). The first load of a
domain on an instance, when it takes over 250 ms, has a line of its own (`loadMs`).

## Phase 0 callables

| Name | Permission | Input (besides `requestId`) |
|---|---|---|
| `users-ensureProfile` | signed in | — (query) |
| `platform-bootstrapSuperAdmin` | configured owner email, verified, once | — |
| `platform-speed` (query) | Super Admin | `days`: 1, 7 (default) or 30. Returns `from`, `to` (India dates), `slowMs` and `calls`: per action, job, webhook or sender, `calls`, `avgMs`, `maxMs`, `avgReads`, `maxReads`, `reads` (all its calls), `slow`, `refused`, `failed`; the most time spent first (Master control → Speed) |
| `platform-leftoverFiles` (query) | Super Admin | `area` (`cover`, `siteImage`, `cv`, `hrFile`, `employeePhoto`, `logo`), `pageToken` (`null` for the first page). One page (at most 1,000 files) of the area's folder: `leftovers` (`path`, `size`, `created`, `area`, `why`: `RECORD_GONE`, `NOT_USED` or `UNKNOWN_NAME`), the counts of the page's other files (`inUse`, `tooNew`, `outside`), `next` (the next page's token or `null`). Changes nothing; files less than two days old are left out (docs/ARCHITECTURE.md §5, Stored files) |
| `platform-deleteLeftoverFiles` | Super Admin | `paths`: 1–300 stored paths, each once. Each is looked at again in the transaction; only those still owned by nothing are deleted, after the commit (retried). Returns `deleted` (paths), `bytes`, `kept` (`inUse`, `tooNew`, `outside`: not in the register's folders, `missing`: already gone). Audited in the platform log as `files.leftovers.delete` |
| `signin-status` (query) | signed in; about their own sign-in; answers before the second sign-in step | — Returns `needed` (their roles ask for the step), `done` (this sign-in passed, or needn't), `emailReady` (to those who need the step and to Super Admins; else `null`), `code` (`sentTo` masked, `resendAt`, `expiresAt` in ms, `triesLeft`) or `null` (docs/RBAC.md §4.2) |
| `signin-sendCode` (query) | same; 10 per hour | — Emails a new 6-digit code for this sign-in to the profile's address: `{ state: 'sent', sentTo, resendAt, expiresAt, triesLeft }`, or `{ state: 'done' }` (nothing to do), `{ state: 'off' }` (email not set up). A query on purpose: the code exists only in the call's memory, and the person must hear at once if the email failed (`EMAIL_ERROR`; the code is taken back and logged as not sent; `signin.codeSent` is written only once the email service has taken it). `CODE_TOO_SOON` within a minute of the last, `NO_EMAIL_ADDRESS` |
| `signin-verifyCode` | same; 20 per hour | `code` (6 digits). `{ done: true }` (the sign-in is recorded as passed, the token's `s2at` updated before the answer), or `{ done: false, triesLeft }` for a wrong code (answered, not refused, so the try is stored); `NO_CODE`, `CODE_EXPIRED`, `CODE_TRIES_USED` (after 5) |
| `signin-skip` | same; 20 per hour | — While email is not set up: records the sign-in as passed (`{ done: true }`); `SECOND_STEP_ON` once it is |
| `orgs-create` / `orgs-update` | Super Admin | `name, type` / `orgId, name?, status?` |
| `orgs-setBranding` | `config.manage` with all branches | `orgId, shortName` (`''` = none, ≤ 24 characters), `color` (`#rrggbb` or `null` for Stories' own) (docs/CONFIGURATION.md §Branding) |
| `orgs-setLogo` | `config.manage` with all branches | `orgId, image` (base64 PNG or JPEG, ≤ 500 KB, checked by its first bytes; `null` removes it). Returns `logoUrl`; the replaced file is deleted after the commit |
| `config-libraryRules` (query) / `config-setLibraryRules` | `config.manage` with all branches | `orgId` / `orgId, reservationHoldHours, makerCheckerThresholdMinor`. The query returns `rules`, `defaults` and each branch's own (`branches`) |
| `config-setBranchLibraryRules` | `config.manage` (at the branch; all branches in practice) | `orgId, branchId, reservationHoldHours` (1–336 or `null`), `makerCheckerThresholdMinor` (paise or `null`); `null` = use the organization's (docs/DECISIONS.md D31) |
| `branches-create` | `branches.manage` | `orgId, code, name, stateCode` (or `null`), `address, contact, operatingHours, weeklyOffs` |
| `branches-update` / `branches-archive` | `branches.manage` (at branch) | `orgId, branchId, …` (a new state, chosen or named in the address, marks the branch's draft payroll runs stale; refused with `RUN_LOCKED` while one of them is submitted) / `orgId, branchId, reason` (refused with `BRANCH_HAS_OPEN_WORK`, naming what is left, while the branch still has open work: D43) |
| `branches-openWork` (query) | `branches.manage` (at branch) | `orgId, branchId` → `open` (counts of active or unpaid subscriptions, books on loan, deposits held, copies at the branch, open deliveries, transfers out and in, staff still working there, unpaid payment links, cancelled payment links Razorpay hasn't closed yet, refunds waiting for approval, Razorpay refunds still on their way) and `clear`; the console lists them with links before the archive is confirmed |
| `departments-create` / `-rename` / `-archive` | `departments.manage` | `orgId, name, branchId?` / `…departmentId, name` / `…departmentId, reason` |
| `orgs-setNumbering` | `branches.manage` across all branches | `orgId, employee, headOfficeCode` (head-office employee ID pattern and the code `{BRANCH}` stands for; `''` = default / HO) |
| `branches-setNumbering` | `branches.manage` (at branch) | `orgId, branchId, copy, member, location, employee` (patterns, `''` = default; see NUMBERING.md) |
| `staff-setRoles` | `staff.manageRoles` (checked before the email is looked up, so no one else learns whether it has an account) + grant rules (RBAC.md §4.1) | `orgId, email, roles[], branchIds[], employeeId?` (blank = keep or auto-number; the web no longer sends it: IDs are set on the employee record) |
| `staff-revoke` | same | `orgId, uid, reason` |
| `invites-create` | as `staff-setRoles` (the grant rules apply to the roles and branches invited to); email must be on (`INVITE_EMAIL_OFF`) | `orgId, name, email, roles[], customRoles[], branchIds[]` → `inviteId`. `ALREADY_STAFF` (they have roles here), `INVITE_PENDING` (one is waiting). The email with the link goes after the commit (docs/RBAC.md §4.3) |
| `invites-createOwner` | Super Admin; email set up | `orgName, name, email` → `inviteId`: a new franchise owner, whose organization is made when they accept |
| `invites-resend` / `invites-cancel` | as for making it | `inviteId`: a new link for 7 more days (the old one stops working) / the link stops working |
| `invites-accept` | the person invited: a valid link, signed in with the address it was sent to (verified) | `inviteId, token` → `orgId, orgName`. `INVITE_NOT_FOUND` (a wrong or replaced link), `INVITE_EXPIRED`, `INVITE_USED`, `INVITE_CANCELLED`, `INVITE_OTHER_EMAIL`, `INVITE_LAPSED` (whoever sent it can no longer give those roles), `NO_PROFILE` |
| `invites-list` (query) / `invites-owners` (query) | `staff.manageRoles` / Super Admin | `orgId` / — → the invitations, newest first (to someone with some branches only, those to their branches) |
| `imports-*` | `records.import` with all branches; see docs/IMPORT.md §7 | Importing from an old system: `imports-create` (`orgId, kind, fileName, rowCount, lastRow, keepNumbers`), `-addRows` (`rows`: up to 200 `{ n, cells }`), `-check`, `-run`, `-rollback` (`reason`), `-cancel`, `-stop` (`reason`; a Super Admin only), audited `import.*` (and each record `member.import`, `subscription.import`, `deposit.import`, `loan.import`, their `…importUndone`); `-list`, `-get`, `-rows` (queries) |
| `insights-*`, `summary-*` | see docs/INSIGHTS.md §9 | Branches side by side, branch targets (`insights-setTargets`, audited `config.targets`), the overviews, the monthly report; the daily summary (`summary-today`, `-read` (audited `summary.read`), `-snooze`, `-reads`) |
| `training-mine` (query) / `training-seen` | a member of the organization's staff, for their own progress only | `orgId` / `orgId, requestId, deck, slides: [{ id, hash }]` (1–100; only what changed is written; not audited, D38). Returns the marks per deck, slide id → the hash it had when seen (docs/HELP.md §5) |
| `training-team` (query) | `staff.view` at the branch (`branchId: null`: at every branch, listing those with every branch) | `orgId, branchId` → each person's name, roles, permissions and marks, the caller left out |
| `feedback-*` | see docs/FEEDBACK.md §6 | Feedback forms (`feedback-saveForm`, `-publish`, `-close`, audited `feedback.*`), the list, a form's results and its answers for export; members: `me-feedback`, `me-feedbackAnswer` (hourly limits, see Limits); the website's page: `GET`/`POST /api/feedback` (docs/FEEDBACK.md §4) |
| `reviews-*` | see docs/REVIEWS.md §5 | Weekly branch reviews (`reviews-start`, `-refreshFigures`, `-save`, `-close`, `-reopen`) and their action points (`reviews-addAction`, `-updateAction`, `-setActionDone`), audited `review.*`; `reviews-list`, `reviews-get` (queries) |
| `enquiries-*` | see docs/ENQUIRIES.md §9 | Enquiries per branch (`enquiries-create`, `-update`, `-setStatus`, audited `enquiry.*`), follow-ups (`-addFollowUp`, `-doneFollowUp`) and the day's list (`-due`), making them members (`-convert`, `-linkMember`, `-unlinkMember`), the website's enquiries (`-fromWebsite`), the overview, the settings (`config.manage`, audited `config.enquiries*`) and Facebook lead forms (Super Admin, `-meta*`); members: `me-referral` (hourly limit, see Limits) |
| `cash-*` | see docs/CASHBOOK.md §8 | The branch cash book: the day (`cash-book`), other cash in and out (`cash-record`) and corrections (`cash-correct`), petty cash (`cash-topUpPetty`, `-spendPetty` with its receipt, `-receipt`), handovers to the accountant (`cash-handOver`, `-receiveHandover`, `-returnHandover`, `-withdrawHandover`, `-handovers`, `-receivers`), closing the day (`cash-closeDay`, `-closes`) and the reports (`cash-month`, `-overview`); audited `cash.*`. Cash payments taken at the counter are entered by `subscriptions-create`, `payments-recordOffline`, `payments-refund`, `deposits-refund` and `deliveries-recordFee` themselves; a delivery fee taken in cash at the door (`deliveries-report`) is held with the rider and entered when it is handed in (`deliveries-feesWithRiders`, query, `cash.view`; `deliveries-handInFees`, `branchId, deliveryIds`, `cash.manage` at the branch, audited `cash.deliveryFees`) (docs/CASHBOOK.md §2) |
| `expenses-*` | see docs/EXPENSES.md §8 | Expenses and vendor bills (`expenses-save` with the bill and `submit`, `-withdraw`), deciding them by amount (`-approve`, `-reject`; never one's own), paying them (`-pay`: petty cash or bank), the lists (`-list`, `-toApprove`, `-get`, `-file`, `-form`), the bills due (`-due`), the month's report (`-report`) and the settings (`config.manage`, audited `config.expenses*`); audited `expense.*` |
| `vendors-*`, `purchasing-*` | see docs/PURCHASING.md §10 | Vendors (`vendors-save`, `-setStatus`, `purchasing.manage` for all branches, audited `vendor.*`; `-list`, `-get`), purchase orders (`purchasing-save` with `submit`, `-withdraw`, `-approve` and `-sendBack` by amount, never one's own, `-cancel`, `-close`), the PDF and sending it (`-pdf`, `-send` by email after the commit or by hand), other items received (`-receiveItems`), vendor bills (`-saveBill`, `-payBill`, `-cancelBill`, `-bills`), the lists (`-list`, `-toApprove`, `-get`, `-receivable`), the reports (`-report`) and the settings (`config.manage`, audited `config.purchasing`); audited `purchase.*` |
| `albums-*` | see docs/ALBUMS.md §6 | Event photo albums (2026-12-19): the branch's list and one album with a pass to its photos (`albums-list`, `-get`), making and changing one (`-save`), photos added, changed and removed (`-addPhoto` with the photo and its small copy as base64, `-updatePhoto` with caption and members tagged, `-removePhoto`), the consent check (`-consent`), publishing to the branch or chosen plans (`-publish`, with `confirmNoConsent` when a member tagged said no), taking back (`-unpublish`) and deleting (`-delete`, reason), the archive setting (`-settings`, `-saveSettings`), a member's answer recorded by staff (`-setConsent`); audited `album.*`, `member.photoConsent`. Members: `me-albums`, `me-album`, `me-photoConsent` (hourly limits, see Limits) |
| `stock-*` | see docs/STOCK.md §5 | Stock (2026-12-19): the item list (`stock-items`, `-saveItem`, `stock.items` for all branches), the branch's balances and low list (`-levels`, `-low`, `-setLevel`), moves (`-moves`), receiving (`-receive`, with a purchase order's id), using and writing off (`-adjust`: USED or WRITTEN_OFF with a reason), transfers (`-transfer`, `-receiveTransfer`, `-cancelTransfer`, `-transfers`) and counts (`-count`, `-counts`); going below nothing needs `shortReason` and `stock.writeOff` (`STOCK_SHORT`); audited `stock.*` |
| `shop-*` | see docs/SHOP.md §6 | Shop orders (2026-12-19): the branch's orders (`shop-orders`, `-order`; `shop.sell` or `shop.cancel`), a counter sale (`-sell`: member, lines, method, reference, `handNow`), ready to collect (`-ready`), on the next home delivery (`-addToDelivery`, written on the visit for packing and the rider's report, docs/DELIVERY.md §10), handed over (`-handOver`), cancelled (`-cancel`, reason; a paid order needs `shop.cancel`, and its items go back; neither while its visit is out, `ON_DELIVERY`) and marked refunded (`-markRefunded`); audited `shop.*`. Members: `me-shopItems`, `me-shopOrders`, `me-shopOrder`, `me-shopPay` (a Razorpay link; holds the items, or `SOLD_OUT`), `me-shopCheck`, `me-shopCancel` (hourly limits, see Limits) |
| `incidents-*` | see docs/INCIDENTS.md §6 | The incident register (2026-12-20): recording one at a branch (`incidents-record`, `incidents.record`), changing it, giving it to someone, restricting it, closing with an outcome and opening again (`-update`, `-assign`, `-restrict`, `-close`, `-reopen`), the branch's list, the caller's own (`-list`, `-mine`), one incident with its files (`-get`, audited each opening), follow-up actions (`-addAction`, `-setActionDone`, `-removeAction`), photos and files (`-addFile`, `-removeFile`, `-file`, audited) and the report per branch and kind (`-report`) |
| `vault-*` | see docs/VAULT.md §6 | The password vault (2026-12-20): entries at a branch (`vault-list`: all for `vault.manage`, else those shared with the caller; never a value), adding and changing one (`-save`, `vault.manage`; returns only its id), `-archive`, `-restore`, who may be chosen (`-choices`), who looked (`-report`), and one password shown to someone it is shared with (`-show`, 30 an hour, after the second sign-in step where asked, recorded; D82) |
| `printkit-*` | see docs/PRINT_KIT.md §5 | The print and brand kit (2026-12-20): the kit (`printkit-list`, `printkit.use` or head office), head office's items and versions (`-save`, `-addVersion`, `-archive`, `-restore`, `-versions`; `printkit.manage` in the corporate organization, platform audit), downloading the current file (`-download`) and filling one in with a branch's details (`-fill`, `printkit.use` at the branch); both counted |
| `payments-receipt`, `invoices-*`, `discounts-*`, `subscriptions-quote`, `me-receipt`, `me-invoice` | see docs/INVOICES.md | A payment's receipt as a PDF (`payments-receipt`, `payments.view` at its branch; the member's own `me-receipt`, 60 an hour); the GST settings (`invoices-settings`, `-saveSettings`, `-saveBranch`, `invoices.configure` for all branches, audited `config.invoices*`), the month's tax invoices and credit notes (`invoices-list`), one as a PDF (`invoices-pdf`, `invoices.view` at its branch; the member's own `me-invoice`, 60 an hour), the monthly GST summary (`invoices-summary`, `invoices.view` for all branches); member discounts (`discounts-list`, `-save`, `-setStatus`, `-saveSettings`, `discounts.manage` for all branches, audited `discount.*`, `config.discounts`; `-toApprove`, `-decide` with `discounts.approve` at the plan's branch, never one's own; `-report`); what a sale comes to with a discount and GST on top (`subscriptions-quote`); `subscriptions-create` takes an optional `discountId` |
| `modules-set` | Super Admin | `orgId, branchId (null: the organization), states: { <module>: 'ON' \| 'COMING_SOON' \| 'OFF' \| null }` (null clears; only changes are written, audited as `config.modules`; the Website only for head office as a whole, copied to `config/modules`; Policy circulars only for the organization as a whole, never a branch; docs/MODULE_SWITCHES.md §3) |

## Phase 1 callables

| Group | Callables | Permission |
|---|---|---|
| Catalogue | `books-create/update/archive/restore/delete/setNumbering/setCover`, `books-bulkCreate` (`items`: 1–25 looked-up titles; returns `created` and `skipped`) (`bookId, image` base64 or `null`, or `imageUrl` from a lookup), `books-create` takes authors and the publisher by id (`authorIds`, `publisherId`) and/or by name (`newAuthors`: up to 5 names, `newPublisher`: a name or `null`; matched to the active author or publisher of that name, else added in the same transaction; 1–5 authors in all, one publisher at most; `books-update` takes ids only), `books-lookup` (query: `q` title or ISBN, optional `exact: true` = "only this ISBN": answered as soon as Google Books has it; each candidate has `ageGroup`, a guess or `null`; `sources` entries are `{ source, ok }`, or `{ source, ok: null, skipped: true }` for a source not waited for), `books-usage` (query: `bookId`), `authors-`, `publishers-`, `categories-` `create/rename/archive` | `books.create` (OWN, SLIB, LIB) for `books-create`, `books-bulkCreate`, `books-lookup`, `*-create` and a first cover; `books.edit` (OWN with all branches) for the rest; in a corporate org (or Super Admin) |
| Inventory | `copies-acquire/relocate/recordCondition/inspect/repair/found`, `locations-create/archive` | `copies.manage` at the copy's branch |
| | `copies-receive` (`branchId, locationId, condition, items`: 1–25 of `{bookId}` or `{book}` (a looked-up or typed title) with `quantity`, `acquisitionCostMinor` and, against a purchase order, `poLineId`; ≤ 100 copies; `purchaseOrderId`, `excessReason`: docs/PURCHASING.md §5) | `copies.manage` at the branch; `books.create` too when a title is new; `purchasing.view` there with an order (the Purchasing module On) |
| | `copies-shelve` (`branchId, locationId, copyIds`: 1–100; returns `shelved`, `unchanged`) — puts copies at the branch on one shelf | `copies.manage` at the branch |
| | `copies-inspectMany` (`branchId, copyIds`: 1–50; returns `passed` copy ids and `skipped` codes) — passes the inspection of many returned copies, each kept in the condition on record; a copy no longer under inspection is skipped | `copies.manage` at the branch |
| | `copies-markLost/retire` | `copies.writeOff` |
| | `copies-deletePlan` (query: `copyId`; changes nothing), `copies-delete` (`copyId, confirm` (the copy's code, typed), `reason`) — a copy added by mistake; see Deleting a record below | `records.delete` (Super Admin) |
| | `copies-availability` (query) | any signed-in user |
| | `copies-availabilityMany` (query) — per-branch counts for up to 60 titles (catalogue search; the Reservations waiting list, to show which other branch has a title on its shelf) | any signed-in user |
| | `copies-locate` (query) — which branch holds a copy, by barcode or code | `books.view` in the org (any branch) |
| WhatsApp | `whatsapp-overview` (`secretsUnreadable` when a saved token or secret can no longer be read), `whatsapp-saveConnection` (`phoneNumberId, wabaId, accessToken` write-only, `appSecret`, `language`, `enabled`), `whatsapp-saveTemplate` (`event, enabled, name, language, body`), `whatsapp-addTemplates` (`events[]`: adds the ones the branch lacks with the default wording, switched off; returns `{ added }`), `whatsapp-switchTemplates` (`events[], enabled`: only templates the branch has; returns `{ switched }`), `whatsapp-removeTemplate` (`event`), `whatsapp-submitTemplate` (`event`), `whatsapp-syncTemplates`, `whatsapp-sendTest` (`to`, `event` or null for hello_world), `whatsapp-log` — see [WHATSAPP.md](WHATSAPP.md) | `messaging.manage` at the branch (OWN, SLIB) |
| Email | `email-settings` (query: the sender, `hasApiKey`, `keyUnreadable`, `provider` zeptomail or log; never the key), `email-saveSettings` (`enabled, fromName, fromAddress, host, apiKey` write-only: empty keeps the saved one; switching on needs a key), `email-sendTest` (query: `to` or null for the caller's own address; `EMAIL_NOT_CONFIGURED`, `EMAIL_ERROR`) — see [EMAIL.md](EMAIL.md) §1 | Super Admin |
| Notifications | `notifications-overview` (query: every notification with its channels' standards, the organization's and branches' choices, email wording and values, and whether email can go out), `notifications-set` (`branchId` or null, `events: { [event]: { inApp, whatsapp, email: true/false/null, subject, body: text/null } }`: only what is sent changes; null goes back to the organization's or the standard; wording only without a branch; returns `{ changed }`), `notifications-emailLog` (query: the latest emails) — see [EMAIL.md](EMAIL.md) §2 | `config.manage` with all branches (also for `notifications-set` with a branch: an organization-wide permission) |
| Members | `members-register/update/setStatus` (optional `aadhaar`: 12 digits; empty keeps the one on file; `members-update` audits the email before and after, and a changed email unlinks an account signed in with another one), `members-revealAadhaar` (query, audited with `recordAuditNow`; takes an optional `requestId`, only audited) | `members.manage` at the home branch |
| | `members-deletePlan` (query: `memberId`; changes nothing), `members-delete` (`memberId, confirm` (the member's number, typed), `reason`) — a member added by mistake; see Deleting a record below | `records.delete` (Super Admin) |
| | `members-addNote` (`memberId, text` 2–2,000 characters, `corrects?`: the id of the note it corrects), `members-editNote` (`memberId, noteId, text`), `members-removeNote` (`memberId, noteId`) — notes on the member's record (docs/LIBRARY.md §Members); changing or removing is for the author only, within 15 minutes (`NOTE_LOCKED` after; a note someone corrected can't be removed); audited `member.note.*` | `members.view` at the home branch |
| | `members-indexList` (query; `branchId`; returns `updated`) — one-time fill of plan and renewal date for a branch's older members; answers 0 once the branch is flagged `memberListIndexedAt` | `members.view` at the branch |
| Records | `records-index` (query: `branchId`, or `null` for head office's employees; returns `members`, `employees`: how many records changed) — one-time fill of the birthday and missing-details fields (`birthMD`, `missingDetails`) of a branch's older members (for those who see them) and employees (likewise), asked by the Birthdays and Missing details pages and the Dashboard; answers 0 once the branch is marked in `config/detailsIndex` (not marked while a write failed, other than a record changed meanwhile); the morning job `birthdayWishes` does the same for every branch and head office where either module is on; not audited (it changes no detail) — docs/LIBRARY.md §Members, D45 | `members.view` at the branch, or `employees.view` there (head office: org-wide); either or both |
| | `records-setNeeds` (`members`: the member details needed, any of `phone, email, dob, address, guardian, aadhaar`, kept in that order; audited `config.details`) | `config.manage` |
| Plans | `plans-create/update/archive` (`options[]`: 1–4 of `{duration, priceMinor}`; `discount`: `{type AMOUNT|PERCENT, value, from, to, durations[], label}` or null; see SUBSCRIPTIONS.md) | `plans.manage` |
| Subscriptions | `subscriptions-create/cancelPending` (`duration`: the billing option; optional when the plan has one). `subscriptions-create` also takes an optional `payment: {method, amountMinor, reference}` (staff only; `me-subscribe` refuses it): the plan is sold and the counter payment recorded in one step, and the result adds `paymentId, startAt, endAt` | `subscriptions.manage`; with `payment` also `payments.recordOffline`, both at the member's branch |
| | `subscriptions-rewards` (query: `memberId`; returns `count`, `discountMinor` and `bonusDays` of the member's waiting referral rewards, so the sale dialog's total takes them off; docs/ENQUIRIES.md §5) | `subscriptions.manage` at the member's home branch |
| | `subscriptions-upgradeQuote` (query: `memberId`; returns `current` with `termDays`, `unusedDays`, `creditMinor`, and `options` with fee, deposit, total and new dates, or `blocked`), `subscriptions-upgrade` (`memberId, planId, duration`) — pro-rated mid-term upgrade; members: `me-upgradeQuote`, `me-upgrade` | `subscriptions.manage` at the member's branch; members for their own or their wards' memberships |
| Payments | `payments-recordOffline` (also cancels the subscription's open links and QR codes; returns `cancelledRequestIds`) | `payments.recordOffline` |
| | `payments-createRequest` (`subscriptionId, channel: LINK\|QR, requestId`; the request made by an earlier call with the same `requestId` is returned only after the permission check, and a `requestId` already used for another subscription is refused, `REQUEST_ID_REUSED`; `me-pay` the same), `payments-cancelRequest` | `payments.recordOffline` at the subscription's branch |
| | `payments-checkRequest` (query; `paymentRequestId`; returns `status`) — asks Razorpay and applies a payment found; the Collect online dialog also calls it by itself while a request is open | `payments.view` |
| | `payments-refund` (query; `paymentId, amountMinor, depositMinor, method: RAZORPAY\|OFFLINE_*, reference, speed, reason, requestId`; above the branch's refund limit refused with `REFUND_NEEDS_APPROVAL`) | `payments.refund` at the payment's branch |
| | `payments-requestRefund` (the same fields as `payments-refund` but `requestId`, which every command takes, and `reference`: a UPI or bank transfer is sent once approved; only when the payment's refunds with this one go above the limit; returns `refundRequestId`), `payments-withdrawRefundRequest` (`refundRequestId`; whoever asked) — docs/PAYMENTS.md §Refunds, D40 | `payments.refund` at the payment's branch |
| | `payments-decideRefund` (`refundRequestId, decision: APPROVE\|REJECT, note` (a reason to reject), `reference` (approving a UPI or bank transfer: the reference of the transfer made); never a refund you asked for; `ALREADY_DECIDED` once decided; approving makes the refund, Razorpay asked after the commit; returns `refundId`) | `payments.approveRefund` at the payment's branch (OWN, FIN) |
| | `payments-setRefundLimit` (`branchId` or `null` for the organization, `amountMinor` (₹1–₹1,00,000 in paise) or `null`: no limit / use the organization's) | `config.manage` (with all branches for the organization's; at the branch for its own) |
| | `payments-checkRefund` (query) | `payments.view` |
| | `branches-setPaymentGateway`, `branches-testPaymentGateway` (query) | `branches.manage` |
| | `razorpayWebhook` (HTTPS, signed by Razorpay) | webhook secret of the branch in `?o=&b=`; acts on that branch's requests and refunds only |
| Deposits | `deposits-proposeAdjustment`, `deposits-startSettlement` / `deposits-decide` / `deposits-refund` | `deposits.adjust` / `deposits.approve` / `deposits.refund` |
| Circulation | (issue, exchange and reservations at the member's home branch only: `NOT_HOME_BRANCH`, CIRCULATION.md) `circulation-issue/return/exchange/declareLost` (`barcodes`: 1–10 to issue, 1–30 in a return; `returnBarcodes`, `issueBarcodes`: 1–10 each in an exchange; a copy named twice, by its barcode and its code, is refused) | `loans.issue` / `loans.return` / `exchanges.process` / `copies.writeOff` |
| Reservations | `reservations-place` (`memberId, bookId, branchId`; returns `reservationId`, `status` ALLOCATED or WAITING, `copyCode`), `reservations-cancel` (`reservationId, reason`); members: `me-reserve`, `me-cancelReservation` | `reservations.manage` at the branch; members for their own or their wards' memberships |
| Transfers | `transfers-create` (`fromBranchId, toBranchId, copyIds[1–50, each once], note?, dispatch?`; with `dispatch: true` the transfer is created already in transit, otherwise a draft; returns `transferId`), `transfers-dispatch` / `transfers-cancel` (a draft; sending branch), `transfers-receive` (destination: `transferId, items[1–50]{barcode (label or copy code), condition? (kept when left out), damaged?}, locationId?`; returns `complete`, `shelved` and `allocated[{code, bookTitle, memberName, memberCode}]`, the copies now held for waiting members, named only with `members.view` there) | `books.transfer`; `transfers-receive` with `locationId` also `copies.manage` at the destination |
| Home delivery | `deliveries-settings` (query; `secretsUnreadable` when a saved courier key or the webhook token can no longer be read), `deliveries-saveSettings` (fee, PIN codes, slots, location, ways, courier keys write-only) — see [DELIVERY.md](DELIVERY.md) | `delivery.configure` (OWN, SLIB); settings read also `delivery.manage` |
| | `deliveries-create` (`branchId, memberId, kind DELIVER\|PICKUP\|EXCHANGE, date, slot, address{…, geo}, note, holdIds, collectLoanIds`; the address is also kept on the member as `deliveryAddress` for the next booking), `deliveries-list` (query: `branchId, closed?`; returns `{open, closed}`, with `closed` empty unless `closed: true` asks for the visits closed in the last 14 days), `deliveries-counts` (query: `branchId`; returns `{requested, returning}`, the visits to dispatch and the bags to receive), `deliveries-get` (query; also the assigned rider while they hold `delivery.execute` at the delivery's branch), `deliveries-receive`, `deliveries-cancel` (`reason`), `deliveries-recordFee` (`method` OFFLINE_* or WAIVED), `deliveries-sync` (query: `branchId, deliveryId?`; courier statuses of up to 10 orders asked together, or of one delivery of that branch) | `delivery.manage` at the branch |
| | `deliveries-dispatch` (`barcodes, method OWN\|MANUAL\|PORTER, riderUid, courier{name, reference, trackingUrl}, waiveFee`; books are issued, a courier app is booked after commit), `deliveries-quote` (query: `courier`), `deliveries-book` (query: book the courier again) | `delivery.assign` at the branch |
| | `deliveries-mine` (query: the caller's run, only at branches where they still hold `delivery.execute` or `delivery.manage`; refused to anyone holding neither, so a rider whose role or branch was taken away sees none, even while still assigned), `deliveries-report` (`outcome DELIVERED\|FAILED, collectedLoanIds, failReason, handedTo, fee{method, reference}, shopHanded` (the shop orders on the visit handed to the member, docs/DELIVERY.md §10; 2026-12-20); a fee in cash where the branch keeps a cash book is held as `feeCash` with the rider) | the assigned rider (`delivery.execute` at the delivery's branch), or `delivery.manage` there |
| | `me-requestDelivery`, `me-cancelDelivery` (member self-service; hourly limits, see Limits) | the member's account holder or guardian; plan must include home delivery |
| | `deliveryWebhook` (HTTPS, courier status updates) | the branch's token in `?o=&b=&t=` |

### Deleting a record added by mistake

`members-`, `employees-` and `copies-` `deletePlan` (queries) and `delete` (commands); docs/ARCHITECTURE.md §5. The plan
returns `number` (the code to type), `name`, `branchId`, `removes` (`{ key, count }`: what goes, e.g. `member`,
`subscriptions`, `history`, `events`), `files` (stored files that go after the commit), `numberReused` (the number
counter goes back, because it was the last number issued) and `blockers` (`{ reason, key, count, message }`). The
delete checks everything again in its own transaction. It is refused with `failed-precondition` and `MONEY_MOVED`
(payments, a deposit, published pay), `RECORD_IN_USE` (plans, open payment links, cancelled ones Razorpay has not
closed or one being made right now, loans, reservations, deliveries, exchanges, wards, messages being sent, transfers, history with members,
payslips, attendance being finalized or payroll being prepared, reports, a sign-in with roles) or `TOO_MANY_LINKED`. It is refused with `INVALID_INPUT` at `confirm` when the number typed is not the record's (spaces
and letter case aside). It returns `number`, `numberReused`, `files` and `folders`. Only Super Admins
(`records.delete`, checked for the organization first, so nobody else learns whether a record exists, then at the
record's branch). Audited as `member.delete`, `employee.delete` or `copy.delete`, the details read with
`members.view`, `employees.view` or `books.view`.

## Website callables (docs/WEBSITE_ADMIN.md)

Rights are worked out across all of the caller's organizations (`rightsOf` in `functions/src/site/admin.ts`), so no
`orgId` is sent except for a branch page. Each action tests them with `isManager`, `requireManager`, `editsBranches`,
`canEditBranch` or `canWrite`, which record the permission decision (see Fail closed above).

| Group | Callables | Permission |
|---|---|---|
| Overview and lists | `site-overview` (query; `counts`: `newSubmissions`, `callsThisWeek`, `openJobs`, and `alertRecipients`, the number of people on the enquiry alerts list, `null` unless a website manager), `site-list` (query: `kind`; `branch` is refused to anyone who may edit no branch page), `site-get` (query: `kind, id?, orgId?`) | `website.manage`, `website.branch` or `blog.write`; each sees what they may edit |
| Items | `site-save` (`kind, id?, orgId?, draft, publish?`; with `publish: true` the saved draft goes on the website in the same transaction, and nothing is saved if it can't be published), `site-publish`, `site-unpublish`, `site-requestReview` (posts). All four return how the item now stands (`id, exists, status, isLive, changed, liveSlug, liveOn, previewToken, review, updatedAt, updatedBy, publishedAt, publishedBy, canPublish, canDelete`), never the draft; the publishing ones also `result` (`publish`, `unpublish` or `none`) | `website.manage` for everything; `website.branch` for the branch's page and posts about the branch; `blog.write` to save one's own posts and ask for a review |
| | `site-discard`, `site-delete`, `site-publishAll` (returns `published`, `blocked`; refused to anyone who may publish nothing, i.e. without `website.manage` or `website.branch`), `site-uploadImage` (query: `image` base64, 2 MB at most; the file is named after `requestId`) | as above |
| Enquiries | `site-submissions` (query: `limit?`, `open?`; `open: true` = only those not handled yet), `site-submission` (query: `id`; one enquiry, not found when it is another branch's), `site-resume` (query) | `website.manage` (all) or `website.branch` (their branches') |
| | `site-markHandled` (`id, handled, note?`; the note changes only when one is sent), `site-deleteSubmission` | as above; delete: `website.manage` |
| Settings | `site-calls` (query: `days`), `site-connections` (query), `site-saveConnections`, `site-admins` (query) | `website.manage` |

## HRMS callables (docs/HRMS.md)

| Group | Callables | Permission |
|---|---|---|
| Employees | `employees-create` (DRAFT record; links a Stories account with the same email), `employees-update` (job changes recorded with `effectiveDate`), `employees-linkAccount`, `employees-backfill` (records for staff who only had roles; safe to repeat; both, like `staff-setRoles` linking a record found by email, give the employee's offer letters the account linked, so the person can read and answer them) | `employees-create`: `employees.add` (OWN, SLIB and HR; branch roles at their own branches); the rest `employees.edit` at the employee's branch (org-wide for head-office records and backfill) |
| | `employees-deletePlan` (query: `employeeId`; changes nothing), `employees-delete` (`employeeId, confirm` (the employee ID, typed), `reason`; the stored files go after the commit) — an employee added by mistake; see Deleting a record (Phase 1) | `records.delete` (Super Admin) |
| | `employees-transition` (`START_ONBOARDING, ACTIVATE, RESIGN, WITHDRAW_RESIGNATION, START_OFFBOARDING, COMPLETE_OFFBOARDING, REHIRE`), `employees-checkItem` | `employees.lifecycle` (never on yourself) |
| | `employees-setPrivate` | `employees.privateData`, or the employee themselves (self-onboarding) |
| | `employees-setPhoto` (`image`: base64 JPEG/PNG/WebP ≤ 1 MB, or `null` to remove) | `employees.edit`, or the employee themselves |
| | `employees-revealAadhaar` (audited) | `employees.privateData`, or the employee themselves |
| | `employees-setBank`, `employees-revealBank` (audited) | `employees.bank`; the employee may add their own bank account once (`setBank`) |
| | `hr-setSelfOnboarding` (`requiredFields`: personal details staff must fill in) | `hr.config` |
| Settings | `designations-create/rename/archive`, `hr-setChecklists`, `documentTypes-save/archive` | `hr.config` |
| Documents | `documents-upload` (base64 PDF/JPEG/PNG, 5 MB), `documents-remove` | `documents.verify` or `employees.edit` at the employee's branch; the employee for self-upload types (and to withdraw a pending upload) |
| Offer letters | `offers-preview` (query; PDF marked PREVIEW), `offers-release` (files the PDF in the employee's documents), `offers-withdraw` (`offerId`, `reason`), `offers-open` (query; audited) | `offers.release` (OWN, SLIB, HR) at the employee's branch; never your own letter. `offers-open` also for the employee |
| | `offers-joiningLink` (query: `offerId`; returns `orgId, offerId, code, acceptBy`: a new joining link's code, shown once, which stops the one before; audited `employee.offer.link`) | `offers.release` at the employee's branch; never your own letter |
| | `offers-respond` (`offerId, decision: ACCEPT\|DECLINE, reason` (needed to decline); records who, when, the browser and the addresses it came through (`ip`, `forwardedFor`); `OFFER_ANSWERED`, `OFFER_LAPSED`, `OFFER_NOT_ONLINE` (released before answers were taken online); HR told after the commit) — docs/HRMS.md §12, D41 | the employee the offer is for (their linked account), whatever their role |
| | `GET /api/offer?o=&l=&c=` (the letter's terms; `&file=1` its PDF; once answered or past its date, only `acceptance` and `why`, no terms and no PDF), `POST /api/offer` (`o, l, c, decision, reason`) — the website's offer page, through the joining link (HTTPS, `sitePublic`) | the link's code; hourly limits (Limits) |
| Letters and templates | `letters-preview` (query), `letters-issue` (`kind` APPOINTMENT or CUSTOM, `templateId`, values the template uses); `letterTemplates-save/publish/archive`, `letterTemplates-preview` (query, sample values), `letterTemplates-defaults` (query: built-in wording and placeholders) | `letters.issue` at the employee's branch (never your own) for letters; `hr.config` for templates; `letterTemplates-defaults` any member |
| | `documents-review` (`VERIFY` / `REJECT` with reason; never your own upload) | `documents.verify` |
| | `documents-open` (query, audited) | as upload, or the employee |
| Attendance | `shifts-save/archive`, `holidays-save/remove`, `shifts-setBranchTimings` (`shiftId, branchId, timings` or `null` for the shift's own) | `hr.config` |
| | `attendance-assignShift`, `attendance-adjust` (reason; never your own day; beyond the limits on changes `BEYOND_LIMIT` until `exception` says why, then it goes on the Exceptions list and returns its `exceptionId`) | `attendance.manage` at the employee's branch |
| | `attendance-punch` (`punch: IN\|OUT`, `position` (`lat, lng, accuracy`) when the branch checks where phones are; own, or for someone else at the desk; `LOCATION_NEEDED`, `OUTSIDE_AREA` with how far). Returns the day it wrote: `date` (a check-out can close yesterday's overnight day), `punch`, `status`, `late`, `lateMinutes`, `earlyExit`, `missedCheckout`, `workedMinutes`, and `checkIn` / `checkOut` in milliseconds | the employee; `attendance.manage` for others |
| | `attendance-setCheckInArea` (`branchId, area: { lat, lng, radiusM 25–2000 }` or `null`) | `attendance.manage` at the branch |
| | `attendance-setFieldDays` (`employeeId, from, to` (today to 90 days ahead, at most 31 days), `kind: FIELD\|BRANCH`, `atBranchId`, `note`; never your own), `attendance-removeFieldDay` (`employeeId, date`: a day still to come) | `attendance.manage` at the employee's branch |
| | `attendance-setRules` (`branchId` or `null` for the organization, `checkInArea`, `correctionsPerMonth` 1–31, `correctionDaysBack` 1–365; `null`: no limit, or for a branch, the organization's) | `hr.config` with all branches |
| | `attendance-reviewException` (`exceptionId, note`; never one you made) | `attendance.finalize` for the branch (org-wide for head office) |
| | `attendance-register` (query: `branchId` or `null` for head office, `month`): the days, and per person `cells` (`c`: P, H, A, L, WO, HO, IN, NONE, '', '-'; marks `late`, `missed`, `none`, `halfLeave`, `field`, `edited`), `totals`, `look` (Mondays and Fridays, next to breaks, `flagged`), field days, exceptions and the finalized summary's payable days | `attendance.view` at the branch (all branches for head office) |
| | `attendance-requestCorrection` / `attendance-decideCorrection` (`TOO_FAR_BACK`, `CORRECTION_LIMIT` beyond the limits) | the employee, while still working here (`NOT_WORKING` once offboarded) / `corrections.approve` (never your own) |
| | `attendance-finalize` (query; writes the month; refused while corrections or leave wait), `attendance-reopen` (refused while that month's payroll is submitted or approved) | `attendance.finalize` for the branch (org-wide for head office) |
| Check-in kiosks | `kiosk-create` (`branchId, name, secret` (43 characters the device made), `sleep: HOURS\|NEVER`, `position` where the branch checks where staff check in: `LOCATION_NEEDED`, `OUTSIDE_AREA`), `kiosk-update` (`kioskId, name, sleep`), `kiosk-revoke` (`kioskId, reason`), `kiosk-list` (query: `branchId` optional; never a key), `kiosk-cardCodes` (`branchId`, `employeeId` for one new code) | `kiosks.manage` at the kiosk's branch |
| | `kiosk-setPin` (`pin`: 4–6 digits, not an easy one; at most 10 an hour), `kiosk-myPin` (query: `hasPin`, `setAt`, `lockedUntil`, `cardCode`) | the employee themselves, where Check-in kiosks are On at their branch |
| | `GET /api/kiosk` (the kiosk, its branch and organization's look, `now`, `needsPosition`, `sleep`), `GET /api/kiosk?part=roster` (`people`: `id, name` (first name), `photoUrl`), `POST /api/kiosk` (`employeeId, pin` or `card`, and `position` where `needsPosition`; returns `name, photoUrl, punch, at, late, lateMinutes, date`; `PIN_WRONG`, `PIN_LOCKED`, `NO_PIN`, `CARD_UNKNOWN`, `ALREADY_IN`, `LOCATION_NEEDED`, `KIOSK_AWAY` …) — the kiosk page (HTTPS, the `kiosk` function) | the kiosk's key in `X-Kiosk-Key` (`KIOSK_OFF`, 401, for any wrong one; `ORG_INACTIVE`, 409, while its organization isn't active); hourly limits per visitor, per organization (everyone together) and per kiosk |
| Leave | `leaveTypes-save/archive`, `leaveTypes-setBranch` (`branchId, typeIds`: 1–50 active types, or `null` for every type) | `hr.config` |
| | `leave-apply` (`typeId`, `from`, `to`, `halfDay: NONE\|FIRST\|SECOND`, reason; own, or `employeeId` for someone else; `approve: true` approves leave recorded for someone else in the same step, never your own). Returns `leaveId`, `days`, `status` | the employee; `leave.approve` at the branch for others |
| | `leave-decide` (`APPROVE` / `REJECT` with note; never your own) | `leave.approve` at the employee's branch |
| | `leave-cancel` (note required for someone else's) | the employee (waiting, or approved and not started); `leave.adjust` for any |
| | `leave-adjust` (`typeId`, `year`, `days` ±, reason; never your own) | `leave.adjust` at the employee's branch |
| | `leave-alsoAway` (query: `leaveId` of a waiting request; returns `away` (others on approved or waiting leave on its days, with `sameDepartment`), `branch` and `department` (`staff`, `busiestDate`, `away`, `share` %), `warnPercent`, `warn`) — D44 | `leave.approve` at the employee's branch |
| | `leave-setAwayWarning` (`branchId` or `null`, `percent` 1–100 or `null`: the standard 25 / use the organization's) | `hr.config` (with all branches for the organization's; at the branch for its own) |
| | `leave-accrue` (query; credits a month, safe to repeat) | `leave.adjust` org-wide |
| | `leave-shortApply` (`date`, `from` HH:MM, `minutes` 15–240, `reason`; own, or `employeeId`; `NO_SHORT_LEAVE`, `SHORT_LEAVE_LIMIT`), `leave-shortDecide` (`shortLeaveId`, `APPROVE` / `REJECT` with note; never your own), `leave-shortCancel` (`shortLeaveId`, note for someone else's) — D62 | the employee; `leave.approve` at the branch to record or decide; `leave.adjust` to cancel someone else's |
| | `leave-compOffRequest` (`date` worked, `reason`; own, or `employeeId`; returns `compOffId`, `days`, `expiresOn`; `NO_COMP_OFF`, `NOT_DAY_OFF`, `NOT_WORKED`, `COMP_OFF_EXISTS`, `COMP_OFF_LAPSED`), `leave-compOffDecide` (`compOffId`, `APPROVE` / `REJECT` with note; never your own), `leave-compOffCancel` (`compOffId`, while it waits) — D63 | the employee; `leave.approve` at the branch to ask for someone or decide |
| Leave policies | `leavePolicies-save` (`policyId` to change one, `name`, `rules`; returns `policyId` and `from`: the month the rules apply from), `leavePolicies-archive` (`policyId, reason`; `POLICY_IN_USE`), `leavePolicies-setJobTitle` (`designationId` or `null` for the default, `policyId` or `null`; returns `from`: next month, when it applies), `leavePolicies-assign` (`employeeId, policyId` or `null` for their job title's, `reason`; never your own; returns `from`), `leavePolicies-backfill` (sets up the Standard policy and the default; safe to repeat; returns `created`, `defaultSet`) — D60 | `hr.config` org-wide |
| Branch calendar | `holidays-request` (`branchId, date, kind: HOLIDAY\|WORKING_DAY\|HALF_DAY, reason`; `CALENDAR_EXISTS`, `MONTH_FINALIZED`), `holidays-decide` (`changeId`, `APPROVE` / `REJECT` with note; `LEAVE_ON_DATE`), `holidays-cancelRequest` (`changeId`, note for HR; `LEAVE_ON_DATE` when undoing) — D61 | `attendance.manage` at the branch to ask; `hr.config` org-wide to decide and undo; the asker withdraws their own waiting one |
| Reporting lines | `hr-setApprovalLine` (`on`, `escalateAfterHours` 1–168, `remindBeforeHours` 0–72 and fewer than the hours), `hr-setNoticePeriods` (`defaultDays` 0–180, `byDesignation`: job title → days) — docs/HRMS.md §15–16 | `hr.config` |
| | Leave, short leave, comp-off and correction decisions refuse others while a request waits for the person's manager (`WITH_MANAGER`, with when it opens to them); `employees-update` refuses a `managerId` that would make a loop (`MANAGER_LOOP`) | as each decision |
| Resignations | `resignations-submit` (`lastDay` today to a year ahead, `reason`; `RESIGNATION_OPEN`, `NOT_RESIGNABLE`; returns `resignationId, noticeDays, noticeEndDate`), `resignations-withdraw` (`resignationId`; before acceptance) — docs/HRMS.md §16 | the employee themselves |
| | `resignations-accept` (`resignationId, lastDay, reason` (needed when the day is not the proposed one); returns `agreedLastDay, shortened`), `resignations-checkItem` (`resignationId, key: handover\|documents\|settlement, done, note` (needed to tick the settlement)); never your own | `employees.lifecycle` at the person's branch |
| Payroll | `payrollSettings-save` (a version from a month; `ptStates`: slabs for some states, `[{state, enabled, slabs, februaryAmount}]`) | `salary.edit` org-wide |
| | `salary-save` (a version from a month; reason; never your own) | `salary.edit` at the employee's branch |
| | `payroll-setInputs` (TDS, other earnings and deductions for a month; never your own) | `payroll.run` at the employee's branch |
| | `payroll-prepare` (query; writes the run and payslips), `payroll-submit` | `payroll.run` for the branch (org-wide for head office) |
| | `payroll-decide` (`APPROVE` publishes payslips / `REJECT` with note; never the preparer or submitter) | `payroll.approve` for the branch |
| | `payslips-download` (query; PDF, base64; audited unless your own) | the employee (published) or `payslips.viewAll` |
| | `payslips-downloadAll` (query: `month, branchId` or `null` for head office; returns `fileName, contentType` (PDF, or zip past 8 MB), `count`, `content` base64; `RUN_NOT_APPROVED`, `DOWNLOAD_TOO_LARGE` past 20 MB; audited `payslip.downloadAll`) — every published payslip of an approved run, docs/HRMS.md §10, D49 | `payslips.viewAll` at the branch (org-wide for head office) |

No action may take an input named `action`: the router uses that field for the action name (`test/unit/routers.test.ts` checks it).

`staff-setRoles` links or creates the person's employee record, so nobody has two.

Scheduled: `scheduled-expireSubscriptions` (hourly), `scheduled-enquiries` (hourly: follow-up reminders from 9 am and Facebook leads fetched again, docs/ENQUIRIES.md), `scheduled-staffHourly` (hourly: reporting-line reminders and escalations, and offboarding started the day after an agreed last working day, docs/HRMS.md §15–16), `scheduled-expireHolds` (every 15 minutes), `scheduled-maintenance` (every 15 minutes: stale claims, steps after a commit, WhatsApp sends and retries, the website's shelves; once, earlier interviewers marked for My interviews), `scheduled-expireDocuments` (daily 00:30 IST), `scheduled-accrueLeave` (daily 00:45 IST), `scheduled-paymentsNightly` (daily 02:10 IST, docs/PAYMENTS.md §Nightly check), `scheduled-billsDue` (daily 09:20 IST, the bills due soon or overdue to those who pay them, docs/EXPENSES.md §5), `scheduled-dailySummaries` (daily 09:45 IST, each staff member's daily summary, docs/INSIGHTS.md §6), `scheduled-summaryEmails` (daily 11:00 IST, the email of each daily summary still unread, once, docs/EMAIL.md §6), `scheduled-birthdayWishes` (daily 09:15 IST: fills in older records where Birthdays or Records missing details is on, then the birthday wishes an organization switched on, once a year each, docs/LIBRARY.md §Members), `scheduled-partners` (daily 09:25 IST, partner renewals and lapses, docs/PARTNERS.md §4), `scheduled-albums` (daily 03:20 IST, old albums archived and ended album passes swept, docs/ALBUMS.md §5), `scheduled-stock` (hourly, the *Stock running low* notices, docs/STOCK.md §4), `scheduled-shop` (every 15 minutes, whatever the shop's switch: unpaid orders checked with Razorpay and their items given back once the hold lapses, orders on home deliveries followed, refunds marked, docs/SHOP.md §5), all idempotent.

## Hiring callables (docs/HIRING.md)

All in the `hiring` module (`MODULE_OFF` where it is off at the record's branch); each checked at the opening's or application's branch (head office records need every branch).

| Callables | Permission |
|---|---|
| `hiring-saveOpening` (`openingId` to change one, `branchId, title, departmentId, designationId, positions` 1–50, `notes, siteJobId`; the branch stays once it has applications), `hiring-setOpeningStatus` (`openingId, status: OPEN\|ON_HOLD\|CLOSED, reason`) | `hiring.manage` |
| `hiring-addApplication` (`openingId, name, phone, email` (one of them), `note, cv` (base64 PDF/JPEG/PNG); `OPENING_CLOSED`, `DUPLICATE_APPLICATION`; returns `applicationId, seenBefore`) | `hiring.manage` |
| `hiring-websiteInbox` (query: the website's job applications not followed up that were sent to a branch the caller manages, with that branch's openings), `hiring-fromWebsite` (`openingId, submissionId`; copies the CV; `ALREADY_TAKEN_IN`; `OTHER_BRANCH` for an opening at another branch) | `hiring.manage` (at the submission's and the opening's branch) |
| `hiring-move` (`applicationId, to: SHORTLISTED\|REJECTED, reason` (needed to reject)) | `hiring.manage` |
| `hiring-interviewers` (query: `branchId`; the staff who work there), `hiring-bookInterview` (`applicationId, at` (ISO time, now to a year ahead), `minutes` 10–480, `place, interviewerUids` 1–5 at the branch), `hiring-cancelInterview` (`interviewId, reason`) | `hiring.manage` |
| `hiring-interviewFeedback` (`interviewId, rating` 1–5, `notes`; from the start of the interview, `INTERVIEW_AHEAD`; `NOT_INTERVIEWER`) | the interview's interviewers |
| `hiring-makeOffer` (`applicationId, joiningDate, employmentType`; adds a DRAFT employee, returns `employeeId`) | `hiring.manage` and `employees.add` |
| `hiring-joined` (`applicationId, joiningDate`; the employee starts onboarding, the place is filled, the joining email goes once after the commit when switched on; answers `welcomeEmail`: SENDING, OFF or NO_EMAIL) | `hiring.manage` and `employees.lifecycle` |
| `hiring-cv` (query: `applicationId`; the CV as data) | `hiring.view`, or the application's interviewers while they work at the branch |

## Branch upkeep callables (docs/BRANCH_OPS.md)

Four modules, `upkeep`, `checklists`, `circulars` and `assets` (D67; `MODULE_OFF` where the module is off at the
record's branch, the organization's state for circulars). Each is checked at the record's branch. Photos and files
come as base64 JPEG/PNG (PDF too for circulars and asset documents) and are listed in the file register.

| Callables | Permission |
|---|---|
| `upkeep-report` (`branchId, title, where, details, urgency: LOW\|NORMAL\|HIGH\|URGENT, photo`), `upkeep-addPhoto` (`taskId, photo`; up to 12), `upkeep-list` (query: `branchId, view: OPEN\|MINE\|OVERDUE\|DONE\|CLOSED\|ALL`), `upkeep-counts`, `upkeep-get`, `upkeep-photo` | `upkeep.report` at the branch (a reporter sees their own; managers all) |
| `upkeep-staff` (query: the staff who can be given tasks at `branchId`), `upkeep-assign` (`taskId, to: {kind STAFF, uid} \| {kind HANDYMAN, name, phone}, dueOn`), `upkeep-cancel` (`taskId, reason`), `upkeep-setCost` (`taskId, amountMinor, note`; a finished task) | `upkeep.manage` |
| `upkeep-markDone` (`taskId, note, photo, cost` (managers); `PHOTO_NEEDED`, `NOT_ASSIGNEE`) | the staff assignee, or `upkeep.manage` |
| `upkeep-signOff` (`taskId, note`; `OWN_WORK`), `upkeep-reopen` (`taskId, reason`) | the reporter, or `upkeep.manage` |
| `checklists-templates`, `checklists-schedules` (queries: `branchId`), `checklists-saveTemplate` (`checklistId` to change one, `name, kind: OPENING\|CLOSING\|MONTHLY_SAFETY\|CUSTOM, items` 1–60 `{key, label, needsPhoto}`), `checklists-archiveTemplate`, `checklists-saveSchedule` (`scheduleId` to change one, `branchId, checklistId, frequency: DAILY\|WEEKLY\|MONTHLY, weekdays, monthDay` 1–28, `dueBy` `HH:mm`, `status: ACTIVE\|PAUSED`) | `checklists.manage` (templates are the organization's: all branches) |
| `checklists-today` (query: `branchId`; today's runs and the flagged ones), `checklists-start` (`scheduleId`; `CHECKLIST_NOT_TODAY`), `checklists-savePhoto` (`runId, itemKey, photo`), `checklists-submit` (`runId, answers.{key} {done, note}`; `CHECKLIST_INCOMPLETE`, `CHECKLIST_SUBMITTED`), `checklists-run`, `checklists-photo` | `checklists.fill` at the branch |
| `checklists-history` (query: `branchId, month`, or `flagged` for the late and missed ones of the last days) | `checklists.manage` |
| `circulars-list`, `circulars-get`, `circulars-report` (who acknowledged the current version and when, who hasn't), `circulars-save` (`circularId` to change a draft or replace a published one, `title, body, pdf, audience {branchIds, roles, departmentIds}, ackBy, publish`), `circulars-withdraw` (`circularId, reason`), `circulars-remind` (`circularId`; notices to those who haven't acknowledged) | `circulars.publish` (all branches) |
| `circulars-mine` (query: the circulars meant for the caller, unread first), `circulars-read`, `circulars-pdf`, `circulars-acknowledge` (`circularId, version`; `CIRCULAR_REPLACED`, `NOT_IN_AUDIENCE`) | open to staff the circular is addressed to |
| `assets-list` (query: `branchId, status: LIVE\|IN_STORE\|ASSIGNED\|IN_REPAIR\|DISPOSED\|ALL`), `assets-get`, `assets-report` (query: `branchId` or all, `disposed`), `assets-held` (query: `holderId`, the employee), `assets-document` | `assets.view` |
| `assets-save` (`assetId` to change one, `branchId, name, category, make, model, serial, purchase {date, priceMinor, vendorId, invoiceNumber}, warrantyUntil, amcUntil, condition, notes`; a new one gets its tag), `assets-employees`, `assets-vendors`, `assets-handOut` (`assetId, employeeId, condition, note`), `assets-return` (`assetId, condition, note`), `assets-move` (`assetId, toBranchId, note`; `assets.manage` at both), `assets-repair` (`assetId, step: SENT\|BACK\|FIXED, condition, note, costMinor`), `assets-dispose` (`assetId, on, reason, valueMinor`), `assets-addDocument` (`assetId, kind, file`), `assets-removeDocument` (`assetId, fileId`); `ASSET_BUSY` where its state doesn't allow it | `assets.manage` |
| `assets-mine` (query: the assets the caller holds) | open to the caller for their own |

An employee's exit (`employees-lifecycle` to COMPLETE_OFFBOARDING) is refused `ASSETS_HELD` while they still hold
an asset at a branch where the asset register is On (the asset's branch, not theirs).

