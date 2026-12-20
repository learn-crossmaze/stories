import { FieldValue, Timestamp, type DocumentReference, type DocumentSnapshot } from 'firebase-admin/firestore';

import { db } from './firebase.js';
import { sweep } from './sweep.js';

/**
 * How an outbox of messages to other services is sent reliably (docs/EMAIL.md §3, docs/WHATSAPP.md): the WhatsApp
 * outbox (messaging/outbox.ts) and the email outbox (messaging/email.ts) share it. A message is queued in the
 * same transaction as the change it reports and sent after the commit (D24) by its trigger. A send try claims it
 * (QUEUED → SENDING, counting the try); its outcome is saved against the status stored then. A failure that may pass
 * queues it again for later, up to `maxAttempts` tries; then, or for a refusal that won't change, it is FAILED (the
 * dead letter, kept with the reason for the log and counted for the failure alert). The maintenance job sends what
 * its trigger missed or whose retry is due, and closes sends that were interrupted (`reap`).
 */
export type OutboxStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'SKIPPED' | 'FAILED';

/** The outbox's state machine (machines/messaging.ts): every status write goes through it. */
export interface OutboxMachine {
  assert(from: string, to: OutboxStatus): string;
}

export interface OutboxSpec {
  /** For logs and the sweeps' names, e.g. `whatsapp`. */
  name: string;
  /** The collection's id under orgs/{orgId}, e.g. `whatsappOutbox`. */
  collection: string;
  machine: OutboxMachine;
  /** Tries a message gets in all. */
  maxAttempts: number;
  /** The wait after try `attempts` failed. */
  retryDelayMs(attempts: number): number;
}

export type Claim = 'NOT_QUEUED' | 'NOT_DUE' | { message: DocumentSnapshot; attempts: number };

/** A message waits this long for its trigger before the maintenance job sends it. */
const QUEUED_GRACE_MS = 10 * 60_000;
/** A send interrupted for this long is marked failed (not resent: it may have gone out). */
const SENDING_GRACE_MS = 15 * 60_000;

const timeFmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

export class Outbox {
  constructor(readonly spec: OutboxSpec) {}

  ref(orgId: string, id: string): DocumentReference {
    return db.doc(`orgs/${orgId}/${this.spec.collection}/${id}`);
  }

  /**
   * Claims a message for a send try: only one that is QUEUED and due (its `nextAttemptAt` passed by `now`) moves to
   * SENDING, in a transaction, and the try is counted. Two tries at once can't both claim it.
   */
  claim(ref: DocumentReference, now = Date.now()): Promise<Claim> {
    return db.runTransaction(async (tx) => {
      const m = await tx.get(ref);
      if (!m.exists || m.get('status') !== 'QUEUED') return 'NOT_QUEUED' as const;
      const next = m.get('nextAttemptAt') as Timestamp | undefined;
      if (next && next.toMillis() > now) return 'NOT_DUE' as const;
      const attempts = ((m.get('attempts') as number | undefined) ?? 0) + 1;
      tx.update(ref, { status: this.spec.machine.assert(m.get('status'), 'SENDING'), attemptAt: FieldValue.serverTimestamp(), attempts });
      return { message: m, attempts };
    });
  }

  /**
   * Saves a send try's outcome, checked against the status stored now, not the claim the try started from: only a
   * message still SENDING moves on. One the 15-minute reaper has meanwhile closed as FAILED is refused
   * (INVALID_TRANSITION) and left as it is, so a late try never queues it again or marks it sent.
   */
  settle(ref: DocumentReference, to: Exclude<OutboxStatus, 'SENDING'>, fields: Record<string, unknown>) {
    return db.runTransaction(async (tx) => {
      const m = await tx.get(ref);
      tx.update(ref, { ...fields, status: this.spec.machine.assert(m.get('status'), to) });
    });
  }

