import { FieldValue, type QueryDocumentSnapshot, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { REGION, db } from '../core/firebase.js';
import { holdersAt, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { SEALING_KEY } from '../core/secrets.js';
import { JOB_OPTIONS, sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { recheckCancelled, recheckRequest } from './online.js';
import { recheckRefund } from './refunds.js';
import { cancelAtGateway } from './requests.js';

/**
 * The nightly payment check (docs/PAYMENTS.md §Nightly check): the safety net for Razorpay's webhooks. A lost
 * webhook would leave a member who paid unpaid, and a refund PROCESSING, until someone pressed Check status; this
 * asks Razorpay itself, through the same code as that button, and applies what it says:
 * - open payment requests made more than 15 minutes ago, still valid or lapsed within the last day (a QR code lapses
 *   within 30 minutes, so last night's are still asked about);
 * - Razorpay refunds still PROCESSING or PENDING;
 * - requests cancelled here that Razorpay didn't close: one the member paid after all is recorded for finance (as any
 *   payment for a cancelled request), one Razorpay still holds open is closed again, one it has closed or let lapse
 *   needs nothing more.
 * Every change is recorded as the console's check records it (activations, settlements, audit entries), as by
 * `razorpay:nightly`. What is still stuck more than a day later is told, in the app, to those who refund payments
 * at the branch, with what to do about it: refunds Razorpay never confirmed (Check status on Payments & refunds),
 * and payment requests, named, that Razorpay still holds open after they were cancelled or couldn't be asked about
 * (both are dealt with in the Razorpay Dashboard). At most one notice of each a day per branch.
 */

const DAY_MS = 86_400_000;
/** Newer than this is left to the webhook and the console (Razorpay answers within seconds). */
const SETTLE_MS = 15 * 60_000;
const SYSTEM = { actorUid: 'razorpay:nightly', actorEmail: null };
/** Requests named in one notice; the rest are counted. */
const NAMED = 3;

const orgOf = (doc: QueryDocumentSnapshot) => doc.ref.parent.parent!.id;
const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : 0);
const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A payment request still stuck after a day: `open`, cancelled here while Razorpay still takes payment on it; or
 * `unchecked`, Razorpay couldn't be asked about it tonight (`error` is what went wrong).
 */
interface StuckRequest {
  orgId: string;
  branchId: string;
  gatewayId: string;
  memberId: string;
  memberName: string;
  memberCode: string;
  problem: 'open' | 'unchecked';
  error?: string;
}

const stuckRequest = (doc: QueryDocumentSnapshot, problem: StuckRequest['problem'], error?: string): StuckRequest => ({
  orgId: orgOf(doc),
  branchId: doc.get('branchId') as string,
  gatewayId: doc.id,
  memberId: doc.get('memberId') as string,
  memberName: (doc.get('memberName') as string | undefined) ?? '',
  memberCode: (doc.get('memberCode') as string | undefined) ?? '',
  problem,
  ...(error ? { error: error.slice(0, 200) } : {}),
});

export async function checkPayments(now = Date.now()) {
  const counts = {
    requestsChecked: 0,
    paid: 0,
    refundsChecked: 0,
    refundsChanged: 0,
    cancelsChecked: 0,
    cancelledPaid: 0,
    cancelsRetried: 0,
    cancelsClosed: 0,
    alerts: 0,
  };
  const stuck: StuckRequest[] = [];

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
        if (millis(doc.get('createdAt')) <= now - DAY_MS) stuck.push(stuckRequest(doc, 'unchecked', describe(e)));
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

  // 3. Requests cancelled here that Razorpay didn't close (gatewayCancelFailedAt). Razorpay refuses to cancel one
  //    that was paid, so it is asked first whether the member paid; closing one twice is harmless.
  await sweep(
    'payments.nightlyCancels',
    db.collectionGroup('paymentRequests').where('gatewayCancelFailedAt', '<=', Timestamp.fromMillis(now - SETTLE_MS)),
    async (doc) => {
      const orgId = orgOf(doc);
      if (doc.get('status') !== 'CANCELLED') {
        // Paid after all (its payment is recorded): there is nothing left to close.
        await doc.ref.update({ gatewayCancelFailedAt: FieldValue.delete() });
        return false;
      }
      counts.cancelsChecked += 1;
      const overADay = millis(doc.get('cancelledAt')) <= now - DAY_MS;
      let state: Awaited<ReturnType<typeof recheckCancelled>>;
      try {
        state = await recheckCancelled(orgId, doc);
      } catch (e) {
        if (millis(doc.get('expiresAt')) <= now - DAY_MS) {
          // Lapsed more than a day ago and Razorpay still can't be asked about it: no longer tried (logged).
          await doc.ref.update({ gatewayCancelFailedAt: FieldValue.delete() });
          logger.warn('payments.nightly: gave up on a cancelled request Razorpay could not be asked about', { orgId, gatewayId: doc.id, error: describe(e) });
          return false;
        }
        if (overADay) stuck.push(stuckRequest(doc, 'unchecked', describe(e)));
        throw e;
      }
      if (state.settled) {
        counts.cancelledPaid += 1;
        logger.warn('payments.nightly: a cancelled request had been paid; recorded for finance', { orgId, gatewayId: doc.id, ...state.settled });
        return true;
      }
      if (!state.open) {
        // Closed at Razorpay after all, or lapsed: it takes no payment any more.
        await doc.ref.update({ gatewayCancelError: null, gatewayCancelFailedAt: FieldValue.delete() });
        counts.cancelsClosed += 1;
        return true;
      }
      counts.cancelsRetried += 1;
      await cancelAtGateway(orgId, [doc.id]);
      const closed = (await doc.ref.get()).get('gatewayCancelFailedAt') === undefined;
      if (closed) counts.cancelsClosed += 1;
      else if (overADay) stuck.push(stuckRequest(doc, 'open'));
      return closed;
    },
    { concurrency: 4 },
  );

  counts.alerts = await alertStuck(now, stuck);
  logger.info('payments.nightly: done', { job: 'payments.nightly', ...counts });
  return counts;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** An error message ending as a sentence does, to go in the middle of a notice. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** "Asha Rao (M0001), plink_1; …", the first NAMED of them, and how many more. */
function named(list: StuckRequest[]) {
  const shown = list.slice(0, NAMED).map((r) => `${[r.memberName, r.memberCode && `(${r.memberCode})`].filter(Boolean).join(' ')}, ${r.gatewayId}`);
  return `${shown.join('; ')}${list.length > NAMED ? ` and ${list.length - NAMED} more` : ''}`;
}

/** The notice about a branch's stuck payment requests: who they are for, and what to do in the Razorpay Dashboard. */
function requestsNotice(list: StuckRequest[]): Pick<Notice, 'body' | 'link'> {
  const open = list.filter((r) => r.problem === 'open');
  const unchecked = list.filter((r) => r.problem === 'unchecked');
  const them = (l: unknown[]) => (l.length === 1 ? 'it' : 'them');
  const lines = [
    open.length
      ? `Razorpay still takes payment on ${plural(open.length, 'cancelled payment request', 'cancelled payment requests')}, so ${open.length === 1 ? 'it' : 'they'} could still be paid: ${named(open)}. Cancel ${them(open)} in the Razorpay Dashboard (Payment Links, or QR Codes).`
      : '',
    unchecked.length
      ? `Razorpay couldn't be asked about ${plural(unchecked.length, 'payment request', 'payment requests')}: ${named(unchecked)}. What went wrong: ${sentence(unchecked[0].error ?? '')} Look ${them(unchecked)} up in the Razorpay Dashboard to see whether the member paid, and check the branch's Razorpay settings.`
      : '',
  ].filter(Boolean);
  // One member: their page, where the subscription and its payments are. Several: the notice names them.
  const members = new Set(list.map((r) => r.memberId));
  return { body: lines.join(' '), link: members.size === 1 ? `${LINKS.members}/${list[0].memberId}` : undefined };
}

/**
 * Tells those who refund payments at each branch what is still stuck more than a day later: one notice about
 * refunds (they are checked on Payments & refunds) and one about payment requests (they are dealt with in the
 * Razorpay Dashboard), each at most once a day per branch. Resolves to the number of notices sent (by branch and
 * kind, not by person).
 */
async function alertStuck(now: number, requests: StuckRequest[]): Promise<number> {
  const day = now - DAY_MS;
  const branches = new Map<string, { orgId: string; branchId: string; refunds: number; requests: StuckRequest[] }>();
  const at = (orgId: string, branchId: string) => {
    const key = `${orgId}/${branchId}`;
    if (!branches.has(key)) branches.set(key, { orgId, branchId, refunds: 0, requests: [] });
    return branches.get(key)!;
  };
  const refunds = await db.collectionGroup('payments').where('purpose', '==', 'REFUND').where('status', '==', 'PROCESSING').get();
  for (const r of refunds.docs) if (r.get('method') === 'RAZORPAY' && millis(r.get('at')) <= day) at(orgOf(r), r.get('branchId') as string).refunds += 1;
  for (const r of requests) at(r.orgId, r.branchId).requests.push(r);

  const today = dateKeyIST(new Date(now));
  let told = 0;
  for (const s of branches.values()) {
    try {
      const [holders, branch] = await Promise.all([holdersAt(s.orgId, s.branchId, 'payments.refund'), db.doc(`orgs/${s.orgId}/branches/${s.branchId}`).get()]);
      const name = (branch.get('name') as string | undefined) ?? 'your branch';
      const notices: (Notice & { what: string })[] = [];
      if (s.refunds) {
        notices.push({
          what: 'refunds',
          orgId: s.orgId,
          kind: 'payments.stuck',
          title: `Refunds at ${name} need a look`,
          body: `${plural(s.refunds, "refund Razorpay hasn't", "refunds Razorpay hasn't")} confirmed for over a day. Open Payments & refunds and use Check status on ${s.refunds === 1 ? 'it' : 'each'}.`,
          link: LINKS.payments,
          key: `payments.stuck:refunds:${s.branchId}:${today}`,
          branchId: s.branchId,
        });
      }
      if (s.requests.length) {
        notices.push({
          what: 'requests',
          orgId: s.orgId,
          kind: 'payments.stuck',
          title: `Payment requests at ${name} need a look`,
          ...requestsNotice(s.requests),
          key: `payments.stuck:requests:${s.branchId}:${today}`,
          branchId: s.branchId,
        });
      }
      for (const { what, ...notice } of notices) {
        const written = await notifyNew(holders.map((uid) => ({ uid, notice })));
        if (written) told += 1;
        logger.warn('payments.nightly: stuck for over a day', {
          orgId: s.orgId, branchId: s.branchId, what, refunds: s.refunds, requests: s.requests.map((r) => `${r.gatewayId}:${r.problem}`), told: written,
        });
      }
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
