import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { givePaymentsTheirYears } from '../../src/expenses/paymentYears.js';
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
/** The last March, in the year before this one, and the first day of this financial year (never in the future). */
const MARCH = `${FY.slice(0, 4)}-03-25`;
const APRIL = `${FY.slice(0, 4)}-04-01`;
const LAST_FY = fyOf(MARCH);
const gstin = (first14: string) => first14 + gstinCheck(first14);

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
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
const bill = (branchId: string, vendorId: string, by: TestUser, billNumber: string, over: Record<string, unknown> = {}) =>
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
      ...over,
    },
    by,
  );
/** Pays the whole bill less 2% TDS under 194C (₹2,000 on ₹1,00,000). */
const payWithTds = (expenseId: string, by: TestUser, over: Record<string, unknown> = {}) =>
  api<{ billPaymentId: string }>('finance-pay', { expenseId, paidOn: TODAY, amountMinor: 11_600_000, tdsMinor: 200_000, tdsBp: 200, tdsSection: '194C', mode: 'CASH', reference: '', ...over }, by);

const deductor = { address: '12 MG Road, Bengaluru', responsible: 'Asha Rao', designation: 'Director' };
async function saveSettings(over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string) {
  const { defaults } = await ask<{ defaults: Record<string, unknown>[] }>('tds-settings', {}, by);
  return api('tds-saveSettings', { deductor, sections: defaults, ...over }, by, requestId);
}
/**
 * The organisation's TAN and PAN, kept once in Master Control → Organisation (core/orgTax.ts), as TDS files under them.
 * Saved from the version the owner's page last read, unless one is given (a replay sends the same call again).
 */
const taxIds = { legalName: 'Stories Corporate Private Limited', pan: 'AABCS1234F', tan: 'BLRS12345C' };
async function register(over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string, version?: number) {
  const expectedVersion = version ?? (await ask<{ sections: Record<string, { version: number }> }>('config-control', { branchId: null }, owner)).sections.organisation.version;
  return api('config-setControl', { section: 'organisation', branchId: null, values: { ...taxIds, ...over }, reset: [], expectedVersion }, by, requestId);
}
const controlDoc = async () => (await db.doc(`orgs/${org}/config/control`).get()).get('organisation') as Record<string, string>;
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
    const first = await ask<{ settings: { deductor: { tan: string; name: string }; sections: { code: string }[] }; canManage: boolean }>('tds-settings', {}, accountant);
    expect(first.settings.deductor).toMatchObject({ tan: '', name: 'Stories Corporate' });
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
    // The TAN and PAN are the organisation's (2026-12-22: no longer kept in the TDS settings).
    expect(await failure(saveSettings({ deductor: { ...deductor, tan: 'BLRS12345C' } }))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    const saved = await saveSettings({}, owner, requestId);
    expect(await saveSettings({}, owner, requestId)).toEqual(saved);
    await register();
    const after = await ask<{ settings: { deductor: Record<string, string> }; canManage: boolean }>('tds-settings', {}, finance);
    expect(after).toMatchObject({ settings: { deductor: { ...deductor, tan: 'BLRS12345C', pan: 'AABCS1234F', name: 'Stories Corporate Private Limited' } }, canManage: true });
    expect(await auditEntries(org, 'config.tds')).toHaveLength(1);
  });
});

