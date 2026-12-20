import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type CallContext, command, query, requestIdSchema } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { gatewayApplier } from '../core/gateways.js';
import { db } from '../core/firebase.js';
import { primeNotifySettings } from '../core/notifySettings.js';
import { id } from '../core/schemas.js';
import { inspectSecret, readSecret, sealSecret } from '../core/secrets.js';
import { readTaxTerms } from '../invoices/model.js';
import { paymentRequestMachine } from '../machines/billing.js';
import { discountHold, memberDiscountOf } from './discounts.js';
import { afterReceipts, paperMember } from './receipts.js';
import { handleRefundEvent } from './refunds.js';
import { cancelAtGateway, closeAtRazorpay, markRequestsCancelled, readOpenRequests, requestRef } from './requests.js';
import { readSettlement, settlementProblem, taxProblem, writeSettlement } from './subscriptions.js';
import { upgradeProblem } from './upgrade.js';
import { queueWhatsApp, rupeesText } from '../messaging/whatsapp.js';
import {
  gatewayError,
  KEY_ID,
  loadCredentials,
  modeOf,
  type PaymentLink,
  type Payment,
  privateRef,
  type QrCode,
  rzp,
  verifySignature,
} from './razorpay.js';

const LINK_DAYS = 7;
const QR_MINUTES = 30;
/** How long a claim to make a payment request for a subscription lasts if its call dies before finishing. */
const LOCK_MS = 120_000;

export type Channel = 'LINK' | 'QR' | 'QR_LINK';

// ------------------------------------------------------------------ branch settings

/**
 * Saves a branch's Razorpay settings. Secrets are write-only: leave them blank
 * to keep the saved ones. The audit log records what changed, never a secret.
 */
export const setGateway = command(
  'branches-setPaymentGateway',
  z.strictObject({
    orgId: id,
    branchId: id,
    enabled: z.boolean(),
    keyId: z.string().trim().regex(KEY_ID, 'must look like rzp_test_… or rzp_live_…'),
    keySecret: z.string().trim().max(100).default(''),
    webhookSecret: z.string().trim().max(100).default(''),
    notifySms: z.boolean().default(true),
    notifyEmail: z.boolean().default(true),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('branches.manage', input.orgId, input.branchId, tx);
    const branchRef = db.doc(`orgs/${input.orgId}/branches/${input.branchId}`);
    const secretRef = privateRef(input.orgId, input.branchId);
    const [branch, secret] = await Promise.all([tx.get(branchRef), tx.get(secretRef)]);
    if (!branch.exists || branch.get('status') !== 'ACTIVE') throw errors.notFound('Branch');
    const before = branch.get('payments.razorpay') ?? null;
    const keyChanged = before?.keyId !== input.keyId;
    // Left blank: the saved one is kept. One that no longer opens (sealed with another key, or copied from elsewhere)
    // has to be entered again; a webhook secret is not dropped quietly, since payments are confirmed through it.
    const savedKey = input.keySecret || keyChanged ? null : inspectSecret(secret, 'keySecret');
    const savedHook = input.webhookSecret ? null : inspectSecret(secret, 'webhookSecret');
    const unreadable = [savedKey?.unopenable ? 'key secret' : null, savedHook?.unopenable ? 'webhook secret' : null].filter((f) => f !== null);
    if (unreadable.length) throw errors.invalid(`The saved ${unreadable.join(' and ')} can't be read any more. Enter ${unreadable.length > 1 ? 'them' : 'it'} again.`);
    const keySecret = input.keySecret || (savedKey?.value ?? '');
    if (!keySecret) throw errors.invalid(keyChanged ? 'Enter the key secret for this key ID.' : 'Enter the key secret.');
    const webhookSecret = input.webhookSecret || (savedHook?.value ?? '');

    const settings = {
      enabled: input.enabled,
      keyId: input.keyId,
      mode: modeOf(input.keyId),
      notifySms: input.notifySms,
      notifyEmail: input.notifyEmail,
      hasWebhookSecret: !!webhookSecret,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    };
    tx.update(branchRef, { 'payments.razorpay': settings, updatedAt: FieldValue.serverTimestamp() });
    // Sealed on every save, so a secret kept from before sealing (plaintext) is sealed now too.
    tx.set(secretRef, {
      keySecret: sealSecret(keySecret, secretRef, 'keySecret'),
      webhookSecret: webhookSecret ? sealSecret(webhookSecret, secretRef, 'webhookSecret') : null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    const { updatedAt: _u, updatedBy: _b, ...shown } = settings;
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'branch.paymentGateway',
      entityType: 'branch',
      entityId: input.branchId,
      branchId: input.branchId,
      before: before ? { enabled: before.enabled, keyId: before.keyId, notifySms: before.notifySms, notifyEmail: before.notifyEmail } : null,
      after: { ...shown, keySecretChanged: !!input.keySecret, webhookSecretChanged: !!input.webhookSecret },
    });
    return { branchId: input.branchId, mode: settings.mode };
  },
);

/** Checks the saved key against Razorpay (lists one payment link). */
export const testGateway = query('branches-testPaymentGateway', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('branches.manage', input.orgId, input.branchId);
  const creds = await loadCredentials(null, input.orgId, input.branchId, { requireEnabled: false });
  try {
    await rzp(creds, 'GET', '/payment_links?count=1');
  } catch (e) {
    gatewayError(e);
  }
  return { ok: true, mode: creds.settings.mode };
});

