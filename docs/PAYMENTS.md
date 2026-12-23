# StoryMaze — Payments

## Phase 1: counter payments (DECISIONS D1)

Until the online gateway arrives (Phase 2, Razorpay), subscriptions and deposits are paid at the counter and
**recorded** by staff with `payments.recordOffline`:

- `payments-recordOffline` takes the subscription, method (cash, UPI, card, bank transfer), the gateway/UPI
  reference (required except for cash) and the amount, which **must equal** the amount due.
- In **one transaction** it writes `orgs/{o}/payments/{id}` (status SUCCESS, lines: SUBSCRIPTION + DEPOSIT),
  activates the subscription and posts DEPOSIT_COLLECTED to the deposit ledger, with an audit entry.
- **Idempotent:** a retried request (same `requestId`) returns the first result; a second payment for an already
  active subscription is rejected (tested: exactly one payment, one activation).
- **Cash** taken at the counter is also entered in the branch's **cash book**, in the same transaction, where the
  Cash book module is On there (docs/CASHBOOK.md §2): once per payment, so nobody enters it twice. So are cash
  refunds (`payments-refund`, `deposits-refund`) and delivery fees paid in cash at the counter; a fee a rider took
  in cash at the door is entered when the rider hands it in (`deliveries-handInFees`).
- **Sold and paid in one step:** at the counter, `subscriptions-create` with `payment: {method, amountMinor,
reference}` does the sale and the payment in the same transaction. The caller needs `subscriptions.manage` **and**
  `payments.recordOffline` at the member's branch, and the amount must equal the plan fee plus the deposit top-up the
  server works out; otherwise nothing is written. The subscription is created already ACTIVE (it never waits for
  payment), with the same payment, ledger entry, message and both audit entries (`subscription.create`,
  `payment.recordOffline`) as the two steps. One idempotency record covers both; its result carries `paymentId`,
  `startAt` and `endAt`. Members cannot send `payment` (`me-subscribe` refuses the field). The console's _Subscribe_ /
  _Renew_ dialog shows fee, deposit and total and offers **Take payment**, with **Save unpaid** for collecting online
  or later; staff without `payments.recordOffline` or `deposits.view` keep the two steps
  (tests: `functions/test/emulator/speedMembers.test.ts`, `apps/web/src/test/sellPlan.test.tsx`).
  The dialog sends **one `requestId` for the paid sale for as long as it is open**: if the answer was lost, taking
  the payment again returns the first result, also after the method or reference was corrected. That is what stops
  a repeat, because the server takes a second paid sale under a _new_ request as the member renewing early whenever
  the current term has no more than the plan's `renewalWindowDays` left (TOO_EARLY otherwise, RENEWAL_EXISTS after
  one renewal). With the default window of 30 days a monthly term is inside it from the day it is sold, so two
  counters selling to the same member at once can both be paid (one current term, one next term).
  [OPEN QUESTION for the owner: should a paid sale be refused for a while after the current term was activated?]
- Deposit refunds are recorded as outgoing payments (`direction: OUT`, purpose DEPOSIT_REFUND).
- **Receipts and GST invoices:** every payment a member makes is numbered from its branch's receipt series in its own
  transaction and has a receipt (_Receipt_ on the payment, or the member's account); where the branch issues GST
  invoices the same transaction issues the tax invoice, and a refund of it a credit note once the money has gone back
  (docs/INVOICES.md). A plan with a member discount waiting for approval can't be paid (`DISCOUNT_NEEDS_APPROVAL`,
  docs/INVOICES.md §6), nor one sold with GST added on top while its branch no longer issues tax invoices
  (`GST_TERMS_CHANGED`, docs/INVOICES.md §3).

Amounts are integers in **paise**; currency INR.

## Online payments with Razorpay (per branch)

**Setup (Branches → Payments, `branches.manage`).** Each branch can use its own Razorpay account:

- Key ID (`rzp_test_…` for testing, `rzp_live_…` for real money), key secret, webhook secret, and whether Razorpay
  sends links by SMS and/or email. _Test connection_ checks the key with Razorpay.
