import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { AppError, errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { inOrder, readAll } from '../core/reads.js';
import { id, reason } from '../core/schemas.js';
import { type Copy, findManyByBarcode, loadCopy, transition } from '../inventory/copyOps.js';
import { depositAdjustmentMachine } from '../machines/billing.js';
import { loanMachine, reservationMachine } from '../machines/circulation.js';
import { loadMember } from '../members/members.js';
import type { Member } from '../members/model.js';
import { balanceOf, depositRef } from '../billing/ledger.js';
import { requireActiveTerm, type Term } from '../billing/term.js';
import { queueWhatsApp, rupeesText } from '../messaging/whatsapp.js';

const barcodeList = (max: number) =>
  z
    .array(z.string().trim().toUpperCase().min(4).max(32))
    .min(1)
    .max(max)
    .refine((b) => new Set(b).size === b.length, 'lists the same copy twice');

const barcodes = barcodeList(10);

/**
 * Books in one `circulation-return`: a pile from the drop box is bigger than what one member borrows.
 * Issue and exchange keep 10. (At 30 books of 30 members the call writes 211 documents, audit details included; a transaction takes 500.)
 */
export const RETURN_MAX = 30;
const returnBarcodes = barcodeList(RETURN_MAX);

// ------------------------------------------------------------------ shared read/write phases
//
// Circulation rules (BUSINESS_RULES 5–8): borrowing needs an active term; the
// plan's limit is on books held *at the same time* (loans + allocated holds);
// exchanges are unlimited; there is no due date and no fine — ever.

export interface IssuePlan {
  copies: { snap: DocumentSnapshot; copy: Copy; reservation: DocumentSnapshot | null }[];
}

// The read phases fetch every copy together (three reads however many books:
// the barcodes, the copies, then their holds or loans) and only then check
// them one by one in the order scanned, so the problem reported is always that
// of the first copy in the list that has one.

/** Two scanned strings can name one copy (its own barcode and its copy code): it is issued or returned once. */
function once(seen: Set<string>, snap: DocumentSnapshot) {
  if (seen.has(snap.id)) throw errors.invalid('The same copy is listed twice.');
  seen.add(snap.id);
}

/** docs/DECISIONS.md D11: in the MVP a member borrows and reserves at their home branch only (returns go anywhere). */
export function requireHomeBranch(member: Pick<Member, 'homeBranchId' | 'fullName'>, branchId: string) {
  if (member.homeBranchId !== branchId) {
    throw errors.conflict('NOT_HOME_BRANCH', `${member.fullName} is a member of another branch, and borrows and reserves there only.`);
  }
}

/**
 * The member and the term they borrow under at `branchId`; throws the reason borrowing is blocked, if any
 * (another branch than theirs, then the membership and plan).
 */
export async function readBorrower(tx: Transaction, orgId: string, memberId: string, branchId: string): Promise<{ member: Member; term: Term }> {
  const { member } = await loadMember(tx, orgId, memberId);
  requireHomeBranch(member, branchId);
  return { member, term: await requireActiveTerm(tx, orgId, member) };
}

export async function readIssue(tx: Transaction, orgId: string, branchId: string, memberId: string, codes: string[]): Promise<IssuePlan> {
  const found = await findManyByBarcode(tx, orgId, codes);
  // A held copy's reservation. (A held copy with none on record reads `reservations/null`, which is nobody's.)
  const held = found.flatMap((f) => (!(f instanceof AppError) && f.copy.status === 'RESERVED' ? [`${f.copy.activeReservationId}`] : []));
  const reservations = new Map(
    (
      await readAll(
        tx,
        held.map((r) => db.doc(`orgs/${orgId}/reservations/${r}`)),
      )
    ).map((r) => [r.id, r]),
  );

  const copies: IssuePlan['copies'] = [];
  const seen = new Set<string>();
  for (const f of found) {
    if (f instanceof AppError) throw f;
    const { snap, copy } = f;
    once(seen, snap);
    if (copy.currentBranchId !== branchId) throw errors.conflict('WRONG_BRANCH', `Copy ${copy.code} belongs on another branch's shelf.`);
    let reservation: DocumentSnapshot | null = null;
    if (copy.status === 'RESERVED') {
      reservation = reservations.get(`${copy.activeReservationId}`)!;
      if (reservation.get('memberId') !== memberId || reservation.get('status') !== 'ALLOCATED') {
        throw errors.conflict('RESERVED_FOR_OTHER', `Copy ${copy.code} is being held for another member.`);
      }
    } else if (copy.status !== 'AVAILABLE') {
      throw errors.conflict('COPY_NOT_AVAILABLE', `Copy ${copy.code} is not available (${copy.status.toLowerCase().replace('_', ' ')}).`);
    }
    copies.push({ snap, copy, reservation });
  }
  return { copies };
}

export function checkLimit(member: Member, term: Term, returning: number, plan: IssuePlan) {
  const fulfilled = plan.copies.filter((c) => c.reservation).length;
  const held = member.activeLoanCount - returning + plan.copies.length + (member.allocatedCount - fulfilled);
  if (held > term.max) {
    const holds = member.allocatedCount - fulfilled;
    throw errors.conflict(
      'LIMIT_REACHED',
      `The plan allows ${term.max} book${term.max === 1 ? '' : 's'} at a time. After this, ${member.fullName} would hold ${held}` +
        `${holds > 0 ? ` (including ${holds} reserved)` : ''}. Return a book first or choose fewer.`,
    );
  }
}

/** Book titles for a message: up to three, then "and N more". */
export const titles = (list: string[]) => (list.length <= 3 ? list.join(', ') : `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`);

/** Extra loan fields and whether to send the "books issued" message (home delivery sends its own). */
export interface IssueOptions {
  channel?: 'COUNTER' | 'DELIVERY';
  deliveryId?: string | null;
  notify?: boolean;
  /** An exchange: books coming back in the same step (their loans are closed by writeReturns) and exchanges to count. */
  returning?: number;
  exchanges?: number;
}

/**
 * Write phase: issues the planned copies — a loan per copy, copies ISSUED,
 * held reservations FULFILLED — and updates the member's counters once
 * (books out, holds used, lifetime loans/exchanges, a pending term rollover).
 */
export function writeIssue(
  tx: Transaction,
  orgId: string,
  branchId: string,
  member: Member,
  memberId: string,
  term: Term,
  plan: IssuePlan,
  actorUid: string,
  exchangeId: string | null,
  opts: IssueOptions = {},
) {
  const loanIds: string[] = [];
  for (const { snap, copy, reservation } of plan.copies) {
    const loanRef = db.collection(`orgs/${orgId}/loans`).doc();
    loanIds.push(loanRef.id);
    tx.create(loanRef, {
      memberId,
      memberCode: member.code,
      memberName: member.fullName,
      subscriptionId: term.snap.id,
      copyId: snap.id,
      copyCode: copy.code,
      bookId: copy.bookId,
      bookTitle: copy.bookTitle,
      branchId,
      status: loanMachine.start('ACTIVE'),
      channel: opts.channel ?? 'COUNTER',
      ...(opts.deliveryId ? { deliveryId: opts.deliveryId } : {}),
      issuedAt: FieldValue.serverTimestamp(),
      issuedBy: actorUid,
      returnedAt: null,
      returnedBy: null,
      returnBranchId: null,
      returnCondition: null,
      exchangeId,
      reservationId: reservation?.id ?? null,
    });
    transition(
      tx,
      snap,
      'ISSUED',
      {
        activeLoanId: loanRef.id,
        activeReservationId: null,
        locationId: null,
        lifetimeLoans: FieldValue.increment(1),
        // The shelf it leaves is remembered for putting it back. Never cleared: a copy issued off the trolley keeps its usual shelf.
        ...(copy.locationId ? { lastLocationId: copy.locationId } : {}),
      },
      { type: 'ISSUED', actorUid, ref: { loanId: loanRef.id, memberId } },
    );
    if (reservation) {
      tx.update(reservation.ref, { status: reservationMachine.assert(reservation.get('status'), 'FULFILLED'), fulfilledLoanId: loanRef.id, updatedAt: FieldValue.serverTimestamp() });
    }
  }
  const issued = plan.copies.length;
  const fulfilled = plan.copies.filter((c) => c.reservation).length;
  tx.update(db.doc(`orgs/${orgId}/members/${memberId}`), {
    ...(term.rollover ?? {}),
    activeLoanCount: FieldValue.increment(issued - (opts.returning ?? 0)),
    allocatedCount: FieldValue.increment(-fulfilled),
    lifetimeLoans: FieldValue.increment(issued),
    ...(opts.exchanges ? { lifetimeExchanges: FieldValue.increment(opts.exchanges) } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  });
  if (opts.notify !== false) {
    queueWhatsApp(tx, {
      orgId,
      branchId,
      event: 'books_issued',
      memberId,
      vars: { book_titles: titles(plan.copies.map((c) => c.copy.bookTitle)) },
      ref: { loanIds },
    });
  }
  return loanIds;
}

export interface ReturnItem {
  snap: DocumentSnapshot;
  copy: Copy;
  loan: DocumentSnapshot;
}

/** A copy coming back on `loan`: it must be out on that very loan and, when a member is named, be theirs. */
export function returnItem(snap: DocumentSnapshot, loan: DocumentSnapshot | undefined, memberId?: string): ReturnItem {
  const copy = snap.data() as Copy;
  if (copy.status !== 'ISSUED' || !loan || copy.activeLoanId !== loan.id) throw errors.conflict('NOT_ON_LOAN', `Copy ${copy.code} is not on loan.`);
  if (memberId && loan.get('memberId') !== memberId) throw errors.conflict('OTHER_MEMBER', `Copy ${copy.code} is on loan to another member.`);
  return { snap, copy, loan };
}

export async function readReturns(tx: Transaction, orgId: string, codes: string[], memberId?: string): Promise<ReturnItem[]> {
  const found = await findManyByBarcode(tx, orgId, codes);
  const out = found.flatMap((f) => (!(f instanceof AppError) && f.copy.status === 'ISSUED' && f.copy.activeLoanId ? [f.copy.activeLoanId] : []));
  const loans = new Map(
    (
      await readAll(
        tx,
        out.map((l) => db.doc(`orgs/${orgId}/loans/${l}`)),
      )
    ).map((l) => [l.id, l]),
  );

  const items: ReturnItem[] = [];
  const seen = new Set<string>();
  for (const f of found) {
    if (f instanceof AppError) throw f;
    once(seen, f.snap);
    items.push(returnItem(f.snap, loans.get(f.copy.activeLoanId ?? ''), memberId));
  }
  return items;
}

/** Returned copies go to inspection at the branch that received them; ownership never changes. */
export function writeReturns(tx: Transaction, orgId: string, branchId: string, items: ReturnItem[], actorUid: string, exchangeId: string | null, opts: { notify?: boolean } = {}) {
  for (const { snap, loan } of items) {
    tx.update(loan.ref, {
      status: loanMachine.assert(loan.get('status'), 'RETURNED'),
      returnedAt: FieldValue.serverTimestamp(),
      returnedBy: actorUid,
      returnBranchId: branchId,
      ...(exchangeId ? { exchangeId } : {}),
    });
    transition(
      tx,
      snap,
      'UNDER_INSPECTION',
      { activeLoanId: null, currentBranchId: branchId },
      {
        type: 'RETURNED',
        actorUid,
        ref: { loanId: loan.id, memberId: loan.get('memberId') },
      },
    );
  }
  if (opts.notify === false) return;
  // One message per member (a return can include books of several members).
  const byMember = new Map<string, string[]>();
  for (const { copy, loan } of items) byMember.set(loan.get('memberId'), [...(byMember.get(loan.get('memberId')) ?? []), copy.bookTitle]);
  for (const [memberId, list] of byMember) {
    queueWhatsApp(tx, { orgId, branchId, event: 'books_returned', memberId, vars: { book_titles: titles(list) }, ref: { exchangeId } });
  }
}

// ------------------------------------------------------------------ commands

/** Issues one or more copies to a member at the counter (atomic: all or none). */
export const issue = command('circulation-issue', z.strictObject({ orgId: id, branchId: id, memberId: id, barcodes }), async ({ actor, input, requestId }, tx) => {
  // Read together; a refusal is reported in the order listed (permission, then the member, then the books).
  const [, { member, term }, plan] = await inOrder([
    actor.require('loans.issue', input.orgId, input.branchId, tx),
    readBorrower(tx, input.orgId, input.memberId, input.branchId),
    readIssue(tx, input.orgId, input.branchId, input.memberId, input.barcodes),
  ]);
  checkLimit(member, term, 0, plan);

  const loanIds = writeIssue(tx, input.orgId, input.branchId, member, input.memberId, term, plan, actor.uid, null);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'circulation.issue',
    entityType: 'member',
    entityId: input.memberId,
    branchId: input.branchId,
    memberId: input.memberId,
    after: { loanIds, copies: plan.copies.map((c) => c.copy.code), titles: plan.copies.map((c) => c.copy.bookTitle) },
  });
  return { loanIds };
});

