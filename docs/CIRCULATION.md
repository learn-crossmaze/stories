# StoryMaze — Circulation

All circulation changes are Cloud Function commands (one Firestore transaction each, audited, idempotent via
`requestId`). The rules below are enforced on the server; the desk UI only mirrors them (see _The desk_ below for
what it checks before asking).

## Final rules (BUSINESS_RULES 5–8)

- **Limit = books held at the same time**: `activeLoanCount + allocatedCount ≤ plan.maxSimultaneousBooks`.
  Allocated reservation holds count (D2). A return frees exactly one slot.
- **Unlimited exchanges.** `exchangesThisTerm` and `lifetimeExchanges` are counters, never limits.
- **No borrowing period, no due date, no fines.** Loans have no `dueAt`; the UI shows only how long a book has
  been with the member. (Tested: no loan field matches due/fine/overdue.)
- **Active subscription required to borrow, exchange or reserve** — checked against the clock inside the
  transaction, not the hourly sweep. **Returns are always allowed**, even after expiry.
- **Home branch only (D11).** A member borrows, exchanges and reserves at their home branch: `circulation-issue`,
  `circulation-exchange`, `reservations-place`, `me-reserve`, `deliveries-create` and the books a delivery takes out
  are refused at any other branch with `failed-precondition` / **`NOT_HOME_BRANCH`** ("… is a member of another
  branch, and borrows and reserves there only."). Returns are taken at any branch.

## Copy state machine

```text
                        ┌──────────── dispatch ─────────────┐
 acquire ─► AVAILABLE ──┼── allocate ─► RESERVED ── issue ─►│ ISSUED ── return ─► UNDER_INSPECTION ── pass ─► AVAILABLE
                │  ▲    │               │  (release/expire/  │   │                        │
                │  └────┼───────────────┘   cancel)          │   └─ declare lost ─► LOST  └── fail ─► DAMAGED
                │       └─► IN_TRANSIT ── receive ─► AVAILABLE / DAMAGED (at destination)
                ├─► DAMAGED ── repair ─► AVAILABLE;   DAMAGED ─► LOST / RETIRED
                ├─► LOST (missing from shelf) ── found ─► UNDER_INSPECTION;   LOST ─► RETIRED
                └─► RETIRED (terminal, kept forever)
```

The chart is a summary; the declared machine is `functions/src/machines/copies.ts`, shown in full with who may make
each move in [STATE_MACHINES.md](STATE_MACHINES.md#copy-copy). Every move not declared there is rejected with
`INVALID_TRANSITION` before anything is written (unit-tested for all 64 pairs). Loans, reservations and transfers have
machines of their own there too.

## Commands

| Command                   | Permission (at branch) | Does                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `circulation-issue`       | `loans.issue`          | 1–10 scanned copies to a member, all-or-nothing. Copy must be at this branch and AVAILABLE, or RESERVED **for this member** (fulfils the reservation)                                                                                                                                                                                                                                                                                 |
| `circulation-return`      | `loans.return`         | 1–30 copies, all-or-nothing (a drop-box pile; issue and exchange keep 1–10 each way). Loans → RETURNED; copies → UNDER_INSPECTION at the receiving branch; one audit entry and one message per member                                                                                                                                                                                                                                 |
| `circulation-exchange`    | `exchanges.process`    | Returns + issues in one transaction; exchange count = min(returned, issued)                                                                                                                                                                                                                                                                                                                                                           |
| `circulation-declareLost` | `copies.writeOff`      | Loan and copy → LOST, slot freed, **deposit deduction proposed** (D5: replacement price, else copy cost; capped at the balance, remainder recorded as `uncoveredMinor`)                                                                                                                                                                                                                                                               |
| `copies-inspect`          | `copies.manage`        | UNDER_INSPECTION → AVAILABLE (or straight to the next waiting member) / DAMAGED; audited either way (`copy.inspected` / `copy.damaged`)                                                                                                                                                                                                                                                                                               |
| `copies-inspectMany`      | `copies.manage`        | Passes 1–50 copies at one branch in one transaction: each UNDER_INSPECTION → AVAILABLE in the condition on record (or to a waiting member; copies of one title go to different members, oldest first), one `copy.inspected` entry per copy. A copy someone else already decided is skipped and named in `skipped`; a copy at another branch refuses the whole call (`OTHER_BRANCH`). Damaged copies still go through `copies-inspect` |
| `copies-repair`           | `copies.manage`        | DAMAGED → AVAILABLE (or to the next waiting member); audited (`copy.repair`)                                                                                                                                                                                                                                                                                                                                                          |

Issuing at the desk, in an exchange and on a home-delivery dispatch all go through `writeIssue`, which also updates
the member's counters once (books out, holds used, lifetime loans and exchanges, a pending term rollover) and keeps
the shelf the copy left as its `lastLocationId` (its usual shelf, for putting it back; never cleared).

A list that names one copy twice, by its barcode and by its copy code, is refused (`INVALID_INPUT`) in issue, return
and exchange.

Concurrency: two librarians issuing the same copy — both transactions read the copy; Firestore retries the loser,
which then sees ISSUED and fails with "not available". Tested.

## The desk (`/ops/desk`, `apps/web/src/admin/circulation/Desk.tsx`)

- **Member desk, from the keyboard:** the page opens in _Find member_. Scan the card, scan the books, press Enter in
  the empty scan box (or the button, which says so); the desk goes back to _Find member_ with a line saying what was
  done for whom and **Open again** (which reads the member afresh). A scanner's own Enter never confirms. When the
  server refuses, the member and the scanned books stay and the scan box has the keyboard again.
- **No scan is lost:** books can be scanned faster than they are looked up; they wait their turn and nothing can be
  confirmed until all have landed. A book the member holds is ticked for return from the list on screen, with no
  lookup (by copy code; a label that differs from the code is looked up and matched by the copy). A scan that is not
  taken stays listed as "CODE: reason" until cleared. The desk stops at 10 books to issue.
- **Checked before asking the server** (only for books to issue, and only when the subscriptions have loaded): no
  term in force by the clock, a membership that is not active, or more books than the plan allows. The reason is
  shown and the button waits. A return on its own is never held back, and when the subscriptions could not be read
  the server decides.
- **Renew and pay at the desk:** a member with no term in force, or with a payment pending, gets the member page's
  subscription card under their name (Subscribe, Record payment, Collect online, with the same permissions at the
  member's home branch). The scanned books stay; afterwards only the plan and the member's counts are read again,
  and the scan box has the keyboard again (also after a payment taken while a term is still in force).
- **Opening the desk with the member chosen** (`paths.adminDeskFor(memberId)`, `/ops/desk?member=<id>`): _Issue /
  return_ on a member's page (shown with `loans.issue`, when the branch being worked at is the member's home
  branch and the membership is not closed) and _Hand over_ on each row of _Awaiting pickup_ on the Reservations
  page. The desk reads that member by id and opens them with the scan box ready. Members borrow at their home
  branch, which the find box sees to by searching this branch only; a member opened by id is therefore checked
  on the page (`homeBranchId` must be the desk's branch, otherwise a notice and the find box). The server does
  not make this check. A member who is missing or can't be read also lands on the find box with a notice. The
  link is used once: the parameter is taken out of the address so _Change member_ or a change of tab does not
  open the same member again.
- **Books held for the member** are listed on their card. A book held at this branch has an **Add** button that
  puts it on the list to issue without a scan: the copy is read by its id and goes through the same checks as a
  scanned one, and is refused if it is no longer held for this reservation (the holds are then read again). A
  hold at another branch is shown with the branch name and no button. Scanning stays the usual way; the server
  still refuses a copy held for someone else.
- **Reserve a title** on the member's card (with `reservations.manage` at the branch, a term in force and an
  active membership) opens the reserve dialog with the member and the scanned books kept; see _Reservations_.
- **Quick return:** any number of books; they are sent 30 to a call, and the books of a call that went through
  leave the list even when a later call is refused. Each row can be taken off the list.
- **Inspection:** every waiting copy is ticked; **Back on the shelf (N)** passes the ticked ones in one call
  (`copies-inspectMany`). _Damaged_ stays one copy at a time. Staff still decide: untick a book to leave it waiting.
  One stale row (a copy since moved to another branch, or removed) makes the server refuse the whole batch: the
  list is then read again and the rows that left it are named, so the next click passes the rest.
- **On a phone:** a paired scanner phone's Scan screen (Circulation → Scan, [DEVICES.md §4](DEVICES.md)) opens a
  member as the desk does (the same panel) and takes back, shelves or receives a scanned copy with the same actions,
  as the person signed in on the phone (D141).

## Reservations (M1.6)

`orgs/{o}/reservations`: WAITING → ALLOCATED → FULFILLED, or CANCELLED / EXPIRED.

- **Place** (`reservations.manage`): needs an active term; one open reservation per member per title;
  `waitingCount + allocatedCount < plan limit` (D2). If a copy is on the shelf it is **allocated immediately**
  (copy → RESERVED, held `reservationHoldHours`, default 48 — D3, `orgs/{o}/config/circulation`; the branch's own
  value in `branches.{b}` wins when set, D31, docs/CONFIGURATION.md §Branch settings); otherwise WAITING.
  `placeReservation` (shared by `reservations-place` and `me-reserve`) reads in two waves, each awaited with
  `inOrder`: first the member, branch, title, the "already reserved" query, the shelf query and the config, as
  plain reads; then the permission check together with the member's term. Nothing read in the first wave is
  judged or told to the caller before the permission check has passed, and the refusals keep their order: member
  not found, FORBIDDEN, branch not found, MEMBER_INACTIVE, NO_ACTIVE_SUBSCRIPTION, title not found,
  ALREADY_RESERVED, RESERVATION_LIMIT (`functions/test/emulator/speedReservations.test.ts`). Cancelling a held
  copy reads the copy, the next member waiting and the config alongside the permission check, which is listed
  first; a closed reservation is still NOT_OPEN only after that check.
- **Where staff reserve:** _Reserve a title_ at the desk (on the open member's card), on a member's page, on the
  Reservations page (member first, then the title) and _Reserve for a member_ on a book's page (the title is
  fixed, the member is found in the dialog; shown with `reservations.manage` and `members.view` at the branch
  being worked at, for an active title). All use one dialog (`ReserveDialog` in
  `apps/web/src/admin/members/memberDialogs.tsx`) and the same `reservations-place`, at the branch being worked
  at. Once a title is picked the dialog says what the shelf holds, from `copies-availability` ("1 on the shelf
  here: a copy will be held for pickup", or "None on the shelf here: the member joins the waiting list", with the
  other branches that have it). It stays open after each title, lists what was reserved, and each title is its
  own request.
- **Allocation** happens atomically whenever a copy becomes available at the branch (acquired or received,
  passed inspection, repaired, transfer received, hold released): the oldest WAITING reservation for the title gets
  it. Every path uses the one helper `allocate()` (`circulation/allocation.ts`), so the copy, reservation and member
  counters always change together and the member is always told the book is ready (`reservation_ready`). While
  Reservations is switched off at the branch (docs/MODULE_SWITCHES.md §4) nobody waiting gets it (`nextWaiting` finds
  none): the copy goes on the shelf, and the queue goes on once it is switched on again.
- **Hold expiry** (`reservations-expireHolds`, every 15 min, idempotent): expired holds pass to the next member
  waiting, else back to the shelf. Holds at a branch where Reservations is switched off (docs/MODULE_SWITCHES.md) lapse
  too, at the time the member was given; their copy goes back on the shelf.
- Two members racing for the last copy: one ALLOCATED, one WAITING (tested).
- **The Reservations page** reads both lists (ready for pickup, waiting) once and shows their counts on the tabs
  (no count on a full page of 100). The first time _Waiting_ is opened it asks `copies-availabilityMany` (60 titles
  a call) which **other branch has each title on its shelf** and shows "Branch N" beside the row. This is a hint
  of that moment to ask that branch for a transfer: reservations stay per branch, the queue order is not changed,
  and the list works when the counts can't be read.

## Transfers

`orgs/{o}/transfers`: DRAFT → IN_TRANSIT → RECEIVED (or CANCELLED while DRAFT). Within one organization only.

- **Create/dispatch** (`books.transfer` at the sending branch): `transfers-create` takes **copy ids** (1–50, each
  once), not barcodes; every copy must be AVAILABLE on that branch's shelf, or nothing is written. With
  `dispatch: true` (what the console sends) the transfer is created already IN_TRANSIT in the same transaction:
  the copies move to IN_TRANSIT (`TRANSFER_DISPATCHED` each) and both audit entries (`transfer.create`,
  `transfer.dispatch`) are written. Without it the transfer is a DRAFT, sent later with `transfers-dispatch` or
  cancelled with `transfers-cancel`. Each item keeps the copy's `barcode`, and from dispatch its `conditionOut`.
- **Receive** (`books.transfer` at the destination): each scan is matched against the transfer's own copies
  (label first, then copy code), read in one go. A value that matches none is `NOT_IN_TRANSFER`, a copy received
  before is `ALREADY_RECEIVED`, and a copy named twice in one call is refused. Good copies go on the shelf there
  (or to a waiting member, oldest first), damaged ones to DAMAGED. A copy **keeps its condition** unless one is sent
  for it. With `locationId` (an open shelf of the destination; also needs `copies.manage` there) the copies free to
  shelve go **straight onto that shelf**; copies held for a member and damaged ones are not shelved. The answer
  says how many were shelved and lists the copies now **held for waiting members** (`allocated`, with the member's
  name and code only for staff with `members.view` there). `owningBranchId` never changes.
- **In the console** (`apps/web/src/admin/circulation/Transfers.tsx`): _New transfer_ opens on the scan field;
  each scan is listed at once and looked up behind, so the next book can be scanned straight away. Rows can be
  removed, the list stops at 50, and Dispatch waits until every row is a copy that can go. _Dispatch and start
  another_ keeps the dialog open for the next box. _Receive_ lists the copies still to come: scan or tick each,
  a scan that is not part of the transfer is refused at once, and a shelf can be picked for the lot. Afterwards
  the page says which books to set aside for members (the notice goes when the workspace moves to another
  branch). Both dialogs ask before a scanned list is thrown away. In both, a scan that lands on a tick box or a
  list does nothing (Enter does not press the main button there, and typed characters pick no option; arrow keys
  and Space still work), and a tick or a pick made with the mouse gives the keyboard back to the scan field.
- **From Receive books** (`apps/web/src/admin/catalogue/ReceiveSend.tsx`): a delivery just received can be sent
  on without scanning it again. _Send to branches_ takes a number per title and branch and sends one
  `transfers-create` with `dispatch: true` per branch (the copy ids come from the `copies-receive` answer; over
  50 copies for a branch are split into several transfers). Copies held for members waiting at the sending
  branch are left out, and a refusal (`COPY_NOT_AVAILABLE`) is shown for that branch only. Receiving at the
  destination is unchanged. See [LIBRARY.md](LIBRARY.md) (Receive books).
- All steps audited. Cross-branch _member_ borrowing is a later phase (the server refuses it today: `NOT_HOME_BRANCH`).
