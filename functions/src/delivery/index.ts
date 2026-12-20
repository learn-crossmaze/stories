// Home delivery: requests, dispatch (own staff, other couriers, courier apps
// such as Porter), the rider's run, returns at the branch (docs/DELIVERY.md).
import { inModule } from '../core/modules.js';
import * as courier from './courierBooking.js';
import * as fees from './fees.js';
import * as handover from './handover.js';
import * as maps from './maps.js';
import * as member from './member.js';
import * as lists from './orderQueries.js';
import * as orders from './orders.js';
import * as settings from './settings.js';
import { handleDeliveryWebhook as webhook } from './webhook.js';

/** Staff actions (circulation router): Home delivery, and address search with Google Maps under Delivery maps (core/modules.ts). */
export const routes = {
  ...inModule('deliveries', {
    'deliveries-settings': settings.settings,
    'deliveries-saveSettings': settings.saveSettings,
    'deliveries-create': orders.create,
    'deliveries-list': lists.list,
    'deliveries-counts': lists.counts,
    'deliveries-get': lists.get,
    'deliveries-mine': lists.mine,
    'deliveries-dispatch': orders.dispatch,
    'deliveries-quote': courier.quote,
    'deliveries-book': courier.book,
    'deliveries-sync': courier.sync,
    'deliveries-report': orders.report,
    'deliveries-receive': orders.receive,
    'deliveries-cancel': orders.cancel,
    'deliveries-recordFee': fees.recordFee,
    'deliveries-feesWithRiders': fees.withRiders,
    'deliveries-handInFees': fees.handInFees,
    'deliveries-planRun': maps.planRun,
    'deliveries-checkCode': handover.checkCode,
    'deliveries-confirmHandover': handover.confirmHandover,
  }),
  ...inModule('deliveryMaps', {
    'deliveries-searchAddress': maps.searchAddress,
    'deliveries-placeAddress': maps.placeAddress,
  }),
};

/** Member self-service (members router): Home delivery, and Delivery maps for address search. */
export const memberRoutes = {
  ...inModule('deliveries', {
    'me-requestDelivery': member.requestDelivery,
    'me-cancelDelivery': member.cancelByMember,
    'me-handoverCode': handover.codeForMember,
  }),
  ...inModule('deliveryMaps', {
    'me-searchAddress': maps.searchAddressForMember,
    'me-placeAddress': maps.placeAddressForMember,
  }),
};

export const handleDeliveryWebhook = webhook;
