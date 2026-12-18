import { paths } from '../../paths';
import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'training',
  title: 'The Training hub',
  summary:
    'A slide deck for every Help guide, with your progress kept as you go, and for managers, how far their staff have got.',
  where: 'Help and training → Training hub',
  roles: EVERYONE,
  routes: [paths.adminTraining],
  module: 'training',
  tasks: [
    {
      title: 'Train with the slide decks',
      steps: [
        'Open Help and training → Training hub. "My decks" are the guides for your roles; "Other decks" has the rest.',
        'Press "Start" or "Continue" on a deck: it opens at the first slide you have not seen.',
        'Go through the slides with "Next" and "Previous" (or the left and right arrow keys). A slide counts as seen when you move on from it; press "Finish" on the last one.',
        'When a guide changes, the slides that changed count as not seen again, and the deck says how many to look at.',
      ],
    },
    {
      title: 'Follow your staff\'s training',
      steps: [
        'Managers who can see staff (Branch Owners, Senior Librarians, HR) open the "Staff progress" tab.',
        'Choose the branch (with every branch, "Head office" lists those who work at every branch). Each person shows the decks for their roles they have finished, the slides seen, and when they last trained.',
        'Press the number of decks finished beside a person to see each of their decks.',
      ],
    },
  ],
  flows: [
    flow(
      'Learning a page',
      start('Want to learn a page properly', WHO.anyone),
      step('Open its deck in the Training hub', WHO.anyone),
      ask('Seen every slide?', { label: 'No', text: 'Continue later: it opens where you stopped', to: 'n2' }),
      step('Press "Finish" on the last slide', WHO.anyone),
      end('Deck finished; your manager sees it'),
    ),
  ],
  tips: [
    'A deck is built from its guide, so a deck and its guide always say the same.',
    'Your progress is kept on the server, on every device you sign in on.',
    'Decks for parts of Stories switched off where you work are hidden.',
  ],
};
