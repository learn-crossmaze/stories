/**
 * The attendance register (docs/HRMS.md §8, "Register"; docs/DECISIONS.md D59): one row per person, one cell per day
 * of the month, worked out from the day records as finalizing would (a past day with nothing recorded is a holiday,
 * a weekly off or absent; a check-out never made counts as a half day), with each person's totals and a look at their
 * absences. Kept free of Firestore so it can be unit tested.
 */
import { type DayStatus, weekdayOf } from './attendanceRules.js';

/**
 * A day's letter: P present, H half day, A absent, L on leave, WO weekly off, HO holiday, IN checked in and not out
 * yet (today), NONE nothing yet today, '' a day still to come, '-' not employed that day.
 */
export type RegisterCode = 'P' | 'H' | 'A' | 'L' | 'WO' | 'HO' | 'IN' | 'NONE' | '' | '-';

export interface RegisterCell {
  c: RegisterCode;
  /** Came late. */
  late?: true;
  /** Never checked out (counts as a half day). */
  missed?: true;
  /** Nothing was recorded: the day counts as absent (or the holiday or weekly off it was). */
  none?: true;
  /** Half the day on leave. */
  halfLeave?: true;
  /** Worked in the field (F) or at another branch (B) that day. */
  field?: 'F' | 'B';
  /** Changed by hand: a manager's change or an approved correction. */
  edited?: true;
  /** A weekly off or holiday counted as leave by the sandwich rule. */
  sandwich?: true;
  /** Approved short leave that day, in minutes. */
  short?: number;
  /** A late mark that took half a day (once finalized): which late mark of the month it was, and how many are allowed. */
  penalty?: { n: number; allowed: number };
  /** A half working day at the branch (its calendar). */
  halfWorking?: true;
  /** The branch's own calendar made the day a working day (it would have been off). */
  madeWorking?: true;
}

/** What a day's record holds that the register needs. */
export interface DayRecord {
  status: DayStatus;
  late?: boolean;
  missedCheckout?: boolean;
  checkOut?: unknown;
  leave?: { half: boolean; paid: boolean; sandwich?: boolean } | null;
  leaveDays?: number;
  payable?: number;
  source?: string;
  fieldDay?: { kind: 'FIELD' | 'BRANCH' } | null;
  shortLeave?: { minutes: number } | null;
  halfWorkingDay?: boolean;
  latePenalty?: number | null;
  lateMark?: { n: number; allowed: number } | null;
}

export interface RegisterTotals {
  present: number;
  halfDays: number;
  absent: number;
  leaveDays: number;
  weeklyOffs: number;
  holidays: number;
  lateDays: number;
  /** Half days taken for late marks beyond the allowance (once finalized). */
  latePenaltyDays: number;
  missedCheckouts: number;
  /** Days paid for so far: present, half days ÷ 2, weekly offs, holidays and paid leave, less late penalties. */
  payableDays: number;
}

export interface AbsenceLook {
  /** Absences on a Monday or a Friday (a long weekend). */
  mondaysFridays: number;
  /** Absences the day before or after a holiday or a day of leave (a longer break). */
  nextToBreaks: number;
  /** Worth a look: two or more of either. */
  flagged: boolean;
}

const PAYABLE: Record<RegisterCode, number> = { P: 1, H: 0.5, A: 0, L: 0, WO: 1, HO: 1, IN: 0, NONE: 0, '': 0, '-': 0 };

