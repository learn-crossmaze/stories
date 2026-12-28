# StoryMaze — Staff HRMS

The staff HRMS is part of the existing StoryMaze app. It uses the same React staff console, Cloud Functions, Firestore
and Storage. There is no second app and no second database. It is built in six phases. Each phase ships only when
it is tested and documented.

| Phase                        | Scope                                                                                                                                                                                                                                   | Status   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1. Foundation                | Employee records, private and bank details, designations, directory, profile tabs, effective-dated history, lifecycle, account linking, backfill of existing staff, onboarding and offboarding checklists, new permissions, `hr` router | **Done** |
| 2. Documents                 | Document types, private uploads, verification, expiry reminders, required-document tracking                                                                                                                                             | **Done** |
| 3. Attendance & shifts       | Shifts, weekly offs, holidays, check-in and check-out, corrections, month finalization with payable days                                                                                                                                | **Done** |
| 4. Leave                     | Leave types and policies, a balance ledger with accrual, applications and approvals, leave on attendance                                                                                                                                | **Done** |
| 5. Payroll                   | Salary structures (effective-dated), PF, ESI and PT settings, TDS entered per month, payroll runs (maker-checker), PDF payslips                                                                                                         | **Done** |
| 6. Self-service & dashboards | My profile, attendance, leave and payslips; HR dashboards; in-app notifications                                                                                                                                                         | **Done** |
| Offer letters                | Prepare, preview, release and withdraw offer letters; released letters are filed in the employee's documents (§12)                                                                                                                      | **Done** |
| Reporting lines              | Managers decide their team's leave, short leave, comp-offs, corrections and own expenses first, then everyone who may after the organization's hours; org chart (§15)                                                                   | **Done** |
| Resignations                 | Handed in from the person's own login, notice period per job title, HR agrees the last day (or refuses it, or changes it later), exit checklist, a deduction at exit (§16)                                                              | **Done** |
| Employees and ID cards       | The People list by stage (as LITMUS), the profile page with masked identity numbers, the Add employee form in sections, numbered staff ID cards issued, replaced and cancelled (§5, §17)                                                |
| Joining links and overview   | A link a new joiner fills in without signing in, HR accepts it onto the record; joiners and leavers by month, headcount by job title, review data, Staff details settings (§18–§20)                                                     | **Done** |
| Hiring                       | Openings, applications, interviews, offer and joining: its own module, docs/HIRING.md                                                                                                                                                   | **Done** |

Decisions for later phases (approved): the Tasks module is deferred, so "My tasks" is a placeholder. Notifications
are in-app first. TDS is entered manually per employee per month. PF, ESI and PT are configurable with effective
dates. The full bank account number is stored only in a restricted document, shown masked, and every reveal is
audited.

## 1. Data model (Phase 1)

| Path                              | Contents                                                                                                                                                                                                                                                                                                                                                                                                      | Who reads it (rules)                                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `orgs/{o}/employees/{e}`          | `code` (employee ID), `uid` (linked StoryMaze account or null), `email`, `emailLower`, `fullName`, `phone`, `branchId` (null = head office), `departmentId/Name`, `designationId/Name`, `managerId/Name`, `employmentType`, `joiningDate`, `status`, `noticeEndDate`, `exitDate`, `exitReason`, `onboarding[]`, `offboarding[]`, `source` (HR, ROLES or BACKFILL), `photoUrl` / `photoPath` (profile picture) | `employees.view` at the employee's branch (org-wide viewers also see head-office records); the employee themselves                |
| `…/employees/{e}/history/{h}`     | `type` (CREATED, JOB_CHANGE, DETAILS, STATUS or ACCOUNT), `effectiveDate`, `changes {field: {from, to}}`, `note`, `by`, `at`                                                                                                                                                                                                                                                                                  | same as the record                                                                                                                |
| `…/employees/{e}/private/profile` | date of birth, gender, blood group, personal contact, addresses, emergency contact, `panLast4`, `aadhaarLast4`, `uanLast4`, `esiLast4`, `bank` (masked: holder, bank, IFSC, last 4 digits)                                                                                                                                                                                                                    | `employees.privateData` at the branch; the employee                                                                               |
| `…/employees/{e}/private/aadhaar` | the full Aadhaar number (12 digits, Verhoeff-checked)                                                                                                                                                                                                                                                                                                                                                         | nobody (functions only; `employees-revealAadhaar` shows it to HR with `employees.privateData` or to the employee, and is audited) |
| `…/employees/{e}/private/bank`    | full account number, IFSC, holder, bank                                                                                                                                                                                                                                                                                                                                                                       | nobody (functions only; `employees-revealBank` is audited)                                                                        |
| `…/employees/{e}/private/ids`     | the full PAN, UAN and ESI number (2026-12-24, D143)                                                                                                                                                                                                                                                                                                                                                           | nobody (functions only; `employees-revealIds` and payroll read it; every reveal is audited)                                       |

Both reveals are queries, not commands: a command's result is kept for 30 days to answer retries, which would keep
the full number and hand it back without the permission check or the audit entry. Each reveal is checked and
audited (`recordAuditNow`) every time.

**Identity numbers kept apart (2026-12-24, D143).** The profile keeps only the last four characters of the PAN, UAN
and ESI number, as it does for Aadhaar; the full numbers are in `private/ids`, which no browser can read. The
profile's **Identity, bank & pay** tab shows them masked until **Show the values**, which calls `employees-revealIds`
(a query, for the reason above: `employees.privateData` at the record's branch, or the person themselves; the bank
account number only with `employees.bank` too) and records `employee.revealIds` in the audit log each time.
`employees-setPrivate` writes the full number to `private/ids` and its last four to the profile; a blank box keeps
what is on file, so editing other details never needs the numbers typed again. Payroll reads the full UAN and ESI
number from `private/ids` for its exports. Records saved before this change are moved once by the maintenance job
(`hr/idsApart.ts`, mark `platform/idsApart`): the full numbers go to `private/ids` and the profile keeps their last
four.

Code: `functions/src/hr/employees.ts` (records and lifecycle),
`employeePrivate.ts` (personal details, bank, Aadhaar, photo), `employeesBackfill.ts` (§3).
| `orgs/{o}/designations/{d}` | `name`, `nameLower`, `status` | anyone in the org |
| `orgs/{o}/config/hr` | `onboarding[]`, `offboarding[]` checklist templates (`key`, `label`, `required`) | anyone in the org |
| `orgs/{o}/employeeIds/{code}` | `{uid, employeeDocId}`, which keeps employee IDs unique | nobody (functions only) |

Roles stay where they were, in `users/{uid}/memberships/{orgId}`. The employee record is the HR view of the same
person, and `membership.employeeId` always equals the record's `code`.

## 2. Lifecycle

```
DRAFT ──start onboarding──▶ ONBOARDING ──mark as joined──▶ ACTIVE ──resign──▶ NOTICE_PERIOD
                                 ▲                          │  ▲                    │
                                 │                          │  └──withdraw──────────┤
                              rehire                start offboarding (termination)  │ start offboarding
                                 │                          ▼                       ▼
                            OFFBOARDED ◀──complete offboarding── OFFBOARDING ◀──────┘
```

- **Mark as joined** needs every required onboarding item ticked and a joining date.
- **Resign** needs the last working day and a reason. **Start offboarding** needs an exit date and a reason; it
  defaults to the end of the notice period.
- **Complete offboarding** needs every required offboarding item ticked and no asset still with them from a branch
  where the asset register is on (whatever the person's own branch) (`ASSETS_HELD`, naming them; the profile lists them during the notice
  period and offboarding; docs/BRANCH_OPS.md §4), unless their resignation's exit checklist records why they stay
  with them (written off, or to be recovered later; §16). It revokes all roles in the organization in
  the same transaction and refreshes the person's token claims. Roles can't be granted to an offboarded person until
  they are rehired.
