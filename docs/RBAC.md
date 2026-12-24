# StoryMaze — Security Architecture & RBAC

> Status: **Implemented for Phase 0 (M0.3).** Source of truth: `firebase/rules-src/permissions.json`.

## 1. Layers

```text
Request ─► App Check (is this our app?) ─► Firebase Auth (who?) ─► Authorization (may they?)
                                                                    ├─ Firestore/Storage Rules  (reads + few client writes)
                                                                    └─ Cloud Functions          (every trusted mutation)
```

Authentication ≠ authorization. App Check ≠ authorization. The Flutter UI hides what a user can't do, but hiding is
**never** the control.

## 2. Roles

Ready-made roles (`firebase/rules-src/permissions.json`). The main ladder is Super Admin → Branch Owner → Senior
Librarian → Librarian; the helper roles cover jobs a library also has.

| Role                    | Scope                   | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SUPER_ADMIN (SA)        | platform                | Everything in every organization: organizations, the shared catalogue, Master Control; makes roles for every organization. Asked for the second sign-in step (§4.2).                                                                                                                                                                                                                                                                             |
| BRANCH_OWNER (OWN)      | chosen branches, or all | Runs their branches: the counter, members and money, staff and their roles, approvals, branch settings (delivery, WhatsApp, branch pages), and roles of their own. With **all branches** also the organization-wide settings, HR, payroll, plans and Library rules (a franchise's owner is a Branch Owner with all branches; in the corporate organization also the website and the shared catalogue). Asked for the second sign-in step (§4.2). |
| SENIOR_LIBRARIAN (SLIB) | chosen branches         | A Librarian who also approves: leave and attendance corrections, task skips, write-offs, deposit adjustments; gives Librarian, Delivery Person and Employee; branch delivery, WhatsApp and website pages; the branch's check-in kiosks; branch reports and audit.                                                                                                                                                                                |
| LIBRARIAN (LIB)         | chosen branches         | Circulation, reservations, members and payments at the counter, shelving and transfers, blog posts.                                                                                                                                                                                                                                                                                                                                              |
| DELIVERY_PERSON (DEL)   | chosen branches         | Their assigned deliveries only.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| WEBSITE_EDITOR (WEB)    | corporate organization  | The website (docs/WEBSITE_ADMIN.md): blog, branch pages, offers, festive cards, settings; publish.                                                                                                                                                                                                                                                                                                                                               |
| HR_ADMIN (HR)           | organization            | Employees, documents, attendance and leave, HR settings, preparing payroll.                                                                                                                                                                                                                                                                                                                                                                      |
| FINANCE_ADMIN (FIN)     | organization            | Payments, refunds, deposit approvals, payroll approval, bank details.                                                                                                                                                                                                                                                                                                                                                                            |
| ACCOUNTANT (ACC)        | chosen branches         | A branch's purchases and payments (2026-12-22): raises purchase orders and bills, pays bills with TDS, the payments register; corrects, reverses or cancels only the records they made (others' need `finance.manageAll`).                                                                                                                                                                                                                       |
| FACILITY_MANAGER (FAC)  | chosen branches         | A branch's facility work (2026-12-24, D162, docs/FACILITY.md): triages reported problems, raises, gives out and attests tasks, keeps the handymen list and sees their rates, Compliance; fills in, sets up and reviews the checklists and sees the assets.                                                                                                                                                                                       |
| EMPLOYEE (EMP)          | chosen branches         | Self-service only: profile, attendance, leave, payslips, tasks.                                                                                                                                                                                                                                                                                                                                                                                  |
| MEMBER                  | self + guarded children | Own member profiles, subscriptions, loans, orders, deposits (not a staff role).                                                                                                                                                                                                                                                                                                                                                                  |

A staff person can hold several roles in an organization (one branch scope for all of them). A person can be both
staff and a member.

### 2.1 Roles of one's own (Organisation → Roles)

Besides the ready-made roles, **Super Admins and Branch Owners make roles**, permission by permission
(`functions/src/organization/roles.ts`, stored in `roles/{id}`), or copy a ready-made role and change it:

- A role belongs to one organization; a Super Admin may also make one for **every** organization.
- It says where it may be given (all branches, or chosen ones) and may be a **whole-organization** role (holders must
  have all branches, like HR Admin).
- **A Branch Owner's roles give only what they hold themselves, at their own branches**; they change or delete a role
  only if they could have made it as it is and as it will be. A Super Admin makes anything except Super Admin-only
  permissions (`superAdminOnly`: organizations, and deleting a record added by mistake, `records.delete`).
