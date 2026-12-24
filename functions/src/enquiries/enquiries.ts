// The console's enquiries (docs/ENQUIRIES.md): the branch's list, one enquiry with its follow-ups, adding and editing
// them, moving them along (contacted, visit booked, lost), follow-ups and the day's list, and the figures per source
// and per member of staff. Turning one into a member is in convert.ts.
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { controlRef, enquiryListsOf, isOn } from '../core/control.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { everyBranch } from '../core/everyBranch.js';
import { asTried, cachedModules, stateAt } from '../core/modules.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { cachedDoc } from '../core/readCache.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { type EnquiryStatus, enquiryMachine, followUpMachine } from '../machines/enquiries.js';
import {
  choiceField,
  type Doer,
  dueOnField,
  type Enquiry,
  enquiriesCol,
  enquiryRef,
  enquiryRow,
  followUpsCol,
  isOpenStatus,
  millis,
  OPEN_STATUSES,
  type Owner,
  ownersAt,
  personFields,
  phoneOf,
  readActiveBranch,
  readOwner,
  readPlanName,
  type Referrer,
  writeFollowUp,
  writeNewEnquiry,
  writeStats,
} from './model.js';

const today = () => dateKeyIST(new Date());
const doer = (actor: { uid: string; email: string | null }, requestId?: string): Doer => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** The enquiry, read in the transaction (NOT_FOUND when there is none). */
export async function loadEnquiry(tx: Transaction, orgId: string, enquiryId: string) {
  const snap = await tx.get(enquiryRef(orgId, enquiryId));
  if (!snap.exists) throw errors.notFound('Enquiry');
  return { snap, e: snap.data() as Enquiry };
}

/** Refuses a choice that isn't in the organisation's list, or is switched off there (Master Control → Enquiries). */
async function checkChoice(tx: Transaction, orgId: string, list: 'sources' | 'lostReasons', key: string): Promise<void> {
  if (isOn(enquiryListsOf(await tx.get(controlRef(orgId)))[list], key)) return;
  if (list === 'sources') throw errors.invalid('Choose where they heard of the library from the list.', 'source');
  throw errors.invalid('Choose why they did not join from the list.', 'lostReason');
}

/** The open follow-ups of an enquiry (reads). */
const openFollowUps = (tx: Transaction, orgId: string, enquiryId: string) => tx.get(followUpsCol(orgId).where('enquiryId', '==', enquiryId).where('status', '==', 'OPEN'));

/** The earliest of the follow-ups still to do, after the changes the caller makes (`gone`: closed now; `added`: new). */
function nextOf(open: DocumentSnapshot[], gone: string[], added: { id: string; dueOn: string }[] = []) {
  const left = [...open.filter((d) => !gone.includes(d.id)).map((d) => ({ id: d.id, dueOn: d.get('dueOn') as string })), ...added];
  left.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id.localeCompare(b.id));
  return left[0] ?? null;
}

/** Closes the follow-ups still open (the enquiry joined or was lost): they leave the day's list. Writes only. */
export function cancelFollowUps(tx: Transaction, open: DocumentSnapshot[], action: string, actorUid: string) {
  for (const f of open) {
    tx.update(f.ref, { status: followUpMachine.assert(f.get('status') as string, 'CANCELLED', { action }), doneAt: FieldValue.serverTimestamp(), doneBy: actorUid });
  }
}

/** The member named by their card number (a referrer staff typed in), or INVALID_INPUT at `referrerCode`. */
async function readReferrer(tx: Transaction, orgId: string, code: string): Promise<Referrer | null> {
  if (!code) return null;
  const found = await tx.get(db.collection(`orgs/${orgId}/members`).where('code', '==', code.toUpperCase()).limit(1));
  const m = found.docs[0];
  if (!m || m.get('status') === 'CLOSED') throw errors.invalid('No member has this membership number.', 'referrerCode');
  return { memberId: m.id, name: String(m.get('fullName') ?? ''), code: String(m.get('code') ?? ''), branchId: String(m.get('homeBranchId') ?? '') };
}

/**
 * Who else already asked with this phone number (open enquiries anywhere in the organization) or is a member with it:
 * DUPLICATE_ENQUIRY, unless the caller said to add it anyway. It names the person only when the caller may see that
 * enquiry (its own branch's); another branch's is refused in the reason's own words. Reads only.
 */
