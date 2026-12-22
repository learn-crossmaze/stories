import { createHash } from 'node:crypto';

import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { brandingOf } from '../core/branding.js';
import { command, query } from '../core/callable.js';
import { assertClaimsFit, markClaimsStale, syncClaims } from '../core/claims.js';
import { safeEqual } from '../core/crypto.js';
import { AppError, errors } from '../core/errors.js';
import { auth, db } from '../core/firebase.js';
import { moduleStateAt } from '../core/modules.js';
import { notifyEvent } from '../core/notifyRegistry.js';
import { NotifySettings, notifySettingsRef } from '../core/notifySettings.js';
import { Actor, ALL_BRANCHES, type BranchScope, type Membership, type UserProfile } from '../core/rbac.js';
import { RetryLater } from '../core/retry.js';
import { id, name } from '../core/schemas.js';
import { keyedDigest } from '../core/secrets.js';
import type { Role } from '../generated/rbac.js';
import { assignEmployeeCode } from '../hr/codes.js';
import { employeesCol, newEmployee } from '../hr/model.js';
import { inviteMachine } from '../machines/imports.js';
import { emailSettingsRef, emailSetUp, loadEmailSender } from '../messaging/email.js';
import { EmailError } from '../messaging/emailProvider.js';
import { renderEmail, STAFF_APP_URL } from '../messaging/emailRender.js';
import { loadRoles, within } from './roles.js';
import { authorize, planGrant, rolesInput, validateScope } from './staff.js';

// Inviting someone to StoryMaze by email (docs/RBAC.md §4.3): staff, by those who give roles in an organization, with
// the roles and branches they will have; a new franchise owner, by a Super Admin, whose organization is made when they
// accept. The email carries a link that works once, for 7 days from when it was last sent. The link's token is never
// stored: it is worked out from the invitation and the number of the link with the functions' key, so the step after
// the commit can put it in the email, and only its keyed digest is kept to check it against. The person accepts by
// signing in with the address it was sent to (Google, or a link emailed by Firebase), which gives them their roles.
// The manual way stays: someone who has signed in once can be given roles under Staff (staff-setRoles).

/** How long a link works after it is sent. */
export const INVITE_DAYS = 7;
const INVITE_MS = INVITE_DAYS * 86_400_000;

const invitesCol = () => db.collection('invites');
const inviteRef = (inviteId: string) => invitesCol().doc(inviteId);
/**
 * One invitation waiting per organization (or for new owners) and email: a second is refused (INVITE_PENDING). Also
 * used by the one-off move of staff to a new email domain (tools/staffEmails.ts), which moves a waiting invitation's entry.
 */
export const pendingRef = (scope: string, email: string) => db.doc(`inviteIndex/${scope}_${createHash('sha256').update(email).digest('hex').slice(0, 40)}`);
/** The index scope of invitations to new franchise owners (a staff invitation's is its organization). */
export const OWNERS = 'OWNERS';

/** The link's token, worked out again whenever it is needed (never stored). */
const tokenFor = (inviteId: string, linkNo: number) => keyedDigest(`${inviteId}:${linkNo}`, 'invite-link');
const tokenHash = (token: string) => keyedDigest(token, 'invite-token');
const linkFor = (inviteId: string, linkNo: number) => `${STAFF_APP_URL}/invite?i=${inviteId}&t=${tokenFor(inviteId, linkNo)}`;

const STAFF_INVITE = notifyEvent('staff_invite')!;

interface Invite {
  kind: 'STAFF' | 'OWNER';
  orgId: string | null;
  orgName: string;
  email: string;
  name: string;
  roles: Role[];
  customRoles: string[];
  branchIds: BranchScope;
  status: 'PENDING' | 'ACCEPTED' | 'CANCELLED';
  tokenHash: string;
  linkNo: number;
  expiresAt: Timestamp;
  invitedBy: string;
}

