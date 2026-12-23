import { randomUUID } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as online from '../../src/billing/online.js';
import * as subs from '../../src/billing/subscriptions.js';
import * as plans from '../../src/billing/plans.js';
import * as catalog from '../../src/catalogue/books.js';
import * as xfer from '../../src/circulation/transfers.js';
import { db } from '../../src/core/firebase.js';
import { type DeletePlan, removeRecordFiles } from '../../src/core/recordDelete.js';
import { bucket } from '../../src/core/storage.js';
import * as hrDelete from '../../src/hr/delete.js';
import * as docs from '../../src/hr/documents.js';
import * as photos from '../../src/hr/employeePrivate.js';
import * as emp from '../../src/hr/employees.js';
import * as copies from '../../src/inventory/copies.js';
import * as copyDelete from '../../src/inventory/delete.js';
import * as memberDelete from '../../src/members/delete.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Deleting a member, an employee or a copy added by mistake (Super Admins; core/recordDelete.ts): the plan lists what
// goes, money moved or a record in use refuses it, the number must be typed and a reason given, the number comes
// back only when it was the last issued, files go after the commit, and it is audited. Synthetic data only.

let sa: TestUser, owner: TestUser, northOwner: TestUser;
let org: string, central: string, north: string, bookId: string;

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n').toString('base64');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]).toString('base64');
const AADHAAR = '234123412346';

const exists = async (path: string) => (await db.doc(path).get()).exists;
const fileExists = async (path: string) => (await bucket().file(path).exists())[0];
const removed = (plan: DeletePlan) => Object.fromEntries(plan.removes.map((r) => [r.key, r.count]));
const blockedBy = (plan: DeletePlan) => plan.blockers.map((b) => [b.reason, b.key]);
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; details?: { reason?: string; issues?: { path: string }[] } };
    return { reason: err.details?.reason, message: err.message, fields: (err.details?.issues ?? []).map((i) => i.path) };
  }
  throw new Error('expected the call to fail');
};

async function register(fullName: string, extra: Record<string, unknown> = {}) {
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  return call<{ memberId: string; code: string }>(members.register, sa, { orgId: org, homeBranchId: central, fullName, dob: '1990-05-01', phone, ...extra });
}
/** A plan chosen for the member and not paid for yet. */
async function unpaidPlan(memberId: string) {
  const planId = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Monthly Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 100000,
      maxSimultaneousBooks: 2,
      audiences: ['ADULTS'],
    })
  ).planId;
  return call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, sa, { orgId: org, memberId, planId });
}
const memberPlan = (memberId: string, by = sa) => call<DeletePlan>(memberDelete.deletePlan, by, { orgId: org, memberId }, null);
const deleteMember = (memberId: string, confirm: string, by = sa, requestId?: string) =>
  call<{ number: string; numberReused: boolean }>(memberDelete.deleteMember, by, { orgId: org, memberId, confirm, reason: 'Registered twice by mistake' }, requestId);

const newEmployee = (fullName: string, branchId: string | null = central) =>
  call<{ employeeId: string; code: string }>(emp.create, sa, { orgId: org, fullName, email: '', phone: '+91 98765 43210', employeeId: '', branchId });
const employeePlan = (employeeId: string, by = sa) => call<DeletePlan>(hrDelete.deletePlan, by, { orgId: org, employeeId }, null);
const deleteEmployee = (employeeId: string, confirm: string, by = sa, requestId?: string) =>
  call<{ number: string; numberReused: boolean; files: string[] }>(hrDelete.deleteEmployee, by, { orgId: org, employeeId, confirm, reason: 'Added to the wrong organization' }, requestId);

const acquire = async (quantity: number) => {
  const { codes } = await call<{ codes: string[] }>(copies.acquire, sa, { orgId: org, branchId: central, bookId, quantity, acquisitionCostMinor: 0 });
  const found = await db.collection(`orgs/${org}/copies`).where('code', 'in', codes).get();
  return codes.map((code) => ({ code, copyId: found.docs.find((d) => d.get('code') === code)!.id }));
};
const copyPlan = (copyId: string, by = sa) => call<DeletePlan>(copyDelete.deletePlan, by, { orgId: org, copyId }, null);
const deleteCopy = (copyId: string, confirm: string, by = sa, requestId?: string) =>
  call<{ number: string; numberReused: boolean }>(copyDelete.deleteCopy, by, { orgId: org, copyId, confirm, reason: 'Received twice by mistake' }, requestId);
