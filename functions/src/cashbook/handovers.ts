// Handing cash over to the accountant (docs/CASHBOOK.md §5). The branch hands an amount from its drawer to someone
// who receives cash for the organization (the cash book for all branches; never the giver): it leaves the drawer at
// once and is in transit until they count it. They confirm the amount they counted (a difference from what was
// handed over is flagged and both are told), or send it back; the branch may take it back before it is received.
// Sent back or taken back, it returns to the drawer with an entry of its own. Both people confirm: the giver by
// handing it over, the receiver by counting it.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { holdersInOrg, LINKS, notifyNew } from '../core/notify.js';
import { ALL_BRANCHES, type Actor, coversBranch, holds, type Membership } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { cashHandoverMachine, type CashHandoverStatus } from '../machines/cashbook.js';
import { dayInOf, heldOf, oldestLeftSince } from './held.js';
import { amount, cashBookRef, daysCol, type Doer, doerOf, handoverCounter, handoversCol, openBook, readActiveBranch, rupees } from './model.js';
import { cashSettingsOf, cashSettingsRef } from './settings.js';

/** Whether a membership may receive cash for the organization: the cash book, for all branches. */
const receivesCash = (m: Membership | null) => !!m && m.status === 'ACTIVE' && holds(m, 'cash.manage') && coversBranch(m.branchIds ?? [], ALL_BRANCHES);
const nameOf = (m: Membership) => m.displayName || m.email || 'Staff member';

