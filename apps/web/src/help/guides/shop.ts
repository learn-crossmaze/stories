import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'shop',
  title: 'Shop orders',
  summary: 'Sell items to members: they order and pay in their account, or you sell at the counter. Get orders ready, add them to a home delivery, hand them over, and cancel or refund.',
  where: 'Members & enquiries → Shop orders',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
  routes: [paths.adminShop],
  module: 'shop',
  tasks: [
    {
      title: 'Sell at the counter',
      steps: [
        'Open Members & enquiries → Shop orders and press "Sell at the counter".',
        'Find the member, choose the items and how many, and how they paid. The sale gets its own receipt (and tax invoice when GST invoices are on); cash goes in Cash at branch.',
        'Leave "Handed over now" ticked, or untick it to keep the items for the member to collect later.',
      ],
    },
    {
      title: 'Orders from the member app',
      steps: [
        'Members order in their account and pay online. The items are kept for them for 20 minutes while they pay; if two people pay for the last one, the second is told it is sold out.',
        'Paid orders show "Paid". Press "Ready to collect": the member is told it waits at the branch. Or "Add to home delivery" when they asked for it with their next delivery.',
        'An order on a home delivery is listed on that visit on the Deliveries board and in its dispatch window, so it goes in the bag. It is handed over when the rider ticks it in their report; if the visit fails, is cancelled, or the rider leaves it unticked, it comes back as "Paid" to collect or put on the next visit.',
        "While the visit is out, the order can't be handed over at the counter or cancelled: wait for the report. Handing it over or cancelling it before the visit goes out takes it off the visit.",
        'Press "Hand over" when they collect it. The items then leave the branch’s stock.',
      ],
    },
    {
      title: 'Cancel and refund',
      steps: [
        'An order not yet paid can be cancelled by the counter or the member.',
        'A paid order is cancelled by a Senior Librarian, Branch Owner or Finance Admin, with a reason. Its stock goes back.',
        'Refund the payment on Payments & refunds. The order reads "Refunded" by itself once the refund is done (or press "Mark refunded").',
      ],
    },
  ],
  flows: [
    flow(
      'A shop order',
      start('Ordered in the member app, or sold at the counter', WHO.member),
      step('Paid: the items are held', WHO.stories),
      ask('Collect or delivery?', { label: 'Delivery', text: 'Added to the next home delivery; the rider ticks it in the report', to: 'delivery' }, { yes: 'Collect' }),
      step('Ready to collect: the member is told', WHO.counter),
      end('Handed over: the items leave the stock', 'delivery'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to see every branch\'s orders, each with its branch, and move them on from there. To sell at the counter, choose a branch first.',
    'A member may have 3 orders waiting for payment at a time; ordering and paying are limited each hour.',
    'Prices, GST and what is for sale are set on the items (Operations → Stock → Items).',
    'The shop is switched on in Settings → Master Control → Modules, with Stock; it starts off.',
  ],
};
