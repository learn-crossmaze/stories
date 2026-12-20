// Shop orders on a home delivery (docs/DELIVERY.md §10, docs/SHOP.md §4). The shop puts a paid order on the member's
// next visit and takes it off again (the shop depends on delivery, never the other way round: D27); the visit lists
// it for packing and for the rider, the report at the door says which orders were handed over, and the shop job hands
// an order over, or brings it back to paid, from what the visit says.
import { FieldValue, type DocumentReference, type Transaction } from 'firebase-admin/firestore';

import { errors } from '../core/errors.js';
import type { Delivery, ShopOnVisit } from './model.js';

/** The shop orders on a visit (none: an empty list). */
export const shopOnVisit = (d: Pick<Delivery, 'shopOrders'> | undefined): ShopOnVisit[] => d?.shopOrders ?? [];

/** Puts a shop order on a visit that hasn't gone out yet (the caller read the visit in this transaction). */
export function putShopOrder(tx: Transaction, ref: DocumentReference, d: Delivery, entry: Omit<ShopOnVisit, 'outcome'>) {
  if (d.status !== 'REQUESTED') throw errors.conflict('NO_OPEN_DELIVERY');
  const rest = shopOnVisit(d).filter((e) => e.orderId !== entry.orderId);
  tx.update(ref, { shopOrders: [...rest, { ...entry, outcome: null }], updatedAt: FieldValue.serverTimestamp() });
}

/** Takes a shop order off a visit that hasn't gone out yet (handed over at the counter, or cancelled). */
export function takeShopOrderOff(tx: Transaction, ref: DocumentReference, d: Delivery, orderId: string) {
  const list = shopOnVisit(d);
  if (!list.some((e) => e.orderId === orderId)) return;
  tx.update(ref, { shopOrders: list.filter((e) => e.orderId !== orderId), updatedAt: FieldValue.serverTimestamp() });
}

/**
 * The shop orders as reported at the door: those the rider ticked were handed over, the rest were not (and all were
 * not when the visit failed). An order the report names that isn't on the visit is refused.
 */
export function reportShopOrders(d: Delivery, delivered: boolean, handed: string[]): ShopOnVisit[] | null {
  const list = shopOnVisit(d);
  if (!delivered && handed.length) throw errors.invalid('Nothing is handed over on a visit that did not happen.', 'shopHanded');
  if (handed.some((h) => !list.some((e) => e.orderId === h))) throw errors.invalid('One of the shop orders is not on this visit.', 'shopHanded');
  if (!list.length) return null;
  return list.map((e) => ({ ...e, outcome: delivered && handed.includes(e.orderId) ? 'DELIVERED' : 'NOT_DELIVERED' }));
}

/**
 * The shop orders when a courier app closes the visit: a delivery's bag reached the member with everything packed
 * in it; a pickup carries the bag to the branch, so nothing reached the member.
 */
export function courierShopOrders(d: Delivery): ShopOnVisit[] | null {
  const list = shopOnVisit(d);
  if (!list.length) return null;
  return list.map((e) => ({ ...e, outcome: d.kind === 'PICKUP' ? 'NOT_DELIVERED' : 'DELIVERED' }));
}
