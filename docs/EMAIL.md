# Stories — Email and the notification list

Stories tells people about what happens to them in three ways: a notice in the staff console (in the app), a
WhatsApp message ([WHATSAPP.md](WHATSAPP.md)) and an email. This page covers the email channel and the one list of
notifications that decides, for every notification, which of the three it may use and which it does.

- §1 Setting email up (Super Admins, Master control → Email)
- §2 The notification list and its settings (Master control → Notifications)
- §3 How an email is sent reliably
- §4 What an email looks like
- §5 Turning email on, step by step
- §6 The daily summary (for later)
- §7 For developers

Email is **off until it is set up**: with nothing saved, or switched off, Stories queues and sends no email and
everything else works as before (docs/DECISIONS.md D32).

## 1. Setting email up (Master control → Email)

One sender serves every organization: Stories sends through **ZeptoMail**, Zoho's service for emails an application
sends (receipts, reminders), from a domain Stories has verified there. A Super Admin sets it up under
**Master control → Email** (`/admin/settings/email`):

| Setting | What it does |
|---|---|
| Send emails | On: emails go out. Off: none is sent and none is kept waiting; the notification settings stay. |
| Sender name | The sender of Stories' own emails (the test email). An organization's emails show the organization's short name from Branding, else its full name (§4). |
| Sender address | An address on the domain verified in ZeptoMail, e.g. `notifications@storiesforall.in`. Replies go to the branch's email when it has one. |
| ZeptoMail region | `api.zeptomail.in` (India, zeptomail.zoho.in), `.com` or `.eu`: where the ZeptoMail account was made. |
| API key (send-mail token) | The Mail Agent's Send Mail token. Write-only: it is sealed when saved (`core/secrets.ts`, D23) and never shown again; the page says only that one is set. Left empty, the saved one is kept. A key that can no longer be opened is reported, and has to be pasted again. |
| Send a test email | Sends one email with the saved settings, even while email is off, to the address given or the Super Admin's own. A refusal is shown in plain words (a wrong key: "The email service refused the API key …"). |

Email can be switched on only with an address and a key. The settings are in `platform/email` (no client can read
it: the rules deny it); every save is in the platform audit log (`email.settings`, before and after, whether the key
changed, never the key).

On the emulators and in the tests no email leaves the computer: a log-only provider writes each email (without its
body) to the functions log and keeps it for the tests (`messaging/emailProvider.ts LogOnlyEmailProvider`); the page
says so.

**Two more switches** decide whether an organization's emails go out:

- the **Email** module (Master control → Modules; docs/MODULE_SWITCHES.md), per organization and branch. It is new,
  so it starts **Off** on the live project until a Super Admin switches it on;
- the organization's choice of emails under **Master control → Notifications** (§2). Every email starts off.

## 2. The notification list (Master control → Notifications)

Every notification Stories sends is declared once, in `functions/src/core/notifyRegistry.ts` (`NOTIFY_EVENTS`): its
name, when it is sent and to whom, the values its wording can use, and for each channel it may use (in the app,
WhatsApp, email) whether that channel is on as standard, and the wording (WhatsApp's template, an email's subject and
body). The WhatsApp list (`messaging/events.ts EVENTS`) and the console's notices (`core/notify.ts`) are read from
it, so nothing is listed twice.