- Public settings are on the branch (`branches/{b}.payments.razorpay`: enabled, keyId, mode, notifySms,
  notifyEmail, hasWebhookSecret). **Secrets** are in `orgs/{o}/branches/{b}/private/razorpay`, which Security Rules
  deny to every client; only Cloud Functions read them. They are stored sealed with the sealing key
  (`functions/src/core/secrets.ts`, docs/DEPLOYMENT.md §0), so the database console, exports and backups don't show
  them; one saved before sealing is read as it is and sealed on the next save. Secrets are write-only in the console (blank = keep) and
  never written to the audit log. One that can no longer be read (sealed with another key, or copied from elsewhere)
  is not kept by a blank field: saving asks for it again ("The saved key secret can't be read any more"), and
  payments fail until it is entered.
- **Webhook:** Razorpay Dashboard → Account & Settings → Webhooks → Add: URL shown in the dialog
  (`https://asia-south1-<project>.cloudfunctions.net/razorpayWebhook?o=<orgId>&b=<branchId>`), the same webhook secret,
  events `payment_link.paid`, `qr_code.credited`, `refund.processed` and `refund.failed`.

**Collecting (member page → pending subscription → _Collect online_, `payments.recordOffline`):**

- **Send payment link** — `payments-createRequest` (channel LINK) creates a Razorpay Payment Link for the exact
  amount due (7 days), and Razorpay sends it to the member's mobile (SMS) and email. The member pays by UPI, card or
  net banking.
- **Show UPI QR code** — channel QR creates a single-use, fixed-amount UPI QR code (closes after 30 minutes) to scan
  at the counter with any UPI app. If the Razorpay account doesn't have QR Codes enabled, a payment link is shown as
  a QR code instead (channel QR_LINK, not sent by SMS/email).
- Requests are stored in `orgs/{o}/paymentRequests/{razorpayId}` (status OPEN → PAID / CANCELLED). A retried
  request (same `requestId`) or an open request for the same subscription is reused, never duplicated. A retry is
  answered only after the caller's permission (or, for `me-pay`, ownership) is checked, and only for the same
  subscription: a `requestId` never shows a request to anyone else. While one
  call is asking Razorpay, it holds a short claim on the subscription and channel
  (`orgs/{o}/paymentRequestLocks/{subscriptionId}_{LINK|QR}`, lapses after 2 minutes), so two staff pressing _Send_
  at once get one link (the second is told to try again in a moment). If the subscription was paid or cancelled
  while the link was being made, the new link is recorded CANCELLED and cancelled at Razorpay.
- The dialog watches the request live. **The browser is never trusted to report success:** the payment is applied
  only from Razorpay's signed webhook (HMAC-SHA256 of the raw body with the branch's webhook secret) or from
  a status check (`payments-checkRequest`), which asks Razorpay's API directly. A webhook acts only on that
  branch's payment requests and refunds: one of another branch is ignored (`WRONG_BRANCH` / `unknown refund`,
  logged), so one branch's secret can never settle another branch's money.
- **The dialog checks by itself** while a request is open, so the counter does not wait for the webhook (served by
  a function of its own that is usually asleep, and sometimes late or not set up): first about 4 seconds after the
  request is shown, then every 3 seconds for a minute, every 6 seconds up to 2 minutes, then no more
  (`AUTO_CHECK` in `apps/web/src/admin/members/OnlinePayments.tsx`). It also stops when the request is paid or
  cancelled, at its expiry and when the dialog closes; it waits while the tab is hidden or while _Cancel_ or
  _Check payment status_ is running, asks one question at a time, says nothing when a check fails, and gives up
  after three failures in a row or when the person may not see payments at the branch. A check only makes the
  server look: what the dialog shows always comes from the request document, so "paid" and "paid but needs
  attention" arrive together. _Check payment status_ stays for anything the automatic check misses. A check and
  the webhook arriving together record the money once (the second finds the request already paid).
- Applying a payment reuses the counter-payment logic in one transaction: payment record (method `ONLINE_LINK` /
  `ONLINE_UPI_QR`, reference = Razorpay payment id, `gateway` ids), subscription activated, deposit collected into
  the ledger, audit entry. It is **idempotent** (a repeated webhook does nothing). Money that can't be applied —
  the request or the subscription was cancelled, the subscription was already paid, the amount differs, the
  membership is suspended or closed, the deposit is being settled, a member discount still awaits approval, or GST
  was added on top at the sale and the branch no longer issues tax invoices — is recorded with status
  `NEEDS_ATTENTION` for finance to refund or apply by hand; the subscription is not changed. It still gets a receipt
  saying it isn't applied yet, without a tax invoice (docs/INVOICES.md §2).
