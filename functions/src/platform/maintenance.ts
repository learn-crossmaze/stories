import { logger } from 'firebase-functions';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { retryAfterSteps } from '../core/afterSteps.js';
import { syncStaleClaims } from '../core/claims.js';
import { REGION } from '../core/firebase.js';
import { SEALING_KEY } from '../core/secrets.js';
import { JOB_OPTIONS } from '../core/sweep.js';
import { alertEmailFailures, reapEmailOutbox } from '../messaging/email.js';
import { alertFailures, reapOutbox } from '../messaging/outbox.js';
// Every action module, so the after-step sweep knows each command's step (they register as they load).
import '../routes.js';
import { refreshShowcaseIfStale } from '../site/showcase.js';
import { writeSealingCheck } from './sealingCheck.js';
import { markForSecondStep } from './secondStep.js';

/**
 * Every 15 minutes: finishes work whose first attempt was interrupted.
 * - Role changes whose token update failed (users marked `claimsStale`), so a
 *   revoked person never keeps access in their token. Before that, once after the list of roles that ask for the
 *   second sign-in step changes (and after the release that brought the step), everyone it may concern is marked
 *   for that sync (platform/secondStep.ts `markForSecondStep`).
 * - Steps after a command's commit that the call didn't finish (core/afterSteps.ts): Razorpay and courier
 *   cancellations, renamed names on books, files to delete, payslip notices.
 * - WhatsApp messages whose send trigger never ran, retries that are due, and sends left SENDING; then, once the
 *   retries are done, an alert to a branch's WhatsApp managers when its failed messages pile up.
 * - The same for emails (messaging/email.ts): sends missed, retries due, sends left SENDING, and an alert to those who
 *   manage an organization's settings when its failed emails pile up.
 * - The website's book shelves (trending, new arrivals…), rebuilt every 6 hours.
 * - A value sealed with the functions' key, written once, for the one-off migration to check its key against
 *   (platform/sealingCheck.ts).
 * Each step is independent; one failing never stops the others.
 */
export async function runMaintenance() {
  const whatsapp = async () => {
    await reapOutbox();
    await alertFailures();
  };
  const email = async () => {
    await reapEmailOutbox();
    await alertEmailFailures();
  };
  const claims = async () => {
    // Marked first, so the sync takes them up in the same run; a failure to mark never holds back the sync.
    const failed = await markForSecondStep().then(() => null, (e: unknown) => e);
    await syncStaleClaims();
    if (failed) throw failed;
  };
  const steps = await Promise.allSettled([claims(), retryAfterSteps(), whatsapp(), email(), refreshShowcaseIfStale(), writeSealingCheck()]);
  const failed = steps.filter((s) => s.status === 'rejected');
  for (const f of failed) logger.error('maintenance: a step failed', { error: String((f as PromiseRejectedResult).reason) });
  if (failed.length) throw new Error('maintenance: a step failed (see the log above)');
}

/**
 * Bound to the sealing key: sending a WhatsApp message opens the branch's sealed access token, an email the platform's
 * sealed API key, steps after a commit open Razorpay and courier keys, and the sealing check is sealed with it
 * (core/secrets.ts).
 */
export const maintenance = onSchedule({ schedule: 'every 15 minutes', region: REGION, timeZone: 'Asia/Kolkata', ...JOB_OPTIONS, secrets: [SEALING_KEY] }, runMaintenance);
