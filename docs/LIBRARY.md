# StoryMaze — Library: catalogue, inventory, members

## Catalogue (M1.1)

One **shared catalogue** for all organizations: top-level `books`, `authors`, `publishers`, `categories`
(readable by any signed-in user; written only by Cloud Functions). Only a Super Admin or someone holding
`books.create`/`books.edit` in a **corporate** organization can change it — franchises cannot. Head office
(`books.edit`) edits and archives titles, authors, publishers and categories and sets book numbering; branch managers
(`books.create`) add new titles (with the book-details search), the authors/publishers they need, and a cover for a
title that has none. A **Catalogue Manager** (corporate orgs) looks after the catalogue: edits titles (archived
ones too), archives and restores them (`books-restore`), and permanently deletes an archived title (`books-delete`,
`books.delete`) only if no library ever stocked or reserved it — otherwise it stays archived to keep history. The
Catalogue page filters by Active / Archived.

| Field                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`                               | `BOOK-000001…` from `counters/books`, allocated inside the create transaction; pattern configurable ([NUMBERING.md](NUMBERING.md))                                                                                                                                                                                                                                                                                               |
| `isbn`                               | optional; ISBN-10 or ISBN-13 accepted, stored as ISBN-13 digits; unique via `isbnIndex/{isbn}`                                                                                                                                                                                                                                                                                                                                   |
| `authorIds` / `authorNames`          | 1–5 authors; names denormalized for display and search, refreshed when an author (publisher, category) is renamed: after the rename commits, every book referring to it is updated page by page in write batches of 400 (no transaction; each write applies only if the book is unchanged since it was read, and a page with a book edited meanwhile is redone from fresh reads). A failure is logged and never fails the rename |
| `genres`                             | 1–3 of FICTION, FANTASY, MYSTERY, ADVENTURE, SCIENCE, BIOGRAPHY, SELF_HELP, CLASSICS, COMICS, EDUCATIONAL                                                                                                                                                                                                                                                                                                                        |
| `ageGroup`, `minAge`, `readingLevel` | CHILDREN / TEENS / ADULTS; EARLY_READER … ADVANCED                                                                                                                                                                                                                                                                                                                                                                               |
| `replacementPriceMinor`              | paise; charged against the deposit if a copy is lost (else the copy's cost)                                                                                                                                                                                                                                                                                                                                                      |
| `status`                             | ACTIVE / ARCHIVED (soft delete — history and copies stay)                                                                                                                                                                                                                                                                                                                                                                        |

**Search** (`functions/src/catalogue/search.ts`): `searchTokens` holds normalized words of title, subtitle, authors,
ISBN, code and keywords plus their 2–12 character prefixes. The same scheme powers member search (name, member
code, mobile). A dedicated search service can replace it later behind the same query functions.
Title search (`searchBooks` in `apps/web/src/data/catalogue.ts`; word helpers in `apps/web/src/shared/searchWords.ts`)
narrows by **every** typed word. The database is asked for one word with `array-contains` (the longest, passing over
"the", "and", "of", "in", "for", "a", "an" when anything else was typed), optionally with status and age-group
filters, ordered by title, 25 at a time; the other words are matched against each title's own `searchTokens`. A
search of several words reads on until it has 25 matches, the titles end, or it has read 4 pages (8 while nothing
has matched), and returns every match it met; the paging cursor is the last title read. When it stops with nothing
found and more to read, the Catalogue and the member's Explore page say "Nothing found yet" with a _Keep looking_
button instead of "No books match". An ISBN typed in any form (ISBN-10, hyphens, spaces) is first looked up exactly
(`isbn ==`, one read; status and age group applied to the result) and falls back to the word search when we have no
such title. Lists stay alphabetical; only the short pickers with no "Load more" (the reserve dialog's title picker
and the find box, via `findBooks`) put titles that start with the typed text first, and the reserve picker asks for
active titles only. No extra index is needed.
Member search (`searchMembers` in `apps/web/src/data/members.ts`) narrows by **every** typed word: the database is
asked for the longest word (up to 50 members; the next word as well when that page is full) and the rest are matched
against each member's own `searchTokens`. A mobile number is one word however it is typed (spaces, `+91`, a leading
0), and a number that itself starts with 91 is found. Digits with dashes or spaces may also be a member code (a
branch can number members `{YYYY}-{SEQ:6}`), so they are looked up both ways at once: as one number and as the
code's separate words. On the Members page, Enter (a scanned member card ends with
one) opens the member whose code was typed in full, or the only match.

**Find box** (`apps/web/src/admin/QuickFind.tsx`): a _Find_ button in the console header (icon only on phones) opens
a dialog with one field, from any page. It also opens with Ctrl+K / ⌘K, or with `/` when no field has the keyboard,
no dialog is open and no scan is arriving; it never opens or takes focus by itself, so each page still lands on its
own scan or search field. Nothing is looked up until Enter. Then, side by side and each only if the person's menu
has the page (Inventory, Members, Catalogue) and their roles cover the working branch: the copy with that code or
barcode at the branch (`findCopy`), the branch's members (`searchMembers`) and the best five titles (`findBooks`,
which finds an ISBN exactly). Where the answer leads, in this order: the exact copy opens the copy page; else the
member whose code was typed in full opens that member; else the title with that ISBN opens (for ten digits, which
are often a mobile number, only when no member matched and every lookup answered); else a single match opens and
several are listed as links under _Members_ and _Titles_. Only when nothing matched and the text looks like a copy
code is the server asked where the copy is (`copies-locate`): the copy opens if the person may open it, otherwise
the line "… is at <branch>" with a link to the book is shown. With no working branch only titles and
`copies-locate` are used. One failed lookup does not blank the others (a warning says something may be missing),
and answers that arrive after a newer search or after closing are dropped. The dialog closes in the same step as
the move, so the arriving page takes focus itself. The reads are the same rule-guarded queries the three pages
make; there is no new action, rule or index. The Catalogue's search box is the field that page lands on.

**Find book details (new books):** type a title (optionally with the author) or an ISBN at the top of the _New book_
form and press _Search_. An ISBN is looked for in **our own catalogue first** (one read, no outside lookup): a title
we already have is shown at once with a link to its record, also when the public catalogues are down. Otherwise
`books-lookup` searches **Open Library** (no key) and **Google Books** (needs an API key in production, see
DEPLOYMENT.md) at the same time and returns up to 10 matches, one per ISBN; titles already in the catalogue are
marked and link to the existing record. A caller that wants one ISBN only can send `exact: true`: the answer then
goes out as soon as Google Books has that very ISBN (the record the merge would put first anyway) and Open Library
is not waited for (`sources` reports it as `skipped`); in every other case both are waited for. Each match carries
suggested genres and, when its subject headings name the audience ("Juvenile Fiction", "Young Adult Fiction",
"Children's stories", "Picture books"), a suggested `ageGroup` (the older group when both are named, otherwise
`null`; never from a bare "children" or "teen", which also head books about them). _Use this_ fills title, subtitle,
ISBN, authors and publisher, language, year, synopsis, suggested genres, age group and keywords; staff check
everything before saving. A suggested age group belongs to its match: using another match that suggests none puts
back the age group the form had before, unless someone has chosen one in the select meanwhile. When an ISBN search
has exactly one match with that ISBN, the title is not ours and nothing has been typed into the form yet, that match is filled in without a click (the other matches stay listed). Filling
the form sends nothing: authors and a publisher we have are chosen from the loaded lists (names compared as the
server compares them, so case and accents don't count), the others stay in the form **by name** (so do authors
typed with _+ name_) and `books-create` matches or adds them in the same transaction as the book (`newAuthors`,
`newPublisher`; the names it added are listed in the `book.create` audit entry). A complete ISBN typed or scanned
into the form's own ISBN field is checked against our catalogue too, and a title we have is linked under the field
(saving would be refused with `DUPLICATE_ISBN`). If both sources are unreachable, the form says so and works as
before.

**After Create (new books):** someone who can add copies at the branch in use (`copies.manage`) gets _Create and add
copies_, which saves the title and opens its page with _Add copies_ ready (`?acquire=1`, dropped from the address
once used; the page opens the dialog only for someone who may add copies to that title; closing it leaves focus on
the page's _Add copies_ button), and _Create only_, which stays on the catalogue. Everyone else, and anyone with no
branch in use, gets plain _Create_. The match's cover is
imported after the book is saved, without anyone waiting for it (`books-setCover` with `imageUrl`, allowed only from
Google Books / Open Library hosts): the list or the book page shows it when it lands, and one that can't be fetched
can be added from a photo. A new book starts from the age group and reading level last chosen in this browser
(genres always start empty so that someone chooses them).

**Receive books (a delivery):** _Collection → Catalogue → Receive books_ (`/ops/books/bulk`, or the button on Inventory and on
the catalogue) takes a delivery in one pass, for staff who look after copies at the branch in use (`copies.manage`):

- **Scan each book** as it comes out of the box. The row shows the title from **our catalogue first** (by ISBN, no
  outside lookup, so restocking works offline and for everyone), otherwise the public-catalogue match as below.
  Scanning a book already on the list **adds a copy to that row** (the scan field stays ready for the next book), so
  a stack of 5 copies is 5 scans or one row with _Copies_ = 5.
- **Scan-ready:** the page opens with the cursor in the first ISBN field (the field carries `data-autofocus`, see
  ARCHITECTURE.md), a delivery that was saved puts it in the next empty row, and _Clear list_ in the first row of
  the fresh list; after a delivery that could not be saved it stays where it is. Rows already received stay listed
  and no longer count as repeats, so the same title in the next carton is a new line. **Scan ISBNs with the
  camera** reads the ISBN barcode on the back cover (for a laptop or phone without a hand scanner): a new ISBN goes
  into the first empty row and is looked up like a typed one, a title already on the list counts another copy on
  its row, and any other barcode (a price sticker, a copy label) is refused with a message.
- **New titles:** looked up (see below); if nobody knows the ISBN, or the lookup services are down, type the title
  and author in the row. Adding titles needs `books.create` (head office, branch managers, librarians, catalogue
  managers) in a corporate organization; others can only receive titles already in the catalogue. Each row is
  looked up with `books-lookup` and `exact: true`, so it is answered as soon as Google Books has that ISBN. A row
  whose book details name the audience starts at that **age group** ("From the book details. Check it."); a guess,
  or an age group picked on the row, is kept when the page's own choice changes, and a guess goes when another ISBN
  is typed over the row.
- **This delivery:** shelf location, condition and price per copy are set once (price can be changed per row). The
  **shelf** last picked is offered again at that branch in this browser (only while it is still an active shelf
  there), and is named beside the _Receive_ button ("going on shelf A-01"). The condition and the price are never
  remembered: a stale one would be written to every copy. The choices under _For new titles_ (age group, reading
  level, genre) are the ones last made in this browser, shared with the _New book_ form.
- **One click** (_Receive N copies_, `copies-receive`) adds the new titles to the catalogue and every copy to the
  branch in one transaction per batch of up to 25 titles / 100 copies: copy codes from the branch's pattern
  (copies of several titles sharing one counter get consecutive numbers), barcodes, `ACQUIRED` events, and members
  already waiting for a title get the new copies first. An ISBN that turns out to be in the catalogue just gets
  copies; the same title listed twice is one line. The result and **Print N labels** show as soon as the copies
  are saved, and the page is free for the next carton. Firestore takes at most 500 writes per transaction: the writes a batch needs
  (three per copy, about five more per copy handed to a waiting member, plus new titles, authors and publishers) are
  counted first, and a batch that would go over is refused whole with "Receive it in two or more parts"
  (`RECEIVE_TOO_LARGE`) instead of failing half-way.
- **Covers** of the new titles are imported behind the scenes, three at a time (`queueCovers` in
  `apps/web/src/data/bulkBooks.ts`, one queue for the whole console): nothing waits for them, a quiet line counts
  them ("Adding covers 6 of 20…"), and they keep coming while the label sheet or another page is open. A cover that
  can't be fetched leaves the generated one. Closing or reloading the tab while covers are still waiting asks first,
  because the rest would be lost (the book page takes a photo, not a link).
- **Labels:** _Print N labels_ covers every copy received since the page was opened or cleared (a second carton,
  or a retry after a batch failed, adds to it; _Clear list_ starts again). The labels travel with the link, so the
  sheet shows at once and takes any number; see _Labels_ under Inventory.
- **Label sizes:** the Labels page offers one label per page for a 4-inch (100 mm) thermal label printer, such as the
  Shreyans 4-inch thermal transfer printer, in the roll sizes sold for it (100 × 50 mm, the default; 100 × 75 mm;
  100 × 100 mm; 100 × 150 mm with a 3.5-inch QR code), or an A4 sheet of 24 stickers for an ordinary printer. Each
  label carries the QR code (the copy's barcode), the copy number, the shelf number when the copy stands on a shelf,
  and the title, all in black. The size chosen is remembered in that browser and sets the paper size in the print
  dialog. In the dialog: the label printer, paper = the roll size, margins None, scale 100%, headers and footers off.
- **Labels for new stock:** the Labels page (also _Labels for new stock_ on Inventory and Receive books) prints every
  copy that came into stock at the branch between two dates (India time, both days included, up to 1,000 at a time),
  with shelf numbers. Copies since sent to another branch are not included.
- **From an invoice or Excel:** _Add from an invoice or Excel_ (also linked from Inventory and the catalogue) reads the
  supplier's invoice or order and offers its books for the list: an Excel file (.xlsx), a CSV or text file, a PDF, or
  photos of the pages (JPG, PNG, WebP; on a phone the file picker offers the camera), several at once. **Nothing is
  received or added by choosing the file.** _Check what was read_ lists every line with its ISBN, copies and price to
  correct or untick, marks what to look at and why, compares the copies with the invoice's own total, and lists the
  lines left out; _Add to the list_ then fills the rows below, which are looked up, checked and received as if scanned.
  The code is `admin/catalogue/invoice/` in `apps/web/src`; the rules it follows are D182:
  - **Read in the browser.** The file is not sent anywhere, and there is no outside service, key or cost. A PDF with its
    own text is read as text (pdf.js); a photo, or a PDF page that is only a picture, is read by Tesseract (English),
    which also comes from our own address: about 7 MB the first time someone adds a photo in a browser, nothing for
    anyone else. A photo takes a few seconds a page, can be stopped, and the page stays usable.
  - **ISBNs:** a number counts only when its check digit is right (13 digits beginning 978 or 979, or ISBN-10), so an
    HSN code, GSTIN, phone, invoice or account number is not taken for a book. A number that looks like an ISBN and
    fails is listed to be typed, never guessed; one Excel cut short (9.78E+12) says so.
  - **Copies and price** come from the columns by their headings (and, in a sheet without headings, the column that holds
    the ISBNs). The price is **what was paid per copy, after the discount and before GST**: the line's amount ÷ copies
    when the other figures bear it out, else the rate less the discount, else the MRP (and the dialog says that is all
    there is). A rate that has GST in it has the line's own GST taken off; where the line doesn't say how much, it is
    marked. Free copies count, and share the price. When quantity × price does not come to the amount, the line is
    marked. A discount taken off at the foot of the invoice is mentioned, not spread over the books.
  - **Which copies:** what was sent or supplied, not the quantity ordered, in stock or in a pack. Where only an ordered
    quantity is known and another column of small numbers has no heading we know (or one stands beside the quantity, and
    may hold free copies), the line is marked. A sheet with no column of copies counts each title once and says so. A
    title on two lines of which one can't be read keeps the copies known, marked; none are made up.
  - **Returned books** (a minus, brackets, "Cr", or a heading such as _Less: Sales Return_) are listed under what was left
    out, and the same title received on another line is marked. A document headed as a credit note says so. The
    comparison with the invoice's total allows for free and returned copies the total leaves out.
  - **Two books side by side in a row** are read as two. A set's or e-book's ISBN beside the book's own is told, not taken.
  - **From a picture** each page is read again another way when the first reading leaves doubts, and a line whose figures
    nothing proves is marked to compare. A picture is never as sure as the PDF or Excel file: ask the supplier for that.
  - **The same twice:** an invoice added before on this computer, or titles already on the list or received on the page,
    ask what to do; copies are never added again without a choice.
  - **Limits**, each refused in plain words and never read in part: 10 files at a time, 20 MB a file, 60 pages of a PDF
    (20 scanned), 1,000 titles a file. Not read: a PDF or Excel file with a password, old .xls, a HEIC photo the browser
    can't open, handwriting, and in photos any script but the Latin one. A PDF step that takes over a minute is given up.
  - **While a delivery is being saved** nothing is opened or added: what was read waits on the page. When a reader's code
    can't be loaded (offline, or StoryMaze was updated meanwhile) the page says so and keeps its list; it does not reload
    itself, as a page whose own code is missing does (`loadOptional`, `shared/staleChunks.ts`).
  - A long list is looked up at a steady pace (about 85 new titles a minute after the first 20; `lookupTurn` in
    `data/bulkBooks.ts`), so the public catalogues don't turn us away; a row takes up to 1,000 copies and is
    received in parts of 50. _Download a blank order sheet_ gives the headings for a sheet of your own.
- **Send to branches** (staff with `books.transfer` at this branch, when another branch is open): type how many
  copies of each title go to each branch, and one click makes one transfer per branch, already on its way
  (`transfers-create` with the copy ids and `dispatch: true`; a branch that gets more than 50 copies gets several
  transfers). Nothing is scanned again: copies of a title are alike until labelled, so each branch gets the next
  ones in code order. Send **before** sticking labels on: afterwards there is one _Print N labels for <branch>_
  per branch and one for the books staying. Copies held for members waiting at this branch are never offered
  (when the delivery served someone, the copies of titles we already had are read first to see which). If a copy
  was taken meanwhile (reserved, issued), that branch's transfer is refused whole and named with the reason, the
  other branches still go, and the copy is left out so the rest can be sent again. The receiving branch scans
  each book in as usual ([CIRCULATION.md §Transfers](CIRCULATION.md#transfers)); the copies stay owned by the
  branch that received the delivery.
- **Against a purchase order** (where the Purchasing module is On at the branch, for those who see its purchasing;
  docs/PURCHASING.md §5): under the delivery, pick one of the branch's orders still open for deliveries (an order's
  page links here with it picked). _Fill in what is still to come_ fills the rows with the order's books, the
  quantity still to come and the price after its discount. Each row whose title (or, for a title new to the
  catalogue, its ISBN) is on a line of the order is received against that line, in the same transaction as its copies: it must be the book on the line, and more than is still to
  come needs a reason (refused whole otherwise, with how many are still to come). The order becomes partly or fully
  received, and the copies remember it (`purchaseOrder`); such a copy can't be deleted as a mistake, only retired.
- `copies-receive` shares its code with `books-bulkCreate` (planning new titles) and `copies-acquire` (planning
  copies), so receiving, "Add by ISBN" and _Add copies_ on a book page number and record copies the same way.

**Add books by ISBN (titles only):** the same page, for catalogue managers without a branch, is a
list of rows. Type, scan or paste ISBNs (pasting several fills several rows); each one is checked as soon as it is a
valid ISBN-10/13, looked up with `books-lookup`, and the row shows the cover, title, authors and year, or says the
ISBN is not valid, repeated, not found or already in the catalogue. Rows whose match has no author ask for one. Age
group, reading level and a genre fallback are set once for the whole list (genre and age group can be changed per
row). One _Add N books_ sends the ready rows with `books-bulkCreate` (up to 25 per call, in one transaction each;
ISBNs already in the catalogue are skipped, authors and publishers are reused by name); their covers are imported
behind the scenes, as for a delivery. Scan-ready rows, the camera, the age-group guess and the remembered choices
for new titles work the same here.

**Covers:** catalogue editors (Super Admin, head office) add a photo or scan on the book page (**Add cover** /
**Change cover** / **Remove**). The browser shrinks it to a JPEG of at most 800 px (~100 KB) and sends it to
`books-setCover`, which checks the permission and the file type (JPEG, PNG or WebP by content, 1.5 MB at most),
uploads it **once, before any transaction**, to `covers/{bookId}/{requestId}.{ext}` in Cloud Storage, then saves
`coverUrl`/`coverPath` on the book in a short transaction that re-checks the permission. If saving fails, the
uploaded file is deleted; once saved, the previous file is. A retried request finds its own file already set and
returns it. Covers are public (Storage rules allow reads under `covers/`; no
client writes). Titles without a cover show a generated placeholder (title + colour). Only upload artwork you have the
right to use.

## Inventory (M1.2)

Physical copies live under the owning organization: `orgs/{o}/copies/{copyId}` with an append-only history in
`copies/{id}/events`. **Ownership ≠ location:** `owningBranchId` never changes (transfers move `currentBranchId`).

- **Acquire** (`copies-acquire`, `copies.manage` at the branch): 1–50 copies of an active title. Codes are
  `COPY-<book number>-NN` per organization by default (each branch can set its own pattern, see [NUMBERING.md](NUMBERING.md)); the barcode defaults to the code, or pre-printed barcodes can be scanned in.
  Barcodes are unique per organization via `orgs/{o}/barcodes/{barcode}`. New copies go straight to members waiting
  for that title at the branch, who are told the book is ready (as when any copy comes back to the shelf).
- **Shelf locations:** `orgs/{o}/branches/{b}/locations` (code, label, kind). Leave the code blank to number it with the
  branch's shelf pattern. Creating and archiving a shelf are audited (`location.create` / `location.archive`).
- **Shelve books** (Collection → _Shelve books_, `/ops/inventory/shelve`, `copies-shelve`, `copies.manage` at the
  branch): lists every copy at the branch that is **available but not on a shelf** (`locationId == null`): new stock
  received without a shelf, transfers received without a shelf (a shelf can be picked on receipt, see
  [CIRCULATION.md §Transfers](CIRCULATION.md#transfers)), and returned books that passed inspection (issuing clears
  a copy's shelf). Pick the shelf,
  tick the books or scan them (scanning also brings in a copy already on another shelf, to move it), and one click
  puts them all there: one transaction per 100 copies, all or none, with a `SHELVED` event per copy. Copies on loan,
  in transit, lost or retired, or at another branch, are refused; copies already on that shelf are left alone.
  Inventory shows these copies as _Not on a shelf_, and its **Shelve books (N)** button opens the page.
  - **Usual shelf:** a returned book shows the shelf it was last issued from (`lastLocationId`, kept on issue), and
    the list is in the order of those shelves. **Put N back on their usual shelves** sends the ticked books that
    have one, one `copies-shelve` per shelf, all at once: each shelf is all or none on its own, with its own audit
    entry; a refused shelf is named with the reason and its books stay ticked. A usual shelf is offered only when it
    is an active shelf of this branch (not one since archived, not one of the branch the book was lent at), and only
    for a copy that is off the shelf; new stock, and books issued before shelves were remembered, have none and go
    through the shelf picker. The picker's button puts every ticked book on the picked shelf, whatever its usual one.
  - **Scan-ready:** the scan field has the keyboard on arrival, after each save and after a shelf is picked with the
    mouse. Scanning or typing an active shelf's code picks that shelf (a book in the list is matched first; a copy
    already shelved whose pre-printed barcode equals a shelf code would be read as the shelf, so the page always
    says which shelf it chose; **Print shelf labels** in Inventory's shelf locations prints a QR label per active
    shelf to stick on it). The list is read once: shelved books are hidden on the page, and it is read again
    only when it was cut at 300, when nothing is left to show, when a save of more than 100 was refused part-way,
    or with **Check for more books** (books inspected while the page is open show only then). Reading it again
    keeps the work in hand: the ticks on books still listed and the copies scanned in from other shelves. Both
    save buttons wait while the list is being read, so an older read can't show a book just shelved as unshelved.
  - **Print labels for ticked (N)** prints labels for the ticked books from what is on the page (no shelf needed):
    a lost or never-printed label of anything not yet shelved. Copies received straight onto a shelf, or held for
    a member, are not in this list; their labels print from the book page.
- **Condition:** NEW, GOOD, FAIR, POOR (changes are recorded as events). DAMAGED/LOST/RETIRED are _statuses_.
- **State machine** — see [CIRCULATION.md](CIRCULATION.md). Retired copies never return, and are kept with their
  history. The one exception is a copy added by mistake that nothing has happened to with members (D36): a Super
  Admin may delete it, retired or not (below).
- **Delete a copy added by mistake** (Super Admins only; `copies-deletePlan`, `copies-delete`, `inventory/delete.ts`;
  docs/ARCHITECTURE.md §5): _Delete_ on the copy's page, for a copy received twice or under the wrong title. Only a
  copy nothing has happened to with members may go. It must never have been lent, held for a member or sent to
  another branch, must not be lent, held or in transit now, and must not be in a transfer being drawn up; otherwise
  it is refused (`RECORD_IN_USE`) and is retired or marked lost instead. The dialog lists what goes: the copy, its
  history entries and its barcode's index entry, so the barcode can be used again. It also says whether the copy code
  will be issued again (only when no later copy code was issued after it). The copy code is typed
  to confirm, with a reason; audited as `copy.delete`.
- **Availability** (`copies-availability`): per-branch counts computed live with Firestore count queries (always
  exact, no counters to drift). Any signed-in user may call it (it reveals only counts).
- **Branch visibility:** staff with branch-scoped roles (manager, librarian, delivery, employee) see only their own
  branches on the Branches page, dashboard and departments, and open copies only at their branches. To find a book
  elsewhere, catalogue search shows every branch holding each title (`Central 2/3` = 2 of 3 in-stock copies on the
  shelf; their branch first), the book page lists availability per branch, and scanning a copy held at another branch
  in Inventory says which branch has it and its status (`copies-locate`).
- **Finding copies:** Inventory's _Find a copy_ takes a scanned or typed copy code or barcode; _Search by title_
  lists the branch's copies of every title matching the word typed (the catalogue's title search), with the status
  filter still applied. A scan asks for the barcode and the code together (a barcode match wins). The copy page
  opened from a scan or a list row shows the copy just read while it reads it afresh (never once that read has
  answered), so its shelves and book load alongside. Its _Record condition_ and _Inspect_ dialogs start from the
  copy's condition (_Repaired_ from Good), and _Move_ starts on the copy's shelf and saves only a real move. The
  action buttons wait for the page's own read, so a dialog never starts from the copy that was carried there.
- **Export** (Excel or CSV) on Inventory: every copy at the branch with the status picked (read again 500 at a time,
  up to 5,000, saying so when there are more), or the copies a title search found; on a title's page, that title's
  copies at the branch. Columns: copy code, barcode, title, status, condition, shelf (by its code; _Not on a shelf_
  for an available copy without one) and loans. Files are named `copies-<branch>[-<status>]-<date>` and
  `copies-<branch>-<title>-<date>`.
- **Bulk actions** on Inventory (docs/UI.md §Page actions, D47): a tick box on each copy (and one in the heading for
  every copy shown) and **Bulk actions ▾** beside Export: **Print labels** opens the label sheet with the copies
  chosen, from what the list already holds (with none chosen it says "Choose at least one copy").
- **Labels:** the console prints A4 sheets (3 × 8). StoryMaze prints **QR codes only** (no 1-D barcodes): each label
  has the QR code of the copy code with the copy code and the book title (small type) beside it; the copy page shows
  the same QR tag, and member ID cards carry a QR code of the member code. Older labels with Code 128 bars and books'
  ISBN barcodes still scan (below). The links that lead to the sheet (Receive books, a book's page, _Print labels
  for ticked_ on Shelve books) hand it the labels they already hold (`labelsLink` in
  `apps/web/src/admin/inventory/Inventory.tsx`, router state): no copy is read, and any number prints. The address
  also carries the first 120 copy ids (`?copies=`), which is what a new tab or a pasted link reads instead; a copy
  that can't be read there is left out and counted, not a blank sheet. The page says how many labels and sheets.
- **Scanning:** USB/Bluetooth scanners work in every scan field (they type the code and press Enter). The camera
  button next to each scan field reads codes with the laptop webcam or a phone camera (QR, Data Matrix, Code 128,
  EAN-13 / ISBN, Code 39, UPC). Decoding runs in a Web Worker (`admin/barcode.worker.ts`, logic in
  `admin/barcode.ts`) on ZXing, with fixes for webcam pictures: 1-D rows are thresholded locally (ZXing's global
  threshold turns blurred gaps black on a grey desk), QR is tried with both binarizers and at ×2 / ×¾ scale, and
  frames alternate a quick look inside the framing guide with a thorough one over the whole picture (bands, sharpened,
  rotated 90° and tilted ±10–18°). RSS/DataBar is off (its readers invent numbers across frames). A code counts after
  two matching reads within 1.5 s and isn't reported again while it stays in view (2 s). The _Find book details_ box
  has a camera button that reads a book's ISBN barcode and searches. Hold labels 20–30 cm away in good light; Codabar
  is rarely read by a webcam. The browser asks for camera permission once per site; it needs https (the live site)
  or localhost.

## Members (M1.3)

`orgs/{o}/members/{memberId}` — code `CEN-M000001` (branch-configurable), name, date of birth, audience (derived from age: under 13
CHILDREN, 13–17 TEENS, 18+ ADULTS), mobile (E.164), home branch, status (ACTIVE / SUSPENDED / CLOSED) and the
circulation counters (`activeLoanCount`, `allocatedCount`, `waitingCount`, lifetime loans/exchanges). A status change
(`members-setStatus`) moves only as declared in [STATE_MACHINES.md](STATE_MACHINES.md#membership-member): pause an
active member, make a paused one active again, or close either; asking for the status the member already has, or
changing a closed membership, is refused.

- Registered at the counter (`members-register`, `members.manage`); self-service sign-up is Phase 2.
- **Aadhaar number** (optional): typed at registration, on _Edit_, or by the member at sign-up; checked as 12 digits
  with the Verhoeff check digit. The member record keeps only `aadhaarLast4` (pages show `XXXX XXXX 1234`); the full
  number is in `members/{m}/private/aadhaar`, which no client can read. Staff who manage members at the branch can
  press **Show** (`members-revealAadhaar`, audited as `member.revealAadhaar`). One Aadhaar number per member in an
  organization (`DUPLICATE_AADHAAR`), checked through `orgs/{o}/aadhaarIndex/{id}`, where the id is a keyed digest
  (HMAC-SHA-256 with the sealing key, `core/aadhaar.ts`): the index holds no numbers, and nobody without the key can
  find one by trying them all. Entries written before the digest was keyed (a plain SHA-256) still count as
  duplicates; typing the member's number again on _Edit_ moves theirs to the keyed id (a save with the field left
  empty leaves it as it is), and the one-off migration moves them all (docs/DEPLOYMENT.md).
  Leaving the field empty on _Edit_ keeps the number on file.
- **Guardians (D8):** anyone under 18 must name an ACTIVE adult member as guardian (stored on the child as
  `guardian: {memberId, name, relationship}`); the guardian's page lists their children. Family membership is not
  built; `householdId` is reserved for it.
- **Mobile numbers are unique** per organization (`orgs/{o}/phoneIndex/{e164}`); adults must have one.
- **Closing** a membership requires every book returned and the deposit refunded.
- **Delete a member added by mistake** (Super Admins only; `members-deletePlan`, `members-delete`, `members/delete.ts`;
  docs/ARCHITECTURE.md §5): _More → Delete_ on the member's page, for a duplicate or a member registered at the wrong branch.
  Only a member nothing has happened to yet may go. It is refused with `MONEY_MOVED` once a payment was received, a
  payment link was paid or a deposit was taken or adjusted. It is refused with `RECORD_IN_USE` once a plan started,
  a payment link is still open (or cancelled but not yet closed at Razorpay, so it could still be paid) or being made
  right now (its claim in `paymentRequestLocks` has not lapsed), a book was lent, reserved, delivered or exchanged,
  the member is someone's guardian, they referred a friend (an enquiry names them, or a reward is theirs), or a
  message to them is being sent. Such members are closed instead. A member made from an enquiry is unlinked there
  first (Enquiries, docs/ENQUIRIES.md §3), so the enquiry's figures stay right. The dialog
  lists what goes with them: their Aadhaar number and its index entry, their mobile number's index entry (so the
  number can be registered again), their refer-a-friend code, plans never paid for with their lapsed payment-link
  claims and cancelled payment links, an empty deposit account, and the messages queued for them. It also says whether the member code will be issued again (only when no later member code
  was issued after it). The member code is typed to confirm, with a reason; audited as `member.delete`.
- **Notes** (DECISIONS D42): at the foot of the member's _Overview_, dated and signed notes for the next person at
  the counter ("prefers large print", "called about the lost book on 3 Dec"), newest first (the latest 50). Anyone
  who may see the member (`members.view` at their home branch) may add one (`members-addNote`, 2 to 2,000
  characters). Its author may **change** or **remove** it for 15 minutes after writing it (`members-editNote`,
  `members-removeNote`); after that, or for anyone else, it stands (`NOTE_LOCKED`) and is put right by **Add a
  correction**, a new note that names the one it corrects (`corrects`: its id, time and author). A note someone has
  corrected can't be removed. Kept in `members/{m}/notes/{id}` (`text`, `authorUid`, `authorName`, `authorEmail`,
  `at`, `editedAt`, `corrects`, `branchId`); read by those who may see the member at its branch, written only by the
  server. Every add, correction, change and removal is audited with the text (`member.note.add`, `.correct`,
  `.edit`, `.remove`; the text is read with `members.view`, D22). Deleting a member added by mistake takes its notes
  with it (they are listed in the plan).
- **Member profile** (console): _Overview_ (current subscription, books held, deposit, reservations, notes), _History_
  (every subscription, payments in and out, returned books) and _Audit trail_ (who did what and when, for staff with
  `audit.view`). Every audit entry about a member carries `memberId` (register, edits, status, subscriptions,
  payments, issues, returns — one entry per member —, exchanges, lost books, reservations, deposits); entries written
  before that field existed still show when they were recorded against the member itself. If a section can't load,
  the page says so (and explains when a database index is still building) instead of showing it empty.
  Right after _Register member_ the new member's page opens with the plan chooser already open (once: not on reload
  or Back, and only where the _Subscribe_ button would show). _Current books_ reads only the loans still out, and the
  deposit card reads the account and the pending adjustments together, then the latest 8 ledger entries.
  The page keeps **Edit** as its button (for those who manage members) and puts the rest in **More ▾**
  (docs/UI.md §Page actions, D47): _Issue / return_ (opens the desk with the member chosen; listed but greyed out
  with "You can't do this at this branch" away from their home branch), _Library ID card_, _Suspend_ or _Reactivate_,
  _Close membership_ and, for Super Admins, _Delete_. For a closed membership each is listed with "Not for a closed
  membership" instead.

**Member list** (Members page): every member at the branch (with "All branches" picked, D181, every member of the organisation with a Branch column, read in the browser, which the rules allow only to someone with every branch; Register member waits for a branch), 50 at a time, with plan, renewal date ("in 6 days",
"ended yesterday"), books out and status. Chips filter by subscription with counts — active, renewal due within 15
days, expired, never subscribed — plus status and age-group filters; search (name, code, mobile) combines with them.
Members carry `planName` and `renewalDueAt` (end of the latest paid term, pushed out by a pre-paid renewal and kept
after expiry), written when a payment activates a subscription. Every way of creating a member must write both
fields (as `null` until a plan is paid for): the "never subscribed" list asks for `renewalDueAt == null`, which does
not match a member without the field. `renewalsDueCount` (`apps/web/src/data/members.ts`) asks for the "renewal
due" count alone, with the same bounds as the chip, for the menu. Members registered before the list had these
fields get them filled once per branch by `members-indexList` (flagged by `memberListIndexedAt` on the branch): the
Members page asks for it behind the list, which shows at once, and reads the list and its counts again only when
something was filled in. The search box has the keyboard on arrival.

**Export** (Members page, Excel or CSV): every member the filters and chips match at the branch, not only the 50 on
screen: the list is read again 500 at a time, up to 5,000 members; past that the first 5,000 are saved and the page
says there are more and to narrow the filters. A search exports its matches. Columns: member code, name, age group,
guardian, mobile, plan, renewal date, subscription, books out and status. The file is named
`members-<branch>-<date>` (India date). The button is on the list itself, so only people who see the list have it.

**Bulk actions** (Members page, docs/UI.md §Page actions, D47): a tick box on each row, and one in the heading for
every row shown; **Bulk actions ▾** beside Export works on the members chosen (with none chosen, each action says
"Choose at least one member"), then on everyone the list matches:

- **ID cards (PDF)** for the members chosen, or **ID cards for everyone listed** (the search, or the chips and
  filters, as the export reads them): one PDF of A4 pages, ten cards a page at their real size with a thin line to
  cut along (D48). Only active memberships get a card: the others are left out and counted ("2 left out: not
  active"), and a choice with no active member shows the action greyed out with "Only for active members". At most
  100 cards a file: past that nothing is drawn and the page says to choose fewer or narrow the filters. The cards
  are drawn in the browser exactly as the single card is (`shared/IdCard.tsx` `drawIdCard`, the organization's
  logo and colour), each put into the PDF as a JPEG (`shared/cardSheet.ts`, no PDF library and no server call), so
  the file is a few megabytes at most. The file is named `id-cards-<branch>-<date>`.

**Birthdays** (Members & enquiries → Members → Birthdays, module `birthdays`, D45): the active members of the branch (children on family
accounts too) and its staff at work with a birthday today, in the next 7 days or this month, the nearest first,
each with a link to their record and a `PhoneLink` to call or send wishes on WhatsApp (a greeting ready to send). A
child's link goes to their guardian's mobile, named under the child. Members are listed for those who may see
members at the branch, staff for those who may see employees there. Someone born on 29 February is listed on the
28th in other years. The member and employee records keep the day and month of birth (`birthMD`, `MM-DD`, never the
year), written with every change to the date of birth, so each list is one indexed range query at the branch (a
week running into January is two), at most 500 a list; the Dashboard shows the counts for today and the next 7 days
(`count()`). **Birthday wishes** (D46): a notification of its own in Settings → Notifications, **off on every
channel until an organization chooses it**: members' (`birthday_member`) by WhatsApp (the branch's template, as every
member message) or email, staff's (`birthday_staff`) in the app or by email (not by WhatsApp: staff messages there go
as the one staff template, a utility one, which a greeting is not). Each morning at 09:15 India time the job
`birthdayWishes` first fills in older records (below), then wishes everyone whose birthday it is at a branch where the
Birthdays module is on (head office's staff: the organization's switch), once a year each (the wish's id is the
person and the year, so a run repeated or resumed sends nothing twice). The greeting the page has ready for WhatsApp
is signed with the organization's short name (Master Control → Branding), else its name.

**Records missing details** (Members & enquiries → Members → Missing details, module `missingDetails`, D45): the members of the branch, and
its employees, whose record lacks a detail the organization needs, with the count for each detail on its chip
("Missing anything" for all), what each record lacks, and **Fill in**, which opens the record. Members: the
organization chooses which of mobile number, email, date of birth, address, guardian and Aadhaar number every member
needs (**Choose what members need** on the page, for those with `config.manage`; `records-setNeeds`, audited as
`config.details`, kept in `orgs/{o}/config/details`; until chosen: mobile number, date of birth and guardian, what
registering already asks for). A child's mobile, email and address are their guardian's, so a child is listed only
for a missing guardian, date of birth or Aadhaar number. Closed memberships are never listed. Employees: see
[HRMS.md](HRMS.md) §5 (Birthdays and records missing details). Every member record keeps the details it lacks (`missingDetails`, all
of them whether needed or not, none for a closed membership), written with every change to them, so the list is one
`array-contains-any` query at the branch (at most 200 at a time, and the page says when there are more) and each
count one `count()`; the Dashboard shows how many members and employees at the branch lack anything needed, each a
link to the list (one `count()` each: the counts per detail are the page's). Records made before these fields existed
are filled in once per place, by whichever comes first: the first visit to either page or the Dashboard asks for it
before reading (`records-index`, for those who may see the branch's members or employees; asked once a session, the
Dashboard and both pages sharing the ask), and the morning job `birthdayWishes` fills in every branch and head office
where Birthdays or Records missing details is on, before its wishes (`fillInOlderRecords`; at most 4 minutes a
morning, the rest the next). Which places are done is kept in `orgs/{o}/config/detailsIndex`; a place where a write
failed (other than a record changed meanwhile, which already has fresh facts) is not marked, so it is filled in again
next time. A page reads again only when something changed.

## Transfers

See [CIRCULATION.md §Transfers](CIRCULATION.md#transfers).

## Staff dashboard

The Dashboard (`admin/dashboard/Dashboard.tsx`) answers "what do I need to do
now?". Each part shows only when the person may see it:

- **Needs attention:** inspections, books to put back on the shelf (new or returned, for staff who look after
  copies; opens _Shelve books_), incoming transfers, deposit approvals, memberships to renew in the next 15 days,
  and the HR items (documents, corrections, leave, payroll runs, last month's attendance). Each links to its page.
- **Today at the branch:** issued, exchanges, holds ready, members waiting, awaiting inspection, not on a shelf,
  incoming transfers.
- **Members at the branch:** active, renewal due, expired and all. Each opens the member list with that filter
  (`/ops/members?renewal=DUE`).
- **Catalogue** (catalogue owners): titles, and titles added this month.
- **Organization:** branches, and staff with access.

Figures are count queries (one read per 1,000 documents). "Nothing needs your attention" appears only once
everything has loaded; if a part fails, a note says the list may be incomplete, with a retry.

## Member app (self-service)

> Since 2026-11-10 these pages are the **member area on the website** (`storymaze.in/account`, docs/SITE.md);
> the staff app no longer shows them and sends members there.

Members sign in with the email the branch recorded on their membership (verified: Google sign-in, or the
verification link for email/password accounts). On the first visit `me-overview` links every unclaimed member record
with that email to the account (`members.accountHolderUid`, audited; matched case-insensitively via `emailLower`).
When staff change a linked member's email (`members-update`, audited with the email before and after), the link
is cleared unless the linked account signs in with the new email; the account that does is linked on its next visit.
A guardian's account also sees the children whose `guardian.memberId` is theirs, with a switcher between them.

**Self sign-up.** Anyone signed in with a verified email but no membership sees **Become a member** (on every member
page, including Membership): they pick the library and branch (`me-joinOptions` lists active branches of active
organizations), enter name, date of birth and mobile, and `me-join` creates their member record at that branch
(numbered with the branch's member pattern, `accountHolderUid` = them, email = their sign-in email, `source: SELF`,
audited as `member.selfRegister`). They then choose a plan and billing option and pay online or at the branch, as
below. Rules: adults only (a child is added by a parent); one own membership per organization; an email the branch
already registered is linked instead (reload); the mobile number must not belong to another member. Sign-up takes
10 tries per account per hour and 300 per library per hour from everyone with a verified email together (refused
tries count too: the answers say whether a number is registered), then "Too many tries" until the hour turns
(docs/API.md, Limits).
**Add a child** (Membership page, own adult membership): `me-addChild` creates the child's record at the same branch
with the member as guardian; the child appears in the switcher with their plans to buy. Up to 8 children per
account, across every library it belongs to and including those the branch registered (closed ones don't count);
more are registered at the branch.

- **Home**: plan, renewal date, books with them (of the plan limit), deposit; prompts for an unpaid plan, a held
  reservation ready to collect, or a plan ending within 15 days.
- **Explore**: the catalogue (their age group for children), availability per branch of their library, Reserve /
  Join the queue (`me-reserve`, same rules as the desk: active plan, plan limit, one per title).
- **My Books**: borrowed now, reservations (cancel with `me-cancelReservation`), returned books and past reservations.
- **Membership**: current plan; choose a plan or renew (`me-subscribe`, same rules as the counter incl. the renewal
  window); an unpaid plan shows the amount (fee + deposit top-up) with **Pay online** (Razorpay payment page via
  `me-pay` when the branch has online payments on; activated by the webhook, or `me-checkPayment` on return) or
  "pay at the branch", and can be cancelled (`me-cancelPending`); payments, subscription history, deposit ledger.
- **Profile**: membership details and branch contact; changes go through the branch.

All `me-*` actions run on the `members` router and check ownership (account holder, or the guardian's account
holder) instead of staff permissions; members never read other members' data.

### Member ID card

Every member has a credit-card-size ID card (85.6 × 54 mm): library and branch, name, member code, guardian (children),
plan valid-until date, branch phone, and a **QR code of the member code**. At the desk, scanning it into **Find member**
(USB scanner or the camera button) opens the member, like typing the code. The desk opens in that field and comes back
to it after each member, so a visit is: scan the card, scan the books, press Enter (see [CIRCULATION.md](CIRCULATION.md),
_The desk_).
The band at the top is in the organization's look when it has one (Master Control → Branding: its colour, logo and
short name, with text dark or white, whichever reads on the colour; docs/CONFIGURATION.md §Branding), otherwise
StoryMaze's own. The card saved on a member's phone for offline use keeps the same look.

- Staff: member page → **More → Library ID card** → Print (only the card prints, at real size) or Download (PNG, 300 dpi).
- Many at once: Members → tick the members (or none, for everyone listed) → **Bulk actions → ID cards (PDF)**: one A4
  PDF, ten cards a page with lines to cut along, at most 100 a file (§Members, Bulk actions; D48). Staff have a card
  too, with their employee ID and job (HRMS.md §5).
- Members: Profile → **Library ID card** (also linked from Home) → Download to their phone, or Print.
