// How often a checklist comes due and the periods it is filled in for (docs/FACILITY.md §8, D163), as LITMUS's
// facility checklists: daily on the branch's open days, weekly Monday to Sunday (due on the week's last open day),
// monthly, calendar quarters, half-years April to September and October to March, and years April to March, each due on
// its last day and still accepted, marked late, for its grace days; after them it is missed. Pure date arithmetic in
// India's days (YYYY-MM-DD), no database.

export const PERIOD_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'] as const;
export type PeriodFrequency = (typeof PERIOD_FREQUENCIES)[number];

/** The grace days a new checklist starts with, by how often it is due (LITMUS's), changed per checklist. */
export const STANDARD_GRACE_DAYS: Record<PeriodFrequency, number> = { DAILY: 1, WEEKLY: 2, MONTHLY: 5, QUARTERLY: 10, HALF_YEARLY: 15, YEARLY: 30 };
/** The most grace days a checklist may have. */
export const MAX_GRACE_DAYS = 60;

export interface Period {
  /** Stable within its frequency: part of the run's id. */
  key: string;
  start: string;
  end: string;
  /** The last day it is on time. */
  dueOn: string;
  /** In words, for the screens and notices ("Dec 2026", "Week of 21 Dec 2026"). */
  label: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDayOf = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** `day` plus `n` calendar days. */
export const plusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** 0 Sunday … 6 Saturday. */
export const weekdayNumber = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const readable = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

/**
 * The period of a frequency that holds `day`. `openDays` (0 Sunday … 6 Saturday; Master Control → Facility) sets the
 * week's due day, its last open day; daily periods are asked for only on open days (`isDueDay`).
 */
export function periodOf(f: PeriodFrequency, day: string, openDays: readonly number[] = [1, 2, 3, 4, 5, 6]): Period {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  switch (f) {
    case 'DAILY':
      return { key: day, start: day, end: day, dueOn: day, label: readable(day) };
    case 'WEEKLY': {
      const start = plusDays(day, -((weekdayNumber(day) + 6) % 7));
      const end = plusDays(start, 6);
      let dueOn = end;
      for (let i = 6; i >= 0; i--) {
        const d = plusDays(start, i);
        if (openDays.includes(weekdayNumber(d))) {
          dueOn = d;
          break;
        }
      }
      return { key: `W${start}`, start, end, dueOn, label: `Week of ${readable(start)}` };
    }
    case 'MONTHLY': {
      const end = ymd(y, m, lastDayOf(y, m));
      return { key: `${y}-${pad(m)}`, start: ymd(y, m, 1), end, dueOn: end, label: `${MONTHS[m - 1]} ${y}` };
    }
    case 'QUARTERLY': {
      const q = Math.floor((m - 1) / 3);
      const sm = q * 3 + 1;
      const end = ymd(y, sm + 2, lastDayOf(y, sm + 2));
      return { key: `${y}-Q${q + 1}`, start: ymd(y, sm, 1), end, dueOn: end, label: `${MONTHS[sm - 1]}–${MONTHS[sm + 1]} ${y}` };
    }
    case 'HALF_YEARLY': {
      if (m >= 4 && m <= 9) return { key: `H${y}-04`, start: ymd(y, 4, 1), end: ymd(y, 9, 30), dueOn: ymd(y, 9, 30), label: `Apr–Sep ${y}` };
      const sy = m <= 3 ? y - 1 : y;
      return { key: `H${sy}-10`, start: ymd(sy, 10, 1), end: ymd(sy + 1, 3, 31), dueOn: ymd(sy + 1, 3, 31), label: `Oct ${sy}–Mar ${sy + 1}` };
    }
    case 'YEARLY': {
      const sy = m <= 3 ? y - 1 : y;
      return { key: `Y${sy}`, start: ymd(sy, 4, 1), end: ymd(sy + 1, 3, 31), dueOn: ymd(sy + 1, 3, 31), label: `Apr ${sy}–Mar ${sy + 1}` };
    }
  }
}

/**
 * The shapes of the keys `periodOf` makes: a day (2026-12-24), a week (W2026-12-21), a month (2026-12), a quarter
 * (2026-Q4), a half-year (H2026-10) and a year (Y2026). A key goes into a run's id, so nothing else is taken.
 */
export const PERIOD_KEY = /^(?:W?\d{4}-\d{2}-\d{2}|H?\d{4}-\d{2}|\d{4}-Q[1-4]|Y\d{4})$/;

/** The period with this key (null when the key is not one of the frequency's). */
export function periodByKey(f: PeriodFrequency, key: string, openDays?: readonly number[]): Period | null {
  let start: string | null = null;
  if (f === 'DAILY') start = key;
  else if (f === 'WEEKLY' && key.startsWith('W')) start = key.slice(1);
  else if (f === 'MONTHLY') start = `${key}-01`;
  else if (f === 'QUARTERLY' && key.length === 7 && key[5] === 'Q') start = ymd(Number(key.slice(0, 4)), (Number(key.slice(6)) - 1) * 3 + 1, 1);
  else if (f === 'HALF_YEARLY' && key.startsWith('H')) start = `${key.slice(1)}-01`;
  else if (f === 'YEARLY' && key.startsWith('Y')) start = `${key.slice(1)}-04-01`;
  if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start) || Number.isNaN(Date.parse(`${start}T00:00:00Z`))) return null;
  if (new Date(`${start}T00:00:00Z`).toISOString().slice(0, 10) !== start) return null;
  const p = periodOf(f, start, openDays);
  return p.key === key ? p : null;
}

/** The last day a period is still accepted (late after its due day); the day after, it is missed. */
export const lastChanceOf = (p: Pick<Period, 'dueOn'>, graceDays: number) => plusDays(p.dueOn, graceDays);

/** Whether a period is asked for at all: a daily one only on an open day. */
export const isDueDay = (f: PeriodFrequency, p: Pick<Period, 'dueOn'>, openDays: readonly number[]) => f !== 'DAILY' || openDays.includes(weekdayNumber(p.dueOn));

/**
 * The periods open for filling in on `today`: the one that holds today, and earlier ones still in their grace days,
 * oldest first; those due before `since` (when the checklist started counting at the branch) are never asked for.
 */
export function openPeriods(f: PeriodFrequency, today: string, graceDays: number, openDays: readonly number[], since: string): Period[] {
  const out: Period[] = [];
  let p = periodOf(f, today, openDays);
  for (let guard = 0; guard < 400; guard++) {
    if (p.dueOn < since) break;
    if (p.start <= today && lastChanceOf(p, graceDays) >= today && isDueDay(f, p, openDays)) out.push(p);
    if (lastChanceOf(p, graceDays) < today && p.end < today) break;
    p = periodOf(f, plusDays(p.start, -1), openDays);
  }
  return out.reverse();
}

/** The periods whose last chance fell between `from` and `to` (inclusive), oldest first: those the morning job settles. */
export function periodsEndingBetween(f: PeriodFrequency, from: string, to: string, graceDays: number, openDays: readonly number[]): Period[] {
  const out: Period[] = [];
  if (to < from) return out;
  let p = periodOf(f, plusDays(from, -graceDays), openDays);
  for (let guard = 0; guard < 2000 && p.start <= to; guard++) {
    const last = lastChanceOf(p, graceDays);
    if (last >= from && last <= to && isDueDay(f, p, openDays)) out.push(p);
    p = periodOf(f, plusDays(p.end, 1), openDays);
  }
  return out;
}
