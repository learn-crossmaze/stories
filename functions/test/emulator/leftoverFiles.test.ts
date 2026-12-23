import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FILE_AREA_KEYS, areaFolder, filePath } from '../../src/core/files.js';
import { db } from '../../src/core/firebase.js';
import { bucket, downloadUrl } from '../../src/core/storage.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as files from '../../src/platform/files.js';
import { LEFTOVER_RULES, type Leftover, type ScanPage } from '../../src/platform/leftovers.js';
import { call, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

// Master control → Leftover files (platform/files.ts): files in the file register's places that no record owns any
// more are listed (nothing changed), then deleted on a Super Admin's confirmation, after the commit, each looked at
// again first; the deletion is in the platform's audit log. Synthetic data only.

let sa: TestUser, owner: TestUser;
let org: string;

const put = (path: string, text = 'x') => bucket().file(path).save(Buffer.from(text), { resumable: false, contentType: 'application/octet-stream' });
const exists = async (path: string) => (await bucket().file(path).exists())[0];
const scan = (by: TestUser, area: string, pageToken: string | null = null) => call<ScanPage>(files.leftoverFiles, by, { area, pageToken }, null);
const whyOf = (page: ScanPage) => Object.fromEntries(page.leftovers.map((l: Leftover) => [l.path, l.why]));
const deleteLeftovers = (by: TestUser, paths: string[], requestId?: string) => call<files.LeftoversDeleted>(files.deleteLeftoverFiles, by, { paths }, requestId);

const usedCover = filePath('cover', { bookId: 'book_used', file: 'a1.png' });
const replacedCover = filePath('cover', { bookId: 'book_used', file: 'old.png' });
const orphanCover = filePath('cover', { bookId: 'book_gone', file: 'b1.png' });
const strangeCover = 'covers/book_used/extra/c1.png';
const shownPicture = filePath('siteImage', { month: '2026-11', file: 'shown.jpg' });
const unshownPicture = filePath('siteImage', { month: '2026-11', file: 'unshown.jpg' });
let keptLetter: string, goneLetter: string, logo: string;

beforeEach(async () => {
  await resetEmulators();
  // Storage is not reset between test files: start from empty places.
  await Promise.all(FILE_AREA_KEYS.map((a) => bucket().deleteFiles({ prefix: areaFolder(a) })));
  LEFTOVER_RULES.minAgeHours = 0;
  sa = await createUser('sa@stories.test', { superAdmin: true });
  owner = await createUser('owner@library.test');
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });

  keptLetter = filePath('hrFile', { orgId: org, employeeId: 'emp_1', file: 'doc_kept.pdf' });
  goneLetter = filePath('hrFile', { orgId: org, employeeId: 'emp_1', file: 'doc_gone.pdf' });
  logo = filePath('logo', { orgId: org, file: 'logo1.png' });
  await Promise.all([
    db.doc('books/book_used').set({ title: 'Used', coverPath: usedCover }),
    db.doc(`orgs/${org}/employees/emp_1/documents/doc_kept`).set({ storagePath: keptLetter, status: 'VERIFIED' }),
    db.doc(`orgs/${org}`).update({ 'branding.logoPath': logo }),
    db.doc('sitePosts/post_1').set({ draft: { body: `<img src="${downloadUrl('demo-storymaze.firebasestorage.app', shownPicture, 't')}">` }, live: null }),
    ...[usedCover, replacedCover, orphanCover, strangeCover, shownPicture, unshownPicture, keptLetter, goneLetter, logo, 'elsewhere/not-ours.txt'].map((p) => put(p)),
  ]);
});

afterEach(() => {
  LEFTOVER_RULES.minAgeHours = 48;
  LEFTOVER_RULES.pageSize = 1000;
});

