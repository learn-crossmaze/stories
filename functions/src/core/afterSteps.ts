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

/**
 * Every command's `after` step by action name, for the sweep (filled as the action modules load), and whether the
 * action's input names an organization (`orgId`).
 */
const STEPS = new Map<string, { step: AfterStep; namesOrg: boolean }>();

export function registerAfterStep(name: string, step: AfterStep<never, never>, namesOrg: boolean) {
  STEPS.set(name, { step: step as AfterStep, namesOrg });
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

/** The audit entry a command wrote with its requestId names the organization it acted in. */
async function orgOfRequest(requestId: string): Promise<string | null> {
  const orgs = await db.collection('orgs').select().get();
  const hits = await Promise.all(orgs.docs.map((o) => o.ref.collection('auditLogs').where('requestId', '==', requestId).limit(1).get()));
  return orgs.docs.find((_, i) => !hits[i].empty)?.id ?? null;
}

/**
 * Records left `afterPending` by the release before this sweep keep only the action, the caller and the result: no
 * requestId, organization or due time, so the sweep's query can't see them. Each is taken up once (the maintenance
 * job looks for them on every run, among the few records still pending): the requestId is read from the record's
 * id, the organization from the audit entry the command wrote with that requestId, and it is due once its grace has
 * passed. One whose action names an organization that can't be found, or whose action has no step any more, is
 * given up (logged). Resolves to how many were taken up.
 */
export async function adoptOldRecords(now = Date.now()): Promise<number> {
  const pending = await sweep(
    'afterSteps.adopt',
    db.collection('idempotency').where('afterPending', '==', true),
    async (doc) => {
      // Records written since carry a due time while pending, or the time the sweep gave up on them.
      if (doc.get('afterDueAt') !== undefined || doc.get('afterGaveUpAt') !== undefined) return false;
      const fn = doc.get('fn') as string;
      const uid = doc.get('uid') as string;
      const prefix = `${fn}:${uid}:`;
      const requestId = doc.id.startsWith(prefix) ? doc.id.slice(prefix.length) : null;
      const entry = STEPS.get(fn);
      const orgId = requestId && entry?.namesOrg ? await orgOfRequest(requestId) : null;
      const problem = !requestId
        ? 'Its requestId could not be read from the record.'
        : !entry
          ? `${fn} has no step after the commit any more.`
          : entry.namesOrg && !orgId
            ? 'The organization it acted in could not be found (no audit entry has its requestId).'
            : null;
      const createdAt = (doc.get('createdAt') as Timestamp | undefined)?.toMillis() ?? 0;
      const adopted = await db.runTransaction(async (tx) => {
        const r = await tx.get(doc.ref);
        if (r.get('afterPending') !== true || r.get('afterDueAt') !== undefined || r.get('afterGaveUpAt') !== undefined) return false;
        tx.update(
          doc.ref,
          problem
            ? { requestId, afterError: problem, afterGaveUpAt: FieldValue.serverTimestamp() }
            : { requestId, afterOrgId: orgId, afterAttempts: 0, afterDueAt: Timestamp.fromMillis(Math.max(now, createdAt + AFTER_GRACE_MS)) },
        );
        return true;
      });
      if (adopted && problem) logger.error(`${fn}: gave up on a step after the commit left from an earlier release`, { fn, uid, requestId, error: problem, afterStep: 'GAVE_UP' });
      return adopted && !problem;
    },
    { concurrency: 4, budgetMs: 60_000 },
  );
  return pending.changed;
}

/**
 * Runs the `after` steps of commands whose call didn't finish them (the maintenance job, every 15 minutes): records
 * still `afterPending` and due, after taking up those left by the release before this sweep (`adoptOldRecords`).
 * Each is claimed in a transaction first, with its try counted.
 */
export async function retryAfterSteps(now = Date.now()) {
  await adoptOldRecords(now);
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
      const step = STEPS.get(fn)?.step;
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
