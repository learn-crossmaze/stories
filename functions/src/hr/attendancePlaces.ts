import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { rulesAt } from './attendanceLimits.js';
import { businessDate, monthOf } from './attendanceRules.js';
import { areaOf, type CheckInArea, distanceText, judgeArea, MAX_RADIUS_M, MIN_RADIUS_M, outsideMessage, type Position } from './checkInArea.js';
import { auditCtx, date, WORKING } from './common.js';
import { loadEmployee, requireFor } from './model.js';

/**
 * Where staff check in (docs/HRMS.md §8; docs/DECISIONS.md D56). A branch may have a check-in area (a point and a
 * radius, `checkInArea` on the branch, set by a manager standing at the branch or typed in); where the organization's
 * or the branch's setting asks for it, a phone checks in and out only inside it, allowing for how sure the phone is of
 * where it is (checkInArea.ts). A manager may mark someone as working at another branch or in the field on given days
 * (orgs/{o}/fieldDays/{employeeId}_{date}): at another branch, they check in inside that branch's area; in the field,
 * anywhere. What allowed a punch is kept on the day (`inPlace`, `outPlace`, `fieldDay`), never the phone's position.
 */

export const fieldDayRef = (orgId: string, employeeId: string, day: string) => db.doc(`orgs/${orgId}/fieldDays/${employeeId}_${day}`);

/** How a punch was allowed, as kept on the day. */
export type PlaceHow = 'AREA' | 'FIELD' | 'OTHER_BRANCH' | 'NOT_CHECKED' | 'DESK' | 'KIOSK';

export interface PlaceNote {
  how: PlaceHow;
  /** The branch whose area (or kiosk) it was. */
  branchId: string | null;
  distanceM?: number;
  accuracyM?: number;
  kioskId?: string;
  /** A kiosk card scan's record (orgs/{o}/kioskScans/{id}): its photo, while kept, is read through it. */
  scanId?: string;
  /** A kiosk scan sent once the internet was back: recorded at the time the card was scanned. */
  offline?: true;
}

/** A field day as kept on the day's attendance record. */
export interface FieldDayNote {
  kind: 'FIELD' | 'BRANCH';
  branchId: string | null;
  branchName: string | null;
}

export const fieldDayOf = (snap: DocumentSnapshot | undefined): FieldDayNote | null =>
  snap?.exists
    ? { kind: snap.get('kind') as FieldDayNote['kind'], branchId: (snap.get('atBranchId') as string | null) ?? null, branchName: (snap.get('atBranchName') as string | null) ?? null }
    : null;

export const position = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100_000),
});

/**
 * Checks a person's own punch on their phone against where they are (reads only; throws OUTSIDE_AREA or
 * LOCATION_NEEDED). Nothing is checked where the rule is off at the person's branch, or where the branch they
 * work at that day has no area.
 */
export async function placeForPunch(
  tx: Transaction,
  orgId: string,
  employee: DocumentSnapshot,
  day: string,
  where: Position | null | undefined,
  punch: 'IN' | 'OUT',
): Promise<{ place: PlaceNote; fieldDay: FieldDayNote | null }> {
  const home = (employee.get('branchId') as string | null) ?? null;
  const [rules, field] = await Promise.all([rulesAt(tx, orgId, home), tx.get(fieldDayRef(orgId, employee.id, day))]);
  const fieldDay = fieldDayOf(field);
  if (fieldDay?.kind === 'FIELD') return { place: { how: 'FIELD', branchId: null }, fieldDay };
  const at = fieldDay?.kind === 'BRANCH' ? fieldDay.branchId : home;
  if (!rules.checkInArea || !at) return { place: { how: 'NOT_CHECKED', branchId: at }, fieldDay };
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${at}`));
  const area = branchArea(rules, branch);
  if (!area) return { place: { how: 'NOT_CHECKED', branchId: at }, fieldDay };
  if (!where) {
    throw errors.conflict('LOCATION_NEEDED', `Let StoryMaze use this phone's location: checking ${punch === 'IN' ? 'in' : 'out'} works only at ${branch.get('name') as string}.`);
  }
  const verdict = judgeArea(area, where);
  if (!verdict.inside) throw errors.conflict('OUTSIDE_AREA', outsideMessage(branch.get('name') as string, verdict, area.radiusM, where.accuracy, punch));
  return { place: { how: at === home ? 'AREA' : 'OTHER_BRANCH', branchId: at, distanceM: verdict.distanceM, accuracyM: Math.round(where.accuracy) }, fieldDay };
}

