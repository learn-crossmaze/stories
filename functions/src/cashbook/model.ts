// The branch cash book (docs/CASHBOOK.md): what the documents hold, and the one writer every entry goes through.
//
// Each branch has a book (cashBooks/{branchId}) with the cash in its drawer, its petty cash and what is on its way
// to the accountant; entries (cashEntries) are written once and never changed: a mistake is put right with a
// correction, a new entry that names the one it corrects. Each day has its figures (cashDays/{branchId}_{day}),
// counted up as entries are written, so a day's or a month's report reads a few documents whatever the number of
// entries. Closing a day (cashCloses) records the count; nothing is ever entered on a day once it is closed.
import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { dateKeyIST } from '../core/time.js';

/** The drawer (cash taken and paid at the counter) and the petty cash (small spends, with receipts). */
export const BOOKS = ['DRAWER', 'PETTY'] as const;
export type BookKind = (typeof BOOKS)[number];

/**
 * What an entry is. In the drawer: a member's cash payment or a refund paid in cash (written by the payment itself),
 * other cash in or out, cash handed over to the accountant and cash that came back, cash moved to the petty cash, the
 * difference found when the day is closed. In the petty cash: top-ups, spends, and expenses paid from it. Either
 * book: a correction.
 */
export const ENTRY_KINDS = ['PAYMENT', 'REFUND', 'OTHER_IN', 'OTHER_OUT', 'HANDOVER', 'HANDOVER_BACK', 'TO_PETTY', 'DIFFERENCE', 'TOPUP', 'SPEND', 'EXPENSE', 'CORRECTION'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];
export type Direction = 'IN' | 'OUT';

/**
 * Notes and coins counted when a day is closed: rupees, and the 50-paise coin ('50p'), still money, so a book that
 * holds paise (a refund of ₹1,250.50) can be matched by a count.
 */
export const DENOMINATIONS = ['2000', '500', '200', '100', '50', '20', '10', '5', '2', '1', '50p'] as const;
export type Denomination = (typeof DENOMINATIONS)[number];
/** What one note or coin is worth, in paise. */
export const paiseOfDenomination = (d: Denomination) => (d === '50p' ? 50 : Number(d) * 100);

/** Largest single amount (₹1 crore, in paise): anything more is a typing mistake. */
export const MAX_AMOUNT = 1_000_000_000;
export const amount = z.number().int('must be in paise').min(1, 'must be more than ₹0').max(MAX_AMOUNT);

const realDay = (s: string) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)')
  .refine(realDay, 'must be a real date');
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month (YYYY-MM)');
export const note = z.string().trim().max(300).default('');

export const cashBookRef = (orgId: string, branchId: string) => db.doc(`orgs/${orgId}/cashBooks/${branchId}`);
export const cashBooksCol = (orgId: string) => db.collection(`orgs/${orgId}/cashBooks`);
export const entriesCol = (orgId: string) => db.collection(`orgs/${orgId}/cashEntries`);
export const daysCol = (orgId: string) => db.collection(`orgs/${orgId}/cashDays`);
export const dayRef = (orgId: string, branchId: string, d: string) => daysCol(orgId).doc(`${branchId}_${d}`);
export const handoversCol = (orgId: string) => db.collection(`orgs/${orgId}/cashHandovers`);
export const closesCol = (orgId: string) => db.collection(`orgs/${orgId}/cashCloses`);
export const closeRef = (orgId: string, branchId: string, d: string) => closesCol(orgId).doc(`${branchId}_${d}`);
/** Entries are numbered per branch, 1, 2, 3… (core/counters.ts). */
const entryCounter = (orgId: string, branchId: string) => `orgs/${orgId}/counters/cashEntries-${branchId}`;
export const handoverCounter = (orgId: string, branchId: string) => `orgs/${orgId}/counters/cashHandovers-${branchId}`;
/** Petty cash head office sends a branch (topups.ts), numbered per branch. */
export const topupsCol = (orgId: string) => db.collection(`orgs/${orgId}/cashTopups`);
export const topupCounter = (orgId: string, branchId: string) => `orgs/${orgId}/counters/cashTopups-${branchId}`;
/** The files kept with a petty cash spend besides its first receipt (files.ts). */
export const spendFilesCol = (orgId: string, entryId: string) => entriesCol(orgId).doc(entryId).collection('files');
/** A spend keeps this many files at most, its first receipt included. */
export const MAX_SPEND_FILES = 10;