// ------------------------------------------------------------------ collecting a payment

/**
 * Asks Razorpay for a payment link (sent to the member's mobile and email) or
 * a single-use UPI QR code for a subscription waiting for payment. If the
 * Razorpay account can't make UPI QR codes, a payment link is shown as a QR
 * code instead (channel QR_LINK). An open request for the same subscription
 * and channel is reused rather than duplicated.
 */
export const createRequestSchema = z.strictObject({ orgId: id, subscriptionId: id, channel: z.enum(['LINK', 'QR']), requestId: requestIdSchema });

/**
 * Shared by staff (payments-createRequest) and members paying for their own
 * subscription (me-pay). `notify` sends the link by SMS/email; a member paying
 * in the app opens it directly instead.
 */
export async function requestOnlinePayment(
  { actor, input }: CallContext<z.infer<typeof createRequestSchema>>,
  authorize: (subscription: FirebaseFirestore.DocumentSnapshot) => Promise<void>,
  notify: boolean,
) {
    const col = db.collection(`orgs/${input.orgId}/paymentRequests`);
    const subRef = db.doc(`orgs/${input.orgId}/subscriptions/${input.subscriptionId}`);
    // A repeated call returns the request it made, but only once the caller is allowed to act on this subscription:
    // a requestId alone must never show a payment request (its link, its amount) to anyone else.
    const [current, replay] = await Promise.all([subRef.get(), col.where('requestId', '==', input.requestId).limit(1).get()]);
    if (!current.exists) throw errors.notFound('Subscription');
    await authorize(current);
    actor.assertDecided();
    if (!replay.empty) {
      if (replay.docs[0].get('subscriptionId') !== input.subscriptionId) {
        throw errors.requestIdReused();
      }
      return describe(replay.docs[0]);
    }

    // Read and claim: only one call at a time may ask Razorpay for this subscription and channel
    // (two at once would make two payment links). The lock lapses by itself if this call dies.
    const lockRef = db.doc(`orgs/${input.orgId}/paymentRequestLocks/${input.subscriptionId}_${input.channel}`);
    const claimed = await db.runTransaction(async (tx) => {
      const sub = await tx.get(subRef);
      if (!sub.exists) throw errors.notFound('Subscription');
      await authorize(sub);
      if (sub.get('status') !== 'PENDING_PAYMENT') throw errors.conflict('NOT_PENDING', 'This subscription is not waiting for payment (it may already be paid).');
      // A discount above the limit is approved by a second person before the payment can be taken (billing/discounts.ts).
      const held = discountHold(memberDiscountOf(sub.get('memberDiscount')));
      if (held) throw errors.conflict('DISCOUNT_NEEDS_APPROVAL', held);
      // GST added on top at the sale is charged only with its tax invoice (subscriptions.ts `taxProblem`).
      if (((sub.get('amountDue.taxMinor') as number | undefined) ?? 0) > 0 && !(await readTaxTerms(tx, input.orgId, sub.get('branchId') as string))) {
        throw errors.conflict('GST_TERMS_CHANGED');
      }
      const [open, lock] = await Promise.all([tx.get(col.where('subscriptionId', '==', input.subscriptionId).where('status', '==', 'OPEN')), tx.get(lockRef)]);
      const reusable = open.docs.find((d) => (input.channel === 'LINK' ? d.get('channel') === 'LINK' : d.get('channel') !== 'LINK') && (d.get('expiresAt') as Timestamp).toMillis() > Date.now() + 60_000);
      if (reusable) return { reusable, sub };
      if (lock.exists && (lock.get('expiresAt') as Timestamp).toMillis() > Date.now()) {
        throw errors.conflict('REQUEST_IN_PROGRESS', 'A payment request for this subscription is being made right now. Try again in a moment.');
      }
      tx.set(lockRef, { requestId: input.requestId, createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + LOCK_MS) });
      return { reusable: null, sub };
    });
    if (claimed.reusable) return describe(claimed.reusable);
    try {
      return await makeRequest({ actor, input }, claimed.sub, lockRef, notify);
    } catch (e) {
      // Release the claim (if it is still ours) so the next try doesn't wait for it to lapse.
      await db.runTransaction(async (tx) => {
        const lock = await tx.get(lockRef);
        if (lock.get('requestId') === input.requestId) tx.delete(lockRef);
      }).catch(() => undefined);
      throw e;
    }
}

