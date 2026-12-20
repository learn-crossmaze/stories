import { describe, expect, it } from 'vitest';

import { readImportFile, reportSheet, templateSheet } from '../admin/organization/importSheet';
import { IMPORT_FIELDS, IMPORT_KINDS, MAX_LINE } from '../data/imports';
import { im } from '../strings/imports';

// The import's files (docs/IMPORT.md §3): templates, headings read back into columns, and the check's report.
describe('import files', () => {
  it('a template per kind has every column, read back as it was written', () => {
    for (const kind of IMPORT_KINDS) {
      const sheet = templateSheet(kind);
      expect(sheet.rows[0]).toEqual(IMPORT_FIELDS[kind].map((f) => im.field[f]));
      const read = readImportFile(
        kind,
        sheet.rows.map((r) => r.map((c) => String(c ?? ''))),
      );
      expect(read.problem).toBeNull();
      expect(read.ignored).toEqual([]);
      expect(read.rows.length).toBe(sheet.rows.length - 1);
    }
  });

  it("reads other systems' headings, numbers rows as in the file and leaves out blank ones", () => {
    const read = readImportFile('MEMBERS', [
      ['Member No.', 'Name', 'Date of Birth', 'Mobile', 'Branch code', 'Notes'],
      ['OLD-1', ' Asha Rao ', '12/05/1985', '98765 00011', 'CEN', 'likes poetry'],
      ['', '', '', '', '', ''],
      ['OLD-2', 'Ravi Rao', '03/09/2016', '', 'CEN', ''],
    ]);
    expect(read.problem).toBeNull();
    expect(read.ignored).toEqual(['Notes']);
    expect(read.rows).toEqual([
      { n: 2, cells: { oldNumber: 'OLD-1', fullName: 'Asha Rao', dob: '12/05/1985', phone: '98765 00011', branch: 'CEN' } },
      { n: 4, cells: { oldNumber: 'OLD-2', fullName: 'Ravi Rao', dob: '03/09/2016', branch: 'CEN' } },
    ]);
  });

  it('says in plain words what stops a file', () => {
    expect(
      readImportFile('MEMBERS', [
        ['Colour', 'Size'],
        ['red', 'L'],
      ]).problem,
    ).toBe(im.fileNoColumns);
    expect(readImportFile('DEPOSITS', [['Old member number'], ['OLD-1']]).problem).toBe(im.fileMissing([im.field.amount]));
    expect(readImportFile('DEPOSITS', [['Old member number', 'Deposit held']]).problem).toBe(im.fileEmpty);
    // A row past the last line the server takes, after many empty lines.
    const long = [['Old member number', 'Deposit held'], ...Array.from({ length: MAX_LINE }, () => ['', '']), ['OLD-1', '500']];
    expect(readImportFile('DEPOSITS', long).problem).toBe(im.fileTooLong(MAX_LINE));
  });

  it('the report has a line per problem and warning, with its row, column and fix', () => {
    const sheet = reportSheet([
      {
        n: 3,
        cells: {},
        state: 'PROBLEM',
        issues: [{ field: 'phone', level: 'PROBLEM', message: '"123" is not a mobile number.', fix: 'Write the 10-digit mobile number.' }],
        error: null,
        blocker: null,
        memberId: null,
      },
      { n: 5, cells: {}, state: 'WARN', issues: [{ field: null, level: 'WARNING', message: 'A warning.', fix: '' }], error: null, blocker: null, memberId: null },
    ]);
    expect(sheet.rows).toEqual([
      [im.colRow, im.colColumn, im.colLevel, im.colProblem, im.colFix],
      ['3', im.field.phone, im.levelProblem, '"123" is not a mobile number.', 'Write the 10-digit mobile number.'],
      ['5', '', im.levelWarning, 'A warning.', ''],
    ]);
  });
});
