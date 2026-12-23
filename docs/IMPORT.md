# Importing from an old system

A library moving to StoryMaze brings its members, their current plans, the deposits it holds and the books members
have out, from the files its old system exports. This page says how that works today. The decision is
[DECISIONS.md D70](DECISIONS.md); the code is `functions/src/imports` and the console page
`apps/web/src/admin/organization/Import.tsx` (Analytics → Import from old system).

## 1. Who and when

- **Who:** an owner with every branch, or a Super Admin: the permission `records.import`, organization-wide
  ([RBAC_TABLE.md](RBAC_TABLE.md)). A Branch Owner of some branches only, and every other role, may not.
- **The module:** Import (`imports` in [MODULE_SWITCHES.md](MODULE_SWITCHES.md)), off until a Super Admin switches it
  on. Its job leaves an organization's imports alone while it is off. While it is **Upcoming** (D94) a Super Admin
  may try it: the batch keeps who started its step (`startedBy`), and the job runs a step a Super Admin started; one
  anybody else started waits until it is On.
- **Order:** members first, then plans, then deposits, then books on loan. Each kind finds its members by the old
  member number, so they must have been imported first.

## 2. The four kinds of file

One kind per file, Excel (`.xlsx`) or CSV, at most 20,000 rows. The console reads the file in the browser, matches
its headings to the columns below (the template's headings, the short names, or headings old systems often use, such
as "Member No." or "Mobile") and sends the rows, 200 at a time (`imports-addRows`). Each row keeps its number in the
file (the heading is row 1, and a line with nothing to import leaves a gap), so the report's row numbers are the ones
people see in Excel. `imports-create` is told how many rows will come (`rowCount`, which the check waits for) and the
number of the last (`lastRow`, at most 100,000), and `imports-addRows` refuses a row numbered past it.

| Kind                    | Columns (required in bold)                                                                                                                                  | What it makes                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Members                 | **oldNumber**, **fullName**, **dob**, phone, email, **branch**, guardianOldNumber, relationship, addressLine1, addressLine2, city, state, pinCode, joinedOn | An active member at the branch (code or name), with a member number; a child is linked to their guardian |
| Plans (`SUBSCRIPTIONS`) | **oldNumber**, **plan**, **startDate**, **endDate**, **amountPaid**                                                                                         | An active subscription on the plan of that name, paid in the old system                                  |
| Deposits                | **oldNumber**, **amount**, paidOn                                                                                                                           | The deposit held, as one ledger entry on the member's deposit account                                    |
| Books on loan (`LOANS`) | **oldNumber**, barcode or isbn (+ title), **issuedOn**, dueOn                                                                                               | A loan of the copy to the member, issued then and due then                                               |

Dates are read as `31/12/2026`, `31-12-2026`, `31.12.2026`, `2026-12-31` or an Excel date number (5 digits, at most a
year ahead: a year written alone, such as `2019`, is not a date and is reported as one to fix). Amounts are rupees
as written (`1500`, `1,500.50`, `₹ 1500`, `Rs. 1500`) and are turned into whole paise as text, so nothing is rounded
(D25). The template for each kind is downloaded from the page with an example row or two.

## 3. The check

`imports-check` starts the job's check (§6) once every row has arrived (`IMPORT_ROWS_MISSING` otherwise). The check
**changes nothing** but the import's own rows: it writes each row's state and issues.

Every row is read by `readRow` (`imports/check.ts`) against the rules and the records it names:

- **Required columns** for the kind, and those that depend on the row: a mobile number for a member aged 18 or more,
  a guardian for a member under 18, a barcode or an ISBN for a loan.
