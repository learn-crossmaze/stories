// Staff petty cash moving (docs/STAFF_CASH.md §2): management gives a person cash, the person confirms it (only then
// is it theirs), spends it for one of their branches with the bills, and gives back what is left. A spend entered
// wrongly is reversed by management with a new entry, never changed.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { coversBranch } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import type { StaffRef } from '../core/staff.js';
import { saveFile } from '../core/storage.js';
import { discardFile, placeIsFree, readUpload, savedAs, type StoredFile, storedFile, upload } from '../core/uploads.js';
import { staffCashRequestMachine, staffCashTopupMachine, type StaffCashTopupStatus } from '../machines/staffCash.js';
import {
  activeBranch,
  amount,
  checkSpendDay,
  day,
  doerOf,
  entriesCol,
  filesCol,
  holdsAt,
  membershipOf,
  nameOf,
  openPurse,
  requestsCol,
  reserveNumber,
  rupees,
  todayIST,
  topupsCol,
  writeEntry,
} from './model.js';

const note = z.string().trim().max(300).default('');

interface Given {
  staffTopupId: string;
  number: string;
  holderUid: string;
  branchId: string;
  amountMinor: number;
  status: StaffCashTopupStatus;
  giver: string;
  reason?: string;
  /** The request it answered, put back to waiting when the cash never counted. */
  requestNumber?: string;
}

/**
 * Tells the person cash was given to them, or that management cancelled it; tells the giver when the person says it
 * did not arrive.
 */
async function tellGiven(r: Given, ctx: AfterContext<{ orgId: string }>) {
  if (r.status === 'CANCELLED') {
    if (r.holderUid === ctx.uid) return;
    await notifyNew(
      [
        {
          uid: r.holderUid,
          notice: {
            orgId: ctx.orgId,
            kind: 'staffcash.cancelled' as const,
            title: `Petty cash ${r.number} given to you was cancelled`,
            body: [r.reason, r.requestNumber ? `Your request ${r.requestNumber} waits again.` : null].filter(Boolean).join(' '),
            link: `${LINKS.staffCash}?tab=mine`,
            key: ctx.requestId,
            branchId: r.branchId,
          },
        },
      ],
      ctx.uid,
    );
    return;
  }
  if (r.status === 'SENT') {
    await notifyNew(
      [
        {
          uid: r.holderUid,
          notice: {
            orgId: ctx.orgId,
            kind: 'staffcash.given' as const,
            title: `Petty cash given to you: ${rupees(r.amountMinor)} (${r.number})`,
            body: 'It counts once you confirm you received it.',
            link: `${LINKS.staffCash}?tab=mine`,
            key: ctx.requestId,
            branchId: r.branchId,
          },
        },
      ],
      ctx.uid,
    );
    return;
  }
  if (r.status !== 'DECLINED') return;
  await notifyNew(
    [
      {
        uid: r.giver,
        notice: {
          orgId: ctx.orgId,
          kind: 'staffcash.declined' as const,
          title: `Petty cash ${r.number} was not received, the person says`,
          body: [r.reason, r.requestNumber ? `Their request ${r.requestNumber} waits again.` : null].filter(Boolean).join(' '),
          link: `${LINKS.staffCash}?tab=people&branch=${encodeURIComponent(r.branchId)}`,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      },
    ],
    ctx.uid,
  );
}

const giveSchema = z.strictObject({ orgId: id, branchId: id, holderUid: id, amountMinor: amount, note, staffRequestId: id.optional() });

/**
 * Management at a branch gives a person who holds staff petty cash there an amount (answering their request, when
 * there is one). It waits for the person to confirm it; it is never given to oneself.
 */
export const give = command(
  'staffcash-give',
  giveSchema,
  async ({ actor, input, requestId }, tx): Promise<Given> => {
    await actor.require('staffcash.manage', input.orgId, input.branchId, tx);
    if (input.holderUid === actor.uid) throw errors.conflict('OWN_STAFF_CASH');
    const [member, branch, counter, request] = await Promise.all([
      membershipOf(tx, input.orgId, input.holderUid),
      activeBranch(tx, input.orgId, input.branchId),
      reserveNumber(tx, input.orgId, 'topups'),
      input.staffRequestId ? tx.get(requestsCol(input.orgId).doc(input.staffRequestId)) : Promise.resolve(null),
    ]);
    if (!member || !holdsAt(member, input.branchId)) throw errors.conflict('NOT_HOLDER', undefined, 'holderUid');
    if (request) {
      if (!request.exists) throw errors.notFound('Request for petty cash');
      if (request.get('holderUid') !== input.holderUid || request.get('branchId') !== input.branchId) {
        throw errors.invalid('This request was made by someone else, or at another branch.', 'staffRequestId');
      }
      if (request.get('status') !== 'REQUESTED') throw errors.conflict('ALREADY_DECIDED', 'This request was already given, declined or withdrawn.');
    }
    const holder: StaffRef = { uid: input.holderUid, name: nameOf(member) };
    const purse = await openPurse(tx, input.orgId, holder);
    // Writes from here.
    const ref = topupsCol(input.orgId).doc();
    counter.commit();
    tx.create(ref, {
      number: counter.number,
      holderUid: holder.uid,
      holderName: holder.name,
      branchId: input.branchId,
      branchName: branch.branchName,
      amountMinor: input.amountMinor,
      note: input.note,
      status: staffCashTopupMachine.start('SENT'),
      givenBy: doerOf(actor),
      decidedBy: null,
      decidedAt: null,
      reason: null,
      entryId: null,
      request: request ? { staffRequestId: request.id, number: request.get('number') as string } : null,
      createdAt: FieldValue.serverTimestamp(),
    });
    purse.write({ waiting: input.amountMinor, branchId: input.branchId });
    if (request) {
      tx.update(request.ref, {
        status: staffCashRequestMachine.assert(request.get('status') as string, 'GIVEN'),
        decidedBy: doerOf(actor),
        decidedAt: FieldValue.serverTimestamp(),
        topup: { staffTopupId: ref.id, number: counter.number },
      });
    }
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'staffcash.give',
      entityType: 'staffCashTopup',
      entityId: ref.id,
      branchId: input.branchId,
      after: { number: counter.number, holderUid: holder.uid, amountMinor: input.amountMinor, status: 'SENT', ...(request ? { staffRequestId: request.id } : {}) },
    });
    return { staffTopupId: ref.id, number: counter.number, holderUid: holder.uid, branchId: input.branchId, amountMinor: input.amountMinor, status: 'SENT', giver: actor.uid };
  },
  tellGiven,
);

