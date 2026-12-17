import { FieldValue, type QueryDocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { AppError } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { RetryLater, transientStatus } from '../core/retry.js';
import { paymentRequestMachine } from '../machines/billing.js';
import { loadCredentials, RazorpayError, rzp } from './razorpay.js';

/**
 * Razorpay payment requests (links and QR codes) stored at
 * orgs/{o}/paymentRequests/{razorpayId}: OPEN → PAID / CANCELLED.
 */
export const requestRef = (orgId: string, gatewayId: string) => db.doc(`orgs/${orgId}/paymentRequests/${gatewayId}`);

/** Read phase: the OPEN requests of some subscriptions. */
export async function readOpenRequests(tx: Transaction, orgId: string, subscriptionIds: string[]): Promise<QueryDocumentSnapshot[]> {
  if (!subscriptionIds.length) return [];
  const snaps = await Promise.all(
    subscriptionIds.map((s) => tx.get(db.collection(`orgs/${orgId}/paymentRequests`).where('subscriptionId', '==', s).where('status', '==', 'OPEN'))),
  );
  return snaps.flatMap((s) => s.docs);
}

/**
 * Write phase: marks requests CANCELLED (the subscription they pay for is
 * gone). A payment that still arrives for one is recorded for finance, never
 * applied. Cancel them at Razorpay after the commit with `cancelAtGateway`.
 */
export function markRequestsCancelled(tx: Transaction, requests: QueryDocumentSnapshot[], by: string, reason: string) {
  for (const r of requests) {
    tx.update(r.ref, { status: paymentRequestMachine.assert(r.get('status'), 'CANCELLED'), cancelledBy: by, cancelReason: reason, cancelledAt: FieldValue.serverTimestamp() });
  }
}

/** Razorpay's answer when a link or QR code is already closed: nothing left to cancel. */
export const alreadyClosed = (e: unknown) =>
  e instanceof RazorpayError && e.status >= 400 && e.status < 500 && /already|cancell?ed|closed|expired/i.test(e.message) && !/paid/i.test(e.message);

/** Cancels a link / closes a QR code at Razorpay ("already cancelled" counts as done). */
export async function closeAtRazorpay(creds: Awaited<ReturnType<typeof loadCredentials>>, channel: string, gatewayId: string) {
  try {
    if (channel === 'QR') await rzp(creds, 'POST', `/payments/qr_codes/${gatewayId}/close`);
    else await rzp(creds, 'POST', `/payment_links/${gatewayId}/cancel`);
  } catch (e) {
    if (!alreadyClosed(e)) throw e;
  }
}

/**
 * Post-commit: cancels requests (already marked CANCELLED) at Razorpay so the
 * member can no longer pay them. Resolves to the ones that may still go
 * through if tried again (Razorpay didn't answer, or answered with a server
 * error); a command's `after` step leaves those to the after-step sweep
 * (`afterCancel`), and the nightly payment check tries them too
 * (billing/nightly.ts). Each failure is saved on the request
 * (`gatewayCancelError`, `gatewayCancelFailedAt`) until a later try succeeds;
 * a payment that still arrives for one needs finance's attention.
 */
export async function cancelAtGateway(orgId: string, requestIds: string[]): Promise<{ retry: string[] }> {
  const retry: string[] = [];
  for (const id of requestIds) {
    const ref = requestRef(orgId, id);
    try {
      const r = await ref.get();
      if (!r.exists) continue;
      const creds = await loadCredentials(null, orgId, r.get('branchId') as string, { requireEnabled: false });
      await closeAtRazorpay(creds, r.get('channel') as string, id);
      await ref.update({ gatewayCancelledAt: FieldValue.serverTimestamp(), gatewayCancelError: null, gatewayCancelFailedAt: FieldValue.delete() });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // A refusal (a 4xx other than a timeout or "too many requests", or no Razorpay set up) won't change by asking again.
      const passing = (e instanceof RazorpayError && transientStatus(e.status)) || !(e instanceof RazorpayError || e instanceof AppError);
      if (passing) retry.push(id);
      logger.warn('payment request: could not cancel at Razorpay', { orgId, gatewayId: id, error: message, retry: passing });
      await ref.update({ gatewayCancelError: message, gatewayCancelFailedAt: FieldValue.serverTimestamp() }).catch(() => undefined);
    }
  }
  return { retry };
}

/**
 * A command's step after cancelling requests (subscriptions-cancelPending, me-cancelPending, payments-recordOffline,
 * members-setStatus): closes them at Razorpay. The call doesn't wait for one Razorpay didn't answer about: the
 * after-step sweep tries it again (closing a request twice is harmless).
 */
export async function afterCancel(r: { cancelledRequestIds?: string[] }, ctx: { orgId: string }) {
  const { retry } = await cancelAtGateway(ctx.orgId, r.cancelledRequestIds ?? []);
  if (retry.length) throw new RetryLater(`Razorpay didn't confirm closing ${retry.join(', ')}.`);
}
