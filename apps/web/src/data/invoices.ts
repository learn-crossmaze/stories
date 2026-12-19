// Receipts, GST invoices and member discounts (docs/INVOICES.md). Receipts are core billing: every member payment has
// one (`payments-receipt`). The tax invoices, credit notes, the GST settings and the monthly summary are the Invoices
// module (functions/src/invoices); member discounts, their approvals and reports the Member discounts module
// (functions/src/billing/discounts.ts).
import type { StateCode } from '../shared/states';
import { call, command } from './api';
import type { Duration } from './common';
import { downloadFile, openFile } from './files';

// ------------------------------------------------------------------ receipts and invoices of a payment

/** A payment's receipt, as the console opens it (the server checks `payments.view` at the payment's branch). */
export const openReceipt = (orgId: string, paymentId: string) => openFile('payments-receipt', { orgId, paymentId });
export const downloadReceipt = (orgId: string, paymentId: string) => downloadFile('payments-receipt', { orgId, paymentId });
export const openInvoice = (orgId: string, invoiceId: string) => openFile('invoices-pdf', { orgId, invoiceId });

// ------------------------------------------------------------------ GST settings

export const CHARGE_KINDS = ['SUBSCRIPTION', 'DELIVERY_FEE'] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];

export interface Registration {
  legalName: string;
  gstin: string;
  stateCode: StateCode;
  address: string;
  invoiceSeries: string;
  creditNoteSeries: string;
}

export interface ChargeTax {
  sac: string;
  ratePercent: number;
}

export interface InvoiceSettings {
  /** The organization's registration (null: no GSTIN, so receipts only, except at a branch with its own). */
  registration: Registration | null;
  charges: Record<ChargeKind, ChargeTax>;
  /** Plan prices include GST (else it is added on top when a plan is sold). */
  pricesIncludeTax: boolean;
  /** Branches with a GSTIN of their own. */
  branches: Record<string, Registration>;
  canConfigure: boolean;
}

export const invoiceSettings = (orgId: string) => call<InvoiceSettings>('invoices-settings', { orgId });
export const saveInvoiceSettings = (orgId: string, s: Pick<InvoiceSettings, 'registration' | 'charges' | 'pricesIncludeTax'>) =>
  command<{ on: boolean }>('invoices-saveSettings', { orgId, ...s });
export const saveBranchRegistration = (orgId: string, branchId: string, registration: Registration | null) =>
  command<{ own: boolean }>('invoices-saveBranch', { orgId, branchId, registration });

/** A GSTIN's shape: 2 digits of the state, the 10-character PAN, the entity number, Z, a check character. */
export const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** A series' shape, as the server takes it: capitals, digits, / and -, up to 6. */
export const SERIES_SHAPE = /^[A-Z0-9][A-Z0-9/-]{0,5}$/;

// ------------------------------------------------------------------ invoices and credit notes

export type DocumentType = 'INVOICE' | 'CREDIT_NOTE';

export interface Totals {
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  taxMinor: number;
  totalMinor: number;
}

export interface TaxDocument {
  id: string;
  type: DocumentType;
  number: string;
  issuedOn: string;
  branchId: string;
  gstin: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  place: StateCode;
  /** Where the place came from: the member's address, or (it names no state recognised) the branch's or the GSTIN's. */
  placeFrom: 'member' | 'branch' | 'registration' | null;
  interState: boolean;
  totals: Totals;
  paymentId: string;
  receiptNo: string;
  /** A credit note: the invoice it reduces. */
  of: { invoiceId: string; number: string; issuedOn: string } | null;
  refundId: string | null;
}

export const listTaxDocuments = (orgId: string, month: string, branchId: string | null, type: DocumentType | null) =>
  call<{ documents: TaxDocument[]; more: boolean }>('invoices-list', { orgId, month, branchId, type });

export interface MonthTotals {
  count: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
}

export interface B2cRow {
  rateBps: number;
  place: StateCode;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
}

export interface GstSummary {
  month: string;
  registrations: { gstin: string; legalName: string; invoices: MonthTotals; creditNotes: MonthTotals; b2c: B2cRow[] }[];
  creditNotes: TaxDocument[];
}

