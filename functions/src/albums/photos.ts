// An album's photos (docs/ALBUMS.md §2): added while the album is a draft, each with a small copy for the grid, both
// made smaller in the browser before they are sent and stored in Cloud Storage at a place in the file register (no
// public address, no download token: albums/passes.ts). Tagging members on a photo warns at once about any who said
// no to photos; publishing checks them all again (albums.ts).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { bucket, IMAGE_TYPES, saveFile } from '../core/storage.js';
import { type AlbumPhoto, loadAlbum, loadPhoto, MAX_PHOTO_BYTES, MAX_PHOTOS, MAX_TAGS, MAX_THUMB_BYTES, photosCol, requireDraft, saidNoToPhotos } from './model.js';

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
const base64Of = (bytes: number) =>
  z
    .string()
    .min(8)
    .max(Math.ceil((bytes * 4) / 3) + 4);

/** An image sent as base64, recognised by its first bytes (never by the name or type the browser gave). */
function imageOf(base64: string, max: number, what: string) {
  const bytes = Buffer.from(base64, 'base64');
  const kind = IMAGE_TYPES.find((t) => t.matches(bytes));
  if (!kind) throw errors.invalid(`The ${what} must be a JPEG, PNG or WebP image.`, what === 'photo' ? 'image' : 'thumb');
  if (bytes.length > max) throw errors.invalid(`The ${what} is too large.`, what === 'photo' ? 'image' : 'thumb');
  return { bytes, kind };
}

interface Staged {
  photoId: string;
  path: string;
  thumbPath: string;
  bytes: number;
}

const addSchema = z.strictObject({
  orgId: id,
  albumId: id,
  /** The photo, made at most 1600 pixels a side in the browser. */
  image: base64Of(MAX_PHOTO_BYTES),
  /** Its small copy for the grid (about 480 pixels a side). */
  thumb: base64Of(MAX_THUMB_BYTES),
  width: z.number().int().min(1).max(10_000),
  height: z.number().int().min(1).max(10_000),
  caption: z.string().trim().max(200).default(''),
});

/**
 * Adds a photo to a draft album. Both files are stored before the transaction under a new random name (and deleted if
 * the change does not commit); the photo's record, the album's count and its cover are written in it.
 */
export const add = command<typeof addSchema, { photoId: string; photoCount: number }, Staged>(
  'albums-addPhoto',
  addSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const staged = prepared!;
    const { ref, album } = await loadAlbum(tx, input.orgId, input.albumId);
    await actor.require('albums.manage', input.orgId, album.branchId, tx);
    requireDraft(album);
    if (album.photoCount >= MAX_PHOTOS) throw errors.conflict('ALBUM_FULL');
    const photo: AlbumPhoto = {
      albumId: input.albumId,
      branchId: album.branchId,
      path: staged.path,
      thumbPath: staged.thumbPath,
      width: input.width,
      height: input.height,
      bytes: staged.bytes,
      caption: input.caption,
      memberIds: [],
      addedBy: actor.uid,
    };
    tx.create(photosCol(input.orgId).doc(staged.photoId), { ...photo, addedAt: FieldValue.serverTimestamp() });
    tx.update(ref, {
      photoCount: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
      ...(album.coverPhotoId ? {} : { coverPhotoId: staged.photoId, coverThumbPath: staged.thumbPath }),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'album.photo.add',
      entityType: 'album',
      entityId: input.albumId,
      branchId: album.branchId,
      after: { photoId: staged.photoId, bytes: staged.bytes },
    });
    return { photoId: staged.photoId, photoCount: album.photoCount + 1 };
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      // Checked first, read-only: a step before the transaction decides who is asking before it stores anything.
      const { album } = await loadAlbum(null, input.orgId, input.albumId);
      await actor.require('albums.manage', input.orgId, album.branchId);
      requireDraft(album);
      const image = imageOf(input.image, MAX_PHOTO_BYTES, 'photo');
      const thumb = imageOf(input.thumb, MAX_THUMB_BYTES, 'small copy');
      const photoId = photosCol(input.orgId).doc().id;
      const path = filePath('albumPhoto', { orgId: input.orgId, albumId: input.albumId, file: `${photoId}.${image.kind.ext}` });
      const thumbPath = filePath('albumThumb', { orgId: input.orgId, albumId: input.albumId, file: `${photoId}.${thumb.kind.ext}` });
      const meta = { cacheControl: 'private, max-age=86400' };
      await saveFile(path, image.bytes, { contentType: image.kind.type, metadata: meta });
      await saveFile(thumbPath, thumb.bytes, { contentType: thumb.kind.type, metadata: meta });
      return { photoId, path, thumbPath, bytes: image.bytes.length };
    },
    discard: async (staged) => {
      await Promise.all([staged.path, staged.thumbPath].map((p) => bucket().file(p).delete({ ignoreNotFound: true })));
    },
  },
);

