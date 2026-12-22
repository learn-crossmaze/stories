// Cash reports (docs/CASHBOOK.md §7): the cash in hand at every branch the caller sees, and a branch's month day by
// day (what each book opened with, what came in and went out by kind, what it closed with and what was counted).
// Built from the books and the days' figures, a few documents whatever the number of entries; the console exports both.
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { dayFiguresOf } from './entries.js';
import { heldOf } from './held.js';
import { bookStateOf, cashBookRef, cashBooksCol, dayRef, month, todayIST } from './model.js';
import { cashSettingsOf, cashSettingsRef } from './settings.js';

/** The days of a month (YYYY-MM-DD). */
export function daysOf(m: string): string[] {
  const [y, mo] = m.split('-').map(Number);
  const count = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`);
}

/** One day of the month report. */
export function dayRow(snap: DocumentSnapshot) {
  const f = dayFiguresOf(snap);
  const open = f.open ?? { drawerMinor: 0, pettyMinor: 0 };
  const close = snap.get('close') as { countedMinor: number; expectedMinor: number; differenceMinor: number } | undefined;
  return {
    day: snap.get('day') as string,
    drawer: { openMinor: open.drawerMinor, inMinor: f.drawerInMinor, outMinor: f.drawerOutMinor, closeMinor: open.drawerMinor + f.drawerInMinor - f.drawerOutMinor },
    petty: { openMinor: open.pettyMinor, inMinor: f.pettyInMinor, outMinor: f.pettyOutMinor, closeMinor: open.pettyMinor + f.pettyInMinor - f.pettyOutMinor },
    kinds: f.kinds,
    entryCount: f.entryCount,
    counted: close ? { countedMinor: close.countedMinor, differenceMinor: close.differenceMinor } : null,
  };
}

/** A branch's month, day by day, with the totals by kind and the balances it opened and closed with. */
export const monthReport = query('cash-month', z.strictObject({ orgId: id, branchId: id, month }), async ({ actor, input }) => {
  await actor.require('cash.view', input.orgId, input.branchId);
  const days = daysOf(input.month);
  const [bookSnap, ...daySnaps] = await db.getAll(cashBookRef(input.orgId, input.branchId), ...days.map((d) => dayRef(input.orgId, input.branchId, d)));
  const rows = daySnaps.filter((s) => s.exists).map(dayRow);
  let opening: { drawerMinor: number; pettyMinor: number };
  if (rows.length) opening = { drawerMinor: rows[0].drawer.openMinor, pettyMinor: rows[0].petty.openMinor };
  else {
    // Nothing happened that month: it held what the next day with figures opened with, or what the book holds now.
    const book = bookStateOf(bookSnap);
    const later =
      book.lastDay && book.lastDay > days[days.length - 1]
        ? await db
            .collection(`orgs/${input.orgId}/cashDays`)
            .where('branchId', '==', input.branchId)
            .where('day', '>', days[days.length - 1])
            .orderBy('day')
            .limit(1)
            .get()
        : null;
    const next = later?.docs[0] ? dayFiguresOf(later.docs[0]).open : null;
    opening = next ?? (book.lastDay && book.lastDay < days[0] ? { drawerMinor: book.drawerMinor, pettyMinor: book.pettyMinor } : { drawerMinor: 0, pettyMinor: 0 });
  }
  const last = rows[rows.length - 1];
  const kinds: Record<string, { inMinor: number; outMinor: number; count: number }> = {};
  for (const r of rows) {
    for (const [kind, v] of Object.entries(r.kinds)) {
      const k = (kinds[kind] ??= { inMinor: 0, outMinor: 0, count: 0 });
      k.inMinor += v.inMinor ?? 0;
      k.outMinor += v.outMinor ?? 0;
      k.count += v.count ?? 0;
    }
  }
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
  return {
    month: input.month,
    rows,
    kinds,
    totals: {
      drawer: { openMinor: opening.drawerMinor, inMinor: sum((r) => r.drawer.inMinor), outMinor: sum((r) => r.drawer.outMinor), closeMinor: last ? last.drawer.closeMinor : opening.drawerMinor },
      petty: { openMinor: opening.pettyMinor, inMinor: sum((r) => r.petty.inMinor), outMinor: sum((r) => r.petty.outMinor), closeMinor: last ? last.petty.closeMinor : opening.pettyMinor },
      differenceMinor: sum((r) => r.counted?.differenceMinor ?? 0),
      daysClosed: rows.filter((r) => r.counted).length,
    },
  };
});

/** The cash in hand, petty cash and cash in transit at every branch the caller sees the cash book of. */
export const overview = query('cash-overview', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('cash.view')) throw errors.forbidden();
  const [branches, books, settingsSnap] = await Promise.all([
    db.collection(`orgs/${input.orgId}/branches`).where('status', '==', 'ACTIVE').select('name', 'code').get(),
    cashBooksCol(input.orgId).get(),
    cashSettingsRef(input.orgId).get(),
  ]);
  const settings = cashSettingsOf(settingsSnap);
  const today = todayIST();
  const byBranch = new Map(books.docs.map((b) => [b.id, b]));
  const rows = branches.docs
    .filter((b) => coversBranch(branchIds, b.id))
    .map((b) => {
      const snap = byBranch.get(b.id);
      const state = bookStateOf(snap);
      return {
        branchId: b.id,
        name: (b.get('name') as string | undefined) ?? b.id,
        code: (b.get('code') as string | undefined) ?? '',
        ...state,
        lastClose: (snap?.get('lastClose') as { day: string; countedMinor: number; differenceMinor: number } | undefined) ?? null,
        held: heldOf(state, settings, today),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const total = (k: 'drawerMinor' | 'pettyMinor' | 'inTransitMinor') => rows.reduce((n, r) => n + r[k], 0);
  return { today, branches: rows, totals: { drawerMinor: total('drawerMinor'), pettyMinor: total('pettyMinor'), inTransitMinor: total('inTransitMinor') } };
});
