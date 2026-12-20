# Stories — Firestore Data Model

> Status: **Proposed (awaiting approval)**. Field lists show key fields, not every field.

> **As built (Phase 1, 2026-09-27) — differences from the design below:**
> - Catalogue collections are **top-level** `books`, `authors`, `publishers`, `categories` (plus `isbnIndex`,
>   `counters/books`); `catalog/books/{id}` is not a valid document path.
> - **No availability projection**: per-branch availability is counted live with count queries
>   (`copies-availability`), so there are no counters to drift or reconcile.
> - The **book limit is tracked on the member** (`activeLoanCount`, `allocatedCount`, `waitingCount`), so loans
>   carry over renewals; the subscription keeps `exchangesThisTerm`.
> - **Guardian** is stored on the child member (`guardian.memberId`); no `guardianships` collection.
> - **Statuses**: where a record's status has a declared machine, [STATE_MACHINES.md](STATE_MACHINES.md) is the source
>   of truth for its values and moves (generated from `functions/src/machines`); the lists below link to it. Statuses
>   without a machine are listed at its end.
> - **Home deliveries** are kept in `deliveries` (docs/DELIVERY.md §6), not `deliveryOrders`; their `status` and the
>   courier's `provider.status` follow the [delivery](STATE_MACHINES.md#delivery-delivery) and
>   [courier](STATE_MACHINES.md#courier-order-courier) machines.
> - Circulation dashboards use count queries instead of `dailyStats` for now.
> - Details per module: [LIBRARY.md](LIBRARY.md), [CIRCULATION.md](CIRCULATION.md), [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md).

## 1. Principles

1. **Tenant-scoped paths.** Everything owned by an organization lives under `orgs/{orgId}/…`. Isolation is then
   visible in the path itself, rules are simple (`orgId` is a path variable, not a trusted field), and a mis-scoped
   query fails instead of leaking. Every document *also* stores `orgId` (and `branchId` where branch-scoped) so
   collection-group queries and exports stay filterable.
2. **Global only what is genuinely shared:** user identities, the Stories book catalogue, platform config.
3. **Immutable IDs.** Firestore auto-IDs as document IDs. Human-readable codes (`BOOK-000123`, `BK000123-CP01`,
   `EMP-C-00042`, `MEM-CEN-000981`) are separate, unique, indexed fields allocated from per-scope counters inside the
   creating transaction. Display names are never keys.
4. **Deterministic IDs where duplicates must be impossible:** attendance `{employeeId}_{yyyyMMdd}`, task instance
   `{scheduleId}_{occurrenceKey}`, reminder `{taskId}_{ruleIdx}_{n}`, payroll entry `{runId}_{employeeId}`,
   uniqueness indexes (`barcodes/{barcode}`, `phoneIndex/{e164}`).
5. **Append-only ledgers** for money and history: deposit transactions, payments, condition history, copy events,
   audit logs. Balances are cached projections updated *in the same transaction* as the ledger entry.
6. **Snapshots for versioned configuration:** a subscription copies its plan terms; a delivery order copies the charge;
   a task instance references the exact `sopVersionId`; a payroll entry stores every input it used.
7. **Timestamps:** `createdAt`/`updatedAt` = `serverTimestamp()` written by functions; business instants in UTC;
   calendar keys (`dateKey: "2026-09-27"`) computed in the branch time zone.
8. **Money:** `{ amountMinor: int, currency: "INR" }`.
9. **Soft delete** (`status: ARCHIVED`, `archivedAt`, `archivedBy`) for catalogue, branches, employees, plans,
   templates, SOPs. Physical copies are never deleted — they end in `RETIRED`/`LOST`. The one exception is a member,
   an employee or a copy added by mistake that nothing has happened to yet: a Super Admin may delete it, with what
   goes with it (D36; docs/ARCHITECTURE.md §5, Deleting a record added by mistake). Employees otherwise end
   `OFFBOARDED`, members `CLOSED`.
10. **Every denormalized field is documented** in §6 with its source of truth and repair path.

## 2. Conceptual ERD

```text
Organization (CORPORATE | FRANCHISE) ─1:N─ Branch ─1:N─ Department
     │                                    │  └─1:N─ Shift ─1:N─ ShiftAssignment ─N:1─ Employee
     │                                    ├─1:N─ Holiday, DeliveryZone, BookLocation (shelves)
     │                                    └─1:N─ QrAttendanceToken (rotating)
     ├─1:N─ Membership (user ↔ org roles & branch scope) ─N:1─ User (global identity)
     ├─1:N─ Employee ─1:N─ EmployeeAssignment (branch/dept/designation, effective-dated)
     │        ├─1:N─ EmployeeDocument ─► Storage object
     │        ├─1:N─ Attendance ─1:N─ AttendanceCorrection
     │        ├─1:N─ LeaveBalance (per policy/year) ; LeaveRequest
     │        └─1:N─ SalaryStructure (effective-dated) ; PayrollEntry ─N:1─ PayrollRun ; Payslip
     │
     ├─1:N─ SubscriptionPlan (versioned)
     ├─1:N─ Member ─N:1─ User (accountHolder; guardian for a child)
     │        ├─0:N─ GuardianRelationship (child member ↔ guardian user)
     │        ├─1:N─ Subscription (plan snapshot; renewals chain via previousSubscriptionId)
     │        ├─1:1─ DepositAccount ─1:N─ DepositTransaction (ledger)
     │        ├─1:N─ Payment ─1:N─ PaymentEvent (gateway webhooks)
     │        ├─1:N─ Address
     │        ├─1:N─ Reservation ─N:1─ Book (title) ─0:1─ allocated BookCopy
     │        ├─1:N─ Loan ─N:1─ BookCopy ; Loan ─N:1─ Subscription (under which it was issued)
     │        ├─1:N─ ExchangeOrder (returns loans A,B + issues copies C,D)
     │        └─1:N─ DeliveryOrder ─1:N─ DeliveryItem (→ Loan / Reservation / Copy)
     │
     ├─1:N─ BookCopy ─N:1─ Book (global catalogue)
     │        ├─ owningBranchId  vs  currentBranchId + locationId   (ownership ≠ location)
     │        ├─1:N─ CopyEvent (status/condition history)
     │        └─N:M─ BookTransfer (via transfer items)
     │
     ├─1:N─ SOP ─1:N─ SopVersion (immutable once PUBLISHED)
     ├─1:N─ TaskTemplate ─1:N─ ChecklistItemDef ; ─0:1─ SOP
     │        └─1:N─ TaskSchedule (recurrence, target: employee|role|branch|dept|shift)
     │                  └─1:N─ TaskInstance (sopVersionId snapshot, checklist snapshot)
     │                            ├─1:N─ TaskAssignment ─N:1─ Employee
     │                            ├─1:N─ TaskResponse (checklist answers + evidence)
     │                            ├─1:N─ TaskReminder / TaskEscalation
     │                            └─0:N─ TaskApproval
     ├─1:N─ Notification ─N:1─ User
     ├─1:N─ AuditLog
     └─1:N─ FranchiseAgreement (royalty rules) ─1:N─ Settlement            [Phase 7]

Global catalogue: Book ─N:M─ Author, Book ─N:1─ Publisher, Book ─N:M─ Category/Genre
```

## 3. Collection layout

### 3.1 Global

| Path | Purpose | Key fields | Written by |
|---|---|---|---|
| `users/{uid}` | Identity profile (uid = Firebase Auth uid) | displayName, phoneE164, email, photoPath, defaultOrgId, fcmTokens (subcoll), status; `secondStep` { needed, roles (the list `needed` was worked out for), done: the last 5 sign-ins (`auth_time`) that passed the second sign-in step } (docs/RBAC.md §4.2) | function (profile fields: client, validated by rules); `secondStep` functions only; the owner may read it before the step |
| `users/{uid}/memberships/{orgId}` | **Authoritative** roles per org | roles[], branchScope (`ALL` \| branchIds[]), status | function only |
| `users/{uid}/preferences/app` | Notification prefs, locale | channels{}, locale | client (own) |
| `catalog/books/{bookId}` | Title-level catalogue (Stories-wide) | code, isbn13, title, subtitle, titleNormalized, searchTokens[], authorIds[], authorNames[], publisherId, language, genres[], categoryIds[], ageGroup (CHILDREN/TEENS/ADULTS), minAge, maxAge, readingLevel, contentTags[], synopsis, edition, publicationYear, coverPath, status | function |
| `catalog/authors/{id}`, `catalog/publishers/{id}`, `catalog/categories/{id}` | Reference data | name, nameNormalized, status | function |
| `platform/config` | Platform defaults (currency, statutory defaults) | versioned map | function |
| `platform/email` | The one email sender (docs/EMAIL.md §1) | enabled, fromName, fromAddress, host, apiKey (sealed), updatedAt, updatedBy | `email-saveSettings` (Super Admin), audited in the platform log as `email.settings`; no client access |
| `platform/secondStep` | The list of roles the maintenance job last marked people for a claims sync for (docs/RBAC.md §4.2) | roles, marked, at | maintenance job (`markForSecondStep`); no client access |
| `signinCodes/{uid}@{authTime}` | The code waiting for one sign-in's second step (docs/RBAC.md §4.2) | uid, authTime, codeHash (keyed digest, never the code), nonce, sentTo (masked), sentAt, expiresAt (+10 min), tries, TTL `expireAt` (+1 day) | `signin-sendCode`, `signin-verifyCode` (deleted by the right code); no client access |
| `perfStats/{India date}` | The day's speed figures (Master control → Speed; docs/ARCHITECTURE.md §5): per action, job, webhook or sender, how many calls, their time and documents read, the slow, refused and failed ones. Numbers only, never who called or with what | date, calls{name → n, ms, maxMs, reads, maxReads, slow, refused, failed} (not indexed), updatedAt, TTL `expireAt` (+60 days) | every deployed function (`core/perf.ts`: an instance's first call at once, then at most every 2 minutes; writing them is measured as `perf:flush`); read by `platform-speed` (Super Admin); no client access |
| `platform/sealingCheck` | A fixed text sealed with the functions' sealing key, for the one-off migration to check its own key against (`platform/sealingCheck.ts`, docs/DEPLOYMENT.md) | value (sealed), at | maintenance job; no client access |
| `phoneIndex/{e164}` | Uniqueness guard for member phone | uid | function |

