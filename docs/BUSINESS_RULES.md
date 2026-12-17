# Stories — Business Rules

> Status: rules 1–37 are **final** (from the product brief). Decisions D1–D11 (docs/DECISIONS.md) were **accepted by
> the product owner on 2026-09-27** and are now binding for implementation.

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

**Copy status** (physical copy):

```text
            ┌──────────── transfer ─────────────┐
            ▼                                   │
 (acquire) AVAILABLE ──allocate──► RESERVED ──issue──► ISSUED ──return──► UNDER_INSPECTION ──pass──► AVAILABLE
            │   ▲                    │                   │                     │
            │   └──release/expire────┘                   └──declare lost──► LOST (terminal; may be FOUND → UNDER_INSPECTION)
            ├──dispatch──► IN_TRANSIT ──receive──► UNDER_INSPECTION         └──fail──► DAMAGED ──repair──► AVAILABLE
            └──retire──► RETIRED (terminal)                                             └──retire──► RETIRED
```

**Loan status:** `ACTIVE → RETURNED | LOST → (WRITTEN_OFF)`. "RETURNED" in the brief's example flow is a *loan*
state; the copy moves `ISSUED → UNDER_INSPECTION`. Any transition not drawn above is rejected by the function.

**Condition** (`NEW, GOOD, FAIR, DAMAGED, UNUSABLE`) changes are recorded as copy events, never silently overwritten.

## 3. Interpretations & decisions

Implementation notes (Phase 1): an **exchange** is counted when books are returned and others issued in one desk
transaction (count = min(returned, issued)); separate return and issue visits are not counted as exchanges.
Guardians are required for everyone **under 18** (D8); children (<13) have no login of their own.

The decisions D1–D11 (accepted by the product owner on 2026-09-27) and every later one are in
[DECISIONS.md](DECISIONS.md), with the same numbers.
