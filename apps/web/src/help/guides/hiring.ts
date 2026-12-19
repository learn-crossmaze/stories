import { paths } from '../../paths';
import { ask, end, EVERYONE, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'hiring',
  title: 'Hiring',
  summary:
    'Job openings at each branch, the candidates for each with their private CVs, interviews with each interviewer’s notes and rating, the offer letter and joining.',
  where: 'Hiring → Job openings, Website applications; My employment → My interviews',
  // Everyone on staff: anyone may resign, and anyone may be chosen to interview.
  roles: EVERYONE,
  routes: [paths.adminHiring, paths.adminHiringWebsite, paths.adminMyInterviews],
  module: 'hiring',
  tasks: [
    {
      title: 'Open a job opening',
      steps: [
        'Open Hiring → Job openings and press "New opening".',
        'Give the job title candidates will read, the branch, and if you like the department and the job title the employee record will have, and how many places there are.',
        'Those who manage the website can link it to a job on the website’s Careers page, so its applications are offered for this opening. Press "Save opening".',
        'On the opening’s page, "Put on hold" stops new applications for now, and "Close" ends it. It closes by itself when as many have joined as there are places.',
        'Once an opening has applications it stays at its branch. To hire at another branch, close it and open one there.',
      ],
    },
    {
      title: 'Add a candidate',
      steps: [
        'Open the opening and press "Add application". Enter the name and a phone number or an email address, attach the CV if you have it, and press "Add application".',
        'The same phone or email can’t apply twice for one opening: you are told. Someone who applied for another opening before is marked "Applied before", with a link to it.',
        'Applications from the website’s Careers form wait in Hiring → Website applications: press "Add to opening" and choose the opening. The CV comes with it.',
        'You see the website applications sent to the branches where you manage hiring, and add each to an opening at its own branch. Those sent to no branch are for those who manage hiring at every branch.',
      ],
    },
    {
      title: 'Move a candidate on',
      steps: [
        'Open the candidate from the opening. "Shortlist" moves a new candidate on.',
        '"Book interview" asks for the day, time, how long, where, and one to five interviewers who work at the branch. They are told, and see it under My employment → My interviews.',
        '"Reject" asks for the reason. A booked interview is cancelled and its interviewers are told.',
        'When an interview is cancelled, its interviewers no longer see the candidate or the CV, unless they interview them again.',
      ],
    },
    {
      title: 'Give your interview feedback',
      steps: [
        'Open My employment → My interviews. "Open CV" shows the candidate’s CV.',
        'Once the interview has started, press "Give feedback", choose a rating from 1 to 5 and write your notes. You can change them until every interviewer has given theirs.',
        'When everyone has, the candidate moves to interviewed and the average rating shows on the opening.',
      ],
    },
    {
      title: 'Make an offer and mark them joined',
      steps: [
        'On a shortlisted or interviewed candidate, press "Make offer" and choose the joining date. A draft employee record is added at the opening’s branch, and its offer letter opens, filled from the record: release it as for anyone.',
        'When they start, press "Joined" with the joining date. Their record starts onboarding and the place is filled.',
        'They are emailed how to sign up and fill in their details only where the joining email is switched on under Master control → Notifications (it starts off); the page tells you whether it went. If not, tell them yourself.',
        'Once they have signed up, give them access on their employee record ("Give access"): then they fill in their details under Complete my profile.',
      ],
    },
  ],
  flows: [
    flow(
      'A candidate from application to joining',
      start('Application added by staff or from the website', WHO.managers),
      step('Shortlisted and an interview booked', WHO.managers),
      step('Each interviewer gives notes and a rating', WHO.anyone),
      ask('Make an offer?', { label: 'No', text: 'Rejected, with the reason' }, { yes: 'Yes', who: WHO.managers }),
      step('Offer letter released from the new employee record', WHO.hr),
      step('Marked joined: onboarding starts, and the joining email goes where it is on', WHO.managers),
      end('An employee, onboarding'),
    ),
  ],
  tips: [
    'Hiring is switched on in Master control → Modules; it starts off.',
    'CVs are private: only those who see hiring at the branch and the interviewers of a booked or held interview, while they still work at the branch, can open them.',
    'Being chosen as an interviewer needs no hiring permission: it shows only that interview and its candidate.',
  ],
};
