# Branch upkeep — upkeep tasks, branch checklists, policy circulars and the asset register

Looking after a branch, beside its library work: problems reported and fixed (§1), the checklists filled in on duty
(§2), the policies staff must read and acknowledge (§3) and the branch's equipment (§4). Each is a module of its own
(`upkeep`, `checklists`, `circulars`, `assets`; docs/MODULE_SWITCHES.md), **Off on the live project** until a Super
Admin switches it on under Master Control → Modules (docs/DECISIONS.md D67). Server: `functions/src/upkeep`,
`functions/src/checklists`, `functions/src/circulars`, `functions/src/assets`; screens: `apps/web/src/admin/upkeep`,
`admin/checklists`, `admin/circulars`, `admin/assets`; Help: the guides `upkeep`, `branch-checklists`, `circulars`
and `assets`.

Every change is a command on the server, audited in the same transaction (audit details read with `upkeep.manage`,
`checklists.manage`, `circulars.publish` or `assets.view`, `core/audit.ts`); the clients read none of these
collections directly (the rules deny them, `firebase/rules-tests`). Photos, PDFs and documents are private files in
Storage, saved before the transaction (`prepare`) and read only through the server (`core/files.ts`). Notices go after
the commit, keyed by the request (D24). One morning job, `branchMorning` (08:40 India time), runs the four reminders
below, each only where its module is On at the branch; circulars, which have one switch for the whole organization
(docs/MODULE_SWITCHES.md, `orgWide`), where they are On for the organization. The same job also reminds branches
holding cash too long or too much (docs/CASHBOOK.md §5), where Cash at branch is On.

## Permissions

| Permission          | Who has it                                                          | What it allows                                                                                                          |
| ------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `upkeep.report`     | Owner, Senior Librarian, Librarian, Delivery, HR, Finance, Employee | report a problem at the branch; see the tasks one reported or was given; mark one's own done; sign off one's own report |
| `upkeep.manage`     | Owner, Senior Librarian                                             | see every task at the branch, give them to someone, mark a handyman's done, sign off, reopen, cancel, record the cost   |
| `checklists.fill`   | Owner, Senior Librarian, Librarian, Employee                        | fill in the branch's checklists due today                                                                               |
| `checklists.manage` | Owner, Senior Librarian                                             | make checklists and the branch's schedules, see the history and the late and missed ones                                |
| `circulars.publish` | Owner, HR (organization-wide)                                       | write, publish, replace, withdraw circulars, remind, see the report                                                     |
| `assets.view`       | Owner, Senior Librarian, Librarian, HR, Finance                     | see the branch's assets, their history and documents, the report                                                        |
| `assets.manage`     | Owner, Senior Librarian, Finance                                    | add and change assets, hand out, take back, move, repair, dispose of them, their documents                              |

Each is checked at the record's own branch. Employee holds `upkeep.report` and `checklists.fill` and still starts on
My profile (`apps/web/src/auth/claims.ts` SELF_SERVICE). Everyone on staff reads the circulars addressed to them and
sees the assets they hold, whatever their permissions.

## 1. Upkeep tasks

A task (`orgs/{orgId}/upkeepTasks/{taskId}`) is numbered per branch, `UP-{branch code}-00001` (`core/counters.ts`),
and holds what is wrong, where, more about it, how urgent (LOW, NORMAL, HIGH, URGENT), who reported it, who it was
given to (a member of staff at the branch, or an outside handyman with a name and phone), the due date, what was done
and by whom, the cost (whole paise, recorded by a manager), the sign-off, a cancellation reason and how many times it
was reopened. Up to 12 photos (`photos/{photoId}`, stage REPORTED or DONE); the photo of the work done is taken even
when the task already has 12, so a task is never stuck for want of room.

The states ([moves](STATE_MACHINES.md)):

- **REPORTED** — anyone with `upkeep.report` at the branch; the branch's managers are told (`upkeep_reported`).
- **ASSIGNED** — a manager gives it to someone with a due date (today or later), and may give it to someone else while
  it is not done; a member of staff is told (`upkeep_assigned`). Only staff at the branch who can act on it (with
  `upkeep.report` or `upkeep.manage`) are offered and accepted. It is **overdue** once past its due date.
