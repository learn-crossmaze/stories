import { FieldValue, type QueryDocumentSnapshot, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { REGION, db } from '../core/firebase.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { SEALING_KEY } from '../core/secrets.js';
import { JOB_OPTIONS, sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { recheckRequest } from './online.js';
import { recheckRefund } from './refunds.js';
import { cancelAtGateway } from './requests.js';

/**
 * The nightly payment check (docs/PAYMENTS.md §Nightly check): the safety net for Razorpay's webhooks. A lost
 * webhook would leave a member who paid unpaid, and a refund PROCESSING, until someone pressed Check status; this
 * asks Razorpay itself, through the same code as that button, and applies what it says:
 * - open payment requests made more than 15 minutes ago, still valid or lapsed within the last day (a QR code lapses
 *   within 30 minutes, so last night's are still asked about);
 * - Razorpay refunds still PROCESSING or PENDING;
 * - requests cancelled here that Razorpay hasn't closed yet (so the member can't still pay them), until they lapse.
 * Every change is recorded as the console's check records it (activations, settlements, audit entries), as by
 * `razorpay:nightly`. What is still stuck more than a day later is told, in the app, to those who refund payments
 * at the branch: refunds Razorpay never confirmed, cancelled requests it won't close, and open requests it
 * couldn't be asked about. At most once a day per branch.
 */

const DAY_MS = 86_400_000;
/** Newer than this is left to the webhook and the console (Razorpay answers within seconds). */
const SETTLE_MS = 15 * 60_000;
const SYSTEM = { actorUid: 'razorpay:nightly', actorEmail: null };

const orgOf = (doc: QueryDocumentSnapshot) => doc.ref.parent.parent!.id;
const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : 0);
const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What is stuck at one branch, for its alert. */
interface Stuck {
  orgId: string;
  branchId: string;
  refunds: number;
  cancels: number;
  unchecked: number;
}

export async function checkPayments(now = Date.now()) {
  const counts = { requestsChecked: 0, paid: 0, refundsChecked: 0, refundsChanged: 0, cancelsRetried: 0, cancelsClosed: 0, alerts: 0 };
  /** Open requests more than a day old that Razorpay couldn't be asked about tonight. */
  const unchecked: { orgId: string; branchId: string }[] = [];

  // 1. Open payment requests: paid at Razorpay but never recorded here?
  await sweep(
    'payments.nightlyRequests',
    db.collectionGroup('paymentRequests').where('status', '==', 'OPEN').where('expiresAt', '>=', Timestamp.fromMillis(now - DAY_MS)),
    async (doc) => {
      if (millis(doc.get('createdAt')) > now - SETTLE_MS) return false;
      counts.requestsChecked += 1;
      try {
        const r = await recheckRequest(orgOf(doc), doc, 'nightly');
        if (!r) return false;
        counts.paid += 1;
        logger.info('payments.nightly: a payment Razorpay had taken was recorded', { orgId: orgOf(doc), gatewayId: doc.id, ...r });
        return true;
      } catch (e) {
        if (millis(doc.get('createdAt')) <= now - DAY_MS) unchecked.push({ orgId: orgOf(doc), branchId: doc.get('branchId') as string });
        throw e;
      }
    },
    { concurrency: 4 },
  );

  // 2. Razorpay refunds waiting for its word.
  await sweep(
    'payments.nightlyRefunds',
    db.collectionGroup('payments').where('purpose', '==', 'REFUND').where('status', 'in', ['PROCESSING', 'PENDING']),
    async (doc) => {
      if (doc.get('method') !== 'RAZORPAY' || millis(doc.get('at')) > now - SETTLE_MS) return false;
      counts.refundsChecked += 1;
      await recheckRefund(orgOf(doc), doc, 'nightly', SYSTEM);
      const after = (await doc.ref.get()).get('status') as string;
      if (after === doc.get('status')) return false;
      counts.refundsChanged += 1;
      logger.info('payments.nightly: a refund changed', { orgId: orgOf(doc), refundId: doc.id, before: doc.get('status'), after });
      return true;
    },
    { concurrency: 4 },
  );

  // 3. Requests cancelled here that Razorpay hasn't closed (closing one twice is harmless).
  await sweep(
    'payments.nightlyCancels',
    db.collectionGroup('paymentRequests').where('gatewayCancelFailedAt', '<=', Timestamp.fromMillis(now - SETTLE_MS)),
    async (doc) => {
      if (millis(doc.get('expiresAt')) <= now) {
        // Lapsed: Razorpay takes no payment on it any more, so there is nothing left to close (or to alert about).
        await doc.ref.update({ gatewayCancelFailedAt: FieldValue.delete() });
        return false;
      }
      counts.cancelsRetried += 1;
      await cancelAtGateway(orgOf(doc), [doc.id]);
      const closed = (await doc.ref.get()).get('gatewayCancelFailedAt') === undefined;
      if (closed) counts.cancelsClosed += 1;
      return closed;
    },
    { concurrency: 4 },
  );

  counts.alerts = await alertStuck(now, unchecked);
  logger.info('payments.nightly: done', { job: 'payments.nightly', ...counts });
  return counts;
}

/** Tells those who refund payments at each branch what is still stuck more than a day later. Resolves to the number of branches told. */
async function alertStuck(now: number, unchecked: { orgId: string; branchId: string }[]): Promise<number> {
  const day = now - DAY_MS;
  const stuck = new Map<string, Stuck>();
  const at = (orgId: string, branchId: string) => {
    const key = `${orgId}/${branchId}`;
    if (!stuck.has(key)) stuck.set(key, { orgId, branchId, refunds: 0, cancels: 0, unchecked: 0 });
    return stuck.get(key)!;
  };
  const [refunds, cancels] = await Promise.all([
    db.collectionGroup('payments').where('purpose', '==', 'REFUND').where('status', '==', 'PROCESSING').get(),
    db.collectionGroup('paymentRequests').where('gatewayCancelFailedAt', '<=', Timestamp.fromMillis(now)).get(),
  ]);
  for (const r of refunds.docs) if (r.get('method') === 'RAZORPAY' && millis(r.get('at')) <= day) at(orgOf(r), r.get('branchId') as string).refunds += 1;
  for (const c of cancels.docs) if (millis(c.get('cancelledAt')) <= day) at(orgOf(c), c.get('branchId') as string).cancels += 1;
  for (const u of unchecked) at(u.orgId, u.branchId).unchecked += 1;

  const today = dateKeyIST(new Date(now));
  let told = 0;
  for (const s of stuck.values()) {
    try {
      const [holders, branch] = await Promise.all([holdersAt(s.orgId, s.branchId, 'payments.refund'), db.doc(`orgs/${s.orgId}/branches/${s.branchId}`).get()]);
      const lines = [
        s.refunds ? `${s.refunds} ${s.refunds === 1 ? 'refund' : 'refunds'} Razorpay hasn't confirmed for over a day.` : '',
        s.cancels ? `${s.cancels} cancelled payment ${s.cancels === 1 ? 'request' : 'requests'} Razorpay hasn't closed: the member could still pay.` : '',
        s.unchecked ? `${s.unchecked} open payment ${s.unchecked === 1 ? 'request' : 'requests'} Razorpay couldn't be asked about tonight.` : '',
      ].filter(Boolean);
      const written = await notifyNew(
        holders.map((uid) => ({
          uid,
          notice: {
            orgId: s.orgId,
            kind: 'payments.stuck',
            title: `Payments at ${(branch.get('name') as string | undefined) ?? 'your branch'} need a look`,
            body: `${lines.join(' ')} Open Payments & refunds and use Check status.`,
            link: LINKS.payments,
            key: `payments.stuck:${s.branchId}:${today}`,
          },
        })),
      );
      if (written) told += 1;
      logger.warn('payments.nightly: stuck for over a day', { orgId: s.orgId, branchId: s.branchId, refunds: s.refunds, cancels: s.cancels, unchecked: s.unchecked, told: written });
    } catch (e) {
      logger.error('payments.nightly: could not alert a branch', { orgId: s.orgId, branchId: s.branchId, error: describe(e) });
    }
  }
  return told;
}

/** 02:10 India time, every night. Bound to the sealing key: it opens each branch's Razorpay key (core/secrets.ts). */
export const nightlyCheck = onSchedule({ schedule: 'every day 02:10', region: REGION, timeZone: 'Asia/Kolkata', ...JOB_OPTIONS, secrets: [SEALING_KEY] }, async () => {
  await checkPayments();
});
