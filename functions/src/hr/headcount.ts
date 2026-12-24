// Joiners and leavers by month (docs/HRMS.md §19, D147): one summary document per branch (and one for head office),
// orgs/{o}/headcount/{key}, `months.{YYYY-MM}.joined` / `.left`, kept up to date by the steps that make someone join
// (marked as joined: ACTIVATE) or leave (their offboarding starts, by HR or by the hourly job after the last working
// day). People → Overview draws its twelve months from these documents, never from a scan of every record.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { auditCtx } from './common.js';
import { employeesCol, requireFor } from './model.js';

/** The document key of head office's staff (people of no branch). */
export const HEAD_OFFICE_KEY = 'head-office';
export const headcountRef = (orgId: string, branchId: string | null) => db.doc(`orgs/${orgId}/headcount/${branchId ?? HEAD_OFFICE_KEY}`);

/** How far back a recount goes: two years, enough for the twelve months shown and a year to compare with. */
const RECOUNT_MONTHS = 24;

/**
 * Counts one person joining or leaving in the month of `day` (YYYY-MM-DD; today when it is missing), at their branch.
 * Writes only (an increment), so it may follow any reads of the caller's transaction.
 */
export function countMove(tx: Transaction, orgId: string, branchId: string | null, kind: 'joined' | 'left', day: string | null | undefined) {
  const m = (day || dateKeyIST(new Date())).slice(0, 7);
  tx.set(headcountRef(orgId, branchId), { orgId, branchId, months: { [m]: { [kind]: FieldValue.increment(1) } }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

const monthsBack = (today: string, n: number) => {
  const [y, mo] = today.slice(0, 7).split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 - n, 1));
  return d.toISOString().slice(0, 7);
};

/** Joiners and leavers by branch and month, worked out from the records (for the recount). */
export function countFrom(people: { branchId: string | null; status: string; joiningDate: string | null; exitDate: string | null }[], from: string) {
  const out = new Map<string, Record<string, { joined: number; left: number }>>();
  const add = (branchId: string | null, day: string | null, kind: 'joined' | 'left') => {
    const m = day?.slice(0, 7);
    if (!m || m < from) return;
    const key = branchId ?? HEAD_OFFICE_KEY;
    const months = out.get(key) ?? {};
    const cell = months[m] ?? { joined: 0, left: 0 };
    cell[kind] += 1;
    months[m] = cell;
    out.set(key, months);
  };
  for (const p of people) {
    // A draft or someone still joining has not joined yet; the date on their record is a plan.
    if (['ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING', 'OFFBOARDED'].includes(p.status)) add(p.branchId, p.joiningDate, 'joined');
    if (['OFFBOARDING', 'OFFBOARDED'].includes(p.status)) add(p.branchId, p.exitDate, 'left');
  }
  return out;
}

/**
 * Counts the joiners and leavers of the last two years again from the records, for an organisation whose summary
 * started after its people did (or after a record was corrected by hand). HR with every branch; the summaries are
 * replaced as a whole. Someone who moved branch counts at the branch they are at now, as far back as this goes.
 */
export const countHeadcount = command('employees-countHeadcount', z.strictObject({ orgId: id }), async ({ actor, input, requestId }, tx) => {
  await requireFor(actor, 'employees.edit', input.orgId, null, tx);
  const [people, existing] = await Promise.all([
    tx.get(employeesCol(input.orgId).select('branchId', 'status', 'joiningDate', 'exitDate')),
    tx.get(db.collection(`orgs/${input.orgId}/headcount`).select()),
  ]);
  const from = monthsBack(dateKeyIST(new Date()), RECOUNT_MONTHS - 1);
  const counts = countFrom(
    people.docs.map((d) => ({
      branchId: (d.get('branchId') as string | null) ?? null,
      status: d.get('status') as string,
      joiningDate: (d.get('joiningDate') as string | null) ?? null,
      exitDate: (d.get('exitDate') as string | null) ?? null,
    })),
    from,
  );
  for (const d of existing.docs) if (!counts.has(d.id)) tx.delete(d.ref);
  for (const [key, months] of counts) {
    tx.set(db.doc(`orgs/${input.orgId}/headcount/${key}`), {
      orgId: input.orgId,
      branchId: key === HEAD_OFFICE_KEY ? null : key,
      months,
      countedFrom: from,
      countedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'employee.headcount.count',
    entityType: 'organization',
    entityId: input.orgId,
    branchId: null,
    after: { from, branches: counts.size },
  });
  return { from, branches: counts.size };
});
