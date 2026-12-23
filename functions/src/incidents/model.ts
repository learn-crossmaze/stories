// The incident register (docs/INCIDENTS.md): what is stored, who may see and handle an incident, and the summary
// documents the reports read.
import { type DocumentReference, type DocumentSnapshot, FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Actor, coversBranch } from '../core/rbac.js';
import type { StaffRef } from '../core/staff.js';
import type { IncidentStatus } from '../machines/incidents.js';

/**
 * An incident's type: a standard one (core/control.ts STANDARD_INCIDENT_KINDS) or one the organisation added in Master
 * Control → Incidents (D95); a type switched off later stays on the incidents that have it.
 */
export type IncidentKind = string;
/** What an incident type is when given: a key of the list in Master Control (checked against it by the action). */
export const kindField = z.string().regex(/^[A-Z0-9_]{1,40}$/, 'Choose an incident type from the list.');
export const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'SERIOUS'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const PERSON_KINDS = ['MEMBER', 'STAFF', 'VISITOR'] as const;

/** People named on one incident; follow-up actions on one; files kept with one. */
export const MAX_PEOPLE = 20;
export const MAX_ACTIONS = 30;
export const MAX_FILES = 20;
/** Largest photo or file kept with an incident (a phone photo, a scanned statement). */
export const MAX_INCIDENT_FILE_BYTES = 5_000_000;
/** Months one report covers at most. */
export const MAX_REPORT_MONTHS = 24;

export interface Person {
  kind: (typeof PERSON_KINDS)[number];
  name: string;
  /** The member or employee record named (null: a visitor, or someone not looked up). */
  memberId: string | null;
  employeeId: string | null;
}

export interface FollowUp {
  id: string;
  text: string;
  owner: StaffRef;
  /** The day it is due (YYYY-MM-DD). */
  dueOn: string;
  done: boolean;
  doneAt: Timestamp | null;
  doneBy: StaffRef | null;
}

export interface Incident {
  branchId: string;
  number: string;
  /** The day it happened (YYYY-MM-DD, India) and the time, when known (HH:MM, or ''). */
  occurredOn: string;
  occurredAt: string;
  /** Where at the branch (the reading room, the entrance, outside). */
  place: string;
  kind: IncidentKind;
  severity: Severity;
  people: Person[];
  /** The members and employees named, for the record deletes (core/recordDelete.ts) to find. */
  memberIds: string[];
  employeeIds: string[];
  description: string;
  actionTaken: string;
  /** Sensitive: only those who see restricted incidents, and the people handling it, see it. */
  restricted: boolean;
  status: IncidentStatus;
  reportedBy: StaffRef;
  handler: StaffRef | null;
  actions: FollowUp[];
  /** Everyone handling it (who recorded it, its handler, the owners of its actions): they see it whatever their permissions. */
  involved: string[];
  outcome: string;
  closedAt: Timestamp | null;
  closedBy: StaffRef | null;
  fileCount: number;
}

export interface IncidentFile {
  incidentId: string;
  branchId: string;
  path: string;
  bucket: string;
  contentType: string;
  size: number;
  fileName: string;
  addedBy: StaffRef;
  addedAt?: Timestamp;
}

export const incidentsCol = (orgId: string) => db.collection(`orgs/${orgId}/incidents`);
export const filesCol = (orgId: string) => db.collection(`orgs/${orgId}/incidentFiles`);
export const statsCol = (orgId: string) => db.collection(`orgs/${orgId}/incidentStats`);
export const incidentCounter = (orgId: string, branchId: string) => `orgs/${orgId}/counters/incidents-${branchId}`;

export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date');
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month');

