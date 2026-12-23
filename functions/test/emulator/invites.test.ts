import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import { clearNotifySettingsCache } from '../../src/core/notifySettings.js';
import { EmailError, logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as notifications from '../../src/messaging/notifications.js';
import { clearSwitchboardCache } from '../../src/messaging/whatsapp.js';
import * as branches from '../../src/organization/branches.js';
import * as invites from '../../src/organization/invites.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Inviting staff and franchise owners by email (docs/RBAC.md §4.3, docs/DECISIONS.md D71): the email carries a link
 * that works once, for 7 days; the invitee accepts signed in with the address it was sent to. The emulators send no
 * email: the log-only provider keeps each one, and the link is read from it. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, branchOwner: TestUser, lib: TestUser;
let org: string, central: string, north: string;

const NEW = 'lata@stories.test';

const setUpEmail = () => call(emailSettings.saveSettings, sa, { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-send-mail-token-123' });
const invite = (by: TestUser, extra: Record<string, unknown> = {}, requestId?: string) =>
  call<{ inviteId: string; linkNo: number }>(invites.create, by, { orgId: org, name: 'Lata Iyer', email: NEW, roles: ['LIBRARIAN'], branchIds: [central], ...extra }, requestId);
/** The invitation link in the last email sent to `to`. */
function linkSentTo(to: string) {
  const email = logOnlyEmail.sent.filter((m) => m.to === to).at(-1);
  expect(email, `no email to ${to}`).toBeTruthy();
  const url = new URL(/https:\/\/\S+\/invite\?\S+/.exec(email!.text)![0]);
  return { inviteId: url.searchParams.get('i')!, token: url.searchParams.get('t')! };
}
const accept = (by: TestUser, link: { inviteId: string; token: string }, requestId?: string) => call<{ uid: string; orgId: string; orgName: string }>(invites.accept, by, link, requestId);
const membershipOf = async (u: TestUser, orgId = org) => (await db.doc(`users/${u.uid}/memberships/${orgId}`).get()).data();
const inviteDoc = async (inviteId: string) => (await db.doc(`invites/${inviteId}`).get()).data()!;

beforeEach(async () => {
  await resetEmulators();
  clearNotifySettingsCache();
  clearSwitchboardCache();
  forgetModules();
  logOnlyEmail.reset();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, branchOwner, lib] = await Promise.all(['own', 'bo', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: branchOwner.email, roles: ['BRANCH_OWNER'], branchIds: [central] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
  await setUpEmail();
  await call(modules.set, sa, { orgId: org, branchId: null, states: { email: 'ON' } });
});

describe('inviting staff', () => {
  it('those who give roles invite at their own branches; a librarian may not, nor a branch owner at another branch', async () => {
    expect(await failure(invite(lib))).toBe('FORBIDDEN');
    expect(await failure(invite(branchOwner, { branchIds: [north] }))).toBe('FORBIDDEN');
    await expect(invite(branchOwner, { branchIds: [north] })).rejects.toThrow('You can only manage staff in your own branches.');
    expect(await failure(invite(branchOwner, { roles: ['BRANCH_OWNER'] }))).toBe('FORBIDDEN');
    expect(await failure(call(invites.list, lib, { orgId: org }, null))).toBe('FORBIDDEN');
    expect(await invite(branchOwner)).toMatchObject({ linkNo: 1 });
    // The organization's list shows it (without the link), to those who give roles.
    const { invites: shown } = await call<{ invites: Record<string, unknown>[] }>(invites.list, owner, { orgId: org }, null);
    expect(shown).toEqual([expect.objectContaining({ email: NEW, name: 'Lata Iyer', roles: ['LIBRARIAN'], branchIds: [central], status: 'PENDING', expired: false })]);
    expect(JSON.stringify(shown)).not.toContain('tokenHash');
  });

  it('sends the link by email; only its digest is kept; a replay sends nothing more; the audit keeps the details apart', async () => {
    const requestId = randomUUID();
    const first = await invite(owner, {}, requestId);
    expect(await invite(owner, {}, requestId)).toEqual(first);
    expect(logOnlyEmail.sent.length).toBe(1);
    const email = logOnlyEmail.sent[0];
    expect(email).toMatchObject({ to: NEW, fromName: 'Stories Corporate', subject: "You're invited to Stories Corporate on StoryMaze" });
    expect(email.text).toContain('Hello Lata Iyer');
    const link = linkSentTo(NEW);
    expect(link.inviteId).toBe(first.inviteId);
    const stored = await inviteDoc(first.inviteId);
    expect(stored).toMatchObject({ status: 'PENDING', kind: 'STAFF', orgId: org, sentLinkNo: 1, sendError: null });
    expect(JSON.stringify(stored)).not.toContain(link.token);
    expect(stored.expiresAt.toMillis()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    const [entry] = await expectDetailsApart(org, 'invite.create', 'staff.view');
    expect(entry.after).toMatchObject({ email: NEW, roles: ['LIBRARIAN'], branchIds: [central] });
  });

  it('refuses in plain words while email is not on, and a second invitation to the same address', async () => {
    await call(modules.set, sa, { orgId: org, branchId: null, states: { email: 'OFF' } });
    forgetModules();
    expect(await failure(invite(owner))).toBe('INVITE_EMAIL_OFF');
    await call(modules.set, sa, { orgId: org, branchId: null, states: { email: 'ON' } });
    forgetModules();
    // The organization switched the invitation email off.
    await call(notifications.set, owner, { orgId: org, branchId: null, events: { staff_invite: { email: false } } });
    clearNotifySettingsCache();
    expect(await failure(invite(owner))).toBe('INVITE_EMAIL_OFF');
    await call(notifications.set, owner, { orgId: org, branchId: null, events: { staff_invite: { email: true } } });
    clearNotifySettingsCache();
    // Email not set up for StoryMaze at all.
    await call(emailSettings.saveSettings, sa, { enabled: false, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: '' });
    await expect(invite(owner)).rejects.toThrow(/email/i);
    expect(await failure(invite(owner))).toBe('INVITE_EMAIL_OFF');
    await setUpEmail();
    expect(logOnlyEmail.sent.length).toBe(0);

    await invite(owner);
    expect(await failure(invite(owner))).toBe('INVITE_PENDING');
    // Someone who already works here is changed under Staff instead.
    expect(await failure(invite(owner, { email: lib.email }))).toBe('ALREADY_STAFF');
  });

  it('accepting gives the roles once: the link is spent, and a second accept at the same moment is refused', async () => {
    const { inviteId } = await invite(owner);
    const link = linkSentTo(NEW);
    const lata = await createUser(NEW);
    // Two tabs accept at once: one gives the roles, the other is told it was used.
    const outcomes = await Promise.allSettled([accept(lata, link), accept(lata, link)]);
    expect(outcomes.filter((o) => o.status === 'fulfilled').length).toBe(1);
    const refused = outcomes.find((o): o is PromiseRejectedResult => o.status === 'rejected')!;
    expect((refused.reason as { details?: { reason?: string } }).details?.reason).toBe('INVITE_USED');
    expect(await membershipOf(lata)).toMatchObject({ roles: ['LIBRARIAN'], branchIds: [central], status: 'ACTIVE', email: NEW });
    expect(await inviteDoc(inviteId)).toMatchObject({ status: 'ACCEPTED', acceptedBy: lata.uid });
    // A reused link: plain words, nothing changes.
    expect(await failure(accept(lata, link))).toBe('INVITE_USED');
    await expect(accept(lata, link)).rejects.toThrow('This invitation has already been accepted.');
    const [entry] = await expectDetailsApart(org, 'invite.accept', 'staff.view');
    expect(entry.after).toMatchObject({ roles: ['LIBRARIAN'], inviteId });
    // Once they work here, their roles are changed under Staff, not by another invitation.
    expect(await failure(invite(owner))).toBe('ALREADY_STAFF');
  });

  it('a replayed accept answers the same', async () => {
    await invite(owner);
    const link = linkSentTo(NEW);
    const lata = await createUser(NEW);
    const requestId = randomUUID();
    const first = await accept(lata, link, requestId);
    expect(await accept(lata, link, requestId)).toEqual(first);
    expect(first).toMatchObject({ orgId: org, orgName: 'Stories Corporate' });
  });

  it('an expired link, another address, a wrong token and a cancelled invitation are refused in plain words', async () => {
    const { inviteId } = await invite(owner);
    const link = linkSentTo(NEW);
    const lata = await createUser(NEW);
    expect(await failure(accept(lata, { inviteId, token: link.token.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')) }))).toBe('INVITE_NOT_FOUND');
    expect(await failure(accept(lata, { inviteId: 'nope', token: link.token }))).toBe('INVITE_NOT_FOUND');
    // Signed in with another address, or one not verified.
    expect(await failure(accept(lib, link))).toBe('INVITE_OTHER_EMAIL');
    expect(await failure(accept({ ...lata, verified: false }, link))).toBe('INVITE_OTHER_EMAIL');

    await db.doc(`invites/${inviteId}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await failure(accept(lata, link))).toBe('INVITE_EXPIRED');
    await expect(accept(lata, link)).rejects.toThrow('This invitation has expired: a link lasts 7 days.');
    expect(await membershipOf(lata)).toBeUndefined();
    const { invites: shown } = await call<{ invites: { expired: boolean }[] }>(invites.list, owner, { orgId: org }, null);
    expect(shown[0].expired).toBe(true);

    // Resent: a new link good for 7 more days, and the old one stops working.
    expect(await call(invites.resend, owner, { inviteId })).toEqual({ inviteId, linkNo: 2 });
    const fresh = linkSentTo(NEW);
    expect(fresh.token).not.toBe(link.token);
    expect(await failure(accept(lata, link))).toBe('INVITE_NOT_FOUND');
    expect((await expectDetailsApart(org, 'invite.resend', 'staff.view')).length).toBe(1);

    // Cancelled: the new link stops working too, and a cancel or resend is refused afterwards.
    expect(await failure(call(invites.cancel, lib, { inviteId }))).toBe('FORBIDDEN');
    await call(invites.cancel, branchOwner, { inviteId });
    expect(await failure(accept(lata, fresh))).toBe('INVITE_CANCELLED');
    expect(await failure(call(invites.cancel, owner, { inviteId }))).toBe('INVITE_CANCELLED');
    expect(await failure(call(invites.resend, owner, { inviteId }))).toBe('INVITE_CANCELLED');
    expect((await expectDetailsApart(org, 'invite.cancel', 'staff.view')).length).toBe(1);
    // With it cancelled, the address may be invited again.
    expect(await invite(owner)).toMatchObject({ linkNo: 1 });
  });

  it('a branch owner manages only invitations to their branches', async () => {
    const { inviteId } = await invite(owner, { branchIds: [north] });
    expect(await failure(call(invites.resend, branchOwner, { inviteId }))).toBe('FORBIDDEN');
    expect(await failure(call(invites.cancel, branchOwner, { inviteId }))).toBe('FORBIDDEN');
    expect(await failure(call(invites.resend, owner, { inviteId: 'nope' }))).toBe('NOT_FOUND');
  });

  it('a branch owner sees only the invitations to their branches; an owner of every branch sees them all', async () => {
    await invite(owner, { branchIds: [north], email: 'north@stories.test', name: 'North Person' });
    await invite(owner, { branchIds: ['*'], roles: ['HR_ADMIN'], email: 'hr@stories.test', name: 'Head Office Person' });
    await invite(branchOwner);
    const emails = async (by: TestUser) => (await call<{ invites: { email: string }[] }>(invites.list, by, { orgId: org }, null)).invites.map((i) => i.email).sort();
    expect(await emails(branchOwner)).toEqual([NEW]);
    expect(await emails(owner)).toEqual(['hr@stories.test', NEW, 'north@stories.test']);
    expect(await emails(sa)).toEqual(['hr@stories.test', NEW, 'north@stories.test']);
  });

  it('an invitation lapses when whoever sent it can no longer give its roles; another sends a new one', async () => {
    const { inviteId } = await invite(branchOwner);
    const link = linkSentTo(NEW);
    const lata = await createUser(NEW);
    // The branch owner's roles are taken away before the person accepts.
    await call(staff.revoke, sa, { orgId: org, uid: branchOwner.uid, reason: 'Left the company' });
    expect(await failure(accept(lata, link))).toBe('INVITE_LAPSED');
    await expect(accept(lata, link)).rejects.toThrow('Whoever invited you can no longer give these roles');
    expect(await membershipOf(lata)).toBeUndefined();
    expect(await inviteDoc(inviteId)).toMatchObject({ status: 'PENDING' });
    // Narrowed to another branch: still lapsed.
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: branchOwner.email, roles: ['BRANCH_OWNER'], branchIds: [north] });
    expect(await failure(accept(lata, link))).toBe('INVITE_LAPSED');
    // Someone who may give the roles cancels it and invites the person again.
    await call(invites.cancel, owner, { inviteId });
    await invite(owner);
    await accept(lata, linkSentTo(NEW));
    expect(await membershipOf(lata)).toMatchObject({ roles: ['LIBRARIAN'], branchIds: [central], status: 'ACTIVE', grantedBy: owner.uid });
  });

  it('a send that fails is recorded on the invitation, for it to be sent again', async () => {
    logOnlyEmail.failNext(new EmailError(400, 'TM_4001', 'The address was refused.'));
    const { inviteId } = await invite(owner);
    expect(await inviteDoc(inviteId)).toMatchObject({ sendError: expect.any(String) });
    expect(logOnlyEmail.sent.length).toBe(0);
    await call(invites.resend, owner, { inviteId });
    expect(await inviteDoc(inviteId)).toMatchObject({ sendError: null, sentLinkNo: 2 });
  });
});

describe('inviting a franchise owner', () => {
  it('a Super Admin invites; accepting makes the franchise organization with them as its owner', async () => {
    const owners = (by: TestUser) => call<{ inviteId: string; linkNo: number }>(invites.createOwner, by, { orgName: 'Stories Jayanagar', name: 'Ravi Kumar', email: 'ravi@stories.test' });
    expect(await failure(owners(owner))).toBe('FORBIDDEN');
    expect(await failure(call(invites.owners, owner, {}, null))).toBe('FORBIDDEN');
    const { inviteId } = await owners(sa);
    expect(await failure(owners(sa))).toBe('INVITE_PENDING');
    expect((await db.collection('platformAuditLogs').where('action', '==', 'invite.createOwner').get()).size).toBe(1);
    const link = linkSentTo('ravi@stories.test');
    expect(logOnlyEmail.sent.at(-1)).toMatchObject({ fromName: 'Stories', subject: "You're invited to Stories Jayanagar on StoryMaze" });

    const ravi = await createUser('ravi@stories.test');
    const { orgId } = await accept(ravi, link);
    expect((await db.doc(`orgs/${orgId}`).get()).data()).toMatchObject({ name: 'Stories Jayanagar', type: 'FRANCHISE', status: 'ACTIVE', ownerInviteId: inviteId });
    const membership = await membershipOf(ravi, orgId);
    expect(membership).toMatchObject({ roles: ['BRANCH_OWNER'], branchIds: ['*'], status: 'ACTIVE', orgType: 'FRANCHISE', employeeId: expect.any(String) });
    // Like everyone given roles, the owner has their record in People, under the ID on their membership.
    const employees = (await db.collection(`orgs/${orgId}/employees`).get()).docs;
    expect(employees.map((e) => e.data())).toEqual([expect.objectContaining({ uid: ravi.uid, email: 'ravi@stories.test', code: membership!.employeeId, status: 'ACTIVE', source: 'ROLES' })]);
    expect((await db.doc(`orgs/${orgId}/employeeIds/${membership!.employeeId as string}`).get()).get('uid')).toBe(ravi.uid);
    expect((await db.collection(`orgs/${orgId}/auditLogs`).where('action', 'in', ['org.create', 'invite.accept']).get()).size).toBe(2);
    // The link worked once: a second accept makes no second organization.
    expect(await failure(accept(ravi, link))).toBe('INVITE_USED');
    expect((await db.collection('orgs').where('name', '==', 'Stories Jayanagar').get()).size).toBe(1);
    const { invites: shown } = await call<{ invites: { status: string }[] }>(invites.owners, sa, {}, null);
    expect(shown.map((i) => i.status)).toEqual(['ACCEPTED']);
  });

  it('an owner invitation lapses once whoever sent it is no longer a Super Admin', async () => {
    const other = await createUser('sa2@stories.test', { superAdmin: true });
    await call(invites.createOwner, other, { orgName: 'Stories Malleswaram', name: 'Asha Rao', email: 'asha@stories.test' });
    const link = linkSentTo('asha@stories.test');
    await db.doc(`users/${other.uid}`).update({ platformRoles: [] });
    const asha = await createUser('asha@stories.test');
    expect(await failure(accept(asha, link))).toBe('INVITE_LAPSED');
    expect((await db.collection('orgs').where('name', '==', 'Stories Malleswaram').get()).size).toBe(0);
  });
});
