# StoryMaze — Plans, subscriptions and deposits

## Plans

`orgs/{o}/plans/{planId}` (managed with `plans.manage`, head office). One plan (e.g. _Learner · 4 books_) holds:

- **Terms:** name, description, books at a time, security deposit, audiences (CHILDREN/TEENS/ADULTS),
  home-delivery eligibility, renewal window (days before expiry).
- **Billing options** (`options`): one to four of MONTHLY (1 month), QUARTERLY (3), HALF_YEARLY (6) and ANNUAL
  (12, shown as _Yearly_), each with its own price for the whole period. Stored shortest first.
- **Promotional discount** (`discount`, optional): `type` AMOUNT (paise off) or PERCENT (1–90 % off, rounded to the
  nearest whole rupee; every rounding rule is listed in `functions/src/core/money.ts`), a date window `from`–`to` (IST), `durations` it applies to (empty = every option), and an optional
  `label` shown to members (default "10% off" / "Rs. 100 off"). An amount off must be less than the price of every
  option it covers. The price never goes below zero.
- **Every edit is a new version** (`plans/{id}/versions/{n}`); archiving stops sales. A save whose terms are the
  plan's current terms (only the Recommended switch moved) is no new version and no `plan.update` entry.
- **Recommended plan** (`recommended`, 2026-12-22): at most one plan per organization (plans are the
  organization's, so the scope is the organization) is shown on the website with a _Recommended_ ribbon (the public
  feed's `featured`, docs/SITE.md). Staff with `plans.manage` for every branch tick _Recommended plan on the website_
  in the plan form: `plans-create` / `plans-update` take `recommended` (true: this plan; false: off this plan, if it
  has it; left out: unchanged). `orgs/{o}/config/plans.recommendedPlanId` is the index every change reads first, so
  two people recommending different plans at once queue behind each other and only the last one stays recommended;
  the same transaction sets `recommended` on the plan and clears it on the one before. An archived plan can't be
  recommended (`PLAN_ARCHIVED`: "An archived plan cannot be recommended on the website…"), and `plans-archive` takes
  the ribbon off the plan it stops. Each move is audited as `plan.recommend` (before and after: the recommended plan's
  id, or null; read by every audit reader), entered on the plan that gains the ribbon (or, when it is only taken off,
  on that plan) and, when the ribbon moves from another plan, also on that one, so each plan's history shows it. The
  console's form sends `recommended` only when the switch was moved, so a form left open while someone else moves the
  ribbon does not move it back.
- **Older plans** (one `duration` + `priceMinor`, maybe a fixed `promo` price) keep working as a plan with one
  option; saving such a plan converts it to options.

Pricing lives in `priceFor()` / `pricesFor()` (`functions/src/billing/plans.ts`, mirrored in `apps/web/src/data/billing.ts`
for display; the server's price is the one charged).

## Subscriptions

`orgs/{o}/subscriptions`: PENDING_PAYMENT → ACTIVE → EXPIRED (or CANCELLED while unpaid; UPGRADED when a mid-term
upgrade replaces it).

- `subscriptions-create` / `me-subscribe` take the plan **and a billing option** (`duration`; optional when the plan
  has only one). They store a **plan snapshot** (option, months, list price, discount and its label, price actually
  charged, deposit, limit) and the amount due: plan fee + **deposit top-up** = plan deposit − current deposit balance (never negative). Plan changes never
  alter a subscription already sold (tested).
- Staff may send `payment` with `subscriptions-create` to take the counter payment in the same step: the
  subscription is then created ACTIVE instead of PENDING_PAYMENT (see [PAYMENTS.md](PAYMENTS.md), Phase 1). Every
  refusal below applies unchanged, and the amount must equal the amount due. `me-subscribe` never takes a payment.
- **Member discounts and GST on top** (docs/INVOICES.md §4, §6): staff may name a discount from the list
  (`discountId`, where the Member discounts module is On); it is kept on the plan (`memberDiscount`) and comes off the
  price before tax. Where the organization's plan prices leave GST out, it is added on top and kept in `amountDue`
  (`taxMinor`, `taxRateBps`). `subscriptions-quote` gives the sale's figures to the counter's dialog. A discount above
  the organization's amount leaves the plan unpaid until a second person approves it.
- Only one unpaid subscription per member; renewals open `renewalWindowDays` before the current term ends.
- **Refer-a-friend rewards** (docs/ENQUIRIES.md §5): a member's next plan (new or renewal) takes every reward waiting
  for them (`referralRewards`, AVAILABLE; at most 10 a plan): amounts come off the price, never below nothing
  (`planSnapshot.referralDiscountMinor`, and `priceMinor` is what is paid), and extra days are added to the term's
  end. The plan keeps them (`referral`: reward ids, amount off, days) and they are marked USED when it is paid. A reward
  is made once, at the referred friend's first payment, in that payment's transaction (`billing/referrals.ts`). The
  counter's sale dialog reads the member's waiting rewards with `subscriptions-rewards` (`subscriptions.manage` at the
  member's home branch: how many, the amount off, the extra days), shows them and takes the amount off the total it
  sends with `payment`, which must equal the amount due.
- **Renewal (D6):** paid before expiry → starts exactly when the current term ends (no gap, no overlap) and is
  recorded as the member's `nextSubscriptionId`; borrowing rolls over to it automatically at the boundary.
  Loans carry over (the limit is tracked on the member).
- **Upgrade mid-term, pro-rated (D7):** a member on an active plan can move to a bigger one at any time
  (_Upgrade plan_ on the member page; _Upgrade now_ on the member app's Membership tab). The new plan **starts on
  the day it is paid, for its full billing period**, and the days left on the current term are credited:

  | Line           | How it is worked out                                                                                                                                                                |
  | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Credit         | current term's plan price × **unused days** ÷ **days in the term**, rounded **down to whole rupees**. Unused days are whole days from now to the term's end (today counts as used). |
  | Plan fee now   | the new plan's price today (with any running discount) − the member's partner's terms, while the tie-up is active (docs/PARTNERS.md) − credit                                       |
  | Deposit top-up | new plan's deposit − deposit already held (never negative), as for any plan                                                                                                         |
  | Total          | plan fee + deposit top-up                                                                                                                                                           |

  _Example:_ Starter monthly (₹299, 30-day term), 20 days left → credit ₹299 × 20 ÷ 30 = ₹199. Upgrading to Learner
  monthly (₹499, deposit ₹1,500 vs ₹1,000 held): plan fee ₹499 − ₹199 = ₹300, deposit top-up ₹500, total ₹800;
  Learner runs a full month from the day it is paid.

  - **What counts as an upgrade:** more books at a time (any billing period), or as many books for a longer period
    (monthly → yearly); the price must be more than the credit. Fewer books, or a cheaper change, waits for renewal.
  - **Not possible** while another plan is waiting for payment, when the next term is already pre-paid, on the last
    day of a term (renew instead), while the deposit is being settled, or for an inactive membership. A member whose
    partner pays for their plans upgrades at the counter, not in the member app (`PARTNER_PAYS`).
  - **Quote first:** `subscriptions-upgradeQuote` / `me-upgradeQuote` list every eligible plan and billing option
    with the credit, fee, deposit, total and the new term's dates; the page shows the working
    (_₹1,399 × 50 days left ÷ 90 days = ₹777_). `subscriptions-upgrade` / `me-upgrade` then create the upgrade as a
    subscription waiting for payment (`kind: UPGRADE`, `upgrade`: plan replaced, term days, unused days, credit, new
    price, what the partner's terms took off (`partnerMinor`), `validUntil`; `partner` as on any partner sale), paid at the counter or online like any plan; the breakdown is shown with the payment.
  - **The price holds until the end of the next day (IST).** After that it can't be paid (`UPGRADE_STALE`) and
    payment links for it close; upgrading again cancels the lapsed one and quotes afresh, so the credit always matches
    the days actually left. Payment is also refused if the plan being upgraded is no longer the current one.
  - **On payment** (same transaction): the old term becomes `UPGRADED` (`endedAt`, `upgradedToSubscriptionId`), the
    new one is ACTIVE from now, the member's plan, limit and renewal date change at once, the deposit top-up is
    collected, and the payment records the credit (`upgrade.creditMinor`, `unusedDays`). Books already out stay out;
    the new limit applies to the next issue.

- **Expiry** (`subscriptions-expireSweep`, hourly, idempotent) marks ended terms EXPIRED and moves members onto a
  pre-paid renewal. Borrowing checks use the clock directly, so a late sweep never lets an expired member borrow.
  After expiry: no new borrowing/exchanges/reservations, existing loans stay, returns allowed, deposit held.

## Security deposit (BUSINESS_RULES 9–10, §28–29)

`orgs/{o}/depositAccounts/{memberId}` (balance, status OPEN / SETTLING / CLOSED: the moves are declared in
[STATE_MACHINES.md](STATE_MACHINES.md#deposit-account-depositaccount)) with an append-only ledger
`transactions`: DEPOSIT_COLLECTED, DEPOSIT_DEDUCTION, DEPOSIT_ADJUSTMENT, DEPOSIT_REFUND — each with amount,
balance after, reason, reference, created by, approved by. **The balance changes only in the same transaction as a
ledger entry** (`functions/src/billing/ledger.ts`), so balance = Σ ledger (tested). DEPOSIT_HOLD is not
needed (the whole balance is held until settlement).

- **Adjustments are maker-checker:** `deposits-proposeAdjustment` (`deposits.adjust`) creates a PENDING request;
  `deposits-decide` (`deposits.approve`, Finance) posts it. The proposer cannot approve their own request above
  `orgs/{o}/config/deposits.makerCheckerThresholdMinor` (default 0 = always a second person; a branch may keep its
  own in `branches.{b}`, which counts for its members: D31, docs/CONFIGURATION.md §Branch settings). Lost books create a
  proposal automatically. On the _Deposit approvals_ page approving needs no typed reason (a note is optional) and
  several can be approved at once: each is still its own `deposits-decide` (own transaction, audit entry and
  requestId), one member's adjustments are sent one after another, oldest first, and a row that fails stays with the
  server's reason. Rejecting still needs a reason.
- **Settlement:** `deposits-startSettlement` once the term has ended, every book is back and **no subscription is
  waiting for payment** (cancel or collect it first — a payment link already sent could otherwise pay into a settled
  deposit) (account → SETTLING, new subscriptions and counter payments blocked; money that still arrives online is
  flagged `NEEDS_ATTENTION`) → resolve pending adjustments → `deposits-refund` (`deposits.refund`) pays out the
  balance, records an outgoing payment and closes the account (balance 0).
- **A closed account takes no more adjustments** (`DEPOSIT_CLOSED` on proposing or approving; rejecting is still
  possible). **A member who comes back** can subscribe again: paying the new subscription collects the deposit and
  opens the account again (`status: OPEN`, `reopenedAt`; the payment's audit entry says `depositReopened`).
- Cancelling an unpaid subscription, and suspending or closing a membership (which cancels any subscription waiting
  for payment), also cancels its open payment links and QR codes (docs/PAYMENTS.md).
