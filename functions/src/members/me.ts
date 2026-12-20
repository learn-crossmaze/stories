import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { brandingOf, publicBranding } from '../core/branding.js';
import { command, query, requestIdSchema } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { cachedModules, stateAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { cachedDoc } from '../core/readCache.js';
import { id } from '../core/schemas.js';
import { cancelReservation, placeReservation } from '../circulation/reservations.js';
import { hasVerifiedEmail, MAX_CHILDREN_PER_ACCOUNT, ME_LIMITS } from './limits.js';
import { ADULT_AGE, ageOn, type Member } from './model.js';
import { createMember, profile } from './members.js';
import { requestOnlinePayment, settleOpenRequests } from '../billing/online.js';
import { type Plan, pricesFor } from '../billing/plans.js';
import { publicSettings, row as deliveryRow, settingsOf } from '../delivery/model.js';
import { mapsFor } from '../core/maps.js';
import { partnerCode } from '../core/partners.js';
import { hasReceipt, renderReceipt } from '../billing/receipts.js';
import { afterCancel } from '../billing/requests.js';
import { type Invoice, invoicesCol } from '../invoices/model.js';
import { renderInvoice } from '../invoices/pdf.js';
import { cancelPendingSubscription, createSchema, startSubscription } from '../billing/subscriptions.js';
import { quoteSchema, startUpgrade, upgradeQuote, upgradeSchema } from '../billing/upgrade.js';

// Member self-service ("me-*"): a signed-in member sees and acts on their own
// memberships and those of the children they are guardian for. Access is by
// ownership (members.accountHolderUid), never by staff roles.

const MEMBER_REASON = 'Cancelled by the member';

/**
 * Links member records whose email matches the caller's verified sign-in email
 * (and that no one has claimed yet) to this account. Staff enter the email at
 * registration; the member then just signs in with it.
 */
async function linkByEmail(actor: Actor): Promise<number> {
  if (!actor.email || !actor.emailVerified) return 0;
  const lower = actor.email.toLowerCase();
  // emailLower matches regardless of how staff capitalised it; `email` also finds members saved before emailLower existed.
  const [byLower, byEmail] = await Promise.all([
    db.collectionGroup('members').where('emailLower', '==', lower).limit(20).get(),
    db
      .collectionGroup('members')
      .where('email', 'in', [...new Set([actor.email, lower])])
      .limit(20)
      .get(),
  ]);
  const found = new Map([...byLower.docs, ...byEmail.docs].map((d) => [d.ref.path, d]));
  let linked = 0;
  for (const d of found.values()) {
    if (d.get('accountHolderUid')) continue;
    const orgId = d.ref.parent.parent!.id;
    const done = await db.runTransaction(async (tx) => {
      const snap = await tx.get(d.ref);
      if (snap.get('accountHolderUid') || snap.get('status') === 'CLOSED') return false;
      tx.update(d.ref, { accountHolderUid: actor.uid, updatedAt: FieldValue.serverTimestamp() });
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email }, orgId, {
        action: 'member.linkAccount',
        entityType: 'member',
        entityId: d.id,
        branchId: snap.get('homeBranchId'),
        memberId: d.id,
        after: { accountHolderUid: actor.uid, email: actor.email },
      });
      return true;
    });
    if (done) linked++;
  }
  return linked;
}

/** The caller's own member records plus the children they are guardian for. */
async function myMembers(actor: Actor) {
  const own = await db.collectionGroup('members').where('accountHolderUid', '==', actor.uid).limit(20).get();
  const all = new Map(own.docs.map((d) => [d.ref.path, d]));
  const byOrg = new Map<string, string[]>();
  for (const d of own.docs) {
    const orgId = d.ref.parent.parent!.id;
    byOrg.set(orgId, [...(byOrg.get(orgId) ?? []), d.id]);
  }
  for (const [orgId, ids] of byOrg) {
    const wards = await db.collection(`orgs/${orgId}/members`).where('guardian.memberId', 'in', ids.slice(0, 30)).limit(20).get();
    for (const w of wards.docs) all.set(w.ref.path, w);
  }
  return [...all.values()].filter((d) => d.get('status') !== 'CLOSED');
}