async function refuseDuplicate(tx: Transaction, actor: Actor, orgId: string, phone: string | null, selfId: string | null) {
  if (!phone) return;
  const [same, member] = await Promise.all([tx.get(enquiriesCol(orgId).where('phone', '==', phone).limit(20)), tx.get(db.doc(`orgs/${orgId}/phoneIndex/${phone}`))]);
  const open = same.docs.filter((d) => d.id !== selfId && isOpenStatus(d.get('status') as string));
  for (const d of open) {
    if (await actor.can('enquiries.view', orgId, d.get('branchId') as string, tx)) {
      throw errors.conflict('DUPLICATE_ENQUIRY', `${String(d.get('name'))} already asked with this mobile number, and that enquiry is still open. Open it instead, or add this one anyway.`, 'phone');
    }
  }
  if (open.length) throw errors.conflict('DUPLICATE_ENQUIRY', 'Someone with this mobile number already has an open enquiry at another branch. Ask that branch, or add this one anyway.', 'phone');
  if (member.exists) throw errors.conflict('DUPLICATE_ENQUIRY', 'A member already has this mobile number. Find them under Members, or add this enquiry anyway.', 'phone');
}

/** What the step after the commit tells: the new owner, when someone else gave them the enquiry. */
interface Told {
  enquiryId: string;
  branchId: string;
  name: string;
  tell: string | null;
}

async function tellOwner(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell) return;
  await notifyNew(
    [
      {
        uid: r.tell,
        notice: {
          orgId: ctx.orgId,
          kind: 'enquiry.assigned',
          title: `Enquiry for you to follow up: ${r.name}`,
          body: 'You were given this enquiry.',
          link: `${LINKS.enquiries}/${r.enquiryId}`,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      },
    ],
    ctx.uid,
  );
}

// ------------------------------------------------------------------ reading

const LIST_VIEWS = ['OPEN', 'ALL', ...enquiryMachine.states] as const;

/** The branch's enquiries, newest first: those still open (the standard), all, or one status. */
export const list = query(
  'enquiries-list',
  // `branchId` null: every branch ("All branches" in the top bar, D181), for someone with every branch; only
  // enquiries of branches where Enquiries is On.
  z.strictObject({ orgId: id, branchId: id.nullable(), view: z.enum(LIST_VIEWS).default('OPEN'), limit: z.number().int().min(1).max(500).default(200) }),
  async ({ actor, input }) => {
    const shows = input.branchId ? null : await everyBranch(actor, input.orgId, 'enquiries.view', 'enquiries');
    if (input.branchId) await actor.require('enquiries.view', input.orgId, input.branchId);
    let q: FirebaseFirestore.Query = enquiriesCol(input.orgId);
    if (input.branchId) q = q.where('branchId', '==', input.branchId);
    if (input.view === 'OPEN') q = q.where('status', 'in', [...OPEN_STATUSES]);
    else if (input.view !== 'ALL') q = q.where('status', '==', input.view);
    const snap = await q.orderBy('createdAt', 'desc').limit(input.limit).get();
    const shown = shows ? snap.docs.filter((d) => shows(d.get('branchId') as string)) : snap.docs;
    return { items: shown.map(enquiryRow) };
  },
);

/** What the enquiry form offers at a branch: who may be given enquiries, and the plans to be interested in. */
export const form = query('enquiries-form', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('enquiries.view', input.orgId, input.branchId);
  const [owners, plans] = await Promise.all([ownersAt(input.orgId, input.branchId), db.collection(`orgs/${input.orgId}/plans`).where('status', '==', 'ACTIVE').get()]);
  return { owners, plans: plans.docs.map((p) => ({ id: p.id, name: String(p.get('name') ?? '') })).sort((a, b) => a.name.localeCompare(b.name)) };
});

