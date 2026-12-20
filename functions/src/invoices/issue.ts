// Issuing tax invoices and credit notes (docs/INVOICES.md §4–5), in the transaction of the payment or refund they are
// for: billing and home delivery call `invoiceCapture` / `creditNoteCapture` before their first write and issue through
// what it returns. Where invoices are off (the module isn't On at the branch, or there is no GSTIN) it returns null and
// only the receipt is issued. Numbers come from the registration's series for the financial year, taken in the same
// transaction (core/numbering.ts `reserveSeriesNumber`), so they run without gaps. Documents are never changed once
// issued: a refund is a credit note of its own.
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { splitTax, taxIncluded } from '../core/gst.js';
import { allocate, prorate } from '../core/money.js';
import { reserveSeriesNumber } from '../core/numbering.js';
import type { StateCode } from '../core/states.js';
import { dateKeyIST } from '../core/time.js';
import {
  creditNoteIdOf,
  type Deduction,
  type Invoice,
  invoiceIdOf,
  type InvoiceLine,
  type InvoiceRef,
  invoicesCol,
  type LineKind,
  monthOf,
  type PlaceSource,
  readTaxTerms,
  type Registration,
  registrationAt,
  settingsRef,
  statsRef,
  sumTotals,
  type TaxTerms,
  type Totals,
} from './model.js';

/** A charge on a payment, as the payment knows it. */
export interface ChargeLine {
  kind: LineKind;
  /** Goods (kind GOODS): the item's HSN code and GST rate, which a kind of charge takes from the settings instead. */
  goods?: { hsn: string; rateBps: number };
  description: string;
  /** What the member paid for it, tax included. */
  amountMinor: number;
  /** The tax added on top when its price was fixed (prices leave tax out): that tax, at that rate. */
  taxOnTop?: { rateBps: number; taxMinor: number } | null;
  /** What came off it before it was paid, each by name (shown on the invoice; the amount is after them). */
  deductions?: Deduction[];
}

export interface PaymentForInvoice {
  paymentId: string;
  receiptNo: string | null;
  member: { id: string; code: string; name: string; address: string | null; stateCode: StateCode | null };
  /** The branch's state, the place of supply when the member's address names none. */
  branchState: StateCode | null;
  lines: ChargeLine[];
}

export interface InvoiceCapture {
  terms: TaxTerms;
  /** Issues the payment's tax invoice (writes only); null when nothing on it is taxable (a free plan, a deposit only). */
  issue(p: PaymentForInvoice): InvoiceRef | null;
}