const decideSchema = z
  .strictObject({ orgId: id, staffTopupId: id, decision: z.enum(['RECEIVE', 'DECLINE', 'CANCEL']), reason: z.string().trim().max(500).default('') })
  .refine((s) => s.decision === 'RECEIVE' || s.reason.length >= 3, { message: 'Please give a reason.', path: ['reason'] });

/**
 * The person confirms cash given to them (it is added to what they hold) or says it did not arrive, with the reason;
 * management at the branch it was given at cancels it, with the reason, before it is confirmed.
 */
export const decideTopup = command(
  'staffcash-decideTopup',
  decideSchema,
  async ({ actor, input, requestId }, tx): Promise<Given> => {
    const t = await tx.get(topupsCol(input.orgId).doc(input.staffTopupId));
    if (!t.exists) throw errors.notFound('Petty cash given');
    const branchId = t.get('branchId') as string;
    const holderUid = t.get('holderUid') as string;
    const to: StaffCashTopupStatus = input.decision === 'RECEIVE' ? 'RECEIVED' : input.decision === 'DECLINE' ? 'DECLINED' : 'CANCELLED';
    if (to === 'CANCELLED') await actor.require('staffcash.manage', input.orgId, branchId, tx);
    else {
      await actor.require('staffcash.hold', input.orgId, branchId, tx);
      if (holderUid !== actor.uid) throw errors.conflict('NOT_THE_HOLDER');
    }
    if (t.get('status') !== 'SENT') throw errors.conflict('ALREADY_DECIDED', 'This petty cash was already confirmed, declined or cancelled.');
    const status = staffCashTopupMachine.assert(t.get('status') as string, to);
    const amountMinor = t.get('amountMinor') as number;
    const number = t.get('number') as string;
    const holder: StaffRef = { uid: holderUid, name: (t.get('holderName') as string | undefined) ?? '' };
    const today = todayIST();
    const counter = to === 'RECEIVED' ? await reserveNumber(tx, input.orgId, 'entries') : null;
    const purse = await openPurse(tx, input.orgId, holder);
    // Cash that never counts leaves the request it answered waiting again, so it can be given again or declined.
    const linked = t.get('request') as { staffRequestId: string; number: string } | null | undefined;
    const request = to !== 'RECEIVED' && linked ? await tx.get(requestsCol(input.orgId).doc(linked.staffRequestId)) : null;
    const reopen = !!request?.exists && request.get('status') === 'GIVEN' && (request.get('topup') as { staffTopupId?: string } | null)?.staffTopupId === t.id;
    // Writes from here.
    let entryId: string | null = null;
    if (to === 'RECEIVED') {
      const after = purse.write({ balance: amountMinor, waiting: -amountMinor, branchId, figure: { day: today, what: 'givenMinor', amountMinor, branchId } });
      counter!.commit();
      entryId = writeEntry(
        tx,
        input.orgId,
        {
          holder,
          number: counter!.number,
          kind: 'GIVEN',
          direction: 'IN',
          amountMinor,
          balanceAfterMinor: after.balanceMinor,
          branchId,
          branchName: (t.get('branchName') as string | undefined) ?? '',
          day: today,
          note: (t.get('note') as string) || `Petty cash given (${number})`,
          links: { topup: { staffTopupId: t.id, number } },
        },
        doerOf(actor),
      );
    } else purse.write({ waiting: -amountMinor });
    tx.update(t.ref, { status, decidedBy: doerOf(actor), decidedAt: FieldValue.serverTimestamp(), reason: input.reason || null, entryId });
    if (reopen) {
      tx.update(request!.ref, {
        status: staffCashRequestMachine.assert(request!.get('status') as string, 'REQUESTED', { action: to === 'DECLINED' ? 'staffcash.topupDecline' : 'staffcash.topupCancel' }),
        decidedBy: null,
        decidedAt: null,
        topup: null,
        // What happened to the cash given before, kept for the page.
        lastTopup: { staffTopupId: t.id, number, status },
      });
    }
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: to === 'RECEIVED' ? 'staffcash.topupReceive' : to === 'DECLINED' ? 'staffcash.topupDecline' : 'staffcash.topupCancel',
      entityType: 'staffCashTopup',
      entityId: t.id,
      branchId,
      ...(input.reason ? { reason: input.reason } : {}),
      before: { status: 'SENT' },
      after: { status, amountMinor, holderUid, ...(entryId ? { entryId } : {}), ...(reopen ? { staffRequestId: request!.id, requestStatus: 'REQUESTED' } : {}) },
    });
    return {
      ...(reopen ? { requestNumber: linked!.number } : {}),
      staffTopupId: t.id,
      number,
      holderUid,
      branchId,
      amountMinor,
      status,
      giver: (t.get('givenBy') as StaffRef).uid,
      ...(input.reason ? { reason: input.reason } : {}),
    };
  },
  tellGiven,
);

