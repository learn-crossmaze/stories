import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as branches from '../../src/organization/branches.js';
import * as numbering from '../../src/organization/numbering.js';
import * as catalog from '../../src/catalogue/books.js';
import * as covers from '../../src/catalogue/covers.js';
import * as bookLookup from '../../src/catalogue/lookup.js';
import * as circ from '../../src/circulation/circulation.js';
import * as res from '../../src/circulation/reservations.js';
import * as xfer from '../../src/circulation/transfers.js';
import { db } from '../../src/core/firebase.js';
import * as copies from '../../src/inventory/copies.js';
import * as locations from '../../src/inventory/locations.js';
import * as shelving from '../../src/inventory/shelve.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as orgs from '../../src/organization/orgs.js';
import * as roles from '../../src/organization/roles.js';
import * as staff from '../../src/organization/staff.js';
import * as deposits from '../../src/billing/deposits.js';
import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import { prorate, quoteValidUntil } from '../../src/billing/upgrade.js';
import { expireDueSubscriptions } from '../../src/billing/sweep.js';
import { clearSwitchboardCache } from '../../src/messaging/whatsapp.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser, withDetails } from './helpers.js';

let sa: TestUser, lib: TestUser, lib2: TestUser, fin: TestUser, fin2: TestUser, bm: TestUser;
let org: string, central: string, north: string, authorId: string, bookId: string, planId: string;

const path = (p: string) => db.doc(`orgs/${org}/${p}`);
const get = async (p: string) => (await path(p).get()).data()!;

async function grant(u: TestUser, roles: string[], branchIds: string[]) {
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
}
async function newBook(title: string, isbn = '') {
  return (
    await call<{ bookId: string }>(catalog.create, sa, {
      title,
      isbn,
      authorIds: [authorId],
      language: 'en',
      genres: ['FICTION'],
      ageGroup: 'ADULTS',
      readingLevel: 'INTERMEDIATE',
    })
  ).bookId;
}
async function acquire(book: string, quantity: number, branchId = central) {
  return (await call<{ codes: string[] }>(copies.acquire, lib, { orgId: org, branchId, bookId: book, quantity, acquisitionCostMinor: 39900 })).codes;
}
async function register(fullName: string, extra: Record<string, unknown> = {}) {
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  return (await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName, dob: '1990-05-01', phone, ...extra })).memberId;
}
async function subscribe(memberId: string, plan = planId) {
  const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId: plan });
  await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
  return subscriptionId;
}
const issue = (memberId: string, barcodes: string[], by = lib) => call(circ.issue, by, { orgId: org, branchId: central, memberId, barcodes });
const giveBack = (barcodes: string[]) => call(circ.returnCopies, lib, { orgId: org, branchId: central, barcodes });

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [lib, lib2, fin, fin2, bm] = await Promise.all(['lib', 'lib2', 'fin', 'fin2', 'bm'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await grant(lib, ['LIBRARIAN'], [central, north]);
  await grant(lib2, ['LIBRARIAN'], [central]);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(fin, ['FINANCE_ADMIN'], ['*']);
  await grant(fin2, ['FINANCE_ADMIN'], ['*']);
  authorId = (await call<{ id: string }>(catalog.authors.create, sa, { name: 'Robert Louis Stevenson' })).id;
  bookId = await newBook('Treasure Island', '978-0-306-40615-7');
  planId = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Monthly Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 100000,
      maxSimultaneousBooks: 2,
      audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
    })
  ).planId;
});

describe('M1.1 catalogue', () => {
  it('allocates sequential codes and rejects duplicate ISBNs (ISBN-10 or 13)', async () => {
    const second = await newBook('Kidnapped');
    expect((await db.doc(`books/${bookId}`).get()).get('code')).toBe('BOOK-000001');
    expect((await db.doc(`books/${second}`).get()).get('code')).toBe('BOOK-000002');
    expect(await failure(newBook('Duplicate', '0306406152'))).toBe('DUPLICATE_ISBN');
    expect(await failure(newBook('Bad', '9780306406158'))).toBe('INVALID_INPUT');
  });

  it('only head office can edit the shared catalogue', async () => {
    const ho = await createUser('ho@stories.test');
    await grant(ho, ['BRANCH_OWNER'], ['*']);
    await call(catalog.authors.create, ho, { name: 'Jules Verne' });
    expect(await failure(call(catalog.authors.create, fin, { name: 'Someone' }))).toBe('FORBIDDEN');
    const fran = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Franchise', type: 'FRANCHISE' })).orgId;
    const fo = await createUser('fo@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: fran, email: fo.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
    expect(await failure(call(catalog.authors.create, fo, { name: 'Someone' }))).toBe('FORBIDDEN');
  });

  it('catalogue editors (a role of the organization’s own) edit, restore and delete archived titles; titles with history stay', async () => {
    const cm = await createUser('cm@stories.test');
    const { roleId } = await call<{ roleId: string }>(roles.save, sa, {
      orgId: org,
      name: 'Catalogue Editor',
      permissions: ['books.view', 'books.create', 'books.edit', 'books.delete'],
      branchIds: ['*'],
      wholeOrg: true,
    });
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: cm.email, roles: [], customRoles: [roleId], branchIds: ['*'] });
    const spare = await newBook('Kidnapped', '9780141441900');
    await call(catalog.archive, cm, { bookId: spare, reason: 'Duplicate entry' });

    // Archived titles can still be corrected, then restored or deleted.
    await call(catalog.update, cm, {
      bookId: spare,
      title: 'Kidnapped (1886)',
      isbn: '9780141441900',
      authorIds: [authorId],
      language: 'en',
      genres: ['FICTION'],
      ageGroup: 'ADULTS',
      readingLevel: 'INTERMEDIATE',
    });
    expect((await db.doc(`books/${spare}`).get()).get('title')).toBe('Kidnapped (1886)');
    expect(await failure(call(catalog.remove, lib, { bookId: spare, reason: 'Not needed' }))).toBe('FORBIDDEN');
    await call(catalog.restore, cm, { bookId: spare });
    expect((await db.doc(`books/${spare}`).get()).get('status')).toBe('ACTIVE');
    expect(await failure(call(catalog.remove, cm, { bookId: spare, reason: 'Not needed' }))).toBe('BOOK_NOT_ARCHIVED');
    await call(catalog.archive, cm, { bookId: spare, reason: 'Duplicate entry' });
    await call(catalog.remove, cm, { bookId: spare, reason: 'Duplicate entry' });
    expect((await db.doc(`books/${spare}`).get()).exists).toBe(false);
    expect((await db.doc('isbnIndex/9780141441900').get()).exists).toBe(false);
    await newBook('Kidnapped again', '9780141441900'); // the ISBN is free again

    // A title a library stocked keeps its history: it can be archived but not deleted.
    await acquire(bookId, 1);
    await call(catalog.archive, cm, { bookId, reason: 'Out of print' });
    expect(await failure(call(catalog.remove, cm, { bookId, reason: 'Out of print' }))).toBe('BOOK_IN_USE');
    // The book page explains why, counting copies in every status (retired ones too) across all libraries.
    const copyId = (await db.collection(`orgs/${org}/copies`).where('bookId', '==', bookId).get()).docs[0].id;
    await call(copies.retire, bm, { orgId: org, copyId, reason: 'Worn out' });
    const usage = await call<{ summary: string | null; copies: { total: number } }>(catalog.usage, cm, { bookId }, null);
    expect(usage.summary).toBe('1 copy (1 retired)');
    expect((await call<{ summary: string | null }>(catalog.usage, cm, { bookId: await newBook('Unused') }, null)).summary).toBeNull();
    expect(await failure(call(catalog.usage, lib, { bookId }, null))).toBe('FORBIDDEN');

    // Senior librarians may add titles but not delete them; the role belongs to its organization.
    expect(await failure(call(catalog.remove, bm, { bookId, reason: 'Out of print' }))).toBe('FORBIDDEN');
    const fran = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Franchise', type: 'FRANCHISE' })).orgId;
    expect(await failure(call(staff.setRoles, sa, { reason: 'Given for the test', orgId: fran, email: cm.email, roles: [], customRoles: [roleId], branchIds: ['*'] }))).toBe('FORBIDDEN');
  });

  it('keeps denormalized author names and search tokens fresh after a rename', async () => {
    await call(catalog.authors.rename, sa, { id: authorId, name: 'R. L. Stevenson' });
    const book = (await db.doc(`books/${bookId}`).get()).data()!;
    expect(book.authorNames).toEqual(['R. L. Stevenson']);
    expect(book.searchTokens).toEqual(expect.arrayContaining(['treasure', 'stevenson', '9780306406157']));
  });

  it('refreshes names on every book of a prolific author, page by page', async () => {
    const total = catalog.REFRESH_PAGE + 50;
    for (let start = 0; start < total; start += 450) {
      const batch = db.batch();
      for (let i = start; i < Math.min(total, start + 450); i++) {
        batch.set(db.collection('books').doc(), {
          title: `Volume ${i}`,
          subtitle: '',
          keywords: [],
          code: `BOOK-9${String(i).padStart(5, '0')}`,
          isbn: null,
          status: 'ACTIVE',
          authorIds: [authorId],
          authorNames: ['Robert Louis Stevenson'],
          publisherId: null,
          categoryIds: [],
          categoryNames: [],
        });
      }
      await batch.commit();
    }
    await call(catalog.authors.rename, sa, { id: authorId, name: 'R. L. Stevenson' });
    const stale = await db.collection('books').where('authorNames', 'array-contains', 'Robert Louis Stevenson').count().get();
    expect(stale.data().count).toBe(0);
    const fresh = await db.collection('books').where('authorNames', 'array-contains', 'R. L. Stevenson').count().get();
    expect(fresh.data().count).toBe(total + 1);
    const one = (await db.collection('books').where('code', '==', 'BOOK-900007').get()).docs[0].data();
    expect(one.searchTokens).toEqual(expect.arrayContaining(['volume', 'stevenson', 'book']));
  });
});

