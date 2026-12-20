// Photos and PDFs of receipts and bills (petty cash spends here, expenses in expenses/): the upload rules every module
// shares are in the core (core/uploads.ts), kept here under their old names for the cash book and expenses.
export { discardFile, MAX_FILE_BYTES, placeIsFree, readStored, readUpload, savedAs, storedFile, upload, type Upload } from '../core/uploads.js';
