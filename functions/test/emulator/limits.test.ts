import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { MAX_CHILDREN_PER_ACCOUNT, ME_LIMITS } from '../../src/members/limits.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, awayFromTheHour, call, contact, createUser, failure, resetEmulators, tries, type TestUser, useUp } from './helpers.js';

// Hourly limits on member self-service (core/limits.ts, members/limits.ts; docs/API.md "Limits"). Synthetic data only.

let sa: TestUser, lib: TestUser, asha: TestUser, ravi: TestUser;
let org: string, central: string, otherOrg: string, otherBranch: string;
let ashaId: string, raviId: string;

const perUser = (action: string, u: TestUser) => `${action}:uid:${u.uid}`;
const membersOf = async (o: string) => (await db.collection(`orgs/${o}/members`).get()).size;
const join = (u: TestUser, phone: string, o = org, branchId = central) =>
  call<{ memberId: string }>(me.join, u, { orgId: o, branchId, fullName: `${u.email.split('@')[0]} Reader`, dob: '1990-01-01', phone });
const addChild = (u: TestUser, guardianMemberId: string, fullName: string, requestId: string = randomUUID(), o = org) =>
  call<{ memberId: string }>(me.addChild, u, { orgId: o, guardianMemberId, fullName, dob: '2017-06-01', relationship: 'Mother' }, requestId);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [lib, asha, ravi] = await Promise.all(['lib', 'asha', 'ravi'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  otherOrg = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Franchise', type: 'FRANCHISE' })).orgId;
  otherBranch = (await call<{ branchId: string }>(branches.create, sa, { orgId: otherOrg, code: 'FRN', name: 'Franchise', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
  ashaId = (await join(asha, '9811100001')).memberId;
  raviId = (await join(ravi, '9811100002')).memberId;
});

describe('hourly limits on member self-service', () => {
  it('refuses a command once the caller used up its limit, before it does anything, and writes nothing', async () => {
    await useUp(perUser('me-addChild', asha), ME_LIMITS.addChild.perUser);
    const before = await membersOf(org);
    const requestId = randomUUID();
    const refused = addChild(asha, ashaId, 'Ishaan Rao', requestId);
    await expect(refused).rejects.toMatchObject({ code: 'resource-exhausted', message: 'Too many tries. Please wait a while and try again.', details: { reason: 'RATE_LIMITED' } });
    expect(await membersOf(org)).toBe(before);
    expect(await tries(perUser('me-addChild', asha))).toBe(ME_LIMITS.addChild.perUser);
    expect((await db.doc(`idempotency/me-addChild:${asha.uid}:${requestId}`).get()).exists).toBe(false);
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'member.selfRegister').get()).size).toBe(2); // the two sign-ups only
  });

  it('refuses a query the same way: a used-up me-overview links nothing', async () => {
    const meera = await createUser('meera@stories.test');
    // The library registered Meera with the email she signs in with: her overview would link that membership.
    const { memberId } = await call<{ memberId: string }>(members.register, lib, {
      orgId: org,
      homeBranchId: central,
      fullName: 'Meera Iyer',
      dob: '1985-02-02',
      phone: '9811100009',
      email: meera.email,
    });
    await useUp(perUser('me-overview', meera), ME_LIMITS.overview.perUser);
    expect(await failure(call(me.overview, meera, {}, null))).toBe('RATE_LIMITED');
    expect((await db.doc(`orgs/${org}/members/${memberId}`).get()).get('accountHolderUid')).toBeNull();
    expect(await tries(perUser('me-overview', meera))).toBe(ME_LIMITS.overview.perUser);
  });

  it('counts each caller on their own', async () => {
    await awayFromTheHour();
    await useUp(perUser('me-addChild', asha), ME_LIMITS.addChild.perUser);
    expect(await failure(addChild(asha, ashaId, 'Ishaan Rao'))).toBe('RATE_LIMITED');
    await addChild(ravi, raviId, 'Kavya Kumar');
    expect(await tries(perUser('me-addChild', ravi))).toBe(1);
    // And each action on its own: Asha may still reserve, open her account, and so on.
    await call(me.overview, asha, {}, null);
    expect(await tries(perUser('me-overview', asha))).toBe(1);
  });

  it('counts refused tries too, so sign-up cannot be used to test number after number', async () => {
    await awayFromTheHour();
    const prober = await createUser('prober@stories.test');
    const library = await tries(`me-join:org:${org}`);
    // Asha's and Ravi's numbers are registered: each try is told so, and each one counts.
    for (let n = 0; n < ME_LIMITS.join.perUser; n++) {
      expect(await failure(join(prober, n % 2 ? '9811100001' : '9811100002'))).toBe('DUPLICATE_PHONE');
    }
    expect(await tries(perUser('me-join', prober))).toBe(ME_LIMITS.join.perUser);
    // The next try is refused before any number is looked at, even a free one, and nothing is made.
    const before = await membersOf(org);
    expect(await failure(join(prober, '9811100001'))).toBe('RATE_LIMITED');
    expect(await failure(join(prober, '9811100077'))).toBe('RATE_LIMITED');
    expect(await membersOf(org)).toBe(before);
    // The library's count took every try that was counted, and none of those refused for the limit.
    expect(await tries(`me-join:org:${org}`)).toBe(library + ME_LIMITS.join.perUser);
  });

  it('caps sign-up at one library for everyone together, so many new accounts cannot share out the probing', async () => {
    await awayFromTheHour();
    await useUp(`me-join:org:${org}`, ME_LIMITS.join.perOrg!);
    const fresh = await createUser('fresh@stories.test');
    const before = await membersOf(org);
    expect(await failure(join(fresh, '9811100010'))).toBe('RATE_LIMITED');
    expect(await membersOf(org)).toBe(before);
    // A refused try counts nowhere: not against the account either.
    expect(await tries(perUser('me-join', fresh))).toBe(0);
    // Another library is not affected.
    await join(fresh, '9811100010', otherOrg, otherBranch);
    expect(await tries(`me-join:org:${otherOrg}`)).toBe(1);
  });

  it('leaves out of the library-wide count anyone sign-up refuses before it looks at a number', async () => {
    await awayFromTheHour();
    const library = await tries(`me-join:org:${org}`);
    // An account that hasn't verified its email (free to make, no inbox needed) is told to verify first: its tries
    // count against itself only, so throwaway accounts can't close sign-up at the library for everyone.
    const unverified = await createUser('unverified@stories.test', { verified: false });
    for (let n = 0; n < ME_LIMITS.join.perUser; n++) expect(await failure(join(unverified, '9811100001'))).toBe('EMAIL_NOT_VERIFIED');
    expect(await tries(perUser('me-join', unverified))).toBe(ME_LIMITS.join.perUser);
    expect(await failure(join(unverified, '9811100001'))).toBe('RATE_LIMITED');
    expect(await tries(`me-join:org:${org}`)).toBe(library);
    // A disabled account is refused before anything is counted.
    const disabled = await createUser('disabled@stories.test');
    await db.doc(`users/${disabled.uid}`).update({ status: 'DISABLED' });
    expect(await failure(join(disabled, '9811100011'))).toBe('USER_INACTIVE');
    expect(await tries(perUser('me-join', disabled))).toBe(0);
    expect(await tries(`me-join:org:${org}`)).toBe(library);
    // So once the cap is used up, they are still told what to do, while a verified newcomer waits for the hour.
    await useUp(`me-join:org:${org}`, ME_LIMITS.join.perOrg!);
    const another = await createUser('another@stories.test', { verified: false });
    expect(await failure(join(another, '9811100012'))).toBe('EMAIL_NOT_VERIFIED');
    expect(await failure(join(await createUser('newcomer@stories.test'), '9811100013'))).toBe('RATE_LIMITED');
  });

  it('still answers a retry of a request that went through, once the limit is used up', async () => {
    const requestId = randomUUID();
    const first = await addChild(asha, ashaId, 'Ishaan Rao', requestId);
    await useUp(perUser('me-addChild', asha), ME_LIMITS.addChild.perUser);
    expect(await addChild(asha, ashaId, 'Ishaan Rao', requestId)).toEqual(first);
    expect(await failure(addChild(asha, ashaId, 'Kabir Rao'))).toBe('RATE_LIMITED');
  });

  it(`caps one account at ${MAX_CHILDREN_PER_ACCOUNT} open children across every library it belongs to`, async () => {
    await awayFromTheHour();
    // Children the branch registered count as much as those Asha added herself.
    const kids: string[] = [];
    const byBranch = MAX_CHILDREN_PER_ACCOUNT - 3;
    for (let n = 1; n <= byBranch; n++) {
      const child = { orgId: org, homeBranchId: central, fullName: `Child Number ${n}`, dob: '2016-03-03', guardianMemberId: ashaId, guardianRelationship: 'Mother' };
      kids.push((await call<{ memberId: string }>(members.register, lib, child)).memberId);
    }
    for (let n = byBranch + 1; n <= MAX_CHILDREN_PER_ACCOUNT; n++) kids.push((await addChild(asha, ashaId, `Child Number ${n}`)).memberId);
    const before = await membersOf(org);
    await expect(addChild(asha, ashaId, 'One Too Many')).rejects.toMatchObject({
      details: { reason: 'TOO_MANY_CHILDREN' },
      message: `You can add up to ${MAX_CHILDREN_PER_ACCOUNT} children to your account. To add more, please ask at your branch.`,
    });
    expect(await membersOf(org)).toBe(before);
    // Joining another library opens no more places: the cap is the account's, not each membership's.
    const elsewhere = (await join(asha, '9811100021', otherOrg, otherBranch)).memberId;
    expect(await failure(addChild(asha, elsewhere, 'One Too Many', randomUUID(), otherOrg))).toBe('TOO_MANY_CHILDREN');
    expect(await membersOf(otherOrg)).toBe(1);
    // Another account's children are theirs: Ravi can still add his.
    await addChild(ravi, raviId, 'Kavya Kumar');
    // A child whose membership was closed frees a place, which the account can use in either library.
    await db.doc(`orgs/${org}/members/${kids[0]}`).update({ status: 'CLOSED' });
    await addChild(asha, elsewhere, 'Child Number 9', randomUUID(), otherOrg);
    expect(await failure(addChild(asha, ashaId, 'Child Number 10'))).toBe('TOO_MANY_CHILDREN');
    expect(await tries(perUser('me-addChild', asha))).toBe(3 + 4);
  });
});
