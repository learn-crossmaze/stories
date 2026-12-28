import { paths } from '../../paths';
import { end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'vault',
  title: 'Passwords',
  summary:
    'Keep the passwords of the branches’ devices and accounts (CCTV, Wi-Fi, scanners, payment machines, portals and more), and of the whole organisation, in one place, sealed with their PINs. Opening one needs a code emailed to you every time, and every opening is recorded.',
  where: 'Operations → Passwords',
  roles: EVERYONE,
  routes: [paths.adminVault],
  module: 'vault',
  tasks: [
    {
      title: 'Find a password',
      steps: [
        'Open Operations → Passwords. At first it lists every branch you can see, with the whole organisation’s passwords; choose one branch under "Branch" to see only its own.',
        'Type in "Search" a name, a kind ("CCTV", "Wi-Fi"), where it is or a user name.',
        '"Where it is" says where the device is, or what the account is for. "Last opened" says who opened it last and when; only those who may see who opened what see it.',
        'If there are more than 500 passwords across your branches, the page says not all are listed: choose a branch to see that branch’s.',
      ],
    },
    {
      title: 'Open a password',
      steps: [
        'Press "Open" beside it. You see "Open" only where you may open it: your role lets you open every password where it is kept, or the password is shared with your role or with you.',
        'Press "Email me a code". A 6-digit code comes to your email. It works once, for that password only, for 5 minutes.',
        'Type the code and press "Open". After 5 wrong tries the code stops working: ask for a new one.',
        'The password, and its PIN, PUK or recovery code if one is kept, show for a minute and then hide. Press "Copy password" or "Copy PIN" to paste it where it is needed.',
        'Every opening is recorded with your name and the time. To open it again later, ask for a new code.',
      ],
    },
    {
      title: 'Add or change a password (Branch Owners)',
      steps: [
        'Press "Add a password". Under "For", choose the branch, or "Whole organisation" for an account every branch shares (only those who keep the passwords of every branch can).',
        'Choose its kind, give it a name people will recognise, say where it is, and add the address and user name if there are any.',
        'Type the password and, if there is one, the PIN, PUK or recovery codes. Both are sealed as soon as they are saved; nobody sees them on this page again.',
        'Choose who may open it: roles, named people, or both. Those whose role opens every password where it is kept can open it as well. Leave it empty and only they can open it.',
        'For a "Whole organisation" password, a role you choose can open it at every branch.',
        'Press "Change" to edit an entry. Type a new password or PIN only to replace it; the old one is not kept anywhere. Tick "Take the stored PIN away" to remove the PIN.',
        'Archive an entry when its device or account is gone: nobody can open it until it is brought back. Tick "Show archived" to see archived ones.',
      ],
    },
    {
      title: 'See who opened what',
      steps: [
        'Open the "Who opened what" tab: every opening, newest first, with who opened which password and when. Choose a branch if your right covers only some branches.',
        'Press "Who opened it" beside a password to see the openings of that one.',
      ],
    },
  ],
  flows: [
    flow(
      'A password, from saving to opening',
      start('Password and PIN saved and sealed', WHO.owner),
      step('Shared with roles or people, or opened by a role with the right', WHO.owner),
      step('A code emailed to the person who asks', WHO.anyone),
      step('The code entered: the password shows for a minute', WHO.anyone),
      end('The opening is in "Who opened what"'),
    ),
  ],
  tips: [
    'Never write a password in the notes: only the password and PIN fields are sealed.',
    'Someone can ask for at most 20 codes and open at most 30 times in an hour.',
    'Codes are sent by email: if email isn’t set up in Master Control → Email, no password can be opened.',
    'Who may see the list, open passwords and see who opened them is set by role (under "Incidents, passwords and print & brand kit"). A role may open every password at its branches even when no entry is shared with it.',
    'While Passwords is switched off in Master Control → Modules, nobody can open a password. Switched off at one branch, that branch’s passwords and openings are left out of the lists across branches.',
  ],
};