/** Asks Razorpay for the link / QR code, then records it (the caller holds the subscription's claim). */
async function makeRequest(
  { actor, input }: Pick<CallContext<z.infer<typeof createRequestSchema>>, 'actor' | 'input'>,
  sub: FirebaseFirestore.DocumentSnapshot,
  lockRef: FirebaseFirestore.DocumentReference,
  notify: boolean,
) {
    const branchId = sub.get('branchId') as string;
    // An upgrade's price holds only until its quote lapses; its link closes then too.
    const lapses = sub.get('kind') === 'UPGRADE' ? (sub.get('upgrade.validUntil') as Timestamp).toMillis() : Infinity;
    if (lapses < Date.now() + 20 * 60_000) {
      throw errors.conflict('UPGRADE_STALE', 'This upgrade price has lapsed. Cancel it and take a fresh quote (the credit for the days left has changed).');
    }
    const until = (ms: number) => new Date(Math.min(Date.now() + ms, lapses));
    const creds = await loadCredentials(null, input.orgId, branchId);
    const member = await db.doc(`orgs/${input.orgId}/members/${sub.get('memberId')}`).get();
    const amount = sub.get('amountDue.totalMinor') as number;
    if (amount < 100) throw errors.invalid('Online payments need an amount of at least ₹1.');
    const notes = { orgId: input.orgId, branchId, subscriptionId: input.subscriptionId, memberId: member.id };
    const description = `${sub.get('planSnapshot.name')} · ${member.get('code')}`.slice(0, 250);
    const phone = (member.get('phone') as string | null) ?? null;
    const email = (member.get('email') as string | null) || null;

    let channel: Channel = input.channel;
    let gatewayId: string;
    let url: string | null = null;
    let qrImageUrl: string | null = null;
    let expiresAt: Date;
    let sentTo = { sms: null as string | null, email: null as string | null };
    const makeLink = async (notify: boolean) => {
      if (notify && !phone && !email) throw errors.invalid('Add a mobile number or email to the member to send a payment link.');
      const sms = notify && creds.settings.notifySms && !!phone;
      const mail = notify && creds.settings.notifyEmail && !!email;
      const expire = until(LINK_DAYS * 86_400_000);
      const link = await rzp<PaymentLink>(creds, 'POST', '/payment_links', {
        amount,
        currency: 'INR',
        accept_partial: false,
        description,
        reference_id: `${input.subscriptionId.slice(0, 24)}-${Date.now().toString(36)}`,
        customer: { name: member.get('fullName'), ...(phone ? { contact: phone } : {}), ...(email ? { email } : {}) },
        notify: { sms, email: mail },
        reminder_enable: notify,
        expire_by: Math.floor(expire.getTime() / 1000),
        notes,
      });
      sentTo = { sms: sms ? phone : null, email: mail ? email : null };
      return { link, expire };
    };

    try {
      if (input.channel === 'LINK') {
        const { link, expire } = await makeLink(notify);
        gatewayId = link.id;
        url = link.short_url;
        expiresAt = expire;
      } else {
        const close = until(QR_MINUTES * 60_000);
        try {
          const qr = await rzp<QrCode>(creds, 'POST', '/payments/qr_codes', {
            type: 'upi_qr',
            name: String(creds.branch.get('name') ?? 'Stories').slice(0, 40),
            usage: 'single_use',
            fixed_amount: true,
            payment_amount: amount,
            description,
            close_by: Math.floor(close.getTime() / 1000),
            notes,
          });
          gatewayId = qr.id;
          qrImageUrl = qr.image_url;
          expiresAt = close;
        } catch (e) {
          // Accounts without the QR Codes product: show a payment link as a QR code (it opens any UPI app).
          logger.warn('payments-createRequest: UPI QR unavailable, using a payment link QR', e instanceof Error ? e.message : e);
          const { link, expire } = await makeLink(false);
          channel = 'QR_LINK';
          gatewayId = link.id;
          url = link.short_url;
          expiresAt = expire;
        }
      }
    } catch (e) {
      gatewayError(e);
    }

    const ref = requestRef(input.orgId, gatewayId!);
    // Record it, unless the subscription was cancelled or paid meanwhile: then the new link is cancelled at once.
    const stillPending = await db.runTransaction(async (tx) => {
      const [now, lock] = await Promise.all([tx.get(sub.ref), tx.get(lockRef)]);
      const pending = now.get('status') === 'PENDING_PAYMENT';
      if (lock.get('requestId') === input.requestId) tx.delete(lockRef);
      tx.create(ref, {
        gateway: 'razorpay',
        mode: creds.settings.mode,
        channel,
        gatewayId: gatewayId!,
        url,
        qrImageUrl,
        subscriptionId: input.subscriptionId,
        memberId: member.id,
        memberCode: member.get('code'),
        memberName: member.get('fullName'),
        branchId,
        amountMinor: amount,
        status: paymentRequestMachine.start(pending ? 'OPEN' : 'CANCELLED'),
        ...(pending ? {} : { cancelReason: 'The subscription was no longer waiting for payment', cancelledAt: FieldValue.serverTimestamp() }),
        sentTo,
        requestId: input.requestId,
        createdBy: actor.uid,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: Timestamp.fromDate(expiresAt!),
      });
      // Staff sending a link: it also goes on WhatsApp when the branch sends payment links there.
      if (pending && notify && channel === 'LINK' && url) {
        queueWhatsApp(tx, { orgId: input.orgId, branchId, event: 'payment_link', memberId: member.id, vars: { amount: rupeesText(amount), payment_link: url }, ref: { subscriptionId: input.subscriptionId } });
      }
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId: input.requestId }, input.orgId, {
        action: 'payment.requestOnline', entityType: 'subscription', entityId: input.subscriptionId, branchId, memberId: member.id,
        after: { channel, gatewayId: gatewayId!, amountMinor: amount, sentTo, ...(pending ? {} : { cancelled: true }) },
      });
      return pending;
    });
    if (!stillPending) {
      await cancelAtGateway(input.orgId, [gatewayId!]);
      throw errors.conflict('NOT_PENDING', 'This subscription is not waiting for payment any more (it was paid or cancelled just now).');
    }
    return describe(await ref.get());
}

