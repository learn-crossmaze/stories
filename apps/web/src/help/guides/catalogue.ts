import { paths } from '../../paths';
import { ask, COUNTER, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'catalogue',
  title: 'Catalogue and receiving books',
  summary: 'The catalogue is one shared list of titles for every branch. Add new titles from their ISBN, and receive a delivery of books in one pass: scan, check, receive, print labels.',
  where: 'Collection → Catalogue, Receive books',
  roles: [...COUNTER, 'SUPER_ADMIN'],
  routes: [paths.adminBooks, paths.adminBooksBulk],
  tasks: [
    {
      title: 'Add a new title',
      steps: [
        'Open Catalogue and press "New book".',
        'Under "Find book details", type the ISBN (or scan it with the camera button) or a title, and press Search. A title we already have is shown with a link to it.',
        'Press "Use this" on the right match. It fills the title, authors, publisher, synopsis and suggested genres and age group: check them all.',
        'Press "Create and add copies" to save the title and add copies at your branch straight away, or "Create only".',
      ],
    },
    {
      title: 'Receive a delivery of books',
      steps: [
        'Open Receive books. The cursor is in the first ISBN field.',
        'Scan each book as it comes out of the box. Scanning a book already listed adds a copy to its row. Or press "Upload order (Excel or CSV)" to fill the rows from an order sheet.',
        'Titles we have show at once; new ones are looked up. Type the title and author yourself if nobody knows the ISBN.',
        'Set the shelf, condition and price for this delivery once (the price can differ per row).',
        'Press "Receive N copies". New titles join the catalogue and every copy is added to your branch.',
        'Press "Print N labels" and stick a label on each book.',
      ],
    },
    {
      title: 'Send part of a delivery to other branches',
      steps: [
        'After receiving, use "Send to branches": type how many copies of each title go to each branch.',
        'One click makes a transfer per branch, already on its way. Nothing is scanned again.',
        'Send before sticking labels on: there is then one "Print labels" button per branch and one for the books staying.',
      ],
    },
  ],
  flows: [
    flow(
      'A carton arrives',
      start('Books delivered to the branch', WHO.anyone),
      step('Scan each ISBN on Receive books', WHO.counter),
      ask('Is the title in our catalogue?', { label: 'No', text: 'Check the looked-up details, or type the title and author', to: 'set' }),
      step('Set shelf, condition and price for the delivery', WHO.counter, 'set'),
      step('Receive N copies', WHO.counter),
      ask('Do other branches get some?', { label: 'No', text: 'Print the labels and shelve the books', to: 'labels' }),
      step('Send to branches', WHO.counter),
      step('Print N labels and stick them on', WHO.counter, 'labels'),
      end('Copies in stock; waiting members get theirs first'),
    ),
  ],
  tips: [
    'While "All branches" is chosen at the top of the console, a title\'s page shows where it is in stock at every branch; to see its copies at a branch, add copies or reserve it, choose the branch first.',
    "Branch managers and librarians add titles; head office edits and archives them. Franchises can't change the catalogue.",
    'An archived title keeps its history and copies; it is only deleted if no library ever stocked or reserved it.',
    'Members already waiting for a title get the new copies first and are told the book is ready.',
    'Labels print as QR codes, on A4 sticker sheets or a 4-inch thermal label printer.',
    'Covers of new titles arrive by themselves after saving; a missing one can be added from a photo.',
    'Where Purchasing is on, Receive books can pick a purchase order: its books fill the rows and are counted on the order as they come (see the Purchasing guide).',
  ],
};
