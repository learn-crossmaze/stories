// Action points raised in a branch's weekly review (docs/REVIEWS.md): something to do, with an owner and a due date,
// carried from one week's review to the next until it is marked done. The owner, when on the staff, is told.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { notifyNew } from '../core/notify.js';
import { id } from '../core/schemas.js';
import { reviewActionMachine } from '../machines/reviews.js';
import { actionsCol, actionView, dueField, type Owner, type Review, type ReviewAction, reviewLink, reviewRef, staffOwner, thisWeek, weekField } from './model.js';

const details = {
  text: z.string().trim().min(3, 'Please say what is to be done.').max(300),
  /** A member of staff (they are told), or none for someone named only (`ownerName`). */
  ownerUid: id.nullable().default(null),
  ownerName: z.string().trim().max(80).default(''),
  dueOn: dueField,
};

/** The owner: the member of staff chosen, or the name written. */
async function ownerOf(tx: FirebaseFirestore.Transaction, orgId: string, branchId: string, input: { ownerUid: string | null; ownerName: string }): Promise<Owner> {
  if (input.ownerUid) return staffOwner(tx, orgId, branchId, input.ownerUid);
  if (input.ownerName.length < 2) throw errors.invalid('Choose who will do it, or write their name.', 'ownerUid');
  return { uid: null, name: input.ownerName };
}

/** What the step after the commit needs to tell the owner. */
interface Told {
  actionId: string;
  branchId: string;
  week: string;
  text: string;
  dueOn: string;
  /** Who to tell: the owner, when on the staff and new to it (null: nobody). */
  tell: string | null;
}

/** Tells the owner (not the person who wrote it); keyed by the request, so a retry tells them once. */
async function tellOwner(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell) return;
  await notifyNew(
    [
      {
        uid: r.tell,
        notice: {
          orgId: ctx.orgId,
          kind: 'review.action',
          title: `Action point for you: ${r.text}`,
          body: `Due ${r.dueOn}, from the weekly review`,
          link: reviewLink(r.branchId, r.week),
          key: ctx.requestId,
          branchId: r.branchId,
        },
      },
    ],
    ctx.uid,
  );
}

/** Raises an action point in an open review. */
export const add = command(
  'reviews-addAction',
  z.strictObject({ orgId: id, branchId: id, week: weekField, ...details }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('reviews.manage', input.orgId, input.branchId, tx);
    const snap = await tx.get(reviewRef(input.orgId, input.branchId, input.week));
    if (!snap.exists) throw errors.notFound('Weekly review');
    const review = snap.data() as Review;
    if (review.status !== 'OPEN') throw errors.conflict('NOT_OPEN', 'This review is closed. Open it again to add action points.');
    const owner = await ownerOf(tx, input.orgId, input.branchId, input);
    if (input.dueOn < input.week) throw errors.invalid("The due date can't be before the week of the review.", 'dueOn');
    const ref = actionsCol(input.orgId).doc();
    const action: ReviewAction = {
      orgId: input.orgId,
      branchId: input.branchId,
      text: input.text,
      owner,
      dueOn: input.dueOn,
      status: reviewActionMachine.start('OPEN'),
      raisedWeek: input.week,
      doneWeek: null,
      note: '',
    };
    tx.create(ref, { ...action, createdAt: FieldValue.serverTimestamp(), createdBy: actor.uid, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'review.addAction',
      entityType: 'reviewAction',
      entityId: ref.id,
      branchId: input.branchId,
      after: { text: action.text, owner: owner.name, dueOn: action.dueOn, week: input.week },
    });
    const told: Told = { actionId: ref.id, branchId: input.branchId, week: input.week, text: action.text, dueOn: action.dueOn, tell: owner.uid };
    return { ...told, action: actionView(ref.id, action) };
  },
  tellOwner,
);

/** Changes what an action point says, who owns it or when it is due (ACTION_DONE once it is done: mark it not done first). */
export const update = command(
  'reviews-updateAction',
  z.strictObject({ orgId: id, actionId: id, ...details, note: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(actionsCol(input.orgId).doc(input.actionId));
    if (!snap.exists) throw errors.notFound('Action point');
    const a = snap.data() as ReviewAction;
    await actor.require('reviews.manage', input.orgId, a.branchId, tx);
    if (a.status === 'DONE') throw errors.conflict('ACTION_DONE');
    const owner = await ownerOf(tx, input.orgId, a.branchId, input);
    if (input.dueOn < a.raisedWeek) throw errors.invalid("The due date can't be before the week it was raised in.", 'dueOn');
    const after = { text: input.text, owner, dueOn: input.dueOn, note: input.note };
    tx.update(snap.ref, { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'review.updateAction',
      entityType: 'reviewAction',
      entityId: input.actionId,
      branchId: a.branchId,
      before: { text: a.text, owner: a.owner?.name ?? '', dueOn: a.dueOn, note: a.note ?? '' },
      after: { ...after, owner: owner.name },
    });
    // Told only when the action point is new to them.
    const tell = owner.uid && owner.uid !== a.owner?.uid ? owner.uid : null;
    const told: Told = { actionId: input.actionId, branchId: a.branchId, week: thisWeek(), text: input.text, dueOn: input.dueOn, tell };
    return { ...told, action: actionView(input.actionId, { ...a, ...after }) };
  },
  tellOwner,
);

/** Marks an action point done (in this week's review), or not done after all (it is carried over again). */
export const setDone = command(
  'reviews-setActionDone',
  z.strictObject({ orgId: id, actionId: id, done: z.boolean() }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(actionsCol(input.orgId).doc(input.actionId));
    if (!snap.exists) throw errors.notFound('Action point');
    const a = snap.data() as ReviewAction;
    await actor.require('reviews.manage', input.orgId, a.branchId, tx);
    const status = input.done
      ? reviewActionMachine.assert(a.status, 'DONE', { action: 'review.actionDone' })
      : reviewActionMachine.assert(a.status, 'OPEN', { action: 'review.actionUndone' });
    const doneWeek = input.done ? thisWeek() : null;
    tx.update(snap.ref, {
      status,
      doneWeek,
      doneAt: input.done ? FieldValue.serverTimestamp() : null,
      doneBy: input.done ? actor.uid : null,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: input.done ? 'review.actionDone' : 'review.actionUndone',
      entityType: 'reviewAction',
      entityId: input.actionId,
      branchId: a.branchId,
      before: { status: a.status },
      after: { status },
    });
    return { action: actionView(input.actionId, { ...a, status, doneWeek }) };
  },
);
