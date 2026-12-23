// Branch checklists (docs/BRANCH_OPS.md §2): the organization's templates (opening, closing, monthly safety, its own),
// each branch's schedules of them, and the run of a schedule for each day it is due, with its photos.
import { randomUUID } from 'node:crypto';

import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { discardFile, placeIsFree, readUpload, savedAs, storedFile, type Upload } from '../cashbook/files.js';
import type { Doer, Receipt } from '../cashbook/model.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { filePath } from '../core/files.js';
import type { Actor } from '../core/rbac.js';
import { saveFile } from '../core/storage.js';
import type { ChecklistRunStatus } from '../machines/branchOps.js';

export const templatesCol = (orgId: string) => db.collection(`orgs/${orgId}/checklistTemplates`);
export const schedulesCol = (orgId: string) => db.collection(`orgs/${orgId}/checklistSchedules`);
export const runsCol = (orgId: string) => db.collection(`orgs/${orgId}/checklistRuns`);
export const runPhotosCol = (orgId: string, runId: string) => db.collection(`orgs/${orgId}/checklistRuns/${runId}/photos`);
/** A run is its schedule's for one day: the id makes a second start of the same day the same run. */
export const runIdOf = (scheduleId: string, day: string) => `${scheduleId}__${day}`;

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
}

export interface Template {
  name: string;
  kind: ChecklistKind;
  items: Item[];
  status: 'ACTIVE' | 'ARCHIVED';
  updatedBy: Doer;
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

export interface Answer {
  done: boolean;
  note: string;
}

export interface Run {
  branchId: string;
  scheduleId: string;
  checklistId: string;
  name: string;
  kind: ChecklistKind;
  day: string;
  dueBy: string;
  /** A copy of the template's items when the run started: editing the template later leaves it alone. */
  items: Item[];
  /** The photo kept for an item, by its key (the latest one). */
  photos: Record<string, string>;
  photoCount: number;
  answers: Record<string, Answer> | null;
  status: ChecklistRunStatus;
  late: boolean;
  startedBy: Doer | null;
  submittedBy: Doer | null;
  submittedAt: FirebaseFirestore.Timestamp | null;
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

/** A run as the console shows it (`now` marks one still open past its time as late). */
export function runView(d: DocumentSnapshot, now = new Date()) {
  const r = d.data() as Run;
  return {
    runId: d.id,
    branchId: r.branchId,
    scheduleId: r.scheduleId,
    checklistId: r.checklistId,
    name: r.name,
    kind: r.kind,
    day: r.day,
    dueBy: r.dueBy,
    items: r.items,
    photos: r.photos ?? {},
    answers: r.answers,
    status: r.status,
    late: r.late || (r.status === 'OPEN' && now > dueAt(r.day, r.dueBy)),
    startedBy: r.startedBy,
    submittedBy: r.submittedBy,
    submittedAt: iso(r.submittedAt),
  };
}

export const templateView = (d: DocumentSnapshot) => {
  const t = d.data() as Template;
  return { checklistId: d.id, name: t.name, kind: t.kind, items: t.items, status: t.status };
};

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