- **Giving one** (Organisation → Users, or an employee's Access tab) needs `staff.manageRoles` and every permission in
  it, so no one hands out more than they can do; a Senior Librarian may give a Branch Owner's "Shelver" role.
- A role's permissions are copied onto each holder's membership (`customRoles`, `customPerms`, `customRoleNames`) and
  into their token; changing a role updates every holder straight away (claims re-synced), and a role can be deleted
  only when no one holds it. Names are unique, ready-made ones included.
- **Organisation → Roles** (D96) lists the standard roles and the organisation's own, each summed up module by module
  (an area of `permissions.json`): None, View (only permissions that look, `*.view*`), Full (all of the area's) or
  Custom, with **Sensitive** where it holds one of the `sensitive` permissions (§3). This only shows the permissions:
  the model is unchanged.
- **A role of the organisation's own that gives anything sensitive asks its holders for the second sign-in step**
  (§4.2), and its maker can ask for it on any other role of its own too (`secondStep` on the role; stored true whenever a sensitive permission is in it).
- **Switching a role off** (`roles-setStatus`, with a reason; status `ACTIVE` ↔ `OFF`, `customRoleMachine`): holders
  keep it on their record but it gives them nothing (left out of `customPerms` and their token at once) and nobody can
  be given it (`ROLE_OFF`); switching it on gives it back. A role switched off can still be edited or deleted, and a
  holder's other access can be changed without dropping it. While it is off it keeps its limits: a holder keeps it
  only within the branches it may be given at (and all branches for a whole-organisation role), only someone who could
  give it (who holds every permission in it) changes or deactivates its holders, switching it on refuses
  (`ROLE_HELD_ELSEWHERE`) while a holder is outside those branches, and a new role can't take its name
  (`ROLE_NAME_TAKEN`).

## 3. Permissions

Each permission, its wording in the role editor (`areas`) and which ready-made roles hold it are in
`firebase/rules-src/permissions.json` — the single source consumed by (a) Cloud Functions (`Actor.require()` and
`permissionsOf()` in `functions/src/core/rbac.ts`), (b) the generated `perms()` map in `firebase/firestore.rules`,
(c) the web app's `can()` (UI only), and (d) the role × permission table people read,
[RBAC_TABLE.md](RBAC_TABLE.md). `npm run gen:rbac` regenerates all of them; CI runs `tools/rbac/generate.mjs --check`
and fails if any is stale, so no document can keep an old list of who holds what: point to the table instead of
copying it. Organisation → Roles shows the same list, area by area.

**Sensitive permissions** (`sensitive` in `permissions.json`, D96): money that leaves (refund and deposit approvals,
paying expenses, approving purchases), pay and payroll, private staff details and bank accounts, restricted
incidents, opening and keeping passwords (`vault.reveal`, `vault.manage`), making and giving roles (`roles.manage`, `staff.manageRoles`), branches and settings, imports, organisations and deleting records. They are
marked "Sensitive" on Organisation → Roles and ⁴ in [RBAC_TABLE.md](RBAC_TABLE.md), and a role of the organization's
own that gives one asks its holders for the second sign-in step (§4.2). The list changes nothing else.

Two rules apply whatever role gives a permission:

- **Organization-wide permissions** (`orgWide`: branches.manage, departments, plans, HR records and settings,
  attendance finalizing, leave adjustments, salaries and payroll, deposit approval and refunds, the catalogue's edits,
  the website, branding and Library rules (`config.manage`), publishing procedures, member letter templates and withdrawing a letter (`memberLetters.manage`)) count only for someone whose access covers **all branches**. So a
  Branch Owner of one corporate branch runs that branch, and the head office (Super Admin, or a Branch Owner with all
  branches) runs the organization.
- **Head office permissions** (`corporateOnly`: books.edit, books.delete, website.manage) count only in the corporate
  organization: the shared catalogue and the website belong to it.

Maker-checker: `deposits.adjust` creates a _pending_ adjustment; `deposits.approve` must be held by a **different**
user above a configurable threshold (Master Control → Library rules; a branch may keep its own, docs/DECISIONS.md
D31). Refunds follow the same pattern (D40): above the refund limit (Library rules → Refunds that need a second person; a branch may keep its
own), `payments.refund` only asks for the refund, and someone else holding `payments.approveRefund` at the payment's
branch (Branch Owner, Finance) approves or rejects it; nobody approves a refund they asked for. Payroll approval
likewise (never the preparer or submitter).
Expenses and bills (`expenses.approve`) are decided by amount: up to the branch's limit at the branch, above it only
with all branches, and never by the person who raised them (docs/EXPENSES.md §3). Cash handed over by a branch is
received only by someone with `cash.manage` for all branches, never by the person handing it over (docs/CASHBOOK.md §5).
Petty cash sent to a branch by head office (`cash.manage` for all branches) counts only once someone else at the branch
confirms it arrived: someone whose branches name it, never another person with the cash of every branch; and while a
branch has cash to hand over, only those who receive cash for the organization move its drawer cash to petty cash
(docs/CASHBOOK.md §4, D130). Staff petty cash (`staffcash.manage`) is never given to, taken back
from or a spend reversed for oneself, and counts only once the person holding it confirms it (docs/STAFF_CASH.md, D131).
Purchase orders (`purchasing.approve`) are approved by their total: up to the organization's self-approval amount as
they are sent, up to the branch's limit at the branch, above it only with all branches, and never by the person who
raised them; vendors, which belong to no branch, are changed only with `purchasing.manage` for all branches, and their
contact, address, GSTIN and bank details are read only with `purchasing.view` for all branches (those who see
purchasing at some branches pick a vendor by its name and terms; each order shows its own vendor's contact; D52,
docs/PURCHASING.md §2, §4).
Member discounts above the organization's amount (`discounts.approve`) are decided at the plan's branch and never by
the person who gave them; the discount list (`discounts.manage`) and the GST registration (`invoices.configure`) count
only for those with all branches (D54, D55, docs/INVOICES.md §1, §6).
Partner tie-ups (`partners.view`, `partners.manage`) are checked at the partner's branch; one for all branches is seen
and changed only with all branches (docs/PARTNERS.md §1). Member letters are issued with `memberLetters.issue` at the
member's home branch; the templates and withdrawing a document (`memberLetters.manage`) count only with all branches
(docs/MEMBER_LETTERS.md §1). The Google Maps key is the Super Admin's (Settings → Platform → Maps, docs/DELIVERY.md §8).
Event photo albums (`albums.view`, `albums.manage`, `albums.publish`) are checked at the album's branch; the archive
setting counts only with `albums.publish` for all branches. Stock (`stock.view`, `stock.manage`, `stock.writeOff`) is
checked at the branch whose stock moves (both branches of a transfer: the sender's to send, the receiver's to take
it in); the list of items (`stock.items`) belongs to no branch and is changed only with all branches. Shop orders are
checked at the order's branch: `shop.sell` sells at the counter, gets orders ready and hands them over; `shop.cancel`
cancels a paid order so it can be refunded; either lists the branch's orders and marks one refunded (2026-12-19;
docs/ALBUMS.md §1, docs/STOCK.md §1, docs/SHOP.md §1). Incidents (`incidents.record`, `incidents.view`,
`incidents.manage`, `incidents.restricted`) are checked at the incident's branch, and the people handling one (who
recorded it, its handler, the owners of its actions) see it whatever their permissions while still staff there; a restricted one needs
`incidents.restricted` (D83, docs/INCIDENTS.md §1). Passwords (`vault.view`, `vault.reveal`, `vault.manage`,
`vault.audit`) are checked at the entry's branch, or at all branches for an entry of the whole organisation; besides
`vault.reveal` and `vault.manage`, an entry opens for the roles and people chosen for it there, each time with a code
emailed to the person and after the second sign-in step where asked (D82, D161, docs/VAULT.md §1, §3). The print kit is taken with `printkit.use` at the branch and kept by head office with
`printkit.manage` for all branches (`orgWide`, `corporateOnly`; D84, docs/PRINT_KIT.md §1). An organisation's own
items are kept with `printkit.own`, checked at the item's branch (all branches for the whole organisation's), and
seen only within that organisation, never by head office's keepers (D160).

