// Members, guardians and member self-service (members router).
import { inModule } from '../core/modules.js';
import * as del from './delete.js';
import * as me from './me.js';
import * as members from './members.js';
import * as notes from './notes.js';

/** Each action's module (core/modules.ts): members and their memberships are the core. */
export const routes = {
  ...inModule('core', {
    'members-register': members.register,
    'members-update': members.update,
    'members-revealAadhaar': members.revealAadhaar,
    'members-setStatus': members.setStatus,
    'members-indexList': members.indexList,
    // Notes on a member's record (dated and signed; the author may change one for 15 minutes).
    'members-addNote': notes.add,
    'members-editNote': notes.edit,
    'members-removeNote': notes.remove,
    // Deleting a member added by mistake (Super Admins, core/recordDelete.ts).
    'members-deletePlan': del.deletePlan,
    'members-delete': del.deleteMember,
    // Member self-service (ownership-checked).
    'me-overview': me.overview,
    'me-joinOptions': me.joinOptions,
    'me-join': me.join,
    'me-addChild': me.addChild,
    'me-subscribe': me.subscribe,
    'me-upgradeQuote': me.upgradeQuoteForMember,
    'me-upgrade': me.upgrade,
    'me-cancelPending': me.cancelPending,
    // Their receipts (core billing) and the tax invoices issued to them (kept downloadable whatever is switched on).
    'me-receipt': me.receipt,
    'me-invoice': me.invoice,
  }),
  ...inModule('onlinePayments', {
    'me-pay': me.pay,
    'me-checkPayment': me.checkPayment,
  }),
  ...inModule('reservations', {
    'me-reserve': me.reserve,
    'me-cancelReservation': me.cancelReservationByMember,
  }),
};
