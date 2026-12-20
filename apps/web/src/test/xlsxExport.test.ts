import { describe, expect, it, vi } from 'vitest';

import { collectPages, dateOf, exportName, inRupees, stampOf } from '../admin/exports';
import { todayIST } from '../shared/dates';
import { parseCsv, readSpreadsheet } from '../shared/spreadsheet';
import { columnName, crc32, csvText, sheetName, xlsxBytes, xlsxParts } from '../shared/xlsx';

// The Excel and CSV files the console's lists are saved as (shared/xlsx.ts), and what the exports share
// (admin/exports.ts): file names, dates, and reading every page of a list up to a cap.

const asFile = (bytes: Uint8Array<ArrayBuffer>, name = 'list.xlsx') => new File([bytes], name);

describe('the .xlsx writer', () => {
  it('writes a workbook the app’s own spreadsheet reader (and so Excel) opens: text, numbers, empty cells, the heading row', async () => {
    const bytes = xlsxBytes({
      name: 'Members',
      rows: [
        ['Code', 'Name', 'Amount (₹)', 'Note'],
        ['M-0001', 'Asha & Ravi <Rao>', 500.5, null],
        ['M-0002', '=SUM(A1:A2)', 0, 'Line one\nline two'],
        ['M-0003', 'राधा', -12, undefined],
      ],
    });
    // A zip ("PK"), with the parts a workbook needs.
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]);
    expect(await readSpreadsheet(asFile(bytes))).toEqual([
      ['Code', 'Name', 'Amount (₹)', 'Note'],
      ['M-0001', 'Asha & Ravi <Rao>', '500.5'],
      // A formula typed into a name stays text: it is an inline string, never a formula.
      ['M-0002', '=SUM(A1:A2)', '0', 'Line one\nline two'],
      ['M-0003', 'राधा', '-12'],
    ]);
  });

  it('keeps the heading row bold and in view, sizes the columns, and names the tab as Excel allows', () => {
    const parts = xlsxParts({
      name: 'Payroll: 2026/11 [Central]',
      rows: [
        ['Name', 'Net pay'],
        ['Asha Rao', 25000],
        ['Total', 25000],
      ],
      boldRows: [1, 3],
    });
    expect(Object.keys(parts).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    const sheet = parts['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr">');
    expect(sheet).toContain('<c r="B3" s="1"><v>25000</v></c>');
    expect(sheet).toContain('<c r="B2"><v>25000</v></c>');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toMatch(/<col min="1" max="1" width="10" customWidth="1"\/>/);
    expect(parts['xl/workbook.xml']).toContain('<sheet name="Payroll  2026 11  Central" sheetId="1" r:id="rId1"/>');
    expect(sheetName('a'.repeat(40))).toHaveLength(31);
    expect(sheetName('???')).toBe('Sheet1');
  });

  it('names columns past Z and checksums as zip readers expect', () => {
    expect([columnName(0), columnName(25), columnName(26), columnName(27), columnName(701), columnName(702)]).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('the CSV writer', () => {
  it('quotes what needs it, and keeps a value that looks like a formula as text', () => {
    const text = csvText([
      ['Name', 'Amount'],
      ['Rao, Asha', 500],
      ['=HYPERLINK("x")', -5],
      ['+91 98765 43210', null],
      ['@home', undefined],
      ['He said "hi"', Number.NaN],
    ]);
    expect(text.split('\r\n')).toEqual(['Name,Amount', '"Rao, Asha",500', `"'=HYPERLINK(""x"")",-5`, "'+91 98765 43210,", "'@home,", '"He said ""hi""",']);
    // A negative number is a number, not a formula; and the file reads back as it was written.
    expect(parseCsv(text)[1]).toEqual(['Rao, Asha', '500']);
  });
});

describe('export helpers', () => {
  it('reads every page, then stops', async () => {
    const all = Array.from({ length: 1234 }, (_, i) => i);
    const sizes: number[] = [];
    const fetchPage = vi.fn(async (after: number | undefined, size: number) => {
      sizes.push(size);
      const start = after ?? 0;
      const items = all.slice(start, start + size);
      return { items, cursor: items.length === size ? start + size : undefined };
    });
    const { items, capped } = await collectPages(fetchPage);
    expect(items).toEqual(all);
    expect(capped).toBe(false);
    expect(sizes).toEqual([500, 500, 500]);
  });

  it('stops at the cap, and says whether rows were left out (one row more is asked for to know)', async () => {
    const list = (n: number) => async (after: number | undefined, size: number) => {
      const start = after ?? 0;
      const items = Array.from({ length: Math.max(0, Math.min(size, n - start)) }, (_, i) => start + i);
      return { items, cursor: items.length === size ? start + size : undefined };
    };
    expect(await collectPages(list(25), 10, 4)).toEqual({ items: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], capped: true });
    // Exactly the cap: nothing was left out.
    const exact = await collectPages(list(10), 10, 4);
    expect(exact).toEqual({ items: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], capped: false });
  });

  it('goes on past a page whose rows were all left out after reading, until a page has no cursor', async () => {
    // Read 4 at a time, with 4 to 7 left out after reading: the second page comes back empty, with a cursor.
    const all = Array.from({ length: 14 }, (_, i) => i);
    const dropped = new Set([4, 5, 6, 7]);
    const reads: (number | undefined)[] = [];
    const fetchPage = async (after: number | undefined, size: number) => {
      reads.push(after);
      const start = after ?? 0;
      const read = all.slice(start, start + size);
      return { items: read.filter((n) => !dropped.has(n)), cursor: read.length === size ? start + size : undefined };
    };
    expect(await collectPages(fetchPage, 100, 4)).toEqual({ items: [0, 1, 2, 3, 8, 9, 10, 11, 12, 13], capped: false });
    expect(reads).toEqual([undefined, 4, 8, 12]);
  });

  it('names files by what, where and today, and writes dates and money the way spreadsheets sort and add them', () => {
    expect(exportName('members', 'Koramangala (HSR) Branch')).toBe(`members-koramangala-hsr-branch-${todayIST()}`);
    expect(exportName('attendance', '2026-11', 'Head office')).toBe(`attendance-2026-11-head-office-${todayIST()}`);
    expect(exportName('copies', 'Central', '')).toBe(`copies-central-${todayIST()}`);
    // India time, whatever the computer's own zone.
    expect(stampOf(new Date('2026-11-30T20:15:00Z'))).toBe('2026-12-01 01:45');
    expect(dateOf({ toDate: () => new Date('2026-11-30T20:15:00Z') })).toBe('2026-12-01');
    expect(stampOf(null)).toBe('');
    expect(inRupees(50050)).toBe(500.5);
    expect(inRupees(undefined)).toBe(0);
  });
});