- _Cancel request_ (`payments-cancelRequest`) asks Razorpay to cancel the link / close the QR code first, outside
  any transaction, then records it if the request is still open. "Already cancelled" at Razorpay counts as done, so
  repeating it is safe; a link that was paid meanwhile can't be cancelled (the payment is applied instead).
- **Cancelling the subscription cancels its links.** `subscriptions-cancelPending` / `me-cancelPending`, and
  suspending or closing the membership (`members-setStatus`, which also cancels a subscription still waiting for
  payment), mark the subscription's open requests CANCELLED in the same transaction and then cancel them at Razorpay
  after the commit. A failure is logged and saved on the request (`gatewayCancelError`, `gatewayCancelFailedAt`)
  until a later try works. When Razorpay didn't answer or failed on its side, the call still succeeds and the
  maintenance job tries again (the command's step after the commit, docs/API.md); a refusal (such as Razorpay's
  "already paid", when the member paid just as it was cancelled) is left to the nightly check (below). A payment
  that still arrives on one is flagged `NEEDS_ATTENTION`, never applied, and the request is no longer marked.
- **Paying cancels the other links.** A counter payment (`payments-recordOffline`) marks the subscription's open
  links and QR codes CANCELLED in its transaction and cancels them at Razorpay after the commit (its result lists
  them as `cancelledRequestIds`); a payment applied online does the same for the subscription's other open
  request. A member who still pays one is flagged `NEEDS_ATTENTION`, never charged twice.
- A counter payment (`payments-recordOffline`) is refused while the membership is suspended or closed, or the
  deposit is being settled (`CANNOT_ACTIVATE`).
- **Shop orders use the same account and webhook (2026-12-19, docs/SHOP.md §3).** `me-shopPay` makes a Razorpay
  payment link on the order's branch whose notes say `kind: shop`; the webhook (`billing/online.ts`) checks the
  signature with the branch's secret as for plans and hands a paid link of another kind to what registered it
  (`core/gateways.ts`, so billing never imports the shop). The shop records the payment (no subscription; one
  `GOODS` invoice line per item) and marks the order PAID once. A shop payment that can't be applied (the order was
  cancelled or already paid, or the amount differs) is recorded `NEEDS_ATTENTION` like a plan's.

## Refunds

**Where:** Operations → Members → **Payments & refunds** (`payments.view`), or _Refund_ on a payment in the
member's History tab. The page lists the branch's payments received, the ones that **need attention** (money
Razorpay collected that couldn't be applied), and the refunds made. Each tab lists the latest ones (the last 100
payments read for _Received_, 50 for the others).

**Export** (each tab, Excel or CSV): every payment of that tab at the branch, not only the ones listed, read again
500 at a time from the newest, up to 5,000 rows; past that the newest 5,000 are saved and the page says there are
more. _Received_ leaves out the refunds paid out (they are read with the rest and dropped, so no extra index is
needed). Received and Needs attention: date (India time), member, what it paid for, method, reference, amount,
refunded and status; Refunds: date, member, amount, the deposit part, method, reference, status, note, reason and
who recorded it. Amounts are in rupees as numbers. Named `payments-`, `payments-attention-` or
`refunds-<branch>-<date>`.

**Who:** `payments.refund` at the payment's branch: librarians, branch managers, franchise owners and finance. The
amount is up to what is left on the payment (refunds already made, in progress or waiting for approval count). Up to
the branch's **refund limit** nobody else needs to approve it; above it a second person must (below). The limit is
for all the refunds on one payment together: what it has refunded already (made, in progress or approved) plus the
new one, so a large refund can't be split into small ones that each stay under it.

**Refunds above the limit need a second person** (DECISIONS D40). Library rules → _Refunds that need a second person_ sets the limit in
rupees: the organization's (none as standard: every refund is made alone) and, per branch, its own or "Use
organisation setting" (`payments-setRefundLimit`, `config.manage`; stored in paise in `config/refunds`
`approvalAboveMinor` and `branches.{branchId}.approvalAboveMinor`, audited `config.refundLimit`). Above it:

