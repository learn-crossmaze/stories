import { describe, expect, it } from 'vitest';

import { headingKind, parseMoney, parseQuantity, priceLine, repeatsAt, settled, takesBack, withoutSign } from '../admin/catalogue/invoice/figures';
import { findIsbns, fromSpreadsheetNumber } from '../admin/catalogue/invoice/isbnText';
import { closeUp, evenLight, type Grey, lean, toGrey, toPgm, withoutDarkBands } from '../admin/catalogue/invoice/picture';
import { kindOf, sizeOf } from '../admin/catalogue/invoice/readFiles';

const found = (text: string, options = {}) => findIsbns(text, options).map((h) => h.isbn);

describe('ISBNs in a text', () => {
  it.each([
    ['978-0-14-032872-1', '9780140328721'],
    ['978 0 14 032872 1', '9780140328721'],
    ['Matilda (ISBN 9780140328721) Pbk', '9780140328721'],
    ['978–0–14–032872–1', '9780140328721'],
    ['ISBN: 0-14-032872-X', null],
    ['ISBN 0-14-032872-6', '9780140328721'],
    ['ISBN-10: 0140328726', '9780140328721'],
    ['9798602405453', '9798602405453'],
  ])('%s', (text, isbn) => {
    expect(found(text).find(Boolean) ?? null).toBe(isbn);
  });

  it.each(['HSN 49011010', 'GSTIN 29ABCDE1234F1Z5', 'Ph: 9845012345', 'Invoice 2026/000978', 'A/c 978014032872155', '8901234567894', '12,97,801.40'])('is not one: %s', (text) => {
    expect(found(text).filter(Boolean)).toEqual([]);
  });

  it('never guesses a digit: a number that fails its check digit has no ISBN', () => {
    const [hit] = findIsbns('9780140328728');
    expect(hit).toMatchObject({ isbn: null, raw: '9780140328728' });
  });

  it('takes a letter for the digit it looks like only in a picture, only when the check digit agrees, and says so', () => {
    expect(found('978O14O328721').filter(Boolean)).toEqual([]);
    expect(findIsbns('978014032872l', { fromPicture: true })[0]).toMatchObject({ isbn: '9780140328721', fixed: true });
    expect(findIsbns('978014032872Z', { fromPicture: true }).some((h) => h.isbn)).toBe(false);
  });

  it('knows a number Excel has shortened', () => {
    expect(fromSpreadsheetNumber('9.78014E+12')).toEqual({ isbn: null, shortened: true });
    expect(fromSpreadsheetNumber('9.780140328721E+12')).toEqual({ isbn: '9780140328721', shortened: false });
    expect(fromSpreadsheetNumber('Matilda')).toBeNull();
  });
});

