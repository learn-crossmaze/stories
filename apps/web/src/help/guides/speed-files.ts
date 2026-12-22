import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'speed-files',
  title: 'Speed and leftover files',
  summary: 'For Super Admins: how long the work behind each screen takes on the live site and how much it reads, and the stored files no record uses any more.',
  where: 'Settings → Platform → Speed; Settings → Platform → Leftover files',
  roles: ['SUPER_ADMIN'],
  routes: [paths.adminSpeed, paths.adminLeftoverFiles],
  tasks: [
    {
      title: 'Find what is slow',
      steps: [
        'Open Settings → Platform → Speed and choose the period: today, the last 7 days or the last 30.',
        '"Slowest" lists the work that takes longest on average, with the longest call, how many took over 2 seconds and how many failed.',
        '"Most records read" lists the work that reads the most records from the database, which is what the database bills.',
        'Only the live site keeps these figures: numbers only, never who called or with what.',
      ],
    },
    {
      title: 'Clear leftover files',
      steps: [
        'Open Settings → Platform → Leftover files and press "Look for leftover files". Looking changes nothing.',
        "The list shows each file's kind, why it is left over, its size and when it was stored. Export the list to keep it.",
        'Press "Delete 12 files" (the number listed), then "Delete them" to confirm. Each file is checked again first, and the deletion is recorded in the platform log.',
      ],
    },
  ],
  flows: [
    flow(
      'Deleting leftover files',
      start('Look for leftover files', WHO.sa),
      ask('Anything listed?', { label: 'No', text: 'Every stored file belongs to a record that uses it' }),
      step('Delete them, after confirming', WHO.sa),
      ask('Is a file in use again since you looked?', { label: 'No', text: 'It is deleted for good, and the deletion is recorded in the platform log', to: 'n6' }),
      step('It stays', WHO.stories),
      end('Done'),
    ),
  ],
  tips: [
    'Files stored in the last two days are never listed, so an upload still being saved is left alone.',
    'Deleted files cannot be brought back.',
    'Saving the speed figures is listed too ("Saving these speed figures"), so its own cost is in view.',
  ],
};
