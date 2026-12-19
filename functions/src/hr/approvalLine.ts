// Reporting lines (docs/HRMS.md §15, docs/DECISIONS.md D64): a request from someone with a manager goes to that
// manager first. Where the manager hasn't decided it within the organization's hours, it opens to everyone who holds
// the approving permission at the person's branch, as before reporting lines; the manager is reminded a few hours
// before. Approving still needs the permission at the branch, the manager's too: the line only says who goes first.
//
// The line is worked out when the request is made and kept on it (`line`), so a later change of manager or setting
// does not move requests already waiting. Who may decide is worked out from the time, not from a flag the job sets:
// a request whose hours have passed is open even if the hourly job (`runApprovalLine`) hasn't run yet; the job only
// sends the reminder and the notices.
import { type DocumentData, type DocumentSnapshot, FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { recordAudit } from '../core/audit.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { jobGate, type ModuleKey } from '../core/modules.js';
import { holdersAt, holdersInOrg, notify, notifyNew } from '../core/notify.js';
import { primeNotifySettings } from '../core/notifySettings.js';
import { ALL_BRANCHES, type Actor, coversBranch, type Membership, permissionsOf } from '../core/rbac.js';
import { inChunks, sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import type { Permission } from '../generated/rbac.js';
import { WORKING } from './common.js';
import { employeeRef, hrConfigRef } from './model.js';

/** The organization's setting (config/hr `approvalLine`): off until HR switches it on, so nothing changes by itself. */
export interface LineSettings {
  on: boolean;
  /** Hours the manager has before the request opens to everyone who may approve it. */
  escalateAfterHours: number;
  /** Hours before that when the manager is reminded (0: no reminder). */
  remindBeforeHours: number;
}

export const LINE_DEFAULTS: LineSettings = { on: false, escalateAfterHours: 24, remindBeforeHours: 4 };
export const LINE_LIMITS = { minEscalateHours: 1, maxEscalateHours: 168, maxRemindHours: 72 } as const;

const HOUR = 3_600_000;

/** The setting as stored, or the standard one; a value outside the limits is not trusted. */
export function lineSettingsOf(data: DocumentData | undefined): LineSettings {
  const raw = (data?.approvalLine ?? {}) as Partial<LineSettings>;
  const hours = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : fallback);
  const escalateAfterHours = hours(raw.escalateAfterHours, LINE_LIMITS.minEscalateHours, LINE_LIMITS.maxEscalateHours, LINE_DEFAULTS.escalateAfterHours);
  const remind = hours(raw.remindBeforeHours, 0, LINE_LIMITS.maxRemindHours, LINE_DEFAULTS.remindBeforeHours);
  return { on: raw.on === true, escalateAfterHours, remindBeforeHours: remind < escalateAfterHours ? remind : 0 };
}

/** What a request keeps of its line (`line` on the request). */
export interface StoredLine {
  managerId: string;
  managerUid: string;
  managerName: string;
  escalateAt: Timestamp;
  remindAt: Timestamp | null;
  reminded: boolean;
  escalated: boolean;
  /** When the job has something to do for it next (the reminder, then the escalation); null: nothing. */
  next: Timestamp | null;
}

/** When a request made at `startMs` is escalated, and when its manager is reminded (null: no reminder). */
export function lineTimes(startMs: number, s: Pick<LineSettings, 'escalateAfterHours' | 'remindBeforeHours'>): { escalateAtMs: number; remindAtMs: number | null } {
  const escalateAtMs = startMs + s.escalateAfterHours * HOUR;
  const remindAtMs = s.remindBeforeHours > 0 && s.remindBeforeHours < s.escalateAfterHours ? escalateAtMs - s.remindBeforeHours * HOUR : null;
  return { escalateAtMs, remindAtMs };
}

type LineTimes = { escalateAt: Timestamp | number; remindAt: Timestamp | number | null; reminded: boolean; escalated: boolean };
const msOf = (t: Timestamp | number | null | undefined) => (t === null || t === undefined ? null : typeof t === 'number' ? t : t.toMillis());

/** When the job next has something to do for a line (null: nothing left). */
export function nextOf(line: LineTimes): number | null {
  const remind = msOf(line.remindAt);
  if (!line.reminded && remind !== null) return remind;
  return line.escalated ? null : msOf(line.escalateAt);
}

/** Who may decide a request now: its manager alone, until its hours have passed; then everyone who may. */
export function lineStage(line: Pick<LineTimes, 'escalateAt'> | null | undefined, nowMs: number): 'MANAGER' | 'OPEN' {
  if (!line) return 'OPEN';
  return nowMs < (msOf(line.escalateAt) ?? 0) ? 'MANAGER' : 'OPEN';
}

/** What the job must do for a line now: remind the manager, escalate, or nothing. */
export function lineDue(line: LineTimes | null | undefined, nowMs: number): 'REMIND' | 'ESCALATE' | null {
  if (!line) return null;
  if (!line.escalated && nowMs >= (msOf(line.escalateAt) ?? Infinity)) return 'ESCALATE';
  const remind = msOf(line.remindAt);
  if (!line.reminded && !line.escalated && remind !== null && nowMs >= remind) return 'REMIND';
  return null;
}

/**
 * Whether a membership lets its holder decide with `perm` for someone at `branchId` (null: head office, which needs
 * every branch, as `requireFor` does).
 */
export function decidesAt(m: Membership | null | undefined, perm: Permission, branchId: string | null): boolean {
  if (!m || m.status !== 'ACTIVE' || !permissionsOf(m).has(perm)) return false;
  return branchId ? coversBranch(m.branchIds ?? [], branchId) : (m.branchIds ?? []).includes(ALL_BRANCHES);
}

const membershipOf = (snap: DocumentSnapshot) => (snap.exists ? (snap.data() as Membership) : null);

/**
 * The line for a new request from `employee` (reads only; inside the caller's transaction, before its writes): null
 * when the setting is off, the person has no manager, or the manager can't decide it (no sign-in, not working here,
 * or without `perm` where the request is decided: the person's branch, or `decideBranch` when given, null meaning
 * every branch). Then the request is open to everyone who may decide it, as before.
 */
export async function startLine(
  tx: Transaction,
  orgId: string,
  employee: DocumentSnapshot,
  perm: Permission,
  nowMs = Date.now(),
  decideBranch?: string | null,
): Promise<StoredLine | null> {
  const managerId = (employee.get('managerId') as string | null | undefined) ?? null;
  if (!managerId || managerId === employee.id) return null;
  const [config, manager] = await Promise.all([tx.get(hrConfigRef(orgId)), tx.get(employeeRef(orgId, managerId))]);
  const settings = lineSettingsOf(config.data());
  if (!settings.on || !manager.exists || !WORKING.includes(manager.get('status') as string)) return null;
  // A manager past their last working day (offboarding) is not waited for.
  const exit = (manager.get('exitDate') as string | null | undefined) ?? null;
  if (manager.get('status') === 'OFFBOARDING' && exit && dateKeyIST(new Date(nowMs)) > exit) return null;
  const managerUid = (manager.get('uid') as string | null | undefined) ?? null;
  if (!managerUid || managerUid === employee.get('uid')) return null;
  const membership = membershipOf(await tx.get(db.doc(`users/${managerUid}/memberships/${orgId}`)));
  const at = decideBranch === undefined ? ((employee.get('branchId') as string | null | undefined) ?? null) : decideBranch;
  if (!decidesAt(membership, perm, at)) return null;
  const { escalateAtMs, remindAtMs } = lineTimes(nowMs, settings);
  const times = { escalateAt: Timestamp.fromMillis(escalateAtMs), remindAt: remindAtMs === null ? null : Timestamp.fromMillis(remindAtMs), reminded: false, escalated: false };
  const next = nextOf(times);
  return { managerId, managerUid, managerName: String(manager.get('fullName') ?? ''), ...times, next: next === null ? null : Timestamp.fromMillis(next) };
}

/** "20 Dec, 3:30 pm" in India time: when a request opens to everyone. */
export const whenText = (t: Timestamp | number) =>
  new Date(msOf(t) ?? 0).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

/**
 * Refuses a decision that isn't the caller's turn yet (reads only; the caller has checked `perm` at the branch): while
 * a request is with the manager, only the manager (and a Super Admin) decides it. If the manager can no longer decide
 * (their access was taken away or no longer covers the branch), it is open to everyone who may.
 */
export async function requireTurn(tx: Transaction, actor: Actor, orgId: string, req: DocumentSnapshot, perm: Permission, branchId: string | null, nowMs = Date.now()): Promise<void> {
  const line = req.get('line') as StoredLine | null | undefined;
  if (await isTurn(actor, orgId, line, perm, branchId, (ref) => tx.get(ref), nowMs)) return;
  throw errors.conflict('WITH_MANAGER', `This request is with ${line!.managerName}, who decides it first. It comes to you if it isn't decided by ${whenText(line!.escalateAt)}.`);
}

/** Whether it is the caller's turn to decide a request with this line (the test `requireTurn` makes; reads only). */
export async function isTurn(
  actor: Actor,
  orgId: string,
  line: Pick<StoredLine, 'managerUid' | 'escalateAt'> | null | undefined,
  perm: Permission,
  branchId: string | null,
  read: (ref: FirebaseFirestore.DocumentReference) => Promise<DocumentSnapshot>,
  nowMs = Date.now(),
): Promise<boolean> {
  if (lineStage(line, nowMs) === 'OPEN' || !line) return true;
  if (actor.uid === line.managerUid || actor.isSuperAdmin) return true;
  const still = membershipOf(await read(db.doc(`users/${line.managerUid}/memberships/${orgId}`)));
  return !decidesAt(still, perm, branchId);
}

/**
 * The kinds of request that follow the line, with what the job needs to know of each: the status a request waits in,
 * and the audit action of its escalation. Expenses (expenses/expenses.ts) follow it too: a member of staff's own
 * expense goes to their manager first, who needs the approving right at the level it is decided (D64).
 */
export const LINE_KINDS = [
  { collection: 'leaveRequests', perm: 'leave.approve', module: 'leave', link: '/admin/leave', waiting: 'PENDING' },
  { collection: 'shortLeaves', perm: 'leave.approve', module: 'leave', link: '/admin/leave?tab=short', waiting: 'PENDING' },
  { collection: 'compOffs', perm: 'leave.approve', module: 'leave', link: '/admin/leave?tab=compoff', waiting: 'PENDING' },
  { collection: 'attendanceCorrections', perm: 'corrections.approve', module: 'attendance', link: '/admin/attendance?tab=corrections', waiting: 'PENDING' },
  { collection: 'expenses', perm: 'expenses.approve', module: 'expenses', link: '/admin/expenses', waiting: 'SUBMITTED' },
] as const satisfies readonly { collection: string; perm: Permission; module: ModuleKey; link: string; waiting: string }[];

export type LineKind = (typeof LINE_KINDS)[number];
export const lineKind = (collection: LineKind['collection']): LineKind => LINE_KINDS.find((k) => k.collection === collection)!;

/** Who asked (name and sign-in): an expense keeps who raised it, the others the employee. */
function askerOf(collection: LineKind['collection'], r: DocumentData): { name: string; uid: string | null } {
  if (collection === 'expenses') return { name: String(r.createdBy?.name ?? 'Someone'), uid: (r.createdBy?.uid as string | undefined) ?? null };
  return { name: String(r.employeeName ?? 'Someone'), uid: (r.employeeUid as string | null | undefined) ?? null };
}

/** Where a request is decided: the person's branch; an expense above its branch's limit, every branch (null). */
export function decidedAt(collection: LineKind['collection'], r: DocumentData): string | null {
  if (collection === 'expenses' && r.approval?.level === 'ORG') return null;
  return (r.branchId as string | null | undefined) ?? null;
}

/** What a request is, in a few words, for its notices. */
export function describeRequest(collection: LineKind['collection'], r: DocumentData): string {
  switch (collection) {
    case 'leaveRequests':
      return `${r.typeName ?? 'Leave'} ${r.from === r.to ? r.from : `${r.from} to ${r.to}`}`;
    case 'shortLeaves':
      return `Short leave on ${r.date}`;
    case 'compOffs':
      return `Comp-off for ${r.date}`;
    case 'attendanceCorrections':
      return `Attendance correction for ${r.date}`;
    case 'expenses':
      return `Expense ${r.number}: ${r.description}`;
  }
}

/** A request's few words inside a sentence ("Asha's casual leave …"); an expense keeps its number as written. */
function inSentence(collection: LineKind['collection'], r: DocumentData): string {
  const words = describeRequest(collection, r);
  return collection === 'expenses' ? `e${words.slice(1)}` : words.toLowerCase();
}

/**
 * Tells the manager a new request waits for them (writes only; in the transaction that makes the request, after its
 * reads). Nothing when the manager made it themselves.
 */
export function tellManager(tx: Transaction, orgId: string, line: StoredLine | null, collection: LineKind['collection'], request: DocumentData, key: string, actorUid: string) {
  if (!line) return;
  notify(
    tx,
    line.managerUid,
    {
      orgId,
      kind: 'approval.waiting',
      title: `${request.employeeName} asks you: ${describeRequest(collection, request)}`,
      body: `You decide it first. If it isn't decided by ${whenText(line.escalateAt)}, it goes to everyone who approves at the branch.`,
      link: lineKind(collection).link,
      key,
      branchId: (request.branchId as string | null | undefined) ?? null,
    },
    actorUid,
  );
}

/** One request's due step (its own transaction): the reminder, or the escalation; what to tell afterwards. */
async function stepOne(orgId: string, kind: LineKind, requestId: string, nowMs: number): Promise<{ escalated: DocumentData } | 'REMINDED' | null> {
  return db.runTransaction(async (tx) => {
    const req = await tx.get(db.doc(`orgs/${orgId}/${kind.collection}/${requestId}`));
    if (!req.exists || req.get('status') !== kind.waiting) return null;
    const line = req.get('line') as StoredLine | null | undefined;
    const due = lineDue(line, nowMs);
    if (!line || !due) return null;
    const data = req.data()!;
    if (due === 'REMIND') {
      const next = nextOf({ ...line, reminded: true });
      tx.update(req.ref, { 'line.reminded': true, 'line.next': next === null ? null : Timestamp.fromMillis(next) });
      notify(tx, line.managerUid, {
        orgId,
        kind: 'approval.reminder',
        title: `Still waiting for you: ${askerOf(kind.collection, data).name}'s ${inSentence(kind.collection, data)}`,
        body: `Decide it by ${whenText(line.escalateAt)}, or it goes to everyone who approves at the branch.`,
        link: kind.link,
        key: `remind_${req.id}`,
        branchId: (data.branchId as string | null | undefined) ?? null,
      });
      return 'REMINDED';
    }
    tx.update(req.ref, { 'line.escalated': true, 'line.reminded': true, 'line.next': null, 'line.escalatedAt': FieldValue.serverTimestamp() });
    const expense = kind.collection === 'expenses';
    recordAudit(tx, { actorUid: 'system' }, orgId, {
      // Written out, not taken from the kind: the audit test reads every action from the source.
      action:
        kind.collection === 'leaveRequests'
          ? 'leave.escalate'
          : kind.collection === 'shortLeaves'
            ? 'leave.shortEscalate'
            : kind.collection === 'compOffs'
              ? 'leave.compOffEscalate'
              : expense
                ? 'expense.escalate'
                : 'attendance.correctionEscalate',
      entityType: expense ? 'expense' : 'employee',
      entityId: expense ? req.id : (data.employeeId as string),
      branchId: (data.branchId as string | null | undefined) ?? null,
      after: { requestId: req.id, managerId: line.managerId, managerName: line.managerName, escalateAt: line.escalateAt.toDate().toISOString() },
    });
    return { escalated: data };
  });
}

/** Everyone who decides where the request is decided (head office: across every branch), but the person themselves. */
async function decidersFor(orgId: string, kind: LineKind, r: DocumentData): Promise<string[]> {
  const branchId = decidedAt(kind.collection, r);
  const uids = branchId ? await holdersAt(orgId, branchId, kind.perm) : await holdersInOrg(orgId, kind.perm);
  return uids.filter((u) => u !== askerOf(kind.collection, r).uid);
}

/**
 * The approval line in one organization: reminds managers whose requests are near their hours and tells everyone who
 * may decide a request whose manager didn't. Leaves alone a request where its module is off at the branch. Safe to
 * run again: each step is recorded on the request, and each notice has a fixed key.
 */
export async function lineSweepOrg(orgId: string, nowMs = Date.now(), gates: Partial<Record<ModuleKey, ReturnType<typeof jobGate>>> = {}) {
  await primeNotifySettings(orgId);
  const out = { reminded: 0, escalated: 0, failed: 0 };
  for (const kind of LINE_KINDS) {
    const on = (gates[kind.module] ??= jobGate(kind.module));
    const found = await db.collection(`orgs/${orgId}/${kind.collection}`).where('status', '==', kind.waiting).where('line.next', '<=', Timestamp.fromMillis(nowMs)).limit(300).get();
    const due = (await Promise.all(found.docs.map(async (d) => ((await on(orgId, (d.get('branchId') as string | null) ?? null)) ? d : null)))).filter((d) => d !== null);
    await inChunks(due, 8, async (d) => {
      try {
        const r = await stepOne(orgId, kind, d.id, nowMs);
        if (r === 'REMINDED') out.reminded += 1;
        else if (r) {
          out.escalated += 1;
          const data = r.escalated;
          const people = await decidersFor(orgId, kind, data);
          await notifyNew(
            people.map((uid) => ({
              uid,
              notice: {
                orgId,
                kind: 'approval.escalated' as const,
                title: `${askerOf(kind.collection, data).name}'s ${inSentence(kind.collection, data)} waits for a decision`,
                body: `${String((data.line as StoredLine).managerName)} didn't decide it in time, so anyone who approves at the branch may.`,
                link: kind.link,
                key: `escalate_${d.id}`,
                branchId: (data.branchId as string | null | undefined) ?? null,
              },
            })),
          );
        }
      } catch (e) {
        out.failed += 1;
        logger.error(`approval-line: ${d.ref.path} failed`, { job: 'approval-line', orgId, error: e instanceof Error ? e.message : String(e) });
      }
    });
  }
  return out;
}

/** Hourly, for every active organization (scheduled `staffHourly`, functions/src/index.ts). */
export async function runApprovalLine(nowMs = Date.now()) {
  const total = { reminded: 0, escalated: 0, failed: 0 };
  const swept = await sweep(
    'approval-line',
    db.collection('orgs').where('status', '==', 'ACTIVE'),
    async (org) => {
      const r = await lineSweepOrg(org.id, nowMs);
      total.reminded += r.reminded;
      total.escalated += r.escalated;
      total.failed += r.failed;
      return r.reminded + r.escalated > 0;
    },
    { concurrency: 2 },
  );
  const summary = { orgs: swept.processed, ...total };
  (summary.failed ? logger.warn : logger.info)(`approval-line: ${summary.reminded} reminded, ${summary.escalated} escalated`, { job: 'approval-line', ...summary });
  return summary;
}
