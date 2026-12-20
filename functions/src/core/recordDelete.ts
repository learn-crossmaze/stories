import type { DocumentReference, QuerySnapshot, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from './errors.js';
import { fileAreaOf } from './files.js';
import { RetryLater } from './retry.js';
import { reason } from './schemas.js';
import { bucket } from './storage.js';

// Deleting a record added by mistake (Super Admins; docs/ARCHITECTURE.md §5, Deleting a record added by mistake): a
// member, an employee or a copy that should never have been made (a duplicate, a typo in the wrong branch). The
// modules that own each record list what goes with it (members/delete.ts, hr/delete.ts, inventory/delete.ts); this is
// what they share. A record money has moved for (payments received, a deposit held, pay published) or that other
// records still refer to (loans, reservations, deliveries, transfers, payslips) is kept: it is closed, offboarded or
// written off instead, as before. Everything that goes is listed first (the plan, which changes nothing); the delete
// itself asks for the record's number typed out and a reason, removes it all in one transaction with its audit entry,
// gives the number back only when it was the last one issued (core/numbering.ts `planCounterRollback`), and deletes
// the record's stored files after the commit (D24).

/** Why a delete is refused. */
export type DeleteRefusal = 'MONEY_MOVED' | 'RECORD_IN_USE' | 'TOO_MANY_LINKED';

export interface DeleteBlock {
  reason: DeleteRefusal;
  /** What refuses it, for the page to name (`payments`, `loans`, …). */
  key: string;
  /** How many were found (at least; one may be all a check reads). */
  count: number;
  /** The refusal in plain words, as the delete would answer it. */
  message: string;
}

/** What a delete would do; the plan the page shows, and what the delete checks again in its own transaction. */
export interface DeletePlan {
  /** The record's number (code), which the person types to confirm. */
  number: string;
  /** Its name, for the page's question. */
  name: string;
  branchId: string | null;
  /** The documents that go, by what they are (`member`, `subscriptions`, `events`, …), in the order to list them. */
  removes: { key: string; count: number }[];
  /** Stored files that go after the commit. */
  files: string[];
  /** Whether the record's number is given back (it was the last one issued): the next record made gets it. */
  numberReused: boolean;
  /** Why it can't be deleted; empty when it can. */
  blockers: DeleteBlock[];
}

/** The most documents one delete removes or changes; a transaction holds 500 writes, the audit entry and counter need a few. */
export const MAX_DELETE_WRITES = 450;

/** Collects, while reading, what a delete removes, changes and refuses on; `write` does it in the write phase. */
export class RecordDelete {
  private readonly steps = new Map<string, number>();
  private readonly deletes: DocumentReference[] = [];
  private readonly updates: { ref: DocumentReference; data: Record<string, unknown> }[] = [];
  private readonly files = new Set<string>();
  /** Folders of the file register emptied after the commit: files the record's uploads left that no document names. */
  readonly folders: string[] = [];
  readonly blockers: DeleteBlock[] = [];
  private counter: { rollsBack: boolean; commit(): void } | null = null;

  constructor(
    readonly number: string,
    readonly name: string,
    readonly branchId: string | null,
  ) {}

  /** Documents that go, listed under `key` (nothing is listed for none). */
  remove(key: string, refs: readonly DocumentReference[]): this {
    if (!refs.length) return this;
    this.steps.set(key, (this.steps.get(key) ?? 0) + refs.length);
    this.deletes.push(...refs);
    return this;
  }

  /** A document that stays but loses its link to the record, listed under `key`. */
  update(key: string, ref: DocumentReference, data: Record<string, unknown>): this {
    this.steps.set(key, (this.steps.get(key) ?? 0) + 1);
    this.updates.push({ ref, data });
    return this;
  }

  /** Refuses the delete; the first refusal is the one the delete answers with. */
  block(reason: DeleteRefusal, key: string, count: number, message: string): this {
    this.blockers.push({ reason, key, count, message });
    return this;
  }

  /**
   * The documents a query found, to remove under `key`. A query reads at most `limit`: one that came back full may
   * have left some out, so the delete is refused as too large rather than leaving them behind.
   */
  removeFound(key: string, snap: QuerySnapshot, limit: number): this {
    if (snap.size >= limit) return this.tooMany();
    return this.remove(
      key,
      snap.docs.map((d) => d.ref),
    );
  }

  tooMany(): this {
    if (!this.blockers.some((b) => b.reason === 'TOO_MANY_LINKED')) {
      this.block('TOO_MANY_LINKED', 'tooMany', 0, 'This record has too much attached to it to delete in one go. Close or offboard it instead.');
    }
    return this;
  }

  /** A stored file of the record (a path in the file register; anything else is not the record's to delete). */
  file(path: unknown): this {
    if (typeof path === 'string' && fileAreaOf(path)) this.files.add(path);
    return this;
  }

  /** A folder of the file register that holds only this record's files (`hr/{org}/{employee}/`). */
  folder(prefix: string): this {
    if (!prefix.endsWith('/') || !fileAreaOf(`${prefix}x`)) throw new Error(`recordDelete: ${prefix} is not a folder of one record in the file register`);
    this.folders.push(prefix);
    return this;
  }

  /** The record's number counter, moved back by one if it was the last number issued (core/numbering.ts). */
  numberCounter(counter: { rollsBack: boolean; commit(): void }): this {
    this.counter = counter;
    return this;
  }

  get writes(): number {
    return this.deletes.length + this.updates.length;
  }

  plan(): DeletePlan {
    if (this.writes > MAX_DELETE_WRITES) this.tooMany();
    return {
      number: this.number,
      name: this.name,
      branchId: this.branchId,
      removes: [...this.steps].map(([key, count]) => ({ key, count })),
      files: [...this.files],
      numberReused: this.counter?.rollsBack ?? false,
      blockers: this.blockers,
    };
  }

  /**
   * Refuses a delete with a blocker, or one whose typed number isn't the record's (spaces and letter case aside);
   * otherwise writes it all (the write phase: every read is done). The caller records the audit entry beside it.
   */
  write(tx: Transaction, typed: string): RecordDeleted {
    const plan = this.plan();
    const refused = plan.blockers[0];
    if (refused) throw errors.conflict(refused.reason, refused.message);
    if (!sameNumber(typed, plan.number)) throw errors.invalid(`Type ${plan.number} exactly as it is shown, to confirm.`, 'confirm');
    for (const ref of this.deletes) tx.delete(ref);
    for (const { ref, data } of this.updates) tx.update(ref, data);
    this.counter?.commit();
    return { number: plan.number, numberReused: plan.numberReused, files: plan.files, folders: this.folders };
  }
}

const plain = (s: string) => s.replace(/\s+/g, '').toUpperCase();
/** Whether the number typed is the record's: spaces and letter case don't matter, every other character does. */
export const sameNumber = (typed: string, number: string) => plain(typed) !== '' && plain(typed) === plain(number);

/** What a delete answers, and what its step after the commit gets. */
export interface RecordDeleted {
  number: string;
  numberReused: boolean;
  files: string[];
  folders: string[];
}

/** The input every delete takes besides the record's ids: its number typed out, and why. */
export const deleteConfirm = {
  confirm: z.string().trim().min(1, 'Type the number to confirm.').max(64),
  reason,
};

/** Files deleted at once after a record's delete. */
const DELETE_AT_ONCE = 20;

/**
 * After the commit (D24): the record's files go. A file already gone is no error, so running this again (the
 * maintenance job finishes a step a caller left pending), or two runs at once, change nothing.
 *
 * The folders are listed and every file in them deleted one by one with the listed files, each once. Storage's
 * `deleteFiles` would not do: it fails on a file something else deleted after it listed the folder (it can't be told
 * that one already gone is fine), which would leave this step pending with every file gone.
 */
export async function removeRecordFiles(deleted: RecordDeleted): Promise<void> {
  const b = bucket();
  const failed: unknown[] = [];
  const paths = new Set(deleted.files);
  for (const listing of await Promise.allSettled(deleted.folders.map((prefix) => b.getFiles({ prefix })))) {
    if (listing.status === 'fulfilled') for (const file of listing.value[0]) paths.add(file.name);
    else failed.push(listing.reason);
  }
  const all = [...paths];
  for (let i = 0; i < all.length; i += DELETE_AT_ONCE) {
    const tries = await Promise.allSettled(all.slice(i, i + DELETE_AT_ONCE).map((path) => b.file(path).delete({ ignoreNotFound: true })));
    for (const t of tries) if (t.status === 'rejected') failed.push(t.reason);
  }
  if (failed.length) throw new RetryLater(`${failed.length} of the deleted record's files could not be deleted yet: ${String(failed[0])}`);
}
