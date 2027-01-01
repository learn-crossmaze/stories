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
        'Scan each book as it comes out of the box. Scanning a book already listed adds a copy to its row. To fill the rows from the supplier’s invoice instead, see "Add books from an invoice or Excel" below.',
        'Titles we have show at once; new ones are looked up. Type the title and author yourself if nobody knows the ISBN.',
        'Set the shelf, condition and price for this delivery once (the price can differ per row).',
        'Press "Receive N copies". New titles join the catalogue and every copy is added to your branch.',
        'Press "Print N labels" and stick a label on each book.',
      ],
    },
    {
      title: 'Add books from an invoice or Excel',
      steps: [
        'On Receive books press "Add from an invoice or Excel" and choose the file: a PDF, photos of the pages, an Excel file (.xlsx) or a CSV. Choose all the pages of one invoice together. On a phone you can take the photo there and then.',
        'Wait while it is read, on your own device: the invoice is not sent anywhere. A photo takes a few seconds a page, longer the first time.',
        'In "Check what was read", compare each line with the invoice, the marked ones first. Correct the ISBN, copies or price, or untick a line to leave it out. See that the copies come to the total on the invoice.',
        'Look at the lines left out as well: books the invoice shows as returned, or a line without an ISBN. Scan a book to correct its ISBN if that is quicker; only the button at the end adds the list.',
        'If the books were added before, choose whether to add the copies again or leave them out.',
        'Press "Add … to the list". The rows are filled in and looked up; nothing is received yet. Count the books against the rows, then press "Receive N copies".',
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
    'Ask suppliers for the invoice as a PDF or Excel file: it is read more surely than a photo. For a photo, lay the page flat in good light, fill the picture with it and keep it sharp.',
    'The price taken from an invoice is what was paid per copy, after the discount and before GST. If the invoice prints only the MRP, the list says so: change the prices if you paid less.',
    'Your own Excel list works too: "Download a blank order sheet" gives the headings. Format the ISBN column as text, or Excel cuts the numbers short.',
    'Labels print as QR codes, on A4 sticker sheets or a 4-inch thermal label printer.',
    'Covers of new titles arrive by themselves after saving; a missing one can be added from a photo.',
    'Where Purchasing is on, Receive books can pick a purchase order: its books fill the rows and are counted on the order as they come (see the Purchasing guide).',
  ],
};
