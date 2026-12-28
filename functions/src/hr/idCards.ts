import { randomBytes } from 'node:crypto';

import { FieldValue, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import type { Permission } from '../generated/rbac.js';
import { idCardMachine, type IdCardStatus } from '../machines/hr.js';
import { auditCtx, WORKING } from './common.js';
import { BRANCH_STAFF_MAX } from './kiosk.js';
import { CARD_CODE, cardCodeFrom, cardCodeOf } from './kioskRules.js';
import { canFor, employeesCol, requireFor } from './model.js';

/**
 * Staff ID cards (docs/HRMS.md §17; docs/DECISIONS.md D142). Each card is a record of its own (orgs/{o}/idCards): a
 * number from the organization's ID card series (core/numbering.ts `idCard`, never reused), the person's issue number
 * (their first card, second…), who issued it and when, and why (first card, lost, damaged, details changed). The code
 * on its QR (`STORYMAZE-STAFF:` and 12 letters, hr/kioskRules.ts) is the person's `cardCode` while the card is issued:
 * what kiosks look people up by, offline too (their roster), and what scanner phones ask about (`idCards-scan`).
 * Replacing a card or cancelling it removes or changes that code in the same transaction, so the old card stops working
 * at once, everywhere. The employee record keeps a copy of the working card (`card`) for lists and the ID card tab.
 *
 * Someone given a kiosk code before cards had numbers keeps that code: their first numbered card carries it, so the card
 * already printed goes on working.
 */

export const idCardsCol = (orgId: string) => db.collection(`orgs/${orgId}/idCards`);

/** Why a card was issued: the person's first, or in place of one lost, damaged or showing old details. */
export const ISSUE_REASONS = ['FIRST', 'LOST', 'DAMAGED', 'DETAILS_CHANGED'] as const;
export type IssueReason = (typeof ISSUE_REASONS)[number];
export const REPLACE_REASONS = ['LOST', 'DAMAGED', 'DETAILS_CHANGED'] as const;
/** Why a card was cancelled without a new one. */
export const CANCEL_REASONS = ['LEFT', 'LOST', 'OTHER'] as const;

/** People whose cards are issued (or printed) in one go; each card is a few writes, and a transaction holds 500. */
export const CARDS_AT_ONCE = 100;

/** The working card as the employee record keeps it. */
export interface CardOnRecord {
  cardId: string;
  cardNo: string;
  issueNo: number;
  issuedAt: string;
  issuedByName: string;
}

const nameOf = (actor: Actor) => actor.profile?.displayName || actor.email || 'Staff member';
const at = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : null);

/**
 * Issues cards in a transaction to everyone in `people` who is at work and has no numbered card yet (reads first, then
 * writes; one audit line each). Returns the cards of everyone listed at work: new ones and those they had.
 */
async function issueTo(tx: Transaction, actor: Actor, requestId: string | undefined, orgId: string, people: DocumentSnapshot[]) {
  const working = people.filter((e) => WORKING.includes(e.get('status') as string));
  const due = working.filter((e) => !e.get('card'));
  const numbered = due.length ? await reserveCodes(tx, { kind: 'idCard', pattern: DEFAULT_PATTERNS.idCard, values: {}, base: `orgs/${orgId}/counters`, count: due.length }) : null;
  const cards: Record<string, { code: string; cardNo: string; issueNo: number }> = {};
  for (const e of working) {
    const card = e.get('card') as CardOnRecord | null | undefined;
    if (card && e.get('cardCode')) cards[e.id] = { code: e.get('cardCode') as string, cardNo: card.cardNo, issueNo: card.issueNo };
  }
  numbered?.commit();
  due.forEach((e, n) => {
    // A code given before cards had numbers is kept: a card printed with it goes on working.
    const kept = e.get('cardCode') as string | null | undefined;
    const code = kept && CARD_CODE.test(kept) ? kept : cardCodeFrom(randomBytes(12));
    const issueNo = ((e.get('cardCount') as number | undefined) ?? 0) + 1;
    const cardNo = numbered!.codes[n];
    const ref = idCardsCol(orgId).doc();
    const branchId = (e.get('branchId') as string | null) ?? null;
    writeCard(tx, actor, orgId, e, ref.id, { code, cardNo, issueNo, why: 'FIRST' });
    cards[e.id] = { code, cardNo, issueNo };
    recordAudit(tx, auditCtx(actor, requestId), orgId, {
      action: 'idCard.issue',
      entityType: 'employee',
      entityId: e.id,
      branchId,
      after: { cardNo, issueNo, keptCode: !!kept },
    });
  });
  return { issued: due.length, cards };
}

