// Cash taken or paid at the counter, entered in the branch's cash book by the payment itself (docs/CASHBOOK.md §2):
// nobody enters it twice. Billing and delivery call `cashCapture` in their own transaction, before their first
// write, and record through what it returns; where the cash book is not On at the branch it returns null and the
// payment is taken as before, with nothing entered. Cash a rider took at the door is not in the drawer yet: it is
// entered when it is handed in at the counter (`counterCash`, delivery/fees.ts).
import type { Transaction } from 'firebase-admin/firestore';

import { cachedModules, requireModuleAt, stateAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { type BookWriter, doerOf, openBook, type Posted, readActiveBranch } from './model.js';

/** The payment an entry comes from (the console links the entry to it). */
export interface PaymentLink {
  paymentId: string;
  memberId: string;
  memberCode: string | null;
  /** SUBSCRIPTION, DELIVERY_FEE, REFUND, DEPOSIT_REFUND. */
  purpose: string;
}

/** Cash received from a member, as `CashCapture.receivedAll` takes it. */
export interface CashReceived {
  payment: PaymentLink;
  amountMinor: number;
  note: string;
}

export interface CashCapture {
  /** Cash received from a member (a payment's id makes the entry's, so a payment is entered once). */
  received(payment: PaymentLink, amountMinor: number, note: string): Posted | null;
  /** Several payments received at once (a rider's delivery fees handed in), in the order given. */
  receivedAll(list: CashReceived[]): Posted[];
  /** Cash paid back to a member: entered even when the book shows less (the day's count will show it). */
  paidOut(payment: PaymentLink, amountMinor: number, note: string): Posted | null;
}

/** Whether the branch keeps a cash book now (the Cash book module is On there). */
export async function keepsCashBook(orgId: string, branchId: string): Promise<boolean> {
  return stateAt(await cachedModules(orgId), 'cashbook', branchId) === 'ON';
}

/** Writes through a book read in this transaction: each call writes the book once (`BookWriter.post`). */
function captureOf(book: BookWriter, actor: Actor): CashCapture {
  const by = doerOf(actor);
  const post = (direction: 'IN' | 'OUT', list: CashReceived[]) =>
    book.post(
      // A payment of nothing (a free plan) moves no cash.
      list
        .filter((x) => x.amountMinor > 0)
        .map((x) => ({
          id: `p_${x.payment.paymentId}`,
          book: 'DRAWER' as const,
          kind: direction === 'IN' ? ('PAYMENT' as const) : ('REFUND' as const),
          direction,
          amountMinor: x.amountMinor,
          note: x.note,
          mayGoShort: direction === 'OUT',
          links: { payment: x.payment },
        })),
      by,
    );
  return {
    received: (payment, amountMinor, note) => (amountMinor > 0 ? post('IN', [{ payment, amountMinor, note }])[0] : null),
    receivedAll: (list) => post('IN', list),
    paidOut: (payment, amountMinor, note) => (amountMinor > 0 ? post('OUT', [{ payment, amountMinor, note }])[0] : null),
  };
}

/**
 * Reads the branch's cash book for a cash payment about to be written in `tx` (call before the transaction's first
 * write). Null where the Cash book module is not On at the branch. Its entry is audited with the payment, whose own
 * audit entry names the payment, so it adds none of its own.
 */
export async function cashCapture(tx: Transaction, orgId: string, branchId: string, actor: Actor): Promise<CashCapture | null> {
  if (!(await keepsCashBook(orgId, branchId))) return null;
  return captureOf(await openBook(tx, orgId, branchId), actor);
}

/**
 * Reads the branch's cash book for cash brought to the counter after it was taken elsewhere (a rider's delivery fees),
 * before the transaction's first write. Refused where the Cash book module is not On at the branch (MODULE_OFF) and
 * at an archived branch (BRANCH_ARCHIVED), as every entry made at the counter is.
 */
export async function counterCash(tx: Transaction, orgId: string, branchId: string, actor: Actor): Promise<CashCapture> {
  await requireModuleAt(orgId, 'cashbook', branchId, actor);
  const [, book] = await Promise.all([readActiveBranch(tx, orgId, branchId), openBook(tx, orgId, branchId)]);
  return captureOf(book, actor);
}

/** The petty cash of a branch, for paying an expense from it, or putting back a payment reversed (expenses/). */
export interface PettyCash {
  /** What the petty cash holds now. */
  balanceMinor: number;
  /** Pays the expense from the petty cash (refused, PETTY_SHORT, when it holds less). */
  pay(expense: { expenseId: string; number: string }, amountMinor: number, note: string, paidTo: string): Posted;
  /** Puts back what a payment of the expense took out (the payment reversed): a correction into the petty cash. */
  giveBack(expense: { expenseId: string; number: string }, amountMinor: number, note: string, corrects: { entryId: string; number: number; day: string }): Posted;
}

/**
 * Reads a branch's petty cash for an expense about to be paid from it in `tx` (call before the first write). Taking
 * money out of it is a cash book entry like any other: refused without the cash book's own right at the branch
 * (`cash.manage`, FORBIDDEN), where the Cash book module is not On there (MODULE_OFF: there is no petty cash to pay
 * from) and at an archived branch (BRANCH_ARCHIVED).
 */
export async function pettyCash(tx: Transaction, orgId: string, branchId: string, actor: Actor): Promise<PettyCash> {
  await actor.require('cash.manage', orgId, branchId, tx);
  await requireModuleAt(orgId, 'cashbook', branchId, actor);
  const [, book] = await Promise.all([readActiveBranch(tx, orgId, branchId), openBook(tx, orgId, branchId)]);
  return {
    balanceMinor: book.state.pettyMinor,
    pay: (expense, amountMinor, note, paidTo) => book.post([{ book: 'PETTY', kind: 'EXPENSE', direction: 'OUT', amountMinor, note, paidTo, links: { expense } }], doerOf(actor))[0],
    giveBack: (expense, amountMinor, note, corrects) => book.post([{ book: 'PETTY', kind: 'CORRECTION', direction: 'IN', amountMinor, note, links: { expense, corrects } }], doerOf(actor))[0],
  };
}