describe('book covers', () => {
  // 1×1 PNG
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const exists = (path: string) =>
    covers
      .bucket()
      .file(path)
      .exists()
      .then(([e]) => e);

  it('stores the image, replaces the old file and can remove the cover', async () => {
    const first = await call<{ coverUrl: string }>(covers.setCover, sa, { bookId, image: png });
    const book = (await db.doc(`books/${bookId}`).get()).data()!;
    expect(first.coverUrl).toContain(encodeURIComponent(book.coverPath));
    expect(book.coverPath).toMatch(new RegExp(`^covers/${bookId}/.+\\.png$`));
    expect(await exists(book.coverPath)).toBe(true);
    const res = await fetch(first.coverUrl);
    expect(res.status).toBe(200);

    await call(covers.setCover, sa, { bookId, image: png });
    const second = (await db.doc(`books/${bookId}`).get()).get('coverPath');
    expect(second).not.toBe(book.coverPath);
    expect(await exists(book.coverPath)).toBe(false);

    await call(covers.setCover, sa, { bookId, image: null });
    expect((await db.doc(`books/${bookId}`).get()).get('coverUrl')).toBeNull();
    expect(await exists(second)).toBe(false);
  });

  it('only catalogue editors may change covers, and only images are accepted', async () => {
    expect(await failure(call(covers.setCover, fin, { bookId, image: png }))).toBe('FORBIDDEN');
    expect(await failure(call(covers.setCover, sa, { bookId, image: Buffer.from('<svg onload=alert(1)>').toString('base64') }))).toBe('INVALID_INPUT');
  });

  it('uploads once per request, and removes the upload when the change is not saved', async () => {
    const requestId = randomUUID();
    const a = await call<{ coverUrl: string }>(covers.setCover, sa, { bookId, image: png }, requestId);
    const b = await call<{ coverUrl: string }>(covers.setCover, sa, { bookId, image: png }, requestId);
    expect(b.coverUrl).toBe(a.coverUrl);
    expect((await db.doc(`books/${bookId}`).get()).get('coverPath')).toBe(`covers/${bookId}/${requestId}.png`);
    const audit = await db.collection('platformAuditLogs').where('action', '==', 'book.cover.set').get();
    expect(audit.size).toBe(1);

    // The saving transaction fails (e.g. contention): the file just uploaded is deleted, the old cover stays.
    const real = db.runTransaction.bind(db);
    let n = 0;
    vi.spyOn(db, 'runTransaction').mockImplementation(((fn: never, opts?: never) => (++n === 2 ? Promise.reject(new Error('aborted')) : real(fn, opts))) as never);
    const other = randomUUID();
    await failure(call(covers.setCover, sa, { bookId, image: png }, other));
    vi.restoreAllMocks();
    expect(await exists(`covers/${bookId}/${other}.png`)).toBe(false);
    expect((await db.doc(`books/${bookId}`).get()).get('coverPath')).toBe(`covers/${bookId}/${requestId}.png`);
    expect(await exists(`covers/${bookId}/${requestId}.png`)).toBe(true);
  });
});

describe('branch managers add titles', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  it('may add books, authors and a missing cover, but not edit the catalogue', async () => {
    const { id: author } = await call<{ id: string }>(catalog.authors.create, bm, { name: 'Ruskin Bond' });
    const { bookId: added } = await call<{ bookId: string }>(catalog.create, bm, {
      title: 'The Blue Umbrella',
      authorIds: [author],
      language: 'en',
      genres: ['FICTION'],
      ageGroup: 'CHILDREN',
      readingLevel: 'BEGINNER',
    });
    expect((await db.doc(`books/${added}`).get()).get('title')).toBe('The Blue Umbrella');
    await call(covers.setCover, bm, { bookId: added, image: png });
    expect((await db.doc(`books/${added}`).get()).get('coverUrl')).toBeTruthy();

    // Changing or removing a cover, editing a title and renaming authors stay with head office.
    expect(await failure(call(covers.setCover, bm, { bookId: added, image: png }))).toBe('FORBIDDEN');
    expect(await failure(call(covers.setCover, bm, { bookId: added, image: null }))).toBe('FORBIDDEN');
    expect(await failure(call(catalog.update, bm, { bookId: added, title: 'Changed', authorIds: [author], language: 'en', genres: ['FICTION'], ageGroup: 'CHILDREN', readingLevel: 'BEGINNER' }))).toBe(
      'FORBIDDEN',
    );
    expect(await failure(call(catalog.authors.rename, bm, { id: author, name: 'R. Bond' }))).toBe('FORBIDDEN');
    // Librarians still can't add titles.
    expect(await failure(call(catalog.authors.create, fin, { name: 'Someone Else' }))).toBe('FORBIDDEN');
  });
});

