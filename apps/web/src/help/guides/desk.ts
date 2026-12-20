import { paths } from '../../paths';
import { ask, COUNTER, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'desk',
  title: 'Circulation desk: issue, return and exchange',
  summary: 'Lend books to members, take them back and swap them in one visit, all from the keyboard and a scanner. Returned books wait for an inspection before they go back on the shelf.',
  where: 'Circulation → Circulation desk',
  roles: COUNTER,
  routes: [paths.adminDesk],
  module: 'desk',
  tasks: [
    {
      title: 'Issue books to a member',
      steps: [
        "Open Member desk. The find box has the keyboard: scan the member's ID card, or type their name, member code or mobile number.",
        'Scan each book. Every scan is listed at once and looked up behind, so you can keep scanning.',
        'Check the line under the member: a plan in force, an active membership and room in their plan. If something is missing, the reason shows and the button waits.',
        'Press Enter in the empty scan box, or the button "Issue N books".',
        'The desk goes back to Find member with a line saying what was done. Use "Open again" to read the same member afresh.',
      ],
    },
    {
      title: 'Take books back',
      steps: [
        'Open the member, then tick the books they are returning in the list of books they hold, or scan them.',
        'Press "Return N books". A return is always taken, even after the member\'s plan has ended, and at any branch.',
        'For a pile of books without their owners, use Quick return: scan them all and confirm. They are sent 30 at a time.',
        'Returned books go to Inspection, not straight to the shelf.',
      ],
    },
    {
      title: 'Exchange books in one visit',
      steps: [
        'Open the member and tick or scan the books they bring back.',
        'Scan the books they take.',
        'The button reads "Exchange: return R, issue I". The books coming back free their places first, so the plan limit counts what the member will hold afterwards.',
        'Confirm. Exchanges have no limit: members may swap as often as they like.',
      ],
    },
    {
      title: 'Inspect returned books',
      steps: [
        'Open Inspection. Every copy waiting is ticked.',
        'Untick a book you want to look at again later.',
        'Press "Back on the shelf (N)" to pass the ticked books in one go.',
        'For a damaged book, use "Damaged" on its row instead. It leaves circulation until it is repaired.',
      ],
    },
  ],
  flows: [
    flow(
      'A member at the counter',
      start('Member arrives with a card', WHO.member),
      step('Scan the card (or find them by name)', WHO.counter),
      ask('Is their plan in force and their membership active?', {
        label: 'No',
        text: 'Renew or take the payment on the card shown under their name (Subscribe, Record payment, Collect online); returns are still taken',
        to: 'scan',
      }),
      step('Scan the books going out and tick those coming back', WHO.counter, 'scan'),
      ask('Within the books their plan allows at a time?', { label: 'No', text: 'Take a book off the list, or upgrade the plan', to: 'scan' }),
      step('Press Enter in the empty scan box to confirm', WHO.counter),
      step('Returned books wait in Inspection; the member is told on WhatsApp', WHO.stories),
      end('Back to Find member for the next person'),
    ),
  ],
  tips: [
    "There are no due dates and no fines: a member keeps a book as long as they like within their plan's number of books.",
    "Books held for a reservation count towards the plan's limit until they are collected.",
    'Members borrow at their home branch only. Returns are taken at any branch.',
    "A scanner's own Enter never confirms; press Enter in the empty scan box when the list is right.",
    'The desk takes up to 10 books to issue at once.',
    '"Issue / return" on a member\'s page opens the desk with that member already chosen.',
  ],
  shots: [{ file: 'desk-member.png', caption: 'The member desk with a member opened and books scanned.', route: paths.adminDesk }],
};
