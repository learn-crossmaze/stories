import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { employeeNumbering, planCounterRollback } from '../core/numbering.js';
import type { Actor } from '../core/rbac.js';
import { deleteConfirm, type DeletePlan, type RecordDeleted, RecordDelete, removeRecordFiles } from '../core/recordDelete.js';
import { id } from '../core/schemas.js';
import { FINALIZING_TIMEOUT_MS, ms } from './attendance.js';
import { pinRef } from './kioskStore.js';
import { canFor, employeeCodeRef, employeesCol, loadEmployee, requireFor } from './model.js';
import { LOCKED, PREPARING_TIMEOUT_MS, runRef } from './payroll.js';

// Delete an employee added by mistake (Super Admins; core/recordDelete.ts, docs/HRMS.md). Only someone not paid and
// not working here through StoryMaze: no payslip (published or in a run being prepared), nobody reporting to them, no
// StoryMaze sign-in with roles here (remove the roles first), no asset of the organization still with them, and not while their branch's attendance is being finalized
// or a payroll run that uses their attendance is being prepared. With them go their history, private details,
// documents and letters, their employee ID's index entry, salary and payroll inputs, attendance and its corrections
// and month summaries, field days, counts of hand-made changes and exceptions, their kiosk PIN, their ID cards, and leave requests,
// balances and ledger, short leave and comp-offs, the circulars they acknowledged; the asset register's entries naming
// them stay, without the link; a draft payroll run worked out from that attendance
// must be prepared again. Their stored files (photo, documents, letters) go after the commit.

/** Most of one kind of linked record a delete reads; reaching it refuses the delete as too large. */
const MAX_LINKED = 400;

/** The organization's records that name the employee in `employeeId`, removed with them, in the order the plan lists them. */
const LINKED = [
  'offerLetters',
  // 2026-12-24: a deduction at exit (payroll.ts, D146), kept apart from the record.
  'exitDeductions',
  'salaries',
  'payrollInputs',
  'attendance',
  'attendanceCorrections',
  'attendanceSummaries',
  // 2026-12-19: field days, the month's count of hand-made changes and the changes beyond the limits (attendancePlaces.ts, attendanceLimits.ts).
  'fieldDays',
  'attendanceChanges',
  'attendanceExceptions',
  'leaveRequests',
  'leaveBalances',
  'leaveLedger',
  // 2026-12-19: short leave and comp-off (shortLeave.ts, compOff.ts; docs/DECISIONS.md D62, D63).
  'shortLeaves',
  'compOffs',
  // 2026-12-19: resignations handed in from the person's own login (resignations.ts; docs/DECISIONS.md D65).
  'resignations',
  // 2026-12-18: the circulars they acknowledged (circulars/mine.ts; docs/BRANCH_OPS.md §3).
  'circularAcks',
  // 2026-12-22: the card scans check-in kiosks recorded for them, and the photos taken at them (kioskScans.ts).
  'kioskScans',
  // 2026-12-24: their staff ID cards, issued, replaced or cancelled (idCards.ts; docs/HRMS.md §17).
  'idCards',
] as const;

async function planEmployeeDelete(tx: Transaction, actor: Actor, orgId: string, employeeId: string): Promise<RecordDelete> {
  // Only those who may delete records anywhere in the organization learn whether this one exists.
  await actor.require('records.delete', orgId, undefined, tx);
  const snap = await loadEmployee(tx, orgId, employeeId);
  await requireFor(actor, 'records.delete', orgId, (snap.get('branchId') as string | null) ?? null, tx);
  return (await readEmployeeDelete(tx, orgId, snap)).d;
}

/**
 * What deleting an employee removes and what refuses it (reads only; the callers decide who may). `busy` is the first
 * refusal that passes by itself in a few minutes (attendance being finalized, payroll being prepared), when there is one.
 */
