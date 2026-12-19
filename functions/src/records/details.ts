// Birthdays and records missing details (docs/LIBRARY.md §Members, docs/HRMS.md §5, docs/DECISIONS.md D45): every
// member and employee record keeps the day and month of birth (`birthMD`, 'MM-DD') and the details it lacks
// (`missingDetails`), written by the modules that own the records with every change to those details
// (members/model.ts memberFacts, hr/model.ts employeeFacts). The console's lists and the dashboard read them with
// indexed queries and counts. This module fills them in for records made before they existed, a branch at a time, and
// keeps which member details the organization needs (employees': HR's `selfOnboardingFields`).
import { FieldValue, type DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { canFor, employeeFacts, employeesCol, profileRef } from '../hr/model.js';
import { DEFAULT_MEMBER_NEEDS, MEMBER_DETAILS, memberFacts } from '../members/model.js';

/** Which member details the organization needs (orgs/{o}/config/details; anyone in the organization reads it). */
export const detailsConfigRef = (orgId: string) => db.doc(`orgs/${orgId}/config/details`);

/**
 * Which branches' records have been filled in, and by which version of the facts: `{ members: { [branchId]: n },
 * employees: { [branchId | 'HO']: n } }` (orgs/{o}/config/detailsIndex; read by the console to know whether to ask).
 * A later version of the facts bumps `FACTS_VERSION`, and each branch is filled in again on its next visit.
 */
export const detailsIndexRef = (orgId: string) => db.doc(`orgs/${orgId}/config/detailsIndex`);
export const FACTS_VERSION = 1;
/** Head office (employees with no branch) in `detailsIndex.employees`. */
const HEAD_OFFICE = 'HO';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Writes `facts` to the record unless it already has them, and only if nobody changed it since it was read. */
function update(writer: FirebaseFirestore.BulkWriter, doc: DocumentSnapshot, facts: Record<string, unknown>): boolean {
  if (Object.entries(facts).every(([k, v]) => same(doc.get(k), v))) return false;
  // A record changed since it was read already has fresh facts (its own change wrote them): skip it, don't retry.
  writer.update(doc.ref, facts, { lastUpdateTime: doc.updateTime! }).catch(() => undefined);
  return true;
}

/** Every member of a branch, with their facts worked out again. */
async function indexMembers(orgId: string, branchId: string, writer: FirebaseFirestore.BulkWriter): Promise<number> {
  const members = await db
    .collection(`orgs/${orgId}/members`)
    .where('homeBranchId', '==', branchId)
    .select('status', 'dob', 'phone', 'email', 'address', 'isMinor', 'guardian', 'aadhaarLast4', 'birthMD', 'missingDetails')
    .get();
  let changed = 0;
  for (const d of members.docs) if (update(writer, d, memberFacts(d.data()))) changed++;
  return changed;
}

/** Every employee of a branch (null: head office), with their private profile and whether they were ever paid a salary. */
async function indexEmployees(orgId: string, branchId: string | null, writer: FirebaseFirestore.BulkWriter): Promise<number> {
  const employees = await employeesCol(orgId).where('branchId', '==', branchId).get();
  if (employees.empty) return 0;
  const profiles = await db.getAll(...employees.docs.map((e) => profileRef(orgId, e.id)));
  const paid = new Set<string>();
  const ids = employees.docs.map((e) => e.id);
  for (let i = 0; i < ids.length; i += 30) {
    const salaries = await db.collection(`orgs/${orgId}/salaries`).where('employeeId', 'in', ids.slice(i, i + 30)).select('employeeId').get();
    for (const s of salaries.docs) paid.add(s.get('employeeId') as string);
  }
  let changed = 0;
  employees.docs.forEach((e, n) => {
    const onPayroll = e.get('onPayroll') === true || paid.has(e.id);
    const facts = { ...(onPayroll ? { onPayroll: true } : {}), ...employeeFacts({ ...e.data(), onPayroll }, profiles[n].data()) };
    if (update(writer, e, facts)) changed++;
  });
  return changed;
}

/**
 * Fills in the birthday and missing-details fields of a branch's records made before they existed: its members for
 * those who may see members there, its employees (head office's: `branchId` null) for those who may see employees.
 * The Birthdays and Records missing details pages ask once per branch (`detailsIndex` says which are done); safe to
 * repeat, as everything is worked out again from the records. Not audited: it changes no detail, only what is derived
 * from them.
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
  const done = (await detailsIndexRef(orgId).get()).data() ?? {};
  const key = branchId ?? HEAD_OFFICE;
  const membersDue = seesMembers && !!branchId && done.members?.[key] !== FACTS_VERSION;
  const employeesDue = seesEmployees && done.employees?.[key] !== FACTS_VERSION;
  if (!membersDue && !employeesDue) return { members: 0, employees: 0 };
  actor.assertDecided();

  const writer = db.bulkWriter();
  writer.onWriteError(() => false);
  const [members, employees] = await Promise.all([
    membersDue && branchId ? indexMembers(orgId, branchId, writer) : 0,
    employeesDue ? indexEmployees(orgId, branchId, writer) : 0,
  ]);
  await writer.close();
  await detailsIndexRef(orgId).set(
    {
      ...(membersDue ? { members: { [key]: FACTS_VERSION } } : {}),
      ...(employeesDue ? { employees: { [key]: FACTS_VERSION } } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  return { members, employees };
});

/**
 * Which member details the organization needs on file (Records missing details; employees' are HR's settings). Those
 * left out are not listed or counted; the records keep what they lack either way, so a change shows at once.
 */
export const setNeeds = command(
  'records-setNeeds',
  z.strictObject({ orgId: id, members: z.array(z.enum(MEMBER_DETAILS)).max(MEMBER_DETAILS.length) }),
  async ({ actor, input, requestId }, tx) => {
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
  },
);
