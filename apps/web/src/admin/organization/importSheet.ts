import { type Cells, IMPORT_FIELDS, type ImportField, type ImportKind, type ImportRow, MAX_LINE, MAX_ROWS, REQUIRED } from '../../data/imports';
import type { Sheet } from '../../shared/xlsx';
import { im } from '../../strings/imports';

// The import's files (docs/IMPORT.md §3): a template per kind, its heading row read back into the columns the server
// knows, and the check's report as a sheet to fix the file from. Pure, so it is tested without a browser.

/** A heading as compared: letters and digits only, in lower case ("Old member no." → "oldmemberno"). */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Other headings the old systems' exports often use for a column, besides its own name and its label. */
const ALSO: Partial<Record<ImportField, string[]>> = {
  oldNumber: ['membernumber', 'memberno', 'membershipnumber', 'membershipno', 'memberid', 'cardnumber'],
  fullName: ['name', 'membername'],
  dob: ['dateofbirth', 'birthdate', 'birthday'],
  phone: ['mobile', 'mobilenumber', 'phonenumber', 'contactnumber', 'whatsapp'],
  email: ['emailaddress', 'emailid'],
  branch: ['branchcode', 'branchname', 'homebranch'],
  guardianOldNumber: ['guardiannumber', 'parentnumber', 'parentmembernumber'],
  addressLine1: ['address', 'address1'],
  addressLine2: ['address2'],
  pinCode: ['pin', 'pincode', 'postalcode', 'zip'],
  joinedOn: ['joined', 'joiningdate', 'membersince'],
  plan: ['planname'],
  startDate: ['start', 'from', 'startedon'],
  endDate: ['end', 'to', 'validtill', 'validuntil', 'expiry', 'expirydate'],
  amountPaid: ['paid', 'amount'],
  amount: ['deposit', 'depositamount'],
  paidOn: ['date', 'depositdate'],
  barcode: ['copy', 'copycode', 'accessionnumber', 'accessionno'],
  issuedOn: ['issued', 'issuedate', 'borrowedon'],
  dueOn: ['due', 'duedate', 'returnby'],
};

/** The template for a kind: its heading row (the labels people read) and an example row or two. */
export function templateSheet(kind: ImportKind): Sheet {
  const fields = IMPORT_FIELDS[kind] as readonly ImportField[];
  return {
    name: im.kindLabel[kind],
    rows: [fields.map((f) => im.field[f]), ...im.example[kind].map((row) => fields.map((f) => (row as Cells)[f] ?? ''))],
  };
}

export interface ReadFile {
  /** The rows to send, numbered as in the file (the heading is row 1). */
  rows: { n: number; cells: Cells }[];
  /** Headings that match no column (left out). */
  ignored: string[];
  /** Columns every row needs that the file doesn't have. */
  missing: ImportField[];
  /** What stops the file from being sent at all, in plain words. */
  problem: string | null;
}

/** Reads a file's rows (heading first, as shared/spreadsheet.ts gives them) into the kind's columns. */
export function readImportFile(kind: ImportKind, table: string[][]): ReadFile {
  const fields = IMPORT_FIELDS[kind] as readonly ImportField[];
  const [heading = [], ...body] = table;
  const columns = new Map<number, ImportField>();
  const ignored: string[] = [];
  heading.forEach((h, i) => {
    const key = squash(h);
    if (!key) return;
    const field = fields.find((f) => squash(f) === key || squash(im.field[f]) === key || ALSO[f]?.includes(key));
    if (field && ![...columns.values()].includes(field)) columns.set(i, field);
    else ignored.push(h.trim());
  });
  const missing = REQUIRED[kind].filter((f) => ![...columns.values()].includes(f));
  const rows = body
    .map((cells, i) => {
      const out: Cells = {};
      for (const [col, field] of columns) {
        const v = (cells[col] ?? '').trim();
        if (v) out[field] = v;
      }
      return { n: i + 2, cells: out };
    })
    .filter((r) => Object.keys(r.cells).length > 0);
  const problem = !columns.size
    ? im.fileNoColumns
    : missing.length
      ? im.fileMissing(missing.map((f) => im.field[f]))
      : !rows.length
        ? im.fileEmpty
        : rows.length > MAX_ROWS
          ? im.fileTooBig(MAX_ROWS)
          : rows[rows.length - 1].n > MAX_LINE
            ? im.fileTooLong(MAX_LINE)
            : null;
  return { rows, ignored, missing, problem };
}

/** The check's report as a sheet: one line per problem or warning, with its row, column and how to fix it. */
export function reportSheet(rows: ImportRow[]): Sheet {
  const lines: string[][] = [];
  for (const r of rows) {
    for (const i of r.issues) {
      lines.push([String(r.n), i.field ? (im.field[i.field as ImportField] ?? i.field) : '', i.level === 'PROBLEM' ? im.levelProblem : im.levelWarning, i.message, i.fix]);
    }
    if (r.error) lines.push([String(r.n), '', im.levelProblem, r.error, im.fixFailed]);
    if (r.blocker) lines.push([String(r.n), '', im.levelKept, r.blocker, '']);
  }
  return { name: im.reportSheetName, rows: [[im.colRow, im.colColumn, im.colLevel, im.colProblem, im.colFix], ...lines], widths: [6, 22, 12, 60, 60] };
}

export const reportName = (kind: ImportKind, fileName: string) =>
  `${im.reportFile}-${kind.toLowerCase()}-${fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9-]+/gi, '-')
    .slice(0, 40)}`;
