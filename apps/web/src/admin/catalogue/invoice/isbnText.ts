// Finding ISBNs in text as it is printed on an invoice or typed in a sheet: with hyphens or spaces, after the word
// "ISBN", inside a title, or (from a photo) with letters read where digits are printed. What counts is the check digit:
// a number that fails it is never put right by guessing, it is handed on as "could not be read". Pure: no page, no file.
import { normalizeIsbn } from '../../../shared/isbn';

/** An ISBN found in a text (`isbn` null: it looks like one but its check digit says it was misread or misprinted). */
export interface IsbnHit {
  isbn: string | null;
  /** As written. */
  raw: string;
  start: number;
  end: number;
  /** Letters were read as the digits they look like (O as 0…): right by its check digit, but to be looked at. */
  fixed: boolean;
}

export interface IsbnOptions {
  /** The text is under an "ISBN" heading: a ten-digit ISBN counts without the word beside it, and a near miss is told. */
  labelled?: boolean;
  /** The text was read from a picture: letters that look like digits, and stray dots, may stand in for digits. */
  fromPicture?: boolean;
}

/** Letters a picture's reading confuses with exactly one digit. A letter with two likely digits is left out. */
const LOOKS_LIKE: Record<string, string> = { O: '0', o: '0', Q: '0', D: '0', I: '1', l: '1', i: '1', '|': '1', '!': '1', Z: '2', z: '2', S: '5', s: '5', B: '8' };

