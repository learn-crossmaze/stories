// What the Staff petty cash page reads (docs/STAFF_CASH.md §4): your own petty cash, the people of a branch with what
// they hold, a person's entries, a branch's month of spends, requests, and the month's report.
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { coversBranch, type Membership } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { entriesCol, entryView, holdsAt, month, nameOf, purseOf, pursesCol, purseRef, requestsCol, requestView, topupsCol, topupView } from './model.js';

const at = (d: { createdAt: string | null }) => d.createdAt ?? '';
const newestFirst = <T extends { createdAt: string | null }>(list: T[]) => list.sort((a, b) => at(b).localeCompare(at(a)));

/** The branches an organization has open, by id, with their names. */
async function openBranches(orgId: string) {
  const snap = await db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').select('name').get();
  return snap.docs.map((b) => ({ branchId: b.id, name: (b.get('name') as string | undefined) ?? b.id })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Your own petty cash: what you hold, cash given to you to confirm, your entries and requests, and the branches you
 * can spend for. Anyone in the organization (someone who held it before still sees what they hold).
 */
export const mine = query('staffcash-mine', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.requireMember(input.orgId);
  const uid = actor.uid;
  const [purse, waiting, entries, requests, { perms, branchIds }, branches] = await Promise.all([
    purseRef(input.orgId, uid).get(),
    topupsCol(input.orgId).where('holderUid', '==', uid).where('status', '==', 'SENT').limit(50).get(),
    entriesCol(input.orgId).where('holderUid', '==', uid).orderBy('at', 'desc').limit(100).get(),
    requestsCol(input.orgId).where('holderUid', '==', uid).orderBy('createdAt', 'desc').limit(30).get(),
    actor.permissions(input.orgId),
    openBranches(input.orgId),
  ]);
  const state = purseOf(purse);
  return {
    balanceMinor: state.balanceMinor,
    waitingMinor: state.waitingMinor,
    holds: perms.has('staffcash.hold'),
    branches: perms.has('staffcash.hold') ? branches.filter((b) => coversBranch(branchIds, b.branchId)) : [],
    waiting: newestFirst(waiting.docs.map(topupView)),
    entries: entries.docs.map(entryView),
    requests: requests.docs.map(requestView),
  };
});

/**
 * The people of a branch with staff petty cash: those who hold it there now, and anyone whose cash was given or spent
 * there (someone who left keeps showing until what they hold is given back); with the cash given and not yet
 * confirmed, and the requests waiting.
 */
export const people = query('staffcash-people', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('staffcash.view', input.orgId, input.branchId);
  const [purses, members, waiting, asked] = await Promise.all([
    pursesCol(input.orgId).where('branchIds', 'array-contains', input.branchId).limit(500).get(),
    db.collectionGroup('memberships').where('orgId', '==', input.orgId).where('status', '==', 'ACTIVE').get(),
    topupsCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'SENT').limit(200).get(),
    requestsCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'REQUESTED').limit(200).get(),
  ]);
  const holders = new Map(
    members.docs
      .map((d) => d.data() as Membership)
      .filter((m) => holdsAt(m, input.branchId))
      .map((m) => [m.uid, nameOf(m)]),
  );
  const rows = new Map<string, { uid: string; name: string; balanceMinor: number; waitingMinor: number; holdsHere: boolean }>();
  for (const p of purses.docs) {
    const s = purseOf(p);
    rows.set(p.id, { uid: p.id, name: holders.get(p.id) ?? s.name ?? '', balanceMinor: s.balanceMinor, waitingMinor: s.waitingMinor, holdsHere: holders.has(p.id) });
  }
  for (const [uid, name] of holders) if (!rows.has(uid)) rows.set(uid, { uid, name, balanceMinor: 0, waitingMinor: 0, holdsHere: true });
  const list = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    people: list,
    totals: { balanceMinor: list.reduce((n, r) => n + r.balanceMinor, 0), waitingMinor: list.reduce((n, r) => n + r.waitingMinor, 0) },
    waiting: newestFirst(waiting.docs.map(topupView)),
    requests: newestFirst(asked.docs.map(requestView)),
  };
});

/**
 * One person's petty cash, seen from a branch: what they hold and their entries at the branches the caller sees.
 * Only for someone who holds it at the branch, or whose cash was given or spent there.
 */