const spendSchema = z
  .strictObject({
    orgId: id,
    branchId: id,
    amountMinor: amount,
    day,
    reason,
    paidTo: z.string().trim().min(2, 'Say who was paid.').max(80),
    billNo: z.string().trim().max(40).default(''),
    file: upload.nullable().default(null),
    noBillReason: z.string().trim().max(200).default(''),
  })
  .refine((s) => s.file || s.noBillReason.length >= 3, { message: 'Attach the bill, or say why there is none.', path: ['noBillReason'] });

interface StagedSpend {
  entryId: string;
  fileId: string | null;
  file: StoredFile | null;
}

/** Stores a bill under its entry before the transaction (removed if the change is not made). */
export async function stageFile(orgId: string, entryId: string, u: z.infer<typeof upload>) {
  const file = readUpload(u);
  const fileId = filesCol(orgId, entryId).doc().id;
  const path = filePath('staffCashFile', { orgId, entryId, file: `${fileId}.${file.ext}` });
  await placeIsFree(path);
  const saved = await saveFile(path, file.bytes, savedAs(file));
  return { fileId, file: storedFile(saved, u, file) };
}

/**
 * The person spends from the petty cash they hold for one of their branches, with the bill (a photo or PDF) or why
 * there is none; more bills can be added later, up to 10. Dated today or up to a week back; never more than they hold.
 */
