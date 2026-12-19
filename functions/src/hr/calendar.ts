import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { LINKS, notify } from '../core/notify.js';
import { id, reason } from '../core/schemas.js';
import { calendarRequestMachine } from '../machines/hr.js';
import { isClosed, lockRef } from './attendance.js';
import { businessDate, monthOf } from './attendanceRules.js';
import { auditCtx, date } from './common.js';
import { requestsCol as leaveRequestsCol } from './leave.js';
import { CALENDAR_KINDS, type CalendarKind } from './policyRules.js';
import { calendarRef } from './policyStore.js';
import { shortLeavesCol } from './shortLeave.js';

/**
 * A branch's own calendar (docs/HRMS.md §8, "Branch calendar"; docs/DECISIONS.md D61): a branch manager asks for a
 * holiday, an extra working day or a half day at their branch on one date, with the reason; HR approves or rejects
 * it. An approved change is kept as the branch's calendar entry (`branchCalendar/{branchId}_{date}`), which
 * attendance, leave and the register read with the organization's holidays. Nothing changes a month that is
 * finalized (or being finalized): asking, deciding and undoing are all refused there.
 */

export const requestsCol = (orgId: string) => db.collection(`orgs/${orgId}/calendarRequests`);
/**
 * The one open request (waiting or approved) of a branch on a date: `{branchId}_{date}`, holding its id. Made with the
 * request and removed when it is rejected or withdrawn, in the same transaction, so two people asking at once can't
 * both get one.
 */
export const openRef = (orgId: string, branchId: string, day: string) => db.doc(`orgs/${orgId}/calendarRequestIndex/${branchId}_${day}`);

const KIND_WORDS: Record<CalendarKind, string> = { HOLIDAY: 'a holiday', WORKING_DAY: 'a working day', HALF_DAY: 'a half day' };
const KIND_TITLE: Record<CalendarKind, string> = { HOLIDAY: 'Holiday', WORKING_DAY: 'Working day', HALF_DAY: 'Half day' };

async function branchOf(tx: Transaction, orgId: string, branchId: string) {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
  return branch;
}

async function ensureMonthOpen(tx: Transaction, orgId: string, branchId: string, day: string) {
  if (isClosed(await tx.get(lockRef(orgId, monthOf(day), branchId))))
    throw errors.conflict('MONTH_FINALIZED', `Attendance for ${monthOf(day)} is finalized at this branch, so its calendar can no longer change.`, 'date');
}

/**
 * Refuses a change to the calendar on a date someone at the branch has leave waiting or approved over (its dates, or the
 * days off between them) or short leave: what that leave counts, and what their day pays, was worked out with the
 * calendar as it is. Their leave is cancelled first and asked for again once the calendar is changed.
 */
async function ensureNoLeave(tx: Transaction, orgId: string, branchId: string, day: string) {
  const [leave, short] = await Promise.all([
    tx.get(leaveRequestsCol(orgId).where('branchId', '==', branchId).where('months', 'array-contains', monthOf(day))),
    tx.get(shortLeavesCol(orgId).where('branchId', '==', branchId).where('date', '==', day)),
  ]);
  const open = (d: DocumentSnapshot) => ['PENDING', 'APPROVED'].includes(d.get('status') as string);
  const names = [
    ...leave.docs.filter((r) => open(r) && (r.get('from') as string) <= day && (r.get('to') as string) >= day),
    ...short.docs.filter(open),
  ].map((d) => (d.get('employeeName') as string | undefined) ?? '');
  if (!names.length) return;
  const list = [...new Set(names)].sort();
  const shown = list.length > 5 ? `${list.slice(0, 5).join(', ')} and ${list.length - 5} more` : list.join(', ');
  throw errors.conflict(
    'LEAVE_ON_DATE',
    `${shown} ${list.length === 1 ? 'has' : 'have'} leave waiting or approved on ${day}. Cancel ${list.length === 1 ? 'it' : 'those'} first, then apply again once the calendar is changed.`,
  );
}

