import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'whatsapp',
  title: 'WhatsApp messages',
  summary: 'Each branch sends members and staff WhatsApp messages from its own WhatsApp Business number: welcomes, renewals, books issued and returned, reservations ready, payment links and more.',
  where: 'Settings → Master Control → WhatsApp',
  roles: ['BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminSettingsWhatsApp],
  module: 'whatsapp',
  tasks: [
    {
      title: 'Connect a branch',
      steps: [
        'Choose the branch at the top of the console, then open Settings → Master Control → WhatsApp.',
        'Under Connection, enter the Phone number ID, the WhatsApp Business Account ID, the permanent access token and the app secret from Meta, and the language of the messages.',
        'Press "Save and check with Meta". The page shows "Connected" with the number, or Meta\'s reason for refusing.',
        'Under the test message, enter your own mobile and press Send "hello_world" to be sure it works.',
        'Copy the callback URL and verify token under "Delivery updates (webhook)" into Meta, so the log shows Delivered and Read and STOP replies are honoured.',
      ],
    },
    {
      title: 'Choose and word the messages',
      steps: [
        'Under Notifications, press "Add notification" and add them all at once with the suggested wording, or pick one to word it your way. They are added switched off.',
        "Change the wording if you want, keeping the values in braces (such as the member's name).",
        'Press "Submit all to Meta". Meta must approve each template before it can be sent (usually within minutes).',
        'Approvals appear by themselves when the webhook is set up; otherwise press "Check approvals".',
        'Switch on the approved notifications the branch should send, one by one or with "Switch on all approved (N)". Until then nothing is sent.',
      ],
    },
    {
      title: 'Check the message log',
      steps: [
        'The Message log shows the latest 50 messages: Sent, Delivered, Read, Queued, Failed or Not sent, with the reason.',
        'A message that failed in a way that may pass is tried again by itself, up to five times over about six hours.',
        "If many messages fail in a day, the branch's managers get a notification in the app.",
      ],
    },
  ],
  flows: [
    flow(
      'Setting up WhatsApp',
      start('Meta business account and app ready', WHO.owner),
      step('Enter the connection values; Save and check with Meta', WHO.managers),
      ask('Connected?', { label: 'No', text: 'Fix the value Meta named and save again', to: 'n2' }),
      step('Add the notifications and Submit all to Meta', WHO.managers),
      step('Meta approves the templates', WHO.anyone),
      step('Switch on the approved notifications', WHO.managers),
      end("Members get messages from the branch's number"),
    ),
  ],
  tips: [
    'The access token and app secret are never shown again once saved; leave the fields empty to keep them.',
    'A member who replies STOP gets no more messages. Staff can switch WhatsApp off for a member on Edit member.',
    'Children without a mobile number: their guardian gets the messages.',
    'Meta lowers the sending limit when many people block the number: send only messages members want.',
  ],
};
