import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { address, contact, id, name, operatingHours, reason, weekday } from '../core/schemas.js';
import { branchState, stateCode, STATES, type StateCode } from '../core/states.js';
import { branchMachine } from '../machines/organization.js';

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,8}$/, 'must be 2–8 letters or digits');

/** A Google Maps link: maps.google.…, google.…/maps, or a short link Maps shares (maps.app.goo.gl, goo.gl/maps, g.page). */
export function isMapsLink(link: string): boolean {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'maps.app.goo.gl' || host === 'g.page') return true;
  if (host === 'goo.gl') return u.pathname.startsWith('/maps');
  // Google's own hosts only: google.com, google.co.in, www./maps. in front; not google.anything-else.
  const bare = host.replace(/^(www|maps)\./, '');
  if (!bare.startsWith('google.')) return false;
  const tld = bare.slice('google.'.length).split('.');
  const googles = tld.length === 1 ? tld[0] === 'com' || tld[0].length === 2 : tld.length === 2 && (tld[0] === 'co' || tld[0] === 'com') && tld[1].length === 2;
  return googles && (host.startsWith('maps.') || u.pathname.startsWith('/maps'));
}

const mapUrlField = z.union([
  z.literal(''),
  z
    .url({ protocol: /^https$/ })
    .max(500)
    .refine(isMapsLink, 'must be a link copied from Google Maps'),
]);
const weeklyOffsField = z.array(weekday).max(7);

const editable = {
  name,
  address,
  contact,
  operatingHours: operatingHours.default([]),
  weeklyOffs: weeklyOffsField.default([]),
  /** The state the branch is in: its staff pay that state's professional tax (docs/HRMS.md §10). */
  stateCode: stateCode.nullable().default(null),
  /** Where it is on Google Maps (a link copied from Maps), shown as "Map" on the branch list; blank for none. */
  mapUrl: mapUrlField.default(''),
};

/** With a state chosen, the address names it the same way. */
function withState<T extends { address?: z.infer<typeof address> }>(fields: T, code: StateCode | null | undefined): T {
  return code && fields.address ? { ...fields, address: { ...fields.address, state: STATES[code] } } : fields;
}

async function activeOrg(tx: FirebaseFirestore.Transaction, orgId: string) {
  const snap = await tx.get(db.doc(`orgs/${orgId}`));
  if (!snap.exists) throw errors.notFound('Organisation');
  if (snap.get('status') !== 'ACTIVE') throw errors.conflict('ORG_INACTIVE', 'This organisation is not active.');
  return snap;
}

/**
 * Creates a branch. Its type follows the organization (corporate → company
 * owned, franchise → franchise). Branch codes are unique within the org and
 * never reused, reserved via orgs/{o}/branchCodes/{code}.
 */