/**
 * Refuses an invitation that couldn't be sent (INVITE_EMAIL_OFF): email isn't set up for StoryMaze, the Email module is
 * off where the person will work, or the organization switched the invitation email off (Master control →
 * Notifications). Read in the transaction, so the email after the commit is the one promised.
 */
async function assertEmailOn(tx: Transaction, orgId: string | null, branchIds: BranchScope, event = STAFF_INVITE, at?: string | null) {
  const platform = await tx.get(emailSettingsRef());
  if (!emailSetUp(platform)) throw errors.conflict('INVITE_EMAIL_OFF');
  if (!orgId) return;
  const branchId = at !== undefined ? at : branchIds.includes(ALL_BRANCHES) ? null : branchIds[0];
  const [state, settings] = await Promise.all([moduleStateAt(orgId, 'email', branchId), tx.get(notifySettingsRef(orgId))]);
  if (state !== 'ON' || !new NotifySettings(settings).channel(event, 'email', branchId).value) throw errors.conflict('INVITE_EMAIL_OFF');
}

/** May `actor` invite to (or manage the invitations of) this organization, with these roles and branches? */
async function mayInvite(tx: Transaction, actor: Actor, orgId: string, roles: Role[], customRoles: string[], branchIds: BranchScope, targetUid: string) {
  if (!(await actor.can('staff.manageRoles', orgId, undefined, tx))) throw errors.forbidden();
  const defs = await loadRoles(tx, customRoles);
  await authorize(tx, actor, orgId, targetUid, null, roles, branchIds, { ids: customRoles, defs });
}

/**
 * Whoever sent the invitation must still be able to give what it gives when it is accepted (INVITE_LAPSED): in the 7
 * days a link works, their roles may have been taken away or narrowed, or a role of the organization's own widened
 * past what they may give. Checked as if they were inviting now, with their roles as they are. Reads only.
 */
async function assertInviterStill(tx: Transaction, invite: Invite, acceptorUid: string) {
  const snap = await tx.get(db.doc(`users/${invite.invitedBy}`));
  const profile = snap.exists ? (snap.data() as UserProfile) : null;
  if (profile?.status !== 'ACTIVE') throw errors.conflict('INVITE_LAPSED');
  const inviter = new Actor(invite.invitedBy, profile.email, true, profile);
  if (invite.kind === 'OWNER') {
    if (!inviter.isSuperAdmin) throw errors.conflict('INVITE_LAPSED');
    return;
  }
  try {
    await mayInvite(tx, inviter, invite.orgId!, invite.roles, invite.customRoles, invite.branchIds, acceptorUid);
  } catch (e) {
    // Refused (or one of its roles of the organization's own deleted since): the invitation no longer stands.
    if (e instanceof AppError && (e.reason === 'FORBIDDEN' || e.reason === 'NOT_FOUND')) throw errors.conflict('INVITE_LAPSED');
    throw e;
  }
}

/** The StoryMaze account an email belongs to, if any (an invitation needs none). */
async function accountOf(email: string) {
  try {
    return await auth.getUserByEmail(email);
  } catch {
    return null;
  }
}

const emailInput = z
  .email()
  .max(200)
  .transform((e) => e.toLowerCase());

interface StaffInvite {
  orgId: string;
  name: string;
  email: string;
  roles: Role[];
  customRoles: string[];
  branchIds: BranchScope;
}

/**
 * The reads of inviting someone to work in the organization, and the write that does it: who may give these roles
 * here, the organization and its branches, someone who is staff already (ALREADY_STAFF), an invitation waiting for
 * the same email (INVITE_PENDING), and whether the email carrying the link can go (INVITE_EMAIL_OFF). `email` says
 * which: the invitation email, or (a candidate marked joined on Hiring) the joining email at their branch.
 */
