import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { EVERY_BRANCH_REFUSAL } from '../../src/core/everyBranch.js';
import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, resetEmulators, type TestUser } from './helpers.js';

/**
 * The lists that read every branch at once ("All branches" in the top bar, D181): incidents, assets, albums, shop
 * orders, the delivery board and purchase orders. Each answers someone who looks after every branch with every
 * branch's rows (their branch on each), leaves out the branches where its module is off, refuses someone limited to
 * some branches in plain words (they still see their own branch), and refuses someone without the right. The records
 * are written straight to Firestore: these tests are about who reads which rows, not how the records are made (each
 * area's own tests do that). Synthetic data only.
 */

let sa: TestUser, owner: TestUser, senior: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => call<R>(fns.api, by, { action, orgId: org, ...data }, null);

async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message };
  }
  throw new Error('expected the call to fail');
}

const now = Timestamp.now();
const doer = { uid: 'u1', name: 'Asha Rao' };

/** One record of each list at a branch (`n` keeps the ids apart). */
async function seed(branchId: string, n: string) {
  await Promise.all([
    db.doc(`orgs/${org}/incidents/i${n}`).set({
      number: `IN-${n}`,
      branchId,
      occurredOn: '2026-12-20',
      occurredAt: '10:00',
      kind: 'OTHER',
      severity: 'LOW',
      place: 'Reading room',
      status: 'REPORTED',
      restricted: false,
      handler: null,
      reportedBy: doer,
      actions: [],
      involved: [],
      createdAt: now,
    }),
    db
      .doc(`orgs/${org}/assets/a${n}`)
      .set({ tag: `AS-${n}`, name: 'Laptop', category: 'IT', make: '', model: '', serial: '', branchId, status: 'IN_STORE', holder: null, warrantyUntil: null, amcUntil: null }),
    db.doc(`orgs/${org}/albums/al${n}`).set({ branchId, title: `Annual day ${n}`, eventDate: '2026-12-01', description: '', status: 'DRAFT', createdAt: now }),
    db.doc(`orgs/${org}/shopOrders/s${n}`).set({
      number: `SH-${n}`,
      branchId,
      memberId: 'm1',
      memberCode: 'M-1',
      memberName: 'Ravi Kumar',
      channel: 'COUNTER',
      fulfilment: 'PICKUP',
      lines: [],
      totalMinor: 10_000,
      status: 'PAID',
      held: false,
      placedAt: now,
    }),
    db.doc(`orgs/${org}/deliveries/d${n}`).set({ branchId, memberId: 'm1', memberName: 'Ravi Kumar', kind: 'DROP', status: 'REQUESTED', date: '2026-12-26', requestedAt: now }),
    db.doc(`orgs/${org}/purchaseOrders/p${n}`).set({
      number: `PO-${n}`,
      branchId,
      vendor: { id: 'v1', name: 'Book House', gstin: null, email: null, phone: null, paymentTermsDays: 30 },
      orderDate: '2026-12-20',
      lines: [],
      totals: { subtotalMinor: 0, gstMinor: 0, totalMinor: 0 },
      status: 'DRAFT',
      approval: null,
      createdBy: doer,
      createdAt: now,
    }),
  ]);
}

/** Each list, how to ask it, and the branch of each row it answered. */
const LISTS: { action: string; module: string; input?: Record<string, unknown>; rows: (r: never) => { branchId: string }[] }[] = [
  { action: 'incidents-list', module: 'incidents', rows: (r: { incidents: { branchId: string }[] }) => r.incidents },
  { action: 'assets-list', module: 'assets', rows: (r: { assets: { branchId: string }[] }) => r.assets },
  { action: 'albums-list', module: 'albums', rows: (r: { albums: { branchId: string }[] }) => r.albums },
  { action: 'shop-orders', module: 'shop', rows: (r: { orders: { branchId: string }[] }) => r.orders },
  { action: 'deliveries-list', module: 'deliveries', rows: (r: { open: { branchId: string }[] }) => r.open },
  { action: 'purchasing-list', module: 'purchasing', input: { view: 'ALL' }, rows: (r: { orders: { branchId: string }[] }) => r.orders },
];
const branchesOf = async (l: (typeof LISTS)[number], branchId: string | null, by: TestUser) => l.rows((await ask(l.action, { branchId, ...l.input }, by)) as never).map((x) => x.branchId);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, senior, stranger] = await Promise.all(['owner', 'slc', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(senior, ['SENIOR_LIBRARIAN'], [cen]);
  await seed(cen, '1');
  await seed(nth, '2');
});

describe('every branch at once ("All branches", D181)', () => {
  it('shows someone who looks after every branch every branch’s rows, each with its branch', async () => {
    for (const l of LISTS) expect((await branchesOf(l, null, owner)).sort(), l.action).toEqual([cen, nth].sort());
    // One branch's list is as it was.
    for (const l of LISTS) expect(await branchesOf(l, nth, owner), l.action).toEqual([nth]);
  });

  it('leaves out the branches where the list’s module is off', async () => {
    await call(modules.set, sa, { orgId: org, branchId: nth, states: Object.fromEntries(LISTS.map((l) => [l.module, 'OFF'])) });
    for (const l of LISTS) expect(await branchesOf(l, null, owner), l.action).toEqual([cen]);
  });

  it('is refused, in plain words, to someone limited to some branches, who still sees their own branch', async () => {
    for (const l of LISTS) {
      const r = await refusal(ask(l.action, { branchId: null, ...l.input }, senior));
      expect(r.reason, l.action).toBe('FORBIDDEN');
      expect(r.message, l.action).toBe(EVERY_BRANCH_REFUSAL);
      expect(await branchesOf(l, cen, senior), l.action).toEqual([cen]);
      // Another branch's list stays closed to them.
      expect((await refusal(ask(l.action, { branchId: nth, ...l.input }, senior))).reason, l.action).toBe('FORBIDDEN');
    }
  });

  it('is refused to someone without the right', async () => {
    await give(stranger, ['EMPLOYEE'], ['*']);
    for (const l of LISTS) expect((await refusal(ask(l.action, { branchId: null, ...l.input }, stranger))).reason, l.action).toBe('FORBIDDEN');
  });
});
