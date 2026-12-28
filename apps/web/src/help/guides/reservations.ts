import { paths } from '../../paths';
import { ask, COUNTER, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'reservations',
  title: 'Reservations',
  summary: 'Hold a title for a member. A copy on the shelf is set aside for pickup at once; otherwise the member joins the waiting list and gets the next copy that comes back.',
  where: 'Circulation → Reservations',
  roles: COUNTER,
  routes: [paths.adminReservations],
  module: 'reservations',
  tasks: [
    {
      title: 'Reserve a title for a member',
      steps: [
        'Use "Reserve a title" at the desk or on the member\'s page, or start from the Reservations page (member first, then the title). On a book\'s page, use "Reserve for a member".',
        'Pick the title. The dialog says whether a copy is on the shelf here (it will be held) or not (the member joins the waiting list), and which other branches have it.',
        'Reserve. The dialog stays open: pick another title, or press Done.',
      ],
    },
    {
      title: 'Hand over a held book',
      steps: [
        'Open Reservations, tab "Ready for pickup". Each row shows how long the copy is held.',
        'Press "Hand over" on the member\'s row. The desk opens with the member chosen.',
        'Add the held book (the "Add" button on the member\'s card, or scan it) and issue it as usual.',
      ],
    },
    {
      title: 'Work the waiting list',
      steps: [
        'Open the "Waiting" tab. Beside each title, StoryMaze shows another branch that has it on its shelf.',
        'Ask that branch for a transfer if the member should not wait. The queue order stays as it is.',
        'Use "Cancel reservation" when a member no longer wants the book. A held copy then passes to the next member waiting.',
      ],
    },
  ],
  flows: [
    flow(
      'From reservation to pickup',
      start('Member asks for a title', WHO.member),
      step('Reserve a title', WHO.counter),
      ask('A copy on the shelf here?', { label: 'No', text: 'The member waits; the next copy returned, received or repaired here goes to the longest waiting member', to: 'held' }),
      step('A copy is held for pickup and the member is told', WHO.stories, 'held'),
      ask('Collected before the hold ends?', { label: 'No', text: 'The copy passes to the next member waiting, or back to the shelf' }),
      step('Hand over at the desk', WHO.counter),
      end('Book issued to the member'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to see every branch\'s reservations, each with its branch. To place a reservation, choose its branch first.',
    'A member can have one open reservation per title.',
    "Held and waiting reservations count towards the books the member's plan allows at a time.",
    "A copy is held for 48 hours unless Library rules (or the branch's own setting) say otherwise.",
    "Reserving needs a plan in force and an active membership, at the member's home branch.",
    'Members can also reserve from their own account on the website.',
  ],
};
