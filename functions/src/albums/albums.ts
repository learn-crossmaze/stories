// Event photo albums, the staff side (docs/ALBUMS.md): making an album at a branch, the consent check, publishing it
// to members (all of the branch's, or those on chosen plans), taking it back, deleting it, and the organization's
// archive setting. Photos are added and tagged in photos.ts; members see published albums through member.ts.
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { everyBranch } from '../core/everyBranch.js';
import { areaFolder } from '../core/files.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, type Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { bucket } from '../core/storage.js';
import { albumMachine } from '../machines/albums.js';
import { issuePass, revokePasses } from './passes.js';
import { type Album, type AlbumPhoto, albumsCol, archiveMonths, DEFAULT_ARCHIVE_MONTHS, eventDate, iso, loadAlbum, MAX_PHOTOS, MAX_PLANS, photosCol, saidNoToPhotos, settingsRef } from './model.js';

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Most tagged members the consent check names (the count is always complete). */
const CONSENT_LISTED = 50;

function albumRow(d: DocumentSnapshot) {
  const a = d.data() as Album & { createdAt?: unknown; updatedAt?: unknown };
  return {
    id: d.id,
    branchId: a.branchId,
    title: a.title,
    eventDate: a.eventDate,
    description: a.description,
    status: a.status,
    planIds: a.planIds ?? [],
    photoCount: a.photoCount ?? 0,
    coverPhotoId: a.coverPhotoId ?? null,
    coverThumbPath: a.coverThumbPath ?? null,
    publishedAt: iso(a.publishedAt),
    archivedAt: iso(a.archivedAt),
    createdAt: iso(a.createdAt),
  };
}

// ------------------------------------------------------------------ listing and opening

/**
 * The albums of a branch, newest event first. `branchId` null: every branch's ("All branches", D181), for someone who
 * sees albums at every branch, leaving out branches where Albums is off.
 */
export const list = query('albums-list', z.strictObject({ orgId: id, branchId: id.nullable() }), async ({ actor, input }) => {
  const shows = input.branchId ? null : await everyBranch(actor, input.orgId, 'albums.view', 'albums');
  if (input.branchId) await actor.require('albums.view', input.orgId, input.branchId);
  const q = input.branchId ? albumsCol(input.orgId).where('branchId', '==', input.branchId) : albumsCol(input.orgId);
  const snap = await q.orderBy('eventDate', 'desc').limit(200).get();
  return { albums: snap.docs.filter((d) => !shows || shows(d.get('branchId') as string)).map(albumRow) };
});

/** Reads members by id, a page at a time (getAll takes many, but one call should stay small). */
async function readMembers(orgId: string, ids: string[], get: (refs: FirebaseFirestore.DocumentReference[]) => Promise<DocumentSnapshot[]> = (r) => db.getAll(...r)) {
  const out: DocumentSnapshot[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const refs = ids.slice(i, i + 100).map((m) => db.doc(`orgs/${orgId}/members/${m}`));
    if (refs.length) out.push(...(await get(refs)));
  }
  return out;
}

/**
 * One album with its photos, the members tagged in them (and whether each said no to photos), for staff who see the
 * branch's albums. Opening it gives the caller a pass to its photos for a few hours (albums/passes.ts), which the
 * Storage rules check.
 */
export const get = query('albums-get', z.strictObject({ orgId: id, albumId: id }), async ({ actor, input }) => {
  const { album, snap } = await loadAlbum(null, input.orgId, input.albumId);
  await actor.require('albums.view', input.orgId, album.branchId);
  const photos = await photosCol(input.orgId).where('albumId', '==', input.albumId).orderBy('addedAt').limit(MAX_PHOTOS).get();
  const tagged = [...new Set(photos.docs.flatMap((p) => (p.get('memberIds') as string[] | undefined) ?? []))];
  const members = await readMembers(input.orgId, tagged);
  // The pass is written after the permission check (a query that writes decides first).
  actor.assertDecided();
  const pass = await issuePass(input.orgId, actor.uid, input.albumId, album.branchId);
  return {
    album: albumRow(snap),
    photos: photos.docs.map((p) => {
      const ph = p.data() as AlbumPhoto;
      return { id: p.id, path: ph.path, thumbPath: ph.thumbPath, width: ph.width, height: ph.height, caption: ph.caption, memberIds: ph.memberIds ?? [] };
    }),
    tagged: members.filter((m) => m.exists).map((m) => ({ memberId: m.id, name: (m.get('fullName') as string) ?? '', code: (m.get('code') as string) ?? '', saidNo: saidNoToPhotos(m) })),
    passExpiresAt: pass.toISOString(),
  };
});

// ------------------------------------------------------------------ making and changing

const albumFields = {
  title: z.string().trim().min(3).max(100),
  eventDate,
  description: z.string().trim().max(1000).default(''),
};

