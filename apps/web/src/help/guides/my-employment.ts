import { paths } from '../../paths';
import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'my-employment',
  title: 'My employment',
  summary:
    'Your own job in Stories: your profile, checking in and out, asking for leave, your payslips, and how the console looks for you. Your organization may not use every part.',
  where: 'My employment',
  roles: EVERYONE,
  routes: [paths.adminMe],
  tasks: [
    {
      title: 'Check in and out',
      steps: [
        'On the Dashboard\'s Today card, or in My attendance, press "Check in" when you start. Stories records the time itself.',
        'Press "Check out" when you leave. A shift that goes past midnight closes the next morning.',
        'Forgot one? In My attendance, press "Request a correction", give the date, the times and the reason. Your manager decides.',
      ],
    },
    {
      title: 'Ask for leave',
      steps: [
        'Open My leave. Your balance for each type of leave is at the top.',
        'Press "Apply for leave", choose the type and the dates (or a half day), and give a reason.',
        'Weekly offs and holidays are not counted. The request waits for your manager; you are told when it is decided.',
        'You can cancel a request from its row; the days go back to your balance.',
      ],
    },
    {
      title: 'See your payslips',
      steps: [
        'Open My payslips. A month shows once its payroll is approved.',
        'Press "View" to open the payslip in the file viewer, or "Download" to save the PDF.',
      ],
    },
    {
      title: 'Your profile and the console',
      steps: [
        'Open My profile (also in your account menu) to see your job, contact details and documents.',
        'While you are joining, "Complete my profile" asks for the details and documents HR needs from you.',
        'When HR releases your offer letter, "Your offer letter" on My profile (and Complete my profile while you join) lets you read it and press "I accept", or "Decline" with a reason, before the date to accept by. HR is told of your answer.',
        'Appearance (in your account menu) sets light or dark, an accent colour, text size and more, for you only.',
      ],
    },
  ],
  flows: [
    flow(
      'A working day',
      start('Arrive at work', WHO.employee),
      step('Check in on the Today card', WHO.employee),
      step('Check out when you leave', WHO.employee),
      ask('Was a time missed or wrong?', { label: 'No', text: 'Nothing else to do: the day is recorded' }),
      step('Request a correction with the reason', WHO.employee),
      step('Your manager approves or rejects it', WHO.managers),
      end('Day recorded; it counts at month end'),
    ),
  ],
  tips: [
    'Payable days are worked out from finalized attendance and approved leave: check in and out every day you work.',
    'Arriving later than the grace minutes after your shift starts marks you late.',
    'Nobody can approve their own leave or adjust their own attendance.',
    'Your bank details are masked everywhere; only HR can see the full number, and that is recorded.',
  ],
};
