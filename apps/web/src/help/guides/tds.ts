import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'tds',
  title: 'TDS',
  summary:
    'See the TDS deducted on payments to vendors and on salaries, record the challans it was deposited with, mark the quarterly returns (26Q, 27Q, 24Q) filed, watch the vendors over a section’s limit, and export the quarter’s workbook for the CA.',
  where: 'Finance → TDS',
  roles: ['BRANCH_OWNER', 'FINANCE_ADMIN', 'ACCOUNTANT'],
  routes: [paths.adminTds, paths.adminSettingsTds],
  module: 'tds',
  tasks: [
    {
      title: 'Set up TDS (for all branches)',
      steps: [
        'An owner enters the organisation’s registered name, PAN and TAN under Settings → Master Control → Organisation. TDS → Settings (and Settings → Master Control → TDS) shows them, with a link there.',
        'Open Finance → TDS → Settings and enter the deductor’s address and the person responsible for deducting, with their designation.',
        'Check the sections with your CA: each has a rate, a rate for individuals where it differs, the rate without a PAN (20%, section 206AA), and its limits (a single payment, a year, a month).',
        'Give each section the vendor work tags it suits (like printing, rent or professional). A vendor with one of those tags is offered that section first when you pay them.',
        'Press "Save settings".',
      ],
    },
    {
      title: 'Deduct TDS when you pay a vendor',
      steps: [
        'Pay the bill from Finance → Purchases & payments as usual.',
        'Under TDS, the section suggested by the vendor’s work is chosen, with what the vendor was paid this year. The rate and the TDS (in whole rupees) are filled in when a limit is crossed.',
        'When you pay all that is owed, the amount paid drops by the TDS, so the two add up to the bill.',
        'Choose another section, or "No TDS on this payment", if your CA says so. You can still change the amount to match what was deducted.',
        'A vendor without a PAN is asked 20% (section 206AA). Ask them for their PAN and add it on the vendor.',
      ],
    },
    {
      title: 'Record a challan after you deposit TDS',
      steps: [
        'Deposit the month’s TDS by the 7th of the next month (for March, by 30 April). A notice reminds the people who record TDS five days before.',
        'Open Finance → TDS → Deducted. the "To deposit" view shows what is left; tick the deductions the challan paid. One challan covers one return (26Q, 27Q or 24Q), one kind of deductee (companies, or others) and one financial year (March’s TDS and April’s go on two challans).',
        'Press "Record a challan" and enter the BSR code, the date of deposit and the challan serial number from the receipt (with the CRN if there is one).',
        'Enter the tax, surcharge, cess, interest and fee as on the challan. The tax, surcharge and cess together must match the TDS of the deductions, to the rupee.',
        'Press "Record the challan". The deductions show as deposited, and their payments can no longer change their TDS.',
      ],
    },
    {
      title: 'Correct or cancel a challan',
      steps: [
        'Open Finance → TDS → Challans. Press "Correct" on the challan you recorded (Owners and Finance admins may correct anyone’s).',
        'Change the numbers, or tick and untick the deductions it paid, give the reason and save.',
        'Press "Cancel challan" with a reason when it was recorded by mistake: its deductions become not deposited again.',
      ],
    },
    {
      title: 'File the quarterly returns',
      steps: [
        'After the quarter, pick it on the tiles at the top and press "Export for the CA". The workbook has a summary, the deductee details of each return, the salary TDS of each employee, the challans and what is not deposited yet.',
        'Your CA files 26Q (vendors), 27Q (non-resident vendors) and 24Q (salaries) by the 31st of the month after the quarter (31 May for the last quarter).',
        'Open TDS → Returns, press "Mark filed" on the return and enter the date and the 15-digit token number from the acknowledgement. A correction return is marked with "Mark a correction filed" and a reason.',
      ],
    },
    {
      title: 'Watch the vendors over a limit',
      steps: [
        'Open TDS → Vendor limits (for those who see all branches).',
        'It lists the vendors near a section’s yearly limit, and those over a limit without the TDS it needs: the "Short by" column is what was not deducted.',
        'Deduct what is short on the vendor’s next payment, or ask your CA.',
      ],
    },
  ],
  flows: [
    flow(
      'From a payment to the return',
      start('A bill is paid to a vendor', WHO.accounts),
      ask('Is the vendor over a section’s limit?', { label: 'No', text: 'No TDS on this payment' }),
      step('TDS is deducted at the section’s rate, in whole rupees'),
      step('The month’s TDS is deposited by the 7th and its challan recorded', WHO.accounts),
      step('After the quarter, the workbook goes to the CA'),
      end('The return is filed and marked with its token number'),
    ),
  ],
  tips: [
    'TDS is deducted and deposited in whole rupees: the payment form rounds it to the nearest rupee.',
    'TDS on salaries comes from approved payroll runs (section 192) and is filed in 24Q; it is deposited with its own challans.',
    'A payment whose TDS was deposited cannot change its TDS, section or date, nor be reversed: correct or cancel the challan first.',
    'Interest on late deposits is 1.5% a month or part of a month, from the date of deduction; the challan form shows an estimate.',
    'The TAN, PAN, sections, returns, vendor limits and the workbook are for those who see every branch: one TAN files them all.',
    'Rates and limits change with the law (the Income-tax Act, 2025 renumbers the sections from April 2026). Check them with your CA and change them in Settings.',
    'TDS is switched on in Master Control → Modules; it starts off.',
  ],
};
