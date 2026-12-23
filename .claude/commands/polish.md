---
description: Simplify, unify the look of and speed up one StoryMaze area (one area per branch)
---

# Polish one area: simpler, consistent, faster

Area: $ARGUMENTS (required; one area per branch, as `npm run test:module -- --list` names them). If a test report
exists in `docs/test-reports/`, start from its findings for this area.

Read first: `CLAUDE.md`, `docs/UI.md`, `docs/MODULES.md` and the area's own page in `docs/`.

## Phase 1 — Look (no edits)

List, with file:line:

1. **Look and feel** — every place this area's screens differ from `docs/UI.md` and `apps/web/src/styles.css`:
   buttons other than `btn-filled` / `btn-outlined` / `btn-text` / `btn-danger`; page headers, toolbars, tables,
   badges, empty, loading or error states made their own way instead of with `shared/ui.tsx` and
   `admin/components/kit.tsx`; colours, corners or shadows written as values instead of the tokens (`--primary`,
   `--surface-raised`, `--outline`, `--radius-md`, the console's `--l-*`); words written in a component instead of
   `apps/web/src/strings/`; anything that breaks in dark mode, with large text, compact density or square corners,
   or on a phone.
2. **Repetition** — code repeated inside the area or copied from a shared place (`data/api.ts`, `shared/Dialog.tsx`,
   `shared/fields.tsx`, `usePagedQuery`, `useAsync`, `shared/format.ts`, `shared/dates.ts`, `PhoneLink`,
   `FileViewer`, `ExportMenu`; on the server `core/`): duplicated fetching and loading logic, formatters (money,
   dates), validation, permission checks, near-identical dialogs or tables. Data stored twice that is not a
   deliberate snapshot (a subscription's copy of its plan, a delivery's copy of its fee).
3. **Speed** — requests fired twice or one after another where they could run together; lists not paged on the
   server; whole collections read to count; effects that loop; search boxes without `useDebounced`; big tables
   re-rendering on every keystroke; libraries pulled into the main bundle that only one page needs; missing
   Firestore indexes.

Stop and show the list grouped as must fix / should fix / polish, with the change you propose for each. Wait for
approval.

## Phase 2 — Change (after approval)

- Reuse what exists before writing anything new; a new shared component goes in `apps/web/src/shared` (or
  `admin/components`) only when at least three screens need it, and then every one of them moves to it in the same
  branch.
- Keep behaviour, wording people rely on, permissions and action answers the same unless a finding says otherwise.
  No business rule changes here: record any you find in `docs/BUSINESS_RULES.md` as an open question.
- Server changes follow CLAUDE.md: `command()` / `query()`, a permission or ownership decision in every action,
  branch scope, reads before writes in a transaction, audit in the same transaction, money in whole units.
- Update the tests of the changed screens; add a test for each speed fix that could come back (e.g. "opens with
  one request").
- People will notice the new look: add a plain-words line to today's entry in `apps/web/src/admin/changelog.ts`.

## Phase 3 — Check

`npm run test:module -- <area>`, `npm run lint`, `npm run typecheck`, `npm run build` (compare chunk sizes before
and after). Report what changed, the before and after numbers, and anything left for later.
