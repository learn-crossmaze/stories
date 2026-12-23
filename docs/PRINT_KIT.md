# StoryMaze — Print and brand kit

Head office's library of **print-ready files** — posters, standees, visiting and ID card templates, social media
templates, logos — with their categories, sizes as printed and **versions**, for branch managers of every
organization to browse and **download**. Some items are **filled in** with a branch's name, address, phone and a QR
code to the website or the branch's join page, with the organization's logo and colour, as a PDF made on the server.
New files are announced to the branches; every download and fill is counted (D84).

- Server: `functions/src/printkit/` — `model.ts` (items, versions, who keeps the kit and who may take from it),
  `items.ts` (list, save, add a version and announce it, archive, bring back, versions and use, download), `fill.ts`
  (filling a PDF in), `index.ts`. The QR code is `functions/src/core/qr.ts`; the machine is
  `functions/src/machines/printkit.ts`.
- Web: `apps/web/src/admin/printkit/PrintKitPage.tsx`, `apps/web/src/data/printkit.ts`,
  `apps/web/src/strings/printkit.ts`.
- Help: the "Print & brand kit" guide (`apps/web/src/help/guides/print-kit.ts`).

## 1. The module and who uses it

The module is `printkit` (Off on live until switched on), a **head office module** (`headOffice`): head office's
switch decides it for every organization, as for the website (docs/MODULE_SWITCHES.md).

| Permission        | Who                                                                                        | What                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `printkit.use`    | Branch Owner, Senior Librarian                                                             | Browse the kit, download items, fill items in for their branch        |
| `printkit.manage` | Branch Owner, Website Editor of head office, for all branches (`orgWide`, `corporateOnly`) | Keep the kit: items, versions, archiving, what each organization took |

The kit is one platform collection (`printKitItems`), like the shared catalogue: only those who keep it change it
(`actor.canCatalog`), and its changes are in the platform audit log (`printkit.create`, `.update`, `.addVersion`,
`.archive`, `.restore`).

## 2. Items and versions

An item has a title, a category (posters, standees, visiting cards, ID cards, social media, logos, other), its size
as printed in words, a description, and whether branches **fill it in** (then where their details go — across the
top or the bottom — and what the QR code opens: the join page, the website, or none). Its status is **Active** or
**Archived** ([moves](STATE_MACHINES.md#print-kit-item-printitem)); branches never see archived items, nor items with
no file yet.

Each file added is a new **version** (`printKitItems/{id}/versions/{versionId}`; 50 at most), and the newest is the
item's current one. A file is a PDF, PNG or JPEG of 7 MB at most, recognised by its first bytes; an item branches fill
in takes only a PDF that opens. Files are kept privately in Storage (`printkit/{itemId}/{versionId}-{random}.{ext}`,
file register `printKitFile`) and leave only through `printkit-download` and `printkit-fill`. After a version is
added, everyone with `printkit.use` in every active organization is told (_New in the print kit_, `printkit_new`,
in the app; keyed by the request, D24). An item is marked _New_ for 30 days after a version is added.

Branches download the current version; earlier versions only head office.

## 3. Filling an item in

`printkit-fill` (with `printkit.use` at the branch) draws, on every page of the current PDF, a band about a sixth of
the page high in the organization's colour, with its logo, the branch's name, address and phone (shrunk to fit, cut
with "..." if still too long; Latin-1 only, `core/pdfText.ts`) and a QR code drawn as squares so it stays sharp at
any size. The join page is
`{site}/account/sign-in?create=1&next=/membership?org={orgId}&branch={branchId}`, the website `STORIES_SITE_URL`.
Nothing is stored: the PDF is made for each request.

## 4. Counting

Each download and fill adds one to the item (`downloads`, `fills`) and to the organization's own count
(`orgs/{o}/printKitUse/{itemId}`) when the person takes it as that organization's staff (`printkit.use` there):
head office's keepers looking at the kit for another organization, and Super Admins, count for the item only, so no
organization's count changes from outside it. Head office sees, per item, how much each organization took
("Versions and use").

## 5. Data and actions

Collections are in docs/DATABASE.md (`printKitItems`, `printKitItems/{id}/versions`, `orgs/{o}/printKitUse`; all
function-only). Actions (admin router): `printkit-list`, `printkit-save`, `printkit-addVersion`, `printkit-archive`,
`printkit-restore`, `printkit-versions`, `printkit-download`, `printkit-fill`.
