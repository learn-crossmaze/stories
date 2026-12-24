import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { reserveCounter, reserveCounters, pad } from './counters.js';
import { errors } from './errors.js';
import { db } from './firebase.js';
import { financialYear } from './gst.js';
import { dateKeyIST } from './time.js';

/**
 * Numbering patterns ("nomenclature") for the codes StoryMaze generates, e.g.
 * `BK{BOOK}-CP{SEQ:2}` → BK000123-CP04. Each branch may override the
 * defaults for the codes it creates (branches/{b}.numbering); book codes are
 * global because the catalogue is shared (config/numbering). Changing a
 * pattern only affects new records — printed labels never change.
 *
 * Tokens: {SEQ} or {SEQ:n} (running number, zero-padded to n digits; exactly
 * once), {BRANCH} (branch code), {BOOK} (catalogue number, 6 digits),
 * {KIND} (shelf type: SH, DS, DK, BR), {YYYY}, {YY}, {MM} (date in India), {FY} (the financial year, April to
 * March: 2627).
 *
 * Purchase orders are numbered per organization with a fixed pattern (`purchaseOrder`, docs/PURCHASING.md): the
 * counter starts again each year, as the {YYYY} in it says. Receipts for members' payments are numbered per branch
 * and financial year with a fixed pattern too (`receipt`, docs/INVOICES.md §2). GST invoices and credit notes have
 * series of their own, which an organization names (`reserveSeriesNumber`). Assets are tagged per organization with a
 * fixed pattern (`asset`, docs/BRANCH_OPS.md §4): the tag stays on the asset when it moves to another branch. Member
 * letters and certificates are numbered per organization and year like purchase orders (`memberLetter`,
 * docs/MEMBER_LETTERS.md): one register for every branch. Shop orders are numbered per branch and financial year like
 * receipts (`shopOrder`, docs/SHOP.md). Payments made to vendors and payees are numbered per organization and year
 * (`billPayment`, docs/EXPENSES.md §4): one register of money paid out. Staff ID cards are numbered per organization
 * with a fixed pattern that never starts again (`idCard`, docs/HRMS.md §17): a card keeps its number for good.
 */
export type CodeKind = 'book' | 'copy' | 'member' | 'location' | 'employee' | 'purchaseOrder' | 'receipt' | 'asset' | 'memberLetter' | 'shopOrder' | 'billPayment' | 'idCard';
export const BRANCH_KINDS = ['copy', 'member', 'location', 'employee'] as const;
export type BranchKind = (typeof BRANCH_KINDS)[number];

export const DEFAULT_PATTERNS: Record<CodeKind, string> = {
  book: 'BOOK-{SEQ:6}',
  copy: 'BK{BOOK}-CP{SEQ:2}',
  member: '{BRANCH}-M{SEQ:6}',
  location: '{BRANCH}-{KIND}-{SEQ:3}',
  employee: '{BRANCH}-E{SEQ:4}',
  purchaseOrder: 'PO-{YYYY}-{SEQ:5}',
  receipt: '{BRANCH}-R{FY}-{SEQ:5}',
  asset: 'AST-{SEQ:5}',
  memberLetter: 'DOC-{YYYY}-{SEQ:5}',
  shopOrder: '{BRANCH}-SO{FY}-{SEQ:5}',
  billPayment: 'PAY-{YYYY}-{SEQ:5}',
  idCard: 'IDC-{SEQ:5}',
};

/** The defaults before September 2026, still in use where a branch chose them explicitly. */
export const LEGACY_PATTERNS = { copy: 'COPY-{BOOK}-{SEQ:2}', member: 'MEM-{SEQ:6}', location: '{KIND}-{SEQ:3}', employee: 'EMP-{SEQ:4}' } as const;

/** {BRANCH} for records without a branch (head-office staff). */
export const HEAD_OFFICE_CODE = 'HO';