export const createRequest = query('payments-createRequest', createRequestSchema, (ctx) =>
  requestOnlinePayment(ctx, (sub) => ctx.actor.require('payments.recordOffline', ctx.input.orgId, sub.get('branchId')), true),
);

function describe(d: FirebaseFirestore.DocumentSnapshot) {
  return {
    requestId: d.id,
    channel: d.get('channel') as Channel,
    url: d.get('url') as string | null,
    qrImageUrl: d.get('qrImageUrl') as string | null,
    amountMinor: d.get('amountMinor') as number,
    status: d.get('status') as string,
    sentTo: d.get('sentTo') as { sms: string | null; email: string | null },
    expiresAt: (d.get('expiresAt') as Timestamp).toDate().toISOString(),
    mode: d.get('mode') as string,
  };
}

// ------------------------------------------------------------------ settling

export interface GatewayPayment {
  paymentId: string;
  amountMinor: number;
  method: string | null;
}

/**
 * Applies a captured Razorpay payment to its request (webhook or status
 * check; safe to run more than once). Activates the subscription exactly
 * like a counter payment. Money that can't be applied — the subscription was
 * cancelled or already paid, or the amount differs — is still recorded and
 * flagged for finance to refund or apply by hand. `branchId` is the branch
 * whose webhook secret verified the call: a request of another branch is
 * refused (one branch's secret must not settle another branch's payments).
 */
