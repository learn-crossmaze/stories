// The files chosen under "Add from an invoice or Excel", one after another, into what was found on each. What a file
// is comes from its first bytes, not its name. Everything happens in the browser: nothing is sent anywhere, and the PDF
// and picture readers are loaded only when a PDF or a picture is chosen.
import { readWorkbook, SpreadsheetError } from '../../../shared/spreadsheet';
import { loadOptional } from '../../../shared/staleChunks';
import { readSheets } from '../isbnSheet';
import { findIsbns } from './isbnText';
import { readPages } from './layout';
import { bothReadings, isClean, withUnproven } from './merge';
import type { PageText, Reading, Word } from './model';
import { FileProblem, LIMITS, type ProblemKind } from './problems';
import type { PictureReader } from './readPicture';

export interface FileReading {
  /** The file's name; photos chosen together are one invoice, under all their names. */
  names: string[];
  /** Of the files' bytes: the same file chosen again has the same ones. */
  prints: string[];
  reading: Reading | null;
  /** Why it could not be read. */
  problem: ProblemKind | null;
  /** Some of it was read from pictures. */
  fromPicture: boolean;
}

export interface Progress {
  name: string;
  /** Which file of how many. */
  file: number;
  files: number;
  /** `starting`: the picture reader is being fetched. */
  stage: 'opening' | 'starting' | 'picture';
  page: number;
  pages: number;
  /** 0 to 1, over all files. */
  done: number;
}

type Kind = 'zip' | 'ole' | 'pdf' | 'jpeg' | 'png' | 'webp' | 'heic' | 'otherPicture' | 'text' | 'unknown';

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** What a file is, by its first bytes. */
export function kindOf(b: Uint8Array): Kind {
  if (b[0] === 0x50 && b[1] === 0x4b) return 'zip';
  if (b[0] === 0xd0 && b[1] === 0xcf) return 'ole';
  if (ascii(b, 0, 1024).includes('%PDF-')) return 'pdf';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && ascii(b, 1, 4) === 'PNG') return 'png';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'webp';
  if (ascii(b, 4, 8) === 'ftyp') return /hei|hev|mif|msf|avi/.test(ascii(b, 8, 12)) ? 'heic' : 'unknown';
  if (ascii(b, 0, 3) === 'GIF' || ascii(b, 0, 2) === 'BM' || /^(?:II\*|MM\0\*)/.test(ascii(b, 0, 4))) return 'otherPicture';
  const start = b.subarray(0, 4096);
  const odd = start.filter((x) => x < 9 || (x > 13 && x < 32)).length;
  return start.length && odd === 0 ? 'text' : 'unknown';
}

/** A picture's size from its header, before anything is unpacked (null: not found). */
export function sizeOf(b: Uint8Array, kind: Kind): { width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (kind === 'png' && b.length > 24) return { width: v.getUint32(16), height: v.getUint32(20) };
  if (kind === 'webp' && b.length > 30) {
    const form = ascii(b, 12, 16);
    if (form === 'VP8X') return { width: 1 + (v.getUint32(23, true) >>> 8), height: 1 + (v.getUint32(26, true) >>> 8) };
    if (form === 'VP8 ') return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
    const bits = v.getUint32(21, true);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
  }
  if (kind === 'jpeg') {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) return null;
      const mark = b[i + 1];
      if (mark === 0xff) {
        i++;
        continue;
      }
      if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) return { width: v.getUint16(i + 7), height: v.getUint16(i + 5) };
      i += 2 + v.getUint16(i + 2);
    }
  }
  return null;
}

const printOf = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Pages of a PDF with less text than this are pictures of text (a scan, perhaps with a stamp or a page number). */
const THIN = 100;
const lengthOf = (words: Word[]) => words.reduce((n, w) => n + w.text.length, 0);
/** A PDF's page is drawn this wide for the picture reader: about 300 dots to the inch on A4. */
const DRAWN = 2480;

/** The reading of one page's words leaves nothing to doubt, so it is not read a second time. */
const enough = (words: Word[]) => isClean(readPages([{ words, fromPicture: true }]));

/** Pages read once, and again in another way where the first left something to doubt, as one reading. */
function readTwice(pages: { page: PageText; second: Word[] | null }[]): Reading {
  const first = readPages(pages.map((p) => p.page));
  if (!pages.some((p) => p.page.fromPicture)) return first;
  const second = pages.some((p) => p.second) ? readPages(pages.map((p) => (p.second ? { words: p.second, fromPicture: true } : p.page))) : null;
  return withUnproven(second ? bothReadings(first, second) : first);
}