async function planStaffInvite(tx: Transaction, actor: Actor, input: StaffInvite, email: { event: typeof STAFF_INVITE; at?: string | null } = { event: STAFF_INVITE }) {
  if (!input.roles.length && !input.customRoles.length) throw errors.invalid('Choose at least one role.', 'roles');
  const account = await accountOf(input.email);
  await mayInvite(tx, actor, input.orgId, input.roles, input.customRoles, input.branchIds, account?.uid ?? '');
  const org = await tx.get(db.doc(`orgs/${input.orgId}`));
  if (!org.exists || org.get('status') !== 'ACTIVE') throw errors.notFound('Organisation');
  validateScope(org.get('type'), input.roles, input.branchIds);
  const branches = input.branchIds.includes(ALL_BRANCHES) ? [] : await Promise.all(input.branchIds.map((b) => tx.get(db.doc(`orgs/${input.orgId}/branches/${b}`))));
  if (branches.some((b) => !b.exists || b.get('status') !== 'ACTIVE')) throw errors.notFound('One of the branches');
  const membership = account ? await tx.get(db.doc(`users/${account.uid}/memberships/${input.orgId}`)) : null;
  if (membership?.exists && membership.get('status') === 'ACTIVE') throw errors.conflict('ALREADY_STAFF');
  const pending = await tx.get(pendingRef(input.orgId, input.email));
  if (pending.exists) throw errors.conflict('INVITE_PENDING');
  await assertEmailOn(tx, input.orgId, input.branchIds, email.event, email.at);

  const ref = invitesCol().doc();
  const invite: Invite = {
    kind: 'STAFF',
    orgId: input.orgId,
    orgName: org.get('name') as string,
    email: input.email,
    name: input.name,
    roles: input.roles,
    customRoles: input.customRoles,
    branchIds: input.branchIds,
    status: inviteMachine.start('PENDING'),
    tokenHash: tokenHash(tokenFor(ref.id, 1)),
    linkNo: 1,
    expiresAt: Timestamp.fromMillis(Date.now() + INVITE_MS),
    invitedBy: actor.uid,
  };
  return {
    inviteId: ref.id,
    linkNo: 1,
    /** The write phase: the invitation, its index entry and its audit entry (`extra` says where it came from). */
    write(requestId: string, extra: Record<string, unknown> = {}) {
      tx.create(ref, { ...invite, ...extra, invitedByEmail: actor.email, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      tx.create(pending.ref, { inviteId: ref.id });
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
        action: 'invite.create',
        entityType: 'invite',
        entityId: ref.id,
        branchId: input.branchIds.length === 1 && input.branchIds[0] !== ALL_BRANCHES ? input.branchIds[0] : null,
        after: { email: input.email, name: input.name, roles: input.roles, customRoles: input.customRoles, branchIds: input.branchIds, ...extra },
      });
    },
  };
}

/** Invites someone by email to work in the organization, with the roles and branches given. */
export const create = command(
  'invites-create',
  z.strictObject({ orgId: id, name, email: emailInput, ...rolesInput }),
  async ({ actor, input, requestId }, tx) => {
    // Only someone who gives roles here learns anything about the email (`mayInvite` below decides the rest).
    if (!(await actor.can('staff.manageRoles', input.orgId, undefined, tx))) throw errors.forbidden();
    const plan = await planStaffInvite(tx, actor, input);
    plan.write(requestId);
    return { inviteId: plan.inviteId, linkNo: plan.linkNo };
  },
  sendInvite,
  { limit: { perUser: 60 } },
);

const JOINING_WELCOME = notifyEvent('joining_welcome')!;

/**
 * The invitation made with a candidate's joining (hiring/applications.ts `joined`, 2026-12-20), with the roles and
 * branches HR chose. Read in the joining's transaction with every check of Invite; its link goes in the joining email
 * (so that email must be able to go at the person's branch, `at`), not in an invitation email of its own. Accepting
 * it links the sign-in to the employee record made by Make offer (found by its email, organization/staff.ts
 * `planGrant`): one person, one record, one set of roles. Returns the write phase.
 */
