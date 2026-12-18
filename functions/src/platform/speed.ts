import { z } from 'zod';

import { query } from '../core/callable.js';
import { speedReport } from '../core/perf.js';

// Master control → Speed (Super Admins; docs/ARCHITECTURE.md §5, Speed figures): how long each action, job, webhook and
// sender took and how many documents it read, added up over the last days. Numbers only: who called, and with what,
// is never kept.

/** The days a report may cover: today, the last week, the last month. */
const DAYS = [1, 7, 30] as const;

export const report = query(
  'platform-speed',
  z.strictObject({ days: z.union(DAYS.map((d) => z.literal(d))).default(7) }),
  async ({ actor, input }) => {
    actor.requireSuperAdmin();
    return speedReport(input.days);
  },
);