/** The month figures of one document, added to its registration's month (no read: increments only). */
function addToStats(tx: Transaction, orgId: string, doc: Pick<Invoice, 'type' | 'supplier' | 'issuedOn' | 'place' | 'lines' | 'totals'>) {
  const month = monthOf(doc.issuedOn);
  const sign = doc.type === 'INVOICE' ? 'invoices' : 'creditNotes';
  const key = doc.type === 'INVOICE' ? 'I' : 'C';
  const inc = (n: number) => FieldValue.increment(n);
  // A shop order's invoice can have several lines at one rate: they are added up per row first.
  const sums = new Map<string, { rateBps: number; taxableMinor: number; cgstMinor: number; sgstMinor: number; igstMinor: number }>();
  for (const l of doc.lines) {
    const k = `${key}_${l.rateBps}_${doc.place}`;
    const s = sums.get(k) ?? { rateBps: l.rateBps, taxableMinor: 0, cgstMinor: 0, sgstMinor: 0, igstMinor: 0 };
    sums.set(k, { ...s, taxableMinor: s.taxableMinor + l.taxableMinor, cgstMinor: s.cgstMinor + l.cgstMinor, sgstMinor: s.sgstMinor + l.sgstMinor, igstMinor: s.igstMinor + l.igstMinor });
  }
  const rows: Record<string, Record<string, unknown>> = {};
  for (const [k, s] of sums) {
    rows[k] = {
      type: doc.type,
      rateBps: s.rateBps,
      place: doc.place,
      taxableMinor: inc(s.taxableMinor),
      cgstMinor: inc(s.cgstMinor),
      sgstMinor: inc(s.sgstMinor),
      igstMinor: inc(s.igstMinor),
      // One document counted once per row it touches.
      count: inc(1),
    };
  }
  const t: Totals = doc.totals;
  tx.set(
    statsRef(orgId, doc.supplier.gstin, month),
    {
      gstin: doc.supplier.gstin,
      month,
      legalName: doc.supplier.legalName,
      [sign]: { count: inc(1), taxableMinor: inc(t.taxableMinor), cgstMinor: inc(t.cgstMinor), sgstMinor: inc(t.sgstMinor), igstMinor: inc(t.igstMinor), totalMinor: inc(t.totalMinor) },
      rows,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

/** A charge line's figures: the tax inside what was paid (or the tax added on top), split by where the supply is. */
export function lineFigures(terms: Pick<TaxTerms, 'charges'>, l: ChargeLine, interState: boolean): InvoiceLine {
  const own = l.kind === 'GOODS' ? (l.goods ?? { hsn: '', rateBps: 0 }) : null;
  const charge = l.kind === 'GOODS' ? null : terms.charges[l.kind];
  const rateBps = l.taxOnTop ? l.taxOnTop.rateBps : (own?.rateBps ?? charge!.rateBps);
  const { taxableMinor, taxMinor } = l.taxOnTop ? { taxableMinor: l.amountMinor - l.taxOnTop.taxMinor, taxMinor: l.taxOnTop.taxMinor } : taxIncluded(l.amountMinor, rateBps);
  const deductions = (l.deductions ?? []).filter((d) => d.amountMinor > 0);
  return {
    kind: l.kind,
    description: l.description,
    sac: own ? own.hsn : charge!.sac,
    rateBps,
    discountMinor: deductions.filter((d) => d.kind === 'DISCOUNT').reduce((n, d) => n + d.amountMinor, 0),
    deductions,
    // Whether the tax was added on top is the line's own (a delivery fee is charged with GST inside it whatever the
    // organization's setting), so the invoice says it per line.
    taxAdded: !!l.taxOnTop,
    taxableMinor,
    ...splitTax(taxMinor, interState),
    totalMinor: l.amountMinor,
  };
}

/** Where a member's supply is, and where that came from: their state, else the branch's, else where the registration is. */
export function placeOf(memberState: StateCode | null, branchState: StateCode | null, registration: Registration): { place: StateCode; from: PlaceSource } {
  if (memberState) return { place: memberState, from: 'member' };
  if (branchState) return { place: branchState, from: 'branch' };
  return { place: registration.stateCode, from: 'registration' };
}

/**
 * Reads what issuing a payment's invoice at a branch needs (call before the transaction's first write): the tax terms
 * and the next number of the registration's invoice series. Null where invoices are off there.
 */
export async function invoiceCapture(tx: Transaction, orgId: string, branchId: string, at = new Date()): Promise<InvoiceCapture | null> {
  const terms = await readTaxTerms(tx, orgId, branchId);
  if (!terms) return null;
  const reg = terms.registration;
  const next = await reserveSeriesNumber(tx, { base: `orgs/${orgId}/counters`, gstin: reg.gstin, series: reg.invoiceSeries, at });
  let issued = false;
  return {
    terms,
    issue(p) {
      if (issued) throw new Error('invoiceCapture: one invoice per capture.');
      const { place, from } = placeOf(p.member.stateCode, p.branchState, reg);
      const interState = place !== reg.stateCode;
      const lines = p.lines.filter((l) => l.amountMinor > 0).map((l) => lineFigures(terms, l, interState));
      if (!lines.length) return null;
      issued = true;
      next.commit();
      const issuedOn = dateKeyIST(at);
      const doc: Invoice = {
        type: 'INVOICE',
        number: next.number,
        series: reg.invoiceSeries,
        fy: next.fy,
        seq: next.seq,
        issuedOn,
        month: monthOf(issuedOn),
        issuedAt: Timestamp.fromDate(at),
        branchId,
        supplier: reg,
        recipient: { memberId: p.member.id, memberCode: p.member.code, name: p.member.name, address: p.member.address },
        place,
        placeFrom: from,
        interState,
        lines,
        totals: sumTotals(lines),
        pricesIncludeTax: terms.pricesIncludeTax,
        paymentId: p.paymentId,
        receiptNo: p.receiptNo,
      };
      const id = invoiceIdOf(p.paymentId);
      tx.create(invoicesCol(orgId).doc(id), doc);
      addToStats(tx, orgId, doc);
      return { invoiceId: id, number: doc.number, totalMinor: doc.totals.totalMinor, taxableMinor: doc.totals.taxableMinor, creditedMinor: 0, creditedTaxableMinor: 0 };
    },
  };
}

export interface CreditNoteCapture {
  /**
   * Issues the credit note for a refund of `amountMinor` of the invoiced charges (writes only), at most what is left
   * on the invoice; null when nothing is (or it was issued already). Returns the payment's invoice reference as it is
   * after it, for the caller to save on the payment.
   */
  issue(r: { refundId: string; amountMinor: number; reason: string }): { creditNoteId: string; number: string; ref: InvoiceRef } | null;
}

/**
 * Reads what a credit note against a payment's invoice needs (call before the first write): the invoice, the credit
 * note already issued for this refund if any, and the next number of the credit note series of the invoice's
 * registration (the organization's or a branch's with that GSTIN, as it is now; else the series the invoice was issued
 * under). Credit notes are issued whatever the Invoices module's state now: an invoice issued must be reduced by its
 * refunds. Null when the payment has no invoice.
 */
export async function creditNoteCapture(tx: Transaction, orgId: string, ref: InvoiceRef | null | undefined, refundId: string, at = new Date()): Promise<CreditNoteCapture | null> {
  if (!ref) return null;
  const [invoice, prior, settings] = await Promise.all([tx.get(invoicesCol(orgId).doc(ref.invoiceId)), tx.get(invoicesCol(orgId).doc(creditNoteIdOf(refundId))), tx.get(settingsRef(orgId))]);
  if (!invoice.exists || prior.exists) return null;
  const inv = invoice.data() as Invoice;
  const current = registrationAt(settings, inv.branchId)?.registration;
  const reg: Registration = current?.gstin === inv.supplier.gstin ? current : inv.supplier;
  const next = await reserveSeriesNumber(tx, { base: `orgs/${orgId}/counters`, gstin: reg.gstin, series: reg.creditNoteSeries, at });
  return {
    issue({ refundId: id, amountMinor, reason }) {
      const left = ref.totalMinor - ref.creditedMinor;
      const amount = Math.min(amountMinor, left);
      if (amount <= 0) return null;
      // The last of the invoice takes exactly what is left of its taxable value, so its credit notes add up to it.
      const taxableMinor = amount === left ? ref.taxableMinor - ref.creditedTaxableMinor : prorate(ref.taxableMinor, amount, ref.totalMinor);
      // Spread over the invoice's lines (one, usually) and its CGST and SGST as the difference between what is credited
      // after this note and before it, each split the way the invoice splits: so the credit notes of an invoice add up
      // to it in every column, never a paisa over in one and short in the other.
      const priorTaxable = ref.creditedTaxableMinor;
      const priorTax = ref.creditedMinor - ref.creditedTaxableMinor;
      const taxW = inv.lines.map((l) => l.cgstMinor + l.sgstMinor + l.igstMinor);
      const taxableW = inv.lines.map((l) => l.taxableMinor);
      const [taxableBefore, taxableAfter] = [allocate(priorTaxable, taxableW), allocate(priorTaxable + taxableMinor, taxableW)];
      const [taxBefore, taxAfter] = [allocate(priorTax, taxW), allocate(priorTax + amount - taxableMinor, taxW)];
      const lines: InvoiceLine[] = inv.lines
        .map((l, i) => {
          const [before, after] = [splitTax(taxBefore[i], inv.interState), splitTax(taxAfter[i], inv.interState)];
          const taxable = taxableAfter[i] - taxableBefore[i];
          return {
            ...l,
            discountMinor: 0,
            deductions: [],
            taxableMinor: taxable,
            cgstMinor: after.cgstMinor - before.cgstMinor,
            sgstMinor: after.sgstMinor - before.sgstMinor,
            igstMinor: after.igstMinor - before.igstMinor,
            totalMinor: taxable + taxAfter[i] - taxBefore[i],
          };
        })
        .filter((l) => l.totalMinor > 0);
      next.commit();
      const issuedOn = dateKeyIST(at);
      const doc: Invoice = {
        type: 'CREDIT_NOTE',
        number: next.number,
        series: reg.creditNoteSeries,
        fy: next.fy,
        seq: next.seq,
        issuedOn,
        month: monthOf(issuedOn),
        issuedAt: Timestamp.fromDate(at),
        branchId: inv.branchId,
        supplier: inv.supplier,
        recipient: inv.recipient,
        place: inv.place,
        ...(inv.placeFrom ? { placeFrom: inv.placeFrom } : {}),
        interState: inv.interState,
        lines,
        totals: sumTotals(lines),
        pricesIncludeTax: inv.pricesIncludeTax,
        paymentId: inv.paymentId,
        receiptNo: inv.receiptNo,
        refundId: id,
        of: { invoiceId: invoice.id, number: inv.number, issuedOn: inv.issuedOn },
        reason,
      };
      const cnId = creditNoteIdOf(id);
      tx.create(invoicesCol(orgId).doc(cnId), doc);
      addToStats(tx, orgId, doc);
      return {
        creditNoteId: cnId,
        number: doc.number,
        ref: { ...ref, creditedMinor: ref.creditedMinor + amount, creditedTaxableMinor: ref.creditedTaxableMinor + taxableMinor },
      };
    },
  };
}
