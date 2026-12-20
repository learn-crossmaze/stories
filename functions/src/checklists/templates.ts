// Checklist templates and branch schedules (docs/BRANCH_OPS.md §2). A template is the organization's (made by those
// who set checklists at every branch) or one branch's own (made by those who set that branch's); a schedule says
// when a branch fills one in. Editing either leaves runs already started alone: a run keeps a copy of its items.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { doerOf, readActiveBranch, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import {
  FREQUENCIES,
  KINDS,
  MAX_ITEMS,
  type Schedule,
  schedulesCol,
  scheduleView,
  STANDARD_ITEMS,
  type Template,
  templatesCol,
  templateView,
  WEEKDAYS,
} from './model.js';

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

// ------------------------------------------------------------------ templates

/** The templates a branch's schedules may use (the organization's and its own), and the ready-made items by kind. */
export const templates = query('checklists-templates', z.strictObject({ orgId: id, branchId: id, archived: z.boolean().default(false) }), async ({ actor, input }) => {
  await actor.require('checklists.manage', input.orgId, input.branchId);
  const everywhere = await actor.can('checklists.manage', input.orgId, ALL_BRANCHES);
  const [shared, own] = await Promise.all([templatesCol(input.orgId).where('branchId', '==', null).get(), templatesCol(input.orgId).where('branchId', '==', input.branchId).get()]);
  const docs = [...shared.docs, ...own.docs];
  return {
    everywhere,
    standard: STANDARD_ITEMS,
    templates: docs
      .filter((d) => input.archived || d.get('status') === 'ACTIVE')
      .map((d) => ({ ...templateView(d), branchId: (d.get('branchId') as string | null) ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
});

const itemSchema = z.strictObject({
  /** An item already on the template keeps its key; a new one leaves it out. */
  key: id.optional(),
  label: z.string().trim().min(2, 'Say what is checked.').max(160),
  needsPhoto: z.boolean().default(false),
});

const saveTemplateSchema = z.strictObject({
  orgId: id,
  /** null: a new template. */
  checklistId: id.nullable(),
  /** The branch it belongs to; null: every branch's (set by those who set checklists at every branch). */
  branchId: id.nullable(),
  name: z.string().trim().min(2, 'Give the checklist a name.').max(80),
  kind: z.enum(KINDS),
  items: z.array(itemSchema).min(1, 'Add at least one item.').max(MAX_ITEMS, `A checklist has at most ${MAX_ITEMS} items.`),
});

/** Who may change a template: those who set checklists where it applies. */
async function requireOwner(actor: Actor, orgId: string, branchId: string | null, tx: FirebaseFirestore.Transaction) {
  await actor.require('checklists.manage', orgId, branchId ?? ALL_BRANCHES, tx);
}

/** Makes or changes a template. */
export const saveTemplate = command('checklists-saveTemplate', saveTemplateSchema, async ({ actor, input, requestId }, tx) => {
  const ref = input.checklistId ? templatesCol(input.orgId).doc(input.checklistId) : templatesCol(input.orgId).doc();
  const before = input.checklistId ? await tx.get(ref) : null;
  if (before && !before.exists) throw errors.notFound('Checklist');
  const old = before?.data() as (Template & { branchId: string | null }) | undefined;
  if (old) {
    await requireOwner(actor, input.orgId, old.branchId ?? null, tx);
    if ((old.branchId ?? null) !== input.branchId) throw errors.invalid("A checklist stays with the branch (or every branch) it was made for.", 'branchId');
    if (old.status !== 'ACTIVE') throw errors.conflict('NOT_OPEN', 'This checklist is archived.');
  } else {
    await requireOwner(actor, input.orgId, input.branchId, tx);
    if (input.branchId) await readActiveBranch(tx, input.orgId, input.branchId);
  }
  const known = new Set((old?.items ?? []).map((i) => i.key));
  const used = new Set<string>();
  let next = (old?.items ?? []).reduce((n, i) => Math.max(n, Number(i.key.replace('i', '')) || 0), 0);
  const items = input.items.map((i) => {
    let key = i.key && known.has(i.key) && !used.has(i.key) ? i.key : '';
    if (!key) key = `i${++next}`;
    used.add(key);
    return { key, label: i.label, needsPhoto: i.needsPhoto };
  });
  const by = doerOf(actor);
  const data = { name: input.name, kind: input.kind, items, branchId: input.branchId, updatedBy: by, updatedAt: FieldValue.serverTimestamp() };
  if (old) tx.update(ref, data);
  else tx.create(ref, { ...data, status: 'ACTIVE', createdAt: FieldValue.serverTimestamp() });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'checklist.saveTemplate',
    entityType: 'checklistTemplate',
    entityId: ref.id,
    branchId: input.branchId,
    before: old ? { name: old.name, kind: old.kind, items: old.items.length } : null,
    after: { name: input.name, kind: input.kind, items: items.length, photos: items.filter((i) => i.needsPhoto).length },
  });
  return { checklistId: ref.id };
});

/** Archives a template no schedule uses any more (its runs keep their copy). */
export const archiveTemplate = command('checklists-archiveTemplate', z.strictObject({ orgId: id, checklistId: id }), async ({ actor, input, requestId }, tx) => {
  const ref = templatesCol(input.orgId).doc(input.checklistId);
  const [snap, using] = await Promise.all([tx.get(ref), tx.get(schedulesCol(input.orgId).where('checklistId', '==', input.checklistId).where('status', '==', 'ACTIVE').limit(1))]);
  if (!snap.exists) throw errors.notFound('Checklist');
  const t = snap.data() as Template & { branchId: string | null };
  await requireOwner(actor, input.orgId, t.branchId ?? null, tx);
  if (t.status !== 'ACTIVE') throw errors.conflict('NOT_OPEN', 'This checklist is already archived.');
  if (!using.empty) throw errors.conflict('RECORD_IN_USE', 'A branch still has this checklist on its schedule. Pause or change that schedule first.');
  tx.update(ref, { status: 'ARCHIVED', updatedBy: doerOf(actor), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'checklist.archiveTemplate',
    entityType: 'checklistTemplate',
    entityId: ref.id,
    branchId: t.branchId ?? null,
    before: { status: t.status },
    after: { status: 'ARCHIVED' },
  });
  return { checklistId: ref.id };
});

// ------------------------------------------------------------------ schedules

/** A branch's schedules. */
export const schedules = query('checklists-schedules', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('checklists.manage', input.orgId, input.branchId);
  const snap = await schedulesCol(input.orgId).where('branchId', '==', input.branchId).get();
  return { schedules: snap.docs.map(scheduleView) };
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time (HH:MM)');

const saveScheduleSchema = z
  .strictObject({
    orgId: id,
    branchId: id,
    /** null: a new schedule. */
    scheduleId: id.nullable(),
    checklistId: id,
    frequency: z.enum(FREQUENCIES),
    weekdays: z.array(z.enum(WEEKDAYS)).max(7).default([]),
    monthDay: z.number().int().min(1).max(28).nullable().default(null),
    dueBy: hhmm,
    status: z.enum(['ACTIVE', 'PAUSED']).default('ACTIVE'),
  })
  .superRefine((v, ctx) => {
    if (v.frequency === 'WEEKLY' && v.weekdays.length === 0) ctx.addIssue({ code: 'custom', path: ['weekdays'], message: 'Choose the days of the week.' });
    if (v.frequency === 'MONTHLY' && v.monthDay === null) ctx.addIssue({ code: 'custom', path: ['monthDay'], message: 'Choose the date of the month (1 to 28).' });
  });

/** Whether an edit changes which checklist is due or on which days (its time of day alone does not). */
function changesWhen(old: Schedule, next: z.infer<typeof saveScheduleSchema>) {
  const days = (w: readonly string[]) => [...new Set(w)].sort().join(',');
  if (old.checklistId !== next.checklistId || old.frequency !== next.frequency) return true;
  if (next.frequency === 'WEEKLY') return days(old.weekdays) !== days(next.weekdays);
  return next.frequency === 'MONTHLY' && old.monthDay !== next.monthDay;
}

/** Adds or changes a branch's schedule of a checklist (a run already started keeps its items and time). */
export const saveSchedule = command('checklists-saveSchedule', saveScheduleSchema, async ({ actor, input, requestId }, tx) => {
  await actor.require('checklists.manage', input.orgId, input.branchId, tx);
  const ref = input.scheduleId ? schedulesCol(input.orgId).doc(input.scheduleId) : schedulesCol(input.orgId).doc();
  const [before, template] = await Promise.all([input.scheduleId ? tx.get(ref) : Promise.resolve(null), tx.get(templatesCol(input.orgId).doc(input.checklistId))]);
  await readActiveBranch(tx, input.orgId, input.branchId);
  if (before && !before.exists) throw errors.notFound('Schedule');
  const old = before?.data() as Schedule | undefined;
  if (old && old.branchId !== input.branchId) throw errors.notFound('Schedule');
  const t = template.data() as (Template & { branchId: string | null }) | undefined;
  if (!t || (t.branchId && t.branchId !== input.branchId)) throw errors.invalid('Choose one of the checklists for this branch.', 'checklistId');
  if (t.status !== 'ACTIVE' && input.status === 'ACTIVE') throw errors.invalid('That checklist is archived. Choose another.', 'checklistId');
  const data = {
    branchId: input.branchId,
    checklistId: input.checklistId,
    frequency: input.frequency,
    weekdays: input.frequency === 'WEEKLY' ? [...new Set(input.weekdays)] : [],
    monthDay: input.frequency === 'MONTHLY' ? input.monthDay : null,
    dueBy: input.dueBy,
    status: input.status,
    // A day before it was (again) on the schedule, or before it was last changed, is never counted as missed: the
    // missed-days job judges past days by the settings as they are now, which may not be those in force then.
    activeFrom: input.status === 'ACTIVE' && (old?.status !== 'ACTIVE' || changesWhen(old, input)) ? todayIST() : (old?.activeFrom ?? todayIST()),
    updatedBy: doerOf(actor),
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (old) tx.update(ref, data);
  else tx.create(ref, { ...data, createdAt: FieldValue.serverTimestamp() });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'checklist.saveSchedule',
    entityType: 'checklistSchedule',
    entityId: ref.id,
    branchId: input.branchId,
    before: old ? { checklistId: old.checklistId, frequency: old.frequency, weekdays: old.weekdays, monthDay: old.monthDay, dueBy: old.dueBy, status: old.status } : null,
    after: { checklistId: data.checklistId, frequency: data.frequency, weekdays: data.weekdays, monthDay: data.monthDay, dueBy: data.dueBy, status: data.status },
  });
  return { scheduleId: ref.id };
});
