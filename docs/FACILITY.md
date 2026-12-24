# Facility — reported problems, the task board, attestation, checklists, compliance and the handymen list

Everything about keeping a branch in working order, in one menu entry, **Operations → Facility**, with the tabs
**Tasks**, **Reported problems**, **Checklists**, **Compliance**, **Checklist setup** and **Handymen**, and **Operations →
Report a problem** as a menu entry of its own for everyone on staff (D162). It is built on the upkeep tasks and branch
checklists of docs/BRANCH_OPS.md §1–2 (the same collections, numbers, photos and audit trail: nothing was copied or
duplicated), and follows LITMUS's facility screens with StoryMaze's own words and accessibility (real pages with
links, one `<h1>`, keyboard tabs).

Modules: `upkeep` (Facility tasks: tasks, reports, handymen, Report a problem) and `checklists` (Checklists and
Checklist setup), each switched on per branch in Master Control → Modules (docs/MODULE_SWITCHES.md). The Compliance
tab shows what each module that is on gives. Server: `functions/src/upkeep` (`tasks.ts`, `reads.ts`, `handymen.ts`,
`reminders.ts`, `model.ts`, `fromChecklist.ts`) and `functions/src/checklists` (§8–9); screens:
`apps/web/src/admin/upkeep` and `apps/web/src/admin/checklists`; Help: the guides `upkeep` (Facility) and
`branch-checklists`.

## Who does what

| Permission        | Who has it (ready-made roles)                                                     | What it allows at a branch                                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `upkeep.report`   | every ready-made role (Owner to Employee, Website Editor and Accountant included) | report a problem; see what one reported and was given; work on a task given to one; attest or send back a task one raised                     |
| `upkeep.work`     | Owner, Senior Librarian, Facility Manager                                         | see every task and the board's tiles; start, hold, tick, comment on and mark done any task not given to another member of staff (and take it) |
| `upkeep.manage`   | Owner, Senior Librarian, Facility Manager                                         | triage reports; raise, give out, change and cancel tasks; attest any; record the cost; Compliance                                             |
| `upkeep.handymen` | Owner, Senior Librarian, Facility Manager                                         | keep the handymen list for the branch (`*`, every branch, needs it at all of them)                                                            |
| `upkeep.rates`    | Owner, Facility Manager                                                           | see and set a handyman's usual rate (the list hides it from everyone else, and its audit details need it too)                                 |

Checklists have `checklists.fill` (fill them in: Owner, Senior Librarian, Librarian, Facility Manager, Employee), `checklists.manage` (set them, see the
history and Compliance) and `checklists.review` (accept or send back a sent checklist that asks for a review: Owner,
Senior Librarian, Facility Manager). The **Facility Manager** role (`FACILITY_MANAGER`, branch scope, given by an Owner)
holds these at the branches it is given, with `assets.view`. Permissions live in
`firebase/rules-src/permissions.json` (docs/RBAC.md); every check is at the task's own branch.

## 1. Report a problem

Anyone with `upkeep.report` opens **Report a problem** (`/ops/report-problem`): what is wrong, where, more about it, how
urgent (LOW, NORMAL, HIGH, URGENT) and a photo (`upkeep-report`). It is kept as a task in status **REPORTED** with its
number (`UP-{branch code}-00001`, `core/counters.ts`) and the branch's managers are told (`upkeep_reported`). The same
page lists "What you reported" (`upkeep-reports`, view `MINE`) with what became of each, and the reason when a manager
set it aside; a task a manager raised straight away (`fromReport: false`) is not among them.

Managers see the reports on **Reported problems** (`upkeep-reports`, `WAITING` and `SET_ASIDE`), and either:

- **make it a task** (`upkeep-makeTask`): category, priority, due date (empty: the default below), an asset, steps and
  who does it; the task becomes **OPEN** and the reporter is told (`upkeep_report_answered`); or
- **set it aside** (`upkeep-setAside`) with a reason the reporter sees: **SET_ASIDE**, final.

The reporter may withdraw a report while it waits (CANCELLED, with a reason).

## 2. The task board

**Tasks** (`/ops/facility`, `upkeep-list` view `OPEN`; with "All branches" picked, D181, every branch's tasks for someone who works on them at every branch, each card naming its branch, and New task greyed out until a branch is chosen) shows the branch's tasks in five columns: **Open**, **In
progress**, **On hold**, **Done (to attest)** and **Closed** (closed or not attested in the last 7 days); older closed
and cancelled tasks are a page at a time under "Older closed tasks" (`view: CLOSED`). Those with `upkeep.work` or
`upkeep.manage` see every task; anyone else the tasks they raised or were given.

The tiles (`upkeep-summary`, for those who work on the tasks): **Open**, **Overdue**, **Urgent** (count aggregates of
the tasks being worked on) and **Average days to close** over the last three months. The average is read from the
branch's summary document `orgs/{orgId}/upkeepSummary/{branchId}` (`months.{YYYY-MM}.closed`, `.days`,
`.unattested`), which the actions that close a task increment in their own transaction (`countClosing`), never from a
scan of the tasks. Days to close count from the day it became a task (`openedAt`; reported before 2026-12-24: when it was
reported).

