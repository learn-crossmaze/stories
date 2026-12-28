import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'scanners',
  title: 'Scanner phones and USB scanners',
  summary:
    "Any phone can be the branch's scanner: pair it once with a QR code and it opens the Scan screen, where a member's card opens the member (issue, take back, renew) and a book's label shows where the copy is (take it back, shelve it, receive it from a transfer). The desks' USB and Bluetooth scanners are listed with their desk and asset, and tested in a minute.",
  where: 'Circulation → Scan; Organisation → Devices → Scanner phones and USB scanners',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN'],
  routes: [paths.adminScan],
  module: 'scanners',
  tasks: [
    {
      title: 'Set up a scanner phone',
      steps: [
        'Open Organisation → Devices → Scanner phones and choose the branch at the top.',
        'Give the phone a name (like "Counter phone"), choose who uses it (or anyone at the branch) and press "Set up a phone".',
        'On the phone, scan the QR code with its camera or open the link. The link works once, for 30 minutes.',
        'Sign in on the phone as yourself (or the person it is for). The phone pairs and opens the Scan screen. Add it to the home screen from the browser menu so it opens like an app.',
        'Only someone who issues, takes back, shelves or receives books at the branch can use a scanner phone, or be given one.',
      ],
    },
    {
      title: 'Scan with the phone',
      steps: [
        'Open Circulation → Scan on the paired phone. Scan with the camera, or type the code and press Enter.',
        "A member's card opens the member, as at the Circulation desk: issue books, take them back, renew the plan.",
        'A book\'s label shows the book, its state and its shelf. On loan: "Take back". Available: choose a shelf and "Shelve". On its way here from another branch: "Receive".',
        'Each of these is done as you, with your own rights: what you may not do at the desk, you may not do from the phone either.',
      ],
    },
    {
      title: 'Look after scanner phones',
      steps: [
        'The list shows each phone, who uses it and who used it last, and when.',
        'Its More menu changes its name or who uses it, pairs it again (a new phone, or the same phone after its browser was cleared), or switches it off.',
        "Lost phone? Switch it off and say why: its Scan screen stops within a few minutes. Then change that person's password or take away their access, which stops it at once, because the phone may still be signed in to StoryMaze.",
        'A phone switched off can be deleted; who used it stays in the activity log.',
      ],
    },
    {
      title: 'List the desks’ USB and Bluetooth scanners',
      steps: [
        'Open Organisation → Devices → USB scanners and press "Add a scanner".',
        "Give it a name, say whether it is USB or Bluetooth and which desk it is at, and pick it from the branch's asset register (add it under Assets first, as a scanner).",
        'Its More menu edits or removes it.',
      ],
    },
    {
      title: 'Test a scanner',
      steps: [
        'On the computer the scanner is plugged into, open Organisation → Devices → USB scanners and click into the box under "Test a scanner".',
        'Scan the QR code on the screen, then a member card and a book label. The box shows what the scanner typed, how fast, and whether it ended with Enter.',
        'Only the QR code on the screen (or a staff card) shows that the scanner reads QR codes: a member number or a copy code can also be a barcode, so the screen says it can’t tell from those.',
        'If nothing appears for a QR code, the scanner reads only barcodes (a 1-D laser scanner): it will not read StoryMaze cards and labels.',
        'Choose the scanner and note the result, so the list shows it.',
      ],
    },
  ],
  flows: [
    flow(
      'A scan on the phone',
      start('Someone scans a code on the Scan screen', WHO.counter),
      step('A member card? The member opens, as at the desk', WHO.stories),
      step('A label of a copy here? Its shelf, then take it back or shelve it', WHO.stories),
      step('A copy at another branch? Where it is; receive it if it is coming here', WHO.stories),
      end('Done: ready for the next scan', 'done'),
    ),
  ],
  tips: [
    'Pairing never replaces signing in: the phone only says which phone it is, so the list shows who used it and a manager can switch it off. The kiosk is different because it only records attendance.',
    'Member cards, staff cards and book labels are QR codes, so a desk scanner must be a 2-D imager; a 1-D laser scanner reads only barcodes.',
    'Staff cards printed from 22 December 2026 start "STORYMAZE-STAFF:"; cards printed before start "STORIES-STAFF:". Kiosks and scanners take both, so no card needs printing again.',
    "A staff card scanned on the Scan screen says whose it is and whether it still works (a replaced, cancelled or leaver's card says so); staff check in at the kiosk.",
    'Scanner phones and USB scanners are switched on per organisation or branch by a Super Admin (Master Control → Modules).',
  ],
};
