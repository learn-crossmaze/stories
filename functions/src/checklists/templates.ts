// Checklist templates and branch schedules (docs/BRANCH_OPS.md §2, docs/FACILITY.md §8). A template is the
// organization's (made by those who set checklists at every branch) or one branch's own (made by those who set that
// branch's). It is filled in either on each branch's schedule at a time of day (opening, closing), or comes due by
// itself every day, week, month, quarter, half-year or year with grace days at the branches it runs at (D163), with
// headings over its items, who fills it in and whether a second person reviews it. Editing either leaves runs already
// started alone: a run keeps a copy of its items.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { doerOf, readActiveBranch, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { ROLES } from '../generated/rbac.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { type Actor, ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { LIBRARY } from './library.js';
import {
  FREQUENCIES,
  KINDS,
  MAX_ITEMS,
  type Run,
  runsCol,
  type Schedule,
  schedulesCol,
  scheduleView,
  STANDARD_ITEMS,
  type Template,
  templatesCol,
  templateStartAt,
  templateView,
  WEEKDAYS,
} from './model.js';
import { lastChanceOf, MAX_GRACE_DAYS, PERIOD_FREQUENCIES } from './periods.js';

/** The ready-made roles a checklist may name: those held at a branch (a Super Admin is not on a branch's staff). */
const BRANCH_ROLES = (Object.keys(ROLES) as (keyof typeof ROLES)[]).filter((r) => ROLES[r].scope !== 'platform');
/** The most roles a checklist names for filling it in, and for reviewing it. */
const MAX_ROLES = 20;

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

// ------------------------------------------------------------------ templates

/**
 * The templates a branch may use (the organization's and its own), the ready-made items by kind, the library's
 * starting checklists, and the roles a checklist may name for filling it in and reviewing it.
 */
