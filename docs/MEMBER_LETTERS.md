# StoryMaze — Member letters and certificates

Letters and certificates for members, made from **templates** with placeholders and issued **one at a time or in
bulk** from the member list. Each one gets a **number from the register** and a **code** printed at its foot that
anyone can check on the website's **/verify** page, which shows only what tells it is genuine. Members download
theirs in the member app, and get them by email (with the PDF) and WhatsApp where those are on (D74).

- Server: `functions/src/memberLetters/` — `model.ts` (templates, placeholders, the built-in templates, codes),
  `letters.ts` (templates, issuing, the register, the PDF, withdrawing, the member's own), `pdf.ts` (the letter and
  certificate layouts on the organization's letterhead, `core/letterhead.ts`), `verify.ts` (the website's check),
  `index.ts`.
- Web: `apps/web/src/admin/members/MemberLetters.tsx` (the register, the issue dialog, the section on a member's page,
  Letter templates), the _Letters and certificates_ bulk action in `admin/members/Members.tsx`,
  `apps/web/src/member/MyDocuments.tsx` (the member app), `apps/web/src/data/memberLetters.ts`, the words in
  `apps/web/src/strings/memberLetters.ts`.
- Website: `apps/site/verify/index.html` and `apps/site/src/verify.ts`.
- Help: the _Letters and certificates_ guide (`apps/web/src/help/guides/member-letters.ts`).

## 1. The module and who uses it

