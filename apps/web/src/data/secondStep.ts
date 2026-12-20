import { call, command } from './api';

// The second sign-in step's actions (functions/src/platform/secondStep.ts; docs/RBAC.md §4.2). Each is about the
// caller's own sign-in, and answers before the step is passed. Times are in milliseconds.

export interface CodeSent {
  /** The address the code went to, masked (a•••@example.com). */
  sentTo: string;
  /** When a new code may be asked for. */
  resendAt: number;
  expiresAt: number;
  triesLeft: number;
}

export interface StepStatus {
  /** The person's roles ask for the step. */
  needed: boolean;
  /** This sign-in has passed it (always, when it isn't needed). */
  done: boolean;
  /** Email is set up (so a code is needed); told to those who need the step, and to Super Admins. */
  emailReady: boolean | null;
  /** The code waiting for this sign-in, if one was sent and hasn't expired. */
  code: CodeSent | null;
}

export type SendOutcome = ({ state: 'sent' } & CodeSent) | { state: 'done' | 'off' };
export type CheckOutcome = { done: true } | { done: false; triesLeft: number };

export const stepStatus = () => call<StepStatus>('signin-status', {});
export const sendStepCode = () => call<SendOutcome>('signin-sendCode', {});
export const checkStepCode = (code: string) => command<CheckOutcome>('signin-verifyCode', { code });
/**
 * While email is not set up: records this sign-in as having passed (refused once email is set up). A new requestId
 * each time (retries of one call still share theirs): the input is always the same, and a request remembered from an
 * earlier sign-in in this tab must not be replayed for this one.
 */
export const skipStep = () => command<{ done: true }>('signin-skip', {}, crypto.randomUUID());
