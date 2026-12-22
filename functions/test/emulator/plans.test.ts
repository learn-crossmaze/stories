import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { publicSnapshot } from '../../src/site/public.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * The recommended plan (docs/SUBSCRIPTIONS.md §Plans): one per organization at most, ticked in the plan form
 * (`plans-create` / `plans-update` with `recommended`), taken off when the plan is archived, never on an archived
 * plan, sent to the website as `featured`. Who may (`plans.manage` for every branch), who may not, another
 * organization, the plain-words refusal, a replay, the audit entry and two people recommending different plans at
 * once. Synthetic data only.
 */
let sa: TestUser, owner: TestUser, owner2: TestUser, ownerC: TestUser, senior: TestUser, franOwner: TestUser;
let org: string, fran: string, cen: string;

const terms = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  options: [{ duration: 'MONTHLY', priceMinor: 30_000 }],
  depositMinor: 50_000,
  maxSimultaneousBooks: 2,
  audiences: ['ADULTS'],
  ...over,
});
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string = randomUUID(), orgId = org) =>
  call<R>(fns.api, by, { action, orgId, ...data, requestId }, null);
const create = (name: string, over: Record<string, unknown> = {}, by: TestUser = owner) => api<{ planId: string }>('plans-create', terms(name, over), by).then((r) => r.planId);
const update = (planId: string, name: string, over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string) =>
  api<{ planId: string; version: number }>('plans-update', { planId, ...terms(name, over) }, by, requestId);
const plan = async (id: string, orgId = org) => (await db.doc(`orgs/${orgId}/plans/${id}`).get()).data()!;
const pointer = async (orgId = org) => (await db.doc(`orgs/${orgId}/config/plans`).get()).get('recommendedPlanId') ?? null;
const recommendedNow = async (orgId = org) => (await db.collection(`orgs/${orgId}/plans`).where('recommended', '==', true).get()).docs.map((d) => d.id);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, owner2, ownerC, senior, franOwner] = await Promise.all(['owner', 'owner2', 'ownerc', 'senior', 'fran'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  fran = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Franchise', type: 'FRANCHISE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  const give = (u: TestUser, orgId: string, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId, email: u.email, roles, branchIds });
  await give(owner, org, ['BRANCH_OWNER'], ['*']);
  await give(owner2, org, ['BRANCH_OWNER'], ['*']);
  await give(ownerC, org, ['BRANCH_OWNER'], [cen]);
  await give(senior, org, ['SENIOR_LIBRARIAN'], ['*']);
  await give(franOwner, fran, ['BRANCH_OWNER'], ['*']);
});