- **DONE** — marked by the person it was given to, or by a manager (for a handyman, or for anyone): what was done and a
  photo of the work, which is needed (`PHOTO_NEEDED`). Anyone else is refused (`NOT_ASSIGNEE`). The person who
  reported it and the managers are told (`upkeep_done`), never the person who marked it.
- **CLOSED** — signed off by the person who reported it or a manager; whoever marked a task of staff done (the person
  given it, or a manager who marked it for them) never signs it off (`OWN_WORK`), while a manager who marked a
  handyman's work done may. Or
  **reopened** with what is still wrong (back to ASSIGNED, a new due date if given; they are told).
- **CANCELLED** — by a manager, with the reason, while it is open.

The cost is recorded by a manager when marking it done, or later once it is done or closed. Where **Bills and expenses** is On at the branch and the
person may raise expenses there, a done or closed task offers _Raise the bill as an expense_: it opens Expenses with
the task's number, title and place as the description, the handyman as the vendor and the cost filled in; the expense
is then raised, approved and paid as any other (docs/EXPENSES.md). Nothing is copied back to the task.

Each morning everyone hears of their own overdue tasks, and the branch's managers of all of them (`upkeep_overdue`,
once a day per person and branch). The Dashboard counts the tasks to give to someone, overdue and to sign off
(managers) or given to the person (others), `upkeep-counts`.

## 2. Branch checklists

A **checklist** (`checklistTemplates/{id}`) has a name, a kind (OPENING, CLOSING, MONTHLY_SAFETY, CUSTOM) and up to 60
items, each with a label and whether it needs a photo; an opening, closing or monthly safety checklist starts from
ready-made items. It is the organization's (for every branch, made by someone with `checklists.manage` at all
branches) or one branch's own. Archiving one stops it being offered; a checklist is never deleted.

A **schedule** (`checklistSchedules/{id}`) says when a branch fills one in: every day, on chosen days of the week, or on
a date from 1 to 28 each month, and the time (India) it should be in by. It can be paused.

A **run** (`checklistRuns/{scheduleId}__{day}`) is a schedule's checklist for one day. Starting it copies the items, so
a later change to the checklist leaves it alone; a second start the same day opens the same run (the id). Only a run
due today can be filled in (`CHECKLIST_NOT_TODAY`). Each item is answered Done, or Not done with the reason; an item
that needs a photo needs it (`checklistRuns/{runId}/photos`, taken with the phone's camera). Submitting needs every item
answered (`CHECKLIST_INCOMPLETE`) and records who and when, and whether it was **late** (after its time). Nothing
changes after (`CHECKLIST_SUBMITTED`).

Each morning, a day (up to 7 days back) that ended with a schedule's run not submitted is recorded as **MISSED**, and
those who set the branch's checklists are told (`checklist_missed`, once per branch and day). Past days are judged by
the schedule as it is now, so changing which checklist is due or on which days starts it afresh from the day of the
change (as switching it on again does); only its time leaves that alone. A run started on a day that has passed and
never submitted is missed whatever the schedule says now. _Late and missed_ lists
the last 30 days; _History_ a month; the Dashboard counts today's checklists still to fill in, the late ones and (for
managers) those late or missed in 30 days.

## 3. Policy circulars

A circular (`circulars/{circularId}`) has a title, its text, an optional PDF, who it is for (branches, roles and
departments; each empty for all of them, all three empty for everyone on staff), an optional acknowledge-by date and
a **version**. Those with `circulars.publish` (organization-wide) save it as a draft or publish it; everyone it is for
is told (`circular_published`). Changing a published one publishes it again as the next version; the earlier ones are
kept (`versions/{n}`), and everyone acknowledges the new one again. _Withdraw_ (with the reason) takes it down; it stays
listed.

