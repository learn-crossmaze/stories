import { inflateRawSync } from 'node:zlib';

import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import { zipFiles } from '../../src/core/zip.js';
import { employeeFacts, WORKING_STATUSES } from '../../src/hr/model.js';
import { payslipsPdf } from '../../src/hr/payslipPdf.js';
import { DEFAULT_MEMBER_NEEDS, MEMBER_DETAILS, memberFacts, monthDay } from '../../src/members/model.js';
import { birthdaysOn } from '../../src/records/birthdays.js';

// The fields the birthday and missing-details lists read (docs/DECISIONS.md D45), the days birthday wishes go out on
// (D46), and the files of payslips downloaded together (D49).

describe('member facts', () => {
  const adult = {
    status: 'ACTIVE',
    dob: '1990-05-01',
    phone: '+919876543210',
    email: 'a@example.test',
    address: { line1: '1 MG Road', city: 'Pune' },
    isMinor: false,
    guardian: null,
    aadhaarLast4: '1234',
  };

  it('keeps the day and month of birth, and nothing missing for a full record', () => {
    expect(memberFacts(adult)).toEqual({ birthMD: '05-01', missingDetails: [] });
    expect(monthDay('2012-02-29')).toBe('02-29');
    expect(monthDay('not a date')).toBeNull();
    expect(monthDay(null)).toBeNull();
  });

  it('lists what an adult lacks, a blank counting as missing', () => {
    expect(memberFacts({ ...adult, phone: null, email: '  ', address: null, dob: null, aadhaarLast4: undefined })).toEqual({
      birthMD: null,
      missingDetails: ['phone', 'email', 'dob', 'address', 'aadhaar'],
    });
  });

  it("asks a child only for a guardian, a date of birth and Aadhaar: the rest are the guardian's", () => {
    const child = { status: 'ACTIVE', dob: '2018-07-09', phone: null, email: null, address: null, isMinor: true, guardian: null, aadhaarLast4: null };
    expect(memberFacts(child).missingDetails).toEqual(['guardian', 'aadhaar']);
    expect(memberFacts({ ...child, guardian: { memberId: 'm1', name: 'Ravi Rao' }, aadhaarLast4: '9876' }).missingDetails).toEqual([]);
  });

  it('lists nothing for a closed membership, so the lists need no status filter, and keeps the birthday', () => {
    expect(memberFacts({ ...adult, status: 'CLOSED', phone: null })).toEqual({ birthMD: '05-01', missingDetails: [] });
    // Suspended members still count: they may come back.
    expect(memberFacts({ ...adult, status: 'SUSPENDED', phone: null }).missingDetails).toEqual(['phone']);
  });

  it('needs, until an organization chooses, what registering already asks for', () => {
    expect(DEFAULT_MEMBER_NEEDS).toEqual(['phone', 'dob', 'guardian']);
    expect(DEFAULT_MEMBER_NEEDS.every((d) => MEMBER_DETAILS.includes(d))).toBe(true);
  });
});

describe('employee facts', () => {
  const working = { status: 'ACTIVE', phone: '+919876543210', email: 'e@example.test', photoPath: 'hr/o1/e1/photo.jpg', onPayroll: true };
  const profile = { dob: '1988-12-18', currentAddress: '2 Park Street', aadhaarLast4: '1111', pan: 'ABCDE1234F', emergencyName: 'Ravi', emergencyPhone: '+919811111111', bank: { last4: '4321' } };

  it('reads the birthday from the private profile, and nothing missing for a full record', () => {
    expect(employeeFacts(working, profile)).toEqual({ birthMD: '12-18', missingDetails: [] });
  });

  it('lists every detail lacking; a personal phone or email counts; a bank account only once on payroll', () => {
    expect(employeeFacts({ status: 'ACTIVE', phone: '', email: null }, null).missingDetails).toEqual(['phone', 'email', 'dob', 'address', 'photo', 'aadhaar', 'pan', 'emergency']);
    expect(employeeFacts({ ...working, phone: '', email: '' }, { ...profile, personalPhone: '+919822222222', personalEmail: 'me@example.test' }).missingDetails).toEqual([]);
    expect(employeeFacts(working, { ...profile, bank: null }).missingDetails).toEqual(['bank']);
    expect(employeeFacts({ ...working, onPayroll: false }, { ...profile, bank: null }).missingDetails).toEqual([]);
    expect(employeeFacts(working, { ...profile, emergencyPhone: '' }).missingDetails).toEqual(['emergency']);
  });

  it('lists nothing for someone not at work (a draft or offboarded), and everything for each working status', () => {
    for (const status of ['DRAFT', 'OFFBOARDED']) expect(employeeFacts({ status }, null)).toEqual({ birthMD: null, missingDetails: [] });
    for (const status of WORKING_STATUSES) expect(employeeFacts({ status }, null).missingDetails.length, status).toBeGreaterThan(0);
    expect(WORKING_STATUSES).toEqual(['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING']);
  });
});

describe('the days birthday wishes go out', () => {
  it('wishes on the day itself, and those born on 29 February on the 28th in a year without one', () => {
    expect(birthdaysOn('2026-12-19')).toEqual(['12-19']);
    expect(birthdaysOn('2027-02-28')).toEqual(['02-28', '02-29']);
    expect(birthdaysOn('2028-02-28')).toEqual(['02-28']);
    expect(birthdaysOn('2028-02-29')).toEqual(['02-29']);
    // 1900 and 2100 are not leap years; 2000 was.
    expect(birthdaysOn('2100-02-28')).toEqual(['02-28', '02-29']);
    expect(birthdaysOn('2000-02-28')).toEqual(['02-28']);
  });
});

/** The files in a zip, read back from its central directory. */
function unzip(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files: { name: string; data: Buffer; flags: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const flags = zip.readUInt16LE(at + 8);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    files.push({ name, flags, data: inflateRawSync(zip.subarray(start, start + size)) });
    at += 46 + nameLength;
  }
  return files;
}

describe('a zip of payslip files', () => {
  it('holds each file as it was, under its name', () => {
    const a = new TextEncoder().encode('%PDF-1.7 payslips 1-100');
    const b = new Uint8Array(5000).fill(7);
    const zip = zipFiles([
      { name: 'payslips-cen-2026-11-1-100.pdf', data: a },
      { name: 'payslips-cen-2026-11-101-150.pdf', data: b },
    ]);
    const files = unzip(zip);
    expect(files.map((f) => f.name)).toEqual(['payslips-cen-2026-11-1-100.pdf', 'payslips-cen-2026-11-101-150.pdf']);
    expect(new Uint8Array(files[0].data)).toEqual(a);
    expect(new Uint8Array(files[1].data)).toEqual(b);
    // Names are marked as UTF-8.
    expect(files.every((f) => (f.flags & 0x0800) !== 0)).toBe(true);
  });
});

describe('payslips in one PDF', () => {
  it('puts each payslip on a page of its own, in one file', async () => {
    const slip = (name: string, code: string) => ({
      slip: { employeeCode: code, month: '2026-11', employeeName: name, earnings: [{ code: 'BASIC', name: 'Basic', amount: 30000 }], deductions: [], gross: 30000, net: 30000 },
      ctx: { orgName: 'Stories', branchName: 'Central', draft: false },
    });
    const pdf = await payslipsPdf('Payslips 2026-11', [slip('Asha Rao', 'CEN-E0001'), slip('Ravi Menon', 'CEN-E0002'), slip('Zoya Khan', 'CEN-E0003')]);
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getTitle()).toBe('Payslips 2026-11');
  });
});
