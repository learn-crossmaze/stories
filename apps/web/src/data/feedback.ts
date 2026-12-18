// Feedback forms (docs/FEEDBACK.md): made and published by those who run a branch's feedback, answered by members in
// the member app and by anyone on the website's feedback page, and their results. Server: functions/src/feedback.
import { call, command } from './api';

export type QuestionKind = 'RATING' | 'CHOICE' | 'TEXT';
export type Audience = 'MEMBERS' | 'ANYONE';
export type FormStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED';

/** A question as staff write it. */
export interface QuestionInput {
  kind: QuestionKind;
  label: string;
  required: boolean;
  /** A choice question's options, in order. */
  options: string[];
}

/** A question as stored: keyed by position (q1, q2…). */
export interface Question extends QuestionInput {
  key: string;
}

export interface FormInput {
  title: string;
  intro: string;
  questions: QuestionInput[];
  branchIds: string[];
  audience: Audience;
  /** The last day it takes answers (YYYY-MM-DD), or none. */
  closesOn: string | null;
}

export interface FormSummary {
  id: string;
  title: string;
  status: FormStatus;
  /** Published and before its last day. */
  open: boolean;
  audience: Audience;
  closesOn: string | null;
  branchIds: string[];
  questions: number;
  /** Answers at the branches the viewer manages feedback at. */
  answers: number;
  /** Whether the viewer manages feedback at every one of its branches (only then may they change it). */
  canEdit: boolean;
  version: number;
  updatedAt: number | null;
}

/** One branch's counts, kept as answers come in. */
export interface Tally {
  responses: number;
  ratings: Record<string, { n: number; sum: number } & Partial<Record<`c${number}`, number>>>;
  choices: Record<string, Partial<Record<`o${number}`, number>>>;
  texts: Record<string, number>;
}

export interface Results {
  form: Omit<FormInput, 'questions'> & { id: string; questions: Question[]; status: FormStatus; open: boolean; version: number; canEdit: boolean; publishedAt: number | null };
  branches: { branchId: string; tally: Tally }[];
  /** The latest written answers, newest first, with the day they came (never the time: see docs/FEEDBACK.md §3). */
  comments: { branchId: string; source: 'MEMBER' | 'VISITOR'; day: string; texts: { key: string; text: string }[] }[];
}

export interface ResponseRow {
  branchId: string;
  source: 'MEMBER' | 'VISITOR';
  day: string;
  answers: Record<string, number | string>;
}

export const listForms = (orgId: string, branchId?: string) => call<{ forms: FormSummary[] }>('feedback-forms', { orgId, ...(branchId ? { branchId } : {}) }).then((r) => r.forms);
export const formResults = (orgId: string, formId: string, branchId?: string) => call<Results>('feedback-results', { orgId, formId, ...(branchId ? { branchId } : {}) });
export const responsesPage = (orgId: string, formId: string, branchId: string, cursor: string | null) =>
  call<{ rows: ResponseRow[]; next: string | null }>('feedback-responses', { orgId, formId, branchId, cursor });

export const saveForm = (orgId: string, form: FormInput, existing?: { formId: string; version: number }) =>
  command<{ formId: string; version: number }>('feedback-saveForm', { orgId, ...form, ...(existing ? { formId: existing.formId, version: existing.version } : {}) });
export const publishForm = (orgId: string, formId: string, version: number) => command<{ status: FormStatus; version: number }>('feedback-publish', { orgId, formId, version });
export const closeForm = (orgId: string, formId: string, version: number) => command<{ status: FormStatus; version: number }>('feedback-close', { orgId, formId, version });

/** The average of a rating question, to one decimal (null when nobody rated it). */
export function average(t: { n: number; sum: number } | undefined): number | null {
  if (!t || !t.n) return null;
  return Math.round((t.sum / t.n) * 10) / 10;
}

/** Tallies of several branches added together. */
export function addTallies(list: Tally[]): Tally {
  const out: Tally = { responses: 0, ratings: {}, choices: {}, texts: {} };
  const add = (into: Record<string, number>, from: Record<string, number | undefined>) => {
    for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + (v ?? 0);
  };
  for (const t of list) {
    out.responses += t.responses ?? 0;
    for (const [q, r] of Object.entries(t.ratings ?? {})) add((out.ratings[q] ??= { n: 0, sum: 0 }) as Record<string, number>, r as Record<string, number>);
    for (const [q, c] of Object.entries(t.choices ?? {})) add((out.choices[q] ??= {}) as Record<string, number>, c as Record<string, number>);
    for (const [q, n] of Object.entries(t.texts ?? {})) out.texts[q] = (out.texts[q] ?? 0) + (n ?? 0);
  }
  return out;
}

/** The website's feedback page for a branch (a link and its QR code). */
export const feedbackPageUrl = (siteUrl: string, orgId: string, branchId: string) => `${siteUrl}/feedback?o=${encodeURIComponent(orgId)}&b=${encodeURIComponent(branchId)}`;

/** A form as a member or visitor answers it. */
export interface AnswerableForm {
  id: string;
  title: string;
  intro: string;
  closesOn: string | null;
  questions: Question[];
  /** Member app only: whether this member has answered it (each answers once). */
  answered?: boolean;
}

export type Answers = Record<string, number | string>;

/** The forms open at a member's home branch (me-feedback). */
export const myFeedback = (m: { orgId: string; memberId: string; branch: { id: string } }) =>
  call<{ forms: AnswerableForm[] }>('me-feedback', { orgId: m.orgId, branchId: m.branch.id, memberId: m.memberId }).then((r) => r.forms);
/** A member's answer to one of them (me-feedbackAnswer), once per form. */
export const answerFeedback = (m: { orgId: string; memberId: string; branch: { id: string } }, formId: string, answers: Answers) =>
  command<{ formId: string }>('me-feedbackAnswer', { orgId: m.orgId, branchId: m.branch.id, memberId: m.memberId, formId, answers });

/** The answers worth sending: blank written answers and unanswered questions left out. */
export const filledAnswers = (answers: Answers): Answers => Object.fromEntries(Object.entries(answers).filter(([, v]) => (typeof v === 'string' ? v.trim() !== '' : Number.isFinite(v))));

/** The questions that need an answer and have none (the server says the same, at `answers.<key>`). */
export const missingAnswers = (questions: Question[], answers: Answers) => questions.filter((q) => q.required && !(q.key in filledAnswers(answers))).map((q) => q.key);
