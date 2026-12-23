import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import * as albums from '../../src/albums/albums.js';
import { archiveOld, runAlbumsJob } from '../../src/albums/job.js';
import * as mine from '../../src/albums/member.js';
import { issuePass } from '../../src/albums/passes.js';
import * as photos from '../../src/albums/photos.js';
import * as plans from '../../src/billing/plans.js';
import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import { bucket } from '../../src/core/storage.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Event photo albums (docs/ALBUMS.md): made and filled at a branch, checked against members' answers about photos,
// published to the branch's members, seen in the member area through passes the Storage rules check, archived by the job.

let sa: TestUser, owner: TestUser, bm: TestUser, lib: TestUser, northLib: TestUser, finance: TestUser;
let org: string, central: string, north: string;

const jpeg = (fill = 7, size = 4000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, fill)]).toString('base64');
const phone = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const get = async (p: string) => (await db.doc(`orgs/${org}/${p}`).get()).data()!;
/** The refusal's reason and the plain words people see. */
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
  );
const exists = async (path: string) => (await bucket().file(path).exists())[0];

const register = async (fullName: string, extra: Record<string, unknown> = {}, by = lib, branchId = central) =>
  (await call<{ memberId: string }>(members.register, by, { orgId: org, homeBranchId: branchId, fullName, dob: '1990-05-01', phone: phone(), address, ...extra })).memberId;
const newAlbum = (extra: Record<string, unknown> = {}, by = lib, requestId?: string) =>
  call<{ albumId: string }>(albums.save, by, { orgId: org, branchId: central, title: 'Summer story week', eventDate: '2026-12-10', description: 'Readings and crafts', ...extra }, requestId).then(
    (r) => r.albumId,
  );
const addPhoto = (albumId: string, by = lib, extra: Record<string, unknown> = {}) =>
  call<{ photoId: string; photoCount: number }>(photos.add, by, { orgId: org, albumId, image: jpeg(), thumb: jpeg(3, 500), width: 1600, height: 1200, ...extra });
const publish = (albumId: string, by = bm, extra: Record<string, unknown> = {}) => call<{ status: string }>(albums.publish, by, { orgId: org, albumId, ...extra });

/** Reads a stored file as the Firebase Storage API answers a browser signed in as `uid` (the emulator takes an unsigned token). */
async function readAs(uid: string | null, path: string) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const token = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({
    iss: 'https://securetoken.google.com/demo-storymaze',
    aud: 'demo-storymaze',
    sub: uid,
    user_id: uid,
    iat: now,
    exp: now + 3600,
    auth_time: now,
    firebase: { sign_in_provider: 'password' },
  })}.`;
  const url = `http://${process.env.FIREBASE_STORAGE_EMULATOR_HOST}/v0/b/${bucket().name}/o/${encodeURIComponent(path)}?alt=media`;
  return (await fetch(url, { headers: uid ? { Authorization: `Bearer ${token}` } : {} })).status;
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, bm, lib, northLib, finance] = await Promise.all(['owner', 'bm', 'lib', 'northlib', 'finance'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  const grant = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  await grant(finance, ['FINANCE_ADMIN'], ['*']);
});