/** An incident read in a transaction, or as it is now (null; not found: refused). */
export async function loadIncident(tx: Pick<Transaction, 'get'> | null, orgId: string, incidentId: string): Promise<{ ref: DocumentReference; snap: DocumentSnapshot; incident: Incident }> {
  const ref = incidentsCol(orgId).doc(incidentId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Incident');
  return { ref, snap, incident: snap.data() as Incident };
}

/** What the caller may do with an incident at its branch. */
export interface Rights {
  /** Sees it: with the branch's incidents (restricted ones: restricted incidents), or as one of the people handling it while still staff there. */
  see: boolean;
  /** Handles the branch's incidents (for a restricted one: and sees restricted ones). */
  manage: boolean;
  /** Its handler, while still staff at its branch. */
  handler: boolean;
  /** Sees restricted incidents at the branch (and so may mark one restricted). */
  restricted: boolean;
}

/**
 * The caller's rights over an incident, from their permissions at its branch and their part in it. Every permission is
 * tested (the call's decision, core/rbac.ts), whatever the answer.
 */
export async function rightsOver(actor: Actor, orgId: string, incident: Pick<Incident, 'branchId' | 'restricted' | 'involved' | 'handler'>, tx?: Transaction): Promise<Rights> {
  const { perms, branchIds } = await actor.permissions(orgId, tx);
  const [view, manage, restricted] = [perms.has('incidents.view'), perms.has('incidents.manage'), perms.has('incidents.restricted')];
  // No active membership gives no branches: someone who has left, or was suspended, is covered nowhere.
  const here = coversBranch(branchIds, incident.branchId);
  const seesRestricted = here && restricted;
  // Their part in it counts only while they are still staff at its branch (not once they leave, or move elsewhere).
  const involved = here && (incident.involved ?? []).includes(actor.uid);
  return {
    see: involved || (incident.restricted ? seesRestricted : here && (view || manage)),
    manage: here && manage && (!incident.restricted || seesRestricted),
    handler: here && incident.handler?.uid === actor.uid,
    restricted: seesRestricted,
  };
}

/** Refuses unless the caller sees the incident (not found, so its existence isn't told to someone who may not see it). */
export function requireSee(r: Rights) {
  if (!r.see) throw errors.notFound('Incident');
}

/** Refuses a change to a closed incident. */
export function requireOpen(incident: Pick<Incident, 'status'>) {
  if (incident.status === 'CLOSED') throw errors.conflict('INCIDENT_CLOSED');
}

/** Everyone handling an incident: who recorded it, its handler and the owners of its actions. */
export const involvedOf = (i: Pick<Incident, 'reportedBy' | 'handler' | 'actions'>) => [...new Set([i.reportedBy.uid, ...(i.handler ? [i.handler.uid] : []), ...i.actions.map((a) => a.owner.uid)])];

/** The summary document a report reads for a branch and month: how many incidents of each kind and severity. */
export const statsRef = (orgId: string, branchId: string, monthKey: string) => statsCol(orgId).doc(`${branchId}_${monthKey}`);

/** Counts an incident in (+1) or out of (-1) its branch and month's summary (in the transaction's write phase). */
export function tally(tx: Transaction, orgId: string, i: Pick<Incident, 'branchId' | 'occurredOn' | 'kind' | 'severity'>, by: 1 | -1) {
  const m = i.occurredOn.slice(0, 7);
  tx.set(
    statsRef(orgId, i.branchId, m),
    { branchId: i.branchId, month: m, total: FieldValue.increment(by), kind: { [i.kind]: FieldValue.increment(by) }, severity: { [i.severity]: FieldValue.increment(by) } },
    { merge: true },
  );
}

/** An ISO time, or null. */
export const iso = (t: unknown) => (t instanceof Timestamp ? t.toDate().toISOString() : null);

/** An incident as the list shows it (no description: that is read on the incident's own page, which is audited). */
export function incidentRow(d: DocumentSnapshot) {
  const i = d.data() as Incident & { createdAt?: unknown };
  return {
    id: d.id,
    number: i.number,
    branchId: i.branchId,
    occurredOn: i.occurredOn,
    occurredAt: i.occurredAt,
    kind: i.kind,
    severity: i.severity,
    place: i.place,
    status: i.status,
    restricted: i.restricted,
    handler: i.handler,
    reportedBy: i.reportedBy,
    openActions: i.actions.filter((a) => !a.done).length,
    createdAt: iso(i.createdAt),
  };
}
