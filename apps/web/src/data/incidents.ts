// The incident register (docs/INCIDENTS.md): incidents at a branch, their follow-up actions and files, and the
// reports per branch and kind. Server: functions/src/incidents.
import { call, command } from './api';
import { openFile, toBase64 } from './files';

/** The standard incident types, worded by the console; the organisation adds its own (Master Control → Incidents, D95). */
export const INCIDENT_KINDS = ['INJURY', 'DAMAGE', 'THEFT', 'COMPLAINT', 'SAFETY', 'OTHER'] as const;
export type StandardIncidentKind = (typeof INCIDENT_KINDS)[number];
/** A standard type or one the organisation added (data/control.ts). */
export type IncidentKind = string;
export const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'SERIOUS'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const PERSON_KINDS = ['MEMBER', 'STAFF', 'VISITOR'] as const;
export type PersonKind = (typeof PERSON_KINDS)[number];
export type IncidentStatus = 'REPORTED' | 'IN_HAND' | 'CLOSED';

/** People named on one incident; follow-up actions on one; files kept with one (as the server holds them). */
export const MAX_PEOPLE = 20;
export const MAX_FILES = 20;
/** Largest photo or file kept with an incident. */
export const MAX_INCIDENT_FILE_BYTES = 5_000_000;

export interface StaffRef {
  uid: string;
  name: string;
}

export interface Person {
  kind: PersonKind;
  name: string;
  memberId: string | null;
  employeeId: string | null;
}

export interface IncidentRow {
  id: string;
  number: string;
  branchId: string;
  occurredOn: string;
  occurredAt: string;
  kind: IncidentKind;
  severity: Severity;
  place: string;
  status: IncidentStatus;
  restricted: boolean;
  handler: StaffRef | null;
  reportedBy: StaffRef;
  openActions: number;
  createdAt: string | null;
}

export interface FollowUp {
  id: string;
  text: string;
  owner: StaffRef;
  dueOn: string;
  done: boolean;
  doneAt: string | null;
  doneBy: StaffRef | null;
}

export interface Incident extends IncidentRow {
  people: Person[];
  description: string;
  actionTaken: string;
  outcome: string;
  actions: FollowUp[];
  closedAt: string | null;
  closedBy: StaffRef | null;
  updatedAt: string | null;
}

export interface IncidentFile {
  id: string;
  fileName: string;
  contentType: string;
  size: number;
  addedBy: StaffRef;
  addedAt: string | null;
}

export interface IncidentRights {
  edit: boolean;
  manage: boolean;
  handle: boolean;
  restrict: boolean;
  addFile: boolean;
}

/** What a person types for an incident (the server checks the people picked from records). */
export interface IncidentInput {
  occurredOn: string;
  occurredAt: string;
  place: string;
  kind: IncidentKind;
  severity: Severity;
  people: Person[];
  description: string;
  actionTaken: string;
}

export interface ReportRow {
  branchId: string;
  total: number;
  open: number;
  kind: Partial<Record<IncidentKind, number>>;
  severity: Partial<Record<Severity, number>>;
}

export const recordIncident = (orgId: string, branchId: string, input: IncidentInput, restricted: boolean) =>
  command<{ incidentId: string; number: string }>('incidents-record', { orgId, branchId, ...input, restricted });
export const updateIncident = (orgId: string, incidentId: string, input: IncidentInput) => command('incidents-update', { orgId, incidentId, ...input });
export const assignIncident = (orgId: string, incidentId: string, handlerUid: string) => command('incidents-assign', { orgId, incidentId, handlerUid });
export const restrictIncident = (orgId: string, incidentId: string, restricted: boolean, reason: string) => command('incidents-restrict', { orgId, incidentId, restricted, reason });
export const closeIncident = (orgId: string, incidentId: string, outcome: string) => command('incidents-close', { orgId, incidentId, outcome });
export const reopenIncident = (orgId: string, incidentId: string, reason: string) => command('incidents-reopen', { orgId, incidentId, reason });

/** `branchId` null: every branch's ("All branches", D181). */
export const listIncidents = (orgId: string, branchId: string | null, show: 'OPEN' | 'CLOSED') =>
  call<{ incidents: IncidentRow[]; canManage: boolean; seesRestricted: boolean }>('incidents-list', { orgId, branchId, show });
export const myIncidents = (orgId: string) => call<{ incidents: IncidentRow[] }>('incidents-mine', { orgId }).then((r) => r.incidents);
/** One incident in full: each opening is recorded in the audit log (who and when). */
export const getIncident = (orgId: string, incidentId: string) => call<{ incident: Incident; files: IncidentFile[]; can: IncidentRights }>('incidents-get', { orgId, incidentId });
/** The staff of an incident's branch, to choose its handler or an action's owner from. */
export const incidentStaff = (orgId: string, incidentId: string) => call<{ staff: StaffRef[] }>('incidents-staff', { orgId, incidentId }).then((r) => r.staff);
export const incidentReport = (orgId: string, branchId: string | null, from: string, to: string) =>
  // The types to count: the organisation's list, and any others the incidents counted still have.
  call<{ rows: ReportRow[]; kinds?: IncidentKind[]; severities: Severity[] }>('incidents-report', { orgId, branchId, from, to }).then((r) => ({
    rows: r.rows,
    kinds: r.kinds ?? [...INCIDENT_KINDS],
  }));

export const addFollowUp = (orgId: string, incidentId: string, a: { text: string; ownerUid: string; dueOn: string }) => command('incidents-addAction', { orgId, incidentId, ...a });
export const setFollowUpDone = (orgId: string, incidentId: string, actionId: string, done: boolean) => command('incidents-setActionDone', { orgId, incidentId, actionId, done });
export const removeFollowUp = (orgId: string, incidentId: string, actionId: string, reason: string) => command('incidents-removeAction', { orgId, incidentId, actionId, reason });

export async function addIncidentFile(orgId: string, incidentId: string, file: File) {
  return command('incidents-addFile', { orgId, incidentId, file: { fileName: file.name.slice(0, 120), content: await toBase64(file) } });
}
export const removeIncidentFile = (orgId: string, incidentId: string, fileId: string, reason: string) => command('incidents-removeFile', { orgId, incidentId, fileId, reason });
/** Shows one of an incident's files in the console's file viewer: each opening is recorded in the audit log. */
export const openIncidentFile = (orgId: string, incidentId: string, fileId: string) => openFile('incidents-file', { orgId, incidentId, fileId });