Reporting lines (D64, docs/HRMS.md §15) never give a permission: a request waits for the person's manager first only
when that manager already holds the approving permission (`leave.approve`, `corrections.approve`) at the person's
branch, and others with it are refused until the organization's hours pass. Resignations (D65) are accepted only with
`employees.lifecycle` at the person's branch, never one's own. Hiring (`hiring.view`, `hiring.manage`, D66) is checked
at the opening's branch; the interviewers chosen for an interview see it, its application and CV, and give feedback
without either permission; making an offer also needs `employees.add`, and marking someone joined
`employees.lifecycle`, at the branch (docs/HIRING.md §1).

Branch upkeep (D67, docs/BRANCH_OPS.md) is checked at the record's branch: anyone at a branch with `upkeep.report`
reports a problem, sees what they reported and attests a task they raised once it is done; `upkeep.manage` makes
reports tasks, gives them out, cancels, records the cost and attests any task (nobody attests their own work); a
member of staff given a task marks it done with `upkeep.report` there. Since 2026-12-24 (D162,
docs/FACILITY.md) `upkeep.work` works on any task not given to another member of staff, `upkeep.handymen` keeps the
handymen list and `upkeep.rates` sees and sets their rates. `checklists.fill` starts and submits a branch's
runs, `checklists.manage` keeps the checklists and schedules and sees Compliance, `checklists.review` accepts or
sends back a sent checklist that asks for a review (never one's own; docs/FACILITY.md §8). `circulars.publish` is organization-wide (all
branches); acknowledging a circular needs only that it was meant for the person. `assets.view` and `assets.manage`
are checked at the asset's branch (a move needs `assets.manage` at both); the person holding an asset sees it
under My assets without either.

**Master Control → Modules** (docs/MODULE_SWITCHES.md) is shown to those holding `config.manage` (Branch Owners with all
branches), read-only; only a **Super Admin** changes the switches (`modules-set`). A module switched off is refused
to everyone, Super Admins included, until it is switched on again; someone outside the organization is refused
`FORBIDDEN` instead, as the action would, and never told which modules it uses.

## 4. Where authorization data lives

- **Authoritative:** `users/{uid}/memberships/{orgId}` → `{ roles[], branchScope: "ALL" | [branchIds], status }`.
  Written only by functions (`staff.grantRole`, `staff.revokeRole`), audited.
- **Fast path (custom claims)**, synced by `syncClaims(uid)` (`functions/src/core/claims.ts`), which the
  role-changing callables call right after their transaction commits:

```json
{ "v": 7, "sa": false, "o": { "<orgId>": { "r": ["SLIB", "EMP"], "b": ["<branchId>"], "p": "0a0b0c…" } } }
```

`p` is every permission the person holds there — from ready-made roles and roles of their own, after the two rules
in §3 — as 2-character codes run together (`firebase/rules-src/permission-codes.json`, append-only so a token issued
before a deploy keeps its meaning). Rules check `p` (`holds()` in the rules); `r` is kept for display.

Short role codes keep claims under the 1000-byte limit. `v` is a claims version; on change the sync also writes
`users/{uid}.claimsVersion`, which the app watches to force an ID-token refresh (so revocation applies within
seconds, and Functions double-check the authoritative doc for sensitive operations like payroll/refunds).

