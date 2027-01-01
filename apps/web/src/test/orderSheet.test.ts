import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { readSheets, SHEET_TEMPLATE } from '../admin/catalogue/isbnSheet';
import { parseCsv, readSpreadsheet, readWorkbook, type Sheet, SpreadsheetError } from '../shared/spreadsheet';

// A minimal .xlsx (a zip of XML files), as Excel writes it: shared strings plus numbers.
function zip(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, body] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const data = deflateRawSync(Buffer.from(body));
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, body.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, body.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...locals, ...centrals, end];
  const out = new Uint8Array(all.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of all) (out.set(a, at), (at += a.length));
  return out;
}

const xlsx = () =>
  zip({
    'xl/workbook.xml': '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Order" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Title</t></si><si><t>ISBN</t></si><si><t>Qty</t></si><si><t>MRP</t></si><si><t>Matilda</t></si><si><t>978-0-14-032872-1</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c><c r="C2"><v>3</v></c><c r="D2"><v>299</v></c></row>' +
      '<row r="3"><c r="A3" t="inlineStr"><is><t>The Hobbit</t></is></c><c r="B3"><v>9780261102217</v></c><c r="C3"><v>2</v></c></row>' +
      '<row r="4"><c r="A4" t="inlineStr"><is><t>No ISBN here</t></is></c><c r="C4"><v>1</v></c></row>' +
      '</sheetData></worksheet>',
  });
const file = (bytes: Uint8Array | string, name: string) => new File([bytes as BlobPart], name);
const sheet = (rows: string[][], name = ''): Sheet => ({ name, rows });
const csv = (text: string) => readSheets([sheet(parseCsv(text))]);
/** ISBN, copies and price of each book, and what to look at. */
const short = (reading: ReturnType<typeof readSheets>) => reading.books.map((b) => ({ isbn: b.isbn, quantity: b.quantity, price: b.price, ...(b.checks.length ? { checks: b.checks } : {}) }));

