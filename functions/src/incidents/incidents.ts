// The incident register (docs/INCIDENTS.md): recording an incident at a branch, changing what it says, giving it to
// someone to handle, restricting a sensitive one, closing it with an outcome and opening it again, the lists, the
// incident's own page (each opening audited) and the reports per branch and kind. Follow-up actions are in
// actions.ts, photos and files in files.ts.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit, recordAuditNow } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { controlRef, incidentKindsOf, isOn } from '../core/control.js';
import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { everyBranch } from '../core/everyBranch.js';
import { db } from '../core/firebase.js';
import { holdersAt, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { cachedDoc } from '../core/readCache.js';
import { ALL_BRANCHES, type Actor, coversBranch } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { branchStaff, staffAtBranch, staffOf, type StaffRef } from '../core/staff.js';
import { dateKeyIST } from '../core/time.js';
import { incidentMachine } from '../machines/incidents.js';
import {
  day,
  filesCol,
  type Incident,
  incidentCounter,
  incidentRow,
  incidentsCol,
  involvedOf,
  iso,
  kindField,
  loadIncident,
  MAX_PEOPLE,
  MAX_REPORT_MONTHS,
  month,
  type Person,
  PERSON_KINDS,
  requireOpen,
  requireSee,
  rightsOver,
  SEVERITIES,
  statsCol,
  statsRef,
  tally,
} from './model.js';

const doer = (actor: Actor, requestId?: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Someone named on an incident: a member or employee picked from their records, or a name typed in. */
const person = z.strictObject({
  kind: z.enum(PERSON_KINDS),
  name: z.string().trim().min(2, 'Write their name.').max(80),
  memberId: id.nullable().default(null),
  employeeId: id.nullable().default(null),
});

const fields = {
  occurredOn: day,
  occurredAt: z.union([z.literal(''), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM')]).default(''),
  place: z.string().trim().min(2, 'Say where it happened.').max(120),
  kind: kindField,
  severity: z.enum(SEVERITIES),
  people: z.array(person).max(MAX_PEOPLE).default([]),
  description: z.string().trim().min(10, 'Say what happened (a few words at least).').max(4000),
  actionTaken: z.string().trim().max(2000).default(''),
};

/** Refuses an incident type that isn't in the organisation's list, or is switched off there (Master Control → Incidents). */
async function checkKind(tx: Transaction, orgId: string, kind: string): Promise<void> {
  if (!isOn(incidentKindsOf(await tx.get(controlRef(orgId))), kind)) throw errors.invalid('Choose an incident type from the list.', 'kind');
}

/**
 * The people as stored: a member or employee picked is checked against their record (and named as it says), a member
 * as a member and an employee as staff; anyone else is kept by the name typed.
 */
async function checkedPeople(tx: Transaction, orgId: string, people: z.infer<typeof person>[]): Promise<Person[]> {
  const refs = people.map((p) => (p.memberId ? db.doc(`orgs/${orgId}/members/${p.memberId}`) : p.employeeId ? db.doc(`orgs/${orgId}/employees/${p.employeeId}`) : null));
  const found = refs.some(Boolean) ? await tx.getAll(...refs.filter((r): r is FirebaseFirestore.DocumentReference => r !== null)) : [];
  let k = 0;
  return people.map((p, i) => {
    if (!refs[i]) return { kind: p.kind, name: p.name, memberId: null, employeeId: null };
    const snap = found[k++];
    const field = `people.${i}.name`;
    if (!snap.exists) throw errors.invalid('This record was not found. Choose them again, or type their name.', field);
    if (p.memberId) return { kind: 'MEMBER', name: (snap.get('fullName') as string | undefined) ?? p.name, memberId: p.memberId, employeeId: null };
    return { kind: 'STAFF', name: (snap.get('name') as string | undefined) ?? (snap.get('fullName') as string | undefined) ?? p.name, memberId: null, employeeId: p.employeeId };
  });
}

const idsOf = (people: Person[]) => ({
  memberIds: [...new Set(people.flatMap((p) => (p.memberId ? [p.memberId] : [])))],
  employeeIds: [...new Set(people.flatMap((p) => (p.employeeId ? [p.employeeId] : [])))],
});

function checkDay(occurredOn: string) {
  if (occurredOn > dateKeyIST(new Date())) throw errors.invalid("The day it happened can't be in the future.", 'occurredOn');
}

/**
 * What the audit keeps of an incident: never the people's names, the account of what happened, the outcome or any
 * other text typed about it (D83). A change says what changed by ids, counts and status.
 */
const auditView = (i: Pick<Incident, 'number' | 'kind' | 'severity' | 'occurredOn' | 'status'>) => ({
  number: i.number,
  kind: i.kind,
  severity: i.severity,
  occurredOn: i.occurredOn,
  status: i.status,
});

// ------------------------------------------------------------------ notices after the commit

interface Tell {
  orgId: string;
  incidentId: string;
  branchId: string;
  number: string;
  restricted: boolean;
  /** Everyone who handles the branch's incidents, or the people named. */
  to: 'managers' | string[];
  kind: 'incident.reported' | 'incident.assigned' | 'incident.action';
  title: string;
}

/** Sends the notice a change asked for, keyed by its request so nobody hears twice (D24). */
export async function tellAbout(tell: Tell | null, ctx: AfterContext<unknown>) {
  if (!tell) return;
  let uids: string[];
  if (tell.to === 'managers') {
    const managers = await holdersAt(tell.orgId, tell.branchId, 'incidents.manage');
    // A restricted one only to those who see restricted incidents.
    const restricted = tell.restricted ? new Set(await holdersAt(tell.orgId, tell.branchId, 'incidents.restricted')) : null;
    uids = managers.filter((u) => !restricted || restricted.has(u));
  } else uids = tell.to;
  const notice: Notice = { orgId: tell.orgId, kind: tell.kind, title: tell.title, body: tell.number, link: `${LINKS.incidents}/${tell.incidentId}`, key: ctx.requestId, branchId: tell.branchId };
  await notifyNew(
    uids.map((uid) => ({ uid, notice })),
    ctx.uid,
  );
}

// ------------------------------------------------------------------ recording and changing

/**
 * Records an incident at a branch (with `incidents.record` there): when and where, its kind and severity, the people
 * involved, what happened and what was done at once. Numbered from the branch's series. Whoever records it may mark
 * it restricted at once (a sensitive matter); those who handle the branch's incidents are told.
 */
export const record = command(
  'incidents-record',
  z.strictObject({ orgId: id, branchId: id, ...fields, restricted: z.boolean().default(false) }),
  async ({ actor, input, requestId }, tx) => {
    const { orgId, branchId } = input;
    await actor.require('incidents.record', orgId, branchId, tx);
    checkDay(input.occurredOn);
    const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
    if (!branch.exists) throw errors.notFound('Branch');
    if (branch.get('status') === 'ARCHIVED') throw errors.conflict('BRANCH_ARCHIVED');
    await checkKind(tx, orgId, input.kind);
    const people = await checkedPeople(tx, orgId, input.people);
    const counter = await reserveCounter(tx, incidentCounter(orgId, branchId));
    const number = `INC-${(branch.get('code') as string | undefined) ?? 'BR'}-${pad(counter.value, 5)}`;
    counter.commit();
    const me = staffOf(actor);
    const incident: Incident = {
      branchId,
      number,
      occurredOn: input.occurredOn,
      occurredAt: input.occurredAt,
      place: input.place,
      kind: input.kind,
      severity: input.severity,
      people,
      ...idsOf(people),
      description: input.description,
      actionTaken: input.actionTaken,
      restricted: input.restricted,
      status: incidentMachine.start('REPORTED'),
      reportedBy: me,
      handler: null,
      actions: [],
      involved: [me.uid],
      outcome: '',
      closedAt: null,
      closedBy: null,
      fileCount: 0,
    };
    const ref = incidentsCol(orgId).doc();
    tx.create(ref, { ...incident, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tally(tx, orgId, incident, 1);
    recordAudit(tx, doer(actor, requestId), orgId, {
      action: input.restricted ? 'incident.restricted.record' : 'incident.record',
      entityType: 'incident',
      entityId: ref.id,
      branchId,
      after: auditView(incident),
    });
    const tell: Tell = { orgId, incidentId: ref.id, branchId, number, restricted: input.restricted, to: 'managers', kind: 'incident.reported', title: 'An incident was recorded' };
    return { incidentId: ref.id, number, tell };
  },
  (r, ctx) => tellAbout(r.tell, ctx),
);

/**
 * Changes what an incident says (not once closed): by those who handle the branch's incidents, its handler, or whoever
 * recorded it while nobody has taken it in hand yet.
 */
export const update = command('incidents-update', z.strictObject({ orgId: id, incidentId: id, ...fields }), async ({ actor, input, requestId }, tx) => {
  const { orgId, incidentId, ...change } = input;
  const { ref, incident } = await loadIncident(tx, orgId, incidentId);
  const r = await rightsOver(actor, orgId, incident, tx);
  requireSee(r);
  const reporter = incident.reportedBy.uid === actor.uid && incident.status === 'REPORTED';
  if (!r.manage && !r.handler && !reporter) throw errors.forbidden('Only those who handle the branch’s incidents, or its handler, can change it now.');
  requireOpen(incident);
  checkDay(change.occurredOn);
  // A type switched off since stays on the incident that has it; a new one must be in use.
  if (change.kind !== incident.kind) await checkKind(tx, orgId, change.kind);
  const people = await checkedPeople(tx, orgId, change.people);
  const after = { ...incident, ...change, people, ...idsOf(people) };
  tx.update(ref, { ...change, people, ...idsOf(people), updatedAt: FieldValue.serverTimestamp() });
  if (incident.kind !== after.kind || incident.severity !== after.severity || incident.occurredOn.slice(0, 7) !== after.occurredOn.slice(0, 7)) {
    if (incident.occurredOn.slice(0, 7) === after.occurredOn.slice(0, 7)) {
      // Same summary document: one write that moves the counts.
      const m = after.occurredOn.slice(0, 7);
      // Only the maps that change are written: an empty map in a merge would be stored as one.
      const kind = incident.kind === after.kind ? {} : { kind: { [incident.kind]: FieldValue.increment(-1), [after.kind]: FieldValue.increment(1) } };
      const severity = incident.severity === after.severity ? {} : { severity: { [incident.severity]: FieldValue.increment(-1), [after.severity]: FieldValue.increment(1) } };
      tx.set(statsRef(orgId, incident.branchId, m), { branchId: incident.branchId, month: m, ...kind, ...severity }, { merge: true });
    } else {
      tally(tx, orgId, incident, -1);
      tally(tx, orgId, after, 1);
    }
  }
  recordAudit(tx, doer(actor, requestId), orgId, {
    action: incident.restricted ? 'incident.restricted.update' : 'incident.update',
    entityType: 'incident',
    entityId: incidentId,
    branchId: incident.branchId,
    before: auditView(incident),
    after: { ...auditView(after), people: people.length },
  });
  return { incidentId };
});

/** Gives an incident to someone at the branch to handle (they are told); the first time, it is taken in hand. */
export const assign = command(
  'incidents-assign',
  z.strictObject({ orgId: id, incidentId: id, handlerUid: id }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
    const r = await rightsOver(actor, input.orgId, incident, tx);
    requireSee(r);
    if (!r.manage) throw errors.forbidden();
    requireOpen(incident);
    const handler: StaffRef = await staffAtBranch(tx, input.orgId, incident.branchId, input.handlerUid, 'handlerUid');
    const status = incident.status === 'REPORTED' ? incidentMachine.assert(incident.status, 'IN_HAND', { action: 'incident.assign' }) : incident.status;
    const next = { ...incident, handler };
    tx.update(ref, { handler, status, involved: involvedOf(next), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: incident.restricted ? 'incident.restricted.assign' : 'incident.assign',
      entityType: 'incident',
      entityId: input.incidentId,
      branchId: incident.branchId,
      before: { handlerUid: incident.handler?.uid ?? null, status: incident.status },
      after: { handlerUid: handler.uid, status },
    });
    const tell: Tell = {
      orgId: input.orgId,
      incidentId: input.incidentId,
      branchId: incident.branchId,
      number: incident.number,
      restricted: incident.restricted,
      to: [handler.uid],
      kind: 'incident.assigned',
      title: 'An incident was given to you to handle',
    };
    return { incidentId: input.incidentId, status, tell };
  },
  (r, ctx) => tellAbout(r.tell, ctx),
);

/**
 * Marks an incident restricted (sensitive: only those who see restricted incidents, and the people handling it, see it
 * from then on) or not, with a reason. Only for those who see restricted incidents at its branch.
 */
export const restrict = command('incidents-restrict', z.strictObject({ orgId: id, incidentId: id, restricted: z.boolean(), reason }), async ({ actor, input, requestId }, tx) => {
  const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
  const r = await rightsOver(actor, input.orgId, incident, tx);
  requireSee(r);
  if (!r.restricted) throw errors.forbidden('Only those who see restricted incidents (owners and HR) can change this.');
  if (incident.restricted !== input.restricted) {
    tx.update(ref, { restricted: input.restricted, updatedAt: FieldValue.serverTimestamp() });
    // Filed under restricted either way: whether an incident is sensitive is itself for those who see restricted ones.
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'incident.restricted.set',
      entityType: 'incident',
      entityId: input.incidentId,
      branchId: incident.branchId,
      reason: input.reason,
      before: { restricted: incident.restricted },
      after: { restricted: input.restricted },
    });
  }
  return { incidentId: input.incidentId, restricted: input.restricted };
});

/** Closes an incident with its outcome, once its follow-up actions are done: by those who handle incidents, or its handler. */
export const close = command(
  'incidents-close',
  z.strictObject({ orgId: id, incidentId: id, outcome: z.string().trim().min(5, 'Say how it ended (a few words at least).').max(2000) }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
    const r = await rightsOver(actor, input.orgId, incident, tx);
    requireSee(r);
    if (!r.manage && !r.handler) throw errors.forbidden();
    requireOpen(incident);
    const open = incident.actions.filter((a) => !a.done).length;
    if (open)
      throw errors.conflict(
        'INCIDENT_ACTIONS_OPEN',
        `${open} follow-up action${open === 1 ? ' is' : 's are'} not done yet. Mark ${open === 1 ? 'it' : 'them'} done (or remove ${open === 1 ? 'it' : 'them'}) first.`,
      );
    const status = incidentMachine.assert(incident.status, 'CLOSED', { action: 'incident.close' });
    tx.update(ref, { status, outcome: input.outcome, closedAt: FieldValue.serverTimestamp(), closedBy: staffOf(actor), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: incident.restricted ? 'incident.restricted.close' : 'incident.close',
      entityType: 'incident',
      entityId: input.incidentId,
      branchId: incident.branchId,
      before: { status: incident.status },
      after: { status, actions: incident.actions.length },
    });
    return { incidentId: input.incidentId, status };
  },
);

/** Opens a closed incident again, with a reason (something more turned up). */
export const reopen = command('incidents-reopen', z.strictObject({ orgId: id, incidentId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
  const r = await rightsOver(actor, input.orgId, incident, tx);
  requireSee(r);
  if (!r.manage) throw errors.forbidden();
  if (incident.status !== 'CLOSED') throw errors.conflict('NOT_OPEN', 'This incident isn’t closed.');
  const status = incidentMachine.assert(incident.status, 'IN_HAND', { action: 'incident.reopen' });
  tx.update(ref, { status, closedAt: null, closedBy: null, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: incident.restricted ? 'incident.restricted.reopen' : 'incident.reopen',
    entityType: 'incident',
    entityId: input.incidentId,
    branchId: incident.branchId,
    reason: input.reason,
    before: { status: incident.status },
    after: { status },
  });
  return { incidentId: input.incidentId, status };
});

// ------------------------------------------------------------------ reading

const STATUS_SETS = { OPEN: ['REPORTED', 'IN_HAND'], CLOSED: ['CLOSED'] } as const;

/**
 * A branch's incidents, newest first (open or closed ones), for those who see the branch's incidents: restricted ones
 * only for those who see restricted incidents. `branchId` null: every branch's ("All branches", D181), for someone
 * who sees incidents at every branch, leaving out branches where Incidents is off.
 */
export const list = query('incidents-list', z.strictObject({ orgId: id, branchId: id.nullable(), show: z.enum(['OPEN', 'CLOSED']).default('OPEN') }), async ({ actor, input }) => {
  const shows = input.branchId ? null : await everyBranch(actor, input.orgId, ['incidents.view', 'incidents.manage', 'incidents.restricted'], 'incidents');
  const { perms, branchIds } = await actor.permissions(input.orgId);
  const [view, manage, restricted] = [perms.has('incidents.view'), perms.has('incidents.manage'), perms.has('incidents.restricted')];
  if (!coversBranch(branchIds, input.branchId ?? ALL_BRANCHES) || !(view || manage || restricted)) throw errors.forbidden();
  let q: FirebaseFirestore.Query = incidentsCol(input.orgId);
  if (input.branchId) q = q.where('branchId', '==', input.branchId);
  const snap = await q
    .where('status', 'in', [...STATUS_SETS[input.show]])
    .orderBy('occurredOn', 'desc')
    .limit(200)
    .get();
  const rows = snap.docs.filter((d) => (!shows || shows(d.get('branchId') as string)) && (d.get('restricted') === true ? restricted : view || manage)).map(incidentRow);
  return { incidents: rows, canManage: manage, seesRestricted: restricted };
});

/** The incidents the caller is handling (recorded, given to them, or an action of theirs), newest first. */
export const mine = query('incidents-mine', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  // Staff of the organization only; their own part in each is what lets them see it: an ownership decision.
  const m = await actor.membership(input.orgId);
  if (!m && !actor.isSuperAdmin) throw errors.forbidden();
  actor.recordDecision();
  const branchIds = actor.isSuperAdmin || !m ? [ALL_BRANCHES] : m.branchIds;
  const snap = await incidentsCol(input.orgId).where('involved', 'array-contains', actor.uid).orderBy('occurredOn', 'desc').limit(100).get();
  // Only at the branches they are staff of now (as rightsOver: someone moved elsewhere no longer handles them).
  return { incidents: snap.docs.filter((d) => coversBranch(branchIds, d.get('branchId') as string)).map(incidentRow) };
});

/**
 * One incident, in full, with its files, for someone who may see it; each opening is audited (who and when). Says what
 * the caller may do with it.
 */
export const get = query('incidents-get', z.strictObject({ orgId: id, incidentId: id }), async ({ actor, input }) => {
  const { snap, incident } = await loadIncident(null, input.orgId, input.incidentId);
  const r = await rightsOver(actor, input.orgId, incident);
  requireSee(r);
  const files = await filesCol(input.orgId).where('incidentId', '==', input.incidentId).orderBy('addedAt').limit(50).get();
  actor.assertDecided();
  await recordAuditNow(doer(actor), input.orgId, {
    action: incident.restricted ? 'incident.restricted.view' : 'incident.view',
    entityType: 'incident',
    entityId: input.incidentId,
    branchId: incident.branchId,
  });
  const data = snap.data() as Incident & { createdAt?: unknown; updatedAt?: unknown };
  return {
    incident: {
      ...incidentRow(snap),
      people: data.people,
      description: data.description,
      actionTaken: data.actionTaken,
      outcome: data.outcome,
      actions: data.actions.map((a) => ({ ...a, doneAt: iso(a.doneAt) })),
      closedAt: iso(data.closedAt),
      closedBy: data.closedBy,
      updatedAt: iso(data.updatedAt),
    },
    files: files.docs.map((f) => ({
      id: f.id,
      fileName: f.get('fileName') as string,
      contentType: f.get('contentType') as string,
      size: f.get('size') as number,
      addedBy: f.get('addedBy') as StaffRef,
      addedAt: iso(f.get('addedAt')),
    })),
    can: {
      edit: incident.status !== 'CLOSED' && (r.manage || r.handler || (incident.reportedBy.uid === actor.uid && incident.status === 'REPORTED')),
      manage: r.manage,
      handle: incident.status !== 'CLOSED' && (r.manage || r.handler),
      restrict: r.restricted,
      addFile: incident.status !== 'CLOSED',
    },
  };
});

/**
 * The staff of an incident's branch, for choosing its handler or an action's owner (names only): for those who handle
 * the branch's incidents, and for its handler (who may be anyone at the branch, and adds follow-up actions).
 */
export const staff = query('incidents-staff', z.strictObject({ orgId: id, incidentId: id }), async ({ actor, input }) => {
  const { incident } = await loadIncident(null, input.orgId, input.incidentId);
  const r = await rightsOver(actor, input.orgId, incident);
  requireSee(r);
  if (!r.manage && !r.handler) throw errors.forbidden();
  return { staff: (await branchStaff(input.orgId, incident.branchId)).map(({ uid, name }) => ({ uid, name })) };
});

/** Months from `from` to `to` (YYYY-MM), at most MAX_REPORT_MONTHS. */
function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/**
 * How many incidents of each kind and severity happened at a branch (or, with no branch, at every branch, for those
 * who see incidents at all of them) in a run of months, from the summary documents, and how many are open now
 * (`count()`). Restricted incidents are counted too: a count says nothing about one.
 */
export const report = query('incidents-report', z.strictObject({ orgId: id, branchId: id.nullable(), from: month, to: month }), async ({ actor, input }) => {
  await actor.require('incidents.view', input.orgId, input.branchId ?? ALL_BRANCHES);
  const n = monthsBetween(input.from, input.to);
  if (n < 1) throw errors.invalid('The last month must be on or after the first.', 'to');
  if (n > MAX_REPORT_MONTHS) throw errors.invalid(`A report covers ${MAX_REPORT_MONTHS} months at most.`, 'from');
  const base = input.branchId ? statsCol(input.orgId).where('branchId', '==', input.branchId) : statsCol(input.orgId);
  const stats = await base.where('month', '>=', input.from).where('month', '<=', input.to).get();
  const rows = new Map<string, { branchId: string; total: number; kind: Record<string, number>; severity: Record<string, number> }>();
  for (const d of stats.docs) {
    const b = d.get('branchId') as string;
    const row = rows.get(b) ?? { branchId: b, total: 0, kind: {}, severity: {} };
    row.total += (d.get('total') as number | undefined) ?? 0;
    for (const [k, v] of Object.entries((d.get('kind') as Record<string, number> | undefined) ?? {})) row.kind[k] = (row.kind[k] ?? 0) + v;
    for (const [k, v] of Object.entries((d.get('severity') as Record<string, number> | undefined) ?? {})) row.severity[k] = (row.severity[k] ?? 0) + v;
    rows.set(b, row);
  }
  const branchIds = input.branchId ? [input.branchId] : [...rows.keys()];
  // Every type in the organisation's list (those switched off too: their incidents still count), then any other a
  // month's figures hold.
  const listed = incidentKindsOf(await cachedDoc(controlRef(input.orgId))).map((c) => c.key);
  const counted = [...rows.values()].flatMap((r) => Object.keys(r.kind));
  const open = await Promise.all(
    branchIds.map(
      async (b) =>
        (
          await incidentsCol(input.orgId)
            .where('branchId', '==', b)
            .where('status', 'in', [...STATUS_SETS.OPEN])
            .count()
            .get()
        ).data().count,
    ),
  );
  return {
    rows: branchIds.map((b, i) => ({ ...(rows.get(b) ?? { branchId: b, total: 0, kind: {}, severity: {} }), open: open[i] })),
    kinds: [...new Set([...listed, ...counted])],
    severities: SEVERITIES,
  };
});
