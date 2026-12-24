// The morning job of branch checklists (docs/BRANCH_OPS.md §2, docs/FACILITY.md §8): a day that ended without a
// schedule's checklist sent, and a period whose last day (grace days included) passed without one, are recorded as
// missed and counted in the branch's summary, and those who set the branch's checklists are told, once a day. Those
// who fill a checklist in are told on the morning a week's or longer period falls due and it is not sent yet (D163).
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { controlRef, facilitySettingsOf } from '../core/control.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { coversBranch, holds, type Membership } from '../core/rbac.js';
import { checklistRunMachine } from '../machines/branchOps.js';
import {
  branchCountsFrom,
  countRun,
  dueOn,
  holdsRole,
  isFillable,
  periodRunIdOf,
  type Run,
  runIdOf,
  runsAt,
  runsCol,
  type Schedule,
  schedulesCol,
  sinceAt,
  SUMMARY_DAYS,
  summaryRef,
  type Template,
  templatesCol,
} from './model.js';
import { isDueDay, lastChanceOf, openPeriods, type Period, periodsEndingBetween, plusDays } from './periods.js';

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
    countRun(tx, orgId, { branchId: s.branchId, day, checklistId: s.checklistId }, 'missed', day);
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
        frequency: null,
        periodKey: null,
        periodLabel: null,
        periodStart: null,
        lastDay: day,
        review: t?.review ?? false,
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
 * Records one period of a checklist at a branch as missed unless it was sent, or its run started is still accepted
 * (its own last day, which follows the checklist's grace days, is not past); resolves to its name if newly missed.
 */
async function markPeriodMissed(orgId: string, checklistId: string, branchId: string, p: Period, today: string): Promise<{ name: string } | null> {
  return db.runTransaction(async (tx) => {
    const ref = runsCol(orgId).doc(periodRunIdOf(checklistId, branchId, p.key));
    const [snap, template] = await Promise.all([tx.get(ref), tx.get(templatesCol(orgId).doc(checklistId))]);
    const run = snap.data() as Run | undefined;
    // Sent (or sent and sent back to be corrected): never missed; the first sending counted it.
    if (run && run.status !== 'OPEN') return null;
    if (run?.lastDay && run.lastDay >= today) return null;
    const t = template.data() as Template | undefined;
    // A run started stays the record of its period, whatever became of the checklist since.
    if (!run && !t?.frequency) return null;
    const name = run?.name ?? t!.name;
    const lastDay = run?.lastDay ?? lastChanceOf(p, t!.graceDays ?? 0);
    countRun(tx, orgId, { branchId, day: p.dueOn, checklistId }, 'missed', p.dueOn);
    if (run) {
      tx.update(ref, { status: checklistRunMachine.assert(run.status, 'MISSED'), missedAt: FieldValue.serverTimestamp() });
    } else {
      tx.create(ref, {
        branchId,
        scheduleId: null,
        checklistId,
        name,
        kind: t!.kind,
        day: p.dueOn,
        dueBy: null,
        frequency: t!.frequency,
        periodKey: p.key,
        periodLabel: p.label,
        periodStart: p.start,
        lastDay,
        review: t!.review ?? false,
        items: t!.items,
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
      branchId,
      before: { status: run?.status ?? null },
      after: { status: 'MISSED', period: p.key, lastDay },
    });
    return { name: `${name} (${p.label})` };
  });
}

/** The days of a branch's summary older than Compliance looks back, removed (one read and, when any, one write). */
async function pruneSummary(orgId: string, branchId: string, today: string) {
  const ref = summaryRef(orgId, branchId);
  const days = ((await ref.get()).get('days') as Record<string, unknown> | undefined) ?? {};
  const before = plusDays(today, -SUMMARY_DAYS);
  const old = Object.keys(days).filter((d) => d < before);
  if (old.length) await ref.update(Object.fromEntries(old.map((d) => [`days.${d}`, FieldValue.delete()])));
}

/** Who fills in a checklist at a branch: `checklists.fill` there and, where it names them, one of its roles. */
function fillersOf(members: Membership[], branchId: string, roles: string[]) {
  return members.filter((m) => holds(m, 'checklists.fill') && coversBranch(m.branchIds ?? [], branchId) && (!roles.length || holdsRole(m, roles))).map((m) => m.uid);
}

/**
 * The periods of an organization's checklists that come due by themselves: those whose last day passed (in the last
 * week) without a sending are recorded as missed, and a week's or longer period due today and not sent is told to those
 * who fill it in. Resolves to how many were missed.
 */
export async function recordPeriods(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const [active, started] = await Promise.all([
    templatesCol(orgId).where('status', '==', 'ACTIVE').get(),
    // Runs started and never sent whose last day passed (however long ago: the job may not have run for a while).
    runsCol(orgId).where('status', '==', 'OPEN').where('lastDay', '<', today).get(),
  ]);
  const periodic = active.docs.filter((d) => !!(d.data() as Template).frequency);
  const stale = started.docs.map((d) => d.data() as Run).filter((r) => !r.scheduleId && r.periodKey);
  if (!periodic.length && !stale.length) return 0;
  const [branches, control, memberSnap] = await Promise.all([
    db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').get(),
    controlRef(orgId).get(),
    db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get(),
  ]);
  const members = memberSnap.docs.map((d) => d.data() as Membership);
  const summaries = branches.empty ? [] : await db.getAll(...branches.docs.map((b) => summaryRef(orgId, b.id)));
  let missed = 0;
  for (const [i, b] of branches.docs.entries()) {
    if (!(await gate(orgId, b.id))) continue;
    // Periods due before the branch opened, was brought back or had Branch checklists switched on never count.
    const branchFrom = branchCountsFrom(b, summaries[i] ?? null);
    const openDays = facilitySettingsOf(control, b.id).openDays;
    const names: string[] = [];
    for (const r of stale.filter((x) => x.branchId === b.id)) {
      const p: Period = { key: r.periodKey!, start: r.periodStart ?? r.day, end: r.day, dueOn: r.day, label: r.periodLabel ?? r.day };
      const done = await markPeriodMissed(orgId, r.checklistId, b.id, p, today);
      if (done) names.push(done.name);
    }
    for (const d of periodic) {
      const t = d.data() as Template;
      if (!runsAt(t, b.id) || !t.frequency) continue;
      const grace = t.graceDays ?? 0;
      const since = sinceAt(t, b.id, branchFrom, today);
      for (const p of periodsEndingBetween(t.frequency, plusDays(today, -LOOKBACK_DAYS), plusDays(today, -1), grace, openDays)) {
        if (p.dueOn < since) continue;
        const done = await markPeriodMissed(orgId, d.id, b.id, p, today);
        if (done) names.push(done.name);
      }
      // Due today and not sent: those who fill it in hear of it once (daily checklists are on the Checklists tab).
      if (t.frequency === 'DAILY') continue;
      const due = openPeriods(t.frequency, today, grace, openDays, since).find((p) => p.dueOn === today && isDueDay(t.frequency!, p, openDays));
      if (!due) continue;
      const runId = periodRunIdOf(d.id, b.id, due.key);
      const run = await runsCol(orgId).doc(runId).get();
      if (run.exists && !isFillable(run.get('status') as Run['status'])) continue;
      await notifyNew(
        fillersOf(members, b.id, t.fillRoles ?? []).map((uid) => ({
          uid,
          notice: {
            orgId,
            kind: 'checklist.due' as const,
            title: `Checklist due today: ${t.name}`,
            body: `${due.label}${grace ? ` · accepted late for ${grace} more days` : ''}`,
            link: LINKS.checklists,
            key: `checklistDue:${runId}`,
            branchId: b.id,
          },
        })),
      );
    }
    if (names.length) {
      missed += names.length;
      const holders = await holdersAt(orgId, b.id, 'checklists.manage');
      await notifyNew(
        holders.map((uid) => ({
          uid,
          notice: {
            orgId,
            kind: 'checklist.missed' as const,
            title: names.length === 1 ? `Checklist missed: ${names[0]}` : `${names.length} checklists missed`,
            body: names.slice(0, 6).join(', '),
            link: LINKS.facilityCompliance,
            key: `checklistPeriods:${b.id}:${today}`,
            branchId: b.id,
          },
        })),
      );
    }
  }
  return missed;
}

/**
 * Marks the missed days of an organization's schedules and tells each branch's managers. Resolves to how many. A day
 * is due by the schedule as it is now (an edit of when it is due moves its `activeFrom` to the day of the edit, so the
 * days before are not judged by the new settings); a run started on an earlier day and never submitted is missed
 * whatever the schedule says now (it may have been paused or changed since).
 */
export async function recordMissed(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const [scheduled, open] = await Promise.all([schedulesCol(orgId).where('status', '==', 'ACTIVE').get(), runsCol(orgId).where('status', '==', 'OPEN').where('day', '<', today).get()]);
  type Entry = { scheduleId: string; s: Due; day: string; started: boolean };
  const byBranch = new Map<string, Map<string, Entry>>();
  const add = (scheduleId: string, s: Due, day: string, started: boolean) => {
    const list = byBranch.get(s.branchId) ?? new Map<string, Entry>();
    const key = runIdOf(scheduleId, day);
    list.set(key, { scheduleId, s, day, started: started || !!list.get(key)?.started });
    byBranch.set(s.branchId, list);
  };
  for (const d of scheduled.docs) {
    const s = d.data() as Schedule;
    for (let n = LOOKBACK_DAYS; n >= 1; n--) {
      const day = daysBefore(today, n);
      if (day >= (s.activeFrom ?? today) && dueOn(s, day)) add(d.id, s, day, false);
    }
  }
  for (const d of open.docs) {
    const r = d.data() as Run;
    // A period's run is settled by recordPeriods once its last day (grace days included) has passed.
    if (r.scheduleId) add(r.scheduleId, { branchId: r.branchId, checklistId: r.checklistId, dueBy: r.dueBy ?? '23:59' }, r.day, true);
  }
  let missed = 0;
  for (const [branchId, list] of byBranch) {
    if (!(await gate(orgId, branchId))) continue;
    const [branch, summary] = await db.getAll(db.doc(`orgs/${orgId}/branches/${branchId}`), summaryRef(orgId, branchId));
    if (branch.get('status') !== 'ACTIVE') continue;
    // A day before the branch opened, was brought back or had Branch checklists switched on is not missed, unless
    // its run was started (then it could be filled in).
    const branchFrom = branchCountsFrom(branch, summary);
    const names: string[] = [];
    const due = [...list.values()].filter((e) => e.started || !branchFrom || e.day >= branchFrom);
    for (const { scheduleId, s, day } of due.sort((a, b) => a.day.localeCompare(b.day))) {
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
        notice: { orgId, kind: 'checklist.missed' as const, title, body: names.slice(0, 6).join(', '), link: LINKS.facilityCompliance, key: `checklists:${branchId}:${today}`, branchId },
      })),
    );
  }
  return missed;
}

/**
 * Notes on each open branch where Branch checklists are switched off that they were off today (`lastOffDay` on its
 * summary): when they are switched on again, nothing due until then is asked for or missed there (D163).
 */
export async function noteSwitchedOff(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const branches = await db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').select().get();
  let off = 0;
  for (const b of branches.docs) {
    if (await gate(orgId, b.id)) continue;
    await summaryRef(orgId, b.id).set({ branchId: b.id, lastOffDay: today }, { merge: true });
    off++;
  }
  return off;
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runChecklistsJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('checklists');
  const today = todayIST(now);
  for (const org of orgs.docs) {
    const failed = (e: unknown) => logger.error('checklists job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) });
    await noteSwitchedOff(org.id, gate, now).catch(failed);
    await recordMissed(org.id, gate, now).catch(failed);
    await recordPeriods(org.id, gate, now).catch(failed);
    const branches = await db.collection(`orgs/${org.id}/checklistSummary`).select().get();
    for (const b of branches.docs) await pruneSummary(org.id, b.id, today).catch(failed);
  }
}
