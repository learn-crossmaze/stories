// Purchasing (docs/PURCHASING.md): what a vendor, a purchase order, its deliveries and a vendor's bill hold, the
// organization's settings (the approval thresholds, the tolerance on bills, the terms printed on an order), and the
// figures of an order's lines. Money is whole paise (D25), rounded only through core/money.ts.
import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { percentOf } from '../core/money.js';
import type { Actor } from '../core/rbac.js';
import { dateKeyIST } from '../core/time.js';
import type { PurchaseOrderStatus, VendorBillStatus, VendorStatus } from '../machines/purchasing.js';

export const vendorsCol = (orgId: string) => db.collection(`orgs/${orgId}/vendors`);
/** What makes a vendor unique, one document per key (`gstin:…`, `phone:…`), made in the same transaction as the vendor. */
export const vendorKeyRef = (orgId: string, key: string) => db.doc(`orgs/${orgId}/vendorKeys/${key}`);
/** A vendor's documents (a cancelled cheque, its PAN card, its GST certificate), one record per file stored. */
export const vendorDocsCol = (orgId: string, vendorId: string) => vendorsCol(orgId).doc(vendorId).collection('files');
export const ordersCol = (orgId: string) => db.collection(`orgs/${orgId}/purchaseOrders`);
export const receiptsCol = (orgId: string, orderId: string) => ordersCol(orgId).doc(orderId).collection('receipts');
export const billsCol = (orgId: string) => db.collection(`orgs/${orgId}/vendorBills`);
/**
 * A vendor's bill number as it is compared (capitals, no spaces: "inv 101" and "INV101" are one bill), and the index
 * document per vendor and number that lists the bills recorded with it (made in the same transaction as each bill).
 */
export const billNumberKey = (billNumber: string) => billNumber.toUpperCase().replace(/\s/g, '');
export const billKeyRef = (orgId: string, vendorId: string, billNumber: string) => db.doc(`orgs/${orgId}/vendorBillKeys/${vendorId}_${encodeURIComponent(billNumberKey(billNumber))}`);
/**
 * What a bill number's index document holds: the bills with that number from the vendor, not cancelled. A vendor bill
 * against an order names its order; a bill without one (Bills and expenses, `kind: 'EXPENSE'`) names its own number.
 */
export interface BillKey {
  vendorId: string;
  billNumber: string;
  bills: Record<string, { orderId: string | null; orderNumber: string; kind?: 'EXPENSE' }>;
}
export const settingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/purchasing`);
/** A branch's spend for a month, per vendor (by the bills' dates): a report reads a few of these, never the bills. */
export const spendRef = (orgId: string, branchId: string, month: string) => db.doc(`orgs/${orgId}/purchaseStats/${branchId}_${month}`);

// ------------------------------------------------------------------ small shared pieces

const realDay = (s: string) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)')
  .refine(realDay, 'must be a real date');
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month (YYYY-MM)');
export const todayIST = (now = new Date()) => dateKeyIST(now);
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** The largest amount anything here takes: ₹1 crore. */
export const MAX_AMOUNT = 1_000_000_000;
export const paise = z.number().int('must be in paise').min(0).max(MAX_AMOUNT);

/** ₹1,23,456.50 (as staff read amounts). */
export const rupees = (minor: number) => `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export interface Person {
  uid: string;
  name: string;
}
export const personOf = (actor: Actor): Person => ({ uid: actor.uid, name: actor.profile?.displayName || actor.email || 'Staff member' });

/** A branch still in use (nothing new is ordered for an archived one). Reads only. */
export async function readActiveBranch(tx: Transaction, orgId: string, branchId: string) {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED');
  return branch;
}

