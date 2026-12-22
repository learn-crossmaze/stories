// Where check-in kiosks keep their records, and the checks every kiosk file shares (docs/HRMS.md §8, "Check-in kiosk").
// Kept apart from the actions so pairing (kioskPair.ts), scans (kioskScans.ts) and the console's actions (kiosk.ts)
// don't import one another.
import { timingSafeEqual } from 'node:crypto';

import type { DocumentSnapshot } from 'firebase-admin/firestore';

import { AppError } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { keyedDigest, readSecret, SealedValueError } from '../core/secrets.js';

export const kiosksCol = (orgId: string) => db.collection(`orgs/${orgId}/kiosks`);
export const pinRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/kioskPins/${employeeId}`);
/**
 * Each card scan a kiosk sent with its own id (`{kioskId}_{scanId}`): what it did, when it was made and received,
 * whether it was kept offline, its photo while kept, and the early-leave reason given. A scan sent again is a replay.
 */
export const kioskScansCol = (orgId: string) => db.collection(`orgs/${orgId}/kioskScans`);
export const kioskScanRef = (orgId: string, kioskId: string, scanId: string) => kioskScansCol(orgId).doc(`${kioskId}_${scanId}`);

/** A PIN's keyed digest, bound to the person: the same PIN of two people gives two digests. */
export const pinDigest = (orgId: string, employeeId: string, pin: string) => keyedDigest(`${orgId}/${employeeId}/${pin}`, 'kiosk-pin');

/** The same refusal however a key is wrong: unknown, switched off, damaged. */
export const kioskOff = () => new AppError('KIOSK_OFF');

/** A kiosk not heard from in this long, while it should be awake, is quiet (the Devices page and the alerts). */
export const QUIET_MINUTES = 15;

/** The kiosk's secret as stored (opened), or null: none (switched off, waiting to be paired) or damaged. */
export function kioskSecret(kiosk: DocumentSnapshot): string | null {
  if (!kiosk.exists || kiosk.get('status') !== 'ACTIVE') return null;
  try {
    return readSecret(kiosk, 'token');
  } catch (e) {
    if (e instanceof SealedValueError) return null;
    throw e;
  }
}

/** Whether `secret` is the kiosk's sealed one (constant time). A kiosk switched off or waiting to be paired has none. */
export function keyMatches(kiosk: DocumentSnapshot, secret: string): boolean {
  const stored = kioskSecret(kiosk);
  if (!stored) return false;
  const a = Buffer.from(stored);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
