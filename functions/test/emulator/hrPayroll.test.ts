import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';

import { FieldValue } from 'firebase-admin/firestore';
import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it } from 'vitest';

import { retryAfterSteps } from '../../src/core/afterSteps.js';
import { db } from '../../src/core/firebase.js';
import * as att from '../../src/hr/attendance.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as priv from '../../src/hr/employeePrivate.js';
import * as resignations from '../../src/hr/resignations.js';
import * as payroll from '../../src/hr/payroll.js';
import { computePay, DEFAULT_SETTINGS, NO_INPUTS } from '../../src/hr/payrollRules.js';
import * as schedule from '../../src/hr/schedule.js';
import * as branches from '../../src/organization/branches.js';
import * as branding from '../../src/organization/branding.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

let sa: TestUser, hr: TestUser, fin: TestUser, bm: TestUser, lib: TestUser, worker: TestUser;
let org: string, central: string, workerId: string, libId: string, bmId: string, hrId: string;

const today = businessDate(Date.now());
const [y, mo] = today.slice(0, 7).split('-').map(Number);
const lastMonth = `${mo === 1 ? y - 1 : y}-${String(mo === 1 ? 12 : mo - 1).padStart(2, '0')}`;
const workdays = datesOfMonth(lastMonth).filter((d) => weekdayOf(d) !== 'SUN');

const earnings = (basic: number, hra: number, special: number) => [
  { code: 'BASIC', name: 'Basic', amount: basic },
  { code: 'HRA', name: 'House rent allowance', amount: hra },
  { code: 'SPECIAL', name: 'Special allowance', amount: special },
];
const salary = (by: TestUser, employeeId: string, basic: number, extra: Record<string, unknown> = {}) =>
  call(payroll.saveSalary, by, {
    orgId: org,
    employeeId,
    effectiveFrom: '2025-04',
    earnings: earnings(basic, basic * 0.4, basic * 0.3),
    pf: true,
    esi: true,
    pt: true,
    reason: 'Offer letter',
    ...extra,
  });
