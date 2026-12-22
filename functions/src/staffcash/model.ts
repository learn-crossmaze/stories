// Staff petty cash (docs/STAFF_CASH.md): what the documents hold, and the person's purse, read and written in the same
// transaction as every entry.
//
// Petty cash held by a person rather than a branch: someone who works across branches (an area manager, a rider)
// is given cash by management of one of their branches, confirms they received it, spends it for one of their
// branches with the bills, and gives back what is left. Each person has a purse (staffCash/{uid}: what they hold,
// what was given and is not confirmed yet, the branches their cash was given or spent at, and each month's figures, so
// the report reads one document per person); every change is an entry (staffCashEntries), written once with the
// balance after it, never changed except to mark a spend reversed and count the files added to it.
import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Actor, coversBranch, holds, type Membership } from '../core/rbac.js';
import { type StaffRef, staffOf } from '../core/staff.js';
import { dateKeyIST } from '../core/time.js';

export const ENTRY_KINDS = ['GIVEN', 'SPENT', 'REVERSAL', 'RETURNED'] as const;
export type StaffEntryKind = (typeof ENTRY_KINDS)[number];

/** Largest single amount (₹1 lakh, in paise): petty cash, so anything more is a typing mistake. */
export const MAX_STAFF_AMOUNT = 10_000_000;
export const amount = z.number().int('must be in paise').min(100, 'must be ₹1 or more').max(MAX_STAFF_AMOUNT, 'must be at most ₹1,00,000');
/** A spend keeps this many files at most (the bill, a payment record, a voucher). */
export const MAX_FILES = 10;
/** A spend may be dated this many days back (it is often written up after the trip). */
export const BACKDATE_DAYS = 7;

export const pursesCol = (orgId: string) => db.collection(`orgs/${orgId}/staffCash`);
export const purseRef = (orgId: string, uid: string) => pursesCol(orgId).doc(uid);
export const topupsCol = (orgId: string) => db.collection(`orgs/${orgId}/staffCashTopups`);
export const entriesCol = (orgId: string) => db.collection(`orgs/${orgId}/staffCashEntries`);
export const requestsCol = (orgId: string) => db.collection(`orgs/${orgId}/staffCashRequests`);
export const filesCol = (orgId: string, entryId: string) => entriesCol(orgId).doc(entryId).collection('files');

const counterPath = (orgId: string, what: 'entries' | 'topups' | 'requests') => `orgs/${orgId}/counters/staffCash-${what}`;
/** SPC-00001 (an entry), SPT-00001 (cash given), SPR-00001 (a request), numbered across the organization. */
export async function reserveNumber(tx: Transaction, orgId: string, what: 'entries' | 'topups' | 'requests') {
  const c = await reserveCounter(tx, counterPath(orgId, what));
  const prefix = what === 'entries' ? 'SPC' : what === 'topups' ? 'SPT' : 'SPR';
  return { number: `${prefix}-${pad(c.value, 5)}`, commit: () => c.commit() };
}

export const todayIST = (now = new Date()) => dateKeyIST(now);
export const monthOf = (day: string) => day.slice(0, 7);
const dayShift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const realDay = (s: string) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)')
  .refine(realDay, 'must be a real date');
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month (YYYY-MM)');

/** Refuses a spend dated in the future or more than BACKDATE_DAYS back. */
export function checkSpendDay(d: string, today: string) {
  if (d > today) throw errors.invalid('The date can’t be in the future.', 'day');
  if (d < dayShift(today, -BACKDATE_DAYS)) throw errors.invalid(`The date must be within the last ${BACKDATE_DAYS} days.`, 'day');
}

/** An amount for a notice: ₹1,250 or ₹1,250.50. */
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export const nameOf = (m: Pick<Membership, 'displayName' | 'email'>) => m.displayName || m.email || 'Staff member';
export const doerOf = (actor: Actor): StaffRef => staffOf(actor);

