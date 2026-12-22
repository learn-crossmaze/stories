// Purchases & payments (docs/EXPENSES.md §4): one list of a branch's bills (those without an order and vendors' bills
// against orders), payments as records of their own (in full or in parts, with TDS and the account paid from,
// corrected or reversed with a reason), the payments register and the company's bank accounts. Server:
// functions/src/expenses/register.ts, payments.ts, accounts.ts.
import { call, command } from './api';

export type BillKind = 'EXPENSE' | 'VENDOR_BILL';
/** The one status the list of bills shows, whichever kind of bill. */
export type BillState = 'TO_PAY' | 'PART_PAID' | 'PAID' | 'WAITING' | 'SENT_BACK' | 'CANCELLED';
export const BILL_VIEWS = ['TO_PAY', 'DUE', 'PAID', 'ALL'] as const;
export type BillsView = (typeof BILL_VIEWS)[number];
/** How a bill was paid. `BANK`: another kind of bank transfer; `PETTY_CASH`: the branch's petty cash (the cash book). */
export const MODES = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'CHEQUE', 'BANK', 'CASH', 'PETTY_CASH'] as const;
export type Mode = (typeof MODES)[number];
/** The modes paid through a bank: they name the account and a reference. */
export const BANK_MODES: readonly Mode[] = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'CHEQUE', 'BANK'];

export interface Person {
  uid: string;
  name: string;
}

export interface BillRow {
  kind: BillKind;
  /** The expense's or the vendor bill's id. */
  id: string;
  /** Ours (EX-…) for a bill without an order; the order's for one against an order. */
  number: string;
  vendor: { id: string | null; name: string };
  billNumber: string;
  billDate: string;
  dueOn: string | null;
  category: string | null;
  order: { id: string; number: string } | null;
  amountMinor: number;
  gstMinor: number;
  settledMinor: number;
  outstandingMinor: number;
  state: BillState;
  overdue: boolean;
  raisedBy: Person;
}

export interface BillList {
  bills: BillRow[];
  today: string;
  /** Which kinds the caller sees. */
  sees: { expenses: boolean; vendorBills: boolean };
  full: boolean;
  totals: { outstandingMinor: number; overdue: number };
}

export interface Payment {
  billPaymentId: string;
  number: string;
  branchId: string;
  bill: { kind: BillKind; id: string; number: string; billNumber: string; orderNumber: string | null; category: string | null };
  /** The PAN only for those who pay the branch's bills or see vendors' details. */
  vendor: { id: string | null; name: string; pan: string | null; nri: boolean };
  paidOn: string;
  amountMinor: number;
  tdsMinor: number;
  /** Basis points (2% = 200). */
  tdsBp: number;
  tdsSection: string;
  mode: Mode;
  reference: string;
  account: { id: string; name: string; last4: string } | null;
  advance: boolean;
  note: string;
  status: 'RECORDED' | 'REVERSED';
  createdBy: Person;
  corrections: { on: string; by: string; reason: string }[];
  reversal: { on: string; by: string; reason: string } | null;
  /** Made before payments were records of their own (recorded from its bill): kept as it was. */
  earlier: boolean;
  createdAt: string | null;
  /** The caller may correct or reverse it (theirs, or they change everyone's). */
  canChange: boolean;
}

export interface PayForm {
  bill: {
    kind: BillKind;
    billId: string;
    number: string;
    branchId: string;
    vendor: string;
    amountMinor: number;
    gstMinor: number;
    settledMinor: number;
    owedMinor: number;
    status: string;
    open: boolean;
  };
  vendor: { id: string | null; pan: string | null; nri: boolean; bank: { accountName: string; bankName: string; ifsc: string; last4: string } | null } | null;
  tdsMaxBp: number;
  /** The part of the bill before GST, which TDS is worked out on. */
  taxableMinor: number;
}

export interface BankAccount {
  accountId: string;
  name: string;
  bankName: string;
  ifsc: string;
  last4: string;
  /** The branches that may pay from it; null: every branch. */
  branchIds: string[] | null;
  status: 'ACTIVE' | 'CLOSED';
}