describe('figures', () => {
  it.each([
    ['Qty.', 'qty'],
    ['Quantity', 'qty'],
    ['Copies', 'qty'],
    ['Nos', 'qty'],
    ['Order Qty', 'ordered'],
    ['Free', 'free'],
    ['ISBN 13', 'isbn'],
    ['EAN', 'isbn'],
    ['Barcode', 'isbn'],
    ['MRP', 'mrp'],
    ['Rate', 'rate'],
    ['Net Rate', 'netRate'],
    ['Disc %', 'disc'],
    ['Taxable Value', 'taxable'],
    ['HSN/SAC', 'hsn'],
    ['Particulars', 'title'],
    ['CGST', 'tax'],
    // The tax in a price is said with it: only words for an amount make it the line's amount.
    ['MRP (Incl. GST)', 'mrp'],
    ['MRP incl. of all taxes', 'mrp'],
    ['Rate incl GST', 'taxedRate'],
    ['Price incl GST', 'taxedRate'],
    ['Rate (Incl. of Tax)', 'taxedRate'],
    ['Amount incl GST', 'amount'],
    ['Total Value (Incl. Tax)', 'amount'],
    ['GST %', 'taxRate'],
    // Numbers that are not the copies that came.
    ['Stock Qty', 'other'],
    ['Available Qty', 'other'],
    ['Pack Qty', 'other'],
    ['Carton Qty', 'other'],
    ['Qty/Box', 'other'],
    ['Min Qty', 'other'],
    ['MOQ', 'other'],
    ['Free Qty', 'free'],
    ['FreeQty', 'free'],
    ['Comp. Copies', 'free'],
    ['Complimentary', 'free'],
    ['FOC', 'free'],
    ['Rate per pcs', 'rate'],
    ['Set ISBN', 'otherIsbn'],
  ])('the heading %s', (heading, kind) => {
    expect(headingKind(heading)).toBe(kind);
  });

  it('does not take a serial number for copies', () => {
    for (const h of ['No.', 'Sr. No.', 'S.No', '#']) expect(headingKind(h)).not.toBe('qty');
  });

  it('takes what was sent for the quantity, and a plain Qty beside it for what was ordered', () => {
    for (const h of ['Despatched', 'Dispatched Qty', 'Supplied', 'Sent', 'Shipped Qty', 'Delivered', 'Qty Received']) {
      expect(settled([headingKind('Qty'), headingKind(h)])).toEqual(['ordered', 'qty']);
      expect(settled([headingKind(h)])).toEqual(['qty']);
    }
  });

  it("uses a set's ISBN only when there is no other, and sees headings that begin again", () => {
    expect(settled(['otherIsbn', 'isbn'])).toEqual(['otherIsbn', 'isbn']);
    expect(settled(['otherIsbn', 'qty'])).toEqual(['isbn', 'qty']);
    expect(repeatsAt(['isbn', 'title', 'qty', 'isbn', 'title', 'qty'])).toBe(3);
    expect(repeatsAt(['serial', 'isbn', 'title', 'qty'])).toBe(-1);
  });

  it('knows a figure that takes something back', () => {
    for (const cell of ['-2', '(2)', '500.00 Cr', '₹ -500.00', '500.00-', '−2']) expect(takesBack(cell)).toBe(true);
    for (const cell of ['2', '500.00', 'Cr', '15-20']) expect(takesBack(cell)).toBe(false);
    expect(parseMoney(withoutSign('(1,299.00)'))).toBe(1299);
    expect(parseMoney(withoutSign('500.00 Cr'))).toBe(500);
    // In a photo a mark after a number is a speck.
    expect(takesBack('500.00-', true)).toBe(false);
  });

  it("takes the line's own GST off a price that has it in, and says when it can't", () => {
    expect(priceLine({ qty: 10, taxedRate: 105, taxRates: [5], amount: 1050 })).toMatchObject({ copies: 10, price: 100, taxIn: false, disagrees: false });
    expect(priceLine({ qty: 10, taxedRate: 105, amount: 1050 })).toMatchObject({ copies: 10, price: 105, taxIn: true });
  });

  it('reads Indian amounts and quantities', () => {
    expect(parseMoney('₹1,29,450.50')).toBe(129450.5);
    expect(parseMoney('Rs. 299/-')).toBe(299);
    expect(parseMoney('12 34')).toBeNull();
    expect(parseQuantity('12 Nos')).toBe(12);
    expect(parseQuantity('2.5')).toBeNull();
    expect(parseQuantity('0')).toBeNull();
  });

  it('keeps what was paid for a copy, not the printed price', () => {
    // The amount over the quantity; the rate less the discount; the printed price when it is all there is.
    expect(priceLine({ qty: 4, mrp: 500, disc: 40, net: 1200 })).toMatchObject({ copies: 4, price: 300, from: 'amount', proven: true, disagrees: false });
    expect(priceLine({ qty: 4, rate: 500, disc: 40 })).toMatchObject({ price: 300, from: 'rate', proven: false });
    expect(priceLine({ qty: 4, mrp: 500 })).toMatchObject({ price: 500, from: 'mrp' });
    expect(priceLine({ qty: 4 })).toMatchObject({ copies: 4, price: null, from: null });
  });

  it('says when the line does not add up, and works out a missing quantity from the amount', () => {
    expect(priceLine({ qty: 5, rate: 300, amount: 1200 })).toMatchObject({ disagrees: true, proven: false });
    expect(priceLine({ qty: null, rate: 300, amount: 1200 })).toMatchObject({ copies: 4, qtyWorkedOut: true });
  });

  it('takes an amount below the printed price for a discount nobody printed', () => {
    expect(priceLine({ qty: 4, mrp: 500, net: 1200 })).toMatchObject({ price: 300, from: 'amount', proven: false, disagrees: false });
    expect(priceLine({ qty: 4, mrp: 500, net: 3000 })).toMatchObject({ price: 500, disagrees: true });
  });

  it('leaves GST out of the price', () => {
    expect(priceLine({ qty: 10, rate: 100, taxable: 1000, taxRates: [18], amount: 1180 })).toMatchObject({ copies: 10, price: 100, disagrees: false });
  });
});

