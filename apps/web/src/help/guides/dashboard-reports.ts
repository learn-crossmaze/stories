import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'dashboard-reports',
  title: 'Dashboard and reports',
  summary:
    'The Dashboard shows what is waiting for you and how the branch is doing. The overviews, the monthly report and branch targets show how members, lending and the collection are going.',
  where: 'Dashboard; Circulation, Collection, Members → overviews; Organization → Monthly report; Master control → Branch targets',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
  routes: [paths.admin, paths.adminMembersOverview, paths.adminLendingOverview, paths.adminCatalogueOverview, paths.adminBranchReport, paths.adminTargets],
  tasks: [
    {
      title: 'Start the day from the Dashboard',
      steps: [
        'Each morning a summary opens: what is waiting for you and what happened yesterday. Press "Got it", or "Remind me in 30 minutes".',
        'Every line under "Waiting for you" is a link to exactly those records: leave to decide, books held for collection, deliveries to send out…',
        'Below are the branch\'s figures. Choose another branch at the top of the console to see its own.',
        'Today\'s summary stays on the Dashboard after you close it.',
      ],
    },
    {
      title: 'Look at the overviews',
      steps: [
        'Members overview: where members\' paid terms stand (paid up, ending soon, lapsed, never subscribed) and how many joined each month. Press a stage to open its list.',
        'Lending overview: books out now, issues and returns each month, and the titles borrowed most.',
        'Catalogue overview: titles in the catalogue, the copies here by status, and what was added each month.',
        'Each chart has "Show the numbers" for the table behind it.',
      ],
    },
    {
      title: 'Print the monthly report',
      steps: [
        'Open Organization → Monthly report and choose the month.',
        'It shows one branch\'s month beside the month before, against its targets, and what needs a look.',
        'Press "Print or save as PDF".',
      ],
    },
    {
      title: 'Set branch targets',
      steps: [
        'Open Master control → Branch targets.',
        'For each branch: new members a month, books issued a month and the share of ending terms renewed. Leave one empty for no target.',
        'The Dashboard\'s "Branches side by side" and the monthly report measure each branch against its own targets.',
      ],
    },
  ],
  flows: [
    flow(
      'The daily summary',
      start('Ready at 10 am each day', WHO.stories),
      step('It opens when you come to the Dashboard', WHO.anyone),
      ask('Ready to read it now?', { label: 'No', text: 'Remind me in 30 minutes (twice a day at most)', to: 'n2' }),
      step('Open the waiting items from their links', WHO.anyone),
      end('Got it: it stays on the Dashboard'),
    ),
  ],
  tips: [
    'The Dashboard never says "all clear" while it is still loading, and says when a part could not be loaded.',
    'Managers can see who at their branches has read today\'s summary.',
    'Branches side by side needs access to every branch.',
    'Figures for a part of Stories switched off at a branch are not counted, and the page says so.',
  ],
};