/** The day after a day (YYYY-MM-DD). */
export const dayAfter = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
export const monthOfDay = (d: string) => d.slice(0, 7);
export const todayIST = (now = new Date()) => dateKeyIST(now);

/** An amount for a notice: ₹1,250 or ₹1,250.50. */
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** The day new entries go to: today, or the day after the last close once today is closed (cash taken late counts tomorrow). */
export const entryDayFor = (closedThrough: string | null, today: string) => (closedThrough && closedThrough >= today ? dayAfter(closedThrough) : today);

/** A branch's book as stored (a branch with no entries yet has an empty one). */
export interface BookState {
  drawerMinor: number;
  pettyMinor: number;
  /** Handed over to the accountant, not received yet: out of the drawer, not counted anywhere else. */
  inTransitMinor: number;
  /** The last day closed (null: none yet). */
  closedThrough: string | null;
  /** The last day that has figures (an entry or a close): a day before it can't be closed any more. */
  lastDay: string | null;
  /**
   * The day the drawer's cash is counted as held from, for the reminders to hand it over (held.ts): the day of the
   * last handover, or the day cash came into an empty drawer; null while the drawer is empty.
   */
  heldSince: string | null;
}

export function bookStateOf(snap: DocumentSnapshot | undefined): BookState {
  const num = (k: string) => (snap?.exists ? ((snap.get(k) as number | undefined) ?? 0) : 0);
  return {
    drawerMinor: num('drawerMinor'),
    pettyMinor: num('pettyMinor'),
    inTransitMinor: num('inTransitMinor'),
    closedThrough: (snap?.get('closedThrough') as string | null | undefined) ?? null,
    lastDay: (snap?.get('lastDay') as string | null | undefined) ?? null,
    heldSince: (snap?.get('heldSince') as string | null | undefined) ?? null,
  };
}

/** Who did it, as entries and handovers keep it. */
export interface Doer {
  uid: string;
  name: string;
}
export const doerOf = (actor: Actor): Doer => ({ uid: actor.uid, name: actor.profile?.displayName || actor.email || 'Staff member' });

/** A stored receipt (a photo or PDF, cashbook/petty.ts). */
export interface Receipt {
  path: string;
  bucket: string;
  contentType: string;
  size: number;
  fileName: string;
}

/** An entry to write. */
export interface NewEntry {
  book: BookKind;
  kind: EntryKind;
  direction: Direction;
  amountMinor: number;
  note: string;
  /** A fixed id (a payment's entry, a spend whose receipt was stored under it); else a new one. */
  id?: string;
  /** May take the book below nothing: a refund paid in cash is recorded whatever the book says (the close shows it). */
  mayGoShort?: boolean;
  /** What it came from: a payment, a handover, an expense, the entry it corrects. */
  links?: Record<string, unknown>;
  paidTo?: string;
  receipt?: Receipt | null;
  noReceiptReason?: string;
}

/** An entry as written: its id, number and the book's balance after it. */
export interface Posted {
  entryId: string;
  number: number;
  day: string;
  balanceAfterMinor: number;
}

const signed = (e: Pick<NewEntry, 'direction' | 'amountMinor'>) => (e.direction === 'IN' ? e.amountMinor : -e.amountMinor);

/**
 * A branch's book, read in a transaction before anything is written: what it holds, and `post`, which writes entries
 * to it once. Every entry goes through here, so the balances, the day's figures and the running number always agree.
 */
