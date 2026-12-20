import { readFileSync } from 'node:fs';

import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import { brandingOf, LOGO_TYPES, publicBranding } from '../../src/core/branding.js';
import { allBranchValues, branchValues, inEffect } from '../../src/core/overrides.js';
import { branchState, stateCode, STATES } from '../../src/core/states.js';
import { shiftRules } from '../../src/hr/attendance.js';
import { brandRgb, embedLogo } from '../../src/core/letterhead.js';
import { branchTypeIds } from '../../src/hr/leave.js';
import { letterPdf } from '../../src/hr/letterPdf.js';
import { DEFAULT_SETTINGS, ptFor } from '../../src/hr/payrollRules.js';
import { payslipPdf } from '../../src/hr/payslipPdf.js';

/** A stored document as handlers see it (dotted reads included). Synthetic data only. */
const doc = (data: Record<string, unknown> | null, id = 'doc_1') =>
  ({
    id,
    exists: data !== null,
    data: () => data ?? undefined,
    get: (field: string) => field.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], data ?? undefined),
  }) as unknown as DocumentSnapshot;

/** The smallest PNG there is: one transparent pixel. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('branch settings (docs/DECISIONS.md D31)', () => {
  it('a branch value wins, then the organization’s, then the standard one, and says where it came from', () => {
    expect(inEffect(24, 48, 72)).toEqual({ value: 24, from: 'branch' });
    expect(inEffect(undefined, 48, 72)).toEqual({ value: 48, from: 'org' });
    expect(inEffect(null, null, 72)).toEqual({ value: 72, from: 'default' });
    // Zero is a value, not "not set": a branch may ask for no second approval at all.
    expect(inEffect(0, 500_00, 0)).toEqual({ value: 0, from: 'branch' });
  });

  it('reads one branch’s own values, none for head office, and lists the branches that changed something', () => {
    const config = doc({ reservationHoldHours: 48, branches: { branch_a: { reservationHoldHours: 24 }, branch_b: {}, junk: 'x' } });
    expect(branchValues(config, 'branch_a')).toEqual({ reservationHoldHours: 24 });
    expect(branchValues(config, 'branch_b')).toEqual({});
    expect(branchValues(config, 'junk')).toEqual({});
    expect(branchValues(config, null)).toEqual({});
    expect(branchValues(doc(null), 'branch_a')).toEqual({});
    expect(allBranchValues(config)).toEqual({ branch_a: { reservationHoldHours: 24 } });
  });

  it('a shift’s timings at a branch: the branch’s own, else the shift’s', () => {
    const own = { start: '10:00', end: '18:00', breakMinutes: 30, graceMinutes: 5, halfDayMinutes: 240, fullDayMinutes: 480 };
    const shift = doc({ name: 'Day', start: '09:00', end: '17:00', breakMinutes: 0, graceMinutes: 10, halfDayMinutes: 240, fullDayMinutes: 480, branches: { branch_a: own } });
    expect(shiftRules(shift, 'branch_a')).toEqual(own);
    expect(shiftRules(shift, 'branch_b')).toMatchObject({ start: '09:00', end: '17:00', graceMinutes: 10 });
    expect(shiftRules(shift, null)).toMatchObject({ start: '09:00' });
  });

  it('the leave types a branch uses: its own list, else every type (null)', () => {
    const config = doc({ branches: { branch_a: { typeIds: ['CL', 'SL', 7] } } });
    expect(branchTypeIds(config, 'branch_a')).toEqual(['CL', 'SL']);
    expect(branchTypeIds(config, 'branch_b')).toBeNull();
    expect(branchTypeIds(config, null)).toBeNull();
    expect(branchTypeIds(undefined, 'branch_a')).toBeNull();
  });

  it('professional tax: the slabs of the branch’s state, else the organization’s', () => {
    const maharashtra = {
      enabled: true,
      slabs: [
        { from: 0, amount: 0 },
        { from: 10000, amount: 200 },
      ],
      februaryAmount: 300,
    };
    const settings = { ...DEFAULT_SETTINGS, ptStates: { MH: maharashtra } };
    expect(ptFor(settings, 'MH')).toEqual({ pt: maharashtra, state: 'MH' });
    expect(ptFor(settings, 'KA')).toEqual({ pt: DEFAULT_SETTINGS.pt, state: null });
    expect(ptFor(settings, null)).toEqual({ pt: DEFAULT_SETTINGS.pt, state: null });
    // Settings saved before states had slabs.
    expect(ptFor(DEFAULT_SETTINGS, 'MH')).toEqual({ pt: DEFAULT_SETTINGS.pt, state: null });
  });

  it('the console offers the same states the server accepts', () => {
    // Read as text: the web app's sources are outside this package.
    const web = readFileSync(new URL('../../../apps/web/src/shared/states.ts', import.meta.url), 'utf8');
    const listed = Object.fromEntries([...web.matchAll(/^ {2}([A-Z]{2}): '([^']+)',$/gm)].map((m) => [m[1], m[2]]));
    expect(listed).toEqual(STATES);
    expect(stateCode.safeParse('KA').success).toBe(true);
    expect(stateCode.safeParse('Karnataka').success).toBe(false);
  });

  it('a branch is in the state chosen for it, else the one its address names', () => {
    expect(branchState({ stateCode: 'MH', address: { state: 'Karnataka' } })).toBe('MH');
    // Branches saved before a state could be chosen.
    expect(branchState({ address: { state: '  tamil nadu ' } })).toBe('TN');
    expect(branchState({ stateCode: null, address: { state: 'Karnataka' } })).toBe('KA');
    // Nothing payroll could go by: a short form, a misspelling, an unknown code, nothing at all.
    expect(branchState({ address: { state: 'KA' } })).toBeNull();
    expect(branchState({ address: { state: 'Karnatka' } })).toBeNull();
    expect(branchState({ stateCode: 'constructor', address: { state: '' } })).toBeNull();
    expect(branchState(undefined)).toBeNull();
  });
});

describe('organization branding (docs/DECISIONS.md D30)', () => {
  it('reads what is stored, anything unexpected as not set, and never hands browsers the Storage path', () => {
    const b = brandingOf(doc({ branding: { shortName: '  Readers ', color: '#1F6F8B', logoUrl: 'https://example.test/l.png', logoPath: 'branding/org_1/x.png' } }));
    expect(b).toEqual({ shortName: 'Readers', color: '#1f6f8b', logoUrl: 'https://example.test/l.png', logoPath: 'branding/org_1/x.png' });
    expect(publicBranding(b)).toEqual({ shortName: 'Readers', color: '#1f6f8b', logoUrl: 'https://example.test/l.png' });
    expect(brandingOf(doc({ branding: { shortName: '', color: 'red', logoUrl: 5 } }))).toEqual({ shortName: null, color: null, logoUrl: null, logoPath: null });
    expect(brandingOf(doc({}))).toEqual({ shortName: null, color: null, logoUrl: null, logoPath: null });
  });

  it('takes PNG and JPEG logos only (what a PDF letterhead can draw)', () => {
    expect(LOGO_TYPES.map((t) => t.ext).sort()).toEqual(['jpg', 'png']);
    expect(LOGO_TYPES.some((t) => t.matches(PNG))).toBe(true);
    expect(LOGO_TYPES.some((t) => t.matches(Buffer.from('RIFF0000WEBPVP8 ', 'latin1')))).toBe(false);
  });

  it('turns the brand colour into a PDF colour, with a fallback', () => {
    expect(brandRgb('#ff8000', { type: 'RGB', red: 0, green: 0, blue: 0 } as never)).toMatchObject({ red: 1, green: 128 / 255, blue: 0 });
    const grey = brandRgb(null, { type: 'RGB', red: 0.5, green: 0.5, blue: 0.5 } as never);
    expect(grey).toMatchObject({ red: 0.5 });
  });

  it('puts the logo on payslips and letters, scaled to the letterhead; an unreadable logo leaves the name alone', async () => {
    const pdf = await PDFDocument.create();
    const placed = await embedLogo(pdf, { bytes: new Uint8Array(PNG), kind: 'png' });
    expect(placed).toMatchObject({ width: 40, height: 40 });
    expect(await embedLogo(pdf, { bytes: new Uint8Array([1, 2, 3]), kind: 'jpg' })).toBeNull();
    expect(await embedLogo(pdf, null)).toBeNull();

    const brand = { logo: { bytes: new Uint8Array(PNG), kind: 'png' as const }, color: '#1f6f8b' };
    const plain = await payslipPdf({ employeeCode: 'CEN-E0001', month: '2026-09', employeeName: 'Asha', earnings: [] }, { orgName: 'Readers', branchName: 'Central', draft: false });
    const branded = await payslipPdf({ employeeCode: 'CEN-E0001', month: '2026-09', employeeName: 'Asha', earnings: [] }, { orgName: 'Readers', branchName: 'Central', draft: false, brand });
    // Image objects in the file (a PNG with transparency adds a second one, its mask).
    const images = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1').split('/Subtype /Image').length - 1;
    expect(images(plain)).toBe(0);
    expect(images(branded)).toBeGreaterThan(0);

    const letter = {
      number: 'OFF/1',
      issuedOn: '2026-12-18',
      recipientName: 'Asha',
      recipientCode: 'CEN-E0001',
      subject: 'Offer',
      body: 'Welcome.',
      acceptance: false,
      signatoryName: 'Hema',
      signatoryTitle: 'HR',
    };
    expect(images(await letterPdf(letter, { orgName: 'Readers', branchLines: ['Central'], preview: false, brand }))).toBeGreaterThan(0);
    expect(images(await letterPdf(letter, { orgName: 'Readers', branchLines: ['Central'], preview: false }))).toBe(0);
  });
});
