import { paths } from '../../paths';
import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'help',
  title: 'Help',
  summary: 'A guide for every part of the console, a "Help for this page" button in the top bar, and what\'s new for your role.',
  where: 'Help and training → Help; the ? button in the top bar',
  roles: EVERYONE,
  routes: [paths.adminHelp],
  tasks: [
    {
      title: 'Find help',
      steps: [
        'Press the ? button ("Help for this page") in the top bar: the guide for the page you are on opens.',
        'Or open Help and training → Help. Search, or show the guides for your role, for any role, or all of them.',
        'Each guide has the steps for each job, a flow chart, and good-to-know tips.',
        'While the Training hub is in use, "Open its slide deck" on a guide takes you to its deck.',
      ],
    },
    {
      title: "See what's new",
      steps: [
        '"What\'s new" on the Help page lists the latest changes for the roles shown, newest first.',
        'Only the latest show at first: the "Show … older changes" button below them shows the rest.',
      ],
    },
  ],
  flows: [
    flow(
      'Help for a page',
      start('Not sure how a page works', WHO.anyone),
      step('Press the ? button in the top bar', WHO.anyone),
      ask('Is there a guide for this page?', { label: 'No', text: 'The window says so: "All guides" opens the Help page' }),
      step('Read its steps, flow chart and tips', WHO.anyone),
      end('"Open in Help" shows the whole guide on its own page'),
    ),
  ],
  tips: [
    'The guides change with the console: every change staff will notice updates its guide.',
    'Guides for parts of StoryMaze switched off where you work are hidden.',
    'Search finds every word the guides say, in any order.',
  ],
};