const deletions = async (action: string) => (await db.collection(`orgs/${org}/auditLogs`).where('action', '==', action).get()).size;

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, northOwner] = await Promise.all(['owner', 'north'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  // A Branch Owner of every branch holds every permission a role gives, but never this one (permissions.json, superAdminOnly).
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: northOwner.email, roles: ['BRANCH_OWNER'], branchIds: [north] });
  const authorId = (await call<{ id: string }>(catalog.authors.create, sa, { name: 'Robert Louis Stevenson' })).id;
  bookId = (
    await call<{ bookId: string }>(catalog.create, sa, {
      title: 'Treasure Island',
      isbn: '',
      authorIds: [authorId],
      language: 'en',
      genres: ['FICTION'],
      ageGroup: 'ADULTS',
      readingLevel: 'INTERMEDIATE',
    })
  ).bookId;
});

afterEach(() => vi.restoreAllMocks());

describe('deleting a member added by mistake', () => {
  it('plans what goes, deletes it all once the number is typed, gives the number back, and audits it', async () => {
    const { memberId, code } = await register('Asha Rao', { aadhaar: AADHAAR });
    const member = (await db.doc(`orgs/${org}/members/${memberId}`).get()).data()!;
    const plan = await memberPlan(memberId);
    expect(plan).toMatchObject({ number: code, name: 'Asha Rao', branchId: central, numberReused: true, blockers: [], files: [] });
    expect(removed(plan)).toMatchObject({ member: 1, aadhaar: 1, aadhaarIndex: 1, phoneIndex: 1 });
    // The plan changed nothing.
    expect(await exists(`orgs/${org}/members/${memberId}`)).toBe(true);

    // The number must be typed (spaces and letter case aside) and a reason given.
    const wrong = await refusal(deleteMember(memberId, `${code}9`));
    expect(wrong).toMatchObject({ reason: 'INVALID_INPUT', fields: ['confirm'] });
    expect(wrong.message).toContain(code);
    expect(await failure(call(memberDelete.deleteMember, sa, { orgId: org, memberId, confirm: code, reason: '' }))).toBe('INVALID_INPUT');
    expect(await exists(`orgs/${org}/members/${memberId}`)).toBe(true);

    const done = await deleteMember(memberId, ` ${code.toLowerCase()} `);
    expect(done).toMatchObject({ number: code, numberReused: true });
    expect(await exists(`orgs/${org}/members/${memberId}`)).toBe(false);
    expect(await exists(`orgs/${org}/members/${memberId}/private/aadhaar`)).toBe(false);
    expect(await exists(`orgs/${org}/phoneIndex/${member.phone}`)).toBe(false);
    expect((await db.collection(`orgs/${org}/aadhaarIndex`).get()).size).toBe(0);

    const [entry] = await expectDetailsApart(org, 'member.delete', 'members.view');
    expect(entry).toMatchObject({
      actorUid: sa.uid,
      entityId: memberId,
      memberId,
      branchId: central,
      reason: 'Registered twice by mistake',
      before: { code, fullName: 'Asha Rao', removed: { member: 1, aadhaar: 1, aadhaarIndex: 1, phoneIndex: 1 } },
      after: { deleted: true, numberReused: true },
    });
    // The next member takes the number back, and the same phone and Aadhaar number can be registered again.
    expect((await register('Asha Rao', { aadhaar: AADHAAR, phone: member.phone as string })).code).toBe(code);
  });

  it('keeps the number when a later one was issued', async () => {
    const first = await register('First');
    const second = await register('Second');
    expect((await memberPlan(first.memberId)).numberReused).toBe(false);
    expect(await deleteMember(first.memberId, first.code)).toMatchObject({ numberReused: false });
    const third = await register('Third');
    expect(third.code).not.toBe(first.code);
    expect(Number(third.code.slice(-6))).toBe(Number(second.code.slice(-6)) + 1);
  });

  it('removes a plan never paid for, but refuses once money moved, in plain words', async () => {
    const { memberId, code } = await register('Ravi');
    const { subscriptionId, amountDue } = await unpaidPlan(memberId);
    expect(removed(await memberPlan(memberId))).toMatchObject({ subscriptions: 1 });

    await call(subs.recordOfflinePayment, sa, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
    const plan = await memberPlan(memberId);
    expect(blockedBy(plan)).toEqual(
      expect.arrayContaining([
        ['MONEY_MOVED', 'payments'],
        ['MONEY_MOVED', 'deposit'],
        ['RECORD_IN_USE', 'plans'],
      ]),
    );
    const refused = await refusal(deleteMember(memberId, code));
    expect(refused.reason).toBe('MONEY_MOVED');
    expect(refused.message).toBe('Payments were received from this member, so the record is kept. Close the membership instead.');
    expect(await exists(`orgs/${org}/members/${memberId}`)).toBe(true);
    expect(await exists(`orgs/${org}/subscriptions/${subscriptionId}`)).toBe(true);
  });

  it('refuses a member in use: a loan, or a child they are guardian of', async () => {
    const guardian = await register('Meera');
    await register('Kabir', { dob: '2016-03-01', phone: '', guardianMemberId: guardian.memberId, guardianRelationship: 'Mother' });
    expect(blockedBy(await memberPlan(guardian.memberId))).toEqual([['RECORD_IN_USE', 'wards']]);
    expect(await failure(deleteMember(guardian.memberId, guardian.code))).toBe('RECORD_IN_USE');

    const lent = await register('Lent');
    await db.collection(`orgs/${org}/loans`).add({ memberId: lent.memberId, status: 'RETURNED', branchId: central });
    expect(blockedBy(await memberPlan(lent.memberId))).toEqual([['RECORD_IN_USE', 'loans']]);
    expect(await failure(deleteMember(lent.memberId, lent.code))).toBe('RECORD_IN_USE');
    expect(await exists(`orgs/${org}/members/${lent.memberId}`)).toBe(true);

    // An order from the shop (numbered, and money moved for it) keeps the record.
    const shopper = await register('Shopper');
    await db.collection(`orgs/${org}/shopOrders`).add({ memberId: shopper.memberId, status: 'CANCELLED', branchId: central });
    expect(blockedBy(await memberPlan(shopper.memberId))).toEqual([['RECORD_IN_USE', 'shopOrders']]);
    expect(await failure(deleteMember(shopper.memberId, shopper.code))).toBe('RECORD_IN_USE');

    // 2026-12-20: an incident that names them (incidents/) keeps the record it names.
    const named = await register('Named');
    await db.collection(`orgs/${org}/incidents`).add({ memberIds: [named.memberId], employeeIds: [], status: 'CLOSED', branchId: central });
    expect(blockedBy(await memberPlan(named.memberId))).toEqual([['RECORD_IN_USE', 'incidents']]);
    expect(await failure(deleteMember(named.memberId, named.code))).toBe('RECORD_IN_USE');
  });

  it('takes the member’s tags off event photos, which stay', async () => {
    const { memberId, code } = await register('Tagged');
    const photo = await db.collection(`orgs/${org}/albumPhotos`).add({ albumId: 'alb_1', branchId: central, memberIds: [memberId, 'other'], path: null, thumbPath: 'album-thumbs/x.jpg' });
    expect(removed(await memberPlan(memberId))).toMatchObject({ photoTags: 1 });
    await deleteMember(memberId, code);
    expect((await photo.get()).get('memberIds')).toEqual(['other']);
  });

  it('keeps a member while a cancelled payment link could still be paid at Razorpay', async () => {
    const { memberId, code } = await register('Ravi');
    const link = db.doc(`orgs/${org}/paymentRequests/plink_probe`);
    const soon = Timestamp.fromMillis(Date.now() + 86_400_000);
    // Cancelled here, but Razorpay was never told (its step after the commit hasn't run): it could still be paid.
    await link.set({ memberId, branchId: central, subscriptionId: 'sub_x', channel: 'LINK', status: 'CANCELLED', expiresAt: soon });
    expect(blockedBy(await memberPlan(memberId))).toEqual([['RECORD_IN_USE', 'paymentLinks']]);
    const refused = await refusal(deleteMember(memberId, code));
    expect(refused).toMatchObject({ reason: 'RECORD_IN_USE', message: expect.stringContaining('not closed at Razorpay yet') });
    // Razorpay refused to close it: still payable until the nightly check closes it.
    await link.update({ gatewayCancelFailedAt: Timestamp.now(), gatewayCancelError: 'timeout' });
    expect(blockedBy(await memberPlan(memberId))).toEqual([['RECORD_IN_USE', 'paymentLinks']]);
    // Closed at Razorpay: it takes no payment any more, and goes with the member.
    await link.update({ gatewayCancelFailedAt: FieldValue.delete(), gatewayCancelledAt: Timestamp.now() });
    const plan = await memberPlan(memberId);
    expect(plan.blockers).toEqual([]);
    expect(removed(plan)).toMatchObject({ paymentLinks: 1 });
    await deleteMember(memberId, code);
    expect(await exists(link.path)).toBe(false);
  });

  it('keeps a member while a payment link is being made for them', async () => {
    const { memberId, code } = await register('Ravi');
    const { subscriptionId } = await unpaidPlan(memberId);
    await call(online.setGateway, sa, {
      orgId: org,
      branchId: central,
      enabled: true,
      keyId: 'rzp_test_AbCdEf123456',
      keySecret: 'sekret-123',
      webhookSecret: 'whsec-456',
      notifySms: true,
      notifyEmail: true,
    });
    // Razorpay answers only once the delete has been tried: until then the link is being made.
    let asked!: () => void;
    let answer!: () => void;
    const askedRazorpay = new Promise<void>((resolve) => (asked = resolve));
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith('https://api.razorpay.com/v1')) return real(input, init);
      asked();
      await answered;
      return Response.json({ id: 'plink_making', short_url: 'https://rzp.io/i/abc', status: 'created' });
    });
    const making = call(online.createRequest, sa, { orgId: org, subscriptionId, channel: 'LINK', requestId: randomUUID() }, null);
    await askedRazorpay;

    expect(blockedBy(await memberPlan(memberId))).toEqual([['RECORD_IN_USE', 'paymentLinks']]);
    const refused = await refusal(deleteMember(memberId, code));
    expect(refused).toMatchObject({ reason: 'RECORD_IN_USE', message: 'A payment link for this member is being made right now. Try again in a minute.' });
    answer();
    await making;
    // The link is recorded, open, for the member and plan that are still there.
    expect((await db.doc(`orgs/${org}/paymentRequests/plink_making`).get()).get('status')).toBe('OPEN');
    expect(await exists(`orgs/${org}/members/${memberId}`)).toBe(true);
    expect(await exists(`orgs/${org}/subscriptions/${subscriptionId}`)).toBe(true);
    expect(await deletions('member.delete')).toBe(0);
  });

  it('removes the claim of a payment link try that lapsed, with the plan it was for', async () => {
    const { memberId, code } = await register('Ravi');
    const { subscriptionId } = await unpaidPlan(memberId);
    // A try that died before Razorpay answered: its claim lapsed by itself.
    const lock = db.doc(`orgs/${org}/paymentRequestLocks/${subscriptionId}_LINK`);
    await lock.set({ requestId: randomUUID(), createdAt: Timestamp.now(), expiresAt: Timestamp.fromMillis(Date.now() - 1_000) });
    const plan = await memberPlan(memberId);
    expect(plan.blockers).toEqual([]);
    expect(removed(plan)).toMatchObject({ subscriptions: 1, paymentLocks: 1 });
    await deleteMember(memberId, code);
    expect(await exists(lock.path)).toBe(false);
    expect(await exists(`orgs/${org}/subscriptions/${subscriptionId}`)).toBe(false);
  });

  it('a member registered while the last one is deleted: no number is ever held twice', async () => {
    const last = await register('Last');
    await Promise.all([deleteMember(last.memberId, last.code), register('Added')]);
    const codes = (await db.collection(`orgs/${org}/members`).get()).docs.map((d) => d.get('code') as string);
    expect(codes).toHaveLength(1);
    // Whichever went first, the next number is one nobody holds.
    expect(codes).not.toContain((await register('Next')).code);
  });

  it('is for Super Admins only, at any branch', async () => {
    const { memberId, code } = await register('Asha');
    expect(await failure(memberPlan(memberId, owner))).toBe('FORBIDDEN');
    expect(await failure(deleteMember(memberId, code, owner))).toBe('FORBIDDEN');
    // The owner of another branch is refused before learning whether the member exists.
    expect(await failure(memberPlan('no-such-member', northOwner))).toBe('FORBIDDEN');
    expect(await failure(deleteMember(memberId, code, northOwner))).toBe('FORBIDDEN');
    expect(await exists(`orgs/${org}/members/${memberId}`)).toBe(true);
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.delete').get()).size).toBe(0);
  });

  it('a replay answers the same and deletes nothing more', async () => {
    const { memberId, code } = await register('Asha');
    const requestId = randomUUID();
    const first = await deleteMember(memberId, code, sa, requestId);
    expect(await deleteMember(memberId, code, sa, requestId)).toEqual(first);
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.delete').get()).size).toBe(1);
    // A fresh request finds nothing to delete.
    expect(await failure(deleteMember(memberId, code))).toBe('NOT_FOUND');
  });

  it('two Super Admins deleting the same member at once: one deletes it, the other is told it is gone', async () => {
    const sa2 = await createUser('sa2@stories.test', { superAdmin: true });
    const { memberId, code } = await register('Asha');
    const outcomes = await Promise.allSettled([deleteMember(memberId, code, sa), deleteMember(memberId, code, sa2)]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const lost = outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as { details?: { reason?: string } }).details?.reason).toBe('NOT_FOUND');
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.delete').get()).size).toBe(1);
    // The counter moved back once only.
    expect((await register('Next')).code).toBe(code);
  });
});

