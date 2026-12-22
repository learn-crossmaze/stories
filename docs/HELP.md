# StoryMaze — Help guides and the Training hub

How the console explains itself to staff: a **Help guide** for each part of it, **Help for this page** in the top
bar, **What's new** for each role, and the **Training hub**, a slide deck for each guide with each person's
progress through the decks for their roles and, for managers, their branch's progress.

- Guides: `apps/web/src/help/kit.ts` (what a guide is made of), `apps/web/src/help/guides/<guide>.ts` (one file
  per guide) and `guides/index.ts` (their order); slide decks: `apps/web/src/help/decks.ts`; the help index:
  `apps/web/src/help/indexFile.ts`, written to `apps/web/src/generated/help.ts`.
- Screens: `apps/web/src/admin/help/` — `HelpPage.tsx`, `HelpButton.tsx` (top bar), `TrainingPage.tsx`,
  `GuideView.tsx`, `FlowChart.tsx`, `match.ts` (which guide a page, a person or a search finds); the words in
  `apps/web/src/strings/help.ts`; the calls in `apps/web/src/data/training.ts`.
- Server: `functions/src/training/` (`training-mine`, `training-seen`, `training-team`), module `training`.
- Generator: `functions/src/tools/helpIndex.ts` (`npm run gen:help`, `npm run help:check`).

## 1. The guides

A guide is **typed data**, not prose in a component, so the Help page, Help for this page and the Training hub all
show the same words. Each `help/guides/<key>.ts` exports `guide: Guide` (`help/kit.ts`):

