// Purchasing reports (docs/PURCHASING.md §8): the open purchase orders and what is still to come on them (the pending
// deliveries, overdue past the date wanted), and the spend per vendor for a range of months (by the bills' dates), at
// one branch or at every branch the reader sees purchasing at. The spend comes from the month documents counted as
// bills are recorded, paid and cancelled (`purchaseStats`), never from the bills themselves.
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { prorate } from '../core/money.js';
import { ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import type { PurchaseOrderStatus } from '../machines/purchasing.js';
import { month, ordersCol, type PurchaseOrder, spendRef, stillToCome, todayIST } from './model.js';

/** Orders still to be dealt with that a report lists (drafts are their writer's own). */
const OPEN: PurchaseOrderStatus[] = ['PENDING', 'APPROVED', 'SENT', 'PARTLY_RECEIVED'];
const DELIVERING: PurchaseOrderStatus[] = ['APPROVED', 'SENT', 'PARTLY_RECEIVED'];
/** The most months one report covers, and the most open orders it lists. */
export const MAX_MONTHS = 12;
const MAX_ORDERS = 300;

/** The months from `from` to `to` (YYYY-MM), both included. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

interface Spend {
  billedMinor: number;
  gstMinor: number;
  paidMinor: number;
  count: number;
}
const none = (): Spend => ({ billedMinor: 0, gstMinor: 0, paidMinor: 0, count: 0 });
const add = (to: Spend, from: Partial<Spend> | undefined) => {
  to.billedMinor += from?.billedMinor ?? 0;
  to.gstMinor += from?.gstMinor ?? 0;
  to.paidMinor += from?.paidMinor ?? 0;
  to.count += from?.count ?? 0;
};

export const report = query(
  'purchasing-report',
  z
    .strictObject({ orgId: id, branchId: id.nullable().default(null), from: month, to: month })
    .refine((r) => r.from <= r.to, { message: 'The first month must come before the last.', path: ['to'] })
    .refine((r) => monthsBetween(r.from, r.to).length <= MAX_MONTHS, { message: `A report covers at most ${MAX_MONTHS} months.`, path: ['from'] }),
  async ({ actor, input }) => {
    const { perms, branchIds } = await actor.permissions(input.orgId);
    if (!perms.has('purchasing.view')) throw errors.forbidden();
    const all = coversBranch(branchIds, ALL_BRANCHES);
    if (input.branchId && !coversBranch(branchIds, input.branchId)) throw errors.forbidden();
    const branchSnaps = await db.collection(`orgs/${input.orgId}/branches`).get();
    const branches = branchSnaps.docs
      .filter((b) => (input.branchId ? b.id === input.branchId : all || branchIds.includes(b.id)))
      .map((b) => ({ branchId: b.id, name: (b.get('name') as string | undefined) ?? b.id, code: (b.get('code') as string | undefined) ?? '' }));
    const ids = branches.map((b) => b.branchId);

    // The open orders: one query for someone who sees every branch, one per branch otherwise.
    const orderSnaps =
      all && !input.branchId
        ? [await ordersCol(input.orgId).where('status', 'in', OPEN).orderBy('orderDate').limit(MAX_ORDERS).get()]
        : await Promise.all(ids.map((b) => ordersCol(input.orgId).where('branchId', '==', b).where('status', 'in', OPEN).orderBy('orderDate').limit(MAX_ORDERS).get()));
    const today = todayIST();
    const orders = orderSnaps
      .flatMap((s) => s.docs)
      .map((d) => ({ id: d.id, o: d.data() as PurchaseOrder }))
      .sort((a, b) => (a.o.orderDate === b.o.orderDate ? a.o.number.localeCompare(b.o.number) : a.o.orderDate.localeCompare(b.o.orderDate)))
      .slice(0, MAX_ORDERS);
    const openOrders = orders.map(({ id: orderId, o }) => {
      const toComeMinor = o.lines.reduce((n, l) => n + prorate(l.totalMinor, stillToCome(l), l.quantity), 0);
      return {
        orderId,
        number: o.number,
        branchId: o.branchId,
        vendor: o.vendor.name,
        orderDate: o.orderDate,
        expectedOn: o.expectedOn,
        status: o.status,
        totalMinor: o.totals.totalMinor,
        billedMinor: o.billedMinor ?? 0,
        // What is still to come, at its share of each line's total (for the list only: bills are checked exactly).
        toComeMinor,
        overdue: DELIVERING.includes(o.status) && !!o.expectedOn && o.expectedOn < today,
      };
    });
    const pendingDeliveries = orders
      .filter(({ o }) => DELIVERING.includes(o.status))
      .flatMap(({ id: orderId, o }) =>
        o.lines
          .filter((l) => stillToCome(l) > 0)
          .map((l) => ({
            orderId,
            number: o.number,
            branchId: o.branchId,
            vendor: o.vendor.name,
            lineId: l.lineId,
            kind: l.kind,
            title: l.title,
            isbn: l.isbn,
            ordered: l.quantity,
            received: l.receivedQty,
            toCome: stillToCome(l),
            expectedOn: o.expectedOn,
            overdue: !!o.expectedOn && o.expectedOn < today,
          })),
      );

    // The spend: a document per branch and month.
    const months = monthsBetween(input.from, input.to);
    const refs = ids.flatMap((b) => months.map((m) => spendRef(input.orgId, b, m)));
    const spendSnaps = refs.length ? await db.getAll(...refs) : [];
    const byVendor = new Map<string, Spend & { name: string }>();
    const byBranch = new Map<string, Spend>(ids.map((b) => [b, none()]));
    const total = none();
    for (const s of spendSnaps) {
      if (!s.exists) continue;
      const d = s.data() as Spend & { branchId: string; vendors?: Record<string, Partial<Spend> & { name?: string }> };
      add(byBranch.get(d.branchId)!, d);
      add(total, d);
      for (const [vendorId, v] of Object.entries(d.vendors ?? {})) {
        const row = byVendor.get(vendorId) ?? { ...none(), name: v.name ?? vendorId };
        if (v.name) row.name = v.name;
        add(row, v);
        byVendor.set(vendorId, row);
      }
    }
    return {
      branches,
      months,
      openOrders,
      pendingDeliveries,
      spend: {
        byVendor: [...byVendor.entries()].map(([vendorId, v]) => ({ vendorId, ...v, unpaidMinor: v.billedMinor - v.paidMinor })).sort((a, b) => b.billedMinor - a.billedMinor),
        byBranch: [...byBranch.entries()].map(([branchId, v]) => ({ branchId, ...v, unpaidMinor: v.billedMinor - v.paidMinor })),
        total: { ...total, unpaidMinor: total.billedMinor - total.paidMinor },
      },
    };
  },
);
