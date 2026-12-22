// Purchasing (docs/PURCHASING.md): vendors, purchase orders approved by amount and sent to the vendor, books received
// against an order (Receive books) and other items on the order, vendor bills checked against what came, the reports
// and the settings. Server: functions/src/purchasing.
import { call, command } from './api';
import { uploadOf } from './cash';
import { openFile } from './files';

export const ORDER_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type OrderView = 'OPEN' | 'ALL' | OrderStatus;
export const BILL_STATUSES = ['UNPAID', 'PART_PAID', 'PAID', 'CANCELLED'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];
export type BillView = 'UNPAID' | 'DUE' | 'PAID' | 'ALL';
export type LineKind = 'BOOK' | 'OTHER';
/** How an order goes to its vendor: by email (with the PDF), on WhatsApp from the staff member's phone, or by hand. */
export type SendMethod = 'EMAIL' | 'WHATSAPP' | 'MANUAL';
/** GST rates an order line may carry, in basis points (printed books: 0). */
export const GST_RATES = [0, 500, 1200, 1800, 2800] as const;

export interface Person {
  uid: string;
  name: string;
}

export interface Address {
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
}

export interface Vendor {
  vendorId: string;
  name: string;
  contactName: string;
  phone: string;
  email: string;
  gstin: string | null;
  address: Address | null;
  paymentTermsDays: number;
  /** Only the last digits of the account: the number itself never leaves the server. */
  bank: { accountName: string; bankName: string; ifsc: string; last4: string } | null;
  notes: string;
  status: 'ACTIVE' | 'INACTIVE';
  /** Its PAN (null: one added before PANs were asked for, or a non-resident without one). */
  pan: string | null;
  /** A non-resident vendor (TDS under section 195). */
  nri: boolean;
  /** Its bills need a purchase order (one without needs a reason). */
  poRequired: boolean;
  /** What work it does, to find it by. */
  tags: string[];
  /** The documents kept for it, by kind (the file itself opens through `openVendorDocument`). */
  documents: Partial<Record<VendorDocKind, { fileName: string; on: string }>>;
  /** What it is missing to be paid properly ("Details missing"). */
  missing: VendorMissing[];
}

export const VENDOR_DOC_KINDS = ['CHEQUE', 'PAN', 'GST'] as const;
export type VendorDocKind = (typeof VENDOR_DOC_KINDS)[number];
export type VendorMissing = 'PAN' | 'BANK' | 'CHEQUE' | 'PAN_COPY' | 'GST_CERT';

/** What someone who sees purchasing at some branches only learns of a vendor: enough to pick it on an order (D52). */
export type VendorSummary = Pick<Vendor, 'vendorId' | 'name' | 'paymentTermsDays' | 'status' | 'poRequired' | 'nri' | 'tags'>;

/** The vendors with every detail (for those who see purchasing for all branches), or only to pick from. */
export type VendorList = { details: true; vendors: Vendor[]; canManage: boolean } | { details: false; vendors: VendorSummary[]; canManage: boolean };

export interface VendorInput {
  name: string;
  contactName: string;
  phone: string;
  email: string;
  gstin: string;
  address: Address | null;
  paymentTermsDays: number;
  /** `accountNumber` empty: keep the one saved. */
  bank: { accountName: string; bankName: string; ifsc: string; accountNumber: string } | null;
  notes: string;
  pan: string;
  nri: boolean;
  poRequired: boolean;
  tags: string[];
}

export interface LineFigures {
  grossMinor: number;
  discountMinor: number;
  taxableMinor: number;
  gstMinor: number;
  totalMinor: number;
}

/** A line as typed into the order form. */
export interface LineInput {
  kind: LineKind;
  bookId: string | null;
  isbn: string | null;
  title: string;
  author: string;
  quantity: number;
  unitPriceMinor: number;
  discountBp: number;
  gstBp: number;
}

export interface OrderLine extends LineInput, LineFigures {
  lineId: string;
  receivedQty: number;
  billedQty: number;
  /** Still to come, and what came beyond the order. */
  short: number;
  excess: number;
}