const iso = (t: FirebaseFirestore.Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

// ------------------------------------------------------------------ vendors

// The GSTIN's check is the core's (core/gst.ts), shared with members' invoices; kept here for purchasing's callers.
export { gstinCheck, gstinValid } from '../core/gst.js';

/**
 * A phone number as it is compared for duplicates: an Indian number (mobile or landline with its STD code) as
 * +91 and its 10 digits, any other with its country code; null when it isn't one.
 */
export function phoneKey(raw: string): string | null {
  const plus = raw.trim().startsWith('+');
  const digits = raw.replace(/\D/g, '');
  if (plus) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return null;
}

export const PAYMENT_TERMS_MAX = 180;

/** A PAN: five letters, four digits, a letter (AAAPL1234C). */
export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
/** A GSTIN carries its holder's PAN in characters 3 to 12. */
export const panOfGstin = (gstin: string) => gstin.slice(2, 12);
/** The documents kept for a vendor. */
export const VENDOR_DOC_KINDS = ['CHEQUE', 'PAN', 'GST'] as const;
export type VendorDocKind = (typeof VENDOR_DOC_KINDS)[number];
export const MAX_TAGS = 15;

/** What the vendor keeps of each document (the file is its own record under the vendor, `vendorDocsCol`). */
export interface VendorDocSummary {
  fileId: string;
  fileName: string;
  contentType: string;
  on: string;
}

export interface VendorBank {
  accountName: string;
  bankName: string;
  ifsc: string;
  /** The last 4 digits, all that any screen shows. */
  last4: string;
  /** Sealed (core/secrets.ts): never returned to a browser. */
  account: string;
}

export interface Vendor {
  name: string;
  nameLower: string;
  contactName: string;
  phone: string;
  email: string;
  gstin: string | null;
  address: { line1: string; line2: string; city: string; state: string; postalCode: string } | null;
  paymentTermsDays: number;
  bank: VendorBank | null;
  notes: string;
  status: VendorStatus;
  createdBy: Person;
  /** Its PAN (null for one added before PANs were asked for, or a non-resident without one). */
  pan?: string | null;
  /** A non-resident vendor (TDS under section 195). */
  nri?: boolean;
  /** Its bills need a purchase order (one without needs a reason). */
  poRequired?: boolean;
  /** What work it does ("Books", "Repairs"…), to find it by. */
  tags?: string[];
  documents?: Partial<Record<VendorDocKind, VendorDocSummary>>;
}

/**
 * What a vendor is missing for paying it properly (its PAN, bank account and the documents that prove them), for the
 * "Details missing" filter. A vendor added before these were asked for shows up there until it is completed.
 */
export function missingOf(v: Pick<Vendor, 'pan' | 'nri' | 'bank' | 'gstin' | 'documents'>): string[] {
  const docs = v.documents ?? {};
  const out: string[] = [];
  if (!v.pan && !v.nri) out.push('PAN');
  if (!v.bank) out.push('BANK');
  if (v.bank && !docs.CHEQUE) out.push('CHEQUE');
  if (v.pan && !docs.PAN) out.push('PAN_COPY');
  if (v.gstin && !docs.GST) out.push('GST_CERT');
  return out;
}

/** A vendor as the console shows it: the bank account by its last digits only. */
export function vendorView(d: DocumentSnapshot) {
  const v = d.data() as Vendor & { createdAt?: FirebaseFirestore.Timestamp; updatedAt?: FirebaseFirestore.Timestamp };
  return {
    vendorId: d.id,
    name: v.name,
    contactName: v.contactName,
    phone: v.phone,
    email: v.email,
    gstin: v.gstin,
    address: v.address,
    paymentTermsDays: v.paymentTermsDays,
    bank: v.bank ? { accountName: v.bank.accountName, bankName: v.bank.bankName, ifsc: v.bank.ifsc, last4: v.bank.last4 } : null,
    notes: v.notes,
    status: v.status,
    pan: v.pan ?? null,
    nri: v.nri ?? false,
    poRequired: v.poRequired ?? false,
    tags: v.tags ?? [],
    documents: Object.fromEntries(Object.entries(v.documents ?? {}).map(([k, d]) => [k, { fileName: d.fileName, on: d.on }])),
    missing: missingOf(v),
    createdAt: iso(v.createdAt),
    updatedAt: iso(v.updatedAt),
  };
}

/**
 * A vendor as someone who sees purchasing at some branches only learns of it: enough to pick it on an order. A vendor
 * belongs to no branch, so its contact, address, GSTIN and bank details need purchasing for all branches (D52).
 */
export function vendorSummary(d: DocumentSnapshot) {
  const v = d.data() as Vendor;
  return { vendorId: d.id, name: v.name, paymentTermsDays: v.paymentTermsDays, status: v.status, poRequired: v.poRequired ?? false, nri: v.nri ?? false, tags: v.tags ?? [] };
}

/** What an order keeps of its vendor, as it was when the order was raised (a later change to the vendor leaves it). */
export interface VendorOnOrder {
  id: string;
  name: string;
  gstin: string | null;
  phone: string;
  email: string;
  address: Vendor['address'];
  paymentTermsDays: number;
  pan?: string | null;
}

export const vendorOnOrder = (d: DocumentSnapshot): VendorOnOrder => {
  const v = d.data() as Vendor;
  return { id: d.id, name: v.name, gstin: v.gstin, phone: v.phone, email: v.email, address: v.address, paymentTermsDays: v.paymentTermsDays, pan: v.pan ?? null };
};

// ------------------------------------------------------------------ settings

export interface PurchasingSettings {
  /** An order up to this total (GST included) is approved as it is sent: nobody else needs to approve it. */
  selfApproveMinor: number;
  /** Above the self-approval amount and up to this, the branch's approvers decide; above it, those for all branches. */
  branchLimitMinor: number;
  /** A bill within this much of what was received at the order's prices is not flagged (rounding on the vendor's side). */
  billToleranceMinor: number;
  /** The organization's GSTIN, printed on its orders (empty: none printed). */
  gstin: string;
  /** Terms printed at the foot of every order. */
  terms: string;
  /**
   * Whether a bill (Bills and expenses) waits for approval by amount before it can be paid. Off (the standard): a
   * bill goes straight to "To pay" as it is sent, and the person who adds it keeps it in hand (D110).
   */
  billsNeedApproval: boolean;
  /** Whether a bill without a purchase order needs a reason, whatever its vendor (categories marked "No purchase order needed" never do). */
  billsNeedOrder: boolean;
  /** The highest TDS rate a payment may deduct, in basis points (30% = 3000). */
  tdsMaxBp: number;
}

export const DEFAULT_SETTINGS: PurchasingSettings = {
  selfApproveMinor: 500_000,
  branchLimitMinor: 5_000_000,
  billToleranceMinor: 100,
  gstin: '',
  terms: 'Please quote our order number on your delivery note and your bill. Books must be new and undamaged: damaged copies are returned.',
  billsNeedApproval: false,
  billsNeedOrder: false,
  tdsMaxBp: 3000,
};

/** The organization's settings (the standard ones where it has none). */
export function settingsOf(doc: DocumentSnapshot | undefined): PurchasingSettings {
  const s = doc?.exists ? doc.data() : undefined;
  const num = (k: keyof PurchasingSettings) => (typeof s?.[k] === 'number' ? (s[k] as number) : (DEFAULT_SETTINGS[k] as number));
  const text = (k: keyof PurchasingSettings) => (typeof s?.[k] === 'string' ? (s[k] as string) : (DEFAULT_SETTINGS[k] as string));
  const flag = (k: keyof PurchasingSettings) => (typeof s?.[k] === 'boolean' ? (s[k] as boolean) : (DEFAULT_SETTINGS[k] as boolean));
  return {
    selfApproveMinor: num('selfApproveMinor'),
    branchLimitMinor: num('branchLimitMinor'),
    billToleranceMinor: num('billToleranceMinor'),
    gstin: text('gstin'),
    terms: text('terms'),
    billsNeedApproval: flag('billsNeedApproval'),
    billsNeedOrder: flag('billsNeedOrder'),
    tdsMaxBp: num('tdsMaxBp'),
  };
}

/**
 * Who approves an order of this total: nobody else (approved as it is sent), the branch, or those for all branches.
 * An order with a line whose price isn't known yet (`unpriced`) has no total to measure against the self-approval
 * amount, so the branch approves it at least: leaving prices out never skips the approval (D110).
 */
export type ApprovalLevel = 'NONE' | 'BRANCH' | 'ORG';
export function levelFor(totalMinor: number, s: Pick<PurchasingSettings, 'selfApproveMinor' | 'branchLimitMinor'>, unpriced = false): ApprovalLevel {
  if (totalMinor <= s.selfApproveMinor) return unpriced ? 'BRANCH' : 'NONE';
  return totalMinor <= s.branchLimitMinor ? 'BRANCH' : 'ORG';
}

/** Whether any line of an order was entered without its price (the vendor's bill gives it). */
export const anyUnpriced = (lines: Pick<LineInput, 'unitPriceMinor'>[]) => lines.some((l) => l.unitPriceMinor <= 0);

// ------------------------------------------------------------------ an order's lines

/** An ISBN as the catalogue stores it: 13 digits, 978 or 979 first, with its check digit right (the console converts ISBN-10s). */
export function isbn13Valid(isbn: string): boolean {
  if (!/^97[89]\d{10}$/.test(isbn)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(isbn[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10) === isbn[12];
}

export const LINE_KINDS = ['BOOK', 'OTHER'] as const;
export type LineKind = (typeof LINE_KINDS)[number];
/** The GST rates an order line may carry, in basis points (printed books are exempt: 0). */
export const GST_RATES = [0, 500, 1200, 1800, 2800] as const;
export const MAX_LINES = 100;
export const MAX_QUANTITY = 10_000;

/** What a line is, as entered. */
export interface LineInput {
  kind: LineKind;
  /** A title in the catalogue (books). */
  bookId: string | null;
  /** A book's ISBN: one not in the catalogue yet is added when it is received (Receive books). */
  isbn: string | null;
  /** The book's title, or what the other item is. */
  title: string;
  author: string;
  quantity: number;
  unitPriceMinor: number;
  /** Discount in basis points of the price (10% = 1000). */
  discountBp: number;
  gstBp: number;
}

export interface LineFigures {
  grossMinor: number;
  discountMinor: number;
  taxableMinor: number;
  gstMinor: number;
  totalMinor: number;
}

export interface OrderLine extends LineInput, LineFigures {
  /** L1, L2, …: fixed once the order is approved (deliveries and bills refer to them). */
  lineId: string;
  receivedQty: number;
  billedQty: number;
}

/**
 * A quantity of a line at its price: before discount, the discount, after it, the GST on that and the total. Each is
 * rounded once (half away from zero), so a line's figures always add up.
 */
export function figuresFor(l: Pick<LineInput, 'unitPriceMinor' | 'discountBp' | 'gstBp'>, quantity: number): LineFigures {
  const grossMinor = l.unitPriceMinor * quantity;
  const discountMinor = percentOf(grossMinor, l.discountBp);
  const taxableMinor = grossMinor - discountMinor;
  const gstMinor = percentOf(taxableMinor, l.gstBp);
  return { grossMinor, discountMinor, taxableMinor, gstMinor, totalMinor: taxableMinor + gstMinor };
}

export const ZERO: LineFigures = { grossMinor: 0, discountMinor: 0, taxableMinor: 0, gstMinor: 0, totalMinor: 0 };
export const addFigures = (a: LineFigures, b: LineFigures): LineFigures => ({
  grossMinor: a.grossMinor + b.grossMinor,
  discountMinor: a.discountMinor + b.discountMinor,
  taxableMinor: a.taxableMinor + b.taxableMinor,
  gstMinor: a.gstMinor + b.gstMinor,
  totalMinor: a.totalMinor + b.totalMinor,
});

/** An order's lines with their figures, numbered L1, L2, … in the order given. */
export function orderLines(lines: LineInput[]): OrderLine[] {
  return lines.map((l, i) => ({ ...l, lineId: `L${i + 1}`, ...figuresFor(l, l.quantity), receivedQty: 0, billedQty: 0 }));
}

export const totalsOf = (lines: Pick<OrderLine, keyof LineFigures>[]): LineFigures => lines.reduce<LineFigures>((t, l) => addFigures(t, l), ZERO);

/** What is still to come on a line (never below 0), and what came beyond the order. */
export const stillToCome = (l: Pick<OrderLine, 'quantity' | 'receivedQty'>) => Math.max(0, l.quantity - l.receivedQty);
export const excessOf = (l: Pick<OrderLine, 'quantity' | 'receivedQty'>) => Math.max(0, l.receivedQty - l.quantity);
export const fullyReceived = (lines: Pick<OrderLine, 'quantity' | 'receivedQty'>[]) => lines.every((l) => l.receivedQty >= l.quantity);

/** The status an order moves to once deliveries are counted on its lines. */
export const statusAfterDelivery = (lines: Pick<OrderLine, 'quantity' | 'receivedQty'>[]): PurchaseOrderStatus => (fullyReceived(lines) ? 'RECEIVED' : 'PARTLY_RECEIVED');

// ------------------------------------------------------------------ orders

export interface PurchaseOrder {
  number: string;
  branchId: string;
  vendor: VendorOnOrder;
  orderDate: string;
  expectedOn: string | null;
  notes: string;
  lines: OrderLine[];
  totals: LineFigures;
  status: PurchaseOrderStatus;
  /** Set when it is sent for approval: who decides it, under the thresholds in effect then. */
  approval: { level: ApprovalLevel; selfApproveMinor: number; branchLimitMinor: number } | null;
  createdBy: Person;
  submittedAt: FirebaseFirestore.Timestamp | null;
  decidedBy: Person | null;
  decidedAt: FirebaseFirestore.Timestamp | null;
  decisionNote: string;
  /** How it went to the vendor: by email, on WhatsApp (to the number), or by hand. */
  sent: { method: 'EMAIL' | 'WHATSAPP' | 'MANUAL'; to: string | null; by: Person; on: string } | null;
  /** The PDF last emailed to the vendor (core/files.ts `purchaseOrderPdf`). */
  pdf: { path: string; bucket: string } | null;
  /** The total of the vendor's bills recorded against it (cancelled ones taken off). */
  billedMinor: number;
  closeReason: string;
  cancelReason: string;
}

/** An order as the console shows it, with what is short and what came beyond it per line. */
export function orderView(d: DocumentSnapshot) {
  const o = d.data() as PurchaseOrder & { createdAt?: FirebaseFirestore.Timestamp; updatedAt?: FirebaseFirestore.Timestamp };
  return {
    orderId: d.id,
    number: o.number,
    branchId: o.branchId,
    vendor: { id: o.vendor.id, name: o.vendor.name, gstin: o.vendor.gstin, email: o.vendor.email, phone: o.vendor.phone, paymentTermsDays: o.vendor.paymentTermsDays },
    orderDate: o.orderDate,
    expectedOn: o.expectedOn,
    notes: o.notes,
    lines: o.lines.map((l) => ({ ...l, short: stillToCome(l), excess: excessOf(l) })),
    totals: o.totals,
    status: o.status,
    approval: o.approval,
    createdBy: o.createdBy,
    submittedAt: iso(o.submittedAt),
    decidedBy: o.decidedBy,
    decidedAt: iso(o.decidedAt),
    decisionNote: o.decisionNote,
    sent: o.sent,
    billedMinor: o.billedMinor ?? 0,
    closeReason: o.closeReason ?? '',
    cancelReason: o.cancelReason ?? '',
    createdAt: iso(o.createdAt),
    updatedAt: iso(o.updatedAt),
  };
}

/** A line as a delivery records it: how many came and how many of those were beyond the order. */
export interface ReceiptLine {
  lineId: string;
  title: string;
  quantity: number;
  excess: number;
}

export interface Receipt {
  /** Where it was recorded: Receive books (copies made) or the order's page (other items). */
  source: 'COPIES' | 'ITEMS';
  lines: ReceiptLine[];
  /** Why more came than was ordered (needed when any did). */
  excessReason: string;
  note: string;
  by: Person;
  requestId: string;
}

// ------------------------------------------------------------------ bills

export interface BillLine {
  lineId: string;
  title: string;
  quantity: number;
  /** What this quantity comes to at the order's price (discount and GST included). */
  expectedMinor: number;
}

export type BillFlag =
  | { kind: 'MORE_THAN_RECEIVED'; lineId: string; title: string; billed: number; received: number }
  | { kind: 'AMOUNT_DIFFERS'; differenceMinor: number }
  /**
   * Lines billed that were ordered without a price: the bill gives their price, so nothing checks it but the reason
   * given. `pricedMinor` is what the priced lines billed come to (the bill can't be less than that by more than the
   * tolerance without AMOUNT_DIFFERS too).
   */
  | { kind: 'PRICE_FROM_BILL'; titles: string[]; pricedMinor: number }
  /** The vendor's same bill number is already recorded against other orders (one bill for several, or billed twice). */
  | { kind: 'SAME_NUMBER'; orderNumbers: string[] };

export interface VendorBill {
  orderId: string;
  orderNumber: string;
  branchId: string;
  vendor: { id: string; name: string };
  billNumber: string;
  billDate: string;
  month: string;
  dueOn: string;
  lines: BillLine[];
  amountMinor: number;
  gstMinor: number;
  expectedMinor: number;
  differenceMinor: number;
  flags: BillFlag[];
  differenceNote: string;
  status: VendorBillStatus;
  createdBy: Person;
  paid: { paidOn: string; reference: string; by: Person } | null;
  cancelReason: string;
  /**
   * What payments have settled (paid plus TDS deducted), paid out and deducted (paise), kept by expenses/payments.ts.
   * Absent on bills from before payments were records of their own: a PAID one is settled in full, an UNPAID one not.
   */
  settledMinor?: number;
  paidMinor?: number;
  tdsMinor?: number;
}

/** What is still owed on a vendor's bill. */
export const billOutstanding = (b: Pick<VendorBill, 'amountMinor' | 'status' | 'settledMinor'>) =>
  b.status === 'CANCELLED' ? 0 : Math.max(0, b.amountMinor - (b.settledMinor ?? (b.status === 'PAID' ? b.amountMinor : 0)));

export function billView(d: DocumentSnapshot, today = todayIST()) {
  const b = d.data() as VendorBill & { createdAt?: FirebaseFirestore.Timestamp };
  return {
    billId: d.id,
    orderId: b.orderId,
    orderNumber: b.orderNumber,
    branchId: b.branchId,
    vendor: b.vendor,
    billNumber: b.billNumber,
    billDate: b.billDate,
    dueOn: b.dueOn,
    overdue: (b.status === 'UNPAID' || b.status === 'PART_PAID') && b.dueOn < today,
    lines: b.lines,
    amountMinor: b.amountMinor,
    gstMinor: b.gstMinor,
    expectedMinor: b.expectedMinor,
    differenceMinor: b.differenceMinor,
    flags: b.flags,
    differenceNote: b.differenceNote,
    status: b.status,
    createdBy: b.createdBy,
    paid: b.paid ? { paidOn: b.paid.paidOn, reference: b.paid.reference, by: b.paid.by.name } : null,
    cancelReason: b.cancelReason ?? '',
    settledMinor: b.settledMinor ?? (b.status === 'PAID' ? b.amountMinor : 0),
    paidMinor: b.paidMinor ?? (b.status === 'PAID' ? b.amountMinor : 0),
    tdsMinor: b.tdsMinor ?? 0,
    outstandingMinor: billOutstanding(b),
    createdAt: iso(b.createdAt),
  };
}
