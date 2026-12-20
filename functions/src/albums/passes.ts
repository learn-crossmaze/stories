// Passes to an album's photos (docs/ALBUMS.md §4, D77). The photos are in Cloud Storage with no public address and no
// download token: the browser asks the Firebase Storage API for them as the person signed in, and storage.rules lets it
// read an album's files only while that person holds an unexpired pass to the album. The server writes the pass when
// someone who may see the album opens it (staff who see the branch's albums, a member it is published to), so who may
// see a photo is decided here, in one place, and stops a few hours after it was last decided.
import { Timestamp } from 'firebase-admin/firestore';

import { errors } from '../core/errors.js';
import { sweep } from '../core/sweep.js';
import { db } from '../core/firebase.js';
import { type Album, albumsCol, PASS_HOURS, passesCol, passRef } from './model.js';

/**
 * Gives `uid` a pass to an album's photos for PASS_HOURS from now (after the caller decided they may see it). With
 * `stillOpen` the pass is written in a transaction that reads the album again and refuses (as not found) one that no
 * longer passes: an album taken back while a member was opening it never leaves them a pass, since either this
 * transaction reads it taken back, or the pass is written before the take-back commits and its after-step
 * (`revokePasses`) ends it with the others (D77).
 */
export async function issuePass(orgId: string, uid: string, albumId: string, branchId: string, stillOpen?: (album: Album) => boolean): Promise<Date> {
  const expiresAt = new Date(Date.now() + PASS_HOURS * 3_600_000);
  const pass = { uid, albumId, branchId, expiresAt: Timestamp.fromDate(expiresAt) };
  if (!stillOpen) {
    await passRef(orgId, uid, albumId).set(pass);
    return expiresAt;
  }
  await db.runTransaction(async (tx) => {
    const now = await tx.get(albumsCol(orgId).doc(albumId));
    if (!now.exists || !stillOpen(now.data() as Album)) throw errors.notFound('Album');
    tx.set(passRef(orgId, uid, albumId), pass);
  });
  return expiresAt;
}

/**
 * Ends every pass to an album at once (taken back from members, or deleted), so no one keeps reading its photos until
 * their pass lapses. Safe to run again.
 */
export async function revokePasses(orgId: string, albumId: string): Promise<number> {
  let gone = 0;
  for (;;) {
    const page = await passesCol(orgId).where('albumId', '==', albumId).limit(400).get();
    if (page.empty) return gone;
    const batch = db.batch();
    for (const d of page.docs) batch.delete(d.ref);
    await batch.commit();
    gone += page.size;
  }
}

/** The albums job: passes that lapsed more than a day ago go (they open nothing already). */
export async function sweepPasses(now = Date.now()): Promise<number> {
  const run = await sweep('albums.passes', db.collectionGroup('albumPasses').where('expiresAt', '<', Timestamp.fromMillis(now - 86_400_000)), async (doc) => {
    await doc.ref.delete();
  });
  return run.changed;
}
