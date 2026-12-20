import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { money } from '../catalogue/model.js';
import { makeAvailable, nextWaiting, readCirculationConfig } from '../circulation/allocation.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { bookNumber } from '../core/numbering.js';
import { cachedDoc } from '../core/readCache.js';
import { planAcquisition } from './acquisition.js';
import { id, reason } from '../core/schemas.js';
import { type Copy, copyRef, loadCopy, requireStatus, transition } from './copyOps.js';
import { CONDITIONS, IN_STOCK } from './copyState.js';

const barcode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{4,32}$/, 'must be 4–32 letters, digits or dashes');
const note = z.string().trim().max(300).default('');

export async function activeBranch(tx: FirebaseFirestore.Transaction, orgId: string, branchId: string) {
  const b = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!b.exists || b.get('status') !== 'ACTIVE') throw errors.notFound('Branch');
  return b;
}

export async function activeLocation(tx: FirebaseFirestore.Transaction, orgId: string, branchId: string, locationId: string | null) {
  if (!locationId) return;
  const l = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}/locations/${locationId}`));
  if (!l.exists || l.get('status') !== 'ACTIVE') throw errors.notFound('Shelf location');
}

/**
 * Adds physical copies of a catalogue title to a branch. Codes follow the
 * branch's copy pattern (default COPY-<book number>-NN); each barcode (defaults to the code) is unique in the
 * organization via orgs/{o}/barcodes. New copies go to waiting reservations first.
 */
export const acquire = command(
  'copies-acquire',
  z
    .strictObject({
      orgId: id,
      branchId: id,
      bookId: id,
      quantity: z.number().int().min(1).max(50),
      acquisitionCostMinor: money,
      condition: z.enum(CONDITIONS).default('NEW'),
      locationId: id.nullable().default(null),
      barcodes: z.array(barcode).max(50).default([]),
    })
    .refine((v) => v.barcodes.length === 0 || v.barcodes.length === v.quantity, 'barcodes must match the quantity')
    .refine((v) => new Set(v.barcodes).size === v.barcodes.length, 'contains a barcode twice'),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('copies.manage', input.orgId, input.branchId, tx);
    const branch = await activeBranch(tx, input.orgId, input.branchId);
    await activeLocation(tx, input.orgId, input.branchId, input.locationId);
    const book = await tx.get(db.doc(`books/${input.bookId}`));
    if (!book.exists || book.get('status') !== 'ACTIVE') throw errors.notFound('Active catalogue title');
    const bookCode = book.get('code') as string;
    const plan = await planAcquisition(tx, {
      orgId: input.orgId,
      branch,
      locationId: input.locationId,
      condition: input.condition,
      actorUid: actor.uid,
      lines: [
        {
          bookId: input.bookId,
          bookCode,
          bookNumber: bookNumber(book),
          title: book.get('title') as string,
          quantity: input.quantity,
          acquisitionCostMinor: input.acquisitionCostMinor,
          barcodes: input.barcodes,
        },
      ],
    });
    plan.write();
    const { codes, copyIds } = plan.results[0];
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'copies.acquire',
      entityType: 'book',
      entityId: input.bookId,
      branchId: input.branchId,
      after: { quantity: input.quantity, codes, acquisitionCostMinor: input.acquisitionCostMinor },
    });
    return { copyIds, codes };
  },
);

export const relocate = command('copies-relocate', z.strictObject({ orgId: id, copyId: id, locationId: id.nullable() }), async ({ actor, input }, tx) => {
  const { snap, copy } = await loadCopy(tx, input.orgId, input.copyId);
  await actor.require('copies.manage', input.orgId, copy.currentBranchId, tx);
  await activeLocation(tx, input.orgId, copy.currentBranchId, input.locationId);
  tx.update(snap.ref, { locationId: input.locationId, updatedAt: FieldValue.serverTimestamp() });
  tx.create(db.collection(`${snap.ref.path}/events`).doc(), {
    type: 'RELOCATED',
    actorUid: actor.uid,
    fromStatus: copy.status,
    toStatus: copy.status,
    condition: copy.condition,
    note: null,
    ref: { from: copy.locationId, to: input.locationId },
    at: FieldValue.serverTimestamp(),
  });
  return { copyId: input.copyId };
});

export const recordCondition = command('copies-recordCondition', z.strictObject({ orgId: id, copyId: id, condition: z.enum(CONDITIONS), note }), async ({ actor, input }, tx) => {
  const { snap, copy } = await loadCopy(tx, input.orgId, input.copyId);
  await actor.require('copies.manage', input.orgId, copy.currentBranchId, tx);
  requireStatus(copy, 'AVAILABLE', 'RESERVED', 'UNDER_INSPECTION', 'DAMAGED');
  tx.update(snap.ref, { condition: input.condition, updatedAt: FieldValue.serverTimestamp() });
  tx.create(db.collection(`${snap.ref.path}/events`).doc(), {
    type: 'CONDITION_RECORDED',
    actorUid: actor.uid,
    fromStatus: copy.status,
    toStatus: copy.status,
    condition: input.condition,
    note: input.note || null,
    ref: { previous: copy.condition },
    at: FieldValue.serverTimestamp(),
  });
  return { copyId: input.copyId };
});

/**
 * Finishes the inspection of a returned or found copy: PASS puts it back on
 * the shelf (or straight to a waiting reservation), DAMAGED takes it out.
 */
export const inspect = command(
  'copies-inspect',
  z.strictObject({ orgId: id, copyId: id, outcome: z.enum(['PASS', 'DAMAGED']), condition: z.enum(CONDITIONS), note }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, copy } = await loadCopy(tx, input.orgId, input.copyId);
    await actor.require('copies.manage', input.orgId, copy.currentBranchId, tx);
    requireStatus(copy, 'UNDER_INSPECTION');
    const event = { type: 'INSPECTED', actorUid: actor.uid, note: input.note || null };
    if (input.outcome === 'DAMAGED') {
      transition(tx, snap, 'DAMAGED', { condition: input.condition }, event);
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
        action: 'copy.damaged',
        entityType: 'copy',
        entityId: input.copyId,
        branchId: copy.currentBranchId,
        reason: input.note || null,
      });
    } else {
      const [waiting] = await nextWaiting(tx, input.orgId, copy.currentBranchId, copy.bookId);
      const { holdHours } = await readCirculationConfig(tx, input.orgId, copy.currentBranchId);
      makeAvailable(tx, input.orgId, snap, { condition: input.condition }, event, waiting, holdHours);
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
        action: 'copy.inspected',
        entityType: 'copy',
        entityId: input.copyId,
        branchId: copy.currentBranchId,
        reason: input.note || null,
        before: { status: copy.status, condition: copy.condition },
        after: { status: waiting ? 'RESERVED' : 'AVAILABLE', condition: input.condition, reservationId: waiting?.id ?? null },
      });
    }
    return { copyId: input.copyId };
  },
);

/** Copies per `copies-inspectMany`: the Inspection list shows 50, and each copy writes at most 9 documents, its audit details included (a transaction takes 500). */
export const INSPECT_MAX = 50;

/**
 * Passes the inspection of many returned copies at once (the desk's
 * Inspection tab). Each goes back on the shelf in the condition on record, or
 * straight to the member who has waited longest for its title. A copy someone
 * else has already decided is skipped, so one stale row never holds up the
 * rest; a copy at another branch stops the batch. Damaged copies are recorded
 * one at a time with `copies-inspect`.
 */
export const inspectMany = command(
  'copies-inspectMany',
  z.strictObject({
    orgId: id,
    branchId: id,
    copyIds: z
      .array(id)
      .min(1)
      .max(INSPECT_MAX, `pass at most ${INSPECT_MAX} copies at a time`)
      .refine((v) => new Set(v).size === v.length, 'contains a copy twice'),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('copies.manage', input.orgId, input.branchId, tx);
    const snaps = await tx.getAll(...input.copyIds.map((c) => copyRef(input.orgId, c)));
    for (const s of snaps) {
      if (!s.exists) throw errors.notFound('Copy');
      const copy = s.data() as Copy;
      if (copy.currentBranchId !== input.branchId) throw errors.conflict('OTHER_BRANCH', `Copy ${copy.code} is not at this branch.`);
    }
    const due = snaps.filter((s) => s.get('status') === 'UNDER_INSPECTION');
    // Copies of one title go to different members: the queue is read once per title, as deep as the copies of it here.
    const perBook = new Map<string, number>();
    for (const s of due) perBook.set(s.get('bookId') as string, (perBook.get(s.get('bookId') as string) ?? 0) + 1);
    const waitingByBook = new Map(await Promise.all([...perBook].map(async ([bookId, n]) => [bookId, await nextWaiting(tx, input.orgId, input.branchId, bookId, n)] as const)));
    const { holdHours } = [...waitingByBook.values()].some((w) => w.length) ? await readCirculationConfig(tx, input.orgId, input.branchId) : { holdHours: 0 };

    for (const s of due) {
      const copy = s.data() as Copy;
      const waiting = waitingByBook.get(copy.bookId)!.shift();
      makeAvailable(tx, input.orgId, s, {}, { type: 'INSPECTED', actorUid: actor.uid, note: null }, waiting, holdHours);
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
        action: 'copy.inspected',
        entityType: 'copy',
        entityId: s.id,
        branchId: input.branchId,
        reason: null,
        before: { status: copy.status, condition: copy.condition },
        after: { status: waiting ? 'RESERVED' : 'AVAILABLE', condition: copy.condition, reservationId: waiting?.id ?? null },
      });
    }
    return { passed: due.map((s) => s.id), skipped: snaps.filter((s) => !due.includes(s)).map((s) => s.get('code') as string) };
  },
);

/** A damaged copy was repaired and can circulate again. */
export const repair = command('copies-repair', z.strictObject({ orgId: id, copyId: id, condition: z.enum(CONDITIONS), note }), async ({ actor, input, requestId }, tx) => {
  const { snap, copy } = await loadCopy(tx, input.orgId, input.copyId);
  await actor.require('copies.manage', input.orgId, copy.currentBranchId, tx);
  requireStatus(copy, 'DAMAGED');
  const [waiting] = await nextWaiting(tx, input.orgId, copy.currentBranchId, copy.bookId);
  const { holdHours } = await readCirculationConfig(tx, input.orgId, copy.currentBranchId);
  makeAvailable(tx, input.orgId, snap, { condition: input.condition }, { type: 'REPAIRED', actorUid: actor.uid, note: input.note || null }, waiting, holdHours);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'copy.repair',
    entityType: 'copy',
    entityId: input.copyId,
    branchId: copy.currentBranchId,
    reason: input.note || null,
    before: { status: 'DAMAGED', condition: copy.condition },
    after: { status: waiting ? 'RESERVED' : 'AVAILABLE', condition: input.condition, reservationId: waiting?.id ?? null },
  });
  return { copyId: input.copyId };
});

/** A copy on the shelf (not on loan) can't be found. Loans use circulation-declareLost. */
export const markLost = command('copies-markLost', z.strictObject({ orgId: id, copyId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, copy } = await loadCopy(tx, input.orgId, input.copyId);
  await actor.require('copies.writeOff', input.orgId, copy.currentBranchId, tx);
  requireStatus(copy, 'AVAILABLE', 'DAMAGED');
  transition(tx, snap, 'LOST', {}, { type: 'MARKED_LOST', actorUid: actor.uid, note: input.reason });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'copy.markLost',
    entityType: 'copy',
    entityId: input.copyId,
    branchId: copy.currentBranchId,
    before: { status: copy.status },
    after: { status: 'LOST' },
    reason: input.reason,
  });
  return { copyId: input.copyId };
});

/** A lost copy turned up: it is inspected before circulating again. */
export const found = command('copies-found', z.strictObject({ orgId: id, copyId: id, note }), async ({ actor, input, requestId }, tx) => {
  const { snap, copy } = await loadCopy(tx, input.orgId, input.copyId);
  await actor.require('copies.manage', input.orgId, copy.currentBranchId, tx);
  requireStatus(copy, 'LOST');
  transition(tx, snap, 'UNDER_INSPECTION', {}, { type: 'FOUND', actorUid: actor.uid, note: input.note || null });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'copy.found',
    entityType: 'copy',
    entityId: input.copyId,
    branchId: copy.currentBranchId,
  });
  return { copyId: input.copyId };
});

/** Permanently withdraws a copy. The record and its history are kept forever. */
export const retire = command('copies-retire', z.strictObject({ orgId: id, copyId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, copy } = await loadCopy(tx, input.orgId, input.copyId);
  await actor.require('copies.writeOff', input.orgId, copy.currentBranchId, tx);
  requireStatus(copy, 'AVAILABLE', 'DAMAGED', 'LOST');
  transition(tx, snap, 'RETIRED', { locationId: null }, { type: 'RETIRED', actorUid: actor.uid, note: input.reason });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'copy.retire',
    entityType: 'copy',
    entityId: input.copyId,
    branchId: copy.currentBranchId,
    before: { status: copy.status },
    after: { status: 'RETIRED' },
    reason: input.reason,
  });
  return { copyId: input.copyId };
});

/**
 * Availability of a title per branch of an organization, counted live from
 * copies (no counters to drift). Readable by any signed-in user: it reveals
 * only counts, which members need to decide where to borrow.
 */
export const availability = query(
  'copies-availability',
  z.strictObject({ orgId: id, bookId: id }),
  async ({ input }) => {
    const branches = await db.collection(`orgs/${input.orgId}/branches`).where('status', '==', 'ACTIVE').get();
    const copies = db.collection(`orgs/${input.orgId}/copies`).where('bookId', '==', input.bookId);
    const rows = await Promise.all(
      branches.docs.map(async (b) => {
        const here = copies.where('currentBranchId', '==', b.id);
        const [available, total] = await Promise.all([
          here.where('status', '==', 'AVAILABLE').count().get(),
          here
            .where('status', 'in', [...IN_STOCK])
            .count()
            .get(),
        ]);
        return { branchId: b.id, branchName: b.get('name') as string, available: available.data().count, total: total.data().count };
      }),
    );
    return { branches: rows.filter((r) => r.total > 0) };
  },
  { open: 'Any signed-in user: only counts of copies per branch, which members need to decide where to borrow.' },
);

/**
 * Where each title in a list of search results is held: in-stock and
 * available counts per active branch, for every book at once (one read per
 * copy, grouped here). Same visibility as `copies-availability`: counts only.
 */
export const availabilityMany = query(
  'copies-availabilityMany',
  z.strictObject({ orgId: id, bookIds: z.array(id).min(1).max(60) }),
  async ({ input }) => {
    const bookIds = [...new Set(input.bookIds)];
    const branchSnap = await db.collection(`orgs/${input.orgId}/branches`).where('status', '==', 'ACTIVE').get();
    const names = new Map(branchSnap.docs.map((b) => [b.id, b.get('name') as string]));
    const inStock = new Set<string>(IN_STOCK);
    const tally = new Map<string, Map<string, { available: number; total: number }>>(bookIds.map((b) => [b, new Map()]));
    const chunks = Array.from({ length: Math.ceil(bookIds.length / 30) }, (_, i) => bookIds.slice(i * 30, i * 30 + 30));
    const snaps = await Promise.all(chunks.map((ids) => db.collection(`orgs/${input.orgId}/copies`).where('bookId', 'in', ids).select('bookId', 'currentBranchId', 'status').get()));
    for (const d of snaps.flatMap((s) => s.docs)) {
      const branchId = d.get('currentBranchId') as string;
      const status = d.get('status') as string;
      if (!inStock.has(status) || !names.has(branchId)) continue;
      const perBranch = tally.get(d.get('bookId') as string)!;
      const t = perBranch.get(branchId) ?? { available: 0, total: 0 };
      t.total += 1;
      if (status === 'AVAILABLE') t.available += 1;
      perBranch.set(branchId, t);
    }
    const books: Record<string, { branchId: string; branchName: string; available: number; total: number }[]> = {};
    for (const [bookId, perBranch] of tally) {
      books[bookId] = [...perBranch]
        .map(([branchId, t]) => ({ branchId, branchName: names.get(branchId)!, ...t }))
        .sort((a, b) => b.available - a.available || a.branchName.localeCompare(b.branchName));
    }
    return { books };
  },
  { open: 'Any signed-in user: only counts of copies per branch, the same as copies-availability.' },
);

/**
 * Finds a copy anywhere in the organization by barcode or code, for staff who
 * can only open copies at their own branches: says which title it is, its
 * status and which branch holds it, without exposing the rest of the record.
 */
export const locate = query('copies-locate', z.strictObject({ orgId: id, code: z.string().trim().toUpperCase().min(1).max(40) }), async ({ actor, input }) => {
  await actor.require('books.view', input.orgId);
  const copies = db.collection(`orgs/${input.orgId}/copies`);
  let snap: FirebaseFirestore.DocumentSnapshot | null = null;
  // Barcodes are letters, digits and dashes (see `barcode` above); anything else can't be in the index.
  if (/^[A-Z0-9-]+$/.test(input.code)) {
    const indexed = await db.doc(`orgs/${input.orgId}/barcodes/${input.code}`).get();
    if (indexed.exists) snap = await copies.doc(indexed.get('copyId') as string).get();
  }
  if (!snap?.exists) {
    const byCode = await copies.where('code', '==', input.code).limit(1).get();
    snap = byCode.docs[0] ?? null;
  }
  if (!snap?.exists) throw errors.notFound('Copy');
  const c = snap.data()!;
  // Names shown at the desk, on every scan: a copy from the last few seconds will do (core/readCache.ts).
  const branchName = async (branchId: string) => ((await cachedDoc(db.doc(`orgs/${input.orgId}/branches/${branchId}`))).get('name') as string | undefined) ?? branchId;
  const [currentBranchName, owningBranchName, canOpen] = await Promise.all([
    branchName(c.currentBranchId),
    branchName(c.owningBranchId),
    actor.can('books.view', input.orgId, c.currentBranchId).then(async (here) => here || actor.can('books.view', input.orgId, c.owningBranchId)),
  ]);
  return {
    copyId: snap.id,
    code: c.code as string,
    bookId: c.bookId as string,
    bookTitle: c.bookTitle as string,
    status: c.status as string,
    currentBranchId: c.currentBranchId as string,
    currentBranchName,
    owningBranchName,
    canOpen,
  };
});

export { copyRef };
