import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'albums',
  title: 'Event photos',
  summary: 'Share photos of the branch’s events with its members: make an album, add and tag the photos, check who said no to photos, then publish it to the branch or to chosen plans.',
  where: 'Operations → Event photos; a member’s page',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN'],
  routes: [paths.adminAlbums],
  module: 'albums',
  tasks: [
    {
      title: 'Make an album and add photos',
      steps: [
        'Open Operations → Event photos and press "New album". Give it a title, the day of the event and a line about it.',
        'On the album, press "Add photos" and choose the photos. Each is made smaller on your device before it is sent, so large phone photos are fine.',
        'An album holds up to 300 photos. Photos are added, tagged and removed only while the album is not published.',
      ],
    },
    {
      title: 'Tag members and respect their answer about photos',
      steps: [
        'Open a photo, find the members in it and tag them. Add a caption if you like.',
        'A member who (or whose parent) said no to photos shows "Said no to photos". Remove that photo, or untag them and make sure they can’t be recognised.',
        'To record what a member told you, open their page: under "Event photos" press "Record “no photos”" (or "photos are fine").',
      ],
    },
    {
      title: 'Publish, take back or delete',
      steps: [
        'Press "Publish to members" (Senior Librarians and Branch Owners). StoryMaze lists anyone tagged who said no; tick that you have their permission to go on.',
        'Choose plans to show it only to members on them, or none for every member of the branch.',
        '"Take back from members" hides it again so photos can change. "Delete album" removes it and every photo for good, with a reason.',
      ],
    },
  ],
  flows: [
    flow(
      'An event album',
      start('Album made after the event', WHO.counter),
      step('Photos added and members tagged', WHO.counter),
      ask('Anyone tagged said no to photos?', { label: 'Yes', text: 'Remove their photos, or confirm you have their permission', to: 'consent' }, { yes: 'No' }),
      step('Published to the branch (or chosen plans)', WHO.managers, 'consent'),
      step('Members see it in their account, signed in', WHO.member),
      end('Archived after the organisation’s months: small copies stay'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to see every branch\'s albums, each with its branch. To make one, choose its branch first.',
    'Photos are never public: a member sees them only signed in, for a few hours after opening the album.',
    'Old albums are archived each night once they pass the organisation’s months (on the Event photos page; 12 unless changed): the full-size photos go, the small copies stay.',
    'Event photos are switched on in Master Control → Modules; they start off.',
  ],
};
