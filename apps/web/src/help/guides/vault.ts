import { paths } from '../../paths';
import { end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'vault',
  title: 'Password vault',
  summary:
    'Keep the branch’s passwords for its devices, Wi-Fi and website accounts in one place, sealed. Each is shown, one at a time, only to the roles and people chosen for it, and every showing is recorded.',
  where: 'Organization → Password vault',
  roles: EVERYONE,
  routes: [paths.adminVault],
  module: 'vault',
  tasks: [
    {
      title: 'Add a password (Branch Owners)',
      steps: [
        'Open Organization → Password vault and press "Add a password".',
        'Give it a name people will recognise, its kind, the user name and address if there are any, and the password.',
        'Choose who may see it: roles at the branch (for example Librarians), named people, or both.',
        'The password is sealed as soon as it is saved. Nobody sees it on this page again: those chosen can have it shown.',
      ],
    },
    {
      title: 'Have a password shown',
      steps: [
        'The page lists the passwords shared with you. Press "Show" beside one.',
        'If your role asks for the second sign-in step, enter the code first.',
        'Press "Copy" to put it on the clipboard, or read it. It disappears from the screen after a minute.',
        'Each showing is recorded with your name and the time.',
      ],
    },
    {
      title: 'Change, archive and see who looked',
      steps: [
        'Press "Change" to edit an entry or who may see it. Type a new password only to replace it; the old one is not kept anywhere.',
        'Archive an entry when its device or account is gone: nobody can have it shown until it is brought back.',
        'The "Who looked" tab lists every showing at the branch, newest first.',
      ],
    },
  ],
  flows: [
    flow(
      'A password, from saving to showing',
      start('Password saved and sealed', WHO.owner),
      step('Shared with roles or people at the branch', WHO.owner),
      step('Shown to one of them after the second step if asked', WHO.anyone),
      end('The showing is in the "Who looked" list'),
    ),
  ],
  tips: [
    'Never write a password in the notes: only the password field is sealed.',
    'Someone can have at most 30 passwords shown in an hour.',
    'While the vault is switched off in Master control → Modules, nobody can have a password shown.',
  ],
};
