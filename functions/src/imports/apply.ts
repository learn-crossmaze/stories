import { type DocumentData, type DocumentReference, type DocumentSnapshot, FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { postLedger } from '../billing/ledger.js';
import { searchTokens } from '../catalogue/search.js';
import { recordAudit } from '../core/audit.js';
import { AppError } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { branchPatterns, existingCodes, keepCode, reserveCodes } from '../core/numbering.js';
import { transition } from '../inventory/copyOps.js';
import { loanMachine } from '../machines/circulation.js';
import { subscriptionMachine } from '../machines/billing.js';
import { memberMachine } from '../machines/members.js';
import { audienceFor, importKeyRef, memberFacts, memberImportKey } from '../members/model.js';
import { type CheckContext, type DepositPlan, type LoanPlan, type MemberPlan, readRow, type SubscriptionPlan, txReader } from './check.js';
import { batchRef, type Cells, fingerprint, istMidnight, rowKey, rowRef, seenKey, seenRef } from './model.js';

// Bringing in one row (docs/IMPORT.md §4): in its own transaction, which reads the row again (the check may be old),
// writes the record with the row's entry in the import index (so a rerun, or another import with the same row, leaves
// it out), the row's outcome and an audit entry. What it wrote is fingerprinted on the row, for a rollback to tell
// whether anything changed it since (imports/rollback.ts).

export interface RunBy {
  uid: string;
  email: string | null;
}

/** What a row's import wrote: the records, their fingerprints, and the member's fields as they were before. */
export interface RowResult {
  memberId: string;
  code?: string;
  subscriptionId?: string;
  loanId?: string;
  copyId?: string;
  fp?: string;
  before?: Record<string, unknown>;
}

const oldOf = (c: Cells) => (c.oldNumber ?? '').trim();

/** How often a row is tried when its transaction throws something other than a refusal, before it is settled. */
export const MAX_TRIES = 3;

/**
 * A row whose transaction threw. A refusal in plain words (an AppError: an unknown branch, a number taken) settles
 * the row at once with it; anything else (contention that outlasted the transaction's own retries, a write Firestore
 * refused) leaves the row as it was, to be tried again on the job's next pass, until it has been tried MAX_TRIES
 * times: then it is settled with `plain`, so one row never holds up the rest of the file. Its own transaction, which
 * leaves the row alone once the batch is no longer `atWork` (a Super Admin stopped it, or a newer run started).
 */
export async function rowThrew(
  orgId: string,
  batchId: string,
  rowDoc: DocumentReference,
  e: unknown,
  state: readonly string[],
  settled: (why: string) => Record<string, unknown>,
  plain: string,
  atWork: (batch: DocumentSnapshot) => boolean,
): Promise<void> {
  const refusal = e instanceof AppError ? e.message : null;
  if (!refusal) logger.warn('imports: a row could not be written', { orgId, batchId, row: rowDoc.id, error: e instanceof Error ? e.message : String(e) });
  await db.runTransaction(async (tx) => {
    const [row, batch] = await Promise.all([tx.get(rowDoc), tx.get(batchRef(orgId, batchId))]);
    if (!state.includes(row.get('state') as string) || !atWork(batch)) return;
    const tries = ((row.get('tries') as number | undefined) ?? 0) + 1;
    if (!refusal && tries < MAX_TRIES) {
      tx.update(rowDoc, { tries });
      return;
    }
    tx.update(rowDoc, { ...settled(refusal ?? plain), tries, at: FieldValue.serverTimestamp() });
    tx.update(batchRef(orgId, batchId), { 'progress.done': FieldValue.increment(1), heartbeatAt: FieldValue.serverTimestamp() });
  });
}

const COULD_NOT_IMPORT = `StoryMaze could not write this row (it was tried ${MAX_TRIES} times). Check the row in the file, then import it again in a new file.`;

/** Imports one row that passed the check; afterwards the row is DONE, SKIPPED (already imported) or FAILED (why). */
export async function applyRow(ctx: CheckContext, by: RunBy, n: number): Promise<void> {
  const rowDoc = db.doc(`orgs/${ctx.orgId}/imports/${ctx.batchId}/importRows/${String(n).padStart(6, '0')}`);
  try {
    await writeRow(ctx, by, n, rowDoc);
  } catch (e) {
    await rowThrew(
      ctx.orgId,
      ctx.batchId,
      rowDoc,
      e,
      ['OK', 'WARN'],
      (why) => ({ state: 'FAILED', error: why }),
      COULD_NOT_IMPORT,
      (b) => b.get('status') === 'IMPORTING',
    );
  }
}

async function writeRow(ctx: CheckContext, by: RunBy, n: number, rowDoc: DocumentReference): Promise<void> {
  await db.runTransaction(async (tx) => {
    const [row, batch] = await Promise.all([tx.get(rowDoc), tx.get(batchRef(ctx.orgId, ctx.batchId))]);
    const state = row.get('state') as string | undefined;
    // A batch a Super Admin stopped (imports-stop) is no longer imported: a slice still running leaves its rows.
    if ((state !== 'OK' && state !== 'WARN') || batch.get('status') !== 'IMPORTING') return;
    const cells = (row.get('cells') ?? {}) as Cells;
    if (ctx.kind === 'MEMBERS' && cells.guardianOldNumber && (await guardianWaiting(tx, ctx, cells.guardianOldNumber))) return;
    const settle = (patch: Record<string, unknown>) => {
      tx.update(rowDoc, { ...patch, at: FieldValue.serverTimestamp() });
      tx.update(batchRef(ctx.orgId, ctx.batchId), { 'progress.done': FieldValue.increment(1), heartbeatAt: FieldValue.serverTimestamp() });
    };
    // A refusal from a rule read on the way (an unknown branch, say) fails the row; see `rowThrew`.
    const reading = await readRow(ctx, txReader(tx), n, cells, null);
    if (reading.imported) {
      settle({ state: 'SKIPPED', error: reading.issues[0]?.message ?? null });
      return;
    }
    const blocker = reading.issues.find((i) => i.level === 'PROBLEM');
    if (blocker || !reading.plan) {
      settle({ state: 'FAILED', error: blocker?.message ?? 'This row could not be imported.' });
      return;
    }
    const key = rowKey(ctx.kind, cells);
    const plan = reading.plan;
    const write =
      plan.kind === 'MEMBERS'
        ? await planMember(tx, ctx, plan, cells)
        : plan.kind === 'SUBSCRIPTIONS'
          ? planSubscription(tx, ctx, plan)
          : plan.kind === 'DEPOSITS'
            ? planDeposit(tx, ctx, plan)
            : planLoan(tx, ctx, plan);
    // Writes from here on.
    const result = write(by, n, oldOf(cells));
    tx.create(importKeyRef(ctx.orgId, key), { kind: ctx.kind, legacy: oldOf(cells), memberId: result.memberId, batchId: ctx.batchId, row: n, at: FieldValue.serverTimestamp() });
    settle({ state: 'DONE', result, error: null });
  });
}

/**
 * Whether a member's guardian, in this file and not imported yet, has a row still waiting to be tried again (its
 * write threw, `rowThrew`): the member waits with them, rather than failing for want of a guardian the next pass
 * brings in. The guardian's row comes first in every pass (adults before members under 18), so it settles first.
 */
async function guardianWaiting(tx: Transaction, ctx: CheckContext, guardianOldNumber: string): Promise<boolean> {
  const entry = await tx.get(importKeyRef(ctx.orgId, memberImportKey(guardianOldNumber)));
  if (entry.exists) return false;
  const first = (await tx.get(seenRef(ctx.orgId, ctx.batchId, seenKey('num', guardianOldNumber)))).get('n') as number | undefined;
  if (first === undefined) return false;
  const state = (await tx.get(rowRef(ctx.orgId, ctx.batchId, first))).get('state') as string | undefined;
  return state === 'OK' || state === 'WARN';
}

type Writer = (by: RunBy, n: number, oldNumber: string) => RowResult;

const noted = (ctx: CheckContext, n: number, oldNumber: string) => ({ batchId: ctx.batchId, row: n, oldNumber });

async function planMember(tx: Transaction, ctx: CheckContext, p: MemberPlan, cells: Cells): Promise<Writer> {
  const ref = db.collection(`orgs/${ctx.orgId}/members`).doc();
  const branchId = p.branch.id;
  const numbering = { kind: 'member' as const, pattern: branchPatterns(p.branch).member, values: { BRANCH: p.branch.get('code') as string }, base: `orgs/${ctx.orgId}/counters` };
  const taken = (c: string[]) => existingCodes(tx, `orgs/${ctx.orgId}/members`, c);
  const kept = p.keepNumber ? await keepCode(tx, { ...numbering, code: oldOf(cells).toUpperCase(), taken }) : null;
  const fresh = kept?.kept ? null : await reserveCodes(tx, { ...numbering, taken });
  const code = kept?.kept ? kept.code : fresh!.codes[0];
  return (by, n, oldNumber) => {
    const member: DocumentData = {
      code,
      fullName: p.fullName,
      dob: p.dob,
      audience: audienceFor(p.age),
      isMinor: p.age < 18,
      phone: p.phone,
      email: p.email,
      emailLower: p.email,
      address: p.address,
      homeBranchId: branchId,
      branchId,
      status: memberMachine.start('ACTIVE'),
      guardian: p.guardian,
      accountHolderUid: null,
      householdId: null,
      activeSubscriptionId: null,
      nextSubscriptionId: null,
      subscriptionEndsAt: null,
      planName: null,
      renewalDueAt: null,
      activeLoanCount: 0,
      allocatedCount: 0,
      waitingCount: 0,
      lifetimeLoans: 0,
      lifetimeExchanges: 0,
      searchTokens: searchTokens(p.fullName, code, oldNumber, p.phone?.replace('+91', '') ?? null),
      source: 'IMPORT',
      aadhaarLast4: null,
      // Their number in the old system, kept to find them by (and on their record), and where they came from.
      legacyNumber: oldNumber,
      imported: { ...noted(ctx, n, oldNumber), joinedOn: p.joinedOn },
      createdBy: by.uid,
    };
    Object.assign(member, memberFacts(member));
    if (kept?.kept) kept.commit();
    else fresh!.commit();
    if (p.phone) tx.create(db.doc(`orgs/${ctx.orgId}/phoneIndex/${p.phone}`), { memberId: ref.id });
    tx.create(ref, { ...member, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: by.uid, actorEmail: by.email }, ctx.orgId, {
      action: 'member.import',
      entityType: 'member',
      entityId: ref.id,
      branchId,
      memberId: ref.id,
      after: { code, legacyNumber: oldNumber, batchId: ctx.batchId, row: n, guardian: p.guardian?.memberId ?? null, numberKept: !!kept?.kept },
    });
    return { memberId: ref.id, code, fp: fingerprint(member) };
  };
}

/** The fields of a member a plan import changes, as they were, for a rollback to put back. */
const MEMBER_PLAN_FIELDS = ['activeSubscriptionId', 'nextSubscriptionId', 'subscriptionEndsAt', 'planName', 'renewalDueAt'] as const;

function planSubscription(tx: Transaction, ctx: CheckContext, p: SubscriptionPlan): Writer {
  const ref = db.collection(`orgs/${ctx.orgId}/subscriptions`).doc();
  const plan = p.plan.data()!;
  const m = p.found.member;
  return (by, n, oldNumber) => {
    const startAt = istMidnight(p.startDate);
    // The end date is the term's last day: it ends at midnight after it.
    const endAt = Timestamp.fromMillis(istMidnight(p.endDate).toMillis() + 86_400_000);
    const sub: DocumentData = {
      memberId: p.found.snap.id,
      memberCode: m.code,
      memberName: m.fullName,
      branchId: m.homeBranchId,
      planId: p.plan.id,
      planVersion: plan.version ?? 1,
      planSnapshot: {
        name: plan.name,
        duration: p.duration,
        months: p.months,
        priceMinor: p.paidMinor,
        listPriceMinor: p.listPriceMinor,
        discountMinor: Math.max(0, p.listPriceMinor - p.paidMinor),
        discountLabel: null,
        referralDiscountMinor: 0,
        memberDiscountMinor: 0,
        depositMinor: plan.depositMinor ?? 0,
        maxSimultaneousBooks: plan.maxSimultaneousBooks,
        deliveryEligible: plan.deliveryEligible ?? false,
      },
      kind: 'NEW',
      previousSubscriptionId: null,
      status: subscriptionMachine.start('ACTIVE'),
      // Paid in the old system: nothing is due here, and no payment, receipt or invoice is made for it.
      amountDue: { subscriptionMinor: 0, depositMinor: 0, totalMinor: 0 },
      paidElsewhereMinor: p.paidMinor,
      startAt,
      endAt,
      paymentId: null,
      exchangesThisTerm: 0,
      referral: null,
      memberDiscount: null,
      imported: noted(ctx, n, oldNumber),
      createdBy: by.uid,
    };
    const before = Object.fromEntries(MEMBER_PLAN_FIELDS.map((f) => [f, (m as unknown as Record<string, unknown>)[f] ?? null]));
    tx.create(ref, { ...sub, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), activatedAt: FieldValue.serverTimestamp() });
    tx.update(p.found.snap.ref, {
      activeSubscriptionId: ref.id,
      nextSubscriptionId: null,
      subscriptionEndsAt: endAt,
      planName: plan.name,
      renewalDueAt: endAt,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: by.uid, actorEmail: by.email }, ctx.orgId, {
      action: 'subscription.import',
      entityType: 'subscription',
      entityId: ref.id,
      branchId: m.homeBranchId,
      memberId: p.found.snap.id,
      after: { planId: p.plan.id, duration: p.duration, startDate: p.startDate, endDate: p.endDate, paidElsewhereMinor: p.paidMinor, batchId: ctx.batchId, row: n },
    });
    return { memberId: p.found.snap.id, subscriptionId: ref.id, fp: fingerprint(sub), before };
  };
}

