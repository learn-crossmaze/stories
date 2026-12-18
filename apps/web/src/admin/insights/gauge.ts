// The arithmetic behind the dashboard's gauges and the report's comparisons (docs/INSIGHTS.md), kept apart from the
// screens so it can be tested on its own.
import type { StaffToday } from '../../data/insights';

/** How a figure stands against its target. */
export type Standing = 'noTarget' | 'met' | 'onTrack' | 'behind';

export interface Gauge {
  /** How full the meter is: the figure as a share of its target, 0 to 1. */
  fill: number;
  /** Where the month's pace mark sits on the meter, 0 to 1 (null for a ratio, which has no pace). */
  pace: number | null;
  standing: Standing;
}

/** The days in a month (YYYY-MM). */
export const daysIn = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** How much of a month has gone by on `day` (YYYY-MM-DD in it), counting that day as gone: 1 for its last day. */
export const monthGone = (month: string, day: string) => (day.startsWith(month) ? Number(day.slice(8, 10)) / daysIn(month) : day > month ? 1 : 0);

/**
 * A monthly count (new members, books issued) against its target: met once it reaches the target; otherwise on
 * track while it keeps pace with the share of the month gone by, behind when it does not. Ten per cent of slack, so
 * a branch one member short on the 3rd is not "behind".
 */
export function monthGauge(value: number, target: number | null, month: string, today: string): Gauge {
  if (target === null || target <= 0) return { fill: target === 0 ? 1 : 0, pace: null, standing: target === 0 ? 'met' : 'noTarget' };
  const pace = monthGone(month, today);
  const fill = Math.min(1, value / target);
  const standing: Standing = value >= target ? 'met' : value >= target * pace * 0.9 ? 'onTrack' : 'behind';
  return { fill, pace, standing };
}

/** The share renewed, in whole percent (null when nothing was due): the same sum as the server's. */
export const renewalRate = (due: number, renewed: number) => (due > 0 ? Math.round((Math.min(renewed, due) / due) * 100) : null);

/** A rate (in per cent) against a target rate: met or behind; no pace. */
export function rateGauge(rate: number | null, target: number | null): Gauge {
  if (rate === null) return { fill: 0, pace: null, standing: 'noTarget' };
  const fill = Math.min(1, rate / 100);
  if (target === null) return { fill, pace: null, standing: 'noTarget' };
  return { fill, pace: null, standing: rate >= target ? 'met' : 'behind' };
}

/** One part of the "Staff today" bar. */
export interface Segment {
  key: 'onTime' | 'late' | 'onLeave' | 'notIn';
  value: number;
  /** Its share of the whole, 0 to 1. */
  share: number;
}

/**
 * Staff today as parts of one whole: in on time, in late, on leave, and not in yet. The whole is the larger of the
 * people expected and those counted, so a record for someone not on the branch's list never makes a share go over.
 */
export function staffSegments(s: StaffToday): Segment[] {
  const late = Math.min(s.late, s.present);
  const parts = { onTime: s.present - late, late, onLeave: s.onLeave, notIn: Math.max(0, s.expected - s.present - s.onLeave) };
  const whole = Math.max(1, s.present + s.onLeave + parts.notIn);
  return (Object.entries(parts) as [Segment['key'], number][]).map(([key, value]) => ({ key, value, share: value / whole }));
}

export interface Change {
  /** now − before. */
  delta: number;
  /** The change as a share of before, in whole percent (null when before was 0). */
  percent: number | null;
  direction: 'up' | 'down' | 'same';
}

/** A month against the month before. */
export function change(now: number, before: number): Change {
  const delta = now - before;
  return { delta, percent: before ? Math.round((delta / before) * 100) : null, direction: delta > 0 ? 'up' : delta < 0 ? 'down' : 'same' };
}

/** The month before `month` (YYYY-MM), and any month moved by `n`. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** A month's short name for a chart's axis ("Dec"), and with the year where it changes ("Jan 27"). */
export function shortMonth(month: string, withYear = false): string {
  const d = new Date(`${month}-01T12:00:00Z`);
  return d.toLocaleString('en-IN', { month: 'short', ...(withYear ? { year: '2-digit' } : {}), timeZone: 'UTC' });
}

/** A month in full ("December 2026"), for tables and tooltips. */
export const longMonth = (month: string) => new Date(`${month}-01T12:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** A chart's top line: a round number at or above the largest value, whose half is a whole number too. */
export function niceMax(value: number): number {
  if (value <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 4, 6, 8, 10].map((s) => s * p).find((v) => v >= value) ?? 10 * p);
}
