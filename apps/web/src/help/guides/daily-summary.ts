import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'daily-summary',
  title: 'The daily summary',
  summary:
    'From 10 am each day, a short summary of what is waiting for you and what happened yesterday at your branches. It stays on the Dashboard for the rest of the day.',
  where: 'Opens by itself from 10 am; Dashboard → Today\'s summary',
  roles: EVERYONE,
  // It has no page of its own: it opens over the page you are on, and its card is on the Dashboard.
  routes: [],
  module: 'dailySummary',
  tasks: [
    {
      title: 'Read your summary',
      steps: [
        'From 10 am it opens when you open a page. "Waiting for you" lists what needs you; each line opens those records.',
        '"Yesterday" shows books issued and returned, new members, renewals paid, payments received and deliveries completed at your branches.',
        'Press "Got it" when you have read it, or "Remind me in 30 minutes". You can put it off twice a day.',
        'Today\'s summary stays on the Dashboard after you close it, with the same links, under "Today\'s summary".',
      ],
    },
    {
      title: 'See who has read it',
      steps: [
        'Managers who see their branches\' staff find "Who has read today\'s summary" on the Dashboard.',
        'It lists everyone with a summary today at your branches, those who have not read it first, with when they read it or how often they put it off.',
      ],
    },
  ],
  flows: [
    flow(
      'The daily summary',
      start('Ready at 10 am each day', WHO.stories),
      step('It opens when you open a page', WHO.anyone),
      ask('Ready to read it now?', { label: 'No', text: 'Remind me in 30 minutes (twice a day at most)', to: 'n2' }),
      step('Open the waiting items from their links', WHO.anyone),
      end('Got it: it stays on the Dashboard'),
    ),
  ],
  tips: [
    'It never opens over another window.',
    'Each line shows only what your roles let you see, at your branches.',
    'A day with nothing waiting and nothing to report shows no window: the Dashboard card says so.',
    'Pressing "Got it" is recorded, so your manager can see you have read it.',
  ],
};
