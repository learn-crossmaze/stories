// Cash taken or paid at the counter, entered in the branch's cash book by the payment itself (docs/CASHBOOK.md §2):
// nobody enters it twice. Billing and delivery call `cashCapture` in their own transaction, before their first
// write, and record through what it returns; where the cash book is not On at the branch it returns null and the
// payment is taken as before, with nothing entered.
import type { Transaction } from 'firebase-admin/firestore';

import { cachedModules, requireModuleAt, stateAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { doerOf, openBook, type Posted } from './model.js';

/** The payment an entry comes from (the console links the entry to it). */
export interface PaymentLink {
  paymentId: string;
  memberId: string;
  memberCode: string | null;
  /** SUBSCRIPTION, DELIVERY_FEE, REFUND, DEPOSIT_REFUND. */
  purpose: string;
}

export interface CashCapture {
  /** Cash received from a member (a payment's id makes the entry's, so a payment is entered once). */
  received(payment: PaymentLink, amountMinor: number, note: string): Posted | null;
  /** Cash paid back to a member: entered even when the book shows less (the day's count will show it). */
  paidOut(payment: PaymentLink, amountMinor: number, note: string): Posted | null;
}

/**
 * Reads the branch's cash book for a cash payment about to be written in `tx` (call before the transaction's first
 * write). Null where the Cash book module is not On at the branch. Its entry is audited with the payment, whose own
 * audit entry names the payment, so it adds none of its own.
 */
export async function cashCapture(tx: Transaction, orgId: string, branchId: string, actor: Actor): Promise<CashCapture | null> {
  if (stateAt(await cachedModules(orgId), 'cashbook', branchId) !== 'ON') return null;
  const book = await openBook(tx, orgId, branchId);
  const by = doerOf(actor);
  const post = (direction: 'IN' | 'OUT', payment: PaymentLink, amountMinor: number, note: string) => {
    // A payment of nothing (a free plan) moves no cash.
    if (amountMinor <= 0) return null;
    const [posted] = book.post(
      [
        {
          id: `p_${payment.paymentId}`,
          book: 'DRAWER',
          kind: direction === 'IN' ? 'PAYMENT' : 'REFUND',
          direction,
          amountMinor,
          note,
          mayGoShort: direction === 'OUT',
          links: { payment },
        },
      ],
      by,
    );
    return posted;
  };
  return {
    received: (payment, amountMinor, note) => post('IN', payment, amountMinor, note),
    paidOut: (payment, amountMinor, note) => post('OUT', payment, amountMinor, note),
  };
}

/** The petty cash of a branch, for paying an expense from it (expenses/). */
export interface PettyCash {
  /** What the petty cash holds now. */
  balanceMinor: number;
  /** Pays the expense from the petty cash (refused, PETTY_SHORT, when it holds less). */
  pay(expense: { expenseId: string; number: string }, amountMinor: number, note: string, paidTo: string): Posted;
}

/**
 * Reads a branch's petty cash for an expense about to be paid from it in `tx` (call before the first write). Refused
 * (MODULE_OFF) where the Cash book module is not On at the branch: there is no petty cash to pay from.
 */
export async function pettyCash(tx: Transaction, orgId: string, branchId: string, actor: Actor): Promise<PettyCash> {
  await requireModuleAt(orgId, 'cashbook', branchId);
  const book = await openBook(tx, orgId, branchId);
  return {
    balanceMinor: book.state.pettyMinor,
    pay: (expense, amountMinor, note, paidTo) => book.post([{ book: 'PETTY', kind: 'EXPENSE', direction: 'OUT', amountMinor, note, paidTo, links: { expense } }], doerOf(actor))[0],
  };
}
