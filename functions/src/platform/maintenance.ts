import { logger } from 'firebase-functions';

import { retryAfterSteps } from '../core/afterSteps.js';
import { syncStaleClaims } from '../core/claims.js';
import { recordEarlierPayments } from '../expenses/earlier.js';
import { givePaymentsTheirYears } from '../expenses/paymentYears.js';
import { markInterviewers } from '../hiring/index.js';
import { keepIdsApart } from '../hr/idsApart.js';
import { resumeStalledImports } from '../imports/index.js';
import { finishPendingLetters } from '../memberLetters/index.js';
import { alertEmailFailures, reapEmailOutbox } from '../messaging/email.js';
import { alertFailures, reapOutbox } from '../messaging/outbox.js';
import { closePasses } from '../printkit/index.js';
import { everyAction } from '../routes.js';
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
 * - Imports from an old system whose job stopped half way (a slice that crashed, a deploy): queued again.
 * - The website's book shelves (trending, new arrivals…), rebuilt every 6 hours.
 * - Member letters and certificates whose sending a call left unfinished (memberLetters/): sent once.
 * - A value sealed with the functions' key, written once, for the one-off migration to check its key against
 *   (platform/sealingCheck.ts).
 * - Once: the profiles of staff booked to interview before booking marked them, so their menu offers My interviews
 *   (hiring/interviews.ts `markInterviewers`).
 * - Once: the payments of bills paid before payments were records of their own, recorded from the bills, so the
 *   register of payments goes back before them (expenses/earlier.ts `recordEarlierPayments`).
 * - Once: the payments recorded before payments kept their financial year given it, and counted in their vendor's year,
 *   so their TDS is on the TDS page and the yearly limits count them (expenses/paymentYears.ts `givePaymentsTheirYears`).
 * - Once: the full PAN, UAN and ESI numbers moved out of the employees' private profiles to private/ids, which only
 *   functions read, so a screen shows them only through the audited "Show the values" (hr/idsApart.ts `keepIdsApart`).
 * - The print & brand kit's passes that have run out: the download tokens of their files taken away, so an address
 *   someone took while they held a pass stops working (printkit/passes.ts `closePasses`, D160).
 * Each step is independent; one failing never stops the others.
 */
export async function runMaintenance() {
  // Every action module, so the after-step sweep knows each command's step (they register as their modules load).
  await everyAction();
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
    const failed = await markForSecondStep().then(
      () => null,
      (e: unknown) => e,
    );
    await syncStaleClaims();
    if (failed) throw failed;
  };
  const steps = await Promise.allSettled([
    claims(),
    retryAfterSteps(),
    whatsapp(),
    email(),
    refreshShowcaseIfStale(),
    writeSealingCheck(),
    resumeStalledImports(),
    finishPendingLetters(),
    markInterviewers(),
    recordEarlierPayments(),
    givePaymentsTheirYears(),
    keepIdsApart(),
    closePasses(),
  ]);
  const failed = steps.filter((s) => s.status === 'rejected');
  for (const f of failed) logger.error('maintenance: a step failed', { error: String((f as PromiseRejectedResult).reason) });
  if (failed.length) throw new Error('maintenance: a step failed (see the log above)');
}