/**
 * Changes a photo's caption and the members tagged in it (members of the album's branch). The answer names any tagged
 * member who said no to photos, for the screen to warn at once; publishing asks again (albums.ts `publish`).
 */
export const update = command(
  'albums-updatePhoto',
  z.strictObject({ orgId: id, photoId: id, caption: z.string().trim().max(200), memberIds: z.array(id).max(MAX_TAGS) }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, photo } = await loadPhoto(tx, input.orgId, input.photoId);
    const { album } = await loadAlbum(tx, input.orgId, photo.albumId);
    await actor.require('albums.manage', input.orgId, album.branchId, tx);
    requireDraft(album);
    const memberIds = [...new Set(input.memberIds)];
    const members = memberIds.length ? await tx.getAll(...memberIds.map((m) => db.doc(`orgs/${input.orgId}/members/${m}`))) : [];
    if (members.some((m) => !m.exists)) throw errors.notFound('Member');
    if (members.some((m) => m.get('homeBranchId') !== album.branchId)) throw errors.invalid('Tag members of this album’s branch only.', 'memberIds');
    tx.update(ref, { caption: input.caption, memberIds, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'album.photo.tag',
      entityType: 'album',
      entityId: photo.albumId,
      branchId: album.branchId,
      before: { memberIds: photo.memberIds },
      after: { photoId: input.photoId, memberIds },
    });
    const saidNo = members.filter(saidNoToPhotos).map((m) => ({ memberId: m.id, name: (m.get('fullName') as string) ?? '' }));
    return { photoId: input.photoId, saidNo };
  },
);

/** Removes a photo from a draft album; its files are deleted once the change commits. */
export const remove = command(
  'albums-removePhoto',
  z.strictObject({ orgId: id, photoId: id }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, photo } = await loadPhoto(tx, input.orgId, input.photoId);
    const { ref: albumRef, album } = await loadAlbum(tx, input.orgId, photo.albumId);
    await actor.require('albums.manage', input.orgId, album.branchId, tx);
    requireDraft(album);
    // A new cover when this one was it: the next photo still in the album, if any.
    const others = album.coverPhotoId === input.photoId ? await tx.get(photosCol(input.orgId).where('albumId', '==', photo.albumId).orderBy('addedAt').limit(2)) : null;
    const next = others?.docs.find((d) => d.id !== input.photoId) ?? null;
    tx.delete(ref);
    tx.update(albumRef, {
      photoCount: FieldValue.increment(-1),
      updatedAt: FieldValue.serverTimestamp(),
      ...(others ? { coverPhotoId: next?.id ?? null, coverThumbPath: (next?.get('thumbPath') as string | undefined) ?? null } : {}),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'album.photo.remove',
      entityType: 'album',
      entityId: photo.albumId,
      branchId: album.branchId,
      before: { photoId: input.photoId, memberIds: photo.memberIds },
      after: null,
    });
    return { photoId: input.photoId, files: [photo.path, photo.thumbPath].filter((p): p is string => !!p) };
  },
  // Its files, once the record is gone (safe to run again).
  async (r) => {
    await Promise.all(r.files.map((p) => bucket().file(p).delete({ ignoreNotFound: true })));
  },
);
