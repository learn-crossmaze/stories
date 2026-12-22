import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'expenses',
  title: 'Bills and expenses',
  summary:
    'Raise an expense or a vendor bill with a photo or PDF of the bill, have it approved by amount (the branch up to its limit, someone for all branches above it; never the person who raised it), pay it from the branch’s petty cash or by bank, keep an eye on bills due, and see each month by branch and category.',
  where: 'Finance → Purchases & payments → Expenses; Finance → Purchases & payments → Bills due; Finance → Purchases & payments → Expense reports; Settings → Finance settings → Expense settings',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
  routes: [paths.adminExpenses, paths.adminBillsDue, paths.adminExpenseReports, paths.adminSettingsExpenses],
  module: 'expenses',
  tasks: [
    {
      title: 'Raise an expense or a bill',
      steps: [
        'Open Finance → Purchases & payments → Expenses and press "New expense or bill".',
        'Choose Expense (already paid, or to pay now) or Vendor bill (to pay by a date), the category, who was paid or sent the bill, what it was for, the bill’s date and number, the amount with GST and, if the bill shows it, the GST in it. A bill needs its due date.',
        'Attach a photo or PDF of the bill. Without one, say why.',
        'Press "Send for approval", or "Keep as a draft" to finish it later. The form says up to what amount the branch approves.',
      ],
    },
    {
      title: 'Approve or send back',
      steps: [
        'Those who approve are told when one is sent. Up to the branch’s limit the branch’s approvers decide; above it, someone who approves for all branches does. Nobody decides their own.',
        'Where HR has switched reporting lines on, an expense staff raise for themselves goes to their manager first (if the manager may approve it) for the hours set; the expense says "With … " until then, and it joins everyone’s list when they pass. A vendor bill goes straight to the approvers.',
        'Open Finance → Purchases & payments → Expenses: "Waiting for your decision" lists them. Open one, look at the bill, and press Approve (with a note if you like) or "Send back" with a reason.',
        'The person who raised it is told. One sent back can be changed and sent again; one waiting can be taken back to change it.',
      ],
    },
    {
      title: 'Pay an approved expense',
      steps: [
        'Open the expense and press "Mark as paid".',
        'Choose the branch’s petty cash (it is entered in the cash book at once, and the petty cash must hold enough) or the bank, with the day it was paid and the bank reference (UTR or cheque number, at least 4 letters or numbers).',
        'Petty cash is offered only to someone who also keeps the branch’s cash book, where the cash book is on; otherwise the expense is paid by bank.',
      ],
    },
    {
      title: 'Keep up with bills due',
      steps: [
        'Open Finance → Purchases & payments → Bills due: the branch’s unpaid bills with a due date, the soonest first, with those overdue or due soon marked.',
        'Each morning those who pay at the branch are told when a bill is due soon or overdue. "Export" saves the list as Excel or CSV.',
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
        'Open Settings → Finance settings → Expense settings. Add or rename categories, or untick one to stop it being offered.',
        'Set up to what amount a branch approves, and how many days ahead bills show as due soon. Press "Save settings".',
        'Under "Each branch’s limit", press Edit to give a branch its own limit, or to have it follow the organisation’s again.',
      ],
    },
  ],
  flows: [
    flow(
      'An expense from the bill to the payment',
      start('A bill or receipt comes in', WHO.counter),
      step('Raised with the bill attached and sent for approval', WHO.counter),
      ask('Is it within the branch’s limit?', { label: 'No', text: 'Someone who approves for all branches decides it' }, { yes: 'Yes' }),
      step('The branch’s approver approves it, or sends it back with a reason', WHO.managers),
      step('Paid from petty cash (entered in the cash book) or by bank', WHO.finance),
      end('Paid, and counted in the month’s report'),
    ),
  ],
  tips: [
    'Who decides is fixed when it is sent: a later change of limit leaves it alone.',
    'Bills and expenses are switched on per branch in Master control → Modules; paying from petty cash needs the cash book on too.',
    'Every step is in the activity log, and the bill is kept privately: only those who may see the expense can open it.',
  ],
};
