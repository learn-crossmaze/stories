import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'member-discounts',
  title: 'Member discounts',
  summary: 'Keep a fixed list of discounts staff may give when they sell a plan, have a second person approve the larger ones before the payment is taken, and see what was given.',
  where: 'Settings → Master data → Member discounts; Finance → Discount approvals',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'FINANCE_ADMIN'],
  routes: [paths.adminDiscounts, paths.adminDiscountApprovals],
  module: 'discounts',
  tasks: [
    {
      title: 'Add a discount to the list (Owners, for all branches)',
      steps: [
        'Open Settings → Master data → Member discounts and press "New discount".',
        'Give it a name staff will recognise, choose a percentage or an amount off, and tick the plans it is for (none ticked: every plan).',
        'Add the dates it is offered, if it has any, and a note for staff. Save.',
        'To stop offering one, press "Put away". Plans already sold keep the discount they were given.',
      ],
    },
    {
      title: 'Set the amount above which a second person approves',
      steps: ['On the same page, enter the amount under "Second person needed above" and press "Save amount".', 'A discount taking off more than this waits for approval before the payment is taken.'],
    },
    {
      title: 'Give a discount when selling a plan',
      steps: [
        'In the Subscribe or Renew dialog, choose the plan and how often they pay.',
        'Choose the discount under "Member discount". Only those offered today for that plan are listed.',
        'The total shows the discount (and GST, where it is added on top). Take the payment as usual.',
        'Above the approval amount, press "Save for approval": the plan waits unpaid until someone approves it.',
      ],
    },
    {
      title: 'Approve or reject a discount',
      steps: [
        'Open Finance → Discount approvals. Each row shows the member, the plan, the discount and who gave it.',
        'Press "Approve" and the payment can be taken; or "Reject" with a reason, and the plan is cancelled to be sold again.',
        'You can never decide a discount you gave yourself.',
      ],
    },
  ],
  flows: [
    flow(
      'A discount at the counter',
      start('Member is offered a discount', WHO.counter),
      step('Discount chosen in the Subscribe dialog', WHO.counter),
      ask('Is it above the approval amount?', { label: 'No', text: 'Take the payment at once' }),
      step('Saved for approval; the approvers are told', WHO.counter),
      ask('Approved?', { label: 'No', text: 'Plan cancelled; the person who gave it is told' }, { who: WHO.managers }),
      end('Payment taken; the discount shows on the receipt and invoice'),
    ),
  ],
  tips: [
    'Staff can only give a discount from the list: never a made-up amount.',
    'The "Discounts given" tab shows, by month paid, how many plans had each discount and how much was taken off.',
    'Member discounts are switched on in Master Control → Modules; they start off.',
  ],
};
