// Opening a password (docs/VAULT.md §3, D82, D161): the one place a secret sealed with core/secrets.ts is returned to a
// browser, and only with a code emailed to the person for that opening. Every opening needs a fresh code, even right
// after signing in or opening the same password a minute before (the owner's words for LITMUS: "opened only after
// the email OTP again"):
//
//   1. `vault-sendCode` emails a 6-digit code to the address on the person's StoryMaze profile, naming the password
//      and where it is. It works for CODE_MINUTES, for MAX_TRIES wrong tries, once, for that person and that entry
//      alone; a newer code replaces the older one. Only a keyed digest of it is kept (`vaultCodes/{uid}`).
//   2. `vault-open` checks the code and uses it up, opens the sealed secrets, records the opening (`vaultShows`, the
//      entry's count, an audit entry with no details) and returns the secrets, once, only after all that committed.
//
// Both are queries, never commands: a command's result is kept for its replays (core/callable.ts), so a replay would
// show a password again without a new code, and the code itself would be kept in a stored result. Like the second
// sign-in step's code (platform/secondStep.ts), the code exists only in the sending call's memory and the email.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { UserProfile } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { isSealed, keyedDigest, openSecret, SealedValueError } from '../core/secrets.js';
import { stepDone, stepNeededFor } from '../core/secondStep.js';
import { staffOf } from '../core/staff.js';
import { emailSettingsRef, emailSetUp, loadEmailSender, maskEmail } from '../messaging/email.js';
import { EmailError } from '../messaging/emailProvider.js';
import { renderEmail } from '../messaging/emailRender.js';
import { accessTo, CODES_PER_HOUR, codeRef, EXTRA_FIELD, loadEntry, mayOpen, OPENS_PER_HOUR, secretRef, showsCol, VALUE_FIELD } from './model.js';

/** How long a code works, how many wrong tries it takes, and how long the page shows an opened password. */
export const CODE_MINUTES = 5;
export const MAX_TRIES = 5;
export const SHOW_SECONDS = 60;

const NOT_SHARED = 'This password isn’t shared with you. Ask the branch owner.';
const NO_CODE = 'No code is waiting for this password. Ask for a new code.';

/** Wording of the code's email. Not an event of the notification registry: it is sent at once, never queued. */
const SUBJECT = 'Your code to open a password in StoryMaze';
const BODY = [
  'Hello,',
  'Your code to open the password of "{{entry}}" ({{place}}) is {{code}}',
  `It works for ${CODE_MINUTES} minutes, once, for this password only.`,
  "If you didn't ask to open it, someone may be using your account: change your password, and tell the branch owner.",
].join('\n\n');

