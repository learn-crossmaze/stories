# StoryMaze — Purchasing

How the branches buy books and other items. The organization keeps a list of **vendors**; a branch raises a
**purchase order** for a vendor with lines of books (a title in the catalogue, or a new ISBN looked up) and other
items, each with its quantity and, where known, price, discount and GST; the order is **approved by its total**
(decision D52), **sent to the vendor** (by email with the order as a PDF where email is on, on WhatsApp from the staff
member's own phone, D112, or by hand), its books are **received against its
lines** in Receive books (which makes the copies as before), the **vendor's bill** is recorded against it and checked
against what came and paid with the branch's other bills on **Finance → Purchases & payments** (docs/EXPENSES.md §4,
D111), and the **reports** list the open orders, the deliveries still to come and the spend per vendor.

- Server: `functions/src/purchasing/` — `model.ts` (a vendor, an order and its lines' figures, a delivery, a bill, the
  settings), `vendors.ts`, `orders.ts` (raising, deciding, cancelling, closing, the lists), `send.ts` (the PDF and
  sending it), `pdf.ts` (the PDF's layout), `receiving.ts` (a delivery counted on an order; Receive books calls
  `planOrderReceipt`), `bills.ts`, `reports.ts`, `settings.ts`; the routes in `index.ts`. Receive books:
  `functions/src/inventory/receive.ts`. The states: `functions/src/machines/purchasing.ts`
  ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: the tabs of Purchases & payments (`apps/web/src/admin/finance/`, docs/EXPENSES.md); `apps/web/src/admin/purchasing/` —
  `PurchaseOrdersPage.tsx`, `OrderDialog.tsx`, `PurchaseOrderPage.tsx`, `bills.tsx`, `VendorsPage.tsx`,
  `VendorBillsPage.tsx` (the vendors' bills on the Bills tab), `PurchasingReports.tsx`, `PurchasingSettings.tsx`;
  Receive books' order picker in `apps/web/src/admin/catalogue/BulkAddBooks.tsx`; `apps/web/src/data/purchasing.ts`;
  the words in `apps/web/src/strings/purchasing.ts`.
- Help: the _Purchases & payments_ and _Purchasing_ guides (`apps/web/src/help/guides/purchases-payments.ts`,
  `purchasing.ts`).

## 1. The module and who uses it

Everything here is the **`purchasing` module** (_Purchasing_, [MODULE_SWITCHES.md](MODULE_SWITCHES.md)). It came after
the switches, so it is **Off on the live project until a Super Admin switches it on** (`isNew`), for the organization
or for one branch to try first; it is On in the emulators. Where it is off at a branch its actions are refused there
(`MODULE_OFF`), and Receive books offers no order (a delivery naming one is refused with `MODULE_OFF`).

| Permission                          | Who holds it                                                                                 | What it gives                                                                                                                                                                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `purchasing.view`                   | Branch Owner, Senior Librarian, Librarian, Finance Admin, Accountant (and every Super Admin) | the vendors to pick from (name, status and terms; **with all branches**, their contact, GSTIN, address and bank account by its last 4 digits), the branch's orders, deliveries and bills, the PDF, the reports; receiving books against an order (with `copies.manage`) |
| `purchasing.raise`                  | Branch Owner, Senior Librarian, Librarian, Finance Admin, Accountant                         | raising orders at the branch, and changing, sending (once approved) and taking back **their own**                                                                                                                                                                       |
| `purchasing.manage`                 | Branch Owner, Senior Librarian, Finance Admin                                                | raising, sending, cancelling and closing any of the branch's orders, recording other items received, recording and cancelling bills; **with all branches**, adding and changing vendors and their documents                                                             |
| `expenses.pay`                      | Branch Owner, Senior Librarian, Finance Admin, Accountant                                    | recording a vendor's bill against an order, and paying it (docs/EXPENSES.md §4.2)                                                                                                                                                                                       |
| `purchasing.approve`                | Branch Owner, Finance Admin                                                                  | approving or sending back the branch's orders **up to its limit**; **with all branches**, any amount                                                                                                                                                                    |
| `config.manage` (with all branches) |                                                                                              | _Purchasing settings_: the approval amounts, the tolerance on bills, the GSTIN and terms printed on orders, whether bills need approval or a purchase order, the highest TDS rate                                                                                       |

Each is checked at the order's own branch; a vendor belongs to no branch, so changing one needs `purchasing.manage`
for all branches. The menu's _Finance_ group has **Purchases & payments**, whose tab _Orders, bills and payments_
(`/ops/finance`: its own tabs Purchase orders, Bills, Payments, Vendors and Settings, docs/EXPENSES.md §4; one order
at `/ops/purchase-orders/{id}`) sits beside **Purchasing reports** (`/ops/purchasing-reports`); **Purchasing
settings** (`/admin/settings/purchasing`) is under Settings → Master Control. The old addresses open the matching tab:
**Purchase orders** (`/ops/purchase-orders`), **Vendors** (`/ops/vendors`) and **Vendor bills** (`/ops/vendor-bills`).

## 2. Vendors

_New vendor_ (`vendors-save`) takes the name, a contact person, the **phone** (with its area code), the email orders go
to, the **GSTIN** (15 characters; its check character is verified, so a typo is caught), the **PAN** (five letters,
four digits and a letter; **needed for a new vendor**, as TDS on its payments goes against it, unless it is a
**non-resident** (NRI) without one; with a GSTIN it must be the PAN the GSTIN carries), the address, the **payment
terms** (days from the bill's date to pay it, 0 to 180; 0 is on delivery), the bank details, whether its bills need a
**purchase order** (`poRequired`: one without asks why, docs/EXPENSES.md §2), up to 15 **work tags** (_Books_,
_Repairs_: to find it by) and notes. A vendor added before PANs were asked for keeps working without one.

- **No two vendors share a GSTIN, a PAN or a phone number** (`DUPLICATE_VENDOR`, at the field, naming the vendor that has
  it). Each is an index document (`vendorKeys/gstin:{GSTIN}`, `vendorKeys/phone:+91…`) made, moved or removed in the
  same transaction as the vendor; phone numbers are compared however they are written (98765 43210, +91 98765-43210,
  080 2345 6789 as +918023456789).
- **The bank account number is sealed** (`core/secrets.ts`, D23) into `bank.account`; every screen and the audit log
  see only its **last 4 digits** (`HDFC0001234 ••••5678`). Left empty on a change, the one saved stays.
- **Its documents**: a cancelled cheque or passbook page, the PAN card and the GST certificate (`vendors-saveDocument`,
  one of each, a new one replacing the last; `vendors-removeDocument`; `purchasing.manage` for all branches). The file
  is kept privately in Storage (`vendors/{orgId}/{vendorId}/…`, the file register's `vendorDocument`), with a record
  under the vendor (`vendors/{v}/files/{id}`, read by the server only) and its name on the vendor; `vendors-document`
  gives a short-lived link to it to those who read the vendors' details. Stored before the transaction and removed if it
  fails; the one replaced is removed after the commit (D24).
- **Details missing**: the Vendors tab's filter lists the vendors without a PAN (not non-residents), a bank account,
  or the cheque, PAN card or GST certificate their details call for (`missing` on each vendor).
- _No longer used_ (`vendors-setStatus`, `vendorMachine`) makes a vendor inactive: new orders can't name it
  (`VENDOR_INACTIVE`), and the orders and bills it has keep it. _Use again_ brings it back.
- **Who reads what** (D52). A vendor belongs to no branch, so its contact, address, GSTIN and bank details are read
  (`vendors-list`, `vendors-get`, `details: true`) only by those who see purchasing for all branches or keep the list.
  Everyone else who sees purchasing gets what picking a vendor on an order needs: its name, status and payment terms
  (`details: false`); the Vendors page says so. Each order keeps and shows its own vendor's contact (§3), and those who
  send it learn the address it goes to (§6).

## 3. Raising a purchase order

_New purchase order_ (`purchasing-save`) at the branch the console has open takes the **vendor**, the order's date
(not later than today), the date it is **wanted by** (optional), notes for the vendor, and up to 100 **lines**:

- a **book**: a title found in the catalogue (its own title, author and ISBN are kept, whatever the form sent), or an
  ISBN looked up (`books-lookup`) for a title not in the catalogue yet, with its title and author; it is added to the
  catalogue when it comes (§5). The same book on two lines is refused, and so is a catalogue title with no ISBN
  (at its line, `lines.{i}.bookId`: Receive books finds what came by its ISBN, so its copies could never be counted on
  the order; add the ISBN to the title first);
- an **other item** (covers, stationery…) with what it is;
- each with its **quantity** (whole, 1 to 10,000), **price each** (paise, D25; **optional**: left at 0 while it isn't
  known, the vendor's bill gives it, and the order's total counts the lines with a price), **discount** (a percentage
  to two decimals) and **GST** (a rate from the organisation's list under Settings → Master Control → GST rates,
  standard 0, 5, 12, 18, 28 and 40%, D95; printed books are exempt; a line keeps a rate taken off the list later).

Each line's figures are worked out on the server (`model.ts figuresFor`): the price × quantity, the discount on it, GST
on what is left, each rounded once half away from zero (`core/money.ts percentOf`); the order's totals add them up. The
console shows the same figures as they are typed.

_Keep as a draft_ keeps it **being written**; _Send for approval_ sends it (§4). An order is **numbered for the
organization** when first saved, `PO-{YYYY}-00001` (`core/numbering.ts`, kind `purchaseOrder`: one running number per
organization and year). Those who manage the branch's purchasing raise orders, and so do **Librarians and Accountants**
(`purchasing.raise`), who change, take back and send only their own. Only the person who raised a draft changes it; _Take back_ (`purchasing-withdraw`) makes one
waiting for approval a draft again. An order stays at the branch it was raised for, and keeps its vendor's details as
they were when it was raised.

## 4. Approval by amount

When an order is sent, its **approval level** is fixed by its total against the organization's settings, and kept on
the order (a later change of the settings leaves it alone):

| Total (with GST)                                     | Level                       | Who decides                                                           |
| ---------------------------------------------------- | --------------------------- | --------------------------------------------------------------------- |
| up to the **self-approval amount** (standard ₹5,000) | _Approved as it is sent_    | nobody else: it is approved at once, by the person sending it         |
| up to the **branch's limit** (standard ₹50,000)      | _The branch approves_       | someone with `purchasing.approve` at the branch (or for all branches) |
| above it                                             | _Approved for all branches_ | someone with `purchasing.approve` **for all branches**                |

**An order with a line without a price** is never approved as it is sent, whatever its total: its total counts only the
lines with a price, so the amount isn't known yet. It goes to _The branch approves_ at least (or for all branches when
the priced lines already come above the branch's limit, `model.ts levelFor`), and the console says so while it is
written. The vendor's bill then gives the price, and is checked for it (§7, D110).

**Nobody approves an order they raised** above the self-approval amount, Super Admins included (`OWN_ORDER`). A branch
approver opening one above the limit is told so (`ABOVE_LIMIT`). **Approve** (`purchasing-approve`) takes an optional
note; **Send back** (`purchasing-sendBack`) needs a reason and makes it a draft again. Once decided, a second decision is
refused (`ALREADY_DECIDED`): **two approvers at once**, one stands.

_Waiting for your decision_ (`purchasing-toApprove`) lists the orders waiting at every branch the reader approves at (for
someone at some branches only, those within the branch's limit), never their own, the oldest first (at most 300).

**Who is told** (`purchase_order_to_approve`): within the branch's limit the branch's own approvers; those for all
branches when the branch has nobody else who can, and above the limit. The person who raised it is told when it is
approved or sent back (`purchase_order_decided`).

**Settings** (Settings → Finance settings → Purchasing settings, `purchasing-settings` / `purchasing-saveSettings`, `config.manage`
for all branches): the self-approval amount (at most the branch's limit), the branch's limit, the **bill tolerance**
(standard ₹1, §7), the organization's **GSTIN** (printed on orders), the **terms** printed at the foot of every order,
and for every bill (docs/EXPENSES.md): **Bills need approval** (standard off: a bill goes straight to To pay, D110),
**Every bill needs a purchase order** (standard off: those without ask why; the categories marked _No purchase order
needed_ never do) and the **highest TDS rate** a payment may deduct (standard 30%).
Kept in `orgs/{o}/config/purchasing` ([CONFIGURATION.md](CONFIGURATION.md)).

## 5. Receiving against an order

An order is open for deliveries once **approved**, **sent** or **partly received**; it becomes **partly received** with
the first delivery and **received** when every line has come in full.

**Books come in through Receive books** (Collection → Catalogue → Receive books, `copies-receive`, docs/LIBRARY.md), which makes
the copies as it always has (codes, labels, members waiting served first):

1. Under the delivery, **pick the order** (only orders of this branch still open for deliveries, with books still to
   come: `purchasing-receivable`, for those with `copies.manage` and `purchasing.view` at the branch; an order whose
   books are all in, its other items still to come, isn't offered). A link from an
   order's page opens Receive books with it picked (`?order=`).
2. _Fill in what is still to come_ fills the rows with each book line's ISBN, the quantity still to come and
   its price after the discount. Staff change the quantities to what came and scan anything else, or take the books from
   the vendor's invoice instead (_Add from an invoice or Excel_, docs/LIBRARY.md): its prices are read the same way, per
   copy after the discount and before GST.
3. Each row whose title is on a line of the order (or, for a title new to the catalogue, its ISBN) is sent with that
   line (`poLineId`), the order with the delivery (`purchaseOrderId`); a title whose ISBN was corrected in the catalogue
   since the order still finds its line. A title not on the order comes in the same delivery, without a line.

In the same transaction as the copies, the server (`purchasing/receiving.ts planOrderReceipt`) checks that the Purchasing
module is On at the branch, that the caller may see the branch's purchasing, that the order is this branch's and open
for deliveries (`ORDER_NOT_OPEN`), and that **each book is the one on its line** (the same title, or for a new ISBN the
same ISBN: `ORDER_LINE_MISMATCH`); a line for a new ISBN then learns the title it became. **More than is still to come
on a line needs a reason** (`excessReason`, else `MORE_THAN_ORDERED`, naming the title and how many are still to come);
nothing is received when it is refused. The delivery is counted on the lines, kept under the order
(`purchaseOrders/{id}/receipts`, with the copies made), audited `purchase.receive`, and the copies remember the order
(`purchaseOrder {orderId, number}` on each copy).

**Two desks receiving the same line at once:** both transactions read the order; one commits first and the other is
run again on the order as it is now, so together they never take in more than was ordered without a reason (the second
is refused with how many are still to come, and makes no copies).

**Other items** are recorded on the order's page (_Record other items received_, `purchasing-receiveItems`,
`purchasing.manage`): how many of each came, with the same rule for more than ordered.

**Short and excess.** Each line shows what is still to come and what came beyond the order; the order's page lists
them once it is partly received, received or closed. _Close the order_ (`purchasing-close`) says nothing more will come:
with something still to come it needs a reason, and the audit entry lists what was short. _Cancel the order_
(`purchasing-cancel`, with a reason) is for an order nothing came or was billed against (`ORDER_HAS_DELIVERIES`
otherwise: close it instead). **An order billed in advance** (a vendor paid before it delivers, §7) whose delivery never
comes is closed from approved or sent, with the reason; one nothing came or was billed against is cancelled, not
closed (`NOTHING_TO_CLOSE`). The order's page offers whichever of the two applies.

A copy received against an order **can't be deleted as added by mistake** (core/recordDelete.ts): the order counts it
and its bill may have paid for it, so it is retired instead.

## 6. The order as a PDF, and sending it

**Download the PDF** (`purchasing-pdf`, anyone who sees the branch's purchasing) gives the order on an A4 page (more for
a long order, the table's head repeated): the organization's **letterhead** (its logo and brand colour, D30; its GSTIN
from the settings and its PAN from Settings → Master Control → Organisation, D132), the order's number, date, wanted-by date and payment terms, the vendor and where to deliver (the
branch's address), the lines with their price, discount, GST and amount, the totals, the notes and the terms, and who
raised and approved it. A draft, or one waiting for approval, says so in red.

**Send to the vendor** (`purchasing-send`, `purchasing.manage`, for an approved order still waiting for its delivery):

- **By email**, where email is on: a Super Admin has set email up (docs/EMAIL.md §1), the Email module is On at the
  branch, and the organization (or branch) has switched on the email _Purchase order to the vendor_
  (`purchase_order_vendor`, Settings → Notifications; off as standard). Otherwise it is refused in plain words
  (`EMAIL_OFF`); a vendor without an email and none typed: `NO_VENDOR_EMAIL`. It goes to the **vendor's address as it
  is now** under Vendors (one added or corrected after the order was raised counts; the dialog fills it in from
  `purchasing-get`'s `sendTo`, for those who send it), or to the address typed in the dialog. After the commit (D24), the PDF is saved
  under the order (`purchasing/{orgId}/{orderId}/{number}.pdf`, the file register's `purchaseOrderPdf`, owned by the
  order's `pdf.path`) and the email queued once for the request, to the vendor's address with the PDF attached; it is
  sent like every other email (retries, the dead letter, docs/EMAIL.md §3). Sending again (a lost email) leaves the
  order as it is.
- **By hand**: download the PDF, send it on WhatsApp or by post, and mark it as sent.

Either way an approved order becomes **sent**, with how, to whom and the day kept on it (audited `purchase.send`).

## 7. Vendor bills

_Record a bill_ (`purchasing-saveBill`, `purchasing.manage`, against an order approved and not cancelled) takes the
vendor's **bill number**, its **date** (not later than today), the
**due date** (empty: the bill's date plus the vendor's payment terms), how many of each line it bills (the console fills
in what came and isn't billed yet), the **amount with GST** and the GST in it.

**The check** (`bills.ts checkBill`): each billed quantity at the order's price, discount and GST gives what the bill
should come to. A bill is **flagged** when a line is billed beyond what came and wasn't billed before
(`MORE_THAN_RECEIVED`), or its amount is further from the expected one than the organization's **tolerance**
(`AMOUNT_DIFFERS`), or a line was ordered **without a price** (`PRICE_FROM_BILL`: the bill gives its price, so the
amount is compared only with what the lines with a price come to and flagged as well when it is less than that; the
console names the lines), or the vendor's same bill number is already recorded against another of its orders
(`SAME_NUMBER`: one vendor's invoice may rightly cover several orders, so it is **not refused** but flagged, and
the reason says which it is; the same bill entered twice by mistake is cancelled); a flagged bill needs a reason
(`BILL_DIFFERENCE`, saying what differs) and is kept with its flags and the reason, which every list shows. The same
bill number twice on one order is refused (`DUPLICATE`). Bill numbers are compared in capitals without spaces
("inv 101" is "INV101"), per vendor, through an index document made in the bill's own transaction
(`vendorBillKeys/{vendorId}_{number}`, listing the bills with that number; a cancelled bill comes off it, so its number
is free again on its order): two desks recording the same number at once can't both miss it. The billed quantities and
amount are counted on the order. A bill may come before the delivery (paid in advance): it is flagged, with its
reason, and once billed the order is closed rather than cancelled if nothing comes (§5).

Those who pay the branch's bills (`expenses.pay`) record them as well as those who manage its purchasing. A bill is
**to pay** until paid on **Purchases & payments → Bills** (`finance-pay`, docs/EXPENSES.md §4.2), in full or in parts
(**part paid**), with any TDS, the mode, the reference and the company account it left from (asked for by bank
where the branch has one); each payment is a record
of its own, corrected or reversed with a reason, and two payers at once never pay more than is owed. (`purchasing-payBill`,
_Mark as paid_, is gone: a bill marked paid before is recorded once in the register by the maintenance job, marked
as paid before payments were records of their own, and kept as it was, D111.) One
recorded by mistake is **cancelled** with a reason (`purchasing-cancelBill`, not once anything is paid): its quantities
and amount come off the order and the month's spend. `vendorBillMachine`: to pay → part paid → paid (a reversed payment
goes back), to pay → cancelled.

**Vendor bills** (`purchasing-bills`): the branch's bills to pay (the soonest due first), due within a week or
overdue, paid, or all; at most 300, and they export. The Bills tab shows them with the bills without an order
(`finance-bills`).

## 8. Reports

**Purchasing reports** (`purchasing-report`, `purchasing.view`) for one branch, or every branch the reader sees
purchasing at, and a range of up to 12 months:

- **Open purchase orders**: those waiting for approval, approved, sent or partly received, the oldest first, with their
  total, what is still to come (at its share of each line's total) and what was billed; overdue when past the date
  wanted.
- **Pending deliveries**: every line still to come on an order open for deliveries: ordered, received, still to come,
  the date wanted, overdue.
- **Spend per vendor**: by the bills' dates, each vendor's bills (count, amount, GST, paid, still to pay), with a total.

Each table exports as a spreadsheet. The spend comes from a document per branch and month
(`purchaseStats/{branchId}_{month}`), added to in the same transaction as each bill recorded, paid or cancelled, so a
report reads a few documents whatever the number of bills.

## 9. Bills and expenses

Since 2026-12-22 a purchase order's bill and a bill without an order are **one list and paid the same way** (D111,
docs/EXPENSES.md §4): the Bills tab lists both with one status (To pay, Part paid, Paid), and their payments are one
register. A vendor's bill is still checked against its order here and never raised again as an expense; a bill
without an order may name a vendor on the list, and **a vendor's bill number is refused a second time** across both
(`vendorBillKeys`). A vendor's bill is paid by bank, never from the petty cash (`PETTY_PAYMENT`). Each is paid where
its own module is on: a vendor's bill where Purchasing is, so a branch with only Purchasing on pays its vendors.

## 10. Actions, data, audit and tests

| Action                                                    | Kind                                                       | Permission                                                                                                | Input                                                                                                                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vendors-list` / `vendors-get`                            | query                                                      | `purchasing.view` (any branch; the details with all branches, §2)                                         | `orgId, all` / `orgId, vendorId`                                                                                                                                            |
| `vendors-save`                                            | command, audited `vendor.create` / `vendor.update`         | `purchasing.manage` for all branches                                                                      | `orgId, vendorId?, name, contactName, phone, email, gstin, pan, nri, poRequired, tags, address, paymentTermsDays, bank {accountName, bankName, ifsc, accountNumber}, notes` |
| `vendors-saveDocument` / `-removeDocument`                | commands, audited `vendor.document`                        | `purchasing.manage` for all branches                                                                      | `orgId, vendorId, kind` (`CHEQUE`, `PAN`, `GST`)`, file` / `orgId, vendorId, kind`                                                                                          |
| `vendors-document`                                        | query                                                      | `purchasing.view` with the details (§2)                                                                   | `orgId, vendorId, kind` → a short-lived link                                                                                                                                |
| `vendors-setStatus`                                       | command, audited `vendor.deactivate` / `vendor.activate`   | `purchasing.manage` for all branches                                                                      | `orgId, vendorId, status`                                                                                                                                                   |
| `purchasing-list` / `-toApprove` / `-get` / `-receivable` | query                                                      | `purchasing.view` at the branch (`-toApprove`: `purchasing.approve`; `-receivable`: also `copies.manage`) | `orgId, branchId, view` / `orgId` / `orgId, orderId` / `orgId, branchId`                                                                                                    |
| `purchasing-save`                                         | command, audited `purchase.create` / `.update` / `.submit` | `purchasing.manage` or `purchasing.raise` at the branch                                                   | `orgId, branchId, orderId?, vendorId, orderDate, expectedOn, notes, lines[{kind, bookId, isbn, title, author, quantity, unitPriceMinor, discountBp, gstBp}], submit`        |
| `purchasing-withdraw`                                     | command, audited `purchase.withdraw`                       | the person who raised it                                                                                  | `orgId, orderId`                                                                                                                                                            |
| `purchasing-approve` / `-sendBack`                        | command, audited `purchase.approve` / `.sendBack`          | `purchasing.approve` at the branch (above its limit: for all branches); never one's own                   | `orgId, orderId, note` / `orgId, orderId, reason`                                                                                                                           |
| `purchasing-cancel` / `-close`                            | command, audited `purchase.cancel` / `.close`              | `purchasing.manage` at the branch                                                                         | `orgId, orderId, reason`                                                                                                                                                    |
| `purchasing-pdf`                                          | query                                                      | `purchasing.view` at the branch                                                                           | `orgId, orderId` → the PDF (base64)                                                                                                                                         |
| `purchasing-send`                                         | command, audited `purchase.send`                           | `purchasing.manage` at the branch, or the person who raised it (`purchasing.raise`)                       | `orgId, orderId, method (EMAIL, WHATSAPP, MANUAL), email, phone` → for WhatsApp the number and message                                                                      |
| `purchasing-receiveItems`                                 | command, audited `purchase.receive`                        | `purchasing.manage` at the branch                                                                         | `orgId, orderId, lines[{lineId, quantity}], excessReason, note`                                                                                                             |
| `copies-receive` (core)                                   | command, audited `copies.receive` and `purchase.receive`   | `copies.manage` at the branch; with an order also `purchasing.view` there                                 | `…, purchaseOrderId, excessReason, items[…, poLineId]`                                                                                                                      |
| `purchasing-bills`                                        | query                                                      | `purchasing.view` at the branch                                                                           | `orgId, branchId, view`                                                                                                                                                     |
| `purchasing-saveBill` / `-cancelBill`                     | command, audited `purchase.bill` / `.billCancel`           | `purchasing.manage` or `expenses.pay` at the branch (cancelling: one's own, or `finance.manageAll`)       | see §7 (paying: `finance-pay`, docs/EXPENSES.md §8)                                                                                                                         |
| `purchasing-report`                                       | query                                                      | `purchasing.view` (the branches they cover)                                                               | `orgId, branchId?, from, to`                                                                                                                                                |
| `purchasing-settings` / `-saveSettings`                   | query / command, audited `config.purchasing`               | `purchasing.view` or `config.manage` / `config.manage` for all branches                                   | `orgId, selfApproveMinor, branchLimitMinor, billToleranceMinor, gstin, terms`                                                                                               |

Every `vendors-*` and `purchasing-*` action is in the `purchasing` module and every command takes a `requestId`
(replayed, never repeated). Refusals in plain words: `DUPLICATE_VENDOR`, `VENDOR_INACTIVE`, `NOT_DRAFT`, `OWN_ORDER`,
`ABOVE_LIMIT`, `ALREADY_DECIDED`, `NOT_PENDING`, `ORDER_NOT_OPEN`, `ORDER_LINE_MISMATCH`, `MORE_THAN_ORDERED`,
`ORDER_HAS_DELIVERIES`, `NOTHING_TO_CLOSE`, `NOT_OPEN`, `BILL_DIFFERENCE`, `NO_VENDOR_EMAIL`, `EMAIL_OFF`, `DUPLICATE`,
`BRANCH_ARCHIVED`.

| Where                                               | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orgs/{o}/vendors/{id}`                             | name, nameLower, contactName, phone, email, gstin, address, paymentTermsDays, bank {accountName, bankName, ifsc, last4, account (sealed)}, notes, status, createdBy, created/updated at                                                                                                                                                                                                                                                                                                                                            |
| `orgs/{o}/vendorKeys/{gstin:…, phone:…}`            | vendorId, name: the duplicate index                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `orgs/{o}/purchaseOrders/{id}`                      | number, branchId, vendor {id, name, gstin, phone, email, address, paymentTermsDays}, orderDate, expectedOn, notes, lines[{lineId, kind, bookId, isbn, title, author, quantity, unitPriceMinor, discountBp, gstBp, grossMinor, discountMinor, taxableMinor, gstMinor, totalMinor, receivedQty, billedQty}], totals, status, approval {level, selfApproveMinor, branchLimitMinor}, createdBy, submittedAt, decidedBy, decidedAt, decisionNote, sent {method, to, by, on}, pdf {path, bucket}, billedMinor, closeReason, cancelReason |
| `orgs/{o}/purchaseOrders/{id}/receipts/{id}`        | source (COPIES, ITEMS), lines[{lineId, title, quantity, excess}], excessReason, note, by, requestId, at, copies                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `orgs/{o}/vendorBills/{id}`                         | orderId, orderNumber, branchId, vendor {id, name}, billNumber, billDate, month, dueOn, lines[{lineId, title, quantity, expectedMinor}], amountMinor, gstMinor, expectedMinor, differenceMinor, flags (MORE_THAN_RECEIVED, AMOUNT_DIFFERS, SAME_NUMBER), differenceNote, status, createdBy, paid {paidOn, reference, by}, cancelReason                                                                                                                                                                                              |
| `orgs/{o}/vendorBillKeys/{vendorId}_{number}`       | vendorId, billNumber (in capitals, without spaces), bills.{billId} {orderId, orderNumber}: the vendor's bills with that number not cancelled                                                                                                                                                                                                                                                                                                                                                                                       |
| `orgs/{o}/purchaseStats/{branchId}_{month}`         | billedMinor, gstMinor, count, paidMinor, vendors.{vendorId} {name, billedMinor, gstMinor, count, paidMinor}                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `orgs/{o}/config/purchasing`                        | selfApproveMinor, branchLimitMinor, billToleranceMinor, gstin, terms                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `orgs/{o}/counters/purchaseOrder:PO-{YYYY}-#`       | the running number                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Storage `purchasing/{orgId}/{orderId}/{number}.pdf` | the PDF last emailed to the vendor (private)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `orgs/{o}/copies/{id}.purchaseOrder`                | the order a copy was received against                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

All are read and written only by the functions (the rules deny clients; `config/purchasing` is readable in the
organization, as every config document; a rules test checks the rest). Composite indexes: `vendors` (`status`,
`nameLower`); `purchaseOrders` (`branchId`, `createdAt` desc), (`branchId`, `status`, `createdAt` desc), (`status`,
`submittedAt`), (`status`, `approval.level`, `branchId`, `submittedAt`), (`status`, `orderDate`), (`branchId`, `status`,
`orderDate`); `vendorBills` (`branchId`, `createdAt` desc), (`branchId`, `status`, `dueOn`), (`branchId`, `status`,
`dueOn` desc).

**Audit.** Each change writes its audit entry in its own transaction; the details of `vendor.*` and `purchase.*`
entries are read with `purchasing.view` at the branch (a vendor's, with no branch, need every branch;
`AUDIT_DETAIL_NEEDS`, D22). A vendor's entries never hold the account number.

**Tests.** `functions/test/emulator/purchasing.test.ts`: vendors kept by those for all branches, duplicates by GSTIN and
phone refused at their field, the account sealed and shown by its last digits, **the details only for all branches**
(a branch's people get the name, status and terms), a replay making one vendor, made inactive and active again (a
replay, those who may not), an inactive vendor refused; orders raised at the branch (refused for a role without the
right, at another branch and for a stranger), numbered for the organization, their figures, a catalogue title without
an ISBN refused at its line, a replay; **taking back** (only by the person who raised it, while it waits, a replay, the
audit entry, at once with an approval); **approval by amount** (as sent, the branch, all branches, `ABOVE_LIMIT`,
`OWN_ORDER`, sent back by an approver at the branch only and sent again, a replay, two deciding at once, who is told,
the settings, read and changed, a replay); the lists, one order and what each reader may do with it; sending
(`EMAIL_OFF` until email is set up and switched on, the PDF stored and attached, `NO_VENDOR_EMAIL`, **the vendor's
email added after the order counts**, by hand); **receiving** (Receive books' list of orders for those who receive
copies at the branch, counted on the lines, a new ISBN's line learning its title, the other items with a replay, at the
order's branch only, more than ordered and a closed or draft order refused, `ORDER_LINE_MISMATCH`, `MORE_THAN_ORDERED`
with nothing received, with a reason, another branch, the module off, **two desks receiving the same line at once**, the
copy delete refused); cancelling (a replay, another branch, at once with a delivery) and closing with what was short,
**an order billed in advance whose vendor never delivers closed, not cancelled**, `NOTHING_TO_CLOSE`; **bills**
(matched, flagged with a reason, `BILL_DIFFERENCE`, a replay, two payers at once, cancelled with a replay, at the
branch only, **the vendor's same bill number on another order flagged, refused twice on one order, freed when
cancelled, two desks at once**) and the reports. `functions/test/unit/purchasing.test.ts` (GSTIN, phone keys, the
figures, approval levels, a delivery, a bill's check and its number, the months, the PDF, long notes and terms running
on to the next page), `functions/test/emulator/routesClosed.test.ts`, `firebase/rules-tests/firestore.rules.test.mjs`,
`apps/web/src/test/purchasing.test.tsx` (the figures, vendors with and without their details, raising an order, a
catalogue title without an ISBN, approving and sending to the vendor's current email, a bill) and
`apps/web/src/test/bulkReceive.test.tsx` (Receive books against an order, a line found by its title).