export const gstSummary = (orgId: string, month: string) => call<GstSummary>('invoices-summary', { orgId, month });

// ------------------------------------------------------------------ member discounts

export type DiscountKind = 'PERCENT' | 'AMOUNT';
export type DiscountStatus = 'ACTIVE' | 'ARCHIVED';

export interface Discount {
  id: string;
  name: string;
  kind: DiscountKind;
  percent: number | null;
  amountMinor: number | null;
  planIds: string[];
  validFrom: string | null;
  validTo: string | null;
  status: DiscountStatus;
  note: string;
}

export interface DiscountList {
  discounts: Discount[];
  /** A discount taking more than this off needs a second person before the payment is taken. */
  approvalAboveMinor: number;
  standardApprovalAboveMinor: number;
  canManage: boolean;
  /** Today in India (YYYY-MM-DD), to tell which discounts are offered now. */
  today: string;
}

export const listDiscounts = (orgId: string) => call<DiscountList>('discounts-list', { orgId });

export interface DiscountInput {
  discountId: string | null;
  name: string;
  kind: DiscountKind;
  percent: number | null;
  amountMinor: number | null;
  planIds: string[];
  validFrom: string | null;
  validTo: string | null;
  note: string;
}

export const saveDiscount = (orgId: string, d: DiscountInput) => command<{ discountId: string }>('discounts-save', { orgId, ...d });
export const setDiscountStatus = (orgId: string, discountId: string, status: DiscountStatus) => command('discounts-setStatus', { orgId, discountId, status });
export const saveDiscountLimit = (orgId: string, approvalAboveMinor: number) => command('discounts-saveSettings', { orgId, approvalAboveMinor });

/** Whether a discount is offered on a day and for a plan (the server checks again when it is given). */
export const usableOn = (d: Discount, today: string, planId: string | null) =>
  d.status === 'ACTIVE' && (!d.validFrom || today >= d.validFrom) && (!d.validTo || today <= d.validTo) && (!planId || !d.planIds.length || d.planIds.includes(planId));

export interface WaitingDiscount {
  subscriptionId: string;
  branchId: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  planName: string;
  duration: Duration | null;
  listPriceMinor: number | null;
  amountDue: { totalMinor: number };
  discount: { discountId: string; name: string; kind: DiscountKind; percent: number | null; amountMinor: number | null; offMinor: number; givenBy: { uid: string; name: string } };
  createdAt: string | null;
  givenByMe: boolean;
}

export const discountsToApprove = (orgId: string) => call<{ waiting: WaitingDiscount[] }>('discounts-toApprove', { orgId });
export const decideDiscount = (orgId: string, subscriptionId: string, decision: 'APPROVE' | 'REJECT', note: string) =>
  command('discounts-decide', { orgId, subscriptionId, decision, note });

export interface DiscountReportRow {
  discountId: string;
  name: string;
  branchId: string;
  month: string;
  count: number;
  offMinor: number;
  paidMinor: number;
}

export const discountReport = (orgId: string, from: string, to: string, branchId: string | null) =>
  call<{ rows: DiscountReportRow[] }>('discounts-report', { orgId, from, to, branchId });

// ------------------------------------------------------------------ selling a plan

/** What selling a plan comes to now (functions/src/billing/sale.ts): exactly what the sale will charge. */
export interface SaleQuote {
  duration: Duration;
  months: number;
  listPriceMinor: number;
  promoMinor: number;
  promoLabel: string | null;
  memberDiscountMinor: number;
  referralMinor: number;
  priceMinor: number;
  taxMinor: number;
  taxRateBps: number | null;
  subscriptionMinor: number;
  depositMinor: number;
  totalMinor: number;
  bonusDays: number;
  discount: { discountId: string; name: string; offMinor: number; needsApproval: boolean } | null;
  /** The partner's terms the member is on (docs/PARTNERS.md): taken off first; billed to the partner where it pays. */
  partner?: { name: string; offMinor: number; billTo: 'MEMBER' | 'PARTNER' } | null;
}

export const saleQuote = (orgId: string, memberId: string, planId: string, duration: Duration, discountId: string | null) =>
  call<SaleQuote>('subscriptions-quote', { orgId, memberId, planId, duration, ...(discountId ? { discountId } : {}) });
