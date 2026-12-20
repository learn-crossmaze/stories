import type { QueryDocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { db } from './firebase.js';
import { cachedModules, onSomewhere, stateAt } from './modules.js';

// What a member of staff holds of the organization's assets (docs/BRANCH_OPS.md §4). The asset register (assets/)
// keeps the assets; HR's exit checklist and offboarding need to know what someone still holds, and the asset register
// builds on HR, so the answer lives here (D27) and both use it: one reading of where the assets are and who holds
// them, so a change to it reaches the exit checklist too.

/** The organization's assets (the asset register's collection). */
export const assetsCol = (orgId: string) => db.collection(`orgs/${orgId}/assets`);

/** An asset someone holds, as the exit checklist lists it. */
export interface HeldAsset {
  assetId: string;
  tag: string;
  name: string;
}

/**
 * The assets an employee holds at branches where the asset register is On (an asset is judged by its own branch,
 * wherever the person works), in tag order; null when the register is On nowhere in the organization. Read in the
 * transaction when one is given.
 */
export async function heldAssetDocs(orgId: string, employeeId: string, tx?: Transaction): Promise<QueryDocumentSnapshot[] | null> {
  const switches = await cachedModules(orgId);
  if (!onSomewhere(switches, 'assets')) return null;
  const q = assetsCol(orgId).where('holder.employeeId', '==', employeeId);
  const snap = tx ? await tx.get(q) : await q.get();
  return snap.docs
    .filter((a) => stateAt(switches, 'assets', (a.get('branchId') as string | null) ?? null) === 'ON')
    .sort((a, b) => (a.get('tag') as string).localeCompare(b.get('tag') as string));
}

/** The same, as the exit checklist lists them. */
export async function heldAssets(tx: Transaction, orgId: string, employeeId: string): Promise<HeldAsset[] | null> {
  const docs = await heldAssetDocs(orgId, employeeId, tx);
  return docs && docs.map((a) => ({ assetId: a.id, tag: a.get('tag') as string, name: a.get('name') as string }));
}