/** A branch manager asks for a change to their branch's calendar on one date. */
export const request = command(
  'holidays-request',
  z.strictObject({ orgId: id, branchId: id, date, kind: z.enum(CALENDAR_KINDS), reason }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('attendance.manage', input.orgId, input.branchId, tx);
    const thisYear = Number(businessDate(Date.now()).slice(0, 4));
    const y = Number(input.date.slice(0, 4));
    if (y < thisYear - 1 || y > thisYear + 1) throw errors.invalid('Choose a date in this year or the next.', 'date');
    const [branch, open] = await Promise.all([branchOf(tx, input.orgId, input.branchId), tx.get(openRef(input.orgId, input.branchId, input.date))]);
    await ensureMonthOpen(tx, input.orgId, input.branchId, input.date);
    if (open.exists)
      throw errors.conflict('CALENDAR_EXISTS', `${input.date} already has ${KIND_WORDS[open.get('kind') as CalendarKind]} ${open.get('status') === 'PENDING' ? 'waiting for approval' : 'approved'} at this branch.`, 'date');
    const ref = requestsCol(input.orgId).doc();
    tx.create(open.ref, { orgId: input.orgId, branchId: input.branchId, date: input.date, changeId: ref.id, kind: input.kind, status: 'PENDING' });
    const data = {
      orgId: input.orgId,
      branchId: input.branchId,
      branchName: (branch.get('name') as string) ?? '',
      date: input.date,
      year: input.date.slice(0, 4),
      month: monthOf(input.date),
      kind: input.kind,
      reason: input.reason,
      status: calendarRequestMachine.start('PENDING'),
      requestedBy: actor.uid,
      requestedByEmail: actor.email,
      requestedAt: FieldValue.serverTimestamp(),
      decidedBy: null,
      decisionNote: null,
    };
    tx.set(ref, data);
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'holiday.request',
      entityType: 'calendarRequest',
      entityId: ref.id,
      branchId: input.branchId,
      after: { date: input.date, kind: input.kind },
      reason: input.reason,
    });
    return { changeId: ref.id };
  },
);

async function loadRequest(tx: Transaction, orgId: string, changeId: string) {
  const snap = await tx.get(requestsCol(orgId).doc(changeId));
  if (!snap.exists) throw errors.notFound('Calendar request');
  return snap;
}

/**
 * HR approves (the change lands in the branch's calendar) or rejects (with the reason) a request; never one they
 * asked for themselves.
 */