/** The cell of a day from its record (if any) and what the day was. */
export function cellOf(
  day: string,
  today: string,
  rec: DayRecord | undefined,
  employed: boolean,
  offDay: { holiday: boolean; weeklyOff: boolean; halfDay?: boolean; madeWorking?: boolean },
): RegisterCell {
  if (!employed) return { c: '-' };
  if (day > today) return { c: '' };
  const field = rec?.fieldDay ? { field: rec.fieldDay.kind === 'FIELD' ? ('F' as const) : ('B' as const) } : {};
  const edited = rec && ['ADJUSTED', 'CORRECTION'].includes(rec.source ?? '') ? { edited: true as const } : {};
  const calendar = { ...(offDay.halfDay || rec?.halfWorkingDay ? { halfWorking: true as const } : {}), ...(offDay.madeWorking ? { madeWorking: true as const } : {}) };
  if (!rec) {
    if (offDay.holiday) return { c: 'HO' };
    if (offDay.weeklyOff) return { c: 'WO' };
    return day === today ? { c: 'NONE', ...calendar } : { c: 'A', none: true, ...calendar };
  }
  const late = rec.late ? { late: true as const } : {};
  const halfLeave = rec.leave?.half ? { halfLeave: true as const } : {};
  const rules = {
    ...(rec.leave?.sandwich ? { sandwich: true as const } : {}),
    ...(rec.shortLeave ? { short: rec.shortLeave.minutes } : {}),
    ...(rec.latePenalty && rec.lateMark ? { penalty: rec.lateMark } : {}),
    ...calendar,
  };
  // Checked in and never out: today it is still going; a past day counts as a half day, as finalizing makes it.
  if (rec.status === 'IN_PROGRESS') return day === today ? { c: 'IN', ...late, ...field, ...rules } : { c: 'H', missed: true, ...late, ...field, ...edited, ...rules };
  const code: Record<Exclude<DayStatus, 'IN_PROGRESS'>, RegisterCode> = { PRESENT: 'P', HALF_DAY: 'H', ABSENT: 'A', ON_LEAVE: 'L', WEEKLY_OFF: 'WO', HOLIDAY: 'HO' };
  return { c: code[rec.status], ...late, ...(rec.missedCheckout ? { missed: true as const } : {}), ...halfLeave, ...field, ...edited, ...rules };
}

/** A person's totals from their cells (and the records' own leave and pay where they have them). */
export function totalsOf(cells: readonly RegisterCell[], recs: readonly (DayRecord | undefined)[]): RegisterTotals {
  const t: RegisterTotals = { present: 0, halfDays: 0, absent: 0, leaveDays: 0, weeklyOffs: 0, holidays: 0, lateDays: 0, latePenaltyDays: 0, missedCheckouts: 0, payableDays: 0 };
  cells.forEach((cell, i) => {
    const rec = recs[i];
    if (cell.c === 'P') t.present += 1;
    if (cell.c === 'H') t.halfDays += 1;
    if (cell.c === 'A') t.absent += 1;
    if (cell.c === 'WO') t.weeklyOffs += 1;
    if (cell.c === 'HO') t.holidays += 1;
    if (cell.late) t.lateDays += 1;
    if (cell.missed) t.missedCheckouts += 1;
    t.latePenaltyDays += rec?.latePenalty ?? 0;
    t.leaveDays += rec?.leaveDays ?? (cell.c === 'L' ? 1 : 0);
    // A finished day's own pay (it knows its leave); a half day never checked out pays half, as finalizing makes it.
    // A half working day pays its other half whatever happened (a day with no record: absent, so that half).
    t.payableDays += cell.missed
      ? 0.5 + (rec?.leave?.paid && rec.leave.half ? 0.5 : 0)
      : rec && rec.status !== 'IN_PROGRESS' && typeof rec.payable === 'number'
        ? rec.payable
        : PAYABLE[cell.c] + (cell.halfWorking && cell.c === 'A' ? 0.5 : 0);
  });
  return t;
}

/**
 * A look at a person's absences: on Mondays and Fridays, and next to a holiday or leave. Days just outside the month
 * are not known here, so the first and last day of the month are compared with their neighbours inside it only.
 */
export function absenceLook(days: readonly string[], cells: readonly RegisterCell[]): AbsenceLook {
  let mondaysFridays = 0;
  let nextToBreaks = 0;
  const isBreak = (i: number) => i >= 0 && i < cells.length && (cells[i].c === 'HO' || cells[i].c === 'L' || !!cells[i].halfLeave);
  cells.forEach((cell, i) => {
    if (cell.c !== 'A') return;
    const wd = weekdayOf(days[i]);
    if (wd === 'MON' || wd === 'FRI') mondaysFridays += 1;
    if (isBreak(i - 1) || isBreak(i + 1)) nextToBreaks += 1;
  });
  return { mondaysFridays, nextToBreaks, flagged: mondaysFridays >= 2 || nextToBreaks >= 2 };
}