/** What a code's document holds (never the code). */
interface Challenge {
  uid: string;
  entryId: string;
  /** keyedDigest of the code, with the organisation, the person, the entry and the nonce. */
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

const digest = (orgId: string, c: Pick<Challenge, 'uid' | 'entryId' | 'nonce'>, code: string) => keyedDigest(`${orgId}:${c.uid}:${c.entryId}:${c.nonce}:${code}`, 'vault-code');

function codeMatches(orgId: string, c: Challenge, code: string): boolean {
  const given = Buffer.from(digest(orgId, c, code), 'hex');
  const stored = Buffer.from(c.codeHash, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}

const target = z.strictObject({ orgId: id, vaultEntryId: id });

/** Where an entry is, for the email: its branch's name, or the organisation. */
async function placeName(orgId: string, branchId: string | null): Promise<string> {
  if (branchId === null) return 'the whole organisation';
  const b = await db.doc(`orgs/${orgId}/branches/${branchId}`).get();
  return (b.get('name') as string | undefined) ?? 'the branch';
}

/**
 * Emails a code that opens one entry, to someone who may open it (who keeps the vault or holds `vault.reveal` at its
 * place, or with whom it is shared there). Refused for an archived entry, while email is not set up (no code could
 * reach them: EMAIL_NOT_CONFIGURED) and for an account with no email address. The code's document is written first,
 * so a code is never emailed that `vault-open` wouldn't take; if the email then fails, the document is taken back and
 * the person may ask again at once. At most CODES_PER_HOUR an hour per person.
 */
export const sendCode = query(
  'vault-sendCode',
  target,
  async ({ actor, input }) => {
    const { orgId, vaultEntryId } = input;
    const { entry } = await loadEntry(null, orgId, vaultEntryId);
    if (!mayOpen(await accessTo(actor, orgId, entry))) throw errors.forbidden(NOT_SHARED);
    if (entry.status !== 'ACTIVE') throw errors.conflict('VAULT_ARCHIVED');
    actor.assertDecided();
    const ref = codeRef(orgId, actor.uid);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const nonce = randomBytes(12).toString('base64url');
    const { to, challenge } = await db.runTransaction(async (tx) => {
      const [userSnap, emailSnap] = await tx.getAll(db.doc(`users/${actor.uid}`), emailSettingsRef());
      if (!emailSetUp(emailSnap)) throw errors.conflict('EMAIL_NOT_CONFIGURED', 'Email isn’t set up, so no code can be sent to open a password. A Super Admin sets it up in Master Control → Email.');
      const profile = userSnap.exists ? (userSnap.data() as UserProfile) : null;
      const address = typeof profile?.email === 'string' ? profile.email.trim() : '';
      if (!z.email().safeParse(address).success) throw errors.conflict('NO_EMAIL_ADDRESS');
      const now = Date.now();
      const c: Challenge = {
        uid: actor.uid,
        entryId: vaultEntryId,
        codeHash: digest(orgId, { uid: actor.uid, entryId: vaultEntryId, nonce }, code),
        nonce,
        sentTo: maskEmail(address),
        sentAt: Timestamp.fromMillis(now),
        expiresAt: Timestamp.fromMillis(now + CODE_MINUTES * 60_000),
        tries: 0,
        expireAt: Timestamp.fromMillis(now + 86_400_000),
      };
      // Replaces any earlier code, with its tries: one code per person at a time.
      tx.set(ref, c);
      return { to: address, challenge: c };
    });

    // Taken back only if it is still this code (a later one is left alone).
    const takeBack = () =>
      db
        .runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (snap.get('nonce') === nonce) tx.delete(ref);
        })
        .catch((e: unknown) => logger.warn('vault: could not take back a code that was not sent', { uid: actor.uid, error: e instanceof Error ? e.message : String(e) }));
    let sender;
    try {
      sender = await loadEmailSender();
    } catch (e) {
      await takeBack();
      throw e;
    }
    if (!sender) {
      await takeBack();
      throw errors.conflict('EMAIL_NOT_CONFIGURED');
    }
    const name = sender.settings.fromName ?? 'StoryMaze';
    const email = renderEmail({
      subject: SUBJECT,
      body: BODY,
      values: { code, entry: entry.name, place: await placeName(orgId, entry.branchId) },
      brand: { orgName: name, color: null, logoUrl: null },
    });
    try {
      await sender.provider.send({ to, fromAddress: sender.settings.fromAddress, fromName: name, ...email });
    } catch (e) {
      await takeBack();
      if (e instanceof EmailError) {
        logger.warn('vault: the code email failed', { uid: actor.uid, code: e.code, status: e.status });
        throw errors.conflict('EMAIL_ERROR', `The code couldn't be sent. ${e.message}`);
      }
      throw e;
    }
    // The emulators send nothing (the log-only provider): the code is in the log, so a password can be opened locally.
    if (sender.provider.kind === 'log') logger.info(`vault: code for ${challenge.sentTo} (emulators only): ${code}`);
    return { sentTo: challenge.sentTo, expiresAt: challenge.expiresAt.toMillis(), minutes: CODE_MINUTES, triesLeft: MAX_TRIES };
  },
  { limit: { perUser: CODES_PER_HOUR } },
);

type Outcome = { opened: true; value: string; extra: string | null } | { opened: false; triesLeft: number };

/**
 * Opens one entry with the code emailed for it: to someone who may open it at its place, once this sign-in has passed
 * the second step where their roles ask for it (checked here again on the profile as it is now, not only by the
 * pipeline). In one transaction the code is checked and used up, the secrets opened (ones that will not open are
 * refused with nothing recorded and the code kept), the opening recorded (who, which, when) and audited without
 * details; the secrets are returned only once that has committed. A wrong code is answered, not refused, so its try
 * is kept (`{ opened: false, triesLeft }`); the last wrong try uses the code up and is audited. A code for another
 * entry or person, used already, expired or out of tries opens nothing. Refused while the entry is archived and while
 * Passwords is Off where it is (core/modules.ts). At most OPENS_PER_HOUR tries an hour per person. Never logged: a
 * secret that will not open is logged by its place alone.
 */
