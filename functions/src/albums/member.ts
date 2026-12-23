// Event photo albums in the member area (docs/ALBUMS.md §3), and a member's answer about photos (D76): the member, or
// the parent whose account holds a child's membership, says yes or no in the member area; staff record an answer given
// at the counter. Albums reach a member when published at their home branch to everyone there or to their plan.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { requireModuleAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { ME_LIMITS } from '../members/limits.js';
import { requireOwner } from '../members/me.js';
import type { Member } from '../members/model.js';
import { issuePass } from './passes.js';
import { type Album, type AlbumPhoto, albumsCol, inAudience, iso, loadAlbum, MAX_PHOTOS, photosCol } from './model.js';

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Published albums a member sees at once (the newest events). */
const MEMBER_ALBUMS = 60;

/** The member, after checking the caller holds their membership and the module is on at their home branch. */
async function ownMember(actor: Actor, orgId: string, memberId: string) {
  const snap = await db.doc(`orgs/${orgId}/members/${memberId}`).get();
  if (!snap.exists) throw errors.notFound('Member');
  const member = snap.data() as Member;
  await requireOwner(actor, member, orgId);
  // Names a member, not a branch: the switch is checked at their home branch here.
  await requireModuleAt(orgId, 'albums', member.homeBranchId, actor);
  return member;
}

/** The plan of the member's current term (null: none running), which decides albums published to chosen plans. */
async function currentPlan(orgId: string, member: Member): Promise<string | null> {
  if (!member.activeSubscriptionId || member.status === 'CLOSED') return null;
  const sub = await db.doc(`orgs/${orgId}/subscriptions/${member.activeSubscriptionId}`).get();
  return sub.exists && sub.get('status') === 'ACTIVE' ? ((sub.get('planId') as string | undefined) ?? null) : null;
}

/** Whether an album reaches this member: published at their home branch, to everyone there or to their plan. */
const reaches = (album: Album, member: Member, planId: string | null) =>
  album.status === 'PUBLISHED' && album.branchId === member.homeBranchId && member.status !== 'CLOSED' && inAudience(album, planId);

/** The albums published to the member, newest event first. */
export const mine = query(
  'me-albums',
  z.strictObject({ orgId: id, memberId: id }),
  async ({ actor, input }) => {
    const member = await ownMember(actor, input.orgId, input.memberId);
    const planId = await currentPlan(input.orgId, member);
    const snap = await albumsCol(input.orgId).where('branchId', '==', member.homeBranchId).where('status', '==', 'PUBLISHED').orderBy('eventDate', 'desc').limit(MEMBER_ALBUMS).get();
    return {
      photosAllowed: member.photosAllowed !== false,
      albums: snap.docs
        .filter((d) => reaches(d.data() as Album, member, planId))
        .map((d) => {
          const a = d.data() as Album;
          return { id: d.id, title: a.title, eventDate: a.eventDate, description: a.description, photoCount: a.photoCount, publishedAt: iso(a.publishedAt) };
        }),
    };
  },
  { limit: ME_LIMITS.albums },
);

/**
 * One published album's photos, with a pass to them for a few hours (albums/passes.ts). Who else is tagged is never
 * shown to members; a photo the member is tagged in says so.
 */
export const one = query(
  'me-album',
  z.strictObject({ orgId: id, memberId: id, albumId: id }),
  async ({ actor, input }) => {
    const member = await ownMember(actor, input.orgId, input.memberId);
    const { album } = await loadAlbum(null, input.orgId, input.albumId);
    // An album that does not reach the member reads as not there, whatever it is.
    const planId = await currentPlan(input.orgId, member);
    if (!reaches(album, member, planId)) throw errors.notFound('Album');
    const photos = await photosCol(input.orgId).where('albumId', '==', input.albumId).orderBy('addedAt').limit(MAX_PHOTOS).get();
    actor.assertDecided();
    // Checked again as the pass is written: an album taken back meanwhile leaves no pass behind.
    const pass = await issuePass(input.orgId, actor.uid, input.albumId, album.branchId, (now) => reaches(now, member, planId));
    return {
      album: { id: input.albumId, title: album.title, eventDate: album.eventDate, description: album.description, photoCount: album.photoCount },
      photos: photos.docs.map((p) => {
        const ph = p.data() as AlbumPhoto;
        // An archived album is never published, so every photo here still has its full-size file.
        return { id: p.id, path: ph.path, thumbPath: ph.thumbPath, width: ph.width, height: ph.height, caption: ph.caption, you: (ph.memberIds ?? []).includes(input.memberId) };
      }),
      passExpiresAt: pass.toISOString(),
    };
  },
  { limit: ME_LIMITS.album },
);

/** Records a member's answer about photos, audited with who gave it; nothing written when it is already the answer. */
function setAnswer(tx: Transaction, actor: Actor, requestId: string, orgId: string, memberId: string, member: Member, allowed: boolean, by: 'MEMBER' | 'STAFF', why: string | null) {
  const before = member.photosAllowed !== false;
  if (before === allowed) return { memberId, photosAllowed: allowed, changed: false };
  tx.update(db.doc(`orgs/${orgId}/members/${memberId}`), { photosAllowed: allowed, photosAnsweredAt: FieldValue.serverTimestamp(), photosAnsweredBy: by, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), orgId, {
    action: 'member.photoConsent',
    entityType: 'member',
    entityId: memberId,
    branchId: member.homeBranchId,
    reason: why,
    before: { photosAllowed: before },
    after: { photosAllowed: allowed, by },
  });
  return { memberId, photosAllowed: allowed, changed: true };
}

/** The member (or the parent for a child) says yes or no to photos of them in the branch's albums. */
export const setMine = command(
  'me-photoConsent',
  z.strictObject({ orgId: id, memberId: id, allowed: z.boolean() }),
  async ({ actor, input, requestId }, tx) => {
    const ref = db.doc(`orgs/${input.orgId}/members/${input.memberId}`);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Member');
    const member = snap.data() as Member;
    await requireOwner(actor, member, input.orgId, tx);
    await requireModuleAt(input.orgId, 'albums', member.homeBranchId, actor);
    return setAnswer(tx, actor, requestId, input.orgId, input.memberId, member, input.allowed, 'MEMBER', null);
  },
  null,
  { limit: ME_LIMITS.photoConsent },
);

/** Staff record a member's answer about photos given at the counter or on a form (at the member's home branch). */
export const setForMember = command('albums-setConsent', z.strictObject({ orgId: id, memberId: id, allowed: z.boolean(), reason: reason.optional() }), async ({ actor, input, requestId }, tx) => {
  const ref = db.doc(`orgs/${input.orgId}/members/${input.memberId}`);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Member');
  const member = snap.data() as Member;
  await actor.require('albums.manage', input.orgId, member.homeBranchId, tx);
  await requireModuleAt(input.orgId, 'albums', member.homeBranchId, actor);
  return setAnswer(tx, actor, requestId, input.orgId, input.memberId, member, input.allowed, 'STAFF', input.reason ?? null);
});