  /**
   * A try that failed: queued again for later while tries are left and the failure may pass, else FAILED (the dead
   * letter, kept with the reason for the log and counted by the failure alert).
   */
  async failedTry(ref: DocumentReference, attempts: number, why: string, retry: boolean, extra: Record<string, unknown> = {}) {
    const { maxAttempts } = this.spec;
    // Other services' messages don't always end in a full stop; ours follow them.
    const reason = /[.!?]$/.test(why.trim()) ? why.trim() : `${why.trim()}.`;
    if (retry && attempts < maxAttempts) {
      const next = Date.now() + this.spec.retryDelayMs(attempts);
      await this.settle(ref, 'QUEUED', {
        ...extra,
        nextAttemptAt: Timestamp.fromMillis(next),
        error: `${reason} Trying again at ${timeFmt.format(next)} (try ${attempts + 1} of ${maxAttempts}).`,
      });
      return 'RETRY' as const;
    }
    await this.settle(ref, 'FAILED', {
      ...extra,
      nextAttemptAt: FieldValue.delete(),
      error: retry ? `${reason} Gave up after ${attempts} tries.` : reason,
      failedAt: FieldValue.serverTimestamp(),
    });
    return 'FAILED' as const;
  }

  /**
   * Run by the maintenance job: sends messages whose trigger never ran (still QUEUED after 10 minutes) and messages
   * whose retry is due (QUEUED with `nextAttemptAt` passed; `deliver` leaves one not yet due alone), and closes sends
   * that were interrupted (SENDING after 15 minutes) as FAILED rather than risk a duplicate.
   */
  async reap(deliver: (orgId: string, id: string, now: number) => Promise<string>, now = Date.now()) {
    const { name, collection, machine } = this.spec;
    const queued = await sweep(
      `${name}.reapQueued`,
      db
        .collectionGroup(collection)
        .where('status', '==', 'QUEUED')
        .where('at', '<=', Timestamp.fromMillis(now - QUEUED_GRACE_MS)),
      async (doc) => {
        // A retry not yet due: skip it here, without a transaction.
        if (((doc.get('nextAttemptAt') as Timestamp | undefined)?.toMillis() ?? 0) > now) return false;
        return !['NOT_QUEUED', 'NOT_DUE'].includes(await deliver(doc.ref.parent.parent!.id, doc.id, now));
      },
      { concurrency: 4, budgetMs: 120_000 },
    );
    const stuck = await sweep(
      `${name}.reapSending`,
      db
        .collectionGroup(collection)
        .where('status', '==', 'SENDING')
        .where('attemptAt', '<=', Timestamp.fromMillis(now - SENDING_GRACE_MS)),
      (doc) =>
        db.runTransaction(async (tx) => {
          const m = await tx.get(doc.ref);
          if (m.get('status') !== 'SENDING') return false;
          tx.update(doc.ref, {
            status: machine.assert(m.get('status'), 'FAILED'),
            error: 'Sending was interrupted. It was not retried, in case the message went out.',
            failedAt: FieldValue.serverTimestamp(),
          });
          return true;
        }),
      { budgetMs: 60_000 },
    );
    return { resent: queued.changed, closed: stuck.changed };
  }

  /**
   * Messages that failed (the dead letters) in the 24 hours before `now`, grouped by `groupOf` (null: not counted),
   * each group with its count and latest reason: what a failure alert tells.
   */
  async failuresByGroup<G extends { orgId: string }>(now: number, groupOf: (doc: DocumentSnapshot, orgId: string) => G | null, key: (g: G) => string) {
    const failed = await db
      .collectionGroup(this.spec.collection)
      .where('status', '==', 'FAILED')
      .where('failedAt', '>=', Timestamp.fromMillis(now - 86_400_000))
      .select('branchId', 'error', 'failedAt')
      .limit(5000)
      .get();
    const groups = new Map<string, G & { count: number; latest: { at: number; error: string } }>();
    for (const d of failed.docs) {
      const g = groupOf(d, d.ref.parent.parent!.id);
      if (!g) continue;
      const k = key(g);
      const entry = groups.get(k) ?? { ...g, count: 0, latest: { at: 0, error: '' } };
      entry.count += 1;
      const at = (d.get('failedAt') as Timestamp | undefined)?.toMillis() ?? 0;
      if (at >= entry.latest.at) entry.latest = { at, error: String(d.get('error') ?? '') };
      groups.set(k, entry);
    }
    return [...groups.values()];
  }
}