describe('book details lookup', () => {
  const realFetch = globalThis.fetch;
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000, 7)]);
  /** Fakes the two public catalogues (and a cover host); everything else, e.g. the Storage emulator, is real. */
  function fakeInternet(opts: { google?: unknown; openLibrary?: unknown; down?: boolean } = {}) {
    const seen: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const host = new URL(url).hostname;
      if (!['www.googleapis.com', 'openlibrary.org', 'covers.openlibrary.org'].includes(host)) return realFetch(input, init);
      seen.push(url);
      if (opts.down) throw new TypeError('fetch failed');
      if (host === 'covers.openlibrary.org') return new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
      return Response.json(host === 'openlibrary.org' ? (opts.openLibrary ?? { docs: [] }) : (opts.google ?? { totalItems: 0 }));
    });
    return seen;
  }
  afterEach(() => vi.restoreAllMocks());

  it('searches both catalogues, merges results and flags titles already in the catalogue', async () => {
    const seen = fakeInternet({
      google: { items: [{ volumeInfo: { title: 'Treasure Island', authors: ['Robert Louis Stevenson'], industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780306406157' }] } }] },
      openLibrary: { docs: [{ title: 'Kidnapped', author_name: ['Robert Louis Stevenson'], first_publish_year: 1886, cover_i: 1 }] },
    });
    const res = await call<{ candidates: { title: string; existingBookId: string | null }[] }>(bookLookup.lookup, sa, { q: 'stevenson' }, null);
    expect(res.candidates.map((c) => [c.title, c.existingBookId])).toEqual([
      ['Treasure Island', bookId],
      ['Kidnapped', null],
    ]);
    expect(seen.some((u) => u.includes('q=stevenson'))).toBe(true);

    const byIsbn = fakeInternet();
    await call(bookLookup.lookup, sa, { q: '0-306-40615-2' }, null);
    expect(byIsbn.find((u) => u.includes('googleapis'))).toContain('isbn%3A9780306406157');
    expect(byIsbn.find((u) => u.includes('openlibrary'))).toContain('isbn=9780306406157');
  });

  it('is for catalogue editors only, and says so plainly when the catalogues are unreachable', async () => {
    fakeInternet({ down: true });
    expect(await failure(call(bookLookup.lookup, fin, { q: 'stevenson' }, null))).toBe('FORBIDDEN');
    expect(await failure(call(bookLookup.lookup, sa, { q: 'stevenson' }, null))).toBe('LOOKUP_UNAVAILABLE');
  });

  it('imports a cover by URL from the public catalogues only', async () => {
    fakeInternet();
    await call(covers.setCover, sa, { bookId, imageUrl: 'https://covers.openlibrary.org/b/id/1-L.jpg' });
    const path = (await db.doc(`books/${bookId}`).get()).get('coverPath');
    expect(path).toMatch(/\.jpg$/);
    expect(await failure(call(covers.setCover, sa, { bookId, imageUrl: 'https://example.com/cover.jpg' }))).toBe('INVALID_INPUT');
    expect(await failure(call(covers.setCover, sa, { bookId, imageUrl: 'http://covers.openlibrary.org/b/id/1-L.jpg' }))).toBe('INVALID_INPUT');
  });
});

describe('M1.2 inventory', () => {
  it('creates coded copies with unique barcodes and counts availability', async () => {
    const codes = await acquire(bookId, 3);
    expect(codes).toEqual(['BK000001-CP01', 'BK000001-CP02', 'BK000001-CP03']);
    expect(await failure(call(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: 1, acquisitionCostMinor: 0, barcodes: ['BK000001-CP02'] }))).toBe('DUPLICATE_BARCODE');
    const a = await call<{ branches: { branchId: string; available: number; total: number }[] }>(copies.availability, lib, { orgId: org, bookId }, null);
    expect(a.branches).toEqual([{ branchId: central, branchName: 'Central', available: 3, total: 3 }]);
  });

  it('shows every branch holding each search result and locates copies held elsewhere', async () => {
    const other = await newBook('Kidnapped');
    await acquire(bookId, 2);
    const [northCode] = await acquire(bookId, 1, north);
    await acquire(other, 1, north);
    const many = await call<{ books: Record<string, { branchName: string; available: number; total: number }[]> }>(copies.availabilityMany, lib2, { orgId: org, bookIds: [bookId, other] }, null);
    expect(many.books[bookId].map((a) => [a.branchName, a.available, a.total])).toEqual([
      ['Central', 2, 2],
      ['North', 1, 1],
    ]);
    expect(many.books[other].map((a) => a.branchName)).toEqual(['North']);

    // lib2 works at Central only: they can't open North's copy, but can find out where it is.
    const found = await call<{ bookTitle: string; currentBranchName: string; status: string; canOpen: boolean }>(copies.locate, lib2, { orgId: org, code: northCode.toLowerCase() }, null);
    expect(found).toMatchObject({ bookTitle: 'Treasure Island', currentBranchName: 'North', status: 'AVAILABLE', canOpen: false });
    expect((await call<{ canOpen: boolean }>(copies.locate, lib, { orgId: org, code: northCode }, null)).canOpen).toBe(true);
    expect(await failure(call(copies.locate, lib2, { orgId: org, code: 'NOPE-1' }, null))).toBe('NOT_FOUND');
    const outsider = await createUser('outsider@stories.test');
    expect(await failure(call(copies.locate, outsider, { orgId: org, code: northCode }, null))).toBe('FORBIDDEN');
  });

  it('retiring keeps the copy and its history; retired copies never return', async () => {
    const [code] = await acquire(bookId, 1);
    const copyId = (await db.doc(`orgs/${org}/barcodes/${code}`).get()).get('copyId');
    expect(await failure(call(copies.retire, lib, { orgId: org, copyId, reason: 'Worn out' }))).toBe('FORBIDDEN');
    await call(copies.retire, bm, { orgId: org, copyId, reason: 'Worn out' });
    const copy = await get(`copies/${copyId}`);
    expect(copy.status).toBe('RETIRED');
    expect((await path(`copies/${copyId}`).collection('events').get()).size).toBe(2);
    expect(await failure(call(copies.repair, lib, { orgId: org, copyId, condition: 'GOOD' }))).toBe('COPY_STATE');
  });
});

describe('M1.3 members', () => {
  it('requires a guardian for minors and a unique phone', async () => {
    expect(await failure(register('Kid', { dob: '2016-01-01', phone: '' }))).toBe('GUARDIAN_REQUIRED');
    const parent = await register('Parent');
    const child = await register('Kid', { dob: '2016-01-01', phone: '', guardianMemberId: parent, guardianRelationship: 'Mother' });
    expect((await get(`members/${child}`)).guardian).toMatchObject({ memberId: parent, relationship: 'Mother' });
    const phone = (await get(`members/${parent}`)).phone.replace('+91', '');
    expect(await failure(register('Twin', { phone }))).toBe('DUPLICATE_PHONE');
  });

  it('changes a membership only along its state machine: asking for the status it has is refused and writes nothing', async () => {
    const m = await register('Asha');
    const audited = async () => (await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.setStatus').get()).size;
    const setStatus = (status: string, reason: string) => call(members.setStatus, lib, { orgId: org, memberId: m, status, reason });
    await expect(setStatus('ACTIVE', 'Checking')).rejects.toMatchObject({
      details: { reason: 'INVALID_TRANSITION' },
      message: "This membership is active and can't become active.",
    });
    expect(await audited()).toBe(0);
    await setStatus('SUSPENDED', 'Card reported lost');
    expect(await failure(setStatus('SUSPENDED', 'Again'))).toBe('INVALID_TRANSITION');
    expect((await get(`members/${m}`)).status).toBe('SUSPENDED');
    expect(await audited()).toBe(1);
    await setStatus('CLOSED', 'Moved away');
    expect((await get(`members/${m}`)).status).toBe('CLOSED');
    expect(await failure(setStatus('ACTIVE', 'Came back'))).toBe('MEMBER_CLOSED');
  });
});

describe('M1.4 subscriptions, payments, deposits', () => {
  it('activates on payment, collects the deposit into the ledger, and a retried payment does nothing twice', async () => {
    const m = await register('Asha');
    const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId: m, planId });
    expect(amountDue.totalMinor).toBe(130000);
    const requestId = randomUUID();
    const pay = { orgId: org, subscriptionId, method: 'OFFLINE_UPI', amountMinor: 130000, reference: 'UPI123456' };
    const a = await call<{ paymentId: string }>(subs.recordOfflinePayment, lib, pay, requestId);
    const b = await call<{ paymentId: string }>(subs.recordOfflinePayment, lib, pay, requestId);
    expect(b.paymentId).toBe(a.paymentId);
    expect(await failure(call(subs.recordOfflinePayment, lib, pay))).toBe('NOT_PENDING');
    expect((await db.collection(`orgs/${org}/payments`).get()).size).toBe(1);
    expect((await get(`subscriptions/${subscriptionId}`)).status).toBe('ACTIVE');
    expect((await get(`members/${m}`)).activeSubscriptionId).toBe(subscriptionId);
    expect((await get(`depositAccounts/${m}`)).balanceMinor).toBe(100000);
  });

  it('plan edits never change terms already sold', async () => {
    const m = await register('Asha');
    const sub = await subscribe(m);
    await call(plans.update, sa, {
      orgId: org,
      planId,
      name: 'Monthly Two',
      options: [{ duration: 'MONTHLY', priceMinor: 45000 }],
      depositMinor: 150000,
      maxSimultaneousBooks: 1,
      audiences: ['ADULTS'],
    });
    const s = await get(`subscriptions/${sub}`);
    expect(s.planSnapshot).toMatchObject({ priceMinor: 30000, maxSimultaneousBooks: 2 });
    expect(s.planVersion).toBe(1);
    const [c1, c2] = await acquire(bookId, 2);
    await issue(m, [c1, c2]); // still 2 at a time under the old terms
  });

  it('one plan offers several billing options, with an amount or percentage discount', async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const later = new Date(Date.now() + 330 * 60_000 + 30 * 86_400_000).toISOString().slice(0, 10);
    const base = { orgId: org, name: 'Learner', depositMinor: 100000, maxSimultaneousBooks: 4, audiences: ['ADULTS'] };
    const options = [
      { duration: 'ANNUAL', priceMinor: 479900 },
      { duration: 'MONTHLY', priceMinor: 49900 },
      { duration: 'QUARTERLY', priceMinor: 139900 },
      { duration: 'HALF_YEARLY', priceMinor: 259900 },
    ];
    expect(await failure(call(plans.create, sa, { ...base, options: [...options, { duration: 'MONTHLY', priceMinor: 1 }] }))).toBe('INVALID_INPUT');
    expect(await failure(call(plans.create, sa, { ...base, options, discount: { type: 'PERCENT', value: 95, from: today, to: later } }))).toBe('INVALID_INPUT');
    expect(await failure(call(plans.create, sa, { ...base, options, discount: { type: 'AMOUNT', value: 60000, from: today, to: later } }))).toBe('INVALID_INPUT'); // more than the monthly price
    const learner = (await call<{ planId: string }>(plans.create, sa, { ...base, options, discount: { type: 'PERCENT', value: 10, from: today, to: later, durations: ['ANNUAL'] } })).planId;
    expect((await get(`plans/${learner}`)).options.map((o: { duration: string }) => o.duration)).toEqual(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUAL']);

    const m = await register('Asha');
    expect(await failure(call(subs.create, lib, { orgId: org, memberId: m, planId: learner }))).toBe('INVALID_INPUT'); // which option?
    const yearly = await call<{ subscriptionId: string; amountDue: { subscriptionMinor: number } }>(subs.create, lib, { orgId: org, memberId: m, planId: learner, duration: 'ANNUAL' });
    expect(yearly.amountDue.subscriptionMinor).toBe(431900); // 4,799 less 10% (480) = 4,319
    expect((await get(`subscriptions/${yearly.subscriptionId}`)).planSnapshot).toMatchObject({
      duration: 'ANNUAL',
      months: 12,
      listPriceMinor: 479900,
      discountMinor: 48000,
      priceMinor: 431900,
      discountLabel: '10% off',
      maxSimultaneousBooks: 4,
    });
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId: yearly.subscriptionId, reason: 'Changed mind' });
    const quarterly = await call<{ amountDue: { subscriptionMinor: number } }>(subs.create, lib, { orgId: org, memberId: m, planId: learner, duration: 'QUARTERLY' });
    expect(quarterly.amountDue.subscriptionMinor).toBe(139900); // the discount is for the yearly option only

    // An amount off every option.
    await call(plans.update, sa, { ...base, planId: learner, options, discount: { type: 'AMOUNT', value: 10000, from: today, to: later } });
    const n = await register('Ravi');
    const monthly = await call<{ amountDue: { subscriptionMinor: number } }>(subs.create, lib, { orgId: org, memberId: n, planId: learner, duration: 'MONTHLY' });
    expect(monthly.amountDue.subscriptionMinor).toBe(39900);
    expect(await failure(call(subs.create, lib, { orgId: org, memberId: await register('Nita'), planId, duration: 'ANNUAL' }))).toBe('INVALID_INPUT'); // not offered
  });

  it('returns a custom-barcoded copy by its copy code (desk checkbox return)', async () => {
    const m = await register('Asha');
    await subscribe(m);
    const { codes } = await call<{ codes: string[] }>(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: 1, acquisitionCostMinor: 0, barcodes: ['LBL-9001'] });
    await issue(m, ['LBL-9001']);
    await giveBack(codes);
    const copyId = (await db.doc(`orgs/${org}/barcodes/LBL-9001`).get()).get('copyId');
    expect((await get(`copies/${copyId}`)).status).toBe('UNDER_INSPECTION');
    expect(await failure(giveBack(['COPY-999999-01']))).toBe('UNKNOWN_BARCODE');
  });

  it('keeps the deposit balance equal to the ledger, with maker-checker approvals', async () => {
    const m = await register('Asha');
    await subscribe(m);
    const { adjustmentId } = await call<{ adjustmentId: string }>(deposits.proposeAdjustment, fin, { orgId: org, memberId: m, kind: 'DEDUCTION', amountMinor: 25000, reason: 'Water damage' });
    expect(await failure(call(deposits.decideAdjustment, fin, { orgId: org, adjustmentId, decision: 'APPROVE' }))).toBe('FORBIDDEN');
    await call(deposits.decideAdjustment, fin2, { orgId: org, adjustmentId, decision: 'APPROVE' });
    const account = await get(`depositAccounts/${m}`);
    const ledger = await path(`depositAccounts/${m}`).collection('transactions').get();
    const sum = ledger.docs.reduce((s, d) => s + d.get('deltaMinor'), 0);
    expect(account.balanceMinor).toBe(75000);
    expect(sum).toBe(account.balanceMinor);
  });

  it('blocks settlement and refund while a book is out, then refunds to zero', async () => {
    const m = await register('Asha');
    const sub = await subscribe(m);
    const [code] = await acquire(bookId, 1);
    await issue(m, [code]);
    await path(`subscriptions/${sub}`).update({ endAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await failure(call(deposits.startSettlement, fin, { orgId: org, memberId: m }))).toBe('LOANS_OUTSTANDING');
    await giveBack([code]);
    await call(deposits.startSettlement, fin, { orgId: org, memberId: m });
    const r = await call<{ refundedMinor: number }>(deposits.refund, fin, { orgId: org, memberId: m, method: 'OFFLINE_CASH' });
    expect(r.refundedMinor).toBe(100000);
    expect(await get(`depositAccounts/${m}`)).toMatchObject({ balanceMinor: 0, status: 'CLOSED' });
  });

  it('expiry sweep is idempotent and members keep their books after expiry', async () => {
    const m = await register('Asha');
    const sub = await subscribe(m);
    const [c1, c2] = await acquire(bookId, 2);
    await issue(m, [c1]);
    await path(`subscriptions/${sub}`).update({ endAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await expireDueSubscriptions()).toBe(1);
    expect(await expireDueSubscriptions()).toBe(0);
    expect(await get(`subscriptions/${sub}`)).toMatchObject({ status: 'EXPIRED' });
    expect((await get(`members/${m}`)).activeLoanCount).toBe(1);
    expect(await failure(issue(m, [c2]))).toBe('NO_ACTIVE_SUBSCRIPTION');
    expect(await failure(call(circ.exchange, lib, { orgId: org, branchId: central, memberId: m, returnBarcodes: [c1], issueBarcodes: [c2] }))).toBe('NO_ACTIVE_SUBSCRIPTION');
    await giveBack([c1]); // returns always allowed
  });
});

