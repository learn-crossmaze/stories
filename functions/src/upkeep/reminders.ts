// The morning reminder of upkeep tasks past their due date (docs/BRANCH_OPS.md §1): each member of staff hears of their
// own, the branch's managers of all of them, once a day.
import { logger } from 'firebase-functions';

import { todayIST } from '../cashbook/model.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { tasksCol, type UpkeepTask } from './model.js';

const OVERDUE_LIMIT = 200;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Tells of a branch's overdue tasks, at the branches where the module is On. Resolves to how many notices were written. */
export async function remindOverdue(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()): Promise<number> {
  const today = todayIST(now);
  const branches = await db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').select().get();
  let written = 0;
  for (const branch of branches.docs) {
    if (!(await gate(orgId, branch.id))) continue;
    const snap = await tasksCol(orgId).where('branchId', '==', branch.id).where('status', '==', 'ASSIGNED').where('dueOn', '<', today).orderBy('dueOn').limit(OVERDUE_LIMIT).get();
    if (snap.empty) continue;
    const tasks = snap.docs.map((d) => ({ taskId: d.id, ...(d.data() as UpkeepTask) }));
    const base = { orgId, kind: 'upkeep.overdue' as const, branchId: branch.id, key: `upkeep:${branch.id}:${today}` };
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
          title: own.length === 1 ? `Upkeep task overdue: ${first.title}` : `${plural(own.length, 'upkeep task')} overdue`,
          body: own.length === 1 ? `${first.number} · ${first.where} · was due ${first.dueOn}` : own.map((t) => t.number).join(', '),
          link: own.length === 1 ? `${LINKS.upkeep}/${first.taskId}` : `${LINKS.upkeep}?view=MINE`,
        },
      });
    }
    const handymen = tasks.filter((t) => t.assignee?.kind === 'HANDYMAN').length;
    const managers = await holdersAt(orgId, branch.id, 'upkeep.manage');
    for (const uid of managers) {
      // A manager who also holds overdue tasks of their own hears once, of the branch's.
      const i = list.findIndex((n) => n.uid === uid);
      if (i >= 0) list.splice(i, 1);
      list.push({
        uid,
        notice: {
          ...base,
          title: `${plural(tasks.length, 'upkeep task')} overdue`,
          body: handymen ? `${handymen} with an outside handyman.` : 'Chase them or change the due date.',
          link: `${LINKS.upkeep}?view=OVERDUE`,
        },
      });
    }
    written += await notifyNew(list);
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