const DATE_TOKENS = ['YYYY', 'YY', 'MM'];
export const TOKENS: Record<CodeKind, string[]> = {
  book: [...DATE_TOKENS],
  copy: ['BRANCH', 'BOOK', ...DATE_TOKENS],
  member: ['BRANCH', ...DATE_TOKENS],
  location: ['BRANCH', 'KIND'],
  employee: ['BRANCH', ...DATE_TOKENS],
  purchaseOrder: [...DATE_TOKENS],
  receipt: ['BRANCH', 'FY'],
  asset: [...DATE_TOKENS],
  memberLetter: [...DATE_TOKENS],
  shopOrder: ['BRANCH', 'FY'],
  billPayment: [...DATE_TOKENS],
  idCard: [],
};

/** Longest code each kind may produce (copy codes double as barcodes). */
export const MAX_LENGTH: Record<CodeKind, number> = {
  book: 24,
  copy: 32,
  member: 24,
  location: 16,
  employee: 24,
  purchaseOrder: 24,
  receipt: 24,
  asset: 24,
  memberLetter: 24,
  shopOrder: 24,
  billPayment: 24,
  idCard: 24,
};

export const LOCATION_KIND_CODES: Record<string, string> = { SHELF: 'SH', DISPLAY: 'DS', DESK: 'DK', BACKROOM: 'BR' };

const PART = /\{([A-Z]+)(?::(\d))?\}|[A-Z0-9-]/g;
const SAMPLE: Record<string, string> = { BRANCH: 'BRANCH01', BOOK: '000000', KIND: 'SH', YYYY: '2026', YY: '26', MM: '09', FY: '2627' };

/** Returns a problem with `pattern` for codes of `kind`, or null if it is usable. */
export function patternProblem(kind: CodeKind, pattern: string): string | null {
  const parts = pattern.match(PART) ?? [];
  if (parts.join('') !== pattern) return 'may only use capital letters, digits, dashes and {TOKENS}';
  let seq = 0;
  let longest = 0;
  for (const p of parts) {
    const m = /^\{([A-Z]+)(?::(\d))?\}$/.exec(p);
    if (!m) {
      longest += 1;
      continue;
    }
    const [, name, width] = m;
    if (name === 'SEQ') {
      seq += 1;
      if (width === '0') return '{SEQ:n} needs n from 1 to 9';
      longest += Math.max(Number(width ?? 1), 3);
    } else if (!TOKENS[kind].includes(name) || width) {
      return `{${name}${width ? `:${width}` : ''}} can't be used here (allowed: ${['SEQ', ...TOKENS[kind]].map((t) => `{${t}}`).join(' ')})`;
    } else {
      longest += SAMPLE[name].length;
    }
  }
  if (seq !== 1) return 'must contain {SEQ} (or {SEQ:n}) exactly once';
  if (longest > MAX_LENGTH[kind]) return `makes codes longer than ${MAX_LENGTH[kind]} characters`;
  if (longest < 2) return 'is too short';
  return null;
}

/** zod field for an optional pattern override ('' = use the default). */
export const patternField = (kind: CodeKind) =>
  z
    .string()
    .trim()
    .toUpperCase()
    .max(40)
    .superRefine((p, ctx) => {
      const problem = p === '' ? null : patternProblem(kind, p);
      if (problem) ctx.addIssue({ code: 'custom', message: `Pattern ${problem}` });
    });

export type TokenValues = Partial<Record<'BRANCH' | 'BOOK' | 'KIND', string>>;

function fill(pattern: string, values: TokenValues, now: Date, seq: (width: number) => string) {
  const day = dateKeyIST(now);
  const all: Record<string, string> = { ...values, YYYY: day.slice(0, 4), YY: day.slice(2, 4), MM: day.slice(5, 7), FY: financialYear(now) };
  return pattern.replace(/\{([A-Z]+)(?::(\d))?\}/g, (_, name: string, width?: string) => (name === 'SEQ' ? seq(Number(width ?? 1)) : (all[name] ?? '')));
}

