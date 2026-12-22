# StoryMaze — Module switches (Master control → Modules)

Parts of StoryMaze can be switched **On**, **Upcoming**, **Coming soon** or **Off** for an organization, and set
differently for one of its branches, so an organization uses only what it needs and a new part can be tried at one branch first. A Super
Admin sets them on **Master control → Modules**; Branch Owners (who hold `config.manage`) see the same page read-only.

- Server: `functions/src/core/modules.ts` (the list, how states combine, which module each action belongs to, the
  refusal), `functions/src/organization/modules.ts` (`modules-set`), `functions/src/core/router.ts` (the check).
- Web: `apps/web/src/data/modules.ts` (reads the switches, mirrors how they combine), `apps/web/src/admin/nav.ts`
  (menu), `apps/web/src/admin/guards.tsx` (`ModuleGate`), `apps/web/src/admin/control/Modules.tsx` (the page).
- The web's copy of the list, `apps/web/src/generated/modules.ts`, is written by `npm run gen:switches`
  (`npm run switches:check` in CI fails while it is out of date), as the error reasons are.

## 1. The modules

| Key              | Name                                                           | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | In the member app |
| ---------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `desk`           | Desk and lending                                               | Issuing, returning and exchanging books at the desk; loans declared lost (`circulation-*`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —                 |
| `reservations`   | Reservations                                                   | Reserving titles (staff and members), copies held for members (`reservations-*`, `me-reserve`, `me-cancelReservation`).                                                                                                                                                                                                                                                                                                                                                                                                                                                               | yes               |
| `transfers`      | Transfers between branches                                     | Sending and receiving copies (`transfers-*`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                 |
| `deliveries`     | Home delivery                                                  | Deliveries and pickups, riders and couriers, members' requests (`deliveries-*` and the member actions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | yes               |
| `onlinePayments` | Online payments                                                | Razorpay links and UPI QR codes, members paying in the app, the branch gateway settings (`payments-createRequest`/`checkRequest`/`cancelRequest`, `me-pay`, `me-checkPayment`, `branches-setPaymentGateway`/`testPaymentGateway`).                                                                                                                                                                                                                                                                                                                                                    | yes               |
| `whatsapp`       | WhatsApp messages                                              | Messages to members and staff, and their settings (`whatsapp-*`). While it is off nothing is sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | —                 |
| `email`          | Email messages                                                 | Emails to members and staff (receipts, renewals, leave, payslips), once a Super Admin has set email up (docs/EMAIL.md). New (`isNew`): Off on the live project until switched on. It has no actions of its own: Settings → Platform → Email and → Notifications are core, so email can be set up and chosen before it is switched on; while it is off nothing is sent.                                                                                                                                                                                                                | —                 |
| `website`        | Website                                                        | The console's Website and Enquiries sections (`site-*`). Head office's alone (`headOffice`): one switch, on head office's list for the whole organization (§2).                                                                                                                                                                                                                                                                                                                                                                                                                       | —                 |
| `people`         | People (employees)                                             | Employee records, private and bank details, designations, onboarding and offboarding (`employees-*`, `designations-*`, `hr-*`).                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —                 |
| `attendance`     | Attendance                                                     | Check-in and out (only inside the branch's area where that is on), field days, shifts and holidays, corrections and the limits on them, the Exceptions list, the register, finalizing months, each branch's own calendar (`attendance-*`, `shifts-*`, `holidays-*`).                                                                                                                                                                                                                                                                                                                  | —                 |
| `leave`          | Leave                                                          | Leave types and policies, applying and approving, short leave and comp-offs, balances, the monthly credit and comp-off expiry (`leave-*`, `leaveTypes-*`, `leavePolicies-*`).                                                                                                                                                                                                                                                                                                                                                                                                         | —                 |
| `payroll`        | Payroll                                                        | Salaries, payroll settings, runs, payslips (`payroll-*`, `payrollSettings-save`, `salary-save`, `payslips-download`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | —                 |
| `hrDocuments`    | HR documents and letters                                       | Employees' documents and their checks, offer letters and their answers, letters and templates (`documents-*`, `documentTypes-*`, `offers-*`, `letters-*`, `letterTemplates-*`; the website's offer page, `/api/offer`, at the letter's branch).                                                                                                                                                                                                                                                                                                                                       | —                 |
| `insights`       | Overviews and reports _(new: Off until switched on)_           | Branches side by side on the Dashboard, branch targets, the members, lending and catalogue overviews, the monthly branch report (`insights-*`; docs/INSIGHTS.md).                                                                                                                                                                                                                                                                                                                                                                                                                     | —                 |
| `dailySummary`   | Daily summary _(new: Off until switched on)_                   | The 10 am summary for each staff member, putting it off, "Got it" and who has read it (`summary-*`; docs/INSIGHTS.md §6).                                                                                                                                                                                                                                                                                                                                                                                                                                                             | —                 |
| `enquiries`      | Enquiries _(new: Off until switched on)_                       | People who may join, per branch: follow-ups and the day's list, making them members, the overview per source and per member of staff, the website's membership enquiries made into enquiries, members' refer-a-friend links and rewards, and Facebook and Instagram lead forms (`enquiries-*`, `me-referral`, the website's referral page `/api/refer`, and Meta's webhook; docs/ENQUIRIES.md). Its hourly job (reminders, lead retries) skips a branch where it is not On.                                                                                                           | yes               |
| `feedback`       | Feedback and QR posters _(new: Off until switched on)_         | Feedback forms for chosen branches, their results and export, and the printable QR posters (`feedback-*`, `me-feedback`, `me-feedbackAnswer`, and the website's feedback page, `/api/feedback`; docs/FEEDBACK.md).                                                                                                                                                                                                                                                                                                                                                                    | yes               |
| `reviews`        | Weekly branch reviews _(new: Off until switched on)_           | One review per branch per week: the week's figures, agenda, minutes and action points carried over until done (`reviews-*`; docs/REVIEWS.md).                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                 |
| `birthdays`      | Birthdays _(new: Off until switched on)_                       | Members' (children's too) and staff birthdays at a branch today, this week and this month, the Dashboard card, and the daily birthday wishes (`birthdayWishes`, each channel off until chosen under Notifications; docs/LIBRARY.md §Members, D45, D46). It has no actions of its own: the lists are reads.                                                                                                                                                                                                                                                                            | —                 |
| `missingDetails` | Records missing details _(new: Off until switched on)_         | Members and employees at a branch missing a detail the organization needs, the Dashboard counts, and which member details are needed (`records-setNeeds`; docs/LIBRARY.md §Members, D45). Filling in a branch's older records (`records-index`) is core: both pages and the Dashboard ask for it; the morning job `birthdayWishes` fills in every place where this module or Birthdays is on.                                                                                                                                                                                         | —                 |
| `kiosk`          | Check-in kiosks _(new: Off until switched on)_                 | A tablet at the branch door where staff check in and out with their PIN or staff card, the Kiosks page, staff PINs and card codes (`kiosk-*`, and the kiosk's own calls, `/api/kiosk`, at the kiosk's branch; docs/HRMS.md §8, D57). A check-in there also needs Attendance On at the person's own branch.                                                                                                                                                                                                                                                                            | —                 |
| `cashbook`       | Cash book _(new: Off until switched on)_                       | Each branch's cash: cash payments taken at the counter entered by themselves, other cash in and out with a reason, petty cash with receipts, handovers to the accountant, closing the day with the count, corrections and the cash reports (`cash-*`; docs/CASHBOOK.md). While it is off at a branch, cash payments are still taken there but not entered, and expenses can't be paid from petty cash.                                                                                                                                                                                | —                 |
| `expenses`       | Bills and expenses _(new: Off until switched on)_              | Expenses and vendor bills raised at a branch with the bill attached, approval by amount, paying from petty cash or by bank, the bills due with their morning reminder (which skips a branch where it is not On), the monthly reports and Expense settings (`expenses-*`; docs/EXPENSES.md).                                                                                                                                                                                                                                                                                           | —                 |
| `purchasing`     | Purchasing _(new: Off until switched on)_                      | Vendors, purchase orders approved by amount and sent to the vendor, receiving books against an order (Receive books offers no order where it is off, and refuses a delivery naming one), other items received, vendor bills checked against what came, the reports and Purchasing settings (`vendors-*`, `purchasing-*`; docs/PURCHASING.md).                                                                                                                                                                                                                                         | —                 |
| `invoices`       | GST invoices _(new: Off until switched on)_                    | Tax invoices for members' payments and credit notes for their refunds, numbered without gaps per financial year once the GST details are entered, Settings → Finance settings → GST invoices and the monthly GST summary (`invoices-*`; docs/INVOICES.md). While it is off at a branch, or no GSTIN applies there, its payments get receipts only; receipts themselves are core billing. Shown in the member area too (a member's invoices).                                                                                                                                          | —                 |
| `discounts`      | Member discounts _(new: Off until switched on)_                | The fixed list of member discounts, giving one when a plan is sold, a second person approving one above the limit before the payment, the reports (`discounts-*`; docs/INVOICES.md §6). While it is off at the member's branch, a sale naming a discount is refused and the sale dialog offers none.                                                                                                                                                                                                                                                                                  | —                 |
| `hiring`         | Hiring _(new: Off until switched on)_                          | Job openings at each branch, applications from the website's job form or added by staff with their private CVs, the stages from new to joined, interviews with each interviewer's notes and rating (My interviews), making the offer (the offer letter itself is People's) and marking them joined (`hiring-*`; docs/HIRING.md).                                                                                                                                                                                                                                                      | —                 |
| `upkeep`         | Upkeep tasks _(new: Off until switched on)_                    | Problems at each branch reported with photos, given to staff or an outside handyman with a due date, marked done with a photo, signed off or reopened, their cost and the overdue reminder each morning (`upkeep-*`; docs/BRANCH_OPS.md §1). Raising the bill as an expense also needs Bills and expenses On.                                                                                                                                                                                                                                                                         | —                 |
| `checklists`     | Branch checklists _(new: Off until switched on)_               | Checklists (opening, closing, monthly safety, the organization's own), each branch's schedules, filling them in on duty with ticks, notes and photos, late and missed ones on a list and the Dashboard, the history (`checklists-*`; docs/BRANCH_OPS.md §2).                                                                                                                                                                                                                                                                                                                          | —                 |
| `circulars`      | Policy circulars _(new: Off until switched on)_                | Circulars published to chosen branches, roles and departments with an acknowledge-by date, staff acknowledging them after signing in (My circulars), reminders and the report, new versions acknowledged again (`circulars-*`; docs/BRANCH_OPS.md §3). One switch for the whole organization (`orgWide`, below): no branch has its own state.                                                                                                                                                                                                                                         | —                 |
| `assets`         | Asset register _(new: Off until switched on)_                  | Each branch's assets with their tag, purchase, warranty and AMC and documents, handing out and taking back, moves, repairs and disposal, the reminder before a warranty or AMC ends, the report, My assets, and the exit check (`assets-*`; docs/BRANCH_OPS.md §4). While it is off at the employee's branch, completing an exit does not ask about assets.                                                                                                                                                                                                                           | —                 |
| `imports`        | Import from an old system _(new: Off until switched on)_       | Members (with their family members), active plans, deposits held and books on loan brought in from Excel or CSV files: a template for each kind, a check of every row that changes nothing, the import in batches by a job, rolling an import back (`imports-*`; docs/IMPORT.md). While it is off, its job leaves the organization's imports where they are.                                                                                                                                                                                                                          | —                 |
| `deliveryMaps`   | Delivery maps _(new: Off until switched on)_                   | Google Maps in home delivery, once a Super Admin has saved a key (Settings → Platform → Maps): address search in the booking forms, a checked location for each booking, the fee by road distance from the branch, and the rider's run in route order (`deliveries-searchAddress`, `deliveries-placeAddress`, `deliveries-planRun`, `me-searchAddress`, `me-placeAddress`; docs/DELIVERY.md §8). Where it is off, addresses are typed as before, the branch's flat fee applies and the run is put in nearest-next order. The handover code is part of Home delivery, not this module. | yes               |
| `partners`       | Partner tie-ups _(new: Off until switched on)_                 | Schools, companies and housing societies with terms for their members, members linked by code or by staff, renewal reminders and lapses (`partners-*`; docs/PARTNERS.md). Where it is off at a branch, joining asks for no code and a sale there gets no partner terms; its morning job skips the partners there.                                                                                                                                                                                                                                                                     | —                 |
| `memberLetters`  | Member letters and certificates _(new: Off until switched on)_ | Templates, issuing letters and certificates to members one at a time or in bulk, the numbered register, withdrawing one, the member app's download (`memberLetters-*`, `me-letters`, `me-letterPdf`; docs/MEMBER_LETTERS.md). The website's check of a document already issued keeps answering.                                                                                                                                                                                                                                                                                       | yes               |
| `albums`         | Event photo albums _(new: Off until switched on)_              | Albums of a branch's events: photos made smaller in the browser, members tagged, the check of who said no to photos, publishing to the branch's members or chosen plans, taking back, deleting, members' answers about photos, and archiving old albums by the nightly job, which skips a branch where it is not On (`albums-*`, `me-albums`, `me-album`, `me-photoConsent`; docs/ALBUMS.md, D76, D77).                                                                                                                                                                               | yes               |
| `stock`          | Stock _(new: Off until switched on)_                           | Items besides books with SKU, price and GST rate; each branch's stock and every move (received, sent to a branch, used, sold, written off, counted), low levels and the hourly low-stock notice, which skips a branch where it is not On (`stock-*`; docs/STOCK.md, D78). The shop uses its items and stock.                                                                                                                                                                                                                                                                          | —                 |
| `shop`           | Members' shop _(new: Off until switched on)_                   | Members ordering and paying online, selling at the counter, getting orders ready, adding them to a home delivery, handing over, cancelling and refunds, and its 15-minute job, which finishes open orders even where the shop is Off (lapsed holds given back, deliveries followed, refunds marked; D81) (`shop-*`, `me-shopItems`, `me-shopOrders`, `me-shopOrder`, `me-shopPay`, `me-shopCheck`, `me-shopCancel`; docs/SHOP.md, D79, D80, D81). Needs Stock On too.                                                                                                                 | yes               |
| `incidents`      | Incident register _(new: Off until switched on)_               | Incidents at a branch, the people involved, follow-up actions, photos and files, restricted incidents, closing with an outcome, the report per branch and kind (`incidents-*`; docs/INCIDENTS.md).                                                                                                                                                                                                                                                                                                                                                                                    | —                 |
| `vault`          | Passwords _(new: Off until switched on)_                       | A branch's passwords, sealed, each shown to the roles and people chosen for it and every showing recorded (`vault-*`; docs/VAULT.md). While it is off nobody can have a password shown.                                                                                                                                                                                                                                                                                                                                                                                               | —                 |
| `printkit`       | Print and brand kit _(new: Off until switched on)_             | Head office's print-ready files for the branches, downloads and items filled in with a branch's details (`printkit-*`; docs/PRINT_KIT.md). Head office's alone (`headOffice`), like the website (§2).                                                                                                                                                                                                                                                                                                                                                                                 | —                 |
| `training`       | Training hub                                                   | Slide decks built from the Help guides, each person's progress through them, and a branch's progress for those who see its staff (`training-*`; docs/HELP.md). On from the start (D38). Help itself is core.                                                                                                                                                                                                                                                                                                                                                                          | —                 |

Everything else is **core** and always on: the organization and its branches, staff access and roles, Master control,
members and plans, subscriptions and counter payments, deposits, the catalogue and copies, the audit log, the
platform's own actions, and a member's own account (`me-overview`, joining, subscribing).

**Every action belongs to a module or to core**, declared where the domain lists its actions:
`export const routes = { ...inModule('desk', { 'circulation-issue': … }), ...inModule('core', { … }) }`. A unit test
(`functions/test/unit/modules.test.ts`) fails for an action with none, and pins which action prefixes go to which
module, so moving an action between modules is a decision someone reads.

### Adding a module later

Planned next: tasks.

1. Add it to `MODULES` in `functions/src/core/modules.ts` with `isNew: true`, then `npm run gen:switches`.
2. Declare its actions with `inModule('<key>', { … })` in its domain's `index.ts`, and add its prefixes to the
   pinned map in `functions/test/unit/modules.test.ts`.
3. Give its menu items `module: '<key>'` (`apps/web/src/admin/nav.ts`; a group can carry it for all its items).
4. A scheduled job for it checks `jobGate('<key>')` for each organization and branch it works on.
5. Its Help guide carries `module: '<key>'` (`apps/web/src/help/guides/`, docs/HELP.md), so the guide and its slide
   deck are hidden where the module is not On; a guide with no module may not cover its pages (a test fails).

**Defaults:** with nothing stored, every module that was there when the switches came in is **On**. A module marked
`isNew` (today `email`, `insights`, `dailySummary`, `enquiries`, `feedback`, `reviews`, `birthdays`, `missingDetails`,
`kiosk`, `cashbook`, `expenses`, `purchasing`, `invoices`, `discounts`, `hiring`, `upkeep`, `checklists`, `circulars`,
`assets`, `imports`, `deliveryMaps`, `partners`, `memberLetters`, `albums`, `stock`, `shop`, `incidents`, `vault` and
`printkit`, docs/DECISIONS.md D32, D37, D39, D45, D50, D51, D52, D53, D55, D57, D66, D67, D70, D72, D73, D74, D76–D80,
D82–D84) is
**Off on the live project** until a Super Admin switches it on, and On in the emulators so it can be tried out. A
later module that changes nothing anyone relies on may leave `isNew` out and be On from the start (`training`, D38).
Removing `isNew` later does not change an organization that has a state stored for it.

## 2. How the states combine

Stored in **`orgs/{orgId}/config/modules`**:

```
{ states:   { deliveries: 'OFF', payroll: 'COMING_SOON', shop: 'UPCOMING' }, // the organization's; left out: standard
  branches: { <branchId>: { deliveries: 'ON' } },              // a branch's own; a module left out: follows the organization
  updatedAt, updatedBy }
```

A module's state **at a branch** is the branch's own state, else the organization's, else the standard state. Its
state **for the organization** (a call about no branch) is the organization's, else the standard. Unknown modules or
states (written by a newer build) are ignored. The organization's staff and Super Admins read the document through
the rules (`orgs/{o}/config/{k}`: `inOrg`); only `modules-set` writes it.

**Head office's modules** (`headOffice` in the list: the Website and the Print kit, which belong to the corporate
organization) have one
switch: head office's own state for the whole organization, whatever organization a call names. They have no branch
overrides and other organizations have no switch for them. `modules-set` copies head office's state of them to
**`config/modules`** (`{ website: 'OFF', updatedAt }`, a module left out has its standard state), which every signed-in
console reads (the rules' `config/{k}`), as a franchise's staff can't read head office's switches. The router follows
head office's own document, not the copy.

**Modules for the whole organization** (`orgWide` in the list: Policy circulars, whose circulars reach staff across
branches) have one switch, the organization's: `modules-set` refuses a branch's own state for them (clearing one is
allowed), a branch's state stored earlier is not followed, and the Modules page lists them only for the whole
organization. The router, their morning job and the console (menu, Dashboard, the window after signing in) all follow
the organization's state, so a branch never has them half on.

**On**: in use. **Coming soon**: listed in the menu, greyed out with a "Coming soon" badge, and refused like Off (with
"… is coming soon. It can't be used yet."), Super Admins included. **Off**: hidden, and refused. Switching a module off
**keeps everything recorded in it**; switching it on again brings it all back.

**Upcoming (a Super Admin trying a module, D94).** Open to an **active platform Super Admin** only, so they can try a
module live before staff have it; for everyone else it is **Off**: staff don't see it in the menu, Quick find, the
Dashboard or the counts (the console reads it as Off for whoever isn't a Super Admin, `seenConfig`), and the server
refuses their calls with the "switched off" message. For a Super Admin, the menu and Quick find offer its pages with an
"Upcoming" caption, its pages open with a note saying staff can't open it yet, and the server lets their calls through
wherever every place the call is about is On or Upcoming (`asTried` counts Upcoming as On; each such call is logged
"Upcoming module … used by a Super Admin"):

- the router (`moduleRefusal` reads their profile afresh);
- the checks inside an action that learns its branch only from what it reads (`requireModuleAt(orgId, key, branchId,
caller)`, given the caller: a member letter's branch, a discount on a sale, a cash entry, a leave request, an
  employee's own check-in…); where a check has no caller (a kiosk's punch), Upcoming stays shut;
- an import's steps, which a job runs later: the batch keeps who started the step (`startedBy`) and the worker goes on
  while that person may use the module there (`moduleOpenTo`). A step started by staff waits until the module is On.

The action still checks their rights, and what they save is real and stays when the module is switched on. Left as
set, whoever calls: scheduled jobs (`jobGate`, only On), the member app (`me-overview`), and what another module decides
on its own from a switch (a cash payment's entry in the Cash book, an email after a payment, the Insights figures). So
nothing sends, reminds or allocates on its own until the module is switched on. A module new in production starts Off:
set it Upcoming to try it.

## 3. Setting them (`modules-set`)

`modules-set { orgId, branchId: id | null, states: { <module>: 'ON' | 'UPCOMING' | 'COMING_SOON' | 'OFF' | null } }` — Super Admin
only (`FORBIDDEN` for everyone else, Owners included). `branchId: null` sets the organization's states; a branch id
sets that branch's (the branch must exist). `null` clears a state: the organization's module goes back to its
standard state, the branch follows the organization again. A head office's module (the Website) is set only for head
office as a whole: a state for a branch or another organization is refused (`INVALID_INPUT`; clearing one is allowed),
and a change of it is copied to `config/modules` in the same transaction. Only the modules that change are written (a merge, so
switches a newer build stored are kept) and the answer lists them (`{ changed }`); nothing changed, nothing is written
or logged. Each change is in the audit log as **`config.modules`** (entity `config`/`modules`, the branch, before and
after of the changed modules; details readable by every auditor of that branch).

## 4. Where the switches are enforced

**The router** (`core/router.ts`) checks the action's module before its handler runs, for `api` and the older
routers alike. A call to a module that isn't On is refused with **`failed-precondition`/`MODULE_OFF`** and a plain
message naming the module ("Home delivery is switched off at this branch.", "… for this organization.", "Website is
switched off by head office.", "Payroll is coming soon. It can't be used yet."). Not signed in is refused first
(`UNAUTHENTICATED`), as before. Which branch a call is about:

- the places the input names (`branchId`, `fromBranchId`, `toBranchId`, `homeBranchId`): each branch must have it On,
  and a branch field **sent as null** names head office (head office's payroll or attendance month, an employee there,
  a letter template for the whole organization), which follows the organization's own state; a branch trying the
  module doesn't make it On there;
- else the record it names (a delivery, transfer, reservation, loan, subscription, payment request, employee, leave
  request, correction, offer letter, letter template, enquiry, cash handover, cash book entry, expense), read only
  when the module is not the same at every branch: the record's branch (both branches of a transfer); a record with
  no branch (head office) follows the organization;
- else (a call about the whole organization: settings, lists across branches, a person's own records) the module
  must be On for the organization **or at one of its branches**, so a module tried at one branch can be used there.
  An action whose branch the router can't see checks the module again at that branch once it knows it
  (`requireModuleAt`, given the caller so a Super Admin may use an Upcoming module there): the caller's own check-in
  (`attendance-punch` without `employeeId`), a correction they ask for (`attendance-requestCorrection`), their own
  leave (`leave-apply` without `employeeId`), short leave and comp-off, a member letter (its member's branch), a
  discount on a sale, a cash entry, an album, a shop order, a stock move and a website enquiry. So nobody checks in or
  applies for leave where the module is off, and no request is left at a branch where nobody may decide it;
- a head office's module (the Website) follows head office's own state, whatever organization the call names (a
  franchise's branch page included).

**Someone outside the organization** (not a Super Admin, not its staff, not a member's account holder or employee
there; for the Website, not staff of any organization) is refused with **`FORBIDDEN`**, as the action refuses them,
never with `MODULE_OFF`: which parts an organization or a branch uses, and at which branch a record is, are the
organization's own. This is read only when a call is being refused.

Each instance keeps an organization's switches for **30 seconds** (`MODULES_CACHE_MS`); `modules-set` forgets the
instance's copy at once, so a change reaches every caller within a minute. If the switches can't be read, the call
is refused as `BUSY` (retryable): never let through unchecked.

**Reservations off at a branch:** copies that come back (`copies-inspect`, `copies-inspectMany`, `copies-repair`), are
added (`copies-acquire`, bulk receiving) or arrive (`transfers-receive`) there go on the shelf, not to the members
waiting (`nextWaiting` finds none): nobody could cancel or collect such a hold through Reservations. The queue keeps
its order and goes on once it is switched on again. Holds already made keep their deadline: the desk can still issue
the copy to the member it is held for, and when the hold runs out the copy goes back on the shelf.

**Scheduled jobs** skip records where their module is not On (`jobGate`, read once per run):

| Job                                                  | Module                 | While not On                                                                                                                                                                                                     |
| ---------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reserved copies lapsing (`expireHolds`)              | reservations           | not switched: holds still lapse when due, and their copy goes back on the shelf (nobody waiting gets one while it is off)                                                                                        |
| Documents expiring (`expireDocuments`)               | hrDocuments            | documents keep their status until it is on                                                                                                                                                                       |
| Monthly leave credit (`accrueAll`)                   | leave                  | employees of that branch (head office: the organization's switch) get no credit; HR credits a missed month by hand (`leave-accrue`) once it is on                                                                |
| WhatsApp sending (outbox) and the failure alerts     | whatsapp               | a queued message is dropped, not sent later (a reminder sent days late would mislead); no alerts for that branch                                                                                                 |
| Email sending (outbox) and the failure alert         | email                  | a queued email is dropped where it is not On (its branch, else the organization), not sent later; no alert for the organization                                                                                  |
| Bills due reminder (`billsDue`)                      | expenses               | no reminder for that branch's bills                                                                                                                                                                              |
| The morning's daily summaries (`dailySummaries`)     | dailySummary           | an organization where it is On nowhere is skipped; someone whose branches all have it off gets none (a summary already written is no longer shown)                                                               |
| The daily summary's email at 11 am (`summaryEmails`) | dailySummary and email | not claimed or sent unless both are On, and the email chosen, at one of the person's branches (with every branch: the organization or any branch), which the email is then about; it stays unread in the console |
| Birthday wishes at 09:15 (`birthdayWishes`)          | birthdays              | nobody at that branch (head office: the organization's switch) is wished; a day missed is not made up. Its first step, filling in older records, runs where Birthdays or Records missing details is on           |

**Not switched:** the nightly payments check (`paymentsNightly`) keeps checking payments already taken and refunds
under way while Online payments is off, so no money is left unrecorded. A cash payment at a branch where the Cash book is not On is
taken as before, with no entry in the book (docs/CASHBOOK.md §2).

**The staff console** reads the switches when it opens (and again after a change on the Modules page) and follows the
state **at the branch chosen in the top bar** (the organization's for someone with no branch); for the Website, head
office's (from `config/modules`), whichever organization the person works in (`Workspace` `moduleState`):

- the menu leaves out a page whose module is Off, and shows one Coming soon greyed out with its badge (not a link),
  to Super Admins too; an Upcoming module is a link with an "Upcoming" caption for a Super Admin, its pages open with
  a note (D94), and staff don't see it at all; a group with nothing left is not shown;
- Quick find, the Dashboard (its list, figures, quick actions and check-in card) and the menu counts leave out what
  belongs to a module that isn't On (or, for a Super Admin, Upcoming), and don't read it. The counts and the Dashboard wait until the switches are in
  (`modulesLoading`), so nothing is asked of a module that turns out to be Off, and count again when they change (a
  module switched on is counted at once);
- the Modules page shows the Website row only on head office's list for the whole organization, and says elsewhere
  that the Website is head office's;
- Settings → Master control leaves out the areas of such a module, and is itself left out of the menu when none
  of the areas the person may change is left;
- a page of such a module, opened by its address, says "… is switched off" or "… is coming soon" instead.

**The member app** gets the member features that are On at the member's home branch from `me-overview`
(`branch.modules`): with Reservations off, reserving, the reservation counts and held books are not shown; with Home
delivery off, `branch.delivery.enabled` is false and the delivery section is hidden; with Online payments off,
`branch.onlinePayments` is false and members are told to pay at the branch.

**Known limits:** requests recorded before a module was switched off stay as they were: a leave request or a
correction left pending at a branch where Leave or Attendance is then switched off still holds up finalizing that
month (`LEAVE_PENDING`, `CORRECTIONS_PENDING`) until the module is on again to decide it. A button for a switched-off
module on a page of another module (for example a payment link button on a member's page with Online payments off)
still shows; using it is refused with the plain message. Firestore reads the console makes directly are not switched
(the data is kept and the rules still decide who reads it). Someone outside an organization who sends an id that
doesn't exist is refused by the action (`NOT_FOUND`) where the module is On for the organization and by the router
(`FORBIDDEN`) where it is not.
