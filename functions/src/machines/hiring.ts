import { StateMachine } from '../core/stateMachine.js';

export const OPENING_STATUSES = ['OPEN', 'ON_HOLD', 'CLOSED'] as const;
export type OpeningStatus = (typeof OPENING_STATUSES)[number];

/** A job opening at a branch (hiring/openings.ts; docs/HIRING.md; docs/DECISIONS.md D66). */
export const jobOpeningMachine = new StateMachine<OpeningStatus>({
  name: 'jobOpening',
  title: 'job opening',
  collection: 'orgs/{orgId}/jobOpenings',
  summary:
    'A job at one branch: its title, department and how many people are wanted. Applications are added only while it is open; it closes ' +
    'by itself once as many candidates have joined as there are places.',
  states: { OPEN: 'open: taking applications', ON_HOLD: 'on hold: no new applications for now', CLOSED: 'closed' },
  initial: ['OPEN'],
  transitions: [
    { from: 'OPEN', to: 'ON_HOLD', note: 'Put on hold.', permission: 'hiring.manage', action: 'hiring.openingStatus' },
    { from: 'ON_HOLD', to: 'OPEN', note: 'Opened again.', permission: 'hiring.manage', action: 'hiring.openingStatus' },
    {
      from: 'OPEN',
      to: 'CLOSED',
      note: 'Closed by hand, or by itself when the last place is filled (a candidate marked as joined).',
      permission: 'hiring.manage',
      action: ['hiring.openingStatus', 'hiring.joined'],
    },
    { from: 'ON_HOLD', to: 'CLOSED', note: 'Closed.', permission: 'hiring.manage', action: 'hiring.openingStatus' },
    { from: 'CLOSED', to: 'OPEN', note: 'Opened again (more places, or someone did not join).', permission: 'hiring.manage', action: 'hiring.openingStatus' },
  ],
});

export const APPLICATION_STAGES = ['NEW', 'SHORTLISTED', 'INTERVIEW_BOOKED', 'INTERVIEWED', 'OFFERED', 'JOINED', 'REJECTED'] as const;
export type ApplicationStage = (typeof APPLICATION_STAGES)[number];

/** A candidate's application for one opening (hiring/applications.ts, hiring/interviews.ts; docs/HIRING.md). */
export const jobApplicationMachine = new StateMachine<ApplicationStage>({
  name: 'jobApplication',
  title: 'job application',
  collection: 'orgs/{orgId}/jobApplications',
  field: 'stage',
  summary:
    "A candidate for one opening, from the website's job form or added by staff, with their CV kept private. It moves from new to joined " +
    'one stage at a time (an interview may be booked again after one is held, or after one is cancelled); at any open stage it may be ' +
    'rejected, with the reason. Each move is kept in its history.',
  states: {
    NEW: 'new',
    SHORTLISTED: 'shortlisted',
    INTERVIEW_BOOKED: 'interview booked',
    INTERVIEWED: 'interviewed',
    OFFERED: 'offered',
    JOINED: 'joined',
    REJECTED: 'rejected',
  },
  initial: ['NEW'],
  transitions: [
    { from: 'NEW', to: 'SHORTLISTED', note: 'Shortlisted.', permission: 'hiring.manage', action: 'hiring.move' },
    { from: 'SHORTLISTED', to: 'INTERVIEW_BOOKED', note: 'An interview is booked; its interviewers are told.', permission: 'hiring.manage', action: 'hiring.interviewBook' },
    { from: 'INTERVIEWED', to: 'INTERVIEW_BOOKED', note: 'Another round is booked.', permission: 'hiring.manage', action: 'hiring.interviewBook' },
    { from: 'INTERVIEW_BOOKED', to: 'SHORTLISTED', note: 'The interview is cancelled.', permission: 'hiring.manage', action: 'hiring.interviewCancel' },
    {
      from: 'INTERVIEW_BOOKED',
      to: 'INTERVIEWED',
      note: 'Every interviewer of the interview has given their notes and rating (each only their own; they need no hiring permission).',
      by: ['employee'],
      action: 'hiring.interviewFeedback',
    },
    {
      from: 'SHORTLISTED',
      to: 'OFFERED',
      note: 'Make offer: an employee record is added for the candidate, and the offer letter is made from it.',
      permission: 'hiring.manage',
      action: 'hiring.offer',
    },
    { from: 'INTERVIEWED', to: 'OFFERED', note: 'Make offer, after the interview.', permission: 'hiring.manage', action: 'hiring.offer' },
    {
      from: 'OFFERED',
      to: 'JOINED',
      note: 'Joined: the employee record starts onboarding with the joining date, and the candidate is emailed how to sign in and fill in their details.',
      permission: 'hiring.manage',
      action: 'hiring.joined',
    },
    { from: 'NEW', to: 'REJECTED', note: 'Rejected, with the reason.', permission: 'hiring.manage', action: 'hiring.move' },
    { from: 'SHORTLISTED', to: 'REJECTED', note: 'Rejected, with the reason.', permission: 'hiring.manage', action: 'hiring.move' },
    { from: 'INTERVIEW_BOOKED', to: 'REJECTED', note: 'Rejected, with the reason (the interview booked is cancelled).', permission: 'hiring.manage', action: 'hiring.move' },
    { from: 'INTERVIEWED', to: 'REJECTED', note: 'Rejected, with the reason.', permission: 'hiring.manage', action: 'hiring.move' },
    { from: 'OFFERED', to: 'REJECTED', note: 'The offer is declined or withdrawn, with the reason.', permission: 'hiring.manage', action: 'hiring.move' },
  ],
});

export const INTERVIEW_STATUSES = ['BOOKED', 'DONE', 'CANCELLED'] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];

/** An interview with a candidate (hiring/interviews.ts; docs/HIRING.md). */
export const interviewMachine = new StateMachine<InterviewStatus>({
  name: 'interview',
  title: 'interview',
  collection: 'orgs/{orgId}/interviews',
  summary: 'A time with a candidate and the staff who interview them, who are told when it is booked or cancelled. Each interviewer gives their own notes and rating once it has started.',
  states: { BOOKED: 'booked', DONE: 'done: every interviewer has given feedback', CANCELLED: 'cancelled' },
  initial: ['BOOKED'],
  transitions: [
    { from: 'BOOKED', to: 'DONE', note: 'The last interviewer gave their notes and rating.', by: ['employee'], action: 'hiring.interviewFeedback' },
    { from: 'BOOKED', to: 'CANCELLED', note: 'Cancelled (or the candidate rejected); the interviewers are told.', permission: 'hiring.manage', action: ['hiring.interviewCancel', 'hiring.move'] },
  ],
});
