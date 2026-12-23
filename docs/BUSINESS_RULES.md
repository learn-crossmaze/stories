# StoryMaze — Business Rules

> Status: rules 1–37 are **final** (from the product brief). Decisions D1–D11 (docs/DECISIONS.md) were **accepted by
> the product owner on 2026-09-27** and are now binding for implementation.

## 1. Final rules (current version)

1. StoryMaze is a subscription-based physical library.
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
templates, whose status Meta decides): the page lists them at the end, under _Statuses without a machine_.

In short, for circulation:

- **Copy status** (a physical copy): `AVAILABLE`, `RESERVED`, `ISSUED`, `IN_TRANSIT`, `UNDER_INSPECTION`, `DAMAGED`,
  `LOST`, `RETIRED`. A returned copy goes to inspection before it circulates again. A lost copy is not final: one
  found again goes back to inspection, and one never found is retired. `RETIRED` is the only final status.
- **Loan status:** `ACTIVE → RETURNED` or `ACTIVE → LOST` (declared lost). "RETURNED" in the brief's example flow is a
  _loan_ status; the copy moves `ISSUED → UNDER_INSPECTION`. A lost book's cost is a deposit deduction proposed when
  the loan is declared lost (D5), not a further loan status.
- **Condition** (how worn a copy is: `NEW`, `GOOD`, `FAIR`, `POOR`) is a field of its own, not a status. Changes are
  recorded as copy events, never silently overwritten. Damage is the copy _status_ `DAMAGED`.

## 3. Interpretations & decisions

Implementation notes (Phase 1): an **exchange** is counted when books are returned and others issued in one desk
transaction (count = min(returned, issued)); separate return and issue visits are not counted as exchanges.
Guardians are required for everyone **under 18** (D8); children (<13) have no login of their own.

The decisions D1–D11 (accepted by the product owner on 2026-09-27) and every later one are in
[DECISIONS.md](DECISIONS.md), with the same numbers.
