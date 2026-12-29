# StoryMaze — Staff console UI standard

The staff console (`apps/web/src/admin`, app.storymaze.in) is used for hours a day at a counter, often on a
tablet or a phone, so it favours calm, legible screens that work by keyboard and scanner over decoration. Its
layout follows LITMUS's console (menu, top bar, page furniture) in StoryMaze's own colours and words. This page is the
standard a new or changed screen follows; how it is built is in [ARCHITECTURE.md](ARCHITECTURE.md) §3, and the
`/polish` command (`.claude/commands/polish.md`) reviews a module against it.

- **Shell** (`admin/AdminShell.tsx`): one left menu, the same for everyone, defined once in `admin/nav.ts` (`MENU`),
  in LITMUS's groups and order adapted to a library (docs/DECISIONS.md D93): Dashboard; Members & enquiries; Staff;
  Circulation; Collection; Operations; Finance; Analytics; Organisation; Settings; My employment; Help. A group lists
  one entry per **module** (`moduleEntry`: Members, Purchases & payments, Platform, …); a module's views are tabs
  inside its page, not lines of the menu. An entry or a tab shows only when the person's permissions allow it (the
  server still checks every read and write); a module with no tab left, and a group with nothing visible, are
  removed. **Only one group is open at a time** (as in LITMUS): the current page's, until another is opened by hand,
  which lasts until the page changes. Each entry shows how many things wait in it for the person (`admin/attention.ts`,
  `entryCount`: its tabs' counts added up; none at zero); a closed group shows its total and the browser tab the overall
  total. A count **ages** as in LITMUS (D94): amber when the oldest item has waited more than 7 days, red after 14,
  where the date is known (`since`: deposit changes, HR documents, attendance corrections, leave, payroll runs); a
  group or module total takes the latest one's colour, and the count's screen-reader words say how long
  (`NavCount`). A module that is Coming soon is greyed out with its badge, for everyone; one that is Upcoming is a link
  captioned "Upcoming" for a Super Admin, its pages open under a note, and staff don't see it (`ModuleGate`;
  docs/MODULE_SWITCHES.md). Under 900px the menu is a drawer behind a Menu button. The menu's brand row shows the organisation's logo
  and short name when it has them (Settings → Master Control → Branding; the "S" mark and "StoryMaze" otherwise).
- **A module's page** (`admin/components/ModulePage.tsx`, D93): every route that is a tab of a module is drawn inside
  its module's page, a layout route that stays on screen while one tab gives way to another: the module's name is
  the page's one `<h1>`, then its tabs, then the tab's page. Each tab is a link to the page's own address (the
  addresses never changed, so links in notices, Help guides and bookmarks still open the right tab) and follows the
  WAI-ARIA tabs pattern: one tab stop, Left and Right (Home, End) move between tabs, Enter or Space opens one, and the
  keyboard stays on the tabs. A tab the person may not open, or whose module is Off, Upcoming (for staff) or coming soon where they work,
  is left out; with one tab left the page shows as it is, without the tab row. A tab's page gives its title with
  `PageTitle` (`shared/pageTitle.tsx`): its `<h1>` on its own, an `<h2>` for screen readers inside a module's page.
  The browser tab names the tab and the module ("Vendor bills · Purchases & payments · StoryMaze"). A new page goes
  in a module's `tabs` in `nav.ts` (or is an entry of its own when it is a module by itself), with its words in
  `strings/`.
- **Spelling:** screens say "Organisation" (and "organisation"), as LITMUS does; code keeps its `organization`
  names (D93).
