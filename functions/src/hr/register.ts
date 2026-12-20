import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import { query } from '../core/callable.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { lockRef, isClosed } from './attendance.js';
import { businessDate, datesOfMonth, weekdayOf } from './attendanceRules.js';
import { holidayApplies, month } from './common.js';
import { employeesCol, requireFor } from './model.js';
import { dayKind, isWeeklyOff } from './policyRules.js';
import { calendarKindOf, policyBook, weekOf } from './policyStore.js';
import { absenceLook, cellOf, type DayRecord, totalsOf } from './registerRules.js';

/**
 * The attendance register (docs/HRMS.md §8, "Register"; docs/DECISIONS.md D59): a branch's month (head office's with
 * `branchId: null`), people by days, read from the day records, summaries, holidays, field days and exceptions of
 * that branch and month (equality queries only, so no index of its own), for those who see the branch's attendance.
 * Changes nothing. The people are those at the branch employed at some point in the month, and anyone with days
 * recorded there that month (someone who moved away keeps their days here).
 */
export const register = query('attendance-register', z.strictObject({ orgId: id, branchId: id.nullable(), month }), async ({ actor, input }) => {
  const { orgId, branchId } = input;
  await requireFor(actor, 'attendance.view', orgId, branchId);
  const days = datesOfMonth(input.month);
  const [first, last] = [days[0], days.at(-1)!];
  const byBranchMonth = (name: string) => db.collection(`orgs/${orgId}/${name}`).where('branchId', '==', branchId).where('month', '==', input.month);
  const [staff, records, summaries, holidays, branch, fieldDays, exceptions, lock, book, calendar] = await Promise.all([
    employeesCol(orgId).where('branchId', '==', branchId).limit(1000).get(),
    byBranchMonth('attendance').limit(20_000).get(),
    byBranchMonth('attendanceSummaries').limit(1000).get(),
    db.collection(`orgs/${orgId}/holidays`).where('date', '>=', first).where('date', '<=', last).get(),
    branchId ? db.doc(`orgs/${orgId}/branches/${branchId}`).get() : null,
    byBranchMonth('fieldDays').limit(5000).get(),
    byBranchMonth('attendanceExceptions').limit(1000).get(),
    lockRef(orgId, input.month, branchId).get(),
    policyBook(orgId),
    branchId ? byBranchMonth('branchCalendar').get() : null,
  ]);
  const employedIn = (e: DocumentSnapshot) => {
    if (e.get('status') === 'DRAFT') return false;
    const joined = (e.get('joiningDate') as string | null) ?? null;
    const exit = (e.get('exitDate') as string | null) ?? null;
    return !(joined && joined > last) && !(exit && exit < first) && (e.get('status') !== 'OFFBOARDED' || !!exit);
  };
  const recordsOf = new Map<string, Map<string, DayRecord>>();
  for (const r of records.docs) {
    const e = r.get('employeeId') as string;
    if (!recordsOf.has(e)) recordsOf.set(e, new Map());
    recordsOf.get(e)!.set(r.get('date') as string, r.data() as DayRecord);
  }
  // People who moved away keep their days here: their records name them.
  const here = new Map<string, DocumentSnapshot>(staff.docs.filter(employedIn).map((e) => [e.id, e]));
  const away = [...recordsOf.keys()].filter((e) => !here.has(e));
  if (away.length) for (const e of await db.getAll(...away.map((x) => employeesCol(orgId).doc(x)))) if (e.exists) here.set(e.id, e);

  const holidayOn = new Map(holidays.docs.filter((h) => holidayApplies(h.get('branchIds') as string[] | undefined, branchId)).map((h) => [h.id, h.get('name') as string]));
  // The branch's own calendar: holidays, working days and half days it asked for (D61).
  const calendarOn = new Map((calendar?.docs ?? []).map((c) => [c.get('date') as string, { kind: calendarKindOf(c), reason: (c.get('reason') as string) ?? '' }]));
  const summaryOf = new Map(summaries.docs.map((s) => [s.get('employeeId') as string, s]));
  const fieldOf = new Map<string, number>();
  for (const f of fieldDays.docs) fieldOf.set(f.get('employeeId') as string, (fieldOf.get(f.get('employeeId') as string) ?? 0) + 1);
  const exceptionsOf = new Map<string, number>();
  for (const x of exceptions.docs) exceptionsOf.set(x.get('employeeId') as string, (exceptionsOf.get(x.get('employeeId') as string) ?? 0) + 1);
  const today = businessDate(Date.now());

  const people = [...here.values()]
    .map((e) => {
      const joined = (e.get('joiningDate') as string | null) ?? null;
      const exit = (e.get('exitDate') as string | null) ?? null;
      const policy = book.of(e);
      const week = weekOf(e, policy.rulesIn(input.month), branch);
      const recs = days.map((d) => recordsOf.get(e.id)?.get(d));
      const cells = days.map((d, i) => {
        const off = isWeeklyOff(week, d);
        const kind = dayKind(off, holidayOn.has(d), calendarOn.get(d)?.kind ?? null);
        return cellOf(d, today, recs[i], !((joined && d < joined) || (exit && d > exit)), { ...kind, madeWorking: (off || holidayOn.has(d)) && !kind.weeklyOff && !kind.holiday });
      });
      const summary = summaryOf.get(e.id);
      return {
        employeeId: e.id,
        name: (e.get('fullName') as string) ?? '',
        code: (e.get('code') as string) ?? '',
        designation: (e.get('designationName') as string | null) ?? null,
        policyId: policy.idIn(input.month),
        movedAway: e.get('branchId') !== branchId,
        cells,
        totals: totalsOf(cells, recs),
        look: absenceLook(days, cells),
        fieldDays: fieldOf.get(e.id) ?? 0,
        exceptions: exceptionsOf.get(e.id) ?? 0,
        summary: summary ? { payableDays: summary.get('payableDays') as number, stale: summary.get('stale') === true } : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    month: input.month,
    branchId,
    today,
    finalized: isClosed(lock),
    days: days.map((d) => ({ date: d, weekday: weekdayOf(d), holiday: holidayOn.get(d) ?? null, branchDay: calendarOn.get(d) ?? null })),
    people,
  };
});
