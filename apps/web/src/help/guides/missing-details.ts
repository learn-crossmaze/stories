import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'missing-details',
  title: 'Records missing details',
  summary:
    'Members and employees of the branch whose record lacks something the organisation needs, such as a phone number, date of birth, guardian, Aadhaar number or salary bank account, with a link to fill in each one.',
  where: 'Members & enquiries → Members → Missing details',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
  routes: [paths.adminMissingDetails],
  module: 'missingDetails',
  tasks: [
    {
      title: 'Find records to complete',
      steps: [
        'Open Members & enquiries → Members → Missing details. It shows the branch you are working at; choose Members or Employees if you see both.',
        'Each chip says how many records lack that detail. Press one to list only those; "Missing anything" lists them all.',
        'The Missing column says what each record lacks. Press "Fill in" to open the record and complete it.',
        'Once saved, the record leaves the list by itself.',
      ],
    },
    {
      title: 'Choose what members need (Master Control)',
      steps: [
        'Press "Choose what members need" (for those who manage the organisation\'s settings).',
        'Tick the details every member should have: mobile number, email, date of birth, address, guardian, Aadhaar number. Then Save.',
        "A child's phone, email and address are their guardian's, so for children only the guardian, date of birth and Aadhaar number count.",
      ],
    },
  ],
  flows: [
    flow(
      'Completing records',
      start('The Dashboard shows records missing details', WHO.counter),
      step('Open Missing details and press a chip', WHO.counter),
      step('Fill in each record and save', WHO.counter),
      end('The list is empty'),
    ),
  ],
  tips: [
    "Employees need a phone and an email, a salary bank account once they are paid a salary (unless Master Control → Staff details doesn't collect bank accounts), the details HR asks everyone for in Settings → Master data → Job titles & checklists, and the ID details Staff details marks as needed.",
    'Closed memberships and people who have left are not listed.',
    "StoryMaze gets a branch's older records ready once: early each morning where this is switched on, or the first time the list or the Dashboard opens, whichever comes first.",
  ],
};
