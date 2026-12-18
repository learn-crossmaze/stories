import { StateMachine } from '../core/stateMachine.js';

export const REVIEW_STATUSES = ['OPEN', 'CLOSED'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** A branch's review of one week (reviews/reviews.ts; docs/REVIEWS.md). */
export const reviewMachine = new StateMachine<ReviewStatus>({
  name: 'branchReview',
  title: 'weekly review',
  collection: 'orgs/{orgId}/branchReviews',
  summary:
    "One branch's review of one week (Monday to Sunday), one per branch per week. Started with the week's figures as its agenda; " +
    'the minutes and action points are written while it is open. Closing it keeps the action points as they stood that day.',
  states: { OPEN: 'open', CLOSED: 'closed' },
  initial: ['OPEN'],
  transitions: [
    { from: 'OPEN', to: 'CLOSED', note: 'The meeting is over: the minutes and the action points as they stand are kept.', permission: 'reviews.manage', action: 'review.close' },
    { from: 'CLOSED', to: 'OPEN', note: 'Opened again to correct the minutes.', permission: 'reviews.manage', action: 'review.reopen' },
  ],
});

export const REVIEW_ACTION_STATUSES = ['OPEN', 'DONE'] as const;
export type ReviewActionStatus = (typeof REVIEW_ACTION_STATUSES)[number];

/** An action point raised in a weekly review, carried from week to week until it is done. */
export const reviewActionMachine = new StateMachine<ReviewActionStatus>({
  name: 'reviewAction',
  title: 'action point',
  collection: 'orgs/{orgId}/reviewActions',
  summary:
    "Something to do raised in a branch's weekly review, with an owner and a due date. It comes back on every later week's review " +
    'until it is marked done (overdue once its date has passed).',
  states: { OPEN: 'to do', DONE: 'done' },
  initial: ['OPEN'],
  transitions: [
    { from: 'OPEN', to: 'DONE', note: 'Marked done, in the review of the week it was done.', permission: 'reviews.manage', action: 'review.actionDone' },
    { from: 'DONE', to: 'OPEN', note: 'Marked not done after all: it is carried over again.', permission: 'reviews.manage', action: 'review.actionUndone' },
  ],
});
