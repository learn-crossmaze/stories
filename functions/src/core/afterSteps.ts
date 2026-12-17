import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from './firebase.js';
import { backoffMs } from './retry.js';
import { sweep } from './sweep.js';

/**
 * Steps a command runs after its transaction commits (`after` in core/callable.ts: token updates, calls to Razorpay
 * or a courier, deleting a replaced file, notifications), and the sweep that finishes them when the call itself
 * could not. Until a step succeeds, the command's idempotency record (idempotency/{fn}:{uid}:{requestId}) stays
 * `afterPending`, with what the sweep needs to run it again: the stored result, the caller, the requestId and the
 * organization. The input is never kept for this: it may hold personal data, or a whole photo.
 *
 * The call runs the step first, and a retry with the same requestId runs it again. A record still pending
 * `AFTER_GRACE_MS` after the commit is taken up by the maintenance job (every 15 minutes), which tries it up to
 * `MAX_AFTER_ATTEMPTS` times, waiting longer each time (15 minutes, then 30, 1 hour, 2, 4). After that it gives
 * up: the record keeps the last error and `afterGaveUpAt`, and the log says so at error level. Every step must
 * therefore be safe to run more than once.
 */

/** What an `after` step gets besides the result: the caller, the request, and the organization the input named. */
export interface AfterContext<I = unknown> {
  uid: string;
  requestId: string;
  /** The input's `orgId` (null when the action names no organization). */
  orgId: I extends { orgId: string } ? string : string | null;
}

export type AfterStep<R = unknown, I = unknown> = (result: R, ctx: AfterContext<I>) => Promise<void>;

/** Every command's `after` step by action name, for the sweep (filled as the action modules load). */
const STEPS = new Map<string, AfterStep>();

export function registerAfterStep(name: string, step: AfterStep<never, never>) {
  STEPS.set(name, step as AfterStep);
}

/** The sweep leaves a step alone this long after its commit: the call and the web's own retries come first. */
export const AFTER_GRACE_MS = 5 * 60_000;
/** A try in progress holds the record this long, so an overlapping sweep doesn't run the step at the same time. */
const LEASE_MS = 10 * 60_000;
export const MAX_AFTER_ATTEMPTS = 6;
const wait = (attempt: number) => backoffMs(attempt, 15 * 60_000, 4 * 3_600_000);

/** What an idempotency record keeps for a step still to run (written with the record, in the command's transaction). */
export const pendingStep = (requestId: string, orgId: string | null) => ({
  afterPending: true,
  requestId,
  afterOrgId: orgId,
  afterAttempts: 0,
  afterDueAt: Timestamp.fromMillis(Date.now() + AFTER_GRACE_MS),
});

/** A step that has run: nothing left for the sweep. */
export const stepDone = () => ({ afterPending: false, afterDueAt: FieldValue.delete(), afterError: FieldValue.delete() });

const describe = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/**
 * Runs the `after` steps of commands whose call didn't finish them (the maintenance job, every 15 minutes): records
 * still `afterPending` and due. Each is claimed in a transaction first, with its try counted.
 */
export async function retryAfterSteps(now = Date.now()) {
  const counts = { finished: 0, retrying: 0, gaveUp: 0 };
  const due = db.collection('idempotency').where('afterPending', '==', true).where('afterDueAt', '<=', Timestamp.fromMillis(now));
  await sweep(
    'afterSteps',
    due,
    async (doc) => {
      const claim = await db.runTransaction(async (tx) => {
        const r = await tx.get(doc.ref);
        const dueAt = r.get('afterDueAt') as Timestamp | undefined;
        if (r.get('afterPending') !== true || !dueAt || dueAt.toMillis() > now) return null;
        const attempts = ((r.get('afterAttempts') as number | undefined) ?? 0) + 1;
        tx.update(doc.ref, { afterAttempts: attempts, afterDueAt: Timestamp.fromMillis(Date.now() + LEASE_MS) });
        return { r, attempts };
      });
      if (!claim) return false;
      const fn = claim.r.get('fn') as string;
      const step = STEPS.get(fn);
      const ctx: AfterContext = { uid: claim.r.get('uid') as string, requestId: claim.r.get('requestId') as string, orgId: (claim.r.get('afterOrgId') as string | null | undefined) ?? null };
      const log = { fn, uid: ctx.uid, orgId: ctx.orgId, requestId: ctx.requestId, attempt: claim.attempts };
      try {
        // An action renamed or removed since: there is nothing left that could finish it.
        if (!step) throw new Error(`${fn} has no step after the commit any more.`);
        await step(claim.r.get('result') as unknown, ctx);
      } catch (e) {
        const error = describe(e);
        if (!step || claim.attempts >= MAX_AFTER_ATTEMPTS) {
          await doc.ref.update({ afterDueAt: FieldValue.delete(), afterError: error, afterGaveUpAt: FieldValue.serverTimestamp() });
          logger.error(`${fn}: gave up on the step after the commit after ${claim.attempts} tries`, { ...log, error, afterStep: 'GAVE_UP' });
          counts.gaveUp += 1;
        } else {
          await doc.ref.update({ afterDueAt: Timestamp.fromMillis(Date.now() + wait(claim.attempts)), afterError: error });
          logger.warn(`${fn}: the step after the commit failed again; it is tried again later`, { ...log, error, afterStep: 'RETRY' });
          counts.retrying += 1;
        }
        return false;
      }
      await doc.ref.update(stepDone());
      logger.info(`${fn}: the step after the commit finished on the sweep's try ${claim.attempts}`, { ...log, afterStep: 'DONE' });
      counts.finished += 1;
      return true;
    },
    { concurrency: 4, budgetMs: 120_000 },
  );
  return counts;
}