/** Whether a membership holds staff petty cash at a branch now. */
export const holdsAt = (m: Membership | null, branchId: string) => !!m && m.status === 'ACTIVE' && holds(m, 'staffcash.hold') && coversBranch(m.branchIds ?? [], branchId);

/** A person's sign-in in the organization (null: none, or no longer active). Read in a transaction before any write. */
export async function membershipOf(tx: Transaction | null, orgId: string, uid: string): Promise<Membership | null> {
  const ref = db.doc(`users/${uid}/memberships/${orgId}`);
  const snap = tx ? await tx.get(ref) : await ref.get();
  const m = snap.exists ? (snap.data() as Membership) : null;
  return m?.status === 'ACTIVE' ? m : null;
}

/** A branch still in use, read in a transaction (cash is never given or spent at an archived one). */
export async function activeBranch(tx: Transaction, orgId: string, branchId: string, field = 'branchId') {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.invalid('Choose a branch that is open.', field);
  return { branchId, branchName: (branch.get('name') as string | undefined) ?? '' };
}

/** A person's purse as stored. */
export interface PurseState {
  balanceMinor: number;
  /** Given and not confirmed yet: not theirs until they confirm it. */
  waitingMinor: number;
  /** Every branch their cash was given or spent at: those branches' management keep seeing them, even after they leave. */
  branchIds: string[];
  name: string | null;
}

export function purseOf(snap: DocumentSnapshot | undefined): PurseState {
  const n = (k: string) => (snap?.exists ? ((snap.get(k) as number | undefined) ?? 0) : 0);
  return {
    balanceMinor: n('balanceMinor'),
    waitingMinor: n('waitingMinor'),
    branchIds: (snap?.exists ? (snap.get('branchIds') as string[] | undefined) : undefined) ?? [],
    name: (snap?.get('name') as string | undefined) ?? null,
  };
}

/** What a change adds to the month's figures in the purse, at a branch (the report reads them). */
export type MonthFigure = 'givenMinor' | 'spentMinor' | 'reversedMinor' | 'returnedMinor';

/**
 * A person's purse, read in a transaction before anything is written, and `write`, which writes what it becomes
 * (once per transaction, after every read).
 */