export const create = command('branches-create', z.strictObject({ orgId: id, code, ...editable }), async ({ actor, input, requestId }, tx) => {
  await actor.require('branches.manage', input.orgId, undefined, tx);
  const org = await activeOrg(tx, input.orgId);
  const codeRef = db.doc(`orgs/${input.orgId}/branchCodes/${input.code}`);
  if ((await tx.get(codeRef)).exists) {
    throw errors.conflict('BRANCH_CODE_TAKEN', `Branch code ${input.code} is already used in this organisation.`, 'code');
  }
  const ref = db.collection(`orgs/${input.orgId}/branches`).doc();
  const { orgId, ...fields } = input;
  const branch = {
    ...withState(fields, fields.stateCode),
    orgId,
    type: org.get('type') === 'FRANCHISE' ? 'FRANCHISE' : 'COMPANY_OWNED',
    timeZone: 'Asia/Kolkata',
    status: branchMachine.start('ACTIVE'),
  };
  tx.create(codeRef, { branchId: ref.id });
  tx.create(ref, { ...branch, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, orgId, {
    action: 'branch.create',
    entityType: 'branch',
    entityId: ref.id,
    branchId: ref.id,
    after: branch,
  });
  return { branchId: ref.id };
});

const partial = z.strictObject({
  orgId: id,
  branchId: id,
  name: editable.name.optional(),
  address: address.optional(),
  contact: contact.optional(),
  operatingHours: operatingHours.optional(),
  // Without their defaults: a change that leaves them out keeps them as they are.
  weeklyOffs: weeklyOffsField.optional(),
  stateCode: stateCode.nullable().optional(),
  mapUrl: mapUrlField.optional(),
});

/** "March 2026" for "2026-03". */
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Edits branch details. Code, type and org are immutable. A new state changes the professional tax of the branch's
 * payroll: its draft runs are marked to be prepared again, and the change is refused while a run waits for approval
 * (its payslips carry the old state's tax, and sending it back would not make anyone prepare it again), as payroll
 * refuses any change that feeds a submitted run.
 */
export const update = command('branches-update', partial, async ({ actor, input, requestId }, tx) => {
  await actor.require('branches.manage', input.orgId, input.branchId, tx);
  const ref = db.doc(`orgs/${input.orgId}/branches/${input.branchId}`);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Branch');
  if (snap.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be edited.');
  const { orgId, branchId, ...changes } = input;
  // A new address names the state chosen for the branch, now or before, so the two never disagree.
  const chosen = changes.stateCode !== undefined ? changes.stateCode : (stateCode.safeParse(snap.get('stateCode')).data ?? null);
  const set: Record<string, unknown> = Object.fromEntries(Object.entries(withState(changes, chosen)).filter(([, v]) => v !== undefined));
  if (!Object.keys(set).length) throw errors.invalid('Nothing to update.');
  if (changes.stateCode && !changes.address) set['address.state'] = STATES[changes.stateCode];
  // The state payroll goes by, before and after: the one chosen, else the one the address names (core/states.ts).
  const stateBefore = branchState(snap.data());
  const stateAfter = branchState({ stateCode: chosen, address: { state: set['address.state'] ?? (set.address as { state?: string } | undefined)?.state ?? snap.get('address.state') } });
  const runs = stateBefore !== stateAfter ? await tx.get(db.collection(`orgs/${orgId}/payrollRuns`).where('branchId', '==', branchId)) : null;
  const waiting = runs?.docs.find((r) => r.get('status') === 'SUBMITTED');
  if (waiting) throw errors.conflict('RUN_LOCKED', `Payroll for ${monthLabel(waiting.get('month') as string)} is waiting for approval. Approve it or send it back before changing the branch's state.`);
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, snap.get(k) ?? null]));
  tx.update(ref, { ...set, updatedAt: FieldValue.serverTimestamp() });
  for (const run of runs?.docs ?? []) {
    // Approved runs keep their figures: their payslips record the state they were worked out for.
    if (run.get('status') === 'DRAFT' || run.get('status') === 'PREPARING') tx.update(run.ref, { stale: true, version: FieldValue.increment(1) });
  }
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, orgId, {
    action: 'branch.update',
    entityType: 'branch',
    entityId: branchId,
    branchId,
    before,
    after: set,
  });
  return { branchId };
});

type Query = FirebaseFirestore.Query;

/**
 * Work that must be finished or moved before a branch is archived, with the
 * words used when the archive is refused. Status lists are written out here
 * rather than imported so the organization module does not reach into the
 * modules that own these records (docs/MODULES.md).
 */
