/**
 * Attendance arithmetic (docs/HRMS.md §8), kept free of Firestore so it can be
 * unit tested. All times are India time: a business date is 'YYYY-MM-DD' and a
 * shift time is 'HH:MM' on that date.
 */
import { dateKeyIST } from '../core/time.js';

export type Weekday = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
export const WEEKDAYS: Weekday[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export type DayStatus = 'PRESENT' | 'HALF_DAY' | 'ABSENT' | 'WEEKLY_OFF' | 'HOLIDAY' | 'ON_LEAVE' | 'IN_PROGRESS';

/** Approved leave on a day: all of it, or half (the other half is worked or absent). */
export interface DayLeave {
  paid: boolean;
  half: boolean;
  typeId: string;
  /** A weekly off or holiday counted as leave by the sandwich rule (docs/HRMS.md §9). */
  sandwich?: boolean;
}

/** Approved short leave on a day: away for up to a few hours with permission (docs/HRMS.md §9). */
export interface DayShortLeave {
  minutes: number;
  from: string; // 'HH:MM'
}

export interface ShiftRules {
  start: string; // 'HH:MM'
  end: string; // 'HH:MM'; earlier than start = ends the next day
  breakMinutes: number;
  /** Minutes after the start that still count as on time. */
  graceMinutes: number;
  /** Least worked minutes for a half day and a full day. */
  halfDayMinutes: number;
  fullDayMinutes: number;
}

/** Used when an employee has no shift: no lateness, 8 hours for a full day. */
export const DEFAULT_RULES: ShiftRules = { start: '09:00', end: '17:00', breakMinutes: 0, graceMinutes: 0, halfDayMinutes: 240, fullDayMinutes: 480 };

/** Instant of 'HH:MM' India time on a business date. */
export const atIST = (date: string, time: string) => Date.parse(`${date}T${time}:00+05:30`);

export const weekdayOf = (date: string): Weekday => WEEKDAYS[new Date(`${date}T12:00:00+05:30`).getUTCDay()];

export const monthOf = (date: string) => date.slice(0, 7);

/** Every business date of a month ('YYYY-MM'). */
export function datesOfMonth(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

/** The business date (India) of an instant (core/time.ts dateKeyIST). */
export const businessDate = (ms: number) => dateKeyIST(new Date(ms));

export interface DayResult {
  status: DayStatus;
  /** Days paid for (0, 0.5 or 1). */
  payable: number;
  /** Leave taken that day (0, 0.5 or 1), and whether it was paid. */
  leaveDays: number;
  paidLeave: boolean;
  workedMinutes: number;
  lateMinutes: number;
  late: boolean;
  earlyExit: boolean;
  missedCheckout: boolean;
  /** Half a day's pay taken for a late mark beyond the policy's allowance (set when the month is finalized). */
  latePenalty?: number;
}

/**
 * Evaluates one day. Punches (epoch ms) take precedence: someone who works on
 * a weekly off or holiday is present. Without punches the day is a holiday,
 * a weekly off, or absent. `closing` treats a missing check-out as final (month
 * finalization): the day counts as a half day and is flagged.
 *
 * A half working day (the branch's calendar, `halfWorkingDay`): half the day's minutes make a full day, and the other
 * half is paid as a holiday, so every day there pays half a day more, up to one; a full day of leave on it counts half
 * a day. Approved short leave (`shortLeave`): its minutes count as worked, and it excuses coming late or leaving
 * early only as far as its window reaches (excusedBy).
 */
export function evaluateDay(input: {
  date: string;
  rules: ShiftRules;
  checkIn: number | null;
  checkOut: number | null;
  weeklyOff: boolean;
  holiday: boolean;
  closing?: boolean;
  leave?: DayLeave | null;
  halfWorkingDay?: boolean;
  shortLeave?: DayShortLeave | null;
}): DayResult {
  if (input.halfWorkingDay && !input.weeklyOff && !input.holiday) return halfWorking(input);
  const work = evaluateWork(input);
  const leave = input.leave ?? null;
  if (!leave) return work;
  const leaveDays = leave.half ? 0.5 : 1;
  const paidPart = leave.paid ? leaveDays : 0;
  if (!leave.half) {
    // A full day of leave; punches that day don't change it (cancel the leave instead).
    return { ...work, status: 'ON_LEAVE', payable: paidPart, leaveDays, paidLeave: leave.paid };
  }
  // Half a day of leave: the other half counts if at least half a day was worked.
  const worked = work.status === 'PRESENT' || work.status === 'HALF_DAY' ? 0.5 : 0;
  const status: DayStatus = work.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : worked ? 'HALF_DAY' : 'ON_LEAVE';
  return { ...work, status, payable: worked + paidPart, leaveDays, paidLeave: leave.paid };
}

/** 'HH:MM' plus minutes, on a 24-hour clock. */
const clockPlus = (hm: string, minutes: number) => {
  const t = (Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) + minutes) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

/** A half working day (see evaluateDay). */
function halfWorking(input: Parameters<typeof evaluateDay>[0]): DayResult {
  const r = input.rules;
  const rules: ShiftRules = { ...r, fullDayMinutes: r.halfDayMinutes, end: clockPlus(r.start, r.halfDayMinutes + r.breakMinutes) };
  const work = evaluateWork({ ...input, rules });
  const leave = input.leave ?? null;
  if (leave && !leave.half) return { ...work, status: 'ON_LEAVE', payable: 0.5 + (leave.paid ? 0.5 : 0), leaveDays: 0.5, paidLeave: leave.paid };
  return { ...work, payable: work.status === 'IN_PROGRESS' ? 0 : Math.min(1, work.payable + 0.5) };
}

const PAYABLE: Record<DayStatus, number> = { PRESENT: 1, HALF_DAY: 0.5, ABSENT: 0, WEEKLY_OFF: 1, HOLIDAY: 1, ON_LEAVE: 0, IN_PROGRESS: 0 };

function evaluateWork(input: {
  date: string;
  rules: ShiftRules;
  checkIn: number | null;
  checkOut: number | null;
  weeklyOff: boolean;
  holiday: boolean;
  closing?: boolean;
  shortLeave?: DayShortLeave | null;
}): DayResult {
  const { date, rules, checkIn, checkOut } = input;
  const none = { workedMinutes: 0, lateMinutes: 0, late: false, earlyExit: false, missedCheckout: false, leaveDays: 0, paidLeave: false };
  const done = (status: DayStatus, rest: Partial<DayResult> = {}): DayResult => ({ ...none, ...rest, status, payable: PAYABLE[status] });
  if (checkIn === null) return done(input.holiday ? 'HOLIDAY' : input.weeklyOff ? 'WEEKLY_OFF' : 'ABSENT');
  const start = atIST(date, rules.start);
  let end = atIST(date, rules.end);
  if (end <= start) end += 86_400_000; // overnight shift
  const lateMinutes = Math.max(0, Math.floor((checkIn - start) / 60_000));
  // Short leave is permission to be away for part of the day: its minutes count as worked, and it excuses only what
  // its window covers (see excusedBy).
  const excused = input.shortLeave ?? null;
  const { arriveBy, leaveFrom } = excusedBy(excused, date, start, end, rules.graceMinutes);
  const late = Math.floor((checkIn - arriveBy) / 60_000) > rules.graceMinutes;
  if (checkOut === null) {
    if (!input.closing) return done('IN_PROGRESS', { lateMinutes, late });
    return done('HALF_DAY', { lateMinutes, late, missedCheckout: true });
  }
  const span = Math.max(0, Math.floor((checkOut - checkIn) / 60_000));
  const workedMinutes = Math.max(0, span - (span > rules.breakMinutes ? rules.breakMinutes : 0));
  const counted = workedMinutes + (excused?.minutes ?? 0);
  const status: DayStatus = counted >= rules.fullDayMinutes ? 'PRESENT' : counted >= rules.halfDayMinutes ? 'HALF_DAY' : 'ABSENT';
  return done(status, { workedMinutes, lateMinutes, late, earlyExit: checkOut < leaveFrom });
}

/**
 * What a short leave excuses: it runs from its `from` time for its minutes. One that starts by the shift's start (with
 * the grace) is for coming late, so arriving counts as late only from its end; one that runs to the shift's end is for
 * leaving early, so leaving from its start is not an early exit. One in the middle of the day excuses neither.
 * Returns the instant lateness is counted from and the earliest leaving that is not an early exit.
 */
function excusedBy(short: DayShortLeave | null, date: string, start: number, end: number, graceMinutes: number): { arriveBy: number; leaveFrom: number } {
  if (!short) return { arriveBy: start, leaveFrom: end };
  let from = atIST(date, short.from);
  // A night shift's short leave after midnight is on the next calendar day.
  if (from < start && from + 86_400_000 <= end) from += 86_400_000;
  const until = from + short.minutes * 60_000;
  return {
    arriveBy: from <= start + graceMinutes * 60_000 ? Math.max(start, until) : start,
    leaveFrom: until >= end ? Math.min(end, from) : end,
  };
}

export interface MonthSummary {
  present: number;
  halfDays: number;
  absent: number;
  weeklyOffs: number;
  holidays: number;
  /** Leave days taken (half days count 0.5), and how many of them were paid. */
  leaveDays: number;
  paidLeaveDays: number;
  lateDays: number;
  /** Half days of pay taken for late marks beyond the policy's allowance. */
  latePenaltyDays: number;
  missedCheckouts: number;
  workedMinutes: number;
  /** Days paid for: present, half days ÷ 2, weekly offs, holidays and paid leave, less late penalties. */
  payableDays: number;
  days: number;
}

export function summarize(days: DayResult[]): MonthSummary {
  const count = (s: DayStatus) => days.filter((d) => d.status === s).length;
  const sum = (f: (d: DayResult) => number) => days.reduce((n, d) => n + f(d), 0);
  return {
    present: count('PRESENT'),
    halfDays: count('HALF_DAY'),
    absent: count('ABSENT'),
    weeklyOffs: count('WEEKLY_OFF'),
    holidays: count('HOLIDAY'),
    leaveDays: sum((d) => d.leaveDays ?? 0),
    paidLeaveDays: sum((d) => (d.paidLeave ? (d.leaveDays ?? 0) : 0)),
    lateDays: days.filter((d) => d.late).length,
    latePenaltyDays: sum((d) => d.latePenalty ?? 0),
    missedCheckouts: days.filter((d) => d.missedCheckout).length,
    workedMinutes: sum((d) => d.workedMinutes),
    payableDays: sum((d) => d.payable ?? PAYABLE[d.status]),
    days: days.length,
  };
}