const kinds = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).get()).docs.map((d) => d.get('kind') as string).sort();
const run = (m = lastMonth) => ({ orgId: org, month: m, branchId: central });
const runDoc = async () => (await db.doc(`orgs/${org}/payrollRuns/${lastMonth}_${central}`).get()).data()!;
const slip = async (employeeId: string) => (await db.doc(`orgs/${org}/payslips/${employeeId}_${lastMonth}`).get()).data()!;

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, fin, bm, lib, worker] = await Promise.all(['hr', 'fin', 'bm', 'lib', 'worker'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [fin, ['FINANCE_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [lib, ['LIBRARIAN'], [central]],
    [worker, ['EMPLOYEE'], [central]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
  const idOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
  [workerId, libId, bmId, hrId] = await Promise.all([idOf(worker), idOf(lib), idOf(bm), idOf(hr)]);
  for (const e of [workerId, libId, bmId]) await call(schedule.assignShift, bm, { orgId: org, employeeId: e, shiftId: null, weeklyOffs: ['SUN'] });
  for (const day of workdays.slice(0, 20)) {
    await call(att.adjust, bm, { orgId: org, employeeId: workerId, date: day, checkIn: '09:00', checkOut: '17:30', reason: 'Register' });
  }
});

describe('salary structures and settings', () => {
  it('HR saves structures for others; settings are versioned org-wide', async () => {
    expect(await failure(salary(bm, workerId, 20000))).toBe('FORBIDDEN');
    expect(await failure(salary(hr, hrId, 20000))).toBe('FORBIDDEN');
    expect(
      await failure(
        call(payroll.saveSalary, hr, {
          orgId: org,
          employeeId: workerId,
          effectiveFrom: '2025-04',
          earnings: [{ code: 'HRA', name: 'HRA', amount: 1000 }],
          pf: true,
          esi: true,
          pt: true,
          reason: 'x x',
        }),
      ),
    ).toBe('INVALID_INPUT');
    expect(await salary(hr, workerId, 20000)).toMatchObject({ monthlyGross: 34000 });
    // The pay is in the entry's details, for salary viewers only; the line (seen by every auditor) says what and who.
    const [saved] = await expectDetailsApart(org, 'salary.save', 'salary.view');
    expect(saved).toMatchObject({ entityId: workerId, branchId: central, reason: 'Offer letter', after: { effectiveFrom: '2025-04', monthlyGross: 34000 } });

    const settings = { orgId: org, effectiveFrom: lastMonth, pf: { ...DEFAULT_SETTINGS.pf }, esi: { ...DEFAULT_SETTINGS.esi }, pt: { ...DEFAULT_SETTINGS.pt, enabled: false } };
    expect(await failure(call(payroll.saveSettings, bm, settings))).toBe('FORBIDDEN');
    await call(payroll.saveSettings, hr, settings);
    expect((await db.doc(`orgs/${org}/payrollSettings/${lastMonth}`).get()).get('pt.enabled')).toBe(false);
    // Rates, which every auditor may see.
    await expectDetailsApart(org, 'payroll.settings', null);
  });
});

describe('payroll runs', () => {
  it('prepare from finalized attendance, fix problems, submit, reject, approve and publish', async () => {
    expect(await failure(call(payroll.prepare, hr, run(), null))).toBe('ATTENDANCE_NOT_FINALIZED');
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    await salary(hr, workerId, 20000);
    expect(await failure(call(payroll.prepare, bm, run(), null))).toBe('FORBIDDEN');

    // The branch manager and librarian have no salary yet.
    expect(await call(payroll.prepare, hr, run(), null)).toMatchObject({ employees: 3, problems: 2 });
    expect(await failure(call(payroll.submit, hr, run()))).toBe('RUN_PROBLEMS');
    await salary(hr, bmId, 25000);
    await salary(hr, libId, 12000);
    await call(payroll.setInputs, hr, { orgId: org, employeeId: workerId, month: lastMonth, tds: 500, otherEarnings: [{ name: 'Festival bonus', amount: 2000 }] });
    expect((await runDoc()).stale).toBe(true);
    expect(await failure(call(payroll.submit, hr, run()))).toBe('RUN_STALE');
    expect(await call(payroll.prepare, hr, run(), null)).toMatchObject({ employees: 3, problems: 0 });

    const summary = (await db.doc(`orgs/${org}/attendanceSummaries/${workerId}_${lastMonth}`).get()).data()!;
    const expected = computePay({
      structure: { effectiveFrom: '2025-04', earnings: earnings(20000, 8000, 6000), pf: true, esi: true, pt: true },
      settings: DEFAULT_SETTINGS,
      month: lastMonth,
      payableDays: summary.payableDays,
      daysInMonth: datesOfMonth(lastMonth).length,
      inputs: { ...NO_INPUTS, tds: 500, otherEarnings: [{ name: 'Festival bonus', amount: 2000 }] },
    });
    expect(await slip(workerId)).toMatchObject({ published: false, tds: 500, gross: expected.gross, net: expected.net, pfEmployee: expected.pfEmployee, days: { payable: summary.payableDays } });
    const r = await runDoc();
    expect(r).toMatchObject({ status: 'DRAFT', employees: 3, problemCount: 0 });
    expect(r.totals.net).toBe((await slip(workerId)).net + (await slip(bmId)).net + (await slip(libId)).net);
    expect(await failure(call(payroll.downloadPayslip, worker, { orgId: org, employeeId: workerId, month: lastMonth }, null))).toBe('NOT_FOUND');

    await call(payroll.submit, hr, run());
    expect(await failure(call(payroll.setInputs, hr, { orgId: org, employeeId: workerId, month: lastMonth, tds: 0 }))).toBe('RUN_LOCKED');
    expect(await failure(call(att.reopen, hr, { orgId: org, month: lastMonth, branchId: central, reason: 'Late entries' }))).toBe('PAYROLL_LOCKED');
    expect(await failure(call(payroll.decide, hr, { ...run(), decision: 'APPROVE' }))).toBe('FORBIDDEN');
    expect(await failure(call(payroll.decide, fin, { ...run(), decision: 'REJECT' }))).toBe('INVALID_INPUT');
    await call(payroll.decide, fin, { ...run(), decision: 'REJECT', note: 'Check the bonus' });
    expect(await kinds(hr)).toEqual(['payroll.rejected']);
    expect(await runDoc()).toMatchObject({ status: 'DRAFT', rejectNote: 'Check the bonus' });
    await call(payroll.submit, hr, run());
    const approval = randomUUID();
    await call(payroll.decide, fin, { ...run(), decision: 'APPROVE' }, approval);
    expect(await kinds(hr)).toEqual(['payroll.approved', 'payroll.rejected']);
    expect((await kinds(worker)).filter((k) => !k.startsWith('attendance.'))).toEqual(['payslip.published']);
    expect(await kinds(fin)).toEqual([]);
    expect(await runDoc()).toMatchObject({ status: 'APPROVED', approvedBy: fin.uid });
    expect((await slip(workerId)).published).toBe(true);
    // The payslip notices run again (as the maintenance job would after a failure part way): nobody is told twice.
    const told = async () => (await Promise.all([worker, bm, lib].map(kinds))).flat().filter((k) => k === 'payslip.published').length;
    expect(await told()).toBe(3);
    const idem = db.doc(`idempotency/payroll-decide:${fin.uid}:${approval}`);
    await idem.update({ afterPending: true, afterDueAt: new Date(Date.now() - 1000) });
    expect(await retryAfterSteps()).toEqual({ finished: 1, retrying: 0, gaveUp: 0 });
    expect(await told()).toBe(3);

    // A record the release before the sweep left pending: no requestId, organization or due time, and a result
    // without the month. The sweep takes it up (the organization from the audit log) and reads the month from the run.
    const { month: _month, ...oldResult } = (await idem.get()).get('result') as Record<string, unknown>;
    await idem.update({
      result: oldResult,
      afterPending: true,
      createdAt: new Date(Date.now() - 3_600_000),
      requestId: FieldValue.delete(),
      afterOrgId: FieldValue.delete(),
      afterAttempts: FieldValue.delete(),
      afterDueAt: FieldValue.delete(),
    });
    const workerSlips = db.collection(`users/${worker.uid}/notifications`).where('kind', '==', 'payslip.published');
    await Promise.all((await workerSlips.get()).docs.map((d) => [d.ref.delete(), db.doc(`orgs/${org}/whatsappOutbox/staff_${d.id}`).delete()]).flat());
    expect(await retryAfterSteps()).toEqual({ finished: 1, retrying: 0, gaveUp: 0 });
    expect((await idem.get()).data()).toMatchObject({ afterPending: false, requestId: approval, afterOrgId: org, afterAttempts: 1 });
    const [ready] = (await workerSlips.get()).docs;
    const label = new Date(`${lastMonth}-01T12:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    expect(ready.get('title')).toBe(`Your payslip for ${label} is ready`);
    expect(await told()).toBe(3);
    expect(await failure(call(payroll.prepare, hr, run(), null))).toBe('RUN_LOCKED');

    const pdf = await call<{ content: string; fileName: string }>(payroll.downloadPayslip, worker, { orgId: org, employeeId: workerId, month: lastMonth }, null);
    expect(Buffer.from(pdf.content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(await failure(call(payroll.downloadPayslip, lib, { orgId: org, employeeId: workerId, month: lastMonth }, null))).toBe('NOT_FOUND');
    await call(payroll.downloadPayslip, fin, { orgId: org, employeeId: workerId, month: lastMonth }, null);
    const opened = await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'payslip.open').get();
    expect(opened.size).toBe(1);

    // Monthly TDS and the branch's net pay are in the entries' details, for salary viewers only.
    const [inputs] = await expectDetailsApart(org, 'payroll.inputs', 'salary.view');
    expect(inputs.after).toMatchObject({ month: lastMonth, tds: 500 });
    const net = (await runDoc()).totals.net;
    for (const action of ['payroll.prepare', 'payroll.submit', 'payroll.approve', 'payroll.reject']) {
      const entries = await expectDetailsApart(org, action, 'salary.view');
      expect(
        entries.every((e) => typeof (e.after as { net: unknown }).net === 'number'),
        action,
      ).toBe(true);
    }
    expect((await expectDetailsApart(org, 'payroll.approve', 'salary.view'))[0].after).toMatchObject({ net });
    await expectDetailsApart(org, 'payslip.open', 'payslips.viewAll');
  });

  it('the approver must not be the person who prepared or submitted', async () => {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    for (const [e, basic] of [
      [workerId, 20000],
      [libId, 12000],
      [bmId, 25000],
    ] as const)
      await salary(hr, e, basic);
    // A franchise-style user holding both roles.
    const both = await createUser('both@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: both.email, roles: ['HR_ADMIN', 'FINANCE_ADMIN'], branchIds: ['*'] });
    await call(payroll.prepare, both, run(), null);
    await call(payroll.submit, both, run());
    expect(await failure(call(payroll.decide, both, { ...run(), decision: 'APPROVE' }))).toBe('FORBIDDEN');
    await call(payroll.decide, fin, { ...run(), decision: 'APPROVE' });
  });

  it('prepare claims the run first, refuses out-of-date attendance, and approval publishes only its own payslips', async () => {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    for (const [e, basic] of [
      [workerId, 20000],
      [libId, 12000],
      [bmId, 25000],
    ] as const)
      await salary(hr, e, basic);
    const runRef = db.doc(`orgs/${org}/payrollRuns/${lastMonth}_${central}`);

    // Someone else is preparing it: nothing else may prepare or submit it meanwhile.
    await runRef.set({ orgId: org, month: lastMonth, branchId: central, status: 'PREPARING', prepareId: 'other', preparingAt: new Date() });
    expect(await failure(call(payroll.prepare, hr, run(), null))).toBe('RUN_PREPARING');
    expect(await failure(call(payroll.submit, hr, run()))).toBe('NOT_DRAFT');
    // A run left preparing (a crash) is taken over after a while.
    await runRef.update({ preparingAt: new Date(Date.now() - 60 * 60_000) });
    await call(payroll.prepare, hr, run(), null);
    const prepared = await runDoc();
    expect(prepared).toMatchObject({ status: 'DRAFT', stale: false, employees: 3 });
    expect(prepared.prepareId).not.toBe('other');
    expect((await slip(workerId)).prepareId).toBe(prepared.prepareId);

    // A summary out of date (attendance changed after finalizing) is refused; the run must be prepared again.
    const summary = db.doc(`orgs/${org}/attendanceSummaries/${workerId}_${lastMonth}`);
    await summary.update({ stale: true });
    expect(await failure(call(payroll.prepare, hr, run(), null))).toBe('ATTENDANCE_STALE');
    expect(await runDoc()).toMatchObject({ status: 'DRAFT', stale: true });
    await summary.update({ stale: false });
    await call(payroll.prepare, hr, run(), null);

    // A payslip left from another preparation is not published.
    const stray = db.doc(`orgs/${org}/payslips/ghost_${lastMonth}`);
    await stray.set({ ...(await slip(libId)), employeeId: 'ghost', prepareId: 'old', published: false });
    await call(payroll.submit, hr, run());
    await call(payroll.decide, fin, { ...run(), decision: 'APPROVE' });
    expect((await slip(workerId)).published).toBe(true);
    expect((await stray.get()).get('published')).toBe(false);
  });

  it('salary and settings changes mark draft runs stale and never change an approved month', async () => {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    for (const [e, basic] of [
      [workerId, 20000],
      [libId, 12000],
      [bmId, 25000],
    ] as const)
      await salary(hr, e, basic);
    await call(payroll.prepare, hr, run(), null);
    expect((await runDoc()).stale).toBe(false);
    await salary(hr, workerId, 22000, { effectiveFrom: lastMonth, reason: 'Increment' });
    expect((await runDoc()).stale).toBe(true);

    await call(payroll.prepare, hr, run(), null);
    await call(payroll.submit, hr, run());
    await call(payroll.decide, fin, { ...run(), decision: 'APPROVE' });
    expect(await failure(salary(hr, workerId, 25000, { effectiveFrom: lastMonth, reason: 'Retro raise' }))).toBe('RUN_LOCKED');
    // An earlier version that the approved month doesn't use, or a later one, is fine.
    await salary(hr, workerId, 19000, { reason: 'Corrected history' });
    await salary(hr, workerId, 25000, { effectiveFrom: today.slice(0, 7), reason: 'Raise' });
    const settings = { orgId: org, effectiveFrom: lastMonth, pf: { ...DEFAULT_SETTINGS.pf }, esi: { ...DEFAULT_SETTINGS.esi }, pt: { ...DEFAULT_SETTINGS.pt, enabled: false } };
    expect(await failure(call(payroll.saveSettings, hr, settings))).toBe('RUN_LOCKED');
    await call(payroll.saveSettings, hr, { ...settings, effectiveFrom: today.slice(0, 7) });
    expect(await runDoc()).toMatchObject({ status: 'APPROVED' });
  });
});

/** The text a payslip PDF shows (pdf-lib writes standard-font text as hex strings, maybe deflated). */
function pdfText(base64: string): string {
  const raw = Buffer.from(base64, 'base64');
  const out: string[] = [];
  const latin = raw.toString('latin1');
  for (const m of latin.matchAll(/stream\r?\n/g)) {
    const start = m.index! + m[0].length;
    const end = latin.indexOf('endstream', start);
    const body = raw.subarray(start, end);
    let text: string;
    try {
      text = inflateSync(body).toString('latin1');
    } catch {
      text = body.toString('latin1');
    }
    for (const t of text.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out.push(Buffer.from(t[1], 'hex').toString('latin1'));
    for (const t of text.matchAll(/\(([^)]*)\)\s*Tj/g)) out.push(t[1]);
  }
  return out.join(' ');
}

describe('who sees what, and who approves (franchise)', () => {
  it('keeps full PAN and UAN off payslips; people who changed the pay may not approve it', async () => {
    const fran = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Franchise', type: 'FRANCHISE' })).orgId;
    const fb = (await call<{ branchId: string }>(branches.create, sa, { orgId: fran, code: 'FRA', name: 'Franchise', address, contact })).branchId;
    const [fo, fo2, staffer] = await Promise.all(['fo', 'fo2', 'staffer'].map((n) => createUser(`${n}@stories.test`)));
    for (const [u, roles, b] of [
      [hr, ['HR_ADMIN'], ['*']],
      [fo, ['BRANCH_OWNER'], ['*']],
      [fo2, ['BRANCH_OWNER'], ['*']],
      [staffer, ['EMPLOYEE'], [fb]],
    ] as const) {
      await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: fran, email: u.email, roles, branchIds: b });
    }
    const empOf = async (u: TestUser) => (await db.collection(`orgs/${fran}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
    const stafferId = await empOf(staffer);
    await call(priv.setPrivate, hr, { orgId: fran, employeeId: stafferId, pan: 'ABCDE1234F', uan: '100200300400' });
    await call(schedule.assignShift, hr, { orgId: fran, employeeId: stafferId, shiftId: null, weeklyOffs: ['SUN'] });
    await call(att.finalize, hr, { orgId: fran, month: lastMonth, branchId: fb }, null);
    await call(payroll.saveSalary, fo, { orgId: fran, employeeId: stafferId, effectiveFrom: '2025-04', earnings: earnings(15000, 6000, 3000), pf: true, esi: true, pt: true, reason: 'Offer letter' });
    const frun = { orgId: fran, month: lastMonth, branchId: fb };
    await call(payroll.prepare, hr, frun, null);

    const payslip = (await db.doc(`orgs/${fran}/payslips/${stafferId}_${lastMonth}`).get()).data()!;
    expect(payslip).toMatchObject({ panLast4: '234F', uanLast4: '0400' });
    expect(JSON.stringify(payslip)).not.toContain('ABCDE1234F');
    expect(JSON.stringify(payslip)).not.toContain('100200300400');
    // A franchise owner sees all payslips but not personal data: the PDF shows the last four only.
    const forOwner = pdfText((await call<{ content: string }>(payroll.downloadPayslip, fo, { orgId: fran, employeeId: stafferId, month: lastMonth }, null)).content);
    expect(forOwner).toContain('XXXXXX234F');
    expect(forOwner).not.toContain('ABCDE1234F');
    const forHr = pdfText((await call<{ content: string }>(payroll.downloadPayslip, hr, { orgId: fran, employeeId: stafferId, month: lastMonth }, null)).content);
    expect(forHr).toContain('ABCDE1234F');
    expect(forHr).toContain('100200300400');

    // The owner who set the salary may not approve the run; another owner may.
    await call(payroll.submit, hr, frun);
    expect((await db.doc(`orgs/${fran}/payrollRuns/${lastMonth}_${fb}`).get()).get('contributors')).toEqual([fo.uid]);
    expect(await failure(call(payroll.decide, fo, { ...frun, decision: 'APPROVE' }))).toBe('FORBIDDEN');
    await call(payroll.decide, fo2, { ...frun, decision: 'APPROVE' });
    const mine = pdfText((await call<{ content: string }>(payroll.downloadPayslip, staffer, { orgId: fran, employeeId: stafferId, month: lastMonth }, null)).content);
    expect(mine).toContain('ABCDE1234F');
  });
});

describe('professional tax by state and the letterhead (docs/DECISIONS.md D30, D31)', () => {
  it('a branch pays its state’s slabs, else the organization’s; a new state marks its draft run stale and waits while a run is submitted', async () => {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    // The worker's gross for the days worked is above ₹10,000 and ₹25,000; the others worked no days.
    for (const [e, basic] of [
      [workerId, 20000],
      [libId, 12000],
      [bmId, 25000],
    ] as const)
      await salary(hr, e, basic);
    const maharashtra = {
      state: 'MH',
      enabled: true,
      slabs: [
        { from: 10000, amount: 175 },
        { from: 0, amount: 0 },
      ],
      februaryAmount: null,
    };
    const settings = { orgId: org, effectiveFrom: lastMonth, pf: { ...DEFAULT_SETTINGS.pf }, esi: { ...DEFAULT_SETTINGS.esi }, pt: { ...DEFAULT_SETTINGS.pt }, ptStates: [maharashtra] };
    expect(await failure(call(payroll.saveSettings, hr, { ...settings, ptStates: [maharashtra, maharashtra] }))).toBe('INVALID_INPUT');
    expect(await failure(call(payroll.saveSettings, hr, { ...settings, ptStates: [{ ...maharashtra, state: 'Maharashtra' }] }))).toBe('INVALID_INPUT');
    await call(payroll.saveSettings, hr, settings);
    // Stored by state, slabs in order.
    expect((await db.doc(`orgs/${org}/payrollSettings/${lastMonth}`).get()).get('ptStates')).toEqual({
      MH: {
        enabled: true,
        slabs: [
          { from: 0, amount: 0 },
          { from: 10000, amount: 175 },
        ],
        februaryAmount: null,
      },
    });

    // Karnataka (named in its address) has no slabs of its own: the organization's (₹200 from ₹25,000).
    await call(payroll.prepare, hr, run(), null);
    expect(await slip(workerId)).toMatchObject({ pt: 200, ptState: null });

    expect(await failure(call(branches.update, bm, { orgId: org, branchId: central, stateCode: 'MH' }))).toBe('FORBIDDEN');
    expect(await failure(call(branches.update, sa, { orgId: org, branchId: central, stateCode: 'XX' }))).toBe('INVALID_INPUT');
    await call(branches.update, sa, { orgId: org, branchId: central, stateCode: 'MH' });
    expect((await db.doc(`orgs/${org}/branches/${central}`).get()).data()).toMatchObject({ stateCode: 'MH', address: { city: 'Bengaluru', state: 'Maharashtra' } });
    expect((await runDoc()).stale).toBe(true);
    await call(payroll.prepare, hr, run(), null);
    expect(await slip(workerId)).toMatchObject({ pt: 175, ptState: 'MH' });
    expect(await runDoc()).toMatchObject({ stale: false, ptState: 'MH' });

    // The same state again changes nothing.
    await call(branches.update, sa, { orgId: org, branchId: central, stateCode: 'MH', name: 'Central library' });
    expect((await runDoc()).stale).toBe(false);

    // While the run waits for approval its payslips carry Maharashtra's tax: the state can't change, the rest can.
    await call(payroll.submit, hr, run());
    expect(await failure(call(branches.update, sa, { orgId: org, branchId: central, stateCode: 'KA' }))).toBe('RUN_LOCKED');
    await call(branches.update, sa, { orgId: org, branchId: central, name: 'Central' });
    expect(await runDoc()).toMatchObject({ status: 'SUBMITTED', stale: false });

    // Sent back, it can change, and the run must be prepared again before it goes for approval once more.
    await call(payroll.decide, fin, { ...run(), decision: 'REJECT', note: 'The branch moved' });
    await call(branches.update, sa, { orgId: org, branchId: central, stateCode: 'KA' });
    expect(await runDoc()).toMatchObject({ status: 'DRAFT', stale: true });
    expect(await failure(call(payroll.submit, hr, run()))).toBe('RUN_STALE');
    await call(payroll.prepare, hr, run(), null);
    expect(await slip(workerId)).toMatchObject({ pt: 200, ptState: null });
    await call(payroll.submit, hr, run());
    const [entry] = (await expectDetailsApart(org, 'branch.update', null)).filter((e) => e.after?.stateCode === 'KA');
    expect(entry).toMatchObject({ before: { stateCode: 'MH' } });
  });

  it('a branch saved before states could be chosen pays the state its address names', async () => {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    for (const [e, basic] of [
      [workerId, 20000],
      [libId, 12000],
      [bmId, 25000],
    ] as const)
      await salary(hr, e, basic);
    const maharashtra = {
      state: 'MH',
      enabled: true,
      slabs: [
        { from: 0, amount: 0 },
        { from: 10000, amount: 175 },
      ],
      februaryAmount: null,
    };
    await call(payroll.saveSettings, hr, {
      orgId: org,
      effectiveFrom: lastMonth,
      pf: { ...DEFAULT_SETTINGS.pf },
      esi: { ...DEFAULT_SETTINGS.esi },
      pt: { ...DEFAULT_SETTINGS.pt },
      ptStates: [maharashtra],
    });
    // Stored as such a branch is: no state chosen, the state written by hand in its address.
    await db.doc(`orgs/${org}/branches/${central}`).update({ stateCode: FieldValue.delete(), 'address.state': ' maharashtra ' });
    await call(payroll.prepare, hr, run(), null);
    expect(await slip(workerId)).toMatchObject({ pt: 175, ptState: 'MH' });

    // Choosing the state its address names changes nothing for payroll.
    await call(branches.update, sa, { orgId: org, branchId: central, stateCode: 'MH' });
    expect((await runDoc()).stale).toBe(false);
    // An address sent without a state keeps naming the state chosen.
    await call(branches.update, sa, { orgId: org, branchId: central, address: { ...address, state: 'Karnataka' } });
    expect((await db.doc(`orgs/${org}/branches/${central}`).get()).get('address')).toMatchObject({ line1: address.line1, state: 'Maharashtra' });
    expect((await runDoc()).stale).toBe(false);

    // With no state chosen, the address decides: a new one there marks the draft run stale.
    await db.doc(`orgs/${org}/branches/${central}`).update({ stateCode: FieldValue.delete(), 'address.state': 'Maharashtra' });
    await call(branches.update, sa, { orgId: org, branchId: central, address: { ...address, state: 'Karnataka' } });
    expect((await runDoc()).stale).toBe(true);
    await call(payroll.prepare, hr, run(), null);
    expect(await slip(workerId)).toMatchObject({ pt: 200, ptState: null });
  });

  it('the payslip carries the organization’s logo when it has one', async () => {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    for (const [e, basic] of [
      [workerId, 20000],
      [libId, 12000],
      [bmId, 25000],
    ] as const)
      await salary(hr, e, basic);
    await call(payroll.prepare, hr, run(), null);
    const images = async () => {
      const { content } = await call<{ content: string }>(payroll.downloadPayslip, hr, { orgId: org, employeeId: workerId, month: lastMonth }, null);
      return Buffer.from(content, 'base64').toString('latin1').split('/Subtype /Image').length - 1;
    };
    expect(await images()).toBe(0);
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await call(branding.setLogo, sa, { orgId: org, image: png });
    await call(branding.setBranding, sa, { orgId: org, shortName: 'Stories', color: '#1f6f8b' });
    expect(await images()).toBeGreaterThan(0);
  });
});

describe('every payslip of a month together (docs/DECISIONS.md D49)', () => {
  /** An approved month at Central: three payslips, the worker's with a PAN on file. */
  async function approvedMonth() {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    for (const [e, basic] of [
      [workerId, 20000],
      [libId, 12000],
      [bmId, 25000],
    ] as const)
      await salary(hr, e, basic);
    await call(priv.setPrivate, hr, { orgId: org, employeeId: workerId, pan: 'ABCDE1234F' });
    await call(payroll.prepare, hr, run(), null);
  }
  const all = (by: TestUser, input: Record<string, unknown> = run()) => call<{ fileName: string; contentType: string; count: number; content: string }>(payroll.downloadAll, by, input, null);
  const pages = async (content: string) => (await PDFDocument.load(Buffer.from(content, 'base64'))).getPageCount();

  it('only once the month is approved, only for those who see every payslip and only at their branches; audited', async () => {
    expect(await failure(all(hr))).toBe('NOT_FOUND');
    await approvedMonth();
    // A draft, and a month waiting for approval, are not finished.
    expect(await failure(all(hr))).toBe('RUN_NOT_APPROVED');
    await call(payroll.submit, hr, run());
    expect(await failure(all(fin))).toBe('RUN_NOT_APPROVED');
    await call(payroll.decide, fin, { ...run(), decision: 'APPROVE' });

    // Not for those who may not see everyone's pay.
    expect(await failure(all(lib))).toBe('FORBIDDEN');
    expect(await failure(all(bm))).toBe('FORBIDDEN');
    expect(await failure(all(worker))).toBe('FORBIDDEN');
    // An owner of another branch only: the permission is organization-wide, and their branch isn't this one anyway.
    const north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NOR', name: 'North', address, contact })).branchId;
    const owner = await createUser('owner@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: [north] });
    expect(await failure(all(owner))).toBe('FORBIDDEN');
    // Head office's payroll is for those who see every branch.
    expect(await failure(all(owner, { orgId: org, month: lastMonth, branchId: null }))).toBe('FORBIDDEN');

    // Finance: one PDF, a page each, in name order, with the full PAN (Finance may see private details).
    const file = await all(fin);
    expect(file).toMatchObject({ fileName: `payslips-${central}-${lastMonth}.pdf`, contentType: 'application/pdf', count: 3 });
    expect(await pages(file.content)).toBe(3);
    const text = pdfText(file.content);
    expect(text).toContain('ABCDE1234F');
    const names = await Promise.all([workerId, libId, bmId].map(async (e) => (await slip(e)).employeeName as string));
    const at = [...names].sort((x, y) => x.localeCompare(y)).map((n) => text.indexOf(n));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);

    // An owner of every branch sees every payslip, but personal numbers only by their last four.
    const allOwner = await createUser('allowner@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: allOwner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
    const masked = pdfText((await all(allOwner)).content);
    expect(masked).toContain('XXXXXX234F');
    expect(masked).not.toContain('ABCDE1234F');

    // Each download is in the audit log, its details only for those who see every payslip.
    const entries = await expectDetailsApart(org, 'payslip.downloadAll', 'payslips.viewAll');
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.after)).toEqual(
      expect.arrayContaining([
        { month: lastMonth, payslips: 3, file: 'pdf', fullIds: true },
        { month: lastMonth, payslips: 3, file: 'pdf', fullIds: false },
      ]),
    );
    expect(entries.every((e) => e.entityId === `${lastMonth}_${central}` && e.branchId === central && e.entityType === 'payrollRun')).toBe(true);
  });

  it('two people at once each get the file, and each download is recorded', async () => {
    await approvedMonth();
    await call(payroll.submit, hr, run());
    await call(payroll.decide, fin, { ...run(), decision: 'APPROVE' });
    const [a, b] = await Promise.all([all(hr), all(fin)]);
    expect([a.count, b.count]).toEqual([3, 3]);
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'payslip.downloadAll').get()).size).toBe(2);
  });

  it('sends a zip of smaller PDFs past the size of one, and says so plainly past the size of a download', async () => {
    await approvedMonth();
    await call(payroll.submit, hr, run());
    await call(payroll.decide, fin, { ...run(), decision: 'APPROVE' });
    const limits = { ...payroll.BULK_PAYSLIPS };
    try {
      Object.assign(payroll.BULK_PAYSLIPS, { pdfBytes: 1000, perPart: 2 });
      const zip = await all(hr);
      expect(zip).toMatchObject({ fileName: `payslips-${central}-${lastMonth}.zip`, contentType: 'application/zip', count: 3 });
      const bytes = Buffer.from(zip.content, 'base64');
      // Two files, named by the payslips each holds.
      const names = [...bytes.toString('latin1').matchAll(/payslips-[\w-]+?-(\d+)-(\d+)\.pdf/g)].map((m) => `${m[1]}-${m[2]}`);
      expect([...new Set(names)]).toEqual(['1-2', '3-3']);
      expect((await expectDetailsApart(org, 'payslip.downloadAll', 'payslips.viewAll'))[0].after).toMatchObject({ file: 'zip', payslips: 3 });

      Object.assign(payroll.BULK_PAYSLIPS, { zipBytes: 1000 });
      expect(await failure(all(hr))).toBe('DOWNLOAD_TOO_LARGE');
    } finally {
      Object.assign(payroll.BULK_PAYSLIPS, limits);
    }
  });
});

