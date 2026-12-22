import { paths } from '../../paths';
import { end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'circulars',
  title: 'Policy circulars',
  summary:
    'Publish a policy or notice to staff, by branch, role and department, with a PDF if there is one and a date to acknowledge it by. Staff see it when they sign in and acknowledge it; those who haven’t are reminded; the report shows who has. A new version is acknowledged afresh.',
  where: 'Staff → Circulars; My employment → My circulars',
  // Everyone on staff reads and acknowledges them.
  roles: EVERYONE,
  routes: [paths.adminCirculars, paths.adminMyCirculars],
  module: 'circulars',
  tasks: [
    {
      title: 'Write and publish a circular (HR and Owners)',
      steps: [
        'Open Staff → Circulars and press "New circular".',
        'Give it a title and write what it says; attach the policy as a PDF if it is one.',
        'Choose who it is for: branches, roles and departments. Leave one empty for all of them; leave all three empty for everyone on staff.',
        'Set the day to acknowledge it by if there is one, then press "Publish", or "Save as draft" to finish it later. Everyone it is for is told.',
      ],
    },
    {
      title: 'Read and acknowledge a circular',
      steps: [
        'After signing in, a window says when circulars are waiting for you. Press "Read them now", or open My employment → My circulars.',
        'Open each one, read it (and its PDF), and press the button to acknowledge it. The day and time are recorded.',
      ],
    },
    {
      title: 'See who has acknowledged it',
      steps: [
        'Open the circular: the report lists everyone it is for, with when they acknowledged the version in force, and who hasn’t.',
        '"Export" saves the report as Excel or CSV. "Remind those who haven’t" tells them again now.',
        'Each morning, from two days before the acknowledge-by date until a week after it, those who haven’t are reminded.',
      ],
    },
    {
      title: 'Change or withdraw a circular',
      steps: [
        'Open it and press "Change". A draft just changes; a published one is published as a new version, and everyone it is for acknowledges it again. The earlier versions are kept.',
        'Press "Withdraw" with a reason to take it down. It stays in the list, marked withdrawn.',
      ],
    },
  ],
  flows: [
    flow(
      'A circular from publishing to acknowledgement',
      start('A circular is written and published', WHO.hr),
      step('Everyone it is for is told, and sees it after signing in', WHO.stories),
      step('Each reads it and acknowledges it', WHO.anyone),
      step('Those who haven’t are reminded near the date', WHO.stories),
      end('The report shows who acknowledged it, and when'),
    ),
  ],
  tips: [
    'Who acknowledged what is kept with the version they read; a new version needs everyone again.',
    'Circulars are the organisation’s: publishing them needs access to all branches.',
    'Circulars are switched on in Master control → Modules, for the whole organisation at once (not branch by branch).',
  ],
};