/** Whether a branch checks where staff check in: its rule (organization's, or the branch's own) is on and it has an area. */
export function branchArea(rules: { checkInArea: boolean }, branch: DocumentSnapshot): CheckInArea | null {
  return rules.checkInArea ? areaOf(branch.get('checkInArea')) : null;
}

/**
 * Checks that a kiosk is at its branch (reads only), as a phone's own punch is checked: where the branch checks
 * where staff check in, the kiosk's device sends its position when it is set up (`SETUP`) and with every punch
 * (`PUNCH`), and is refused outside the area (OUTSIDE_AREA when set up, KIOSK_AWAY at a punch). Null when nothing is
 * checked; else how far it was, kept on the day.
 */
export async function kioskAtBranch(
  tx: Transaction,
  orgId: string,
  branch: DocumentSnapshot,
  where: Position | null | undefined,
  when: 'SETUP' | 'PUNCH',
): Promise<{ distanceM: number; accuracyM: number } | null> {
  const area = branchArea(await rulesAt(tx, orgId, branch.id), branch);
  if (!area) return null;
  const name = (branch.get('name') as string | undefined) ?? 'the branch';
  if (!where) {
    throw errors.conflict(
      'LOCATION_NEEDED',
      when === 'SETUP'
        ? `Let StoryMaze use this device's location: a kiosk for ${name} is set up at the branch.`
        : `This kiosk can't tell where it is. Let this page use the device's location, or ask a manager.`,
    );
  }
  const verdict = judgeArea(area, where);
  if (!verdict.inside) {
    const away = `This device is about ${distanceText(verdict.distanceM)} from ${name}; a kiosk works within ${distanceText(area.radiusM)} of the branch.`;
    if (when === 'SETUP') throw errors.conflict('OUTSIDE_AREA', `${away} Set it up at the branch.`);
    throw errors.conflict('KIOSK_AWAY', `${away} Check in on your phone, and ask a manager to check where the kiosk is.`);
  }
  return { distanceM: verdict.distanceM, accuracyM: Math.round(where.accuracy) };
}

/** The field day on a day, for a punch made where nothing is checked (at the desk, at a kiosk): kept on the day all the same. */
export async function fieldDayOn(tx: Transaction, orgId: string, employeeId: string, day: string): Promise<FieldDayNote | null> {
  return fieldDayOf(await tx.get(fieldDayRef(orgId, employeeId, day)));
}

const area = z.strictObject({ lat: position.shape.lat, lng: position.shape.lng, radiusM: z.number().int().min(MIN_RADIUS_M).max(MAX_RADIUS_M) });

/** A manager sets (or clears, with null) the branch's check-in area: from where they stand, or typed in. */
export const setCheckInArea = command('attendance-setCheckInArea', z.strictObject({ orgId: id, branchId: id, area: area.nullable() }), async ({ actor, input, requestId }, tx) => {
  await actor.require('attendance.manage', input.orgId, input.branchId, tx);
  const ref = db.doc(`orgs/${input.orgId}/branches/${input.branchId}`);
  const branch = await tx.get(ref);
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
  const before: CheckInArea | null = areaOf(branch.get('checkInArea'));
  tx.update(ref, {
    checkInArea: input.area ? { ...input.area, setBy: actor.uid, setAt: FieldValue.serverTimestamp() } : FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'branch.checkInArea',
    entityType: 'branch',
    entityId: input.branchId,
    branchId: input.branchId,
    before,
    after: input.area,
  });
  return { branchId: input.branchId, area: input.area };
});

/** Field days are set from today up to this far ahead, at most this many at once. */
export const FIELD_DAYS_AHEAD = 90;
export const FIELD_DAYS_AT_ONCE = 31;

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysFrom = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to && out.length <= FIELD_DAYS_AT_ONCE; d = addDays(d, 1)) out.push(d);
  return out;
};

