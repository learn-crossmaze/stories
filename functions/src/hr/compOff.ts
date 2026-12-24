import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { jobGate, requireModuleAt } from '../core/modules.js';
import { LINKS, notify } from '../core/notify.js';
import { id, reason } from '../core/schemas.js';
import { inChunks, sweep } from '../core/sweep.js';
import { compOffMachine } from '../machines/hr.js';
import { dayContext, ensureWorking, ms, ownEmployee, recordRef } from './attendance.js';
import { businessDate, monthOf } from './attendanceRules.js';
import { requireTurn, startLine, tellManager } from './approvalLine.js';
import { auditCtx, date } from './common.js';
import { available, balanceRef, bump, compOffCover, compOffsCol, ledger, requestsCol } from './leave.js';
import { days2 } from './leaveRules.js';
import { canFor, isOwnRecord, loadEmployee, requireFor } from './model.js';
import { COMP_OFF_TYPE, compOffExpiry, compOffTakings } from './policyRules.js';
import { employeePolicy, reader } from './policyStore.js';

/**
 * Comp-off (docs/HRMS.md §9, "Comp-off"; docs/DECISIONS.md D63). Someone who worked on their weekly off or a holiday
 * (the day's attendance says so: checked in and out, a full or half day's work) asks for the day back; a leave
 * approver at their branch approves it, and the day (or half day) is credited to their Comp-off balance, taken like
 * any leave type. It expires after the days their leave policy sets, at the latest at the end of its year (the
 * balance is per year); the daily job lapses what is left of it then. Each day of comp-off leave uses the comp-off that
 * expires first among those not expired on that day, and leave is refused for days no comp-off still covers.
 * One per person and day: `compOffs/{employeeId}_{date}`.
 */

const note = z.string().trim().max(500).default('');
const ref_ = (orgId: string, employeeId: string, day: string) => compOffsCol(orgId).doc(`${employeeId}_${day}`);

