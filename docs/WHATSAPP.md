# StoryMaze — WhatsApp messages

StoryMaze can send members and staff WhatsApp messages from a branch's own WhatsApp Business number, through Meta's
**WhatsApp Cloud API**:

- welcomes and plan activations;
- renewal reminders;
- issued and returned books, and reservations ready to collect;
- payment links and refunds;
- staff notifications.

Each branch connects its number by entering **three values** from Meta. Each message has its own **editable
template**.

- **Who sets it up:** a branch manager, franchise owner or head office (permission `messaging.manage`).
- **Where:** **Admin → Settings → WhatsApp**, for the branch chosen at the top of the page.

---

## Part 1 — Set up WhatsApp in Meta (once per business, about 30 minutes)

You need:

- a Facebook account;
- the business's details (name, address, website or social page);
- a **phone number for WhatsApp Business**: a mobile or landline that can receive an SMS or call. It must **not**
  already be on the WhatsApp or WhatsApp Business app. Delete it from the app first, or use a new number.

### Step 1. Create a business portfolio

1. Go to **business.facebook.com** and sign in.
2. Create a business portfolio (Business Manager) with your library's legal name and details.
3. _Recommended:_ in **Business settings → Security centre**, start **Business verification**. Unverified businesses
   can message only 250 people a day; verification raises this to 1,000 and more.

### Step 2. Create a Meta app with WhatsApp

1. Go to **developers.facebook.com → My apps → Create app**.
2. For the use case, choose **"Connect with customers through WhatsApp"** (or _Other → Business_), and pick your
   business portfolio.
3. In the app, open **WhatsApp → API Setup**. Meta creates a WhatsApp Business Account (WABA) and a free _test
   number_.

### Step 3. Add your real phone number

1. **WhatsApp → API Setup → Add phone number.**
2. Enter the display name (usually your library or branch name; Meta reviews it) and the category.
3. Enter the number and verify it with the code Meta sends by SMS or voice call.
4. Repeat for each branch that will have its own number. Branches can also share one number.

### Step 4. Note the two IDs

On **WhatsApp → API Setup**, select your number in the _From_ list. Copy:

- **Phone number ID**: a long number. This is per number, so each branch has its own.
- **WhatsApp Business Account ID**: shown just below it. All branches in the same WABA share it.

### Step 5. Create a permanent access token

The token on the API Setup page expires after 24 hours. Use a **System User** token, which doesn't expire:

1. **business.facebook.com → Business settings → Users → System users → Add.** Give it a name (e.g.
   "StoryMaze") and the **Admin** role.
2. Select the system user → **Assign assets**:
   - **Apps:** your app, with **Full control**.
   - **WhatsApp accounts:** your WABA, with **Full control**.
3. Click **Generate new token**:
   - **App:** your app.
   - **Expiry:** **Never**.
   - **Permissions:** tick **`whatsapp_business_messaging`** and **`whatsapp_business_management`**.
4. Copy the token now; Meta shows it only once. Keep it like a password.

### Step 6. Copy the app secret (required)

**developers.facebook.com → your app → App settings → Basic → App secret → Show.** StoryMaze uses it to check that
delivery updates really come from Meta; without it the connection is not saved and the webhook refuses every update.

### Step 7. Add a payment method

**WhatsApp Manager → Overview → Add payment method.** Meta charges per message for business-initiated _utility_
messages, which is what these are (the birthday wishes, if a branch turns them on, are _marketing_ messages, priced
higher). Check current Indian pricing on Meta's "Pricing" page. Without a payment method,
only a small free tier is sent.

### Step 8. Make the app live

In development mode, Meta delivers only to the up-to-5 numbers listed under **API Setup → To**. When you're
ready, switch the app to **Live**: in the app dashboard, toggle _App mode_. This needs a privacy-policy URL in
**App settings → Basic**.

---

## Part 2 — Connect a branch in StoryMaze (2 minutes per branch)

