import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { gstinCheck } from '../../src/purchasing/model.js';
import { remindTdsDue } from '../../src/tds/reminder.js';
import { depositDueDate, fyOf, quarterBounds, quarterOf, type Quarter } from '../../src/tds/rules.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * TDS (docs/TDS.md, D132): the settings (TAN, PAN, sections), TDS on payments in whole rupees with the vendor's year,
 * the payment form's advice, challans recorded against the deductions they paid (corrected, cancelled), a deposited
 * payment kept as it is, salary TDS from approved payroll runs, the returns, the overview, the workbook and the
 * deposit reminder. Who may, who may not, another branch, refusals in plain words, replays, wrong states, the audit
 * entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, finance: TestUser, accountant: TestUser, accountant2: TestUser, accountantN: TestUser, seniorC: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const FY = fyOf(TODAY);
const gstin = (first14: string) => first14 + gstinCheck(first14);

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, orgId: org, ...data, ...(requestId ? { requestId } : {}) }, null);
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => api<R>(action, data, by, null);
async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string; issues: { path: string }[] }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string; issues?: { path: string }[] }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message, issues: err.details?.issues ?? [] };
  }
  throw new Error('expected the call to fail');
}
const reasonOf = (r: PromiseSettledResult<unknown>) => ((r as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason;

const PDF = Buffer.from('%PDF-1.4\n% a scanned document\n').toString('base64');
const vendor = (over: Record<string, unknown> = {}) =>
  api<{ vendorId: string }>(
    'vendors-save',
    {
      name: 'Lotus Printers',
      contactName: 'Ravi',
      phone: '98765 43210',
      email: 'orders@lotus.test',
      gstin: gstin('29AABCL1234F1Z'),
      pan: 'AABCL1234F',
      address,
      paymentTermsDays: 30,
      tags: ['printing'],
      ...over,
    },
    owner,
  );
/** A bill without an order at a branch: ₹1,00,000 before GST, ₹1,18,000 with it. */
const bill = (branchId: string, vendorId: string, by: TestUser, billNumber: string) =>
  api<{ expenseId: string }>(
    'expenses-save',
    {
      branchId,
      kind: 'BILL',
      categoryId: 'repairs',
      vendorId,
      vendor: '',
      billNumber,
      description: 'Posters for the reading week',
      billDate: TODAY,
      dueOn: TODAY,
      amountMinor: 11_800_000,
      gstMinor: 1_800_000,
      file: { fileName: 'bill.pdf', content: PDF },
      submit: true,
    },
    by,
  );
/** Pays the whole bill less 2% TDS under 194C (₹2,000 on ₹1,00,000). */
const payWithTds = (expenseId: string, by: TestUser, over: Record<string, unknown> = {}) =>
  api<{ billPaymentId: string }>('finance-pay', { expenseId, paidOn: TODAY, amountMinor: 11_600_000, tdsMinor: 200_000, tdsBp: 200, tdsSection: '194C', mode: 'CASH', reference: '', ...over }, by);

const deductor = { name: 'Stories Corporate Private Limited', tan: 'BLRS12345C', pan: 'AABCS1234F', address: '12 MG Road, Bengaluru', responsible: 'Asha Rao', designation: 'Director' };
async function saveSettings(over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string) {
  const { defaults } = await ask<{ defaults: Record<string, unknown>[] }>('tds-settings', {}, by);
  return api('tds-saveSettings', { deductor, sections: defaults, ...over }, by, requestId);
}
const challan = (keys: string[], over: Record<string, unknown> = {}) => ({
  keys,
  bsrCode: '0510308',
  depositedOn: TODAY,
  serial: '00042',
  crn: '',
  minorHead: '200',
  taxRupees: 2000,
  surchargeRupees: 0,
  cessRupees: 0,
  interestRupees: 0,
  feeRupees: 0,
  othersRupees: 0,
  mode: 'NET_BANKING',
  bank: 'HDFC Bank',
  remarks: '',
  ...over,
});

interface Overview {
  deductions: { key: string; branchId: string | null; tdsMinor: number; amountMinor: number; form: string; section: string; challan: { id: string } | null }[];
  challans: { id: string; status: string }[];
  warnings: unknown[] | null;
  can: { manage: boolean; manageAll: boolean; workbook: boolean };
}
const overview = (by: TestUser, fy = FY) => ask<Overview>('tds-overview', { fy }, by);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, finance, accountant, accountant2, accountantN, seniorC] = await Promise.all(['owner', 'fin', 'acc', 'acc2', 'accn', 'slc'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  await give(accountant, ['ACCOUNTANT'], [cen]);
  await give(accountant2, ['ACCOUNTANT'], [cen]);
  await give(accountantN, ['ACCOUNTANT'], [nth]);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
});

describe('TDS settings', () => {
  it('are kept by someone with TDS for every branch, read by those who pay, replayed and audited', async () => {
    const first = await ask<{ settings: { deductor: { tan: string }; sections: { code: string }[] }; canManage: boolean }>('tds-settings', {}, accountant);
    expect(first.settings.deductor.tan).toBe('');
    expect(first.settings.sections.map((s) => s.code)).toContain('194C');
    expect(first.canManage).toBe(false);
    // Paying bills is enough to read them (the payment form); nothing at all is not.
    expect((await ask<{ canManage: boolean }>('tds-settings', {}, seniorC)).canManage).toBe(false);
    expect(await failure(ask('tds-settings', {}, await createUser('nobody@stories.test')))).toBe('FORBIDDEN');

    expect(await failure(saveSettings({}, accountant))).toBe('FORBIDDEN');
    expect(await failure(saveSettings({}, seniorC))).toBe('FORBIDDEN');
    const twice = await refusal(
      saveSettings({ sections: [(await ask<{ defaults: unknown[] }>('tds-settings', {}, owner)).defaults[0], (await ask<{ defaults: unknown[] }>('tds-settings', {}, owner)).defaults[0]] }),
    );
    expect(twice.message).toContain('listed twice');
    expect((await refusal(saveSettings({ deductor: { ...deductor, tan: 'BLR12345C' } }))).issues.map((i) => i.path)).toEqual(['deductor.tan']);

    const requestId = randomUUID();
    const saved = await saveSettings({}, owner, requestId);
    expect(await saveSettings({}, owner, requestId)).toEqual(saved);
    const after = await ask<{ settings: { deductor: { tan: string; pan: string } }; canManage: boolean }>('tds-settings', {}, finance);
    expect(after).toMatchObject({ settings: { deductor: { tan: 'BLRS12345C', pan: 'AABCS1234F' } }, canManage: true });
    expect(await auditEntries(org, 'config.tds')).toHaveLength(1);
  });
});

describe('TDS on payments', () => {
  it('is in whole rupees, keeps the part before GST and adds up the vendor’s year', async () => {
    const { vendorId } = await vendor();
    const b = await bill(cen, vendorId, accountant, 'LP-1');
    const paise = await refusal(payWithTds(b.expenseId, accountant, { tdsMinor: 200_050, amountMinor: 11_599_950 }));
    expect(paise.message).toContain('whole rupees');
    const { billPaymentId } = await payWithTds(b.expenseId, accountant);
    expect((await db.doc(`orgs/${org}/billPayments/${billPaymentId}`).get()).data()).toMatchObject({ baseMinor: 10_000_000, fy: FY, tdsFy: FY, tdsMinor: 200_000 });
    expect((await db.doc(`orgs/${org}/vendorYears/${vendorId}__${FY}`).get()).data()).toMatchObject({
      vendorId,
      fy: FY,
      baseMinor: 10_000_000,
      tdsMinor: 200_000,
      sections: { '194C': { baseMinor: 10_000_000, tdsMinor: 200_000 } },
    });
  });

  it('is advised on the payment form from the vendor’s work and year, to those who pay at the branch', async () => {
    const { vendorId } = await vendor();
    type Advice = { suggested: string | null; vendor: { pan: string | null } | null; soFar: { yearMinor: number; tdsMinor: number } };
    const fresh = await ask<Advice>('tds-payAdvice', { branchId: cen, vendorId, paidOn: TODAY }, accountant);
    expect(fresh).toMatchObject({ suggested: '194C', vendor: { pan: 'AABCL1234F' }, soFar: { yearMinor: 0, tdsMinor: 0 } });
    expect(await failure(ask('tds-payAdvice', { branchId: nth, vendorId, paidOn: TODAY }, accountant))).toBe('FORBIDDEN');
    expect(await failure(ask('tds-payAdvice', { branchId: cen, vendorId, paidOn: TODAY }, accountantN))).toBe('FORBIDDEN');
    const b = await bill(cen, vendorId, accountant, 'LP-2');
    await payWithTds(b.expenseId, accountant);
    // At North too: a vendor's year counts across branches.
    expect(await ask<Advice>('tds-payAdvice', { branchId: nth, vendorId, paidOn: TODAY }, accountantN)).toMatchObject({ soFar: { yearMinor: 10_000_000, tdsMinor: 200_000 } });
  });
});

describe('TDS challans', () => {
  async function deducted() {
    const { vendorId } = await vendor();
    const b = await bill(cen, vendorId, accountant, 'LP-10');
    const { billPaymentId } = await payWithTds(b.expenseId, accountant);
    const n = await bill(nth, vendorId, accountantN, 'LP-11');
    const north = await payWithTds(n.expenseId, accountantN);
    return { key: `P_${billPaymentId}`, northKey: `P_${north.billPaymentId}`, billPaymentId, expenseId: b.expenseId };
  }

  it('are recorded for the deductions of one’s branches, once, with the TDS they add up to', async () => {
    const { key, northKey, billPaymentId } = await deducted();
    // The overview: each sees the deductions of their branches.
    expect((await overview(accountant)).deductions.map((d) => d.key)).toEqual([key]);
    expect((await overview(owner)).deductions.map((d) => d.key).sort()).toEqual([key, northKey].sort());
    expect((await overview(accountant)).warnings).toBeNull();
    expect(await failure(overview(seniorC))).toBe('FORBIDDEN');

    // No TAN yet: nothing can be deposited under it.
    expect((await refusal(api('tds-recordChallan', challan([key]), accountant))).reason).toBe('NO_TAN');
    await saveSettings();
    expect(await failure(api('tds-recordChallan', challan([key]), seniorC))).toBe('FORBIDDEN');
    // Another branch's deduction.
    expect(await failure(api('tds-recordChallan', challan([northKey]), accountant))).toBe('FORBIDDEN');
    // The amounts, the dates and the numbers, in plain words.
    expect((await refusal(api('tds-recordChallan', challan([key], { taxRupees: 1999 }), accountant))).reason).toBe('TDS_AMOUNTS_DIFFER');
    expect((await refusal(api('tds-recordChallan', challan([key], { depositedOn: '2099-01-01' }), accountant))).message).toContain('future');
    expect((await refusal(api('tds-recordChallan', challan([key], { bsrCode: '051030' }), accountant))).issues.map((i) => i.path)).toEqual(['bsrCode']);
    expect((await refusal(api('tds-recordChallan', challan([]), accountant))).reason).toBe('NOTHING_TO_DEPOSIT');

    const requestId = randomUUID();
    const first = await api<{ challanId: string; number: string }>('tds-recordChallan', challan([key]), accountant, requestId);
    expect(await api('tds-recordChallan', challan([key]), accountant, requestId)).toEqual(first);
    expect(first.number).toBe('TDSC-00001');
    expect((await db.doc(`orgs/${org}/tdsChallans/${first.challanId}`).get()).data()).toMatchObject({
      status: 'RECORDED',
      form: '26Q',
      section: '194C',
      majorHead: '0020',
      cin: `0510308${TODAY.slice(8, 10)}${TODAY.slice(5, 7)}${TODAY.slice(0, 4)}00042`,
      keys: [key],
      branchIds: [cen],
      totalRupees: 2000,
      recordedBy: { uid: accountant.uid },
    });
    expect((await db.doc(`orgs/${org}/tdsLinks/${key}`).get()).data()).toMatchObject({ challanId: first.challanId, fy: FY });
    const [audited] = await expectDetailsApart(org, 'tds.challanRecord', 'tds.view');
    expect(audited.branchId).toBe(cen);
    expect((await overview(accountant)).deductions[0].challan?.id).toBe(first.challanId);

    // The same challan twice, and the same deduction in a second challan.
    expect((await refusal(api('tds-recordChallan', challan([northKey]), accountantN))).reason).toBe('CHALLAN_RECORDED');
    expect((await refusal(api('tds-recordChallan', challan([key], { serial: '00043' }), accountant2))).reason).toBe('TDS_DEPOSITED');

    // A deposited payment keeps its TDS, and isn't reversed.
    expect(
      (
        await refusal(
          api(
            'finance-correctPayment',
            { billPaymentId, tdsMinor: 100_000, tdsBp: 100, tdsSection: '194C', amountMinor: 11_700_000, paidOn: TODAY, mode: 'CASH', reference: '', reason: 'Wrong rate' },
            accountant,
          ),
        )
      ).reason,
    ).toBe('TDS_DEPOSITED');
    expect((await refusal(api('finance-reversePayment', { billPaymentId, reason: 'Paid twice' }, accountant))).reason).toBe('TDS_DEPOSITED');
  });

  it('for one deduction from two people at once: one stands', async () => {
    const { key } = await deducted();
    await saveSettings();
    const both = await Promise.allSettled([api('tds-recordChallan', challan([key]), accountant), api('tds-recordChallan', challan([key], { serial: '00077' }), accountant2)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(['TDS_DEPOSITED', 'ABORTED']).toContain(reasonOf(both.find((r) => r.status === 'rejected')!));
    expect((await db.collection(`orgs/${org}/tdsChallans`).get()).size).toBe(1);
  });

  it('are corrected by who recorded them or who changes everyone’s, and cancelled with a reason', async () => {
    const { key, billPaymentId } = await deducted();
    await saveSettings();
    const { challanId } = await api<{ challanId: string }>('tds-recordChallan', challan([key]), accountant);
    const fix = { ...challan([key], { serial: '00099', interestRupees: 30 }), challanId, reason: 'Serial number misread' };
    expect((await refusal(api('tds-correctChallan', fix, accountant2))).reason).toBe('NOT_YOURS');
    expect(await failure(api('tds-correctChallan', fix, accountantN))).toBe('FORBIDDEN');
    await api('tds-correctChallan', fix, finance);
    expect((await db.doc(`orgs/${org}/tdsChallans/${challanId}`).get()).data()).toMatchObject({ serial: '00099', interestRupees: 30, totalRupees: 2030 });
    // The old number is free again, the new one taken.
    expect((await db.doc(`orgs/${org}/tdsChallanKeys/0510308_${TODAY}_00042`).get()).exists).toBe(false);
    expect((await db.doc(`orgs/${org}/tdsChallanKeys/0510308_${TODAY}_00099`).get()).exists).toBe(true);
    expect(await auditEntries(org, 'tds.challanCorrect')).toHaveLength(1);

    await api('tds-cancelChallan', { challanId, reason: 'Recorded against the wrong month' }, accountant);
    expect((await db.doc(`orgs/${org}/tdsLinks/${key}`).get()).exists).toBe(false);
    expect((await refusal(api('tds-cancelChallan', { challanId, reason: 'Again' }, accountant))).reason).toBe('ALREADY_DECIDED');
    expect((await refusal(api('tds-correctChallan', fix, accountant))).reason).toBe('ALREADY_DECIDED');
    expect(await auditEntries(org, 'tds.challanCancel')).toHaveLength(1);
    // Its deduction is to deposit again, and its payment may change.
    expect((await overview(accountant)).deductions[0].challan).toBeNull();
    await api('finance-reversePayment', { billPaymentId, reason: 'Paid twice' }, accountant);
    expect((await overview(accountant)).deductions).toHaveLength(0);
    expect((await db.doc(`orgs/${org}/vendorYears/${(await db.doc(`orgs/${org}/billPayments/${billPaymentId}`).get()).get('vendor.id')}__${FY}`).get()).get('tdsMinor')).toBe(200_000);
  });
});

describe('salary TDS, returns, the workbook and the reminder', () => {
  const lastQuarter = (): { fy: string; quarter: Quarter } => {
    const q = quarterOf(TODAY);
    if (q > 1) return { fy: FY, quarter: (q - 1) as Quarter };
    const y = Number(FY.slice(0, 4)) - 1;
    return { fy: `${y}-${String((y + 1) % 100).padStart(2, '0')}`, quarter: 4 };
  };

  it('reads an approved payroll run’s TDS as a 24Q deduction at its branch', async () => {
    const month = TODAY.slice(0, 7);
    await db.doc(`orgs/${org}/payrollRuns/${month}_${cen}`).set({ month, branchId: cen, status: 'APPROVED', employees: 3, totals: { tds: 4500, gross: 150_000 } });
    await db.doc(`orgs/${org}/payrollRuns/${month}_HQ`).set({ month, branchId: null, status: 'APPROVED', employees: 1, totals: { tds: 1000, gross: 50_000 } });
    await db.doc(`orgs/${org}/payrollRuns/${month}_${nth}`).set({ month, branchId: nth, status: 'SUBMITTED', employees: 2, totals: { tds: 700, gross: 40_000 } });
    const mine = (await overview(accountant)).deductions;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ key: `R_${month}_${cen}`, form: '24Q', section: '192', tdsMinor: 450_000, amountMinor: 15_000_000 });
    expect((await overview(owner)).deductions.map((d) => d.key).sort()).toEqual([`R_${month}_${cen}`, `R_${month}_HQ`].sort());
    // Head office's run is deposited by someone who covers every branch.
    await saveSettings();
    expect(await failure(api('tds-recordChallan', challan([`R_${month}_HQ`], { taxRupees: 1000 }), accountant))).toBe('FORBIDDEN');
    // A salary challan can't take a vendor's deduction too.
    const { vendorId } = await vendor();
    const b = await bill(cen, vendorId, accountant, 'LP-20');
    const { billPaymentId } = await payWithTds(b.expenseId, accountant);
    expect((await refusal(api('tds-recordChallan', challan([`R_${month}_${cen}`, `P_${billPaymentId}`], { taxRupees: 6500 }), accountant))).reason).toBe('TDS_MIXED');
    await api('tds-recordChallan', challan([`R_${month}_${cen}`], { taxRupees: 4500 }), accountant);
  });

  it('are filed once the quarter is over, by someone with TDS for every branch', async () => {
    const now = { fy: FY, quarter: quarterOf(TODAY), form: '26Q', filedOn: TODAY, token: '123456789012345', reason: '' };
    expect((await refusal(api('tds-recordReturn', now, owner))).reason).toBe('QUARTER_NOT_OVER');
    const last = { ...lastQuarter(), form: '26Q', filedOn: TODAY, token: '123456789012345', reason: '' };
    expect(await failure(api('tds-recordReturn', last, accountant))).toBe('FORBIDDEN');
    expect((await refusal(api('tds-recordReturn', { ...last, token: '12345' }, owner))).issues.map((i) => i.path)).toEqual(['token']);
    const requestId = randomUUID();
    const first = await api('tds-recordReturn', last, owner, requestId);
    expect(await api('tds-recordReturn', last, owner, requestId)).toEqual(first);
    expect((await refusal(api('tds-recordReturn', { ...last, token: '999999999999999' }, finance))).message).toContain('Say why');
    expect((await refusal(api('tds-recordReturn', { ...last, reason: 'Correction statement' }, finance))).reason).toBe('ALREADY_DECIDED');
    await api('tds-recordReturn', { ...last, token: '999999999999999', reason: 'Correction statement' }, finance);
    const saved = (await db.doc(`orgs/${org}/tdsReturns/${last.fy}_Q${last.quarter}_26Q`).get()).data()!;
    expect(saved).toMatchObject({ token: '999999999999999', history: [{ token: '123456789012345', reason: 'Correction statement' }] });
    expect(await auditEntries(org, 'tds.returnFiled')).toHaveLength(1);
    expect(await auditEntries(org, 'tds.returnCorrect')).toHaveLength(1);
  });

  it('exports the quarter’s workbook for someone with TDS for every branch, audited', async () => {
    const { vendorId } = await vendor();
    // A vendor added before PANs were asked for, still without one: TDS at 20% (section 206AA).
    await db.doc(`orgs/${org}/vendors/${vendorId}`).update({ pan: null, gstin: null });
    const b = await bill(cen, vendorId, accountant, 'LP-30');
    await payWithTds(b.expenseId, accountant, { tdsMinor: 2_000_000, tdsBp: 2000, amountMinor: 9_800_000 });
    const q = quarterOf(TODAY);
    expect(await failure(ask('tds-workbook', { fy: FY, quarter: q }, accountant))).toBe('FORBIDDEN');
    const book = await ask<{ deductions: { deductee: { pan: string | null }; noPan: boolean; tdsMinor: number }[]; deductor: { name: string } }>('tds-workbook', { fy: FY, quarter: q }, owner);
    expect(book.deductions).toHaveLength(1);
    expect(book.deductions[0]).toMatchObject({ deductee: { pan: null }, noPan: true, tdsMinor: 2_000_000 });
    expect(await auditEntries(org, 'tds.exported')).toHaveLength(1);
  });

  it('reminds those who record challans before the 7th, once a month, of what their branches still owe', async () => {
    const { vendorId } = await vendor();
    const b = await bill(cen, vendorId, accountant, 'LP-40');
    await payWithTds(b.expenseId, accountant);
    const due = depositDueDate(TODAY);
    const morning = new Date(Date.parse(`${due}T03:00:00Z`) - 2 * 86_400_000);
    expect(await remindTdsDue(org, morning)).toBeGreaterThan(0);
    expect(await remindTdsDue(org, morning)).toBe(0);
    const told = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'tds.due').get()).docs.map((d) => d.data());
    expect(await told(accountant)).toHaveLength(1);
    expect((await told(accountant))[0]).toMatchObject({ title: expect.stringContaining('₹2,000'), link: '/ops/tds?tab=deducted' });
    expect(await told(owner)).toHaveLength(1);
    expect(await told(accountantN)).toHaveLength(0);
    expect(await told(seniorC)).toHaveLength(0);
    // Outside the days before the due day, nothing.
    expect(await remindTdsDue(org, new Date(Date.parse(`${due}T03:00:00Z`) + 2 * 86_400_000))).toBe(0);
    // The quarter bounds are what the returns use.
    expect(quarterBounds(FY, quarterOf(TODAY)).from <= TODAY).toBe(true);
  });
});
