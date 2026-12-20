// The morning reminder of warranties and AMCs ending (docs/BRANCH_OPS.md §4): 30 days before and 7 days before, those
// who manage the branch's assets are told, once for each.
import { logger } from 'firebase-functions';

import { todayIST } from '../cashbook/model.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { type Asset, assetsCol, EXPIRY_DAYS } from './model.js';

const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const WHAT = { warrantyUntil: 'Warranty', amcUntil: 'AMC' } as const;

/** Tells of an organization's warranties and AMCs ending in 30 or 7 days. Resolves to how many notices. */
export async function remindEnding(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const days = EXPIRY_DAYS.map((n) => shift(today, n));
  const found = await Promise.all((Object.keys(WHAT) as (keyof typeof WHAT)[]).map(async (field) => ({ field, snap: await assetsCol(orgId).where(field, 'in', days).get() })));
  const managers = new Map<string, Promise<string[]>>();
  const open = new Map<string, Promise<boolean>>();
  let written = 0;
  for (const { field, snap } of found) {
    for (const d of snap.docs) {
      const a = d.data() as Asset;
      if (a.status === 'DISPOSED') continue;
      if (!open.has(a.branchId)) open.set(a.branchId, gate(orgId, a.branchId));
      if (!(await open.get(a.branchId))) continue;
      if (!managers.has(a.branchId)) managers.set(a.branchId, holdersAt(orgId, a.branchId, 'assets.manage'));
      const until = a[field]!;
      const notice: Notice = {
        orgId,
        kind: 'asset.expiring',
        title: `${WHAT[field]} ends ${until}: ${a.name}`,
        body: `${a.tag}${a.holder ? ` · with ${a.holder.name}` : ''}. Renew it or plan for it.`,
        link: `${LINKS.assets}/${d.id}`,
        key: `asset:${d.id}:${field}:${until}:${today}`,
        branchId: a.branchId,
      };
      written += await notifyNew((await managers.get(a.branchId)!).map((uid) => ({ uid, notice })));
    }
  }
  return written;
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runAssetsJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('assets');
  for (const org of orgs.docs) {
    await remindEnding(org.id, gate, now).catch((e: unknown) => logger.error('assets job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
