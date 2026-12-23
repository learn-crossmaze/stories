# StoryMaze — Cash at branch

Each branch keeps its **cash at branch** (called the _cash book_ until 2026-12-22, D130): the cash in its counter's
drawer, a **petty cash** float kept apart for small spends, and what it has **handed over to the accountant**. Cash payments taken at the counter are **entered by the
payment itself**, so nobody writes them down twice; any other cash in or out is entered with a reason. At the end of
the day the drawer is **counted and the day closed**; after that nothing on that day changes, and a mistake is put
right with a **correction**, a new entry. Everything is audited, and the **reports** give each day of a month and the
cash in hand at every branch, ready to export. Petty cash **head office sends counts only once the branch confirms
it** (§4), a spend keeps **up to 10 files** (§4), and a branch holding its cash **too long or too much** is reminded
to hand it over (§5). Cash held by a _person_ who works across branches is [Staff petty cash](STAFF_CASH.md), apart
from any branch's drawer.

- Server: `functions/src/cashbook/` — `model.ts` (what the documents hold, and `BookWriter`, the one writer every
  entry goes through), `capture.ts` (cash payments from billing and delivery, a rider's cash handed in, and paying an
  expense from the petty cash), `entries.ts` (the day, other cash in and out, corrections), `petty.ts` (top-ups from
  the drawer, spends, their receipts and files), `topups.ts` (petty cash from head office), `files.ts` (receipts and
  bills: the uploads), `handovers.ts`, `held.ts` (cash held too long or too much, and the morning reminder),
  `settings.ts` (the limits), `close.ts`, `reports.ts`; the routes in `index.ts`. The handover's and the top-up's
  states: `functions/src/machines/cashbook.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/cash/` — `CashBook.tsx` (the day, petty cash, handovers and closes), `CashReports.tsx`,
  `CashSettings.tsx` (Master Control → Cash at branch), `moved.tsx` (the old addresses), `parts.tsx` (the amounts and
  the count by notes and coins); `apps/web/src/data/cash.ts`; the words in `apps/web/src/strings/cash.ts`.
- Help: the _Cash at branch_ guide (`apps/web/src/help/guides/cash-book.ts`; its key stays `cash-book`, so what
  people have seen of it is kept).

Paying an expense from the petty cash is in [EXPENSES.md](EXPENSES.md) §4.

## 1. The module and who uses it

Everything here is the **`cashbook` module** (_Cash at branch_, [MODULE_SWITCHES.md](MODULE_SWITCHES.md)). It came after
the switches, so it is **Off on the live project until a Super Admin switches it on** (`isNew`, D37), for the
organization or for one branch to try first; it is On in the emulators. Where it is off at a branch its actions are
refused there (`MODULE_OFF`), cash payments are taken exactly as before with nothing entered, and an expense can't be
paid from the petty cash (by bank only).

