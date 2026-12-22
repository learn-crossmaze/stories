# StoryMaze — Partner tie-ups

Schools, companies and housing societies whose people join the library on agreed terms. Each **partner** has a contact,
a branch (or every branch, for head office), **terms** (a discount off a plan's price, or special prices for chosen plans,
paid by the member as usual or by the partner) and **start and renewal dates**. Members are linked to a partner by its
**joining code** when they join, or by staff. Staff are reminded before a renewal; a tie-up not renewed **lapses**, and
its members pay normal prices **from their next plan**, never in the middle of the one they have (D73).

- Server: `functions/src/core/partners.ts` (a partner, its code, linking a member, the rate on a sale, used by billing
  and members), `functions/src/partners/` — `partners.ts` (the console's list, page, form, renew, end, link, unlink),
  `job.ts` (reminders and lapses), `index.ts`. The states: `functions/src/machines/partners.ts`
  ([STATE_MACHINES.md](STATE_MACHINES.md)). The sale: `functions/src/billing/subscriptions.ts` and `billing/sale.ts`.
- Web: `apps/web/src/admin/members/Partners.tsx` (the list, the form, a partner's page, renew and end),
  `admin/members/MemberPartner.tsx` (the card on a member's page), `apps/web/src/data/partners.ts`, the words in
  `apps/web/src/strings/partners.ts`; the code field in `apps/web/src/member/JoinMembership.tsx` and in the console's
  register form (`admin/members/Members.tsx`).
- Help: the _Partners_ guide (`apps/web/src/help/guides/partners.ts`).

## 1. The module and who uses it

Everything here is the **`partners` module** (_Partner tie-ups_, docs/MODULE_SWITCHES.md). It came after the switches,
so it is **Off on the live project until a Super Admin switches it on** (`isNew`, D37), for the organization or one
branch; it is On in the emulators. Where it is off at a branch, its actions are refused (`MODULE_OFF`), the joining
form asks for no code, a code typed is not known (`PARTNER_CODE_UNKNOWN`), no reminder is sent, and **a sale there
gets no partner terms** (the member pays normal prices from their next plan, as after a lapse).

| Permission        | Who holds it                                             | What it gives                                                                                       |
| ----------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `partners.view`   | Branch Owner, Senior Librarian, Librarian, Finance Admin | the partners of their branches, each one's members and figures; the partner card on a member's page |
| `partners.manage` | Branch Owner, Senior Librarian                           | adding and changing partners, renewing and ending them, linking and unlinking members               |

Each is checked at the partner's own branch; a partner with **every branch** is head office's (needs the permission at
every branch), since its page lists members of every branch. Members of any branch can still be linked to it. The menu
has **Partners** (`/ops/partners`; one partner at `/ops/partners/{id}`) in the _Operations_ group.

## 2. Partners and their terms

A partner has a **name**, a **kind** (school, company, housing society), a **joining code** (4 to 16 letters and
digits, kept in capitals, unique in the organization through an index document, `orgs/{o}/partnerCodes/{code}`), a
**contact** (name, phone, optional email), its **branch** (members join there) or every branch, **terms**, a **start
date**, a **renewal date** (after the start), **remind days** (1 to 90, default 30) and a note.

**Terms**:

- **Discount**: a percentage off the plan's price (in basis points, up to 100%).
- **Plans covered**: the plans the terms apply to; none ticked, every plan.
- **Special prices**: a set price for a plan and billing option, in place of the discount (never below nothing off).
- **Who pays**: the **member**, as usual, or the **partner**. A plan the partner pays is sold at the counter (staff record
  the payment as they do any other: the partner's cheque or transfer); the member app refuses it in plain words
  (`PARTNER_PAYS`) and asks the member to renew or upgrade at the branch. The partner's page lists those plans and their
  total.

On a sale (`subscriptions-create`, `me-subscribe`, and the quote the form shows) the partner's terms are taken first,
then any member discount and referral rewards from what is left (`billing/sale.ts`). An **upgrade** mid-term
(`subscriptions-upgrade`, `me-upgrade` and their quotes, `billing/upgrade.ts`) is a sale too: the terms come off the
new plan's price, then the credit for the days left, and the new plan keeps the partner like any other. The subscription keeps which
partner and how much (`partner`: `partnerId`, `name`, `offMinor`, `billTo`; `planSnapshot.partnerMinor`), for the
plan's whole term. Changing the terms later changes only plans sold after.

## 3. Members

- **By code**: _Join the library_ in the member app (`me-join`) asks for the partner's code where the module is on at the
  branch chosen. The code must name an **active** partner at that branch or every branch (`PARTNER_CODE_UNKNOWN`,
  `PARTNER_NOT_ACTIVE`, `PARTNER_OTHER_BRANCH`). A link the partner hands out can carry it with the library and branch:
  `/account/sign-in?create=1&next=/membership?org={orgId}&branch={branchId}&partner={CODE}`. The console's **Register
  member** form asks for it too (optional, only where the module is on at the branch worked at), and `members-register`
  refuses an unknown, lapsed or other branch's code in the same words, shown at the field. A member made from an
  enquiry is linked from their page afterwards.
- **By staff**: on the member's page, the partner card's **Link to a partner** (`partners-link`), and **Unlink**
  with a reason (`partners-unlink`). A member is linked to one partner at a time (`PARTNER_LINKED`).

The member keeps `partner` (`partnerId`, `name`, `via` CODE or STAFF, `linkedAt`); the partner counts its members
(`memberCount`). The member app shows the partner on the profile.

A partner's page lists its members (up to 500 shown; the count is of all) with their plan and when it ends, and its
figures for the last 12 months: members, members with a current plan, plans sold, what they came to, what the terms
took off, and what the partner pays.

## 4. Renewals and lapses

| From   | May move to | How                                                              |
| ------ | ----------- | ---------------------------------------------------------------- |
| Active | Lapsed      | the morning job, the day after the renewal date passes unrenewed |
| Active | Ended       | _End tie-up_, with a reason                                      |
| Lapsed | Active      | _Renew_ (a new renewal date after the old one and after today)   |
| Lapsed | Ended       | _End tie-up_, with a reason                                      |

- **Reminders**: the morning job (`partners`, 09:25 IST, skipped where the module is off) tells those who manage the
  partner (`partner.renewalDue`, the _Partner tie-up renewing or lapsed_ notice), once for each renewal date, from
  `remindDays` before it. Two runs in a morning tell nobody twice.
- **Lapse**: the job moves a partner whose renewal date has passed to **Lapsed** (in a transaction that re-reads it, so
  a renewal made meanwhile wins) and tells the same people (`partner.lapsed`). From then on its terms are not applied to
  new sales and nobody new can be linked; **a plan already sold keeps the price it was sold at until it ends**. Renewing
  makes it active again, for plans sold from then on.
- **Ended** is final: nothing can be changed (`PARTNER_ENDED`); its members stay linked as history, its code is freed
  for another partner.

## 5. Data and actions

`orgs/{o}/partners/{id}`: `name`, `kind`, `code`, `contact`, `branchId` (null: every branch), `terms` (`discountBps`,
`planIds`, `specialPrices`, `billTo`), `startDate`, `renewalDate`, `remindDays`, `note`, `status`, `memberCount`,
`remindedFor`, `lapsedOn`, `endedReason`, `endedAt`, and who and when. `orgs/{o}/partnerCodes/{code}`: `partnerId`.
Indexes: members by `partner.partnerId`; subscriptions by `partner.partnerId` and `createdAt`.

Actions on the `members` router: `partners-list`, `partners-choices`, `partners-get`, `partners-save`, `partners-renew`,
`partners-end`, `partners-link`, `partners-unlink`. Audit: `partner.create`, `partner.update`, `partner.renew`,
`partner.end`, `partner.lapse` (by the system), `partner.link`, `partner.unlink`, their details for those with
`partners.view` (D22). Security Rules deny every client read and write of partners and their codes.