| Field                       | What it holds                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`                       | The file's name: the guide's address (`/admin/help?guide=<key>`), its deck's key and the key of everyone's progress through it. Never renamed lightly: progress is kept under it.                                                                                                                                                                                                              |
| `title`, `summary`, `where` | What the area is, one or two sentences on what it is for, and where it is in the menu in the menu's own words ("Circulation → Circulation desk").                                                                                                                                                                                                                                              |
| `roles`                     | The ready-made roles it is written for (kit.ts has `COUNTER` and `EVERYONE` for the usual sets).                                                                                                                                                                                                                                                                                               |
| `routes`                    | The console pages it covers (paths from `paths.ts`); Help for this page opens it there and on the pages under them.                                                                                                                                                                                                                                                                            |
| `module`                    | Its module switch (docs/MODULE_SWITCHES.md), if any: where that is not On, the guide and its deck are hidden. A guide covers the pages of one module, or of none: a part of a page that has its own switch gets its own guide (the Dashboard's guide is core; the overviews and reports, and the daily summary, which has no page of its own and so no `routes`, are guides of their modules). |
| `tasks`                     | Each job done on the page, as short numbered steps in the screen's own words.                                                                                                                                                                                                                                                                                                                  |
| `flows`                     | Flow charts: `flow(title, start(…), step(…, who), ask(question, { text, to? }), …, end(…))`.                                                                                                                                                                                                                                                                                                   |
| `tips`                      | Good to know: rules, shortcuts and what happens by itself, one line each.                                                                                                                                                                                                                                                                                                                      |
| `shots`                     | Optional screenshot slots: a file name, a caption and the page to capture.                                                                                                                                                                                                                                                                                                                     |

**Writing a guide:** plain words a counter uses, as in the rest of the console (docs/UI.md "Words"); every button,
tab and field named exactly as the screen names it; one action per step; what StoryMaze does by itself said as such
(`WHO.stories`). Never describe a rule the server doesn't keep: read the action before writing its steps. The
guides are written for StoryMaze's own staff and say nothing about other products.

**Flow charts** are drawn by `admin/help/FlowChart.tsx` as plain HTML: boxes top to bottom joined by arrows, a
question's other way beside it ("No: … then go back to …"). No chart library and no SVG drawing code. It is an
ordered list, so a screen reader reads the steps in order, each box saying whether it is a start, a question or an
end. A chart starts with `start()`, ends with `end()`, and a question's `to` names a box of the same chart.

**Screenshots:** a slot shows nothing until its picture is in `apps/web/public/help/<file>` (`.png`, `.jpg` or
`.webp`, lower-case name); `npm run gen:help` then records it in the help index and the guide shows it with its
caption as the picture's text.

### Keeping the guides true

**Every change staff will notice updates its guide in the same change** (CLAUDE.md, docs/UI.md "Help and the
changelog"): the steps, charts and tips say what the screen does now, a new page goes in a guide's `routes`, and the
changelog gets its lines. Then `npm run gen:help`. The checks:

- `npm run help:check` (CI, `npm run ci`) fails while a guide is not well made (`checkGuides` in `indexFile.ts`: its
  key and file name, words missing, an empty step, a chart that doesn't start or end or points at a box it doesn't
  have, a screenshot file name, a guide file not listed in `guides/index.ts`) or while the help index is out of date.
- `apps/web/src/test/helpGuides.test.ts` fails for a menu page with no guide, a guide naming a page the console
  doesn't have, a guide written for a role that can't open any of its pages, a guide whose module differs from
  its pages', or a guide with no module naming a page that a module switch can hide.

## 2. The help index

`npm run gen:help` writes `apps/web/src/generated/help.ts`: for each guide its key, title, summary, where, roles,
routes, module, the headings of its tasks and charts (to search without loading the guides), the screenshots that
have their picture, and its deck's slide ids and hashes. The top bar and the Training hub's lists read only the
index; the guides themselves (most of the words) load when a guide or deck is opened.

## 3. Help and Help for this page

- **Help** (Help and training → Help, `/admin/help`; everyone on staff): a search over every word of the guides (all
  the words typed, in any order), and "Show guides for": **Me** (the default), one ready-made role, or everyone.
  "Me" is the guides written for the person's roles; with roles of the organization's own (which no guide names),
  the guides for the pages their menu shows (the Dashboard, My employment and Help and training are in everyone's);
  whatever their roles, the guides written for every ready-made role (`EVERYONE`); a Super Admin gets them all. A guide whose module is not On where the
  person works is left out. Each guide opens on its own page, with a link to its slide deck while the Training hub
  is On.
- **Help for this page** (the ? in the top bar): the guide whose `routes` name the longest part of the page's address
  (the Dashboard's guide only on the Dashboard itself), in a dialog with "Open in Help"; a page with no guide says
  so and links to all of them.
- **What's new**: the releases in `admin/changelog.ts` for the roles shown above and for everyone on staff
  (`ALL_STAFF`), newest first: the latest six, and the rest on request. Releases only for members are left out.

## 4. The Training hub

Help and training → Training hub (`/admin/training`), module `training` (docs/MODULE_SWITCHES.md), **On from the
start** (docs/DECISIONS.md D38).

**Decks are built from the guides** (`help/decks.ts`), never written by hand: an opening slide (what it is for,
where, for which roles), each task's steps at most four to a slide (a long task numbers on over several slides), each flow
chart, and the tips at most five to a slide. A slide's id stays while its heading stays (`intro`, `task:<heading>:<part>`,
`flow:<title>`, `tips:<part>`); its **hash** is of what it says (the opening slide's includes the roles it names).

**Progress** is the hash each slide had when the person saw it, per deck. Worked out in the browser against the
decks as they are now (`progressOf`): a slide counts as seen only if it was seen as it is now. When a guide changes,
the slides whose words changed count as **not seen** again (and are shown as "Changed since you saw it"); slides
that didn't change stay seen; a new slide is simply not seen. A deck is finished when every slide is seen as it is.

- **My decks**: the decks for the person's roles (as Help's "Me"), each with how many slides are seen, a progress
  bar, how many changed, and Start, Continue or Go through it again. **Other decks**: the rest, open to everyone.
- **The deck**: opens at the first slide not seen; Previous and Next (or the left and right arrow keys); a slide is
  marked seen when the person moves on from it or finishes. Marks are saved a moment later in one call for the
  next few slides (and on leaving the page); a mark that couldn't be saved says so and is sent again with the next.
- **Staff progress** (those with `staff.view` at a branch, the permission that already shows a branch's staff):
  each person at the chosen branch (or, for someone with every branch, **Head office**: those with every branch),
  their roles, decks finished out of the decks for their roles, slides seen, when they last saw a slide, and each
  deck's progress. Decks are matched to each person as for "Me" and follow the module switches at that branch.

## 5. On the server

| Action          | Kind    | Who                                                            | What                                                                                                                              |
| --------------- | ------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `training-mine` | query   | a member of the organization's staff (`requireMember`)         | `{ orgId }` → the person's own marks `{ decks: { <deck>: { <slideId>: <hash> } }, updatedAt }`                                    |
| `training-seen` | command | the same, for themselves only                                  | `{ orgId, requestId, deck, slides: [{ id, hash }] }` (1–100 slides) → the deck's marks; nothing is written when nothing changed   |
| `training-team` | query   | `staff.view` at the branch (`branchId: null`: at every branch) | `{ orgId, branchId }` → `{ branchId, people: [{ uid, name, roles, perms, allBranches, decks, updatedAt }] }`, the caller left out |

- Stored in **`orgs/{orgId}/trainingProgress/{uid}`**: `uid`, `orgId`, `decks` (deck → slide id → hash),
  `updatedAt`, `createdAt` (the first mark's time, carried over each time the document is written again). Written
  only by `training-seen`, in a transaction (two marks at once both stay); read
  only through these actions (the rules deny every client read and write).
- Limits: a deck key is a guide key (`a-z`, digits and `-`, at most 40 characters), a slide id at most 80 characters, at most 60 decks a
  person and 200 slides a deck (past that the deck keeps only the latest marks), 100 slides a call.
- **Not audited** (D38): progress through training is not a change to the library's or anyone's records, and the
  audit log is for those.
- The server knows nothing of the guides: it keeps what the browser says was seen, so a new guide or a changed one
  needs no server change and the web app and the functions can be published apart.