/** Makes an album for an event at a branch (a draft), or changes its title, date or description (not once archived). */
export const save = command(
  'albums-save',
  z.strictObject({ orgId: id, albumId: id.optional(), branchId: id.optional(), ...albumFields }).refine((v) => !!v.albumId !== !!v.branchId, 'names an album to change, or a branch for a new one'),
  async ({ actor, input, requestId }, tx) => {
    const { orgId, albumId, branchId, ...fields } = input;
    if (albumId) {
      const { ref, album } = await loadAlbum(tx, orgId, albumId);
      await actor.require('albums.manage', orgId, album.branchId, tx);
      if (album.status === 'ARCHIVED') throw errors.conflict('ALBUM_ARCHIVED');
      tx.update(ref, { ...fields, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
      recordAudit(tx, doer(actor, requestId), orgId, {
        action: 'album.update',
        entityType: 'album',
        entityId: albumId,
        branchId: album.branchId,
        before: { title: album.title, eventDate: album.eventDate },
        after: { title: fields.title, eventDate: fields.eventDate },
      });
      return { albumId };
    }
    await actor.require('albums.manage', orgId, branchId!, tx);
    const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
    if (!branch.exists) throw errors.notFound('Branch');
    if (branch.get('status') === 'ARCHIVED') throw errors.conflict('BRANCH_ARCHIVED');
    const ref = albumsCol(orgId).doc();
    const album: Album = { branchId: branchId!, ...fields, status: albumMachine.start('DRAFT'), planIds: [], photoCount: 0, coverPhotoId: null, coverThumbPath: null, createdBy: actor.uid };
    tx.create(ref, { ...album, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), orgId, { action: 'album.create', entityType: 'album', entityId: ref.id, branchId, after: { title: fields.title, eventDate: fields.eventDate } });
    return { albumId: ref.id };
  },
);

// ------------------------------------------------------------------ the consent check and publishing

/** The members tagged in an album's photos who said no to photos (read in `get`'s way: a transaction or plain reads). */
async function taggedWithoutConsent(orgId: string, albumId: string, tx?: Transaction) {
  const q = photosCol(orgId).where('albumId', '==', albumId).limit(MAX_PHOTOS);
  const photos = tx ? await tx.get(q) : await q.get();
  const tagged = [...new Set(photos.docs.flatMap((p) => (p.get('memberIds') as string[] | undefined) ?? []))];
  const members = await readMembers(orgId, tagged, tx ? (refs) => tx.getAll(...refs) : undefined);
  const no = members.filter((m) => m.exists && saidNoToPhotos(m));
  return {
    count: no.length,
    members: no.slice(0, CONSENT_LISTED).map((m) => ({
      memberId: m.id,
      name: (m.get('fullName') as string) ?? '',
      code: (m.get('code') as string) ?? '',
      photos: photos.docs.filter((p) => ((p.get('memberIds') as string[] | undefined) ?? []).includes(m.id)).length,
    })),
  };
}

/**
 * Before publishing: the members tagged in the album who said no to photos (each with how many photos they are in),
 * and how many members of the branch said no in all, for whoever publishes to check the photos for them too.
 */
export const consent = query('albums-consent', z.strictObject({ orgId: id, albumId: id }), async ({ actor, input }) => {
  const { album } = await loadAlbum(null, input.orgId, input.albumId);
  await actor.require('albums.publish', input.orgId, album.branchId);
  const [tagged, branchNo] = await Promise.all([
    taggedWithoutConsent(input.orgId, input.albumId),
    db.collection(`orgs/${input.orgId}/members`).where('homeBranchId', '==', album.branchId).where('photosAllowed', '==', false).count().get(),
  ]);
  return { tagged, saidNoAtBranch: branchNo.data().count };
});

/**
 * Publishes an album to the branch's members (all of them, or those on the plans chosen). Refused while members tagged
 * in it said no to photos, unless whoever publishes confirms they have permission for this album (NO_PHOTO_CONSENT);
 * the confirmation is audited with how many there were.
 */
export const publish = command(
  'albums-publish',
  z.strictObject({ orgId: id, albumId: id, planIds: z.array(id).max(MAX_PLANS).default([]), confirmNoConsent: z.boolean().default(false) }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, album } = await loadAlbum(tx, input.orgId, input.albumId);
    await actor.require('albums.publish', input.orgId, album.branchId, tx);
    if (album.status === 'ARCHIVED') throw errors.conflict('ALBUM_ARCHIVED');
    if (album.status === 'PUBLISHED') throw errors.conflict('ALBUM_PUBLISHED', 'This album is already published.');
    if (!album.photoCount) throw errors.conflict('ALBUM_EMPTY');
    const planIds = [...new Set(input.planIds)];
    const plans = planIds.length ? await tx.getAll(...planIds.map((p) => db.doc(`orgs/${input.orgId}/plans/${p}`))) : [];
    if (plans.some((p) => !p.exists)) throw errors.notFound('Plan');
    const no = await taggedWithoutConsent(input.orgId, input.albumId, tx);
    if (no.count && !input.confirmNoConsent) {
      const names = no.members
        .slice(0, 5)
        .map((m) => m.name)
        .join(', ');
      throw errors.conflict(
        'NO_PHOTO_CONSENT',
        `${names}${no.count > 5 ? ` and ${no.count - 5} more` : ''} said no to photos. Remove those photos or tags, or confirm you have their permission for this album.`,
        'confirmNoConsent',
      );
    }
    tx.update(ref, {
      status: albumMachine.assert(album.status, 'PUBLISHED', { action: 'album.publish' }),
      planIds,
      publishedAt: FieldValue.serverTimestamp(),
      publishedBy: actor.uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'album.publish',
      entityType: 'album',
      entityId: input.albumId,
      branchId: album.branchId,
      before: { status: album.status },
      after: { status: 'PUBLISHED', planIds, photos: album.photoCount, ...(no.count ? { taggedWithoutConsent: no.count, confirmed: true } : {}) },
    });
    return { status: 'PUBLISHED' as const };
  },
);

/** Takes a published album back from members (a draft again, to change it or for good). */
export const unpublish = command(
  'albums-unpublish',
  z.strictObject({ orgId: id, albumId: id, reason: reason.optional() }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, album } = await loadAlbum(tx, input.orgId, input.albumId);
    await actor.require('albums.publish', input.orgId, album.branchId, tx);
    if (album.status !== 'PUBLISHED') throw errors.conflict('ALBUM_NOT_PUBLISHED');
    tx.update(ref, { status: albumMachine.assert(album.status, 'DRAFT', { action: 'album.unpublish' }), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'album.unpublish',
      entityType: 'album',
      entityId: input.albumId,
      branchId: album.branchId,
      reason: input.reason ?? null,
      before: { status: 'PUBLISHED' },
      after: { status: 'DRAFT' },
    });
    return { status: 'DRAFT' as const, albumId: input.albumId };
  },
  // Members' passes would otherwise open the photos for up to PASS_HOURS more; staff get a new one when they reopen it.
  async (r, ctx) => {
    await revokePasses(ctx.orgId, r.albumId);
  },
);

