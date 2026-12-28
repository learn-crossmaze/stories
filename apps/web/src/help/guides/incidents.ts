import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'incidents',
  title: 'Incidents',
  summary:
    'Record anything that went wrong at a branch (an injury, damage, a theft, a complaint, a safety problem), with the people involved, what happened and what was done; give it to someone to handle, follow it up with actions that have an owner and a due date, add photos, and close it with the outcome.',
  where: 'Operations → Incidents',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'DELIVERY_PERSON', 'HR_ADMIN'],
  routes: [paths.adminIncidents, paths.adminIncident(':incidentId'), paths.adminSettingsIncidents],
  module: 'incidents',
  tasks: [
    {
      title: 'Record an incident',
      steps: [
        'Open Operations → Incidents and press "Record an incident" (Branch Owners, Senior Librarians, Librarians, delivery staff and HR).',
        'Give the day and time, where at the branch, its kind and how serious it is, what happened in plain words and what was done at once.',
        'Add the people involved: a member found from their record, or anyone (staff, a visitor) by name.',
        'Tick "Restricted" for a sensitive matter: then only owners, HR and the people handling it see it.',
        'It gets the branch’s next incident number, and those who handle the branch’s incidents are told.',
      ],
    },
    {
      title: 'Handle it',
      steps: [
        'Open the incident from the list or from its notice. Each opening is recorded in the activity log.',
        'Press "Give to someone" to choose who handles it: they are told, and see it under Mine from then on.',
        'Add follow-up actions (what is to be done, who does it, by when). Their owner is told and marks each done.',
        'Add photos or a PDF (a statement, a bill for the damage). Each opening of a file is recorded too.',
      ],
    },
    {
      title: 'Close it',
      steps: [
        'When every action is done (or removed with a reason), press "Close with an outcome" and say how it ended.',
        'If something more turns up, a manager presses "Open again" with the reason; it goes back to its handler.',
      ],
    },
    {
      title: 'See the report',
      steps: [
        'The Report tab counts incidents by branch and kind over the months you choose, with how many are open now (Branch Owners, Senior Librarians and HR).',
        'Restricted incidents are counted too; the count says nothing about any one of them.',
      ],
    },
  ],
  flows: [
    flow(
      'An incident from start to close',
      start('Incident recorded', WHO.anyone),
      step('Given to someone to handle', WHO.managers),
      step('Follow-up actions done by their owners', WHO.anyone),
      ask('Every action done?', { label: 'No', text: 'Finish or remove the actions first', to: 'close' }, { yes: 'Yes' }),
      end('Closed with the outcome', 'close'),
    ),
  ],
  tips: [
    'If you look after every branch, choose "All branches" at the top of the console to see every branch\'s incidents, each with its branch. To record one, choose its branch first.',
    'The incident types offered are kept in Settings → Master Control → Incident types: add your own, or switch one off (incidents that have it keep it).',
    'Write what happened, not who is to blame: the record may be read by others later.',
    'HR and owners can mark an incident restricted, or lift it, with a reason.',
    'A member or employee named on an incident can’t be deleted as a mistaken record; close the membership or offboard them instead.',
    'Incidents are switched on in Master Control → Modules; they start off.',
  ],
};
