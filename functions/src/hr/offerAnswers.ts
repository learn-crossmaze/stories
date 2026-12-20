import { createHash, randomBytes } from 'node:crypto';

import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { type AuditContext, recordAudit, recordAuditNow } from '../core/audit.js';
import { type ClientInfo, command, query } from '../core/callable.js';
import { safeEqual } from '../core/crypto.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { holdersAt, holdersInOrg, type Notice, notifyNew } from '../core/notify.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { offerAcceptanceMachine } from '../machines/hr.js';
import { auditCtx } from './common.js';
import { type ChecklistItem, canFor, isOwnRecord, loadEmployee } from './model.js';

/**
 * Answering an offer letter online (docs/HRMS.md §12; docs/DECISIONS.md D41). The person it is for reads the released
 * letter and presses I accept, or Decline with a reason, on or before the date to accept by: signed in, when the
 * letter is on their own record (`offers-respond`), or, before they have a sign-in, through the joining link HR gives
 * them (hr/offerPublic.ts). Who answered, when, and from which address and browser are kept on the letter
 * (`acceptance`), HR is told, and while joining an acceptance ticks "Offer letter signed".
 *
 * The joining link carries a random code. Only its SHA-256 digest is kept (on the letter, `joiningLink.digest`), so
 * the link can't be read back from the database: whoever releases offers at the branch makes a new one when they need
 * it, which stops the one before. The website's function needs no secret for it (index.ts, SITE). A replaced or
 * withdrawn letter takes its link with it; once the letter is answered or its date has passed, the link shows only
 * that, never the terms or the PDF (offerPublic.ts).
 *
 * Only an offer released with an answer waiting (`acceptance`, from the release) is answered online. One released
 * before answers were taken online has none: it stays as it was, settled by HR (a signed copy), and is never offered to
 * its employee to answer, who may long since have joined.
 */

const offersCol = (orgId: string) => db.collection(`orgs/${orgId}/offerLetters`);

export type Decision = 'ACCEPT' | 'DECLINE';
export interface Answerer {
  /** EMPLOYEE: signed in, the record is theirs. CANDIDATE: through the joining link. */
  by: 'EMPLOYEE' | 'CANDIDATE';
  uid: string | null;
  client: ClientInfo;
}

const digestOf = (code: string) => createHash('sha256').update(code).digest('hex');
/** Whether `code` is the letter's latest joining link code (in constant time). */
export const codeMatches = (letter: DocumentSnapshot, code: string) => safeEqual(letter.get('joiningLink.digest') as string | undefined, digestOf(code));

/** What the person is shown about the letter they are answering. */
export function offerSummary(letter: DocumentSnapshot) {
  return {
    offerId: letter.id,
    number: letter.get('number') as string,
    employeeName: letter.get('employeeName') as string,
    designation: (letter.get('designation') as string | null) ?? null,
    department: (letter.get('department') as string | null) ?? null,
    joiningDate: (letter.get('joiningDate') as string | null) ?? null,
    annualCtc: (letter.get('annualCtc') as number | null) ?? null,
    workLocation: (letter.get('workLocation') as string | null) ?? null,
    acceptBy: (letter.get('acceptBy') as string | null) ?? null,
    issuedOn: letter.get('issuedOn') as string,
    status: letter.get('status') as string,
    acceptance: (letter.get('acceptance.status') as string | undefined) ?? null,
  };
}

/** Why a letter can't be answered now (or null when it can): withdrawn or replaced, answered, or past its date. */
export function cannotAnswer(letter: DocumentSnapshot, today = dateKeyIST(new Date())) {
  if (((letter.get('kind') as string | undefined) ?? 'OFFER') !== 'OFFER') return errors.notFound('Offer letter');
  if (letter.get('status') !== 'RELEASED') return errors.conflict('NOT_RELEASED', 'This offer letter has been withdrawn or replaced by a newer one.');
  const answered = letter.get('acceptance.status') as string | undefined;
  if (answered === undefined) return errors.conflict('OFFER_NOT_ONLINE');
  if (answered !== 'WAITING') return errors.conflict('OFFER_ANSWERED', answered === 'ACCEPTED' ? 'This offer has already been accepted.' : 'This offer has already been declined.');
  const acceptBy = letter.get('acceptBy') as string | null;
  if (acceptBy && today > acceptBy) return errors.conflict('OFFER_LAPSED');
  return null;
}

