// Expenses and vendor bills (docs/EXPENSES.md): raised at a branch with the bill attached (a photo or PDF), sent for
// approval, decided by amount (up to the branch's limit by its approvers, above it by those who approve for all
// branches; never by the person who raised it), then paid from the branch's petty cash (an entry in the cash book) or
// by bank. Every step is audited; the month's figures per branch and category are counted as expenses are approved
// and paid.
import { randomUUID } from 'node:crypto';

import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { pettyCash } from '../cashbook/capture.js';
import { discardFile, placeIsFree, readStored, readUpload, savedAs, storedFile, upload } from '../cashbook/files.js';
import { amount, day, doerOf, MAX_AMOUNT, readActiveBranch, type Receipt, rupees, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { holdersAt, holdersInOrg, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { type Actor, ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { saveFile } from '../core/storage.js';
import { isTurn, requireTurn, startLine, whenText } from '../hr/approvalLine.js';
import { employeesCol } from '../hr/model.js';
import { expenseMachine, type ExpenseStatus } from '../machines/expenses.js';
import { type Expense, expenseCounter, expensesCol, expenseView, KINDS, levelFor, limitAt, PAY_METHODS, type Person, settingsOf, settingsRef, statsRef } from './model.js';

const person = (actor: Actor): Person => doerOf(actor);
const link = (expenseId: string) => `${LINKS.expenses}/${expenseId}`;

// ------------------------------------------------------------------ telling people

/** What the step after a commit tells, and to whom. */
interface Told {
  expenseId: string;
  number: string;
  branchId: string;
  amountMinor: number;
  /** A notice to the person who raised it (approved, rejected, paid), or to its approvers (sent for approval). */
  tell:
    | { kind: 'expense.approved' | 'expense.rejected' | 'expense.paid'; uid: string; note: string }
    /** `manager`: the raiser's manager, who decides it first (reporting lines, D64), until `until` (ms). */
    | { kind: 'expense.submitted'; level: 'BRANCH' | 'ORG'; note: string; manager?: { uid: string; until: number } | null }
    | null;
  /** A bill or receipt replaced or removed: deleted once the change committed. */
  removedFile?: Pick<Receipt, 'path' | 'bucket'> | null;
}

async function afterChange(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (r.removedFile) await discardFile(r.removedFile);
  if (!r.tell) return;
  const base = { orgId: ctx.orgId, link: link(r.expenseId), key: ctx.requestId, branchId: r.branchId };
  let list: { uid: string; notice: Notice }[];
  if (r.tell.kind === 'expense.submitted' && r.tell.manager) {
    // With the raiser's manager first: only they are asked; the others are told when its hours pass (hr/approvalLine.ts).
    const notice: Notice = {
      ...base,
      kind: 'expense.submitted',
      title: `Expense to approve: ${r.number}, ${rupees(r.amountMinor)}`,
      body: `${r.tell.note}. You decide it first. If it isn't decided by ${whenText(r.tell.manager.until)}, it goes to everyone who approves it.`,
    };
    list = [{ uid: r.tell.manager.uid, notice }];
  } else if (r.tell.kind === 'expense.submitted') {
    // Within the branch's limit the branch's own approvers are asked; those for all branches may decide it too, but
    // are only asked when the branch has nobody else who can.
    const forAll = (await holdersInOrg(ctx.orgId, 'expenses.approve')).filter((uid) => uid !== ctx.uid);
    const atBranch = r.tell.level === 'BRANCH' ? (await holdersAt(ctx.orgId, r.branchId, 'expenses.approve')).filter((uid) => uid !== ctx.uid && !forAll.includes(uid)) : [];
    const uids = atBranch.length ? atBranch : forAll;
    const notice: Notice = { ...base, kind: 'expense.submitted', title: `Expense to approve: ${r.number}, ${rupees(r.amountMinor)}`, body: r.tell.note };
    list = uids.map((uid) => ({ uid, notice }));
  } else {
    const what = { 'expense.approved': 'approved', 'expense.rejected': 'rejected', 'expense.paid': 'paid' }[r.tell.kind];
    list = [{ uid: r.tell.uid, notice: { ...base, kind: r.tell.kind, title: `Your expense ${r.number} (${rupees(r.amountMinor)}) was ${what}`, body: r.tell.note } }];
  }
  // Never the person acting: someone who raises an expense is not asked to approve it.
  await notifyNew(list, ctx.uid);
}

// ------------------------------------------------------------------ raising and sending

const saveSchema = z
  .strictObject({
    orgId: id,
    branchId: id,
    /** An expense already raised (a draft, or one rejected) to change; null for a new one. */
    expenseId: id.nullable().default(null),
    kind: z.enum(KINDS),
    categoryId: id,
    vendor: z.string().trim().min(2, 'Say who it was paid to, or who sent the bill.').max(80),
    description: z.string().trim().min(3, 'Say what it was for.').max(300),
    billNumber: z.string().trim().max(40).default(''),
    billDate: day,
    amountMinor: amount,
    gstMinor: z.number().int('must be in paise').min(0).max(MAX_AMOUNT).default(0),
    dueOn: day.nullable().default(null),
    noBillReason: z.string().trim().max(200).default(''),
    /** A new bill or receipt (replaces the one attached). */
    file: upload.nullable().default(null),
    /** Removes the bill attached (no new one). */
    removeFile: z.boolean().default(false),
    /** Sends it for approval as well. */
    submit: z.boolean().default(false),
  })
  .refine((e) => e.gstMinor <= e.amountMinor, { message: 'The GST is part of the amount, so it cannot be more than the amount.', path: ['gstMinor'] })
  .refine((e) => e.kind !== 'BILL' || e.dueOn, { message: 'Enter the date the bill is due.', path: ['dueOn'] });

interface Staged {
  expenseId: string;
  file: Receipt | null;
}

/**
 * Raises an expense or bill, or changes one still being written (or rejected) by the person who raised it, and with
 * `submit` sends it for approval: with its bill attached, or a reason why there is none. Who decides it is fixed then,
 * by the amount against the branch's limit in effect. A new bill is stored before the transaction (under the
 * expense) and removed if the change does not commit; one it replaces is removed after the commit.
 */
export const save = command<typeof saveSchema, Told & { status: ExpenseStatus }, Staged>(
  'expenses-save',
  saveSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    await actor.require('expenses.submit', input.orgId, input.branchId, tx);
    const ref = expensesCol(input.orgId).doc(prepared!.expenseId);
    const [branch, settingsDoc, existing] = await Promise.all([
      readActiveBranch(tx, input.orgId, input.branchId),
      tx.get(settingsRef(input.orgId)),
      input.expenseId ? tx.get(ref) : Promise.resolve(null),
    ]);
    const was = existing?.exists ? (existing.data() as Expense) : null;
    if (existing && !was) throw errors.notFound('Expense');
    if (was) {
      if (was.branchId !== input.branchId) throw errors.invalid('An expense stays at the branch it was raised for.', 'branchId');
      if (was.createdBy.uid !== actor.uid) throw errors.forbidden('Only the person who raised this expense can change it.');
      if (was.status !== 'DRAFT' && was.status !== 'REJECTED') throw errors.conflict('NOT_DRAFT', 'This expense was already sent for approval. Take it back first to change it.');
    }
    const counter = was ? null : await reserveCounter(tx, expenseCounter(input.orgId, input.branchId));

    const settings = settingsOf(settingsDoc);
    const category = settings.categories.find((c) => c.id === input.categoryId);
    // A category taken out of use stays on the expenses that have it.
    if (!category || (!category.active && was?.category.id !== category.id)) throw errors.invalid('Choose a category from the list.', 'categoryId');
    if (input.billDate > todayIST()) throw errors.invalid("The bill's date can't be in the future.", 'billDate');
    const oldFile = was?.attachment ?? null;
    const attachment = prepared!.file ?? (input.removeFile ? null : oldFile);
    if (input.submit && !attachment && input.noBillReason.length < 3) throw errors.conflict('NO_BILL', undefined, 'noBillReason');
    const limit = limitAt(settingsDoc, input.branchId).value;
    const level = levelFor(input.amountMinor, limit);
    // A member of staff's own expense goes to their manager first where the organization has reporting lines on
    // (D64); the manager needs the approving right where it is decided (above the limit: every branch). A vendor's
    // bill is not a request of the person who enters it, so it goes to the approvers as before.
    const own = input.submit && input.kind === 'EXPENSE' ? await tx.get(employeesCol(input.orgId).where('uid', '==', actor.uid).limit(1)) : null;
    const line = own && !own.empty ? await startLine(tx, input.orgId, own.docs[0], 'expenses.approve', Date.now(), level === 'ORG' ? null : input.branchId) : null;
    const status: ExpenseStatus = input.submit ? (was ? expenseMachine.assert(was.status, 'SUBMITTED') : expenseMachine.start('SUBMITTED')) : (was?.status ?? expenseMachine.start('DRAFT'));
    const number = was?.number ?? `EX-${(branch.get('code') as string | undefined) ?? 'BR'}-${pad(counter!.value, 5)}`;
    counter?.commit();

    const fields = {
      branchId: input.branchId,
      kind: input.kind,
      category: { id: category.id, name: category.name },
      vendor: input.vendor,
      description: input.description,
      billNumber: input.billNumber,
      billDate: input.billDate,
      month: input.billDate.slice(0, 7),
      amountMinor: input.amountMinor,
      gstMinor: input.gstMinor,
      dueOn: input.dueOn,
      attachment,
      noBillReason: attachment ? '' : input.noBillReason,
      status,
      approval: input.submit ? { level, limitMinor: limit } : (was?.approval ?? null),
      line,
      updatedAt: FieldValue.serverTimestamp(),
    };
    const sent = input.submit ? { submittedAt: FieldValue.serverTimestamp(), decidedBy: null, decidedAt: null, decisionNote: '' } : {};
    if (was) tx.update(ref, { ...fields, ...sent });
    else {
      tx.create(ref, {
        ...fields,
        number,
        createdBy: person(actor),
        createdAt: FieldValue.serverTimestamp(),
        submittedAt: null,
        decidedBy: null,
        decidedAt: null,
        decisionNote: '',
        paid: null,
        ...sent,
      });
    }
    const summary = (e: Pick<Expense, 'amountMinor' | 'gstMinor' | 'vendor' | 'status'> & { category: { name: string } }) => ({
      amountMinor: e.amountMinor,
      gstMinor: e.gstMinor,
      vendor: e.vendor,
      category: e.category.name,
      status: e.status,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: input.submit ? 'expense.submit' : was ? 'expense.update' : 'expense.create',
      entityType: 'expense',
      entityId: ref.id,
      branchId: input.branchId,
      before: was ? summary(was) : null,
      after: { number, ...summary(fields), ...(input.submit ? { level, limitMinor: limit } : {}), file: attachment?.fileName ?? null },
    });
    return {
      expenseId: ref.id,
      number,
      branchId: input.branchId,
      amountMinor: input.amountMinor,
      status,
      tell: input.submit
        ? { kind: 'expense.submitted', level, note: `${category.name}: ${input.description} (${input.vendor})`, manager: line ? { uid: line.managerUid, until: line.escalateAt.toMillis() } : null }
        : null,
      removedFile: oldFile && attachment?.path !== oldFile.path ? { path: oldFile.path, bucket: oldFile.bucket } : null,
    };
  },
  afterChange,
  {
    prepare: async ({ actor, input }) => {
      await actor.require('expenses.submit', input.orgId, input.branchId);
      const expenseId = input.expenseId ?? expensesCol(input.orgId).doc().id;
      if (!input.file) return { expenseId, file: null };
      const read = readUpload(input.file);
      const path = filePath('expenseFile', { orgId: input.orgId, expenseId, file: `bill-${randomUUID()}.${read.ext}` });
      await placeIsFree(path);
      const saved = await saveFile(path, read.bytes, savedAs(read));
      return { expenseId, file: storedFile(saved, input.file, read) };
    },
    discard: (staged) => discardFile(staged.file),
  },
);

/** Reads an expense (reads only). */
async function readExpense(tx: Transaction, orgId: string, expenseId: string) {
  const snap = await tx.get(expensesCol(orgId).doc(expenseId));
  if (!snap.exists) throw errors.notFound('Expense');
  return { snap, e: snap.data() as Expense };
}

/** The person who raised an expense takes it back before it is decided (to change it, or because it is not needed). */
export const withdraw = command('expenses-withdraw', z.strictObject({ orgId: id, expenseId: id }), async ({ actor, input, requestId }, tx) => {
  const { snap, e } = await readExpense(tx, input.orgId, input.expenseId);
  await actor.require('expenses.submit', input.orgId, e.branchId, tx);
  if (e.createdBy.uid !== actor.uid) throw errors.forbidden('Only the person who raised this expense can take it back.');
  if (e.status !== 'SUBMITTED') throw errors.conflict('ALREADY_DECIDED', 'This expense is no longer waiting for approval.');
  const status = expenseMachine.assert(e.status, 'DRAFT');
  tx.update(snap.ref, { status, approval: null, line: null, submittedAt: null, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'expense.withdraw',
    entityType: 'expense',
    entityId: snap.id,
    branchId: e.branchId,
    before: { status: e.status },
    after: { status },
  });
  return { expenseId: snap.id, status };
});

// ------------------------------------------------------------------ deciding

/** Whether the caller may decide an expense sent for approval: its level's right, at its branch or for all branches. */
async function mayDecide(actor: Actor, orgId: string, e: Pick<Expense, 'branchId' | 'approval'>, tx?: Transaction) {
  return actor.can('expenses.approve', orgId, e.approval?.level === 'ORG' ? ALL_BRANCHES : e.branchId, tx);
}

/** Where an expense sent for approval is decided: its branch, or every branch (null) above the branch's limit. */
const decidedAt = (e: Pick<Expense, 'branchId' | 'approval'>) => (e.approval?.level === 'ORG' ? null : e.branchId);

/**
 * Refuses whoever may not decide this expense now, in plain words: above the branch's limit, decided, their own, or
 * still with the raiser's manager (reporting lines, D64).
 */
async function requireDecider(actor: Actor, orgId: string, snap: FirebaseFirestore.DocumentSnapshot, e: Expense, tx: Transaction) {
  if (!(await mayDecide(actor, orgId, e, tx))) {
    if (e.approval?.level === 'ORG' && (await actor.can('expenses.approve', orgId, e.branchId, tx))) throw errors.conflict('ABOVE_LIMIT');
    throw errors.forbidden();
  }
  if (e.status !== 'SUBMITTED') throw errors.conflict('ALREADY_DECIDED', 'This expense was already decided, or was taken back.');
  // Nobody decides their own, Super Admins included.
  if (e.createdBy.uid === actor.uid) throw errors.conflict('OWN_EXPENSE');
  await requireTurn(tx, actor, orgId, snap, 'expenses.approve', decidedAt(e));
}

/** Approves an expense sent for approval, and counts it in its month's figures. */
export const approve = command(
  'expenses-approve',
  z.strictObject({ orgId: id, expenseId: id, note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, e } = await readExpense(tx, input.orgId, input.expenseId);
    await requireDecider(actor, input.orgId, snap, e, tx);
    const status = expenseMachine.assert(e.status, 'APPROVED');
    tx.update(snap.ref, { status, decidedBy: person(actor), decidedAt: FieldValue.serverTimestamp(), decisionNote: input.note, updatedAt: FieldValue.serverTimestamp() });
    const inc = FieldValue.increment;
    tx.set(
      statsRef(input.orgId, e.branchId, e.month),
      {
        branchId: e.branchId,
        month: e.month,
        approvedMinor: inc(e.amountMinor),
        gstMinor: inc(e.gstMinor),
        approvedCount: inc(1),
        byCategory: { [e.category.id]: { name: e.category.name, amountMinor: inc(e.amountMinor), gstMinor: inc(e.gstMinor), count: inc(1) } },
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'expense.approve',
      entityType: 'expense',
      entityId: snap.id,
      branchId: e.branchId,
      before: { status: e.status },
      after: { status, amountMinor: e.amountMinor, level: e.approval?.level ?? null, note: input.note || null },
    });
    return {
      expenseId: snap.id,
      number: e.number,
      branchId: e.branchId,
      amountMinor: e.amountMinor,
      tell: { kind: 'expense.approved', uid: e.createdBy.uid, note: input.note || `${e.category.name}: ${e.description}` },
    };
  },
  afterChange,
);

/** Rejects an expense sent for approval, with a reason; the person who raised it may change it and send it again. */
export const reject = command(
  'expenses-reject',
  z.strictObject({ orgId: id, expenseId: id, reason }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, e } = await readExpense(tx, input.orgId, input.expenseId);
    await requireDecider(actor, input.orgId, snap, e, tx);
    const status = expenseMachine.assert(e.status, 'REJECTED');
    tx.update(snap.ref, { status, decidedBy: person(actor), decidedAt: FieldValue.serverTimestamp(), decisionNote: input.reason, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'expense.reject',
      entityType: 'expense',
      entityId: snap.id,
      branchId: e.branchId,
      reason: input.reason,
      before: { status: e.status },
      after: { status },
    });
    return { expenseId: snap.id, number: e.number, branchId: e.branchId, amountMinor: e.amountMinor, tell: { kind: 'expense.rejected', uid: e.createdBy.uid, note: input.reason } };
  },
  afterChange,
);

// ------------------------------------------------------------------ paying

/**
 * Pays an approved expense: from the branch's petty cash (an entry in its cash book, refused when the petty cash holds
 * less or the cash book is not used there) or by bank, with the date it was paid and the bank's reference.
 */
export const pay = command(
  'expenses-pay',
  z.strictObject({ orgId: id, expenseId: id, method: z.enum(PAY_METHODS), paidOn: day.nullable().default(null), reference: z.string().trim().max(60).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, e } = await readExpense(tx, input.orgId, input.expenseId);
    await actor.require('expenses.pay', input.orgId, e.branchId, tx);
    if (e.status === 'PAID') throw errors.conflict('ALREADY_DECIDED', 'This expense is already paid.');
    if (e.status !== 'APPROVED') throw errors.conflict('NOT_PENDING', 'Only an approved expense can be paid.');
    const status = expenseMachine.assert(e.status, 'PAID');
    const today = todayIST();
    let paid: NonNullable<Expense['paid']>;
    if (input.method === 'PETTY_CASH') {
      // The petty cash is the branch's cash book: `pettyCash` also needs the cash book's own right there.
      const petty = await pettyCash(tx, input.orgId, e.branchId, actor);
      const entry = petty.pay({ expenseId: snap.id, number: e.number }, e.amountMinor, `${e.number}: ${e.description}`, e.vendor);
      paid = { method: 'PETTY_CASH', paidOn: entry.day, reference: `Cash book entry ${entry.number}`, entryId: entry.entryId, by: person(actor) };
    } else {
      if (!input.paidOn) throw errors.invalid('Enter the date it was paid.', 'paidOn');
      if (input.paidOn > today) throw errors.invalid("The date it was paid can't be in the future.", 'paidOn');
      if (input.reference.length < 4) throw errors.invalid('Enter the bank reference (UTR or cheque number).', 'reference');
      paid = { method: 'BANK', paidOn: input.paidOn, reference: input.reference, entryId: null, by: person(actor) };
    }
    tx.update(snap.ref, { status, paid, updatedAt: FieldValue.serverTimestamp() });
    const inc = FieldValue.increment;
    tx.set(
      statsRef(input.orgId, e.branchId, e.month),
      { branchId: e.branchId, month: e.month, paidMinor: inc(e.amountMinor), paidCount: inc(1), paidBy: { [paid.method]: inc(e.amountMinor) }, updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'expense.pay',
      entityType: 'expense',
      entityId: snap.id,
      branchId: e.branchId,
      before: { status: e.status },
      after: { status, method: paid.method, paidOn: paid.paidOn, reference: paid.reference, entryId: paid.entryId, amountMinor: e.amountMinor },
    });
    return {
      expenseId: snap.id,
      number: e.number,
      branchId: e.branchId,
      amountMinor: e.amountMinor,
      tell: { kind: 'expense.paid', uid: e.createdBy.uid, note: paid.method === 'PETTY_CASH' ? 'Paid from the petty cash.' : `Paid by bank on ${paid.paidOn}.` },
    };
  },
  afterChange,
);

// ------------------------------------------------------------------ reading

/** Who sees an expense: the person who raised it (while they still raise expenses there), and those who approve or pay at its branch. */
async function requireViewer(actor: Actor, orgId: string, e: Pick<Expense, 'branchId' | 'createdBy'>) {
  if (e.createdBy.uid === actor.uid && (await actor.can('expenses.submit', orgId, e.branchId))) return;
  if ((await actor.can('expenses.approve', orgId, e.branchId)) || (await actor.can('expenses.pay', orgId, e.branchId))) return;
  throw errors.forbidden();
}

const LIST_VIEWS = ['ALL', 'MINE', ...expenseMachine.states] as const;

/**
 * A branch's expenses, newest first: all of them for those who approve or pay there, only their own for those who
 * raise them; `view` narrows to one status, or to the caller's own.
 */
export const list = query('expenses-list', z.strictObject({ orgId: id, branchId: id, view: z.enum(LIST_VIEWS).default('ALL') }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  const here = coversBranch(branchIds, input.branchId);
  const seesAll = here && (perms.has('expenses.approve') || perms.has('expenses.pay'));
  if (!seesAll && !(here && perms.has('expenses.submit'))) throw errors.forbidden();
  let q = expensesCol(input.orgId).where('branchId', '==', input.branchId);
  if (!seesAll || input.view === 'MINE') q = q.where('createdBy.uid', '==', actor.uid);
  if (input.view !== 'ALL' && input.view !== 'MINE') q = q.where('status', '==', input.view);
  const snap = await q.orderBy('createdAt', 'desc').limit(200).get();
  return { seesAll, expenses: snap.docs.map(expenseView) };
});

/** The most expenses waiting for a decision that one list shows (the oldest first). */
const TO_APPROVE = 300;

/**
 * Expenses waiting for the caller's decision, at every branch they approve at (never their own), the oldest first.
 * The query itself asks only for what the caller may decide (their branches, within the branch's limit; everything for
 * those who approve for all branches), so a backlog at other branches never fills the list before theirs.
 */
export const toApprove = query('expenses-toApprove', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('expenses.approve')) throw errors.forbidden();
  const waiting = expensesCol(input.orgId).where('status', '==', 'SUBMITTED');
  let docs: FirebaseFirestore.QueryDocumentSnapshot[];
  if (coversBranch(branchIds, ALL_BRANCHES)) {
    docs = (await waiting.orderBy('submittedAt').limit(TO_APPROVE).get()).docs;
  } else {
    // Firestore takes up to 30 values in one `in`: a few queries for someone at more branches than that.
    const chunks: string[][] = [];
    for (let i = 0; i < branchIds.length; i += 30) chunks.push(branchIds.slice(i, i + 30));
    const snaps = await Promise.all(chunks.map((c) => waiting.where('approval.level', '==', 'BRANCH').where('branchId', 'in', c).orderBy('submittedAt').limit(TO_APPROVE).get()));
    const at = (d: FirebaseFirestore.QueryDocumentSnapshot) => (d.get('submittedAt') as FirebaseFirestore.Timestamp | null)?.toMillis() ?? 0;
    docs = snaps
      .flatMap((s) => s.docs)
      .sort((a, b) => at(a) - at(b))
      .slice(0, TO_APPROVE);
  }
  // One still with the raiser's manager waits for them alone (D64): it joins the others' lists when its hours pass.
  const seen = new Map<string, Promise<FirebaseFirestore.DocumentSnapshot>>();
  const read = (ref: FirebaseFirestore.DocumentReference) => {
    if (!seen.has(ref.path)) seen.set(ref.path, ref.get());
    return seen.get(ref.path)!;
  };
  const mine = await Promise.all(
    docs.map(async (d) => {
      const e = d.data() as Expense;
      return e.createdBy.uid !== actor.uid && (await isTurn(actor, input.orgId, e.line, 'expenses.approve', decidedAt(e), read)) ? d : null;
    }),
  );
  return { expenses: mine.filter((d) => d !== null).map(expenseView) };
});

