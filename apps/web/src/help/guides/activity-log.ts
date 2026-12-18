import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'activity-log',
  title: 'Activity log',
  summary:
    'Every change anyone makes in Stories is recorded: who did what, to which record, and when. The details (before and after) show only to people who may see that kind of record.',
  where: 'Organization → Audit log',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
  routes: [paths.adminAudit],
  tasks: [
    {
      title: 'Find out who changed something',
      steps: [
        'Open Organization → Audit log. The newest entries come first: when, the action, the record and who did it.',
        'Choose a branch to see only its entries, or "All my branches".',
        'Open an entry\'s Details to see the values before and after.',
        'Press a record\'s name ("Show only this record") to follow its changes; "Show all records" goes back.',
      ],
    },
    {
      title: 'A member\'s or employee\'s own history',
      steps: [
        'On a member\'s page, the Audit trail tab lists everything done for that member (loans, payments, reservations, deposits).',
        'On an employee\'s profile, the History tab lists the changes to their record with the dates they apply from.',
      ],
    },
  ],
  flows: [
    flow(
      'Reading an entry',
      start('Open an entry', WHO.anyone),
      ask('May you see this kind of record?', { label: 'No', text: '"Details hidden: you don\'t have access to this kind of record."' }),
      step('Before and after are shown', WHO.stories),
      end('Follow the record with "Show only this record"'),
    ),
  ],
  tips: [
    'Nothing in the log can be changed or deleted.',
    'Changes made by Stories itself (scheduled work) are shown as "System (automatic)".',
    'Changes made with a reason (rejections, corrections, adjustments) keep the reason in the entry.',
    'Showing a full bank account or Aadhaar number is itself recorded.',
  ],
};
