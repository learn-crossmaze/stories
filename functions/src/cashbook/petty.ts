// Petty cash (docs/CASHBOOK.md §4): a float kept apart from the drawer for small spends. The branch tops it up from
// its drawer here; cash from head office counts once the branch confirms it (topups.ts). Each spend is entered with
// what it was for, who was paid and a photo or PDF of its receipt (or why there is none), and more files (the bill,
// a payment record) can be added to it later, up to 10 in all. It never goes below nothing; a spend entered wrongly
// is corrected with a new entry, like any other.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { saveFile } from '../core/storage.js';
import { discardFile, placeIsFree, readStored, readUpload, savedAs, storedFile, upload } from './files.js';
import { heldOf } from './held.js';
import { amount, doerOf, entriesCol, MAX_SPEND_FILES, type NewEntry, openBook, readActiveBranch, type Receipt, rupees, spendFilesCol } from './model.js';
import { cashSettingsOf, cashSettingsRef } from './settings.js';

/**
 * Tops the petty cash up from the drawer (two entries, one in each book). Cash from head office is not entered here:
 * head office sends it and the branch confirms it arrived (topups.ts), so it is never counted before it is there.
 *
 * Moving cash out of the drawer must not hide cash the branch should hand over (held.ts counts the drawer only). So,
 * as LITMUS lets only the receiver of cash keep it as petty cash: while the branch is "To hand over", or when the
 * move would take the petty cash above the amount limit, only someone who receives cash for the organization (Cash at
 * branch for all branches) moves it, and says why.
 */
export const topUp = command(
  'cash-topUpPetty',
  z.strictObject({ orgId: id, branchId: id, amountMinor: amount, from: z.literal('DRAWER').default('DRAWER'), note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('cash.manage', input.orgId, input.branchId, tx);
    await readActiveBranch(tx, input.orgId, input.branchId);
    const [book, settingsSnap] = await Promise.all([openBook(tx, input.orgId, input.branchId), tx.get(cashSettingsRef(input.orgId))]);
    const settings = cashSettingsOf(settingsSnap);
    const toHandOver = heldOf(book.state, settings, book.today).toHandOver;
    const abovePetty = settings.holdLimitMinor > 0 && book.state.pettyMinor + input.amountMinor > settings.holdLimitMinor;
    const overLimit = toHandOver || abovePetty;
    if (overLimit) {
      if (!(await actor.can('cash.manage', input.orgId, ALL_BRANCHES, tx))) {
        throw toHandOver
          ? errors.conflict('HAND_OVER_FIRST', undefined, 'amountMinor')
          : errors.conflict(
              'HAND_OVER_FIRST',
              `This would take the petty cash above ${rupees(settings.holdLimitMinor)}, the most a branch holds. Hand the cash over to the accountant instead, or ask them to move it.`,
              'amountMinor',
            );
      }
      if (input.note.length < 3) throw errors.invalid('The branch is over its cash limits: say why this cash stays at the branch as petty cash.', 'note');
    }
    const note = input.note || 'Petty cash top-up from the drawer';
    const entries: NewEntry[] = [
      { book: 'DRAWER', kind: 'TO_PETTY', direction: 'OUT', amountMinor: input.amountMinor, note },
      { book: 'PETTY', kind: 'TOPUP', direction: 'IN', amountMinor: input.amountMinor, note, links: { from: input.from } },
    ];
    const posted = book.post(entries, doerOf(actor));
    const topUpEntry = posted[posted.length - 1];
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.pettyTopUp',
      entityType: 'cashEntry',
      entityId: topUpEntry.entryId,
      branchId: input.branchId,
      ...(overLimit ? { reason: input.note } : {}),
      after: {
        from: input.from,
        amountMinor: input.amountMinor,
        day: topUpEntry.day,
        pettyMinor: book.state.pettyMinor,
        drawerMinor: book.state.drawerMinor,
        ...(overLimit ? { overLimit: true } : {}),
      },
    });
    return { entryId: topUpEntry.entryId, day: topUpEntry.day, pettyMinor: book.state.pettyMinor, drawerMinor: book.state.drawerMinor };
  },
);