**When access shrinks** (staff revoked or offboarded, a role, permission or branch taken away, a role of the
organization's own narrowed, Super Admin removed), `syncClaims` also revokes the person's refresh tokens
(`lostAccess` in `core/claims.ts`), before it writes the new claims: they are signed out everywhere and cannot mint
another token. **Residual window:** Firestore Security Rules do not check revocation, so an ID token already issued
keeps its old claims until it expires, **at most 1 hour**, for a client that ignores `claimsVersion` (the app
refreshes at once). Callables are not affected: they check the membership documents, never the token's claims.
Closing the window entirely would need rules that compare `request.auth.token.auth_time` with a revocation time
stored per user; not done in the MVP.

- **Every change to someone's access says why** (D96): `staff-setRoles`, `staff-revoke`, `staff-reactivate`,
  `employees-unlinkAccount` and the access check's fixes take a `reason`, kept in the audit entry. Deactivating
  (`staff-revoke`, Organisation → Users → Deactivate; also leaving through an exit) keeps the roles, roles of one's own
  and branches the person had as `lastAccess`; `staff-reactivate` gives exactly those back, through the same checks as
  giving them (`ACCESS_ACTIVE`, `NOTHING_TO_RESTORE`). A membership's status follows `staffAccessMachine`.
- **Linking a sign-in to an employee record** (`employees-linkAccount`) and undoing a wrong link
  (`employees-unlinkAccount`, `employees.edit` at the record's branch, refused while the sign-in still has access
  here: `STILL_STAFF`). Unlinking clears the record's sign-in and email and the membership's employee ID; records made
  while linked (attendance, leave, payslips) keep pointing at the old sign-in.
- **Job titles' default access and the access check** (`organization/access.ts`): a job title may say which roles
  (ready-made and of one's own) its people should have, at their own branch or at all branches
  (`staff-setTitleAccess`, `staff.manageRoles` at every branch). Nothing is given by it: `staff-accessCheck`
  (`staff.manageRoles`; someone with it at some branches sees the people of those) lists people whose access differs
  from their job title's (more than it gives, or less), people who have left (offboarded, or past their last day)
  but can still sign in, people at work with no sign-in or no access, and sign-ins with no employee record. Each line
  a click can put right carries its fix: a call of `staff-revoke` or `staff-setRoles` with its input, which the screen
  sends with a reason, so the fix passes every check doing it by hand would.
- **Members need no claims.** Member access is ownership-based: `members/{id}.accountHolderUid == auth.uid`, or an
  active guardianship for a child member.

### 4.1 Who may give which roles (`grantable` in permissions.json)

| Giver                         | May give                                                                                                                                                               | Branch limit                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Super Admin                   | every role (respecting org type), and any role of one's own where it may be given                                                                                      | none                                          |
| Branch Owner                  | Senior Librarian, Librarian, Delivery Person, Employee, Accountant; HR Admin, Finance Admin, Website Editor (organization-wide: only a Branch Owner with all branches) | own branches only                             |
| Senior Librarian              | Librarian, Delivery Person, Employee                                                                                                                                   | own branches only                             |
| HR Admin                      | Employee                                                                                                                                                               | org-wide                                      |
| Anyone with staff.manageRoles | roles of the organization's own that give nothing they can't do themselves                                                                                             | own branches, and where the role may be given |

Also enforced: nobody but a Super Admin edits their own roles; a giver cannot edit or remove someone holding a role
they cannot give (ready-made or their own); organization-wide roles (HR/FIN/WEB, whole-organization roles of one's
own) always cover all branches; Website Editor only in the corporate organization; the person must already have
signed in once. The first Super Admin is claimed once via `/setup` by the email in `functions/.env`
(`BOOTSTRAP_SUPER_ADMIN_EMAIL`), which must be verified.

### 4.2 The second sign-in step

Holders of a role marked `"secondStep": true` in `permissions.json` (Super Admin and Branch Owner as standard; the
generator writes them as `SECOND_STEP_ROLES`, and [RBAC_TABLE.md](RBAC_TABLE.md) shows them) enter a 6-digit code
emailed to them after **each sign-in**, with a password, Google or Zoho alike, before StoryMaze answers them (D34). One
such role in one organization is enough. **Since 2026-12-22 (D96) a role of an organization's own asks for it too**
when it gives a `sensitive` permission (the list in `permissions.json`, written as `SENSITIVE`, marked ⁴ in
[RBAC_TABLE.md](RBAC_TABLE.md)) or its maker asked for it: the membership carries `customStep: true` (kept by giving
the role, editing it and switching it off or on), and `membershipAsks` (`core/secondStep.ts`) counts it, or
sensitive `customPerms` on a membership written before the flag, with the ready-made roles. The rules follow from the
same claims (`s2`), so a person with only such a role is refused reads until they pass, exactly as a Branch Owner.

**A sign-in** is named by its ID token's `auth_time`: the moment of signing in, the same in every token refreshed from
it, new at every sign-in. The sign-ins that passed are kept on the person's profile, `users/{uid}.secondStep.done`
(the last 5, so a phone and a computer both stay in; a sixth device asks the oldest again), written only by functions.

**The code** (`functions/src/platform/secondStep.ts`): 6 random digits, emailed to the address on the person's
StoryMaze profile (`users/{uid}.email`), not the one the sign-in carries: the account's email can be changed from a
signed-in session, and the code must not follow it there. It works for 10 minutes, for the sign-in it was sent to only,
and for 5 wrong tries; then a new one must be asked for, at the earliest a minute after the last. Only a keyed digest
of it is stored (`keyedDigest`, core/secrets.ts, with the uid, the sign-in and a nonce), in
`signinCodes/{uid}@{authTime}`, which no client reads; the right code deletes it, and a Firestore TTL removes the rest
a day later. Hourly limits per person (core/limits.ts): 10 codes sent, 20 codes checked, which with the 5 tries per
code bounds guessing at 20 tries an hour against a million codes. Every code sent, wrong try, accepted code and skip is
in the platform audit log (`signin.*`). A code is logged as sent (`signin.codeSent`) only once the email service has
taken it; one that couldn't be sent is taken back and logged as `signin.codeNotSent`, with why, so the log never shows
a code that didn't leave.

**While email is not set up** (Settings → Platform → Email: switched on, a sender and a key saved), the step is skipped:
`signin-skip` records the sign-in as passed, as a code would (audited as `signin.stepSkipped`), and Super Admins see on
the Dashboard “The second sign-in step is off until email is set up.” Skipping is refused once email is set up
(`SECOND_STEP_ON`). A sign-in skipped before email was set up stays passed until the person signs in again: switching
email on doesn't throw out a Super Admin who is setting it up. If email is set up but no code can reach anyone (a
wrong sender, a key the provider refuses), a Super Admin still signed in switches email off under Master Control →
Email, or the owner sets `enabled` to `false` on `platform/email` in the Firebase console; new sign-ins then skip the
step.

**Enforced in two places, from the same record:**

- **Every action** (`core/callable.ts`, `loadActor`) but the step's own four (`signin-status`, `signin-sendCode`,
  `signin-verifyCode`, `signin-skip`, declared `beforeSecondStep`) refuses a sign-in that hasn't passed with
  `SECOND_STEP_REQUIRED`, from the profile it reads anyway: `secondStep.needed`, which the claims sync keeps (with the
  list of roles it was worked out for, `secondStep.roles`), and which giving a role that asks for the step sets in the
  same transaction (`markClaimsStale(tx, uid, roles)`, the Super Admin bootstrap). The profile's own `platformRoles`
  count first, whatever `needed` says: they alone make someone a Super Admin to the server, so a Super Admin added to
  the profile by hand is asked for the step from their next call, not from their next claims sync. A profile with no
  answer for today's list is answered from the token's claims (`sa`, or a role code in `o`), or from the memberships
  while a role change still waits for its sync. Taking the step's roles away waits for the sync, which only ever asks
  for less.