/** One expense, with what the caller may do with it now. */
export const get = query('expenses-get', z.strictObject({ orgId: id, expenseId: id }), async ({ actor, input }) => {
  const snap = await expensesCol(input.orgId).doc(input.expenseId).get();
  if (!snap.exists) throw errors.notFound('Expense');
  const e = snap.data() as Expense;
  await requireViewer(actor, input.orgId, e);
  const own = e.createdBy.uid === actor.uid;
  return {
    expense: expenseView(snap),
    can: {
      edit: own && (e.status === 'DRAFT' || e.status === 'REJECTED'),
      withdraw: own && e.status === 'SUBMITTED',
      decide: !own && e.status === 'SUBMITTED' && (await mayDecide(actor, input.orgId, e)) && (await isTurn(actor, input.orgId, e.line, 'expenses.approve', decidedAt(e), (ref) => ref.get())),
      pay: e.status === 'APPROVED' && (await actor.can('expenses.pay', input.orgId, e.branchId)),
      // From the petty cash as well: the cash book's own right at the branch, where the cash book is On.
      payFromPetty:
        e.status === 'APPROVED' &&
        (await actor.can('expenses.pay', input.orgId, e.branchId)) &&
        (await actor.can('cash.manage', input.orgId, e.branchId)) &&
        stateAt(await cachedModules(input.orgId), 'cashbook', e.branchId) === 'ON',
    },
  };
});

/** An expense's bill or receipt (base64), for those who see the expense. */
export const file = query('expenses-file', z.strictObject({ orgId: id, expenseId: id }), async ({ actor, input }) => {
  const snap = await expensesCol(input.orgId).doc(input.expenseId).get();
  if (!snap.exists) throw errors.notFound('Expense');
  const e = snap.data() as Expense;
  await requireViewer(actor, input.orgId, e);
  if (!e.attachment) throw errors.notFound('Bill');
  actor.assertDecided();
  return readStored(e.attachment);
});