describe('deleting an employee added by mistake', () => {
  it('lists their records and files, deletes them, and removes the files after the commit', async () => {
    const { employeeId, code } = await newEmployee('Priya Nair');
    await call(photos.setPhoto, sa, { orgId: org, employeeId, image: PNG });
    const { documentId } = await call<{ documentId: string }>(docs.upload, sa, { orgId: org, employeeId, typeId: 'pan-card', fileName: 'pan.pdf', content: PDF, number: 'ABCDE1234F' });
    const photoPath = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('photoPath') as string;
    const docPath = (await db.doc(`orgs/${org}/employees/${employeeId}/documents/${documentId}`).get()).get('storagePath') as string;
    // A file an upload left that no record names (its change never committed) goes with the folder.
    const stray = `hr/${org}/${employeeId}/stray.pdf`;
    await bucket().file(stray).save(Buffer.from('x'), { resumable: false });
    await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).set({ bloodGroup: 'O+' });

    const plan = await employeePlan(employeeId);
    expect(plan).toMatchObject({ number: code, name: 'Priya Nair', branchId: central, numberReused: true, blockers: [] });
    expect(removed(plan)).toMatchObject({ employee: 1, history: expect.any(Number), privateDetails: 1, documents: 1, employeeId: 1 });
    expect(plan.files.sort()).toEqual([docPath, photoPath].sort());

    expect(await failure(deleteEmployee(employeeId, 'E0001'))).toBe('INVALID_INPUT');
    const done = await deleteEmployee(employeeId, code);
    expect(done).toMatchObject({ number: code, numberReused: true });
    expect(await exists(`orgs/${org}/employees/${employeeId}`)).toBe(false);
    expect((await db.collection(`orgs/${org}/employees/${employeeId}/documents`).get()).size).toBe(0);
    expect((await db.collection(`orgs/${org}/employees/${employeeId}/history`).get()).size).toBe(0);
    expect(await exists(`orgs/${org}/employees/${employeeId}/private/profile`)).toBe(false);
    expect(await exists(`orgs/${org}/employeeIds/${code}`)).toBe(false);
    for (const p of [photoPath, docPath, stray]) expect(await fileExists(p)).toBe(false);
    // Nothing is left waiting after the commit.
    const after = await db.collection('idempotency').where('afterPending', '==', true).get();
    expect(after.docs.filter((d) => String(d.id).startsWith('employees-delete'))).toHaveLength(0);

    const [entry] = await expectDetailsApart(org, 'employee.delete', 'employees.view');
    expect(entry).toMatchObject({ entityId: employeeId, reason: 'Added to the wrong organization', before: { code, fullName: 'Priya Nair', files: 2 }, after: { numberReused: true } });
    expect((await newEmployee('Someone else')).code).toBe(code);
  });

  it('refuses when pay was published, a payroll is being prepared, someone reports to them, or they sign in with roles', async () => {
    const paid = await newEmployee('Paid');
    await db.doc(`orgs/${org}/payslips/${paid.employeeId}_2026-11`).set({ employeeId: paid.employeeId, month: '2026-11', published: true });
    expect(blockedBy(await employeePlan(paid.employeeId))).toEqual([['MONEY_MOVED', 'payslips']]);
    expect(await failure(deleteEmployee(paid.employeeId, paid.code))).toBe('MONEY_MOVED');

    const inRun = await newEmployee('In a run');
    await db.doc(`orgs/${org}/payslips/${inRun.employeeId}_2026-12`).set({ employeeId: inRun.employeeId, month: '2026-12', published: false });
    expect(blockedBy(await employeePlan(inRun.employeeId))).toEqual([['RECORD_IN_USE', 'payroll']]);

    const manager = await newEmployee('Manager');
    await call(emp.create, sa, { orgId: org, fullName: 'Report', email: '', phone: '+91 98765 43211', employeeId: '', branchId: central, managerId: manager.employeeId });
    expect(blockedBy(await employeePlan(manager.employeeId))).toEqual([['RECORD_IN_USE', 'reports']]);

    // 2026-12-20: an incident that names them (incidents/) keeps the record it names.
    const named = await newEmployee('Named');
    await db.collection(`orgs/${org}/incidents`).add({ memberIds: [], employeeIds: [named.employeeId], status: 'REPORTED', branchId: central });
    expect(blockedBy(await employeePlan(named.employeeId))).toEqual([['RECORD_IN_USE', 'incidents']]);
    expect(await failure(deleteEmployee(named.employeeId, named.code))).toBe('RECORD_IN_USE');

    const staffer = await createUser('staffer@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: staffer.email, roles: ['LIBRARIAN'], branchIds: [central] });
    const linked = (await db.collection(`orgs/${org}/employees`).where('uid', '==', staffer.uid).get()).docs[0];
    const refused = await refusal(deleteEmployee(linked.id, linked.get('code') as string));
    expect(refused).toMatchObject({ reason: 'RECORD_IN_USE', message: 'This employee signs in to StoryMaze with roles here. Remove their roles under Staff first.' });
    for (const e of [paid, inRun, manager]) expect(await exists(`orgs/${org}/employees/${e.employeeId}`)).toBe(true);
  });

  it('removing the files of a deleted record twice at once, then again later, is no error', async () => {
    // The step after the commit may run beside the maintenance job finishing it: each deletes what the other did.
    const folder = `hr/${org}/emp_twice/`;
    const photos = `employee-photos/${org}/emp_twice/`;
    const named = [`${folder}pan.pdf`, `${folder}letter.pdf`, `${photos}photo.png`];
    const unnamed = Array.from({ length: 30 }, (_, i) => `${folder}upload-${i}.pdf`);
    await Promise.all([...named, ...unnamed].map((p) => bucket().file(p).save(Buffer.from('x'), { resumable: false })));
    const deleted = { number: 'E0009', numberReused: false, files: named, folders: [folder, photos] };
    await Promise.all([removeRecordFiles(deleted), removeRecordFiles(deleted)]);
    await removeRecordFiles(deleted);
    for (const p of [...named, ...unnamed]) expect(await fileExists(p)).toBe(false);
  });

  it("waits while their branch's attendance is finalized or payroll is prepared from it; a draft run must be prepared again", async () => {
    const { employeeId, code } = await newEmployee('Priya');
    const lock = db.doc(`orgs/${org}/attendanceLocks/2026-11_${central}`);
    await lock.set({ orgId: org, month: '2026-11', branchId: central, status: 'FINALIZING', finalizeId: 'f1', finalizingAt: Timestamp.now() });
    expect(blockedBy(await employeePlan(employeeId))).toEqual([['RECORD_IN_USE', 'attendance']]);
    expect(await refusal(deleteEmployee(employeeId, code))).toMatchObject({
      reason: 'RECORD_IN_USE',
      message: "Attendance at this employee's branch is being finalized right now. Try again in a few minutes.",
    });
    // Stalled past the time the next try takes it over: it no longer holds the delete up.
    await lock.update({ finalizingAt: Timestamp.fromMillis(Date.now() - 20 * 60_000) });
    expect((await employeePlan(employeeId)).blockers).toEqual([]);
    await lock.update({ status: 'FINALIZED' });
    // Head office staff wait for head office's month.
    const headOffice = await newEmployee('Head office', null);
    await db.doc(`orgs/${org}/attendanceLocks/2026-11_HO`).set({ orgId: org, month: '2026-11', branchId: null, status: 'FINALIZING', finalizeId: 'f2', finalizingAt: Timestamp.now() });
    expect(blockedBy(await employeePlan(headOffice.employeeId))).toEqual([['RECORD_IN_USE', 'attendance']]);
    expect((await employeePlan(employeeId)).blockers).toEqual([]);

    // Their November summary feeds the branch's November run, being prepared right now.
    const summary = db.doc(`orgs/${org}/attendanceSummaries/${employeeId}_2026-11`);
    await summary.set({ orgId: org, employeeId, branchId: central, month: '2026-11', payableDays: 30, stale: false });
    const run = db.doc(`orgs/${org}/payrollRuns/2026-11_${central}`);
    await run.set({ orgId: org, month: '2026-11', branchId: central, status: 'PREPARING', prepareId: 'p1', preparingAt: Timestamp.now(), version: 3 });
    expect(blockedBy(await employeePlan(employeeId))).toEqual([['RECORD_IN_USE', 'payroll']]);
    expect(await refusal(deleteEmployee(employeeId, code))).toMatchObject({
      reason: 'RECORD_IN_USE',
      message: "Payroll is being prepared from this employee's attendance right now. Try again in a few minutes.",
    });

    // A draft run without them: it no longer matches the attendance, so it goes out of date with its version moved
    // on (a preparation finishing late would come out out of date too).
    await run.update({ status: 'DRAFT', stale: false, preparingAt: FieldValue.delete() });
    const plan = await employeePlan(employeeId);
    expect(plan.blockers).toEqual([]);
    expect(removed(plan)).toMatchObject({ attendanceSummaries: 1, payrollRuns: 1 });
    await deleteEmployee(employeeId, code);
    expect((await run.get()).data()).toMatchObject({ status: 'DRAFT', stale: true, version: 4 });
    expect(await exists(summary.path)).toBe(false);
  });

  it('is for Super Admins only, at any branch', async () => {
    const { employeeId, code } = await newEmployee('Priya');
    expect(await failure(employeePlan(employeeId, owner))).toBe('FORBIDDEN');
    expect(await failure(deleteEmployee(employeeId, code, owner))).toBe('FORBIDDEN');
    // The owner of another branch, and of the employee's own branch for one at head office.
    expect(await failure(employeePlan(employeeId, northOwner))).toBe('FORBIDDEN');
    const headOffice = await newEmployee('Head office', null);
    expect(await failure(deleteEmployee(headOffice.employeeId, headOffice.code, northOwner))).toBe('FORBIDDEN');
    for (const e of [employeeId, headOffice.employeeId]) expect(await exists(`orgs/${org}/employees/${e}`)).toBe(true);
    expect(await deletions('employee.delete')).toBe(0);
  });

  it('a replay answers the same; two Super Admins at once: one deletes, the other is told it is gone', async () => {
    const sa2 = await createUser('sa2@stories.test', { superAdmin: true });
    const { employeeId, code } = await newEmployee('Priya');
    await call(photos.setPhoto, sa, { orgId: org, employeeId, image: PNG });
    const photoPath = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('photoPath') as string;
    const requestId = randomUUID();
    const outcomes = await Promise.allSettled([deleteEmployee(employeeId, code, sa, requestId), deleteEmployee(employeeId, code, sa2)]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const lost = outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as { details?: { reason?: string } }).details?.reason).toBe('NOT_FOUND');
    expect(await fileExists(photoPath)).toBe(false);
    expect(await deletions('employee.delete')).toBe(1);
    // The first one asked again with its request id: the same answer if it won, else the same refusal; nothing more.
    const first = outcomes[0];
    if (first.status === 'fulfilled') expect(await deleteEmployee(employeeId, code, sa, requestId)).toEqual(first.value);
    else expect(await failure(deleteEmployee(employeeId, code, sa, requestId))).toBe('NOT_FOUND');
    expect(await deletions('employee.delete')).toBe(1);
    // The ID came back once: the next employee takes it.
    expect((await newEmployee('Next')).code).toBe(code);
  });
});