- **Settings:** **Master Control** (`admin/control/MasterControl.tsx`, D95) is one page for every setting, as in
  LITMUS: "Settings for" at the top (the whole organisation or a branch, kept in the address as `?for=`), the sections
  down the left in groups with "Find a setting" (a live list, its "nothing found" line a status), and the section
  open on the right. The page's one `<h1>` is "Master Control"; a section's title is an `<h2>` (`InSettingsSection`
  in `shared/pageTitle.tsx`), and the browser tab names both. A section kept on a page of its own is a link marked
  "own page" (visually an arrow). Master Control's own sections (`ControlSection.tsx`) are rows of label, value, and
  a badge saying where the value comes from (Standard, Organisation, This branch), with a button back to the value
  above; one sticky Save bar per section counts the changes, and a save over someone else's keeps the changes on
  screen and offers to show theirs. Whole tools and the older settings pages are panels in the page as they were;
  with a branch chosen at the top, a panel reads the scope (`useSettingsScope`, `useScopedBranches` in
  `admin/control/scope.ts`) and shows only that branch's own values, and a line above it says whose values they
  are (or that the panel is the same at every branch). **Master data** is a module
  page of tabs (Subscription plans, Job titles & checklists, Departments, Shelves, Catalogue lists, Member
  discounts). A new setting is added to its section in `admin/control/settingsIndex.ts` (words in
  `strings/control.ts` `areas` or `strings/masterControl.ts`).
- **A branch's own value** (docs/DECISIONS.md D31): wherever a setting may differ by branch, each branch's value
  shows `SourceBadge` ("Comes from: organisation" or "Comes from: this branch") and its dialog uses `OverrideField`
  (`admin/components/override.tsx`): the organization's value with "Set for this branch", or the branch's own field
  with "Use organisation setting".
