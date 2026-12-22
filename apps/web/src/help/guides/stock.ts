import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'stock',
  title: 'Stock',
  summary:
    'Keep count of bookmarks, bags, stationery and the branch’s own supplies: what came in, what was used, sold, sent to another branch or written off, counts of the shelf, and low-stock warnings.',
  where: 'Operations → Stock',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
  routes: [paths.adminStock],
  module: 'stock',
  tasks: [
    {
      title: 'Add the items',
      steps: [
        'Open Operations → Stock, Items tab, and press "New item" (Branch Owners and Finance Admins).',
        'Give its SKU (a code unique in the organisation), name, kind, what it is counted in, price with GST, GST rate and HSN code.',
        'Tick "Sold in the members’ shop" for what members buy; leave it for supplies. Set the level at which a branch is told it is low.',
      ],
    },
    {
      title: 'Receive, use and write off',
      steps: [
        'On "At this branch", press "Receive" for what came in, with the purchase order’s reference when there is one.',
        '"Use" takes stock for the branch’s own use. "Write off" (Senior Librarians and Branch Owners) records damage or loss with the reason.',
        'Stock never goes below zero without a reason: those who may write stock off can give one when the shelf had more than the record.',
      ],
    },
    {
      title: 'Send to another branch',
      steps: [
        'Press "Send to a branch", choose the branch and the items. They leave this branch at once.',
        'The other branch presses "Mark received" under Transfers when they arrive. The sender can cancel a transfer on the way, with a reason.',
      ],
    },
    {
      title: 'Count the shelf',
      steps: [
        'Press "Count stock" and enter what is on the shelf for the items you counted.',
        'Where a number differs from the record, give the reason. The count and its differences are kept under Counts.',
      ],
    },
  ],
  flows: [
    flow(
      'Stock at a branch',
      start('Items received', WHO.counter),
      step('Used, sold or sent to a branch', WHO.counter),
      ask('Free stock at its low level?', { label: 'Yes', text: 'Those who look after stock are told once', to: 'low' }, { yes: 'No' }),
      step('Shelf counted; differences kept with the reason', WHO.counter, 'low'),
      end('Every move is in the Moves list'),
    ),
  ],
  tips: [
    'The GST rates offered on items are kept in Settings → Master Control → GST rates.',
    '"Held for orders" is stock members paid for in the shop but haven’t collected; it can’t be used or sent.',
    'Each branch can have its own low level for an item ("Low level").',
    'Stock is switched on in Master Control → Modules; it starts off.',
  ],
};
