import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import { type DocumentSnapshot, FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit, recordAuditNow } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { syncClaims } from '../core/claims.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Actor, Membership, UserProfile } from '../core/rbac.js';
import { keyedDigest } from '../core/secrets.js';
import { membershipAsks, passedSignIns, STEP_ROLES_KEY, stepDone, stepNeededFor } from '../core/secondStep.js';
import { emailSettingsRef, emailSetUp, loadEmailSender, maskEmail } from '../messaging/email.js';
import { EmailError } from '../messaging/emailProvider.js';
import { renderEmail } from '../messaging/emailRender.js';

/**
 * The second sign-in step's own actions (docs/RBAC.md §4.2, D34): the only ones that answer someone who must pass it
 * before this sign-in has (`beforeSecondStep`), each about the caller's own sign-in and nothing else, which is why
 * they are open to anyone signed in. Who must pass it, and how every other action and the rules refuse them until
 * then, is core/secondStep.ts.
 *
 * A code is 6 digits, emailed to the address on the person's StoryMaze profile (not the one the sign-in carries: the
 * account's email can be changed from a signed-in session, and the code must not follow it). It works for
 * CODE_MINUTES, for MAX_TRIES wrong tries, and only for the sign-in it was sent to (its auth_time). Only a keyed
 * digest of it is stored (core/secrets.ts `keyedDigest`), in signinCodes/{uid}@{authTime}, which nobody reads through
 * the rules. A new code may be asked for a minute after the last one (RESEND_SECONDS); each new code replaces the
 * last, with its tries.
 */

export const CODE_MINUTES = 10;
export const MAX_TRIES = 5;
export const RESEND_SECONDS = 60;

/**
 * Tries per person per clock hour (core/limits.ts). With a new code at most every minute and MAX_TRIES per code, the
 * limit on checking is what bounds guessing: 20 tries an hour against a million codes.
 */
export const SIGNIN_LIMITS = { sendCode: { perUser: 10 }, verifyCode: { perUser: 20 }, skip: { perUser: 20 } } as const;

/** Wording of the code's email. Not an event of the notification registry: it is sent at once, never queued. */
const SUBJECT = 'Your StoryMaze sign-in code';
const BODY = [
  'Hello,',
  'Your code to finish signing in to StoryMaze is {{code}}',
  `It works for ${CODE_MINUTES} minutes, for this sign-in only.`,
  "If you didn't just sign in, someone may know your password: change it, and tell a Super Admin.",
].join('\n\n');

const challengeRef = (uid: string, authTime: number) => db.doc(`signinCodes/${uid}@${authTime}`);

/** What a code's document holds (never the code). */
interface Challenge {
  uid: string;
  authTime: number;
  /** keyedDigest of the code, with the uid, the sign-in and the nonce. */
  codeHash: string;
  /** Makes every code's digest its own, and names the code a failed send takes back. */
  nonce: string;
  sentTo: string;
  sentAt: Timestamp;
  expiresAt: Timestamp;
  tries: number;
  /** Firestore TTL: a code nobody used is deleted a day later. */
  expireAt: Timestamp;
}

const digest = (uid: string, authTime: number, nonce: string, code: string) => keyedDigest(`${uid}:${authTime}:${nonce}:${code}`, 'signin-code');

