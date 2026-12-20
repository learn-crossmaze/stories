// The morning job of branch checklists (docs/BRANCH_OPS.md §2): a day that ended without a schedule's checklist
// submitted is recorded as missed, and those who set the branch's checklists are told, once a day.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { checklistRunMachine } from '../machines/branchOps.js';
import { dueOn, type Run, runIdOf, runsCol, type Schedule, schedulesCol, type Template, templatesCol } from './model.js';

/** How far back a day is still recorded as missed (a job that did not run for a while catches up this far). */
const LOOKBACK_DAYS = 7;
const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** What recording a day as missed needs of its schedule (or of the run already started). */
type Due = Pick<Schedule, 'branchId' | 'checklistId' | 'dueBy'>;

/** Records one schedule's day as missed unless it was submitted; resolves to whether it was newly missed. */
async function markMissed(orgId: string, scheduleId: string, s: Due, day: string): Promise<{ name: string } | null> {
  return db.runTransaction(async (tx) => {
    const ref = runsCol(orgId).doc(runIdOf(scheduleId, day));
    const [snap, template] = await Promise.all([tx.get(ref), tx.get(templatesCol(orgId).doc(s.checklistId))]);
    const run = snap.data() as Run | undefined;
    if (run && run.status !== 'OPEN') return null;
    const t = template.data() as Template | undefined;
    const name = run?.name ?? t?.name ?? 'Checklist';
    if (run) {
      tx.update(ref, { status: checklistRunMachine.assert(run.status, 'MISSED'), missedAt: FieldValue.serverTimestamp() });
    } else {
      tx.create(ref, {
        branchId: s.branchId,
        scheduleId,
        checklistId: s.checklistId,
        name,
        kind: t?.kind ?? 'CUSTOM',
        day,
        dueBy: s.dueBy,
        items: t?.items ?? [],
        photos: {},
        photoCount: 0,
        answers: null,
        status: checklistRunMachine.start('MISSED'),
        late: false,
        startedBy: null,
        submittedBy: null,
        submittedAt: null,
        missedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, { actorUid: 'system' }, orgId, {
      action: 'checklist.missed',
      entityType: 'checklistRun',
      entityId: ref.id,
      branchId: s.branchId,
      before: { status: run?.status ?? null },
      after: { status: 'MISSED', day },
    });
    return { name };
  });
}

/**
 * Marks the missed days of an organization's schedules and tells each branch's managers. Resolves to how many. A day
 * is due by the schedule as it is now (an edit of when it is due moves its `activeFrom` to the day of the edit, so the
 * days before are not judged by the new settings); a run started on an earlier day and never submitted is missed
 * whatever the schedule says now (it may have been paused or changed since).
 */
export async function recordMissed(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const [scheduled, open] = await Promise.all([
    schedulesCol(orgId).where('status', '==', 'ACTIVE').get(),
    runsCol(orgId).where('status', '==', 'OPEN').where('day', '<', today).get(),
  ]);
  const byBranch = new Map<string, Map<string, { scheduleId: string; s: Due; day: string }>>();
  const add = (scheduleId: string, s: Due, day: string) => {
    const list = byBranch.get(s.branchId) ?? new Map<string, { scheduleId: string; s: Due; day: string }>();
    list.set(runIdOf(scheduleId, day), { scheduleId, s, day });
    byBranch.set(s.branchId, list);
  };
  for (const d of scheduled.docs) {
    const s = d.data() as Schedule;
    for (let n = LOOKBACK_DAYS; n >= 1; n--) {
      const day = daysBefore(today, n);
      if (day >= (s.activeFrom ?? today) && dueOn(s, day)) add(d.id, s, day);
    }
  }
  for (const d of open.docs) {
    const r = d.data() as Run;
    add(r.scheduleId, { branchId: r.branchId, checklistId: r.checklistId, dueBy: r.dueBy }, r.day);
  }
  let missed = 0;
  for (const [branchId, list] of byBranch) {
    if (!(await gate(orgId, branchId))) continue;
    const branch = await db.doc(`orgs/${orgId}/branches/${branchId}`).get();
    if (branch.get('status') !== 'ACTIVE') continue;
    const names: string[] = [];
    for (const { scheduleId, s, day } of [...list.values()].sort((a, b) => a.day.localeCompare(b.day))) {
      const done = await markMissed(orgId, scheduleId, s, day);
      if (done) names.push(`${done.name} (${day})`);
    }
    if (!names.length) continue;
    missed += names.length;
    const holders = await holdersAt(orgId, branchId, 'checklists.manage');
    const title = names.length === 1 ? `Checklist missed: ${names[0]}` : `${names.length} checklists missed`;
    await notifyNew(
      holders.map((uid) => ({
        uid,
        notice: { orgId, kind: 'checklist.missed' as const, title, body: names.slice(0, 6).join(', '), link: `${LINKS.checklists}?tab=flagged`, key: `checklists:${branchId}:${today}`, branchId },
      })),
    );
  }
  return missed;
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runChecklistsJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('checklists');
  for (const org of orgs.docs) {
    await recordMissed(org.id, gate, now).catch((e: unknown) => logger.error('checklists job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
