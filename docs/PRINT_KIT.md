# StoryMaze — Print & brand kit

A gallery of **print-ready files**: posters, standees, shelf signs, bookmarks, membership and ID cards, social media
templates, logos and the rest. Each item carries its print details (size, material, colours, finish, notes), its
**versions**, a **preview** of its first page, and, beside the print file, the designer's **CorelDRAW (.cdr)** and
**Illustrator (.ai)** files. Branch managers browse it, search it, filter it by category and **download** what
they need. Some items are **filled in** with a branch's name, address, phone and a QR code to the website or the
branch's join page, with the organisation's logo and colour, as a PDF made on the server. New files are announced
and every download and fill is counted (D84).

There are two kits. **Head office's kit** is seen by every organisation. Each organisation can also keep **its own
items**: one branch's (its opening hours sign), seen only at that branch, or the whole organisation's, seen at all
its branches (D160).

- Server: `functions/src/printkit/`:
  - `model.ts`: items, versions, the two kits, who keeps each kit and who may take from it, rows for the screen.
  - `items.ts`: list, save, announce, archive, bring back, versions and use, download.
  - `uploads.ts`: upload slots, checking an uploaded file, adding a version or a designer's file.
  - `thumbs.ts`: the preview of a file's first page.
  - `fill.ts`: filling a PDF in.
  - `index.ts`.
  - Elsewhere: the QR code is `functions/src/core/qr.ts`, the machine `functions/src/machines/printkit.ts`, the
    category list `printKit.categories` in `functions/src/core/control.ts`.
- Web:
  - `apps/web/src/admin/printkit/PrintKitPage.tsx` (Operations → Print & brand kit, `/ops/brand-kit`; the old
    `/ops/print-kit` address takes you there).
  - `apps/web/src/data/printkit.ts` and `apps/web/src/data/storage.ts` (resumable uploads, reading a file with a
    pass).
  - `apps/web/src/strings/printkit.ts`.
  - The categories are on Settings → Master Control → Print & brand kit categories (`/admin/settings/print-kit`).
- Help: the "Print & brand kit" guide (`apps/web/src/help/guides/print-kit.ts`).

## 1. The module and who uses it

The module is `printkit` (Off on live until switched on). It is a **head office module** (`headOffice`): head
office's switch decides it for every organisation, as it does for the website (docs/MODULE_SWITCHES.md).

| Permission        | Who                                                                                        | What                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `printkit.use`    | Branch Owner, Senior Librarian                                                             | Browse the kit, download items, fill items in for their branch                                                      |
| `printkit.manage` | Branch Owner, Website Editor of head office, for all branches (`orgWide`, `corporateOnly`) | Keep head office's kit: items, versions, designer's files, archiving, what each organisation took                   |
| `printkit.own`    | Branch Owner, Senior Librarian                                                             | Keep their organisation's own items: a branch's with the right at that branch, the organisation's with all branches |

Head office's kit is one platform collection (`printKitItems`), like the shared catalogue. Only those who keep it
change it (`actor.canCatalog`), and its changes go in the platform audit log. An organisation's own items are in
`orgs/{o}/printKitItems`; every right is checked at the item's branch (all branches for an item of the whole
organisation), and their changes go in the organisation's audit log. The audit entries are `printkit.create`,
`.update`, `.addVersion`, `.addSource`, `.archive` and `.restore`; their details need `printkit.use` (D22).

Who sees an item:

| Item                  | Seen by                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| Head office's         | Everyone with `printkit.use` in any organisation, and head office's keepers                                  |
| An organisation's own | That organisation's people with `printkit.use` at any branch, and those with `printkit.own` for all branches |
| A branch's own        | That organisation's people with `printkit.use` or `printkit.own` at that branch                              |

Nobody outside the organisation sees its own items: not head office's keepers, nor a Super Admin listing another
organisation. Rights to own items come from a membership of the organisation alone (`model.ts` `ownRights`), so a
Super Admin who is not on its staff can't list, download, fill in or change them. Items with no file yet, and archived
items, are shown only to their keepers.