| Group | Notifications | Channels (standard) |
|---|---|---|
| Members | welcome, plan activated, plan ending soon (renewal reminder), payment link, refund, books issued and returned, reservation ready, deliveries and the others in [WHATSAPP.md](WHATSAPP.md) Part 3 | WhatsApp on (still needs the branch's template switched on) |
| Members, email | **payment receipt**, **plan renewed**, **plan ending soon** | email off |
| Staff | leave decided, leave recorded or cancelled, attendance changed, payroll approved or sent back, **payslip ready**, letter issued or withdrawn, document checked, blog post published, action point from a weekly review, website enquiry, cash handed over and received or sent back, a cash count that differs (docs/CASHBOOK.md), an expense to approve and one approved, rejected or paid, bills due (docs/EXPENSES.md) | in the app on, WhatsApp copy on; email off for leave decided and payslip ready |
| Staff, not sent yet | staff invite, daily summary (§6) | email off |
| Vendors | **purchase order to the vendor** (to the vendor's address, with the order attached as a PDF; docs/PURCHASING.md §6) | email off |
| Alerts for managers | payments need a look, WhatsApp messages failing, emails failing | in the app, always (can't be switched off); WhatsApp copy on for payments |

Who gets each one is shown on the page (the member, or a child's guardian; the person it is about; those who hold a
permission at the branch; the people chosen under Connections).

**The page** lists the notifications by group with a switch per channel:

- **The whole organization:** what the organization chooses. Unchanged, a channel is on or off as the list says.
- **A branch:** each channel follows the organization (**Comes from: organisation**) or is on or off for that branch
  (**Comes from: this branch**); "Follow the organization" removes the branch's own choice (D31, `core/overrides.ts`).
- **Email wording** (the organization's only): the subject and the email, with the values listed (click one to put
  it in), a preview with example values, and **Use the standard wording**. A wording may use only its event's values
  and `{{organization_name}}`, `{{branch_name}}`; anything else is refused before saving and by the server.
- **Recent emails:** the latest 50, with the masked address, the status (waiting, sent, not sent, failed), the tries
  and the reason.

Who may change them: `config.manage` with all branches (Branch Owner with all branches), both the organization's
choices and a branch's own: it is an organization-wide permission, so someone who works at one branch only (a Branch
Owner of that branch) can't change that branch's either. Each save is one transaction with its audit entry
(`config.notifications`, or `config.notifications.branch` with the branch; before and after of what changed, kept
apart as D22 says). Only what changed is sent and written; a save that changes nothing writes nothing.

Where it is kept: `orgs/{o}/config/notifications`: `events.{event}` holds the organization's choices
(`inApp`, `whatsapp`, `email`: true or false; `subject`, `body`) and `branches.{b}.{event}` a branch's own channel
choices. The server keeps a copy for a minute (`core/notifySettings.ts`, at most 500 organizations per server): the
server that saved a change reads it again at once, the others within a minute.

- **Before a transaction:** whatever may notify reads the settings first, so a notice or message written inside it
  follows them: each command whose input names its organization (the command pipeline does it), `notifyNew` and
  `queueEventsNow`, and the paths that run outside such a command: an online payment (Razorpay's webhook, a member's
  or the nightly check, `applyGatewayPayment`) and publishing a blog post.
- **In the app:** a staff notice follows the settings read then (if they could not be read: the last copy, else the
  standard choices).
- **WhatsApp and email:** a message is left out when the settings read then say its channel is off. Where they
  weren't read (the read failed, or a path that didn't read them) it is queued all the same, so a wanted message is
  never lost. The senders read the settings **afresh** when they send, never from the copy, and drop a message whose
  channel is off; a staff notice's WhatsApp copy is checked against its own notice. If the settings can't be read
  then, the message is tried again later (§3), never dropped.

**How the channels combine with what was there before:**

- **In the app:** a staff notice is written when the event's in-app channel is on for its branch (on as standard).
- **WhatsApp:** a message is queued when the event's WhatsApp channel is on here **and** the branch has switched the
  template on (Master control → WhatsApp, the switchboard). The standard is on, so the branch's switches decide, as
  before. A staff notice's WhatsApp copy uses the `staff_alert` template and follows the event's WhatsApp channel
  (it carries its notice's event and branch, so the sender checks that channel again).
- **Email:** an email is queued when the event's email channel is on here (or the settings weren't read: then the
  sender decides); it goes out only if the channel is on when it is sent, email is set up and on (§1) and the Email
  module is on.

## 3. Sending reliably

An email is queued in the **same transaction** as the change it reports (a leave decision's email with the
decision; the *payment receipt* is the one exception: the payment marks it pending in its transaction, and its PDF is
made and attached after the commit, then the email queued once, docs/INVOICES.md §2), into `orgs/{o}/emailOutbox/{id}`, and sent **after the commit** by the
Firestore trigger `email-send` (D24). A command that fails or is refused queues nothing; a replayed command queues
nothing again (its result is replayed; notices and messages are keyed by the request).

Sending follows the same steps as WhatsApp (`core/outbox.ts`, shared by both outboxes):

1. The send claims the email (QUEUED → SENDING), counting the try.
2. It **drops** (deletes) an email that can no longer go out: email not set up or switched off, the Email module not
   On where the email is about, or the event off for email (switched off since it was queued, or queued where the
   settings weren't read). It reads the notification settings and the module switches afresh for this; when they
   can't be read, that is an error on our side and the email is tried again (step 5).
3. It finds the address: a member's own email, else their guardian's (a child); a staff member's sign-in email; for an
   email to someone outside Stories (a vendor), the address it was queued with. Without one the email is kept as
   SKIPPED ("No email address"). An email queued with a file (a purchase order's PDF, kept in the file register)
   reads it from Storage and sends it attached; a file that can't be read is an error on our side, tried again.
4. It renders the email (§4) and calls ZeptoMail (`POST https://{region}/v1.1/email`).
5. SENT, with ZeptoMail's request id, the masked address and the subject. A failure that may pass (ZeptoMail couldn't
   be reached, 408, 429 or 5xx, or an error on our side) goes back to QUEUED with `nextAttemptAt` (15 minutes, then
   ×3, at most 3 hours), up to 5 tries; then, or for a refusal that won't change (a wrong key, a refused address), it
   is FAILED with the reason (the dead letter). A send that got no answer after it went (10-second timeout) is FAILED
   at once and never sent again, since ZeptoMail may have sent it.

Every outcome is saved against the status stored then: a try the maintenance job has meanwhile closed as FAILED
stays failed. The **maintenance job** (every 15 minutes) sends emails whose trigger never ran (after 10 minutes) and
retries that are due, closes sends interrupted for 15 minutes as FAILED, and **alerts**: when 5 or more of an
organization's emails failed in 24 hours, those who manage its settings (`config.manage` with all branches) get one
in-app notice a day ("emails could not be sent today"; never by email). Old emails are cleared after 90 days
(`expireAt`, a Firestore TTL policy).

The email's statuses and moves are declared in `functions/src/machines/messaging.ts`
([STATE_MACHINES.md](STATE_MACHINES.md)).

## 4. What an email looks like

`messaging/emailRender.ts` renders every email the same way, as HTML with a plain-text copy:

- **Sender:** the organization's short name (Branding), else its full name, at the one sender address; replies go to
  the branch's email when it has one.
- **Header:** the organization's logo (from Branding, https only), else its name.
- **Colour:** the organization's brand colour for the top line and the button, when white text on it is easy to read
  (4.5:1); else Stories' own.
- **Body:** the wording with its values filled in. Everything is escaped: nothing a person typed becomes HTML.
- **Button:** "Open your account" (the member area) for members; "Open in Stories" for staff, to the notice's page;
  none for a vendor (the order is attached).
- **Footer:** the organization and branch, and the reply address.

## 5. Turning email on, step by step

0. **Deploy** the backend from a clean `main` (`npm run publish:all`, docs/DEPLOYMENT.md §2). It adds the
   `email-send` trigger (the first Firestore trigger deploy can take a few minutes longer while Eventarc's
   permissions spread: run it again if it says so), the email outbox's indexes and its 90-day TTL policy. Nothing
   is sent yet: email is off, and the Email module is off on the live project.
1. **ZeptoMail** (once, by the owner): sign up at zeptomail.zoho.in, add and verify the sending domain (the DNS
   records ZeptoMail shows: SPF and DKIM; add a DMARC record if the domain has none), create a **Mail Agent**, and in
   it **SMTP/API → API** copy the **Send Mail token**.
2. **Master control → Email** (a Super Admin): sender name and address, region India, paste the token, save. Send a
   test email and check it arrives (and isn't in spam). Then tick **Send emails** and save.
3. **Master control → Modules** (a Super Admin): switch **Email messages** on for each organization that should send
   email (or for some branches).
4. **Master control → Notifications** (an Owner): switch on the emails the organization wants (payment receipt, plan
   renewed, plan ending soon, leave decided, payslip ready), word them if needed, and choose otherwise for branches
   that should differ.
5. Watch **Recent emails** on the same page for the first days.

## 6. The daily summary (for later)

The list has a **Daily summary** email (`daily_summary`, group Staff, "not sent yet"): off until an organization
switches it on, to those who see a branch's reports (`reports.view` at the branch), with the values
`employee_name`, `branch_name`, `date` and `summary`. Nothing sends it yet. The job that will build the summary
queues it once per person and day, outside a transaction:

```ts
import { queueEventsNow } from '../core/channels.js';
import { holdersAt } from '../core/notify.js';

const uids = await holdersAt(orgId, branchId, 'reports.view');
await queueEventsNow(uids.map((uid) => ({ id: `daily_${branchId}_${date}_${uid}`, orgId, branchId, event: 'daily_summary', uid, vars: { date, summary } })));
```

The ids make a second run of the job queue nothing new; while the organization hasn't switched the email on, nothing
is queued.

The summary itself is now built each morning by the `dailySummary` module (docs/INSIGHTS.md §6), which already offers
the hook for this email (`EMAIL_HOUR`, `unreadSummaries`, `markSummaryEmailed`). Joining the two, in
`functions/src/index.ts` so neither module imports the other, is the part still to do.

## 7. For developers

- **Adding a notification:** add it to `NOTIFY_EVENTS` with its channels (an email off as standard), then send it:
  - a staff notice: `notify(tx, uid, { kind, … , branchId })` or `notifyNew` in an `after` step, with a kind in
    `NOTICE_KINDS`; the in-app notice, its WhatsApp copy and its email follow the list;
  - a member's message: `queueEvent(tx, { event, orgId, branchId, memberId, vars, ref })` (`core/channels.ts`) in
    the transaction of the change, or `queueEventsNow([...])` from a job, with ids that make it once only.
  A test in `functions/test/unit/email.test.ts` checks that every notice kind has an event, every wording uses only
  its values, and every email starts off. Code that notifies or queues in a transaction outside a command whose input
  names its organization (a webhook, a job, a query that writes, a command that finds its organization in a record)
  calls `primeNotifySettings(orgId)` before the transaction.
- **Sending a message reads the settings afresh** (`readNotifySettings`), never through the copy, and lets a failed
  read throw, so the message goes down the retry path instead of being dropped.
- **The core stays apart from the messaging module (D27):** `core/channels.ts` holds the queue functions that
  `messaging/whatsapp.ts` and `messaging/email.ts` register when they load; the functions' entry point loads both
  (and the tests load them in `test/setup.ts`). A channel that isn't registered logs an error and queues nothing.
- **Actions** (admin router, core module, so they work before the Email module is on): `email-settings` (query),
  `email-saveSettings` (command), `email-sendTest` (a query that sends one email), all for Super Admins;
  `notifications-overview` (query), `notifications-set` (command), `notifications-emailLog` (query), all for
  `config.manage` with all branches. Errors: `EMAIL_NOT_CONFIGURED` (a test before the sender is saved),
  `EMAIL_ERROR` (ZeptoMail refused the test).
- **Sign-in codes** (the second sign-in step, docs/RBAC.md §4.2) are not notifications: `signin-sendCode`
  (`platform/secondStep.ts`) sends each one at once through the same sender, never queued or retried (a code is only
  good for minutes; the person asks again), and only needs email set up and switched on here: the Email module and
  the notification choices of an organization don't apply. Email being set up (`emailSetUp`: switched on, a sender and
  a key saved) is also what switches the step on. In the emulators the code is in the functions log.
- **Files:** `core/notifyRegistry.ts`, `core/notifySettings.ts`, `core/channels.ts`, `core/outbox.ts`;
  `messaging/email.ts` (queue, send, maintenance, alert, trigger), `emailProvider.ts`, `emailRender.ts`,
  `emailSettings.ts`, `notifications.ts`; web `apps/web/src/admin/control/Email.tsx`, `Notifications.tsx`,
  `data/email.ts`, `strings/email.ts`.
- **Tests:** `functions/test/emulator/email.test.ts` (settings, the switches, branch choices, replays, audit, sends
  after the commit only, retries and the dead letter, nothing sent while email is off, the receipt and renewal
  emails, a server that hasn't read the settings: an online payment's receipt, the sender's own read and a read that
  fails, publishing a post, the copy's size), `functions/test/emulator/whatsapp.test.ts` (a staff notice's copy
  checked again when sent), `functions/test/unit/email.test.ts`, `apps/web/src/test/emailPages.test.tsx`.
