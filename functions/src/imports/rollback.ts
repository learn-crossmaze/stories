import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';

import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { transition } from '../inventory/copyOps.js';
import { notesCol } from '../members/notes.js';
import { type RowResult, rowThrew, type RunBy, MAX_TRIES } from './apply.js';
import { plainReader, type Reader, txReader } from './check.js';
import { batchRef, type Cells, fingerprint, type ImportKind, rowKey, rowRef, SERVER_TIMES } from './model.js';
import { importKeyRef } from '../members/model.js';

// Rolling an import back (docs/IMPORT.md §5): only while nothing has happened to what it brought in. Each record must
// read as the import wrote it (its fingerprint), and nothing may hang off it since: a member with a plan, a loan, a
// payment, a deposit, notes or a child member of their own; a plan with a loan on it; a deposit with another entry; a
// loan returned. The check runs on every row first and refuses the rollback when any row is held (the batch stays
// imported, the report lists why); then each row is undone in its own transaction, checked again, and a row changed
// in between is kept (and listed).

/**
 * Why a row's records can't be rolled back, or null when nothing happened to them since the import. `undoing`: asked
 * just before the row is undone (else at the check of every row that comes first).
 */
export async function rowBlocker(orgId: string, batchId: string, kind: ImportKind, result: RowResult, r: Reader = plainReader, undoing = false): Promise<string | null> {
  switch (kind) {
    case 'MEMBERS':
      return memberBlocker(orgId, batchId, result, r, undoing);
    case 'SUBSCRIPTIONS':
      return subscriptionBlocker(orgId, result, r);
    case 'DEPOSITS':
      return depositBlocker(orgId, batchId, result, r);
    case 'LOANS':
      return loanBlocker(orgId, result, r);
  }
}

const memberRef = (orgId: string, memberId: string) => db.doc(`orgs/${orgId}/members/${memberId}`);
const byMember = (orgId: string, col: string, memberId: string) => db.collection(`orgs/${orgId}/${col}`).where('memberId', '==', memberId).limit(1);

async function memberBlocker(orgId: string, batchId: string, res: RowResult, r: Reader, undoing: boolean): Promise<string | null> {
  const snap = await r.get(memberRef(orgId, res.memberId));
  if (!snap.exists) return 'The member was deleted since.';
  const code = snap.get('code') as string;
  if (fingerprint(snap.data(), SERVER_TIMES) !== res.fp) return `Member ${code} was changed since the import (details, plan, loans or status).`;
  const linked = await Promise.all(
    ['payments', 'paymentRequests', 'subscriptions', 'loans', 'reservations', 'deliveries', 'exchanges', 'depositAdjustments'].map(
      async (col) => [col, (await r.query(byMember(orgId, col, res.memberId))).empty] as const,
    ),
  );
  const used = linked.find(([, empty]) => !empty);
  if (used) return `Member ${code} has ${used[0].replace(/([A-Z])/g, ' $1').toLowerCase()} in StoryMaze since the import.`;
  const [deposit, notes, wards] = await Promise.all([
    r.get(db.doc(`orgs/${orgId}/depositAccounts/${res.memberId}`)),
    r.query(notesCol(orgId, res.memberId).limit(1)),
    r.query(db.collection(`orgs/${orgId}/members`).where('guardian.memberId', '==', res.memberId).limit(50)),
  ]);
  if (deposit.exists) return `Member ${code} has a deposit in StoryMaze since the import.`;
  if (!notes.empty) return `Notes were written on member ${code} since the import.`;
  // At the check, their children brought in by this same import don't hold them back: those are undone first (the
  // import brought them in after the adults). When the guardian's turn comes, any child still there was kept (it changed
  // in between), and a guardian is never removed from under a member who stays.
  if (wards.docs.some((w) => w.get('imported.batchId') !== batchId)) return `Member ${code} is the guardian of a member added since the import.`;
  const kept = undoing ? wards.docs[0] : undefined;
  if (kept) return `Member ${code} is the guardian of member ${kept.get('code') as string}, who was kept.`;
  return null;
}