/** A new card's record and the employee's copy of it (writes only). */
function writeCard(tx: Transaction, actor: Actor, orgId: string, e: DocumentSnapshot, cardId: string, card: { code: string; cardNo: string; issueNo: number; why: IssueReason; note?: string }) {
  const branchId = (e.get('branchId') as string | null) ?? null;
  tx.create(idCardsCol(orgId).doc(cardId), {
    orgId,
    employeeId: e.id,
    branchId,
    cardNo: card.cardNo,
    issueNo: card.issueNo,
    code: card.code,
    status: idCardMachine.start('ISSUED'),
    why: card.why,
    note: card.note ?? '',
    issuedAt: FieldValue.serverTimestamp(),
    issuedBy: { uid: actor.uid, name: nameOf(actor) },
    endedAt: null,
    endedBy: null,
    endReason: null,
    endNote: null,
  });
  const onRecord: CardOnRecord = { cardId, cardNo: card.cardNo, issueNo: card.issueNo, issuedAt: new Date().toISOString(), issuedByName: nameOf(actor) };
  tx.update(e.ref, { cardCode: card.code, cardCodeAt: FieldValue.serverTimestamp(), card: onRecord, cardCount: card.issueNo, updatedAt: FieldValue.serverTimestamp() });
}

/** The employee, read and checked: whoever cancels or replaces their card needs idcards.manage at their branch. */
async function cardHolder(tx: Transaction, actor: Actor, orgId: string, employeeId: string) {
  const e = await tx.get(employeesCol(orgId).doc(employeeId));
  if (!e.exists) throw errors.notFound('Employee');
  await requireFor(actor, 'idcards.manage', orgId, (e.get('branchId') as string | null) ?? null, tx);
  return e;
}

/** The employee and their working card, checked to be the one the screen showed (`cardId`). */
async function workingCard(tx: Transaction, actor: Actor, orgId: string, employeeId: string, cardId: string) {
  const e = await cardHolder(tx, actor, orgId, employeeId);
  const card = e.get('card') as CardOnRecord | null | undefined;
  if (!card) throw errors.conflict('NO_CARD', `${e.get('fullName')} has no card that works. Issue one first.`);
  if (card.cardId !== cardId) throw errors.conflict('CARD_CHANGED');
  const snap = await tx.get(idCardsCol(orgId).doc(cardId));
  if (!snap.exists) throw errors.notFound('ID card');
  return { e, card, snap };
}

/** The old card's end: replaced or cancelled, with who, when and why. */
function endCard(tx: Transaction, actor: Actor, snap: DocumentSnapshot, to: IdCardStatus, reason: string, note: string, action: string) {
  idCardMachine.assert(snap.get('status') as string, to, { action });
  tx.update(snap.ref, { status: to, endedAt: FieldValue.serverTimestamp(), endedBy: { uid: actor.uid, name: nameOf(actor) }, endReason: reason, endNote: note });
}

/**
 * Issues cards: to the people listed (`employeeIds`, before printing their cards), or to everyone at work at a branch
 * without one (`branchId`; null: head office), up to CARDS_AT_ONCE a press (`more` says some are left). Returns the
 * card (number, issue number, QR code) of everyone listed at work, given now or before, for printing. Needs
 * idcards.manage at each person's branch (head office staff: at every branch).
 */
export const issue = command(
  'idCards-issue',
  z.strictObject({ orgId: id, branchId: id.nullable().optional(), employeeIds: z.array(id).min(1).max(CARDS_AT_ONCE).optional() }),
  async ({ actor, input, requestId }, tx) => {
    if ((input.branchId === undefined) === (input.employeeIds === undefined)) throw errors.invalid('Choose the people, or a branch whose people without a card get one.');
    let people: DocumentSnapshot[];
    let more = false;
    if (input.employeeIds) {
      people = await tx.getAll(...[...new Set(input.employeeIds)].map((e) => employeesCol(input.orgId).doc(e)));
      for (const e of people) {
        if (!e.exists) throw errors.notFound('Employee');
        await requireFor(actor, 'idcards.manage', input.orgId, (e.get('branchId') as string | null) ?? null, tx);
      }
    } else {
      const branchId = input.branchId ?? null;
      await requireFor(actor, 'idcards.manage', input.orgId, branchId, tx);
      // Only those at work are read: a branch's past staff must not fill the read.
      const all = await tx.get(
        employeesCol(input.orgId)
          .where('branchId', '==', branchId)
          .where('status', 'in', [...WORKING])
          .limit(BRANCH_STAFF_MAX),
      );
      const due = all.docs.filter((e) => !e.get('card'));
      people = due.slice(0, CARDS_AT_ONCE);
      more = due.length > CARDS_AT_ONCE;
    }
    const out = await issueTo(tx, actor, requestId, input.orgId, people);
    return { ...out, more };
  },
);