export async function applyGatewayPayment(orgId: string, gatewayId: string, paid: GatewayPayment, source: 'webhook' | 'check' | 'nightly', branchId?: string) {
  // The payment's messages (its receipt, a renewal's new term) are queued in the transaction by the organization's
  // notification settings. This runs outside a command (Razorpay's webhook, a member's or the nightly check), so it
  // reads them first itself, as the command pipeline would.
  await primeNotifySettings(orgId);
  const result: { applied: boolean; reason?: string; problem?: string; paymentId?: string; cancelledRequestIds?: string[] } = await db.runTransaction(async (tx) => {
    const ref = requestRef(orgId, gatewayId);
    const req = await tx.get(ref);
    if (!req.exists) return { applied: false, reason: 'UNKNOWN_REQUEST' };
    if (source === 'webhook' && req.get('branchId') !== branchId) {
      logger.warn('razorpayWebhook: payment request of another branch', { orgId, branchId, gatewayId, requestBranchId: req.get('branchId') });
      return { applied: false, reason: 'WRONG_BRANCH' };
    }
    if (req.get('status') === 'PAID') return { applied: false, reason: 'ALREADY_PAID' };
    const s = await readSettlement(tx, orgId, req.get('subscriptionId'));
    const system = { uid: `razorpay:${source}`, email: null };
    const channel = req.get('channel') as Channel;
    const method = channel === 'LINK' ? 'ONLINE_LINK' : 'ONLINE_UPI_QR';
    const problem =
      req.get('status') !== 'OPEN'
        ? 'The payment request had been cancelled.'
        : s.status !== 'PENDING_PAYMENT'
          ? 'The subscription was no longer waiting for payment.'
          : paid.amountMinor !== s.due.totalMinor
            ? `Paid ₹${(paid.amountMinor / 100).toFixed(2)} but ₹${(s.due.totalMinor / 100).toFixed(2)} was due.`
            : (settlementProblem(s) ?? upgradeProblem(s.subSnap, s.term?.snap.id ?? null, null) ?? discountHold(s.memberDiscount) ?? taxProblem(s));

    if (problem) {
      const payRef = db.collection(`orgs/${orgId}/payments`).doc();
      // The money was received, so it has a receipt (numbered now, from the branch's series) that says it isn't applied
      // yet; no tax invoice, since nothing was supplied for it (docs/INVOICES.md §2). Not emailed: finance applies or
      // refunds it, and the member hears then.
      const papers = s.papers.issue({
        paymentId: payRef.id,
        member: paperMember(s.memberId, s.memberSnap.data()),
        receipt: { items: [{ label: `Payment towards the ${s.planName} plan`, amountMinor: paid.amountMinor }], notes: [], depositHeldMinor: null, unapplied: true },
        charges: [],
        email: null,
      });
      tx.create(payRef, {
        memberId: s.memberId, memberCode: s.member.code, branchId: s.branchId, subscriptionId: s.subscriptionId, purpose: 'SUBSCRIPTION',
        direction: 'IN', lines: [{ type: 'UNAPPLIED', amountMinor: paid.amountMinor }], amountMinor: paid.amountMinor, currency: 'INR',
        method, reference: paid.paymentId, gateway: { provider: 'razorpay', requestId: gatewayId, paymentId: paid.paymentId, channel },
        status: 'NEEDS_ATTENTION', note: problem, recordedBy: system.uid, at: FieldValue.serverTimestamp(),
        ...papers,
      });
      // Paid after all: there is nothing left for the nightly check to close (gatewayCancelFailedAt).
      tx.update(ref, {
        status: paymentRequestMachine.assert(req.get('status'), 'PAID'), paidAt: FieldValue.serverTimestamp(), paymentId: payRef.id, gatewayPaymentId: paid.paymentId, needsAttention: problem, gatewayCancelFailedAt: FieldValue.delete(),
      });
      recordAudit(tx, { actorUid: system.uid, actorEmail: null }, orgId, {
        action: 'payment.onlineUnapplied', entityType: 'subscription', entityId: s.subscriptionId, branchId: s.branchId, memberId: s.memberId,
        after: { gatewayPaymentId: paid.paymentId, amountMinor: paid.amountMinor, problem, receiptNumber: papers.receipt.number },
      });
      return { applied: false, reason: 'NEEDS_ATTENTION', problem };
    }
    // The subscription's other open link or QR code would take a second payment.
    const others = (await readOpenRequests(tx, orgId, [s.subscriptionId])).filter((d) => d.id !== gatewayId);
    const r = writeSettlement(tx, s, {
      method,
      reference: paid.paymentId,
      gateway: { provider: 'razorpay', requestId: gatewayId, paymentId: paid.paymentId, channel },
    }, system, undefined);
    tx.update(ref, {
      status: paymentRequestMachine.assert(req.get('status'), 'PAID'), paidAt: FieldValue.serverTimestamp(), paymentId: r.paymentId,
      gatewayPaymentId: paid.paymentId, paidWith: paid.method, gatewayCancelFailedAt: FieldValue.delete(),
    });
    markRequestsCancelled(tx, others, system.uid, 'Paid through another request');
    return { applied: true, paymentId: r.paymentId, cancelledRequestIds: others.map((d) => d.id) };
  });
  if (result.cancelledRequestIds?.length) await cancelAtGateway(orgId, result.cancelledRequestIds);
  // The receipt's email with its PDF (a failure is left for the hourly billing job).
  if (result.applied) await afterReceipts(orgId, [result.paymentId]);
  const { cancelledRequestIds: _c, ...shown } = result;
  return shown;
}

