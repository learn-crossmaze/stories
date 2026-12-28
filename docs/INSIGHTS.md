# StoryMaze — Overviews, reports and the daily summary

How StoryMaze sums up its branches for the people who run them: **Branches side by side** on the Dashboard with each
branch's **targets**, the **Members**, **Lending** and **Catalogue overviews**, the **monthly branch report**, and the
**daily summary** each staff member sees at 10 am.

- Server: `functions/src/insights/` — `figures.ts` (every count), `branches.ts`, `targets.ts`, `overviews.ts`,
  `report.ts`, `summary.ts`, `summaryEmail.ts` (the summary by email at 11 am); the routes in `index.ts`.
- Web: `apps/web/src/admin/insights/` — `SideBySide.tsx`, `Targets.tsx`, `Overviews.tsx`, `BranchReport.tsx`,
  `DailySummary.tsx`, the charts (`charts.tsx`) and their arithmetic (`gauge.ts`); `apps/web/src/data/insights.ts`;
  the words in `apps/web/src/strings/insights.ts`.

**Every figure is counted on the server with `count()` and `sum()` aggregates** (one read per 1,000 documents
counted), one call per screen. Nothing here reads members, loans or payments one by one, and nothing is stored but
the targets and the daily summaries.

## 1. Two module switches (Master Control → Modules)

| Module                             | What it covers                                                                                    | Actions                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `insights` — Overviews and reports | Branches side by side, branch targets, the three overviews, the monthly report                    | `insights-*`                                   |
| `dailySummary` — Daily summary     | The 10 am summary, putting it off, "Got it", who has read it, the morning job, its email at 11 am | `summary-*`, `dailySummaries`, `summaryEmails` |

Both are **new modules (`isNew`): Off on the live project until a Super Admin switches them on**, for the
organization or for one branch to try first (docs/DECISIONS.md D37). Hiding screens nobody has seen yet surprises no
one, while a window that opens for every member of staff at 10 am is an organization's choice to make; keeping the
two apart lets an organization take the reports without the window. The Dashboard itself stays core. In the
emulators both are On, so they can be tried.

Each figure also follows the module of the page it sums up, at the branch it is about: issues and returns need the
desk (`desk`), the reservation queue `reservations`, open deliveries `deliveries`, staff and attendance
`attendance`; a branch where a module is off shows "Not counted" (side by side, its targets and the Lending overview)
or leaves the part out (the report, the summary). Members, payments and the catalogue are core.

## 2. Branches side by side (Dashboard)

