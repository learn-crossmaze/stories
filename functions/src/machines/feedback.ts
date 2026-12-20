import { StateMachine } from '../core/stateMachine.js';

export const FEEDBACK_FORM_STATUSES = ['DRAFT', 'PUBLISHED', 'CLOSED'] as const;
export type FeedbackFormStatus = (typeof FEEDBACK_FORM_STATUSES)[number];

/**
 * A feedback form (feedback/forms.ts; docs/FEEDBACK.md): written as a draft, published for chosen branches, closed when
 * it has heard enough. Its questions are fixed from the first publishing, so every answer it ever took fits them.
 */
export const feedbackFormMachine = new StateMachine<FeedbackFormStatus>({
  name: 'feedbackForm',
  title: 'feedback form',
  collection: 'orgs/{orgId}/feedbackForms',
  summary:
    'A feedback form with rating, choice and written questions. Its questions can change only while it is a draft; once published they ' +
    'are fixed, so every answer fits them (a copy starts a new draft). Members answer it in the member app at their home branch, and, ' +
    'when it is open to everyone, anyone with the link or QR code on the website. A closing date stops answers without closing it.',
  states: { DRAFT: 'a draft', PUBLISHED: 'published', CLOSED: 'closed' },
  initial: ['DRAFT'],
  transitions: [
    { from: 'DRAFT', to: 'PUBLISHED', note: 'Published for its branches: answers can come in from now on.', permission: 'feedback.manage', action: 'feedback.publish' },
    { from: 'PUBLISHED', to: 'CLOSED', note: 'Closed: it takes no more answers; its results stay.', permission: 'feedback.manage', action: 'feedback.close' },
    { from: 'CLOSED', to: 'PUBLISHED', note: 'Opened again, with the same questions.', permission: 'feedback.manage', action: 'feedback.publish' },
  ],
});
