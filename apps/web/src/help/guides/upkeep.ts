import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'upkeep',
  title: 'Upkeep tasks',
  summary:
    'Report a problem at the branch with a photo, give it to someone on staff or an outside handyman with a due date, mark it done with a photo of the work, and sign it off or reopen it. What it cost is recorded, and the bill can be raised as an expense.',
  where: 'Branch upkeep → Upkeep tasks',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON', 'HR_ADMIN', 'FINANCE_ADMIN', 'EMPLOYEE'],
  routes: [paths.opsUpkeep],
  module: 'upkeep',
  tasks: [
    {
      title: 'Report a problem',
      steps: [
        'Open Branch upkeep → Upkeep tasks and press "Report a problem".',
        'Say what is wrong and where, add more about it if it helps, choose how urgent it is and add a photo (JPEG or PNG).',
        'Press "Report a problem". It gets a number, and the branch’s Owner and Senior Librarians are told.',
        'Everyone sees the problems they reported and the ones given to them; the branch’s managers see all of them.',
      ],
    },
    {
      title: 'Give it to someone (Owners and Senior Librarians)',
      steps: [
        'Open the task and press "Give to someone".',
        'Choose someone on staff at the branch who can see upkeep tasks, or an outside handyman with their name and phone number, and the day it is due. Add a note if it helps.',
        'Press "Give to someone". The member of staff is told; a handyman is called on the number shown on the task.',
        'Give it to someone else the same way while it is not done yet.',
      ],
    },
    {
      title: 'Mark it done',
      steps: [
        'The person it was given to opens it and presses "Mark done"; for a handyman, a manager does.',
        'Say what was done and add a photo that shows the problem fixed: it is needed. A manager can also record what it cost.',
        'The person who reported it and the managers are told to sign it off.',
      ],
    },
    {
      title: 'Sign it off or reopen it',
      steps: [
        'The person who reported it, or a manager, opens it and looks at the photos. Nobody signs off a task they marked done themselves, unless a manager marked a handyman’s work done.',
        'Press "Sign off" to close it, or "Reopen" and say what is still wrong: it goes back to the person it was given to, with a new due date if you set one.',
      ],
    },
    {
      title: 'Record the cost and raise the bill',
      steps: [
        'A manager presses "Record the cost" and enters the amount in rupees, with a note if needed.',
        'Where Bills and expenses is on at the branch, "Raise the bill as an expense" opens Expenses with the task filled in, to attach the bill and send it for approval as any other expense.',
      ],
    },
    {
      title: 'Keep up with overdue tasks',
      steps: [
        'Choose "Overdue" under Show to see the tasks past their due date. The Dashboard counts them too.',
        'Each morning everyone hears of their own overdue tasks, and the managers of all the branch’s.',
      ],
    },
  ],
  flows: [
    flow(
      'A problem from report to sign-off',
      start('Someone at the branch reports a problem with a photo', WHO.anyone),
      step('Given to someone on staff or a handyman, with a due date', WHO.managers),
      step('Marked done with a photo of the work', WHO.anyone),
      ask('Is it fixed properly?', { label: 'No', text: 'Reopened with what is still wrong; it goes back to them' }, { who: 'The person who reported it or a manager', yes: 'Yes' }),
      end('Signed off and closed'),
    ),
  ],
  tips: [
    'A task can be cancelled with a reason while it is open; the reason is kept.',
    'Every step is in the activity log, and the photos are kept privately: only those who may see the task can open them.',
    'Upkeep tasks are switched on per branch in Master control → Modules.',
  ],
};