/** Every kind of hyphen and dash as "-", every kind of space as " " (one character for one, so places stay the same). */
export const plainMarks = (text: string) => text.replace(/[\u00ad\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, '-').replace(/[\u00a0\u2000-\u200b\u202f\u3000]/g, ' ');

const isDigit = (ch: string | undefined) => !!ch && ch >= '0' && ch <= '9';
const isLetter = (ch: string | undefined) => !!ch && /[a-z]/i.test(ch);

/** Where a run of digits (with single hyphens or spaces between them) goes on to, and its digits, from `start`. */
function runFrom(text: string, start: number, fromPicture: boolean): { digits: string; ends: number[]; letters: boolean[] } {
  let digits = '';
  const ends: number[] = [];
  const letters: boolean[] = [];
  for (let i = start; i < text.length && digits.length < 20; i++) {
    const ch = text[i];
    if (isDigit(ch) || (digits.length && (ch === 'X' || ch === 'x'))) {
      digits += ch.toUpperCase();
      letters.push(false);
      ends.push(i + 1);
    } else if (fromPicture && ch in LOOKS_LIKE) {
      digits += LOOKS_LIKE[ch];
      letters.push(true);
      ends.push(i + 1);
    } else if (ch === '-' || ch === ' ' || (fromPicture && (ch === '.' || ch === '_' || ch === '~' || ch === ','))) {
      // One mark between groups; from a picture a hyphen is often read with a space beside it.
      const next = text[i + 1];
      if (next === '-' || (fromPicture && next === ' ' && ch !== ' ') || (ch === '-' && next === ' ')) continue;
      if (!isDigit(next) && next !== 'X' && next !== 'x' && !(fromPicture && next !== undefined && next in LOOKS_LIKE)) break;
    } else break;
  }
  return { digits, ends, letters };
}

/** The word "ISBN" (with -13, a colon, a hash…) right before `at`. */
const labelBefore = (text: string, at: number) => /isbn(?:1[03])?(?:no)?$/i.test(text.slice(Math.max(0, at - 24), at).replace(/[\s\-.:#()]/g, ''));

/** Every ISBN in a text, in order. Columns are kept apart by tabs: a number never runs on across one. */
export function findIsbns(input: string, { labelled = false, fromPicture = false }: IsbnOptions = {}): IsbnHit[] {
  const text = plainMarks(input);
  const hits: IsbnHit[] = [];
  let i = 0;
  while (i < text.length) {
    const starts = isDigit(text[i]) || (fromPicture && text[i] in LOOKS_LIKE);
    const before = text[i - 1];
    const named = labelBefore(text, i);
    // Not in the middle of a longer code (a GSTIN, a hash), except straight after the word ISBN.
    if (!starts || ((isDigit(before) || isLetter(before)) && !named)) {
      i++;
      continue;
    }
    const run = runFrom(text, i, fromPicture);
    const hit = thirteen(text, i, run, named || labelled) ?? ((named || labelled || hyphenatedTen(text, i, run)) && ten(text, i, run, named || labelled));
    if (hit) {
      hits.push(hit);
      i = hit.end;
    } else {
      // On to the next group: "2 978 81 …" is a serial number and then an ISBN.
      i++;
      while (i < text.length && (isDigit(text[i]) || isLetter(text[i]))) i++;
    }
  }
  return hits;
}

type Run = ReturnType<typeof runFrom>;

/** At `end` the number is over: no more digits or letters stuck to it. */
const closed = (text: string, end: number) => !isDigit(text[end]) && !isLetter(text[end]);

function thirteen(text: string, start: number, run: Run, named: boolean): IsbnHit | null {
  const { digits, ends, letters } = run;
  if (!/^97[89]/.test(digits)) return null;
  const lettersIn = (n: number) => letters.slice(0, n).filter(Boolean).length;
  if (digits.length >= 13 && closed(text, ends[12]) && lettersIn(13) <= 4) {
    const raw = text.slice(start, ends[12]);
    const isbn = normalizeIsbn(digits.slice(0, 13));
    // Thirteen digits that only come together across spaces, and are wrong, are more likely other figures.
    if (isbn || named || !/\s/.test(raw)) return { isbn, raw, start, end: ends[12], fixed: !!isbn && lettersIn(13) > 0 };
    return null;
  }
  // A digit too few or too many in one unbroken word: an ISBN misread or misprinted.
  let n = 0;
  while (n < digits.length && !/\s/.test(text.slice(start, ends[n]))) n++;
  if (n >= (named ? 9 : 11) && n <= 15 && n !== 13 && closed(text, ends[n - 1]) && lettersIn(n) <= 4) return { isbn: null, raw: text.slice(start, ends[n - 1]), start, end: ends[n - 1], fixed: false };
  return null;
}

/** "0-14-032872-X": ten digits in four groups are an ISBN's own way of writing, so the word is not needed. */
const hyphenatedTen = (text: string, start: number, run: Run) => run.ends.length >= 10 && /^[\dX]+-[\dX]+-[\dX]+-[\dX]$/i.test(text.slice(start, run.ends[9]));

function ten(text: string, start: number, { digits, ends, letters }: Run, named: boolean): IsbnHit | null {
  if (digits.length < 10 || !closed(text, ends[9])) return null;
  const raw = text.slice(start, ends[9]);
  const isbn = normalizeIsbn(digits.slice(0, 10));
  const fixed = letters.slice(0, 10).some(Boolean);
  if (isbn) return { isbn, raw, start, end: ends[9], fixed };
  return named && !/\s/.test(raw) && !fixed ? { isbn: null, raw, start, end: ends[9], fixed: false } : null;
}

/** An ISBN a spreadsheet kept as a number: "9.780140328721E12" (every digit there) or "9.78E+12" (digits lost). */
export function fromSpreadsheetNumber(cell: string): { isbn: string | null; shortened: boolean } | null {
  const m = /^(\d[\d.]*)E\+?(\d{1,2})$/i.exec(cell.trim());
  if (!m || !Number.isFinite(Number(m[1])) || m[1].length === 2) return null;
  const digits = m[1].replace('.', '');
  if (Number(m[2]) !== 12 && Number(m[2]) !== 9) return null;
  // The digits after the point are all there only when there are as many as the number is long.
  const whole = Number(cell);
  if (digits.length >= Number(m[2]) && Number.isSafeInteger(whole)) return { isbn: normalizeIsbn(String(whole)), shortened: false };
  return /^97?[89]?/.test(digits) ? { isbn: null, shortened: true } : null;
}
