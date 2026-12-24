import { paths } from '../../paths';
import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'resignations',
  title: 'Reporting lines and resignations',
  summary: 'Who reports to whom, shown as an org chart; requests that go to the person’s manager first; and resignations handed in from the person’s own login, agreed by HR, with the exit checklist.',
  where: 'Staff → Employees → Org chart, Resignations; Settings → Master Control → Reporting lines and notice; My employment → Resignation',
  // Everyone on staff: anyone may resign, and anyone may be chosen to interview.
  roles: EVERYONE,
  routes: [paths.adminOrgChart, paths.adminResignations, paths.adminSettingsLines, paths.adminMyResignation],
  module: 'people',
  tasks: [
    {
      title: 'Set who someone reports to',
      steps: [
        'Open their record under Staff → Employees and change "Reports to" on its details.',
        'Nobody can report to themselves, and the line can’t go round in a circle (A to B to A): StoryMaze refuses it and says why.',
        'Staff → Employees → Org chart shows the tree for a branch or a department. Press "Print" for a paper copy.',
      ],
    },
    {
      title: 'Send requests to the manager first (HR)',
      steps: [
        'Open Settings → Master Control → Reporting lines and notice.',
        'Under Reporting lines, choose "Yes, manager first", the hours the manager has, and how many hours before that they are reminded. Press "Save".',
        'From then on, leave, short leave, comp-off, attendance corrections and the expenses staff raise for themselves (not vendor bills) of someone with a manager go to that manager first. Requests already waiting stay as they were.',
        'Where the manager hasn’t decided in time, the request goes to everyone who approves it at the branch, and they are told.',
        'The manager still needs the right to approve it at the person’s branch (for an expense above the branch’s limit, at every branch). A manager without it isn’t sent requests: they go to everyone who approves, as before.',
      ],
    },
    {
      title: 'Decide a request that is with a manager',
      steps: [
        'Staff → Leave and Staff → Attendance (Corrections) show "With … until …" beside a request with its manager, and an expense says so on its page. Only the manager (or a Super Admin) can decide it until then.',
        'The manager sees "Waiting for you until …" and decides it as usual.',
        'If the manager loses the right to approve meanwhile, StoryMaze lets the others decide it at once, but the buttons show only when its hours pass. To decide it sooner, ask a Super Admin.',
      ],
    },
    {
      title: 'Set the notice periods (HR)',
      steps: [
        'Open Settings → Master Control → Reporting lines and notice. Under Notice periods enter the organisation’s days.',
        'For a job title with a different notice period, enter its days in the table. Leave it empty to use the organisation’s. Press "Save".',
      ],
    },
    {
      title: 'Hand in your resignation',
      steps: [
        'Open My employment → Resignation. It shows your notice period and the day it ends.',
        'Propose your last working day, write a few words of reason and press "Hand in resignation".',
        'HR and your manager are told. Until HR accepts it, you can press "Withdraw resignation".',
      ],
    },
    {
      title: 'Accept a resignation (HR)',
      steps: [
        'Open Staff → Employees → Resignations. "Waiting" lists those handed in.',
        'Press "Accept". The last working day starts as the one proposed. Another day needs a reason, which is kept. A day before the notice period ends shortens the notice: it is marked so and needs a reason too, even when it is the day the person proposed.',
        'The person serves notice from then on and is told their last working day. A manager sees their own people’s resignations here too, but only HR accepts them.',
      ],
    },
    {
      title: 'Refuse a resignation (HR)',
      steps: [
        'In Staff → Employees → Resignations, "Waiting", press "Refuse" beside it.',
        'Write the reason the person will read (for example, the notice that must be served first), and press "Refuse resignation".',
        'The person is told, sees the reason under My employment → Resignation, and keeps working as before. They can hand in a new one later.',
      ],
    },
    {
      title: 'Change the last working day after accepting (HR)',
      steps: [
        'In "Serving notice", press "Change last day" beside the person.',
        'Choose the new day, earlier or later, and write why. A day before the notice period ends releases them early: it is marked so.',
        'The person is told; each change, with its reason and who made it, is listed on the resignation and in the audit log.',
      ],
    },
    {
      title: 'Work through the exit checklist (HR)',
      steps: [
        'In Staff → Employees → Resignations, open "Serving notice" and press "Exit checklist" beside the person.',
        'Tick each step as it is done: work handed over, documents returned and given, and the final settlement, with a note of what it pays or recovers.',
        'Where the asset register is on, "Assets of the organisation returned" lists what they still hold. It ticks itself once everything is taken back under Assets. To tick it while something is still with them, choose why (written off, or to be recovered later) and write a note: the offboarding can then be completed. Once they have left, a written-off asset is disposed of under Assets without taking it back; one to be recovered is taken back when it comes.',
        'The day after the last working day the person moves to offboarding by themselves and their sign-in to StoryMaze ends. Nobody can punch them in or record leave for them after their last day.',
        'Complete the offboarding on their record once these steps and the offboarding checklist are done.',
      ],
    },
  ],
  flows: [
    flow(
      'A resignation from handing it in to leaving',
      start('Resignation handed in with a proposed last day', WHO.employee),
      ask('Withdrawn before HR accepts it?', { label: 'No', text: 'HR accepts it (or refuses it, with a reason)' }, { yes: 'Yes: nothing changes', who: WHO.employee }),
      step('Serving notice; the exit checklist is worked through', WHO.hr),
      step('The day after the last day: offboarding starts and the sign-in ends', WHO.stories),
      step('Offboarding completed once the checklists are done', WHO.hr),
      end('The person has left'),
    ),
    flow(
      'A leave request with a reporting line',
      start('Leave asked for by someone with a manager', WHO.employee),
      ask('Did the manager decide in time?', { label: 'No', text: 'It goes to everyone who approves leave at the branch' }, { yes: 'Yes: decided by the manager', who: WHO.managers }),
      end('Decided as usual'),
    ),
  ],
  tips: [
    'Reporting lines start switched off: nothing changes until HR switches them on.',
    'The org chart shows only people working here; someone whose manager works elsewhere is shown at the top with a note.',
    'A resignation can’t be handed in twice: withdraw the first, or ask HR.',
    'When HR moves someone to another branch, their resignation moves with them: HR there sees and accepts it.',
  ],
};
