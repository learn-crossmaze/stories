import { type DocumentSnapshot, FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { openSecret, SealedValueError, sealSecret } from '../core/secrets.js';

// One fixed text the functions seal with their own key and keep (platform/sealingCheck), so the one-off migration
// (tools/sealing.ts) can check that the key it was given is the functions' before it writes anything. Without it the
// migration could only check values a branch has saved since the deploy, and right after the deploy there are
// usually none. The maintenance job writes it (platform/maintenance.ts), so it is there within 15 minutes of a deploy
// and is sealed with the Secret Manager version the deploy pinned, whichever is newest now. It holds nothing secret;
// clients can't read it all the same (the rules' default deny).

export const sealingCheckRef = () => db.doc('platform/sealingCheck');
const FIELD = 'value';
const TEXT = 'stories sealing key check';

/**
 * Whether the check value is there; true when it opens with the key in this process. Throws a SealedValueError when
 * it is there but does not open, or opens to anything else: it was sealed with another key.
 */
export function opensSealingCheck(snap: DocumentSnapshot): boolean {
  const value: unknown = snap.get(FIELD);
  if (typeof value !== 'string' || !value) return false;
  if (openSecret(value, snap.ref, FIELD) !== TEXT) throw new SealedValueError(`The sealed value of ${FIELD} in ${snap.ref.path} is not the check text.`);
  return true;
}

/**
 * Writes the check value if it is missing or no longer opens. One that no longer opens means the key bound to the
 * functions changed (or the data came from elsewhere): logged as an error, since every value sealed before then no
 * longer opens either, and replaced, so the migration checks against the key the functions hold now.
 */
export async function writeSealingCheck(): Promise<void> {
  const ref = sealingCheckRef();
  try {
    if (opensSealingCheck(await ref.get())) return;
  } catch (e) {
    if (!(e instanceof SealedValueError)) throw e;
    logger.error(
      `sealing check: ${e.message} The functions' key (STORIES_SEALING_KEY) is not the one it was sealed with: was the key changed? Values sealed with the old key no longer open (docs/DEPLOYMENT.md §0).`,
      {
        job: 'sealing-check',
      },
    );
  }
  await ref.set({ [FIELD]: sealSecret(TEXT, ref, FIELD), at: FieldValue.serverTimestamp() });
}
