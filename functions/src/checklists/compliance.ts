// Facility → Compliance (docs/FACILITY.md §9, D163), as LITMUS's: for each branch, over the last 30, 60 or 90 days, the
// share of checklists sent on time of those due and decided (sent, or past their last day), with the late and missed
// ones, and the facility tasks closed as not attested. Every figure is read from the branches' summary documents
// (`checklistSummary`, kept by the actions and the morning job; `upkeepSummary`, kept by the facility tasks'), never
// from a scan of the runs or tasks.
import { z } from 'zod';

import { todayIST } from '../cashbook/model.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { cachedModules, refusalAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { summaryRef as taskSummaryRef } from '../upkeep/model.js';
import { summaryRef, templatesCol } from './model.js';
import { plusDays } from './periods.js';

const windowField = z.union([z.literal(30), z.literal(60), z.literal(90)]).default(30);

interface Tally {
  onTime: number;
  late: number;
  missed: number;
}
type DayCounts = Partial<Tally> & { by?: Record<string, Partial<Tally>> };

const zero = (): Tally => ({ onTime: 0, late: 0, missed: 0 });
const add = (t: Tally, c: Partial<Tally> | undefined) => {
  t.onTime += c?.onTime ?? 0;
  t.late += c?.late ?? 0;
  t.missed += c?.missed ?? 0;
};
/** The share sent on time of those decided, as a whole percent (null: nothing was due). */
export const scoreOf = (t: Tally) => {
  const all = t.onTime + t.late + t.missed;
  return all ? Math.round((t.onTime * 100) / all) : null;
};

/** The days of a window ending today: from its first day. */
export const fromOf = (today: string, days: number) => plusDays(today, -(days - 1));

/** Who sees a branch's compliance: those who set its checklists or run its facility tasks. */
async function seesCompliance(actor: Actor, orgId: string, branchId: string) {
  return (await actor.can('checklists.manage', orgId, branchId)) || (await actor.can('upkeep.manage', orgId, branchId));
}

/** A branch's checklists (all, and by checklist) and tasks not attested over a window, from its two summary documents. */
export function tallyOf(checklistDoc: FirebaseFirestore.DocumentSnapshot, taskDoc: FirebaseFirestore.DocumentSnapshot, from: string, to: string) {
  const total = zero();
  const by = new Map<string, Tally>();
  const days = (checklistDoc.get('days') as Record<string, DayCounts> | undefined) ?? {};
  for (const [day, c] of Object.entries(days)) {
    if (day < from || day > to) continue;
    add(total, c);
    for (const [checklistId, t] of Object.entries(c.by ?? {})) {
      const one = by.get(checklistId) ?? zero();
      add(one, t);
      by.set(checklistId, one);
    }
  }
  const unattestedDays = (taskDoc.get('unattestedDays') as Record<string, number> | undefined) ?? {};
  const unattested = Object.entries(unattestedDays).reduce((n, [day, c]) => (day >= from && day <= to ? n + c : n), 0);
  return { total, by, unattested };
}

/**
 * The per-branch table: every active branch where the caller sees compliance, with its score, on time, late, missed
 * and tasks not attested over the window; which parts apply follows each branch's module switches.
 */
export const compliance = query('checklists-compliance', z.strictObject({ orgId: id, days: windowField }), async ({ actor, input }) => {
  const today = todayIST();
  const from = fromOf(today, input.days);
  const [branches, cfg] = await Promise.all([db.collection(`orgs/${input.orgId}/branches`).where('status', '==', 'ACTIVE').select('name', 'code').get(), cachedModules(input.orgId)]);
  const mine: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  for (const b of branches.docs) if (await seesCompliance(actor, input.orgId, b.id)) mine.push(b);
  if (!mine.length) throw errors.forbidden();
  const [checklistDocs, taskDocs] = await Promise.all([db.getAll(...mine.map((b) => summaryRef(input.orgId, b.id))), db.getAll(...mine.map((b) => taskSummaryRef(input.orgId, b.id)))]);
  return {
    from,
    to: today,
    days: input.days,
    branches: mine
      .map((b, i) => {
        const { total, unattested } = tallyOf(checklistDocs[i], taskDocs[i], from, today);
        const checklistsOn = !refusalAt(cfg, 'checklists', [b.id]);
        const tasksOn = !refusalAt(cfg, 'upkeep', [b.id]);
        return {
          branchId: b.id,
          name: (b.get('name') as string | undefined) ?? b.id,
          code: (b.get('code') as string | undefined) ?? '',
          checklistsOn,
          tasksOn,
          ...total,
          score: checklistsOn ? scoreOf(total) : null,
          unattested: tasksOn ? unattested : null,
        };
      })
      .sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || (a.name ?? '').localeCompare(b.name ?? '')),
  };
});

/** One branch over the window: its figures, and each checklist's, by name (the checklist's current name). */
export const complianceBranch = query('checklists-complianceBranch', z.strictObject({ orgId: id, branchId: id, days: windowField }), async ({ actor, input }) => {
  if (!(await seesCompliance(actor, input.orgId, input.branchId))) throw errors.forbidden();
  const today = todayIST();
  const from = fromOf(today, input.days);
  const [checklistDoc, taskDoc] = await Promise.all([summaryRef(input.orgId, input.branchId).get(), taskSummaryRef(input.orgId, input.branchId).get()]);
  const { total, by, unattested } = tallyOf(checklistDoc, taskDoc, from, today);
  const ids = [...by.keys()];
  const names = ids.length ? await db.getAll(...ids.map((c) => templatesCol(input.orgId).doc(c))) : [];
  return {
    from,
    to: today,
    days: input.days,
    ...total,
    score: scoreOf(total),
    unattested,
    checklists: ids
      .map((checklistId, i) => {
        const t = by.get(checklistId)!;
        return { checklistId, name: (names[i].get('name') as string | undefined) ?? null, ...t, score: scoreOf(t) };
      })
      .sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || (a.name ?? '').localeCompare(b.name ?? '')),
  };
});
