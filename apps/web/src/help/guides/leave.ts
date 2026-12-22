import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'leave',
  title: 'Leave',
  summary:
    "Leave, short leave and comp-offs waiting for a decision, who is away, and everyone's balances. Balances are credited by themselves each month or year, by the rules of each leave type and the person's leave policy.",
  where: 'Staff → Leave; Settings → Staff settings → Leave types; Settings → Staff settings → Leave policies',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminLeave, paths.adminSettingsLeave, paths.adminSettingsLeavePolicies],
  module: 'leave',
  tasks: [
    {
      title: 'Decide leave requests',
      steps: [
        'Open Leave, tab Requests. Each request shows the person, the type, the dates and the days it takes.',
        "Approve or reject each one. Approve first shows who else is away then (below); press Approve there. A rejection needs a reason, and the days go back to the person's balance.",
        'Tick several and press "Approve selected (N)": StoryMaze shows each one\'s busiest day and warns on any that would leave the branch short, then "Approve selected (N)" there approves them together.',
        'You can never approve your own leave.',
      ],
    },
    {
      title: 'See who else is away before deciding',
      steps: [
        'On the Requests tab (or an employee\'s Leave tab), press "Approve" on a waiting request. Nothing is approved yet.',
        'The window lists everyone else at the branch on approved or waiting leave on any of those days, marking those in the same department, and says how many would be away on the busiest day.',
        "If that is more than the branch's warning share of its staff (or of the department), it warns you. The decision is still yours: Approve or Reject from the same window.",
      ],
    },
    {
      title: 'Decide short leave and comp-offs',
      steps: [
        'Open Leave, tab Short leave: each request shows the day, the time and for how long. Approve, or reject with a reason.',
        'Approved short leave counts as time worked. It excuses only its own time: short leave at the start of the shift lets the person come in when it ends, at the end lets them leave when it starts.',
        'Tab Comp-off: someone who worked on a weekly off or a holiday asks for the day back. StoryMaze has checked their attendance for that day. Approve, or reject with a reason.',
        'An approved comp-off is added to their Comp-off balance, to take like any leave before it expires. Each day off taken uses the comp-off that expires first, so a day after every unused one has expired is refused. The same tab lists the comp-off days still to use and when each expires.',
        'You can never decide your own.',
        'Under the waiting ones, the tab lists the approved short leave of this month and later. If you adjust leave, "Cancel" on someone\'s short leave (waiting or approved) asks for the reason, and they are told.',
        'The Dashboard counts the short leave and comp-offs waiting for you, each linking to its tab.',
      ],
    },
    {
      title: 'Record leave for someone',
      steps: ['Press "Record leave" and choose the person, the type and the dates.', 'Tick "Approve it now" to approve it at once, or leave it unticked to keep it waiting under Requests.'],
    },
    {
      title: 'Look after balances',
      steps: [
        "The Balances tab shows each person's balance for the year; open one for its history.",
        '"Adjust balance" adds or removes days (negative to remove), for opening balances and corrections. The reason is kept.',
        'Credits run by themselves every day. To credit a month that was missed, press "Credit leave" and choose the month.',
        'The Away tab shows who has approved leave this month.',
      ],
    },
    {
      title: 'Set leave types',
      steps: [
        'Open Settings → Staff settings → Leave types.',
        'For each type: paid or not, the days a year (or no limit, or granted by HR), credited monthly or yearly, how many days carry into the next year, and whether half days are allowed.',
        'Under "Branch by branch", a branch may offer only some types.',
        'Under "Warn when many are away", set the share of staff away on one day above which approvers are warned (25% unless you change it). A branch may keep its own.',
      ],
    },
    {
      title: 'Set leave policies',
      steps: [
        'Open Settings → Staff settings → Leave policies. The first time, press "Set up the Standard policy": it is what everyone has today, now shown and changeable. Nothing changes for anyone.',
        'Press "New policy" (or "Edit" on one). Choose the leave types it gives, each with its own days a year, how they are credited (monthly, yearly, after probation or by hand), how many carry into the next year, and whether unused days may be paid out.',
        "Set its working week (weekdays off, or the branch's, and which Saturdays are off), the late marks allowed a month and how often one more takes half a day, short leave (how long, how many times a month), the sandwich rule, and after how many days a comp-off expires.",
        'A change to a policy people already follow starts next month: what was credited and the months already finalized stay as they were.',
        'Under "Which policy each job title follows", choose a policy for each job title, and the default for the rest.',
        'For one person, open their profile, tab Leave, and press "Change leave policy" (with a reason).',
        'A different policy for a job title or a person, or a new job title, starts next month: this month stays on the policy it started with. The Leave tab shows the one coming.',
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
      end("Counted in the month's payable days (paid types)"),
    ),
  ],
  tips: [
    "Leave days skip the person's weekly offs and holidays at their branch. A half day is a single date.",
    'With the sandwich rule on, weekly offs and holidays between two days of leave count as leave too. The request says which days.',
    'A person sees and asks only for the leave types their policy gives.',
    'The leave year is the calendar year; one request stays within one year and covers at most 45 days.',
    "Unused days carry into the new year up to the type's limit, when the year's first credit runs.",
    "Cancelling someone else's leave needs a note, and works out attendance for those days again.",
  ],
};