export const renderCode = (pattern: string, values: TokenValues, n: number, now = new Date()) => fill(pattern, values, now, (w) => pad(n, w));

/** The catalogue number used by {BOOK}: stored on new books, parsed from older BOOK-000123 codes. */
export function bookNumber(book: DocumentSnapshot): string {
  const n = (book.get('number') as number | undefined) ?? Number(/(\d+)$/.exec(book.get('code') as string)?.[1] ?? 0);
  return pad(n, 6);
}

/**
 * Counter documents: codes whose fixed parts render the same share one
 * running number, so a pattern never repeats a code (and a pattern with {YY}
 * starts again at 1 each year). Books always share one catalogue number,
 * which {BOOK} relies on being unique. The first default patterns keep the
 * counters used before patterns were configurable, and a book's copies keep
 * counting on from its earlier copies under the current default too.
 */
function counterPath(kind: CodeKind, pattern: string, values: TokenValues, base: string, now: Date, bookCode?: string) {
  if (kind === 'book') return 'counters/books';
  if (kind === 'copy' && (pattern === LEGACY_PATTERNS.copy || pattern === DEFAULT_PATTERNS.copy)) return `${base}/copies-${bookCode}`;
  if (kind === 'member' && pattern === LEGACY_PATTERNS.member) return `${base}/members`;
  return `${base}/${kind}:${fill(pattern, values, now, () => '#')}`;
}

/**
 * Pattern and values for a new employee ID: the branch's employee pattern,
 * or for head-office staff (no branch) the organization's head-office
 * pattern and code (orgs/{o}.numbering.employee, orgs/{o}.headOfficeCode).
 */
export function employeeNumbering(branch: DocumentSnapshot | null, org: DocumentSnapshot | null): { pattern: string; values: TokenValues } {
  if (branch?.exists) return { pattern: branchPatterns(branch).employee, values: { BRANCH: branch.get('code') as string } };
  return {
    pattern: (org?.get('numbering.employee') as string | undefined) || DEFAULT_PATTERNS.employee,
    values: { BRANCH: (org?.get('headOfficeCode') as string | undefined) || HEAD_OFFICE_CODE },
  };
}

/** Patterns in effect at a branch (its overrides over the defaults). */
export function branchPatterns(branch: DocumentSnapshot | null): Record<BranchKind, string> {
  const own = (branch?.get('numbering') ?? {}) as Partial<Record<BranchKind, string>>;
  return Object.fromEntries(BRANCH_KINDS.map((k) => [k, own[k] || DEFAULT_PATTERNS[k]])) as Record<BranchKind, string>;
}

export async function bookPattern(tx: Transaction) {
  const snap = await tx.get(db.doc('config/numbering'));
  return (snap.get('book') as string | undefined) || DEFAULT_PATTERNS.book;
}

/**
 * Reserves `count` codes (a read — call before any writes; then `commit()`).
 * `taken(codes)` looks the candidates up and returns those already in use,
 * e.g. by records numbered under an earlier pattern.
 */
export async function reserveCodes(
  tx: Transaction,
  opts: {
    kind: CodeKind;
    pattern: string;
    values: TokenValues;
    /** Counter collection: `counters` (catalogue), `orgs/{o}/counters`, or a branch's for shelves. */
    base: string;
    count?: number;
    bookCode?: string;
    taken?: (codes: string[]) => Promise<string[]>;
  },
) {
  const now = new Date();
  const count = opts.count ?? 1;
  const counter = await reserveCounter(tx, counterPath(opts.kind, opts.pattern, opts.values, opts.base, now, opts.bookCode));
  const codes = Array.from({ length: count }, (_, i) => renderCode(opts.pattern, opts.values, counter.value + i, now));
  const clash = opts.taken ? await opts.taken(codes) : [];
  if (clash.length) {
    throw errors.conflict('CODE_TAKEN', `The numbering pattern ${opts.pattern} produced ${clash[0]}, which is already in use. Change the pattern in the numbering settings.`);
  }
  return { codes, number: counter.value, commit: () => counter.commit(count) };
}

