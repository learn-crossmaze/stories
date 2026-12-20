// The members' shop (docs/SHOP.md): items from the stock (stock/) ordered in the member area and paid online, or sold
// at the counter; orders got ready, put on a home delivery, handed over, cancelled and refunded.
import { inModule } from '../core/modules.js';
import * as member from './member.js';
import * as orders from './orders.js';

// Registers the shop's payment links with billing's webhook (core/gateways.ts) as the module loads.
import './online.js';

export { runShopJob } from './job.js';

/** Staff actions (shop router), all of the Members' shop (core/modules.ts). */
export const routes = inModule('shop', {
  'shop-orders': orders.list,
  'shop-order': orders.get,
  'shop-sell': orders.sell,
  'shop-ready': orders.ready,
  'shop-addToDelivery': orders.addToDelivery,
  'shop-handOver': orders.handOver,
  'shop-cancel': orders.cancel,
  'shop-markRefunded': orders.markRefunded,
});

/** Member self-service (members router). */
export const memberRoutes = inModule('shop', {
  'me-shopItems': member.items,
  'me-shopOrders': member.orders,
  'me-shopOrder': member.place,
  'me-shopPay': member.pay,
  'me-shopCheck': member.check,
  'me-shopCancel': member.cancel,
});
