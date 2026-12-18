// The console's side of feedback (docs/FEEDBACK.md): making a form, publishing and closing it, the list of forms and
// a form's results (averages, choices, the latest comments) and its answers for export. Everything needs
// `feedback.manage` at the form's branches: to change a form, at every one of them; to read results, at the branches
// the reader covers, whose answers alone they see.
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Actor, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { feedbackFormMachine } from '../machines/feedback.js';
import { type FeedbackForm, formInput, formOf, formsCol, isOpen, keyed, responsesCol, sameQuestions, type Tally } from './model.js';

type Form = FeedbackForm & { id: string };

/** Which branches the caller manages feedback at (tested: it is the call's permission decision). */
async function managed(actor: Actor, orgId: string, tx?: Transaction): Promise<(branchId: string) => boolean> {
  const { perms, branchIds } = await actor.permissions(orgId, tx);
  const may = perms.has('feedback.manage');
  return (branchId) => may && coversBranch(branchIds, branchId);
}

/** To change a form one must manage feedback at each of its branches: a form shared with a branch you don't run isn't yours alone. */
function requireAll(may: (b: string) => boolean, branchIds: readonly string[]) {
  if (!branchIds.every(may)) throw errors.forbidden('You can only change feedback forms for branches you manage feedback at.');
}

/** A form read in the transaction, or NOT_FOUND. */
async function readForm(tx: Transaction, orgId: string, formId: string): Promise<Form> {
  const snap = await tx.get(formsCol(orgId).doc(formId));
  if (!snap.exists) throw errors.notFound('Feedback form');
  return formOf(snap);
}

/** The branches of a form must be the organization's and in use. */
async function requireActiveBranches(tx: Transaction, orgId: string, branchIds: readonly string[]) {
  const snaps = await tx.getAll(...branchIds.map((b) => db.doc(`orgs/${orgId}/branches/${b}`)));
  for (const s of snaps) {
    if (!s.exists) throw errors.invalid('One of the chosen branches was not found.', 'branchIds');
    if (s.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', `${String(s.get('name') ?? 'A branch')} is archived: choose branches in use.`, 'branchIds');
  }
}

/** The audit line's branch: the form's one branch, or none for a form shared by several (read with access to all). */
const auditBranch = (branchIds: readonly string[]) => (branchIds.length === 1 ? branchIds[0] : null);

/** What the audit keeps of a form: what was asked, of whom, where, until when. */
const auditView = (f: Pick<FeedbackForm, 'title' | 'intro' | 'questions' | 'branchIds' | 'audience' | 'closesOn'> & { status?: string }) => ({
  title: f.title,
  intro: f.intro,
  questions: f.questions.map((q) => `${q.kind}: ${q.label}${q.options.length ? ` (${q.options.join(' / ')})` : ''}${q.required ? '' : ' (optional)'}`),
  branchIds: f.branchIds,
  audience: f.audience,
  closesOn: f.closesOn,
  ...(f.status ? { status: f.status } : {}),
});

/** The version the screen opened: a change made by someone else since is refused, not overwritten. */
const versionField = z.number().int().min(0).optional();

const saveSchema = z.strictObject({ orgId: id, formId: id.optional(), version: versionField, ...formInput });

/**
 * Makes a form (as a draft) or changes one. Its questions change only while it is a draft (QUESTIONS_LOCKED once it
 * was published: every answer must fit the questions it was given); its title, introduction, branches, who may
 * answer and last day may change any time.
 */
export const saveForm = command('feedback-saveForm', saveSchema, async ({ actor, input, requestId }, tx) => {
  const may = await managed(actor, input.orgId, tx);
  const stored = input.formId ? await readForm(tx, input.orgId, input.formId) : null;
  if (stored) requireAll(may, stored.branchIds);
  requireAll(may, input.branchIds);
  await requireActiveBranches(tx, input.orgId, input.branchIds);
  if (stored && input.version !== undefined && stored.version !== input.version) throw errors.conflict('CHANGED_MEANWHILE');
  const questions = keyed(input.questions);
  if (stored && stored.status !== 'DRAFT' && !sameQuestions(stored.questions, questions)) throw errors.conflict('QUESTIONS_LOCKED', undefined, 'questions');
  if (input.closesOn && input.closesOn !== stored?.closesOn && input.closesOn < dateKeyIST(new Date())) {
    throw errors.invalid("The last day for answers can't be in the past.", 'closesOn');
  }
  const fields = { title: input.title, intro: input.intro, questions, branchIds: input.branchIds, audience: input.audience, closesOn: input.closesOn };
  const ref = stored ? formsCol(input.orgId).doc(stored.id) : formsCol(input.orgId).doc();
  const version = (stored?.version ?? 0) + 1;
  if (stored) {
    tx.update(ref, { ...fields, version, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  } else {
    tx.create(ref, {
      orgId: input.orgId,
      ...fields,
      status: feedbackFormMachine.start('DRAFT'),
      version,
      tally: {},
      createdAt: FieldValue.serverTimestamp(),
      createdBy: actor.uid,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    });
  }
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'feedback.saveForm',
    entityType: 'feedbackForm',
    entityId: ref.id,
    branchId: auditBranch(input.branchIds),
    before: stored ? auditView(stored) : null,
    after: auditView(fields),
  });
  return { formId: ref.id, version };
});

const moveSchema = z.strictObject({ orgId: id, formId: id, version: versionField });

/** Publishes a draft (its questions are fixed from now on), or opens a closed form again. */
export const publish = command('feedback-publish', moveSchema, async ({ actor, input, requestId }, tx) => {
  const may = await managed(actor, input.orgId, tx);
  const form = await readForm(tx, input.orgId, input.formId);
  requireAll(may, form.branchIds);
  await requireActiveBranches(tx, input.orgId, form.branchIds);
  if (input.version !== undefined && form.version !== input.version) throw errors.conflict('CHANGED_MEANWHILE');
  const status = feedbackFormMachine.assert(form.status, 'PUBLISHED', { action: 'feedback.publish' });
  if (form.closesOn && form.closesOn < dateKeyIST(new Date())) throw errors.invalid('The last day for answers has passed: choose a later day, or none, first.', 'closesOn');
  const version = form.version + 1;
  tx.update(formsCol(input.orgId).doc(form.id), {
    status,
    version,
    publishedAt: FieldValue.serverTimestamp(),
    closedAt: null,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
  });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'feedback.publish',
    entityType: 'feedbackForm',
    entityId: form.id,
    branchId: auditBranch(form.branchIds),
    before: { status: form.status },
    after: { status },
  });
  return { formId: form.id, status, version };
});

