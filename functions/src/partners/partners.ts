// Partner tie-ups (docs/PARTNERS.md): schools, companies and housing societies whose people join on the partner's
// terms. The partners, their members and figures, renewing and ending a tie-up, and linking members to one by staff.
// Members link themselves with the partner's code when they join (members/me.ts, core/partners.ts); the plan price a
// partner's member pays is worked out at the sale (billing/subscriptions.ts, core/partners.ts `partnerRate`).
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { BILL_TO, linkMember, type Partner, partnerAt, partnerCode, partnerCodeRef, PARTNER_KINDS, partnersCol } from '../core/partners.js';
import { ALL_BRANCHES, type Actor, coversBranch } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { partnerMachine } from '../machines/partners.js';
import { loadMember } from '../members/members.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');
const minor = z.number().int().min(0).max(100_000_000);

/** The most members a partner's page lists (its figures count them all). */
export const MEMBERS_SHOWN = 500;

const terms = z
  .strictObject({
    // Up to 100% off (a partner may pay the whole plan for its people).
    discountBps: z.number().int().min(0).max(10_000).default(0),
    planIds: z.array(id).max(30).default([]),
    specialPrices: z
      .array(z.strictObject({ planId: id, duration: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUAL']), priceMinor: minor }))
      .max(30)
      .default([]),
    billTo: z.enum(BILL_TO).default('MEMBER'),
  })
  .refine((t) => new Set(t.specialPrices.map((s) => `${s.planId}:${s.duration}`)).size === t.specialPrices.length, {
    message: 'has the same plan and billing option twice',
    path: ['specialPrices'],
  });

const partnerFields = {
  name: z.string().trim().min(2).max(100),
  kind: z.enum(PARTNER_KINDS),
  code: partnerCode,
  contact: z.strictObject({
    name: z.string().trim().min(2).max(80),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ]{8,16}$/, 'must be a valid phone number'),
    email: z.email().trim().max(200).nullable().default(null),
  }),
  branchId: id.nullable(),
  terms,
  startDate: date,
  renewalDate: date,
  remindDays: z.number().int().min(1).max(90).default(30),
  note: z.string().trim().max(500).default(''),
};

/** Where a partner's permission is checked: its branch, or every branch for one with all of them (head office). */
const placeOf = (branchId: string | null) => branchId ?? ALL_BRANCHES;

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** The partner, read in the transaction (NOT_FOUND when there is none). */
async function loadPartner(tx: Transaction, orgId: string, partnerId: string) {
  const snap = await tx.get(partnersCol(orgId).doc(partnerId));
  if (!snap.exists) throw errors.notFound('Partner');
  return { ref: snap.ref, p: snap.data() as Partner };
}

const iso = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : null);

/** A partner as the console shows it (dates as text). */
function partnerRow(snap: FirebaseFirestore.DocumentSnapshot) {
  const p = snap.data() as Partner & { createdAt?: unknown; updatedAt?: unknown };
  return {
    id: snap.id,
    name: p.name,
    kind: p.kind,
    code: p.code,
    contact: p.contact,
    branchId: p.branchId,
    terms: p.terms,
    startDate: p.startDate,
    renewalDate: p.renewalDate,
    remindDays: p.remindDays,
    status: p.status,
    memberCount: p.memberCount ?? 0,
    note: p.note ?? '',
    updatedAt: iso(p.updatedAt),
  };
}

// ------------------------------------------------------------------ reading

/** The partners the caller may see: those at their branches, and those with every branch for head office. */
export const list = query('partners-list', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('partners.view')) throw errors.forbidden();
  const snap = await partnersCol(input.orgId).orderBy('name').limit(300).get();
  return { partners: snap.docs.filter((d) => coversBranch(branchIds, placeOf(d.get('branchId') as string | null))).map(partnerRow) };
});

/**
 * The active partners a member of the branch can be linked to (name and code only), for the member's page: those with
 * the branch and those with every branch.
 */