export async function planJoiningInvite(tx: Transaction, actor: Actor, input: StaffInvite & { at: string | null; employeeId: string; applicationId: string }) {
  const { at, employeeId, applicationId, ...invite } = input;
  const plan = await planStaffInvite(tx, actor, { ...invite, email: invite.email.toLowerCase() }, { event: JOINING_WELCOME, at });
  return { ...plan, write: (requestId: string) => plan.write(requestId, { source: 'HIRING', employeeId, applicationId }) };
}

/**
 * After a joining with an invitation is committed: the joining email, in the organization's wording for it, carrying
 * the invitation's link (worked out again, never stored, like every invitation's: so it is sent from here, not queued
 * with its values). Sent once, while the invitation waits with that link; a send that may pass is tried again.
 */
export const sendJoiningInvite = (inviteId: string, linkNo: number, vars: Record<string, string>) => sendInviteEmail({ inviteId, linkNo }, vars);

/** Invites a new franchise owner (Super Admins): their organization is made when they accept. */
export const createOwner = command(
  'invites-createOwner',
  z.strictObject({ orgName: name, name, email: emailInput }),
  async ({ actor, input, requestId }, tx) => {
    actor.requireSuperAdmin();
    const pending = await tx.get(pendingRef(OWNERS, input.email));
    if (pending.exists) throw errors.conflict('INVITE_PENDING');
    await assertEmailOn(tx, null, [ALL_BRANCHES]);
    const ref = invitesCol().doc();
    const invite: Invite = {
      kind: 'OWNER',
      orgId: null,
      orgName: input.orgName,
      email: input.email,
      name: input.name,
      roles: ['BRANCH_OWNER'],
      customRoles: [],
      branchIds: [ALL_BRANCHES],
      status: inviteMachine.start('PENDING'),
      tokenHash: tokenHash(tokenFor(ref.id, 1)),
      linkNo: 1,
      expiresAt: Timestamp.fromMillis(Date.now() + INVITE_MS),
      invitedBy: actor.uid,
    };
    tx.create(ref, { ...invite, invitedByEmail: actor.email, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.create(pending.ref, { inviteId: ref.id });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: 'invite.createOwner',
      entityType: 'invite',
      entityId: ref.id,
      after: { email: input.email, name: input.name, orgName: input.orgName },
    });
    return { inviteId: ref.id, linkNo: 1 };
  },
  sendInvite,
  { limit: { perUser: 30 } },
);

/** An invitation, for its resend or cancel: who may touch it decides, before anything about it is told. */
async function loadForManaging(tx: Transaction, actor: Actor, inviteId: string) {
  const snap = await tx.get(inviteRef(inviteId));
  const invite = snap.data() as Invite | undefined;
  if (!invite) {
    // Nothing to manage; still a decision, so the refusal is the plain "not found".
    actor.recordDecision();
    throw errors.notFound('Invitation');
  }
  if (invite.kind === 'OWNER') actor.requireSuperAdmin();
  else {
    const account = await accountOf(invite.email);
    await mayInvite(tx, actor, invite.orgId!, invite.roles, invite.customRoles, invite.branchIds, account?.uid ?? '');
  }
  if (invite.status === 'ACCEPTED') throw errors.conflict('INVITE_USED', 'This invitation has already been accepted.');
  if (invite.status === 'CANCELLED') throw errors.conflict('INVITE_CANCELLED', 'This invitation was cancelled.');
  return { snap, invite };
}

/** Sends the invitation again with a new link (the old one stops working), good for 7 more days. */
export const resend = command(
  'invites-resend',
  z.strictObject({ inviteId: id }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, invite } = await loadForManaging(tx, actor, input.inviteId);
    await assertEmailOn(tx, invite.kind === 'STAFF' ? invite.orgId : null, invite.branchIds);
    const linkNo = invite.linkNo + 1;
    tx.update(snap.ref, {
      linkNo,
      tokenHash: tokenHash(tokenFor(snap.id, linkNo)),
      expiresAt: Timestamp.fromMillis(Date.now() + INVITE_MS),
      sendError: null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, invite.kind === 'STAFF' ? invite.orgId : null, {
      action: 'invite.resend',
      entityType: 'invite',
      entityId: snap.id,
      before: { linkNo: invite.linkNo },
      after: { linkNo, email: invite.email },
    });
    return { inviteId: snap.id, linkNo };
  },
  sendInvite,
  { limit: { perUser: 60 } },
);