describe('the organisation’s tax registration', () => {
  it('is kept once, in Master Control → Organisation, by its owners, whatever modules are on, replayed and audited', async () => {
    // 2026-12-22: the TAN and PAN TDS files under are those of Master Control → Organisation (the merge of D95 and
    // D132): one place to enter them. Only who keeps Master Control: not those who keep the TDS.
    expect(await failure(register({}, finance))).toBe('FORBIDDEN');
    expect(await failure(register({}, accountant))).toBe('FORBIDDEN');
    expect((await refusal(register({ tan: 'BLR12345C' }))).issues.map((i) => i.path)).toEqual(['values.tan']);
    expect((await refusal(register({ pan: 'AABCS1234' }))).issues.map((i) => i.path)).toEqual(['values.pan']);
    // TDS switched off for the organisation: the registration is kept all the same.
    await db.doc(`orgs/${org}/config/modules`).set({ states: { tds: 'OFF' } }, { merge: true });
    const requestId = randomUUID();
    const first = await register({ pan: 'aabcs1234f' }, owner, requestId, 0);
    expect(await register({ pan: 'aabcs1234f' }, owner, requestId, 0)).toEqual(first);
    expect(await controlDoc()).toEqual(taxIds);
    const [entry] = await auditEntries(org, 'config.control');
    expect(entry).toMatchObject({ entityType: 'config', entityId: 'organisation' });
    expect(await auditEntries(org, 'config.control')).toHaveLength(1);
    // Emptied again: nothing can be deposited under a TAN that isn't there.
    await register({ legalName: '', pan: '', tan: '' });
    expect(await controlDoc()).toEqual({ legalName: '', pan: '', tan: '' });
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

  const yearOf = async (vendorId: string, fy: string) => (await db.doc(`orgs/${org}/vendorYears/${vendorId}__${fy}`).get()).data();
  const fix = (billPaymentId: string, over: Record<string, unknown> = {}) =>
    api(
      'finance-correctPayment',
      { billPaymentId, amountMinor: 11_600_000, tdsMinor: 200_000, tdsBp: 200, tdsSection: '194C', paidOn: TODAY, mode: 'CASH', reference: '', reason: 'Wrong date', ...over },
      accountant,
    );

  it('moves to the other year when a correction moves the day from March to April, and leaves it when reversed', async () => {
    const { vendorId } = await vendor();
    const b = await bill(cen, vendorId, accountant, 'LP-3', { billDate: MARCH, dueOn: MARCH });
    const { billPaymentId } = await payWithTds(b.expenseId, accountant, { paidOn: MARCH });
    expect(await yearOf(vendorId, LAST_FY)).toMatchObject({ baseMinor: 10_000_000, tdsMinor: 200_000, sections: { '194C': { baseMinor: 10_000_000 } } });
    await fix(billPaymentId, { paidOn: APRIL });
    // Last year's loses it all, this year's gains it, month and section included.
    expect(await yearOf(vendorId, LAST_FY)).toMatchObject({ baseMinor: 0, paidMinor: 0, tdsMinor: 0, sections: { '194C': { baseMinor: 0, tdsMinor: 0 } } });
    expect(await yearOf(vendorId, FY)).toMatchObject({ baseMinor: 10_000_000, paidMinor: 11_600_000, tdsMinor: 200_000, months: { [APRIL.slice(0, 7)]: 10_000_000 } });
    expect((await db.doc(`orgs/${org}/billPayments/${billPaymentId}`).get()).data()).toMatchObject({ fy: FY, tdsFy: FY, paidOn: APRIL });
    expect((await overview(accountant, LAST_FY)).deductions).toHaveLength(0);
    expect((await overview(accountant)).deductions.map((d) => d.key)).toEqual([`P_${billPaymentId}`]);
    await api('finance-reversePayment', { billPaymentId, reason: 'Paid twice' }, accountant);
    expect(await yearOf(vendorId, FY)).toMatchObject({ baseMinor: 0, paidMinor: 0, tdsMinor: 0 });
  });

  it('gives payments recorded before payments kept their year their year, once, and counts them in the vendor’s', async () => {
    const { vendorId } = await vendor();
    const legacy = async (n: string, tdsMinor = 200_000) => {
      const b = await bill(cen, vendorId, accountant, n);
      const { billPaymentId } = await payWithTds(b.expenseId, accountant);
      // As a payment of the first months of Purchases & payments was: no year, no part before GST, never counted.
      const del = FieldValue.delete();
      await db.doc(`orgs/${org}/billPayments/${billPaymentId}`).update({ fy: del, tdsFy: del, baseMinor: del, tdsMinor, amountMinor: 11_800_000 - tdsMinor });
      return billPaymentId;
    };
    const kept = await legacy('LP-4');
    // A TDS with paise, as payments then could have.
    const paise = await legacy('LP-5', 200_050);
    const reversed = await legacy('LP-6');
    await db.doc(`orgs/${org}/vendorYears/${vendorId}__${FY}`).delete();
    expect((await overview(accountant)).deductions).toHaveLength(0);

    // Reversed before it has a year: the vendor's year isn't taken below what it counted.
    await api('finance-reversePayment', { billPaymentId: reversed, reason: 'Paid twice' }, accountant);
    expect(await yearOf(vendorId, FY)).toBeUndefined();
    // Corrected without touching its TDS: the paise may stay (2026-12-22: refused before).
    await fix(paise, { amountMinor: 11_599_950, tdsMinor: 200_050, reference: 'Cheque 000123', reason: 'Reference missing' });
    expect(await yearOf(vendorId, FY)).toMatchObject({ baseMinor: 10_000_000, tdsMinor: 200_050 });
    expect((await refusal(fix(paise, { amountMinor: 11_599_940, tdsMinor: 200_060 }))).message).toContain('whole rupees');

    expect(await givePaymentsTheirYears()).toBe(2);
    expect(await givePaymentsTheirYears()).toBe(0);
    expect((await db.doc(`orgs/${org}/billPayments/${kept}`).get()).data()).toMatchObject({ fy: FY, tdsFy: FY, baseMinor: 10_000_000 });
    expect((await db.doc(`orgs/${org}/billPayments/${reversed}`).get()).data()).toMatchObject({ fy: FY, tdsFy: FY, status: 'REVERSED' });
    // The one kept and the one corrected count; the reversed one doesn't.
    expect(await yearOf(vendorId, FY)).toMatchObject({ baseMinor: 20_000_000, tdsMinor: 400_050 });
    expect((await overview(accountant)).deductions.map((d) => d.key).sort()).toEqual([`P_${kept}`, `P_${paise}`].sort());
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
    await register();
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
    await register();
    const both = await Promise.allSettled([api('tds-recordChallan', challan([key]), accountant), api('tds-recordChallan', challan([key], { serial: '00077' }), accountant2)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(['TDS_DEPOSITED', 'ABORTED']).toContain(reasonOf(both.find((r) => r.status === 'rejected')!));
    expect((await db.collection(`orgs/${org}/tdsChallans`).get()).size).toBe(1);
  });

  it('are corrected by who recorded them or who changes everyone’s, and cancelled with a reason', async () => {
    const { key, billPaymentId } = await deducted();
    await register();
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

  // 2026-12-22: the deductions a correction adds and takes out, replays and two people at once.
  async function threeAtCentral() {
    const { vendorId } = await vendor();
    const keys: string[] = [];
    for (const n of ['LP-50', 'LP-51', 'LP-52']) {
      const b = await bill(cen, vendorId, accountant, n);
      keys.push(`P_${(await payWithTds(b.expenseId, accountant)).billPaymentId}`);
    }
    await register();
    return keys;
  }
  const linkOf = async (key: string) => (await db.doc(`orgs/${org}/tdsLinks/${key}`).get()).data();

  it('takes deductions out and puts others in when corrected, and keeps each link with its challan', async () => {
    const [k1, k2, k3] = await threeAtCentral();
    const { challanId } = await api<{ challanId: string }>('tds-recordChallan', challan([k1, k2], { taxRupees: 4000 }), accountant);
    // A deduction in another challan can't be put in this one.
    const other = await api<{ challanId: string }>('tds-recordChallan', challan([k3], { serial: '00050' }), accountant);
    const fix = { ...challan([k2, k3], { taxRupees: 4000 }), challanId, reason: 'The wrong payment was ticked' };
    expect((await refusal(api('tds-correctChallan', fix, accountant))).reason).toBe('TDS_DEPOSITED');
    await api('tds-cancelChallan', { challanId: other.challanId, reason: 'Recorded twice' }, accountant);

    const requestId = randomUUID();
    const first = await api('tds-correctChallan', fix, accountant, requestId);
    // The same request again: replayed, not done twice.
    expect(await api('tds-correctChallan', fix, accountant, requestId)).toEqual(first);
    expect((await db.doc(`orgs/${org}/tdsChallans/${challanId}`).get()).data()).toMatchObject({
      keys: [k2, k3],
      corrections: [{ reason: 'The wrong payment was ticked', before: { keys: [k1, k2] } }],
    });
    expect(await auditEntries(org, 'tds.challanCorrect')).toHaveLength(1);
    // k1 is to deposit again; k2's link is kept, k3's made, both naming this challan.
    expect(await linkOf(k1)).toBeUndefined();
    expect(await linkOf(k2)).toMatchObject({ challanId, challanNumber: 'TDSC-00001' });
    expect(await linkOf(k3)).toMatchObject({ challanId, challanNumber: 'TDSC-00001' });
    const listed = new Map((await overview(accountant)).deductions.map((d) => [d.key, d.challan?.id ?? null]));
    expect([listed.get(k1), listed.get(k2), listed.get(k3)]).toEqual([null, challanId, challanId]);
  });

  it('is cancelled once when asked again, and a correction at the same time leaves nothing linked', async () => {
    const [k1, k2] = await threeAtCentral();
    const { challanId } = await api<{ challanId: string }>('tds-recordChallan', challan([k1, k2], { taxRupees: 4000 }), accountant);
    const requestId = randomUUID();
    const cancelled = await api('tds-cancelChallan', { challanId, reason: 'Recorded against the wrong month' }, accountant, requestId);
    expect(await api('tds-cancelChallan', { challanId, reason: 'Recorded against the wrong month' }, accountant, requestId)).toEqual(cancelled);
    expect(await auditEntries(org, 'tds.challanCancel')).toHaveLength(1);

    // Another challan, cancelled and corrected at once: whichever comes first, it ends cancelled with nothing linked.
    const second = await api<{ challanId: string }>('tds-recordChallan', challan([k1, k2], { taxRupees: 4000, serial: '00060' }), accountant);
    const both = await Promise.allSettled([
      api('tds-cancelChallan', { challanId: second.challanId, reason: 'Paid by mistake' }, accountant),
      api('tds-correctChallan', { ...challan([k1], { serial: '00061', taxRupees: 2000 }), challanId: second.challanId, reason: 'One payment only' }, finance),
    ]);
    expect(both.some((r) => r.status === 'fulfilled')).toBe(true);
    for (const r of both) if (r.status === 'rejected') expect(['ALREADY_DECIDED', 'ABORTED']).toContain(reasonOf(r));
    const c = (await db.doc(`orgs/${org}/tdsChallans/${second.challanId}`).get()).data()!;
    const numbers = (await db.collection(`orgs/${org}/tdsChallanKeys`).get()).size;
    if (both[0].status === 'fulfilled') {
      expect(c.status).toBe('CANCELLED');
      expect(await linkOf(k1)).toBeUndefined();
      expect(await linkOf(k2)).toBeUndefined();
      expect(numbers).toBe(0);
    } else {
      // The cancel lost to the correction: the challan stands as corrected, its links and number with it.
      expect(c).toMatchObject({ status: 'RECORDED', keys: [k1], serial: '00061' });
      expect(await linkOf(k1)).toMatchObject({ challanId: second.challanId });
      expect(await linkOf(k2)).toBeUndefined();
      expect(numbers).toBe(1);
    }
  });

  it('deposits one financial year’s TDS: March’s and April’s go on two challans', async () => {
    const { vendorId } = await vendor();
    const march = await bill(cen, vendorId, accountant, 'LP-60', { billDate: MARCH, dueOn: MARCH });
    const inMarch = await payWithTds(march.expenseId, accountant, { paidOn: MARCH });
    const now = await bill(cen, vendorId, accountant, 'LP-61');
    const inYear = await payWithTds(now.expenseId, accountant);
    await register();
    const mixed = await refusal(api('tds-recordChallan', challan([`P_${inMarch.billPaymentId}`, `P_${inYear.billPaymentId}`], { taxRupees: 4000 }), accountant));
    expect(mixed).toMatchObject({ reason: 'TDS_MIXED', message: expect.stringContaining('one financial year') });
    // Each on its own goes through.
    await api('tds-recordChallan', challan([`P_${inMarch.billPaymentId}`]), accountant);
    await api('tds-recordChallan', challan([`P_${inYear.billPaymentId}`], { serial: '00070' }), accountant);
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
    await register();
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

  it('gives the 24Q annexure the whole PAN, kept apart from the profile, only to those who see private details', async () => {
    const month = TODAY.slice(0, 7);
    const runId = `${month}_${cen}`;
    await db.doc(`orgs/${org}/payrollRuns/${runId}`).set({ month, branchId: cen, status: 'APPROVED', employees: 1, totals: { tds: 1500, gross: 60_000 } });
    await db.doc(`orgs/${org}/employees/e1`).set({ code: 'EMP-001', fullName: 'Asha Nair', branchId: cen, status: 'ACTIVE' });
    // Written before the numbers were kept apart; the maintenance step moves the PAN to private/ids.
    await db.doc(`orgs/${org}/employees/e1/private/profile`).set({ pan: 'ABCDE1234F' });
    const { keepIdsApart } = await import('../../src/hr/idsApart.js');
    expect(await keepIdsApart()).toBe(1);
    expect((await db.doc(`orgs/${org}/employees/e1/private/profile`).get()).get('pan')).toBeUndefined();
    await db
      .doc(`orgs/${org}/payslips/${runId}_e1`)
      .set({ month, runId, branchId: cen, employeeId: 'e1', employeeCode: 'EMP-001', employeeName: 'Asha Nair', published: true, tds: 1500, gross: 60_000, panLast4: '234F' });
    type Book = { employees: { employeeId: string; pan: string | null }[] | null; fullPans: boolean };
    const q = quarterOf(TODAY);
    // 2026-12-24: the annexure read the PAN from the profile and came back masked for everyone once it moved.
    const full = await ask<Book>('tds-workbook', { fy: FY, quarter: q }, finance);
    expect(full).toMatchObject({ fullPans: true, employees: [{ employeeId: 'e1', pan: 'ABCDE1234F' }] });
    // The owner sees every payslip but not employees' private details: the PAN behind Xs.
    const masked = await ask<Book>('tds-workbook', { fy: FY, quarter: q }, owner);
    expect(masked).toMatchObject({ fullPans: false, employees: [{ employeeId: 'e1', pan: 'XXXXXX234F' }] });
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

  it('reminds someone who records challans for two organisations of each one’s TDS', async () => {
    const other = (await call<{ orgId: string }>(orgs.create, sa, { name: 'StoryMaze Franchise', type: 'FRANCHISE' })).orgId;
    const otherBranch = (await call<{ branchId: string }>(branches.create, sa, { orgId: other, code: 'FRN', name: 'Franchise', address, contact })).branchId;
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: other, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: other, email: finance.email, roles: ['FINANCE_ADMIN'], branchIds: ['*'] });
    for (const [o, branchId] of [
      [org, cen],
      [other, otherBranch],
    ]) {
      const { vendorId } = await vendor({ orgId: o });
      const b = await bill(branchId, vendorId, owner, 'LP-41', { orgId: o });
      await payWithTds(b.expenseId, owner, { orgId: o });
    }
    const morning = new Date(Date.parse(`${depositDueDate(TODAY)}T03:00:00Z`) - 2 * 86_400_000);
    await remindTdsDue(org, morning);
    await remindTdsDue(other, morning);
    // 2026-12-22: the second organisation's reminder used to find the first's and write nothing.
    const told = (await db.collection(`users/${finance.uid}/notifications`).where('kind', '==', 'tds.due').get()).docs.map((d) => d.get('orgId') as string);
    expect(told.sort()).toEqual([org, other].sort());
  });
});
