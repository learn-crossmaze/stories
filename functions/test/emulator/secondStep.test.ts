import { randomUUID } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { syncStaleClaims } from '../../src/core/claims.js';
import { auth, db } from '../../src/core/firebase.js';
import { STEP_ROLES_KEY } from '../../src/core/secondStep.js';
import { SECOND_STEP_ROLES } from '../../src/generated/rbac.js';
import { EmailError, logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as step from '../../src/platform/secondStep.js';
import * as users from '../../src/platform/users.js';
import { address, call, contact, createUser, failure, resetEmulators, signedInAgain, TEST_SIGN_IN, type TestUser, useUp } from './helpers.js';

// The second sign-in step (docs/RBAC.md §4.2, D34). Every test user has passed it for TEST_SIGN_IN (helpers.ts);
// `signedInAgain` is the same person after a new sign-in. The emulators send no email: the code is read from the
// log-only provider (`logOnlyEmail.sent`). Synthetic data only.

interface Status {
  needed: boolean;
  done: boolean;
  emailReady: boolean | null;
  code: { sentTo: string; resendAt: number; expiresAt: number; triesLeft: number } | null;
}
type Sent = { state: 'sent'; sentTo: string; resendAt: number; expiresAt: number; triesLeft: number } | { state: 'done' | 'off' };
type Verified = { done: true; recorded: boolean } | { done: false; triesLeft: number };

let sa: TestUser, owner: TestUser, lib: TestUser, plain: TestUser;
let org: string, central: string;

const status = (u: TestUser) => call<Status>(step.status, u, {}, null);
const sendCode = (u: TestUser) => call<Sent>(step.sendCode, u, {}, null);
const verify = (u: TestUser, code: string, requestId?: string) => call<Verified>(step.verifyCode, u, { code }, requestId);
const skip = (u: TestUser, requestId?: string) => call<{ done: true; recorded: boolean }>(step.skip, u, {}, requestId);
/** An ordinary action of the owner's organization: refused until the sign-in has passed the step. */
const work = (u: TestUser) => call(branches.create, u, { orgId: org, code: `B${randomUUID().slice(0, 4).toUpperCase()}`, name: 'Another', address, contact });
const setUpEmail = (enabled = true) => call(emailSettings.saveSettings, sa, { enabled, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-send-mail-token-123' });
/** The 6 digits of the last code emailed. */
const lastCode = () => /\b(\d{6})\b/.exec(logOnlyEmail.sent.at(-1)!.text)![1];
const otherThan = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
const claimsOf = async (u: TestUser) => (await auth.getUser(u.uid)).customClaims ?? {};
const profileOf = async (u: TestUser) => (await db.doc(`users/${u.uid}`).get()).data()!;
const codeDoc = (u: TestUser) => db.doc(`signinCodes/${u.uid}@${u.authTime ?? TEST_SIGN_IN}`);
const platformAudits = async (action: string, u: TestUser) => (await db.collection('platformAuditLogs').where('action', '==', action).where('actorUid', '==', u.uid).get()).docs.map((d) => d.data());

beforeEach(async () => {
  await resetEmulators();
  logOnlyEmail.reset();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, lib, plain] = await Promise.all(['owner', 'lib', 'plain'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
});

describe('who must pass the step', () => {
  it('Super Admins and Branch Owners (the roles marked for it); nobody else', async () => {
    expect([...SECOND_STEP_ROLES].sort()).toEqual(['BRANCH_OWNER', 'SUPER_ADMIN']);
    for (const u of [sa, owner].map((x) => signedInAgain(x))) {
      expect(await status(u)).toMatchObject({ needed: true, done: false });
      expect(await failure(work(u))).toBe('SECOND_STEP_REQUIRED');
    }
    for (const u of [lib, plain].map((x) => signedInAgain(x))) expect(await status(u)).toEqual({ needed: false, done: true, emailReady: null, code: null });
    // Every action but the step's own asks for it, even one open to anyone signed in.
    expect(await failure(call(users.ensureProfile, signedInAgain(sa), {}, null))).toBe('SECOND_STEP_REQUIRED');
    await call(users.ensureProfile, signedInAgain(lib), {}, null);
  });

  it('the token says so: s2 and the sign-ins that passed (s2at) for those who need it, nothing for the rest', async () => {
    expect(await claimsOf(owner)).toMatchObject({ s2: true, s2at: [TEST_SIGN_IN] });
    expect(await claimsOf(lib)).not.toHaveProperty('s2');
    expect(await profileOf(owner)).toMatchObject({ secondStep: { needed: true, roles: STEP_ROLES_KEY, done: [TEST_SIGN_IN] } });
    expect(await profileOf(lib)).toMatchObject({ secondStep: { needed: false, roles: STEP_ROLES_KEY } });
  });

  it('a role that asks for it, given during a sign-in, asks for it from that sign-in’s next call', async () => {
    const now = signedInAgain(lib);
    expect(await failure(work(now))).toBe('FORBIDDEN');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
    expect(await failure(work(now))).toBe('SECOND_STEP_REQUIRED');
    expect(await claimsOf(lib)).toMatchObject({ s2: true });
  });
});

describe('while email is not set up', () => {
  it('the step is skipped, and the skip is recorded for this sign-in only', async () => {
    const now = signedInAgain(owner);
    expect(await status(now)).toMatchObject({ needed: true, done: false, emailReady: false });
    expect(await sendCode(now)).toEqual({ state: 'off' });
    expect(logOnlyEmail.sent).toHaveLength(0);
    const requestId = randomUUID();
    expect(await skip(now, requestId)).toEqual({ done: true, recorded: true });
    // A replay answers the same and records nothing more.
    expect(await skip(now, requestId)).toEqual({ done: true, recorded: true });
    expect(await platformAudits('signin.stepSkipped', owner)).toHaveLength(1);
    await work(now);
    expect(await claimsOf(owner)).toMatchObject({ s2: true, s2at: [TEST_SIGN_IN, now.authTime] });
    // A later sign-in is asked again.
    expect(await failure(work(signedInAgain(now)))).toBe('SECOND_STEP_REQUIRED');
    // Skipping when nothing is asked records nothing.
    expect(await skip(signedInAgain(lib))).toEqual({ done: true, recorded: false });
  });

  it('once email is set up, skipping is refused and a code is needed; sign-ins skipped before stay in', async () => {
    const before = signedInAgain(owner);
    await skip(before);
    await setUpEmail();
    const after = signedInAgain(before);
    expect(await failure(skip(after))).toBe('SECOND_STEP_ON');
    expect(await status(after)).toMatchObject({ emailReady: true, done: false });
    await work(before);
    // Switched off again: skipped again.
    await setUpEmail(false);
    expect(await skip(after)).toEqual({ done: true, recorded: true });
  });

  it('Super Admins are told whether email is set up (for the dashboard’s warning)', async () => {
    expect((await status(sa)).emailReady).toBe(false);
    await setUpEmail();
    expect(await status(sa)).toMatchObject({ needed: true, done: true, emailReady: true });
    expect((await status(lib)).emailReady).toBeNull();
  });
});

describe('a code by email', () => {
  beforeEach(async () => {
    await setUpEmail();
  });

  it('is sent to the profile’s address, stored only as a keyed digest, and lets this sign-in in', async () => {
    const now = signedInAgain(owner);
    const sent = await sendCode(now);
    expect(sent).toMatchObject({ state: 'sent', sentTo: 'o•••@stories.test', triesLeft: step.MAX_TRIES });
    if (sent.state !== 'sent') throw new Error('not sent');
    expect(sent.expiresAt - Date.now()).toBeGreaterThan((step.CODE_MINUTES - 1) * 60_000);
    expect(sent.resendAt - Date.now()).toBeLessThanOrEqual(step.RESEND_SECONDS * 1000);
    expect(logOnlyEmail.sent).toHaveLength(1);
    expect(logOnlyEmail.sent[0]).toMatchObject({ to: owner.email, subject: 'Your StoryMaze sign-in code' });
    const code = lastCode();
    const stored = (await codeDoc(now).get()).data()!;
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(stored).toMatchObject({ uid: owner.uid, authTime: now.authTime, tries: 0, sentTo: 'o•••@stories.test' });
    expect(stored.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await status(now)).toMatchObject({ needed: true, done: false, emailReady: true, code: { sentTo: 'o•••@stories.test', triesLeft: 5 } });

    const requestId = randomUUID();
    expect(await verify(now, code, requestId)).toEqual({ done: true, recorded: true });
    expect(await verify(now, code, requestId)).toEqual({ done: true, recorded: true });
    expect((await codeDoc(now).get()).exists).toBe(false);
    expect((await profileOf(owner)).secondStep.done).toEqual([TEST_SIGN_IN, now.authTime]);
    expect(await claimsOf(owner)).toMatchObject({ s2at: [TEST_SIGN_IN, now.authTime] });
    expect(await status(now)).toMatchObject({ done: true, code: null });
    await work(now);
    expect(await platformAudits('signin.codeSent', owner)).toHaveLength(1);
    expect(await platformAudits('signin.codeAccepted', owner)).toHaveLength(1);
    // Done: nothing more is sent.
    expect(await sendCode(now)).toEqual({ state: 'done' });
    expect(logOnlyEmail.sent).toHaveLength(1);
  });

  it('goes to the address on the profile, not one a changed account would carry', async () => {
    const now = { ...signedInAgain(owner), email: 'someone.else@stories.test' };
    await sendCode(now);
    expect(logOnlyEmail.sent[0].to).toBe(owner.email);
    await db.doc(`users/${owner.uid}`).update({ email: null });
    expect(await failure(sendCode(signedInAgain(now)))).toBe('NO_EMAIL_ADDRESS');
  });

  it('a wrong code counts a try; after 5 the code is refused, even the right one, until a new one is sent', async () => {
    const now = signedInAgain(owner);
    await sendCode(now);
    const code = lastCode();
    for (let left = step.MAX_TRIES - 1; left >= 0; left--) expect(await verify(now, otherThan(code))).toEqual({ done: false, triesLeft: left });
    expect(await platformAudits('signin.codeWrong', owner)).toHaveLength(step.MAX_TRIES);
    expect(await failure(verify(now, code))).toBe('CODE_TRIES_USED');
    expect(await failure(work(now))).toBe('SECOND_STEP_REQUIRED');
    // A new code only a minute after the last.
    expect(await failure(sendCode(now))).toBe('CODE_TOO_SOON');
    await codeDoc(now).update({ sentAt: Timestamp.fromMillis(Date.now() - 61_000) });
    expect(await sendCode(now)).toMatchObject({ state: 'sent', triesLeft: 5 });
    const fresh = lastCode();
    // The old code is not the new one (unless chance made them the same, one time in a million).
    if (fresh !== code) expect(await verify(now, code)).toEqual({ done: false, triesLeft: 4 });
    expect(await verify(now, fresh)).toEqual({ done: true, recorded: true });
  });

  it('expires after 10 minutes', async () => {
    const now = signedInAgain(owner);
    await sendCode(now);
    await codeDoc(now).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await failure(verify(now, lastCode()))).toBe('CODE_EXPIRED');
    expect((await status(now)).code).toBeNull();
  });

  it('is for the sign-in it was sent to: a new sign-in needs a new code', async () => {
    const first = signedInAgain(owner);
    await sendCode(first);
    const code = lastCode();
    const second = signedInAgain(first);
    expect(await failure(verify(second, code))).toBe('NO_CODE');
    expect(await verify(first, code)).toMatchObject({ done: true });
    expect(await failure(work(second))).toBe('SECOND_STEP_REQUIRED');
    await sendCode(second);
    expect(await verify(second, lastCode())).toMatchObject({ done: true });
    // Both sign-ins (two devices) stay in.
    await work(first);
    await work(second);
  });

  it('keeps the last 5 sign-ins: a sixth asks the oldest again', async () => {
    let u = owner;
    const signIns: TestUser[] = [];
    for (let i = 0; i < 5; i++) {
      u = signedInAgain(u);
      signIns.push(u);
      await sendCode(u);
      await verify(u, lastCode());
    }
    expect((await profileOf(owner)).secondStep.done).toEqual(signIns.map((s) => s.authTime));
    expect(await failure(work(owner))).toBe('SECOND_STEP_REQUIRED');
    await work(signIns[0]);
  });

  it('is limited per hour, sending and checking alike', async () => {
    const now = signedInAgain(owner);
    await useUp(`signin-sendCode:uid:${owner.uid}`, step.SIGNIN_LIMITS.sendCode.perUser);
    expect(await failure(sendCode(now))).toBe('RATE_LIMITED');
    await useUp(`signin-verifyCode:uid:${owner.uid}`, step.SIGNIN_LIMITS.verifyCode.perUser);
    expect(await failure(verify(now, '123456'))).toBe('RATE_LIMITED');
    expect(logOnlyEmail.sent).toHaveLength(0);
  });

  it('a send that fails takes its code back, so another may be asked for at once', async () => {
    const now = signedInAgain(owner);
    logOnlyEmail.failNext(new EmailError(503, '503', 'The email service answered 503.'));
    expect(await failure(sendCode(now))).toBe('EMAIL_ERROR');
    expect((await codeDoc(now).get()).exists).toBe(false);
    // The log says no code went, and why; never that one was sent.
    expect(await platformAudits('signin.codeSent', owner)).toHaveLength(0);
    expect(await platformAudits('signin.codeNotSent', owner)).toEqual([expect.objectContaining({ after: { authTime: now.authTime, sentTo: 'o•••@stories.test', why: 'The email failed (503).' } })]);
    expect(await sendCode(now)).toMatchObject({ state: 'sent' });
    expect(await platformAudits('signin.codeSent', owner)).toEqual([expect.objectContaining({ after: { authTime: now.authTime, sentTo: 'o•••@stories.test' } })]);
    expect(await platformAudits('signin.codeNotSent', owner)).toHaveLength(1);
  });

  it('two at once: one code is sent; the right code checked twice lets the sign-in in once', async () => {
    const now = signedInAgain(owner);
    const sends = await Promise.allSettled([sendCode(now), sendCode(now)]);
    expect(sends.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(await failure(Promise.reject((sends.find((s) => s.status === 'rejected') as PromiseRejectedResult).reason))).toBe('CODE_TOO_SOON');
    expect(logOnlyEmail.sent).toHaveLength(1);
    const code = lastCode();
    const both = await Promise.all([verify(now, code), verify(now, code)]);
    expect(both.every((r) => r.done)).toBe(true);
    expect(both.filter((r) => 'recorded' in r && r.recorded)).toHaveLength(1);
    expect(await platformAudits('signin.codeAccepted', owner)).toHaveLength(1);
    expect((await profileOf(owner)).secondStep.done).toEqual([TEST_SIGN_IN, now.authTime]);
  });

  it('a code that isn’t 6 digits is refused in plain words, without counting a try', async () => {
    const now = signedInAgain(owner);
    await sendCode(now);
    const e = (await verify(now, '12a45').catch((x: unknown) => x)) as { details?: { reason?: string; issues?: { path: string; message: string }[] } };
    expect(e.details?.reason).toBe('INVALID_INPUT');
    expect(e.details?.issues?.[0]).toMatchObject({ path: 'code', message: 'Enter the 6 digits of the code.' });
    expect((await codeDoc(now).get()).get('tries')).toBe(0);
    expect(await failure(verify(signedInAgain(now), '123456'))).toBe('NO_CODE');
  });
});

describe('after the release that brought the step', () => {
  it('the maintenance job marks those it concerns for a claims sync, once per list of roles', async () => {
    // As before the step: tokens without s2, profiles without its answer, no marker.
    for (const u of [sa, owner, lib]) {
      await auth.setCustomUserClaims(u.uid, Object.fromEntries(Object.entries(await claimsOf(u)).filter(([k]) => !k.startsWith('s2'))));
      await db.doc(`users/${u.uid}`).update({ 'secondStep.needed': FieldValue.delete(), 'secondStep.roles': FieldValue.delete(), claimsStale: false });
    }
    expect(await claimsOf(owner)).not.toHaveProperty('s2');
    await db.doc('platform/secondStep').delete();
    expect(await step.markForSecondStep()).toBe(2);
    expect((await profileOf(sa)).claimsStale).toBe(true);
    expect((await profileOf(owner)).claimsStale).toBe(true);
    expect((await profileOf(lib)).claimsStale).toBe(false);
    await syncStaleClaims();
    expect(await claimsOf(sa)).toMatchObject({ s2: true, s2at: [TEST_SIGN_IN] });
    expect(await claimsOf(owner)).toMatchObject({ s2: true, s2at: [TEST_SIGN_IN] });
    expect(await step.markForSecondStep()).toBe(0);
  });

  it('until then the actions ask for the step from the token’s roles, or the memberships while a change waits for its sync', async () => {
    await db.doc(`users/${owner.uid}`).update({ secondStep: { done: [TEST_SIGN_IN] } });
    const now = signedInAgain(owner);
    expect(await failure(work({ ...now, claims: await claimsOf(owner) }))).toBe('SECOND_STEP_REQUIRED');
    // A role change still waiting for its sync: the memberships are read.
    await db.doc(`users/${owner.uid}`).update({ claimsStale: true });
    expect(await failure(work(now))).toBe('SECOND_STEP_REQUIRED');
  });
});