- **The Firestore rules**: the claims of someone who must pass it carry `s2: true` and `s2at`, the sign-ins that did.
  `signedIn()` holds only when the token's own `auth_time` is in `s2at` (`stepPassed()`), so until then every read is
  refused but their own profile (`users/{uid}`, which the console watches for `claimsVersion`). Every branch of every
  rules helper starts with `signedIn()` or `isSA()`, the employee documents' one (`seesDocuments`) included, so none
  lets such a token through on its organization claims alone ([FIRESTORE_RULES.md](FIRESTORE_RULES.md)). Storage needs
  nothing more: it refuses every client read but public covers.

**The race, and how it is closed.** The rules can only see the token, and the token is only refreshed by the client:

1. A right code (or a skip) records the sign-in on the profile and marks the claims stale in the same transaction;
   the command's step after the commit runs `syncClaims` (adds the sign-in to `s2at`, bumps `claimsVersion`) **before
   the caller gets the answer**. If that sync fails, the call is retried with the same requestId, and the maintenance
   job finishes it (`claimsStale`) within 15 minutes.
2. The console then fetches a new ID token (`getIdToken(true)`), which carries the new `s2at`. Nothing reads the
   database before that: the console and the member area are mounted only once the token says this sign-in passed
   (`auth/SecondStep.tsx`), so no listener has been refused and left dead. The profile watch, the one read made before,
   is allowed throughout.
3. The other way round: a role that asks for the step, given during someone's sign-in, makes the server refuse their
   next call at once (the profile says so from the commit). The console shows the code screen on that refusal, before
   its token has `s2`; the sync's `claimsVersion` bump then refreshes the token, and from then on the rules refuse too.
   Until the refresh their reads follow the token they hold: at most the hour an ID token lives, for a client that
   ignores `claimsVersion`, as in §4 for a revocation.
4. A new sign-in (new `auth_time`) is never in `s2at`: it is refused by both until it passes, with no refresh needed.

**After deploying the step** (and whenever the list of roles marked for it changes), the maintenance job marks
everyone it may concern for a claims sync once (`markForSecondStep`: Super Admins, holders of a marked role, those the
old list asked it of; `platform/secondStep` records the list it marked for). Until their claims carry `s2` the actions
already ask for the step, from the token's roles; the rules ask from the sync on, within 15 minutes of the deploy.

### 4.3 Invitations by email

Someone who has never signed in can be given access by email (D71; `functions/src/organization/invites.ts`):

- **Staff:** under Organisation → Users, anyone with `staff.manageRoles` presses "Invite by email" and gives a
  name, an email address, roles and branches. What they may offer is exactly what they may give (§4.1): their
  grantable roles, roles of the organization's own they may give, their own branches. Nobody already working there is
  invited (`ALREADY_STAFF`), and one invitation per organization and address waits at a time (`INVITE_PENDING`). The
  list of invitations (`invites-list`) shows someone who gives roles at some branches only the invitations to their
  branches, as they see and manage only those branches' staff.
- **Franchise owners:** a Super Admin invites a new owner (Organizations → "Invite a franchise owner") with the
  franchise's name. Accepting makes a FRANCHISE organization (as `orgs-create` would: a name, its type and StoryMaze's
  defaults for everything else, with no branches, plans or settings of its own yet), with them as Branch Owner at
  every branch and their employee record in People, numbered by the organization's employee series, as for everyone
  given roles.
- **The link** (`/invite?i=…&t=…` on the staff app) works once, for 7 days from when it was last sent. The token is a
  keyed digest of the invitation and the link's number, worked out again when needed and never stored; the
  invitation keeps only a keyed digest of it. "Send again" makes a new link (the old stops working); "Cancel" stops
  it. A wrong, old or made-up link is `INVITE_NOT_FOUND`, a used one `INVITE_USED`, an expired one `INVITE_EXPIRED`,
  a cancelled one `INVITE_CANCELLED`.
