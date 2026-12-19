// Member letters and certificates (docs/MEMBER_LETTERS.md): templates, issuing to one member or many, the numbered
// register, and the member's own copies. Server: functions/src/memberLetters/letters.ts.
import { call, command } from './api';
import { downloadFile, openFile } from './files';

export type TemplateKind = 'WELCOME' | 'CHALLENGE' | 'MEMBERSHIP' | 'CUSTOM';
export type Layout = 'LETTER' | 'CERTIFICATE';
export const PLACEHOLDER_NAMES = [
  'member_name',
  'member_number',
  'plan_name',
  'plan_ends',
  'member_since',
  'branch_name',
  'books_read',
  'organization_name',
  'issue_date',
  'challenge_name',
] as const;

export interface DocTemplate {
  id: string;
  builtIn: boolean;
  kind: TemplateKind;
  title: string;
  layout: Layout;
  heading: string;
  body: string;
  status: 'ACTIVE' | 'ARCHIVED';
}

export interface IssuedLetter {
  id: string;
  number: string;
  title: string;
  kind: TemplateKind;
  layout: Layout;
  memberId: string;
  memberCode: string;
  memberName: string;
  branchId: string;
  issuedOn: string;
  status: 'ISSUED' | 'WITHDRAWN';
  send: 'PENDING' | 'QUEUED' | 'OFF';
  withdrawnReason: string | null;
}

export const listTemplates = (orgId: string) => call<{ templates: DocTemplate[] }>('memberLetters-templates', { orgId });
export const saveTemplate = (orgId: string, docTemplateId: string | null, t: Pick<DocTemplate, 'title' | 'kind' | 'layout' | 'heading' | 'body'>) =>
  command<{ docTemplateId: string }>('memberLetters-saveTemplate', { orgId, ...(docTemplateId ? { docTemplateId } : {}), ...t });
export const setTemplateStatus = (orgId: string, docTemplateId: string, status: 'ACTIVE' | 'ARCHIVED') => command('memberLetters-setTemplateStatus', { orgId, docTemplateId, status });
export const issueLetters = (orgId: string, i: { docTemplateId: string; memberIds: string[]; challenge: string; send: boolean }) =>
  command<{ issued: { letterId: string; number: string; memberId: string }[]; skipped: number }>('memberLetters-issue', { orgId, ...i });
export const previewLetter = (orgId: string, docTemplateId: string, memberId: string, challenge: string) => openFile('memberLetters-preview', { orgId, docTemplateId, memberId, challenge });
export const listLetters = (orgId: string, by: { branchId: string } | { memberId: string }) => call<{ letters: IssuedLetter[] }>('memberLetters-list', { orgId, ...by });
export const openLetter = (orgId: string, letterId: string) => openFile('memberLetters-pdf', { orgId, letterId });
export const withdrawLetter = (orgId: string, letterId: string, reason: string) => command('memberLetters-withdraw', { orgId, letterId, reason });

/** The member's own documents (member app). */
export const myLetters = (orgId: string, memberId: string) => call<{ letters: { id: string; number: string; title: string; issuedOn: string }[] }>('me-letters', { orgId, memberId });
export const downloadMyLetter = (orgId: string, letterId: string) => downloadFile('me-letterPdf', { orgId, letterId });

/** Most members one bulk issue takes (functions/src/memberLetters/model.ts MAX_BULK). */
export const MAX_BULK = 50;
