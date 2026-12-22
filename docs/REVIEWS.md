# StoryMaze — Weekly branch reviews

Once a week a branch's people sit down with the week's figures: what went well, what didn't, and what to do about it.
StoryMaze keeps **one review per branch per week**: its **agenda**, started from what the week's figures suggest, **who
came**, the **minutes**, and **action points** with an owner and a due date that come back in every week's review
until they are marked done.

- Server: `functions/src/reviews/` — `model.ts` (where reviews and action points are kept, weeks, owners, which
  action points a week shows), `figures.ts` (the week's figures and the agenda they suggest), `reviews.ts` (the
  review's actions), `actions.ts` (the action points'); the routes in `index.ts`. States:
  `functions/src/machines/reviews.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/reviews/ReviewsPage.tsx`, `apps/web/src/data/reviews.ts`, the words in
  `apps/web/src/strings/reviews.ts`.
- Help: the _Weekly branch reviews_ guide (`apps/web/src/help/guides/reviews.ts`).

## 1. The module and who uses it

Everything here is the **`reviews` module** (_Weekly branch reviews_, docs/MODULE_SWITCHES.md), **Off on the live
project until a Super Admin switches it on** (`isNew`, D37/D39), for the organization or one branch; On in the
emulators.

The permission is **`reviews.manage`** ("Weekly branch reviews: the week's figures, minutes and action points"),
held by the Branch Owner and the Senior Librarian (and every Super Admin), **at the review's branch**. The page is
**Organization → Weekly reviews** (`/admin/reviews`), for the branch chosen in the top bar; a notice about an action
point opens its week there (`?branch=…&week=…`, moving to that branch once if the person works there).

## 2. A week's review and its figures

A week runs **Monday to Sunday (India time)** and is named by its Monday. A review can be held for any week that has
started, from 2024-01-01 on; the page offers the latest 12 weeks and every older week that has a review, and shows at
its top how many action points are still to do at the branch and how many are overdue.

**Starting** a week's review (`reviews-start`) takes **the week's figures beside the week before's**, from the same
counts as the dashboard and the monthly report (`functions/src/insights/figures.ts`: aggregates, no record read one
by one), and keeps them on the review, so the minutes sit next to the numbers the meeting saw. One review per branch
and week: its id is `{branchId}__{week}`, so two people starting it at once make one (the second is told
`REVIEW_STARTED`). Started before the week is over, the figures are _the week so far_; **Take the figures again**
(`reviews-refreshFigures`, open reviews only) takes them afresh, for the whole week once it is over.

| Part         | Figures                                                                 | Taken where the module is On | Shown to a reader with |
| ------------ | ----------------------------------------------------------------------- | ---------------------------- | ---------------------- |
| Members      | joined, renewals due and renewed, memberships ending in the next 7 days | always (core)                | `members.view`         |
| Lending      | books issued, returned, exchanges                                       | `desk`                       | `members.view`         |
| Reservations | waiting, books held for pickup (as they stand)                          | `reservations`               | `members.view`         |

Reservations waiting, books held and memberships ending in the next 7 days are counted **as they stand** when the
figures are taken, not for a week, so the week before has none of them (its column shows a dash and a line under the
table says why): what they stood at a week earlier isn't kept anywhere to count again.
| Payments | payments received and their amount (paise) | always (core) | `payments.view` |
| Deliveries | asked for, made | `deliveries` | `delivery.manage` |
| Attendance | days present (a half day counts half), late, on leave, absent | `attendance` | `attendance.view` |

Who sees which part is decided **each time the review is read**, by the reader's own permissions at the branch: a
Senior Librarian without `payments.view` sees no money, and is told that some figures aren't shown.

