import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as catalog from '../../src/catalogue/books.js';
import { db } from '../../src/core/firebase.js';
import * as batches from '../../src/imports/batches.js';
import { applyRow } from '../../src/imports/apply.js';
import { resumeStalledImports, workImport } from '../../src/imports/job.js';
import { loadContext, plainReader } from '../../src/imports/check.js';
import { rowBlocker, undoRow } from '../../src/imports/rollback.js';
import * as fns from '../../src/index.js';
import * as copies from '../../src/inventory/copies.js';
import * as memberDelete from '../../src/members/delete.js';
import * as notes from '../../src/members/notes.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Importing from an old system (docs/IMPORT.md, docs/DECISIONS.md D70): a file's rows are checked (changing nothing),
 * imported in parts by the job, each row once however often it comes, and rolled back while nothing has happened to
 * what came in. The job's slices are run here directly (no functions emulator). Synthetic data only.
 */

let sa: TestUser, owner: TestUser, branchOwner: TestUser, lib: TestUser;
let org: string, central: string, north: string, planId: string, bookId: string;

type Row = Record<string, string>;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
/** A new batch; rows are numbered from 1 here (`send`), so the last row number is the count unless `extra` says. */
const make = (by: TestUser, kind: string, rowCount: number, extra: Record<string, unknown> = {}, requestId?: string) =>
  call<{ batchId: string }>(batches.create, by, { orgId: org, kind, fileName: `${kind.toLowerCase()}.xlsx`, rowCount, lastRow: rowCount, ...extra }, requestId).then((r) => r.batchId);
const send = (by: TestUser, batchId: string, rows: Row[], from = 1) => call(batches.addRows, by, { orgId: org, batchId, rows: rows.map((cells, i) => ({ n: from + i, cells })) });
const act = (fn: typeof batches.check, by: TestUser, batchId: string, extra: Record<string, unknown> = {}, requestId?: string) =>
  call<{ status: string }>(fn, by, { orgId: org, batchId, ...extra }, requestId);
/** Runs the job's slices until the batch leaves its hands. */
async function drain(batchId: string) {
  for (let i = 0; i < 50 && (await workImport(org, batchId, { queue: false })); i++);
}
const batch = async (batchId: string) => (await db.doc(`orgs/${org}/imports/${batchId}`).get()).data()!;
const rowsOf = async (batchId: string) =>
  (
    await call<{ rows: { n: number; state: string; issues: { field: string | null; message: string; fix: string; level: string }[]; error: string | null }[] }>(
      batches.rows,
      owner,
      { orgId: org, batchId },
      null,
    )
  ).rows;
/** A file brought in from start to finish; resolves to the batch. */
async function importFile(kind: string, rows: Row[], extra: Record<string, unknown> = {}) {
  const id = await make(owner, kind, rows.length, extra);
  await send(owner, id, rows);
  await act(batches.check, owner, id);
  await drain(id);
  await act(batches.run, owner, id);
  await drain(id);
  return id;
}
const membersByLegacy = async (legacy: string) => (await db.collection(`orgs/${org}/members`).where('legacyNumber', '==', legacy).get()).docs;

const today = new Date().toISOString().slice(0, 10);
const daysFrom = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const [d, m, y] = [today.slice(8, 10), today.slice(5, 7), today.slice(0, 4)];

const FAMILY: Row[] = [
  { oldNumber: 'OLD-1', fullName: 'Asha Rao', dob: '12/05/1985', phone: '98765 00011', email: 'asha@example.com', branch: 'cen' },
  // A child, after the parent in the file, with the parent as guardian.
  { oldNumber: 'OLD-2', fullName: 'Ravi Rao', dob: `${d}/${m}/${Number(y) - 8}`, branch: 'CEN', guardianOldNumber: 'OLD-1', relationship: 'Mother' },
  { oldNumber: 'OLD-3', fullName: 'Meera Iyer', dob: '1979-01-30', phone: '+91 98765 00012', branch: 'North', addressLine1: '4 Lake Road', city: 'Bengaluru', state: 'Karnataka', pinCode: '560034' },
];

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, branchOwner, lib] = await Promise.all(['own', 'bo', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(branchOwner, ['BRANCH_OWNER'], [central]);
  await give(lib, ['LIBRARIAN'], [central]);
  planId = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Monthly Two',
      options: [
        { duration: 'MONTHLY', priceMinor: 30000 },
        { duration: 'ANNUAL', priceMinor: 300000 },
      ],
      depositMinor: 100000,
      maxSimultaneousBooks: 2,
      audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
    })
  ).planId;
  const authorId = (await call<{ id: string }>(catalog.authors.create, sa, { name: 'Robert Louis Stevenson' })).id;
  bookId = (
    await call<{ bookId: string }>(catalog.create, sa, {
      title: 'Treasure Island',
      isbn: '978-0-306-40615-7',
      authorIds: [authorId],
      language: 'en',
      genres: ['FICTION'],
      ageGroup: 'ADULTS',
      readingLevel: 'INTERMEDIATE',
    })
  ).bookId;
});