export const open = query(
  'vault-open',
  target.extend({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Enter the 6 digits of the code.'),
  }),
  async ({ actor, input }) => {
    const { orgId, vaultEntryId } = input;
    const ref = codeRef(orgId, actor.uid);
    const sealedAt = secretRef(orgId, vaultEntryId);
    const outcome: Outcome = await db.runTransaction(async (tx) => {
      const { ref: entryRef, entry } = await loadEntry(tx, orgId, vaultEntryId);
      const access = await accessTo(actor, orgId, entry, tx);
      const [profileSnap, codeSnap, secret] = await tx.getAll(db.doc(`users/${actor.uid}`), ref, sealedAt);
      if (!mayOpen(access)) throw errors.forbidden(NOT_SHARED);
      actor.assertDecided();
      if (entry.status !== 'ACTIVE') throw errors.conflict('VAULT_ARCHIVED');
      const profile = profileSnap.exists ? (profileSnap.data() as UserProfile) : null;
      if ((await stepNeededFor(actor.uid, profile, tx)) && !stepDone(profile, actor.authTime)) throw errors.secondStepRequired();
      const challenge = codeSnap.exists ? (codeSnap.data() as Challenge) : null;
      if (!challenge || challenge.uid !== actor.uid) throw errors.conflict('NO_CODE', NO_CODE, 'code');
      if (challenge.entryId !== vaultEntryId) throw errors.conflict('NO_CODE', 'This code was sent to open another password. Ask for a new code for this one.', 'code');
      if (challenge.expiresAt.toMillis() <= Date.now()) throw errors.conflict('CODE_EXPIRED', undefined, 'code');
      if (challenge.tries >= MAX_TRIES) throw errors.conflict('CODE_TRIES_USED', undefined, 'code');
      const audit = { actorUid: actor.uid, actorEmail: actor.email };
      if (!codeMatches(orgId, challenge, input.code)) {
        const tries = challenge.tries + 1;
        tx.update(ref, { tries });
        if (tries >= MAX_TRIES) {
          recordAudit(tx, audit, orgId, { action: 'vault.codeLocked', entityType: 'vaultEntry', entityId: vaultEntryId, branchId: entry.branchId, after: { tries } });
        }
        return { opened: false, triesLeft: MAX_TRIES - tries };
      }
      // Opened before anything is written: secrets that do not open are refused with nothing recorded.
      const unseal = (field: string, required: boolean): string | null => {
        const stored: unknown = secret.get(field);
        if (!required && stored === undefined) return null;
        if (!isSealed(stored)) throw new SealedValueError(`The value of ${field} in ${sealedAt.path} is missing or not sealed.`);
        return openSecret(stored, sealedAt, field);
      };
      let value: string, extra: string | null;
      try {
        value = unseal(VALUE_FIELD, true)!;
        extra = unseal(EXTRA_FIELD, false);
      } catch (e) {
        if (!(e instanceof SealedValueError)) throw e;
        // The message names the place and field only (core/secrets.ts), never the value.
        logger.error(`vault-open: ${e.message}`, { path: sealedAt.path });
        throw errors.conflict('VAULT_UNREADABLE');
      }
      const by = staffOf(actor);
      // Used up: the same code opens nothing again.
      tx.delete(ref);
      tx.create(showsCol(orgId).doc(), { entryId: vaultEntryId, entryName: entry.name, branchId: entry.branchId, uid: actor.uid, by, at: FieldValue.serverTimestamp() });
      tx.update(entryRef, { shown: FieldValue.increment(1), lastShownBy: by, lastShownAt: FieldValue.serverTimestamp() });
      // No before or after: the audit keeps who opened which entry and when, nothing of what they saw.
      recordAudit(tx, audit, orgId, {
        action: 'vault.show',
        entityType: 'vaultEntry',
        entityId: vaultEntryId,
        branchId: entry.branchId,
      });
      return { opened: true, value, extra };
    });
    return outcome.opened ? { ...outcome, showSeconds: SHOW_SECONDS } : outcome;
  },
  { limit: { perUser: OPENS_PER_HOUR } },
);