describe('order spreadsheets', () => {
  it('reads an Excel file: finds the ISBN, quantity, price and title columns by their headings', async () => {
    const rows = await readSpreadsheet(file(xlsx(), 'order.xlsx'));
    expect(rows[1]).toEqual(['Matilda', '978-0-14-032872-1', '3', '299']);
    const reading = readSheets(await readWorkbook(file(xlsx(), 'order.xlsx')));
    expect(short(reading)).toEqual([
      { isbn: '9780140328721', quantity: 3, price: 299 },
      { isbn: '9780261102217', quantity: 2, price: null },
    ]);
    expect(reading.books.map((b) => b.title)).toEqual(['Matilda', 'The Hobbit']);
    // The row without an ISBN is listed as left out, not dropped.
    expect(reading.leftOut).toEqual([{ text: 'No ISBN here 1', reason: 'noIsbn' }]);
  });

  it('reads a CSV and adds up repeated ISBNs, however many copies that makes', async () => {
    const text = 'ISBN;Copies;Price\n9780140328721;30;"₹1,299"\n978-0140328721;30;\n0-14-032872-6;1;\n';
    // The ten-digit ISBN is the same book as the thirteen-digit one.
    expect(short(readSheets(await readWorkbook(file(text, 'order.csv'))))).toEqual([{ isbn: '9780140328721', quantity: 61, price: 1299 }]);
  });

  it('takes a plain list with no headings from the column holding the ISBNs', () => {
    const { books } = csv('Matilda,9780140328721\nThe Hobbit,9780261102217\n');
    expect(books.map((i) => i.isbn)).toEqual(['9780140328721', '9780261102217']);
    expect(books.every((i) => i.quantity === 1)).toBe(true);
  });

  it('turns away an old .xls file with a reason, and a locked one with another', async () => {
    const xls = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]);
    await expect(readSpreadsheet(file(xls, 'order.xls'))).rejects.toBeInstanceOf(SpreadsheetError);
    const locked = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, ...[...'EncryptedPackage'].flatMap((ch) => [ch.charCodeAt(0), 0])]);
    await expect(readWorkbook(file(locked, 'order.xlsx'))).rejects.toThrow('password');
  });

  it('keeps the price paid: after the discount, or the amount over the copies, not the printed price', () => {
    expect(short(csv('ISBN 13,Title,MRP,Disc %,Qty.\n9780140328721,Matilda,500,40,4\n'))).toEqual([{ isbn: '9780140328721', quantity: 4, price: 300 }]);
    expect(short(csv('EAN,Qty,MRP,Net Amount\n9780140328721,4,500,1200\n'))).toEqual([{ isbn: '9780140328721', quantity: 4, price: 300 }]);
    expect(short(csv('Barcode,Order Qty,MRP,Net Rate\n9780140328721,2,500,325.5\n'))).toEqual([{ isbn: '9780140328721', quantity: 2, price: 325.5 }]);
  });

  it("knows Excel's 0.4 for 40%, and marks a row whose figures disagree", () => {
    expect(short(csv('ISBN,Qty,MRP,Discount,Amount\n9780140328721,4,500,0.4,1200\n9780261102217,2,100,0.4,500\n'))).toEqual([
      { isbn: '9780140328721', quantity: 4, price: 300 },
      { isbn: '9780261102217', quantity: 2, price: 60, checks: ['figuresDisagree'] },
    ]);
  });

  it('finds the headings under a letterhead, and leaves the total out', () => {
    const reading = csv('Kaveri Books,,\nPh: 9845012345,,\n,,\nISBN,Qty,Rate\n9780140328721,3,100\n9780261102217,2,150\nTotal,5,\n');
    expect(reading.books).toHaveLength(2);
    expect(reading.totalCopies).toBe(5);
    expect(reading.leftOut).toEqual([]);
  });

  it('reports what Excel has done to an ISBN instead of dropping the row', () => {
    const reading = csv('ISBN,Quantity\n9.78014E+12,2\n014032872X,1\n140328726,3\n12345678,1\n');
    expect(short(reading)).toEqual([
      { isbn: null, quantity: 2, price: null, checks: ['isbnShortened'] },
      { isbn: null, quantity: 1, price: null, checks: ['isbnUnread'] },
      { isbn: '9780140328721', quantity: 3, price: null, checks: ['isbnZero'] },
      { isbn: null, quantity: 1, price: null, checks: ['isbnUnread'] },
    ]);
  });

  it('marks a row without its number of copies, but takes the blanks of an order form as not ordered', () => {
    expect(short(csv('ISBN,Quantity\n9780140328721,\n9780261102217,2\n'))[0]).toEqual({ isbn: '9780140328721', quantity: null, price: null, checks: ['qtyMissing'] });
    const form = csv('ISBN,Title,Quantity\n9780140328721,Matilda,\n9780261102217,The Hobbit,2\n9780439023481,The Hunger Games,\n9780007158447,Paddington,0\n');
    expect(form.books.map((b) => b.isbn)).toEqual(['9780261102217']);
    expect(form.leftOut.map((l) => l.reason).sort()).toEqual(['noCopies', 'noCopies', 'noCopies']);
  });

  it('looks at the other sheets when the first has no ISBNs, and says which it read and which it did not', () => {
    const books = [
      ['ISBN', 'Qty'],
      ['9780140328721', '2'],
    ];
    const reading = readSheets([sheet([['Read me first']], 'Cover'), sheet(books, 'Order'), sheet(books, 'Last month')]);
    expect(short(reading)).toEqual([{ isbn: '9780140328721', quantity: 2, price: null }]);
    expect(reading.notes).toEqual([
      { kind: 'fromSheet', name: 'Order' },
      { kind: 'otherSheets', names: ['Last month'] },
    ]);
  });

  it('knows a price with the tax in it by its heading', () => {
    expect(short(csv('ISBN,Qty,MRP (Incl. GST),Disc %\n9780140328721,4,500,40\n'))).toEqual([{ isbn: '9780140328721', quantity: 4, price: 300 }]);
    for (const heading of ['Rate incl GST', 'Price incl GST', 'Rate (Incl. of Tax)']) {
      expect(short(csv(`ISBN,Qty,${heading},GST %,Amount\n9780140328721,4,105,5,420\n`))).toEqual([{ isbn: '9780140328721', quantity: 4, price: 100 }]);
      expect(short(csv(`ISBN,Qty,${heading}\n9780140328721,4,105\n`))).toEqual([{ isbn: '9780140328721', quantity: 4, price: 105, checks: ['priceWithTax'] }]);
    }
  });

  it('counts what was sent, not the stock, the pack or the order', () => {
    expect(short(csv('ISBN,Stock Qty,Qty/Box,Qty,Despatched\n9780140328721,40,12,10,4\n'))).toEqual([{ isbn: '9780140328721', quantity: 4, price: null }]);
    const unsure = csv('ISBN,Order Qty,Zeta\n9780140328721,10,4\n9780261102217,10,6\n');
    expect(unsure.books.every((b) => b.checks.includes('qtyUnsure'))).toBe(true);
  });

  it('adds the free copies, and says when a column beside the copies may hold them', () => {
    for (const heading of ['FreeQty', 'Comp. Copies', 'Complimentary', 'FOC']) {
      expect(short(csv(`ISBN,Qty,${heading}\n9780140328721,10,2\n`))).toEqual([{ isbn: '9780140328721', quantity: 12, price: null }]);
    }
    expect(short(csv('ISBN,Qty,Zeta\n9780140328721,10,2\n9780261102217,5,\n'))).toEqual([
      { isbn: '9780140328721', quantity: 10, price: null, checks: ['qtyUnsure'] },
      { isbn: '9780261102217', quantity: 5, price: null },
    ]);
  });

  it('compares the total with the billed copies, unless it has the free ones too', () => {
    const rows = 'ISBN,Qty,Free\n9780140328721,10,1\n9780261102217,5,2\n';
    expect(csv(`${rows}Total,15,\n`)).toMatchObject({ totalCopies: 15, besides: 3 });
    const both = csv(`${rows}Total,15,3\n`);
    expect([both.totalCopies, both.besides ?? 0]).toEqual([18, 0]);
  });

  it('leaves out what was returned, and marks the title it was returned from', () => {
    const reading = csv('ISBN,Title,Qty,Rate\n9780140328721,Matilda,10,100\n9780140328721,Matilda,-2,100\n9780261102217,The Hobbit,(1),200\n');
    expect(short(reading)).toEqual([{ isbn: '9780140328721', quantity: 10, price: 100, checks: ['alsoReturned'] }]);
    expect(reading.leftOut.map((l) => l.reason)).toEqual(['returned', 'returned']);
    const headed = csv('ISBN,Title,Qty\n9780140328721,Matilda,10\n,LESS: SALES RETURN,\n9780261102217,The Hobbit,1\n');
    expect(headed.books.map((b) => b.isbn)).toEqual(['9780140328721']);
    expect(headed.leftOut).toEqual([expect.objectContaining({ reason: 'returned' })]);
    expect(csv('CREDIT NOTE,,\nISBN,Title,Qty\n9780140328721,Matilda,10\n').notes).toContainEqual({ kind: 'creditNote' });
  });

  it('reads two books side by side in a row, and never drops a second ISBN without a word', () => {
    const twoUp = csv('ISBN,Title,Qty,ISBN,Title,Qty\n9780140328721,Matilda,2,9780261102217,The Hobbit,3\n9780439023481,The Hunger Games,1,,,\nTotal,,3,,,3\n');
    expect(twoUp.books.map((b) => [b.isbn, b.title, b.quantity])).toEqual([
      ['9780140328721', 'Matilda', 2],
      ['9780261102217', 'The Hobbit', 3],
      ['9780439023481', 'The Hunger Games', 1],
    ]);
    expect(twoUp.totalCopies).toBe(6);
    const [b] = csv('Set ISBN,ISBN,Qty\n9780007158447,9780140328721,2\n').books;
    expect(b).toMatchObject({ isbn: '9780140328721', other: '9780007158447', quantity: 2, checks: ['otherIsbn'] });
  });

  it('says when it found no column of copies, and reads the columns again under headings further down', () => {
    expect(csv('ISBN,Title\n9780140328721,Matilda\n').notes).toContainEqual({ kind: 'noQuantity' });
    const parts = csv('ISBN,Title,Qty\n9780140328721,Matilda,2\n,,\nTitle,Qty,ISBN\nThe Hobbit,3,9780261102217\n');
    expect(parts.books.map((b) => [b.isbn, b.title, b.quantity])).toEqual([
      ['9780140328721', 'Matilda', 2],
      ['9780261102217', 'The Hobbit', 3],
    ]);
    expect(parts.notes).toEqual([]);
  });

  it('finds what separates the cells of a CSV below a title that has other marks', () => {
    expect(parseCsv('Books, toys, games and more\nISBN;Title;Qty\n9780140328721;Matilda;2\n9780261102217;"Hobbit, The";3\n')[2]).toEqual(['9780140328721', 'Matilda', '2']);
    expect(parseCsv('one\ttwo\n1,5\t2\n')).toEqual([
      ['one', 'two'],
      ['1,5', '2'],
    ]);
  });

  it('reads its own blank order sheet', () => {
    expect(short(csv(SHEET_TEMPLATE))).toEqual([{ isbn: '9780140328721', quantity: 3, price: 299 }]);
  });
});
