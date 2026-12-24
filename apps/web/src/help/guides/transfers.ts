import { paths } from '../../paths';
import { ask, COUNTER, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'transfers',
  title: 'Transfers between branches',
  summary: "Send books from one branch's shelf to another branch of the organisation, and receive them there. The books keep belonging to the branch that owns them.",
  where: 'Circulation → Transfers',
  roles: COUNTER,
  routes: [paths.adminTransfers],
  module: 'transfers',
  tasks: [
    {
      title: 'Send books to another branch',
      steps: [
        'Open Transfers, tab Outgoing, and press "New transfer".',
        'Choose the branch under "To branch", then scan each book. Each scan is listed at once; remove a row if it should not go.',
        'Every book must be on the shelf here. Up to 50 books go in one transfer.',
        'Press "Dispatch", or "Dispatch and start another" to fill the next box straight away.',
      ],
    },
    {
      title: 'Receive a transfer',
      steps: [
        'Open the Incoming tab and press "Receive" on the transfer that arrived.',
        'Scan or tick each book as it comes out of the box. A scan that is not part of this transfer is refused at once.',
        'A book keeps the condition it was sent in. Change it, or mark it Damaged, if it arrived in a worse state.',
        'Optionally pick a shelf for the lot, then press "Receive N".',
        'The page then names the books to set aside for members who were waiting for them.',
      ],
    },
  ],
  flows: [
    flow(
      'A transfer',
      start('A branch needs books another branch has', WHO.anyone),
      step('New transfer: scan the books on the shelf', WHO.counter),
      step('Dispatch: the books are in transit', WHO.counter),
      step('The box travels', WHO.anyone),
      step('Receive: scan or tick each book', WHO.counter),
      ask('Was the book in good condition?', { label: 'No', text: 'It is received as damaged and leaves circulation until repaired' }),
      step('Free books go on the shelf; waiting members get theirs first', WHO.stories),
      end('Transfer received'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to see every transfer, with the branch it left and the branch it goes to. To send, receive or cancel one, choose a branch first.',
    'Receive books can send new stock straight on to branches with "Send to branches", without scanning again.',
    'Copies held for a member cannot be sent.',
    'Transfers stay within one organisation.',
    'A dialog with scanned books asks before the list is thrown away.',
  ],
};