> The catalogue is global so titles aren't duplicated per franchise; **copies, availability and all circulation
> are tenant-scoped.** A future "org-private title" is a `visibility: ORG` field, not a restructure.

### 3.2 Tenant-scoped: `orgs/{orgId}` (type: `CORPORATE` \| `FRANCHISE`, parentOrgId, status)

The organization document also carries `branding` (docs/DECISIONS.md D30): `shortName`, `color` (`#rrggbb`),
`logoUrl` and `logoPath` (the file in Storage at `branding/{orgId}/…`, written only by the server; the member area
gets the branding without the path). Each part is null until set.

| Subcollection | Key fields | Notes |
|---|---|---|
| `branches/{branchId}` | code, name, type (COMPANY_OWNED/FRANCHISE), stateCode (the state, e.g. `MH`; `address.state` holds its name; decides professional tax; missing on branches saved before it, which go by the state `address.state` names), address, geo, contact, timeZone, operatingHours[], weeklyOffs[], serviceablePostalCodes[], status | |
| `branches/{branchId}/locations/{locationId}` | code (e.g. `A-03-2`), label, kind (SHELF/DESK/BACKROOM) | |
| `branches/{branchId}/availability/{bookId}` | availableCount, totalCount, reservedCount | **projection**, see §6 |
| `branches/{branchId}/dailyStats/{dateKey}` | issued, returned, exchanges, deliveries, tasksDone… | projection for dashboards |
| `departments/{id}` | branchId?, name, status | |
| `counters/{scope}` | next | code allocation |
| `barcodes/{barcode}` | copyId | uniqueness index |
| `copies/{copyId}` | code, barcode, bookId, bookTitle, owningBranchId, currentBranchId, locationId, lastLocationId (the shelf it was last issued from; absent until then, never cleared), status, condition, acquiredAt, acquisitionCost, purchaseOrder {orderId, number} (received against a purchase order, docs/PURCHASING.md §5; null otherwise), activeLoanId, activeReservationId, transferId, lifetimeLoans | status ∈ AVAILABLE, RESERVED, ISSUED, IN_TRANSIT, UNDER_INSPECTION, DAMAGED, LOST, RETIRED ([moves](STATE_MACHINES.md#copy-copy)) |
| `copies/{copyId}/events/{eventId}` | type, fromStatus, toStatus, condition, actor, at, ref | append-only history |
| `transfers/{transferId}` | fromBranchId, toBranchId, items[{copyId, code, barcode, bookTitle, received, conditionOut, conditionIn}], itemCount, note, status (DRAFT, IN_TRANSIT, RECEIVED, CANCELLED; [moves](STATE_MACHINES.md#transfer-transfer)), createdBy/At, dispatchedBy/At, receivedBy/At | `barcode` is kept on the item because the destination can't read a copy while it travels; `conditionOut` is set at dispatch (null on a draft), `conditionIn` on receipt. A transfer can be created already IN_TRANSIT |
| `plans/{planId}` | name, duration (MONTHLY/QUARTERLY/HALF_YEARLY/ANNUAL), durationMonths, price, depositAmount, maxSimultaneousBooks, memberCategory, ageGroups[], deliveryEligible, deliveryRules, promo{price, from, to}, renewalRules, effectiveFrom, version, status | edits create a new version; old versions kept |
| `members/{memberId}` | code, accountHolderUid, isMinor, dob, audience, homeBranchId, status (ACTIVE, SUSPENDED, CLOSED; [moves](STATE_MACHINES.md#membership-member)), aadhaarLast4 (full number in `private/aadhaar`, functions only; duplicates checked via `orgs/{o}/aadhaarIndex/{keyed digest}`, docs/LIBRARY.md), activeSubscriptionId, activeLoanCount (projection), lifetimeExchanges, referralCode (their refer-a-friend code, made on first use), enquiryId (the enquiry they joined from), referral (who referred them, the reward promised and `grantedAt` once given; docs/ENQUIRIES.md §5), deliveryAddress (where the last home delivery was booked to, with landmark and map pin; a prefill for the next booking, removed when the profile address changes), householdId (**null in MVP — family-membership seam**), birthMD (`MM-DD` of `dob`, or null), missingDetails (the details it lacks of `phone, email, dob, address, guardian, aadhaar`; none when CLOSED; docs/LIBRARY.md §Members, D45) | birthMD and missingDetails written with every change to those details or the status (`members/model.ts memberFacts`) |
| `members/{memberId}/notes/{noteId}` | orgId, memberId, branchId (the member's home branch), text, authorUid, authorName, authorEmail, at, editedAt, corrects {noteId, at, authorName} or null (docs/LIBRARY.md §Members, Notes) | function-only; read with `members.view` at the branch; the author may change or remove one for 15 minutes; audited `member.note.*`; deleted with a member added by mistake |
| `guardianships/{id}` | childMemberId, guardianUid, relationship, verifiedBy, status | required when `isMinor` |
| `subscriptions/{subId}` | memberId, branchId, planId, planVersion, **planSnapshot**, status (PENDING_PAYMENT, ACTIVE, EXPIRED, UPGRADED, CANCELLED; [moves](STATE_MACHINES.md#subscription-subscription)), kind (NEW, RENEWAL, UPGRADE), upgrade (credit breakdown, validUntil), startAt, endAt, endedAt / upgradedToSubscriptionId (upgraded), activeLoanCount, maxSimultaneousBooks, exchangesThisTerm, previousSubscriptionId, renewalSource, paymentIds[], memberDiscount {discountId, name, kind, percent, amountMinor, offMinor, status (APPROVED, AWAITING_APPROVAL, REJECTED), givenBy, decidedBy, decidedAt, note} (docs/INVOICES.md §6); `amountDue` carries taxMinor and taxRateBps where GST is added on top | |
| `depositAccounts/{memberId}` | balanceMinor, heldMinor, status (OPEN, SETTLING, CLOSED; [moves](STATE_MACHINES.md#deposit-account-depositaccount)) | balance = Σ ledger |
| `depositAccounts/{memberId}/transactions/{txId}` | type (COLLECTED, HOLD, DEDUCTION, REFUND, ADJUSTMENT), amountMinor, reason, reference, createdBy, approval{by, at}, balanceAfter | append-only |
| `payments/{paymentId}` | memberId, purpose (SUBSCRIPTION, DEPOSIT, DELIVERY, CHARGE), lines[], amountMinor, currency, method (GATEWAY, OFFLINE_CASH, OFFLINE_UPI…), gateway, gatewayOrderId, gatewayPaymentId, status (SUCCESS, NEEDS_ATTENTION; a refund kept here with purpose REFUND moves as its [machine](STATE_MACHINES.md#refund-refund) declares), recordedBy; receipt {number, …, unapplied for money held for finance} (what its receipt prints), invoice {invoiceId, number} (its tax invoice), a refund's creditNote {invoiceId, number}, receiptEmail (PENDING until the emailed copy is made, then QUEUED, or OFF) and receiptPdfPath (the copy emailed; docs/INVOICES.md §2) | |
| `refundRequests/{id}` | a refund above the branch's limit waiting for a second person: paymentId, memberId, memberCode, memberName, branchId, amountMinor, depositMinor, method, reference (a UPI or bank transfer's, given on approval; null while it waits), speed, reason, paymentAmountMinor, refundedBeforeMinor (refunded on the payment when asked: the limit counts them together), limitMinor, status (REQUESTED, APPROVED, REJECTED, CANCELLED; [moves](STATE_MACHINES.md#refund-request-refundrequest)), requestedBy/Email/At, decidedBy/Email/At, decisionNote, refundId (`rf_{id}` once approved) (docs/PAYMENTS.md §Refunds) | function-only; read with `payments.view` at the branch; audited `payment.refund*` |
| `paymentRequests/{razorpayId}` | gateway, mode, channel (LINK, QR, QR_LINK), url, qrImageUrl, subscriptionId, memberId, branchId, amountMinor, status (OPEN, PAID, CANCELLED; [moves](STATE_MACHINES.md#payment-request-paymentrequest)), cancelReason, gatewayCancelError, gatewayCancelFailedAt (set while Razorpay hasn't closed a cancelled request; cleared once it is closed, lapses or is paid), sentTo, requestId, expiresAt, paymentId, gatewayPaymentId, needsAttention | function-only write; read with payments.view at the branch |
| `paymentRequestLocks/{subscriptionId}_{LINK\|QR}` | requestId, expiresAt | functions only; held while one call asks Razorpay for a link/QR (docs/PAYMENTS.md) |
| `branches/{b}/private/razorpay` | keySecret, webhookSecret (sealed, `core/secrets.ts`) | functions only; no client access |
| `paymentEvents/{gatewayEventId}` | raw (redacted), processedAt, result | webhook dedupe |
| `reservations/{resId}` | memberId, bookId, branchId, status (WAITING, ALLOCATED, FULFILLED, EXPIRED, CANCELLED; [moves](STATE_MACHINES.md#reservation-reservation)), allocatedCopyId, queuedAt, holdUntil | |
| `loans/{loanId}` | memberId, subscriptionId, copyId, bookId, branchId, status (ACTIVE, RETURNED, LOST; [moves](STATE_MACHINES.md#loan-loan)), issuedAt, issuedBy, channel (COUNTER, DELIVERY), returnedAt, returnedBy, returnCondition, exchangeId | no dueAt by design |
| `exchanges/{exchangeId}` | memberId, returnLoanIds[], issueCopyIds[], status, deliveryOrderId | one exchange = N returns + M issues in one transaction |
| `addresses/{id}` | memberId, lines, postalCode, geo, isDefault | |
| `deliveryZones/{id}` | branchId, postalCodes[], charge, slots[], operatingDays[], version | |
| `deliveryOrders/{id}` | memberId, branchId, addressSnapshot, type (DELIVERY, RETURN_PICKUP, EXCHANGE), chargeSnapshot, paymentId, status, assigneeEmployeeId, slot, otpHash, proof{photoPath, at, geo} | design only: as built, `deliveries` (see the note at the top) |
| `deliveryOrders/{id}/items/{itemId}` | direction (OUT/IN), copyId, loanId, reservationId, status | |
| `employees/{employeeId}` | code, uid, fullName, contact, dob, gender, employmentType, designation, managerId and managerName (*Reports to*; never a loop, D64), resignationId and resignationStatus (the person's latest resignation, D65), dateOfJoining, status (DRAFT, ONBOARDING, ACTIVE, NOTICE_PERIOD, OFFBOARDING, OFFBOARDED; [moves](STATE_MACHINES.md#employee-employee)), currentBranchId (projection), pfApplicable, esiApplicable, exit{}, onPayroll (a salary was ever saved), birthMD (`MM-DD` of the private profile's date of birth, or null), missingDetails (the details it lacks of `phone, email, dob, address, photo, aadhaar, pan, emergency, bank`; none unless onboarding, active, on notice or offboarding; docs/HRMS.md §5, D45) | public-within-org fields only; birthMD and missingDetails written with every change to those details or the status (`hr/model.ts employeeFacts`) |
| `employees/{id}/private/profile` | address, emergencyContact, bankAccount (masked + tokenized ref), PAN/UAN/ESIC numbers | HR/Finance + self only |
| `employees/{id}/assignments/{id}` | branchId, departmentId, designation, effectiveFrom, effectiveTo | history preserved |
| `employees/{id}/documents/{id}` | type, storagePath, status (PENDING, VERIFIED, REJECTED, EXPIRED, SUPERSEDED, REMOVED; [moves](STATE_MACHINES.md#employee-document-employeedocument)), uploadedBy/At, verifiedBy/At | the file at `hr/{orgId}/{employeeId}/{documentId}.{ext}` in Storage (§3.3) |
| `shifts/{shiftId}` | branchId, name, start, end, breakMins, graceMins, lateAfterMins, earlyExitBeforeMins, workingDays[], activeFrom/To | |
| `shiftAssignments/{id}` | employeeId, shiftId, effectiveFrom/To | |
| `holidays/{id}` | branchId \| null (org-wide), dateKey, name | |
| `attendance/{employeeId_dateKey}` | branchId, dateKey, checkIn{at, method, device, geo}, checkOut{…}, status, lockedByPayrollRunId | deterministic ID |
| `attendanceCorrections/{id}` | attendanceId, requested{}, reason, status (PENDING, APPROVED, REJECTED; [moves](STATE_MACHINES.md#attendance-correction-attendancecorrection)), reviewer, reviewedAt | |
| `attendanceChanges/{employeeId_month}` | employeeId, employeeUid, branchId, month, asked (corrections asked for), edits (days changed by a manager) | the limits on hand-made changes count them (docs/HRMS.md §8, D58) |
| `attendanceExceptions/{id}` | employeeId, branchId, date, month, why (MONTH_LIMIT, DAYS_BACK), the limits then, times and status set, reason, exception, by, at, status (OPEN, REVIEWED; [moves](STATE_MACHINES.md#attendance-exception-attendanceexception)), reviewedBy, reviewNote | a manager's change beyond the limits, for HR to look at; readable by attendance viewers, not the employee |
| `fieldDays/{employeeId_date}` | employeeId, employeeUid, branchId (home), date, month, kind (FIELD, BRANCH), atBranchId, atBranchName, note, setBy | lets a person check in at another branch's area, or anywhere (D56) |
| `kiosks/{kioskId}` | branchId, name, status (ACTIVE, REVOKED; [moves](STATE_MACHINES.md#check-in-kiosk-kiosk)), sleep (HOURS, NEVER), token (sealed, deleted when switched off), createdBy, lastSeenAt, lastPunchAt, revokeReason | functions only: clients list them through `kiosk-list`, never the token (D57) |
| `kioskPins/{employeeId}` | digest (keyed, bound to the person), failures, lockedUntil, setAt, employeeUid | functions only |
| `branches/{id}/qrTokens/current` | secret rotation seed, validFrom | QR = signed rotating token |
| `leavePolicies/{id}` | name, status (ACTIVE, ARCHIVED), versions[{from (month or null), rules: types{typeId: annualQuota, accrual, carryForwardMax, encashable}, otherTypes, probationMonths, weeklyOffs, saturdaysOff, late{allowed, every}, shortLeave{maxMinutes, perMonth}, sandwich, compOffDays}] | id `standard` is the Standard policy; a change is a new version from next month (docs/HRMS.md §9, D60); `config/leave` keeps `defaultPolicyId`, `jobTitles` and `policyBefore`, the employee `leavePolicyId` and `leavePolicyBefore` (what was followed before a change, which applies from next month) |
| `leavePolicyNames/n_{name}` | orgId, policyId | functions only; keeps policy names unique (lower case, URI-encoded) |
| `leaveBalances/{employeeId_year}`, `leaveLedger/{id}`, `leaveRequests/{id}` | per type credited, adjusted, used, pending, carriedOut; append-only ledger; requests with dates, days, `sandwich`, `policyId` | docs/HRMS.md §9 |
| `shortLeaves/{id}` | employeeId, employeeName, employeeUid, branchId, date, month, from, minutes, reason, status (PENDING, APPROVED, REJECTED, CANCELLED; [moves](STATE_MACHINES.md)), decisionNote, cancelNote | D62; readable by attendance viewers and the employee |
| `compOffs/{employeeId_date}` | employeeId, employeeName, employeeUid, branchId, date, dayOff (WEEKLY_OFF, HOLIDAY), workedMinutes, days, expiresOn, reason, status (PENDING, APPROVED, REJECTED, CANCELLED, EXPIRED; [moves](STATE_MACHINES.md)), decisionNote, lapsedDays | D63; one per person and day |
| `leaveRequests`, `shortLeaves`, `compOffs`, `attendanceCorrections`, `expenses` (kind EXPENSE, while sent for approval): `line` | managerId, managerUid, managerName, escalateAt, remindAt, reminded, escalated, next (when the hourly job next has something to do) | D64, docs/HRMS.md §15; set when the request is made by someone whose manager may decide it (with the setting on); the request is readable by that manager too (an expense only through the server, which its manager may approve) |
| `resignations/{id}` | employeeId, employeeUid, employeeName, employeeCode, branchId, departmentId, designationId, designationName, managerId, managerUid, managerName, reason, submittedOn, noticeDays, noticeEndDate, proposedLastDay, agreedLastDay, shortened, changeReason, exit[{key, label, required, done, doneBy, doneAt, note}], status (SUBMITTED, ACCEPTED, WITHDRAWN, COMPLETED; [moves](STATE_MACHINES.md)), acceptedBy, acceptedAt, withdrawnAt, completedAt | D65, docs/HRMS.md §16; readable by `employees.view` at the branch, the person and their manager |
| `calendarRequests/{id}` | branchId, branchName, date, year, kind (HOLIDAY, WORKING_DAY, HALF_DAY), reason, status (PENDING, APPROVED, REJECTED, CANCELLED; [moves](STATE_MACHINES.md)), requestedBy, decidedBy, notes | D61; readable by attendance viewers at the branch and the asker |
| `calendarRequestIndex/{branchId_date}` | orgId, branchId, date, changeId, kind, status (PENDING, APPROVED) | functions only; one open request per branch and date, deleted when it is rejected, withdrawn or undone |
| `branchCalendar/{branchId_date}` | branchId, date, year, kind, reason, changeId, approvedBy | an approved change; read with `holidays` by attendance, leave and the register |
| `salaryStructures/{id}` | employeeId, components[], effectiveFrom | |
| `payrollRuns/{id}`, `payrollRuns/{id}/entries/{employeeId}`, `payslips/{id}` | period, status (PREPARING, DRAFT, SUBMITTED, APPROVED; [moves](STATE_MACHINES.md#payroll-run-payrollrun)), rulesSnapshot, inputs, outputs | |
| `sops/{sopId}`, `sops/{sopId}/versions/{n}` | title, owner, status; version: steps[], media[], checklist[], effectiveFrom, approvedBy, publishedAt | versions immutable once PUBLISHED |
| `taskTemplates/{id}` | title, priority, checklist[{id, text, mandatory, evidence}], sopId, evidenceRequired, requiresApproval, reminderPolicy, escalationPolicy | |
| `taskSchedules/{id}` | templateId, branchId, frequency (ONE_TIME…CUSTOM), rrule, dueTimeLocal, target{type, id}, shiftAnchor, active | |
| `taskInstances/{scheduleId_occurrenceKey}` | templateSnapshot, sopVersionId, branchId, dateKey, dueAt, status, assigneeEmployeeIds[], nextReminderAt, escalationLevel, completedAt | |
| `taskInstances/{id}/responses/{employeeId}` | checklist answers, evidencePaths[], submittedAt | |
| `taskInstances/{id}/log/{id}` | reminders, escalations, reassignments, approvals | |
| `notifications/{id}` | built as `users/{uid}/notifications/{id}` (docs/HRMS.md §11): orgId, kind, title, body, link, read, at, TTL `expireAt` (+90 days) | owner may only set `read` to true; which notices are written, and their WhatsApp and email copies, follow `config/notifications` (docs/EMAIL.md §2); push not built |
| `auditLogs/{id}` | actorUid, actorEmail, action, entityType, entityId, branchId, memberId (member-related entries), reason, requestId, hasDetails, at | function-only write; no client update/delete; every `audit.view` reader at the branch |
| `auditDetails/{same id as the auditLogs entry}` | branchId, need (permission name or null), before, after | written with the entry, only when something changed; read only with `audit.view` and `need` (docs/RBAC.md §5.1) |
| `idempotency/{fn:requestId}` | result, createdAt, TTL `expireAt` (+30 days); for a command with a step after the commit: afterPending, requestId, afterOrgId, afterAttempts, afterDueAt (when the maintenance job may try it), afterError, afterGaveUpAt (docs/API.md) | Firestore TTL policy |
| `rateLimits/{key}@{YYYY-MM-DDTHH}` | count (tries in that clock hour, UTC), TTL `expireAt` (an hour after the hour ends) | hourly limits (`core/limits.ts`; docs/API.md, Limits); keys such as `me-join:uid:{uid}`, `me-join:org:{orgId}`, `site-tap:all`; clients denied |
| `config/{key}` | versioned business settings; `circulation`, `deposits`, `leave`, `refunds` and `attendance` also hold branches' own values in `branches.{branchId}` (docs/DECISIONS.md D31; docs/CONFIGURATION.md §Branch settings). `refunds.approvalAboveMinor`: the largest refund one person makes alone (D40); `leave.awayWarnPercent`: the share of staff away above which leave approvals warn (D44); `attendance.checkInArea`, `correctionsPerMonth`, `correctionDaysBack`: checking in only at the branch and the limits on changes (D56, D58) | audited |
| `config/modules` | module switches: `states` (the organization's), `branches.{branchId}` (a branch's own), `updatedAt`, `updatedBy` (docs/MODULE_SWITCHES.md §2) | written only by `modules-set` (Super Admin), audited as `config.modules`; read by the organization's staff |
| `config/notifications` | which channels each notification uses: `events.{event}` (`inApp`, `whatsapp`, `email`: true or false; an email's `subject`, `body`), `branches.{branchId}.{event}` (a branch's own channel choices), `updatedAt`, `updatedBy` (docs/EMAIL.md §2) | written only by `notifications-set` (`config.manage`), audited as `config.notifications` / `config.notifications.branch`; read through a one-minute cache, and afresh by the senders |
| `emailOutbox/{id}` | an email to send: branchId, event, memberId or uid, vars, ref, status (QUEUED, SENDING, SENT, SKIPPED, FAILED; [moves](STATE_MACHINES.md#email-email)), attempts, nextAttemptAt, error, failedAt; once sent: messageId, toMasked, recipientName, subject, sentAt; TTL `expireAt` (+90 days) (docs/EMAIL.md §3) | queued in the transaction of the change it reports, sent by `email-send`; clients denied |
| `config/details` | `members`: the member details the organization needs (of `phone, email, dob, address, guardian, aadhaar`; standard `phone, dob, guardian` while absent), `updatedAt`, `updatedBy` (docs/LIBRARY.md §Members, Records missing details) | written only by `records-setNeeds` (`config.manage`), audited as `config.details`; read by the organization's staff |
| `config/detailsIndex` | which branches' older records have their birthday and missing-details fields: `members.{branchId}`, `employees.{branchId or HO}` = the version they were filled in with, `updatedAt` | written by `records-index` and the morning job `birthdayWishes` (`fillInOlderRecords`), each part only once every write of it went through; read by the console to know whether to ask |
| `config/targets` | each branch's monthly targets in `branches.{branchId}`: `newMembers`, `renewalRate` (%), `issues` (a field left out is no target), `updatedAt`, `updatedBy` (docs/INSIGHTS.md §3) | written only by `insights-setTargets` (`targets.manage`), audited as `config.targets`; read by the organization's staff |
| `trainingProgress/{uid}` | uid, orgId, decks.{deck}.{slideId} = the slide's hash when seen, updatedAt, createdAt (docs/HELP.md §5) | function-only (`training-seen`, in a transaction); read only through `training-mine` and `training-team`; not audited (D38) |
| `feedbackForms/{formId}` | orgId, title, intro, questions[{key, kind, label, required, options}], branchIds, audience, closesOn, status (DRAFT, PUBLISHED, CLOSED; [moves](STATE_MACHINES.md#feedback-form-feedbackform)), version, tally.{branchId} (counts as answers come in) (docs/FEEDBACK.md §7) | function-only; audited `feedback.*` |
| `feedbackResponses/{id}` | orgId, formId, branchId, source (MEMBER, VISITOR), answers, hasText, day, createdAt: nobody named (docs/FEEDBACK.md §3) | function-only; written with the form's counts in one transaction |
| `feedbackAnswered/{formId}__{memberId}` | orgId, formId, memberId, branchId: that a member answered, kept apart from what, with no time (docs/FEEDBACK.md §3) | function-only; one per member and form |
| `branchReviews/{branchId}__{week}` | orgId, branchId, branchName, week (its Monday), status (OPEN, CLOSED; [moves](STATE_MACHINES.md#weekly-review-branchreview)), figures {week, previous}, complete, agenda[], minutes, attendees, snapshot (action points at closing), version (docs/REVIEWS.md §6) | function-only; one per branch and week; audited `review.*` |
| `reviewActions/{actionId}` | orgId, branchId, text, owner {uid, name}, dueOn, status (OPEN, DONE; [moves](STATE_MACHINES.md#action-point-reviewaction)), raisedWeek, doneWeek, note | function-only; audited `review.*` |
| `enquiries/{enquiryId}` | branchId, source, name, phone, email, interests, notes, owner {uid, name}, status (NEW, CONTACTED, VISIT_BOOKED, JOINED, LOST; [moves](STATE_MACHINES.md#enquiry-enquiry)), lostReason, lostNote, member {id, code, name}, referrer {memberId, name, code, branchId}, origin, nextFollowUp {id, dueOn}, month, version (docs/ENQUIRIES.md §2) | function-only |
| `enquiryFollowUps/{id}` | enquiryId, branchId, name, phone, owner, dueOn, note, status (OPEN, DONE, CANCELLED; [moves](STATE_MACHINES.md#follow-up-enquiryfollowup)), outcome, remindOn (the next day the reminders read it: the due day, then the day after each reminder), remindedOn, doneAt, doneBy | function-only; reminded once a day by the hourly enquiries job |
| `enquiryStats/{branchId}_{month}` | branchId, month, sources.{source} {created, joined, lost}, owners.{uid} {assigned, joined, lost, name} (docs/ENQUIRIES.md §8) | function-only; increments in each change's own transaction |
| `enquirySources/{web_… or meta_…}` | enquiryId: the enquiry a website submission or a lead was taken into | function-only; created with it, so each is taken in once |
| `referralRewards/{friendMemberId}` | referrerMemberId, branchId, friendMemberId, friendName, friendCode, enquiryId, terms (DISCOUNT amountMinor, or DAYS days), status (AVAILABLE, USED; [moves](STATE_MACHINES.md#referral-reward-referralreward)), paymentId, subscriptionId, grantedAt, usedAt (docs/ENQUIRIES.md §5) | function-only; one per friend, made at the friend's first payment |
| `config/enquiries` | websiteAuto, reward, and branches' own in `branches.{branchId}` (docs/ENQUIRIES.md §6) | written by `enquiries-saveSettings` / `-saveBranchSettings` |
| `config/metaLeads`, `private/metaLeads`, `metaLeads/{leadgenId}` | the Facebook page, forms → branches; the page token, app secret and verify token, sealed (`private`, closed to clients); each lead noted once: status (RECEIVED, DONE, FAILED; [moves](STATE_MACHINES.md#lead-metalead)), formId, branchId, enquiryId, tries, error, nextTryAt (docs/ENQUIRIES.md §7) | function-only (Super Admins and Meta's webhook) |
| `cashBooks/{branchId}` | branchId, drawerMinor, pettyMinor, inTransitMinor, closedThrough (the last day closed), lastDay (the last day with figures), lastClose {day, countedMinor, differenceMinor} (docs/CASHBOOK.md §3) | function-only; written with every entry, in the same transaction |
| `cashEntries/{entryId}` | branchId, book (DRAWER, PETTY), kind (PAYMENT, REFUND, OTHER_IN, OTHER_OUT, HANDOVER, HANDOVER_BACK, TO_PETTY, DIFFERENCE, TOPUP, SPEND, EXPENSE, CORRECTION), direction (IN, OUT), amountMinor, balanceAfterMinor, day, month, number, note, payment / handover / expense / corrects, from, paidTo, receipt {path, bucket, contentType, size, fileName}, noReceiptReason, by {uid, name}, at; a cash payment's id is `p_{paymentId}` | function-only; **written once, never changed or removed** (a correction is a new entry); never on a closed day |
| `cashDays/{branchId}_{day}` | branchId, day, month, open {drawerMinor, pettyMinor}, drawerInMinor, drawerOutMinor, pettyInMinor, pettyOutMinor, entryCount, kinds.{kind} {inMinor, outMinor, count}, close {countedMinor, expectedMinor, differenceMinor, by} (docs/CASHBOOK.md §7) | function-only; increments in each entry's own transaction |
| `cashHandovers/{handoverId}` | branchId, branchName, number (`CH-{code}-0001`), amountMinor, status (SUBMITTED, RECEIVED, RETURNED, WITHDRAWN; [moves](STATE_MACHINES.md#cash-handover-cashhandover)), from, to, note, day, entryId, countedMinor, differenceMinor, flagged, decidedBy, decidedAt, decisionNote, backEntryId (docs/CASHBOOK.md §5) | function-only; audited `cash.handover*` |
| `cashCloses/{branchId}_{day}` | branchId, day, month, expectedMinor, countedMinor, differenceMinor, flagged, pettyMinor, inTransitMinor, denominations, note, by, at (docs/CASHBOOK.md §6) | function-only; created once per day, never changed |
| `expenses/{expenseId}` | branchId, number (`EX-{code}-00001`), kind (EXPENSE, BILL), category {id, name}, vendor, description, billNumber, billDate, month, amountMinor, gstMinor, dueOn, attachment, noBillReason, status (DRAFT, SUBMITTED, APPROVED, REJECTED, PAID; [moves](STATE_MACHINES.md#expense-expense)), approval {level (BRANCH, ORG), limitMinor}, createdBy, submittedAt, decidedBy, decidedAt, decisionNote, paid {method (PETTY_CASH, BANK), paidOn, reference, entryId, by} (docs/EXPENSES.md §2) | function-only; audited `expense.*` |
| `expenseStats/{branchId}_{month}` | branchId, month, approvedMinor, gstMinor, approvedCount, byCategory.{id} {name, amountMinor, gstMinor, count}, paidMinor, paidCount, paidBy.{method} (docs/EXPENSES.md §6) | function-only; increments in each approval's and payment's own transaction |
| `config/expenses` | categories [{id, name, active}], limitMinor, dueSoonDays, and branches' own limit in `branches.{branchId}.limitMinor` (docs/EXPENSES.md §7) | written by `expenses-saveSettings` / `-saveBranchSettings` |
| `vendors/{vendorId}` | name, nameLower, contactName, phone, email, gstin, address, paymentTermsDays, bank {accountName, bankName, ifsc, last4, account (sealed, D23)}, notes, status (ACTIVE, INACTIVE; [moves](STATE_MACHINES.md#vendor-vendor)), createdBy (docs/PURCHASING.md §2) | function-only; audited `vendor.*` (never the account number) |
| `vendorKeys/{gstin:… \| phone:…}` | vendorId, name: no two vendors share a GSTIN or a phone number | function-only; made, moved and removed in the vendor's own transaction |
| `jobOpenings/{openingId}` | branchId, branchName, title, titleLower, departmentId, departmentName, designationId, designationName, positions, filled, applications, notes, siteJobId, status (OPEN, ON_HOLD, CLOSED; [moves](STATE_MACHINES.md)), statusReason (docs/HIRING.md §1) | D66; readable by `hiring.view` at the branch |
| `jobApplications/{applicationId}` | branchId, openingId, openingTitle, name, nameLower, phone, phoneKey (last ten digits), email, emailKey (hashed), note, source (STAFF, WEBSITE), submissionId, cv {path, bucket, contentType, size, fileName}, seenBefore[{applicationId, openingTitle, stage}], stage (NEW, SHORTLISTED, INTERVIEW_BOOKED, INTERVIEWED, OFFERED, JOINED, REJECTED; [moves](STATE_MACHINES.md)), rejectReason, interviewId, interviewerUids, lastRating, employeeId, joiningDate, history[] (docs/HIRING.md §2) | D66; readable by `hiring.view` at the branch and its interviewers; the CV only through `hiring-cv` |
| `jobApplicationKeys/{openingId}_p_{digits}`, `…/{openingId}_e_{hash}` | applicationId, openingId | D66; one application per opening and phone, and per opening and email; function-only |
| `interviews/{interviewId}` | applicationId, branchId, candidateName, openingTitle, at, minutes, place, interviewers[{uid, name}], interviewerUids, feedback.{uid} {rating, notes, name, at}, status (BOOKED, DONE, CANCELLED; [moves](STATE_MACHINES.md)), cancelReason (docs/HIRING.md §3) | D66; readable by `hiring.view` at the branch and its interviewers |
| `upkeepTasks/{taskId}` | branchId, number (`UP-{code}-00001`, per branch), title, where, details, urgency (LOW, NORMAL, HIGH, URGENT), status (REPORTED, ASSIGNED, DONE, CLOSED, CANCELLED; [moves](STATE_MACHINES.md#upkeep-task-upkeeptask)), reportedBy, assignee ({kind STAFF, uid, name} or {kind HANDYMAN, name, phone}), assigneeUid, dueOn, assignedBy, done {by, at, note}, cost {amountMinor, note, by}, signedOff, cancelled, reopened, photoCount (docs/BRANCH_OPS.md §1) | D67; function-only (read through `upkeep-*`: `upkeep.manage` at the branch, the reporter, the staff assignee); audited `upkeep.*` |
| `upkeepTasks/{taskId}/photos/{photoId}` | stage (REPORTED, DONE), by, the file (path, bucket, contentType, size, fileName) | D67; function-only; at most 12 a task |
| `checklistTemplates/{checklistId}` | name, kind (OPENING, CLOSING, MONTHLY_SAFETY, CUSTOM), items[{key, label, needsPhoto}], status (ACTIVE, ARCHIVED), updatedBy (docs/BRANCH_OPS.md §2) | D67; function-only (read through `checklists-*`); audited `checklist.*` |
| `checklistSchedules/{scheduleId}` | branchId, checklistId, frequency (DAILY, WEEKLY, MONTHLY), weekdays, monthDay, dueBy (`HH:mm`), status (ACTIVE, PAUSED), activeFrom, updatedBy | D67; function-only |
| `checklistRuns/{scheduleId}__{day}` | branchId, scheduleId, checklistId, name, kind, day, dueBy, items (the checklist as it was), photos.{itemKey}, photoCount, answers.{itemKey} {done, note}, status (OPEN, SUBMITTED, MISSED; [moves](STATE_MACHINES.md#checklist-run-checklistrun)), late, startedBy, submittedBy, submittedAt, missedAt | D67; function-only; one per schedule and day; never changed once submitted or missed |
| `checklistRuns/{runId}/photos/{photoId}` | itemKey, by, the file | D67; function-only |
| `circulars/{circularId}` | title, body, pdf (the file or null), audience {branchIds, roles, departmentIds: empty means everyone}, ackBy, status (DRAFT, PUBLISHED, WITHDRAWN; [moves](STATE_MACHINES.md#policy-circular-circular)), version, publishedAt, publishedBy, withdrawn {by, at, reason}, createdBy (docs/BRANCH_OPS.md §3) | D67; function-only (read through `circulars-*`: publishers see all, staff those meant for them); audited `circular.*` |
| `circulars/{circularId}/versions/{version}` | version, title, body, pdfName, … as published | D67; function-only; created once per version |
| `circularAcks/{circularId}_{uid}` | circularId, uid, name, employeeId, version, acknowledgedAt | D67; function-only; a new version needs a new acknowledgement (its `version` is raised); removed with a mistaken employee who is deleted |
| `assets/{assetId}` | tag (`AST-00001`, across the organization), name, category (SCANNER, PC, PRINTER, BIKE, OTHER), make, model, serial, branchId, status (IN_STORE, ASSIGNED, IN_REPAIR, DISPOSED; [moves](STATE_MACHINES.md#asset-asset)), holder {employeeId, uid, name, since}, purchase {date, priceMinor, vendorId, vendorName, invoiceNumber}, warrantyUntil, amcUntil, condition (GOOD, FAIR, POOR), notes, disposal {on, reason, valueMinor, by}, documentCount (docs/BRANCH_OPS.md §4) | D67; function-only (read through `assets-*`: `assets.view` at the branch, the holder their own); audited `asset.*` |
| `assets/{assetId}/attachments/{fileId}` | kind (INVOICE, WARRANTY, AMC, OTHER), by, the file | D67; function-only; listed in the file register (`assetFile`) |
| `assetEvents/{eventId}` | assetId, tag, branchId, kind (ADDED, EDITED, HANDED_OUT, RETURNED, MOVED, REPAIR_SENT, REPAIR_BACK, REPAIRED, DISPOSED), employeeId, name, condition, note, costMinor, fromBranchId, toBranchId, by, at | D67; function-only history, written in each change's transaction, never changed (a mistaken employee's delete only clears `employeeId`) |
| `purchaseOrders/{orderId}` | number (`PO-{YYYY}-00001`), branchId, vendor {id, name, gstin, phone, email, address, paymentTermsDays}, orderDate, expectedOn, notes, lines[{lineId, kind (BOOK, OTHER), bookId, isbn, title, author, quantity, unitPriceMinor, discountBp, gstBp, grossMinor, discountMinor, taxableMinor, gstMinor, totalMinor, receivedQty, billedQty}], totals, status (DRAFT, PENDING, APPROVED, SENT, PARTLY_RECEIVED, RECEIVED, CLOSED, CANCELLED; [moves](STATE_MACHINES.md#purchase-order-purchaseorder)), approval {level (NONE, BRANCH, ORG), selfApproveMinor, branchLimitMinor}, createdBy, submittedAt, decidedBy, decidedAt, decisionNote, sent {method, to, by, on}, pdf {path, bucket}, billedMinor, closeReason, cancelReason (docs/PURCHASING.md §3–§6) | function-only; audited `purchase.*`; Receive books counts its deliveries in the copies' own transaction |
| `purchaseOrders/{orderId}/receipts/{receiptId}` | source (COPIES, ITEMS), lines[{lineId, title, quantity, excess}], excessReason, note, by, requestId, at, copies (docs/PURCHASING.md §5) | function-only; created once per delivery |
| `vendorBills/{billId}` | orderId, orderNumber, branchId, vendor {id, name}, billNumber, billDate, month, dueOn, lines[{lineId, title, quantity, expectedMinor}], amountMinor, gstMinor, expectedMinor, differenceMinor, flags, differenceNote, status (UNPAID, PAID, CANCELLED; [moves](STATE_MACHINES.md#vendor-bill-vendorbill)), createdBy, paid {paidOn, reference, by}, cancelReason (docs/PURCHASING.md §7) | function-only; audited `purchase.bill*` |
| `vendorBillKeys/{vendorId}_{number}` | vendorId, billNumber (in capitals, without spaces), bills.{billId} {orderId, orderNumber}: the vendor's bills with this number that aren't cancelled (docs/PURCHASING.md §7) | function-only; made or added to in each bill's own transaction, its entry removed when the bill is cancelled |
| `purchaseStats/{branchId}_{month}` | branchId, month, billedMinor, gstMinor, count, paidMinor, vendors.{vendorId} {name, billedMinor, gstMinor, count, paidMinor} (docs/PURCHASING.md §8) | function-only; increments in each bill's own transaction (recorded, paid, cancelled) |
| `config/purchasing` | selfApproveMinor, branchLimitMinor, billToleranceMinor, gstin, terms (docs/PURCHASING.md §4) | written by `purchasing-saveSettings` |
| `config/invoices` | registration {legalName, gstin, stateCode, address, invoiceSeries, creditNoteSeries} or null, charges.{SUBSCRIPTION, DELIVERY_FEE} {sac, rateBps}, pricesIncludeTax, and a branch's own registration in `branches.{branchId}.registration` (docs/INVOICES.md §3) | written by `invoices-saveSettings` / `-saveBranch` (`invoices.configure` for all branches), audited `config.invoices*` |
| `invoices/{inv_paymentId \| cn_refundId}` | type (INVOICE, CREDIT_NOTE), number, series, fy, seq, issuedOn, issuedAt, month, branchId, supplier (the registration), recipient (the member), place, placeFrom (member, branch, registration: where the place of supply came from), interState, lines[{kind, description, sac, rateBps, discountMinor, deductions[{label, amountMinor, kind (DISCOUNT, CREDIT)}], taxAdded, taxableMinor, cgstMinor, sgstMinor, igstMinor, totalMinor}], totals, pricesIncludeTax, paymentId, receiptNo; a credit note's refundId, of {invoiceId, number, issuedOn}, reason (what has been credited is kept on the payment's `invoice`: creditedMinor, creditedTaxableMinor; docs/INVOICES.md §4–§5) | function-only; issued in the payment's or refund's transaction, never changed |
| `invoiceStats/{gstin}_{month}` | gstin, legalName, month, invoices and creditNotes {count, taxableMinor, cgstMinor, sgstMinor, igstMinor, totalMinor}, rows by type, rate and place (docs/INVOICES.md §7) | function-only; added to in each document's transaction |
| `discounts/{discountId}` | name, kind (PERCENT, AMOUNT), percent, amountMinor, planIds, validFrom, validTo, status (ACTIVE, ARCHIVED; [moves](STATE_MACHINES.md#discount-discount)), note (docs/INVOICES.md §6) | function-only; audited `discount.*` |
| `config/discounts` | approvalAboveMinor (docs/INVOICES.md §6) | written by `discounts-saveSettings`, audited `config.discounts` |
| `discountStats/{discountId}_{branchId}_{month}` | discountId, name, branchId, month, count, offMinor, paidMinor, updatedAt (docs/INVOICES.md §6) | function-only; added to in each payment's transaction |
| `dailySummaries/{day}__{uid}` | uid, name, email, day, branchIds, access (hash of the person's permissions and branches when written; its email goes only while they match), waiting[{key, count}], happened[{key, count, amountMinor?}], waitingCount, empty, builtAt, readAt, snoozes, snoozedUntil, emailedAt, TTL `expireAt` (+60 days) (docs/INSIGHTS.md §6) | function-only; created once, never overwritten; `readAt` set once by `summary-read` (audited `summary.read`); `emailedAt` set once by the 11 am job `summaryEmails`, in the transaction that queues its email (`emailOutbox/summary_{id}`, docs/EMAIL.md §6) |
| top-level `config/modules` | head office's state of its own modules (the Website): `{ website, updatedAt }`, a module left out at its standard state (docs/MODULE_SWITCHES.md §2) | copied by `modules-set` when head office's state changes; read by every signed-in console (`config/{k}`) |
| top-level `referralCodes/{code}` | orgId, memberId: a member's refer-a-friend code, unique across Stories (docs/ENQUIRIES.md §5) | function-only; created with the member's `referralCode`, removed when a mistaken member is deleted |

### 3.3 Stored files (Cloud Storage)

Every place the app writes a file is in the file register, `functions/src/core/files.ts`, with the record that owns
each file there (docs/ARCHITECTURE.md §5, Stored files). Files are saved only through `saveFile` with a path made by
`filePath`; a unit test holds the code and `storage.rules` to the register.

| Path | Owned by (the file is in use while it holds the path) | Read by |
|---|---|---|
| `covers/{bookId}/{requestId}.{ext}` | `books/{bookId}.coverPath` | anyone (public catalogue artwork) |
| `site/{yyyy-mm}/{requestId}.{ext}` | any website item (`siteContent`, `siteBranches`, `sitePosts`, `sitePromotions`, `siteJobs`, `siteTestimonials`) whose draft or live copy shows it | its download address |
| `submissions/{submissionId}/resume.{ext}` | `siteSubmissions/{submissionId}.resume.path` | `site-resume` only |
| `hr/{orgId}/{employeeId}/{documentId}.{ext}` | `orgs/{orgId}/employees/{employeeId}/documents/{documentId}.storagePath` (uploads and issued letters alike) | `documents-open`, `offers-open` only (audited) |
| `employee-photos/{orgId}/{employeeId}/{random}.{ext}` | `orgs/{orgId}/employees/{employeeId}.photoPath` | its download address |
| `cash/{orgId}/{entryId}/receipt.{ext}` | `orgs/{orgId}/cashEntries/{entryId}.receipt.path` | `cash-receipt` only |
| `expenses/{orgId}/{expenseId}/bill-{random}.{ext}` | `orgs/{orgId}/expenses/{expenseId}.attachment.path` | `expenses-file` only |
| `purchasing/{orgId}/{orderId}/{number}.pdf` | `orgs/{orgId}/purchaseOrders/{orderId}.pdf.path` (the PDF last emailed to the vendor) | the email to the vendor only (`purchasing-pdf` makes the PDF afresh) |
| `receipts/{orgId}/{paymentId}/{file}` | `orgs/{orgId}/payments/{paymentId}.receiptPdfPath` (the receipt emailed to the member) | the *Payment receipt* email only (`payments-receipt`, `me-receipt` make the PDF afresh; docs/INVOICES.md §2) |
| `hiring/{orgId}/{applicationId}/cv-{random}.{ext}` | `orgs/{orgId}/jobApplications/{applicationId}.cv.path` | `hiring-cv` only (`hiring.view` at the branch, or the application's interviewers) |
| `branding/{orgId}/{random}.{ext}` | `orgs/{orgId}.branding.logoPath` | its download address |

Payslips and letter previews are made when they are opened and never stored. A file no record owns any more (its
record deleted, the file replaced, an upload whose change failed) is a leftover file: Master control → Leftover files
and `npm --prefix functions run files:leftovers` find and delete them, audited in the platform log
(`platformAuditLogs`, action `files.leftovers.delete`) before any file goes. The script's entry names who ran it (the
Google account of their sign-in, or `--by`; it refuses to delete without one), and files it could not delete get a
second entry, `files.leftovers.deleteFailed`. Deleting an employee added by mistake deletes their photo, documents
and letters, and anything else under their two folders, after the commit.

## 4. Index plan (initial — only for known queries)

| Collection | Query | Composite index |
|---|---|---|
| `copies` | branch shelf/status lists | `currentBranchId ASC, status ASC, bookId ASC` |
| `copies` | find available copy of a title at a branch | `bookId ASC, currentBranchId ASC, status ASC` |
| `loans` | member's current books | `memberId ASC, status ASC, issuedAt DESC` |
| `loans` | branch issued today | `branchId ASC, issuedAt DESC` |
| `reservations` | queue for a title at a branch | `bookId ASC, branchId ASC, status ASC, queuedAt ASC` |
| `subscriptions` | expiry sweep / expiring soon | `status ASC, endAt ASC` |
| `deliveryOrders` | dispatcher board / my deliveries | `branchId ASC, status ASC, slot.start ASC`; `assigneeEmployeeId ASC, status ASC` |
| `taskInstances` | my work / branch board / reminder sweep | `assigneeEmployeeIds CONTAINS, dateKey ASC`; `branchId ASC, status ASC, dueAt ASC`; `status ASC, nextReminderAt ASC` |
| `attendance` | branch day view | `branchId ASC, dateKey ASC` |
| `catalog/books` | explore filters | `status, ageGroup, genres CONTAINS, titleNormalized`; `searchTokens CONTAINS, titleNormalized` |
| `members` | lookup | single-field on `code`; phone via `phoneIndex` |
| `members`, `employees` | birthdays at a branch, and the daily wishes (collection group) | `homeBranchId, status, birthMD` / `branchId, status, birthMD`; group `status, birthMD` / `birthMD, status` (D45) |
| `members`, `employees` | records missing details at a branch | `homeBranchId` / `branchId` with `missingDetails CONTAINS` (merged single-field indexes) |
| `cashEntries`, `cashHandovers`, `cashCloses`, `cashDays`, `expenses` | the cash book's day and lists; expenses by branch, person and status, waiting for approval, bills due | `firebase/firestore.indexes.json`; listed in docs/CASHBOOK.md §8 and docs/EXPENSES.md §8 |
| `vendors`, `purchaseOrders`, `vendorBills` | vendors by name; orders by branch and status, waiting for approval, open orders for the reports; bills by branch, status and due date | `firebase/firestore.indexes.json`; listed in docs/PURCHASING.md §10 |
| `resignations`, `jobOpenings`, `jobApplications`, `interviews`; `line.next` on requests | resignations by branch and status, a manager's team; openings and applications by branch and stage, duplicates by phone and email key; interviews by interviewer; the hourly job's due reminders and escalations | `firebase/firestore.indexes.json` |
| `upkeepTasks`, `checklistRuns`, `checklistSchedules`, `circularAcks`, `assets`, `assetEvents` | upkeep by branch and status, a person's tasks, overdue ones for the morning job; runs by branch and day, open runs past their time; a person's acknowledgements; assets by branch and status, by holder, warranties and AMCs ending; an asset's history (docs/BRANCH_OPS.md) | `firebase/firestore.indexes.json` |
| several | the overviews', report's and side-by-side counts | `firebase/firestore.indexes.json`; listed in docs/INSIGHTS.md §8 |

Single-field exemptions for large text fields (`synopsis`, `before`/`after` in audit) to avoid index write costs.

## 5. Concurrency & invariants (enforced in function transactions)

| Invariant | Mechanism |
|---|---|
| A copy is issued to at most one loan | Transaction reads copy; requires `status ∈ {AVAILABLE, RESERVED(for this member)}`; sets `ISSUED`, `activeLoanId`. Second concurrent transaction retries, re-reads `ISSUED`, fails with `COPY_NOT_AVAILABLE`. |
| Member never exceeds plan limit | Same transaction reads `subscription.activeLoanCount` and `maxSimultaneousBooks`; increments on issue, decrements on return. Return frees exactly one slot. |
| No borrowing without an active term | Transaction checks `status == ACTIVE && now < endAt` (does not wait for the expiry sweep). |
| No exchange quota | There is none: `exchangesThisTerm` / `lifetimeExchanges` are counters, never limits. |
| Reservation allocation is atomic | Allocation transaction takes the oldest `WAITING` reservation and an `AVAILABLE` copy together. |
| Transfers are valid state machines | `IN_TRANSIT` only from `AVAILABLE`; receive only if `transfer.status == IN_TRANSIT` and copy in the transfer. |
| Deposit balance == Σ ledger | Balance changed only by `deposits.post()` in the same transaction as the ledger entry; nightly reconciliation job flags drift. |
| Webhook processed once | Transaction `create()`s `paymentEvents/{eventId}`; already-exists → no-op. |
| One attendance per employee/day | Deterministic ID; check-in uses `create()`; check-out requires existing doc without checkout. |
| A record deleted by mistake leaves nothing behind | The plan and the delete read the same documents; the delete reads them again in its own transaction, refuses if money moved or another record refers to it, and removes the record, its sub-records and index entries with its audit entry in one transaction (at most 450 writes, else `TOO_MANY_LINKED`). The number counter goes back only when the record holds the latest number (`core/numbering.ts` `planCounterRollback`). Two deletes at once: the second re-reads, finds nothing, and fails `NOT_FOUND`. Stored files go after the commit. |
| The cash book never pays out more than it holds | Every entry goes through `BookWriter.post` (`cashbook/model.ts`), in the transaction that reads `cashBooks/{branchId}`: a cash out, handover or petty spend that would take its book below nothing is refused (`CASH_SHORT`, `PETTY_SHORT`); two at once from one drawer, the second re-reads and is refused. A cash payment's entry has the payment's id, so it is written once. |
| Nothing changes on a closed day | The book's `closedThrough` is read before each entry: an entry on or before it is refused (`DAY_CLOSED`); entries go to the day after once today is closed. Entries are created, never updated. |
| An expense is decided and paid once | Approve, reject and pay read the expense in their transaction and require `SUBMITTED` (`APPROVED` to pay); the second of two at once re-reads and is refused (`ALREADY_DECIDED`). |
| One task completion | Completion transaction requires `status ∈ {PENDING, IN_PROGRESS, OVERDUE, REJECTED}` and all mandatory items answered. |

## 6. Denormalized fields register

| Field | Source of truth | Updated by | If inconsistent |
|---|---|---|---|
| `subscriptions.activeLoanCount` | count of ACTIVE loans for subscription | circulation transactions | nightly `reconcileLoanCounts` recomputes + audit |
| `members.activeLoanCount` | same | same | same job |
| `depositAccounts.balanceMinor` | ledger | `deposits.post()` | reconciliation flags, finance adjusts via ledger |
| `branches/*/availability/{bookId}` | copies by status | circulation/transfer transactions | rebuild job per branch; UI shows "check at counter" semantics — never used for issuing |
| `copies.bookTitle`, `loans.bookTitle` | `catalog/books` | catalogue edit trigger (fan-out, batched) | cosmetic only; rebuild job |
| `employees.currentBranchId` | current effective assignment | assignment function + daily job | daily job recomputes |
| `members.birthMD`, `members.missingDetails` | the member's own fields and status | `members-register`, `-update`, `-setStatus` (`memberFacts`) | `records-index` or the morning job works them out again for a branch (once per `FACTS_VERSION`) |
| `employees.birthMD`, `employees.missingDetails`, `employees.onPayroll` | the record, its private profile, its salaries | every HR action that changes them (`employeeFacts`; docs/HRMS.md §5) | same |
| `dailyStats`, org summaries | transactional collections | triggers / scheduled aggregation | rebuild from source for a date range |

## 7. Future-proofing seams

- **Family membership:** `members.accountHolderUid` already decouples the person who pays from the reader;
  add `households/{id}` + household-level plans later, populate `members.householdId`. No migration of loans.
- **Cross-branch borrowing:** loans already carry `branchId` (issuing) separate from the copy's `owningBranchId`;
  revenue attribution can be derived later.
- **Advanced search:** `SearchService` interface; Firestore-token implementation now.
