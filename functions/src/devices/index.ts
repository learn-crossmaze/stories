// Scanner phones and USB scanners (docs/DEVICES.md): the phones paired as scanners with the Scan screen's own two
// actions, and the branches' lists of USB and Bluetooth scanners. The attendance kiosks on the same Devices page are
// HR's (hr/kiosk.ts).
import { inModule } from '../core/modules.js';
import * as phones from './phones.js';
import * as usb from './usb.js';

/** Staff actions (admin router), all of Scanner phones and USB scanners (core/modules.ts). */
export const routes = inModule('scanners', {
  'scanPhones-create': phones.create,
  'scanPhones-pairLink': phones.pairLink,
  'scanPhones-pairAgain': phones.pairAgain,
  'scanPhones-update': phones.update,
  'scanPhones-revoke': phones.revoke,
  'scanPhones-delete': phones.remove,
  'scanPhones-list': phones.list,
  'scanPhones-staff': phones.staffChoices,
  'scanPhones-pair': phones.pair,
  'scanPhones-seen': phones.seen,
  'usbScanners-save': usb.save,
  'usbScanners-remove': usb.remove,
  'usbScanners-recordTest': usb.recordTest,
  'usbScanners-list': usb.list,
  'usbScanners-assets': usb.assetChoices,
});