describe('while Imports is Upcoming (D94)', () => {
  /** Through `api`, as the console calls: the router's module check runs first. */
  const api = <R>(action: string, by: TestUser, data: Record<string, unknown>, command = true) =>
    call<R>(fns.api, by, { action, orgId: org, ...data, ...(command ? { requestId: randomUUID() } : {}) }, null);
  const setImports = (state: 'UPCOMING' | 'ON') => call(modules.set, sa, { orgId: org, branchId: null, states: { imports: state } });

  it('a Super Admin imports a file end to end: the router lets them in and the job works the steps they start', async () => {
    await setImports('UPCOMING');
    const { batchId } = await api<{ batchId: string }>('imports-create', sa, { kind: 'MEMBERS', fileName: 'members.xlsx', rowCount: 3, lastRow: 3 });
    await api('imports-addRows', sa, { batchId, rows: FAMILY.map((cells, i) => ({ n: i + 1, cells })) });
    await api('imports-check', sa, { batchId });
    await drain(batchId);
    expect((await batch(batchId)).status).toBe('CHECKED');
    await api('imports-run', sa, { batchId });
    await drain(batchId);
    expect((await batch(batchId)).status).toBe('DONE');
    expect(await membersByLegacy('OLD-1')).toHaveLength(1);
    // Staff are refused as if it were off; they don't learn it is being tried.
    expect(await failure(api('imports-list', owner, {}, false))).toBe('MODULE_OFF');
  });

  it('the job leaves a step started by someone else waiting until the module is On', async () => {
    const id = await make(owner, 'MEMBERS', 3);
    await send(owner, id, FAMILY);
    await act(batches.check, owner, id);
    await setImports('UPCOMING');
    await drain(id);
    expect((await batch(id)).status).toBe('CHECKING');
    await setImports('ON');
    await drain(id);
    expect((await batch(id)).status).toBe('CHECKED');
  });
});

describe('who may import', () => {
  it('an owner with every branch and a Super Admin; not an owner of one branch, nor a librarian', async () => {
    expect(await make(owner, 'MEMBERS', 3)).toBeTruthy();
    expect(await make(sa, 'MEMBERS', 3)).toBeTruthy();
    expect(await failure(make(branchOwner, 'MEMBERS', 3))).toBe('FORBIDDEN');
    expect(await failure(make(lib, 'MEMBERS', 3))).toBe('FORBIDDEN');
    // Nor do they see the imports, or a batch's rows.
    const id = await make(owner, 'MEMBERS', 3);
    expect(await failure(call(batches.list, branchOwner, { orgId: org }, null))).toBe('FORBIDDEN');
    expect(await failure(call(batches.rows, lib, { orgId: org, batchId: id }, null))).toBe('FORBIDDEN');
    expect(await failure(act(batches.check, branchOwner, id))).toBe('FORBIDDEN');
  });

  it('a new batch is audited apart, for those who may import; a replay makes no second batch', async () => {
    const requestId = randomUUID();
    const id = await make(owner, 'MEMBERS', 3, { keepNumbers: true }, requestId);
    expect(await make(owner, 'MEMBERS', 3, { keepNumbers: true }, requestId)).toBe(id);
    expect((await db.collection(`orgs/${org}/imports`).get()).size).toBe(1);
    const [entry] = await expectDetailsApart(org, 'import.create', 'records.import');
    expect(entry).toMatchObject({ actorUid: owner.uid, entityId: id, after: { kind: 'MEMBERS', rowCount: 3, keepNumbers: true } });
  });
});

