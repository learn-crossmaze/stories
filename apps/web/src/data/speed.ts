// Master control → Speed (Super Admins; docs/ARCHITECTURE.md §5, Speed figures): how long each action, scheduled job,
// webhook and sender took on the live site, and how many documents it read. Server: functions/src/platform/speed.ts
// and functions/src/core/perf.ts.
import { call } from './api';

export const SPEED_DAYS = [1, 7, 30] as const;
export type SpeedDays = (typeof SPEED_DAYS)[number];

export interface CallSpeed {
  /** An action (`books-create`), or `job:`, `webhook:`, `send:` or `site:` and the function's own name, or `ping`. */
  name: string;
  calls: number;
  avgMs: number;
  maxMs: number;
  avgReads: number;
  maxReads: number;
  /** Documents read by all its calls together: what the database bills. */
  reads: number;
  /** Calls slower than `slowMs`. */
  slow: number;
  refused: number;
  failed: number;
}

export interface SpeedReport {
  days: number;
  /** India dates, YYYY-MM-DD. */
  from: string;
  to: string;
  slowMs: number;
  calls: CallSpeed[];
}

export const loadSpeed = (days: SpeedDays) => call<SpeedReport>('platform-speed', { days });

/** The `n` calls that took longest on average. */
export const slowest = (calls: CallSpeed[], n: number) => [...calls].sort((a, b) => b.avgMs - a.avgMs || b.calls - a.calls).slice(0, n);

/** The `n` calls that read the most documents in all. */
export const mostReads = (calls: CallSpeed[], n: number) => [...calls].sort((a, b) => b.reads - a.reads || b.avgReads - a.avgReads).slice(0, n);
