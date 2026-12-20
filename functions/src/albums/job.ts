// The albums job (daily; docs/ALBUMS.md §5): albums whose event is older than the organization's setting are archived
// to save space (their full-size photos are deleted, the small copies stay so staff can still see what the event was),
// and passes that lapsed are cleared. Each organization and album on its own: one failing leaves the others.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { bucket } from '../core/storage.js';
import { albumMachine } from '../machines/albums.js';
import { type Album, albumsCol, archiveMonths, MAX_PHOTOS, photosCol } from './model.js';
import { sweepPasses } from './passes.js';

const SYSTEM = { actorUid: 'system' };

/** The day (YYYY-MM-DD, India) `months` months before `now`: albums whose event was before it are archived. */
export function archiveBefore(now: Date, months: number): string {
  const india = new Date(now.getTime() + 330 * 60_000);
  const d = new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth() - months, india.getUTCDate()));
  return d.toISOString().slice(0, 10);
}

/** Archives one album: the full-size files go after the records say so (a failure leaves files no record names, which the leftover-files tools find). */
async function archiveAlbum(orgId: string, albumId: string, before: string): Promise<boolean> {
  const ref = albumsCol(orgId).doc(albumId);
  const files = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const album = snap.data() as Album;
    // Read again in the transaction: a date changed or an album archived meanwhile is left alone.
    if (album.status === 'ARCHIVED' || album.eventDate >= before) return null;
    const photos = await tx.get(photosCol(orgId).where('albumId', '==', albumId).limit(MAX_PHOTOS));
    const paths = photos.docs.map((p) => p.get('path') as string | null).filter((p): p is string => !!p);
    for (const p of photos.docs) if (p.get('path')) tx.update(p.ref, { path: null });
    tx.update(ref, { status: albumMachine.assert(album.status, 'ARCHIVED', { action: 'album.archive' }), archivedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, SYSTEM, orgId, {
      action: 'album.archive',
      entityType: 'album',
      entityId: albumId,
      branchId: album.branchId,
      before: { status: album.status },
      after: { status: 'ARCHIVED', photosRemoved: paths.length },
    });
    return paths;
  });
  if (!files) return false;
  await Promise.all(files.map((p) => bucket().file(p).delete({ ignoreNotFound: true })));
  return true;
}

/** One organization's albums due to be archived, at branches where the module is on. */
export async function archiveOld(orgId: string, now = new Date(), on = jobGate('albums')): Promise<number> {
  const months = await archiveMonths(orgId);
  if (!months) return 0;
  const before = archiveBefore(now, months);
  const due = await albumsCol(orgId).where('status', 'in', ['DRAFT', 'PUBLISHED']).where('eventDate', '<', before).orderBy('eventDate').limit(200).get();
  let archived = 0;
  for (const d of due.docs) {
    if (!(await on(orgId, d.get('branchId') as string))) continue;
    try {
      if (await archiveAlbum(orgId, d.id, before)) archived += 1;
    } catch (e) {
      logger.error('album archive failed', { orgId, albumId: d.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return archived;
}

/** The daily job: every active organization, then the lapsed passes. */
export async function runAlbumsJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('albums');
  for (const org of orgs.docs) {
    await archiveOld(org.id, now, gate).catch((e: unknown) => logger.error('albums job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
  await sweepPasses(now.getTime());
}