describe('the check (a dry run)', () => {
  it('finds every problem with its row number and a fix, and changes nothing', async () => {
    await call(members.register, sa, { orgId: org, homeBranchId: central, fullName: 'Kept Phone', dob: '1990-05-01', phone: '9876500099' });
    const rows: Row[] = [
      ...FAMILY,
      { oldNumber: 'OLD-4', fullName: '', dob: '01/01/1990', phone: '98765 00013', branch: 'CEN' },
      { oldNumber: 'OLD-5', fullName: 'Bad Phone', dob: '01/01/1990', phone: '12345', email: 'not-an-email', branch: 'CEN' },
      { oldNumber: 'OLD-1', fullName: 'Asha Again', dob: '12/05/1985', phone: '98765 00011', branch: 'CEN' },
      { oldNumber: 'OLD-7', fullName: 'Known Phone', dob: '1990-01-01', phone: '9876500099', branch: 'CEN' },
      { oldNumber: 'OLD-8', fullName: 'No Branch', dob: '31.12.1990', phone: '98765 00014', branch: 'XYZ' },
      { oldNumber: 'OLD-9', fullName: 'Lone Child', dob: daysFrom(-365 * 5), branch: 'CEN' },
      { oldNumber: 'OLD-10', fullName: 'Not A Date', dob: '30/02/1990', phone: '98765 00015', branch: 'CEN' },
    ];
    const id = await make(owner, 'MEMBERS', rows.length);
    // Every row must arrive before the check, in plain words.
    await send(owner, id, rows.slice(0, 4));
    const missing = act(batches.check, owner, id);
    await expect(missing).rejects.toThrow('6 of the 10 rows have not arrived yet. Upload the file again.');
    expect(await failure(act(batches.check, owner, id))).toBe('IMPORT_ROWS_MISSING');
    await send(owner, id, rows.slice(4), 5);
    await act(batches.check, owner, id);
    await drain(id);

    const b = await batch(id);
    expect(b.status).toBe('CHECKED');
    expect(b.counts).toMatchObject({ OK: 3, PROBLEM: 7 });
    const got = await rowsOf(id);
    const problems = (n: number) =>
      got
        .find((r) => r.n === n)!
        .issues.filter((i) => i.level === 'PROBLEM')
        .map((i) => [i.field, i.message]);
    expect(got.slice(0, 3).map((r) => r.state)).toEqual(['OK', 'OK', 'OK']);
    expect(problems(4)).toEqual([['fullName', 'This column is empty.']]);
    expect(problems(5)).toEqual([
      ['phone', '"12345" is not a mobile number.'],
      ['email', '"not-an-email" is not an email address.'],
    ]);
    expect(problems(6)).toEqual(
      expect.arrayContaining([
        ['oldNumber', 'This old member number is also in row 1.'],
        ['phone', 'This mobile number is also in row 1.'],
      ]),
    );
    expect(problems(7)).toEqual([['phone', 'Another member already uses this mobile number.']]);
    expect(problems(8)).toEqual([['branch', 'No open branch has the code or name "XYZ".']]);
    expect(problems(9)).toEqual([['guardianOldNumber', 'Members under 18 need a guardian.']]);
    expect(problems(10)).toEqual([['dob', '"30/02/1990" is not a date.']]);
    // Each says how to put it right.
    expect(got.find((r) => r.n === 5)!.issues[0].fix).toBe('Write a 10-digit Indian mobile number, e.g. 98765 43210.');
    // Nothing was imported: only the member registered by hand.
    expect((await db.collection(`orgs/${org}/members`).get()).size).toBe(1);
    expect((await db.collection(`orgs/${org}/importKeys`).get()).size).toBe(0);
    expect((await expectDetailsApart(org, 'import.check', 'records.import'))[0]).toMatchObject({ entityId: id, after: { status: 'CHECKING', rows: 10 } });
  });

  it('rows keep their line in the file, gaps and all; a row past the last is refused', async () => {
    // The heading is row 1, and an empty line (row 3) was left out by the browser: rows 2 and 4 of 2 rows.
    const id = await make(owner, 'MEMBERS', 2, { lastRow: 4 });
    await call(batches.addRows, owner, {
      orgId: org,
      batchId: id,
      rows: [
        { n: 2, cells: FAMILY[0] },
        { n: 4, cells: FAMILY[2] },
      ],
    });
    await expect(call(batches.addRows, owner, { orgId: org, batchId: id, rows: [{ n: 5, cells: FAMILY[1] }] })).rejects.toThrow('Row 5 is past row 4, the last of the file this import was made for.');
    await act(batches.check, owner, id);
    await drain(id);
    expect((await rowsOf(id)).map((r) => [r.n, r.state])).toEqual([
      [2, 'OK'],
      [4, 'OK'],
    ]);
    expect((await batch(id)).progress).toEqual({ done: 2, total: 2 });
    await act(batches.run, owner, id);
    await drain(id);
    expect((await batch(id)).counts).toMatchObject({ DONE: 2 });
    expect((await membersByLegacy('OLD-3'))[0].get('imported.row')).toBe(4);
    // The last row number can't be before the count.
    expect(await failure(make(owner, 'MEMBERS', 3, { lastRow: 2 }))).toBe('INVALID_INPUT');
  });

  it('refuses steps out of order', async () => {
    const id = await make(owner, 'MEMBERS', 1);
    await send(owner, id, FAMILY.slice(0, 1));
    expect(await failure(act(batches.run, owner, id))).toBe('INVALID_TRANSITION');
    expect(await failure(act(batches.rollback, owner, id, { reason: 'Wrong file' }))).toBe('INVALID_TRANSITION');
    await act(batches.check, owner, id);
    // Rows can't change once the check has started, nor the import be left while it is being checked.
    expect(await failure(send(owner, id, FAMILY.slice(0, 1)))).toBe('INVALID_TRANSITION');
    expect(await failure(act(batches.cancel, owner, id))).toBe('INVALID_TRANSITION');
    await drain(id);
    await act(batches.cancel, owner, id);
    expect((await batch(id)).status).toBe('CANCELLED');
    expect(await failure(act(batches.run, owner, id))).toBe('INVALID_TRANSITION');
    // A file whose rows all have problems has nothing to import, in plain words.
    const bad = await make(owner, 'MEMBERS', 1);
    await send(owner, bad, [{ oldNumber: 'X1', fullName: 'No Date', branch: 'CEN', phone: '98765 00031' }]);
    await act(batches.check, owner, bad);
    await drain(bad);
    await expect(act(batches.run, owner, bad)).rejects.toThrow('No row of this file can be imported. Fix the problems the check found, then upload the file again.');
  });
});