/** The captured payment on a payment link Razorpay has marked paid (null if none). */
function linkPayment(link: PaymentLink): GatewayPayment | null {
  const p = link.status === 'paid' ? link.payments?.find((i) => i.status === 'captured') : undefined;
  return p ? { paymentId: p.payment_id, amountMinor: p.amount, method: p.method ?? null } : null;
}

/** Captured payment for a request, straight from Razorpay (null if not paid yet). */
async function fetchPaid(creds: Awaited<ReturnType<typeof loadCredentials>>, channel: Channel, gatewayId: string): Promise<GatewayPayment | null> {
  if (channel === 'QR') {
    const list = await rzp<{ items: Payment[] }>(creds, 'GET', `/payments/qr_codes/${gatewayId}/payments`);
    const p = list.items.find((i) => i.status === 'captured');
    return p ? { paymentId: p.id, amountMinor: p.amount, method: p.method ?? null } : null;
  }
  return linkPayment(await rzp<PaymentLink>(creds, 'GET', `/payment_links/${gatewayId}`));
}

/**
 * Asks Razorpay about every open request for a subscription and applies a
 * captured payment (for a member returning from the payment page before the
 * webhook arrives). Returns whether the subscription is now paid.
 */
export async function settleOpenRequests(orgId: string, subscriptionId: string): Promise<boolean> {
  const open = await db.collection(`orgs/${orgId}/paymentRequests`).where('subscriptionId', '==', subscriptionId).where('status', '==', 'OPEN').get();
  for (const req of open.docs) {
    const creds = await loadCredentials(null, orgId, req.get('branchId'), { requireEnabled: false });
    let paid: GatewayPayment | null = null;
    try {
      paid = await fetchPaid(creds, req.get('channel'), req.id);
    } catch (e) {
      gatewayError(e);
    }
    if (paid && (await applyGatewayPayment(orgId, req.id, paid, 'check')).applied) return true;
  }
  return (await db.doc(`orgs/${orgId}/subscriptions/${subscriptionId}`).get()).get('status') === 'ACTIVE';
}

/**
 * Asks Razorpay whether an open request has been paid and applies a captured payment (a status check from the
 * console, or the nightly check: billing/nightly.ts). Null when it isn't paid yet; Razorpay's errors are thrown as
 * they come (`RazorpayError`).
 */
