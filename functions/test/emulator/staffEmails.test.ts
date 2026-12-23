import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { syncStaleClaims } from '../../src/core/claims.js';
import { auth, db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import { clearNotifySettingsCache } from '../../src/core/notifySettings.js';
import { employeesCol, newEmployee } from '../../src/hr/model.js';
import { logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import { clearSwitchboardCache } from '../../src/messaging/whatsapp.js';
import * as branches from '../../src/organization/branches.js';
import * as invites from '../../src/organization/invites.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { parseDomain, parseMap } from '../../src/tools/staffEmailArgs.js';
import { moveStaffEmails, type StaffEmailOptions } from '../../src/tools/staffEmails.js';
import { address, call, contact, createUser, expectDetailsApart, resetEmulators, type TestUser } from './helpers.js';

// The one-off move of staff from storiesforall.in to storymaze.in (D92, tools/staffEmails.ts): each account keeps its
// uid, roles and employee record; the copies of its address move first and the sign-in last, so a run cut off half-way
// is finished by the next. Synthetic data only.

const FROM = 'storiesforall.in';
const TO = 'storymaze.in';
const OPERATOR = 'owner@stories.test';

let sa: TestUser, asha: TestUser, ravi: TestUser;
let org: string, central: string;

const run = (extra: Partial<StaffEmailOptions> = {}) => moveStaffEmails({ from: FROM, to: TO, apply: false, operator: OPERATOR, runId: 'run-1', ...extra });
const apply = (extra: Partial<StaffEmailOptions> = {}) => run({ apply: true, ...extra });
const employeeOf = async (uid: string) => (await employeesCol(org).where('uid', '==', uid).get()).docs[0];
const platformEntries = async (action: string, uid: string) => (await db.collection('platformAuditLogs').where('action', '==', action).where('entityId', '==', uid).get()).docs.map((d) => d.data());
const inviteLata = () => call<{ inviteId: string }>(invites.create, sa, { orgId: org, name: 'Lata Iyer', email: `lata@${FROM}`, roles: ['LIBRARIAN'], branchIds: [central] });

/** Everything the move may touch: the accounts and every copy of an address, to compare before and after. */
async function everything() {
  const accounts = (await auth.listUsers()).users.map((u) => [u.uid, u.email, u.emailVerified, u.providerData.map((p) => p.providerId).sort()]).sort();
  const docs = async (path: string) => (await db.collection(path).get()).docs.map((d) => [d.id, d.data()]);
  const users = await Promise.all([sa, asha, ravi].map(async (u) => [(await db.doc(`users/${u.uid}`).get()).data(), await docs(`users/${u.uid}/memberships`)]));
  return JSON.stringify([
    accounts,
    users,
    await docs(`orgs/${org}/employees`),
    await docs(`orgs/${org}/members`),
    await docs('invites'),
    await docs('inviteIndex'),
    await docs('siteContent'),
    await docs('platformAuditLogs'),
    await docs(`orgs/${org}/auditLogs`),
  ]);
}

beforeEach(async () => {
  await resetEmulators();
  clearNotifySettingsCache();
  clearSwitchboardCache();
  forgetModules();
  logOnlyEmail.reset();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  asha = await createUser(`asha@${FROM}`);
  ravi = await createUser(`ravi@${FROM}`);
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: asha.email, roles: ['BRANCH_OWNER'], branchIds: [central] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: ravi.email, roles: ['LIBRARIAN'], branchIds: [central] });
  await call(emailSettings.saveSettings, sa, { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-send-mail-token-123' });
  await call(modules.set, sa, { orgId: org, branchId: null, states: { email: 'ON' } });
  // Asha signs in with Zoho Mail too; she gets the website inbox's alerts, as does the Super Admin.
  await auth.updateUser(asha.uid, { providerToLink: { providerId: 'oidc.zoho', uid: 'zoho-asha', email: asha.email } });
  await db.doc('siteContent/connections').set({
    kind: 'connections',
    alerts: [
      { email: asha.email, uid: asha.uid, orgId: org },
      { email: sa.email, uid: sa.uid, orgId: org },
    ],
    alertBranchManagers: true,
  });
  // A library member with an old-domain address: theirs, never changed.
  await db.doc(`orgs/${org}/members/m1`).set({ fullName: 'Meera', email: `Meera@${FROM}`, emailLower: `meera@${FROM}` });
});
afterEach(() => vi.restoreAllMocks());

describe('addresses', () => {
  it('takes domains and --map entries only as they should be', () => {
    expect(parseDomain('@StoryMaze.in ')).toBe(TO);
    expect(parseDomain('not a domain')).toBeNull();
    expect(parseDomain('a@storymaze.in')).toBeNull();
    const { map, errors } = parseMap([`Ravi@${FROM}=Ravi.Kumar@${TO}`, `ravi@${FROM}=rk@${TO}`, `x@gmail.com=x@${TO}`, `y@${FROM}=y@gmail.com`, 'nonsense', `z@${FROM}=`], FROM, TO);
    expect([...map]).toEqual([[`ravi@${FROM}`, `ravi.kumar@${TO}`]]);
    expect(errors).toEqual([
      `--map ravi@${FROM}=rk@${TO}: ravi@${FROM} is given twice.`,
      `--map x@gmail.com=x@${TO}: x@gmail.com is not an @${FROM} address.`,
      `--map y@${FROM}=y@gmail.com: y@gmail.com is not an @${TO} address.`,
      `--map nonsense: give it as old@${FROM}=new@${TO}.`,
      `--map z@${FROM}=: give it as old@${FROM}=new@${TO}.`,
    ]);
  });
});

describe('moving staff to the new domain', () => {
  it('a dry run writes nothing and says what would change', async () => {
    const { inviteId } = await inviteLata();
    const before = await everything();
    const lines: string[] = [];
    const r = await run({ log: (l) => lines.push(l) });
    expect(await everything()).toBe(before);
    const ashaEmployee = (await employeeOf(asha.uid)).ref.path;
    expect(r).toMatchObject({ accounts: 2, skipped: [], failed: [], invitesSkipped: [], employeesLeft: [], members: [`orgs/${org}/members/m1 meera@${FROM}`], unusedMap: [] });
    expect(r.moved.find((m) => m.uid === asha.uid)).toEqual({
      uid: asha.uid,
      from: `asha@${FROM}`,
      to: `asha@${TO}`,
      signInDone: false,
      profile: true,
      memberships: 1,
      employees: [ashaEmployee],
      alerts: 1,
      unlinkZoho: true,
      onlyZoho: false,
    });
    expect(r.moved.find((m) => m.uid === ravi.uid)).toMatchObject({ to: `ravi@${TO}`, alerts: 0, unlinkZoho: false });
    expect(r.invites).toEqual([{ inviteId, orgId: org, orgName: 'Stories Corporate', from: `lata@${FROM}`, to: `lata@${TO}`, employee: null }]);
    expect(lines).toContain(
      `asha@${FROM} → asha@${TO} (uid ${asha.uid}): would change profile, 1 memberships, 1 employee records, 1 website alerts, then the sign-in email, and unlink the old Zoho Mail sign-in`,
    );
  });

  it('moves the sign-in and every copy of the address, unlinks the old Zoho sign-in, refreshes sessions and records it; a second run changes nothing', async () => {
    const claimsVersion = (await db.doc(`users/${asha.uid}`).get()).get('claimsVersion') as number;
    const r = await apply({ pageSize: 1 });
    expect(r).toMatchObject({ accounts: 2, skipped: [], failed: [] });
    expect(r.moved.map((m) => m.to).sort()).toEqual([`asha@${TO}`, `ravi@${TO}`]);

    // The account: same uid, new address, verified, Zoho unlinked (the new mailbox links at the next sign-in).
    const account = await auth.getUser(asha.uid);
    expect([account.email, account.emailVerified, account.providerData.map((p) => p.providerId)]).toEqual([`asha@${TO}`, true, ['password']]);
    expect((await auth.getUserByEmail(`asha@${TO}`)).uid).toBe(asha.uid);
    // A: the profile (where staff emails and the second-step code go), with claimsVersion moved so open sessions refresh.
    const profile = await db.doc(`users/${asha.uid}`).get();
    expect(profile.get('email')).toBe(`asha@${TO}`);
    expect(profile.get('claimsVersion')).toBeGreaterThan(claimsVersion);
    expect((await auth.getUser(asha.uid)).customClaims).toMatchObject({ v: profile.get('claimsVersion') });
    // B, C, E: membership, linked employee record, website alerts (the Super Admin's untouched). Roles stay.
    const membership = (await db.doc(`users/${asha.uid}/memberships/${org}`).get()).data()!;
    expect(membership).toMatchObject({ email: `asha@${TO}`, roles: ['BRANCH_OWNER'], branchIds: [central], status: 'ACTIVE' });
    expect((await employeeOf(asha.uid)).data()).toMatchObject({ email: `asha@${TO}`, emailLower: `asha@${TO}`, uid: asha.uid });
    expect((await db.doc('siteContent/connections').get()).get('alerts')).toEqual([
      { email: `asha@${TO}`, uid: asha.uid, orgId: org },
      { email: sa.email, uid: sa.uid, orgId: org },
    ]);
    // The library member is listed, not changed.
    expect(r.members).toEqual([`orgs/${org}/members/m1 meera@${FROM}`]);
    expect((await db.doc(`orgs/${org}/members/m1`).get()).get('emailLower')).toBe(`meera@${FROM}`);

    // The claims, marked stale before the sign-in moved, are settled by the sync.
    expect(profile.get('claimsStale')).toBe(false);

    // Recorded: in the platform log (with who ran it), the copies and then the sign-in, and, details apart, in the organization's.
    expect(await platformEntries('user.emailCopiesMoved', asha.uid)).toEqual([
      expect.objectContaining({
        actorUid: 'tools/staffEmails',
        actorEmail: OPERATOR,
        requestId: 'run-1',
        before: { email: `asha@${FROM}` },
        after: { email: `asha@${TO}`, profile: true, memberships: [org], employees: [(await employeeOf(asha.uid)).ref.path], alerts: 1 },
      }),
    ]);
    expect(await platformEntries('user.emailMoved', asha.uid)).toEqual([
      expect.objectContaining({
        actorUid: 'tools/staffEmails',
        actorEmail: OPERATOR,
        requestId: 'run-1',
        before: { email: `asha@${FROM}` },
        after: { email: `asha@${TO}`, emailVerified: true, unlinkZoho: true },
      }),
    ]);
    const details = await expectDetailsApart(org, 'staff.emailMoved', 'staff.view');
    expect(details.map((d) => (d.after as { email: string }).email).sort()).toEqual([`asha@${TO}`, `ravi@${TO}`]);

    // Nothing left on the old domain: a second run is a no-op.
    const before = await everything();
    expect(await apply()).toMatchObject({ accounts: 0, moved: [], invites: [], skipped: [], failed: [] });
    expect(await everything()).toBe(before);
  });

  it('gives someone whose new mailbox has another name the address given with --map', async () => {
    const { map } = parseMap([`ravi@${FROM}=ravi.kumar@${TO}`, `nobody@${FROM}=nobody@${TO}`], FROM, TO);
    const r = await apply({ map });
    expect(r.moved.find((m) => m.uid === ravi.uid)?.to).toBe(`ravi.kumar@${TO}`);
    expect(r.unusedMap).toEqual([`nobody@${FROM}`]);
    expect((await auth.getUser(ravi.uid)).email).toBe(`ravi.kumar@${TO}`);
    expect((await db.doc(`users/${ravi.uid}/memberships/${org}`).get()).get('email')).toBe(`ravi.kumar@${TO}`);
  });

  it('leaves an account whose new address is someone else’s, and two that would get the same address', async () => {
    // Asha signed in with her new mailbox before the move: a second account, with no roles.
    const stray = await auth.createUser({ email: `asha@${TO}`, password: 'password123' });
    const { map } = parseMap([`ravi@${FROM}=sam@${TO}`], FROM, TO);
    const sam = await createUser(`sam@${FROM}`);
    const before = await everything();
    const r = await apply({ map });
    expect(r.moved).toEqual([]);
    expect(r.skipped).toEqual([
      expect.objectContaining({ email: `asha@${FROM}`, to: `asha@${TO}`, why: expect.stringContaining(`already belongs to another account (uid ${stray.uid})`) }),
      expect.objectContaining({ email: `ravi@${FROM}`, to: `sam@${TO}`, why: `sam@${FROM} would get the same address (give one of them another with --map)` }),
      expect.objectContaining({ email: `sam@${FROM}`, to: `sam@${TO}`, why: `ravi@${FROM} would get the same address (give one of them another with --map)` }),
    ]);
    expect((await auth.getUser(asha.uid)).email).toBe(`asha@${FROM}`);
    expect((await auth.getUser(sam.uid)).email).toBe(`sam@${FROM}`);
    // Their records with the old address are listed, as no sign-in of theirs moved.
    expect(r.employeesLeft).toEqual([(await employeeOf(asha.uid)).ref.path, (await employeeOf(ravi.uid)).ref.path].sort());
    expect(await everything()).toBe(before);
  });

  it('moves a waiting invitation with its index entry, so Resend reaches the new mailbox and the link works there', async () => {
    const { inviteId } = await inviteLata();
    // An invitation made with a joining: its employee record, not yet linked to an account, moves with it.
    const drafted = employeesCol(org).doc();
    await drafted.set(newEmployee({ orgId: org, code: 'E-900', fullName: 'Nila', status: 'ACTIVE', source: 'HIRING', email: `nila@${FROM}` }));
    const joining = (await call<{ inviteId: string }>(invites.create, sa, { orgId: org, name: 'Nila', email: `nila@${FROM}`, roles: ['LIBRARIAN'], branchIds: [central] })).inviteId;
    await db.doc(`invites/${joining}`).update({ source: 'HIRING', employeeId: drafted.id });
    // A record with an old address that nothing here moves is listed.
    const unlinked = employeesCol(org).doc();
    await unlinked.set(newEmployee({ orgId: org, code: 'E-901', fullName: 'Old draft', status: 'ACTIVE', source: 'HR', email: `draft@${FROM}` }));

    const r = await apply();
    expect(r.invites).toHaveLength(2);
    expect(r.invites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ inviteId, from: `lata@${FROM}`, to: `lata@${TO}`, employee: null }),
        expect.objectContaining({ inviteId: joining, from: `nila@${FROM}`, to: `nila@${TO}`, employee: drafted.path }),
      ]),
    );
    expect(r.employeesLeft).toEqual([unlinked.path]);
    expect((await db.doc(`invites/${inviteId}`).get()).get('email')).toBe(`lata@${TO}`);
    expect((await invites.pendingRef(org, `lata@${FROM}`).get()).exists).toBe(false);
    expect((await invites.pendingRef(org, `lata@${TO}`).get()).get('inviteId')).toBe(inviteId);
    expect((await drafted.get()).data()).toMatchObject({ email: `nila@${TO}`, emailLower: `nila@${TO}`, uid: null });
    await expectDetailsApart(org, 'invite.emailMoved', 'staff.view');

    // Resend sends a new link to the new mailbox; Lata, signed in there, accepts it.
    await call(invites.resend, sa, { inviteId });
    const email = logOnlyEmail.sent.filter((m) => m.to === `lata@${TO}`).at(-1)!;
    const url = new URL(/https:\/\/\S+\/invite\?\S+/.exec(email.text)![0]);
    const lata = await createUser(`lata@${TO}`);
    await call(invites.accept, lata, { inviteId, token: url.searchParams.get('t')! });
    expect((await db.doc(`users/${lata.uid}/memberships/${org}`).get()).get('roles')).toEqual(['LIBRARIAN']);
    // Nila's invitation links her joining record when accepted (found by the moved email), no second record.
    const nila = await createUser(`nila@${TO}`);
    await call(invites.resend, sa, { inviteId: joining });
    const nilaUrl = new URL(/https:\/\/\S+\/invite\?\S+/.exec(logOnlyEmail.sent.filter((m) => m.to === `nila@${TO}`).at(-1)!.text)![0]);
    await call(invites.accept, nila, { inviteId: joining, token: nilaUrl.searchParams.get('t')! });
    expect((await drafted.get()).get('uid')).toBe(nila.uid);
    expect((await employeesCol(org).where('emailLower', '==', `nila@${TO}`).get()).size).toBe(1);
  });

  it('leaves a waiting invitation when one for the new address is already waiting there', async () => {
    const { inviteId } = await inviteLata();
    const other = (await call<{ inviteId: string }>(invites.create, sa, { orgId: org, name: 'Lata Iyer', email: `lata@${TO}`, roles: ['LIBRARIAN'], branchIds: [central] })).inviteId;
    const r = await apply();
    expect(r.invites).toEqual([]);
    expect(r.invitesSkipped).toEqual([{ inviteId, email: `lata@${FROM}`, to: `lata@${TO}`, why: `an invitation for lata@${TO} is already waiting there (cancel one of them)` }]);
    expect((await db.doc(`invites/${inviteId}`).get()).get('email')).toBe(`lata@${FROM}`);
    expect((await invites.pendingRef(org, `lata@${FROM}`).get()).get('inviteId')).toBe(inviteId);
    expect((await invites.pendingRef(org, `lata@${TO}`).get()).get('inviteId')).toBe(other);
  });

  it('a run stopped after the copies and before the sign-in is finished by the next', async () => {
    const real = auth.updateUser.bind(auth);
    vi.spyOn(auth, 'updateUser').mockImplementation(async (uid, props) => {
      if (uid === asha.uid) throw new Error('network went away');
      return real(uid, props);
    });
    const first = await apply();
    expect(first.failed).toEqual([{ email: `asha@${FROM}`, why: 'network went away' }]);
    // Her copies moved, her sign-in did not: she still signs in with the old address, and still has her roles.
    expect((await db.doc(`users/${asha.uid}`).get()).get('email')).toBe(`asha@${TO}`);
    expect((await auth.getUser(asha.uid)).email).toBe(`asha@${FROM}`);
    // Recorded as it is: the copies moved, the sign-in not (no "moved" entry for a sign-in that did not move).
    expect(await platformEntries('user.emailCopiesMoved', asha.uid)).toHaveLength(1);
    expect(await platformEntries('user.emailMoved', asha.uid)).toEqual([]);
    // A run that fails again at the sign-in writes nothing more: its copies have nothing left to move.
    expect((await apply()).failed).toEqual([{ email: `asha@${FROM}`, why: 'network went away' }]);
    expect(await platformEntries('user.emailCopiesMoved', asha.uid)).toHaveLength(1);
    expect(await platformEntries('user.emailMoved', asha.uid)).toEqual([]);
    vi.restoreAllMocks();

    const second = await apply();
    expect(second).toMatchObject({ accounts: 1, failed: [], afterSteps: [] });
    expect(second.moved).toEqual([expect.objectContaining({ uid: asha.uid, profile: false, memberships: 0, employees: [], alerts: 0, unlinkZoho: true })]);
    expect((await auth.getUser(asha.uid)).email).toBe(`asha@${TO}`);
    expect((await auth.getUser(asha.uid)).providerData.map((p) => p.providerId)).toEqual(['password']);
    expect(await platformEntries('user.emailCopiesMoved', asha.uid)).toHaveLength(1);
    expect(await platformEntries('user.emailMoved', asha.uid)).toEqual([expect.objectContaining({ requestId: 'run-1', after: { email: `asha@${TO}`, emailVerified: true, unlinkZoho: true } })]);
    const before = await everything();
    expect(await apply()).toMatchObject({ accounts: 0, moved: [] });
    expect(await everything()).toBe(before);
  });

  it('says who signed in only with Zoho Mail', async () => {
    const zohoOnly = await auth.createUser({ email: `zed@${FROM}`, emailVerified: true });
    await auth.updateUser(zohoOnly.uid, { providerToLink: { providerId: 'oidc.zoho', uid: 'zoho-zed', email: `zed@${FROM}` } });
    const r = await apply();
    // Never signed in to StoryMaze (no profile): moved all the same, with nothing to refresh.
    expect(r.moved.find((m) => m.uid === zohoOnly.uid)).toMatchObject({ to: `zed@${TO}`, profile: false, unlinkZoho: true, onlyZoho: true });
    expect((await db.doc(`users/${zohoOnly.uid}`).get()).exists).toBe(false);
    expect((await auth.getUser(zohoOnly.uid)).providerData).toEqual([]);
  });
  it('keeps a waiting invitation with its account when that account is left as it is or fails', async () => {
    // Asha and Ravi are also invited to a second organization.
    const org2 = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Riverside', type: 'CORPORATE' })).orgId;
    const east = (await call<{ branchId: string }>(branches.create, sa, { orgId: org2, code: 'EST', name: 'East', address, contact })).branchId;
    await call(modules.set, sa, { orgId: org2, branchId: null, states: { email: 'ON' } });
    const invite = async (who: TestUser) =>
      (await call<{ inviteId: string }>(invites.create, sa, { orgId: org2, name: who.email, email: who.email, roles: ['LIBRARIAN'], branchIds: [east] })).inviteId;
    const ashaInvite = await invite(asha);
    const raviInvite = await invite(ravi);
    // Asha signed in with her new mailbox too early (a stray account, which the owner is told to delete); Ravi's sign-in fails to move.
    const stray = await auth.createUser({ email: `asha@${TO}`, password: 'password123' });
    const real = auth.updateUser.bind(auth);
    vi.spyOn(auth, 'updateUser').mockImplementation(async (uid, props) => {
      if (uid === ravi.uid) throw new Error('network went away');
      return real(uid, props);
    });

    const r = await apply();
    expect(r.skipped.map((s) => s.email)).toEqual([`asha@${FROM}`]);
    expect(r.failed.map((f) => f.email)).toEqual([`ravi@${FROM}`]);
    expect(r.invites).toEqual([]);
    expect(r.invitesSkipped).toHaveLength(2);
    expect(r.invitesSkipped).toEqual(
      expect.arrayContaining([
        {
          inviteId: ashaInvite,
          email: `asha@${FROM}`,
          to: `asha@${TO}`,
          why: `the sign-in account on asha@${FROM} is left as it is (see above): the invitation moves with it once that is sorted out`,
        },
        {
          inviteId: raviInvite,
          email: `ravi@${FROM}`,
          to: `ravi@${TO}`,
          why: `the sign-in account on ravi@${FROM} is left as it is (see above): the invitation moves with it once that is sorted out`,
        },
      ]),
    );
    for (const [inviteId, who] of [
      [ashaInvite, asha],
      [raviInvite, ravi],
    ] as const) {
      expect((await db.doc(`invites/${inviteId}`).get()).get('email')).toBe(who.email);
      expect((await invites.pendingRef(org2, who.email).get()).get('inviteId')).toBe(inviteId);
    }
    expect((await auth.getUser(stray.uid)).email).toBe(`asha@${TO}`);

    // Once the stray is deleted and the sign-in goes through, both move with their accounts.
    vi.restoreAllMocks();
    await auth.deleteUser(stray.uid);
    const next = await apply();
    expect(next).toMatchObject({ skipped: [], failed: [], invitesSkipped: [] });
    expect(next.invites.map((i) => i.inviteId).sort()).toEqual([ashaInvite, raviInvite].sort());
  });

  it('does not move an invitation to an address another account moves to, or that belongs to another account', async () => {
    const { inviteId } = await inviteLata();
    // Given Ravi's new address by mistake: Ravi's account moves there.
    expect((await run({ map: parseMap([`lata@${FROM}=ravi@${TO}`], FROM, TO).map })).invitesSkipped).toEqual([
      { inviteId, email: `lata@${FROM}`, to: `ravi@${TO}`, why: `ravi@${FROM} moves to ravi@${TO} (give this one another address with --map)` },
    ]);
    // Someone already on the new address while the old one has no account is the invitee, signed in there early: it moves.
    await auth.createUser({ email: `lata@${TO}`, password: 'password123' });
    expect((await run()).invites.map((i) => i.inviteId)).toEqual([inviteId]);
  });

  it('a failed check of the new address leaves the account and its invitation as they are, to run again', async () => {
    const real = auth.getUserByEmail.bind(auth);
    vi.spyOn(auth, 'getUserByEmail').mockImplementation(async (email) => {
      if (email === `asha@${TO}`) throw Object.assign(new Error('quota exceeded'), { code: 'auth/quota-exceeded' });
      return real(email);
    });
    const r = await apply();
    expect(r.failed).toEqual([{ email: `asha@${FROM}`, why: `could not check whether asha@${TO} is free: quota exceeded` }]);
    expect(r.moved.map((m) => m.uid)).toEqual([ravi.uid]);
    // Nothing of Asha's moved: not her copies (which a sign-in refused later would have left on the new address), not her sign-in.
    expect((await db.doc(`users/${asha.uid}`).get()).get('email')).toBe(`asha@${FROM}`);
    expect((await db.doc(`users/${asha.uid}/memberships/${org}`).get()).get('email')).toBe(`asha@${FROM}`);
    expect((await auth.getUser(asha.uid)).email).toBe(`asha@${FROM}`);
    expect(await platformEntries('user.emailCopiesMoved', asha.uid)).toEqual([]);
  });

  it('a claims sync that fails after the sign-in moved is reported as such and finished by the maintenance job', async () => {
    const real = auth.setCustomUserClaims.bind(auth);
    vi.spyOn(auth, 'setCustomUserClaims').mockImplementation(async (uid, claims) => {
      if (uid === asha.uid) throw new Error('claims service unavailable');
      return real(uid, claims);
    });
    const r = await apply();
    expect(r.failed).toEqual([]);
    expect(r.moved.map((m) => m.uid).sort()).toEqual([asha.uid, ravi.uid].sort());
    expect(r.afterSteps).toEqual([{ email: `asha@${TO}`, why: 'open sessions were not told to refresh (claims service unavailable): the maintenance job does it within 15 minutes' }]);
    expect((await auth.getUser(asha.uid)).email).toBe(`asha@${TO}`);
    expect((await db.doc(`users/${asha.uid}`).get()).get('claimsStale')).toBe(true);
    vi.restoreAllMocks();

    // No later run finds her (her sign-in is no longer on the old domain); the maintenance job's sync finishes it.
    expect(await apply()).toMatchObject({ accounts: 0, moved: [] });
    await syncStaleClaims();
    const profile = await db.doc(`users/${asha.uid}`).get();
    expect(profile.get('claimsStale')).toBe(false);
    expect((await auth.getUser(asha.uid)).customClaims).toMatchObject({ v: profile.get('claimsVersion') });
  });

  it('moves the copies of an account whose sign-in was already given its new address by hand, and lists one given another', async () => {
    await auth.updateUser(ravi.uid, { email: `ravi@${TO}` });
    const sam = await createUser(`sam@${FROM}`);
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: sam.email, roles: ['LIBRARIAN'], branchIds: [central] });
    await auth.updateUser(sam.uid, { email: 'sam@elsewhere.test' });
    const samBefore = JSON.stringify([(await db.doc(`users/${sam.uid}/memberships/${org}`).get()).data(), (await employeeOf(sam.uid)).data()]);

    const r = await apply();
    expect(r.moved.find((m) => m.uid === ravi.uid)).toMatchObject({ from: `ravi@${FROM}`, to: `ravi@${TO}`, signInDone: true, profile: true, memberships: 1, unlinkZoho: false });
    expect((await db.doc(`users/${ravi.uid}/memberships/${org}`).get()).get('email')).toBe(`ravi@${TO}`);
    expect((await employeeOf(ravi.uid)).data()).toMatchObject({ email: `ravi@${TO}`, emailLower: `ravi@${TO}` });
    // The copies are recorded; the sign-in, which this did not change, is not.
    expect(await platformEntries('user.emailCopiesMoved', ravi.uid)).toHaveLength(1);
    expect(await platformEntries('user.emailMoved', ravi.uid)).toEqual([]);
    expect(r.copiesLeft).toEqual([{ uid: sam.uid, signIn: 'sam@elsewhere.test', copy: `sam@${FROM}` }]);
    expect(JSON.stringify([(await db.doc(`users/${sam.uid}/memberships/${org}`).get()).data(), (await employeeOf(sam.uid)).data()])).toBe(samBefore);
    expect(r.employeesLeft).toEqual([(await employeeOf(sam.uid)).ref.path]);
  });

  it('leaves an account when another employee record in its organization already has the new address', async () => {
    const other = employeesCol(org).doc();
    await other.set(newEmployee({ orgId: org, code: 'E-902', fullName: 'Asha (new record)', status: 'ACTIVE', source: 'HR', email: `asha@${TO}` }));
    const ashaBefore = JSON.stringify([(await db.doc(`users/${asha.uid}`).get()).data(), (await employeeOf(asha.uid)).data(), (await auth.getUser(asha.uid)).email]);
    const r = await apply();
    expect(r.skipped).toEqual([{ email: `asha@${FROM}`, to: `asha@${TO}`, why: `another employee record already has asha@${TO} (${other.path})` }]);
    expect(r.moved.map((m) => m.uid)).toEqual([ravi.uid]);
    expect(JSON.stringify([(await db.doc(`users/${asha.uid}`).get()).data(), (await employeeOf(asha.uid)).data(), (await auth.getUser(asha.uid)).email])).toBe(ashaBefore);
    expect(await platformEntries('user.emailCopiesMoved', asha.uid)).toEqual([]);
  });

  it('moves a waiting invitation to a new franchise owner, recorded in the platform log', async () => {
    const { inviteId } = await call<{ inviteId: string }>(invites.createOwner, sa, { orgName: 'Lakeside', name: 'Owen', email: `owen@${FROM}` });
    const r = await apply();
    expect(r.invites).toEqual([{ inviteId, orgId: null, orgName: 'Lakeside', from: `owen@${FROM}`, to: `owen@${TO}`, employee: null }]);
    expect((await db.doc(`invites/${inviteId}`).get()).get('email')).toBe(`owen@${TO}`);
    expect((await invites.pendingRef(invites.OWNERS, `owen@${FROM}`).get()).exists).toBe(false);
    expect((await invites.pendingRef(invites.OWNERS, `owen@${TO}`).get()).get('inviteId')).toBe(inviteId);
    expect(await platformEntries('invite.emailMoved', inviteId)).toEqual([
      expect.objectContaining({ actorEmail: OPERATOR, before: { email: `owen@${FROM}` }, after: { email: `owen@${TO}`, employee: null } }),
    ]);
  });

  it('moves stored copies of the address whatever their case', async () => {
    await db.doc(`users/${asha.uid}`).update({ email: `Asha@StoriesForAll.in` });
    await db.doc(`users/${asha.uid}/memberships/${org}`).update({ email: `ASHA@storiesforall.in` });
    await (await employeeOf(asha.uid)).ref.update({ email: `Asha@StoriesForAll.in`, emailLower: `asha@${FROM}` });
    await db.doc('siteContent/connections').update({ alerts: [{ email: `Asha@StoriesForAll.IN`, uid: asha.uid, orgId: org }] });
    const r = await apply();
    expect(r.moved.find((m) => m.uid === asha.uid)).toMatchObject({ profile: true, memberships: 1, alerts: 1 });
    expect((await db.doc(`users/${asha.uid}`).get()).get('email')).toBe(`asha@${TO}`);
    expect((await db.doc(`users/${asha.uid}/memberships/${org}`).get()).get('email')).toBe(`asha@${TO}`);
    expect((await employeeOf(asha.uid)).data()).toMatchObject({ email: `asha@${TO}`, emailLower: `asha@${TO}` });
    expect((await db.doc('siteContent/connections').get()).get('alerts')).toEqual([{ email: `asha@${TO}`, uid: asha.uid, orgId: org }]);
  });
});
