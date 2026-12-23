# StoryMaze — Members' shop

Members buy the branch's items (docs/STOCK.md) in the member area and **pay online**, or staff **sell at the counter**.
An order is collected at the branch or added to the member's next **home delivery**. Stock is **held** for an order
from when its payment starts (online) or is taken (counter), given back on cancelling, and leaves the stock when the
order is handed over (D79). Each sale has its own payment, receipt and, where GST invoices are on, tax invoice with
goods lines (D80).

- Server: `functions/src/shop/` — `model.ts` (the order, pricing, holding and releasing stock), `member.ts` (items
  for sale, the member's orders, ordering, cancelling), `payment.ts` (the payment link and applying a payment),
  `online.ts` (the Razorpay webhook's shop payments, through `core/gateways.ts`), `orders.ts` (the counter: list,
  sell, ready, add to a delivery, hand over, cancel, refunded), `job.ts`, `index.ts`. The order machine is
  `functions/src/machines/shop.ts`.
- Web: `apps/web/src/admin/shop/ShopPage.tsx`, `apps/web/src/member/Shop.tsx`, `apps/web/src/data/shop.ts`.
- Help: the "Shop orders" guide (`apps/web/src/help/guides/shop.ts`).

## 1. The module and who uses it

The module is `shop` (Off on live until switched on), with `stock`. Online payment also needs the branch's online
payments; delivery needs its home deliveries.

| Permission    | Who                                           | What                                                                                           |
| ------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `shop.sell`   | Branch Owner, Senior Librarian, Librarian     | See orders, sell at the counter, get ready, add to a delivery, hand over, cancel unpaid orders |
| `shop.cancel` | Branch Owner, Senior Librarian, Finance Admin | See orders, cancel paid ones, mark them refunded                                               |

Members act on their own membership (or a child's they hold), with hourly limits (docs/API.md).

## 2. Orders

An order is numbered `{BRANCH}-SO{FY}-{SEQ}` (docs/NUMBERING.md) and moves **Waiting for payment** (`PLACED`) →
**Paid** → **Ready** → **Handed over**, or to **Cancelled** and then **Refunded** when it had been paid
(docs/STATE_MACHINES.md). Its lines keep each item's SKU, name, price, GST rate and HSN as sold.

- **In the member area** a member chooses up to 10 of each item, collect or delivery, and orders; at most 3 orders
  wait for payment at a time (`TOO_MANY_OPEN_ORDERS`). Paying makes a Razorpay link for 20 minutes and **holds** the
  items for that long. When two members pay for the last one, the second is refused (`SOLD_OUT`) and the link made for them is cancelled.
- **At the counter** staff choose the member, the items and how they paid. The sale is paid at once (its own payment,
  receipt, and cash in the cash book), handed over at once or kept to collect. A sale beyond the stock on record needs
  a reason, from those who may write stock off. A counter sale is never folded into a plan's payment (D80); selling items as part of
  the member's plan payment, which the brief also offered, is not built and waits for the owner's decision.

## 3. Paying online

The payment link carries `notes.kind = 'shop'`; the Razorpay webhook (`billing/online.ts`) hands such payments to the
shop through the gateway registry (`core/gateways.ts`). Applying a payment marks the order paid, records the payment
with its receipt and invoice, and keeps the items held. The member area checks on return (`me-shopCheck`). A payment
for an order that was cancelled meanwhile, or for the wrong amount, is recorded **Needs attention** for finance to
refund; the order is not changed.

## 4. Ready, delivery, handover, cancelling

- **Ready to collect** tells the member (WhatsApp `shop_order_ready` where the branch has it on, and a notice).
- **Add to home delivery** puts it on the member's next requested delivery (`NO_OPEN_DELIVERY` without one) and writes
  it on the visit, which lists it for packing and for the rider (docs/DELIVERY.md §10, D81). The rider's report says
  whether it was handed over; the shop job then hands it over, or brings it back to Paid (still held) when the visit is
  over without that. While the visit is out it can't be handed over at the counter or cancelled (`ON_DELIVERY`);
  before it goes out, handing it over or cancelling takes it off the visit. Each time it is put on a visit the member
  is told (one message per visit). A paid order handed over at the door can't be cancelled.
- **Hand over** sells the held items out of the stock (`SOLD` moves). Two staff handing over at once: one is refused.
- **Cancel** gives the items back. A paid order then shows **Refund due**: the payment is refunded on Payments &
  refunds (docs/PAYMENTS.md), and the order reads **Refunded** once the refund is complete (the job, or
  `shop-markRefunded`; `REFUND_NOT_DONE` before).

## 5. The shop job

Every 15 minutes: applies payments whose webhook never came (it asks Razorpay), closes the link and gives the items
back for unpaid orders whose hold lapsed, follows orders on home deliveries, and marks refunded orders. It runs
whatever the shop's switch says at the branch (D81): it only finishes what was started, so switching the shop off
never leaves stock held by a lapsed payment. Paid orders keep their items held until the shop is on again to hand
them over or cancel them.

## 6. Data and actions

| Collection                     | What                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `orgs/{orgId}/shopOrders/{id}` | number, branchId, memberId, channel, fulfilment, lines, totalMinor, status, held, holdUntil, pay, paymentId, deliveryId, refund, timestamps |

Actions: `shop-orders`, `shop-order`, `shop-sell`, `shop-ready`, `shop-addToDelivery`, `shop-handOver`, `shop-cancel`,
`shop-markRefunded`; members: `me-shopItems`, `me-shopOrders`, `me-shopOrder`, `me-shopPay`, `me-shopCheck`,
`me-shopCancel`. Audit: `shop.*` (read with `shop.sell`).
