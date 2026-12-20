# Stories — Configuration

Every setting of Stories: what it changes, where it lives, whether it is for the whole of Stories, one
organization or one branch, and who may change it. What is still fixed in code, and why, is in
[HARDCODING_REVIEW.md](HARDCODING_REVIEW.md).

Stories has organizations (the company's own, "corporate", and each franchise) and their branches (docs/RBAC.md).
A setting is at one of four levels:

- **Stories-wide:** one value for everyone (the public website, the shared catalogue's numbering).
- **Organization:** one value per organization, used by all its branches.
- **Branch:** each branch has its own.
- **Person:** each person's own choice, kept in their browser.

## How settings change

Settings that staff change are changed in the staff console (app.storiesforall.in), mostly in the menu's
**Master control** group. Each save is an action on the server: it checks the permission (the menu only hides
pages), validates the values, writes them and the audit entry in one transaction (before and after, readable by
those who may open that kind of record: docs/DECISIONS.md D22), and takes effect at once, with no release. The
permissions are in [RBAC_TABLE.md](RBAC_TABLE.md); "with all branches" means the permission counts only for
someone whose access covers every branch of the organization (¹ in that table).

**Master control → All settings** is the group's landing page: it lists every settings area below that the person
may change (Master control's pages and the settings kept elsewhere: branches, departments, plans, catalogue lists,
shelves, the website), with one search box over the names and descriptions of the settings, each result linking
to its page. The list is declared once in `apps/web/src/admin/control/settingsIndex.ts` (the words in
`strings/control.ts` `areas`): a new setting is added there too, and a test checks that each area links to a page of
the menu that asks the same permission.

Secret values (payment, WhatsApp, courier and email keys) are written only: they are sealed when saved and never shown
again; a page only says that one is set (docs/DECISIONS.md D23).

## Settings in the staff console

| Setting | Console page | Stored at | Level | Who can change it |
|---|---|---|---|---|
| Organizations: name, active or suspended; a franchise owner invited by email (Invite a franchise owner) gets a new franchise organization of the name given when they accept, with Stories' standard settings and them as its owner at every branch, to add its branches, plans and settings (docs/RBAC.md §4.3) | Organization → Organizations | `orgs/{o}`, the invitation in `invites/{id}` | Organization | Super Admin |
| Branding: logo (PNG or JPEG, at most 500 KB), brand colour, short name (see Branding below) | Master control → Branding | `orgs/{o}` (`branding`), the logo file in Storage at `branding/{o}/` | Organization | `config.manage` with all branches (Branch Owner with all branches) |
| Branches: name, code (fixed once made), state (it decides the professional tax its staff pay), address, contact, opening hours, weekly offs | Organization → Branches | `orgs/{o}/branches/{b}` | Branch | `branches.manage` with all branches (Branch Owner with all branches) |
| Numbering of copies, members and shelves | Organization → Branches → numbering | `orgs/{o}/branches/{b}` (`numbering`) | Branch | `branches.manage` with all branches |
| Employee ID pattern, head office code | Organization → Branches → head office numbering | `orgs/{o}` (`numbering`, `headOfficeCode`) | Organization | `branches.manage` with all branches |
| Book number pattern | Collection → Catalogue | `config/numbering` | Stories-wide | `books.edit` in the corporate organization with all branches |
| Departments | Organization → Departments | `orgs/{o}/departments` | Organization | `departments.manage` with all branches (Branch Owner, HR Admin) |
| Roles of the organization's own | Master control → Roles | `roles/{id}` (with its `orgId` and branches) | Organization (each role names its branches) | `roles.manage` (Branch Owner), only from permissions they hold and for branches they cover; ready-made roles come from `permissions.json` and change only in code |
| Library rules: how long a reserved copy waits (default 48 hours, 1 hour to 14 days); deposit adjustments that need no second person (default: none) | Master control → Library rules (and Branch by branch) | `orgs/{o}/config/circulation`, `orgs/{o}/config/deposits` (a branch's own in `branches.{b}`) | Organization; a branch may keep its own | `config.manage` with all branches |
| Refund limit: the largest refund one person may make alone, in rupees (default: none, every refund is made alone); above it a second person with `payments.approveRefund` approves (docs/PAYMENTS.md §Refunds, D40) | Master control → Library rules → Refunds that need a second person (and per branch) | `orgs/{o}/config/refunds` (`approvalAboveMinor`, in paise; a branch's own in `branches.{b}`) | Organization; a branch may keep its own | `config.manage` with all branches; a branch's own: `config.manage` at the branch |
| Checking in and the limits on changes: whether phones check in and out only inside the branch's check-in area (default: off), how many corrections a person may ask for in a month and how many days back (default: no limits); a manager's change beyond the limits needs a reason and goes on the Exceptions list (docs/HRMS.md §8, D56, D58) | Master control → Shifts & holidays → Checking in and the limits on changes (and per branch) | `orgs/{o}/config/attendance` (`checkInArea`, `correctionsPerMonth`, `correctionDaysBack`; a branch's own in `branches.{b}`) | Organization; a branch may keep its own | `hr.config` with all branches |
| A branch's check-in area: its location and radius (25–2000 m) | Staff → Attendance → Check-in places | `orgs/{o}/branches/{b}` (`checkInArea`) | Branch | `attendance.manage` at the branch |
| Check-in kiosks: each kiosk's name and whether it sleeps outside the branch's hours (default) or stays on; staff card codes | Staff → Kiosks | `orgs/{o}/kiosks/{k}` (`name`, `sleep`), employee records (`cardCode`) | Branch | `kiosks.manage` at the branch |
| Branch targets: new members a month, books issued a month, the share of ending terms renewed (%); empty is no target (docs/INSIGHTS.md §3) | Master control → Branch targets | `orgs/{o}/config/targets` (`branches.{b}`) | Branch (each branch its own; there is no organization value) | `targets.manage` with all branches (Branch Owner with all branches) |
| Member details needed: which of mobile number, email, date of birth, address, guardian and Aadhaar number every member should have (standard: mobile number, date of birth, guardian), listed and counted under Missing details (docs/LIBRARY.md §Members, D45). Employees' come from Job titles & checklists (what new staff fill in themselves), with a phone, an email and, once on payroll, a bank account always | Members → Missing details → Choose what members need (in All settings as Member details needed) | `orgs/{o}/config/details` (`members`) | Organization | `config.manage` |
| Membership plans: prices per billing period, deposit, books at a time, age groups, home delivery, a dated discount, renewal window | Members → Plans | `orgs/{o}/plans` (a sold subscription keeps a copy of its terms) | Organization | `plans.manage` with all branches (Branch Owner) |
| Online payments: Razorpay on or off, key id, key secret and webhook secret (sealed), SMS and email of payment links | Organization → Branches → payments | `orgs/{o}/branches/{b}` (`payments.razorpay`), secrets in `…/private/razorpay` | Branch | `branches.manage` with all branches |
| WhatsApp: connection (sealed access token, app secret, verify token), templates per event, which events are sent | Master control → WhatsApp | `orgs/{o}/branches/{b}`, `…/private/whatsapp`, `…/whatsappTemplates`; which events each branch sends in `orgs/{o}/config/whatsapp` | Branch | `messaging.manage` at the branch (Branch Owner, Senior Librarian) |
| Notifications: for each notification, whether it goes out in the app, on WhatsApp and by email; each email's subject and wording (docs/EMAIL.md §2) | Master control → Notifications (Settings for: a branch) | `orgs/{o}/config/notifications` (`events.{event}`; a branch's own in `branches.{b}.{event}`) | Organization; a branch may keep its own channel choices (not the wording) | `config.manage` with all branches, for the organization's choices and a branch's own (an organization-wide permission: someone at one branch only can't change that branch's) |
| Email sender: on or off, sender name and address, ZeptoMail region, API key (sealed), test email (docs/EMAIL.md §1) | Master control → Email | `platform/email` | Stories-wide | Super Admin |
| Home delivery: zones and fees, own riders, couriers and their API keys (sealed), the courier webhook | Master control → Delivery | `orgs/{o}/branches/{b}` (`delivery`), keys in `…/private/delivery` | Branch | `delivery.configure` at the branch (Branch Owner, Senior Librarian) |
| Enquiries: whether the website's membership enquiries become enquiries by themselves; the refer-a-friend reward (none, an amount off the referrer's next plan, ₹1 to ₹10,000, or 1 to 366 extra days on it) (docs/ENQUIRIES.md §6) | Master control → Enquiry settings (and a branch's own) | `orgs/{o}/config/enquiries` (a branch's own in `branches.{b}`) | Organization; a branch may keep its own | `config.manage` with all branches (Branch Owner with all branches) |
| Facebook and Instagram lead ads: on or off, the page id and name, page access token, Meta app secret and verify token (sealed), which lead form goes to which branch and a default branch (docs/ENQUIRIES.md §7) | Master control → Facebook leads | `orgs/{o}/config/metaLeads`, keys in `orgs/{o}/private/metaLeads` | Organization | Super Admin |
| Bills and expenses: the expense categories (in use or not), the approval limit (standard ₹5,000: up to it the branch decides, above it those for all branches), how many days ahead a bill counts as due (standard 3, 0 to 30) (docs/EXPENSES.md §7) | Master control → Expense settings (and a branch's own limit) | `orgs/{o}/config/expenses` (a branch's own limit in `branches.{b}`) | Organization; a branch may keep its own limit | `config.manage` with all branches (Branch Owner with all branches) |
| Purchasing: the amount up to which a purchase order is approved as it is sent (standard ₹5,000), the branch's approval limit (standard ₹50,000: above it those for all branches approve), how far a vendor's bill may differ before it is flagged (standard ₹1), the organization's GSTIN and the terms printed on every order (docs/PURCHASING.md §4) | Master control → Purchasing settings | `orgs/{o}/config/purchasing` | Organization | `config.manage` with all branches (Branch Owner with all branches) |
| GST invoices: the organization's GST registration (legal name, GSTIN, state, address, invoice and credit note series), the SAC and rate for membership plans and for home delivery fees (standard 18%, SAC empty), whether plan prices include GST (standard: yes), and a branch's own registration (docs/INVOICES.md §3) | Master control → GST invoices (and a branch's own) | `orgs/{o}/config/invoices` (a branch's own in `branches.{b}`) | Organization; a branch may have its own GSTIN | `invoices.configure` with all branches (Branch Owner, Finance Admin) |
| Member discounts: the list (a percentage or an amount, the plans, the dates) and the amount above which a discount needs a second person (standard ₹500) (docs/INVOICES.md §6) | Members → Member discounts | `orgs/{o}/discounts`, `orgs/{o}/config/discounts` | Organization | `discounts.manage` with all branches (Branch Owner) |
| Event photo albums: how many months after its event an album is archived (its full-size photos deleted, small copies kept; standard 12, 0 never, up to 120) (docs/ALBUMS.md §5; 2026-12-19) | Members → Event photos → Archiving old albums | `orgs/{o}/config/albums` (`archiveAfterMonths`) | Organization | `albums.publish` with all branches (Branch Owner, Senior Librarian with all branches) |
| Stock items: SKU, name, category, unit, price, GST rate and HSN code, whether the shop sells it, its low-stock level; a branch's own low-stock level for an item (docs/STOCK.md §2, §4; 2026-12-19) | Collection → Stock → Items (and At this branch → Low level, for a branch's own) | `orgs/{o}/stockItems/{id}`; a branch's own level in `orgs/{o}/stock/{b}_{item}.lowLevel` | Organization; a branch may keep its own low-stock level | `stock.items` with all branches; a branch's own level: `stock.manage` at the branch |
| Job titles, onboarding and offboarding checklists, what new staff fill in themselves | Master control → Job titles & checklists | `orgs/{o}/designations`, `orgs/{o}/config/hr` | Organization | `hr.config` with all branches (Branch Owner, HR Admin) |
| Reporting lines: whether leave, short leave, comp-off and correction requests go to the person's manager first (standard off), the hours the manager has (1 to 168, standard 24) and the hours before that the manager is reminded (0 to 72, standard 4); resignation notice periods: the organization's days (0 to 180, standard 30) and other days per job title (docs/HRMS.md §15–16, D64, D65) | Master control → Reporting lines and notice | `orgs/{o}/config/hr` (`approvalLine`, `noticePeriods`) | Organization | `hr.config` with all branches (Branch Owner, HR Admin) |
| Shifts (times, break, grace, half and full day) and holidays | Master control → Shifts & holidays (a shift's At branches) | `orgs/{o}/shifts` (a branch's own timings in `branches.{b}`), `orgs/{o}/holidays` | Organization; a branch may keep its own timings for a shift; a holiday may be for chosen branches | `hr.config` with all branches |
| Leave types (code, paid or not, yearly quota or unlimited, accrual monthly, yearly or by hand, carry forward, half days), and which ones each branch offers | Master control → Leave types (and Branch by branch) | `orgs/{o}/leaveTypes`; a branch's list in `orgs/{o}/config/leave` (`branches.{b}.typeIds`) | Organization; a branch may offer only some types | `hr.config` with all branches |
| Leave approvals warn when more than this share of a branch's staff (or of a department) would be away on one day (default 25%; docs/HRMS.md §9, D44) | Master control → Leave types → Warn when many are away (and per branch) | `orgs/{o}/config/leave` (`awayWarnPercent`; a branch's own in `branches.{b}.awayWarnPercent`) | Organization; a branch may keep its own | `hr.config` with all branches; a branch's own: `hr.config` at the branch |
| Leave policies (docs/HRMS.md §9, D60, D62, D63): per policy the leave types with their yearly quota, accrual (monthly, yearly, after probation, by hand), carry-forward cap and encashment flag, whether other types are offered, probation months, weekly offs (or the branch's) and Saturdays off, late marks allowed a month and how often one more takes half a day, short leave (longest, times a month), the sandwich rule, comp-off expiry days; the policy each job title follows and the default (standard: the Standard policy, today's behaviour); a person's own policy | Master control → Leave policies; employee profile → Leave → Change leave policy | `orgs/{o}/leavePolicies/{id}` (versions from a month), `orgs/{o}/config/leave` (`defaultPolicyId`, `jobTitles`), employee records (`leavePolicyId`) | Organization (job title, person) | `hr.config` with all branches |
| A branch's own calendar: holidays, extra working days and half days on a date (docs/HRMS.md §8, D61) | Staff → Holiday calendar (asked for by the branch, approved by HR) | `orgs/{o}/calendarRequests`, `orgs/{o}/branchCalendar/{b}_{date}` | Branch | asked for with `attendance.manage` at the branch; approved with `hr.config` with all branches |
| Document types (category, required or not, expiry and reminder days, uploaded by the employee or not, the checklist item it ticks) | Master control → Document types | `orgs/{o}/documentTypes` | Organization | `hr.config` with all branches |
| Letter templates (offer and appointment letters) | Master control → Letter templates | `orgs/{o}/letterTemplates` | Organization or one branch | `hr.config` with all branches |
| Payroll settings: PF, ESI and PT rates and slabs, PT slabs by state, with the date they apply from | Master control → Payroll settings | `orgs/{o}/payrollSettings/{from}` (`pt`, and `ptStates.{state}`) | Organization, dated; PT by the branch's state | `salary.edit` with all branches (Branch Owner, HR Admin) |
| Website: contact details, home banner, About, people, social links; page sections; offers; jobs; festival greetings; testimonials | Website → … | `siteContent/{key}`, `sitePromotions`, `siteJobs`, `siteTestimonials` (published copies are what the site reads) | Stories-wide | `website.manage` (corporate, with all branches: Branch Owner, Website Editor) |
| Website branch pages | Website → Branch pages | `siteBranches/{b}` | Branch | `website.manage`, or `website.branch` at the branch (Branch Owner, Senior Librarian) |
| Enquiry alerts (who is told about each new enquiry; branch managers too or not) | Master control → Connections | `siteContent/connections` | Stories-wide | `website.manage` |
| Appearance of the console (light or dark, accent, text size, density, corners, contrast, motion); the standard accent is the organization's colour | Appearance (the person's menu) | the browser (`localStorage`) | Person | everyone, for themselves |

