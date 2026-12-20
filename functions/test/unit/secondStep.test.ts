import { describe, expect, it } from 'vitest';

import { buildClaims } from '../../src/core/claims.js';
import type { Membership, UserProfile } from '../../src/core/rbac.js';
import { authTimeOf, KEEP_SIGN_INS, neededFields, passedSignIns, requireSecondStep, STEP_ROLES_KEY, stepDone, stepNeeded, stepNeededFor } from '../../src/core/secondStep.js';
import { ROLES, SECOND_STEP_ROLES } from '../../src/generated/rbac.js';

// The second sign-in step's rules of thumb (core/secondStep.ts; docs/RBAC.md §4.2). The actions are tested against the
// emulators (test/emulator/secondStep.test.ts).

const m = (roles: Membership['roles'], status: Membership['status'] = 'ACTIVE', customRoles: string[] = []): Membership => ({
  orgId: 'o',
  orgName: 'o',
  orgType: 'CORPORATE',
  uid: 'u',
  email: null,
  displayName: null,
  roles,
  branchIds: ['*'],
  status,
  customRoles,
  customPerms: [],
});
const profile = (extra: Partial<UserProfile> = {}): UserProfile => ({ uid: 'u', email: 'u@stories.test', displayName: null, platformRoles: [], status: 'ACTIVE', claimsVersion: 1, ...extra });
const refusal = async (p: Promise<unknown>) =>
  p.then(
    () => 'let in',
    (e: { details?: { reason?: string } }) => e.details?.reason ?? String(e),
  );

describe('who must pass it', () => {
  it('Super Admins and holders of a role marked for it, in an active membership; never a disabled account', () => {
    expect(SECOND_STEP_ROLES).toEqual(expect.arrayContaining(['SUPER_ADMIN', 'BRANCH_OWNER']));
    expect(stepNeeded(profile({ platformRoles: ['SUPER_ADMIN'] }), [])).toBe(true);
    expect(stepNeeded(profile(), [m(['BRANCH_OWNER'])])).toBe(true);
    expect(stepNeeded(profile(), [m(['LIBRARIAN', 'HR_ADMIN'])])).toBe(false);
    expect(stepNeeded(profile(), [m(['BRANCH_OWNER'], 'REVOKED')])).toBe(false);
    expect(stepNeeded(profile(), [m([], 'ACTIVE', ['role_1'])])).toBe(false);
    expect(stepNeeded(profile({ platformRoles: ['SUPER_ADMIN'], status: 'DISABLED' }), [m(['BRANCH_OWNER'])])).toBe(false);
    expect(neededFields(['LIBRARIAN', 'BRANCH_OWNER'])).toEqual({ 'secondStep.needed': true, 'secondStep.roles': STEP_ROLES_KEY });
    expect(neededFields(['LIBRARIAN'])).toEqual({});
  });
});

describe('the claims', () => {
  it('carry s2 and the sign-ins that passed (the last few) only for those who must pass it', () => {
    const done = [1, 2, 3, 4, 5, 6];
    expect(buildClaims(1, profile({ secondStep: { done } }), [m(['BRANCH_OWNER'])])).toMatchObject({ s2: true, s2at: done.slice(-KEEP_SIGN_INS) });
    expect(buildClaims(1, profile({ platformRoles: ['SUPER_ADMIN'] }), [])).toMatchObject({ sa: true, s2: true, s2at: [] });
    const librarian = buildClaims(1, profile({ secondStep: { done } }), [m(['LIBRARIAN'])]);
    expect(librarian).not.toHaveProperty('s2');
    expect(librarian).not.toHaveProperty('s2at');
    expect(buildClaims(1, profile({ platformRoles: ['SUPER_ADMIN'], status: 'DISABLED' }), [])).toEqual({ v: 1, sa: false, o: {} });
  });
});

describe('a sign-in', () => {
  it('is named by its token’s auth_time; one that passed is kept with the last few others', () => {
    expect(authTimeOf({ auth_time: 1_800_000_000 })).toBe(1_800_000_000);
    for (const bad of [undefined, 0, -5, 1.5, '1800000000', null]) expect(authTimeOf({ auth_time: bad })).toBeNull();
    expect(authTimeOf(undefined)).toBeNull();
    expect(stepDone(profile({ secondStep: { done: [7] } }), 7)).toBe(true);
    expect(stepDone(profile({ secondStep: { done: [7] } }), 8)).toBe(false);
    expect(stepDone(profile({ secondStep: { done: [7] } }), null)).toBe(false);
    expect(passedSignIns(null, 9)).toEqual([9]);
    expect(passedSignIns(profile({ secondStep: { done: [1, 2] } }), 2)).toEqual([1, 2]);
    expect(passedSignIns(profile({ secondStep: { done: [1, 2, 3, 4, 5] } }), 6)).toEqual([2, 3, 4, 5, 6]);
  });
});

describe('every action but the step’s own', () => {
  const owned = { o: { org: { r: [ROLES.BRANCH_OWNER.code], b: ['*'], p: '' } } };

  it('refuses a sign-in that hasn’t passed, by the profile’s answer, else by the token’s roles', async () => {
    const token = { auth_time: 50 };
    expect(await refusal(requireSecondStep('u', null, token))).toBe('let in');
    expect(await refusal(requireSecondStep('u', profile({ secondStep: { needed: true, roles: STEP_ROLES_KEY } }), token))).toBe('SECOND_STEP_REQUIRED');
    expect(await refusal(requireSecondStep('u', profile({ secondStep: { needed: true, roles: STEP_ROLES_KEY, done: [50] } }), token))).toBe('let in');
    // The profile's answer wins over the token, which may be older than a role taken away.
    expect(await refusal(requireSecondStep('u', profile({ secondStep: { needed: false, roles: STEP_ROLES_KEY } }), { ...token, ...owned }))).toBe('let in');
    // No answer, or one worked out for another list of roles: the token's roles decide.
    expect(await refusal(requireSecondStep('u', profile({ secondStep: { needed: false, roles: 'ANOTHER_LIST' } }), { ...token, ...owned }))).toBe('SECOND_STEP_REQUIRED');
    expect(await refusal(requireSecondStep('u', profile(), { ...token, sa: true }))).toBe('SECOND_STEP_REQUIRED');
    expect(await refusal(requireSecondStep('u', profile({ platformRoles: ['SUPER_ADMIN'] }), token))).toBe('SECOND_STEP_REQUIRED');
    expect(await refusal(requireSecondStep('u', profile(), { ...token, o: { org: { r: [ROLES.LIBRARIAN.code], b: ['*'], p: '' } } }))).toBe('let in');
  });

  it('always counts the profile’s own platform roles, whatever its stored answer says', async () => {
    // A Super Admin added to the profile by hand keeps `needed: false` from their last claims sync, and a token
    // without `sa`; the server makes them a Super Admin from the profile alone, so the profile asks for the step too.
    const addedByHand = profile({ platformRoles: ['SUPER_ADMIN'], secondStep: { needed: false, roles: STEP_ROLES_KEY } });
    expect(await refusal(requireSecondStep('u', addedByHand, { auth_time: 50, sa: false }))).toBe('SECOND_STEP_REQUIRED');
    expect(await refusal(requireSecondStep('u', { ...addedByHand, secondStep: { ...addedByHand.secondStep, done: [50] } }, { auth_time: 50 }))).toBe('let in');
    expect(await stepNeededFor('u', addedByHand)).toBe(true);
  });
});