/** Asks for a comp-off for a day worked off: one's own, or with `employeeId` by a leave approver at their branch. */
export const request = command('leave-compOffRequest', z.strictObject({ orgId: id, employeeId: id.optional(), date, reason }), async ({ actor, input, requestId }, tx) => {
  const employee = input.employeeId ? await loadEmployee(tx, input.orgId, input.employeeId) : await ownEmployee(tx, input.orgId, actor);
  const self = isOwnRecord(actor, employee);
  const branchId = (employee.get('branchId') as string | null) ?? null;
  if (!self) await requireFor(actor, 'leave.approve', input.orgId, branchId, tx);
  await requireModuleAt(input.orgId, 'leave', branchId, actor);
  ensureWorking(employee, input.date);
  const today = businessDate(Date.now());
  if (input.date >= today) throw errors.invalid('Ask for a comp-off once the day is over.', 'date');
  const policy = await employeePolicy(reader(tx), input.orgId, employee);
  const expiryDays = policy.rulesIn(monthOf(input.date)).compOffDays;
  if (!expiryDays) throw errors.conflict('NO_COMP_OFF', `${self ? 'Your' : `${employee.get('fullName')}'s`} leave policy has no comp-off.`);
  const expiresOn = compOffExpiry(input.date, expiryDays);
  if (expiresOn < today) throw errors.conflict('COMP_OFF_LAPSED', `A comp-off for ${input.date} would have expired on ${expiresOn}: it is too late to ask.`, 'date');
  const ref = ref_(input.orgId, employee.id, input.date);
  const [existing, day, ctx] = await Promise.all([tx.get(ref), tx.get(recordRef(input.orgId, employee.id, input.date)), dayContext(tx, input.orgId, employee, input.date)]);
  if (existing.exists && existing.get('status') !== 'REJECTED' && existing.get('status') !== 'CANCELLED')
    throw errors.conflict('COMP_OFF_EXISTS', `A comp-off for ${input.date} is already ${existing.get('status') === 'PENDING' ? 'waiting for approval' : 'given'}.`, 'date');
  if (!ctx.weeklyOff && !ctx.holiday) throw errors.conflict('NOT_DAY_OFF', `${input.date} was a working day${self ? ' for you' : ''}: a comp-off is for working on a weekly off or a holiday.`, 'date');
  const worked = ms(day.get('checkIn')) && ms(day.get('checkOut')) ? (day.get('status') as string) : null;
  if (worked !== 'PRESENT' && worked !== 'HALF_DAY') throw errors.conflict('NOT_WORKED', `The attendance for ${input.date} shows no full or half day's work.`, 'date');
  const days = worked === 'PRESENT' ? 1 : 0.5;
  // To the person's manager first, where the organization has reporting lines on (D64).
  const line = await startLine(tx, input.orgId, employee, 'leave.approve');
  const record = {
    orgId: input.orgId,
    employeeId: employee.id,
    employeeName: employee.get('fullName'),
    employeeCode: employee.get('code'),
    employeeUid: employee.get('uid') ?? null,
    branchId,
    date: input.date,
    year: input.date.slice(0, 4),
    dayOff: ctx.holiday ? 'HOLIDAY' : 'WEEKLY_OFF',
    workedMinutes: (day.get('workedMinutes') as number | undefined) ?? 0,
    days,
    expiresOn,
    reason: input.reason,
    status: existing.exists ? compOffMachine.assert(existing.get('status'), 'PENDING') : compOffMachine.start('PENDING'),
    requestedBy: actor.uid,
    requestedAt: FieldValue.serverTimestamp(),
    decidedBy: null,
    decisionNote: null,
    lapsedDays: null,
    line,
  };
  tx.set(ref, record);
  tellManager(tx, input.orgId, line, 'compOffs', record, requestId, actor.uid);
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'leave.compOffRequest',
    entityType: 'employee',
    entityId: employee.id,
    branchId,
    after: { compOffId: ref.id, date: input.date, days, expiresOn, self },
    reason: input.reason,
  });
  return { compOffId: ref.id, days, expiresOn };
});

async function loadCompOff(tx: Transaction, orgId: string, compOffId: string) {
  const snap = await tx.get(compOffsCol(orgId).doc(compOffId));
  if (!snap.exists) throw errors.notFound('Comp-off');
  return snap;
}

