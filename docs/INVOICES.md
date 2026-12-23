# StoryMaze — Receipts, GST invoices and member discounts

What a member gets for the money they pay, and what staff may take off it. **Every payment a member makes has a
receipt** with its own number (core billing, §2). Where the branch is registered for GST, **the same payment also
gets a tax invoice**, and a refund of it **a credit note**, numbered without gaps for each financial year and never
changed once issued (the _GST invoices_ module, §3–§5, decision D53). Staff can give a **member discount** from a fixed
list when they sell a plan; one above the organization's limit waits for a second person before the payment is taken
(the _Member discounts_ module, §6, D55). The **monthly GST summary** sums the month up for the return (§7).

- Server: `functions/src/billing/receipts.ts` (receipts, their PDF and the receipt email), `functions/src/invoices/`
  — `model.ts` (settings, a document, the tax terms at a branch), `issue.ts` (issuing invoices and credit notes in
  the payment's or refund's transaction), `pdf.ts` (their PDF), `settings.ts`, `documents.ts` (the list, one PDF, the
  monthly summary), the routes in `index.ts`; `functions/src/billing/discounts.ts` (the list, approvals, reports) and
  `functions/src/billing/sale.ts` (what a sale comes to: the discount, GST on top, the rewards, the deposit top-up);
  `functions/src/core/gst.ts` (GSTIN checks, tax inside or on top of a price, the CGST/SGST/IGST split);
  `functions/src/core/numbering.ts` (`receipt` pattern, `reserveSeriesNumber`). The states:
  `functions/src/machines/discounts.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/invoices/` — `InvoicesPage.tsx` (Tax invoices, the monthly summary), `GstSettings.tsx`
  (Settings → Finance settings → GST invoices), `Discounts.tsx` (Member discounts and _Discounts given_), `DiscountApprovals.tsx`;
  a payment's buttons in `apps/web/src/admin/members/papers.tsx`; the sale dialog in `admin/members/memberDialogs.tsx`;
  the member area's _Papers_ column in `apps/web/src/member/MembershipPage.tsx`; `apps/web/src/data/invoices.ts`;
  the words in `apps/web/src/strings/invoices.ts`.
- Help: the _Tax invoices and GST_ and _Member discounts_ guides (`apps/web/src/help/guides/tax-invoices.ts`,
  `member-discounts.ts`) and the receipt task of _Plans and payments_.

## 1. Modules and who uses them

| Part                                                | Module                           | On the live project                                  |
| --------------------------------------------------- | -------------------------------- | ---------------------------------------------------- |
| Receipts (§2)                                       | none: core billing               | always                                               |
| GST invoices, credit notes, the summary (§3–§5, §7) | `invoices` (_GST invoices_)      | **Off until a Super Admin switches it on** (`isNew`) |
| Member discounts (§6)                               | `discounts` (_Member discounts_) | **Off until a Super Admin switches it on** (`isNew`) |

Both modules can be switched on for the organization or for one branch ([MODULE_SWITCHES.md](MODULE_SWITCHES.md));
they are On in the emulators. Where _GST invoices_ is off at a branch its payments get receipts only; where _Member
discounts_ is off, a sale naming a discount is refused (`MODULE_OFF`) and the sale dialog offers none.