export const decide = command(
  'holidays-decide',
  z.strictObject({ orgId: id, changeId: id, decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const req = await loadRequest(tx, input.orgId, input.changeId);
    const branchId = req.get('branchId') as string;
    await actor.require('hr.config', input.orgId, branchId, tx);
    if (req.get('status') !== 'PENDING') throw errors.conflict('NOT_PENDING', 'This request has already been decided.');
    if (req.get('requestedBy') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't decide your own request.");
    if (input.decision === 'REJECT' && input.note.length < 3) throw errors.invalid('Say why the request is rejected.', 'note');
    const approve = input.decision === 'APPROVE';
    const day = req.get('date') as string;
    if (approve) await ensureMonthOpen(tx, input.orgId, branchId, day);
    const [entry, open] = await Promise.all([approve ? tx.get(calendarRef(input.orgId, branchId, day)) : null, tx.get(openRef(input.orgId, branchId, day))]);
    if (entry?.exists) throw errors.conflict('CALENDAR_EXISTS', `${day} already has a change in this branch's calendar.`);
    if (approve) await ensureNoLeave(tx, input.orgId, branchId, day);
    if (open.exists && open.get('changeId') === req.id) {
      if (approve) tx.update(open.ref, { status: 'APPROVED' });
      else tx.delete(open.ref);
    }
    if (approve)
      tx.set(calendarRef(input.orgId, branchId, day), {
        orgId: input.orgId,
        branchId,
        date: day,
        year: day.slice(0, 4),
        month: monthOf(day),
        kind: req.get('kind'),
        reason: req.get('reason'),
        changeId: req.id,
        approvedBy: actor.uid,
        approvedAt: FieldValue.serverTimestamp(),
      });
    tx.update(req.ref, {
      status: calendarRequestMachine.assert(req.get('status'), approve ? 'APPROVED' : 'REJECTED'),
      decidedBy: actor.uid,
      decidedByEmail: actor.email,
      decidedAt: FieldValue.serverTimestamp(),
      decisionNote: input.note || null,
    });
    notify(
      tx,
      req.get('requestedBy') as string,
      {
        orgId: input.orgId,
        kind: approve ? 'calendar.approved' : 'calendar.rejected',
        title: `${KIND_TITLE[req.get('kind') as CalendarKind]} on ${day} at ${req.get('branchName')} ${approve ? 'approved' : 'not approved'}`,
        body: input.note || undefined,
        link: LINKS.calendar,
        key: requestId,
        branchId,
      },
      actor.uid,
    );
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: approve ? 'holiday.approve' : 'holiday.reject',
      entityType: 'calendarRequest',
      entityId: req.id,
      branchId,
      before: { status: 'PENDING' },
      after: { date: day, kind: req.get('kind'), status: approve ? 'APPROVED' : 'REJECTED' },
      reason: input.note || null,
    });
    return { changeId: req.id, status: approve ? 'APPROVED' : 'REJECTED' };
  },
);

/**
 * Withdraws a request: the person who asked, while it waits; or HR, a waiting or approved one (with a reason): an
 * approved change leaves the branch's calendar, which is refused in a finalized month.
 */
export const cancel = command(
  'holidays-cancelRequest',
  z.strictObject({ orgId: id, changeId: id, note: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const req = await loadRequest(tx, input.orgId, input.changeId);
    const branchId = req.get('branchId') as string;
    const status = req.get('status') as string;
    const own = req.get('requestedBy') === actor.uid;
    if (own) actor.recordDecision();
    const hr = await actor.can('hr.config', input.orgId, branchId, tx);
    if (!['PENDING', 'APPROVED'].includes(status)) throw errors.conflict('NOT_OPEN', 'This request is already closed.');
    if (!hr && !(own && status === 'PENDING')) throw errors.forbidden(own ? 'This change is approved. Ask HR to undo it.' : undefined);
    if (!own && input.note.length < 3) throw errors.invalid('Say why you are withdrawing this.', 'note');
    const day = req.get('date') as string;
    // A waiting request never changed the calendar, so it can be withdrawn even once its month is finalized.
    if (status === 'APPROVED') await ensureMonthOpen(tx, input.orgId, branchId, day);
    const [entry, open] = await Promise.all([status === 'APPROVED' ? tx.get(calendarRef(input.orgId, branchId, day)) : null, tx.get(openRef(input.orgId, branchId, day))]);
    // Undoing a change made on a date with leave would change what that leave counts: the leave goes first.
    if (status === 'APPROVED') await ensureNoLeave(tx, input.orgId, branchId, day);
    if (entry?.exists && entry.get('changeId') === req.id) tx.delete(entry.ref);
    if (open.exists && open.get('changeId') === req.id) tx.delete(open.ref);
    tx.update(req.ref, {
      status: calendarRequestMachine.assert(status, 'CANCELLED'),
      cancelledBy: actor.uid,
      cancelledAt: FieldValue.serverTimestamp(),
      cancelNote: input.note || null,
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'holiday.cancelRequest',
      entityType: 'calendarRequest',
      entityId: req.id,
      branchId,
      before: { status },
      after: { date: day, kind: req.get('kind'), status: 'CANCELLED' },
      reason: input.note || null,
    });
    return { changeId: req.id };
  },
);