**What the figures suggest** for the agenda (`suggestions`, the reader's parts only): fewer books issued or fewer new
members than the week before (a fall of 20% or more, from at least 5 issues or 3 new members), less money received,
memberships due that were not renewed, memberships ending next week, reservations waiting and books held, deliveries
not made yet, more late days (at least 2, and 20% more than the week before). Week-on-week falls are compared only
once the week is over: on a Wednesday every week is "down".

## 3. Agenda, minutes, closing

The **agenda** starts from what the figures suggest and, when there are any, the action points still to do; staff
change, add (30 at most), remove and tick items as they are talked about, and _Add the suggested items_ brings back
any suggestion removed. With it are **who came** (names, up to 500 characters) and the **minutes** (up to 10,000).
_Save_ (`reviews-save`) keeps all three together; a save from a screen that showed an older version is refused
(`CHANGED_MEANWHILE`: reload to see the other person's changes, then make yours again).

**Closing** the review (`reviews-close`) when the meeting is over keeps, on the review, the action points as they
stood then, and nothing on it changes until it is **opened again** (`reviews-reopen`), which shows the live action
points again. States (`reviewMachine`): `OPEN` → `CLOSED` → `OPEN`.

## 4. Action points

An action point (`reviews-addAction`, in an open review) says **what is to be done**, **who will do it** (someone on
the branch's staff, chosen from those whose access covers it, or a name written for someone else) and **when it is
due** (not before the review's week). A member of staff who owns one gets a **notice** linking to the review (after
the commit, keyed by the request, so a retry doesn't tell them twice); so does a new owner when it changes hands.

**Carried over until done:** a week's review shows every action point raised in that week or before that is still to
do, those raised that week, and those done that week. One still to do after its due date is marked **overdue**.
_Mark done_ (`reviews-setActionDone`) records the week it was done in; _Not done after all_ carries it over again.
While it is to do, its words, owner, due date and a note on how it is going may change (`reviews-updateAction`);
once done, it is marked not done first (`ACTION_DONE`). States (`reviewActionMachine`): `OPEN` → `DONE` → `OPEN`.

## 5. Actions

| Action                             | Kind                                                         | Permission (at the branch)                    | Input                                                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reviews-list`                     | query                                                        | `reviews.manage`                              | `orgId, branchId` → every review's week, status and closing time (newest first; one a week at most, so the list stays small), action points to do and overdue |
| `reviews-get`                      | query                                                        | `reviews.manage`                              | `orgId, branchId, week` → the review (or null), the figures and suggestions the reader may see, its action points, the branch's staff (names)                 |
| `reviews-start`                    | command, audited `review.start`                              | `reviews.manage`                              | `orgId, branchId, week` (a Monday)                                                                                                                            |
| `reviews-refreshFigures`           | command, audited `review.figures`                            | `reviews.manage`                              | `orgId, branchId, week, version?`                                                                                                                             |
| `reviews-save`                     | command, audited `review.save`                               | `reviews.manage`                              | `orgId, branchId, week, version, agenda[{text, done}], minutes, attendees`                                                                                    |
| `reviews-close` / `reviews-reopen` | command, audited `review.close` / `review.reopen`            | `reviews.manage`                              | `orgId, branchId, week, version?`                                                                                                                             |
| `reviews-addAction`                | command, audited `review.addAction`; tells the owner         | `reviews.manage`                              | `orgId, branchId, week, text, ownerUid \| null, ownerName, dueOn`                                                                                             |
| `reviews-updateAction`             | command, audited `review.updateAction`; tells a new owner    | `reviews.manage` at the action point's branch | `orgId, actionId, text, ownerUid \| null, ownerName, dueOn, note`                                                                                             |
| `reviews-setActionDone`            | command, audited `review.actionDone` / `review.actionUndone` | `reviews.manage` at the action point's branch | `orgId, actionId, done`                                                                                                                                       |

Every action is in the `reviews` module (refused with `MODULE_OFF` where it is off at the branch). The audit details
of `review.*` need `reviews.manage` (docs/RBAC.md §5.1). Refusals in plain words: `REVIEW_STARTED`,
`CHANGED_MEANWHILE`, `NOT_OPEN` (a closed review), `ACTION_DONE`, `BRANCH_ARCHIVED`, an owner who doesn't work at
the branch, a due date before the week, a week not started yet.

## 6. Data and indexes

| Collection (under `orgs/{orgId}/`) | Holds                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `branchReviews/{branchId}__{week}` | orgId, branchId, branchName, week, status (`OPEN`, `CLOSED`), figures {week, previous} (every part On at the branch when taken), complete (the week was over), figuresAt, agenda[{text, done}], minutes, attendees, snapshot (the action points at closing, null while open), version, closedAt/By, created/updated at and by |
| `reviewActions/{actionId}`         | orgId, branchId, text, owner {uid \| null, name}, dueOn, status (`OPEN`, `DONE`), raisedWeek, doneWeek, note, doneAt/By, created/updated at and by                                                                                                                                                                            |

Both are read and written only by the functions (the rules deny clients). Composite index: `branchReviews`
(`branchId`, `week` descending) for the list; the action points' queries are equalities only.
