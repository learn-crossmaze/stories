# StoryMaze — Bills and expenses

How a branch's spending is raised, approved and paid. Staff raise an **expense** (a receipt from a shop) or a
**vendor bill** (to be paid by a date) with **the bill attached**; it is **approved by amount** — up to the branch's
limit by those who approve at the branch, above it by those who approve for all branches, **never by the person who
raised it** — and **paid** from the branch's petty cash (an entry in its cash book, [CASHBOOK.md](CASHBOOK.md)) or by
bank. The **bills due** list and a morning reminder say what is to be paid, and the **reports** give each month by
branch and category, ready to export.

- Server: `functions/src/expenses/` — `model.ts` (an expense, the settings, the approval level, the month's
  figures), `expenses.ts` (raising, sending, deciding, paying, the lists), `bills.ts` (the bills due, the reports and
  the morning reminder), `settings.ts`; the routes in `index.ts`. The uploads and the petty cash are the cash book's
  (`functions/src/cashbook/files.ts`, `capture.ts`). The states: `functions/src/machines/expenses.ts`
  ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/expenses/` — `ExpensesPage.tsx` (the list, those waiting for your decision, the form),
  `ExpensePage.tsx` (one expense), `BillsDue.tsx`, `ExpenseReports.tsx`, `ExpenseSettings.tsx`;
  `apps/web/src/data/expenses.ts`; the words in `apps/web/src/strings/expenses.ts`.
- Help: the _Bills and expenses_ guide (`apps/web/src/help/guides/expenses.ts`).

## 1. The module and who uses it

Everything here is the **`expenses` module** (_Bills and expenses_, [MODULE_SWITCHES.md](MODULE_SWITCHES.md)). It
came after the switches, so it is **Off on the live project until a Super Admin switches it on** (`isNew`, D37), for
the organization or for one branch to try first; it is On in the emulators. Where it is off at a branch its actions
are refused there (`MODULE_OFF`) and its bills are not reminded. Paying from the petty cash also needs the **Cash
book** module On at the branch, and the cash book's own right there (`cash.manage`).

| Permission                                 | Who holds it                                                                               | What it gives                                                                                                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expenses.submit`                          | Branch Owner, Senior Librarian, Librarian, HR Admin, Finance Admin (and every Super Admin) | raising expenses and bills at the branch and sending them for approval; seeing one's own                                                                                                                                    |
| `expenses.approve`                         | Branch Owner, Senior Librarian, HR Admin, Finance Admin                                    | at a branch: approving or rejecting its expenses **up to its limit**; **for all branches** (HR Admin, Finance Admin, Owners with every branch): any amount; seeing all the branch's expenses, the bills due and the reports |
| `expenses.pay`                             | Branch Owner, Senior Librarian, Finance Admin                                              | paying approved expenses, the bills due and their reminder, the reports                                                                                                                                                     |
| `config.manage` (Owners with every branch) |                                                                                            | _Expense settings_: the categories, the approval limit and each branch's own, when a bill counts as due                                                                                                                     |

Each is checked at the expense's own branch. The menu has **Expenses** (`/ops/expenses`; one expense at
`/ops/expenses/{id}`), **Bills due** (`/ops/bills-due`, `?branch=` opens a branch once) and **Expense reports**
(`/ops/expense-reports`), tabs of **Finance → Purchases & payments**, and **Expense settings** (`/admin/settings/expenses`)
under Settings → Finance settings.

## 2. Raising an expense or bill

_New expense or bill_ (`expenses-save`) at the branch the console has open takes:

- the **kind**: _Expense_ (already paid, or to be paid now) or _Vendor bill_ (to be paid by a date);
- the **category**, from the organization's list (§7);
- **paid to, or the vendor**, **what it was for**, the bill's number (optional) and **date** (not later than today);
- the **amount with GST** and the **GST in it**, if any (never more than the amount), in whole paise (D25), above ₹0
  and at most ₹1 crore;
- the **due date** (needed for a vendor bill; optional for an expense);
- **the bill**: a photo (JPEG or PNG) or PDF of 5 MB at most, recognised by its first bytes, or a reason why there is
  none.