- **All branches** (D181): someone with every branch (and more than one branch) also finds "All branches" first in the
  top bar's branch choice. A list that can show every branch then wraps in `BranchOrAll` (`admin/components/kit.tsx`),
  adds a **Branch** column (`t.branchColumn`), leaves out rows of branches where its module is off (`useModuleAt`
  for a list read in the browser; the server's every-branch lists do it themselves) and keeps its one-branch actions
  as `OneBranchOnly`: greyed out with the hint "Choose a branch in the top bar to do this." tied to the button by
  `aria-describedby`. A part of a page that shows one branch's records says so with `OneBranchPart` instead of
  vanishing. Only work done at one branch (the desk, a day book, a branch's settings and registers) wraps in
  `NeedBranch`, which then shows `PickBranch` (choose the branch there, or in the top bar); D181 lists which. Never
  offer it to someone limited to some branches.
- **Top bar:** the workspace (organization and branch, each a choice only when there is one; remembered), "Help for
  this page" (`admin/help/HelpButton.tsx`: the guide for the page on screen), the find box (Ctrl+K, ⌘K or `/`,
  `admin/QuickFind.tsx`), the bell and the account menu. The **bell** (`admin/NotificationBell.tsx`, D94) is "Waiting
  for you": each menu entry with work waiting, most overdue first, with how many and how long the oldest has waited,
  each a link to the tab with the most urgent work; then the notifications with Mark all read; then "Open the
  dashboard". Its badge is the overall count at its colour; it rings once when the count rises (not with reduced
  motion) and shows a dot for unread notifications. The **account menu** (as LITMUS's) shows the email, each role
  with its branches ("Librarian · Central"), Light / Dark / Auto, the Theme (the organisation's colour or an accent),
  "Size on this screen", then My profile, More appearance choices, Member view and Sign out.
  Website pages add a Publish all button.
- **Help and the changelog** (docs/HELP.md): every change staff will notice updates its Help guide in the same
  change: the steps, flow chart and tips in `apps/web/src/help/guides/<guide>.ts` say what the screen does now, a
  new page is in a guide's `routes` (a test fails for a menu page with no guide), and `npm run gen:help` writes the
  help index (`npm run help:check` fails CI until it has). The guide's Training hub deck follows by itself, and its
  changed slides count as not seen again. The same change adds plain-words lines for the roles it affects under
  today's date in `admin/changelog.ts`, which Help shows as "What's new".
- **Dashboard:** what waits for the person, each line a link to exactly those records, then the cards (D180: one
  `insights-dashboard` read; a card only for someone who may open its page, where its module is On; with "All
  branches", the sums and an "Each branch" table), then the branch's figures.
  It never says "all clear" while loading, and says when a part could not be loaded (with Try again) instead of
  hiding it.
- **One layout for every page:** `header.page-header` with the page's one `<h1>` (and a short lede when the page needs
  one); actions for the whole page at the right of a `.page-header-row`: at most one main button (`btn-filled`), the
  others outlined. Then tabs (`Tabs` and `TabPanel` in `admin/components/kit.tsx`), one `.toolbar` of filters and
  search, and the list. A row's own actions sit at its end (`.cell-actions`). Export (`ExportMenu`) only where the
  page already shows the rows.
- **Page actions** (`admin/components/ActionMenu.tsx`, docs/DECISIONS.md D47): a record's page keeps its main action
  (such as Edit) as a button and puts the rest in **More ▾** (`MoreMenu`); a list whose rows can be chosen has a tick
  box per row and one in the heading for every row shown (`useRowChoice`, `ChooseAll`), and **Bulk actions ▾**
  (`BulkMenu`) for the rows chosen, then for everyone the filters match ("ID cards for everyone listed"). An action
  the person may never use is left out; one that can't be used yet stays listed, greyed out, with why in plain words
  under it ("Choose at least one member", "Only for active members", "You can't do this at this branch"). The menu
  follows the WAI-ARIA menu button pattern: the arrow keys, Home and End move between items, Escape closes it and
  returns to the button, Tab closes it and moves on; a disabled item is still reached (`aria-disabled`) and reads its
  reason (`aria-describedby`). What a bulk action did, or why not, is said beside the menu (`role="status"`).
- **Buttons:** `btn btn-filled` (the main action; one per page or dialog), `btn btn-outlined` (other actions,
  Cancel), `btn btn-text` (a quiet link-like action), `btn btn-danger` (deletes and other things that can't be
  undone). Name a button by what it does ("Issue 3 books", "Delete"), never "OK" or "Submit".
- **Lists:** a table in `TableWrap`, which turns each row into a card on a phone (below 640px) with every value
  named by its column; long lists are paged on the server (`usePagedQuery`), never read whole to count or filter.
  Loading shows `SkeletonRows`; nothing to show is `EmptyState` (with words that say why: "No members match" is not
  "No members yet"); a failed read is `ErrorState` with Try again. Statuses are `Badge` / `StatusBadge` with a
  tone (`ok`, `warn`, `info`, `danger`, `muted`) and a word, never colour alone; a badge has no dot (D94). Under a
  list's filters `ListScope` says what is shown ("Showing 24 members at Central"; Members, Employees, Catalogue,
  Inventory).
- **Dialogs** (`shared/Dialog.tsx`, re-exported by `admin/components/Dialog.tsx`): every form that changes something
  is a `Dialog` with a title, a body and `DialogActions` (Cancel, then the action, which reads "Saving…" while busy
  and can't be pressed twice: `useSubmit`). `narrow` for a confirmation or one field, `wide` for a file or a
  picture. Focus starts on the first field (or the one marked `data-autofocus`), stays inside, and returns on close;
  Escape closes unless a save is under way. A destructive change with a reason for the audit log uses
  `ConfirmWithReason`; a plain question uses `confirmAsk` (`shared/Ask.tsx`), never the browser's `confirm`,
  `alert` or `prompt` (a test fails if one appears). Under 760px a dialog is a sheet that slides up from the bottom
  (D94). A long form is in titled parts, `FormSection` (`admin/components/kit.tsx`: a card with an accent heading, as
  LITMUS's), one per subject (the member and employee forms).
- **Forms:** `TextField`, `SelectField`, `TextArea` (`shared/fields.tsx`): every control has a visible label; hints
  and errors are tied to it (`aria-describedby`, `aria-invalid`). A refused entry is named in plain words at its
  field ("Code: must be 2–8 letters or digits"), and the server's message for the whole form shows in `FormError`.
  The server validates everything again (zod), so a form's own checks are for speed, not safety.
- **Words:** every word the console shows lives in `apps/web/src/strings/` (`t` in `index.ts`, and a file per area:
  `library.ts`, `hr.ts`, `site.ts`, …), never in a component. Plain words people at a counter use ("Return",
  "Books out", "Waiting for approval"), not codes or database terms; dates and money through `shared/dates.ts` and
  `shared/format.ts` (India time; `money` for paise, `rupees` for payroll's whole rupees).
- **Charts** (`admin/insights/charts.tsx`; docs/INSIGHTS.md §7): small SVG drawn by our own code (no chart
  library): `Columns` / `MonthColumns` for counts over days or months, `Bars` for a ranked list, `TargetMeter` for a
  figure against a target, `PartsBar` for the parts of a whole and `StageStrip` for stages that link to a filtered
  list. Each has a title and one sentence that says what it shows (its `aria-label`), a "Show the numbers" table,
  one axis starting at zero, a tooltip per column, and a legend only for two series or more (one series is named
  in a caption). Series colours are `--chart-1` and `--chart-2` in that order, never cycled (validated for colour
  blindness in light and dark); text stays in the text colours, and a standing against a target is a word and an
  icon, never colour alone. A single figure is a `Stat`, not a chart.
- **Reading a file into a form** (_Add from an invoice or Excel_, `admin/catalogue/invoice/`): an outlined button that
  opens the file picker (no drag and drop), with a hint naming the kinds of file and saying nothing is added yet. While
  reading: a progress line with its words and _Stop reading_, the rest of the page free. Then a dialog with every line in
  fields to correct or untick, what to look at in words beside it (not by colour alone), what was left out and why, and
  one button that says what it will add. It never opens over someone typing or while the page is saving (a line with
  _Check and add_ waits), Enter in a field (a scanner's too) never confirms it, and closing it loses nothing.
- **Phone numbers, files, scans:** a number is a `PhoneLink` (tap to call, WhatsApp beside a mobile). A file
  (letters, documents, payslips, CVs) opens in the console's `FileViewer`, not a new tab. A field that takes a
  barcode is a `ScanInput` (one lookup at a time, a stack queued, a scanner's Enter never confirms).
- **Visual language** (`apps/web/src/styles.css`): LITMUS's look in the staff console (D94; `data-app="staff"` on
  `<html>`): warm paper background (`#faf8f3`, menu `#f2eee5`), teal primary `#0f6b62` (dark: `#5fd4c2` on
  `#121615`), or the organization's brand colour, made readable by `shared/brandColor.ts`; the member area keeps
  terracotta. Every text and badge pair is at least 4.5:1. Sizes are in `rem` (borders, outlines and shadows stay in
  px): on screens 768px and wider the root font size is 85% ("Normal"), 80% ("Compact") or 100% ("Large"), the
  person's **Size on this screen**, kept per device; phones and the kiosk (`useFullSize`) stay full size. It is not
  browser zoom. Sage secondary,
  Fraunces for headings and Inter for text (bundled: the Content-Security-Policy allows same-origin fonts only),
  lucide icons through `Icon` (`shared/ui.tsx`; add a new one to its list), rounded cards, light and dark.
  Colours, corners and shadows come from the tokens (`--primary`, `--surface-raised`, `--outline`, `--radius-md`,
  and the console's `--l-*`), never written as values in a component. Each person chooses light or dark, an
  accent, size on this screen, text size, density, corners, contrast and motion for themselves (Appearance, `shared/appearance.ts`; the
  standard accent is the organization's colour, and a person's own choice wins), so a screen must hold up in every
  combination, including any brand colour.
- **Accessibility:** real links and buttons; one `<h1>` per page (an empty page uses `EmptyState page`), which names
  the browser tab and takes focus after navigation (`shared/useRouteFocus.ts`); "Skip to content"; visible focus
  outlines; WCAG AA contrast; a table that scrolls sideways can be scrolled by keyboard; colour is never the only
  signal. Raw HTML is never put into the page (`dangerouslySetInnerHTML` fails lint except at the two places that
  show an SVG our own code drew, a QR code and a greeting card, each with a comment saying why: docs/DECISIONS.md D26).
- **Problems:** a page that crashes shows a short message with Try again and Reload in its place, and the menu stays
  (`shared/PageErrorBoundary.tsx`); a page's code from before a deploy reloads once for the new version; a read
  that fails says so where its data would be; the top loading bar (`shared/TopLoader.tsx`) shows anything slower
  than 150 ms.
- **Speed:** every page's code loads on first visit; pages read only what they show, in parallel; search boxes wait
  for typing to pause (`useDebounced`); a page coming back may paint its last answer while it reads again
  (`useAsync`'s `cache`), never for forms, availability, limits or money.

The public website (`apps/site`) and the member area (`apps/web/src/member`, built into the website's `/account`;
docs/SITE.md) share the tokens, fonts, dialogs and fields but have their own, simpler layout.
