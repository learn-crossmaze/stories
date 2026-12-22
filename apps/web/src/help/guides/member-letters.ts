import { paths } from '../../paths';
import { end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'member-letters',
  title: 'Member letters and certificates',
  summary:
    'Issue welcome letters, reading challenge and membership certificates, and letters of your own, with your branding, to one member or many; each is numbered and can be checked on the website.',
  where: 'Members & enquiries → Letters and certificates; a member’s page (History); Settings → Master Control → Member letter templates',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN'],
  routes: [paths.adminMemberLetters, paths.adminSettingsMemberLetters],
  module: 'memberLetters',
  tasks: [
    {
      title: 'Write or change a template (Owners, for all branches)',
      steps: [
        'Open Settings → Master Control → Member letter templates. The welcome letter and the two certificates are there to start with.',
        'Press a template’s change button, or "New template". Choose a letter or a certificate layout.',
        'Write the heading and the text, one paragraph per line. Use placeholders such as {{member_name}} or {{books_read}}: the list is under "Placeholders you can use".',
        'On a certificate, a line that is only a placeholder (the member’s name, say) is set large. Save.',
      ],
    },
    {
      title: 'Issue one to a member',
      steps: [
        'Open the member, go to the History tab and press "Issue a letter or certificate".',
        'Choose the template; for a reading challenge, type its name. Press "Preview" to see it first.',
        'Leave "Send it to the member" ticked to email it (with the PDF) and send a WhatsApp, where those are on. Press "Issue".',
      ],
    },
    {
      title: 'Issue to many members at once',
      steps: [
        'On Members, tick the members (up to 50 at a time).',
        'Open Bulk actions and choose "Issue a letter or certificate", then as for one member.',
        'Closed memberships are left out; each member gets their own number.',
      ],
    },
    {
      title: 'Find, open or withdraw one',
      steps: [
        'Members & enquiries → Letters and certificates lists every one issued at the branch, newest first, with its number.',
        'Press "Open" to see the PDF. Owners can "Withdraw" one issued by mistake, with a reason: the website then says it was withdrawn.',
      ],
    },
  ],
  flows: [
    flow(
      'Issuing a certificate',
      start('Template chosen for one or many members', WHO.counter),
      step('Each gets a number and a check code; the text is filled in and kept', WHO.stories),
      step('Emailed and sent on WhatsApp, where those are on', WHO.stories),
      end('The member downloads it in the app; anyone can check its code on the website'),
    ),
  ],
  tips: [
    'The code on each document can be checked at storymaze.in/verify: it shows only the document, its number, the date, the member’s first name and initial, and the library.',
    'Members find theirs under Profile → My letters and certificates.',
    'Member letters are switched on in Master Control → Modules; they start off.',
  ],
};
