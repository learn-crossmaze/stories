import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { sweepPartners } from '../../src/partners/job.js';
import * as partners from '../../src/partners/partners.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Partner tie-ups (docs/PARTNERS.md): schools, companies and housing societies with terms for their members, linked by
// code or by staff, reminded before renewal and lapsing when it passes; a lapsed tie-up gives normal prices from the
// member's next plan, never in the middle of one (D73).

let sa: TestUser, owner: TestUser, bm: TestUser, northBm: TestUser, lib: TestUser;
let org: string, central: string, north: string, plan: string;

const day = (n: number) => dateKeyIST(new Date(Date.now() + n * 86_400_000));
const get = async (p: string) => (await db.doc(`orgs/${org}/${p}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());

async function grant(u: TestUser, roles: string[], branchIds: string[]) {
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
}
const fields = (extra: Record<string, unknown> = {}) => ({
  orgId: org,
  name: 'Greenwood High School',
  kind: 'SCHOOL',
  code: 'GREENWOOD',
  contact: { name: 'Mrs Lata Menon', phone: '+91 98450 12345', email: 'office@greenwood.test' },
  branchId: central,
  terms: { discountBps: 1000 },
  startDate: day(-30),
  renewalDate: day(335),
  ...extra,
});
const save = (extra: Record<string, unknown> = {}, by = bm, requestId?: string) => call<{ partnerId: string }>(partners.save, by, fields(extra), requestId);
const phone = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const register = (fullName: string, extra: Record<string, unknown> = {}, by = lib) =>
  call<{ memberId: string }>(members.register, by, { orgId: org, homeBranchId: central, fullName, dob: '1990-05-01', phone: phone(), address, ...extra });
const sweep = (now = new Date()) => sweepPartners(org, jobGate('partners'), now);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, bm, northBm, lib] = await Promise.all(['owner', 'bm', 'northbm', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(northBm, ['SENIOR_LIBRARIAN'], [north]);
  await grant(lib, ['LIBRARIAN'], [central]);
  plan = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Reader Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 0,
      maxSimultaneousBooks: 2,
      audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
      deliveryEligible: false,
    })
  ).planId;
});

describe('adding partners', () => {
  it('a branch manager adds one at their branch; a librarian, another branch and head-office ones are refused', async () => {
    expect(await failure(save({}, lib))).toBe('FORBIDDEN');
    expect(await failure(save({}, northBm))).toBe('FORBIDDEN');
    // A tie-up with every branch is head office's.
    expect(await failure(save({ branchId: null }))).toBe('FORBIDDEN');
    expect(await failure(save({ renewalDate: day(-31) }))).toBe('INVALID_INPUT');
    expect(await failure(save({ code: 'G-W' }))).toBe('INVALID_INPUT');
    expect(await failure(save({ terms: { planIds: ['nope'] } }))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    const { partnerId } = await save({ code: 'greenwood' }, bm, requestId);
    // A replay answers the same and adds nothing.
    expect(await save({ code: 'greenwood' }, bm, requestId)).toEqual({ partnerId });
    expect((await db.collection(`orgs/${org}/partners`).get()).size).toBe(1);
    expect(await get(`partners/${partnerId}`)).toMatchObject({ code: 'GREENWOOD', status: 'ACTIVE', memberCount: 0, terms: { discountBps: 1000, billTo: 'MEMBER', planIds: [] } });
    expect(await get(`partnerCodes/GREENWOOD`)).toEqual({ partnerId });

    // Codes are unique in the organization, in plain words.
    expect(await failure(save({ name: 'Greenwood Towers', kind: 'SOCIETY' }, owner))).toBe('PARTNER_CODE_TAKEN');
    await save({ name: 'Acme Software', kind: 'COMPANY', code: 'ACME', branchId: null }, owner);

    const entries = await expectDetailsApart(org, 'partner.create', 'partners.view');
    expect(entries).toHaveLength(2);
    const entry = entries.find((e) => (e.after as { code?: string }).code === 'GREENWOOD')!;
    expect(entry.after).toMatchObject({ name: 'Greenwood High School', code: 'GREENWOOD', branchId: central });

    // Each sees the partners of their branches; one with every branch is head office's, with its members everywhere.
    const names = async (u: TestUser) => (await call<{ partners: { name: string }[] }>(partners.list, u, { orgId: org }, null)).partners.map((p) => p.name);
    expect(await names(lib)).toEqual(['Greenwood High School']);
    expect(await names(northBm)).toEqual([]);
    expect(await names(owner)).toEqual(['Acme Software', 'Greenwood High School']);
    expect(await failure(call(partners.get, northBm, { orgId: org, partnerId }, null))).toBe('FORBIDDEN');
  });

  it('two people adding the same code at once: one gets it', async () => {
    const results = await Promise.allSettled([save({}, bm), save({ name: 'Greenwood Towers', kind: 'SOCIETY' }, owner)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await failure(Promise.reject((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason))).toBe('PARTNER_CODE_TAKEN');
    expect((await db.collection(`orgs/${org}/partners`).get()).size).toBe(1);
  });
});

describe('members', () => {
  it('are linked by code when they join, or by staff; one partner at a time', async () => {
    const { partnerId } = await save();
    await save({ name: 'North Society', kind: 'SOCIETY', code: 'NORTHSOC', branchId: north }, northBm);

    expect(await failure(register('Wrong Code', { partnerCode: 'NOPE1' }))).toBe('PARTNER_CODE_UNKNOWN');
    expect(await failure(register('Other Branch', { partnerCode: 'NORTHSOC' }))).toBe('PARTNER_OTHER_BRANCH');
    const { memberId: asha } = await register('Asha Rao', { partnerCode: 'greenwood' });
    expect((await get(`members/${asha}`)).partner).toMatchObject({ partnerId, name: 'Greenwood High School', via: 'STAFF' });

    // A member signing up in the app types the code.
    const ravi = await createUser('ravi@stories.test');
    const { memberId: raviId } = await call<{ memberId: string }>(me.join, ravi, {
      orgId: org,
      branchId: central,
      fullName: 'Ravi Kumar',
      dob: '1990-01-01',
      phone: phone(),
      partnerCode: 'GREENWOOD',
    });
    expect((await get(`members/${raviId}`)).partner).toMatchObject({ partnerId, via: 'CODE' });
    const options = await call<{ organizations: { orgId: string; branches: { id: string; partners: boolean }[] }[] }>(me.joinOptions, ravi, {}, null);
    expect(options.organizations.find((o) => o.orgId === org)!.branches.every((b) => b.partners)).toBe(true);

    // Staff link one who joined without the code: only those who manage partners at the member's branch.
    const { memberId: meera } = await register('Meera Iyer');
    const link = (by: TestUser, memberId = meera, requestId?: string) => call(partners.link, by, { orgId: org, partnerId, memberId }, requestId);
    expect(await failure(link(lib))).toBe('FORBIDDEN');
    expect(await failure(link(northBm))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await link(bm, meera, requestId);
    await link(bm, meera, requestId);
    expect(await failure(link(bm))).toBe('PARTNER_LINKED');
    expect(await get(`partners/${partnerId}`)).toMatchObject({ memberCount: 3 });
    const [entry] = await expectDetailsApart(org, 'partner.link', 'partners.view');
    expect(entry).toMatchObject({ entityId: meera, after: { partnerId, via: 'STAFF' } });

    const page = await call<{ members: { fullName: string }[]; figures: { members: number } }>(partners.get, lib, { orgId: org, partnerId }, null);
    expect(page.figures.members).toBe(3);
    expect(page.members.map((m) => m.fullName).sort()).toEqual(['Asha Rao', 'Meera Iyer', 'Ravi Kumar']);

    expect(await failure(call(partners.unlink, bm, { orgId: org, partnerId, memberId: meera, reason: '' }))).toBe('INVALID_INPUT');
    await call(partners.unlink, bm, { orgId: org, partnerId, memberId: meera, reason: 'Left the school' });
    expect((await get(`members/${meera}`)).partner).toBeUndefined();
    expect(await get(`partners/${partnerId}`)).toMatchObject({ memberCount: 2 });
    expect(await failure(call(partners.unlink, bm, { orgId: org, partnerId, memberId: meera, reason: 'Again' }))).toBe('PARTNER_NOT_LINKED');
  });

  it('two linked at once are both counted', async () => {
    const { partnerId } = await save();
    const [{ memberId: a }, { memberId: b }] = await Promise.all([register('Asha Rao'), register('Ravi Kumar')]);
    await Promise.all([a, b].map((memberId) => call(partners.link, bm, { orgId: org, partnerId, memberId })));
    expect(await get(`partners/${partnerId}`)).toMatchObject({ memberCount: 2 });
  });

  it('the code is not asked for where the module is off', async () => {
    await save();
    await call(modules.set, sa, { orgId: org, branchId: central, states: { partners: 'OFF' } });
    expect(await failure(register('Asha Rao', { partnerCode: 'GREENWOOD' }))).toBe('PARTNER_CODE_UNKNOWN');
  });
});

describe('prices and renewals', () => {
  async function linked(terms: Record<string, unknown> = { discountBps: 1000 }, email?: string) {
    const { partnerId } = await save({ terms, renewalDate: day(20) });
    const { memberId } = await register('Asha Rao', { partnerCode: 'GREENWOOD', ...(email ? { email } : {}) });
    return { partnerId, memberId };
  }
  const quote = (memberId: string) =>
    call<{ partner: { name: string; offMinor: number; billTo: string } | null; subscriptionMinor: number }>(subs.saleQuote, lib, { orgId: org, memberId, planId: plan }, null);

  it("the partner's terms come off a plan sold while the tie-up is active, and stay with it after a lapse", async () => {
    const { partnerId, memberId } = await linked();
    expect(await quote(memberId)).toMatchObject({ partner: { name: 'Greenwood High School', offMinor: 3000, billTo: 'MEMBER' } });
    const { subscriptionId } = await call<{ subscriptionId: string }>(subs.create, lib, { orgId: org, memberId, planId: plan });
    const sub = await get(`subscriptions/${subscriptionId}`);
    expect(sub).toMatchObject({ partner: { partnerId, offMinor: 3000, billTo: 'MEMBER' }, planSnapshot: { partnerMinor: 3000 } });

    // Reminded once before the renewal date (the job may run twice in a morning).
    expect(await sweep()).toEqual({ reminded: 1, lapsed: 0 });
    expect(await sweep()).toEqual({ reminded: 0, lapsed: 0 });
    expect(await notices(bm, 'partner.renewalDue')).toHaveLength(1);
    expect(await notices(northBm, 'partner.renewalDue')).toHaveLength(0);

    // The date passes unrenewed: lapsed. The plan already sold keeps its price; the next one is at normal prices.
    const later = new Date(Date.now() + 22 * 86_400_000);
    expect(await sweep(later)).toEqual({ reminded: 0, lapsed: 1 });
    expect(await sweep(later)).toEqual({ reminded: 0, lapsed: 0 });
    expect(await get(`partners/${partnerId}`)).toMatchObject({ status: 'LAPSED' });
    expect(await notices(bm, 'partner.lapsed')).toHaveLength(1);
    expect((await get(`subscriptions/${subscriptionId}`)).partner).toMatchObject({ offMinor: 3000 });
    expect((await quote(memberId)).partner).toBeNull();
    // No one new is linked to a lapsed tie-up.
    expect(await failure(register('Ravi Kumar', { partnerCode: 'GREENWOOD' }))).toBe('PARTNER_NOT_ACTIVE');
    const lapse = await expectDetailsApart(org, 'partner.lapse', 'partners.view');
    expect(lapse[0]).toMatchObject({ actorUid: 'system', after: { status: 'LAPSED' } });

    // Renewed: active again, its terms apply to plans sold from now.
    expect(await failure(call(partners.renew, bm, { orgId: org, partnerId, renewalDate: day(-1) }))).toBe('INVALID_INPUT');
    expect(await call(partners.renew, bm, { orgId: org, partnerId, renewalDate: day(400) })).toEqual({ status: 'ACTIVE', renewalDate: day(400) });
    expect((await quote(memberId)).partner).toMatchObject({ offMinor: 3000 });
  });

  it('a partner that pays: staff sell the plan on its statement; the member is told to ask the branch', async () => {
    const asha = await createUser('asha@stories.test');
    const { memberId } = await linked({ discountBps: 0, billTo: 'PARTNER' }, 'asha@stories.test');
    await call(me.overview, asha, {}, null);
    expect(await failure(call(me.subscribe, asha, { orgId: org, memberId, planId: plan }))).toBe('PARTNER_PAYS');
    expect(await quote(memberId)).toMatchObject({ partner: { offMinor: 0, billTo: 'PARTNER' } });
    const { subscriptionId } = await call<{ subscriptionId: string }>(subs.create, lib, { orgId: org, memberId, planId: plan });
    expect((await get(`subscriptions/${subscriptionId}`)).partner).toMatchObject({ billTo: 'PARTNER' });
  });

  describe('an upgrade mid-term is a sale too', () => {
    type Option = { planId: string; priceMinor: number; partnerMinor: number; partner: { name: string; billTo: string } | null; creditMinor: number; subscriptionMinor: number };
    async function onPlan(terms: Record<string, unknown>, email?: string) {
      const bigger = (
        await call<{ planId: string }>(plans.create, sa, {
          orgId: org,
          name: 'Reader Four',
          options: [{ duration: 'MONTHLY', priceMinor: 50000 }],
          depositMinor: 0,
          maxSimultaneousBooks: 4,
          audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
          deliveryEligible: false,
        })
      ).planId;
      const linkedTo = await linked(terms, email);
      const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId: linkedTo.memberId, planId: plan });
      await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
      return { ...linkedTo, bigger };
    }
    const upgradeQuote = async (memberId: string) => call<{ blocked: string | null; options: Option[] }>(subs.upgradeQuoteForStaff, lib, { orgId: org, memberId }, null);

    it("the partner's terms come off the new plan, which keeps the partner; after a lapse, normal prices", async () => {
      const { partnerId, memberId, bigger } = await onPlan({ discountBps: 1000 });
      const [o] = (await upgradeQuote(memberId)).options;
      expect(o).toMatchObject({ planId: bigger, priceMinor: 50000, partnerMinor: 5000, partner: { name: 'Greenwood High School', billTo: 'MEMBER' } });
      expect(o.subscriptionMinor).toBe(50000 - 5000 - o.creditMinor);
      // The credit is for what the current plan cost the member (its price less the partner's terms).
      expect(o.creditMinor).toBeLessThanOrEqual(27000);

      const requestId = randomUUID();
      const up = await call<{ subscriptionId: string; amountDue: { subscriptionMinor: number } }>(subs.upgrade, lib, { orgId: org, memberId, planId: bigger, duration: 'MONTHLY' }, requestId);
      expect(await call(subs.upgrade, lib, { orgId: org, memberId, planId: bigger, duration: 'MONTHLY' }, requestId)).toEqual(up);
      expect(up.amountDue.subscriptionMinor).toBe(o.subscriptionMinor);
      expect(await get(`subscriptions/${up.subscriptionId}`)).toMatchObject({
        kind: 'UPGRADE',
        partner: { partnerId, offMinor: 5000, billTo: 'MEMBER' },
        planSnapshot: { priceMinor: 45000, partnerMinor: 5000 },
        upgrade: { newPriceMinor: 50000, partnerMinor: 5000 },
      });
      const [entry] = (await expectDetailsApart(org, 'subscription.upgrade', 'members.view')) as { after: Record<string, unknown> }[];
      expect(entry.after).toMatchObject({ partner: { partnerId, offMinor: 5000, billTo: 'MEMBER' } });
      // The partner's page counts it with the plans sold to its members.
      const page = await call<{ plans: { subscriptionId: string }[] }>(partners.get, bm, { orgId: org, partnerId }, null);
      expect(page.plans.map((p) => p.subscriptionId)).toContain(up.subscriptionId);

      // Lapsed: the next quote is at normal prices.
      await call(subs.cancelPending, lib, { orgId: org, subscriptionId: up.subscriptionId, reason: 'Chose to wait for renewal' });
      await sweep(new Date(Date.now() + 22 * 86_400_000));
      const [after] = (await upgradeQuote(memberId)).options;
      expect(after).toMatchObject({ partnerMinor: 0, partner: null, subscriptionMinor: 50000 - after.creditMinor });
    });

    it('where the partner pays, the member is sent to the branch; staff upgrade on the partner’s statement', async () => {
      const asha = await createUser('asha@stories.test');
      const { memberId, bigger } = await onPlan({ discountBps: 0, billTo: 'PARTNER' }, 'asha@stories.test');
      await call(me.overview, asha, {}, null);
      const mine = await call<{ blocked: string | null; options: unknown[] }>(me.upgradeQuoteForMember, asha, { orgId: org, memberId }, null);
      expect(mine.blocked).toMatch(/ask at your branch/);
      expect(mine.options).toEqual([]);
      expect(await failure(call(me.upgrade, asha, { orgId: org, memberId, planId: bigger, duration: 'MONTHLY' }))).toBe('PARTNER_PAYS');
      const [o] = (await upgradeQuote(memberId)).options;
      expect(o.partner).toEqual({ name: 'Greenwood High School', billTo: 'PARTNER' });
      const up = await call<{ subscriptionId: string }>(subs.upgrade, lib, { orgId: org, memberId, planId: bigger, duration: 'MONTHLY' });
      expect((await get(`subscriptions/${up.subscriptionId}`)).partner).toMatchObject({ billTo: 'PARTNER' });
    });
  });

  it('special prices take the place of the discount for the plan named', async () => {
    const { memberId } = await linked({ discountBps: 1000, specialPrices: [{ planId: plan, duration: 'MONTHLY', priceMinor: 20000 }] });
    expect((await quote(memberId)).partner).toMatchObject({ offMinor: 10000 });
  });

  it('an ended tie-up cannot be renewed or changed; its code is free again', async () => {
    const { partnerId } = await save();
    expect(await failure(call(partners.end, lib, { orgId: org, partnerId, reason: 'Contract ended' }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await call(partners.end, bm, { orgId: org, partnerId, reason: 'Contract ended' }, requestId);
    expect(await call(partners.end, bm, { orgId: org, partnerId, reason: 'Contract ended' }, requestId)).toEqual({ status: 'ENDED' });
    expect(await failure(call(partners.end, bm, { orgId: org, partnerId, reason: 'Again' }))).toBe('PARTNER_ENDED');
    expect(await failure(call(partners.renew, bm, { orgId: org, partnerId, renewalDate: day(400) }))).toBe('PARTNER_ENDED');
    expect(await failure(save({ partnerId }))).toBe('PARTNER_ENDED');
    await save({ name: 'Greenwood Towers', kind: 'SOCIETY' });
    const [entry] = await expectDetailsApart(org, 'partner.end', 'partners.view');
    expect(entry).toMatchObject({ reason: 'Contract ended', after: { status: 'ENDED' } });
  });

  it('a renewal made while the job runs wins over the lapse', async () => {
    const { partnerId } = await save({ renewalDate: day(1) });
    const later = new Date(Date.now() + 3 * 86_400_000);
    await call(partners.renew, bm, { orgId: org, partnerId, renewalDate: day(400) });
    expect(await sweep(later)).toEqual({ reminded: 0, lapsed: 0 });
    expect(await get(`partners/${partnerId}`)).toMatchObject({ status: 'ACTIVE' });
  });
});
