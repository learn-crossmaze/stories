import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'leave',
  title: 'Leave',
  summary:
    'Leave waiting for a decision, who is away, and everyone\'s balances. Balances are credited by themselves each month or year, by the rules of each leave type.',
  where: 'Staff → Leave; Master control → Leave types',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminLeave, paths.adminSettingsLeave],
  module: 'leave',
  tasks: [
    {
      title: 'Decide leave requests',
      steps: [
        'Open Leave, tab Requests. Each request shows the person, the type, the dates and the days it takes.',
        'Approve or reject each one. A rejection needs a reason, and the days go back to the person\'s balance.',
        'Tick several and press "Approve selected (N)" to approve them together.',
        'You can never approve your own leave.',
      ],
    },
    {
      title: 'Record leave for someone',
      steps: [
        'Press "Record leave" and choose the person, the type and the dates.',
        'Tick "Approve it now" to approve it at once, or leave it unticked to keep it waiting under Requests.',
      ],
    },
    {
      title: 'Look after balances',
      steps: [
        'The Balances tab shows each person\'s balance for the year; open one for its history.',
        '"Adjust balance" adds or removes days (negative to remove), for opening balances and corrections. The reason is kept.',
        'Credits run by themselves every day. To credit a month that was missed, press "Credit leave" and choose the month.',
        'The Away tab shows who has approved leave this month.',
      ],
    },
    {
      title: 'Set leave types',
      steps: [
        'Open Master control → Leave types.',
        'For each type: paid or not, the days a year (or no limit, or granted by HR), credited monthly or yearly, how many days carry into the next year, and whether half days are allowed.',
        'Under "Branch by branch", a branch may offer only some types.',
      ],
    },
  ],
  flows: [
    flow(
      'A leave request',
      start('Apply for leave (My leave)', WHO.employee),
      step('The days are set aside from the balance', WHO.stories),
      ask('Approved?', { label: 'No', text: 'Rejected with a reason: the days go back to the balance' }, { who: WHO.managers }),
      step('Attendance shows the days as on leave', WHO.stories),
      end('Counted in the month\'s payable days (paid types)'),
    ),
  ],
  tips: [
    'Leave days skip the person\'s weekly offs and holidays at their branch. A half day is a single date.',
    'The leave year is the calendar year; one request stays within one year and covers at most 45 days.',
    'Unused days carry into the new year up to the type\'s limit, when the year\'s first credit runs.',
    'Cancelling someone else\'s leave needs a note, and works out attendance for those days again.',
  ],
};
