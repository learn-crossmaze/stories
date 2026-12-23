// What a scanner phone keeps in its browser (docs/DEVICES.md §2): the pairing link it opened, until someone signs in
// and it pairs, and then its key. Nothing else imports here, so the sign-in gate can ask whether a pairing waits
// without loading the console.
import type { Permission } from '../generated/rbac';

/**
 * The rights of the Scan screen (any one of them): its menu item's (admin/nav.ts), and the server's for pairing and
 * using a phone (functions/src/devices/model.ts). Someone with none of them is never sent there to pair.
 */
export const SCAN_SCREEN_PERMS: readonly Permission[] = ['loans.issue', 'loans.return', 'copies.manage', 'books.transfer'];

/** A pairing link opened on this phone, waiting for someone to sign in: `orgId.scanPhoneId.token`. */
export const SCAN_PAIRING_STORE = 'storymaze.scanPhonePairing';
/** This phone's key once paired: `orgId.scanPhoneId.secret`. */
export const SCAN_PHONE_STORE = 'storymaze.scanPhone';

const ID = /^[\w-]{1,128}$/;
const TOKEN = /^[0-9a-f]{64}$/;
const SECRET = /^[\w-]{43}$/;

const read = (store: string) => {
  try {
    return localStorage.getItem(store);
  } catch {
    return null;
  }
};
const write = (store: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(store);
    else localStorage.setItem(store, value);
  } catch {
    // Private browsing without storage: the phone pairs again next time.
  }
};

/** The three parts of a pairing link (`org.phone.token`), or null when it is not one. */
export function pairingParts(text: string): { orgId: string; scanPhoneId: string; token: string } | null {
  const [orgId, scanPhoneId, token, ...rest] = text.trim().split('.');
  return !rest.length && ID.test(orgId ?? '') && ID.test(scanPhoneId ?? '') && TOKEN.test(token ?? '') ? { orgId, scanPhoneId, token } : null;
}

/** The three parts of a phone's key (`org.phone.secret`), or null. */
export function phoneKeyParts(text: string | null): { orgId: string; scanPhoneId: string; secret: string } | null {
  const [orgId, scanPhoneId, secret, ...rest] = (text ?? '').split('.');
  return !rest.length && ID.test(orgId ?? '') && ID.test(scanPhoneId ?? '') && SECRET.test(secret ?? '') ? { orgId, scanPhoneId, secret } : null;
}

export const pendingScanPairing = () => pairingParts(read(SCAN_PAIRING_STORE) ?? '');
export const keepScanPairing = (link: string | null) => write(SCAN_PAIRING_STORE, link);
export const scanPhoneKey = () => phoneKeyParts(read(SCAN_PHONE_STORE));
export const keepScanPhoneKey = (key: string | null) => write(SCAN_PHONE_STORE, key);
