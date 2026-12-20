// Paying for a shop order (docs/SHOP.md §3): the payment it makes is a member's payment like any other (purpose SHOP),
// with its receipt and, where the branch issues them, its tax invoice (each item a line with its own HSN code and
// GST rate), issued through billing in the same transaction; paid in cash at the counter it goes in the cash book.
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';

import { cashCapture } from '../cashbook/capture.js';
import { PAID_BY, paperMember, readPaymentPapers } from '../billing/receipts.js';
import type { Actor } from '../core/rbac.js';
import { dateIN } from '../messaging/outbox.js';
import { rupeesText } from '../messaging/whatsapp.js';
import { itemsText, type OrderLine, paymentsCol } from './model.js';

export interface ShopPaymentInput {
  orderId: string;
  orderNumber: string;
  branchId: string;
  member: DocumentSnapshot;
  lines: OrderLine[];
  amountMinor: number;
  method: string;
  reference: string | null;
  gateway: { provider: 'razorpay'; requestId: string; paymentId: string; channel: 'LINK' } | null;
  recordedBy: string;
  /** Money that arrived but can't go to the order (cancelled meanwhile, a different amount): kept for finance to refund. */
  problem?: string | null;
}

/**
 * Reads what recording a shop payment needs (call before the transaction's first write): its receipt and invoice, and
 * the cash book when paid in cash at the counter. Returns the writer.
 */
export async function readShopPayment(tx: Transaction, orgId: string, branchId: string, cashFrom: Actor | null) {
  const [papers, cash] = await Promise.all([readPaymentPapers(tx, orgId, branchId), cashFrom ? cashCapture(tx, orgId, branchId, cashFrom) : Promise.resolve(null)]);
  return {
    /** Writes the payment (and its cash entry); returns its id and receipt number. */
    write(p: ShopPaymentInput): { paymentId: string; receiptNumber: string } {
      const ref = paymentsCol(orgId).doc();
      const member = paperMember(p.member.id, p.member.data());
      const unapplied = !!p.problem;
      const fields = papers.issue({
        paymentId: ref.id,
        member,
        receipt: {
          items: unapplied
            ? [{ label: `Payment towards shop order ${p.orderNumber}`, amountMinor: p.amountMinor }]
            : p.lines.map((l) => ({ label: l.name, detail: `${l.qty} × ${rupeesText(l.unitPriceMinor)}`, amountMinor: l.amountMinor })),
          notes: [],
          depositHeldMinor: null,
          ...(unapplied ? { unapplied: true } : {}),
        },
        // Nothing was supplied for money that couldn't be applied: no tax invoice for it (as billing does for plans).
        charges: unapplied
          ? []
          : p.lines.map((l) => ({ kind: 'GOODS' as const, goods: { hsn: l.hsn, rateBps: l.gstRateBps }, description: `${l.name} (${l.qty} × ${l.unit})`, amountMinor: l.amountMinor })),
        email: unapplied
          ? null
          : {
              paid_for: `your shop order ${p.orderNumber} (${itemsText(p.lines)})`,
              plan_name: '',
              amount: rupeesText(p.amountMinor),
              paid_on: dateIN(new Date()),
              valid_until: '',
              payment_method: PAID_BY[p.method] ?? p.method,
              payment_id: p.reference || ref.id,
            },
      });
      tx.create(ref, {
        memberId: p.member.id,
        memberCode: member.code,
        branchId: p.branchId,
        subscriptionId: null,
        shopOrderId: p.orderId,
        purpose: 'SHOP',
        direction: 'IN',
        lines: [{ type: unapplied ? 'UNAPPLIED' : 'SHOP', amountMinor: p.amountMinor }],
        amountMinor: p.amountMinor,
        currency: 'INR',
        method: p.method,
        reference: p.reference,
        gateway: p.gateway,
        status: unapplied ? 'NEEDS_ATTENTION' : 'SUCCESS',
        ...(unapplied ? { note: p.problem } : {}),
        recordedBy: p.recordedBy,
        at: FieldValue.serverTimestamp(),
        ...fields,
      });
      if (p.method === 'OFFLINE_CASH') cash?.received({ paymentId: ref.id, memberId: p.member.id, memberCode: member.code, purpose: 'SHOP' }, p.amountMinor, `Shop order ${p.orderNumber}`);
      return { paymentId: ref.id, receiptNumber: fields.receipt.number };
    },
  };
}
