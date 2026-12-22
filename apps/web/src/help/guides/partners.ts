import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'partners',
  title: 'Partner tie-ups',
  summary:
    'Give the people of a school, company or housing society agreed terms: a discount or special plan prices, paid by the member or by the partner, with renewal reminders and figures for each partner.',
  where: 'Operations → Partners; a member’s page',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
  routes: [paths.adminPartners],
  module: 'partners',
  tasks: [
    {
      title: 'Add a partner',
      steps: [
        'Open Operations → Partners and press "Add a partner".',
        'Enter its name and kind, a joining code (letters and digits) and its contact person.',
        'Choose the branch its people join at (Every branch is for head office only).',
        'Set the terms: a discount, the plans it covers, any special prices, and who pays. Add the start and renewal dates and how many days before renewal to be reminded. Save.',
      ],
    },
    {
      title: 'Link members',
      steps: [
        'Members type the partner’s code when they join in the member app; a link with ?partner=CODE fills it in.',
        'When you register a member at the counter, type the partner’s code in "Partner code" (shown only where Partner tie-ups is on). A code that is unknown, has ended or belongs to another branch is refused at the field.',
        'Staff link an existing member on the member’s page: "Link to a partner", choose it and save.',
        'The member gets the partner’s terms from their next plan, and on an upgrade in the middle of a plan. Plans they already have do not change.',
      ],
    },
    {
      title: 'Sell a plan on partner terms',
      steps: [
        'In the Subscribe or Renew dialog, the partner’s discount or special price is taken off first and shows as its own line.',
        'Where the partner pays, the plan (or an upgrade) is sold at the counter and recorded on the partner’s statement; members can’t buy or upgrade it online.',
      ],
    },
    {
      title: 'Renew or end a tie-up',
      steps: [
        'The managers are reminded before the renewal date. Open the partner and press "Renew" with the next renewal date.',
        'Not renewed in time, the tie-up lapses: members keep their current plans, and their next plans are at normal prices until it is renewed.',
        'Press "End the tie-up" with a reason to stop for good. The code stops working.',
      ],
    },
  ],
  flows: [
    flow(
      'A partner tie-up through the year',
      start('Partner added with its terms and dates', WHO.managers),
      step('Members join with the code, or are linked by staff', WHO.counter),
      step('Plans sold on the partner’s terms', WHO.counter),
      step('Reminder before the renewal date', WHO.stories),
      ask('Renewed in time?', { label: 'No', text: 'It lapses: next plans at normal prices, never mid-plan', to: 'lapsed' }),
      end('Terms carry on for another term'),
      end('Renew it to bring the terms back', 'lapsed'),
    ),
  ],
  tips: [
    'Each partner’s page shows its members, how many have a current plan, the plans sold in the last 12 months and, where it pays, what it owes.',
    'A partner’s branch can change only while no member is linked to it.',
    'Partner tie-ups are switched on in Master control → Modules; they start off.',
  ],
};
