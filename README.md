# StoryMaze

_Every book begins a new story._

StoryMaze is a subscription-based, multi-branch library platform: members borrow within their plan limit and exchange
books unlimited times, with pickup or home delivery. The same platform runs branch operations, including HRMS,
attendance, leave, payroll, tasks and SOPs, for company-owned and franchise branches.

**Stack:** a web app (Vite + React + TypeScript) on **Firebase** (Hosting, Auth, Firestore, Cloud Functions), code
on **GitHub**. One Firebase project; pushing to `main` publishes the site; the backend deploys with
`npm run publish:all` from an up-to-date copy of `main` whose GitHub tests passed (a deploy guard refuses anything
else: docs/DEPLOYMENT.md §2).

**Status:** Phases 0 and 1 complete — foundation (roles, organizations, branches, audit) and the core library:
catalogue, copies and barcodes, members and guardians, plans and subscriptions with counter payments, deposit
ledger with approvals, circulation desk (issue, return, unlimited exchanges), reservations and transfers.

```bash
npm ci && npm --prefix functions ci
npm run emulators        # terminal 1: local Firebase incl. Cloud Functions (no cloud project touched)
npm run seed             # terminal 2: demo orgs, branches and one user per role (password stories-demo)
npm run dev              # terminal 2 → http://localhost:8081
npm run test:web && npm run test:functions && npm run test:rules
npm run smoke            # the whole stack on the emulators: pages, headers, rewrites, api (under a minute)
npm run ci               # every check GitHub runs; one area: npm run test:module -- hr
npm run format:fix       # format the code with Prettier (npm run ci checks it first)
git config blame.ignoreRevsFile .git-blame-ignore-revs   # once: git blame skips the formatting commit
```

Docs:

- [docs/LIBRARY.md](docs/LIBRARY.md), [docs/CIRCULATION.md](docs/CIRCULATION.md), [docs/SUBSCRIPTIONS.md](docs/SUBSCRIPTIONS.md), [docs/PAYMENTS.md](docs/PAYMENTS.md): Phase 1 modules
- [docs/DELIVERY.md](docs/DELIVERY.md): home delivery — own staff, other couriers, Porter API
- [docs/WHATSAPP.md](docs/WHATSAPP.md), [docs/EMAIL.md](docs/EMAIL.md): WhatsApp messages; email through ZeptoMail and the one list of notifications
- [docs/SITE.md](docs/SITE.md): the public website at storymaze.in (the app is at app.storymaze.in)
- [docs/ENVIRONMENTS.md](docs/ENVIRONMENTS.md): Firebase + GitHub setup, local development, secrets policy
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): hosting and backend deploys, one-time console steps
- [docs/API.md](docs/API.md): Cloud Functions conventions and callables
- [docs/FIRESTORE_RULES.md](docs/FIRESTORE_RULES.md): security rules and indexes
- [docs/TESTING.md](docs/TESTING.md): test suites
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): audit, architecture, design, deployment
- [docs/DATABASE.md](docs/DATABASE.md): Firestore data model, ERD, indexes, concurrency
- [docs/RBAC.md](docs/RBAC.md): security architecture, roles & permissions, rules
- [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md): final rules, state machines, open decisions
- [docs/DECISIONS.md](docs/DECISIONS.md): every decision (D1–D66), why, and where it lives
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md): every setting, where it lives, organization or branch, who changes it
- [docs/HARDCODING_REVIEW.md](docs/HARDCODING_REVIEW.md): what is a setting, what is fixed on purpose, what is still open
- [docs/MODULES.md](docs/MODULES.md), [docs/MODULES_MAP.md](docs/MODULES_MAP.md): backend modules, their rules and who depends on whom
- [docs/MODULE_SWITCHES.md](docs/MODULE_SWITCHES.md): switching parts of the product on or off per organization and branch
- [docs/INSIGHTS.md](docs/INSIGHTS.md): overviews, the monthly branch report, branches side by side with targets, the daily summary
- [docs/FEEDBACK.md](docs/FEEDBACK.md): feedback forms (member area and a public link or QR code), their results, and the printable QR posters
- [docs/REVIEWS.md](docs/REVIEWS.md): weekly branch reviews — the week's figures, agenda, minutes and action points
- [docs/ENQUIRIES.md](docs/ENQUIRIES.md): enquiries from people who may join, follow-ups, making them members, refer-a-friend and Facebook and Instagram lead ads
- [docs/CASHBOOK.md](docs/CASHBOOK.md): Cash at branch — cash payments entered by themselves, petty cash (head office's confirmed by the branch, up to 10 files a spend), handovers to the accountant, closing the day, reminders of cash held too long or too much, reports
- [docs/STAFF_CASH.md](docs/STAFF_CASH.md): staff petty cash held by a person who works across branches — given, confirmed, spent with bills, given back, requests, balances and the report
- [docs/TDS.md](docs/TDS.md): TDS deducted on payments to vendors and on salaries — sections and limits, the payment form's advice, challans, the deposit reminder, the 26Q, 27Q and 24Q returns, vendor limits and the workbook for the CA.
- [docs/EXPENSES.md](docs/EXPENSES.md): bills and expenses — raised with the bill, approved by amount, paid from petty cash or by bank, bills due, reports
- [docs/PURCHASING.md](docs/PURCHASING.md): purchasing — vendors, purchase orders approved by amount and sent to the vendor, receiving books against them, vendor bills checked against what came, reports
- [docs/FACILITY.md](docs/FACILITY.md): Facility — problems reported by anyone on staff, the task board, handymen, attesting the work done and Compliance
- [docs/BRANCH_OPS.md](docs/BRANCH_OPS.md): branch upkeep — problems reported and fixed with photos, scheduled branch checklists, policy circulars staff acknowledge, and the asset register
- [docs/HIRING.md](docs/HIRING.md): hiring — job openings per branch, applications from the website or staff with private CVs, interviews with each interviewer's notes and rating, the offer letter and joining
- [docs/INVOICES.md](docs/INVOICES.md): receipts for every payment, GST tax invoices and credit notes numbered without gaps, the GST settings and monthly summary, and member discounts with their approval
- [docs/PARTNERS.md](docs/PARTNERS.md): partner tie-ups with schools, companies and housing societies — their terms, members linked by code, renewal reminders and lapses
- [docs/MEMBER_LETTERS.md](docs/MEMBER_LETTERS.md): member letters and certificates — templates, issuing one or in bulk, the numbered register, the website's check page, the member app
- [docs/IMPORT.md](docs/IMPORT.md): bringing members, plans, deposits and books on loan in from an old system's Excel or CSV files — templates, the check, the import in batches, rolling one back
- [docs/HELP.md](docs/HELP.md): the Help guides, Help for this page, What's new, and the Training hub (`npm run gen:help` writes the help index)
- [docs/RBAC_TABLE.md](docs/RBAC_TABLE.md): which role holds which permission (generated)
- [docs/UI.md](docs/UI.md): the staff console's UI standard
- [CLAUDE.md](CLAUDE.md): rules for AI agents (and a short version for people); `.claude/commands/` has `/test-all` and `/polish`
- [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md): phased milestones
