// Resignations handed in from the person's own login (docs/HRMS.md §16, docs/DECISIONS.md D65). The person proposes
// their last working day; the notice period of their job title says the day they are held to; HR agrees that day or
// another (a different one needs the reason) and the person serves notice through the employee lifecycle as before.
// The day after the last working day the hourly job starts their offboarding and ends their sign-in in the
// organization; HR completes the offboarding once its checklist and the exit checklist here are done.
import { type DocumentData, type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { markClaimsStale, syncClaims } from '../core/claims.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, holdersInOrg, LINKS, type Notice, notifyNew } from '../core/notify.js';
import type { Membership } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { employeeMachine, moveAction, resignationMachine, type ResignationStatus } from '../machines/hr.js';
import { ownEmployee } from './attendance.js';
import { auditCtx, date } from './common.js';
import { addHistory } from './employees.js';
import {
  type ChecklistItem,
  checklistTemplate,
  employeeFacts,
  employeeRef,
  hrConfigRef,
  noticeDaysFor,
  noticeSettingsOf,
  profileRef,
  requireFor,
  startChecklist,
} from './model.js';

export const resignationsCol = (orgId: string) => db.collection(`orgs/${orgId}/resignations`);
const resignationRef = (orgId: string, resignationId: string) => db.doc(`orgs/${orgId}/resignations/${resignationId}`);

const DAY_MS = 86_400_000;
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The latest last working day anyone may propose: a year from today. */
const MAX_AHEAD_DAYS = 365;

/** A resignation that still asks something of HR or the person (one per person at a time). */
export const OPEN_RESIGNATION: readonly ResignationStatus[] = ['SUBMITTED', 'ACCEPTED'];

/**
 * The exit checklist of an accepted resignation. Assets returned joins it once Stories keeps an asset register (none
 * yet: nothing to check them against); the settlement needs a note saying what was paid or recovered.
 */
export interface ExitItem extends ChecklistItem {
  note: string | null;
}
export function exitChecklist(): ExitItem[] {
  return [
    { key: 'handover', label: 'Work handed over', required: true },
    { key: 'documents', label: 'Documents returned and letters issued (relieving, experience)', required: true },
    { key: 'settlement', label: 'Final settlement worked out (note what is paid or recovered)', required: true },
  ].map((i) => ({ ...startChecklist([i])[0], note: null }));
}

/** The required exit items not done yet (what keeps the offboarding from completing). */
export const exitOpen = (items: ExitItem[] | null | undefined) => (items ?? []).filter((i) => i.required && !i.done);

const reasonText = z.string().trim().min(3, 'Please give a reason.').max(1000);

/** The last working day, checked: not before today, within a year. */
function checkLastDay(lastDay: string, today: string, field = 'lastDay') {
  if (lastDay < today) throw errors.invalid('The last working day cannot be in the past.', field);
  if (lastDay > addDays(today, MAX_AHEAD_DAYS)) throw errors.invalid('The last working day must be within a year from today.', field);
}

/** Hands in the caller's own resignation, with the last working day they propose (D65). */
export const submit = command(
  'resignations-submit',
  z.strictObject({ orgId: id, lastDay: date, reason: reasonText }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await ownEmployee(tx, input.orgId, actor);
    const name = employee.get('fullName') as string;
    if (OPEN_RESIGNATION.includes(employee.get('resignationStatus') as ResignationStatus)) {
      throw errors.conflict('RESIGNATION_OPEN', 'You have already handed in your resignation. Withdraw it first to hand in another.');
    }
    if (employee.get('status') !== 'ACTIVE') {
      throw errors.conflict('NOT_RESIGNABLE', employee.get('status') === 'NOTICE_PERIOD' ? 'You are already serving your notice period.' : 'Only someone working here can hand in a resignation. Ask HR.');
    }
    const today = dateKeyIST(new Date());
    checkLastDay(input.lastDay, today);
    const managerId = (employee.get('managerId') as string | null) ?? null;
    const [config, manager] = await Promise.all([tx.get(hrConfigRef(input.orgId)), managerId ? tx.get(employeeRef(input.orgId, managerId)) : null]);
    const noticeDays = noticeDaysFor(noticeSettingsOf(config.data()), employee.get('designationId') as string | null);
    const noticeEndDate = addDays(today, noticeDays);
    const ref = resignationsCol(input.orgId).doc();
    const record = {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeUid: actor.uid,
      employeeName: name,
      employeeCode: (employee.get('code') as string | null) ?? null,
      branchId: (employee.get('branchId') as string | null) ?? null,
      departmentId: (employee.get('departmentId') as string | null) ?? null,
      designationId: (employee.get('designationId') as string | null) ?? null,
      designationName: (employee.get('designationName') as string | null) ?? null,
      managerId: manager?.exists ? manager.id : null,
      managerUid: manager?.exists ? ((manager.get('uid') as string | null) ?? null) : null,
      managerName: manager?.exists ? (manager.get('fullName') as string) : null,
      reason: input.reason,
      submittedOn: today,
      noticeDays,
      noticeEndDate,
      proposedLastDay: input.lastDay,
      agreedLastDay: null,
      shortened: false,
      changeReason: null,
      exit: null,
      status: resignationMachine.start('SUBMITTED'),
    };
    tx.create(ref, { ...record, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.update(employee.ref, { resignationId: ref.id, resignationStatus: 'SUBMITTED', updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'resignation.submit',
      entityType: 'resignation',
      entityId: ref.id,
      branchId: record.branchId,
      after: { employeeId: employee.id, proposedLastDay: input.lastDay, noticeDays, noticeEndDate },
      reason: input.reason,
    });
    return { resignationId: ref.id, noticeDays, noticeEndDate, notice: noticeFor(record, 'SUBMITTED') };
  },
  async (result, { orgId, uid, requestId }) => tellHr(orgId, result.notice, requestId, uid),
);

/** Withdraws the caller's own resignation while HR has not accepted it. */
export const withdraw = command(
  'resignations-withdraw',
  z.strictObject({ orgId: id, resignationId: id }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(resignationRef(input.orgId, input.resignationId));
    // Someone else's resignation is not theirs to see, let alone withdraw.
    if (!snap.exists || snap.get('employeeUid') !== actor.uid) throw errors.notFound('Resignation');
    actor.recordDecision();
    const status = snap.get('status') as ResignationStatus;
    if (status === 'ACCEPTED') throw errors.conflict('INVALID_STATE', 'HR has accepted your resignation already. Ask HR if you want to stay.');
    resignationMachine.assert(status, 'WITHDRAWN', { action: 'resignation.withdraw' });
    const employee = await tx.get(employeeRef(input.orgId, snap.get('employeeId') as string));
    tx.update(snap.ref, { status: 'WITHDRAWN', withdrawnAt: FieldValue.serverTimestamp(), withdrawnBy: actor.uid, updatedAt: FieldValue.serverTimestamp() });
    if (employee.exists && employee.get('resignationId') === snap.id) tx.update(employee.ref, { resignationStatus: 'WITHDRAWN', updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'resignation.withdraw',
      entityType: 'resignation',
      entityId: snap.id,
      branchId: (snap.get('branchId') as string | null) ?? null,
      before: { status },
      after: { status: 'WITHDRAWN' },
    });
    return { resignationId: snap.id, notice: noticeFor(snap.data()!, 'WITHDRAWN') };
  },
  async (result, { orgId, uid, requestId }) => tellHr(orgId, result.notice, requestId, uid),
);

/**
 * HR accepts a resignation and agrees the last working day: the one proposed, or another with the reason. A day before
 * the notice period ends (shortened) always needs the reason, even when it is the day proposed. The person starts
 * serving notice (ACTIVE → NOTICE_PERIOD), as Resign did.
 */
export const accept = command(
  'resignations-accept',
  z.strictObject({ orgId: id, resignationId: id, lastDay: date, reason: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(resignationRef(input.orgId, input.resignationId));
    if (!snap.exists) throw errors.notFound('Resignation');
    const employee = await tx.get(employeeRef(input.orgId, snap.get('employeeId') as string));
    if (!employee.exists) throw errors.notFound('Employee');
    // At the person's branch as it is now (they may have moved since handing it in).
    await requireFor(actor, 'employees.lifecycle', input.orgId, (employee.get('branchId') as string | null) ?? null, tx);
    if (snap.get('employeeUid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't accept your own resignation.");
    const status = snap.get('status') as ResignationStatus;
    resignationMachine.assert(status, 'ACCEPTED', { action: 'resignation.accept' });
    const from = employee.get('status') as string;
    employeeMachine.assert(from, 'NOTICE_PERIOD', { action: 'resignation.accept', subject: employee.get('fullName') as string });
    const today = dateKeyIST(new Date());
    checkLastDay(input.lastDay, today);
    const proposed = snap.get('proposedLastDay') as string;
    const noticeEnd = snap.get('noticeEndDate') as string;
    if (input.lastDay !== proposed && input.reason.length < 3) {
      throw errors.invalid(`Say why the last working day is not ${proposed}, the day ${snap.get('employeeName')} proposed.`, 'reason');
    }
    // A notice cut short is recorded with the reason even when it is the day the person asked for.
    const shortened = input.lastDay < noticeEnd;
    if (shortened && input.reason.length < 3) {
      throw errors.invalid(`The notice period ends on ${noticeEnd}. Say why it is shortened.`, 'reason');
    }
    const profile = await tx.get(profileRef(input.orgId, employee.id));

    const exit = exitChecklist();
    tx.update(snap.ref, {
      status: 'ACCEPTED',
      agreedLastDay: input.lastDay,
      shortened,
      changeReason: input.lastDay !== proposed || shortened ? input.reason : null,
      exit,
      acceptedAt: FieldValue.serverTimestamp(),
      acceptedBy: actor.uid,
      acceptedByEmail: actor.email,
      updatedAt: FieldValue.serverTimestamp(),
    });
    const changes = { status: 'NOTICE_PERIOD', statusChangedAt: FieldValue.serverTimestamp(), noticeEndDate: input.lastDay, exitReason: snap.get('reason') as string, resignationStatus: 'ACCEPTED' };
    tx.update(employee.ref, { ...changes, ...employeeFacts({ ...employee.data(), status: 'NOTICE_PERIOD' }, profile.data()), updatedAt: FieldValue.serverTimestamp() });
    addHistory(tx, actor, input.orgId, employee.id, {
      type: 'STATUS',
      effectiveDate: today,
      changes: { status: { from, to: 'NOTICE_PERIOD' } },
      note: `Resignation accepted; last working day ${input.lastDay}${input.reason ? ` (${input.reason})` : ''}`,
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'resignation.accept',
      entityType: 'resignation',
      entityId: snap.id,
      branchId: (employee.get('branchId') as string | null) ?? null,
      before: { status, proposedLastDay: proposed },
      after: { status: 'ACCEPTED', agreedLastDay: input.lastDay, shortened, employeeStatus: 'NOTICE_PERIOD' },
      reason: input.reason || null,
    });
    const data = { ...snap.data()!, agreedLastDay: input.lastDay, branchId: (employee.get('branchId') as string | null) ?? null };
    return { resignationId: snap.id, agreedLastDay: input.lastDay, shortened, notice: noticeFor(data, 'ACCEPTED') };
  },
  async (result, { orgId, uid, requestId }) => tellPerson(orgId, result.notice, requestId, uid),
);

/** Ticks (or unticks) an item of a resignation's exit checklist; the settlement needs its note. */
export const checkItem = command(
  'resignations-checkItem',
  z.strictObject({ orgId: id, resignationId: id, key: z.string().min(1).max(40), done: z.boolean(), note: z.string().trim().max(1000).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(resignationRef(input.orgId, input.resignationId));
    if (!snap.exists) throw errors.notFound('Resignation');
    const employee = await tx.get(employeeRef(input.orgId, snap.get('employeeId') as string));
    await requireFor(actor, 'employees.lifecycle', input.orgId, employee.exists ? ((employee.get('branchId') as string | null) ?? null) : ((snap.get('branchId') as string | null) ?? null), tx);
    if (snap.get('employeeUid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't tick your own exit checklist.");
    const status = snap.get('status') as ResignationStatus;
    if (!['ACCEPTED', 'COMPLETED'].includes(status) || employee.get('status') === 'OFFBOARDED') {
      throw errors.conflict('INVALID_STATE', 'The exit checklist is open only between accepting the resignation and completing the offboarding.');
    }
    const items = (snap.get('exit') ?? []) as ExitItem[];
    const item = items.find((i) => i.key === input.key);
    if (!item) throw errors.notFound('Checklist item');
    if (input.key === 'settlement' && input.done && input.note.length < 3) throw errors.invalid('Note what the final settlement pays or recovers.', 'note');
    const now = new Date().toISOString();
    const next = items.map((i) =>
      i.key === input.key ? { ...i, done: input.done, doneBy: input.done ? (actor.email ?? actor.uid) : null, doneAt: input.done ? now : null, note: input.done ? input.note || null : null } : i,
    );
    tx.update(snap.ref, { exit: next, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'resignation.checklist',
      entityType: 'resignation',
      entityId: snap.id,
      branchId: (employee.get('branchId') as string | null) ?? null,
      before: { [item.key]: item.done },
      after: { [item.key]: input.done, note: input.done ? input.note || null : null },
    });
    return { resignationId: snap.id };
  },
);

// ---- Notices (after the commit, each once per request).

type ResignationNotice = { orgId: string; employeeId: string; employeeName: string; employeeUid: string | null; managerUid: string | null; branchId: string | null; what: 'SUBMITTED' | 'WITHDRAWN' | 'ACCEPTED' | 'ENDED'; lastDay: string };

function noticeFor(r: DocumentData, what: ResignationNotice['what']): ResignationNotice {
  return {
    orgId: r.orgId as string,
    employeeId: r.employeeId as string,
    employeeName: r.employeeName as string,
    employeeUid: (r.employeeUid as string | null) ?? null,
    managerUid: (r.managerUid as string | null) ?? null,
    branchId: (r.branchId as string | null) ?? null,
    what,
    lastDay: ((r.agreedLastDay as string | null) ?? (r.proposedLastDay as string)) || '',
  };
}

/** Those who handle joining and leaving at the person's branch (head office: across every branch), but the person. */
async function hrFor(orgId: string, n: ResignationNotice) {
  const uids = n.branchId ? await holdersAt(orgId, n.branchId, 'employees.lifecycle') : await holdersInOrg(orgId, 'employees.lifecycle');
  return uids.filter((u) => u !== n.employeeUid);
}

/** A resignation handed in, withdrawn or ended: to the manager and HR at the branch. */
async function tellHr(orgId: string, n: ResignationNotice, key: string, actorUid?: string) {
  const link = LINKS.resignations;
  const notice: Notice =
    n.what === 'SUBMITTED'
      ? { orgId, kind: 'resignation.submitted', title: `${n.employeeName} handed in their resignation`, body: `Proposed last working day: ${n.lastDay}.`, link, key, branchId: n.branchId }
      : n.what === 'WITHDRAWN'
        ? { orgId, kind: 'resignation.withdrawn', title: `${n.employeeName} withdrew their resignation`, link, key, branchId: n.branchId }
        : { orgId, kind: 'resignation.ended', title: `${n.employeeName}'s last working day has passed`, body: 'Their sign-in has ended and their offboarding has started: finish its checklist and the exit checklist, then complete it.', link, key, branchId: n.branchId };
  const people = new Set([...(await hrFor(orgId, n)), ...(n.managerUid && n.managerUid !== n.employeeUid ? [n.managerUid] : [])]);
  await notifyNew([...people].map((uid) => ({ uid, notice })), actorUid);
}

/** A resignation accepted: to the person, and their manager. */
async function tellPerson(orgId: string, n: ResignationNotice, key: string, actorUid?: string) {
  const list = [
    { uid: n.employeeUid, notice: { orgId, kind: 'resignation.accepted' as const, title: 'Your resignation is accepted', body: `Your last working day is ${n.lastDay}.`, link: LINKS.myResignation, key, branchId: n.branchId } },
  ];
  if (n.managerUid && n.managerUid !== n.employeeUid) {
    list.push({ uid: n.managerUid, notice: { orgId, kind: 'resignation.accepted' as const, title: `${n.employeeName}'s resignation is accepted`, body: `Their last working day is ${n.lastDay}.`, link: LINKS.resignations, key, branchId: n.branchId } });
  }
  await notifyNew(list, actorUid);
}

// ---- What employees-transition does with a resignation handed in (hr/employees.ts).

/**
 * Reads the resignation an employee step affects (before any write) and says what to do with it: RESIGN is refused
 * while one waits for HR (accept it instead); withdrawing a resignation or starting the offboarding closes an accepted
 * one; completing the offboarding needs its exit checklist done.
 */
export async function resignationForMove(tx: Transaction, orgId: string, employee: DocumentSnapshot, move: string): Promise<((tx: Transaction) => void) | null> {
  const rid = (employee.get('resignationId') as string | null | undefined) ?? null;
  const rstatus = (employee.get('resignationStatus') as ResignationStatus | null | undefined) ?? null;
  if (!rid || !rstatus) return null;
  if (rstatus === 'SUBMITTED' && (move === 'RESIGN' || move === 'START_OFFBOARDING')) {
    throw errors.conflict('RESIGNATION_OPEN', `${employee.get('fullName')} has handed in a resignation. Accept it on Resignations first.`);
  }
  if (rstatus === 'ACCEPTED' && (move === 'WITHDRAW_RESIGNATION' || move === 'START_OFFBOARDING')) {
    const r = await tx.get(resignationRef(orgId, rid));
    if (!r.exists) return null;
    const to = move === 'WITHDRAW_RESIGNATION' ? 'WITHDRAWN' : 'COMPLETED';
    resignationMachine.assert(r.get('status') as string, to, { action: moveAction(move as 'WITHDRAW_RESIGNATION' | 'START_OFFBOARDING') });
    return (w) => {
      w.update(r.ref, { status: to, [to === 'WITHDRAWN' ? 'withdrawnAt' : 'completedAt']: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      w.update(employee.ref, { resignationStatus: to });
    };
  }
  if (rstatus === 'COMPLETED' && move === 'COMPLETE_OFFBOARDING') {
    const r = await tx.get(resignationRef(orgId, rid));
    const open = exitOpen(r.get('exit') as ExitItem[] | null);
    if (open.length) throw errors.conflict('CHECKLIST_OPEN', `Finish the exit checklist of the resignation first: ${open.map((i) => i.label).join(', ')}.`);
  }
  return null;
}

// ---- The hourly job: the day after the last working day, the offboarding starts.

/**
 * One accepted resignation whose last working day has passed (its own transaction): the offboarding starts and the
 * person's sign-in in the organization ends, as completing the offboarding would (D65): nobody past their last day
 * still punches, asks for leave, or decides their team's requests. What to tell afterwards, and whose claims changed.
 */
async function completeOne(orgId: string, resignationId: string, today: string): Promise<{ notice: ResignationNotice; revokedUid: string | null } | null> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(resignationRef(orgId, resignationId));
    if (!snap.exists || snap.get('status') !== 'ACCEPTED' || !((snap.get('agreedLastDay') as string) < today)) return null;
    const employee = await tx.get(employeeRef(orgId, snap.get('employeeId') as string));
    const from = employee.exists ? (employee.get('status') as string) : null;
    const offboard = from === 'NOTICE_PERIOD';
    const template = offboard ? await checklistTemplate(tx, orgId, 'offboarding') : [];
    const profile = offboard ? await tx.get(profileRef(orgId, employee.id)) : null;
    const uid = offboard ? ((employee.get('uid') as string | null | undefined) ?? null) : null;
    const membershipRef = uid ? db.doc(`users/${uid}/memberships/${orgId}`) : null;
    const m = membershipRef ? await tx.get(membershipRef) : null;
    const membership = m?.exists && m.get('status') === 'ACTIVE' ? (m.data() as Membership) : null;
    resignationMachine.assert('ACCEPTED', 'COMPLETED', { action: 'resignation.complete' });
    tx.update(snap.ref, { status: 'COMPLETED', completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    const lastDay = snap.get('agreedLastDay') as string;
    if (employee.exists && !offboard) tx.update(employee.ref, { resignationStatus: 'COMPLETED' });
    if (offboard) {
      employeeMachine.assert('NOTICE_PERIOD', 'OFFBOARDING', { action: 'resignation.complete' });
      tx.update(employee.ref, {
        resignationStatus: 'COMPLETED',
        status: 'OFFBOARDING',
        statusChangedAt: FieldValue.serverTimestamp(),
        exitDate: lastDay,
        offboarding: startChecklist(template),
        ...employeeFacts({ ...employee.data(), status: 'OFFBOARDING' }, profile?.data()),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(db.collection(`orgs/${orgId}/employees/${employee.id}/history`).doc(), {
        type: 'STATUS',
        effectiveDate: addDays(lastDay, 1),
        changes: { status: { from, to: 'OFFBOARDING' } },
        note: `Last working day ${lastDay} passed (resignation)`,
        by: 'system',
        byEmail: null,
        at: FieldValue.serverTimestamp(),
      });
    }
    if (membershipRef && membership && uid) {
      tx.update(membershipRef, { status: 'REVOKED', roles: [], customRoles: [], customPerms: [], customRoleNames: [], revokedBy: 'system', updatedAt: FieldValue.serverTimestamp() });
      markClaimsStale(tx, uid);
      recordAudit(tx, { actorUid: 'system' }, orgId, {
        action: 'staff.revoke',
        entityType: 'membership',
        entityId: uid,
        before: { roles: membership.roles, branchIds: membership.branchIds, status: membership.status },
        after: { roles: [], status: 'REVOKED' },
        reason: `Last working day ${lastDay} passed (resignation)`,
      });
    }
    recordAudit(tx, { actorUid: 'system' }, orgId, {
      action: 'resignation.complete',
      entityType: 'resignation',
      entityId: snap.id,
      branchId: employee.exists ? ((employee.get('branchId') as string | null) ?? null) : null,
      before: { status: 'ACCEPTED', employeeStatus: from },
      after: { status: 'COMPLETED', employeeStatus: offboard ? 'OFFBOARDING' : from, exitDate: lastDay, signInEnded: !!membership },
    });
    const notice = noticeFor({ ...snap.data()!, branchId: employee.exists ? employee.get('branchId') : snap.get('branchId') }, 'ENDED');
    return { notice, revokedUid: membership ? uid : null };
  });
}

/** In one organization: every accepted resignation whose last working day has passed (People on at its branch). */
export async function completeResignationsOrg(orgId: string, nowMs = Date.now(), gate = jobGate('people')) {
  const today = dateKeyIST(new Date(nowMs));
  const due = await resignationsCol(orgId).where('status', '==', 'ACCEPTED').where('agreedLastDay', '<', today).limit(200).get();
  const out = { completed: 0, failed: 0 };
  for (const d of due.docs) {
    if (!(await gate(orgId, (d.get('branchId') as string | null) ?? null))) continue;
    try {
      const n = await completeOne(orgId, d.id, today);
      if (n) {
        out.completed += 1;
        // The claims are marked stale in the change: syncStaleClaims finishes a sync that fails here.
        if (n.revokedUid) {
          await syncClaims(n.revokedUid).catch((e: unknown) =>
            logger.warn('resignations: the claims sync failed; syncStaleClaims retries it', { job: 'resignations', orgId, error: e instanceof Error ? e.message : String(e) }),
          );
        }
        await tellHr(orgId, n.notice, `ended_${d.id}`);
      }
    } catch (e) {
      out.failed += 1;
      logger.error(`resignations: ${d.ref.path} failed`, { job: 'resignations', orgId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** Hourly, for every active organization (scheduled `staffHourly`, functions/src/index.ts). */
export async function runResignations(nowMs = Date.now()) {
  const total = { completed: 0, failed: 0 };
  const gate = jobGate('people');
  const swept = await sweep(
    'resignations',
    db.collection('orgs').where('status', '==', 'ACTIVE'),
    async (org) => {
      const r = await completeResignationsOrg(org.id, nowMs, gate);
      total.completed += r.completed;
      total.failed += r.failed;
      return r.completed > 0;
    },
    { concurrency: 2 },
  );
  const summary = { orgs: swept.processed, ...total };
  (summary.failed ? logger.warn : logger.info)(`resignations: ${summary.completed} completed`, { job: 'resignations', ...summary });
  return summary;
}
