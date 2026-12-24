import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'upkeep',
  title: 'Facility',
  summary:
    'Report a problem at the branch with a photo; managers make it a task or set it aside with a reason. Tasks move across a board from Open to Closed: given to staff or a handyman from the list, put on hold with a reason, marked done with a photo of the work and attested by the person who raised it. A task not attested in time is closed and counted against the branch.',
  where: 'Operations → Facility; Operations → Report a problem',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON', 'WEBSITE_EDITOR', 'HR_ADMIN', 'FINANCE_ADMIN', 'ACCOUNTANT', 'FACILITY_MANAGER', 'EMPLOYEE'],
  // The Compliance tab (also the checklists', no one module) falls under paths.opsFacility, as every Facility tab does.
  routes: [paths.opsFacility, paths.opsFacilityReports, paths.opsHandymen, paths.opsReportProblem],
  module: 'upkeep',
  tasks: [
    {
      title: 'Report a problem',
      steps: [
        'Open Operations → Report a problem (anyone on staff).',
        'Say what is wrong and where, add more about it if it helps, choose how urgent it is and add a photo (JPEG or PNG).',
        'Press "Report it". It gets a number, and the branch’s managers are told.',
        '"What you reported" on the same page shows what became of each: made a task, set aside with the manager’s reason, or fixed.',
      ],
    },
    {
      title: 'Make a report a task, or set it aside (managers)',
      steps: [
        'Open Operations → Facility → Reported problems. "Waiting for you" lists the reports nobody has looked at yet; the menu counts them.',
        'Open one and press "Make it a task": choose its priority, category, an asset if it is about one, who does it and the due date. Leave the date empty for the usual one for its priority.',
        'Or press "Set aside" and say why: the person who reported it sees the reason.',
      ],
    },
    {
      title: 'Work on the board',
      steps: [
        'Open Operations → Facility → Tasks. The tiles count open, overdue and urgent tasks and the average days to close; the board has a column for Open, In progress, On hold, Done (to attest) and Closed.',
        'Filter by whose tasks ("Mine & unassigned" shows yours and the ones nobody has taken), priority, category or only overdue, or find one by number or words.',
        'Managers raise a task straight away with "New task".',
        'Open a task to start it, tick its steps, add a comment or a photo, or put it on hold and say what it is waiting for; "Resume" starts it again. The person doing it is told of comments.',
      ],
    },
    {
      title: 'Give it to someone (managers)',
      steps: [
        'Press "Give to someone" on the task.',
        'Choose someone on staff at the branch, a handyman from the list, someone else called once with their name and phone, or nobody yet: then the first to start it takes it.',
        'The member of staff is told; a handyman is called on the number shown on the task.',
      ],
    },
    {
      title: 'Mark it done and attest it',
      steps: [
        'The person doing it presses "Mark done", says what was done and adds a photo that shows the problem fixed: it is needed. A manager can also record what it cost.',
        'The person who raised it, or a manager, opens it within the attest days (Master Control → Facility) and presses "Attest" to close it, or "Send back" with what is still wrong.',
        'A task not attested in time is closed as "not attested" each morning and counted against the branch on the Compliance tab.',
      ],
    },
    {
      title: 'Keep the handymen list (managers)',
      steps: [
        'Open Operations → Facility → Handymen and press "Add a handyman": name, mobile, what they do and the branches that call them.',
        'Their usual rate is shown only to those allowed to see rates.',
        'Stop calling one with a reason; they are no longer offered for new tasks and the tasks they did keep their name.',
      ],
    },
    {
      title: 'Record the cost and raise the bill',
      steps: [
        'A manager presses "Record the cost" and enters the amount in rupees, with a note if needed.',
        'Where Bills and expenses is on at the branch, "Raise the bill as an expense" opens it with the task filled in, to attach the bill and send it for approval.',
      ],
    },
    {
      title: 'See how the branch keeps up',
      steps: [
        'Open Operations → Facility → Compliance: each branch’s checklist score over 30, 60 or 90 days with the tasks not attested; then for your branch, for each of the last six months the tasks closed, the average days to close and those closed without attestation, with the list of those tasks, and the late and missed checklists.',
        'A task raised by a checklist’s Not OK items says which checklist it came from and has a step for each item.',
        'Each morning everyone hears of their own overdue tasks, and the managers of the branch’s; a task overdue past the escalation days is raised once with those who run facility work for every branch.',
      ],
    },
  ],
  flows: [
    flow(
      'A problem from report to closing',
      start('Someone at the branch reports a problem with a photo', WHO.anyone),
      ask('Worth working on?', { label: 'No', text: 'Set aside with a reason the reporter sees' }, { who: WHO.managers, yes: 'Yes: made a task' }),
      step('Given to someone on staff or a handyman, with a due date', WHO.managers),
      step('Marked done with a photo of the work', WHO.anyone),
      ask('Fixed properly?', { label: 'No', text: 'Sent back with what is still wrong' }, { who: 'The person who raised it or a manager', yes: 'Yes' }),
      end('Attested and closed; not attested in time, closed and counted against the branch'),
    ),
  ],
  tips: [
    'If you work on every branch\'s tasks, choose "All branches" at the top of the console to see them all on one board, each card naming its branch. To raise a task, choose its branch first.',
    'A task can be cancelled with a reason while it is not done; the reason is kept.',
    'Every step is in the activity list, and the photos are kept privately: only those who may see the task can open them.',
    'Categories, due days by priority, open days, escalation days and attest days are set in Master Control → Facility.',
    'Facility tasks are switched on per branch in Master Control → Modules.',
  ],
};