export const person = query('staffcash-person', z.strictObject({ orgId: id, branchId: id, uid: id }), async ({ actor, input }) => {
  await actor.require('staffcash.view', input.orgId, input.branchId);
  const [purse, membership, entries, given, { branchIds }] = await Promise.all([
    purseRef(input.orgId, input.uid).get(),
    db.doc(`users/${input.uid}/memberships/${input.orgId}`).get(),
    entriesCol(input.orgId).where('holderUid', '==', input.uid).orderBy('at', 'desc').limit(300).get(),
    topupsCol(input.orgId).where('holderUid', '==', input.uid).orderBy('createdAt', 'desc').limit(50).get(),
    actor.permissions(input.orgId),
  ]);
  const m = membership.exists ? (membership.data() as Membership) : null;
  const state = purseOf(purse);
  const holdsHere = !!m && holdsAt(m, input.branchId);
  if (!holdsHere && !state.branchIds.includes(input.branchId)) throw errors.notFound('Petty cash of this person');
  const seen = (b: string) => coversBranch(branchIds, b);
  return {
    uid: input.uid,
    name: m && m.status === 'ACTIVE' ? nameOf(m) : (state.name ?? ''),
    holdsHere,
    balanceMinor: state.balanceMinor,
    waitingMinor: state.waitingMinor,
    entries: entries.docs.map(entryView).filter((e) => seen(e.branchId)),
    given: given.docs.map(topupView).filter((t) => seen(t.branchId)),
  };
});

/** A branch's staff petty cash entries in a month (spends, reversals, cash given and given back), oldest first. */
export const spends = query('staffcash-spends', z.strictObject({ orgId: id, branchId: id, month }), async ({ actor, input }) => {
  await actor.require('staffcash.view', input.orgId, input.branchId);
  const snap = await entriesCol(input.orgId).where('branchId', '==', input.branchId).where('month', '==', input.month).orderBy('at').limit(1000).get();
  const entries = snap.docs.map(entryView);
  const sum = (kind: string) => entries.filter((e) => e.kind === kind).reduce((n, e) => n + e.amountMinor, 0);
  return {
    month: input.month,
    entries,
    totals: { givenMinor: sum('GIVEN'), spentMinor: sum('SPENT'), reversedMinor: sum('REVERSAL'), returnedMinor: sum('RETURNED') },
    truncated: snap.size === 1000,
  };
});

/** A branch's requests for petty cash, newest first. */
export const requests = query('staffcash-requests', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('staffcash.view', input.orgId, input.branchId);
  const snap = await requestsCol(input.orgId).where('branchId', '==', input.branchId).orderBy('createdAt', 'desc').limit(100).get();
  return { requests: snap.docs.map(requestView) };
});

type MonthFigures = Partial<Record<'givenMinor' | 'spentMinor' | 'reversedMinor' | 'returnedMinor', number>>;

/**
 * The month's report: for each person whose petty cash was given or spent at a branch the caller sees, what was given,
 * spent (less reversals) and given back at those branches, and what they hold now; and what was spent for each branch.
 */
export const report = query('staffcash-report', z.strictObject({ orgId: id, month }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('staffcash.view')) throw errors.forbidden();
  const [purses, branches] = await Promise.all([pursesCol(input.orgId).limit(2000).get(), openBranches(input.orgId)]);
  const seen = (b: string) => coversBranch(branchIds, b);
  const byBranch = new Map<string, number>();
  const rows = purses.docs
    .filter((p) => purseOf(p).branchIds.some(seen))
    .map((p) => {
      const s = purseOf(p);
      const figs = Object.entries(((p.get('months') as Record<string, { b?: Record<string, MonthFigures> }> | undefined) ?? {})[input.month]?.b ?? {}).filter(([b]) => seen(b));
      const sum = (k: keyof MonthFigures) => figs.reduce((n, [, f]) => n + (f[k] ?? 0), 0);
      const spentByBranch: Record<string, number> = {};
      for (const [b, f] of figs) {
        const net = (f.spentMinor ?? 0) - (f.reversedMinor ?? 0);
        if (!net) continue;
        spentByBranch[b] = net;
        byBranch.set(b, (byBranch.get(b) ?? 0) + net);
      }
      return {
        uid: p.id,
        name: s.name ?? '',
        givenMinor: sum('givenMinor'),
        spentMinor: sum('spentMinor') - sum('reversedMinor'),
        returnedMinor: sum('returnedMinor'),
        balanceMinor: s.balanceMinor,
        waitingMinor: s.waitingMinor,
        spentByBranch,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const names = new Map(branches.map((b) => [b.branchId, b.name]));
  return {
    month: input.month,
    people: rows,
    branches: [...byBranch.entries()].map(([branchId, spentMinor]) => ({ branchId, name: names.get(branchId) ?? branchId, spentMinor })).sort((a, b) => a.name.localeCompare(b.name)),
    totals: {
      givenMinor: rows.reduce((n, r) => n + r.givenMinor, 0),
      spentMinor: rows.reduce((n, r) => n + r.spentMinor, 0),
      returnedMinor: rows.reduce((n, r) => n + r.returnedMinor, 0),
      balanceMinor: rows.reduce((n, r) => n + r.balanceMinor, 0),
    },
  };
});
