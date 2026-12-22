# StoryMaze — Hardcoding review (what is a setting, and what is not yet)

Goal: every rule an organization or branch may reasonably want different is a setting that staff change in the
console, not a value in the code. This page is the review (2026-12-18): what is already a setting, what stays
fixed on purpose (security, money law, platform limits), and what is still fixed and could become a setting. Every
setting, where it is stored and who may change it is in [CONFIGURATION.md](CONFIGURATION.md).

When a value here moves into a setting, move its row to the first table, add the setting to CONFIGURATION.md and
record the decision in [DECISIONS.md](DECISIONS.md).

## Already settings

| Was (or would be) fixed in code                                           | Now                                                                                                                                                       | Where (console)                                                                |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A reserved copy waits 48 hours (D3)                                       | 1 hour to 14 days, per organization; a branch may keep its own (D31)                                                                                      | Master control → Library rules                                                 |
| Every deposit adjustment needs a second person (D5)                       | an amount up to which one person is enough; a branch may keep its own (D31)                                                                               | Master control → Library rules                                                 |
| The StoryMaze name, colour and "S" mark everywhere                        | an organization's logo, brand colour and short name (D30), on the console, the member area, ID cards and payslips and letters                             | Master control → Branding                                                      |
| Copy, member, shelf, employee and book numbers                            | patterns per branch (copies, members, shelves), per organization (employees, head office code) and for the shared catalogue (books)                       | Organization → Branches; Collection → Catalogue                                |
| Plans and prices                                                          | plans with up to four billing periods, deposit, books at a time, age groups, delivery, a dated discount, renewal window                                   | Members → Plans                                                                |
| Leave types                                                               | the built-in ones can be changed or replaced; new ones with their own quota, accrual and carry forward; which ones each branch offers (D31)               | Master control → Leave types                                                   |
| Document types and which are required                                     | categories, required, expiry and reminder days, uploaded by the employee                                                                                  | Master control → Document types                                                |
| Offer and appointment letters                                             | built-in wording can be replaced, per organization or per branch, as drafts before they are published                                                     | Master control → Letter templates                                              |
| PF, ESI and PT rates (D15)                                                | dated settings; a payroll run uses those in force for its month; PT slabs by state, paid by the branches in that state (D31)                              | Master control → Payroll settings; a branch's state in Organization → Branches |
| Shifts, holidays, weekly offs                                             | shifts with grace and half or full day minutes, and a branch's own timings for a shift (D31); holidays for all or chosen branches; weekly offs per branch | Master control → Shifts & holidays; Organization → Branches                    |
| Onboarding and offboarding checklists, what new staff fill in themselves  | lists and switches                                                                                                                                        | Master control → Job titles & checklists                                       |
| WhatsApp messages                                                         | which events each branch sends, and the wording of each template                                                                                          | Master control → WhatsApp                                                      |
| Delivery fees and couriers                                                | zones, fees, riders and couriers per branch                                                                                                               | Master control → Delivery                                                      |
| Payment gateway                                                           | Razorpay on or off and its keys per branch                                                                                                                | Organization → Branches → payments                                             |
| Website words and pictures                                                | settings, sections, branch pages, offers, jobs, greetings, testimonials                                                                                   | Website → …                                                                    |
| Who hears about website enquiries                                         | a list of people, and the branch's managers or not                                                                                                        | Master control → Connections                                                   |
| Roles beyond the ready-made ones                                          | an organization's own roles, permission by permission                                                                                                     | Master control → Roles                                                         |
| Expense categories and who approves which amount                          | categories of the organization's own; the approval limit, and a branch's own (D31, D51); how many days ahead a bill counts as due                         | Master control → Expense settings                                              |
| Who approves which purchase order, and how far a vendor's bill may differ | the amount approved as it is sent, the branch's approval limit, the bill tolerance, the GSTIN and terms printed on orders (D52)                           | Master control → Purchasing settings                                           |

## Fixed on purpose

