// "At a glance" overviews of a branch's members, lending and catalogue (docs/INSIGHTS.md): counts only, never a name,
// so each needs only the permission that opens the page it sums up, at the branch it is about.
import { z } from 'zod';

import { query } from '../core/callable.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import {
  copiesAdded,
  copiesByStatus,
  count,
  joined,
  lending,
  membership,
  monthsUpTo,
  onLoan,
  reservations,
  soFar,
  titlesAdded,
} from './figures.js';

/** Months an overview's charts go back, this one included. */
export const MONTHS = 12;
/** Titles in a "most borrowed" list. */
const TOP = 10;
/** The branch's most borrowed copies looked at to find its most borrowed titles (a title's copies add up). */
const TOP_COPIES = 60;

const branchInput = z.strictObject({ orgId: id, branchId: id });

/** The months of a chart, each counted up to now (the current month so far). */
const chartMonths = (now: Date) => monthsUpTo(dateKeyIST(now).slice(0, 7), MONTHS);

/**
 * Members at a branch: where their paid terms stand (the stages the member list filters by) and how many joined
 * each month.
 */
export const members = query('insights-members', branchInput, async ({ actor, input }) => {
  await actor.require('members.view', input.orgId, input.branchId);
  const now = new Date();
  const months = chartMonths(now);
  const [stages, perMonth] = await Promise.all([
    membership(input.orgId, input.branchId, now),
    Promise.all(months.map((m) => joined(input.orgId, input.branchId, soFar(m, now)))),
  ]);
  return { stages, months: months.map((month, i) => ({ month, joined: perMonth[i] })) };
});

/**
 * Lending at a branch: books out now, reservations, issues and returns each month, and its most borrowed titles (from
 * the copies' own loan counts, the busiest copies first) beside the most borrowed across Stories in the last 30 days
 * (the website's shelf of them, `public/showcase`, which the maintenance job keeps up to date).
 */
export const lendingOverview = query('insights-lending', branchInput, async ({ actor, input }) => {
  await actor.require('members.view', input.orgId, input.branchId);
  const now = new Date();
  const months = chartMonths(now);
  const [out, queue, perMonth, busiest, showcase] = await Promise.all([
    onLoan(input.orgId, input.branchId),
    reservations(input.orgId, input.branchId),
    Promise.all(months.map((m) => lending(input.orgId, input.branchId, soFar(m, now)))),
    db
      .collection(`orgs/${input.orgId}/copies`)
      .where('owningBranchId', '==', input.branchId)
      .orderBy('lifetimeLoans', 'desc')
      .limit(TOP_COPIES)
      .select('bookId', 'bookTitle', 'lifetimeLoans')
      .get(),
    db.doc('public/showcase').get(),
  ]);
  const titles = new Map<string, { bookId: string; title: string; loans: number }>();
  for (const c of busiest.docs) {
    const bookId = String(c.get('bookId') ?? '');
    const loans = Number(c.get('lifetimeLoans') ?? 0);
    if (!bookId || loans <= 0) continue;
    const t = titles.get(bookId) ?? { bookId, title: String(c.get('bookTitle') ?? ''), loans: 0 };
    t.loans += loans;
    titles.set(bookId, t);
  }
  const trending = ((showcase.get('trending') as { id: string; title: string; count?: number }[] | undefined) ?? []).slice(0, TOP);
  return {
    onLoan: out,
    waiting: queue.waiting,
    holds: queue.holds,
    months: months.map((month, i) => ({ month, issued: perMonth[i].issued, returned: perMonth[i].returned, exchanges: perMonth[i].exchanges })),
    mostBorrowed: [...titles.values()].sort((a, b) => b.loans - a.loans || a.title.localeCompare(b.title)).slice(0, TOP),
    trending: trending.map((b) => ({ bookId: b.id, title: b.title, loans: b.count ?? 0 })),
  };
});

/**
 * The catalogue and a branch's copies: titles in the shared catalogue and how many were added each month, the
 * branch's copies by status, and how many copies it took into stock each month.
 */
export const catalogue = query('insights-catalogue', branchInput, async ({ actor, input }) => {
  await actor.require('books.view', input.orgId, input.branchId);
  const now = new Date();
  const months = chartMonths(now);
  const [titles, titleMonths, byStatus, copyMonths] = await Promise.all([
    count(db.collection('books').where('status', '==', 'ACTIVE')),
    Promise.all(months.map((m) => titlesAdded(soFar(m, now)))),
    copiesByStatus(input.orgId, input.branchId),
    Promise.all(months.map((m) => copiesAdded(input.orgId, input.branchId, soFar(m, now)))),
  ]);
  return {
    titles,
    copies: Object.values(byStatus).reduce((n, v) => n + v, 0),
    byStatus,
    months: months.map((month, i) => ({ month, titles: titleMonths[i], copies: copyMonths[i] })),
  };
});