const OPEN_WORK: { key: string; words: string; find: (orgId: string, branchId: string) => Query }[] = [
  {
    key: 'subscriptions',
    words: 'active or unpaid subscriptions',
    find: (o, b) => db.collection(`orgs/${o}/subscriptions`).where('branchId', '==', b).where('status', 'in', ['ACTIVE', 'PENDING_PAYMENT']),
  },
  { key: 'loans', words: 'books out on loan', find: (o, b) => db.collection(`orgs/${o}/loans`).where('branchId', '==', b).where('status', '==', 'ACTIVE') },
  { key: 'deposits', words: 'deposits held', find: (o, b) => db.collection(`orgs/${o}/depositAccounts`).where('branchId', '==', b).where('balanceMinor', '>', 0) },
  {
    key: 'copies',
    words: 'copies at the branch',
    find: (o, b) => db.collection(`orgs/${o}/copies`).where('currentBranchId', '==', b).where('status', 'in', ['AVAILABLE', 'RESERVED', 'ISSUED', 'IN_TRANSIT', 'UNDER_INSPECTION', 'DAMAGED']),
  },
  {
    key: 'deliveries',
    words: 'open deliveries',
    find: (o, b) => db.collection(`orgs/${o}/deliveries`).where('branchId', '==', b).where('status', 'in', ['REQUESTED', 'OUT', 'RETURNING']),
  },
  {
    key: 'transfersOut',
    words: 'transfers going out',
    find: (o, b) => db.collection(`orgs/${o}/transfers`).where('fromBranchId', '==', b).where('status', 'in', ['DRAFT', 'IN_TRANSIT']),
  },
  {
    key: 'transfersIn',
    words: 'transfers coming in',
    find: (o, b) => db.collection(`orgs/${o}/transfers`).where('toBranchId', '==', b).where('status', 'in', ['DRAFT', 'IN_TRANSIT']),
  },
  {
    key: 'staff',
    words: 'staff still working there',
    find: (o, b) => db.collection(`orgs/${o}/employees`).where('branchId', '==', b).where('status', 'in', ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING']),
  },
  { key: 'paymentLinks', words: 'payment links not yet paid', find: (o, b) => db.collection(`orgs/${o}/paymentRequests`).where('branchId', '==', b).where('status', '==', 'OPEN') },
  // Cancelled here but not closed at Razorpay (billing/requests.ts `cancelAtGateway`, tried again nightly): it can
  // still be paid, and the payment would arrive for an archived branch.
  {
    key: 'cancelledLinks',
    words: 'cancelled payment links Razorpay has not closed yet',
    find: (o, b) => db.collection(`orgs/${o}/paymentRequests`).where('branchId', '==', b).where('gatewayCancelFailedAt', '>', Timestamp.fromMillis(0)),
  },
  // Money still on its way: refunds waiting for a second person (D40), and Razorpay refunds not yet settled.
  {
    key: 'refundRequests',
    words: 'refunds waiting for approval',
    find: (o, b) => db.collection(`orgs/${o}/refundRequests`).where('branchId', '==', b).where('status', '==', 'REQUESTED'),
  },
  {
    key: 'refunds',
    words: 'refunds still on their way through Razorpay',
    find: (o, b) => db.collection(`orgs/${o}/payments`).where('branchId', '==', b).where('purpose', '==', 'REFUND').where('status', 'in', ['PROCESSING', 'PENDING']),
  },
];

/** Joins "a", "b" and "c" the way a person would say them. */
function listed(words: string[]): string {
  return words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * What still stands in the way of archiving a branch, counted. The console
 * shows it, with links, before the archive is confirmed (docs/DECISIONS.md D43).
 */
export const openWork = query('branches-openWork', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('branches.manage', input.orgId, input.branchId);
  const branch = await db.doc(`orgs/${input.orgId}/branches/${input.branchId}`).get();
  if (!branch.exists) throw errors.notFound('Branch');
  const counts = await Promise.all(OPEN_WORK.map(async (w) => (await w.find(input.orgId, input.branchId).count().get()).data().count));
  const open = Object.fromEntries(OPEN_WORK.map((w, i) => [w.key, counts[i] ?? 0])) as Record<string, number>;
  return { open, clear: counts.every((c) => c === 0) };
});

/**
 * Archives a branch (soft delete: history stays). Refused while the branch
 * still has open work (OPEN_WORK above): it is finished or moved first.
 */
export const archive = command('branches-archive', z.strictObject({ orgId: id, branchId: id, reason }), async ({ actor, input, requestId }, tx) => {
  await actor.require('branches.manage', input.orgId, input.branchId, tx);
  const ref = db.doc(`orgs/${input.orgId}/branches/${input.branchId}`);
  const [snap, ...found] = await Promise.all([tx.get(ref), ...OPEN_WORK.map((w) => tx.get(w.find(input.orgId, input.branchId).limit(1)))]);
  if (!snap.exists) throw errors.notFound('Branch');
  if (snap.get('status') === 'ARCHIVED') throw errors.conflict('BRANCH_ARCHIVED', 'This branch is already archived.');
  const status = branchMachine.assert(snap.get('status'), 'ARCHIVED', { subject: 'This branch' });
  const remaining = OPEN_WORK.filter((_, i) => !found[i]?.empty).map((w) => w.words);
  if (remaining.length) {
    throw errors.conflict('BRANCH_HAS_OPEN_WORK', `This branch still has ${listed(remaining)}. Finish or move them first; the archive step lists them.`);
  }
  tx.update(ref, { status, archivedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'branch.archive',
    entityType: 'branch',
    entityId: input.branchId,
    branchId: input.branchId,
    before: { status: snap.get('status') },
    after: { status: 'ARCHIVED' },
    reason: input.reason,
  });
  return { branchId: input.branchId };
});

/**
 * Brings an archived branch back (it opens again, or was archived by mistake), with a reason. Its code, numbering,
 * settings and history are as they were; its staff are given roles there again under Users.
 */
export const restore = command('branches-restore', z.strictObject({ orgId: id, branchId: id, reason }), async ({ actor, input, requestId }, tx) => {
  await actor.require('branches.manage', input.orgId, input.branchId, tx);
  const ref = db.doc(`orgs/${input.orgId}/branches/${input.branchId}`);
  const [snap] = await Promise.all([tx.get(ref), activeOrg(tx, input.orgId)]);
  if (!snap.exists) throw errors.notFound('Branch');
  if (snap.get('status') === 'ACTIVE') throw errors.conflict('NOT_ARCHIVED', 'This branch is open already: it is not archived.');
  const status = branchMachine.assert(snap.get('status'), 'ACTIVE', { subject: 'This branch' });
  tx.update(ref, { status, restoredAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'branch.restore',
    entityType: 'branch',
    entityId: input.branchId,
    branchId: input.branchId,
    before: { status: snap.get('status') },
    after: { status },
    reason: input.reason,
  });
  return { branchId: input.branchId };
});
