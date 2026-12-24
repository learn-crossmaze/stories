# StoryMaze — Enquiries, refer-a-friend and lead forms

How a branch follows up the people who ask about joining, from wherever they came: the counter, a call, the website,
a QR poster, a member's referral link, or a Facebook or Instagram lead ad. Each **enquiry** has an owner, a status and
**follow-ups** with due days; the day's list and a morning reminder say who to call; **one click makes them a member**,
with the member form filled in from the enquiry; and an **overview** shows how enquiries turn out per source and per
member of staff. Members get a **personal referral link and QR code**; the friend's enquiry records who sent them, and
the referrer may get a **reward** on their next plan once the friend has paid.

- Server: `functions/src/enquiries/` — `model.ts` (an enquiry, its figures, the settings, taking one in),
  `enquiries.ts` (the console's list, form, follow-ups, statuses and overview), `convert.ts` (making them a member, or
  linking one), `website.ts` (the website's enquiries), `referrals.ts` (the member's code and the website's referral
  page), `meta.ts` (Facebook and Instagram lead ads), `settings.ts`, `job.ts` (reminders and lead retries); the routes
  in `index.ts`. The reward itself is billing's: `functions/src/billing/referrals.ts`. The states:
  `functions/src/machines/enquiries.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/enquiries/` — `EnquiriesPage.tsx` (the list, the day's follow-ups, the form),
  `EnquiryPage.tsx` (one enquiry), `EnquiriesOverview.tsx`, `EnquirySettings.tsx`, `FacebookLeads.tsx`;
  `apps/web/src/member/Referral.tsx` (the member's invitation card); `apps/web/src/data/enquiries.ts`; the words in
  `apps/web/src/strings/enquiries.ts`. _Make an enquiry_ on a website submission is in
  `apps/web/src/admin/website/Submissions.tsx`; registering from an enquiry is the member form
  (`apps/web/src/admin/members/Members.tsx`).
- Website: `apps/site/refer/index.html` and `apps/site/src/refer.ts` (the referral page).
- Help: the _Enquiries and refer a friend_ guide (`apps/web/src/help/guides/enquiries.ts`).

## 1. The module and who uses it

Everything here is the **`enquiries` module** (_Enquiries_, docs/MODULE_SWITCHES.md). It came after
the switches, so it is **Off on the live project until a Super Admin switches it on** (`isNew`, D37), for the
organization or for one branch to try first; it is On in the emulators. Where it is off at a branch, its actions are
refused there (`MODULE_OFF`), the website's enquiries for it stay in Members & enquiries → Enquiries → Submissions, its follow-ups are not
reminded, its referral links say they are not available, and its members see no invitation card.

| Permission                                 | Who holds it                                                      | What it gives                                                                            |
| ------------------------------------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `enquiries.view`                           | Branch Owner, Senior Librarian, Librarian (and every Super Admin) | the branch's enquiries, follow-ups and the overview                                      |
| `enquiries.manage`                         | the same                                                          | adding, changing and moving enquiries, follow-ups, _Make an enquiry_ from the website    |
| `members.manage` as well                   | the same roles                                                    | registering a member from an enquiry, linking or unlinking one                           |
| `config.manage` (Owners with every branch) |                                                                   | _Enquiry settings_: the website's enquiries coming in by themselves, the referral reward |
| Super Admin                                |                                                                   | _Facebook leads_: the page, its keys and which form goes to which branch                 |

Each is checked at the enquiry's own branch. The menu has **Enquiries** (`/ops/enquiries`; one enquiry at
`/ops/enquiries/{id}`; the day's follow-ups at `?view=DUE`) and **Enquiries overview** (`/ops/enquiries-overview`) in
the _Enquiries_ group, beside Members & enquiries → Enquiries → Submissions; **Enquiry settings** (`/admin/settings/enquiries`) and
**Facebook leads** (`/admin/settings/facebook-leads`) under Master Control.

## 2. Enquiries and follow-ups

An enquiry belongs to **one branch** and holds: where they heard of the library (**source**: walk-in, phone call,
website, QR code, referral, Facebook, Instagram, other), **name**, **mobile** (stored as `+91…`; optional when there is
an email), **email**, **interests** (children, adults, a plan), **notes**, its **owner** (someone who holds
`enquiries.manage` at the branch, or nobody), who **referred** them (a member), and where it was **taken in from**
(a website submission, a lead, a referral link; none when staff added it).

The sources offered, and the reasons an enquiry is lost, are the organisation's lists under **Settings → Master
Control → Enquiry lists** (`orgs/{o}/config/control` `enquiryLists`, D95): the standard ones can be switched off, and
up to 30 of its own added. Staff choose from the choices switched on; an enquiry keeps a source or reason switched off
later, and one taken in by itself (website, referral, lead) keeps its own source whatever the list says. The overview
counts by every source on the list and any an enquiry still has.

**Statuses** (`enquiryMachine`):

| From                                                                                                    | May move to                                  |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| New                                                                                                     | Contacted, Visit booked, Lost, Joined        |
| Contacted                                                                                               | Visit booked, Lost, Joined                   |
| Visit booked                                                                                            | Contacted, Lost, Joined                      |
| Lost (with a reason: price, distance, no response, joined elsewhere, not interested, other; and a note) | Contacted (they asked again), Joined         |
| Joined                                                                                                  | Contacted (only by unlinking the member, §3) |

_Joined_ comes only from making them a member or linking one (§3). _Book a visit_ takes the day, which becomes a
follow-up. Moving to _Lost_ or _Joined_ closes the open follow-ups. Each change raises the enquiry's **version**; a
change from a screen showing an older one is refused (`CHANGED_MEANWHILE`).

**Duplicates by mobile number.** Adding (or changing the number of) an enquiry whose number already has an **open
enquiry anywhere in the organization**, or belongs to a **member**, is refused with `DUPLICATE_ENQUIRY`: it names the
person only when the one adding may see that enquiry (`enquiries.view` at its branch); an enquiry at another branch is
"someone … at another branch" (ask that branch). Staff can open that one, or _Add it anyway_. The enquiry's page lists
the other enquiries with the same number the reader may see, and names the member who has it only for a reader with
`members.view` at that member's home branch. Enquiries that come in by themselves (website, referral page, lead
forms) never make a second open record: someone who already has an open enquiry gets a line in its notes
("asked again (Website): …"), and its referrer if it had none.

**Follow-ups** (`enquiryFollowUps`, `followUpMachine`: open, done, closed) have a **day** (today or later) and what to
do. _Done_ asks what came of it and offers the next one; the first one done on a _New_ enquiry makes it _Contacted_.
The list shows each enquiry's next follow-up.

**The day's list** (_Due today_, `enquiries-due`; with "All branches" picked, D181, every branch's where Enquiries is On, for someone with every branch): the branch's open follow-ups due today (all of them, up to 500)
and the **latest 300 overdue** ones, marked, everyone's or _Only mine_ (filtered in the query, so mine are never cut by
others'). When more are overdue the list says so (`moreOverdue`): the older ones still show on their enquiries, under
_Open_. Today's are read apart from the overdue ones, so a long backlog never hides them.

