import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'staff-cash',
  title: 'Staff petty cash',
  summary:
    'Cash held by a person who works across branches, like an area manager or a rider: it is given to them and counts once they confirm it, they spend it with the bills, and give back what is left. They can ask for more. Those who manage it see what each person holds, the spends of each branch, the requests and the month’s report, and save them as Excel.',
  where: 'Finance → Staff petty cash',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'DELIVERY_PERSON', 'HR_ADMIN', 'FINANCE_ADMIN', 'ACCOUNTANT'],
  routes: [paths.adminStaffCash],
  module: 'staffCash',
  tasks: [
    {
      title: 'Confirm cash given to you',
      steps: [
        'Open Finance → Staff petty cash. The top shows what you hold and what was given to you but isn’t confirmed yet.',
        'Under "Given to you, to confirm", count the cash and press "Confirm I have it": it is added to what you hold.',
        'If it didn’t reach you, press "It did not arrive" and say why: the person who gave it is told. If it answered your request, the request waits again. If management cancels it, you are told.',
      ],
    },
    {
      title: 'Enter a spend',
      steps: [
        'Press "Enter a spend". Choose the branch it was for, type the amount, the day (today, or up to 7 days back), who was paid and what it was for.',
        'Attach a photo or PDF of the bill; you can choose up to 10 files at once. With no bill, say why. You can’t spend more than you hold.',
        'Press "Add a bill" beside a spend to keep more bills or payment records with it, up to 10. Press the number of bills to see them.',
      ],
    },
    {
      title: 'Ask for cash',
      steps: [
        'Press "Ask for cash": the branch, the amount, what it is for and, if you like, the day you need it by. Those who manage staff petty cash at the branch are told.',
        'Your requests are listed with what happened to each. Press Withdraw on one still waiting if you no longer need it.',
      ],
    },
    {
      title: 'Give cash, and take back what is left',
      steps: [
        'On the People tab, the people who hold staff petty cash at the branch in the top bar are listed with what they hold. Someone who has left or moved still shows while they hold any.',
        'Press "Give cash" beside a person, type the amount and a note. It counts once they confirm it; until then it is under "Given, waiting to be confirmed", where you can cancel it with the reason. You can’t give it to yourself.',
        'When they hand cash back, count it, press "Take back" and enter the amount.',
        'Press Open to see one person’s entries and the cash given to them.',
      ],
    },
    {
      title: 'Answer requests',
      steps: [
        'The Requests tab lists the branch’s requests. Press Give to give what was asked (you can change the amount): the request is marked given.',
        'Press Decline and say why: the person is told.',
      ],
    },
    {
      title: 'Check the spends and the month',
      steps: [
        'The Spends tab shows the branch’s entries in a month: cash given, spends with their bills, spends taken back and cash given back, with the totals.',
        'A spend entered by mistake is taken back with "Take back the spend" and the reason: the amount goes back into what the person holds. Nobody takes back their own.',
        'The Report tab shows, for each person, what was given, spent and given back in the month at the branches you see, what they hold now, and what was spent for each branch. Each list can be saved as Excel or CSV.',
      ],
    },
  ],
  flows: [
    flow(
      'Staff petty cash, from giving to giving back',
      start('Someone asks for cash, or it is time to give some', WHO.rider),
      step('Cash is given, with a note', WHO.finance),
      ask('Did it reach them?', { label: 'No', text: 'They say it did not arrive, and the giver is told' }, { who: WHO.rider, yes: 'Yes, they confirm it' }),
      step('They spend it, each spend with its bill', WHO.rider),
      end('What is left is given back, and counted'),
    ),
  ],
  tips: [
    'Staff petty cash is its own float: it isn’t taken from a branch’s drawer, and cash given back isn’t entered in Cash at branch.',
    'It is switched on in Master control → Modules.',
    'Every give, confirmation, spend, bill added, spend taken back and request is in the activity log.',
    'A person with staff petty cash given to them can’t be deleted as a mistaken record; offboard them instead.',
  ],
};