## Branding

An organization's **logo, brand colour and short name** (docs/DECISIONS.md D30) are set by its Owners with all
branches in Master control → Branding, and show:

- in the console: the menu's brand row (the logo in place of the "S" mark, the short name in place of "Stories";
  the organization's full name stays under it) and the accent of buttons and highlights, for everyone who hasn't
  picked an accent of their own in Appearance (a personal accent wins, for that person);
- in the member area: the logo and short name beside the website's name in the header (with a logo and no short
  name, the organization's full name);
- on library ID cards (the band's colour, logo and short name, "Stories" without one, beside the organization's
  full name; dark or white text, whichever reads on it);
- on payslip and letter PDFs (the logo beside the name at the top, the line under it in the brand colour).

The colour is made readable before it is used (`apps/web/src/shared/brandColor.ts`): darkened (light theme) or
lightened (dark theme) until buttons and links read on the page. A logo must be PNG or JPEG (the only kinds a PDF
can carry) and at most 500 KB; the browser shrinks it to 512 pixels first. It is kept at `branding/{o}/` in
Storage (only the server writes there) and an old file is deleted when it is replaced or removed. The installable
app's icon and name stay Stories' own (one per site).

The downloaded ID card (a PNG drawn in the browser) includes the logo only if the Storage bucket lets the site read
it (CORS); otherwise it is saved without the logo, and the printed card still shows it. The owner sets this once
(docs/DEPLOYMENT.md).