export interface Order {
  orderId: string;
  number: string;
  branchId: string;
  vendor: { id: string; name: string; gstin: string | null; email: string; phone: string; paymentTermsDays: number };
  orderDate: string;
  expectedOn: string | null;
  notes: string;
  lines: OrderLine[];
  totals: LineFigures;
  status: OrderStatus;
  approval: { level: 'NONE' | 'BRANCH' | 'ORG'; selfApproveMinor: number; branchLimitMinor: number } | null;
  createdBy: Person;
  submittedAt: string | null;
  decidedBy: Person | null;
  decidedAt: string | null;
  decisionNote: string;
  sent: { method: SendMethod; to: string | null; by: Person; on: string } | null;
  billedMinor: number;
  closeReason: string;
  cancelReason: string;
  createdAt: string | null;
}

export interface Receipt {
  receiptId: string;
  source: 'COPIES' | 'ITEMS';
  lines: { lineId: string; title: string; quantity: number; excess: number }[];
  excessReason: string;
  note: string;
  by: string;
  at: string | null;
}

export type BillFlag =
  | { kind: 'MORE_THAN_RECEIVED'; lineId: string; title: string; billed: number; received: number }
  | { kind: 'AMOUNT_DIFFERS'; differenceMinor: number }
  /** Lines billed that were ordered without a price: the bill gave their price. */
  | { kind: 'PRICE_FROM_BILL'; titles: string[]; pricedMinor: number }
  /** The vendor's same bill number is already recorded against these other orders. */
  | { kind: 'SAME_NUMBER'; orderNumbers: string[] };

export interface Bill {
  billId: string;
  orderId: string;
  orderNumber: string;
  branchId: string;
  vendor: { id: string; name: string };
  billNumber: string;
  billDate: string;
  dueOn: string;
  overdue: boolean;
  lines: { lineId: string; title: string; quantity: number; expectedMinor: number }[];
  amountMinor: number;
  gstMinor: number;
  expectedMinor: number;
  differenceMinor: number;
  flags: BillFlag[];
  differenceNote: string;
  status: BillStatus;
  createdBy: Person;
  paid: { paidOn: string; reference: string; by: string } | null;
  cancelReason: string;
  /** Settled by its payments (paid plus TDS deducted), of which paid out and deducted; still owed. */
  settledMinor: number;
  paidMinor: number;
  tdsMinor: number;
  outstandingMinor: number;
}

export interface OrderDetail {
  order: Order;
  receipts: Receipt[];
  bills: Bill[];
  /** Where it goes by email: the vendor's address as it is now under Vendors (null for those who don't send it). */
  sendTo: string | null;
  /** The vendor's phone as it is now, for WhatsApp (null for those who don't send it). */
  sendPhone: string | null;
  /** What the caller may do with it now (the server checks again). */
  can: { edit: boolean; withdraw: boolean; decide: boolean; send: boolean; receiveItems: boolean; bill: boolean; cancel: boolean; close: boolean };
}

/** An order open for deliveries, with the books still to come (Receive books). */
export interface ReceivableOrder {
  orderId: string;
  number: string;
  vendor: string;
  orderDate: string;
  expectedOn: string | null;
  status: OrderStatus;
  lines: {
    lineId: string;
    bookId: string | null;
    isbn: string | null;
    title: string;
    author: string;
    quantity: number;
    receivedQty: number;
    toCome: number;
    unitPriceMinor: number;
    discountBp: number;
  }[];
}

export interface PurchasingSettings {
  selfApproveMinor: number;
  branchLimitMinor: number;
  billToleranceMinor: number;
  gstin: string;
  terms: string;
  /** Bills wait for approval by amount before they can be paid (off: straight to "To pay"). */
  billsNeedApproval: boolean;
  /** Every bill without a purchase order needs a reason (categories marked "No purchase order needed" never do). */
  billsNeedOrder: boolean;
  /** The highest TDS rate a payment may deduct (basis points). */
  tdsMaxBp: number;
}

export interface SpendRow {
  billedMinor: number;
  gstMinor: number;
  paidMinor: number;
  unpaidMinor: number;
  count: number;
}

