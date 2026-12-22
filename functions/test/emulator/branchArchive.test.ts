import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Archiving a branch lists its open work first and is refused while any remains (docs/DECISIONS.md D43).
 * Synthetic data only.
 */

let sa: TestUser, owner: TestUser, branchOwner: TestUser, librarian: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const openWork = (by: TestUser, branchId: string) => call<{ open: Record<string, number>; clear: boolean }>(branches.openWork, by, { orgId: org, branchId }, null);
const archive = (by: TestUser, branchId: string, requestId?: string) => call<{ branchId: string }>(branches.archive, by, { orgId: org, branchId, reason: 'Closing for good' }, requestId);

/** One record of each kind of open work at `b`, each with its id so a test can finish it. */
async function seedOpenWork(b: string) {
  const put = (path: string, data: Record<string, unknown>) => db.doc(`orgs/${org}/${path}`).set({ orgId: org, ...data });
  await Promise.all([
    put('subscriptions/s1', { branchId: b, status: 'ACTIVE' }),
    put('subscriptions/s2', { branchId: b, status: 'PENDING_PAYMENT' }),
    put('subscriptions/s3', { branchId: b, status: 'EXPIRED' }),
    put('loans/l1', { branchId: b, status: 'ACTIVE' }),
    put('loans/l2', { branchId: b, status: 'RETURNED' }),
    put('depositAccounts/m1', { branchId: b, balanceMinor: 50_000, status: 'OPEN' }),
    put('depositAccounts/m2', { branchId: b, balanceMinor: 0, status: 'CLOSED' }),
    put('copies/c1', { currentBranchId: b, status: 'AVAILABLE' }),
    put('copies/c2', { currentBranchId: b, status: 'RETIRED' }),
    put('deliveries/d1', { branchId: b, status: 'OUT' }),
    put('transfers/t1', { fromBranchId: b, toBranchId: cen, status: 'IN_TRANSIT' }),
    put('transfers/t2', { fromBranchId: cen, toBranchId: b, status: 'DRAFT' }),
    put('employees/e1', { branchId: b, status: 'ACTIVE' }),
    put('employees/e2', { branchId: b, status: 'OFFBOARDED' }),
    put('paymentRequests/p1', { branchId: b, status: 'OPEN' }),
    // 2026-12-18: money still in progress counts too (cancelled links Razorpay hasn't closed, refunds waiting or on their way).
    put('paymentRequests/p2', { branchId: b, status: 'CANCELLED', gatewayCancelFailedAt: new Date() }),
    put('paymentRequests/p3', { branchId: b, status: 'CANCELLED', gatewayCancelledAt: new Date() }),
    put('refundRequests/r1', { branchId: b, status: 'REQUESTED' }),
    put('refundRequests/r2', { branchId: b, status: 'REJECTED' }),
    put('payments/rf1', { branchId: b, purpose: 'REFUND', status: 'PROCESSING' }),
    put('payments/rf2', { branchId: b, purpose: 'REFUND', status: 'PENDING' }),
    put('payments/rf3', { branchId: b, purpose: 'REFUND', status: 'SUCCESS' }),
  ]);
}

/** Finishes every open record seedOpenWork made. */
async function finishOpenWork() {
  const set = (path: string, data: Record<string, unknown>) => db.doc(`orgs/${org}/${path}`).update(data);
  await Promise.all([
    set('subscriptions/s1', { status: 'EXPIRED' }),
    set('subscriptions/s2', { status: 'CANCELLED' }),
    set('loans/l1', { status: 'RETURNED' }),
    set('depositAccounts/m1', { balanceMinor: 0, status: 'CLOSED' }),
    set('copies/c1', { currentBranchId: cen }),
    set('deliveries/d1', { status: 'COMPLETED' }),
    set('transfers/t1', { status: 'RECEIVED' }),
    set('transfers/t2', { status: 'CANCELLED' }),
    set('employees/e1', { status: 'OFFBOARDED' }),
    set('paymentRequests/p1', { status: 'CANCELLED' }),
    set('paymentRequests/p2', { gatewayCancelFailedAt: FieldValue.delete(), gatewayCancelledAt: new Date() }),
    set('refundRequests/r1', { status: 'APPROVED' }),
    set('payments/rf1', { status: 'SUCCESS' }),
    set('payments/rf2', { status: 'FAILED' }),
  ]);
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, branchOwner, librarian] = await Promise.all(['owner', 'bo', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  // Roles at a branch make an employee there (staff still working there), so these work at Central.
  await give(branchOwner, ['BRANCH_OWNER'], [cen]);
  await give(librarian, ['LIBRARIAN'], [cen]);
});

