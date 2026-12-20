// The stock job (hourly; docs/STOCK.md §5): tells those who look after a branch's stock about items that fell to their
// low-stock level since it last ran, once each time they do (the notice's key is the moment it went low, so a run
// that stops part way and runs again tells nobody twice).
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { type Balance, available, balancesCol } from './model.js';

/** One organization's low items not yet told; the flag is cleared once the notices are written. */
export async function tellLow(orgId: string, on = jobGate('stock')): Promise<number> {
  const due = await balancesCol(orgId).where('alertDue', '==', true).limit(300).get();
  const byBranch = new Map<string, FirebaseFirestore.QueryDocumentSnapshot[]>();
  for (const d of due.docs) {
    const b = d.get('branchId') as string;
    byBranch.set(b, [...(byBranch.get(b) ?? []), d]);
  }
  let told = 0;
  for (const [branchId, docs] of byBranch) {
    if (!(await on(orgId, branchId))) continue;
    const holders = await holdersAt(orgId, branchId, 'stock.manage');
    for (const d of docs) {
      const b = d.data() as Balance;
      const since = b.lowSince?.toMillis() ?? 0;
      await notifyNew(
        holders.map((uid) => ({
          uid,
          notice: {
            orgId,
            kind: 'stock.low' as const,
            branchId,
            title: `${b.name} is running low`,
            body: `${available(b)} left to use or sell (${b.sku}). Order or send more before it runs out.`,
            link: `${LINKS.stock}?branch=${encodeURIComponent(branchId)}`,
            key: `stock-low:${branchId}:${b.itemId}:${since}`,
          },
        })),
      );
      // Only if it is still the same low spell: a move meanwhile may have cleared it or started another.
      await db.runTransaction(async (tx) => {
        const now = await tx.get(d.ref);
        if (now.get('alertDue') === true && ((now.get('lowSince') as FirebaseFirestore.Timestamp | null)?.toMillis() ?? 0) === since) tx.update(d.ref, { alertDue: false });
      });
      told += 1;
    }
  }
  return told;
}

/** The hourly job: every active organization, each on its own. */
export async function runStockJob() {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('stock');
  for (const org of orgs.docs) {
    await tellLow(org.id, gate).catch((e: unknown) => logger.error('stock job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
