// Scanner phones and USB scanners (docs/DEVICES.md): where they are kept, how a phone's pairing link and key are checked,
// and how each is shown on Devices. Kept apart from the actions so phones.ts and usb.ts share it without importing
// each other.
import { timingSafeEqual } from 'node:crypto';

import { type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { AppError, errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { keyedDigest } from '../core/secrets.js';
import type { StaffRef } from '../core/staff.js';
import type { Permission } from '../generated/rbac.js';
import type { ScanPhoneStatus, UsbScannerStatus } from '../machines/devices.js';

export const scanPhonesCol = (orgId: string) => db.collection(`orgs/${orgId}/scanPhones`);
export const usbScannersCol = (orgId: string) => db.collection(`orgs/${orgId}/usbScanners`);

/** How long a phone's pairing link works (as a kiosk's). */
export const PAIR_MINUTES = 30;
/** The secret part of a phone's key: 32 random bytes made by the phone's browser when it pairs, base64url. */
export const PHONE_SECRET = /^[\w-]{43}$/;
/** A phone's "last seen" is written at most this often by the same person (the Scan screen tells StoryMaze every few minutes). */
export const SEEN_EVERY_MS = 2 * 60_000;
/** Phones, or USB scanners, one branch lists: far above any branch. */
export const BRANCH_DEVICES_MAX = 200;
/**
 * The rights of the Scan screen (any one of them, at the phone's branch): the same as its page in the console
 * (apps/web/src/admin/nav.ts), so whoever may pair or use a phone can also open the screen it pairs on.
 */
export const SCAN_SCREEN_PERMS = ['loans.issue', 'loans.return', 'copies.manage', 'books.transfer'] as const satisfies readonly Permission[];

/** A pairing link's token: worked out again whenever it is needed (never stored), so a new link makes older ones useless. */
export const pairToken = (orgId: string, phoneId: string, pairNo: number) => keyedDigest(`${orgId}/${phoneId}/${pairNo}`, 'scan-phone-pair');
/** What is kept of a phone's secret: its keyed digest (the phone shows it each time; nobody can work it back). */
export const keyDigest = (orgId: string, phoneId: string, secret: string) => keyedDigest(`${orgId}/${phoneId}/${secret}`, 'scan-phone-key');

/** The fields of a new pairing link on a phone (its number, and when it stops working). */
export const newPairing = (pairNo: number, now: number) => ({ pairNo, pairExpiresAt: Timestamp.fromMillis(now + PAIR_MINUTES * 60_000) });

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Whether `token` is the phone's current link's (constant time). */
export function tokenMatches(phone: DocumentSnapshot, orgId: string, token: string): boolean {
  const pairNo = phone.get('pairNo') as unknown;
  return typeof pairNo === 'number' && same(pairToken(orgId, phone.id, pairNo), token);
}

/** Whether `secret` is the key of this phone while it is in use (constant time). */
export function phoneKeyMatches(phone: DocumentSnapshot, orgId: string, secret: string): boolean {
  const kept = phone.get('keyDigest') as unknown;
  return phone.get('status') === 'ACTIVE' && typeof kept === 'string' && same(kept, keyDigest(orgId, phone.id, secret));
}

/** The same refusal however a phone's key is wrong: unknown, switched off, paired again, deleted. */
export const phoneOff = () => new AppError('PHONE_OFF');

/** An active branch, read in the transaction, or a refusal. */
export async function activeBranch(tx: Transaction, orgId: string, branchId: string) {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'This branch is archived: its devices no longer work.');
  return branch;
}

const iso = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : null);

/** A scanner phone as Devices shows it (never its key's digest). */
export function phoneView(p: DocumentSnapshot) {
  return {
    scanPhoneId: p.id,
    name: p.get('name') as string,
    branchId: p.get('branchId') as string,
    status: p.get('status') as ScanPhoneStatus,
    /** Given to one person (only they use it), or null: a branch phone anyone working there may use. */
    givenTo: (p.get('givenTo') as StaffRef | null | undefined) ?? null,
    pairExpiresAt: iso(p.get('pairExpiresAt')),
    pairedAt: iso(p.get('pairedAt')),
    pairedBy: (p.get('pairedBy') as StaffRef | null | undefined) ?? null,
    lastSeenAt: iso(p.get('lastSeenAt')),
    lastSeenBy: (p.get('lastSeenBy') as StaffRef | null | undefined) ?? null,
    createdAt: iso(p.get('createdAt')),
    createdBy: (p.get('createdBy') as StaffRef | null | undefined) ?? null,
    revokedAt: iso(p.get('revokedAt')),
    revokeReason: (p.get('revokeReason') as string | null | undefined) ?? null,
  };
}

export const CONNECTIONS = ['USB', 'BLUETOOTH'] as const;
export type Connection = (typeof CONNECTIONS)[number];
/** What a test on the "Test a scanner" screen showed: it reads QR codes (as every card and label needs), or barcodes only. */
export const TEST_RESULTS = ['READS_QR', 'BARCODES_ONLY'] as const;
export type TestResult = (typeof TEST_RESULTS)[number];

/** A USB or Bluetooth scanner as Devices lists it. */
export function usbView(s: DocumentSnapshot) {
  return {
    usbScannerId: s.id,
    name: s.get('name') as string,
    branchId: s.get('branchId') as string,
    status: s.get('status') as UsbScannerStatus,
    connection: s.get('connection') as Connection,
    desk: (s.get('desk') as string | undefined) ?? '',
    model: (s.get('model') as string | undefined) ?? '',
    /** Its asset in the register (the tag kept as it was when linked; the asset page has the rest). */
    asset: (s.get('asset') as { assetId: string; tag: string; name: string } | null | undefined) ?? null,
    lastTest: (s.get('lastTest') as { result: TestResult; at: string; by: StaffRef } | null | undefined) ?? null,
    createdAt: iso(s.get('createdAt')),
  };
}