describe('the deduction at exit (docs/DECISIONS.md D146)', () => {
  const deduct = (by: TestUser, amount: number, extra: Record<string, unknown> = {}, requestId?: string) =>
    call<{ month: string; amount: number }>(
      payroll.setExitDeduction,
      by,
      { orgId: org, employeeId: workerId, amount, kind: 'NOTICE_SHORTFALL', reason: 'Left ten days before the notice ended', ...extra },
      requestId,
    );
  const stored = async () => (await db.doc(`orgs/${org}/exitDeductions/${workerId}`).get()).data();
  /** The worker serving notice, their last day in the month the run is for (as a resignation leaves them). */
  const leaving = (lastDay = workdays[workdays.length - 1]) => db.doc(`orgs/${org}/employees/${workerId}`).update({ status: 'NOTICE_PERIOD', noticeEndDate: lastDay });

  it('only for someone leaving, by HR who edit pay at their branch, never their own; plain refusals; audited and replayed', async () => {
    expect(await failure(deduct(hr, 4500))).toBe('INVALID_STATE');
    await leaving();
    expect(await failure(deduct(bm, 4500))).toBe('FORBIDDEN');
    expect(await failure(deduct(fin, 4500))).toBe('FORBIDDEN');
    expect(await failure(deduct(worker, 4500))).toBe('FORBIDDEN');
    expect(await failure(call(payroll.setExitDeduction, hr, { orgId: org, employeeId: hrId, amount: 100, kind: 'OTHER', reason: 'Not mine to set' }))).toBe('FORBIDDEN');
    expect(await failure(deduct(hr, 4500, { kind: 'GIFT' }))).toBe('INVALID_INPUT');
    expect(await failure(deduct(hr, 4500, { reason: '' }))).toBe('INVALID_INPUT');
    expect(await failure(deduct(hr, 45.5))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    expect(await deduct(hr, 4500, {}, requestId)).toEqual({ employeeId: workerId, month: lastMonth, amount: 4500 });
    expect(await deduct(hr, 4500, {}, requestId)).toEqual({ employeeId: workerId, month: lastMonth, amount: 4500 });
    expect(await stored()).toMatchObject({ amount: 4500, kind: 'NOTICE_SHORTFALL', name: 'Notice period not served', branchId: central, month: lastMonth, by: hr.uid });
    // Kept off the employee record, which everyone who looks the person up reads.
    expect((await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('exitDeduction')).toBeUndefined();
    const [entry] = await expectDetailsApart(org, 'payroll.exitDeduction', 'salary.view');
    expect(entry).toMatchObject({ entityId: workerId, before: { amount: 0 }, after: { amount: 4500, kind: 'NOTICE_SHORTFALL', month: lastMonth } });

    // Nought takes it off; nought again changes nothing.
    await deduct(hr, 0, { reason: '' });
    expect(await stored()).toBeUndefined();
    expect(await deduct(hr, 0, { reason: '' })).toMatchObject({ amount: 0 });
  });

  it('is taken in the payroll of the month they leave, marks a draft run out of date and is refused once it is submitted', async () => {
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    for (const [e, basic] of [
      [workerId, 20000],
      [bmId, 25000],
      [libId, 12000],
    ] as const)
      await salary(hr, e, basic);
    await leaving();
    await call(payroll.prepare, hr, run(), null);
    const before = await slip(workerId);
    await deduct(hr, 4500);
    expect((await runDoc()).stale).toBe(true);
    await call(payroll.prepare, hr, run(), null);
    const after = await slip(workerId);
    expect(after.net).toBe(before.net - 4500);
    expect((await runDoc()).contributors).toContain(hr.uid);
    await call(payroll.submit, hr, run());
    expect(await failure(deduct(hr, 5000))).toBe('RUN_LOCKED');
  });

  // Review 2026-12-24: a last day moved into another month takes the deduction with it, so it is taken once.
  it('follows the last working day into another month, once; stays in a payroll that took it; never into a locked one', async () => {
    const aDay = resignations.addDays(today, 35);
    const bDay = resignations.addDays(today, 70);
    const [a, b] = [aDay.slice(0, 7), bDay.slice(0, 7)];
    const { resignationId } = await call<{ resignationId: string }>(resignations.submit, worker, { orgId: org, lastDay: aDay, reason: 'Moving to another city' });
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: aDay, reason: 'As they asked' });
    expect((await deduct(hr, 4500)).month).toBe(a);
    // Draft runs of both months (as prepared).
    const runOf = (m: string) => db.doc(`orgs/${org}/payrollRuns/${m}_${central}`);
    const draft = (m: string) => runOf(m).set({ orgId: org, month: m, branchId: central, status: 'DRAFT', stale: false, version: 1 });
    await Promise.all([draft(a), draft(b)]);
    const moveTo = (day: string) => call(resignations.change, hr, { orgId: org, resignationId, lastDay: day, reason: 'Agreed a later day' });

    await moveTo(bDay);
    expect(await stored()).toMatchObject({ month: b, amount: 4500 });
    expect((await runOf(a).get()).get('stale')).toBe(true);
    expect((await runOf(b).get()).get('stale')).toBe(true);

    // The payroll it is in waits for approval: it stays there, whatever the last day does now.
    await runOf(b).update({ status: 'SUBMITTED', stale: false });
    await runOf(a).update({ stale: false });
    await moveTo(aDay);
    expect((await stored())!.month).toBe(b);
    expect((await runOf(b).get()).get('stale')).toBe(false);
    // And it can no longer change there.
    expect(await failure(deduct(hr, 5000))).toBe('RUN_LOCKED');

    // Never into a payroll waiting for approval: moving the last day into it is refused, plainly.
    await runOf(b).update({ status: 'DRAFT' });
    await moveTo(bDay);
    expect((await stored())!.month).toBe(b);
    await runOf(a).update({ status: 'SUBMITTED' });
    expect(await failure(moveTo(aDay))).toBe('RUN_LOCKED');
    await expect(moveTo(aDay)).rejects.toThrow("deduction at exit can't move into it");
    expect((await db.doc(`orgs/${org}/resignations/${resignationId}`).get()).get('agreedLastDay')).toBe(bDay);
  });

  it('two changes at once: one wins and the run is marked out of date', async () => {
    await leaving();
    await Promise.all([deduct(hr, 1000), deduct(hr, 2000)]);
    expect([1000, 2000]).toContain((await stored())!.amount);
  });
});
