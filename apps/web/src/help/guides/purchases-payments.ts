import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'purchases-payments',
  title: 'Purchases & payments',
  summary:
    'One page for buying and paying at a branch: what waits for your approval on top, then tabs for the purchase orders, the bills (against an order or without one), the payments made, the vendors and the settings, all narrowed by one vendor filter. Pay a bill in full or in parts, with TDS and the company account it left from; correct or reverse a payment with a reason; save the payments as Excel.',
  where: 'Finance → Purchases & payments',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN', 'ACCOUNTANT'],
  routes: [paths.adminFinance, paths.adminSettingsBankAccounts],
  tasks: [
    {
      title: 'Find your way around the page',
      steps: [
        'Open Finance → Purchases & payments. "Waiting for your approval" at the top lists the purchase orders and bills that need your decision, at every branch you approve for.',
        'The tabs below are Purchase orders, Bills, Payments, Vendors and Settings. You see the tabs your role uses, where their part is switched on. Use the arrow keys to move between tabs.',
        'Choose a vendor in "Vendor" to see only theirs on every tab; "All vendors" shows everyone again. The address keeps the tab and the vendor, so a link or the back button opens the same view.',
        'The old pages (Expenses, Bills due, Purchase orders, Vendors, Vendor bills) open the matching tab here.',
      ],
    },
    {
      title: 'Add a bill without a purchase order',
      steps: [
        'On the Bills tab press "Bill without purchase order". A bill against an order is recorded on the order’s page instead ("Record a bill").',
        'Choose the vendor from the list, or "Not in the vendor list" for a one-off payee (a handyman, a shop paid once) and type their name and, if you like, their mobile.',
        'A vendor marked "Purchase order needed" (or every bill, when the settings say so) asks why there is no order, unless the category needs none, like rent or electricity.',
        'A bill number the vendor already used is refused here, whether on a bill without an order or on one against an order. (Against orders it is different: one invoice may cover several orders, so a number already used on another order is flagged and needs a reason, and only the same number twice on one order is refused.) A draft holds no number until it is added or sent.',
        'Unless "Bills need approval" is on (Master Control → Purchasing settings; it starts off), the bill goes straight to "To pay". With it on, it waits for approval by amount as before.',
      ],
    },
    {
      title: 'See what is to pay',
      steps: [
        'The Bills tab lists both kinds of bill with one status: To pay, Part paid or Paid (and those waiting for approval or sent back). "Show" picks to pay, due within a week or overdue, paid, or all.',
        'The tiles say what is still to pay and how many bills are overdue. "Export" saves the list as Excel or CSV.',
        'Someone who only adds bills sees "My bills": theirs, drafts and those sent back too.',
        'A bill to pay with nothing paid on it can still be put right: press "Edit bill" on its page (the person who added it, or Owners, Senior Librarians and Finance Admins). Where bills need approval it goes for approval again. A draft or a bill sent back that won’t be sent can be cancelled with a reason.',
      ],
    },
    {
      title: 'Pay a bill, in full or in parts',
      steps: [
        'Press Pay beside the bill (or on its page). The form starts with what is still owed and shows the vendor’s bank account by its last 4 digits.',
        'Choose how it was paid (NEFT, RTGS, IMPS, UPI, cheque, another bank transfer, cash, or the branch’s petty cash), the day, and for a bank payment the company account it left from (needed whenever the branch has one) and the reference (UTR or cheque number).',
        'For TDS type the rate: the amount is worked out on the part before GST, and you can change it to what was deducted. Give the section, like 194C. TDS is in whole rupees. "Pay the rest after TDS" fills in what is left to pay. A vendor without a PAN is flagged: TDS is then due at 20%. Where TDS is switched on, the section the vendor\'s work suggests is chosen for you, with what they were paid this year and the TDS its limits ask (Finance → TDS).',
        'Tick "Paid in advance" for money paid before the goods or the invoice came. Pay less than owed and the bill is Part paid until the rest is paid.',
      ],
    },
    {
      title: 'The payments register, and correcting or reversing a payment',
      steps: [
        'The Payments tab lists every payment between two days (the last three months to start with), newest first, with its bill, the TDS and section, the mode and the account. The tiles add up what was paid and the TDS deducted. "Export" saves it as Excel for the accountant. The vendor’s PAN is shown to those who pay the bills.',
        'Bills paid before payments were kept as records of their own are listed too, marked so: they stay as they were and can’t be corrected or reversed.',
        'Press Correct to change what was entered wrongly, with why; what it was before is kept with the payment. A payment from the petty cash keeps its amount and mode.',
        'Press Reverse, with why, to undo one: the bill is to pay again by what it settled, and money from the petty cash goes back into it. The payment stays listed, marked Reversed.',
        'An Accountant corrects and reverses only their own payments; Owners, Senior Librarians and Finance Admins anyone’s.',
      ],
    },
    {
      title: 'Keep vendors’ details and documents',
      steps: [
        'The Vendors tab lists every vendor. Search by name, PAN, GSTIN, phone or the work they do. Tick "Only vendors with details missing" to see those still without a PAN, bank account or documents.',
        'A new vendor needs its PAN (a non-resident vendor, ticked NRI, may have none). Mark "Purchase order needed" for a vendor whose bills need an order, and add the work they do, like Books or Repairs.',
        'Press Documents to add, open, replace or remove the cancelled cheque, the PAN card and the GST certificate (a PDF or a photo). They are kept privately.',
      ],
    },
    {
      title: 'Company bank accounts (Owners)',
      steps: [
        'On the Settings tab, or under Settings → Master Control → Company bank accounts, press "New bank account": how it is shown, the bank, the IFSC and the account number, and whether every branch or only some may pay from it.',
        'The number is kept sealed: only its last 4 digits are shown anywhere. To change other details leave it empty. Close an account no longer used; payments made from it keep its name.',
        'The rest of the settings (approval amounts, "Bills need approval", "Every bill needs a purchase order", the highest TDS rate and the bill categories) are linked from there to Master Control.',
      ],
    },
  ],
  flows: [
    flow(
      'A bill from arrival to payment',
      start('A vendor’s bill comes in', WHO.counter),
      ask('Is there a purchase order?', { label: 'No', text: 'Added on the Bills tab, with why if the vendor needs an order' }, { yes: 'Yes: recorded on the order' }),
      ask('Do bills need approval?', { label: 'Yes', text: 'Approved by amount first' }, { yes: 'No: straight to To pay' }),
      step('Paid in full or in parts, with TDS and the account it left from', WHO.accounts),
      end('Paid, and in the payments register'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console: the orders tab then lists every branch\'s orders with their branch, and approvals, vendors and settings work as usual. Bills and payments are one branch\'s: choose the branch to see them.',
    'Bills older than this page keep their one payment on the bill itself; payments made from now on are listed under Payments.',
    'Purchase orders need purchasing switched on, and bills without an order need bills and expenses switched on (Master Control → Modules).',
    'Every payment, correction and reversal is in the activity log.',
  ],
};
