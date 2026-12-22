import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'feedback',
  title: 'Feedback forms and QR posters',
  summary:
    'Ask members and visitors what they think with a short form of ratings, choices and written answers, published for the branches you choose. Members answer in the member area; anyone answers a form open to everyone from its link or QR code, without signing in. Print posters and flyers with a QR code to join, to give feedback, or to message the branch.',
  where: 'Members & enquiries → Feedback; Members & enquiries → Feedback → QR posters',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminFeedback, paths.adminPosters],
  module: 'feedback',
  tasks: [
    {
      title: 'Make a feedback form',
      steps: [
        'Open Members & enquiries → Feedback and press "New form".',
        'Give it a title, a few words before the questions if you like, and choose who answers: members in the member area, or anyone with the link or QR code.',
        'Choose its branches and, if it should stop by itself, its last day.',
        'Add the questions: a rating from 1 to 5, a choice of 2 to 8 options, or a written answer. Untick "An answer is needed" for an optional one.',
        'Press Save. The form is a draft until you publish it.',
      ],
    },
    {
      title: 'Publish, close and reuse a form',
      steps: [
        'Press Publish on the list. From then on its questions stay as they are, so every answer means the same; its title, branches and last day can still change.',
        'Press Close to stop taking answers. Its results stay, and "Open again" takes answers again.',
        'To ask different questions, press Copy: the copy is a new draft with the same questions to change.',
      ],
    },
    {
      title: 'Read the results',
      steps: [
        "Press Results on the list (or the form's title).",
        'Each rating shows its average out of 5 and how many gave each; each choice how many picked each option; and the latest written answers below.',
        'Choose a branch under "Show answers from" to see one branch only.',
        "Export saves every answer as a spreadsheet. Answers never carry anyone's name, and nothing shows who answered or at what time: each answer shows only its day.",
      ],
    },
    {
      title: 'Share a form with a link or QR code',
      steps: ['A published form open to everyone has, on its results page, a link and a QR code for each of its branches.', 'Copy the link to send it, or press "Make a QR poster" to print one.'],
    },
    {
      title: 'Print a QR poster or flyer',
      steps: [
        'Open Members & enquiries → Feedback → QR posters.',
        'Choose the poster: "Scan to join" (the member sign-up, with the branch already chosen), "Scan to give feedback" (the branch\'s feedback page), or "Call or WhatsApp us" (a chat with the branch\'s number).',
        'Choose the branch and the size: an A4 poster or an A5 flyer. Change the headline and the line under it if you like.',
        'Press "Print or save as PDF". The poster uses your organisation\'s logo and colour from Master Control → Branding.',
      ],
    },
  ],
  flows: [
    flow(
      'A feedback form from draft to results',
      start('A new form is saved as a draft', WHO.managers),
      step('Published for its branches', WHO.managers),
      ask('Who answers?', { label: 'Members', text: 'Members of those branches answer it once each in the member area' }),
      step('Anyone answers from the link or QR code, without signing in', WHO.anyone),
      step('Each answer is counted at its branch', WHO.stories),
      end('Results, comments and the export'),
    ),
  ],
  tips: [
    'Only those who manage feedback at every branch of a form can change, publish or close it; others see its results at their own branches.',
    'The feedback page takes a limited number of answers an hour from one place, and quietly drops what robots send.',
    'A "Scan to give feedback" poster leads to an empty page until a form for everyone is published at that branch.',
  ],
};