export const choices = query('partners-choices', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('partners.manage', input.orgId, input.branchId);
  const snap = await partnersCol(input.orgId).where('status', '==', 'ACTIVE').limit(300).get();
  return {
    partners: snap.docs
      .filter((d) => partnerAt(d.data() as Partner, input.branchId))
      .map((d) => ({ id: d.id, name: d.get('name') as string, kind: d.get('kind') as string, code: d.get('code') as string }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
});

/**
 * One partner with its members and figures: how many are linked, how many have a current plan, and the plans sold to
 * them in the last 12 months (for a partner that pays, its statement: what each plan comes to).
 */
export const get = query('partners-get', z.strictObject({ orgId: id, partnerId: id }), async ({ actor, input }) => {
  const snap = await partnersCol(input.orgId).doc(input.partnerId).get();
  if (!snap.exists) throw errors.notFound('Partner');
  await actor.require('partners.view', input.orgId, placeOf(snap.get('branchId') as string | null));
  const since = Timestamp.fromMillis(Date.now() - 365 * 86_400_000);
  const [members, sales] = await Promise.all([
    db.collection(`orgs/${input.orgId}/members`).where('partner.partnerId', '==', input.partnerId).limit(MEMBERS_SHOWN).get(),
    db.collection(`orgs/${input.orgId}/subscriptions`).where('partner.partnerId', '==', input.partnerId).where('createdAt', '>=', since).orderBy('createdAt', 'desc').limit(500).get(),
  ]);
  const now = Date.now();
  const rows = members.docs.map((m) => ({
    memberId: m.id,
    code: m.get('code') as string,
    fullName: m.get('fullName') as string,
    branchId: m.get('homeBranchId') as string,
    status: m.get('status') as string,
    planName: (m.get('planName') as string | null) ?? null,
    subscriptionEndsAt: iso(m.get('subscriptionEndsAt')),
    via: m.get('partner.via') as string,
    linkedAt: iso(m.get('partner.linkedAt')),
  }));
  const plans = sales.docs.map((s) => ({
    subscriptionId: s.id,
    memberId: s.get('memberId') as string,
    memberName: s.get('memberName') as string,
    planName: s.get('planSnapshot.name') as string,
    status: s.get('status') as string,
    partnerOffMinor: (s.get('partner.offMinor') as number | undefined) ?? 0,
    billTo: (s.get('partner.billTo') as string | undefined) ?? 'MEMBER',
    amountMinor: (s.get('amountDue.subscriptionMinor') as number | undefined) ?? 0,
    createdAt: iso(s.get('createdAt')),
  }));
  const sold = plans.filter((s) => s.status !== 'CANCELLED');
  return {
    partner: partnerRow(snap),
    members: rows,
    figures: {
      members: (snap.get('memberCount') as number | undefined) ?? rows.length,
      withPlan: rows.filter((r) => r.subscriptionEndsAt !== null && Date.parse(r.subscriptionEndsAt) > now).length,
      plansSold: sold.length,
      soldMinor: sold.reduce((n, s) => n + s.amountMinor, 0),
      partnerOffMinor: sold.reduce((n, s) => n + s.partnerOffMinor, 0),
      partnerPaysMinor: sold.filter((s) => s.billTo === 'PARTNER').reduce((n, s) => n + s.amountMinor, 0),
    },
    plans,
  };
});

// ------------------------------------------------------------------ adding and changing

/** The plans the terms name, all of the organization's own (read before any write). */
async function checkPlans(tx: Transaction, orgId: string, t: z.infer<typeof terms>) {
  const ids = [...new Set([...t.planIds, ...t.specialPrices.map((s) => s.planId)])];
  const snaps = await Promise.all(ids.map((p) => tx.get(db.doc(`orgs/${orgId}/plans/${p}`))));
  const missing = snaps.findIndex((s) => !s.exists);
  if (missing >= 0) throw errors.invalid('One of the plans in the terms no longer exists. Choose the plans again.', 'terms');
}

/**
 * Adds a partner, or changes one (not once it has ended). Its code is unique in the organization (an index document
 * created in the same transaction). Its branch can change only while no member is linked (they joined at that branch).
 */
export const save = command(
  'partners-save',
  z.strictObject({ orgId: id, partnerId: id.optional(), ...partnerFields }).refine((v) => v.renewalDate > v.startDate, {
    message: 'must be after the start date',
    path: ['renewalDate'],
  }),
  async ({ actor, input, requestId }, tx) => {
    const { orgId, partnerId, ...fields } = input;
    await actor.require('partners.manage', orgId, placeOf(fields.branchId), tx);
    const old = partnerId ? await loadPartner(tx, orgId, partnerId) : null;
    if (old) await actor.require('partners.manage', orgId, placeOf(old.p.branchId), tx);
    const [codeIndex, branch] = await Promise.all([tx.get(partnerCodeRef(orgId, fields.code)), fields.branchId ? tx.get(db.doc(`orgs/${orgId}/branches/${fields.branchId}`)) : null]);
    await checkPlans(tx, orgId, fields.terms);
    if (branch && (!branch.exists || branch.get('status') !== 'ACTIVE')) throw errors.notFound('Branch');
    if (old?.p.status === 'ENDED') throw errors.conflict('PARTNER_ENDED');
    if (codeIndex.exists && codeIndex.get('partnerId') !== partnerId) throw errors.conflict('PARTNER_CODE_TAKEN', undefined, 'code');
    if (old && old.p.branchId !== fields.branchId && (old.p.memberCount ?? 0) > 0) {
      throw errors.invalid('Members are linked to this partner at its branch: unlink them before moving it to another branch.', 'branchId');
    }
    const ref = old?.ref ?? partnersCol(orgId).doc();
    if (old && old.p.code !== fields.code) tx.delete(partnerCodeRef(orgId, old.p.code));
    if (!codeIndex.exists) tx.create(partnerCodeRef(orgId, fields.code), { partnerId: ref.id });
    const after = { ...fields };
    if (old) {
      tx.update(ref, { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    } else {
      tx.create(ref, {
        ...after,
        status: partnerMachine.start('ACTIVE'),
        memberCount: 0,
        remindedFor: null,
        lapsedTold: false,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: actor.uid,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, doer(actor, requestId), orgId, {
      action: old ? 'partner.update' : 'partner.create',
      entityType: 'partner',
      entityId: ref.id,
      branchId: fields.branchId,
      before: old ? { name: old.p.name, code: old.p.code, branchId: old.p.branchId, terms: old.p.terms, startDate: old.p.startDate, renewalDate: old.p.renewalDate } : null,
      after: { name: fields.name, code: fields.code, branchId: fields.branchId, terms: fields.terms, startDate: fields.startDate, renewalDate: fields.renewalDate },
    });
    return { partnerId: ref.id };
  },
);

/**
 * Renews a tie-up to a new renewal date (after the current one and after today): an active one stays active; a lapsed
 * one is active again, and its terms apply to plans sold from now on.
 */
export const renew = command('partners-renew', z.strictObject({ orgId: id, partnerId: id, renewalDate: date }), async ({ actor, input, requestId }, tx) => {
  const { ref, p } = await loadPartner(tx, input.orgId, input.partnerId);
  await actor.require('partners.manage', input.orgId, placeOf(p.branchId), tx);
  if (p.status === 'ENDED') throw errors.conflict('PARTNER_ENDED');
  if (input.renewalDate <= p.renewalDate || input.renewalDate <= dateKeyIST(new Date())) {
    throw errors.invalid('Choose a renewal date after the current one and after today.', 'renewalDate');
  }
  const status = p.status === 'LAPSED' ? partnerMachine.assert(p.status, 'ACTIVE', { action: 'partner.renew' }) : p.status;
  tx.update(ref, { status, renewalDate: input.renewalDate, remindedFor: null, lapsedTold: false, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'partner.renew',
    entityType: 'partner',
    entityId: input.partnerId,
    branchId: p.branchId,
    before: { status: p.status, renewalDate: p.renewalDate },
    after: { status, renewalDate: input.renewalDate },
  });
  return { status, renewalDate: input.renewalDate };
});

/**
 * Ends a tie-up for good, with a reason. Its members stay linked (their history), but pay normal prices from their next
 * plan; its code is freed for another partner.
 */
export const end = command('partners-end', z.strictObject({ orgId: id, partnerId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { ref, p } = await loadPartner(tx, input.orgId, input.partnerId);
  await actor.require('partners.manage', input.orgId, placeOf(p.branchId), tx);
  if (p.status === 'ENDED') throw errors.conflict('PARTNER_ENDED');
  const status = partnerMachine.assert(p.status, 'ENDED', { action: 'partner.end' });
  tx.update(ref, { status, endedReason: input.reason, endedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  tx.delete(partnerCodeRef(input.orgId, p.code));
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'partner.end',
    entityType: 'partner',
    entityId: input.partnerId,
    branchId: p.branchId,
    before: { status: p.status },
    after: { status },
    reason: input.reason,
  });
  return { status };
});

// ------------------------------------------------------------------ members

/** Staff link a member to an active partner with their home branch (a member is linked to one partner at a time). */
export const link = command('partners-link', z.strictObject({ orgId: id, partnerId: id, memberId: id }), async ({ actor, input, requestId }, tx) => {
  const { snap: memberSnap, member } = await loadMember(tx, input.orgId, input.memberId);
  await actor.require('partners.manage', input.orgId, member.homeBranchId, tx);
  const { ref, p } = await loadPartner(tx, input.orgId, input.partnerId);
  if (member.partner?.partnerId) throw errors.conflict('PARTNER_LINKED');
  if (member.status === 'CLOSED') throw errors.conflict('MEMBER_INACTIVE', 'This membership is closed.');
  if (p.status !== 'ACTIVE') throw errors.conflict('PARTNER_NOT_ACTIVE');
  if (!partnerAt(p, member.homeBranchId)) throw errors.conflict('PARTNER_OTHER_BRANCH');
  const partner = linkMember(tx, ref, p, 'STAFF');
  tx.update(memberSnap.ref, { partner, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'partner.link',
    entityType: 'member',
    entityId: input.memberId,
    branchId: member.homeBranchId,
    memberId: input.memberId,
    after: { partnerId: input.partnerId, name: p.name, via: 'STAFF' },
  });
  return { partnerId: input.partnerId, name: p.name };
});

/**
 * Unlinks a member from their partner, with a reason. Their current plan keeps the price it was sold at; their next
 * one is at normal prices.
 */
export const unlink = command('partners-unlink', z.strictObject({ orgId: id, partnerId: id, memberId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap: memberSnap, member } = await loadMember(tx, input.orgId, input.memberId);
  await actor.require('partners.manage', input.orgId, member.homeBranchId, tx);
  const partnerRef = partnersCol(input.orgId).doc(input.partnerId);
  const partnerSnap = await tx.get(partnerRef);
  if (member.partner?.partnerId !== input.partnerId) throw errors.conflict('PARTNER_NOT_LINKED');
  if (partnerSnap.exists) tx.update(partnerRef, { memberCount: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
  tx.update(memberSnap.ref, { partner: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'partner.unlink',
    entityType: 'member',
    entityId: input.memberId,
    branchId: member.homeBranchId,
    memberId: input.memberId,
    before: { partnerId: input.partnerId, name: member.partner.name },
    reason: input.reason,
  });
  return { unlinked: true };
});