_Save as draft_ keeps it **being written** (draft), for the person who raised it to finish; _Send for approval_ sends
it (`submit`), and is refused without the bill or a reason (`NO_BILL`). Each is numbered per branch when first saved,
`EX-{branch code}-00001` (`core/counters.ts`), and stays at that branch. Only the person who raised it changes it,
while it is a draft or after it was sent back; _Take back_ (`expenses-withdraw`) makes one waiting for approval a
draft again (`ALREADY_DECIDED` once it is decided). A category taken out of use stays on the expenses that have it.

**The bill** is stored privately in Storage at `expenses/{orgId}/{expenseId}/bill-{random}.{ext}` (the file register's
`expenseFile`, `core/files.ts`) before the transaction, and removed if the change does not commit; one it replaces
(or that is removed) is deleted after the commit (D24). It is opened only through `expenses-file`, for those who may
see the expense; the rules deny every read from a browser.

**Who sees what** (`expenses-list`, with _Show_: all, raised by me, or one status): those who approve or pay at the
branch see all its expenses; those who only raise them see their own. Each list exports as a spreadsheet.

## 3. Approval by amount

When an expense is sent, its **approval level** is fixed against the **limit in effect at its branch** (the branch's
own, or the organization's, §7), and kept on the expense: a later change of limit leaves it alone.

| Amount (with GST) | Level                      | Who decides                                                         |
| ----------------- | -------------------------- | ------------------------------------------------------------------- |
| up to the limit   | _The branch decides_       | someone with `expenses.approve` at the branch (or for all branches) |
| above the limit   | _Decided for all branches_ | someone with `expenses.approve` **for all branches**                |

**Nobody decides an expense they raised**, Super Admins included (`OWN_EXPENSE`). A branch approver opening one above
the limit is told so in plain words (`ABOVE_LIMIT`). **Approve** (`expenses-approve`) takes an optional note;
**Send back** (`expenses-reject`) needs a reason, and the person who raised it may change it and send it again. Once
decided, a second decision is refused (`ALREADY_DECIDED`): **two people deciding at once**, one stands.

_Waiting for your decision_ (`expenses-toApprove`) on the Expenses page lists those sent for approval at every branch
the reader approves at (above the limit only for those who approve for all branches), never their own, the longest
waiting first (at most 300). For someone who approves at some branches only, the server asks only for those within
the limit at their branches, so expenses waiting at other branches never fill the list before theirs.

**The manager first.** With reporting lines on (docs/HRMS.md §15, D64), an **expense** (not a vendor bill) sent by
someone whose manager may approve it there waits for that manager alone until the organization's hours pass (`line`
on the expense, fixed when it is sent and cleared when it is taken back). Only the manager is told then, and the
expense shows _With … until …_; until the hours pass, the others' decision is refused (`WITH_MANAGER`) and it stays
out of their _Waiting for your decision_. Then the hourly job tells those who may approve, as below. Super Admins may
always decide, and a manager who has lost the right no longer holds it back.

**Who is asked** (when there is no manager first, or once the hours pass). Within the branch's limit, the **branch's own approvers** are told (`expense_submitted`); those for
all branches may decide it too, but are told only when the branch has nobody else who can (its only approver raised
it). Above the limit, those for all branches are told. The person who raised it is never asked, and is told when it
is approved, sent back or paid (`expense_decided`).

`expenseMachine`: draft → waiting for approval → approved → paid; waiting → sent back (rejected) → waiting again;
waiting → draft (taken back). Approving counts it in its month's figures (§6).

## 4. Paying

An **approved** expense is paid (`expenses-pay`, `expenses.pay` at its branch):

- **From the petty cash**: an _Expense paid_ entry in the branch's cash book ([CASHBOOK.md](CASHBOOK.md) §4), in the
  same transaction, on the cash book's open day, linked to the expense. Taking cash out of the petty cash is a cash
  book entry like any other, so it also needs `cash.manage` at the branch (`FORBIDDEN` without it) and is refused at
  an archived branch (`BRANCH_ARCHIVED`), when the petty cash holds less (`PETTY_SHORT`) and where the Cash book
  module is not On at the branch (`MODULE_OFF`). The expense keeps the entry. `expenses-get` says whether the reader
  may pay from it (`can.payFromPetty`); the page offers only the bank otherwise.
- **By bank**: the **date it was paid** (not later than today) and the **bank's reference** (UTR or cheque number,
  4 to 60 characters).

