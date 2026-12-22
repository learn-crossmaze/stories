import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'employees',
  title: 'Employees',
  summary: 'Everyone who works for the organisation, from the day they are added to the day they leave: their records, onboarding and exit checklists, and the access they have to StoryMaze.',
  where: 'Staff → Employees (Employees, Overview); Settings → Master data → Job titles & checklists',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminPeople, paths.adminPeopleOverview, paths.adminHrSettings],
  module: 'people',
  tasks: [
    {
      title: 'Add an employee',
      steps: [
        'Open Employees and press "Add employee". This is the only way people are added.',
        'Enter their name, email and phone, and place them: branch, department, job title, manager, type of employment and joining date.',
        'If their email belongs to a StoryMaze account, the last step "Give StoryMaze access" picks their roles and branches. "Skip for now" leaves it for the Access tab.',
        'Adding several people? "Add and add another" keeps the placement for the next one.',
      ],
    },
    {
      title: 'Onboard someone',
      steps: [
        'Open the person\'s profile, tab "Onboarding & exit", and press "Start onboarding". Their onboarding checklist opens.',
        'Tick each item as it is done. New staff fill in their own details under "Complete my profile".',
        'When every required item is ticked and the joining date is set, press "Mark as joined".',
      ],
    },
    {
      title: 'Someone leaves',
      steps: [
        '"Record resignation" with the last working day and the reason. "Withdraw resignation" undoes it.',
        '"Start offboarding" opens the exit checklist (use it for terminations too).',
        'Tick every required item, then "Complete offboarding". All their roles in the organisation are removed at once.',
        '"Rehire" starts onboarding again later; the history is kept.',
      ],
    },
    {
      title: 'Give or change access',
      steps: [
        'Open the person\'s profile, tab "Access". "Give access" sets their roles and branches and links their StoryMaze account in one step.',
        "Every change to someone's access asks for a reason, kept in the audit log.",
        'Organisation → Users reviews everyone who can sign in: "Edit access" changes their roles; under More, "Deactivate" and "Reactivate".',
        "Roles of your organisation's own are made in Organisation → Roles.",
      ],
    },
    {
      title: 'Print staff ID cards',
      steps: [
        'For one person: on their profile open "More" and press "Staff ID card", then print or download it.',
        'For many: on Employees tick the people (the box at the top ticks every row shown), open "Bulk actions" and press "ID cards (PDF)". With nothing ticked, "ID cards for everyone listed" takes the list as filtered.',
        'StoryMaze saves one PDF of A4 pages, ten cards to a page with lines to cut along. Only people working here get a card; up to 100 cards in one file.',
      ],
    },
    {
      title: 'Delete an employee added by mistake (Super Admins)',
      steps: [
        'Only for someone added by mistake: no payslip published, nobody reports to them and they have no roles here. Anyone else is kept; offboard them instead.',
        'On the person\'s profile open "More" and press "Delete". StoryMaze first lists what would be deleted, or why the record is kept.',
        'Type the employee number shown to confirm, then "Delete for good". It cannot be undone; the audit log keeps a note of it.',
      ],
    },
  ],
  flows: [
    flow(
      "An employee's life in StoryMaze",
      start('Add employee', WHO.hr),
      step('Start onboarding: the checklist opens', WHO.hr),
      step('Tick the items; the new person completes their profile', WHO.employee),
      ask('Every required item ticked and a joining date set?', { label: 'No', text: 'Finish the checklist first', to: 'n3' }),
      step('Mark as joined', WHO.hr),
      step('Give access: roles and branches', WHO.managers),
      ask('Leaving?', { label: 'No', text: 'They keep working; changes go into History' }, { yes: 'Yes' }),
      step('Record resignation or Start offboarding', WHO.hr),
      step('Complete offboarding: all roles removed', WHO.hr),
      end('Offboarded (Rehire is possible later)'),
    ),
  ],
  tips: [
    'Nobody can change their own status.',
    'The bank account number is masked; "Show full number" is recorded in the audit log.',
    'Branch managers add and look after people at their own branches; HR and head office everywhere.',
    'Job titles and the onboarding and offboarding checklists are set in Settings → Master data → Job titles & checklists.',
    'The Overview shows head counts, joiners and leavers, and what is waiting for HR.',
  ],
};