describe('the import', () => {
  it('brings in members (adults first, then their children), keeps the old number, and a rerun never duplicates', async () => {
    const id = await importFile('MEMBERS', [...FAMILY, { oldNumber: 'CEN-M000500', fullName: 'Kept Number', dob: '1970-03-03', phone: '98765 00016', branch: 'CEN' }], { keepNumbers: true });
    const b = await batch(id);
    expect(b.status).toBe('DONE');
    expect(b.counts).toMatchObject({ DONE: 4 });
    const [asha] = await membersByLegacy('OLD-1');
    const [ravi] = await membersByLegacy('OLD-2');
    const [kept] = await membersByLegacy('CEN-M000500');
    expect(asha.data()).toMatchObject({
      fullName: 'Asha Rao',
      dob: '1985-05-12',
      phone: '+919876500011',
      homeBranchId: central,
      source: 'IMPORT',
      status: 'ACTIVE',
      imported: { batchId: id, row: 1 },
    });
    expect(ravi.data()).toMatchObject({ isMinor: true, guardian: { memberId: asha.id, name: 'Asha Rao', relationship: 'Mother' } });
    expect((await membersByLegacy('OLD-3'))[0].data()).toMatchObject({ homeBranchId: north, address: { line1: '4 Lake Road', postalCode: '560034' } });
    // The number fits the branch's series and is free: kept, and the series moves past it.
    expect(kept.get('code')).toBe('CEN-M000500');
    // Children come in after every adult, so Ravi takes the next number in the moved series, and a new member the one after.
    expect(ravi.get('code')).toBe('CEN-M000501');
    const next = await call<{ memberId: string; code: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'New Member', dob: '1990-05-01', phone: '9876500077' });
    expect(next.code).toBe('CEN-M000502');
    // An old number that doesn't fit: a new one, the old kept on the record.
    expect(asha.get('code')).toMatch(/^CEN-M\d{6}$/);
    expect((await expectDetailsApart(org, 'member.import', 'members.view')).length).toBe(4);

    // The same file again: every row is already imported, so nothing is left to import.
    const again = await make(owner, 'MEMBERS', 3);
    await send(owner, again, FAMILY);
    await act(batches.check, owner, again);
    await drain(again);
    expect((await batch(again)).counts).toMatchObject({ SKIPPED: 3 });
    expect((await rowsOf(again))[0].issues[0].message).toBe('Already imported (row 1 of an earlier import), so it is left out.');
    expect(await failure(act(batches.run, owner, again))).toBe('IMPORT_NOTHING_TO_DO');
    expect((await membersByLegacy('OLD-1')).length).toBe(1);
  });

  it('two imports of the same rows at once bring each in once', async () => {
    const [a, b] = await Promise.all([make(owner, 'MEMBERS', 3), make(sa, 'MEMBERS', 3)]);
    await Promise.all([send(owner, a, FAMILY), send(sa, b, FAMILY)]);
    await Promise.all([act(batches.check, owner, a), act(batches.check, sa, b)]);
    await Promise.all([drain(a), drain(b)]);
    await Promise.all([act(batches.run, owner, a), act(batches.run, sa, b)]);
    await Promise.all([drain(a), drain(b)]);
    const [ca, cb] = [(await batch(a)).counts, (await batch(b)).counts];
    expect((ca.DONE ?? 0) + (cb.DONE ?? 0)).toBe(3);
    expect((ca.SKIPPED ?? 0) + (cb.SKIPPED ?? 0)).toBe(3);
    for (const legacy of ['OLD-1', 'OLD-2', 'OLD-3']) expect((await membersByLegacy(legacy)).length).toBe(1);
    expect((await db.collection(`orgs/${org}/phoneIndex`).get()).size).toBe(2);
  });

  it('a replayed start runs the import once; a slice run twice changes nothing more', async () => {
    const id = await make(owner, 'MEMBERS', 3);
    await send(owner, id, FAMILY);
    await act(batches.check, owner, id);
    await drain(id);
    const requestId = randomUUID();
    expect(await act(batches.run, owner, id, {}, requestId)).toEqual({ status: 'IMPORTING' });
    expect(await act(batches.run, owner, id, {}, requestId)).toEqual({ status: 'IMPORTING' });
    // Two workers at once: the lease lets one through.
    await Promise.all([drain(id), drain(id)]);
    expect((await batch(id)).counts).toMatchObject({ DONE: 3 });
    expect((await auditLines('import.run')).length).toBe(1);
    expect((await db.collection(`orgs/${org}/members`).get()).size).toBe(3);
  });

  it('brings in plans, deposits and books on loan for imported members', async () => {
    await importFile('MEMBERS', FAMILY);
    const codes = (await call<{ codes: string[] }>(copies.acquire, sa, { orgId: org, branchId: central, bookId, quantity: 2, acquisitionCostMinor: 39900 })).codes;
    const subs = await importFile('SUBSCRIPTIONS', [
      { oldNumber: 'OLD-1', plan: 'monthly two', startDate: daysFrom(-10), endDate: daysFrom(20), amountPaid: '₹300' },
      { oldNumber: 'OLD-404', plan: 'Monthly Two', startDate: daysFrom(-10), endDate: daysFrom(20), amountPaid: '300' },
      { oldNumber: 'OLD-3', plan: 'Gold', startDate: daysFrom(-10), endDate: daysFrom(-1), amountPaid: '300' },
    ]);
    const subRows = await rowsOf(subs);
    expect(subRows.map((r) => r.state)).toEqual(['DONE', 'PROBLEM', 'PROBLEM']);
    expect(subRows[1].issues[0]).toMatchObject({ field: 'oldNumber', message: 'No member with old number OLD-404 has been imported.' });
    expect(subRows[2].issues.map((i) => i.field)).toEqual(['plan', 'endDate']);
    const [asha] = await membersByLegacy('OLD-1');
    const sub = (await db.doc(`orgs/${org}/subscriptions/${asha.get('activeSubscriptionId') as string}`).get()).data()!;
    expect(sub).toMatchObject({ status: 'ACTIVE', planId, paidElsewhereMinor: 30000, amountDue: { totalMinor: 0 }, paymentId: null, planSnapshot: { duration: 'MONTHLY', maxSimultaneousBooks: 2 } });
    expect(asha.get('planName')).toBe('Monthly Two');

    await importFile('DEPOSITS', [{ oldNumber: 'OLD-1', amount: '1,000.50', paidOn: '01/04/2024' }]);
    const account = await db.doc(`orgs/${org}/depositAccounts/${asha.id}`).get();
    expect(account.get('balanceMinor')).toBe(100050);

    const loans = await importFile('LOANS', [
      { oldNumber: 'OLD-1', barcode: codes[0], title: 'Treasure Island', issuedOn: daysFrom(-3), dueOn: daysFrom(11) },
      { oldNumber: 'OLD-1', isbn: '0306406152', issuedOn: daysFrom(-2) },
      { oldNumber: 'OLD-3', barcode: codes[0], issuedOn: daysFrom(-2) },
    ]);
    const loanRows = await rowsOf(loans);
    expect(loanRows.map((r) => r.state)).toEqual(['DONE', 'DONE', 'PROBLEM']);
    // A copy is on one loan only; and OLD-3 has no plan in StoryMaze.
    expect(loanRows[2].issues.map((i) => i.message)).toEqual(expect.arrayContaining(['This copy is also in row 1.']));
    const copySnaps = await db.collection(`orgs/${org}/copies`).get();
    expect(copySnaps.docs.every((c) => c.get('status') === 'ISSUED')).toBe(true);
    expect((await asha.ref.get()).get('activeLoanCount')).toBe(2);
    const loan = (await db.collection(`orgs/${org}/loans`).where('memberId', '==', asha.id).get()).docs.find((l) => l.get('copyCode') === codes[0])!;
    expect(loan.data()).toMatchObject({ status: 'ACTIVE', subscriptionId: asha.get('activeSubscriptionId'), imported: { batchId: loans, row: 1, dueOn: daysFrom(11) } });
    expect((await expectDetailsApart(org, 'loan.import', 'members.view')).length).toBe(2);
  });
});

