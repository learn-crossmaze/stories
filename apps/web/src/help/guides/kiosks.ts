import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'kiosks',
  title: 'Check-in kiosks',
  summary:
    "A tablet at the branch door where staff check in and out: they scan their staff card at its camera, or tap their name and enter their PIN. You set it up from any computer with a one-time link; nobody signs in on the tablet. It shows only first names and photos, keeps taking card scans when the internet drops, and sleeps outside the branch's hours.",
  where: 'Organisation → Devices → Attendance kiosks',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  // The Devices page has a guide of its own (devices.ts): its tabs belong to two modules (2026-12-22).
  routes: [],
  module: 'kiosk',
  tasks: [
    {
      title: 'Add a kiosk',
      steps: [
        'Open Organisation → Devices and choose the branch at the top.',
        'Under "Add a kiosk", give it a name (like "Front door"), choose what it does at night and press "Set up a tablet".',
        'A QR code and a link appear. On the tablet at the door, scan the QR code with its camera or open the link ("Copy the link" helps you send it). The link works once, for 30 minutes.',
        "Where the branch checks where staff check in, open the link at the branch and let the tablet use its location when asked: a kiosk is paired only inside the branch's check-in area, and keeps sending where it is with each check-in.",
        'The tablet pairs by itself and starts scanning. Lock it to the page (Android: screen pinning; iPad: Guided Access), allow the camera, and keep it on its charger and the Wi-Fi.',
      ],
    },
    {
      title: 'Give staff card codes',
      steps: [
        'Printing an ID card gives a code to anyone at work who has none, so every card printed works at the kiosk (Employees → the person → ID card, or tick people → Bulk actions → ID cards).',
        'Under "Staff cards for the kiosk", "Give codes to N people" gives codes to everyone at once; then print their ID cards again.',
        'A card lost? Press "New code" on that person: the old card stops working at once. Print them a new card.',
      ],
    },
    {
      title: 'Look after a kiosk',
      steps: [
        'Each kiosk shows its state in plain words: "Working · seen 10:05 am", "Quiet since 10:05 am", "Asleep until 7:00 am" or "Waiting to be paired".',
        'A kiosk not heard from for 15 minutes in opening hours is "Quiet", and the branch\'s managers are told once: check its charger and Wi-Fi.',
        'Its More menu renames it, moves it to another branch (nothing to set up again), pairs it again with a new link, or switches it off.',
        "A scan the kiosk kept without internet that StoryMaze could not record later (too old, after a later check-in, a card not known there) is shown on the kiosk's row for a week, and the branch's managers get a notice saying whose and when: put that day right in Staff → Attendance.",
        'Lost, broken or replaced tablet? Switch it off and say why: its key stops working at once. Pair it again to use a tablet again, or delete it once it is off (its check-ins stay in the attendance history).',
      ],
    },
    {
      title: 'Test the camera',
      steps: ['Print the test card on the Devices page and keep it at the branch.', 'Hold it up to a kiosk: it says the camera works and records nothing.'],
    },
    {
      title: 'Take a photo at each card scan',
      steps: [
        'Settings → Master Control → Shifts & holidays → "Checking in and the limits on changes" → "A photo at each kiosk card scan". It is off unless you switch it on; a branch can have its own.',
        'The kiosk then takes a small photo when someone scans their card. Open it from that day in Staff → Attendance ("In photo", "Out photo").',
        'Photos are deleted after 40 days.',
      ],
    },
  ],
  flows: [
    flow(
      'Checking in at the kiosk',
      start('Someone arrives at the door', WHO.employee),
      step('Scans their card at the camera, or taps their name and enters their PIN', WHO.employee),
      step('StoryMaze decides: check in, or check out if already in', WHO.stories),
      step('Leaving before the shift ends? The kiosk asks why when it is online (they may skip it)', WHO.employee),
      end('The kiosk says hello (or goodbye) with the time', 'done'),
    ),
  ],
  tips: [
    'The internet down? Card scans still work, and a kiosk that has opened once with the internet starts without it too: it answers at once from its list of names, keeps each scan signed with its own key and sends it when the internet is back, with the time it was scanned. A PIN needs the internet, and so does the question about leaving early.',
    'A scan sent twice counts once. Scans more than a day old, kept by a kiosk since switched off or paired again, or dated at a time the kiosk was online, are not taken.',
    'Each person sets their own PIN in My attendance; nobody else ever sees it.',
    'Five wrong PINs stop that PIN for 15 minutes; many wrong PINs at one kiosk stop PINs there for the hour.',
    'A second tap within two minutes of checking in is taken as the same tap, not as checking out.',
    'The reason someone gives for leaving early shows on their day in Staff → Attendance.',
    'Someone on a night shift who forgot to check out in the morning is checked in for the new night when they tap that evening; the morning stays a missed check-out for a manager to fix.',
    "If the kiosk says it isn't at its branch, staff check in on their phones while a manager looks at it (is location on? was it moved?).",
    "The kiosk sleeps outside the branch's opening hours (an hour either side) and on holidays, and follows the branch's own calendar; a tap wakes it for 10 minutes.",
    'Someone on a field day at this branch is listed here too.',
    'Check-in kiosks are switched on per organisation or branch by a Super Admin (Settings → Master Control → Modules).',
  ],
};
