import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'branch-checklists',
  title: 'Branch checklists',
  summary:
    'The opening, closing and monthly safety checklists, and your own, filled in on duty on the days their schedule has them: tick each item, say why one could not be done, add the photos asked for. Late and missed ones are flagged, and nothing changes after a checklist is submitted.',
  where: 'Operations → Facility → Checklists; Operations → Facility → Checklist setup',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FACILITY_MANAGER', 'EMPLOYEE'],
  routes: [paths.opsChecklists, paths.opsChecklistSetup],
  module: 'checklists',
  tasks: [
    {
      title: 'Fill in today’s checklist',
      steps: [
        'Open Operations → Facility → Checklists. "Today" lists the checklists due today with the time each should be in by.',
        'Press "Start" (or "Continue" if someone has started it). Everyone on duty fills in the same one.',
        'For each item choose Done, or "Could not be done" and say why. An item marked "Photo needed" needs its photo: take it with the phone’s camera.',
        'Press "Submit checklist". After its time it is marked late. Once submitted, nothing on it changes.',
      ],
    },
    {
      title: 'Make the checklists (Owners and Senior Librarians)',
      steps: [
        'Open Operations → Facility → Checklist setup and press "New checklist".',
        'Name it and choose its kind; an opening, closing or monthly safety checklist can start from ready-made items you change. Add, remove and order the items, and tick "Needs a photo" where one is wanted.',
        'Choose whether it is for every branch or this branch only, and save. Changing it later leaves checklists already started alone.',
      ],
    },
    {
      title: 'Set when they are filled in',
      steps: [
        'On Checklist setup, open "Schedules" and press "New schedule".',
        'Choose the checklist, how often (every day, on some days of the week, or on a date from 1 to 28 each month) and the time it should be in by.',
        'Pause a schedule to stop it for a while without deleting it.',
        'Changing the checklist or the days of a schedule starts it afresh from that day: earlier days are not counted as missed by the new days. A checklist started on a day that has passed and never submitted still counts as missed.',
      ],
    },
    {
      title: 'See the history and the late and missed ones',
      steps: [
        'On Checklists, open "History" and choose a month to see every checklist filled in, who submitted it and how many items could not be done.',
        'Open Operations → Facility → Compliance for the last 30 days: those submitted after their time, and days that ended without them. The Dashboard counts them too.',
        'Each morning a day that ended without its checklist is recorded as missed, and the branch’s managers are told.',
      ],
    },
  ],
  flows: [
    flow(
      'A day’s checklist',
      start('The schedule has a checklist today', WHO.stories),
      step('Started and filled in by the person on duty', WHO.counter),
      ask('Every item answered, with its photos?', { label: 'No', text: 'It cannot be submitted until each is' }, { yes: 'Yes' }),
      step('Submitted; late if after its time', WHO.counter),
      end('Kept unchanged in the history'),
    ),
  ],
  tips: [
    'A day that ends without the checklist counts as missed; it is recorded the next morning.',
    'Photos are kept privately: only those who see the branch’s checklists can open them.',
    'Branch checklists are switched on per branch in Master Control → Modules.',
  ],
};