async function readEmployeeDelete(tx: Transaction, orgId: string, snap: DocumentSnapshot): Promise<{ d: RecordDelete; busy: string | null }> {
  const employeeId = snap.id;
  const branchId = (snap.get('branchId') as string | null) ?? null;
  const code = (snap.get('code') as string | undefined) ?? employeeId;
  const uid = (snap.get('uid') as string | null) ?? null;
  const byEmployee = (name: string, limit: number) => tx.get(db.collection(`orgs/${orgId}/${name}`).where('employeeId', '==', employeeId).limit(limit));
  const sub = (name: string) => tx.get(db.collection(`${snap.ref.path}/${name}`).limit(MAX_LINKED));
  const [place, payslips, reports, membership, history, privates, documents, codeEntry, finalizing, kioskPin, assetsHeld, assetEvents, ...linked] = await Promise.all([
    branchId ? tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`)) : tx.get(db.doc(`orgs/${orgId}`)),
    byEmployee('payslips', MAX_LINKED),
    tx.get(employeesCol(orgId).where('managerId', '==', employeeId).limit(1)),
    uid ? tx.get(db.doc(`users/${uid}/memberships/${orgId}`)) : Promise.resolve(null),
    sub('history'),
    sub('private'),
    sub('documents'),
    tx.get(employeeCodeRef(orgId, code)),
    // A month of their branch being finalized (attendance.ts `finalize`) has read the branch's employees and writes
    // each one's days and summary in batches, outside any transaction: it would write theirs again after the delete.
    tx.get(db.collection(`orgs/${orgId}/attendanceLocks`).where('branchId', '==', branchId).where('status', '==', 'FINALIZING').limit(MAX_LINKED)),
    // Their kiosk PIN (a keyed digest; hr/kiosk.ts), kept under their employee id.
    tx.get(pinRef(orgId, employeeId)),
    // 2026-12-18: assets handed to them, and the asset register's history naming them (assets/; docs/BRANCH_OPS.md §4).
    tx.get(db.collection(`orgs/${orgId}/assets`).where('holder.employeeId', '==', employeeId).limit(MAX_LINKED)),
    byEmployee('assetEvents', MAX_LINKED),
    ...LINKED.map((name) => byEmployee(name, MAX_LINKED)),
  ]);
  // The payroll runs worked out from their attendance: one per month summary (payroll.ts `prepare` reads a branch's
  // summaries of the month and then writes a payslip for each, outside any transaction).
  const summaries = linked[LINKED.indexOf('attendanceSummaries')];
  const runRefs = new Map(summaries.docs.map((s) => runRef(orgId, s.get('month') as string, (s.get('branchId') as string | null) ?? null)).map((r) => [r.path, r]));
  const runs = runRefs.size ? await tx.getAll(...runRefs.values()) : [];
  // Incidents that name them (incidents/): a record of what happened, kept with the people it names.
  const incidents = await tx.get(db.collection(`orgs/${orgId}/incidents`).where('employeeIds', 'array-contains', employeeId).limit(MAX_LINKED));
  // 2026-12-22: staff petty cash given to their sign-in (staffcash/; docs/STAFF_CASH.md): money that moved, kept.
  const staffCash = uid ? await tx.get(db.doc(`orgs/${orgId}/staffCash/${uid}`)) : null;
  // 2026-12-24: their joining links (hr/joining.ts), with what a joiner uploaded and sent on them.
  const joiningLinks = await tx.get(db.collection(`orgs/${orgId}/joiningLinks`).where('employeeId', '==', employeeId).limit(MAX_LINKED));
  const joiningFiles = await Promise.all(joiningLinks.docs.map((l) => tx.get(db.collection(`${l.ref.path}/files`).limit(MAX_LINKED))));
  const d = new RecordDelete(code, (snap.get('fullName') as string | undefined) ?? code, branchId);

  // Pay published is money paid; a payslip not yet published is a payroll run being prepared with them in it.
  const published = payslips.docs.filter((p) => p.get('published') === true);
  if (published.length) d.block('MONEY_MOVED', 'payslips', published.length, 'Payslips were published for this employee, so the record is kept. Offboard them instead.');
  if (payslips.size > published.length) {
    d.block('RECORD_IN_USE', 'payroll', payslips.size - published.length, 'This employee is in a payroll run being prepared. Prepare it again without them first.');
  }
  if (!reports.empty) d.block('RECORD_IN_USE', 'reports', reports.size, 'Someone reports to this employee. Change their manager first.');
  if (!assetsHeld.empty) d.block('RECORD_IN_USE', 'assets', assetsHeld.size, 'This employee holds assets of the organisation. Take them back first.');
  if (staffCash?.exists) d.block('MONEY_MOVED', 'staffCash', 1, 'Staff petty cash was given to this employee, so the record is kept. Offboard them instead.');
  if (!incidents.empty) d.block('RECORD_IN_USE', 'incidents', incidents.size, 'An incident names this employee, so the record is kept. Offboard them instead.');
  if (membership?.get('status') === 'ACTIVE') {
    d.block('RECORD_IN_USE', 'signIn', 1, 'This employee signs in to StoryMaze with roles here. Remove their roles under Staff first.');
  }
  // Finalizing and preparing that stalled this long are taken over by the next try (attendance.ts, payroll.ts): they
  // no longer hold the delete up.
  const now = Date.now();
  const busySince = (at: unknown, timeout: number) => now - (ms(at) ?? 0) < timeout;
  let busy: string | null = null;
  const closing = finalizing.docs.filter((l) => busySince(l.get('finalizingAt'), FINALIZING_TIMEOUT_MS));
  if (closing.length) {
    busy = "Attendance at this employee's branch is being finalized right now. Try again in a few minutes.";
    d.block('RECORD_IN_USE', 'attendance', closing.length, busy);
  }
  const preparing = runs.filter((r) => r.get('status') === 'PREPARING' && busySince(r.get('preparingAt'), PREPARING_TIMEOUT_MS));
  if (preparing.length) {
    const why = "Payroll is being prepared from this employee's attendance right now. Try again in a few minutes.";
    busy ??= why;
    d.block('RECORD_IN_USE', 'payroll', preparing.length, why);
  }

  d.remove('employee', [snap.ref]);
  d.removeFound('history', history, MAX_LINKED).removeFound('privateDetails', privates, MAX_LINKED).removeFound('documents', documents, MAX_LINKED);
  LINKED.forEach((name, i) => d.removeFound(name, linked[i], MAX_LINKED));
  if (kioskPin.exists) d.remove('kioskPin', [kioskPin.ref]);
  d.removeFound('joiningLinks', joiningLinks, MAX_LINKED);
  joiningFiles.forEach((files) => d.removeFound('joiningFiles', files, MAX_LINKED));
  const sealed = joiningLinks.docs.map((l) => db.doc(`${l.ref.path}/private/values`));
  if (sealed.length) d.remove('joiningValues', sealed);
  // The ID's index entry, unless it names someone else (a code moved to another record keeps its entry).
  const owner = codeEntry.get('employeeDocId') as string | null | undefined;
  if (codeEntry.exists && (owner === employeeId || (!owner && uid !== null && codeEntry.get('uid') === uid))) d.remove('employeeId', [codeEntry.ref]);
  // A revoked sign-in keeps its employee ID for when roles come back (organization/staff.ts): that ID is gone now.
  if (membership?.exists && membership.get('status') !== 'ACTIVE' && membership.get('employeeId') === code) {
    d.update('signInLink', membership.ref, { employeeId: null });
  }
  // The asset register keeps what happened to each asset; its entries only stop pointing at the record.
  for (const e of assetEvents.docs) d.update('assetHistory', e.ref, { employeeId: null });
  if (payslips.size >= MAX_LINKED || finalizing.size >= MAX_LINKED || assetEvents.size >= MAX_LINKED) d.tooMany();
  // A run not yet submitted that was worked out from their attendance no longer matches it: it is marked out of date
  // with its version moved on, so one still being prepared (stalled, then finishing late) comes out out of date too.
  for (const run of runs) {
    if (run.exists && !LOCKED.includes(run.get('status') as string)) d.update('payrollRuns', run.ref, { stale: true, version: FieldValue.increment(1) });
  }

  // Their files: the photo and every document's file, then their folders for anything an upload left unrecorded.
  d.file(snap.get('photoPath'));
  for (const doc of documents.docs) d.file(doc.get('storagePath'));
  for (const scan of linked[LINKED.indexOf('kioskScans')].docs) d.file(scan.get('photo.path'));
  d.folder(`hr/${orgId}/${employeeId}/`).folder(`employee-photos/${orgId}/${employeeId}/`);
  for (const l of joiningLinks.docs) d.folder(`joining/${orgId}/${l.id}/`);

  // The ID comes back only if it was the last one issued for its branch (or head office).
  const created = snap.get('createdAt') as FirebaseFirestore.Timestamp | undefined;
  if (created && place.exists) {
    const { pattern, values } = employeeNumbering(branchId ? place : null, branchId ? null : place);
    d.numberCounter(await planCounterRollback(tx, { kind: 'employee', pattern, values, base: `orgs/${orgId}/counters`, at: created.toDate(), code }));
  }
  return { d, busy };
}

/** What may go with a draft made by Hiring's Make offer: the record, its history, its employee ID, and its offer letters. */
const OFFER_ONLY = new Set(['employee', 'history', 'employeeId', 'offerLetters', 'documents']);

/**
 * A candidate rejected after Make offer (hiring/applications.ts `move`, 2026-12-20): their DRAFT employee record goes
 * in the same change, as a delete would take it, while nothing else hangs off it yet: no attendance, leave, salary or
 * payroll, no sign-in with roles, no private details or documents of their own, and no letter but the offer (whose PDF
 * is one of the record's documents). Otherwise it stays, and `keep` says in plain words why and what to do instead;
 * while attendance or payroll is being worked out at that moment, the whole rejection is refused to be tried again.
 * Reads only; `write` is the write phase (with the files to delete after the commit).
 */
export async function planDraftRemoval(tx: Transaction, actor: Actor, orgId: string, employeeId: string): Promise<{ write: () => RecordDeleted & { code: string } } | { keep: string }> {
  const snap = await tx.get(employeesCol(orgId).doc(employeeId));
  if (!snap.exists) return { keep: '' };
  const name = (snap.get('fullName') as string | undefined) ?? 'This candidate';
  const keep = (why: string) => ({ keep: `${name}'s employee record stays: ${why} If it is not wanted, a Super Admin deletes it from their profile ("added by mistake").` });
  if (snap.get('status') !== 'DRAFT' || snap.get('source') !== 'HIRING') return keep('it is no longer a draft made by the offer.');
  // Removing an employee record is HR's: those who add people at the branch, as Make offer needed.
  if (!(await canFor(actor, 'employees.add', orgId, (snap.get('branchId') as string | null) ?? null, tx))) return keep('you may not remove employee records at this branch.');
  const { d, busy } = await readEmployeeDelete(tx, orgId, snap);
  // Something that passes in a few minutes refuses the rejection itself, so HR tries it again and the draft goes as
  // usual, rather than keeping a record a Super Admin would have to delete.
  if (busy) throw errors.conflict('RECORD_IN_USE', `${name}'s draft employee record can't be removed just now, so nothing was changed. ${busy}`);
  const letters = await tx.get(db.collection(`orgs/${orgId}/offerLetters`).where('employeeId', '==', employeeId).limit(MAX_LINKED));
  const plan = d.plan();
  const letterDocs = new Set(letters.docs.map((l) => l.get('documentId') as string | null).filter((x): x is string => !!x));
  const documents = await tx.get(db.collection(`${snap.ref.path}/documents`).limit(MAX_LINKED));
  if (plan.blockers.length) return keep(plan.blockers[0].message);
  if (letters.docs.some((l) => ((l.get('kind') as string | undefined) ?? 'OFFER') !== 'OFFER')) return keep('a letter other than the offer was made for them.');
  if (documents.docs.some((doc) => !letterDocs.has(doc.id))) return keep('documents were added to it.');
  const other = plan.removes.find((r) => !OFFER_ONLY.has(r.key));
  if (other) return keep('other records hang off it already (attendance, leave, pay or their own details).');
  return { write: () => ({ ...d.write(tx, plan.number), code: plan.number }) };
}

const target = { orgId: id, employeeId: id };

/** What deleting an employee would remove, or why it can't be deleted. Changes nothing. */
export const deletePlan = query('employees-deletePlan', z.strictObject(target), async ({ actor, input }): Promise<DeletePlan> => {
  return db.runTransaction(async (tx) => (await planEmployeeDelete(tx, actor, input.orgId, input.employeeId)).plan(), { readOnly: true });
});

/** Deletes an employee added by mistake, with everything kept about them; their files go after the commit. */
export const deleteEmployee = command(
  'employees-delete',
  z.strictObject({ ...target, ...deleteConfirm }),
  async ({ actor, input, requestId }, tx): Promise<RecordDeleted & { employeeId: string }> => {
    const d = await planEmployeeDelete(tx, actor, input.orgId, input.employeeId);
    const plan = d.plan();
    const done = d.write(tx, input.confirm);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'employee.delete',
      entityType: 'employee',
      entityId: input.employeeId,
      branchId: plan.branchId,
      reason: input.reason,
      before: { code: plan.number, fullName: plan.name, removed: Object.fromEntries(plan.removes.map((r) => [r.key, r.count])), files: plan.files.length },
      after: { deleted: true, numberReused: plan.numberReused },
    });
    return { ...done, employeeId: input.employeeId };
  },
  // After the commit (D24): their stored files; one already gone is no error, so a retry changes nothing.
  async (result) => removeRecordFiles(result),
);