function planDeposit(tx: Transaction, ctx: CheckContext, p: DepositPlan): Writer {
  return (by, n, oldNumber) => {
    const memberId = p.found.snap.id;
    const branchId = p.found.member.homeBranchId;
    // Held since the old system: entered in the ledger as collected, with the batch and row it came from.
    postLedger(tx, ctx.orgId, p.account, {
      memberId,
      branchId,
      type: 'DEPOSIT_COLLECTED',
      deltaMinor: p.amountMinor,
      reason: 'Deposit held in the old system (imported)',
      reference: { importBatchId: ctx.batchId, row: String(n), oldNumber, paidOn: p.paidOn },
      actorUid: by.uid,
    });
    recordAudit(tx, { actorUid: by.uid, actorEmail: by.email }, ctx.orgId, {
      action: 'deposit.import',
      entityType: 'depositAccount',
      entityId: memberId,
      branchId,
      memberId,
      after: { amountMinor: p.amountMinor, paidOn: p.paidOn, batchId: ctx.batchId, row: n },
    });
    return { memberId };
  };
}

function planLoan(tx: Transaction, ctx: CheckContext, p: LoanPlan): Writer {
  const ref = db.collection(`orgs/${ctx.orgId}/loans`).doc();
  const m = p.found.member;
  const copy = p.copy;
  return (by, n, oldNumber) => {
    const memberId = p.found.snap.id;
    const loan: DocumentData = {
      memberId,
      memberCode: m.code,
      memberName: m.fullName,
      subscriptionId: p.subscription.id,
      copyId: copy.id,
      copyCode: copy.get('code'),
      bookId: copy.get('bookId'),
      bookTitle: copy.get('bookTitle'),
      branchId: m.homeBranchId,
      status: loanMachine.start('ACTIVE'),
      channel: 'COUNTER',
      // Lent in the old system on that day (noon in India, so the date reads the same everywhere).
      issuedAt: Timestamp.fromMillis(istMidnight(p.issuedOn).toMillis() + 12 * 3_600_000),
      issuedBy: by.uid,
      returnedAt: null,
      returnedBy: null,
      returnBranchId: null,
      returnCondition: null,
      exchangeId: null,
      reservationId: null,
      // StoryMaze has no due dates (docs/BUSINESS_RULES.md): the old system's is kept for reference only.
      imported: { ...noted(ctx, n, oldNumber), dueOn: p.dueOn },
    };
    tx.create(ref, loan);
    transition(
      tx,
      copy,
      'ISSUED',
      {
        activeLoanId: ref.id,
        activeReservationId: null,
        locationId: null,
        lifetimeLoans: FieldValue.increment(1),
        ...(copy.get('locationId') ? { lastLocationId: copy.get('locationId') as string } : {}),
      },
      { type: 'ISSUED', actorUid: by.uid, note: 'On loan in the old system (imported).', ref: { loanId: ref.id, memberId, importBatchId: ctx.batchId } },
    );
    tx.update(p.found.snap.ref, { activeLoanCount: FieldValue.increment(1), lifetimeLoans: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: by.uid, actorEmail: by.email }, ctx.orgId, {
      action: 'loan.import',
      entityType: 'loan',
      entityId: ref.id,
      branchId: m.homeBranchId,
      memberId,
      after: { copyId: copy.id, copyCode: copy.get('code') as string, issuedOn: p.issuedOn, dueOn: p.dueOn, batchId: ctx.batchId, row: n },
    });
    return { memberId, loanId: ref.id, copyId: copy.id, fp: fingerprint(loan) };
  };
}