/** Those a branch may hand cash over to: everyone who receives cash for the organization, except the caller. */
export const receivers = query('cash-receivers', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('cash.manage', input.orgId, input.branchId);
  const snap = await db.collectionGroup('memberships').where('orgId', '==', input.orgId).where('status', '==', 'ACTIVE').get();
  return {
    receivers: snap.docs
      .map((d) => d.data() as Membership)
      .filter((m) => receivesCash(m) && m.uid !== actor.uid)
      .map((m) => ({ uid: m.uid, name: nameOf(m) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
});

/** A handover as the console shows it. */
function handoverView(d: FirebaseFirestore.DocumentSnapshot) {
  return {
    handoverId: d.id,
    number: d.get('number') as string,
    branchId: d.get('branchId') as string,
    branchName: (d.get('branchName') as string | undefined) ?? '',
    amountMinor: d.get('amountMinor') as number,
    status: d.get('status') as CashHandoverStatus,
    from: d.get('from') as Doer,
    to: d.get('to') as Doer,
    note: (d.get('note') as string | undefined) ?? '',
    day: d.get('day') as string,
    countedMinor: (d.get('countedMinor') as number | null | undefined) ?? null,
    differenceMinor: (d.get('differenceMinor') as number | null | undefined) ?? null,
    flagged: d.get('flagged') === true,
    decidedBy: (d.get('decidedBy') as Doer | null | undefined) ?? null,
    decisionNote: (d.get('decisionNote') as string | undefined) ?? '',
    createdAt: (d.get('createdAt') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
    decidedAt: (d.get('decidedAt') as FirebaseFirestore.Timestamp | null | undefined)?.toDate().toISOString() ?? null,
  };
}

/**
 * A branch's handovers, newest first; without a branch, those waiting for the caller to receive them, from any branch
 * (for those who receive cash for the organization). The query asks only for the caller's, so handovers waiting for
 * someone else never fill the list before theirs.
 */
export const list = query('cash-handovers', z.strictObject({ orgId: id, branchId: id.optional() }), async ({ actor, input }) => {
  if (input.branchId) {
    await actor.require('cash.view', input.orgId, input.branchId);
    const snap = await handoversCol(input.orgId).where('branchId', '==', input.branchId).orderBy('createdAt', 'desc').limit(100).get();
    return { handovers: snap.docs.map(handoverView) };
  }
  await actor.require('cash.manage', input.orgId, ALL_BRANCHES);
  const snap = await handoversCol(input.orgId).where('to.uid', '==', actor.uid).where('status', '==', 'SUBMITTED').orderBy('createdAt', 'desc').limit(200).get();
  return { handovers: snap.docs.map(handoverView) };
});

/** What the step after a commit tells, and to whom. */
interface Told {
  handoverId: string;
  number: string;
  branchId: string;
  amountMinor: number;
  /** The other person: the receiver of a new handover, the giver of a decided one. */
  tell: string | null;
  kind: 'cash.handover' | 'cash.handoverReceived' | 'cash.handoverReturned' | null;
  differenceMinor?: number;
}

async function tell(r: Told, ctx: AfterContext<{ orgId: string }>) {
  const link = `${LINKS.cash}?tab=handovers`;
  const list: Parameters<typeof notifyNew>[0] = [];
  if (r.tell && r.kind) {
    const title =
      r.kind === 'cash.handover'
        ? `Cash handed over to you: ${rupees(r.amountMinor)} (${r.number})`
        : r.kind === 'cash.handoverReceived'
          ? `Your cash handover ${r.number} was received`
          : `Your cash handover ${r.number} was sent back`;
    const body =
      r.kind === 'cash.handover'
        ? 'Count it, then confirm the amount you counted.'
        : r.kind === 'cash.handoverReceived'
          ? r.differenceMinor
            ? `Counted ${rupees(r.amountMinor + r.differenceMinor)}: ${rupees(Math.abs(r.differenceMinor))} ${r.differenceMinor < 0 ? 'short' : 'over'}.`
            : `Counted ${rupees(r.amountMinor)}, as handed over.`
          : 'The cash is back in the drawer.';
    list.push({ uid: r.tell, notice: { orgId: ctx.orgId, kind: r.kind, title, body, link, key: ctx.requestId, branchId: r.branchId } });
  }
  if (r.differenceMinor) {
    const holders = await holdersInOrg(ctx.orgId, 'cash.manage');
    for (const uid of holders) {
      list.push({
        uid,
        notice: {
          orgId: ctx.orgId,
          kind: 'cash.difference',
          title: `Cash handover ${r.number} counted ${rupees(Math.abs(r.differenceMinor))} ${r.differenceMinor < 0 ? 'short' : 'over'}`,
          body: `Handed over ${rupees(r.amountMinor)}.`,
          link,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      });
    }
  }
  if (list.length) await notifyNew(list, ctx.uid);
}

/** Hands cash from the drawer over to someone who receives it for the organization. */
export const handOver = command(
  'cash-handOver',
  z.strictObject({ orgId: id, branchId: id, amountMinor: amount, toUid: id, note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    await actor.require('cash.manage', input.orgId, input.branchId, tx);
    if (input.toUid === actor.uid) throw errors.invalid("You can't hand cash over to yourself. Choose who receives it.", 'toUid');
    const [branch, receiverSnap, counter] = await Promise.all([
      readActiveBranch(tx, input.orgId, input.branchId),
      tx.get(db.doc(`users/${input.toUid}/memberships/${input.orgId}`)),
      reserveCounter(tx, handoverCounter(input.orgId, input.branchId)),
    ]);
    const receiver = receiverSnap.exists ? (receiverSnap.data() as Membership) : null;
    if (!receivesCash(receiver)) throw errors.invalid('Choose someone who receives cash for the organisation (the accountant).', 'toUid');
    const book = await openBook(tx, input.orgId, input.branchId);
    // The count of days held goes on from the oldest cash left in the drawer (held.ts): read the days it may have come
    // in since the drawer's start, and the limits, before anything is written. Days past the first 400 count as old.
    const since = book.state.heldSince ?? book.state.lastDay;
    const leftMinor = book.state.drawerMinor - input.amountMinor;
    const [settingsSnap, daySnaps] = await Promise.all([
      tx.get(cashSettingsRef(input.orgId)),
      leftMinor > 0 && since ? tx.get(daysCol(input.orgId).where('branchId', '==', input.branchId).where('day', '>=', since).orderBy('day').limit(400)) : Promise.resolve(null),
    ]);
    const heldSince = oldestLeftSince(daySnaps?.docs.map(dayInOf) ?? [], leftMinor, since);
    // Back under both limits: the last reminder is forgotten, so going over again is reminded the next morning.
    const under = !heldOf({ drawerMinor: leftMinor, heldSince, lastDay: book.state.lastDay }, cashSettingsOf(settingsSnap), book.today).toHandOver;
    const ref = handoversCol(input.orgId).doc();
    const number = `CH-${(branch.get('code') as string | undefined) ?? 'BR'}-${pad(counter.value, 4)}`;
    const from = doerOf(actor);
    const to = { uid: receiver!.uid, name: nameOf(receiver!) };
    const [posted] = book.post(
      [{ book: 'DRAWER', kind: 'HANDOVER', direction: 'OUT', amountMinor: input.amountMinor, note: `Handed over to ${to.name} (${number})`, links: { handover: { handoverId: ref.id, number } } }],
      from,
      { book: { inTransitMinor: FieldValue.increment(input.amountMinor), heldSince, ...(under ? { remindedOn: null } : {}) } },
    );
    counter.commit();
    tx.create(ref, {
      branchId: input.branchId,
      branchName: (branch.get('name') as string | undefined) ?? '',
      number,
      amountMinor: input.amountMinor,
      status: cashHandoverMachine.start('SUBMITTED'),
      from,
      to,
      note: input.note,
      day: posted.day,
      entryId: posted.entryId,
      // The drawer's start before this handover: taken back or sent back, the cash is as old as it was (backToDrawer).
      heldSinceBefore: since,
      countedMinor: null,
      differenceMinor: null,
      flagged: false,
      decidedBy: null,
      decidedAt: null,
      decisionNote: '',
      createdAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.handoverSubmit',
      entityType: 'cashHandover',
      entityId: ref.id,
      branchId: input.branchId,
      after: { number, amountMinor: input.amountMinor, to: to.name, status: 'SUBMITTED', day: posted.day },
    });
    return { handoverId: ref.id, number, branchId: input.branchId, amountMinor: input.amountMinor, tell: to.uid, kind: 'cash.handover' };
  },
  tell,
);

/** Reads a handover (reads only). */
async function waiting(tx: Transaction, orgId: string, handoverId: string) {
  const snap = await tx.get(handoversCol(orgId).doc(handoverId));
  if (!snap.exists) throw errors.notFound('Cash handover');
  return snap;
}

/** Refuses a handover already received, sent back or taken back (checked after who is asking). */
function stillWaiting(h: FirebaseFirestore.DocumentSnapshot) {
  if (h.get('status') !== 'SUBMITTED') throw errors.conflict('ALREADY_DECIDED', 'This handover was already received, sent back or taken back.');
}

/** Only the person it was handed to receives it or sends it back, while they still receive cash for the organization. */
async function requireReceiver(actor: Actor, orgId: string, h: FirebaseFirestore.DocumentSnapshot, tx: Transaction) {
  await actor.require('cash.manage', orgId, ALL_BRANCHES, tx);
  stillWaiting(h);
  if ((h.get('to') as Doer).uid !== actor.uid) throw errors.conflict('NOT_RECEIVER');
}

/** The receiver confirms the amount they counted; a difference from what was handed over is flagged (with a note). */
export const receive = command(
  'cash-receiveHandover',
  z.strictObject({ orgId: id, handoverId: id, countedMinor: z.number().int('must be in paise').min(0).max(1_000_000_000), note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const h = await waiting(tx, input.orgId, input.handoverId);
    await requireReceiver(actor, input.orgId, h, tx);
    const status = cashHandoverMachine.assert(h.get('status') as string, 'RECEIVED');
    const amountMinor = h.get('amountMinor') as number;
    const differenceMinor = input.countedMinor - amountMinor;
    if (differenceMinor !== 0 && input.note.length < 3) throw errors.invalid('The count differs from what was handed over: say what you found.', 'note');
    const branchId = h.get('branchId') as string;
    tx.update(h.ref, {
      status,
      countedMinor: input.countedMinor,
      differenceMinor,
      flagged: differenceMinor !== 0,
      decidedBy: doerOf(actor),
      decidedAt: FieldValue.serverTimestamp(),
      decisionNote: input.note,
    });
    tx.update(cashBookRef(input.orgId, branchId), { inTransitMinor: FieldValue.increment(-amountMinor), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.handoverReceive',
      entityType: 'cashHandover',
      entityId: h.id,
      branchId,
      before: { status: 'SUBMITTED', amountMinor },
      after: { status, countedMinor: input.countedMinor, differenceMinor, note: input.note || null },
    });
    return {
      handoverId: h.id,
      number: h.get('number') as string,
      branchId,
      amountMinor,
      tell: (h.get('from') as Doer).uid,
      kind: 'cash.handoverReceived',
      differenceMinor,
    };
  },
  tell,
);

/** Puts the cash of a handover back in the drawer: sent back by the receiver, or taken back by the branch. */
async function backToDrawer(actor: Actor, tx: Transaction, orgId: string, h: FirebaseFirestore.DocumentSnapshot, to: 'RETURNED' | 'WITHDRAWN', why: string, requestId: string) {
  const branchId = h.get('branchId') as string;
  const status = cashHandoverMachine.assert(h.get('status') as string, to);
  const amountMinor = h.get('amountMinor') as number;
  const number = h.get('number') as string;
  const book = await openBook(tx, orgId, branchId);
  // The cash coming back is as old as it was when it was handed over: the drawer counts from the older of its own start
  // and that one, so handing cash over and taking it back never restarts the count (a handover from before this was
  // kept has no start: it counts as new).
  const before = (h.get('heldSinceBefore') as string | null | undefined) ?? null;
  const current = book.state.drawerMinor > 0 ? (book.state.heldSince ?? book.state.lastDay) : null;
  const heldSince = [before, current].filter((d): d is string => !!d).sort()[0] ?? null;
  const [posted] = book.post(
    [
      {
        book: 'DRAWER',
        kind: 'HANDOVER_BACK',
        direction: 'IN',
        amountMinor,
        note: `${to === 'RETURNED' ? 'Sent back' : 'Taken back'}: ${why}`,
        links: { handover: { handoverId: h.id, number } },
      },
    ],
    doerOf(actor),
    { book: { inTransitMinor: FieldValue.increment(-amountMinor), ...(heldSince ? { heldSince } : {}) } },
  );
  tx.update(h.ref, { status, decidedBy: doerOf(actor), decidedAt: FieldValue.serverTimestamp(), decisionNote: why, backEntryId: posted.entryId });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, orgId, {
    action: to === 'RETURNED' ? 'cash.handoverReturn' : 'cash.handoverWithdraw',
    entityType: 'cashHandover',
    entityId: h.id,
    branchId,
    reason: why,
    before: { status: 'SUBMITTED' },
    after: { status, day: posted.day, drawerMinor: book.state.drawerMinor },
  });
  return { branchId, amountMinor, number };
}

/** The receiver sends a handover back (they did not get it, or it was not theirs to take): the cash is back in the drawer. */
export const sendBack = command(
  'cash-returnHandover',
  z.strictObject({ orgId: id, handoverId: id, reason }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const h = await waiting(tx, input.orgId, input.handoverId);
    await requireReceiver(actor, input.orgId, h, tx);
    const r = await backToDrawer(actor, tx, input.orgId, h, 'RETURNED', input.reason, requestId);
    return { handoverId: h.id, number: r.number, branchId: r.branchId, amountMinor: r.amountMinor, tell: (h.get('from') as Doer).uid, kind: 'cash.handoverReturned' };
  },
  tell,
);

/** The branch takes a handover back before it was received (it never left, or was handed to the wrong person). */
export const withdraw = command('cash-withdrawHandover', z.strictObject({ orgId: id, handoverId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const h = await waiting(tx, input.orgId, input.handoverId);
  await actor.require('cash.manage', input.orgId, h.get('branchId') as string, tx);
  stillWaiting(h);
  const r = await backToDrawer(actor, tx, input.orgId, h, 'WITHDRAWN', input.reason, requestId);
  return { handoverId: h.id, number: r.number };
});
