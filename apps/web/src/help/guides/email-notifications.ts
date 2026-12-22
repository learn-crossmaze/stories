import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'email-notifications',
  title: 'Email and notifications',
  summary:
    "Which notifications StoryMaze sends and how each goes out: in the app, on WhatsApp or by email. Super Admins set up the one sender of every organisation's emails; each organisation chooses its own notifications and the wording of its emails.",
  where: 'Settings → Master Control → Notifications; Settings → Master Control → Email (Super Admins)',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER'],
  routes: [paths.adminNotifications, paths.adminEmail],
  tasks: [
    {
      title: 'Set up email (Super Admins)',
      steps: [
        'Open Settings → Master Control → Email. Enter the sender name and the sender address, an address on the domain verified in ZeptoMail.',
        'Choose the ZeptoMail region and paste the API key (the send-mail token from ZeptoMail). It is kept sealed and never shown again.',
        'Press "Save email settings", then "Send test email" to your own address to check them.',
        'Switch on "Send emails" and save. Then switch on the Email module for the organisation under Master Control → Modules.',
      ],
    },
    {
      title: 'Choose the notifications',
      steps: [
        'Open Settings → Master Control → Notifications. It lists every notification by group (membership, payments, borrowing, staff and the others), with who gets it.',
        'Under "Settings for", choose the whole organisation, or one branch where it should differ.',
        'Switch each channel on or off: in the app, WhatsApp, email. For a branch, "Follow the organisation" goes back to the organisation\'s choice.',
        'Press "Save notifications". StoryMaze follows the change within a minute.',
      ],
    },
    {
      title: 'Word an email your way',
      steps: [
        'On Settings → Master Control → Notifications, press "Email wording" on the notification.',
        'Change the subject and the email. Click a value in "Values you can use" to put it in, such as the member\'s name.',
        'Check the preview, then save. "Use the standard wording" goes back to StoryMaze\'s own words.',
      ],
    },
    {
      title: 'Check what was sent',
      steps: [
        '"Recent emails", at the end of Settings → Master Control → Notifications, lists the latest emails with the address partly hidden.',
        'Each says Waiting, Sent, Not sent or Failed, with the tries and the reason. A failure that may pass is tried again by itself.',
      ],
    },
  ],
  flows: [
    flow(
      'Before an email goes out',
      start('Something happens that has a notification (a payment, a renewal, leave decided)', WHO.stories),
      ask('Is email set up and switched on under Settings → Master Control → Email?', { label: 'No', text: 'Nothing is sent by email' }, { who: WHO.sa }),
      ask('Is the Email module on (Master Control → Modules)?', { label: 'No', text: 'Nothing is sent by email' }, { who: WHO.sa }),
      ask('Is its email switched on, for the organisation or the branch?', { label: 'No', text: 'The other channels still go out as chosen' }, { who: WHO.owner }),
      step("The email is sent after the change is saved, in the organisation's name, logo and colour", WHO.stories),
      end('It shows in Recent emails'),
    ),
  ],
  tips: [
    'Every email starts off: an organisation switches on the ones it wants.',
    "The Daily summary email goes at 11 am, once, to each member of staff who has not read that day's summary in StoryMaze yet.",
    "Replies to an email go to the branch's email address when it has one.",
    "Alerts that something is failing always show in the app; they can't be switched off.",
    "A WhatsApp message also needs the branch's WhatsApp set up and, for members, its template approved by Meta (Settings → Master Control → WhatsApp).",
    'An email failing never stops the change it reports.',
  ],
};
