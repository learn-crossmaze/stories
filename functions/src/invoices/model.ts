// GST invoices for members (docs/INVOICES.md): the organization's GST settings (its registration, a branch's own where it
// has a GSTIN of its own, the SAC and rate of each kind of charge, whether prices include tax), what a tax invoice and a
// credit note hold, and the tax terms in effect at a branch. Money is whole paise (D25), rounded only through
// core/money.ts (core/gst.ts). Billing and home delivery read the terms and issue documents through issue.ts; nothing
// here imports them (D27).
import type { DocumentSnapshot, Timestamp, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { db } from '../core/firebase.js';
import { gstinValid, MAX_RATE_BPS, stateOfGstin } from '../core/gst.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { SERIES_SHAPE } from '../core/numbering.js';
import { branchValues } from '../core/overrides.js';
import { stateCode, type StateCode } from '../core/states.js';

export const invoicesCol = (orgId: string) => db.collection(`orgs/${orgId}/invoices`);
export const settingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/invoices`);
/** A registration's month: what the monthly GST summary reads (one document, never the invoices). */
export const statsRef = (orgId: string, gstin: string, month: string) => db.doc(`orgs/${orgId}/invoiceStats/${gstin}_${month}`);

/** The id of a payment's tax invoice and of a refund's credit note: one each, whatever runs again. */
export const invoiceIdOf = (paymentId: string) => `inv_${paymentId}`;
export const creditNoteIdOf = (refundId: string) => `cn_${refundId}`;

/** The kinds of charge a member pays that GST applies to. A security deposit is refundable, so it is not taxable. */
export const CHARGE_KINDS = ['SUBSCRIPTION', 'DELIVERY_FEE'] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];
/**
 * What an invoice line is for: a kind of charge, whose SAC and rate are the organization's settings, or goods sold in
 * the members' shop (shop/), each with the HSN code and GST rate of its item.
 */
export type LineKind = ChargeKind | 'GOODS';

/** A GST registration: who issues the invoices. */
export interface Registration {
  legalName: string;
  gstin: string;
  /** The state it is registered in (the GSTIN's first two digits name it too; they must agree). */
  stateCode: StateCode;
  /** The registered address, printed under the legal name (empty: the branch's address only). */
  address: string;
  /** Series of the tax invoices and of the credit notes (INV/ gives INV/2627/00001). */
  invoiceSeries: string;
  creditNoteSeries: string;
}

export interface ChargeTax {
  /** Services Accounting Code printed on each line (4 to 8 digits). */
  sac: string;
  /** The GST rate in basis points: 1800 is 18%. */
  rateBps: number;
}

export interface InvoiceSettings {
  /** The organization's registration; null while no GSTIN is set (invoices are off: receipts only). */
  registration: Registration | null;
  charges: Record<ChargeKind, ChargeTax>;
  /** Prices include tax (the tax is worked out inside what members pay) or leave it out (it is added on top). */
  pricesIncludeTax: boolean;
}

export const DEFAULT_CHARGES: Record<ChargeKind, ChargeTax> = {
  SUBSCRIPTION: { sac: '', rateBps: 1800 },
  DELIVERY_FEE: { sac: '', rateBps: 1800 },
};
export const DEFAULT_SETTINGS: InvoiceSettings = { registration: null, charges: DEFAULT_CHARGES, pricesIncludeTax: true };

// ------------------------------------------------------------------ input checks

export const seriesField = z.string().trim().toUpperCase().regex(SERIES_SHAPE, 'must be 1 to 6 capital letters, digits, / or -, starting with a letter or digit');

export const registrationSchema = z
  .strictObject({
    legalName: z.string().trim().min(2, 'Enter the legal name as it is on the GST registration.').max(120),
    gstin: z.string().trim().toUpperCase().refine(gstinValid, 'This GSTIN isn’t right: check each of its 15 characters.'),
    stateCode,
    address: z.string().trim().max(300).default(''),
    invoiceSeries: seriesField,
    creditNoteSeries: seriesField,
  })
  .refine((r) => stateOfGstin(r.gstin) === r.stateCode, { message: 'The first two digits of the GSTIN name another state.', path: ['stateCode'] })
  .refine((r) => r.invoiceSeries !== r.creditNoteSeries, { message: 'Credit notes need a series of their own.', path: ['creditNoteSeries'] });

const rate = z
  .number()
  .min(0)
  .max(MAX_RATE_BPS / 100)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'can have at most two decimals');
export const chargeSchema = z.strictObject({
  sac: z
    .string()
    .trim()
    .regex(/^\d{4,8}$/, 'must be 4 to 8 digits'),
  ratePercent: rate,
});

// ------------------------------------------------------------------ reading the settings

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';

/** A stored registration, or null when it isn't a whole, valid one (a value from an older or newer build is not trusted). */
export function registrationOf(v: unknown): Registration | null {
  if (!isObject(v)) return null;
  const parsed = registrationSchema.safeParse({ address: '', ...v });
  return parsed.success ? parsed.data : null;
}

/** The organization's settings (the standard ones where it has none). */
export function settingsOf(doc: DocumentSnapshot | undefined): InvoiceSettings {
  const s = doc?.exists ? doc.data() : undefined;
  const charges = Object.fromEntries(
    CHARGE_KINDS.map((k) => {
      const c = isObject(s?.charges) ? s.charges[k] : undefined;
      const sac = isObject(c) && typeof c.sac === 'string' ? c.sac : DEFAULT_CHARGES[k].sac;
      const rateBps = isObject(c) && typeof c.rateBps === 'number' ? c.rateBps : DEFAULT_CHARGES[k].rateBps;
      return [k, { sac, rateBps }];
    }),
  ) as Record<ChargeKind, ChargeTax>;
  return { registration: registrationOf(s?.registration), charges, pricesIncludeTax: s?.pricesIncludeTax !== false };
}

/** A branch's own registration (it has a GSTIN of its own), or null: it follows the organization's. */
export const branchRegistrationOf = (doc: DocumentSnapshot | undefined, branchId: string | null) => registrationOf(branchValues(doc, branchId).registration);

/** Where a registration in effect comes from: the branch's own or the organization's. */
export type RegistrationSource = 'branch' | 'org';

/** What a branch issues its members' invoices under: its own registration, else the organization's; null: no GSTIN, no invoices. */
export function registrationAt(doc: DocumentSnapshot | undefined, branchId: string | null): { registration: Registration; from: RegistrationSource } | null {
  const own = branchRegistrationOf(doc, branchId);
  if (own) return { registration: own, from: 'branch' };
  const org = settingsOf(doc).registration;
  return org ? { registration: org, from: 'org' } : null;
}

/** Tax terms in effect at a branch: invoices are issued there under `registration`. */
export interface TaxTerms {
  registration: Registration;
  charges: Record<ChargeKind, ChargeTax>;
  pricesIncludeTax: boolean;
}

/**
 * The tax terms at a branch, or null where no invoices are issued: the Invoices module isn't On there, or neither the
 * branch nor the organization has a GSTIN. `doc` is the settings document, read by the caller (in its transaction).
 */
export async function termsFrom(orgId: string, branchId: string, doc: DocumentSnapshot): Promise<TaxTerms | null> {
  if (stateAt(await cachedModules(orgId), 'invoices', branchId) !== 'ON') return null;
  const reg = registrationAt(doc, branchId);
  if (!reg) return null;
  const s = settingsOf(doc);
  return { registration: reg.registration, charges: s.charges, pricesIncludeTax: s.pricesIncludeTax };
}

/** Reads the tax terms at a branch (in a transaction: call before any writes). */
export async function readTaxTerms(tx: Pick<Transaction, 'get'>, orgId: string, branchId: string): Promise<TaxTerms | null> {
  return termsFrom(orgId, branchId, await tx.get(settingsRef(orgId)));
}

/** The rate added on top of a charge when a price is fixed (prices leave tax out), or null: the price includes it. */
export const rateOnTop = (terms: TaxTerms | null, kind: ChargeKind): number | null => (terms && !terms.pricesIncludeTax ? terms.charges[kind].rateBps : null);

// ------------------------------------------------------------------ what a document holds

export type InvoiceType = 'INVOICE' | 'CREDIT_NOTE';

/** Something taken off a charge before it was paid, as the invoice names it. */
export interface Deduction {
  label: string;
  amountMinor: number;
  /** A discount (an offer, a member discount, a reward), or a credit (for the days left on a plan upgraded). */
  kind: 'DISCOUNT' | 'CREDIT';
}

export interface InvoiceLine {
  kind: LineKind;
  description: string;
  sac: string;
  rateBps: number;
  /** The discounts taken off the line, added up (the taxable value is after them; credits are not counted here). */
  discountMinor: number;
  /** What came off the line, each by name (documents issued before these were kept show `discountMinor` only). */
  deductions?: Deduction[];
  /** The GST was added on top of the line's price (true) or is inside it (false); older documents: `pricesIncludeTax`. */
  taxAdded?: boolean;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
}

export interface Totals {
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/** A tax invoice or a credit note: written once, in the transaction of the payment or refund, and never changed. */
export interface Invoice {
  type: InvoiceType;
  number: string;
  series: string;
  fy: string;
  seq: number;
  /** The day it was issued (India) and its month, which the monthly summary counts it in. */
  issuedOn: string;
  month: string;
  issuedAt: Timestamp;
  branchId: string;
  supplier: Registration;
  recipient: { memberId: string; memberCode: string; name: string; address: string | null };
  /** Where the supply is: the member's state by their address, else the branch's (the supplier's location). */
  place: StateCode;
  /**
   * Where `place` was taken from: the member's address, or (their address names no state this recognises) the branch's
   * state or, failing that, the registration's. Staff see the latter two flagged in the list (older documents: absent).
   */
  placeFrom?: PlaceSource;
  interState: boolean;
  lines: InvoiceLine[];
  totals: Totals;
  pricesIncludeTax: boolean;
  paymentId: string;
  receiptNo: string | null;
  /** Credit notes: the refund and the invoice it reduces. */
  refundId?: string;
  of?: { invoiceId: string; number: string; issuedOn: string };
  reason?: string;
}

export type PlaceSource = 'member' | 'branch' | 'registration';

/** What a payment keeps of its invoice (and what its refunds have credited so far, so credit notes never exceed it). */
export interface InvoiceRef {
  invoiceId: string;
  number: string;
  totalMinor: number;
  taxableMinor: number;
  creditedMinor: number;
  creditedTaxableMinor: number;
}

export const sumTotals = (lines: Pick<InvoiceLine, 'taxableMinor' | 'cgstMinor' | 'sgstMinor' | 'igstMinor' | 'totalMinor'>[]): Totals => {
  const t = lines.reduce(
    (a, l) => ({
      taxableMinor: a.taxableMinor + l.taxableMinor,
      cgstMinor: a.cgstMinor + l.cgstMinor,
      sgstMinor: a.sgstMinor + l.sgstMinor,
      igstMinor: a.igstMinor + l.igstMinor,
      totalMinor: a.totalMinor + l.totalMinor,
    }),
    { taxableMinor: 0, cgstMinor: 0, sgstMinor: 0, igstMinor: 0, totalMinor: 0 },
  );
  return { ...t, taxMinor: t.cgstMinor + t.sgstMinor + t.igstMinor };
};

/** A document for the console and the member area (dates as text). */
export function invoiceView(d: DocumentSnapshot) {
  const i = d.data() as Invoice;
  return {
    id: d.id,
    type: i.type,
    number: i.number,
    issuedOn: i.issuedOn,
    branchId: i.branchId,
    gstin: i.supplier.gstin,
    memberId: i.recipient.memberId,
    memberCode: i.recipient.memberCode,
    memberName: i.recipient.name,
    place: i.place,
    placeFrom: i.placeFrom ?? null,
    interState: i.interState,
    totals: i.totals,
    paymentId: i.paymentId,
    receiptNo: i.receiptNo,
    of: i.of ?? null,
    refundId: i.refundId ?? null,
  };
}
export type InvoiceView = ReturnType<typeof invoiceView>;

export const monthOf = (issuedOn: string) => issuedOn.slice(0, 7);
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month (YYYY-MM)');
