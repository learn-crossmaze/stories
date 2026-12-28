// Event photo albums: making an album at a branch, its photos and who is in them, members' answers about photos,
// publishing to members, and archiving old albums (docs/ALBUMS.md).
import type { AlbumStatus } from '../data/albums';

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const al = {
  nav: 'Event photos',
  intro:
    'Photo albums of the branch’s events. Add the photos, tag the members in them, then publish the album: members of the branch see it in their account. Nobody sees the photos without signing in.',
  status: { DRAFT: 'Not published', PUBLISHED: 'Published', ARCHIVED: 'Archived' } satisfies Record<AlbumStatus, string>,
  listLabel: 'Albums',
  empty: 'No albums yet',
  emptyHint: 'Make one with “New album” after an event: a title, the day and a few words about it.',
  newAlbum: 'New album',
  editAlbum: 'Change details',
  open: (title: string) => `Open ${title}`,
  photos: (count: number) => n(count, 'photo', 'photos'),
  colAlbum: 'Album',
  colDate: 'Event day',
  colPhotos: 'Photos',
  colStatus: 'Status',

  // ---- the album form
  newTitle: 'New album',
  editTitle: 'Album details',
  title: 'Title',
  titleHint: 'What the event was, as members know it: “Summer story week”.',
  titleError: 'Give the album a title of at least 3 letters.',
  eventDate: 'Event day',
  eventDateError: 'Choose the day of the event.',
  description: 'About the event',
  descriptionHint: 'A line or two members will read above the photos (optional).',
  save: 'Save',
  create: 'Make album',

  // ---- the album page
  back: 'All albums',
  notFound: 'This album isn’t there any more.',
  addPhotos: 'Add photos',
  addPhotosHint: 'JPEG, PNG or WebP. Each photo is made smaller on this device before it is sent.',
  adding: (done: number, total: number) => `Adding photos: ${done} of ${total}…`,
  added: (count: number) => `${n(count, 'photo', 'photos')} added.`,
  addFailed: (name: string, why: string) => `${name} wasn’t added: ${why}`,
  full: (max: number) => `An album holds up to ${max} photos.`,
  noPhotos: 'No photos yet',
  noPhotosHint: 'Add the event’s photos with “Add photos”.',
  noPhotosView: 'Photos are added while the album is not published.',
  photoAlt: (album: string, i: number) => `${album}, photo ${i}`,
  draftOnly: 'Photos are added, tagged and removed while the album is not published. Take it back from members to change it.',
  archivedNote: 'This album is archived: its full-size photos were removed to save space; the small copies stay.',
  passNote: 'The photos open for you for a few hours. Open the album again later to see them.',

  // ---- a photo
  photoTitle: (i: number) => `Photo ${i}`,
  // The photo tile in the album: its number, then what it shows (caption, warning badge), in the order seen.
  photoTile: (i: number, shown: string[]) => [`Photo ${i}`, ...shown].join(', '),
  caption: 'Caption',
  captionHint: 'A few words members see under the photo (optional).',
  tagged: 'Members in this photo',
  taggedHint: 'Members of this branch. Members never see who else is tagged; a member sees the photos they are in.',
  tagFind: 'Find a member to tag',
  tagNone: 'Nobody tagged yet.',
  tagRemove: (name: string) => `Untag ${name}`,
  tagAdd: (name: string, code: string) => `Tag ${name} ${code}`,
  saidNoBadge: 'Said no to photos',
  saidNoWarning: (names: string) => `${names} said no to photos. Remove this photo, or untag them and make sure they can’t be recognised.`,
  removePhoto: 'Remove photo',
  removePhotoTitle: 'Remove this photo?',
  removePhotoBody: 'The photo and its small copy are deleted.',
  savePhoto: 'Save photo',

  // ---- the consent check and publishing
  publish: 'Publish to members',
  publishTitle: 'Publish this album',
  publishIntro: 'Members of the branch see it in their account (Event photos). Choose plans to show it only to members on them.',
  publishPlans: 'Only members on these plans',
  publishPlansHint: 'Leave none chosen for every member of the branch.',
  consentChecking: 'Checking members’ answers about photos…',
  consentNone: 'No one tagged in this album said no to photos.',
  consentTagged: (count: number) => `${n(count, 'member', 'members')} tagged in this album said no to photos:`,
  consentPhotos: (count: number) => n(count, 'photo', 'photos'),
  consentBranch: (count: number) => `${n(count, 'member', 'members')} of the branch said no to photos. Look through the photos for anyone not tagged too.`,
  consentConfirm: 'I have their permission for this album (or they can’t be recognised in it)',
  consentConfirmNeeded: 'Tick this to publish with these members in it, or remove their photos first.',
  publishDone: 'Published. Members of the branch can see it now.',
  unpublish: 'Take back from members',
  unpublishTitle: 'Take this album back?',
  unpublishBody: 'Members no longer see it. It goes back to not published, so photos can be changed, then it can be published again.',
  deleteAlbum: 'Delete album',
  deleteTitle: 'Delete this album?',
  deleteBody: 'The album and every photo in it are deleted for good.',

  // ---- a member's answer (member page)
  consentLabel: 'Event photos',
  consentYes: 'Can appear in event photos',
  consentNo: 'Said no to event photos',
  consentSetNo: 'Record “no photos”',
  consentSetYes: 'Record “photos are fine”',
  consentRecordTitle: (yes: boolean) => (yes ? 'Photos are fine' : 'No photos'),
  consentRecordBody: (yes: boolean) =>
    yes
      ? 'Record that this member (or their parent) agreed to appear in the branch’s event photos.'
      : 'Record that this member (or their parent) does not want to appear in event photos. Staff are warned when they tag or publish photos of them.',
  consentReason: 'How they told you (optional)',
  consentReasonHint: 'At the counter, by phone, on a form.',

  // ---- settings
  settingsTitle: 'Archiving old albums',
  settingsIntro: 'To save space, albums are archived a number of months after their event: the full-size photos are deleted, the small copies stay.',
  archiveMonths: 'Archive albums this many months after the event',
  archiveMonthsHint: (standard: number) => `0 never archives them. The standard is ${standard}.`,
  archiveMonthsError: 'Enter a whole number of months from 0 to 120.',
  settingsSaved: 'Saved.',
  saveSettings: 'Save',
} as const;

/** The member area's event photos. */
export const alm = {
  title: 'Event photos',
  intro: 'Photos from your branch’s events. They open only for you while you are signed in.',
  none: 'No albums yet',
  noneHint: 'When the branch shares photos of an event, they show here.',
  open: (title: string) => `Open ${title}`,
  back: 'All albums',
  photos: (count: number) => `${count} ${count === 1 ? 'photo' : 'photos'}`,
  you: 'You’re in this photo',
  youOnly: 'Only photos I’m in',
  openFull: (i: number) => `Open photo ${i} full size`,
  close: 'Close',
  full: (title: string, i: number) => `${title}, photo ${i}`,
  consentTitle: 'Photos of you',
  consentYes: 'You may appear in the branch’s event photos.',
  consentNo: 'You said no to appearing in event photos. Staff are warned before they share a photo you are tagged in.',
  consentYesChild: (name: string) => `${name} may appear in the branch’s event photos.`,
  consentNoChild: (name: string) => `You said no to ${name} appearing in event photos.`,
  sayNo: 'Say no to photos',
  sayYes: 'Photos are fine',
  saved: 'Saved.',
} as const;
