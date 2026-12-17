# Stories — Business Rules

> Status: rules 1–37 are **final** (from the product brief). Decisions D1–D11 in section 3 were **accepted by the
> product owner on 2026-09-27** and are now binding for implementation.

## 1. Final rules (current version)

1. Stories is a subscription-based physical library.
2. Audience = Children, Teenagers, Adults.
3. Subscription durations = Monthly, Quarterly, Half-yearly, Annual.
4. Plans have different simultaneous borrowing limits.
5. Unlimited exchanges are allowed while the subscription is active.
6. There is no monthly exchange quota.
7. There is no fixed maximum borrowing period.
8. There are no conventional overdue fines based solely on borrowing duration.
9. Every member pays a refundable security deposit.
10. The security deposit is separate from subscription revenue.
11. Home delivery is available.
12. Every home delivery is chargeable separately.
13. Physical library pickup is included.
14. Company-owned branches are supported.
15. Franchise branches are supported.
16. Cross-branch inventory transfers are supported.
17. Family membership is NOT part of the MVP.
18. The database architecture must support future family membership.
19. HRMS is part of the platform.
20. Attendance is part of the platform.
21. Leave management is part of the platform.
22. Payroll is part of the platform.
23. Employee self-service is part of the platform.
24. Task management is part of the platform.
25. Recurring checklists are part of the platform.
26. SOPs are part of the platform.
27. Scheduled reminders are part of the platform.
28. Overdue task escalation is part of the platform.
29. Task scheduling integrates with shifts and leave.
30. Company and franchise data must be isolated.
31. Important financial and operational actions must be auditable.
32. Firebase is the primary backend platform.
33. Firestore is the primary database.
34. The client is a web application (Vite + React + TypeScript), decided 2026-09-27; no mobile apps in scope.
35. GitHub is the source-code repository.
36. Firebase Security Rules and Cloud Functions enforce trusted backend behavior.
37. Critical inventory and financial operations must be transaction-safe and idempotent.

## 2. Circulation state machines

The records with a lifecycle of their own — copies, loans, reservations, transfers, memberships, and the billing,
delivery, messaging and HR records listed in **[STATE_MACHINES.md](STATE_MACHINES.md)** — move only along the
transitions declared for them in `functions/src/machines`. That page has each one as a diagram and a table (who may
make each move, its audit action, what happens); it is generated from the code (`npm run docs:generate`) and CI fails
when it is out of date, so it is the reference rather than a chart here. Any move not declared there is refused before
anything is written (`INVALID_TRANSITION`), and so is a record whose status is missing or unknown. A few simple
statuses have no machine yet (on/off switches such as archived settings, payments, the delivery fee, WhatsApp
templates, whose status Meta decides): the page lists them at the end, under *Statuses without a machine*.

In short, for circulation:

- **Copy status** (a physical copy): `AVAILABLE`, `RESERVED`, `ISSUED`, `IN_TRANSIT`, `UNDER_INSPECTION`, `DAMAGED`,
  `LOST`, `RETIRED`. A returned copy goes to inspection before it circulates again. A lost copy is not final: one
  found again goes back to inspection, and one never found is retired. `RETIRED` is the only final status.
- **Loan status:** `ACTIVE → RETURNED` or `ACTIVE → LOST` (declared lost). "RETURNED" in the brief's example flow is a
  *loan* status; the copy moves `ISSUED → UNDER_INSPECTION`. A lost book's cost is a deposit deduction proposed when
  the loan is declared lost (D5), not a further loan status.
- **Condition** (how worn a copy is: `NEW`, `GOOD`, `FAIR`, `POOR`) is a field of its own, not a status. Changes are
  recorded as copy events, never silently overwritten. Damage is the copy *status* `DAMAGED`.

## 3. Interpretations & decisions (accepted 2026-09-27)

Implementation notes (Phase 1): an **exchange** is counted when books are returned and others issued in one desk
transaction (count = min(returned, issued)); separate return and issue visits are not counted as exchanges.
Guardians are required for everyone **under 18** (D8); children (<13) have no login of their own.


| # | Topic | Proposed rule | Why |
|---|---|---|---|
| D1 | Payments before Phase 2 | In Phase 1, subscriptions and deposits are activated by **staff-recorded offline payments** (cash/UPI/card at counter) — a real `payments` record with `method=OFFLINE_*`, recorded by an authorized user and audited. Online gateway (Razorpay) arrives in Phase 2. | Phase 1 includes subscriptions/deposits but payments are Phase 2; this avoids fake payments. |
| D2 | Do allocated reservations count toward the borrowing limit? | **Yes** for `ALLOCATED` (a copy is set aside for the member); **no** for `WAITING` in queue. Max waiting reservations per member configurable (default = plan limit). | Prevents members hoarding copies beyond their plan. |
| D3 | Reservation pickup window | Allocated copy held for a configurable window (default 48h, branch-local), then released to next in queue. | Otherwise copies are stranded. |
| D4 | Expired subscription + delivery | Members with expired subscriptions may book a **return pickup** (charged) but not delivery of new books. | Follows rule "can return books". |
| D5 | Lost/damaged charges | Charge = configurable policy per book (default: acquisition cost or catalogue replacement price) × condition factor; applied via deposit **deduction** (maker-checker) or a separate payment. | Needed for deposit settlement. |
| D6 | Renewal timing | Renewal before expiry creates a new subscription starting at the old `endAt` (no gap, no overlap); after expiry it starts on payment. Loans carry over to the new term automatically (loan keeps original `subscriptionId`; limit counted against the active term). | Preserves history, continuous borrowing. |
| D7 | Plan changes mid-term (upgrade/downgrade) | **Upgrade:** allowed any time, pro-rated — the new plan starts on payment for its full period and the unused days of the current term are credited (price × unused days ÷ term days, whole rupees down); see SUBSCRIPTIONS.md. **Downgrade:** at renewal only. Downgrade below current loan count allowed but blocks new issues until under the new limit. | Members pay only for what they use; no refunds needed for upgrades. |
| D8 | Minimum member age for own login | Children (< 13, configurable) have no login; guardian manages them. Teens may get own login linked to guardian (configurable). | Privacy / consent. |
| D9 | Catalogue ownership | Single Stories-wide catalogue managed by head office; franchises own copies. Franchise-specific titles later via `visibility`. | Avoids duplicate titles; consistent discovery. |
| D10 | Region/currency/jurisdiction | India: `asia-south1`, INR, Indian payroll statutory components as configurable rules. | Implied by PF/ESI/PT/TDS. |
| D11 | Branch a member borrows from | MVP: member's home branch (and its delivery zones). Cross-branch borrowing is a future phase. | Brief §57. |