1. Sign in as the branch manager (or head office). Choose the branch at the top. Open **Admin → Settings →
   WhatsApp**.
2. Under **Connection**, enter:
   - **Phone number ID** (Step 4);
   - **WhatsApp Business Account ID** (Step 4);
   - **Permanent access token** (Step 5). It is write-only: StoryMaze never shows it again, and you can leave it empty
     later to keep it;
   - **App secret** (Step 6), required. Write-only like the token: leave it empty later to keep the saved one;
   - **Language of the messages**: English (`en`) by default, or Hindi, Tamil, and so on.
3. Click **Save and check with Meta**. StoryMaze asks Meta about the number and shows _Connected: <name> · <number>_.
   A wrong value shows Meta's reason, for example _"Meta rejected the access token"_.
4. Under **Send a test message**, enter your mobile number and click **Send "hello_world"**. Every WhatsApp account
   has this Meta template, so a message within seconds means the connection works. In development mode the number
   must be one of the test recipients (Step 8).
5. **Webhook (delivery updates).** Open **Delivery updates (webhook)** and copy the **Callback URL** and **Verify
   token**. Then:
   1. In Meta, go to **your app → WhatsApp → Configuration → Webhook → Edit**, paste both and click **Verify and
      save**.
   2. Under **Webhook fields**, click **Manage** and **subscribe to `messages`** and
      **`message_template_status_update`**.

   The message log then shows _Delivered_ and _Read_, a member who replies **STOP** stops getting messages, and
   template approvals and rejections appear on the page by themselves (no need to press _Check approvals_).

   One Meta app has **one** callback URL. If several branches share the app, paste the URL of any one of them:
   delivery updates, STOP replies and approvals still reach the whole organization. The `whatsappWebhook` function
   must be deployed first, or Meta's _Verify and save_ fails.

**Other branches:**

- **Same number:** enter the same four values (the two IDs, the token and the app secret).
- **Own number:** enter that number's Phone number ID. The WABA ID and token are the same if it's in the same WABA.
- **Different business:** use that business's own values.

---

## Part 3 — Choose and word the messages (templates)

WhatsApp lets a business start a conversation only with a **template that Meta has approved**. StoryMaze has one
template per message, and each branch has its own copy:

