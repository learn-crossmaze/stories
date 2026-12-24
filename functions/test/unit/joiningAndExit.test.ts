import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { staffSettingsOf } from '../../src/core/control.js';
import { countFrom, HEAD_OFFICE_KEY } from '../../src/hr/headcount.js';
import { asksFrom, joiningCode, joiningCodeMatches, linkStatusNow } from '../../src/hr/joining.js';
import { exitMonthOf, withExitDeduction } from '../../src/hr/payroll.js';
import { NO_INPUTS } from '../../src/hr/payrollRules.js';

// Staff details settings, the joining link's rules, the headcount recount and the deduction at exit without the
// emulator (docs/HRMS.md §16, §18, §19; D144, D146, D147).

/** A stored document as the code reads it: `get` of a field, dotted paths included. */
const snap = (data: Record<string, unknown> | null) =>
  ({
    exists: data !== null,
    get: (path: string) => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), data ?? undefined),
    data: () => data ?? undefined,
  }) as never;

describe('Master Control → Staff details', () => {
  it('starts with Aadhaar, PAN and bank needed, a photo and the Aadhaar card asked for, and seven days', () => {
    const s = staffSettingsOf(undefined);
    expect(s.idDetails).toEqual({ aadhaar: 'REQUIRED', pan: 'REQUIRED', bank: 'REQUIRED', uan: 'OPTIONAL', esiNumber: 'OPTIONAL' });
    expect(s.joiningDocuments).toMatchObject({ photo: 'REQUIRED', aadhaar: 'REQUIRED', education: 'OPTIONAL' });
    expect(s.joiningLinkDays).toBe(7);
    expect(s.exitDeductionKinds.map((k) => k.key)).toEqual(['NOTICE_SHORTFALL', 'SALARY_ADVANCE', 'ASSET_NOT_RETURNED', 'OTHER']);
  });

  it('a link asks only for what is not switched off', () => {
    const asks = asksFrom({
      idDetails: { aadhaar: 'REQUIRED', pan: 'OFF', bank: 'OPTIONAL', uan: 'OFF', esiNumber: 'OFF' },
      joiningDocuments: { photo: 'REQUIRED', aadhaar: 'OFF', 'pan-card': 'OFF', 'address-proof': 'OPTIONAL', 'bank-proof': 'OFF', education: 'OFF' },
    });
    expect(asks).toEqual({ ids: { aadhaar: 'REQUIRED', bank: 'OPTIONAL' }, documents: { photo: 'REQUIRED', 'address-proof': 'OPTIONAL' } });
  });
});

describe('the joining link', () => {
  it('has a code worked out from its id, never stored, that only matches its own link', () => {
    const code = joiningCode('link1');
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(joiningCode('link1')).toBe(code);
    expect(joiningCodeMatches('link1', code)).toBe(true);
    expect(joiningCodeMatches('link2', code)).toBe(false);
    expect(joiningCodeMatches('link1', code.slice(0, 63))).toBe(false);
  });

  it('is expired once its time has passed while it still worked, whatever is stored', () => {
    const at = (status: string, ms: number) => snap({ status, expiresAt: Timestamp.fromMillis(ms) });
    const now = 1_800_000_000_000;
    expect(linkStatusNow(at('SENT', now - 1), now)).toBe('EXPIRED');
    expect(linkStatusNow(at('OPENED', now + 1), now)).toBe('OPENED');
    expect(linkStatusNow(at('SUBMITTED', now - 1), now)).toBe('SUBMITTED');
    expect(linkStatusNow(at('REVOKED', now - 1), now)).toBe('REVOKED');
  });
});

describe('the headcount recount', () => {
  it('counts joiners who joined and leavers who left, by branch and month, from the month given', () => {
    const counts = countFrom(
      [
        { branchId: 'b1', status: 'ACTIVE', joiningDate: '2026-03-02', exitDate: null },
        { branchId: 'b1', status: 'OFFBOARDED', joiningDate: '2025-01-10', exitDate: '2026-03-31' },
        { branchId: null, status: 'NOTICE_PERIOD', joiningDate: '2026-04-01', exitDate: null },
        // Not joined yet: the date on the record is a plan.
        { branchId: 'b1', status: 'ONBOARDING', joiningDate: '2026-03-20', exitDate: null },
        { branchId: 'b1', status: 'DRAFT', joiningDate: '2026-03-21', exitDate: null },
        // Before the months counted.
        { branchId: 'b2', status: 'ACTIVE', joiningDate: '2024-01-01', exitDate: null },
      ],
      '2025-12',
    );
    expect(counts.get('b1')).toEqual({ '2026-03': { joined: 1, left: 1 } });
    expect(counts.get(HEAD_OFFICE_KEY)).toEqual({ '2026-04': { joined: 1, left: 0 } });
    expect(counts.has('b2')).toBe(false);
  });
});

describe('the deduction at exit', () => {
  const leaver = snap({ noticeEndDate: '2026-12-20', exitDate: null });
  const deduction = snap({ amount: 4500, name: 'Notice not served' });

  it('goes into the payroll of the month they leave, as one more deduction with its name', () => {
    expect(exitMonthOf(leaver)).toBe('2026-12');
    expect(withExitDeduction(NO_INPUTS, leaver, deduction, '2026-12').otherDeductions).toEqual([{ name: 'Notice not served', amount: 4500 }]);
    const withOther = { ...NO_INPUTS, otherDeductions: [{ name: 'Canteen', amount: 300 }] };
    expect(withExitDeduction(withOther, leaver, deduction, '2026-12').otherDeductions).toHaveLength(2);
  });

  it('stays out of any other month, and when there is none', () => {
    expect(withExitDeduction(NO_INPUTS, leaver, deduction, '2026-11')).toBe(NO_INPUTS);
    expect(withExitDeduction(NO_INPUTS, leaver, snap(null), '2026-12')).toBe(NO_INPUTS);
    expect(withExitDeduction(NO_INPUTS, leaver, null, '2026-12')).toBe(NO_INPUTS);
    // An exit date set later moves it with the person.
    expect(withExitDeduction(NO_INPUTS, snap({ noticeEndDate: '2026-12-20', exitDate: '2027-01-05' }), deduction, '2027-01').otherDeductions).toHaveLength(1);
  });
});
