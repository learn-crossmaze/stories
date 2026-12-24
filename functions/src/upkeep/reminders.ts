// The morning job of facility tasks (docs/FACILITY.md §4; D162), at the branches where the module is On: tasks given
// out before 2026-12-24 move from ASSIGNED to OPEN, and those done before then get a last day to attest from that
// morning; tasks done that nobody attested in time are closed as not attested
// and counted against the branch; tasks long overdue are told to those who run facility work for every branch; and
// everyone hears of their own overdue tasks, the branch's managers of all of them, once a day.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { controlRef, facilitySettingsOf } from '../core/control.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, holdersInOrg, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { upkeepTaskMachine } from '../machines/branchOps.js';
import { addDays, countClosing, daysBetween, logActivity, openedDay, ownWorkOf, tasksCol, type UpkeepTask, WORK_STATUSES } from './model.js';

const LIMIT = 200;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
type Gate = (orgId: string, branchId?: string | null) => Promise<boolean>;
const link = (taskId: string) => `${LINKS.upkeep}/${taskId}`;

/** Moves the tasks given out before 2026-12-24 (ASSIGNED) to OPEN, each in its own transaction. Resolves to how many. */
export async function migrateAssigned(orgId: string, branchId: string): Promise<number> {
  const snap = await tasksCol(orgId).where('branchId', '==', branchId).where('status', '==', 'ASSIGNED').limit(LIMIT).get();
  let moved = 0;
  for (const d of snap.docs) {
    moved += await db.runTransaction(async (tx) => {
      const now = await tx.get(d.ref);
      if (now.get('status') !== 'ASSIGNED') return 0;
      const status = upkeepTaskMachine.assert('ASSIGNED', 'OPEN');
      // A task given out had become a task when it was reported (days to close count from then).
      tx.update(d.ref, { status, openedAt: now.get('openedAt') ?? now.get('createdAt') ?? null, updatedAt: FieldValue.serverTimestamp() });
      recordAudit(tx, { actorUid: 'system' }, orgId, { action: 'upkeep.migrate', entityType: 'upkeepTask', entityId: d.id, branchId, before: { status: 'ASSIGNED' }, after: { status } });
      return 1;
    });
  }
  return moved;
}

/**
 * Gives the tasks done before 2026-12-24 (they have no `ownWorkUids`) what a task marked done gets now: the day it was
 * marked done, whose own work it is, and a last day to attest counted from today, not from when it was done (nobody
 * had to attest then, so none is closed for the time before). Each in its own transaction. Resolves to how many.
 */
export async function migrateDone(orgId: string, branchId: string, docs: FirebaseFirestore.QueryDocumentSnapshot[], attestDays: number, today: string): Promise<number> {
  let moved = 0;
  for (const d of docs.filter((x) => x.get('ownWorkUids') === undefined)) {
    moved += await db.runTransaction(async (tx) => {
      const now = await tx.get(d.ref);
      const t = now.data() as UpkeepTask;
      if (t.status !== 'DONE' || t.ownWorkUids !== undefined) return 0;
      const fill = {
        doneOn: t.doneOn ?? (t.done ? todayIST(t.done.at.toDate()) : null),
        attestBy: t.attestBy !== undefined ? t.attestBy : attestDays > 0 ? addDays(today, attestDays) : null,
        ownWorkUids: ownWorkOf(t),
      };
      tx.update(d.ref, { ...fill, updatedAt: FieldValue.serverTimestamp() });
      recordAudit(tx, { actorUid: 'system' }, orgId, {
        action: 'upkeep.migrate',
        entityType: 'upkeepTask',
        entityId: d.id,
        branchId,
        before: { status: t.status, attestBy: null },
        after: { attestBy: fill.attestBy },
      });
      return 1;
    });
  }
  return moved;
}

/**
 * Closes the branch's tasks done that nobody attested by their last day (`attestBy`, fixed when the task was marked
 * done: null, when the attest days were 0 then, is never), counted against those who ran the branch's facility tasks
 * then. Tells them. First gives the tasks done before 2026-12-24 their last day (`migrateDone`). Resolves to how many
 * were closed.
 */
export async function closeUnattested(orgId: string, branchId: string, attestDays: number, today: string): Promise<number> {
  const snap = await tasksCol(orgId).where('branchId', '==', branchId).where('status', '==', 'DONE').limit(LIMIT).get();
  // Those just given a last day have one from today on, so none of them is late below.
  await migrateDone(orgId, branchId, snap.docs, attestDays, today);
  const lastDay = (t: UpkeepTask) => t.attestBy ?? null;
  const late = snap.docs.filter((d) => {
    const by = lastDay(d.data() as UpkeepTask);
    return by !== null && by < today;
  });
  if (!late.length) return 0;
  const managers = await holdersAt(orgId, branchId, 'upkeep.manage');
  const closed: { taskId: string; t: UpkeepTask }[] = [];
  for (const d of late) {
    const done = await db.runTransaction(async (tx) => {
      const now = await tx.get(d.ref);
      const t = now.data() as UpkeepTask;
      const by = lastDay(t);
      if (t.status !== 'DONE' || by === null || by >= today) return false;
      const status = upkeepTaskMachine.assert(t.status, 'CLOSED_UNATTESTED');
      const opened = openedDay(t, todayIST);
      tx.update(d.ref, { status, closedOn: today, unattested: { countedAgainst: managers, on: today }, updatedAt: FieldValue.serverTimestamp() });
      countClosing(tx, orgId, branchId, today, opened ? daysBetween(opened, today) : 0, true);
      logActivity(tx, orgId, d.id, null, { event: 'UNATTESTED', text: by });
      recordAudit(tx, { actorUid: 'system' }, orgId, {
        action: 'upkeep.unattested',
        entityType: 'upkeepTask',
        entityId: d.id,
        branchId,
        before: { status: t.status, attestBy: by },
        after: { status, countedAgainst: managers.length },
      });
      return true;
    });
    if (done) closed.push({ taskId: d.id, t: d.data() as UpkeepTask });
  }
  if (closed.length) {
    const first = closed[0];
    const notice: Notice = {
      orgId,
      kind: 'upkeep.unattested',
      branchId,
      key: `upkeep-unattested:${branchId}:${today}`,
      title: closed.length === 1 ? `Closed, not attested: ${first.t.title}` : `${plural(closed.length, 'facility task')} closed, not attested`,
      body: closed.length === 1 ? `${first.t.number} · counted against the branch` : `${closed.map((c) => c.t.number).join(', ')} · counted against the branch`,
      link: closed.length === 1 ? link(first.taskId) : LINKS.facilityCompliance,
    };
    await notifyNew(managers.map((uid) => ({ uid, notice })));
  }
  return closed.length;
}

