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
        'Forgot one? In My attendance, press "Request a correction", give the date, the times and the reason. Your manager decides. Your organisation may limit how many you ask for in a month and how far back: My attendance says how many you have used.',
        'Where your branch checks in only at the branch, your phone asks to share its location the first time: allow it, and check in at the branch. Working elsewhere on a day? Your manager sets a field day.',
      ],
    },
    {
      title: 'Check in at the kiosk',
      steps: [
        'Where your branch has a kiosk at the door, open My attendance and press "Set PIN": choose 4 to 6 digits you can remember (not 1234 or 1111).',
        'At the kiosk, tap your name and enter your PIN, or hold your staff card\'s QR code to its camera. The kiosk says whether you checked in or out.',
        'Five wrong PINs stop it for 15 minutes: check in on your phone meanwhile, or ask your manager.',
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
      title: 'Ask for short leave or a comp-off',
      steps: [
        'Where your leave policy allows it, My leave has "Ask for short leave": choose the day, the time you leave and for how long, and give a reason. It waits for your manager like leave.',
        'Worked on a weekly off or a holiday? Press "Ask for a comp-off" and choose that day. Once approved, the day is added to your Comp-off balance; use it before the date shown.',
        'Your short leave and comp-offs are listed on the same page. Cancel short leave before the day, or withdraw a comp-off while it waits.',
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
      title: 'See the assets you hold',
      steps: [
        'Where your organization keeps an asset register, My assets lists the equipment handed to you (a scanner, a computer, a bike), with its tag and since when.',
        'Give it back to your branch when you no longer need it, and before you leave: your exit can’t be completed while you hold any.',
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
