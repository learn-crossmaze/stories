// Purchasing (docs/PURCHASING.md): vendors, purchase orders approved by amount and sent to the vendor, books received
// against an order (Receive books) and other items on the order, vendor bills checked against what came, the reports
// and the settings. Server: functions/src/purchasing.
import { call, command } from './api';
import { openFile } from './files';

export const ORDER_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type OrderView = 'OPEN' | 'ALL' | OrderStatus;
export const BILL_STATUSES = ['UNPAID', 'PAID', 'CANCELLED'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];
export type BillView = 'UNPAID' | 'DUE' | 'PAID' | 'ALL';
export type LineKind = 'BOOK' | 'OTHER';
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
}

/** What someone who sees purchasing at some branches only learns of a vendor: enough to pick it on an order (D52). */
export type VendorSummary = Pick<Vendor, 'vendorId' | 'name' | 'paymentTermsDays' | 'status'>;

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
  sent: { method: 'EMAIL' | 'MANUAL'; to: string | null; by: Person; on: string } | null;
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
}

export interface OrderDetail {
  order: Order;
  receipts: Receipt[];
  bills: Bill[];
  /** Where it goes by email: the vendor's address as it is now under Vendors (null for those who don't send it). */
  sendTo: string | null;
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
export const sendOrder = (orgId: string, orderId: string, method: 'EMAIL' | 'MANUAL', email = '') =>
  command<{ status: OrderStatus; emailed: boolean; to: string | null }>('purchasing-send', { orgId, orderId, method, email });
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
export const payBill = (orgId: string, billId: string, paidOn: string, reference: string) => command('purchasing-payBill', { orgId, billId, paidOn, reference });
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

/** Who approves an order of this total under the settings: nobody else, the branch, or those for all branches. */
export const levelFor = (totalMinor: number, s: Pick<PurchasingSettings, 'selfApproveMinor' | 'branchLimitMinor'>) =>
  totalMinor <= s.selfApproveMinor ? 'NONE' : totalMinor <= s.branchLimitMinor ? 'BRANCH' : 'ORG';