/** OLD-1 (Asha) imported with a plan lending 2 books at a time, and `n` copies of the book at Central. */
async function memberWithPlan(n: number) {
  await importFile('MEMBERS', FAMILY);
  await importFile('SUBSCRIPTIONS', [{ oldNumber: 'OLD-1', plan: 'Monthly Two', startDate: daysFrom(-10), endDate: daysFrom(20), amountPaid: '300' }]);
  return (await call<{ codes: string[] }>(copies.acquire, sa, { orgId: org, branchId: central, bookId, quantity: n, acquisitionCostMinor: 39900 })).codes;
}

describe('rows that need a second look', () => {
  it('more books on loan than the plan lends: a warning at the check, and the books still come in', async () => {
    const codes = await memberWithPlan(3);
    const id = await importFile(
      'LOANS',
      codes.map((code) => ({ oldNumber: 'OLD-1', barcode: code, issuedOn: daysFrom(-3) })),
    );
    const rows = await rowsOf(id);
    expect(rows.map((r) => r.state)).toEqual(['DONE', 'DONE', 'DONE']);
    const [asha] = await membersByLegacy('OLD-1');
    expect(rows[2].issues).toEqual([
      expect.objectContaining({ field: 'oldNumber', level: 'WARNING', message: `This is book 3 on loan to member ${asha.get('code') as string}, whose plan lends 2 at a time.` }),
    ]);
    expect(rows[0].issues).toEqual([]);
    expect((await asha.ref.get()).get('activeLoanCount')).toBe(3);
  });

  it("a row that can't be written is tried again, then failed with a reason, and the rest of the file comes in", async () => {
    const codes = await memberWithPlan(2);
    // A copy whose record lacks its title: writing its loan is refused by Firestore on every try.
    const broken = (await db.collection(`orgs/${org}/copies`).where('code', '==', codes[0]).get()).docs[0];
    await broken.ref.update({ bookTitle: FieldValue.delete() });
    const id = await importFile(
      'LOANS',
      codes.map((code) => ({ oldNumber: 'OLD-1', barcode: code, issuedOn: daysFrom(-3) })),
    );
    const b = await batch(id);
    expect(b.status).toBe('DONE');
    expect(b.counts).toMatchObject({ DONE: 1, FAILED: 1 });
    const rows = await rowsOf(id);
    expect(rows[0]).toMatchObject({ state: 'FAILED', error: 'StoryMaze could not write this row (it was tried 3 times). Check the row in the file, then import it again in a new file.' });
    expect(rows[1].state).toBe('DONE');
    expect((await db.doc(`orgs/${org}/imports/${id}/importRows/000001`).get()).get('tries')).toBe(3);
    expect((await broken.ref.get()).get('status')).toBe('AVAILABLE');
  });
});

