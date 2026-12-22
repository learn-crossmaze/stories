import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { requireModuleAt } from '../core/modules.js';
import { LINKS, notify } from '../core/notify.js';
import { id, reason } from '../core/schemas.js';
import { shortLeaveMachine } from '../machines/hr.js';
import { dayContext, ensureWorking, leaveOf, ms, ownEmployee, recordFor, recordRef } from './attendance.js';
import { businessDate, type DayShortLeave, monthOf } from './attendanceRules.js';
import { requireTurn, startLine, tellManager } from './approvalLine.js';
import { auditCtx, date, time } from './common.js';
import { canFor, isOwnRecord, loadEmployee, requireFor } from './model.js';
import { employeePolicy, reader } from './policyStore.js';

/**
 * Short leave (docs/HRMS.md §9, "Short leave"; docs/DECISIONS.md D62): permission to be away for part of one day, up
 * to the hours the person's leave policy allows and as many times a month as it allows (waiting and approved count
 * together). Asked for and approved like leave; approved, it is kept on the day (`shortLeave`), whose minutes then
 * count as worked and which is not marked late or as leaving early. Nothing changes a finalized month.
 */

export const shortLeavesCol = (orgId: string) => db.collection(`orgs/${orgId}/shortLeaves`);

const note = z.string().trim().max(500).default('');
const hours = (minutes: number) => (minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`);

/** Writes (or clears) short leave on a day's record, reading first; refused in a finalized month. Returns the writer. */
async function markDay(tx: Transaction, orgId: string, employee: DocumentSnapshot, day: string, short: DayShortLeave | null) {
  const [current, ctx] = await Promise.all([tx.get(recordRef(orgId, employee.id, day)), dayContext(tx, orgId, employee, day)]);
  if (ctx.locked) throw errors.conflict('MONTH_FINALIZED', `Attendance for ${monthOf(day)} is finalized. Ask HR to reopen it.`);
  return () => {
    const checkIn = ms(current.get('checkIn'));
    if (!short && !checkIn && !leaveOf(current) && day > businessDate(Date.now())) {
      if (current.exists) tx.delete(current.ref);
      return;
    }
    tx.set(current.ref, recordFor(orgId, employee, day, ctx, checkIn, ms(current.get('checkOut')), (current.get('source') as string | undefined) ?? 'LEAVE', leaveOf(current), false, short), {
      merge: true,
    });
  };
}

/** Asks for short leave: one's own, or with `employeeId` for someone at a branch where the caller approves leave. */
export const apply = command(
  'leave-shortApply',
  z.strictObject({ orgId: id, employeeId: id.optional(), date, from: time, minutes: z.number().int().min(15).max(240), reason }),
  async ({ actor, input, requestId }, tx) => {
    const employee = input.employeeId ? await loadEmployee(tx, input.orgId, input.employeeId) : await ownEmployee(tx, input.orgId, actor);
    const self = isOwnRecord(actor, employee);
    const branchId = (employee.get('branchId') as string | null) ?? null;
    if (!self) await requireFor(actor, 'leave.approve', input.orgId, branchId, tx);
    await requireModuleAt(input.orgId, 'leave', branchId, actor);
    ensureWorking(employee, input.date);
    const policy = await employeePolicy(reader(tx), input.orgId, employee);
    const rule = policy.rulesIn(monthOf(input.date)).shortLeave;
    if (!rule) throw errors.conflict('NO_SHORT_LEAVE', `${self ? 'Your' : `${employee.get('fullName')}'s`} leave policy has no short leave.`);
    if (input.minutes > rule.maxMinutes) throw errors.invalid(`Short leave is at most ${hours(rule.maxMinutes)}.`, 'minutes');
    const joined = (employee.get('joiningDate') as string | null) ?? null;
    if (joined && input.date < joined) throw errors.invalid('Short leave cannot be before the joining date.', 'date');
    const m = monthOf(input.date);
    const [month, day] = await Promise.all([
      tx.get(shortLeavesCol(input.orgId).where('employeeId', '==', employee.id).where('month', '==', m)),
      tx.get(recordRef(input.orgId, employee.id, input.date)),
    ]);
    const open = month.docs.filter((d) => ['PENDING', 'APPROVED'].includes(d.get('status') as string));
    if (open.some((d) => d.get('date') === input.date)) throw errors.conflict('OVERLAPS', 'Short leave on this day is already asked for.', 'date');
    if (open.length >= rule.perMonth)
      throw errors.conflict('SHORT_LEAVE_LIMIT', `Short leave is allowed ${rule.perMonth} time${rule.perMonth === 1 ? '' : 's'} a month, and ${m} has that many already.`);
    const leave = leaveOf(day);
    if (leave && !leave.half) throw errors.conflict('OVERLAPS', 'This day is already a day of leave.', 'date');
    // Refused in a finalized month, as leave is.
    const ctx = await dayContext(tx, input.orgId, employee, input.date);
    if (ctx.locked) throw errors.conflict('MONTH_FINALIZED', `Attendance for ${m} is finalized. Ask HR to reopen it.`);
    // To the person's manager first, where the organization has reporting lines on (D64).
    const line = await startLine(tx, input.orgId, employee, 'leave.approve');
    const ref = shortLeavesCol(input.orgId).doc();
    const record = {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeName: employee.get('fullName'),
      employeeCode: employee.get('code'),
      employeeUid: employee.get('uid') ?? null,
      branchId,
      date: input.date,
      month: m,
      from: input.from,
      minutes: input.minutes,
      reason: input.reason,
      status: shortLeaveMachine.start('PENDING'),
      appliedBy: actor.uid,
      appliedAt: FieldValue.serverTimestamp(),
      decidedBy: null,
      decisionNote: null,
      line,
    };
    tx.set(ref, record);
    tellManager(tx, input.orgId, line, 'shortLeaves', record, requestId, actor.uid);
    if (!self)
      notify(
        tx,
        employee.get('uid'),
        {
          orgId: input.orgId,
          kind: 'leave.recorded',
          title: `Short leave recorded for you: ${input.date}, ${hours(input.minutes)}`,
          body: 'It is waiting for approval.',
          link: LINKS.myLeave,
          key: requestId,
          branchId,
        },
        actor.uid,
      );
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'leave.shortApply',
      entityType: 'employee',
      entityId: employee.id,
      branchId,
      after: { shortLeaveId: ref.id, date: input.date, from: input.from, minutes: input.minutes, self },
      reason: input.reason,
    });
    return { shortLeaveId: ref.id };
  },
);

async function loadShort(tx: Transaction, orgId: string, shortLeaveId: string) {
  const snap = await tx.get(shortLeavesCol(orgId).doc(shortLeaveId));
  if (!snap.exists) throw errors.notFound('Short leave');
  return snap;
}

/** A leave approver at the person's branch approves (marked on the day) or rejects; never their own. */
export const decide = command('leave-shortDecide', z.strictObject({ orgId: id, shortLeaveId: id, decision: z.enum(['APPROVE', 'REJECT']), note }), async ({ actor, input, requestId }, tx) => {
  const req = await loadShort(tx, input.orgId, input.shortLeaveId);
  const employee = await loadEmployee(tx, input.orgId, req.get('employeeId'));
  if (!(await canFor(actor, 'leave.approve', input.orgId, employee.get('branchId') ?? null, tx))) throw errors.forbidden();
  if (req.get('status') !== 'PENDING') throw errors.conflict('NOT_PENDING', 'This short leave has already been decided.');
  if (req.get('employeeUid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't approve your own short leave.");
  await requireTurn(tx, actor, input.orgId, req, 'leave.approve', (employee.get('branchId') as string | null) ?? null);
  if (input.decision === 'REJECT' && input.note.length < 3) throw errors.invalid('Say why the short leave is rejected.', 'note');
  const approve = input.decision === 'APPROVE';
  const day = req.get('date') as string;
  const write = approve ? await markDay(tx, input.orgId, employee, day, { minutes: req.get('minutes') as number, from: req.get('from') as string }) : null;
  write?.();
  tx.update(req.ref, {
    status: shortLeaveMachine.assert(req.get('status'), approve ? 'APPROVED' : 'REJECTED'),
    decidedBy: actor.uid,
    decidedByEmail: actor.email,
    decidedAt: FieldValue.serverTimestamp(),
    decisionNote: input.note || null,
  });
  const branchId = (employee.get('branchId') as string | null) ?? null;
  notify(
    tx,
    req.get('employeeUid'),
    {
      orgId: input.orgId,
      kind: approve ? 'leave.approved' : 'leave.rejected',
      title: `Short leave on ${day} ${approve ? 'approved' : 'not approved'}`,
      body: input.note || undefined,
      link: LINKS.myLeave,
      key: requestId,
      branchId,
    },
    actor.uid,
  );
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: approve ? 'leave.shortApprove' : 'leave.shortReject',
    entityType: 'employee',
    entityId: employee.id,
    branchId,
    after: { shortLeaveId: req.id, date: day, minutes: req.get('minutes') },
    reason: input.note || null,
  });
  return { shortLeaveId: req.id, status: approve ? 'APPROVED' : 'REJECTED' };
});

/**
 * Cancels short leave: the person's own while it waits, or approved before its day; HR (leave.adjust) anyone else's,
 * with a reason. An approved one leaves the day, which is worked out again.
 */
export const cancel = command('leave-shortCancel', z.strictObject({ orgId: id, shortLeaveId: id, note }), async ({ actor, input, requestId }, tx) => {
  const req = await loadShort(tx, input.orgId, input.shortLeaveId);
  const status = req.get('status') as string;
  const employee = await loadEmployee(tx, input.orgId, req.get('employeeId'));
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const self = isOwnRecord(actor, employee);
  const hr = !self && (await canFor(actor, 'leave.adjust', input.orgId, branchId, tx));
  if (!['PENDING', 'APPROVED'].includes(status)) throw errors.conflict('NOT_OPEN', 'This short leave is already closed.');
  const day = req.get('date') as string;
  const started = day <= businessDate(Date.now());
  if (!(self && (status === 'PENDING' || !started)) && !hr) throw errors.forbidden(self ? 'This short leave has started. Ask HR to cancel it.' : undefined);
  if (!self && input.note.length < 3) throw errors.invalid("Say why you're cancelling this short leave.", 'note');
  const write = status === 'APPROVED' ? await markDay(tx, input.orgId, employee, day, null) : null;
  write?.();
  tx.update(req.ref, { status: shortLeaveMachine.assert(status, 'CANCELLED'), cancelledBy: actor.uid, cancelledAt: FieldValue.serverTimestamp(), cancelNote: input.note || null });
  if (!self)
    notify(
      tx,
      req.get('employeeUid'),
      { orgId: input.orgId, kind: 'leave.cancelled', title: `Short leave on ${day} was cancelled`, body: input.note || undefined, link: LINKS.myLeave, key: requestId, branchId },
      actor.uid,
    );
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'leave.shortCancel',
    entityType: 'employee',
    entityId: employee.id,
    branchId,
    before: { status },
    after: { shortLeaveId: req.id, date: day, self },
    reason: input.note || null,
  });
  return { shortLeaveId: req.id };
});