export class BookWriter {
  private posted = false;
  readonly state: BookState;
  readonly today: string;

  constructor(
    private readonly tx: Transaction,
    readonly orgId: string,
    readonly branchId: string,
    snap: DocumentSnapshot,
    private readonly counter: Awaited<ReturnType<typeof reserveCounter>>,
    now: Date,
  ) {
    this.state = bookStateOf(snap);
    this.today = todayIST(now);
  }

  /** The day new entries go to (see `entryDayFor`). */
  get openDay() {
    return entryDayFor(this.state.closedThrough, this.today);
  }

  /** The refusal for taking `amountMinor` out of a book that holds less. */
  static short(book: BookKind) {
    return book === 'DRAWER' ? errors.conflict('CASH_SHORT') : errors.conflict('PETTY_SHORT');
  }

  /**
   * Writes the entries (writes only; call once, after every read): each entry, the day's figures and the book.
   * Refuses, before writing anything, an entry that would take its book below nothing (unless it `mayGoShort`).
   * `opts.day` puts them on another open day (closing an earlier day); `opts.book` and `opts.dayFields` are written
   * with the book and the day's figures.
   */
  post(entries: NewEntry[], by: Doer, opts: { day?: string; book?: Record<string, unknown>; dayFields?: Record<string, unknown> } = {}): Posted[] {
    if (this.posted) throw new Error('BookWriter.post: a book is written once per transaction');
    this.posted = true;
    const d = opts.day ?? this.openDay;
    if (this.state.closedThrough && d <= this.state.closedThrough) throw errors.conflict('DAY_CLOSED');
    const balances = { DRAWER: this.state.drawerMinor, PETTY: this.state.pettyMinor };
    const opening = { ...balances };
    const after = entries.map((e) => {
      if (!Number.isInteger(e.amountMinor) || e.amountMinor <= 0) throw new Error('BookWriter.post: an amount must be whole paise above 0');
      balances[e.book] += signed(e);
      if (balances[e.book] < 0 && !e.mayGoShort && e.direction === 'OUT') throw BookWriter.short(e.book);
      return balances[e.book];
    });

    const out: Posted[] = [];
    const figures: Record<string, number> = {};
    const sums: Partial<Record<EntryKind, { IN: number; OUT: number; count: number }>> = {};
    entries.forEach((e, i) => {
      const ref = e.id ? entriesCol(this.orgId).doc(e.id) : entriesCol(this.orgId).doc();
      const number = this.counter.value + i;
      this.tx.create(ref, {
        branchId: this.branchId,
        book: e.book,
        kind: e.kind,
        direction: e.direction,
        amountMinor: e.amountMinor,
        balanceAfterMinor: after[i],
        day: d,
        month: monthOfDay(d),
        number,
        note: e.note,
        ...(e.links ?? {}),
        paidTo: e.paidTo ?? null,
        receipt: e.receipt ?? null,
        noReceiptReason: e.noReceiptReason || null,
        by,
        at: FieldValue.serverTimestamp(),
      });
      const side = `${e.book === 'DRAWER' ? 'drawer' : 'petty'}${e.direction === 'IN' ? 'In' : 'Out'}Minor`;
      figures[side] = (figures[side] ?? 0) + e.amountMinor;
      const sum = (sums[e.kind] ??= { IN: 0, OUT: 0, count: 0 });
      sum[e.direction] += e.amountMinor;
      sum.count += 1;
      out.push({ entryId: ref.id, number, day: d, balanceAfterMinor: after[i] });
    });
    if (entries.length) this.counter.commit(entries.length);

    // The day's figures: the balances it opened with (written by its first entry, or its close), then running totals.
    const firstOfDay = this.state.lastDay !== d;
    const kindTotals = Object.fromEntries(
      Object.entries(sums).map(([kind, v]) => [
        kind,
        { ...(v.IN ? { inMinor: FieldValue.increment(v.IN) } : {}), ...(v.OUT ? { outMinor: FieldValue.increment(v.OUT) } : {}), count: FieldValue.increment(v.count) },
      ]),
    );
    this.tx.set(
      dayRef(this.orgId, this.branchId, d),
      {
        branchId: this.branchId,
        day: d,
        month: monthOfDay(d),
        ...(firstOfDay ? { open: { drawerMinor: opening.DRAWER, pettyMinor: opening.PETTY } } : {}),
        ...Object.fromEntries(Object.entries(figures).map(([k, v]) => [k, FieldValue.increment(v)])),
        ...(entries.length ? { entryCount: FieldValue.increment(entries.length), kinds: kindTotals } : {}),
        ...(opts.dayFields ?? {}),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    // Cash counts as held from the day it came into an empty drawer; an emptied drawer holds nothing, and its last
    // reminder is forgotten so the next time it holds too much is reminded at once (a handover sets the count itself
    // with `opts.book`).
    const heldSince = balances.DRAWER <= 0 ? null : (this.state.heldSince ?? (opening.DRAWER > 0 ? this.state.lastDay : null) ?? d);
    this.tx.set(
      cashBookRef(this.orgId, this.branchId),
      {
        branchId: this.branchId,
        drawerMinor: balances.DRAWER,
        pettyMinor: balances.PETTY,
        heldSince,
        ...(heldSince === null ? { remindedOn: null } : {}),
        lastDay: this.state.lastDay && this.state.lastDay > d ? this.state.lastDay : d,
        ...(opts.book ?? {}),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    this.state.drawerMinor = balances.DRAWER;
    this.state.pettyMinor = balances.PETTY;
    this.state.heldSince = (opts.book?.heldSince as string | null | undefined) ?? heldSince;
    return out;
  }
}

/** Reads a branch's book in a transaction (before any write) for `BookWriter.post`. */
export async function openBook(tx: Transaction, orgId: string, branchId: string, now = new Date()): Promise<BookWriter> {
  const [snap, counter] = await Promise.all([tx.get(cashBookRef(orgId, branchId)), reserveCounter(tx, entryCounter(orgId, branchId))]);
  return new BookWriter(tx, orgId, branchId, snap, counter, now);
}

/** A branch that is still in use (cash is never entered at an archived one). */
export async function readActiveBranch(tx: Transaction, orgId: string, branchId: string) {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED');
  return branch;
}

/** An entry as the console shows it. */
export function entryView(d: DocumentSnapshot) {
  const receipt = d.get('receipt') as Receipt | null | undefined;
  return {
    entryId: d.id,
    number: d.get('number') as number,
    day: d.get('day') as string,
    book: d.get('book') as BookKind,
    kind: d.get('kind') as EntryKind,
    direction: d.get('direction') as Direction,
    amountMinor: d.get('amountMinor') as number,
    balanceAfterMinor: d.get('balanceAfterMinor') as number,
    note: (d.get('note') as string | undefined) ?? '',
    paidTo: (d.get('paidTo') as string | null | undefined) ?? null,
    hasReceipt: !!receipt,
    /** Files kept with a spend: its first receipt and those added since (at most MAX_SPEND_FILES). */
    fileCount: (receipt ? 1 : 0) + ((d.get('fileCount') as number | undefined) ?? 0),
    noReceiptReason: (d.get('noReceiptReason') as string | null | undefined) ?? null,
    payment: (d.get('payment') as { paymentId: string; memberId: string; memberCode: string | null; purpose: string } | undefined) ?? null,
    handover: (d.get('handover') as { handoverId: string; number: string } | undefined) ?? null,
    expense: (d.get('expense') as { expenseId: string; number: string } | undefined) ?? null,
    topup: (d.get('topup') as { topupId: string; number: string } | undefined) ?? null,
    corrects: (d.get('corrects') as { entryId: string; number: number; day: string } | undefined) ?? null,
    by: (d.get('by') as Doer | undefined)?.name ?? '',
    at: (d.get('at') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
  };
}