describe('rolling back', () => {
  it('removes what an import brought in while nothing has happened to it; refuses once something has', async () => {
    const people = await importFile('MEMBERS', FAMILY);
    const [asha] = await membersByLegacy('OLD-1');
    const [code] = (await call<{ codes: string[] }>(copies.acquire, sa, { orgId: org, branchId: central, bookId, quantity: 1, acquisitionCostMinor: 39900 })).codes;
    const plansFile = await importFile('SUBSCRIPTIONS', [{ oldNumber: 'OLD-1', plan: 'Monthly Two', startDate: daysFrom(-10), endDate: daysFrom(20), amountPaid: '300' }]);
    const loansFile = await importFile('LOANS', [{ oldNumber: 'OLD-1', barcode: code, issuedOn: daysFrom(-3) }]);

    // The members can't go while one has a plan (and a loan) brought in since: refused, nothing removed, the report says why.
    await act(batches.rollback, owner, people, { reason: 'Wrong branch in the file' });
    await drain(people);
    const refused = await batch(people);
    expect(refused.status).toBe('DONE');
    expect(refused.rollbackRefused).toMatchObject({ count: 1, rows: [{ n: 1, reason: expect.stringContaining('was changed since the import') }] });
    expect((await membersByLegacy('OLD-2')).length).toBe(1);

    // The plan can't go while a book is lent on it; the loan can.
    await act(batches.rollback, owner, plansFile, { reason: 'Wrong dates' });
    await drain(plansFile);
    expect((await batch(plansFile)).rollbackRefused.rows[0].reason).toMatch(/^Books were lent on the plan of member/);
    const requestId = randomUUID();
    await act(batches.rollback, owner, loansFile, { reason: 'Wrong copies' }, requestId);
    await act(batches.rollback, owner, loansFile, { reason: 'Wrong copies' }, requestId);
    await drain(loansFile);
    expect((await batch(loansFile)).status).toBe('ROLLED_BACK');
    const copy = (await db.collection(`orgs/${org}/copies`).get()).docs[0];
    expect(copy.data()).toMatchObject({ status: 'AVAILABLE', activeLoanId: null, lifetimeLoans: 0 });
    expect((await asha.ref.get()).get('activeLoanCount')).toBe(0);
    expect((await expectDetailsApart(org, 'loan.importUndone', 'members.view')).length).toBe(1);
    expect((await auditLines('import.rollback')).filter((l) => l.entityId === loansFile).length).toBe(1);
    // Now the plan, then the members.
    await act(batches.rollback, owner, plansFile, { reason: 'Wrong dates' });
    await drain(plansFile);
    expect((await batch(plansFile)).status).toBe('ROLLED_BACK');
    expect((await asha.ref.get()).get('activeSubscriptionId')).toBeNull();
    await act(batches.rollback, owner, people, { reason: 'Wrong branch in the file' });
    await drain(people);
    expect((await batch(people)).status).toBe('ROLLED_BACK');
    expect((await db.collection(`orgs/${org}/members`).get()).size).toBe(0);
    expect((await db.collection(`orgs/${org}/phoneIndex`).get()).size).toBe(0);
    expect((await db.collection(`orgs/${org}/importKeys`).get()).size).toBe(0);
    // Rolled back, the file can be imported again.
    const again = await importFile('MEMBERS', FAMILY);
    expect((await batch(again)).counts).toMatchObject({ DONE: 3 });
  });

  it('a note written on an imported member holds the rollback back; a member deleted by hand frees their row', async () => {
    const people = await importFile('MEMBERS', FAMILY.slice(2));
    const [meera] = await membersByLegacy('OLD-3');
    await call(notes.add, owner, { orgId: org, memberId: meera.id, text: 'Prefers large print.' });
    await act(batches.rollback, owner, people, { reason: 'Test' });
    await drain(people);
    expect((await batch(people)).rollbackRefused.rows[0].reason).toBe(`Notes were written on member ${meera.get('code') as string} since the import.`);
    // Only the owner of every branch rolls back.
    expect(await failure(act(batches.rollback, branchOwner, people, { reason: 'Test' }))).toBe('FORBIDDEN');

    const plan = await call<{ removes: { key: string }[] }>(memberDelete.deletePlan, sa, { orgId: org, memberId: meera.id }, null);
    expect(plan.removes.map((r) => r.key)).toContain('importKey');
  });

  it('a guardian stays while a child of theirs is kept, even one changed after the check', async () => {
    const people = await importFile('MEMBERS', FAMILY.slice(0, 2));
    const [asha] = await membersByLegacy('OLD-1');
    const [ravi] = await membersByLegacy('OLD-2');
    const rowDocs = (await db.collection(`orgs/${org}/imports/${people}/importRows`).orderBy('n').get()).docs;
    // At the check, the child brought in by the same import doesn't hold the guardian back: it goes first.
    expect(await rowBlocker(org, people, 'MEMBERS', rowDocs[0].get('result'), plainReader)).toBeNull();
    // Between the check and the undo, a note is written on the child: the child is kept, and so is the guardian.
    await call(notes.add, owner, { orgId: org, memberId: ravi.id, text: 'Reads every day.' });
    // 2026-12-20: rows are undone only while their batch is rolling back (a stopped one is left alone): started here,
    // its rows then undone by hand in the order the job takes them.
    await act(batches.rollback, owner, people, { reason: 'Test' });
    const by = { uid: owner.uid, email: owner.email };
    const { run } = await batch(people);
    await undoRow(org, people, 'MEMBERS', by, rowDocs[1], run);
    await undoRow(org, people, 'MEMBERS', by, rowDocs[0], run);
    const after = await rowsOf(people);
    expect(after.map((r) => r.state)).toEqual(['KEPT', 'KEPT']);
    expect((await db.doc(`orgs/${org}/imports/${people}/importRows/000001`).get()).get('blocker')).toBe(
      `Member ${asha.get('code') as string} is the guardian of member ${ravi.get('code') as string}, who was kept.`,
    );
    expect((await asha.ref.get()).exists).toBe(true);
    expect((await ravi.ref.get()).get('guardian.memberId')).toBe(asha.id);
  });
});

describe('a family is rolled back and retried together', () => {
  it('a child waits for a guardian whose row is still to be tried again, rather than failing without them', async () => {
    const id = await make(owner, 'MEMBERS', 2);
    await send(owner, id, FAMILY.slice(0, 2));
    await act(batches.check, owner, id);
    await drain(id);
    await act(batches.run, owner, id);
    // The guardian's row (row 1) is still waiting, as after a write that threw: the child's row is tried first here.
    const ctx = await loadContext(org, id, 'MEMBERS', false);
    const by = { uid: owner.uid, email: owner.email };
    await applyRow(ctx, by, 2);
    expect((await rowsOf(id)).map((r) => r.state)).toEqual(['OK', 'OK']);
    expect(
      await db
        .doc(`orgs/${org}/imports/${id}/importRows/000002`)
        .get()
        .then((r) => r.get('tries')),
    ).toBeUndefined();
    // The next pass brings in the guardian, then the child, with them as guardian.
    await drain(id);
    expect((await rowsOf(id)).map((r) => r.state)).toEqual(['DONE', 'DONE']);
    const [asha] = await membersByLegacy('OLD-1');
    expect((await membersByLegacy('OLD-2'))[0].get('guardian.memberId')).toBe(asha.id);
  });

  it('a guardian waits for a child whose undo is still to be tried again, rather than being kept for them', async () => {
    const people = await importFile('MEMBERS', FAMILY.slice(0, 2));
    const [asha] = await membersByLegacy('OLD-1');
    const rowDocs = (await db.collection(`orgs/${org}/imports/${people}/importRows`).orderBy('n').get()).docs;
    await act(batches.rollback, owner, people, { reason: 'Wrong file' });
    // The child's row is still waiting (its undo threw, say): the guardian's turn leaves the guardian as they are.
    await undoRow(org, people, 'MEMBERS', { uid: owner.uid, email: owner.email }, rowDocs[0], (await batch(people)).run);
    expect((await rowsOf(people)).map((r) => r.state)).toEqual(['DONE', 'DONE']);
    expect((await asha.ref.get()).exists).toBe(true);
    // The job's next pass removes the child, then the guardian.
    await drain(people);
    expect((await batch(people)).status).toBe('ROLLED_BACK');
    expect((await rowsOf(people)).map((r) => r.state)).toEqual(['ROLLED_BACK', 'ROLLED_BACK']);
    expect((await db.collection(`orgs/${org}/members`).get()).size).toBe(0);
  });
});

