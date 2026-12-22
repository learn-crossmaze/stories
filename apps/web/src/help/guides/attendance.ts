import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'attendance',
  title: 'Attendance',
  summary:
    "Who is in today, each person's month, the register, where staff check in, changes made beyond the limits, corrections waiting for a decision, and each branch's own holidays. At the end of the month the attendance is finalized, and payroll is worked out from it.",
  where: 'Staff → Attendance; Staff → Attendance → Holiday calendar; Settings → Master Control → Shifts and holidays',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminAttendance, paths.adminHolidayCalendar, paths.adminSettingsSchedule],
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
      title: 'Read the register',
      steps: [
        'Open Attendance, tab Register, and choose the month and the branch (or head office).',
        'Each row is a person, each column a day: P present, H half day, A absent, L on leave, WO weekly off, HO holiday. A dot means late, ! no check-out, F in the field, B at another branch, * changed by hand.',
        'The leave rules add their own marks: S a day off counted as leave (sandwich rule), ⏱ short leave, ₹ a late mark that took half a day, ◐ a half working day, + a day off the branch made a working day. Point at a cell to read why.',
        'Totals follow each row. "Absences worth a look" lists people with two or more absences on Mondays or Fridays, or next to a holiday or leave.',
        'Press "Print" for a landscape copy with your organisation\'s logo, or "Export" for Excel or CSV.',
      ],
    },
    {
      title: 'Set where staff check in',
      steps: [
        'Open Attendance, tab Check-in places. Stand at the branch and press "Set area", then "Use my location"; or type the latitude and longitude.',
        'Choose a radius: 100 to 200 metres suits most branches (phones indoors are often 20 to 50 metres off).',
        'Switch on "Check in only at the branch" under Settings → Master Control → Shifts and holidays (for the organisation, or for one branch). From then on phones check in and out only inside the area.',
        'Someone working at another branch or out in the field? Press "Add field days", choose the person, where and the days. They check in at that branch\'s area, or from anywhere in the field.',
      ],
    },
    {
      title: 'Look at changes beyond the limits',
      steps: [
        'Settings → Master Control → Shifts and holidays can limit how many corrections a person asks for in a month and how far back.',
        "A manager's own change beyond those limits asks why; it is saved, and goes on the Exceptions tab. Adjusting several people at once, those beyond the limits stay in the dialog: say why and press again.",
        'HR opens Exceptions, reads why, and presses "Mark looked at" (with a note if needed). Nobody marks their own change.',
      ],
    },
    {
      title: 'Ask for a holiday, a working day or a half day at your branch',
      steps: [
        "Open Staff → Attendance → Holiday calendar and choose your branch and the year. The list shows the organisation's holidays and your branch's own changes.",
        'Press "Ask for a change", choose the date and what it should be: a holiday (the branch is closed), a working day (a weekly off or holiday becomes a normal day) or a half day. Give the reason.',
        'HR approves or rejects it; you get a notice either way. You can withdraw it while it waits.',
        'A month that is finalized cannot change: ask before the month is closed.',
      ],
    },
    {
      title: "Decide the branches' calendar requests (HR)",
      steps: [
        'Open Staff → Attendance → Holiday calendar and choose the branch. Requests waiting show Approve and Reject.',
        "Approving puts the day in the branch's calendar: attendance and new leave count it from then on. Rejecting needs a reason.",
        '"Undo" takes an approved change off the calendar again, with a reason, while its month is open.',
        'Approving or undoing is refused while someone at the branch has leave or short leave on that day: the message names them. Cancel it first, then they apply again once the calendar is changed.',
        'Press "Export" for the year\'s calendar of the branch as Excel or CSV.',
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
        'Press "Finalize month". Every day gets its final status and each person\'s summary (payable days) is worked out. The leave policy\'s late-mark rule is applied now: beyond the late marks allowed, each further one (or every few) takes half a day.',
        'Need a change afterwards? "Reopen month", correct it, and finalize again. Payroll should not use the month while it is open.',
      ],
    },
    {
      title: 'Set shifts and holidays',
      steps: [
        'Open Settings → Master Control → Shifts and holidays.',
        'Make a shift with its start, end, break, grace minutes and the minutes that count as a half and a full day.',
        'A branch with different hours keeps its own timings under "At branches".',
        "Add the year's holidays, for every branch or for some.",
        'Under "Checking in and the limits on changes", choose whether phones check in only at the branch, and the limits on corrections; a branch can keep its own.',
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
    'Late means checking in more than the grace minutes after the shift starts. Approved short leave at the start of the shift moves that time to its end. Coming in late on a weekly off or holiday never counts as a late mark.',
    'On a half working day, half the usual hours make a full day.',
    'A missing check-out counts as half a day when the month is finalized.',
    'Payable days are present days, half days counted as half, weekly offs, holidays and paid leave.',
    'Nobody can adjust their own attendance.',
    'Export the Month tab to Excel or CSV for the month and place you chose.',
    "A phone that is unsure of where it is gets at most the branch's radius again as slack: it can never check in from far away.",
    'A check-in at the desk or at a kiosk is not checked against the area.',
  ],
};