/**
 * In a transaction, after the caller's right to answer is settled: records the answer on the letter, ticks the
 * joining checklist on an acceptance, and writes the audit entry. Reads first (the letter and the employee are read
 * by the caller), then writes.
 */
export function recordAnswer(tx: Transaction, orgId: string, letter: DocumentSnapshot, employee: DocumentSnapshot, decision: Decision, reason: string, who: Answerer, audit: AuditContext) {
  const refusal = cannotAnswer(letter);
  if (refusal) throw refusal;
  const accepted = decision === 'ACCEPT';
  if (!accepted && reason.length < 3) throw errors.invalid('Say why you are declining the offer.', 'reason');
  const current = letter.get('acceptance.status') as string;
  const status = offerAcceptanceMachine.assert(current, accepted ? 'ACCEPTED' : 'DECLINED');
  const name = (employee.get('fullName') as string | undefined) ?? (letter.get('employeeName') as string);
  tx.update(letter.ref, {
    acceptance: {
      status,
      by: who.by,
      uid: who.uid,
      name,
      at: FieldValue.serverTimestamp(),
      ip: who.client.ip,
      forwardedFor: who.client.forwardedFor,
      userAgent: who.client.userAgent,
      reason: accepted ? null : reason,
    },
    updatedAt: FieldValue.serverTimestamp(),
  });
  // While joining, accepting online counts as the signed offer letter (HR can still untick it).
  const items = (employee.get('onboarding') ?? null) as ChecklistItem[] | null;
  if (accepted && employee.get('status') === 'ONBOARDING' && items?.some((i) => i.key === 'offer-letter' && !i.done)) {
    const doneBy = who.by === 'EMPLOYEE' ? `${name} (accepted online)` : `${name} (accepted through the joining link)`;
    tx.update(employee.ref, { onboarding: items.map((i) => (i.key === 'offer-letter' ? { ...i, done: true, doneBy, doneAt: new Date().toISOString() } : i)), updatedAt: FieldValue.serverTimestamp() });
  }
  const branchId = (letter.get('branchId') as string | null | undefined) ?? null;
  recordAudit(tx, audit, orgId, {
    action: accepted ? 'employee.offer.accept' : 'employee.offer.decline',
    entityType: 'employee',
    entityId: employee.id,
    branchId,
    before: { offerId: letter.id, acceptance: current },
    after: { offerId: letter.id, number: letter.get('number'), acceptance: status, by: who.by, ip: who.client.ip, forwardedFor: who.client.forwardedFor, userAgent: who.client.userAgent },
    reason: accepted ? null : reason,
  });
  return {
    offerId: letter.id,
    acceptance: status,
    branchId,
    employeeName: name,
    number: letter.get('number') as string,
    reason: accepted ? null : reason,
  };
}
export type Answered = ReturnType<typeof recordAnswer>;

/**
 * Tells those who release offers where the letter is about the answer, once per `key`: whoever released it among them
 * while they still may (someone who has since lost the right is not told about the person's answer).
 */
export async function tellHr(orgId: string, answered: Answered, key: string, actorUid?: string) {
  const holders = answered.branchId ? await holdersAt(orgId, answered.branchId, 'offers.release') : await holdersInOrg(orgId, 'offers.release');
  const accepted = answered.acceptance === 'ACCEPTED';
  const notice: Notice = {
    orgId,
    kind: accepted ? 'offer.accepted' : 'offer.declined',
    branchId: answered.branchId,
    key,
    link: '/admin/offer-letters',
    title: `${answered.employeeName} ${accepted ? 'accepted' : 'declined'} the offer`,
    body: accepted ? `Offer letter ${answered.number}.` : `Offer letter ${answered.number}. Reason: ${answered.reason ?? ''}`,
  };
  await notifyNew(
    holders.map((uid) => ({ uid, notice })),
    actorUid,
  );
}