**Reminders** (`job.ts`, the hourly enquiries job, from 9 am India time): each follow-up due today or overdue sends its
owner (with no owner: everyone who holds `enquiries.manage` at the branch) a notice, **once a day** (keyed by the
follow-up and the day). The job goes branch by branch (skipping those where the module is off) and reads only the
follow-ups whose **`remindOn`** (set to the due day when written) is today or earlier, in pages of 400; a reminded one
gets `remindOn` = tomorrow, so the next page and the next run move on and a backlog of any size is worked through, at
most 25 pages a branch a run. Notices are the notification list's `enquiry_follow_up` (also sent when someone else gives a
member of staff an enquiry) and `enquiry_new` (an enquiry that came in by itself, to those who follow up the
branch's enquiries); organizations choose their channels under Settings → Notifications (D33).

## 3. Making them a member

**Make them a member** on the enquiry opens the member form filled in with the name, mobile and email; the person
adds what is missing (date of birth, a guardian for a child…) and _Register member_ calls `enquiries-convert`, which in
**one transaction** registers the member exactly as Members → Register would (same checks, same number, same audit)
and marks the enquiry **joined**, linked to the new member (`enquiry.member`, and `member.enquiryId`). It needs
`enquiries.manage` at the enquiry's branch and `members.manage` at the new member's home branch.

Someone who joined another way (at the desk, in the member app) is **linked** with _Link a member who joined_: the
enquiry is joined and points to them. A member may be linked to one enquiry only (`MEMBER_LINKED`); a closed
membership can't be linked. _Unlink the member_ (asked first) puts the enquiry back to _Contacted_ and takes off the
referral it brought, unless the referrer's reward was already given for them (`REWARD_GIVEN`).

Either way, when the enquiry has a referrer, the new member's record keeps it (`member.referral`: the referrer, the
enquiry, and the **reward in effect at the referrer's home branch at that moment**, the one their invitation card
promises; nothing when the member had paid before, as they joined before the referral counted). §5 says what happens
next.