/** Closes a published form: it takes no more answers; its results stay. */
export const close = command('feedback-close', moveSchema, async ({ actor, input, requestId }, tx) => {
  const may = await managed(actor, input.orgId, tx);
  const form = await readForm(tx, input.orgId, input.formId);
  requireAll(may, form.branchIds);
  if (input.version !== undefined && form.version !== input.version) throw errors.conflict('CHANGED_MEANWHILE');
  const status = feedbackFormMachine.assert(form.status, 'CLOSED', { action: 'feedback.close' });
  const version = form.version + 1;
  tx.update(formsCol(input.orgId).doc(form.id), { status, version, closedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'feedback.close',
    entityType: 'feedbackForm',
    entityId: form.id,
    branchId: auditBranch(form.branchIds),
    before: { status: form.status },
    after: { status },
  });
  return { formId: form.id, status, version };
});

const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : null);

/** Forms an organization keeps at most (the list reads them all). */
const LIST_MAX = 500;

/**
 * The forms with a branch the caller manages feedback at (optionally one branch's), newest change first, with the
 * answers counted at those branches only.
 */
export const forms = query('feedback-forms', z.strictObject({ orgId: id, branchId: id.optional() }), async ({ actor, input }) => {
  const may = await managed(actor, input.orgId);
  if (input.branchId ? !may(input.branchId) : !(await actor.can('feedback.manage', input.orgId))) throw errors.forbidden();
  const snap = await formsCol(input.orgId).orderBy('updatedAt', 'desc').limit(LIST_MAX).get();
  const now = new Date();
  return {
    forms: snap.docs
      .map((d) => ({ form: formOf(d), d }))
      .filter(({ form }) => form.branchIds.some(may) && (!input.branchId || form.branchIds.includes(input.branchId)))
      .map(({ form, d }) => {
        const seen = form.branchIds.filter(may).filter((b) => !input.branchId || b === input.branchId);
        return {
          id: form.id,
          title: form.title,
          status: form.status,
          open: isOpen(form, now),
          audience: form.audience,
          closesOn: form.closesOn,
          branchIds: form.branchIds,
          questions: form.questions.length,
          answers: seen.reduce((n, b) => n + (form.tally?.[b]?.responses ?? 0), 0),
          // Whether the caller may change it: they manage feedback at every one of its branches.
          canEdit: form.branchIds.every(may),
          version: form.version,
          updatedAt: millis(d.get('updatedAt')),
        };
      }),
  };
});