/** One enquiry with its follow-ups, and others with the same mobile number that the caller may see. */
export const get = query('enquiries-get', z.strictObject({ orgId: id, enquiryId: id }), async ({ actor, input }) => {
  const snap = await enquiryRef(input.orgId, input.enquiryId).get();
  // Another branch's enquiry reads as not found: whether it exists is not theirs to know.
  if (!snap.exists || !(await actor.can('enquiries.view', input.orgId, snap.get('branchId') as string))) {
    actor.recordDecision();
    throw errors.notFound('Enquiry');
  }
  const e = snap.data() as Enquiry;
  const [followUps, same, member] = await Promise.all([
    followUpsCol(input.orgId).where('enquiryId', '==', snap.id).orderBy('dueOn', 'desc').limit(100).get(),
    e.phone ? enquiriesCol(input.orgId).where('phone', '==', e.phone).limit(20).get() : Promise.resolve(null),
    e.phone && !e.member ? db.doc(`orgs/${input.orgId}/phoneIndex/${e.phone}`).get() : Promise.resolve(null),
  ]);
  const others = [];
  for (const d of same?.docs ?? []) {
    if (d.id !== snap.id && (await actor.can('enquiries.view', input.orgId, d.get('branchId') as string))) {
      others.push({ id: d.id, name: String(d.get('name') ?? ''), branchId: d.get('branchId') as string, status: d.get('status') as EnquiryStatus, createdAt: millis(d.get('createdAt')) });
    }
  }
  const memberId = member?.exists ? (member.get('memberId') as string) : null;
  const found = memberId ? await db.doc(`orgs/${input.orgId}/members/${memberId}`).get() : null;
  // Named only to someone who may see that member, at their own home branch.
  const memberSnap = found?.exists && (await actor.can('members.view', input.orgId, found.get('homeBranchId') as string)) ? found : null;
  return {
    enquiry: enquiryRow(snap),
    followUps: followUps.docs.map((f) => ({
      id: f.id,
      dueOn: f.get('dueOn') as string,
      note: String(f.get('note') ?? ''),
      status: f.get('status') as string,
      outcome: String(f.get('outcome') ?? ''),
      doneAt: millis(f.get('doneAt')),
    })),
    samePhone: others,
    /** A member with this number, when the caller may see them at their home branch (link it instead of registering them again). */
    memberWithPhone: memberSnap?.exists ? { id: memberSnap.id, code: String(memberSnap.get('code') ?? ''), name: String(memberSnap.get('fullName') ?? '') } : null,
  };
});

/** Overdue follow-ups the day's list shows at most: the latest ones (the oldest wait on their enquiries). */
export const DUE_OVERDUE_MAX = 300;
/** Today's follow-ups the day's list shows at most. */
const DUE_TODAY_MAX = 500;

/**
 * The follow-ups due today and overdue at a branch, earliest first (all, or only the caller's). Today's are read on
 * their own and the overdue ones latest first, so however long the backlog, today's are always on the list;
 * `moreOverdue` says older ones were left off.
 */
/** `branchId` null: every branch (D181), for someone with every branch; only where Enquiries is On. */
export const due = query('enquiries-due', z.strictObject({ orgId: id, branchId: id.nullable(), mine: z.boolean().default(false) }), async ({ actor, input }) => {
  const shows = input.branchId ? null : await everyBranch(actor, input.orgId, 'enquiries.view', 'enquiries');
  if (input.branchId) await actor.require('enquiries.view', input.orgId, input.branchId);
  const on = today();
  let open: FirebaseFirestore.Query = followUpsCol(input.orgId);
  if (input.branchId) open = open.where('branchId', '==', input.branchId);
  open = open.where('status', '==', 'OPEN');
  if (input.mine) open = open.where('owner.uid', '==', actor.uid);
  const [todays, overdue] = await Promise.all([
    open.where('dueOn', '==', on).limit(DUE_TODAY_MAX).get(),
    open
      .where('dueOn', '<', on)
      .orderBy('dueOn', 'desc')
      .limit(DUE_OVERDUE_MAX + 1)
      .get(),
  ]);
  const late = overdue.docs.slice(0, DUE_OVERDUE_MAX).reverse();
  const items = [...late, ...todays.docs]
    .filter((f) => !shows || shows(f.get('branchId') as string))
    .map((f) => ({
      id: f.id,
      branchId: f.get('branchId') as string,
      enquiryId: f.get('enquiryId') as string,
      name: String(f.get('name') ?? ''),
      phone: (f.get('phone') as string | null) ?? null,
      owner: (f.get('owner') as Owner | null) ?? null,
      dueOn: f.get('dueOn') as string,
      note: String(f.get('note') ?? ''),
      overdue: (f.get('dueOn') as string) < on,
    }));
  return { today: on, items, moreOverdue: overdue.size > DUE_OVERDUE_MAX };
});