async function subscriptionBlocker(orgId: string, res: RowResult, r: Reader): Promise<string | null> {
  const [sub, member, loans, payments] = await Promise.all([
    r.get(db.doc(`orgs/${orgId}/subscriptions/${res.subscriptionId}`)),
    r.get(memberRef(orgId, res.memberId)),
    r.query(db.collection(`orgs/${orgId}/loans`).where('subscriptionId', '==', res.subscriptionId).limit(1)),
    r.query(db.collection(`orgs/${orgId}/payments`).where('subscriptionId', '==', res.subscriptionId).limit(1)),
  ]);
  if (!sub.exists || !member.exists) return 'The plan or its member was deleted since.';
  const code = member.get('code') as string;
  if (fingerprint(sub.data(), SERVER_TIMES) !== res.fp) return `The plan of member ${code} was changed since the import (upgraded, ended or edited).`;
  if (member.get('activeSubscriptionId') !== res.subscriptionId || member.get('nextSubscriptionId')) return `Member ${code} has renewed or changed plan since the import.`;
  if (!loans.empty) return `Books were lent on the plan of member ${code} since the import.`;
  if (!payments.empty) return `A payment was taken for the plan of member ${code} since the import.`;
  return null;
}

async function depositBlocker(orgId: string, batchId: string, res: RowResult, r: Reader): Promise<string | null> {
  const [account, lines, member] = await Promise.all([
    r.get(db.doc(`orgs/${orgId}/depositAccounts/${res.memberId}`)),
    r.query(db.collection(`orgs/${orgId}/depositAccounts/${res.memberId}/transactions`).limit(2)),
    r.get(memberRef(orgId, res.memberId)),
  ]);
  const code = (member.get('code') as string | undefined) ?? res.memberId;
  if (!account.exists) return `The deposit of member ${code} was removed since.`;
  if (account.get('status') !== 'OPEN' || lines.size !== 1 || lines.docs[0].get('reference.importBatchId') !== batchId) {
    return `The deposit of member ${code} was used, refunded or added to since the import.`;
  }
  return null;
}

async function loanBlocker(orgId: string, res: RowResult, r: Reader): Promise<string | null> {
  const [loan, copy] = await Promise.all([r.get(db.doc(`orgs/${orgId}/loans/${res.loanId}`)), r.get(db.doc(`orgs/${orgId}/copies/${res.copyId}`))]);
  if (!loan.exists || !copy.exists) return 'The loan or its copy was deleted since.';
  if (fingerprint(loan.data()) !== res.fp) return `Copy ${copy.get('code') as string} was returned or its loan changed since the import.`;
  if (copy.get('status') !== 'ISSUED' || copy.get('activeLoanId') !== res.loanId) return `Copy ${copy.get('code') as string} was moved since the import.`;
  return null;
}

/**
 * Whether a child this import brought in for the guardian `memberId` has a row still waiting to be tried again (its
 * undo threw, `rowThrew`): the guardian waits with them, rather than being kept for a child the next pass removes.
 * The child's row comes first in every pass (members under 18 are undone before the adults), so it settles first.
 */
async function wardWaiting(orgId: string, batchId: string, memberId: string, tx: Transaction): Promise<boolean> {
  const wards = await tx.get(db.collection(`orgs/${orgId}/members`).where('guardian.memberId', '==', memberId).limit(50));
  const ours = wards.docs.filter((w) => w.get('imported.batchId') === batchId).map((w) => rowRef(orgId, batchId, w.get('imported.row') as number));
  const rows = ours.length ? await tx.getAll(...ours) : [];
  return rows.some((r) => r.get('state') === 'DONE');
}

const COULD_NOT_UNDO = `StoryMaze could not roll this row back (it was tried ${MAX_TRIES} times), so it was kept.`;

/**
 * Whether the batch is still being rolled back by the rollback `run` (the batch's `run` when the slice read it). A
 * rollback a Super Admin stopped (imports-stop) undoes nothing more, and neither does it once started again: a slice
 * of the old one still running leaves the rows to the new one, which checks them all first.
 */
const rollingBack = (batch: DocumentSnapshot, run: string | undefined) => batch.get('status') === 'ROLLING_BACK' && batch.get('run') === run;

/**
 * Undoes one imported row (or keeps it, with why, when something happened to it since the check, or it can't be
 * undone), for the rollback `run` that read it.
 */
export async function undoRow(orgId: string, batchId: string, kind: ImportKind, by: RunBy, rowSnap: DocumentSnapshot, run: string | undefined): Promise<void> {
  try {
    await undoOne(orgId, batchId, kind, by, rowSnap, run);
  } catch (e) {
    await rowThrew(
      orgId,
      batchId,
      rowSnap.ref,
      e,
      ['DONE'],
      (why) => ({ state: 'KEPT', blocker: why }),
      COULD_NOT_UNDO,
      (b) => rollingBack(b, run),
    );
  }
}