/** Takes books back. Always allowed — even after the subscription has expired. */
export const returnCopies = command('circulation-return', z.strictObject({ orgId: id, branchId: id, barcodes: returnBarcodes }), async ({ actor, input, requestId }, tx) => {
  const [, items] = await inOrder([actor.require('loans.return', input.orgId, input.branchId, tx), readReturns(tx, input.orgId, input.barcodes)]);
  const perMember = new Map<string, number>();
  for (const i of items) perMember.set(i.loan.get('memberId'), (perMember.get(i.loan.get('memberId')) ?? 0) + 1);

  writeReturns(tx, input.orgId, input.branchId, items, actor.uid, null);
  for (const [memberId, n] of perMember) {
    tx.update(db.doc(`orgs/${input.orgId}/members/${memberId}`), { activeLoanCount: FieldValue.increment(-n), updatedAt: FieldValue.serverTimestamp() });
  }
  // One entry per member, so each member's audit trail shows their returns.
  for (const memberId of perMember.keys()) {
    const mine = items.filter((i) => i.loan.get('memberId') === memberId);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'circulation.return',
      entityType: 'loan',
      entityId: mine[0].loan.id,
      branchId: input.branchId,
      memberId,
      after: { loanIds: mine.map((i) => i.loan.id), copies: mine.map((i) => i.copy.code), titles: mine.map((i) => i.copy.bookTitle) },
    });
  }
  return { loanIds: items.map((i) => i.loan.id), members: [...perMember.keys()] };
});

