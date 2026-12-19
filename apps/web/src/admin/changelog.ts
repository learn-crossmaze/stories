import type { Role } from '../generated/rbac';

/**
 * What changed in Stories, release by release, newest first: Master control → Versions (Super Admins) lists them.
 *
 * Every change people will notice adds an entry under the day it is released: a short title, who it affects (staff
 * roles from generated/rbac.ts, `ALL_STAFF` for everyone in the console, `MEMBERS` for the member area on the
 * website) and plain-language lines for them. Internal-only work (build, tests, CI, dependencies) is left out. A test
 * checks the dates, the order and the roles named.
 */
export type Audience = Role | 'ALL_STAFF' | 'MEMBERS';

export interface Release {
  /** YYYY-MM-DD, the day it was published. */
  date: string;
  title: string;
  /** Who notices it. */
  for: Audience[];
  /** What changed, in plain words for the people it affects. */
  lines: string[];
}

const COUNTER: Audience[] = ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN'];

export const RELEASES: Release[] = [
  {
    date: '2026-12-18',
    title: 'Receipts for every payment',
    for: [...COUNTER, 'FINANCE_ADMIN', 'MEMBERS'],
    lines: [
      'Every payment a member makes, at the counter or online, now has a receipt with its own number for the branch and financial year (CEN-R2627-00001): what it paid for, how it was paid, any discount, and the deposit held.',
      'Press "Receipt" on a payment in Payments & refunds or on the member’s History tab to open it and print it.',
      'Members can download their receipts from their account. Where the payment receipt email is on, it now comes with the receipt attached as a PDF.',
      'Money paid online that couldn’t be applied (a cancelled link, the wrong amount) gets a receipt too, saying it is waiting for staff to apply or refund it.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'GST tax invoices and credit notes',
    for: [...COUNTER, 'FINANCE_ADMIN', 'MEMBERS'],
    lines: [
      'A new module, GST invoices, issues a tax invoice with each payment and a credit note with each refund, numbered without gaps for each financial year and never changed once issued. It is switched on in Master control → Modules.',
      'Owners and Finance with all branches enter the GST details under Master control → GST invoices: legal name, GSTIN, state, the invoice and credit note series, the SAC and rate of plans and delivery fees, and whether plan prices include GST. A branch with a GSTIN of its own can have it. Without a GSTIN, payments get receipts only.',
      'Members in the same state as the GSTIN are charged CGST and SGST, members in another state IGST. Security deposits are never taxed.',
      'The member’s state is read from their address (a full name or a code like KA). Where it isn’t recognised, the branch’s state is used and the invoice list says so, so the address can be corrected.',
      'A plan sold with GST added on top can be paid only while its branch issues tax invoices; if they were switched off since, cancel the plan and sell it again.',
      'Cash and bills → Tax invoices lists the month’s invoices and credit notes to open or export; those who see all branches also get the monthly GST summary for the return.',
      'Members can download their invoices and credit notes from their account.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Member discounts with a second approval',
    for: [...COUNTER, 'FINANCE_ADMIN'],
    lines: [
      'A new module, Member discounts, lets Owners keep a fixed list of discounts (a percentage or an amount, for some plans, between dates) under Members → Member discounts. It is switched on in Master control → Modules.',
      'When selling a plan, choose a discount from the list: the dialog shows it, and GST where it is added on top, in the total. The discount is printed on the receipt and the invoice.',
      'A discount above the set amount (₹500 unless changed) is saved for approval: the payment is taken once a Branch Owner, Senior Librarian or Finance Admin approves it under Members → Discount approvals. Nobody approves their own.',
      'The "Discounts given" tab shows how many plans each discount was given on and how much was taken off, by month, ready to export.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Purchasing: vendors, purchase orders, deliveries and bills',
    for: [...COUNTER, 'FINANCE_ADMIN'],
    lines: [
      'A new menu, Purchasing, keeps the organisation’s vendors (phone, email, GSTIN, payment terms and the bank account shown by its last 4 digits only) and the branch’s purchase orders. It is switched on branch by branch in Master control → Modules.',
      'Vendors’ contact, GSTIN and bank details show to those who see purchasing for all branches; staff of one branch see the vendors’ names and payment terms to pick from, and each order shows its own vendor’s contact.',
      'Raise a purchase order for books (found in the catalogue, or a new ISBN looked up) and other items, with the quantity, price, discount and GST of each. It is numbered PO-2026-00001 and so on for the whole organisation. A catalogue title needs its ISBN to be ordered.',
      'Orders are approved by their total: up to a set amount as they are sent, then by the branch, and above the branch’s limit by someone for all branches. Nobody approves their own. Master control → Purchasing settings sets the amounts.',
      'Send an approved order to the vendor by email with the order attached as a PDF on your letterhead (where email is on), to the vendor’s email as it is under Vendors now, or download the PDF and mark it as sent.',
      'In Collection → Receive books, pick the purchase order and "Fill in what is still to come": the books are counted on the order as they are received, the copies are made as before, and more than was ordered needs a reason. What was short and what came beyond the order are listed on it.',
      'Record the vendor’s bill against the order: it is checked against what came at the order’s prices, and a difference is flagged with a reason, as is a bill number the vendor already used on another order. Mark it paid with the bank reference under Purchasing → Vendor bills.',
      'Close an order when nothing more will come, including one paid for in advance whose books never came; cancel one that nothing came or was billed against.',
      'Purchasing → Purchasing reports shows the open orders, the deliveries still to come and the spend per vendor, each ready to save as Excel or CSV.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Cash book: the cash at each branch',
    for: [...COUNTER, 'FINANCE_ADMIN'],
    lines: [
      'A new page, Cash and bills → Cash book, shows the cash in hand at your branch, the petty cash and any cash on its way to the accountant, with the day’s entries. It is switched on branch by branch in Master control → Modules.',
      'Cash plan payments, delivery fees and cash refunds taken at the counter enter the cash book by themselves: there is nothing to enter twice. Enter any other cash in or out with a reason.',
      'A delivery fee a rider takes in cash at the door shows as with the rider until they bring it back. Take it in on the Day tab under "Delivery fees with riders": it enters the drawer then, so the evening count only expects cash that is there.',
      'Keep the petty cash apart: top it up from the drawer or with cash from head office, and enter each spend with a photo or PDF of its receipt.',
      'Hand cash over to the accountant: it is on its way until they count it and confirm. A difference is flagged and both of you are told; they can send it back, and the branch can take it back before it is received.',
      'Close each day with the count of the drawer, by notes and coins (down to 50 paise) if you like. A difference is entered with your note. Nothing is ever changed after it is entered: a mistake is corrected with a new entry. Once today is closed, the page can show tomorrow, where new entries now go.',
      'Cash and bills → Cash reports shows each day of a month and the cash at every branch, and both can be saved as Excel or CSV.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Bills and expenses',
    for: [...COUNTER, 'HR_ADMIN', 'FINANCE_ADMIN'],
    lines: [
      'Raise an expense or a vendor bill under Cash and bills → Expenses, with a photo or PDF of the bill, its category, the GST in it and, for a bill, its due date. It is switched on branch by branch in Master control → Modules.',
      'Up to the branch’s limit, the branch approves it; above it, someone who approves for all branches does. Nobody approves their own. Those who decide are told, and so is the person who raised it.',
      'Pay an approved expense from the branch’s petty cash (entered in the cash book at once; for those who also keep the branch’s cash book) or by bank, with the day and the bank reference.',
      'Cash and bills → Bills due lists the bills still to pay, the soonest first, and those who pay are reminded each morning. Cash and bills → Expense reports shows each month by branch and by category, and saves as Excel or CSV.',
      'Owners set the categories, the approval limit (with a branch’s own if needed) and when bills show as due soon in Master control → Expense settings.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Enquiries: follow up everyone who asks about joining',
    for: [...COUNTER, 'SUPER_ADMIN'],
    lines: [
      'A new list, Enquiries → Enquiries, keeps everyone who asks about joining at your branch, wherever they came from: a walk-in, a call, the website, a QR code, a referral, Facebook or Instagram. It is switched on branch by branch in Master control → Modules.',
      'Give each enquiry to someone to follow up and set the day to call them back. "Due today" lists every follow-up for today and the latest ones left from earlier days, and each morning the person following up gets a reminder, however many are waiting.',
      'Mark an enquiry contacted, book a visit, or note why they didn’t join. Someone whose number already has an open enquiry, or who is already a member, is pointed out before a second one is added; at a branch you don’t work at, without their name.',
      '"Make them a member" opens the member form filled in from the enquiry; the new member is linked to it. Enquiries → Enquiries overview shows how many joined from each source and for each member of staff.',
      'A membership enquiry from the website can be made an enquiry with one click under Website → Submissions, or arrive by itself where an Owner switches that on in Master control → Enquiry settings. If the person already has an open enquiry at another branch, it is added to that one and that branch is told.',
      'Super Admins can connect the organization’s Facebook page in Master control → Facebook leads, so new leads from Facebook and Instagram lead ads arrive as enquiries at the branch each form is for.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Refer a friend',
    for: ['MEMBERS', 'BRANCH_OWNER'],
    lines: [
      'Members now find their own invitation link and QR code in the member area, under Profile → Invite a friend. A friend who opens it leaves their details, and the branch calls them about joining.',
      'Owners can give members a reward for each friend who joins and pays: an amount off, or extra days on, the member’s next plan. It is set in Master control → Enquiry settings and given once per friend, by the referring member’s own branch.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Referral rewards at the counter',
    for: COUNTER,
    lines: [
      'When you sell or renew a plan for a member who has earned a referral reward, the dialog now shows it: the amount comes off the total and any extra days are added to the plan when it is paid.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Delete a member, employee or copy added by mistake',
    for: ['SUPER_ADMIN'],
    lines: [
      'Super Admins now see a Delete button on a member’s page, an employee’s profile and a copy’s page, for a record that should never have been made: a duplicate, or one added at the wrong branch.',
      'Before anything is deleted, Stories lists exactly what would go with the record (its history, private details, index entries, plans never paid for, an employee’s documents and files) and whether its number will be given out again.',
      'Stories refuses, and says why, once money has moved (a payment received, a deposit taken, pay published) or the record is in use (books lent, reserved or delivered, a transfer, a payroll run, staff reporting to them, a sign-in with roles). Close the membership, offboard the employee or retire the copy instead, as before.',
      'It also asks you to try again in a few minutes while a payment link is being made for the member, or while attendance is being finalized or payroll prepared for the employee’s branch. A draft payroll run worked out from a deleted employee’s attendance must be prepared again.',
      'To delete, type the record’s number as shown and give a reason. The deletion is kept in the audit log. A number is given out again only if no later number was issued after it.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Leftover files',
    for: ['SUPER_ADMIN'],
    lines: [
      'A new page for Super Admins, Master control → Leftover files, finds stored files that no record uses any more: covers, website pictures, CVs, staff documents and photos, and logos left behind when a record was deleted, a picture replaced or an upload not saved.',
      'Looking changes nothing. The list shows each file’s kind, size, the date it was stored and why it is left over, and can be saved as a CSV or Excel file.',
      'Delete removes them only after you confirm. Each file is checked again just before, so a file that came back into use stays, and files less than two days old are never listed. The deletion is kept in the audit log; deleted files cannot be brought back.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Speed: how long the work behind each screen takes',
    for: ['SUPER_ADMIN'],
    lines: [
      'A new page for Super Admins, Master control → Speed, shows the slowest work on the live site (each screen’s actions, the scheduled jobs, messages from Razorpay, WhatsApp and couriers) and the work that reads the most records from the database, for today, the last 7 days or the last 30.',
      'It shows numbers only: how many calls, how long they took on average and at most, how many took over 2 seconds or failed, and how many records they read. Who called, and with what, is never kept.',
      'Saving these figures is listed too (“Saving these speed figures”), so their own cost is in view (each server saves them at most once every 2 minutes).',
      'The server also starts faster after a quiet spell: each part of Stories now loads the first time it is used, not all at once.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'A code by email after signing in, for Super Admins and Branch Owners',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER'],
    lines: [
      'Super Admins and Branch Owners now take one more step each time they sign in, with a password, Google or Zoho Mail: Stories emails them a 6-digit code, and they enter it before the console opens.',
      'A code works for 10 minutes, for that sign-in only. A wrong code can be tried again up to 5 times; after that, or once it has expired, ask for a new one with “Send a new code” (a minute after the last). Signing in again on the same device, or on another, asks for a new code.',
      'The code goes to the email address of your Stories account. If it hasn’t arrived, check your spam folder. If you didn’t just sign in and still get a code, change your password and tell a Super Admin.',
      'Until email is set up under Master control → Email, the step is skipped, and the Dashboard tells Super Admins: “The second sign-in step is off until email is set up.”',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Emails, and one page for every notification',
    for: ['ALL_STAFF', 'MEMBERS'],
    lines: [
      'Stories can now send emails as well as WhatsApp messages and notices in the app: a payment receipt, “your plan is renewed”, “your plan ends soon”, and for staff “your leave was decided” and “your payslip is ready”. Each email carries your organization’s name, logo and colour, and replies go to the branch.',
      'Email is off until a Super Admin sets it up under Master control → Email (the sender, its ZeptoMail key, and a test email to check it) and switches the new Email module on under Master control → Modules. Until then nothing changes.',
      'A new page, Master control → Notifications, lists every notification Stories sends, who gets it, and how it goes out: in the app, on WhatsApp, by email. Branch Owners with all branches choose for the organization and, where a branch should differ, for that branch; each choice says where it comes from. Every email starts off.',
      'The wording of each email can be changed on the same page, with the values it can use and a preview; “Use the standard wording” goes back to Stories’ own. Recent emails shows what was sent and why any failed.',
      'If several emails fail in a day, those who manage the settings are told in the app. Alerts that something is failing always show in the app.',
      'The WhatsApp message “Renewal reminder” is now called “Plan ending soon (renewal reminder)”. WhatsApp messages and notices in the app go out as before.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Feedback forms and QR posters',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
    lines: [
      'Members → Feedback: make a short form of ratings from 1 to 5, choices and written answers, and publish it for the branches you choose. Members answer it in the member area; a form open to everyone can also be answered from its link or QR code, without signing in.',
      'Each form’s results show how many answered, each rating’s average and spread, how many picked each option and the latest written answers, for all your branches or one. Export saves every answer as a spreadsheet. Answers never carry anyone’s name, and nothing shows who answered or at what time: each answer shows only its day.',
      'Members → QR posters prints an A4 poster or an A5 flyer with a QR code: “Scan to join” (sign-up with the branch already chosen), “Scan to give feedback”, or “Call or WhatsApp us”, in your organization’s logo and colour.',
      'This is the new Feedback and QR posters module, which is Off until a Super Admin switches it on in Master control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Tell your branch what you think',
    for: ['MEMBERS'],
    lines: ['When your branch asks for feedback, the home page shows its questions. Answer each form once; your answers are kept without your name, and staff can’t see when you answered.'],
  },
  {
    date: '2026-12-18',
    title: 'Weekly branch reviews',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
    lines: [
      'Organization → Weekly reviews: one review a week for each branch. Starting it takes the week’s figures beside the week before (members, lending, reservations, payments, deliveries and attendance, as far as you may see them) and suggests what to talk about.',
      'Keep the agenda, who came and the minutes with the review, and close it when the meeting is over.',
      'Action points have an owner and a due date. The owner is told, and each comes back in every week’s review until it is marked done.',
      'This is the new Weekly branch reviews module, which is Off until a Super Admin switches it on in Master control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Help for every page, and a Training hub',
    for: ['ALL_STAFF'],
    lines: [
      'A new Help page (Help and training → Help) explains each part of the console: the steps for each job, a flow chart of how it goes, and what is good to know. Search it by any word, and show the guides for your roles, for another role or all of them.',
      'The new ? button in the top bar, “Help for this page”, opens the guide for the page you are on.',
      'Help also lists what is new for your roles, newest first.',
      'The Training hub (Help and training → Training hub) has a slide deck for each guide. Go through the decks for your roles; Stories remembers how far you got. When a guide changes, the slides that changed show as not seen again, so you see what is different.',
      'Branch Owners, Senior Librarians and HR Admins see how far each person at their branch is through their decks, on the Training hub’s Staff progress tab.',
      'The Training hub is a module of its own (Master control → Modules), On from the start.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Overviews, a monthly branch report and branches side by side',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
    lines: [
      'Three new overview pages: Members overview (how many members are paid up, ending soon, ended or never joined, each a link to those members, and new members each month), Lending overview (books issued and returned each month and the most borrowed titles) and Catalogue overview (copies taken into stock each month and copies by status).',
      'Organization → Monthly report compares a branch’s month with the month before (members, lending, payments, deliveries and attendance, as far as you may see them) and lists what needs attention. Print it, or save it as a PDF from the print window.',
      'People with every branch see “Branches side by side” at the end of the Dashboard: today’s issues and returns, active members, renewals due this week, reservations waiting, open deliveries and staff present at each branch, with each branch’s month against its targets, who is in today and the week so far.',
      'Branch Owners with every branch set each branch’s monthly targets (new members, renewal rate, books issued) in Master control → Branch targets.',
      'Each chart has a short description and a “Show the numbers” table beside it.',
      'These are part of the new Overviews and reports module, which is Off until a Super Admin switches it on in Master control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'A daily summary at 10 am',
    for: ['ALL_STAFF'],
    lines: [
      'From 10 am, the console shows a short summary when you open it: what is waiting for you (approvals, books held for members, renewals due, deliveries to send out or receive) and what happened at your branches yesterday.',
      'Press “Got it” when you have read it. “Remind me in 30 minutes” puts it off, twice at most. Today’s summary also stays on your Dashboard, where each line links to its page.',
      'Managers who see staff can see on the Dashboard who has read today’s summary.',
      'This is the new Daily summary module, which is Off until a Super Admin switches it on in Master control → Modules, for the organization or one branch.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Switch parts of Stories on or off',
    for: ['ALL_STAFF', 'MEMBERS'],
    lines: [
      'A new page, Master control → Modules, lists the parts of Stories (desk and lending, reservations, transfers, home delivery, online payments, WhatsApp messages, the website, employees, attendance, leave, payroll, HR documents and letters) and whether each is On, Coming soon or Off, for the whole organization or for one branch. Super Admins change them; Branch Owners can see them.',
      'A part that is Off disappears from the menu, the Dashboard and the find box, and its pages say it is switched off. A part that is Coming soon shows greyed out in the menu with a “Coming soon” badge. Nothing recorded in a part is lost while it is off.',
      'While a part is off, Stories doesn’t do its work in the background either: documents don’t expire, leave isn’t credited and WhatsApp messages aren’t sent. Payments already made are still checked every night.',
      'With Reservations off at a branch, books that come back, are added or arrive there go on the shelf instead of to the members waiting (they keep their place in the queue for when it is on again). A book already held for a member can still be issued to them, and goes back on the shelf when the hold runs out.',
      'Staff use a part for themselves only where it is on at their own branch: checking in, asking for an attendance correction and applying for leave follow the switch of the branch they work at.',
      'The website belongs to head office: it is switched on or off on head office’s Modules page, for the Website and Enquiries pages of every organization, branch pages included.',
      'Members see only what is on at their branch: reserving books, home delivery and paying online are hidden when they are off.',
      'Everything is On for now, so nothing changes until a Super Admin switches something off.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Your organization’s logo and colour',
    for: ['ALL_STAFF', 'MEMBERS'],
    lines: [
      'Owners with all branches can set the organization’s logo, brand colour and short name in Master control → Branding.',
      'The logo shows in the console’s menu (in place of the “S”), at the top of members’ account pages, on library ID cards, and at the top of payslips and letters. The colour is used for buttons and highlights, ID cards and the line under the letterhead.',
      'A colour you choose yourself in Appearance still wins for you. “Organization’s colour” is the new standard choice there.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Form problems shown at each field',
    for: ['ALL_STAFF'],
    lines: [
      'When a form can’t be saved, every problem is now shown under the field it is about, not just the first one in a message at the bottom. The first field to fix gets the cursor, and each message goes away as soon as you change that field.',
      'This is in registering and editing a member, adding and editing an employee, plans, branches, payroll settings, applying for leave and the website’s Site settings.',
      'Messages are in plain words, e.g. “Enter a valid email address.” or “Enter at least 2 characters.”, and a problem with something not on the screen is named in the message above the buttons.',
      'When something goes wrong in the console or the member area, the details are sent to the team that looks after Stories (without names, phone numbers, emails or record ids), so it can be fixed sooner.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'All settings in one place',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'HR_ADMIN', 'WEBSITE_EDITOR'],
    lines: [
      'Master control → All settings lists every area of settings you can change, with a search box: type what you want to change (for example “logo”, “professional tax” or “reserved book”) and open its page from the result.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Steps that can’t happen are stopped, with the reason',
    for: ['ALL_STAFF'],
    lines: [
      'Books, loans, reservations, transfers, memberships, plans, payments, refunds, deposits, deliveries, leave, attendance corrections, closing a month’s attendance, payroll, employee records, employee documents and letters each move only through the steps Stories allows. A step that doesn’t fit is stopped before anything changes, and the message says why, e.g. “Copy C-0042 is retired and can’t become available.”',
      'Pausing a membership that is already paused, or reactivating one that is already active, is stopped with the reason; the member is no longer sent a message about a change that didn’t happen.',
      'Issuing a new letter or withdrawing one no longer brings back a letter document that was removed from the employee’s file; it stays removed, with its reason.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Courier and WhatsApp updates only move forward',
    for: [...COUNTER, 'DELIVERY_PERSON'],
    lines: [
      'A courier update that arrives late no longer takes a delivery back a step on the Deliveries board (for example from Picked up to Rider on the way). If a visit is cancelled just as the courier reports it dropped, it stays dropped.',
      'A late courier update no longer reopens a cancelled courier booking, or takes the rider off a booking that already has one; only the courier saying the order was reopened does that.',
      'In the WhatsApp message log, a message that was read stays read, even if a late report from WhatsApp says otherwise or both reports arrive at the same moment.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Settings a branch can keep of its own',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'HR_ADMIN', 'FINANCE_ADMIN'],
    lines: [
      'A branch can have its own reserved-book hold time and its own amount above which deposit adjustments need a second approval (Master control → Library rules, Branch by branch).',
      'A shift can have different timings at a branch (Shifts & holidays → At branches): attendance there is timed by them, and adjusting a missed day there fills in those hours. A branch can offer only some of the leave types (Leave types → Branch by branch); people at that branch can apply only for those types.',
      'Each value says where it comes from: “Comes from: organisation” or “Comes from: this branch”. “Use organisation setting” drops the branch’s own value.',
      'Every branch now has a state (Organization → Branches); a branch saved before is in the state its address names until you choose one. Payroll settings can hold professional tax slabs for each state, and a branch’s staff pay their state’s slabs; branches in other states keep the organization’s slabs. Changing a branch’s state marks its draft payroll to prepare again; while its payroll waits for approval, approve it or send it back first.',
    ],
  },
  {
    date: '2026-12-17',
    title: 'Install the console, tables on phones, new versions',
    for: ['ALL_STAFF'],
    lines: [
      'The staff console can be installed as an app: open your account menu (your name, top right) and choose Install app. On an iPhone or iPad, Safari shows the steps: Share, then Add to Home Screen.',
      'Without a connection, the console says so on a page of its own and tries again by itself.',
      'On a phone, lists show each row as a card, with every value named, instead of a table that scrolls sideways.',
      'When Stories is updated while you have it open, a bar says “A new version is ready”. Reload when it suits you; nothing reloads by itself while you work.',
      'Your account menu shows which version of Stories you are using.',
    ],
  },
  {
    date: '2026-12-17',
    title: 'Versions page',
    for: ['SUPER_ADMIN'],
    lines: ['Master control → Versions shows which version this console runs, when it was built, and every release with who it affects.'],
  },
  {
    date: '2026-12-17',
    title: 'Install your account',
    for: ['MEMBERS'],
    lines: ['Members can install their account as an app from the Install app button at the top of their account pages (on an iPhone: Share, then Add to Home Screen).'],
  },
  {
    date: '2026-12-17',
    title: 'Phone numbers you can tap',
    for: [...COUNTER, 'DELIVERY_PERSON', 'HR_ADMIN', 'WEBSITE_EDITOR'],
    lines: [
      'Phone numbers call when tapped, and mobile numbers have a WhatsApp button beside them: on members, employees, branches, deliveries and website enquiries.',
    ],
  },
  {
    date: '2026-12-17',
    title: 'Clearer waiting, questions and problems',
    for: ['ALL_STAFF'],
    lines: [
      'A thin bar along the top shows while the console waits for the server or for a page to open.',
      'Questions such as “Delete this?” open in the console’s own window instead of the browser’s pop-up, and work with the keyboard.',
      'If a page runs into a problem, it says so and offers Try again and Reload; the menu and the top bar keep working.',
    ],
  },
  {
    date: '2026-12-17',
    title: 'Keep me signed in',
    for: ['ALL_STAFF'],
    lines: [
      'The staff sign-in has “Keep me signed in”, ticked by default: you stay signed in on that device for up to 30 days.',
      'Untick it on a shared counter computer: you are signed out when the browser closes, or 12 hours after signing in. The sign-in page says why you were signed out.',
      'Signing in or out in one tab now counts for every tab of the console.',
    ],
  },
  {
    date: '2026-12-13',
    title: 'A new look for the staff console',
    for: ['ALL_STAFF'],
    lines: [
      'One menu down the left with groups that open and close (remembered on each device), and a button to hide it on a computer. On a phone the menu opens from the button at the top, with how many things wait for you.',
      'The top bar shows the organization and branch you are working in, with Find, Refresh, the notification bell and your account.',
      'The Dashboard greets you with what is waiting, quick actions for your work, the day’s figures and “Your day”.',
      'Windows, tables, tabs and notices are easier to read, in your own colours, text size and dark mode (Appearance).',
      'A window can’t be closed by accident while it is saving.',
    ],
  },
  {
    date: '2026-12-13',
    title: 'At the counter',
    for: COUNTER,
    lines: [
      'Lists show the records of every branch you work at, not only the first ten.',
      'The circulation desk shows every book held for a member, however long it has waited.',
      'Quick Return takes back a book issued at another branch and says where it was issued.',
      'Switching between desk modes keeps the books already scanned.',
      'Issuing, exchanging, reservations and home deliveries happen at the member’s home branch; returns are taken at any branch.',
      'A banner says when the computer has no connection, and a lookup then says “no connection” instead of “not found”.',
      'Members keeps its search and filters when you go back to it. Inventory inspection shows 50 copies at a time, with Load more.',
    ],
  },
  {
    date: '2026-12-13',
    title: 'Payments',
    for: [...COUNTER, 'FINANCE_ADMIN'],
    lines: [
      'Recording a payment at the counter, or a payment made online, cancels the member’s other open payment links and QR codes, so nobody pays twice.',
      'Correcting a member’s email is recorded in the audit log with the old and the new address.',
    ],
  },
  {
    date: '2026-12-13',
    title: 'Staff access and WhatsApp',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'HR_ADMIN'],
    lines: [
      'Taking someone’s access away signs them out of the console within the hour.',
      'Saving a WhatsApp connection needs the app secret; the form says where to find it.',
    ],
  },
  {
    date: '2026-12-13',
    title: 'Website',
    for: ['WEBSITE_EDITOR', 'SUPER_ADMIN'],
    lines: [
      'A blog post or branch page with its own picture shows that picture when shared, instead of the site’s usual one.',
      'The Plans and Branches pages show their content straight away instead of “Loading…”.',
    ],
  },
  {
    date: '2026-12-13',
    title: 'The member area',
    for: ['MEMBERS'],
    lines: [
      'Paying online opens the payment page from a link that phones don’t block, and the account checks for the payment when the member comes back.',
      'Explore, Home and My books show how many reservations a member has of their plan’s limit, and why reserving isn’t possible when it isn’t. Members reserve at their home branch.',
      'Cancelling a reservation or a delivery asks first.',
      'The account can be added to a phone’s home screen, and the library card shows even without a connection.',
      'Booking a home delivery can use the phone’s location. On phones, the account pages have a tab bar at the bottom.',
    ],
  },
];

/** The releases by day, newest day first, each day's entries in the order they are listed. */
export function releasesByDay(releases: Release[] = RELEASES): { date: string; releases: Release[] }[] {
  const days: { date: string; releases: Release[] }[] = [];
  for (const r of releases) {
    const day = days.find((d) => d.date === r.date);
    if (day) day.releases.push(r);
    else days.push({ date: r.date, releases: [r] });
  }
  return days.sort((a, b) => b.date.localeCompare(a.date));
}
