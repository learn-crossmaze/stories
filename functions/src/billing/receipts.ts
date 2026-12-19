// Receipts for members' payments (docs/INVOICES.md §2). Every payment a member makes (a plan at the counter or online, a
// delivery fee) is numbered from its branch's receipt series for the financial year (core/numbering.ts, `receipt`), in
// the payment's own transaction, and keeps what its receipt prints: what was paid for, what came off, the deposit held
// after it. Where the branch issues GST invoices (the Invoices module, invoices/issue.ts) the same transaction issues
// the tax invoice. Receipts are core billing, not a module: every organization takes payments, and a receipt changes
// nothing anyone relies on (no tax is claimed on it).
//
// The receipt is a PDF made when asked for (`payments-receipt`, `me-receipt`), never stored, except for the copy
// emailed with the "Payment receipt" email: that is made after the commit (D24), saved in the file register and the
// email queued once per payment. A payment marked `receiptEmail: PENDING` whose step didn't finish (the call was cut
// off, a webhook's follow-up failed) is finished by the hourly billing job (`finishPendingReceipts`).
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { brandingOf } from '../core/branding.js';
import { query } from '../core/callable.js';
import { queueEventsNow } from '../core/channels.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { letterheadBrand } from '../core/letterhead.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { channelWanted, primeNotifySettings } from '../core/notifySettings.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import { LEFT, pdfAmount, pdfDay, RIGHT, Sheet } from '../core/pdfSheet.js';
import { id } from '../core/schemas.js';
import { branchState, stateOfAddress, type StateCode } from '../core/states.js';
import { saveFile } from '../core/storage.js';
import { sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { type ChargeLine, invoiceCapture, type InvoiceCapture } from '../invoices/issue.js';
import type { InvoiceRef } from '../invoices/model.js';
import { emailSettingsRef, emailSetUp } from '../messaging/email.js';

/** A line of what was paid for, as the receipt prints it; the lines add up to the payment. */
export interface ReceiptItem {
  label: string;
  detail?: string | null;
  amountMinor: number;
}

/** What a payment's receipt prints, kept on the payment when it is made (the plan's name or price may change later). */
export interface Receipt {
  number: string;
  memberName: string;
  items: ReceiptItem[];
  /** What came off before it was paid (a promotion, a member discount, rewards, the credit of an upgrade): shown, not added. */
  notes: ReceiptItem[];
  /** The member's security deposit after this payment (null: it doesn't touch the deposit). */
  depositHeldMinor: number | null;
  /** Money received online that couldn't be applied (billing/online.ts): held for finance to apply or refund. */
  unapplied?: boolean;
}

/** How a payment was made, in words (the receipt and its email). */
export const PAID_BY: Record<string, string> = {
  OFFLINE_CASH: 'cash at the counter',
  OFFLINE_UPI: 'UPI at the counter',
  OFFLINE_CARD: 'card at the counter',
  OFFLINE_BANK_TRANSFER: 'bank transfer',
  ONLINE_LINK: 'online, through the payment link',
  ONLINE_UPI_QR: 'UPI, by scanning the QR code',
};

const EMAIL_EVENT = 'payment_receipt';

/** The member a payment is from, as the receipt and the invoice name them. */
export interface PaperMember {
  id: string;
  code: string;
  name: string;
  /** Their address on one line, and the state it names (the place of supply of the invoice; null: none recognised). */
  address: string | null;
  stateCode: StateCode | null;
}

/** A member record's address as one line and its state, for the invoice. */
export function paperMember(id: string, data: Record<string, unknown> | undefined): PaperMember {
  const a = (data?.address ?? null) as { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string } | null;
  const address = a ? [a.line1, a.line2, a.city, [a.state, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ') : null;
  return { id, code: String(data?.code ?? ''), name: String(data?.fullName ?? ''), address: address || null, stateCode: stateOfAddress(a?.state) };
}

export interface PaymentPapers {
  /** The receipt's number, taken when `issue` runs. */
  receiptNumber: string;
  /** The branch issues tax invoices (null: receipts only). */
  invoice: InvoiceCapture | null;
  /**
   * Writes the receipt number's counter and the tax invoice, if one is issued (writes only), and returns the payment's
   * fields for them: `receipt`, `invoice`, and the email's state and values when the receipt is to be emailed.
   */
  issue(p: { paymentId: string; member: PaperMember; receipt: Omit<Receipt, 'number' | 'memberName'>; charges: ChargeLine[]; email: Record<string, string> | null }): PaperFields;
}

export interface PaperFields {
  receipt: Receipt;
  invoice: InvoiceRef | null;
  receiptEmail?: 'PENDING';
  receiptVars?: Record<string, string>;
}

/**
 * Reads what a payment's receipt and tax invoice need (call before the transaction's first write): the branch (its code
 * numbers the receipt, its state is the place of supply when the member's address names none), the next receipt number,
 * and the invoice capture where the branch issues invoices.
 */
export async function readPaymentPapers(tx: Transaction, orgId: string, branchId: string, at = new Date()): Promise<PaymentPapers> {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  const code = (branch.get('code') as string | undefined) || 'HO';
  const [receipt, invoice] = await Promise.all([
    reserveCodes(tx, { kind: 'receipt', pattern: DEFAULT_PATTERNS.receipt, values: { BRANCH: code }, base: `orgs/${orgId}/counters` }),
    invoiceCapture(tx, orgId, branchId, at),
  ]);
  const state = branchState(branch.data() as Parameters<typeof branchState>[0]);
  const number = receipt.codes[0];
  return {
    receiptNumber: number,
    invoice,
    issue(p) {
      receipt.commit();
      const ref = invoice?.issue({ paymentId: p.paymentId, receiptNo: number, member: p.member, branchState: state, lines: p.charges }) ?? null;
      const fields: PaperFields = { receipt: { number, memberName: p.member.name, ...p.receipt }, invoice: ref };
      // Emailed after the commit with the PDF attached, where the organization (and branch) want the email: the cache
      // may not know yet, and then it is marked and the step after the commit decides (`finishReceipt`).
      if (p.email && channelWanted(orgId, branchId, EMAIL_EVENT, 'email')) {
        fields.receiptEmail = 'PENDING';
        fields.receiptVars = { ...p.email, receipt_number: number };
      }
      return fields;
    },
  };
}

// ------------------------------------------------------------------ the PDF

const LINE_LABELS: Record<string, string> = { SUBSCRIPTION: 'Membership plan', DEPOSIT: 'Security deposit', DELIVERY_FEE: 'Home delivery fee' };

/** A payment's receipt, or the one an older payment (from before receipts were numbered) would have had. */
function receiptOf(p: DocumentSnapshot, memberName: string): Receipt {
  const r = p.get('receipt') as Receipt | undefined;
  if (r) return r;
  const lines = (p.get('lines') as { type: string; amountMinor: number }[] | undefined) ?? [];
  return {
    number: p.id,
    memberName,
    items: lines.map((l) => ({ label: LINE_LABELS[l.type] ?? 'Payment', amountMinor: l.amountMinor })),
    notes: [],
    depositHeldMinor: null,
  };
}

const lines = (a: { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string } | undefined) =>
  a ? [[a.line1, a.line2].filter(Boolean).join(', '), [a.city, a.state].filter(Boolean).join(', ') + (a.postalCode ? ` ${a.postalCode}` : '')].filter((l) => l.trim()) : [];

/**
 * Whether a payment has a receipt: money received from a member (not a refund). Money received online that couldn't be
 * applied has one when it was numbered (older ones, from before receipts, have none).
 */
export const hasReceipt = (p: DocumentSnapshot) =>
  p.get('direction') === 'IN' && (p.get('status') === 'SUCCESS' || (p.get('status') === 'NEEDS_ATTENTION' && !!p.get('receipt')));

/** The receipt's stamp: refunded in full or in part since (refunds are counted on the payment). */
export function refundStamp(amountMinor: number, refundedMinor: number): string | null {
  if (refundedMinor <= 0) return null;
  return refundedMinor >= amountMinor ? 'Refunded' : 'Part refunded';
}

/** The receipt of a payment as a PDF, on its organization's letterhead (reads the organization, the branch and, for an older payment, the member). */
export async function renderReceipt(orgId: string, p: DocumentSnapshot): Promise<{ bytes: Uint8Array; fileName: string; number: string }> {
  const [org, branch, member] = await db.getAll(
    db.doc(`orgs/${orgId}`),
    db.doc(`orgs/${orgId}/branches/${p.get('branchId')}`),
    db.doc(`orgs/${orgId}/members/${p.get('memberId')}`),
  );
  const r = receiptOf(p, (member.get('fullName') as string | undefined) ?? '');
  const sheet = await Sheet.create(`Receipt ${r.number}`, `Receipt ${r.number}`, await letterheadBrand(brandingOf(org)));
  const contact = [branch.get('contact.phone'), branch.get('contact.email')].filter(Boolean).join(' · ');
  sheet.letterhead({
    orgName: (org.get('name') as string | undefined) ?? 'Stories',
    lines: [(branch.get('name') as string | undefined) ?? '', ...lines(branch.get('address')), contact],
    title: 'Receipt',
    number: r.number,
    stamp: refundStamp(p.get('amountMinor') as number, (p.get('refundedMinor') as number | undefined) ?? 0),
  });
  const at = (p.get('at') as FirebaseFirestore.Timestamp | undefined)?.toDate() ?? new Date();
  const method = PAID_BY[p.get('method') as string] ?? String(p.get('method') ?? '');
  const reference = (p.get('reference') as string | null | undefined) ?? null;
  sheet.facts([
    ['Date', pdfDay(dateKeyIST(at))],
    ['Received from', `${r.memberName || 'Member'} (${p.get('memberCode') ?? ''})`],
    ['Paid by', method + (reference ? `, ref. ${reference}` : '')],
  ]);

  // What was paid for.
  sheet.need(40);
  sheet.line(sheet.rule, 0.7, sheet.y + 12);
  sheet.text('Paid for', LEFT, { bold: true, size: 8.5 });
  sheet.text('Amount', RIGHT, { bold: true, size: 8.5, right: true });
  sheet.down(6);
  sheet.line();
  sheet.down(14);
  for (const item of r.items) {
    sheet.need(item.detail ? 28 : 16);
    sheet.text(item.label, LEFT, { max: 380 });
    sheet.text(pdfAmount(item.amountMinor), RIGHT, { right: true });
    if (item.detail) {
      sheet.down(11);
      sheet.text(item.detail, LEFT, { size: 8, muted: true, max: 380 });
    }
    sheet.down(15);
  }
  sheet.line(sheet.rule, 0.7, sheet.y + 8);
  sheet.down(6);
  sheet.text('Total received', 430, { bold: true, right: true });
  sheet.text(pdfAmount(p.get('amountMinor') as number), RIGHT, { bold: true, right: true });
  sheet.down(14);
  if (!r.unapplied) {
    // Applied payments are taken for exactly what is due (billing/subscriptions.ts, delivery/fees.ts).
    sheet.text('Balance due', 430, { right: true, muted: true });
    sheet.text('Nil (paid in full)', RIGHT, { right: true, muted: true });
    sheet.down(14);
  }
  sheet.down(8);

  const said: string[] = [];
  if (r.unapplied) said.push('This money has been received but not yet applied to a plan. Our staff will apply it or refund it, and let you know.');
  if (r.notes.length) said.push(`Taken off before payment: ${r.notes.map((n) => `${n.label} ${pdfAmount(n.amountMinor)}`).join('; ')}.`);
  if (r.depositHeldMinor !== null) said.push(`Security deposit held after this payment: ${pdfAmount(r.depositHeldMinor)} (refundable when the membership ends).`);
  const refunded = (p.get('refundedMinor') as number | undefined) ?? 0;
  if (refunded) said.push(`Refunded since: ${pdfAmount(refunded)}.`);
  const invoice = p.get('invoice') as InvoiceRef | null | undefined;
  if (invoice) said.push(`Tax invoice ${invoice.number} was issued for this payment.`);
  for (const s of said) sheet.paragraph(s, { size: 9 });

  const fileName = `Receipt-${r.number}.pdf`;
  const bytes = await sheet.finish(`${(org.get('name') as string | undefined) ?? 'Stories'} · Receipt ${r.number} · Made by Stories; no signature needed.`);
  return { bytes, fileName, number: r.number };
}

/** A payment's receipt as a PDF (base64), for those who see payments at its branch. */
export const receiptPdf = query('payments-receipt', z.strictObject({ orgId: id, paymentId: id }), async ({ actor, input }) => {
  const p = await db.doc(`orgs/${input.orgId}/payments/${input.paymentId}`).get();
  if (!p.exists) throw errors.notFound('Payment');
  await actor.require('payments.view', input.orgId, p.get('branchId') as string);
  if (!hasReceipt(p)) throw errors.conflict('NO_RECEIPT');
  const { bytes, fileName } = await renderReceipt(input.orgId, p);
  return { fileName, contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
});

// ------------------------------------------------------------------ the email, after the commit

/** Whether email can go out from a branch now: set up by a Super Admin and the Email module On there. */
async function emailOn(orgId: string, branchId: string) {
  const [platform, modules] = await Promise.all([emailSettingsRef().get(), cachedModules(orgId)]);
  return emailSetUp(platform) && stateAt(modules, 'email', branchId) === 'ON';
}

/**
 * Finishes a payment's receipt email (safe to run more than once, and by the hourly job): its PDF saved in the file
 * register under the payment, then the email queued once (its id comes from the payment). Where the email can't go
 * out now (switched off since, email not set up) nothing is made and the payment says so (`receiptEmail: OFF`).
 */
export async function finishReceipt(orgId: string, paymentId: string): Promise<boolean> {
  const ref = db.doc(`orgs/${orgId}/payments/${paymentId}`);
  const p = await ref.get();
  if (!p.exists || p.get('receiptEmail') !== 'PENDING') return false;
  const branchId = p.get('branchId') as string;
  await primeNotifySettings(orgId);
  if (!channelWanted(orgId, branchId, EMAIL_EVENT, 'email') || !(await emailOn(orgId, branchId))) {
    await ref.update({ receiptEmail: 'OFF', receiptVars: FieldValue.delete() });
    return true;
  }
  const { bytes, fileName } = await renderReceipt(orgId, p);
  const path = filePath('receiptPdf', { orgId, paymentId, file: fileName });
  await saveFile(path, Buffer.from(bytes), { contentType: 'application/pdf' });
  await ref.update({ receiptPdfPath: path });
  await queueEventsNow([
    {
      id: `receipt_${paymentId}`,
      orgId,
      branchId,
      event: EMAIL_EVENT,
      memberId: p.get('memberId') as string,
      attachment: { path, fileName, contentType: 'application/pdf' },
      vars: (p.get('receiptVars') as Record<string, string> | undefined) ?? {},
      ref: { paymentId },
    },
  ]);
  await ref.update({ receiptEmail: 'QUEUED', receiptVars: FieldValue.delete() });
  return true;
}

/** After a command's commit: the receipt emails of the payments it made (a failure is left for the hourly job). */
export async function afterReceipts(orgId: string, paymentIds: (string | null | undefined)[]) {
  for (const paymentId of paymentIds) {
    if (!paymentId) continue;
    try {
      await finishReceipt(orgId, paymentId);
    } catch (e) {
      logger.warn('receipts: the receipt email will be finished by the hourly job', { orgId, paymentId, error: e instanceof Error ? e.message : String(e) });
    }
  }
}

/** The hourly billing job: receipt emails a call or webhook left unfinished. */
export async function finishPendingReceipts(): Promise<number> {
  const run = await sweep('receipts.finish', db.collectionGroup('payments').where('receiptEmail', '==', 'PENDING'), (doc) => finishReceipt(doc.ref.parent.parent!.id, doc.id));
  return run.changed;
}
