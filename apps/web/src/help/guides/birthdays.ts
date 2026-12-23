import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'birthdays',
  title: 'Birthdays',
  summary: 'Members (children on family accounts too) and staff of the branch with a birthday today, in the next seven days or this month, with a link to call them or send wishes on WhatsApp.',
  where: 'Members & enquiries → Members → Birthdays',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN', 'HR_ADMIN', 'FINANCE_ADMIN'],
  routes: [paths.adminBirthdays],
  module: 'birthdays',
  tasks: [
    {
      title: 'See whose birthday it is',
      steps: [
        'Open Members & enquiries → Members → Birthdays. It shows the branch you are working at.',
        'Choose Today, Next 7 days or This month. Members and Staff are listed apart, the nearest birthday first.',
        'Members are those with an active membership; staff are those working here. You see the lists your role allows.',
      ],
    },
    {
      title: 'Send wishes',
      steps: [
        "Press the WhatsApp link next to a name: WhatsApp opens with a birthday greeting ready to send, signed with your organisation's name (its short name under Master Control → Branding). The phone link calls them.",
        "For a child, the link goes to their guardian's number, shown under the child's name.",
        'Someone with no phone on file says so: add one from their record.',
      ],
    },
    {
      title: 'Send wishes by themselves (optional)',
      steps: [
        'Birthday wishes are off until your organisation chooses them.',
        'In Settings → Master Control → Notifications, turn on "Birthday wishes" for members (WhatsApp or email) or "Birthday wishes (staff)" (in the app or email; staff wishes never go by WhatsApp).',
        'Each morning StoryMaze then wishes everyone whose birthday it is, once a year each: members and staff added before Birthdays was switched on too, and head office staff.',
        "On WhatsApp the wish needs the branch's WhatsApp set up and its template approved by Meta (Settings → Master Control → WhatsApp).",
      ],
    },
  ],
  flows: [
    flow(
      'A birthday',
      start('Open Birthdays in the morning', WHO.counter),
      step('Choose Today', WHO.counter),
      step('Press WhatsApp next to the name and send the greeting', WHO.counter),
      end('Wishes sent'),
    ),
  ],
  tips: [
    'The Dashboard shows how many birthdays there are today and in the next seven days.',
    'Someone born on 29 February is listed on 28 February in other years.',
    'Only the day and month of a birthday are used for these lists; the year stays on the record.',
  ],
};
