import { paths } from '../../paths';
import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'dashboard',
  title: 'The Dashboard',
  summary: "Where the console opens: what is waiting for you, buttons for the pages you use most, cards with today's figures, and the week ahead. It shows only what your roles let you do.",
  where: 'Dashboard',
  roles: EVERYONE,
  routes: [paths.admin],
  tasks: [
    {
      title: 'Start the day from the Dashboard',
      steps: [
        'Open Dashboard, the first item in the menu. The line under the greeting says how many things are waiting for you.',
        '"Your day" lists them. Each line is a link to exactly those records: books to inspect, leave, short leave, comp-offs and holiday calendar requests to decide, deliveries to send out, members to renew…',
        'When nothing is waiting it says "Nothing needs your attention right now."',
        'If a part could not be loaded, it says so and the list may be incomplete: press "Try again".',
      ],
    },
    {
      title: 'Use the buttons and the figures',
      steps: [
        'The buttons beside the greeting open the pages you use most, such as "Open the desk" or "Find a member".',
        'The figures (books issued today, holds ready for pickup, active members, titles) are for the branch chosen at the top of the console. Each one opens its list.',
        'Choose another branch at the top of the console to see its own figures.',
        'Where Birthdays and Missing details are switched on, their cards show how many birthdays there are today and in the next 7 days, and how many members and employees lack a detail; each opens its list.',
        'If you check in at work, the Today card has "Check in" and "Check out".',
      ],
    },
    {
      title: 'Read the cards',
      steps: [
        'Below "Your day" are the cards: staff in today, new enquiries this week against last week, cash in hand and the day to hand it over by, active members, days without an incident, open facility tasks and the checklist score.',
        'You see a card only if you can open its page and that part of StoryMaze is switched on where you work. Press a card to open its page.',
        '"This week" shows holidays, birthdays, people on leave and checklists due, day by day. The enquiries card shows this month\'s enquiries by stage against the branch\'s target, and the plans card how many members are on each plan.',
        'The cash card turns to "hand it over" when cash has been held too many days, or when it is more than the branch\'s limit.',
        'If you handle money, "Money waiting" shows the approvals you can decide (never your own), bills to pay this week and the TDS of last month to deposit by the 7th (March\'s by 30 April), with any earlier month still not deposited shown as late.',
      ],
    },
    {
      title: 'See every branch at once',
      steps: [
        'If you look after every branch, choose "All branches" in the branch choice at the top of the console.',
        'The cards then add up every branch, and "Each branch" lists the branches side by side.',
        'Lists such as Members, Enquiries, Reservations, Transfers, Deliveries, Incidents, Assets, Albums, Shop orders, Purchase orders and Facility tasks then show every branch, with a Branch column. Buttons that work at one branch, such as Register member, are greyed out and say to choose a branch.',
        'Quick find finds members at every branch and says which branch each belongs to.',
        "Work done at one branch, such as the desk or a day's cash, asks you to choose the branch first.",
      ],
    },
    {
      title: 'Find a page in the menu',
      steps: [
        'The menu on the left has groups: Members & enquiries, Staff, Circulation, Collection, Operations, Finance, Analytics, Organisation and Settings. Press a group to open it; the group open before closes.',
        'Each line in a group is one area, such as Members or Purchases & payments. Its pages are tabs along the top of the page: press a tab, or use the Left and Right arrow keys and Enter.',
        'You only see the groups, areas and tabs your roles let you open. A number beside one says how many things wait there for you.',
        'The number turns amber when the oldest has waited more than 7 days, and red after 14.',
        'To jump straight to a page, member or book, type in the find box at the top (Ctrl+K).',
      ],
    },
    {
      title: 'See what is waiting with the bell',
      steps: [
        'Press the bell at the top of the console. "Waiting for you" lists each page with work waiting, the most overdue first, with how many and how long the oldest has waited.',
        'Press a line to open that page. "Open the dashboard" at the bottom opens the Dashboard.',
        'Below them are your notifications, such as a decision on your leave. A dot on the bell means one is unread; "Mark all read" clears them.',
      ],
    },
    {
      title: 'Change how the console looks on this screen',
      steps: [
        'Press your name at the top right. The account menu shows your email and each of your roles with its branches.',
        "Choose Light, Dark or Auto, and a Theme: your organisation's colour or another.",
        'Under "Size on this screen" choose Normal, Compact (more fits) or Large (full size). It is kept for this computer only; phones always show the full size.',
        'More appearance choices (text size, corners, contrast, motion) are under "More appearance choices".',
      ],
    },
  ],
  flows: [
    flow(
      'What is waiting for you',
      start('Open the console', WHO.anyone),
      step('StoryMaze counts what needs you at your branches', WHO.stories),
      ask('Is anything waiting?', { label: 'No', text: '"Nothing needs your attention right now"' }),
      step('Press a line under "Your day" to open those records', WHO.anyone),
      end('Dealt with: the line goes away'),
    ),
  ],
  tips: [
    'The Dashboard never says "all clear" while it is still loading, and says when a part could not be loaded.',
    'What you see depends on your roles and branches, so two people can see different Dashboards.',
    'Parts of StoryMaze switched off where you work are left out of the Dashboard.',
  ],
};