| Message                              | Sent when                                                                                                                                                                                                                                                                                 | Values it can use                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Welcome                              | a member registers or signs up                                                                                                                                                                                                                                                            | member_name, branch_name, member_code                                  |
| Plan activated                       | a plan is paid (counter or online)                                                                                                                                                                                                                                                        | member_name, branch_name, plan_name, amount, valid_until               |
| Plan ending soon (renewal reminder)  | 7 days and 1 day before a plan ends, if not renewed                                                                                                                                                                                                                                       | member_name, branch_name, plan_name, valid_until, days_left            |
| Books issued                         | books are issued (counter or exchange)                                                                                                                                                                                                                                                    | member_name, branch_name, book_titles                                  |
| Books returned                       | books are returned                                                                                                                                                                                                                                                                        | member_name, branch_name, book_titles                                  |
| Reservation ready                    | a reserved book is set aside                                                                                                                                                                                                                                                              | member_name, branch_name, book_title, hold_until                       |
| Payment link                         | staff send an online payment link                                                                                                                                                                                                                                                         | member_name, branch_name, amount, payment_link                         |
| Refund                               | a refund is paid out or recorded                                                                                                                                                                                                                                                          | member_name, branch_name, amount                                       |
| Plan upgraded                        | a member upgrades their plan mid-term                                                                                                                                                                                                                                                     | member_name, branch_name, plan_name, amount, valid_until               |
| Plan ended                           | a plan ends and the member hasn't renewed                                                                                                                                                                                                                                                 | member_name, branch_name, plan_name                                    |
| Membership paused, resumed or closed | staff change a membership's status                                                                                                                                                                                                                                                        | member_name, branch_name, status ("paused", "active again", "closed")  |
| Book declared lost                   | a borrowed book is declared lost                                                                                                                                                                                                                                                          | member_name, branch_name, book_title, amount (replacement charge)      |
| Deposit refunded                     | the security deposit is refunded on settlement                                                                                                                                                                                                                                            | member_name, branch_name, amount                                       |
| Added to waiting list                | a book is reserved and no copy is free yet                                                                                                                                                                                                                                                | member_name, branch_name, book_title                                   |
| Reservation cancelled                | a reservation is cancelled (staff or member)                                                                                                                                                                                                                                              | member_name, branch_name, book_title                                   |
| Reservation not collected            | a held book wasn't collected in time                                                                                                                                                                                                                                                      | member_name, branch_name, book_title                                   |
| Home delivery booked                 | a delivery, pickup or exchange is booked (DELIVERY.md)                                                                                                                                                                                                                                    | member_name, branch_name, delivery_date                                |
| Books on the way                     | books leave the branch for the member                                                                                                                                                                                                                                                     | member_name, branch_name, book_titles, delivery_by                     |
| Pickup on the way                    | someone is coming to collect books                                                                                                                                                                                                                                                        | member_name, branch_name, delivery_by                                  |
| Delivery completed                   | the rider or courier completes the visit                                                                                                                                                                                                                                                  | member_name, branch_name, delivery_summary                             |
| Delivery not completed               | the visit could not be done                                                                                                                                                                                                                                                               | member_name, branch_name, reason                                       |
| Birthday wishes                      | a member's birthday (a child's to their guardian), each morning; off until chosen under Master control → Notifications (LIBRARY.md §Members, DECISIONS D46). Submitted to Meta as a **marketing** template (a greeting, not an account update), which Meta prices and limits as marketing | member_name, branch_name                                               |
| Letter or certificate issued         | staff issue a member a letter or certificate (MEMBER_LETTERS.md §3); the message says where to download it                                                                                                                                                                                | member_name, branch_name, document_title, document_number, verify_link |
| Shop order ready                     | a member's shop order is ready to collect, or is going out with their next home delivery (SHOP.md; 2026-12-19)                                                                                                                                                                            | member_name, branch_name, order_number, items, how                     |
| Staff notification                   | any in-app staff notification (leave decided, payslip ready, documents verified…)                                                                                                                                                                                                         | employee_name, title, details                                          |

The **Notifications** list shows only the messages this branch has added, one line each: name, Meta's review
status and an On/Off switch. Click a line (or **Edit**) to see and change everything about it.

**The quick way, for a whole branch (about six clicks):**

1. **Add notification → Add all** (or **Add these** beside one group). Each message is added with the wording
   StoryMaze suggests, switched off. Messages the branch already has are left as they are.
2. **Submit all to Meta.** StoryMaze first checks with Meta, so a template your WhatsApp account already has (for
   example from another branch) is linked and not sent again. It then sends every message that is still **Not
   submitted**, a few at a time, and shows how far it is. If Meta does not take some, the page lists each with
   Meta's reason; the others are sent all the same. Fix those and press the button again.
3. A few minutes later, **Check approvals**.
4. **Switch on all approved.** Messages you switched off on purpose can be switched off again one by one.

Rejected, paused and already approved messages are never sent again by **Submit all to Meta**: a rejected one needs
new wording first. Once you change the wording of a message and save it, it shows **Not submitted** again and the
button sends it. It stays **Not submitted** until then: **Check approvals** does not bring back the old Approved
or Rejected, because that was Meta's answer to the old wording.

**One message at a time, to word it your way:**

0. **Add notification** and pick the transaction from the list (grouped by Membership, Payments, Borrowing,
   Reservations, Home delivery and Staff). It opens with a default wording; **Add notification** saves it to the
   list. **Remove notification** (inside the message) takes it off the list; the template stays in Meta.
