// Policy circulars (docs/BRANCH_OPS.md §3): HR and the owners write and publish them to chosen branches, roles and
// departments with an acknowledge-by date and an optional PDF; staff read and acknowledge each version (a replaced
// one asks again); reminders, and the report of who has acknowledged. Server: functions/src/circulars.
import { type Role, ROLES } from '../generated/rbac';
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export type CircularStatus = 'DRAFT' | 'PUBLISHED' | 'WITHDRAWN';

/** The roles a circular may be addressed to: the organization's own, not the platform's. */
export const AUDIENCE_ROLES = (Object.keys(ROLES) as Role[]).filter((r) => ROLES[r].scope !== 'platform');

export interface Audience {
  /** Empty: every branch. */
  branchIds: string[];
  /** Empty: every role. */
  roles: Role[];
  /** Empty: every department. */
  departmentIds: string[];
}

export interface Circular {
  circularId: string;
  title: string;
  body: string;
  pdf: { fileName: string; size: number } | null;
  audience: Audience;
  ackBy: string | null;
  status: CircularStatus;
  version: number;
  publishedAt: string | null;
  publishedBy: { uid: string; name: string } | null;
  withdrawn: { by: { uid: string; name: string }; at: string | null; reason: string } | null;
  updatedAt: string | null;
}

export interface CircularRow extends Omit<Circular, 'body'> {
  /** Published: how many it is for, and how many have acknowledged this version. */
  readers: number | null;
  acknowledged: number | null;
  overdue: boolean;
}

export interface Version {
  version: number;
  title: string;
  pdfName: string | null;
  ackBy: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
}

export interface ReportRow {
  uid: string;
  name: string;
  employeeId: string | null;
  /** Their branches' names, or 'ALL'. */
  branches: string;
  acknowledgedAt: string | null;
  earlierVersion: number | null;
}

export interface MyCircular {
  circularId: string;
  title: string;
  version: number;
  ackBy: string | null;
  overdue: boolean;
  publishedAt: string | null;
  acknowledgedAt: string | null;
  /** Acknowledged before it was replaced: the new version asks again. */
  replaced: boolean;
}

export interface CircularToRead {
  circular: Omit<Circular, 'audience' | 'withdrawn'> & { withdrawn: { at: string | null; reason: string } | null };
  acknowledgedAt: string | null;
  earlierVersion: number | null;
}

/** Sent when the person acknowledges one, so the sign-in prompt and the menu count catch up. */
export const CIRCULAR_ACKNOWLEDGED_EVENT = 'stories:circular-acknowledged';

export const listCirculars = (orgId: string) => call<{ circulars: CircularRow[] }>('circulars-list', { orgId }).then((r) => r.circulars);
export const getCircular = (orgId: string, circularId: string) => call<{ circular: Circular; versions: Version[] }>('circulars-get', { orgId, circularId });
export const circularReport = (orgId: string, circularId: string) =>
  call<{ circular: Omit<Circular, 'body'>; rows: ReportRow[]; totals: { readers: number; acknowledged: number } }>('circulars-report', { orgId, circularId });
export const fetchCircularPdf = (orgId: string, circularId: string) => fetchFile('circulars-pdf', { orgId, circularId });

export async function saveCircular(
  orgId: string,
  circularId: string | null,
  c: { title: string; body: string; audience: Audience; ackBy: string | null; publish: boolean },
  opts: { pdf: File | null; dropPdf: boolean },
) {
  return command<{ circularId: string; status: CircularStatus; version: number }>('circulars-save', {
    orgId,
    circularId,
    ...c,
    pdf: opts.pdf ? await uploadOf(opts.pdf) : null,
    dropPdf: opts.dropPdf,
  });
}
export const withdrawCircular = (orgId: string, circularId: string, reason: string) => command('circulars-withdraw', { orgId, circularId, reason });
export const remindCircular = (orgId: string, circularId: string) => command('circulars-remind', { orgId, circularId });

export const myCirculars = (orgId: string) => call<{ circulars: MyCircular[]; pending: number }>('circulars-mine', { orgId });
export const readCircular = (orgId: string, circularId: string) => call<CircularToRead>('circulars-read', { orgId, circularId });
export const acknowledgeCircular = (orgId: string, circularId: string, version: number) =>
  command<{ circularId: string; version: number; acknowledgedAt: string }>('circulars-acknowledge', { orgId, circularId, version });