Staff see their circulars after signing in (a window, once a session, when any wait) and under My employment → My
circulars (`circulars-mine`, `circulars-read`). Acknowledging records who, when and the version read
(`circularAcks/{circularId}_{uid}`); acknowledging an old version is refused (`CIRCULAR_REPLACED`), and so is someone
the circular is not for (`NOT_IN_AUDIENCE`). Who is addressed is worked out from the organization's active staff now,
so someone joining later is counted from then.

The **report** (`circulars-report`, exportable) lists everyone it is for and when they acknowledged the version in
force. _Remind those who haven't_ tells them at once; each morning from two days before the acknowledge-by date until
a week after it, those who haven't are reminded (`circular_reminder`, once a day).

## 4. The asset register

An asset (`assets/{assetId}`) has its **tag** (`AST-{SEQ:5}`, one series for the organization, `core/numbering.ts`,
never reused), what it is, its kind (SCANNER, PC, PRINTER, BIKE, OTHER), make, model and serial number, its branch,
the purchase (date, price in whole paise, one of the organization's vendors from Purchasing or a shop's name, the
invoice number), the warranty and AMC end dates, its condition (GOOD, FAIR, POOR), notes, who holds it and since when,
and its status:

- **IN_STORE** — at the branch. _Hand out_ to an employee working at the branch (or of no branch) with its condition;
  they are told (`asset_handed`) and see it under My assets.
- **ASSIGNED** — with someone. _Take back_ with its condition.
- **IN_REPAIR** — _Send for repair_ (where and what is wrong) from the store; _Back from repair_ with what it cost and
  its condition. A repair done where it stands is logged without a state change.
- **DISPOSED** — _Dispose of_ with the day, the reason (needed) and what it fetched. Final: nothing more is done with it,
  and its record stays. Also from ASSIGNED, for an asset still with someone who has left when their exit checklist
  wrote it off (`WRITE_OFF`; see _Leaving_ below): nobody holds it after.

_Move to another branch_ needs `assets.manage` at both branches and the asset in store. Something it can't do in its
state is refused (`ASSET_BUSY`). Every step is an event in its history (`assetEvents/{eventId}`, naming the employee
where there is one). Up to 20 documents (invoice, warranty card, AMC contract, other; PDF or photo) are kept with it
(`assets/{assetId}/attachments/{id}`; not `documents`, a name the rules open to HR everywhere for employees' documents).

Each morning, 30 days and again 7 days before a warranty or AMC ends, those who manage the branch's assets are told
(`asset_expiring`). The **report** (`assets-report`; one branch or all the person sees assets at, disposed of ones if
asked) gives the totals, what they cost, the warranties and AMCs ending within 30 days, and exports the register
(Excel or CSV) with the vendor.

**Leaving.** While someone serves notice or is leaving, their Lifecycle tab lists the assets they hold
(`assets-held`, for those who see the branch's assets or run its exits), and completing the exit is refused while
they hold any (`ASSETS_HELD`, `hr/employees.ts`) unless their resignation's exit checklist records why they stay
with them. Handing out and taking back an asset keeps that checklist's _Assets returned_ item in step in the same
transaction (ticked once nothing is held, opened again when something new is handed out; docs/HRMS.md §16, D85).
What someone holds is worked out in one place, `core/assetHolders.ts`, which `assets-held`, the exit checklist and the
exit's check all use (HR never imports this module, D27). An asset the exit checklist _wrote off_ stays with the person
who left until it is disposed of: its page says so, and _Dispose of_ works without taking it back (review 2026-12-20).
One _to be recovered later_ is taken back as usual when it comes back.
An asset counts by its own branch, not the employee's: both look
wherever the module is On, so someone of head office, or of a branch without the register, who holds an asset of a
branch trying it out is still asked to hand it back. Deleting a mistaken employee record is
refused while they hold assets, and their acknowledgements and asset history are removed or unlinked with it
(`hr/delete.ts`, docs/HRMS.md).

## Collections and indexes

Collections are listed in docs/DATABASE.md; the composite indexes the lists use are in
`firebase/firestore.indexes.json` (checked by the emulator tests' index audit).
