import { StateMachine } from '../core/stateMachine.js';

export const SCAN_PHONE_STATUSES = ['WAITING', 'ACTIVE', 'REVOKED', 'DELETED'] as const;
export type ScanPhoneStatus = (typeof SCAN_PHONE_STATUSES)[number];

/** A branch or staff phone set up as a scanner (devices/phones.ts; docs/DEVICES.md §2). */
export const scanPhoneMachine = new StateMachine<ScanPhoneStatus>({
  name: 'scanPhone',
  title: 'scanner phone',
  collection: 'orgs/{orgId}/scanPhones',
  summary:
    'A branch phone, or one given to a member of staff, that opens the Scan screen. A manager adds it from any computer and it waits to be paired: ' +
    'someone signed in on the phone opens a pairing link that works once, for 30 minutes, and the phone keeps its own key. Pairing never replaces ' +
    'signing in: every lending action still needs the rights of the person signed in on the phone. Switching it off or pairing it again stops ' +
    'its key at once; a phone not in use may be deleted.',
  states: { WAITING: 'waiting to be paired', ACTIVE: 'in use', REVOKED: 'switched off', DELETED: 'deleted' },
  initial: ['WAITING'],
  transitions: [
    {
      from: 'WAITING',
      to: 'ACTIVE',
      note: 'Someone allowed to use it (the person it is given to), signed in on the phone, opened its pairing link in time.',
      permission: 'books.view',
      action: 'phone.pair',
    },
    { from: 'ACTIVE', to: 'WAITING', note: 'Paired again (a new or reset phone): its old key stops at once and a new link is made.', permission: 'devices.manage', action: 'phone.pairAgain' },
    { from: 'REVOKED', to: 'WAITING', note: 'Switched on again with a new pairing link.', permission: 'devices.manage', action: 'phone.pairAgain' },
    { from: 'ACTIVE', to: 'REVOKED', note: 'Switched off, with the reason (lost, broken, replaced): its key stops working at once.', permission: 'devices.manage', action: 'phone.revoke' },
    { from: 'WAITING', to: 'REVOKED', note: 'Switched off before it was paired: its link stops working.', permission: 'devices.manage', action: 'phone.revoke' },
    { from: 'WAITING', to: 'DELETED', note: 'Deleted with a reason (a set-up never used): it leaves the list.', permission: 'devices.manage', action: 'phone.delete' },
    { from: 'REVOKED', to: 'DELETED', note: 'Deleted with a reason (an old phone): it leaves the list.', permission: 'devices.manage', action: 'phone.delete' },
  ],
});

export const USB_SCANNER_STATUSES = ['IN_USE', 'REMOVED'] as const;
export type UsbScannerStatus = (typeof USB_SCANNER_STATUSES)[number];

/** A USB or Bluetooth barcode scanner listed at a branch (devices/usb.ts; docs/DEVICES.md §3). */
export const usbScannerMachine = new StateMachine<UsbScannerStatus>({
  name: 'usbScanner',
  title: 'USB or Bluetooth scanner',
  collection: 'orgs/{orgId}/usbScanners',
  summary:
    'A scanner that types what it reads into the computer it is plugged into or paired with. Only listed (a scanner cannot report itself): its name, ' +
    'USB or Bluetooth, the desk it is at, its asset in the register and whether a test showed it reads QR codes. Removed from the list with a reason ' +
    'once it is gone.',
  states: { IN_USE: 'in use', REMOVED: 'removed from the list' },
  initial: ['IN_USE'],
  transitions: [{ from: 'IN_USE', to: 'REMOVED', note: 'No longer used (with a reason): it leaves the list.', permission: 'devices.manage', action: 'scanner.remove' }],
});
