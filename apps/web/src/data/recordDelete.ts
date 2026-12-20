// Deleting a member, an employee or a copy added by mistake (Super Admins; docs/ARCHITECTURE.md §5, Deleting a record
// added by mistake). Server: functions/src/core/recordDelete.ts and each module's delete.ts.
import { call, command } from './api';

export type DeleteKind = 'member' | 'employee' | 'copy';

const ACTIONS: Record<DeleteKind, { plan: string; run: string; id: string }> = {
  member: { plan: 'members-deletePlan', run: 'members-delete', id: 'memberId' },
  employee: { plan: 'employees-deletePlan', run: 'employees-delete', id: 'employeeId' },
  copy: { plan: 'copies-deletePlan', run: 'copies-delete', id: 'copyId' },
};

export interface DeletePlan {
  /** The record's number, which the person types to confirm. */
  number: string;
  name: string;
  branchId: string | null;
  /** What goes, by what it is (`member`, `documents`, `events`, …). */
  removes: { key: string; count: number }[];
  /** Stored files that go too. */
  files: string[];
  /** The number is given back: it was the last one issued, so the next record made gets it. */
  numberReused: boolean;
  /** Why it can't be deleted (money moved, or other records refer to it); empty when it can. */
  blockers: { reason: string; key: string; count: number; message: string }[];
}

/** What would go, or why it can't. Changes nothing. */
export const loadDeletePlan = (kind: DeleteKind, orgId: string, id: string) => call<DeletePlan>(ACTIONS[kind].plan, { orgId, [ACTIONS[kind].id]: id });

/** Deletes the record; `confirm` is its number as typed, `reason` goes in the audit log. */
export const deleteRecord = (kind: DeleteKind, orgId: string, id: string, confirm: string, reason: string) =>
  command<{ number: string; numberReused: boolean }>(ACTIONS[kind].run, { orgId, [ACTIONS[kind].id]: id, confirm, reason });

const plain = (s: string) => s.replace(/\s+/g, '').toUpperCase();
/** Whether the number typed is the record's: spaces and letter case don't matter (the server compares the same way). */
export const sameNumber = (typed: string, number: string) => plain(typed) !== '' && plain(typed) === plain(number);