const spendSchema = z
  .strictObject({
    orgId: id,
    branchId: id,
    amountMinor: amount,
    paidTo: z.string().trim().min(2, 'Say who was paid.').max(80),
    reason,
    receipt: upload.nullable().default(null),
    noReceiptReason: z.string().trim().max(200).default(''),
  })
  .refine((s) => s.receipt || s.noReceiptReason.length >= 3, { message: 'Attach the receipt, or say why there is none.', path: ['noReceiptReason'] });

interface Staged {
  entryId: string;
  receipt: Receipt | null;
}

/**
 * Spends from the petty cash, with the receipt (a photo or PDF, kept private in Storage under the new entry) or a
 * reason why there is none. The receipt is stored before the transaction and removed if the spend is not entered.
 */
export const spend = command<typeof spendSchema, { entryId: string; number: number; day: string; pettyMinor: number }, Staged>(
  'cash-spendPetty',
  spendSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    await actor.require('cash.manage', input.orgId, input.branchId, tx);
    await readActiveBranch(tx, input.orgId, input.branchId);
    const book = await openBook(tx, input.orgId, input.branchId);
    const [posted] = book.post(
      [
        {
          id: prepared!.entryId,
          book: 'PETTY',
          kind: 'SPEND',
          direction: 'OUT',
          amountMinor: input.amountMinor,
          note: input.reason,
          paidTo: input.paidTo,
          receipt: prepared!.receipt,
          ...(prepared!.receipt ? {} : { noReceiptReason: input.noReceiptReason }),
        },
      ],
      doerOf(actor),
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.pettySpend',
      entityType: 'cashEntry',
      entityId: posted.entryId,
      branchId: input.branchId,
      reason: input.reason,
      after: { amountMinor: input.amountMinor, paidTo: input.paidTo, receipt: prepared!.receipt?.fileName ?? null, noReceiptReason: prepared!.receipt ? null : input.noReceiptReason, day: posted.day },
    });
    return { entryId: posted.entryId, number: posted.number, day: posted.day, pettyMinor: book.state.pettyMinor };
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      await actor.require('cash.manage', input.orgId, input.branchId);
      const entryId = entriesCol(input.orgId).doc().id;
      if (!input.receipt) return { entryId, receipt: null };
      const file = readUpload(input.receipt);
      const path = filePath('cashReceipt', { orgId: input.orgId, entryId, file: `receipt.${file.ext}` });
      await placeIsFree(path);
      const saved = await saveFile(path, file.bytes, savedAs(file));
      return { entryId, receipt: storedFile(saved, input.receipt, file) };
    },
    discard: (staged) => discardFile(staged.receipt),
  },
);

/** A spend's receipt (base64), for someone who sees the branch's cash book. */
export const receipt = query('cash-receipt', z.strictObject({ orgId: id, entryId: id }), async ({ actor, input }) => {
  const entry = await entriesCol(input.orgId).doc(input.entryId).get();
  if (!entry.exists) throw errors.notFound('Cash entry');
  await actor.require('cash.view', input.orgId, entry.get('branchId') as string);
  const stored = entry.get('receipt') as Receipt | null;
  if (!stored) throw errors.notFound('Receipt');
  actor.assertDecided();
  return readStored(stored);
});

// ------------------------------------------------------------------ files on a spend

/** A file kept with a spend besides its first receipt, as stored (orgs/{o}/cashEntries/{entryId}/files/{fileId}). */
interface SpendFile extends Receipt {
  entryId: string;
  branchId: string;
  addedBy: { uid: string; name: string };
}

const addFileSchema = z.strictObject({ orgId: id, entryId: id, file: upload });

/**
 * Adds a file (the bill, a payment record, a voucher) to a petty cash spend, up to 10 in all with its first receipt,
 * by someone who keeps the branch's cash. Stored before the transaction and removed if it is not added. A file is only
 * ever added: the spend it belongs to is never changed otherwise.
 */