describe('upgrading mid-term (pro-rated)', () => {
  const DAY = 86_400_000;
  type Quote = {
    blocked: string | null;
    current: { subscriptionId: string; termDays: number; unusedDays: number; creditMinor: number } | null;
    options: { planId: string; duration: string; priceMinor: number; creditMinor: number; subscriptionMinor: number; depositMinor: number; totalMinor: number }[];
  };
  let bigger: string, smaller: string, sameBooks: string;
  const quote = (memberId: string, by = lib) => call<Quote>(subs.upgradeQuoteForStaff, by, { orgId: org, memberId }, null);
  const upgrade = (memberId: string, plan: string, duration: string, by = lib) =>
    call<{ subscriptionId: string; amountDue: { subscriptionMinor: number; depositMinor: number; totalMinor: number } }>(subs.upgrade, by, { orgId: org, memberId, planId: plan, duration });
  const pay = (subscriptionId: string, amountMinor: number) => call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor });
  /** A member on Monthly Two (₹300, 30-day term) with 20 days left. */
  async function midTerm(name = 'Asha') {
    const m = await register(name);
    const s = await subscribe(m);
    await path(`subscriptions/${s}`).update({ startAt: Timestamp.fromMillis(Date.now() - 10 * DAY), endAt: Timestamp.fromMillis(Date.now() + 20 * DAY + 3_600_000) });
    return { m, s };
  }
  beforeEach(async () => {
    const mk = async (name: string, options: { duration: string; priceMinor: number }[], depositMinor: number, max: number) =>
      (await call<{ planId: string }>(plans.create, sa, { orgId: org, name, options, depositMinor, maxSimultaneousBooks: max, audiences: ['CHILDREN', 'TEENS', 'ADULTS'] })).planId;
    bigger = await mk(
      'Reader Four',
      [
        { duration: 'MONTHLY', priceMinor: 50000 },
        { duration: 'ANNUAL', priceMinor: 500000 },
      ],
      150000,
      4,
    );
    smaller = await mk('Single', [{ duration: 'MONTHLY', priceMinor: 20000 }], 50000, 1);
    // Same two books: only the longer period counts as an upgrade.
    sameBooks = await mk(
      'Two Plus',
      [
        { duration: 'MONTHLY', priceMinor: 35000 },
        { duration: 'QUARTERLY', priceMinor: 90000 },
      ],
      100000,
      2,
    );
  });

  it('works out the credit from whole days left, rounded down to rupees', () => {
    const start = new Date('2026-09-01T00:00:00Z');
    const end = new Date('2026-10-01T00:00:00Z');
    expect(prorate(30000, start, end, new Date('2026-09-11T06:00:00Z'))).toEqual({ termDays: 30, unusedDays: 19, creditMinor: 19000 });
    expect(prorate(29900, start, end, new Date('2026-09-21T00:00:00Z'))).toEqual({ termDays: 30, unusedDays: 10, creditMinor: 9900 });
    expect(prorate(30000, start, end, new Date('2026-09-30T12:00:00Z')).creditMinor).toBe(0);
    // Valid until the end of the next day in India (18:29:59.999 UTC).
    expect(quoteValidUntil(new Date('2026-09-30T20:00:00Z')).toISOString()).toBe('2026-10-02T18:29:59.999Z');
  });

  it('quotes every bigger plan, charges the new price less the unused days, and switches the member today', async () => {
    const { m, s } = await midTerm();
    const q = await quote(m);
    expect(q.blocked).toBeNull();
    expect(q.current).toMatchObject({ subscriptionId: s, termDays: 30, unusedDays: 20, creditMinor: 20000 });
    // Fewer books (Single), the same plan and period, and as many books for the same period are not upgrades.
    expect(q.options.map((o) => [o.planId, o.duration])).toEqual([
      [sameBooks, 'QUARTERLY'],
      [bigger, 'MONTHLY'],
      [bigger, 'ANNUAL'],
    ]);
    expect(q.options[1]).toMatchObject({ priceMinor: 50000, creditMinor: 20000, subscriptionMinor: 30000, depositMinor: 50000, totalMinor: 80000 });

    const up = await upgrade(m, bigger, 'MONTHLY');
    expect(up.amountDue).toEqual({ subscriptionMinor: 30000, depositMinor: 50000, totalMinor: 80000 });
    expect(await get(`subscriptions/${up.subscriptionId}`)).toMatchObject({
      kind: 'UPGRADE',
      status: 'PENDING_PAYMENT',
      previousSubscriptionId: s,
      upgrade: { fromSubscriptionId: s, fromPlanName: 'Monthly Two', termDays: 30, unusedDays: 20, creditMinor: 20000, newPriceMinor: 50000 },
    });
    // Until it is paid, the current plan stays in force.
    expect((await get(`subscriptions/${s}`)).status).toBe('ACTIVE');

    await pay(up.subscriptionId, 80000);
    const old = await get(`subscriptions/${s}`);
    expect(old).toMatchObject({ status: 'UPGRADED', upgradedToSubscriptionId: up.subscriptionId });
    const now = await get(`subscriptions/${up.subscriptionId}`);
    expect(now.status).toBe('ACTIVE');
    expect(Math.abs(now.startAt.toMillis() - Date.now())).toBeLessThan(60_000);
    expect(Math.round((now.endAt.toMillis() - now.startAt.toMillis()) / DAY)).toBeGreaterThanOrEqual(28);
    expect(await get(`members/${m}`)).toMatchObject({ activeSubscriptionId: up.subscriptionId, planName: 'Reader Four' });
    expect((await get(`members/${m}`)).subscriptionEndsAt.toMillis()).toBe(now.endAt.toMillis());
    expect((await get(`depositAccounts/${m}`)).balanceMinor).toBe(150000);
    const payment = await get(`payments/${now.paymentId}`);
    expect(payment).toMatchObject({ amountMinor: 80000, upgrade: { fromSubscriptionId: s, creditMinor: 20000, unusedDays: 20 } });

    // The new allowance applies at once: four books.
    const codes = await acquire(bookId, 4);
    await issue(m, codes);
    expect((await get(`members/${m}`)).activeLoanCount).toBe(4);
  });

  it('refuses what is not an upgrade, and upgrades that are blocked or have lapsed', async () => {
    const fresh = await register('No plan yet');
    expect((await quote(fresh)).blocked).toMatch(/no active plan/);
    expect(await failure(upgrade(fresh, bigger, 'MONTHLY'))).toBe('UPGRADE_NOT_POSSIBLE');

    const { m, s } = await midTerm();
    expect(await failure(upgrade(m, smaller, 'MONTHLY'))).toBe('NOT_AN_UPGRADE');
    expect(await failure(upgrade(m, planId, 'MONTHLY'))).toBe('NOT_AN_UPGRADE');
    const first = await upgrade(m, bigger, 'MONTHLY');
    // One unpaid plan at a time.
    expect((await quote(m)).blocked).toMatch(/waiting for payment/);
    expect(await failure(upgrade(m, bigger, 'ANNUAL'))).toBe('UPGRADE_NOT_POSSIBLE');

    // A lapsed price can't be paid; a fresh quote replaces it.
    await path(`subscriptions/${first.subscriptionId}`).update({ 'upgrade.validUntil': Timestamp.fromMillis(Date.now() - 1000) });
    expect(await failure(pay(first.subscriptionId, first.amountDue.totalMinor))).toBe('UPGRADE_STALE');
    const second = await upgrade(m, bigger, 'ANNUAL');
    expect((await get(`subscriptions/${first.subscriptionId}`)).status).toBe('CANCELLED');
    expect(second.amountDue.subscriptionMinor).toBe(500000 - 20000);

    // If the plan it replaces is no longer current, the upgrade can't be paid either.
    await path(`subscriptions/${s}`).update({ endAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await failure(pay(second.subscriptionId, second.amountDue.totalMinor))).toBe('UPGRADE_STALE');

    // Only staff who manage subscriptions at the branch, or the member's own account.
    const stranger = await createUser('stranger@stories.test');
    expect(await failure(quote(m, stranger))).toBe('FORBIDDEN');
    expect(await failure(call(me.upgrade, stranger, { orgId: org, memberId: m, planId: bigger, duration: 'MONTHLY' }))).toBe('FORBIDDEN');
  });

  it('lets a linked member see the quote and upgrade their own plan', async () => {
    const { m } = await midTerm('Meera Rao');
    await path(`members/${m}`).update({ email: 'meera@stories.test', emailLower: 'meera@stories.test' });
    const meera = await createUser('meera@stories.test');
    await call(me.overview, meera, {}, null);
    const q = await call<Quote>(me.upgradeQuoteForMember, meera, { orgId: org, memberId: m }, null);
    expect(q.current?.creditMinor).toBe(20000);
    const up = await call<{ amountDue: { totalMinor: number } }>(me.upgrade, meera, { orgId: org, memberId: m, planId: bigger, duration: 'MONTHLY' });
    expect(up.amountDue.totalMinor).toBe(80000);
  });
});