export interface Report {
  branches: { branchId: string; name: string; code: string }[];
  months: string[];
  openOrders: {
    orderId: string;
    number: string;
    branchId: string;
    vendor: string;
    orderDate: string;
    expectedOn: string | null;
    status: OrderStatus;
    totalMinor: number;
    billedMinor: number;
    toComeMinor: number;
    overdue: boolean;
  }[];
  pendingDeliveries: {
    orderId: string;
    number: string;
    branchId: string;
    vendor: string;
    lineId: string;
    kind: LineKind;
    title: string;
    isbn: string | null;
    ordered: number;
    received: number;
    toCome: number;
    expectedOn: string | null;
    overdue: boolean;
  }[];
  spend: { byVendor: (SpendRow & { vendorId: string; name: string })[]; byBranch: (SpendRow & { branchId: string })[]; total: SpendRow };
}

// ------------------------------------------------------------------ vendors

export const listVendors = (orgId: string, all = false) => call<VendorList>('vendors-list', { orgId, all });
export const saveVendor = (orgId: string, vendorId: string | null, input: VendorInput) => command<{ vendorId: string }>('vendors-save', { orgId, vendorId, ...input });
export const setVendorStatus = (orgId: string, vendorId: string, status: Vendor['status']) => command('vendors-setStatus', { orgId, vendorId, status });
/** Keeps one of a vendor's documents (replacing the one kept before). */
export const saveVendorDocument = async (orgId: string, vendorId: string, kind: VendorDocKind, file: File) => command('vendors-saveDocument', { orgId, vendorId, kind, file: await uploadOf(file) });
export const removeVendorDocument = (orgId: string, vendorId: string, kind: VendorDocKind) => command('vendors-removeDocument', { orgId, vendorId, kind });
/** One of a vendor's documents, in the console's file viewer. */
export const openVendorDocument = (orgId: string, vendorId: string, kind: VendorDocKind) => openFile('vendors-document', { orgId, vendorId, kind });

// ------------------------------------------------------------------ orders

export const listOrders = (orgId: string, branchId: string, view: OrderView = 'OPEN') => call<{ orders: Order[] }>('purchasing-list', { orgId, branchId, view }).then((r) => r.orders);
export const ordersToApprove = (orgId: string) => call<{ orders: Order[] }>('purchasing-toApprove', { orgId }).then((r) => r.orders);
export const getOrder = (orgId: string, orderId: string) => call<OrderDetail>('purchasing-get', { orgId, orderId });
export const receivableOrders = (orgId: string, branchId: string) => call<{ orders: ReceivableOrder[] }>('purchasing-receivable', { orgId, branchId }).then((r) => r.orders);

export interface OrderInput {
  vendorId: string;
  orderDate: string;
  expectedOn: string | null;
  notes: string;
  lines: LineInput[];
}
/** Raises an order (`orderId` null) or changes a draft; `submit` sends it for approval too. */
export const saveOrder = (orgId: string, branchId: string, orderId: string | null, input: OrderInput, submit: boolean) =>
  command<{ orderId: string; number: string; status: OrderStatus }>('purchasing-save', { orgId, branchId, orderId, ...input, submit });
export const withdrawOrder = (orgId: string, orderId: string) => command('purchasing-withdraw', { orgId, orderId });
export const approveOrder = (orgId: string, orderId: string, note: string) => command('purchasing-approve', { orgId, orderId, note });
export const sendBackOrder = (orgId: string, orderId: string, reason: string) => command('purchasing-sendBack', { orgId, orderId, reason });
export const cancelOrder = (orgId: string, orderId: string, reason: string) => command('purchasing-cancel', { orgId, orderId, reason });
export const closeOrder = (orgId: string, orderId: string, reason: string) => command('purchasing-close', { orgId, orderId, reason });
export const sendOrder = (orgId: string, orderId: string, method: SendMethod, to: { email?: string; phone?: string } = {}) =>
  command<{ status: OrderStatus; emailed: boolean; to: string | null; whatsapp: { phone: string; text: string } | null }>('purchasing-send', {
    orgId,
    orderId,
    method,
    email: to.email ?? '',
    phone: to.phone ?? '',
  });