## 2. Items, details and categories

An item has:

- a title and a category;
- its size as printed (up to 80 characters), and its material, colours and finish (up to 120 each), in words;
- notes (up to 1,000 characters);
- whether branches **fill it in**: then where their details go (across the top or the bottom) and what the QR code
  opens (the join page, the website, or nothing).

Its status is **Active** or **Archived** ([moves](STATE_MACHINES.md#print-kit-item-printitem)); archiving and bringing
back take a reason. A branch's own item stays that branch's: its branch can't be changed.

**Categories** are a list in Master Control (`printKit.categories`). The standard ones are posters, standees,
visiting cards, ID cards, social media, logos, bookmarks, shelf signs, signage, membership cards, certificates,
banners, stationery, tote bags, merchandise and other. Each can be switched off, and an organisation can add up to
30 of its own. Head office's kit uses head office's list; an organisation's own items use its own. A category
switched off is no longer offered, but items already filed under it keep it. The name shown is kept on the item
(`categoryLabel`).

## 3. Files: uploaded straight to Storage

Each file added makes a new **version** (`…/printKitItems/{id}/versions/{versionId}`; 50 at most), and the newest is
the item's current one. A version has:

- **the print file**: a PDF, PNG or JPEG. An item branches fill in takes only a PDF of 7 MB at most that opens.
- the designer's files, if any: a **CorelDRAW (.cdr)** and an **Illustrator (.ai)** file. They can also be added to a
  version later, once each (`printkit-addSource`).

Each file may be up to **30 MB**. The browser sends it straight to Storage, resumably (a dropped connection carries
on where it stopped), never through a function:

1. `printkit-startUpload` checks the keeper, the item, each file's kind, size and name, and opens a **slot** for each
   (`printKitFiles/{slotId}`). A slot names who may upload, the one file name, its exact size and type, and lasts 2
   hours.
2. The browser uploads to `printkit-files/{slotId}/print.pdf` (or `source.cdr`, `source.ai`). `storage.rules` takes
   the file only from the slot's person, while the slot is open and unexpired, with exactly that name, size (30 MB at
   most) and type, and only once. Nobody can change or delete it afterwards.
3. `printkit-addVersion` checks each file before recording it: that it is there, of the slot's size, and that its
   first bytes are what the slot says (a PDF starts `%PDF-`; a CorelDRAW file is a RIFF CDR or zip file; an
   Illustrator file is a PDF or PostScript file). Every PDF print file of 7 MB at most is opened with pdf-lib, and the
   version records whether it can be filled in (`fillable`); an item branches fill in must have one that can. Then,
   in one transaction, the slots are marked kept and the version is recorded and audited. The download token Storage
   gave the upload is taken away (§4).

A slot that was never used is deleted by Firestore's TTL a week after it ends. Its file, if any, has no record and
shows in Leftover files. Earlier files (before 2026-12-24) stay at `printkit/{itemId}/…` and are still downloaded.

After the commit (D24):

- everyone who sees the item is told (_New in the print & brand kit_, `printkit_new`, in the app; keyed by the
  request), except the person who added it;
- the **preview** is made: the first page of the PDF (or the picture), drawn on white at most 640 pixels a side as a
  WebP (pdf.js and @napi-rs/canvas, `thumbs.ts`), kept at `printkit-thumbs/{slotId}/preview.webp` and recorded on the
  slot, the version and the item. It is safe to repeat. A file that can't be drawn gets no preview (the gallery
  says so); a Storage failure is tried again by the after-commit retries. The preview is drawn inside `api`, which
  serves other calls at the same time, so it is kept small: a PNG or JPEG larger than 25 million pixels (read from its
  header, before anything is decoded; an A3 page at 300 dpi is 17.4 million) gets no preview, pdf.js skips pictures
  in a PDF above the same size, one preview is drawn at a time per instance, and each try is counted on the slot
  first (`thumbTries`), so a file whose drawing ended the instance twice is given up (`thumbFailed`). pdf.js 6 turns
  nothing in a file into code, and XFA forms are left off.

