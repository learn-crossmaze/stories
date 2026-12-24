// Branch checklists (docs/BRANCH_OPS.md §2, docs/FACILITY.md §8): the organization's templates (opening, closing,
// monthly safety, the library's and its own), each branch's schedules of those filled in at a time of day, the periods of
// those that come due by themselves (D163), and the run of each day or period, with its photos.
import { randomUUID } from 'node:crypto';

import { type DocumentSnapshot, FieldValue, type Timestamp, type Transaction } from 'firebase-admin/firestore';
import { discardFile, placeIsFree, readUpload, savedAs, storedFile, type Upload } from '../cashbook/files.js';
import type { Doer, Receipt } from '../cashbook/model.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { filePath } from '../core/files.js';
import { type Actor, ALL_BRANCHES, coversBranch, type Membership } from '../core/rbac.js';
import { dateKeyIST } from '../core/time.js';
import { saveFile } from '../core/storage.js';
import type { ChecklistRunStatus } from '../machines/branchOps.js';
import type { PeriodFrequency } from './periods.js';

export const templatesCol = (orgId: string) => db.collection(`orgs/${orgId}/checklistTemplates`);
export const schedulesCol = (orgId: string) => db.collection(`orgs/${orgId}/checklistSchedules`);
export const runsCol = (orgId: string) => db.collection(`orgs/${orgId}/checklistRuns`);
export const runPhotosCol = (orgId: string, runId: string) => db.collection(`orgs/${orgId}/checklistRuns/${runId}/photos`);
/** A run is its schedule's for one day: the id makes a second start of the same day the same run. */
export const runIdOf = (scheduleId: string, day: string) => `${scheduleId}__${day}`;
/** A period run is its checklist's at one branch for one period (D163): one run, however often it is started. */
export const periodRunIdOf = (checklistId: string, branchId: string, periodKey: string) => `${checklistId}__${branchId}__${periodKey}`;
/** Per branch: checklists sent on time, late and missed, by the day they were due, in all and per checklist (D163). */
export const summaryRef = (orgId: string, branchId: string) => db.doc(`orgs/${orgId}/checklistSummary/${branchId}`);
/** How long the summary keeps a day (Compliance looks back 90 days at most). */
export const SUMMARY_DAYS = 120;

export const KINDS = ['OPENING', 'CLOSING', 'MONTHLY_SAFETY', 'CUSTOM'] as const;
export type ChecklistKind = (typeof KINDS)[number];
export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** The most items one checklist has. */
export const MAX_ITEMS = 60;

export interface Item {
  /** Stays the same when the template is edited, so a run's answers keep their item. */
  key: string;
  label: string;
  needsPhoto: boolean;
  /** The heading it is shown under ('' or absent: none; templates from before 2026-12-24 have none). */
  section?: string;
}

export interface Template {
  name: string;
  kind: ChecklistKind;
  items: Item[];
  status: 'ACTIVE' | 'ARCHIVED';
  updatedBy: Doer;
  /** The branch whose own it is; null: the organization's. */
  branchId: string | null;
  /** What it is for, in a line. */
  about?: string;
  /** How often it comes due by itself (D163); null or absent: filled in on each branch's schedule, at a time of day. */
  frequency?: PeriodFrequency | null;
  /** Days after its due day it is still accepted, marked late, before it is missed. */
  graceDays?: number;
  /** A second person reviews each sending (accepts it or sends it back). */
  review?: boolean;
  /** The roles that fill it in (empty: everyone who fills in the branch's checklists). */
  fillRoles?: string[];
  /** The roles that review it (empty: everyone who reviews the branch's checklists). */
  reviewRoles?: string[];
  /** Where a period checklist of the organization's runs: branch ids, or ['*'] for every branch. */
  branches?: string[];
  /** The facility task category its Not OK items' task gets. */
  category?: string;
  /** The day it started counting where it runs (made, or switched to a period or to another frequency): earlier periods are never asked for. */
  activeFrom?: string;
  /**
   * Per entry of `branches` (a branch id, or '*'), the day it started counting there: a branch added later starts on
   * the day it was added, and the branches it already ran at keep their day (D163). Absent: `activeFrom` for all.
   */
  branchFrom?: Record<string, string>;
}

export interface Schedule {
  branchId: string;
  checklistId: string;
  frequency: Frequency;
  /** For WEEKLY: the days of the week it is due. */
  weekdays: Weekday[];
  /** For MONTHLY: the date of the month it is due (1 to 28, so every month has it). */
  monthDay: number | null;
  /** The time of day (IST, HH:MM) it should be submitted by; after it a run is late. */
  dueBy: string;
  status: 'ACTIVE' | 'PAUSED';
  /** The day it was last put on the schedule (made, or switched on again): days before it are never missed. */
  activeFrom: string;
  updatedBy: Doer;
}

