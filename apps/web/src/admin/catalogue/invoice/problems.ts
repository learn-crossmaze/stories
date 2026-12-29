// Why a file can't be read. The words for each are in strings/invoice.ts (iv.problem).
export type ProblemKind =
  | 'unreadable'
  | 'empty'
  | 'pdfPassword'
  | 'oldExcel'
  | 'lockedExcel'
  | 'notASheet'
  | 'heic'
  | 'otherPicture'
  | 'unknownKind'
  | 'tooBig'
  | 'tooManyPages'
  | 'tooManyScans'
  | 'tooManyPixels'
  | 'tooManyTitles'
  | 'readerMissing'
  | 'tooSlow';

/** The most of each that is read at once. Past it the file is refused, never read in part. */
export const LIMITS = { files: 10, megabytes: 20, pages: 60, scannedPages: 20, megapixels: 60, titles: 1000 } as const;

export class FileProblem extends Error {
  constructor(readonly kind: ProblemKind) {
    super(kind);
    this.name = 'FileProblem';
  }
}
