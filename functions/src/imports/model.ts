import { createHash } from 'node:crypto';

import { type DocumentData, Timestamp } from 'firebase-admin/firestore';

import { normalizeIsbn } from '../catalogue/isbn.js';
import { db } from '../core/firebase.js';
import type { ImportStatus } from '../machines/imports.js';
import { importKey, memberImportKey } from '../members/model.js';

// Importing from an old system (docs/IMPORT.md): what each kind of file holds, how its cells are read, and where a
// batch keeps its rows. The browser reads the Excel or CSV file and sends its rows by field; nothing here reads files.

export const IMPORT_KINDS = ['MEMBERS', 'SUBSCRIPTIONS', 'DEPOSITS', 'LOANS'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** The fields of each kind of file, in the template's column order (the web names the columns, apps/web strings). */
export const IMPORT_FIELDS = {
  MEMBERS: ['oldNumber', 'fullName', 'dob', 'phone', 'email', 'branch', 'guardianOldNumber', 'relationship', 'addressLine1', 'addressLine2', 'city', 'state', 'pinCode', 'joinedOn'],
  SUBSCRIPTIONS: ['oldNumber', 'plan', 'startDate', 'endDate', 'amountPaid'],
  DEPOSITS: ['oldNumber', 'amount', 'paidOn'],
  LOANS: ['oldNumber', 'barcode', 'isbn', 'title', 'issuedOn', 'dueOn'],
} as const satisfies Record<ImportKind, readonly string[]>;
export type ImportField = (typeof IMPORT_FIELDS)[ImportKind][number];

/** Fields every row of the kind must have (others depend on the row: a phone for an adult, a barcode or an ISBN). */
export const REQUIRED: Record<ImportKind, readonly string[]> = {
  MEMBERS: ['oldNumber', 'fullName', 'dob', 'branch'],
  SUBSCRIPTIONS: ['oldNumber', 'plan', 'startDate', 'endDate', 'amountPaid'],
  DEPOSITS: ['oldNumber', 'amount'],
  LOANS: ['oldNumber', 'issuedOn'],
};

/** Most rows in one file: a bigger list is split into several files. */
export const MAX_ROWS = 20_000;
/** The highest row number a file's row may have: its line in the file, empty lines counted (rowRef pads to 6 digits). */
export const MAX_LINE = 100_000;
/** Most rows sent in one call while a file is being uploaded. */
export const ROWS_PER_CALL = 200;

export type Cells = Partial<Record<string, string>>;

export type RowState = 'NEW' | 'OK' | 'WARN' | 'PROBLEM' | 'DONE' | 'SKIPPED' | 'FAILED' | 'ROLLED_BACK' | 'KEPT';

export interface Issue {
  /** The field it is about (null: the row as a whole). */
  field: string | null;
  level: 'PROBLEM' | 'WARNING';
  message: string;
  /** How to put it right in the file. */
  fix: string;
}

export interface ImportBatch {
  kind: ImportKind;
  fileName: string;
  rowCount: number;
  /** The row number of the file's last row (rows are numbered by their line, so it can be more than `rowCount`). */
  lastRow: number;
  received: number;
  options: { keepNumbers: boolean };
  status: ImportStatus;
  phase: Phase | null;
  counts: Partial<Record<RowState | 'issues', number>>;
  progress: { done: number; total: number };
  cursor: number;
  createdBy: string;
  /** Who started the step the job is on (check, import, rollback): an Upcoming module works only for a Super Admin (D94). */
  startedBy?: string;
}

/** The steps the job works through, each over the rows in turn (imports/job.ts). */
export type Phase = 'KEYS' | 'ROWS' | 'APPLY' | 'VERIFY' | 'UNDO';

export const batchesCol = (orgId: string) => db.collection(`orgs/${orgId}/imports`);
export const batchRef = (orgId: string, batchId: string) => batchesCol(orgId).doc(batchId);
export const rowsCol = (orgId: string, batchId: string) => db.collection(`orgs/${orgId}/imports/${batchId}/importRows`);
/** Rows are named by their row number, so the same row sent twice is one document. */
export const rowRef = (orgId: string, batchId: string, n: number) => rowsCol(orgId, batchId).doc(String(n).padStart(6, '0'));
/** What the file holds more than once: the first row with a value keeps it (imports/check.ts). */
export const seenRef = (orgId: string, batchId: string, key: string) => db.doc(`orgs/${orgId}/imports/${batchId}/seen/${key}`);
/** A slice of work for the job: each one's creation runs the next slice (index.ts `imports.work`). */
export const tasksCol = (orgId: string) => db.collection(`orgs/${orgId}/importTasks`);
/** Batches the job is working on, for the maintenance job to pick up one whose slice stopped (imports/job.ts). */
export const workingRef = (orgId: string, batchId: string) => db.doc(`importsWorking/${orgId}_${batchId}`);

/** The row's key in the import index (members/model.ts `importKeyRef`): the same row is never brought in twice. */
export function rowKey(kind: ImportKind, c: Cells): string {
  const v = (f: string) => (c[f] ?? '').trim();
  switch (kind) {
    case 'MEMBERS':
      return memberImportKey(v('oldNumber'));
    case 'SUBSCRIPTIONS':
      return importKey('s', v('oldNumber'), v('startDate'), v('endDate'), v('plan'));
    case 'DEPOSITS':
      return importKey('d', v('oldNumber'));
    case 'LOANS':
      return importKey('l', v('oldNumber'), v('barcode') || isbnOf(v('isbn')) || v('isbn'), v('issuedOn'));
  }
}

/** A short name for a value the file must hold once (a phone number, a barcode) in the batch's `seen` list. */
export const seenKey = (what: string, value: string) => `${what}_${createHash('sha256').update(value.trim().toUpperCase()).digest('hex').slice(0, 32)}`;

export const isbnOf = (raw: string) => (raw ? normalizeIsbn(raw) : null);

const pad2 = (n: number) => String(n).padStart(2, '0');

/** A real calendar date as YYYY-MM-DD, or null. */
function ymd(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

const EXCEL_DAY0 = Date.UTC(1899, 11, 30);

/**
 * A date as old systems write it: 2024-03-31, 31/03/2024, 31-03-2024, 31.03.2024 (day first, as in India), or the
 * number Excel keeps a date as (days since 30 December 1899). Only a 5-digit number up to a year from now counts as
 * one (every day since May 1927): a 4-digit one is a year written alone ("2019"), which is not a date. Null: not a date.
 */
export function parseDate(raw: string | undefined, now = Date.now()): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return ymd(Number(m[3]), Number(m[2]), Number(m[1]));
  if (/^\d{5}$/.test(s)) {
    const at = EXCEL_DAY0 + Number(s) * 86_400_000;
    if (at > now + 366 * 86_400_000) return null;
    const t = new Date(at);
    return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  return null;
}

/** India midnight at the start of a YYYY-MM-DD date. */
export const istMidnight = (date: string) => Timestamp.fromMillis(Date.parse(`${date}T00:00:00+05:30`));

/**
 * An amount in rupees as written in a file (1500, 1,500.50, ₹ 1500, Rs. 1500) in whole paise, read as text so no
 * fraction is ever rounded (core/money.ts). Null: not an amount, or more than two places after the point.
 */
export function parseRupees(raw: string | undefined): number | null {
  const s = (raw ?? '')
    .trim()
    .replace(/^(₹|rs\.?|inr)\s*/i, '')
    .replace(/,/g, '');
  const [rupees, paise = '', ...more] = s.split('.');
  if (more.length || !/^\d{1,9}$/.test(rupees) || !/^\d{0,2}$/.test(paise) || (s.includes('.') && !paise)) return null;
  return Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
}

/** Whole months from one date to another, when the second is that many calendar months on (else null). */
export function monthsBetween(from: string, to: string): number | null {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const months = (ty - fy) * 12 + (tm - fm);
  return Math.abs(td - fd) <= 3 && months > 0 ? months : null;
}

/** Cells as stored: every value trimmed, empty ones left out, at most 200 characters each. */
export function cleanCells(kind: ImportKind, cells: Record<string, string>): Cells {
  const out: Cells = {};
  for (const f of IMPORT_FIELDS[kind] as readonly string[]) {
    const v = (cells[f] ?? '').trim();
    if (v) out[f] = v.slice(0, 200);
  }
  return out;
}

/**
 * A record's fingerprint as the import wrote it, to tell at a rollback whether anything changed it since: its fields
 * (leaving out `skip`, the times the server filled in), in a fixed order, hashed. Times count by their instant.
 */
export function fingerprint(data: DocumentData | undefined, skip: readonly string[] = []): string {
  const stable = (v: unknown): unknown => {
    if (v instanceof Timestamp) return { t: v.toMillis() };
    if (Array.isArray(v)) return v.map(stable);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
          .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  const kept = Object.fromEntries(Object.entries(data ?? {}).filter(([k]) => !skip.includes(k)));
  return createHash('sha256')
    .update(JSON.stringify(stable(kept)))
    .digest('hex');
}

/** The times written as the server's clock, left out of a fingerprint. */
export const SERVER_TIMES = ['createdAt', 'updatedAt', 'activatedAt'] as const;