/** A leave approver at the person's branch approves (the days are credited) or rejects; never their own. */
export const decide = command('leave-compOffDecide', z.strictObject({ orgId: id, compOffId: id, decision: z.enum(['APPROVE', 'REJECT']), note }), async ({ actor, input, requestId }, tx) => {
  const req = await loadCompOff(tx, input.orgId, input.compOffId);
  const employee = await loadEmployee(tx, input.orgId, req.get('employeeId'));
  const branchId = (employee.get('branchId') as string | null) ?? null;
  if (!(await canFor(actor, 'leave.approve', input.orgId, branchId, tx))) throw errors.forbidden();
  if (req.get('status') !== 'PENDING') throw errors.conflict('NOT_PENDING', 'This comp-off has already been decided.');
  if (req.get('employeeUid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't approve your own comp-off.");
  await requireTurn(tx, actor, input.orgId, req, 'leave.approve', branchId);
  if (input.decision === 'REJECT' && input.note.length < 3) throw errors.invalid('Say why the comp-off is rejected.', 'note');
  const approve = input.decision === 'APPROVE';
  const days = req.get('days') as number;
  const y = req.get('year') as string;
  if (approve && (req.get('expiresOn') as string) < businessDate(Date.now())) throw errors.conflict('COMP_OFF_LAPSED', `This comp-off would have expired on ${req.get('expiresOn')}.`);
  tx.update(req.ref, {
    status: compOffMachine.assert(req.get('status'), approve ? 'APPROVED' : 'REJECTED'),
    decidedBy: actor.uid,
    decidedByEmail: actor.email,
    decidedAt: FieldValue.serverTimestamp(),
    decisionNote: input.note || null,
  });
  if (approve) {
    ledger(tx, `${req.id}_credit`, input.orgId, employee, {
      year: y,
      typeId: COMP_OFF_TYPE,
      kind: 'COMP_OFF',
      days,
      by: actor.uid,
      note: `Worked on ${req.get('date')}; expires ${req.get('expiresOn')}`,
      period: req.get('date') as string,
    });
    bump(tx, input.orgId, employee, y, COMP_OFF_TYPE, { credited: days });
  }
  notify(
    tx,
    req.get('employeeUid'),
    {
      orgId: input.orgId,
      kind: approve ? 'leave.approved' : 'leave.rejected',
      title: approve ? `Comp-off for ${req.get('date')} approved: ${days} day${days === 1 ? '' : 's'}, to take by ${req.get('expiresOn')}` : `Comp-off for ${req.get('date')} not approved`,
      body: input.note || undefined,
      link: LINKS.myLeave,
      key: requestId,
      branchId,
    },
    actor.uid,
  );
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: approve ? 'leave.compOffApprove' : 'leave.compOffReject',
    entityType: 'employee',
    entityId: employee.id,
    branchId,
    after: { compOffId: req.id, date: req.get('date'), days, expiresOn: req.get('expiresOn') },
    reason: input.note || null,
  });
  return { compOffId: req.id, status: approve ? 'APPROVED' : 'REJECTED' };
});

/** The person withdraws a comp-off request that still waits. */
export const cancel = command('leave-compOffCancel', z.strictObject({ orgId: id, compOffId: id }), async ({ actor, input, requestId }, tx) => {
  const req = await loadCompOff(tx, input.orgId, input.compOffId);
  const employee = await loadEmployee(tx, input.orgId, req.get('employeeId'));
  if (!isOwnRecord(actor, employee)) throw errors.forbidden('Only the person who asked can withdraw a comp-off request.');
  if (req.get('status') !== 'PENDING') throw errors.conflict('NOT_PENDING', 'This comp-off has already been decided.');
  tx.update(req.ref, { status: compOffMachine.assert(req.get('status'), 'CANCELLED'), cancelledAt: FieldValue.serverTimestamp() });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'leave.compOffCancel',
    entityType: 'employee',
    entityId: employee.id,
    branchId: (employee.get('branchId') as string | null) ?? null,
    before: { status: 'PENDING' },
    after: { compOffId: req.id, date: req.get('date') },
  });
  return { compOffId: req.id };
});

/**
 * Lapses one comp-off whose expiry date has passed (in a transaction, so it runs once): the comp-off leave of its year
 * (waiting, approved or taken) is matched to the comp-offs the earliest to expire first, each day only to one not yet
 * expired on it (compOffCover); what of this one no day on or before its expiry uses leaves the balance with an
 * EXPIRED ledger entry. Never more than the balance has left.
 */