export const ANSWERS = ['OK', 'NOT_OK', 'NA'] as const;
export type AnswerValue = (typeof ANSWERS)[number];

/** An item's answer (D163): OK, Not OK or N/A with a note (needed for Not OK and N/A). */
export interface Answer {
  answer: AnswerValue;
  note: string;
}
/** How a run sent before 2026-12-24 kept an answer: ticked, or not with the reason. */
export interface OldAnswer {
  done: boolean;
  note: string;
}
/** An answer either way, read as OK or Not OK. */
export const answerOf = (a: Answer | OldAnswer | null | undefined): Answer | null => (!a ? null : 'answer' in a ? a : { answer: a.done ? 'OK' : 'NOT_OK', note: a.note });

export interface Review {
  by: Doer;
  at: FirebaseFirestore.Timestamp;
  decision: 'ACCEPTED' | 'RETURNED';
  note: string;
}

export interface Run {
  branchId: string;
  /** The schedule it was filled in under; null for a period run. */
  scheduleId: string | null;
  checklistId: string;
  name: string;
  kind: ChecklistKind;
  /** The day it is due (a schedule's day; a period's due day). */
  day: string;
  /** A schedule's time of day; null for a period run. */
  dueBy: string | null;
  /** A period run's frequency, period and last day it is accepted (D163). */
  frequency?: PeriodFrequency | null;
  periodKey?: string | null;
  periodLabel?: string | null;
  periodStart?: string | null;
  lastDay?: string | null;
  /** A copy of the template's items when the run started: editing the template later leaves it alone. */
  items: Item[];
  /** The photo kept for an item, by its key (the latest one). */
  photos: Record<string, string>;
  photoCount: number;
  answers: Record<string, Answer | OldAnswer> | null;
  /** Answers saved as one goes, before it is sent. */
  draft?: Record<string, Answer> | null;
  /** "Any other feedback or observation". */
  observations?: string;
  status: ChecklistRunStatus;
  late: boolean;
  startedBy: Doer | null;
  submittedBy: Doer | null;
  submittedAt: FirebaseFirestore.Timestamp | null;
  /** When it was first sent: its lateness and its count in the summary stay with that sending. */
  firstSentAt?: FirebaseFirestore.Timestamp | null;
  /** Copied from the checklist when the run started. */
  review?: boolean;
  fillRoles?: string[];
  reviewRoles?: string[];
  category?: string | null;
  /** The last review (accepted, or sent back with what to correct). */
  reviewed?: Review | null;
  /** The facility task its Not OK items raised (one per run), and the items on it. */
  taskId?: string | null;
  taskNumber?: string | null;
  taskItemKeys?: string[];
}

export interface RunPhoto extends Receipt {
  itemKey: string;
  by: Doer;
}

/** Ready-made items for each kind of checklist, offered when a template is made (staff change them freely). */
export const STANDARD_ITEMS: Record<ChecklistKind, { label: string; needsPhoto: boolean }[]> = {
  OPENING: [
    { label: 'Shutter and main door opened; locks checked for damage', needsPhoto: false },
    { label: 'Lights, fans and air conditioning switched on and working', needsPhoto: false },
    { label: 'Counter computer, scanner and printer on and signed in', needsPhoto: false },
    { label: 'Floor and reading area clean', needsPhoto: true },
    { label: 'Returns box emptied', needsPhoto: false },
    { label: 'Cash drawer counted against yesterday’s close', needsPhoto: false },
  ],
  CLOSING: [
    { label: 'Books returned today shelved or set aside to shelve', needsPhoto: false },
    { label: 'Cash counted and the day closed in Cash at branch', needsPhoto: false },
    { label: 'Computers, printer and air conditioning switched off', needsPhoto: false },
    { label: 'Windows shut and back door locked', needsPhoto: false },
    { label: 'Shutter down and locked', needsPhoto: true },
  ],
  MONTHLY_SAFETY: [
    { label: 'Fire extinguishers in place, pressure in the green, not past their date', needsPhoto: true },
    { label: 'First-aid box stocked', needsPhoto: false },
    { label: 'Emergency exit clear and opens freely', needsPhoto: true },
    { label: 'No loose wiring or overloaded sockets', needsPhoto: false },
    { label: 'Shelves fixed firmly to the wall', needsPhoto: false },
    { label: 'CCTV recording and showing the right time', needsPhoto: false },
  ],
  CUSTOM: [],
};

/** The day of the week of a date (YYYY-MM-DD). */
export const weekdayOf = (day: string): Weekday => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];

