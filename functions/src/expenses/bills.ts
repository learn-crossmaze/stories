// Bills due and the expense reports (docs/EXPENSES.md §5, §6): the bills of a branch not paid yet, by due date
// (overdue first), with a reminder each morning to those who pay them; and the month's figures by branch and
// category, which the console exports.
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { month, rupees, todayIST } from '../cashbook/model.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { type Expense, expensesCol, expenseView, outstandingOf, settingsOf, settingsRef, statsCol, statsRef } from './model.js';

/** Days from one day to another (YYYY-MM-DD); negative when `to` is earlier. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Bills not yet paid (waiting for approval, to pay or part paid) at a branch, by due date, at most this many. */
const DUE_LIMIT = 300;
const UNPAID = ['SUBMITTED', 'APPROVED', 'PART_PAID'] as const;

/** A branch's unpaid bills with a due date, the earliest due first, each with how many days are left (negative: overdue). */
export const due = query('expenses-due', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  if (!(await actor.can('expenses.pay', input.orgId, input.branchId)) && !(await actor.can('expenses.approve', input.orgId, input.branchId))) throw errors.forbidden();
  const [settings, snap] = await Promise.all([
    settingsRef(input.orgId).get(),
    // `> ''` leaves out expenses with no due date (stored as null), so they never crowd the bills out of the list.
    expensesCol(input.orgId)
      .where('branchId', '==', input.branchId)
      .where('status', 'in', [...UNPAID])
      .where('dueOn', '>', '')
      .orderBy('dueOn')
      .limit(DUE_LIMIT)
      .get(),
  ]);
  const today = todayIST();
  const dueSoonDays = settingsOf(settings).dueSoonDays;
  const bills = snap.docs.map((d) => {
    const daysLeft = daysBetween(today, d.get('dueOn') as string);
    return { ...expenseView(d), daysLeft, overdue: daysLeft < 0, dueSoon: daysLeft >= 0 && daysLeft <= dueSoonDays };
  });
  return { today, dueSoonDays, bills };
});

interface Stats {
  branchId: string;
  month: string;
  approvedMinor?: number;
  gstMinor?: number;
  approvedCount?: number;
  paidMinor?: number;
  paidCount?: number;
  paidBy?: Record<string, number>;
  /** TDS deducted on the payments (it settles bills but leaves neither the petty cash nor the bank). */
  tdsMinor?: number;
  byCategory?: Record<string, { name: string; amountMinor?: number; gstMinor?: number; count?: number }>;
}

const rowOf = (s: Stats, name: string) => ({
  branchId: s.branchId,
  name,
  approvedMinor: s.approvedMinor ?? 0,
  gstMinor: s.gstMinor ?? 0,
  approvedCount: s.approvedCount ?? 0,
  paidMinor: s.paidMinor ?? 0,
  paidCount: s.paidCount ?? 0,
  pettyCashMinor: s.paidBy?.PETTY_CASH ?? 0,
  bankMinor: s.paidBy?.BANK ?? 0,
  tdsMinor: s.tdsMinor ?? 0,
  categories: Object.entries(s.byCategory ?? {})
    .map(([categoryId, c]) => ({ categoryId, name: c.name, amountMinor: c.amountMinor ?? 0, gstMinor: c.gstMinor ?? 0, count: c.count ?? 0 }))
    .sort((a, b) => b.amountMinor - a.amountMinor),
});

/**
 * A month's expenses (by the bills' dates): approved by category, and paid, for each branch the caller approves or
 * pays at (one branch when named), with the totals by category across them.
 */