1. _Refund_ says the refund needs approval (and, when the payment has had refunds before, how much) and its button
   reads **Ask to refund ₹…**. `payments-refund` itself refuses a refund that would take the payment's refunds above
   the limit (`REFUND_NEEDS_APPROVAL`), so no screen can go round it, and `payments-requestRefund` refuses one that
   wouldn't ("Refund it directly"). The request (`payments-requestRefund`, `payments.refund`) is checked like a
   refund (amount, deposit part, method) and kept in `refundRequests` as REQUESTED, with what the payment had
   refunded before (`refundedBeforeMinor`); its amount counts against the payment while it waits. A UPI or bank
   transfer is asked for **without a reference**: it is sent only once approved. Those who may
   approve refunds at the branch are told (`refund.requested`; never the person who asked).
2. **Waiting for approval** (a tab on Payments & refunds, with its count) lists the branch's requests, oldest first.
   Someone else holding `payments.approveRefund` at the branch (Branch Owner, finance) **approves** or **rejects**
   it, a rejection with a reason (`payments-decideRefund`). The person who asked can't decide it (they may
   **withdraw** it instead, `payments-withdrawRefundRequest`), and two people deciding at once get one decision
   (`ALREADY_DECIDED` for the other).
3. **No money moves before the approval.** On approval the amount, deposit part and payment are checked again and
   the refund is made as above, its id `rf_<refundRequestId>`: a counter refund is recorded (SUCCESS; for a UPI or
   bank transfer, whoever approves makes the transfer and enters its reference, which the approval needs; cash paid
   back leaves the branch's cash book and an invoiced payment gets its credit note, as for a refund made directly,
   docs/CASHBOOK.md, docs/INVOICES.md §5); a Razorpay
   one is reserved (PROCESSING) in the approval's transaction and Razorpay is asked just **after** it commits. The
   ask is claimed (`gateway.askedAt`) before it is sent, so a retried step checks with Razorpay instead of asking
   twice; no answer leaves it PROCESSING and the step tries again (the nightly check too); a definite refusal marks it
   FAILED and the amount is refundable again. An approved Razorpay refund that was never asked within 12 hours is
   released the same way. One that was asked is given up as never made (no record at Razorpay) only 10 minutes after
   the ask itself (`gateway.askedAt`), however long after the approval that was.
4. Whoever asked is told of the decision (`refund.approved` / `refund.rejected`). If an approved Razorpay refund then
   fails (a refusal, released unasked, or no record at Razorpay), whoever asked and whoever approved are told
   (`refund.failed`, once per refund): nothing reached the member, so ask for the refund again if it is still due. Each step is audited
   (`payment.refundRequest`, `payment.refundApprove`, `payment.refundReject`, `payment.refundWithdraw`).

