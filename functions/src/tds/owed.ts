// The TDS still to deposit, as the Dashboard shows it (docs/INSIGHTS.md §2a, D180): the month whose deposit falls next
// (last month's until its due day, the 7th or 30 April for March, has passed; then this month's), and what earlier
// months left undeposited, which is overdue and runs interest every month. From sum() aggregates only, never the
// deductions one by one: what was deducted (payments recorded with TDS, approved payroll months) less what the
// challans' links say was deposited, over this financial year and the one before.
import { AggregateField, type Query } from 'firebase-admin/firestore';

import { db } from '../core/firebase.js';
import { paymentsCol } from '../expenses/payments.js';
import { linksCol } from './deductions.js';
import { depositDueDate, fyBounds, fyOf, previousFy } from './rules.js';

export interface TdsOwed {
  /** The month whose TDS is due next (YYYY-MM), and its due day. */
  month: string;
  dueOn: string;
  /** Deducted in that month and not deposited yet (paise). */
  amountMinor: number;
  /** Deducted in earlier months (this financial year and the one before) and still not deposited: past its due day. */
  overdueMinor: number;
}

const lastMonthOf = (day: string) => {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** The month whose TDS is due next on `today`, and its due day. */
export function nextDue(today: string): { month: string; dueOn: string } {
  const last = lastMonthOf(today);
  const lastDue = depositDueDate(`${last}-01`);
  const month = today <= lastDue ? last : today.slice(0, 7);
  return { month, dueOn: depositDueDate(`${month}-01`) };
}

async function sum(q: Query, field: string): Promise<number> {
  const snap = await q.aggregate({ total: AggregateField.sum(field) }).get();
  return Number(snap.data().total ?? 0);
}

/**
 * The TDS owed at some places: `places` the branches (null: head office's payroll), or 'EVERY' for the whole
 * organisation (someone with every branch: archived branches and head office included, as the TAN files them all).
 * The caller checks the right first.
 */
export async function tdsOwed(orgId: string, today: string, places: (string | null)[] | 'EVERY'): Promise<TdsOwed> {
  const { month, dueOn } = nextDue(today);
  // From the start of the year before the due month's: older years are long filed.
  const from = fyBounds(previousFy(fyOf(`${month}-01`))).from.slice(0, 7);
  const before = lastMonthOf(`${month}-01`);
  const now = today.slice(0, 7);
  const fys = [previousFy(fyOf(`${month}-01`)), fyOf(`${month}-01`), fyOf(today)].filter((f, i, a) => a.indexOf(f) === i);
  const runs = db.collection(`orgs/${orgId}/payrollRuns`);

  /** Deducted in months `a` to `b` (YYYY-MM), and deposited of them, at one place (undefined: everywhere). */
  const owedAt = async (place: string | null | undefined) => {
    const at = (q: Query) => (place === undefined ? q : q.where('branchId', '==', place));
    const paid = (a: string, b: string) =>
      sum(
        at(paymentsCol(orgId).where('status', '==', 'RECORDED'))
          .where('paidOn', '>=', `${a}-01`)
          .where('paidOn', '<=', `${b}-31`),
        'tdsMinor',
      );
    // Payroll keeps whole rupees.
    const salaries = async (a: string, b: string) =>
      100 *
      (await sum(
        at(runs.where('status', '==', 'APPROVED'))
          .where('month', '>=', a)
          .where('month', '<=', b),
        'totals.tds',
      ));
    const linked = (a: string, b: string) => sum(at(linksCol(orgId)).where('month', '>=', a).where('month', '<=', b), 'tdsMinor');
    const [paidEarlier, salEarlier, paidDue, salDue, linkedEarlier, linkedDue, linkedLater, linkedYears] = await Promise.all([
      before >= from ? paid(from, before) : 0,
      before >= from ? salaries(from, before) : 0,
      paid(month, month),
      salaries(month, month),
      before >= from ? linked(from, before) : 0,
      linked(month, month),
      now > month ? linked(now, now) : 0,
      sum(at(linksCol(orgId)).where('fy', 'in', fys), 'tdsMinor'),
    ]);
    // A link recorded before links kept their month (2026-12-24) has none: counted as paying the oldest TDS first.
    const unmonthed = Math.max(0, linkedYears - linkedEarlier - linkedDue - linkedLater);
    const earlierLeft = paidEarlier + salEarlier - linkedEarlier;
    const overdue = Math.max(0, earlierLeft - unmonthed);
    const due = Math.max(0, paidDue + salDue - linkedDue - Math.max(0, unmonthed - Math.max(0, earlierLeft)));
    return { overdue, due };
  };

  const parts = places === 'EVERY' ? [await owedAt(undefined)] : await Promise.all(places.map((p) => owedAt(p)));
  return {
    month,
    dueOn,
    amountMinor: parts.reduce((n, p) => n + p.due, 0),
    overdueMinor: parts.reduce((n, p) => n + p.overdue, 0),
  };
}
