import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'reports',
  title: 'Overviews and reports',
  summary:
    'The members, lending and catalogue overviews, the monthly branch report and branch targets show how each branch is doing. With every branch, "Branches side by side" on the Dashboard puts them next to each other.',
  where: 'Analytics → Overviews (Members, Lending, Catalogue overview); Analytics → Monthly report; Master control → Branch targets; Dashboard → Branches side by side',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
  routes: [paths.adminMembersOverview, paths.adminLendingOverview, paths.adminCatalogueOverview, paths.adminBranchReport, paths.adminTargets],
  module: 'insights',
  tasks: [
    {
      title: 'Look at the overviews',
      steps: [
        "Members overview: where members' paid terms stand (paid up, ending soon, lapsed, never subscribed) and how many joined each month. Press a stage to open its list.",
        'Lending overview: books out now, issues and returns each month, and the titles borrowed most.',
        'Catalogue overview: titles in the catalogue, the copies here by status, and what was added each month.',
        'Each chart has "Show the numbers" for the table behind it.',
      ],
    },
    {
      title: 'Print the monthly report',
      steps: [
        'Open Analytics → Monthly report and choose the month.',
        "It shows one branch's month beside the month before, against its targets, and what needs a look.",
        'Press "Print or save as PDF".',
      ],
    },
    {
      title: 'Set branch targets',
      steps: [
        'Open Master control → Branch targets.',
        'For each branch: new members a month, books issued a month and the share of ending terms renewed. Leave one empty for no target.',
        '"Branches side by side" and the monthly report measure each branch against its own targets.',
      ],
    },
    {
      title: 'Compare branches side by side',
      steps: [
        'With reports for every branch, the Dashboard shows "Branches side by side" below everything else.',
        'One row per branch: issued and returned today, active members, renewals due this week, reservations waiting, open deliveries and staff present.',
        '"This month against targets" shows each branch\'s new members, books issued and renewals: Target met, On track or Behind.',
        '"Staff today" and "This week" show who is in and the books issued and returned each day.',
      ],
    },
  ],
  flows: [
    flow(
      'A branch against its target',
      start('Targets set for the month', WHO.owner),
      step('StoryMaze counts the month so far', WHO.stories),
      ask('Has the branch reached the target?', { label: 'No', text: 'On track at 90% or more of an even pace to today; Behind below that' }),
      end('Target met'),
    ),
  ],
  tips: [
    'The overviews and the monthly report are about the branch chosen at the top of the console.',
    'Branches side by side needs access to every branch.',
    "The overviews only count: they never show a member's name.",
    'Figures for a part of StoryMaze switched off at a branch are not counted, and the page says so.',
  ],
};