States: REQUESTED → APPROVED, REJECTED or CANCELLED (withdrawn) ([STATE_MACHINES.md](STATE_MACHINES.md#refund-request-refundrequest)). Closing a
deposit account (`deposits-refund`) has its own second-person rule (deposit adjustments) and is not under this
limit.

**How the money goes back:**

- **Razorpay payments** (links and UPI QR codes) are refunded through Razorpay
  (`POST /payments/{id}/refund`, `payments-refund` with method `RAZORPAY`), to the member's card, UPI or bank
  account, **paid from the branch's Razorpay balance** (keep enough balance there; Razorpay refuses a refund it
  can't cover and the error is shown). Speed: _normal_ (5–7 working days, no fee) or _instant_ where the bank allows
  (Razorpay charges a fee). Full or partial; several partial refunds may add up to the payment.
- **Counter payments** can't go back through Razorpay: the money is returned at the counter and recorded (cash,
  UPI or bank transfer, with the reference for UPI and bank); a cash refund leaves the branch's cash book, docs/CASHBOOK.md §2).

**Records:** each refund is a payment with `direction: OUT`, `purpose: REFUND` and `refundOf` (the payment
refunded), with the reason, who made it and the Razorpay refund id. The original payment keeps `refundedMinor`
(and `refundedDepositMinor`). The part taken **from the deposit** (up to what that payment collected as deposit
and the member's current balance) leaves the deposit ledger as `DEPOSIT_REFUND`; the rest refunds the fee. If the
balance dropped between asking and Razorpay accepting, only what is left is taken; the refund records what it took
(`depositTakenMinor`) and a later failure gives back exactly that. Refunding does not cancel the subscription.

**Steps and states (Razorpay):** Razorpay can't be part of a Firestore transaction, so a refund is _reserved_
first (status PROCESSING, counted against the payment), then Razorpay is asked, then it is _settled_:

| Status          | Meaning                                                                                                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PROCESSING      | Reserved; Razorpay is being asked, or didn't answer (see below). Still counted against the payment.                                                                                                                                                          |
| PENDING         | Razorpay accepted it; the bank hasn't confirmed yet (shown as "With the bank"). The deposit part is already taken.                                                                                                                                           |
| SUCCESS         | Refunded. Counter refunds are SUCCESS straight away.                                                                                                                                                                                                         |
| FAILED          | Razorpay refused or later failed it; the amount is refundable again and the deposit it took is restored (`DEPOSIT_ADJUSTMENT`).                                                                                                                              |
| NEEDS_ATTENTION | Marked FAILED here, but Razorpay later reported it made ("Refunded · check"): it counts against the payment again, takes its deposit part again (up to the balance) and shows under _Needs attention_ so finance can check the member wasn't refunded twice. |

**Only a definite refusal fails a refund.** Razorpay answering 4xx (e.g. not enough balance) or reporting the
refund `failed` marks it FAILED. When Razorpay doesn't answer (10 s timeout) or answers with a server error, the
refund may have been made, so it stays PROCESSING and staff are told to use _Check status_ rather than refund
again (`REFUND_UNCONFIRMED`).

`refund.processed` / `refund.failed` webhooks move a refund on; _Check status_ (`payments-checkRefund`) asks
Razorpay directly, and also finds a refund whose answer was never saved (by its receipt, the refund's id). A
PROCESSING refund Razorpay has no record of is marked FAILED only once it is 10 minutes old. A refund's id is
`rf_<requestId>`, claimed in the reserving transaction, so a retried or concurrent request (same `requestId`)
returns the first refund and never refunds twice. The same `requestId` for another payment is refused
(`REQUEST_ID_REUSED`), and a replay is answered only to someone who may refund at that branch. Every step, including PENDING → SUCCESS, is in the audit log.

## Nightly check

A lost webhook would leave a member who paid still unpaid, or a refund PROCESSING, until someone pressed _Check
status_. Every night at 02:10 India time the job `scheduled-paymentsNightly` (`billing/nightly.ts checkPayments`)
asks Razorpay itself, through the same code as those buttons, and applies what it says (also where Online payments
is switched off, docs/MODULE_SWITCHES.md: money already taken is still recorded):

- **Open payment requests** made more than 15 minutes ago, still valid or lapsed within the last day: one Razorpay
  took payment for is recorded and the subscription activated, exactly as _Check payment status_ does.
- **Razorpay refunds still PROCESSING or PENDING** (more than 15 minutes old): moved on as _Check status_ does
  (settled, completed, or released when Razorpay refused it or has no record of it).
- **Cancelled requests Razorpay didn't close** (`gatewayCancelFailedAt`, CANCELLED requests only; the mark is
  dropped from one that was paid meanwhile). Razorpay refuses to cancel a request that was paid, so it is first
  asked whether the member paid: a captured payment whose webhook was lost is recorded as `NEEDS_ATTENTION` (as any
  payment for a cancelled request), for finance to refund or apply. One Razorpay has closed, or that has lapsed,
  needs nothing more. One it still holds open is cancelled again. One Razorpay can't be asked about is asked again
  each night until a day after it lapses, then given up (logged).

Changes are recorded as the buttons record them (payments, audit entries), by `razorpay:nightly`. What is still
stuck after more than a day is told, in the app, to the people who may refund payments at the branch
(`payments.refund`), at most one notice of each kind a day per branch:

- _Refunds at … need a look_: refunds Razorpay never confirmed. It links to Payments & refunds, where _Check
  status_ asks again.
- _Payment requests at … need a look_: cancelled requests Razorpay still takes payment on (they could still be
  paid), and open or cancelled requests it couldn't be asked about, with what went wrong. No button in the app acts
  on these (Check status only acts on open requests, and it would fail the same way), so the notice names the
  member and the request (up to three, then how many more) and says what to do in the Razorpay Dashboard: cancel
  the link or QR code there, or look it up to see whether the member paid, and check the branch's Razorpay
  settings. When all are one member's, it links to that member's page.

The job's log line (`payments.nightly: done`) has the counts.

## Later

Member self-service payments in the member app (Phase 2), and payments for other purposes (fines, damage) through
the same request flow.