**Switching _GST invoices_ off at a branch after it issued documents:** the documents stay (they are never changed or
deleted), and a refund of an invoiced payment still gets its credit note (§5). But the console's routes of the module
follow the switch at the document's own branch (`invoices-pdf`, the list), so staff there can't open those documents
until it is On again; a member still downloads theirs from their account (`me-invoice` is a member-area route, not the
module's), and the monthly summary is read by those with all branches. A plan sold there with GST added on top can't
be paid while the switch is off (§3).

| Permission                        | Who holds it                                             | What it gives                                                                                                               |
| --------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `payments.view` (existing)        |                                                          | a payment's receipt, at the payment's branch                                                                                |
| `invoices.view`                   | Branch Owner, Senior Librarian, Librarian, Finance Admin | the branch's tax invoices and credit notes and their PDFs; **with all branches**, the monthly GST summary                   |
| `invoices.configure`              | Branch Owner, Finance Admin (**for all branches only**)  | Settings → Finance settings → GST invoices: the registration, the charges, whether prices include tax, a branch's own GSTIN |
| `discounts.manage`                | Branch Owner (**for all branches only**)                 | the discount list and the approval amount                                                                                   |
| `discounts.approve`               | Branch Owner, Senior Librarian, Finance Admin            | deciding the discounts above the limit at the branch; the _Discounts given_ report                                          |
| `subscriptions.manage` (existing) |                                                          | giving a discount from the list when selling a plan                                                                         |

`invoices.configure` and `discounts.manage` are organization-wide (`orgWide` in `permissions.json`): a GST
registration and the discount list belong to the organization, so a Branch Owner of one branch can't change them,
not even for their own branch (D54). The menu: **Tax invoices** (`/ops/invoices`, under _Finance_), **Member
discounts** (`/ops/discounts`) and **Discount approvals** (`/ops/discount-approvals`), the tabs of _Finance → Member
discounts_, **GST invoices** (`/admin/settings/gst-invoices`, under Settings → Finance settings).

## 2. Receipts

Every payment a member makes (a plan at the counter or online, a renewal, an upgrade, a home delivery fee) is numbered
from its **branch's receipt series for the financial year** — `{BRANCH}-R{FY}-{SEQ:5}`, e.g. `CEN-R2627-00001` for
Central's first receipt of April 2026 to March 2027 — in the payment's own transaction ([NUMBERING.md](NUMBERING.md)).
The payment keeps what its receipt prints (`receipt`: number, what was paid for, what came off it by name — a plan
offer, the member discount, a referral reward, an upgrade's credit for the days left — and the deposit held after
it), so the receipt never changes when the plan or the member does. A payment is only applied for exactly what is due,
so the receipt prints _Balance due: Nil_. Its stamp says _Refunded_ once refunds reach the whole payment, _Part
refunded_ before that.

- **Money that couldn't be applied** (paid online through a link that was cancelled, for the wrong amount, while a
  discount awaited approval, after an upgrade's price lapsed, or for a plan whose GST can't be invoiced now: the
  payment marked `NEEDS_ATTENTION` for finance, [PAYMENTS.md](PAYMENTS.md)) gets a receipt too, numbered from the same
  series in the same transaction, which says the money was received but not yet applied — **and no tax invoice**,
  since nothing was supplied for it. It isn't emailed: finance applies or refunds it and the member hears then.
  Unapplied payments from before this have no receipt.

- **The PDF is made when asked for**, on the organization's letterhead (logo, colour, branch address): staff press
  _Receipt_ on the payment in _Payments & refunds_ or the member's _History_ (`payments-receipt`, `payments.view` at
  the payment's branch); a member presses it in their account (`me-receipt`, their own payments and their wards',
  60 an hour).
- **The receipt email:** where the _Payment receipt_ notification's email is on (Settings → Notifications,
  [EMAIL.md](EMAIL.md)) and the member has an email, the receipt is emailed as a PDF attachment after the commit
  (D24). That copy is saved in the file register (`receiptPdf`, `receipts/{orgId}/{paymentId}/{file}`) and queued once
  per payment (`receiptEmail` on the payment); one whose step didn't finish is finished by the hourly billing job.
- A receipt is not a tax document and changes nothing anyone relies on, which is why it is core billing and not a
  module. Payments from before receipts came have none (their row shows no _Receipt_ button).

## 3. GST settings

Kept in `orgs/{orgId}/config/invoices` and set under **Settings → Finance settings → GST invoices** (`invoices-settings`,
`invoices-saveSettings`, `invoices-saveBranch`; audited as `config.invoices` and `config.invoices.branch`):