/**
 * Exchange: return some books and take others in one step. There is no
 * exchange quota; the only limit is how many books are held at once.
 */
export const exchange = command(
  'circulation-exchange',
  z.strictObject({ orgId: id, branchId: id, memberId: id, returnBarcodes: barcodes, issueBarcodes: barcodes }),
  async ({ actor, input, requestId }, tx) => {
    // Read together; a refusal is reported in the order listed (permission, the member, the books back, the books out).
    const [, { member, term }, returns, plan] = await inOrder([
      actor.require('exchanges.process', input.orgId, input.branchId, tx),
      readBorrower(tx, input.orgId, input.memberId, input.branchId),
      readReturns(tx, input.orgId, input.returnBarcodes, input.memberId),
      readIssue(tx, input.orgId, input.branchId, input.memberId, input.issueBarcodes),
    ]);
    checkLimit(member, term, returns.length, plan);

    const exRef = db.collection(`orgs/${input.orgId}/exchanges`).doc();
    const count = Math.min(returns.length, plan.copies.length);
    writeReturns(tx, input.orgId, input.branchId, returns, actor.uid, exRef.id);
    const loanIds = writeIssue(tx, input.orgId, input.branchId, member, input.memberId, term, plan, actor.uid, exRef.id, { returning: returns.length, exchanges: count });
    tx.create(exRef, {
      memberId: input.memberId,
      memberCode: member.code,
      branchId: input.branchId,
      subscriptionId: term.snap.id,
      returnedLoanIds: returns.map((r) => r.loan.id),
      issuedLoanIds: loanIds,
      count,
      by: actor.uid,
      at: FieldValue.serverTimestamp(),
    });
    tx.update(term.snap.ref, { exchangesThisTerm: FieldValue.increment(count) });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'circulation.exchange',
      entityType: 'member',
      entityId: input.memberId,
      branchId: input.branchId,
      memberId: input.memberId,
      after: { exchangeId: exRef.id, returned: returns.map((r) => r.copy.code), issued: plan.copies.map((c) => c.copy.code) },
    });
    return { exchangeId: exRef.id, loanIds };
  },
);