function codeMatches(c: Challenge, code: string): boolean {
  const given = Buffer.from(digest(c.uid, c.authTime, c.nonce, code), 'hex');
  const stored = Buffer.from(c.codeHash, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}

/**
 * This sign-in's auth_time. Every ID token Firebase issues carries one; a call without it can't name the sign-in the
 * step is for, so it is asked to sign in again.
 */
function signInOf(actor: Actor): number {
  if (actor.authTime === null) throw errors.unauthenticated();
  return actor.authTime;
}

const profileOf = (snap: DocumentSnapshot) => (snap.exists ? (snap.data() as UserProfile) : null);

/** The code's state as the console shows it (times in milliseconds). */
const codeShown = (c: Challenge) => ({
  sentTo: c.sentTo,
  resendAt: c.sentAt.toMillis() + RESEND_SECONDS * 1000,
  expiresAt: c.expiresAt.toMillis(),
  triesLeft: Math.max(0, MAX_TRIES - c.tries),
});

const SCOPED = 'Scoped to the caller: it is about their own sign-in only, and anyone signed in may finish signing in.';
const BEFORE = 'The second sign-in step itself: it is how someone who must pass the step passes it.';

/**
 * Where the caller stands with the step for this sign-in: whether their roles ask for it, whether this sign-in has
 * passed it, whether email is set up (told to those who need the step, and to Super Admins for the dashboard's
 * warning; null to anyone else), and the code waiting for this sign-in, if any. Reads only.
 */
export const status = query(
  'signin-status',
  z.strictObject({}),
  async ({ actor }) => {
    actor.recordDecision();
    const at = signInOf(actor);
    const [needed, emailSnap, codeSnap] = await Promise.all([stepNeededFor(actor.uid, actor.profile), emailSettingsRef().get(), challengeRef(actor.uid, at).get()]);
    const done = !needed || stepDone(actor.profile, at);
    const code = needed && !done && codeSnap.exists ? (codeSnap.data() as Challenge) : null;
    return {
      needed,
      done,
      emailReady: needed || actor.isSuperAdmin ? emailSetUp(emailSnap) : null,
      code: code && code.expiresAt.toMillis() > Date.now() ? codeShown(code) : null,
    };
  },
  { open: SCOPED, beforeSecondStep: BEFORE },
);

/** Records this sign-in as having passed the step, in the caller's transaction (after all its reads). */
function recordPassed(tx: Transaction, uid: string, profile: UserProfile | null, at: number) {
  // claimsStale: if the claims sync after the commit fails, the maintenance job finishes it (core/claims.ts).
  tx.set(db.doc(`users/${uid}`), { claimsStale: true, secondStep: { done: passedSignIns(profile, at) } }, { merge: true });
}

/** After a sign-in passed: the token's `s2at` gets it before the caller is answered, so their next token is let in by the rules. */
const syncIfRecorded = async (result: { recorded?: boolean }, ctx: { uid: string }) => {
  if (result.recorded) await syncClaims(ctx.uid);
};

/**
 * While email is not set up, the step is skipped: this records this sign-in as passed, as a code would, so the rules
 * let it in too. Refused (SECOND_STEP_ON) once email is set up. The sign-in stays passed after email is set up, until
 * the person signs in again.
 */
export const skip = command(
  'signin-skip',
  z.strictObject({}),
  async ({ actor, requestId }, tx) => {
    actor.recordDecision();
    const at = signInOf(actor);
    const userRef = db.doc(`users/${actor.uid}`);
    const [userSnap, emailSnap] = await tx.getAll(userRef, emailSettingsRef());
    const profile = profileOf(userSnap);
    if (stepDone(profile, at) || !(await stepNeededFor(actor.uid, profile, tx))) return { done: true, recorded: false };
    if (emailSetUp(emailSnap)) throw errors.conflict('SECOND_STEP_ON');
    recordPassed(tx, actor.uid, profile, at);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: 'signin.stepSkipped',
      entityType: 'user',
      entityId: actor.uid,
      after: { authTime: at, why: 'Email is not set up.' },
    });
    return { done: true, recorded: true };
  },
  syncIfRecorded,
  { open: SCOPED, beforeSecondStep: BEFORE, limit: SIGNIN_LIMITS.skip },
);

/**
 * Emails a new code for this sign-in. A query, not a command, on purpose: the code exists only in this call's memory
 * (a command's stored result, or its step after the commit, would have to keep it), and the person must hear at once
 * whether it went. Asking again sends a new code, a minute after the last at the earliest (CODE_TOO_SOON), within an
 * hourly limit. The code's document is written first, so a code is never emailed that the step wouldn't accept; if
 * the email then fails, the document is taken back and the person may ask again at once. The platform log says
 * `signin.codeSent` only once the email service has taken the email, and `signin.codeNotSent` (with why) for a code
 * taken back, so it never shows a code that didn't leave.
 */