- **The registration:** legal name, GSTIN (15 characters, its check character tested), state of registration (must
  be the state the GSTIN's first two digits name), registered address, the **invoice series** and a **different
  credit note series** (up to 6 capitals, digits, `/` or `-`; `INV/` gives `INV/2627/00001`). **No registration: no
  invoices** — payments get receipts only (the standard).
- **A branch's own registration** (a branch overrides value, D31): a branch registered in another state, or on its
  own GSTIN, issues on it with its own series; the others use the organization's.
- **Each kind of charge:** the SAC code and GST rate printed on its lines — _membership plans_ (`SUBSCRIPTION`) and
  _home delivery fees_ (`DELIVERY_FEE`).
- **Whether plan prices include GST** (standard: yes). Yes: the price members see is what they pay, the tax worked out
  inside it. No: **GST is added on top when a plan is sold** (the sale's figures, §6, show it; the plan's
  `amountDue` carries `taxMinor` and `taxRateBps`). **Delivery fees always include it.** Each invoice line says which
  (`taxAdded`), and the PDF says so line by line, whatever the setting is now.
- **GST on top is charged only with its invoice.** The tax is fixed when the plan is sold, but the invoice is issued
  when it is paid. If by then the branch no longer issues invoices (the module was switched off there, or the GSTIN
  removed), the payment is refused (`GST_TERMS_CHANGED`: at the counter, and no payment link or QR code is made) and
  money that still arrives online is held for finance (`NEEDS_ATTENTION`, with a receipt and no invoice, §2). Cancel the
  plan and sell it again, or switch GST invoices back on. So the member is never charged GST without a tax invoice,
  and the summary never misses tax collected.
- **Security deposits are never taxable** — they are given back — so they never appear on an invoice (the receipt
  shows them).

A change applies from the next payment; documents already issued keep the registration, rates and place of supply
they were issued with.

## 4. Tax invoices

Issued **in the payment's own transaction** wherever the _GST invoices_ module is On at the branch and a registration
applies there (`invoices/issue.ts`, `invoiceCapture`): one per payment (`orgs/{orgId}/invoices/inv_{paymentId}`), so a
replay or a webhook delivered twice never issues a second.

- **Numbering:** the registration's invoice series, counted per GSTIN, series and **financial year (April to March)**
  from 1, the number taken in the same transaction as the invoice (`reserveSeriesNumber`): **no gaps, no repeats**,
  also with two payments at the same moment (a test pays two at once and checks the numbers run 1, 2).
- **Lines:** one per taxable charge of the payment (the plan, a delivery fee), with its SAC, rate, taxable value and
  tax. The taxable value is after what came off; the line names each (`deductions`: the plan offer, the member
  discount, a referral reward — the discounts, summed in `discountMinor` — and an upgrade's credit for the days left,
  shown as a credit, not a discount). A shop order's payment (docs/SHOP.md) has one line per item, kind `GOODS`, with
  the item's own HSN code (printed as _HSN_, not _SAC_) and GST rate from the item list rather than the settings'
  charges (2026-12-19). Where the price included tax, the tax is
  worked out inside it (`core/gst.ts`, rounded through `core/money.ts`, D25); where it was added on top, the tax
  charged at the sale is the tax on the invoice.
- **CGST and SGST, or IGST:** the place of supply is the member's state (from their address), else the branch's, else
  the registration's. A member's address is typed freely, so its state is read leniently (`core/states.ts`
  `stateOfAddress`): the full name in any case or spacing (_Tamilnadu_), the state's code (_KA_), older names (_Orissa_,
  _Pondicherry_), "&" for "and", a postal code after it, or the last part after a comma (_Bengaluru, KA_). Where none
  is recognised the invoice records where the place came from (`placeFrom`: `branch` or `registration`), and the
  _Tax invoices_ list and its export say so, for staff to correct the member's address before their next payment. **The same state as the registration: half CGST, half SGST** (an odd paisa split by `core/money.ts`);
  **another state: IGST**.
- **Never changed or deleted:** a mistake or a refund is a credit note (§5). Invoices are read only through the
  server (rules deny clients). The member downloads theirs from their account (`me-invoice`, 60 an hour); staff from
  _Tax invoices_, the payment's row or the member's _History_ (`invoices-pdf`, `invoices.view` at its branch).

## 5. Credit notes

A refund of a payment that has a tax invoice gets **a credit note of its own** from the registration's credit note
series, issued **once the money has actually gone back** (at once for a counter refund, when the gateway confirms it
for an online one), in that transaction, one per refund (`cn_{refundId}`). It names the invoice it reduces. A refund
a second person approved (above the refund limit, D40) gets its credit note the same way, when the approval makes it
(`payments-decideRefund`, `billing/refunds.ts writeRefund`).

