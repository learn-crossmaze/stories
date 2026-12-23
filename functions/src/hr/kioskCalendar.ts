// When a branch's kiosks sleep (docs/HRMS.md §8, "Check-in kiosk"): the branch's calendar ahead, read for the kiosk
// page (kioskPublic.ts), the Devices page's list (kiosk.ts) and the quiet-kiosk alerts (kioskWatch.ts).
import { db } from '../core/firebase.js';
import { remember } from '../core/readCache.js';
import type { Weekday } from './attendanceRules.js';
import { holidayApplies } from './common.js';
import { type BranchHours, type DayOpen, sleepNow, type SleepMode, type SleepNow } from './kioskRules.js';
import { calendarCol, calendarKindOf } from './policyStore.js';

/** Holidays are looked up this far ahead (for when the kiosk wakes next), and remembered this long per instance. */
const HOLIDAY_DAYS = 15;
const HOLIDAYS_MS = 10 * 60_000;

/**
 * The branch's days off and extra days from today for two weeks, remembered a while per instance (every kiosk asks
 * every few minutes): the organization's holidays there, as the branch's own calendar changes them (D61).
 */
export async function calendarAhead(orgId: string, branchId: string, today: string): Promise<(day: string) => DayOpen> {
  const last = new Date(Date.parse(`${today}T12:00:00Z`) + HOLIDAY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const [holidays, own] = await Promise.all([
    remember(
      `kiosk-holidays:${orgId}:${today}`,
      async () => {
        const snap = await db.collection(`orgs/${orgId}/holidays`).where('date', '>=', today).where('date', '<=', last).get();
        return snap.docs.map((h) => ({ date: h.id, branchIds: (h.get('branchIds') as string[] | undefined) ?? [] }));
      },
      HOLIDAYS_MS,
    ),
    remember(
      `kiosk-calendar:${orgId}:${branchId}:${today}`,
      async () => {
        const snap = await calendarCol(orgId).where('branchId', '==', branchId).where('date', '>=', today).where('date', '<=', last).get();
        return snap.docs.map((c) => ({ date: c.get('date') as string, kind: calendarKindOf(c) }));
      },
      HOLIDAYS_MS,
    ),
  ]);
  const closed = new Set(holidays.filter((h) => holidayApplies(h.branchIds, branchId)).map((h) => h.date));
  const changed = new Map(own.map((c) => [c.date, c.kind]));
  return (d) => {
    const kind = changed.get(d);
    if (kind === 'HOLIDAY') return 'CLOSED';
    if (kind === 'WORKING_DAY' || kind === 'HALF_DAY') return 'OPEN';
    return closed.has(d) ? 'CLOSED' : null;
  };
}

/** A branch's opening hours and weekly days off, from its document. */
export const branchHours = (branch: FirebaseFirestore.DocumentSnapshot): BranchHours => ({
  operatingHours: (branch.get('operatingHours') as { day: Weekday; open: string; close: string }[] | undefined) ?? [],
  weeklyOffs: (branch.get('weeklyOffs') as Weekday[] | undefined) ?? [],
});

/** Whether a kiosk of this branch sleeps now (its own mode), and until when. */
export async function kioskSleep(orgId: string, branch: FirebaseFirestore.DocumentSnapshot, mode: SleepMode, now: number, today: string): Promise<SleepNow> {
  return sleepNow(mode, branchHours(branch), now, await calendarAhead(orgId, branch.id, today));
}