export const templates = query('checklists-templates', z.strictObject({ orgId: id, branchId: id, archived: z.boolean().default(false) }), async ({ actor, input }) => {
  await actor.require('checklists.manage', input.orgId, input.branchId);
  const everywhere = await actor.can('checklists.manage', input.orgId, ALL_BRANCHES);
  const [shared, own, customs, everyOrg] = await Promise.all([
    templatesCol(input.orgId).where('branchId', '==', null).get(),
    templatesCol(input.orgId).where('branchId', '==', input.branchId).get(),
    db.collection('roles').where('orgId', '==', input.orgId).get(),
    db.collection('roles').where('orgId', '==', null).get(),
  ]);
  const docs = [...shared.docs, ...own.docs];
  return {
    everywhere,
    standard: STANDARD_ITEMS,
    library: LIBRARY,
    roles: [
      ...BRANCH_ROLES.map((r) => ({ id: r as string, label: ROLES[r].label })),
      ...[...customs.docs, ...everyOrg.docs]
        .filter((d) => d.get('status') === 'ACTIVE')
        .map((d) => ({ id: d.id, label: d.get('name') as string }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    ],
    templates: docs
      .filter((d) => input.archived || d.get('status') === 'ACTIVE')
      .map(templateView)
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
});

const itemSchema = z.strictObject({
  /** An item already on the template keeps its key; a new one leaves it out. */
  key: id.optional(),
  label: z.string().trim().min(2, 'Say what is checked.').max(160),
  needsPhoto: z.boolean().default(false),
  /** The heading it is shown under ('' none). */
  section: z.string().trim().max(60).default(''),
});

const rolesField = z.array(z.string().trim().min(1).max(64)).max(MAX_ROLES).default([]);

const saveTemplateSchema = z
  .strictObject({
    orgId: id,
    /** null: a new template. */
    checklistId: id.nullable(),
    /** The branch it belongs to; null: every branch's (set by those who set checklists at every branch). */
    branchId: id.nullable(),
    name: z.string().trim().min(2, 'Give the checklist a name.').max(80),
    kind: z.enum(KINDS),
    about: z.string().trim().max(300).default(''),
    /** null: filled in on each branch's schedule, at a time of day; else it comes due by itself (D163). */
    frequency: z.enum(PERIOD_FREQUENCIES).nullable().default(null),
    graceDays: z.number().int().min(0).max(MAX_GRACE_DAYS).default(0),
    review: z.boolean().default(false),
    fillRoles: rolesField,
    reviewRoles: rolesField,
    /** Where an organization's period checklist runs: branch ids, or ['*'] for every branch (a branch's own runs there). */
    branches: z
      .array(z.union([id, z.literal(ALL_BRANCHES)]))
      .max(200)
      .default([]),
    /** The facility task category its Not OK items' task gets (Master Control → Facility). */
    category: z.string().trim().min(1).max(60).nullable().default(null),
    items: z.array(itemSchema).min(1, 'Add at least one item.').max(MAX_ITEMS, `A checklist has at most ${MAX_ITEMS} items.`),
  })
  .superRefine((v, ctx) => {
    if (v.frequency && v.branchId === null && !v.branches.length) ctx.addIssue({ code: 'custom', path: ['branches'], message: 'Choose the branches it runs at.' });
  });

/** Refuses a role that is neither a ready-made role held at a branch nor one of the organization's own, active (read phase). */
async function checkRoles(tx: FirebaseFirestore.Transaction, orgId: string, roles: string[], field: string) {
  const custom = roles.filter((r) => !(BRANCH_ROLES as string[]).includes(r));
  const snaps = custom.length ? await tx.getAll(...custom.map((r) => db.doc(`roles/${r}`))) : [];
  for (const s of snaps) {
    const roleOrg = s.get('orgId') as string | null | undefined;
    if (!s.exists || s.get('status') !== 'ACTIVE' || (roleOrg !== null && roleOrg !== orgId)) throw errors.invalid('Choose roles from the list.', field);
  }
}

/**
 * When a period checklist counts from, in all and at each place it runs (D163). Made, or switched to a period or to
 * another frequency: everywhere from today. Otherwise a branch it already ran at keeps its day (so its periods still
 * due, or in their grace days, stay asked for), and one added starts today.
 */
function startsOf(old: Template | undefined, frequency: string | null, branches: string[], today: string): { activeFrom: string; branchFrom: Record<string, string> } {
  if (!frequency) return { activeFrom: old?.activeFrom ?? today, branchFrom: {} };
  if (!old?.frequency || old.frequency !== frequency) return { activeFrom: today, branchFrom: Object.fromEntries(branches.map((b) => [b, today])) };
  const ran = old.branches ?? [];
  const before = (b: string) => (coversBranch(ran, b) ? (templateStartAt(old, b) ?? today) : today);
  if (!branches.includes(ALL_BRANCHES)) return { activeFrom: old.activeFrom ?? today, branchFrom: Object.fromEntries(branches.map((b) => [b, before(b)])) };
  // Every branch from now on: those it ran at by name keep their day; the others start on the day '*' was chosen.
  const named = [...new Set([...ran, ...Object.keys(old.branchFrom ?? {})])].filter((b) => b !== ALL_BRANCHES && coversBranch(ran, b));
  const star = ran.includes(ALL_BRANCHES) ? (old.branchFrom?.[ALL_BRANCHES] ?? old.activeFrom ?? today) : today;
  return { activeFrom: old.activeFrom ?? today, branchFrom: { ...Object.fromEntries(named.map((b) => [b, before(b)])), [ALL_BRANCHES]: star } };
}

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
    if ((old.branchId ?? null) !== input.branchId) throw errors.invalid('A checklist stays with the branch (or every branch) it was made for.', 'branchId');
    if (old.status !== 'ACTIVE') throw errors.conflict('NOT_OPEN', 'This checklist is archived.');
  } else {
    await requireOwner(actor, input.orgId, input.branchId, tx);
    if (input.branchId) await readActiveBranch(tx, input.orgId, input.branchId);
  }
  const fillRoles = [...new Set(input.fillRoles)];
  const reviewRoles = [...new Set(input.reviewRoles)];
  await checkRoles(tx, input.orgId, fillRoles, 'fillRoles');
  await checkRoles(tx, input.orgId, reviewRoles, 'reviewRoles');
  if (input.frequency) {
    const using = await tx.get(schedulesCol(input.orgId).where('checklistId', '==', ref.id).where('status', '==', 'ACTIVE').limit(1));
    if (!using.empty) throw errors.conflict('RECORD_IN_USE', 'A branch has this checklist on its schedule with a time of day. Pause that schedule first, or keep it on the schedule.');
  }
  const branches = input.branchId ? [input.branchId] : input.branches.includes(ALL_BRANCHES) ? [ALL_BRANCHES] : [...new Set(input.branches)];
  // New grace days apply to the periods started and not sent yet too: each run's last day follows (read phase).
  const graceDays = input.frequency ? input.graceDays : 0;
  const regraced =
    old?.frequency && old.frequency === input.frequency && (old.graceDays ?? 0) !== graceDays
      ? await tx.get(runsCol(input.orgId).where('checklistId', '==', ref.id).where('status', '==', 'OPEN'))
      : null;
  const known = new Set((old?.items ?? []).map((i) => i.key));
  const used = new Set<string>();
  let next = (old?.items ?? []).reduce((n, i) => Math.max(n, Number(i.key.replace('i', '')) || 0), 0);
  const items = input.items.map((i) => {
    let key = i.key && known.has(i.key) && !used.has(i.key) ? i.key : '';
    if (!key) key = `i${++next}`;
    used.add(key);
    return { key, label: i.label, needsPhoto: i.needsPhoto, section: i.section };
  });
  const by = doerOf(actor);
  const today = todayIST();
  const starts = startsOf(old, input.frequency, branches, today);
  const data = {
    name: input.name,
    kind: input.kind,
    about: input.about,
    items,
    branchId: input.branchId,
    frequency: input.frequency,
    graceDays,
    review: input.review,
    fillRoles,
    reviewRoles: input.review ? reviewRoles : [],
    branches: input.frequency ? branches : [],
    category: input.category,
    // Periods due before a checklist came due by itself where it runs are never asked for, nor missed.
    activeFrom: starts.activeFrom,
    branchFrom: starts.branchFrom,
    updatedBy: by,
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (old) tx.update(ref, data);
  else tx.create(ref, { ...data, status: 'ACTIVE', createdAt: FieldValue.serverTimestamp() });
  for (const r of regraced?.docs ?? []) {
    const run = r.data() as Run;
    if (!run.scheduleId && run.periodKey) tx.update(r.ref, { lastDay: lastChanceOf({ dueOn: run.day }, graceDays) });
  }
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'checklist.saveTemplate',
    entityType: 'checklistTemplate',
    entityId: ref.id,
    branchId: input.branchId,
    before: old
      ? { name: old.name, kind: old.kind, items: old.items.length, frequency: old.frequency ?? null, graceDays: old.graceDays ?? 0, review: old.review ?? false, branches: old.branches ?? [] }
      : null,
    after: {
      name: input.name,
      kind: input.kind,
      items: items.length,
      photos: items.filter((i) => i.needsPhoto).length,
      frequency: data.frequency,
      graceDays: data.graceDays,
      review: data.review,
      fillRoles,
      reviewRoles: data.reviewRoles,
      branches: data.branches,
      branchFrom: data.branchFrom,
      category: input.category,
    },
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
  if (t.frequency && input.status === 'ACTIVE') throw errors.invalid('That checklist comes due by itself. Choose one filled in at a time of day.', 'checklistId');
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