- **Only the taxable part is credited:** the part of a refund that came out of the deposit is not on the invoice, so
  it is never on a credit note.
- **The amounts follow the invoice:** each line is credited in proportion to what is refunded, worked out on the
  total credited so far, so the credit notes of an invoice refunded in full add up to the invoice exactly in every
  column (taxable value, CGST, SGST, IGST), however many refunds it took.

## 6. Member discounts

**The list** (`orgs/{orgId}/discounts`, kept by `discounts.manage` for all branches; `discounts-save`,
`discounts-setStatus`): a name, **a percentage (1–100) or an amount off**, the plans it is for (none: every plan),
the dates it is offered (optional), a note for staff; _Put away_ stops offering one. A change never touches a plan
already sold: **the discount given is kept on the plan** (`memberDiscount`: what it was, how much came off, who gave
it, its status).

**Giving one:** in the Subscribe/Renew dialog staff pick from the discounts offered today for that plan
(`subscriptions-create` with `discountId`); staff never type an amount. The dialog shows the server's figures for the
sale (`subscriptions-quote`): the plan's price, the discount, GST added on top where prices leave it out, the referral
reward, the deposit top-up and the total — exactly what the server will charge.

**Approval above the limit:** the organization sets an amount (`config/discounts`, `discounts-saveSettings`;
standard **₹500**). **A discount taking off more than it** is saved with the plan unpaid, _waiting for approval_: no
payment can be taken for that plan (counter, online link or QR are refused with `DISCOUNT_NEEDS_APPROVAL`) until
someone with `discounts.approve` at the branch, **never the person who gave it** (`OWN_DISCOUNT`), decides it under
_Discount approvals_ (`discounts-toApprove`, `discounts-decide`). Approved: the payment can be taken. Rejected (with a
reason): the plan waiting for payment is cancelled, to be sold again. The approvers are told when one is waiting (the
branch's own, or those for all branches where the branch has none other than the giver); the giver is told the
decision. Deciding one already decided is refused (`DISCOUNT_DECIDED`). Each decision is audited.

**On the papers:** the receipt and the tax invoice show the discount by name and amount (with any plan offer and
referral reward; an upgrade's credit is named as a credit).

**Reports:** _Member discounts → Discounts given_ (`discounts-report`, `discounts.approve` or `discounts.manage`):
per discount and branch, the plans paid for with it and how much came off, by the month paid, from figures added up
in each payment's transaction (`discountStats`), ready to export.

## 7. The monthly GST summary

_Tax invoices → Monthly GST summary_ (`invoices-summary`, `invoices.view` for all branches): for each GSTIN, the
month's invoices and credit notes (how many, and their taxable value, tax and total), and the **sales to members (B2C) by tax rate
and place of supply, after credit notes** — what GSTR-1's B2C sections ask for. It reads figures added up as documents
are issued (`orgs/{orgId}/invoiceStats/{gstin}_{month}`), never the invoices themselves. Its export is **one sheet**:
each GSTIN's invoices and credit notes, then its B2C rows by rate and place of supply, then the month's credit notes,
one row each. The month's documents, one row each (with where each place of supply came from), are a separate export
from the _Invoices and credit notes_ tab.

## 8. Switching it on (the owner's steps)

1. A Super Admin switches on **GST invoices** and, if wanted, **Member discounts** under Master Control → Modules (for
   the organization, or one branch to try first).
2. An Owner or Finance Admin with all branches enters the GST details under Settings → Finance settings → GST invoices (ask the
   accountant for the SAC codes and rates), and a branch's own GSTIN where it has one.
3. An Owner with all branches adds the discounts under Finance → Member discounts and checks the approval amount.
4. To email receipts, switch on the _Payment receipt_ email under Settings → Notifications (email must be set
   up, [EMAIL.md](EMAIL.md)).
5. The new indexes (`firebase/firestore.indexes.json`: invoices by month, branch and type, the discount figures by
   branch and month, and payments by their receipt email's state) are published with the backend (`npm run publish:all`, [DEPLOYMENT.md](DEPLOYMENT.md)).