## Branch settings

A few organization settings may differ by branch (docs/DECISIONS.md D31):

| Setting | Where a branch's own is set | What uses it |
|---|---|---|
| How long a reserved copy waits; deposit adjustments a second person must approve above | Master control → Library rules → Branch by branch | reservations and allocations at the branch; deposit adjustments for its members |
| A shift's timings (start, end, break, grace, half and full day) | Master control → Shifts & holidays → At branches | attendance of that shift's staff at the branch |
| Which leave types the branch offers | Master control → Leave types → Branch by branch | leave its staff may apply for; accrual credits only those types |
| The share of staff away above which leave approvals warn | Master control → Leave types → Warn when many are away | *Also away then* on the branch's leave requests (docs/HRMS.md §9) |
| The refund limit (refunds above it need a second person) | Master control → Library rules → Refunds that need a second person | refunds of payments made at the branch (docs/PAYMENTS.md §Refunds) |
| Check in only at the branch; how many corrections a month and how far back | Master control → Shifts & holidays → Checking in and the limits on changes | punches on staff phones at the branch, their correction requests and managers' changes (docs/HRMS.md §8) |
| Professional tax slabs | Master control → Payroll settings → Professional tax by state, for the branch's state (Organization → Branches) | payroll of the branch's staff (each payslip records the state used) |
| Which notifications go out in the app, on WhatsApp and by email | Master control → Notifications → Settings for: the branch | notices, WhatsApp messages and emails about the branch (docs/EMAIL.md §2) |
| Whether the website's enquiries become enquiries by themselves; the refer-a-friend reward | Master control → Enquiry settings → the branch | enquiries from the website for the branch; the reward promised for friends who join there (docs/ENQUIRIES.md §6) |
| The approval limit for expenses and bills | Master control → Expense settings → Branch limits | who decides the branch's expenses when they are sent (docs/EXPENSES.md §3) |
| A stock item's low-stock level | Collection → Stock → At this branch → Low level | the low-stock list and the *Stock running low* notice for the branch (docs/STOCK.md §4) |