## 4. The website's enquiries

A **membership enquiry** sent on the website for a branch (Members & enquiries → Enquiries → Submissions, docs/SITE.md) can become an enquiry:

- **By hand:** the submission's page has _Make an enquiry_ (for those who hold `enquiries.manage` at its branch, where
  the module is On **at the submission's branch**, whichever branch the console has open; `enquiries-fromWebsite`
  refuses `MODULE_OFF` there too). It makes the enquiry (source _Website_, interests from who it is for, the message
  as notes), or adds a note to the open one with that number, marks the submission followed up and links to the
  enquiry. The submission keeps the branch of the enquiry it went to (`enquiryBranchId`): one added to another
  branch's open enquiry says so, with a link only for those who may see that branch's enquiries.
- **By themselves:** where _Website enquiries become enquiries by themselves_ is on for the branch (Enquiry settings,
  §6), a trigger on new submissions (`enquiries.fromWebsite` in `functions/src/index.ts`) does the same as soon as one arrives, and tells those who
  follow up the branch's enquiries. One that can't be taken in (the branch closed meanwhile) stays in Submissions.

Each submission is taken in **once** (`enquirySources/web_{submissionId}`, created in the same transaction), however
often the trigger runs or the button is pressed.

Whatever brought it in (the website, the referral page, a lead form), a note added to an open enquiry at **another
branch** is announced to the people who follow up **that** branch's enquiries, since it is theirs to call.

## 5. Refer a friend

**The member's link.** Where the module is On at a member's home branch and the membership is active, the member
area's profile page shows **Invite a friend**: the member's link to the website's referral page,
`storymaze.in/refer?c={code}`, with _Share_ (the phone's share sheet) or _Copy link_, its **QR code** (drawn in the
browser), the reward their home branch gives, how many friends asked through them and joined, and their rewards. The
code is made the first time it is asked for (`me-referral`): 8 letters and digits that can't be mistaken for one
another when read out, unique across StoryMaze (`referralCodes/{code}`, created in the same transaction as the member's
`referralCode`). Deleting a member added by mistake (D36) frees their code.

**The referral page** (`apps/site/refer/index.html`, `noindex`; `GET` and `POST /api/refer`, a Hosting rewrite to
`sitePublic`, which hands the path to `enquiries/referrals.ts`):

- `GET ?c={code}` gives the library's name and branding, the **first name** of the member who invited them (nothing
  else of theirs) and the branches the friend may choose (in use, with the module On), the referrer's home branch
  chosen to start with. The link works while the module is On at the referrer's home branch and their membership is
  active: a code that is unknown, a membership not active or a branch where the module is off all read the same,
  _This invitation link can't be used_.
- `POST` takes the friend's name, mobile (needed), email, branch, who it is for and a message: an enquiry at that
  branch, source _Referral_, with the referrer recorded (or a note on their open enquiry, which gains the referrer if
  it had none), and a notice to those who follow up the branch's enquiries. The referrer's own number is refused.
- **Spam guard and limits**, as the feedback page: a field people can't see (`website`) that robots fill in (thanked,
  nothing kept), and hourly limits counted for every try (`REFER_LIMITS`): **10 per visitor, 30 per link and 300 for
  everyone together** (every library); over them, `429` with a plain message. The `GET` has its own, counted before
  anything is read: **60 per visitor and 3,000 for everyone together** an hour. A visitor is their address hashed with
  the day.
