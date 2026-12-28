import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'branch-checklists',
  title: 'Branch checklists',
  summary:
    'The opening and closing checklists filled in on duty, and the checklists that come due every week, month, quarter, half-year or year, such as pest control and fire safety. Answer each item OK, Not OK or N/A with a note, add the photos asked for, and the Not OK items become one facility task. A second person may review it, and Compliance gives each branch a score.',
  where: 'Operations → Facility → Checklists; Operations → Facility → Checklist setup; Operations → Facility → Compliance',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'FACILITY_MANAGER', 'EMPLOYEE'],
  routes: [paths.opsChecklists, paths.opsChecklistSetup],
  module: 'checklists',
  tasks: [
    {
      title: 'Fill in a checklist that is due',
      steps: [
        'Open Operations → Facility → Checklists. "Due now" lists the checklists you can fill in: today’s opening and closing ones with their time, and those due this week, month, quarter or year with their last day.',
        'Press "Start" (or "Continue" if it has been started). Everyone on duty fills in the same one. "Filled in by other roles" means the checklist names who fills it in.',
        'For each item choose OK, Not OK or N/A. Not OK and N/A need a note saying what you found. An item marked "Photo needed" needs its photo unless it is N/A: take it with the phone’s camera.',
        'Add other observations if you like, then press "Send checklist". "Save for later" keeps your answers without sending them.',
        'All the Not OK items become one facility task, with a step for each item, given to you if you work on tasks. Sending again never makes a second task.',
      ],
    },
    {
      title: 'Know when it is late or missed',
      steps: [
        'Opening and closing checklists are late after their time, and missed when the day ends without them.',
        'A weekly, monthly, quarterly, half-yearly or yearly checklist is due on the last day of its period (a week: its last open day). It is still accepted for its grace days after that, as late.',
        'When the grace days pass without it, the next morning it is recorded as missed and the branch’s managers are told.',
        'You are told on the morning a weekly or longer checklist falls due.',
      ],
    },
    {
      title: 'Review a checklist (Owners, Senior Librarians, Facility Managers)',
      steps: [
        'Checklists that ask for a review show under "Waiting for your review" on Checklists, and in Waiting for you. You are told when one is sent.',
        'Open it, read the answers and photos, and press "Accept", or write what to correct and press "Send back". You never review a checklist you sent yourself.',
        'A checklist sent back shows under "Sent back to you" for the person who sent it. They correct it and send it again; new Not OK items join the same task.',
      ],
    },
    {
      title: 'Make the checklists (Owners, Senior Librarians, Facility Managers)',
      steps: [
        'Open Operations → Facility → Checklist setup and press "New checklist".',
        '"Start from" offers the standard library: pest control and silverfish, damp and leaks, book drop, scanners and kiosks, children’s corner safety, delivery bikes, fire safety, CCTV, washrooms, first-aid box and more. It fills in the items, headings and how often; change anything.',
        'Choose how often: at a time of day on the branch’s schedule (opening, closing), or every day, week, month, quarter, half-year or year with its grace days.',
        'Give items headings so they show together, and tick "Needs a photo" where one is wanted. Choose who fills it in, whether a second person reviews it and who, and the facility category for its task.',
        'For a checklist of every branch, choose the branches it runs at, or all of them. Save. Changing it later leaves checklists already started alone.',
        'A branch added later, a new branch, or one brought back starts counting that day: nothing due before is asked for or missed there. The branches it already ran at keep everything still due.',
        'Changing the grace days changes them for checklists started and not sent yet too.',
      ],
    },
    {
      title: 'Set when the daily ones are filled in',
      steps: [
        'On Checklist setup, open "Schedules" and press "New schedule". Only checklists filled in at a time of day are offered.',
        'Choose the checklist, how often (every day, on some days of the week, or on a date from 1 to 28 each month) and the time it should be in by.',
        'Pause a schedule to stop it for a while without deleting it.',
        'Changing the checklist or the days of a schedule starts it afresh from that day: earlier days are not counted as missed by the new days. A checklist started on a day that has passed and never sent still counts as missed.',
      ],
    },
    {
      title: 'See the history and each branch’s score',
      steps: [
        'On Checklists, open "History" and choose a month to see every checklist filled in, who sent it and how many items were not OK.',
        'Open Operations → Facility → Compliance. "Checklists by branch" shows each branch’s share sent on time over the last 30, 60 or 90 days, with the late and missed ones and the facility tasks not attested, worst first. Choose a branch to see it by checklist.',
        'Below, the chosen branch’s checklists late or missed in the last 30 days are listed. The Dashboard counts them too.',
      ],
    },
  ],
  flows: [
    flow(
      'A checklist',
      start('A checklist is due', WHO.stories),
      step('Filled in: OK, Not OK or N/A, with notes and photos', WHO.counter),
      ask('Every item answered, with its notes and photos?', { label: 'No', text: 'It cannot be sent until each is' }, { yes: 'Yes' }),
      step('Sent; late if after its time; Not OK items become one facility task', WHO.counter),
      ask('Does it ask for a review?', { label: 'No', text: 'Kept as sent in the history' }, { yes: 'Yes' }),
      ask('Accepted by a reviewer?', { label: 'No', text: 'Sent back with a note, corrected and sent again' }, { yes: 'Yes' }),
      end('Kept in the history and counted in the branch’s score'),
    ),
  ],
  tips: [
    'A checklist not sent by the end of its grace days counts as missed; it is recorded the next morning.',
    'Photos are kept privately: only those who see the branch’s checklists can open them.',
    'With Facility tasks off at a branch, Not OK answers stay on the checklist without a task.',
    'Branch checklists are switched on per branch in Master Control → Modules.',
  ],
};