export const sendCode = query(
  'signin-sendCode',
  z.strictObject({}),
  async ({ actor }) => {
    actor.recordDecision();
    const at = signInOf(actor);
    const ref = challengeRef(actor.uid, at);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const nonce = randomBytes(12).toString('base64url');
    const outcome = await db.runTransaction(async (tx) => {
      const [userSnap, emailSnap, codeSnap] = await tx.getAll(db.doc(`users/${actor.uid}`), emailSettingsRef(), ref);
      const profile = profileOf(userSnap);
      if (stepDone(profile, at) || !(await stepNeededFor(actor.uid, profile, tx))) return { state: 'done' as const };
      if (!emailSetUp(emailSnap)) return { state: 'off' as const };
      const to = typeof profile?.email === 'string' ? profile.email.trim() : '';
      if (!z.email().safeParse(to).success) throw errors.conflict('NO_EMAIL_ADDRESS');
      const last = codeSnap.exists ? (codeSnap.data() as Challenge) : null;
      if (last && last.sentAt.toMillis() + RESEND_SECONDS * 1000 > Date.now()) throw errors.conflict('CODE_TOO_SOON');
      const now = Date.now();
      const challenge: Challenge = {
        uid: actor.uid,
        authTime: at,
        codeHash: digest(actor.uid, at, nonce, code),
        nonce,
        sentTo: maskEmail(to),
        sentAt: Timestamp.fromMillis(now),
        expiresAt: Timestamp.fromMillis(now + CODE_MINUTES * 60_000),
        tries: 0,
        expireAt: Timestamp.fromMillis(now + 86_400_000),
      };
      tx.set(ref, challenge);
      return { state: 'sent' as const, to, challenge };
    });
    if (outcome.state !== 'sent') return { state: outcome.state };
    const { to, challenge } = outcome;
    const audit = { actorUid: actor.uid, actorEmail: actor.email };
    const sentTo = challenge.sentTo;

    // Taken back only if it is still this code (a later one is left alone); the log says this one didn't go, and why.
    const takeBack = (why: string) =>
      db
        .runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (snap.get('nonce') === nonce) tx.delete(ref);
          recordAudit(tx, audit, null, { action: 'signin.codeNotSent', entityType: 'user', entityId: actor.uid, after: { authTime: at, sentTo, why } });
        })
        .catch((e: unknown) => logger.warn('signin: could not take back a code that was not sent', { uid: actor.uid, error: e instanceof Error ? e.message : String(e) }));
    let sender;
    try {
      sender = await loadEmailSender();
    } catch (e) {
      await takeBack('The email settings could not be read.');
      throw e;
    }
    if (!sender) {
      // Switched off since the transaction read it: no code went, and the step is off.
      await takeBack('Email was switched off.');
      return { state: 'off' as const };
    }
    const name = sender.settings.fromName ?? 'StoryMaze';
    const email = renderEmail({ subject: SUBJECT, body: BODY, values: { code }, brand: { orgName: name, color: null, logoUrl: null } });
    try {
      await sender.provider.send({ to, fromAddress: sender.settings.fromAddress, fromName: name, ...email });
    } catch (e) {
      if (e instanceof EmailError) {
        await takeBack(`The email failed (${e.code}).`);
        logger.warn('signin: the code email failed', { uid: actor.uid, code: e.code, status: e.status });
        throw errors.conflict('EMAIL_ERROR', `The code couldn't be sent. ${e.message}`);
      }
      await takeBack('The email could not be sent.');
      throw e;
    }
    // The code has gone and works, so a failure to write its line doesn't take it back or fail the call (which would
    // tell the person no code came): the gap is in the function log, and the code's use is audited with its check.
    await recordAuditNow(audit, null, { action: 'signin.codeSent', entityType: 'user', entityId: actor.uid, after: { authTime: at, sentTo } }).catch((e: unknown) =>
      logger.error('signin: a code was sent but its audit entry could not be written', { uid: actor.uid, authTime: at, error: e instanceof Error ? e.message : String(e) }),
    );
    // The emulators send nothing (the log-only provider): the code is in the log, so a sign-in can be finished locally.
    if (sender.provider.kind === 'log') logger.info(`signin: code for ${challenge.sentTo} (emulators only): ${code}`);
    return { state: 'sent' as const, ...codeShown(challenge) };
  },
  { open: SCOPED, beforeSecondStep: BEFORE, limit: SIGNIN_LIMITS.sendCode },
);

/**
 * Checks a code for this sign-in. A wrong one is answered, not refused, so its try is stored: `{ done: false,
 * triesLeft }`. After MAX_TRIES wrong tries, or once it has expired, the code is refused and a new one must be asked
 * for. The right one records this sign-in as passed and takes the code away.
 */
