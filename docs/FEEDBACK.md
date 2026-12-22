# StoryMaze — Feedback forms and QR posters

How a branch asks its members and visitors what they think: staff make a short **feedback form** (ratings, choices
and written answers) and publish it for the branches they choose; **members answer it in the member area**, and,
when it is open to everyone, **anyone answers it from a link or QR code** on the website, without signing in. Its
**results** show how many answered, each rating's average and spread, each choice's count and the latest written
answers, and export every answer as a spreadsheet. The same module prints **QR posters and flyers** (A4 and A5):
"Scan to join", "Scan to give feedback" and "Call or WhatsApp us", in the organization's logo and colour.

- Server: `functions/src/feedback/` — `model.ts` (what a form and an answer are, the checks, the counts),
  `forms.ts` (the console's actions), `member.ts` (the member area's), `public.ts` (the website's page); the routes
  in `index.ts`. The form's states: `functions/src/machines/feedback.ts` ([STATE_MACHINES.md](STATE_MACHINES.md)).
- Web: `apps/web/src/admin/feedback/` — `FeedbackPage.tsx` (the list and the editor), `FeedbackResults.tsx` (a form's
  results, its links and the export), `Posters.tsx` (the posters); `apps/web/src/member/Feedback.tsx` (answering on
  the member home page); `apps/web/src/data/feedback.ts`; the words in `apps/web/src/strings/feedback.ts`.
- Website: `apps/site/feedback/index.html` and `apps/site/src/feedback.ts` (the page anyone answers on).
- Help: the _Feedback forms and QR posters_ guide (`apps/web/src/help/guides/feedback.ts`).

## 1. The module and who uses it

Everything here is the **`feedback` module** (_Feedback and QR posters_, docs/MODULE_SWITCHES.md). It came after the
switches, so it is **Off on the live project until a Super Admin switches it on** (`isNew`, D37/D39), for the
organization or for one branch to try first; it is On in the emulators. It is a member feature: where it is off at a
member's home branch the member area shows no forms, and the website's page for that branch says it is not available.

The permission is **`feedback.manage`** ("Feedback forms for the branch … and its QR posters"), held by the Branch
Owner and the Senior Librarian (and every Super Admin), checked at each branch a form is for:

- **Making, changing, publishing and closing a form** needs `feedback.manage` at **every** one of its branches: a
  form shared with a branch you don't run isn't yours alone. The list offers _Edit_, _Publish_ and _Close_ only on
  those forms (`canEdit`); anyone may _Copy_ a form they can see, as a new draft for their own branches.
- **Reading results and exporting** needs `feedback.manage` at a branch, and shows that branch's answers only: a form
  for three branches, read by someone who runs one of them, shows that one.
- **QR posters**: the branches where the person holds `feedback.manage`.

The menu has both under **Members**: _Feedback_ (`/ops/feedback`, a form's results at `/ops/feedback/{formId}`) and
_QR posters_ (`/ops/posters`).

## 2. Forms

A form has a **title**, a few words before the questions (optional), **who answers** (_Members, in the member app_,
or _Anyone with the link or QR code_, which includes members), its **branches** (1 to 30, in use), an optional **last
day** for answers (India time), and **1 to 15 questions**, each:

| Kind              | Answer                                                | Counted as                                                                     |
| ----------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------ |
| Rating (`RATING`) | a whole number from 1 (poor) to 5 (excellent)         | how many rated, their sum (for the average) and how many gave each from 1 to 5 |
| Choice (`CHOICE`) | one of its 2 to 8 options (different from each other) | how many picked each option                                                    |
| Written (`TEXT`)  | up to 1,000 characters                                | how many wrote something; the words are kept with the answer                   |

A question may be optional (untick _An answer is needed_); an answer must still answer at least one question.

**States** (`feedbackFormMachine`): a form is saved as a **draft**, **published** for its branches (answers can come
in), **closed** (it takes no more; its results stay) and may be **opened again**. Its **questions are fixed from the
first publishing** (`QUESTIONS_LOCKED`): every answer it ever took must fit them, so the counts keep their meaning.
Its title, words, branches, who answers and last day may change at any time; to ask other questions, _Copy_ it (a new
draft with the same questions, "(copy)" in its title). A published form past its last day takes no answers (the list
says _Last day passed_); a last day already gone can't be chosen, and a form can't be published until its last day is
later or removed.

Each change raises the form's **version**; a change made from a screen that showed an older version is refused
(`CHANGED_MEANWHILE`: reload, then change it again), so two people editing at once never overwrite each other unseen.

## 3. Answers and results

**In the member area** the home page shows a _Tell us what you think_ card when the home branch has forms open
(either audience): each opens in a dialog with its questions (ratings as 1 to 5, choices as buttons, written answers
as a text box); a form already answered shows _Answered, thank you_. Nothing shows where there is nothing to answer.

**Answers name nobody, and nothing in the console says who answered or when.** An answer (`feedbackResponses`) keeps
the form, the branch, whether it came from a member or a visitor, the answers and the day. A member answers each form
**once** (`ALREADY_ANSWERED`): that they answered is kept apart, in `feedbackAnswered/{formId}__{memberId}` (one per
member and form, created in the same transaction as the answer, with no time of its own), which only the server reads
(for the once-each rule and the member's _Answered_ mark), so the answer itself carries no member. **Answers are not
audited**, a member's no more than a visitor's (D39): an audit line names the member at the moment they answered, and
anyone who reads the log (the Branch Owner and the Senior Librarian hold `audit.view` as well as `feedback.manage`)
could then pick out their answer in the results, by its day, its place among the latest or the counts that moved then.
**Results and the export give an answer's day, never its time.** What no software can hide: someone who watches the
results while a member answers in front of them can still tell which answer is theirs. The account holder answers for
each membership they look after, at its home branch.

**Counted as they come in.** Each answer adds to its branch's counts on the form (`tally.{branchId}`, increments
merged in the answer's own transaction, so answers at once never lose a count). The results therefore need one read
for the numbers, whatever the number of answers, plus one query per branch for the latest written answers.

**The results page** shows, for the branches the reader manages (all of them, or one chosen under _Show answers
from_): how many answered; each rating's average out of 5 (to one decimal) and how many gave each; each option's
count and share; how many wrote something; and the **latest written answers** (100 at most, newest first, each with
its question, branch, member or visitor, and day). Staff-written and visitor-written words are shown as text, never
as HTML.

**Export** (`apps/web/src/admin/exports.ts`, Excel or CSV) saves every answer at the branches shown, one row each:
branch, day, member or visitor, then one column per question. It reads the answers a page of 500 at a time
(`feedback-responses`), up to the console's export cap (5,000 rows), and says when it stopped there.

## 4. The website's feedback page (anyone, no sign-in)

`storymaze.in/feedback?o={orgId}&b={branchId}` (`apps/site/feedback/index.html`, `noindex`) is what a branch's
link and QR code open. `GET /api/feedback?o=…&b=…` returns the library's name and branding (short name, logo), the
branch's name and its **forms open to everyone** today; `POST /api/feedback` sends one answer
(`{ o, b, f, answers, website }`). Both are a Hosting rewrite to the `sitePublic` function, which hands paths ending in
`/api/feedback` to `functions/src/feedback/public.ts` (so the website's own code doesn't import this module).

- **Only where it may:** the organization and the branch must be in use and the module On at the branch; otherwise,
  or for an unknown branch, the page says _This feedback page is not available_ (the same words whichever is missing).
  A form for members only, a draft, or a form for other branches is "not available" too; a closed form or one past
  its last day says it is closed.
- **Same checks as the member area:** the answer is checked against the form's questions on the server
  (`checkAnswers`); each problem comes back at its question, as the member area shows them.
- **Spam guard,** as the website's enquiry inbox does it (docs/SITE.md): a field people can't see (`website`) that
  robots fill in: such an answer is thanked and nothing is kept.
- **Hourly limits** (`FEEDBACK_LIMITS`, on the shared counters of `functions/src/core/limits.ts`), counted for every
  try, refused ones too:

  |                      | Per visitor per hour | Everyone together per hour | Over the limit                              |
  | -------------------- | -------------------- | -------------------------- | ------------------------------------------- |
  | `POST /api/feedback` | 10                   | 300 (every library)        | `429` with a plain message; nothing is kept |

  A visitor is their address (the first `X-Forwarded-For` entry) hashed with the day; nothing that identifies them is
  kept. The cap on everyone together bounds a flood from forged addresses. The list (`GET`) is cached for a minute.

- The page remembers on the device which forms were answered there, so a visitor isn't asked twice (a courtesy; the
  limits are the server's).
- Built with DOM calls and `textContent` only: nothing staff wrote is read as HTML. A logo is shown only from an
  `https://` address.

## 5. QR posters and flyers

**Members & enquiries → Feedback → QR posters** prints an **A4 poster** or an **A5 flyer** with a QR code, for one of the person's branches:

| Poster                  | The code opens                                                                                                                                                                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _Scan to join_          | the member area's sign-up with the library and branch already chosen: `/account/sign-in?create=1&next=/membership?org={orgId}&branch={branchId}`. After signing in, _Join the library_ has them picked (a branch that no longer takes members is left for them to choose). |
| _Scan to give feedback_ | the branch's feedback page (§4). The maker warns when no form open to everyone is published at the branch, as people who scan would find no questions.                                                                                                                     |
| _Call or WhatsApp us_   | a WhatsApp chat with the branch's mobile number (`wa.me`), or a call to a landline (`tel:`); the number starts as the branch's own (Organisation → Branches) and can be changed for the poster.                                                                            |

The headline and the line under it start with each poster's own words and can be changed. The poster wears the
organization's **logo, colour and short name** (Master control → Branding, D30), each falling back to the StoryMaze
ones (`STORIES_BRAND`) where none is set; the branch's name, city and phone are at its foot. _Print or save as PDF_
prints the poster alone: the page is sized to the poster with no margin while it prints, and the menu, top bar and
controls are left out. The QR codes are drawn in the browser (`QrCode`, no service is called).

Links and codes use the website's address (`VITE_SITE_URL`, else the origin of `VITE_MEMBER_URL`; docs/CONFIGURATION.md)
and the member area's (`VITE_MEMBER_URL`).

## 6. Actions

| Action                                | Kind                                                   | Permission                                                               | Input                                                                                                                |
| ------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `feedback-saveForm`                   | command, audited `feedback.saveForm`                   | `feedback.manage` at every branch of the form, before and after          | `orgId, formId?, version?, title, intro, questions[{kind, label, required, options}], branchIds, audience, closesOn` |
| `feedback-publish` / `feedback-close` | command, audited `feedback.publish` / `feedback.close` | `feedback.manage` at every branch of the form                            | `orgId, formId, version?`                                                                                            |
| `feedback-forms`                      | query                                                  | `feedback.manage` (at the branch, when one is given)                     | `orgId, branchId?` → the forms with a branch the caller manages, answers counted at those branches                   |
| `feedback-results`                    | query                                                  | `feedback.manage` at a branch of the form                                | `orgId, formId, branchId?`                                                                                           |
| `feedback-responses`                  | query                                                  | `feedback.manage` at the branch                                          | `orgId, formId, branchId, cursor` (pages of 500, for the export)                                                     |
| `me-feedback`                         | query, limit 120 an hour                               | the member's own account (or the account holder's), at their home branch | `orgId, branchId, memberId`                                                                                          |
| `me-feedbackAnswer`                   | command, limit 20 an hour, not audited (§3)            | as above; once per form                                                  | `orgId, branchId, memberId, formId, answers`                                                                         |
| `GET` / `POST /api/feedback`          | the website's page, no sign-in (§4)                    |                                                                          |                                                                                                                      |

Every `feedback-*` and `me-feedback*` action is in the `feedback` module: where it is off at the branch it is refused
(`MODULE_OFF`). The audit details of `feedback.*` need `feedback.manage` (docs/RBAC.md §5.1); a form for several
branches is logged without a branch, so its details go to those with every branch.

Refusals in plain words: `QUESTIONS_LOCKED`, `FORM_CLOSED`, `ALREADY_ANSWERED`, `CHANGED_MEANWHILE`,
`BRANCH_ARCHIVED`, and each answer's problem at its question (`answers.q2`).

## 7. Data and indexes

| Collection (under `orgs/{orgId}/`)      | Holds                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feedbackForms/{formId}`                | orgId, title, intro, questions[{key q1…, kind, label, required, options}], branchIds, audience (`MEMBERS`, `ANYONE`), closesOn, status (`DRAFT`, `PUBLISHED`, `CLOSED`), version, tally.{branchId} (responses, ratings.{q}{n, sum, c1…c5}, choices.{q}{o0…}, texts.{q}), publishedAt, closedAt, created/updated at and by |
| `feedbackResponses/{id}`                | orgId, formId, branchId, source (`MEMBER`, `VISITOR`), answers.{q}, hasText, day, createdAt — nobody named                                                                                                                                                                                                                |
| `feedbackAnswered/{formId}__{memberId}` | orgId, formId, memberId, branchId — that a member answered, kept apart from what, with no time                                                                                                                                                                                                                            |

All three are read and written only by the functions (the rules deny clients, a rules test checks it). Composite
indexes (`firebase/firestore.indexes.json`): `feedbackForms` (`branchIds` contains, `status`) for a branch's open
forms; `feedbackResponses` (`formId`, `branchId`, `hasText`, `createdAt` descending) for the latest written answers,
and (`formId`, `branchId`, `createdAt` descending) for the export.