describe('deleting a copy added by mistake', () => {
  it('deletes a copy nothing happened to, with its history and barcode, and gives the last number back', async () => {
    const [first, last] = await acquire(2);
    const plan = await copyPlan(last.copyId);
    expect(plan).toMatchObject({ number: last.code, name: 'Treasure Island', branchId: central, numberReused: true, blockers: [] });
    expect(removed(plan)).toEqual({ copy: 1, events: 1, barcode: 1 });
    expect(await deleteCopy(last.copyId, last.code)).toMatchObject({ numberReused: true });
    expect(await exists(`orgs/${org}/copies/${last.copyId}`)).toBe(false);
    expect(await exists(`orgs/${org}/barcodes/${last.code}`)).toBe(false);
    const [audit] = await expectDetailsApart(org, 'copy.delete', 'books.view');
    expect(audit).toMatchObject({ entityId: last.copyId, before: { code: last.code, removed: { copy: 1, events: 1, barcode: 1 } } });
    // Received again, it takes the same number (and barcode).
    expect((await acquire(1))[0].code).toBe(last.code);

    // The first copy was not the last issued: its number stays used.
    expect(await deleteCopy(first.copyId, first.code)).toMatchObject({ numberReused: false });
  });

  it('refuses a copy that was lent or is in a transfer being drawn up', async () => {
    const [lent, drafted] = await acquire(2);
    await db.collection(`orgs/${org}/loans`).add({ copyId: lent.copyId, memberId: 'm1', status: 'RETURNED', branchId: central });
    expect(blockedBy(await copyPlan(lent.copyId))).toEqual([['RECORD_IN_USE', 'loans']]);
    expect(await failure(deleteCopy(lent.copyId, lent.code))).toBe('RECORD_IN_USE');

    await call(xfer.create, sa, { orgId: org, fromBranchId: central, toBranchId: north, copyIds: [drafted.copyId] });
    expect(blockedBy(await copyPlan(drafted.copyId))).toEqual([['RECORD_IN_USE', 'transfers']]);
    expect(await failure(deleteCopy(drafted.copyId, drafted.code))).toBe('RECORD_IN_USE');
    expect(await exists(`orgs/${org}/copies/${drafted.copyId}`)).toBe(true);
  });

  it('a replay answers the same; two Super Admins at once: one deletes, the other is told it is gone', async () => {
    const sa2 = await createUser('sa2@stories.test', { superAdmin: true });
    const [copy] = await acquire(1);
    const requestId = randomUUID();
    const first = await deleteCopy(copy.copyId, copy.code, sa, requestId);
    expect(await deleteCopy(copy.copyId, copy.code, sa, requestId)).toEqual(first);
    expect(await deletions('copy.delete')).toBe(1);

    const [again] = await acquire(1);
    expect(again.code).toBe(copy.code);
    const outcomes = await Promise.allSettled([deleteCopy(again.copyId, again.code, sa), deleteCopy(again.copyId, again.code, sa2)]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const lost = outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as { details?: { reason?: string } }).details?.reason).toBe('NOT_FOUND');
    expect(await deletions('copy.delete')).toBe(2);
    // The counter went back once for each delete: the next copy takes the same number again.
    expect((await acquire(1))[0].code).toBe(copy.code);
  });

  it('is for Super Admins only', async () => {
    const [copy] = await acquire(1);
    expect(await failure(copyPlan(copy.copyId, owner))).toBe('FORBIDDEN');
    expect(await failure(deleteCopy(copy.copyId, copy.code, northOwner))).toBe('FORBIDDEN');
    expect(await exists(`orgs/${org}/copies/${copy.copyId}`)).toBe(true);
  });
});
