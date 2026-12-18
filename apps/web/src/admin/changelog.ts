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
      'While a part is off, Stories doesn’t do its work in the background either: reserved books aren’t released, documents don’t expire, leave isn’t credited and WhatsApp messages aren’t sent. Payments already made are still checked every night.',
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
