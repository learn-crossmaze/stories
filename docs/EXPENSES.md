# StoryMaze — Bills and expenses

How a branch's spending is raised, approved and paid. Staff raise an **expense** (a receipt from a shop) or a
**vendor bill** (to be paid by a date) without a purchase order, with **the bill attached**, for a vendor on the list or
a one-off payee. It goes **straight to To pay** unless the organization says bills need approval (D110); then it is
**approved by amount** — up to the branch's limit by those who approve at the branch, above it by those who approve for
all branches, **never by the person who raised it**. It is **paid** in full or in parts, each **payment a record of
its own** (with any TDS, the company account it left from, corrected or reversed with a reason; D111), from the
branch's petty cash (an entry in its cash book, [CASHBOOK.md](CASHBOOK.md)) or through the bank. These bills and the
vendors' bills against purchase orders ([PURCHASING.md](PURCHASING.md) §7) are one list on **Finance → Purchases &
payments** (§4); a morning reminder says what is due, and the **reports** give each month by branch and category.

- Server: `functions/src/expenses/` — `model.ts` (an expense, the settings, the approval level, the month's
  figures), `expenses.ts` (raising, sending, deciding, cancelling, the lists), `payments.ts` (payments against bills of
  both kinds: recording, correcting, reversing, the register), `register.ts` (the one list of bills), `accounts.ts`
  (the company's bank accounts), `bills.ts` (the bills due, the reports and the morning reminder), `settings.ts`; the
  routes in `index.ts`. The uploads and the petty cash are the cash book's
  (`functions/src/cashbook/files.ts`, `capture.ts`). The states: `functions/src/machines/expenses.ts`
  ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/finance/` — `FinancePage.tsx` (Purchases & payments: the approvals waiting, the tabs, the
  vendor filter), `BillsTab.tsx`, `PaymentsTab.tsx`, `SettingsTab.tsx` (the bank accounts), `payments.tsx` (paying,
  correcting, the payments table), `moved.tsx` (the old addresses); `apps/web/src/admin/expenses/` —
  `ExpensesPage.tsx` (the form, the table, those waiting for approval), `ExpensePage.tsx` (one bill),
  `ExpenseReports.tsx`, `ExpenseSettings.tsx`; `apps/web/src/data/expenses.ts`, `finance.ts`; the words in
  `apps/web/src/strings/expenses.ts` and `finance.ts`.
- Help: the _Purchases & payments_ and _Bills and expenses_ guides (`apps/web/src/help/guides/purchases-payments.ts`,
  `expenses.ts`).

## 1. The module and who uses it

Everything here is the **`expenses` module** (_Bills and expenses_, [MODULE_SWITCHES.md](MODULE_SWITCHES.md)). It
came after the switches, so it is **Off on the live project until a Super Admin switches it on** (`isNew`, D37), for
the organization or for one branch to try first; it is On in the emulators. Where it is off at a branch its actions
are refused there (`MODULE_OFF`) and its bills are not reminded. Paying from the petty cash also needs the **Cash
book** module On at the branch, and the cash book's own right there (`cash.manage`).

| Permission                                 | Who holds it                                                                                           | What it gives                                                                                                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expenses.submit`                          | Branch Owner, Senior Librarian, Librarian, HR Admin, Finance Admin, Accountant (and every Super Admin) | raising expenses and bills at the branch and sending them on; seeing one's own; cancelling one's own while nothing is paid on it                                                                                            |
| `expenses.approve`                         | Branch Owner, Senior Librarian, HR Admin, Finance Admin                                                | at a branch: approving or rejecting its expenses **up to its limit**; **for all branches** (HR Admin, Finance Admin, Owners with every branch): any amount; seeing all the branch's expenses, the bills due and the reports |
| `expenses.pay`                             | Branch Owner, Senior Librarian, Finance Admin, Accountant                                              | paying bills of both kinds (in parts, with TDS), correcting or reversing one's own payments, the register of payments, the bills due and their reminder, the reports                                                        |
| `finance.manageAll`                        | Branch Owner, Senior Librarian, Finance Admin                                                          | correcting or reversing anyone's payments and cancelling anyone's bill at the branch (an Accountant changes only their own records, RBAC.md)                                                                                |
| `config.manage` (Owners with every branch) |                                                                                                        | _Expense settings_: the categories (and which need no purchase order), the approval limit and each branch's own, when a bill counts as due; the company's bank accounts (§4.4)                                              |

Each is checked at the expense's own branch. The menu's _Finance_ group has **Purchases & payments**, whose tabs
are _Orders, bills and payments_ (`/ops/finance`, §4; one bill at `/ops/expenses/{id}`), Purchasing reports and
**Expense reports** (`/ops/expense-reports`), and **Expense settings** (`/admin/settings/expenses`) is under Settings →
Master Control → Finance settings. The old addresses open the matching tab, keeping what they asked: **Expenses**
(`/ops/expenses`) and **Vendor bills** the Bills tab, **Bills due** (`/ops/bills-due`) the Bills tab's _Due within a
week or overdue_.

## 2. Raising an expense or bill

_New expense or bill_ (`expenses-save`) at the branch the console has open takes:

- the **kind**: _Expense_ (already paid, or to be paid now) or _Vendor bill_ (to be paid by a date);
- the **category**, from the organization's list (§7);
- **the vendor** from the organization's list (`vendorId`, its name taken from the list; one taken out of use is not
  offered), or **a one-off payee** (a handyman, a shop paid once) by name, with their mobile if you like
  (`payeePhone`, checked as a phone number);