export async function recheckRequest(orgId: string, req: FirebaseFirestore.DocumentSnapshot, source: 'check' | 'nightly') {
  const creds = await loadCredentials(null, orgId, req.get('branchId'), { requireEnabled: false });
  const paid = await fetchPaid(creds, req.get('channel'), req.id);
  return paid ? applyGatewayPayment(orgId, req.id, paid, source) : null;
}

/**
 * Asks Razorpay about a request cancelled here that it may not have closed (the nightly check: billing/nightly.ts).
 * A member may have paid it just as it was cancelled (Razorpay then refuses to cancel it), and the webhook may have
 * been lost: a captured payment is recorded as any payment for a cancelled request is, for finance's attention
 * (`settled`). `open` says whether Razorpay would still take a payment on it. Razorpay's errors are thrown as they
 * come (`RazorpayError`).
 */
export async function recheckCancelled(orgId: string, req: FirebaseFirestore.DocumentSnapshot) {
  const creds = await loadCredentials(null, orgId, req.get('branchId'), { requireEnabled: false });
  let paid: GatewayPayment | null;
  let open: boolean;
  if (req.get('channel') === 'QR') {
    paid = await fetchPaid(creds, 'QR', req.id);
    open = !paid && (await rzp<QrCode>(creds, 'GET', `/payments/qr_codes/${req.id}`)).status === 'active';
  } else {
    const link = await rzp<PaymentLink>(creds, 'GET', `/payment_links/${req.id}`);
    paid = linkPayment(link);
    open = link.status === 'created' || link.status === 'partially_paid';
  }
  return { open, settled: paid ? await applyGatewayPayment(orgId, req.id, paid, 'nightly') : null };
}

/** Asks Razorpay whether a request has been paid (for when the webhook isn't set up or is delayed). */
export const checkRequest = query('payments-checkRequest', z.strictObject({ orgId: id, paymentRequestId: id }), async ({ actor, input }) => {
  const req = await requestRef(input.orgId, input.paymentRequestId).get();
  if (!req.exists) throw errors.notFound('Payment request');
  await actor.require('payments.view', input.orgId, req.get('branchId'));
  actor.assertDecided();
  if (req.get('status') !== 'OPEN') return { status: req.get('status') as string };
  let r: Awaited<ReturnType<typeof recheckRequest>> = null;
  try {
    r = await recheckRequest(input.orgId, req, 'check');
  } catch (e) {
    gatewayError(e);
  }
  return r ? { status: 'PAID', ...r } : { status: 'OPEN' };
});

/**
 * Cancels an unpaid link / closes an unused QR code. Razorpay is asked first,
 * outside any transaction (a transaction may run more than once); a short
 * transaction then records it if the request is still open. Naturally
 * idempotent: a request already cancelled (here or at Razorpay) is done.
 */
export const cancelRequest = query(
  'payments-cancelRequest',
  z.strictObject({ orgId: id, paymentRequestId: id, requestId: requestIdSchema.optional() }),
  async ({ actor, input }) => {
    const ref = requestRef(input.orgId, input.paymentRequestId);
    const req = await ref.get();
    if (!req.exists) throw errors.notFound('Payment request');
    await actor.require('payments.recordOffline', input.orgId, req.get('branchId'));
    actor.assertDecided();
    if (req.get('status') === 'CANCELLED') return { requestId: req.id };
    if (req.get('status') !== 'OPEN') throw errors.conflict('NOT_OPEN', 'This payment request is no longer open.');
    const creds = await loadCredentials(null, input.orgId, req.get('branchId'), { requireEnabled: false });
    try {
      await closeAtRazorpay(creds, req.get('channel'), req.id);
    } catch (e) {
      gatewayError(e);
    }
    await db.runTransaction(async (tx) => {
      const now = await tx.get(ref);
      if (now.get('status') === 'CANCELLED') return;
      if (now.get('status') !== 'OPEN') throw errors.conflict('NOT_OPEN', 'This payment request is no longer open (it was paid just now).');
      tx.update(ref, { status: paymentRequestMachine.assert(now.get('status'), 'CANCELLED'), cancelledBy: actor.uid, cancelledAt: FieldValue.serverTimestamp() });
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId: input.requestId }, input.orgId, {
        action: 'payment.requestCancelled', entityType: 'subscription', entityId: req.get('subscriptionId'), branchId: req.get('branchId'), memberId: req.get('memberId'),
        after: { gatewayId: req.id },
      });
    });
    return { requestId: req.id };
  },
);