export const spend = command<typeof spendSchema, { entryId: string; number: string; balanceMinor: number }, StagedSpend>(
  'staffcash-spend',
  spendSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    await actor.require('staffcash.hold', input.orgId, input.branchId, tx);
    checkSpendDay(input.day, todayIST());
    const [branch, counter] = await Promise.all([activeBranch(tx, input.orgId, input.branchId), reserveNumber(tx, input.orgId, 'entries')]);
    const holder = doerOf(actor);
    const purse = await openPurse(tx, input.orgId, holder);
    if (purse.state.balanceMinor < input.amountMinor) throw errors.conflict('STAFF_CASH_SHORT', undefined, 'amountMinor');
    // Writes from here.
    const staged = prepared!;
    const after = purse.write({ balance: -input.amountMinor, branchId: input.branchId, figure: { day: input.day, what: 'spentMinor', amountMinor: input.amountMinor, branchId: input.branchId } });
    counter.commit();
    const ref = entriesCol(input.orgId).doc(staged.entryId);
    tx.create(ref, {
      holderUid: holder.uid,
      holderName: holder.name,
      number: counter.number,
      kind: 'SPENT',
      direction: 'OUT',
      amountMinor: input.amountMinor,
      balanceAfterMinor: after.balanceMinor,
      branchId: input.branchId,
      branchName: branch.branchName,
      day: input.day,
      month: input.day.slice(0, 7),
      note: input.reason,
      billNo: input.billNo || null,
      paidTo: input.paidTo,
      noBillReason: staged.file ? null : input.noBillReason,
      fileCount: staged.file ? 1 : 0,
      reversedBy: null,
      by: holder,
      at: FieldValue.serverTimestamp(),
    });
    if (staged.file && staged.fileId) {
      tx.create(filesCol(input.orgId, staged.entryId).doc(staged.fileId), {
        entryId: staged.entryId,
        branchId: input.branchId,
        ...staged.file,
        addedBy: holder,
        addedAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'staffcash.spend',
      entityType: 'staffCashEntry',
      entityId: staged.entryId,
      branchId: input.branchId,
      reason: input.reason,
      after: {
        number: counter.number,
        amountMinor: input.amountMinor,
        paidTo: input.paidTo,
        day: input.day,
        file: staged.file?.fileName ?? null,
        noBillReason: staged.file ? null : input.noBillReason,
      },
    });
    return { entryId: staged.entryId, number: counter.number, balanceMinor: after.balanceMinor };
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      await actor.require('staffcash.hold', input.orgId, input.branchId);
      const entryId = entriesCol(input.orgId).doc().id;
      if (!input.file) return { entryId, fileId: null, file: null };
      return { entryId, ...(await stageFile(input.orgId, entryId, input.file)) };
    },
    discard: (staged) => discardFile(staged.file),
  },
);

/** Reads a ledger entry in a transaction. */
async function readEntry(tx: Transaction, orgId: string, entryId: string) {
  const snap = await tx.get(entriesCol(orgId).doc(entryId));
  if (!snap.exists) throw errors.notFound('Petty cash entry');
  return snap;
}

/**
 * Management at the branch a spend was made for reverses it (a spend entered wrongly, or not accepted), with the
 * reason: the amount goes back to the person with a new entry, and the spend is marked reversed. Never one's own.
 */