- **what it was for**, the bill's number (optional) and **date** (not later than today). A vendor's bill number is
  refused a second time for that vendor (`DUPLICATE_INVOICE`), here or on its bills against orders, through the same
  index as purchasing (`vendorBillKeys`, made in the same transaction, so two desks entering one bill at once can't
  both pass). Only a bill **sent** holds its number: a draft, one sent back or one taken back holds none (it is checked
  again when sent), so a draft left unfinished never blocks the real bill; cancelling the bill frees it;
- **why there is no purchase order**, at least 10 letters, where one is needed: the vendor is marked _Purchase order
  needed_, or the Purchasing settings say every bill needs one (`billsNeedOrder`), and the category is not one that
  needs none (rent and the utilities as an organization starts, §7). Sent without it: `NO_ORDER_REASON`;
- the **amount with GST** and the **GST in it**, if any (never more than the amount), in whole paise (D25), above ₹0
  and at most ₹1 crore;
- the **due date** (needed for a vendor bill; optional for an expense);
- **the bill**: a photo (JPEG or PNG) or PDF of 5 MB at most, recognised by its first bytes, or a reason why there is
  none.

_Save as draft_ keeps it **being written** (draft), for the person who raised it to finish; _Add the bill_ (or, where
bills need approval, _Send for approval_) sends it (`submit`), and is refused without the bill or a reason
(`NO_BILL`). **Without approval** (the standard, D110) a sent bill is **To pay** at once (`approval.level` `NONE`, the
note "No approval needed"), counted in the month's figures, and nobody is asked; with _Bills need approval_ on
(Master Control → Purchasing settings, `billsNeedApproval`) it waits for approval as §3 says. Each is numbered per branch when first saved,
`EX-{branch code}-00001` (`core/counters.ts`), and stays at that branch. Only the person who raised it changes it,
while it is a draft or after it was sent back; _Take back_ (`expenses-withdraw`) makes one waiting for approval a
draft again (`ALREADY_DECIDED` once it is decided). A category taken out of use stays on the expenses that have it.

**A bill to pay with nothing paid on it** (approved, `settledMinor` 0) is still changed with _Edit bill_ on its page,
by the person who raised it or those who change everyone's records at the branch (`finance.manageAll`): a wrong
amount, category, day, vendor or bill number is put right before it is paid. It is checked as when it was sent (the
bill or a reason, why there is no order); where bills need no approval it stays **To pay**, its bill-number entry and
the month's figures follow the change (`moveApproved`: the old amount, category and month come off, the new go on);
where _Bills need approval_ is on it is **sent for approval again** at the level of its new amount and leaves the
figures until approved. Once anything is paid on it, its payments are reversed first. Each refusal says why in the
bill's own state: waiting for approval (take it back first), paid on (reverse its payments first), cancelled.

**The bill** is stored privately in Storage at `expenses/{orgId}/{expenseId}/bill-{random}.{ext}` (the file register's
`expenseFile`, `core/files.ts`) before the transaction, and removed if the change does not commit; one it replaces
(or that is removed) is deleted after the commit (D24). It is opened only through `expenses-file`, for those who may
see the expense; the rules deny every read from a browser.