export async function openPurse(tx: Transaction, orgId: string, holder: StaffRef) {
  const ref = purseRef(orgId, holder.uid);
  const snap = await tx.get(ref);
  const state = purseOf(snap);
  return {
    state,
    exists: snap.exists,
    write(change: { balance?: number; waiting?: number; branchId?: string; figure?: { day: string; what: MonthFigure; amountMinor: number; branchId: string } }) {
      const f = change.figure;
      tx.set(
        ref,
        {
          uid: holder.uid,
          name: holder.name,
          balanceMinor: state.balanceMinor + (change.balance ?? 0),
          waitingMinor: state.waitingMinor + (change.waiting ?? 0),
          ...(change.branchId ? { branchIds: FieldValue.arrayUnion(change.branchId) } : {}),
          // Each month's figures by branch, so a report shows only the branches its reader sees.
          ...(f ? { months: { [monthOf(f.day)]: { b: { [f.branchId]: { [f.what]: FieldValue.increment(f.amountMinor) } } } } } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      state.balanceMinor += change.balance ?? 0;
      state.waitingMinor += change.waiting ?? 0;
      return state;
    },
  };
}

/** An entry to write (the caller has reserved its number and read the purse). */
export interface NewStaffEntry {
  holder: StaffRef;
  number: string;
  kind: StaffEntryKind;
  direction: 'IN' | 'OUT';
  amountMinor: number;
  balanceAfterMinor: number;
  branchId: string;
  branchName: string;
  day: string;
  /** The month it counts in, when not its day's: a reversal counts in its spend's month. */
  month?: string;
  note: string;
  billNo?: string | null;
  paidTo?: string | null;
  links?: Record<string, unknown>;
}

export function writeEntry(tx: Transaction, orgId: string, e: NewStaffEntry, by: StaffRef) {
  const ref = entriesCol(orgId).doc();
  tx.create(ref, {
    holderUid: e.holder.uid,
    holderName: e.holder.name,
    number: e.number,
    kind: e.kind,
    direction: e.direction,
    amountMinor: e.amountMinor,
    balanceAfterMinor: e.balanceAfterMinor,
    branchId: e.branchId,
    branchName: e.branchName,
    day: e.day,
    month: e.month ?? monthOf(e.day),
    note: e.note,
    billNo: e.billNo ?? null,
    paidTo: e.paidTo ?? null,
    fileCount: 0,
    reversedBy: null,
    ...(e.links ?? {}),
    by,
    at: FieldValue.serverTimestamp(),
  });
  return ref.id;
}

/** An entry as the console shows it. */
export function entryView(d: DocumentSnapshot) {
  return {
    entryId: d.id,
    number: d.get('number') as string,
    holderUid: d.get('holderUid') as string,
    holderName: (d.get('holderName') as string | undefined) ?? '',
    kind: d.get('kind') as StaffEntryKind,
    direction: d.get('direction') as 'IN' | 'OUT',
    amountMinor: d.get('amountMinor') as number,
    balanceAfterMinor: d.get('balanceAfterMinor') as number,
    branchId: d.get('branchId') as string,
    branchName: (d.get('branchName') as string | undefined) ?? '',
    day: d.get('day') as string,
    note: (d.get('note') as string | undefined) ?? '',
    billNo: (d.get('billNo') as string | null | undefined) ?? null,
    paidTo: (d.get('paidTo') as string | null | undefined) ?? null,
    fileCount: (d.get('fileCount') as number | undefined) ?? 0,
    reversedBy: (d.get('reversedBy') as { entryId: string; number: string } | null | undefined) ?? null,
    reverses: (d.get('reverses') as { entryId: string; number: string } | undefined) ?? null,
    by: (d.get('by') as StaffRef | undefined)?.name ?? '',
    at: (d.get('at') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
  };
}

/** Cash given as the console shows it. */
export function topupView(d: DocumentSnapshot) {
  return {
    staffTopupId: d.id,
    number: d.get('number') as string,
    holderUid: d.get('holderUid') as string,
    holderName: (d.get('holderName') as string | undefined) ?? '',
    branchId: d.get('branchId') as string,
    branchName: (d.get('branchName') as string | undefined) ?? '',
    amountMinor: d.get('amountMinor') as number,
    note: (d.get('note') as string | undefined) ?? '',
    status: d.get('status') as string,
    givenBy: (d.get('givenBy') as StaffRef | undefined)?.name ?? '',
    reason: (d.get('reason') as string | null | undefined) ?? null,
    requestNumber: (d.get('request') as { number: string } | null | undefined)?.number ?? null,
    createdAt: (d.get('createdAt') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
  };
}

/** A request as the console shows it. */
export function requestView(d: DocumentSnapshot) {
  return {
    staffRequestId: d.id,
    number: d.get('number') as string,
    holderUid: d.get('holderUid') as string,
    holderName: (d.get('holderName') as string | undefined) ?? '',
    branchId: d.get('branchId') as string,
    branchName: (d.get('branchName') as string | undefined) ?? '',
    amountMinor: d.get('amountMinor') as number,
    reason: (d.get('reason') as string | undefined) ?? '',
    neededBy: (d.get('neededBy') as string | null | undefined) ?? null,
    status: d.get('status') as string,
    decidedBy: (d.get('decidedBy') as StaffRef | null | undefined)?.name ?? null,
    declineReason: (d.get('declineReason') as string | null | undefined) ?? null,
    topupNumber: (d.get('topup') as { number: string } | null | undefined)?.number ?? null,
    createdAt: (d.get('createdAt') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
  };
}
