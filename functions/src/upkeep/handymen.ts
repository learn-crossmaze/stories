// The organisation's handymen (docs/FACILITY.md §5; D162): plumbers, electricians, carpenters and others called for
// small jobs, with their phones, what they do, the branches they are called to and their usual rate. A task is given to
// one from the list (tasks.ts). The rate is seen and set only with `upkeep.rates`; one mobile number is one handyman,
// through an index document created in the same transaction.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { type Actor, ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { handymanMachine } from '../machines/branchOps.js';
import { normalizePhone } from '../members/model.js';
import { type Handyman, handymanMobileRef, handymenCol } from './model.js';

/** What handymen do, as LITMUS's list with a library's own; a keeper may add their own words too. */
export const HANDYMAN_TAGS = ['PLUMBER', 'ELECTRICIAN', 'CARPENTER', 'AC', 'PEST_CONTROL', 'PAINTER', 'MASON', 'CLEANING', 'IT_CCTV', 'FIRE_SAFETY', 'BIKE_MECHANIC', 'OTHER'] as const;
const LIST_LIMIT = 500;

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
/** The scope a permission is tested at for a handyman's branches: each of them, or all branches for one called anywhere. */
const scopes = (branchIds: string[]) => (branchIds.includes(ALL_BRANCHES) ? [undefined] : branchIds);

/** Whether the caller holds `perm` at every branch the handyman is called to (all branches for one called anywhere). */
async function holdsForAll(actor: Actor, perm: 'upkeep.handymen' | 'upkeep.rates', orgId: string, branchIds: string[], tx?: Transaction) {
  for (const b of scopes(branchIds)) {
    if (b === undefined) {
      const { perms, branchIds: mine } = await actor.permissions(orgId, tx);
      if (!perms.has(perm) || !mine.includes(ALL_BRANCHES)) return false;
    } else if (!(await actor.can(perm, orgId, b, tx))) return false;
  }
  return true;
}

/** The mobile number as stored (+91…), refused in plain words at its field when it isn't one. */
function mobileOf(raw: string, path: string) {
  const phone = normalizePhone(raw);
  if (!phone) throw errors.invalid('Enter a valid mobile number, e.g. 98765 43210.', path);
  return phone;
}

const tag = z.string().trim().min(2).max(40);
const saveSchema = z.strictObject({
  orgId: id,
  /** Null: a new handyman. */
  handymanId: id.nullable().default(null),
  name: z.string().trim().min(2, "Enter the handyman's name.").max(80),
  mobile: z.string().trim().max(20),
  otherPhone: z.string().trim().max(20).default(''),
  tags: z.array(tag).max(12).default([]),
  /** The branches they are called to, or ['*'] for any branch. */
  branchIds: z
    .array(z.union([id, z.literal(ALL_BRANCHES)]))
    .min(1, 'Choose at least one branch.')
    .max(100),
  /** Null: unchanged (those without `upkeep.rates` never send it). */
  rate: z.string().trim().max(120).nullable().default(null),
  notes: z.string().trim().max(500).default(''),
});

/** Adds a handyman to the list, or changes one (the keeper of handymen at every branch they are, and will be, called to). */
export const save = command('upkeep-handymanSave', saveSchema, async ({ actor, input, requestId }, tx) => {
  const branchIds = input.branchIds.includes(ALL_BRANCHES) ? [ALL_BRANCHES] : [...new Set(input.branchIds)].sort();
  const ref = input.handymanId ? handymenCol(input.orgId).doc(input.handymanId) : handymenCol(input.orgId).doc();
  const snap = input.handymanId ? await tx.get(ref) : null;
  if (snap && !snap.exists) throw errors.notFound('Handyman');
  const before = snap ? (snap.data() as Handyman) : null;
  if (!(await holdsForAll(actor, 'upkeep.handymen', input.orgId, branchIds, tx))) throw errors.forbidden();
  if (before && !(await holdsForAll(actor, 'upkeep.handymen', input.orgId, before.branchIds, tx))) throw errors.forbidden();
  if (input.rate !== null && !(await holdsForAll(actor, 'upkeep.rates', input.orgId, branchIds, tx))) throw errors.forbidden('Only those who see handymen’s rates can set one.');
  const mobile = mobileOf(input.mobile, 'mobile');
  const otherPhone = input.otherPhone ? mobileOf(input.otherPhone, 'otherPhone') : '';
  const index = handymanMobileRef(input.orgId, mobile);
  const taken = before?.mobile === mobile ? null : await tx.get(index);
  if (taken?.exists && taken.get('handymanId') !== ref.id) throw errors.conflict('HANDYMAN_MOBILE_TAKEN', undefined, 'mobile');
  const values = {
    name: input.name,
    mobile,
    otherPhone,
    tags: [...new Set(input.tags)],
    branchIds,
    rate: input.rate ?? before?.rate ?? '',
    notes: input.notes,
  };
  if (before) {
    tx.update(ref, { ...values, updatedAt: FieldValue.serverTimestamp() });
    if (before.mobile !== mobile) tx.delete(handymanMobileRef(input.orgId, before.mobile));
  } else {
    tx.create(ref, { ...values, status: handymanMachine.start('ACTIVE'), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  }
  if (taken) tx.set(index, { handymanId: ref.id });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: before ? 'handyman.update' : 'handyman.add',
    entityType: 'handyman',
    entityId: ref.id,
    branchId: null,
    before: before ? { name: before.name, mobile: before.mobile, tags: before.tags, branchIds: before.branchIds, rate: before.rate } : null,
    after: { name: values.name, mobile, tags: values.tags, branchIds, rate: values.rate },
  });
  return { handymanId: ref.id };
});