describe('member self-service', () => {
  type Overview = {
    linked: number;
    memberships: {
      memberId: string;
      self: boolean;
      member: { fullName: string };
      plans: { id: string }[];
      subscriptions: { id: string; status: string }[];
      reservations: { id: string; status: string }[];
    }[];
  };

  it("links by verified email, shows own and wards' records only, and lets members subscribe and reserve", async () => {
    const parent = await register('Meera Rao', { email: 'Meera@Stories.test' });
    const kid = await register('Kiran Rao', { dob: '2016-01-01', phone: '', guardianMemberId: parent, guardianRelationship: 'Mother' });
    await register('Someone Else', { email: 'other@stories.test' });

    // An unverified sign-in with the same email links nothing.
    const unverified = await createUser('meera@stories.test', { verified: false });
    expect((await call<Overview>(me.overview, unverified, {}, null)).memberships).toEqual([]);

    const meera = { ...unverified, verified: true };
    const o = await call<Overview>(me.overview, meera, {}, null);
    expect(o.linked).toBe(1);
    expect(o.memberships.map((m) => [m.member.fullName, m.self])).toEqual([
      ['Meera Rao', true],
      ['Kiran Rao', false],
    ]);
    expect((await get(`members/${parent}`)).accountHolderUid).toBe(meera.uid);

    // Buy a plan: an unpaid subscription, which the member can also drop.
    const { subscriptionId } = await call<{ subscriptionId: string }>(me.subscribe, meera, { orgId: org, memberId: parent, planId });
    await call(me.cancelPending, meera, { orgId: org, subscriptionId });
    expect((await get(`subscriptions/${subscriptionId}`)).status).toBe('CANCELLED');
    // Online payment needs the branch's gateway.
    const again = await call<{ subscriptionId: string }>(me.subscribe, meera, { orgId: org, memberId: parent, planId });
    expect(await failure(call(me.pay, meera, { orgId: org, subscriptionId: again.subscriptionId, requestId: randomUUID() }, null))).toBe('GATEWAY_NOT_CONFIGURED');
    await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId: again.subscriptionId, method: 'OFFLINE_CASH', amountMinor: 130000 });

    // Reserve for themselves (on the shelf → held) and cancel.
    await acquire(bookId, 1);
    const r = await call<{ reservationId: string; status: string }>(me.reserve, meera, { orgId: org, memberId: parent, bookId, branchId: central });
    expect(r.status).toBe('ALLOCATED');
    await call(me.cancelReservationByMember, meera, { orgId: org, reservationId: r.reservationId });
    expect((await get(`reservations/${r.reservationId}`)).status).toBe('CANCELLED');

    // Nobody else can act on these records.
    const stranger = await createUser('stranger@stories.test');
    expect(await failure(call(me.subscribe, stranger, { orgId: org, memberId: parent, planId }))).toBe('FORBIDDEN');
    expect(await failure(call(me.reserve, stranger, { orgId: org, memberId: kid, bookId, branchId: central }))).toBe('FORBIDDEN');
    expect((await call<Overview>(me.overview, stranger, {}, null)).memberships).toEqual([]);
  });

  it('a corrected email unlinks the account the old one reached, audits the change, and links the right account', async () => {
    const m = await register('Meera Rao', { email: 'meeera@stories.test' });
    const typo = await createUser('meeera@stories.test');
    await call(me.overview, typo, {}, null);
    expect((await get(`members/${m}`)).accountHolderUid).toBe(typo.uid);
    // The account's email is in the entry's details, for those who may see members.
    expect((await expectDetailsApart(org, 'member.linkAccount', 'members.view'))[0].after).toMatchObject({ email: 'meeera@stories.test' });
    const base = { orgId: org, memberId: m, fullName: 'Meera Rao', dob: '1990-05-01', phone: (await get(`members/${m}`)).phone };

    // Only the case changed: the same account, still linked.
    await call(members.update, lib, { ...base, email: 'Meeera@Stories.test' });
    expect((await get(`members/${m}`)).accountHolderUid).toBe(typo.uid);

    await call(members.update, lib, { ...base, email: 'meera@stories.test' });
    expect((await get(`members/${m}`)).accountHolderUid).toBe(null);
    // The member's details, before and after, are kept apart from the line for those who may see members.
    const log = await expectDetailsApart(org, 'member.update', 'members.view');
    const last = log.find((d) => d.after.email === 'meera@stories.test')!;
    expect(last).toMatchObject({ before: { email: 'Meeera@Stories.test', accountHolderUid: typo.uid }, after: { accountHolderUid: null } });
    const lines = (await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.update').get()).docs.map((d) => JSON.stringify(d.data()));
    expect(lines.some((l) => /meera|\+91/i.test(l))).toBe(false);
    expect((await call<Overview>(me.overview, typo, {}, null)).memberships).toEqual([]);
    const meera = await createUser('meera@stories.test');
    expect((await call<Overview>(me.overview, meera, {}, null)).linked).toBe(1);
  });
});

describe('member list', () => {
  it('keeps plan and renewal date on the member, and writes both as empty for a member who never paid', async () => {
    const paid = await register('Paid');
    const never = await register('Never');
    await subscribe(paid);
    const sub = (await db.collection(`orgs/${org}/subscriptions`).where('memberId', '==', paid).get()).docs[0];
    const m = await get(`members/${paid}`);
    expect(m.planName).toBe('Monthly Two');
    expect(m.renewalDueAt.toMillis()).toBe(sub.get('endAt').toMillis());
    // Written as null, not left out: the "no subscription" list asks for renewalDueAt == null.
    expect(await get(`members/${never}`)).toMatchObject({ planName: null, renewalDueAt: null });
  });
});

