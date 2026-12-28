// Joiners and leavers by month (docs/HRMS.md §19, D147): one summary document per branch, orgs/{o}/headcount/{key},
// kept up to date by the server as people join and leave (functions/src/hr/headcount.ts); never a scan of the records.
import { collection, getDocs, query } from 'firebase/firestore';

import { command } from './api';
import { db, scoped, type Scope } from './common';

export interface HeadcountDoc {
  branchId: string | null;
  months?: Record<string, { joined?: number; left?: number }>;
}

export interface MonthMoves {
  month: string;
  joined: number;
  left: number;
}

/** The `n` months up to and including `thisMonth` (YYYY-MM), oldest first. */
export function lastMonths(thisMonth: string, n: number): string[] {
  const [y, m] = thisMonth.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}

/** The summaries added up over the branches given, for the last `n` months. */
export function movesByMonth(docs: HeadcountDoc[], thisMonth: string, n = 12): MonthMoves[] {
  return lastMonths(thisMonth, n).map((month) => {
    let joined = 0;
    let left = 0;
    for (const d of docs) {
      const cell = d.months?.[month];
      joined += Math.max(0, cell?.joined ?? 0);
      left += Math.max(0, cell?.left ?? 0);
    }
    return { month, joined, left };
  });
}

export async function headcountDocs(orgId: string, scope: Scope): Promise<HeadcountDoc[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/headcount`), ...scoped('branchId', scope)));
  return snap.docs.map((d) => d.data() as HeadcountDoc);
}

/** Counts the last two years again from the records (HR with every branch). */
export const countHeadcount = (orgId: string) => command<{ branches: number }>('employees-countHeadcount', { orgId });