/** What a payment is: its figures, how it was paid and from where. */
export interface PaymentInput {
  paidOn: string | null;
  amountMinor: number;
  tdsMinor: number;
  tdsBp: number;
  tdsSection: string;
  mode: Mode;
  reference: string;
  accountId: string | null;
  advance: boolean;
  note: string;
}

/** The ids a call names a bill by: `expenseId` for one without an order, `billId` for a vendor's against an order. */
const billIds = (kind: BillKind, id: string) => (kind === 'EXPENSE' ? { expenseId: id, billId: null } : { expenseId: null, billId: id });

export const listFinanceBills = (orgId: string, branchId: string, view: BillsView, vendorId: string | null) => call<BillList>('finance-bills', { orgId, branchId, view, vendorId });
export const payForm = (orgId: string, kind: BillKind, id: string) => call<PayForm>('finance-payForm', { orgId, ...billIds(kind, id) });
export const payBill = (orgId: string, kind: BillKind, id: string, input: PaymentInput) =>
  command<{ billPaymentId: string; number: string; status: string }>('finance-pay', { orgId, ...billIds(kind, id), ...input });
export const correctPayment = (orgId: string, billPaymentId: string, input: PaymentInput & { paidOn: string; reason: string }) => command('finance-correctPayment', { orgId, billPaymentId, ...input });
export const reversePayment = (orgId: string, billPaymentId: string, reason: string) => command('finance-reversePayment', { orgId, billPaymentId, reason });
/** The branch's payments (one vendor's, between two days), or one bill's. */
export const listPayments = (orgId: string, branchId: string, filter: { vendorId?: string | null; bill?: { kind: BillKind; id: string } | null; from?: string | null; to?: string | null }) =>
  call<{ payments: Payment[]; full: boolean }>('finance-payments', {
    orgId,
    branchId,
    vendorId: filter.vendorId ?? null,
    bill: filter.bill ?? null,
    from: filter.from ?? null,
    to: filter.to ?? null,
  });

/** The company's bank accounts: every one for those who keep them, those a branch may pay from otherwise. */
export const listBankAccounts = (orgId: string, branchId: string | null = null) => call<{ accounts: BankAccount[]; canEdit: boolean }>('finance-bankAccounts', { orgId, branchId });
export const saveBankAccount = (orgId: string, accountId: string | null, input: { name: string; bankName: string; ifsc: string; accountNumber: string; branchIds: string[] | null }) =>
  command<{ accountId: string }>('finance-saveBankAccount', { orgId, accountId, ...input });
export const setBankAccountStatus = (orgId: string, accountId: string, status: BankAccount['status']) => command('finance-setBankAccountStatus', { orgId, accountId, status });

/** A rate in basis points of an amount, rounded half away from zero (functions/src/core/money.ts percentOf). */
export function percentOfMinor(taxableMinor: number, bp: number) {
  const n = taxableMinor * bp;
  const q = Math.trunc(n / 10_000);
  const r = Math.abs(n % 10_000);
  return r * 2 >= 10_000 ? q + Math.sign(n) : q;
}

/** `amount` × `part` ÷ `of`, rounded half away from zero (functions/src/core/money.ts prorate). */
export function prorateMinor(amount: number, part: number, of: number) {
  if (of <= 0) return 0;
  const n = BigInt(amount) * BigInt(part);
  const d = BigInt(of);
  const q = n / d;
  const r = n % d;
  const abs = r < 0n ? -r : r;
  return Number(abs * 2n >= d ? q + (n < 0n ? -1n : 1n) : q);
}

/** Paise rounded to whole rupees, half away from zero, still in paise (functions/src/core/money.ts wholeRupees). */
export function wholeRupeesMinor(paise: number) {
  const q = Math.trunc(paise / 100);
  const r = Math.abs(paise % 100);
  return (r * 2 >= 100 ? q + Math.sign(paise) : q) * 100;
}

/** TDS at a rate on the part before GST, in whole rupees as it is deducted (section 288B). */
export const tdsAt = (taxableMinor: number, bp: number) => wholeRupeesMinor(percentOfMinor(taxableMinor, bp));