describe('M1.5 circulation', () => {
  it('two librarians issuing the same copy at once: exactly one succeeds', async () => {
    const [a, b] = [await register('Ava Rao'), await register('Ben Das')];
    await subscribe(a);
    await subscribe(b);
    const [code] = await acquire(bookId, 1);
    const results = await Promise.allSettled([issue(a, [code], lib), issue(b, [code], lib2)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await db.collection(`orgs/${org}/loans`).get()).size).toBe(1);
  });

  it('lends and reserves only at the member’s home branch (D11); a return is taken at any branch', async () => {
    const m = await register('Asha');
    await subscribe(m);
    const [home] = await acquire(bookId, 1);
    const [away, away2] = await acquire(bookId, 2, north);
    expect(await failure(call(circ.issue, lib, { orgId: org, branchId: north, memberId: m, barcodes: [away] }))).toBe('NOT_HOME_BRANCH');
    expect(await failure(call(res.place, lib, { orgId: org, memberId: m, bookId, branchId: north }))).toBe('NOT_HOME_BRANCH');
    const parent = await register('Meera Rao', { email: 'meera@stories.test' });
    await subscribe(parent);
    const meera = await createUser('meera@stories.test');
    await call(me.overview, meera, {}, null);
    expect(await failure(call(me.reserve, meera, { orgId: org, memberId: parent, bookId, branchId: north }))).toBe('NOT_HOME_BRANCH');

    await issue(m, [home]);
    expect(await failure(call(circ.exchange, lib, { orgId: org, branchId: north, memberId: m, returnBarcodes: [home], issueBarcodes: [away2] }))).toBe('NOT_HOME_BRANCH');
    await call(circ.returnCopies, lib, { orgId: org, branchId: north, barcodes: [home] });
    expect((await get(`members/${m}`)).activeLoanCount).toBe(0);
  });

  it('enforces the simultaneous limit; a return frees exactly one slot', async () => {
    const m = await register('Asha');
    await subscribe(m);
    const codes = await acquire(bookId, 4);
    await issue(m, [codes[0], codes[1]]);
    expect(await failure(issue(m, [codes[2]]))).toBe('LIMIT_REACHED');
    await giveBack([codes[0]]);
    await issue(m, [codes[2]]);
    expect(await failure(issue(m, [codes[3]]))).toBe('LIMIT_REACHED');
    expect((await get(`members/${m}`)).activeLoanCount).toBe(2);
  });

  // The desk reads the member and all the books together: what it reports must not depend on which read lands first.
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => {
        throw new Error('expected the call to fail');
      },
      (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
    );
  const UNKNOWN = 'COPY-999999-01';

  it('with several things wrong, reports the first problem in the order scanned (and changes nothing)', async () => {
    const [m, other, lapsed] = [await register('Asha'), await register('Ben Das'), await register('Nita')];
    await subscribe(m);
    await subscribe(other);
    const [a, b, c] = await acquire(bookId, 3);
    await issue(other, [b]);
    const swap = (returnBarcodes: string[], issueBarcodes: string[], memberId = m) => call(circ.exchange, lib, { orgId: org, branchId: central, memberId, returnBarcodes, issueBarcodes });

    // Issue: the second barcode is unknown and the third copy is out.
    expect(await refusal(issue(m, [a, UNKNOWN, b]))).toMatchObject({ reason: 'UNKNOWN_BARCODE', message: expect.stringContaining(UNKNOWN) });
    expect(await refusal(issue(m, [a, b, UNKNOWN]))).toMatchObject({ reason: 'COPY_NOT_AVAILABLE', message: expect.stringContaining(b) });
    // The member comes before the books, and the plan's limit after them.
    expect(await failure(issue('nomember0000', [UNKNOWN]))).toBe('NOT_FOUND');
    expect(await failure(issue(lapsed, [UNKNOWN, b]))).toBe('NO_ACTIVE_SUBSCRIPTION');
    expect(await failure(issue(other, [a, c, UNKNOWN]))).toBe('UNKNOWN_BARCODE');
    expect(await failure(issue(other, [a, c]))).toBe('LIMIT_REACHED');
    expect((await db.collection(`orgs/${org}/loans`).get()).size).toBe(1);

    // Return: one book is fine, the next is on the shelf, the last is unknown.
    await issue(m, [a]);
    expect(await refusal(giveBack([a, c, UNKNOWN]))).toMatchObject({ reason: 'NOT_ON_LOAN', message: expect.stringContaining(c) });
    expect(await failure(giveBack([a, UNKNOWN, c]))).toBe('UNKNOWN_BARCODE');
    expect((await get(`members/${m}`)).activeLoanCount).toBe(1);

    // Exchange: the member, then the books coming back, then the books going out.
    expect(await failure(swap([a], [UNKNOWN], lapsed))).toBe('NO_ACTIVE_SUBSCRIPTION');
    expect(await refusal(swap([c], [UNKNOWN]))).toMatchObject({ reason: 'NOT_ON_LOAN', message: expect.stringContaining(c) });
    expect(await refusal(swap([a, b], [UNKNOWN]))).toMatchObject({ reason: 'OTHER_MEMBER', message: expect.stringContaining(b) });
    expect(await refusal(swap([a], [b, UNKNOWN]))).toMatchObject({ reason: 'COPY_NOT_AVAILABLE', message: expect.stringContaining(b) });
    expect(await get(`members/${m}`)).toMatchObject({ activeLoanCount: 1, lifetimeExchanges: 0 });

    // Several books at once keep the order scanned: loan i is barcode i.
    const { loanIds } = (await swap([a], [c])) as { loanIds: string[] };
    expect((await get(`loans/${loanIds[0]}`)).copyCode).toBe(c);
    const back = (await giveBack([b, c])) as { loanIds: string[] };
    expect(await Promise.all(back.loanIds.map(async (l) => (await get(`loans/${l}`)).copyCode))).toEqual([b, c]);
  });

  it('refuses a caller without the permission before saying anything about the member or the books', async () => {
    const outsider = await createUser('outsider@stories.test');
    const m = await register('Asha');
    for (const by of [outsider, fin]) {
      for (const memberId of ['nomember0000', m]) {
        expect(await failure(call(circ.issue, by, { orgId: org, branchId: central, memberId, barcodes: [UNKNOWN] }))).toBe('FORBIDDEN');
        expect(await failure(call(circ.exchange, by, { orgId: org, branchId: central, memberId, returnBarcodes: [UNKNOWN], issueBarcodes: ['COPY-999999-02'] }))).toBe('FORBIDDEN');
      }
      expect(await failure(call(circ.returnCopies, by, { orgId: org, branchId: central, barcodes: [UNKNOWN] }))).toBe('FORBIDDEN');
    }
    // A librarian of another branch only: the branch is part of the permission.
    expect(await failure(call(circ.issue, lib2, { orgId: org, branchId: north, memberId: 'nomember0000', barcodes: [UNKNOWN] }))).toBe('FORBIDDEN');
  });

  it('a copy scanned twice (by its own barcode and by its copy code) is refused, not issued or returned twice', async () => {
    const m = await register('Asha');
    await subscribe(m);
    const {
      codes: [code],
    } = await call<{ codes: string[] }>(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: 1, acquisitionCostMinor: 0, barcodes: ['LBL-7001'] });
    expect(await failure(issue(m, ['LBL-7001', code]))).toBe('INVALID_INPUT');
    expect((await db.collection(`orgs/${org}/loans`).get()).size).toBe(0);
    await issue(m, ['LBL-7001']);
    expect(await failure(giveBack([code, 'LBL-7001']))).toBe('INVALID_INPUT');
    expect((await get(`members/${m}`)).activeLoanCount).toBe(1);
    await giveBack([code]);
    expect((await get(`members/${m}`)).activeLoanCount).toBe(0);
  });

  it('allows unlimited exchanges (100 in a row) and never computes a due date', async () => {
    const m = await register('Asha');
    const sub = await subscribe(m);
    const [x, y] = await acquire(bookId, 2);
    await issue(m, [x]);
    let [held, shelf] = [x, y];
    for (let i = 0; i < 100; i++) {
      // Returned copies need inspection before circulating again.
      await call(circ.exchange, lib, { orgId: org, branchId: central, memberId: m, returnBarcodes: [held], issueBarcodes: [shelf] });
      const copyId = (await db.doc(`orgs/${org}/barcodes/${held}`).get()).get('copyId');
      await call(copies.inspect, lib, { orgId: org, copyId, outcome: 'PASS', condition: 'GOOD' });
      [held, shelf] = [shelf, held];
    }
    expect((await get(`members/${m}`)).lifetimeExchanges).toBe(100);
    expect((await get(`subscriptions/${sub}`)).exchangesThisTerm).toBe(100);
    const loans = await db.collection(`orgs/${org}/loans`).get();
    expect(loans.size).toBe(101);
    for (const l of loans.docs) {
      expect(Object.keys(l.data()).filter((k) => /due|fine|overdue/i.test(k))).toEqual([]);
    }
  }, 120_000);

  it('declaring a loan lost frees the slot and proposes (not posts) a deposit deduction', async () => {
    const m = await register('Asha');
    await subscribe(m);
    const [code] = await acquire(bookId, 1);
    const { loanIds } = (await issue(m, [code])) as { loanIds: string[] };
    const r = await call<{ adjustmentId: string; proposedMinor: number }>(circ.declareLost, bm, { orgId: org, loanId: loanIds[0], reason: 'Member reported it lost' });
    expect(r.proposedMinor).toBe(39900);
    expect((await get(`members/${m}`)).activeLoanCount).toBe(0);
    expect((await get(`depositAccounts/${m}`)).balanceMinor).toBe(100000);
    await call(deposits.decideAdjustment, fin, { orgId: org, adjustmentId: r.adjustmentId, decision: 'APPROVE' });
    expect((await get(`depositAccounts/${m}`)).balanceMinor).toBe(60100);
    const audit = await db.collection(`orgs/${org}/auditLogs`).where('action', 'in', ['loan.declareLost', 'deposit.approve']).get();
    expect(audit.size).toBe(2);
  });
});

