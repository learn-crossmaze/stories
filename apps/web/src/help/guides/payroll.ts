import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'payroll',
  title: 'Payroll',
  summary: "Work out a month's pay from finalized attendance, check it, and send it for approval. Approval publishes the payslips to each person.",
  where: 'Staff → Payroll; Settings → Master Control → Payroll settings',
  roles: ['HR_ADMIN', 'FINANCE_ADMIN', 'BRANCH_OWNER'],
  routes: [paths.adminPayroll, paths.adminSettingsPayroll],
  module: 'payroll',
  tasks: [
    {
      title: 'Set a salary',
      steps: [
        'Open the employee\'s profile, tab Salary, and press "New salary".',
        'Choose the month it applies from and enter the monthly earnings (BASIC is required; add components such as HRA).',
        'Tick whether provident fund, ESI and professional tax apply, and save. It applies until a later version.',
      ],
    },
    {
      title: 'Prepare a month',
      steps: [
        "Finalize the month's attendance first (Attendance → Month).",
        'Open Payroll, choose the month and where, and press "Prepare payroll".',
        'Fix anything under "Problems to fix" (a missing salary, for example). Use "TDS and extras" for income tax and one-off earnings or deductions.',
        'If something changed since, the run says so: press "Prepare again".',
        'Check the totals and press "Submit for approval".',
      ],
    },
    {
      title: 'Approve a month',
      steps: [
        'Open the run waiting for approval and check it.',
        'Press "Approve and publish": every payslip is published and people are told. Approved payroll can\'t be changed.',
        'If it needs changes, press "Send back" and say what needs to change; it goes back to draft.',
        'Someone other than the person who prepared or submitted the run must approve it.',
      ],
    },
    {
      title: 'Download every payslip of a month',
      steps: [
        'Open Payroll, choose an approved month and where.',
        'Press "Download all payslips" above the payslips. StoryMaze saves one PDF with a payslip to a page, in name order.',
        'For a very large team the payslips come as a zip of PDFs of 100 payslips each.',
        'Only people who may see every payslip have the button, and each download is kept in the audit log.',
      ],
    },
  ],
  flows: [
    flow(
      'A payroll month',
      start('Attendance finalized', WHO.hr),
      step('Prepare payroll', WHO.hr),
      ask('Any problems?', { label: 'Yes', text: 'Fix them (salaries, TDS and extras), then Prepare again', to: 'n2' }, { yes: 'No' }),
      step('Submit for approval', WHO.hr),
      ask('Approved?', { label: 'No', text: 'Send back with a note: back to draft', to: 'n2' }, { who: WHO.finance }),
      step('Payslips published; staff are told', WHO.stories),
      end('Month paid'),
    ),
  ],
  tips: [
    'Payroll is in whole rupees. Earnings are paid for payable days out of the days in the month.',
    "Professional tax follows the slabs of the branch's state when Payroll settings have them, otherwise the organisation's.",
    'A new version of Payroll settings applies from its month; approved payroll keeps the settings it used.',
    'Export the salary register to Excel or CSV from the run.',
    'Payslips open in the file viewer with "View"; "Download" saves the PDF.',
  ],
};