For people **who see reports (`reports.view`) for every branch** (`insights-branches`; anyone else is refused in plain
words: one branch's staff have their own branch on the Dashboard already). One row per active branch where
`insights` is On:

| Column                        | What it counts                                                                                    | Needs                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Issued today / Returned today | Loans issued, and returned, at the branch today (India time)                                      | `members.view`, desk On             |
| Active members                | Members whose paid term is still running (`renewalDueAt` from now on, the member list's "Active") | `members.view`                      |
| Renewals due this week        | Members whose term ends in the next 7 days                                                        | `members.view`                      |
| Reservations waiting          | Members in the branch's reservation queue                                                         | `members.view`, reservations On     |
| Open deliveries               | Deliveries waiting to go out, out, or on their way back                                           | `delivery.manage`, home delivery On |
| Staff present                 | Staff in today (late ones too) of those who work there                                            | `attendance.view`, attendance On    |

A column the viewer may not see is left out; a cell for a module that is off at that branch says "Not counted".

**This month against targets** (the gauges): new members and books issued this month so far (books issued only
where the desk is On; elsewhere "Not counted"), each against the branch's monthly target with a mark where an even
pace would have it today: **Target met**, **On track** (at least 90% of the pace), or **Behind**; and the share of
terms that ended in the last 30 days that were renewed, against the branch's target rate. Without a target the figure stands alone ("No target set"). Words carry it all; the bar only
shows how full it is. "New members" everywhere in Insights (here, the members overview, the monthly report, the
daily summary) counts members registered in StoryMaze: members brought in from an old system ([IMPORT.md](IMPORT.md))
joined before and are left out (`source` `IMPORT`; one more count query, with its own index).

**Staff today**: each branch's staff in on time, in late, on leave, and not in yet, as one bar with the counts beside
it. **This week**: books issued and returned each day, Monday to Sunday, at the branches in the table where the desk is
On, together (one count per day for up to 30 branches at a time, `branchId in [...]`; "Not counted" when the desk is
off at all of them), and the holidays this week and in the three weeks after.

One call counts at most 60 branches, six at a time.

## 2a. The Dashboard's cards (D180)

`insights-dashboard` (`orgId`, `branchId` or `null` for every branch the person works at) answers every card at once,
from count() and sum() aggregates and a few bounded documents (the branch list, the module and cash settings, one
cash book and one checklist summary per branch): staff in today (present, late, on leave; `attendance.view` and HR,
where Attendance is On), new enquiries this week against last week (`enquiries.view`), cash in hand with the day to
hand it over by (`cash.view`, the cash book's own document; too long by days, or more than the branch's amount limit,
`heldOf` in `cashbook/held.ts`), active members (`members.view`), days without an incident (`incidents.view`), open and
overdue facility tasks (`upkeep.manage` or `upkeep.work`), a branch's checklist compliance over the last 30 days
(`checklists.manage` or `upkeep.manage`), the week from Monday to Sunday (holidays, birthdays, approved leave,
checklists due at one branch), the month's enquiries by stage against the branch targets, members by plan and, for
finance staff, approvals waiting (`expenses.approve`, `purchasing.approve`: only what the person can decide, so
branch-level ones unless they approve at every branch, and never their own; the line manager's turn, D64, is not
counted apart), bills to pay this week (`expenses.pay`) and TDS (`tds.view`, where TDS is On): the month whose deposit
is due next (the previous month until the 7th, March's until 30 April) with what of it is not yet deposited, and what
earlier months still owe after their due day. TDS is worked out from sum() aggregates of recorded payments, approved
payroll and challan links (`tds/owed.ts`); links made before 2026-12-24 have no month and are counted as paying the
oldest TDS first. A card is null where the person lacks its right at every branch shown, or its module is not On
there; the browser shows it only when its page is in the person's menu. With `branchId: null` the person must have
some branch, and each figure is the sum over the branches they have the right at; someone with every branch, with
every branch shown, none archived and (for head office's records) the module On for the organisation, gets one count
over the organisation, otherwise the branches (and head office) are counted one by one, so the totals are the same.
Someone limited to some branches asking for another is refused in plain words. The action belongs to the core
(`modules.test.ts`), so the cards stay when Reports is switched off.

## 3. Branch targets (Master Control → Branch targets)

What each branch aims for in a month: **new members**, **books issued**, and the **share of ending terms renewed**
(0–100%). Kept in **`orgs/{orgId}/config/targets`** under `branches.{branchId}` (as other branch settings are,
D31); an empty target is no target and removes the field. Set by Owners with every branch (**`targets.manage`**,
organization-wide) with `insights-setTargets`, one branch at a time, audited as **`config.targets`** (entity
`config`/`targets`, the branch, before and after; details for organization-wide auditors). An archived branch has no
targets (`BRANCH_ARCHIVED`). The organization's staff read the document (rules: `orgs/{o}/config/{k}`).

## 4. Overviews

Each is about the branch chosen in the top bar and needs **the permission of the page it sums up** at that branch;
counts only, never a name. Charts go back 12 months, this month so far on the right.

- **Members overview** (`insights-members`, `members.view`): where members' paid terms stand — **Paid up** (the term
  runs past the next 15 days), **Ending soon** (within 15 days; how many this week), **Lapsed**, **No paid term** —
  as one bar and four links that open the member list filtered to each (the list's "Active" includes those ending
  soon); and new members each month.
- **Lending overview** (`insights-lending`, `members.view`): books out now, the reservation queue and the books held
  for collection; issues and returns each month (and exchanges); the branch's **most borrowed titles** (the loans of
  its copies of each title, from the copies' own loan counts, the 60 busiest copies looked at); and the **most
  borrowed across StoryMaze** in the last 30 days (the website's shelf, `public/showcase`). Where the desk is off at the
  branch, books out, the months and the most borrowed titles are not counted (`null`, "Not counted" on the page);
  where reservations are off, the queue and the books held.
- **Catalogue overview** (`insights-catalogue`, `books.view`): titles in the shared catalogue, the copies at the
  branch now by status, and each month the titles added to the catalogue and the copies the branch took into stock.

## 5. The monthly branch report (Analytics → Monthly report)

`insights-report { orgId, branchId, month }` (**`reports.view`** at the branch): one month beside the month before
it, and **Needs attention**. A month from January 2024 to the current one (the current one "so far"). Each part only
with the permission that opens its page, and only where its module is On at the branch:

| Part              | Figures                                                                                                                                  | Needs                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Members           | New members; terms that ended (running or expired since; upgraded and cancelled ones were replaced); renewals started; the share renewed | `members.view`                      |
| Lending           | Books issued, returned; exchanges                                                                                                        | `members.view`, desk On             |
| Payments received | Payments in and their amount (paise; refunds are payments out and not counted; deposits are included)                                    | `payments.view`                     |
| Home deliveries   | Deliveries booked; deliveries completed                                                                                                  | `delivery.manage`, home delivery On |
| Attendance        | Days present, late, on leave, absent (from the finalized summaries, else the days recorded so far)                                       | `attendance.view`, attendance On    |

**Needs attention** lists: members whose term ended in the month and have not renewed; a share renewed below the
target; and, once the month is over, new members or books issued below target, new members, books issued or money
received down by 20% or more from the month before (not for small numbers: under 5 new members or 10 issues the
month before), and attendance not finalized. More late days than in the whole month before (at least 3) is said even
while the month runs. A month still running is not compared with the month before: the Change column appears once
it is over.

**Print or save as PDF**: the page's button prints it; the print stylesheet leaves out the menu, the top bar and the
controls, and the file is named after the report. Nothing is stored.

## 6. The daily summary

**From 10 am India time** every member of staff with the module On at one of their branches (anywhere, for those with
every branch) gets a summary of the day:

- **Waiting for you**, as the menu counts it, each line only with the permission of its page and where its module is
  On: deposit changes to approve, leave requests and attendance corrections to decide, payroll runs to approve, staff
  documents to check (never their own), books held for members to collect, deliveries to send out and bags to
  receive back, members to renew in the next 15 days — at their branches.
- **Yesterday** at their branches: books issued and returned, new members, renewals paid, payments received (count
  and amount), deliveries completed.

The morning job (**`dailySummaries`**, every day at 09:45 India time) writes one per person in
**`orgs/{orgId}/dailySummaries/{day}__{uid}`**; someone it missed gets theirs when they first look after 10 am.
Written once, never over (`create`), so the job running twice, or with the person's first look, leaves the first.
Someone with nothing to show gets an empty one that is never shown (so looking again does not count it all again).
Kept 60 days (Firestore TTL on `expireAt`).

**In the console** (`summary-today`, asked when a page opens, at most every 5 minutes, never over another window):
it opens until the person presses **Got it**; **Remind me in 30 minutes** puts it off, twice a day at most
(`summary-snooze`; a third time is refused, `NO_MORE_SNOOZES`; once read, `ALREADY_READ`); closing the window puts it
off while that is allowed. **Got it** (`summary-read`) records the time once and is audited as **`summary.read`**
(no branch; details with `staff.view`). Today's summary stays on the Dashboard with links to each page. Those who see
their branches' staff (`staff.view`) see **who has read it** there (`summary-reads`): everyone with a summary today
at their branches, the unread first (those with every branch only for those who see every branch).

`summary-today` also says where today's summary stands (`state`): `ready`, `empty` (written with nothing in it),
`later` (not written yet: before 10 am) or `none` (not a member here, or the module is off at their branches). The
Dashboard's card says "Nothing is waiting for you today" for an empty one, "ready at 10 am" only before then, and is
left out when none is coming. A line whose kind the open page does not know (a newer server wrote it) is left out;
the window, which sits outside the page's error boundary, draws nothing rather than fail.

**By email at 11 am:** the job **`summaryEmails`** (every day at 11:00 India time, `EMAIL_HOUR`;
`summaryEmail.ts`) emails each summary still unread, not empty and not emailed yet
(`unreadSummaries(orgId, day)`) to its person, with its lines in the console's words and a button to the Dashboard,
in the organization's branding. Each is claimed with `markSummaryEmailed(orgId, id, queue)`, which sets `emailedAt`
in one transaction with its email queued in the email outbox (`summary_{id}`), so it goes out once whatever runs
again, and the outbox's sender sends it after that commits. It goes only where email is set up and switched on, and
only to someone still on the staff, with their account switched on and the same permissions and branches as when it
was written: each summary keeps its person's `access` (a short hash of their permissions and branches), compared in
the claim's transaction, so a role taken away or a branch less since it was written never sends what they no longer see. The
email is about the first of the person's branches (for someone with every branch, the organization, then each
branch) where the Email and Daily summary modules are On and the **Daily summary** email is chosen under Master
control → Notifications, so a module tried at one branch reaches those with several branches too; where there is
none, nothing is claimed. The details are in docs/EMAIL.md §6. The insights module calls the email channel
(`core/channels.ts`, `messaging/email.ts`); the messaging module never imports insights (docs/MODULES.md).

## 7. Charts

Small SVG drawn by our own code, no chart library (docs/UI.md, "Charts"): columns with one or two series and a legend,
bars with their numbers, target meters, and one bar of parts. Every chart says what it shows in words, has its numbers
in a table ("Show the numbers") or in its text, and names a column's values when pointed at.

## 8. Indexes

`firebase/firestore.indexes.json` has the composite indexes the counts need: loans (`branchId`, `returnedAt`),
members (`homeBranchId`, `createdAt`), subscriptions (`branchId`, `status`, `endAt`; `branchId`, `kind`, `startAt`;
`branchId`, `kind`, `activatedAt`), payments (`branchId`, `direction`, `at` for the count; with `amountMinor` after them
for the total, which a sum reads from the index), deliveries (`branchId`, `requestedAt`;
`branchId`, `status`, `closedAt`), copies (`owningBranchId`, `acquiredAt`; `owningBranchId`, `lifetimeLoans`
descending), and the TTL on `dailySummaries.expireAt`. The Dashboard's cards add incidents (`branchId`, `occurredOn`
descending), enquiry follow-ups (`status`, `dueOn` descending), expenses (`status`, `dueOn`, with `amountMinor` or
`settledMinor` after them, and the same after `branchId`) and bill payments (`tdsFy`, `paidOn`). They go out with the backend (docs/DEPLOYMENT.md).

## 9. Actions

| Action                                         | Kind                                                 | Permission                                                                                 | Input                                                                        |
| ---------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `insights-branches`                            | query                                                | `reports.view` with every branch                                                           | `orgId`                                                                      |
| `insights-dashboard`                           | query                                                | the right of each card, at the branch (`branchId: null`: every branch the person works at) | `orgId, branchId`                                                            |
| `insights-setTargets`                          | command                                              | `targets.manage`                                                                           | `orgId, branchId, newMembers, renewalRate, issues` (whole numbers or `null`) |
| `insights-members` / `-lending` / `-catalogue` | query                                                | `members.view` / `members.view` / `books.view` at the branch                               | `orgId, branchId`                                                            |
| `insights-report`                              | query                                                | `reports.view` at the branch                                                               | `orgId, branchId, month` (`YYYY-MM`)                                         |
| `summary-today`                                | query (writes the caller's own summary when missing) | member of the organization                                                                 | `orgId`                                                                      |
| `summary-read` / `summary-snooze`              | command                                              | the summary's own person                                                                   | `orgId, day` (`YYYY-MM-DD`)                                                  |
| `summary-reads`                                | query                                                | `staff.view`                                                                               | `orgId`                                                                      |