- Nobody can change their own status (Super Admin excepted).
- The lifecycle and its named steps are declared in `functions/src/machines/hr.ts`
  ([STATE_MACHINES.md](STATE_MACHINES.md#employee-employee)); a step from any other status is refused with
  `INVALID_TRANSITION`. Leave requests, attendance corrections and payroll runs have machines there too.
- Each transition writes a STATUS history entry and an audit entry.
- Checklists copy the organization's template when they start. Later template changes don't alter a checklist that
  is already running.
- **Delete an employee added by mistake** (Super Admins only; `employees-deletePlan`, `employees-delete`,
  `hr/delete.ts`; docs/ARCHITECTURE.md §5): _Delete_ on the employee's profile, for a duplicate or a record made in
  the wrong organization or branch. Only someone not paid and not working here through StoryMaze may go. It is refused
  with `MONEY_MOVED` once a payslip was published or staff petty cash was given to them (docs/STAFF_CASH.md), and with `RECORD_IN_USE` while they are in a payroll run being
  prepared, someone reports to them, they still hold an asset of the organization (take it back first), or they sign
  in with roles here (remove the roles under Staff first). It is also
  refused, for a few minutes, while a month of their branch's attendance is being finalized (its lock `FINALIZING`)
  or a payroll run worked out from their attendance is being prepared (`PREPARING`): both read the people first and
  write their days, summaries or payslips afterwards, outside a transaction, so they would write the deleted person's
  again. One stalled for 15 minutes no longer holds it up, as the next try takes it over. Anyone else is offboarded
  instead. The dialog lists what goes: the record, its history, private and bank details, documents and letters, the
  employee ID's index entry, salary and payroll inputs, attendance with its corrections and month summaries, and leave
  requests, balances and ledger, short leave and comp-offs, and the circulars they acknowledged; the asset register's
  history keeps its entries naming them, without the link. A revoked sign-in that pointed at the record is unlinked. A draft payroll run worked
  out from their attendance is marked out of date with its version moved on (it must be prepared again, and a
  preparation finishing late comes out out of date too). It also lists the stored files (photo, documents, letters), which are deleted after the commit. It says
  whether the employee ID will be issued again (only when no later ID was issued after it). The employee ID is typed to
  confirm, with a reason; audited as `employee.delete`.

## 3. No duplicates: linking and backfill

- `staff-setRoles` finds the person's record, first by `uid`, then by an unlinked record with the same email. It
  links that record, or creates an ACTIVE record (source ROLES) if there is none.
- `employees-create` links a StoryMaze account that uses the email. It refuses an email or account that already
  belongs to another record, and an employee ID that is already taken.
- `employees-linkAccount` links an account later. If the account had a roles-only employee ID, that ID is released
  and the record's ID is used.
- `employees-backfill` creates records for staff whose roles predate People, keeping their employee IDs, or links a
  matching unlinked record. It handles 100 per call and is safe to repeat. The Employees page offers it when some
  staff have no record, for someone who may edit records and see staff across all branches: it reads the active
  roles once (at most 300) and counts their records, 30 accounts to a `count()` (`staffWithoutRecord`,
  `apps/web/src/data/hr.ts`), never the directory; an account belongs to one record at most, so the counts add up.

## 4. Permissions

Which role holds each HR permission (Staff, Payroll and Tasks areas) is in the generated table,
[RBAC_TABLE.md](RBAC_TABLE.md), made from `firebase/rules-src/permissions.json` and checked in CI, so it is always
current. What the table can't show:

- Branch roles hold a permission at their own branches only; the organization-wide ones (¹ in the table: editing
  employees, private and bank details, the employee lifecycle, HR settings, documents' verification, finalizing
  attendance, leave adjustments, salaries and payroll) count only for someone whose access covers all branches.
- Nobody releases their own offer letter (§12) or issues their own letter (§13).
- `employees.privateData` and `employees.bank` open the private and bank details; every reveal of a full Aadhaar or
  account number is audited (§1).

Records without a branch (head office staff) need the permission across all branches.

## 5. Screens (staff console → People)

- **Employees** (People → Employees, one menu entry with the tabs **People** and **ID cards**; 2026-12-24, as LITMUS):
  - **People** (`/admin/people`): **Show** chooses the stage: Joining (draft and onboarding), Working (active; the
    default), Leaving (notice period and offboarding), Left (offboarded) or Everyone, each with its count (one
    `count()` per stage, its statuses in one `in`, at the branch chosen; Everyone is their sum; someone who sees more
    than 15 branches has each status counted on its own, as Firestore allows 30 combinations in one query). Filters for job title, type (full time, part time, contract,
    intern) and department, and for staff who see more than one branch, the branch or head office. All of them are
    in the page address, so a filtered list can be shared or bookmarked. The list is 50 rows, ordered by name, with
    **Load more**; Joining and Leaving, two statuses each, are read whole (at most 500 each, one query per status,
    merged by name; a status that reaches 500 shows a notice asking for a narrower filter). Every filter combination has its index (`firebase/firestore.indexes.json`, checked by
    `apps/web/src/test/queryIndexes.test.ts`). **Search** (two letters or more) finds anyone by name, employee ID or
    email whatever the filters, the people who left included, and says so. It looks through the directory (at most
    1,000 records, `DIRECTORY_LIMIT`), which the page reads only once someone searches (2026-12-28); when the directory reaches that, the page says the search may miss people
    and points to the filters, which page through everyone. Each row shows the person (picture,
    name, employee ID and joining date), job title, type (a _Contract_ badge with the agency), department, branch,
    status with the notice or exit date, the **remark** and a **Next step** menu: _Open profile_, the lifecycle
    steps the person can take now (for `employees.lifecycle` at their branch; they open the profile at that step)
    and _ID card_ for someone working. **Export** saves the list as filtered (CSV or Excel, `admin/exports.ts`,
    at most 5,000 rows, named `employees-<stage>-<date>`). This replaced the old status chips, whose "All statuses"
    left out the people who had left.
    A tick box on each row (and one in the heading for every row shown) and **Bulk actions ▾** (docs/UI.md §Page
    actions, docs/DECISIONS.md D47): **ID cards (PDF)** for the people chosen, or **ID cards for everyone listed** (the
    list as filtered): one A4 PDF, ten staff ID cards a page with lines to cut along, at most 100 a file (D48). Only
    people at work (onboarding, active, on notice, offboarding) get a card; the others are left out and counted, and a
    choice of none at work shows the action greyed out with "Only for people working here". A staff card is the
    member card's layout with "Staff", the employee ID (in the QR code too), the job title and the branch (head
    office for none), in the organization's colour and logo.
- **Add employee** is in three sections (2026-12-24): **Role** (branch, job title, department, manager, type, the
  **agency** for contract staff such as security, housekeeping or delivery, stored on the record as `agency`;
  joining date, employee ID, and a **remark** of up to 300 characters that the list shows), **Personal details**
  (name, gender, date of birth, email, phone, current address; the personal ones go to the private profile in the
  same `employees-create` request, `personal`, which is refused unless the person adding also has
  `employees.privateData` at the branch, so the form shows gender, date of birth and address only to them; a branch
  head adds the person and HR fills these in on the profile) and **Timings** (the shift and weekly days off, set after the add with
  `attendance-assignShift` when the person adding may manage attendance at the branch; otherwise the form says the
  branch's own timings apply). Branch heads still don't edit staff records (owner decision, 2026-12-24).
- **One way in:** people are added only through **Add employee** (HR, head office, franchise owner; branch managers at
  their own branches). When the email belongs to an existing StoryMaze account, an optional last step, **Give StoryMaze
  access**, picks roles and branches (starting from the employee's branch); _Skip for now_ leaves it for the
  profile's Access tab. The employee ID is set on the record only.
  - The form opens at once: the department, job title and manager boxes fill in when their lists arrive (when
    editing, the record's own values show meanwhile). The page hands the form the directory when a search has read
    it; otherwise the form reads it with its other lists (2026-12-28: the page no longer reads it on opening).
  - **Add and add another** saves the person and keeps the form open with the placement (branch, department,
    job title, manager, employment type, joining date) for the next one; name, email, phone and ID start empty.
    Each person is a separate `employees-create` request. People added this way can be picked as the next
    person's manager, the access step is not offered (the line that confirms the add says so when the person has
    an account), and the list is read again once, when the form closes. Enter and **Add employee** behave as before.
    While a save is on its way the form does not close on Escape or a click outside, so that line is always seen.
- **Employee profile** (`/admin/people/:id`, as LITMUS since 2026-12-24) opens with the person's picture, name,
  status, job title, a _Contract_ badge, their card number, and their age, time with us, branch and joining date. It
  keeps **Edit details** as its button and puts the rest in **More ▾**: _Staff ID card_ (print or download, as a
  member's; greyed out with "Only for people working here" for a draft or someone who has left) and, for Super
  Admins, _Delete_ (someone added by mistake). Its tabs (old links to `?tab=overview`, `personal` and `bank` still
  open the right one):
  - **Profile**: About, Employment and Home cards; the person's own and emergency contact as tiles (`PhoneLink`);
    the assets they hold from the asset register (where the register is on and the viewer may see it); and their
    work timings (shift and weekly days off, or the branch's).
  - **Documents & photos**: the documents (§7) and the profile picture.
  - **Identity, bank & pay**: PAN, Aadhaar, UAN and ESI number masked until **Show the values** (audited, §1), the
    bank account (masked, change, and an audited "Show full number") and a link to the salary.
    IFSC lookup: once all 11 characters are typed, the browser asks Razorpay's free public IFSC directory
    (`ifsc.razorpay.com`, no key; `apps/web/src/shared/ifsc.ts`) and shows the bank and branch under the field, filling
    _Bank_ unless someone typed their own name. An unknown code is flagged but can still be saved (new branches take
    time to appear); if the directory can't be reached the form works as before. Reuse `IfscField` for any new IFSC input.
  - Onboarding & exit: status actions and checklists. Ticks show at once and never lock the other boxes; they
    are sent one after another (each its own `employees-checkItem` request), the record is read again once after
    the last, and a refused tick is undone with the reason, together with any still waiting behind it. The status
    buttons wait while ticks are being saved. Ticks still on their way are kept per employee, outside the tab: if
    the tab is left and opened again meanwhile, the boxes still show them and the buttons wait for all of them.
  - History: effective-dated changes (read once per profile, and again after an edit, a status change or a change
    on the Access tab).
  - Access: see and manage roles, and link a StoryMaze account. For someone not linked yet who has an email on
    record, **Give access** sets roles and links the account in one step (`staff-setRoles`, §3), starting from
    the employee's branch when the viewer may give it (all branches for head office; nothing ticked when the
    branch on record is closed or not the viewer's); it needs `staff.manageRoles`, not `employees.edit`, so a
    branch manager can do it. **Link account** stays for linking without roles or under another sign-in email.
    The tab reads this person's membership only (one document), not the staff list.
- **Roles & access** (Organization): a review of everyone who can sign in, with roles and branches. It has no _Add_
  button and no employee ID field: _Manage_ opens the person's profile on the Access tab (`?tab=access`); _Revoke_
  stays. Memberships without an employee record (older data) still open the roles dialog.
- **Settings → Job titles & checklists** (`/admin/settings/jobs`): designations, and the onboarding and offboarding checklist templates.
- **Birthdays and records missing details** (Members & enquiries → Members → Birthdays and Missing details, docs/LIBRARY.md §Members,
  docs/DECISIONS.md D45): for those who may see employees at the branch, its staff at work (onboarding, active, on
  notice, offboarding) with a birthday today, in the next 7 days or this month, with a `PhoneLink`; and those
  missing a detail HR needs, each with **Fill in** (the profile). The details checked: a phone and an email (the work
  one or the personal one), a salary bank account once the person is on payroll (a salary was ever saved for them:
  `onPayroll`; not when Master Control → Staff details doesn't collect it), those HR asks everyone for under Job titles
  & checklists (`selfOnboardingFields`: date of birth, current address, profile picture, emergency contact), and the
  Aadhaar number and PAN where Staff details marks them _Needed_ (§20). The employee record keeps the day and
  month of birth (`birthMD`, read from the private profile; the year stays there) and every detail it lacks
  (`missingDetails`, none for a draft or someone who has left), written in the same transaction as every change to
  them (`employees-create`, `-update`, `-transition`, `-linkAccount`, `employees-setPrivate`, `-setPhoto`,
  `-setBank`, `salary-save`'s first salary, `staff-setRoles` linking an email), so the lists are indexed queries and
  `count()`s at the branch. Older records are filled in once per place: at a branch on the first visit to either
  page or the Dashboard (`records-index`), and at every branch and head office each morning before the birthday
  wishes, wherever Birthdays or Records missing details is on (docs/LIBRARY.md §Members). Head office's staff (no
  branch) are filled in that way, by the morning job only, and wished, but not listed: both pages are a branch's.
  Staff birthday wishes (`birthday_staff`, in the app or by email; never by WhatsApp, where staff messages go as the
  one staff template, a utility one) are off until chosen (D46).

## 6. Known limits (Phase 1)

- A job change is applied when it is saved. The effective date is recorded for history and later payroll
  proration, but a future-dated change isn't held back until that date.
- The directory (the People search, the manager list of the form) loads up to 1,000 records per organization and
  filters them in the browser; the People list itself is read 50 at a time (§5).
- Employees can read their own record and personal details through the rules. Their self-service screens arrive in
  Phase 6.

## 7. Documents (Phase 2)

| Path                                                | Contents                                                                                                                                                                                                                                                              | Who reads it                                                                          |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `orgs/{o}/documentTypes/{id}`                       | `name`, `category`, `required`, `hasExpiry`, `reminderDays`, `selfUpload`, `checklistKey`, `status` (overrides a default type with the same id, or adds a new type)                                                                                                   | anyone in the org                                                                     |
| `orgs/{o}/employees/{e}/documents/{d}`              | `typeId/typeName`, `fileName`, `contentType`, `size`, `storagePath`, `storageBucket`, `number`, `issuedOn`, `expiresOn`, `status`, uploader, verifier, `rejectReason`, and copies of `orgId`, `branchId`, `employeeUid`, `employeeName`, `employeeCode` for the queue | HR who may verify documents or edit employees, at the employee's branch; the employee |
| Storage `hr/{orgId}/{employeeId}/{d}.{pdf,jpg,png}` | the file                                                                                                                                                                                                                                                              | nobody directly (Storage rules deny it); through `documents-open` only                |

A document's statuses (PENDING, VERIFIED, REJECTED, EXPIRED, SUPERSEDED, REMOVED) and the moves between them are
declared in `functions/src/machines/hr.ts` ([STATE_MACHINES.md](STATE_MACHINES.md#employee-document-employeedocument)):
a removed document never moves again, and one whose status is missing or unknown is refused (`INVALID_TRANSITION`).

**Default types:** Aadhaar card, PAN card, bank proof, and signed offer letter are required. Address proof, photograph,
education certificate and previous employment letter are optional. Driving licence and police verification have
expiry dates. HR changes or adds types under **Settings → Document types**.

**Flow**

- **Upload** (`documents-upload`): the file is a PDF, JPEG or PNG of 5 MB at most. The server checks the file's
  real type from its first bytes, not its name.
  - The console makes a photo (JPEG or PNG) larger than about 1 MB smaller before sending it: re-encoded as a
    JPEG of at most 2200 pixels on its long side, and named `.jpg`. So the stored file is not byte-for-byte the
    one picked and carries no EXIF data. The original goes instead when that would not be smaller or the browser
    cannot do it; what is still over 5 MB is refused in the form. PDFs and small images go unchanged. The
    server's limit and type check are the same as before.
  - The server picks the document id: the file is stored under a new random id before the transaction (never over
    an existing file), and the record is created with that id (never over an existing record). If the record is
    not created, the file is deleted. A retried request returns the first result without storing anything.
  - A verifier uploading for someone else: the document is **verified** at once.
  - An employee uploading a self-upload type, or HR staff uploading about themselves: it is **awaiting
    verification**.
- **Review** (`documents-review`): verify, or reject with a reason. Nobody verifies a document they uploaded.
  - **Review** on a row, or **Review pending (n)**, opens one dialog that goes through the documents waiting for
    the viewer (never their own uploads): the file beside its details, then Verify, Reject (reason typed there)
    or Skip, and on to the next. Each document shown is one `documents-open` (so one audit entry), fetched only
    when it is its turn; _Open in a new tab_ reuses the file already fetched. Verify and Reject wait until the
    file is on screen. A document someone else reviewed meanwhile, or that was removed, is dropped with a note.
  - On the Documents page a reviewed document leaves the pending list at once and the lists are read again once,
    when the dialog closes; on a profile the tab is read again after each decision (it can tick an onboarding
    item and replace an older copy). If one of those reads fails, the dialog stays open at its place and the
    page behind keeps what it had, with a note and _Try again_. The dialog does not close on Escape or a click
    outside while a decision is being saved.
- **On verification:**
  - older verified or expired copies of the same type become **replaced**;
  - the matching onboarding checklist item is ticked (for example, a PAN card ticks "PAN recorded").
- **Open** (`documents-open`): returns the file to HR at the branch or to the employee, and writes an
  `employee.document.open` audit entry. There are no signed URLs, so no extra Google Cloud permission is needed.
- **Remove** (`documents-remove`): HR can remove any document; employees can withdraw their own upload while it
  is pending or rejected. The record and file are kept.
- **Expiry:** the daily job `scheduled-expireDocuments` (00:30 IST, a failure-isolated sweep: a document that
  fails is logged and retried the next day) marks verified documents past their expiry date as **expired** (not
  where HR documents and letters is switched off, docs/MODULE_SWITCHES.md, until it is on again). The Documents page and the dashboard list documents expiring within each type's reminder
  window, and those that have expired.

**Screens**

- Admin → People → **Documents**: a queue with Awaiting verification, Expiring soon and Expired. **Open** shows the
  document in the console's file viewer (pictures zoom and turn; PDFs show in the page) with **Previous** and
  **Next** through the list on screen, **Download** and **Open in new tab**. Each document is one `documents-open`
  (one audit entry), fetched only once it has stayed on screen a moment, so documents stepped past quickly are not
  opened.
- The employee profile's **Documents** tab: required documents (verified, awaiting verification, missing…) and the
  documents on file, with upload, open (in the same viewer, stepping through that person's documents), verify,
  reject and remove.
- **Settings → Document types.**
- **Dashboard**: HR sees counts of documents to verify, expiring and expired.

**Known limits:** employees' own screens to upload and view their documents arrive with Phase 6 (self-service).
The server already supports them. Files are capped at 5 MB, the size a callable request can carry.

## 8. Attendance (Phase 3)

| Path                                                 | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Who reads it                                               |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `orgs/{o}/shifts/{id}`                               | `name`, `start`, `end` (HH:MM, India time; an end earlier than the start is overnight), `breakMinutes`, `graceMinutes`, `halfDayMinutes`, `fullDayMinutes`, `status`; `branches.{branchId}`: a branch's own timings (the same six fields)                                                                                                                                                                                                                                                                                                                                                                                          | anyone in the org                                          |
| `orgs/{o}/holidays/{date}`                           | `name`, `branchIds` (empty = every branch), `year`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | anyone in the org                                          |
| employee record                                      | `shiftId`, `shiftName`, `weeklyOffs` (null = the branch's days off)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | as the record                                              |
| `orgs/{o}/attendance/{employeeId}_{date}`            | `checkIn`, `checkOut` (server times), `status` (PRESENT, HALF_DAY, ABSENT, WEEKLY_OFF, HOLIDAY, ON_LEAVE; IN_PROGRESS until check-out), `workedMinutes`, `lateMinutes`, `late`, `earlyExit`, `missedCheckout`, `source` (SELF, DESK, KIOSK, ADJUSTED, CORRECTION, FINALIZE, LEAVE), `leave` (approved leave on the day, §9), `inPlace` and `outPlace` (how each punch was allowed: `how` AREA, OTHER_BRANCH, FIELD, NOT_CHECKED, DESK or KIOSK, the branch, and for a phone its distance and accuracy in metres, never its position), `fieldDay`, `payable`, `finalized`, plus copies of the employee's name, code, uid and branch | attendance viewers at the branch; the employee             |
| `orgs/{o}/attendanceCorrections/{employeeId}_{date}` | requested times, reason, `status` (PENDING, APPROVED, REJECTED), decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | as above                                                   |
| `orgs/{o}/attendanceSummaries/{employeeId}_{month}`  | present, half days, absent, weekly offs, holidays, leave days and paid leave days, late days, missed check-outs, worked minutes, **payableDays**, `stale`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | as above                                                   |
| `orgs/{o}/attendanceLocks/{month}_{branchId or HO}`  | `status` (FINALIZING while finalization runs, FINALIZED, REOPENED), `finalizeId`, who and when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | anyone in the org                                          |
| branch record                                        | `checkInArea`: `lat`, `lng`, `radiusM` (25–2000), who set it and when (Where staff check in, below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | as the branch                                              |
| `orgs/{o}/fieldDays/{employeeId}_{date}`             | `kind` (FIELD: anywhere; BRANCH: at `atBranchId`, `atBranchName`), `note`, `branchId` (the person's home branch), `month`, who set it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | attendance viewers at the home branch; the employee        |
| `orgs/{o}/config/attendance`                         | `checkInArea` (on/off), `correctionsPerMonth`, `correctionDaysBack` (null: no limit); `branches.{branchId}` a branch's own (D31)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | anyone in the org                                          |
| `orgs/{o}/attendanceChanges/{employeeId}_{month}`    | `asked` (corrections the person asked for), `edits` (days a manager changed by hand), for the month of the days changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | attendance viewers at the branch; the employee             |
| `orgs/{o}/attendanceExceptions/{id}`                 | a manager's change beyond the limits: the person, day, times and status set, `why` (MONTH_LIMIT, DAYS_BACK), the limits then, the manager's `reason` and `exception` (why beyond), who and when, `status` (OPEN, REVIEWED), `reviewedBy`, `reviewNote`                                                                                                                                                                                                                                                                                                                                                                             | attendance viewers at the branch (not the employee)        |
| `orgs/{o}/kiosks/{kioskId}`                          | `branchId`, `name`, `status` (WAITING, ACTIVE, REVOKED, DELETED), `sleep` (HOURS, NEVER), `token` (the kiosk's secret, sealed, D23; deleted when switched off or paired again), `pairNo` (its pairing link's number), `pairedNo`, `pairExpiresAt`, `pairedAt`, who set it up, `lastSeenAt`, `gaps` (times it was out of touch), `lastPunchAt`, `quietAlertAt`, `refusedScans`, `lastRefusedAt`, `revokeReason`                                                                                                                                                                                                                     | functions only (Organisation → Devices reads `kiosk-list`) |
| `orgs/{o}/kioskPins/{employeeId}`                    | `digest` (keyed digest of the PIN, D23), `failures`, `lockedUntil`, `setAt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | functions only                                             |
| `orgs/{o}/calendarRequests/{id}`                     | a branch's asked-for change: `branchId`, `date`, `year`, `kind` (HOLIDAY, WORKING_DAY, HALF_DAY), `reason`, `status` (PENDING, APPROVED, REJECTED, CANCELLED), who asked, who decided or withdrew and their note                                                                                                                                                                                                                                                                                                                                                                                                                   | attendance viewers at the branch; the person who asked     |
| `orgs/{o}/branchCalendar/{branchId}_{date}`          | an approved change: `branchId`, `date`, `year`, `kind`, `reason`, `changeId` (its request), who approved it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | anyone in the org                                          |
| employee record                                      | `cardCode` (the code on their staff card's QR for the kiosk, while the card is issued: §17), `cardCodeAt`, `card` (the working card: `cardId`, `cardNo`, `issueNo`, `issuedAt`, `issuedByName`), `cardCount`                                                                                                                                                                                                                                                                                                                                                                                                                       | as the record                                              |

**Rules** (`functions/src/hr/attendanceRules.ts`, unit tested):

- **Worked time and lateness:**
  - Worked minutes are check-out minus check-in, less the shift's break.
  - An employee is late when they check in more than the grace minutes after the shift start.
  - They left early when they checked out before the shift end.
- **Day status:**
  - Full-day minutes or more count as present; half-day minutes or more count as a half day; less counts as absent.
  - Without punches, a day is a holiday, a weekly off, or absent. Working on a day off counts as present.
- **Payable days** are present days, plus half days divided by two, plus weekly offs, plus holidays, plus paid leave
  (§9).
- **Default rules:** without a shift, an employee is never late, and 8 hours counts as a full day (4 hours for a
  half day).
- **A branch's own timings** (docs/DECISIONS.md D31): a shift may have different timings at a branch (Settings →
  Shifts & holidays → **At branches**; `shifts-setBranchTimings`, `hr.config` org-wide, the timings or `null` for
  **Use organisation setting**). Staff of that branch on that shift are timed by them (`attendance.ts` `shiftRules`);
  head-office staff and other branches use the shift's own. Editing the shift keeps the branches' timings. The
  console works out the same hours (`timingsAt` in `apps/web/src/data/attendance.ts`): **Adjust** fills a missing
  day from them, **Adjust selected** gives each person their own branch's, and choosing a shift shows them.

**Flow**

- **Check in and out** (`attendance-punch`, with `punch: IN | OUT`): staff use the Today card on the dashboard or
  My attendance. The server sets the time. Refused where Attendance is switched off at the employee's own branch
  (head office: the organization's switch; docs/MODULE_SWITCHES.md §4), as is asking for a correction.
  - A manager (`attendance.manage`) can record a check-in or check-out for someone at the desk.
  - A check-out after midnight closes an overnight shift that started the day before.
  - The punch answers with the day it wrote (its date, times and flags), so the card shows it without reading the
    day again. The card reads only today's record (the person's own, by account and date).
- **Adjust** (`attendance-adjust`): a manager sets a day's times with a reason. It is audited, and nobody can adjust
  their own day.
  - For a past day with a punch missing, the dialog starts from the person's current shift times (never for today,
    and never over a full day of leave); **Clear times** empties both, which marks the day as not worked. The last
    reason typed is offered again. A day shift's end is not offered as the check-out when the check-in already
    recorded is at or after it (the server would take it as the next morning).
  - On the Day tab, for a past day, people with nothing recorded can be ticked and adjusted together
    (**Adjust selected**): each gets their own shift's times, or the times set in the dialog, with one reason. Every
    person is still their own `attendance-adjust` command (a few at a time); someone who could not be adjusted
    stays ticked with the reason. Once a branch's month turns out to be finalized, nothing more is sent for that
    branch; people of other branches go on. "Select everyone" leaves out people whose weekly off or holiday it
    was, and stays off until the holidays of the day picked are known.
- **Corrections:**
  - An employee asks with `attendance-requestCorrection`, only while still working here (like a punch or a leave
    application: their sign-in stays linked to the record after offboarding, so it is refused with `NOT_WORKING`).
    A manager or HR decides with `attendance-decideCorrection`; approving applies the times.
  - Nobody decides their own correction, and rejecting one needs a reason.
  - Several can be ticked and approved together (**Approve selected**). Each is still its own command, sent a few
    at a time; a refused one stays on the list, ticked, with the reason, and one already decided by someone else
    just leaves the list. Nothing is ticked to begin with, and a tick belongs to the request it was made on: a
    day asked again after a rejection (it comes back under the same id) is not ticked. Rejecting stays one at a
    time, with its reason.
- **Finalize** (`attendance-finalize`, `attendance.finalize`) runs per branch and month, or for head office staff.
  It only works on a month that is over, and never while corrections or leave requests are waiting.
  - It closes the month first: one transaction checks nothing is waiting and sets the lock to FINALIZING. From then
    on punches, adjustments, corrections and leave decisions for the month are refused, exactly as for a finalized
    month. A last transaction sets FINALIZED. If finalizing fails, the lock goes back to what it was; a run that
    never finished (a crash) is taken over by finalizing again after 15 minutes. The lock's moves (finalizing,
    finalized, reopened) are declared in `functions/src/machines/hr.ts`
    ([STATE_MACHINES.md](STATE_MACHINES.md#attendance-month-attendancemonth)).
  - It covers the people at the branch now (employed at some point in the month) and reads each one's days by
    employee, so someone who moved branch during the month keeps the days recorded at their old branch.
  - Every employed day gets its final evaluation: days without a record become absent, weekly off or holiday, and a
    missing check-out counts as a half day. Finalizing only writes evaluation fields (status, payable, worked
    minutes…), never the punches or the leave on a day.
  - Each employee gets a summary with payable days. Summaries of people the branch's month no longer covers (they
    moved away) are deleted.
  - The days are read ten employees at a time and written in batches of 400, four batches at a time. Every batch
    that was started is waited for before a failure puts the lock back. Finalize one branch after another: two
    branches at the same moment could remove each other's summary of someone who moved between them.
- **Reopen** (`attendance-reopen`): unlocks the month with a reason and marks the summaries out of date until the
  month is finalized again. Payroll refuses out-of-date summaries.

**Where staff check in** (`functions/src/hr/attendancePlaces.ts`, `checkInArea.ts`; docs/DECISIONS.md D56)

- A branch's **check-in area** is a point and a radius in metres (25 to 2000). A manager at the branch
  (`attendance.manage`) sets it under Attendance → **Check-in places** (`attendance-setCheckInArea`): standing at the
  branch and pressing **Use my location** (the dialog says how sure the phone was), or typing the latitude and
  longitude; the branch's delivery map location is offered to start from. **Clear area** removes it. Audited
  (`branch.checkInArea`).
- **Check in only at the branch** is an attendance rule (Settings → Shifts & holidays → _Checking in and the limits
  on changes_; `attendance-setRules`, `hr.config`): the organization's, and a branch's own (D31). Off as standard.
- Where it is on at the person's branch and the branch they work at that day has an area, their own punch on a phone
  (`attendance-punch` without `employeeId`) must send the phone's position and accuracy (`position`): none →
  `LOCATION_NEEDED`; outside → `OUTSIDE_AREA`, saying how far they are and how close they must be. A phone counts as
  inside within the radius plus its accuracy, but the accuracy counts for at most the radius itself: a phone that says
  it may be kilometres off is never let in from kilometres away; it is told to turn on precise location. The console
  asks the browser for the position only once the server has asked for it (then for every punch of that visit).
- Punches at the desk are not checked. A kiosk is checked as a device (below): where the rule is on at the kiosk's
  branch and the branch has an area, it is set up only inside it and sends its position with every punch. The day
  keeps how each punch was allowed (`inPlace`, `outPlace`): distance and accuracy only, never the position.
- **Field days** (`attendance-setFieldDays`, `attendance-removeFieldDay`): a manager at the person's branch marks them
  as working **at another branch** (they check in inside that branch's area, and its kiosk lists them that day) or
  **in the field** (anywhere), from today up to 90 days ahead, at most 31 days at once; never their own. A day still to
  come can be taken back; one that has passed stays. The day's record keeps the field day (`fieldDay`). Audited
  (`attendance.fieldDays`, `attendance.fieldDayRemoved`).

**Limits on hand-made changes** (`functions/src/hr/attendanceLimits.ts`; D58)

- The organization (and a branch, its own) may set how many corrections a person may ask for in a month
  (`correctionsPerMonth`, 1–31) and how far back (`correctionDaysBack`, 1–365 days). None as standard.
- `attendance-requestCorrection` is refused beyond them, in plain words: `TOO_FAR_BACK` (at the date) and
  `CORRECTION_LIMIT`. Each request counts in the month of its day (`attendanceChanges.asked`), a day asked again too.
  My attendance says how many of the month's are used.
- A manager's own change (`attendance-adjust`, one person or several) counts too (`attendanceChanges.edits`). Beyond
  the same limits (that many changes to the person's month already, or a day further back) it is refused
  (`BEYOND_LIMIT`, at the `exception` field) until the manager says why (`exception`, 10 characters at least); then it
  is made, and lands on the **Exceptions** list (`attendanceExceptions`), with the audit line saying so. Two changes at
  once are counted one after the other. Adjusting several people at once: those beyond the limits stay in the dialog
  with the reason, which then asks why; pressed again, the answer goes with each of them (the server keeps it only
  for those beyond the limits).
- HR (those who finalize the branch's months) looks at each and marks it looked at, with a note if they want
  (`attendance-reviewException`); never one they made. Audited (`attendance.exceptionReviewed`). Its moves are
  declared in `functions/src/machines/hr.ts` ([STATE_MACHINES.md](STATE_MACHINES.md#attendance-exception-attendanceexception)).

**Register** (`attendance-register`, `functions/src/hr/register.ts`, `registerRules.ts`; D59)

- A branch's month (head office's with `branchId: null`), people by days, for those who see the branch's attendance.
  Read from the month's day records, summaries, holidays, field days and exceptions of that branch (equality queries
  only). People: those at the branch employed in the month, and anyone with days recorded there (moved away).
- Each day is a letter with a colour and its words for screen readers: P present, H half day, A absent, L leave, WO
  weekly off, HO holiday, IN checked in (today); marks for late (•), no check-out (!), half day on leave (½), field
  (F, B) and changed by hand (*); and from the leave rules (§9, D62, D63): a day off counted as leave by the sandwich
  rule (S), short leave (⏱, with how long), a late mark that took half a day (₹, with its number and how many are
  allowed), a half working day (◐) and a day off the branch's calendar made a working day (+). A day the branch's
  calendar changed says so in its column's title. A past day with nothing recorded shows as finalizing will make it
  (holiday, weekly off, or absent), and a missing check-out as a half day.
- Totals per person (present, half days, absent, leave, weekly offs, holidays, late, half days taken for late marks,
  no check-out, payable days so far)
  and, once finalized, the summary's payable days. **Absences worth a look**: two or more absences on Mondays or
  Fridays, or next to a holiday or leave.
- **Print** (landscape A4, the organization's logo and colour) and **Export** (Excel or CSV,
  `attendance-register-<month>-<branch>-<date>`).

**Branch calendar** (`functions/src/hr/calendar.ts`; module `attendance`; D61)

- A branch manager (`attendance.manage` at the branch) asks for a change on one date at their branch, with the
  reason (`holidays-request`): a **holiday** (the branch is closed: a paid day off for everyone there), an extra
  **working day** (a weekly off or the organization's holiday becomes a normal working day) or a **half day** (half
  the day's full-day minutes make a full day; the other half is paid). One open (waiting or approved) per branch and date
  (`CALENDAR_EXISTS`, also for a date with an approved change: undo that first; kept by one index document per branch
  and date, `calendarRequestIndex/{branchId}_{date}`, so two asking at once make one). HR finds it on the Holiday
  calendar page.
- HR (`hr.config`, organization-wide) approves or rejects with a reason (`holidays-decide`). Approving writes the
  branch's calendar entry for the date (`branchCalendar/{branchId}_{date}`). The asker is told
  (`calendar.approved`, `calendar.rejected`; Notifications: _Branch calendar request decided_).
- **Withdraw** (`holidays-cancelRequest`): the asker, while it waits; HR, a waiting one or an approved one (**Undo**,
  with a reason), which takes the entry off the calendar.
- **Nothing changes a finalized month:** asking, approving and undoing are refused while the date's month is
  finalized or being finalized at the branch (`MONTH_FINALIZED`); a waiting request there can still be withdrawn.
- **Nor leave already asked for:** approving or undoing is refused while someone at the branch has leave or short
  leave waiting or approved on that date (`LEAVE_ON_DATE`, naming up to five of them), since the days it counted
  would no longer match; cancel it, change the calendar, then apply again.
- **What reads it:** finalizing and the day's evaluation (`dayKind` in `policyRules.ts`: a working day turns a
  weekly off or holiday into a working day, a holiday closes the branch, a half day halves the minutes needed), leave
  counting (leave skips the branch's holidays and counts a half working day as half), and the register. Leave already
  applied for keeps the days it counted when the calendar changes later; cancel and apply again to count afresh.
- Every step is audited (`holiday.request`, `holiday.approve`, `holiday.reject`, `holiday.cancelRequest`); moves in
  `machines/hr.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- **Holiday calendar** (Staff → Attendance → Holiday calendar, `/admin/holiday-calendar`): a branch and a year; the year's lines
  (the organization's holidays for the branch and its own changes), exported (Excel or CSV,
  `holiday-calendar-<branch>-<year>-<date>`); the requests with Approve, Reject, Withdraw and Undo; **Ask for a
  change**.

**Check-in kiosk** (module `kiosk`, Off on the live project until switched on; `functions/src/hr/kiosk.ts`,
`kioskPair.ts`, `kioskPublic.ts`, `kioskScans.ts`, `kioskWatch.ts`, `kioskRules.ts`; D57, D140)

- **Devices** (Organisation → Devices, `/admin/devices`; the old `/admin/kiosks` opens it): tabs _Attendance
  kiosks_, _Scanner phones_ and _USB scanners_ (the last two say they come later), the branch chosen at the top. A
  branch manager (`kiosks.manage`: Branch Owner, Senior Librarian, HR) adds a kiosk from any computer: **Add a kiosk**
  with its name and when it sleeps, then **Set up a tablet** (`kiosk-create`). The kiosk waits to be paired
  (`WAITING`) and the page shows a **pairing link** and its QR code (`kiosk-pairLink`), with **Copy the link**. The
  link (`/kiosk#pair={orgId}.{kioskId}.{token}`) works **once, for 30 minutes**: the token is a keyed digest of the
  kiosk and its link's number (`pairNo`), never stored, so a new link makes every older one useless. Nobody signs in
  on the tablet.
- **Pairing** (`POST /api/kiosk?part=pair`, no key): the tablet's browser makes a 32-byte random secret and sends it
  with the link; the server checks the link in constant time, keeps the secret sealed on the kiosk (D23), marks it
  `ACTIVE` (`pairedAt`) and audits `kiosk.pair`; the tablet keeps `{orgId}.{kioskId}.{secret}` as its key. The key
  never travels from the server. Where _Check in only at the branch_ is on at the branch and it has an area, the
  tablet must be inside it (its `position`; `LOCATION_NEEDED`, `OUTSIDE_AREA`), so nobody pairs their phone from
  home. A wrong, used, expired or replaced link gets one answer (`PAIR_LINK_OFF`, 410); the same tablet sending the
  same link and secret again (its answer lost) is told it is paired, never a second device; two tablets with one link
  at once: one is paired. Every try counts first against hourly limits per visitor (30) and per organization (300).
  The tablet keeps the link and its secret (`storymaze.kioskPairing`) until StoryMaze answers, so a pairing whose
  answer was lost (no connection, StoryMaze busy) is asked again with the same secret: at start, on _Try again_ and
  when the internet is back. A refusal for good (`PAIR_LINK_OFF`) forgets it.
- **The list** (`kiosk-list`) says each kiosk's state in plain words: _Working · seen 10:05 am_, _Quiet since 10:05
  am_ (not heard from for 15 minutes while it should be awake), _Asleep until 7:00 am_, _Waiting to be paired_ (or
  _the link no longer works_), _Switched off_. Its **More** menu: show the pairing code (while waiting), **Rename**
  (`kiosk-update`, also when it sleeps), **Move to another branch** (`kiosk-move`, with `kiosks.manage` at both; it
  keeps its key; check-ins already taken stay with the old branch), **Pair again** (`kiosk-pairAgain`: the paired
  tablet's secret is deleted at once and a new link made; also how a switched-off kiosk is used again), **Switch
  off** (`kiosk-revoke`, with a reason: the secret is deleted, the key stops at once) and **Delete** (`kiosk-delete`,
  with a reason, only a kiosk not in use: it leaves the list; its check-ins stay). Moves declared in `machines/hr.ts`
  (`kiosk`: `WAITING`, `ACTIVE`, `REVOKED`, `DELETED`).
- **Quiet kiosks**: the kiosks' job (every 15 minutes, `jobGate('kiosk')`) tells those who look after a branch's
  kiosks (`kiosks.manage` there) once when one in use has not been heard from for 15 minutes during the branch's
  opening hours (by its hours and calendar; a branch without hours set never alerts), notice `kiosk.quiet` linking to
  Devices; told again only after it is heard from (`quietAlertAt`).
- **Heard from**: every call with a right key notes the kiosk's `lastSeenAt` (at most once a minute) and, after a
  silence of more than 10 minutes (an awake kiosk asks every 5), the **gap** (`gaps`: from its last call before, to
  its first call after; the last day's, at most 48). The gaps say when the kiosk could have been offline (below).
- The kiosk page (`/kiosk` on the console's site, outside the sign-in; an installable full-screen app with its own
  manifest) talks only to `/api/kiosk` (the `kiosk` function, bound to the sealing key) with its key in
  `X-Kiosk-Key`: `GET` for what it shows (the branch, the organization's look, the time, whether it sleeps, whether
  punches send its position: `needsPosition`, whether it takes a photo: `photos`), `GET ?part=roster` for the names
  it offers (people at work at its branch and those there on a field day: first names, with a last initial for two of
  the same, photos, whether each is checked in, and each card's **card key**: SHA-256 of `{kioskId}:{code}`, so the
  kiosk can name a card offline without ever holding the codes), `POST` to check someone in or out, `POST
?part=reason` for a reason for leaving early.
- It **starts without internet**: it keeps what StoryMaze last said and its list of names on the tablet
  (`storymaze.kioskState`, `storymaze.kioskRoster`; from another day nobody is taken as checked in; forgotten with the
  key), and the staff app's service worker keeps the `/kiosk` page each time it opens from the network and serves it
  when the network fails (`src/sw.js`; the build's hashed files are kept as the page loads them, and the page loads
  itself again when a new release takes over, so the kept page and its files are one release's).
- The **camera is always on**: staff hold their **staff card** up to it (StoryMaze's own scanner; a USB or Bluetooth
  scanner that types the code works too), or tap their name and enter their **PIN** as the backup. StoryMaze decides
  in or out (a check-out when they are in, else a check-in; an overnight shift still open from yesterday is closed, up
  to four hours after the shift's end: later, the tap checks in for tonight and yesterday stays a missed check-out); a
  second tap within two minutes of checking in is the same tap (`ALREADY_IN`). The person must be listed at the kiosk
  on the day the punch is for (their branch, or a field day there), and that day's field day is kept. The day records
  `source: KIOSK` and the kiosk; the audit line is by `kiosk:{kioskId}`. Two taps at once (two kiosks) make one
  check-in. A **test card** (`STORYMAZE-TEST-CARD`, printed from Devices) says the camera works and sends nothing.
- **Card scans are signed and kept offline**: each scan gets its own id (`scanId`, a UUID) and the kiosk signs
  `kioskId, scanId, card, at` (its clock at the scan) with HMAC-SHA256 and its own secret, at the moment of the scan.
  Sent at once when it can; when the network fails (or StoryMaze is busy: `INTERNAL`, `RATE_LIMITED`) the kiosk
  answers from the roster (the card key) and keeps the scan (`localStorage`, at most 500). Any other refusal of a live
  scan (`MODULE_OFF`, `KIOSK_AWAY`, …) is shown at once and nothing is kept. A card whose earlier scan still waits goes
  behind it (_Kept on the kiosk: it goes right after your earlier scan_), so a person's scans arrive in order. Kept
  scans are sent, oldest first, with `sentAt` and `queued`, **only once StoryMaze has answered** since the page opened
  (what it says then decides whether a position goes with each; a scan refused `LOCATION_NEEDED` without one is sent
  again with it), then every minute and when the internet is back. A refusal of every scan (no connection,
  `RATE_LIMITED`, `LOCATION_NEEDED`, `KIOSK_AWAY`, `ORG_INACTIVE`) ends the round and keeps them all; one that may pass
  for that scan (`INTERNAL`, `BUSY`, `MODULE_OFF`) keeps it and the same person's later scans, and the others go on
  (three in a row end the round). Any other refusal is final: the scan is dropped and the kiosk says _1 scan not
  recorded: a manager has been told_. The server: checks the signature in constant time against the kiosk's sealed secret (another
  kiosk's key, or a changed field, is `SCAN_NOT_SIGNED`; after Pair again or Switch off the old secret is gone:
  `KIOSK_OFF`, and the kiosk forgets its key and its kept scans); corrects the time by how far the tablet's clock was
  from the server's when it sent (`now - sentAt`); takes a scan sent within a minute as live (server time); refuses one
  older than a day, from before the kiosk was paired, or scanned after it was sent (`SCAN_TOO_OLD`); refuses one dated
  more than 15 minutes back that falls in no gap of the kiosk's calls, give or take 2 minutes (`SCAN_NOT_OFFLINE`: the
  kiosk was online then, so it was not kept offline); refuses one older than a check-in or out already recorded that
  day (`SCAN_OUT_OF_ORDER`), so a late scan never undoes the day; and
  records each scan once, as `kioskScans/{kioskId}_{scanId}` created in the punch's transaction, so a scan sent again
  (or two copies at once) answers as the first time (`replayed`) and writes nothing. A scan recorded late is marked
  `offline` on the day's place and in the audit. A **PIN needs the internet** (it is checked against the server's
  digest); it carries a `scanId` too, so a resend after a lost answer is a replay.
- **Kept scans refused for good**: the person was told _checked in_ at the time, so a `queued` scan with a right
  signature that StoryMaze refuses for any reason but those the kiosk keeps it for (`SCAN_TRY_LATER` in
  `kioskRules.ts`) is noted under its id (`kioskScans/{kioskId}_{scanId}` with `refused`: sent again, it is refused the
  same way), counted on the kiosk (`refusedScans`, `lastRefusedAt`; Devices says so for a week), and those who look
  after the branch's kiosks are told once (notice `kiosk.scanRefused`, setting `kiosk_scan_refused`: who, when, why,
  linking to Attendance) so the day can be put right by hand.
- **Leaving early**: a check-out before the shift's end asks why on the kiosk (_Not feeling well_, _Family matter_,
  _Work for the branch outside_, _My manager said I could_, _Something else_; _Not now_ skips it). The reason is kept
  on the day (`earlyReason`) and audited `attendance.earlyReason`; it is taken only for an early check-out by the same
  kiosk, within 15 minutes (`REASON_NOT_NEEDED`). The kiosk asks only when StoryMaze answers the scan: offline it
  can't tell whether the shift has ended, so it doesn't ask, and the Day tab shows the early check-out without one.
- **A photo at each card scan** (_Checking in and the limits on changes_ → _A photo at each kiosk card scan_,
  `kioskPhotos`, Off unless switched on; a branch can have its own): the kiosk sends a small JPEG (at most 120 KB) with
  the scan; after the punch is recorded (never inside it) the server keeps it in Storage
  (`kiosk-photos/{orgId}/{scanDocId}/photo.jpg`, file register area `kioskScanPhoto`), notes it on the day (`inPhoto`,
  `outPhoto`) and the kiosks' job deletes it after **40 days**. Seen from the Day tab by those who see the branch's
  attendance (`kiosk-scanPhoto`).
- **Where it is**: where the rule is on at the kiosk's branch and the branch has an area, every punch sends the
  tablet's position (a reading up to 10 minutes old will do), judged as a phone's is: none → `LOCATION_NEEDED`;
  outside → `KIOSK_AWAY` (staff check in on their phones, a manager looks at the kiosk). The day keeps the distance and
  accuracy.
- **PINs**: 4 to 6 digits, set by the person in My attendance (`kiosk-setPin`, at most 10 tries an hour), never one
  digit repeated or digits in a row. Kept as a keyed digest bound to the person. Five wrong PINs in a row stop it for 15
  minutes (`PIN_LOCKED`); 30 wrong PINs at one kiosk in an hour stop PINs there for the hour. A right one clears the
  count.
- **Staff cards**: a card code is 12 letters and digits made by the server, given with the person's numbered ID
  card (§17): **printing an ID card issues one first** to each person printed who is at work and has none
  (`idCards-issue`, up to 100 at once, where the printer holds `idcards.manage` at that branch), so every card
  printed works at the kiosk. Replacing or cancelling a card changes or removes the code in the same transaction, so
  the old card stops at once at kiosks and scanner phones. The staff ID card's QR carries
  `STORYMAZE-STAFF:<code>` (cards printed before 2026-12-22 carry `STORIES-STAFF:<code>`, and kiosks and scanners take
  both, so no card needs printing again; [DEVICES.md §5](DEVICES.md), D141). A card the kiosk doesn't know is
  `CARD_UNKNOWN`.
- A key that isn't even well formed is refused before anything is read. Every other call counts against hourly
  limits before the key itself is looked at: per visitor (2000) and everyone together within the organization the key
  names (20,000; only for an organization that exists, so made-up ones write nothing), then per kiosk (1200). A
  visitor's address can be made up, so the organization's cap is what bounds a flood of made-up keys; it can hold up
  only that organization's kiosks for the rest of the hour, never another's. A key that is wrong in any way gets one
  answer (`KIOSK_OFF`, 401) and the page forgets it. An organization that isn't active gets `ORG_INACTIVE` (409): the
  page says check-in is paused and keeps its key for when the organization is active again.
- It **sleeps** outside the branch's opening hours (an hour either side), on its weekly days off and holidays, unless
  set to stay on; a branch without opening hours never sleeps. It follows the branch's own calendar too: a holiday
  there sleeps all day, an extra working day or half day wakes it for that weekday's hours (or, on a weekly day off,
  the branch's widest hours). A tap wakes it for 10 minutes. It keeps the screen on
  while awake where the browser allows.

**Screens**

- **Attendance** (Operations → My team for branch managers; Admin → Time & leave for HR):
  - **Day**: who is in, check in or out at the desk, adjust (one person, or several on a past day), change a shift.
    Each row is punched on its own, so one person's check-in does not hold up the next. Changing the day reads
    only that day's records.
  - **Month**: summaries, finalize and reopen. Before Finalize is pressed it says how many corrections and leave
    requests still wait for that month and branch (a reminder only; the server decides). **Export** (Excel or CSV)
    saves the summaries shown for the month and branch (or head office): present, half days, absent, weekly offs,
    holidays, leave, paid leave, late days, missed check-outs, hours worked, payable days, days in the month and
    whether the summary is out of date. Named `attendance-<month>-<branch>-<date>`.
  - **Corrections**: approve or reject, one or several. The tab's count leaves out your own request.
  - **Register**: a branch's month, people by days, printable and exportable (above).
  - **Check-in places**: each branch's check-in area and the field days from today on.
  - **Exceptions**: the changes made beyond the limits still to be looked at (the tab counts them).
- **Devices** (Organisation → Devices; module `kiosk` for its kiosks tab): Add a kiosk, the pairing link and QR code,
  the list with its More menu and the test card. Staff cards moved to People → Employees → ID cards (§17); Devices
  links there.
- **Day** tab: an early check-out's reason under the person's flags, and _In photo_ / _Out photo_ where a photo was
  taken.
- **My attendance**: how many corrections are used this month (where limited), and the **Kiosk PIN** card where the
  branch has Check-in kiosks On.
- **Today** card on the dashboard, and **Attendance** in My employment (`/me/attendance`): check in and out, see the month, request a
  correction.
- The employee profile's **Attendance** tab: shift, weekly offs, and the month with adjust.
- **Settings → Shifts & holidays**, with _Checking in and the limits on changes_ (the organization's and each
  branch's own).
- **Dashboard reminders:** corrections to decide, and last month not yet finalized; and (2026-12-20) how many short
  leave and comp-off requests wait for those who decide leave (leave module On), and calendar change requests for HR
  (`hr.config` at every branch, attendance module On), each left out of their own, counted with Firestore `count()`
  reads only (`waitingCount`, `waitingCalendarCount` in the web data layer), each linking to its tab or page.

**Known limits:**

- A phone's position is what its browser says: someone determined can make it up. The area stops the casual check-in
  from home; the kiosk (a device at the door) and the register's look at absences are there for the rest.
- A kiosk's position is a browser's too, and its key is a secret kept in the tablet's browser that works from any
  device that has it. Where the branch has an area, a kiosk is set up and used only there, which stops a manager
  making their own phone a kiosk at home; someone who copies a kiosk's key, or makes up a position, can still get
  past it. The Devices page lists each kiosk with who set it up and when it was last seen: switch off any not at the
  door. Branches without an area (or with the rule off) don't check where a kiosk is at all.
- Offline card scans are only as good as the tablet's key: the signature uses the same secret the key carries, so
  someone who copies the key out of the tablet's browser can sign scans from anywhere until the kiosk is paired again
  or switched off, and **date them back**: up to 15 minutes at any time, and anywhere within a time the kiosk was out
  of touch (a gap of its calls, up to a day back). A scan dated while the kiosk was heard from is refused
  (`SCAN_NOT_OFFLINE`), noted and told to the branch. They still can't sign for another kiosk, change a scan, send one
  twice, date one before the kiosk was paired, or slip one in before a recorded check-in. Every punch kept offline is
  marked _offline_ on the day and in the audit, for a look. A scan made offline by someone whose card was replaced
  since is refused (`CARD_UNKNOWN`).
- The kiosk asks why someone leaves early only online. It starts offline only once it has opened online with this
  release (the service worker keeps the page then); a tablet whose browser clears its storage loses its kept scans.
- A PIN needs the network; a web page cannot switch a tablet off at night: it sleeps instead. The scanner phones and
  USB scanners tabs are for later.
- Each employee has one shift; day-by-day rosters and shift swaps are not built yet.
- Finalizing writes one record per employee per day and suits branches of up to a few hundred staff.
- All times are India time (IST).

## 9. Leave (Phase 4)

| Path                                         | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Who reads it                                   |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `orgs/{o}/leaveTypes/{id}`                   | `name`, `code`, `paid`, `annualQuota`, `accrual` (MONTHLY, YEARLY, MANUAL), `carryForwardMax`, `allowHalfDay`, `unlimited`, `status`. Four defaults live in code (casual 12 a year monthly, sick 12 yearly, earned 15 monthly carrying up to 30, loss of pay unlimited); an org document with the same id overrides one                                                                                                                                   | anyone in the org                              |
| `orgs/{o}/config/leave`                      | `branches.{branchId}.typeIds`: the leave types a branch offers (docs/DECISIONS.md D31); a branch not listed offers every type. `awayWarnPercent` and `branches.{branchId}.awayWarnPercent`: the share of staff away above which approvals warn (D44)                                                                                                                                                                                                      | anyone in the org                              |
| `orgs/{o}/leaveBalances/{employeeId}_{year}` | per type: `credited`, `adjusted`, `used`, `pending`, `carriedOut`. Available = credited + adjusted − used − pending − carriedOut                                                                                                                                                                                                                                                                                                                          | attendance viewers at the branch; the employee |
| `orgs/{o}/leaveLedger/{id}`                  | append-only: `kind` (ACCRUAL, CARRY, CARRY_OUT, ADJUST, TAKEN, RETURNED, COMP_OFF, EXPIRED), `typeId`, `year`, `days` (+/−), `period`, `note`, `requestId`, who and when                                                                                                                                                                                                                                                                                  | as above                                       |
| `orgs/{o}/leaveRequests/{id}`                | employee copies, type (name, code, paid), `from`, `to`, `halfDay` (NONE, FIRST, SECOND), `dates` (the working days it covers), `months`, `days`, `year`, `reason`, `status` (PENDING, APPROVED, REJECTED, CANCELLED), decision; since 2026-12-19 also `sandwich` (the days off the sandwich rule counted) and `policyId`                                                                                                                                  | as above                                       |
| `orgs/{o}/leavePolicies/{id}`                | `name`, `status` (ACTIVE, ARCHIVED), `versions` (each `from`: a month or null for the start, and `rules`: `types` (per leave type `annualQuota`, `accrual`, `carryForwardMax`, `encashable`; null fields: the type's own), `otherTypes`, `probationMonths`, `weeklyOffs` (null: the branch's), `saturdaysOff`, `late` (`allowed`, `every`), `shortLeave` (`maxMinutes`, `perMonth`), `sandwich`, `compOffDays`). The id `standard` is the Standard policy | anyone in the org                              |
| `orgs/{o}/config/leave` (more)               | `defaultPolicyId`, `jobTitles.{designationId}` (the policy a job title follows), `policyBefore` (what they were before a change: `{until, jobTitles, defaultPolicyId}`, the last 24 months with a change)                                                                                                                                                                                                                                                 | anyone in the org                              |
| `orgs/{o}/leavePolicyNames/n_{name}`         | `orgId`, `policyId`: keeps policy names unique (lower case)                                                                                                                                                                                                                                                                                                                                                                                               | functions only                                 |
| employee record                              | `leavePolicyId`: a policy HR picked for this person (null: their job title's); `leavePolicyBefore`: what they followed before a change, each entry `{until, leavePolicyId, designationId}` (the last 24 months with a change)                                                                                                                                                                                                                             | as the record                                  |
| `orgs/{o}/shortLeaves/{id}`                  | employee copies, `branchId`, `date`, `month`, `from` (HH:MM), `minutes`, `reason`, `status` (PENDING, APPROVED, REJECTED, CANCELLED), decision and cancel notes                                                                                                                                                                                                                                                                                           | attendance viewers at the branch; the employee |
| `orgs/{o}/compOffs/{employeeId}_{date}`      | employee copies, `branchId`, `date` (the day worked), `dayOff` (WEEKLY_OFF, HOLIDAY), `workedMinutes`, `days` (1 or 0.5), `expiresOn`, `reason`, `status` (PENDING, APPROVED, REJECTED, CANCELLED, EXPIRED), decision, `lapsedDays`                                                                                                                                                                                                                       | as above                                       |

**Rules** (`functions/src/hr/leaveRules.ts`, unit tested):

- The leave year is the calendar year. A request stays within one year and spans at most 45 calendar days.
- Leave days skip the employee's weekly offs and holidays at their branch. A half day is a single date counting 0.5.
- **Accrual:**
  - MONTHLY types credit a twelfth of the quota each month (1.25 days for 15 a year).
  - YEARLY types credit the quota once a year. Someone who joins that year gets a share for the months left,
    counting the joining month, rounded down to the half day.
  - MANUAL types (maternity, bereavement) are never credited automatically; HR grants days with an adjustment.
  - Types with `carryForwardMax` carry unused days from last year's balance, up to that many, when the year's first
    accrual runs. In the same transaction the carried days leave last year's balance (`carriedOut`, a CARRY_OUT
    ledger entry), so backdated leave or a negative adjustment in last year can't spend them again; unused days
    above the cap stay in last year. Later changes to last year do not change the carried amount.
  - Someone still joining (ONBOARDING) without a joining date is not credited until the date is set, so the yearly
    share is worked out from it. Staff already working without a joining date (records made from roles) are
    credited as before.
  - Every credit has a fixed ledger id (employee, type and month or year), so accrual can run any number of times.
    The daily job `scheduled-accrueLeave` (00:45 IST) credits the current month for every active organization, a
    couple of organizations and eight employees at a time; one that fails is logged and retried the next day, and
    the run logs a summary (`leave-accrual`). HR can run a past month with **Credit leave**. Employees of a branch
    where Leave is switched off (head office: the organization's switch; docs/MODULE_SWITCHES.md) are not credited; HR credits
    the months they missed with **Credit leave** once it is on again.
- **Types by branch:** a branch may offer only some of the organization's types (Settings → Leave types → **Branch
  by branch**; `leaveTypes-setBranch`, `hr.config` org-wide, a list of active types or `null` for **Use organisation
  setting**). Its staff can apply only for those (others are refused: "… isn't offered at this branch") and accrual
  credits only those. Head-office staff (no branch) use every type. Balances already credited stay.
- **On attendance** (`attendanceRules.evaluateDay`): a full day of leave is ON_LEAVE and payable if the leave is
  paid. A half day of leave is paid for half a day, and the other half counts if at least a half day was worked.
  Payable days in the month summary include paid leave; leave days and paid leave days are listed too.

**Flow**

- **Apply** (`leave-apply`): the employee applies for their own leave. A leave approver can also record leave for
  someone at their branch. Refused where Leave is switched off at the employee's own branch (docs/MODULE_SWITCHES.md
  §4), so no request waits where nobody may decide it.
  - Refused when the dates overlap a waiting or approved request, fall in a finalized month, or come before
    the joining date.
  - Refused when the balance does not cover the days, unless the type is unlimited.
  - The days are held as `pending` until a decision.
  - Leave recorded for someone else can be approved in the same step (`approve: true`; the **Approve it now** box
    in the dialog, unticked unless the person ticks it). Recording already needs `leave.approve` at the branch, so
    no permission is added. The request is written as APPROVED: the days are used at once (never held as pending),
    a TAKEN ledger entry is written, the days are marked on attendance, the employee gets one notice, and the
    audit log gets both `leave.apply` and `leave.approve`. Never for your own leave.
- **Decide** (`leave-decide`, `leave.approve` at the employee's branch, never your own):
  - Approving moves the days from pending to used, writes a TAKEN ledger entry, and marks each day on attendance.
  - Rejecting needs a reason and releases the days.
  - Several requests can be ticked and approved together (**Approve selected**): each is still its own command,
    a few at a time; a refused one stays on the list, ticked, with the reason. Nothing is ticked to begin with,
    and rejecting stays one at a time.
- **Cancel** (`leave-cancel`): the employee can cancel waiting leave, or approved leave that has not started. HR
  (`leave.adjust`) can cancel anyone else's leave outside a finalized month, with a note. Approved days return with
  a RETURNED entry, and attendance for those days is worked out again (future days without punches are removed).
- **Adjust** (`leave-adjust`, `leave.adjust`, reason required, never your own): adds or removes days, for opening
  balances and corrections. It cannot take a balance below zero.
- **Finalize** (§8) is refused while leave touching the month is waiting for a decision.
- **Also away then** (DECISIONS D44): approving goes through it, so nobody approves leave without seeing who else is
  away. A waiting request's **Approve** (on the Requests tab, and on the employee's Leave tab) opens a window, with
  Approve and Reject, that lists the others at the same branch on approved or waiting leave on any of its days, with
  their dates, type and status, marking those in the same department (`leave-alsoAway`, a query; `leave.approve` at the
  employee's branch); Approve there sends the decision. **Approve selected** first shows each chosen request's busiest
  day, and the warning on those over the share, before approving them together. It also counts the busiest of the
  request's days: how many would be away then, the requester included, out of the branch's working staff (onboarding,
  active, notice period and being offboarded: everyone not yet gone), and of their department when they have one. Above the **warning share** it warns ("N of M staff would be away on …"); the decision is still the
  approver's. The share is a setting, 25% as standard, under Settings → Leave types → **Warn when many are away**: the
  organization's, and a branch's own or "Use organisation setting" (`leave-setAwayWarning`, `hr.config`; stored in
  `config/leave` `awayWarnPercent` and `branches.{branchId}.awayWarnPercent`, audited `leaveType.awayWarning`).

**Leave policies** (`functions/src/hr/leavePolicies.ts`, `policyRules.ts`, `policyStore.ts`; module `leave`; D60)

- A policy names leave types with their own **yearly quota**, **accrual** (MONTHLY, YEARLY, AFTER_PROBATION: nothing
  during the policy's probation months from the joining date, then the share of the year left, then the quota each
  January; MANUAL), **carry-forward cap** and whether unused days may be **encashed** (a flag HR settles at exit;
  payroll does not pay it out). A blank number uses the leave type's own. **Other leave types** says whether the
  organization's types it doesn't name are offered too, on their own terms.
- Its **working week**: the weekdays off (or the branch's) and Saturdays of the month off as well (say the second and
  fourth). Someone with their own weekly offs (set with their shift) keeps those.
- Its rules: **late marks**, **short leave**, the **sandwich rule** and **comp-off** (below).
- **Who follows which:** each job title follows a policy (Settings → Staff settings → Leave policies → Job titles); one with
  none follows the organization's **default**; HR may pick another for one person (employee profile → Leave →
  **Change leave policy**, `leavePolicies-assign`, with a reason, never their own; audited `employee.leavePolicy`).
  Leave apply refuses a type the person's policy doesn't offer (`NOT_IN_POLICY`); accrual credits only those.
  Comp-off is never held back by a branch's own list of leave types: where the policy gives comp-off, it can be taken.
- **Changes never rewrite the past:** saving a policy in use (`leavePolicies-save`, `hr.config` organization-wide)
  adds a version from next month (`from`); a second change before then replaces the waiting one. Accrual, leave
  apply and finalize read the version of their month, so what was credited or finalized stays. Picking another
  policy for a person, for a job title or as the default, and changing someone's job title, applies **from next
  month**: what they followed this month is kept (`leavePolicyBefore` on the person, `policyBefore` in
  `config/leave`), so this month's accrual, leave, short leave and finalize keep the policy the month started with.
  The Leave tab shows the coming one ("From next month: …").
- **Archive** (`leavePolicies-archive`, with a reason) once no job title, nobody and not the default follows it
  (`POLICY_IN_USE`).
- **The Standard policy** is what StoryMaze did before policies: every leave type on its own terms, the branch's weekly
  offs, none of the newer rules. Until it is set up it applies as built into the code, so nothing changes on the day
  this ships. **Set up the Standard policy** (`leavePolicies-backfill`, HR, once per organization) saves it and makes
  it the default, so it can be seen and changed; safe to repeat (one already set up is left as it is).
- Audited `leavePolicy.create`, `leavePolicy.update`, `leavePolicy.archive`, `leavePolicy.jobTitle`,
  `leavePolicy.backfill`.

**Late marks** (D62): a policy may allow so many late marks a month; after them each further one (or every Nth: 1
means each) takes half a day's pay. Worked out when the month is **finalized** (`applyLateRule` in `attendance.ts`),
in date order; a day on leave or short leave is never marked late, and nor is a weekly off or holiday (even one
the person came in on). The day keeps `latePenalty` and `lateMark` (the
mark's number and how many are allowed), the summary `latePenaltyDays`, and payable days are lower by as much, so
payroll pays for them as before. The register shows ₹ on the day with the reason.

**Short leave** (`functions/src/hr/shortLeave.ts`; D62): permission to be away for part of one day, up to the
policy's minutes, so many times a month (waiting and approved count together; `SHORT_LEAVE_LIMIT`). Asked for by
the person or recorded by a leave approver (`leave-shortApply`, 15 minutes to 4 hours, `NO_SHORT_LEAVE` where the
policy has none); decided by a leave approver at the branch, never one's own (`leave-shortDecide`). Approved, it is
kept on the day: its minutes count as worked, and it excuses only its own window: one that starts by the shift's start
(and grace) lets the person arrive by its end, one that runs to the shift's end lets them leave from its start; one in
the middle of the day excuses neither. The person cancels
one waiting or not yet started, HR (`leave.adjust`) any outside a finalized month (`leave-shortCancel`, with the
reason; from the Leave page's Short leave tab, which lists the waiting ones and the approved ones of this month on). Audited
`leave.short*`; moves in `machines/hr.ts`.

**Sandwich rule** (D62): with it on, weekly offs and holidays between two full days of leave count as leave too,
when the request is made: inside the request, or next to another waiting or approved request on the other side
(within the same year, up to 14 days off in a row). The request lists them (`sandwich`), the days count against the
balance, and the days are marked on attendance (register: S). Half-day requests never sandwich.

**Comp-off** (`functions/src/hr/compOff.ts`; D63): someone who worked on their weekly off or a holiday (the day's
record: checked in and out, a full day's or half day's work) asks for it back (`leave-compOffRequest`; a leave
approver may ask for them), within the policy's days and only where it sets them (`NO_COMP_OFF`, `NOT_DAY_OFF`,
`NOT_WORKED`; one per day, `COMP_OFF_EXISTS`; not once it would already have expired, `COMP_OFF_LAPSED`). A leave approver at the branch approves (never their own; `leave-compOffDecide`): the day (or half)
is credited to the **Comp-off** leave type (`compoff`, a default type, paid) of the work date's year with a COMP_OFF
ledger entry. It is taken like any leave type, each day on or before the expiry of a comp-off not yet used: days waiting or
approved are matched, in date order, to the comp-offs that expire first (days HR added by hand never expire); a day
that finds none is refused (`COMP_OFF_EXPIRED`, naming it). It expires after the policy's days, at the latest on 31
December; the daily leave job (`scheduled-accrueLeave`) lapses what of it the same matching left unused (an EXPIRED
ledger entry) and audits it (`leave.compOffExpire`). The person may withdraw one still waiting (`leave-compOffCancel`).

**Screens**

- **Leave** (Operations → My team → Leave requests; Admin → Time & leave → Leave):
  - **Requests**: approve or reject, one or several.
  - **Away**: approved leave in a month, and who is on leave today.
  - **Short leave**: short leave waiting, approve or reject; the approved short leave of this month and later; and,
    for those with `leave.adjust` at the person's branch, **Cancel** on someone else's (waiting or approved) with the
    reason, which they are told (2026-12-20).
  - **Comp-off**: comp-offs waiting, approve or reject; and the comp-off days given and still to use, with when each
    expires.
  - **Balances**: everyone's days left for a year, record leave (and approve it in the same step), adjust, and
    **Credit leave**.
- **Leave** in My employment (`/me/leave`): balances, apply (only the types the person's policy offers), cancel, the
  ledger history, and where the policy allows them **Ask for short leave** and **Ask for a comp-off** with their lists.
- The employee profile's **Leave** tab: the person's leave policy (and **Change leave policy** for HR), balances,
  requests with decisions, the ledger, record and adjust.
- **Settings → Leave types**, and **Settings → Staff settings → Leave policies** (`/admin/settings/leave-policies`): the
  policies, the job titles and the default, **Set up the Standard policy**.
- The attendance board shows **On leave**. The dashboard reminds approvers of leave to decide.

**Known limits:**

- The sandwich rule is applied when leave is asked for. Cancelling one request doesn't give back the days off a later
  request next to it counted; cancel and apply again. Calendar changes made later don't recount leave already asked
  for either.
- Encashment is a flag on the policy: payroll doesn't pay it out. There is no negative balance; loss of pay is its
  own unlimited type.
- Picking another policy for a person or a job title applies at once to accruals not yet made and months not yet
  finalized (a change to a policy itself waits for next month).
- One approval step. Leave does not go to a reporting manager first.
- Changing a type applies to future credits and requests only; balances already credited stay.

## 10. Payroll (Phase 5)

| Path                                            | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Who reads it                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `orgs/{o}/payrollSettings/{YYYY-MM}`            | a version of the statutory settings from that month: `pf` (`enabled`, `employeeRate`, `employerRate`, `epsRate`, `wageCeiling`, `capAtCeiling`), `esi` (`enabled`, `employeeRate`, `employerRate`, `grossLimit`), `pt` (`enabled`, `slabs` of `{from, amount}`, `februaryAmount`), `ptStates` (the same for a state, by state code such as `MH`; docs/DECISIONS.md D31). Without any version the standard rates in code apply (PF 12% + 12% on wages up to ₹15,000, EPS 8.33%; ESI 0.75% + 3.25% up to ₹21,000 gross; PT ₹200 from ₹25,000) | anyone in the org                                          |
| `orgs/{o}/salaries/{employeeId}_{YYYY-MM}`      | a salary version from that month: `earnings` (`code`, `name`, monthly `amount`; BASIC required), `pf`, `esi`, `pt` (whether each applies), `monthlyGross`, `reason`                                                                                                                                                                                                                                                                                                                                                                         | salary viewers at the branch; the employee                 |
| `orgs/{o}/payrollInputs/{employeeId}_{month}`   | `tds`, `otherEarnings`, `otherDeductions` for the month                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | salary viewers at the branch                               |
| `orgs/{o}/payrollRuns/{month}_{branchId or HO}` | `status` (PREPARING while prepare runs, DRAFT, SUBMITTED, APPROVED), `stale`, `version` (bumped by every change that makes it stale), `prepareId`, `employees`, `totals`, `problems`, `settingsFrom`, `contributors` (who set the salaries and inputs it uses), who prepared, submitted and approved, `rejectNote`                                                                                                                                                                                                                          | salary viewers at the branch                               |
| `orgs/{o}/payslips/{employeeId}_{month}`        | employee details (designation, `panLast4`, `uanLast4`, masked bank), `days`, earned `earnings`, other earnings and deductions, PF, ESI, PT (and `ptState`, the state whose slabs it used), TDS, `gross`, `deductions`, `net`, employer PF and ESI, `prepareId`, `published`                                                                                                                                                                                                                                                                 | payslip viewers at the branch; the employee once published |

**Rules** (`functions/src/hr/payrollRules.ts`, unit tested; whole rupees):

- A version (settings or salary) applies from its month until a later version.
- **Earnings** are paid for payable days out of the days in the month (from the finalized attendance summary,
  including paid leave): the monthly gross times payable days over days in the month, rounded once to the rupee
  (half up), then split across the components in proportion to their monthly amounts so that they add up to that
  gross exactly (the rupee left by rounding goes to the component that lost most). Other earnings are paid as
  entered.
- **PF** is on earned BASIC plus DA, up to the wage ceiling when capped, rounded to the rupee (half up). The
  employer share splits into pension (EPS, on wages up to the ceiling) and EPF.
- **ESI** covers employees whose salary gross is within the limit. It is worked out on the earned gross and rounded
  up to the next rupee, as ESIC requires.
- Rates are percentages with at most two decimals (12, 0.75, 8.33); saving settings refuses more. The sums are done
  in whole numbers (no floating-point percentages, which put 8.33% of ₹15,000 a rupee short). Every rounding rule
  in StoryMaze, payroll and billing, is listed in one place: `functions/src/core/money.ts`.
- **PT** comes from the slab the month's gross reaches; some states set a different February amount. The slabs are
  those of the branch's state when the settings have slabs for that state (`ptStates`), otherwise the
  organization's (`pt`); head-office staff use the organization's. The branch's state is the one chosen in
  Organisation → Branches (`stateCode`), else the one its address names in full (branches saved before a state
  could be chosen; `branchState` in `core/states.ts`, which the Branch dialog and Payroll settings show too). Each
  payslip and run records the state used (`ptState`, null for the organization's). Changing a branch's state marks
  its draft runs stale, and is refused (`RUN_LOCKED`) while one of its runs waits for approval: approve it or send
  it back first (sent back, it is then stale and must be prepared again before it is submitted).
- **TDS** is entered each month. Payroll does not work out income tax. An approved run's TDS is a salary deduction
  (section 192) on Finance → TDS, deposited with its challans and filed in 24Q (docs/TDS.md §3).
- **Net pay** is gross minus PF, ESI, PT, TDS and other deductions. A negative net pay is a problem that stops
  the run.

**Flow**

- **Salary** (`salary-save`, `salary.edit`, reason required, never your own): a new version from a month. The audit
  log records the gross, not the breakup.
- **Settings** (`payrollSettings-save`, `salary.edit` org-wide): a new version from a month.
- A salary or settings version is refused if it would change a submitted or approved run (a month it reaches
  before the next version); such a month changes only through a later month (arrears). Draft runs it reaches
  (the employee's branch for a salary, every branch for settings) become stale.
- **TDS and extras** (`payroll-setInputs`, `payroll.run`, never your own): per employee per month. A prepared draft
  becomes stale and must be prepared again.
  - With nothing saved for the month yet, the dialog offers last month's TDS, marked as copied and not saved; it
    is kept only when the person saves. One-off earnings and deductions are never carried over, and the server
    carries nothing forward.
- **Prepare** (`payroll-prepare`, `payroll.run`):
  - Runs per branch and month, or for head office staff, and only once attendance for that month is finalized.
    Out-of-date attendance summaries (`stale`) are refused.
  - A transaction first moves the run to PREPARING under a fresh `prepareId` (refused while it is submitted or
    approved, or being prepared), so it can't be submitted or approved meanwhile. Payslips are written stamped with
    the `prepareId`; a last transaction makes the run a DRAFT. If inputs, salaries, settings or the attendance lock
    changed while it ran (`version` or `finalizeId` differ), the draft stays stale. A failed prepare leaves a
    stale draft; one that never finished is taken over after 15 minutes.
  - Writes one payslip per employee in the attendance summaries. A missing salary is listed as a problem.
  - Records as `contributors` whoever last saved the salary versions and inputs it uses.
  - Safe to repeat while the run is a draft.
- **Submit** (`payroll-submit`, `payroll.run`): only a draft that is up to date and has no problems.
- **Decide** (`payroll-decide`, `payroll.approve`):
  - Only someone who neither prepared nor submitted the run, and is not one of its contributors, can decide.
  - Approving publishes, in one transaction, the payslips of the run's last preparation (matching `prepareId`), so a
    run covers at most 450 people.
  - Sending back needs a reason and returns the run to draft.
- **Locked months:** while a run is submitted or approved, its month's attendance cannot be reopened and inputs,
  salaries and settings that reach it cannot change. Reopening attendance under a draft marks the draft stale.
- **Payslip PDF** (`payslips-download`; the organization's logo beside its name at the top and the line under it in
  its brand colour, when set: docs/CONFIGURATION.md §Branding; a logo that can't be fetched is left out, the PDF
  still comes): the employee's own once published, or anyone with `payslips.viewAll` at
  the branch, including drafts marked DRAFT. Opening someone else's is audited. Payslips keep only the last four
  characters of PAN and UAN; the PDF shows them in full only to the employee and to holders of
  `employees.privateData` (read from the private profile when it is rendered), and masked (`XXXXXX234F`) to others
  such as franchise owners.
- **Every payslip of a month together** (`payslips-downloadAll`, docs/DECISIONS.md D49): for holders of
  `payslips.viewAll` at the run's branch (head office's run: with every branch), once the run is **approved**
  (`RUN_NOT_APPROVED` before that, `NOT_FOUND` for a month with no run). Every published payslip of the run, a page
  each in name order, drawn by the same code as one payslip (`hr/payslipPdf.ts`, the fonts and logo embedded once),
  PAN and UAN in full only for holders of `employees.privateData`, as above. One PDF up to 8 MB; past that a zip of
  PDFs of 100 payslips each (`core/zip.ts`, named by the payslips each holds, e.g. `payslips-<branch>-<month>-1-100.pdf`),
  up to 20 MB in all (the answer travels as base64 and must stay under what a function may return); past that it
  is refused in plain words (`DOWNLOAD_TOO_LARGE`: download them one at a time). A query (it changes nothing), but
  audited each time as `payslip.downloadAll` on the run (the month, how many payslips, PDF or zip, whether personal
  numbers were in full), the details read with `payslips.viewAll` (D22).

**Screens**

- Admin → **Payroll**: month and branch, prepare, submit, approve or send back, totals, problems, a payslip per
  person with **TDS and extras**, **View** and **Download**.
  - **View** shows the payslip PDF in the console's file viewer (`shared/FileViewer.tsx`, the browser's own PDF
    viewer inside the page) with **Previous** and **Next** (or the arrow keys) through the run's payslips. Each
    payslip is fetched (one `payslips-download`, so one audit entry for someone else's) only once it has stayed on
    screen for a moment (300 ms): holding an arrow key or clicking Next quickly does not open the ones passed over.
    The viewer keeps **Download** and **Open in new tab**. **Download** on the row saves the PDF as before.
  - **Export** (Excel or CSV), for people with `payslips.viewAll` there (the ones who see every payslip): the run's
    salary register, a row per payslip (payable days, each earning component in its own column, other earnings,
    gross, PF, ESI, PT, TDS, other deductions, total deductions, net pay, cost to employer, problems) and a bold
    total row. Named `salary-register-<month>-<branch>-<date>`.
  - **Download all payslips** beside Export (same people): the PDF (or zip) above, saved under its name, with how
    many payslips it holds. Before the month is approved the button is disabled with "Only once the month is
    approved" beside it.
  - **No bank transfer file:** the console only ever holds the last four digits of an account number (the full one
    comes from the audited one-person _Show_), so it has nothing to build one from.
- The employee profile's **Salary** tab: salary versions, **New salary**, and payslips (View and Download).
- **My payslips** in My employment (`/me/payslips`): View (stepping through one's own months) and Download.
- **Settings → Payroll settings**.
- The dashboard reminds approvers of runs to approve.

**Known limits:**

- An approved run is final. Corrections go into a later month as other earnings or deductions (arrears,
  recoveries).
- There is no income tax computation, Form 16, PF/ESI challan files, or bank transfer file yet (the register export
  has no bank details, see Screens).
- Salary components are fixed monthly amounts. There are no formulas (such as HRA as 40% of basic), no overtime,
  and no loans.
- PT by state goes by the branch's state, not where each employee lives or works on a given day.

## 11. Self-service, dashboards and notifications (Phase 6)

**In-app notifications** (`users/{uid}/notifications/{id}`: `orgId`, `kind`, `title`, `body`, `link`, `read`,
`at`, `expireAt`):

- Functions write a notification (`functions/src/core/notify.ts`) when someone else acts on something of yours:
  - **Leave:** approved, rejected, cancelled, or recorded for you (one notice when it is recorded and approved in
    the same step).
  - **Attendance:** a correction decided, or a day adjusted.
  - **Documents:** verified, or rejected with the reason.
  - **Payroll:** a run you prepared or submitted is approved or sent back. Each employee is also told their payslip
    is ready when a run is approved (sent after the approval commits).
- Nothing is sent for your own actions, or to employees without an account.
- **Never twice:** a notice's id comes from what caused it (the action's `requestId`, or for a job what it reports
  on, such as a branch and a day), the recipient and the kind. Work that runs again (a retried call, the step after
  an approval finished by the maintenance job, a scheduled job) writes the same notice instead of a second one, and
  its WhatsApp copy (`staff_<id>` in the outbox) is never queued twice; nor is its email (`staff_<id>` in the email
  outbox).
- **Which channels:** each kind belongs to a notification of the one list (`core/notifyRegistry.ts`, docs/EMAIL.md
  §2). In the app and the WhatsApp copy are on as before; an organization, or a branch, can switch either off, and
  switch on an **email** copy (leave decided and payslip ready have one; off until chosen) under Master Control →
  Notifications.
- **Rules:** the owner reads their notifications and may only change `read` to true. Functions write them.
- **Retention:** `expireAt` is 90 days out. A Firestore TTL policy on `notifications.expireAt` (deployed from
  `firebase/firestore.indexes.json`) deletes old ones.
- **Screen:** the header **bell** shows the unread count and the latest 30 notifications. Opening one marks it
  read; **Mark all read** clears the count.

**My profile** (My employment, `/me`; also in the account menu), for any staff member with an employee record:

- Their job details and today's check-in.
- This month's attendance, leave left this year, and the latest payslip (with its PDF), each linking to its page.
- **My documents**: status of the required documents, and uploads for self-upload types.
- **Checklist**: while joining or leaving, the open onboarding or offboarding checklist (read-only; HR ticks it).
- My attendance, My leave and My payslips stay as pages, reached from here.

**Admin → People → Overview** (`employees.view`; everything is limited to the viewer's branches):

- **Headcount:** active, joining, leaving, joined this month, left this month.
- **Today:** checked in, on leave, not in yet.
- **Waiting on you:** leave, corrections, documents and payroll runs you can decide, never your own.
- **Breakdowns:** active staff by branch and by department, and approved leave days this month by type.
- **Payroll:** the last approved month's gross, net and cost to company. Only salary viewers see this.
- If a part cannot be loaded, the rest stays on screen with a note and a retry.

**Known limits:**

- Approvers are not notified of new requests; the dashboard and Overview list what is waiting.
- Notifications are in-app only: no email, SMS or push yet.
- The Overview reads employee and attendance lists in the browser, which suits organizations of up to a few
  thousand staff.

## 12. Offer letters

| Path                            | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Who reads it                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `orgs/{o}/offerLetters/{id}`    | `number` (`OL/{employee ID}/{year}/{n}`), the terms (`designation`, `department`, `employmentType`, `joiningDate`, `annualCtc` in whole rupees, `probationMonths`, `noticeDays`, `acceptBy`, `reportingTo`, `terms`), `workLocation`, `signatoryName/Title`, `status` (RELEASED, SUPERSEDED, WITHDRAWN), `documentId`, who released or withdrew it, and copies of the employee's name, code, uid (`employeeUid`, brought up to date when an account is linked to the record later) and branch; offers released from 2026-12-18 also `acceptance` (`status` WAITING, ACCEPTED or DECLINED, and once answered `by` EMPLOYEE or CANDIDATE, `uid`, `name`, `at`, `ip`, `forwardedFor`, `userAgent`, `reason` for a decline; none on offers released before, which are not answered online) and `joiningLink` (the SHA-256 `digest` of the latest link's code, `madeAt`, `madeBy`, `madeByEmail`; never the code) | `offers.release` at the employee's branch (head-office staff: all branches); the employee |
| the employee's `documents/{id}` | the released PDF, type **Offer letter** (`offer-letter-issued`), status VERIFIED, `offerId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | as any employee document (§7)                                                             |

**Who:** `offers.release` is held by HR Admin, Branch Owner and Senior Librarian (at their own branches; a head-office
employee needs all branches). **Nobody releases, previews or withdraws their own offer letter**, whatever their role:
a branch manager's own letter comes from HR or another manager at the branch. The check is on the server, by account
(or by email for a record not yet linked to an account).

**Flow**

- **Prepare:** Admin → People → **Offer letters**, or Operations → My team → **Offer letters** (_New offer letter_,
  pick the employee), or the employee profile's **Offer letter** tab. The form starts from the employee record:
  position, department, employment type, reporting manager and joining date. The releaser adds the annual cost to company,
  probation, notice period, the date to accept by (today up to the joining date) and any other terms.
- **Preview** (`offers-preview`, a query): the PDF exactly as it would be released, marked PREVIEW. Nothing is stored.
- **Release** (`offers-release`): numbers the letter, generates the PDF (`functions/src/hr/letterPdf.ts`, A4, worded by the offer template in force, §13,
  letterhead with the organization's logo if it has one (Master Control → Branding, docs/CONFIGURATION.md §Branding) and the organization and branch address, signed by the releaser's name and job title) and stores it
  privately (`hr/{orgId}/{employeeId}/{id}.pdf`, under a new random id) before the transaction, then in one
  transaction (which checks the letter's content is still what the PDF says, else asks to try again, and deletes the
  file if it does not commit):
  - files it in the employee's documents as a verified **Offer letter** (the letter and the document are created
    with that id, never over existing ones), so it shows under **My documents** in My employment at once;
  - marks any earlier released letter, and its document, as replaced (a document HR has already removed stays
    removed);
  - notifies the employee (`offer.released`) and writes an `employee.offer.release` audit entry.
- **Open** (`offers-open`): the letter for releasers at the branch or the employee, audited. The employee can also
  open it from My documents (`documents-open`).
- **Withdraw** (`offers-withdraw`, with a reason): the offer becomes WITHDRAWN, its document is removed (kept for the
  record; if HR removed it already, that removal and its reason stand), and the employee is told. A letter's moves
  are declared in `functions/src/machines/hr.ts` ([STATE_MACHINES.md](STATE_MACHINES.md#letter-letter)).
- Offers go to employees in draft, onboarding or active. A signed paper copy may still be uploaded under **Signed
  offer letter**, which ticks the onboarding item "Offer letter signed" (as accepting online does, below).

**Answering online** (DECISIONS D41): a released offer waits for an answer (`acceptance.status` WAITING, from release).
An offer released before answers were taken online has no `acceptance`: it is not answered online (`offers-respond`
and `offers-joiningLink` refuse with `OFFER_NOT_ONLINE`), its employee, who may have joined long ago, sees no "Your
offer letter" card for it, and HR settles it as before (a signed copy). The person **accepts** ("I accept") or **declines** with a reason,
on or before the date to accept by, in one of two ways:

- **Signed in** (their employee record is linked to their account): **My profile → Your offer letter** (and Complete
  my profile while joining, §14) shows the latest released offer, _Read the letter_, **I accept** and **Decline**
  (`offers-respond`). Only the person it is for may answer, whatever their role; anyone else is told it isn't found.
  A letter keeps the account its employee had when it was released (`employeeUid`, which the rules, the card and
  `offers-open` go by), so linking an account to the record later (`employees-linkAccount`, granting roles to someone
  found by email, or the staff backfill) brings that employee's letters up to date in the same transaction: a letter
  released before the person signed up becomes theirs to read and answer.
- **Without a sign-in yet**, through a **joining link**: on the offer letters list or the employee's Offer letter tab,
  _Joining link_ (`offers-joiningLink`, `offers.release` at the employee's branch, never for your own) makes a link
  to the website's offer page (`storymaze.in/offer?o=…&l=…&c=…`) for HR to copy and send. Its code is 32 random
  bytes; only its SHA-256 digest is kept on the letter, so the link is shown once, and making a new one stops the one
  before (audited `employee.offer.link`). It is a query, so the code is never kept with a stored result. The page
  (docs/SITE.md) shows the letter's terms and its PDF and takes the answer (`GET`/`POST /api/offer`, hourly limits
  of 30 tries per visitor and 600 for everyone together, docs/API.md §Limits). A wrong or old link, a letter
  replaced or withdrawn, a closed organization, or HR documents switched off at the letter's branch all say only
  "This offer link is not available". Once the letter is answered or its date has passed the link is used up: it
  says only that ("This offer has already been accepted", "The date to accept this offer has passed…"), never the
  terms or the PDF again.

Either way, in one transaction the server checks the letter is still a released offer, still waiting (else
`OFFER_ANSWERED`: "already accepted/declined") and not past its date (`OFFER_LAPSED`), then records the answer on the
letter with who (`EMPLOYEE` and their uid, or `CANDIDATE` through the link), the time, and where the answer came
from: the browser (user agent), the address the request named first (`ip`) and the whole chain of addresses it came
through (`forwardedFor`, its last six). The first address is the caller's own word and can be made up; the entries
on the right of the chain are added by Google's servers and can't be, so the chain is what is kept as evidence. That
record and its audit entry (`employee.offer.accept` / `employee.offer.decline`, with the same) are the acceptance
stamp. An acceptance while joining
(ONBOARDING) also ticks the checklist item "Offer letter signed". Two answers at once give one; the other is told it
was already answered. After the commit, those who may release offers at the employee's branch are told
(`offer.accepted` / `offer.declined`, once per answer). The answer shows under the letter's
status on the offer letters list and the employee's Offer letter tab: _Waiting for an answer_, or _Accepted_ /
_Declined_, by whom, how and when, and why. The moves are declared in `functions/src/machines/hr.ts`
([STATE_MACHINES.md](STATE_MACHINES.md#offer-acceptance-offeracceptance)): WAITING → ACCEPTED or DECLINED, nothing after. A
declined offer stays RELEASED until HR withdraws or replaces it; a new letter starts waiting again.

**Known limits:** standard PDF fonts cover English (Latin) text only: other scripts print as "?". The salary break-up
is not part of the letter. The wording comes from letter templates (§13). The acceptance is kept on the letter and in
the audit log; the PDF itself is not stamped again. An answer can't be changed online: HR withdraws or replaces the
letter.

## 13. Letter templates and other letters

| Path                            | Contents                                                                                                                                                                            | Who reads it                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `orgs/{o}/letterTemplates/{id}` | `name`, `kind` (OFFER, APPOINTMENT, CUSTOM), `branchId` (null = all branches), `subject`, `body`, `acceptance`, `status` (DRAFT, PUBLISHED, ARCHIVED), who changed and published it | anyone in the org (wording only); written by functions          |
| `orgs/{o}/offerLetters/{id}`    | every issued letter, now with `kind`, `templateId`, `templateName` and `subject` (older records without `kind` are offers)                                                          | `offers.release` or `letters.issue` at the branch; the employee |

**Templates** (Settings → **Letter templates**, `hr.config`: head office, HR, franchise owner):

- **Kinds:** _Offer letter_ and _Appointment letter_ have built-in wording (`BUILT_IN` in
  `functions/src/hr/letterTemplates.ts`); _Custom letters_ (experience, relieving, confirmation…) are new templates.
- **Per branch:** a template applies to all branches or to one. For offer and appointment letters the wording used is
  the employee's branch's published template, else the one for all branches, else the built-in wording. A custom
  template for one branch can only be issued to that branch's staff.
- **Draft → published:** new templates are drafts and are never used. _Publish_ makes one live; an offer or
  appointment template replaces (archives) the one published for the same branch or for all branches. Editing a
  published template changes letters issued from then on; letters already issued keep their PDF. _Archive_ stops
  using a template. _Customize_ starts a draft from the built-in wording; _Copy for a branch_ starts a branch draft.
- **Preview** (`letterTemplates-preview`) shows the draft as a PDF with sample values.
- **Text:** one paragraph per line. `# Heading`, `- bullet`, and `* Label: value` (a row of facts, left out when a
  placeholder in it is empty). A line made only of empty placeholders (e.g. `{{terms}}`) is left out.
- **Placeholders:** `{{name}}`, `{{firstName}}`, `{{employeeId}}`, `{{designation}}`, `{{department}}`,
  `{{employmentType}}`, `{{workLocation}}`, `{{joiningDate}}`, `{{exitDate}}`, `{{ctc}}`, `{{ctcWords}}`,
  `{{probationMonths}}`, `{{noticeDays}}`, `{{acceptBy}}`, `{{reportingTo}}`, `{{terms}}`, `{{date}}`, `{{org}}`,
  `{{signatory}}`, `{{signatoryTitle}}`. Unknown placeholders are refused when saving. A letter is refused when its
  text (outside facts rows) needs a value that is missing, e.g. an experience letter using `{{exitDate}}` for someone
  without a last working day.
- Every letter has the letterhead, reference number and date, the employee's name and ID, the subject, the text, a
  signature block with the issuer's name and job title, and (if ticked) an acceptance block.

**Issuing** (`letters-issue`, `letters-preview`; `letters.issue`: HR, franchise owner, branch manager at their
branches; never to yourself): the employee profile's **Letters** tab or the **Letters** page → _Issue letter_, choose
_Appointment letter_ or a published custom letter. The form asks only for the values the template uses; blanks come
from the employee record (position, department, manager, joining date). Letters go to employees past draft.
The list shows every published custom letter (a branch's own marked with the branch name). Once an employee is
chosen, letters published for other branches are named in a note rather than offered; offer-type templates are
used by _Release offer_, not here. The PDF is generated and stored before the transaction, as for offers (§12).

- Numbers: `OL/…` offers, `AL/…` appointment letters, `LT/…` custom letters (`{prefix}/{employee ID}/{year}/{n}`).
- Filed in the employee's documents as verified: _Appointment letter_ (`appointment-letter`), or for a custom letter
  a document type named after the template (`letter-{templateId}`). A new letter replaces the earlier one of the same
  kind (and template).
- Open and withdraw work as for offers (`offers-open`, `offers-withdraw`), with `letters.issue` for non-offer letters.

## 14. Self-onboarding

Staff fill in their own HR details and documents instead of HR typing them in.

- **My employment → Complete my profile** (`/me/complete-profile`) shows a progress bar and the list still to do, then:
  - **My details:** date of birth, gender, blood group, personal phone and email, current and permanent address
    ("same as current"), emergency contact, PAN, UAN and ESI number. Mandatory ones are marked _(required)_. Saving
    calls `employees-setPrivate` on their own record.
  - **Salary bank account:** added once by the employee (`employees-setBank`; the IFSC fills the bank name). After
    that only HR can change it, so a taken-over sign-in can't redirect salary (`BANK_ON_FILE`). The page shows it
    masked.
  - **Documents:** the required documents they may upload (document types marked _required_ and _employee can
    upload_). A document counts once uploaded (awaiting verification or verified); a rejected or expired one must be
    uploaded again, with HR's reason shown.
- **Who:** anyone with a StoryMaze sign-in linked to an employee record that is DRAFT, ONBOARDING, ACTIVE or
  NOTICE_PERIOD. People edit only their own record (`uid` = the caller, not offboarded); HR permissions still apply
  for everyone else. The audit entry records `self: true`.
- **Profile picture:** added, changed or removed by the person (Complete my profile, My profile) or by HR who may
  edit employees (the employee profile), with `employees-setPhoto`. The browser shrinks the photo to 480 px JPEG
  first; the server accepts JPEG, PNG or WebP up to 1 MB (checked by its bytes), stores it at
  `employee-photos/{orgId}/{employeeId}/{random}.{ext}` (uploaded before the transaction, deleted if the change
  does not commit) behind a download-token URL, deletes the old file after the change, and
  ticks _Photo collected_ while joining. Photos show on the employee profile, My profile and the People list
  (initials when there is none).
- **Mandatory details:** HR chooses them under **Settings → Jobs → Self-onboarding** (`hr-setSelfOnboarding`,
  `hr.config`; stored in `config/hr.selfOnboardingFields`). Default: date of birth, gender, personal phone, both
  addresses, emergency contact (name and phone), PAN, Aadhaar number, bank account and profile picture. Since
  2026-12-24 the ID, bank and pay details (Aadhaar, PAN, bank account, UAN, ESI) follow Master Control → Staff details
  instead (§20), and this list no longer offers them.
- **Reminders until complete:** in every staff view:
  - a banner on every page ("Your profile is incomplete: N mandatory items missing · Complete now");
  - a pop-up listing what is missing, at sign-in and again **every 4 hours** (_Remind me later_ snoozes it for 4
    hours; per person and organization, on that device);
  - a _Needs attention_ item on the dashboard and a card on My profile.
    All of them disappear as soon as the last item is done.
    The console reads the person's own record and what is missing once and shares it (`OnboardingProvider` in the
    shell): the banner, the pop-up, the menu count, the dashboard item, My profile and Complete my profile all show
    that one answer. It is read again at once when the person saves or uploads something, when the tab comes back
    into view after 5 minutes, and every 10 minutes while it stays in view, so a document HR rejected or a newly
    mandatory detail shows within about 10 minutes. A read behind the page keeps what is on screen, and on Complete
    my profile what is being typed (the form takes up saved details only when they really changed).
- **Offer letter:** while joining (draft or onboarding), a released offer waiting for an answer is the first item,
  **Accept your offer letter** (with the date to answer by), and the page shows the offer to read and answer (§12).
  It is done once accepted. A declined offer, or one whose date has passed, is not an item: HR settles it. Accepting
  reads the status again at once, like any save.
- **Checklist:** while joining, saving a PAN ticks _PAN recorded_, an emergency contact ticks _Emergency contact
  recorded_, and adding the bank account ticks _Bank account recorded_; verifying documents ticks theirs as before.
  HR can untick them.

## 15. Reporting lines

Each employee may have a manager (**Reports to** on the employee's Job details; `managerId`). D64.

- **No loops.** Nobody reports to themselves, and walking up from the chosen manager must never come back to the
  person: `employees-update` refuses a manager who reports to this person directly or through others
  (`MANAGER_LOOP`, with the manager's name). An offboarded manager can't be chosen.
- **Org chart** (**Staff → Employees → Org chart**, `/admin/org-chart`, `employees.view`): who reports to whom, per branch (or
  head office, or all the branches the viewer may see) and department, as a tree from each person whose manager is
  not among those shown. Built from the employee records the viewer may read; printable (the menu, filters and
  buttons don't print).
- **Requests go to the manager first.** With the setting on (below), a leave request, short leave, comp-off,
  attendance correction, or an expense a member of staff raises for themselves (kind EXPENSE, docs/EXPENSES.md; a
  vendor's bill is not the person's own request and goes to the approvers as before) from someone with a manager is
  kept with that manager first (`line` on the request: the
  manager, when it opens to everyone, when the manager is reminded). Until then only the manager (and a Super Admin)
  decides it; others who may approve it are refused with `WITH_MANAGER` ("This request is
  with …, who decides it first. It comes to you if it isn't decided by …"). After the hours it opens to everyone who
  holds the approving permission at the person's branch, as before reporting lines. The approval screens show whose
  turn it is while it is with the manager (_Waiting for you until …_, _With … until …_), and show the decision
  buttons to the manager and to Super Admins. When the manager has lost the right meanwhile (below), the server lets
  the others decide at once, but the screens can't see that and show their buttons once the hours pass. An expense
  still with the manager is left out of the others' _Waiting for your decision_ list until then.
- **Approving still needs the permission.** The manager decides only if they hold the approving permission
  (`leave.approve`, `corrections.approve`, `expenses.approve`) where the request is decided, like anyone: the
  person's branch (for an expense, its branch; above the branch's limit, every branch). The line only says who goes
  first.
  When the request is made, a manager who can't decide it (no sign-in, not working here, no permission at the branch,
  past their last working day, or the person themselves) gives it no line: it is open to everyone at once. If the
  manager loses that access later (their sign-in ends after their last day, for one), the request opens to everyone
  straight away.
- **Fixed when made.** The line is worked out when the request is made and kept on it, so a later change of manager
  or setting doesn't move requests already waiting. Who may decide is worked out from the time, not from a flag: a
  request whose hours have passed is open even if the hourly job hasn't run yet.
- **Notices.** The manager is told when a request comes to them (`approval.waiting`), reminded the given hours before
  it moves on (`approval.reminder`), and those who may approve at the branch are told when it opens to them
  (`approval.escalated`). The hourly job `staffHourly` (`runApprovalLine` in `functions/src/hr/approvalLine.ts`)
  sends the reminder and the escalation, each once; it skips a kind whose module (Leave, Attendance, Expenses) is off.
  An expense's manager is told with `expense.submitted` instead of `approval.waiting`.
- **Setting** (**Settings → Reporting lines and notice**, `hr-setApprovalLine`, `hr.config`; `config/hr.approvalLine`):
  on or off (off until HR switches it on, so nothing changes by itself), the hours the manager has (1 to 168,
  standard 24) and the hours before that the reminder comes (0 for none, up to 72 and fewer than the hours the
  manager has; standard 4).

## 16. Resignations

People hand in their resignation from their own login; HR agrees the last working day and runs the exit. D65.

- **Hand in** (**Me → Resignation**, `/me/resignation`, `resignations-submit`): someone whose record is ACTIVE gives
  the reason and the last working day they propose (from today to a year ahead). The page shows their notice period
  and the day it ends. Their record keeps `resignationId` and `resignationStatus`. One open resignation at a time
  (`RESIGNATION_OPEN`); someone serving notice or not working here is refused (`NOT_RESIGNABLE`).
- **Notice period per job title** (**Settings → Reporting lines and notice**, `hr-setNoticePeriods`, `hr.config`;
  `config/hr.noticePeriods`): the organization's days (standard 30, 0 to 180) and other days for some job titles.
  The days are fixed on the resignation when it is handed in (`noticeDays`, `noticeEndDate` = today + days).
- **Withdraw** (`resignations-withdraw`): the person, while HR has not accepted it. After acceptance, only HR can
  undo it, with the lifecycle's _Withdraw resignation_ step, which closes the accepted resignation too.
- **Accept** (**Staff → Employees → Resignations**, `/admin/resignations`, `resignations-accept`): someone with
  `employees.lifecycle` at the person's current branch, never for themselves. They agree the proposed day or another;
  another day needs the reason (`changeReason`), and a day before the notice period ends is marked **shortened** and
  needs the reason too, even when it is the day the person proposed.
  The person starts serving notice (ACTIVE → NOTICE_PERIOD, with the agreed day as `noticeEndDate`), as the
  lifecycle's _Resign_ step did. While a resignation waits for HR, _Resign_ and _Start offboarding_ on the employee
  are refused: accept it on Resignations first.
- **Exit checklist** (`resignations-checkItem`, `employees.lifecycle` at the branch, never one's own): work handed
  over; documents returned and letters issued; final settlement worked out (ticking it needs a note of what is paid
  or recovered); and, while the asset register is On at a branch, **assets of the organisation returned**
  (2026-12-20, D85; `hr/resignations.ts`, what someone holds asked of `core/assetHolders.ts`, the same reading as the
  register's own `assets-held`, so HR never imports the assets module). Accepting the resignation lists what the person holds then (`held`); with nothing held the item
  is ticked by StoryMaze. Handing out or taking back an asset (`assets-handOut`, `assets-return`) updates it in the
  same transaction: ticked once nothing is held, opened again when something new is handed to them. HR ticks it while
  something is still held only by saying why (`waiver`: WRITE_OFF or RECOVER_LATER, with a note of at least three
  characters; else `ASSETS_HELD` or `INVALID_INPUT`), audited with what was held, and _Complete offboarding_ then
  goes ahead with the assets still recorded against them. A written-off asset is then disposed of from the asset
  register without taking it back (docs/BRANCH_OPS.md §4); one to be recovered later is taken back when it comes. With the register Off everywhere the item is not added,
  and one already there no longer holds the offboarding.
  _Complete offboarding_ is refused while a required item is open (`CHECKLIST_OPEN`).
- **After the last day.** The day after the agreed last working day the hourly job (`runResignations`) starts the
  person's offboarding (NOTICE_PERIOD → OFFBOARDING, with the organization's offboarding checklist, `exitDate` = the
  last day), ends their sign-in in the organization (membership REVOKED with no roles, audited as `staff.revoke`, the
  claims synced) and tells HR. From then on they are not at work: nobody punches them in (at the desk or a kiosk) or
  records leave, short leave, comp-offs or corrections for them after the exit date (`NOT_WORKING`; the same for
  anyone offboarding whose exit date has passed), and they are no longer anyone's manager for new requests. HR
  completes the offboarding once the checklists are done, which makes the record inactive.
- **Moves with the person.** When HR changes the person's branch (`employees-update`), their resignation's
  `branchId` moves in the same transaction, so it is listed, seen and accepted at the branch they work at now.
- **Refuse** (2026-12-24, D145; `resignations-refuse`, `employees.lifecycle` at the person's branch, never one's
  own): HR does not accept it, with the reason (at least three characters) the person reads on **Me → Resignation**
  and in their notice (`resignation.refused`). SUBMITTED → REFUSED; the person stays at work
  (`resignationStatus: REFUSED`) and may hand in another later. Refusing and accepting at the same moment: one
  decides it, the other is refused (`INVALID_TRANSITION`). Audited as `resignation.refuse`.
- **Change the last day after accepting** (2026-12-24, D145; `resignations-change`, the same right, never one's own):
  earlier (an early release, as soon as today) or later (up to a year ahead), always with the reason. Only while the
  person is serving notice (`INVALID_STATE` otherwise) and to another day than the agreed one. The resignation keeps
  every change (`changes`: from, to, reason, early, who, when) and `shortened` again; the person's `noticeEndDate`
  moves in the same transaction and their history says so; the hourly job then starts the offboarding the day after
  the new day. The person and their manager are told (`resignation.changed`). Audited as `resignation.change`.
- **A deduction at exit** (2026-12-24, D146; `payroll-exitDeduction`, `salary.edit` at the person's branch, never
  one's own): for someone serving notice or offboarding, HR records an amount in whole rupees and what it is for
  (Master Control → Staff details lists the kinds: notice period not served, salary advance not repaid, asset not
  returned, other) with a reason. It is kept apart from the employee record (`orgs/{o}/exitDeductions/{employeeId}`,
  read only with `salary.view`), and goes into the payroll of the month of their exit date (or last working day) as
  one more deduction with its name. A draft run of that month is marked out of date (prepared again, and whoever set
  the deduction is among those who may not approve it); once the run is submitted or approved it is refused
  (`RUN_LOCKED`). Amount 0 takes it off. It is taken in one month only, the one it records (`month`): a last day
  moved to another month (`resignations-change`, or _Start offboarding_ with an exit date in another month) takes it
  along in the same transaction and marks the draft runs of both months out of date; one moved into a month whose
  payroll is waiting for approval or approved is refused (`RUN_LOCKED`); one already in such a payroll stays there,
  taken once (review 2026-12-24: it was otherwise taken in both months). Nothing is taken while the person has
  neither an exit date nor a last working day (a withdrawn resignation). Audited as `payroll.exitDeduction` (details
  for `salary.view`). Shown on the lifecycle tab of the profile.
- **States** (`resignationMachine`, docs/STATE_MACHINES.md): SUBMITTED → ACCEPTED → COMPLETED (offboarding
  started); SUBMITTED or ACCEPTED → WITHDRAWN; SUBMITTED → REFUSED; ACCEPTED → ACCEPTED (the last day changed).
- **Who sees them.** Those with `employees.view` at the person's branch; the manager the person reported to when
  they handed it in (`managerUid`), without it; and the person (Firestore rules, `firebase/rules-src`). Only
  `employees.lifecycle` holders at the branch accept it and tick its checklist.
- **Notices:** handed in and withdrawn → the manager and `employees.lifecycle` holders at the branch
  (`resignation.submitted`, `resignation.withdrawn`); accepted → the person and their manager
  (`resignation.accepted`); refused → the person (`resignation.refused`); last day changed → the person and their
  manager (`resignation.changed`); last day passed → HR and the manager (`resignation.ended`).

## 17. Staff ID cards

(2026-12-24, D142; `functions/src/hr/idCards.ts`, `apps/web/src/admin/people/IdCards.tsx`.)

- **A record per card** (`orgs/{o}/idCards/{c}`): the card number from the organization's ID card series
  (`core/numbering.ts`, `IDC-00001`, never reused), the person, their branch, their issue number (first card,
  second…), why it was issued (first card, lost, damaged, details changed), who issued it and when, and its state.
  The employee record keeps a copy of the working card (`card`: number, issue number, when and by whom) and how many
  they have had (`cardCount`). The code on the card's QR is the person's `cardCode` (§8) while the card is issued.
  Someone given a kiosk code before cards had numbers keeps it: their first numbered card carries it.
- **States** (`idCardMachine`, docs/STATE_MACHINES.md): ISSUED → REPLACED or CANCELLED. Both are final.
- **Actions** (`idcards.manage` at the person's branch: HR, the branch owner and the senior librarian; records
  without a branch need it at all branches):
  - `idCards-issue`: to people chosen, or to everyone at work at a branch who has none (up to 100 at once). Only
    people at work get a card; someone who already has one keeps it. One `idCard.issue` audit line each.
  - `idCards-replace`: lost, damaged or details changed, with an optional note. The old card is REPLACED and a new
    one with a new number and a new code is issued in the same transaction (`idCard.replace`). Only for someone at
    work (`NOT_WORKING`: cancel instead).
  - `idCards-cancel`: they left, it was lost and no new one is wanted, or another reason (a note then). The card is
    CANCELLED and the code removed, whatever the person's status (`idCard.cancel`). A leaver whose kiosk code came
    before numbered cards has it removed the same way (`cardId: null`).
  - Both name the card they act on: if it changed meanwhile (someone else replaced it) they are refused with
    `CARD_CHANGED`; with no working card, `NO_CARD`.
  - `idCards-list` (a branch's people at work with their cards, counts, and the leavers who still hold a working
    code), `idCards-history` (a person's cards) and `idCards-scan` (what a scanner phone shows for a staff card:
    works, replaced, cancelled, left or unknown; for anyone who may use the Scan screen at the branch).
- **A cancelled or replaced card stops working at once**: its code is no longer anyone's, so kiosks refuse it
  (`CARD_UNKNOWN`; their offline roster drops it at its next refresh) and scanner phones say it no longer works.
  `functions/test/emulator/hrIdCards.test.ts` proves both.
- **ID cards tab** (People → Employees → ID cards, `/admin/id-cards`; for `idcards.manage`): a branch's tiles (people
  at work, with a card, without one, without a photo), filters (without a card, with one, no photo) and a search;
  **Issue cards to everyone without one**; printing on **A4 sheets** (ten a page with lines to cut along) or on a
  **card printer** (CR80, one card a page the size of the card), for the people chosen or all listed, issuing first
  to those without a card. Each row has _Issue card_ or a menu with the card, _Replace card_, _Card history_ and
  _Cancel card_. A warning lists **people who have left but still hold a card that works**, each with one-click
  _Cancel card_. The ID cards used to be on Organisation → Devices, whose old section now links here.

## 18. Joining links

(2026-12-24, D144; `functions/src/hr/joining.ts`, `functions/src/hr/joiningPublic.ts`, the website's `/join` page in
`apps/site/join`, `apps/web/src/admin/people/JoiningLink.tsx`.)

A new joiner who has no StoryMaze sign-in (a rider, a helper) fills in their own details on a link HR sends them,
without signing in. Nothing reaches the employee record until HR has looked at it and accepted it.

- **Send** (profile → Identity → **Joining link**, `employees-joiningSend`; `employees.privateData` and
  `employees.edit` at the person's branch, as for every joining-link action: accepting writes details, files documents
  and replaces the photo, which only `employees.edit` does elsewhere, so HR may and Finance may not; never one's own
  record): for someone in DRAFT, ONBOARDING or ACTIVE. HR ticks the ways: email to the address
  on the record, WhatsApp to the mobile on it (the `joining_link` notice, queued after the commit with the link sealed
  on the queued message), or neither and copies the link (`employees-joiningLink`, a query; each copy is audited as
  `employee.joining.copy`). A new link stops the one before. Refused while a form sent back waits for HR
  (`JOINING_WAITING`). Two sends at once leave one working link.
- **The link**: `https://storymaze.in/join?o=…&l=…&c=…`. The code is a keyed digest of the link's id with the
  functions' key (`core/secrets.ts`), worked out again whenever it is needed and never stored, so nobody who reads the
  database can make one. It works for the days set in Master Control → Staff details (7 as standard, 1 to 30), to the
  end of its last day in India (23:59 IST, the date the message, the page and the People list show), and only until
  the form is sent. HR can stop it (`employees-joiningRevoke`). An unknown, wrong, stopped, used or
  expired link all answer the same "not available" (404).
- **What it asks** (fixed when sent, from Master Control → Staff details at the person's branch): the personal
  details (date of birth, gender, blood group, personal email and mobile, current and permanent address) and the
  emergency contact; the ID, bank and pay details switched on (Aadhaar, PAN, UAN, ESI number, bank account), each
  needed or optional; and the documents the branch asks for (photo, Aadhaar card, PAN card, address proof, bank proof,
  education), each needed or optional.
- **The website's `/api/join`** (`handleJoinPublic`): `GET` returns the form and the person's first name and marks the
  link OPENED; `POST action=upload` takes one file of a kind the link asks for (a photo: JPEG, PNG or WebP up to
  1 MB; a document: PDF, JPEG or PNG up to 5 MB, checked by its first bytes, not its name; the page first makes a
  picture from a phone smaller, as a JPEG of at most 800 pixels a side for the photo and 2200 for a document, and
  sends the original only when it can't and it fits), kept in the file register
  (`joiningFile`: `joining/{orgId}/{linkId}/{file}`); a new upload of a kind replaces the earlier one. `POST
action=submit` checks what is needed, seals the numbers (`core/secrets.ts`) in a document no client reads
  (`joiningLinks/{l}/private/values`), marks the link SUBMITTED (used up), records `employee.joining.submit` and tells
  HR at the branch (`joining.submitted`). Every try counts against hourly limits (60 per visitor, 1,200 for
  everyone; 429 past them, D21). Answers are `no-store` and send no referrer.
- **Review** (`employees-joiningReview`, `employees-joiningFile`): HR sees the personal details in full, the numbers
  by their last four only, and opens each file (recorded like opening a document).
- **Accept** (`employees-joiningAccept`): in one transaction the details go onto the private profile (only fields the
  joiner filled in; a blank keeps what is on file), the numbers into the places `setPrivate` and `setBank` keep them,
  the photo becomes the profile photo and each document an HR document waiting for verification (PENDING). The sealed
  values and the upload records go in the same transaction, the joiner's files after the commit (the copies stay). Audited as `employee.joining.accept` (details for
  `employees.privateData`). Only for someone in DRAFT, ONBOARDING or ACTIVE: the form of someone leaving or gone can
  only be sent back (their record stays as it was, as with `employees-update`).
- **Send back** (`employees-joiningReturn`, with a note of at least three characters): nothing is applied; the
  values and files are deleted; HR can send a new link. Audited as `employee.joining.return`. Accepting and sending
  back at the same moment: one decides it.
- **States** (`joiningLinkMachine`, docs/STATE_MACHINES.md): SENT → OPENED → SUBMITTED → ACCEPTED or RETURNED; SENT or
  OPENED → REVOKED or EXPIRED. The employee record keeps the current link's state (`joiningLink`: linkId, status,
  expiresOn), which the **People list** shows under the status (Sent, Opened, Details to check, Accepted, Expired).
- **What was uploaded goes once the link closes**: on accepting or sending back, on stopping it, when a new link
  replaces it (whatever state the old one was in) and when it expires. A link past its last day is recorded as
  EXPIRED and its files and sealed values deleted when the joiner opens it again, and in any case by the hourly
  `staffHourly` job (`expireLinks`: every link SENT, OPENED or EXPIRED past its last day whose uploads are still kept,
  `filesCleared == false`, across organisations, whatever the People switch: it only deletes). A form waiting for HR
  (SUBMITTED) keeps its files until HR decides.
- **Deleting a mistaken record** removes its links, their sealed values and their files too (`hr/delete.ts`).

## 19. Overview, headcount and review data

(2026-12-24, D147; `functions/src/hr/headcount.ts`, `apps/web/src/admin/people/PeopleOverview.tsx`,
`apps/web/src/admin/people/ReviewData.tsx`.)

- **Joiners and leavers by month** are kept in a summary per branch (`orgs/{o}/headcount/{branchId}`, head office as
  `head-office`; `months: { 'YYYY-MM': { joined, left } }`), read with `employees.view` at the branch (head office
  with every branch). The actions keep it up to date in their own transaction: _Mark as joined_ adds a joiner in the
  month of the joining date, _Start offboarding_ (by HR or the hourly job after a resignation's last day) a leaver in
  the month of the exit date. No screen scans the employees for it.
- **Count past months** (`employees-countHeadcount`, `employees.edit` with every branch): counts the last 24 months
  again from the records, for an organisation whose people came before the summary or after a record was corrected
  by hand. A summary of a branch with nobody counted is removed. Audited as `employee.headcount.count`.
- **Overview tab** (Employees → Overview): the stages (Joining, Working, Leaving, Left) with their counts, each a link
  into the People list filtered to it; headcount by job title; joiners and leavers over the last 12 months (from the
  summaries) with the **Count past months** button; and how many joining links are out or waiting for HR.
- **Org chart**: each person's photo (or their initials) beside their name.
- **Review data** (Employees → Review data, `/admin/people-review`; `employees.edit` with every branch): one table of
  every branch's staff at work or joining, flagging an email or a mobile that is on more than one record, and ones
  that look made up (a test, none or example address, digits only before the @; a mobile of fewer than ten digits,
  one digit repeated, or a run like 1234567890). _Only flagged_ narrows the table. **Edit** corrects the email and
  mobile in place through `employees-update`, everything else as it is (the email of someone with a sign-in is
  changed under Users, not here).

## 20. Staff details settings

(2026-12-24, D144, D146; Master Control → **Staff details**, `/admin/settings/staff`, the `staff` section of
`core/control.ts`; changed with `hr.config`, which counts only with every branch.)

- **ID, bank and pay details** (`idDetails`): Aadhaar, PAN, bank account, UAN and ESI number, each _Needed_,
  _Optional_ or _Not collected_ (standard: Aadhaar, PAN and bank needed; UAN and ESI optional). Joining links ask for
  what is collected and refuse a form without a needed one. For these five details this setting decides alone
  (review 2026-12-24; the self-onboarding list under Job titles & checklists keeps the personal details): a needed one
  is on Complete my profile's checklist and the missing-details list (Aadhaar, PAN and the bank account; the bank
  account only for someone on payroll), and is marked needed there, on HR's forms and on the profile; one not collected
  is left off the joining link, the profile, Complete my profile and HR's forms unless something is on file already
  (the bank account then isn't on the missing-details list either).
- **Joining documents** (`joiningDocuments`, a branch may have its own): photo, Aadhaar card, PAN card, address
  proof, bank proof and education, each needed, optional or not asked (standard: photo and Aadhaar card needed, the
  rest optional).
- **How long a joining link works** (`joiningLinkDays`, 1 to 30, standard 7).
- **Kinds of deduction at exit** (`exitDeductionKinds`, a list staff can add to and switch off): notice period not
  served, salary advance not repaid, asset not returned, other.