describe('the recommended plan', () => {
  it('is one plan per organization: ticking another moves the ribbon, unticking clears it, and leaving it out changes nothing', async () => {
    const reader = await create('Reader', { recommended: true });
    expect(await pointer()).toBe(reader);
    expect(await recommendedNow()).toEqual([reader]);

    // A new plan ticked takes the ribbon.
    const family = await create('Family', { recommended: true });
    expect(await pointer()).toBe(family);
    expect(await recommendedNow()).toEqual([family]);
    expect((await plan(reader)).recommended).toBe(false);

    // Back to Reader through its form: only the switch moved, so no new version of its terms.
    expect(await update(reader, 'Reader', { recommended: true })).toEqual({ planId: reader, version: 1 });
    expect(await recommendedNow()).toEqual([reader]);
    expect((await db.collection(`orgs/${org}/plans/${reader}/versions`).get()).size).toBe(1);
    expect(await auditEntries(org, 'plan.update')).toHaveLength(0);

    // A discounted plan, sent back with its discount's keys in another order (Firestore keeps no key order): only the
    // switch moved, so still no new version.
    const discount = { type: 'PERCENT', value: 10, from: '2026-01-01', to: '2026-12-31', durations: [], label: '' };
    const deal = await create('Deal', { discount });
    const shuffled = { label: '', durations: [], to: '2026-12-31', from: '2026-01-01', value: 10, type: 'PERCENT' };
    expect(await update(deal, 'Deal', { discount: shuffled, recommended: true })).toEqual({ planId: deal, version: 1 });
    expect(await recommendedNow()).toEqual([deal]);
    expect(await auditEntries(org, 'plan.update')).toHaveLength(0);
    await update(reader, 'Reader', { recommended: true });
    expect(await recommendedNow()).toEqual([reader]);

    // A save without the field (an older screen) leaves the ribbon where it is; new terms are a new version.
    expect(await update(reader, 'Reader', { depositMinor: 60_000 })).toEqual({ planId: reader, version: 2 });
    expect(await recommendedNow()).toEqual([reader]);
    // Editing another plan unticked does not take the ribbon from Reader.
    await update(family, 'Family', { recommended: false, maxSimultaneousBooks: 4 });
    expect(await recommendedNow()).toEqual([reader]);

    // Unticked on the recommended plan: no plan is recommended.
    await update(reader, 'Reader', { depositMinor: 60_000, recommended: false });
    expect(await pointer()).toBeNull();
    expect(await recommendedNow()).toEqual([]);
  });

  it('is only for those who set up plans for every branch, and only in their own organization', async () => {
    const reader = await create('Reader');
    expect(await failure(update(reader, 'Reader', { recommended: true }, senior))).toBe('FORBIDDEN');
    // A Branch Owner of one branch: plans belong to the whole organization.
    expect(await failure(update(reader, 'Reader', { recommended: true }, ownerC))).toBe('FORBIDDEN');
    expect(await failure(api('plans-create', terms('Mine', { recommended: true }), ownerC))).toBe('FORBIDDEN');
    // The franchise's owner manages plans, but not the corporate organization's.
    expect(await failure(update(reader, 'Reader', { recommended: true }, franOwner))).toBe('FORBIDDEN');
    expect(await recommendedNow()).toEqual([]);
    expect(await pointer()).toBeNull();

    // Each organization has its own recommended plan.
    const theirs = (await api<{ planId: string }>('plans-create', terms('Pune Reader', { recommended: true }), franOwner, randomUUID(), fran)).planId;
    await update(reader, 'Reader', { recommended: true });
    expect(await recommendedNow()).toEqual([reader]);
    expect(await recommendedNow(fran)).toEqual([theirs]);
  });

  it('is never an archived plan: archiving takes the ribbon off, and recommending one is refused in plain words', async () => {
    const reader = await create('Reader', { recommended: true });
    const family = await create('Family');
    await api('plans-archive', { planId: reader, reason: 'Replaced by Family' }, owner);
    expect(await pointer()).toBeNull();
    expect((await plan(reader)).recommended).toBe(false);

    const refused = await update(reader, 'Reader', { recommended: true }).then(
      () => null,
      (e: { details?: { reason?: string }; message: string }) => e,
    );
    expect(refused?.details?.reason).toBe('PLAN_ARCHIVED');
    expect(refused?.message).toContain('An archived plan cannot be recommended on the website. Recommend a plan that is on sale.');
    expect(await recommendedNow()).toEqual([]);

    // Archiving a plan that is not the recommended one leaves the ribbon alone.
    await update(family, 'Family', { recommended: true });
    const other = await create('Other');
    await api('plans-archive', { planId: other, reason: 'Test plan' }, owner);
    expect(await recommendedNow()).toEqual([family]);
  });

  it('is audited with the plan before and after, on the plan that gains it and the one that loses it, its details for every audit reader', async () => {
    const reader = await create('Reader', { recommended: true });
    const family = await create('Family');
    await update(family, 'Family', { recommended: true });
    await api('plans-archive', { planId: family, reason: 'No longer sold' }, owner);
    const entries = await expectDetailsApart(org, 'plan.recommend', null);
    const moves = entries.map((e) => [e.entityId, e.before?.recommendedPlanId, e.after?.recommendedPlanId]);
    expect(moves).toHaveLength(4);
    expect(moves).toEqual(
      expect.arrayContaining([
        [reader, null, reader],
        // One move, two entries: Family's history shows it gained the ribbon, Reader's that it lost it.
        [family, reader, family],
        [reader, reader, family],
        [family, family, null],
      ]),
    );
    expect(entries.every((e) => e.actorUid === owner.uid && e.entityType === 'plan')).toBe(true);
  });

  it('is changed once for a replayed request', async () => {
    const reader = await create('Reader');
    const family = await create('Family', { recommended: true });
    const requestId = randomUUID();
    const first = await update(reader, 'Reader', { recommended: true }, owner, requestId);
    // Someone moves it back in between; the replay must not move it again.
    await update(family, 'Family', { recommended: true }, owner2);
    const again = await update(reader, 'Reader', { recommended: true }, owner, requestId);
    expect(again).toEqual(first);
    expect(await recommendedNow()).toEqual([family]);
    // The one move: Reader gained the ribbon, Family lost it.
    expect((await auditEntries(org, 'plan.recommend')).filter((e) => e.requestId === requestId).map((e) => e.entityId)).toEqual(expect.arrayContaining([reader, family]));
    expect((await auditEntries(org, 'plan.recommend')).filter((e) => e.requestId === requestId)).toHaveLength(2);
  });

  it('ends with one recommended plan when two people recommend different plans at once', async () => {
    const reader = await create('Reader');
    const family = await create('Family');
    const results = await Promise.allSettled([update(reader, 'Reader', { recommended: true }, owner), update(family, 'Family', { recommended: true }, owner2)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const now = await recommendedNow();
    expect(now).toHaveLength(1);
    expect(await pointer()).toBe(now[0]);
    // The second to commit saw the first: two moves (the second also entered on the plan that lost it), the last from
    // the first's plan.
    const moves = (await auditEntries(org, 'plan.recommend')).map((e) => [e.before?.recommendedPlanId, e.after?.recommendedPlanId]);
    expect(moves).toHaveLength(3);
    expect(moves).toContainEqual([null, expect.any(String)]);
    expect(moves.filter(([b, a]) => b !== null && a === now[0])).toHaveLength(2);
  });

  it('reaches the website as the featured plan', async () => {
    await create('Reader');
    const family = await create('Family', { recommended: true, maxSimultaneousBooks: 4 });
    const s = await publicSnapshot();
    expect(s.plans.map((p) => [p.name, p.featured])).toEqual([
      ['Reader', false],
      ['Family', true],
    ]);
    await api('plans-archive', { planId: family, reason: 'No longer sold' }, owner);
    expect((await publicSnapshot()).plans.map((p) => [p.name, p.featured])).toEqual([['Reader', false]]);
  });
});