async function undoOne(orgId: string, batchId: string, kind: ImportKind, by: RunBy, rowSnap: DocumentSnapshot, run: string | undefined): Promise<void> {
  await db.runTransaction(async (tx) => {
    const [row, batch] = await Promise.all([tx.get(rowSnap.ref), tx.get(batchRef(orgId, batchId))]);
    if (row.get('state') !== 'DONE' || !rollingBack(batch, run)) return;
    const res = row.get('result') as RowResult;
    const n = row.get('n') as number;
    const cells = (row.get('cells') ?? {}) as Cells;
    if (kind === 'MEMBERS' && (await wardWaiting(orgId, batchId, res.memberId, tx))) return;
    const blocker = await rowBlocker(orgId, batchId, kind, res, txReader(tx), true);
    // Reads for the writes below.
    const member = await tx.get(memberRef(orgId, res.memberId));
    const phone = kind === 'MEMBERS' ? (member.get('phone') as string | null) : null;
    const phoneEntry = phone ? await tx.get(db.doc(`orgs/${orgId}/phoneIndex/${phone}`)) : null;
    const copy = kind === 'LOANS' && res.copyId ? await tx.get(db.doc(`orgs/${orgId}/copies/${res.copyId}`)) : null;
    const lines = kind === 'DEPOSITS' ? await tx.get(db.collection(`orgs/${orgId}/depositAccounts/${res.memberId}/transactions`).limit(2)) : null;

    const progress = () => tx.update(batchRef(orgId, batchId), { 'progress.done': FieldValue.increment(1), heartbeatAt: FieldValue.serverTimestamp() });
    if (blocker) {
      tx.update(row.ref, { state: 'KEPT', blocker, at: FieldValue.serverTimestamp() });
      progress();
      return;
    }
    const ctx = { actorUid: by.uid, actorEmail: by.email };
    const entry = {
      branchId: (member.get('homeBranchId') as string | undefined) ?? null,
      memberId: res.memberId,
      before: { batchId, row: n, ...(res.code ? { code: res.code } : {}) },
      after: { removed: true },
    };
    switch (kind) {
      case 'MEMBERS':
        tx.delete(member.ref);
        if (phoneEntry?.exists && phoneEntry.get('memberId') === res.memberId) tx.delete(phoneEntry.ref);
        recordAudit(tx, ctx, orgId, { ...entry, action: 'member.importUndone', entityType: 'member', entityId: res.memberId });
        break;
      case 'SUBSCRIPTIONS':
        tx.delete(db.doc(`orgs/${orgId}/subscriptions/${res.subscriptionId}`));
        tx.update(member.ref, { ...(res.before ?? {}), updatedAt: FieldValue.serverTimestamp() });
        recordAudit(tx, ctx, orgId, { ...entry, action: 'subscription.importUndone', entityType: 'subscription', entityId: res.subscriptionId! });
        break;
      case 'DEPOSITS':
        for (const line of lines!.docs) tx.delete(line.ref);
        tx.delete(db.doc(`orgs/${orgId}/depositAccounts/${res.memberId}`));
        recordAudit(tx, ctx, orgId, { ...entry, action: 'deposit.importUndone', entityType: 'depositAccount', entityId: res.memberId });
        break;
      case 'LOANS':
        tx.delete(db.doc(`orgs/${orgId}/loans/${res.loanId}`));
        // Back where it was before the import: on its usual shelf, if it had one.
        transition(
          tx,
          copy!,
          'AVAILABLE',
          { activeLoanId: null, locationId: (copy!.get('lastLocationId') as string | undefined) ?? null, lifetimeLoans: FieldValue.increment(-1) },
          {
            type: 'IMPORT_UNDONE',
            actorUid: by.uid,
            note: 'Its imported loan was rolled back.',
            ref: { loanId: res.loanId ?? null, memberId: res.memberId, importBatchId: batchId },
          },
        );
        tx.update(member.ref, { activeLoanCount: FieldValue.increment(-1), lifetimeLoans: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
        recordAudit(tx, ctx, orgId, { ...entry, action: 'loan.importUndone', entityType: 'loan', entityId: res.loanId! });
        break;
    }
    tx.delete(importKeyRef(orgId, rowKey(kind, cells)));
    tx.update(row.ref, { state: 'ROLLED_BACK', blocker: FieldValue.delete(), at: FieldValue.serverTimestamp() });
    progress();
  });
}
