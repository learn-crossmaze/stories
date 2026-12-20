// Bills and expenses (docs/EXPENSES.md): what an expense holds, the organization's settings (the categories, the
// approval limit with each branch's own, how soon a bill counts as due) and the month's figures per branch.
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import type { Receipt } from '../cashbook/model.js';
import { db } from '../core/firebase.js';
import { branchValues, inEffect } from '../core/overrides.js';
import type { ExpenseStatus } from '../machines/expenses.js';

export const expensesCol = (orgId: string) => db.collection(`orgs/${orgId}/expenses`);
export const settingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/expenses`);
export const statsCol = (orgId: string) => db.collection(`orgs/${orgId}/expenseStats`);
/** A branch's figures for a month (by the bill's date): approved by category, and paid. */
export const statsRef = (orgId: string, branchId: string, month: string) => statsCol(orgId).doc(`${branchId}_${month}`);
/** Expenses are numbered per branch: EX-{branch code}-00001 (core/counters.ts). */
export const expenseCounter = (orgId: string, branchId: string) => `orgs/${orgId}/counters/expenses-${branchId}`;

export const KINDS = ['EXPENSE', 'BILL'] as const;
export type ExpenseKind = (typeof KINDS)[number];
export const PAY_METHODS = ['PETTY_CASH', 'BANK'] as const;
export type PayMethod = (typeof PAY_METHODS)[number];

export interface Category {
  id: string;
  name: string;
  active: boolean;
}

/** The categories an organization starts with (Master control → Expense settings changes them). */
export const DEFAULT_CATEGORIES: Category[] = [
  ['rent', 'Rent'],
  ['electricity', 'Electricity'],
  ['water', 'Water'],
  ['internet', 'Internet and phone'],
  ['stationery', 'Stationery and printing'],
  ['books', 'Books and supplies'],
  ['repairs', 'Repairs and maintenance'],
  ['cleaning', 'Cleaning and housekeeping'],
  ['travel', 'Travel and conveyance'],
  ['refreshments', 'Refreshments'],
  ['courier', 'Postage and courier'],
  ['marketing', 'Marketing and events'],
  ['other', 'Other'],
].map(([id, name]) => ({ id, name, active: true }));

export interface ExpenseSettings {
  categories: Category[];
  /** Up to this amount (paise, GST included) the branch's approvers decide; above it, those for all branches. */
  limitMinor: number;
  /** A bill counts as due this many days before its due date (the bills due list and the morning reminder). */
  dueSoonDays: number;
}

export const DEFAULT_SETTINGS: ExpenseSettings = { categories: DEFAULT_CATEGORIES, limitMinor: 500_000, dueSoonDays: 3 };

export const limitField = z.number().int('must be in paise').min(0).max(1_000_000_000);

/** The organization's settings (the standard ones where it has none). */
export function settingsOf(doc: DocumentSnapshot | undefined): ExpenseSettings {
  const stored = doc?.exists ? doc.data() : undefined;
  const categories = Array.isArray(stored?.categories) && stored.categories.length ? (stored.categories as Category[]) : DEFAULT_CATEGORIES;
  return {
    categories,
    limitMinor: typeof stored?.limitMinor === 'number' ? stored.limitMinor : DEFAULT_SETTINGS.limitMinor,
    dueSoonDays: typeof stored?.dueSoonDays === 'number' ? stored.dueSoonDays : DEFAULT_SETTINGS.dueSoonDays,
  };
}

/** A branch's own approval limit (null: it follows the organization's). */
export const branchLimitOf = (doc: DocumentSnapshot | undefined, branchId: string) => {
  const v = branchValues(doc, branchId).limitMinor;
  return typeof v === 'number' ? v : null;
};

/** The approval limit in effect at a branch, and where it comes from. */
export const limitAt = (doc: DocumentSnapshot | undefined, branchId: string) =>
  inEffect(branchLimitOf(doc, branchId), doc?.exists ? (doc.get('limitMinor') as number | undefined) : undefined, DEFAULT_SETTINGS.limitMinor);

/** Who decides an expense: the branch's approvers up to its limit, those for all branches above it. */
export type ApprovalLevel = 'BRANCH' | 'ORG';
export const levelFor = (amountMinor: number, limitMinor: number): ApprovalLevel => (amountMinor <= limitMinor ? 'BRANCH' : 'ORG');

export interface Person {
  uid: string;
  name: string;
}

export interface Expense {
  branchId: string;
  number: string;
  kind: ExpenseKind;
  category: { id: string; name: string };
  vendor: string;
  description: string;
  billNumber: string;
  billDate: string;
  /** The bill's month (YYYY-MM): the month its figures count in. */
  month: string;
  amountMinor: number;
  gstMinor: number;
  dueOn: string | null;
  attachment: Receipt | null;
  noBillReason: string;
  status: ExpenseStatus;
  /** Set when it is sent for approval: who decides it, under the limit in effect then. */
  approval: { level: ApprovalLevel; limitMinor: number } | null;
  /** The raiser's manager, who decides it first (hr/approvalLine.ts, D64); null or absent: open to every approver. */
  line?: { managerId: string; managerUid: string; managerName: string; escalateAt: FirebaseFirestore.Timestamp } | null;
  createdBy: Person;
  submittedAt: FirebaseFirestore.Timestamp | null;
  decidedBy: Person | null;
  decidedAt: FirebaseFirestore.Timestamp | null;
  decisionNote: string;
  paid: { method: PayMethod; paidOn: string; reference: string; entryId: string | null; by: Person } | null;
}

const iso = (t: FirebaseFirestore.Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

/** An expense as the console shows it. */
export function expenseView(d: DocumentSnapshot) {
  const e = d.data() as Expense & { createdAt?: FirebaseFirestore.Timestamp; updatedAt?: FirebaseFirestore.Timestamp };
  return {
    expenseId: d.id,
    number: e.number,
    branchId: e.branchId,
    kind: e.kind,
    category: e.category,
    vendor: e.vendor,
    description: e.description,
    billNumber: e.billNumber,
    billDate: e.billDate,
    amountMinor: e.amountMinor,
    gstMinor: e.gstMinor,
    dueOn: e.dueOn,
    file: e.attachment ? { fileName: e.attachment.fileName, contentType: e.attachment.contentType } : null,
    noBillReason: e.noBillReason,
    status: e.status,
    approval: e.approval,
    line: e.line && e.status === 'SUBMITTED' ? { managerUid: e.line.managerUid, managerName: e.line.managerName, escalateAt: iso(e.line.escalateAt) } : null,
    createdBy: e.createdBy,
    submittedAt: iso(e.submittedAt),
    decidedBy: e.decidedBy,
    decidedAt: iso(e.decidedAt),
    decisionNote: e.decisionNote,
    paid: e.paid ? { method: e.paid.method, paidOn: e.paid.paidOn, reference: e.paid.reference, entryId: e.paid.entryId, by: e.paid.by.name } : null,
    createdAt: iso(e.createdAt),
    updatedAt: iso(e.updatedAt),
  };
}