export const reverseSpend = command('staffcash-reverseSpend', z.strictObject({ orgId: id, staffEntryId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const e = await readEntry(tx, input.orgId, input.staffEntryId);
  const branchId = e.get('branchId') as string;
  await actor.require('staffcash.manage', input.orgId, branchId, tx);
  if (e.get('kind') !== 'SPENT') throw errors.invalid('Only a spend can be reversed.', 'staffEntryId');
  if (e.get('holderUid') === actor.uid) throw errors.conflict('OWN_STAFF_CASH', 'You can’t reverse your own spend. Ask someone else who manages staff petty cash.');
  if (e.get('reversedBy')) throw errors.conflict('ALREADY_REVERSED');
  const amountMinor = e.get('amountMinor') as number;
  const holder: StaffRef = { uid: e.get('holderUid') as string, name: (e.get('holderName') as string | undefined) ?? '' };
  const today = todayIST();
  const counter = await reserveNumber(tx, input.orgId, 'entries');
  const purse = await openPurse(tx, input.orgId, holder);
  // Writes from here: the reversal counts in the month of the spend it takes back, in the report (the purse's figures)
  // and in the branch's month of entries alike (the entry keeps the spend's month, and its own day).
  const spentDay = e.get('day') as string;
  const after = purse.write({ balance: amountMinor, figure: { day: spentDay, what: 'reversedMinor', amountMinor, branchId } });
  counter.commit();
  const number = e.get('number') as string;
  const entryId = writeEntry(
    tx,
    input.orgId,
    {
      holder,
      number: counter.number,
      kind: 'REVERSAL',
      direction: 'IN',
      amountMinor,
      balanceAfterMinor: after.balanceMinor,
      branchId,
      branchName: (e.get('branchName') as string | undefined) ?? '',
      day: today,
      month: e.get('month') as string,
      note: input.reason,
      links: { reverses: { entryId: e.id, number } },
    },
    doerOf(actor),
  );
  tx.update(e.ref, { reversedBy: { entryId, number: counter.number } });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'staffcash.reverse',
    entityType: 'staffCashEntry',
    entityId: e.id,
    branchId,
    reason: input.reason,
    after: { reversalEntryId: entryId, number: counter.number, amountMinor, holderUid: holder.uid },
  });
  return { entryId, number: counter.number, balanceMinor: after.balanceMinor };
});

/**
 * Management records cash a person gave back to them (what was left, or all of it when they leave). Recorded at a
 * branch the person's petty cash was given or spent at, or one they hold it at; never more than they hold.
 */
export const giveBack = command('staffcash-giveBack', z.strictObject({ orgId: id, branchId: id, holderUid: id, amountMinor: amount, note }), async ({ actor, input, requestId }, tx) => {
  await actor.require('staffcash.manage', input.orgId, input.branchId, tx);
  if (input.holderUid === actor.uid) throw errors.conflict('OWN_STAFF_CASH', 'Cash you hold is given back to someone else who manages staff petty cash.');
  const [member, branch, counter] = await Promise.all([membershipOf(tx, input.orgId, input.holderUid), activeBranch(tx, input.orgId, input.branchId), reserveNumber(tx, input.orgId, 'entries')]);
  const purse = await openPurse(tx, input.orgId, { uid: input.holderUid, name: member ? nameOf(member) : '' });
  if (!purse.exists) throw errors.notFound('Petty cash of this person');
  // Someone who has left keeps their purse: what they hand back is recorded at a branch it was used at.
  const known = purse.state.branchIds.includes(input.branchId) || (member !== null && coversBranch(member.branchIds ?? [], input.branchId));
  if (!known) throw errors.invalid('This person’s petty cash was not given or spent at this branch.', 'branchId');
  if (purse.state.balanceMinor < input.amountMinor) throw errors.conflict('STAFF_CASH_SHORT', 'They hold less than this.', 'amountMinor');
  const holder: StaffRef = { uid: input.holderUid, name: member ? nameOf(member) : (purse.state.name ?? '') };
  const today = todayIST();
  const after = purse.write({ balance: -input.amountMinor, branchId: input.branchId, figure: { day: today, what: 'returnedMinor', amountMinor: input.amountMinor, branchId: input.branchId } });
  counter.commit();
  const entryId = writeEntry(
    tx,
    input.orgId,
    {
      holder,
      number: counter.number,
      kind: 'RETURNED',
      direction: 'OUT',
      amountMinor: input.amountMinor,
      balanceAfterMinor: after.balanceMinor,
      branchId: input.branchId,
      branchName: branch.branchName,
      day: today,
      note: input.note || 'Cash given back',
    },
    doerOf(actor),
  );
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'staffcash.giveBack',
    entityType: 'staffCashEntry',
    entityId: entryId,
    branchId: input.branchId,
    after: { number: counter.number, holderUid: input.holderUid, amountMinor: input.amountMinor },
  });
  return { entryId, number: counter.number, balanceMinor: after.balanceMinor };
});