- **Accepting** (`invites-accept`) needs the address it was sent to, signed in and confirmed (`INVITE_OTHER_EMAIL`
  otherwise): with Google, or with a sign-in link Firebase emails (Authentication's Email link sign-in). The roles
  are given as `staff-setRoles` gives them (`planGrant` in `organization/staff.ts`) and the claims synced before the
  answer; the audit has `invite.accept` with who invited them. Whoever sent it must still be able to give what it
  gives, checked again as if they were inviting now (a Super Admin, for an owner's invitation): if their roles were
  taken away or narrowed, or a role of the organization's own widened past what they may give, in the meantime, the
  link is refused (`INVITE_LAPSED`) and someone who may give those roles invites the person again.
- **Email must be on:** set up by a Super Admin, the Email module On where they will work, and the organization's
  "Invitation to StoryMaze" email on (Settings → Notifications). Otherwise invitations are refused in plain words
  (`INVITE_EMAIL_OFF`). Giving roles to someone who has signed in once (`staff-setRoles`) works as before.

## 5. Isolation model

```text
auth.token.o[orgId]        → user may act in org          (org isolation)
auth.token.o[orgId].b      → branches within org           (branch isolation; "*" = all)
role → permission           → action allowed               (RBAC)
resource ownership          → member/employee self-access  (privacy)
```

- **Franchise isolation:** a franchise owner's claims contain only their own `orgId`; every tenant path is
  `orgs/{orgId}/…`, so no rule grants access to another franchise's path. Test: _Franchise A requesting
  Franchise B employee records → denied_ (rules test + callable test).
- **Head-office consolidated view:** `hq: true` users may read franchise orgs' **summary** documents
  (`dailyStats`, org summaries, settlements) and operational collections listed in an allow-list; never
  `employees/*/private`, documents, or payroll entries of franchise orgs unless the franchise agreement grants it
  (configurable, Phase 7).

### 5.1 The audit log: the line for every auditor, the details for fewer

`audit.view` (Branch Owner, Senior Librarian, HR Admin, Finance Admin) opens an organization's audit log at the
holder's branches (all-branches holders also see entries without a branch). Each entry is two documents, written in
the same transaction as the change (`functions/src/core/audit.ts`):

- **The line**, `orgs/{o}/auditLogs/{id}`: who did it, the action, the record (kind and id), when, the branch, the
  member it concerns, the reason typed, and `hasDetails`. Every `audit.view` holder at the branch reads it.
- **The details**, `orgs/{o}/auditDetails/{same id}`: `{ branchId, need, before, after }`, what changed. They hold
  the record's own private values (a salary, a member's phone number, a payment reference, the books someone borrowed)
  and rules can't hide fields, so they are a document of their own, written only when there is something in them.
  The reader needs `audit.view` **and** `need` at the entry's branch (`need` null: `audit.view` alone). Read one
  entry at a time (`get`; no list queries), never written by a client.

`need` is decided from the action (`AUDIT_DETAIL_NEEDS`; the longest matching key wins), as the permission that
opens that kind of record in the rules:

| Actions                                                                                                                                                                                                                                                                         | `need`                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `salary.*`, `payroll.*` (salary changes, monthly inputs such as TDS, runs and their net pay)                                                                                                                                                                                    | `salary.view`                     |
| `payslip.*`                                                                                                                                                                                                                                                                     | `payslips.viewAll`                |
| `employee.setBank`, `employee.revealBank`                                                                                                                                                                                                                                       | `employees.bank`                  |
| `employee.setPrivate`, `employee.revealAadhaar`, `employee.revealIds` (D143)                                                                                                                                                                                                    | `employees.privateData`           |
| `employee.document.*`                                                                                                                                                                                                                                                           | `documents.verify`                |
| `employee.offer.*`, `employee.letter.*`                                                                                                                                                                                                                                         | `offers.release`, `letters.issue` |
| `idCard.*` (cards issued, replaced and cancelled, with the reason; D142)                                                                                                                                                                                                        | `employees.view`                  |
| every other `employee.*` (the record, contact details, lifecycle, checklist, shift)                                                                                                                                                                                             | `employees.view`                  |
| `resignation.*` (handed in, accepted with the agreed day, withdrawn, the exit checklist with the settlement note; docs/HRMS.md §16)                                                                                                                                             | `employees.view`                  |
| `staff.*` (roles given and taken)                                                                                                                                                                                                                                               | `staff.view`                      |
| `attendance.*`, `leave.*`, `kiosk.*` (kiosks added, paired, paired again, changed, moved, switched off, deleted; PINs set, never the PIN; `attendance.earlyReason`, why someone left early)                                                                                     | `attendance.view`                 |
| `member.*`, `subscription.*`, `circulation.*`, `loan.*`, `reservation.*` (details, reading history)                                                                                                                                                                             | `members.view`                    |
| `delivery.*`                                                                                                                                                                                                                                                                    | `delivery.manage`                 |
| `payment.*` (payments, online requests, refunds), `delivery.fee`                                                                                                                                                                                                                | `payments.view`                   |
| `deposit.*`                                                                                                                                                                                                                                                                     | `deposits.view`                   |
| `copies.*`, `copy.*`, `location.*`, `transfer.*`                                                                                                                                                                                                                                | `books.view`                      |
| `feedback.*` (forms; answers are not audited, docs/FEEDBACK.md §3)                                                                                                                                                                                                              | `feedback.manage`                 |
| `review.*` (weekly reviews and their action points)                                                                                                                                                                                                                             | `reviews.manage`                  |
| `enquiry.*` (a person's name, number and notes; the member they joined as; docs/ENQUIRIES.md)                                                                                                                                                                                   | `enquiries.view`                  |
| `hiring.*` (openings, candidates' names and contact details, stages and reasons, interviews and their ratings; docs/HIRING.md)                                                                                                                                                  | `hiring.view`                     |
| `upkeep.*` (tasks, who was given them, a handyman's phone, comments, the cost; docs/FACILITY.md)                                                                                                                                                                                | `upkeep.manage`                   |
| `handyman.*` (the handymen list: their phones and usual rates; docs/FACILITY.md §5)                                                                                                                                                                                             | `upkeep.rates`                    |
| `checklist.*` (checklists, schedules, what was ticked and by whom; docs/BRANCH_OPS.md §2)                                                                                                                                                                                       | `checklists.manage`               |
| `circular.*` (circulars, their audience, each acknowledgement; docs/BRANCH_OPS.md §3)                                                                                                                                                                                           | `circulars.publish`               |
| `asset.*` (assets, prices, who holds what, repairs and disposals; docs/BRANCH_OPS.md §4)                                                                                                                                                                                        | `assets.view`                     |
| `cash.*` (cash at branch entries, petty cash and head office's top-ups, files, handovers, closes; docs/CASHBOOK.md)                                                                                                                                                             | `cash.view`                       |
| `staffcash.*` (staff petty cash given, spent with bills, taken back, given back, requests; docs/STAFF_CASH.md)                                                                                                                                                                  | `staffcash.view`                  |
| `tds.*`, `config.tds` (challans recorded, corrected and cancelled, returns filed, workbooks exported; the TDS settings; docs/TDS.md)                                                                                                                                            | `tds.view`                        |
| `expense.*` (amounts, vendors, how they were paid; docs/EXPENSES.md)                                                                                                                                                                                                            | `expenses.approve`                |
| `vendor.*`, `purchase.*` (vendors with their account's last digits only, purchase orders, deliveries, vendor bills; docs/PURCHASING.md)                                                                                                                                         | `purchasing.view`                 |
| `partner.*` (partner tie-ups, their contact and terms, members linked and unlinked; docs/PARTNERS.md)                                                                                                                                                                           | `partners.view`                   |
| `memberLetter.*` (letters and certificates issued, sent and withdrawn; docs/MEMBER_LETTERS.md)                                                                                                                                                                                  | `memberLetters.issue`             |
| `memberLetterTemplate.*` (member letter templates)                                                                                                                                                                                                                              | none: `audit.view` alone          |
| `album.*` (albums, photos added and removed, members tagged, publishing; docs/ALBUMS.md)                                                                                                                                                                                        | `albums.view`                     |
| `stock.*` (moves, transfers, counts, low-stock levels; docs/STOCK.md)                                                                                                                                                                                                           | `stock.view`                      |
| `shop.*` (shop orders: who bought what, paid, handed over, cancelled; docs/SHOP.md)                                                                                                                                                                                             | `shop.sell`                       |
| `incident.*` (incidents: number, kind, severity, day and status, never the account or names; each opening; docs/INCIDENTS.md)                                                                                                                                                   | `incidents.view`                  |
| `incident.restricted.*` (the same for restricted incidents, and marking one restricted or lifting it)                                                                                                                                                                           | `incidents.restricted`            |
| `vault.*` (password entries: name, kind, where it is, who may open them, whether the password or PIN changed, never either; each opening has no details; docs/VAULT.md)                                                                                                         | `vault.manage`                    |
| `album.settings`, `stock.item*` (when old albums are archived; the list of items and their prices)                                                                                                                                                                              | none: `audit.view` alone          |
| `discount.*`, `config.discounts`, `config.invoices*` (the discount list and the GST registration, printed on every invoice anyway; docs/INVOICES.md)                                                                                                                            | none: `audit.view` alone          |
| settings: `branch.*` (incl. gateway, delivery, WhatsApp, numbering), `whatsapp.*`, `plan.*`, `department.*`, `designation.*`, `documentType.*`, `leaveType.*`, `letterTemplate.*`, `shift.*`, `holiday.*`, `hr.*`, `payroll.settings`, `config.*`, `org.*`, `roles.*`, `site.*` | none: `audit.view` alone          |

An action that matches no key keeps its details for Super Admins (`org.manage`, which no role holds); a unit test
(`functions/test/unit/audit.test.ts`) finds every action the code records and fails on one that isn't listed, so a new
action gets its line in the table. The rule (`seesAuditDetails` in the rules template) reads the claims like every
other rule: organization-wide permissions are in them only with all branches (§3), so a Branch Owner on chosen
branches holds `audit.view` but not `salary.view`, and sees that a salary changed, by whom and why, but not the
amount. With the ready-made roles:

- **Senior Librarian, Branch Owner on chosen branches:** members, money, copies, deliveries, staff records and the
  letters they issue, roles, attendance and leave, settings, at their branches; never salaries and payroll, payslips,
  bank, private or document details.
- **HR Admin:** staff records, documents, letters, attendance and leave, pay, bank and private details, settings;
  never a member's details, lending, payments, deposits, deliveries or copies.
- **Finance Admin:** pay, payslips, bank and private details, attendance, members, money and copies; never employee
  records (contact details), documents, letters, roles given or deliveries.
- **Branch Owner with all branches:** everything but bank accounts and private details (HR's and Finance's).
- **Accountant** (at their branches): the branch's purchase orders, bills and payments, cash at branch and staff petty cash to read, the
  vendors (their details only with all branches); never members, staff, pay or the settings. Changes to payments and
  bills are their own only: `finance.manageAll` (Branch Owner, Senior Librarian, Finance Admin) changes anyone's.

The console's Audit log and a member's History read an entry's details only when its **Details** are opened; a refused
read says "Details hidden: you don't have access to this kind of record." The platform log (`platformAuditLogs`: the
shared catalogue, the first Super Admin) is read by nobody through the rules and keeps its details on the line.
Entries written before the details moved are moved once by `migrate:audit-details` (docs/DEPLOYMENT.md).

## 6. Firestore rules pattern

```js
// generated helpers (excerpt)
function stepPassed()        { return request.auth.token.get('s2', false) != true          // §4.2
                                    || request.auth.token.get('auth_time', 0) in request.auth.token.get('s2at', []); }
function signedIn()          { return request.auth != null && stepPassed(); }
function org(o)              { return signedIn() && (o in request.auth.token.o); }
function inBranch(o, b)      { return org(o) && (request.auth.token.o[o].b.hasAny(['*', b])); }
function can(o, perm)        { return org(o) && request.auth.token.o[o].r.hasAny(PERM[perm]); } // PERM generated
function canAt(o, b, perm)   { return can(o, perm) && inBranch(o, b); }

match /orgs/{o}/loans/{id} {
  allow read: if canAt(o, resource.data.branchId, 'loans.view')
              || isAccountHolder(o, resource.data.memberId);
  allow write: if false;                          // functions only
}
match /orgs/{o}/notifications/{id} {
  allow read: if resource.data.recipientUid == request.auth.uid;
  allow update: if resource.data.recipientUid == request.auth.uid
                && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['readAt']);
}
match /orgs/{o}/auditLogs/{id} { allow read: if can(o, 'audit.view'); allow write: if false; }
match /orgs/{o}/auditDetails/{id} {               // what an entry changed (§5.1)
  allow get: if seesAuditDetails(o, resource.data.branchId, resource.data.need);   // audit.view + need, at the branch
  allow write: if false;
}
```

No `allow read, write: if request.auth != null` anywhere; a lint step greps generated rules for it.
List queries must include the scoping filters the rules check (e.g. `where('branchId', '==', b)`), which the
repositories enforce.

## 7. Storage rules

`firebase/storage.rules` denies every client read and write except reading book covers, which are public catalogue
artwork, and event photos for those holding a pass:

```text
covers/{bookId}/{file}                                 anyone may read; written only by books-setCover
albums/{orgId}/{albumId}/{file}                        read by someone signed in with an unexpired album pass
album-thumbs/{orgId}/{albumId}/{file}                  the same
everything else                                        closed to every client
```

Every file is written by an action that checks the right at the record's branch. Employees' documents and letters
(`documents-open`, `offers-open`, audited), CVs sent with the website's job form (`site-resume`), petty cash receipts
(`cash-receipt`) and the bills of expenses (`expenses-file`) are opened only through an action too; a purchase order's
PDF is made by `purchasing-pdf` for those who see the branch's purchasing, and the copy kept for the vendor's email is
read only by the email's sender. Covers, website pictures, staff photos and organization logos are shown by a download address
with a random token, given only to those the action let save or read the record. Every place the app keeps files,
and the record that owns each file there, is in the file register (`functions/src/core/files.ts`;
docs/ARCHITECTURE.md §5, Stored files). `functions/test/unit/files.test.ts` fails when the rules name a folder the
register doesn't, or open one to the public that the register keeps closed. Leftover files (no record owns them) are
listed and deleted only by Super Admins (Settings → Platform → Leftover files).

Event photos (2026-12-19, D76) are read in the browser through the Firebase Storage API, never by a download address:
the rule reads `orgs/{orgId}/albumPasses/{uid}_{albumId}` and lets the person signed in read the album's photos
while its `expiresAt` is ahead. `albums-get` gives the pass to staff who see the album; `me-album` gives it to a member
it is published to. No pass (or an ended one) and the read is refused; a photo's address alone opens nothing.

## 8. Cloud Function authorization checklist (every callable)

1. App Check token (enforced).
2. `request.auth` present; user `status == ACTIVE`; this sign-in has passed the second sign-in step where the
   person's roles ask for it (§4.2; the pipeline does this for every action but the step's own).
3. Input validated by zod schema; unknown fields rejected.
4. `requirePermission(actor, perm, { orgId, branchId })` using the **authoritative** membership for
   finance/HR/payroll operations, claims for the rest.
5. Resource ownership / scope (the loan's branch is in the actor's scope, the member is theirs, …).
6. Business state checks inside the transaction.
7. Audit entry in the same transaction.
8. Rate limiting per uid on sensitive callables (OTP, payment initiation, QR check-in) via a token bucket doc.

## 9. Privacy

- No PII in logs, analytics events, FCM payload bodies for sensitive types (payslip notification says "Your payslip
  is available", not the amount), URLs, or error messages.
- Bank account numbers stored masked + reference; full value only in `employees/{id}/private` with field-level
  read restriction (HR/Finance/self).
- The audit log's lines carry no changed values: what changed is in each entry's details, for those who may open that
  kind of record (§5.1).
- Crashlytics: custom keys limited to role and screen; user identifier = opaque uid.
