// Bills and expenses (docs/EXPENSES.md): raised at a branch with the bill attached, approved by amount (the branch's
// limit, then those for all branches; never by the person who raised it), paid from petty cash or by bank, the bills
// due, the monthly reports and the settings. Server: functions/src/expenses.
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export const KINDS = ['EXPENSE', 'BILL'] as const;
export type ExpenseKind = (typeof KINDS)[number];
export const STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PAID'] as const;
export type ExpenseStatus = (typeof STATUSES)[number];
export type PayMethod = 'PETTY_CASH' | 'BANK';
export type ListView = 'ALL' | 'MINE' | ExpenseStatus;
export type Level = 'BRANCH' | 'ORG';

export interface Person {
  uid: string;
  name: string;
}

export interface Category {
  id: string;
  name: string;
  active: boolean;
}

export interface Expense {
  expenseId: string;
  number: string;
  branchId: string;
  kind: ExpenseKind;
  category: { id: string; name: string };
  vendor: string;
  description: string;
  billNumber: string;
  billDate: string;
  amountMinor: number;
  gstMinor: number;
  dueOn: string | null;
  file: { fileName: string; contentType: string } | null;
  noBillReason: string;
  status: ExpenseStatus;
  approval: { level: Level; limitMinor: number } | null;
  /** While it waits: the raiser's manager, who decides it first until `escalateAt` (reporting lines, D64). */
  line?: { managerUid: string; managerName: string; escalateAt: string | null } | null;
  createdBy: Person;
  submittedAt: string | null;
  decidedBy: Person | null;
  decidedAt: string | null;
  decisionNote: string;
  paid: { method: PayMethod; paidOn: string; reference: string; entryId: string | null; by: string } | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ExpenseDetail {
  expense: Expense;
  /** What the caller may do with it now (the server checks again). */
  /** `payFromPetty`: paying from the petty cash too (the cash book's right at the branch, where it is On). */
  can: { edit: boolean; withdraw: boolean; decide: boolean; pay: boolean; payFromPetty: boolean };
}

/** Where a value in effect comes from (functions/src/core/overrides.ts). */
export interface InEffect<T> {
  value: T;
  from: 'branch' | 'org' | 'default';
}

export interface ExpenseForm {
  categories: Category[];
  limit: InEffect<number>;
  dueSoonDays: number;
}

export interface DueBill extends Expense {
  daysLeft: number;
  overdue: boolean;
  dueSoon: boolean;
}

export interface ReportCategory {
  categoryId: string;
  name: string;
  amountMinor: number;
  gstMinor: number;
  count: number;
}

export interface ReportBranch {
  branchId: string;
  name: string;
  approvedMinor: number;
  gstMinor: number;
  approvedCount: number;
  paidMinor: number;
  paidCount: number;
  pettyCashMinor: number;
  bankMinor: number;
  categories: ReportCategory[];
}

export interface Report {
  month: string;
  branches: ReportBranch[];
  categories: ReportCategory[];
  totals: { approvedMinor: number; gstMinor: number; paidMinor: number; approvedCount: number };
}

export interface ExpenseSettings {
  categories: Category[];
  limitMinor: number;
  dueSoonDays: number;
}

/** What staff type in for an expense. */
export interface ExpenseInput {
  kind: ExpenseKind;
  categoryId: string;
  vendor: string;
  description: string;
  billNumber: string;
  billDate: string;
  amountMinor: number;
  gstMinor: number;
  dueOn: string | null;
  noBillReason: string;
}

export const expenseForm = (orgId: string, branchId: string) => call<ExpenseForm>('expenses-form', { orgId, branchId });
export const listExpenses = (orgId: string, branchId: string, view: ListView = 'ALL') => call<{ seesAll: boolean; expenses: Expense[] }>('expenses-list', { orgId, branchId, view });
/** Waiting for the caller's decision, at every branch they approve at (never their own). */
export const expensesToApprove = (orgId: string) => call<{ expenses: Expense[] }>('expenses-toApprove', { orgId }).then((r) => r.expenses);
export const getExpense = (orgId: string, expenseId: string) => call<ExpenseDetail>('expenses-get', { orgId, expenseId });
export const fetchBill = (orgId: string, expenseId: string) => fetchFile('expenses-file', { orgId, expenseId });

/**
 * Raises an expense (`expenseId` null) or changes one being written or rejected; `submit` sends it for approval too.
 * `file` replaces the bill attached; `removeFile` takes it off.
 */
export async function saveExpense(orgId: string, branchId: string, expenseId: string | null, input: ExpenseInput, opts: { file: File | null; removeFile: boolean; submit: boolean }) {
  return command<{ expenseId: string; number: string; status: ExpenseStatus }>('expenses-save', {
    orgId,
    branchId,
    expenseId,
    ...input,
    file: opts.file ? await uploadOf(opts.file) : null,
    removeFile: opts.removeFile,
    submit: opts.submit,
  });
}
export const withdrawExpense = (orgId: string, expenseId: string) => command('expenses-withdraw', { orgId, expenseId });
export const approveExpense = (orgId: string, expenseId: string, note: string) => command('expenses-approve', { orgId, expenseId, note });
export const rejectExpense = (orgId: string, expenseId: string, reason: string) => command('expenses-reject', { orgId, expenseId, reason });
export const payExpense = (orgId: string, expenseId: string, pay: { method: PayMethod; paidOn: string | null; reference: string }) => command('expenses-pay', { orgId, expenseId, ...pay });

export const billsDue = (orgId: string, branchId: string) => call<{ today: string; dueSoonDays: number; bills: DueBill[] }>('expenses-due', { orgId, branchId });
/** One branch's month, or (`branchId` null) every branch the caller approves or pays at. */
export const expenseReport = (orgId: string, month: string, branchId: string | null) => call<Report>('expenses-report', { orgId, month, ...(branchId ? { branchId } : {}) });

export const expenseSettings = (orgId: string) => call<{ settings: ExpenseSettings; defaults: ExpenseSettings; branches: Record<string, { limitMinor: number }> }>('expenses-settings', { orgId });
export const saveExpenseSettings = (orgId: string, s: { categories: { id: string | null; name: string; active: boolean }[]; limitMinor: number; dueSoonDays: number }) =>
  command('expenses-saveSettings', { orgId, ...s });
export const saveBranchExpenseLimit = (orgId: string, branchId: string, limitMinor: number | null) => command('expenses-saveBranchSettings', { orgId, branchId, limitMinor });