/** The order as a PDF, in the console's file viewer. */
export const openOrderPdf = (orgId: string, orderId: string) => openFile('purchasing-pdf', { orgId, orderId });
export const receiveItems = (orgId: string, orderId: string, lines: { lineId: string; quantity: number }[], excessReason: string, note: string) =>
  command('purchasing-receiveItems', { orgId, orderId, lines, excessReason, note });

// ------------------------------------------------------------------ bills

export interface BillInput {
  billNumber: string;
  billDate: string;
  dueOn: string | null;
  lines: { lineId: string; quantity: number }[];
  amountMinor: number;
  gstMinor: number;
  differenceNote: string;
}
export const saveBill = (orgId: string, orderId: string, input: BillInput) =>
  command<{ billId: string; dueOn: string; flags: BillFlag[]; expectedMinor: number; differenceMinor: number }>('purchasing-saveBill', { orgId, orderId, ...input });
export const cancelBill = (orgId: string, billId: string, reason: string) => command('purchasing-cancelBill', { orgId, billId, reason });
export const listBills = (orgId: string, branchId: string, view: BillView = 'UNPAID') => call<{ bills: Bill[]; today: string }>('purchasing-bills', { orgId, branchId, view });

// ------------------------------------------------------------------ reports and settings

/**
 * One branch, or (`branchId` null) every branch the caller sees purchasing at; months YYYY-MM, at most 12. No branch is
 * sent for every branch: a branch sent as null would ask for head office's switch, and Purchasing may be on at some
 * branches only.
 */
export const purchasingReport = (orgId: string, branchId: string | null, from: string, to: string) => call<Report>('purchasing-report', { orgId, ...(branchId ? { branchId } : {}), from, to });
export const purchasingSettings = (orgId: string) => call<{ settings: PurchasingSettings; standard: PurchasingSettings; canEdit: boolean }>('purchasing-settings', { orgId });
export const savePurchasingSettings = (orgId: string, s: PurchasingSettings) => command('purchasing-saveSettings', { orgId, ...s });

// ------------------------------------------------------------------ figures (as the server works them out)

/** A rate in basis points, rounded half away from zero (functions/src/core/money.ts percentOf). */
const percentOf = (amount: number, bp: number) => {
  const n = amount * bp;
  const q = Math.trunc(n / 10_000);
  const r = Math.abs(n % 10_000);
  return r * 2 >= 10_000 ? q + Math.sign(n) : q;
};

/** A line's figures for a quantity, as the server works them out (shown while the order is typed; the server's are kept). */
export function lineFigures(l: Pick<LineInput, 'unitPriceMinor' | 'discountBp' | 'gstBp'>, quantity: number): LineFigures {
  const grossMinor = l.unitPriceMinor * quantity;
  const discountMinor = percentOf(grossMinor, l.discountBp);
  const taxableMinor = grossMinor - discountMinor;
  const gstMinor = percentOf(taxableMinor, l.gstBp);
  return { grossMinor, discountMinor, taxableMinor, gstMinor, totalMinor: taxableMinor + gstMinor };
}

export const totalsOf = (lines: LineFigures[]): LineFigures =>
  lines.reduce(
    (t, l) => ({
      grossMinor: t.grossMinor + l.grossMinor,
      discountMinor: t.discountMinor + l.discountMinor,
      taxableMinor: t.taxableMinor + l.taxableMinor,
      gstMinor: t.gstMinor + l.gstMinor,
      totalMinor: t.totalMinor + l.totalMinor,
    }),
    { grossMinor: 0, discountMinor: 0, taxableMinor: 0, gstMinor: 0, totalMinor: 0 },
  );

/**
 * Who approves an order of this total under the settings: nobody else, the branch, or those for all branches. One with a
 * line whose price isn't known yet is approved by the branch at least (the server decides the same way).
 */
export const levelFor = (totalMinor: number, s: Pick<PurchasingSettings, 'selfApproveMinor' | 'branchLimitMinor'>, unpriced = false) =>
  totalMinor <= s.selfApproveMinor ? (unpriced ? 'BRANCH' : 'NONE') : totalMinor <= s.branchLimitMinor ? 'BRANCH' : 'ORG';