async function expireOne(orgId: string, compOffId: string, today: string): Promise<number> {
  return db.runTransaction(async (tx) => {
    const req = await tx.get(compOffsCol(orgId).doc(compOffId));
    if (!req.exists || req.get('status') !== 'APPROVED' || (req.get('expiresOn') as string) >= today) return 0;
    const employeeId = req.get('employeeId') as string;
    const y = req.get('year') as string;
    const [employee, balance, comps, leave] = await Promise.all([
      tx.get(db.doc(`orgs/${orgId}/employees/${employeeId}`)),
      tx.get(balanceRef(orgId, employeeId, y)),
      tx.get(compOffsCol(orgId).where('employeeId', '==', employeeId).where('year', '==', y)),
      tx.get(requestsCol(orgId).where('employeeId', '==', employeeId).where('year', '==', y)),
    ]);
    const takings = leave.docs
      .filter((r) => r.get('typeId') === COMP_OFF_TYPE && ['PENDING', 'APPROVED'].includes(r.get('status') as string))
      .flatMap((r) => compOffTakings(r.get('dates') as string[], r.get('days') as number));
    const { used } = compOffCover(comps.docs, balance, takings);
    const unused = days2((req.get('days') as number) - (used.get(req.id) ?? 0));
    const lapse = days2(Math.max(0, Math.min(unused, available(balance, COMP_OFF_TYPE))));
    tx.update(req.ref, { status: compOffMachine.assert(req.get('status'), 'EXPIRED'), lapsedDays: lapse, expiredAt: FieldValue.serverTimestamp() });
    if (lapse > 0 && employee.exists) {
      ledger(tx, `${req.id}_expired`, orgId, employee, {
        year: y,
        typeId: COMP_OFF_TYPE,
        kind: 'EXPIRED',
        days: -lapse,
        by: 'system',
        note: `Comp-off for ${req.get('date')} expired`,
        period: req.get('date') as string,
      });
      bump(tx, orgId, employee, y, COMP_OFF_TYPE, { adjusted: -lapse });
    }
    recordAudit(tx, { actorUid: 'system' }, orgId, {
      action: 'leave.compOffExpire',
      entityType: 'employee',
      entityId: employeeId,
      branchId: (req.get('branchId') as string | null) ?? null,
      after: { compOffId: req.id, date: req.get('date'), expiresOn: req.get('expiresOn'), lapsedDays: lapse },
    });
    return lapse;
  });
}

/**
 * Daily (with leave accrual): lapses the comp-offs of an organization that expired before today. One that fails is
 * logged and tried again the next day.
 */
export async function expireCompOffs(orgId: string, now = Date.now(), on = jobGate('leave')): Promise<{ expired: number; days: number; failed: number }> {
  const today = businessDate(now);
  const found = await compOffsCol(orgId).where('status', '==', 'APPROVED').where('expiresOn', '<', today).limit(500).get();
  // Where Leave is off at the person's branch, their comp-offs wait until it is on again.
  const due = (await Promise.all(found.docs.map(async (d) => ((await on(orgId, (d.get('branchId') as string | null) ?? null)) ? d : null)))).filter((d) => d !== null);
  let expired = 0;
  let days = 0;
  let failed = 0;
  await inChunks(due, 8, async (d) => {
    try {
      // Read once it is in: `days += await …` would add to the total as it was before the wait.
      const n = await expireOne(orgId, d.id, today);
      days += n;
      expired += 1;
    } catch (err) {
      failed += 1;
      logger.error(`comp-off expiry: ${d.ref.path} failed`, { job: 'leave-accrual', orgId, compOffId: d.id, error: err instanceof Error ? err.message : String(err) });
    }
  });
  return { expired, days, failed };
}

/**
 * Daily, after leave accrual: lapses the expired comp-offs of every active organization where Leave is on (head
 * office's switch: the organization's; a branch's comp-offs wait while Leave is off there and lapse once it is on).
 */
export async function expireAll(now = Date.now()): Promise<{ orgs: number; expired: number; days: number; failed: number }> {
  const on = jobGate('leave');
  const total = { expired: 0, days: 0, failed: 0 };
  const swept = await sweep(
    'comp-off-expiry',
    db.collection('orgs').where('status', '==', 'ACTIVE'),
    async (org) => {
      const r = await expireCompOffs(org.id, now, on);
      total.expired += r.expired;
      total.days += r.days;
      total.failed += r.failed;
      return r.expired > 0;
    },
    { concurrency: 2 },
  );
  const summary = { orgs: swept.processed, ...total };
  (summary.failed ? logger.warn : logger.info)(`comp-off-expiry: ${summary.expired} comp-offs expired`, { job: 'comp-off-expiry', ...summary });
  return summary;
}
