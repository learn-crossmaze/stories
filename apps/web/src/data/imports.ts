// Importing from an old system (docs/IMPORT.md): a file's rows are sent in parts, checked (changing nothing), then
// imported by a job on the server, a part at a time, and rolled back while nothing has happened to what came in.
// Server: functions/src/imports. The column list matches functions/src/imports/model.ts IMPORT_FIELDS.
import { call, command } from './api';

export const IMPORT_KINDS = ['MEMBERS', 'SUBSCRIPTIONS', 'DEPOSITS', 'LOANS'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const IMPORT_FIELDS = {
  MEMBERS: ['oldNumber', 'fullName', 'dob', 'phone', 'email', 'branch', 'guardianOldNumber', 'relationship', 'addressLine1', 'addressLine2', 'city', 'state', 'pinCode', 'joinedOn'],
  SUBSCRIPTIONS: ['oldNumber', 'plan', 'startDate', 'endDate', 'amountPaid'],
  DEPOSITS: ['oldNumber', 'amount', 'paidOn'],
  LOANS: ['oldNumber', 'barcode', 'isbn', 'title', 'issuedOn', 'dueOn'],
} as const satisfies Record<ImportKind, readonly string[]>;
export type ImportField = (typeof IMPORT_FIELDS)[ImportKind][number];

/** Columns every row of the kind must have (others depend on the row: a phone for an adult, a barcode or an ISBN). */
export const REQUIRED: Record<ImportKind, readonly ImportField[]> = {
  MEMBERS: ['oldNumber', 'fullName', 'dob', 'branch'],
  SUBSCRIPTIONS: ['oldNumber', 'plan', 'startDate', 'endDate', 'amountPaid'],
  DEPOSITS: ['oldNumber', 'amount'],
  LOANS: ['oldNumber', 'issuedOn'],
};

/** Most rows in one file, its most lines, and most rows in one call while it is sent (the server's MAX_ROWS, MAX_LINE and ROWS_PER_CALL). */
export const MAX_ROWS = 20_000;
export const MAX_LINE = 100_000;
export const ROWS_PER_CALL = 200;

export type ImportStatus = 'STAGING' | 'CHECKING' | 'CHECKED' | 'IMPORTING' | 'DONE' | 'ROLLING_BACK' | 'ROLLED_BACK' | 'CANCELLED' | 'STOPPED';
export type RowState = 'NEW' | 'OK' | 'WARN' | 'PROBLEM' | 'DONE' | 'SKIPPED' | 'FAILED' | 'ROLLED_BACK' | 'KEPT';
/** The statuses in which the server's job works on an import (the page asks again until it leaves them). */
export const WORKING: readonly ImportStatus[] = ['CHECKING', 'IMPORTING', 'ROLLING_BACK'];
/** The statuses a Super Admin may stop, when the job is stuck on them (`imports-stop`). */
export const STOPPABLE: readonly ImportStatus[] = ['IMPORTING', 'ROLLING_BACK'];

export interface ImportBatch {
  batchId: string;
  kind: ImportKind;
  fileName: string;
  rowCount: number;
  keepNumbers: boolean;
  status: ImportStatus;
  phase: string | null;
  counts: Partial<Record<RowState, number>>;
  progress: { done: number; total: number };
  rollbackRefused: { count: number; rows: { n: number; reason: string }[] } | null;
  reason: string | null;
  /** Stopped by a Super Admin: from which status, why, by whom and when. */
  stopped: { from: ImportStatus; reason: string; byEmail: string | null; at: number | null } | null;
  createdByEmail: string | null;
  createdAt: number | null;
  checkedAt: number | null;
  importedAt: number | null;
  rolledBackAt: number | null;
  heartbeatAt: number | null;
}

export interface ImportIssue {
  field: string | null;
  level: 'PROBLEM' | 'WARNING';
  message: string;
  fix: string;
}

export interface ImportRow {
  n: number;
  cells: Partial<Record<string, string>>;
  state: RowState;
  issues: ImportIssue[];
  error: string | null;
  blocker: string | null;
  memberId: string | null;
}

export type Cells = Partial<Record<ImportField, string>>;

export const listImports = (orgId: string) => call<{ imports: ImportBatch[] }>('imports-list', { orgId }).then((r) => r.imports);
export const getImport = (orgId: string, batchId: string) => call<ImportBatch>('imports-get', { orgId, batchId });
export const importRows = (orgId: string, batchId: string, opts: { state?: RowState; after?: number; limit?: number } = {}) =>
  call<{ rows: ImportRow[]; next: number | null }>('imports-rows', { orgId, batchId, ...opts });

/** Every row of an import in one state (page after page). */
export async function allRows(orgId: string, batchId: string, state: RowState): Promise<ImportRow[]> {
  const out: ImportRow[] = [];
  let after = 0;
  for (;;) {
    const page = await importRows(orgId, batchId, { state, after, limit: 500 });
    out.push(...page.rows);
    if (page.next === null) return out;
    after = page.next;
  }
}

/**
 * Starts an import of `rows` (numbered as in the file: the heading is row 1, and empty lines leave gaps) and sends them
 * in parts; `onSent` says how many have gone. The server is told how many rows will come and the number of the last,
 * which is past the count. Sending a part again is harmless (a row is kept by its number), so a failed upload is
 * resumed by calling `sendRows` again with the same rows.
 */
export async function startImport(orgId: string, kind: ImportKind, fileName: string, rows: { n: number; cells: Cells }[], keepNumbers: boolean, onSent: (n: number) => void) {
  const lastRow = rows.reduce((max, r) => Math.max(max, r.n), 0);
  const { batchId } = await command<{ batchId: string }>('imports-create', { orgId, kind, fileName, rowCount: rows.length, lastRow, keepNumbers });
  await sendRows(orgId, batchId, rows, onSent);
  return batchId;
}

export async function sendRows(orgId: string, batchId: string, rows: { n: number; cells: Cells }[], onSent: (n: number) => void) {
  for (let i = 0; i < rows.length; i += ROWS_PER_CALL) {
    const part = rows.slice(i, i + ROWS_PER_CALL);
    await command('imports-addRows', { orgId, batchId, rows: part });
    onSent(i + part.length);
  }
}

export const checkImport = (orgId: string, batchId: string) => command<{ status: ImportStatus }>('imports-check', { orgId, batchId });
export const runImport = (orgId: string, batchId: string) => command<{ status: ImportStatus }>('imports-run', { orgId, batchId });
export const cancelImport = (orgId: string, batchId: string) => command<{ status: ImportStatus }>('imports-cancel', { orgId, batchId });
export const stopImport = (orgId: string, batchId: string, reason: string) => command<{ status: ImportStatus }>('imports-stop', { orgId, batchId, reason });
export const rollBackImport = (orgId: string, batchId: string, reason: string) => command<{ status: ImportStatus }>('imports-rollback', { orgId, batchId, reason });
