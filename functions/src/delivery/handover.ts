import { randomBytes, timingSafeEqual } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { id, reason } from '../core/schemas.js';
import { keyedDigest } from '../core/secrets.js';
import { ME_LIMITS } from '../members/limits.js';
import { requireOwnerOf } from '../members/me.js';
import { type Handover, loadDelivery, MAX_TRIES, requireRiderOrManager } from './model.js';

// The handover code (docs/DELIVERY.md §9): where a branch asks for one, a visit sent out with its own rider gets a
// 4-digit code. The member sees it in the member app; the rider asks for it at the door and enters it before the
// visit can be marked delivered. The code is never stored: a random nonce with the sealing key gives it, and its keyed
// digest is what a try is checked against. After MAX_TRIES wrong tries the code is locked, and only someone who
// manages deliveries at the branch can confirm the handover instead, with a reason.

/** The code of a visit: 4 digits from the nonce and the sealing key (the same every time it is asked for). */
export function handoverCode(deliveryId: string, nonce: string): string {
  const n = Number.parseInt(keyedDigest(`${deliveryId}:${nonce}`, 'handoverCode').slice(0, 12), 16) % 10_000;
  return String(n).padStart(4, '0');
}

/** What a try is checked against: a keyed digest, which nobody without the key can test the 10,000 codes on. */
export const handoverHash = (deliveryId: string, code: string) => keyedDigest(`${deliveryId}:${code}`, 'handoverCheck');

/** A new code for a visit about to go out (written with the dispatch). */
export function newHandover(deliveryId: string): Handover {
  const nonce = randomBytes(12).toString('hex');
  return { status: 'WAITING', nonce, hash: handoverHash(deliveryId, handoverCode(deliveryId, nonce)), tries: 0 };
}

/** Whether the visit may be marked delivered: no code asked for, or it was given (or confirmed by a manager). */
export const handedOver = (h: Handover | null | undefined) => !h || h.status === 'VERIFIED' || h.status === 'CONFIRMED';

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The rider enters the code the member gives them. A wrong code is counted and answered (not refused, so the count
 * is kept); the last wrong try locks it. Only the visit's rider (while they still deliver at its branch) or someone
 * who manages deliveries there; only while the visit is out.
 */
export const checkCode = command(
  'deliveries-checkCode',
  z.strictObject({
    orgId: id,
    deliveryId: id,
    code: z
      .string()
      .trim()
      .regex(/^\d{4}$/, 'must be the 4 digits the member gives you'),
  }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, d } = await loadDelivery(tx, input.orgId, input.deliveryId);
    await requireRiderOrManager(actor, input.orgId, d, tx);
    if (d.status !== 'OUT') throw errors.conflict('NOT_OUT');
    const h = d.handover;
    if (!h) throw errors.conflict('NO_HANDOVER_CODE');
    if (h.status === 'VERIFIED' || h.status === 'CONFIRMED') return { ok: true, status: h.status, triesLeft: Math.max(0, MAX_TRIES - h.tries) };
    if (h.status === 'LOCKED') throw errors.conflict('HANDOVER_LOCKED');
    const ok = same(handoverHash(input.deliveryId, input.code), h.hash);
    const tries = ok ? h.tries : h.tries + 1;
    const status: Handover['status'] = ok ? 'VERIFIED' : tries >= MAX_TRIES ? 'LOCKED' : 'WAITING';
    tx.update(ref, {
      'handover.status': status,
      'handover.tries': tries,
      ...(ok ? { 'handover.verifiedAt': FieldValue.serverTimestamp(), 'handover.verifiedBy': actor.uid } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'delivery.handover',
      entityType: 'delivery',
      entityId: input.deliveryId,
      branchId: d.branchId,
      memberId: d.memberId,
      before: { status: h.status, tries: h.tries },
      after: { status, tries, codeRight: ok },
    });
    return { ok, status, triesLeft: Math.max(0, MAX_TRIES - tries) };
  },
);

/**
 * Someone who manages deliveries at the branch confirms the handover without the code: the code was locked by wrong
 * tries, or the member can't open the app. With a reason, audited.
 */
export const confirmHandover = command('deliveries-confirmHandover', z.strictObject({ orgId: id, deliveryId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { ref, d } = await loadDelivery(tx, input.orgId, input.deliveryId);
  await actor.require('delivery.manage', input.orgId, d.branchId, tx);
  if (d.status !== 'OUT') throw errors.conflict('NOT_OUT');
  const h = d.handover;
  if (!h) throw errors.conflict('NO_HANDOVER_CODE');
  if (handedOver(h)) return { status: h.status };
  tx.update(ref, { 'handover.status': 'CONFIRMED', 'handover.confirmedBy': { uid: actor.uid, reason: input.reason }, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'delivery.handoverConfirmed',
    entityType: 'delivery',
    entityId: input.deliveryId,
    branchId: d.branchId,
    memberId: d.memberId,
    before: { status: h.status, tries: h.tries },
    after: { status: 'CONFIRMED' },
    reason: input.reason,
  });
  return { status: 'CONFIRMED' as const };
});

/** The member's code for their visit on its way (for the member or their guardian); null once it is no longer asked for. */
export const codeForMember = query(
  'me-handoverCode',
  z.strictObject({ orgId: id, deliveryId: id }),
  async ({ actor, input }) => {
    const { d } = await loadDelivery(null, input.orgId, input.deliveryId);
    await requireOwnerOf(actor, input.orgId, d.memberId);
    const h = d.handover;
    if (d.status !== 'OUT' || !h || h.status !== 'WAITING') return { code: null, status: h?.status ?? null };
    return { code: handoverCode(input.deliveryId, h.nonce), status: h.status };
  },
  { limit: ME_LIMITS.handoverCode },
);