/** Whether a schedule has its checklist due on a day. */
export function dueOn(s: Pick<Schedule, 'frequency' | 'weekdays' | 'monthDay' | 'status'>, day: string): boolean {
  if (s.status !== 'ACTIVE') return false;
  if (s.frequency === 'DAILY') return true;
  if (s.frequency === 'WEEKLY') return s.weekdays.includes(weekdayOf(day));
  return Number(day.slice(8, 10)) === s.monthDay;
}

/** When a day's run should be in by: its time on that day, in India. */
export const dueAt = (day: string, dueBy: string) => new Date(`${day}T${dueBy}:00+05:30`);

/** Whether the caller fills in (or sets) a branch's checklists; resolves to whether they set them. */
export async function requireFiller(actor: Actor, orgId: string, branchId: string, tx?: Transaction): Promise<boolean> {
  if (await actor.can('checklists.manage', orgId, branchId, tx)) return true;
  if (await actor.can('checklists.fill', orgId, branchId, tx)) return false;
  throw errors.forbidden();
}

export async function readRun(tx: Transaction, orgId: string, runId: string) {
  const snap = await tx.get(runsCol(orgId).doc(runId));
  if (!snap.exists) throw errors.notFound('Checklist');
  return { snap, run: snap.data() as Run };
}

