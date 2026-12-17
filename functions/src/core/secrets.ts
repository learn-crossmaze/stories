import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

import type { DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { defineSecret } from 'firebase-functions/params';

// Secrets a branch enters (its Razorpay key secret, its WhatsApp access token, a courier's API key) are stored sealed:
// AES-256-GCM with a key that lives in Secret Manager, never in Firestore. Security Rules already keep clients away
// from these documents; sealing keeps the values out of reach of anyone who sees the database another way (the
// console, an export, a backup). Each value is bound to its document and field as associated data, so a sealed value
// copied to another branch or field does not open. Keys and secrets stay write-only: screens only learn whether one
// is set (and, for those who configure them, the webhook URL and verify token a branch pastes into its courier or Meta).
//
// The same key, through a separate subkey, makes keyed digests: a value that must be compared but never read back
// (the Aadhaar duplicate index, a command's idempotency record) is kept as an HMAC, which nobody without the key can
// test guesses against. A plain SHA-256 of a 12-digit number is undone by trying them all.
//
// The key (`STORIES_SEALING_KEY`, 32 random bytes, base64) never changes: values sealed with it and the index entries
// keyed with it would no longer open or match. docs/DEPLOYMENT.md says how it is created.

/**
 * Bound to every function that seals, opens or digests (functions/src/index.ts; test/unit/secrets.test.ts checks). The
 * description is what a deploy shows when it asks for a missing key.
 */
export const SEALING_KEY = defineSecret('STORIES_SEALING_KEY', {
  description: `32 random bytes, base64. Make one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" and paste what it prints. Set it once and never change it (docs/DEPLOYMENT.md §0).`,
});

/** The prefix of a sealed value. Anything else in a secret field is plaintext saved before sealing (opened as is). */
const VERSION = 'v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;

interface Keys {
  raw: string;
  seal: Buffer;
  digest: Buffer;
}
let cached: Keys | null = null;

/**
 * The two subkeys, derived (HKDF-SHA-256) from the key in the environment: one for sealing, one for digests, so
 * neither use can stand in for the other. Read on each call, not when the module loads: tests and the one-off
 * migration set the key after importing.
 */
function keys(): Keys {
  const raw = process.env[SEALING_KEY.name]?.trim() ?? '';
  if (cached?.raw === raw) return cached;
  if (!raw) {
    throw new Error(`${SEALING_KEY.name} is not set: this function cannot seal or open secrets. Bind the secret to it (functions/src/index.ts) and create it before deploying (docs/DEPLOYMENT.md).`);
  }
  const master = Buffer.from(raw, 'base64');
  // Buffer.from skips characters that are not base64, so a mistyped key could still decode to 32 bytes: check the text.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw) || master.length !== 32) throw new Error(`${SEALING_KEY.name} must be 32 bytes, base64-encoded.`);
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), info, 32));
  cached = { raw, seal: derive('stories/seal/v1'), digest: derive('stories/digest/v1') };
  return cached;
}

/** Where a value belongs, as associated data: unambiguous whatever the document path holds. */
const boundTo = (ref: DocumentReference, field: string) => Buffer.from(JSON.stringify([ref.path, field]));

/** True for a value written by `sealSecret` (as opposed to plaintext saved before sealing, or nothing). */
export const isSealed = (value: unknown): value is string => typeof value === 'string' && value.startsWith(VERSION);

/** Seals `plain` for the field `field` (a dotted path) of the document `ref`; a fresh random IV each time. */
export function sealSecret(plain: string, ref: DocumentReference, field: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keys().seal, iv);
  cipher.setAAD(boundTo(ref, field));
  const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${VERSION}${Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64')}`;
}

/**
 * A stored value that does not open: damaged, sealed for another place, or sealed with another key. Kept apart from
 * a missing or malformed key (a plain Error), which is a deployment fault and never a value to enter again.
 */
export class SealedValueError extends Error {
  override name = 'SealedValueError';
}

/**
 * Opens a value sealed for this document and field. Throws a SealedValueError if it was changed, sealed for another
 * place, or sealed with another key: a value that looks sealed is never taken for plaintext.
 */
export function openSecret(stored: string, ref: DocumentReference, field: string): string {
  if (!isSealed(stored)) throw new SealedValueError(`The value of ${field} in ${ref.path} is not sealed.`);
  const text = stored.slice(VERSION.length);
  const buf = Buffer.from(text, 'base64');
  // Buffer.from skips what isn't base64 and stops at padding: only the exact text sealSecret writes is accepted.
  if (buf.length < IV_BYTES + TAG_BYTES || buf.toString('base64') !== text) throw new SealedValueError(`The sealed value of ${field} in ${ref.path} is damaged.`);
  const { seal } = keys();
  try {
    const decipher = createDecipheriv('aes-256-gcm', seal, buf.subarray(0, IV_BYTES));
    decipher.setAAD(boundTo(ref, field));
    decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    // Node says only "Unsupported state or unable to authenticate data": say which value, never what it holds.
    throw new SealedValueError(`The sealed value of ${field} in ${ref.path} does not open: it was changed, copied from elsewhere, or sealed with another key.`);
  }
}

/**
 * A secret field of a document, opened: null when it is missing or empty. Plaintext saved before sealing is
 * returned as it is (the next save of the settings seals it; so does the one-off migration, tools/sealSecrets.ts).
 */
export function readSecret(snap: DocumentSnapshot, field: string): string | null {
  const value: unknown = snap.get(field);
  if (typeof value !== 'string' || !value) return null;
  return isSealed(value) ? openSecret(value, snap.ref, field) : value;
}

/** A secret field as a settings page or its save sees it (inspectSecret). */
export interface InspectedSecret {
  /** The value, opened; null when there is none or it does not open. */
  value: string | null;
  /** A sealed value is stored but does not open (another key, copied from elsewhere, changed): it has to be entered again. */
  unopenable: boolean;
}

/**
 * Like readSecret, but a stored value that does not open counts as missing instead of failing (and is logged, by
 * place, never by value). For the settings pages and their saves only: after a change of key, a restore under
 * another key or a copy from elsewhere, the branch must still be able to see its settings and enter its keys again.
 * Everything that uses a secret (a payment, a message, a booking, a webhook) keeps readSecret and fails instead.
 */
export function inspectSecret(snap: DocumentSnapshot, field: string): InspectedSecret {
  try {
    return { value: readSecret(snap, field), unopenable: false };
  } catch (e) {
    if (!(e instanceof SealedValueError)) throw e;
    logger.warn(`${e.message} Treated as missing until it is entered again.`, { path: snap.ref.path, field });
    return { value: null, unopenable: true };
  }
}

/**
 * A keyed digest (HMAC-SHA-256, hex) of `value` for one `purpose`: the same value gives the same digest, so it can
 * be looked up or compared, but without the key nobody can test guesses against it. The purpose keeps digests made
 * for one use from matching those made for another.
 */
export function keyedDigest(value: string, purpose: string): string {
  return createHmac('sha256', keys().digest).update(`${purpose}\u0000${value}`).digest('hex');
}
