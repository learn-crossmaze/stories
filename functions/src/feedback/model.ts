// Feedback forms and their answers (docs/FEEDBACK.md): what a form is, what an answer may hold, and how the results are
// counted as answers come in. Shared by the console's actions (forms.ts), the member app's (member.ts) and the
// website's public page (public.ts), so all three check an answer the same way.
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors, type FieldIssue } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { dateKeyIST } from '../core/time.js';
import type { FeedbackFormStatus } from '../machines/feedback.js';

export const QUESTION_KINDS = ['RATING', 'CHOICE', 'TEXT'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
/** Who may answer: members in the member app only, or also anyone with the link or QR code (the website). */
export const AUDIENCES = ['MEMBERS', 'ANYONE'] as const;
export type Audience = (typeof AUDIENCES)[number];

export const MAX_QUESTIONS = 15;
export const MAX_OPTIONS = 8;
/** A form covers at most this many branches (one query each for its comments: Firestore's `in` takes 30). */
export const MAX_FORM_BRANCHES = 30;
export const TEXT_MAX = 1000;
/** Ratings run from 1 (poor) to 5 (excellent). */
export const RATING_MAX = 5;

export interface Question {
  /** q1, q2…, by position; fixed once the form is published, so answers and their counts keep their meaning. */
  key: string;
  kind: QuestionKind;
  label: string;
  required: boolean;
  /** A choice question's options (2 to 8), in order; none for the others. */
  options: string[];
}

/** What is counted for one branch as answers come in (`tally.{branchId}` on the form): the results need no other read. */
export interface Tally {
  responses: number;
  /** Per rating question: how many rated it, the sum of the ratings, and how many gave each from 1 to 5 (c1…c5). */
  ratings: Record<string, { n: number; sum: number } & Partial<Record<`c${number}`, number>>>;
  /** Per choice question: how many picked each option (o0, o1… by position). */
  choices: Record<string, Partial<Record<`o${number}`, number>>>;
  /** Per written question: how many wrote something. */
  texts: Record<string, number>;
}

export interface FeedbackForm {
  orgId: string;
  title: string;
  intro: string;
  questions: Question[];
  branchIds: string[];
  audience: Audience;
  /** The last day (India time) it takes answers; null: until it is closed. */
  closesOn: string | null;
  status: FeedbackFormStatus;
  /** Raised by every change staff make, so two people editing at once can't overwrite each other unseen. */
  version: number;
  tally?: Record<string, Partial<Tally>>;
}

export const formsCol = (orgId: string) => db.collection(`orgs/${orgId}/feedbackForms`);
/** The answers, without who gave them: results and exports never name anyone. */
export const responsesCol = (orgId: string) => db.collection(`orgs/${orgId}/feedbackResponses`);
/**
 * That a member answered a form (one each), kept apart from what they answered so the answer itself names nobody.
 * Its id is fixed by the form and the member, so a second answer finds it and is refused.
 */
export const answeredRef = (orgId: string, formId: string, memberId: string) => db.doc(`orgs/${orgId}/feedbackAnswered/${formId}__${memberId}`);

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');

export const questionInput = z
  .strictObject({
    kind: z.enum(QUESTION_KINDS),
    label: z.string().trim().min(2, 'Please write the question.').max(200),
    required: z.boolean().default(true),
    options: z.array(z.string().trim().min(1, 'Please name the option.').max(80)).max(MAX_OPTIONS).default([]),
  })
  .superRefine((q, ctx) => {
    if (q.kind === 'CHOICE' && q.options.length < 2) ctx.addIssue({ code: 'custom', path: ['options'], message: 'A choice question needs at least 2 options.' });
    if (q.kind === 'CHOICE' && new Set(q.options.map((o) => o.toLowerCase())).size !== q.options.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Each option must be different.' });
    }
    if (q.kind !== 'CHOICE' && q.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Only a choice question has options.' });
  });

/** A form as staff write it. */
export const formInput = {
  title: z.string().trim().min(3, 'Please give the form a title.').max(120),
  intro: z.string().trim().max(500).default(''),
  questions: z.array(questionInput).min(1, 'Add at least one question.').max(MAX_QUESTIONS),
  branchIds: z
    .array(z.string().regex(/^[\w-]{1,64}$/, 'must be a valid id'))
    .min(1, 'Choose at least one branch.')
    .max(MAX_FORM_BRANCHES)
    .refine((b) => new Set(b).size === b.length, 'lists a branch twice'),
  audience: z.enum(AUDIENCES),
  closesOn: day.nullable().default(null),
};

/** The questions as stored: keyed by position. */
export const keyed = (questions: z.infer<typeof questionInput>[]): Question[] =>
  questions.map((q, i) => ({ key: `q${i + 1}`, kind: q.kind, label: q.label, required: q.required, options: q.kind === 'CHOICE' ? q.options : [] }));

/** Whether two lists of questions ask the same (a published form's may not change). */
export const sameQuestions = (a: Question[], b: Question[]) =>
  JSON.stringify(a.map(({ key, kind, label, required, options }) => [key, kind, label, required, options])) ===
  JSON.stringify(b.map(({ key, kind, label, required, options }) => [key, kind, label, required, options]));

/** What may come in as an answer: a rating, an option's words or a written answer, per question key. */
export const answersInput = z.record(z.string().regex(/^q\d{1,2}$/, 'must be a question'), z.union([z.number(), z.string().max(TEXT_MAX + 200)]));

export type Answers = Record<string, number | string>;

/** What is wrong with one answer to one question (null: nothing; a blank optional answer is fine). */
function answerProblem(q: Question, v: unknown): string | null {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return q.required ? 'Please answer this question.' : null;
  if (q.kind === 'RATING') return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= RATING_MAX ? null : `Choose from 1 to ${RATING_MAX}.`;
  if (q.kind === 'CHOICE') return typeof v === 'string' && q.options.includes(v.trim()) ? null : 'Choose one of the options.';
  if (typeof v !== 'string') return 'Please write your answer.';
  return v.trim().length > TEXT_MAX ? `Please keep it to ${TEXT_MAX} characters.` : null;
}

/**
 * An answer checked against the form's questions: every required one answered, ratings whole numbers from 1 to 5, a
 * choice one of its options, written answers trimmed and at most 1000 characters; anything else is refused with each
 * problem at its question (`answers.q2`). Unanswered optional questions are left out.
 */
export function checkAnswers(questions: Question[], raw: Record<string, unknown>): { answers: Answers; hasText: boolean } {
  const issues: FieldIssue[] = [];
  const answers: Answers = {};
  const known = new Set(questions.map((q) => q.key));
  for (const key of Object.keys(raw)) if (!known.has(key)) issues.push({ path: `answers.${key}`, label: 'Answer', message: 'This question is not on the form.' });
  for (const [i, q] of questions.entries()) {
    const v = raw[q.key];
    const problem = answerProblem(q, v);
    if (problem) issues.push({ path: `answers.${q.key}`, label: `Question ${i + 1}`, message: problem });
    else if (typeof v === 'number') answers[q.key] = v;
    else if (typeof v === 'string' && v.trim()) answers[q.key] = v.trim();
  }
  if (!issues.length && !Object.keys(answers).length) issues.push({ path: 'answers', label: 'Answers', message: 'Please answer at least one question.' });
  if (issues.length) throw errors.invalidFields(issues);
  return { answers, hasText: questions.some((q) => q.kind === 'TEXT' && typeof answers[q.key] === 'string') };
}

/** Whether a published form takes answers today (India time): it may have a last day. */
export const isOpen = (f: Pick<FeedbackForm, 'status' | 'closesOn'>, now = new Date()) => f.status === 'PUBLISHED' && (!f.closesOn || dateKeyIST(now) <= f.closesOn);

/**
 * The increments one answer adds to its branch's tally (merged into the form, so answers at once never lose a count).
 * A kind the answer left out is left out here too: a merge writes an empty map as a value of its own, which would
 * wipe that kind's counts for the branch (an answer without a comment would undo every "wrote something").
 */
export function tallyIncrements(questions: Question[], answers: Answers) {
  const one = FieldValue.increment(1);
  const ratings: Record<string, Record<string, FieldValue>> = {};
  const choices: Record<string, Record<string, FieldValue>> = {};
  const texts: Record<string, FieldValue> = {};
  for (const q of questions) {
    const v = answers[q.key];
    if (v === undefined) continue;
    if (q.kind === 'RATING' && typeof v === 'number') ratings[q.key] = { n: one, sum: FieldValue.increment(v), [`c${v}`]: one };
    if (q.kind === 'CHOICE' && typeof v === 'string') choices[q.key] = { [`o${q.options.indexOf(v)}`]: one };
    if (q.kind === 'TEXT') texts[q.key] = one;
  }
  const some = (m: object) => Object.keys(m).length > 0;
  return { responses: one, ...(some(ratings) ? { ratings } : {}), ...(some(choices) ? { choices } : {}), ...(some(texts) ? { texts } : {}) };
}

/** A form as stored, with what the code relies on checked (a missing list reads as empty). */
export function formOf(snap: DocumentSnapshot): FeedbackForm & { id: string } {
  const d = snap.data() as Partial<FeedbackForm> | undefined;
  return {
    id: snap.id,
    orgId: d?.orgId ?? '',
    title: d?.title ?? '',
    intro: d?.intro ?? '',
    questions: Array.isArray(d?.questions) ? d.questions : [],
    branchIds: Array.isArray(d?.branchIds) ? d.branchIds : [],
    audience: d?.audience === 'ANYONE' ? 'ANYONE' : 'MEMBERS',
    closesOn: d?.closesOn ?? null,
    status: (d?.status ?? 'DRAFT') as FeedbackFormStatus,
    version: typeof d?.version === 'number' ? d.version : 0,
    tally: d?.tally && typeof d.tally === 'object' ? d.tally : {},
  };
}

/** The questions and words someone answering needs (no counts, no branches). */
export const toAnswerable = (f: FeedbackForm & { id: string }) => ({
  id: f.id,
  title: f.title,
  intro: f.intro,
  closesOn: f.closesOn,
  questions: f.questions.map(({ key, kind, label, required, options }) => ({ key, kind, label, required, options })),
});

/**
 * Saves one answer in the caller's transaction, after its reads: the answer itself, and its counts in its branch's
 * tally on the form. A member's answer also notes that they answered (`answeredRef`, read by the caller first), with
 * no time, so it can't be lined up with the answer.
 *
 * Answers are not audited, a member's no more than a visitor's (docs/DECISIONS.md D39): an audit line names the
 * member at the moment they answered, and whoever reads the log could then pick out their answer in the results by
 * its day, its place among the latest or the counts that moved then. The answer changes nothing anyone relies on.
 */
export function saveAnswer(
  tx: Transaction,
  input: { orgId: string; form: FeedbackForm & { id: string }; branchId: string; answers: Answers; hasText: boolean; memberId: string | null },
  now = new Date(),
): string {
  const { orgId, form, branchId, memberId } = input;
  const ref = responsesCol(orgId).doc();
  tx.create(ref, {
    orgId,
    formId: form.id,
    branchId,
    source: memberId ? 'MEMBER' : 'VISITOR',
    answers: input.answers,
    hasText: input.hasText,
    day: dateKeyIST(now),
    createdAt: FieldValue.serverTimestamp(),
  });
  tx.set(formsCol(orgId).doc(form.id), { tally: { [branchId]: tallyIncrements(form.questions, input.answers) } }, { merge: true });
  if (memberId) tx.create(answeredRef(orgId, form.id, memberId), { orgId, formId: form.id, memberId, branchId });
  return ref.id;
}