/** Comments shown with the results: the latest of each branch. The export has them all. */
const COMMENTS_MAX = 100;

/** A branch's tally as stored, with every part present. */
const tallyOf = (t: Partial<Tally> | undefined): Tally => ({ responses: t?.responses ?? 0, ratings: t?.ratings ?? {}, choices: t?.choices ?? {}, texts: t?.texts ?? {} });

/**
 * A form with its results at the branches the caller manages feedback at (or one of them): per branch and together,
 * how many answered, each rating question's average and spread, each choice's count, and the latest written answers.
 * Nobody is named: answers are kept without who gave them.
 */
export const results = query('feedback-results', z.strictObject({ orgId: id, formId: id, branchId: id.optional() }), async ({ actor, input }) => {
  const may = await managed(actor, input.orgId);
  const snap = await formsCol(input.orgId).doc(input.formId).get();
  // The same answer whether the form is missing or only at branches the caller doesn't manage: its title is private too.
  const form = snap.exists ? formOf(snap) : null;
  if (!form || !form.branchIds.some(may)) throw errors.notFound('Feedback form');
  if (input.branchId && (!form.branchIds.includes(input.branchId) || !may(input.branchId))) throw errors.forbidden();
  const branches = form.branchIds.filter(may).filter((b) => !input.branchId || b === input.branchId);
  const comments = (
    await Promise.all(
      branches.map((b) =>
        responsesCol(input.orgId)
          .where('formId', '==', form.id)
          .where('branchId', '==', b)
          .where('hasText', '==', true)
          .orderBy('createdAt', 'desc')
          .limit(COMMENTS_MAX)
          .get(),
      ),
    )
  )
    .flatMap((s) => s.docs)
    .map((d) => ({ branchId: d.get('branchId') as string, source: d.get('source') as string, day: d.get('day') as string, at: millis(d.get('createdAt')) ?? 0, answers: (d.get('answers') ?? {}) as Record<string, number | string> }))
    .sort((a, b) => b.at - a.at)
    .slice(0, COMMENTS_MAX)
    // Only the day goes out, never the time: the less an answer says about when it was given, the less it gives away to
    // someone who saw who was at the branch then. (Answers are not audited for the same reason: model.ts saveAnswer.)
    .map((c) => ({
      branchId: c.branchId,
      source: c.source,
      day: c.day,
      texts: form.questions.filter((q) => q.kind === 'TEXT' && typeof c.answers[q.key] === 'string').map((q) => ({ key: q.key, text: c.answers[q.key] as string })),
    }));
  return {
    form: {
      id: form.id,
      title: form.title,
      intro: form.intro,
      questions: form.questions,
      branchIds: form.branchIds,
      audience: form.audience,
      closesOn: form.closesOn,
      status: form.status,
      open: isOpen(form),
      version: form.version,
      canEdit: form.branchIds.every(may),
      publishedAt: millis(snap.get('publishedAt')),
    },
    branches: branches.map((b) => ({ branchId: b, tally: tallyOf(form.tally?.[b]) })),
    comments,
  };
});

/** Answers one page of the export carries. */
const PAGE = 500;

/** One branch's answers to a form, newest first, a page at a time (for the export: exports.ts collects the pages). */
export const responses = query(
  'feedback-responses',
  z.strictObject({ orgId: id, formId: id, branchId: id, cursor: id.nullable().default(null) }),
  async ({ actor, input }) => {
    const may = await managed(actor, input.orgId);
    if (!may(input.branchId)) throw errors.forbidden();
    const form = await formsCol(input.orgId).doc(input.formId).get();
    if (!form.exists || !formOf(form).branchIds.includes(input.branchId)) throw errors.notFound('Feedback form');
    let q = responsesCol(input.orgId).where('formId', '==', input.formId).where('branchId', '==', input.branchId).orderBy('createdAt', 'desc').limit(PAGE);
    if (input.cursor) {
      const after = await responsesCol(input.orgId).doc(input.cursor).get();
      if (!after.exists || after.get('formId') !== input.formId || after.get('branchId') !== input.branchId) throw errors.invalid('This page of answers is no longer available. Start the export again.', 'cursor');
      q = q.startAfter(after);
    }
    const snap = await q.get();
    return {
      rows: snap.docs.map((d) => ({ branchId: input.branchId, source: d.get('source') as string, day: d.get('day') as string, answers: (d.get('answers') ?? {}) as Record<string, number | string> })),
      next: snap.size === PAGE ? snap.docs[snap.size - 1].id : null,
    };
  },
);
