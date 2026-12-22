// Staff petty cash (docs/STAFF_CASH.md, D131): cash held by a person who works across branches (an area manager, a
// rider). It is given (and confirmed by the person), spent with its bills, and what is left is given back; the person
// may ask for more. Balances per person, a branch's spends and requests, and the month's report.
// Server: functions/src/staffcash.
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export type StaffEntryKind = 'GIVEN' | 'SPENT' | 'REVERSAL' | 'RETURNED';
export type StaffTopupStatus = 'SENT' | 'RECEIVED' | 'DECLINED' | 'CANCELLED';
export type StaffRequestStatus = 'REQUESTED' | 'GIVEN' | 'DECLINED' | 'WITHDRAWN';

/** A line of a person's petty cash: given (once confirmed), spent, a spend taken back, or given back. */
export interface StaffEntry {
  entryId: string;
  number: string;
  holderUid: string;
  holderName: string;
  kind: StaffEntryKind;
  direction: 'IN' | 'OUT';
  amountMinor: number;
  /** What the person held after it. */
  balanceAfterMinor: number;
  branchId: string;
  branchName: string;
  day: string;
  note: string;
  billNo: string | null;
  paidTo: string | null;
  fileCount: number;
  reversedBy: { entryId: string; number: string } | null;
  reverses: { entryId: string; number: string } | null;
  by: string;
  at: string | null;
}

/** Cash given to a person: it counts in what they hold once they confirm it. */
export interface StaffTopup {
  staffTopupId: string;
  number: string;
  holderUid: string;
  holderName: string;
  branchId: string;
  branchName: string;
  amountMinor: number;
  note: string;
  status: StaffTopupStatus;
  givenBy: string;
  reason: string | null;
  requestNumber: string | null;
  createdAt: string | null;
}

/** A person's request for petty cash. */
export interface StaffRequest {
  staffRequestId: string;
  number: string;
  holderUid: string;
  holderName: string;
  branchId: string;
  branchName: string;
  amountMinor: number;
  reason: string;
  neededBy: string | null;
  status: StaffRequestStatus;
  decidedBy: string | null;
  declineReason: string | null;
  topupNumber: string | null;
  createdAt: string | null;
}

/** The signed-in person's own petty cash. */
export interface Mine {
  balanceMinor: number;
  waitingMinor: number;
  /** Whether they may hold petty cash (and at which branches). */
  holds: boolean;
  branches: { branchId: string; name: string }[];
  waiting: StaffTopup[];
  entries: StaffEntry[];
  requests: StaffRequest[];
}
export const myStaffCash = (orgId: string) => call<Mine>('staffcash-mine', { orgId });

export interface PersonRow {
  uid: string;
  name: string;
  balanceMinor: number;
  waitingMinor: number;
  /** Holds staff petty cash at the branch now (someone who left or moved still shows while they hold any). */
  holdsHere: boolean;
}
export interface People {
  people: PersonRow[];
  totals: { balanceMinor: number; waitingMinor: number };
  waiting: StaffTopup[];
  requests: StaffRequest[];
}
export const staffCashPeople = (orgId: string, branchId: string) => call<People>('staffcash-people', { orgId, branchId });

export interface Person {
  uid: string;
  name: string;
  holdsHere: boolean;
  balanceMinor: number;
  waitingMinor: number;
  entries: StaffEntry[];
  given: StaffTopup[];
}
export const staffCashPerson = (orgId: string, branchId: string, uid: string) => call<Person>('staffcash-person', { orgId, branchId, uid });

export interface Spends {
  month: string;
  entries: StaffEntry[];
  totals: { givenMinor: number; spentMinor: number; reversedMinor: number; returnedMinor: number };
  truncated: boolean;
}
export const staffCashSpends = (orgId: string, branchId: string, month: string) => call<Spends>('staffcash-spends', { orgId, branchId, month });
export const staffCashRequests = (orgId: string, branchId: string) => call<{ requests: StaffRequest[] }>('staffcash-requests', { orgId, branchId }).then((r) => r.requests);

