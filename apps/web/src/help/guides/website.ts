import { paths } from '../../paths';
import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'website',
  title: 'Website and enquiries',
  summary: 'Change what storymaze.in shows (contact details, branch pages, offers, jobs, blog posts, festival greetings, testimonials) and follow up the enquiries and calls it brings in.',
  where: 'Members & enquiries → Website; Members & enquiries → Enquiries → Submissions, Calls',
  roles: ['WEBSITE_EDITOR', 'BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN'],
  routes: [paths.web],
  module: 'website',
  tasks: [
    {
      title: 'Change a page and publish it',
      steps: [
        'Open the page under Website (Site settings, Page sections, Branch pages, Offers, Jobs, Blog, Festival greetings or Testimonials).',
        'Make your changes and press "Save". A saved draft does not change the website yet.',
        'For posts and branch pages, "Preview" opens the saved draft at a private address.',
        'Press "Publish". The website shows it within 5 minutes. "Publish all" in the top bar publishes every saved change you may publish.',
        '"Go back to the live version" throws away changes not yet published; "Take off the website" hides an item but keeps its draft.',
      ],
    },
    {
      title: 'Write a blog post',
      steps: [
        'Open Blog and start a new post. Choose one of the designs and write it.',
        'Save it and look at it with Preview.',
        'Librarians send it for review; a Branch Owner, Senior Librarian or Website Editor reviews and publishes it.',
      ],
    },
    {
      title: 'Follow up an enquiry',
      steps: [
        'Open Submissions. "To follow up" lists the enquiries nobody has handled yet: membership enquiries, messages, franchise enquiries and job applications.',
        "Call or WhatsApp the person from the row; download a job applicant's CV from the enquiry.",
        'Write a note on the enquiry, or press "Mark followed up" on its row (Undo is offered).',
        'Calls lists every tap on a call or WhatsApp button, by branch and page. Both pages can be exported to CSV.',
      ],
    },
  ],
  flows: [
    flow(
      'From draft to website',
      start('Edit a page', WHO.editor),
      step('Save: a draft only', WHO.editor),
      ask('May you publish it?', { label: 'No', text: 'Send it for review (blog posts): a manager publishes it' }),
      step('Publish (or Publish all in the top bar)', WHO.editor),
      end('On the website within 5 minutes'),
    ),
  ],
  tips: [
    "Website Editors (and a Branch Owner with all branches) can change everything; Branch Owners and Senior Librarians change their own branches' pages and enquiries.",
    'Offers show only between their dates once published, and stop by themselves.',
    'Every save and publish is in the audit log; publishes are also listed on the Website overview.',
    'Who is told about each new enquiry is set in Settings → Master Control → Website connections.',
    'Give someone the Website Editor role from Website admins → "Give someone access".',
  ],
};
