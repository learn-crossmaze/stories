import type { Role } from '../generated/rbac';

/**
 * What changed in Stories, release by release, newest first: Master Control → Versions (Super Admins) lists them.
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
    date: '2026-12-24',
    title: 'Facility: report a problem, a task board, attesting the work and a handymen list',
    for: ['ALL_STAFF'],
    lines: [
      'Operations → Facility now has the tabs Tasks, Reported problems, Checklists, Compliance, Checklist setup and Handymen. Old links to upkeep tasks and branch checklists still open the right tab.',
      'Anyone on staff can use Operations → Report a problem: say what is wrong and where, how urgent it is, and add a photo. “What you reported” shows what became of each one.',
      'Managers make each report a task, or set it aside with a reason the person who reported it sees.',
      'Tasks sit on a board by status: Open, In progress, On hold, Done (to attest) and Closed. Tiles count the open, overdue and urgent tasks and show the average days to close. Filter by whose tasks (including “Mine & unassigned”), priority or category.',
      'A task can have a category, an asset it is about, steps to tick off and comments. Leave the due date empty and it is set from its priority. Put a task on hold with a reason, and resume it later.',
      'When a task is marked done, the person who raised it (or a manager) attests it; nobody attests their own work. One not attested in time is closed as “not attested” and counted against the branch on the Compliance tab, which also shows each month’s average days to close. Tasks already done get the full number of days from now.',
      'The Handymen tab keeps the people your branches call, with their phone numbers, what they do and their usual rate (shown only to those allowed). Pick one when you give out a task.',
      '“Waiting for you” counts the problems waiting for a manager and the tasks waiting for your attestation (never your own work).',
    ],
  },
  {
    date: '2026-12-24',
    title: 'Facility settings and the Facility Manager role',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'FACILITY_MANAGER', 'SUPER_ADMIN'],
    lines: [
      'Master Control → Facility sets the task categories, the usual days to fix a task for each priority, the days your branches are open, after how many overdue days a task is raised with head office, and how many days people have to attest a task.',
      'A new ready-made role, Facility Manager, runs a branch’s facility work: the reports, the tasks, the handymen and their rates, the checklists and Compliance, at the branches it is given.',
    ],
  },
  {
    date: '2026-12-24',
    title: 'Passwords: a code emailed for each opening, PINs, where it is, and every branch in one list',
    for: ['ALL_STAFF'],
    lines: [
      'The password vault is now called Passwords, under Operations. Old links still open it.',
      'Opening a password needs a code emailed to you, every time. The code works once, for that password only, for 5 minutes, and after 5 wrong tries you ask for a new one. The password then shows for a minute and hides again. Every opening is recorded with your name.',
      'Each entry can keep a PIN, PUK or recovery codes, sealed like the password and opened with it, and says where the device is or what the account is for.',
      'There are now about 20 kinds, such as CCTV, scanners, card or UPI machines, routers, lockers, government portals and bank accounts.',
      'One list shows every branch you can see, with a search; choose a branch to see only its own. Branch Owners with all branches can keep passwords for the whole organisation, which can be shared with staff of any branch.',
      'Who may see the list, open every password at a branch and see who opened what can be given by role, besides sharing an entry with roles or people. Senior Librarians see the list but open only what is shared with them. Sharing an entry is optional: shared with nobody, only those whose role opens every password there can open it.',
      'Who opened a password last is shown only to those who may see who opened what.',
      'The "Who opened what" tab, and "Who opened it" beside a password, list each opening, newest first.',
    ],
  },
  {
    date: '2026-12-24',
    title: 'Print & brand kit: a gallery with previews, designer’s files and your own items',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'WEBSITE_EDITOR', 'SUPER_ADMIN'],
    lines: [
      'The print kit is now the Print & brand kit, under Operations. Old links still open it.',
      'Items show as a gallery with a picture of each file’s first page. Search by name, size or material, and use the category buttons, which show how many items each has. Open an item to see its details, download its files or fill it in for your branch.',
      'Each item can say its size, material, colours, finish and notes for the printer.',
      'A CorelDRAW (.cdr) and an Illustrator (.ai) file can be kept beside each print file, up to 30 MB each. Uploads carry on where they stopped if the connection drops.',
      'Branch Owners and Senior Librarians can keep their own items: one branch’s (seen only at that branch) or the whole organisation’s (Branch Owners with all branches). Head office’s items are still seen by everyone.',
      'The categories are now a list you can change in Master Control → Print & brand kit categories: switch off what you don’t use and add your own.',
      'Your own items are seen only by your organisation’s staff: Super Admins who aren’t on its staff don’t see them either. An item can be filled in for branches only when its PDF opens (not locked with a password).',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Organisation: Users, Roles and an access check',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'HR_ADMIN', 'SUPER_ADMIN'],
    lines: [
      'The Organisation menu now has Branches, Users, Roles, Devices, Audit log and (for Super Admins) Organisations. “Staff access” is now called Users, and Roles moved here from Master Control. Old links and bookmarks still open the same pages.',
      'Users shows each person’s mobile, roles and branches and their employee record. “Edit access” opens in a window, and every change to someone’s access asks for a reason, kept in the audit log.',
      'Access can be deactivated and reactivated under More: reactivating gives back the same roles and branches. A sign-in can be linked to an employee record, or unlinked from the wrong one once its access is deactivated.',
      'New “Check access” on Users: it lists people whose access differs from their job title, and people who have left but can still sign in, each with a one-click fix that asks for a reason. Set what each job title should give under Master data → Job titles & checklists → Default access.',
      'Roles lists the standard roles and your own, with what each gives module by module (None, View, Full or Custom) and “Sensitive” where it gives money, pay, private staff details, access or settings. A role of your own that gives something sensitive now asks its people for the sign-in code; the Sign-in code column on Roles shows which standard roles ask for it. A role of your own can be switched off, with a reason, and on again.',
      'Branches shows each branch’s address with a Map link (paste the branch’s Google Maps link under Edit). Numbering, Payments and Archive are under More, and an archived branch can be restored with a reason.',
      'Super Admins: Organisations shows when each was made, and a new organisation can copy another’s settings (never its records, keys or connections).',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Plans: a recommended plan on the website',
    for: ['BRANCH_OWNER'],
    lines: [
      'Mark one plan as Recommended and the website shows it with a ribbon. Tick "Recommended plan on the website" in the plan’s form (Subscription plans → Edit); the plans list shows it with a Recommended badge.',
      'Only one plan can be recommended: ticking another moves the ribbon. Untick it to recommend none. Stopping a plan takes its ribbon off, and changing only this switch makes no new version of the plan.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Scan with a phone, and list and test the desks’ scanners',
    for: COUNTER,
    lines: [
      'Any phone can be the branch’s scanner. On Organisation → Devices → Scanner phones, add it by name (and who uses it) and press “Set up a phone”: open the link or scan the QR code on the phone, then sign in on it.',
      'The phone opens Circulation → Scan. A member’s card opens the member, as at the desk: issue, take back, renew. A book’s label shows where the copy is: take it back, put it on a shelf, or receive it from a transfer.',
      'Everything on the phone is done as the person signed in, with their own rights. The list shows who used each phone and when; switch one off and its Scan screen stops within a few minutes.',
      'Organisation → Devices → USB scanners lists the scanners at each desk, USB or Bluetooth, linked to the asset register. “Test a scanner” shows what a scanner types, and says it reads QR codes only when it scans the QR code on the screen or a staff card (a book’s barcode proves nothing). Cards and labels are QR codes, so a desk scanner must read QR codes; one that reads only barcodes won’t read them.',
      'New staff ID cards start “STORYMAZE-STAFF:”. Cards printed before still work at every kiosk and scanner: there is no need to print them again.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Every setting on one page: Master Control',
    for: ['BRANCH_OWNER', 'HR_ADMIN', 'FINANCE_ADMIN', 'WEBSITE_EDITOR', 'SUPER_ADMIN'],
    lines: [
      'Settings → Master Control now holds every setting you may change, listed down the left in groups. Type in “Find a setting” to find one; Staff settings, Member settings, Finance settings, Notifications and All settings are no longer separate menus. Old links and bookmarks still open the same page.',
      'Choose a branch under “Settings for” to see and change only what a branch can keep of its own. Each value says where it comes from: Standard, Organisation or This branch.',
      'With a branch chosen, Library rules, Delivery, Shifts and holidays, Notifications and Branch targets show only that branch’s own values, and a line at the top says so. A section that is the same at every branch says that what you change there is for the whole organisation.',
      'Change what you need, then press “Save N changes” in the bar at the bottom. If someone else saved the same section meanwhile, your changes stay on screen and you can see theirs before saving again.',
      'New sections: Organisation (registered name, head office address and contact, PAN and TAN), Signing in (how long staff stay signed in), External apps (links to other tools in the menu), Incident types, Enquiry lists and GST rates.',
      'Finance settings in Master Control also have Company bank accounts, Cash at branch (how long and how much cash a branch may hold) and TDS (the deductor and the TDS sections), the same as the Settings tabs of their pages.',
      'Settings → Master data has the lists other pages choose from: Subscription plans, Job titles & checklists, Departments, Shelves, Catalogue lists (authors, publishers, categories) and Member discounts. Shelves moved here from Inventory, and Catalogue lists from the catalogue’s “Reference data”.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Devices: set up check-in kiosks from any computer',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'HR_ADMIN'],
    lines: [
      'Kiosks moved to Organisation → Devices, with tabs for attendance kiosks, scanner phones and USB scanners. Old links still work.',
      'Add a kiosk by name and press “Set up a tablet”: open the link or scan the QR code on the tablet and it is ready. Nobody signs in on it. The link works once, for 30 minutes.',
      'Each kiosk shows its state in plain words (Working, Quiet since, Asleep until, Waiting to be paired). Its More menu renames it, moves it to another branch, pairs it again, switches it off or deletes it.',
      'When a kiosk goes quiet for 15 minutes in opening hours, you get a notice.',
      'Print the test card to check a kiosk’s camera: it records nothing.',
      'Printing staff ID cards now gives a kiosk card code to anyone without one, so every card printed works at the kiosk.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Your own choices in lists, and links to other tools',
    for: ['ALL_STAFF'],
    lines: [
      'Incident types, where an enquiry heard of the library, why an enquiry was lost, and the GST rates on purchase orders and stock items now come from your organisation’s own lists. A choice switched off stays on the records that already have it.',
      'Your organisation can add links to the tools you use (mail, drive, accounts) under “Other tools” at the end of the menu. They open in a new tab.',
      'How long “Keep me signed in” lasts is now set by your organisation, up to 30 days as before. When a session ends, the sign-in page says how long sessions last for you.',
      'A new incident, enquiry, order line or stock item starts on a choice your organisation still offers. On a purchase order, a GST rate taken off the list stays only on the line that already had it.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'The kiosk works without the internet',
    for: ['ALL_STAFF'],
    lines: [
      'The kiosk’s camera is always on: hold up your staff card. Tapping your name and entering your PIN still works.',
      'If the internet drops, card scans still work: the kiosk answers at once and sends them when the internet is back, with the time you scanned. A kiosk that has opened once with the internet also starts without it. A PIN needs the internet.',
      'If a scan kept without internet can’t be recorded later, the kiosk says so, its row on Devices shows it for a week and the branch’s managers get a notice saying whose and when.',
      'Leaving before your shift ends? When it is online, the kiosk asks why. Your manager sees the reason on your day. You can skip it.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'The console looks and works like LITMUS',
    for: ['ALL_STAFF'],
    lines: [
      'New colours: deep teal on a warm paper background, in light and dark. If your organisation has its own colour, the console still uses it.',
      'On a computer everything is a little smaller, so more fits on the screen. Choose Normal, Compact or Large under “Size on this screen” in your account menu; it is kept for that computer only. Phones always show the full size.',
      'A number in the menu turns amber when the oldest thing waiting there has waited more than 7 days, and red after 14.',
      'The bell is now “Waiting for you”: each page with work waiting, the most overdue first, then your notifications.',
      'Your account menu shows your email and each of your roles with its branches, and lets you choose Light, Dark or Auto and a theme.',
      'Long forms, such as adding a member or an employee, are in titled parts. On a phone, a form slides up from the bottom of the screen.',
      'Lists of members, employees, titles and copies say what they show, for example “Showing 24 members at Central”. While more can be loaded, they say “Showing the first 50 …”.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'A photo at each kiosk card scan (optional)',
    for: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
    lines: [
      'Master Control → Shifts & holidays → “A photo at each kiosk card scan”: off unless you switch it on, and a branch can have its own.',
      'Where it is on, the kiosk takes a small photo at each card scan. Open it from the day in Staff → Attendance. Photos are deleted after 40 days.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Try a module before staff have it',
    for: ['SUPER_ADMIN'],
    lines: [
      'Modules can now be set to Upcoming. Only Super Admins see an Upcoming module: it shows in your menu with “Upcoming” under its name, and you can open it and use it live. For staff it is still off and not in their menu.',
      'What you save there is real and stays when you switch the module on. Its daily jobs and reminders, and what it does by itself in other parts (emails, the cash book), wait until it is on.',
      'Coming soon and Off stay closed to everyone, you included.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'TDS: deducted, deposited and filed',
    for: ['BRANCH_OWNER', 'FINANCE_ADMIN', 'ACCOUNTANT'],
    lines: [
      'Finance → TDS shows the TDS deducted on payments to vendors and on salaries, by quarter, month and section, with what is still to deposit and when it is due.',
      'Record the challan you deposited TDS with (BSR code, date, serial number and amounts) against the deductions it paid; correct or cancel it with a reason.',
      'Mark the quarterly returns filed (26Q for vendors, 27Q for non-resident vendors, 24Q for salaries) with their token number.',
      'Export the quarter as an Excel workbook for your CA, in the layout of the returns. Salaries are listed by employee for those who see every payslip, else as each month’s total.',
      'One challan pays one financial year’s TDS: March’s and April’s are deposited on two challans.',
      'Keep the deductor’s address and person responsible, and the TDS sections, rates and limits, under TDS → Settings or Master Control → TDS. The organisation’s TAN and PAN are entered once, under Master Control → Organisation.',
      'A notice reminds you five days before TDS is due to be deposited (the 7th of each month, 30 April for March).',
      'Vendor limits lists the vendors near or over a section’s yearly limit, with any TDS not deducted.',
      'TDS is switched on in Master Control → Modules; it starts off.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'A shorter menu: one entry for each area, its pages as tabs',
    for: ['ALL_STAFF'],
    lines: [
      'The menu has new groups: Members & enquiries, Staff, Circulation, Collection, Operations, Finance, Analytics, Organisation and Settings, then My employment and Help.',
      'Each area is one entry in the menu. Its pages are tabs along the top of the page, for example Finance → Cash at branch has Cash book and Cash reports.',
      'You only see the tabs you may open. Use the Left and Right arrow keys to move between tabs and Enter to open one.',
      'Only one menu group is open at a time: opening another closes the one before.',
      'Every page keeps its address, so your bookmarks and the links in notices and Help still work.',
      'Some pages have moved group: the overviews, the monthly report, weekly reviews and importing are under Analytics; partners, stock, event photos, incidents, assets and upkeep are under Operations; payments, plans, deposits, discounts, the cash book and tax invoices are under Finance; kiosks are under Organisation → Devices; the Training hub is under Staff.',
      'The password vault is now called Passwords, and the print kit Print & brand kit.',
      'Screens now spell “Organisation” the same way everywhere.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Your organisation’s PAN and TAN',
    for: ['BRANCH_OWNER', 'FINANCE_ADMIN', 'ACCOUNTANT'],
    lines: [
      'The organisation’s registered name, PAN and TAN, entered once under Master Control → Organisation, are the ones TDS is filed under.',
      'Purchase orders now show the organisation’s PAN beside its GSTIN.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'TDS on the payment form',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN', 'ACCOUNTANT'],
    lines: [
      'TDS on a payment is now in whole rupees.',
      'Where TDS is switched on, paying a bill suggests the section from the vendor’s work, shows what they were paid this year and fills in the TDS once a section’s limit is crossed (20% without a PAN). When you are paying all that is owed, the amount paid drops by the TDS, so the two add up to the bill.',
      'A payment whose TDS was deposited can no longer change its TDS or be reversed until its challan is corrected.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Staff petty cash for people who work across branches',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'DELIVERY_PERSON', 'HR_ADMIN', 'FINANCE_ADMIN', 'ACCOUNTANT'],
    lines: [
      'A new page, Finance → Staff petty cash, keeps the cash held by someone who works across branches, like an area manager or a rider. It is switched on in Master Control → Modules.',
      'Cash given to a person counts once they confirm they have it. If it didn’t reach them they say so, and the person who gave it is told.',
      'They enter each spend with the branch it was for, the day and photos or PDFs of the bills (or why there is none), up to 10 chosen at once, and can add more bills later, up to 10 in all. They can’t spend more than they hold.',
      'Cash given against a request that didn’t arrive, or was cancelled, leaves the request waiting again. A person is told when cash given to them is cancelled.',
      'They can ask for cash; those who manage it at the branch give what was asked or decline with the reason.',
      'Those who manage it see what each person holds, give and take back cash, take back a spend entered by mistake, and see each branch’s spends and the month’s report per person and per branch, all of which can be saved as Excel.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Cash at branch: the new name of the cash book',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
    lines: [
      'The cash book is now called Cash at branch. Old links and bookmarks still open it.',
      'Petty cash from head office is sent from the branch’s Petty cash tab and counts only once someone at the branch confirms it arrived. If it didn’t, they say so with the reason, and the sender is told. The branch’s own top-up is now only from the drawer.',
      'A petty cash spend keeps up to 10 files: choose them all when you enter the spend, or add bills or payment records later with "Add a file".',
      'Petty cash from head office is confirmed by someone who works at the branch, never by someone else at head office. The branch is told when head office cancels it.',
      'Master Control → Cash at branch sets how many days a branch may hold its cash, counted from the day the oldest cash in hand came in, and the most it may hold. Handing over a little, or handing over and taking it back, doesn’t start the count again. While a branch has cash to hand over, only the accountant can move its drawer cash to petty cash, with the reason. A branch past either is told to hand its cash over, on its page and each morning, and so are those who receive cash for all branches. Cash reports show which branches have cash to hand over.',
      'Closing the day and handovers with their count stay as they were.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'Finance: Purchases & payments on one page',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN', 'ACCOUNTANT'],
    lines: [
      'Finance → Purchases & payments puts purchase orders, bills, payments, vendors and their settings on one page (its Orders, bills and payments tab, beside Purchasing reports and Expense reports), with one vendor filter for every tab and what is waiting for your approval at the top. The old Expenses, Bills due, Purchase orders, Vendors and Vendor bills pages open the matching tab.',
      'Bills: bills with or without a purchase order are one list, for a vendor on your list or someone paid once. Each shows To pay, Part paid or Paid. A vendor’s bill number can’t be entered twice for a bill without an order; against orders, a number already used on another order is flagged and needs a reason (one invoice may cover several orders). A draft holds no bill number until it is added.',
      'A bill to pay with nothing paid on it can still be put right with Edit bill, by whoever added it or those who change everyone’s records. A draft or a bill sent back that won’t be sent can be cancelled.',
      'Bills go straight to To pay. Your organisation can ask for approval in Purchasing settings (Bills need approval, off to start). Where a vendor or the settings ask for a purchase order, a bill without one asks why; rent and the utilities never do.',
      'Payments are records of their own: pay a bill in parts or in advance, with the TDS deducted and its section, the mode and the company bank account it was paid from. Correct or reverse a payment with a reason. The Payments tab lists the money paid out and exports to Excel.',
      'Vendors: a new vendor needs its PAN (not a non-resident). Mark whether its bills need a purchase order, add work tags, and keep its cancelled cheque, PAN card and GST certificate. Details missing lists those still to complete.',
      'Owners add the company’s bank accounts on the Settings tab or under Master Control → Company bank accounts; only the last 4 digits are ever shown.',
      'Purchase orders: prices are optional, Librarians and Accountants can raise them, and an approved order can be sent on WhatsApp from your own phone. An order with a line without a price always needs approval, and its bill is flagged for the price it gives.',
      'Paying by bank asks which company account it left from whenever the branch has one. The expense report counts the TDS deducted apart from the money paid. The vendor’s PAN in the payments list shows only to those who pay the bills.',
      'A new branch role, Accountant, raises orders and bills, pays them, and changes only the records they made.',
      'Bills entered before today keep their history: each one paid before is listed once on the Payments tab, marked as paid before payments were kept as records, and stays as it was.',
    ],
  },
  {
    date: '2026-12-22',
    title: 'A new look for the website',
    for: ['ALL_STAFF', 'MEMBERS'],
    lines: [
      'The website at storymaze.in has a fresh new look: a night-sky top with glowing book covers, clearer plans and prices, and easier pages for branches, contact and franchise enquiries.',
      'Everything works as before: the same plans, prices, branches, books, forms and sign-in. It reads well on phones and prints cleanly, and the Look switch at the foot of every page offers Night sky (the new look) or Reading room.',
      'Feedback forms, offer letters and referral pages use your library’s own colour.',
    ],
  },
  {
    date: '2026-12-21',
    title: 'Stories is now StoryMaze, at storymaze.in',
    for: ['ALL_STAFF', 'MEMBERS'],
    lines: [
      'The library’s name is now StoryMaze. The website, the member area, emails, letters, ID cards, receipts and greetings all say StoryMaze.',
      'New addresses: the website is storymaze.in, the member area is storymaze.in/account and the staff console is app.storymaze.in. Update your bookmarks and the app on your phone’s home screen.',
      'Emails now come from @storymaze.in addresses. The old storiesforall.in addresses and links, including QR codes and check links on letters printed before today, no longer work.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Import: stopping a stuck import, and safer checks and rollbacks',
    for: ['BRANCH_OWNER'],
    lines: [
      'A Super Admin can now stop an import or a rollback that is stuck, with a reason. What it brought in stays and it never starts again by itself; the page says who stopped it and why, and how many rows it left to import, and a stopped import can still be rolled back.',
      'Checking a file of books on loan again, after part of it was imported, no longer counts the same book twice in the "more books than the plan lends" warning.',
      'A child is no longer brought in while their parent or guardian’s row is still being tried, and a rollback keeps a guardian only while a child of theirs is really staying.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Partner code when registering a member',
    for: COUNTER,
    lines: [
      'Where Partner tie-ups is on, the "Register member" dialog has a "Partner code" box. Type the code of the school, company or society the member comes from; an unknown, ended or other-branch code is refused at the box in plain words.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Hiring: joining with a sign-in, safer places and offers',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'HR_ADMIN'],
    lines: [
      'When you mark a candidate Joined, you can invite them to sign in to Stories in the same step, with the role and branch you choose. Their joining email carries the sign-in link. If email is off, you are told plainly and nothing is saved.',
      'An opening never takes more people than its places, even when two people mark candidates Joined at the same moment.',
      'Rejecting a candidate after "Make offer" removes the draft employee record it made, unless something else already hangs off it: then you are told so, and how to remove it ("added by mistake"). If attendance or payroll is being worked out at that moment, you are asked to try again in a few minutes.',
      'The joining email says who links their sign-in: their invitation, or, without one, HR once they have signed up.',
      'The website applications inbox opens faster.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Interviews: access and the "My interviews" menu',
    for: ['ALL_STAFF'],
    lines: [
      'Once an interview is cancelled, the interviewer no longer sees it or the candidate.',
      '"My interviews" shows in your menu only once you have been asked to interview someone, including for interviews booked before this change.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Leaving: assets on the exit checklist',
    for: ['BRANCH_OWNER', 'HR_ADMIN', 'SENIOR_LIBRARIAN', 'FINANCE_ADMIN'],
    lines: [
      'Where the asset register is on, the exit checklist has "Assets of the organization returned", listing what the person still holds. It ticks itself once everything is taken back.',
      'To finish the exit while something is still with them, choose why (written off, or to be recovered later) and write a note.',
      'Once they have left, an asset written off on their exit checklist says so on its page and can be disposed of without taking it back.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Short leave and the Dashboard',
    for: ['ALL_STAFF'],
    lines: [
      "Leave → Short leave lists approved short leave too. HR who adjust leave can cancel someone's short leave with a reason, and the person is told.",
      'The Dashboard counts the short leave, comp-offs and holiday calendar requests waiting for your decision, each linking to them.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Messages, website enquiries and imports go through at once',
    for: ['ALL_STAFF'],
    lines: [
      'WhatsApp messages and emails are sent as soon as they are queued, not only at the next check a quarter of an hour or more later.',
      'Website membership enquiries become enquiries by themselves again where the branch’s setting says so, and imports from an old system run through without stopping.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Easier to use with a screen reader, voice control and a phone',
    for: ['ALL_STAFF'],
    lines: [
      'Your account button and Find at the top of the console are named by what they show, so voice control finds them by the words you see; Edit, At branches and the Members overview stages are named the same way.',
      'Green labels such as Active and Available are a little darker, so they are easier to read.',
      'On a phone, the website pages of the console no longer scroll sideways (the Publish button moves to a second line at the top), nor do the monthly branch report and a member’s deposit history: their tables scroll in their own box.',
      'The deposit adjustment window’s Type and Direction fields are labelled like the rest.',
      'On a phone, an expense’s details and the website editor’s lists (a job’s responsibilities and the like) fit the screen: long values wrap, and a row’s ↑, ↓ and Remove buttons go under its fields.',
      'Text buttons such as Mark restricted stay easy to read while the pointer is over them, and an upkeep task’s photos are named by the words their buttons show.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Website books, branch call buttons and album photos read out in full',
    for: ['MEMBERS'],
    lines: [
      'On the website, a book on a shelf and a branch’s Call button are named by the words they show, with the author and the branch read out to screen readers.',
      'In Photos, each photo of an album is named by its caption, then “Open photo 1 full size” and so on.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Incident register',
    for: ['ALL_STAFF'],
    lines: [
      'Organization → Incidents: record anything that went wrong at a branch (an injury, damage, a theft, a complaint, a safety problem) with when and where, how serious it is, the people involved, what happened and what was done at once.',
      'Give an incident to someone to handle, add follow-up actions with an owner and a due date, add photos or a PDF, and close it with the outcome once every action is done. Those involved are told.',
      'Owners and HR can mark a sensitive incident restricted: then only they and the people handling it see it. Each opening of an incident or its files is recorded in the activity log.',
      'The Report tab counts incidents by branch and kind over the months you choose.',
      'A member or employee named on an incident is kept: close the membership or offboard them instead of deleting the record.',
      'A Super Admin switches it on (Master Control → Modules).',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Password vault',
    for: ['ALL_STAFF'],
    lines: [
      'Organization → Password vault: Branch Owners keep the branch’s passwords for its devices, Wi-Fi and website accounts, and choose the roles and people who may see each.',
      'Those it is shared with press Show to see one password at a time (after the second sign-in step, where their role asks for it) and can copy it. Every showing is recorded, and owners see who looked under "Who looked".',
      'Passwords are kept sealed: lists, exports and the activity log never show them, and a changed password leaves no copy of the old one.',
      'A Super Admin switches it on (Master Control → Modules); while it is off, nobody can have a password shown.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Print and brand kit',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'WEBSITE_EDITOR'],
    lines: [
      'Organization → Print kit: posters, standees, visiting and ID card templates, social media templates and logos from head office, by category, ready to download.',
      'Some items can be filled in for your branch: you get a PDF with its name, address, phone and a QR code to the page where people join, in your organization’s colour with its logo.',
      'Head office adds items and new versions of their files (branch managers are told), archives what is out of date and sees how often each organization took each item.',
      'Head office switches it on for every organization (Master Control → Modules).',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Event photo albums',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'MEMBERS'],
    lines: [
      'Members → Event photos: make an album for an event at your branch (title, date, a few words), add its photos (they are made smaller before they upload), write captions and tag the members in them.',
      'Publish an album to the members of the branch, or only to members on chosen plans. Take it back or delete it whenever you need to.',
      'Members and parents can say no to photos in their account, and you can record what they tell you on the member’s page. Tagging such a member shows a warning, and publishing an album that has them asks you to confirm you have permission for it.',
      'Photos open only for someone signed in who may see the album: a photo’s address alone shows nothing.',
      'To save space, albums are archived 12 months after their event (a Branch Owner can change this): the full-size photos are removed and the small copies stay.',
      'Members: published albums are under Photos in your account.',
      'A Super Admin switches it on (Master Control → Modules).',
    ],
  },
  {
    date: '2026-12-20',
    title: 'Stock of bookmarks, bags and supplies',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
    lines: [
      'Collection → Stock keeps count of what each branch has that isn’t a book: bookmarks, bags, stationery, merchandise and supplies.',
      'Keep the list of items (SKU, category, unit, price and GST rate) once for every branch. At each branch, record stock received (from a purchase order too), sent to another branch, used, and written off with a reason.',
      'Count the stock now and then: Stories records each difference with the reason you give.',
      'Stock never goes below zero unless a senior librarian or owner gives a reason.',
      'Set a low level for an item and the branch’s staff get a notice when the stock falls to it.',
      'A Super Admin switches it on (Master Control → Modules).',
    ],
  },
  {
    date: '2026-12-20',
    title: 'The members’ shop',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON', 'FINANCE_ADMIN', 'MEMBERS'],
    lines: [
      'Members can buy the branch’s items in their account (Shop) and pay online, then collect them at the branch or have them come with their next home delivery.',
      'Members → Shop orders: sell at the counter, get online orders ready, put them on a home delivery and hand them over. The member gets a message when their order is ready.',
      'An order put on a home delivery shows on the Deliveries board and in the dispatch window, so it goes in the bag; the rider ticks it as handed over when reporting the visit. It counts as handed over only then, and comes back to Shop orders if the visit fails or the rider leaves it unticked.',
      'Paid items are kept aside for the order, so two members can’t buy the last one; cancelling an order puts its items back. A paid order cancelled is marked for a refund, made on Payments as usual.',
      'Every sale has its receipt, and a tax invoice where your branch issues them.',
      'A Super Admin switches it on (Master Control → Modules).',
    ],
  },
  {
    date: '2026-12-19',
    title: 'Leave policies per job title',
    for: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
    lines: [
      'Master Control → Leave policies: a policy gives leave types with their own days a year, how they are credited (monthly, yearly, after probation or by hand), how many carry forward and whether unused days may be paid out, and its own working week (weekdays off and alternate Saturdays).',
      'Each job title follows a policy, and the rest follow the default; HR can pick another for one person from their profile (Leave → Change leave policy).',
      'Press “Set up the Standard policy” once: it is exactly what everyone has today, so nobody’s leave changes until you change it. A change to a policy starts next month and never rewrites what was credited or finalized.',
      'Moving a person or a job title to another policy, or giving someone a new job title, also starts next month: the days already worked this month keep the policy they started with. Their Leave tab shows the one coming.',
      'A branch’s own list of leave types no longer hides Comp-off: the person’s policy decides it.',
    ],
  },
  {
    date: '2026-12-19',
    title: 'Holiday calendar for each branch',
    for: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
    lines: [
      'Staff → Holiday calendar shows a branch’s year: the organisation’s holidays and the branch’s own changes. Export it to Excel or CSV.',
      'A branch manager asks for a holiday, an extra working day or a half day at the branch, with the reason; HR approves or rejects it. Approved days count in attendance and leave.',
      'A month that is finalized can no longer change.',
      'A change can’t be approved, or undone, on a day someone at the branch has leave or short leave waiting or approved: the message names them. Cancel their leave first and apply again after.',
      'Check-in kiosks follow the calendar: awake on an extra working day, asleep on the branch’s own holiday.',
    ],
  },
  {
    date: '2026-12-19',
    title: 'Late marks, short leave, the sandwich rule and comp-offs',
    for: ['ALL_STAFF'],
    lines: [
      'Where your leave policy says so, My leave has “Ask for short leave” (a few hours of one day) and “Ask for a comp-off” (a day back for working on a weekly off or holiday). Both are approved like leave.',
      'An approved comp-off adds a day to your Comp-off balance; use it before the date shown, or it expires. Each day you take uses the comp-off that expires first, so leave after a day’s expiry date can’t use that day.',
      'Your policy may allow a number of late marks a month; beyond them, each further one (or every few) takes half a day when the month is finalized. The register shows the reason on the day. Coming in late on a weekly off or holiday you chose to work doesn’t count.',
      'Short leave excuses only the time it covers: short leave from the start of the day lets you come in later, short leave to the end of the day lets you leave earlier.',
      'With the sandwich rule on, weekly offs and holidays between two days of leave count as leave too; the request says which days.',
      'Leave approvers find short leave and comp-offs on their own tabs under Staff → Leave.',
    ],
  },
  {
    date: '2026-12-19',
    title: 'Import from your old system',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER'],
    lines: [
      'Moving to Stories from another system? Organization → Import from old system brings in your members (with their family members), their current plans, the deposits you hold and the books they have out, from Excel or CSV files.',
      'Download the template for each, fill it in (or use your old system’s export: common headings are understood), and Stories checks every row first without changing anything. The report lists each row to fix by its row number in your file, with how to fix it.',
      'Import when it is right. Large files are worked through in the background, with progress shown; importing the same file again never brings anyone in twice. Each member keeps their old number for searching, and can keep it as their member number.',
      'Brought in the wrong file? Roll the import back, as long as nothing has happened to what it brought in since.',
      'For an owner with every branch; a Super Admin switches it on (Master Control → Modules).',
    ],
  },
  {
    date: '2026-12-19',
    title: 'Invite staff by email',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'HR_ADMIN'],
    lines: [
      'Staff → Invite by email: enter the person’s name, email address, roles and branches. They get an email with a link that works once, for 7 days, and sign in with Google or a sign-in link sent to that address to start.',
      'Staff lists invitations waiting to be accepted (for the branches you look after): send one again (with a new link) or cancel it. Email must be set up for Stories for invitations to go out; if it isn’t, the page says so.',
      'An invitation only works while whoever sent it can still give those roles: if their own roles change first, send a new one.',
      'Giving roles to someone who already has a Stories account works as before.',
    ],
  },
  {
    date: '2026-12-19',
    title: 'Invite a franchise owner',
    for: ['SUPER_ADMIN'],
    lines: [
      'Organization → Organizations → Invite a franchise owner: when they accept, their franchise organization is made with Stories’ standard settings and them as its owner (with their record in People), ready for their branches and plans.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Upkeep tasks',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON', 'HR_ADMIN', 'FINANCE_ADMIN', 'EMPLOYEE'],
    lines: [
      'Branch upkeep → Upkeep tasks: anyone at a branch reports a problem (what, where, how urgent) with a photo, and the branch’s managers are told.',
      'A manager gives it to someone on staff or an outside handyman (name and phone) with a due date. It is marked done with a photo of the work, and the person who reported it or a manager signs it off or reopens it.',
      'Managers record what it cost; where Bills and expenses is on, one press opens a new expense with the task filled in.',
      'Overdue tasks are listed, counted on the Dashboard and reminded each morning. Switched on per branch by a Super Admin in Master Control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Branch checklists',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'EMPLOYEE'],
    lines: [
      'Branch upkeep → Branch checklists: the opening, closing and monthly safety checklists, and your own, with ready-made items to start from.',
      'Owners and Senior Librarians set when each is filled in (every day, some days of the week, or a date each month) and by what time.',
      'The person on duty ticks each item, says why one could not be done and adds the photos asked for. Once submitted, nothing on it changes.',
      'Late and missed checklists are listed for 30 days and counted on the Dashboard, and managers are told each morning of the ones missed. Switched on per branch in Master Control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Policy circulars',
    for: ['ALL_STAFF'],
    lines: [
      'Staff → Circulars (HR and Owners): publish a policy or notice with a PDF if there is one, for chosen branches, roles and departments, with a day to acknowledge it by.',
      'Staff see the circulars waiting for them when they sign in, and under My employment → My circulars, and acknowledge each one; who and when is recorded.',
      'Those who haven’t are reminded each morning near the date. Each circular’s report shows who has acknowledged it and can be exported.',
      'A changed circular is published as a new version that everyone acknowledges again. Switched on in Master Control → Modules for the whole organization at once.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Asset register',
    for: ['ALL_STAFF'],
    lines: [
      'Branch upkeep → Assets: each branch’s scanners, computers, printers, bikes and more, each with its own tag, purchase details, warranty and AMC dates, and its invoice and warranty card.',
      'Hand an asset to someone and take it back with its condition, move it to another branch, send it for repair, and dispose of it with a reason. Its history keeps every step.',
      'Managers are told 30 and 7 days before a warranty or AMC ends. Branch upkeep → Asset report lists every asset with what it cost and can be exported.',
      'Staff see what they hold under My employment → My assets. While someone serves notice, their Lifecycle tab lists the assets to take back, and the exit can’t be completed until they are.',
      'Switched on per branch in Master Control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Reporting lines and the org chart',
    for: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN'],
    lines: [
      'Staff → Org chart shows who reports to whom at a branch or in a department, as a tree you can print.',
      'Master Control → Reporting lines and notice: HR can send leave, short leave, comp-off, attendance corrections and staff’s own expenses to the person’s manager (“Reports to”) first, for the hours set, with a reminder before. After that they go to everyone who approves them, as before. It starts switched off.',
      'A request with a manager shows “With … until …” under Staff → Leave, Staff → Attendance and on the expense; the manager sees “Waiting for you until …”. The manager still needs the right to approve at the branch. A Super Admin may decide at any time.',
      'Nobody can report to themselves, and a reporting line can’t go round in a circle.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Resignations from your own login',
    for: ['ALL_STAFF'],
    lines: [
      'My employment → Resignation: hand in your resignation with the last working day you propose. It shows your notice period and the day it ends. You can withdraw it until HR accepts it.',
      'HR and your manager are told. HR accepts it under Staff → Resignations with your last working day; another day, or a day before your notice ends (which shortens it), needs a reason.',
      'HR works through the exit checklist (handover, documents, final settlement). The day after the last working day the person moves to offboarding by themselves and their sign-in ends; nobody punches or takes leave for them after that day.',
      'A resignation moves with the person when HR changes their branch.',
      'HR sets the notice period for the organization and for each job title in Master Control → Reporting lines and notice.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Hiring',
    for: ['ALL_STAFF'],
    lines: [
      'Hiring → Job openings: open a job at a branch, add candidates with their CV, or take them in from the website’s Careers form under Hiring → Website applications. You see only the website applications sent to the branches where you manage hiring, and take them into an opening at that branch. The same phone or email can’t apply twice for one opening.',
      'Move each candidate along: shortlist, book an interview with staff of the branch, reject with the reason, make an offer and mark them joined. CVs are private to those who see hiring at the branch and the interviewers of a booked or held interview who still work there.',
      'An opening with applications stays at its branch.',
      'My employment → My interviews lists the interviews you are chosen for: open the CV and give your notes and rating once it has started.',
      '“Make offer” adds the candidate to People and opens their offer letter, filled in. “Joined” starts their onboarding and, where the joining email is switched on under Notifications, emails them how to sign up; the page tells you whether it went.',
      'Hiring is switched on in Master Control → Modules; it starts off.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Attendance register',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
    lines: [
      'Attendance has a Register tab: everyone at the branch by day for a month, each day as a coloured letter (present, half day, absent, leave, weekly off, holiday) with late marks, missed check-outs, field days and days changed by hand.',
      'Each person’s totals follow their row, and “Absences worth a look” lists anyone with two or more absences on Mondays or Fridays or next to a holiday or leave.',
      'Print it (landscape, with your organisation’s logo) or export it to Excel or CSV.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Check in only at the branch, and field days',
    for: ['ALL_STAFF'],
    lines: [
      'A branch can have a check-in area: a manager stands at the branch and presses “Use my location” (Attendance → Check-in places), or types it in, with a radius.',
      'Where HR switches on “Check in only at the branch” (Master Control → Shifts & holidays, for everyone or one branch), your phone asks to share its location when you check in or out, and it works only at the branch. A phone unsure of where it is gets some slack, never more than the radius again.',
      'Working at another branch or out in the field? Your manager sets field days: you then check in at that branch, or from anywhere in the field, and the day shows it.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Limits on attendance changes, and the Exceptions list',
    for: ['ALL_STAFF'],
    lines: [
      'HR can limit how many corrections a person asks for in a month and how far back (for everyone, or one branch). My attendance says how many you have used.',
      'A manager’s own change beyond those limits asks why; it is saved, and goes on Attendance → Exceptions for HR to look at and mark looked at. Adjusting several people at once, those beyond the limits stay in the dialog to say why.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Check-in kiosk at the branch door',
    for: ['ALL_STAFF'],
    lines: [
      'A branch manager can turn a tablet at the door into a check-in kiosk (Staff → Kiosks → “Make this device a kiosk”). Staff tap their name and enter their PIN, or scan their staff card’s QR code; the kiosk shows the time and says hello or goodbye.',
      'Set your own 4 to 6 digit PIN in My attendance. The kiosk shows only first names and photos, sleeps outside the branch’s hours, and can be switched off from the Kiosks page at any time.',
      'Staff cards get a kiosk code from the Kiosks page; print the cards again afterwards. Kiosks come with the new “Check-in kiosks” module, off until a Super Admin switches it on.',
      'Where your branch checks where staff check in, a kiosk is set up at the branch and checks in only while it is there: let the tablet use its location.',
      'Forgot to check out of a night shift? Tapping in that evening starts the new night; the morning stays a missed check-out for your manager to fix.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'More and Bulk actions menus',
    for: [...COUNTER, 'HR_ADMIN', 'SUPER_ADMIN'],
    lines: [
      'A member’s page keeps Edit as its button; Issue / return, Library ID card, Suspend or Reactivate, Close membership and Delete are now under “More”. An employee’s profile has “More” too, with their staff ID card.',
      'Members, Employees and Inventory have a tick box on each row (the one at the top ticks every row shown) and a “Bulk actions” menu for the rows ticked. On Inventory it prints labels for the copies ticked.',
      'Something in these menus that can’t be used yet stays listed, greyed out, with the reason under it, such as “Choose at least one member” or “You can’t do this at this branch”. The menus work with the keyboard: the arrow keys move, Escape closes.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'ID cards for many members or staff at once',
    for: [...COUNTER, 'HR_ADMIN'],
    lines: [
      'On Members or Employees, tick the people and choose Bulk actions → “ID cards (PDF)”, or “ID cards for everyone listed” for the whole list as filtered.',
      'You get one PDF of A4 pages, ten cards a page at their real size with lines to cut along, in your organization’s colour and logo. Up to 100 cards in one file.',
      'Only active members and people working here get a card; the others are left out and counted. Staff ID cards show the employee ID, job and branch, and one person’s card is under “More” on their profile.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Birthdays',
    for: [...COUNTER, 'HR_ADMIN', 'FINANCE_ADMIN'],
    lines: [
      'Members → Birthdays lists the members (children too) and staff of your branch with a birthday today, in the next 7 days or this month, with a link to call or send wishes on WhatsApp, the greeting signed with your organization’s name. For a child, the link goes to the guardian.',
      'The Dashboard shows how many birthdays there are today and in the next 7 days.',
      'Birthday wishes can also go out by themselves each morning, to everyone, those added before Birthdays was switched on too: they are off until your organization turns on “Birthday wishes” in Master Control → Notifications. Staff wishes go in the app or by email.',
      'Birthdays is new and switched off until a Super Admin switches it on in Master Control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Records missing details',
    for: [...COUNTER, 'HR_ADMIN', 'FINANCE_ADMIN'],
    lines: [
      'Members → Missing details lists the members and employees of your branch whose record lacks something needed, such as a mobile number, date of birth, guardian, Aadhaar number or salary bank account. Each chip shows how many, and “Fill in” opens the record.',
      'The Dashboard shows how many members and employees are missing details, older records included.',
      'Branch Owners with all branches choose which details every member needs with “Choose what members need”. Employees need what HR asks everyone for in Job titles & checklists.',
      'Records missing details is new and switched off until a Super Admin switches it on in Master Control → Modules.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Download every payslip of a month',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'HR_ADMIN', 'FINANCE_ADMIN'],
    lines: [
      'On Payroll, once a month is approved, “Download all payslips” saves every payslip of that branch in one PDF, a page each in name order. A very large team gets a zip of PDFs of 100 payslips each.',
      'Each download is kept in the audit log.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Notes on a member’s record',
    for: COUNTER,
    lines: [
      'A member’s page now has Notes at the foot of the Overview: write what the next person at the counter should know, such as a promise made or a call. Your name and the time are added, and the newest note shows first.',
      'You can change or remove your own note for 15 minutes after writing it. After that a note stays as it is: press “Add a correction” to put it right, and the correction says which note it corrects.',
      'Everyone who can see the member reads the notes, and the audit log keeps every note, change and removal.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Who else is away, when you decide leave',
    for: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
    lines: [
      'On Leave → Requests (and an employee’s Leave tab), Approve first shows everyone else at the branch on approved or waiting leave on any of the request’s days, marking those in the same department, with Approve and Reject in the same window.',
      'Approve selected first shows each chosen request’s busiest day, with the warning on any that would leave the branch short, before approving them together.',
      'It says how many would be away on the busiest day, and warns when that is more than a set share of the branch’s staff or of the department. The decision is still yours.',
      'The share is 25% unless you change it under Master Control → Leave types → Warn when many are away; a branch may keep its own.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Archiving a branch lists the work still open there',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER'],
    lines: [
      'Archive on Organization → Branches now first lists what is still open at the branch: plans, books on loan, deposits, copies, deliveries, transfers, staff, unpaid payment links, cancelled links the payment gateway hasn’t closed yet, refunds waiting for approval and refunds still on their way, each with its count and a link to where it is dealt with.',
      'A branch can be archived only once nothing is left. Press “Check again” after finishing or moving the work.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Offer letters accepted online',
    for: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'EMPLOYEE'],
    lines: [
      'A released offer letter now waits for an answer. The person reads it and presses “I accept”, or “Decline” with a reason, before the date to accept by: on My profile → Your offer letter if they can sign in, or on the website through a joining link HR sends them.',
      'HR makes the link with “Joining link” on the offer. It is shown once and a new link stops the old one. Once the offer is answered or its date passes, the link only says so (no terms, no letter); a replaced or withdrawn offer’s link no longer works.',
      'If you link someone’s account after releasing their offer, the offer becomes theirs to read and answer when signed in.',
      'Stories records who answered, when, the browser and the internet addresses the answer came through, and tells HR. The offer letters list shows the answer under each offer.',
      'Offers released before today are not answered online: settle them with a signed copy as before.',
      'While someone is joining, accepting is one of the items on Complete my profile, and it ticks “Offer letter signed” on their checklist.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Large refunds need a second person',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
    lines: [
      'Master Control → Library rules has a new setting, Refunds that need a second person: an amount in rupees above which a refund must be approved by someone else. It is off until you set it, and a branch may keep its own.',
      'The limit is for all the refunds on one payment together: what was refunded on it before counts, so a large refund can’t be split into small ones.',
      'Above it, the Refund dialog’s button reads “Ask to refund”. Nothing is refunded yet: the request waits on the new “Waiting for approval” tab of Payments & refunds, and those who may approve refunds at the branch are told.',
      'A Branch Owner or Finance Admin other than the person who asked presses “Approve” (the refund is made then, online ones through the payment gateway) or “Reject” with a reason. Whoever asked can “Withdraw” it until then, and is told of the decision.',
      'A UPI or bank transfer is asked for without a reference: whoever approves it sends the money and enters the transfer’s reference when approving.',
      'If an approved online refund fails at the gateway afterwards, whoever asked and whoever approved are told, so it can be asked for again.',
      'An approved refund counts like any other: cash paid back leaves the branch’s cash book, and a payment with a tax invoice gets its credit note.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'The daily summary by email',
    for: ['ALL_STAFF'],
    lines: [
      'If you have not read your daily summary in Stories by 11 am, it can now come to you by email, once: the same lines, your branches and the day, with a button to open Stories.',
      'It is off until your organization switches on the Daily summary email under Master Control → Notifications (for the organization or one branch), and needs email set up and the Email module on. If you work at several branches, it comes when it is on at any one of them.',
      'Nothing is emailed once you have pressed “Got it”. Reading the email does not mark it read: press “Got it” in Stories.',
    ],
  },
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
      'A new module, GST invoices, issues a tax invoice with each payment and a credit note with each refund, numbered without gaps for each financial year and never changed once issued. It is switched on in Master Control → Modules.',
      'Owners and Finance with all branches enter the GST details under Master Control → GST invoices: legal name, GSTIN, state, the invoice and credit note series, the SAC and rate of plans and delivery fees, and whether plan prices include GST. A branch with a GSTIN of its own can have it. Without a GSTIN, payments get receipts only.',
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
      'A new module, Member discounts, lets Owners keep a fixed list of discounts (a percentage or an amount, for some plans, between dates) under Members → Member discounts. It is switched on in Master Control → Modules.',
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
      'A new menu, Purchasing, keeps the organisation’s vendors (phone, email, GSTIN, payment terms and the bank account shown by its last 4 digits only) and the branch’s purchase orders. It is switched on branch by branch in Master Control → Modules.',
      'Vendors’ contact, GSTIN and bank details show to those who see purchasing for all branches; staff of one branch see the vendors’ names and payment terms to pick from, and each order shows its own vendor’s contact.',
      'Raise a purchase order for books (found in the catalogue, or a new ISBN looked up) and other items, with the quantity, price, discount and GST of each. It is numbered PO-2026-00001 and so on for the whole organisation. A catalogue title needs its ISBN to be ordered.',
      'Orders are approved by their total: up to a set amount as they are sent, then by the branch, and above the branch’s limit by someone for all branches. Nobody approves their own. Master Control → Purchasing settings sets the amounts.',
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
      'A new page, Cash and bills → Cash book, shows the cash in hand at your branch, the petty cash and any cash on its way to the accountant, with the day’s entries. It is switched on branch by branch in Master Control → Modules.',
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
      'Raise an expense or a vendor bill under Cash and bills → Expenses, with a photo or PDF of the bill, its category, the GST in it and, for a bill, its due date. It is switched on branch by branch in Master Control → Modules.',
      'Up to the branch’s limit, the branch approves it; above it, someone who approves for all branches does. Nobody approves their own. Those who decide are told, and so is the person who raised it.',
      'Pay an approved expense from the branch’s petty cash (entered in the cash book at once; for those who also keep the branch’s cash book) or by bank, with the day and the bank reference.',
      'Cash and bills → Bills due lists the bills still to pay, the soonest first, and those who pay are reminded each morning. Cash and bills → Expense reports shows each month by branch and by category, and saves as Excel or CSV.',
      'Owners set the categories, the approval limit (with a branch’s own if needed) and when bills show as due soon in Master Control → Expense settings.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Enquiries: follow up everyone who asks about joining',
    for: [...COUNTER, 'SUPER_ADMIN'],
    lines: [
      'A new list, Enquiries → Enquiries, keeps everyone who asks about joining at your branch, wherever they came from: a walk-in, a call, the website, a QR code, a referral, Facebook or Instagram. It is switched on branch by branch in Master Control → Modules.',
      'Give each enquiry to someone to follow up and set the day to call them back. "Due today" lists every follow-up for today and the latest ones left from earlier days, and each morning the person following up gets a reminder, however many are waiting.',
      'Mark an enquiry contacted, book a visit, or note why they didn’t join. Someone whose number already has an open enquiry, or who is already a member, is pointed out before a second one is added; at a branch you don’t work at, without their name.',
      '"Make them a member" opens the member form filled in from the enquiry; the new member is linked to it. Enquiries → Enquiries overview shows how many joined from each source and for each member of staff.',
      'A membership enquiry from the website can be made an enquiry with one click under Website → Submissions, or arrive by itself where an Owner switches that on in Master Control → Enquiry settings. If the person already has an open enquiry at another branch, it is added to that one and that branch is told.',
      'Super Admins can connect the organization’s Facebook page in Master Control → Facebook leads, so new leads from Facebook and Instagram lead ads arrive as enquiries at the branch each form is for.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Refer a friend',
    for: ['MEMBERS', 'BRANCH_OWNER'],
    lines: [
      'Members now find their own invitation link and QR code in the member area, under Profile → Invite a friend. A friend who opens it leaves their details, and the branch calls them about joining.',
      'Owners can give members a reward for each friend who joins and pays: an amount off, or extra days on, the member’s next plan. It is set in Master Control → Enquiry settings and given once per friend, by the referring member’s own branch.',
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
      'A new page for Super Admins, Master Control → Leftover files, finds stored files that no record uses any more: covers, website pictures, CVs, staff documents and photos, and logos left behind when a record was deleted, a picture replaced or an upload not saved.',
      'Looking changes nothing. The list shows each file’s kind, size, the date it was stored and why it is left over, and can be saved as a CSV or Excel file.',
      'Delete removes them only after you confirm. Each file is checked again just before, so a file that came back into use stays, and files less than two days old are never listed. The deletion is kept in the audit log; deleted files cannot be brought back.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Speed: how long the work behind each screen takes',
    for: ['SUPER_ADMIN'],
    lines: [
      'A new page for Super Admins, Master Control → Speed, shows the slowest work on the live site (each screen’s actions, the scheduled jobs, messages from Razorpay, WhatsApp and couriers) and the work that reads the most records from the database, for today, the last 7 days or the last 30.',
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
      'Until email is set up under Master Control → Email, the step is skipped, and the Dashboard tells Super Admins: “The second sign-in step is off until email is set up.”',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Emails, and one page for every notification',
    for: ['ALL_STAFF', 'MEMBERS'],
    lines: [
      'Stories can now send emails as well as WhatsApp messages and notices in the app: a payment receipt, “your plan is renewed”, “your plan ends soon”, and for staff “your leave was decided” and “your payslip is ready”. Each email carries your organization’s name, logo and colour, and replies go to the branch.',
      'Email is off until a Super Admin sets it up under Master Control → Email (the sender, its ZeptoMail key, and a test email to check it) and switches the new Email module on under Master Control → Modules. Until then nothing changes.',
      'A new page, Master Control → Notifications, lists every notification Stories sends, who gets it, and how it goes out: in the app, on WhatsApp, by email. Branch Owners with all branches choose for the organization and, where a branch should differ, for that branch; each choice says where it comes from. Every email starts off.',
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
      'This is the new Feedback and QR posters module, which is Off until a Super Admin switches it on in Master Control → Modules.',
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
      'This is the new Weekly branch reviews module, which is Off until a Super Admin switches it on in Master Control → Modules.',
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
      'The Training hub is a module of its own (Master Control → Modules), On from the start.',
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
      'Branch Owners with every branch set each branch’s monthly targets (new members, renewal rate, books issued) in Master Control → Branch targets.',
      'Each chart has a short description and a “Show the numbers” table beside it.',
      'These are part of the new Overviews and reports module, which is Off until a Super Admin switches it on in Master Control → Modules.',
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
      'This is the new Daily summary module, which is Off until a Super Admin switches it on in Master Control → Modules, for the organization or one branch.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Switch parts of Stories on or off',
    for: ['ALL_STAFF', 'MEMBERS'],
    lines: [
      'A new page, Master Control → Modules, lists the parts of Stories (desk and lending, reservations, transfers, home delivery, online payments, WhatsApp messages, the website, employees, attendance, leave, payroll, HR documents and letters) and whether each is On, Coming soon or Off, for the whole organization or for one branch. Super Admins change them; Branch Owners can see them.',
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
      'Owners with all branches can set the organization’s logo, brand colour and short name in Master Control → Branding.',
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
      'Master Control → All settings lists every area of settings you can change, with a search box: type what you want to change (for example “logo”, “professional tax” or “reserved book”) and open its page from the result.',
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
      'A branch can have its own reserved-book hold time and its own amount above which deposit adjustments need a second approval (Master Control → Library rules, Branch by branch).',
      'A shift can have different timings at a branch (Shifts & holidays → At branches): attendance there is timed by them, and adjusting a missed day there fills in those hours. A branch can offer only some of the leave types (Leave types → Branch by branch); people at that branch can apply only for those types.',
      'Each value says where it comes from: “Comes from: organisation” or “Comes from: this branch”. “Use organisation setting” drops the branch’s own value.',
      'Every branch now has a state (Organization → Branches); a branch saved before is in the state its address names until you choose one. Payroll settings can hold professional tax slabs for each state, and a branch’s staff pay their state’s slabs; branches in other states keep the organization’s slabs. Changing a branch’s state marks its draft payroll to prepare again; while its payroll waits for approval, approve it or send it back first.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Google Maps for home delivery',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON', 'MEMBERS'],
    lines: [
      'Google Maps can now help with home delivery. It stays off until a Super Admin saves a Google Maps key (Master Control → Maps, with a button to try it) and Delivery maps is switched on under Modules. Without it, deliveries work exactly as before.',
      'When booking a delivery, start typing the address and pick it from the suggestions: the address is saved with its place on the map, so riders find it and it is not looked up again.',
      'Delivery fees can go by road distance: in Delivery settings, add bands such as “up to 3 km ₹40, up to 8 km ₹70”. The distance is measured only to a place Google Maps has confirmed for the address: when Maps is off, can’t measure the distance, or can’t confirm a map pin for the address typed, the flat fee applies. The booking shows how the fee was worked out.',
      'On the Deliveries board, “Put in route order” arranges a rider’s visits for the day in the order to drive them (with Google’s road route, or nearest stop first when Google can’t help).',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Handover code at the door',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON', 'MEMBERS'],
    lines: [
      'A branch can ask for a 4-digit handover code at the door (Delivery settings). The member sees the code in the app while the books are on the way, and the rider types it in before marking the visit delivered.',
      'After five wrong codes the visit is locked; the branch can then confirm the handover with a reason (for example, the member phoned to say they have the books). Each visit shows whether the code was given or confirmed.',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Partner tie-ups',
    for: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN', 'MEMBERS'],
    lines: [
      'Members → Partners: record tie-ups with schools, companies and housing societies, with their contact, branch, terms (a discount or special plan prices, paid by the member or by the partner) and start and renewal dates.',
      'Each partner has a code. People can type it when they join online, or staff link a member from their page. The partner’s terms apply from the member’s next plan, and to an upgrade in the middle of a plan. Where the partner pays, members renew or upgrade at the branch.',
      'Each partner’s page lists its members with figures for the last 12 months. You get a reminder before a tie-up’s renewal date; one not renewed in time lapses, and its members pay normal prices from their next renewal, never in the middle of a plan.',
      'A Super Admin switches it on (Master Control → Modules → Partner tie-ups).',
    ],
  },
  {
    date: '2026-12-18',
    title: 'Letters and certificates for members',
    for: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'MEMBERS'],
    lines: [
      'Issue members a welcome letter, a reading challenge certificate, a membership certificate or a letter of your own, on your organisation’s letterhead. Templates are under Master Control → Letter templates, with values such as the member’s name and plan filled in for you.',
      'Issue one from a member’s page, or up to 50 at once from the member list’s Bulk actions → Letters and certificates. Each gets a number in the register (Members → Letters and certificates) and can be sent by email (with the PDF) or WhatsApp where those are switched on.',
      'Every letter carries a code anyone can check on the website (storiesforall.in/verify): it shows only that the document is genuine, what it is and the member’s first name and initial. A letter issued by mistake can be withdrawn, and the check then says it is no longer valid.',
      'Members download theirs in the member app, under Profile → My letters and certificates.',
      'A Super Admin switches it on (Master Control → Modules → Member letters and certificates).',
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
    lines: ['Master Control → Versions shows which version this console runs, when it was built, and every release with who it affects.'],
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
    lines: ['Phone numbers call when tapped, and mobile numbers have a WhatsApp button beside them: on members, employees, branches, deliveries and website enquiries.'],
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
    lines: ['Taking someone’s access away signs them out of the console within the hour.', 'Saving a WhatsApp connection needs the app secret; the form says where to find it.'],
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
