// Event photo albums (docs/ALBUMS.md): what is stored and the rules shared by the staff and member actions.
import { type DocumentReference, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { AlbumStatus } from '../machines/albums.js';

/** Photos one album holds: a whole event, and few enough that deleting the album fits one transaction. */
export const MAX_PHOTOS = 300;
/** Members tagged on one photo. */
export const MAX_TAGS = 30;
/** Plans an album can be published to (empty: every member of the branch). */
export const MAX_PLANS = 20;
/**
 * The largest photo and small copy accepted, in bytes. The console makes photos at most 1600 pixels a side (a JPEG of
 * a few hundred KB) and small copies 480 pixels before sending them; these limits leave room for a detailed picture.
 */
export const MAX_PHOTO_BYTES = 2_500_000;
export const MAX_THUMB_BYTES = 300_000;
/** How long a pass to an album's photos lasts (albums/passes.ts): long enough to look through it, short if it leaks. */
export const PASS_HOURS = 3;
/** The standard: albums are archived 12 months after their event (0: never). */
export const DEFAULT_ARCHIVE_MONTHS = 12;

export interface Album {
  branchId: string;
  title: string;
  /** The event's day (YYYY-MM-DD, India). */
  eventDate: string;
  description: string;
  status: AlbumStatus;
  /** Who sees it once published: members of the branch on these plans (empty: every member of the branch). */
  planIds: string[];
  photoCount: number;
  /** The photo shown on the album's card (null: none yet). */
  coverPhotoId: string | null;
  coverThumbPath: string | null;
  createdBy: string;
  publishedAt?: Timestamp | null;
  publishedBy?: string | null;
  archivedAt?: Timestamp | null;
}

export interface AlbumPhoto {
  albumId: string;
  branchId: string;
  /** The photo (null once its album is archived) and its small copy, in the file register (core/files.ts). */
  path: string | null;
  thumbPath: string;
  width: number;
  height: number;
  bytes: number;
  caption: string;
  /** Members tagged in it (for the consent check and their own albums). */
  memberIds: string[];
  addedBy: string;
}

export const albumsCol = (orgId: string) => db.collection(`orgs/${orgId}/albums`);
export const photosCol = (orgId: string) => db.collection(`orgs/${orgId}/albumPhotos`);
export const passesCol = (orgId: string) => db.collection(`orgs/${orgId}/albumPasses`);
export const passRef = (orgId: string, uid: string, albumId: string) => passesCol(orgId).doc(`${uid}_${albumId}`);
export const settingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/albums`);

/** The day key (YYYY-MM-DD) an album's event fell on. */
export const eventDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date');

/** The organization's album settings: how many months after its event an album is archived (0: never). */
export async function archiveMonths(orgId: string, tx?: Transaction): Promise<number> {
  const snap = tx ? await tx.get(settingsRef(orgId)) : await settingsRef(orgId).get();
  const months = snap.get('archiveAfterMonths') as number | undefined;
  return typeof months === 'number' && Number.isInteger(months) && months >= 0 ? months : DEFAULT_ARCHIVE_MONTHS;
}

/** An album read in a transaction, or as it is now (null; not found: refused). */
export async function loadAlbum(tx: Pick<Transaction, 'get'> | null, orgId: string, albumId: string): Promise<{ ref: DocumentReference; snap: DocumentSnapshot; album: Album }> {
  const ref = albumsCol(orgId).doc(albumId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Album');
  return { ref, snap, album: snap.data() as Album };
}

/** A photo read in a transaction (not found: refused). */
export async function loadPhoto(tx: Pick<Transaction, 'get'>, orgId: string, photoId: string): Promise<{ ref: DocumentReference; photo: AlbumPhoto }> {
  const ref = photosCol(orgId).doc(photoId);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Photo');
  return { ref, photo: snap.data() as AlbumPhoto };
}

/** Photos are added, changed and removed only while the album is a draft: nothing reaches members by an upload. */
export function requireDraft(album: Pick<Album, 'status'>) {
  if (album.status === 'ARCHIVED') throw errors.conflict('ALBUM_ARCHIVED');
  if (album.status === 'PUBLISHED') throw errors.conflict('ALBUM_PUBLISHED');
}

/** Whether a member on `planId` (null: no current plan) is in an album's audience. */
export const inAudience = (album: Pick<Album, 'planIds'>, planId: string | null) => album.planIds.length === 0 || (!!planId && album.planIds.includes(planId));

/** A member's answer about photos: absent means yes (D76). */
export const saidNoToPhotos = (member: DocumentSnapshot): boolean => member.get('photosAllowed') === false;

/** An ISO time, or null. */
export const iso = (t: unknown) => (t instanceof Timestamp ? t.toDate().toISOString() : null);