describe('the loan limit at a second check', () => {
  it('counts a book once when part of the file was imported before: among the books held, not as an earlier row too', async () => {
    const codes = await memberWithPlan(3);
    await importFile('LOANS', [{ oldNumber: 'OLD-1', barcode: codes[0], issuedOn: daysFrom(-3) }]);
    const [asha] = await membersByLegacy('OLD-1');
    // The whole file, checked again: its first row is in StoryMaze already (one book held).
    const id = await make(owner, 'LOANS', 3);
    await send(
      owner,
      id,
      codes.map((code) => ({ oldNumber: 'OLD-1', barcode: code, issuedOn: daysFrom(-3) })),
    );
    await act(batches.check, owner, id);
    await drain(id);
    const rows = await rowsOf(id);
    expect(rows.map((r) => r.state)).toEqual(['SKIPPED', 'OK', 'WARN']);
    // Row 2 is her second book (the plan lends 2); row 3 her third.
    expect(rows[2].issues).toEqual([
      expect.objectContaining({ field: 'oldNumber', level: 'WARNING', message: `This is book 3 on loan to member ${asha.get('code') as string}, whose plan lends 2 at a time.` }),
    ]);
  });
});

describe('stopping an import the job is stuck on', () => {
  /** A file of the family, its import started and its first row brought in: then the job stops moving. */
  async function stuck() {
    const id = await make(owner, 'MEMBERS', 3);
    await send(owner, id, FAMILY);
    await act(batches.check, owner, id);
    await drain(id);
    await act(batches.run, owner, id);
    await applyRow(await loadContext(org, id, 'MEMBERS', false), { uid: owner.uid, email: owner.email }, 1);
    return id;
  }

  it('a Super Admin stops it with a reason; the job never takes it up again; what it brought in can be rolled back', async () => {
    const id = await stuck();
    // Only a Super Admin; the owner who may import may not stop.
    expect(await failure(act(batches.stop, owner, id, { reason: 'Stuck since Monday' }))).toBe('FORBIDDEN');
    expect(await failure(act(batches.stop, lib, id, { reason: 'Stuck since Monday' }))).toBe('FORBIDDEN');
    expect(await failure(act(batches.stop, sa, id, { reason: '' }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    expect(await act(batches.stop, sa, id, { reason: 'Stuck since Monday' }, requestId)).toEqual({ status: 'STOPPED' });
    // A replay changes nothing more.
    expect(await act(batches.stop, sa, id, { reason: 'Stuck since Monday' }, requestId)).toEqual({ status: 'STOPPED' });
    const b = await batch(id);
    expect(b).toMatchObject({ status: 'STOPPED', phase: null, counts: { DONE: 1, OK: 2 }, stopped: { from: 'IMPORTING', reason: 'Stuck since Monday', by: sa.uid } });
    expect(b.lease).toBeUndefined();
    expect((await db.doc(`importsWorking/${org}_${id}`).get()).exists).toBe(false);
    const [entry, ...more] = await expectDetailsApart(org, 'import.stop', 'records.import');
    expect(more).toHaveLength(0);
    expect(entry).toMatchObject({ actorUid: sa.uid, entityId: id, reason: 'Stuck since Monday', before: { status: 'IMPORTING', phase: 'APPLY' }, after: { status: 'STOPPED', imported: 1 } });
    // The page shows it, and why.
    expect(await call(batches.get, owner, { orgId: org, batchId: id }, null)).toMatchObject({ status: 'STOPPED', stopped: { from: 'IMPORTING', reason: 'Stuck since Monday', byEmail: sa.email } });

    // The job leaves it: its queued slice, the maintenance job, and a slice still running when it was stopped.
    expect(await workImport(org, id, { queue: false })).toBe(false);
    expect(await resumeStalledImports()).toBe(0);
    await applyRow(await loadContext(org, id, 'MEMBERS', false), { uid: owner.uid, email: owner.email }, 3);
    expect((await rowsOf(id)).map((r) => r.state)).toEqual(['DONE', 'OK', 'OK']);
    expect((await membersByLegacy('OLD-3')).length).toBe(0);
    // It can't be imported further or stopped again, in plain words.
    await expect(act(batches.run, owner, id)).rejects.toThrow("This import is stopped by a Super Admin and can't become being imported.");
    expect(await failure(act(batches.stop, sa, id, { reason: 'Again' }))).toBe('INVALID_TRANSITION');

    // Rolled back as far as nothing happened to it: the member it brought in goes.
    await act(batches.rollback, owner, id, { reason: 'Half a file' });
    await drain(id);
    expect((await batch(id)).status).toBe('ROLLED_BACK');
    expect((await db.collection(`orgs/${org}/members`).get()).size).toBe(0);
    expect((await rowsOf(id)).map((r) => r.state)).toEqual(['ROLLED_BACK', 'OK', 'OK']);
  });

  it('a stopped import whose rollback is refused stays stopped, with the report', async () => {
    const id = await stuck();
    await act(batches.stop, sa, id, { reason: 'Stuck since Monday' });
    const [asha] = await membersByLegacy('OLD-1');
    await call(notes.add, owner, { orgId: org, memberId: asha.id, text: 'Prefers large print.' });
    await act(batches.rollback, owner, id, { reason: 'Half a file' });
    await drain(id);
    const b = await batch(id);
    expect(b.status).toBe('STOPPED');
    expect(b.rollbackRefused.rows[0].reason).toBe(`Notes were written on member ${asha.get('code') as string} since the import.`);
  });

  it('a rollback the job is stuck on is stopped too; what it removed stays removed and the rest can be rolled back later', async () => {
    const people = await importFile('MEMBERS', FAMILY);
    await act(batches.rollback, owner, people, { reason: 'Wrong file' });
    // The child undone (row 2) before the job stopped moving.
    const rowDocs = (await db.collection(`orgs/${org}/imports/${people}/importRows`).orderBy('n').get()).docs;
    const by = { uid: owner.uid, email: owner.email };
    const first = (await batch(people)).run as string;
    await undoRow(org, people, 'MEMBERS', by, rowDocs[1], first);
    await act(batches.stop, sa, people, { reason: 'Rollback stuck' });
    expect(await batch(people)).toMatchObject({ status: 'STOPPED', counts: { DONE: 2, ROLLED_BACK: 1 }, stopped: { from: 'ROLLING_BACK' } });
    // A slice still running undoes nothing more.
    await undoRow(org, people, 'MEMBERS', by, rowDocs[2], first);
    expect((await membersByLegacy('OLD-3')).length).toBe(1);
    await act(batches.rollback, owner, people, { reason: 'Wrong file' });
    // 2026-12-20 (review): nor once the rollback is started again, while the new one still checks every row first.
    expect((await batch(people)).run).not.toBe(first);
    await undoRow(org, people, 'MEMBERS', by, rowDocs[2], first);
    expect((await membersByLegacy('OLD-3')).length).toBe(1);
    expect((await rowsOf(people)).map((r) => r.state)).toEqual(['DONE', 'ROLLED_BACK', 'DONE']);
    await drain(people);
    expect((await batch(people)).status).toBe('ROLLED_BACK');
    expect((await db.collection(`orgs/${org}/members`).get()).size).toBe(0);
  });

  it('a row an earlier, stopped rollback kept stays kept; started again, the rollback undoes the rest', async () => {
    const people = await importFile('MEMBERS', FAMILY);
    const [meera] = await membersByLegacy('OLD-3');
    const rowDocs = (await db.collection(`orgs/${org}/imports/${people}/importRows`).orderBy('n').get()).docs;
    await act(batches.rollback, owner, people, { reason: 'Wrong file' });
    // Between the check and the undo a note is written on Meera: her row is kept. The child goes; then the job sticks.
    await call(notes.add, owner, { orgId: org, memberId: meera.id, text: 'Prefers large print.' });
    const by = { uid: owner.uid, email: owner.email };
    const { run } = await batch(people);
    await undoRow(org, people, 'MEMBERS', by, rowDocs[2], run);
    await undoRow(org, people, 'MEMBERS', by, rowDocs[1], run);
    await act(batches.stop, sa, people, { reason: 'Rollback stuck' });
    expect((await batch(people)).counts).toMatchObject({ DONE: 1, ROLLED_BACK: 1, KEPT: 1 });
    // Started again: the kept row's reason doesn't refuse it; the guardian still to be undone goes.
    await act(batches.rollback, owner, people, { reason: 'Wrong file' });
    await drain(people);
    const b = await batch(people);
    expect(b.status).toBe('ROLLED_BACK');
    expect(b.rollbackRefused).toBeUndefined();
    expect((await rowsOf(people)).map((r) => r.state)).toEqual(['ROLLED_BACK', 'ROLLED_BACK', 'KEPT']);
    expect((await db.doc(`orgs/${org}/imports/${people}/importRows/000003`).get()).get('blocker')).toBe(`Notes were written on member ${meera.get('code') as string} since the import.`);
    expect((await db.collection(`orgs/${org}/members`).get()).docs.map((m) => m.id)).toEqual([meera.id]);
  });

  it('two Super Admins stopping it at once: one stops it, the other is told it is stopped already', async () => {
    const id = await stuck();
    const sa2 = await createUser('sa2@stories.test', { superAdmin: true });
    const results = await Promise.allSettled([act(batches.stop, sa, id, { reason: 'Stuck' }), act(batches.stop, sa2, id, { reason: 'Stuck too' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('INVALID_TRANSITION');
    expect((await auditLines('import.stop')).length).toBe(1);
  });

  it('only an import or rollback at work can be stopped', async () => {
    const id = await make(owner, 'MEMBERS', 3);
    await send(owner, id, FAMILY);
    await expect(act(batches.stop, sa, id, { reason: 'Nothing to stop' })).rejects.toThrow("This import is receiving its rows and can't become stopped by a Super Admin.");
    expect(await failure(act(batches.stop, sa, id, { reason: 'Nothing to stop' }))).toBe('INVALID_TRANSITION');
  });
});

const auditLines = async (action: string) => (await db.collection(`orgs/${org}/auditLogs`).where('action', '==', action).get()).docs.map((d) => d.data());