/** Stops calling a handyman (with a reason), or calls them again; the tasks they did keep their name. */
export const setStatus = command(
  'upkeep-handymanStatus',
  z.strictObject({ orgId: id, handymanId: id, to: z.enum(['ACTIVE', 'STOPPED']), reason: reason.nullable().default(null) }),
  async ({ actor, input, requestId }, tx) => {
    const ref = handymenCol(input.orgId).doc(input.handymanId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Handyman');
    const h = snap.data() as Handyman;
    if (!(await holdsForAll(actor, 'upkeep.handymen', input.orgId, h.branchIds, tx))) throw errors.forbidden();
    if (h.status === input.to) throw errors.conflict('NOT_PENDING', input.to === 'STOPPED' ? 'This handyman is already not called.' : 'This handyman is already on the list.');
    if (input.to === 'STOPPED' && !input.reason) throw errors.invalid('Please give a reason.', 'reason');
    const status = handymanMachine.assert(h.status, input.to);
    tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: input.to === 'STOPPED' ? 'handyman.stop' : 'handyman.resume',
      entityType: 'handyman',
      entityId: ref.id,
      branchId: null,
      reason: input.reason ?? undefined,
      before: { status: h.status },
      after: { status },
    });
    return { handymanId: ref.id, status };
  },
);

/**
 * The handymen called to a branch (those for any branch too), by name: for those who keep the list or give tasks out
 * there. Their usual rate only for those who see rates at the branch.
 */
export const list = query('upkeep-handymen', z.strictObject({ orgId: id, branchId: id, stopped: z.boolean().default(false) }), async ({ actor, input }) => {
  const keeper = await actor.can('upkeep.handymen', input.orgId, input.branchId);
  if (!keeper && !(await actor.can('upkeep.manage', input.orgId, input.branchId))) throw errors.forbidden();
  const rates = await actor.can('upkeep.rates', input.orgId, input.branchId);
  const snap = await handymenCol(input.orgId).where('branchIds', 'array-contains-any', [input.branchId, ALL_BRANCHES]).limit(LIST_LIMIT).get();
  const { perms, branchIds: mine } = await actor.permissions(input.orgId);
  const allBranches = mine.includes(ALL_BRANCHES);
  return {
    keeper,
    rates,
    handymen: snap.docs
      .map((d) => ({ handymanId: d.id, ...(d.data() as Handyman) }))
      .filter((h) => input.stopped || h.status === 'ACTIVE')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((h) => ({
        handymanId: h.handymanId,
        name: h.name,
        mobile: h.mobile,
        otherPhone: h.otherPhone,
        tags: h.tags,
        branchIds: h.branchIds,
        anyBranch: h.branchIds.includes(ALL_BRANCHES),
        rate: rates ? h.rate : null,
        notes: h.notes,
        status: h.status,
        /** Whether the caller may change this one (they keep handymen at every branch it is called to). */
        mayEdit: keeper && perms.has('upkeep.handymen') && (allBranches || h.branchIds.every((b) => b !== ALL_BRANCHES && coversBranch(mine, b))),
      })),
  };
});
