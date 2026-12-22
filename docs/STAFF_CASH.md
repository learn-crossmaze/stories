# StoryMaze — Staff petty cash

**Staff petty cash** is cash held by a **person who works across branches** — an area manager, a rider, someone from
head office on the road — rather than by a branch's drawer ([CASHBOOK.md](CASHBOOK.md)). The cycle (D131):

1. **Given**: someone who manages it at a branch gives the person an amount (answering their request, when there is
   one). It **counts only once the person confirms it**.
2. **Confirmed**: the person confirms they have it, or says it did not arrive with the reason.
3. **Spent with bills**: each spend names the branch it was for, the day, who was paid and what for, with the bill (a
   photo or PDF) or why there is none, and up to 10 bills in all.
4. **Given back**: what is left is counted and entered when the person hands it back.

The person can **ask for cash**. Those who manage it see **balances per person**, a branch's **spends** and
**requests**, and the month's **report**, each exported as a spreadsheet. Everything is audited.

- Server: `functions/src/staffcash/` — `model.ts` (the documents, the person's purse and its writer, numbers, limits),
  `cash.ts` (give, confirm / decline / cancel, spend, take back a spend, give back), `requests.ts`, `files.ts` (a
  spend's bills), `queries.ts` (yours, the people of a branch, one person, a branch's month, requests, the report); the
  routes in `index.ts`. States: `functions/src/machines/staffCash.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/staffcash/StaffCash.tsx`; `apps/web/src/data/staffCash.ts`; the words in
  `apps/web/src/strings/staffCash.ts`.
- Help: the _Staff petty cash_ guide (`apps/web/src/help/guides/staff-cash.ts`).

## 1. The module and who uses it

Everything here is the **`staffCash` module** (_Staff petty cash_, [MODULE_SWITCHES.md](MODULE_SWITCHES.md)). It came
after the switches, so it is **Off on the live project until a Super Admin switches it on** (`isNew`, D37); it is On
in the emulators. Where it is off its actions are refused (`MODULE_OFF`) and the menu leaves the page out.

| Permission         | Who holds it                                              | What it gives                                                                                                  |
| ------------------ | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `staffcash.hold`   | Senior Librarian, Delivery Person, HR Admin               | holding staff petty cash at the branches they work at: confirming it, spending it, adding bills, asking for it |
| `staffcash.view`   | Branch Owner, Senior Librarian, Finance Admin, Accountant | a branch's people and what they hold, its spends with their bills, its requests, and the month's report        |
| `staffcash.manage` | Branch Owner, Finance Admin                               | giving cash, cancelling what was given, taking back a spend, taking back cash, declining requests              |

Each is checked **at the record's own branch**: cash is given at a branch, a spend is for a branch, a request is made
at a branch. Nobody gives cash to themselves, takes back their own spend or takes back cash they hold
(`OWN_STAFF_CASH`). The menu has **Staff petty cash** (`/ops/staff-cash`; `?tab=people`, `spends`, `requests` or
`report`) in the _Finance_ group. Someone who only holds it sees their own; someone who sees it at a branch sees the
People, Spends, Requests and Report tabs for the branch chosen in the top bar.

## 2. The person's petty cash

Each person who has been given any has a **purse**, `orgs/{o}/staffCash/{uid}`: what they hold (`balanceMinor`), what
was given and not confirmed yet (`waitingMinor`), the branches it was given or spent at (`branchIds`), and the month's
figures per branch (`months.{YYYY-MM}.b.{branchId}` given, spent, reversed, returned). Every entry goes through the
purse's one writer in the same transaction, so what they hold is never below nothing and two changes at once never
lose one. A purse is never deleted: someone who leaves keeps theirs, and still shows at the branches it was used at,
so what they hand back is entered there. An employee with a purse can't be deleted as a mistaken record
(`MONEY_MOVED`); they are offboarded instead.

Entries (`staffCashEntries`, numbered `SPC-00001`): **Given** (IN, on confirming), **Spent** (OUT), **Spend taken
back** (IN, a reversal naming the spend) and **Given back** (OUT). An entry is never changed; a spend entered by
mistake is taken back with a new entry.

## 3. Giving and confirming

- **Give** (`staffcash-give`, `staffcash.manage` at the branch): an amount (₹1 to ₹1,00,000) and a note to someone
  who **holds staff petty cash at that branch now** (`NOT_HOLDER` otherwise), never oneself. With `staffRequestId` it
  answers that request (the same person and branch, still waiting; else `INVALID_INPUT` or `ALREADY_DECIDED`), which
  becomes _Given_. Numbered `SPT-00001`. It adds to `waitingMinor` and the person is told (`staff_cash_given`).
- **Confirm** (`staffcash-decideTopup` `RECEIVE`, the person it was given to, holding staff petty cash at its branch;
  anyone else `NOT_THE_HOLDER`): a _Given_ entry adds it to what they hold.
- **Did not arrive** (`DECLINE`, the person, with the reason): the giver is told (`staff_cash_decided`).
- **Cancel** (`CANCEL`, `staffcash.manage` at the branch, with the reason) before it is confirmed: the person is told
  (`staff_cash_given`, `staffcash.cancelled`), so no notice is left for cash that will not come.

Cash given against a request that **never counts** (not arrived, or cancelled) puts the request back to _Requested_
in the same transaction (`topup` cleared, `lastTopup` naming the cash and how it ended), so it can be given again or
declined; the notices say the request waits again.

`staffCashTopupMachine`: sent → confirmed, declined or cancelled; a decided one is refused (`ALREADY_DECIDED`). Two
confirming at once: one entry, the other refused.

## 4. Spending, with bills

**Spend** (`staffcash-spend`, `staffcash.hold` at the branch it was for, an active branch): the amount, the day (today
or up to 7 days back; `INVALID_INPUT` otherwise), what for, who was paid, the bill number if any, and the **bill** — a
photo (JPEG or PNG) or PDF of 5 MB at most — or why there is none. The page takes up to 10 bills at once: the first
goes with the spend, the others are sent one by one with `staffcash-addFile` once it is saved, as LITMUS does (any
that fail are added later from the entry). More than they hold is refused
(`STAFF_CASH_SHORT`); two spends at once never take out more than they hold.

**Bills** are their own records under the entry (`staffCashEntries/{id}/files/{fileId}`), the file at
`staff-cash/{orgId}/{entryId}/…` (the file register's `staffCashFile`), stored before the transaction and removed if
the spend or file is not entered (D24). A spend keeps **up to 10** (`SPEND_FILES_FULL`): **Add a bill**
(`staffcash-addFile`, the person with `staffcash.hold`, or `staffcash.manage` at the spend's branch; only a spend).
`staffcash-files` lists them and `staffcash-file` opens one: the person themselves, or `staffcash.view` at the spend's
branch. The rules deny every read from a browser.

**Take back a spend** (`staffcash-reverseSpend`, `staffcash.manage` at its branch, with the reason; never one's own,
once: `ALREADY_REVERSED`): a _Spend taken back_ entry returns the amount to what they hold and counts in the month of
the spend, so that month's figure is right. One rule for every screen: the entry keeps its own `day` (when it was taken
back) but its `month` is the spend's, so the Spends tab of that month and the report (the purse's figures) agree.

## 5. Giving back, and requests

**Give back** (`staffcash-giveBack`, `staffcash.manage` at the branch, not oneself): the amount counted. Refused when
the person has no purse (`NOT_FOUND`), when the branch is neither one their purse was used at nor one they hold it at
(`INVALID_INPUT`), or for more than they hold (`STAFF_CASH_SHORT`). The cash is handed to the person entering it: it
is **not** entered in a branch's drawer (D131).

**Ask** (`staffcash-request`, `staffcash.hold` at the branch): the amount, what for, and an optional day needed by
(not in the past). Numbered `SPR-00001`; those with `staffcash.manage` at the branch are told (`staff_cash_request`).
It is **given** with `staffcash-give` naming it, **declined** (`staffcash-decideRequest` `DECLINE`, `staffcash.manage`
at the branch, with the reason; the person is told), or **withdrawn** by the person (`WITHDRAW`).
`staffCashRequestMachine`: requested → given, declined or withdrawn; given → requested when the cash given for it
never counts (§3).

## 6. Seeing it, and the report

- **Yours** (`staffcash-mine`, anyone in the organization): what you hold and is waiting, whether you hold it and at
  which branches, cash given to you to confirm, your last 100 entries and 30 requests.
- **People** (`staffcash-people`, `staffcash.view` at the branch): those holding it at the branch now and anyone whose
  purse was used there, with what each holds, the totals, cash given and not confirmed, and requests waiting.
- **One person** (`staffcash-person`, `staffcash.view` at the branch; `NOT_FOUND` unless they hold it there or their
  purse was used there): their entries and cash given, only at branches the reader sees.
- **Spends** (`staffcash-spends`, `staffcash.view` at the branch): the branch's entries in a month with the totals.
- **Requests** (`staffcash-requests`, `staffcash.view` at the branch).
- **Report** (`staffcash-report`, `staffcash.view`): for the month, each person whose purse was used at a branch the
  reader sees — given, spent (less spends taken back) and given back **at those branches only**, and what they hold
  now — and what was spent for each branch, with the totals.

Spends, one person's entries and the report **export** as a spreadsheet (_Export_).

## 7. Actions, data, audit and tests

| Action                                                   | Kind                                                             | Permission                                                    |
| -------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------- |
| `staffcash-give`                                         | command, audited `staffcash.give`                                | `staffcash.manage` at the branch                              |
| `staffcash-decideTopup`                                  | command, audited `staffcash.topupReceive` / `Decline` / `Cancel` | the person (`staffcash.hold` at the branch); cancel: `manage` |
| `staffcash-spend`                                        | command, audited `staffcash.spend`                               | `staffcash.hold` at the branch                                |
| `staffcash-reverseSpend`                                 | command, audited `staffcash.reverse`                             | `staffcash.manage` at the spend's branch                      |
| `staffcash-giveBack`                                     | command, audited `staffcash.giveBack`                            | `staffcash.manage` at the branch                              |
| `staffcash-request`                                      | command, audited `staffcash.request`                             | `staffcash.hold` at the branch                                |
| `staffcash-decideRequest`                                | command, audited `staffcash.requestDecline` / `requestWithdraw`  | decline: `staffcash.manage`; withdraw: the person             |
| `staffcash-addFile`                                      | command, audited `staffcash.addFile`                             | the person (`hold`), or `staffcash.manage` at the branch      |
| `staffcash-files` / `staffcash-file`                     | query                                                            | the person, or `staffcash.view` at the spend's branch         |
| `staffcash-mine`                                         | query                                                            | anyone in the organization (their own)                        |
| `staffcash-people` / `-person` / `-spends` / `-requests` | query                                                            | `staffcash.view` at the branch                                |
| `staffcash-report`                                       | query                                                            | `staffcash.view` (the branches it covers)                     |

Every action is in the `staffCash` module, validates its input strictly, and its commands take a `requestId` (replayed,
never repeated). The router finds a record's branch from `staffTopupId`, `staffEntryId` and `staffRequestId`
(`RECORD_BRANCH`). Refusals in plain words: `NOT_HOLDER`, `NOT_THE_HOLDER`, `OWN_STAFF_CASH`, `STAFF_CASH_SHORT`,
`SPEND_FILES_FULL`, `ALREADY_DECIDED`, `ALREADY_REVERSED`.

| Where                                                         | Holds                                                                                                                                                                                                 |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orgs/{o}/staffCash/{uid}`                                    | name, balanceMinor, waitingMinor, branchIds, months.{YYYY-MM}.b.{branchId}{givenMinor, spentMinor, reversedMinor, returnedMinor}, updatedAt                                                           |
| `orgs/{o}/staffCashTopups/{id}`                               | number, holderUid, holderName, branchId, branchName, amountMinor, note, status (SENT, RECEIVED, DECLINED, CANCELLED), givenBy, reason, request, createdAt                                             |
| `orgs/{o}/staffCashEntries/{id}`                              | number, holderUid, holderName, kind, direction, amountMinor, balanceAfterMinor, branchId, branchName, day, month, note, paidTo, billNo, noBillReason, fileCount, reverses / reversedBy, topup, by, at |
| `orgs/{o}/staffCashEntries/{id}/files/{fileId}`               | a bill: path, bucket, contentType, size, fileName, addedBy, addedAt                                                                                                                                   |
| `orgs/{o}/staffCashRequests/{id}`                             | number, holderUid, holderName, branchId, branchName, amountMinor, reason, neededBy, status (REQUESTED, GIVEN, DECLINED, WITHDRAWN), decidedBy, declineReason, topup, lastTopup, createdAt             |
| `orgs/{o}/counters/staffCash-entries`, `-topups`, `-requests` | the running numbers                                                                                                                                                                                   |
| Storage `staff-cash/{orgId}/{entryId}/…`                      | bills (private)                                                                                                                                                                                       |

All are read and written only by the functions (the rules deny clients; a rules test checks each collection).
Composite indexes: `staffCashTopups` (`holderUid`, `createdAt` desc), `staffCashEntries` (`holderUid`, `at` desc) and
(`branchId`, `month`, `at`), `staffCashRequests` (`holderUid`, `createdAt` desc) and (`branchId`, `createdAt` desc).

**Audit.** Each change writes its audit entry in its own transaction; the details of `staffcash.*` entries are read
with `staffcash.view` at the record's branch (`AUDIT_DETAIL_NEEDS`, D22).

**Notices** (Master Control → Notifications): `staff_cash_given` (given or cancelled, to the person), `staff_cash_request` (to those who
give it at the branch), `staff_cash_decided` (not arrived, to the giver; a request declined, to the person). Each is
sent once, keyed by the request.

**Tests.** `functions/test/emulator/staffCash.test.ts`: giving and confirming (who may, never oneself, only someone
holding it at the branch, another branch refused, replayed, audited, told), not arrived and cancelled, two confirming
at once; spending (refused to a role without it, more than held, without a bill or a reason, more than 7 days back,
replayed, its bill opened), two spends at once, 10 bills at most; a spend taken back once; cash given back; requests
given, declined and withdrawn; the people, one person, spends and report seen only at the reader's branches; and, from
the review of 2026-12-22: a request waiting again when its cash is not received or cancelled (the person told of a
cancel), and a spend taken back in a later month counted in its own month on the Spends tab and in the report.
`functions/test/unit/stateMachines.test.ts`, `functions/test/unit/files.test.ts`,
`functions/test/emulator/routesClosed.test.ts` (every action refused to someone with no role),
`firebase/rules-tests/firestore.rules.test.mjs` (no client reads or writes), `apps/web/src/test/staffCash.test.tsx`
(confirming, a spend needing a bill or a reason, asking and withdrawing, the tabs per role, giving, taking back,
answering a request, taking back a spend, the report).