describe('archiving a branch', () => {
  it('counts the open work at the branch, and only those who manage branches may ask', async () => {
    await seedOpenWork(nth);
    expect(await openWork(owner, nth)).toEqual({
      open: {
        subscriptions: 2,
        loans: 1,
        deposits: 1,
        copies: 1,
        deliveries: 1,
        transfersOut: 1,
        transfersIn: 1,
        staff: 1,
        paymentLinks: 1,
        cancelledLinks: 1,
        refundRequests: 1,
        refunds: 2,
      },
      clear: false,
    });
    // Another branch has none of it but the staff who work there.
    expect((await openWork(owner, cen)).open).toMatchObject({ subscriptions: 0, loans: 0, staff: 2 });
    // Branches are managed with access to every branch; an Owner of Central alone, or a Librarian, may not.
    expect(await failure(openWork(branchOwner, cen))).toBe('FORBIDDEN');
    expect(await failure(openWork(branchOwner, nth))).toBe('FORBIDDEN');
    expect(await failure(openWork(librarian, nth))).toBe('FORBIDDEN');
    expect(await failure(openWork(owner, 'nope'))).toBe('NOT_FOUND');
  });

  it('is refused in plain words while open work remains, then archives once it is finished', async () => {
    await seedOpenWork(nth);
    await expect(archive(owner, nth)).rejects.toThrow(
      'This branch still has active or unpaid subscriptions, books out on loan, deposits held, copies at the branch, open deliveries, transfers going out, transfers coming in, staff still working there, payment links not yet paid, cancelled payment links Razorpay has not closed yet, refunds waiting for approval and refunds still on their way through Razorpay. Finish or move them first; the archive step lists them.',
    );
    expect(await failure(archive(owner, nth))).toBe('BRANCH_HAS_OPEN_WORK');
    expect((await db.doc(`orgs/${org}/branches/${nth}`).get()).get('status')).toBe('ACTIVE');
    expect(await auditEntries(org, 'branch.archive')).toHaveLength(0);

    // One kind left: only it is named.
    await finishOpenWork();
    await db.doc(`orgs/${org}/loans/l3`).set({ orgId: org, branchId: nth, status: 'ACTIVE' });
    await expect(archive(owner, nth)).rejects.toThrow('This branch still has books out on loan.');
    await db.doc(`orgs/${org}/loans/l3`).update({ status: 'RETURNED' });

    expect(await failure(archive(branchOwner, nth))).toBe('FORBIDDEN');
    expect((await openWork(owner, nth)).clear).toBe(true);
    const requestId = randomUUID();
    expect(await archive(owner, nth, requestId)).toEqual({ branchId: nth });
    // A replay answers the same and records nothing more.
    expect(await archive(owner, nth, requestId)).toEqual({ branchId: nth });
    const entries = await auditEntries(org, 'branch.archive');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUid: owner.uid, entityId: nth, branchId: nth });
    // Archived already: a new request is refused.
    expect(await failure(archive(owner, nth))).toBe('BRANCH_ARCHIVED');
  });

  it('two people archiving at once: one archives, the other is told it already is', async () => {
    const results = await Promise.allSettled([archive(owner, nth), archive(sa, nth)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('BRANCH_ARCHIVED');
    expect(await auditEntries(org, 'branch.archive')).toHaveLength(1);
  });
});