/**
 * The running number of `code` when it reads as a code of this pattern today ({BRANCH} and the other tokens filled with
 * `values` and today's date): what comes before and after {SEQ} matches, and in between are digits, at least as many
 * as {SEQ:n} pads to (more only without a leading zero, as the counter would write them). Null: it isn't one.
 */
export function seriesNumberOf(pattern: string, values: TokenValues, code: string, now = new Date()): number | null {
  const marker = '\u0000';
  const filled = fill(pattern, values, now, () => marker);
  const at = filled.indexOf(marker);
  if (at < 0) return null;
  const head = filled.slice(0, at);
  const tail = filled.slice(at + 1);
  const width = Number(/\{SEQ(?::(\d))?\}/.exec(pattern)?.[1] ?? 1);
  if (code.length <= head.length + tail.length || !code.startsWith(head) || !code.endsWith(tail)) return null;
  const digits = code.slice(head.length, code.length - tail.length);
  if (![...digits].every((c) => c >= '0' && c <= '9') || digits.length < width) return null;
  if (digits.length > width && digits.startsWith('0')) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Keeps a number a record already had elsewhere (a member's number in an old system, imports/), where it reads as a
 * number of the series the record would be numbered from (`seriesNumberOf`) and no record has it: the counter then
 * moves past it, so the series never hands it out again. Reads only; `commit()` in the write phase. `kept` false:
 * the series doesn't allow it, and the record is numbered as any new one (`reserveCodes`).
 */
export async function keepCode(tx: Transaction, opts: { kind: CodeKind; pattern: string; values: TokenValues; base: string; code: string; taken: (codes: string[]) => Promise<string[]> }) {
  const now = new Date();
  const seq = seriesNumberOf(opts.pattern, opts.values, opts.code, now);
  if (seq === null) return { kept: false as const, why: 'SERIES' as const };
  const [counter, clash] = await Promise.all([reserveCounter(tx, counterPath(opts.kind, opts.pattern, opts.values, opts.base, now)), opts.taken([opts.code])]);
  if (clash.length) return { kept: false as const, why: 'TAKEN' as const };
  return {
    kept: true as const,
    code: opts.code,
    commit() {
      // Only forward: a number below the counter's next one was never handed out (or was given back), so it stays as it is.
      if (seq >= counter.value) counter.commit(seq - counter.value + 1);
    },
  };
}

/**
 * Giving back the number of a record deleted because it was added by mistake (core/recordDelete.ts): only when it is
 * the last number its counter issued, so the next record takes it and no gap is left. That is when the counter's next
 * number is one past it and that number, under the pattern in effect and on the day the record was made, renders as
 * the record's code. Anything else (a later record took the next number, the pattern or the branch's code changed
 * since) leaves the counter as it is: a number is never handed out while a record that has it exists. Reads only;
 * `commit()` in the write phase moves the counter back by one.
 */
export async function planCounterRollback(tx: Transaction, opts: { kind: CodeKind; pattern: string; values: TokenValues; base: string; at: Date; code: string; bookCode?: string }) {
  const path = counterPath(opts.kind, opts.pattern, opts.values, opts.base, opts.at, opts.bookCode);
  const snap = await tx.get(db.doc(path));
  const next = snap.get('next') as number | undefined;
  const last = typeof next === 'number' && next > 1 ? next - 1 : null;
  const rollsBack = last !== null && renderCode(opts.pattern, opts.values, last, opts.at) === opts.code;
  return {
    path,
    rollsBack,
    commit() {
      if (rollsBack) tx.update(snap.ref, { next: last });
    },
  };
}

/**
 * Codes for several requests of one kind in one transaction, such as copies of
 * several titles received together. Requests that share a counter take
 * consecutive numbers from it, so no two get the same code (calling
 * reserveCodes twice on one counter in a transaction would). Reads only; call
 * `commit()` in the write phase.
 */
export async function reserveCodeBatch(
  tx: Transaction,
  opts: {
    kind: CodeKind;
    pattern: string;
    base: string;
    requests: { values: TokenValues; count: number; bookCode?: string }[];
    taken?: (codes: string[]) => Promise<string[]>;
  },
) {
  const now = new Date();
  const paths = opts.requests.map((r) => counterPath(opts.kind, opts.pattern, r.values, opts.base, now, r.bookCode));
  const counters = await reserveCounters(tx, paths);
  const used = new Map<string, number>();
  const codes = opts.requests.map((r, i) => {
    const start = counters.get(paths[i])!.value + (used.get(paths[i]) ?? 0);
    used.set(paths[i], (used.get(paths[i]) ?? 0) + r.count);
    return Array.from({ length: r.count }, (_, k) => renderCode(opts.pattern, r.values, start + k, now));
  });
  const all = codes.flat();
  const clash = new Set(all).size !== all.length ? [all.find((c, i) => all.indexOf(c) !== i)!] : opts.taken ? await opts.taken(all) : [];
  if (clash.length) {
    throw errors.conflict('CODE_TAKEN', `The numbering pattern ${opts.pattern} produced ${clash[0]}, which is already in use. Change the pattern in the numbering settings.`);
  }
  return { codes, commit: () => counters.forEach((c, p) => c.commit(used.get(p)!)) };
}

// ------------------------------------------------------------------ GST document series

/**
 * A GST series' name, as an organization sets it (docs/INVOICES.md §3): 1 to 6 capital letters, digits, `/` and `-`,
 * starting with a letter or digit. The number is the series, the financial year, `/` and 5 digits (INV/2627/00001),
 * at most 16 characters as GST asks (rule 46) while a series issues fewer than 100,000 documents in a year.
 */
export const SERIES_SHAPE = /^[A-Z0-9][A-Z0-9/-]{0,5}$/;

/** A GST document's number: INV/ + 2627 + / + 00012. */
export const seriesNumber = (series: string, fy: string, seq: number) => `${series}${fy}/${pad(seq, 5)}`;

/**
 * Reserves the next number of a GST series (a read: call before any writes, then `commit()`). Each registration
 * (GSTIN), series and financial year counts on its own from 1, and a number is taken only in the transaction that
 * issues its document, so the numbers run without gaps: two payments at once each read the counter and the second's
 * transaction runs again with the first's number taken. A document issued is never removed, so no number is ever
 * handed back.
 */
export async function reserveSeriesNumber(tx: Transaction, opts: { base: string; gstin: string; series: string; at: Date }) {
  const fy = financialYear(opts.at);
  // A document id can't hold "/": the series' slashes become "_", which a series itself can't contain.
  const counter = await reserveCounter(tx, `${opts.base}/gst:${opts.gstin}:${opts.series.replace(/\//g, '_')}:${fy}`);
  return { fy, seq: counter.value, number: seriesNumber(opts.series, fy, counter.value), commit: () => counter.commit(1) };
}

/** Finds which of `codes` already exist in `collection` (field `code`). */
export async function existingCodes(tx: Transaction, collection: string, codes: string[]) {
  const chunks: string[][] = [];
  for (let i = 0; i < codes.length; i += 30) chunks.push(codes.slice(i, i + 30));
  // Read together; kept in the order asked, so the first clash reported is always the same one.
  const snaps = await Promise.all(chunks.map((c) => tx.get(db.collection(collection).where('code', 'in', c))));
  return snaps.flatMap((snap) => snap.docs.map((d) => d.get('code') as string));
}