export interface ReportRow {
  uid: string;
  name: string;
  givenMinor: number;
  /** Spent, less spends taken back. */
  spentMinor: number;
  returnedMinor: number;
  balanceMinor: number;
  waitingMinor: number;
  spentByBranch: Record<string, number>;
}
export interface Report {
  month: string;
  people: ReportRow[];
  branches: { branchId: string; name: string; spentMinor: number }[];
  totals: { givenMinor: number; spentMinor: number; returnedMinor: number; balanceMinor: number };
}
export const staffCashReport = (orgId: string, month: string) => call<Report>('staffcash-report', { orgId, month });

export const giveStaffCash = (orgId: string, branchId: string, holderUid: string, amountMinor: number, note: string, staffRequestId?: string) =>
  command<{ staffTopupId: string; number: string }>('staffcash-give', { orgId, branchId, holderUid, amountMinor, note, ...(staffRequestId ? { staffRequestId } : {}) });
export const decideStaffTopup = (orgId: string, staffTopupId: string, decision: 'RECEIVE' | 'DECLINE' | 'CANCEL', reason = '') =>
  command('staffcash-decideTopup', { orgId, staffTopupId, decision, reason });

export interface SpendInput {
  branchId: string;
  amountMinor: number;
  day: string;
  reason: string;
  paidTo: string;
  billNo: string;
  file: File | null;
  noBillReason: string;
}
export async function spendStaffCash(orgId: string, s: SpendInput) {
  const { file, ...rest } = s;
  return command<{ entryId: string; number: string; balanceMinor: number }>('staffcash-spend', {
    orgId,
    ...rest,
    file: file ? await uploadOf(file) : null,
    noBillReason: file ? '' : rest.noBillReason,
  });
}
export const reverseStaffSpend = (orgId: string, staffEntryId: string, reason: string) => command('staffcash-reverseSpend', { orgId, staffEntryId, reason });
export const giveBackStaffCash = (orgId: string, branchId: string, holderUid: string, amountMinor: number, note: string) =>
  command<{ entryId: string; number: string; balanceMinor: number }>('staffcash-giveBack', { orgId, branchId, holderUid, amountMinor, note });

export const requestStaffCash = (orgId: string, branchId: string, amountMinor: number, reason: string, neededBy: string | null) =>
  command<{ staffRequestId: string; number: string }>('staffcash-request', { orgId, branchId, amountMinor, reason, neededBy });
export const decideStaffRequest = (orgId: string, staffRequestId: string, decision: 'DECLINE' | 'WITHDRAW', reason = '') =>
  command('staffcash-decideRequest', { orgId, staffRequestId, decision, reason });

/** A spend's bills, without their contents. */
export interface StaffFile {
  fileId: string;
  fileName: string;
  contentType: string;
  size: number;
  addedBy: string;
}
export const staffSpendFiles = (orgId: string, staffEntryId: string) => call<{ files: StaffFile[] }>('staffcash-files', { orgId, staffEntryId }).then((r) => r.files);
export const fetchStaffSpendFile = (orgId: string, staffEntryId: string, fileId: string) => fetchFile('staffcash-file', { orgId, staffEntryId, fileId });
export const addStaffSpendFile = async (orgId: string, staffEntryId: string, file: File) => command<{ fileCount: number }>('staffcash-addFile', { orgId, staffEntryId, file: await uploadOf(file) });
/**
 * Sends a new spend's bills after its first, one by one (each its own action, as LITMUS does), once the spend is saved.
 * Resolves to how many could not be added: the spend stays, and they can be added from its entry.
 */
export async function addStaffSpendFiles(orgId: string, staffEntryId: string, files: File[]) {
  let missed = 0;
  for (const file of files) {
    try {
      await addStaffSpendFile(orgId, staffEntryId, file);
    } catch {
      missed += 1;
    }
  }
  return missed;
}
/** A spend keeps this many bills at most (functions/src/staffcash/model.ts MAX_FILES). */
export const MAX_STAFF_FILES = 10;
/** A spend may be entered up to this many days after it happened (functions/src/staffcash/model.ts BACKDATE_DAYS). */
export const STAFF_BACKDATE_DAYS = 7;
