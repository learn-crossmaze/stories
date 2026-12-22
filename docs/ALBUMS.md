# StoryMaze — Event photo albums

Photo albums of a branch's events, shared with its members. Staff make an album, add the photos (made smaller in the
browser), tag the members in them and **publish** it to every member of the branch or to members on chosen plans.
Members see published albums in the member area. A member (or the parent who holds a child's membership) can **say
no to photos**: staff are warned when they tag such a member and before they publish (D76). Photos are never public:
each is read from Cloud Storage as the person signed in, with a short **pass** the server gives when they open the
album (D77). Albums older than the organization's setting are **archived** each night to save space.

- Server: `functions/src/albums/` — `model.ts` (the album and photo records, limits, the audience rule),
  `albums.ts` (list, open, make and change, the consent check, publish, take back, delete, settings), `photos.ts`
  (add, caption and tags, remove), `member.ts` (the member's albums, an album, the member's answer and the one staff
  record), `passes.ts` (passes to an album's files), `job.ts` (archiving, clearing lapsed passes), `index.ts`.
  The state machine is `functions/src/machines/albums.ts` (docs/STATE_MACHINES.md).
- Web: `apps/web/src/admin/albums/` (the list, the album page with its uploader, tag dialog and publish check),
  `apps/web/src/admin/members/MemberPhotoConsent.tsx` (the answer on a member's page), `apps/web/src/member/Photos.tsx`
  (the member area), `apps/web/src/shared/PrivateImage.tsx` (reading a photo as the person signed in),
  `apps/web/src/data/albums.ts`.
- Help: the "Event photos" guide (`apps/web/src/help/guides/albums.ts`).

## 1. The module and who uses it

The module is `albums` (Master control → Modules; Off on live until switched on, docs/MODULE_SWITCHES.md). Off at a
branch, its pages and the member area's Event photos are hidden there and the server refuses its actions.

| Permission       | Who                                       | What                                                                       |
| ---------------- | ----------------------------------------- | -------------------------------------------------------------------------- |
| `albums.view`    | Branch Owner, Senior Librarian, Librarian | See the branch's albums and photos                                         |
| `albums.manage`  | Branch Owner, Senior Librarian, Librarian | Make albums, add, tag and remove photos, record a member's answer          |
| `albums.publish` | Branch Owner, Senior Librarian            | Publish, take back and delete albums; at every branch, the archive setting |

## 2. Albums and photos

An album belongs to a branch: a title, the event's day, a few words, and its photos (up to 300). It is **Not
published** (`DRAFT`), **Published** or **Archived**. Photos are added, tagged and removed only while it is not
published; taking it back from members returns it to not published.

Each photo is sent twice by the browser: at most 1600 pixels a side and a small copy of 480 (JPEG), each checked for
size on the server, and stored under a new random name through the file register (`albumPhoto`, `albumThumb` in
`core/files.ts`). The files are stored before the transaction and deleted if the change does not commit. Up to 30
members can be tagged on a photo, all of the album's branch.

Deleting an album (with a reason) deletes its records in one transaction and its files just after.

## 3. Members' answers about photos (D76)

`members/{id}.photosAllowed` is `false` once the member, or the parent whose account holds a child's membership, says
no in the member area (Event photos → Photos of you), or staff record what they were told on the member's page. Absent
means yes. Each change is audited (`member.photoConsent`).

- Tagging a member who said no shows "Said no to photos" on the tag and the photo.
- Publishing first runs the **consent check** (`albums-consent`): the tagged members who said no and how many of
  their photos are in the album, and how many members of the branch said no (for faces nobody tagged). With anyone
  tagged who said no, publishing is refused (`NO_PHOTO_CONSENT`) unless the publisher ticks that they have permission
  for this album (`confirmNoConsent`), which the audit entry keeps.
- A member never sees who else is tagged; the member area marks the photos the member is in.

## 4. Who sees the photos (D77)

A published album reaches the members whose home branch is the album's and whose current plan is one of its plans
(none chosen: every member of the branch); closed members see none. Staff see albums with `albums.view` at the
branch.

The files have no download token and no public address. Opening an album (`albums-get`, `me-album`) gives the caller a
**pass** — `orgs/{orgId}/albumPasses/{uid}_{albumId}` with `expiresAt` 3 hours ahead — and `storage.rules` lets a
signed-in person read the album's files only while their pass has not expired. The browser reads each photo with the
Storage SDK as the person (`PrivateImage`), so a copied address does not work for anyone else or after the pass ends.
Taking an album back from members or deleting it ends every pass to it at once (staff get a new one when they reopen
it). A member's pass is written in a transaction that reads the album again, so a member opening it just as it is
taken back is refused, or gets a pass written before the take-back commits, which the take-back's own step then ends:
either way no pass is left.
Storage rules reading Firestore needs the Storage service agent to have Firestore read access (granted when the rules
are first deployed; docs/DEPLOYMENT.md).

## 5. Archiving and the job

The albums job (03:20 India time) archives each album whose event day is more than the organization's months ago
(`config/albums.archiveAfterMonths`, 12 unless changed on the Event photos page by those who publish at every branch;
0 never archives): the full-size photos are deleted, the small copies stay, and the album reads Archived. It also
clears passes that lapsed. Each organization and album runs on its own.

## 6. Data and actions

| Collection                                 | What                                                                                                 |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `orgs/{orgId}/albums/{albumId}`            | branchId, title, eventDate, description, status, planIds, photoCount, cover, publishedAt, archivedAt |
| `orgs/{orgId}/albumPhotos/{photoId}`       | albumId, branchId, path (null once archived), thumbPath, width, height, caption, memberIds           |
| `orgs/{orgId}/albumPasses/{uid}_{albumId}` | uid, albumId, expiresAt (server only; read by `storage.rules`)                                       |
| `orgs/{orgId}/config/albums`               | archiveAfterMonths                                                                                   |
| `members/{id}.photosAllowed`               | false: said no to photos                                                                             |

Actions: `albums-list`, `albums-get`, `albums-save`, `albums-consent`, `albums-publish`, `albums-unpublish`,
`albums-delete`, `albums-settings`, `albums-saveSettings`, `albums-addPhoto`, `albums-updatePhoto`,
`albums-removePhoto`, `albums-setConsent`; members: `me-albums`, `me-album`, `me-photoConsent` (hourly limits,
docs/API.md). Audit: `album.*` (read with `albums.view`), `album.settings`, `member.photoConsent`.
