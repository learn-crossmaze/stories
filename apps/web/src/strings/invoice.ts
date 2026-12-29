// The words of "Add from an invoice or Excel" on Receive books (admin/catalogue/invoice/, docs/LIBRARY.md).
import type { Check, LeftOut, Note } from '../admin/catalogue/invoice/model';
import { LIMITS, type ProblemKind } from '../admin/catalogue/invoice/problems';

const many = (n: number, one: string, more: string) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : more}`;
const titles = (n: number) => many(n, 'title', 'titles');
const copies = (n: number) => many(n, 'copy', 'copies');
const lines = (n: number) => many(n, 'line', 'lines');

const notIn = (besides: number) => (besides ? ` (${many(besides, 'free or returned copy is', 'free or returned copies are')} not in it)` : '');

/** What to look at on a line, in plain words. */
const check: Record<Check, string> = {
  isbnUnread: 'This ISBN could not be read: type it from the invoice.',
  isbnShortened: 'Excel has cut this ISBN short: type it from the invoice, or format the column as text and add the file again.',
  isbnZero: 'The first 0 of this ISBN was missing and has been put back: check it.',
  isbnLetters: 'Part of this ISBN was hard to read: check it against the invoice.',
  isbnSecondLook: 'This ISBN was hard to read: check it against the invoice.',
  qtyMissing: 'How many copies could not be read: type the number.',
  oneLineUnread: 'This title is on more than one line, and the copies of one could not be read: only the others are counted here. Check the copies.',
  qtyUnsure: 'Another column on this line may be the copies: check how many came, free ones too.',
  qtyWorkedOut: 'The copies were worked out from the amount and the price: check them.',
  figuresDisagree: 'Copies × price does not come to the amount on the line: check both.',
  priceWithTax: 'This price has GST in it and the line doesn’t say how much: type the price before GST.',
  otherIsbn: 'This ISBN may be the one of the set or the e-book: check that it is the book’s.',
  maybeReturned: 'These copies may have been returned (a minus, or a heading above them): untick the line if they were.',
  alsoReturned: 'Some copies of this title are on a returned line, which was left out: check how many came.',
  hardToRead: 'Hard to read here: check the copies and the price.',
  unproven: 'Read from a picture, and nothing on the line proves the numbers: compare the copies and the price.',
  pricesDiffer: 'Listed at two prices: this is the average.',
  inTwoFiles: 'In more than one of the files or photos: the copies are added up.',
};

const leftOut: Record<LeftOut['reason'], string> = {
  noIsbn: 'No ISBN on this line',
  notABook: 'The barcode is not a book’s',
  noCopies: 'No copies ordered',
  returned: 'Returned, not received',
};

const problem: Record<ProblemKind, string> = {
  unreadable: 'This file could not be opened. It may be damaged: ask for it again, or take a photo of the invoice.',
  empty: 'This file is empty.',
  pdfPassword: 'This PDF is locked with a password. Open it, save or print it as a new PDF without the password, and add that.',
  oldExcel: 'This is an old Excel file (.xls). In Excel choose File → Save As → Excel Workbook (.xlsx), then add that.',
  lockedExcel: 'This Excel file is locked with a password. Save it without the password and add that.',
  notASheet: 'This is not an Excel file. Save it as .xlsx, CSV or PDF and add that.',
  heic: 'This browser can’t open this photo (HEIC). Save or share it as a JPG, or take a screenshot of it, and add that.',
  otherPicture: 'This kind of picture can’t be read. Save it as JPG or PNG and add that.',
  unknownKind: 'This kind of file can’t be read. Add a PDF, a photo (JPG, PNG or WebP), an Excel file (.xlsx) or a CSV.',
  tooBig: `This file is too big (the most is ${LIMITS.megabytes} MB). Add the invoice in smaller parts.`,
  tooManyPages: `This PDF has more than ${LIMITS.pages} pages. Add the pages with the books in smaller parts.`,
  tooManyScans: `This PDF has more than ${LIMITS.scannedPages} scanned pages. Add it in smaller parts.`,
  tooManyPixels: 'This picture is too large to open. Take it at a lower size and add that.',
  tooManyTitles: `This file has more than ${LIMITS.titles.toLocaleString('en-IN')} titles. Add it in smaller parts.`,
  readerMissing:
    'The file reader could not be loaded. Check your internet connection and try again. If it still fails, StoryMaze has a new version: receive what is on your list first, then reload the page.',
  tooSlow: 'This PDF takes too long to open. Save or print it as a new PDF, or take photos of its pages, and add that.',
};

const note = (n: Note): string => {
  switch (n.kind) {
    case 'copiesOfInvoice':
      return `The same invoice is in the file ${n.times} times (original, duplicate and so on): it is counted once.`;
    case 'discountAtEnd':
      return `A discount is taken off at the end of the invoice (“${n.text}”): the prices here are before it.`;
    case 'onlyMrp':
      return 'The only price on it is the printed one (MRP). If you paid less, change the prices.';
    case 'creditNote':
      return 'This is headed as a credit note: it lists books sent back, not books received. Untick what did not come.';
    case 'noQuantity':
      return 'No column with the number of copies was found: each title is counted as 1 copy. Type the copies where more came.';
    case 'fromSheet':
      return `The books were found on the sheet “${n.name}”.`;
    case 'otherSheets':
      return `These sheets have ISBNs too and were not read: ${n.names.join(', ')}. Save each as its own file to add it.`;
  }
};

export const iv = {
  add: 'Add from an invoice or Excel',
  addHint: 'A PDF, photos of the pages, an Excel file or a CSV. It is read on this device; you check the list before anything is added.',
  /** On the Books and Inventory pages: a link that opens Receive books. */
  addShort: 'Add from an invoice',

  // while reading
  opening: (name: string) => `Opening ${name}…`,
  openingPage: (name: string, page: number, pages: number) => `Reading ${name}: page ${page} of ${pages}…`,
  starting: 'Getting the photo reader ready (about 7 MB the first time)…',
  picture: (name: string, page: number, pages: number) =>
    pages > 1 ? `Reading ${name}: scanned page ${page} of ${pages}. This takes a few seconds a page…` : `Reading ${name}. This takes a few seconds…`,
  progress: 'Reading the files',
  stop: 'Stop reading',
  stopped: 'Stopped. Nothing was added.',
  failed: 'The files could not be read. Try again.',
  tooManyFiles: (n: number) => `You chose ${n} files. Add at most ${LIMITS.files} at a time.`,

  // read, not yet added
  waiting: (n: number) => `${titles(n)} read and not added yet.`,
  review: 'Check and add',
  forget: 'Forget them',

  // checking
  checkTitle: 'Check what was read',
  checkIntro: 'Compare with the invoice. Correct a line, or untick it to leave it out. Nothing is in the list below until you add it.',
  checkIntroTitles: 'Compare with the invoice. Correct a line, or untick it to leave it out. Only the titles are added here; copies are received at a branch.',
  fileRead: (names: string[], n: number, sum: number | null) => `${names.join(', ')}: ${titles(n)}${sum === null ? '' : `, ${copies(sum)}`}`,
  nothingIn: (names: string[]) => `${names.join(', ')}: no ISBNs found. The list needs an ISBN (or its barcode number) for each book.`,
  problem,
  problemWith: (names: string[], kind: ProblemKind) => `${names.join(', ')}: ${problem[kind]}`,
  note,
  byPhoto: 'Read from a photo or a scan: look over every line, not only the marked ones.',
  /** Of a photo every line is looked over, so none is said to need nothing. */
  toCheck: (n: number, fromPicture: boolean) => (n ? `${lines(n)} to check` : fromPicture ? 'No line is marked' : 'No line needs a second look'),
  onlyToCheck: 'Show only the lines to check',
  line: 'Line',
  take: 'Add',
  takeLine: (n: number) => `Add line ${n}`,
  isbnOf: (n: number) => `ISBN, line ${n}`,
  copiesOf: (n: number) => `Copies, line ${n}`,
  priceOf: (n: number) => `Price per copy, line ${n}`,
  title: 'Title on the invoice',
  copies: 'Copies',
  price: 'Price per copy (₹)',
  noTitle: 'No title read',
  toLookAt: 'To check',
  check,
  /** Two ISBNs on one line of the invoice. */
  twoIsbns: (other: string) => `Two ISBNs are on this line, the other is ${other} (a set’s or an e-book’s?): check which is the book’s.`,
  isbnWrong: 'Not a valid ISBN: check the digits.',
  copiesWrong: (most: number) => `Type the copies: a whole number from 1 to ${most.toLocaleString('en-IN')}.`,
  priceWrong: 'Type the price in rupees, or leave it blank.',
  sameLine: (n: number) => `The same ISBN as line ${n}: the copies are added together.`,
  onList: (n: number) => `Already on the list below (${copies(n)}).`,
  received: (n: number) => `Already received on this page (${copies(n)}).`,
  onListTitle: 'Already on the list below: not added again.',
  setOnes: (n: number) => `Set the ${n === 1 ? 'blank one' : `${n} blank ones`} to 1 copy`,
  sum: (n: number) => `${copies(n)} here.`,
  sumMatches: (n: number, besides: number) => `${copies(n)} here, the same as the total on the invoice${notIn(besides)}.`,
  sumDiffers: (n: number, total: number, besides: number) =>
    `${copies(n)} here, but the invoice’s own total is ${total.toLocaleString('en-IN')}${notIn(besides)}. Look for a line that was missed or misread.`,
  leftOutTitle: (n: number) => `${lines(n)} left out`,
  leftOut,
  printedAs: 'As printed',
  why: 'Why',

  // the same again
  againTitle: 'Added before',
  againOnList: (n: number) => `${titles(n)} here ${n === 1 ? 'is' : 'are'} already on the list or received on this page. What should happen to ${n === 1 ? 'it' : 'them'}?`,
  againCount: 'Add the copies again',
  againSkip: 'Leave them out',
  sameFileOnList: (names: string[]) => `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} already on the list below. Adding it again counts every copy twice.`,
  sameFileReceived: (names: string[], day: string) => `Books were received from ${names.join(', ')} on ${day}, on this computer. Adding it again counts every copy twice.`,
  sameFileYes: 'Add the copies again all the same',

  fix: (n: number) =>
    `Before you add: ${n === 1 ? '1 ticked line still needs' : `${n} ticked lines still need`} an ISBN, copies or a price put right. Correct ${n === 1 ? 'it' : 'them'}, or untick ${n === 1 ? 'it' : 'them'}.`,
  choose: 'Before you add: choose what happens to the books added before.',
  submit: (n: number, sum: number) => (n ? `Add ${titles(n)} (${copies(sum)}) to the list` : 'Add to the list'),
  submitTitles: (n: number) => (n ? `Add ${titles(n)} to the list` : 'Add to the list'),
  done: (n: number, sum: number, left: number) => `${titles(n)} (${copies(sum)}) added to the list.${left ? ` ${lines(left)} left out.` : ''} Check the rows, then receive.`,
  doneTitles: (n: number, left: number) => `${titles(n)} added to the list.${left ? ` ${lines(left)} left out.` : ''} Check the rows, then add them.`,

  // on the rows of the page
  lookingUp: (n: number) => `Looking up ${n === 1 ? '1 more title' : `${n} more titles`}…`,
  lookAgain: (n: number) => `Look up the ${n} that failed again`,
};
