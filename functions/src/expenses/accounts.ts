// Company bank accounts (Purchases & payments → Settings; docs/EXPENSES.md §4): the organization's accounts that bills
// are paid from, each for every branch or only some. A payment names the account it was paid from, so the payments
// register and the TDS deducted can be read per account. The account number is sealed (core/secrets.ts, D23): screens
// and the audit log see only its last 4 digits. Those who keep the organization's settings add and close them.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { sealSecret } from '../core/secrets.js';
import { BANK_ACCOUNT_STATUSES, bankAccountMachine, type BankAccountStatus } from '../machines/expenses.js';
import { personOf } from '../purchasing/model.js';

export const accountsCol = (orgId: string) => db.collection(`orgs/${orgId}/bankAccounts`);

export interface BankAccount {
  /** How it is shown ("HDFC current account"). */
  name: string;
  bankName: string;
  ifsc: string;
  /** The last 4 digits, all that any screen shows. */
  last4: string;
  /** Sealed (core/secrets.ts): never returned to a browser. */
  account: string;
  /** The branches that may pay from it; null: every branch. */
  branchIds: string[] | null;
  status: BankAccountStatus;
  createdBy: { uid: string; name: string };
}

/** An account as the console shows it: the number by its last digits only. */
export function accountView(d: FirebaseFirestore.DocumentSnapshot) {
  const a = d.data() as BankAccount;
  return { accountId: d.id, name: a.name, bankName: a.bankName, ifsc: a.ifsc, last4: a.last4, branchIds: a.branchIds, status: a.status };
}

/** Whether a branch may pay from an account. */
export const usableAt = (a: Pick<BankAccount, 'branchIds' | 'status'>, branchId: string) => a.status === 'ACTIVE' && (a.branchIds === null || a.branchIds.includes(branchId));

/** Reads the account a payment names, refused unless it is in use and the bill's branch may pay from it (reads only). */
export async function readUsableAccount(tx: Transaction, orgId: string, accountId: string, branchId: string) {
  const snap = await tx.get(accountsCol(orgId).doc(accountId));
  if (!snap.exists) throw errors.invalid('Choose the account it was paid from.', 'accountId');
  const a = snap.data() as BankAccount;
  if (!usableAt(a, branchId)) throw errors.invalid('This account is closed, or this branch doesn’t pay from it. Choose another.', 'accountId');
  return { id: snap.id, name: a.name, last4: a.last4 };
}

/**
 * Whether a branch has any account in use to pay from (reads only): a payment by bank then names the account it left
 * from, so the register and the TDS register can be read per account.
 */
export async function branchHasAccount(tx: Transaction, orgId: string, branchId: string) {
  const snap = await tx.get(accountsCol(orgId).where('status', '==', 'ACTIVE').limit(200));
  return snap.docs.some((d) => usableAt(d.data() as BankAccount, branchId));
}

/**
 * The accounts: all of them for those who keep the settings; for those who pay bills, the ones in use that their
 * branches (or `branchId`) may pay from.
 */
export const list = query('finance-bankAccounts', z.strictObject({ orgId: id, branchId: id.nullable().default(null) }), async ({ actor, input }) => {
  const canEdit = await actor.can('config.manage', input.orgId, ALL_BRANCHES);
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!canEdit && !perms.has('expenses.pay')) throw errors.forbidden();
  if (input.branchId && !canEdit) await actor.require('expenses.pay', input.orgId, input.branchId);
  const snap = await accountsCol(input.orgId).orderBy('name').limit(200).get();
  const accounts = snap.docs.filter((d) => {
    const a = d.data() as BankAccount;
    if (input.branchId) return usableAt(a, input.branchId);
    if (canEdit) return true;
    return a.status === 'ACTIVE' && (a.branchIds === null || a.branchIds.some((b) => coversBranch(branchIds, b)));
  });
  return { accounts: accounts.map(accountView), canEdit };
});

const saveSchema = z.strictObject({
  orgId: id,
  /** An account to change; null for a new one. */
  accountId: id.nullable().default(null),
  name: z.string().trim().min(2, 'Say how the account is shown, like “HDFC current account”.').max(60),
  bankName: z.string().trim().min(2, 'Enter the bank’s name.').max(80),
  ifsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'must be an IFSC like HDFC0001234'),
  /** Empty: keep the account number saved. */
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{6,18}$/, 'must be 6 to 18 digits')
    .or(z.literal(''))
    .default(''),
  /** The branches that may pay from it; null: every branch. */
  branchIds: z.array(id).min(1, 'Choose at least one branch, or every branch.').max(200).nullable().default(null),
});

/** Adds a company bank account or changes one (`config.manage` for all branches). The number is sealed; left empty on a change, the one saved stays. */
export const save = command('finance-saveBankAccount', saveSchema, async ({ actor, input, requestId }, tx) => {
  await actor.require('config.manage', input.orgId, ALL_BRANCHES, tx);
  const ref = input.accountId ? accountsCol(input.orgId).doc(input.accountId) : accountsCol(input.orgId).doc();
  const existing = input.accountId ? await tx.get(ref) : null;
  if (existing && !existing.exists) throw errors.notFound('Bank account');
  const was = existing?.exists ? (existing.data() as BankAccount) : null;
  if (!input.accountNumber && !was) throw errors.invalid('Enter the account number.', 'accountNumber');
  const fields = {
    name: input.name,
    bankName: input.bankName,
    ifsc: input.ifsc,
    last4: input.accountNumber ? input.accountNumber.slice(-4) : was!.last4,
    account: input.accountNumber ? sealSecret(input.accountNumber, ref, 'account') : was!.account,
    branchIds: input.branchIds ? [...new Set(input.branchIds)].sort() : null,
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (was) tx.update(ref, fields);
  else tx.create(ref, { ...fields, status: bankAccountMachine.start('ACTIVE'), createdBy: personOf(actor), createdAt: FieldValue.serverTimestamp() });
  // What the log keeps: never the account number, only its last digits.
  const shown = (a: Pick<BankAccount, 'name' | 'bankName' | 'ifsc' | 'last4' | 'branchIds'>) => ({ name: a.name, bank: `${a.bankName} ${a.ifsc} ••••${a.last4}`, branchIds: a.branchIds });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: was ? 'banking.update' : 'banking.create',
    entityType: 'bankAccount',
    entityId: ref.id,
    branchId: null,
    before: was ? shown(was) : null,
    after: { ...shown(fields), numberChanged: !!input.accountNumber },
  });
  return { accountId: ref.id };
});

/** Closes an account (no new payment names it) or opens it again. */
export const setStatus = command('finance-setBankAccountStatus', z.strictObject({ orgId: id, accountId: id, status: z.enum(BANK_ACCOUNT_STATUSES) }), async ({ actor, input, requestId }, tx) => {
  await actor.require('config.manage', input.orgId, ALL_BRANCHES, tx);
  const snap = await tx.get(accountsCol(input.orgId).doc(input.accountId));
  if (!snap.exists) throw errors.notFound('Bank account');
  const from = snap.get('status') as BankAccountStatus;
  if (from === input.status) return { accountId: snap.id, status: from };
  const status = bankAccountMachine.assert(from, input.status);
  tx.update(snap.ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: status === 'CLOSED' ? 'banking.close' : 'banking.open',
    entityType: 'bankAccount',
    entityId: snap.id,
    branchId: null,
    before: { status: from },
    after: { status },
  });
  return { accountId: snap.id, status };
});