/** Tells of a branch's overdue tasks: those given them of their own, its managers of all; once a day. */
async function remindBranch(orgId: string, branchId: string, today: string, escalateAfterDays: number, escalateTo: () => Promise<string[]>): Promise<number> {
  const snap = await tasksCol(orgId)
    .where('branchId', '==', branchId)
    .where('status', 'in', [...WORK_STATUSES])
    .where('dueOn', '<', today)
    .orderBy('dueOn')
    .limit(LIMIT)
    .get();
  if (snap.empty) return 0;
  const tasks = snap.docs.map((d) => ({ taskId: d.id, ...(d.data() as UpkeepTask) }));
  const base = { orgId, kind: 'upkeep.overdue' as const, branchId, key: `upkeep:${branchId}:${today}` };
  const list: { uid: string; notice: Notice }[] = [];
  const byStaff = new Map<string, typeof tasks>();
  for (const t of tasks) {
    if (t.assignee?.kind !== 'STAFF') continue;
    byStaff.set(t.assignee.uid, [...(byStaff.get(t.assignee.uid) ?? []), t]);
  }
  for (const [uid, own] of byStaff) {
    const first = own[0];
    list.push({
      uid,
      notice: {
        ...base,
        title: own.length === 1 ? `Facility task overdue: ${first.title}` : `${plural(own.length, 'facility task')} overdue`,
        body: own.length === 1 ? `${first.number} · ${first.where} · was due ${first.dueOn}` : own.map((t) => t.number).join(', '),
        link: own.length === 1 ? link(first.taskId) : `${LINKS.facility}?mine=1`,
      },
    });
  }
  const handymen = tasks.filter((t) => t.assignee?.kind === 'HANDYMAN').length;
  const nobody = tasks.filter((t) => !t.assignee).length;
  const managers = await holdersAt(orgId, branchId, 'upkeep.manage');
  for (const uid of managers) {
    // A manager who also holds overdue tasks of their own hears once, of the branch's.
    const i = list.findIndex((n) => n.uid === uid);
    if (i >= 0) list.splice(i, 1);
    list.push({
      uid,
      notice: {
        ...base,
        title: `${plural(tasks.length, 'facility task')} overdue`,
        body: [handymen ? `${handymen} with a handyman` : '', nobody ? `${nobody} given to nobody` : ''].filter(Boolean).join(' · ') || 'Chase them or change the due date.',
        link: `${LINKS.facility}?overdue=1`,
      },
    });
  }
  // Long overdue: once for each task, to those who run facility work for every branch.
  if (escalateAfterDays > 0) {
    const cutoff = addDays(today, -escalateAfterDays);
    const long = tasks.filter((t) => t.dueOn !== null && t.dueOn < cutoff);
    if (long.length) {
      const to = await escalateTo();
      for (const t of long) {
        const notice: Notice = {
          orgId,
          kind: 'upkeep.escalated',
          branchId,
          key: `upkeep-escalated:${t.taskId}:${t.dueOn}`,
          title: `Facility task long overdue: ${t.title}`,
          body: `${t.number} · ${t.where} · was due ${t.dueOn}${t.assignee ? ` · ${t.assignee.name}` : ''}`,
          link: link(t.taskId),
        };
        for (const uid of to) list.push({ uid, notice });
      }
    }
  }
  return notifyNew(list);
}

/** The morning's work for one organisation, branch by branch where the module is On. Resolves to how many notices. */
export async function remindOverdue(orgId: string, gate: Gate, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const [branches, control] = await Promise.all([db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').select().get(), controlRef(orgId).get()]);
  let orgManagers: Promise<string[]> | null = null;
  const escalateTo = () => (orgManagers ??= holdersInOrg(orgId, 'upkeep.manage'));
  let written = 0;
  for (const branch of branches.docs) {
    if (!(await gate(orgId, branch.id))) continue;
    const s = facilitySettingsOf(control, branch.id);
    await migrateAssigned(orgId, branch.id);
    await closeUnattested(orgId, branch.id, s.attestDays, today);
    written += await remindBranch(orgId, branch.id, today, s.escalateAfterDays, escalateTo);
  }
  return written;
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runUpkeepJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('upkeep');
  for (const org of orgs.docs) {
    await remindOverdue(org.id, gate, now).catch((e: unknown) => logger.error('upkeep job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
