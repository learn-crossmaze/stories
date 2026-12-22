// A small Excel (.xlsx) and CSV writer for lists saved from the console, in the browser and with no library (the idea of
// LITMUS's src/platform/xlsx.ts). An .xlsx file is a zip of a few XML files: text goes in as inline strings (never
// formulas), numbers as numbers, the heading row in bold and kept in view, with column widths. The zip is "stored"
// (not compressed), which Excel, LibreOffice and Google Sheets all open, so no compression code is needed.

export type Cell = string | number | null | undefined;

export interface Sheet {
  /** The tab's name (Excel allows 31 characters, and none of : \ / ? * [ ]). */
  name: string;
  rows: Cell[][];
  /** Rows (from 1) in bold; the first row is the heading row by default. */
  boldRows?: number[];
  /** Column widths in characters, from column A; worked out from the contents when left out. */
  widths?: number[];
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const xml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Characters XML 1.0 does not allow.
    // eslint-disable-next-line no-control-regex -- removing these control characters is the point of this line
    .replace(/[\u0000-\u0008\v\f\u000e-\u001f\ufffe\uffff]/g, '');

/** 0 → A, 25 → Z, 26 → AA. */
export const columnName = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : columnName(Math.floor(i / 26) - 1) + columnName(i % 26));

/** A tab name Excel accepts. */
export const sheetName = (name: string) =>
  name
    .replace(/[:\\/?*[\]]/g, ' ')
    .trim()
    .slice(0, 31) || 'Sheet1';

/** Widths from the longest value in each column (between 8 and 60 characters). */
function autoWidths(rows: Cell[][]): number[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((v, c) => (widths[c] = Math.max(widths[c] ?? 8, Math.min(60, String(v ?? '').length + 2))));
  return widths;
}

function sheetXml(s: Sheet): string {
  const bold = new Set(s.boldRows ?? [1]);
  const rows = s.rows
    .map((row, r) => {
      const style = bold.has(r + 1) ? ' s="1"' : '';
      const cells = row
        .map((v, c) => {
          if (v === null || v === undefined || v === '') return '';
          const ref = `${columnName(c)}${r + 1}`;
          if (typeof v === 'number') return Number.isFinite(v) ? `<c r="${ref}"${style}><v>${v}</v></c>` : '';
          return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  const widths = s.widths ?? autoWidths(s.rows);
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  // The heading row stays in view while scrolling down.
  const frozen = s.rows.length > 1 ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${frozen}${cols}<sheetData>${rows}</sheetData></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** The workbook's parts, by path. */
export function xlsxParts(sheet: Sheet): Record<string, string> {
  return xlsxBookParts([sheet]);
}

/**
 * The parts of a workbook of several sheets, in order (a workbook for the CA: a summary, then the details). Sheet names
 * must differ once shortened to Excel's 31 characters; a repeat gets a number.
 */
export function xlsxBookParts(sheets: readonly Sheet[]): Record<string, string> {
  const seen = new Set<string>();
  const names = sheets.map((s, i) => {
    let name = sheetName(s.name);
    if (seen.has(name.toLowerCase())) name = sheetName(`${name.slice(0, 27)} ${i + 1}`);
    seen.add(name.toLowerCase());
    return name;
  });
  const parts: Record<string, string> = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names
      .map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  sheets.forEach((s, i) => (parts[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(s)));
  return parts;
}

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of the files, stored as they are (no compression), with UTF-8 names. */
export function zipStored(files: Record<string, string | Uint8Array>): Uint8Array<ArrayBuffer> {
  const utf8 = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? utf8.encode(content) : content;
    const nameBytes = utf8.encode(name);
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true); // version needed
    head.setUint16(6, 0x0800, true); // UTF-8 names
    head.setUint16(8, 0, true); // stored
    head.setUint16(10, 0, true); // time
    head.setUint16(12, 0x21, true); // date: 1980-01-01
    head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, data.length, true);
    head.setUint16(26, nameBytes.length, true);
    head.setUint16(28, 0, true);
    parts.push(new Uint8Array(head.buffer), nameBytes, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true); // version made by
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, 0, true);
    dir.setUint16(14, 0x21, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const dirSize = central.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  const count = Object.keys(files).length;
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of all) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/** The sheet as an .xlsx file's bytes. */
export const xlsxBytes = (sheet: Sheet): Uint8Array<ArrayBuffer> => zipStored(xlsxParts(sheet));
/** A workbook of several sheets as an .xlsx file's bytes. */
export const xlsxBookBytes = (sheets: readonly Sheet[]): Uint8Array<ArrayBuffer> => zipStored(xlsxBookParts(sheets));

/**
 * Rows as CSV, as Excel saves it (comma separated, CRLF line ends). A value that starts like a formula (= + - @, or a
 * tab or a carriage return) gets a leading apostrophe, so the spreadsheet shows it as text and never runs it.
 */
export function csvText(rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    let s = v ?? '';
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Saves bytes or text as a file the person downloads. */
export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type ExportFormat = 'xlsx' | 'csv';

/** Saves a sheet as an Excel or a CSV file (`baseName` without the extension); gives the file's full name. */
export function saveSheet(format: ExportFormat, baseName: string, sheet: Sheet): string {
  const fileName = `${baseName}.${format}`;
  // A byte order mark first, so Excel reads the CSV as UTF-8 (₹, names in other scripts).
  const blob = format === 'xlsx' ? new Blob([xlsxBytes(sheet)], { type: XLSX_TYPE }) : new Blob([`\ufeff${csvText(sheet.rows)}`], { type: 'text/csv;charset=utf-8' });
  saveBlob(blob, fileName);
  return fileName;
}