describe('making, filling and publishing an album', () => {
  it('a branch’s staff make and fill it; the consent check stops publishing until confirmed; all audited', async () => {
    // Another branch's staff, and someone who doesn't keep albums, can't make one here.
    expect(await failure(newAlbum({}, northLib))).toBe('FORBIDDEN');
    expect(await failure(newAlbum({}, finance))).toBe('FORBIDDEN');
    expect(await failure(newAlbum({ title: 'x' }))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    const albumId = await newAlbum({}, lib, requestId);
    expect(await newAlbum({}, lib, requestId)).toBe(albumId); // replayed, not made twice
    expect((await db.collection(`orgs/${org}/albums`).get()).size).toBe(1);
    expect(await get(`albums/${albumId}`)).toMatchObject({ status: 'DRAFT', branchId: central, photoCount: 0, planIds: [] });

    // Nothing to publish yet.
    expect(await failure(publish(albumId))).toBe('ALBUM_EMPTY');

    // A photo and its small copy, stored at places in the file register; anything but an image is refused in plain words.
    const first = await addPhoto(albumId);
    const photo = await get(`albumPhotos/${first.photoId}`);
    expect(photo.path).toBe(`albums/${org}/${albumId}/${first.photoId}.jpg`);
    expect(photo.thumbPath).toBe(`album-thumbs/${org}/${albumId}/${first.photoId}.jpg`);
    expect([await exists(photo.path), await exists(photo.thumbPath)]).toEqual([true, true]);
    expect(await get(`albums/${albumId}`)).toMatchObject({ photoCount: 1, coverPhotoId: first.photoId });
    const bad = await refusal(call(photos.add, lib, { orgId: org, albumId, image: Buffer.from('not an image at all').toString('base64'), thumb: jpeg(), width: 10, height: 10 }));
    expect(bad).toMatchObject({ reason: 'INVALID_INPUT', message: 'The photo must be a JPEG, PNG or WebP image.' });
    expect(await failure(addPhoto(albumId, northLib))).toBe('FORBIDDEN');

    // Ravi's parent said no to photos at the counter; tagging him warns at once.
    const asha = await register('Asha Rao');
    const ravi = await register('Ravi Kumar');
    const northMember = await register('Neel Shah', {}, northLib, north);
    expect(await failure(call(mine.setForMember, northLib, { orgId: org, memberId: ravi, allowed: false }))).toBe('FORBIDDEN');
    expect(await call(mine.setForMember, lib, { orgId: org, memberId: ravi, allowed: false, reason: 'Parent asked at the counter' })).toMatchObject({ photosAllowed: false, changed: true });
    expect(await call(mine.setForMember, lib, { orgId: org, memberId: ravi, allowed: false })).toMatchObject({ changed: false });
    expect(await get(`members/${ravi}`)).toMatchObject({ photosAllowed: false, photosAnsweredBy: 'STAFF' });
    const [consentEntry] = await expectDetailsApart(org, 'member.photoConsent', 'members.view');
    expect(consentEntry.after).toMatchObject({ photosAllowed: false, by: 'STAFF' });

    const tagged = await call<{ saidNo: { memberId: string; name: string }[] }>(photos.update, lib, { orgId: org, photoId: first.photoId, caption: 'Story circle', memberIds: [asha, ravi] });
    expect(tagged.saidNo).toEqual([{ memberId: ravi, name: 'Ravi Kumar' }]);
    expect(await failure(call(photos.update, lib, { orgId: org, photoId: first.photoId, caption: '', memberIds: [northMember] }))).toBe('INVALID_INPUT');

    // Librarians fill albums; publishing is for the branch's seniors.
    expect(await failure(publish(albumId, lib))).toBe('FORBIDDEN');
    expect(await refusal(publish(albumId))).toMatchObject({ reason: 'NO_PHOTO_CONSENT', message: expect.stringContaining('Ravi Kumar said no to photos') });
    const check = await call<{ tagged: { count: number; members: { memberId: string; photos: number }[] }; saidNoAtBranch: number }>(albums.consent, bm, { orgId: org, albumId }, null);
    expect(check).toEqual({ tagged: { count: 1, members: [{ memberId: ravi, name: 'Ravi Kumar', code: expect.any(String), photos: 1 }] }, saidNoAtBranch: 1 });

    expect(await publish(albumId, bm, { confirmNoConsent: true })).toEqual({ status: 'PUBLISHED' });
    const [published] = await expectDetailsApart(org, 'album.publish', 'albums.view');
    expect(published.after).toMatchObject({ status: 'PUBLISHED', taggedWithoutConsent: 1, confirmed: true });

    // A published album is not changed by uploads: taken back first.
    expect(await failure(publish(albumId))).toBe('ALBUM_PUBLISHED');
    expect(await failure(addPhoto(albumId))).toBe('ALBUM_PUBLISHED');
    expect(await failure(call(albums.unpublish, lib, { orgId: org, albumId }))).toBe('FORBIDDEN');
    expect(await call(albums.unpublish, bm, { orgId: org, albumId, reason: 'A photo to remove' })).toEqual({ status: 'DRAFT', albumId });
    expect(await failure(call(albums.unpublish, bm, { orgId: org, albumId }))).toBe('ALBUM_NOT_PUBLISHED');
    await expectDetailsApart(org, 'album.create', 'albums.view');
    await expectDetailsApart(org, 'album.photo.add', 'albums.view');
    await expectDetailsApart(org, 'album.photo.tag', 'albums.view');
  });

  it('staff of the branch open it with its tagged members; others are refused; the list is the branch’s', async () => {
    const albumId = await newAlbum();
    await addPhoto(albumId);
    const opened = await call<{ album: { id: string }; photos: unknown[]; passExpiresAt: string }>(albums.get, lib, { orgId: org, albumId }, null);
    expect(opened.photos).toHaveLength(1);
    expect(new Date(opened.passExpiresAt).getTime()).toBeGreaterThan(Date.now() + 2 * 3_600_000);
    expect(await get(`albumPasses/${lib.uid}_${albumId}`)).toMatchObject({ albumId, branchId: central });
    expect(await failure(call(albums.get, northLib, { orgId: org, albumId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(albums.list, northLib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    expect((await call<{ albums: { id: string }[] }>(albums.list, lib, { orgId: org, branchId: central }, null)).albums.map((a) => a.id)).toEqual([albumId]);
    expect((await call<{ albums: unknown[] }>(albums.list, northLib, { orgId: org, branchId: north }, null)).albums).toEqual([]);
  });

  it('two staff adding photos at once both count; two publishing at once publish it once', async () => {
    const albumId = await newAlbum();
    const [a, b] = await Promise.all([addPhoto(albumId, lib), addPhoto(albumId, bm)]);
    expect(a.photoId).not.toBe(b.photoId);
    expect(await get(`albums/${albumId}`)).toMatchObject({ photoCount: 2 });
    const results = await Promise.allSettled([publish(albumId, bm), publish(albumId, owner)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await failure(Promise.reject((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason))).toBe('ALBUM_PUBLISHED');
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'album.publish').get()).size).toBe(1);
  });

  it('removing a photo and deleting an album take their files', async () => {
    const albumId = await newAlbum();
    const one = await addPhoto(albumId);
    const two = await addPhoto(albumId);
    const p1 = await get(`albumPhotos/${one.photoId}`);
    await call(photos.remove, lib, { orgId: org, photoId: one.photoId });
    expect([await exists(p1.path), await exists(p1.thumbPath)]).toEqual([false, false]);
    // The cover moves to the photo still there.
    expect(await get(`albums/${albumId}`)).toMatchObject({ photoCount: 1, coverPhotoId: two.photoId });

    expect(await failure(call(albums.remove, lib, { orgId: org, albumId, reason: 'Made by mistake' }))).toBe('FORBIDDEN');
    expect(await failure(call(albums.remove, bm, { orgId: org, albumId, reason: '' }))).toBe('INVALID_INPUT');
    await call(albums.get, lib, { orgId: org, albumId }, null);
    await call(albums.remove, bm, { orgId: org, albumId, reason: 'Made by mistake' });
    expect((await db.doc(`orgs/${org}/albums/${albumId}`).get()).exists).toBe(false);
    expect((await db.collection(`orgs/${org}/albumPasses`).where('albumId', '==', albumId).get()).size).toBe(0);
    expect((await db.collection(`orgs/${org}/albumPhotos`).get()).size).toBe(0);
    expect((await bucket().getFiles({ prefix: `albums/${org}/${albumId}/` }))[0]).toHaveLength(0);
    const [entry] = await expectDetailsApart(org, 'album.delete', 'albums.view');
    expect(entry.before).toMatchObject({ title: 'Summer story week', photos: 1 });
  });
});

describe('in the member area', () => {
  it('members of the branch see published albums (to everyone or their plan) through a pass the Storage rules check', async () => {
    const ashaId = await register('Asha Rao', { email: 'asha@stories.test' });
    await register('Neel Shah', { email: 'neel@stories.test' }, northLib, north);
    const [asha, neel, stranger] = await Promise.all(['asha', 'neel', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
    await call(me.overview, asha, {}, null);
    await call(me.overview, neel, {}, null);
    const neelId = (await db.collection(`orgs/${org}/members`).where('fullName', '==', 'Neel Shah').get()).docs[0].id;

    const albumId = await newAlbum();
    const { photoId } = await addPhoto(albumId);
    await call(photos.update, lib, { orgId: org, photoId, caption: 'Story circle', memberIds: [ashaId] });
    const list = () => call<{ albums: { id: string }[]; photosAllowed: boolean }>(mine.mine, asha, { orgId: org, memberId: ashaId }, null);
    // A draft reaches nobody.
    expect((await list()).albums).toEqual([]);
    expect(await failure(call(mine.one, asha, { orgId: org, memberId: ashaId, albumId }, null))).toBe('NOT_FOUND');

    await publish(albumId);
    expect(await list()).toMatchObject({ photosAllowed: true, albums: [{ id: albumId }] });
    const opened = await call<{ photos: Record<string, unknown>[] }>(mine.one, asha, { orgId: org, memberId: ashaId, albumId }, null);
    // Members see whether they are in a photo, never who else is.
    expect(opened.photos).toEqual([expect.objectContaining({ id: photoId, you: true, caption: 'Story circle' })]);
    expect(opened.photos[0]).not.toHaveProperty('memberIds');
    // Someone else's membership, and a member of another branch, see nothing.
    expect(await failure(call(mine.mine, stranger, { orgId: org, memberId: ashaId }, null))).toBe('FORBIDDEN');
    expect((await call<{ albums: unknown[] }>(mine.mine, neel, { orgId: org, memberId: neelId }, null)).albums).toEqual([]);
    expect(await failure(call(mine.one, neel, { orgId: org, memberId: neelId, albumId }, null))).toBe('NOT_FOUND');

    // The files open for whoever holds a pass, signed in; no one else (no address works without signing in).
    const photo = await get(`albumPhotos/${photoId}`);
    expect(await readAs(asha.uid, photo.thumbPath)).toBe(200);
    expect(await readAs(asha.uid, photo.path)).toBe(200);
    expect(await readAs(neel.uid, photo.thumbPath)).toBe(403);
    expect(await readAs(null, photo.path)).toBe(403);
    // A pass that lapsed opens nothing.
    await db.doc(`orgs/${org}/albumPasses/${asha.uid}_${albumId}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
    expect(await readAs(asha.uid, photo.path)).toBe(403);

    // Published to a plan Asha isn't on: it no longer reaches her.
    const planId = (
      await call<{ planId: string }>(plans.create, sa, {
        orgId: org,
        name: 'Reader Two',
        options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
        depositMinor: 0,
        maxSimultaneousBooks: 2,
        audiences: ['ADULTS'],
      })
    ).planId;
    // Taken back, it closes at once for everyone who opened it (a pass would otherwise last its hours).
    await call(mine.one, asha, { orgId: org, memberId: ashaId, albumId }, null);
    expect(await readAs(asha.uid, photo.path)).toBe(200);
    await call(albums.unpublish, bm, { orgId: org, albumId });
    expect((await db.doc(`orgs/${org}/albumPasses/${asha.uid}_${albumId}`).get()).exists).toBe(false);
    expect(await readAs(asha.uid, photo.path)).toBe(403);
    await publish(albumId, bm, { planIds: [planId] });
    expect((await list()).albums).toEqual([]);
  });

  it('a member opening an album just as it is taken back is left no pass', async () => {
    const ashaId = await register('Asha Rao', { email: 'asha@stories.test' });
    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    const albumId = await newAlbum();
    await addPhoto(albumId);
    await publish(albumId);
    const stillPublished = (a: { status: string }) => a.status === 'PUBLISHED';
    // The member's read saw it published; it is taken back before the pass is written: no pass, and "not found".
    await db.doc(`orgs/${org}/albums/${albumId}`).update({ status: 'DRAFT' });
    expect(await failure(issuePass(org, asha.uid, albumId, central, stillPublished))).toBe('NOT_FOUND');
    expect((await db.doc(`orgs/${org}/albumPasses/${asha.uid}_${albumId}`).get()).exists).toBe(false);
    // Opening it and taking it back at once: whichever comes first, no pass is left once both are done.
    await db.doc(`orgs/${org}/albums/${albumId}`).update({ status: 'PUBLISHED' });
    await Promise.allSettled([call(mine.one, asha, { orgId: org, memberId: ashaId, albumId }, null), call(albums.unpublish, bm, { orgId: org, albumId })]);
    expect((await get(`albums/${albumId}`)).status).toBe('DRAFT');
    expect((await db.doc(`orgs/${org}/albumPasses/${asha.uid}_${albumId}`).get()).exists).toBe(false);
  });

  it('a member (or the parent for a child) says no to photos, once per change, audited', async () => {
    const ashaId = await register('Asha Rao', { email: 'asha@stories.test' });
    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    const requestId = randomUUID();
    const first = await call(mine.setMine, asha, { orgId: org, memberId: ashaId, allowed: false }, requestId);
    expect(first).toMatchObject({ photosAllowed: false, changed: true });
    expect(await call(mine.setMine, asha, { orgId: org, memberId: ashaId, allowed: false }, requestId)).toEqual(first);
    expect(await get(`members/${ashaId}`)).toMatchObject({ photosAllowed: false, photosAnsweredBy: 'MEMBER' });
    expect((await call<{ photosAllowed: boolean }>(mine.mine, asha, { orgId: org, memberId: ashaId }, null)).photosAllowed).toBe(false);
    const other = await createUser('other@stories.test');
    expect(await failure(call(mine.setMine, other, { orgId: org, memberId: ashaId, allowed: true }))).toBe('FORBIDDEN');
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.photoConsent').get()).size).toBe(1);
  });
});

describe('archiving and the switch', () => {
  it('the job archives albums older than the setting: full-size photos go, small copies stay', async () => {
    const old = await newAlbum({ eventDate: '2025-06-01' });
    const recent = await newAlbum({ eventDate: '2026-11-01' });
    const { photoId } = await addPhoto(old);
    await addPhoto(recent);
    const photo = await get(`albumPhotos/${photoId}`);

    // Only those who publish at every branch change the setting.
    expect(await failure(call(albums.saveSettings, bm, { orgId: org, archiveAfterMonths: 0 }))).toBe('FORBIDDEN');
    await call(albums.saveSettings, owner, { orgId: org, archiveAfterMonths: 0 });
    expect(await archiveOld(org, new Date('2026-12-19T06:00:00Z'))).toBe(0);
    await call(albums.saveSettings, owner, { orgId: org, archiveAfterMonths: 12 });
    expect(await call(albums.settings, lib, { orgId: org }, null)).toEqual({ archiveAfterMonths: 12, standard: 12 });

    // Off at the branch: left alone.
    await call(modules.set, sa, { orgId: org, branchId: central, states: { albums: 'OFF' } });
    expect(await archiveOld(org, new Date('2026-12-19T06:00:00Z'))).toBe(0);
    // The router refuses the branch's calls while it is off.
    expect(await failure(call(fns.api, lib, { action: 'albums-list', orgId: org, branchId: central }, null))).toBe('MODULE_OFF');
    await call(modules.set, sa, { orgId: org, branchId: central, states: { albums: 'ON' } });

    expect(await archiveOld(org, new Date('2026-12-19T06:00:00Z'))).toBe(1);
    expect(await get(`albums/${old}`)).toMatchObject({ status: 'ARCHIVED' });
    expect(await get(`albums/${recent}`)).toMatchObject({ status: 'DRAFT' });
    expect(await get(`albumPhotos/${photoId}`)).toMatchObject({ path: null, thumbPath: photo.thumbPath });
    expect([await exists(photo.path), await exists(photo.thumbPath)]).toEqual([false, true]);
    // Run again: nothing more.
    expect(await archiveOld(org, new Date('2026-12-19T06:00:00Z'))).toBe(0);
    const entries = await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'album.archive').get();
    expect(entries.size).toBe(1);

    // An archived album is not changed or published.
    expect(await failure(newAlbum({ albumId: old, branchId: undefined }))).toBe('ALBUM_ARCHIVED');
    expect(await failure(publish(old))).toBe('ALBUM_ARCHIVED');

    // Passes that lapsed long ago are cleared by the daily run.
    await db.doc(`orgs/${org}/albumPasses/someone_${recent}`).set({ uid: 'someone', albumId: recent, branchId: central, expiresAt: Timestamp.fromMillis(Date.now() - 3 * 86_400_000) });
    await runAlbumsJob(new Date());
    expect((await db.doc(`orgs/${org}/albumPasses/someone_${recent}`).get()).exists).toBe(false);
  });
});
