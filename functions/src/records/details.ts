// Birthdays and records missing details (docs/LIBRARY.md §Members, docs/HRMS.md §5, docs/DECISIONS.md D45): every
// member and employee record keeps the day and month of birth (`birthMD`, 'MM-DD') and the details it lacks
// (`missingDetails`), written by the modules that own the records with every change to those details
// (members/model.ts memberFacts, hr/model.ts employeeFacts). The console's lists and the dashboard read them with
// indexed queries and counts. This module fills them in for records made before they existed, a branch at a time (on
// a page's first visit, and each morning wherever Birthdays or Records missing details is on), and keeps which member
// details the organization needs (employees': HR's `selfOnboardingFields`, and Master Control → Staff details for the ID
// and bank details, applied by the console: apps/web/src/data/records.ts employeeNeeds).
import { FieldValue, GrpcStatus, type DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { onSomewhere, readModules, stateAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { canFor, employeeFacts, employeesCol, profileRef } from '../hr/model.js';
import { DEFAULT_MEMBER_NEEDS, MEMBER_DETAILS, memberFacts } from '../members/model.js';

/** Which member details the organization needs (orgs/{o}/config/details; anyone in the organization reads it). */
export const detailsConfigRef = (orgId: string) => db.doc(`orgs/${orgId}/config/details`);

/**
 * Which branches' records have been filled in, and by which version of the facts: `{ members: { [branchId]: n },
 * employees: { [branchId | 'HO']: n } }` (orgs/{o}/config/detailsIndex; read by the console to know whether to ask).
 * A later version of the facts bumps `FACTS_VERSION`, and each place is filled in again on its next visit or the next
 * morning, whichever comes first.
 */
export const detailsIndexRef = (orgId: string) => db.doc(`orgs/${orgId}/config/detailsIndex`);
export const FACTS_VERSION = 1;
/** Head office (employees with no branch) in `detailsIndex.employees`. */
const HEAD_OFFICE = 'HO';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Write errors that mean the record changed or went since it was read: its own change wrote fresh facts, or there is
 * nothing left to fill in. Skipped, never retried; any other error is retried a few times and, if it stays, leaves the
 * place to be filled in again.
 */
const OVERTAKEN: ReadonlySet<number> = new Set([GrpcStatus.FAILED_PRECONDITION, GrpcStatus.NOT_FOUND]);
const WRITE_ATTEMPTS = 5;

/** What filling in a place came to: records written, and writes that failed (the place then stays due). */
interface Tally {
  written: number;
  failed: number;
}

/**
 * Queues `facts` for the record unless it already has them, and only if nobody changed it since it was read. The
 * write is counted in `tally` once it settles (after the writer is closed: a part-filled batch waits for that).
 */
function update(writer: FirebaseFirestore.BulkWriter, doc: DocumentSnapshot, facts: Record<string, unknown>, tally: Tally): Promise<void>[] {
  if (Object.entries(facts).every(([k, v]) => same(doc.get(k), v))) return [];
  const write = writer.update(doc.ref, facts, { lastUpdateTime: doc.updateTime! }).then(
    () => void tally.written++,
    (e: { code?: unknown }) => {
      if (!OVERTAKEN.has(Number(e.code))) tally.failed++;
    },
  );
  return [write];
}

/** Every member of a branch, with their facts worked out again: the writes queued. */
async function indexMembers(orgId: string, branchId: string, writer: FirebaseFirestore.BulkWriter, tally: Tally): Promise<Promise<void>[]> {
  const members = await db
    .collection(`orgs/${orgId}/members`)
    .where('homeBranchId', '==', branchId)
    .select('status', 'dob', 'phone', 'email', 'address', 'isMinor', 'guardian', 'aadhaarLast4', 'birthMD', 'missingDetails')
    .get();
  return members.docs.flatMap((d) => update(writer, d, memberFacts(d.data()), tally));
}

/**
 * Every employee of a branch (null: head office), with their private profile and whether they were ever paid a
 * salary: the writes queued.
 */
async function indexEmployees(orgId: string, branchId: string | null, writer: FirebaseFirestore.BulkWriter, tally: Tally): Promise<Promise<void>[]> {
  const employees = await employeesCol(orgId).where('branchId', '==', branchId).get();
  if (employees.empty) return [];
  const profiles = await db.getAll(...employees.docs.map((e) => profileRef(orgId, e.id)));
  const paid = new Set<string>();
  const ids = employees.docs.map((e) => e.id);
  for (let i = 0; i < ids.length; i += 30) {
    const salaries = await db
      .collection(`orgs/${orgId}/salaries`)
      .where('employeeId', 'in', ids.slice(i, i + 30))
      .select('employeeId')
      .get();
    for (const s of salaries.docs) paid.add(s.get('employeeId') as string);
  }
  return employees.docs.flatMap((e, n) => {
    const onPayroll = e.get('onPayroll') === true || paid.has(e.id);
    const facts = { ...(onPayroll ? { onPayroll: true } : {}), ...employeeFacts({ ...e.data(), onPayroll }, profiles[n].data()) };
    return update(writer, e, facts, tally);
  });
}

/** What is still to be filled in at a place: its members (a branch only) and its employees. */
export interface Due {
  members: boolean;
  employees: boolean;
}

/** Whether a place's members and employees are still to be filled in, as `detailsIndex` has it. */
export function dueAt(done: FirebaseFirestore.DocumentData, branchId: string | null): Due {
  const key = branchId ?? HEAD_OFFICE;
  return { members: !!branchId && done.members?.[key] !== FACTS_VERSION, employees: done.employees?.[key] !== FACTS_VERSION };
}

/**
 * Fills in the facts of a place's records (a branch, or null for head office's employees) and marks it done in
 * `detailsIndex`, part by part, once every write of that part went through: a part with a failed write stays due and
 * is filled in again next time. Resolves to how many records changed.
 */
export async function fillIn(orgId: string, branchId: string | null, due: Due): Promise<{ members: number; employees: number }> {
  const writer = db.bulkWriter();
  writer.onWriteError((e) => !OVERTAKEN.has(e.code) && e.failedAttempts < WRITE_ATTEMPTS);
  const members: Tally | null = due.members && branchId ? { written: 0, failed: 0 } : null;
  const employees: Tally | null = due.employees ? { written: 0, failed: 0 } : null;
  let writes: Promise<void>[];
  try {
    const queued = await Promise.all([members && branchId ? indexMembers(orgId, branchId, writer, members) : [], employees ? indexEmployees(orgId, branchId, writer, employees) : []]);
    writes = queued.flat();
  } finally {
    await writer.close();
  }
  await Promise.all(writes);
  const key = branchId ?? HEAD_OFFICE;
  const failed = (members?.failed ?? 0) + (employees?.failed ?? 0);
  if (failed) logger.warn(`records: ${failed} records not filled in at ${orgId}/${key}; asked again next time`, { job: 'records-index', orgId, branchId, failed });
  const membersDone = !!members && !members.failed;
  const employeesDone = !!employees && !employees.failed;
  if (membersDone || employeesDone) {
    await detailsIndexRef(orgId).set(
      {
        ...(membersDone ? { members: { [key]: FACTS_VERSION } } : {}),
        ...(employeesDone ? { employees: { [key]: FACTS_VERSION } } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  }
  return { members: members?.written ?? 0, employees: employees?.written ?? 0 };
}

/**
 * Fills in the birthday and missing-details fields of a branch's records made before they existed: its members for
 * those who may see members there, its employees (head office's: `branchId` null) for those who may see employees.
 * The Birthdays and Records missing details pages and the Dashboard ask once per branch (`detailsIndex` says which
 * are done), and the morning job fills in every place where either module is on (`fillInOlderRecords`); safe to
 * repeat, as everything is worked out again from the records. Not audited: it changes no detail, only what is
 * derived from them.
 */
export const indexBranch = query('records-index', z.strictObject({ orgId: id, branchId: id.nullable() }), async ({ actor, input }) => {
  const { orgId, branchId } = input;
  const [seesMembers, seesEmployees] = await db.runTransaction(
    async (tx) => [branchId ? await actor.can('members.view', orgId, branchId, tx) : false, await canFor(actor, 'employees.view', orgId, branchId, tx)],
    { readOnly: true },
  );
  if (!seesMembers && !seesEmployees) throw errors.forbidden();
  if (branchId) {
    const branch = await db.doc(`orgs/${orgId}/branches/${branchId}`).get();
    if (!branch.exists) throw errors.notFound('Branch');
  }
  const due = dueAt((await detailsIndexRef(orgId).get()).data() ?? {}, branchId);
  const asked = { members: seesMembers && due.members, employees: seesEmployees && due.employees };
  if (!asked.members && !asked.employees) return { members: 0, employees: 0 };
  actor.assertDecided();
  return fillIn(orgId, branchId, asked);
});

/** How long the morning job spends filling in places before it moves on to the wishes; the rest wait for the next. */
const FILL_BUDGET_MS = 240_000;

/**
 * The morning job's first step (records/birthdays.ts): fills in the records of every place not yet done where
 * Birthdays or Records missing details is on, branches and head office alike, so nobody's birthday or missing detail
 * waits for someone to open a page. An organization with neither module on is read no further than its switches.
 * Resolves to how many places were filled in.
 */
export async function fillInOlderRecords(budgetMs = FILL_BUDGET_MS): Promise<number> {
  const started = Date.now();
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  let places = 0;
  for (const o of orgs.docs) {
    try {
      const cfg = await readModules(o.id);
      const on = (branchId: string | null) => stateAt(cfg, 'birthdays', branchId) === 'ON' || stateAt(cfg, 'missingDetails', branchId) === 'ON';
      if (!onSomewhere(cfg, 'birthdays') && !onSomewhere(cfg, 'missingDetails')) continue;
      const [done, branches] = await Promise.all([detailsIndexRef(o.id).get(), db.collection(`orgs/${o.id}/branches`).select().get()]);
      for (const branchId of [null, ...branches.docs.map((b) => b.id)]) {
        if (Date.now() - started > budgetMs) {
          logger.warn('records: time budget reached; the next run fills in the rest', { job: 'records-index' });
          return places;
        }
        const due = dueAt(done.data() ?? {}, branchId);
        if (!on(branchId) || (!due.members && !due.employees)) continue;
        await fillIn(o.id, branchId, due);
        places++;
      }
    } catch (e) {
      logger.error('records: an organization was not filled in', { job: 'records-index', orgId: o.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return places;
}

/**
 * Which member details the organization needs on file (Records missing details; employees' are HR's settings). Those
 * left out are not listed or counted; the records keep what they lack either way, so a change shows at once.
 */
export const setNeeds = command('records-setNeeds', z.strictObject({ orgId: id, members: z.array(z.enum(MEMBER_DETAILS)).max(MEMBER_DETAILS.length) }), async ({ actor, input, requestId }, tx) => {
  await actor.require('config.manage', input.orgId, undefined, tx);
  const before = await tx.get(detailsConfigRef(input.orgId));
  const members = MEMBER_DETAILS.filter((d) => input.members.includes(d));
  tx.set(detailsConfigRef(input.orgId), { members, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'config.details',
    entityType: 'config',
    entityId: 'details',
    before: { members: (before.get('members') as string[] | undefined) ?? DEFAULT_MEMBER_NEEDS },
    after: { members },
  });
  return { members };
});
