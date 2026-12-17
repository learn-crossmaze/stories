/**
 * Shared rules for work that is tried again after it fails: which failures are worth another try, and how long to
 * wait before it (the WhatsApp outbox, the steps after a command commits, the nightly payment check).
 */

/**
 * Whether an HTTP failure may pass if tried again: no answer (0: the network, a timeout on our side), a timeout
 * (408), too many requests (429) or a server error (5xx). Any other 4xx is a refusal that asking again won't change
 * (a bad token, a wrong number, a closed link), so it is not retried. Where doing it twice would do harm, a caller
 * tells a request that never went (it couldn't connect) apart from one that timed out after it went: the WhatsApp
 * outbox doesn't send again after a timeout (messaging/outbox.ts worthRetrying).
 */
export const transientStatus = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;

/**
 * The wait before try `attempt + 1`, after `attempt` tries have failed: `firstMs`, multiplied by `factor` each time,
 * at most `maxMs`.
 */
export function backoffMs(attempt: number, firstMs: number, maxMs: number, factor = 2): number {
  return Math.min(maxMs, firstMs * factor ** Math.max(0, attempt - 1));
}

/**
 * Thrown by a command's `after` step (core/callable.ts) when its work failed in a way that may pass, such as another
 * service that didn't answer, and the caller need not wait for it: the call still succeeds, and the step is kept
 * pending for the after-step sweep (core/afterSteps.ts) to run again. The message says what failed, for the log.
 */
export class RetryLater extends Error {
  override name = 'RetryLater';
}