/** The first month of the last `n` months, this one included (YYYY-MM; `on` is a day, YYYY-MM-DD). */
export function firstMonth(n: number, on = today()): string {
  const [y, m] = on.slice(0, 7).split('-').map(Number);
  const total = y * 12 + (m - 1) - (n - 1);
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

type Tally = { created: number; assigned: number; joined: number; lost: number };
const zero = (): Tally => ({ created: 0, assigned: 0, joined: 0, lost: 0 });

/**
 * How enquiries that came in over the last months turned out, per source and per member of staff: how many came in
 * (or were given to them), joined and were lost. For one branch, or (no `branchId`) every branch where the module is
 * On, with access to all of them (the router then needs it On at one branch at least; the figures of branches where
 * it is off are left out).
 */
export const overview = query(
  'enquiries-overview',
  z.strictObject({ orgId: id, branchId: id.optional(), months: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]).default(3) }),
  async ({ actor, input }) => {
    await actor.require('enquiries.view', input.orgId, input.branchId ?? ALL_BRANCHES);
    const from = firstMonth(input.months);
    let q = db.collection(`orgs/${input.orgId}/enquiryStats`).where('month', '>=', from);
    if (input.branchId) q = q.where('branchId', '==', input.branchId);
    const [snap, raw, control] = await Promise.all([q.get(), input.branchId ? null : cachedModules(input.orgId), cachedDoc(controlRef(input.orgId))]);
    // Upcoming counts for a Super Admin, as the router lets them through (D94).
    const switches = raw && actor.isSuperAdmin ? asTried(raw) : raw;
    // Every choice in the organisation's list (those switched off too), then any other the figures hold.
    const sources = new Map<string, Tally>(enquiryListsOf(control).sources.map((c) => [c.key, zero()]));
    const owners = new Map<string, Tally & { name: string }>();
    for (const d of snap.docs) {
      if (switches && stateAt(switches, 'enquiries', d.get('branchId') as string) !== 'ON') continue;
      for (const [k, v] of Object.entries((d.get('sources') as Record<string, Partial<Tally>> | undefined) ?? {})) {
        const t = sources.get(k) ?? zero();
        t.created += v.created ?? 0;
        t.joined += v.joined ?? 0;
        t.lost += v.lost ?? 0;
        sources.set(k, t);
      }
      for (const [uid, v] of Object.entries((d.get('owners') as Record<string, Partial<Tally> & { name?: string }> | undefined) ?? {})) {
        const t = owners.get(uid) ?? { ...zero(), name: '' };
        t.assigned += v.assigned ?? 0;
        t.joined += v.joined ?? 0;
        t.lost += v.lost ?? 0;
        if (v.name) t.name = v.name;
        owners.set(uid, t);
      }
    }
    const rate = (t: Tally, of: number) => (of > 0 ? Math.round((t.joined / of) * 1000) / 10 : null);
    const bySource = [...sources].map(([source, t]) => ({ source, created: t.created, joined: t.joined, lost: t.lost, open: t.created - t.joined - t.lost, rate: rate(t, t.created) }));
    const total = bySource.reduce((a, s) => ({ ...a, created: a.created + s.created, joined: a.joined + s.joined, lost: a.lost + s.lost }), zero());
    return {
      from,
      months: input.months,
      total: { created: total.created, joined: total.joined, lost: total.lost, open: total.created - total.joined - total.lost, rate: rate(total, total.created) },
      bySource,
      byOwner: [...owners]
        .filter(([, t]) => t.assigned > 0)
        .map(([uid, t]) => ({ uid, name: t.name || 'Staff member', assigned: t.assigned, joined: t.joined, lost: t.lost, rate: rate(t, t.assigned) }))
        .sort((a, b) => b.joined - a.joined || a.name.localeCompare(b.name)),
    };
  },
);

// ------------------------------------------------------------------ adding and editing

