# StoryMaze — Hiring

How a branch finds new staff: **job openings** at a branch, **applications** from the website's job form or added
by staff (with the candidate's CV kept private), the **stages** from new to joined, **interviews** with each
interviewer's notes and rating, **Make offer** into the existing offer letter, and **Joined** into the employee record
and its joining email. D66.

- Server: `functions/src/hiring/`: `model.ts` (collections, the phone and email keys, checks at the branch),
  `openings.ts`, `applications.ts` (adding, the website's applications, moving, offer, joined, the CV),
  `interviews.ts`; the routes in `index.ts`. The states: `functions/src/machines/hiring.ts`
  ([STATE_MACHINES.md](STATE_MACHINES.md)). The draft employee and the joining are HR's (`addDraftEmployee` in
  `functions/src/hr/employees.ts`).
- Web: `apps/web/src/admin/hiring/`: `Openings.tsx` (the openings, one opening and its applications),
  `Application.tsx` (one candidate), `WebsiteApplications.tsx`, `MyInterviews.tsx`; `apps/web/src/data/hiring.ts`;
  the words in `apps/web/src/strings/hiring.ts`.
- Help: the _Hiring_ guide (`apps/web/src/help/guides/hiring.ts`).

## 1. The module, who uses it, and openings

Everything here is the **`hiring` module** (_Hiring_, docs/MODULE_SWITCHES.md). It came after the switches, so it
is **Off on the live project until a Super Admin switches it on** (`isNew`, D37), for the organization or one branch;
it is On in the emulators. Where it is off at a branch its actions are refused there (`MODULE_OFF`) and its menu
items are hidden.

- **Permissions** (at the record's branch; head office records need every branch): `hiring.view` sees the branch's
  openings, applications and their CVs, interviews and their feedback; `hiring.manage` changes them. Both are given
  to Branch Owners, Senior Librarians and HR Admins (docs/RBAC_TABLE.md). Making an offer also needs `employees.add`
  at the branch, marking someone joined `employees.lifecycle`.
- **Interviewers** need no hiring permission: being chosen for an interview lets them see it and the candidate's
  application and CV, and give their feedback (**Me → My interviews**, `/me/interviews`), while they still work at
  the branch (an active membership that covers it) and the interview is not cancelled. Cancelling an interview (on
  its own or by rejecting or moving the application) takes its interviewers off the application unless another of its
  interviews has them; the rules let only signed-in staff of the organization read through the interviewer list,
  and `hiring-cv` and `hiring-interviewFeedback` also check the branch (D66). A cancelled interview itself is no
  longer theirs to see either: the rules show an interviewer only an interview that is BOOKED or DONE, and My
  interviews asks for those (2026-12-20).
- **My interviews in the menu** shows only to those who have been booked to interview in the organization: booking
  adds the organization to the interviewer's profile (`users/{uid}.interviewsIn`), which the console already watches,
  so the menu needs no look through the interviews. Those booked to interview before 2026-12-20, on an interview
  still booked or done, are marked once by the maintenance job (`markInterviewers`, within 15 minutes of the
  release; `platform/interviewersMarked` records that it ran).
- **Openings** (**Staff → Hiring**, `/admin/hiring`; `hiring-saveOpening`, `hiring-setOpeningStatus`): a title
  at one branch, with its department and job title (both optional), the number of places (1 to 50), notes, and the
  website job (Members & enquiries → Website → Jobs) whose applications are for it. Statuses: OPEN (taking applications), ON_HOLD, CLOSED.
  It closes by itself once as many candidates have joined as there are places (`filled`); the places can't be made
  fewer than those filled. _Joined_ counts the place in its own transaction and refuses one more than there are
  places (`OPENING_FULL`): two candidates marked joined at once for the last place can't both take it. Applications are added only while it is open (`OPENING_CLOSED`). Once it has
  applications its branch can't be changed (`INVALID_INPUT`): its applications and interviews belong to that branch,
  so it is closed and a new opening added at the other branch instead.

## 2. Applications

- **Added by staff** (_Add application_ on an opening, `hiring-addApplication`): name, phone and/or email (one of
  them is needed), a note and the CV (PDF, JPEG or PNG).
- **From the website** (**Staff → Hiring → Website applications**, `/admin/hiring/website`; `hiring-websiteInbox`,
  `hiring-fromWebsite`): the website's job form submissions not followed up yet, for the organization that takes
  them in. Each is listed only to those with `hiring.manage` at the branch it was sent to (a submission without a
  branch needs every branch); the list asks only for the organization's unhandled job submissions (and, for someone
  at some branches, only those branches', 30 to a query), newest first, at most 100 (composite indexes on
  `siteSubmissions`), with the open openings at that branch the caller manages (those linked to its website
  job first). _Add to opening_ copies the name, phone, email, experience, message and CV into an application and
  marks the submission handled (`ALREADY_TAKEN_IN` a second time); an opening at another branch is refused
  (`OTHER_BRANCH`, D66). The website keeps its own copy of the CV.
- **Duplicates.** The same phone number (compared by its last ten digits) or email can apply only once for one
  opening: a key document per opening and phone (`{openingId}_p_{digits}`) and per opening and email
  (`{openingId}_e_{hash}`) is created with the application, so two at once can't both succeed
  (`DUPLICATE_APPLICATION`). Earlier applications by the same phone or email for other openings are listed on the new
  one (_Applied before_), with their stage.
- **CVs are private.** Stored at `hiring/{orgId}/{applicationId}/{file}` (Storage rules refuse every client); read
  only through `hiring-cv` by those with `hiring.view` at the branch and the application's interviewers (as in §1).
- **Stages** (`jobApplicationMachine`, field `stage`): NEW → SHORTLISTED → INTERVIEW_BOOKED → INTERVIEWED → OFFERED →
  JOINED, one step at a time (another interview may be booked after one is held or cancelled); REJECTED, with the
  reason, from any open stage (`hiring-move`; an interview booked for it is cancelled and its interviewers told).
  Each move is kept in the application's history.

## 3. Interviews

- **Booking** (_Book interview_ on a shortlisted or interviewed application, `hiring-bookInterview`): the time
  (from now to a year ahead), how long (10 to 480 minutes), where, and one to five interviewers from the staff who
  work at the branch (`hiring-interviewers` lists them). The interviewers are told (`interview.booked`), and told
  again if it is cancelled (`hiring-cancelInterview`, with the reason; the application goes back to shortlisted).
- **Feedback** (`hiring-interviewFeedback`): each interviewer gives their own notes and rating (1 to 5) once the
  interview has started (`INTERVIEW_AHEAD` before), and may change it until the last interviewer has given theirs.
  Then the interview is done and the application moves to INTERVIEWED with the average rating. Only the chosen
  interviewers give feedback (`NOT_INTERVIEWER`).
- States (`interviewMachine`): BOOKED → DONE or CANCELLED.

## 4. Offer and joining

- **Make offer** (`hiring-makeOffer`; `hiring.manage` and `employees.add` at the branch): adds the candidate to
  People as a DRAFT employee (source HIRING) at the opening's branch, department and job title, with their phone and
  email, and moves the application to OFFERED. The console then opens the employee's **Offer letters** tab with a
  new offer letter ready to prepare (docs/HRMS.md §12): the offer letter flow is the existing one, filled in from that
  record.
- **Joined** (`hiring-joined`; `hiring.manage` and `employees.lifecycle` at the branch): the employee record moves
  DRAFT → ONBOARDING with the joining date and the organization's onboarding checklist; the opening counts the place
  filled (and closes at the last one); and the candidate is emailed, once, how to sign up and fill in their details
  (`joining_welcome`, off until the organization switches that email on under Notifications, like every email, D33).
  Its `{{access_note}}` says who links their sign-in on each path: without an invitation, HR, once they have signed
  up; with one, the invitation itself.
  The answer says what happened to the email (`welcomeEmail`: SENDING, OFF, or NO_EMAIL when the record has no
  email), and the screen says so: when it is not sent, HR tells the candidate to sign up and then gives them access
  from People (_Give access_). From there it is self-onboarding (docs/HRMS.md §14).
- **Joined with sign-in access** (2026-12-20, D85): someone who gives roles (`staff.manageRoles`) chooses, in the same
  dialog, the roles and branches the person will sign in with (`access`, as on Staff → Invite). The invitation is made
  in the joining's transaction with every check of an invitation (`ALREADY_STAFF`, `INVITE_PENDING`, the roles the
  giver may give at their branches), and the joining email must be able to go at the branch: when it can't, the same
  plain refusal as on the invitations screen (`INVITE_EMAIL_OFF`) and nothing changes; HR marks them joined without
  access instead. Given, the joining email carries the invitation's link in place of the sign-up page (sent from
  Invite after the commit, like an invitation email, so the link is kept nowhere but in the email: no invitation email
  of its own, and the invitation counts as sent). Accepting it gives the roles and links the sign-in to the employee
  record made by _Make offer_ (found by its email): one person, one record, one membership, and self-onboarding goes
  on from there. Without an email on the record, access can't be given (`INVALID_INPUT`, field `access`).
- **Rejected after the offer** (2026-12-20): the DRAFT employee record made by _Make offer_ is removed in the same
  transaction (audited as `employee.delete`, its offer letters' files removed after the commit) while nothing else
  hangs off it: no attendance, leave, pay, documents of its own, letters other than the offer, or details the person
  filled in, and the one rejecting may remove employee records at the branch (`employees.add`). Otherwise it stays,
  and the answer says why in plain words and that a Super Admin deletes it from the profile ("added by mistake",
  docs/HRMS.md §2). While attendance at its branch is being finalized, or payroll prepared from it, at that moment,
  the rejection itself is refused (`RECORD_IN_USE`, "try again in a few minutes") and nothing changes, so trying
  again a little later removes the draft as usual.

## 5. Data

`orgs/{orgId}/jobOpenings`, `orgs/{orgId}/jobApplications`, `orgs/{orgId}/interviews` and
`orgs/{orgId}/jobApplicationKeys` (never read by clients); see docs/DATABASE.md. Firestore rules: openings for
`hiring.view` at the branch; applications and interviews for that, and for the interviewers chosen for them while
they are signed in to the organization (the server checks the branch, §1).
