import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'hr-documents',
  title: 'HR documents and letters',
  summary: "Employees' documents (Aadhaar, PAN, bank proof, certificates) checked by a verifier, and the offer, appointment and other letters sent to them, worded by letter templates.",
  where: 'Staff → Employees → Documents, Letters; Settings → Master Control → Document types, Staff letter templates',
  roles: ['HR_ADMIN', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN'],
  routes: [paths.adminDocuments, paths.adminOffers, paths.adminSettingsDocuments, paths.adminSettingsLetters],
  module: 'hrDocuments',
  tasks: [
    {
      title: 'Verify documents',
      steps: [
        'Open Documents. It lists documents awaiting verification, and those expiring or expired.',
        'Press "Review pending (N)" to go through them one after another, each file shown beside its details.',
        'Verify it, or reject it with a reason in a few words so the employee can fix it. "Skip" leaves one for later.',
        'Documents you upload for someone else are verified straight away; documents about yourself need another verifier.',
      ],
    },
    {
      title: 'Release an offer letter',
      steps: [
        'Open Letters and press "Release offer letter".',
        'Pick the employee (in draft, onboarding or active), then the position, department, date of joining, annual cost to company, probation, notice period and the date to accept by.',
        'Press "Preview" to read the letter, then release it. It is filed in the employee\'s documents and they are told.',
        '"Withdraw" takes a letter back out of their documents (kept for the record).',
      ],
    },
    {
      title: 'Get the offer accepted online',
      steps: [
        'A released offer shows "Waiting for an answer" under its status until the person answers.',
        'If they can sign in to StoryMaze, they open My profile → Your offer letter, read it and press "I accept" or "Decline" (with a reason). If you linked their account after releasing the offer, it is theirs to answer as soon as you link it.',
        'If they can\'t sign in yet, press "Joining link" on the offer, then "Make the link" and "Copy link", and send it to them. It opens the offer on the website, where they read it and answer.',
        "The link is shown only once. Making a new one stops the old one. Once they answer, or the date to accept by passes, the link only says so: it no longer shows the terms or the letter. A replaced or withdrawn offer's link says only that it is not available.",
        'You are told when they answer. The offer then shows Accepted or Declined, by whom, how and when (and why, for a decline). StoryMaze keeps the time, the browser and the internet addresses the answer came through with it.',
        'Offers released before offers could be answered online are not answered online: settle them with a signed copy as before.',
      ],
    },
    {
      title: 'Issue another letter',
      steps: [
        'On Letters, press "Issue letter" and pick the employee and the letter (an appointment letter, or a custom letter such as experience or relieving).',
        "Fields left blank are filled from the employee's record. Preview, then issue.",
        'A new letter replaces an earlier one of the same kind.',
      ],
    },
    {
      title: 'Word the letters and set document types',
      steps: [
        'Settings → Master Control → Staff letter templates: press "New template", choose the letter type and whether it is for all branches or one, and write the text with placeholders such as the employee\'s name.',
        '"Save draft" keeps it to yourself; "Save and publish" uses it for letters issued from now on. Letters already issued keep their wording.',
        'Settings → Master Control → Document types: whether each type is required, has an expiry date and reminder days, and whether the employee uploads it.',
      ],
    },
  ],
  flows: [
    flow(
      'An offer letter answered online',
      start('Offer letter released', WHO.hr),
      ask('Can they sign in to StoryMaze?', { label: 'No', text: 'Make a joining link and send it: they answer on the website', to: 'answer' }),
      step('They open My profile → Your offer letter', WHO.employee),
      step('Read it, then "I accept" or "Decline" with a reason, before the date to accept by', WHO.employee, 'answer'),
      step('The answer is recorded with the time, address and browser; HR is told', WHO.stories),
      end('Accepted (ticks "Offer letter signed" while joining) or Declined'),
    ),
    flow(
      'A document',
      start('Upload a document (the employee, or HR for them)', WHO.employee),
      ask(
        'Uploaded by the employee, or by a verifier about themselves?',
        { label: 'No', text: 'A verifier uploaded it for someone else: it is verified at once' },
        { yes: 'Yes: it waits for a verifier' },
      ),
      step('Review pending: look at the file', WHO.hr),
      ask('Correct and readable?', { label: 'No', text: 'Reject with a reason: the employee uploads it again', to: 'n1' }),
      step('Verified (ticks its onboarding item, if any)', WHO.hr),
      end('Reminders go out before it expires'),
    ),
  ],
  tips: [
    'Files are PDF, JPEG or PNG of 5 MB at most; large photos are made smaller before sending.',
    "Documents open in the console's file viewer, never as a public link.",
    'Nobody can issue or release their own letters, or make a joining link for their own offer.',
    "An answer can't be changed online. If something changes, withdraw or replace the letter.",
    "A branch's own letter template replaces the all-branches one for its staff.",
  ],
};