/** Adds an enquiry at a branch (staff: a walk-in, a call…), with its first follow-up if one is set. */
export const create = command(
  'enquiries-create',
  z.strictObject({
    orgId: id,
    branchId: id,
    source: choiceField('Choose where they heard of the library from the list.'),
    ...personFields,
    ownerUid: id.nullable().default(null),
    /** For a referral: the referring member's membership number. */
    referrerCode: z.string().trim().max(40).default(''),
    followUpOn: dueOnField.nullable().default(null),
    followUpNote: z.string().trim().max(300).default(''),
    /** Add it even though the number is someone else's enquiry, or a member's (DUPLICATE_ENQUIRY). */
    allowDuplicate: z.boolean().default(false),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('enquiries.manage', input.orgId, input.branchId, tx);
    await checkChoice(tx, input.orgId, 'sources', input.source);
    const phone = phoneOf(input.phone);
    if (!phone && !input.email) throw errors.invalid('Give a mobile number or an email address, so someone can get back to them.', 'phone');
    if (input.followUpOn && input.followUpOn < today()) throw errors.invalid("A follow-up can't be due before today.", 'followUpOn');
    await readActiveBranch(tx, input.orgId, input.branchId);
    const owner = await readOwner(tx, input.orgId, input.branchId, input.ownerUid);
    const planName = await readPlanName(tx, input.orgId, input.interests.planId);
    const referrer = await readReferrer(tx, input.orgId, input.referrerCode);
    if (!input.allowDuplicate) await refuseDuplicate(tx, actor, input.orgId, phone, null);
    const { enquiryId } = writeNewEnquiry(
      tx,
      {
        orgId: input.orgId,
        branchId: input.branchId,
        source: input.source,
        name: input.name,
        phone,
        email: input.email,
        interests: { ...input.interests, planName },
        notes: input.notes,
        owner,
        referrer,
        origin: null,
      },
      doer(actor, requestId),
      { followUpOn: input.followUpOn, followUpNote: input.followUpNote },
    );
    return { enquiryId, branchId: input.branchId, name: input.name, tell: owner && owner.uid !== actor.uid ? owner.uid : null } satisfies Told;
  },
  tellOwner,
);

/** Changes an enquiry's details, where they heard of the library, or who follows it up. */
export const update = command(
  'enquiries-update',
  z.strictObject({
    orgId: id,
    enquiryId: id,
    /** The version the page showed (CHANGED_MEANWHILE when someone changed it since). */
    version: z.number().int().min(0),
    source: choiceField('Choose where they heard of the library from the list.'),
    ...personFields,
    ownerUid: id.nullable().default(null),
    allowDuplicate: z.boolean().default(false),
  }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, e } = await loadEnquiry(tx, input.orgId, input.enquiryId);
    await actor.require('enquiries.manage', input.orgId, e.branchId, tx);
    if ((e.version ?? 0) !== input.version) throw errors.conflict('CHANGED_MEANWHILE');
    // A choice switched off since stays on the enquiry that has it; a new one must be in use.
    if (input.source !== e.source) await checkChoice(tx, input.orgId, 'sources', input.source);
    const phone = phoneOf(input.phone);
    if (!phone && !input.email) throw errors.invalid('Give a mobile number or an email address, so someone can get back to them.', 'phone');
    const owner = input.ownerUid === e.owner?.uid ? e.owner : await readOwner(tx, input.orgId, e.branchId, input.ownerUid);
    const planName = input.interests.planId === e.interests?.planId ? (e.interests?.planName ?? null) : await readPlanName(tx, input.orgId, input.interests.planId);
    // A joined enquiry's number is the member's business: only a still-open one is checked against others.
    if (!input.allowDuplicate && phone !== e.phone && isOpenStatus(e.status)) await refuseDuplicate(tx, actor, input.orgId, phone, snap.id);
    const copied = owner?.uid !== e.owner?.uid || input.name !== e.name || phone !== e.phone;
    const open = copied ? await openFollowUps(tx, input.orgId, snap.id) : null;
    const after = { source: input.source, name: input.name, phone, email: input.email, interests: { ...input.interests, planName }, notes: input.notes, owner };
    tx.update(snap.ref, { ...after, version: (e.version ?? 0) + 1, updatedAt: FieldValue.serverTimestamp() });
    // The follow-ups still to do carry the name, number and owner (the day's list, its reminders, "mine").
    for (const f of open?.docs ?? []) tx.update(f.ref, { owner, name: input.name, phone });
    writeStats(tx, input.orgId, e, e, { ...e, ...after });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'enquiry.update',
      entityType: 'enquiry',
      entityId: snap.id,
      branchId: e.branchId,
      before: { source: e.source, name: e.name, phone: e.phone, email: e.email, owner: e.owner?.uid ?? null },
      after: { source: after.source, name: after.name, phone: after.phone, email: after.email, owner: owner?.uid ?? null },
    });
    const tell = owner && owner.uid !== e.owner?.uid && owner.uid !== actor.uid ? owner.uid : null;
    return { enquiryId: snap.id, branchId: e.branchId, name: input.name, tell } satisfies Told;
  },
  tellOwner,
);