1. **Edit wording.** Change the text. Click a value chip (e.g. `{{member_name}}`) to insert it. The preview shows
   the message with sample values. Rules:
   - A message can't start or end with a value.
   - At least 3 words of your own for each value (Meta rejects templates with "too many variables for its length").
   - At most 1,024 characters.
   - Only the values listed for that message.
2. **Template name in Meta**: `stories_<message>` by default.
   - If several branches share one WABA but word a message differently, give each its own name (e.g.
     `stories_member_welcome_central`).
   - A name Meta rejected or deleted can't be reused for 30 days, so change it.
3. **Save and submit to Meta** (shown once the branch is connected) saves the wording and sends it in one go.
   StoryMaze sends it (as `{{1}}`, `{{2}}`, … with sample values) for approval in the **Utility** category (the
   birthday wishes, a greeting, in the **Marketing** category). Approval
   usually takes minutes, at most 24 hours. If Meta refuses it, the message stays open with Meta's reason: your
   wording is saved, so change what Meta asks for and press the button again. (**Save** alone keeps it for later;
   **Submit to Meta** inside the message, or **Submit all to Meta** on the list, sends it then.)
4. Click **Check approvals**. The status changes to **Approved**, or **Rejected** with Meta's reason.
5. Tick **Send this message** (the card shows **On**) or press **Switch on all approved**, then **Send test** to
   your number.

You can also create templates directly in **WhatsApp Manager → Message templates**. Use the same name and language,
and write `{{1}}`, `{{2}}`, … in the order the values first appear in StoryMaze's wording. **Check approvals** then
links them.

> Changing the wording or the name means submitting it again. Messages switched on in the last minute may take up
> to a minute to start going out.

---

## Part 4 — Members, consent and rules

- **Consent:** WhatsApp requires people to agree to get messages. Ask members at registration and mention it in your
  membership terms.
- **Opting out:**
  - A member who replies **STOP** gets no more WhatsApp messages. This needs the webhook from Part 2.
  - Staff can switch WhatsApp off or on for a member: _Edit member → Send WhatsApp updates_.
- **Who gets the message:**
  - Members get messages on their mobile number.
  - Children without a number: their **guardian** gets them.
  - Staff get messages on the phone in their employee record. Head-office staff get them from the first branch that
    sends staff notifications.
- **Quality:** Meta lowers the sending limit if many people block or report your number. Keep messages useful and
  switch off ones members don't want.

## Part 5 — Message log and troubleshooting

**Settings → WhatsApp → Message log** shows the latest 50 messages:

- **Sent / Delivered / Read** (delivered and read need the webhook). Meta's reports only move a message forward: a
  late, repeated or simultaneous one never takes it back, so a message read stays read;
- **Queued**, with a note such as "Meta answered 500. Trying again at 10:30 pm (try 2 of 5)." when a try failed in
  a way that may pass (see below);
- **Failed**, with Meta's reason;
- **Not sent**, with the reason: no mobile number, or the member opted out.

