// Feedback in the member app (docs/FEEDBACK.md): the forms open at the member's home branch, and answering one, once.
// The account holder answers for each membership they look after (a child's too), like every other member action.
import { z } from 'zod';

import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { ME_LIMITS } from '../members/limits.js';
import { requireOwner } from '../members/me.js';
import type { Member } from '../members/model.js';
import { answeredRef, answersInput, checkAnswers, formOf, formsCol, isOpen, saveAnswer, toAnswerable } from './model.js';

const memberRef = (orgId: string, memberId: string) => db.doc(`orgs/${orgId}/members/${memberId}`);

/** The member, theirs to act for, answering at their home branch (where the module's switch was checked). */
function requireHome(member: Member, branchId: string) {
  if (member.homeBranchId !== branchId) throw errors.invalid('Feedback goes to your home branch.', 'branchId');
}

/** The forms open to a member at their home branch, and whether they have answered each. */
export const mine = query(
  'me-feedback',
  z.strictObject({ orgId: id, branchId: id, memberId: id }),
  async ({ actor, input }) => {
    const snap = await memberRef(input.orgId, input.memberId).get();
    if (!snap.exists) throw errors.notFound('Member');
    const member = snap.data() as Member;
    await requireOwner(actor, member, input.orgId);
    requireHome(member, input.branchId);
    if (member.status === 'CLOSED') return { forms: [] };
    const [forms, answered] = await Promise.all([
      formsCol(input.orgId).where('branchIds', 'array-contains', input.branchId).where('status', '==', 'PUBLISHED').get(),
      db.collection(`orgs/${input.orgId}/feedbackAnswered`).where('memberId', '==', input.memberId).select('formId').get(),
    ]);
    const done = new Set(answered.docs.map((d) => d.get('formId') as string));
    const now = new Date();
    return {
      forms: forms.docs
        .map(formOf)
        .filter((f) => isOpen(f, now))
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((f) => ({ ...toAnswerable(f), answered: done.has(f.id) })),
    };
  },
  { limit: ME_LIMITS.feedback },
);

/**
 * A member's answer to a form open at their home branch: once per form (ALREADY_ANSWERED). Not audited, so nothing
 * staff read says when the member answered (saveAnswer, docs/DECISIONS.md D34).
 */
export const answer = command(
  'me-feedbackAnswer',
  z.strictObject({ orgId: id, branchId: id, memberId: id, formId: id, answers: answersInput }),
  async ({ actor, input }, tx) => {
    const [memberSnap, formSnap, answered] = await tx.getAll(
      memberRef(input.orgId, input.memberId),
      formsCol(input.orgId).doc(input.formId),
      answeredRef(input.orgId, input.formId, input.memberId),
    );
    if (!memberSnap.exists) throw errors.notFound('Member');
    const member = memberSnap.data() as Member;
    await requireOwner(actor, member, input.orgId, tx);
    requireHome(member, input.branchId);
    if (member.status === 'CLOSED') throw errors.conflict('MEMBER_CLOSED');
    const form = formSnap.exists ? formOf(formSnap) : null;
    // A form for other branches is, for this member, a form that isn't there.
    if (!form || form.status === 'DRAFT' || !form.branchIds.includes(input.branchId)) throw errors.notFound('Feedback form');
    if (!isOpen(form)) throw errors.conflict('FORM_CLOSED');
    if (answered.exists) throw errors.conflict('ALREADY_ANSWERED');
    const { answers, hasText } = checkAnswers(form.questions, input.answers);
    saveAnswer(tx, { orgId: input.orgId, form, branchId: input.branchId, answers, hasText, memberId: input.memberId });
    return { formId: form.id };
  },
  null,
  { limit: ME_LIMITS.feedbackAnswer },
);