Everything here is the **`memberLetters` module** (_Member letters_, docs/MODULE_SWITCHES.md), **Off on the live
project until a Super Admin switches it on** (`isNew`, D37); On in the emulators. Where it is off at a branch, its
actions are refused (`MODULE_OFF`) and the member app shows no documents. A call that names members rather than a
branch (issuing, the preview, a member's documents, `me-letters`) is checked at each member's **home branch** by the
action itself (`requireModuleAt`): issuing in bulk to members of a branch where it is off refuses the lot. The website's
check keeps answering for documents already issued.

| Permission                                                                      | Who holds it                              | What it gives                                                                                                                    |
| ------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `memberLetters.issue`                                                           | Branch Owner, Senior Librarian, Librarian | issuing to members of their branches (one, or in bulk), previewing, the register of the branch and of a member, a document's PDF |
| `memberLetters.manage` (with every branch, ¹ in [RBAC_TABLE.md](RBAC_TABLE.md)) | Branch Owner, Senior Librarian            | _Letter templates_, and withdrawing a document issued by mistake                                                                 |

Templates belong to the whole organization, so changing them needs the permission at every branch (head office). The
menu has **Letters and certificates** (`/ops/member-letters`) in the _Members & enquiries_ group and **Letter
templates** (`/admin/settings/member-letters`) under Settings → Member settings.

## 2. Templates

Three are built in and ready to issue: **Welcome letter**, **Reading Challenge certificate** and **Membership
certificate**. Changing one saves the library's own copy under the same id; a library adds **custom** ones too. A
template has a **title** (what the document is called), a **kind** (welcome, challenge, membership, custom), a
**layout** (letter or certificate), a **heading** and a **body** (one paragraph per line; on a certificate, a line that
is only a placeholder, such as the member's name, is set large). Archived templates can't be issued; documents issued
from them stay as they are.

**Placeholders** (`{{name}}`; any other is refused when the template is saved):

| Placeholder                      | Becomes                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `{{member_name}}`                | the member's full name                                                                               |
| `{{member_number}}`              | the member's number                                                                                  |
| `{{plan_name}}`, `{{plan_ends}}` | their current plan and when it ends (a member without one can't be issued a template that uses them) |
| `{{member_since}}`               | the day they joined                                                                                  |
| `{{branch_name}}`                | their home branch                                                                                    |
| `{{books_read}}`                 | books they have borrowed in all                                                                      |
| `{{organization_name}}`          | the library                                                                                          |
| `{{issue_date}}`                 | the day the document is issued                                                                       |
| `{{challenge_name}}`             | the reading challenge, typed when issuing (needed where the template uses it)                        |

## 3. Issuing

From a member's page (History tab, _Issue a letter or certificate_), from the register, or for up to **50** members at
once from the member list's **Bulk actions → Letters and certificates**. Choose the template (and the challenge's name
where it asks for one), preview it for the first member, and choose whether to send it. `memberLetters-issue`:

- checks `memberLetters.issue` at each member's home branch; closed memberships are left out (and counted);
- fills the template in **now**: the text is kept on the document and never changes, even when the template does;
- gives each document the next number from the register (`core/numbering.ts`, kind `memberLetter`, standard
  `DOC-{YYYY}-{SEQ:5}`, docs/NUMBERING.md) and a random 10-character **code** (no look-alike letters), unique across
  every organization through `letterCodes/{code}`;
- records `memberLetter.issue` in the audit log for each, in the same transaction.

A replay of the same request gives back the same documents; two people issuing at once get different numbers.

**Sending** (after the commit, D24): the email carries the PDF (saved to Storage, `member-letters/{orgId}/{letterId}/`,
for the attachment) and the WhatsApp message gives the number and the check link, through the notification registry's
**Letter or certificate issued** notice (`member_letter`, docs/EMAIL.md, docs/WHATSAPP.md), each where switched on
for the branch. Each document is sent once (`send` PENDING → QUEUED); the maintenance job finishes any a call left.

**Withdrawing**: a document issued by mistake is withdrawn with a reason (`memberLetters.manage`, audited). The member
app no longer lists it, and the website says it is **no longer valid**.

**Deleting the member**: a member who was issued any document is never deleted (D74: the register and /verify keep
it), so the Super Admin's delete of a member added by mistake (`members-delete`, docs/LIBRARY.md) refuses with "A letter
or certificate was issued to this member" and the membership is closed instead. The dialog says why, as for every other
reason the record is kept, without a count: one document is enough to keep it, and nothing would be removed whatever
the number.

## 4. The PDF

Made afresh from what was issued, so it is the same every time: the organization's letterhead (logo, colour and
address, `core/letterhead.ts`), the number and date, the heading and text (a letter) or a bordered certificate with
the featured lines set large, signed by the branch, and at the foot the code and the check address
(`STORIES_SITE_URL`/verify, docs/CONFIGURATION.md). Staff open it from the register (`memberLetters-pdf`); members from
the member app (`me-letterPdf`).

## 5. The website's check (/verify)

`storymaze.in/verify?code=…` (the page, `apps/site/verify/`) asks `GET /api/verify?code=…`
(`memberLetters/verify.ts`, served by the website's public function beside `/api/refer`). For a code that was issued it shows **only**: whether it is
valid (withdrawn: no longer valid), what it is (title), its number and date, **the member's first name and the initial
of their last name**, and the library and branch. Nothing else about the member. An unknown code and a made-up one get
the same answer. Checks are limited per visitor and in all each hour (30 and 3,000), the answer is never cached, and the
page is not indexed by search engines.

## 6. The member app

**Profile → My letters and certificates** lists the member's documents, newest first, each to download as a PDF (`me-letters`, `me-letterPdf`, each with an hourly limit).

## 7. Data and actions

`orgs/{o}/memberLetterTemplates/{id}`: `title`, `kind`, `layout`, `heading`, `body`, `status`, who and when.
`orgs/{o}/memberLetters/{id}`: `number`, `verifyCode`, `docTemplateId`, `kind`, `title`, `layout`, `heading`, `body`
(filled in), `featured`, `memberId`, `memberCode`, `memberName`, `branchId`, `branchName`, `issuedOn`, `status`
ISSUED/WITHDRAWN (with `withdrawnReason`, `withdrawnAt`, `withdrawnBy`), `send` OFF/PENDING/QUEUED, `pdfPath`,
`issuedBy`, `issuedAt`. `letterCodes/{code}`: `orgId`, `letterId`. Indexes: branch and `issuedAt` (the register); `send`
across organizations (a collection-group field index, for the maintenance job).

Actions: `memberLetters-templates`, `-saveTemplate`, `-setTemplateStatus`, `-preview`, `-issue`, `-list`, `-pdf`,
`-withdraw` on the `members` router; `me-letters` and `me-letterPdf`. Audit: `memberLetter.issue`,
`memberLetter.withdraw` (details for those with `memberLetters.issue`), `memberLetterTemplate.save` and
`memberLetterTemplate.status` (settings, every audit reader). Security Rules deny every client read and write.