An item is marked _New_ for 30 days after a version is added.

## 4. The gallery

- **Searching** finds items by title, category, size, material, colours, finish and notes.
- **Category chips** show how many items each category has. _Archived items_ shows archived items, for keepers.
- Each **card** shows the preview, the version and which files it has (PDF, CDR, AI).
- The **detail window** shows the preview, details and notes, and buttons:
  - for everyone who sees the item: download each file, and fill it in for a branch they work at;
  - for keepers: upload a new version, change details, archive or bring back, earlier versions (and add a
    designer's file to one), and, for head office's items, what each organisation took.
  - The window has its own address (`?item={id}`, and `&kit=own` for an organisation's own item), which is the link
    in the notice.

Previews are shown through Storage download addresses with a token, given only in the list rows of those who see the
item. Files themselves are read with a **pass**: `printkit-download` checks the person and the item, counts the
download, and writes `printKitPasses/{uid}_{slotId}` for 10 minutes. The browser then reads the file from Storage;
`storage.rules` reads the pass first. Files from before 2026-12-24 still come back in the answer.

A kit file never keeps an address that works without a pass. Firebase Storage gives a file a download token when a
browser uploads it, and makes one when someone allowed to read it asks for its address (`getDownloadURL`); an address
with a token opens the file for anyone, for good. So the token is taken away when `printkit-addVersion` (or
`-addSource`) records the file, and the maintenance job, every 15 minutes, takes away the tokens of each file whose
pass has run out and deletes the pass (`passes.ts` `closePasses`; a pass renewed meanwhile is kept). An address
someone took while they held a pass stops working within about a quarter of an hour of the pass ending.

Branches download the current version; earlier versions only keepers.

## 5. Filling an item in

`printkit-fill` (with `printkit.use` at the branch; for a branch's own item, only that branch; for an own item, by a
membership of the organisation) draws a band on every
page of the current PDF, about a sixth of the page high, in the organisation's colour. The band has:

- the organisation's logo;
- the branch's name, address and phone, shrunk to fit, and cut with "..." if still too long (Latin-1 only,
  `core/pdfText.ts`);
- a QR code, drawn as squares so it stays sharp at any size.

The join page is `{site}/account/sign-in?create=1&next=/membership?org={orgId}&branch={branchId}`, and the website
is `STORIES_SITE_URL`. Nothing is stored: the PDF is made for each request.

## 6. Counting

Each download and fill adds one to the item (`downloads`, `fills`). For head office's items it also adds one to the
organisation's own count (`orgs/{o}/printKitUse/{itemId}`) when the person takes it as that organisation's staff
(`printkit.use` there). Head office's keepers looking at the kit for another organisation, and Super Admins, count
for the item only, so no organisation's count changes from outside it. Head office sees, per item, how much each
organisation took ("Versions and use"). An organisation's own item counts only on itself.

## 7. Data and actions

Collections are listed in docs/DATABASE.md, all function-only:

- `printKitItems`, `printKitItems/{id}/versions`;
- `orgs/{o}/printKitItems`, `orgs/{o}/printKitItems/{id}/versions`, `orgs/{o}/printKitUse`;
- `printKitFiles`, `printKitPasses`.

Files are in the file register as `printKitUpload`, `printKitThumb` and, for earlier files, `printKitFile`.

Actions (admin router): `printkit-list`, `printkit-save`, `printkit-startUpload`, `printkit-addVersion`,
`printkit-addSource`, `printkit-archive`, `printkit-restore`, `printkit-versions`, `printkit-download`,
`printkit-fill`. Every action but `-list` takes `kit` (`HEAD_OFFICE`, the default, or `OWN`); `orgId` is the
organisation the person works in, which for an own item is the item's organisation.