| Value                                                                                                                                              | Where                                                                                                                       | Why                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The ready-made roles and what each permission allows                                                                                               | `firebase/rules-src/permissions.json` (generated into the rules and the code)                                               | Authorization is reviewed as code and tested; organizations add roles of their own instead (D29). |
| Hourly limits on member self-service and the website's forms and taps (e.g. 8 enquiries an hour from one visitor, 60 in all)                       | `functions/src/members/limits.ts`, `functions/src/site/inbox.ts` (`SITE_LIMITS`)                                            | Protection against floods; the same for every organization (D21).                                 |
| Requests remembered for 30 days; steps after a commit tried 6 times; WhatsApp sends tried 5 times                                                  | `core/callable.ts`, `core/afterSteps.ts`, `messaging/outbox.ts`                                                             | Reliability rules of the platform (D24), not business choices.                                    |
| Upload sizes: petty cash receipts and bills 5 MB, documents 5 MB, staff photos 1 MB, covers 1.5 MB, website images 2 MB, organization logos 500 KB | `cashbook/files.ts`, `hr/documents.ts`, `hr/employeePrivate.ts`, `catalogue/covers.ts`, `site/admin.ts`, `core/branding.ts` | Storage cost and page speed; raising them is a platform decision.                                 |
| Batch sizes (e.g. 100 copies received at once, 50 per transfer, 30 returns at once, 450 employees per payroll run)                                 | the modules (`RECEIVE_MAX_COPIES`, `TRANSFER_MAX`, `RETURN_MAX`, `MAX_RUN`)                                                 | A Firestore transaction holds at most 500 writes.                                                 |
| Money in whole paise or rupees, and its rounding rules (ESI rounded up by law)                                                                     | `core/money.ts`                                                                                                             | One set of rules for every amount (D25).                                                          |
| Sealing of stored secrets and the keyed digests                                                                                                    | `core/secrets.ts`                                                                                                           | Security (D23).                                                                                   |
| The installable apps' name, icon and theme colour                                                                                                  | `apps/web/public/manifest.webmanifest`, `member.webmanifest`, the icons beside them, `index.html`                           | One manifest per site, read before anyone signs in, so it can't follow an organization (D30).     |
| A cash book amount is above ₹0 and at most ₹1 crore; notes and coins counted are ₹2,000 to ₹1                                                      | `cashbook/model.ts` (`MAX_AMOUNT`, `DENOMINATIONS`)                                                                         | More than ₹1 crore in one entry is a typing mistake; the notes and coins are India's.             |
| Guardian needed under 18                                                                                                                           | `members/model.ts` (`ADULT_AGE`)                                                                                            | BUSINESS_RULES.md §3 (with DECISIONS.md D8): the age of majority in India, not a library choice.  |

## Still fixed in code (could become settings) — open questions for the owner

| Value                                                                  | Where                                            | Note                                                                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Children under 13 have no login of their own                           | `members/model.ts` (`TEEN_AGE`)                  | D8 says "configurable"; it is fixed today. Would be a Library rules setting.                       |
| Waiting and held reservations may not exceed the plan's book limit     | `circulation/reservations.ts`                    | D2 says the waiting cap is configurable (default = plan limit); today it is always the plan limit. |
| A payment link is valid 7 days, a UPI QR 30 minutes                    | `billing/online.ts` (`LINK_DAYS`, `QR_MINUTES`)  | Could be per branch with the gateway settings.                                                     |
| Deliveries can be booked up to 14 days ahead                           | `delivery/model.ts` (`MAX_DAYS_AHEAD`)           | Could be per branch with the delivery settings.                                                    |
| Up to 8 children per member account                                    | `members/limits.ts` (`MAX_CHILDREN_PER_ACCOUNT`) | A guard against abuse today; a large family would need staff to add them.                          |
| The website's book shelves are rebuilt every 6 hours, 12 books a shelf | `site/showcase.ts`                               | Fine for now; a setting only if the website team asks.                                             |

## Still fixed in code: the country (India)

StoryMaze is built for India (D10). These are used consistently but are not settings:

- **Time zone:** business dates are India time (UTC+5:30), `core/time.ts` and the apps' date helpers.
- **Currency and formats:** rupees and paise, `en-IN` number and date formats.
- **Phone numbers:** Indian mobiles, WhatsApp and SMS with the +91 prefix.
- **Identity and bank numbers:** Aadhaar (Verhoeff check), PAN, UAN, ESI number, IFSC.
- **Payroll law:** PF, ESI and professional tax as Indian statutory components (their rates are settings, D15;
  the components themselves are code).
- **Region:** Firebase in `asia-south1` (Mumbai).

Supporting another country would need a decision on which, and then an "Organization → Region" setting (time zone,
currency, phone format, identity documents, statutory components).
