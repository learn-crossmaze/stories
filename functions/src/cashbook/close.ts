// Closing the day (docs/CASHBOOK.md §6): the cash in the drawer is counted (by notes and coins, if staff wish) and
// compared with the book. A difference is entered on that day, with a note, so the book holds what was counted, and
// those who receive cash for the organization are told. Once closed, nothing more is entered on that day or before
// it: cash taken after the close counts towards the next day, and a mistake is corrected with a new entry.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { holdersInOrg, LINKS, notifyNew } from '../core/notify.js';
import { id } from '../core/schemas.js';
import { closeView } from './entries.js';
import { closeRef, closesCol, day, type Denomination, DENOMINATIONS, doerOf, type NewEntry, openBook, paiseOfDenomination, readActiveBranch, rupees } from './model.js';

const denominations = z.partialRecord(z.enum(DENOMINATIONS), z.number().int().min(0).max(100_000)).nullable().default(null);

/** The paise a count of notes and coins adds up to. */
export const countOf = (d: Partial<Record<Denomination, number>>) => DENOMINATIONS.reduce((sum, value) => sum + paiseOfDenomination(value) * (d[value] ?? 0), 0);

interface Closed {
  branchId: string;
  day: string;
  differenceMinor: number;
}

/** Tells those who receive cash for the organization when a close found a difference (once per close). */
async function tellDifference(r: Closed, ctx: AfterContext<{ orgId: string }>) {
  if (!r.differenceMinor) return;
  const holders = await holdersInOrg(ctx.orgId, 'cash.manage');
  await notifyNew(
    holders.map((uid) => ({
      uid,
      notice: {
        orgId: ctx.orgId,
        kind: 'cash.difference' as const,
        title: `Cash count on ${r.day}: ${rupees(Math.abs(r.differenceMinor))} ${r.differenceMinor < 0 ? 'short' : 'over'}`,
        body: 'The day was closed with a count that differs from what the branch’s cash entries say.',
        link: `${LINKS.cash}?branch=${encodeURIComponent(r.branchId)}&day=${r.day}`,
        key: ctx.requestId,
        branchId: r.branchId,
      },
    })),
    ctx.uid,
  );
}

/**
 * Closes a day (today unless an earlier open day is named): the drawer's count against the book, a difference entered
 * on that day with a note. A day can't be closed twice, nor before the last day closed or the last day with entries.
 */
export const closeDay = command(
  'cash-closeDay',
  z
    .strictObject({
      orgId: id,
      branchId: id,
      day: day.optional(),
      countedMinor: z.number().int('must be in paise').min(0).max(1_000_000_000),
      denominations,
      note: z.string().trim().max(300).default(''),
    })
    .refine((c) => !c.denominations || countOf(c.denominations) === c.countedMinor, { message: 'The notes and coins counted add up to a different amount.', path: ['denominations'] }),
  async ({ actor, input, requestId }, tx): Promise<Closed> => {
    await actor.require('cash.manage', input.orgId, input.branchId, tx);
    await readActiveBranch(tx, input.orgId, input.branchId);
    const book = await openBook(tx, input.orgId, input.branchId);
    const d = input.day ?? book.today;
    const { closedThrough, lastDay } = book.state;
    if (d > book.today) throw errors.invalid("A day can't be closed before it has started.", 'day');
    if (closedThrough && d <= closedThrough) throw errors.conflict('DAY_CLOSED', `The branch’s cash is closed up to ${closedThrough}.`);
    if (lastDay && d < lastDay) throw errors.conflict('LATER_ENTRIES', `The branch has cash entries up to ${lastDay}, so close ${lastDay} instead.`);
    const expectedMinor = book.state.drawerMinor;
    const differenceMinor = input.countedMinor - expectedMinor;
    if (differenceMinor !== 0 && input.note.length < 3) throw errors.invalid('The count differs from what the branch’s cash entries say: say what you found.', 'note');
    const by = doerOf(actor);
    const entries: NewEntry[] = differenceMinor
      ? [
          {
            book: 'DRAWER',
            kind: 'DIFFERENCE',
            direction: differenceMinor > 0 ? 'IN' : 'OUT',
            amountMinor: Math.abs(differenceMinor),
            note: `Counted at the close: ${input.note}`,
            mayGoShort: true,
          },
        ]
      : [];
    const close = {
      branchId: input.branchId,
      day: d,
      month: d.slice(0, 7),
      expectedMinor,
      countedMinor: input.countedMinor,
      differenceMinor,
      flagged: differenceMinor !== 0,
      pettyMinor: book.state.pettyMinor,
      inTransitMinor: book.state.inTransitMinor,
      denominations: input.denominations,
      note: input.note,
      by,
    };
    book.post(entries, by, {
      day: d,
      book: { closedThrough: d, lastClose: { day: d, countedMinor: input.countedMinor, differenceMinor } },
      dayFields: { close: { countedMinor: input.countedMinor, expectedMinor, differenceMinor, by: by.name } },
    });
    tx.create(closeRef(input.orgId, input.branchId, d), { ...close, at: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.close',
      entityType: 'cashBook',
      entityId: input.branchId,
      branchId: input.branchId,
      reason: input.note || null,
      before: { closedThrough, drawerMinor: expectedMinor },
      after: { closedThrough: d, countedMinor: input.countedMinor, differenceMinor },
    });
    return { branchId: input.branchId, day: d, differenceMinor };
  },
  tellDifference,
);

/** A branch's closes, latest first (a page of about two months). */
export const closes = query('cash-closes', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('cash.view', input.orgId, input.branchId);
  const snap = await closesCol(input.orgId).where('branchId', '==', input.branchId).orderBy('day', 'desc').limit(62).get();
  return { closes: snap.docs.map(closeView) };
});