export const verifyCode = command(
  'signin-verifyCode',
  z.strictObject({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Enter the 6 digits of the code.'),
  }),
  async ({ actor, input, requestId }, tx) => {
    actor.recordDecision();
    const at = signInOf(actor);
    const userRef = db.doc(`users/${actor.uid}`);
    const ref = challengeRef(actor.uid, at);
    const [userSnap, codeSnap] = await tx.getAll(userRef, ref);
    const profile = profileOf(userSnap);
    if (stepDone(profile, at) || !(await stepNeededFor(actor.uid, profile, tx))) return { done: true as const, recorded: false };
    if (!codeSnap.exists) throw errors.conflict('NO_CODE');
    const challenge = codeSnap.data() as Challenge;
    if (challenge.expiresAt.toMillis() <= Date.now()) throw errors.conflict('CODE_EXPIRED', undefined, 'code');
    if (challenge.tries >= MAX_TRIES) throw errors.conflict('CODE_TRIES_USED', undefined, 'code');
    const audit = { actorUid: actor.uid, actorEmail: actor.email, requestId };
    if (!codeMatches(challenge, input.code)) {
      const tries = challenge.tries + 1;
      tx.update(ref, { tries });
      recordAudit(tx, audit, null, { action: 'signin.codeWrong', entityType: 'user', entityId: actor.uid, after: { authTime: at, tries } });
      return { done: false as const, triesLeft: MAX_TRIES - tries };
    }
    recordPassed(tx, actor.uid, profile, at);
    tx.delete(ref);
    recordAudit(tx, audit, null, { action: 'signin.codeAccepted', entityType: 'user', entityId: actor.uid, after: { authTime: at } });
    return { done: true as const, recorded: true };
  },
  syncIfRecorded,
  { open: SCOPED, beforeSecondStep: BEFORE, limit: SIGNIN_LIMITS.verifyCode },
);

// ------------------------------------------------------------------ the maintenance job

const markerRef = () => db.doc('platform/secondStep');

/**
 * Run by the maintenance job: once the list of roles that ask for the step differs from the one last marked for (and
 * so once after the release that brought the step), everyone it may concern is marked for a claims sync
 * (`claimsStale`, which the same job's `syncStaleClaims` then works through): Super Admins, holders of a ready-made
 * role in some organization that asks for it, and those the old list asked it of. Their tokens then carry `s2` and
 * their profiles the answer for today's list. Until then the action pipeline already asks them for the step (from the
 * profile and the token's roles, core/secondStep.ts); the rules ask once the token says so. Resolves to how many
 * people were marked (0 when nothing changed).
 */
export async function markForSecondStep(): Promise<number> {
  const marker = await markerRef().get();
  if (marker.get('roles') === STEP_ROLES_KEY) return 0;
  const [admins, asked, orgs] = await Promise.all([
    db.collection('users').where('platformRoles', 'array-contains', 'SUPER_ADMIN').select().get(),
    db.collection('users').where('secondStep.needed', '==', true).select().get(),
    db.collection('orgs').select().get(),
  ]);
  const uids = new Set([...admins.docs, ...asked.docs].map((d) => d.id));
  for (const org of orgs.docs) {
    const held = await db.collectionGroup('memberships').where('orgId', '==', org.id).select('roles', 'customPerms', 'customStep', 'status').get();
    for (const m of held.docs) {
      const uid = m.ref.parent.parent?.id;
      // Roles of an organization's own count too (D96): one that gives a sensitive permission asks for the step.
      if (uid && membershipAsks(m.data() as Membership)) uids.add(uid);
    }
  }
  // An update, not a set: a membership without a profile must not get a profile made of this flag alone.
  const missing = (e: unknown) => {
    if ((e as { code?: unknown }).code !== 5) throw e;
  };
  const list = [...uids];
  for (let i = 0; i < list.length; i += 50) {
    await Promise.all(list.slice(i, i + 50).map((uid) => db.doc(`users/${uid}`).update({ claimsStale: true }).catch(missing)));
  }
  await markerRef().set({ roles: STEP_ROLES_KEY, marked: list.length, at: FieldValue.serverTimestamp() });
  logger.info('signin: marked for a claims sync after the second step’s roles changed', { roles: STEP_ROLES_KEY, marked: list.length });
  return list.length;
}
