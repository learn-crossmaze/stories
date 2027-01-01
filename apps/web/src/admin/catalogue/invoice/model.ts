// What reading an invoice or an order sheet gives: the books found, what was left out and why, and what to look at
// before anything is added (docs/DECISIONS.md D182). The words for each reason are in strings/invoice.ts.

/** A word of a page and where it is, from the top left corner. `y` is its middle, `h` its height. */
export interface Word {
  text: string;
  x: number;
  x2: number;
  y: number;
  h: number;
  /** How sure the picture's reading is, 0 to 100 (text of a PDF has none: it is exact). */
  sure?: number;
  /** Read by a second, closer look at the picture. */
  again?: boolean;
}

export interface PageText {
  words: Word[];
  /** Read from a photo or a scan. */
  fromPicture: boolean;
}

/** Why a line should be looked at before it is added. */
export type Check =
  /** The ISBN fails its check digit (or was shortened by Excel): it has to be typed from the invoice. */
  | 'isbnUnread'
  | 'isbnShortened'
  /** Nine digits: an ISBN-10 whose first 0 the sheet dropped. Right by its check digit with the 0 back. */
  | 'isbnZero'
  /** Letters were read as the digits they look like. */
  | 'isbnLetters'
  /** The ISBN came from a second, closer reading of the picture. */
  | 'isbnSecondLook'
  | 'qtyMissing'
  /** The same title on another line, whose copies could not be read: only the ones that could are counted. */
  | 'oneLineUnread'
  /** Another column on the line may hold the copies: it has no heading we know, or says something else. */
  | 'qtyUnsure'
  /** Worked out from the amount and the price. */
  | 'qtyWorkedOut'
  /** Quantity × price, less the discount, is not the amount. */
  | 'figuresDisagree'
  /** The price has GST in it, at a rate the line doesn't give. */
  | 'priceWithTax'
  /** Another ISBN is on the line (`other`), or the only one is the set's or the e-book's. */
  | 'otherIsbn'
  /** Something like a minus on a line of a picture, or a heading that may say "returns" above it. */
  | 'maybeReturned'
  /** The same title is on a returned line too, which was left out. */
  | 'alsoReturned'
  /** The picture was hard to read here, and nothing else on the line bears the numbers out. */
  | 'hardToRead'
  /** Read from a picture, and nothing on the line or in the invoice's total bears the numbers out. */
  | 'unproven'
  /** The same title on two lines at different prices: the average is kept. */
  | 'pricesDiffer'
  /** The same title in two of the files, or on two of the photos: the copies are added up. */
  | 'inTwoFiles';

/** A book on the invoice. */
export interface FoundBook {
  /** ISBN-13, or null when it could not be read (`raw` is what is printed, as read). */
  isbn: string | null;
  raw: string;
  /** The title as printed, when the invoice has one ('' otherwise). */
  title: string;
  author: string;
  /** Null: the line doesn't say. */
  quantity: number | null;
  /** Rupees per copy, before GST; null: none on the line. */
  price: number | null;
  /** The printed price is all the line has: nothing says what was paid. */
  onlyMrp: boolean;
  /** The line's figures bear each other out (quantity × price, less the discount, is the amount). */
  proven: boolean;
  checks: Check[];
  /** Another ISBN on the same line. */
  other?: string;
}

export interface LeftOut {
  /** The line as printed. */
  text: string;
  /** A line with figures but no ISBN; one with a 13-digit barcode that is not a book's; a row of an order sheet with no copies; copies sent back. */
  reason: 'noIsbn' | 'notABook' | 'noCopies' | 'returned';
}

/** Something about the whole file to say above the list. */
export type Note =
  /** The same invoice is in the file more than once (original, duplicate, triplicate): counted once. */
  | { kind: 'copiesOfInvoice'; times: number }
  /** A discount taken off at the end, not on the lines: the prices are before it. */
  | { kind: 'discountAtEnd'; text: string }
  | { kind: 'onlyMrp' }
  /** Headed "Credit note": what it lists went back. */
  | { kind: 'creditNote' }
  /** A sheet without a column for the copies: one of each title is counted. */
  | { kind: 'noQuantity' }
  /** The books are on another sheet of the workbook than the first. */
  | { kind: 'fromSheet'; name: string }
  /** Other sheets have ISBNs too, and were not read. */
  | { kind: 'otherSheets'; names: string[] };

export interface Reading {
  books: FoundBook[];
  leftOut: LeftOut[];
  /** The invoice's own total quantity, when it prints one. */
  totalCopies: number | null;
  /** Copies in `books` that the invoice's own total leaves out: free ones where it adds up only those billed, returned ones it has taken off. */
  besides?: number;
  notes: Note[];
}
