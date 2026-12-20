// Policy circulars (docs/BRANCH_OPS.md §3): what a circular holds, who it is addressed to, and who has acknowledged
// which version of it.
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import type { Doer, Receipt } from '../cashbook/model.js';
import { db } from '../core/firebase.js';
import { coversBranch, type Membership } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { ROLES, type Role } from '../generated/rbac.js';
import type { CircularStatus } from '../machines/branchOps.js';

export const circularsCol = (orgId: string) => db.collection(`orgs/${orgId}/circulars`);
export const versionsCol = (orgId: string, circularId: string) => db.collection(`orgs/${orgId}/circulars/${circularId}/versions`);
/** Who acknowledged what: one record per circular and person, holding the version they acknowledged. */
export const acksCol = (orgId: string) => db.collection(`orgs/${orgId}/circularAcks`);
export const ackId = (circularId: string, uid: string) => `${circularId}_${uid}`;

/** The roles a circular may be addressed to: the organization's ready-made ones (not the platform's). */
export const AUDIENCE_ROLES = (Object.keys(ROLES) as Role[]).filter((r) => ROLES[r].scope !== 'platform') as [Role, ...Role[]];

export const audienceSchema = z.strictObject({
  /** Empty: every branch. */
  branchIds: z.array(id).max(100).default([]),
  /** Empty: every role. */
  roles: z.array(z.enum(AUDIENCE_ROLES)).max(AUDIENCE_ROLES.length).default([]),
  /** Empty: every department (and people in none). */
  departmentIds: z.array(id).max(100).default([]),
});
export type Audience = z.infer<typeof audienceSchema>;

export interface Circular {
  title: string;
  body: string;
  pdf: Receipt | null;
  audience: Audience;
  /** The day people should have acknowledged it by (null: no date). */
  ackBy: string | null;
  status: CircularStatus;
  /** 1 when first published; one more each time a published circular is replaced (everyone acknowledges again). */
  version: number;
  publishedAt: FirebaseFirestore.Timestamp | null;
  publishedBy: Doer | null;
  withdrawn: { by: Doer; at: FirebaseFirestore.Timestamp; reason: string } | null;
  createdBy: Doer;
}

export interface Ack {
  circularId: string;
  uid: string;
  name: string;
  employeeId: string | null;
  version: number;
  acknowledgedAt: FirebaseFirestore.Timestamp;
}

/** Whether a member of staff is among those a circular is addressed to. */
export function inAudience(m: Pick<Membership, 'branchIds' | 'roles'>, departmentId: string | null, a: Audience): boolean {
  if (a.branchIds.length && !a.branchIds.some((b) => coversBranch(m.branchIds ?? [], b))) return false;
  if (a.roles.length && !(m.roles ?? []).some((r) => a.roles.includes(r))) return false;
  if (a.departmentIds.length && !(departmentId && a.departmentIds.includes(departmentId))) return false;
  return true;
}

export interface Reader {
  uid: string;
  name: string;
  employeeId: string | null;
  branchIds: string[];
}

/** The organization's staff (active memberships) with their departments, for working out who a circular is for. */
export async function staffOf(orgId: string) {
  const [members, employees] = await Promise.all([
    db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get(),
    db.collection(`orgs/${orgId}/employees`).where('uid', '!=', null).select('uid', 'departmentId', 'fullName').get(),
  ]);
  const byUid = new Map(employees.docs.map((e) => [e.get('uid') as string, e]));
  return members.docs.map((d) => {
    const m = d.data() as Membership;
    const e = byUid.get(m.uid);
    return {
      m,
      departmentId: (e?.get('departmentId') as string | null | undefined) ?? null,
      reader: { uid: m.uid, name: (e?.get('fullName') as string | undefined) || m.displayName || m.email || 'Staff member', employeeId: e?.id ?? null, branchIds: m.branchIds ?? [] } satisfies Reader,
    };
  });
}

/** Those a circular is addressed to now (people joining later are counted as they join). */
export async function readersOf(orgId: string, audience: Audience): Promise<Reader[]> {
  return (await staffOf(orgId)).filter((s) => inAudience(s.m, s.departmentId, audience)).map((s) => s.reader);
}

const iso = (t: FirebaseFirestore.Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

export function circularView(d: DocumentSnapshot) {
  const c = d.data() as Circular & { updatedAt?: FirebaseFirestore.Timestamp };
  return {
    circularId: d.id,
    title: c.title,
    body: c.body,
    pdf: c.pdf ? { fileName: c.pdf.fileName, size: c.pdf.size } : null,
    audience: c.audience,
    ackBy: c.ackBy,
    status: c.status,
    version: c.version,
    publishedAt: iso(c.publishedAt),
    publishedBy: c.publishedBy,
    withdrawn: c.withdrawn ? { by: c.withdrawn.by, at: iso(c.withdrawn.at), reason: c.withdrawn.reason } : null,
    updatedAt: iso(c.updatedAt),
  };
}