- **Formats:** an Indian mobile number (read as members' numbers are everywhere, `normalizePhone`), an email address,
  a date, an amount, a 6-digit PIN code when an address is given.
- **The same thing twice in the file:** an old member number, a mobile number, a copy, or the very same row. The
  first row keeps it; later ones are problems ("This mobile number is also in row 4.").
- **Against StoryMaze:** a branch that isn't open, a plan that isn't active (or has ended), a member number not
  imported yet, a mobile number another member already uses, a copy that isn't on the shelf at the member's home
  branch, a member with no plan for a loan, an ISBN with no copy free.
- **More books than the plan lends:** a loan that would leave the member holding more books than their plan's
  `maxSimultaneousBooks` (the books they have in StoryMaze, and this file's earlier rows for them) is a warning: the
  books are brought in all the same, as the member has them, and the desk lends no more until they are back under it.
  An earlier row already imported (a file checked again after part of it came in) is among the books they have, so
  it counts once, not as an earlier row too.
- **Already imported:** a row whose key (§4) is in the import index is a warning, "Already imported (row N of an
  earlier import), so it is left out", and is left out of the import. Sending a file again never brings anyone in
  twice.

Each issue is a **problem** (the row is left out) or a **warning** (the row is imported; for example an old number
that doesn't fit the branch's numbering when keeping numbers, or a plan whose length matches none of its billing
options). Each carries a plain fix ("Write a 10-digit Indian mobile number, e.g. 98765 43210."). The page
shows the rows to fix and the warnings, and "Download the report" saves every one with its row, column, problem and
fix. A checked import can be checked again (the records it is checked against may have changed), imported, or left
(`imports-cancel`).

## 4. The import

`imports-run` (only with at least one row ready: `IMPORT_NOTHING_TO_DO`) starts the job's import of the rows that
passed. Each row is brought in by `applyRow` (`imports/apply.ts`) **in its own transaction**, which reads the row
again with everything it touches (the check may be old), and writes, together:

- the record(s): the member (and their phone index entry), the subscription (and the member's plan fields, keeping
  what they were for a rollback), the deposit ledger entry, or the loan (and the copy, issued through its state
  machine, and the member's counts);
- the row's key in the **import index**, `orgs/{o}/importKeys/{key}`: for a member the old member number, for the
  others the old number with the plan and dates, the amount and date, or the copy. The index is the guarantee that a
  row is imported once, however often it is sent and by however many imports at once: a second transaction finds
  the key and the row is left out (`SKIPPED`);
- the row's outcome (`DONE` with what it wrote and a fingerprint of it), the batch's progress, and the audit entry
  (`member.import`, `subscription.import`, `deposit.import`, `loan.import`).

Members are imported in the order of the file, adults first, then those under 18, so a guardian later in the file is
in StoryMaze when their child is. A member gets the next number of their branch's series ([NUMBERING.md](NUMBERING.md)) —
or, with "Keep the old member numbers", their old number when it renders under the
branch's member pattern and nobody has it; the series then moves past it. The old number is always kept on the record
(`legacyNumber`, and `imported: { batchId, row, oldNumber, joinedOn }`), and the member's `source` is `IMPORT`.

A plan is brought in as paid in the old system (`paidElsewhereMinor`, nothing due), ending at India midnight after its
end date; a loan is issued at noon on its issue date and keeps its old due date (`imported.dueOn`). A row that fails
(its member was deleted meanwhile, say) is `FAILED` with the reason; importing the file again tries it again. A row
whose transaction throws something other than a refusal in plain words (a write Firestore refuses, contention that
outlasts the transaction's retries) is tried again on the job's next pass, up to 3 times (`tries` on the row), and then
is `FAILED` too, so one row never holds up the rest of the file. A family moves together: a member under 18 whose
guardian's row (earlier in the file) is still to be tried again waits for it, rather than failing for want of a
guardian the next pass brings in.

Imported members are not new members in Insights ([INSIGHTS.md](INSIGHTS.md)): the "joined" figures (the dashboard, the
overview, the monthly report, branch targets, the daily summary) leave out members whose `source` is `IMPORT`, who
joined before StoryMaze (their date is `imported.joinedOn`).

## 5. Rolling back

`imports-rollback` (with a reason) removes what an import brought in, **only while nothing has happened to it since**.
The job first checks every imported row (`rowBlocker`, `imports/rollback.ts`): each record must read as the import
wrote it (its fingerprint) and nothing may hang off it — a member with a plan, loan, payment, deposit, notes, or a
child of their own from another import; a plan with a loan or a payment; a deposit account with any other entry; a
loan returned or a copy moved. If any row is held, **nothing is removed**: the import stays imported and the page
lists the rows and why ("Notes were written on member CEN-M000123 since the import."). Otherwise every row is undone,
last row first (children before their guardians), each in its own transaction that checks it again; a row changed in
between is kept (`KEPT`) and listed, and so is a guardian with any child still there (one kept that way): a guardian
is never removed from under a member who stays. A row that can't be undone after 3 tries is kept as well; while a
child's row is still to be tried again, their guardian waits for it (rather than being kept for a child the next pass
removes). Undoing deletes the records (or puts the member's plan fields back, the copy back
on the shelf), the index key and the counts, with audit entries `member.importUndone`, `subscription.importUndone`,
`deposit.importUndone` and `loan.importUndone`. Roll back loans before plans, and plans before members.

## 6. The job

Checking, importing and rolling back run on the server a slice at a time (`imports/job.ts`), so a file of 20,000 rows
never meets a time limit and the page can be closed:

- Starting a step writes the batch's status and phase, a working entry (`importsWorking/{orgId}_{batchId}`) and a task
  document (`orgs/{o}/importTasks/{id}`), whose creation runs a slice (`imports.work` in `functions/src/index.ts`).
- A slice takes the batch's lease (one worker at a time; another may take it over after 2 minutes), works for up to 40
  seconds through the phases — `KEYS` (who has which number in the file), `ROWS` (the check), `APPLY`, `VERIFY`,
  `UNDO` — writing a cursor on the batch, and queues the next task while work is left.
- Every step can run twice: a row's outcome is written with its records, and the counts are counted from the rows
  (count queries), never added up.
- A slice that stops half way (a crash, a deploy) leaves its heartbeat behind; the maintenance job queues the batch
  again after 5 minutes (`resumeStalledImports`).
- The page asks how it is getting on (`imports-get`) every few seconds and shows `progress.done` of `progress.total`.
- Each row is written or undone only while its batch is importing or rolling back (the row's transaction reads the
  batch), and a slice stops at its next page once its lease is gone. Each start of a step is a new `run` on the batch:
  a row is undone only for the rollback run that read it, and a page's cursor or a phase's end is written only while
  the batch keeps the status and lease the slice found, so a slice of a stopped rollback still running when the
  rollback is started again touches nothing of the new one.

**Stopping (D86).** A failure outside any row (loading what the rows are checked against, finishing a phase) leaves
a batch importing or rolling back, and the maintenance job queues it again every few minutes for ever. A **Super
Admin** stops it (`imports-stop`, with a reason; the page's **Stop** button, shown to them while it works): the batch
becomes **Stopped** (`STOPPED`), its rows are counted as they stand, its lease and working entry go, and the job never
takes it up again (a slice still running writes no more rows). The rows imported (or rolled back) so far stay as they
are; the others are left. A stopped batch can be **rolled back** like an imported one (`imports-rollback`), as far as
nothing has happened to what it brought in; a rollback that is refused leaves it stopped, with the report. Only rows
still to be undone can hold the rollback back: a row an earlier, stopped rollback kept stays kept, with its reason, and
the rest are undone. The page counts the rows the stop left (**Not imported (left)**). To bring them in, import the
file again: rows already imported are left out. Two Super Admins stopping it at once: one
stops it, the other is told it is stopped already.

## 7. Records, limits and audit

| Path                                  | What                                                                                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `orgs/{o}/imports/{batchId}`          | One import: kind, file name, row count and last row number, option, status ([STATE_MACHINES.md](STATE_MACHINES.md) `importBatch`), phase, counts by row state, progress, refused rollback report, who stopped it and why |
| `orgs/{o}/imports/{b}/importRows/{n}` | One row: its cells, state, issues, outcome                                                                                                                                                                               |
| `orgs/{o}/imports/{b}/seen/{key}`     | Which row of the file has each number first (the check's duplicates), and each member's rows (with their keys in the import index) in a file of books on loan                                                            |
| `orgs/{o}/importKeys/{key}`           | The import index: a row brought in, by whom and from where                                                                                                                                                               |
| `orgs/{o}/importTasks/{id}`           | A slice of work for the job                                                                                                                                                                                              |
| `importsWorking/{orgId}_{batchId}`    | A batch the job is working on, for the maintenance job                                                                                                                                                                   |

None is read by the apps directly: the page reads through `imports-list`, `imports-get` and `imports-rows`. Hourly
limits per person: `imports-create` 30, `imports-addRows` 1,000, `imports-check` 60, `imports-run` 60,
`imports-rollback` 30, `imports-cancel` 60, `imports-stop` 30 ([API.md](API.md)). Each import's steps are audited
(`import.create`, `import.check`, `import.run`, `import.rollback`, `import.cancel`, `import.stop`), with each record's own entry as in §4 and §5; their
details are read with `records.import` (D22). Deleting a member added by mistake also removes their entry in the
import index, so their row can be imported again.