// ------------------------------------------------------------------ moving it along

/**
 * Moves an enquiry along: contacted, visit booked (with the day, which becomes a follow-up), lost (with the reason),
 * or back to contacted (a lost one asking again). Joined comes only from making them a member (convert.ts).
 */
export const setStatus = command(
  'enquiries-setStatus',
  z.strictObject({
    orgId: id,
    enquiryId: id,
    status: z.enum(['CONTACTED', 'VISIT_BOOKED', 'LOST']),
    lostReason: choiceField('Choose why they did not join from the list.').nullable().default(null),
    note: z.string().trim().max(500).default(''),
    /** For a booked visit: the day they are coming (a follow-up for that day). */
    visitOn: dueOnField.nullable().default(null),
  }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, e } = await loadEnquiry(tx, input.orgId, input.enquiryId);
    await actor.require('enquiries.manage', input.orgId, e.branchId, tx);
    if (e.status === 'JOINED') throw errors.conflict('ENQUIRY_CLOSED', `${e.name} is already a member. Unlink the member first to change this enquiry.`);
    const status = enquiryMachine.assert(e.status, input.status, { action: 'enquiry.status' });
    if (status === 'LOST' && !input.lostReason) throw errors.invalid('Choose why they did not join.', 'lostReason');
    if (status === 'LOST') await checkChoice(tx, input.orgId, 'lostReasons', input.lostReason!);
    if (input.visitOn && input.visitOn < today()) throw errors.invalid("The visit can't be before today.", 'visitOn');
    const open = await openFollowUps(tx, input.orgId, snap.id);
    // Lost: its follow-ups leave the day's list.
    const closing = status === 'LOST' ? open.docs : [];
    const visit = status === 'VISIT_BOOKED' && input.visitOn ? followUpsCol(input.orgId).doc() : null;
    if (visit) {
      writeFollowUp(
        tx,
        input.orgId,
        visit.id,
        { enquiryId: snap.id, branchId: e.branchId, name: e.name, phone: e.phone, owner: e.owner, dueOn: input.visitOn!, note: input.note || 'Visit booked' },
        actor.uid,
      );
    }
    cancelFollowUps(tx, closing, 'enquiry.status', actor.uid);
    const next = nextOf(
      open.docs,
      closing.map((d) => d.id),
      visit ? [{ id: visit.id, dueOn: input.visitOn! }] : [],
    );
    const after = {
      status,
      lostReason: status === 'LOST' ? input.lostReason : null,
      lostNote: status === 'LOST' ? input.note : '',
    };
    tx.update(snap.ref, { ...after, nextFollowUp: next, version: (e.version ?? 0) + 1, statusAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    writeStats(tx, input.orgId, e, e, { ...e, status });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'enquiry.status',
      entityType: 'enquiry',
      entityId: snap.id,
      branchId: e.branchId,
      before: { status: e.status },
      after: { status, ...(status === 'LOST' ? { lostReason: input.lostReason, note: input.note } : {}), ...(visit ? { visitOn: input.visitOn } : {}) },
    });
    return { enquiryId: snap.id, status };
  },
);

// ------------------------------------------------------------------ follow-ups