/**
 * A new card in place of the person's working card (lost, damaged, details changed): a new number and code, the issue
 * number one up, and the old card stops working at once. `cardId` is the card the screen showed, so two people pressing
 * at once make one new card, not two.
 */
export const replace = command(
  'idCards-replace',
  z.strictObject({ orgId: id, employeeId: id, cardId: id, reason: z.enum(REPLACE_REASONS), note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const { e, card, snap } = await workingCard(tx, actor, input.orgId, input.employeeId, input.cardId);
    if (!WORKING.includes(e.get('status') as string)) throw errors.conflict('NOT_WORKING', `${e.get('fullName')} is not working here now: cancel the card instead.`);
    const numbered = await reserveCodes(tx, { kind: 'idCard', pattern: DEFAULT_PATTERNS.idCard, values: {}, base: `orgs/${input.orgId}/counters` });
    numbered.commit();
    endCard(tx, actor, snap, 'REPLACED', input.reason, input.note, 'idCard.replace');
    const issueNo = Math.max((e.get('cardCount') as number | undefined) ?? 0, card.issueNo) + 1;
    const cardId = idCardsCol(input.orgId).doc().id;
    const code = cardCodeFrom(randomBytes(12));
    writeCard(tx, actor, input.orgId, e, cardId, { code, cardNo: numbered.codes[0], issueNo, why: input.reason, note: input.note });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'idCard.replace',
      entityType: 'employee',
      entityId: e.id,
      branchId: (e.get('branchId') as string | null) ?? null,
      before: { cardNo: card.cardNo, issueNo: card.issueNo },
      after: { cardNo: numbered.codes[0], issueNo },
      reason: input.note ? `${input.reason}: ${input.note}` : input.reason,
    });
    return { cardId, cardNo: numbered.codes[0], issueNo, code };
  },
);

/**
 * Cancels the person's working card with the reason (they left; it was lost and no new one is wanted): its code stops
 * working at kiosks and scanner phones at once. A card can be cancelled whatever the person's status, as leavers'
 * cards are exactly the ones to stop. `cardId: null` stops a kiosk code given before cards had numbers, which has no
 * card record of its own (someone who left before their first numbered card).
 */
export const cancel = command(
  'idCards-cancel',
  z.strictObject({ orgId: id, employeeId: id, cardId: id.nullable(), reason: z.enum(CANCEL_REASONS), note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx) => {
    if (input.reason === 'OTHER' && input.note.length < 3) throw errors.invalid('Please say why the card is cancelled.', 'note');
    if (input.cardId === null) {
      const e = await cardHolder(tx, actor, input.orgId, input.employeeId);
      // A numbered card came meanwhile: the screen showed an older state.
      if (e.get('card')) throw errors.conflict('CARD_CHANGED');
      if (!e.get('cardCode')) throw errors.conflict('NO_CARD', `${e.get('fullName')} has no card that works. Issue one first.`);
      tx.update(e.ref, { cardCode: FieldValue.delete(), cardCodeAt: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
      recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
        action: 'idCard.cancel',
        entityType: 'employee',
        entityId: e.id,
        branchId: (e.get('branchId') as string | null) ?? null,
        before: { cardNo: null, kioskCode: true },
        reason: input.note ? `${input.reason}: ${input.note}` : input.reason,
      });
      return { cancelled: true };
    }
    const { e, card, snap } = await workingCard(tx, actor, input.orgId, input.employeeId, input.cardId);
    endCard(tx, actor, snap, 'CANCELLED', input.reason, input.note, 'idCard.cancel');
    tx.update(e.ref, { cardCode: FieldValue.delete(), cardCodeAt: FieldValue.delete(), card: null, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'idCard.cancel',
      entityType: 'employee',
      entityId: e.id,
      branchId: (e.get('branchId') as string | null) ?? null,
      before: { cardNo: card.cardNo, issueNo: card.issueNo },
      reason: input.note ? `${input.reason}: ${input.note}` : input.reason,
    });
    return { cancelled: true };
  },
);

/** A person as the ID cards tab lists them. */
function row(e: DocumentSnapshot) {
  const card = (e.get('card') as CardOnRecord | null | undefined) ?? null;
  return {
    employeeId: e.id,
    fullName: e.get('fullName') as string,
    code: e.get('code') as string,
    status: e.get('status') as string,
    designationName: (e.get('designationName') as string | null) ?? null,
    departmentName: (e.get('departmentName') as string | null) ?? null,
    photoUrl: (e.get('photoUrl') as string | null | undefined) ?? null,
    exitDate: (e.get('exitDate') as string | null | undefined) ?? null,
    card,
    /** The QR code of the working card (or a kiosk code given before cards had numbers). */
    cardCode: (e.get('cardCode') as string | null | undefined) ?? null,
  };
}

/**
 * A branch's ID cards (head office: `branchId` null): everyone at work with their card, if any, and the people who have
 * left but still hold a card that works at the kiosk (the warning, with a cancel each). Summary counts for the tab.
 */
export const list = query('idCards-list', z.strictObject({ orgId: id, branchId: id.nullable() }), async ({ actor, input }) => {
  await requireFor(actor, 'idcards.manage', input.orgId, input.branchId);
  const [working, left] = await Promise.all([
    employeesCol(input.orgId)
      .where('branchId', '==', input.branchId)
      .where('status', 'in', [...WORKING])
      .limit(BRANCH_STAFF_MAX)
      .get(),
    // Leavers with a code still set: the code is a string, so `>` '' finds exactly those, without the rest of the past.
    employeesCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'OFFBOARDED').where('cardCode', '>', '').limit(BRANCH_STAFF_MAX).get(),
  ]);
  const people = working.docs.map(row).sort((a, b) => a.fullName.localeCompare(b.fullName));
  return {
    people,
    leaversWithCard: left.docs.map(row).sort((a, b) => a.fullName.localeCompare(b.fullName)),
    summary: {
      people: people.length,
      withCard: people.filter((p) => p.card).length,
      without: people.filter((p) => !p.card).length,
      noPhoto: people.filter((p) => !p.photoUrl).length,
    },
  };
});