describe('a picture', () => {
  const page = (width: number, height: number, ink: (x: number, y: number) => boolean, paper = 255): Grey => ({
    width,
    height,
    data: Uint8Array.from({ length: width * height }, (_, i) => (ink(i % width, Math.floor(i / width)) ? 20 : paper)),
  });

  it('becomes grey, with the paper white under a shadow', () => {
    expect([...toGrey(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]), 2, 1).data]).toEqual([255, 0]);
    const lit = evenLight(page(128, 128, (x, y) => y % 16 === 8 && x % 3 === 0, 150));
    expect(lit.data[0]).toBeGreaterThan(240);
    expect(lit.data[8 * 128]).toBeLessThan(120);
  });

  it('tells how far the lines lean', () => {
    const slope = Math.tan((2 * Math.PI) / 180);
    const leaning = page(900, 600, (x, y) => x > 40 && x < 860 && Math.abs(((y - x * slope + 6000) % 30) - 15) < 3);
    expect(Math.abs(Math.abs(lean(leaning)) - 2)).toBeLessThan(0.3);
    expect(Math.abs(lean(page(900, 600, (x, y) => x > 40 && x < 860 && y % 30 < 5)))).toBeLessThan(0.2);
  });

  it('turns a dark heading with light words the right way round, and leaves the rest', () => {
    const g = page(400, 200, (x, y) => y >= 40 && y < 88 && !(x > 100 && x < 160 && y > 58 && y < 70));
    const out = withoutDarkBands(g);
    expect(out.data[64 * 400 + 20]).toBeGreaterThan(200);
    expect(out.data[64 * 400 + 130]).toBeLessThan(80);
    expect(out.data[150 * 400 + 20]).toBe(255);
  });

  it('is handed on as a PGM, and a part of it larger', () => {
    const g = page(10, 4, (x) => x === 5);
    expect(new TextDecoder().decode(toPgm(g).slice(0, 12))).toBe('P5\n10 4\n255\n');
    const part = closeUp(g, { x: 2, y: 0, x2: 8, y2: 4 }, 2, 3);
    expect([part.width, part.height]).toEqual([18, 14]);
    expect(part.data[0]).toBe(255);
  });
});

describe('what a file is', () => {
  const bytes = (...b: (number | string)[]) => Uint8Array.from(b.flatMap((x) => (typeof x === 'number' ? [x] : [...x].map((ch) => ch.charCodeAt(0)))));

  it('goes by its first bytes, not its name', () => {
    expect(kindOf(bytes('PK', 3, 4))).toBe('zip');
    expect(kindOf(bytes(0xd0, 0xcf, 0x11, 0xe0))).toBe('ole');
    expect(kindOf(bytes('\n%PDF-1.7'))).toBe('pdf');
    expect(kindOf(bytes(0xff, 0xd8, 0xff, 0xe1))).toBe('jpeg');
    expect(kindOf(bytes(0x89, 'PNG', 13, 10))).toBe('png');
    expect(kindOf(bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8 '))).toBe('webp');
    expect(kindOf(bytes(0, 0, 0, 24, 'ftypheic'))).toBe('heic');
    expect(kindOf(bytes(0, 0, 0, 24, 'ftypmp42'))).toBe('unknown');
    expect(kindOf(bytes('GIF89a'))).toBe('otherPicture');
    expect(kindOf(bytes('ISBN,Quantity\n978,1\n'))).toBe('text');
    expect(kindOf(bytes('MZ', 0, 1, 2, 3))).toBe('unknown');
  });

  it("reads a picture's size before opening it", () => {
    expect(sizeOf(bytes(0x89, 'PNG', 13, 10, 26, 10, 0, 0, 0, 13, 'IHDR', 0, 0, 0x40, 0, 0, 0, 0x20, 0, 8), 'png')).toEqual({ width: 16384, height: 8192 });
    expect(sizeOf(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 17, 8, 0x0f, 0xc0, 0x0b, 0xd0, 3, 1), 'jpeg')).toEqual({ width: 3024, height: 4032 });
    expect(sizeOf(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1), 'jpeg')).toBeNull();
  });
});