/**
 * Throws unless the caller holds this member's account or is the guardian's account holder: the ownership decision
 * of member self-service (recorded on the actor, core/rbac.ts `Actor.decided`).
 */
export async function requireOwner(actor: Actor, member: Pick<Member, 'accountHolderUid' | 'guardian'>, orgId: string, tx?: Transaction) {
  if (member.accountHolderUid && member.accountHolderUid === actor.uid) return actor.recordDecision();
  if (member.guardian?.memberId) {
    const ref = db.doc(`orgs/${orgId}/members/${member.guardian.memberId}`);
    const guardian = tx ? await tx.get(ref) : await ref.get();
    if (guardian.exists && guardian.get('accountHolderUid') === actor.uid) return actor.recordDecision();
  }
  throw errors.forbidden('This membership is not linked to your account.');
}

export async function requireOwnerOf(actor: Actor, orgId: string, memberId: string, tx?: Transaction) {
  const ref = db.doc(`orgs/${orgId}/members/${memberId}`);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Member');
  await requireOwner(actor, snap.data() as Member, orgId, tx);
}

/** Firestore values → JSON the app can read (timestamps as ISO strings). */
function plain(v: unknown): unknown {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
const rows = (s: FirebaseFirestore.QuerySnapshot) => s.docs.map((d) => plain({ id: d.id, ...d.data() }));

/**
 * Everything the member app shows, for every membership the caller may see:
 * profile, branch, current and past subscriptions, payments, open online
 * payment requests, loans, reservations, deposit and its ledger, and the plans
 * they can buy, and which member features their home branch has on (Master
 * control → Modules: reservations, home delivery, online payments, feedback; the app
 * hides the others). Links matching memberships by email first.
 */
export const overview = query(
  'me-overview',
  z.strictObject({}),
  async ({ actor }) => {
    const linked = await linkByEmail(actor);
    const members = await myMembers(actor);
    // A family shares its organization, branch and plans: each is read once per call.
    const reads = new Map<string, Promise<unknown>>();
    const once = <T>(key: string, load: () => Promise<T>) => {
      if (!reads.has(key)) reads.set(key, load());
      return reads.get(key) as Promise<T>;
    };
    const result = await Promise.all(
      members.map(async (m) => {
        const orgId = m.ref.parent.parent!.id;
        const member = m.data() as Member & { address: unknown };
        const o = (path: string) => db.collection(`orgs/${orgId}/${path}`);
        const [org, branch, subs, payments, loans, reservations, deposit, ledger, plans, deliveries, switches] = await Promise.all([
          // Shown only (names, contact, whether online payment is offered): a copy from the last few seconds will do.
          once(`orgs/${orgId}`, () => cachedDoc(db.doc(`orgs/${orgId}`))),
          once(`branches/${orgId}/${member.homeBranchId}`, () => cachedDoc(db.doc(`orgs/${orgId}/branches/${member.homeBranchId}`))),
          o('subscriptions').where('memberId', '==', m.id).orderBy('createdAt', 'desc').limit(12).get(),
          o('payments').where('memberId', '==', m.id).orderBy('at', 'desc').limit(30).get(),
          o('loans').where('memberId', '==', m.id).orderBy('issuedAt', 'desc').limit(50).get(),
          o('reservations').where('memberId', '==', m.id).orderBy('queuedAt', 'desc').limit(30).get(),
          db.doc(`orgs/${orgId}/depositAccounts/${m.id}`).get(),
          db.collection(`orgs/${orgId}/depositAccounts/${m.id}/transactions`).orderBy('at', 'desc').limit(30).get(),
          once(`plans/${orgId}`, () => o('plans').where('status', '==', 'ACTIVE').get()),
          o('deliveries').where('memberId', '==', m.id).orderBy('requestedAt', 'desc').limit(5).get(),
          once(`modules/${orgId}`, () => cachedModules(orgId)),
        ]);
        const on = (key: 'reservations' | 'deliveries' | 'onlinePayments' | 'feedback' | 'enquiries' | 'memberLetters' | 'partners' | 'albums' | 'shop') =>
          stateAt(switches, key, member.homeBranchId) === 'ON';
        const features = {
          reservations: on('reservations'),
          deliveries: on('deliveries'),
          onlinePayments: on('onlinePayments'),
          feedback: on('feedback'),
          enquiries: on('enquiries'),
          memberLetters: on('memberLetters'),
          albums: on('albums'),
          shop: on('shop'),
        };
        // Address search in the booking form: Delivery maps on at the home branch and a Maps key saved (core/maps.ts).
        const addressSearch = features.deliveries && (await once(`maps/${orgId}/${member.homeBranchId}`, () => mapsFor(orgId, member.homeBranchId))) !== null;
        const pending = subs.docs.find((s) => s.get('status') === 'PENDING_PAYMENT');
        const requests = pending ? await o('paymentRequests').where('subscriptionId', '==', pending.id).where('status', '==', 'OPEN').get() : null;
        const razorpay = branch.get('payments.razorpay') as { enabled?: boolean } | undefined;
        return {
          orgId,
          orgName: (org.get('name') as string) ?? '',
          // The organization's logo, colour and short name for the header and the ID card (never the Storage path).
          branding: publicBranding(brandingOf(org)),
          memberId: m.id,
          self: member.accountHolderUid === actor.uid,
          member: plain({
            code: member.code,
            fullName: member.fullName,
            dob: member.dob,
            audience: member.audience,
            isMinor: member.isMinor,
            phone: member.phone,
            email: member.email,
            address: member.address ?? null,
            deliveryAddress: member.deliveryAddress ?? null,
            status: member.status,
            guardian: member.guardian,
            activeSubscriptionId: member.activeSubscriptionId,
            nextSubscriptionId: member.nextSubscriptionId,
            subscriptionEndsAt: member.subscriptionEndsAt,
            renewalDueAt: member.renewalDueAt ?? null,
            planName: member.planName ?? null,
            activeLoanCount: member.activeLoanCount,
            allocatedCount: member.allocatedCount,
            waitingCount: member.waitingCount,
            lifetimeLoans: member.lifetimeLoans,
            lifetimeExchanges: member.lifetimeExchanges,
            partnerName: member.partner?.name ?? null,
            // Said no to photos (D76): absent is yes.
            photosAllowed: (m.get('photosAllowed') as boolean | undefined) !== false,
          }),
          branch: {
            id: branch.id,
            name: (branch.get('name') as string) ?? '',
            phone: (branch.get('contact.phone') as string) ?? '',
            email: (branch.get('contact.email') as string) ?? '',
            address: plain(branch.get('address') ?? null),
            operatingHours: plain(branch.get('operatingHours') ?? []),
            onlinePayments: !!razorpay?.enabled && features.onlinePayments,
            // Off as a module reads as not offered, so a member app from before the switches hides it too.
            delivery: { ...publicSettings(settingsOf(branch)), ...(features.deliveries ? {} : { enabled: false }) },
            modules: { ...features, addressSearch },
          },
          // Through delivery's own view: a handover code's nonce and digest stay on the server.
          deliveries: deliveries.docs.map(deliveryRow),
          subscriptions: rows(subs),
          payments: rows(payments),
          paymentRequests: requests ? rows(requests) : [],
          loans: rows(loans),
          reservations: rows(reservations),
          deposit: deposit.exists ? { balanceMinor: deposit.get('balanceMinor') as number, status: deposit.get('status') as string } : null,
          ledger: rows(ledger),
          plans: plans.docs
            .map((p) => ({ id: p.id, ...(p.data() as Plan) }))
            .filter((p) => p.audiences.includes(member.audience))
            .map((p) =>
              plain({
                id: p.id,
                name: p.name,
                description: p.description,
                options: pricesFor(p),
                depositMinor: p.depositMinor,
                maxSimultaneousBooks: p.maxSimultaneousBooks,
                deliveryEligible: p.deliveryEligible,
                renewalWindowDays: p.renewalWindowDays,
              }),
            ),
        };
      }),
    );
    result.sort((a, b) => Number(b.self) - Number(a.self) || String((a.member as { fullName: string }).fullName).localeCompare(String((b.member as { fullName: string }).fullName)));
    return { linked, emailVerified: actor.emailVerified, email: actor.email, memberships: result };
  },
  { open: "Scoped to the caller: only the memberships linked to their own account (or their verified email) and their wards'.", limit: ME_LIMITS.overview },
);

/**
 * Libraries a signed-in person can join: every active branch of every active
 * organization (name and city), for the self sign-up form.
 */
export const joinOptions = query(
  'me-joinOptions',
  z.strictObject({}),
  async () => {
    const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').limit(50).get();
    const result = await Promise.all(
      orgs.docs.map(async (o) => {
        const [branches, switches] = await Promise.all([db.collection(`orgs/${o.id}/branches`).where('status', '==', 'ACTIVE').get(), cachedModules(o.id)]);
        return {
          orgId: o.id,
          orgName: (o.get('name') as string) ?? '',
          branches: branches.docs
            .map((b) => ({
              id: b.id,
              name: (b.get('name') as string) ?? '',
              code: (b.get('code') as string) ?? '',
              city: (b.get('address.city') as string | undefined) ?? '',
              // The form asks for a partner's code only where tie-ups are in use (docs/PARTNERS.md).
              partners: stateAt(switches, 'partners', b.id) === 'ON',
            }))
            .sort((x, y) => x.name.localeCompare(y.name)),
        };
      }),
    );
    return { organizations: result.filter((o) => o.branches.length).sort((x, y) => x.orgName.localeCompare(y.orgName)) };
  },
  { open: 'Any signed-in user: the names and cities of the libraries open to self sign-up, nothing private.', limit: ME_LIMITS.joinOptions },
);

/**
 * Self sign-up: an adult with a verified sign-in email becomes a member of a
 * branch, linked to their account, and can then buy a plan (me-subscribe).
 * One own membership per organization; someone the library already
 * registered with this email is linked instead (me-overview).
 */
export const join = command(
  'me-join',
  z.strictObject({
    orgId: id,
    branchId: id,
    fullName: profile.fullName,
    dob: profile.dob,
    phone: z.string().trim().min(8).max(20),
    address: profile.address,
    aadhaar: profile.aadhaar,
    // The code of the member's school, company or housing society, where it has a tie-up with the library (docs/PARTNERS.md).
    partnerCode: partnerCode.optional(),
  }),
  async ({ actor, input: { partnerCode: code, ...input }, requestId }, tx) => {
    // The same test decides whether this try counted toward the library-wide cap (ME_LIMITS.join.orgCounts).
    if (!hasVerifiedEmail(actor)) throw errors.conflict('EMAIL_NOT_VERIFIED', 'Verify your email address first (check your inbox for the link), then sign up.');
    const org = await tx.get(db.doc(`orgs/${input.orgId}`));
    if (!org.exists || org.get('status') !== 'ACTIVE') throw errors.notFound('Library');
    const email = actor.email.toLowerCase();
    const [mine, byEmail] = await Promise.all([
      tx.get(db.collection(`orgs/${input.orgId}/members`).where('accountHolderUid', '==', actor.uid).limit(5)),
      tx.get(db.collection(`orgs/${input.orgId}/members`).where('emailLower', '==', email).limit(1)),
    ]);
    if (mine.docs.some((d) => d.get('status') !== 'CLOSED' && !d.get('isMinor'))) {
      throw errors.conflict('ALREADY_MEMBER', 'You are already a member of this library. Open Membership to choose a plan.');
    }
    if (!byEmail.empty && byEmail.docs[0].get('status') !== 'CLOSED') {
      throw errors.conflict('ALREADY_REGISTERED', 'The library has already registered this email. Reload the page to see your membership.');
    }
    if (ageOn(input.dob, new Date()) < ADULT_AGE) {
      throw errors.invalid('Members under 18 are added by a parent or guardian: the parent signs up first, then adds the child.');
    }
    return createMember(
      tx,
      { ...input, homeBranchId: input.branchId, email: actor.email, guardianMemberId: null, guardianRelationship: '' },
      { actorUid: actor.uid, actorEmail: actor.email, requestId, accountHolderUid: actor.uid, source: 'SELF', partnerCode: code },
    );
  },
  null,
  { open: "Self sign-up: makes the caller's own membership, linked to their verified email; refuses anyone already registered.", limit: ME_LIMITS.join },
);

/**
 * How many open children (closed memberships not counted) an account is guardian of, through its own memberships in
 * every library, however they were added. Read in the caller's transaction, before it writes.
 */
async function openChildrenOf(tx: Transaction, uid: string): Promise<number> {
  const own = await tx.get(db.collectionGroup('members').where('accountHolderUid', '==', uid).select());
  const byOrg = new Map<string, string[]>();
  for (const d of own.docs) {
    const orgId = d.ref.parent.parent!.id;
    byOrg.set(orgId, [...(byOrg.get(orgId) ?? []), d.id]);
  }
  // A guardian is a member of the child's own library, so each library is asked about its own members (`in` takes
  // up to 30 values; an account has one own membership in most libraries).
  const asks = [...byOrg].flatMap(([orgId, ids]) =>
    Array.from({ length: Math.ceil(ids.length / 30) }, (_, i) =>
      tx.get(
        db
          .collection(`orgs/${orgId}/members`)
          .where('guardian.memberId', 'in', ids.slice(i * 30, i * 30 + 30))
          .select('status'),
      ),
    ),
  );
  const found = await Promise.all(asks);
  return found.reduce((n, s) => n + s.docs.filter((c) => c.get('status') !== 'CLOSED').length, 0);
}

/**
 * A member adds their child (under 18) as a member of the same branch, with themselves as guardian: up to
 * MAX_CHILDREN_PER_ACCOUNT open children per account, across every library it belongs to (joining another library
 * opens no more places); staff can register more at the branch.
 */
export const addChild = command(
  'me-addChild',
  z.strictObject({ orgId: id, guardianMemberId: id, fullName: profile.fullName, dob: profile.dob, relationship: z.string().trim().min(2).max(30) }),
  async ({ actor, input, requestId }, tx) => {
    const guardian = await tx.get(db.doc(`orgs/${input.orgId}/members/${input.guardianMemberId}`));
    if (!guardian.exists || guardian.get('accountHolderUid') !== actor.uid) throw errors.forbidden('Only the member themselves can add a child.');
    actor.recordDecision();
    if (guardian.get('status') !== 'ACTIVE') throw errors.conflict('MEMBER_INACTIVE', 'Your membership is not active.');
    if (ageOn(input.dob, new Date()) >= ADULT_AGE) throw errors.invalid('Adults sign up for their own membership with their own email.');
    if ((await openChildrenOf(tx, actor.uid)) >= MAX_CHILDREN_PER_ACCOUNT) {
      throw errors.conflict('TOO_MANY_CHILDREN', `You can add up to ${MAX_CHILDREN_PER_ACCOUNT} children to your account. To add more, please ask at your branch.`);
    }
    return createMember(
      tx,
      {
        orgId: input.orgId,
        homeBranchId: guardian.get('homeBranchId'),
        fullName: input.fullName,
        dob: input.dob,
        phone: '',
        email: '',
        address: null,
        guardianMemberId: guardian.id,
        guardianRelationship: input.relationship,
      },
      { actorUid: actor.uid, actorEmail: actor.email, requestId, accountHolderUid: null, source: 'SELF' },
    );
  },
  null,
  { limit: ME_LIMITS.addChild },
);

/** A member (or their guardian) chooses a plan: a subscription waiting for payment is created. */
export const subscribe = command(
  'me-subscribe',
  createSchema,
  (ctx, tx) => startSubscription(ctx, tx, (member) => requireOwner(ctx.actor, member, ctx.input.orgId, tx), undefined, undefined, 'MEMBER'),
  null,
  { limit: ME_LIMITS.subscribe },
);

/** What upgrading now would cost, with the credit for the days left on the current plan. */
export const upgradeQuoteForMember = query('me-upgradeQuote', quoteSchema, (ctx) => upgradeQuote(ctx, (member) => requireOwner(ctx.actor, member, ctx.input.orgId), 'MEMBER'), {
  limit: ME_LIMITS.upgradeQuote,
});

/** A member (or their guardian) upgrades mid-term: a pro-rated upgrade waiting for payment is created. */
export const upgrade = command('me-upgrade', upgradeSchema, (ctx, tx) => startUpgrade(ctx, tx, (member) => requireOwner(ctx.actor, member, ctx.input.orgId, tx), 'MEMBER'), null, {
  limit: ME_LIMITS.upgrade,
});

/** Drops the member's own unpaid subscription (to choose a different plan). */
export const cancelPending = command(
  'me-cancelPending',
  z.strictObject({ orgId: id, subscriptionId: id }),
  (ctx, tx) => cancelPendingSubscription({ ...ctx, input: { ...ctx.input, reason: MEMBER_REASON } }, tx, (sub) => requireOwnerOf(ctx.actor, ctx.input.orgId, sub.get('memberId'), tx)),
  afterCancel,
  { limit: ME_LIMITS.cancelPending },
);

/**
 * Opens a Razorpay payment page for the member's unpaid subscription (the
 * branch must have online payments on). The app opens the returned URL; the
 * webhook, or me-checkPayment on return, activates the subscription.
 */
export const pay = query(
  'me-pay',
  z.strictObject({ orgId: id, subscriptionId: id, requestId: requestIdSchema }),
  (ctx) => requestOnlinePayment({ ...ctx, input: { ...ctx.input, channel: 'LINK' } }, (sub) => requireOwnerOf(ctx.actor, ctx.input.orgId, sub.get('memberId')), false),
  { limit: ME_LIMITS.pay },
);

/** After returning from the payment page: asks Razorpay and activates the subscription if paid. */
export const checkPayment = query(
  'me-checkPayment',
  z.strictObject({ orgId: id, subscriptionId: id }),
  async ({ actor, input }) => {
    const sub = await db.doc(`orgs/${input.orgId}/subscriptions/${input.subscriptionId}`).get();
    if (!sub.exists) throw errors.notFound('Subscription');
    await requireOwnerOf(actor, input.orgId, sub.get('memberId'));
    actor.assertDecided();
    if (sub.get('status') === 'ACTIVE') return { paid: true };
    if (sub.get('status') !== 'PENDING_PAYMENT') return { paid: false };
    return { paid: await settleOpenRequests(input.orgId, input.subscriptionId) };
  },
  { limit: ME_LIMITS.checkPayment },
);

/**
 * The receipt of one of the member's payments, as a PDF (billing/receipts.ts): for the member it is from (or their
 * guardian). Core billing, so whatever modules are on.
 */
export const receipt = query(
  'me-receipt',
  z.strictObject({ orgId: id, paymentId: id }),
  async ({ actor, input }) => {
    const p = await db.doc(`orgs/${input.orgId}/payments/${input.paymentId}`).get();
    if (!p.exists) throw errors.notFound('Payment');
    await requireOwnerOf(actor, input.orgId, p.get('memberId') as string);
    if (!hasReceipt(p)) throw errors.conflict('NO_RECEIPT');
    const { bytes, fileName } = await renderReceipt(input.orgId, p);
    return { fileName, contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
  },
  { limit: ME_LIMITS.paper },
);

/**
 * One of the member's tax invoices or credit notes, as a PDF (invoices/pdf.ts): for the member it was issued to (or
 * their guardian). A document issued stays theirs to download even if the organization stops issuing them.
 */
export const invoice = query(
  'me-invoice',
  z.strictObject({ orgId: id, invoiceId: id }),
  async ({ actor, input }) => {
    const snap = await invoicesCol(input.orgId).doc(input.invoiceId).get();
    if (!snap.exists) throw errors.notFound('Invoice');
    const doc = snap.data() as Invoice;
    await requireOwnerOf(actor, input.orgId, doc.recipient.memberId);
    const { bytes, fileName } = await renderInvoice(input.orgId, doc);
    return { fileName, contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
  },
  { limit: ME_LIMITS.paper },
);

/** Reserves a title for the member at a branch of their library. */
export const reserve = command(
  'me-reserve',
  z.strictObject({ orgId: id, memberId: id, bookId: id, branchId: id }),
  (ctx, tx) => placeReservation(ctx, tx, (member) => requireOwner(ctx.actor, member, ctx.input.orgId, tx)),
  null,
  { limit: ME_LIMITS.reserve },
);

/** Cancels the member's own reservation (a held copy goes to the next person waiting). */
export const cancelReservationByMember = command(
  'me-cancelReservation',
  z.strictObject({ orgId: id, reservationId: id }),
  (ctx, tx) => cancelReservation({ ...ctx, input: { ...ctx.input, reason: MEMBER_REASON } }, tx, (res) => requireOwnerOf(ctx.actor, ctx.input.orgId, res.get('memberId'), tx)),
  null,
  { limit: ME_LIMITS.cancelReservation },
);