describe('leftover files', () => {
  it('lists the files no record owns, and why, changing nothing', async () => {
    const covers = await scan(sa, 'cover');
    expect(whyOf(covers)).toEqual({ [replacedCover]: 'NOT_USED', [orphanCover]: 'RECORD_GONE', [strangeCover]: 'UNKNOWN_NAME' });
    expect(covers).toMatchObject({ area: 'cover', inUse: 1, tooNew: 0, next: null });
    expect(whyOf(await scan(sa, 'siteImage'))).toEqual({ [unshownPicture]: 'NOT_USED' });
    expect(whyOf(await scan(sa, 'hrFile'))).toEqual({ [goneLetter]: 'RECORD_GONE' });
    expect((await scan(sa, 'logo')).leftovers).toEqual([]);
    // Listing deletes nothing; a file outside every place is never looked at.
    for (const p of [replacedCover, orphanCover, unshownPicture, goneLetter, 'elsewhere/not-ours.txt']) expect(await exists(p)).toBe(true);
  });

  it('leaves files newer than two days alone', async () => {
    LEFTOVER_RULES.minAgeHours = 48;
    const covers = await scan(sa, 'cover');
    expect(covers.leftovers).toEqual([]);
    expect(covers.tooNew).toBe(4);
    expect(await deleteLeftovers(sa, [orphanCover])).toMatchObject({ deleted: [], kept: { tooNew: 1 } });
    expect(await exists(orphanCover)).toBe(true);
  });

  it('goes a page at a time', async () => {
    LEFTOVER_RULES.pageSize = 2;
    const first = await scan(sa, 'cover');
    expect(first.next).not.toBeNull();
    const second = await scan(sa, 'cover', first.next);
    expect(second.next).toBeNull();
    expect(first.leftovers.length + second.leftovers.length).toBe(3);
    expect(first.inUse + second.inUse).toBe(1);
  });

  it('only Super Admins list or delete them', async () => {
    expect(await failure(scan(owner, 'cover'))).toBe('FORBIDDEN');
    expect(await failure(deleteLeftovers(owner, [orphanCover]))).toBe('FORBIDDEN');
    expect(await exists(orphanCover)).toBe(true);
    expect((await db.collection('platformAuditLogs').where('action', '==', 'files.leftovers.delete').get()).size).toBe(0);
  });

  it('deletes the confirmed leftovers after the commit, keeps files in use, and records it once', async () => {
    const requestId = randomUUID();
    const paths = [orphanCover, replacedCover, unshownPicture, goneLetter, usedCover, keptLetter, 'covers/book_gone/never.png'];
    const done = await deleteLeftovers(sa, paths, requestId);
    expect([...done.deleted].sort()).toEqual([orphanCover, replacedCover, unshownPicture, goneLetter].sort());
    expect(done.kept).toEqual({ inUse: 2, tooNew: 0, outside: 0, missing: 1 });
    for (const p of done.deleted) expect(await exists(p)).toBe(false);
    for (const p of [usedCover, keptLetter, shownPicture, logo]) expect(await exists(p)).toBe(true);

    // A replay answers the same and records nothing more.
    expect(await deleteLeftovers(sa, paths, requestId)).toEqual(done);
    const log = await db.collection('platformAuditLogs').where('action', '==', 'files.leftovers.delete').get();
    expect(log.size).toBe(1);
    expect(log.docs[0].data()).toMatchObject({
      actorUid: sa.uid,
      requestId,
      after: { files: 4, byArea: { cover: 2, siteImage: 1, hrFile: 1 }, byWhy: { RECORD_GONE: 2, NOT_USED: 2 }, kept: done.kept },
    });
    expect((log.docs[0].get('after.paths') as string[]).sort()).toEqual([...done.deleted].sort());
  });

  it('looks again before deleting: a file a record took meanwhile stays', async () => {
    expect(whyOf(await scan(sa, 'cover'))[orphanCover]).toBe('RECORD_GONE');
    await db.doc('books/book_gone').set({ title: 'Back again', coverPath: orphanCover });
    const done = await deleteLeftovers(sa, [orphanCover, replacedCover]);
    expect(done.deleted).toEqual([replacedCover]);
    expect(done.kept.inUse).toBe(1);
    expect(await exists(orphanCover)).toBe(true);
  });

  it('refuses a path that is not a stored file’s', async () => {
    expect(await failure(deleteLeftovers(sa, ['covers/../secrets.txt']))).toBe('INVALID_INPUT');
    expect(await failure(deleteLeftovers(sa, [orphanCover, orphanCover]))).toBe('INVALID_INPUT');
    expect(await exists(orphanCover)).toBe(true);
  });

  it('two Super Admins deleting the same files at once: both finish, the files are gone', async () => {
    const sa2 = await createUser('sa2@stories.test', { superAdmin: true });
    const results = await Promise.all([deleteLeftovers(sa, [orphanCover, replacedCover]), deleteLeftovers(sa2, [orphanCover, replacedCover])]);
    for (const r of results) expect(r.deleted.length + r.kept.missing).toBe(2);
    expect(await exists(orphanCover)).toBe(false);
    expect(await exists(replacedCover)).toBe(false);
  });
});