/**
 * A manager marks someone as working at another branch (`kind: BRANCH`, with the branch) or in the field (`FIELD`)
 * from one day to another, today or later. Days already marked are marked again. Never one's own days.
 */
export const setFieldDays = command(
  'attendance-setFieldDays',
  z
    .strictObject({ orgId: id, employeeId: id, from: date, to: date, kind: z.enum(['FIELD', 'BRANCH']), atBranchId: id.nullable().default(null), note: z.string().trim().max(200).default('') })
    .refine((v) => v.to >= v.from, { message: 'The last day must be on or after the first.', path: ['to'] })
    .refine((v) => v.kind === 'FIELD' || !!v.atBranchId, { message: 'Choose the branch they work at.', path: ['atBranchId'] }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    const home = (employee.get('branchId') as string | null) ?? null;
    await requireFor(actor, 'attendance.manage', input.orgId, home, tx);
    if (employee.get('uid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't set your own field days. Ask your manager.");
    if (!WORKING.includes(employee.get('status') as string)) throw errors.conflict('NOT_WORKING', `${employee.get('fullName')} is not currently employed here.`);
    const today = businessDate(Date.now());
    if (input.from < today) throw errors.invalid('Field days start today or later.', 'from');
    if (input.to > addDays(today, FIELD_DAYS_AHEAD)) throw errors.invalid(`Field days can be set up to ${FIELD_DAYS_AHEAD} days ahead.`, 'to');
    const days = daysFrom(input.from, input.to);
    if (days.length > FIELD_DAYS_AT_ONCE) throw errors.invalid(`Set at most ${FIELD_DAYS_AT_ONCE} days at once.`, 'to');
    const kind = input.kind;
    let atBranchName: string | null = null;
    if (kind === 'BRANCH') {
      if (input.atBranchId === home) throw errors.invalid('That is their own branch. Choose another branch, or In the field.', 'atBranchId');
      const at = await tx.get(db.doc(`orgs/${input.orgId}/branches/${input.atBranchId}`));
      if (!at.exists) throw errors.notFound('Branch');
      if (at.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'That branch is archived.');
      atBranchName = at.get('name') as string;
    }
    for (const day of days) {
      tx.set(fieldDayRef(input.orgId, employee.id, day), {
        orgId: input.orgId,
        employeeId: employee.id,
        employeeName: employee.get('fullName'),
        employeeUid: employee.get('uid') ?? null,
        branchId: home,
        date: day,
        month: monthOf(day),
        kind,
        atBranchId: kind === 'BRANCH' ? input.atBranchId : null,
        atBranchName,
        note: input.note || null,
        setBy: actor.uid,
        setByEmail: actor.email,
        setAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'attendance.fieldDays',
      entityType: 'employee',
      entityId: employee.id,
      branchId: home,
      after: { from: input.from, to: input.to, kind, atBranchId: kind === 'BRANCH' ? input.atBranchId : null, note: input.note || null },
    });
    return { employeeId: employee.id, days: days.length };
  },
);

/** Takes back a field day that has not happened yet (one that has stays, as it was). */
export const removeFieldDay = command('attendance-removeFieldDay', z.strictObject({ orgId: id, employeeId: id, date }), async ({ actor, input, requestId }, tx) => {
  const employee = await loadEmployee(tx, input.orgId, input.employeeId);
  const home = (employee.get('branchId') as string | null) ?? null;
  await requireFor(actor, 'attendance.manage', input.orgId, home, tx);
  if (employee.get('uid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't change your own field days. Ask your manager.");
  const ref = fieldDayRef(input.orgId, employee.id, input.date);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Field day');
  if (input.date < businessDate(Date.now())) throw errors.conflict('NOT_OPEN', 'This day has passed: its field day stays as it was.');
  tx.delete(ref);
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'attendance.fieldDayRemoved',
    entityType: 'employee',
    entityId: employee.id,
    branchId: home,
    before: { date: input.date, kind: snap.get('kind'), atBranchId: snap.get('atBranchId') ?? null },
  });
  return { employeeId: employee.id, date: input.date };
});