describe('M1.6 reservations and transfers', () => {
  it('two members racing for the last copy: one is allocated, the other waits', async () => {
    const [a, b] = [await register('Ava Rao'), await register('Ben Das')];
    await subscribe(a);
    await subscribe(b);
    await acquire(bookId, 1);
    const place = (m: string, by: TestUser) => call<{ status: string }>(res.place, by, { orgId: org, memberId: m, bookId, branchId: central });
    const [ra, rb] = await Promise.all([place(a, lib), place(b, lib2)]);
    expect([ra.status, rb.status].sort()).toEqual(['ALLOCATED', 'WAITING']);
  });

  it('a held copy only goes to its member; an expired hold passes to the next in line', async () => {
    const [a, b] = [await register('Ava Rao'), await register('Ben Das')];
    await subscribe(a);
    await subscribe(b);
    const [code] = await acquire(bookId, 1);
    await call(res.place, lib, { orgId: org, memberId: a, bookId, branchId: central });
    await call(res.place, lib, { orgId: org, memberId: b, bookId, branchId: central });
    expect(await failure(issue(b, [code]))).toBe('RESERVED_FOR_OTHER');
    expect(await res.expireHolds(new Date(Date.now() + 49 * 3_600_000))).toBe(1);
    expect((await get(`members/${a}`)).allocatedCount).toBe(0);
    expect(await get(`members/${b}`)).toMatchObject({ allocatedCount: 1, waitingCount: 0 });
    await issue(b, [code]);
    const resB = await db.collection(`orgs/${org}/reservations`).where('memberId', '==', b).get();
    expect(resB.docs[0].get('status')).toBe('FULFILLED');
  });

  it('new copies go to members already waiting, who are told the book is ready', async () => {
    await db.doc(`orgs/${org}/config/whatsapp`).set({ branches: { [central]: ['reservation_ready'] } });
    clearSwitchboardCache();
    const a = await register('Ava Rao');
    await subscribe(a);
    const r = await call<{ reservationId: string; status: string }>(res.place, lib, { orgId: org, memberId: a, bookId, branchId: central });
    expect(r.status).toBe('WAITING');
    const [code] = await acquire(bookId, 1);
    expect(await get(`reservations/${r.reservationId}`)).toMatchObject({ status: 'ALLOCATED', allocatedCopyCode: code });
    expect(await get(`members/${a}`)).toMatchObject({ allocatedCount: 1, waitingCount: 0 });
    const copyId = (await db.doc(`orgs/${org}/barcodes/${code}`).get()).get('copyId') as string;
    expect(await get(`copies/${copyId}`)).toMatchObject({ status: 'RESERVED', activeReservationId: r.reservationId });
    const ready = await db.collection(`orgs/${org}/whatsappOutbox`).where('event', '==', 'reservation_ready').get();
    expect(ready.docs.map((d) => d.get('ref.reservationId'))).toEqual([r.reservationId]);

    // A reservation that finds a copy on the shelf is set aside the same way.
    const b = await register('Ben Das');
    await subscribe(b);
    await acquire(bookId, 1);
    const rb = await call<{ reservationId: string; status: string }>(res.place, lib, { orgId: org, memberId: b, bookId, branchId: central });
    expect(rb.status).toBe('ALLOCATED');
    expect(await get(`members/${b}`)).toMatchObject({ allocatedCount: 1, waitingCount: 0 });
    expect(await get(`reservations/${rb.reservationId}`)).toMatchObject({ status: 'ALLOCATED', memberId: b });
  });

  it('records inspections, repairs and shelf changes in the audit log', async () => {
    const [code] = await acquire(bookId, 1);
    const a = await register('Ava Rao');
    await subscribe(a);
    const copyId = (await db.doc(`orgs/${org}/barcodes/${code}`).get()).get('copyId') as string;
    await issue(a, [code]);
    await giveBack([code]);
    await call(copies.inspect, lib, { orgId: org, copyId, outcome: 'DAMAGED', condition: 'POOR', note: 'Torn spine' });
    await call(copies.repair, lib, { orgId: org, copyId, condition: 'FAIR', note: 'Taped' });
    await issue(a, [code]);
    await giveBack([code]);
    await call(copies.inspect, lib, { orgId: org, copyId, outcome: 'PASS', condition: 'FAIR', note: '' });
    expect(await get(`copies/${copyId}`)).toMatchObject({ status: 'AVAILABLE', condition: 'FAIR' });
    const { locationId } = await call<{ locationId: string }>(locations.create, lib, { orgId: org, branchId: central, code: 'KID-1', label: 'Children, bay 1', kind: 'SHELF' });
    await call(locations.archive, lib, { orgId: org, branchId: central, locationId });
    const audit = await withDetails(org, (await db.collection(`orgs/${org}/auditLogs`).get()).docs);
    expect(audit.find((e) => e.action === 'copy.repair')).toMatchObject({ entityId: copyId, after: { status: 'AVAILABLE', condition: 'FAIR' } });
    expect(audit.find((e) => e.action === 'copy.inspected')).toMatchObject({ entityId: copyId, after: { status: 'AVAILABLE' } });
    expect(audit.find((e) => e.action === 'location.create')).toMatchObject({ entityId: locationId, after: { code: 'KID-1' } });
    expect(audit.find((e) => e.action === 'location.archive')).toMatchObject({ entityId: locationId, after: { status: 'ARCHIVED' } });
  });

  it('transfers move location but never ownership; foreign copies are rejected on receipt', async () => {
    const [c1, c2] = await acquire(bookId, 2);
    const other = (await acquire(bookId, 1))[0];
    const id1 = (await db.doc(`orgs/${org}/barcodes/${c1}`).get()).get('copyId');
    const id2 = (await db.doc(`orgs/${org}/barcodes/${c2}`).get()).get('copyId');
    // A draft first, dispatched as its own step (the console sends both in one command: speedTransfers.test.ts).
    const { transferId } = await call<{ transferId: string }>(xfer.create, lib, { orgId: org, fromBranchId: central, toBranchId: north, copyIds: [id1, id2] });
    await call(xfer.dispatch, lib, { orgId: org, transferId });
    expect(await failure(call(xfer.receive, lib, { orgId: org, transferId, items: [{ barcode: other, condition: 'GOOD' }] }))).toBe('NOT_IN_TRANSFER');
    await call(xfer.receive, lib, {
      orgId: org,
      transferId,
      items: [
        { barcode: c1, condition: 'GOOD' },
        { barcode: c2, condition: 'FAIR', damaged: true },
      ],
    });
    expect(await get(`copies/${id1}`)).toMatchObject({ status: 'AVAILABLE', currentBranchId: north, owningBranchId: central });
    expect(await get(`copies/${id2}`)).toMatchObject({ status: 'DAMAGED', currentBranchId: north, owningBranchId: central });
    expect((await get(`transfers/${transferId}`)).status).toBe('RECEIVED');
  });
});

describe('member audit trail', () => {
  it('tags every change to a member with the member, one return entry per member', async () => {
    const a = await register('Asha');
    const r = await register('Ravi');
    await subscribe(a);
    await subscribe(r);
    const [c1, c2] = await acquire(bookId, 2);
    await issue(a, [c1]);
    await issue(r, [c2]);
    await giveBack([c1, c2]);
    // Read as the member's trail is read (newest first, the index firebase/firestore.indexes.json has), oldest first here.
    const trail = async (m: string) => (await db.collection(`orgs/${org}/auditLogs`).where('memberId', '==', m).orderBy('at', 'desc').get()).docs.map((d) => d.get('action')).reverse();
    expect(await trail(a)).toEqual(['member.register', 'subscription.create', 'payment.recordOffline', 'circulation.issue', 'circulation.return']);
    expect(await trail(r)).toEqual(['member.register', 'subscription.create', 'payment.recordOffline', 'circulation.issue', 'circulation.return']);
    const ret = await withDetails(org, (await db.collection(`orgs/${org}/auditLogs`).where('memberId', '==', a).where('action', '==', 'circulation.return').get()).docs);
    expect(ret[0].after.copies).toEqual([c1]);
    // What each member borrowed and gave back (their reading history), and what they paid, are for those who may
    // see members and payments; the lines show only that it happened.
    for (const action of ['member.register', 'subscription.create', 'circulation.issue', 'circulation.return']) await expectDetailsApart(org, action, 'members.view');
    await expectDetailsApart(org, 'payment.recordOffline', 'payments.view');
    const lines = (await db.collection(`orgs/${org}/auditLogs`).where('memberId', '==', a).get()).docs.map((d) => JSON.stringify(d.data()));
    expect(lines.some((l) => l.includes(c1))).toBe(false);
  });
});