| Permission                         | Who holds it                                                                     | What it gives                                                                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cash.view`                        | Branch Owner, Senior Librarian, Librarian, Finance Admin (and every Super Admin) | the branch's cash: cash in hand, the day's entries, petty cash, handovers, closes and the cash reports                                                                        |
| `cash.manage`                      | the same                                                                         | entering cash in and out, petty cash top-ups from the drawer, spends and their files, confirming petty cash from head office, corrections, handing cash over, closing the day |
| `cash.manage` **for all branches** | Finance Admin, Branch Owners with every branch                                   | **receiving** handovers (§5), **sending petty cash** to a branch (§4), being told of a difference in a count and of cash held too long or too much                            |
| `config.manage`                    | Owners with every branch (and every Super Admin)                                 | Master Control → Cash at branch: the limits (§5)                                                                                                                              |

Each is checked at the entry's, top-up's, handover's or book's own branch. The menu has **Cash at branch**
(`/ops/cash-at-branch`; `?branch=` opens a branch once, `?day=` a day, `?tab=petty`, `handovers` or `closes` a tab)
and **Cash reports** (`/ops/cash-at-branch/reports`), the tabs of **Finance → Cash at branch** (beside Staff petty
cash and Purchases & payments), and **Settings → Master Control → Cash at branch** (`/admin/settings/cash`). The
addresses from when it was the cash book, `/ops/cash` and `/ops/cash-reports`, open the new ones with what they asked
(`?tab=`, `?day=`, `?branch=`), so old links, bookmarks and notices still work.

## 2. Cash payments come in by themselves

A payment taken **in cash at the counter** (method _Cash_) is entered in the drawer of the branch it is taken at, in
the **same transaction as the payment**:

| Where                                                                                                                                  | Entry                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A plan sold at the counter with its payment (`subscriptions-create`), or a waiting plan paid at the counter (`payments-recordOffline`) | _Payment received_, at the member's home branch (a waiting plan: the plan's branch) |
| A delivery fee paid at the counter (`deliveries-recordFee`)                                                                            | _Payment received_, at the delivery's branch                                        |
| A delivery fee paid at the door (`deliveries-report`), **once the rider hands it in** (`deliveries-handInFees`, below)                 | _Payment received_, at the delivery's branch, on the day it is handed in            |
| A refund paid in cash (`payments-refund`, or `payments-decideRefund` when a second person approves one above the refund limit, D40)    | _Refund paid_, at the payment's branch                                              |
| A deposit refunded in cash (`deposits-refund`)                                                                                         | _Refund paid_, at the member's home branch                                          |

Billing and delivery call `cashCapture` (`capture.ts`) before their transaction's first write; where the module is not
On at the branch it returns nothing and the payment is taken with nothing entered. The entry's id is the payment's
(`p_{paymentId}`), so **a payment is entered once**, however often the request is replayed; it links to the payment
and the member, and is audited with the payment (whose own audit entry names it). A payment of nothing (a free plan)
moves no cash and is not entered. A **refund paid in cash is entered even when the book shows less** than it pays
out: the cash has left, and the day's count will show it. UPI, card, bank transfer and online payments are not cash
and never enter the book.

**Cash a rider took at the door** is not in the drawer yet, so it is not entered when the visit is reported: the
payment is recorded and the delivery holds the fee as **with the rider** (`feeCash`, [DELIVERY.md](DELIVERY.md) §3),
so the day's count does not expect cash that is still on the road. The **Day** tab lists the fees still with the
riders at the branch (`deliveries-feesWithRiders`, `cash.view`; shown where Home delivery is on), grouped by rider
with their total. When the rider brings the cash to the counter, someone with `cash.manage` there ticks what was
handed in and **enters it** (`deliveries-handInFees`, audited `cash.deliveryFees`): one _Payment received_ per fee,
with the payment's own id, on the open day, and the fee is no longer with the rider. A fee handed in already, or not
taken in cash at the door, is refused (`NOT_WITH_RIDER`; of two people receiving the same cash at once, one stands).
Where the module is off at the branch when the visit is reported, nothing is held or entered, as before; a fee held
while it was on can be handed in only once it is on again (`MODULE_OFF`).

## 3. The day, other cash in and out, corrections

The **book** (`cashBooks/{branchId}`) holds what the drawer and the petty cash hold now, what is on its way to the
accountant, the last day closed and the last day with entries. **Entries** (`cashEntries`) are numbered per branch
(1, 2, 3…, `core/counters.ts`), each with its day, book (drawer or petty cash), kind, in or out, amount (whole paise,
D25), the balance after it, a note, who entered it and when, and what it came from (a payment, a handover, an
expense, the entry it corrects). **An entry is never changed or removed.**

**Entry kinds.** In the drawer: _Payment received_, _Refund paid_, _Other cash in_, _Other cash out_, _Handed over_,
_Handover back_, _To petty cash_, _Count difference_. In the petty cash: _Top-up_, _Spend_, _Expense paid_. Either:
_Correction_.

The **Day** tab shows the day's figures (what each book opened with, what came in and went out, what it closed with),
its entries in order (with a link to the payment's member, a receipt, the entry a correction corrects) and its close.
_Day before_ and _Day after_ move between days; the day's entries export as a spreadsheet.

- **Cash in / Cash out** (`cash-record`): cash that no payment recorded (change brought from the bank, a small
  purchase paid from the drawer), with a reason. Cash out is refused when the drawer holds less (`CASH_SHORT`).
- **Correct** (on an entry, `cash-correct`): a new entry in the **same book**, in or out, with a reason, that names
  the entry it corrects. It goes on the open day whether the corrected entry's day is closed or not; the corrected
  entry stays as it was.

Every amount is above ₹0 and at most ₹1 crore (anything more is a typing mistake). Each day's figures
(`cashDays/{branchId}_{day}`) are added up as entries are written, so a day or a month reads a few documents.

**Where new entries go.** Today, until today is closed; after that, **the next day** (cash taken after the close
counts towards tomorrow, and the page says so). Nothing is ever entered on a day that is closed (`DAY_CLOSED`).

## 4. Petty cash

A float kept apart from the drawer for small spends (the **Petty cash** tab).

- **Top up from the drawer** (`cash-topUpPetty`): two entries, _To petty cash_ out of the drawer and _Top-up_ into
  the petty cash; refused when the drawer holds less. `from` is only `DRAWER` now; `OFFICE` is refused
  (`INVALID_INPUT`): head office's cash comes as below. The reminders count the drawer only, so moving cash into the
  petty cash must not hide cash the branch should hand over: while the branch is **To hand over**, or when the move
  would take the petty cash above the amount limit, the branch itself is refused (`HAND_OVER_FIRST`, at the amount);
  only someone who receives cash for the organization moves it, and says why (the note, 3 letters at least; audited
  with the reason and `overLimit`), as LITMUS lets only the receiver of cash keep it as petty cash.
- **Petty cash from head office** (D130): someone who receives cash for the organization (`cash.manage` for all
  branches) **sends** an amount from the branch's Petty cash tab (`cash-givePetty`, numbered `PT-{branch code}-0001`,
  the branch told). It **doesn't count yet**. When it arrives, someone who keeps the branch's cash **confirms** it
  (`cash-decideTopup` `RECEIVE`): one _Top-up_ entry into the petty cash on the open day, naming the top-up. Never the
  person who sent it (`OWN_TOPUP`), and never anyone else whose `cash.manage` is for all branches (head office:
  `TOPUP_AT_BRANCH`): it is confirmed by someone whose branches name this one, so cash sent by one person at head
  office can't be counted in by another without the branch seeing it; the page shows _Confirm it arrived_ only to
  them. If it didn't arrive they **decline** it with the reason (`DECLINE`, the same people; the sender is told), and
  head office may **cancel** it with the reason before it is confirmed (`CANCEL`, `cash.manage` for all branches;
  those who keep the branch's cash are told, `cash.topupCancelled`). `cashTopupMachine`: sent → confirmed, declined or cancelled; a decided one is refused
  (`ALREADY_DECIDED`). Two people confirming at once: one entry, the other refused. The tab lists those waiting;
  `cash-topups` with no branch lists those waiting at every branch.
- **Spend** (`cash-spendPetty`): the amount, **who was paid**, what for, and **the receipt** — a photo (JPEG or PNG)
  or PDF of 5 MB at most, recognised by its first bytes — or a reason why there is none. Refused when the petty cash
  holds less (`PETTY_SHORT`): it never goes below nothing. The page takes up to 10 files at once: the first goes with
  the spend, and once it is saved the others are sent one by one with `cash-addSpendFile` (as LITMUS does); any that
  fail are counted in the page's message and added later from the entry.

**Receipts** are kept privately in Storage at `cash/{orgId}/{entryId}/receipt.{ext}` (the file register's
`cashReceipt`, `core/files.ts`): stored before the transaction under the new entry's id and removed again if the
spend is not entered (D24). They are opened only through `cash-receipt`, which checks `cash.view` at the entry's
branch; the rules deny every read from a browser. A spend entered wrongly is corrected like any other entry.

**More files on a spend.** A spend keeps **up to 10 files** in all, its receipt counted: a bill, a payment record, a
voucher added later with _Add a file_ (`cash-addSpendFile`, `cash.manage` at the entry's branch; only on a spend, else
`INVALID_INPUT`; the eleventh is refused, `SPEND_FILES_FULL`). Each is its own record under the entry
(`cashEntries/{id}/files/{fileId}`) and its file at `cash-files/{orgId}/{entryId}/…` (the register's
`cashSpendFile`), stored before the transaction and removed if not added; the entry's `fileCount` counts them (two
added at once both count, never past 10). `cash-spendFiles` lists them (the receipt first), `cash-spendFile` opens one
(`cash.view` at the branch); the page opens them one after another.

## 5. Handovers to the accountant

The branch hands cash from its drawer to **someone who receives cash for the organization**: an active member of staff
with `cash.manage` **for all branches** (the accountant: a Finance Admin, an Owner with every branch), never the
person handing it over. **Both people confirm**: the giver by handing it over, the receiver by counting it.

1. **Hand over** (`cash-handOver`): the amount, who receives it, a note. It **leaves the drawer at once** (_Handed
   over_; refused when the drawer holds less) and is **on its way** (`inTransitMinor`) until received. Numbered per
   branch, `CH-{branch code}-0001`. The receiver is told.
2. **Receive** (`cash-receiveHandover`, only the person it was handed to: `NOT_RECEIVER` for anyone else): they enter
   **the amount they counted**. A **difference** from what was handed over is **flagged**, needs a note, and both the
   giver and everyone who receives cash for the organization are told. The branch's book doesn't change: the cash had
   already left the drawer.
3. Or **send back** (`cash-returnHandover`, the receiver, with a reason: they did not get it), or **take back**
   (`cash-withdrawHandover`, the branch, with a reason, before it is received): the cash comes **back into the
   drawer** with a _Handover back_ entry on the open day.

`cashHandoverMachine`: waiting to be received → received, sent back or taken back. A handover already decided is
refused (`ALREADY_DECIDED`). The **Handovers** tab lists the branch's (_Take back_ on one still waiting); someone who
receives cash for the organization also sees, above them, **those waiting for them** from every branch, to receive or
send back. The server asks only for the handovers waiting for the caller (`to.uid`), so many waiting for someone else
never push theirs out of the list.

**Two at once.** Two handovers (or a handover and a cash out) from the same drawer run in transactions on the same
book: each is numbered once, and together they never take out more than the drawer holds (the second is refused,
`CASH_SHORT`). A handover received and taken back at the same moment: one stands, the other is refused
(`ALREADY_DECIDED`).

### Cash held too long or too much

**Master Control → Cash at branch** (`cash-settings`, `cash-saveSettings`, `config.manage`, audited `config.cash`;
stored at `orgs/{o}/config/cash`) sets, for the organization: the **days a branch may hold cash** (standard 7; 0 for
no limit by days), the **most it may hold** in hand (standard ₹25,000; 0 for no limit by amount), and **how often the
reminder is sent again** (standard every 3 days). The book keeps `heldSince`: the day the **oldest cash still in the
drawer** came in, as LITMUS counts it. Cash coming into an empty drawer starts it. A handover takes the oldest cash
first, so what is left is the newest that came in: the handover reads the branch's day figures from `heldSince` on
(`cashDays`, newest back, counting what came into the drawer less handovers that came back) and moves the start only
as far as the oldest cash left (`oldestLeftSince` in `held.ts`). A small handover never restarts the count; handing
over everything clears it. The handover keeps the start it had (`heldSinceBefore`): cash **taken back or sent back**
is as old as it was, so the drawer counts from the older of the two again. A book from before this has none and
counts from its last day with entries.

A branch over either limit is **To hand over**: the top of its page says so (`cash-book` returns `held` and the
`limits`), and Cash reports' _Every branch_ marks it (`cash-overview` rows carry `held`). Each morning the
`branchMorning` job (`runCashHeldJob`, behind `jobGate('cashbook')`, so nothing runs where the module is off) tells
those with `cash.manage` at the branch and those who receive cash for the organization (`cash.held`, keyed by the
branch and the day so a re-run sends nothing twice), then again every _remind again_ days while it lasts
(`remindedOn` on the book). Handing the cash over moves the count on to the oldest cash left. Once the branch is back
under both limits (a handover that leaves it under them, or an emptied drawer) `remindedOn` is cleared, so the next
time it goes over is reminded the next morning. Closing the day and handovers with their
count are unchanged.

## 6. Closing the day

**Close the day** (`cash-closeDay`) counts the drawer: the total, or **by notes and coins** (₹2,000 down to ₹1, and
the 50 paise coin, so a drawer holding paise can be counted to the paisa; optional, and they must add up to the
total). The count is compared with the book:

- the same: the day is closed;
- **different**: a note saying what was found is needed, the **difference is entered on that day** (_Count
  difference_, in or out) so the book holds what was counted, the close is **flagged**, and everyone who receives
  cash for the organization is told (`cash.difference`).

A close is kept once (`cashCloses/{branchId}_{day}`: expected, counted, difference, the petty cash and cash on its way
then, the notes and coins, who closed it), and the book remembers the last day closed. **Once a day is closed nothing
more is entered on it or any day before it** (`DAY_CLOSED`); a mistake is put right with a correction on the open day
(§3). A day can't be closed twice, before it starts, or when a later day already has entries (`LATER_ENTRIES`: close
the latest day instead). An earlier day that was never closed may be closed while nothing later is entered. The
**Closes** tab lists the branch's closes, latest first (about two months). The day picker on the **Day** tab goes up
to the open day, so when today is closed the next day (where new entries now go) can be shown, and a notice offers
it.

## 7. Reports

**Cash reports** (`/ops/cash-at-branch/reports`):

- **A branch's month** (`cash-month`): each day with entries or a close — what the drawer and the petty cash opened
  with, what came in and went out, what they closed with, the count and its difference — the month's totals, and the
  totals by entry kind. A month with nothing entered opens and closes with what the branch held then.
- **Every branch** (`cash-overview`): the cash in hand, petty cash and cash on its way to the accountant at each active
  branch whose cash the reader sees, with the last close, whether it has cash to hand over (§5), and the totals.

Both, and a day's entries, **export** as a spreadsheet (_Export_, with a total row). They read the books and the days'
figures, a few documents whatever the number of entries.

## 8. Actions, data, audit and tests

| Action                                         | Kind                                                            | Permission                                                                             | Input                                                                                                       |
| ---------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `cash-book`                                    | query                                                           | `cash.view` at the branch                                                              | `orgId, branchId, day?` → the book, the day's figures, entries and close, `openDay`, `held`, `limits`       |
| `cash-record`                                  | command, audited `cash.record`                                  | `cash.manage` at the branch                                                            | `orgId, branchId, direction, amountMinor, reason`                                                           |
| `cash-correct`                                 | command, audited `cash.correct`                                 | `cash.manage` at the entry's branch                                                    | `orgId, entryId, direction, amountMinor, reason`                                                            |
| `cash-topUpPetty`                              | command, audited `cash.pettyTopUp`                              | `cash.manage` at the branch                                                            | `orgId, branchId, amountMinor, from` (`DRAWER` only), `note`                                                |
| `cash-givePetty`                               | command, audited `cash.topupGive`                               | `cash.manage` for all branches                                                         | `orgId, branchId, amountMinor, note`                                                                        |
| `cash-decideTopup`                             | command, audited `cash.topupReceive` / `Decline` / `Cancel`     | `cash.manage` at the branch, named in the caller's branches (cancel: for all branches) | `orgId, topupId, decision` (`RECEIVE`, `DECLINE`, `CANCEL`), `reason` (needed to decline or cancel)         |
| `cash-topups`                                  | query                                                           | `cash.view` at the branch; without one, `cash.manage` for all branches                 | `orgId, branchId?`                                                                                          |
| `cash-addSpendFile`                            | command, audited `cash.spendFile`                               | `cash.manage` at the entry's branch                                                    | `orgId, entryId, file` (`fileName, content` in base64)                                                      |
| `cash-spendFiles` / `cash-spendFile`           | query                                                           | `cash.view` at the entry's branch                                                      | `orgId, entryId` / `orgId, entryId, fileId` → the list / the file                                           |
| `cash-settings` / `cash-saveSettings`          | query / command, audited `config.cash`                          | `config.manage`                                                                        | `orgId` / `orgId, holdDays, holdLimitMinor, remindEveryDays`                                                |
| `cash-spendPetty`                              | command, audited `cash.pettySpend`                              | as above                                                                               | `orgId, branchId, amountMinor, paidTo, reason, receipt?` (`fileName, content` in base64), `noReceiptReason` |
| `cash-receipt`                                 | query                                                           | `cash.view` at the entry's branch                                                      | `orgId, entryId` → the file                                                                                 |
| `cash-receivers`                               | query                                                           | `cash.manage` at the branch                                                            | `orgId, branchId` → who may receive a handover                                                              |
| `cash-handovers`                               | query                                                           | `cash.view` at the branch; without one, `cash.manage` for all branches                 | `orgId, branchId?`                                                                                          |
| `cash-handOver`                                | command, audited `cash.handoverSubmit`                          | `cash.manage` at the branch                                                            | `orgId, branchId, amountMinor, toUid, note`                                                                 |
| `cash-receiveHandover` / `cash-returnHandover` | command, audited `cash.handoverReceive` / `cash.handoverReturn` | `cash.manage` for all branches, the person it was handed to                            | `orgId, handoverId, countedMinor, note` / `orgId, handoverId, reason`                                       |
| `cash-withdrawHandover`                        | command, audited `cash.handoverWithdraw`                        | `cash.manage` at the handover's branch                                                 | `orgId, handoverId, reason`                                                                                 |
| `cash-closeDay`                                | command, audited `cash.close`                                   | `cash.manage` at the branch                                                            | `orgId, branchId, day?, countedMinor, denominations?, note`                                                 |
| `cash-closes`                                  | query                                                           | `cash.view` at the branch                                                              | `orgId, branchId`                                                                                           |
| `cash-month`                                   | query                                                           | `cash.view` at the branch                                                              | `orgId, branchId, month`                                                                                    |
| `cash-overview`                                | query                                                           | `cash.view` (the branches it covers)                                                   | `orgId`                                                                                                     |
| `deliveries-feesWithRiders`                    | query                                                           | `cash.view` at the branch                                                              | `orgId, branchId` → the fees in cash still with the riders, oldest first, and their total                   |
| `deliveries-handInFees`                        | command, audited `cash.deliveryFees`                            | `cash.manage` at the branch (each delivery's own)                                      | `orgId, branchId, deliveryIds` (1 to 50)                                                                    |

Every `cash-*` action is in the `cashbook` module and takes a `requestId` (commands are replayed, never repeated);
the two `deliveries-*` ones are in Home delivery's, and handing in also needs the cash book On at the branch.
Entries at an archived branch are refused (`BRANCH_ARCHIVED`). Refusals in plain words: `CASH_SHORT`, `PETTY_SHORT`,
`DAY_CLOSED`, `LATER_ENTRIES`, `NOT_RECEIVER`, `ALREADY_DECIDED`, `NOT_WITH_RIDER`, `OWN_TOPUP`,
`SPEND_FILES_FULL`.

| Where                                                                                           | Holds                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `orgs/{o}/cashBooks/{branchId}`                                                                 | drawerMinor, pettyMinor, inTransitMinor, closedThrough, lastDay, lastClose{day, countedMinor, differenceMinor}, heldSince, remindedOn                                                                                                                                                      |
| `orgs/{o}/cashEntries/{id}`                                                                     | branchId, book, kind, direction, amountMinor, balanceAfterMinor, day, month, number, note, payment / handover / expense / corrects / topup (what it came from), from (a top-up), paidTo, receipt{path, bucket, contentType, size, fileName}, noReceiptReason, fileCount, by{uid, name}, at |
| `orgs/{o}/cashEntries/{id}/files/{fileId}`                                                      | a spend's added file: path, bucket, contentType, size, fileName, addedBy, addedAt                                                                                                                                                                                                          |
| `orgs/{o}/cashTopups/{id}`                                                                      | branchId, branchName, number, amountMinor, note, status (SENT, RECEIVED, DECLINED, CANCELLED), givenBy, decidedBy, reason, entryId, day, createdAt, decidedAt                                                                                                                              |
| `orgs/{o}/config/cash`                                                                          | holdDays, holdLimitMinor, remindEveryDays, updatedAt, updatedBy                                                                                                                                                                                                                            |
| `orgs/{o}/cashDays/{branchId}_{day}`                                                            | open{drawerMinor, pettyMinor}, drawerIn/OutMinor, pettyIn/OutMinor, entryCount, kinds.{kind}{inMinor, outMinor, count}, close{countedMinor, expectedMinor, differenceMinor, by}                                                                                                            |
| `orgs/{o}/cashHandovers/{id}`                                                                   | branchId, branchName, number, amountMinor, status, from, to, note, day, entryId, heldSinceBefore, countedMinor, differenceMinor, flagged, decidedBy, decidedAt, decisionNote, backEntryId                                                                                                  |
| `orgs/{o}/cashCloses/{branchId}_{day}`                                                          | expectedMinor, countedMinor, differenceMinor, flagged, pettyMinor, inTransitMinor, denominations, note, by, at                                                                                                                                                                             |
| `orgs/{o}/counters/cashEntries-{branchId}`, `cashHandovers-{branchId}`, `cashTopups-{branchId}` | the running numbers                                                                                                                                                                                                                                                                        |
| Storage `cash/{orgId}/{entryId}/…`, `cash-files/{orgId}/{entryId}/…`                            | receipts and added files (private)                                                                                                                                                                                                                                                         |

All are read and written only by the functions (the rules deny clients; a rules test checks each collection).
Composite indexes: `cashEntries` (`branchId`, `day`, `number`), `cashHandovers` (`branchId`, `createdAt` desc) and
(`to.uid`, `status`, `createdAt` desc), `cashCloses` (`branchId`, `day` desc), `cashDays` (`branchId`, `day`; also
read by a handover for the count of days held),
`cashTopups` (`branchId`, `createdAt` desc) and (`status`, `createdAt` desc).

**Audit.** Each change writes its audit entry in its own transaction; the details of `cash.*` entries are read with
`cash.view` at the branch (`AUDIT_DETAIL_NEEDS`, D22). A cash payment's entry is audited with the payment.

**Notices** (Settings → Notifications): `cash_handover` (to the receiver), `cash_handover_decided` (received or
sent back, to the giver), `cash_difference` (a close or a handover counted short or over, to those who receive cash
for the organization), `cash_topup` (petty cash sent or cancelled, to those who keep the branch's cash), `cash_topup_decided`
(confirmed or not arrived, to the sender), `cash_held` (cash held too long or too much, §5). Each is sent once, keyed
by the request (the reminder by the branch and the day).

**Tests.** `functions/test/emulator/cashbook.test.ts`: cash payments entered once by the payment (a replay, and two
tries of one request at once, enter nothing more), a plan sold at the counter and a deposit refunded in cash entered
at the member's home branch, a cash refund taken out, nothing entered where the module is off; cash in and out with a
reason, refused for a role without the right, at another branch and when the drawer holds less, audited; petty cash
top-ups and spends with a receipt kept privately or a reason; a handover counted with a difference (flagged, both
told), only by its receiver, taken back and sent back, **two handovers at once from one drawer**, the waiting list of
a receiver with many waiting for someone else; closing by notes and coins (50 paise too), a difference entered with a
note, nothing entered on a closed day, a correction instead, an earlier day refused once a later one has entries; the
reports. `functions/test/emulator/delivery.test.ts`: a fee taken in cash at the door held with the rider and entered
only when handed in (refused to a rider, at another branch and once handed in, replayed, audited, two at once), a fee
recorded at the counter entered at once, nothing held or entered where the module is off.
`functions/test/unit/cashbook.test.ts` (the open day, the month's days, the amounts),
`functions/test/emulator/routesClosed.test.ts` (every action refused to someone with no role),
`apps/web/src/test/cashBook.test.tsx` (the day, the open day after today, cash out, closing by count with 50 paise,
receiving a handover, handing in a rider's fees, the reports; the old addresses, top-ups from the drawer only,
confirming and declining head office's petty cash, sending it, adding files up to 10, the _To hand over_ notice, the
settings). `functions/test/emulator/cashAtBranch.test.ts`: petty cash from head office (who may send and confirm,
never the sender, another branch, a replay, a decided one, the audit and notices, declined and cancelled, two
confirming at once, `OFFICE` refused), files on a spend (10 at most, Storage cleaned when refused, two at once), the
settings (refused, invalid, replayed, audited) and the morning reminder (by amount and by days, again every few days,
nothing with the module off, a handover starting the count again); and, from the review of 2026-12-22: confirming
and declining refused to a second person with the cash of every branch, the branch told of a cancel, the start of the
count kept when cash is taken back or sent back and when a small part is handed over, the last reminder forgotten
once under the limits, and drawer cash moved to petty cash while over a limit (refused to the branch, the accountant
with the reason, the petty cash cap).
