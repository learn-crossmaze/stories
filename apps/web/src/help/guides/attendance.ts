import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'attendance',
  title: 'Attendance',
  summary:
    'Who is in today, each person\'s month, and corrections waiting for a decision. At the end of the month the attendance is finalized, and payroll is worked out from it.',
  where: 'Staff → Attendance; Master control → Shifts & holidays',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminAttendance, paths.adminSettingsSchedule],
  module: 'attendance',
  tasks: [
    {
      title: 'Look after today',
      steps: [
        'Open Attendance, tab Day. Each person shows their shift, check-in, check-out and time worked.',
        'Someone without a phone? Press "Check in" or "Check out" on their row to record it for them.',
        'To fix a day, press "Adjust", set the times and give a reason. "Clear times" marks the day as not worked.',
        'For several people at once, tick them and press "Adjust selected (N)"; "Use each person\'s own shift times" fills in their hours.',
      ],
    },
    {
      title: 'Decide corrections',
      steps: [
        'Open the Corrections tab. Each row shows the times the person asked for and why.',
        'Approve or reject each one (the person sees your reason), or tick several and press "Approve selected (N)".',
        'You can never decide your own correction.',
      ],
    },
    {
      title: 'Finalize a month',
      steps: [
        'Open the Month tab and choose the month and where (a branch, or head office).',
        'Decide the corrections and leave still waiting for that month first: finalizing waits for them.',
        'Press "Finalize month". Every day gets its final status and each person\'s summary (payable days) is worked out.',
        'Need a change afterwards? "Reopen month", correct it, and finalize again. Payroll should not use the month while it is open.',
      ],
    },
    {
      title: 'Set shifts and holidays',
      steps: [
        'Open Master control → Shifts & holidays.',
        'Make a shift with its start, end, break, grace minutes and the minutes that count as a half and a full day.',
        'A branch with different hours keeps its own timings under "At branches".',
        'Add the year\'s holidays, for every branch or for some.',
      ],
    },
  ],
  flows: [
    flow(
      'A month of attendance',
      start('The month starts', WHO.stories),
      step('Staff check in and out each day', WHO.employee),
      step('Managers fix missed punches and decide corrections', WHO.managers),
      ask('Corrections and leave for the month all decided?', { label: 'No', text: 'Decide them first: finalizing waits', to: 'n3' }),
      step('Finalize month', WHO.hr),
      ask('Anything wrong afterwards?', { label: 'No', text: 'Payroll uses the payable days', to: 'payroll' }),
      step('Reopen month, correct, finalize again', WHO.hr),
      end('Ready for payroll', 'payroll'),
    ),
  ],
  tips: [
    'Late means checking in more than the grace minutes after the shift starts.',
    'A missing check-out counts as half a day when the month is finalized.',
    'Payable days are present days, half days counted as half, weekly offs, holidays and paid leave.',
    'Nobody can adjust their own attendance.',
    'Export the Month tab to Excel or CSV for the month and place you chose.',
  ],
};
