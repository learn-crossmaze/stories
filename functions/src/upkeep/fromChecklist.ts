// A facility task raised by a branch checklist (docs/FACILITY.md §8, D163): the items answered Not OK in one sending
// become one high-priority task, a step per item, given to the person who sent it. The checklists module calls this in
// its own transaction (it owns the run; this module owns the task, so the task is written here): `readChecklistTask`
// in the read phase, then the returned `write` in the write phase. A corrected sending adds its new Not OK items to the
// same task while it is still being worked; a run never raises a second task.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';

import { type Doer, readActiveBranch } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { isOn } from '../core/control.js';
import { pad, reserveCounter } from '../core/counters.js';
import type { Membership } from '../core/rbac.js';
import { upkeepTaskMachine } from '../machines/branchOps.js';
import { defaultDue, isWorking, logActivity, MAX_SUBTASKS, mayWorkOn, newSubtasks, settingsAt, statusOf, taskCounter, tasksCol, type UpkeepTask } from './model.js';

/** The task a checklist run raises has this id: a second attempt, or two people at once, can never make two. */
export const checklistTaskId = (runId: string) => `ck-${runId}`.slice(0, 64);

export interface NotOkItem {
  key: string;
  label: string;
  note: string;
}

export interface ChecklistTaskInput {
  orgId: string;
  branchId: string;
  runId: string;
  /** The checklist's name and the day or period it was for. */
  name: string;
  when: string;
  category: string | null;
  observations: string;
  /** Who sent it, and their membership (read already): the task is theirs to work on when they may. */
  sender: Doer;
  senderMembership: Membership | null;
  items: NotOkItem[];
  today: string;
  audit: { actorUid: string; actorEmail: string | null; requestId: string };
}

export interface ChecklistTaskResult {
  taskId: string;
  number: string;
  /** The item keys now on the task (those added, with those already there). */
  itemKeys: string[];
  /** Whether this sending added anything (a new task, or steps on the open one). */
  added: number;
}

const stepOf = (i: NotOkItem) => (i.note ? `${i.label} — ${i.note}` : i.label).slice(0, 200);

/**
 * The read phase: whether a task is to be made or added to, and its number. Resolves to the write to make (null: none
 * needed: no Not OK item is new, or the run's task is no longer being worked).
 */
export async function readChecklistTask(tx: Transaction, input: ChecklistTaskInput, existing: { taskId: string | null; itemKeys: string[] }) {
  const fresh = input.items.filter((i) => !existing.itemKeys.includes(i.key));
  if (!fresh.length) return null;
  const ref = tasksCol(input.orgId).doc(existing.taskId ?? checklistTaskId(input.runId));
  const snap = await tx.get(ref);
  if (snap.exists) {
    const t = snap.data() as UpkeepTask;
    const room = MAX_SUBTASKS - (t.subtasks?.length ?? 0);
    // Closed, cancelled or full: the run's task is left as it is (the reviewer sees the answers on the run).
    if (!isWorking(statusOf(t.status)) || room <= 0) return null;
    const adding = fresh.slice(0, room);
    return (): ChecklistTaskResult => {
      tx.update(ref, { subtasks: [...(t.subtasks ?? []), ...newSubtasks(adding.map(stepOf))], updatedAt: FieldValue.serverTimestamp() });
      logActivity(tx, input.orgId, ref.id, input.sender, { event: 'SUBTASKS', text: `${adding.length} more not OK on ${input.name} (${input.when})` });
      recordAudit(tx, input.audit, input.orgId, {
        action: 'upkeep.fromChecklist',
        entityType: 'upkeepTask',
        entityId: ref.id,
        branchId: input.branchId,
        before: { subtasks: t.subtasks?.length ?? 0 },
        after: { runId: input.runId, added: adding.length },
      });
      return { taskId: ref.id, number: t.number, itemKeys: [...existing.itemKeys, ...adding.map((i) => i.key)], added: adding.length };
    };
  }
  const branch = await readActiveBranch(tx, input.orgId, input.branchId);
  const s = await settingsAt(input.orgId, input.branchId, tx);
  const counter = await reserveCounter(tx, taskCounter(input.orgId, input.branchId));
  const number = `UP-${(branch.get('code') as string | undefined) ?? 'BR'}-${pad(counter.value, 5)}`;
  const items = input.items.slice(0, MAX_SUBTASKS);
  const category = input.category && isOn(s.categories, input.category) ? input.category : null;
  const dueOn = defaultDue(input.today, 'HIGH', s);
  const toSender = input.senderMembership && mayWorkOn(input.senderMembership);
  return (): ChecklistTaskResult => {
    counter.commit();
    const title = `${input.name}: ${items.length === 1 ? '1 item' : `${items.length} items`} not OK`.slice(0, 120);
    tx.create(ref, {
      branchId: input.branchId,
      number,
      title,
      where: `Checklist · ${input.when}`.slice(0, 120),
      details: input.observations.slice(0, 1000),
      urgency: 'HIGH',
      status: upkeepTaskMachine.start('OPEN'),
      reportedBy: input.sender,
      fromReport: false,
      fromChecklist: { runId: input.runId, name: input.name, when: input.when },
      category,
      asset: null,
      subtasks: newSubtasks(items.map(stepOf)),
      assignee: toSender ? { kind: 'STAFF', uid: input.sender.uid, name: input.sender.name } : null,
      assigneeUid: toSender ? input.sender.uid : null,
      dueOn,
      assignedBy: toSender ? input.sender : null,
      openedAt: FieldValue.serverTimestamp(),
      hold: null,
      setAside: null,
      done: null,
      doneOn: null,
      attestBy: null,
      cost: null,
      signedOff: null,
      closedOn: null,
      unattested: null,
      cancelled: null,
      reopened: 0,
      commentCount: 0,
      photoCount: 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    logActivity(tx, input.orgId, ref.id, input.sender, { event: 'RAISED', text: `From the checklist ${input.name} (${input.when})` });
    recordAudit(tx, input.audit, input.orgId, {
      action: 'upkeep.fromChecklist',
      entityType: 'upkeepTask',
      entityId: ref.id,
      branchId: input.branchId,
      after: { number, runId: input.runId, items: items.length, category, dueOn, assigned: !!toSender },
    });
    return { taskId: ref.id, number, itemKeys: items.map((i) => i.key), added: items.length };
  };
}
