import { paths } from '../../paths';
import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'help-training',
  title: 'Help and training',
  summary:
    'A guide for every part of the console, a "Help for this page" button in the top bar, what\'s new for your role, and a slide deck per guide in the Training hub, with your progress kept.',
  where: 'Help and training → Help, Training hub',
  roles: EVERYONE,
  routes: [paths.adminHelp, paths.adminTraining],
  tasks: [
    {
      title: 'Find help',
      steps: [
        'Press the ? button ("Help for this page") in the top bar: the guide for the page you are on opens.',
        'Or open Help and training → Help. Search, or show the guides for your role, for any role, or all of them.',
        'Each guide has the steps for each job, a flow chart, and good-to-know tips. "Open its slide deck" takes you to its deck.',
        '"What\'s new" lists the latest changes for your role.',
      ],
    },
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
      start('Not sure how a page works', WHO.anyone),
      step('Help for this page', WHO.anyone),
      ask('Want to learn it properly?', { label: 'No', text: 'Follow the steps in the guide' }),
      step('Open its deck in the Training hub', WHO.anyone),
      end('Progress saved; the manager sees it'),
    ),
  ],
  tips: [
    'The guides and decks change with the console: every change staff will notice updates its guide.',
    'A deck is built from its guide, so a deck and its guide always say the same.',
    'Guides for parts of Stories switched off where you work are hidden.',
    'Your progress is kept on the server, on every device you sign in on.',
  ],
};