/** A person's cards, newest first (the profile's card history). */
export const history = query('idCards-history', z.strictObject({ orgId: id, employeeId: id }), async ({ actor, input }) => {
  const e = await employeesCol(input.orgId).doc(input.employeeId).get();
  if (!e.exists) throw errors.notFound('Employee');
  await requireFor(actor, 'idcards.manage', input.orgId, (e.get('branchId') as string | null) ?? null);
  const cards = await idCardsCol(input.orgId).where('employeeId', '==', input.employeeId).orderBy('issueNo', 'desc').limit(50).get();
  return {
    cards: cards.docs.map((c) => ({
      cardId: c.id,
      cardNo: c.get('cardNo') as string,
      issueNo: c.get('issueNo') as number,
      status: c.get('status') as IdCardStatus,
      why: c.get('why') as IssueReason,
      note: (c.get('note') as string) ?? '',
      issuedAt: at(c.get('issuedAt')),
      issuedByName: (c.get('issuedBy.name') as string | undefined) ?? null,
      endedAt: at(c.get('endedAt')),
      endedByName: (c.get('endedBy.name') as string | undefined) ?? null,
      endReason: (c.get('endReason') as string | null) ?? null,
      endNote: (c.get('endNote') as string | null) ?? null,
    })),
  };
});

/** Who may open the Scan screen at a branch (devices/model.ts SCAN_SCREEN_PERMS, kept here as the hr folder may not import devices). */
const SCANNER_PERMS: readonly Permission[] = ['loans.issue', 'loans.return', 'copies.manage', 'books.transfer'];

/**
 * A staff card scanned on a scanner phone at a branch: whether it works (and whose it is: first name and card number),
 * or that it was replaced or cancelled, or isn't known. For anyone who may open the Scan screen at the branch.
 */
export const scan = query('idCards-scan', z.strictObject({ orgId: id, branchId: id, scanned: z.string().max(200) }), async ({ actor, input }) => {
  let allowed = false;
  for (const p of SCANNER_PERMS) if (!allowed) allowed = await canFor(actor, p, input.orgId, input.branchId);
  if (!allowed) throw errors.forbidden();
  actor.assertDecided();
  const code = cardCodeOf(input.scanned);
  if (!code) return { state: 'UNKNOWN' as const, name: null, cardNo: null };
  const [card, holder] = await Promise.all([idCardsCol(input.orgId).where('code', '==', code).limit(1).get(), employeesCol(input.orgId).where('cardCode', '==', code).limit(1).get()]);
  const first = (e: DocumentSnapshot | undefined) => ((e?.get('fullName') as string | undefined) ?? '').trim().split(/\s+/)[0] || null;
  const person = holder.docs[0];
  if (person && WORKING.includes(person.get('status') as string)) {
    return { state: 'WORKS' as const, name: first(person), cardNo: (person.get('card.cardNo') as string | undefined) ?? null };
  }
  if (person) return { state: 'LEFT' as const, name: first(person), cardNo: (person.get('card.cardNo') as string | undefined) ?? null };
  const old = card.docs[0];
  if (old) return { state: old.get('status') === 'REPLACED' ? ('REPLACED' as const) : ('CANCELLED' as const), name: null, cardNo: old.get('cardNo') as string };
  return { state: 'UNKNOWN' as const, name: null, cardNo: null };
});