- Built with DOM calls and `textContent` only; a logo only from an `https://` address.

Staff adding a referred friend at the counter choose _Referral_ and type the referrer's **membership number**.

**The reward** (Enquiry settings, §6): none, **an amount off** the referrer's next plan (whole rupees, ₹1 to ₹10,000,
kept in paise), or **extra days** on it (1 to 366). The rule is the one in effect at the **referrer's home branch**
when the friend joined (§3), the one their card showed, so changing it later doesn't change what was promised. It is **given once, at the friend's
first payment** (`billing/referrals.ts`, in the payment's own transaction): a reward record
(`referralRewards/{friendMemberId}`, so there can only ever be one per friend) is made available to the referrer and
the friend's `referral.grantedAt` is set; later payments find it given. The referrer's **next plan** (new or renewal)
takes every available reward, at most 10 a plan: amounts come off its price (never below nothing; a reward the price
can't hold in full is used up all the same) and the days are added to its end. The rewards are **used** when that plan
is paid. Both are audited with the plan (`referralRewards` in `subscription.create`). At the counter the sale dialog
asks `subscriptions-rewards` (`subscriptions.manage` at the member's home branch) for the member's available rewards,
shows them and takes them off the total it sends, so the payment taken matches the plan's price; a reward used
meanwhile makes the server refuse the old total and the dialog reads them again.

## 6. Settings (Settings → Member settings → Enquiry settings)

`config/enquiries`, audited (`config.enquiries`, `config.enquiries.branch`); for Owners with every branch
(`config.manage`):

| Setting                                                          | Standard |     |
| ---------------------------------------------------------------- | -------- | --- |
| Website enquiries become enquiries by themselves (`websiteAuto`) | Off      | §4  |
| Refer-a-friend reward (`reward`)                                 | None     | §5  |

Each branch may have its own value of either (D31): _Follow the organization again_ removes it. For the branch chosen,
the page says whether it follows the organization (and what that is) or has its own.

## 7. Facebook and Instagram lead ads (Settings → Platform → Facebook leads)

A Super Admin connects the organization's **Facebook page** (which also serves its Instagram lead ads):

- the **page id**, a **page access token** (with `leads_retrieval` and `pages_manage_metadata`), the **Meta app's
  secret** and a **verify token** of their choosing. The three keys are **sealed** with `core/secrets.ts`
  (`orgs/{orgId}/private/metaLeads`, closed to every browser) and never shown again: the page says only whether each is
  saved, and a blank field keeps the saved one. The app secret is a setting of its own (D50).
- **which lead form's people go to which branch**, and a branch for forms not listed. _Check with Facebook_ reads the
  page's name and its lead forms with the saved token, to choose from.
- **Leads come in** only when switched on, which needs all three keys and a branch for every form (or a default one).
  Until then the feature is off.

**The webhook** is `https://asia-south1-{project}.cloudfunctions.net/metaLeadsWebhook?o={orgId}` (the page shows it,
to copy into the Meta app). `GET` answers Meta's check with the verify token; `POST` carries new leads and must be
**signed with the app secret** (`X-Hub-Signature-256`, compared in constant time on the raw body; a bad signature is
`401` and nothing is read further). For each `leadgen` change of the connected page:

1. the lead is **noted once** (`metaLeads/{leadgen id}`, created in a transaction: Meta sends some leads twice, and a
   repeat finds it noted and does nothing), then Meta is answered `200`;
2. **after that commit** (D24) its answers are fetched from the Graph API (`/{leadgen id}`, with the page token and
   `appsecret_proof`), and in one transaction an enquiry is made at the form's branch (source _Facebook_ or
   _Instagram_; the standard questions by name, other answers in the notes), or a note added to their open one; the
   lead is marked done and the branch's people told.

A lead whose details can't be fetched counts a try and waits longer each time (5, 10, 20… minutes); the hourly
enquiries job tries it again. After **5 tries** it is _Failed_ and shown with the reason under _Recent leads_, where a
Super Admin can _Retry_ it (`metaLeadMachine`: received, done, failed). The webhook has no hourly limit of its own:
its gate is the signature (anything unsigned is refused after two reads), and counting calls would cost a write each.

What the owner does at Meta is in [DEPLOYMENT.md](DEPLOYMENT.md) (Facebook and Instagram lead ads).

## 8. The overview

**Enquiries overview** shows, for one branch or every branch where the module is On (with access to all of them; the
call then sends no branch, and branches where it is off are left out of the figures), over the last 1, 3, 6 or 12
months: how many enquiries came in, joined, were lost and are still open, and the **share that joined** — **per
source** and **per member of staff** (enquiries given to them, joined, lost). Enquiries count in the **month they came
in**: each change moves that month's figures (`enquiryStats/{branchId}_{month}`, increments in the change's own
transaction, the enquiry's contribution taken away as it was and added as it is), so the page reads one document per
branch and month, however many enquiries there are. A member of staff's name is the one they had at their last change.

## 9. Actions

| Action                                                               | Kind                                                                                   | Permission                                                               | Input                                                                                                                             |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `enquiries-list`                                                     | query                                                                                  | `enquiries.view` at the branch (`branchId: null`: at every branch, D181) | `orgId, branchId` (or `null`: every branch where Enquiries is On), `view` (`OPEN`, `ALL` or a status), `limit`                    |
| `enquiries-form`                                                     | query                                                                                  | `enquiries.view` at the branch                                           | `orgId, branchId` → owners and active plans                                                                                       |
| `enquiries-get`                                                      | query                                                                                  | `enquiries.view` at the enquiry's branch                                 | `orgId, enquiryId` → the enquiry, its follow-ups, same-number enquiries and member                                                |
| `enquiries-due`                                                      | query                                                                                  | `enquiries.view` at the branch                                           | `orgId, branchId, mine` → today's, the latest 300 overdue, `moreOverdue`                                                          |
| `enquiries-overview`                                                 | query                                                                                  | `enquiries.view` at the branch (or, without one, every branch)           | `orgId, branchId?, months`                                                                                                        |
| `enquiries-create`                                                   | command, audited `enquiry.create`                                                      | `enquiries.manage` at the branch                                         | `orgId, branchId, source, name, phone, email, interests, notes, ownerUid, referrerCode, followUpOn, followUpNote, allowDuplicate` |
| `enquiries-update`                                                   | command, audited `enquiry.update`                                                      | `enquiries.manage` at the enquiry's branch                               | as above with `enquiryId, version`                                                                                                |
| `enquiries-setStatus`                                                | command, audited `enquiry.status`                                                      | as above                                                                 | `orgId, enquiryId, status` (`CONTACTED`, `VISIT_BOOKED`, `LOST`), `lostReason, note, visitOn`                                     |
| `enquiries-addFollowUp` / `enquiries-doneFollowUp`                   | command, audited `enquiry.addFollowUp` / `enquiry.followUpDone`                        | as above                                                                 | `orgId, enquiryId, dueOn, note` / `orgId, followUpId, outcome, next`                                                              |
| `enquiries-convert`                                                  | command, audited `enquiry.convert` and `member.register`                               | as above and `members.manage` at the home branch                         | the member form's fields with `enquiryId, homeBranchId`                                                                           |
| `enquiries-linkMember` / `enquiries-unlinkMember`                    | command, audited `enquiry.linkMember` / `enquiry.unlinkMember`                         | as above, at the member's home branch                                    | `orgId, enquiryId, memberId` / `orgId, enquiryId`                                                                                 |
| `enquiries-fromWebsite`                                              | command, audited `enquiry.create` (or `enquiry.askedAgain`)                            | `enquiries.manage` at the submission's branch, the module On there       | `orgId, submissionId, ownerUid`                                                                                                   |
| `enquiries-settings` / `-saveSettings` / `-saveBranchSettings`       | query / commands, audited `config.enquiries*`                                          | `config.manage`                                                          | `orgId[, branchId], websiteAuto, reward`                                                                                          |
| `enquiries-metaSettings` / `-metaSave` / `-metaCheck` / `-metaRetry` | query / command / query / command, audited `config.metaLeads` / `config.metaLeadRetry` | Super Admin                                                              | §7                                                                                                                                |
| `me-referral`                                                        | query, limit 60 an hour                                                                | the member's own account, at their home branch                           | `orgId, branchId, memberId`                                                                                                       |
| `subscriptions-rewards`                                              | query (billing)                                                                        | `subscriptions.manage` at the member's home branch                       | `orgId, memberId` → count, discountMinor, bonusDays (§5)                                                                          |
| `GET` / `POST /api/refer`                                            | the website's page, no sign-in, hourly limits (§5)                                     |                                                                          |                                                                                                                                   |
| `metaLeadsWebhook`                                                   | Meta's webhook (§7)                                                                    | the app secret's signature                                               |                                                                                                                                   |

Every `enquiries-*` action and `me-referral` is in the `enquiries` module. Refusals in plain words:
`DUPLICATE_ENQUIRY`, `ENQUIRY_CLOSED`, `FOLLOW_UP_DONE`, `MEMBER_LINKED`, `REWARD_GIVEN`, `META_NOT_CONFIGURED`,
`META_ERROR`, `CHANGED_MEANWHILE`, `BRANCH_ARCHIVED`.

## 10. Data and indexes

| Where                                       | Holds                                                                                                                                                                                                                                                |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orgs/{o}/enquiries/{id}`                   | branchId, source, name, phone, email, interests, notes, owner{uid, name}, status, lostReason, lostNote, member{id, code, name}, referrer{memberId, name, code, branchId}, origin, nextFollowUp{id, dueOn}, month, version, created/updated/status at |
| `orgs/{o}/enquiryFollowUps/{id}`            | enquiryId, branchId, name, phone, owner, dueOn, note, status (`OPEN`, `DONE`, `CANCELLED`), outcome, remindOn (the next day to remind), remindedOn, done at and by                                                                                   |
| `orgs/{o}/enquiryStats/{branchId}_{month}`  | branchId, month, sources.{source}{created, joined, lost}, owners.{uid}{assigned, joined, lost, name}                                                                                                                                                 |
| `orgs/{o}/enquirySources/{web_… or meta_…}` | the enquiry a submission or lead was taken into (each once)                                                                                                                                                                                          |
| `orgs/{o}/referralRewards/{friendMemberId}` | referrerMemberId, branchId, friend's id, name and number, enquiryId, terms, status (`AVAILABLE`, `USED`), paymentId, subscriptionId, granted and used at                                                                                             |
| `orgs/{o}/members/{id}`                     | `referralCode`, `enquiryId`, `referral`{referrerMemberId, referrerName, referrerBranchId, enquiryId, reward, grantedAt}                                                                                                                              |
| `referralCodes/{code}`                      | orgId, memberId                                                                                                                                                                                                                                      |
| `orgs/{o}/config/enquiries`                 | websiteAuto, reward, branches.{branchId} (D31)                                                                                                                                                                                                       |
| `orgs/{o}/config/metaLeads`                 | enabled, pageId, pageName, defaultBranchId, forms.{formId}{branchId, name}                                                                                                                                                                           |
| `orgs/{o}/private/metaLeads`                | pageToken, appSecret, verifyToken — sealed                                                                                                                                                                                                           |
| `orgs/{o}/metaLeads/{leadgenId}`            | status, formId, adId, branchId, enquiryId, tries, error, nextTryAt, received at                                                                                                                                                                      |

All are read and written only by the functions (the rules deny clients; `config/*` is readable in the organization, as
every config document, and holds no key; a rules test checks the rest). Composite indexes
(`firebase/firestore.indexes.json`): `enquiries` (`branchId`, `status`, `createdAt` desc) and (`branchId`, `createdAt`
desc); `enquiryFollowUps` (`branchId`, `status`, `dueOn` desc) and (`branchId`, `status`, `owner.uid`, `dueOn` desc)
for the overdue part of the day's list (today's part is equalities only), (`branchId`, `status`, `remindOn`) for the
reminders and (`enquiryId`, `dueOn` desc); `enquiryStats` (`branchId`, `month`); `metaLeads` (`status`, `nextTryAt`).
