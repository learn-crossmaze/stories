# StoryMaze — TDS

**TDS** (tax deducted at source) is what the organisation keeps back from a payment and pays to the government on the
payee's behalf. StoryMaze deducts it in two places: on **payments to vendors** (Finance → Purchases & payments,
[EXPENSES.md](EXPENSES.md) §4) and on **salaries** (the payroll's income tax, [HRMS.md](HRMS.md)). Finance → **TDS**
brings both together (D132):

1. **Deducted**: the year's TDS by quarter, month and section, each deduction with its challan or its due day.
2. **Challans**: the challan each month's TDS was deposited with (BSR code, date, serial number, amounts), linked to
   the deductions it paid.
3. **Returns**: the quarterly statements, **26Q** (vendors), **27Q** (non-resident vendors) and **24Q** (salaries),
   marked filed with their token number.
4. **Vendor limits**: the vendors near or over a section's limit, with any TDS not deducted.
5. **Settings**: the deductor's address and person responsible, and the sections with their rates and limits. The
   organisation's TAN, PAN and registered name are its own, kept under Settings → Master Control → Organisation (§2).

The quarter's **workbook for the CA** (Excel, laid out as LITMUS lays out its TDS workbook) and a monthly **deposit
reminder** complete it.

- Server: `functions/src/tds/` — `rules.ts` (pure: financial years and quarters, due days, late interest, forms,
  sections and their limits, the advice on a payment), `settings.ts` (the deductor and the sections), `deductions.ts`
  (a payment's or a payroll run's deduction, the year's list), `challans.ts` (record, correct, cancel), `returns.ts`,
  `queries.ts` (the overview, the payment form's advice, the workbook), `reminder.ts` (the deposit reminder); the
  routes in `index.ts`. States: `functions/src/machines/tds.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- What a payment keeps for TDS (its base, its financial year, the vendor's year) is written by
  `functions/src/expenses/payments.ts` (§3).
- Web: `apps/web/src/admin/tds/` (`TdsPage.tsx`, `TdsSettings.tsx`, `PayAdvice.tsx` on the payment form,
  `workbook.ts`); `apps/web/src/data/tds.ts`; the words in `apps/web/src/strings/tds.ts`.
- Help: the _TDS_ guide (`apps/web/src/help/guides/tds.ts`).

## 1. The module and who uses it

Everything here is the **`tds` module** (_TDS_, [MODULE_SWITCHES.md](MODULE_SWITCHES.md)), organisation-wide (one
TAN files every branch). It came after the switches, so it is **Off on the live project until a Super Admin switches
it on** (`isNew`, D37); it is On in the emulators. Where it is off its actions are refused (`MODULE_OFF`), the menu
leaves the page out, the payment form shows no advice and the reminder sends nothing. TDS typed on a payment by hand
is kept whatever the switch.

| Permission          | Who holds it                                     | What it gives                                                                                                                                       |
| ------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tds.view`          | Branch Owner, Finance Admin, Accountant          | the deductions of the branches one sees, the challans all of whose branches one sees; with all branches the returns, vendor limits and the workbook |
| `tds.manage`        | Branch Owner, Finance Admin, Accountant          | record challans for the deductions of one's branches, correct or cancel one's own; with all branches the settings and the returns                   |
| `finance.manageAll` | Branch Owner, Senior Librarian, Finance Admin    | also correct or cancel a challan someone else recorded (with `tds.manage` over its branches)                                                        |
| `expenses.pay`      | those who pay bills ([EXPENSES.md](EXPENSES.md)) | the advice on the payment form (§3), which shows the vendor's PAN and what they were paid this year across branches                                 |

A **salary deduction** belongs to the branch of its payroll run; head office's run (no branch) only to someone who
sees TDS for every branch. The advice on the payment form shows a vendor's year across branches to those
who pay at one branch: the vendor's PAN is already shown to them, and the figures are what the TDS on their payment
depends on; this is accepted.

## 2. Settings: the deductor and the sections

**The deductor is the organisation.** There are no separate legal entities (D132): its **registered name**, **PAN**
and **TAN** are the organisation's own, kept once in the Organisation section of Master Control (`config/control`,
D95; read through `core/orgTax.ts`), set by those who keep Master Control for every branch (`config-setControl`,
`config.manage`, audited as `config.control`). They are there
whether TDS is on or not: purchase orders print the PAN ([PURCHASING.md](PURCHASING.md)), and TDS reads them for the
challans, the returns and the workbook (the organisation's name stands in for an empty registered name). TDS →
Settings shows them, with a link to where they are changed. Until a TAN is entered, challans are refused (`NO_TAN`) and
the page says so.

`orgs/{orgId}/config/tds` keeps the rest of the **deductor** (the address, the person responsible and their
designation, which the returns carry) and the **sections**.

A **section** has its code (`194C`, `194JB`, `194I(B)`), what it is for, its **rate**, a rate for **individuals and
HUFs** where it differs (a PAN's fourth letter `P` or `H`), the rate **without a PAN** (section 206AA: 20%, or 5% for
194Q), its limits (a **single payment**, a **year**, a **month**), whether TDS is due only on the part **above** the
yearly limit (194Q), whether it is for **non-residents** (filed in 27Q), the **vendor work tags** it suits, and whether
it is **offered**. Rates are in basis points, limits in paise. The standard sections, as in force for 2026-27 (checked
with the CA before use; the Income-tax Act, 2025 gives them new codes from April 2026):

| Section   | For                                         | Rate               | Limits                                |
| --------- | ------------------------------------------- | ------------------ | ------------------------------------- |
| `194C`    | contractors (printing, binding, transport…) | 2%; individuals 1% | ₹30,000 a payment or ₹1,00,000 a year |
| `194JB`   | professional services                       | 10%                | ₹50,000 a year                        |
| `194JA`   | technical services                          | 2%                 | ₹50,000 a year                        |
| `194I(B)` | rent of land, buildings, furniture          | 10%                | ₹50,000 a month                       |
| `194I(A)` | rent of plant and machinery                 | 2%                 | ₹50,000 a month                       |
| `194H`    | commission and brokerage                    | 2%                 | ₹20,000 a year                        |
| `194Q`    | purchase of goods (not offered by default)  | 0.1%; no PAN 5%    | on the part above ₹50,00,000 a year   |
| `195`     | payments to non-residents                   | 20%                | none                                  |

Without a PAN every section asks 20% (206AA), unless its own rate is higher. Settings are saved by someone with
`tds.manage` for every branch (`tds-saveSettings`, audited as `config.tds`); a section's code appears once. A payment
keeps the section and rate it was made with whatever changes later. docs/CONFIGURATION.md lists these settings.

## 3. Deductions

A **deduction** is one of:

- a **payment to a vendor** with TDS (`billPayments`, status `RECORDED`, `tdsMinor > 0`, read by its `tdsFy`): key
  `P_{paymentId}`, its
  section, the vendor as deductee (company `01` or other `02`, by the PAN's fourth letter), filed in **26Q**, or
  **27Q** when the vendor is a non-resident;
- an **approved payroll run** (a branch's month, or head office's) with income tax (`payrollRuns`, status
  `APPROVED`, `totals.tds > 0`): key `R_{runId}`,
  section `192`, filed in **24Q**, dated the month's last day, its amount the run's gross.

**Money:** TDS is deducted and deposited **in whole rupees** (section 288B). The payment form rounds the TDS worked
out from the rate to the nearest rupee (`wholeRupees`, `core/money.ts`), and a payment whose TDS has paise is refused
(a payment recorded before then may keep the TDS it has when it is corrected for something else).
A payment's **base** (`baseMinor`) is its share of the bill's amount before GST (`prorate` of the taxable amount by
what the payment settles); TDS is worked out on it. Payroll keeps whole rupees already.

**A payment's year:** each payment keeps its financial year (`fy`) and, with TDS, `tdsFy`; correcting it moves them.
`vendorYears/{vendorId}__{fy}` adds up, per vendor and year, the base paid, the TDS, each month's base and each
section's base and TDS, written in the same transaction as the payment, its correction and its reversal (and by
_Earlier payments_, [EXPENSES.md](EXPENSES.md)). The advice and the vendor limits read it.

**Payments recorded before payments kept their year** (the first months of Purchases & payments) have no `fy`,
`tdsFy` or `baseMinor` and were never counted in `vendorYears`. Once, the maintenance job gives each its year and its
base (the bill's amount before GST in proportion), and adds a payment that stands to its vendor's year
(`expenses/paymentYears.ts`, `givePaymentsTheirYears`, marked done in `platform/paymentYears`); from then on its TDS is
a deduction like any other. Until then, correcting or reversing such a payment takes nothing off the vendor's year
(it never counted there): a correction counts it from then on (`countedInYears`).

**The advice on the payment form** (`tds-payAdvice`, where the module is on): the sections offered; the one suggested
(the section most of the vendor's payments this year were under, else the first whose work tags match the
vendor's, or the non-resident section for a non-resident vendor); the
vendor's year so far; and, for the section chosen, whether TDS is due on this payment: when the payment is over the
single-payment limit, or the year (with this payment) is over the yearly limit, or the month over the monthly one. On
crossing the yearly limit the form says so and offers the TDS not deducted on the year's earlier payments
(`catchUpMinor`). It fills the payment's section, rate and TDS once; they can still be changed by hand. The advice is
TDS on all that is still owed, so where the payment settles all of it (the amount the form starts with), filling the
TDS also sets the amount paid to what is owed less the TDS, and choosing no TDS puts it back.

**Deposited TDS stays put:** once a payment's deduction is linked to a challan (`tdsLinks/P_{paymentId}`), correcting
its TDS, section or date, or reversing it, is refused (`TDS_DEPOSITED`) until the challan is corrected or cancelled.
`expenses/payments.ts` reads the link through `tdsLinkRef`, so the expenses module needs nothing from this one.

## 4. Challans and the deposit reminder

TDS deducted in a month is due by the **7th of the next month**; March's by **30 April**. Late deposit costs
**interest at 1.5% a month or part of a month** from the day of deduction (section 201(1A)); the page and the
workbook show an estimate per deduction and the challan form a total.

A **challan** (ITNS 281, `tdsChallans/{id}`, numbered `TDSC-00001`) is recorded by someone with `tds.manage` over every
deduction it pays (`tds-recordChallan`): the **BSR code** (7 digits), the **date of deposit**, the **serial number** (5
digits) — together the challan identification number (CIN), unique through `tdsChallanKeys/{bsr}_{date}_{serial}` —
the CRN where the portal gave one, the minor head (200, or 400 on regular assessment), the tax, surcharge, cess,
interest, fee and others **in whole rupees**, the mode, the bank and remarks. Refused when:

- a deduction is already linked to another challan (`TDS_DEPOSITED`), was reversed or changed (`NOT_PENDING`), or is
  outside one's branches;
- the deductions are of more than one return or kind of deductee (`TDS_MIXED`: one challan, one minor head and code),
  or of more than one financial year (also `TDS_MIXED`: a challan is paid for one assessment year, so March's TDS,
  due 30 April, and April's go on two);
- the date is in the future or before the latest deduction;
- the tax, surcharge and cess together differ from the deductions' TDS, rounded to the rupee (`TDS_AMOUNTS_DIFFER`);
- the same CIN was recorded (`CHALLAN_RECORDED`), or no TAN is set (`NO_TAN`).

Each deduction gets a link (`tdsLinks/{key}`: the challan, its number, the date, its TDS and, from 2026-12-24, the deduction's month, which the Dashboard's TDS card sums by: INSIGHTS.md §2a). A challan is **corrected**
with a reason by whoever recorded it, or by someone with `finance.manageAll` (`tds-correctChallan`): its numbers and
amounts, and deductions added or taken out (the CIN index and the links move in the same transaction). It is
**cancelled** with a reason (`tds-cancelChallan`): its links and CIN index go, and its deductions are to deposit again.
Both are audited (`tds.challanRecord`, `tds.challanCorrect`, `tds.challanCancel`).

**The reminder** (`reminder.ts`, in the branch morning job, gated by the module): from **5 days before** the due day,
each person with `tds.manage` is told what is still to deposit for the previous month at the branches they cover
(head office's payroll: those who cover every branch), once a month (the notice `tds.due` is keyed by the
organisation and the month, so someone who records challans for two organisations is told of each).

## 5. Returns

The quarterly statements are filed by the CA: **26Q** for TDS on payments to residents, **27Q** for non-residents,
**24Q** for salaries. They are due by the 31st of the month after the quarter (31 July, 31 October, 31 January) and by
**31 May** for January–March. Once the quarter is over, someone with `tds.manage` for every branch marks a return filed
(`tds-recordReturn`, `tdsReturns/{fy}_Q{n}_{form}`) with the day and the 15-digit **token number** of the
acknowledgement; before the quarter ends it is refused (`QUARTER_NOT_OVER`). A correction statement is marked again
with a reason; the last ten earlier filings are kept on the record. Audited as `tds.returnFiled` and `tds.returnCorrect`.

## 6. The workbook for the CA

_Export for the CA_ (someone with `tds.view` for every branch, a quarter chosen; `tds-workbook`, audited as
`tds.exported`) saves `TDS-{TAN}-{fy}-Q{n}.xlsx` with these sheets:

- **Summary**: the deductor, the quarter, each section's deductions, amount paid, TDS, deposited and not deposited, and
  each return's due day, filing day and token.
- **26Q / 27Q deductee details**: one row per deduction with the columns of the return's deductee annexure
  (section, deductee code, PAN or `PANNOTAVBL`, name, date paid, amount, rate, tax, surcharge, cess, total, date
  deducted, date deposited, BSR code, challan serial, the reason for a higher deduction), and the bill, payment and
  branch to check it against.
- **24Q deductee details**: 24Q's annexure lists employees, so for someone who sees every payslip one row per employee
  and month (their PAN, or `PANNOTAVBL` for one without, as the employees sheet shows it), with the payroll month's
  challan; for anyone else one row per payroll month and branch, named as the month's total, with no PAN (it is no
  one's: not `PANNOTAVBL`) and a note that the return needs each employee. _Not deposited_ shows no PAN for a payroll
  month either.
- **24Q employees**: each employee's gross and TDS by month, from the payslips, for someone who sees every payslip
  (`payslips.viewAll`); the PAN in full only for someone who sees private employee details
  (`employees.privateData`; read from the employee's `private/ids`, where the full numbers are kept apart, docs/HRMS.md
  §6), else its last four characters.
- **Challans** of the quarter and **Not deposited**, with each deduction's due day and interest to date.

## 7. Vendor limits

_Vendor limits_ (someone with `tds.view` for every branch: a vendor's year counts across branches) lists, for the year
chosen, each vendor and section where the vendor is **over a limit with TDS short** (what the section asks on the year,
or the month, less what was deducted), or **near the yearly limit** (80% or more). The figures come from
`vendorYears` (§3).
