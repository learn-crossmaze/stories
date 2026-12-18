import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'reviews',
  title: 'Weekly branch reviews',
  summary:
    "Once a week, a branch's review takes the week's figures, suggests what to talk about, and keeps the agenda, the minutes and who came. Action points have an owner and a due date, and come back every week until they are marked done.",
  where: 'Organization → Weekly reviews',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminReviews],
  module: 'reviews',
  tasks: [
    {
      title: "Start the week's review",
      steps: [
        'Choose the branch at the top of the console, then open Organization → Weekly reviews.',
        'The week shown is this week; choose another under Week.',
        'Press "Start the review". It takes the week\'s figures beside the week before: members, lending, reservations, payments, deliveries and attendance, the parts you may see.',
        'Started before the week is over? Press "Take the figures again" later for the whole week.',
      ],
    },
    {
      title: 'Plan and write up the meeting',
      steps: [
        'The agenda starts with what the figures suggest (fewer books issued, memberships ending, reservations waiting…) and the action points still to do. Change, add or remove items.',
        'Tick an item once it has been talked about.',
        'Write who came and the minutes, then press "Save the agenda and minutes".',
        'If someone else saved since you opened it, you are told: reload to see their changes, then make yours again.',
      ],
    },
    {
      title: 'Add and follow up action points',
      steps: [
        'Press "Add an action point": what is to be done, who will do it (someone on the branch\'s staff, or a name) and the due date.',
        'The owner, when on the staff, gets a notice that opens the review.',
        'Each open action point shows in every later week\'s review until someone presses "Mark done". Overdue ones are marked.',
      ],
    },
    {
      title: 'Close the review',
      steps: [
        'Press "Close the review" when the meeting is over: the agenda, minutes and action points are kept as they are then.',
        'Press "Open it again" to change a closed review.',
      ],
    },
  ],
  flows: [
    flow(
      'An action point',
      start('Raised in a week\'s review', WHO.managers),
      step('An owner on the staff gets a notice', WHO.stories),
      ask('Done by the next review?', { label: 'No', text: 'It comes back in the next week\'s review, marked overdue once its day has passed' }),
      step('Marked done', WHO.managers),
      end('Kept with the week it was done in'),
    ),
  ],
  tips: [
    'There is one review a week for each branch, from Monday to Sunday.',
    'Figures you have no permission for, or from a part of Stories switched off at the branch, are not shown.',
    'The list at the top shows how many action points are still to do at the branch, and how many are overdue.',
  ],
};
