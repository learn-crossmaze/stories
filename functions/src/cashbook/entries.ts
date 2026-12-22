// The day's cash book (docs/CASHBOOK.md §3): what a branch holds and a day's entries; other cash in and out with a
// reason; corrections. Entries are never changed or removed: a mistake is put right with a correction, a new entry
// on the open day that names the one it corrects.
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { id, reason } from '../core/schemas.js';
import { heldOf } from './held.js';
import { cashSettingsOf, cashSettingsRef } from './settings.js';
import { amount, type BookKind, bookStateOf, cashBookRef, closeRef, day, dayRef, doerOf, entriesCol, entryDayFor, entryView, openBook, readActiveBranch, todayIST } from './model.js';

/** Entries one day's page shows at most (a branch takes far fewer). */
const DAY_LIMIT = 1000;

/** A day's figures as stored (cashDays): what each book opened with, and what came in and went out. */
export function dayFiguresOf(snap: DocumentSnapshot | undefined) {
  const n = (k: string) => (snap?.exists ? ((snap.get(k) as number | undefined) ?? 0) : 0);
  const open = snap?.exists ? (snap.get('open') as { drawerMinor: number; pettyMinor: number } | undefined) : undefined;
  return {
    open: open ?? null,
    drawerInMinor: n('drawerInMinor'),
    drawerOutMinor: n('drawerOutMinor'),
    pettyInMinor: n('pettyInMinor'),
    pettyOutMinor: n('pettyOutMinor'),
    entryCount: n('entryCount'),
    kinds: (snap?.exists ? (snap.get('kinds') as Record<string, { inMinor?: number; outMinor?: number; count?: number }> | undefined) : undefined) ?? {},
  };
}

/** A close as the console shows it. */
export function closeView(snap: DocumentSnapshot) {
  return {
    day: snap.get('day') as string,
    expectedMinor: snap.get('expectedMinor') as number,
    countedMinor: snap.get('countedMinor') as number,
    differenceMinor: snap.get('differenceMinor') as number,
    pettyMinor: snap.get('pettyMinor') as number,
    denominations: (snap.get('denominations') as Record<string, number> | null | undefined) ?? null,
    note: (snap.get('note') as string | undefined) ?? '',
    by: (snap.get('by.name') as string | undefined) ?? '',
    at: (snap.get('at') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
  };
}

/**
 * A branch's cash book on a day (today unless asked): what it holds now, the day's figures, its entries in order and
 * its close, if it was closed. `openDay` is where new entries go (tomorrow once today is closed).
 */
export const book = query('cash-book', z.strictObject({ orgId: id, branchId: id, day: day.optional() }), async ({ actor, input }) => {
  await actor.require('cash.view', input.orgId, input.branchId);
  const today = todayIST();
  const d = input.day ?? today;
  const [bookSnap, daySnap, closeSnap, entries, settingsSnap] = await Promise.all([
    cashBookRef(input.orgId, input.branchId).get(),
    dayRef(input.orgId, input.branchId, d).get(),
    closeRef(input.orgId, input.branchId, d).get(),
    entriesCol(input.orgId).where('branchId', '==', input.branchId).where('day', '==', d).orderBy('number').limit(DAY_LIMIT).get(),
    cashSettingsRef(input.orgId).get(),
  ]);
  const settings = cashSettingsOf(settingsSnap);
  const state = bookStateOf(bookSnap);
  const figures = dayFiguresOf(daySnap);
  // A day with nothing entered yet, from the last day with figures on: it opens with what the book holds now.
  if (!figures.open && (!state.lastDay || d > state.lastDay)) figures.open = { drawerMinor: state.drawerMinor, pettyMinor: state.pettyMinor };
  return {
    today,
    day: d,
    openDay: entryDayFor(state.closedThrough, today),
    book: state,
    figures,
    close: closeSnap.exists ? closeView(closeSnap) : null,
    entries: entries.docs.map(entryView),
    // Whether the branch should hand its cash over (held.ts), and the limits it is held to.
    held: heldOf(state, settings, today),
    limits: { holdDays: settings.holdDays, holdLimitMinor: settings.holdLimitMinor },
  };
});

/** Cash in or out of the drawer that no payment recorded (change brought from the bank, a small purchase), with a reason. */
export const record = command('cash-record', z.strictObject({ orgId: id, branchId: id, direction: z.enum(['IN', 'OUT']), amountMinor: amount, reason }), async ({ actor, input, requestId }, tx) => {
  await actor.require('cash.manage', input.orgId, input.branchId, tx);
  await readActiveBranch(tx, input.orgId, input.branchId);
  const book = await openBook(tx, input.orgId, input.branchId);
  const [posted] = book.post(
    [{ book: 'DRAWER', kind: input.direction === 'IN' ? 'OTHER_IN' : 'OTHER_OUT', direction: input.direction, amountMinor: input.amountMinor, note: input.reason }],
    doerOf(actor),
  );
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'cash.record',
    entityType: 'cashEntry',
    entityId: posted.entryId,
    branchId: input.branchId,
    reason: input.reason,
    after: { direction: input.direction, amountMinor: input.amountMinor, number: posted.number, day: posted.day },
  });
  return { entryId: posted.entryId, number: posted.number, day: posted.day, drawerMinor: book.state.drawerMinor };
});

/**
 * Puts an entry right with a new one in the same book, on the open day: money in or out, with a reason, naming the
 * entry it corrects. The entry itself never changes, whether its day is closed or not.
 */
export const correct = command('cash-correct', z.strictObject({ orgId: id, entryId: id, direction: z.enum(['IN', 'OUT']), amountMinor: amount, reason }), async ({ actor, input, requestId }, tx) => {
  const original = await tx.get(entriesCol(input.orgId).doc(input.entryId));
  if (!original.exists) throw errors.notFound('Cash book entry');
  const branchId = original.get('branchId') as string;
  await actor.require('cash.manage', input.orgId, branchId, tx);
  await readActiveBranch(tx, input.orgId, branchId);
  const book = await openBook(tx, input.orgId, branchId);
  const which = original.get('book') as BookKind;
  const [posted] = book.post(
    [
      {
        book: which,
        kind: 'CORRECTION',
        direction: input.direction,
        amountMinor: input.amountMinor,
        note: input.reason,
        links: { corrects: { entryId: original.id, number: original.get('number') as number, day: original.get('day') as string } },
      },
    ],
    doerOf(actor),
  );
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'cash.correct',
    entityType: 'cashEntry',
    entityId: posted.entryId,
    branchId,
    reason: input.reason,
    after: { corrects: original.id, book: which, direction: input.direction, amountMinor: input.amountMinor, number: posted.number, day: posted.day },
  });
  return { entryId: posted.entryId, number: posted.number, day: posted.day };
});
