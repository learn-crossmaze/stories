import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'expenses',
  title: 'Bills and expenses',
  summary:
    'Raise an expense or a bill without a purchase order with a photo or PDF of the bill, have it approved by amount where bills need approval (the branch up to its limit, someone for all branches above it; never the person who raised it), pay it in full or in parts, keep an eye on bills due, and see each month by branch and category. The bills and their payments are on Finance → Purchases & payments.',
  where: 'Finance → Purchases & payments (the Bills tab); Finance → Purchases & payments → Expense reports; Settings → Master Control → Expense settings',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN', 'ACCOUNTANT'],
  routes: [paths.adminExpenseReports, paths.adminSettingsExpenses],
  module: 'expenses',
  tasks: [
    {
      title: 'Raise an expense or a bill',
      steps: [
        'Open Finance → Purchases & payments, the Bills tab, and press "Bill without purchase order".',
        'Choose Expense (already paid, or to pay now) or Vendor bill (to pay by a date), the category, the vendor from the list or a one-off payee, what it was for, the bill’s date and number, the amount with GST and, if the bill shows it, the GST in it. A bill needs its due date.',
        'Attach a photo or PDF of the bill. Without one, say why. A vendor that needs a purchase order asks why there is none, unless the category needs no order (rent, electricity).',
        'Where bills need approval, press "Send for approval" (the form says up to what amount the branch approves); otherwise "Add the bill" and it is To pay at once. "Keep as a draft" finishes it later.',
      ],
    },
    {
      title: 'Approve or send back',
      steps: [
        'Those who approve are told when one is sent. Up to the branch’s limit the branch’s approvers decide; above it, someone who approves for all branches does. Nobody decides their own.',
        'Where HR has switched reporting lines on, an expense staff raise for themselves goes to their manager first (if the manager may approve it) for the hours set; the expense says "With … " until then, and it joins everyone’s list when they pass. A vendor bill goes straight to the approvers.',
        'Open Finance → Purchases & payments: "Waiting for your approval" lists them. Open one, look at the bill, and press Approve (with a note if you like) or "Send back" with a reason.',
        'The person who raised it is told. One sent back can be changed and sent again; one waiting can be taken back to change it.',
      ],
    },
    {
      title: 'Pay a bill',
      steps: [
        'Press Pay beside it on the Bills tab, or on its page. Pay all that is owed or a part, with any TDS (worked out on the amount before GST) and its section.',
        'Choose how it was paid: from the branch’s petty cash (entered in Cash at branch at once; the petty cash must hold enough), in cash, or through the bank with the company account it left from, the day and the reference (UTR or cheque number, at least 4 letters or numbers).',
        'Petty cash is offered only to someone who also keeps the branch’s cash in Cash at branch, where it is on.',
        'The payments made are listed on the bill’s page and on the Payments tab, where they can be corrected or reversed with a reason. A bill to pay with nothing paid on it can be changed with "Edit bill" or cancelled with a reason; so can a draft or one sent back that won’t be sent (cancelled).',
      ],
    },
    {
      title: 'Keep up with bills due',
      steps: [
        'On the Bills tab choose Show → "Due within a week or overdue": the branch’s bills still to pay with a due date, the soonest first, those overdue marked.',
        'Each morning those who pay at the branch are told when a bill is due soon or overdue; the notice opens this list. "Export" saves it as Excel or CSV.',
      ],
    },
    {
      title: 'See a month by branch and category',
      steps: [
        'Open Finance → Purchases & payments → Expense reports, choose the month, and one branch or every branch you see.',
        'It shows what was approved (with the GST in it) and paid, from petty cash or by bank, by branch and by category. Each table can be saved as Excel or CSV.',
      ],
    },
    {
      title: 'Set the categories and the limits (Owners)',
      steps: [
        'Open Settings → Master Control → Expense settings. Add or rename categories, or untick one to stop it being offered. Tick "No purchase order needed" for categories like rent and electricity.',
        'Set up to what amount a branch approves, and how many days ahead bills show as due soon. Press "Save settings".',
        'Under "Each branch’s limit", press Edit to give a branch its own limit, or to have it follow the organisation’s again.',
      ],
    },
  ],
  flows: [
    flow(
      'An expense from the bill to the payment',
      start('A bill or receipt comes in', WHO.counter),
      step('Added with the bill attached', WHO.counter),
      ask('Do bills need approval, and is it above the branch’s limit?', { label: 'Above it', text: 'Someone who approves for all branches decides it' }, { yes: 'Within it, or no approval needed' }),
      step('The branch’s approver approves it, or sends it back with a reason (where bills need approval)', WHO.managers),
      step('Paid in full or in parts from petty cash, in cash or through the bank', WHO.accounts),
      end('Paid, and counted in the month’s report'),
    ),
  ],
  tips: [
    'Who decides is fixed when it is sent: a later change of limit leaves it alone.',
    'Bills and expenses are switched on per branch in Settings → Master Control → Modules; paying from petty cash needs Cash at branch on too.',
    'Every step is in the activity log, and the bill is kept privately: only those who may see the expense can open it.',
  ],
};