A paid expense can't be paid again (`ALREADY_DECIDED`; one not approved: `NOT_PENDING`): **two payers at once**, one
pays it. Paying counts it in its month's paid figures, by method.

## 5. Bills due and the morning reminder

**Bills due** (`expenses-due`, for those who pay or approve at the branch): the branch's bills with a due date that
are **not paid yet** (waiting for approval or approved), the earliest due first, each marked **overdue**, **due
today** or **due in N days**; those due within the organization's _due soon_ days are counted apart. Up to 300; the
list exports.

**The reminder** (`billsDue`, every day at 09:20 India time, `functions/src/index.ts`): at each active branch where the
module is On, if any unpaid bill is overdue or due within the _due soon_ days, everyone who pays the branch's bills
(`expenses.pay` there) gets one notice (`bills_due`): how many, how many overdue, the total, and how many still wait
for approval, with a link to the branch's bills due. Once a branch a day (keyed by the branch and the day), however
often the job runs. One organization failing leaves the others.

## 6. Reports

**Expense reports** (`expenses-report`, for those who approve or pay) for a month — **by the bills' dates** — at every
branch the reader approves or pays at, or one branch:

- **by branch**: approved (count, amount, GST in it), paid, and how (petty cash or bank), with a total row;
- **by category**: the amount, GST and count of each category, across the branches, and each branch's by category.

Both **export** as spreadsheets (_Export_). The figures are kept per branch and month
(`expenseStats/{branchId}_{month}`), added to in the same transaction as each approval and payment, so a month reads a
few documents whatever the number of expenses; a category's name is the one it had when the expense was approved.

## 7. Settings (Settings → Finance settings → Expense settings)

`config.manage` for the organization (`expenses-settings`, `expenses-saveSettings`):

- **Categories**: a name each (2 to 60 letters, no two the same), in use or not; at least one in use. New ones are
  added and old ones taken out of use, never removed (an expense keeps its category's name, so renaming or retiring
  one changes no expense already raised). An organization starts with Rent, Electricity, Water, Internet and phone,
  Stationery and printing, Books and supplies, Repairs and maintenance, Cleaning and housekeeping, Travel and
  conveyance, Refreshments, Postage and courier, Marketing and events, and Other.
- **Approval limit** (standard ₹5,000): up to it the branch decides; above it, those for all branches (§3).
- **Due soon** (standard 3 days, 0 to 30): how many days ahead a bill counts as due (§5).

**Each branch's own limit** (`expenses-saveBranchSettings`, at that branch): an amount of its own, or back to the
organization's; the table shows where each branch's limit comes from (D31). The setting is `orgs/{o}/config/expenses`
([CONFIGURATION.md](CONFIGURATION.md)).

## 8. Actions, data, audit and tests

