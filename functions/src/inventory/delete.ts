import type { Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { bookNumber, branchPatterns, planCounterRollback } from '../core/numbering.js';
import type { Actor } from '../core/rbac.js';
import { deleteConfirm, type DeletePlan, type RecordDeleted, RecordDelete } from '../core/recordDelete.js';
import { id } from '../core/schemas.js';
import { copyRef } from './copyOps.js';

// Delete a copy added by mistake (Super Admins; core/recordDelete.ts, docs/LIBRARY.md): a copy received twice, or
// with the wrong title. Only a copy nothing has happened to with members: never lent, reserved for anyone or sent to
// another branch, and in no transfer being drawn up. With it go its history and its barcode's index entry, so the
// barcode can be used again. A copy that has been used is written off instead (lost, retired), as before. Copies keep
// no stored files.

/** Most history entries a copy's delete reads; reaching it refuses the delete as too large. */
const MAX_EVENTS = 200;
/** Transfers being drawn up that are looked through for the copy (each lists its copies inside it). */
const MAX_DRAFTS = 200;
/** A copy in one of these is with a member or on its way somewhere. */
const BUSY = new Set(['ISSUED', 'RESERVED', 'IN_TRANSIT']);

async function planCopyDelete(tx: Transaction, actor: Actor, orgId: string, copyId: string): Promise<RecordDelete> {
  // Only those who may delete records anywhere in the organization learn whether this one exists.
  await actor.require('records.delete', orgId, undefined, tx);
  const snap = await tx.get(copyRef(orgId, copyId));
  if (!snap.exists) throw errors.notFound('Copy');
  const owning = snap.get('owningBranchId') as string;
  const current = (snap.get('currentBranchId') as string | undefined) ?? owning;
  await actor.require('records.delete', orgId, owning, tx);
  if (current !== owning) await actor.require('records.delete', orgId, current, tx);
  const code = (snap.get('code') as string | undefined) ?? copyId;
  const barcode = snap.get('barcode') as string | undefined;
  const [branch, book, loans, reservations, drafts, events, barcodeEntry] = await Promise.all([
    tx.get(db.doc(`orgs/${orgId}/branches/${owning}`)),
    tx.get(db.doc(`books/${snap.get('bookId') as string}`)),
    tx.get(db.collection(`orgs/${orgId}/loans`).where('copyId', '==', copyId).limit(1)),
    tx.get(db.collection(`orgs/${orgId}/reservations`).where('allocatedCopyId', '==', copyId).limit(1)),
    tx.get(db.collection(`orgs/${orgId}/transfers`).where('status', '==', 'DRAFT').limit(MAX_DRAFTS)),
    tx.get(db.collection(`${snap.ref.path}/events`).limit(MAX_EVENTS)),
    barcode ? tx.get(db.doc(`orgs/${orgId}/barcodes/${barcode}`)) : Promise.resolve(null),
  ]);
  const d = new RecordDelete(code, (snap.get('bookTitle') as string | undefined) ?? code, owning);

  const status = snap.get('status') as string;
  if (BUSY.has(status) || snap.get('activeLoanId') || snap.get('activeReservationId') || snap.get('transferId')) {
    d.block('RECORD_IN_USE', 'status', 1, 'This copy is lent, held for a member or on its way to another branch, so it is kept.');
  }
  if (!loans.empty) d.block('RECORD_IN_USE', 'loans', loans.size, 'This copy has been lent, so it is kept. Retire it instead.');
  if (!reservations.empty) d.block('RECORD_IN_USE', 'reservations', reservations.size, 'This copy was held for a member, so it is kept. Retire it instead.');
  const inDraft = drafts.docs.filter((t) => ((t.get('items') as { copyId: string }[] | undefined) ?? []).some((i) => i.copyId === copyId));
  if (inDraft.length) d.block('RECORD_IN_USE', 'transfers', inDraft.length, 'This copy is in a transfer being drawn up. Take it out of the transfer first.');
  if (drafts.size >= MAX_DRAFTS) d.tooMany();
  // Its history names a member, a loan, a reservation or a transfer: it has been used, even if nothing is open now.
  const used = events.docs.filter((e) => {
    const ref = e.get('ref') as Record<string, unknown> | null | undefined;
    return !!ref && ['loanId', 'memberId', 'reservationId', 'transferId', 'deliveryId'].some((k) => ref[k]);
  });
  if (used.length) d.block('RECORD_IN_USE', 'history', used.length, 'This copy has been lent, held or sent between branches, so it is kept. Retire it instead.');
  // Received against a purchase order: the order counts it as delivered and its bill may have paid for it.
  const order = snap.get('purchaseOrder') as { number?: string } | null | undefined;
  if (order) d.block('RECORD_IN_USE', 'purchaseOrder', 1, `This copy was received against purchase order ${order.number ?? ''}, which counts it, so it is kept. Retire it instead.`);

  d.remove('copy', [snap.ref]).removeFound('events', events, MAX_EVENTS);
  if (barcodeEntry?.exists && barcodeEntry.get('copyId') === copyId) d.remove('barcode', [barcodeEntry.ref]);

  // The copy's number comes back only if it was the last one issued for this title at its branch.
  const created = snap.get('createdAt') as FirebaseFirestore.Timestamp | undefined;
  if (created && branch.exists && book.exists) {
    d.numberCounter(
      await planCounterRollback(tx, {
        kind: 'copy',
        pattern: branchPatterns(branch).copy,
        values: { BRANCH: branch.get('code') as string, BOOK: bookNumber(book) },
        base: `orgs/${orgId}/counters`,
        at: created.toDate(),
        code,
        bookCode: (snap.get('bookCode') as string | undefined) ?? (book.get('code') as string),
      }),
    );
  }
  return d;
}

const target = { orgId: id, copyId: id };

/** What deleting a copy would remove, or why it can't be deleted. Changes nothing. */
export const deletePlan = query('copies-deletePlan', z.strictObject(target), async ({ actor, input }): Promise<DeletePlan> => {
  return db.runTransaction(async (tx) => (await planCopyDelete(tx, actor, input.orgId, input.copyId)).plan(), { readOnly: true });
});

/** Deletes a copy added by mistake, with its history and barcode; its number comes back if it was the last issued. */
export const deleteCopy = command(
  'copies-delete',
  z.strictObject({ ...target, ...deleteConfirm }),
  async ({ actor, input, requestId }, tx): Promise<RecordDeleted & { copyId: string }> => {
    const d = await planCopyDelete(tx, actor, input.orgId, input.copyId);
    const plan = d.plan();
    const done = d.write(tx, input.confirm);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'copy.delete',
      entityType: 'copy',
      entityId: input.copyId,
      branchId: plan.branchId,
      reason: input.reason,
      before: { code: plan.number, bookTitle: plan.name, removed: Object.fromEntries(plan.removes.map((r) => [r.key, r.count])) },
      after: { deleted: true, numberReused: plan.numberReused },
    });
    return { ...done, copyId: input.copyId };
  },
);