export const addSpendFile = command<typeof addFileSchema, { entryId: string; fileId: string; fileCount: number }, { fileId: string; file: Receipt }>(
  'cash-addSpendFile',
  addFileSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const entry = await tx.get(entriesCol(input.orgId).doc(input.entryId));
    if (!entry.exists) throw errors.notFound('Cash entry');
    const branchId = entry.get('branchId') as string;
    await actor.require('cash.manage', input.orgId, branchId, tx);
    if (entry.get('kind') !== 'SPEND') throw errors.invalid('Files are kept only with a petty cash spend.', 'entryId');
    const count = (entry.get('receipt') ? 1 : 0) + ((entry.get('fileCount') as number | undefined) ?? 0);
    if (count >= MAX_SPEND_FILES) throw errors.conflict('SPEND_FILES_FULL');
    const staged = prepared!;
    const record: SpendFile = { entryId: entry.id, branchId, ...staged.file, addedBy: doerOf(actor) };
    tx.create(spendFilesCol(input.orgId, entry.id).doc(staged.fileId), { ...record, addedAt: FieldValue.serverTimestamp() });
    tx.update(entry.ref, { fileCount: FieldValue.increment(1) });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.spendFile',
      entityType: 'cashEntry',
      entityId: entry.id,
      branchId,
      after: { fileId: staged.fileId, fileName: staged.file.fileName, contentType: staged.file.contentType, size: staged.file.size },
    });
    return { entryId: entry.id, fileId: staged.fileId, fileCount: count + 1 };
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      const entry = await entriesCol(input.orgId).doc(input.entryId).get();
      if (!entry.exists) throw errors.notFound('Cash entry');
      await actor.require('cash.manage', input.orgId, entry.get('branchId') as string);
      const file = readUpload(input.file);
      const fileId = spendFilesCol(input.orgId, entry.id).doc().id;
      const place = filePath('cashSpendFile', { orgId: input.orgId, entryId: entry.id, file: `${fileId}.${file.ext}` });
      await placeIsFree(place);
      const saved = await saveFile(place, file.bytes, savedAs(file));
      return { fileId, file: storedFile(saved, input.file, file) };
    },
    discard: (staged) => discardFile(staged.file),
  },
);

/** The files kept with a spend (its first receipt first), without their contents, for someone who sees the branch's cash. */
export const spendFiles = query('cash-spendFiles', z.strictObject({ orgId: id, entryId: id }), async ({ actor, input }) => {
  const entry = await entriesCol(input.orgId).doc(input.entryId).get();
  if (!entry.exists) throw errors.notFound('Cash entry');
  await actor.require('cash.view', input.orgId, entry.get('branchId') as string);
  const receipt = entry.get('receipt') as Receipt | null;
  const added = await spendFilesCol(input.orgId, entry.id).orderBy('addedAt').limit(MAX_SPEND_FILES).get();
  return {
    files: [
      ...(receipt ? [{ fileId: null, fileName: receipt.fileName, contentType: receipt.contentType, size: receipt.size }] : []),
      ...added.docs.map((d) => ({ fileId: d.id, fileName: d.get('fileName') as string, contentType: d.get('contentType') as string, size: d.get('size') as number })),
    ],
  };
});

/** One of a spend's added files (base64), for someone who sees the branch's cash; its first receipt is `cash-receipt`. */
export const spendFile = query('cash-spendFile', z.strictObject({ orgId: id, entryId: id, fileId: id }), async ({ actor, input }) => {
  const [entry, file] = await Promise.all([entriesCol(input.orgId).doc(input.entryId).get(), spendFilesCol(input.orgId, input.entryId).doc(input.fileId).get()]);
  if (!entry.exists) throw errors.notFound('Cash entry');
  await actor.require('cash.view', input.orgId, entry.get('branchId') as string);
  if (!file.exists) throw errors.notFound('File');
  actor.assertDecided();
  return readStored(file.data() as SpendFile);
});