const answerInput = z.strictObject({ orgId: id, offerId: id, decision: z.enum(['ACCEPT', 'DECLINE']), reason: z.string().trim().max(500).default('') });

/** The person answers their own offer letter, signed in: the letter's employee record is linked to their account. */
export const respond = command(
  'offers-respond',
  answerInput,
  async ({ actor, input, requestId, client }, tx) => {
    const letter = await tx.get(offersCol(input.orgId).doc(input.offerId));
    if (!letter.exists) throw errors.notFound('Offer letter');
    const employee = await loadEmployee(tx, input.orgId, letter.get('employeeId') as string);
    // Only the person it is for answers it: nobody answers for someone else, whatever their role.
    if (!isOwnRecord(actor, employee)) throw errors.notFound('Offer letter');
    return recordAnswer(
      tx,
      input.orgId,
      letter,
      employee,
      input.decision,
      input.reason,
      { by: 'EMPLOYEE', uid: actor.uid, client: client ?? { ip: null, forwardedFor: null, userAgent: null } },
      auditCtx(actor, requestId),
    );
  },
  async (result: Answered, { uid, orgId, requestId }) => tellHr(orgId, result, requestId, uid),
);

/**
 * A new joining link for a released offer, for those who release offers at the employee's branch (the console builds
 * the website address from the code). It stops the one made before, and works until the letter is answered, replaced
 * or withdrawn, or its date passes. A query, so the code is never kept with a stored result; the change is audited.
 */
export const joiningLink = query('offers-joiningLink', z.strictObject({ orgId: id, offerId: id }), async ({ actor, input }) => {
  const ref = offersCol(input.orgId).doc(input.offerId);
  const code = randomBytes(32).toString('hex');
  const made = await db.runTransaction(async (tx) => {
    const letter = await tx.get(ref);
    if (!letter.exists) throw errors.notFound('Offer letter');
    if (!(await canFor(actor, 'offers.release', input.orgId, (letter.get('branchId') as string | null | undefined) ?? null, tx))) throw errors.notFound('Offer letter');
    // As for releasing it (offers.ts): nobody sends a link to their own offer, by account or, unlinked, by email.
    const employee = await loadEmployee(tx, input.orgId, letter.get('employeeId') as string);
    const uid = employee.get('uid') as string | null | undefined;
    if ((uid && uid === actor.uid) || (!uid && !!actor.email && employee.get('emailLower') === actor.email.toLowerCase())) {
      throw errors.forbidden("You can't make a joining link for your own offer letter. Ask HR or another manager.");
    }
    const refusal = cannotAnswer(letter);
    if (refusal) throw refusal;
    actor.assertDecided();
    tx.update(ref, { joiningLink: { digest: digestOf(code), madeAt: FieldValue.serverTimestamp(), madeBy: actor.uid, madeByEmail: actor.email }, updatedAt: FieldValue.serverTimestamp() });
    return {
      employeeId: letter.get('employeeId') as string,
      branchId: (letter.get('branchId') as string | null | undefined) ?? null,
      number: letter.get('number') as string,
      acceptBy: (letter.get('acceptBy') as string | null) ?? null,
    };
  });
  await recordAuditNow(auditCtx(actor), input.orgId, {
    action: 'employee.offer.link',
    entityType: 'employee',
    entityId: made.employeeId,
    branchId: made.branchId,
    after: { offerId: input.offerId, number: made.number },
  });
  return { orgId: input.orgId, offerId: input.offerId, code, acceptBy: made.acceptBy };
});