**Tries again by itself.** When Meta can't be reached, asks StoryMaze to slow down, or fails on its side (a 408
timeout, 429 "too many messages", a 5xx, or a "temporarily unavailable" error code), StoryMaze tries the message again:
after 15 minutes, then 45 minutes, 2¼ hours and 3 hours, five tries in all over about six hours. A refusal that won't
change by asking again (a bad token, a template that isn't approved, a number not on WhatsApp) fails at once, with
Meta's reason. So does a message Meta didn't answer about in time after it was sent ("… It was not sent again, in
case the message went out."): Meta may have sent it, and trying again could send it twice. A message that failed for good stays in the log as **Failed** ("… Gave up after 5 tries." when it ran out of
tries); nothing sends it again by itself.

**When messages keep failing.** If 5 or more of a branch's messages fail within 24 hours, the people who manage
WhatsApp at the branch (Branch Owner, Senior Librarian) get an in-app notification, once a day at most, with the
latest reason. It is not sent on WhatsApp, which may be what is failing. Look at the log and the table below.

| You see                                                                                                                                             | What it means / what to do                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Meta rejected the access token"                                                                                                                    | The token expired or lacks permissions: create a System User token (Step 5) and save it again.                                                                                                                                                                                                                                                                                                                                                                               |
| "Meta won't let this access token use …" / "Unsupported post request. Object with ID … does not exist, cannot be loaded due to missing permissions" | The token can't reach that ID. In Business Settings → Users → System users → your system user → **Assign assets**, give it your **WhatsApp account** (and the app) with Full control; generate the token with **both** `whatsapp_business_messaging` and `whatsapp_business_management`; check the WhatsApp Business Account ID is the one on API Setup (not the App ID or Business ID). Save the connection again: StoryMaze now checks the account and number when saving. |
| "(#131030) Recipient phone number not in allowed list"                                                                                              | The app is in development mode: add the number under API Setup → To, or make the app Live (Step 8).                                                                                                                                                                                                                                                                                                                                                                          |
| Template **Rejected: INCORRECT_CATEGORY**                                                                                                           | Meta thinks the wording is marketing rather than a transactional update (common for welcomes). Reword it as a plain account update, e.g. "Your membership at {{branch_name}} is registered. Member ID: {{member_code}}. Show it at the counter to borrow books.", save and submit again (same name is fine for a rejected template).                                                                                                                                         |
| "This template has too many variables for its length"                                                                                               | Meta wants more fixed text around the values. StoryMaze now checks this as you type: write at least **3 words of your own per value** (e.g. "Hello {{member_name}}, you have borrowed {{book_titles}} from {{branch_name}} today. Please take good care of the books and enjoy reading!"), save and **Submit to Meta** again.                                                                                                                                                |
| A template was **deleted in Meta** / "content is being deleted" when submitting                                                                     | Meta blocks a deleted template's name (in that language) for 4 weeks. Press **Check approvals** (StoryMaze marks it not submitted), open **Edit wording**, change the **Template name** (e.g. `stories_member_welcome_v2`), save and **Submit to Meta**.                                                                                                                                                                                                                     |
| Template stays **Waiting for Meta**                                                                                                                 | Utility reviews take minutes to 24 hours. Press **Check approvals**: it also tells you if a submitted template isn't in your WhatsApp account any more (sent with an older token, or deleted in Meta), or subscribe the webhook to `message_template_status_update` so it updates by itself.                                                                                                                                                                                 |
| "Template name does not exist in the translation" (132001)                                                                                          | The template isn't approved yet, or the name or language differs from Meta's. Use **Check approvals**.                                                                                                                                                                                                                                                                                                                                                                       |
| "Number of parameters does not match" (132000)                                                                                                      | The wording in Meta differs from StoryMaze's. Submit again from StoryMaze, or edit the template in Meta to match.                                                                                                                                                                                                                                                                                                                                                            |
| "Message failed to send because more than 24 hours…" (131047)                                                                                       | Only for free-form replies; StoryMaze always uses templates. Check the template is approved.                                                                                                                                                                                                                                                                                                                                                                                 |
| "(#131026) Message undeliverable"                                                                                                                   | The number isn't on WhatsApp, or the person blocked the business.                                                                                                                                                                                                                                                                                                                                                                                                            |
| Nothing in the log for a message                                                                                                                    | Is it switched **On** and is the connection enabled? Messages switched on less than a minute ago may not be queued yet.                                                                                                                                                                                                                                                                                                                                                      |

## Deploying

The backend deploy (`npm run publish:all`, docs/DEPLOYMENT.md §2) deploys two new functions: `whatsapp-send` (a Firestore trigger) and `whatsappWebhook`.

- **First deploy:** it can take a few minutes longer. The Firebase CLI turns on the _Eventarc_ API for the Firestore
  trigger; if it reports that Eventarc permissions are still propagating, wait a few minutes and run it again.
- **Region:** the trigger runs in `asia-south1`, which must be the Firestore database's region (Firebase console →
  Firestore → the database's _Location_). If the database is elsewhere, the deploy says so; change `REGION` for the
  trigger in `messaging/outbox.ts`.
- **After deploying:** connect each branch (Part 2).

## How it works (for developers)

- **Settings:**
  - Branch document `whatsapp`: `enabled`, `phoneNumberId`, `wabaId`, `displayPhone`, `verifiedName`,
    `hasAppSecret`, `language`.
  - Secrets in `orgs/{o}/branches/{b}/private/whatsapp`: `accessToken`, `appSecret`, `verifyToken`. No client can
    read them; Security Rules deny it. They are stored sealed with the sealing key (`functions/src/core/secrets.ts`,
    docs/DEPLOYMENT.md §0); ones saved before sealing are read as they are and sealed on the next save. The page
    shows the verify token (to paste into Meta; it grants nothing), never the token or the app secret. If a saved
    value can no longer be read (sealed with another key, or copied from elsewhere), the page says so
    (`secretsUnreadable`) instead of failing; saving asks for the token and app secret again and makes a new verify
    token (Meta needs it only when the webhook is verified again). Sending fails until then.
  - Templates in `orgs/{o}/branches/{b}/whatsappTemplates/{event}`.
- **The notification list:** the messages, their values and standard wording are declared once with every other
  notification in `functions/src/core/notifyRegistry.ts` (`messaging/events.ts EVENTS` is read from it). Under
  Master control → Notifications an organization, or a branch, can switch an event's WhatsApp off (docs/EMAIL.md
  §2); it is on as standard, so the switchboard below decides, as before.
