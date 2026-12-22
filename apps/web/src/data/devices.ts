// Scanner phones and USB scanners (docs/DEVICES.md): Devices' lists and their actions, a phone pairing itself and
// telling StoryMaze its Scan screen is open, and how a scanned code is read.
import { call, command } from './api';
import { cardPrefixOf, newKioskSecret, TEST_CARD } from './kiosk';
import { keepScanPairing, keepScanPhoneKey, pendingScanPairing } from './scanPhoneStore';

export type ScanPhoneStatus = 'WAITING' | 'ACTIVE' | 'REVOKED';
export interface StaffRef {
  uid: string;
  name: string;
}

export interface ScanPhone {
  scanPhoneId: string;
  name: string;
  branchId: string;
  status: ScanPhoneStatus;
  /** Given to one person (only they use it), or null: anyone working at the branch may. */
  givenTo: StaffRef | null;
  pairExpiresAt: string | null;
  pairedAt: string | null;
  pairedBy: StaffRef | null;
  lastSeenAt: string | null;
  lastSeenBy: StaffRef | null;
  createdAt: string | null;
  createdBy: StaffRef | null;
  revokedAt: string | null;
  revokeReason: string | null;
}

export interface ScanPairLink {
  orgId: string;
  scanPhoneId: string;
  token: string;
  expiresAt: string;
}

export const listScanPhones = async (orgId: string, branchId: string) => (await call<{ phones: ScanPhone[] }>('scanPhones-list', { orgId, branchId })).phones;
export const scanPhoneStaff = async (orgId: string, branchId: string) => (await call<{ staff: StaffRef[] }>('scanPhones-staff', { orgId, branchId })).staff;
export const createScanPhone = (orgId: string, branchId: string, name: string, givenToUid: string | null) =>
  command<{ scanPhoneId: string; pairExpiresAt: string }>('scanPhones-create', { orgId, branchId, name, givenToUid });
export const scanPhonePairLink = (orgId: string, scanPhoneId: string) => call<ScanPairLink>('scanPhones-pairLink', { orgId, scanPhoneId });
export const pairScanPhoneAgain = (orgId: string, scanPhoneId: string) => command('scanPhones-pairAgain', { orgId, scanPhoneId });
export const updateScanPhone = (orgId: string, scanPhoneId: string, name: string, givenToUid: string | null) => command('scanPhones-update', { orgId, scanPhoneId, name, givenToUid });
export const revokeScanPhone = (orgId: string, scanPhoneId: string, reason: string) => command('scanPhones-revoke', { orgId, scanPhoneId, reason });
export const deleteScanPhone = (orgId: string, scanPhoneId: string, reason: string) => command('scanPhones-delete', { orgId, scanPhoneId, reason });

/** The link a phone opens (or scans as a QR code) to pair: it keeps it until someone signs in on it. */
export const scanPairUrl = (link: Pick<ScanPairLink, 'orgId' | 'scanPhoneId' | 'token'>, origin = window.location.origin) => `${origin}/scan-pair#${link.orgId}.${link.scanPhoneId}.${link.token}`;

/** What the phone is told about itself. */
export interface ThisPhone {
  orgId: string;
  scanPhoneId: string;
  name: string;
  branchId: string;
  givenTo: StaffRef | null;
}

/**
 * Pairs this phone from the link it kept, for the person now signed in: it makes its own secret and keeps the key.
 * The link is forgotten either way (a refused one would only be refused again).
 */
export async function pairThisPhone(): Promise<ThisPhone | null> {
  const link = pendingScanPairing();
  if (!link) return null;
  const secret = newKioskSecret();
  try {
    const phone = await command<ThisPhone>('scanPhones-pair', { ...link, secret });
    keepScanPhoneKey(`${link.orgId}.${link.scanPhoneId}.${secret}`);
    return phone;
  } finally {
    keepScanPairing(null);
  }
}

/** The Scan screen is open on this phone: who it is for, at which branch (refused PHONE_OFF once it no longer works). */
export const phoneSeen = (key: { orgId: string; scanPhoneId: string; secret: string }) => command<ThisPhone>('scanPhones-seen', key);

// ---------------------------------------------------------------- USB and Bluetooth scanners

export type Connection = 'USB' | 'BLUETOOTH';
export type TestResult = 'READS_QR' | 'BARCODES_ONLY';

export interface UsbScanner {
  usbScannerId: string;
  name: string;
  branchId: string;
  connection: Connection;
  desk: string;
  model: string;
  asset: { assetId: string; tag: string; name: string } | null;
  lastTest: { result: TestResult; at: string; by: StaffRef } | null;
  createdAt: string | null;
}

export interface UsbScannerInput {
  usbScannerId?: string | null;
  name: string;
  connection: Connection;
  desk: string;
  model: string;
  assetId: string | null;
}

export const listUsbScanners = async (orgId: string, branchId: string) => (await call<{ scanners: UsbScanner[] }>('usbScanners-list', { orgId, branchId })).scanners;
export const scannerAssets = async (orgId: string, branchId: string) => (await call<{ assets: { assetId: string; tag: string; name: string }[] }>('usbScanners-assets', { orgId, branchId })).assets;
export const saveUsbScanner = (orgId: string, branchId: string, input: UsbScannerInput) => command<{ usbScannerId: string }>('usbScanners-save', { orgId, branchId, ...input });
export const removeUsbScanner = (orgId: string, usbScannerId: string, reason: string) => command('usbScanners-remove', { orgId, usbScannerId, reason });
export const recordScannerTest = (orgId: string, usbScannerId: string, result: TestResult) => command('usbScanners-recordTest', { orgId, usbScannerId, result });

// ---------------------------------------------------------------- what a scan is

/**
 * What a scanned code is, as far as its text tells: a staff card (new or printed before the StoryMaze name), the
 * kiosk test card, or something to look up (a member card or a book's label, both QR codes of their code).
 */
export type ScannedKind = 'STAFF_CARD' | 'OLD_STAFF_CARD' | 'TEST_CARD' | 'LOOK_UP' | 'EMPTY';

export function scannedKind(text: string): ScannedKind {
  const value = text.trim();
  if (!value) return 'EMPTY';
  if (value === TEST_CARD) return 'TEST_CARD';
  const prefix = cardPrefixOf(value);
  if (prefix) return prefix === 'STORYMAZE-STAFF:' ? 'STAFF_CARD' : 'OLD_STAFF_CARD';
  return 'LOOK_UP';
}