/**
 * A borrowed book is lost. The loan and copy become LOST, the member's slot is
 * freed, and a deposit deduction is *proposed* for approval (docs/DECISIONS.md
 * D5) — charge = the title's replacement price, else the copy's cost.
 */
export const declareLost = command('circulation-declareLost', z.strictObject({ orgId: id, loanId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const loanRef = db.doc(`orgs/${input.orgId}/loans/${input.loanId}`);
  const loan = await tx.get(loanRef);
  if (!loan.exists) throw errors.notFound('Loan');
  const branchId = loan.get('branchId') as string;
  await actor.require('copies.writeOff', input.orgId, branchId, tx);
  if (loan.get('status') !== 'ACTIVE') throw errors.conflict('NOT_ACTIVE', 'Only an active loan can be declared lost.');
  const memberId = loan.get('memberId') as string;
  const { snap: memberSnap, member } = await loadMember(tx, input.orgId, memberId);
  const { snap: copySnap, copy } = await loadCopy(tx, input.orgId, loan.get('copyId'));
  const book = await tx.get(db.doc(`books/${copy.bookId}`));
  const account = await tx.get(depositRef(input.orgId, memberId));

  const charge = (book.get('replacementPriceMinor') as number) || copy.acquisitionCostMinor;
  const proposed = Math.min(charge, balanceOf(account));
  tx.update(loanRef, { status: loanMachine.assert(loan.get('status'), 'LOST'), lostAt: FieldValue.serverTimestamp(), lostReason: input.reason });
  transition(tx, copySnap, 'LOST', { activeLoanId: null }, { type: 'LOST_ON_LOAN', actorUid: actor.uid, note: input.reason, ref: { loanId: loan.id, memberId } });
  tx.update(memberSnap.ref, { activeLoanCount: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
  let adjustmentId: string | null = null;
  if (proposed > 0) {
    const adjRef = db.collection(`orgs/${input.orgId}/depositAdjustments`).doc();
    adjustmentId = adjRef.id;
    tx.create(adjRef, {
      memberId,
      memberCode: member.code,
      memberName: member.fullName,
      branchId: member.homeBranchId,
      kind: 'DEDUCTION',
      deltaMinor: -proposed,
      chargeMinor: charge,
      uncoveredMinor: charge - proposed,
      reason: `Lost book: ${copy.bookTitle} (${copy.code}). ${input.reason}`,
      reference: loan.id,
      status: depositAdjustmentMachine.start('PENDING'),
      proposedBy: actor.uid,
      proposedByEmail: actor.email,
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'loan.declareLost',
    entityType: 'loan',
    entityId: loan.id,
    branchId,
    memberId: loan.get('memberId'),
    before: { status: 'ACTIVE' },
    after: { status: 'LOST', chargeMinor: charge, proposedDeductionMinor: proposed, adjustmentId },
    reason: input.reason,
  });
  queueWhatsApp(tx, { orgId: input.orgId, branchId, event: 'book_lost', memberId, vars: { book_title: copy.bookTitle, amount: rupeesText(charge) }, ref: { loanId: loan.id } });
  return { adjustmentId, chargeMinor: charge, proposedMinor: proposed };
});
