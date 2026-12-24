// The full PAN, UAN and ESI numbers kept apart (docs/HRMS.md §6, D143): until 2026-12-24 they sat in an employee's
// private profile, which HR with access to personal data (and the person) can read in the browser, so a screen could
// show them without anyone recording it. Once, the maintenance job moves each profile's numbers to private/ids (read
// only by functions, shown through the audited employees-revealIds) and leaves their last four characters. Idempotent:
// each profile in its own transaction, passed over once it holds no full number; employees-setPrivate moves a profile
// it writes the same way, so one changed meanwhile is never undone.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { idsRef, LAST4_FIELD, STATUTORY_IDS } from './model.js';

/** Bumped to run the step again (it passes over what it already did). */
const IDS_APART_MARK = 1;
const markRef = () => db.doc('platform/idsApart');

/** Moves one profile's full numbers to private/ids; false when it holds none. */
async function moveOne(profile: FirebaseFirestore.DocumentReference): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const ids = idsRef(profile.parent.parent!.parent.parent!.id, profile.parent.parent!.id);
    const [snap, held] = await Promise.all([tx.get(profile), tx.get(ids)]);
    const found = STATUTORY_IDS.filter((k) => typeof snap.get(k) === 'string');
    if (!found.length) return false;
    const full = Object.fromEntries(found.filter((k) => snap.get(k) !== '' && !held.get(k)).map((k) => [k, snap.get(k) as string]));
    if (Object.keys(full).length) tx.set(ids, { ...full, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'maintenance' }, { merge: true });
    const tails = Object.fromEntries(found.filter((k) => snap.get(k) !== '').map((k) => [LAST4_FIELD[k], (snap.get(k) as string).slice(-4)]));
    tx.update(profile, { ...tails, ...Object.fromEntries(found.map((k) => [k, FieldValue.delete()])) });
    return true;
  });
}

/**
 * Once (until IDS_APART_MARK changes): moves the full PAN, UAN and ESI numbers out of every employee's private
 * profile, in every organization. Resolves to how many profiles. The mark is written only once all went through, so
 * a failure is taken up again by the next run.
 */
export async function keepIdsApart(): Promise<number> {
  if ((await markRef().get()).get('version') === IDS_APART_MARK) return 0;
  const orgs = await db.collection('orgs').select().get();
  let moved = 0;
  for (const org of orgs.docs) {
    const employees = await db.collection(`orgs/${org.id}/employees`).select().get();
    for (const e of employees.docs) if (await moveOne(e.ref.collection('private').doc('profile'))) moved++;
  }
  await markRef().set({ version: IDS_APART_MARK, moved, at: FieldValue.serverTimestamp() });
  if (moved) logger.info('hr: moved the full PAN, UAN and ESI numbers out of the private profiles', { moved });
  return moved;
}