- **Switchboard:** `orgs/{o}/config/whatsapp.branches.{branchId}` lists the events each branch sends. Code that
  queues messages checks it, and the notification list, through one-minute in-memory caches, so organizations
  without WhatsApp write nothing; while a cache isn't filled the message is queued and the sender decides. Sending
  reads the notification list afresh (a staff notice's copy against its notice's event and branch, which it
  carries as `notice`); if it can't be read, the message is tried again later.
- **Queue:** events are queued in the same transaction as the change they report, with `queueWhatsApp(tx, …)`,
  into `orgs/{o}/whatsappOutbox/{id}`:
  - registration (`members.ts`), payment (`subscriptions.ts writeSettlement`), issue and return (`circulation.ts`);
  - allocation (`allocation.ts`, `reservations.ts`), payment links (`online.ts`), refunds (`refunds.ts`);
  - staff notifications (`core/notify.ts`);
  - renewal reminders, from the hourly subscription sweep (`messaging/outbox.ts queueRenewalReminders`, through
    `core/channels.ts queueEventsNow`, which queues the email too when the organization has switched it on).
- **Sending:** the Firestore trigger `whatsapp-send` (`messaging/outbox.ts deliver`) runs once per queued message:
  1. It claims the message.
  2. It drops it if the branch or event is off (the switchboard, or the event's WhatsApp under Master control →
     Notifications), or WhatsApp messages is switched off for the branch under Master control → Modules (docs/MODULE_SWITCHES.md; not kept to send later). The failure alerts skip such branches too.
  3. It finds the recipient (opt-out, guardian fallback).
  4. It fills the template's values in order of first use.
  5. It calls `POST /{phone-number-id}/messages`, then marks the message SENT (with the `wamid`), FAILED or SKIPPED.

  Queued messages keep `expireAt` (+90 days): a Firestore TTL policy on `whatsappOutbox.expireAt` (deployed from
  `firebase/firestore.indexes.json`) clears old ones.