/** Every stored file of an album goes with it: its photos' folder and its small copies'. */
export const albumFolders = (orgId: string, albumId: string) => [`${areaFolder('albumPhoto')}${orgId}/${albumId}/`, `${areaFolder('albumThumb')}${orgId}/${albumId}/`];

/** Deletes the files under each folder (safe to run again: what is gone stays gone). */
export async function deleteFolders(folders: readonly string[]) {
  for (const prefix of folders) await bucket().deleteFiles({ prefix, force: true });
}

/**
 * Deletes an album, its photos and their stored files (after the commit), with a reason. For an album made by mistake
 * or one the branch no longer wants members to have; the audit keeps its title, date and how many photos it had.
 */
export const remove = command(
  'albums-delete',
  z.strictObject({ orgId: id, albumId: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, album } = await loadAlbum(tx, input.orgId, input.albumId);
    await actor.require('albums.publish', input.orgId, album.branchId, tx);
    const photos = await tx.get(
      photosCol(input.orgId)
        .where('albumId', '==', input.albumId)
        .limit(MAX_PHOTOS + 1),
    );
    for (const p of photos.docs) tx.delete(p.ref);
    tx.delete(ref);
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'album.delete',
      entityType: 'album',
      entityId: input.albumId,
      branchId: album.branchId,
      reason: input.reason,
      before: { title: album.title, eventDate: album.eventDate, status: album.status, photos: photos.size },
      after: null,
    });
    return { albumId: input.albumId, folders: albumFolders(input.orgId, input.albumId) };
  },
  // The files, once the album is gone (D24); a failure is left for the leftover-files tools, which find files no record owns.
  async (r, ctx) => {
    await revokePasses(ctx.orgId, r.albumId);
    await deleteFolders(r.folders);
  },
);

// ------------------------------------------------------------------ settings

/** The organization's album settings. */
export const settings = query('albums-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms } = await actor.permissions(input.orgId);
  if (!perms.has('albums.view') && !perms.has('albums.publish')) throw errors.forbidden();
  return { archiveAfterMonths: await archiveMonths(input.orgId), standard: DEFAULT_ARCHIVE_MONTHS };
});

/** How many months after its event an album is archived (0: never). The organization's: for those who publish at every branch. */
export const saveSettings = command('albums-saveSettings', z.strictObject({ orgId: id, archiveAfterMonths: z.number().int().min(0).max(120) }), async ({ actor, input, requestId }, tx) => {
  await actor.require('albums.publish', input.orgId, ALL_BRANCHES, tx);
  const before = await archiveMonths(input.orgId, tx);
  tx.set(settingsRef(input.orgId), { archiveAfterMonths: input.archiveAfterMonths, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'album.settings',
    entityType: 'config',
    entityId: 'albums',
    before: { archiveAfterMonths: before },
    after: { archiveAfterMonths: input.archiveAfterMonths },
  });
  return { archiveAfterMonths: input.archiveAfterMonths };
});