/** Cancels an invitation: its link stops working. */
export const cancel = command('invites-cancel', z.strictObject({ inviteId: id }), async ({ actor, input, requestId }, tx) => {
  const { snap, invite } = await loadForManaging(tx, actor, input.inviteId);
  tx.update(snap.ref, { status: inviteMachine.assert(invite.status, 'CANCELLED'), cancelledBy: actor.uid, cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  tx.delete(pendingRef(invite.kind === 'STAFF' ? invite.orgId! : OWNERS, invite.email));
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, invite.kind === 'STAFF' ? invite.orgId : null, {
    action: 'invite.cancel',
    entityType: 'invite',
    entityId: snap.id,
    before: { status: invite.status },
    after: { status: 'CANCELLED', email: invite.email },
  });
  return { inviteId: snap.id };
});

/**
 * After the commit: the email with the link (worked out again from the stored result). Only while the invitation is
 * waiting and this is still its newest link; a send that may pass is tried again by the maintenance job.
 */
async function sendInvite(result: { inviteId: string; linkNo: number }): Promise<void> {
  await sendInviteEmail(result, null);
}

/** The email itself: the invitation email, or (`joining`, its values) the joining email with the link. */
async function sendInviteEmail(result: { inviteId: string; linkNo: number }, joining: Record<string, string> | null): Promise<void> {
  const snap = await inviteRef(result.inviteId).get();
  const invite = snap.data() as (Invite & { sentLinkNo?: number }) | undefined;
  if (!invite || invite.status !== 'PENDING' || invite.linkNo !== result.linkNo || invite.sentLinkNo === result.linkNo) return;
  const sender = await loadEmailSender();
  if (!sender) {
    await snap.ref.update({ sendError: 'Email was switched off before the invitation could be sent.' });
    return;
  }
  const [org, notify] = invite.orgId ? await Promise.all([db.doc(`orgs/${invite.orgId}`).get(), notifySettingsRef(invite.orgId).get()]) : [null, null];
  const branding = brandingOf(org ?? undefined);
  const orgName = invite.orgName;
  // A joining's invitation goes in the joining email (its job, date and welcome); any other in the invitation email.
  const wording = new NotifySettings(notify ?? undefined).emailWording(joining ? JOINING_WELCOME : STAFF_INVITE)!;
  const link = linkFor(snap.id, result.linkNo);
  const email = renderEmail({
    subject: wording.subject,
    body: wording.body,
    values: { name: invite.name, ...joining, organization_name: orgName, link },
    brand: { orgName: invite.kind === 'OWNER' ? (sender.settings.fromName ?? 'StoryMaze') : orgName, color: branding.color, logoUrl: branding.logoUrl },
    button: { label: joining ? 'Sign in to StoryMaze' : 'Accept the invitation', url: link },
  });
  try {
    await sender.provider.send({ to: invite.email, fromAddress: sender.settings.fromAddress, fromName: invite.kind === 'OWNER' ? (sender.settings.fromName ?? 'StoryMaze') : orgName, ...email });
  } catch (e) {
    if (e instanceof EmailError && e.worthRetrying) throw new RetryLater(`invite email: ${e.code}`);
    const why = e instanceof EmailError ? e.message : 'The email could not be sent.';
    logger.warn('invites: the invitation email failed', { inviteId: snap.id, error: e instanceof Error ? e.message : String(e) });
    await snap.ref.update({ sendError: why });
    return;
  }
  await snap.ref.update({ sentLinkNo: result.linkNo, sentAt: FieldValue.serverTimestamp(), sendError: null, ...(joining ? { sentWith: 'joining_welcome' } : {}) });
  // The emulators send nothing (the log-only provider): the link is in the log, so an invitation can be accepted locally.
  if (sender.provider.kind === 'log') logger.info(`invites: link for ${invite.email} (emulators only): ${link}`);
}

/**
 * Accepts an invitation, signed in with the address it was sent to: gives the roles (staff), or makes the franchise
 * organization with its owner (an owner's invitation). The link works once and until it expires.
 */
export const accept = command(
  'invites-accept',
  z.strictObject({ inviteId: id, token: z.string().regex(/^[a-f0-9]{16,128}$/i, 'is not a valid link') }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(inviteRef(input.inviteId));
    const invite = snap.data() as Invite | undefined;
    // The link is the invitee's proof: only its holder learns anything about the invitation.
    if (!invite || !safeEqual(tokenHash(input.token.toLowerCase()), invite.tokenHash)) throw errors.conflict('INVITE_NOT_FOUND');
    if (invite.status === 'ACCEPTED') throw errors.conflict('INVITE_USED');
    if (invite.status === 'CANCELLED') throw errors.conflict('INVITE_CANCELLED');
    if (invite.expiresAt.toMillis() <= Date.now()) throw errors.conflict('INVITE_EXPIRED');
    if (!actor.email || !actor.emailVerified || actor.email.toLowerCase() !== invite.email) throw errors.conflict('INVITE_OTHER_EMAIL');
    // The holder of a valid link, signed in with the address it was sent to: the invitation is theirs, if whoever sent
    // it could still give what it gives.
    actor.recordDecision();
    await assertInviterStill(tx, invite, actor.uid);
    const account = await auth.getUser(actor.uid);
    const target = { uid: actor.uid, email: invite.email, displayName: account.displayName ?? invite.name };
    const status = inviteMachine.assert(invite.status, 'ACCEPTED');
    let orgId = invite.orgId;
    if (invite.kind === 'STAFF') {
      const grant = await planGrant(
        tx,
        { orgId: invite.orgId!, email: invite.email, roles: invite.roles, customRoles: invite.customRoles, branchIds: invite.branchIds, employeeId: '' },
        target,
        async (existing) => {
          if (existing?.status === 'ACTIVE') throw errors.conflict('ALREADY_STAFF', 'You already have roles here. Sign in to StoryMaze to use them.');
        },
      );
      grant.commit({ uid: actor.uid, email: actor.email, requestId }, invite.invitedBy, 'invite.accept', { inviteId: snap.id });
    } else {
      orgId = await makeOwnerOrg(tx, actor, invite, target, snap.id, requestId);
    }
    tx.update(snap.ref, { status, orgId, acceptedBy: actor.uid, acceptedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.delete(pendingRef(invite.kind === 'STAFF' ? invite.orgId! : OWNERS, invite.email));
    return { uid: actor.uid, orgId: orgId!, orgName: invite.orgName };
  },
  async ({ uid }) => {
    await syncClaims(uid);
  },
  { limit: { perUser: 20 } },
);

/**
 * An owner's invitation accepted: their franchise organization, with them as its owner at every branch and, as for
 * everyone given roles (organization/staff.ts `planGrant`), their employee record in People, numbered by the
 * organization's employee series. Reads first.
 */
async function makeOwnerOrg(tx: Transaction, actor: Actor, invite: Invite, target: { uid: string; email: string; displayName: string }, inviteId: string, requestId: string) {
  const profile = await tx.get(db.doc(`users/${actor.uid}`));
  if (!profile.exists) throw errors.conflict('NO_PROFILE', 'Sign in to StoryMaze once, then open the link again.');
  const ref = db.collection('orgs').doc();
  const membership: Membership = {
    orgId: ref.id,
    orgName: invite.orgName,
    orgType: 'FRANCHISE',
    uid: target.uid,
    email: target.email,
    displayName: target.displayName,
    roles: ['BRANCH_OWNER'],
    branchIds: [ALL_BRANCHES],
    status: 'ACTIVE',
  };
  await assertClaimsFit(tx, target.uid, profile.data() as UserProfile, membership);
  const employeeDoc = employeesCol(ref.id).doc();
  const staffId = await assignEmployeeCode(tx, ref.id, { uid: target.uid, employeeDocId: employeeDoc.id }, null, '', null);
  // The organization as a Super Admin would make it (organization/orgs.ts), named as invited; the owner adds its
  // branches, plans and settings, and everything else starts as StoryMaze's defaults.
  const org = { name: invite.orgName, type: 'FRANCHISE' as const, status: 'ACTIVE' as const };
  tx.create(ref, { ...org, createdBy: invite.invitedBy, ownerInviteId: inviteId, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  staffId.commit();
  tx.create(employeeDoc, {
    ...newEmployee({ orgId: ref.id, code: staffId.employeeId, fullName: target.displayName || target.email, status: 'ACTIVE', source: 'ROLES', uid: target.uid, email: target.email, branchId: null }),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  tx.set(db.doc(`users/${target.uid}/memberships/${ref.id}`), { ...membership, employeeId: staffId.employeeId, grantedBy: invite.invitedBy, updatedAt: FieldValue.serverTimestamp() });
  markClaimsStale(tx, target.uid, membership.roles);
  const ctx = { actorUid: actor.uid, actorEmail: actor.email, requestId };
  recordAudit(tx, ctx, ref.id, { action: 'org.create', entityType: 'org', entityId: ref.id, after: { ...org, inviteId } });
  recordAudit(tx, ctx, ref.id, {
    action: 'invite.accept',
    entityType: 'membership',
    entityId: target.uid,
    after: { roles: membership.roles, branchIds: membership.branchIds, status: 'ACTIVE', inviteId, employeeId: staffId.employeeId, employeeDocId: employeeDoc.id },
  });
  return ref.id;
}

const shown = (d: FirebaseFirestore.QueryDocumentSnapshot) => {
  const v = d.data() as Invite & { sendError?: string | null; sentAt?: Timestamp; createdAt?: Timestamp; invitedByEmail?: string | null };
  return {
    inviteId: d.id,
    kind: v.kind,
    orgId: v.orgId,
    orgName: v.orgName,
    email: v.email,
    name: v.name,
    roles: v.roles,
    customRoles: v.customRoles,
    branchIds: v.branchIds,
    status: v.status,
    expired: v.status === 'PENDING' && v.expiresAt.toMillis() <= Date.now(),
    expiresAt: v.expiresAt.toMillis(),
    sentAt: v.sentAt?.toMillis() ?? null,
    sendError: v.sendError ?? null,
    invitedByEmail: v.invitedByEmail ?? null,
    createdAt: v.createdAt?.toMillis() ?? null,
  };
};

/**
 * The organization's invitations, newest first (those who give roles there): to someone who gives roles at some
 * branches only, the invitations to those branches (as they see only those branches' staff, and manage only those
 * invitations).
 */
export const list = query('invites-list', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('staff.manageRoles')) throw errors.forbidden();
  const all = branchIds.includes(ALL_BRANCHES);
  const snap = await invitesCol()
    .where('orgId', '==', input.orgId)
    .where('kind', '==', 'STAFF')
    .orderBy('createdAt', 'desc')
    .limit(all ? 100 : 300)
    .get();
  const mine = all ? snap.docs : snap.docs.filter((d) => within(d.get('branchIds') as BranchScope, branchIds));
  return { invites: mine.slice(0, 100).map(shown) };
});

/** Invitations to new franchise owners, newest first (Super Admins). */
export const owners = query('invites-owners', z.strictObject({}), async ({ actor }) => {
  actor.requireSuperAdmin();
  const snap = await invitesCol().where('kind', '==', 'OWNER').orderBy('createdAt', 'desc').limit(100).get();
  return { invites: snap.docs.map(shown) };
});