// ------------------------------------------------------------------ webhook

interface WebhookBody {
  event?: string;
  payload?: {
    payment_link?: { entity?: { id?: string; notes?: Record<string, string> | null } };
    qr_code?: { entity?: { id?: string } };
    payment?: { entity?: { id?: string; amount?: number; status?: string; method?: string } };
    refund?: { entity?: { id: string; amount: number; status: 'pending' | 'processed' | 'failed'; notes?: Record<string, string> } };
  };
}

/**
 * Razorpay webhook. Its URL carries the branch (`?o=<orgId>&b=<branchId>`) so
 * the signature is checked with that branch's webhook secret. Handles
 * payment_link.paid, qr_code.credited, refund.processed and refund.failed; everything else is acknowledged
 * and ignored. Responds 2xx for handled or ignored events so Razorpay
 * doesn't retry, 4xx for bad signatures.
 */
export async function handleWebhook(req: Pick<Request, 'query' | 'headers' | 'rawBody' | 'method'>, res: { status: (n: number) => { send: (b: string) => void } }) {
  if (req.method !== 'POST') return res.status(405).send('POST only');
  const orgId = String(req.query.o ?? '');
  const branchId = String(req.query.b ?? '');
  if (!/^[\w-]{1,64}$/.test(orgId) || !/^[\w-]{1,64}$/.test(branchId)) return res.status(400).send('missing branch');
  const secret = await privateRef(orgId, branchId).get();
  const webhookSecret = readSecret(secret, 'webhookSecret');
  const signature = req.headers['x-razorpay-signature'];
  if (!webhookSecret || !verifySignature(req.rawBody, Array.isArray(signature) ? signature[0] : signature, webhookSecret)) {
    logger.warn('razorpayWebhook: bad or missing signature', { orgId, branchId });
    return res.status(401).send('bad signature');
  }
  let body: WebhookBody;
  try {
    body = JSON.parse(req.rawBody.toString('utf8')) as WebhookBody;
  } catch {
    return res.status(400).send('bad json');
  }
  if (body.event === 'refund.processed' || body.event === 'refund.failed') {
    const refund = body.payload?.refund?.entity;
    if (!refund?.id) return res.status(200).send('ignored');
    const result = await handleRefundEvent(orgId, branchId, refund);
    logger.info('razorpayWebhook refund', { orgId, branchId, gatewayRefundId: refund.id, status: refund.status, result });
    return res.status(200).send(result);
  }
  // A link of another kind (the members' shop) is applied by its own module (core/gateways.ts).
  const kind = body.event === 'payment_link.paid' ? body.payload?.payment_link?.entity?.notes?.kind : undefined;
  if (kind) {
    const link = body.payload!.payment_link!.entity!;
    const paid = body.payload?.payment?.entity;
    if (!link.id || !paid?.id || paid.status !== 'captured') return res.status(200).send('ignored');
    const apply = gatewayApplier(kind);
    // Not loaded here: answered as a failure, so Razorpay tries again (index.ts loads the modules that take payments).
    if (!apply) {
      logger.error('razorpayWebhook: no module applies this kind of payment', { orgId, branchId, kind });
      return res.status(503).send('not ready');
    }
    const result = await apply(orgId, branchId, link.id, link.notes ?? {}, { paymentId: paid.id, amountMinor: paid.amount ?? 0, method: paid.method ?? null });
    logger.info('razorpayWebhook', { orgId, branchId, gatewayId: link.id, kind, ...result });
    return res.status(200).send(result.reason ?? 'ok');
  }
  const gatewayId = body.event === 'payment_link.paid' ? body.payload?.payment_link?.entity?.id : body.event === 'qr_code.credited' ? body.payload?.qr_code?.entity?.id : undefined;
  const payment = body.payload?.payment?.entity;
  if (!gatewayId || !payment?.id || payment.status !== 'captured') return res.status(200).send('ignored');
  const result = await applyGatewayPayment(orgId, gatewayId, { paymentId: payment.id, amountMinor: payment.amount ?? 0, method: payment.method ?? null }, 'webhook', branchId);
  logger.info('razorpayWebhook', { orgId, branchId, gatewayId, ...result });
  return res.status(200).send(result.reason ?? 'ok');
}