A branch's own value is kept beside the organization's in the same document (`branches.{b}`). The server uses
the branch's value if it has one, else the organization's, else the standard one (`functions/src/core/overrides.ts`),
and so does every screen (a shift's hours at a branch: `timingsAt` in `apps/web/src/data/attendance.ts`, used by
the attendance corrections too). Each value shows **Comes from: organisation** or **Comes from: this branch**;
**Use organisation setting** removes the branch's own, so it follows the organization again. Changing a branch's
state marks its payroll runs that are still drafts to be prepared again, and waits while one of its runs is waiting
for approval. A branch saved before a state could be chosen is in the state its address names until one is chosen.
Head-office staff (no branch) always use the organization's values.

## Settings outside the console (changed by the owner, then deployed)

| Setting | Where it lives | Level | Who can change it |
|---|---|---|---|
| `BOOTSTRAP_SUPER_ADMIN_EMAIL`: the first Super Admin, once, before any exists | `functions/.env` (committed; `functions/.env.local` for the emulator) | Stories-wide | the owner, by a pull request |
| `GOOGLE_BOOKS_API_KEY` (optional book look-up), `ENFORCE_APP_CHECK` (refuse calls without App Check) | `functions/.env.stories-for-all` (git-ignored), and the GitHub secret `FUNCTIONS_ENV` for deploys from GitHub | Stories-wide | the owner (docs/DEPLOYMENT.md) |
| `STORIES_SEALING_KEY`: the key that seals stored secrets; never changed | Secret Manager | Stories-wide | an Owner of the Firebase project, once (docs/DEPLOYMENT.md §0) |
| `STORIES_SITE_URL` (optional): the public website's address used in the check link printed on member letters and certificates (default `https://storiesforall.in`; docs/MEMBER_LETTERS.md §4) | `functions/.env.stories-for-all` (git-ignored), and `FUNCTIONS_ENV` for deploys from GitHub | Stories-wide | the owner |
| Google Maps key (address search, distance, route order; optional, docs/DELIVERY.md §8) | `platform/maps`, sealed (D23); set under Master control → **Maps** | Stories-wide | Super Admin |
| `SITE_TEMPLATE_ORIGIN`: where `sitePages` reads the site's page template (tests and the emulator only; `npm run smoke` points it at the local website) | the function's environment | Stories-wide | developers |
| Web app: Firebase project settings (`VITE_FIREBASE_*`), App Check site key (`VITE_APP_CHECK_RECAPTCHA_ENTERPRISE_KEY`), Zoho sign-in button (`VITE_ZOHO_SIGN_IN`), the sites' addresses (`VITE_MEMBER_URL`, `VITE_STAFF_URL`; `VITE_SITE_URL`, the website the feedback links, QR posters and members' referral links point to, by default the origin of `VITE_MEMBER_URL`, docs/FEEDBACK.md §5, docs/ENQUIRIES.md §5), the member area's theme (`VITE_SITE_THEME`), emulator or production (`VITE_STORIES_FLAVOR`, `VITE_USE_EMULATORS`, `VITE_EMULATOR_HOST`) | `apps/web/.env.production`, `.env.emulator` (committed; none is secret: a web app's Firebase settings are public) | Stories-wide | the owner, by a pull request (docs/ENVIRONMENTS.md) |
| Public website: the app's address (`VITE_APP_URL`), contact email (`VITE_CONTACT_EMAIL`), theme (`VITE_SITE_THEME`) and the same Firebase settings | `apps/site/.env` (committed) | Stories-wide | the owner, by a pull request (docs/SITE.md) |
| Automatic deploys: `DEPLOY_BACKEND`, `DEPLOY_SITE` (`true` to turn on) | GitHub → Settings → Secrets and variables → Actions → Variables | Stories-wide | GitHub admins of the repository (docs/DEPLOYMENT.md §1) |
| Deploy credentials: `FIREBASE_SERVICE_ACCOUNT_STORIES_BY_CROSSMAZE`, `FUNCTIONS_ENV` | GitHub → Settings → Secrets and variables → Actions → Secrets | Stories-wide | GitHub admins of the repository |
| Accepted dependency advisories (each with a reason and an expiry) | `tools/audit-allowlist.json` | Stories-wide | developers, by a pull request (docs/TESTING.md) |
| Ready-made roles and what each permission allows | `firebase/rules-src/permissions.json`, then `npm run gen:rbac` | Stories-wide | developers, by a pull request (docs/RBAC.md) |
| Which roles are asked for the second sign-in step (`"secondStep": true`; Super Admin and Branch Owner as standard). The step is on exactly while email is set up and switched on under Master control → Email | `firebase/rules-src/permissions.json`, then `npm run gen:rbac`; the maintenance job re-syncs the tokens of those it concerns after the deploy | Stories-wide | developers, by a pull request (docs/RBAC.md §4.2, D34) |
| The second sign-in step's code: 10 minutes, 5 tries, a new one after a minute, 10 sent and 20 checked per person per hour, the last 5 sign-ins kept | `functions/src/platform/secondStep.ts` (`CODE_MINUTES`, `MAX_TRIES`, `RESEND_SECONDS`, `SIGNIN_LIMITS`), `functions/src/core/secondStep.ts` (`KEEP_SIGN_INS`) | Stories-wide | developers, by a pull request |

`.env` files that are committed are scanned for secrets in CI (`npm run secrets:check`): a secret belongs in a
git-ignored file, Secret Manager or a GitHub secret, never in a committed one.