/** Sets a follow-up for an open enquiry on a day (today or later), with what to do. */
export const addFollowUp = command(
  'enquiries-addFollowUp',
  z.strictObject({ orgId: id, enquiryId: id, dueOn: dueOnField, note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, e } = await loadEnquiry(tx, input.orgId, input.enquiryId);
    await actor.require('enquiries.manage', input.orgId, e.branchId, tx);
    if (!isOpenStatus(e.status)) throw errors.conflict('ENQUIRY_CLOSED');
    if (input.dueOn < today()) throw errors.invalid("A follow-up can't be due before today.", 'dueOn');
    const open = await openFollowUps(tx, input.orgId, snap.id);
    const ref = followUpsCol(input.orgId).doc();
    writeFollowUp(tx, input.orgId, ref.id, { enquiryId: snap.id, branchId: e.branchId, name: e.name, phone: e.phone, owner: e.owner, dueOn: input.dueOn, note: input.note }, actor.uid);
    tx.update(snap.ref, { nextFollowUp: nextOf(open.docs, [], [{ id: ref.id, dueOn: input.dueOn }]), version: (e.version ?? 0) + 1, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'enquiry.addFollowUp',
      entityType: 'enquiry',
      entityId: snap.id,
      branchId: e.branchId,
      after: { followUpId: ref.id, dueOn: input.dueOn, note: input.note },
    });
    return { enquiryId: snap.id, followUpId: ref.id };
  },
);

/**
 * Marks a follow-up done with what came of it (a new enquiry is then "contacted"), and sets the next one if there is
 * one. FOLLOW_UP_DONE when it was done (or closed) already.
 */
export const doneFollowUp = command(
  'enquiries-doneFollowUp',
  z.strictObject({
    orgId: id,
    followUpId: id,
    outcome: z.string().trim().min(2, 'Say what came of it.').max(500),
    next: z
      .strictObject({ dueOn: dueOnField, note: z.string().trim().max(300).default('') })
      .nullable()
      .default(null),
  }),
  async ({ actor, input, requestId }, tx) => {
    const fSnap = await tx.get(followUpsCol(input.orgId).doc(input.followUpId));
    if (!fSnap.exists) throw errors.notFound('Follow-up');
    const branchId = fSnap.get('branchId') as string;
    await actor.require('enquiries.manage', input.orgId, branchId, tx);
    if (fSnap.get('status') !== 'OPEN') throw errors.conflict('FOLLOW_UP_DONE');
    const { snap, e } = await loadEnquiry(tx, input.orgId, fSnap.get('enquiryId') as string);
    if (input.next && !isOpenStatus(e.status)) throw errors.conflict('ENQUIRY_CLOSED');
    if (input.next && input.next.dueOn < today()) throw errors.invalid("A follow-up can't be due before today.", 'next.dueOn');
    const open = await openFollowUps(tx, input.orgId, snap.id);
    tx.update(fSnap.ref, {
      status: followUpMachine.assert('OPEN', 'DONE', { action: 'enquiry.followUpDone' }),
      outcome: input.outcome,
      doneAt: FieldValue.serverTimestamp(),
      doneBy: actor.uid,
    });
    const nextRef = input.next ? followUpsCol(input.orgId).doc() : null;
    if (nextRef && input.next) {
      writeFollowUp(tx, input.orgId, nextRef.id, { enquiryId: snap.id, branchId, name: e.name, phone: e.phone, owner: e.owner, dueOn: input.next.dueOn, note: input.next.note }, actor.uid);
    }
    // Someone got back to them: a new enquiry has been contacted.
    const status = e.status === 'NEW' ? enquiryMachine.assert('NEW', 'CONTACTED', { action: 'enquiry.followUpDone' }) : e.status;
    tx.update(snap.ref, {
      status,
      ...(status !== e.status ? { statusAt: FieldValue.serverTimestamp() } : {}),
      nextFollowUp: nextOf(open.docs, [fSnap.id], nextRef && input.next ? [{ id: nextRef.id, dueOn: input.next.dueOn }] : []),
      version: (e.version ?? 0) + 1,
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (status !== e.status) writeStats(tx, input.orgId, e, e, { ...e, status });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'enquiry.followUpDone',
      entityType: 'enquiry',
      entityId: snap.id,
      branchId,
      before: { status: e.status },
      after: { followUpId: fSnap.id, outcome: input.outcome, status, next: input.next?.dueOn ?? null },
    });
    return { enquiryId: snap.id, status, nextFollowUpId: nextRef?.id ?? null };
  },
);
