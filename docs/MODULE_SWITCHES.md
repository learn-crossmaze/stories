# Stories — Module switches (Master control → Modules)

Parts of Stories can be switched **On**, **Coming soon** or **Off** for an organization, and set differently for one
of its branches, so an organization uses only what it needs and a new part can be tried at one branch first. A Super
Admin sets them on **Master control → Modules**; Branch Owners (who hold `config.manage`) see the same page read-only.

- Server: `functions/src/core/modules.ts` (the list, how states combine, which module each action belongs to, the
  refusal), `functions/src/organization/modules.ts` (`modules-set`), `functions/src/core/router.ts` (the check).
- Web: `apps/web/src/data/modules.ts` (reads the switches, mirrors how they combine), `apps/web/src/admin/nav.ts`
  (menu), `apps/web/src/admin/guards.tsx` (`ModuleGate`), `apps/web/src/admin/control/Modules.tsx` (the page).
- The web's copy of the list, `apps/web/src/generated/modules.ts`, is written by `npm run gen:switches`
  (`npm run switches:check` in CI fails while it is out of date), as the error reasons are.

## 1. The modules

| Key | Name | What it covers | In the member app |
|---|---|---|---|
| `desk` | Desk and lending | Issuing, returning and exchanging books at the desk; loans declared lost (`circulation-*`). | — |
| `reservations` | Reservations | Reserving titles (staff and members), copies held for members (`reservations-*`, `me-reserve`, `me-cancelReservation`). | yes |
| `transfers` | Transfers between branches | Sending and receiving copies (`transfers-*`). | — |
| `deliveries` | Home delivery | Deliveries and pickups, riders and couriers, members' requests (`deliveries-*` and the member actions). | yes |
| `onlinePayments` | Online payments | Razorpay links and UPI QR codes, members paying in the app, the branch gateway settings (`payments-createRequest`/`checkRequest`/`cancelRequest`, `me-pay`, `me-checkPayment`, `branches-setPaymentGateway`/`testPaymentGateway`). | yes |
| `whatsapp` | WhatsApp messages | Messages to members and staff, and their settings (`whatsapp-*`). While it is off nothing is sent. | — |
| `website` | Website | The console's Website and Enquiries sections (`site-*`). | — |
| `people` | People (employees) | Employee records, private and bank details, designations, onboarding and offboarding (`employees-*`, `designations-*`, `hr-*`). | — |
| `attendance` | Attendance | Check-in and out, shifts and holidays, corrections, finalizing months (`attendance-*`, `shifts-*`, `holidays-*`). | — |
| `leave` | Leave | Leave types, applying and approving, balances, the monthly credit (`leave-*`, `leaveTypes-*`). | — |
| `payroll` | Payroll | Salaries, payroll settings, runs, payslips (`payroll-*`, `payrollSettings-save`, `salary-save`, `payslips-download`). | — |
| `hrDocuments` | HR documents and letters | Employees' documents and their checks, offer letters, letters and templates (`documents-*`, `documentTypes-*`, `offers-*`, `letters-*`, `letterTemplates-*`). | — |
| `insights` | Overviews and reports *(new: Off until switched on)* | Branches side by side on the Dashboard, branch targets, the members, lending and catalogue overviews, the monthly branch report (`insights-*`; docs/INSIGHTS.md). | — |
| `dailySummary` | Daily summary *(new: Off until switched on)* | The 10 am summary for each staff member, putting it off, "Got it" and who has read it (`summary-*`; docs/INSIGHTS.md §6). | — |
| `feedback` | Feedback and QR posters *(new: Off until switched on)* | Feedback forms for chosen branches, their results and export, and the printable QR posters (`feedback-*`, `me-feedback`, `me-feedbackAnswer`, and the website's feedback page, `/api/feedback`; docs/FEEDBACK.md). | yes |
| `reviews` | Weekly branch reviews *(new: Off until switched on)* | One review per branch per week: the week's figures, agenda, minutes and action points carried over until done (`reviews-*`; docs/REVIEWS.md). | — |
| `training` | Training hub | Slide decks built from the Help guides, each person's progress through them, and a branch's progress for those who see its staff (`training-*`; docs/HELP.md). On from the start (D33). Help itself is core. | — |

Everything else is **core** and always on: the organization and its branches, staff access and roles, Master control,
members and plans, subscriptions and counter payments, deposits, the catalogue and copies, the audit log, the
platform's own actions, and a member's own account (`me-overview`, joining, subscribing).

**Every action belongs to a module or to core**, declared where the domain lists its actions:
`export const routes = { ...inModule('desk', { 'circulation-issue': … }), ...inModule('core', { … }) }`. A unit test
(`functions/test/unit/modules.test.ts`) fails for an action with none, and pins which action prefixes go to which
module, so moving an action between modules is a decision someone reads.

### Adding a module later

Planned next: enquiries, cash book, expenses, purchasing, assets, tasks.

1. Add it to `MODULES` in `functions/src/core/modules.ts` with `isNew: true`, then `npm run gen:switches`.
2. Declare its actions with `inModule('<key>', { … })` in its domain's `index.ts`, and add its prefixes to the
   pinned map in `functions/test/unit/modules.test.ts`.
3. Give its menu items `module: '<key>'` (`apps/web/src/admin/nav.ts`; a group can carry it for all its items).
4. A scheduled job for it checks `jobGate('<key>')` for each organization and branch it works on.
5. Its Help guide carries `module: '<key>'` (`apps/web/src/help/guides/`, docs/HELP.md), so the guide and its slide
   deck are hidden where the module is not On; a guide with no module may not cover its pages (a test fails).

**Defaults:** with nothing stored, every module that was there when the switches came in is **On**. A module marked
`isNew` (today `insights`, `dailySummary`, `feedback` and `reviews`, docs/DECISIONS.md D32, D34) is **Off on the live project** until a Super
Admin switches it on, and On in the emulators so it can be tried out. A later module that changes nothing anyone
relies on may leave `isNew` out and be On from the start (`training`, D33). Removing `isNew` later
does not change an organization that has a state stored for it.

## 2. How the states combine

Stored in **`orgs/{orgId}/config/modules`**:

```
{ states:   { deliveries: 'OFF', payroll: 'COMING_SOON' },     // the organization's; a module left out: standard
  branches: { <branchId>: { deliveries: 'ON' } },              // a branch's own; a module left out: follows the organization
  updatedAt, updatedBy }
```

A module's state **at a branch** is the branch's own state, else the organization's, else the standard state. Its
state **for the organization** (a call about no branch) is the organization's, else the standard. Unknown modules or
states (written by a newer build) are ignored. The organization's staff and Super Admins read the document through
the rules (`orgs/{o}/config/{k}`: `inOrg`); only `modules-set` writes it.

**On**: in use. **Coming soon**: listed in the menu, greyed out with a "Coming soon" badge, and refused like Off (with
"… is coming soon. It can't be used yet."). **Off**: hidden, and refused. Switching a module off **keeps everything
recorded in it**; switching it on again brings it all back.

## 3. Setting them (`modules-set`)

`modules-set { orgId, branchId: id | null, states: { <module>: 'ON' | 'COMING_SOON' | 'OFF' | null } }` — Super Admin
only (`FORBIDDEN` for everyone else, Owners included). `branchId: null` sets the organization's states; a branch id
sets that branch's (the branch must exist). `null` clears a state: the organization's module goes back to its
standard state, the branch follows the organization again. Only the modules that change are written (a merge, so
switches a newer build stored are kept) and the answer lists them (`{ changed }`); nothing changed, nothing is written
or logged. Each change is in the audit log as **`config.modules`** (entity `config`/`modules`, the branch, before and
after of the changed modules; details readable by every auditor of that branch).

## 4. Where the switches are enforced

**The router** (`core/router.ts`) checks the action's module before its handler runs, for `api` and the older
routers alike. A call to a module that isn't On is refused with **`failed-precondition`/`MODULE_OFF`** and a plain
message naming the module ("Home delivery is switched off at this branch.", "… for this organization.", "Payroll is
coming soon. It can't be used yet."). Not signed in is refused first (`UNAUTHENTICATED`), as before. Which branch a
call is about:

- the branch(es) the input names (`branchId`, `fromBranchId`, `toBranchId`, `homeBranchId`): each must be On;
- else the record it names (a delivery, transfer, reservation, loan, subscription, payment request, employee, leave
  request, correction, offer letter, letter template), read only when the module is not the same at every branch:
  the record's branch (both branches of a transfer); a record with no branch (head office) follows the organization;
- else (a call about the whole organization: settings, lists across branches, a person's own records) the module
  must be On for the organization **or at one of its branches**, so a module tried at one branch can be used there.
- Website actions that name no organization follow the head office's switch (the corporate organization).

Each instance keeps an organization's switches for **30 seconds** (`MODULES_CACHE_MS`); `modules-set` forgets the
instance's copy at once, so a change reaches every caller within a minute. If the switches can't be read, the call
is refused as `BUSY` (retryable): never let through unchecked.

**Scheduled jobs** skip records where their module is not On (`jobGate`, read once per run):

| Job | Module | While not On |
|---|---|---|
| Reserved copies lapsing (`expireHolds`) | reservations | holds at that branch wait; they lapse on the first run after it is on again |
| Documents expiring (`expireDocuments`) | hrDocuments | documents keep their status until it is on |
| Monthly leave credit (`accrueAll`) | leave | employees of that branch (head office: the organization's switch) get no credit; HR credits a missed month by hand (`leave-accrue`) once it is on |
| WhatsApp sending (outbox) and the failure alerts | whatsapp | a queued message is dropped, not sent later (a reminder sent days late would mislead); no alerts for that branch |
| The morning's daily summaries (`dailySummaries`) | dailySummary | an organization where it is On nowhere is skipped; someone whose branches all have it off gets none (a summary already written is no longer shown) |

**Not switched:** the nightly payments check (`paymentsNightly`) keeps checking payments already taken and refunds
under way while Online payments is off, so no money is left unrecorded.

**The staff console** reads the switches when it opens (and again after a change on the Modules page) and follows the
state **at the branch chosen in the top bar** (the organization's for someone with no branch):

- the menu leaves out a page whose module is Off and shows one Coming soon greyed out with its badge (not a link);
  a group with nothing left is not shown;
- Quick find, the Dashboard (its list, figures, quick actions and check-in card) and the menu counts leave out what
  belongs to a module that isn't On, and don't read it;
- Master control → All settings leaves out the areas of such a module, and is itself left out of the menu when none
  of the areas the person may change is left;
- a page of such a module, opened by its address, says "… is switched off" or "… is coming soon" instead.

**The member app** gets the member features that are On at the member's home branch from `me-overview`
(`branch.modules`): with Reservations off, reserving, the reservation counts and held books are not shown; with Home
delivery off, `branch.delivery.enabled` is false and the delivery section is hidden; with Online payments off,
`branch.onlinePayments` is false and members are told to pay at the branch.

**Known limits:** a button for a switched-off module on a page of another module (for example a payment link button
on a member's page with Online payments off) still shows; using it is refused with the plain message. Firestore reads
the console makes directly are not switched (the data is kept and the rules still decide who reads it).
