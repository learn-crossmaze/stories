// Reads the sheets of an Excel (.xlsx) or CSV file into rows of text, in the browser, with no library: an
// .xlsx file is a zip of XML files, unpacked here with the browser's own DecompressionStream. Enough for a list of
// ISBNs from a publisher's or supplier's order (text, numbers, shared strings); formulas are read as their last
// saved value. Older .xls files (Excel 97-2003) are not read: save them as .xlsx or CSV first.

export class SpreadsheetError extends Error {}

const text = new TextDecoder();

/** The most a workbook may unpack to: a small file can be made to unpack to any size. */
const MAX_UNPACKED = 80_000_000;

/** The files inside a zip, by name (only the "stored" and "deflate" methods, which is all Excel writes). */
async function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: the last 0x06054b50 within the final 64 KB.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new SpreadsheetError('not a zip');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out = new Map<string, string>();
  let unpacked = 0;
  const take = (n: number) => {
    unpacked += n;
    if (unpacked > MAX_UNPACKED) throw new SpreadsheetError('too big');
  };
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new SpreadsheetError('bad zip');
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = text.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) (take(data.length), out.set(name, text.decode(data)));
    else if (method === 8) {
      const stream = new Response(data.slice()).body!.pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let body = '';
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        take(part.value.length);
        body += decoder.decode(part.value, { stream: true });
      }
      out.set(name, body + decoder.decode());
    } else throw new SpreadsheetError('unsupported zip');
  }
  return out;
}

/** "B12" → column index 1. */
const columnOf = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export interface Sheet {
  name: string;
  rows: string[][];
}

async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const files = await unzip(bytes, (n) => n === 'xl/sharedStrings.xml' || n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
  const shared = files.has('xl/sharedStrings.xml')
    ? [...parse(files.get('xl/sharedStrings.xml')!).getElementsByTagName('si')].map((si) => [...si.getElementsByTagName('t')].map((t) => t.textContent ?? '').join(''))
    : [];
  // In the workbook's own order (the first sheet's file is not always sheet1.xml).
  const wb = files.get('xl/workbook.xml');
  const rels = files.get('xl/_rels/workbook.xml.rels');
  const listed: { name: string; xml: string }[] = [];
  if (wb && rels) {
    const targets = new Map([...parse(rels).getElementsByTagName('Relationship')].map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
    for (const el of parse(wb).getElementsByTagName('sheet')) {
      const rid = el.getAttribute('r:id') ?? el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const target = targets.get(rid);
      const xml = target ? files.get('xl/' + target.replace(/^\/?xl\//, '').replace(/^\//, '')) : undefined;
      if (xml) listed.push({ name: el.getAttribute('name') ?? '', xml });
    }
  }
  if (!listed.length) for (const [name, xml] of files) if (name.startsWith('xl/worksheets/')) listed.push({ name: '', xml });
  if (!listed.length) throw new SpreadsheetError('no sheet');
  return listed.map(({ name, xml }) => ({ name, rows: rowsOf(parse(xml), shared) }));
}

function rowsOf(sheet: Document, shared: string[]): string[][] {
  const rows: string[][] = [];
  for (const row of sheet.getElementsByTagName('row')) {
    const cells: string[] = [];
    let next = 0;
    for (const c of row.getElementsByTagName('c')) {
      const ref = c.getAttribute('r');
      const col = ref ? columnOf(ref) : next;
      next = col + 1;
      const type = c.getAttribute('t');
      const v = c.getElementsByTagName('v')[0]?.textContent ?? '';
      cells[col] = type === 's' ? (shared[Number(v)] ?? '') : type === 'inlineStr' ? [...c.getElementsByTagName('t')].map((t) => t.textContent ?? '').join('') : v;
    }
    rows.push(Array.from(cells, (x) => (x ?? '').trim()));
  }
  return rows;
}

/** What separates the cells: the mark that gives the most columns on the most of the first lines (a title may stand above them). */
function separatorOf(body: string): string {
  const lines = body
    .slice(0, 200_000)
    .replace(/"[^"]*"/g, '')
    .split(/\r?\n|\r/)
    .filter((l) => l.trim())
    .slice(0, 40);
  const score = (sep: string) => {
    const counts = new Map<number, number>();
    for (const line of lines) {
      const more = line.split(sep).length - 1;
      if (more) counts.set(more, (counts.get(more) ?? 0) + 1);
    }
    return Math.max(0, ...[...counts].map(([more, times]) => more * times));
  };
  return [',', ';', '\t'].map((sep) => ({ sep, score: score(sep) })).sort((a, b) => b.score - a.score)[0].sep;
}

/** CSV (comma, semicolon or tab separated, quotes allowed), as Excel saves it. */
export function parseCsv(src: string): string[][] {
  const body = src.replace(/^\ufeff/, '');
  const sep = separatorOf(body);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') ((cell += '"'), i++);
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) (row.push(cell.trim()), (cell = ''));
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) (row.push(cell.trim()), rows.push(row));
  return rows.filter((r) => r.some(Boolean));
}

/** "EncryptedPackage" as an old-style container spells it: an .xlsx saved with a password. */
function hasPassword(bytes: Uint8Array): boolean {
  const mark = [...'EncryptedPackage'].flatMap((ch) => [ch.charCodeAt(0), 0]);
  for (let i = bytes.indexOf(mark[0]); i >= 0; i = bytes.indexOf(mark[0], i + 1)) if (mark.every((b, k) => bytes[i + k] === b)) return true;
  return false;
}

/** Every sheet of an .xlsx file in its order, or a .csv / .txt file as one sheet, as rows of text. */
export async function readWorkbook(file: Blob | Uint8Array): Promise<Sheet[]> {
  const bytes = file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) return readXlsx(bytes);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new SpreadsheetError(hasPassword(bytes) ? 'password' : 'xls');
  return [{ name: '', rows: parseCsv(text.decode(bytes)) }];
}

/** The first sheet of an .xlsx file, or a .csv / .txt file, as rows of text. */
export const readSpreadsheet = async (file: File): Promise<string[][]> => (await readWorkbook(file))[0].rows;
