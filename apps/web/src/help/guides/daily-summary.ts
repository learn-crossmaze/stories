import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'daily-summary',
  title: 'The daily summary',
  summary:
    'From 10 am each day, a short summary of what is waiting for you and what happened yesterday at your branches. It stays on the Dashboard for the rest of the day, and if you have not read it by 11 am, it can come to you by email.',
  where: "Opens by itself from 10 am; Dashboard → Today's summary",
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
      title: 'Get it by email',
      steps: [
        'If your organisation has switched on the Daily summary email (Settings → Master Control → Notifications) at one of your branches, a summary you have not read by 11 am is emailed to the address you sign in with, once.',
        'The email has the same lines and an "Open in StoryMaze" button. Reading the email does not mark it read: press "Got it" in StoryMaze.',
        'Nothing is emailed once you have pressed "Got it", or on a day with nothing to show. If your roles or branches change during the morning, that day\'s summary waits for you in StoryMaze and is not emailed.',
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
    flow(
      'The summary by email',
      start('11 am: your summary is still unread', WHO.stories),
      ask('Is the Daily summary email switched on at one of your branches?', { label: 'No', text: 'No email: it waits for you in StoryMaze' }, { who: WHO.owner }),
      step('StoryMaze emails it to you once, with a button to open StoryMaze', WHO.stories),
      end('Press "Got it" in StoryMaze when you have read it'),
    ),
  ],
  tips: [
    'It never opens over another window.',
    'Each line shows only what your roles let you see, at your branches.',
    'A day with nothing waiting and nothing to report shows no window: the Dashboard card says so.',
    'Pressing "Got it" is recorded, so your manager can see you have read it.',
    'The email needs email set up for StoryMaze and the Email module on; an Owner switches the Daily summary email on under Settings → Master Control → Notifications, for the organisation or one branch. If you work at several branches, it comes when it is on at any one of them.',
  ],
};