describe('Aadhaar numbers', () => {
  const AADHAAR = '234123412346';

  it('keeps the full number out of the member record, blocks duplicates, and audits revealing it', async () => {
    const asha = await register('Asha', { aadhaar: '2341 2341 2346' });
    const m = await get(`members/${asha}`);
    expect(m.aadhaarLast4).toBe('2346');
    expect(JSON.stringify(m)).not.toContain(AADHAAR);
    expect((await path(`members/${asha}/private/aadhaar`).get()).get('number')).toBe(AADHAAR);

    expect(await failure(register('Asha again', { aadhaar: AADHAAR }))).toBe('DUPLICATE_AADHAAR');
    expect(await failure(register('Typo', { aadhaar: '234123412347' }))).toBe('INVALID_INPUT');

    // Editing without a number keeps it; a new number replaces it and frees the old one.
    const base = { orgId: org, memberId: asha, fullName: 'Asha', dob: '1990-05-01', phone: m.phone };
    await call(members.update, lib, base);
    expect((await get(`members/${asha}`)).aadhaarLast4).toBe('2346');
    await call(members.update, lib, { ...base, aadhaar: '499118665246' });
    expect((await get(`members/${asha}`)).aadhaarLast4).toBe('5246');
    const other = await register('Ravi', { aadhaar: AADHAAR });
    expect((await get(`members/${other}`)).aadhaarLast4).toBe('2346');

    const outsider = await createUser('outsider@stories.test');
    expect(await failure(call(members.revealAadhaar, outsider, { orgId: org, memberId: asha }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await call(members.revealAadhaar, lib, { orgId: org, memberId: asha }, requestId)).toEqual({ aadhaar: '499118665246' });
    const log = await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.revealAadhaar').get();
    expect(log.docs.map((d) => d.get('requestId'))).toEqual([requestId]);
    // Nothing keeps the number for replays: no idempotency record, and the same requestId is checked afresh.
    expect((await db.collection('idempotency').where('fn', '==', 'members-revealAadhaar').get()).size).toBe(0);
    expect(await failure(call(members.revealAadhaar, outsider, { orgId: org, memberId: asha }, requestId))).toBe('FORBIDDEN');
    expect(await call(members.revealAadhaar, lib, { orgId: org, memberId: asha }, null)).toEqual({ aadhaar: '499118665246' });
  });
});

describe('shelving in bulk', () => {
  const idOf = async (code: string) => (await db.collection(`orgs/${org}/copies`).where('code', '==', code).get()).docs[0].id;
  const newShelf = async (branchId = central) => (await call<{ locationId: string }>(locations.create, lib, { orgId: org, branchId, code: '', label: 'New arrivals', kind: 'SHELF' })).locationId;
  const shelve = (locationId: string, copyIds: string[], by = lib, branchId = central) =>
    call<{ shelved: number; unchanged: number }>(shelving.shelve, by, { orgId: org, branchId, locationId, copyIds });

  it('puts new and returned copies on one shelf, and leaves ones already there alone', async () => {
    const codes = await acquire(bookId, 3);
    const ids = await Promise.all(codes.map(idOf));
    const m = await register('Asha');
    await subscribe(m);
    await issue(m, [codes[0]]);
    await giveBack([codes[0]]);
    await call(copies.inspect, lib, { orgId: org, copyId: ids[0], outcome: 'PASS', condition: 'GOOD', note: '' });
    expect(await get(`copies/${ids[0]}`)).toMatchObject({ status: 'AVAILABLE', locationId: null });

    const shelf = await newShelf();
    expect(await shelve(shelf, ids)).toEqual({ shelved: 3, unchanged: 0 });
    for (const c of ids) expect((await get(`copies/${c}`)).locationId).toBe(shelf);
    const events = await path(`copies/${ids[1]}`).collection('events').where('type', '==', 'SHELVED').get();
    expect(events.docs[0].get('ref')).toEqual({ from: null, to: shelf });
    expect(await shelve(shelf, ids.slice(0, 1))).toEqual({ shelved: 0, unchanged: 1 });
  });

  it('refuses copies on loan or at another branch, and staff of other branches (nothing is moved)', async () => {
    const [here, lent] = await Promise.all((await acquire(bookId, 2)).map(idOf));
    const [there] = await Promise.all((await acquire(bookId, 1, north)).map(idOf));
    const shelf = await newShelf();
    await path(`copies/${lent}`).update({ status: 'ISSUED' });
    expect(await failure(shelve(shelf, [here, lent]))).toBe('COPY_STATE');
    expect(await failure(shelve(shelf, [here, there]))).toBe('OTHER_BRANCH');
    expect(await failure(shelve(await newShelf(north), [there], lib2, north))).toBe('FORBIDDEN');
    expect(await failure(shelve(shelf, [here, here]))).toBe('INVALID_INPUT');
    expect((await get(`copies/${here}`)).locationId).toBeNull();
  });
});

describe('numbering settings', () => {
  const setNumbering = (branchId: string, patterns: Record<string, string>, by = sa) =>
    call(numbering.setBranchNumbering, by, { orgId: org, branchId, copy: '', member: '', location: '', employee: '', ...patterns });
  const membership = async (u: TestUser) => (await db.doc(`users/${u.uid}/memberships/${org}`).get()).data()!;
  const shelf = async (branchId: string, code = '') => (await call<{ code: string }>(locations.create, lib, { orgId: org, branchId, code, label: 'Fiction', kind: 'SHELF' })).code;

  it("numbers copies and members with the branch's own patterns; other branches keep the defaults", async () => {
    await setNumbering(north, { copy: '{BRANCH}-{BOOK}-{SEQ:3}', member: '{BRANCH}{YY}-{SEQ:4}' });
    expect(await acquire(bookId, 2, north)).toEqual(['NTH-000001-001', 'NTH-000001-002']);
    expect(await acquire(bookId, 1)).toEqual(['BK000001-CP01']);
    // A branch that keeps the earlier default carries on from the title's copy count.
    await setNumbering(central, { copy: 'COPY-{BOOK}-{SEQ:2}' });
    expect(await acquire(bookId, 1)).toEqual(['COPY-000001-02']);
    const m = (await call<{ code: string }>(members.register, lib, { orgId: org, homeBranchId: north, fullName: 'Ravi', dob: '1990-05-01', phone: '9811111111' })).code;
    expect(m).toMatch(/^NTH\d{2}-0001$/);
    const c = await call<{ code: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha', dob: '1990-05-01', phone: '9822222222' });
    expect(c.code).toBe('CEN-M000001');
  });

  it('only branch managers of the org may change numbering, and bad patterns are refused', async () => {
    expect(await failure(setNumbering(central, { copy: 'C-{SEQ}' }, lib))).toBe('FORBIDDEN');
    expect(await failure(setNumbering(central, { member: 'MEM-' }))).toBe('INVALID_INPUT');
    expect(await failure(setNumbering(central, { member: 'M-{BOOK}-{SEQ}' }))).toBe('INVALID_INPUT');
  });

  it('refuses a pattern that would repeat an existing code', async () => {
    await register('Asha'); // CEN-M000001
    await setNumbering(central, { member: 'CEN-M00000{SEQ}' });
    expect(await failure(register('Ravi'))).toBe('CODE_TAKEN');
  });

  it('refuses a copy pattern that would repeat a copy code, whatever the barcodes, and uses up no numbers', async () => {
    expect(await acquire(bookId, 2)).toEqual(['BK000001-CP01', 'BK000001-CP02']);
    await setNumbering(central, { copy: 'BK{BOOK}-CP0{SEQ}' });
    // BK000001-CP01 is taken both as a code and as a barcode: the pattern is what staff are told about.
    expect(await failure(acquire(bookId, 1))).toBe('CODE_TAKEN');
    expect(await failure(call(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: 1, acquisitionCostMinor: 0, barcodes: ['PRINTED-0001'] }))).toBe('CODE_TAKEN');
    await setNumbering(central, { copy: '' });
    expect(await acquire(bookId, 1)).toEqual(['BK000001-CP03']);
  });

  it('numbers shelves per branch when the code is left blank', async () => {
    expect(await shelf(central)).toBe('CEN-SH-001');
    expect(await shelf(central)).toBe('CEN-SH-002');
    expect(await shelf(north)).toBe('NTH-SH-001');
    await setNumbering(north, { location: '{BRANCH}-{KIND}{SEQ:2}' });
    expect(await shelf(north)).toBe('NTH-SH01');
    expect(await failure(shelf(central, 'CEN-SH-001'))).toBe('DUPLICATE_LOCATION');
  });

  it('gives staff a unique employee ID that survives role changes', async () => {
    expect((await membership(lib)).employeeId).toBe('CEN-E0001'); // granted first in setup
    await grant(lib, ['LIBRARIAN', 'DELIVERY_PERSON'], [central]);
    expect((await membership(lib)).employeeId).toBe('CEN-E0001');
    await setNumbering(north, { employee: '{BRANCH}-E{SEQ:3}' });
    const del = await createUser('del@stories.test');
    await grant(del, ['DELIVERY_PERSON'], [north]);
    expect((await membership(del)).employeeId).toBe('NTH-E001');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: del.email, roles: ['DELIVERY_PERSON'], branchIds: [north], employeeId: 'kol-7' });
    expect((await membership(del)).employeeId).toBe('KOL-7');
    expect(await failure(call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib2.email, roles: ['LIBRARIAN'], branchIds: [central], employeeId: 'KOL-7' }))).toBe(
      'EMPLOYEE_ID_TAKEN',
    );
    // The old ID is free again once replaced.
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib2.email, roles: ['LIBRARIAN'], branchIds: [central], employeeId: 'NTH-E001' });
  });

  it('numbers new catalogue titles with the catalogue pattern; book numbers never repeat', async () => {
    expect(await failure(call(numbering.setBookNumbering, lib, { book: 'B-{SEQ:5}' }))).toBe('FORBIDDEN');
    await call(numbering.setBookNumbering, sa, { book: 'B{YY}-{SEQ:5}' });
    const next = await newBook('Kidnapped');
    const book = (await db.doc(`books/${next}`).get()).data()!;
    expect(book.code).toMatch(/^B\d{2}-00002$/);
    expect(await acquire(next, 1)).toEqual(['BK000002-CP01']);
    await call(numbering.setBookNumbering, sa, { book: '' });
    expect((await db.doc(`books/${await newBook('Catriona')}`).get()).get('code')).toBe('BOOK-000003');
  });
});

describe('member self sign-up', () => {
  it('a signed-in adult joins a branch, adds a child and buys plans for both', async () => {
    const tara = await createUser('tara@example.com');
    const options = await call<{ organizations: { orgId: string; branches: { id: string; name: string }[] }[] }>(me.joinOptions, tara, {}, null);
    expect(
      options.organizations
        .find((o) => o.orgId === org)
        ?.branches.map((b) => b.name)
        .sort(),
    ).toEqual(['Central', 'North']);

    const unverified = await createUser('late@example.com', { verified: false });
    expect(await failure(call(me.join, unverified, { orgId: org, branchId: north, fullName: 'Late Reader', dob: '1990-01-01', phone: '9811100001' }))).toBe('EMAIL_NOT_VERIFIED');
    expect(await failure(call(me.join, tara, { orgId: org, branchId: north, fullName: 'Tara Young', dob: '2012-01-01', phone: '9811100002' }))).toBe('INVALID_INPUT');

    const { memberId, code } = await call<{ memberId: string; code: string }>(me.join, tara, { orgId: org, branchId: north, fullName: 'Tara Menon', dob: '1991-03-04', phone: '98111 00003' });
    expect(code).toMatch(/^NTH-M\d{6}$/);
    expect(await get(`members/${memberId}`)).toMatchObject({ accountHolderUid: tara.uid, emailLower: 'tara@example.com', homeBranchId: north, audience: 'ADULTS', source: 'SELF' });
    expect(await failure(call(me.join, tara, { orgId: org, branchId: central, fullName: 'Tara Again', dob: '1991-03-04', phone: '9811100004' }))).toBe('ALREADY_MEMBER');
    // A phone number already used by a member is refused.
    const other = await createUser('other@example.com');
    expect(await failure(call(me.join, other, { orgId: org, branchId: central, fullName: 'Other', dob: '1980-01-01', phone: '9811100003' }))).toBe('DUPLICATE_PHONE');

    const child = await call<{ memberId: string }>(me.addChild, tara, { orgId: org, guardianMemberId: memberId, fullName: 'Ishaan Menon', dob: '2017-06-01', relationship: 'Mother' });
    expect(await get(`members/${child.memberId}`)).toMatchObject({ audience: 'CHILDREN', homeBranchId: north, guardian: { memberId, relationship: 'Mother' } });
    expect(await failure(call(me.addChild, other, { orgId: org, guardianMemberId: memberId, fullName: 'Not Mine', dob: '2017-06-01', relationship: 'Aunt' }))).toBe('FORBIDDEN');
    expect(await failure(call(me.addChild, tara, { orgId: org, guardianMemberId: memberId, fullName: 'Grown Up', dob: '1999-06-01', relationship: 'Son' }))).toBe('INVALID_INPUT');

    // Both show up for Tara, with plans to buy; she subscribes for herself and the child.
    const view = await call<{ memberships: { memberId: string; self: boolean; orgName: string; branch: { name: string }; plans: { id: string }[] }[] }>(me.overview, tara, {}, null);
    expect(view.memberships.map((m) => m.memberId).sort()).toEqual([memberId, child.memberId].sort());
    // The family shares one read of the organization and branch; each membership still carries their names.
    expect(view.memberships.every((m) => m.orgName && m.branch.name)).toBe(true);
    expect(view.memberships.find((m) => m.memberId === memberId)!.plans.map((p) => p.id)).toContain(planId);
    const own = await call<{ subscriptionId: string }>(me.subscribe, tara, { orgId: org, memberId, planId });
    const kid = await call<{ subscriptionId: string }>(me.subscribe, tara, { orgId: org, memberId: child.memberId, planId });
    expect((await get(`subscriptions/${own.subscriptionId}`)).status).toBe('PENDING_PAYMENT');
    expect((await get(`subscriptions/${kid.subscriptionId}`)).memberId).toBe(child.memberId);
  });
});