| Action                                                        | Kind                                                                    | Permission                                                                            | Input                                                                                                                                                             |
| ------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expenses-form`                                               | query                                                                   | `expenses.submit` at the branch                                                       | `orgId, branchId` → categories in use, the limit in effect, `dueSoonDays`                                                                                         |
| `expenses-list`                                               | query                                                                   | `expenses.submit`, `expenses.approve` or `expenses.pay` at the branch                 | `orgId, branchId, view`                                                                                                                                           |
| `expenses-toApprove`                                          | query                                                                   | `expenses.approve`                                                                    | `orgId`                                                                                                                                                           |
| `expenses-get` / `expenses-file`                              | query                                                                   | the person who raised it, or `expenses.approve` / `expenses.pay` at its branch        | `orgId, expenseId` → the expense and what the reader may do / the bill                                                                                            |
| `expenses-save`                                               | command, audited `expense.create`, `expense.update` or `expense.submit` | `expenses.submit` at the branch                                                       | `orgId, branchId, expenseId?, kind, categoryId, vendor, description, billNumber, billDate, amountMinor, gstMinor, dueOn, noBillReason, file?, removeFile, submit` |
| `expenses-withdraw`                                           | command, audited `expense.withdraw`                                     | the person who raised it                                                              | `orgId, expenseId`                                                                                                                                                |
| `expenses-approve` / `expenses-reject`                        | command, audited `expense.approve` / `expense.reject`                   | `expenses.approve` at the branch (above its limit: for all branches); never one's own | `orgId, expenseId, note` / `orgId, expenseId, reason`                                                                                                             |
| `expenses-pay`                                                | command, audited `expense.pay` (and the cash book's entry)              | `expenses.pay` at the branch; from the petty cash also `cash.manage` there            | `orgId, expenseId, method` (`PETTY_CASH`, `BANK`), `paidOn, reference`                                                                                            |
| `expenses-due`                                                | query                                                                   | `expenses.pay` or `expenses.approve` at the branch                                    | `orgId, branchId`                                                                                                                                                 |
| `expenses-report`                                             | query                                                                   | `expenses.approve` or `expenses.pay` (the branches they cover)                        | `orgId, month, branchId?`                                                                                                                                         |
| `expenses-settings` / `-saveSettings` / `-saveBranchSettings` | query / commands, audited `config.expenses` / `config.expenses.branch`  | `config.manage`                                                                       | `orgId[, branchId], categories, limitMinor, dueSoonDays`                                                                                                          |

Every `expenses-*` action is in the `expenses` module and every command takes a `requestId` (replayed, never
repeated). Refusals in plain words: `NO_BILL`, `NOT_DRAFT`, `OWN_EXPENSE`, `ABOVE_LIMIT`, `ALREADY_DECIDED`,
`NOT_PENDING`, `PETTY_SHORT`, `BRANCH_ARCHIVED`.

| Where                                      | Holds                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `orgs/{o}/expenses/{id}`                   | branchId, number, kind, category{id, name}, vendor, description, billNumber, billDate, month, amountMinor, gstMinor, dueOn, attachment{path, bucket, contentType, size, fileName}, noBillReason, status, approval{level, limitMinor}, createdBy, submittedAt, decidedBy, decidedAt, decisionNote, paid{method, paidOn, reference, entryId, by}, created/updated at |
| `orgs/{o}/expenseStats/{branchId}_{month}` | approvedMinor, gstMinor, approvedCount, byCategory.{id}{name, amountMinor, gstMinor, count}, paidMinor, paidCount, paidBy.{method}                                                                                                                                                                                                                                 |
| `orgs/{o}/config/expenses`                 | categories, limitMinor, dueSoonDays, branches.{branchId}.limitMinor                                                                                                                                                                                                                                                                                                |
| `orgs/{o}/counters/expenses-{branchId}`    | the running number                                                                                                                                                                                                                                                                                                                                                 |
| Storage `expenses/{orgId}/{expenseId}/…`   | bills (private)                                                                                                                                                                                                                                                                                                                                                    |

All are read and written only by the functions (the rules deny clients; `config/expenses` is readable in the
organization, as every config document; a rules test checks the rest). Composite indexes: `expenses` (`branchId`,
`createdAt` desc), (`branchId`, `status`, `createdAt` desc), (`branchId`, `createdBy.uid`, `createdAt` desc),
(`branchId`, `createdBy.uid`, `status`, `createdAt` desc), (`status`, `submittedAt`), (`status`, `approval.level`,
`branchId`, `submittedAt`) and (`branchId`, `status`, `dueOn`).

**Audit.** Each change writes its audit entry in its own transaction; the details of `expense.*` entries are read with
`expenses.approve` at the branch (`AUDIT_DETAIL_NEEDS`, D22).

**Tests.** `functions/test/emulator/expenses.test.ts`: raising at one's own branch (refused at another and for a role
without the right), numbered per branch, the bill kept privately, a replay making nothing twice, the audit entries;
who sees what; **approval thresholds** — the branch up to its limit (and its own limit where it has one), those for
all branches above it, `ABOVE_LIMIT`, `OWN_EXPENSE`, the level kept when the limit changes, who is told; sending back
with a reason and sending again; two deciding at once; the waiting list with more waiting at other branches than one
list holds; paying from the petty cash (a cash book entry, `PETTY_SHORT`, refused where the cash book is off, without
`cash.manage` and at an archived branch) and by bank (date and reference); two payers at once; the bills due and the
morning reminder, once a day; the settings. `functions/test/unit/cashbook.test.ts` (the approval level, days between
dates), `functions/test/emulator/routesClosed.test.ts`, `apps/web/src/test/expenses.test.tsx` (the form, a draft,
sending back, paying, by bank only without the petty cash, a short reference refused, the bills due, the settings).
