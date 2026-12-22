// Pairing a check-in kiosk (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D140). A manager adds a kiosk from
// any computer (Devices → Attendance kiosks): it waits to be paired, with a link that works once, for 30 minutes. The
// tablet opens the link (or scans its QR code): nobody signs in on it. Its browser makes its own 32-byte secret and
// sends it with the link's token; the server keeps the secret sealed (D23) and the tablet keeps
// `{orgId}.{kioskId}.{secret}` as its key, as before. The key never travels from the server to the tablet.
//
// The link's token is never stored: it is worked out from the kiosk and the number of its link with the functions'
// key (as staff invitations are), so a new link (Pair again) makes every older one useless. Each try counts against
// hourly limits before anything else is read. A wrong, used, expired or replaced link gets one answer (PAIR_LINK_OFF).
// A tablet whose answer was lost on the way sends the same link and secret again and is told it is paired (a replay),
// never a second device.
import { timingSafeEqual } from 'node:crypto';

import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { recordAudit } from '../core/audit.js';
import { AppError, errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { cachedModules, moduleOffError, stateAt } from '../core/modules.js';
import { keyedDigest, sealSecret } from '../core/secrets.js';
import { kioskMachine } from '../machines/hr.js';
import { kioskAtBranch } from './attendancePlaces.js';
import type { Position } from './checkInArea.js';
import { keyMatches, kiosksCol } from './kioskStore.js';

/** How long a pairing link works. */
export const PAIR_MINUTES = 30;

/** A pairing link's token: worked out again whenever it is needed (never stored). */
export const pairToken = (orgId: string, kioskId: string, pairNo: number) => keyedDigest(`${orgId}/${kioskId}/${pairNo}`, 'kiosk-pair');

/** The fields of a new pairing link on a kiosk (the next number, and when it stops working). */
export const newPairing = (pairNo: number, now: number) => ({ pairNo, pairExpiresAt: Timestamp.fromMillis(now + PAIR_MINUTES * 60_000) });

const pairOff = () => new AppError('PAIR_LINK_OFF');

/** Whether `token` is the kiosk's current link's (constant time). */
function tokenMatches(orgId: string, kioskId: string, pairNo: unknown, token: string): boolean {
  if (typeof pairNo !== 'number') return false;
  const a = Buffer.from(pairToken(orgId, kioskId, pairNo));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The tablet pairs: in one transaction the link is checked (the kiosk waits to be paired, the token is its current
 * link's and still in time), the branch is active and has Check-in kiosks on, and (where the branch checks where staff
 * check in) the tablet is at the branch. The secret is kept sealed and the kiosk is in use from now on.
 */
export async function pairKiosk(
  pair: { orgId: string; kioskId: string; token: string },
  secret: string,
  where: Position | null | undefined,
  now = Date.now(),
): Promise<{ orgId: string; kioskId: string; replayed: boolean }> {
  const { orgId, kioskId, token } = pair;
  const ref = kiosksCol(orgId).doc(kioskId);
  return db.runTransaction(async (tx: Transaction) => {
    const kiosk = await tx.get(ref);
    if (!kiosk.exists || !tokenMatches(orgId, kioskId, kiosk.get('pairNo'), token)) throw pairOff();
    // The same tablet again (its answer was lost): already paired with this very link and secret.
    if (kiosk.get('status') === 'ACTIVE' && kiosk.get('pairedNo') === kiosk.get('pairNo') && keyMatches(kiosk, secret)) return { orgId, kioskId, replayed: true };
    const expires = kiosk.get('pairExpiresAt') as Timestamp | null | undefined;
    if (kiosk.get('status') !== 'WAITING' || !expires || expires.toMillis() < now) throw pairOff();
    const branchId = kiosk.get('branchId') as string;
    const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
    if (!branch.exists || branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'This branch is archived: its kiosks no longer work.');
    const state = stateAt(await cachedModules(orgId), 'kiosk', branchId);
    if (state !== 'ON') throw moduleOffError('kiosk', state, true);
    const at = await kioskAtBranch(tx, orgId, branch, where, 'SETUP');
    tx.update(ref, {
      status: kioskMachine.assert(kiosk.get('status') as string, 'ACTIVE'),
      token: sealSecret(secret, ref, 'token'),
      pairedAt: Timestamp.fromMillis(now),
      pairedNo: kiosk.get('pairNo') as number,
      pairExpiresAt: null,
      lastSeenAt: Timestamp.fromMillis(now),
      quietAlertAt: null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: `kiosk:${kioskId}`, actorEmail: null }, orgId, {
      action: 'kiosk.pair',
      entityType: 'kiosk',
      entityId: kioskId,
      branchId,
      before: { status: 'WAITING' },
      after: { status: 'ACTIVE', ...(at ? { distanceM: at.distanceM } : {}) },
    });
    return { orgId, kioskId, replayed: false };
  });
}