Filters, kept in the address so a link opens the same view: whose (`who=all`, `mineUnassigned` — "Mine &
unassigned", `mine`), priority, category, only overdue (`overdue=1`) and words in the number, title or place.

## 3. A task

`orgs/{orgId}/upkeepTasks/{taskId}` adds to the fields of docs/BRANCH_OPS.md §1: `category` (Master Control's list),
`assetId` and its tag and name (an asset of the branch, not disposed of; the asset's page lists its tasks,
`upkeep-assetTasks`, only the tasks of the branch the asset is at now: a moved asset's earlier tasks stay with their
branch), `subtasks` (up to 30 steps, each ticked by whoever works on it, `upkeep-subtasks`, `upkeep-tick`),
`hold` (reason, by, when), `openedAt`, `doneOn`, `attestBy`, `ownWorkUids`, `closedOn`, `unattested` and `setAside`. Comments and every
step are in `upkeepTasks/{taskId}/activity` (`upkeep-comment`; the person doing it is told, `upkeep_comment`).

**Raised straight away** by a manager (`upkeep-create`): OPEN, without passing through the reports.

**Due date.** Left empty, it is the default for its priority: Master Control → Facility's due days for Urgent (1), High
(2), Normal (4) or Low (7), counted in the branch's open days (Monday to Saturday unless set), from the day after
(`defaultDue`, `addOpenDays`).

**Who does it** (`upkeep-assign`): a member of staff at the branch who can act on tasks, a handyman from the list
(`LISTED`: their name and number are copied onto the task), someone else called once (a name and phone), or nobody: the
first with `upkeep.work` to start it takes it. A member of staff is told (`upkeep_assigned`). A stopped handyman, or one
not called to the branch, is refused in plain words (`HANDYMAN_STOPPED`, `INVALID_INPUT`).

The states ([moves](STATE_MACHINES.md), machine `upkeepTask`):

- **OPEN** → **IN_PROGRESS** (`upkeep-start`), **ON_HOLD** with a reason (`upkeep-hold`; resumed with `upkeep-start`),
  **DONE**, or **CANCELLED** by a manager with a reason.
- **DONE** (`upkeep-markDone`): what was done and a photo of the work, which is needed (`PHOTO_NEEDED`); a manager may
  record the cost. Only the person who has it, a worker on a task no member of staff has, or a manager
  (`NOT_ASSIGNEE`). The reporter and the managers are told, with the last day to attest (`attestBy` = the day marked
  done + Master Control's attest days, fixed then; null when the attest days were 0: never closed for it). The task
  also keeps whose own work it is (`ownWorkUids`: the member of staff who has it and whoever marked it done, not a
  manager passing on a handyman's work), for the counts of §7.
- **CLOSED** (`upkeep-signOff`, "Attest"): by the person who raised it or a manager; nobody attests their own work
  (`OWN_WORK`), though a manager who marked a handyman's work done may. Or **sent back** (`upkeep-reopen`) with what is
  still wrong: back to IN_PROGRESS with whoever has it.
- **CLOSED_UNATTESTED**: see §4.

The required photo of the finished work, the cost and _Raise the bill as an expense_ (docs/BRANCH_OPS.md §1,
docs/EXPENSES.md) are unchanged.

## 4. Attestation and Compliance

A task done waits for the person who raised it, or a manager, to attest it within the **attest days** (Master Control →
Facility, 15 by default; 0: never closed for it). The last day is fixed when the task is marked done, so a change
counts for tasks marked done after it. Each morning `branchMorning` (08:40 India time) runs the facility job
where Facility tasks are on at the branch (`jobGate('upkeep')`, `upkeep/reminders.ts`):

1. tasks given out before 2026-12-24 (status ASSIGNED) move to OPEN, and tasks done before then get their day done,
   whose own work they are and a last day to attest counted from that morning (`migrateDone`; both `upkeep.migrate`);
2. tasks done whose last day to attest has passed are closed as **not attested** (`CLOSED_UNATTESTED`,
   `upkeep.unattested`), counted in the branch's summary as `unattested`, the managers recorded on the task as those
   it counts against (`unattested.countedAgainst`) and told (`upkeep_unattested`);
3. everyone hears of their own overdue tasks and the branch's managers of all of them (`upkeep_overdue`), once a day;
4. a task overdue by more than the **escalation days** (2 by default; 0: never) is told once to those with
   `upkeep.manage` at every branch (`upkeep_escalated`), not to the branch's own managers again.

**Compliance** (`/ops/facility/compliance`, managers of tasks or of checklists): first every branch's checklist score
over 30, 60 or 90 days with a drill-down by checklist (§9); then, for the chosen branch, the last six months' tasks
closed, their average days to close and those not attested (`upkeep-compliance`, from the summary document), the tasks
closed without attestation a page at a time, and the late and missed checklists of the last 30 days
(docs/BRANCH_OPS.md §2).

## 5. Handymen

`orgs/{orgId}/handymen/{handymanId}`: name, mobile (unique in the organisation through
`handymanMobiles/{+91…}`, made in the same transaction; `HANDYMAN_MOBILE_TAKEN`), another phone, work tags (a fixed
list and the organisation's own words), the branches that call them (or `*`, all), the usual rate as text, notes and
status ACTIVE or STOPPED (machine `handyman`; stopped and called again with a reason). `upkeep-handymanSave`,
`upkeep-handymanStatus`, `upkeep-handymen`. The rate is returned only to those with `upkeep.rates` at the branch
(`rate: null` otherwise) and set only by them; an edit by anyone else keeps it. Phone numbers show as `PhoneLink`
(call, and WhatsApp for a mobile). Audit details of `handyman.*` need `upkeep.rates` (`core/audit.ts`).

## 6. Settings (Master Control → Facility)

| Setting                             | Standard                                                      | Level                  |
| ----------------------------------- | ------------------------------------------------------------- | ---------------------- |
| Categories                          | Electrical, Plumbing, Carpentry, … Delivery bikes, Other (13) | organisation           |
| Due days for Urgent/High/Normal/Low | 1, 2, 4, 7                                                    | organisation or branch |
| Open days                           | Monday to Saturday                                            | organisation or branch |
| Escalation days                     | 2                                                             | organisation or branch |
| Attest days                         | 15                                                            | organisation           |

Saved with `config-setControl` (`config.manage`, docs/CONFIGURATION.md); a standard category can be switched off but
not removed (D95).

## 7. Waiting for you and the Dashboard

`upkeep-counts` gives the menu's "Waiting for you" counts (`apps/web/src/admin/attention.ts`): reports waiting for a
manager on **Reported problems**, and tasks done waiting for the person's attestation on **Tasks**, each coloured by
the oldest. Tasks to attest leave out the person's own work, which they may not attest (a count of the tasks done
less those whose `ownWorkUids` holds them); and the Dashboard's list (overdue, given to the person). Its field names `toAssign` and `toSignOff` are kept
from before.

`checklists-counts` gives the count on **Checklists**: the checklists due now that the person fills in and has not
sent, those sent back to them, and those waiting for their review (not their own; only those whose review roles they
hold), coloured by the oldest late one or the oldest waiting review. The Dashboard lists the same.

## 8. Checklists (Facility → Checklists, Checklist setup)

As LITMUS's (D163), on top of the opening and closing checklists of docs/BRANCH_OPS.md §2, which stay as they were.

**Answers.** Each item is answered **OK**, **Not OK** or **N/A**, with a note (needed for Not OK and N/A) and the photo
asked for (not for N/A); items show under their headings. Other observations can be added to the whole checklist.
The answers can be saved for later (`checklists-save`) and are sent with `checklists-submit`.

**One task for the Not OK items.** All the Not OK items of one sending raise **one** facility task (`upkeep/fromChecklist.ts`,
called inside the sending's transaction, so the run and the task are written together): id `ck-{runId}` (so a replay, a
second sending or two people at once never make a second one), number `UP-{code}-…`, priority High, a step per item
(with its note), the observations in the details, the checklist's facility category, and given to the person who sent
it when they may work on tasks (otherwise nobody yet, for a manager to give out). A correction after a send-back adds
its new Not OK items to the same task while it is still being worked. With Facility tasks off at the branch, the Not OK
answers stay on the checklist alone. Audited `upkeep.fromChecklist`.

**How often.** A checklist is on a branch's schedule at a time of day, or comes due by itself **every day, week,
month, quarter, half-year or year** (`checklists/periods.ts`). Its period and due day:

| How often   | Period                              | Due on                   | Standard grace days |
| ----------- | ----------------------------------- | ------------------------ | ------------------- |
| Daily       | the day (open days only)            | that day                 | 1                   |
| Weekly      | Monday to Sunday                    | the week's last open day | 2                   |
| Monthly     | the calendar month                  | its last day             | 5                   |
| Quarterly   | April–June, July–September, …       | the quarter's last day   | 10                  |
| Half-yearly | April–September, October–March      | the half's last day      | 15                  |
| Yearly      | April to March (the financial year) | 31 March                 | 30                  |

It can be filled in any time in its period and, after the due day, for its **grace days** (0–60, set on the checklist):
then it is **late**. When those pass without it being sent, the morning job records it **MISSED**. Open days are Master
Control → Facility's. How often can't change while a schedule uses the checklist (`RECORD_IN_USE`).

**Since when it counts at a branch.** Nothing due before a checklist started counting at a branch is asked for there or
missed. That day is the latest of: the day the checklist started (made, or how often changed: `activeFrom`, everywhere),
the day the branch was added to it (`branchFrom.{branchId}`; the branches it already ran at keep their day, so their
periods still due or in grace days stay asked for; chosen as "every branch", `branchFrom.*` for those not named before),
the day the branch opened or was last brought back (`createdAt`, `restoredAt`), and the last day the morning job found
Branch checklists switched off there (`checklistSummary.lastOffDay`). The same day bounds the days of a branch's
schedules (a run already started is still settled). A change of the grace days moves the last day of every run started
and not sent yet (`lastDay`); the list and the server go by the run's own last day, and the job never records a run
missed before it.

**Review.** A checklist may ask for a second person to review it, and name the roles that do. Once sent it waits
(SUBMITTED, `review: true`) for someone with `checklists.review` at the branch (and one of those roles) who did not send
it (`OWN_WORK`): **Accept** (ACCEPTED) or **Send back** with a note (RETURNED; the sender is told, `checklist_sent_back`).
A checklist sent back is corrected and sent again; the first sending's timing and count stand. The reviewers are told
when one is sent (`checklist_to_review`). Two reviewers at once: one decision counts (`NOT_OPEN`).

**Setup** (Checklist setup → Checklists, `checklists.manage`): name, what it is for, how often and the grace days,
the items with their headings and photos, who fills it in and who reviews it (roles; none: everyone with the right),
for an organisation's checklist the branches it runs at (all, or chosen), and the facility category of its task. "Start
from" offers the **standard library** (`checklists/library.ts`): pest control and silverfish, damp and leaks, book drop,
scanners and kiosks, children's corner safety, delivery bikes, fire safety, CCTV, washrooms, first-aid box, a
half-yearly service and the yearly renewals; each fills in the items, headings, how often, the review and the category,
and anything can be changed before saving.

**The morning job** (`branchMorning`, `jobGate('checklists')`, `checklists/reminders.ts`): first it notes the branches
where Branch checklists are off (`lastOffDay`); days of schedules that ended
without their checklist are missed (as before); then, for a checklist that comes due by itself, every period whose
grace days ended in the last 7 days without it, and every run started and never sent past its last day, is missed and
counted (those who set the branch's checklists hear once a day, `checklist_missed`); those who fill one in hear on the
morning a weekly or longer one falls due, once (`checklist_due`); and summary days older than 120 are dropped.

## 9. Compliance score

`orgs/{orgId}/checklistSummary/{branchId}` holds, for each due day, the checklists sent on time, late and missed (in
all and per checklist). A run is counted once: when it is first sent (late or not) or when it is missed, under its due
day (one sent before its due day, under the day it was sent). It is written with increments in the same transaction,
never read first.

`checklists-compliance` (30, 60 or 90 days) gives every branch the caller sees (`checklists.manage` or `upkeep.manage`
there): the checklists sent on time, late and missed, the **score** (on time ÷ all due, in whole percent; none when
nothing was due) and the facility tasks closed without attestation in the window (`upkeepSummary.unattestedDays`),
the worst score first. `checklists-complianceBranch` gives one branch by checklist. Both read only the summary
documents (two per branch), not the runs.

## 10. What changed for records from before 2026-12-24 (no history lost)

- The same collection, numbers, photos and audit entries; nothing is copied.
- A task in status ASSIGNED reads as OPEN everywhere (`statusOf`), may be worked on as one (the machine keeps its moves
  out; ASSIGNED is retired: nothing moves a task into it), and the morning job moves it to OPEN with an audit entry.
- A task DONE before then (it has no `ownWorkUids`) is given, on the first morning the job runs at its branch, the
  day it was marked done, whose own work it is and a last day to attest of that morning + the attest days, with an
  `upkeep.migrate` audit entry: nobody had to attest then, so none is closed as not attested for the time before.
  Until that morning it counts as waiting for everyone who could attest it.
- A task closed before then has no `closedOn`, so it is not in the summary document's months (the average starts from
  the tasks closed from 2026-12-24).
- The old addresses `/ops/upkeep`, `/ops/upkeep/{taskId}` and `/ops/checklists?tab=…` open the new tabs (`moved.tsx`).
- Checklists answered before then keep `{done, note}`, read as OK (done) or Not OK (not done); their runs are counted
  in the compliance summary only from 2026-12-24 on (the summary starts then).