**Who sees what** (`expenses-list`, with _Show_: all, raised by me, or one status): those who approve or pay at the
branch see all its expenses; those who only raise them see their own. Each list exports as a spreadsheet.

## 3. Approval by amount (where bills need approval)

Only where the organization has switched _Bills need approval_ on (D110). When an expense is sent, its **approval level** is fixed against the **limit in effect at its branch** (the branch's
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
waiting → draft (taken back); approved and unpaid → waiting again (changed, where bills need approval); draft, sent
back or approved and unpaid → cancelled. Approving counts it in its month's figures (§6).

## 4. Purchases & payments: the bills, paying them, the register

**Finance → Purchases & payments** (`/ops/finance`) is one page for buying and paying at the branch the console has
open: **Waiting for your approval** on top (the purchase orders and bills the reader may decide), then the tabs
**Purchase orders**, **Bills**, **Payments**, **Vendors** and **Settings**, each shown where its module is on and the
reader's role uses it, and one **vendor filter** that narrows every tab. The tab and the vendor are in the address
(`?tab=`, `?vendor=`; the Bills tab's view in `?show=`; `?branch=` opens a branch once), so a notice, a link or the
back button opens the same view. The tabs are keyboard tabs (the arrow keys move between them).

### 4.1 One list of bills (`finance-bills`, D111)

The branch's bills **of both kinds**, read where they are and shown side by side: the bills and expenses without an
order (here) and the vendors' bills against purchase orders ([PURCHASING.md](PURCHASING.md) §7), each with **one
status**: **To pay**, **Part paid** or **Paid** (and, for those raised here, _Waiting for approval_, _Sent back_ or
_Cancelled_). _Show_: to pay (the earliest due first), due within a week or overdue, paid, or all (newest first); for
one vendor or all. The tiles say what is still to pay and how many bills are overdue; the list exports. Bills without
an order are listed for those who pay or approve at the branch where Bills and expenses is on, vendors' bills for
those who see its purchasing where Purchasing is on; someone who only adds bills sees _My bills_ (`expenses-list`
`MINE`), drafts and those sent back included. Up to 300 of each kind.

**Nothing was moved to make it** (D111). Expenses and vendor bills stay in their own collections. Their new fields
(`settledMinor`, `paidMinor`, `tdsMinor`) are written by their first payment; a bill **paid before payments were
records of their own** has none until the **maintenance job** records it once (`expenses/earlier.ts`, marked done
in `platform/earlierBillPayments`): for each such bill, in its own transaction, a payment record
(`billPayments/earlier_ex_{id}` or `earlier_vb_{id}`, numbered like any other) of its whole amount, on the day, mode
and reference the bill kept (petty cash or bank; no TDS, no account), marked `earlier`, and the bill's `settledMinor`
and `paidMinor` set to its amount (audited as `payout.record` by the system). The register so goes back before
2026-12-22 (D111). Such a payment is **kept as it was**: it can't be corrected or reversed (`ALREADY_DECIDED`), and
the register says it was paid before payments were records of their own. Its payment also stays on the bill
(`paid`) as before.

### 4.2 Paying a bill (`finance-pay`, `expenses.pay` at the bill's branch)

_Pay_ on the Bills tab or the bill's page opens the form (`finance-payForm`): what is still owed, the vendor's PAN
(none: it says TDS is due at the higher rate), whether it is a non-resident, its bank account by the last 4 digits, the
part before GST and TDS at 1% and 2% of it. Where the TDS module is on, the form also suggests the section and the TDS
its limits ask (docs/TDS.md §3). A payment takes:

- the **amount paid** (whole paise) and any **TDS deducted**, in **whole rupees** (section 288B: paise are refused), with its **rate** (basis points, at most the organization's
  highest, standard 30%, `tdsMaxBp`) and **section** (`194C`, `194JB`, `194I(B)`, …: three or four digits, up to two letters and a clause in brackets);
  _Pay the rest_ and _Pay the rest after TDS_ fill them in. Payment and TDS together can't be more than is owed
  (`MORE_THAN_OWED`); paying less leaves the bill **Part paid**;
- the **mode**: NEFT, RTGS, IMPS, UPI, cheque, another bank transfer, cash, or the branch's **petty cash** (a bill
  without an order only, and only for someone who keeps the cash book there: `cash.manage`, the Cash book module on,
  the petty cash holding enough; an _Expense paid_ entry in the cash book in the same transaction, on its open day,
  [CASHBOOK.md](CASHBOOK.md) §4; a vendor's bill: `PETTY_PAYMENT`);
- the **day** it was paid (not later than today; from the petty cash, the cash book's open day), and for a bank mode
  the **reference** (UTR or cheque number, at least 4 characters) and the **company account it left from** (§4.4: one
  in use that the bill's branch may pay from; **needed** whenever the branch has one, checked in the payment's
  transaction, at `accountId`: "Choose the account it was paid from.");
- _Paid in advance_ (before the goods or the invoice came) and a note.

Each payment is **its own record** (`orgs/{o}/billPayments/{id}`), numbered for the organization `PAY-{YYYY}-00001`
(`core/numbering.ts`), with the bill, the vendor (and its PAN and NRI flag as they were), the amounts, the TDS rate and
section, the mode, the reference and the account (its name and last 4 digits). In the same transaction the bill's
`settledMinor`, `paidMinor`, `tdsMinor` and status follow (`expenseMachine`: approved → part paid → paid;
`vendorBillMachine`: unpaid → part paid → paid), and the month's figures (expenses: paid, by petty cash or bank, with the money paid only;
the TDS deducted is counted apart, `tdsMinor`, since it went to the tax department, not out of the petty cash or the
bank; vendors' spend: paid). A bill paid in full keeps its last payment in `paid`, as before. Refused once paid
(`ALREADY_DECIDED`) or not to pay (`NOT_PENDING`); **two paying at once** never settle more than is owed. The person
who raised a bill without an order is told once it is paid in full (`expense_paid`).

`expenses-pay` (pay a whole expense, as before) is kept for an older console: it records one payment of what is owed
(by bank, with the account where the branch has one).

**Each action checks the module of the bill it is about** at the bill's branch (`MODULE_OFF`): Bills and expenses for
a bill without an order, Purchasing for a vendor's bill. So the `finance-*` actions are declared in the core, not in
either module: a branch with only Purchasing on still pays its vendors' bills, and with both off, nothing.

### 4.3 Correcting or reversing a payment

**Correct** (`finance-correctPayment`, with a reason) changes a payment entered wrongly: the day, amount, TDS, mode,
reference, account, advance or note. What it was before is kept on the payment (`corrections`, the last 50, with who,
when and why), and the bill's figures follow a changed amount, with the same check against what is owed. A payment from
the petty cash keeps its amount and mode (the cash book has them): reverse it instead; nothing is moved into the petty
cash by a correction. A payment whose TDS was deposited with a challan (docs/TDS.md §4) keeps its TDS, section and day,
and can't be reversed (`TDS_DEPOSITED`) until the challan is corrected or cancelled. Each payment keeps the part before
GST it settles (`baseMinor`) and its financial year, and adds them to the vendor's year (`vendorYears`, docs/TDS.md §3)
in the same transaction, as do its correction and reversal; payments recorded before then are given theirs once by
the maintenance job (docs/TDS.md §3). A correction that leaves the TDS as it was isn't refused for paise a payment
recorded before whole rupees may have.

**Reverse** (`finance-reversePayment`, with a reason: paid by mistake, a cheque that bounced) marks it **Reversed**
(`billPaymentMachine`: recorded → reversed; it stays listed) and the bill is to pay again by what it settled (paid →
part paid or to pay). Money from the petty cash goes back into it: a correction entry in the cash book, linked to the
first.

Both are for **the person who recorded it**, while they still pay the branch's bills, and for those who change
everyone's records there (`finance.manageAll`); others are told it is not theirs (`NOT_YOURS`). A reversed payment
can't be corrected or reversed again (`ALREADY_DECIDED`).

### 4.4 The company's bank accounts (Settings tab)

The accounts the organization pays from (`finance-saveBankAccount`, `finance-setBankAccountStatus`; `config.manage` for
all branches): how it is shown, the bank, the IFSC and the account number (6 to 18 digits), and every branch or only
some that may pay from it. The number is **sealed** with `core/secrets.ts` (D23) and never returned to a browser:
every screen and the audit log show the last 4 digits only; changed with the number left empty, the sealed one stays.
A **closed** account is offered to no new payment; payments made from it keep its name. `finance-bankAccounts` lists
them: all, for those who keep the settings; for those who pay, the ones in use that their branches (or the branch
asked about) may pay from. The rest of the settings (approval amounts, _Bills need approval_, _Every bill needs a
purchase order_, the highest TDS rate, the categories) are linked from the tab to Master Control.

### 4.5 The register of money paid out (Payments tab, `finance-payments`)

Every payment at the branch between two days (the last three months to start), newest first, reversed ones marked,
for one vendor or all; or the payments of one bill (shown on the bill's page and the order's). The tiles add up what
was paid and the TDS deducted; **Export** saves it as Excel or CSV for the accountant (number, day, branch, bill, order, category, vendor, PAN, NRI,
amount, TDS, rate, section, mode, reference, account, advance, status, who). For those who pay or approve at the branch; each row says
whether the reader may change it. The **vendor's PAN** (and NRI flag) is shown only to those who pay the branch's
bills (`expenses.pay`) or see vendors' details for all branches (`purchasing.view`); an approver who does neither gets
the payments without it.

### 4.6 Cancelling a bill (`expenses-cancel`)

A bill without an order that is **to pay with nothing paid on it** (entered by mistake, not owed after all), or a
**draft** or one **sent back** that won't be sent, is cancelled with a reason, by the person who raised it or those
who change everyone's records at the branch. A bill to pay leaves the month's figures, and its bill number is free
again. One part paid: reverse its payments first; one waiting for approval is taken back first (`NOT_PENDING`). A vendor's bill is cancelled as before (PURCHASING.md
§7).

## 5. Bills due and the morning reminder

The Bills tab's _Due within a week or overdue_ (§4.1) is where they are seen now, with vendors' bills too.
**Bills due** (`expenses-due`, kept for an older console; for those who pay or approve at the branch): the branch's bills with a due date that
are **not paid yet** (waiting for approval or approved), the earliest due first, each marked **overdue**, **due
today** or **due in N days**; those due within the organization's _due soon_ days are counted apart. Up to 300; the
list exports.

**The reminder** (`billsDue`, every day at 09:20 India time, `functions/src/index.ts`): at each active branch where the
module is On, if any unpaid bill is overdue or due within the _due soon_ days, everyone who pays the branch's bills
(`expenses.pay` there) gets one notice (`bills_due`): how many, how many overdue, the total, and how many still wait
for approval, with a link to the branch's Bills tab, due view (`/ops/finance?tab=bills&show=DUE&branch=…`). Once a branch a day (keyed by the branch and the day), however
often the job runs. One organization failing leaves the others.

## 6. Reports

**Expense reports** (`expenses-report`, for those who approve or pay) for a month — **by the bills' dates** — at every
branch the reader approves or pays at, or one branch:

- **by branch**: approved (count, amount, GST in it), paid, and how (petty cash or bank: the money that left), the
  TDS deducted on payments (apart, D111), with a total row;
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
  conveyance, Refreshments, Postage and courier, Marketing and events, and Other. **No purchase order needed** (`noOrder`)
  marks those whose bills never ask why there is no order (§2): Rent, Electricity, Water and Internet and phone as an
  organization starts; a category saved before this came keeps that standard answer for its id.
- **Approval limit** (standard ₹5,000): up to it the branch decides; above it, those for all branches (§3), where
  bills need approval. Whether they do, whether every bill needs a purchase order and the highest TDS rate are
  Purchasing settings (PURCHASING.md §9), kept in `orgs/{o}/config/purchasing` whichever module is on.
- **Due soon** (standard 3 days, 0 to 30): how many days ahead a bill counts as due (§5).

**Each branch's own limit** (`expenses-saveBranchSettings`, at that branch): an amount of its own, or back to the
organization's; the table shows where each branch's limit comes from (D31). The setting is `orgs/{o}/config/expenses`
([CONFIGURATION.md](CONFIGURATION.md)).

## 8. Actions, data, audit and tests

| Action                                                        | Kind                                                                       | Permission                                                                            | Input                                                                                                                                                                                                   |
| ------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expenses-form`                                               | query                                                                      | `expenses.submit` at the branch                                                       | `orgId, branchId` → categories in use, the limit in effect, `dueSoonDays`                                                                                                                               |
| `expenses-list`                                               | query                                                                      | `expenses.submit`, `expenses.approve` or `expenses.pay` at the branch                 | `orgId, branchId, view`                                                                                                                                                                                 |
| `expenses-toApprove`                                          | query                                                                      | `expenses.approve`                                                                    | `orgId`                                                                                                                                                                                                 |
| `expenses-get` / `expenses-file`                              | query                                                                      | the person who raised it, or `expenses.approve` / `expenses.pay` at its branch        | `orgId, expenseId` → the expense and what the reader may do / the bill                                                                                                                                  |
| `expenses-save`                                               | command, audited `expense.create`, `expense.update` or `expense.submit`    | `expenses.submit` at the branch                                                       | `orgId, branchId, expenseId?, kind, categoryId, vendorId?, vendor, payeePhone, noOrderReason, description, billNumber, billDate, amountMinor, gstMinor, dueOn, noBillReason, file?, removeFile, submit` |
| `expenses-withdraw`                                           | command, audited `expense.withdraw`                                        | the person who raised it                                                              | `orgId, expenseId`                                                                                                                                                                                      |
| `expenses-approve` / `expenses-reject`                        | command, audited `expense.approve` / `expense.reject`                      | `expenses.approve` at the branch (above its limit: for all branches); never one's own | `orgId, expenseId, note` / `orgId, expenseId, reason`                                                                                                                                                   |
| `expenses-pay`                                                | command, audited `expense.pay` (and the cash book's entry)                 | `expenses.pay` at the branch; from the petty cash also `cash.manage` there            | `orgId, expenseId, method` (`PETTY_CASH`, `BANK`), `paidOn, reference`: one payment of what is owed (§4.2)                                                                                              |
| `expenses-cancel`                                             | command, audited `expense.cancel`                                          | the person who raised it (`expenses.submit` or `.pay` there), or `finance.manageAll`  | `orgId, expenseId, reason`                                                                                                                                                                              |
| `finance-bills`                                               | query (core; each kind where its module is on)                             | `expenses.pay` / `.approve` (bills without an order), `purchasing.view` (vendors')    | `orgId, branchId, view` (`TO_PAY`, `DUE`, `PAID`, `ALL`), `vendorId?`                                                                                                                                   |
| `finance-payForm`                                             | query (core; the bill's module)                                            | `expenses.pay` at the bill's branch                                                   | `orgId, expenseId` or `billId`                                                                                                                                                                          |
| `finance-pay`                                                 | command (core; the bill's module), audited `payout.record`                 | `expenses.pay` at the bill's branch; from the petty cash also `cash.manage`           | `orgId, expenseId` or `billId`, `paidOn, amountMinor, tdsMinor, tdsBp, tdsSection, mode, reference, accountId, advance, note`                                                                           |
| `finance-correctPayment` / `finance-reversePayment`           | commands (core; the bill's module), audited `payout.correct` / `.reverse`  | the person who recorded it (`expenses.pay` there), or `finance.manageAll`             | `orgId, billPaymentId, reason` (and the corrected fields)                                                                                                                                               |
| `finance-payments`                                            | query (core; refused where neither module is on)                           | `expenses.pay` or `expenses.approve` at the branch                                    | `orgId, branchId, vendorId?, bill?, from?, to?`                                                                                                                                                         |
| `finance-bankAccounts`                                        | query (core)                                                               | `config.manage` (all), or `expenses.pay` (those its branches may use)                 | `orgId, branchId?`                                                                                                                                                                                      |
| `finance-saveBankAccount` / `finance-setBankAccountStatus`    | commands (core), audited `banking.create` / `.update` / `.close` / `.open` | `config.manage` for all branches                                                      | `orgId, accountId?, name, bankName, ifsc, accountNumber, branchIds` / `orgId, accountId, status`                                                                                                        |
| `expenses-due`                                                | query                                                                      | `expenses.pay` or `expenses.approve` at the branch                                    | `orgId, branchId`                                                                                                                                                                                       |
| `expenses-report`                                             | query                                                                      | `expenses.approve` or `expenses.pay` (the branches they cover)                        | `orgId, month, branchId?`                                                                                                                                                                               |
| `expenses-settings` / `-saveSettings` / `-saveBranchSettings` | query / commands, audited `config.expenses` / `config.expenses.branch`     | `config.manage`                                                                       | `orgId[, branchId], categories, limitMinor, dueSoonDays`                                                                                                                                                |

Every `expenses-*` action is in the `expenses` module; the `finance-*` actions are the core's and check the module of
the bill they are about (§4.2). Every command takes a `requestId` (replayed, never repeated). Refusals in plain words:
`NO_BILL`, `NOT_DRAFT`, `OWN_EXPENSE`, `ABOVE_LIMIT`, `ALREADY_DECIDED`, `NOT_PENDING`, `PETTY_SHORT`,
`BRANCH_ARCHIVED`, `DUPLICATE_INVOICE`, `NO_ORDER_REASON`, `VENDOR_INACTIVE`, `MORE_THAN_OWED`, `PETTY_PAYMENT`,
`NOT_YOURS`.

| Where                                      | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orgs/{o}/expenses/{id}`                   | branchId, number, kind, category{id, name}, vendor, vendorId, payeePhone, noOrderReason, settledMinor, paidMinor, tdsMinor, cancelReason, description, billNumber, billDate, month, amountMinor, gstMinor, dueOn, attachment{path, bucket, contentType, size, fileName}, noBillReason, status, approval{level, limitMinor}, createdBy, submittedAt, decidedBy, decidedAt, decisionNote, paid{method, paidOn, reference, entryId, by}, created/updated at |
| `orgs/{o}/billPayments/{id}`               | number, branchId, bill{kind, id, number, billNumber, orderNumber, category}, vendor{id, name, pan, nri}, paidOn, month, fy, amountMinor, baseMinor, tdsMinor, tdsBp, tdsFy, tdsSection, mode, reference, account{id, name, last4}, advance, entry{entryId, number, day}, note, status, createdBy, corrections[], reversal{on, by, reason, entryId}, earlier (recorded from a bill paid before, §4.1), requestId, created/updated at                      |
| `orgs/{o}/bankAccounts/{id}`               | name, bankName, ifsc, last4, account (sealed), branchIds (null: every branch), status, createdBy, created/updated at                                                                                                                                                                                                                                                                                                                                     |
| `orgs/{o}/counters/billPayment…`           | the payments' running number (`core/numbering.ts`)                                                                                                                                                                                                                                                                                                                                                                                                       |
| `orgs/{o}/expenseStats/{branchId}_{month}` | approvedMinor, gstMinor, approvedCount, byCategory.{id}{name, amountMinor, gstMinor, count}, paidMinor, paidCount, paidBy.{method} (the money paid), tdsMinor (deducted, apart)                                                                                                                                                                                                                                                                          |
| `orgs/{o}/config/expenses`                 | categories, limitMinor, dueSoonDays, branches.{branchId}.limitMinor                                                                                                                                                                                                                                                                                                                                                                                      |
| `orgs/{o}/counters/expenses-{branchId}`    | the running number                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Storage `expenses/{orgId}/{expenseId}/…`   | bills (private)                                                                                                                                                                                                                                                                                                                                                                                                                                          |

All are read and written only by the functions (the rules deny clients; `config/expenses` is readable in the
organization, as every config document; a rules test checks the rest). Composite indexes: `expenses` (`branchId`,
`createdAt` desc), (`branchId`, `status`, `createdAt` desc), (`branchId`, `createdBy.uid`, `createdAt` desc),
(`branchId`, `createdBy.uid`, `status`, `createdAt` desc), (`status`, `submittedAt`), (`status`, `approval.level`,
`branchId`, `submittedAt`), (`branchId`, `status`, `dueOn`) and (`branchId`, `vendorId`, `createdAt` desc);
`billPayments` (`branchId`, `paidOn` desc) and (`branchId`, `vendor.id`, `paidOn` desc).

**Audit.** Each change writes its audit entry in its own transaction; the details of `expense.*` entries are read with
`expenses.approve` at the branch, of `payout.*` entries with `expenses.pay` there; `banking.*` entries (settings: the
account's name, bank and last digits, never the number) by every audit reader (`AUDIT_DETAIL_NEEDS`, D22).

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
`functions/test/emulator/finance.test.ts` (D110–D112): straight to To pay and with approval on, a vendor from the
list or a one-off payee, a vendor's bill number twice and two at once, the reason without an order and the categories
that need none, cancelling; paying in parts with TDS and an account (who may, another branch, every refusal, a replay,
two at once, the audit entry), from the petty cash; correcting and reversing (own or `finance.manageAll`, the petty
cash given back); the lists of bills (both kinds, a bill paid before payments were records) and payments; each kind
paid where its module is on; the bank accounts (sealed, by branch, closed, two at once); vendors' PAN and documents;
orders raised by Librarians and Accountants and sent on WhatsApp. `apps/web/src/test/expenses.test.tsx` covers the
Purchases & payments page (the Bills tab, paying in part with TDS, the old addresses).