/** Reads the files in turn. Rejects with the signal's reason when cancelled; a file that can't be read is said, and the rest go on. */
export async function readFiles(files: File[], { signal, onProgress }: { signal: AbortSignal; onProgress: (p: Progress) => void }): Promise<FileReading[]> {
  let pictures: PictureReader | null = null;
  const reader = async (tell: (stage: Progress['stage']) => void) => {
    if (pictures) return pictures;
    tell('starting');
    const { startReader } = await loadOptional(() => import('./readPicture')).catch(() => {
      throw new FileProblem('readerMissing');
    });
    return (pictures = await startReader(signal));
  };

  const spreadsheet = async (bytes: Uint8Array): Promise<Reading> => {
    try {
      return readSheets(await readWorkbook(bytes));
    } catch (e) {
      const why = e instanceof SpreadsheetError ? e.message : '';
      throw new FileProblem(why === 'xls' ? 'oldExcel' : why === 'password' ? 'lockedExcel' : why === 'no sheet' ? 'notASheet' : why === 'too big' ? 'tooBig' : 'unreadable');
    }
  };

  const pdf = async (bytes: Uint8Array, tell: (stage: Progress['stage'], page?: number, pages?: number, part?: number) => void): Promise<{ reading: Reading; fromPicture: boolean }> => {
    const { openPdf } = await loadOptional(() => import('./readPdf')).catch(() => {
      throw new FileProblem('readerMissing');
    });
    const doc = await openPdf(bytes, signal);
    try {
      if (doc.pages > LIMITS.pages) throw new FileProblem('tooManyPages');
      const pages: { page: PageText; second: Word[] | null }[] = [];
      for (let n = 1; n <= doc.pages; n++) {
        signal.throwIfAborted();
        tell('opening', n, doc.pages, ((n - 1) / doc.pages) * 0.1);
        pages.push({ page: { words: await doc.words(n), fromPicture: false }, second: null });
      }
      const scans = pages.map((p, i) => (lengthOf(p.page.words) < THIN ? i : -1)).filter((i) => i >= 0);
      const written = pages.filter((p) => lengthOf(p.page.words) >= THIN);
      // Text without one ISBN in it may be a font that says nothing of its letters: the pages are looked at instead.
      if (written.length && !written.some((p) => findIsbns(p.page.words.map((w) => w.text).join(' ')).some((h) => h.isbn)) && !readPages(pages.map((p) => p.page)).books.length) {
        scans.splice(0, scans.length, ...pages.keys());
      }
      if (scans.length > LIMITS.scannedPages) throw new FileProblem('tooManyScans');
      for (const [k, i] of scans.entries()) {
        const look = await reader((stage) => tell(stage));
        signal.throwIfAborted();
        const at = (part: number) => tell('picture', k + 1, scans.length, 0.1 + ((k + part) / scans.length) * 0.9);
        at(0);
        const canvas = await doc.draw(i + 1, DRAWN);
        const { first, second } = await look.read(canvas, canvas.width, canvas.height, enough, at);
        canvas.width = canvas.height = 0;
        if (first.length || second?.length) pages[i] = { page: { words: first, fromPicture: true }, second };
      }
      return { reading: readTwice(pages), fromPicture: scans.length > 0 };
    } finally {
      await doc.close();
    }
  };

  const picture = async (file: File, bytes: Uint8Array, kind: Kind, tell: (stage: Progress['stage'], page?: number, pages?: number, part?: number) => void) => {
    const size = sizeOf(bytes, kind);
    if (size && size.width * size.height > LIMITS.megapixels * 1e6) throw new FileProblem('tooManyPixels');
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Some phones' own format: only Apple's browsers open it.
      throw new FileProblem(kind === 'heic' ? 'heic' : 'unreadable');
    }
    try {
      if (bitmap.width * bitmap.height > LIMITS.megapixels * 1e6) throw new FileProblem('tooManyPixels');
      const look = await reader((stage) => tell(stage));
      const { first, second } = await look.read(bitmap, bitmap.width, bitmap.height, enough, (part) => tell('picture', 1, 1, part));
      return { page: { words: first, fromPicture: true }, second };
    } finally {
      bitmap.close();
    }
  };

  const out: FileReading[] = [];
  // Photos chosen together: the pages of one invoice, so that a page without headings is read by the one before.
  const photos: { name: string; print: string; pages: { page: PageText; second: Word[] | null } }[] = [];
  try {
    for (const [i, file] of files.entries()) {
      signal.throwIfAborted();
      const tell = (stage: Progress['stage'], page = 1, pages = 1, part = 0) => onProgress({ name: file.name, file: i + 1, files: files.length, stage, page, pages, done: (i + part) / files.length });
      tell('opening');
      let print = '';
      try {
        if (file.size > LIMITS.megabytes * 1024 * 1024) throw new FileProblem('tooBig');
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!bytes.length) throw new FileProblem('empty');
        print = await printOf(bytes);
        const kind = kindOf(bytes);
        if (kind === 'unknown' || kind === 'otherPicture') throw new FileProblem(kind === 'unknown' ? 'unknownKind' : kind);
        if (kind === 'jpeg' || kind === 'png' || kind === 'webp' || kind === 'heic') {
          photos.push({ name: file.name, print, pages: await picture(file, bytes, kind, tell) });
          continue;
        }
        const read = kind === 'pdf' ? await pdf(bytes, tell) : { reading: await spreadsheet(bytes), fromPicture: false };
        out.push({ names: [file.name], prints: [print], problem: null, ...read });
      } catch (e) {
        signal.throwIfAborted();
        out.push({ names: [file.name], prints: print ? [print] : [], reading: null, problem: e instanceof FileProblem ? e.kind : 'unreadable', fromPicture: false });
      }
    }
    if (photos.length) out.push({ names: photos.map((p) => p.name), prints: photos.map((p) => p.print), reading: readTwice(photos.map((p) => p.pages)), problem: null, fromPicture: true });
    for (const f of out) if (f.reading && f.reading.books.length > LIMITS.titles) Object.assign(f, { reading: null, problem: 'tooManyTitles' });
    return out;
  } finally {
    await (pictures as PictureReader | null)?.close();
  }
}
