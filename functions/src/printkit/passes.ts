// Reading a kit file from the browser (docs/PRINT_KIT.md §4, D160): with a pass to it for PASS_MINUTES, never with an
// address that works without one. Firebase Storage gives a file a download token when a browser uploads it, and makes
// one whenever someone allowed to read it asks for its address (`getDownloadURL`): an address with a token opens the
// file for anyone, signed in or not, past the rules and for good. So a kit file's tokens are taken away when the
// server records it (uploads.ts `checkUpload`) and again when the passes to it have run out (`closePasses`, in the
// maintenance job): an address someone took while they held a pass stops working within a quarter of an hour of it.
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { bucket } from '../core/storage.js';
import { slotsCol } from './model.js';

type BucketFile = ReturnType<ReturnType<typeof bucket>['file']>;

/** Takes away every download token of a stored file (the address with a token then answers "not found"). */
export async function dropTokens(file: Pick<BucketFile, 'setMetadata'>): Promise<void> {
  await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: null } });
}

/** Passes closed in one run of the maintenance job; the rest wait for the next. */
const PER_RUN = 300;

/**
 * The passes that have run out: each file's tokens are taken away, then the pass is deleted (Firestore's TTL on
 * `expireAt` would delete it a day later, too late to find its file). A file read under several passes is cleared
 * once per pass, which is harmless. A file gone (its record deleted) only has its pass deleted; a pass renewed while
 * this ran is kept.
 */
export async function closePasses(now = Date.now()): Promise<number> {
  const due = await db.collection('printKitPasses').where('expireAt', '<=', Timestamp.fromMillis(now)).limit(PER_RUN).get();
  let closed = 0;
  for (const pass of due.docs) {
    const slotId = pass.get('slotId') as string | undefined;
    try {
      const slot = slotId ? await slotsCol().doc(slotId).get() : null;
      const name = slot?.get('name') as string | undefined;
      if (slotId && name) {
        const file = bucket().file(filePath('printKitUpload', { slotId, file: name }));
        const [exists] = await file.exists();
        if (exists) await dropTokens(file);
      }
      // Unless it was renewed meanwhile (a new download of the same file): then it is a live pass.
      await pass.ref.delete({ lastUpdateTime: pass.updateTime });
      closed += 1;
    } catch (e) {
      // Left for the next run.
      logger.warn('printkit: a pass could not be closed', { pass: pass.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return closed;
}
