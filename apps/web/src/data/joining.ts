// Joining links (docs/HRMS.md §18; docs/DECISIONS.md D144): HR sends a new joiner a link by email or WhatsApp (or copies
// it) to fill in their own details and upload their documents on the website, without signing in; HR then checks what
// came back and accepts it onto the record, or sends it back. Server: functions/src/hr/joining.ts (and joiningPublic.ts
// for the website's page). The link's state is kept on the employee record (`joiningLink`) for the People list.
import { call, command } from './api';
import type { JoiningLinkStatus } from './hr';
import type { JoiningDocument } from './control';

export type { JoiningLinkStatus };
type Level = 'REQUIRED' | 'OPTIONAL';

export interface JoiningReview {
  linkId: string;
  status: JoiningLinkStatus;
  expiresOn: string;
  asks: { ids: Partial<Record<'aadhaar' | 'pan' | 'bank' | 'uan' | 'esiNumber', Level>>; documents: Partial<Record<JoiningDocument, Level>> };
  ways: { email: boolean; whatsapp: boolean };
  /** Per way the link went: queued, or the way is switched off for staff notices. */
  sent: Record<string, 'QUEUED' | 'OFF'> | null;
  sentByEmail: string | null;
  sentAt: number | null;
  openedAt: number | null;
  submittedAt: number | null;
  decidedAt: number | null;
  decidedByEmail: string | null;
  note: string | null;
  /** What the joiner filled in: personal details in full, numbers by their last four characters (`masked`). */
  submitted: ({ masked?: JoiningMasked } & Record<string, unknown>) | null;
  files: { fileId: string; kind: JoiningDocument; fileName: string; contentType: string; size: number }[];
}

export interface JoiningMasked {
  aadhaarLast4: string | null;
  panLast4: string | null;
  uanLast4: string | null;
  esiLast4: string | null;
  bank: { accountHolder: string; bankName: string; ifsc: string; last4: string } | null;
}

/** Statuses in which the joiner can still use the link (until its last day). */
export const OPEN_LINK: JoiningLinkStatus[] = ['SENT', 'OPENED'];

/** A link's status now: one still open past its last day has expired, whatever it says (as the server works it out). */
export function statusNow(link: { status: JoiningLinkStatus; expiresOn: string } | null | undefined, today: string): JoiningLinkStatus | null {
  if (!link) return null;
  return OPEN_LINK.includes(link.status) && link.expiresOn < today ? 'EXPIRED' : link.status;
}

export const sendJoiningLink = (orgId: string, employeeId: string, ways: { email: boolean; whatsapp: boolean }) =>
  command<{ linkId: string; expiresOn: string }>('employees-joiningSend', { orgId, employeeId, ...ways });
export const copyJoiningLink = (orgId: string, employeeId: string) => call<{ url: string; expiresOn: string }>('employees-joiningLink', { orgId, employeeId });
export const revokeJoiningLink = (orgId: string, employeeId: string) => command('employees-joiningRevoke', { orgId, employeeId });
export const reviewJoining = (orgId: string, employeeId: string) => call<{ link: JoiningReview | null }>('employees-joiningReview', { orgId, employeeId });
export const openJoiningFile = (orgId: string, employeeId: string, fileId: string) =>
  call<{ fileName: string; contentType: string; content: string }>('employees-joiningFile', { orgId, employeeId, fileId });
export const acceptJoining = (orgId: string, employeeId: string) => command<{ documents: number }>('employees-joiningAccept', { orgId, employeeId });
export const returnJoining = (orgId: string, employeeId: string, note: string) => command('employees-joiningReturn', { orgId, employeeId, note });
