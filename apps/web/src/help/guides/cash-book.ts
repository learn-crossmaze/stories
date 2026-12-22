import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'cash-book',
  title: 'Cash book',
  summary:
    'The cash at each branch: cash payments taken at the counter come in by themselves, other cash in and out is entered with a reason, petty cash is kept apart with a receipt for each spend, cash is handed over to the accountant, and each day is closed with the count. Nothing is changed once entered: a mistake is corrected with a new entry.',
  where: 'Finance → Cash at branch; Finance → Cash at branch → Cash reports',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FINANCE_ADMIN'],
  routes: [paths.adminCash, paths.adminCashReports],
  module: 'cashbook',
  tasks: [
    {
      title: 'See the day’s cash',
      steps: [
        'Open Finance → Cash at branch. The top shows the cash in hand (in the counter’s drawer), the petty cash, any cash on its way to the accountant and the last day closed.',
        'The Day tab lists the day’s entries, each with its running balance. Cash plan payments, delivery fees and cash refunds taken at the counter appear by themselves: don’t enter them again.',
        'Use "Day before", "Day after" or the date to look at another day. Once today is closed, new entries count towards tomorrow: press "Show" in the note at the top to see that day. "Export" saves the day’s entries as Excel or CSV.',
      ],
    },
    {
      title: 'Take in delivery fees from a rider',
      steps: [
        'A delivery fee a rider took in cash at the door is not in the drawer yet. Where home delivery is on, the Day tab lists "Delivery fees with riders": each rider, how many fees and how much.',
        'When the rider brings the cash to the counter, count it and press Received beside their name.',
        'Tick the fees the cash covers and press Received. Each fee is entered in the drawer as a payment received, and is no longer shown with the rider.',
      ],
    },
    {
      title: 'Enter other cash in or out',
      steps: [
        'On the Day tab press "Cash in" (change brought from the bank, money found in the drawer) or "Cash out" (a small purchase paid from the drawer).',
        'Type the amount and the reason, then press "Enter it". The drawer can’t go below ₹0.',
      ],
    },
    {
      title: 'Correct a mistake',
      steps: [
        'Entries are never changed or removed. Press Correct beside the wrong entry.',
        'Choose whether the correction adds to the book (too little was entered) or takes from it (too much), type the amount and the reason, and press "Enter the correction". It is a new entry on the open day that names the one it corrects.',
      ],
    },
    {
      title: 'Keep the petty cash',
      steps: [
        'Open the Petty cash tab. Press "Top up" to move cash from the drawer into the petty cash, or to enter cash brought from head office.',
        'For each small spend press Spend: the amount, who was paid, what it was for, and a photo or PDF of the receipt. With no receipt, say why.',
        'Press Receipt beside a spend to see its receipt. An approved expense paid from petty cash is entered here by itself.',
      ],
    },
    {
      title: 'Hand cash over to the accountant',
      steps: [
        'On the Day tab press "Hand cash over", choose who receives it (someone with the cash book for all branches) and type the amount. It leaves the drawer now and shows as on its way.',
        'They are told. They open the Handovers tab, where the handovers waiting for them are at the top, count the cash and press Receive, typing the amount they counted. A difference is flagged: both of you, and those who receive cash, are told.',
        'They can press "Send back" instead, and before it is received the branch can press "Take back": either way the cash returns to the drawer with a new entry.',
      ],
    },
    {
      title: 'Close the day',
      steps: [
        'At the end of the day count the drawer and press "Close the day". The page shows what the book says should be there.',
        'Type the amount counted, or tick "Count by notes and coins" and type how many of each, from ₹2,000 notes down to 50 paise coins. If it differs from the book, say what you found: the difference is entered on that day and those who receive cash are told.',
        'Once closed, nothing more is entered on that day. Cash taken later counts towards the next day. The Closes tab lists every close with its count.',
      ],
    },
    {
      title: 'See a month, or every branch',
      steps: [
        'Open Finance → Cash at branch → Cash reports and choose the month: each day with what the drawer opened with, took in, paid out and closed with, the count at each close, and the totals by kind.',
        'Below, "Every branch" shows the cash in hand, petty cash and cash on its way at every branch you see. Both tables can be saved as Excel or CSV.',
      ],
    },
  ],
  flows: [
    flow(
      'A day’s cash, from the first payment to the close',
      start('Cash is taken at the counter', WHO.counter),
      step('The payment enters itself in the cash book', WHO.stories),
      step('Other cash in and out, and petty cash spends, are entered with a reason', WHO.counter),
      step('Cash is handed over to the accountant, who counts and receives it', WHO.finance),
      ask('Does the evening count match the book?', { label: 'No', text: 'The difference is entered with a note, and those who receive cash are told' }, { who: WHO.managers, yes: 'Yes' }),
      end('The day is closed: nothing more is entered on it'),
    ),
  ],
  tips: [
    'The cash book is switched on per branch in Master control → Modules. While it is off, cash payments are taken as before and nothing is entered.',
    'Cash a rider takes at the door is entered on the day it is handed in, not the day of the visit, so the evening count only expects cash that is in the drawer.',
    'Every entry, handover and close is in the activity log.',
    'A receipt photo is made smaller before it is sent; a file over 5 MB is refused.',
  ],
};
