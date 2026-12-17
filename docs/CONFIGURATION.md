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

Secret values (payment, WhatsApp and courier keys) are written only: they are sealed when saved and never shown
again; a page only says that one is set (docs/DECISIONS.md D23).

## Settings in the staff console

| Setting | Console page | Stored at | Level | Who can change it |
|---|---|---|---|---|
| Organizations: name, active or suspended | Organization → Organizations | `orgs/{o}` | Organization | Super Admin |
| Branches: name, code (fixed once made), address, contact, opening hours, weekly offs | Organization → Branches | `orgs/{o}/branches/{b}` | Branch | `branches.manage` with all branches (Branch Owner with all branches) |
| Numbering of copies, members and shelves | Organization → Branches → numbering | `orgs/{o}/branches/{b}` (`numbering`) | Branch | `branches.manage` with all branches |
| Employee ID pattern, head office code | Organization → Branches → head office numbering | `orgs/{o}` (`numbering`, `headOfficeCode`) | Organization | `branches.manage` with all branches |
| Book number pattern | Collection → Catalogue | `config/numbering` | Stories-wide | `books.edit` in the corporate organization with all branches |
| Departments | Organization → Departments | `orgs/{o}/departments` | Organization | `departments.manage` with all branches (Branch Owner, HR Admin) |
| Roles of the organization's own | Master control → Roles | `roles/{id}` (with its `orgId` and branches) | Organization (each role names its branches) | `roles.manage` (Branch Owner), only from permissions they hold and for branches they cover; ready-made roles come from `permissions.json` and change only in code |
| Library rules: how long a reserved copy waits (default 48 hours, 1 hour to 14 days); deposit adjustments that need no second person (default: none) | Master control → Library rules | `orgs/{o}/config/circulation`, `orgs/{o}/config/deposits` | Organization | `config.manage` with all branches |
| Membership plans: prices per billing period, deposit, books at a time, age groups, home delivery, a dated discount, renewal window | Members → Plans | `orgs/{o}/plans` (a sold subscription keeps a copy of its terms) | Organization | `plans.manage` with all branches (Branch Owner) |
| Online payments: Razorpay on or off, key id, key secret and webhook secret (sealed), SMS and email of payment links | Organization → Branches → payments | `orgs/{o}/branches/{b}` (`payments.razorpay`), secrets in `…/private/razorpay` | Branch | `branches.manage` with all branches |
| WhatsApp: connection (sealed access token, app secret, verify token), templates per event, which events are sent | Master control → WhatsApp | `orgs/{o}/branches/{b}`, `…/private/whatsapp`, `…/whatsappTemplates`; which events each branch sends in `orgs/{o}/config/whatsapp` | Branch | `messaging.manage` at the branch (Branch Owner, Senior Librarian) |
| Home delivery: zones and fees, own riders, couriers and their API keys (sealed), the courier webhook | Master control → Delivery | `orgs/{o}/branches/{b}` (`delivery`), keys in `…/private/delivery` | Branch | `delivery.configure` at the branch (Branch Owner, Senior Librarian) |
| Job titles, onboarding and offboarding checklists, what new staff fill in themselves | Master control → Job titles & checklists | `orgs/{o}/designations`, `orgs/{o}/config/hr` | Organization | `hr.config` with all branches (Branch Owner, HR Admin) |
| Shifts (times, break, grace, half and full day) and holidays | Master control → Shifts & holidays | `orgs/{o}/shifts`, `orgs/{o}/holidays` | Organization; a holiday may be for chosen branches | `hr.config` with all branches |
| Leave types (code, paid or not, yearly quota or unlimited, accrual monthly, yearly or by hand, carry forward, half days) | Master control → Leave types | `orgs/{o}/leaveTypes` | Organization | `hr.config` with all branches |
| Document types (category, required or not, expiry and reminder days, uploaded by the employee or not, the checklist item it ticks) | Master control → Document types | `orgs/{o}/documentTypes` | Organization | `hr.config` with all branches |
| Letter templates (offer and appointment letters) | Master control → Letter templates | `orgs/{o}/letterTemplates` | Organization or one branch | `hr.config` with all branches |
| Payroll settings: PF, ESI and PT rates and slabs, with the date they apply from | Master control → Payroll settings | `orgs/{o}/payrollSettings/{from}` | Organization, dated | `salary.edit` with all branches (Branch Owner, HR Admin) |
| Website: contact details, home banner, About, people, social links; page sections; offers; jobs; festival greetings; testimonials | Website → … | `siteContent/{key}`, `sitePromotions`, `siteJobs`, `siteTestimonials` (published copies are what the site reads) | Stories-wide | `website.manage` (corporate, with all branches: Branch Owner, Website Editor) |
| Website branch pages | Website → Branch pages | `siteBranches/{b}` | Branch | `website.manage`, or `website.branch` at the branch (Branch Owner, Senior Librarian) |
| Enquiry alerts (who is told about each new enquiry; branch managers too or not) | Master control → Connections | `siteContent/connections` | Stories-wide | `website.manage` |
| Appearance of the console (light or dark, accent, text size, density, corners, contrast, motion) | Appearance (the person's menu) | the browser (`localStorage`) | Person | everyone, for themselves |

## Settings outside the console (changed by the owner, then deployed)

| Setting | Where it lives | Level | Who can change it |
|---|---|---|---|
| `BOOTSTRAP_SUPER_ADMIN_EMAIL`: the first Super Admin, once, before any exists | `functions/.env` (committed; `functions/.env.local` for the emulator) | Stories-wide | the owner, by a pull request |
| `GOOGLE_BOOKS_API_KEY` (optional book look-up), `ENFORCE_APP_CHECK` (refuse calls without App Check) | `functions/.env.stories-for-all` (git-ignored), and the GitHub secret `FUNCTIONS_ENV` for deploys from GitHub | Stories-wide | the owner (docs/DEPLOYMENT.md) |
| `STORIES_SEALING_KEY`: the key that seals stored secrets; never changed | Secret Manager | Stories-wide | an Owner of the Firebase project, once (docs/DEPLOYMENT.md §0) |
| `SITE_TEMPLATE_ORIGIN`: where `sitePages` reads the site's page template (tests and the emulator only) | the function's environment | Stories-wide | developers |
| Web app: Firebase project settings (`VITE_FIREBASE_*`), App Check site key (`VITE_APP_CHECK_RECAPTCHA_ENTERPRISE_KEY`), Zoho sign-in button (`VITE_ZOHO_SIGN_IN`), the two sites' addresses (`VITE_MEMBER_URL`, `VITE_STAFF_URL`), the member area's theme (`VITE_SITE_THEME`), emulator or production (`VITE_STORIES_FLAVOR`, `VITE_USE_EMULATORS`, `VITE_EMULATOR_HOST`) | `apps/web/.env.production`, `.env.emulator` (committed; none is secret: a web app's Firebase settings are public) | Stories-wide | the owner, by a pull request (docs/ENVIRONMENTS.md) |
| Public website: the app's address (`VITE_APP_URL`), contact email (`VITE_CONTACT_EMAIL`), theme (`VITE_SITE_THEME`) and the same Firebase settings | `apps/site/.env` (committed) | Stories-wide | the owner, by a pull request (docs/SITE.md) |
| Automatic deploys: `DEPLOY_BACKEND`, `DEPLOY_SITE` (`true` to turn on) | GitHub → Settings → Secrets and variables → Actions → Variables | Stories-wide | GitHub admins of the repository (docs/DEPLOYMENT.md §1) |
| Deploy credentials: `FIREBASE_SERVICE_ACCOUNT_STORIES_BY_CROSSMAZE`, `FUNCTIONS_ENV` | GitHub → Settings → Secrets and variables → Actions → Secrets | Stories-wide | GitHub admins of the repository |
| Accepted dependency advisories (each with a reason and an expiry) | `tools/audit-allowlist.json` | Stories-wide | developers, by a pull request (docs/TESTING.md) |
| Ready-made roles and what each permission allows | `firebase/rules-src/permissions.json`, then `npm run gen:rbac` | Stories-wide | developers, by a pull request (docs/RBAC.md) |

`.env` files that are committed are scanned for secrets in CI (`npm run secrets:check`): a secret belongs in a
git-ignored file, Secret Manager or a GitHub secret, never in a committed one.