const iso = (t: FirebaseFirestore.Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

/** The moment a run turns late: a schedule's time on its day, or the end of a period's due day, in India. */
export const lateAfter = (r: Pick<Run, 'day' | 'dueBy'>) => (r.dueBy ? dueAt(r.day, r.dueBy) : new Date(`${r.day}T23:59:59.999+05:30`));

/** Whether a run is open for filling in (OPEN, or sent back to be corrected). */
export const isFillable = (s: ChecklistRunStatus) => s === 'OPEN' || s === 'RETURNED';

/** A run as the console shows it (`now` marks one still open past its time as late). */
export function runView(d: DocumentSnapshot, now = new Date()) {
  const r = d.data() as Run;
  const answers = r.answers ? Object.fromEntries(Object.entries(r.answers).map(([k, a]) => [k, answerOf(a)!])) : null;
  return {
    runId: d.id,
    branchId: r.branchId,
    scheduleId: r.scheduleId ?? null,
    checklistId: r.checklistId,
    name: r.name,
    kind: r.kind,
    day: r.day,
    dueBy: r.dueBy ?? null,
    frequency: r.frequency ?? null,
    periodKey: r.periodKey ?? null,
    periodLabel: r.periodLabel ?? null,
    lastDay: r.lastDay ?? null,
    items: r.items,
    photos: r.photos ?? {},
    answers,
    draft: r.draft ?? null,
    observations: r.observations ?? '',
    status: r.status,
    late: r.late || (r.status === 'OPEN' && now > lateAfter(r)),
    review: r.review ?? false,
    reviewed: r.reviewed ? { by: r.reviewed.by, at: iso(r.reviewed.at), decision: r.reviewed.decision, note: r.reviewed.note } : null,
    taskId: r.taskId ?? null,
    taskNumber: r.taskNumber ?? null,
    startedBy: r.startedBy,
    submittedBy: r.submittedBy,
    submittedAt: iso(r.submittedAt),
  };
}

export const templateView = (d: DocumentSnapshot) => {
  const t = d.data() as Template;
  return {
    checklistId: d.id,
    name: t.name,
    kind: t.kind,
    items: t.items.map((i) => ({ ...i, section: i.section ?? '' })),
    status: t.status,
    branchId: t.branchId ?? null,
    about: t.about ?? '',
    frequency: t.frequency ?? null,
    graceDays: t.graceDays ?? 0,
    review: t.review ?? false,
    fillRoles: t.fillRoles ?? [],
    reviewRoles: t.reviewRoles ?? [],
    branches: t.branches ?? (t.branchId ? [t.branchId] : []),
    category: t.category ?? null,
  };
};

/** Where a period checklist runs: its own branch, or the organization's chosen branches (['*']: all of them). */
export const runsAt = (t: Pick<Template, 'branchId' | 'branches' | 'frequency' | 'status'>, branchId: string) =>
  !!t.frequency && t.status === 'ACTIVE' && (t.branchId ? t.branchId === branchId : coversBranch(t.branches ?? [], branchId));

/** The day a period checklist started counting at a branch, by its template alone (null: it never did). */
export const templateStartAt = (t: Pick<Template, 'activeFrom' | 'branchFrom'>, branchId: string): string | null => t.branchFrom?.[branchId] ?? t.branchFrom?.[ALL_BRANCHES] ?? t.activeFrom ?? null;

const dayOf = (v: unknown) => (v && typeof (v as Timestamp).toDate === 'function' ? dateKeyIST((v as Timestamp).toDate()) : null);
const latest = (days: (string | null | undefined)[]) => days.reduce<string | null>((a, d) => (d && (!a || d > a) ? d : a), null);

/**
 * The first day a branch's checklists count (D163): the day it was opened or last brought back, and the last day the
 * morning job found Branch checklists switched off there (`lastOffDay` on its summary). Days before are never asked
 * for nor missed: nobody could have filled them in there.
 */
export const branchCountsFrom = (branch: DocumentSnapshot, summary: DocumentSnapshot | null): string | null =>
  latest([dayOf(branch.get('createdAt')), dayOf(branch.get('restoredAt')), (summary?.get('lastOffDay') as string | undefined) ?? null]);

/** The first period due day a checklist asks for at a branch: the later of its own start there and the branch's. */
export const sinceAt = (t: Pick<Template, 'activeFrom' | 'branchFrom'>, branchId: string, branchFrom: string | null, today: string): string =>
  latest([templateStartAt(t, branchId) ?? today, branchFrom])!;

/** Whether a membership holds one of a list of roles (ready-made or the organization's own). */
export const holdsRole = (m: Pick<Membership, 'roles' | 'customRoles'> | null, roles: readonly string[]) => {
  const held = new Set<string>([...(m?.roles ?? []), ...(m?.customRoles ?? [])]);
  return roles.some((r) => held.has(r));
};

/**
 * Whether the caller may fill in a run: those who fill in (or set) the branch's checklists and, where the checklist
 * names who fills it, hold one of those roles (those who set the branch's checklists always may).
 */
export async function requireRunFiller(actor: Actor, orgId: string, run: Pick<Run, 'branchId' | 'fillRoles'>, tx?: Transaction): Promise<void> {
  const manager = await requireFiller(actor, orgId, run.branchId, tx);
  if (manager || !run.fillRoles?.length || actor.isSuperAdmin) return;
  if (!holdsRole(await actor.membership(orgId, tx), run.fillRoles)) throw errors.forbidden('This checklist is filled in by other roles.');
}

/**
 * Whether the caller may review a run: `checklists.review` at its branch and, where the checklist names who reviews it,
 * one of those roles. Never the person who sent it (checked by the action).
 */
export async function mayReview(actor: Actor, orgId: string, run: Pick<Run, 'branchId' | 'reviewRoles'>, tx?: Transaction): Promise<boolean> {
  if (!(await actor.can('checklists.review', orgId, run.branchId, tx))) return false;
  if (!run.reviewRoles?.length || actor.isSuperAdmin) return true;
  return holdsRole(await actor.membership(orgId, tx), run.reviewRoles);
}

/**
 * Counts a run decided (sent on time or late, or missed) in its branch's summary: increments, no read. It is counted
 * under the day it was due, or the day it was sent when that is earlier (a quarter's checklist sent in its first month
 * counts now, not at the quarter's end).
 */
export function countRun(tx: Transaction, orgId: string, r: Pick<Run, 'branchId' | 'day' | 'checklistId'>, outcome: 'onTime' | 'late' | 'missed', today: string) {
  const one = FieldValue.increment(1);
  const day = r.day < today ? r.day : today;
  tx.set(
    summaryRef(orgId, r.branchId),
    { branchId: r.branchId, days: { [day]: { [outcome]: one, by: { [r.checklistId]: { [outcome]: one } } } }, updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
}

export const scheduleView = (d: DocumentSnapshot) => {
  const s = d.data() as Schedule;
  return { scheduleId: d.id, branchId: s.branchId, checklistId: s.checklistId, frequency: s.frequency, weekdays: s.weekdays, monthDay: s.monthDay, dueBy: s.dueBy, status: s.status };
};

/** Saves a photo for an item before the transaction (the command's prepare step); a PDF is refused. */
export async function stagePhoto(orgId: string, runId: string, upload: Upload): Promise<Receipt & { photoId: string }> {
  const read = readUpload(upload);
  if (!read.type.startsWith('image/')) throw errors.invalid('Upload a photo (JPEG or PNG).', 'photo');
  const photoId = `p-${randomUUID()}`;
  const path = filePath('checklistPhoto', { orgId, runId, file: `${photoId}.${read.ext}` });
  await placeIsFree(path);
  const saved = await saveFile(path, read.bytes, savedAs(read));
  return { ...storedFile(saved, upload, read), photoId };
}

export const discardPhoto = (staged: (Receipt & { photoId: string }) | null | undefined) => discardFile(staged);