export const report = query('expenses-report', z.strictObject({ orgId: id, month, branchId: id.optional() }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('expenses.approve') && !perms.has('expenses.pay')) throw errors.forbidden();
  if (input.branchId && !coversBranch(branchIds, input.branchId)) throw errors.forbidden();
  const [branches, stats] = await Promise.all([
    db.collection(`orgs/${input.orgId}/branches`).select('name').get(),
    input.branchId
      ? statsRef(input.orgId, input.branchId, input.month)
          .get()
          .then((s) => (s.exists ? [s] : []))
      : statsCol(input.orgId)
          .where('month', '==', input.month)
          .get()
          .then((q) => q.docs),
  ]);
  const names = new Map(branches.docs.map((b) => [b.id, (b.get('name') as string | undefined) ?? b.id]));
  const rows = stats
    .map((s) => s.data() as Stats)
    .filter((s) => coversBranch(branchIds, s.branchId))
    .map((s) => rowOf(s, names.get(s.branchId) ?? s.branchId))
    .sort((a, b) => a.name.localeCompare(b.name));
  const categories = new Map<string, { categoryId: string; name: string; amountMinor: number; gstMinor: number; count: number }>();
  for (const r of rows) {
    for (const c of r.categories) {
      const t = categories.get(c.categoryId) ?? { categoryId: c.categoryId, name: c.name, amountMinor: 0, gstMinor: 0, count: 0 };
      t.amountMinor += c.amountMinor;
      t.gstMinor += c.gstMinor;
      t.count += c.count;
      categories.set(c.categoryId, t);
    }
  }
  const sum = (k: 'approvedMinor' | 'gstMinor' | 'paidMinor' | 'approvedCount') => rows.reduce((n, r) => n + r[k], 0);
  return {
    month: input.month,
    branches: rows,
    categories: [...categories.values()].sort((a, b) => b.amountMinor - a.amountMinor),
    totals: { approvedMinor: sum('approvedMinor'), gstMinor: sum('gstMinor'), paidMinor: sum('paidMinor'), approvedCount: sum('approvedCount') },
  };
});

// ------------------------------------------------------------------ the morning reminder

/**
 * Tells those who pay a branch's bills, once a morning, how many are overdue or due soon (within the organization's
 * `dueSoonDays`), at the branches where the module is On. Resolves to how many branches were told.
 */
export async function remindBillsDue(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const [settings, branches] = await Promise.all([settingsRef(orgId).get(), db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').select().get()]);
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + settingsOf(settings).dueSoonDays * 86_400_000).toISOString().slice(0, 10);
  let told = 0;
  for (const branch of branches.docs) {
    if (!(await gate(orgId, branch.id))) continue;
    const snap = await expensesCol(orgId)
      .where('branchId', '==', branch.id)
      .where('status', 'in', [...UNPAID])
      .where('dueOn', '<=', until)
      .orderBy('dueOn')
      .limit(DUE_LIMIT)
      .get();
    if (snap.empty) continue;
    const bills = snap.docs.map((d) => d.data() as Expense);
    const overdue = bills.filter((b) => b.dueOn! < today).length;
    const waiting = bills.filter((b) => b.status === 'SUBMITTED').length;
    // What is still owed: a part-paid bill counts only its rest.
    const total = bills.reduce((n, b) => n + outstandingOf(b), 0);
    const holders = await holdersAt(orgId, branch.id, 'expenses.pay');
    const title = overdue
      ? `${bills.length} bill${bills.length === 1 ? '' : 's'} due (${overdue} overdue), ${rupees(total)}`
      : `${bills.length} bill${bills.length === 1 ? '' : 's'} due soon, ${rupees(total)}`;
    const body = waiting ? `${waiting} still waiting for approval.` : 'All approved and ready to pay.';
    const written = await notifyNew(
      holders.map((uid) => ({
        uid,
        notice: {
          orgId,
          kind: 'expense.billsDue' as const,
          title,
          body,
          link: `${LINKS.finance}?tab=bills&show=DUE&branch=${encodeURIComponent(branch.id)}`,
          key: `bills:${branch.id}:${today}`,
          branchId: branch.id,
        },
      })),
    );
    if (written) told += 1;
  }
  return told;
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runBillsDueJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('expenses');
  for (const org of orgs.docs) {
    await remindBillsDue(org.id, gate, now).catch((e: unknown) => logger.error('bills due job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