- **Retries and the dead letter:** claiming a message counts the try (`attempts`). A failed try is sorted by
  `worthRetrying` (`core/retry.ts transientStatus`: Meta couldn't be reached, 408, 429 or 5xx; or one of Meta's
  throttling and "temporarily unavailable" codes): while tries are left (`MAX_SEND_ATTEMPTS` = 5) the message goes
  back to QUEUED with `nextAttemptAt` (15 minutes, then ×3, at most 3 hours) and the reason with the time of the
  next try in `error`; otherwise it is FAILED with `failedAt`. An error on our side before Meta was asked counts as
  a try worth retrying. A send that got no answer after it went (our 10-second timeout, or a connection that broke:
  `graph` reports `NO_ANSWER`, apart from `NETWORK` for a connection that never opened) is FAILED at once and not
  sent again, since Meta may have sent it; so once Meta may have accepted a message it is never sent again.
  `deliver` leaves a message whose `nextAttemptAt` has not come (`NOT_DUE`), so the trigger and the maintenance job
  can't send it early. Each outcome of a try (sent, skipped, queued again, failed) is saved in a transaction against
  the status stored then, not the claim the try started from: a message the maintenance job has meanwhile closed as
  FAILED is refused (`INVALID_TRANSITION`) and stays failed, so a late try never queues it again.
- **Maintenance (every 15 minutes, `platform/maintenance.ts`):** `reapOutbox` sends QUEUED messages whose trigger
  never ran (after 10 minutes) and retries that are due, and marks sends interrupted for 15 minutes FAILED (not
  retried: the message may have gone out). Then `alertFailures` counts FAILED messages per branch with `failedAt` in
  the last 24 hours; at 5 (`FAILING_AT`) it notifies the branch's `messaging.manage` holders in the app, keyed by
  branch and day (`whatsapp.failing`), so a branch is told at most once a day. Messages Meta's webhook reports as
  failed (after it accepted them) get `failedAt` too and count; staff notices carry no branch and don't.
- **Webhook:** `whatsappWebhook?o=<orgId>&b=<branchId>`.
  - GET answers Meta's verification with the branch's verify token.
  - POST checks `X-Hub-Signature-256` against the app secret and answers 401 when it doesn't match or no secret is
    saved (`whatsapp-saveConnection` requires one). It records status updates by `wamid`, forward only, each in a
    transaction that reads the message's status again: Meta sends "delivered" and "read" as separate calls that can
    run at the same moment, and a report the machine doesn't declare for Meta from the status stored then (an
    earlier step arriving late, a repeat, `failed` after `read`, `sent` for a message still being sent) is skipped.
    It sets `whatsappOptOut` on members whose number replied STOP.
  - A message's statuses and moves are declared in `functions/src/machines/messaging.ts`
    ([STATE_MACHINES.md](STATE_MACHINES.md#whatsapp-message-whatsapp)), with the moves Meta's reports may make marked
    as theirs; every status write goes through it.
- **Callables (admin router):** `whatsapp-overview`, `-saveConnection`, `-saveTemplate`, `-addTemplates`,
  `-switchTemplates`, `-removeTemplate`, `-submitTemplate`, `-syncTemplates`, `-sendTest` and `-log`, all requiring
  `messaging.manage` at the branch.
  - `-addTemplates` creates only the templates the branch lacks, switched off and `NOT_SUBMITTED`, so the
    switchboard does not change. Sending checks only the switch, not Meta's review, which is why nothing is added
    switched on.
  - `-switchTemplates` changes `enabled` on templates the branch has and rewrites the switchboard entry in the same
    transaction.
  - "Submit all to Meta" is a loop in the console (`apps/web/src/data/whatsapp.ts submitAllTemplates`): one
    `-syncTemplates`, a fresh `-overview`, then `-submitTemplate` for each added template still `NOT_SUBMITTED`,
    three at a time. `-syncTemplates` (and the template status webhook) leave a template alone that is
    `NOT_SUBMITTED` and has a `metaId`: it was reworded after Meta saw it, so Meta's status is for the old wording
    and the loop sends it again. There is no server-side "submit all", so a slow Meta cannot run into the
    function's time limit.
- **Graph API version:** `v23.0` (`messaging/whatsapp.ts GRAPH`). Meta supports each version for about two years.
